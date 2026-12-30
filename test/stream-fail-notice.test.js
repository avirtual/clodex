'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createSessionManager } = require('../session-manager');
const { pathFor, runDirFor } = require('../clodex-paths');
const pendingStore = require('../pending-store');
const claudeCodec = require('../stream-codec-claude');
const codexCodec = require('../stream-codec-codex');
const museCodec = require('../stream-codec-muse');
const { failClassOf } = require('../stream-fail-notice');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const T0 = Date.parse('2030-05-06T07:08:00Z');
const SID_A = '11111111-1111-4111-8111-111111111111';
const SID_B = '22222222-2222-4222-8222-222222222222';
const MADE_UP = 'zebra quartz lantern';
const CREW = { name: 'crew', lead: 'boss', roles: { hand: {} } };

const FAILED = { type: 'result', subtype: 'success', is_error: true, duration_ms: 5, num_turns: 1, api_error_status: 400, result: `API Error: 400 ${MADE_UP}`, total_cost_usd: 0 };
const CLEAN = { type: 'result', subtype: 'success', is_error: false, duration_ms: 5, num_turns: 1, result: 'done', total_cost_usd: 0 };
const INIT = (sid) => ({ type: 'system', subtype: 'init', session_id: sid, model: 'm', slash_commands: [] });
const LINE = (minutes, tail = 'Error class: invalid request, HTTP 400') => `[team crew] seat worker: 3 turns in a row failed, the first at 07:08Z (${minutes} min ago). ${tail}. No action was taken.`;

const fixture = (dir, name) => fs.readFileSync(path.join(__dirname, 'fixtures', dir, name), 'utf8');
const wireLine = (dir, name, method) => fixture(dir, name).split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.d === 'in' && l.m.method === method).m;

