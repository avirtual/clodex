'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { pathFor } = require('../clodex-paths');
const { createService: createOpAssistantService } = require('../operator-assistant-service');
const { createTeamManifest } = require('../team-manifest');
const { createEngine, createOpAssistant, OP_ASSISTANT_CHANGED } = require('./lib/engine-isolation');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createWebHost } = require('../web-host');

const ROOT = path.join(__dirname, '..');
const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const KEY = 'sk-ant-api03-FAKE-wiring-key-1a2b3c';
const TOOLS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'host', 'activity', 'cost', 'releases', 'brief', 'notes', 'request_status', 'message_lead', 'holds', 'answer_permission', 'consult', 'hand_over', 'propose_assignment'].map((n) => `mcp__clodex__${n}`);
const RECORD = (scope) => `id: ${scope}-20261201-aaaa\nscope: ${scope}\nnode: murmur\nwriter: ${scope}-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n`;
const TICKET = { id: 't7', state: 'open', spec: 'Fix the board\n\nbody', events: [{ kind: 'add' }] };
const CHANNELS = [
  'opAssistant:state', 'opAssistant:log', 'opAssistant:send', 'opAssistant:abort', 'opAssistant:setConfig', 'opAssistant:activity',
  'opAssistant:compare', 'opAssistant:clearUnknown', 'opAssistant:digest', 'opAssistant:resolveHeld', 'opAssistant:setAway', 'opAssistant:setCurrent',
  'opAssistant:members', 'opAssistant:membersApply', 'opAssistant:membersDismiss', 'opAssistant:nodeConnect', 'opAssistant:nodeDisconnect',
];
const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function register(deps) {
  const handlers = new Map();
  registerIpcHandlers({ handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn), log: silentLog, workspaceOfSender: () => 'ws-1', ...deps });
  return handlers;
}

const opChannels = (handlers) => [...handlers.keys()].filter((c) => c.startsWith('opAssistant:'));

function world({ config = { v: 1, enabled: false }, calls = [], replies } = {}) {
  const registryDir = mkTmpRoot('w-');
  const home = path.join(registryDir, 'assistant');
  const accountDir = path.join(registryDir, 'accounts', 'api');
  for (const s of ['clodex', 'loose']) {
    fs.mkdirSync(path.join(registryDir, 'memory', s, 'records'), { recursive: true });
    fs.writeFileSync(path.join(registryDir, 'memory', s, 'records', `${s}-20261201-aaaa.md`), RECORD(s));
  }
  fs.mkdirSync(accountDir, { recursive: true });
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  fs.mkdirSync(path.dirname(pathFor(registryDir, 'clodex-hand', 'transcript')), { recursive: true });
  fs.writeFileSync(pathFor(registryDir, 'clodex-hand', 'transcript'), '');
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify({ tools: TOOLS, calls, ...(replies ? { replies } : {}) }));
  const pushes = [];
  const delivered = [];
  const manager = {
    sessions: new Map(),
    list: () => [{ name: 'clodex-hand' }],
    deliverAsOperator: (seat, text) => { delivered.push({ seat, text }); return { ok: true, status: 'delivered' }; },
    _broadcast: (ch, payload) => pushes.push({ ch, payload }),
  };
  const deps = (over = {}) => ({
    registryDir, manager,
    ticketsStore: { read: () => [TICKET], withArchive: (_root, rows) => rows },
    loadManifest: (t) => { if (t !== 'clodex') throw new Error(`no team ${t}`); return { name: 'clodex', root: '/p/clodex', lead: 'clodex-lead', roles: {}, roster: [] }; },
    teamOfSeat: (s) => (s === 'clodex-hand' ? { name: 'clodex', lead: 'clodex-lead', roster: [] } : null),
    notifications: { list: () => [] },
    tailMessages: () => ({ ok: true, messages: [{ seq: 4, role: 'assistant', text: 'hand output line' }] }),
    log: silentLog,
    env: { PATH: process.env.PATH },
    which: () => null,
    ...over,
  });
  return { registryDir, home, deps, pushes, delivered, manager };
}

