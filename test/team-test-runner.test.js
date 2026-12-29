'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createTeamManifest, normalizeTestRunner } = require('../team-manifest');
const { createSessionManager } = require('../session-manager');
const { intentEnabled } = require('../intent-catalog');
const registry = require('../intent-registry');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSuiteClient } = require('../suite-client');
const { runnerStateLine } = require('../renderer/lib/team-runner-row');

function compareClient(home, records) {
  const compareFile = path.join(home, 'logs', 'suite-compare.jsonl');
  fs.mkdirSync(path.dirname(compareFile), { recursive: true });
  fs.writeFileSync(compareFile, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return createSuiteClient({ getPeerManager: () => null, compareFile });
}

const INVALID = [{ role: null, field: 'testRunner', status: 'invalid', remedy: null }];

function mkHome(manifestExtra = {}) {
  const home = mkTmpRoot('clodex-runner-home-');
  const root = mkTmpRoot('clodex-runner-root-');
  const dir = path.join(home, 'teams', 'team');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'team.json');
  fs.writeFileSync(file, JSON.stringify({
    root, lead: 'lead',
    roles: { lead: { brief: 'the lead' }, hand: { brief: 'the hand', dispatch: 'worktree' } },
    ...manifestExtra,
  }));
  const tm = createTeamManifest({ fs, clodexHome: home });
  return { home, root, file, tm };
}

const disk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const keys = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const envOf = (n) => Object.fromEntries(keys(n, 'K_').map((k) => [k, 'v']));
const SETUP = { run: 'npm ci', key: ['package-lock.json'], paths: ['node_modules'] };

const ACCEPT_ROWS = [
  ['peer only', { peer: 'runner-1' }, { peer: 'runner-1', hands: 'off', gate: 'off' }],
  ['box true', { peer: 'r', gate: 'shadow', box: true }, { peer: 'r', hands: 'off', gate: 'shadow', box: true }],
  ['box false', { peer: 'r', box: false }, { peer: 'r', hands: 'off', gate: 'off', box: false }],
  ['wire push', { peer: 'r', wire: 'push' }, { peer: 'r', hands: 'off', gate: 'off', wire: 'push' }],
  ['wire pull with gate:shadow', { peer: 'laptop', wire: 'pull', gate: 'shadow' }, { peer: 'laptop', hands: 'off', gate: 'shadow', wire: 'pull' }],
  ['setup.run 2,000 chars', { peer: 'r', setup: { ...SETUP, run: 'x'.repeat(2000) } },
    { peer: 'r', hands: 'off', gate: 'off', setup: { ...SETUP, run: 'x'.repeat(2000) } }],
  ['16 keys, 8 paths', { peer: 'r', setup: { ...SETUP, key: keys(16, 'k'), paths: keys(8, 'p') } },
    { peer: 'r', hands: 'off', gate: 'off', setup: { ...SETUP, key: keys(16, 'k'), paths: keys(8, 'p') } }],
  ['timeoutMs 10,000', { peer: 'r', hands: 'full', setup: { ...SETUP, timeoutMs: 10000 } },
    { peer: 'r', hands: 'full', gate: 'off', setup: { ...SETUP, timeoutMs: 10000 } }],
  ['timeoutMs 1,800,000', { peer: 'r', hands: 'all', gate: 'shadow', setup: { ...SETUP, timeoutMs: 1800000 } },
    { peer: 'r', hands: 'all', gate: 'shadow', setup: { ...SETUP, timeoutMs: 1800000 } }],
  ['32 env keys, 1,000-char value', { peer: 'r', env: { ...envOf(31), LONG: 'v'.repeat(1000) } },
    { peer: 'r', hands: 'off', gate: 'off', env: { ...envOf(31), LONG: 'v'.repeat(1000) } }],
  ['..cache is a name, not a traversal', { peer: 'r', setup: { ...SETUP, paths: ['..cache'] } },
    { peer: 'r', hands: 'off', gate: 'off', setup: { ...SETUP, paths: ['..cache'] } }],
];

const REJECT_ROWS = [
  ['setup.run 2,001 chars', { peer: 'r', setup: { ...SETUP, run: 'x'.repeat(2001) } }],
  ['17 keys', { peer: 'r', setup: { ...SETUP, key: keys(17, 'k') } }],
  ['9 paths', { peer: 'r', setup: { ...SETUP, paths: keys(9, 'p') } }],
  ['a path with ..', { peer: 'r', setup: { ...SETUP, paths: ['a/../b'] } }],
  ['a key with ..', { peer: 'r', setup: { ...SETUP, key: ['../package-lock.json'] } }],
  ['timeoutMs 9,999', { peer: 'r', setup: { ...SETUP, timeoutMs: 9999 } }],
  ['timeoutMs 1,800,001', { peer: 'r', setup: { ...SETUP, timeoutMs: 1800001 } }],
  ['33 env keys', { peer: 'r', env: envOf(33) }],
  ['env name with a lowercase letter', { peer: 'r', env: { NODE_env: 'test' } }],
  ['1,001-char env value', { peer: 'r', env: { LONG: 'v'.repeat(1001) } }],
  ['unknown hands value', { peer: 'r', hands: 'some' }],
  ['unknown gate value', { peer: 'r', gate: 'maybe' }],
  ['unknown wire value', { peer: 'r', wire: 'dial' }],
  ['box a string', { peer: 'r', box: 'yes' }],
  ['peer failing the node-name grammar', { peer: 'bad name' }],
  ['dot-only peer', { peer: '..' }],
  ['no peer', { hands: 'full' }],
  ['unknown top-level key', { peer: 'r', extra: 1 }],
  ['unknown key inside setup', { peer: 'r', setup: { ...SETUP, extra: 1 } }],
];

for (const [name, input, want] of ACCEPT_ROWS) {
  test(`testRunner accepted: ${name}`, () => {
    assert.deepStrictEqual(normalizeTestRunner(input), want);
    const { tm } = mkHome({ testRunner: input });
    const team = tm.loadManifest('team');
    assert.deepStrictEqual(team.testRunner, want);
    assert.deepStrictEqual(team.droppedFields, []);
  });
}

for (const [name, input] of REJECT_ROWS) {
  test(`testRunner dropped whole and reported: ${name}`, () => {
    assert.strictEqual(normalizeTestRunner(input), null);
    const warns = [];
    const orig = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    let team;
    try {
      const { tm } = mkHome({ testRunner: input });
      team = tm.loadManifest('team');
    } finally {
      console.warn = orig;
    }
    assert.strictEqual('testRunner' in team, false);
    assert.deepStrictEqual(team.droppedFields, name === 'unknown top-level key' ? [{ ...INVALID[0], unknownKey: 'extra' }] : INVALID);
    assert.strictEqual(warns.length, 1);
    assert.match(warns[0], /testRunner is invalid and ignored as a whole/);
  });
}

const HAND_WRITTEN = {
  peer: 'runner-1', hands: 'off',
  setup: { run: 'npm ci && npx electron-rebuild', key: ['package-lock.json', 'package.json'], paths: ['node_modules'], timeoutMs: 600000 },
  env: { NODE_ENV: 'test', LANG: 'C.UTF-8' },
};

test('setTeamTestRunner patches one key and leaves a hand-written setup and env intact; null removes the field', () => {
  const { tm, file, root } = mkHome({ testRunner: HAND_WRITTEN });
  const roles = { lead: { brief: 'the lead' }, hand: { brief: 'the hand', dispatch: 'worktree' } };
  assert.deepStrictEqual(tm.loadManifest('team').testRunner, { ...HAND_WRITTEN, gate: 'off' }, 'ENTER: the hand-written setting loads');
  const m = tm.setTeamTestRunner('team', { hands: 'full' });
  assert.deepStrictEqual(m.testRunner.setup, HAND_WRITTEN.setup);
  assert.deepStrictEqual(m.testRunner.env, HAND_WRITTEN.env);
  assert.deepStrictEqual(disk(file), {
    root, lead: 'lead', roles, version: 3,
    testRunner: {
      peer: 'runner-1', hands: 'full',
      setup: { run: 'npm ci && npx electron-rebuild', key: ['package-lock.json', 'package.json'], paths: ['node_modules'], timeoutMs: 600000 },
      env: { NODE_ENV: 'test', LANG: 'C.UTF-8' },
    },
  });
  assert.throws(() => tm.setTeamTestRunner('team', { hands: 'bogus' }), /testRunner would be invalid after this patch/);
  assert.throws(() => tm.setTeamTestRunner('team', { env: {} }), /testRunner patch must name peer, hands, gate, wire, pool, fallback, runMs, handEnv, verifyEnv, mergeEnv, queueMs, exclusive, arch, lanes or shares, or be null for off \(/);
  assert.strictEqual(disk(file).testRunner.hands, 'full', 'a refused patch writes nothing');
  assert.strictEqual(tm.setTeamTestRunner('team', null).testRunner, undefined);
  assert.deepStrictEqual(disk(file), { root, lead: 'lead', roles, version: 3 });
});

function mkVerbFixture({ manifestExtra = {}, peers = [], reach = null, boxFor = null, compare = null, desk = null, shadow = null, run = null } = {}) {
  const { home, root, file, tm } = mkHome(manifestExtra);
  const reachCalls = [];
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
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    REGISTRY_DIR: home,
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    resolveTeam: (cwd) => (cwd && cwd.startsWith(root) ? tm.loadManifest('team') : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(root) ? root : null),
    teamsDir: path.join(home, 'teams'),
    refreshAppMenu: () => {},
    setTeamTestRunner: tm.setTeamTestRunner, parkTeamTestRunner: tm.parkTeamTestRunner, restoreTeamTestRunner: tm.restoreTeamTestRunner, dropTeamParkedRunner: tm.dropTeamParkedRunner,
    getPeerManager: () => ({ statuses: () => peers }),
    getSuiteDesk: () => desk,
    getSuiteClient: () => ({ reachable: async (id, wire, want) => { reachCalls.push(wire ? `${id}/${wire}` : id); return want && boxFor ? { ...reach, info: { ...reach.info, box: boxFor(want) } } : reach; }, ...(compare ? { tally: compareClient(home, compare).tally, decideTally: compareClient(home, compare).decideTally } : {}), ...(shadow ? { shadow } : {}), ...(run ? { run } : {}) }),
  };
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  const injected = [];
  m._injectText = (s, text) => { injected.push(text); };
  m._broadcast = () => {};
  m._sendToSession = () => {};
  const seat = (name) => {
    if (!m.sessions.has(name)) m.sessions.set(name, { name, type: 'claude', agentType: 'claude', cwd: root, pty: { pid: 1 }, activityState: 'idle' });
    return m.sessions.get(name);
  };
  const verb = async (who, line) => {
    injected.length = 0;
    await m._handleTeam(seat(who), registry.parseWithRegistry(line));
    return injected.slice();
  };
  return { verb, file, reachCalls, m, tm, home };
}

const SUITE_PEER = { id: 'p1', label: 'runner-1', online: true, caps: ['peer', 'suite'] };
const PLAIN_PEER = { id: 'p3', label: 'plain-1', online: true, caps: ['peer', 'dm'] };
const OFFLINE_PEER = { id: 'p2', label: 'runner-2', online: false, caps: [] };
const INFO = {
  ok: true,
  info: {
    queue: { running: 'job-a', queued: ['job-b', 'job-c'] },
    env: { runner: 'box-1', platform: 'linux', arch: 'arm64', node: 'v22.11.0', envKey: '0123456789ab' },
  },
};

test('_handleTeamRunner: [agent:team runner] with no setting shows off and how to name one', async () => {
  const f = mkVerbFixture();
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: off — [agent:team runner <peer>] names one']);
});

const UNKNOWN_ROWS = [
  ['a plain key is named', ['extra'], 'extra'],
  ['a key holding a newline is not printed', ['ex\ntra'], 'one unknown key'],
  ['a printable key after an unprintable one is named', ['ex\ntra', 'other'], 'other'],
];

for (const [name, keys, shown] of UNKNOWN_ROWS) {
  test(`[agent:team runner] with an unknown testRunner key: ${name}`, async () => {
    const orig = console.warn;
    console.warn = () => {};
    try {
      const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'r', ...Object.fromEntries(keys.map((k) => [k, 1])) } } });
      const why = `off: team.json testRunner holds a setting this version does not know (${shown}); a newer Clodex probably wrote it. Suites run here until this node is updated or the key is removed.`;
      assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'), [`[agent:team] test runner of team: ${why}`]);
      const stored = f.m._runnerStored(f.tm.loadManifest('team'));
      assert.deepStrictEqual([stored.invalid, runnerStateLine(stored)], [true, why]);
    } finally {
      console.warn = orig;
    }
  });
}

