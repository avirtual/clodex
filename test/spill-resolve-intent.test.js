'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { writeSpill, spillPathFor, pointerOf } = require('../intent-spill');
const { shadowIntentKey, parseIntent, looksLikeIntent } = require('../intent-scanner');
const { IntentDeduper } = require('../wire-intents');
const { SpillFilter } = require('../wire/spill');

const BIG = `spec line one\n${'z'.repeat(1200)}\nlast line`;

const BOUNCE = (label, head, token, noun) => [
  `[agent] Not executed: your \`${label}\` carried, where the body belongs, this line you did not write:`,
  `\`${token}\``,
  `That line is a ${noun}, Clodex's transcript rendering of a body you wrote earlier (it replaces the text to save context). `
    + 'It is never typed by you, and nothing was saved, sent or filed.',
  'Emit the complete intent again with the body written out in full:',
  `\\${head}`,
  '<the full body, written out>',
  '\\[agent:end]',
].join('\n');

function mkH(overrides = {}) {
  const root = mkTmpRoot('clodex-spill-');
  const injected = [];
  const broadcasts = [];
  const errors = [];
  const notes = [];
  const tasks = [];
  const contexts = [];
  const dms = [];
  const reminds = [];
  const inbox = [];
  const entry = overrides.entry === undefined ? null : overrides.entry;
  delete overrides.entry;

  const m = mk({
    REGISTRY_DIR: root,
    MSG_DIR: path.join(root, 'messages'),
    PENDING_DIR: path.join(root, 'pending'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    getPersistence: () => ({ list: () => [], get: () => entry }),
    getNotifications: () => ({ add: (rec) => { inbox.push(rec); return { id: `n${inbox.length}`, ...rec }; } }),
    MSG_MAX_AGE: 1800,
    parseIntent,
    looksLikeIntent,
    execBodyCap: 64 * 1024,
    log: {
      info: () => {}, debug: () => {}, warn: () => {},
      error: (...a) => errors.push(a.join(' ')),
    },
    ...overrides,
  });
  m._injectText = (s, text, opts) => injected.push({ text, opts: opts || null });
  m._broadcast = (ch, msg) => broadcasts.push(msg);
  m._raiseNote = (from, body) => notes.push({ from, body });
  m._handleTask = (s, intent) => tasks.push(intent);
  m._handleContextIntent = (s, sub, body) => contexts.push({ sub, body });
  m._handleRemindIntent = (s, spec, body) => reminds.push({ spec, body });
  m._gatedDeliver = (to, from, body) => {
    dms.push({ to, from, body });
    return { parked: false, held: false, superseded: null };
  };
  m.sessions.set('lead', { name: 'lead', agentType: 'claude', workspaceId: 'ws1' });
  m.sessions.set('bob', { name: 'bob', agentType: 'claude', workspaceId: 'ws1' });
  return { m, root, injected, broadcasts, errors, notes, tasks, contexts, dms, reminds, inbox };
}

test('the REAL _handleIntent substitutes a whole-body pointer before dispatch, which is the only reason every dispatch path gets it', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  assert.ok(id, 'ENTER: the fixture must have written a spill file');

  await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `@spill:${id}` });

  assert.strictEqual(h.tasks.length, 1, 'the ticket still dispatched');
  assert.strictEqual(h.tasks[0].body, BIG,
    'and it carries the FILE body — wire, jsonl, recovery replay and the PTY scan all funnel through '
    + 'this one method, so a resolver anywhere else leaves three of the four carrying a 23-byte pointer');
  assert.deepStrictEqual(h.tasks[0].spill, { id, path: spillPathFor(h.root, 'lead', id) },
    'the provenance rides the intent so a consumer can say where the body came from');
});

test('a TITLED pointer resolves, and the title is discarded — the file is authoritative', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);

  await h.m._handleIntent('lead', {
    type: 'task', sub: 'add', body: `a title that does NOT match the file @spill:${id}`,
  });

  assert.strictEqual(h.tasks.length, 1);
  assert.strictEqual(h.tasks[0].body, BIG,
    'the transcript title is display only, so an edited or stale one cannot change one byte of the spec');
  assert.deepStrictEqual(h.tasks[0].spill, { id, path: spillPathFor(h.root, 'lead', id) });
});

test('a title over 300 chars is NOT a pointer, so a spec that happens to end in one is dispatched whole', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  const body = `${'t'.repeat(301)} @spill:${id}`;

  await h.m._handleIntent('lead', { type: 'task', sub: 'add', body });

  assert.strictEqual(h.tasks[0].body, body,
    'the tee never emits a title this long, so a line that carries one is prose the resolver must not eat');
  assert.deepStrictEqual(h.errors, []);
});

test('a pointer that is not the tail of a ONE-line body is prose, titled or not', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  for (const body of [`title @spill:${id}\nand more`, `first line\ntitle @spill:${id}`,
    `title @spill:${id} trailing`, `title  @spill:${id}`]) {
    h.tasks.length = 0;
    await h.m._handleIntent('lead', { type: 'task', sub: 'add', body });
    assert.strictEqual(h.tasks[0].body, body, `not a pointer line: ${JSON.stringify(body)}`);
  }
});

test('shout is a spill verb: the operator inbox gets the FILE body, never the pointer', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);

  await h.m._handleIntent('lead', {
    type: 'shout', body: `spec line one @spill:${id}`,
  });

  assert.deepStrictEqual(h.inbox.map((r) => r.body), [BIG],
    'an operator reads the note in the inbox, so a 23-byte pointer there is a note with no content');
  assert.strictEqual(h.inbox[0].from, 'lead');
  assert.deepStrictEqual(h.notes.map((n) => n.body), [BIG], 'and the OS notification previews the real text');
  assert.deepStrictEqual(h.injected.map((i) => i.text), ['[agent:shout] note n1 raised'],
    'only the acknowledgement reached the seat, no bounce: the body was there, it just arrived as a pointer');
});

test('every spill verb resolves: task add/respec/reject/done, dm, shout; a context handoff is not one, so a pointer there is refused as typed', async () => {
  for (const [type, sub] of [['task', 'add'], ['task', 'respec'], ['task', 'reject'], ['task', 'done']]) {
    const h = mkH();
    const id = writeSpill(h.root, 'lead', BIG);
    await h.m._handleIntent('lead', { type, sub, body: `@spill:${id}` });
    assert.strictEqual(h.tasks.length, 1, `${type} ${sub} dispatched`);
    assert.strictEqual(h.tasks[0].body, BIG, `${type} ${sub} resolved`);
  }
  for (const sub of ['compact', 'clear', 'reload']) {
    const h = mkH();
    const id = writeSpill(h.root, 'lead', BIG);
    await h.m._handleIntent('lead', { type: 'context', sub, body: `@spill:${id}` });
    assert.deepStrictEqual(h.contexts, [],
      `context ${sub} is not a spill verb: the tee never files its body, so a pointer there can only have been typed`);
    assert.strictEqual(h.injected.length, 1);
    assert.strictEqual(h.injected[0].text, BOUNCE(`context ${sub}`, `[agent:context ${sub}]`, `@spill:${id}`, 'spill pointer'));
  }
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  await h.m._handleIntent('lead', { type: 'shout', body: `@spill:${id}` });
  assert.deepStrictEqual(h.inbox.map((r) => r.body), [BIG], 'shout resolved');

  const d = mkH();
  const did = writeSpill(d.root, 'lead', BIG);
  await d.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `@spill:${did}` });
  assert.deepStrictEqual(d.dms, [{ to: 'bob', from: 'lead', body: BIG }], 'dm resolved');
});

test('memory remember is not a spill verb, so a pointer in one is never resolved — even one naming a real file is refused as typed', async () => {
  const h = mkH();
  const memos = [];
  h.m._handleMemoryIntent = (s, sub, body) => memos.push({ sub, body });
  const id = writeSpill(h.root, 'lead', BIG);
  await h.m._handleIntent('lead', { type: 'memory', sub: 'remember', body: `@spill:${id}` });
  assert.deepStrictEqual(memos, [], 'a memo the seat cannot see is a memo it did not make, and a pointer is not a memo');
  assert.strictEqual(h.injected.length, 1);
  assert.strictEqual(h.injected[0].text, BOUNCE('memory remember', '[agent:memory remember]', `@spill:${id}`, 'spill pointer'));
});

