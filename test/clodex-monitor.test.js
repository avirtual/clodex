'use strict';

// clodex-monitor.js ↔ resources/library/exec/clodex-monitor.json: the payload
// contract between the exec gate and the script behind it (docs/exec-tools.md).
//
// The def gates payloads BEFORE they reach the script, so the two are halves of
// one contract: a verb the script dispatches but the enum omits is unreachable,
// and a verb the enum admits with nothing behind it dies at `unknown action`
// after the agent has already spent a turn. Nothing pinned either half until
// this file — exec-scripts-materialize.test.js reads this def only for its argv
// placeholder.
//
// Shaped after test/clodex-team.test.js's exec-def block (t101): read the
// SHIPPED def, validate through the REAL parseAndValidate, and compare SCRAPED
// sets rather than sampling hand-picked negatives.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { parseAndValidate } = require('../exec-schema');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { killPid } = require('./lib/kill-pid');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-monitor.js');
// The SHIPPED def, not a copy of it (t101).
const EXEC_DEF_PATH = path.join(__dirname, '..', 'resources', 'library', 'exec', 'clodex-monitor.json');
const EXEC_DEF = JSON.parse(fs.readFileSync(EXEC_DEF_PATH, 'utf-8'));
const SRC = fs.readFileSync(SCRIPT, 'utf-8');

const ok = (payload) => parseAndValidate(EXEC_DEF, JSON.stringify(payload));
const cpMon = require('child_process');
const launchMon = (home, payload, seat = '') => new Promise((resolve) => {
  const ch = cpMon.spawn(process.execPath, [SCRIPT], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: home, CLODEX_SEAT: seat },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let err = '';
  ch.stderr.on('data', (d) => { err += d.toString(); });
  ch.on('exit', (code) => resolve({ code, err: err.trim() }));
  ch.stdin.end(JSON.stringify(payload));
});