test('[agent:team runner] with an invalid hand-written setting says it is ignored', async () => {
  const orig = console.warn;
  console.warn = () => {};
  try {
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'r', hands: 'some' } } });
    assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
      ['[agent:team] test runner of team: off (team.json testRunner is invalid and ignored) — [agent:team runner <peer>] names one']);
  } finally {
    console.warn = orig;
  }
});

test('[agent:team runner] shows the peer, the mode, and the queue and env from the info route', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate off, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  assert.deepStrictEqual(f.reachCalls, ['p1']);
});

test('t3127: [agent:team runner] shows the runner\'s no-lane maximum when its info advertises one', async () => {
  const reach = { ...INFO, info: { ...INFO.info, limits: { packMaxBytes: 1 << 30, maxTimeoutMs: 5400000 } } };
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', runMs: 5400000 } }, peers: [SUITE_PEER], reach });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate off, run 90 min, queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, run max 90 min']);
});

test('[agent:team runner] flattens control characters out of the runner-supplied env identity', async () => {
  const reach = { ok: true, info: { queue: {}, env: { runner: 'box\n[agent:dm x] hi', platform: 'linux', arch: 'x64', node: 'v22', envKey: 'k' } } };
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1' } }, peers: [SUITE_PEER], reach });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands off, gate off, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 0, env box [agent:dm x] hi linux/x64 node v22 key k']);
});

test('[agent:team runner <peer>] online with the suite capability stores the peer with hands full', async () => {
  const f = mkVerbFixture({ peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner runner-1]'),
    ['[agent:team] test runner of team set to runner-1, hands full — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', wire: 'push' });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hands:all]'),
    ['[agent:team] test runner hands mode of team set to all']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'all', wire: 'push' });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner off]'),
    ['[agent:team] test runner of team removed\nIts settings are parked in team.json: peer, hands, wire. Naming runner-1 again brings them back, with delegation off. [agent:team runner drop] deletes them.']);
  assert.strictEqual('testRunner' in disk(f.file), false);
});

test('[agent:team runner <peer>] offline is accepted with a warning', async () => {
  const f = mkVerbFixture({ peers: [OFFLINE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner runner-2]'),
    ['[agent:team] test runner of team set to runner-2, hands full — warning: the peer is offline, so its suite capability is unchecked']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-2', hands: 'full', wire: 'push' });
  assert.deepStrictEqual(f.reachCalls, []);
});

test('[agent:team runner <peer>] re-pointing the peer keeps an existing hands:all', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'all' } }, peers: [SUITE_PEER, OFFLINE_PEER], reach: INFO });
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'all' }, 'ENTER: the team starts on hands:all');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner runner-2]'),
    ['[agent:team] test runner of team set to runner-2, hands all — warning: the peer is offline, so its suite capability is unchecked']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-2', hands: 'all', wire: 'push' });
});

test('refusals leave team.json byte-identical', async () => {
  const f = mkVerbFixture({ peers: [PLAIN_PEER, SUITE_PEER], reach: INFO });
  const before = fs.readFileSync(f.file, 'utf8');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner plain-1]'),
    ['[agent:team] error: peer plain-1 is online but does not advertise the suite capability — the runner node needs CLODEX_SUITE_RUNNER=1']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hands:full]'),
    ['[agent:team] error: no test runner is set — name one first with [agent:team runner <peer>]']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:shadow]'),
    ['[agent:team] error: no test runner is set — name one first with [agent:team runner <peer>]']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner nobody]'),
    ['[agent:team] error: "nobody" is not a known peer and no node by that name has dialed in — add it as a peer first']);
  assert.deepStrictEqual(await f.verb('team-hand-1', '[agent:team runner runner-1]'),
    ['[agent:team] error: only the team lead (lead) can edit team metadata']);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before);
});

test('t2338: gate:on without a box definition and an unknown gate value are refused with a runner set, and the stored setting is unchanged', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  const before = fs.readFileSync(f.file, 'utf8');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:on]'),
    ['[agent:team] error: gate:on needs a box definition — only a container result can decide the gate; set one with [agent:team box set] first']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:maybe]'),
    ['[agent:team] error: gate must be one of off | shadow | on, not "maybe"']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hands:most]'),
    ['[agent:team] error: hands must be one of off | full | all, not "most"']);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before);
});

test('t2264: gate:shadow and gate:off set the gate key and keep the rest', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:shadow]'),
    ['[agent:team] test runner gate mode of team set to shadow']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', gate: 'shadow' });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:off]'),
    ['[agent:team] test runner gate mode of team set to off']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', gate: 'off' });
});

test('t2338: gate:on with a box definition is stored and keeps the rest', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  require('../team-box').writeBox(path.dirname(f.file), 'FROM node:24-bookworm\n');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:on]'),
    ['[agent:team] test runner gate mode of team set to on']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', gate: 'on' });
});

test('t2338: [agent:team runner] under gate:on counts box-decided runs and home fallbacks by reason', async () => {
  const on = (decidedBy, fallback) => ({ team: 'team', kind: 'verify', ticket: 't1', agree: null, decidedBy, fallback });
  const f = mkVerbFixture({
    manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'on' } }, peers: [SUITE_PEER], reach: INFO,
    compare: [on('box', null), on('home', 'queue budget'), on('box', null), on('home', 'runner unreachable'), on('box', null), cmp('0123456789ab', true, [], [])],
  });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'), [
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab; gate runs: 3 decided by the box, 2 fell back to home (queue budget 1, runner unreachable 1)',
  ]);
});

const HELD_TALLY_ROWS = [
  ['no holds', [],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab; gate runs: 3 decided by the box, 2 fell back to home (queue budget 1, runner unreachable 1)'],
  ['2 holds of one reason', ['no share', 'no share'],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab; gate runs: 3 decided by the box, 2 fell back to home (queue budget 1, runner unreachable 1), 2 held (no share 2)'],
  ['3 holds across two reasons', ['runner unreachable', 'no share', 'runner unreachable'],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab; gate runs: 3 decided by the box, 2 fell back to home (queue budget 1, runner unreachable 1), 3 held (runner unreachable 2, no share 1)'],
];

for (const [label, holds, line] of HELD_TALLY_ROWS) {
  test(`t2382: [agent:team runner] tally with ${label} counts held rows apart from box and home rows`, async () => {
    const on = (decidedBy, fallback) => ({ team: 'team', kind: 'verify', ticket: 't1', agree: null, decidedBy, fallback });
    const held = (fallback) => ({ team: 'team', kind: 'verify', ticket: 't2', agree: null, decidedBy: null, held: true, fallback, envKey: '0123456789ab' });
    const rows = [on('box', null), on('home', 'queue budget'), on('box', null), on('home', 'runner unreachable'), on('box', null), cmp('0123456789ab', true, [], [])];
    holds.forEach((h, i) => rows.splice(1 + i * 2, 0, held(h)));
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'on' } }, peers: [SUITE_PEER], reach: INFO, compare: rows });
    assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'), [line]);
  });
}

test('t2382: [agent:team runner off] re-enters every ticket held at verify: box on the home suite and names how many; with none the reply names no ticket', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: HOLD_ON } });
  const root = f.tm.loadManifest('team').root;
  const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
  const boxHold = { step: 'verify: box', at: 1, evidence: 'no share: x', recovery: 'box', code: 'no-share', class: 'deterministic' };
  const row = (id, hold) => ({ id, state: 'done', loopStep: 'verify', title: id, spec: 's', assignee: 'hand', verifyHold: hold });
  store.save(root, [row('t1', boxHold), row('t2', { step: 'verify: diff', at: 1, evidence: 'e', recovery: 'infra' }), row('t3', boxHold)]);
  const loops = [];
  f.m._runTicketLoop = (team, id) => { loops.push([team.testRunner || null, id]); };
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner off]'),
    ['[agent:team] test runner of team removed — re-verifying 2 tickets held at "verify: box"\nIts settings are parked in team.json: peer, hands, gate, fallback. runner-1 is no known peer now, so naming it does not bring them back; they stay in team.json (parkedRunner). [agent:team runner drop] deletes them.']);
  assert.deepStrictEqual(loops, [[null, 't1'], [null, 't3']]);
  const after = store.load(root);
  assert.deepStrictEqual(after.map((t) => [t.id, t.verifyHold ? t.verifyHold.step : null]), [['t1', null], ['t2', 'verify: diff'], ['t3', null]]);
  assert.deepStrictEqual(after[0].events.map((e) => [e.kind, e.by, e.cause]), [['verify-release', 'ticket-loop', 'runner-off']]);
  const g = mkVerbFixture({ manifestExtra: { testRunner: HOLD_ON } });
  assert.deepStrictEqual(await g.verb('lead', '[agent:team runner off]'), ['[agent:team] test runner of team removed\nIts settings are parked in team.json: peer, hands, gate, fallback. runner-1 is no known peer now, so naming it does not bring them back; they stay in team.json (parkedRunner). [agent:team runner drop] deletes them.']);
});

const BOX_HOLD_END_ROWS = [
  ['task-verify', 'lead', 'task-verify', (f) => f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'verify', id: 't1', who: null, body: '' }), [null, undefined]],
  ['fallback-home', 'ticket-loop', 'fallback-home', (f) => f.verb('lead', '[agent:team runner fallback:home]'), [null, undefined]],
  ['gate-off', 'ticket-loop', 'gate-off', (f) => f.verb('lead', '[agent:team runner gate:shadow]'), [null, undefined]],
  ['runner-off', 'ticket-loop', 'runner-off', (f) => f.verb('lead', '[agent:team runner off]'), [null, undefined]],
  ['task-done', 'lead', 'task-done', (f) => f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'done', id: 't1', who: null, body: 'fixed' }), [null, undefined]],
  ['a non-box hold replacing it', null, null, (f) => f.m._stampVerifyHold(f.tm.loadManifest('team'), 't1', { step: 'verify: diff', at: 2, evidence: 'e', recovery: 'infra' }), ['verify: diff', undefined]],
  ['a cancel, refused on a held done ticket', null, null, (f) => f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub: 'cancel', id: 't1', who: null, body: 'drop it' }), ['verify: box', 'no share']],
];

for (const [label, by, cause, act, [step, reason]] of BOX_HOLD_END_ROWS) {
  test(`t2382: boxHoldReason is stamped with a verify: box hold and present exactly while it is held — ${label}`, async () => {
    const f = mkVerbFixture({ manifestExtra: { testRunner: HOLD_ON } });
    const root = f.tm.loadManifest('team').root;
    const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
    store.save(root, [{ id: 't1', state: 'done', loopStep: 'verify', title: 't1', spec: 's', assignee: 'hand', closedAt: 1 }]);
    f.m._stampVerifyHold(f.tm.loadManifest('team'), 't1', { step: 'verify: box', at: 1, evidence: 'no share: x', recovery: 'box', code: 'no-share', class: 'deterministic' });
    assert.deepStrictEqual([store.load(root)[0].verifyHold.step, store.load(root)[0].boxHoldReason], ['verify: box', 'no share'], 'ENTER: held with its reason');
    f.m._runTicketLoop = () => {};
    await f.verb('lead', '[agent:team runner]');
    await act(f);
    const [t] = store.load(root);
    assert.strictEqual(JSON.parse(fs.readFileSync(store.ticketsPath(root), 'utf8'))[0].boxHoldReason, reason, 'the file the tickets viewer reads directly agrees');
    assert.deepStrictEqual([t.verifyHold ? t.verifyHold.step : null, t.boxHoldReason], [step, reason]);
    assert.deepStrictEqual((t.events || []).filter((e) => e.kind === 'verify-release').map((e) => ({ ...e, at: typeof e.at })),
      by ? [{ at: 'number', kind: 'verify-release', by, cause }] : []);
  });
}

