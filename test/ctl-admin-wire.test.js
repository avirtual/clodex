'use strict';

const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const notesModule = require('../ctl-admin-notes');
const contextsFileLib = require('../cli/src/contexts');
const { isFilenameToken, parseAndValidate, clampReplyBody } = require('../exec-schema');
const { mk } = require('./lib/session-fixtures');
const { initStores } = require('../stores');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const { createCtlAdminNotes } = notesModule;
const built = [];
const calls = [];
const sweeps = [];
notesModule.createCtlAdminNotes = (deps) => {
  built.push(deps);
  const real = createCtlAdminNotes(deps);
  return Object.fromEntries(Object.entries(real).map(([name, fn]) => [name, (...args) => { calls.push([name, ...args]); return fn(...args); }]));
};
const realSpawn = childProcess.spawn;
childProcess.spawn = (cmd, args, opts) => {
  if (!Array.isArray(args) || args[1] !== '--sweep') return realSpawn(cmd, args, opts);
  const child = Object.assign(new EventEmitter(), { unref() {} });
  sweeps.push({ child, args, env: opts.env });
  return child;
};
const { createEngine, ISOLATED_ENV } = require('./lib/engine-isolation');
notesModule.createCtlAdminNotes = createCtlAdminNotes;
childProcess.spawn = realSpawn;

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const RUN = '22222222-2222-4222-8222-222222222222';
const INHERITED = '33333333-3333-4333-8333-333333333333';
const DEST = 'user@box';
const TOKEN = 'tok-made-up-1';
const SHIPPED = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources', 'library', 'exec', 'clodex-ctl-admin.json'), 'utf8'));
const ENV_KEY = 'CLODEX_CTL_RUN_ID';
const turn = () => new Promise((r) => setImmediate(r));