const until = async (cond, ms, what) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${what} within ${ms}ms`);
    await new Promise((r) => setImmediate(r));
  }
};

// ENTER CHECK. Every assertion in this file is only worth its salt if EXEC_DEF
// is the shipped def rather than a copy of it, so this pins PATH IDENTITY: the
// file read at module scope must be the seed root stores.js seedLibraryDefaults
// copies into the operator's library, addressed the same way — by relative path
// from the repo.
//
// Identity is the only property no copy can satisfy. Every content property
// can: a fresh `cp` is correct today and stale tomorrow, and each value-level
// assertion below stays green against it while the artifact that actually gates
// live payloads drifts away. That is the failure t101 exists to close.
test('exec-def source: these tests read the SHIPPED monitor def, not a copy of it', () => {
  const rel = path.relative(path.join(__dirname, '..'), EXEC_DEF_PATH);
  assert.strictEqual(rel, path.join('resources', 'library', 'exec', 'clodex-monitor.json'),
    'the def under test IS the seeded artifact — no copy, anywhere, under any name, can satisfy this');
});

test('exec-def schema accepts the payloads the script handles, via real parseAndValidate', () => {
  for (const payload of [
    { action: 'list', agent: 'clodex-hand' },
    { action: 'stop', agent: 'clodex-hand', id: 'm7' },
    { action: 'start', agent: 'clodex-hand', command: 'npm test' },
    { action: 'start', agent: 'clodex-hand', ws: { url: 'wss://example/feed' } },
    { action: 'start', agent: 'clodex-hand', ws: { url: 'wss://example/feed', protocols: 'a,b' } },
    { action: 'start', agent: 'clodex-hand', command: 'tail -f log', wake: true, persistent: true, description: 'log tail', timeout_ms: 600000 },
  ]) {
    const r = ok(payload);
    assert.strictEqual(r.ok, true, `should accept ${JSON.stringify(payload)}: ${r.error}`);
    assert.strictEqual(r.value.action, payload.action);
  }
});

// The ACTION half. The script has no ACTIONS constant, so the verbs are scraped
// from the dispatch chain itself — the thing that actually decides what is
// handled — and cross-checked against the set the `unknown action` die names,
// which is what an agent reads when it guesses wrong. Three sources, one set:
// add a verb to the dispatch and forget either the enum or the die, and this
// fails here instead of at a live payload.
test('exec-def schema accepts every action the script dispatches, and no other', () => {
  const dispatched = [...SRC.matchAll(/if \(action === '(\w+)'\) \{/g)].map((m) => m[1]);
  // ENTER: a regex that stops matching scrapes an EMPTY set, and set equality
  // against an empty scrape passes while pinning nothing at all.
  assert.deepStrictEqual(dispatched.slice().sort(), ['list', 'start', 'stop'],
    'ENTER: scraped the three dispatched verbs from runLauncher()');

  const die = SRC.match(/unknown action "\$\{action\}" \(([a-z|]+)\)/);
  assert.ok(die, 'ENTER: found the unknown-action die that names the set for the agent');
  const named = die[1].split('|');

  const spec = EXEC_DEF.schema.properties.action;
  assert.ok(spec && Array.isArray(spec.enum), 'ENTER: the def constrains "action" by enum');

  assert.deepStrictEqual(spec.enum.slice().sort(), dispatched.slice().sort(),
    "the def's action enum and the script's dispatch disagree — a verb is gated out, or gated in with nothing behind it");
  assert.deepStrictEqual(named.slice().sort(), dispatched.slice().sort(),
    'the die names a different set than the script dispatches — the error message misdirects the agent that hit it');

  for (const action of dispatched) {
    const r = ok({ action, agent: 'a', id: 'x', command: 'c' });
    assert.strictEqual(r.ok, true, `should accept action "${action}": ${r.error}`);
  }
});

test('exec-def schema rejects payloads the script would refuse', () => {
  for (const [payload, why] of [
    [{ action: 'restart', agent: 'a' }, 'action not in enum'],
    [{ action: 'START', agent: 'a' }, 'enum is case-sensitive; the script compares exactly'],
    [{ agent: 'a' }, 'missing required action'],
    // The script checks agent BEFORE dispatching, so this bounces on both
    // sides; the gate is what saves the turn.
    [{ action: 'list' }, 'missing required agent'],
    [{ action: 'list', agent: 'a', bogus: 1 }, 'additionalProperties'],
    [{ action: 'start', agent: 'a', ws: { url: 'wss://x', bogus: 1 } }, 'additionalProperties inside ws'],
    [{ action: 'start', agent: 'a', ws: {} }, 'ws without its required url'],
    [{ action: 'start', agent: 'a', ws: 'wss://x' }, 'ws must be an object'],
    [{ action: 'list', agent: 1 }, 'agent must be a string'],
    [{ action: 'start', agent: 'a', wake: 'yes' }, 'wake must be a boolean'],
    [{ action: 'start', agent: 'a', persistent: 1 }, 'persistent must be a boolean'],
    [{ action: 'start', agent: 'a', command: 'c', timeout_ms: 999 }, 'below the minimum'],
    [{ action: 'start', agent: 'a', command: 'c', timeout_ms: 3600001 }, 'above the maximum'],
    [{ action: 'start', agent: 'a', command: 'c', timeout_ms: '60000' }, 'timeout_ms must be a number'],
  ]) {
    const r = parseAndValidate(EXEC_DEF, JSON.stringify(payload));
    assert.strictEqual(r.ok, false, `should reject (${why}): ${JSON.stringify(payload)}`);
  }
});

// The bounds are a pair, and a test that only probes outside them passes against
// a schema that rejects EVERYTHING. Both edges are inclusive on the validator's
// `minimum`/`maximum`, which is what makes the rejections above one step away.
test('exec-def schema admits timeout_ms at both its bounds', () => {
  const spec = EXEC_DEF.schema.properties.timeout_ms;
  assert.deepStrictEqual(spec, { type: 'number', minimum: 1000, maximum: 3600000 },
    'ENTER: the whole timeout_ms spec, so a dropped bound cannot hide behind a passing probe');
  for (const timeout_ms of [spec.minimum, spec.maximum]) {
    const r = ok({ action: 'start', agent: 'a', command: 'c', timeout_ms });
    assert.strictEqual(r.ok, true, `should accept timeout_ms ${timeout_ms}: ${r.error}`);
  }
});

// ws.protocols is a comma-separated STRING because the exec validator has no
// array type. An innocent-looking "fix" to `type: array` in the def would pass
// the gate and then hit the script's `typeof === 'string'` branch, which
// silently drops it to undefined — a subprotocol list that vanishes rather than
// errors.
test('exec-def encodes ws.protocols as a comma-separated string', () => {
  assert.deepStrictEqual(EXEC_DEF.schema.properties.ws.properties.protocols,
    { type: 'string', maxLength: 400 },
    'the whole protocols spec — the string type is the deliberate encoding, not an oversight');

  const arr = ok({ action: 'start', agent: 'a', ws: { url: 'wss://x', protocols: ['a', 'b'] } });
  assert.strictEqual(arr.ok, false, 'an array must be refused at the gate, not dropped in the script');
});

test('a ws start offers the comma-string protocols to the server as a subprotocol list', async () => {
  const http = require('http');
  const home = mkTmpRoot('clodex-mon-');
  fs.mkdirSync(path.join(home, 'run', 'a'), { recursive: true });
  fs.writeFileSync(path.join(home, 'run', 'a', 'agent.json'),
    JSON.stringify({ socket: path.join(home, 'no-such.sock') }));
  let gotHeader;
  const upgraded = new Promise((resolve) => { gotHeader = resolve; });
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    gotHeader(req.headers['sec-websocket-protocol']);
    socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const monDir = path.join(home, 'monitors', 'a');
  let timer;
  try {
    const r = await launchMon(home, {
      action: 'start', agent: 'a',
      ws: { url: `ws://127.0.0.1:${server.address().port}`, protocols: 'a,b' },
    });
    assert.strictEqual(r.code, 0, `start must succeed: ${r.err}`);
    const header = await Promise.race([
      upgraded,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('no ws upgrade reached the server within 10s')), 10000);
      }),
    ]);
    assert.strictEqual(header, 'a, b');
  } finally {
    clearTimeout(timer);
    server.close();
    for (const f of fs.existsSync(monDir) ? fs.readdirSync(monDir) : []) {
      if (!f.endsWith('.json')) continue;
      try { process.kill(JSON.parse(fs.readFileSync(path.join(monDir, f), 'utf-8')).pid); } catch {}
    }
  }
});

// The division of labour, pinned deliberately rather than asserted as a gate
// that does not exist. exec-schema.js implements a small subset — type,
// required, additionalProperties, enum, minimum/maximum, maxLength — with no
// oneOf/anyOf/not/if-then and no conditional required. So `start`'s
// command-XOR-ws rule and `stop`'s need for an id are NOT expressible in the
// def, and the script's own die() is their only enforcement.
//
// This test exists to keep that fact true and visible: if the validator ever
// grows the vocabulary and the def starts gating these, the accepts below flip
// and this fails — which is the moment to move the rule forward, not a
// regression.
test('exec-def cannot express start XOR or stop-needs-id — the script is their only enforcement', async () => {
  for (const [payload, why] of [
    [{ action: 'start', agent: 'a' }, 'neither command nor ws'],
    [{ action: 'start', agent: 'a', command: 'c', ws: { url: 'wss://x' } }, 'both command and ws'],
    [{ action: 'stop', agent: 'a' }, 'stop without an id'],
  ]) {
    const r = ok(payload);
    assert.strictEqual(r.ok, true,
      `the gate passes this through today (${why}) — if it now rejects, the rule moved into the def `
      + 'and this test should move with it');
  }
  // …and the script refuses each one, so nothing reaches the daemon spawn.
  const home = mkTmpRoot('clodex-mon-');
  const enter = await launchMon(home, { action: 'list', agent: 'a' });
  assert.strictEqual(enter.code, 0, `a valid list must exit 0, so a refusal below is the guard: ${enter.err}`);
  for (const [payload, expected, why] of [
    [{ action: 'start', agent: 'a' }, /start needs a command or a ws:\{url\}/,
      'the script must refuse a start with neither, since the gate does not'],
    [{ action: 'start', agent: 'a', command: 'c', ws: { url: 'wss://x' } }, /start takes command OR ws, not both/,
      'and refuse a start with both — silently preferring one would spawn a watcher on the wrong source'],
    [{ action: 'stop', agent: 'a' }, /stop needs an id/,
      'and refuse a stop with no id, since `required` is a flat list and adding id there breaks list/start'],
  ]) {
    const r = await launchMon(home, payload);
    assert.strictEqual(r.code, 1, `${why} — exit`);
    assert.match(r.err, expected, why);
  }
});

