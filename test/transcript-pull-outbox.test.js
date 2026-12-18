'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const fs = require('node:fs');
const path = require('node:path');

const { registerIpcHandlers } = require('../ipc-handlers');
const { pathFor } = require('../clodex-paths');
const { mkTmpRoot } = require('./lib/tmp-roots');

test('transcript:pull on a stream seat with no transcript yet still carries its queued outbox rows', () => {
  const reg = mkTmpRoot('ipc-tpull-');
  const handlers = new Map();
  const seat = { name: 'fresh', agentType: 'claude', io: 'stream', _dead: false };
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {}, debug() {} },
    REGISTRY_DIR: reg,
    manager: {
      sessions: new Map([['fresh', seat]]),
      seatOutbox: (n) => (n === 'fresh' ? { rev: 3, items: [{ text: 'queued', origin: 'operator', images: 0 }] } : null),
      seatPermissions: () => null,
      compactNoticesFor: () => null,
      _sendToSession() {},
    },
  });
  const pull = handlers.get('transcript:pull');
  assert.strictEqual(typeof pull, 'function', 'ENTER: transcript:pull registered');
  const res = pull(null, 'fresh');
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(res.records, []);
  assert.deepStrictEqual(res.outbox, [{ text: 'queued', origin: 'operator', images: 0 }]);
  assert.strictEqual(res.rev, '-:o3');
});

function pullFixture(perms) {
  const handlers = new Map();
  const seat = { name: 'st', agentType: 'claude', io: 'stream', _dead: false, workspaceId: 'ws-1' };
  const calls = [];
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {}, debug() {} },
    REGISTRY_DIR: mkTmpRoot('ipc-tpull-'),
    surfaceOfSender: (e) => e.surface,
    workspaceOfSender: (e) => e.ws,
    manager: {
      sessions: new Map([['st', seat]]),
      seatOutbox: () => ({ rev: 3, items: [] }),
      seatPermissions: () => perms,
      seatPermission: (...a) => { calls.push(a); return { ok: true }; },
      seatInterrupt: (...a) => { calls.push(['interrupt', ...a]); return { ok: true }; },
      seatCommands: (...a) => { calls.push(['commands', ...a]); return { ok: true, commands: [] }; },
      seatControl: (...a) => { calls.push(['control', ...a]); return { ok: true }; },
      seatSend: (...a) => { calls.push(['send', ...a]); return { ok: true }; },
      seatDraft: (...a) => { calls.push(['draft', ...a]); },
      compactNoticesFor: () => null,
      _sendToSession() {},
    },
  });
  return { handlers, calls };
}

test('transcript:pull carries pending stream permissions and folds their rev into the pull rev', () => {
  const item = { id: 'r1', toolName: 'Bash', displayName: 'Run', description: null, preview: 'ls', input: null, choices: [], ts: 1 };
  const f = pullFixture({ rev: 7, items: [item] });
  const res = f.handlers.get('transcript:pull')(null, 'st');
  assert.strictEqual(res.rev, '-:o3:p7');
  assert.deepStrictEqual(res.permissions, [item]);
  const none = pullFixture(null).handlers.get('transcript:pull')(null, 'st');
  assert.strictEqual(none.rev, '-:o3');
  assert.strictEqual('permissions' in none, false);
});

test('seat:permission serves the web surface, refuses a foreign workspace, and passes ids through as strings', () => {
  const f = pullFixture(null);
  const answer = f.handlers.get('seat:permission');
  assert.deepStrictEqual(answer({ surface: 'desktop', ws: 'ws-2' }, 'st', 'r1', 'y'), { ok: false, error: 'no such session in this workspace' });
  assert.deepStrictEqual(f.calls, []);
  assert.deepStrictEqual(answer({ surface: 'web', ws: 'ws-1' }, 'st', 'r1', 'y'), { ok: true });
  assert.deepStrictEqual(answer({ surface: 'desktop', ws: 'ws-1' }, 'st', 5, 'y'), { ok: true });
  assert.deepStrictEqual(f.calls, [['st', 'r1', 'y', 'desktop'], ['st', '5', 'y', 'desktop']]);
});

