'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { mk } = require('./lib/session-fixtures');
const { pathFor, runDirFor } = require('../clodex-paths');
const { scanIntentLines } = require('../intent-segments');
const { subagentAllows } = require('../intent-registry');
const { createCliHooks } = require('../cli-hooks');
const {
  INTENT_SOCKET_MAX_BYTES, INTENT_SOCKET_MAX_CONNS, INTENT_SOCKET_TIMEOUT_MS, mintIntentCredential, seatChannelEnv,
  createIntentRequestHandler, createIntentSocketServer, identToken, isMainThread, stampClodexCommand, IDENT_SEEN_MAX, IDENT_SEEN_MS,
  callerIdentity, callerIsSubagent, subagentLabel, seatOfAgentTag, splitAgentTarget, shellSegments,
} = require('../intent-socket');
const { seenIdent, consume: wireSaw, wire: seenWire } = require('./lib/wire-seen').wireSeenStamps();
const verb = require('../cli/bin/clodex.js');

const CRED = 'c'.repeat(64);

function sockIn(root, name = 's1') {
  fs.mkdirSync(runDirFor(root, name), { recursive: true });
  return pathFor(root, name, 'intentSocket');
}

function send(sockPath, raw) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const c = net.createConnection(sockPath);
    c.on('connect', () => c.write(raw));
    c.on('data', (d) => { buf += d; });
    c.on('error', reject);
    c.on('close', () => { try { resolve(JSON.parse(buf.split('\n')[0])); } catch (e) { reject(e); } });
  });
}

const req = (o) => JSON.stringify(o) + '\n';

async function server(opts) {
  const root = mkTmpRoot('isock-');
  const sockPath = sockIn(root);
  const srv = createIntentSocketServer({ net, fs, crypto, sockPath, cred: CRED, ...opts });
  await srv.start();
  return { srv, sockPath, root };
}

function parse(text) {
  return scanIntentLines(text.split('\n'), {}).filter((s) => s.kind === 'intent').map((s) => s.intent);
}

test('the credential is 32 random bytes and the env names avoid KEY/SECRET/TOKEN', () => {
  const cred = mintIntentCredential(crypto);
  assert.match(cred, /^[0-9a-f]{64}$/);
  assert.notStrictEqual(cred, mintIntentCredential(crypto));
  const env = seatChannelEnv({ name: 's1', sockPath: '/x/intent.sock', cred });
  assert.deepStrictEqual(Object.keys(env).sort(), ['CLODEX_INTENT_CRED', 'CLODEX_INTENT_SOCK', 'CLODEX_SEAT']);
  for (const k of Object.keys(env)) assert.doesNotMatch(k, /KEY|SECRET|TOKEN/);
});

test('a wrong credential is refused as unauthorized and never reaches the handler', async () => {
  let called = 0;
  const { srv, sockPath } = await server({ handle: async () => { called++; return { ok: true, reply: 'x' }; } });
  try {
    assert.deepStrictEqual(await send(sockPath, req({ cred: 'd'.repeat(64), intent: '[agent:who]' })),
      { ok: false, error: 'unauthorized' });
    assert.deepStrictEqual(await send(sockPath, req({ intent: '[agent:who]' })), { ok: false, error: 'unauthorized' });
    assert.strictEqual(called, 0);
    assert.deepStrictEqual(await send(sockPath, req({ cred: CRED, intent: '[agent:who]' })), { ok: true, reply: 'x' });
    assert.strictEqual(called, 1);
    assert.strictEqual(fs.statSync(sockPath).mode & 0o777, 0o600);
  } finally { srv.stop(); }
});

test('a {cred, tool, args} request reaches the handler as tool and args; a wrong cred is unauthorized first', async () => {
  const got = [];
  const { srv, sockPath } = await server({ handle: async (r) => { got.push(r); return { ok: true, reply: 'x' }; } });
  try {
    assert.deepStrictEqual(await send(sockPath, req({ cred: 'd'.repeat(64), tool: 'browser', args: { verb: 'read' } })), { ok: false, error: 'unauthorized' });
    assert.deepStrictEqual(got, []);
    assert.deepStrictEqual(await send(sockPath, req({ cred: CRED, tool: 'browser', args: { verb: 'read' } })), { ok: true, reply: 'x' });
    assert.deepStrictEqual(got, [{ intent: undefined, tool: 'browser', args: { verb: 'read' }, agentId: undefined, agentType: undefined, ident: undefined }]);
  } finally { srv.stop(); }
});

test('a request over the 64KB intent cap is refused before parsing', async () => {
  let called = 0;
  const { srv, sockPath } = await server({ handle: async () => { called++; return { ok: true, reply: '' }; } });
  try {
    const big = req({ cred: CRED, intent: `[agent:dm b] ${'x'.repeat(INTENT_SOCKET_MAX_BYTES)}` });
    assert.deepStrictEqual(await send(sockPath, big), { ok: false, error: 'request too large' });
    assert.strictEqual(called, 0);
  } finally { srv.stop(); }
});

test('a ninth concurrent connection is refused busy while eight are in flight', async () => {
  const held = [];
  let allIn;
  const in8 = new Promise((r) => { allIn = r; });
  const { srv, sockPath } = await server({
    handle: () => new Promise((resolve) => {
      held.push(resolve);
      if (held.length === INTENT_SOCKET_MAX_CONNS) allIn();
    }),
  });
  try {
    const pending = [];
    for (let i = 0; i < INTENT_SOCKET_MAX_CONNS; i++) pending.push(send(sockPath, req({ cred: CRED, intent: '[agent:who]' })));
    await in8;
    assert.deepStrictEqual(await send(sockPath, req({ cred: CRED, intent: '[agent:who]' })), { ok: false, error: 'busy' });
    for (const r of held) r({ ok: true, reply: 'done' });
    const out = await Promise.all(pending);
    assert.ok(out.every((o) => o.ok && o.reply === 'done'));
  } finally { srv.stop(); }
});

test('a request past the timeout answers timeout and closes the reply sink', async () => {
  let fire = null;
  let ctl = null;
  let handled;
  const inHandle = new Promise((r) => { handled = r; });
  const { srv, sockPath } = await server({
    setTimer: (fn) => { fire = fn; return 1; },
    clearTimer: () => {},
    handle: (_r, c) => { ctl = c; handled(); return new Promise(() => {}); },
  });
  try {
    const p = send(sockPath, req({ cred: CRED, intent: '[agent:who]' }));
    await inHandle;
    assert.strictEqual(ctl.closed(), false);
    fire();
    assert.deepStrictEqual(await p, { ok: false, error: 'timeout' });
    assert.strictEqual(ctl.closed(), true, 'a late acknowledgement must fall through to the seat, not the closed socket');
  } finally { srv.stop(); }
});

test('silent connections that never send a line are timed out and free their slots for the next real call', async () => {
  const timers = [];
  const { srv, sockPath } = await server({
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    handle: async () => ({ ok: true, reply: 'answered' }),
  });
  const silent = [];
  try {
    const closed = [];
    for (let i = 0; i < INTENT_SOCKET_MAX_CONNS; i++) {
      const c = net.createConnection(sockPath);
      c.on('error', () => {});
      c.resume();
      closed.push(new Promise((r) => c.on('close', r)));
      silent.push(c);
    }
    while (srv.activeCount() < INTENT_SOCKET_MAX_CONNS) await new Promise((r) => setImmediate(r));
    assert.strictEqual(timers.length, INTENT_SOCKET_MAX_CONNS, 'every connection arms its timer before any line arrives');
    assert.ok(timers.every((t) => t.ms === INTENT_SOCKET_TIMEOUT_MS));
    for (const t of timers.splice(0)) t.fn();
    assert.strictEqual(srv.activeCount(), 0);
    await Promise.all(closed);
    assert.deepStrictEqual(await send(sockPath, req({ cred: CRED, intent: '[agent:who]' })), { ok: true, reply: 'answered' });
  } finally { for (const c of silent) c.destroy(); srv.stop(); }
});