test('a non-spill verb never resolves, which is what makes a cross-seat read inexpressible; the shape alone is refused', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  await h.m._handleIntent('lead', { type: 'remind', spec: 'in 5m', body: `@spill:${id}` });
  assert.deepStrictEqual(h.reminds, [],
    "a peer's pointer pasted into an unheld verb is not read from disk at all — the receiver copying it "
    + "into its OWN intent would resolve against the RECEIVER's directory — and the tee never files this verb, so it was typed");
  assert.strictEqual(h.injected.length, 1);
  assert.strictEqual(h.injected[0].text, BOUNCE('remind', '[agent:remind in 5m]', `@spill:${id}`, 'spill pointer'));
});

const TYPED = (label, id) => BOUNCE(label, `[agent:${label}]`, `@spill:${id}`, 'spill pointer');

test('t1062: memory remember ending in a typed pointer is NOT saved, and the bounce names the verb and what did not happen', async () => {
  const h = mkH({ shadowIntentKey });
  const memos = [];
  h.m._handleMemoryIntent = (s, sub, body) => memos.push({ sub, body });
  const rows = [];
  h.m._shadowLog = (row) => rows.push(row);
  const body = 'scope=clodex The mid-turn strip\'s cost is ONE extra read of th… @spill:e1b9f4d5c3a27b08';
  await h.m._handleIntent('lead', { type: 'memory', sub: 'remember', body });
  assert.deepStrictEqual(memos, [], 'a dangling pointer is not a fact; the store is never written');
  assert.deepStrictEqual(h.injected.map((i) => i.text), [TYPED('memory remember', 'e1b9f4d5c3a27b08')]);
  assert.deepStrictEqual(h.injected[0].opts, { parkable: true });
  assert.deepStrictEqual(rows.filter((r) => r.type === 'spill-typed').map((r) => [r.verb, r.pointer]),
    [['memory.remember', '@spill:e1b9f4d5c3a27b08']]);
  assert.ok(h.broadcasts.some((b) => b.type === 'intent' && /memory\.remember dropped: its body was a pointer/.test(b.body)));
  assert.deepStrictEqual(h.notes, []);
  assert.deepStrictEqual(h.errors, []);
});

test('t1062: a fabricated title longer than 299 chars — past what pointerOf reads as titled — is still refused on a non-spill verb', async () => {
  const h = mkH();
  const memos = [];
  h.m._handleMemoryIntent = (s, sub, body) => memos.push({ sub, body });
  const body = `scope=clodex The mid-turn thinking strip's cost is ONE extra uncached read of the whole context on every turn that carries it, measured at 41k ${'and more '.repeat(20)}@spill:e1b9f4d5c3a27b08`;
  assert.ok(body.indexOf(' @spill:') > 299, 'ENTER: the title alone overruns TITLED_POINTER_RE');
  assert.strictEqual(pointerOf(body), null, 'ENTER: pointerOf does not see it, which is why the guard reads the tail itself');
  await h.m._handleIntent('lead', { type: 'memory', sub: 'remember', body });
  assert.deepStrictEqual(memos, []);
  assert.strictEqual(h.injected.length, 1);
  assert.strictEqual(h.injected[0].text, TYPED('memory remember', 'e1b9f4d5c3a27b08'));
});

test('t1062: a context compact whose handoff is a typed pointer does not run, and the bounce names `context compact`', async () => {
  const h = mkH();
  await h.m._handleIntent('lead', { type: 'context', sub: 'compact', body: '@spill:0123456789abcdef' });
  assert.deepStrictEqual(h.contexts, [], 'the compact did not happen');
  assert.deepStrictEqual(h.injected.map((i) => i.text), [TYPED('context compact', '0123456789abcdef')]);
});

test('t1062: a pointer MENTIONED mid-body is prose — the refusal is on a trailing token only', async () => {
  const h = mkH();
  const memos = [];
  h.m._handleMemoryIntent = (s, sub, body) => memos.push({ sub, body });
  const body = 'scope=clodex the tee writes one file per body; see @spill:0123456789abcdef in the log for the shape, then the ack line';
  await h.m._handleIntent('lead', { type: 'memory', sub: 'remember', body });
  assert.deepStrictEqual(memos, [{ sub: 'remember', body }], 'saved as written');
  assert.deepStrictEqual(h.injected, []);
});

test('t1065: a non-spill verb ending in the filed-at tail is refused with the verb-naming bounce, the tail as the pointer', async () => {
  const h = mkH({ shadowIntentKey });
  const memos = [];
  h.m._handleMemoryIntent = (s, sub, body) => memos.push({ sub, body });
  const rows = [];
  h.m._shadowLog = (row) => rows.push(row);
  const id = writeSpill(h.root, 'lead', BIG);
  const tail = `1.2 KB filed at ${spillPathFor(h.root, 'lead', id)}`;
  const body = `scope=clodex The mid-turn strip's cost is ONE extra read of th… — ${tail}`;
  await h.m._handleIntent('lead', { type: 'memory', sub: 'remember', body });
  assert.deepStrictEqual(memos, [], 'a real file behind the tail changes nothing: the verb is not one the tee files, so the agent typed it');
  assert.deepStrictEqual(h.injected.map((i) => i.text), [BOUNCE('memory remember', '[agent:memory remember]', tail, 'spill pointer')]);
  assert.deepStrictEqual(rows.filter((r) => r.type === 'spill-typed').map((r) => [r.verb, r.pointer]), [['memory.remember', tail]]);

  await h.m._handleIntent('lead', { type: 'context', sub: 'clear', body: `858 B of prose filed at ${spillPathFor(h.root, 'lead', id)}` });
  assert.deepStrictEqual(h.contexts, [], 'the clear did not happen');
  assert.strictEqual(h.injected[1].text, BOUNCE('context clear', '[agent:context clear]', `858 B of prose filed at ${spillPathFor(h.root, 'lead', id)}`, 'spill pointer'));

  const named = `scope=clodex the spec is filed at ${spillPathFor(h.root, 'lead', id)}`;
  await h.m._handleIntent('lead', { type: 'memory', sub: 'remember', body: named });
  assert.deepStrictEqual(memos, [{ sub: 'remember', body: named }], 'a path named without the size the tee writes is saved as written');
  assert.strictEqual(h.injected.length, 2);
});

test('t1065: a spill verb whose body is the new stub resolves from the terminal scan and is refused from the wire', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  const tail = `1.2 KB filed at ${spillPathFor(h.root, 'lead', id)}`;
  await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `spec line one — ${tail}` });
  assert.strictEqual(h.tasks.length, 1);
  assert.strictEqual(h.tasks[0].body, BIG, 'the file is the body');
  assert.deepStrictEqual(h.tasks[0].spill, { id, path: spillPathFor(h.root, 'lead', id) });
  await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: tail, fromWire: true });
  assert.deepStrictEqual(h.dms, []);
  assert.strictEqual(h.injected.length, 1);
  assert.strictEqual(h.injected[0].text, BOUNCE('dm', '[agent:dm bob]', tail, 'spill pointer'));
  const gone = `858 B filed at ${spillPathFor(h.root, 'lead', '0123456789abcdef')}`;
  await h.m._handleIntent('lead', { type: 'shout', body: gone });
  assert.strictEqual(h.errors.length, 1);
  assert.match(h.errors[0], /body pointer 858 B filed at \/.*\/0123456789abcdef\.md names no spill file Clodex wrote \(missing\)/);
});

test('a dm resolves BEFORE routing, so the recipient is injected the full message', async () => {
  const h = mkH({ shouldHoldDm: require('../proxy-util').shouldHoldDm });
  delete h.m._gatedDeliver;
  const bob = h.m.sessions.get('bob');
  bob.activityState = 'thinking';
  const id = writeSpill(h.root, 'lead', BIG);

  await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `first line @spill:${id}` });

  assert.strictEqual(h.injected.length, 1, 'exactly one delivery, and no bounce');
  assert.ok(h.injected[0].text.includes(`spec line one\n│ ${'z'.repeat(1200)}\n│ last line`),
    'the REAL delivery path carries the file body: the resolve sits above `case \'dm\'`, so '
    + `_deliverMessage never sees a pointer. Got: ${JSON.stringify(h.injected[0].text.slice(0, 120))}`);
  assert.ok(!h.injected[0].text.includes(`@spill:${id}`),
    'and no pointer survives into the recipient\'s transcript — it would resolve in the wrong dir');
});