test('the plugin host factory gets exactly its 23 deps, none of them the Assistant', () => {
  const engine = src('engine.js');
  const start = engine.indexOf('pluginHost = createPluginHostEngine({');
  assert.ok(start > 0, 'ENTER: the plugin host call was found');
  const block = engine.slice(start, engine.indexOf('\n      });', start));
  const keys = block.split('\n').map((l) => /^ {8}([\w$]+(?:, [\w$]+)*)\s*[:,]/.exec(l)).filter(Boolean).flatMap((m) => m[1].split(', '));
  assert.deepStrictEqual(keys, [
    'manager', 'getUiSettings', 'log', 'userDataPath', 'fs', 'path', 'gitWorktree', 'libraryKinds', 'libraryPinKinds', 'libraryFireKinds',
    'libraryAddKinds', 'libraryEditKinds', 'telemetrySnapshot', 'getLoader', 'getPluginUpdates', 'refreshPluginUpdates', 'onPluginUpdated',
    'getPersistence', 'onPluginStateChanged', 'getNotifications', 'notifyOS', 'broadcast', 'electronChild',
  ]);
  assert.doesNotMatch(block, /[oO]pAssistant/);
  assert.doesNotMatch(engine, /manager\.[\w$]+\s*=\s*opAssistant|manager\[[^\]]+\]\s*=\s*opAssistant/);
});

test('the engine builds the service off by default, creates nothing on disk, keeps it off the manager, and shutdown disposes it', async () => {
  const tmp = mkTmpRoot('awire-eng-');
  const registryDir = path.join(tmp, 'clodex-home');
  const eng = createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir }, log: silentLog });
  const svc = eng.getOpAssistant();
  assert.strictEqual(eng.enableOpAssistant, true);
  assert.strictEqual(typeof svc.send, 'function');
  assert.strictEqual(svc.state().enabled, false);
  assert.strictEqual(fs.existsSync(path.join(registryDir, 'assistant')), false);
  assert.ok(!Object.values(eng.manager).includes(svc));
  eng.shutdown();
  assert.deepStrictEqual(await svc.send({ text: 'hi' }), { ok: false, code: 'disposed', detail: 'the assistant service is disposed' });
  const shutdown = src('engine.js').slice(src('engine.js').indexOf('function shutdown() {'));
  assert.ok(shutdown.slice(0, shutdown.indexOf('\n  }\n')).includes('if (opAssistant) { try { opAssistant.dispose(); } catch {} }'));
});

test('enableOpAssistant false builds no service', () => {
  const tmp = mkTmpRoot('awire-off-');
  const eng = createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'h'), enableOpAssistant: false }, log: silentLog });
  assert.strictEqual(eng.enableOpAssistant, false);
  assert.strictEqual(eng.getOpAssistant(), null);
});

test('no opAssistant channel is registered with the flag off; with it on, exactly the seventeen', async () => {
  assert.deepStrictEqual(opChannels(register({ enableOpAssistant: false, getOpAssistant: () => ({}) })), []);
  const on = register({ enableOpAssistant: true, getOpAssistant: () => null });
  assert.deepStrictEqual(opChannels(on), CHANNELS);
  assert.deepStrictEqual(await on.get('opAssistant:state')(null), { ok: false, code: 'unavailable', detail: 'the Assistant is not available on this host' });
});

test('the web host and the headless host never register the Assistant channels', () => {
  let seen = null;
  const host = createWebHost({
    engine: { stores: {}, enableOpAssistant: true, getOpAssistant: () => ({}) },
    log: silentLog, port: 0, host: '127.0.0.1', userDataPath: os.tmpdir(),
    registerHandlers: (deps) => { seen = deps; },
  });
  try {
    assert.ok(seen, 'ENTER: registerHandlers ran');
    assert.strictEqual(seen.enableOpAssistant, false);
    const handlers = new Map();
    const stub = () => () => {};
    registerIpcHandlers(new Proxy({ handle: (ch) => handlers.set(ch, 1), on: (ch) => handlers.set(ch, 1) }, {
      get: (t, k) => (k in t ? t[k] : k in seen ? seen[k] : stub()),
    }));
    assert.ok(handlers.has('accounts:list'), 'ENTER: the web deps registered their handlers');
    assert.deepStrictEqual(opChannels(handlers), []);
  } finally {
    host.close();
  }
  assert.match(src('headless-main.js'), /\n {4}enableOpAssistant: false,\n/);
  assert.doesNotMatch(src('web-host.js'), /opAssistant|getOpAssistant/);
});