const GRANTED = { execCommands: ['clodex-run-tests'] };
const TABLE = [
  ['[agent:dm reviewer] which file', 'dm', false],
  ['[agent:who]', 'who', false],
  ['[agent:name]', 'name', false],
  ['[agent:task list]', 'task list', false],
  ['[agent:exec clodex-run-tests] {}', 'exec clodex-run-tests', false],
  ['[agent:exec clodex-team] {}', 'exec clodex-team', false],
  ['[agent:exec status] {}', 'exec status', false],
  ['[agent:exec stop] {"seq":1}', 'exec stop', false],
  ['[agent:memory recall] pins', 'memory recall', false],
  ['[agent:memory list]', 'memory list', false],
  ['[agent:memory remember] x', 'memory remember', false],
  ['[agent:memory forget] x', 'memory forget', false],
  ['[agent:task add] spec', 'task add', false],
  ['[agent:task start t1]', 'task start', false],
  ['[agent:task assign t1 bob]', 'task assign', false],
  ['[agent:task accept t1] ok', 'task accept', false],
  ['[agent:task reject t1] no', 'task reject', false],
  ['[agent:task respec t1] x', 'task respec', false],
  ['[agent:task cancel t1] x', 'task cancel', false],
  ['[agent:task done t1] r', 'task done', false],
  ['[agent:task park t1]', 'task park', false],
  ['[agent:shout] x', 'shout', false],
  ['[agent:spawn name:x]', 'spawn', false],
  ['[agent:reboot] x', 'reboot', false],
  ['[agent:term exec] ls', 'term exec', false],
  ['[agent:team role-rm hand]', 'team role-rm', false],
  ['[agent:context compact]', 'context compact', false],
  ['[agent:remind in 5m] x', 'remind', false],
  ['[agent:scratch begin]', 'scratch begin', false],
  ['[agent:file view x.md]', 'file view', false],
  ['[agent:resend abc123]', 'resend', false],
  ['[agent:sub x] hi', 'sub', false],
];

for (const [line, label, allowed] of TABLE) {
  test(`subagent catalog: ${label} is ${allowed ? 'allowed' : 'refused'}`, async () => {
    const intents = parse(`${line}\n[agent:end]`);
    assert.strictEqual(intents.length, 1, `fixture line parses: ${line}`);
    assert.strictEqual(subagentAllows(intents[0], GRANTED), allowed);
    const seen = [];
    const handle = createIntentRequestHandler({
      consumeMainToolUse: wireSaw,
      seat: 'h1', parse, entryOf: () => GRANTED, sessionIdOf: () => 'main-thread', allows: subagentAllows, cred: CRED,
      dispatch: async (intent, opts) => { seen.push(opts.fromLabel); },
    });
    const r = await handle({ intent: line, agentId: 'agent-7' }, { closed: () => false });
    if (allowed) {
      assert.strictEqual(r.ok, true);
      assert.deepStrictEqual(seen, ['h1/agent']);
    } else {
      assert.deepStrictEqual(r, { ok: false, status: 'refused', error: `not available to a subagent: ${label} — return and let the seat's main agent do it` });
      assert.deepStrictEqual(seen, [], 'a refusal dispatches nothing');
    }
    const main = await handle({ intent: line, ident: seenIdent(crypto, CRED, null, null, 'main-thread') }, { closed: () => false });
    assert.strictEqual(main.ok, true, 'a verified main stamp: the seat\'s full catalog');
  });
}

function seatHarness({ realDeliver = false } = {}) {
  const root = mkTmpRoot('isock-sm-');
  const logs = [];
  const broadcasts = [];
  const injected = [];
  const delivered = [];
  const entries = { a: { execCommands: ['clodex-run-tests'] }, b: {} };
  const logger = {};
  for (const k of ['info', 'debug', 'warn', 'error']) logger[k] = (...a) => logs.push(a.join(' '));
  const m = mk({
    REGISTRY_DIR: root,
    MSG_DIR: path.join(root, 'messages'),
    PENDING_DIR: path.join(root, 'pending'),
    pathFor,
    runDirFor,
    log: logger,
    registry: { listPeers: async () => [], getPeer: async () => null, register: () => {}, unregister: () => {} },
    getPeerManager: () => null,
    peerStatusLabel: require('../proxy-util').peerStatusLabel,
    shouldHoldDm: require('../proxy-util').shouldHoldDm,
    parseIntent: require('../intent-scanner').parseIntent,
    looksLikeIntent: require('../intent-scanner').looksLikeIntent,
    execBodyCap: 64 * 1024,
    isFilenameToken: require('../exec-schema').isFilenameToken,
    parseAndValidate: require('../exec-schema').parseAndValidate,
    getPersistence: () => ({ list: () => [], get: (n) => entries[n] || null }),
  });
  m._broadcast = (...a) => broadcasts.push(JSON.stringify(a));
  m._injectHoldReason = () => null;
  m._injectQueueFor = (s) => ({ enqueue: (t, o) => injected.push({ to: s.name, text: o && o.produce ? o.produce() : t }) });
  if (!realDeliver) m._gatedDeliver = (target, tag, body) => { delivered.push({ target, tag, body }); return { queued: true }; };
  const a = { name: 'a', agentType: 'claude', type: 'claude', io: 'pty', workspaceId: 'ws1', sessionId: 'sess-a', wireRouted: true };
  m._wire = seenWire;
  const b = { name: 'b', agentType: 'claude', type: 'claude', io: 'pty', workspaceId: 'ws1', activityState: 'working', activityTs: Date.now() };
  m.sessions.set('a', a);
  m.sessions.set('b', b);
  return { m, root, a, b, logs, broadcasts, injected, delivered };
}

function sink() {
  const s = { buf: '', write: (t) => { s.buf += t; } };
  return s;
}

async function viaVerb(h, cred, argv, extraEnv = {}) {
  const out = sink();
  const err = sink();
  const env = { ...seatChannelEnv({ name: 'a', sockPath: pathFor(h.root, 'a', 'intentSocket'), cred }), ...extraEnv };
  const code = await verb.main(argv, { env, out, err });
  return { code, out: out.buf, err: err.buf };
}

function mainEnv(cred, sessionId = 'sess-a') {
  return { CLODEX_HOOK_IDENT: seenIdent(crypto, cred, null, null, sessionId) };
}

async function withSeat(fn, opts) {
  const h = seatHarness(opts);
  fs.mkdirSync(runDirFor(h.root, 'a'), { recursive: true });
  const cred = mintIntentCredential(crypto);
  h.a.wireRouted = true;
  h.m._wire = seenWire;
  await h.m._startIntentSocket(h.a, { sockPath: pathFor(h.root, 'a', 'intentSocket'), cred });
  try { await fn(h, cred); } finally { h.a.intentSocket.stop(); }
}

for (const [label, seat] of [['wire off', { wireRouted: false }], ['backend bypasses the wire', { wireRouted: true, backend: 'bedrock' }]]) {
  test(`_startIntentSocket: a Claude seat with ${label} has no consumer, so a main stamp the wire would accept is a subagent`, async () => {
    const h = seatHarness();
    Object.assign(h.a, seat);
    fs.mkdirSync(runDirFor(h.root, 'a'), { recursive: true });
    const cred = mintIntentCredential(crypto);
    await h.m._startIntentSocket(h.a, { sockPath: pathFor(h.root, 'a', 'intentSocket'), cred });
    try {
      const sub = await viaVerb(h, cred, ['[agent:dm b] hi'], mainEnv(cred));
      assert.deepStrictEqual(h.delivered, []);
      assert.match(sub.out + sub.err, /not available to a subagent: dm/);
      h.a.intentSocket.stop();
      Object.assign(h.a, { wireRouted: true, backend: undefined });
      await h.m._startIntentSocket(h.a, { sockPath: pathFor(h.root, 'a', 'intentSocket'), cred });
      const main = await viaVerb(h, cred, ['[agent:dm b] hi'], mainEnv(cred));
      assert.strictEqual(main.code, 0, main.err);
      assert.deepStrictEqual(h.delivered, [{ target: 'b', tag: 'a', body: 'hi' }]);
    } finally { h.a.intentSocket.stop(); }
  });
}

