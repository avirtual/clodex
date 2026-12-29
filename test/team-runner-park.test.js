'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const sessionManagerModule = require('../session-manager');
const { createSessionManager } = sessionManagerModule;
const engineDeps = [];
sessionManagerModule.createSessionManager = (deps) => { engineDeps.push(deps); return createSessionManager(deps); };
const { createEngine } = require('./lib/engine-isolation');
const { createTeamManifest } = require('../team-manifest');
const { route, localPhaseEnv } = require('../suite-client');
const { intentEnabled } = require('../intent-catalog');
const registry = require('../intent-registry');
const { registerIpcHandlers } = require('../ipc-handlers');
const { mkTmpRoot } = require('./lib/tmp-roots');

const CANARY_RUN = 'made-up-install --zq-run-canary';
const CANARY_ENV = 'zq-env-canary';
const CANARY_HAND = 'zq-hand-canary';
const CANARIES = [CANARY_RUN, CANARY_ENV, CANARY_HAND];
const ROLES = { lead: { brief: 'the lead' }, hand: { brief: 'the hand', dispatch: 'worktree' } };
const SETUP = { run: CANARY_RUN, key: ['pkg/zq-lock.json'], paths: ['node_modules', 'pkg/node_modules'], timeoutMs: 600000 };
const HAND_KEYS = { setup: SETUP, env: { ZQ_NAME: CANARY_ENV }, handEnv: { ZQ_HAND: CANARY_HAND }, box: true };
const PUSH = { peer: 'runner-1', hands: 'full', wire: 'push', ...HAND_KEYS };
const PULL = { peer: 'laptop', hands: 'all', wire: 'pull', ...HAND_KEYS };

const R1 = { id: 'row-1', label: 'runner-1', online: false, caps: [] };
const R2 = { id: 'row-2', label: 'runner-2', online: false, caps: [] };
const R1_AGAIN = { id: 'row-9', label: 'runner-1', online: false, caps: [] };
const R1_RENAMED = { id: 'row-1', label: 'runner-new', online: false, caps: [] };
const LAPTOP_ROW = { id: 'row-5', label: 'laptop', online: false, caps: [] };
const DIALED = ['laptop', 'tower'];

const OFFLINE = 'warning: the peer is offline, so its suite capability is unchecked';
const DROP = '[agent:team runner drop]';

const disk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const bytes = (file) => fs.readFileSync(file, 'utf8');

function mkFixture({ extra = {}, peers = [R1, R2], dialed = [] } = {}) {
  const home = mkTmpRoot('clodex-park-home-');
  const root = mkTmpRoot('clodex-park-root-');
  const dir = path.join(home, 'teams', 'team');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'team.json');
  const write = (obj) => fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  write({ root, lead: 'lead', roles: ROLES, version: 3, ...extra });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const logged = [];
  const said = [];
  const f = { home, root, file, tm, logged, said, peers, dialed, write };
  const line = (...a) => logged.push(a.join(' '));
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => ({ list: () => [], get: () => null, upsert: () => {}, remove: () => {} }),
    getTemplates: () => ({ list: () => [] }),
    notifyOS: () => {},
    intentEnabled,
    withoutPrivilegedIntentsFor: registry.withoutPrivilegedIntentsFor,
    fencedLines: require('../intent-scanner').fencedLines,
    bodyModeFor: registry.bodyModeFor,
    intentEnabledFor: registry.intentEnabledFor,
    intentEnabledForSeat: registry.intentEnabledForSeat,
    pluginRowFor: registry.pluginRowFor,
    validIntentNames: registry.validIntentNames,
    fs,
    path,
    ensureDir: () => {},
    countPending: require('../pending-store').countPending,
    isDraftOpen: require('../proxy-util').isDraftOpen,
    drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending,
    spillToFile: () => '/nonexistent/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    log: { info: line, warn: line, error: line, debug: line },
    resolveTeam: (cwd) => (cwd && cwd.startsWith(root) ? tm.loadManifest('team') : null),
    loadManifest: tm.loadManifest,
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(root) ? root : null),
    teamsDir: path.join(home, 'teams'),
    refreshAppMenu: () => {},
    setTeamTestRunner: tm.setTeamTestRunner,
    parkTeamTestRunner: tm.parkTeamTestRunner,
    restoreTeamTestRunner: tm.restoreTeamTestRunner,
    dropTeamParkedRunner: tm.dropTeamParkedRunner,
    getPeerManager: () => ({ statuses: () => f.peers }),
    getSuiteDesk: () => ({ attached: () => false, origins: () => f.dialed.map((origin) => ({ origin, lastClaim: 0 })) }),
    getSuiteClient: () => null,
  };
  const m = new (createSessionManager(deps))();
  m._injectText = (s, text) => { said.push(text); };
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m.sessions.set('lead', { name: 'lead', type: 'claude', agentType: 'claude', cwd: root, pty: { pid: 1 }, activityState: 'idle' });
  f.m = m;
  f.team = () => tm.loadManifest('team');
  f.runner = async (words = '') => {
    const from = said.length;
    await m._handleTeam(m.sessions.get('lead'), registry.parseWithRegistry(`[agent:team runner${words ? ` ${words}` : ''}]`));
    const got = said.slice(from).map((t) => t.replace(/^\[agent:team\] /, ''));
    assert.strictEqual(got.length, 1, `ENTER: one reply to runner ${words}`);
    return got[0];
  };
  f.refused = async (words) => {
    const before = bytes(file);
    const got = await f.runner(words);
    assert.match(got, /^error: /, `runner ${words} is refused`);
    assert.strictEqual(bytes(file), before, `runner ${words} keeps the bytes of team.json`);
    return got.slice('error: '.length);
  };
  return f;
}