test('seat:interrupt refuses a foreign workspace, else answers with seatInterrupt on web and desktop', () => {
  const f = pullFixture(null);
  const interrupt = f.handlers.get('seat:interrupt');
  assert.deepStrictEqual(interrupt({ surface: 'desktop', ws: 'ws-2' }, 'st'), { ok: false, error: 'no such session in this workspace' });
  assert.deepStrictEqual(interrupt({ surface: 'desktop', ws: 'ws-1' }, 'ghost'), { ok: false, error: 'no such session in this workspace' });
  assert.deepStrictEqual(f.calls, []);
  assert.deepStrictEqual(interrupt({ surface: 'web', ws: 'ws-1' }, 'st'), { ok: true });
  assert.deepStrictEqual(interrupt({ surface: 'desktop', ws: 'ws-1' }, 'st'), { ok: true });
  assert.deepStrictEqual(f.calls, [['interrupt', 'st'], ['interrupt', 'st']]);
});

for (const [channel, args, call] of [['seat:commands', [], ['commands', 'st']], ['seat:control', ['compact'], ['control', 'st', 'compact']]]) {
  test(`${channel} refuses a foreign workspace, else answers from the manager on web and desktop`, () => {
    const f = pullFixture(null);
    const fn = f.handlers.get(channel);
    assert.deepStrictEqual(fn({ surface: 'desktop', ws: 'ws-2' }, 'st', ...args), { ok: false, error: 'no such session in this workspace' });
    assert.deepStrictEqual(f.calls, []);
    assert.strictEqual(fn({ surface: 'web', ws: 'ws-1' }, 'st', ...args).ok, true);
    assert.strictEqual(fn({ surface: 'desktop', ws: 'ws-1' }, 'st', ...args).ok, true);
    assert.deepStrictEqual(f.calls, [call, call]);
  });
}

test('seat:send from the web surface reaches seatSend with the text, and refuses a foreign workspace', () => {
  const f = pullFixture(null);
  const send = f.handlers.get('seat:send');
  assert.deepStrictEqual(send({ surface: 'web', ws: 'ws-2' }, 'st', 'hello'), { ok: false, error: 'no such session in this workspace' });
  assert.deepStrictEqual(f.calls, []);
  assert.deepStrictEqual(send({ surface: 'web', ws: 'ws-1' }, 'st', 'hello'), { ok: true });
  assert.deepStrictEqual(f.calls, [['send', 'st', 'hello', []]]);
});

test('seat:draft from the web surface reaches seatDraft, and a foreign workspace is dropped', () => {
  const f = pullFixture(null);
  const draft = f.handlers.get('seat:draft');
  draft({ surface: 'web', ws: 'ws-2' }, 'st', 'typed');
  assert.deepStrictEqual(f.calls, []);
  draft({ surface: 'web', ws: 'ws-1' }, 'st', 'typed');
  assert.deepStrictEqual(f.calls, [['draft', 'st', 'typed']]);
});

function seatPull(seat, transcriptText = null) {
  const handlers = new Map();
  const reg = mkTmpRoot('ipc-tpull-');
  if (transcriptText != null) {
    const link = pathFor(reg, seat.name, 'transcript');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.writeFileSync(link, transcriptText);
  }
  const item = { id: 'r1', toolName: 'commandExecution', displayName: 'Shell command', description: null, preview: 'ls', input: null, choices: [], ts: 1 };
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {}, debug() {} },
    REGISTRY_DIR: reg,
    manager: {
      sessions: new Map([[seat.name, seat]]),
      seatOutbox: () => ({ rev: 2, items: [{ text: 'q', origin: 'operator', images: 0 }] }),
      seatPermissions: () => ({ rev: 4, items: [item] }),
      compactNoticesFor: () => null,
      _sendToSession() {},
    },
  });
  const res = handlers.get('transcript:pull')(null, seat.name);
  const live = seat._dead;
  seat._dead = true;
  handlers.get('transcript:pull')(null, seat.name);
  seat._dead = live;
  return { res, item };
}

test('transcript:pull on a codex stream seat with no transcript link carries its outbox and permission cards with no records', () => {
  const { res, item } = seatPull({ name: 'cx', agentType: 'codex', io: 'stream', _dead: false });
  assert.deepStrictEqual(res, {
    ok: false, reason: 'unavailable', rev: '-:o2:p4', records: [],
    outbox: [{ text: 'q', origin: 'operator', images: 0 }], permissions: [item],
  });
});

test('transcript:pull on a codex pty seat with no transcript link carries its outbox and permission cards with no records', () => {
  const { res, item } = seatPull({ name: 'cp', agentType: 'codex', io: 'pty', _dead: false });
  assert.deepStrictEqual(res, {
    ok: false, reason: 'unavailable', rev: '-:o2:p4', records: [],
    outbox: [{ text: 'q', origin: 'operator', images: 0 }], permissions: [item],
  });
});