test('the service is reachable only through the engine getter, the desktop IPC handlers and the remote wiring', () => {
  const files = execFileSync('git', ['ls-files', '*.js'], { timeout: 30000, killSignal: 'SIGKILL', cwd: ROOT, encoding: 'utf-8' }).split('\n').filter((f) => f && !f.startsWith('test/'));
  assert.ok(files.includes('remote.js'), 'ENTER: the tracked list is the repo');
  const having = (needle) => files.filter((f) => src(f).includes(needle));
  assert.deepStrictEqual(having('getOpAssistant'), ['engine.js', 'ipc-handlers.js', 'remote-wiring.js']);
  assert.deepStrictEqual(having('createOpAssistant('), ['engine.js']);
  assert.deepStrictEqual(having("'opAssistant:"), ['api-contract.js', 'engine.js', 'ipc-handlers.js', 'scripts/renderer-smoke.js']);
});

test('a full send over IPC, enabled from the console: dry by default, scopes map to teams, and the key is in no return value and no push', async () => {
  const w = world({ calls: [[{ tool: 'board', args: {} }, { tool: 'seat_output', args: { seat: 'clodex-hand' } }, { tool: 'message_lead', args: { team: 'clodex', text: 'ping' } }, { tool: 'message_lead', args: { team: 'clodex', text: `ping ${KEY}` } }]], replies: [`The key is ${KEY}.\n\nclaims: 1 answered`] });
  let ports = null;
  const createService = (o) => { ports = o.ports; return createOpAssistantService(o); };
  const svc = createOpAssistant(w.deps({ fs, createService, which: (b) => (b === 'clodent' ? FAKE : null) }));
  assert.strictEqual(ports.local.seatTeam('clodex-hand'), 'clodex');
  assert.deepStrictEqual((await ports.local.seats({ team: 'clodex' })).map((r) => r.name), ['clodex-hand']);
  const h = register({ enableOpAssistant: true, getOpAssistant: () => svc });
  const returned = [];
  try {
    returned.push(await h.get('opAssistant:state')(null));
    assert.strictEqual(returned[0].enabled, false);
    assert.strictEqual(fs.existsSync(path.join(w.home, 'service.lock')), false);
    returned.push(await h.get('opAssistant:setConfig')(null, { enabled: true }));
    assert.deepStrictEqual(returned[1], { ok: true, problems: [] });
    const st = await h.get('opAssistant:state')(null);
    returned.push(st);
    assert.strictEqual(st.acting, 'dry');
    assert.deepStrictEqual(st.scopes, [{ scope: 'clodex', count: 1, node: '', team: 'clodex' }, { scope: 'loose', count: 1, node: '', team: null }]);
    const r = await h.get('opAssistant:send')(null, { text: '@clodex what is open?' });
    returned.push(r, await h.get('opAssistant:state')(null), await h.get('opAssistant:log')(null, {}), await h.get('opAssistant:activity')(null, {}));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(w.pushes.length >= 2, 'ENTER: entries were pushed');
    for (const p of w.pushes) {
      assert.strictEqual(p.ch, OP_ASSISTANT_CHANGED);
      assert.deepStrictEqual(Object.keys(p.payload), ['entries', 'state']);
      assert.strictEqual(p.payload.entries.length, 1);
    }
    const entries = w.pushes.map((p) => p.payload.entries[0]);
    assert.ok(entries.some((e) => e.kind === 'answer' && e.text.includes('[key]')), 'ENTER: the answer carried the redacted key');
    assert.ok(entries.some((e) => e.kind === 'act' && e.state === 'would'), 'ENTER: the act ran dry');
    assert.ok(entries.some((e) => e.kind === 'act' && e.state === 'refused' && e.gate === 'secret'), 'ENTER: the keyed act was refused');
    const answer = entries.find((e) => e.kind === 'answer');
    assert.ok(answer.tools.some((c) => c.tool === 'seat_output' && c.ok === true), JSON.stringify(answer.tools));
    assert.deepStrictEqual(w.delivered, []);
    for (const v of [...returned, ...w.pushes]) assert.ok(!JSON.stringify(v).includes(KEY), JSON.stringify(v));
  } finally {
    svc.dispose();
  }
  assert.strictEqual(fs.existsSync(path.join(w.home, 'service.lock')), false);
});