async function quietly(fn) {
  const warned = [];
  const orig = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  try { return { value: await fn(), warned }; } finally { console.warn = orig; }
}

test('1: off, off, another setter and a fresh load keep the parked block; naming the same push peer writes it back whole with hands off', async () => {
  const LANES = { long: { argv: ['--long'], env: { LANE_KEY: 'v' }, runMs: 7200000 } };
  const f = mkFixture({ extra: { testRunner: { ...PUSH, gate: 'on', fallback: 'hold', pool: [{ peer: 'runner-2' }], runMs: 1800000, lanes: LANES } } });
  assert.strictEqual(await f.runner('off'), 'test runner of team removed\nIts settings are parked in team.json: peer, hands, gate, wire, setup, env, box, pool, fallback, runMs, handEnv, lanes.'
    + ` Naming runner-1 again brings them back, with delegation off. ${DROP} deletes them. Its link folders were kept as linkPaths: pkg/node_modules.`);
  const once = disk(f.file);
  assert.deepStrictEqual(['parkedRunner' in once, 'testRunner' in once], [true, false]);
  assert.match(once.parkedRunner.gen, /^[0-9a-f]{8}$/);
  assert.strictEqual(new Date(once.parkedRunner.at).toISOString(), once.parkedRunner.at);
  assert.deepStrictEqual(once.parkedRunner, {
    gen: once.parkedRunner.gen, peer: 'runner-1', wire: 'push', peerId: 'row-1', at: once.parkedRunner.at,
    block: { ...PUSH, gate: 'on', fallback: 'hold', pool: [{ peer: 'runner-2' }], runMs: 1800000, lanes: LANES },
  });
  const before = bytes(f.file);
  assert.match(await f.runner('off'), /^test runner of team is already off, so nothing is changed\nparked: settings of runner runner-1 since /);
  assert.strictEqual(bytes(f.file), before, 'the second off writes nothing');
  f.tm.setTeamTrunk('team', 'trunk-x');
  assert.strictEqual(createTeamManifest({ fs, clodexHome: f.home }).loadManifest('team').runnerParked.gen, once.parkedRunner.gen);
  const { value: said, warned } = await quietly(() => f.runner('runner-1'));
  assert.strictEqual(said, `test runner of team set to runner-1, hands off — ${OFFLINE}\nrestored from its parked settings: setup, env, box, runMs, handEnv, lanes; not restored: gate, pool, fallback.`
    + ' hands and the gate are off and a pool is not restored, so nothing is delegated until you turn hands or the gate on, except a run that names one of its lanes.'
    + ' Matched by its peer row, which is the configured destination and not proof of the same machine.');
  assert.deepStrictEqual(warned, [], 'the restored block loads clean');
  const after = disk(f.file);
  assert.deepStrictEqual(after.testRunner, {
    peer: 'runner-1', wire: 'push', hands: 'off', box: true, runMs: 1800000,
    setup: { run: CANARY_RUN, key: ['pkg/zq-lock.json'], paths: ['node_modules', 'pkg/node_modules'], timeoutMs: 600000 },
    env: { ZQ_NAME: CANARY_ENV }, handEnv: { ZQ_HAND: CANARY_HAND },
    lanes: { long: { argv: ['--long'], env: { LANE_KEY: 'v' }, runMs: 7200000 } },
  });
  assert.deepStrictEqual(['parkedRunner' in after, after.trunk], [false, 'trunk-x']);
  assert.strictEqual(await f.runner('hands:full'), 'test runner hands mode of team set to full', 'a restored block takes the next patch');
});