const MUSE_TURN = ['muse-intent', 'muse-reply']
  .map((f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'transcript-records', `${f}.jsonl`), 'utf8')).join('');

test('transcript:pull on a muse stream seat with a readable transcript serves its records beside the outbox', () => {
  const { res } = seatPull({ name: 'muse', agentType: 'muse', io: 'stream', _dead: false }, MUSE_TURN);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.rev, '1:o2:p4');
  assert.deepStrictEqual(res.records.map((r) => [r.kind, r.text]), [['prompt', 'what model are you?'], ['assistant', "I'm Muse Code powered by Meta Muse Spark."]]);
});

test('transcript:pull on a muse pty seat with a readable transcript serves its records beside the outbox', () => {
  const { res } = seatPull({ name: 'mp', agentType: 'muse', io: 'pty', _dead: false }, MUSE_TURN);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.rev, '1:o2:p4');
  assert.deepStrictEqual(res.records.map((r) => [r.kind, r.text]), [['prompt', 'what model are you?'], ['assistant', "I'm Muse Code powered by Meta Muse Spark."]]);
});

test('transcript:pull on a seat that is not an agent type is the bare not-agent result', () => {
  const { res } = seatPull({ name: 'sh', agentType: 'shell', io: 'pty', _dead: false });
  assert.deepStrictEqual(res, { ok: false, reason: 'not-agent' });
});

function revPull(box, notices) {
  const handlers = new Map();
  const reg = mkTmpRoot('ipc-tpull-');
  const link = pathFor(reg, 'rv', 'transcript');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.writeFileSync(link, MUSE_TURN);
  const seat = { name: 'rv', agentType: 'muse', io: 'stream', _dead: false };
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {}, debug() {} },
    REGISTRY_DIR: reg,
    manager: {
      sessions: new Map([['rv', seat]]),
      seatOutbox: () => box,
      seatPermissions: () => null,
      compactNoticesFor: () => notices,
      _sendToSession() {},
    },
  });
  const pull = (...a) => handlers.get('transcript:pull')(null, 'rv', ...a);
  return { pull, close: () => { seat._dead = true; pull(); } };
}

const NOTICES = { rev: 5, notices: [] };
for (const [label, box, notices, rev] of [['with an outbox', { rev: 2, items: [] }, NOTICES, '1:5:o2'], ['with no outbox', null, NOTICES, '1:5'], ['with no outbox or notices', null, null, 1]]) {
  test(`transcript:pull ${label}: the caller's own rev answers unchanged with no records, any other rev or none answers the records`, (t) => {
    const { pull, close } = revPull(box, notices);
    t.after(close);
    const first = pull();
    assert.strictEqual(first.rev, rev);
    assert.strictEqual(first.records.length, 2);
    assert.deepStrictEqual(pull(rev), { ok: true, rev, unchanged: true });
    const stale = pull('0:5:o2');
    assert.strictEqual(stale.rev, rev);
    assert.strictEqual(stale.records.length, 2);
    assert.strictEqual('unchanged' in stale, false);
    assert.strictEqual(pull(null).records.length, 2);
    assert.strictEqual(pull().records.length, 2);
  });
}

test('transcript:pull after the transcript link repoints answers the new records to a caller holding the old rev', (t) => {
  const handlers = new Map();
  const reg = mkTmpRoot('ipc-tpull-');
  const link = pathFor(reg, 'rp', 'transcript');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const a = path.join(reg, 'a.jsonl');
  const b = path.join(reg, 'b.jsonl');
  fs.writeFileSync(a, MUSE_TURN);
  fs.writeFileSync(b, `${JSON.stringify({ type: 'user', message: { content: 'after clear' } })}\n`);
  fs.symlinkSync(a, link);
  const seat = { name: 'rp', agentType: 'muse', io: 'stream', _dead: false };
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {}, debug() {} },
    REGISTRY_DIR: reg,
    manager: {
      sessions: new Map([['rp', seat]]),
      seatOutbox: () => null,
      seatPermissions: () => null,
      compactNoticesFor: () => null,
      _sendToSession() {},
    },
  });
  const pull = (...a2) => handlers.get('transcript:pull')(null, 'rp', ...a2);
  t.after(() => { seat._dead = true; pull(); });
  const before = pull();
  assert.strictEqual(before.records.length, 2);
  fs.unlinkSync(link);
  fs.symlinkSync(b, link);
  const after = pull(before.rev);
  assert.strictEqual('unchanged' in after, false);
  assert.deepStrictEqual(after.records.map((r) => r.text), ['after clear']);
});