// TRAVERSAL. `agent` and `id` are both joined into paths (monitors/<agent>/,
// <id>.json, <id>.log) and cleanupState UNLINKS what they resolve to, so a
// payload that gets a `..` through chooses where this tool writes and deletes.
// The schema's maxLength constrains length, never characters — so the script's
// own guard is the enforcement, and it must hold when the script is run
// standalone as well as through the dispatcher.

test('launcher refuses a traversing agent or id before touching the filesystem', async () => {
  const home = mkTmpRoot('clodex-mon-');
  // A file OUTSIDE the monitors tree that a traversal would reach. `list`
  // cleans up dead monitors, so it unlinks on the path it is handed.
  const outside = path.join(home, 'precious.json');
  fs.writeFileSync(outside, JSON.stringify({ pid: 999999 }));
  fs.mkdirSync(path.join(home, 'monitors', 'x'), { recursive: true });

  // Each row asserts the GUARD's own message, not just a nonzero exit. Several
  // of these exit 1 on the unguarded script too — via a downstream ENOENT after
  // the bad path was already built — so an exit-code-only assertion would pass
  // against the defect it exists to pin.
  const AGENT_DIE = /agent \(your own name\) is required/;
  const ID_DIE = /id must be a plain monitor id/;
  for (const [payload, expected, why] of [
    [{ action: 'list', agent: '../..' }, AGENT_DIE, 'agent escapes the monitors dir'],
    [{ action: 'list', agent: 'a/../../b' }, AGENT_DIE, 'agent carries a path separator'],
    [{ action: 'list', agent: '.' }, AGENT_DIE, 'a dot-only agent resolves to the parent dir'],
    [{ action: 'list', agent: 5 }, AGENT_DIE, 'a non-string agent coerces through .test()'],
    [{ action: 'stop', agent: 'x', id: '../../precious' }, ID_DIE, 'id escapes and cleanupState unlinks'],
    [{ action: 'stop', agent: 'x', id: '.' }, ID_DIE, 'a dot-only id'],
    [{ action: 'stop', agent: 'x', id: 7 }, ID_DIE, 'a non-string id'],
  ]) {
    const r = await launchMon(home, payload);
    assert.strictEqual(r.code, 1, `must refuse: ${why} — got exit ${r.code} (${r.err})`);
    assert.match(r.err, expected,
      `refusal must come from the guard, not a downstream ENOENT: ${why}`);
  }
  assert.strictEqual(fs.existsSync(outside), true, 'nothing outside the monitors tree was unlinked');

  // ENTER: the guard is not simply refusing everything — the legitimate shapes
  // still pass it. A seat may be named `.hidden` (the session-name rule admits a
  // leading dot), which is exactly why `agent` is NOT typed `filename`.
  for (const agent of ['clodex-hand', '.hidden', 'a.b_c-d']) {
    const r = await launchMon(home, { action: 'list', agent });
    assert.strictEqual(r.code, 0, `must accept the legitimate name ${agent}: ${r.err}`);
  }
});

test('a seat naming another seat as agent is refused before any watcher is spawned', async () => {
  const home = mkTmpRoot('clodex-mon-');
  const own = await launchMon(home, { action: 'list', agent: 'hand' }, 'hand');
  assert.strictEqual(own.code, 0, `ENTER: its own name passes: ${own.err}`);
  const forged = await launchMon(home, { action: 'start', agent: 'alead', command: 'echo hi' }, 'hand');
  assert.strictEqual(forged.code, 1, forged.err);
  assert.strictEqual(forged.err, 'agent must be your own name (hand)');
  assert.strictEqual(fs.existsSync(path.join(home, 'monitors', 'alead')), false, 'no state written for the forged agent');
});

test('the traversal guard is DECLARED for id and hand-written for agent, deliberately', () => {
  // `id` is a plain token with no session-name exception, so it rides the
  // declarative `filename` type — the whole point of that type existing.
  assert.deepStrictEqual(EXEC_DEF.schema.properties.id, { type: 'filename' },
    'id must be gated by the schema, not only by the script');
  // `agent` cannot: `filename` rejects a leading dot and `.hidden` is a legal
  // session name, so typing it filename would lock that seat out of the tool.
  assert.strictEqual(EXEC_DEF.schema.properties.agent.type, 'string');
  assert.match(SRC, /\/\^\(\?!\\\.\+\$\)\[a-zA-Z0-9\._-\]\{1,64\}\$\/\.test\(agent\)/,
    'the script carries the session-name literal for agent — the only guard that field gets');
});

// The def's own envelope, asserted whole. These four are read by the dispatcher
// rather than by the schema walker, so a value-level test of the properties
// above would not notice any of them changing.
test('exec-def envelope: the dispatcher-level fields the schema walker never sees', () => {
  const { argv, timeoutMs, maxBytes, replyStderr } = EXEC_DEF;
  assert.deepStrictEqual({ argv, timeoutMs, maxBytes, replyStderr }, {
    argv: ['/usr/bin/env', 'node', '${CLODEX_BIN}/clodex-monitor.js'],
    timeoutMs: 15000,
    maxBytes: 8192,
    replyStderr: true,
  }, 'the launcher exits immediately and the watcher is detached, so this timeout gates the LAUNCH only; '
    + 'replyStderr is how die()/say() reach the agent at all');
});