test('clodent comes from config.json, else CLODEX_ASSISTANT_CLODENT, else clodent on PATH', () => {
  const bins = [];
  const capture = (o) => { bins.push(o.bin); return { dispose() {} }; };
  const which = (b) => (b === 'clodent' ? '/usr/local/bin/clodent' : null);
  const a = world({ config: { v: 1, enabled: false, clodent: '/opt/c/clodent' } });
  createOpAssistant(a.deps({ createService: capture, which, env: { CLODEX_ASSISTANT_CLODENT: '/env/clodent' } }));
  const b = world();
  createOpAssistant(b.deps({ createService: capture, which, env: { CLODEX_ASSISTANT_CLODENT: '/env/clodent' } }));
  createOpAssistant(b.deps({ createService: capture, which, env: {} }));
  assert.deepStrictEqual(bins, ['/opt/c/clodent', '/env/clodent', '/usr/local/bin/clodent']);
});

test('the claude binary of the plan backend comes from config.json, else CLODEX_ASSISTANT_CLAUDE, else claude on PATH', () => {
  const bins = [];
  const capture = (o) => { bins.push(o.claudeBin); return { dispose() {} }; };
  const which = (b) => (b === 'claude' ? '/usr/local/bin/claude' : null);
  const a = world({ config: { v: 1, enabled: false, claude: '/opt/c/claude' } });
  createOpAssistant(a.deps({ createService: capture, which, env: { CLODEX_ASSISTANT_CLAUDE: '/env/claude' } }));
  const b = world();
  createOpAssistant(b.deps({ createService: capture, which, env: { CLODEX_ASSISTANT_CLAUDE: '/env/claude' } }));
  createOpAssistant(b.deps({ createService: capture, which, env: {} }));
  assert.deepStrictEqual(bins, ['/opt/c/claude', '/env/claude', '/usr/local/bin/claude']);
});

test('the backend is written over the desktop IPC only: the same call from the web, or from no known surface, is refused and writes nothing', async () => {
  const w = world();
  const svc = createOpAssistant(w.deps({ fs, which: () => null, env: { CLODEX_ASSISTANT_CLAUDE: path.join(__dirname, 'fixtures', 'assistant-fake-claude') } }));
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(w.home, 'config.json'), 'utf8')).backend;
  const from = (surface) => register({ enableOpAssistant: true, getOpAssistant: () => svc, ...(surface ? { surfaceOfSender: () => surface } : {}) }).get('opAssistant:setConfig');
  const refused = { ok: false, code: 'refused', detail: 'the account the Assistant runs on is chosen only by the operator, at the desktop' };
  try {
    assert.deepStrictEqual(await from('desktop')(null, { enabled: true }), { ok: true, problems: [] });
    assert.deepStrictEqual(await from('web')(null, { backend: 'plan' }), refused);
    assert.deepStrictEqual(await from(null)(null, { backend: 'plan' }), refused);
    assert.strictEqual(onDisk(), undefined);
    assert.deepStrictEqual(await from('desktop')(null, { backend: 'plan' }), { ok: true, problems: [] });
    assert.strictEqual(onDisk(), 'plan');
  } finally {
    svc.dispose();
  }
});

test('asking and its teams are written over the desktop IPC only: the same call from the web, or from no known surface, is refused and writes nothing', async () => {
  const w = world();
  const svc = createOpAssistant(w.deps({ fs, which: () => null }));
  const onDisk = () => { const { asking, askingTeams } = JSON.parse(fs.readFileSync(path.join(w.home, 'config.json'), 'utf8')); return [asking, askingTeams]; };
  const from = (surface) => register({ enableOpAssistant: true, getOpAssistant: () => svc, ...(surface ? { surfaceOfSender: () => surface } : {}) }).get('opAssistant:setConfig');
  const refused = { ok: false, code: 'refused', detail: 'whether the Assistant asks a lead by itself, and which teams, is chosen only by the operator, at the desktop' };
  try {
    assert.deepStrictEqual(await from('desktop')(null, { enabled: true }), { ok: true, problems: [] });
    for (const patch of [{ asking: 'on' }, { askingTeams: ['clodex'] }]) {
      assert.deepStrictEqual(await from('web')(null, patch), refused);
      assert.deepStrictEqual(await from(null)(null, patch), refused);
    }
    assert.deepStrictEqual(onDisk(), [undefined, undefined]);
    assert.deepStrictEqual(await from('desktop')(null, { asking: 'dry', askingTeams: ['clodex'] }), { ok: true, problems: [] });
    assert.deepStrictEqual(onDisk(), ['dry', ['clodex']]);
  } finally {
    svc.dispose();
  }
});