test('_startIntentSocket: a wire-routed clodent seat runs a main-only tool on a wire-seen tool_use id and refuses one the wire never saw', async () => {
  const h = seatHarness();
  Object.assign(h.a, { agentType: 'clodent', type: 'clodent', wireRouted: true });
  const recorded = new Set(['toolu_x']);
  h.m._wire = { consumeMainToolUse: (name, id) => name === 'a' && recorded.delete(id) };
  const dispatched = [];
  h.m._dispatchSocketIntent = (s, intent, opts) => { dispatched.push(opts.fromLabel); opts.replyTo('ran'); };
  fs.mkdirSync(runDirFor(h.root, 'a'), { recursive: true });
  const cred = mintIntentCredential(crypto);
  const sockPath = pathFor(h.root, 'a', 'intentSocket');
  await h.m._startIntentSocket(h.a, { sockPath, cred });
  try {
    const call = (toolUseId) => send(sockPath, req({ cred, tool: 'exec', args: { command: 'clodex-run-tests', payload: {} }, ident: identToken(crypto, cred, null, null, 'sess-a', undefined, toolUseId) }));
    assert.deepStrictEqual(await call('toolu_x'), { ok: true, status: 'ok', reply: 'ran' });
    assert.deepStrictEqual(dispatched, [null], 'dispatched as the main agent');
    assert.deepStrictEqual(await call('toolu_y'), { ok: false, status: 'refused', error: 'unknown tool: "exec"' });
    assert.deepStrictEqual(dispatched, [null]);
  } finally { h.a.intentSocket.stop(); }
});

test('reply capture: who returns the roster line to the caller and injects nothing into the seat', async () => {
  await withSeat(async (h, cred) => {
    const r = await viaVerb(h, cred, ['[agent:who]'], mainEnv(cred));
    assert.strictEqual(r.code, 0, r.err);
    assert.match(r.out, /^\[agent:peers\] b\b/);
    assert.deepStrictEqual(h.injected, [], 'the acknowledgement went to the socket, not the PTY');
    const n = await viaVerb(h, cred, ['[agent:name]'], { ...mainEnv(cred), CODEX_THREAD_ID: 'thread-9' });
    assert.strictEqual(n.out, '[agent:name] a\n');
    assert.deepStrictEqual(h.injected, []);
  });
});

test('an async verb says where its answer arrives for the main agent; a subagent dm is refused', async () => {
  await withSeat(async (h, cred) => {
    const r = await viaVerb(h, cred, ['[agent:dm', 'b]', 'which', 'file'], { CLODEX_AGENT_ID: 'agent-7' });
    assert.strictEqual(r.code, verb.EXIT.DENIED);
    assert.strictEqual(r.err, "clodex-send: not available to a subagent: dm — return and let the seat's main agent do it\n");
    assert.deepStrictEqual(h.delivered, []);
    const main = await viaVerb(h, cred, ['[agent:dm b] hi'], mainEnv(cred));
    assert.strictEqual(main.code, 0);
    assert.strictEqual(main.out, "sent to b; a reply arrives in the seat's main conversation\n");
    assert.strictEqual(h.delivered[0].tag, 'a', 'the main agent still sends as the seat');
    assert.deepStrictEqual(h.injected, []);
  });
});

test('a verified subagent stamp on the socket verb is still refused dm', async () => {
  await withSeat(async (h, cred) => {
    const stamp = seenIdent(crypto, cred, 'ageneral-purpose-0123456789abcdef', 'general-purpose', 'sess-a');
    const r = await viaVerb(h, cred, ['[agent:dm b] hi'], { CLODEX_HOOK_IDENT: stamp });
    assert.strictEqual(r.code, verb.EXIT.DENIED);
    assert.strictEqual(r.err, "clodex-send: not available to a subagent: dm — return and let the seat's main agent do it\n");
    assert.deepStrictEqual(h.delivered, []);
  });
});

test('seatOfAgentTag folds a local <seat>/<x> to the seat and leaves the rest', () => {
  const rows = [
    ['h1/agent', 'h1'],
    ['h1/alice', 'h1'],
    ['h1/agent-89abcdef', 'h1'],
    ['h1', 'h1'],
    ['a@box', 'a@box'],
    ['h1/alice@box', 'h1/alice@box'],
    ['/x', '/x'],
  ];
  for (const [name, want] of rows) assert.strictEqual(seatOfAgentTag(name), want, name);
});

test('a subagent is refused a lead verb with exit 3, and the main agent is not', async () => {
  await withSeat(async (h, cred) => {
    const r = await viaVerb(h, cred, ['[agent:shout] approve?'], { CLODEX_AGENT_ID: 'agent-7' });
    assert.strictEqual(r.code, verb.EXIT.DENIED);
    assert.strictEqual(r.err, "clodex-send: not available to a subagent: shout — return and let the seat's main agent do it\n");
    const g = await viaVerb(h, cred, ['[agent:exec clodex-team] {}'], { CLODEX_AGENT_ID: 'agent-7' });
    assert.strictEqual(g.code, verb.EXIT.DENIED);
    const granted = await viaVerb(h, cred, ['[agent:exec clodex-run-tests] {}'], { CLODEX_AGENT_ID: 'agent-7' });
    assert.strictEqual(granted.code, verb.EXIT.DENIED);
    const bad = await viaVerb(h, 'e'.repeat(64), ['[agent:who]']);
    assert.strictEqual(bad.code, verb.EXIT.DENIED);
    assert.strictEqual(bad.err, 'clodex-send: unauthorized\n');
  });
});

test('the seat credential appears in no log line and no ipc broadcast', async () => {
  await withSeat(async (h, cred) => {
    await viaVerb(h, cred, ['[agent:who]'], mainEnv(cred));
    await viaVerb(h, cred, ['[agent:dm b] x'], { CLODEX_AGENT_ID: 'agent-7' });
    await viaVerb(h, cred, ['[agent:dm b] x'], mainEnv(cred));
    await viaVerb(h, cred, ['[agent:shout] x'], { CLODEX_AGENT_ID: 'agent-7' });
    await viaVerb(h, cred, ['[agent:bogus thing]']);
    await viaVerb(h, cred, ['[agent:exec clodex-run-tests] {}'], { CLODEX_AGENT_ID: 'agent-7' });
    assert.ok(h.broadcasts.length > 0, 'the run produced broadcasts to inspect');
    for (const line of [...h.logs, ...h.broadcasts]) assert.ok(!line.includes(cred), `cred leaked: ${line.slice(0, 80)}`);
    assert.ok(!JSON.stringify(h.a).includes(cred), 'the session record does not serialize the credential');
    assert.strictEqual(h.a.intentCred, cred);
  });
});

test('dropping run/<name>/ on exit unlinks the live intent socket', async () => {
  const root = mkTmpRoot('isock-sweep-');
  const hooks = createCliHooks({
    REGISTRY_DIR: root,
    memoryStore: { list: () => [] },
    getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
    nodeInterp: process.execPath,
  });
  hooks.setupClaudeHook('s1');
  const sockPath = pathFor(root, 's1', 'intentSocket');
  const srv = createIntentSocketServer({ net, fs, crypto, sockPath, cred: CRED, handle: async () => ({ ok: true }) });
  await srv.start();
  try {
    assert.ok(fs.lstatSync(sockPath).isSocket());
    hooks.cleanupClaudeHook('s1');
    assert.strictEqual(fs.existsSync(sockPath), false);
  } finally { srv.stop(); }
});

test('a subagent dm is refused before delivery', async () => {
  await withSeat(async (h, cred) => {
    h.a.activityState = 'working';
    h.a.activityTs = Date.now();
    const r = await viaVerb(h, cred, ['[agent:dm b] which file holds the pin'], { CLODEX_AGENT_ID: 'agent-7' });
    assert.strictEqual(r.code, verb.EXIT.DENIED);
    await new Promise((res) => setImmediate(res));
    assert.ok(!h.injected.some((i) => /\[agent:from a\/agent\]/.test(i.text)), JSON.stringify(h.injected));
  }, { realDeliver: true });
});

const CODEX_UUID = '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const CODEX_SID = `rollout-2026-10-05T01-00-00-${CODEX_UUID}`;
const CODEX_SHOUT_REFUSED = { ok: false, status: 'refused', error: "not available to a subagent: shout — return and let the seat's main agent do it" };