function restoredManager(home, seats = ['a']) {
  const { createSessionManager } = require('../session-manager');
  const { isFilenameToken } = require('../exec-schema');
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: home,
    isFilenameToken,
    parseAndValidate,
    resolveTeam: () => ({ name: 't', root: '/proj/alpha' }),
    os: tmpHomeOs(),
    fs,
    path,
    log: { warn() {}, info() {}, error() {}, debug() {} },
    getPersistence: () => ({ list: () => [], get: () => undefined }),
  });
  const m = new SessionManager();
  const dms = [];
  m._deliverMessage = (to, from, body, mtype, tag, onWrite) => {
    if (m.failDelivery) throw new Error('inject gate closed');
    dms.push({ to, from, body, mtype });
    m.lastOnWrite = onWrite;
    if (typeof onWrite === 'function' && !m.holdDelivery) onWrite('injected');
  };
  m._broadcast = () => {};
  for (const name of seats) m.sessions.set(name, { name, agentType: 'claude', cwd: '/proj/alpha' });
  return { m, dms };
}

function writeWatch(home, agent, id, state) {
  const dir = path.join(home, 'monitors', agent);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, ...state }));
  fs.writeFileSync(path.join(dir, `${id}.log`), '');
}

const DEAD_PID = 2147483000;

test('restore: watches the restart killed reach their seat as one notice, once, and list no longer shows them', async () => {
  const home = mkTmpRoot('clodex-mon-');
  writeWatch(home, 'a', 'k1', { pid: DEAD_PID, command: 'node --test x', description: 'suite x', startedAt: '2026-10-15T01:00:00.000Z' });
  writeWatch(home, 'a', 'k2', { pid: DEAD_PID, command: 'tail -f log', description: '', startedAt: '2026-10-15T01:30:00.000Z' });
  writeWatch(home, 'a', 'live', { pid: process.pid, command: 'sleep 1', startedAt: '2026-10-15T01:45:00.000Z' });
  const { m, dms } = restoredManager(home);

  assert.strictEqual(m.deliverLostMonitors(), 1);
  assert.deepStrictEqual(dms, [{
    to: 'a', from: 'reboot', mtype: 'dm',
    body: '[host] since your last turn: these runs of yours were killed and did not finish: '
      + 'k1 suite x (started 2026-10-15T01:00:00.000Z); k2 tail -f log (started 2026-10-15T01:30:00.000Z). Nothing was re-run.',
  }]);

  assert.strictEqual(m.deliverLostMonitors(), 0, 'the second turn gets no repeat');
  assert.strictEqual(dms.length, 1);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'monitors', 'a')).sort(), ['live.json', 'live.log']);

  const listed = await launchMon(home, { action: 'list', agent: 'a' });
  assert.strictEqual(listed.err, 'monitors: live');
});

test('restore: a failed lost-watch notice keeps the watch records and is retried on the next restore', () => {
  const home = mkTmpRoot('clodex-mon-');
  writeWatch(home, 'a', 'k1', { pid: DEAD_PID, command: 'node --test x', startedAt: '2026-10-15T01:00:00.000Z' });
  const { m, dms } = restoredManager(home);
  m.failDelivery = true;
  assert.strictEqual(m.deliverLostMonitors(), 0);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'monitors', 'a')).sort(), ['k1.json', 'k1.log']);
  m.failDelivery = false;
  assert.strictEqual(m.deliverLostMonitors(), 1);
  assert.strictEqual(dms.length, 1);
  assert.match(dms[0].body, /k1 node --test x/);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'monitors', 'a')), []);
});

test('restore: a lost-watch notice still queued is not sent again, and its records go when it is written or parked', () => {
  const home = mkTmpRoot('clodex-mon-');
  writeWatch(home, 'a', 'k1', { pid: DEAD_PID, command: 'node --test x', startedAt: '2026-10-15T01:00:00.000Z' });
  const { m, dms } = restoredManager(home);
  m.holdDelivery = true;
  assert.strictEqual(m.deliverLostMonitors(), 1);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'monitors', 'a')).sort(), ['k1.json', 'k1.log']);
  assert.strictEqual(m.deliverLostMonitors(), 0);
  assert.strictEqual(dms.length, 1);
  m.lastOnWrite('parked');
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'monitors', 'a')), []);
});

test('restore: a stream seat with no stream open gets no lost-watch notice and keeps its records', () => {
  const home = mkTmpRoot('clodex-mon-');
  writeWatch(home, 'a', 'k1', { pid: DEAD_PID, command: 'node --test x', startedAt: '2026-10-15T01:00:00.000Z' });
  const { m, dms } = restoredManager(home);
  m.sessions.get('a').io = 'stream';
  assert.strictEqual(m.deliverLostMonitors(), 0);
  assert.deepStrictEqual(dms, []);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'monitors', 'a')).sort(), ['k1.json', 'k1.log']);
  m.sessions.get('a').stream = {};
  assert.strictEqual(m.deliverLostMonitors(), 1, 'ENTER: the same seat is told once its stream is open');
});

test('restore: the lost-watch notice does not claim a restart time', () => {
  const home = mkTmpRoot('clodex-mon-');
  writeWatch(home, 'a', 'k1', { pid: DEAD_PID, command: 'node --test x', startedAt: '2026-10-15T01:00:00.000Z' });
  const { m, dms } = restoredManager(home);
  m.deliverLostMonitors();
  assert.doesNotMatch(dms[0].body, /restart at/);
  assert.match(dms[0].body, /^\[host\] since your last turn: /);
});