const RETRY_HOLD = { step: 'verify: box', at: 1, evidence: 'runner unreachable: gone', recovery: 'box', code: 'runner-unreachable', class: 'transient' };
const RETRY_STATE = { attempts: 1, nextAt: 2_000_000, lastEndedAt: 1_880_000, inFlight: false };
const task = (sub, body = '') => (f) => f.m._handleTask(f.m.sessions.get('lead'), { type: 'task', sub, id: 't1', who: null, body });
const BOX_RETRY_END_ROWS = [
  ['task-verify', 'done', task('verify'), undefined],
  ['task-done', 'done', task('done', 'fixed'), undefined],
  ['fallback-home', 'done', (f) => f.verb('lead', '[agent:team runner fallback:home]'), undefined],
  ['gate-off', 'done', (f) => f.verb('lead', '[agent:team runner gate:off]'), undefined],
  ['runner-off', 'done', (f) => f.verb('lead', '[agent:team runner off]'), undefined],
  ['accept', 'done', task('accept', 'ok'), undefined],
  ['reject', 'done', task('reject', 'redo it'), undefined],
  ['cancel', 'open', task('cancel', 'drop it'), undefined],
  ['nothing (control)', 'done', async () => {}, RETRY_STATE],
];

for (const [label, state, act, want] of BOX_RETRY_END_ROWS) {
  test(`t2383: boxRetry is removed when the hold ends by ${label}`, async () => {
    const f = mkVerbFixture({ manifestExtra: { testRunner: HOLD_ON } });
    const root = f.tm.loadManifest('team').root;
    const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
    const held = state === 'done' ? { loopStep: 'verify', verifyHold: RETRY_HOLD, boxHoldReason: 'runner unreachable', closedAt: 1 } : {};
    store.save(root, [{ id: 't1', state, title: 't1', spec: 's', assignee: 'hand', ...held, boxRetry: RETRY_STATE }]);
    assert.deepStrictEqual(store.load(root)[0].boxRetry, RETRY_STATE, 'ENTER: the row carries boxRetry');
    f.m._runTicketLoop = () => {};
    await f.verb('lead', '[agent:team runner]');
    await act(f);
    const [t] = store.load(root);
    if (label !== 'nothing (control)') assert.notDeepStrictEqual([t.state, t.loopStep, t.verifyHold, (t.events || []).length], [state, held.loopStep, held.verifyHold, 0], 'ENTER: the act changed the row');
    assert.deepStrictEqual(t.boxRetry, want);
  });
}

const BOX_RETRY_LOAD_ROWS = [
  ['well formed', { attempts: 2, nextAt: 5, lastEndedAt: 4, inFlight: true }, { attempts: 2, nextAt: 5, lastEndedAt: 4, inFlight: true }],
  ['extra keys', { attempts: 0, nextAt: 5, lastEndedAt: 4, inFlight: false, x: 1 }, { attempts: 0, nextAt: 5, lastEndedAt: 4, inFlight: false }],
  ['negative attempts', { attempts: -1, nextAt: 5, lastEndedAt: 4, inFlight: false }, undefined],
  ['string nextAt', { attempts: 0, nextAt: '5', lastEndedAt: 4, inFlight: false }, undefined],
  ['missing lastEndedAt', { attempts: 0, nextAt: 5, inFlight: false }, undefined],
  ['non-boolean inFlight', { attempts: 0, nextAt: 5, lastEndedAt: 4, inFlight: 1 }, undefined],
  ['an array', [], undefined],
  ['null', null, undefined],
  ['since and an unconfirmed job', { attempts: 1, nextAt: 5, lastEndedAt: 4, inFlight: false, since: 3, unconfirmed: { jobId: 'j1', peer: 'p1', wire: 'pull' } }, { attempts: 1, nextAt: 5, lastEndedAt: 4, inFlight: false, since: 3, unconfirmed: { jobId: 'j1', peer: 'p1', wire: 'pull' } }],
  ['a non-number since', { attempts: 1, nextAt: 5, lastEndedAt: 4, inFlight: false, since: '3' }, { attempts: 1, nextAt: 5, lastEndedAt: 4, inFlight: false }],
  ['a malformed unconfirmed job', { attempts: 1, nextAt: 5, lastEndedAt: 4, inFlight: false, unconfirmed: { jobId: 7 } }, undefined],
  ['t2472: a not-admitted reason, its told list and a refusal', { attempts: 1, nextAt: 5, lastEndedAt: 4, inFlight: false, notAdmitted: { reason: 'runner r not connected', at: 5 }, told: ['runner r not connected', 7], refused: 'runner refused the job: queue full' },
    { attempts: 1, nextAt: 5, lastEndedAt: 4, inFlight: false, notAdmitted: { reason: 'runner r not connected', at: 5 }, told: ['runner r not connected'], refused: 'runner refused the job: queue full' }],
  ['t2472: a queued run with its job', { attempts: 0, nextAt: 5, lastEndedAt: 4, inFlight: true, run: { state: 'queued', since: 6, runner: 'r', jobId: 'j1', peer: 'p1', wire: 'push', cancelAt: 9, x: 1 } },
    { attempts: 0, nextAt: 5, lastEndedAt: 4, inFlight: true, run: { state: 'queued', since: 6, runner: 'r', jobId: 'j1', peer: 'p1', wire: 'push', cancelAt: 9 } }],
  ['t2472: a malformed run and not-admitted are dropped, the retry kept', { attempts: 0, nextAt: 5, lastEndedAt: 4, inFlight: true, run: { state: 'done', since: 6, runner: 'r' }, notAdmitted: { reason: '' } },
    { attempts: 0, nextAt: 5, lastEndedAt: 4, inFlight: true }],
];

const BYPASS = { by: 'lead', reason: 'runner gone for a day', at: '2026-11-23T10:00:00.000Z', sha: 'a'.repeat(40) };
const HOME_BYPASS_END_ROWS = [
  ['task done', 'done', task('done', 'fixed'), undefined],
  ['reject', 'done', task('reject', 'redo it'), undefined],
  ['cancel', 'open', task('cancel', 'drop it'), undefined],
  ['accept', 'done', task('accept', 'ok'), undefined],
  ['task verify (another box-hold release)', 'done', task('verify'), undefined],
  ['fallback-home (another box-hold release)', 'done', (f) => f.verb('lead', '[agent:team runner fallback:home]'), undefined],
  ['runner-off (another box-hold release)', 'done', (f) => f.verb('lead', '[agent:team runner off]'), undefined],
  ['nothing (control)', 'done', async () => {}, { by: 'lead', reason: 'runner gone for a day', at: '2026-11-23T10:00:00.000Z', sha: 'a'.repeat(40) }],
];

for (const [label, state, act, want] of HOME_BYPASS_END_ROWS) {
  test(`t2384: homeBypass is removed by ${label}`, async () => {
    const f = mkVerbFixture({ manifestExtra: { testRunner: HOLD_ON } });
    const root = f.tm.loadManifest('team').root;
    const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
    const held = state === 'done' ? { loopStep: 'verify', verifyHold: RETRY_HOLD, boxHoldReason: 'runner unreachable', closedAt: 1 } : {};
    store.save(root, [{ id: 't1', state, title: 't1', spec: 's', assignee: 'hand', ...held, homeBypass: BYPASS }]);
    assert.deepStrictEqual(store.load(root)[0].homeBypass, BYPASS, 'ENTER: the row carries homeBypass');
    f.m._runTicketLoop = () => {};
    await f.verb('lead', '[agent:team runner]');
    await act(f);
    const [t] = store.load(root);
    if (label !== 'nothing (control)') assert.notDeepStrictEqual([t.state, t.loopStep, t.verifyHold, (t.events || []).length], [state, held.loopStep, held.verifyHold, 0], 'ENTER: the act changed the row');
    assert.deepStrictEqual(t.homeBypass, want);
  });
}

test('t2384: homeBypass is removed by a task done that re-enters a non-box hold', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: HOLD_ON } });
  const root = f.tm.loadManifest('team').root;
  const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
  store.save(root, [{ id: 't1', state: 'done', title: 't1', spec: 's', assignee: 'hand', loopStep: 'verify', closedAt: 1,
    verifyHold: { step: 'verify: merge-check', at: 1, evidence: 'e', recovery: 'infra' }, homeBypass: BYPASS }]);
  f.m._runTicketLoop = () => {};
  await f.verb('lead', '[agent:team runner]');
  await task('done', 'fixed')(f);
  const [t] = store.load(root);
  assert.strictEqual(t.report, 'fixed', 'ENTER: the done re-entered the hold');
  assert.strictEqual(t.homeBypass, undefined);
});

const BYPASS_TALLY_ROWS = [
  ['0 bypassed', 0,
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab; gate runs: 3 decided by the box, 2 fell back to home (queue budget 1, runner unreachable 1)'],
  ['2 bypassed', 2,
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab; gate runs: 3 decided by the box, 2 fell back to home (queue budget 1, runner unreachable 1), 2 bypassed'],
];

for (const [label, n, line] of BYPASS_TALLY_ROWS) {
  test(`t2384: [agent:team runner] tally with ${label} counts home verifies apart from the home fallbacks`, async () => {
    const on = (decidedBy, fallback) => ({ team: 'team', kind: 'verify', ticket: 't1', agree: null, decidedBy, fallback });
    const bypassed = { team: 'team', kind: 'verify', ticket: 't2', agree: null, decidedBy: 'home', bypass: true, fallback: 'no share', fallbackCode: 'no-share' };
    const rows = [on('box', null), on('home', 'queue budget'), on('box', null), on('home', 'runner unreachable'), on('box', null), cmp('0123456789ab', true, [], [])];
    for (let i = 0; i < n; i++) rows.splice(1 + i * 2, 0, bypassed);
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'on' } }, peers: [SUITE_PEER], reach: INFO, compare: rows });
    assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'), [line]);
  });
}

test('t2384: a bypass record in suiteProvenance survives load only in its exact shape and only on a home-decided run', () => {
  const f = mkVerbFixture({});
  const root = f.tm.loadManifest('team').root;
  const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
  const run = (over) => ({ at: 'x', decidedBy: 'home', outcome: 'pass', totals: null, treeHash: null, runner: null, jobId: null, definitionHash: null, image: null, fallback: 'no share', fallbackCode: 'no-share', fallbackClass: 'deterministic', ...over });
  store.save(root, [
    { id: 't1', state: 'done', suiteProvenance: { verify: run({ bypass: { ...BYPASS, extra: 1 } }), postMerge: null } },
    { id: 't2', state: 'done', suiteProvenance: { verify: run({ bypass: { ...BYPASS, reason: 7 } }), postMerge: null } },
    { id: 't3', state: 'done', suiteProvenance: { verify: run({ decidedBy: 'box', bypass: BYPASS }), postMerge: null } },
  ]);
  assert.deepStrictEqual(store.load(root).map((t) => t.suiteProvenance.verify.bypass), [
    { by: 'lead', reason: 'runner gone for a day', at: '2026-11-23T10:00:00.000Z', sha: 'a'.repeat(40) }, undefined, undefined,
  ]);
});

test('t2383: boxRetry is normalized on load and a malformed one is dropped', () => {
  const f = mkVerbFixture({});
  const root = f.tm.loadManifest('team').root;
  const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
  store.save(root, BOX_RETRY_LOAD_ROWS.map(([label, boxRetry]) => ({ id: label, state: 'done', boxRetry })));
  for (const read of [store.load(root), store.read(root)]) {
    assert.deepStrictEqual(read.map((t) => [t.id, t.boxRetry, 'boxRetry' in t]),
      BOX_RETRY_LOAD_ROWS.map(([label, , want]) => [label, want, want !== undefined]));
  }
});

test('t2382: boxHoldReason survives a store round trip beside its hold and is dropped from a ticket loaded without one', () => {
  const f = mkVerbFixture({});
  const root = f.tm.loadManifest('team').root;
  const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
  const hold = { step: 'verify: box', at: 1, evidence: 'no share: x', recovery: 'box', code: 'no-share', class: 'deterministic' };
  store.save(root, [{ id: 't1', state: 'done', verifyHold: hold, boxHoldReason: 'no share' }, { id: 't2', state: 'done', boxHoldReason: 'no share' }]);
  for (const read of [store.load(root), store.read(root)]) {
    assert.deepStrictEqual(read.map((t) => [t.id, t.boxHoldReason, 'boxHoldReason' in t]), [['t1', 'no share', true], ['t2', undefined, false]]);
  }
});

const cmp = (envKey, agree, localFailing, remoteFailing) => ({
  team: 'team', envKey, agree,
  local: { outcome: localFailing.length ? 'fail' : 'pass', failing: localFailing },
  remote: { outcome: remoteFailing.length ? 'fail' : 'pass', failing: remoteFailing },
});