test('a task done report resolves before the ticket handler, which is what the lead reads', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);

  await h.m._handleIntent('lead', { type: 'task', sub: 'done', id: 't1', body: `@spill:${id}` });

  assert.strictEqual(h.tasks.length, 1, 'the close still dispatched');
  assert.strictEqual(h.tasks[0].body, BIG,
    'the report arrives whole at the ticket store; a 23-byte pointer there is a closed ticket '
    + 'whose report nobody can read');
  assert.deepStrictEqual(h.tasks[0].spill, { id, path: spillPathFor(h.root, 'lead', id) });
});

test('a dm whose pointer file is gone BOUNCES rather than delivering the pointer text', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  fs.rmSync(spillPathFor(h.root, 'lead', id));

  await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `@spill:${id}` });

  assert.deepStrictEqual(h.dms, [], 'nothing was delivered');
  assert.strictEqual(h.injected.length, 1, 'exactly one bounce, at the sender');
  assert.match(h.injected[0].text, /^\[agent:dm\] error: your body arrived as a pointer that Clodex never wrote/);
  assert.strictEqual(h.errors.length, 1);
  assert.match(h.errors[0], /names no spill file Clodex wrote \(missing\)/);
  assert.strictEqual(h.notes.length, 1, 'and the operator is raised a note');
});

test('text AFTER the pointer is PROSE and is used verbatim; surrounding whitespace alone still resolves', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  for (const body of [`@spill:${id} plus`, `@spill:${id}\n\nmore`, `see @spill:${id} and more`]) {
    h.tasks.length = 0;
    await h.m._handleIntent('lead', { type: 'task', sub: 'add', body });
    assert.strictEqual(h.tasks[0].body, body,
      `the pointer must END the one line it sits on: ${JSON.stringify(body)}`);
  }
  h.tasks.length = 0;
  await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: ` @spill:${id}\n` });
  assert.strictEqual(h.tasks[0].body, BIG,
    'the tee emits the pointer alone on the head line and a consumer may have trimmed it or not');
});

test('a malformed id never parses as a pointer, so it dispatches as prose rather than being dropped', async () => {
  const h = mkH();
  for (const body of ['@spill:0123456789abcde', '@spill:0123456789ABCDEF', '@spill:0123456789abcdef0']) {
    h.tasks.length = 0;
    h.errors.length = 0;
    await h.m._handleIntent('lead', { type: 'task', sub: 'add', body });
    assert.strictEqual(h.tasks.length, 1,
      `dispatched as the spec it is (${body}) — a 15-hex or uppercase spelling is a spec that mentions `
      + '@spill:, not a failed resolution, and dropping it would destroy a real ticket body');
    assert.strictEqual(h.tasks[0].body, body);
    assert.deepStrictEqual(h.errors, [], 'and nothing was logged as unresolvable');
  }
});

test('a DENIED spill verb with a broken pointer is told its BODY is gone, which only resolution above the gate can say', async () => {
  const h = mkH({ entry: { name: 'lead', intents: ['dm'] } });
  const id = writeSpill(h.root, 'lead', BIG);
  fs.rmSync(spillPathFor(h.root, 'lead', id));

  await h.m._handleIntent('lead', { type: 'shout', body: `@spill:${id}` });

  assert.deepStrictEqual(h.inbox, [], 'the denied verb still did not run');
  assert.strictEqual(h.injected.length, 1, 'exactly one bounce, not one of each');
  assert.match(h.injected[0].text, /your body arrived as a pointer that Clodex never wrote/, h.injected[0].text);
  assert.ok(!/is disabled for this session/.test(h.injected[0].text),
    'the disabled bounce is what the seat gets BELOW the gate, and it hides the lost body');
  assert.strictEqual(h.errors.length, 1);
  assert.strictEqual(h.notes.length, 1);
});

test('a denied spill verb with a GOOD pointer resolves first, then is refused by the gate', async () => {
  const h = mkH({ entry: { name: 'lead', intents: ['dm'] } });
  const id = writeSpill(h.root, 'lead', BIG);

  await h.m._handleIntent('lead', { type: 'shout', body: `@spill:${id}` });

  assert.deepStrictEqual(h.inbox, [], 'the gate still refuses it');
  assert.strictEqual(h.injected.length, 1);
  assert.match(h.injected[0].text, /the shout intent is disabled for this session/);
  assert.deepStrictEqual(h.errors, [], 'and a readable file is not reported as a failure');
});

test("another seat's file is not reachable — resolution is confined to the SENDER's own directory", async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'other', BIG);
  assert.ok(fs.existsSync(spillPathFor(h.root, 'other', id)),
    "ENTER: the other seat's file exists on disk, so `missing` below is confinement and not an empty dir");

  await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `@spill:${id}` });

  assert.deepStrictEqual(h.tasks, [], 'no ticket');
  assert.strictEqual(h.errors.length, 1);
  assert.match(h.errors[0], /names no spill file Clodex wrote \(missing\)/);
});

test('unresolvable: log.error + _raiseNote + a bounce to the sender, and the intent DROPPED', async () => {
  const cases = [
    ['missing', (root, id) => { fs.rmSync(spillPathFor(root, 'lead', id)); }],
    ['not-a-file', (root, id) => {
      const p = spillPathFor(root, 'lead', id);
      fs.rmSync(p);
      fs.symlinkSync('/etc/hosts', p);
    }],
    ['not-a-file', (root, id) => {
      const p = spillPathFor(root, 'lead', id);
      fs.rmSync(p);
      fs.mkdirSync(p);
    }],
    ['empty', (root, id) => { fs.writeFileSync(spillPathFor(root, 'lead', id), ''); }],
  ];
  for (const [reason, damage] of cases) {
    const h = mkH();
    const id = writeSpill(h.root, 'lead', BIG);
    damage(h.root, id);

    await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `@spill:${id}` });

    assert.deepStrictEqual(h.tasks, [],
      `${reason}: no ticket is minted from an unreadable body — an empty spec is worse than a stall`);
    assert.strictEqual(h.errors.length, 1, `${reason}: logged once`);
    assert.match(h.errors[0], new RegExp(`@spill:${id} names no spill file Clodex wrote \\(${reason}\\)`), h.errors[0]);
    assert.match(h.errors[0], /intent dropped/);
    assert.deepStrictEqual(h.notes.map((n) => n.from), ['lead'], `${reason}: the operator is raised a note`);
    assert.match(h.notes[0].body, new RegExp(`typed a spill pointer Clodex never wrote \\(@spill:${id}, ${reason}\\)`));
    assert.match(h.notes[0].body, /task\.add was not applied/);
    assert.ok(h.broadcasts.some((b) => b.type === 'intent' && /a pointer Clodex never wrote/.test(b.body)),
      `${reason}: surfaced in the IPC log`);
    assert.strictEqual(h.injected.length, 1, `${reason}: exactly one bounce`);
    assert.strictEqual(h.injected[0].text,
      '[agent:task] error: your body arrived as a pointer that Clodex never wrote — Clodex only replaces a body '
      + 'AFTER it has been delivered, so a pointer in your output means you typed it and no body exists. '
      + 'Re-emit the intent with the full text.',
      `${reason}: the bounce says what happened, not "file missing"`);
    assert.deepStrictEqual(h.injected[0].opts, { parkable: true });
  }
});

test('a symlinked spill file hands back NOTHING, not the link target', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  const p = spillPathFor(h.root, 'lead', id);
  fs.rmSync(p);
  fs.symlinkSync('/etc/hosts', p);
  assert.ok(fs.readFileSync(p, 'utf8').length > 0,
    'ENTER: the link target is readable THROUGH the link, so lstat + O_NOFOLLOW is what refuses it below');

  await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `@spill:${id}` });

  assert.deepStrictEqual(h.tasks, [], 'nothing dispatched');
  const said = JSON.stringify([h.errors, h.injected, h.broadcasts, h.notes]);
  assert.ok(!/localhost/.test(said),
    'and no byte of the link target reached the seat, the log or the operator');
});

