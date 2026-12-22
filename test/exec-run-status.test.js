// A long exec run tells the seat it started, then reports elapsed time until it
// ends.
//
// The bug this pins is a SILENCE. A seat emits `[agent:exec clodex-run-tests] {}`,
// the suite takes 5-9 minutes, and nothing at all is injected until the digest
// lands. A hand cannot tell a live run from a dead one, so it polls — one ran
// `git status | wc -l` ~300 times waiting, and every poll re-bills its whole
// context. The dispatcher knows the pid, the ceiling and the elapsed time the
// entire time; it just never said.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { createSessionManager } = require('../session-manager');
const { isFilenameToken, parseAndValidate, validateExecDef } = require('../exec-schema');
const { parkDelivery, claimParkedByKey, drainPending } = require('../pending-store');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

// The dispatcher spawns on setImmediate, and the spawn itself is preceded by one
// more hop; two flushes is what the sibling exec tests settled on. setImmediate
// is NOT among the mocked timer apis, so this still drains under mock.timers.
const settle = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};

function harness(entry, { cwd = '/proj/alpha' } = {}) {
  const REGISTRY_DIR = mkTmpRoot('clx-runstatus-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, 'digest.json'), JSON.stringify(entry));

  const PENDING_DIR = path.join(REGISTRY_DIR, 'pending');
  const children = [];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR,
    PENDING_DIR,
    parkDelivery,
    claimParkedByKey,
    isFilenameToken,
    parseAndValidate,
    resolveTeam: () => ({ name: 't', root: '/proj/alpha' }),
    os: tmpHomeOs(),
    fs,
    path,
    log: { warn() {}, info() {}, error() {}, debug() {} },
    getPersistence: () => ({ list: () => [], get: () => ({ execCommands: ['digest'] }) }),
    childProcess: {
      spawn: () => {
        const ee = new EventEmitter();
        ee.pid = 4242;
        ee.stdin = { write() {}, end() {} };
        ee.stderr = new EventEmitter();
        ee.kill = () => {};
        children.push(ee);
        return ee;
      },
    },
  });
  const m = new SessionManager();
  const replies = [];
  m._injectText = (_s, t) => replies.push(t);
  m._broadcast = () => {};
  const session = { name: 'a', agentType: 'claude', cwd };
  const cleanup = () => fs.rmSync(REGISTRY_DIR, { recursive: true, force: true });
  const parked = () => {
    const dir = path.join(PENDING_DIR, 'a');
    let files = [];
    try { files = fs.readdirSync(dir); } catch { return []; }
    return files.filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort()
      .map((f) => ({ file: f, text: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).text }));
  };
  return { m, session, replies, parked, children, cleanup, PENDING_DIR };
}

const LONG = {
  argv: ['/bin/sh', '/s.sh'],
  timeoutMs: 420000,
  replyStderr: true,
  schema: { type: 'object', additionalProperties: false },
};
const SHORT = { ...LONG, timeoutMs: 10000 };

test('a long run acknowledges its start with the run number, pid and ceiling', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, parked, cleanup } = harness(LONG);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();

    // ENTER: without this line the seat has NOTHING between the intent and the
    // digest minutes later, which is the silence that makes it poll.
    const acks = parked();
    assert.strictEqual(acks.length, 1, `exactly the ack, got ${JSON.stringify(acks)}`);
    const ack = acks[0].text;
    assert.match(ack, /^\[agent:exec\] digest: started \(run #1, pid 4242, ceiling 7m\)\./,
      'the ack names the run, the pid and the ceiling in minutes');
    assert.match(ack, /END YOUR TURN/, 'and tells the seat what to do instead of polling');
    assert.match(ack, /every 3m/, 'the default cadence is stated so the seat knows what to expect');
    assert.match(acks[0].file, /\.passive\.json$/,
      'the ack is progress, not a result: waking the seat for it buys one whole request that says '
      + '"ending turn", and `.passive.` is the only thing on disk saying it rides the next organic turn');
    assert.deepStrictEqual(replies, [], 'and nothing was injected actively');
  } finally { cleanup(); }
});