test('t2264: [agent:team runner] under gate:shadow shows the tally for the current env key with a remote-only name seen twice', async () => {
  const f = mkVerbFixture({
    manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'shadow' } }, peers: [SUITE_PEER], reach: INFO,
    compare: [
      cmp('0123456789ab', true, [], []),
      cmp('0123456789ab', false, [], ['net binds']),
      cmp('0123456789ab', false, [], ['net binds']),
      cmp('old000000000', false, ['stale'], []),
    ],
  });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab'
      + '; comparisons under env 0123456789ab: 3 runs, outcome agreed 1, same counts 0; failed on one side only: net binds (remote only, 2x)']);
});

test('t2310: [agent:team runner] counts a not-sent row as skipped, not as disagree', async () => {
  const f = mkVerbFixture({
    manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'shadow' } }, peers: [SUITE_PEER], reach: INFO,
    compare: [
      cmp('0123456789ab', true, [], []),
      cmp('0123456789ab', false, [], ['net binds']),
      { ...cmp('0123456789ab', null, [], []), remote: { outcome: 'unknown', reason: 'client error: boom', failing: [] }, skipped: 'not-sent' },
    ],
  });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab'
      + '; comparisons under env 0123456789ab: 2 runs, outcome agreed 1, same counts 0, 1 skipped (tree not sent); failed on one side only: net binds (remote only, 1x)']);
});

test('t2264: a new env key starts a new tally', async () => {
  const f = mkVerbFixture({
    manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'shadow' } }, peers: [SUITE_PEER], reach: INFO,
    compare: [cmp('old000000000', true, [], []), cmp('old000000000', false, [], ['net binds'])],
  });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab'
      + '; comparisons under env 0123456789ab: 0 runs, outcome agreed 0, same counts 0']);
});

const mkDesk = (rows) => ({
  attached: (o) => rows.some((r) => r.origin === o && r.attached),
  origins: () => rows,
});
const LAPTOP_UP = { origin: 'laptop', attached: true, lastClaim: Date.now() };
const PULL_SET = '[agent:team] test runner of team set to laptop, wire pull, hands off — '
  + 'attached, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab';

test('t2303: naming a node that only dialed in stores wire pull with hands off', async () => {
  const f = mkVerbFixture({ peers: [SUITE_PEER], reach: INFO, desk: mkDesk([LAPTOP_UP]) });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner laptop]'), [PULL_SET]);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'laptop', wire: 'pull', hands: 'off' });
  assert.deepStrictEqual(f.reachCalls, ['laptop/pull']);
});

test('t2303: a name that is both a peer row and a dialed-in node stores wire push', async () => {
  const f = mkVerbFixture({ peers: [SUITE_PEER], reach: INFO, desk: mkDesk([{ origin: 'runner-1', attached: true, lastClaim: Date.now() }]) });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner runner-1]'),
    ['[agent:team] test runner of team set to runner-1, hands full — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', wire: 'push' });
});

test('t2416: switching a team on hands:full to a pull runner keeps hands full and the gate', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'shadow' } }, peers: [SUITE_PEER], reach: INFO, desk: mkDesk([LAPTOP_UP]) });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner laptop]'),
    ['[agent:team] test runner of team set to laptop, wire pull, hands full — attached, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'laptop', wire: 'pull', hands: 'full', gate: 'shadow' });
});

test('t2416: hands:full and hands:all are accepted and persisted for a pull runner; gate:on stays refused', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'laptop', wire: 'pull', gate: 'shadow' } }, desk: mkDesk([LAPTOP_UP]), reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hands:full]'), ['[agent:team] test runner hands mode of team set to full']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'laptop', wire: 'pull', gate: 'shadow', hands: 'full' });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hands:all]'), ['[agent:team] test runner hands mode of team set to all']);
  assert.deepStrictEqual(disk(f.file).testRunner.hands, 'all');
  const before = fs.readFileSync(f.file, 'utf8');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:on]'),
    ['[agent:team] error: gate:on needs a box definition — only a container result can decide the gate; set one with [agent:team box set] first']);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hands:off]'), ['[agent:team] test runner hands mode of team set to off']);
});

test('t2303: [agent:team runner] on a pull runner shows the wire and whether it is attached', async () => {
  const pull = { manifestExtra: { testRunner: { peer: 'laptop', wire: 'pull', gate: 'shadow' } }, reach: INFO };
  const up = mkVerbFixture({ ...pull, desk: mkDesk([LAPTOP_UP]) });
  assert.deepStrictEqual(await up.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: laptop, wire pull, hands off, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — attached, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  const gone = mkVerbFixture({ ...pull, desk: mkDesk([{ origin: 'laptop', attached: false, lastClaim: Date.now() - 180000 }]) });
  assert.deepStrictEqual(await gone.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: laptop, wire pull, hands off, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — not attached (last claim 3m ago)']);
  const never = mkVerbFixture({ ...pull, desk: mkDesk([]) });
  assert.deepStrictEqual(await never.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: laptop, wire pull, hands off, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — not attached (last claim never)']);
  assert.deepStrictEqual(gone.reachCalls, [], 'a detached runner is not asked anything');
});

const { registerIpcHandlers } = require('../ipc-handlers');

function mkIpcFixture(opts) {
  const f = mkVerbFixture(opts);
  const intents = [];
  const shared = f.m._handleTeamRunner;
  f.m._handleTeamRunner = function (team, intent, reply) { intents.push(intent); return shared.call(this, team, intent, reply); };
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, warn() {}, error() {}, debug() {} },
    loadManifest: f.tm.loadManifest,
    manager: f.m,
  });
  return {
    ...f, intents,
    read: () => handlers.get('team:runner')(null, 'team'),
    probe: () => handlers.get('team:runnerReach')(null, 'team'),
    set: (patch) => handlers.get('team:setRunner')(null, 'team', patch),
  };
}

const REACH_TEXT = 'reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab';

test('t2266: team:runner with no setting returns off for every key, and the probe has nothing to reach', async () => {
  const f = mkIpcFixture({ peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.read(), {
    ok: true, peer: null, hands: 'off', gate: 'off', wire: null, invalid: false, setup: false, env: false, tally: null,
  });
  assert.deepStrictEqual(await f.probe(), { ok: true, wire: null, attached: null, online: false, suite: false, reachable: false, reach: null, tally: null });
  assert.deepStrictEqual(f.reachCalls, []);
});

test('t2266: team:runner with a peer on hands:all and gate:shadow returns the stored setting and tally without a network call', async () => {
  const f = mkIpcFixture({
    manifestExtra: { testRunner: { peer: 'runner-1', hands: 'all', gate: 'shadow', setup: SETUP, env: { NODE_ENV: 'test' } } },
    peers: [SUITE_PEER], reach: INFO,
    compare: [cmp('0123456789ab', true, [], []), cmp('0123456789ab', false, [], ['net binds']), cmp('0123456789ab', false, [], ['net binds'])],
  });
  assert.deepStrictEqual(await f.read(), {
    ok: true, peer: 'runner-1', hands: 'all', gate: 'shadow', wire: 'push', invalid: false, setup: true, env: true,
    tally: { envKey: '0123456789ab', agree: 1, disagree: 2, outcomeAgreed: 1, sameCounts: 0 },
  });
  assert.deepStrictEqual(f.reachCalls, [], 'the stored read asks the runner nothing');
  assert.deepStrictEqual(await f.probe(), {
    ok: true, wire: 'push', attached: null, online: true, suite: true, reachable: true, reach: REACH_TEXT,
    tally: { envKey: '0123456789ab', agree: 1, disagree: 2, outcomeAgreed: 1, sameCounts: 0 },
  });
  assert.deepStrictEqual(f.reachCalls, ['p1']);
});

test('t2266: team:runnerReach for an offline peer says offline through the verb\'s reach text', async () => {
  const f = mkIpcFixture({ manifestExtra: { testRunner: { peer: 'runner-2', hands: 'full' } }, peers: [OFFLINE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.probe(), { ok: true, wire: 'push', attached: null, online: false, suite: false, reachable: false, reach: 'offline', tally: null });
});

test('t2303: team:runner and team:runnerReach for a pull runner carry the wire and the attached state', async () => {
  const f = mkIpcFixture({ manifestExtra: { testRunner: { peer: 'laptop', wire: 'pull', gate: 'shadow' } }, reach: INFO, desk: mkDesk([]) });
  assert.deepStrictEqual(await f.read(), {
    ok: true, peer: 'laptop', hands: 'off', gate: 'shadow', wire: 'pull', invalid: false, setup: false, env: false, tally: null,
  });
  assert.deepStrictEqual(await f.probe(), {
    ok: true, wire: 'pull', attached: false, online: false, suite: false, reachable: false, reach: 'not attached (last claim never)', tally: null,
  });
});

test('t2266: team:runner with an invalid hand-written setting returns invalid, not an empty setting', async () => {
  const f = mkIpcFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'most' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.read(), {
    ok: true, peer: null, hands: 'off', gate: 'off', wire: null, invalid: true, setup: false, env: false, tally: null,
  });
});

test('t2266: team:setRunner sets peer, hands and gate through the verb and returns its replies', async () => {
  const f = mkIpcFixture({ peers: [SUITE_PEER, OFFLINE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.set({ peer: 'runner-1' }), { ok: true, message: `test runner of team set to runner-1, hands full — ${REACH_TEXT}` });
  assert.deepStrictEqual(await f.set({ hands: 'all' }), { ok: true, message: 'test runner hands mode of team set to all' });
  assert.deepStrictEqual(await f.set({ gate: 'shadow' }), { ok: true, message: 'test runner gate mode of team set to shadow' });
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'all', gate: 'shadow', wire: 'push' });
  assert.deepStrictEqual(await f.set({ peer: 'runner-2' }), { ok: true, message: 'test runner of team set to runner-2, hands all — warning: the peer is offline, so its suite capability is unchecked' });
  assert.deepStrictEqual(await f.set({ peer: '' }), { ok: true, message: 'test runner of team removed\nIts settings are parked in team.json: peer, hands, gate, wire. Naming runner-2 again brings them back, with delegation off. [agent:team runner drop] deletes them.' });
  assert.strictEqual('testRunner' in disk(f.file), false);
  assert.deepStrictEqual(f.intents, [
    { value: 'runner-1', hands: null, gate: null },
    { value: null, hands: 'all', gate: null },
    { value: null, hands: null, gate: 'shadow' },
    { value: 'runner-2', hands: null, gate: null },
    { value: 'off', hands: null, gate: null },
  ]);
});

test('t2266: team:setRunner returns the verb\'s refusal text unchanged and leaves team.json byte-identical', async () => {
  const f = mkIpcFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER, PLAIN_PEER], reach: INFO });
  const before = fs.readFileSync(f.file, 'utf8');
  assert.deepStrictEqual(await f.set({ peer: 'plain-1' }), {
    ok: false, error: 'error: peer plain-1 is online but does not advertise the suite capability — the runner node needs CLODEX_SUITE_RUNNER=1',
  });
  assert.deepStrictEqual(await f.set({ gate: 'on' }), {
    ok: false, error: 'error: gate:on needs a box definition — only a container result can decide the gate; set one with [agent:team box set] first',
  });
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before);
  assert.deepStrictEqual(f.intents, [{ value: 'plain-1', hands: null, gate: null }, { value: null, hands: null, gate: 'on' }]);
});

test('t2266: team:setRunner with no peer set refuses hands and gate with the verb\'s text', async () => {
  const f = mkIpcFixture({ peers: [SUITE_PEER], reach: INFO });
  const before = fs.readFileSync(f.file, 'utf8');
  const none = { ok: false, error: 'error: no test runner is set — name one first with [agent:team runner <peer>]' };
  assert.deepStrictEqual(await f.set({ hands: 'full' }), none);
  assert.deepStrictEqual(await f.set({ gate: 'shadow' }), none);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before);
});