function codexHandler({ consumeMainToolUse = wireSaw, entryOf = () => ({ type: 'codex' }) } = {}) {
  const seen = [];
  const handle = createIntentRequestHandler({
    consumeMainToolUse, cred: CRED, crypto,
    seat: 'cx', parse, isCodex: true, entryOf, sessionIdOf: () => CODEX_SID, allows: (i) => i.type !== 'shout',
    dispatch: async (intent, opts) => { seen.push(opts.fromLabel); },
  });
  const call = (req) => handle(req, { closed: () => false });
  return { call, seen };
}

test('a Codex caller asserting the main thread id without a wire proof is refused a non-allowlisted verb', async () => {
  const h = codexHandler();
  assert.deepStrictEqual(await h.call({ intent: '[agent:shout] x', agentId: CODEX_UUID }), CODEX_SHOUT_REFUSED);
  assert.deepStrictEqual(h.seen, []);
});

test('a Codex caller asserting the main thread id without a wire proof keeps an allowlisted verb, as a subagent', async () => {
  const h = codexHandler();
  assert.strictEqual((await h.call({ intent: '[agent:who]', agentId: CODEX_UUID })).ok, true);
  assert.deepStrictEqual(h.seen, ['cx/agent']);
});

test('a Codex seat with no wire consumer refuses an asserted main id even with a main stamp', async () => {
  const h = codexHandler({ consumeMainToolUse: null });
  const ident = seenIdent(crypto, CRED, null, null, CODEX_SID);
  assert.deepStrictEqual(await h.call({ intent: '[agent:shout] x', agentId: CODEX_UUID, ident }), CODEX_SHOUT_REFUSED);
});

test('a Codex main thread id with a wire-seen main stamp keeps the full catalog', async () => {
  const h = codexHandler();
  const r = await h.call({ intent: '[agent:shout] x', agentId: CODEX_UUID, ident: seenIdent(crypto, CRED, null, null, CODEX_SID) });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.seen, [null]);
  const other = await h.call({ intent: '[agent:shout] x', agentId: '0199ffff-bbbb-cccc-dddd-eeeeeeeeeeee', ident: seenIdent(crypto, CRED, null, null, CODEX_SID) });
  assert.deepStrictEqual(other, CODEX_SHOUT_REFUSED, 'a wire proof does not lift a non-main thread id');
});

test('a Codex caller with a known session id and no agentId is a subagent', async () => {
  const h = codexHandler();
  assert.deepStrictEqual(await h.call({ intent: '[agent:shout] x', ident: seenIdent(crypto, CRED, null, null, CODEX_SID) }), CODEX_SHOUT_REFUSED);
  assert.deepStrictEqual(h.seen, []);
});

test('a Codex clone (no persistence entry) keeps its main thread: isCodex comes from the session, not entryOf', async () => {
  const h = codexHandler({ entryOf: () => undefined });
  assert.strictEqual((await h.call({ intent: '[agent:shout] x', agentId: CODEX_UUID, ident: seenIdent(crypto, CRED, null, null, CODEX_SID) })).ok, true);
  assert.deepStrictEqual(await h.call({ intent: '[agent:shout] x', agentId: CODEX_UUID }), CODEX_SHOUT_REFUSED);
});

test('_startIntentSocket marks a codex session as Codex even with no persistence entry', async () => {
  const uuid = '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const h = seatHarness();
  h.a.agentType = 'codex';
  h.a.type = 'codex';
  h.a.sessionId = `rollout-2026-10-05T01-00-00-${uuid}`;
  fs.mkdirSync(runDirFor(h.root, 'a'), { recursive: true });
  const cred = mintIntentCredential(crypto);
  await h.m._startIntentSocket(h.a, { sockPath: pathFor(h.root, 'a', 'intentSocket'), cred });
  try {
    const asserted = await viaVerb(h, cred, ['[agent:dm b] hi'], { CODEX_THREAD_ID: uuid });
    assert.match(asserted.out + asserted.err, /not available to a subagent: dm/);
    assert.deepStrictEqual(h.delivered, []);
    const main = await viaVerb(h, cred, ['[agent:dm b] hi'], { CODEX_THREAD_ID: uuid, ...mainEnv(cred, h.a.sessionId) });
    assert.strictEqual(main.code, 0, main.err);
    assert.deepStrictEqual(h.delivered, [{ target: 'b', tag: 'a', body: 'hi' }]);
  } finally { h.a.intentSocket.stop(); }
});

test('_startIntentSocket: a wire-off Codex seat refuses a wire-stamped main thread', async () => {
  const uuid = '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const h = seatHarness();
  Object.assign(h.a, { agentType: 'codex', type: 'codex', sessionId: `rollout-2026-10-05T01-00-00-${uuid}`, wireRouted: false });
  fs.mkdirSync(runDirFor(h.root, 'a'), { recursive: true });
  const cred = mintIntentCredential(crypto);
  await h.m._startIntentSocket(h.a, { sockPath: pathFor(h.root, 'a', 'intentSocket'), cred });
  try {
    const sub = await viaVerb(h, cred, ['[agent:dm b] hi'], { CODEX_THREAD_ID: uuid, ...mainEnv(cred, h.a.sessionId) });
    assert.match(sub.out + sub.err, /not available to a subagent: dm/);
    assert.deepStrictEqual(h.delivered, []);
  } finally { h.a.intentSocket.stop(); }
});

test('a Codex clodex call with no CODEX_THREAD_ID is refused as a subagent over the live socket', async () => {
  const uuid = '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const h = seatHarness();
  h.a.agentType = 'codex';
  h.a.type = 'codex';
  h.a.sessionId = `rollout-2026-10-05T01-00-00-${uuid}`;
  fs.mkdirSync(runDirFor(h.root, 'a'), { recursive: true });
  const cred = mintIntentCredential(crypto);
  await h.m._startIntentSocket(h.a, { sockPath: pathFor(h.root, 'a', 'intentSocket'), cred });
  try {
    const sub = await viaVerb(h, cred, ['[agent:dm b] hi'], {});
    assert.deepStrictEqual(h.delivered, []);
    assert.match(sub.out + sub.err, /not available to a subagent: dm/);
  } finally { h.a.intentSocket.stop(); }
});

test('a Codex seat with no session id yet treats every caller as a subagent', async () => {
  const uuid = '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  for (const sid of [null, undefined]) {
    const handle = createIntentRequestHandler({
      consumeMainToolUse: wireSaw,
      seat: 'cx', parse, isCodex: true, entryOf: () => ({ type: 'codex' }), sessionIdOf: () => sid, allows: subagentAllows,
      dispatch: async () => {},
    });
    for (const r of [{ intent: '[agent:shout] x', agentId: uuid }, { intent: '[agent:shout] x' }]) {
      assert.deepStrictEqual(await handle(r, { closed: () => false }), { ok: false, status: 'refused', error: "not available to a subagent: shout — return and let the seat's main agent do it" });
    }
  }
});

test('the Codex uuid-tail match needs a uuid-shaped agent id', () => {
  assert.strictEqual(isMainThread('0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'rollout-x-0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee'), true);
  assert.strictEqual(isMainThread('eeeeeeeeeeee', 'rollout-x-0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee'), false);
  assert.strictEqual(isMainThread('dddd-eeeeeeeeeeee', 'rollout-x-0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee'), false);
  assert.strictEqual(isMainThread('main-thread', 'main-thread'), true, 'an exact match needs no shape');
});

test('a Claude seat: only a main stamp keyed by this seat\'s credential and session is the main agent', async () => {
  const seen = [];
  const handle = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => ({ type: 'claude' }), sessionIdOf: () => 'sess-1', allows: subagentAllows, cred: CRED,
    dispatch: async (intent, opts) => { seen.push(opts.fromLabel); },
  });
  const ctl = { closed: () => false };
  const refused = { ok: false, status: 'refused', error: "not available to a subagent: shout — return and let the seat's main agent do it" };
  assert.deepStrictEqual(await handle({ intent: '[agent:shout] x' }, ctl), refused, 'no stamp');
  assert.deepStrictEqual(await handle({ intent: '[agent:shout] x', agentId: 'sess-1' }, ctl), refused, 'an agentId claim is not a stamp');
  assert.deepStrictEqual(await handle({ intent: '[agent:shout] x', ident: seenIdent(crypto, 'd'.repeat(64), null, null, 'sess-1') }, ctl), refused, 'wrong cred');
  assert.deepStrictEqual(await handle({ intent: '[agent:shout] x', ident: seenIdent(crypto, CRED, null, null, 'sess-0') }, ctl), refused, 'another session');
  assert.deepStrictEqual(await handle({ intent: '[agent:shout] x', ident: 'main.deadbeefdeadbeef' }, ctl), refused, 'forged');
  assert.deepStrictEqual(await handle({ intent: '[agent:shout] x', ident: seenIdent(crypto, CRED, 'ag1', 'gp', 'sess-1') }, ctl), refused, 'a sub stamp');
  assert.deepStrictEqual(seen, []);
  const ok = await handle({ intent: '[agent:shout] x', ident: seenIdent(crypto, CRED, null, null, 'sess-1') }, ctl);
  assert.deepStrictEqual(ok.ok, true);
  assert.deepStrictEqual(seen, [null], 'the main agent acts as the seat');
});