test('status lines tick with rising elapsed time, and stop dead at exit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, parked, children, cleanup } = harness(LONG);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();

    t.mock.timers.tick(180000);
    const first = parked().filter((r) => r.text.includes('still running'));
    t.mock.timers.tick(180000);
    const status = parked().filter((r) => r.text.includes('still running'));
    // ENTER: two ticks must yield two DIFFERENT elapsed readings — a status line
    // that always says the same thing cannot distinguish a live run from a wedged
    // one, which is the whole question the seat is asking.
    assert.strictEqual(first.length, 1, `one tick, one status line, got ${first.length}`);
    assert.match(first[0].text, /still running — 3m 00s of a 7m ceiling \(run #1\)/);
    assert.strictEqual(status.length, 1, `the second tick replaces the undelivered first, got ${status.length}`);
    assert.match(status[0].text, /still running — 6m 00s of a 7m ceiling \(run #1\)/);
    for (const s of [...first, ...status]) {
      assert.match(s.file, /\.passive\.json$/, 'a progress line may not wake the seat either');
    }

    children[0].emit('exit', 0, null);
    children[0].emit('close', 0, null);
    const after = parked().length;
    t.mock.timers.tick(180000);
    // ENTER: a status line landing AFTER the result would tell the seat its
    // finished run is still going — worse than no status at all.
    assert.strictEqual(parked().length, after,
      `no status after the result, got ${JSON.stringify(parked().slice(after))}`);
  } finally { cleanup(); }
});

test('a status line carries the run\'s latest stderr line, so a queued run says it is queued', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, parked, children, cleanup } = harness({ ...LONG, statusEveryMs: 60000 });
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();

    t.mock.timers.tick(60000);
    const bare = parked().filter((r) => r.text.includes('still running'));
    assert.strictEqual(bare.length, 1, 'ENTER: one tick, one status line');
    assert.match(bare[0].text, /\(run #1\)\. Do not poll/, 'with nothing on stderr the line is unchanged');

    children[0].stderr.emit('data', 'run-tests: queued behind pid 777 (running 1:05 of a ~6 min suite)\n');
    t.mock.timers.tick(60000);
    const status = parked().filter((r) => r.text.includes('still running'));
    assert.strictEqual(status.length, 1, 'ENTER: two ticks, the newest status line');
    const second = status.find((r) => r.text.includes('2m 00s'));
    assert.ok(second, `ENTER: the 2m status line exists; got ${JSON.stringify(status)}`);
    assert.match(second.text,
      /\(run #1\) — run-tests: queued behind pid 777 \(running 1:05 of a ~6 min suite\)\. Do not poll/,
      `the ping must carry the queued line, or the seat reads a queued run as a running one; got ${second.text}`);

    children[0].stderr.emit('data', 'run-tests: lock acquired after 2:10\n');
    t.mock.timers.tick(60000);
    const last = parked().find((r) => r.text.includes('3m 00s'));
    assert.match(last.text, /— run-tests: lock acquired after 2:10\. Do not poll/,
      'the LATEST line wins, so the ping stops saying queued once the lock is taken');
    children[0].emit('exit', 0, null);
    children[0].emit('close', 0, null);
  } finally { cleanup(); }
});

test('the ack rides passively while the RESULT still wakes the seat', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, parked, children, cleanup } = harness(LONG);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    t.mock.timers.tick(180000);

    assert.deepStrictEqual(replies, [],
      'ENTER: nothing active before the run ends — ack and status cost the seat nothing');
    assert.strictEqual(parked().length, 2, 'ack + one status, both parked');

    children[0].stderr.emit('data', '811/811 green\n');
    children[0].emit('exit', 0, null);
    children[0].emit('close', 0, null);

    assert.deepStrictEqual(replies, ['[agent:exec] digest: run #1 811/811 green'],
      'the digest the seat is waiting for must still arrive under its own power, or the run finishes '
      + 'into silence and the seat is back to polling');
    assert.deepStrictEqual(parked().map((r) => r.text.replace(/\. Do not poll.*$/s, '')),
      ['[agent:exec] digest: started (run #1, pid 4242, ceiling 7m)'],
      'it was not parked, and the status line it made stale was dropped');
  } finally { cleanup(); }
});

test('the result line carries the run number, then the unchanged body', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, children, cleanup } = harness(LONG);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    children[0].stderr.emit('data', 'ignored line\n811/811 green\n');
    children[0].emit('exit', 0, null);
    children[0].emit('close', 0, null);

    // ENTER: the prefix is what lets a seat pair a digest with the ack it got
    // minutes earlier; the body after it must still be byte-for-byte the old one.
    assert.strictEqual(replies.at(-1), '[agent:exec] digest: run #1 811/811 green');
  } finally { cleanup(); }
});

test('a nonzero exit is stamped with the same run number through fail()', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, children, cleanup } = harness(LONG);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    children[0].stderr.emit('data', 'boom: cannot start\n');
    children[0].emit('exit', 7, null);
    children[0].emit('close', 7, null);

    // ENTER: the failure path is the one a seat most needs to pair with its ack —
    // an unstamped error reads as belonging to whatever it fired last.
    assert.strictEqual(replies.at(-1), '[agent:exec] digest: run #1 exit 7: boom: cannot start');
  } finally { cleanup(); }
});