test('t2266: the team:runner handlers hold no validation of their own', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'ipc-handlers.js'), 'utf8');
  const block = (head) => {
    const at = src.indexOf(head);
    assert.ok(at >= 0, `ENTER: found ${head}`);
    return src.slice(at, src.indexOf('\n  });\n', at));
  };
  const set = block("  handle('team:setRunner',");
  const read = block("  handle('team:runner',");
  assert.ok(set.includes('manager._handleTeamRunner('), 'the set path calls the verb\'s handler');
  const reach = block("  handle('team:runnerReach',");
  assert.ok(read.includes('manager._runnerStored('), 'the read path calls the stored view');
  assert.ok(reach.includes('manager._runnerProbe('), 'the reach path calls the verb\'s probe');
  for (const body of [set, read, reach]) {
    assert.doesNotMatch(body, /NODE_NAME_RE|NAME_RE|TEST_RUNNER_|normalizeTestRunner|setTeamTestRunner|caps|'suite'|'on'|'shadow'|'full'|'all'|droppedFields|\.test\(/);
  }
});

test('t2312: setTeamTestRunner({gate}) keeps a hand-written box:true', () => {
  const { tm, file } = mkHome({ testRunner: { peer: 'runner-1', hands: 'off', box: true } });
  assert.strictEqual(tm.loadManifest('team').testRunner.box, true, 'ENTER: the hand-written box loads');
  tm.setTeamTestRunner('team', { gate: 'shadow' });
  assert.deepStrictEqual(disk(file).testRunner, { peer: 'runner-1', hands: 'off', box: true, gate: 'shadow' });
  assert.deepStrictEqual(tm.loadManifest('team').testRunner, { peer: 'runner-1', hands: 'off', gate: 'shadow', box: true });
});

const BOX_IMAGE = `sha256:${'e'.repeat(64)}`;
const INFO_BOX = (box) => ({ ...INFO, info: { ...INFO.info, box } });
const BOX_READY = { state: 'ready', env: { platform: 'linux', arch: 'arm64', isolation: 'container', envKey: 'b0b0b0b0b0b0', box: { imageId: BOX_IMAGE } } };
const boxCmp = (envKey, agree, isolation) => ({
  ...cmp(envKey, agree, [], []),
  localEnv: { os: 'darwin', arch: 'arm64' }, remoteEnv: { os: 'linux', arch: 'arm64', isolation, imageId: isolation === 'container' ? BOX_IMAGE : null, definitionHash: null },
});
const RUNNER_HEAD = '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab';

const BOX_INFO_ROWS = [
  ['box ready, team asks for a box: the box key\'s tally with both platforms', true, BOX_READY,
    `${RUNNER_HEAD}, box ready linux/arm64 image eeeeeeeeeeee key b0b0b0b0b0b0; comparisons under env b0b0b0b0b0b0: 1 run, outcome agreed 1, same counts 0 (local darwin/arm64, runner linux/arm64 box)`],
  ['box ready, native team: the native key\'s tally', undefined, BOX_READY,
    `${RUNNER_HEAD}, box ready linux/arm64 image eeeeeeeeeeee key b0b0b0b0b0b0; comparisons under env 0123456789ab: 2 runs, outcome agreed 2, same counts 0 (local darwin/arm64, runner linux/arm64)`],
  ['box unavailable', true, { state: 'unavailable', why: 'docker daemon not reachable: refused' },
    `${RUNNER_HEAD}, box unavailable: docker daemon not reachable: refused; comparisons under env 0123456789ab: 2 runs, outcome agreed 2, same counts 0 (local darwin/arm64, runner linux/arm64)`],
];

for (const [name, box, infoBox, want] of BOX_INFO_ROWS) {
  test(`t2312: [agent:team runner] with ${name}`, async () => {
    const f = mkVerbFixture({
      manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'shadow', ...(box ? { box } : {}) } }, peers: [SUITE_PEER], reach: INFO_BOX(infoBox),
      compare: [boxCmp('b0b0b0b0b0b0', false, 'container'), boxCmp('0123456789ab', true, 'none'), boxCmp('0123456789ab', true, 'none')],
    });
    assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'), [want]);
  });
}

test('t2312: a gate:shadow submit carries box:true only when team.json asks for it', async () => {
  const seen = [];
  const shadow = async (o) => { seen.push(o.box); return null; };
  for (const testRunner of [{ peer: 'runner-1', gate: 'shadow' }, { peer: 'runner-1', gate: 'shadow', box: true }, { peer: 'runner-1', gate: 'shadow', box: false }]) {
    const f = mkVerbFixture({ manifestExtra: { testRunner }, peers: [SUITE_PEER], shadow });
    await f.m._shadowSubmit(f.tm.loadManifest('team'), { id: 't1' }, '/w', {});
  }
  assert.deepStrictEqual(seen, [false, true, false]);
});

test('t2319: a box:true team with a box definition submits its hash, rev and text; box:false sends none', async () => {
  const seen = [];
  const shadow = async (o) => { seen.push(o.box); return null; };
  for (const box of [true, false]) {
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', gate: 'shadow', box } }, peers: [SUITE_PEER], shadow });
    const dir = path.dirname(f.file);
    require('../team-box').writeBox(dir, 'FROM node:24-bookworm\n');
    require('../team-box').writeBox(dir, 'FROM node:25-bookworm\nRUN true\n');
    await f.m._shadowSubmit(f.tm.loadManifest('team'), { id: 't1' }, '/w', {});
  }
  assert.deepStrictEqual(seen, [
    { definitionHash: 'fa502f955d138e4a78faa0ef2c6525d18955f6e2d5dbeac135c8f9ab60ae884f', rev: 2, definition: 'FROM node:25-bookworm\nRUN true\n' },
    false,
  ]);
});

const LABEL_DEF = 'FROM node:25-bookworm\nRUN true\n';
const LABEL_HASH = 'fa502f955d138e4a78faa0ef2c6525d18955f6e2d5dbeac135c8f9ab60ae884f';
const LABEL_NO_IMAGE = { state: 'no-image', why: 'no image for box fa502f955d13 on this runner' };
const labelCmp = (envKey, agree, imageId) => ({
  ...cmp(envKey, agree, [], []),
  localEnv: { os: 'darwin', arch: 'arm64' }, remoteEnv: { os: 'linux', arch: 'arm64', isolation: 'container', imageId, definitionHash: LABEL_HASH },
});
const LABEL_ROWS = [
  ['a configured box image', BOX_READY, false,
    [boxCmp('b0b0b0b0b0b0', false, 'container'), boxCmp('0123456789ab', true, 'none')],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box ready linux/arm64 image eeeeeeeeeeee key b0b0b0b0b0b0; comparisons under env b0b0b0b0b0b0: 1 run, outcome agreed 1, same counts 0 (local darwin/arm64, runner linux/arm64 box)'],
  ['a label-only runner and a team box definition', LABEL_NO_IMAGE, true,
    [labelCmp('c0c0c0c0c0c0', false, null), labelCmp('c1c1c1c1c1c1', true, null), boxCmp('0123456789ab', true, 'none')],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box unavailable since 2026-12-01 00:00 UTC: no image for box fa502f955d13 on this runner; comparisons under box definition fa502f955d13: 2 runs, outcome agreed 2, same counts 0 (local darwin/arm64, runner linux/arm64 box)'],
  ['a label-only runner, a team box definition and a stamped image', LABEL_NO_IMAGE, true,
    [labelCmp('c0c0c0c0c0c0', false, null), labelCmp('c1c1c1c1c1c1', true, `sha256:${'d'.repeat(64)}`), boxCmp('0123456789ab', true, 'none')],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box unavailable since 2026-12-01 00:00 UTC: no image for box fa502f955d13 on this runner; comparisons under box definition fa502f955d13 image dddddddddddd: 2 runs, outcome agreed 2, same counts 0 (local darwin/arm64, runner linux/arm64 box)'],
  ['a label-only runner whose image for the team box definition is ready', BOX_READY, true,
    [labelCmp('c0c0c0c0c0c0', false, null), labelCmp('c1c1c1c1c1c1', true, null), boxCmp('b0b0b0b0b0b0', true, 'container')],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box ready linux/arm64 image eeeeeeeeeeee key b0b0b0b0b0b0; comparisons under box definition fa502f955d13: 2 runs, outcome agreed 2, same counts 0 (local darwin/arm64, runner linux/arm64 box)'],
  ['a label-only runner building the team box definition', { state: 'building', definitionHash: LABEL_HASH, why: 'building box fa502f955d13 on this runner' }, true,
    [labelCmp('c0c0c0c0c0c0', false, null), labelCmp('c1c1c1c1c1c1', true, null)],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box building: building box fa502f955d13 on this runner; comparisons under box definition fa502f955d13: 2 runs, outcome agreed 2, same counts 0 (local darwin/arm64, runner linux/arm64 box)'],
  ['a label-only runner that can build the team box definition', { state: 'can-build', definitionHash: LABEL_HASH, why: 'no image for box fa502f955d13 on this runner; it builds one on the first job' }, true,
    [labelCmp('c0c0c0c0c0c0', false, null)],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box can-build: no image for box fa502f955d13 on this runner; it builds one on the first job; comparisons under box definition fa502f955d13: 1 run, outcome agreed 1, same counts 0 (local darwin/arm64, runner linux/arm64 box)'],
  ['a label-only runner still probing the team box definition', { state: 'probing', definitionHash: LABEL_HASH, why: 'box fa502f955d13 not known yet: its docker probe is still running' }, true,
    [labelCmp('c0c0c0c0c0c0', false, null)],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box probing: box fa502f955d13 not known yet: its docker probe is still running; comparisons under box definition fa502f955d13: 1 run, outcome agreed 1, same counts 0 (local darwin/arm64, runner linux/arm64 box)'],
  ['a label-only runner and no team box definition', null, false,
    [boxCmp('0123456789ab', true, 'none')],
    '[agent:team] test runner of team: runner-1, wire push, hands full, gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab; box comparisons: none — the team has no box definition and the runner has no box image'],
];

for (const [name, infoBox, withDef, compare, want] of LABEL_ROWS) {
  test(`t2328: [agent:team runner] for a box:true team with ${name}`, async () => {
    const f = mkVerbFixture({
      manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'shadow', box: true } }, peers: [SUITE_PEER],
      reach: INFO_BOX(withDef ? null : infoBox), boxFor: withDef ? (w) => (w.definitionHash === LABEL_HASH ? infoBox : null) : null, compare,
    });
    f.m._runnerClockNow = () => Date.UTC(2026, 11, 1);
    if (withDef) require('../team-box').writeBox(path.dirname(f.file), LABEL_DEF);
    assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'), [want]);
  });
}

test('t2364: a pooled box:true team keeps the box-definition tally and shows each member box state', async () => {
  const f = mkVerbFixture({
    manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'shadow', box: true, pool: [{ peer: 'runner-3' }] } },
    peers: [SUITE_PEER, { id: 'p4', label: 'runner-3', online: true, caps: ['peer', 'suite'] }],
    reach: INFO_BOX(null), boxFor: (w) => (w.definitionHash === LABEL_HASH ? BOX_READY : null),
    compare: [labelCmp('c0c0c0c0c0c0', false, null), labelCmp('c1c1c1c1c1c1', true, null), boxCmp('b0b0b0b0b0b0', true, 'container')],
  });
  require('../team-box').writeBox(path.dirname(f.file), LABEL_DEF);
  const member = (name) => `${name}, wire push — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab, box ready linux/arm64 image eeeeeeeeeeee key b0b0b0b0b0b0, slots 1/1 in use`;
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'), [[
    '[agent:team] test runner of team: 2 runners, hands full (hand runs use the pool), gate shadow, run 21 min (default), queue 15 min hands, 90 min gate (default)',
    member('runner-1'),
    member('runner-3'),
    'comparisons under box definition fa502f955d13: 2 runs, outcome agreed 2, same counts 0 (local darwin/arm64, runner linux/arm64 box)',
  ].join('\n')]);
});

test('t2328: no runner line in the label table prints null or undefined', () => {
  assert.strictEqual(LABEL_ROWS.length, 8, 'ENTER: all eight rows are in the table');
  for (const [name, , , , want] of LABEL_ROWS) assert.doesNotMatch(want, /null|undefined/, name);
});

const HOLD_ON = { peer: 'runner-1', hands: 'off', gate: 'on', fallback: 'hold' };