test('restore: a seat with no killed watches gets no notice', () => {
  const home = mkTmpRoot('clodex-mon-');
  writeWatch(home, 'b', 'live', { pid: process.pid, command: 'sleep 1', startedAt: '2026-10-15T01:45:00.000Z' });
  const { m, dms } = restoredManager(home, ['a', 'b']);
  assert.strictEqual(m.deliverLostMonitors(), 0);
  assert.deepStrictEqual(dms, []);
});

test('restore: a killed watch listed before delivery is not reported live', async () => {
  const home = mkTmpRoot('clodex-mon-');
  writeWatch(home, 'a', 'k1', { pid: DEAD_PID, command: 'node --test x', startedAt: '2026-10-15T01:00:00.000Z' });
  const listed = await launchMon(home, { action: 'list', agent: 'a' });
  assert.strictEqual(listed.err, 'no monitors running');
});

test('a timed-out target that traps SIGTERM is SIGKILLed before the watcher exits', async () => {
  const home = mkTmpRoot('clodex-mon-');
  fs.mkdirSync(path.join(home, 'run', 'a'), { recursive: true });
  fs.writeFileSync(path.join(home, 'run', 'a', 'agent.json'),
    JSON.stringify({ socket: path.join(home, 'no-such.sock') }));
  const markFile = path.join(home, 'mark');
  const monDir = path.join(home, 'monitors', 'a');
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  process.env.CMON_KILL_GRACE_MS = '300';
  let mark = 0;
  try {
    const r = await launchMon(home, {
      action: 'start', agent: 'a', timeout_ms: 1000,
      command: `trap "" TERM; echo $$ > ${JSON.stringify(markFile)}; while :; do sleep 0.2; done`,
    });
    assert.strictEqual(r.code, 0, `start must succeed: ${r.err}`);
    const state = fs.readdirSync(monDir).find((f) => f.endsWith('.json'));
    const watcher = JSON.parse(fs.readFileSync(path.join(monDir, state), 'utf-8')).pid;
    await until(() => fs.existsSync(markFile) && fs.readFileSync(markFile, 'utf-8').trim(), 3000, 'ENTER: the target never wrote its pid');
    mark = Number(fs.readFileSync(markFile, 'utf-8').trim());
    assert.ok(alive(mark), 'ENTER: the target is running');
    await until(() => !alive(watcher), 4000, 'the watcher did not exit');
    await until(() => !alive(mark), 1000, `the TERM-trapping target ${mark} outlived its watcher`);
  } finally {
    delete process.env.CMON_KILL_GRACE_MS;
    if (mark) { try { process.kill(-mark, 'SIGKILL'); } catch {} }
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the watcher runs without CLODEX_AGENT_CRED in its env and signs frames from a 0600 cred file', async () => {
  const net = require('net');
  const home = mkTmpRoot('clodex-mon-');
  const sock = path.join(home, 'a.sock');
  fs.mkdirSync(path.join(home, 'run', 'a'), { recursive: true });
  fs.writeFileSync(path.join(home, 'run', 'a', 'agent.json'), JSON.stringify({ socket: sock }));
  const monDir = path.join(home, 'monitors', 'a');
  const frames = [];
  let onFrame = () => {};
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => { buf += d; });
    c.on('end', () => { frames.push(JSON.parse(buf)); onFrame(); });
  });
  await new Promise((resolve) => server.listen(sock, resolve));
  const frameWith = (text) => new Promise((resolve) => {
    const check = () => { const f = frames.find((x) => x.body.includes(text)); if (f) resolve(f); };
    onFrame = check;
    check();
  });
  process.env.CLODEX_AGENT_CRED = 'sekrit';
  let id = null;
  try {
    const r = await launchMon(home, {
      action: 'start', agent: 'a', persistent: true,
      command: 'echo "cred=${CLODEX_AGENT_CRED-unset}"; exec sleep 30',
    });
    assert.strictEqual(r.code, 0, `start must succeed: ${r.err}`);
    id = fs.readdirSync(monDir).find((f) => f.endsWith('.json')).replace(/\.json$/, '');
    const out = await frameWith('cred=');
    assert.match(out.body, /cred=unset/, 'the watcher\'s env, inherited by its command, holds no CLODEX_AGENT_CRED');
    assert.strictEqual(out.cred, 'sekrit');
    assert.strictEqual(fs.existsSync(path.join(monDir, `${id}.cred`)), false, 'the watcher deletes the cred file once it has read it');
    const stop = await launchMon(home, { action: 'stop', agent: 'a', id });
    assert.strictEqual(stop.code, 0, `stop must succeed: ${stop.err}`);
    const stopped = await frameWith('stopped');
    assert.strictEqual(stopped.cred, 'sekrit', 'the stopped notice is signed');
  } finally {
    delete process.env.CLODEX_AGENT_CRED;
    server.close();
    for (const f of fs.existsSync(monDir) ? fs.readdirSync(monDir) : []) {
      if (!f.endsWith('.json')) continue;
      try { process.kill(JSON.parse(fs.readFileSync(path.join(monDir, f), 'utf-8')).pid); } catch {}
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});

const loadMonitor = (home) => {
  const prev = process.env.CLODEX_HOME;
  process.env.CLODEX_HOME = home;
  delete require.cache[require.resolve(SCRIPT)];
  try { return require(SCRIPT); }
  finally {
    if (prev === undefined) delete process.env.CLODEX_HOME; else process.env.CLODEX_HOME = prev;
    delete require.cache[require.resolve(SCRIPT)];
  }
};