function stampHarness({ sessionId = 'sess-1', now = () => 1000 } = {}) {
  const warns = [];
  const seen = [];
  const identSeen = new Map();
  const handle = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => ({ type: 'claude' }), sessionIdOf: () => sessionId, allows: subagentAllows, cred: CRED,
    dispatch: async (intent, opts) => { seen.push(opts.fromLabel); },
    log: { warn: (tag, msg) => warns.push(`${tag}: ${msg}`) }, identSeen, now,
  });
  const shout = async (ident) => (await handle({ intent: '[agent:shout] x', ident }, { closed: () => false })).ok;
  return { shout, warns, seen, identSeen };
}

test('identity stamp: a fresh valid main stamp is the main agent', async () => {
  const h = stampHarness();
  assert.strictEqual(await h.shout(seenIdent(crypto, CRED, null, null, 'sess-1')), true);
  assert.deepStrictEqual(h.seen, [null]);
  assert.deepStrictEqual(h.warns, []);
});

test('identity stamp: the same stamp twice — the replay is a subagent and is logged', async () => {
  const h = stampHarness();
  const stamp = seenIdent(crypto, CRED, null, null, 'sess-1');
  assert.strictEqual(await h.shout(stamp), true);
  assert.strictEqual(await h.shout(stamp), false);
  assert.deepStrictEqual(h.seen, [null]);
  assert.deepStrictEqual(h.warns, ['intent-socket: h1: replayed identity stamp refused']);
});

test('identity stamp: two different stamps from the same session are both the main agent', async () => {
  const h = stampHarness();
  assert.strictEqual(await h.shout(seenIdent(crypto, CRED, null, null, 'sess-1')), true);
  assert.strictEqual(await h.shout(seenIdent(crypto, CRED, null, null, 'sess-1')), true);
  assert.deepStrictEqual(h.seen, [null, null]);
});

test('identity stamp: the old per-session shape main.<mac> is a subagent even when its mac is right', async () => {
  const h = stampHarness();
  const oldMac = crypto.createHmac('sha256', CRED).update('mainsess-1').digest('hex').slice(0, 16);
  assert.strictEqual(await h.shout(`main.${oldMac}`), false);
  const fresh = seenIdent(crypto, CRED, null, null, 'sess-1');
  assert.strictEqual(await h.shout(fresh.replace(/^main\.[0-9a-f]{16}\./, 'main.')), false, 'the mac without its nonce');
  assert.deepStrictEqual(h.seen, []);
});

test('identity stamp: the nonce set is capped FIFO at IDENT_SEEN_MAX and ages out after IDENT_SEEN_MS', async () => {
  let t = 1000;
  const h = stampHarness({ now: () => t });
  const stamps = [];
  for (let i = 0; i <= IDENT_SEEN_MAX; i++) stamps.push(seenIdent(crypto, CRED, null, null, 'sess-1'));
  for (const s of stamps) assert.strictEqual(await h.shout(s), true);
  assert.strictEqual(h.identSeen.size, IDENT_SEEN_MAX);
  assert.strictEqual(h.identSeen.has(stamps[0].split('.')[1]), false, 'the first nonce is forgotten');
  assert.strictEqual(await h.shout(stamps[IDENT_SEEN_MAX]), false, 'a replay inside the window is refused');
  t += IDENT_SEEN_MS;
  assert.strictEqual(await h.shout(seenIdent(crypto, CRED, null, null, 'sess-1')), true);
  assert.strictEqual(h.identSeen.size, 1, 'entries older than the window are dropped');
});

test('identity stamp: a Claude seat with no session id is a subagent even with a would-be-valid stamp', async () => {
  for (const sid of [null, '']) {
    const h = stampHarness({ sessionId: sid });
    for (const s of ['', 'null', 'undefined']) assert.strictEqual(await h.shout(seenIdent(crypto, CRED, null, null, s)), false, String(sid));
    assert.deepStrictEqual(h.seen, []);
  }
});

test('a client that hangs up before the reply closes the sink, so the late reply reaches the PTY', async () => {
  let captured = null;
  let arrived = null;
  const dispatched = new Promise((r) => { arrived = r; });
  let ctlRef = null;
  const inner = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => ({}), sessionIdOf: () => null, allows: () => true,
    dispatch: async (intent, opts) => { captured = opts.replyTo; arrived(); },
    replyWaitMs: () => 60000,
    setTimer: () => 0, clearTimer: () => {},
  });
  const { srv, sockPath } = await server({
    handle: (r, ctl) => { ctlRef = ctl; return inner(r, ctl); },
    setTimer: () => 0, clearTimer: () => {},
  });
  try {
    const c = net.createConnection(sockPath);
    c.on('error', () => {});
    c.on('connect', () => c.write(req({ cred: CRED, intent: '[agent:who]' })));
    await dispatched;
    c.destroy();
    for (let i = 0; i < 500 && !ctlRef.closed(); i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctlRef.closed(), true, 'the server saw the hang-up');
    const pty = [];
    const inject = (t) => { if (captured(t) !== false) return; pty.push(t); };
    inject('[agent:browser] waited 60s');
    assert.deepStrictEqual(pty, ['[agent:browser] waited 60s']);
  } finally { srv.stop(); }
});

test('the socket writes the credential file 0600 beside it and removes it on stop', async () => {
  const root = mkTmpRoot('isock-');
  const sockPath = sockIn(root);
  const credPath = pathFor(root, 's1', 'intentCred');
  const srv = createIntentSocketServer({ net, fs, crypto, sockPath, cred: CRED, credPath, handle: async () => ({ ok: true }) });
  await srv.start();
  try {
    assert.strictEqual(fs.readFileSync(credPath, 'utf8'), CRED);
    assert.strictEqual(fs.statSync(credPath).mode & 0o777, 0o600);
  } finally { srv.stop(); }
  assert.strictEqual(fs.existsSync(credPath), false);
});

test('the reply sink closes when the reply is built, so a late acknowledgement falls through to the seat', async () => {
  let late = null;
  const handle = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => ({}), sessionIdOf: () => null, allows: () => true,
    dispatch: async (intent, opts) => { opts.replyTo('now'); late = opts.replyTo; },
  });
  const r = await handle({ intent: '[agent:who]' }, { closed: () => false });
  assert.deepStrictEqual(r, { ok: true, status: 'ok', reply: 'now' });
  assert.strictEqual(late('later'), false, 'the late text goes to _injectText\'s normal path');
});