test('t2380: testRunner.fallback hold loads under gate:on; home, absent and an invalid value load as home without dropping the runner', () => {
  assert.deepStrictEqual(normalizeTestRunner(HOLD_ON), { peer: 'runner-1', hands: 'off', gate: 'on', fallback: 'hold' });
  const rows = [
    ['home', { peer: 'runner-1', gate: 'on', fallback: 'home' }, 0],
    ['absent', { peer: 'runner-1', gate: 'on' }, 0],
    ['unknown value', { peer: 'runner-1', gate: 'on', fallback: 'later' }, 1],
    ['hold under gate:shadow', { peer: 'runner-1', gate: 'shadow', fallback: 'hold' }, 1],
  ];
  for (const [name, input, warned] of rows) {
    const warns = [];
    const orig = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    let team;
    try { team = mkHome({ testRunner: input }).tm.loadManifest('team'); } finally { console.warn = orig; }
    assert.deepStrictEqual(team.testRunner, { peer: 'runner-1', hands: 'off', gate: input.gate }, name);
    assert.deepStrictEqual(team.droppedFields, [], name);
    assert.strictEqual(warns.length, warned, name);
    if (warned) assert.match(warns[0], /testRunner\.fallback is invalid and ignored; an undecided box falls back to the home suite/, name);
  }
  const { tm } = mkHome({ testRunner: HOLD_ON });
  assert.deepStrictEqual(tm.loadManifest('team').testRunner, HOLD_ON);
});

test('t2380: setTeamTestRunner sets and clears fallback, refuses an unknown value and hold without gate:on, and writes nothing on a refusal', () => {
  const { tm, file } = mkHome({ testRunner: { peer: 'runner-1', hands: 'off', gate: 'on' } });
  assert.deepStrictEqual(tm.setTeamTestRunner('team', { fallback: 'hold' }).testRunner, HOLD_ON);
  assert.deepStrictEqual(disk(file).testRunner, HOLD_ON);
  assert.throws(() => tm.setTeamTestRunner('team', { fallback: 'later' }), /testRunner\.fallback must be one of home \| hold/);
  assert.throws(() => tm.setTeamTestRunner('team', { gate: 'shadow' }), /testRunner would be invalid after this patch/);
  assert.deepStrictEqual(disk(file).testRunner, HOLD_ON, 'a refused patch writes nothing');
  assert.deepStrictEqual(tm.setTeamTestRunner('team', { gate: 'shadow', fallback: 'home' }).testRunner, { peer: 'runner-1', hands: 'off', gate: 'shadow' });
  assert.deepStrictEqual(disk(file).testRunner, { peer: 'runner-1', hands: 'off', gate: 'shadow' });
  assert.throws(() => tm.setTeamTestRunner('team', { fallback: 'hold' }), /testRunner would be invalid after this patch/);
});

test('t2380: [agent:team runner fallback:…] sets it alone or beside gate, refuses an unknown value and hold without gate:on, and gate:shadow resets hold', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'off', gate: 'shadow' } } });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner fallback:later]'), ['[agent:team] error: fallback must be one of home | hold, not "later"']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner fallback:hold]'), ['[agent:team] error: fallback:hold needs gate:on']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:off fallback:hold]'), ['[agent:team] error: fallback:hold needs gate:on']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'off', gate: 'shadow' }, 'refusals write nothing');
  f.m._shadowBox = () => ({ definitionHash: 'h' });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:on fallback:hold]'), ['[agent:team] test runner gate mode of team set to on, fallback hold']);
  assert.deepStrictEqual(disk(f.file).testRunner, HOLD_ON);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner fallback:home]'),
    ['[agent:team] test runner fallback of team set to home — re-verifying 0 tickets held at "verify: box"']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner fallback:hold]'), ['[agent:team] test runner fallback of team set to hold']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner gate:shadow]'),
    ['[agent:team] test runner gate mode of team set to shadow — fallback reset to home (fallback:hold needs gate:on) — re-verifying 0 tickets held at "verify: box"']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'off', gate: 'shadow' });
});

test('t2380: the bare runner line names fallback hold only when it is set', async () => {
  const plain = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'on' } }, peers: [SUITE_PEER], reach: INFO });
  const held = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', gate: 'on', fallback: 'hold' } }, peers: [SUITE_PEER], reach: INFO });
  const [a] = await plain.verb('lead', '[agent:team runner]');
  const [b] = await held.verb('lead', '[agent:team runner]');
  assert.ok(a.startsWith('[agent:team] test runner of team: runner-1, wire push, hands full, gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — '), `ENTER: ${a}`);
  assert.doesNotMatch(a, /fallback/);
  assert.strictEqual(b, a.replace('gate on, run 21 min (default), queue 15 min hands, 5 min gate (default) — ', 'gate on, fallback hold, run 21 min (default), queue 15 min hands, 5 min gate (default) — '));
});

test('t2380: _reverifyBoxHeld — setting fallback:home re-enters verify for every ticket held at verify: box, and leaves other holds alone', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: HOLD_ON } });
  const root = f.tm.loadManifest('team').root;
  const store = require('../tickets-store').createTicketsStore({ clodexHome: f.home });
  const boxHold = { step: 'verify: box', at: 1, evidence: 'runner unreachable: gone', recovery: 'box', code: 'runner-unreachable', class: 'transient' };
  const row = (id, hold) => ({ id, state: 'done', loopStep: 'verify', title: id, spec: 's', assignee: 'hand', verifyHold: hold });
  store.save(root, [row('t1', boxHold), row('t2', boxHold), row('t3', { step: 'verify: diff', at: 1, evidence: 'e', recovery: 'infra' })]);
  const loops = [];
  f.m._runTicketLoop = (team, id) => { loops.push([team.testRunner.fallback || 'home', id]); };
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner fallback:home]'),
    ['[agent:team] test runner fallback of team set to home — re-verifying 2 tickets held at "verify: box"']);
  assert.deepStrictEqual(loops, [['home', 't1'], ['home', 't2']]);
  const after = store.load(root);
  assert.deepStrictEqual(after.map((t) => [t.id, t.verifyHold ? t.verifyHold.step : null]), [['t1', null], ['t2', null], ['t3', 'verify: diff']]);
});

const RUN_MS_ROWS = [
  ['1 minute', 60000, 60000],
  ['90 minutes', 5400000, 5400000],
  ['30 minutes', 1800000, 1800000],
  ['59,999 ms', 59999, undefined],
  ['90 minutes and 1 ms', 5400001, undefined],
  ['a minute and a half', 90000, undefined],
  ['a string', '1800000', undefined],
];

for (const [name, runMs, want] of RUN_MS_ROWS) {
  test(`t2418: testRunner.runMs ${name} ${want === undefined ? 'drops the key and keeps the runner' : 'is kept'}`, () => {
    const warns = [];
    const orig = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    let team;
    try {
      team = mkHome({ testRunner: { peer: 'r', runMs } }).tm.loadManifest('team');
    } finally {
      console.warn = orig;
    }
    assert.deepStrictEqual(team.testRunner, { peer: 'r', hands: 'off', gate: 'off', ...(want !== undefined ? { runMs: want } : {}) });
    assert.deepStrictEqual(team.droppedFields, []);
    assert.deepStrictEqual(warns.map((w) => /testRunner\.runMs is invalid and ignored/.test(w)), want === undefined ? [true] : []);
  });
}

const HAND_ENV_ROWS = [
  ['handEnv beside env', { peer: 'r', env: { A: '1' }, handEnv: { A: '2', B: '3' } }, { peer: 'r', hands: 'off', gate: 'off', env: { A: '1' }, handEnv: { A: '2', B: '3' } }],
  ['32 names across env and handEnv', { peer: 'r', env: envOf(16), handEnv: Object.fromEntries(keys(16, 'H_').map((k) => [k, 'v'])) },
    { peer: 'r', hands: 'off', gate: 'off', env: envOf(16), handEnv: Object.fromEntries(keys(16, 'H_').map((k) => [k, 'v'])) }],
  ['33 names across env and handEnv', { peer: 'r', env: envOf(17), handEnv: Object.fromEntries(keys(16, 'H_').map((k) => [k, 'v'])) }, null],
  ['a lowercase handEnv name', { peer: 'r', handEnv: { lower: '1' } }, null],
  ['a 1,001-char handEnv value', { peer: 'r', handEnv: { LONG: 'v'.repeat(1001) } }, null],
];

for (const [name, input, want] of HAND_ENV_ROWS) {
  test(`t2418: testRunner ${name}`, () => {
    assert.deepStrictEqual(normalizeTestRunner(input), want);
  });
}

const H16 = Object.fromEntries(keys(16, 'H_').map((k) => [k, 'v']));
const V16 = Object.fromEntries(keys(16, 'V_').map((k) => [k, 'v']));
const M16 = Object.fromEntries(keys(16, 'M_').map((k) => [k, 'v']));
const PHASE_ENV_ROWS = [
  ['verifyEnv and mergeEnv beside env', { peer: 'r', env: { A: '1' }, verifyEnv: { A: '2', V: '3' }, mergeEnv: { A: '4', M: '5' } },
    { peer: 'r', hands: 'off', gate: 'off', env: { A: '1' }, verifyEnv: { A: '2', V: '3' }, mergeEnv: { A: '4', M: '5' } }],
  ['32 names across env and each phase map, counted per phase', { peer: 'r', env: envOf(16), handEnv: H16, verifyEnv: V16, mergeEnv: M16 },
    { peer: 'r', hands: 'off', gate: 'off', env: envOf(16), handEnv: H16, verifyEnv: V16, mergeEnv: M16 }],
  ['33 names across env and verifyEnv', { peer: 'r', env: envOf(17), verifyEnv: V16 }, null],
  ['33 names across env and mergeEnv', { peer: 'r', env: envOf(17), mergeEnv: M16 }, null],
  ['a lowercase verifyEnv name', { peer: 'r', verifyEnv: { lower: '1' } }, null],
  ['a 1,001-char mergeEnv value', { peer: 'r', mergeEnv: { LONG: 'v'.repeat(1001) } }, null],
];

for (const [name, input, want] of PHASE_ENV_ROWS) {
  test(`t2458: testRunner ${name}`, () => {
    assert.deepStrictEqual(normalizeTestRunner(input), want);
  });
}

const PHASE_VERB_ROWS = [
  ['verify-env', 'verifyEnv'],
  ['merge-env', 'mergeEnv'],
];

for (const [tok, key] of PHASE_VERB_ROWS) {
  test(`t2458: ${tok}: merges, KEY= removes one, off clears all, and the bare line lists them; a bad name or too many is refused`, async () => {
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', env: envOf(30), handEnv: { H: '1' } } }, peers: [SUITE_PEER], reach: INFO });
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:BROWSER=1 ${tok}:URL=http://x/?a=b]`),
      [`[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default), hand-env H=1, ${tok} BROWSER=1 URL=http://x/?a=b`]);
    assert.deepStrictEqual([disk(f.file).testRunner[key], disk(f.file).testRunner.handEnv], [{ BROWSER: '1', URL: 'http://x/?a=b' }, { H: '1' }]);
    const before = fs.readFileSync(f.file, 'utf8');
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:lower=1]`),
      [`[agent:team] error: ${tok} takes KEY=VALUE, KEY= or off, with KEY matching ^[A-Z_][A-Z0-9_]*$ — not "lower=1"`]);
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:NOEQ]`),
      [`[agent:team] error: ${tok} takes KEY=VALUE, KEY= or off, with KEY matching ^[A-Z_][A-Z0-9_]*$ — not "NOEQ"`]);
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:LONG=${'v'.repeat(1001)}]`),
      [`[agent:team] error: ${tok} LONG is 1001 characters; the most is 1000`]);
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:THIRD=1]`),
      [`[agent:team] error: env and ${tok} together would name 33 variables; the most is 32`]);
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:X=1 gate:on]`),
      ['[agent:team] error: set run:, queue:, exclusive:, arch:, hand-env:, verify-env: and merge-env: in their own [agent:team runner] intent, apart from the peer, hands, gate and fallback']);
    assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before, 'refusals write nothing');
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:BROWSER=]`),
      [`[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default), hand-env H=1, ${tok} URL=http://x/?a=b`]);
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:off]`),
      ['[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default), hand-env H=1']);
    assert.deepStrictEqual([key in disk(f.file).testRunner, disk(f.file).testRunner.handEnv], [false, { H: '1' }]);
  });

  test(`t2458: ${tok}: with no runner set is refused`, async () => {
    const f = mkVerbFixture();
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner ${tok}:A=1]`), ['[agent:team] error: no test runner is set — name one first with [agent:team runner <peer>]']);
  });
}

test('t2458: the parser keeps every hand-env:, verify-env: and merge-env: token apart', () => {
  const p = registry.parseWithRegistry('[agent:team runner hand-env:A=1 verify-env:B=2 merge-env:C= verify-env:off]');
  assert.deepStrictEqual([p.handEnv, p.verifyEnv, p.mergeEnv, p.value], [['A=1'], ['B=2', 'off'], ['C='], null]);
});