for (const [name, parked] of [
  ['hands off', { hands: 'off' }], ['hands all', { hands: 'all' }], ['hands full', { hands: 'full' }],
  ['gate on', { hands: 'full', gate: 'on' }], ['a pool', { hands: 'all', pool: [{ peer: 'runner-2', wire: 'push' }] }],
]) {
  test(`2: a restore delegates nothing: parked with ${name}`, async () => {
    const f = mkFixture({ extra: { testRunner: { peer: 'runner-1', wire: 'push', ...parked } } });
    const live = f.team();
    assert.deepStrictEqual([route({ team: live, scope: 'full' }).where, !!f.m._runnerGateNow(live)], [parked.hands === 'off' ? 'local' : 'remote', parked.gate === 'on'], 'ENTER: the live block decides');
    await f.runner('off');
    await f.runner('runner-1');
    assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', wire: 'push', hands: 'off' });
    const team = f.team();
    assert.deepStrictEqual([route({ team, scope: 'full' }), f.m._runnerGateNow(team)], [{ where: 'local', why: 'hands:off' }, null]);
  });
}

test('3: another push peer is refused with both peers and both ways out', async () => {
  const f = mkFixture({ extra: { testRunner: PUSH } });
  await f.runner('off');
  const want = `settings of runner runner-1 are parked and runner-2 is not that runner; name runner-1 (by the name its peer row has now) to restore them, or ${DROP} deletes them, and then name runner-2`;
  assert.strictEqual(await f.refused('runner-2'), want);
  assert.strictEqual(await f.refused('runner-2 restore'), want);
});

test('4: the same label on a new peer row is refused, and a new label on the same row is restored', async () => {
  const f = mkFixture({ extra: { testRunner: PUSH } });
  await f.runner('off');
  f.peers = [R1_AGAIN, R2];
  const want = `settings of runner runner-1 are parked and the runner-1 named here is not that runner: it is another peer row; ${DROP} deletes them, and then naming runner-1 starts fresh`;
  assert.strictEqual(await f.refused('runner-1'), want);
  assert.strictEqual(await f.refused('runner-1 restore'), want);
  f.peers = [R1_RENAMED, R2];
  assert.match(await f.runner('runner-new'), /^test runner of team set to runner-new, hands off — .*\nrestored from its parked settings: setup, env, box, handEnv\./);
  assert.deepStrictEqual(disk(f.file).testRunner, { ...PUSH, peer: 'runner-new', hands: 'off' });
});

test('5: a block parked with no peer row is restored by no naming; after drop a naming starts fresh', async () => {
  const f = mkFixture({ extra: { testRunner: PUSH }, peers: [R2] });
  assert.match(await f.runner('off'), /\. No peer row was stored for runner-1, so naming it does not bring the settings back\. \[agent:team runner drop\] deletes them\./);
  assert.strictEqual('peerId' in disk(f.file).parkedRunner, false);
  const noRow = `\nparked: settings of runner runner-1 since ${disk(f.file).parkedRunner.at}: peer, hands, wire, setup, env, box, handEnv — no peer row was stored for runner-1, so naming it does not bring the settings back; ${DROP} deletes them`;
  assert.strictEqual(await f.runner(), `test runner of team: off — [agent:team runner <peer>] names one${noRow}`);
  assert.strictEqual(await f.runner('off'), `test runner of team is already off, so nothing is changed${noRow}`);
  f.peers = [R1, R2];
  for (const name of ['runner-1', 'runner-1 restore', 'runner-2', 'runner-2 restore']) {
    const [who] = name.split(' ');
    assert.strictEqual(await f.refused(name), `settings of runner runner-1 are parked, but it had no known peer row then, so it cannot be shown that ${who} is that runner; ${DROP} deletes them, and then naming ${who} starts fresh`);
  }
  assert.strictEqual(await f.runner('drop'), 'parked settings of runner runner-1 deleted from team.json: peer, hands, wire, setup, env, box, handEnv');
  assert.strictEqual(await f.runner('runner-1'), `test runner of team set to runner-1, hands full — ${OFFLINE}`);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', wire: 'push', hands: 'full' });
});