function rig(t, { script = '${CLODEX_BIN}/clodex-ctl-admin.js', open = () => RUN, over = {}, getNotes, spawnThrows = false } = {}) {
  const REGISTRY_DIR = mkTmpRoot('clodex-ctl-wire-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  const schema = structuredClone(SHIPPED.schema);
  schema.properties.ctx = { type: 'string', enum: ['box'] };
  fs.writeFileSync(path.join(execDir, 'ship-it.json'), JSON.stringify({ ...SHIPPED, schema, argv: ['/usr/bin/env', 'node', script] }));
  const r = { REGISTRY_DIR, calls: [], children: [], envs: [], warns: [], replies: [] };
  const record = (name, fn = () => {}) => (...args) => { r.calls.push([name, ...args]); return fn(...args); };
  const notes = over.notes || { open: record('open', open), launcherEnded: record('launcherEnded'), spawnFailed: record('spawnFailed') };
  const m = mk({
    log: { ...quiet, warn: (...args) => r.warns.push(args) },
    isFilenameToken, parseAndValidate, clampReplyBody, fs, path, os: tmpHomeOs(), REGISTRY_DIR,
    resolveTeam: () => null,
    getPersistence: () => ({ list: () => [], get: () => ({ name: 'hand-1', execCommands: ['ship-it'] }) }),
    execProc: { kill: () => true, isAlive: () => false, startTimeOf: () => null },
    getCtlAdminNotes: getNotes || (() => notes),
    childProcess: {
      spawn: (_cmd, _args, opts) => {
        r.calls.push(['spawn']);
        r.envs.push(opts.env);
        if (spawnThrows) throw new Error('made-up');
        const child = new EventEmitter();
        child.stdin = { write() {}, end() {}, on() {} };
        child.stderr = new EventEmitter();
        child.kill = () => true;
        r.children.push(child);
        return child;
      },
    },
  });
  m._injectText = (_s, text) => r.replies.push(text);
  m._broadcast = () => {};
  const before = process.env[ENV_KEY];
  process.env[ENV_KEY] = INHERITED;
  t.after(() => { if (before === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = before; });
  r.run = async (payload = { verb: 'deploy', ctx: 'box' }) => {
    m._handleExecIntent({ name: 'hand-1', agentType: 'claude', workspaceId: 'ws1', cwd: REGISTRY_DIR }, 'ship-it', JSON.stringify(payload));
    await turn();
    assert.strictEqual(r.envs.length, 1, `ENTER: the run reached spawn ${r.replies}`);
  };
  r.end = (code = 0) => { r.children[0].emit('exit', code, null); r.children[0].emit('close', code, null); };
  return r;
}

const wordLines = (r) => r.warns.filter(([tag]) => tag === 'ctl-admin');

test('ctl-admin-wire W1: an admin deploy opens its row before the spawn, with the seat and the validated context and verb, and the launcher gets the id', async (t) => {
  const r = rig(t);
  await r.run({ verb: 'deploy', ctx: 'box', args: '--dry-run' });
  assert.deepStrictEqual(r.calls, [['open', { seat: 'hand-1', ctx: 'box', verb: 'deploy' }], ['spawn']]);
  assert.strictEqual(r.envs[0].CLODEX_CTL_RUN_ID, '22222222-2222-4222-8222-222222222222');
  assert.strictEqual(r.envs[0].CLODEX_HOME, r.REGISTRY_DIR);
  r.end();
});

test('ctl-admin-wire W2: no row still starts the run, with an empty id and no later call', async (t) => {
  const r = rig(t, { open: () => null });
  await r.run();
  r.end();
  assert.deepStrictEqual(r.calls.map(([name]) => name), ['open', 'spawn']);
  assert.strictEqual(r.envs[0].CLODEX_CTL_RUN_ID, '');
});

const OTHERS = [
  { title: 'W3: the team script in the bin folder', script: '${CLODEX_BIN}/clodex-team.js' },
  { title: 'W3: the monitor script in the bin folder', script: '${CLODEX_BIN}/clodex-monitor.js' },
  { title: 'W4: a script of the admin name outside the bin folder', script: '${CLODEX_HOME}/elsewhere/clodex-ctl-admin.js' },
];
for (const { title, script } of OTHERS) {
  test(`ctl-admin-wire ${title} opens no row and gets an empty id, not the one the host inherited`, async (t) => {
    const r = rig(t, { script });
    await r.run();
    r.end();
    assert.deepStrictEqual([process.env.CLODEX_CTL_RUN_ID, r.calls, r.envs[0].CLODEX_CTL_RUN_ID], ['33333333-3333-4333-8333-333333333333', [['spawn']], '']);
  });
}

test('ctl-admin-wire W5: the exit of the launcher reports its end once', async (t) => {
  const r = rig(t);
  await r.run();
  r.calls.length = 0;
  r.end(1);
  assert.deepStrictEqual(r.calls, [['launcherEnded', '22222222-2222-4222-8222-222222222222']]);
});

test('ctl-admin-wire W5: the error event of the launcher reports its end once', async (t) => {
  const r = rig(t);
  await r.run();
  r.calls.length = 0;
  r.children[0].emit('error', new Error('made-up'));
  assert.deepStrictEqual(r.calls, [['launcherEnded', '22222222-2222-4222-8222-222222222222']]);
});

test('ctl-admin-wire W5: the timeout alone reports nothing, the exit after it does', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t);
  await r.run();
  r.calls.length = 0;
  t.mock.timers.tick(SHIPPED.timeoutMs);
  assert.ok(r.replies.some((x) => x.includes('TIMED OUT')), 'ENTER: the run timed out');
  assert.deepStrictEqual(r.calls, []);
  r.end();
  assert.deepStrictEqual(r.calls, [['launcherEnded', '22222222-2222-4222-8222-222222222222']]);
});

test('ctl-admin-wire W6: a spawn that throws takes the row away, and the seat gets the plain refusal', async (t) => {
  const r = rig(t, { spawnThrows: true });
  await r.run();
  assert.deepStrictEqual(r.calls.map(([name, arg]) => [name, typeof arg === 'string' ? arg : null]), [
    ['open', null], ['spawn', null], ['spawnFailed', '22222222-2222-4222-8222-222222222222'],
  ]);
  assert.deepStrictEqual(r.replies, ['[agent:exec] ship-it: spawn failed (made-up)']);
});