test('a seat with no live session still logs, notes and drops — nothing is typed at a session that is not there', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'ghost', BIG);
  fs.rmSync(spillPathFor(h.root, 'ghost', id));

  await h.m._handleIntent('ghost', { type: 'task', sub: 'add', body: `@spill:${id}` });

  assert.deepStrictEqual(h.tasks, []);
  assert.strictEqual(h.errors.length, 1);
  assert.strictEqual(h.notes.length, 1);
  assert.deepStrictEqual(h.injected, []);
});

test('rework r1: the tee\'s stub, replayed by recovery, keys EQUAL to the original the wire claimed — so the cross-path claim rejects it', async () => {
  const h = mkH();
  const original = `Working.\n[agent:dm bob] ${BIG}\n[agent:end]\nDone.\n`;
  const f = new SpillFilter({ agent: 'lead', root: h.root, verbs: ['dm'] });
  const stub = f.feed(original) + f.close();
  const id = /\/([0-9a-f]{16})\.md\n/.exec(stub)[1];
  assert.strictEqual(Buffer.byteLength(BIG, 'utf8'), 1224, 'ENTER: the fixture is the KB branch');
  assert.strictEqual(stub, `Working.\n[agent:dm bob] spec line one — 1.2 KB filed at ${spillPathFor(h.root, 'lead', id)}\n[agent:end]\nDone.\n`, 'ENTER: the transcript carries the stub');

  const wire = h.m._extractIntents(original);
  const replay = h.m._extractIntents(stub, { receiptsFor: 'lead' });
  assert.strictEqual(replay.length, 1);
  assert.strictEqual(replay[0].body, wire[0].body, 'the file is the body before anything keys it');
  assert.deepStrictEqual(replay[0].spill, { id, path: spillPathFor(h.root, 'lead', id) });
  const key = shadowIntentKey('lead', wire[0]);
  assert.strictEqual(shadowIntentKey('lead', replay[0]), key,
    'keyed on the pointer, the replay would be a fresh emission and the dm would go out twice');
  assert.notStrictEqual(key, shadowIntentKey('lead', h.m._extractIntents(stub)[0]), 'the wire scan alone still sees the pointer');

  const d = new IntentDeduper();
  assert.strictEqual(d.claim('lead', key, 'wire').ok, true);
  const second = d.claim('lead', shadowIntentKey('lead', replay[0]), 'recovery');
  assert.strictEqual(second.ok, false, 'the recovery replay of the tee-stubbed turn is rejected');
  assert.match(second.reason, /cross-path overlap \(wire→recovery\)/);

  await h.m._handleIntent('lead', replay[0]);
  assert.strictEqual(h.dms.length, 1);
  assert.strictEqual(h.dms[0].body, BIG, 'and when recovery does dispatch (no wire claim), the body is whole');
});

test('rework r1: a stub whose file is gone stays a pointer for _handleIntent to bounce; a stub closed by the NEXT head, a titled task stub, and a fenced stub', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  const gone = '0123456789abcdef';
  const text = `[agent:dm bob] @spill:${gone}\n[agent:end]\n[agent:task add hand start] spec line one @spill:${id}\n[agent:shout] fine\n[agent:end]\n`;
  const intents = h.m._extractIntents(text, { receiptsFor: 'lead' });
  assert.deepStrictEqual(intents.map((i) => [i.type, i.sub || null]), [['dm', null], ['task', 'add'], ['shout', null]]);
  assert.strictEqual(intents[0].body, `@spill:${gone}`);
  assert.strictEqual(intents[0].spill, undefined);
  assert.strictEqual(intents[1].body, BIG, 'the title is discarded, the file is the body');
  assert.strictEqual(intents[1].start, true);
  assert.strictEqual(intents[1].who, 'hand');
  assert.strictEqual(intents[2].body, 'fine', 'the reconstructed terminator does not swallow the head that closed the stub');

  const fenced = `\`\`\`\n[agent:dm bob] @spill:${id}\n[agent:end]\n\`\`\`\n`;
  assert.deepStrictEqual(h.m._extractIntents(fenced, { receiptsFor: 'lead' }), [], 'a fenced stub is a quote');
  await h.m._handleIntent('lead', intents[0]);
  assert.deepStrictEqual(h.dms, [], 'the missing file bounces as before');
  assert.strictEqual(h.errors.length, 1);
});

function receiptLine(words, body, filePath, title) {
  const t = title === undefined ? '' : ` — "${title}"`;
  return `(I sent ${words}${t} in full, ${Buffer.byteLength(body, 'utf8')} B; Clodex kept my text at ${filePath}.)`;
}

test('recovery (3a): a receipt line on a non-wire scan is expanded back into the intent from the file', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  const filePath = spillPathFor(h.root, 'lead', id);
  const text = `On it.\n${receiptLine('task add hand start', BIG, filePath, 'spec line one')}\nDone.\n`;

  assert.deepStrictEqual(h.m._extractIntents(text), [],
    'the wire scan never expands a receipt: the tee reads the unspilled stream, so a receipt there is typed');
  const intents = h.m._extractIntents(text, { receiptsFor: 'lead' });
  assert.strictEqual(intents.length, 1);
  assert.strictEqual(intents[0].type, 'task');
  assert.strictEqual(intents[0].sub, 'add');
  assert.strictEqual(intents[0].body.replace(/^\n/, ''), BIG, 'the FILE is the body, the title is discarded');
  assert.deepStrictEqual(intents[0].spill, { id, path: filePath }, 'provenance rides the intent, as a pointer\'s did');
  assert.strictEqual(intents[0].bodyOpen, undefined, 'the reconstructed body is closed');

  const original = h.m._extractIntents(`On it.\n[agent:task add hand start] ${BIG}\n[agent:end]\nDone.\n`);
  assert.strictEqual(shadowIntentKey('lead', intents[0]), shadowIntentKey('lead', original[0]),
    'the same dedupe key as the wire path claimed for the original, so an overlap replay is swallowed');
  assert.strictEqual(original[0].start, intents[0].start);
  assert.strictEqual(original[0].who, intents[0].who);

  await h.m._handleIntent('lead', intents[0]);
  assert.strictEqual(h.tasks.length, 1, 'and it dispatches');
  assert.strictEqual(h.tasks[0].body.replace(/^\n/, ''), BIG);
});

test('recovery (3a): a receipt whose path is outside the sender\'s spill dir is refused before any stat', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'other', BIG);
  const foreign = spillPathFor(h.root, 'other', id);
  assert.ok(fs.existsSync(foreign), 'ENTER: the file exists, so the refusal below is confinement');
  const cases = [
    ['another seat', foreign],
    ['a traversal', path.join(h.root, 'spill', 'lead', '..', 'other', `${id}.md`)],
    ['a foreign tree', `/etc/${id}.md`],
    ['a non-id name', path.join(h.root, 'spill', 'lead', 'notes.md')],
  ];
  for (const [label, p] of cases) {
    const hh = mkH();
    const intents = hh.m._extractIntents(receiptLine('dm bob', BIG, p), { receiptsFor: 'lead' });
    assert.strictEqual(intents.length, 1, label);
    assert.deepStrictEqual(intents[0].receipt, { path: p, reason: 'outside' }, label);
    await hh.m._handleIntent('lead', intents[0]);
    assert.deepStrictEqual(hh.dms, [], `${label}: nothing delivered`);
    assert.strictEqual(hh.injected.length, 1, `${label}: one bounce`);
    assert.match(hh.injected[0].text, /^\[agent:dm\] error: your body arrived as a pointer that Clodex never wrote/);
    assert.strictEqual(hh.notes.length, 1, `${label}: operator note`);
    assert.match(hh.errors[0], /names no spill file Clodex wrote \(outside\)/, label);
  }
});

test('recovery (3a): a receipt naming a missing file bounces like a typed pointer', async () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  const filePath = spillPathFor(h.root, 'lead', id);
  fs.rmSync(filePath);
  const intents = h.m._extractIntents(receiptLine('shout', BIG, filePath), { receiptsFor: 'lead' });
  assert.strictEqual(intents.length, 1);
  assert.deepStrictEqual(intents[0].receipt, { path: filePath, reason: 'missing' });
  await h.m._handleIntent('lead', intents[0]);
  assert.deepStrictEqual(h.inbox, [], 'no operator note is minted from a body that does not exist');
  assert.strictEqual(h.injected.length, 1);
  assert.match(h.injected[0].text, /^\[agent:shout\] error: your body arrived as a pointer that Clodex never wrote/);
  assert.match(h.errors[0], /names no spill file Clodex wrote \(missing\)/);
});