test('6: a pull runner comes back only by the word restore under its own name', async () => {
  const f = mkFixture({ extra: { testRunner: PULL }, dialed: DIALED });
  assert.match(await f.runner('off'), /\. \[agent:team runner laptop restore\] brings them back, with delegation off\. /);
  assert.strictEqual(await f.refused('laptop'), 'settings of pull runner laptop are parked; a runner that dials in is known by its name only, so naming it does not bring them back:'
    + ` [agent:team runner laptop restore] does; ${DROP} deletes them, and then naming laptop starts fresh`);
  const other = `settings of pull runner laptop are parked and tower is not that runner; [agent:team runner laptop restore] restores them, or ${DROP} deletes them, and then name tower`;
  assert.strictEqual(await f.refused('tower'), other);
  assert.strictEqual(await f.refused('tower restore'), other);
  const said = await f.runner('laptop restore');
  assert.match(said, /^test runner of team set to laptop, wire pull, hands off — /);
  assert.match(said, / Matched by name only\.$/);
  assert.deepStrictEqual(disk(f.file).testRunner, { ...PULL, hands: 'off' });
});

test('6: nothing is restored across wires, with or without the word', async () => {
  const pull = mkFixture({ extra: { testRunner: PULL }, dialed: DIALED });
  await pull.runner('off');
  pull.peers = [LAPTOP_ROW];
  const push = mkFixture({ extra: { testRunner: { ...PUSH, peer: 'laptop' } }, peers: [LAPTOP_ROW], dialed: DIALED });
  await push.runner('off');
  push.peers = [];
  for (const words of ['laptop', 'laptop restore']) {
    assert.strictEqual(await pull.refused(words), `settings of pull runner laptop are parked and the laptop named here is not that runner: those settings are of a pull runner and this one is push; ${DROP} deletes them, and then naming laptop starts fresh`);
    assert.strictEqual(await push.refused(words), `settings of runner laptop are parked and the laptop named here is not that runner: those settings are of a push runner and this one is pull; ${DROP} deletes them, and then naming laptop starts fresh`);
  }
});

for (const [name, over, fault] of [
  ['an unknown key', { zqUnknown: CANARY_ENV }, 'unknown key zqUnknown'],
  ['a bad setup', { setup: { ...SETUP, run: 5 } }, 'key setup'],
  ['too many env names in all', { env: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`K_${i}`, 'v'])) }, 'key handEnv'],
]) {
  test(`7: parked settings the validator refuses are not restored and the reply names the key: ${name}`, async () => {
    const f = mkFixture({ extra: { testRunner: { ...PUSH, ...over } } });
    await quietly(async () => {
      assert.strictEqual('testRunner' in f.team(), false, 'ENTER: the live block is dropped as invalid');
      assert.match(await f.runner('off'), /The block was ignored as invalid; it is parked as it stood and will not come back until corrected in team\.json \(parkedRunner\)\./);
      assert.strictEqual(await f.refused('runner-1'), `the parked settings are not valid (${fault}), so nothing is restored: correct parkedRunner in team.json, or ${DROP} deletes them`);
      assert.strictEqual('testRunner' in disk(f.file), false);
    });
  });
}