test('stamp: clodex-send behind a reserved word or a prefix command is stamped; clodex-send as an argument and a bare clodex are not', () => {
  const T = 'CLODEX_HOOK_IDENT=t';
  for (const [cmd, want] of [
    ['if clodex-send x; then :; fi', `if ${T} clodex-send x; then :; fi`],
    ['if a; then clodex-send x; fi', `if a; then ${T} clodex-send x; fi`],
    ['if a; then b; else clodex-send x; fi', `if a; then b; else ${T} clodex-send x; fi`],
    ['if a; then b; elif clodex-send x; then c; fi', `if a; then b; elif ${T} clodex-send x; then c; fi`],
    ['for i in 1; do clodex-send x; done', `for i in 1; do ${T} clodex-send x; done`],
    ['while clodex-send x; do :; done', `while ${T} clodex-send x; do :; done`],
    ['until clodex-send x; do :; done', `until ${T} clodex-send x; do :; done`],
    ['! clodex-send x', `! ${T} clodex-send x`],
    ['{ clodex-send x; }', `{ ${T} clodex-send x; }`],
    ['(clodex-send x)', `(${T} clodex-send x)`],
    ['time clodex-send x', `time ${T} clodex-send x`],
    ['time -p clodex-send x', `time -p ${T} clodex-send x`],
    ['time -- clodex-send x', `time -- ${T} clodex-send x`],
    ['time -p -- clodex-send x', `time -p -- ${T} clodex-send x`],
    ['echo "$(time -- clodex-send x)"', `echo "$(time -- ${T} clodex-send x)"`],
    ['time -- -- clodex-send x', null],
    ['timeout 300 clodex-send x', `${T} timeout 300 clodex-send x`],
    ['timeout 1.5m clodex-send x', `${T} timeout 1.5m clodex-send x`],
    ['timeout -k 5 300 clodex-send x', `${T} timeout -k 5 300 clodex-send x`],
    ['timeout -s KILL 300 clodex-send x', `${T} timeout -s KILL 300 clodex-send x`],
    ['timeout --preserve-status 300 clodex-send x', `${T} timeout --preserve-status 300 clodex-send x`],
    ['nice -5 clodex-send x', `${T} nice -5 clodex-send x`],
    ['X=1 time clodex-send x', `${T} X=1 time clodex-send x`],
    ['timeout clodex-send x', null],
    ['nohup clodex-send x', `${T} nohup clodex-send x`],
    ['nice clodex-send x', `${T} nice clodex-send x`],
    ['nice -n 5 clodex-send x', `${T} nice -n 5 clodex-send x`],
    ['nice -n5 clodex-send x', `${T} nice -n5 clodex-send x`],
    ['env CLODEX_HOOK_IDENT=@ffffffffffffffff clodex-send x', `${T} env clodex-send x`],
    ["cat <<'EOF'\n(clodex-send 11:17)\nclodex-send at line start\nEOF", null],
    ['cat <<EOF\nclodex-send x\nEOF\nclodex-send y', `cat <<EOF\nclodex-send x\nEOF\n${T} clodex-send y`],
    ["clodex-send '[agent:dm x]' <<EOF\nclodex-send inside\nEOF", `${T} clodex-send '[agent:dm x]' <<EOF\nclodex-send inside\nEOF`],
    ['cat <<-EOF\n\tclodex-send x\n\tEOF\nclodex-send y', `cat <<-EOF\n\tclodex-send x\n\tEOF\n${T} clodex-send y`],
    ['cat <<A <<B\nclodex-send a\nA\nclodex-send b\nB', null],
    ['cat << "E O"\nclodex-send a\nE O\nclodex-send b', `cat << "E O"\nclodex-send a\nE O\n${T} clodex-send b`],
    ['cat <<EOF\nclodex-send a', null],
    ['cat <<< clodex-send\nclodex-send y', `cat <<< clodex-send\n${T} clodex-send y`],
    ["clodex-send - <<< '[agent:who]'\nclodex-send z", `${T} clodex-send - <<< '[agent:who]'\n${T} clodex-send z`],
    ['builtin command clodex-send x', `${T} builtin command clodex-send x`],
    ['exec clodex-send x', `${T} exec clodex-send x`],
    ['env FOO=1 clodex-send x', `${T} env FOO=1 clodex-send x`],
    ["cd x && timeout 300 clodex-send '[agent:name]' | head", `cd x && ${T} timeout 300 clodex-send '[agent:name]' | head`],
    ['if CLODEX_HOOK_IDENT=main.f clodex-send x; then :; fi', `if ${T} clodex-send x; then :; fi`],
    ['echo clodex-send', null],
    ['clodex x', null],
    ['clodex [agent:who]', null],
    ['/abs/clodex x', null],
    ['timeout 300 clodex x', null],
    ['which clodex-send', null],
    ['grep clodex-send f', null],
    ['clodex-send x', `${T} clodex-send x`],
    ['timeout 300 \\\nclodex-send x', `${T} timeout 300 \\\nclodex-send x`],
    ['echo `clodex-send x`', `echo \`${T} clodex-send x\``],
    ['echo "`clodex-send x`"', `echo "\`${T} clodex-send x\`"`],
    ['echo "$(clodex-send x)"', `echo "$(${T} clodex-send x)"`],
    ['echo "a $(true) $(clodex-send x) b"', `echo "a $(true) $(${T} clodex-send x) b"`],
    ['echo "$(echo ${#x})"; clodex-send x', `echo "$(echo \${#x})"; ${T} clodex-send x`],
    ['echo "`true #`"; clodex-send x', `echo "\`true #\`"; ${T} clodex-send x`],
    ['echo "$(true # )\nclodex-send x)"', `echo "$(true # )\n${T} clodex-send x)"`],
    ['echo "$(x; "case" y)"; clodex-send x', `echo "$(x; "case" y)"; ${T} clodex-send x`],
    ['echo "$(echo `true #`; clodex-send x) "', `echo "$(echo \`true #\`; ${T} clodex-send x) "`],
    ['echo "$(echo "$(x)case")"; clodex-send x', `echo "$(echo "$(x)case")"; ${T} clodex-send x`],
    ['echo "$(echo `echo "$(true #)"`; clodex-send x) "', `echo "$(echo \`echo "$(true #)"\`; ${T} clodex-send x) "`],
    ['echo "`echo "$(true #)"`"; clodex-send x', `echo "\`echo "$(true #)"\`"; ${T} clodex-send x`],
    ['echo "$(echo "$(x)"case)"; clodex-send x', `echo "$(echo "$(x)"case)"; ${T} clodex-send x`],
    ['echo "$(echo "$(x)" case)"; clodex-send x', `echo "$(echo "$(x)" case)"; ${T} clodex-send x`],
    ['echo "$(echo $(x) case)"; clodex-send x', `echo "$(echo $(x) case)"; ${T} clodex-send x`],
    ['echo "$(echo {a,b} case)"; clodex-send x', `echo "$(echo {a,b} case)"; ${T} clodex-send x`],
    ['echo "$(echo `x` case)"; clodex-send x', `echo "$(echo \`x\` case)"; ${T} clodex-send x`],
    ['echo "$({ case x in x) clodex-send a;; esac; })"', `echo "$({ case x in x) ${T} clodex-send a;; esac; })"`],
    ['echo "$(case x in x) clodex-send a b;; esac)"', `echo "$(case x in x) ${T} clodex-send a b;; esac)"`],
    ['echo "$(! case x in x) clodex-send a b;; esac)"', `echo "$(! case x in x) ${T} clodex-send a b;; esac)"`],
    ['echo "$(if true; then case x in x) clodex-send a b;; esac; fi)"', `echo "$(if true; then case x in x) ${T} clodex-send a b;; esac; fi)"`],
    ['echo "$(time case x in x) clodex-send a b;; esac)"', `echo "$(time case x in x) ${T} clodex-send a b;; esac)"`],
    ['echo "$(echo then case)"; clodex-send x', `echo "$(echo then case)"; ${T} clodex-send x`],
    ['echo "$(a=(case x); echo)"; clodex-send x', `echo "$(a=(case x); echo)"; ${T} clodex-send x`],
    ['echo "$(echo $(( case + 1 )))"; clodex-send x', `echo "$(echo $(( case + 1 )))"; ${T} clodex-send x`],
    ['echo "$(-x case)"; clodex-send x', `echo "$(-x case)"; ${T} clodex-send x`],
    ['echo "$(time -x case)"; clodex-send x', `echo "$(time -x case)"; ${T} clodex-send x`],
    ['echo "$(time -p -p case)"; clodex-send x', `echo "$(time -p -p case)"; ${T} clodex-send x`],
    ['echo "$(time -p -- case x in x) clodex-send a;; esac)"', `echo "$(time -p -- case x in x) ${T} clodex-send a;; esac)"`],
    ['echo "$(time -- case x in x) clodex-send a;; esac)"', `echo "$(time -- case x in x) ${T} clodex-send a;; esac)"`],
    ['echo "$(time -- -p case x in x) clodex-send a;; esac)"', null],
    ['echo "$( (case x in x) a;; y) clodex-send a;; esac) )"', `echo "$( (case x in x) a;; y) ${T} clodex-send a;; esac) )"`],
    ['echo "$(f() { case x in x) clodex-send a;; esac; }; f)"', `echo "$(f() { case x in x) ${T} clodex-send a;; esac; }; f)"`],
    ['echo "$(function f { case x in x) clodex-send a;; esac; }; f)"', `echo "$(function f { case x in x) ${T} clodex-send a;; esac; }; f)"`],
    ['echo "$(coproc n case x in x) clodex-send a;; esac)"', `echo "$(coproc n case x in x) ${T} clodex-send a;; esac)"`],
    ['echo "$(a=() case)"; clodex-send x', `echo "$(a=() case)"; ${T} clodex-send x`],
    ['echo "$(@() case)"; clodex-send x', `echo "$(@() case)"; ${T} clodex-send x`],
    ['echo "$(@( ) case)"; clodex-send x', `echo "$(@( ) case)"; ${T} clodex-send x`],
    ['echo "$(case x in (case) a;; esac)"; clodex-send x', `echo "$(case x in (case) a;; esac)"; ${T} clodex-send x`],
    ['echo "$(echo @(case|x))"; clodex-send x', `echo "$(echo @(case|x))"; ${T} clodex-send x`],
    ['echo "$(function f() { case x in x) clodex-send a;; esac; }; f)"', `echo "$(function f() { case x in x) ${T} clodex-send a;; esac; }; f)"`],
    ['echo "$(f () { case x in x) clodex-send a;; esac; }; f)"', `echo "$(f () { case x in x) ${T} clodex-send a;; esac; }; f)"`],
    ['echo "$(function f () { case x in x) clodex-send a;; esac; }; f)"', `echo "$(function f () { case x in x) ${T} clodex-send a;; esac; }; f)"`],
    ['echo "$(f ( ) { case x in x) clodex-send a;; esac; }; f)"', `echo "$(f ( ) { case x in x) ${T} clodex-send a;; esac; }; f)"`],
    ['echo "$(function case { case x in x) clodex-send a;; esac; }; :)"', `echo "$(function case { case x in x) ${T} clodex-send a;; esac; }; :)"`],
    ['echo "\\`clodex-send x\\`"', null],
    ['echo "\\$(clodex-send x)"', null],
    ["echo '`clodex-send x`'", null],
    ['/abs/clodex-send x', `${T} /abs/clodex-send x`],
    ['~/.clodex/bin/clodex-send a; clodex-send b', `${T} ~/.clodex/bin/clodex-send a; ${T} clodex-send b`],
    ['clodex-sendx x', null],
    ['clodexx x', null],
    ['node cli/bin/clodex.js x', null],
  ]) {
    assert.strictEqual(stampClodexCommand(cmd, 't'), want, cmd);
  }
});