const THROWN = () => { throw new Error(`${DEST} ${TOKEN}`); };
for (const [title, opts] of [['an open that throws', { open: THROWN }], ['a getter that throws', { getNotes: THROWN }]]) {
  test(`ctl-admin-wire W7: ${title} leaves the run started with an empty id and one line`, async (t) => {
    const r = rig(t, opts);
    await r.run();
    r.end();
    assert.strictEqual(r.envs[0].CLODEX_CTL_RUN_ID, '');
    assert.deepStrictEqual(wordLines(r), [['ctl-admin', 'notes-call-failed']]);
  });
}

test('ctl-admin-wire W7: an end that cannot be reported does not change the result of the run', async (t) => {
  const r = rig(t, { over: { notes: { open: () => RUN, launcherEnded: THROWN, spawnFailed: THROWN } } });
  await r.run();
  r.children[0].stderr.emit('data', 'run 7 started\n');
  r.end();
  assert.deepStrictEqual(r.replies, ['[agent:exec] ship-it: run 7 started']);
  assert.deepStrictEqual(wordLines(r), [['ctl-admin', 'notes-call-failed']]);
});

test('ctl-admin-wire W8: the engine builds the module beside the inbox file, starts it, passes on the sweep\'s exit and stops it at shutdown', async (t) => {
  const userDataPath = mkTmpRoot('clodex-ctl-wire-ud-');
  const registryDir = mkTmpRoot('clodex-ctl-wire-reg-');
  const osNotes = [];
  const engine = createEngine({ userDataPath, seams: { registryDir, noSeed: true, notifyOS: (n) => osNotes.push(n) }, log: quiet });
  assert.strictEqual(built.length, 1, 'ENTER: the engine built the module');
  const deps = built[0];
  assert.deepStrictEqual(Object.keys(deps), ['rowsFile', 'runsDir', 'loadContexts', 'notifications', 'notifyOS', 'log']);
  engine.stores.notifications.add({ from: 'made-up', body: 'made-up' });
  assert.ok(fs.existsSync(path.join(path.dirname(deps.rowsFile), 'notifications.json')));
  assert.strictEqual(deps.rowsFile, path.join(userDataPath, 'ctl-admin-runs.json'));
  assert.strictEqual(deps.notifications, engine.stores.notifications);
  deps.notifyOS({ title: 'made-up' });
  assert.deepStrictEqual(osNotes, [{ title: 'made-up' }]);
  assert.deepStrictEqual(calls, [['start']]);

  assert.strictEqual(os.homedir(), ISOLATED_ENV.HOME, 'ENTER: the contexts default path is in the throwaway home');
  contextsFileLib.save({ current: null, contexts: { box: { ssh: DEST } } });
  assert.deepStrictEqual(deps.loadContexts().contexts, { box: { ssh: DEST } });
  fs.writeFileSync(contextsFileLib.contextsPath(), 'not json');
  assert.ok(deps.loadContexts().unreadable);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  await engine.restoreSessionsForWorkspace('ws-made-up');
  await engine.restoreSessionsForWorkspace('ws-made-up');
  t.mock.timers.tick(15000);
  t.mock.timers.reset();
  assert.strictEqual(sweeps.length, 1, 'ENTER: the sweep child was spawned');
  assert.strictEqual(deps.runsDir, path.join(sweeps[0].env.CLODEX_HOME, 'ctl-runs'));
  assert.deepStrictEqual(calls, [['start']]);
  sweeps[0].child.emit('exit', 0, null);
  assert.deepStrictEqual(calls, [['start'], ['pass']]);

  engine.shutdown();
  assert.deepStrictEqual(calls, [['start'], ['pass'], ['stop']]);
});