const CORRECT = /The block was ignored as invalid; it is parked as it stood and will not come back until corrected in team\.json \(parkedRunner\)\. /;
const NO_ROW = /\. No peer row was stored for runner-1, so naming it does not bring the settings back\. /;
const BARE_FAULT = /: peer, hands, wire, setup, env, box, handEnv, 1 unknown key — the block is not valid, so a restore is refused until it is corrected in team\.json \(parkedRunner\); \[agent:team runner drop\] deletes them/;
const BARE_NO_ROW = /: peer, hands, wire, setup, env, box, handEnv, 1 unknown key — no peer row was stored for runner-1, so naming it does not bring the settings back; \[agent:team runner drop\] deletes them/;
for (const [name, block, peers, dialed, sentence, naming, restores, bare] of [
  ['bad hands, row known', { ...PUSH, hands: 'most' }, [R1], [], /\. Naming runner-1 again brings them back, with delegation off\. /, 'runner-1', true],
  ['unknown key, row known', { ...PUSH, zqUnknown: 1 }, [R1], [], CORRECT, 'runner-1', false, BARE_FAULT],
  ['bad hands, no row', { ...PUSH, hands: 'most' }, [], [], NO_ROW, 'runner-1', false],
  ['unknown key, no row', { ...PUSH, zqUnknown: 1 }, [], [], NO_ROW, 'runner-1', false, BARE_NO_ROW],
  ['bad hands, pull', { ...PULL, hands: 'most' }, [], DIALED, /\. \[agent:team runner laptop restore\] brings them back, with delegation off\. /, 'laptop restore', true],
  ['unknown key, pull', { ...PULL, zqUnknown: 1 }, [], DIALED, CORRECT, 'laptop restore', false, BARE_FAULT],
]) {
  test(`7: the off reply says what a following naming does: ${name}`, async () => {
    const f = mkFixture({ extra: { testRunner: block }, peers, dialed });
    await quietly(async () => {
      assert.strictEqual('testRunner' in f.team(), false, 'ENTER: the live block is dropped as invalid');
      assert.match(await f.runner('off'), sentence);
      if (bare) {
        for (const said of [await f.runner(), await f.runner('off')]) {
          assert.match(said, bare);
          assert.doesNotMatch(said, /brings them back/);
        }
      }
      f.peers = [R1];
      if (restores) {
        assert.match(await f.runner(naming), /restored from its parked settings: /);
        assert.strictEqual(disk(f.file).testRunner.hands, 'off');
      } else {
        await f.refused(naming);
      }
    });
  });
}

const SHAPE = { gen: '0a1b2c3d', peer: 'runner-1', wire: 'push', peerId: 'row-1', at: '2026-01-02T03:04:05.678Z', block: PUSH };
for (const [name, entry] of [
  ['no block', { ...SHAPE, block: undefined }], ['no generation', { ...SHAPE, gen: undefined }], ['a peer name with a newline', { ...SHAPE, peer: 'a\nb' }],
  ['an unknown wire', { ...SHAPE, wire: 'both' }], ['a time that is not one', { ...SHAPE, at: 'January 1 2026 (zq)' }], ['a list', [SHAPE]],
]) {
  test(`7: a parkedRunner of the wrong shape is marked invalid, refused at a naming and dropped by drop: ${name}`, async () => {
    const f = mkFixture({ extra: { parkedRunner: entry } });
    const { warned } = await quietly(async () => {
      const team = f.team();
      assert.deepStrictEqual(team.runnerParked, { invalid: true });
      assert.deepStrictEqual(team.droppedFields, [{ role: null, field: 'parkedRunner', status: 'invalid', remedy: null }]);
      assert.strictEqual(await f.refused('runner-1'), `parkedRunner in team.json is not the entry that off writes, so no settings can be restored from it: correct it there, or ${DROP} deletes it`);
      assert.match(await f.runner(), /\nparked: parkedRunner in team\.json is not the entry that off writes/);
      assert.strictEqual(await f.runner('drop'), 'the invalid parkedRunner entry of team is deleted from team.json');
    });
    assert.deepStrictEqual(warned, [`team "team": parkedRunner is invalid; no runner settings can be restored from it (${f.file})`]);
    assert.deepStrictEqual(disk(f.file), { root: f.root, lead: 'lead', roles: ROLES, version: 3 });
  });
}

test('7: an entry corrected since the caller read it as invalid is not dropped', async () => {
  const f = mkFixture({ extra: { parkedRunner: SHAPE } });
  const before = bytes(f.file);
  assert.throws(() => f.tm.dropTeamParkedRunner('team', { invalid: true }), /the parked settings changed meanwhile, so nothing is written/);
  assert.strictEqual(bytes(f.file), before);
});