test('a service that fails to construct logs once and reads needs error', async () => {
  const warns = [];
  const w = world();
  const svc = createOpAssistant(w.deps({ createService: () => { throw new Error('boom'); }, log: { ...silentLog, warn: (...a) => warns.push(a) } }));
  assert.deepStrictEqual(warns, [['assistant', 'service not constructed: boom']]);
  const st = svc.state();
  assert.strictEqual(st.needs, 'error');
  assert.strictEqual(st.enabled, true);
  const off = createOpAssistant(w.deps({ fs, which: () => null }));
  try {
    assert.strictEqual(off.state().asking.mode, 'off', 'ENTER');
    assert.deepStrictEqual([st.asking.mode, st.asking.sending, Object.keys(st.asking).sort()], ['off', false, Object.keys(off.state().asking).sort()]);
  } finally { off.dispose(); }
  const refused = { ok: false, code: 'error', detail: 'the Assistant could not start on this host; see the log' };
  assert.deepStrictEqual(await svc.send({ text: 'hi' }), refused);
  assert.deepStrictEqual(await svc.setConfig({ enabled: true }), refused);
  svc.dispose();
});

test('createOpAssistant hands the service exactly its deps, the reply watch\'s seat cursor and seat state among them', () => {
  const w = world();
  let got = null;
  createOpAssistant(w.deps({ createService: (o) => { got = o; return { dispose() {} }; } }));
  const shape = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, typeof v]));
  assert.deepStrictEqual(shape, {
    home: 'string', accountDir: 'string', bin: 'string', claudeBin: 'string', recordsRoot: 'string', records: 'object', ports: 'object', fs: 'object',
    deliverAsOperator: 'function', deliverQuestion: 'function', withdrawQuestion: 'function', leadNow: 'function', seatBorn: 'function', resolveLead: 'function', ticketOf: 'function', hasTeam: 'function', listTeams: 'object', teamStamp: 'function', leadOf: 'function', lastNote: 'function',
    seatCursor: 'function', seatState: 'function', broadcast: 'function', membersChanged: 'function', proxyBase: 'object', openRelay: 'function', onTicketEvent: 'function', localHolds: 'function', answerLocal: 'function', onHoldEvent: 'function', notify: 'function', log: 'object', peerRows: 'object', peerConnection: 'object', phoneChanged: 'object', opClient: 'object',
  });
  const t = pathFor(w.registryDir, 'clodex-hand', 'transcript');
  fs.writeFileSync(t, 'abcdef');
  assert.deepStrictEqual(got.seatCursor('clodex-hand'), { file: fs.realpathSync(t), bytes: 6 });
  w.manager.sessions.set('a', { activityState: 'thinking' });
  w.manager.sessions.set('b', { activityState: 'idle' });
  w.manager.sessions.set('c', { _dead: true });
  assert.deepStrictEqual(['a', 'b', 'c', 'none'].map(got.seatState), ['busy', 'idle', 'gone', 'gone']);
});

test('the sender for the Assistant\'s own question is the Assistant\'s delivery with own true, whatever the caller passes', () => {
  const w = world();
  const calls = [];
  Object.assign(w.manager, {
    deliverAsAssistant: (...a) => { calls.push(a); return { ok: true }; }, deliverAsOperator: () => assert.fail('never as the operator'),
    withdrawAssistant: (...a) => ['taken back', ...a], leadNow: (seat) => ['state of', seat], _bornFor: (seat) => (seat === 'lead-a' ? 5 : null),
  });
  let got = null;
  createOpAssistant(w.deps({ createService: (o) => { got = o; return { dispose() {} }; } }));
  assert.deepStrictEqual(got.deliverQuestion('lead-a', 'x', { ref: 'as-reference', born: 5, own: false }), { ok: true });
  assert.deepStrictEqual(calls, [['lead-a', 'x', { ref: 'as-reference', born: 5, own: true }]]);
  assert.deepStrictEqual(got.withdrawQuestion('lead-a', 'as-reference'), ['taken back', 'lead-a', 'as-reference']);
  assert.deepStrictEqual([got.leadNow('lead-a'), got.seatBorn('lead-a'), got.seatBorn('x')], [['state of', 'lead-a'], 5, null]);
});