test('ctl-admin-wire W8: a seat of the engine\'s own manager opens its row in the module the engine built', async (t) => {
  const userDataPath = mkTmpRoot('clodex-ctl-wire-ud-');
  const registryDir = mkTmpRoot('clodex-ctl-wire-reg-');
  const execDir = path.join(registryDir, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  const schema = structuredClone(SHIPPED.schema);
  schema.properties.ctx = { type: 'string', enum: ['box'] };
  fs.writeFileSync(path.join(execDir, 'ship-it.json'), JSON.stringify({ ...SHIPPED, schema, argv: ['/usr/bin/env', 'node', '${CLODEX_BIN}/clodex-ctl-admin.js'] }));
  const engine = createEngine({ userDataPath, seams: { registryDir, noSeed: true, notifyOS: () => {} }, log: quiet });
  assert.strictEqual(os.homedir(), ISOLATED_ENV.HOME, 'ENTER: the contexts default path is in the throwaway home');
  contextsFileLib.save({ current: null, contexts: { box: { ssh: DEST } } });
  engine.stores.persistence.upsert({ name: 'hand-1', type: 'claude', cwd: registryDir, execCommands: ['ship-it'] });

  const spawned = [];
  const child = Object.assign(new EventEmitter(), { stdin: { write() {}, end() {}, on() {} }, stderr: new EventEmitter(), kill: () => true });
  const refuse = () => { throw new Error('made-up: no real process in this test'); };
  for (const name of ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawnSync']) t.mock.method(childProcess, name, refuse);
  t.mock.method(engine.pty, 'spawn', refuse);
  t.mock.method(childProcess, 'spawn', (cmd, args) => {
    if (cmd !== '/usr/bin/env' || args[1] !== path.join(registryDir, 'bin', 'clodex-ctl-admin.js')) return refuse();
    spawned.push(args);
    return child;
  });
  calls.length = 0;
  await engine.manager._handleExecIntent({ name: 'hand-1', agentType: 'claude', workspaceId: 'ws-made-up', cwd: registryDir }, 'ship-it', JSON.stringify({ verb: 'deploy', ctx: 'box' }));
  await turn();
  assert.strictEqual(spawned.length, 1, 'ENTER: the run reached the stubbed spawn');
  assert.deepStrictEqual(calls.filter(([name]) => name === 'open'), [['open', { seat: 'hand-1', ctx: 'box', verb: 'deploy' }]]);
  child.emit('exit', 0, null);
  child.emit('close', 0, null);
});

test('ctl-admin-wire W9: an admin run, its record and one pass give exactly one note, and the row is gone', async (t) => {
  const userData = mkTmpRoot('clodex-ctl-wire-store-');
  const { notifications } = initStores(userData, { log: quiet, registryDir: mkTmpRoot('clodex-ctl-wire-seed-') });
  const contextsFile = path.join(userData, 'contexts.json');
  contextsFileLib.save({ current: null, contexts: { box: { ssh: DEST, remotePort: 7911 } } }, contextsFile);
  const rowsFile = path.join(userData, 'ctl-admin-runs.json');
  const runsDir = path.join(userData, 'ctl-runs');
  fs.mkdirSync(runsDir);
  const osNotes = [];
  const notes = createCtlAdminNotes({
    rowsFile, runsDir, notifications, log: quiet,
    loadContexts: () => contextsFileLib.loadOrEmpty(contextsFile, { readOnly: true }),
    notifyOS: (n) => osNotes.push(n),
  });
  t.after(() => notes.stop());
  const r = rig(t, { over: { notes } });
  await r.run();
  const rows = () => JSON.parse(fs.readFileSync(rowsFile, 'utf8'));
  const id = r.envs[0].CLODEX_CTL_RUN_ID;
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepStrictEqual(rows().map((x) => [x.id, x.seat, x.ctx, x.verb, x.launcherEnded]), [[id, 'hand-1', 'box', 'deploy', false]]);
  r.end();
  assert.deepStrictEqual(rows().map((x) => x.launcherEnded), [true]);
  fs.writeFileSync(path.join(runsDir, '7.json'), JSON.stringify({ hostRun: id, ctx: 'box', outcome: 'ok', enrollmentAt: '2027-01-15T08:01:00.000Z' }));
  notes.pass();
  assert.deepStrictEqual(notifications.list().map((n) => [n.from, n.author, n.kind, n.sourceId]), [['Clodex (app)', 'host', 'enrollment', `ctl-run:${id}`]]);
  assert.deepStrictEqual([rows(), osNotes.length], [[], 1]);
});