test('8: live and parked settings together are never merged and never overwritten', async () => {
  const f = mkFixture({ extra: { testRunner: { peer: 'runner-1', wire: 'push', hands: 'all' }, parkedRunner: SHAPE } });
  assert.deepStrictEqual(f.team().testRunner, { peer: 'runner-1', wire: 'push', hands: 'all', gate: 'off' }, 'the live block is the one that loads');
  assert.strictEqual(await f.refused('off'), `a test runner is set and settings of runner runner-1 are parked beside it, and parked settings are never overwritten, so nothing is changed: ${DROP} deletes the parked ones, then off parks the live ones`);
  assert.strictEqual(await f.refused('runner-1 restore'), 'a test runner is set (runner-1) for team, and nothing is restored over it');
  const entry = JSON.stringify(disk(f.file).parkedRunner);
  const kept = `\nThe parked settings of runner runner-1 remain untouched; ${DROP} deletes them.`;
  assert.strictEqual(await f.runner('runner-2'), `test runner of team set to runner-2, hands all — ${OFFLINE}${kept}`);
  f.dialed = DIALED;
  const pulled = await f.runner('laptop');
  assert.ok(pulled.startsWith('test runner of team set to laptop, wire pull, hands all — ') && pulled.endsWith(kept), pulled);
  assert.deepStrictEqual([disk(f.file).testRunner, JSON.stringify(disk(f.file).parkedRunner)], [{ peer: 'laptop', wire: 'pull', hands: 'all' }, entry]);
  assert.match(await f.runner(), /\nparked: settings of runner runner-1 since 2026-01-02T03:04:05\.678Z: peer, hands, wire, setup, env, box, handEnv — a runner is set, so they stay parked; /);
  const live = JSON.stringify(disk(f.file).testRunner);
  assert.strictEqual(await f.runner('drop'), 'parked settings of runner runner-1 deleted from team.json: peer, hands, wire, setup, env, box, handEnv; the test runner laptop is unchanged');
  assert.deepStrictEqual(['parkedRunner' in disk(f.file), JSON.stringify(disk(f.file).testRunner)], [false, live]);
});

test('9: no parked value reaches the loaded team, a home run or the copy in the team\'s box', async () => {
  const f = mkFixture({ extra: { maxHands: 2, testRunner: PUSH } });
  assert.deepStrictEqual(localPhaseEnv(f.team().testRunner, 'hand'), { ZQ_NAME: CANARY_ENV, ZQ_HAND: CANARY_HAND }, 'ENTER: the live block feeds a home run');
  await f.runner('off');
  const { parkedRunner } = disk(f.file);
  const team = f.team();
  assert.deepStrictEqual(team.runnerParked, { gen: parkedRunner.gen, peer: 'runner-1', wire: 'push', at: parkedRunner.at, rowStored: true, keys: ['peer', 'hands', 'wire', 'setup', 'env', 'box', 'handEnv'], unknown: 0, fault: false });
  assert.deepStrictEqual(localPhaseEnv(team.testRunner, 'hand'), {});
  const state = mkTmpRoot('clodex-park-box-');
  f.m._shipTeamIntoBox(team, { stateDir: () => state, translateHostPath: () => ({ container: '/work' }) });
  const shipped = path.join(state, 'dot', 'teams', 'team', 'team.json');
  assert.deepStrictEqual(disk(shipped), { root: '/work', lead: 'lead', roles: ROLES, version: 3, maxHands: 2, linkPaths: ['pkg/node_modules'] });
  assert.ok(CANARIES.every((c) => bytes(f.file).includes(c)), 'ENTER: the values are in the file');
  for (const c of CANARIES) assert.deepStrictEqual([JSON.stringify(team).includes(c), bytes(shipped).includes(c)], [false, false], 'a parked value left the file');
});

test('9: a team with nothing parked has no runnerParked key', () => {
  assert.strictEqual('runnerParked' in mkFixture({ extra: { testRunner: PUSH } }).team(), false);
});