test('recovery (3a): two unresolved receipts in one turn carry distinct dedupe keys, so the second bounces too', () => {
  const h = mkH();
  const a = spillPathFor(h.root, 'lead', '0123456789abcdef');
  const b = spillPathFor(h.root, 'lead', 'fedcba9876543210');
  const intents = h.m._extractIntents(`${receiptLine('dm bob', BIG, a)}\n${receiptLine('dm bob', BIG, b)}\n`, { receiptsFor: 'lead' });
  assert.strictEqual(intents.length, 2);
  assert.notStrictEqual(shadowIntentKey('lead', intents[0]), shadowIntentKey('lead', intents[1]),
    'the empty body alone would collapse both to `lead|dm||` and the scan would swallow the second as an intra-turn dup');
});

test('recovery (3a): a receipt naming a non-spill verb, or sitting in a fence, is prose', () => {
  const h = mkH();
  const id = writeSpill(h.root, 'lead', BIG);
  const filePath = spillPathFor(h.root, 'lead', id);
  assert.deepStrictEqual(h.m._extractIntents(receiptLine('exec run-tests', BIG, filePath), { receiptsFor: 'lead' }), [],
    'only a verb the filter could have spilled is a receipt');
  assert.deepStrictEqual(h.m._extractIntents(receiptLine('remind in 5m', BIG, filePath), { receiptsFor: 'lead' }), []);
  const fenced = '```\n' + receiptLine('dm bob', BIG, filePath) + '\n```\n';
  assert.deepStrictEqual(h.m._extractIntents(fenced, { receiptsFor: 'lead' }), [], 'a fenced receipt is a quote');
});

test('spill-mimic (item 8): the wire event is answered with a wire-spill-mimic row and one parkable advisory', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');
  const arm = src.match(/wire\.on\('spill-mimic', \(ev\) => \{[\s\S]{0,700}?\n\s*\}\);/);
  assert.ok(arm, 'the spill-mimic event has a consumer beside the spill/spill-bail rows');
  assert.match(arm[0], /this\._shadowLog\(\{ type: 'wire-spill-mimic', \.\.\.ev \}\)/, 'the diag row');
  assert.match(arm[0], /this\._injectText\(s, spillMimicBounce\(intent, .+\), \{ parkable: true \}\);/, 'parkable, like the other advisory bounces, and built by the one builder');
  assert.match(arm[0], /if \(s && s\.agentType\)/, 'and only at a live session');
  assert.ok(!/SPILL_MIMIC_BOUNCE|typedPointerBounce/.test(src), 'no second bounce text survives beside the builder');
});

test('t1052: a copied `[Runtime note: action text omitted from retained history.]` is mimic kind filler, and the spill-mimic arm bounces every kind — no kind filter', () => {
  const { mimicKindOf } = require('../intent-spill');
  assert.strictEqual(mimicKindOf('[Runtime note: action text omitted from retained history.]'), 'filler');
  assert.strictEqual(mimicKindOf('   [Runtime note: action text omitted from retained history.]'), 'filler');
  assert.strictEqual(mimicKindOf('[Runtime note: action text omitted from retained history.] — the dm went out'), null, 'only a lone filler line is the copied shape');
  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');
  const arm = src.match(/wire\.on\('spill-mimic', \(ev\) => \{[\s\S]{0,700}?\n\s*\}\);/);
  assert.ok(arm);
  assert.ok(!/ev\.kind\s*[!=]=/.test(arm[0]),
    'the bounce is not gated on kind: a filler copied from the record costs one bounce and fabricates nothing');
});

test('t1052/t1108: the wire spill event enqueues a Clodex-voiced ack in the USER role for a PROSE spill only — a spilled intent body gets no receipt at all', () => {
  const { spillAckLine } = require('../session-manager');
  const { enqueueNotice, parseNotices } = require('../notice-queue');
  const root = mkTmpRoot('clodex-spill-');
  const intentPath = spillPathFor(root, 'lead', '0123456789abcdef');
  const prosePath = spillPathFor(root, 'lead', 'fedcba9876543210');

  assert.strictEqual(spillAckLine({ verb: 'dm', head: 'dm nobody', bytes: 901, id: '0123456789abcdef' }, intentPath), null,
    'a spilled dm: the sent confirmation is the only thing the seat sees');
  assert.strictEqual(spillAckLine({ verb: 'task.add', head: 'task add hand start', bytes: 6664 }, intentPath), null,
    'a spilled task add: the ticket-created line is the proof, nothing says a cut happened');
  const prose = spillAckLine({ verb: 'prose', head: null, bytes: 1200, id: 'fedcba9876543210' }, prosePath);
  assert.strictEqual(prose,
    `[clodex] the 1200 B of prose you wrote after your last intent were removed from your retained transcript to save context; they reached the operator's log and were filed at ${prosePath}.`);
  assert.ok(!/deliver/.test(prose), 'delivery failures have their own bounces; the ack says filed');
  assert.ok(!/\(I sent|@spill:|\[agent:/.test(prose), 'the ack carries no copyable emission shape');

  assert.strictEqual(enqueueNotice(root, 'lead', prose), true);
  assert.deepStrictEqual(parseNotices(root, 'lead').map((n) => n.text), [prose],
    'the queue carries the text byte-for-byte, so the UserPromptSubmit drain hands the seat exactly this line');

  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');
  const arm = src.match(/wire\.on\('spill', \(ev\) => \{[\s\S]{0,1200}?wire-spill-ack-error[\s\S]{0,200}?\n\s*\}\);/);
  assert.ok(arm, 'the spill event has a consumer');
  assert.match(arm[0], /const filePath = spillPathFor\(REGISTRY_DIR, ev\.agent, ev\.id\);[\s\S]*const ack = spillAckLine\(ev, filePath\);\s*if \(ack\) \{\s*try \{\s*enqueueNotice\(REGISTRY_DIR, ev\.agent, ack\)/,
    'the ack goes through notice-queue.js — the USER role, where nothing is imitated — never through _injectText into the pane, and only when there is one');
  assert.ok(!/_injectText/.test(arm[0]));
});

test('t1108: on the live arm a spilled intent enqueues NO notice; a prose spill still does', async () => {
  const enq = [];
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey, enqueueNotice: (...a) => { enq.push(a); return true; } });
  const rig = await wireRig(h);
  try {
    rig.wire.emit('spill', { agent: 'lead', verb: 'task.add', head: 'task add hand', id: 'deadbeef00000000', bytes: 6000 });
    rig.wire.emit('spill', { agent: 'lead', verb: 'dm', head: 'dm bob', id: 'deadbeef00000001', bytes: 900 });
    assert.deepStrictEqual(enq, [], 'nothing tells the agent its body was cut');
    assert.strictEqual(h.broadcasts.filter((b) => b.type === 'spill').length, 2, 'the operator-facing rows still go out');
    rig.wire.emit('spill', { agent: 'lead', verb: 'prose', head: null, id: 'deadbeef00000002', bytes: 1200 });
    assert.strictEqual(enq.length, 1);
    assert.match(enq[0][2], /^\[clodex\] the 1200 B of prose you wrote after your last intent were removed/);
    assert.deepStrictEqual(h.errors, []);
  } finally {
    await rig.close();
  }
});

test('t1059: a wire spill broadcasts one ipc-message row of type spill — head form — with the filed path on it', async () => {
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey });
  const rig = await wireRig(h);
  try {
    rig.wire.emit('spill', { agent: 'a', verb: 'task', head: 'task add hand', id: 'deadbeef00000000', bytes: 1234 });
    const rows = h.broadcasts.filter((b) => b.type === 'spill');
    assert.strictEqual(rows.length, 1, 'ENTER: exactly one spill row');
    const expectedPath = path.join(h.root, 'spill', 'a', 'deadbeef00000000.md');
    assert.deepStrictEqual(rows[0], {
      type: 'spill', from: 'clodex', to: 'a', verb: 'task',
      body: `task add hand (1234 B) filed at ${expectedPath}`,
      path: expectedPath,
    });
    assert.deepStrictEqual(h.errors, []);
  } finally {
    await rig.close();
  }
});