test('a short run stays silent — no ack, no status, whatever the def asks for', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, parked, cleanup } = harness({ ...SHORT, statusEveryMs: 30000 });
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    // ENTER: a 10s `clodex-team roster` must not pay a two-line prompt tax to
    // report that it started. The floor is the ceiling, not the cadence: even an
    // explicit statusEveryMs buys nothing below it.
    assert.deepStrictEqual(replies, [], 'nothing at start');
    assert.deepStrictEqual(parked(), [],
      'silent means silent in BOTH classes — a parked ack is cheap, not free: it still lands in a prompt');
    t.mock.timers.tick(9999);
    assert.deepStrictEqual(replies, [], 'and nothing on a tick inside the ceiling');
    assert.deepStrictEqual(parked(), [], 'still nothing parked');
  } finally { cleanup(); }
});

test('the run records of a seat show the run while it runs and after it ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, children, cleanup } = harness(LONG);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();

    // ENTER: 'running' with no endedAt is what a later status query reads to tell
    // a live run from a finished one; a record written only at exit answers the
    // question nobody asks.
    assert.strictEqual(m._execOwnerFor('a').runs.length, 1);
    assert.strictEqual(m._execOwnerFor('a').runs[0].seq, 1);
    assert.strictEqual(m._execOwnerFor('a').runs[0].cmd, 'digest');
    assert.strictEqual(m._execOwnerFor('a').runs[0].pid, 4242);
    assert.strictEqual(m._execOwnerFor('a').runs[0].state, 'running');
    assert.strictEqual(m._execOwnerFor('a').runs[0].endedAt, null);

    t.mock.timers.tick(60000);
    children[0].stderr.emit('data', '811/811 green\n');
    children[0].emit('exit', 0, null);
    children[0].emit('close', 0, null);

    assert.strictEqual(m._execOwnerFor('a').runs[0].state, 'ok');
    assert.strictEqual(m._execOwnerFor('a').runs[0].endedAt, 60000);
    assert.strictEqual(m._execOwnerFor('a').runs[0].tail, 'run #1 811/811 green',
      'the record carries the same string the seat was sent');
  } finally { cleanup(); }
});

test('the record array is capped, dropping the oldest run', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, children, cleanup } = harness(LONG);
  try {
    for (let i = 0; i < 22; i++) {
      m._handleExecIntent(session, 'digest', '{}');
      await settle();
      children[i].emit('exit', 0, null);
      children[i].emit('close', 0, null);
    }
    // ENTER: unbounded, this array grows for the life of a long-lived seat —
    // a lead session runs the suite dozens of times a day.
    assert.strictEqual(m._execOwnerFor('a').runs.length, 20);
    assert.strictEqual(m._execOwnerFor('a').runs[0].seq, 3, 'the oldest two were dropped');
    assert.strictEqual(m._execOwnerFor('a').runs.at(-1).seq, 22, 'and the counter kept climbing');
  } finally { cleanup(); }
});

test('validateExecDef takes a sane statusEveryMs and refuses the rest', () => {
  const base = { argv: ['/bin/true'], schema: { type: 'object' } };
  assert.deepStrictEqual(validateExecDef({ ...base, statusEveryMs: 30000 }), { ok: true });
  // ENTER: the floor is the point — every status line is injected into the
  // caller's prompt, so a 1s cadence costs more than the polling it replaces.
  assert.match(validateExecDef({ ...base, statusEveryMs: 1000 }).error || '', /statusEveryMs/);
  assert.strictEqual(validateExecDef({ ...base, statusEveryMs: 1000 }).ok, false);
  assert.strictEqual(validateExecDef({ ...base, statusEveryMs: '3m' }).ok, false,
    'a duration string is authored as a typo, not honoured as a unit');
});

test('a narrow def replies its LAST stderr line even after 2KB of progress output', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, children, cleanup } = harness(SHORT);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    for (let i = 0; i < 3; i++) children[0].stderr.emit('data', `progress ${i} ${'.'.repeat(1400)}\n`);
    children[0].stderr.emit('data', 'DIGEST 42 passed\n');
    children[0].emit('exit', 0, null);
    children[0].emit('close', 0, null);
    assert.match(replies.at(-1), /DIGEST 42 passed$/);
  } finally { cleanup(); }
});

test('a narrow def that fails replies its LAST stderr line even after 2KB of progress output', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, children, cleanup } = harness(SHORT);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    for (let i = 0; i < 3; i++) children[0].stderr.emit('data', `progress ${i} ${'.'.repeat(1400)}\n`);
    children[0].stderr.emit('data', 'DIGEST 3 failed\n');
    children[0].emit('exit', 1, null);
    children[0].emit('close', 1, null);
    assert.match(replies.at(-1), /exit 1: DIGEST 3 failed$/);
  } finally { cleanup(); }
});

const LONG20 = { ...LONG, timeoutMs: 1200000 };
const statusOf = (rows) => rows.filter((r) => r.text.includes('still running'));