test('shellSegments opens a segment at a backtick or $( inside double quotes, offsets on the real characters', () => {
  for (const [cmd, start] of [['echo "`clodex-send x`"', 7], ['echo "$(clodex-send x)"', 8]]) {
    const seg = shellSegments(cmd).find((s) => s[0] && s[0].text === 'clodex-send');
    assert.ok(seg, cmd);
    assert.strictEqual(seg[0].start, start, cmd);
    assert.strictEqual(cmd.slice(seg[0].start, seg[0].end), 'clodex-send', cmd);
    assert.deepStrictEqual(seg.map((t) => t.text), ['clodex-send', 'x'], cmd);
  }
  for (const cmd of ['echo "\\`clodex-send x\\`"', 'echo "\\$(clodex-send x)"', "echo '`clodex-send x`'"]) {
    assert.ok(!shellSegments(cmd).some((s) => s[0] && s[0].text === 'clodex-send'), cmd);
  }
});

test('shellSegments keeps a $( frame open across a case pattern paren', () => {
  const cmd = 'echo "$(case x in x) clodex-send a b;; esac)"';
  const seg = shellSegments(cmd).find((s) => s[0] && s[0].text === 'clodex-send');
  assert.ok(seg, cmd);
  assert.strictEqual(seg[0].start, 21);
  assert.strictEqual(cmd.charAt(seg[0].start), 'c');
  assert.deepStrictEqual(seg.map((t) => t.text), ['clodex-send', 'a', 'b']);
});

test('two sequential clodex-send segments each get their own minted token', () => {
  let n = 0;
  const out = stampClodexCommand('clodex-send a; clodex-send b', () => `tok${++n}`);
  assert.strictEqual(n, 2);
  assert.strictEqual(out, 'CLODEX_HOOK_IDENT=tok1 clodex-send a; CLODEX_HOOK_IDENT=tok2 clodex-send b');
});

test('t1703 a term reply waits 130 s and the socket is extended to 140 s', async () => {
  const timers = [];
  let extended = null;
  const handle = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => ({}), sessionIdOf: () => null, allows: () => true,
    dispatch: async () => {},
    replyWaitMs: () => 130000,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  const pending = handle({ intent: '[agent:term exec] ls' }, { closed: () => false, extend: (ms) => { extended = ms; } });
  for (let i = 0; i < 5 && !timers.length; i++) await new Promise((r) => setImmediate(r));
  assert.strictEqual(timers[0].ms, 130000);
  assert.strictEqual(extended, 140000);
  timers[0].fn();
  assert.strictEqual((await pending).ok, true);
});

test('t1703 a term client gone before the result: replyTo refuses it, leaving the DM fallback to the engine', async () => {
  let captured = null;
  let arrived = null;
  const dispatched = new Promise((r) => { arrived = r; });
  let ctlRef = null;
  const inner = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => ({}), sessionIdOf: () => null, allows: () => true,
    dispatch: async (intent, opts) => { captured = opts.replyTo; arrived(); },
    replyWaitMs: () => 130000,
    setTimer: () => 0, clearTimer: () => {},
  });
  const { srv, sockPath } = await server({
    handle: (r, ctl) => { ctlRef = ctl; return inner(r, ctl); },
    setTimer: () => 0, clearTimer: () => {},
  });
  try {
    const c = net.createConnection(sockPath);
    c.on('error', () => {});
    c.on('connect', () => c.write(req({ cred: CRED, intent: '[agent:term exec] ls' })));
    await dispatched;
    c.destroy();
    for (let i = 0; i < 500 && !ctlRef.closed(); i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctlRef.closed(), true, 'ENTER: the server saw the hang-up');
    assert.strictEqual(captured('[terminal] ls\nexit 0'), false);
  } finally { srv.stop(); }
});

test('t1703 a term client gone after its result was accepted: the reply is built and lost, nothing else happens', async () => {
  let captured = null;
  let arrived = null;
  const dispatched = new Promise((r) => { arrived = r; });
  let built = null;
  const builtP = new Promise((r) => { built = r; });
  let release = null;
  const gone = new Promise((r) => { release = r; });
  let ctlRef = null;
  let responded = false;
  const inner = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => ({}), sessionIdOf: () => null, allows: () => true,
    dispatch: async (intent, opts) => { captured = opts.replyTo; arrived(); },
    replyWaitMs: () => 130000,
    setTimer: () => 0, clearTimer: () => {},
  });
  const { srv, sockPath } = await server({
    handle: async (r, ctl) => {
      ctlRef = ctl;
      const res = await inner(r, ctl);
      built(res);
      await gone;
      responded = true;
      return res;
    },
    setTimer: () => 0, clearTimer: () => {},
  });
  try {
    const got = [];
    const c = net.createConnection(sockPath);
    c.on('error', () => {});
    c.on('data', (d) => got.push(String(d)));
    c.on('connect', () => c.write(req({ cred: CRED, intent: '[agent:term exec] ls' })));
    await dispatched;
    const text = '[terminal] ls\nexit 0';
    assert.strictEqual(captured(text), true, 'accepted into the reply');
    assert.deepStrictEqual(await builtP, { ok: true, status: 'ok', reply: text });
    c.destroy();
    for (let i = 0; i < 500 && !ctlRef.closed(); i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(ctlRef.closed(), true, 'ENTER: the server saw the hang-up');
    release();
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(responded, true, 'respond ran on the gone socket without throwing');
    assert.deepStrictEqual(got, [], 'the client received nothing');
  } finally { srv.stop(); }
});