test('writeCred writes the cred file 0600 and refuses to overwrite one', () => {
  const home = mkTmpRoot('cmon-cred-');
  try {
    const { writeCred } = loadMonitor(home);
    const dir = path.join(home, 'monitors', 'agent-x');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'm1.cred');
    fs.writeFileSync(path.join(dir, 'm0.cred'), 'pre', { mode: 0o644 });
    writeCred('agent-x', 'm1', 's3cret');
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.strictEqual(fs.readFileSync(file, 'utf-8'), 's3cret');
    assert.throws(() => writeCred('agent-x', 'm0', 'other'), { code: 'EEXIST' });
    assert.strictEqual(fs.readFileSync(path.join(dir, 'm0.cred'), 'utf-8'), 'pre');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the launcher writes the cred before it opens the log, so a failed cred write leaves no orphan <id>.log', () => {
  const credAt = SRC.indexOf('writeCred(agent, id, agentCred)');
  const logAt = SRC.indexOf("fs.openSync(logPath(agent, id), 'a')");
  assert.ok(credAt > 0 && logAt > 0, 'ENTER: both call sites found');
  assert.ok(credAt < logAt, 'cred write must precede the log open');
});

test('fillSshAuthSock: fills a missing SSH_AUTH_SOCK from getenv, leaves a set one and a failed/empty lookup alone', () => {
  const { fillSshAuthSock } = loadMonitor(path.join(os.tmpdir(), 'cmon-ssh-unused'));
  assert.deepStrictEqual(fillSshAuthSock({ A: '1' }, () => '/tmp/launchd-sock\n'), { A: '1', SSH_AUTH_SOCK: '/tmp/launchd-sock' });
  let asked = 0;
  assert.deepStrictEqual(fillSshAuthSock({ SSH_AUTH_SOCK: '/own' }, () => { asked += 1; return '/other'; }), { SSH_AUTH_SOCK: '/own' });
  assert.strictEqual(asked, 0, 'a present SSH_AUTH_SOCK is not looked up');
  assert.deepStrictEqual(fillSshAuthSock({ A: '1' }, () => { throw new Error('no launchctl'); }), { A: '1' });
  assert.deepStrictEqual(fillSshAuthSock({ A: '1' }, () => ''), { A: '1' });
  assert.deepStrictEqual(fillSshAuthSock({ A: '1' }, () => '  \n'), { A: '1' });
});