test('t1059: a prose spill broadcasts the prose body form', async () => {
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey });
  const rig = await wireRig(h);
  try {
    rig.wire.emit('spill', { agent: 'a', verb: 'prose', head: null, id: 'deadbeef00000000', bytes: 1234 });
    const rows = h.broadcasts.filter((b) => b.type === 'spill');
    assert.strictEqual(rows.length, 1, 'ENTER: exactly one spill row');
    const expectedPath = path.join(h.root, 'spill', 'a', 'deadbeef00000000.md');
    assert.deepStrictEqual(rows[0], {
      type: 'spill', from: 'clodex', to: 'a', verb: 'prose',
      body: `prose after your last intent (1234 B) filed at ${expectedPath}`,
      path: expectedPath,
    });
  } finally {
    await rig.close();
  }
});

test('t1059: the spill row is broadcast even when the ack enqueue throws — the two are independent', async () => {
  const shadow = [];
  const h = mkH({
    getUserDataPath: () => h.root, shadowIntentKey,
    enqueueNotice: () => { throw new Error('queue on fire'); },
  });
  h.m._shadowLog = (row) => shadow.push(row);
  const rig = await wireRig(h);
  try {
    rig.wire.emit('spill', { agent: 'a', verb: 'prose', head: null, id: 'deadbeef00000000', bytes: 1234 });
    assert.deepStrictEqual(shadow.filter((r) => r.type === 'wire-spill-ack-error'),
      [{ type: 'wire-spill-ack-error', agent: 'a', error: 'queue on fire' }], 'ENTER: the enqueue really threw');
    const rows = h.broadcasts.filter((b) => b.type === 'spill');
    assert.strictEqual(rows.length, 1, 'the row does not ride inside the ack try/catch');
    assert.strictEqual(rows[0].path, path.join(h.root, 'spill', 'a', 'deadbeef00000000.md'));
  } finally {
    await rig.close();
  }
});

async function wireRig(h) {
  h.m._publishAgentText = () => {};
  h.m._maybeSpeak = () => {};
  h.m._maybeDeliverDigest = () => {};
  h.m._maybeRearmHold = () => {};
  h.m._maybeFireCompactLatch = () => {};
  const wire = await h.m._ensureWire();
  h.m.sessions.set('lead', { name: 'lead', agentType: 'claude', workspaceId: 'ws1', intentSource: 'wire', sessionId: 'sid-1' });
  const settle = async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); };
  const turn = async (text, reqId) => {
    wire.emit('turn.completed', { agent: 'lead', text, reqId, sessionId: 'sid-1', stop: { is_turn: true } });
    await settle();
  };
  const close = async () => { await wire.close(); if (h.m._holdKeeper) h.m._holdKeeper.stop(); };
  return { wire, turn, settle, close };
}


test('T11: a pointer body on the WIRE path is bounced as typed and never resolved, even when it names a real file; the jsonl path still resolves it', async () => {
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey });
  const id = writeSpill(h.root, 'lead', BIG);
  assert.ok(id, 'ENTER: a real file exists, so a resolver that ran WOULD succeed');
  const rig = await wireRig(h);
  try {
    await rig.turn(`[agent:task add t] @spill:${id}\n[agent:end]\n`, 'r1');
    assert.deepStrictEqual(h.tasks, [], 'the model never receives a real stub, so a pointer it emits is typed from memory: dropped, not resolved');
    assert.deepStrictEqual(h.injected.map((i) => i.text), [BOUNCE('task add', '[agent:task add t]', `@spill:${id}`, 'spill pointer')], 'one advisory, the same builder the mimic detector uses');
    assert.deepStrictEqual(h.injected[0].opts, { parkable: true });
    assert.ok(h.broadcasts.some((b) => b.type === 'intent' && /task\.add dropped: its body was a pointer/.test(b.body)), 'surfaced in the IPC log');
    assert.deepStrictEqual(h.notes, [], 'no operator note: a typed pointer is a model slip, not an incident');
    assert.deepStrictEqual(h.errors, []);

    await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `@spill:${id}` });
    assert.strictEqual(h.tasks.length, 1, 'the jsonl / recovery path carries no fromWire flag and still resolves');
    assert.strictEqual(h.tasks[0].body, BIG, 'a sentinel replay of the transcript tail recovers the real body from Clodex\'s own stub');
    assert.strictEqual(h.injected.length, 1, 'and bounces nothing');
  } finally {
    await rig.close();
  }
});

test('T11: a titled pointer and a dm pointer bounce on the wire path too; a pointer INSIDE a longer body is prose and dispatches', async () => {
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey });
  const id = writeSpill(h.root, 'lead', BIG);
  const rig = await wireRig(h);
  try {
    await rig.turn(`[agent:task add t] spec line one @spill:${id}\n[agent:end]\n`, 'r1');
    await rig.turn(`[agent:dm bob] @spill:${id}\n[agent:end]\n`, 'r2');
    assert.deepStrictEqual(h.tasks, []);
    assert.deepStrictEqual(h.dms, []);
    assert.deepStrictEqual(h.injected.map((i) => i.text), [
      BOUNCE('task add', '[agent:task add t]', `@spill:${id}`, 'spill pointer'),
      BOUNCE('dm', '[agent:dm bob]', `@spill:${id}`, 'spill pointer'),
    ], 'one bounce per turn');
    await rig.turn(`[agent:dm bob] see @spill:${id} for the body\n[agent:end]\n`, 'r3');
    assert.strictEqual(h.dms.length, 1, 'not a pointer body, so the dm goes out as written');
    assert.strictEqual(h.dms[0].body, `see @spill:${id} for the body`);
  } finally {
    await rig.close();
  }
});

test('T12: the intent-shaped pointer is bounced ONCE per turn — the mimic detector\'s bounce and the intent path\'s bounce collapse on the reqId', async () => {
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey });
  const id = writeSpill(h.root, 'lead', BIG);
  const rig = await wireRig(h);
  try {
    rig.wire.emit('spill-mimic', { agent: 'lead', reqId: 'r1', kind: 'pointer', line: `[agent:task add t] @spill:${id}` });
    await rig.settle();
    assert.deepStrictEqual(h.injected.map((i) => i.text), [BOUNCE('task add', '[agent:task add t]', `@spill:${id}`, 'spill pointer')],
      'ENTER: the detector bounced the head line during the stream, naming the head it read off the line');
    await rig.turn(`[agent:task add t] @spill:${id}\n[agent:end]\n`, 'r1');
    assert.deepStrictEqual(h.tasks, [], 'still dropped');
    assert.strictEqual(h.injected.length, 1, 'the intent path saw the same reqId already bounced and stayed silent');

    await rig.turn(`[agent:task add t] @spill:${id}\n[agent:end]\n`, 'r2');
    assert.strictEqual(h.injected.length, 2, 'a later turn with no detector bounce (the tee unarmed, the pref off) is bounced by the intent path');
    rig.wire.emit('spill-mimic', { agent: 'lead', reqId: 'r3', kind: 'pointer', line: `@spill:${id}` });
    await rig.settle();
    assert.strictEqual(h.injected.length, 3, 'and the detector is not silenced by the intent path\'s earlier bounce');
  } finally {
    await rig.close();
  }
});