test('the team listing handed to the service throws when the teams folder cannot be read, and is empty when it is missing', () => {
  const w = world();
  const home = path.join(w.registryDir, 'clodex-home');
  const teamsDir = path.join(home, 'teams');
  let code = 'EACCES';
  const fsImpl = { ...fs, readdirSync: (p, o) => { if (p === teamsDir) throw Object.assign(new Error(`${code} teams`), { code }); return fs.readdirSync(p, o); } };
  const { listTeams } = createTeamManifest({ fs: fsImpl, clodexHome: home });
  assert.deepStrictEqual(listTeams(), [], 'ENTER: the app\'s own listing swallows the read error');
  let got = null;
  createOpAssistant(w.deps({ fs: fsImpl, listTeams, teamsDir, createService: (o) => { got = o; return { dispose() {} }; } }));
  assert.throws(() => got.listTeams(), { code: 'EACCES' });
  code = 'ENOENT';
  assert.deepStrictEqual(got.listTeams(), []);
});

test('localHolds reads the manager\'s hold rows for the team, with a role lookup that names the seat\'s team', () => {
  const w = world();
  const calls = [];
  const row = { seat: 'clodex-hand', id: 'p1', via: 'role' };
  w.manager.permissionHoldRows = (arg) => { calls.push(arg); return [row]; };
  let got = null;
  createOpAssistant(w.deps({ createService: (o) => { got = o; return { dispose() {} }; } }));
  assert.deepStrictEqual(got.localHolds('clodex'), [row]);
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(Object.keys(calls[0]), ['team', 'roleOf']);
  assert.strictEqual(calls[0].team, 'clodex');
  assert.deepStrictEqual(['clodex-hand', 'stranger'].map(calls[0].roleOf), ['clodex', null]);
});

test('a seat absent from the live sessions reads busy while its record is live or a context respawn holds it, gone once retired', () => {
  const w = world();
  const recs = { live: {}, dead: {}, archived: { archivedAt: 1 }, exited: { exitedAt: 2 } };
  w.manager._ctxGapHold = (name) => (name === 'held' ? { respawn: true } : null);
  let got = null;
  createOpAssistant(w.deps({ persistence: { get: (n) => recs[n] || null }, createService: (o) => { got = o; return { dispose() {} }; } }));
  w.manager.sessions.set('dead', { _dead: true });
  assert.deepStrictEqual(['live', 'dead', 'held', 'archived', 'exited', 'none'].map(got.seatState), ['busy', 'busy', 'busy', 'gone', 'gone', 'gone']);
});

test('createOpAssistant hands the service exactly its deps, the proxy base among them and no manager', () => {
  let got = null;
  const proxyBase = async () => null;
  const w = world();
  createOpAssistant(w.deps({ createService: (o) => { got = o; return { dispose() {} }; }, proxyBase }));
  assert.deepStrictEqual(Object.keys(got).sort(), [
    'accountDir', 'answerLocal', 'bin', 'broadcast', 'claudeBin', 'deliverAsOperator', 'deliverQuestion', 'fs', 'hasTeam', 'home', 'lastNote', 'leadNow', 'leadOf', 'listTeams', 'localHolds', 'log', 'membersChanged', 'notify', 'onHoldEvent', 'onTicketEvent', 'opClient', 'openRelay', 'peerConnection', 'peerRows', 'phoneChanged', 'ports', 'proxyBase', 'records', 'recordsRoot', 'resolveLead', 'seatBorn', 'seatCursor', 'seatState', 'teamStamp', 'ticketOf', 'withdrawQuestion',
  ]);
  assert.strictEqual(got.proxyBase, proxyBase);
  w.manager.openRelay = (upstream, link) => ['relay', upstream, link];
  assert.deepStrictEqual(got.openRelay('http://up', { quota: false }), ['relay', 'http://up', { quota: false }]);
});