for (const [label, box] of [['with an outbox', { rev: 2, items: [] }], ['with no outbox', null]]) {
  test(`transcript:pull ${label} passes source through on the full response and omits it on unchanged`, (t) => {
    const { pull, close } = revPull(box, null);
    t.after(close);
    const first = pull();
    assert.match(first.source, /^[0-9a-f]{16}:0$/);
    assert.strictEqual(Array.isArray(first.outbox), !!box, 'ENTER: the variant under test');
    const same = pull(first.rev);
    assert.strictEqual(same.unchanged, true);
    assert.strictEqual('source' in same, false);
  });
}

test('transcript:pull MF3 identity: repointing between two session.jsonl files changes source and the new line:0 run starts closed', (t) => {
  const { fakeDocument } = require('./lib/fake-dom');
  const { createTranscriptRows } = require('../renderer/transcript-rows');
  const handlers = new Map();
  const reg = mkTmpRoot('ipc-tpull-');
  const link = pathFor(reg, 'mf', 'transcript');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const line = (o) => JSON.stringify(o);
  const body = (said) => `${line({ type: 'user', message: { content: said } })}\n${line({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: `t-${said}`, name: 'Bash', input: { command: 'ls' } }] } })}\n`;
  for (const d of ['A', 'B']) {
    fs.mkdirSync(path.join(reg, d));
    fs.writeFileSync(path.join(reg, d, 'session.jsonl'), body(d));
  }
  fs.symlinkSync(path.join(reg, 'A', 'session.jsonl'), link);
  const seat = { name: 'mf', agentType: 'claude', io: 'stream', _dead: false };
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {}, debug() {} },
    REGISTRY_DIR: reg,
    manager: {
      sessions: new Map([['mf', seat]]),
      seatOutbox: () => null,
      seatPermissions: () => null,
      compactNoticesFor: () => null,
      _sendToSession() {},
    },
  });
  const pull = (...a) => handlers.get('transcript:pull')(null, 'mf', ...a);
  t.after(() => { seat._dead = true; pull(); });
  const doc = fakeDocument();
  const pane = doc.createElement('div');
  const rows = createTranscriptRows(doc, pane, { mode: 'conversation' });
  const toggle = () => pane.childNodes.flatMap((n) => n.childNodes).find((n) => /\btr-run-toggle\b/.test(n.className));
  const before = pull();
  assert.strictEqual(before.records[0].id, 'line:0');
  rows.render(before.records, before.source);
  toggle().listeners.click();
  assert.strictEqual(toggle().getAttribute('aria-expanded'), 'true', 'ENTER: the line:0 run was open before the repoint');
  fs.unlinkSync(link);
  fs.symlinkSync(path.join(reg, 'B', 'session.jsonl'), link);
  const after = pull(before.rev);
  assert.deepStrictEqual([after.records[0].id, after.records[0].text], ['line:0', 'B']);
  assert.notStrictEqual(after.source, before.source);
  rows.render(after.records, after.source);
  assert.strictEqual(toggle().getAttribute('aria-expanded'), 'false');
});

for (const [row, seatFields, reason] of [
  ['a fresh seat with no turn', {}, 'not-started'],
  ['a resumed seat with no turn', { bootResumeId: 'sess-r' }, 'unavailable'],
  ['a fresh seat after a turn', { _turnStartedAt: 1000 }, 'unavailable'],
]) {
  test(`transcript:pull on a dangling link for ${row} fails ${reason}`, () => {
    const reg = mkTmpRoot('ipc-tpull-');
    const link = pathFor(reg, 'pty', 'transcript');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(reg, 'project', 'sid.jsonl'), link);
    const handlers = new Map();
    const seat = { name: 'pty', agentType: 'claude', _dead: false, bootResumeId: null, ...seatFields };
    registerIpcHandlers({
      handle: (ch, fn) => handlers.set(ch, fn),
      on: (ch, fn) => handlers.set(ch, fn),
      log: { info() {}, error() {}, warn() {}, debug() {} },
      REGISTRY_DIR: reg,
      manager: {
        sessions: new Map([['pty', seat]]),
        seatOutbox: () => null,
        seatPermissions: () => null,
        compactNoticesFor: () => null,
        _sendToSession() {},
      },
    });
    assert.deepStrictEqual(handlers.get('transcript:pull')(null, 'pty'), { ok: false, reason });
  });
}