test('t1102/t1108: the prose receipt stays outside the emission grammar — not a pointer, a receipt or a mimic kind, the wire cut leaves it alone — and the path it ends with resolves the real spill file; the spilled-body note is cut from a request, and IS a mimic kind', () => {
  const { spillAckLine } = require('../session-manager');
  const { FILED_POINTER_RE, RECEIPT_RE, SPILLED_BODY, SPILLED_BODY_FIRST, mimicKindOf, pointerOf, trailingPointerOf, spilledBodyOf, resolveReceipt, writeSpill } = require('../intent-spill');
  const { classifyLine } = require('../wire/spill-cut');
  const root = mkTmpRoot('clodex-spill-');
  assert.strictEqual(FILED_POINTER_RE.test(SPILLED_BODY), false);
  assert.strictEqual(RECEIPT_RE.test(SPILLED_BODY), false);
  assert.strictEqual(pointerOf(SPILLED_BODY), null);
  assert.strictEqual(trailingPointerOf(SPILLED_BODY), null);
  assert.deepStrictEqual(classifyLine(SPILLED_BODY), { kind: 1 }, 'the cut renders no note, so one in a request is typed and is cut');
  assert.strictEqual(mimicKindOf(SPILLED_BODY), 'spilled');
  assert.strictEqual(mimicKindOf(`  ${SPILLED_BODY}  `), 'spilled');
  assert.strictEqual(mimicKindOf(`${SPILLED_BODY} — sent`), null, 'only the lone line is the copied shape');
  assert.strictEqual(spilledBodyOf(SPILLED_BODY), SPILLED_BODY);
  assert.strictEqual(spilledBodyOf(`Title\n${SPILLED_BODY}\n`), SPILLED_BODY, 'a body ending in the note is the copied shape');
  assert.strictEqual(spilledBodyOf(`${SPILLED_BODY}\nreal text`), null);
  assert.strictEqual(spilledBodyOf(null), null);
  assert.strictEqual(FILED_POINTER_RE.test(SPILLED_BODY_FIRST), false);
  assert.strictEqual(pointerOf(SPILLED_BODY_FIRST), null);
  assert.deepStrictEqual(classifyLine(SPILLED_BODY_FIRST), { kind: 1 });
  assert.strictEqual(mimicKindOf(SPILLED_BODY_FIRST), 'spilled', 'the long form is the same mimic kind');
  assert.strictEqual(mimicKindOf(`${SPILLED_BODY_FIRST} — sent`), null);
  assert.strictEqual(spilledBodyOf(SPILLED_BODY_FIRST), SPILLED_BODY_FIRST);
  assert.strictEqual(spilledBodyOf(`Title\n${SPILLED_BODY_FIRST}\n`), SPILLED_BODY_FIRST);
  const rows = [
    [{ verb: 'prose', head: null, bytes: 1200 }, 'the prose the seat wrote after its last intent'],
  ];
  for (const [ev, body] of rows) {
    const id = writeSpill(root, 'lead', body);
    assert.match(id, /^[0-9a-f]{16}$/, 'ENTER: a real spill file exists');
    const filePath = spillPathFor(root, 'lead', id);
    const line = spillAckLine({ ...ev, id }, filePath);
    assert.strictEqual(FILED_POINTER_RE.test(line), false, `${ev.verb}: not a filed pointer`);
    assert.strictEqual(RECEIPT_RE.test(line), false, `${ev.verb}: not the former placeholder`);
    assert.strictEqual(mimicKindOf(line), null, `${ev.verb}: a copied ack is not a mimic kind`);
    assert.strictEqual(pointerOf(line), null);
    assert.strictEqual(trailingPointerOf(line), null, `${ev.verb}: a body ending in the ack is not a typed pointer`);
    assert.deepStrictEqual(classifyLine(line), { kind: 0 }, `${ev.verb}: the wire cut does not remove the ack`);
    const carried = /filed at (\/.+\.md)\.$/.exec(line);
    assert.ok(carried, `${ev.verb}: filed at <path>. is the last clause`);
    assert.strictEqual(carried[1], filePath);
    assert.deepStrictEqual(resolveReceipt(root, 'lead', carried[1]), { ok: true, body, path: filePath, id });
  }
});

test('t1102: `removed from your retained transcript` is spoken by spillAckLine and by no other agent-facing text', () => {
  const { execFileSync } = require('node:child_process');
  const repo = path.join(__dirname, '..');
  const phrase = 'removed from your retained transcript';
  const files = execFileSync('git', ['ls-files', '--', '*.js', '*.md', '*.json', '*.txt'], { timeout: 30000, killSignal: 'SIGKILL', cwd: repo, encoding: 'utf8' })
    .split('\n').filter((f) => f && !f.startsWith('test/') && !f.startsWith('docs/') && f !== 'CHANGELOG.md');
  const hits = files.filter((f) => fs.readFileSync(path.join(repo, f), 'utf8').includes(phrase));
  assert.deepStrictEqual(hits, ['session-manager.js'], 'no prompt, template or kit text carries the receipt phrase');
  const src = fs.readFileSync(path.join(repo, 'session-manager.js'), 'utf8');
  const fn = src.match(/\nfunction spillAckLine\(ev, filePath\) \{[\s\S]*?\n\}\n/);
  assert.ok(fn);
  assert.strictEqual(fn[0].split(phrase).length - 1, 1, 'the prose arm alone says it: a spilled intent body is not reported as removed');
  assert.strictEqual(src.split(phrase).length - 1, 1, 'and nothing else in session-manager.js does');
});

test('t1108: a typed `[Runtime note: Clodex filed this body in full; …]` body is bounced like a typed pointer on the wire path and on the jsonl path — no ticket, one advisory', async () => {
  const { SPILLED_BODY } = require('../intent-spill');
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey });
  const rig = await wireRig(h);
  try {
    await rig.turn(`[agent:task add hand] Title\n${SPILLED_BODY}\n[agent:end]\n`, 'r1');
    assert.deepStrictEqual(h.tasks, [], 'the note is a stand-in Clodex rendered into the record; copied back, it is not a body');
    assert.deepStrictEqual(h.injected.map((i) => i.text), [BOUNCE('task add', '[agent:task add hand]', SPILLED_BODY, 'runtime note')], 'the pointer-mimic bounce, not a second one');
    assert.deepStrictEqual(h.injected[0].opts, { parkable: true });
    assert.ok(h.broadcasts.some((b) => b.type === 'intent' && b.body === `task.add dropped: its body was a runtime note (${SPILLED_BODY}) — the agent typed it`), 'surfaced in the IPC log');
    assert.deepStrictEqual(h.notes, [], 'a model slip, not an incident');

    await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `Title\n${SPILLED_BODY}` });
    assert.deepStrictEqual(h.tasks, [], 'the jsonl path has nothing to resolve either: the note names no file');
    assert.strictEqual(h.injected.length, 2);
    assert.strictEqual(h.injected[1].text, BOUNCE('task add', '[agent:task add]', SPILLED_BODY, 'runtime note'));

    await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `${SPILLED_BODY}`, fromWire: true, reqId: 'r9' });
    assert.deepStrictEqual(h.dms, [], 'a dm with the note as its body is not sent');
    assert.strictEqual(h.injected.length, 3);

    await h.m._handleIntent('lead', { type: 'task', sub: 'add', body: `real spec\n${SPILLED_BODY} is a line I quoted, not my body` });
    assert.strictEqual(h.tasks.length, 1, 'the note inside a body, not as its last line, is text');
    assert.deepStrictEqual(h.errors, []);
  } finally {
    await rig.close();
  }
});

test('t1111: the long runtime note typed as a body is bounced exactly like the short one — one bounce, nothing dispatched', async () => {
  const { SPILLED_BODY, SPILLED_BODY_FIRST } = require('../intent-spill');
  for (const note of [SPILLED_BODY_FIRST, SPILLED_BODY]) {
    const h = mkH();
    const rows = [];
    h.m._shadowLog = (row) => rows.push(row);
    await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `Title\n${note}`, reqId: 'r1' });
    await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `Title\n${note}`, reqId: 'r1' });
    assert.deepStrictEqual(h.dms, [], 'nothing delivered');
    assert.deepStrictEqual(rows.filter((r) => r.type === 'spill-typed').map((r) => [r.verb, r.pointer]), [['dm', note], ['dm', note]]);
    assert.strictEqual(h.injected.length, 1, 'one bounce per request, no second bounce');
    assert.ok(h.injected[0].text.length > 0);
    assert.deepStrictEqual(h.injected[0].opts, { parkable: true });
    assert.deepStrictEqual(h.errors, []);
  }
});