test('three status lines of one run with the seat not taking turns leave only the newest undelivered', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, parked, children, cleanup } = harness(LONG20);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    t.mock.timers.tick(180000);
    t.mock.timers.tick(180000);
    t.mock.timers.tick(180000);
    const status = statusOf(parked());
    assert.strictEqual(status.length, 1, `ENTER: one undelivered status line, got ${JSON.stringify(status)}`);
    assert.match(status[0].text, /still running — 9m 00s of a 20m ceiling \(run #1\)/);
    assert.strictEqual(parked().length, 2, 'the started ack is not a status line and stays');
    children[0].emit('close', 0, null);
  } finally { cleanup(); }
});

test('the result queued after the status lines leaves only the result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, replies, parked, children, cleanup } = harness(LONG20);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    t.mock.timers.tick(180000);
    t.mock.timers.tick(180000);
    t.mock.timers.tick(180000);
    assert.strictEqual(statusOf(parked()).length, 1, 'ENTER: a status line waits undelivered');
    children[0].stderr.emit('data', '811/811 green\n');
    children[0].emit('close', 0, null);
    assert.deepStrictEqual(replies, ['[agent:exec] digest: run #1 811/811 green']);
    assert.deepStrictEqual(statusOf(parked()), [], 'the stale status line is dropped at the result');
    assert.strictEqual(parked().length, 1, 'the ack stays');
  } finally { cleanup(); }
});

test('two concurrent runs each keep their own newest status line', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, parked, children, cleanup } = harness(LONG20);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    t.mock.timers.tick(180000);
    t.mock.timers.tick(180000);
    const status = statusOf(parked()).map((r) => r.text.replace(/\. Do not poll.*$/s, '')).sort();
    assert.deepStrictEqual(status, [
      '[agent:exec] digest: still running — 6m 00s of a 20m ceiling (run #1)',
      '[agent:exec] digest: still running — 6m 00s of a 20m ceiling (run #2)',
    ]);
    children[0].emit('close', 1, null);
    assert.deepStrictEqual(statusOf(parked()).map((r) => r.text.replace(/\. Do not poll.*$/s, '')),
      ['[agent:exec] digest: still running — 6m 00s of a 20m ceiling (run #2)'],
      'the first run\'s result drops only its own status line');
    children[1].emit('close', 1, null);
  } finally { cleanup(); }
});

test('a status line delivered before the next one arrives is not retracted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { m, session, parked, children, cleanup, PENDING_DIR } = harness(LONG20);
  try {
    m._handleExecIntent(session, 'digest', '{}');
    await settle();
    t.mock.timers.tick(180000);
    const delivered = drainPending(PENDING_DIR, 'a', 'test.1');
    assert.ok(delivered.some((x) => x.includes('still running — 3m 00s')), `ENTER: the 3m line was delivered: ${delivered}`);
    t.mock.timers.tick(180000);
    const status = statusOf(parked());
    assert.strictEqual(status.length, 1);
    assert.match(status[0].text, /still running — 6m 00s/);
    children[0].emit('close', 1, null);
  } finally { cleanup(); }
});

test('a passive message without a supersede key is never collapsed', () => {
  const { m, session, parked, cleanup } = harness(LONG20);
  try {
    m._injectTextPassive(session, 'plain one');
    m._injectTextPassive(session, 'plain two');
    m._injectTextPassive(session, 'keyed one', 'k');
    m._injectTextPassive(session, 'keyed two', 'k');
    assert.deepStrictEqual(parked().map((r) => r.text), ['plain one', 'plain two', 'keyed two']);
  } finally { cleanup(); }
});

test('a superseded line is dropped from the hold queue, the inject queue and the stream outbox', () => {
  const { m, cleanup } = harness(LONG20);
  try {
    const dropped = [];
    const outboxItem = (text, key) => {
      const q = { text, origin: 'system' };
      if (key) Object.defineProperty(q, 'supersede', { value: key, enumerable: false });
      return q;
    };
    const s = {
      name: 'b',
      _injectQueue: [{ text: 'held old', opts: { supersede: 'k' } }, { text: 'held other', opts: { supersede: 'j' } }, 'held plain'],
      _injectPtyQueue: { dropSuperseded: (k) => dropped.push(k) },
      outbox: [outboxItem('out old', 'k'), outboxItem('out other', 'j'), outboxItem('out plain')],
    };
    let changed = 0;
    m._streamOutboxChanged = () => { changed += 1; };
    m._dropSuperseded(s, 'k');
    assert.deepStrictEqual(s._injectQueue.map((e) => (typeof e === 'string' ? e : e.text)), ['held other', 'held plain']);
    assert.deepStrictEqual(s.outbox.map((q) => q.text), ['out other', 'out plain']);
    assert.deepStrictEqual(dropped, ['k']);
    assert.strictEqual(changed, 1);
  } finally { cleanup(); }
});