test('10: no reply and no log line of park, restore, drop or a refusal holds a parked value', async () => {
  const f = mkFixture({ extra: { testRunner: PUSH }, dialed: DIALED });
  await f.runner('off');
  const a = disk(f.file).parkedRunner.gen;
  await f.runner('off');
  await f.runner();
  await f.refused('runner-2');
  await f.refused('laptop restore');
  await f.runner('runner-1');
  await f.refused('runner-1 restore');
  await f.runner('off');
  const b = disk(f.file).parkedRunner.gen;
  await f.runner('drop');
  await f.refused('drop');
  f.write({ ...disk(f.file), testRunner: PULL });
  await f.runner('off');
  await f.refused('laptop');
  await f.runner('laptop restore');
  f.write({ ...disk(f.file), testRunner: { ...PUSH, zqUnknown: CANARY_ENV } });
  await quietly(async () => { await f.runner('off'); await f.refused('runner-1'); });
  const lines = f.logged.filter((l) => /\bparked\b|\brestored\b|\bdropped\b/.test(l));
  const KEYS = 'peer, hands, wire, setup, env, box, handEnv';
  assert.deepStrictEqual(lines.slice(0, 4), [
    `team team team: lead parked the settings of runner runner-1 (${KEYS}; generation ${a})`,
    `team team team: lead restored the settings of runner runner-1 as runner-1 (${KEYS}; generation ${a})`,
    `team team team: lead parked the settings of runner runner-1 (${KEYS}; generation ${b})`,
    `team team team: lead dropped the settings of runner runner-1 (${KEYS}; generation ${b})`,
  ]);
  assert.deepStrictEqual([f.said.filter((s) => /restored from its parked settings/.test(s)).length, f.said.filter((s) => /error: /.test(s)).length], [2, 6], 'ENTER: the replies hold both restores and the refusals');
  const all = [...f.said, ...f.logged].join('\n');
  for (const c of [...CANARIES, 'zq-lock', 'ZQ_NAME', 'ZQ_HAND']) assert.strictEqual(all.includes(c), false, 'a parked value was printed');
});

test('10: the Team dialog path parks and restores through the verb and is logged as the operator', async () => {
  const f = mkFixture({ extra: { testRunner: PUSH } });
  const handlers = new Map();
  registerIpcHandlers({ handle: (ch, fn) => handlers.set(ch, fn), on: () => {}, log: { info() {}, warn() {}, error() {}, debug() {} }, loadManifest: f.tm.loadManifest, manager: f.m });
  const set = (patch) => handlers.get('team:setRunner')(null, 'team', patch);
  assert.strictEqual((await set({ peer: '' })).ok, true);
  assert.deepStrictEqual(await set({ peer: 'runner-2' }), { ok: false, error: `settings of runner runner-1 are parked and runner-2 is not that runner; name runner-1 (by the name its peer row has now) to restore them, or ${DROP} deletes them, and then name runner-2` });
  assert.strictEqual((await set({ peer: 'runner-1' })).ok, true);
  assert.deepStrictEqual(disk(f.file).testRunner, { ...PUSH, hands: 'off' });
  assert.deepStrictEqual(f.logged.map((l) => /^team team team: (\S+ \S+) the settings/.exec(l)).filter(Boolean).map((x) => x[1]), ['operator parked', 'operator restored']);
});

test('11: drop deletes the parked settings only and refuses when there are none', async () => {
  const f = mkFixture({ extra: { maxHands: 2 } });
  assert.strictEqual(await f.refused('drop'), 'no runner settings are parked for team, so nothing is deleted');
  f.write({ ...disk(f.file), parkedRunner: SHAPE });
  await f.runner('drop');
  assert.deepStrictEqual(disk(f.file), { root: f.root, lead: 'lead', roles: ROLES, version: 3, maxHands: 2 });
});

test('11: a drop or a restore that saw another generation is refused', async () => {
  const f = mkFixture({ extra: { testRunner: PUSH } });
  await f.runner('off');
  const a = disk(f.file).parkedRunner.gen;
  await f.runner('runner-1');
  await f.runner('off');
  const before = bytes(f.file);
  const b = disk(f.file).parkedRunner.gen;
  assert.notStrictEqual(a, b);
  const stale = { message: 'the parked settings changed meanwhile, so nothing is written: read [agent:team runner] and repeat' };
  assert.throws(() => f.tm.dropTeamParkedRunner('team', { gen: a }), stale);
  assert.throws(() => f.tm.restoreTeamTestRunner('team', { gen: a, peer: 'runner-1', wire: 'push', peerId: 'row-1', byName: true }), stale);
  assert.strictEqual(bytes(f.file), before);
  f.tm.dropTeamParkedRunner('team', { gen: b });
  assert.throws(() => f.tm.dropTeamParkedRunner('team', { gen: b }), /no runner settings are parked, so nothing is deleted/);
});