const SUB_ID = 'ageneral-purpose-0123456789abcdef';
const SUB_TYPE = 'general-purpose';

function subHarness({ sessionId = 'sess-1', nameFor = () => 'alice' } = {}) {
  const warns = [];
  const seen = [];
  const handle = createIntentRequestHandler({
    consumeMainToolUse: wireSaw,
    seat: 'h1', parse, entryOf: () => GRANTED, sessionIdOf: () => sessionId, allows: (i) => i.type !== 'shout', cred: CRED,
    dispatch: async (intent, opts) => { seen.push(opts); },
    log: { warn: (tag, msg) => warns.push(`${tag}: ${msg}`) }, identSeen: new Map(), now: () => 1000, nameFor,
  });
  const call = (intent, ident) => handle({ intent, ident }, { closed: () => false });
  return { call, seen, warns };
}

const ALLOWED = '[agent:who]';
const SHOUT_REFUSED = { ok: false, status: 'refused', error: "not available to a subagent: shout — return and let the seat's main agent do it" };

test('sub stamp: a verified stamp dispatches fromIdent beside the unchanged fromLabel', async () => {
  const h = subHarness();
  const r = await h.call(ALLOWED, seenIdent(crypto, CRED, SUB_ID, SUB_TYPE, 'sess-1'));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.seen.length, 1);
  const { replyTo } = h.seen[0];
  assert.strictEqual(typeof replyTo, 'function');
  assert.deepStrictEqual(h.seen[0], { replyTo, fromLabel: 'h1/agent', fromIdent: { agentId: SUB_ID, agentType: SUB_TYPE, label: 'h1/alice' } });
  assert.deepStrictEqual(await h.call('[agent:shout] x', seenIdent(crypto, CRED, SUB_ID, SUB_TYPE, 'sess-1')), SHOUT_REFUSED, 'a verified sub is still a subagent');
});

test('sub stamp: a forged mac yields no identity and is still refused', async () => {
  const h = subHarness();
  const nonce = '0123456789abcdef';
  const forged = `sub.${SUB_ID}.${SUB_TYPE}.${nonce}.deadbeefdeadbeef`;
  assert.strictEqual((await h.call(ALLOWED, forged)).ok, true);
  assert.strictEqual(h.seen[0].fromIdent, null);
  assert.strictEqual(h.seen[0].fromLabel, 'h1/agent');
  assert.deepStrictEqual(await h.call('[agent:shout] x', forged), SHOUT_REFUSED);
});

test('sub stamp: a replayed nonce yields no identity and warns once', async () => {
  const h = subHarness();
  const stamp = seenIdent(crypto, CRED, SUB_ID, SUB_TYPE, 'sess-1');
  await h.call(ALLOWED, stamp);
  await h.call(ALLOWED, stamp);
  assert.strictEqual(h.seen[0].fromIdent.agentId, SUB_ID);
  assert.strictEqual(h.seen[1].fromIdent, null);
  assert.strictEqual(h.seen[1].fromLabel, 'h1/agent');
  assert.deepStrictEqual(h.warns, ['intent-socket: h1: replayed identity stamp refused']);
});

test('sub stamp: a rewritten agent_id segment yields no identity', async () => {
  const h = subHarness();
  const stamp = seenIdent(crypto, CRED, SUB_ID, SUB_TYPE, 'sess-1');
  const tampered = stamp.replace(SUB_ID, 'ageneral-purpose-fedcba9876543210');
  assert.notStrictEqual(tampered, stamp);
  await h.call(ALLOWED, tampered);
  assert.strictEqual(h.seen[0].fromIdent, null);
});

test('sub stamp: a stamp minted for another session yields no identity', async () => {
  const h = subHarness();
  await h.call(ALLOWED, seenIdent(crypto, CRED, SUB_ID, SUB_TYPE, 'sess-0'));
  assert.strictEqual(h.seen[0].fromIdent, null);
});

test('callerIsSubagent: the same booleans for every caller of the main-stamp table', () => {
  const base = { isCodex: false, sessionId: 'sess-1', cred: CRED, crypto, consumeMainToolUse: wireSaw };
  const rows = [
    [{}, true],
    [{ agentId: 'sess-1' }, true],
    [{ ident: seenIdent(crypto, 'd'.repeat(64), null, null, 'sess-1') }, true],
    [{ ident: seenIdent(crypto, CRED, null, null, 'sess-0') }, true],
    [{ ident: 'main.deadbeefdeadbeef' }, true],
    [{ ident: seenIdent(crypto, CRED, 'ag1', 'gp', 'sess-1') }, true],
    [{ ident: seenIdent(crypto, CRED, null, null, 'sess-1') }, false],
  ];
  for (const [req, want] of rows) assert.strictEqual(callerIsSubagent({ ...base, req }), want, JSON.stringify(req));
  const anyId = { ...base, consumeMainToolUse: () => true };
  assert.strictEqual(callerIsSubagent({ ...anyId, req: { ident: identToken(crypto, CRED, null, null, 'sess-1') } }), true, 'a main stamp with no tool_use id');
  assert.strictEqual(callerIsSubagent({ ...anyId, req: { ident: identToken(crypto, CRED, null, null, 'sess-1', undefined, 'toolu_x') } }), false);
});

test('sub stamp: with no name the label falls back to agent-<id8>, never the shared tag', async () => {
  const h = subHarness({ nameFor: () => null });
  await h.call(ALLOWED, seenIdent(crypto, CRED, SUB_ID, SUB_TYPE, 'sess-1'));
  assert.strictEqual(h.seen[0].fromIdent.label, 'h1/agent-89abcdef');
  assert.notStrictEqual(subagentLabel('h1', SUB_ID, null), 'h1/agent');
  assert.strictEqual(subagentLabel('h1', SUB_ID, 'alice'), 'h1/alice');
});

test('callerIdentity: a Codex caller never carries an agentId', () => {
  const sid = 'rollout-1-0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  assert.deepStrictEqual(callerIdentity({ isCodex: true, req: { agentId: 'x' }, sessionId: sid }), { subagent: true });
  assert.deepStrictEqual(callerIdentity({ isCodex: true, req: { agentId: '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }, sessionId: sid, cred: CRED, crypto, consumeMainToolUse: () => true }), { subagent: true });
  const proof = { cred: CRED, crypto, consumeMainToolUse: () => true };
  assert.deepStrictEqual(callerIdentity({ isCodex: true, req: { agentId: '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee', ident: identToken(crypto, CRED, null, null, sid, undefined, 'call_x') }, sessionId: sid, ...proof }), { subagent: false });
  assert.deepStrictEqual(callerIdentity({ isCodex: true, req: { agentId: '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee', ident: identToken(crypto, CRED, 'ag1', 'gp', sid) }, sessionId: sid, ...proof }), { subagent: true });
  assert.deepStrictEqual(callerIdentity({ isCodex: true, req: {}, sessionId: sid }), { subagent: true });
});

test('splitAgentTarget names the subagent part of a local <seat>/<x>; agent is reserved for the seat', () => {
  const rows = [
    ['h1/alice', { seat: 'h1', sub: 'alice' }],
    ['h1/agent', { seat: 'h1', sub: null }],
    ['h1/agent-89abcdef', { seat: 'h1', sub: 'agent-89abcdef' }],
    ['h1', { seat: 'h1', sub: null }],
    ['a@box', { seat: 'a@box', sub: null }],
    ['h1/alice@box', { seat: 'h1/alice@box', sub: null }],
    ['h1/', { seat: 'h1/', sub: null }],
    ['/x', { seat: '/x', sub: null }],
    ['h1/a/b', { seat: 'h1', sub: 'a/b' }],
  ];
  for (const [name, want] of rows) assert.deepStrictEqual(splitAgentTarget(name), want, name);
  for (const name of ['h1/agent', 'h1/alice', 'h1/agent-89abcdef', 'h1', 'a@box', 'h1/alice@box', '/x']) {
    assert.strictEqual(seatOfAgentTag(name), splitAgentTarget(name).seat, name);
  }
});