for (const [removed, what] of [[true, 'is removed ends with its command'], [false, 'exists keeps running']]) {
  test(`a persistent monitor on a quiet command whose seat folder ${what}`, async () => {
    const home = mkTmpRoot('clodex-mon-');
    const sock = path.join(home, 'a.sock');
    fs.mkdirSync(path.join(home, 'run', 'a'), { recursive: true });
    fs.writeFileSync(path.join(home, 'run', 'a', 'agent.json'), JSON.stringify({ socket: sock }));
    const seatDir = path.join(home, 'sessions', 'a');
    fs.mkdirSync(seatDir, { recursive: true });
    const markFile = path.join(home, 'mark');
    const monDir = path.join(home, 'monitors', 'a');
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    process.env.CMON_SEAT_POLL_MS = '50';
    let mark = 0;
    let watcher = 0;
    try {
      const r = await launchMon(home, {
        action: 'start', agent: 'a', persistent: true,
        command: `echo $$ > ${JSON.stringify(markFile)}; exec sleep 30`,
      });
      assert.strictEqual(r.code, 0, `start must succeed: ${r.err}`);
      const state = fs.readdirSync(monDir).find((f) => f.endsWith('.json'));
      watcher = JSON.parse(fs.readFileSync(path.join(monDir, state), 'utf-8')).pid;
      await until(() => fs.existsSync(markFile) && fs.readFileSync(markFile, 'utf-8').trim(), 3000, 'ENTER: the target never wrote its pid');
      mark = Number(fs.readFileSync(markFile, 'utf-8').trim());
      assert.ok(alive(mark) && alive(watcher), 'ENTER: monitor and command are running');
      if (removed) {
        fs.rmSync(seatDir, { recursive: true });
        await until(() => !alive(watcher) && !alive(mark), 5000, 'the monitor and its command did not end');
      } else {
        const later = Date.now() + 500;
        await until(() => Date.now() >= later, 1000, 'ten polls');
        assert.ok(alive(mark) && alive(watcher), 'a seat that exists keeps its monitor');
      }
    } finally {
      delete process.env.CMON_SEAT_POLL_MS;
      if (watcher) { try { process.kill(watcher, 'SIGKILL'); } catch {} }
      if (mark) { try { process.kill(-mark, 'SIGKILL'); } catch {} }
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}

test('the description says what the script does: output waits, wake:true wakes on each burst, the exit always wakes', async () => {
  assert.ok(EXEC_DEF.description.includes('Output waits for your next turn; `wake:true` wakes per burst; the command\'s exit always wakes you.'),
    EXEC_DEF.description);
  const net = require('net');
  const run = async (extra) => {
    const home = mkTmpRoot('clodex-mon-');
    const socket = path.join(home, 's');
    fs.mkdirSync(path.join(home, 'run', 'a'), { recursive: true });
    fs.writeFileSync(path.join(home, 'run', 'a', 'agent.json'), JSON.stringify({ socket }));
    const got = [];
    const server = net.createServer((conn) => {
      let data = '';
      conn.on('data', (d) => { data += d; });
      conn.on('end', () => {
        const msg = JSON.parse(data);
        got.push([msg.body.replace(/^\[[^\]]*\] /, ''), msg.delivery || 'wake']);
      });
    });
    await new Promise((resolve) => server.listen(socket, resolve));
    try {
      const r = await launchMon(home, { action: 'start', agent: 'a', command: 'echo burst', ...extra });
      assert.strictEqual(r.code, 0, r.err);
      await until(() => got.length === 3, 5000, 'three messages');
    } finally { server.close(); }
    return got.sort((x, y) => x[0].localeCompare(y[0]));
  };
  assert.deepStrictEqual(await run({}), [['burst', 'passive'], ['monitoring started', 'passive'], ['target exited (code 0)', 'wake']]);
  assert.deepStrictEqual(await run({ wake: true }), [['burst', 'wake'], ['monitoring started', 'wake'], ['target exited (code 0)', 'wake']]);
});

const monitorRig = async ({ pauseSecond = false, keepOpen = false, closeFirst = false, listen = true, closeAfterMs = 0 } = {}) => {
  const net = require('net');
  const home = mkTmpRoot('clodex-mon-');
  const socket = path.join(home, 's');
  fs.mkdirSync(path.join(home, 'run', 'a'), { recursive: true });
  fs.writeFileSync(path.join(home, 'run', 'a', 'agent.json'), JSON.stringify({ socket }));
  const got = [];
  const deliveries = [];
  const closed = [];
  const conns = [];
  let server = null;
  if (listen) {
    server = net.createServer({ allowHalfOpen: keepOpen || closeAfterMs > 0 }, (conn) => {
      conns.push(conn);
      let data = '';
      conn.on('data', (d) => { data += d; });
      conn.on('end', () => {
        const msg = JSON.parse(data);
        const body = msg.body.replace(/^\[[^\]]*\] /, '');
        got.push(body);
        deliveries.push(msg.delivery);
        if (closeFirst && conn === conns[0]) conn.end();
        if (closeAfterMs) setTimeout(() => { closed.push(body); conn.end(); }, closeAfterMs);
      });
      if (pauseSecond && conns.length === 2) {
        conn.pause();
        setTimeout(() => conn.resume(), 300);
      }
    });
    await new Promise((resolve) => server.listen(socket, resolve));
  }
  const monDir = path.join(home, 'monitors', 'a');
  let watcher = 0;
  const alive = () => { try { process.kill(watcher, 0); return true; } catch { return false; } };
  const start = async (command) => {
    const r = await launchMon(home, { action: 'start', agent: 'a', command });
    assert.strictEqual(r.code, 0, r.err);
    try {
      const state = fs.readdirSync(monDir).find((f) => f.endsWith('.json'));
      watcher = JSON.parse(fs.readFileSync(path.join(monDir, state), 'utf-8')).pid;
    } catch {}
  };
  const close = () => {
    if (watcher && alive()) { try { process.kill(watcher, 'SIGKILL'); } catch {} }
    for (const c of conns) c.destroy();
    if (server) server.close();
    fs.rmSync(home, { recursive: true, force: true });
  };
  return { got, deliveries, closed, start, close, alive, watcher: () => watcher };
};

const withEnvVars = async (vars, fn) => {
  Object.assign(process.env, vars);
  try { return await fn(); } finally { for (const k of Object.keys(vars)) delete process.env[k]; }
};

test('a command that ends at once: the output arrives before the exit, though its connection is read late', async () => {
  const rig = await monitorRig({ pauseSecond: true });
  try {
    await rig.start('echo one');
    await until(() => rig.got.length === 3, 5000, 'three frames');
    assert.deepStrictEqual(rig.got, ['monitoring started', 'one', 'target exited (code 0)']);
  } finally { rig.close(); }
});

test('three bursts of output arrive in the order printed, though the first is read late', async () => {
  const rig = await monitorRig({ pauseSecond: true });
  const burst = (from) => Array.from({ length: 20 }, (_, i) => String(from + i)).join('\n');
  try {
    await rig.start('seq 1 60');
    await until(() => rig.got.length === 5, 5000, 'five frames');
    assert.deepStrictEqual(rig.got, ['monitoring started', burst(1), burst(21), burst(41), 'target exited (code 0)']);
  } finally { rig.close(); }
});

test('a receiver that never closes: written frames count as delivered and the monitor keeps sending', async () => {
  const rig = await monitorRig({ keepOpen: true });
  try {
    await withEnvVars({ CMON_CLOSE_WAIT_MS: '50' }, () => rig.start('seq 1 160'));
    await until(() => rig.got.length === 10, 5000, 'ten frames');
    assert.strictEqual(rig.got[9], 'target exited (code 0)');
  } finally { rig.close(); }
});

test('a receiver that never closes: at the shutdown bound the queued output is dropped and the exit is still sent', async () => {
  const rig = await monitorRig({ keepOpen: true });
  try {
    await withEnvVars({ CMON_CLOSE_WAIT_MS: '60000', CMON_SHUTDOWN_WAIT_MS: '300', CMON_FINAL_WAIT_MS: '100' }, () => rig.start('echo one'));
    assert.ok(rig.watcher() > 0, 'ENTER: the watcher pid was read');
    await until(() => !rig.alive() && rig.got.length >= 2, 4000, 'the watcher did not exit with its exit frame sent');
    assert.deepStrictEqual(rig.got, ['monitoring started', 'target exited (code 0)']);
  } finally { rig.close(); }
});

test('an exit frame already in flight at the shutdown bound is not sent twice', async () => {
  const rig = await monitorRig({ keepOpen: true, closeFirst: true });
  try {
    await withEnvVars({ CMON_CLOSE_WAIT_MS: '60000', CMON_SHUTDOWN_WAIT_MS: '300', CMON_FINAL_WAIT_MS: '100' }, () => rig.start('true'));
    assert.ok(rig.watcher() > 0, 'ENTER: the watcher pid was read');
    await until(() => !rig.alive() && rig.got.length >= 2, 4000, 'the watcher did not exit');
    const settled = Date.now() + 100;
    await until(() => Date.now() >= settled, 1000, 'a late frame');
    assert.deepStrictEqual(rig.got, ['monitoring started', 'target exited (code 0)']);
  } finally { rig.close(); }
});

test('with no listener the watcher of an ended command exits', async () => {
  const rig = await monitorRig({ listen: false });
  const gate = path.join(mkTmpRoot('clodex-mon-'), 'go');
  try {
    await rig.start(`while [ ! -e ${JSON.stringify(gate)} ]; do sleep 0.02; done; echo one`);
    assert.ok(rig.watcher() > 0 && rig.alive(), 'ENTER: the watcher is running');
    fs.writeFileSync(gate, '');
    await until(() => !rig.alive(), 5000, 'the watcher did not exit');
  } finally {
    fs.writeFileSync(gate, '');
    rig.close();
  }
});

const NOISY = 'too noisy (>3 notifications/min) — monitor stopped; restart with a tighter filter';

const flood = async (env, prelude, check) => {
  const rig = await monitorRig({ closeAfterMs: 300 });
  const dir = mkTmpRoot('clodex-mon-');
  const pidFile = path.join(dir, 'pid');
  const printed = path.join(dir, 'printed');
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : '');
  let pid = 0;
  const running = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    await withEnvVars({ CMON_FIREHOSE_MAX: '3', ...env }, () => rig.start(
      `${prelude}echo $$ > ${JSON.stringify(pidFile)}; i=0; while [ $i -lt 1000 ]; do echo x; echo x >> ${JSON.stringify(printed)}; sleep 0.005; i=$((i+1)); done`));
    await until(() => read(pidFile).trim(), 3000, 'ENTER: the target never wrote its pid');
    pid = Number(read(pidFile));
    await check({ rig, running, lines: () => read(printed).split('\n').length - 1 });
    await until(() => !rig.alive(), 8000, 'the watcher did not exit');
    await until(() => !running(), 1000, 'the command outlived its watcher');
    const settled = Date.now() + 100;
    await until(() => Date.now() >= settled, 1000, 'a late frame');
    assert.strictEqual(rig.got[0], 'monitoring started');
    assert.strictEqual(rig.got.length, 5, JSON.stringify(rig.got));
    assert.strictEqual(rig.got[4], NOISY);
    assert.deepStrictEqual(rig.got.slice(1, 4).map((f) => /^x(\nx)*$/.test(f)), [true, true, true]);
    assert.deepStrictEqual(rig.deliveries.slice(1, 5), ['passive', 'passive', 'passive', undefined]);
  } finally {
    if (pid && running()) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
    rig.close();
  }
};