test('t2418: run:<minutes> stores runMs, the bare line shows it, run:off removes it; out of range is refused naming the range', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner run:30]'), ['[agent:team] test runner of team: run 30 min, queue 15 min hands, 5 min gate (default)']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', runMs: 1800000 });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate off, run 30 min, queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  const before = fs.readFileSync(f.file, 'utf8');
  for (const bad of ['0', '91', '1.5', 'abc', '']) {
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner run:${bad}]`),
      [`[agent:team] error: run must be a whole number of minutes from 1 to 90, or off — not "${bad}"`], bad);
  }
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner run:30 hands:all]'),
    ['[agent:team] error: set run:, queue:, exclusive:, arch:, hand-env:, verify-env: and merge-env: in their own [agent:team runner] intent, apart from the peer, hands, gate and fallback']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner run:30 run:20]'), ['[agent:team] error: name run: once per [agent:team runner] intent']);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before, 'refusals write nothing');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner run:off]'), ['[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default)']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

test('t2418: hand-env: merges, KEY= removes one, off clears all, and the bare line lists them; a bad name or too many is refused', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', env: envOf(30) } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hand-env:BROWSER=1 hand-env:URL=http://x/?a=b]'),
    ['[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default), hand-env BROWSER=1 URL=http://x/?a=b']);
  assert.deepStrictEqual(disk(f.file).testRunner.handEnv, { BROWSER: '1', URL: 'http://x/?a=b' });
  const [bare] = await f.verb('lead', '[agent:team runner]');
  assert.ok(bare.startsWith('[agent:team] test runner of team: runner-1, wire push, hands full, gate off, run 21 min (default), queue 15 min hands, 5 min gate (default), hand-env BROWSER=1 URL=http://x/?a=b — '), bare);
  const before = fs.readFileSync(f.file, 'utf8');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hand-env:lower=1]'),
    ['[agent:team] error: hand-env takes KEY=VALUE, KEY= or off, with KEY matching ^[A-Z_][A-Z0-9_]*$ — not "lower=1"']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hand-env:NOEQ]'),
    ['[agent:team] error: hand-env takes KEY=VALUE, KEY= or off, with KEY matching ^[A-Z_][A-Z0-9_]*$ — not "NOEQ"']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hand-env:THIRD=1]'),
    ['[agent:team] error: env and hand-env together would name 33 variables; the most is 32']);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before, 'refusals write nothing');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hand-env:BROWSER=]'),
    ['[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default), hand-env URL=http://x/?a=b']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner hand-env:off]'), ['[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default)']);
  assert.strictEqual('handEnv' in disk(f.file).testRunner, false);
});

test('t2418: run: and hand-env: with no runner set are refused', async () => {
  const f = mkVerbFixture();
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner run:30]'), ['[agent:team] error: no test runner is set — name one first with [agent:team runner <peer>]']);
});

test('t2418: the parser keeps run: and every hand-env: token of the head line', () => {
  const p = registry.parseWithRegistry('[agent:team runner run:30 hand-env:A=1 hand-env:B= hand-env:off]');
  assert.deepStrictEqual([p.run, p.handEnv, p.value], ['30', ['A=1', 'B=', 'off'], null]);
});

test('t2418: a gate:, hands: or fallback: inside a hand-env value sets no flag', () => {
  const p = registry.parseWithRegistry('[agent:team runner hand-env:URL=http://h/?gate:on&hands:all&fallback:hold]');
  assert.deepStrictEqual(p.handEnv, ['URL=http://h/?gate:on&hands:all&fallback:hold'], 'ENTER: the token reached hand-env');
  assert.deepStrictEqual([p.gate, p.hands, 'fallback' in p], [null, null, false]);
});

const QUEUE_MS_ROWS = [
  ['5 minutes', 300000, 300000],
  ['120 minutes', 7200000, 7200000],
  ['45 minutes', 2700000, 2700000],
  ['4 minutes', 240000, undefined],
  ['121 minutes', 7260000, undefined],
  ['a minute and a half past 10', 690000, undefined],
  ['a string', '2700000', undefined],
];

for (const [name, queueMs, want] of QUEUE_MS_ROWS) {
  test(`t2425: testRunner.queueMs ${name} ${want === undefined ? 'drops the key and keeps the runner' : 'is kept'}`, () => {
    const warns = [];
    const orig = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    let team;
    try {
      team = mkHome({ testRunner: { peer: 'r', queueMs } }).tm.loadManifest('team');
    } finally {
      console.warn = orig;
    }
    assert.deepStrictEqual(team.testRunner, { peer: 'r', hands: 'off', gate: 'off', ...(want !== undefined ? { queueMs: want } : {}) });
    assert.deepStrictEqual(team.droppedFields, []);
    assert.deepStrictEqual(warns.map((w) => /testRunner\.queueMs is invalid and ignored/.test(w)), want === undefined ? [true] : []);
  });
}

test('t2425: queue:<minutes> stores queueMs, the bare line shows it, queue:off removes it; out of range or repeated is refused', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate off, run 21 min (default), queue 15 min hands, 5 min gate (default) — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner queue:45]'), ['[agent:team] test runner of team: run 21 min (default), queue 45 min hands, 45 min gate']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', queueMs: 2700000 });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate off, run 21 min (default), queue 45 min hands, 45 min gate — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  const before = fs.readFileSync(f.file, 'utf8');
  for (const bad of ['4', '121', '1.5', 'abc', '']) {
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner queue:${bad}]`),
      [`[agent:team] error: queue must be a whole number of minutes from 5 to 120, or off — not "${bad}"`], bad);
  }
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner queue:30 queue:20]'), ['[agent:team] error: name queue: once per [agent:team runner] intent']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner queue:30 gate:shadow]'),
    ['[agent:team] error: set run:, queue:, exclusive:, arch:, hand-env:, verify-env: and merge-env: in their own [agent:team runner] intent, apart from the peer, hands, gate and fallback']);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before, 'refusals write nothing');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner queue:off run:30]'), ['[agent:team] test runner of team: run 30 min, queue 15 min hands, 5 min gate (default)']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', runMs: 1800000 });
});

test('t2425: the parser keeps the first queue: token and marks a repeat', () => {
  const p = registry.parseWithRegistry('[agent:team runner queue:45 queue:off]');
  assert.deepStrictEqual([p.queue, p.queueRepeated, p.value], ['45', true, null]);
  assert.deepStrictEqual(['queue' in registry.parseWithRegistry('[agent:team runner run:30]'), 'queueRepeated' in registry.parseWithRegistry('[agent:team runner queue:45]')], [false, false]);
});

const SHADOW_QUEUE_ROWS = [
  ['no queueMs', {}, [5400000, 6660000]],
  ['queueMs 100 min', { queueMs: 6000000 }, [6000000, 7260000]],
  ['queueMs 10 min, under the 90 min gate wait', { queueMs: 600000 }, [5400000, 6660000]],
  ['queueMs 100 min and runMs 30 min', { queueMs: 6000000, runMs: 1800000 }, [6000000, 7800000]],
];

for (const [name, extra, want] of SHADOW_QUEUE_ROWS) {
  test(`t2425: a gate:shadow submit with ${name} waits [queue, whole budget] ${JSON.stringify(want)}`, async () => {
    const seen = [];
    const shadow = async (o) => { seen.push([o.queueBudgetMs, o.budgetMs]); return null; };
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', gate: 'shadow', ...extra } }, peers: [SUITE_PEER], shadow });
    await f.m._shadowSubmit(f.tm.loadManifest('team'), { id: 't1' }, '/w', {});
    assert.deepStrictEqual(seen, [want]);
  });
}

const GATE_QUEUE_ROWS = [
  ['no queueMs', {}, [300000, 6660000], 'queue 15 min hands, 5 min gate (default)'],
  ['queue:10', { queueMs: 600000 }, [600000, 6960000], 'queue 10 min hands, 10 min gate'],
  ['queue:45', { queueMs: 2700000 }, [2700000, 9060000], 'queue 45 min hands, 45 min gate'],
  ['queue:120', { queueMs: 7200000 }, [7200000, 13560000], 'queue 120 min hands, 120 min gate'],
];

for (const [name, extra, want, line] of GATE_QUEUE_ROWS) {
  test(`t2453: a gate:on box decide with ${name} waits [queue, whole budget] ${JSON.stringify(want)} and the bare line says "${line}"`, async () => {
    const seen = [];
    const run = async (o) => { seen.push([o.queueBudgetMs, o.budgetMs]); return { unknown: 'stub', res: null, record: null }; };
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', gate: 'on', box: true, ...extra } }, peers: [SUITE_PEER], run, reach: INFO });
    require('../team-box').writeBox(path.dirname(f.file), 'FROM node:25-bookworm\nRUN true\n');
    await f.m._boxDecide(f.tm.loadManifest('team'), { id: 't1' }, '/w', {});
    assert.deepStrictEqual(seen, [want]);
    const [bare] = await f.verb('lead', '[agent:team runner]');
    assert.ok(bare.includes(`run 21 min (default), ${line} — reachable`), bare);
  });
}

for (const [name, exclusive, want] of [
  ['true', true, true],
  ['false', false, undefined],
  ['the string "true"', 'true', undefined],
  ['1', 1, undefined],
]) {
  test(`t2428: testRunner.exclusive ${name} ${want ? 'is kept' : 'drops the key and keeps the runner'}`, () => {
    const team = mkHome({ testRunner: { peer: 'r', exclusive } }).tm.loadManifest('team');
    assert.deepStrictEqual(team.testRunner, { peer: 'r', hands: 'off', gate: 'off', ...(want ? { exclusive: true } : {}) });
    assert.deepStrictEqual(team.droppedFields, []);
  });
}

test('t2428: exclusive:on stores the key, the bare line shows it, exclusive:off removes it; another value or a repeat is refused', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner exclusive:on]'), ['[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default), exclusive on']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', exclusive: true });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner]'),
    ['[agent:team] test runner of team: runner-1, wire push, hands full, gate off, run 21 min (default), queue 15 min hands, 5 min gate (default), exclusive on — reachable, suite capability, queue 3, env box-1 linux/arm64 node v22.11.0 key 0123456789ab']);
  const before = fs.readFileSync(f.file, 'utf8');
  for (const bad of ['yes', 'true', '']) {
    assert.deepStrictEqual(await f.verb('lead', `[agent:team runner exclusive:${bad}]`), [`[agent:team] error: exclusive must be on or off — not "${bad}"`], bad);
  }
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner exclusive:on exclusive:off]'), ['[agent:team] error: name exclusive: once per [agent:team runner] intent']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner exclusive:on gate:shadow]'),
    ['[agent:team] error: set run:, queue:, exclusive:, arch:, hand-env:, verify-env: and merge-env: in their own [agent:team runner] intent, apart from the peer, hands, gate and fallback']);
  assert.strictEqual(fs.readFileSync(f.file, 'utf8'), before, 'refusals write nothing');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner exclusive:off]'), ['[agent:team] test runner of team: run 21 min (default), queue 15 min hands, 5 min gate (default)']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

test('t2428: the parser keeps the first exclusive: token and marks a repeat', () => {
  const p = registry.parseWithRegistry('[agent:team runner exclusive:on exclusive:off]');
  assert.deepStrictEqual([p.exclusive, p.exclusiveRepeated, p.value], ['on', true, null]);
  assert.deepStrictEqual(['exclusive' in registry.parseWithRegistry('[agent:team runner run:30]'), 'exclusiveRepeated' in registry.parseWithRegistry('[agent:team runner exclusive:on]')], [false, false]);
});

for (const [name, extra, want] of [['no key', {}, [undefined, undefined]], ['exclusive', { exclusive: true }, [true, true]]]) {
  test(`t2428: gate submits with ${name} carry exclusive ${JSON.stringify(want)} (shadow, box decide)`, async () => {
    const seen = [];
    const shadow = async (o) => { seen.push(o.exclusive); return null; };
    const run = async (o) => { seen.push(o.exclusive); return { unknown: 'stub', res: null, record: null }; };
    const s = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', gate: 'shadow', ...extra } }, peers: [SUITE_PEER], shadow });
    await s.m._shadowSubmit(s.tm.loadManifest('team'), { id: 't1' }, '/w', {});
    const b = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', gate: 'on', box: true, ...extra } }, peers: [SUITE_PEER], run });
    require('../team-box').writeBox(path.dirname(b.file), 'FROM node:25-bookworm\nRUN true\n');
    await b.m._boxDecide(b.tm.loadManifest('team'), { id: 't1' }, '/w', {});
    assert.deepStrictEqual(seen, want);
  });
}