test('t1119: the ephemeral runtime note typed as a body is bounced exactly like the other two — one bounce, nothing dispatched', async () => {
  const { SPILLED_BODY_EPHEMERAL, mimicKindOf, spilledBodyOf, spillMimicBounce } = require('../intent-spill');
  assert.strictEqual(mimicKindOf(SPILLED_BODY_EPHEMERAL), 'spilled');
  assert.strictEqual(spilledBodyOf(`Title\n${SPILLED_BODY_EPHEMERAL}\n`), SPILLED_BODY_EPHEMERAL);
  assert.strictEqual(spillMimicBounce({ type: 'dm', target: 'bob', urgent: false, body: SPILLED_BODY_EPHEMERAL }, SPILLED_BODY_EPHEMERAL),
    '[agent] Not executed: your `dm` carried, where the body belongs, this line you did not write:\n'
    + '`[Runtime note: Clodex carries your newest long intent body in full as an example and replaces earlier ones with this note; this body was delivered and filed in full. Every new intent still needs its complete body; never write this note.]`\n'
    + "That line is a runtime note, Clodex's transcript rendering of a body you wrote earlier (it replaces the text to save context). "
    + 'It is never typed by you, and nothing was saved, sent or filed.\n'
    + 'Emit the complete intent again with the body written out in full:\n'
    + '\\[agent:dm bob]\n'
    + '<the full body, written out>\n'
    + '\\[agent:end]');
  for (const note of [SPILLED_BODY_EPHEMERAL]) {
    const h = mkH();
    const rows = [];
    h.m._shadowLog = (row) => rows.push(row);
    await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `Title\n${note}`, reqId: 'r1' });
    await h.m._handleIntent('lead', { type: 'dm', target: 'bob', body: `Title\n${note}`, reqId: 'r1' });
    assert.deepStrictEqual(h.dms, [], 'nothing delivered');
    assert.deepStrictEqual(rows.filter((r) => r.type === 'spill-typed').map((r) => [r.verb, r.pointer]), [['dm', note], ['dm', note]]);
    assert.strictEqual(h.injected.length, 1, 'one bounce per request, no second bounce');
    assert.ok(h.injected[0].text.length > 0);
    assert.deepStrictEqual(h.injected[0].opts, { parkable: true });
    assert.deepStrictEqual(h.errors, []);
  }
});

test('t1113: spillMimicBounce names the typed stand-in fenced, says Clodex wrote it, and shows the escaped intent with the SAME head', () => {
  const { spillMimicBounce, SPILLED_BODY, SPILLED_BODY_FIRST } = require('../intent-spill');
  assert.strictEqual(spillMimicBounce({ type: 'task', sub: 'add', who: 'hand', start: true, body: `Title\n${SPILLED_BODY}` }, SPILLED_BODY),
    '[agent] Not executed: your `task add` carried, where the body belongs, this line you did not write:\n'
    + '`[Runtime note: Clodex filed this body in full; it is not carried in the transcript.]`\n'
    + "That line is a runtime note, Clodex's transcript rendering of a body you wrote earlier (it replaces the text to save context). "
    + 'It is never typed by you, and nothing was saved, sent or filed.\n'
    + 'Emit the complete intent again with the body written out in full:\n'
    + '\\[agent:task add hand start]\n'
    + '<the full body, written out>\n'
    + '\\[agent:end]');
  assert.strictEqual(spillMimicBounce({ type: 'memory', sub: 'remember', body: 'scope=clodex a fact @spill:e1b9f4d5c3a27b08' }, '@spill:e1b9f4d5c3a27b08'),
    '[agent] Not executed: your `memory remember` carried, where the body belongs, this line you did not write:\n'
    + '`@spill:e1b9f4d5c3a27b08`\n'
    + "That line is a spill pointer, Clodex's transcript rendering of a body you wrote earlier (it replaces the text to save context). "
    + 'It is never typed by you, and nothing was saved, sent or filed.\n'
    + 'Emit the complete intent again with the body written out in full:\n'
    + '\\[agent:memory remember]\n'
    + '<the full body, written out>\n'
    + '\\[agent:end]');
  assert.strictEqual(spillMimicBounce({ type: 'dm', target: 'bob', urgent: false, body: SPILLED_BODY_FIRST }, SPILLED_BODY_FIRST),
    '[agent] Not executed: your `dm` carried, where the body belongs, this line you did not write:\n'
    + '`[Runtime note: Clodex carries your two newest long intent bodies in full as examples and replaces earlier ones with this note; '
    + 'this body was delivered and filed in full. Every new intent still needs its complete body; never write this note.]`\n'
    + "That line is a runtime note, Clodex's transcript rendering of a body you wrote earlier (it replaces the text to save context). "
    + 'It is never typed by you, and nothing was saved, sent or filed.\n'
    + 'Emit the complete intent again with the body written out in full:\n'
    + '\\[agent:dm bob]\n'
    + '<the full body, written out>\n'
    + '\\[agent:end]');
});

test('t1113: the bounce text, scanned as a turn, yields no intent — the example is escaped and the typed token fenced', () => {
  const { spillMimicBounce, SPILLED_BODY, SPILLED_BODY_FIRST } = require('../intent-spill');
  const h = mkH();
  for (const [intent, typed] of [
    [{ type: 'task', sub: 'add', who: 'hand', start: true }, SPILLED_BODY],
    [{ type: 'memory', sub: 'remember' }, '@spill:e1b9f4d5c3a27b08'],
    [{ type: 'dm', target: 'bob' }, SPILLED_BODY_FIRST],
    [null, '[agent:task add hand] @spill:e1b9f4d5c3a27b08'],
  ]) {
    const text = spillMimicBounce(intent, typed);
    assert.deepStrictEqual(h.m._extractIntents(text), [], `no intent fires from: ${text}`);
    assert.deepStrictEqual(h.m._extractIntents(`${text}\n`, { receiptsFor: 'lead' }), []);
  }
});

test('t1113: the wire mimic arm bounces with the line the detector read — its head when it has one — and the broadcast names the runtime note as such', async () => {
  const { SPILL_FILLER } = require('../intent-spill');
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey });
  const rig = await wireRig(h);
  try {
    rig.wire.emit('spill-mimic', { agent: 'lead', reqId: 'r1', kind: 'filler', line: SPILL_FILLER });
    await rig.settle();
    assert.deepStrictEqual(h.injected.map((i) => i.text), [BOUNCE('reply', '[agent:<verb> …]', SPILL_FILLER, 'runtime note')]);
    rig.wire.emit('spill-mimic', { agent: 'lead', reqId: 'r2', kind: 'pointer', line: '[agent:dm bob] @spill:e1b9f4d5c3a27b08' });
    await rig.settle();
    assert.strictEqual(h.injected[1].text, BOUNCE('dm', '[agent:dm bob]', '@spill:e1b9f4d5c3a27b08', 'spill pointer'));
  } finally {
    await rig.close();
  }
});

test('t1854: a body carrying the thinned-intent runtime note is refused with a nag, closed or open, wire or jsonl — a real body still applies', async () => {
  const { SPILLED_INTENT_NOTE } = require('../spill-stand-ins');
  const warns = [];
  const h = mkH({ getUserDataPath: () => h.root, shadowIntentKey, log: { info: () => {}, debug: () => {}, warn: (...a) => warns.push(a.join(' ')), error: () => {} } });
  const NAG = '[agent:intent] [agent:task add hand] carried the runtime stand-in note as its body — that note is never a body. Re-emit the intent with its full body, closed by [agent:end].';
  const rig = await wireRig(h);
  try {
    await rig.turn(`[agent:task add hand] Title\n${SPILLED_INTENT_NOTE}\n`, 'r1');
    assert.deepStrictEqual(h.tasks, [], 'the copied stand-in shape, unclosed, files no title-only ticket');
    assert.deepStrictEqual(h.injected.map((i) => i.text), [NAG]);
    assert.deepStrictEqual(h.injected[0].opts, { parkable: true });

    await rig.turn(`[agent:task add hand] Title\n${SPILLED_INTENT_NOTE}\n[agent:end]\n`, 'r2');
    assert.deepStrictEqual(h.tasks, [], 'closed by [agent:end], the note is still no body');
    assert.deepStrictEqual(h.injected.map((i) => i.text), [NAG, NAG]);

    await h.m._handleIntent('lead', { type: 'task', sub: 'add', who: 'hand', body: SPILLED_INTENT_NOTE });
    assert.deepStrictEqual(h.tasks, [], 'the jsonl path refuses it too');
    assert.strictEqual(h.injected.length, 3);
    assert.strictEqual(h.injected[2].text, NAG);
    assert.deepStrictEqual(warns.filter((w) => w.includes('stand-in-body')).length, 3, 'each refusal is recorded under kind stand-in-body');

    await rig.turn('[agent:task add hand] Title\nthe real spec\n[agent:end]\n', 'r3');
    assert.strictEqual(h.tasks.length, 1, 'ENTER: a real body applies');
    assert.strictEqual(h.tasks[0].body, 'Title\nthe real spec');
    assert.strictEqual(h.injected.length, 3, 'and draws no nag');
  } finally {
    await rig.close();
  }
});