test('with a peer manager, the peer ports choose per node by the client token store under the assistant home', () => {
  let got = null;
  const w = world();
  const rows = [{ id: 'p1', label: 'm', url: 'http://m:7900' }];
  createOpAssistant(w.deps({ getPeerManager: () => ({ get: () => null }), peerRows: () => rows, createService: (o) => { got = o; return { dispose() {} }; } }));
  assert.deepStrictEqual(Object.keys(got.ports.peer).sort(), ['activity', 'board', 'connected', 'cost', 'inbox', 'records', 'releases', 'seatFiles', 'seatOutput', 'seats', 'team', 'ticket']);
  assert.deepStrictEqual(Object.keys(got.opClient).sort(), ['clearToken', 'forNode', 'has', 'probe', 'probed', 'setToken', 'stored']);
  assert.strictEqual(got.opClient.setToken('p1', `opc_${'0'.repeat(64)}`).ok, true);
  assert.ok(fs.existsSync(path.join(w.registryDir, 'assistant', 'op-tokens.json')));
  assert.strictEqual(got.ports.peer.connected('p1'), true);
  assert.strictEqual(got.ports.peer.connected('p2'), false);
  rows[0] = { ...rows[0], url: 'http://elsewhere:7900' };
  assert.deepStrictEqual([got.opClient.has('p1'), got.ports.peer.connected('p1')], [false, true], 'a stored token that no longer fits keeps the scoped path, where it is refused');
});

test('createOpAssistant binds the review note to the operator inbox store', () => {
  const added = [];
  let got = null;
  const w = world();
  createOpAssistant(w.deps({ notifications: { list: () => [], add: (n) => { added.push(n); return { id: 'n1' }; } }, createService: (o) => { got = o; return { dispose() {} }; } }));
  got.notify({ from: 'Assistant · clodex', body: 't1 needs you' });
  assert.deepStrictEqual(added, [{ from: 'Assistant · clodex', author: 'assistant', workspaceId: null, body: 't1 needs you' }]);
  assert.strictEqual(require('../open-requests.js').annotate(added[0]).replyable, false);
});

test('createOpAssistant serves the grouped waiting read over every unread note in the inbox store', async () => {
  const w = world();
  const notes = [
    { id: 'u1', from: 'x', workspaceId: null, body: 'one', createdAt: 3, readAt: null },
    { id: 'r1', from: 'x', workspaceId: null, body: 'read', createdAt: 2, readAt: 2 },
    { id: 'u2', from: 'x', workspaceId: null, body: 'two', createdAt: 1, readAt: null },
  ];
  const svc = createOpAssistant(w.deps({ notifications: { list: () => notes }, createService: () => ({ dispose() {} }) }));
  const out = await svc.waitingInbox({ limit: 1 });
  assert.deepStrictEqual([out.total, out.tally, out.notes.map((n) => n.id), out.mayNeed], [2, { open: 0, unknown: 2, settled: 0 }, ['u1'], []]);
});

test('createOpAssistant subscribes the service to the engine\'s ticket change source, and the engine hands it over', () => {
  const subscribed = [];
  const ticketEvents = { on: (fn) => { subscribed.push(fn); return () => 'unsubscribed'; } };
  let got = null;
  const w = world();
  createOpAssistant(w.deps({ ticketEvents, createService: (o) => { got = o; return { dispose() {} }; } }));
  const fn = () => {};
  assert.strictEqual(got.onTicketEvent(fn)(), 'unsubscribed');
  assert.deepStrictEqual(subscribed, [fn]);
  createOpAssistant(w.deps({ createService: (o) => { got = o; return { dispose() {} }; } }));
  assert.strictEqual(typeof got.onTicketEvent(fn), 'function');
  assert.ok(src('engine.js').includes('createOpAssistant({ registryDir: REGISTRY_DIR, manager, ticketsStore, ticketEvents,'));
});

test('the engine passes the seat proxy setting, checked by a probe, as the Assistant proxy base', () => {
  assert.ok(src('engine.js').includes("which: whichBin, proxyBase: () => opAssistantProxyBase(uiSettings, { resolve: resolveProxyBase, probe: (b) => ProxyClient.probe(b) }),"));
});