test('a flooding command is stopped at the crossing, ahead of the queued frames, and one notice ends the watch', async () => {
  await flood({}, '', async ({ rig, running, lines }) => {
    await until(() => lines() >= 80 || !running(), 8000, 'ENTER: the flood never reached the limit');
    await until(() => !running(), 1000, 'the flooding command was not stopped');
    assert.ok(!rig.closed.includes(NOISY), 'the command was stopped only after the notice was delivered');
    const size = lines();
    assert.ok(size > 0 && size < 1000, `ENTER: the loop was cut short, ${size} lines`);
  });
});

test('a flooding command that traps SIGTERM gets one notice and is gone after the kill grace', async () => {
  await flood({ CMON_KILL_GRACE_MS: '1500' }, 'trap "" TERM; ', async () => {});
});

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const started = [];
after(() => assert.deepStrictEqual(started.filter(pidAlive), [], 'a process these tests started is still running'));

const endedCommand = async (count, commandFor, check) => {
  const rig = await monitorRig();
  const file = path.join(mkTmpRoot('clodex-mon-'), 'pids');
  const recorded = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(Number) : []);
  try {
    await rig.start(commandFor(JSON.stringify(file)));
    await until(() => rig.got.some((f) => f.startsWith('target ')), 5000, 'the final message');
    const pids = recorded();
    assert.strictEqual(pids.length, count, `ENTER: ${count} pid(s) recorded, got ${JSON.stringify(pids)}`);
    assert.ok(pids.every((p) => Number.isInteger(p) && p > 1), JSON.stringify(pids));
    await check({ rig, pids });
  } finally {
    started.push(...recorded());
    for (const pid of recorded()) { if (pidAlive(pid)) { try { killPid(pid, 'SIGKILL'); } catch {} } }
    rig.close();
    await until(() => !recorded().some(pidAlive), 2000, 'a recorded process did not end');
  }
};

test('a background process ends with its command, after the last output and the exit code are delivered in order', async () => {
  await endedCommand(1, (f) => `sleep 60 & echo $! >> ${f}; echo first; printf last; exit 3`, async ({ rig, pids }) => {
    await until(() => !pidAlive(pids[0]), 1000, 'the background process outlived its command');
    assert.deepStrictEqual(rig.got, ['monitoring started', 'first\nlast', 'target exited (code 3)']);
    assert.deepStrictEqual(rig.deliveries, ['passive', 'passive', undefined]);
  });
});

test('a leftover that ignores SIGTERM is ended with its command', async () => {
  const stubborn = (f) => `(trap "" TERM; : > ${f}.trapped; exec sleep 60) & echo $! >> ${f}; while [ ! -e ${f}.trapped ]; do sleep 0.02; done; exit 0`;
  await endedCommand(1, stubborn, async ({ rig, pids }) => {
    await until(() => !pidAlive(pids[0]), 1000, 'the leftover that ignores SIGTERM outlived its command');
    assert.strictEqual(rig.got.at(-1), 'target exited (code 0)');
  });
});

test('what two leaders cut off by SIGALRM left in the group ends with the command', async () => {
  const cut = (f) => `/bin/sh -c 'sleep 60 & echo $! >> "$0"; kill -ALRM $$; wait' ${f}`;
  await endedCommand(2, (f) => `${cut(f)}; ${cut(f)}; exit 0`, async ({ rig, pids }) => {
    await until(() => !pids.some(pidAlive), 1000, 'a leftover outlived its command');
    assert.strictEqual(rig.got.at(-1), 'target exited (code 0)');
  });
});

test('a process started in its own session outlives the command, one in the group does not', async () => {
  const own = "perl -MPOSIX -e '$p = fork; if ($p) { waitpid($p, 0); exit } setsid(); $c = fork; if ($c) { print \"$c\\n\"; exit } exec qw(sleep 60)'";
  await endedCommand(2, (f) => `${own} >> ${f}; sleep 60 & echo $! >> ${f}; exit 0`, async ({ rig, pids }) => {
    await until(() => !pidAlive(pids[1]), 1000, 'ENTER: the group was not ended');
    await until(() => !rig.alive(), 5000, 'the watcher did not exit');
    assert.strictEqual(pidAlive(pids[0]), true, 'the process in its own session was ended with the command');
  });
});