test('11: a live block written after the caller looked is not overwritten by a restore, and a changed peer is parked with no row id', () => {
  const f = mkFixture({ extra: { testRunner: { peer: 'runner-2' }, parkedRunner: SHAPE } });
  const before = bytes(f.file);
  assert.throws(() => f.tm.restoreTeamTestRunner('team', { gen: SHAPE.gen, peer: 'runner-1', wire: 'push', peerId: 'row-1' }), /a test runner was set meanwhile and nothing is restored over it/);
  assert.strictEqual(bytes(f.file), before);
  const g = mkFixture({ extra: { testRunner: { peer: 'runner-2' } } });
  assert.strictEqual(g.tm.parkTeamTestRunner('team', { peer: 'runner-1', peerId: 'row-1' }).rowKnown, false);
  assert.strictEqual('peerId' in disk(g.file).parkedRunner, false);
});

test('12: a park copies the link folders and cancels the box runs, once', async () => {
  const f = mkFixture({ extra: { linkPaths: ['web/node_modules'], testRunner: PUSH } });
  const calls = [];
  f.m._cancelBoxRuns = (team, cause) => { calls.push(cause); return 0; };
  f.m._reverifyBoxHeld = (team, cause) => { calls.push(`reverify ${cause}`); return 0; };
  await f.runner('off');
  assert.deepStrictEqual(disk(f.file).linkPaths, ['web/node_modules', 'pkg/node_modules']);
  await f.runner('off');
  assert.deepStrictEqual(calls, ['runner-off', 'reverify runner-off']);
});

test('12: off with neither a live nor a parked block writes nothing', async () => {
  const f = mkFixture();
  const before = bytes(f.file);
  assert.strictEqual(await f.runner('off'), 'test runner of team is already off and no settings are parked');
  assert.strictEqual(bytes(f.file), before);
});

test('13: other setters keep the parked entry as it is', () => {
  const f = mkFixture({ extra: { parkedRunner: { ...SHAPE, zqLater: [1, { a: 2 }] } } });
  const entry = JSON.stringify(disk(f.file).parkedRunner);
  f.tm.setTeamTrunk('team', 'trunk-x');
  f.tm.setTeamMergeLane('team', 'candidate');
  const now = disk(f.file);
  assert.deepStrictEqual([now.trunk, now.mergeLane, JSON.stringify(now.parkedRunner)], ['trunk-x', 'candidate', entry]);
});

test('14: restore with nothing parked is refused and writes nothing', async () => {
  const f = mkFixture({ dialed: DIALED });
  assert.strictEqual(await f.refused('runner-1 restore'), 'no runner settings are parked for team, so there is nothing to restore — [agent:team runner runner-1] names it');
  assert.strictEqual(await f.refused('laptop restore'), 'no runner settings are parked for team, so there is nothing to restore — [agent:team runner laptop] names it');
});

test('_runnerParkIdentity takes the row id for a push block only', () => {
  const rows = [
    [{ peer: 'runner-1' }, { peer: 'runner-1', peerId: 'row-1' }],
    [{ peer: 'gone-1', wire: 'push' }, { peer: 'gone-1', peerId: null }],
    [{ peer: 'runner-1', wire: 'pull' }, { peer: 'runner-1', peerId: null }],
    [{ peer: 'a b' }, { peer: null, peerId: null }],
  ];
  for (const [testRunner, want] of rows) {
    const f = mkFixture({ extra: { testRunner } });
    assert.deepStrictEqual(f.m._runnerParkIdentity({ file: f.file }), want);
  }
});

test('the word restore is read after a peer name only', () => {
  const words = (s) => { const i = registry.parseWithRegistry(`[agent:team runner ${s}]`); return [i.value, i.target, i.restore]; };
  assert.deepStrictEqual(['laptop restore', 'laptop', 'drop', 'drop restore', 'off restore', 'add restore', 'laptop other'].map(words), [
    ['laptop', undefined, true], ['laptop', undefined, undefined], ['drop', undefined, undefined], ['drop', undefined, undefined],
    ['off', undefined, undefined], ['add', 'restore', undefined], ['laptop', undefined, undefined],
  ]);
});

test('the engine hands the three functions to the session manager', () => {
  const tmp = mkTmpRoot('clodex-park-engine-');
  createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') }, log: { info() {}, warn() {}, error() {}, debug() {} } });
  assert.strictEqual(engineDeps.length, 1, 'ENTER: the engine built one session manager');
  assert.deepStrictEqual(['parkTeamTestRunner', 'restoreTeamTestRunner', 'dropTeamParkedRunner'].map((k) => typeof engineDeps[0][k]), ['function', 'function', 'function']);
});