function boot(t, { teams = { worker: CREW, boss: CREW }, noInbox = false } = {}) {
  const root = mkTmpRoot('clx-sfn-');
  const PENDING_DIR = path.join(root, 'pending');
  const store = new Map();
  const wires = new Map();
  const logs = [];
  const inbox = [];
  const spawned = [];
  const sends = [];
  let spawning = null;
  const rec = (level) => (scope, msg) => logs.push({ level, scope, msg: String(msg) });
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    fs, path, pathFor, runDirFor, os: tmpHomeOs(),
    PENDING_DIR,
    MSG_DIR: path.join(root, 'messages'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    getPersistence: () => ({
      list: () => [...store.values()],
      get: (n) => store.get(n) || null,
      upsert: (e) => store.set(e.name, { ...(store.get(e.name) || {}), ...e }),
      remove: (n) => store.delete(n),
      rename: (from, to) => { const e = store.get(from); store.delete(from); store.set(to, { ...e, name: to }); return true; }, snapshotSeat: () => {},
      setSessionId: () => {}, setStripLevel: () => {}, setLabel: () => {}, setExited: () => {}, clearSessionId: () => {},
      setArchived: () => {}, setRosterSent: () => {}, setAutoCompact: () => {},
    }),
    getNotifications: () => ({ add: (n) => { if (noInbox) throw new Error(MADE_UP); inbox.push(n); return n; } }),
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
    getUserDataPath: () => root,
    getTemplates: () => ({ list: () => [] }),
    resolveProxyBase: () => null,
    resolveProxyAgentId: () => null,
    normalizeProxyBase: (v) => v,
    randBase36: (n) => 'x'.repeat(n),
    lastTranscriptWrite: () => null,
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { start() {} stop() {} },
    JsonlWatcher: class { start() {} stop() {} },
    pty: { spawn: () => { throw new Error('a stream seat spawns no pty'); } },
    childProcess: { execFile: (cmd, args, opts, cb) => cb(null, ''), execFileSync: () => '' },
    killPid: () => {}, setAppQuitting: () => {},
    reapBeforeResume: async () => 'dead',
    spawnStreamSeat: (opts) => {
      const seat = spawning;
      wires.set(seat, opts);
      return { pid: 7001, startedAt: 1, startTime: 1, stderrTail: '', send: (o) => { sends.push([seat, JSON.stringify(o)]); return Promise.resolve(); }, close() {}, kill() {} };
    },
    notifyOS: () => {},
    log: { info: rec('info'), warn: rec('warn'), error: rec('error'), debug: rec('debug') },
    teamOf: ({ name }) => (teams[name] ? { root, ...teams[name] } : null),
    resolveTeam: () => null,
    findProjectRoot: () => null,
    setupClaudeHook: (name) => { fs.mkdirSync(runDirFor(root, name), { recursive: true }); return path.join(root, 'settings.json'); },
    cleanupClaudeHook: () => {}, cleanupCodexHook: () => {}, cleanupSkills: () => {}, cleanupAgentPlugin: () => {},
    writeClaudeDigestFile: () => false,
    buildIpcPrompt: () => '', bakePrompt: () => '',
    teeBlindBackend: () => null,
    readEffectiveClaudeEnv: () => ({}),
    mergeSessionEnv: () => ({ ...process.env }),
    strictMcpReason: () => null,
    scrubInheritedClaudeMarkers: (e) => e,
    resolveSystemPromptFile: () => null,
    withoutPrivilegedIntentsFor: (x) => x,
    mergeClaudeSystemPrompt: require('../argv-merge').mergeClaudeSystemPrompt,
    readAppendBodies: () => [], pluginGrammarLines: () => [],
    getAgentLibrary: () => ({ list: () => [] }),
    getPromptLibrary: () => ({ raw: () => null }),
    writeAgentPlugin: () => null, effectiveInjectedAgents: () => [], effectiveInjectedSkills: () => [],
    unresolvedSubagentRefs: () => [], deliverSkills: () => null, skillDeliveryProviders: () => [],
    unionEnabled: require('../scope-util').unionEnabled,
    intentEnabled: require('../intent-catalog').intentEnabled,
    parkDelivery: pendingStore.parkDelivery,
    drainPending: pendingStore.drainPending,
    countPending: pendingStore.countPending,
    peekPending: pendingStore.peekPending,
    hasActivePending: pendingStore.hasActivePending,
    claimParkedByKey: pendingStore.claimParkedByKey,
    parkIdInUse: pendingStore.parkIdInUse,
    shouldHoldDm: require('../proxy-util').shouldHoldDm,
    InjectQueue: require('../inject-queue').InjectQueue,
    whichBin: () => null,
    MSG_SPILL_THRESHOLD: 3000,
    scheduleTrayRefresh: () => {}, refreshAppMenu: () => {}, refreshTrayMenu: () => {},
    INJECT_HOLD_TIMEOUT: 60_000,
    DEFAULT_WORKSPACE_ID: 'default',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  m._broadcast = () => {};
  m._injectRoster = () => {};
  m._notifyComposition = () => {};
  const quiet = (s) => {
    try { if (s.watcher) s.watcher.stop(); } catch {}
    try { if (s.ctxWatcher) s.ctxWatcher.close(); } catch {}
    for (const k of ['_bootDrainTimer', '_injectHoldTimer', '_bootSettleTimer', '_parkCapTimer', '_replayFallbackTimer',
      '_parkedDrainFallbackTimer', '_streamInitTimer', '_streamHoldTimer', '_resultHold', '_costFoldTimer', '_sigkillTimer']) clearTimeout(s[k]);
  };
  t.after(() => { for (const s of spawned) quiet(s); mock.timers.reset(); });

  const spawn = async (name, { sid = SID_A, resume = false } = {}) => {
    spawning = name;
    const args = [name, 'claude', root, [], resume ? sid : null, 'ws'];
    args[24] = 'stream';
    await m.create(...args);
    const s = m.sessions.get(name);
    spawned.push(s);
    wires.get(name).onLine(INIT(sid));
    return s;
  };
  const rename = async (from, to) => {
    spawning = to;
    const r = await m.rename(from, to);
    assert.strictEqual(r.ok, true, 'ENTER: the seat was renamed');
    spawned.push(m.sessions.get(to));
    wires.get(to).onLine(INIT(SID_A));
  };
  const exit = async (name) => {
    await m.kill(name, { respawn: true });
    wires.get(name).onClose(0, 'SIGTERM');
    assert.strictEqual(m.sessions.has(name), false, 'ENTER: the old process is gone');
  };
  const turn = (name, line, minute = null) => {
    if (minute !== null) mock.timers.setTime(T0 + minute * 60000);
    m.sessions.get(name).streamBusy = true;
    wires.get(name).onLine(line);
  };
  const toLead = () => {
    const boss = m.sessions.get('boss');
    let files = [];
    try { files = fs.readdirSync(path.join(PENDING_DIR, 'boss')); } catch {}
    return [
      ...sends.filter(([seat]) => seat === 'boss').map(([, line]) => JSON.parse(line)).filter((o) => o.type === 'user')
        .map(({ message: { content } }) => (typeof content === 'string' ? content : content.map((c) => c.text).join(''))),
      ...((boss && boss.outbox) || []).map((q) => q.text),
      ...files.sort().map((f) => JSON.parse(fs.readFileSync(path.join(PENDING_DIR, 'boss', f), 'utf8')).text),
    ];
  };
  const clock = () => mock.timers.enable({ apis: ['Date'], now: T0 });
  const noticeLogs = () => logs.filter((l) => /failed turns notice/.test(l.msg)).map((l) => [l.level, l.scope, l.msg]);
  return { m, root, logs, inbox, wires, sends, spawn, rename, exit, turn, toLead, clock, noticeLogs };
}

async function crew(t, opts) {
  const app = boot(t, opts);
  await app.spawn('boss', { sid: SID_B });
  await app.spawn('worker');
  app.clock();
  return app;
}

const teamLine = (body) => `[agent:from team] ${body}`;

test('the third failed turn in a row sends the lead one notice; the first two, the fourth and the fifth send none', async (t) => {
  const app = await crew(t);
  app.turn('worker', FAILED, 0);
  app.turn('worker', FAILED, 4);
  assert.strictEqual(app.m._streamFails.get('worker').count, 2, 'ENTER: two failed turns were counted');
  assert.deepStrictEqual(app.toLead(), []);
  app.turn('worker', FAILED, 16);
  assert.deepStrictEqual(app.toLead(), [teamLine(LINE(16))]);
  app.turn('worker', FAILED, 20);
  app.turn('worker', FAILED, 21);
  assert.strictEqual(app.m._streamFails.get('worker').count, 5, 'ENTER: the later turns were counted too');
  assert.deepStrictEqual(app.toLead(), [teamLine(LINE(16))]);
  assert.deepStrictEqual(app.inbox, []);
  assert.deepStrictEqual(app.noticeLogs(), [['info', 'session', 'stream worker: failed turns notice sent to lead (team crew, class invalid request, count 3)']]);
});

test('a respawn that resumes the same conversation continues the count', async (t) => {
  const app = await crew(t);
  app.turn('worker', FAILED, 0);
  app.turn('worker', FAILED, 1);
  await app.exit('worker');
  const s = await app.spawn('worker', { resume: true });
  assert.strictEqual(s.sessionId, SID_A, 'ENTER: the new process runs the same conversation');
  assert.deepStrictEqual(app.toLead(), []);
  app.turn('worker', FAILED, 2);
  assert.deepStrictEqual(app.toLead(), [teamLine(LINE(2))]);
});

test('a new conversation id starts the count at zero, in a fresh process and in the same one', async (t) => {
  const app = await crew(t);
  app.turn('worker', FAILED, 0);
  app.turn('worker', FAILED, 1);
  await app.exit('worker');
  await app.spawn('worker', { sid: SID_B });
  app.turn('worker', FAILED, 2);
  assert.deepStrictEqual(app.m._streamFails.get('worker'), { conversation: SID_B, count: 1, firstAt: T0 + 120000 });
  app.turn('worker', FAILED, 3);
  app.wires.get('worker').onLine(INIT(SID_A));
  app.turn('worker', FAILED, 4);
  assert.deepStrictEqual(app.m._streamFails.get('worker'), { conversation: SID_A, count: 1, firstAt: T0 + 240000 });
  assert.deepStrictEqual(app.toLead(), []);
});

test('a clean turn ends the streak, and the next three failures send a second notice', async (t) => {
  const app = await crew(t);
  for (const [line, minute] of [[FAILED, 0], [FAILED, 0], [FAILED, 0], [CLEAN, 1], [FAILED, 5], [FAILED, 5]]) app.turn('worker', line, minute);
  assert.strictEqual(app.toLead().length, 1);
  app.turn('worker', FAILED);
  assert.deepStrictEqual(app.toLead(), [teamLine(LINE(0)), teamLine(LINE(0).replace('07:08Z', '07:13Z'))]);
});

test('a retry inside the CLI is not a turn', async (t) => {
  const app = await crew(t);
  const { events } = JSON.parse(fixture('stream-claude-plan', 'e10-faults.json'))['401'];
  assert.strictEqual(events[0].subtype, 'api_retry', 'ENTER: the fixture holds a retry record');
  for (let i = 0; i < 4; i++) app.turn('worker', events[0]);
  assert.strictEqual(app.m._streamFails.has('worker'), false);
  app.turn('worker', FAILED);
  assert.strictEqual(app.m._streamFails.get('worker').count, 1);
});

const THREAD_ACK = JSON.parse(fixture('stream-codex', 'thread-start.jsonl').split('\n').filter(Boolean).find((l) => JSON.parse(l).d === 'in')).m;
const codexSeat = () => {
  const c = codexCodec.create();
  const open = c.open();
  c.decode({ ...THREAD_ACK, id: open[2].id });
  return c;
};
const museSeat = () => {
  const c = museCodec.create();
  c.decode({ id: c.open()[2].id, result: { session: { sessionId: 's-1' } } });
  return c;
};
const CLAUDE_ABORTED = { ...JSON.parse(fixture('stream-claude-plan', 'e4-stop.json')).text.result, type: 'result', num_turns: 1, errors: ['[Request interrupted by user]'] };

for (const [label, line, { codec = null, before = () => {} }] of [
  ['claude: error_during_execution with no api_error', CLAUDE_ABORTED, {}],
  ['codex: turn status interrupted', wireLine('stream-codex', 'turn-interrupted.jsonl', 'turn/completed'), { codec: codexSeat }],
  ['muse: terminal cancelled', wireLine('stream-muse', 'interrupt.jsonl', 'turn/completed'), { codec: museSeat }],
  ['clodent: a result with no error after a stop', { ...CLEAN, stop_reason: null, result: 'partial' }, { before: (app) => assert.deepStrictEqual(app.m.seatInterrupt('worker'), { ok: true }) }],
  ['a failed result after a stop', FAILED, { before: (app) => assert.deepStrictEqual(app.m.seatControl('worker', 'stop'), { ok: true }) }],
]) {
  test(`an interrupted turn between failures neither counts nor resets — ${label}`, async (t) => {
    const app = await crew(t);
    app.turn('worker', FAILED, 0);
    app.turn('worker', FAILED, 1);
    const s = app.m.sessions.get('worker');
    const own = s.streamCodec;
    if (codec) s.streamCodec = codec();
    before(app);
    const kinds = [];
    const { decode } = s.streamCodec;
    s.streamCodec = { ...s.streamCodec, decode: (o) => { const r = decode(o); kinds.push(r.kind); return r; } };
    app.turn('worker', line, 2);
    assert.deepStrictEqual(kinds, ['result'], 'ENTER: the interrupted turn ended in a result');
    s.streamCodec = own;
    assert.strictEqual(app.m._streamFails.get('worker').count, 2);
    assert.deepStrictEqual(app.toLead(), []);
    app.turn('worker', FAILED, 3);
    assert.deepStrictEqual(app.toLead(), [teamLine(LINE(3))]);
  });
}

for (const [label, stop] of [
  ['a restart', (m) => m.kill('worker', { respawn: true })],
  ['an app quit', (m) => m.killAll()],
]) {
  test(`a failed result that arrives while ${label} stops the seat is not counted, and the count is kept`, async (t) => {
    const app = await crew(t);
    app.turn('worker', FAILED);
    app.turn('worker', FAILED);
    await stop(app.m);
    app.turn('worker', FAILED);
    assert.strictEqual(app.m._streamFails.get('worker').count, 2);
    assert.deepStrictEqual(app.toLead(), []);
  });
}

for (const [label, stop] of [
  ['a delete', (m) => m.kill('worker')],
  ['an archive, which is how a seat is retired', (m) => m.archive('worker')],
  ['a delete of a seat that is not running', async (m) => { m.sessions.delete('worker'); m._dropPendingDir('worker'); }],
]) {
  test(`${label} drops the count, and a late failed result does not bring it back`, async (t) => {
    const app = await crew(t);
    app.turn('worker', FAILED);
    assert.strictEqual(app.m._streamFails.has('worker'), true, 'ENTER: the seat has a count');
    await stop(app.m);
    if (app.m.sessions.has('worker')) app.turn('worker', FAILED);
    assert.strictEqual(app.m._streamFails.has('worker'), false);
  });
}

test('a stop pressed on an idle seat does not exclude the next turn', async (t) => {
  const app = await crew(t);
  app.turn('worker', FAILED);
  assert.deepStrictEqual(app.m.seatInterrupt('worker'), { ok: true });
  app.m._streamEnqueue(app.m.sessions.get('worker'), { text: 'go', images: [], origin: 'system' });
  assert.strictEqual(app.m.sessions.get('worker').streamBusy, true, 'ENTER: a new turn started');
  app.turn('worker', FAILED);
  assert.strictEqual(app.m._streamFails.get('worker').count, 2);
});

const noteFor = (body) => ({ from: 'Clodex (app)', author: 'host', kind: 'stream-fail', ask: false, workspaceId: 'ws', body });

test('the lead is the failing seat: one inbox note and no message', async (t) => {
  const app = await crew(t);
  for (let i = 0; i < 4; i++) app.turn('boss', FAILED);
  assert.deepStrictEqual(app.inbox, [noteFor(LINE(0).replace('seat worker', 'seat boss'))]);
  assert.deepStrictEqual(app.toLead(), []);
  assert.deepStrictEqual(app.noticeLogs(), [['info', 'session', 'stream boss: failed turns notice sent to inbox (team crew, class invalid request, count 3)']]);
});

for (const [label, arrange] of [
  ['has no session', (app) => { app.m.sessions.delete('boss'); }],
  ['is dead', (app) => { app.m.sessions.get('boss')._dead = true; }],
  ['is stopping', (app) => { app.m.sessions.get('boss')._streamStopping = true; }],
  ['is a seat of another team', (app, teams) => { teams.boss = { ...CREW, name: 'other' }; }],
]) {
  test(`the lead ${label}: one inbox note and no message`, async (t) => {
    const teams = { worker: CREW, boss: CREW };
    const app = await crew(t, { teams });
    arrange(app, teams);
    for (let i = 0; i < 4; i++) app.turn('worker', FAILED);
    assert.deepStrictEqual(app.inbox, [noteFor(LINE(0))]);
    assert.deepStrictEqual(app.toLead(), []);
  });
}

test('a seat on no team: neither a message nor a note', async (t) => {
  const app = await crew(t, { teams: { boss: CREW } });
  for (let i = 0; i < 4; i++) app.turn('worker', FAILED);
  assert.strictEqual(app.m._streamFails.get('worker').count, 4, 'ENTER: the failures were counted');
  assert.deepStrictEqual([app.toLead(), app.inbox, app.noticeLogs()], [[], [], []]);
});

for (const [status, word] of [
  [401, 'auth'], [403, 'auth'], [429, 'limit'],
  [400, 'invalid request'], [413, 'invalid request'], [422, 'invalid request'],
  [500, 'overloaded'], [502, 'overloaded'], [529, 'overloaded'], [599, 'overloaded'],
  [404, 'other'], [408, 'other'], [600, 'other'], [null, 'other'],
]) {
  test(`error class: ${status} is ${word}`, () => assert.strictEqual(failClassOf(status), word));
}

const faults = JSON.parse(fixture('stream-claude-plan', 'e10-faults.json'));
const lost = Object.values(JSON.parse(fixture('stream-claude-plan', 'e12-connection-lost.json'))).map((r) => r.result);
const refused = lost.find((r) => r.api_error_status === null);
const gateway = lost.find((r) => r.api_error_status === 502);
const codexFail = (message) => {
  const line = wireLine('stream-codex', 'turn-failed.jsonl', 'turn/completed');
  return message === undefined ? line : { ...line, params: { ...line.params, turn: { ...line.params.turn, error: { message } } } };
};
const museFail = { ...wireLine('stream-muse', 'turn.jsonl', 'turn/completed') };
museFail.params = { ...museFail.params, terminal: 'failed', error: { message: `${MADE_UP} 503` } };

for (const [label, decode, line, status, tail] of [
  ['claude api_error_status 401 (captured)', claudeCodec.decode, faults['401'].result, 401, 'Error class: auth, HTTP 401'],
  ['claude api_error_status 529 (captured)', claudeCodec.decode, faults['529'].result, 529, 'Error class: overloaded, HTTP 529'],
  ['claude api_error_status 502 behind a gateway (captured)', claudeCodec.decode, gateway, 502, 'Error class: overloaded, HTTP 502'],
  ['claude api_error_status with a text that states none', claudeCodec.decode, { type: 'result', subtype: 'success', is_error: true, num_turns: 1, api_error_status: 422, result: MADE_UP }, 422, 'Error class: invalid request, HTTP 422'],
  ['clodent api_error.status', claudeCodec.decode, { type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, result: MADE_UP, api_error: { status: 413, message: MADE_UP } }, 413, 'Error class: invalid request, HTTP 413'],
  ['claude text "API Error: <status>" alone', claudeCodec.decode, { type: 'result', subtype: 'success', is_error: true, num_turns: 1, result: `Failed to authenticate. API Error: 403 ${MADE_UP}` }, 403, 'Error class: auth, HTTP 403'],
  ['claude text with no status (captured)', claudeCodec.decode, refused, undefined, 'Error class: other'],
  ['claude text with a number in another form', claudeCodec.decode, { type: 'result', subtype: 'success', is_error: true, num_turns: 1, result: `${MADE_UP} 429` }, undefined, 'Error class: other'],
  ['codex status in the error message JSON (captured)', codexSeat().decode, codexFail(), 400, 'Error class: invalid request, HTTP 400'],
  ['codex plain error message', codexSeat().decode, codexFail(`${MADE_UP} 503`), undefined, 'Error class: other'],
  ['muse error message', museSeat().decode, museFail, undefined, 'Error class: other'],
]) {
  test(`status form: ${label}`, async (t) => {
    const app = await crew(t);
    assert.strictEqual(decode(line).errorStatus, status);
    app.m.sessions.get('worker').streamCodec = { decode };
    for (let i = 0; i < 3; i++) app.turn('worker', line);
    assert.deepStrictEqual(app.toLead(), [teamLine(LINE(0, tail))]);
  });
}

test('no word of the failure text reaches the message, the note or a notice log line', async (t) => {
  const app = await crew(t);
  for (let i = 0; i < 3; i++) { app.turn('worker', FAILED); app.turn('boss', FAILED); }
  assert.ok(app.m.sessions.get('worker').turnFailed.text.includes(MADE_UP), 'ENTER: the failure text carried the words');
  const out = [...leadSends(app), ...app.inbox.map((n) => n.body), ...app.noticeLogs().map((l) => l[2])];
  assert.strictEqual(out.length, 4, 'ENTER: a message, a note and two log lines');
  for (const word of MADE_UP.split(' ')) for (const text of out) assert.strictEqual(text.includes(word), false);
});

for (const [label, seat, arrange] of [
  ['to the lead', 'worker', (app) => { app.m._gatedDeliver = () => { app.tries += 1; throw new Error(MADE_UP); }; }],
  ['to the inbox', 'boss', () => {}],
]) {
  test(`a delivery ${label} that throws is one log line, is not retried, and the turn still ends`, async (t) => {
    const app = await crew(t, { noInbox: true });
    app.tries = 0;
    arrange(app);
    for (let i = 0; i < 3; i++) app.turn(seat, FAILED);
    const want = [['warn', 'session', `stream ${seat}: failed turns notice not delivered (Error)`]];
    assert.deepStrictEqual(app.noticeLogs(), want);
    const s = app.m.sessions.get(seat);
    assert.strictEqual(s.streamBusy, false, 'the turn with the failed notice ended');
    app.turn(seat, FAILED);
    assert.deepStrictEqual(app.noticeLogs(), want);
    assert.strictEqual(app.tries, seat === 'worker' ? 1 : 0);
    app.turn(seat, CLEAN);
    assert.strictEqual(s.turnFailed, null);
    assert.strictEqual(app.m._streamFails.has(seat), false);
  });
}

test('_streamFailLead: only a live, settled lead other than the seat itself takes the notice', async (t) => {
  const app = await crew(t);
  const [worker, boss] = ['worker', 'boss'].map((n) => app.m.sessions.get(n));
  assert.strictEqual(app.m._streamFailLead(CREW, worker), boss, 'ENTER: the live lead is found');
  assert.strictEqual(app.m._streamFailLead(CREW, boss), null);
  assert.strictEqual(app.m._streamFailLead({ ...CREW, lead: null }, worker), null);
  for (const flag of ['clone', '_bootSettling', '_userKilled', '_archived', '_shuttingDown']) {
    boss[flag] = true;
    assert.strictEqual(app.m._streamFailLead(CREW, worker), null, flag);
    boss[flag] = false;
  }
  assert.strictEqual(app.m._streamFailLead(CREW, worker), boss);
});

test('_noteStreamFail: a scratch clone is not counted', async (t) => {
  const app = await crew(t);
  app.m.sessions.get('worker').clone = 'boss';
  for (let i = 0; i < 3; i++) app.turn('worker', FAILED);
  assert.ok(app.m.sessions.get('worker').turnFailed, 'ENTER: the turns failed');
  assert.strictEqual(app.m._streamFails.has('worker'), false);
  assert.deepStrictEqual([app.toLead(), app.inbox], [[], []]);
});

const leadSends = (app) => app.sends.filter(([seat, line]) => seat === 'boss' && line.includes('turns in a row failed')).map(([, line]) => line);

test('an idle lead gets a turn started by the notice, once per streak', async (t) => {
  const app = await crew(t);
  const boss = app.m.sessions.get('boss');
  Object.assign(boss, { activityTs: T0, streamBusy: false });
  for (let i = 0; i < 2; i++) app.turn('worker', FAILED);
  assert.deepStrictEqual([boss.streamBusy, leadSends(app)], [false, []]);
  for (let i = 0; i < 3; i++) app.turn('worker', FAILED);
  assert.strictEqual(boss.streamBusy, true);
  assert.strictEqual(leadSends(app).length, 1);
  assert.ok(leadSends(app)[0].includes(teamLine(LINE(0))));
  assert.deepStrictEqual([boss.outbox.length, app.toLead()], [0, [teamLine(LINE(0))]]);
});

test('a lead in a turn gets the notice queued once', async (t) => {
  const app = await crew(t);
  const boss = app.m.sessions.get('boss');
  Object.assign(boss, { activityTs: T0, streamBusy: true, activityState: 'thinking' });
  for (let i = 0; i < 5; i++) app.turn('worker', FAILED);
  assert.deepStrictEqual(boss.outbox.map((q) => q.text), [teamLine(LINE(0))]);
  assert.deepStrictEqual([leadSends(app), app.toLead()], [[], [teamLine(LINE(0))]]);
});

test('a lead idle past the hold threshold gets a turn started by the notice too, and no held mail', async (t) => {
  const app = await crew(t);
  const boss = app.m.sessions.get('boss');
  Object.assign(boss, { activityTs: T0 - 24 * 3600 * 1000, streamBusy: false });
  assert.ok(app.m._gatedDeliver('boss', 'team', 'a plain message', false).parked, 'ENTER: a message that is not urgent is held');
  for (let i = 0; i < 5; i++) app.turn('worker', FAILED);
  assert.strictEqual(boss.streamBusy, true);
  assert.strictEqual(leadSends(app).length, 1);
  assert.ok(leadSends(app)[0].includes(teamLine(LINE(0))));
  assert.strictEqual(app.toLead().filter((l) => l.includes('turns in a row failed')).length, 1);
});

for (const [label, answer] of [
  ['is held on a permission dialog and cannot park mail', { held: 'blocked', noUrgent: true }],
  ['refuses the delivery', { error: 'refused' }],
]) {
  test(`a lead that ${label}: one inbox note, one log line and no message`, async (t) => {
    const app = await crew(t);
    const boss = app.m.sessions.get('boss');
    if (answer.held) Object.assign(boss, { agentType: 'codex', needsAttention: { kind: 'permission' } });
    else app.m._gatedDeliver = () => answer;
    const calls = [];
    const deliver = app.m._gatedDeliver;
    app.m._gatedDeliver = function (...args) { const r = deliver.apply(this, args); calls.push(Object.keys(r)[0]); return r; };
    for (let i = 0; i < 5; i++) app.turn('worker', FAILED);
    assert.deepStrictEqual(calls, [Object.keys(answer)[0]], 'ENTER: the delivery said that it did not happen');
    assert.deepStrictEqual(app.inbox, [noteFor(LINE(0))]);
    assert.deepStrictEqual(app.toLead(), []);
    assert.deepStrictEqual(app.noticeLogs(), [['info', 'session', 'stream worker: failed turns notice sent to inbox (team crew, class invalid request, count 3)']]);
  });
}

test('a claude lead on a permission dialog keeps the notice as mail for its next turn, and the inbox gets none', async (t) => {
  const app = await crew(t);
  app.m.sessions.get('boss').needsAttention = { kind: 'permission' };
  for (let i = 0; i < 5; i++) app.turn('worker', FAILED);
  assert.deepStrictEqual([leadSends(app), app.toLead(), app.inbox], [[], [teamLine(LINE(0))], []]);
});

test('a seat created again under the name of a deleted one starts at zero and is reported again', async (t) => {
  const app = await crew(t);
  for (let i = 0; i < 3; i++) app.turn('worker', FAILED, 0);
  assert.strictEqual(app.toLead().length, 1, 'ENTER: the lead was told once');
  await app.m.kill('worker');
  app.wires.get('worker').onClose(0, 'SIGTERM');
  assert.strictEqual(app.m.sessions.has('worker'), false, 'ENTER: the seat is gone');
  await app.spawn('worker');
  app.turn('worker', FAILED, 5);
  assert.deepStrictEqual(app.m._streamFails.get('worker'), { conversation: SID_A, count: 1, firstAt: T0 + 300000 });
  app.turn('worker', FAILED, 5);
  app.turn('worker', FAILED, 5);
  assert.deepStrictEqual(app.toLead(), [teamLine(LINE(0)), teamLine(LINE(0).replace('07:08Z', '07:13Z'))]);
});

test('a rename drops the count of the old name, so a rename back does not continue it', async (t) => {
  const app = await crew(t);
  for (let i = 0; i < 2; i++) app.turn('worker', FAILED);
  await app.exit('worker');
  await app.rename('worker', 'helper');
  app.turn('helper', CLEAN);
  await app.exit('helper');
  await app.rename('helper', 'worker');
  assert.strictEqual(app.m.sessions.get('worker').sessionId, SID_A, 'ENTER: the same conversation');
  app.turn('worker', FAILED);
  assert.strictEqual(app.m._streamFails.get('worker').count, 1);
});