test('t2604: a hand run with alone:false in flight leaves the shadow and verify submits stamped from the team setting', async () => {
  const { createChannelHost } = require('../suite-client');
  const seen = [];
  const hands = [];
  const releases = [];
  const run = async (o) => {
    if (o.kind === 'hand') {
      hands.push(['exclusive' in o, o.exclusiveFrom]);
      return new Promise((r) => { releases.push(r); });
    }
    seen.push(['verify', o.exclusive]);
    return { unknown: 'stub', res: null, record: null };
  };
  const shadow = async (o) => { seen.push(['shadow', o.exclusive]); return null; };
  const handIn = async (fx) => {
    const dir = fs.realpathSync(mkTmpRoot('t2604-hand-'));
    const host = createChannelHost({
      client: { run, cancel: async () => ({ ok: true }) }, team: { ...fx.tm.loadManifest('team'), root: dir }, seat: 'hand-1',
      listWorktrees: async () => ({ ok: true, worktrees: [{ path: dir }] }),
      resolvePeer: () => ({ peer: 'p1', wire: 'push', name: 'runner-1' }), send: () => {},
    });
    const before = hands.length;
    host.onMessage({ op: 'suite', measure: dir, scope: 'full', files: [], flags: {}, local: false, alone: false });
    for (let i = 0; i < 50 && hands.length === before; i += 1) await new Promise((r) => setImmediate(r));
  };
  const s = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'all', gate: 'shadow', exclusive: true } }, peers: [SUITE_PEER], shadow, run });
  await handIn(s);
  await s.m._shadowSubmit(s.tm.loadManifest('team'), { id: 't1' }, '/w', {});
  const b = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'all', gate: 'on', box: true, exclusive: true } }, peers: [SUITE_PEER], run });
  require('../team-box').writeBox(path.dirname(b.file), 'FROM node:25-bookworm\nRUN true\n');
  await handIn(b);
  await b.m._boxDecide(b.tm.loadManifest('team'), { id: 't1' }, '/w', {});
  assert.deepStrictEqual(hands, [[false, 'call'], [false, 'call']], 'ENTER: both hand runs were in flight without the flag');
  assert.deepStrictEqual(seen, [['shadow', true], ['verify', true]]);
  for (const r of releases) r({ unknown: 'released', res: null, record: null });
});

test('t2888: runner lane <name> run: env: sets a lane with the words after the bracket as argv, replaces it, lists it bare and removes it with off', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane long run:50 env:A=1 env:B=two] --long --grep=slow'),
    ['[agent:team] lane long of team set: run 50 min, argv --long --grep=slow, env A B']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', lanes: { long: { argv: ['--long', '--grep=slow'], env: { A: '1', B: 'two' }, runMs: 3000000 } } });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane long run:240]'), ['[agent:team] lane long of team replaced: run 240 min, argv (none), env (none)']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane soak run:1] x'), ['[agent:team] lane soak of team set: run 1 min, argv x, env (none)']);
  const bare = (await f.verb('lead', '[agent:team runner]'))[0].split('\n');
  assert.strictEqual(bare[bare.length - 1], 'lanes: long (run 240 min, argv (none), env (none)); soak (run 1 min, argv x, env (none))');
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane long off]'), ['[agent:team] lane long removed from team']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane soak off]'), ['[agent:team] lane soak removed from team']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

const LANE_VERB_REFUSALS = [
  ['no name', '[agent:team runner lane]', 'error: name the lane — [agent:team runner lane <name> run:<minutes> env:KEY=VALUE] <arguments>, or [agent:team runner lane <name> off]'],
  ['a bad name', '[agent:team runner lane Long run:5]', 'error: a lane name is 1 to 32 lowercase letters, digits or -, starting with a letter or digit — not "Long"'],
  ['no run:', '[agent:team runner lane long] --x', 'error: a lane needs run:<minutes>, a whole number from 1 to 240'],
  ['run:0', '[agent:team runner lane long run:0]', 'error: a lane needs run:<minutes>, a whole number from 1 to 240 — not "0"'],
  ['run:241', '[agent:team runner lane long run:241]', 'error: a lane needs run:<minutes>, a whole number from 1 to 240 — not "241"'],
  ['run: twice', '[agent:team runner lane long run:5 run:6]', 'error: name run: once per [agent:team runner lane] intent'],
  ['a CLODEX_ env key', '[agent:team runner lane long run:5 env:CLODEX_X=1]', 'error: lane long: env key not allowed: CLODEX_X'],
  ['a reserved env key', '[agent:team runner lane long run:5 env:PATH=/x]', 'error: lane long: env key not allowed: PATH'],
  ['an env token without =', '[agent:team runner lane long run:5 env:A]', 'error: env takes KEY=VALUE — not "A"'],
  ['a bad argv word', '[agent:team runner lane long run:5] ok $(rm)', 'error: lane long: argv is at most 16 words of letters, digits and . _ = : / @ , + -, each at most 128 characters'],
  ['17 argv words', `[agent:team runner lane long run:5] ${Array.from({ length: 17 }, (_, i) => `a${i}`).join(' ')}`, 'error: lane long: argv is at most 16 words of letters, digits and . _ = : / @ , + -, each at most 128 characters'],
  ['another key', '[agent:team runner lane long run:5 hands:all]', 'error: a lane takes only run: and env: — not "hands:all"'],
  ['argv inside the bracket', '[agent:team runner lane long run:5 --x]', 'error: the lane\'s arguments go after the bracket — not "--x" inside it'],
  ['off of an unknown lane', '[agent:team runner lane nope off]', 'error: team team has no lane nope'],
  ['off with more', '[agent:team runner lane nope off run:5]', 'error: lane nope off takes nothing else — [agent:team runner lane <name> run:<minutes> env:KEY=VALUE] <arguments>, or [agent:team runner lane <name> off]'],
];

for (const [name, line, want] of LANE_VERB_REFUSALS) {
  test(`t2888: runner lane refuses ${name} and writes nothing`, async () => {
    const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
    assert.deepStrictEqual(await f.verb('lead', line), [`[agent:team] ${want}`]);
    assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
  });
}

test('t2888: runner lane with no runner set is refused, and a ninth lane is refused', async () => {
  assert.deepStrictEqual(await mkVerbFixture().verb('lead', '[agent:team runner lane long run:5]'), ['[agent:team] error: no test runner is set — name one first with [agent:team runner <peer>]']);
  const lanes = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`l${i}`, { argv: [], runMs: 60000 }]));
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', lanes } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane l9 run:5]'), ['[agent:team] error: team team already has 8 lanes, the most a team can define']);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane l0 run:5]'), ['[agent:team] lane l0 of team replaced: run 5 min, argv (none), env (none)']);
});

test('t2888: runner lane is the lead\'s: a hand gets the same answer as for run: and team.json is unchanged', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  const other = await f.verb('hand', '[agent:team runner run:30]');
  assert.ok(other.length === 1 && !other[0].includes('test runner of team'), `ENTER: run: is refused to a hand: ${other}`);
  assert.deepStrictEqual(await f.verb('hand', '[agent:team runner lane long run:5]'), other);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

test('t2888: a hand-written invalid lane is dropped alone and the bare line names why', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', lanes: { ok: { argv: ['x'], runMs: 60000 }, bad: { argv: [], runMs: 0 } } } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(f.tm.loadManifest('team').testRunner.lanes, { ok: { argv: ['x'], runMs: 60000 } });
  const bare = (await f.verb('lead', '[agent:team runner]'))[0].split('\n');
  assert.deepStrictEqual(bare.slice(-2), ['lanes: ok (run 1 min, argv x, env (none))', 'lane "bad" in team.json is invalid and ignored: run must be whole minutes from 1 to 240']);
});

test('t2899: a lane env value with slashes and dots is accepted and stored as written', async () => {
  const f = mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full' } }, peers: [SUITE_PEER], reach: INFO });
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner lane kit run:5 env:AVH_X=/job/tree/.shares/kit]'), ['[agent:team] lane kit of team set: run 5 min, argv (none), env AVH_X']);
  assert.deepStrictEqual(disk(f.file).testRunner.lanes, { kit: { argv: [], env: { AVH_X: '/job/tree/.shares/kit' }, runMs: 300000 } });
});

const shareFixture = (shares, reach = INFO) => mkVerbFixture({ manifestExtra: { testRunner: { peer: 'runner-1', hands: 'full', ...(shares ? { shares } : {}) } }, peers: [SUITE_PEER], reach });

test('t2899: runner share <name> <version> adds a row', async () => {
  const f = shareFixture(null);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share kit 1.2]'), ['[agent:team] share kit of team set: version 1.2']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full', shares: [{ share: 'kit', version: '1.2' }] });
});

test('t2899: runner share <name> <version> replaces the version of a share already asked for, in place', async () => {
  const f = shareFixture([{ share: 'kit', version: '1.2' }, { share: 'data', version: 'v3' }]);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share kit 1.3]'), ['[agent:team] share kit of team replaced: version 1.3']);
  assert.deepStrictEqual(disk(f.file).testRunner.shares, [{ share: 'kit', version: '1.3' }, { share: 'data', version: 'v3' }]);
});

test('t2899: runner share <name> off removes the row, and the last one removes the key', async () => {
  const f = shareFixture([{ share: 'kit', version: '1.2' }, { share: 'data', version: 'v3' }]);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share kit off]'), ['[agent:team] share kit removed from team']);
  assert.deepStrictEqual(disk(f.file).testRunner.shares, [{ share: 'data', version: 'v3' }]);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share data off]'), ['[agent:team] share data removed from team']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

test('t2899: a ninth share is refused with the reason, and replacing one of the eight still works', async () => {
  const eight = Array.from({ length: 8 }, (_, i) => ({ share: `s${i}`, version: 'v1' }));
  const f = shareFixture(eight);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share s8 v1]'), ['[agent:team] error: team team already asks for 8 shares, the most a team can ask for']);
  assert.deepStrictEqual(disk(f.file).testRunner.shares, eight);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share s0 v2]'), ['[agent:team] share s0 of team replaced: version v2']);
});

test('t2899: a bad share name is refused and writes nothing', async () => {
  const f = shareFixture(null);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share .. v1]'), ['[agent:team] error: a share name is 1 to 64 letters, digits, . _ or -, and not only dots — not ".."']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

test('t2899: a bad share version is refused and writes nothing', async () => {
  const f = shareFixture(null);
  assert.deepStrictEqual(await f.verb('lead', '[agent:team runner share kit 1/2]'), ['[agent:team] error: a share version is 1 to 64 letters, digits, . _ or - — not "1/2"']);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

test('t2899: runner share is the lead\'s: a hand gets the same answer as for run: and team.json is unchanged', async () => {
  const f = shareFixture(null);
  const other = await f.verb('hand', '[agent:team runner run:30]');
  assert.ok(other.length === 1 && !other[0].includes('test runner of team'), `ENTER: run: is refused to a hand: ${other}`);
  assert.deepStrictEqual(await f.verb('hand', '[agent:team runner share kit 1.2]'), other);
  assert.deepStrictEqual(disk(f.file).testRunner, { peer: 'runner-1', hands: 'full' });
});

const SHARES_ASKED = [{ share: 'kit', version: '1.2' }, { share: 'data', version: 'v3' }];
for (const [state, reach, want] of [
  ['offered and not offered', { ok: true, info: { ...INFO.info, shares: [{ name: 'kit', version: '1.2' }, { name: 'data', version: 'v2' }] } }, 'shares: kit@1.2 offered; data@v3 not offered'],
  ['runner unreachable', { ok: false, why: 'connection refused' }, 'shares: kit@1.2 runner unreachable; data@v3 runner unreachable'],
]) {
  test(`t2899: bare runner lists each share asked for as ${state} against the runner's info.shares`, async () => {
    const f = shareFixture(SHARES_ASKED, reach);
    const bare = (await f.verb('lead', '[agent:team runner]'))[0].split('\n');
    assert.strictEqual(bare[bare.length - 1], want);
  });
}