test('the engine passes the running app as the Assistant host dep, and the ports read it whole', async () => {
  assert.ok(src('engine.js').includes("hostInfo: () => ({ name: 'Clodex', version: appVersion, startedAt: engineStartedAt, node: SELF_LABEL, packaged: !!isPackaged() }), phoneChanged: (rev) => { if (remoteServer) remoteServer.notifyAssistant(rev); } })"));
  let got = null;
  const hostInfo = () => ({ name: 'Clodex', version: '5.245.1', startedAt: Date.UTC(2026, 11, 14, 9, 0), node: 'murmur', packaged: true, path: '/Applications/Clodex.app' });
  createOpAssistant(world().deps({ hostInfo, createService: (o) => { got = o; return { dispose() {} }; } }));
  assert.deepStrictEqual(await got.ports.local.host(), { name: 'Clodex', version: '5.245.1', startedAt: Date.UTC(2026, 11, 14, 9, 0), node: 'murmur', packaged: true, note: null, releaseTag: 'unavailable', releaseDate: 'unavailable', mergesSinceRelease: 'unavailable', releaseWhy: 'the team has no project checkout here' });
  createOpAssistant(world().deps({ createService: (o) => { got = o; return { dispose() {} }; } }));
  assert.strictEqual(await got.ports.local.host(), require('../operator-assistant-ports').NO_SOURCE);
});

test('opAssistantProxyBase: off or unanswered is null and direct; an answering proxy gives its base', async () => {
  const { opAssistantProxyBase } = require('./lib/engine-isolation');
  const { resolveProxyBase } = require('../statusline');
  const ui = (s) => ({ get: () => s });
  const probed = [];
  const probe = (answer) => async (b) => { probed.push(b); if (answer === 'throw') throw new Error('ECONNREFUSED'); return answer; };
  assert.strictEqual(await opAssistantProxyBase(ui({ proxyEnabled: false, proxyUrl: 'http://127.0.0.1:7800' }), { resolve: resolveProxyBase, probe: probe({ product: 'wirescope' }) }), null);
  assert.deepStrictEqual(probed, []);
  assert.strictEqual(await opAssistantProxyBase(ui({ proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7800/' }), { resolve: resolveProxyBase, probe: probe(null) }), null);
  assert.strictEqual(await opAssistantProxyBase(ui({ proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7800' }), { resolve: resolveProxyBase, probe: probe('throw') }), null);
  assert.strictEqual(await opAssistantProxyBase(ui({ proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7800/' }), { resolve: resolveProxyBase, probe: probe({ product: 'wirescope' }) }), 'http://127.0.0.1:7800');
  assert.deepStrictEqual(probed, ['http://127.0.0.1:7800', 'http://127.0.0.1:7800', 'http://127.0.0.1:7800']);
});

test('the Assistant processes are not sessions: their proxy routes fall outside the poller prefix that drives strip, auto-compact and hold', async () => {
  const { PROXY_AGENT_PREFIX } = require('../proxy-util');
  const { createSupervisor } = require('../operator-assistant-supervisor');
  const { EventEmitter } = require('node:events');
  const { PassThrough, Writable } = require('node:stream');
  const w = world();
  const envs = [];
  const spawn = (cmd, args, opts) => {
    envs.push(opts.env);
    const c = new EventEmitter();
    c.pid = 5000 + envs.length;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.stdin = new Writable({ write(_c, _e, cb) { cb(); } });
    c.kill = () => {};
    setImmediate(() => c.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', model: 'm', tools: [], instruction_files: [], clodent_version: '0.11.3' })}\n`));
    return c;
  };
  const sup = createSupervisor({
    home: w.home, accountDir: path.join(w.registryDir, 'accounts', 'api'), bin: '/fake/clodent', model: 'm', effort: 'low', coreFile: '/fake/core.md',
    procs: ['desk', 'worker'], spawn, spawnSync: () => ({ stdout: 'clodent 0.11.3\n' }), isAlive: () => false, kernelStartTime: () => 1, groupKill: () => true,
    env: { PATH: '/bin' }, proxyBase: async () => 'http://127.0.0.1:7800',
  });
  try {
    await sup.procs.desk.ensure();
    await sup.procs.worker.ensure();
  } finally {
    sup.dispose();
  }
  const agents = envs.map((e) => /\/agent\/([^/]+)\/anthropic$/.exec(e.ANTHROPIC_BASE_URL)[1]);
  assert.deepStrictEqual(agents, ['assistant-desk', 'assistant-worker']);
  for (const a of agents) assert.strictEqual(a.startsWith(PROXY_AGENT_PREFIX), false, a);
  const assistantSrc = fs.readdirSync(ROOT).filter((f) => /^operator-assistant-.*\.js$/.test(f)).map((f) => src(f)).join('\n');
  assert.doesNotMatch(assistantSrc, /require\(['"]\.\/(session-manager|wirescope-[\w-]+|statusline|stores|proxy-util)['"]\)|getPersistence/);
});
