'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createTeamManifest, mergeLaneOf, normalizeMergeLane, testsBeforeMerge, reviewsBeforeSuite } = require('../team-manifest');
const { createSessionManager } = require('../session-manager');
const { intentEnabled } = require('../intent-catalog');
const registry = require('../intent-registry');
const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');

const disk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function mkTeams(extras = { shop: {} }) {
  const home = mkTmpRoot('clodex-lane-home-');
  const teams = {};
  for (const [name, extra] of Object.entries(extras)) {
    const root = mkTmpRoot(`clodex-lane-${name}-`);
    const dir = path.join(home, 'teams', name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'team.json');
    fs.writeFileSync(file, JSON.stringify({
      root, lead: `${name}-lead`,
      roles: { lead: { brief: 'the lead' }, hand: { brief: 'the hand', dispatch: 'worktree' } },
      ...extra,
    }));
    teams[name] = { root, file };
  }
  return { home, teams, tm: createTeamManifest({ fs, clodexHome: home }) };
}

function quietly(fn) {
  const warns = [];
  const orig = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try { return { value: fn(), warns }; } finally { console.warn = orig; }
}

for (const [input, want] of [
  ['post', 'post'], ['candidate', 'candidate'],
  ['Candidate', null], ['off', null], ['', null], [true, null], [['post'], null], [undefined, null], [null, null],
]) {
  test(`normalizeMergeLane(${JSON.stringify(input)}) is ${JSON.stringify(want)}`, () => {
    assert.strictEqual(normalizeMergeLane(input), want);
  });
}

for (const [label, extra, key, lane] of [
  ['absent', {}, undefined, 'post'],
  ['null', { mergeLane: null }, undefined, 'post'],
  ['post', { mergeLane: 'post' }, 'post', 'post'],
  ['candidate', { mergeLane: 'candidate' }, 'candidate', 'candidate'],
  ['review-first', { mergeLane: 'review-first' }, 'review-first', 'review-first'],
]) {
  test(`loadManifest: mergeLane ${label} reads as ${lane} and reports nothing dropped`, () => {
    const team = mkTeams({ shop: extra }).tm.loadManifest('shop');
    assert.strictEqual(team.mergeLane, key);
    assert.strictEqual('mergeLane' in team, key !== undefined);
    assert.strictEqual(mergeLaneOf(team), lane);
    assert.deepStrictEqual(team.droppedFields, []);
  });
}

for (const junk of ['merge-queue', true, ['candidate']]) {
  test(`loadManifest: mergeLane ${JSON.stringify(junk)} is dropped, reported once and reads as post`, () => {
    const { tm } = mkTeams({ shop: { mergeLane: junk } });
    const { value: team, warns } = quietly(() => { tm.loadManifest('shop'); return tm.loadManifest('shop'); });
    assert.strictEqual('mergeLane' in team, false);
    assert.strictEqual(mergeLaneOf(team), 'post');
    assert.deepStrictEqual(team.droppedFields, [{ role: null, field: 'mergeLane', status: 'invalid', remedy: null }]);
    assert.strictEqual(warns.length, 1);
    assert.match(warns[0], /mergeLane is invalid and ignored; the merge lane is post — it must be post or candidate/);
  });
}

test('mergeLaneOf: no team, or a value the manifest never validated, is post', () => {
  assert.strictEqual(mergeLaneOf(null), 'post');
  assert.strictEqual(mergeLaneOf({ mergeLane: 'junk' }), 'post');
});

test('setTeamMergeLane writes both values and refuses anything else without writing', () => {
  const { tm, teams } = mkTeams();
  assert.strictEqual(tm.setTeamMergeLane('shop', 'candidate').mergeLane, 'candidate');
  assert.strictEqual(disk(teams.shop.file).mergeLane, 'candidate');
  for (const bad of ['merge-queue', '', null, undefined]) {
    assert.throws(() => tm.setTeamMergeLane('shop', bad), /mergeLane must be one of post \| candidate/);
  }
  assert.strictEqual(disk(teams.shop.file).mergeLane, 'candidate');
  assert.strictEqual(tm.setTeamMergeLane('shop', 'post').mergeLane, 'post');
  assert.strictEqual(disk(teams.shop.file).mergeLane, 'post');
});

test('parse: [agent:team merge-lane] carries the value, bare is null and it takes no body', () => {
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:team merge-lane candidate]'),
    { type: 'team', sub: 'merge-lane', value: 'candidate', body: '' });
  assert.deepStrictEqual(registry.parseWithRegistry('[agent:team merge-lane]'),
    { type: 'team', sub: 'merge-lane', value: null, body: '' });
  assert.strictEqual(registry.bodyModeFor(registry.parseWithRegistry('[agent:team merge-lane post]')), 'none');
});

function mkVerbFixture(extras) {
  const { home, teams, tm } = mkTeams(extras);
  const teamAt = (cwd) => Object.keys(teams).find((n) => cwd === teams[n].root) || null;
  const SessionManager = createSessionManager({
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
    resolveTeam: (cwd) => (teamAt(cwd) ? tm.loadManifest(teamAt(cwd)) : null),
    findProjectRoot: (cwd) => (teamAt(cwd) ? cwd : null),
    teamsDir: path.join(home, 'teams'),
    refreshAppMenu: () => {},
    setTeamMergeLane: tm.setTeamMergeLane,
  });
  const m = new SessionManager();
  const injected = [];
  m._injectText = (s, text) => { injected.push(text); };
  m._broadcast = () => {};
  m._sendToSession = () => {};
  const verb = (name, cwd, line) => {
    injected.length = 0;
    const seat = { name, type: 'claude', agentType: 'claude', cwd, pty: { pid: 1 }, activityState: 'idle' };
    m.sessions.set(name, seat);
    m._handleTeam(seat, registry.parseWithRegistry(line));
    return injected.slice();
  };
  return { verb, teams };
}

test('_handleTeamMergeLane: bare shows the default, a set stores the value, bare then says it is set', () => {
  const { verb, teams } = mkVerbFixture({ shop: {} });
  const lead = (line) => verb('shop-lead', teams.shop.root, line);
  assert.deepStrictEqual(lead('[agent:team merge-lane]'),
    ['[agent:team] merge lane of shop: post (merge first, then the suite on the trunk) — the default; not set; [agent:team merge-lane post|candidate|review-first] sets it']);
  assert.strictEqual('mergeLane' in disk(teams.shop.file), false);
  assert.deepStrictEqual(lead('[agent:team merge-lane candidate]'),
    ['[agent:team] merge lane of shop set to candidate — each merge that starts from now on is tested before the trunk moves; staging tickets keep their own order']);
  assert.strictEqual(disk(teams.shop.file).mergeLane, 'candidate');
  assert.deepStrictEqual(lead('[agent:team merge-lane]'),
    ['[agent:team] merge lane of shop: candidate (the suite runs on the would-be merge commit before the trunk moves) — set in team.json; [agent:team merge-lane post|candidate|review-first] sets it']);
  assert.deepStrictEqual(lead('[agent:team merge-lane post]'),
    ['[agent:team] merge lane of shop set to post (merge first, then the suite on the trunk)']);
  assert.strictEqual(disk(teams.shop.file).mergeLane, 'post');
  assert.deepStrictEqual(lead('[agent:team merge-lane]'),
    ['[agent:team] merge lane of shop: post (merge first, then the suite on the trunk) — set in team.json; [agent:team merge-lane post|candidate|review-first] sets it']);
});

test('_handleTeamMergeLane: review-first is stored and says the review comes with no suite first', () => {
  const { verb, teams } = mkVerbFixture({ shop: {} });
  const lead = (line) => verb('shop-lead', teams.shop.root, line);
  assert.deepStrictEqual(lead('[agent:team merge-lane review-first]'),
    ['[agent:team] merge lane of shop set to review-first — a ticket closed from now on goes to review with no suite first, and each merge that starts from now on is tested before the trunk moves; staging tickets keep their own order']);
  assert.strictEqual(disk(teams.shop.file).mergeLane, 'review-first');
  assert.match(lead('[agent:team merge-lane]')[0], /^\[agent:team\] merge lane of shop: review-first \(no suite before the review; the suite runs once, on the accepted would-be merge, before the trunk moves\) — set in team\.json/);
});

test('testsBeforeMerge, reviewsBeforeSuite: which lanes test the would-be merge, and which review before any suite', () => {
  const of = (mergeLane) => [testsBeforeMerge({ mergeLane }), reviewsBeforeSuite({ mergeLane })];
  assert.deepStrictEqual([of('post'), of('candidate'), of('review-first'), of('junk')], [[false, false], [true, false], [true, true], [false, false]]);
});

test('_handleTeamMergeLane: an unknown value, a non-lead and another team\'s lead are refused and nothing is written', () => {
  const { verb, teams } = mkVerbFixture({ shop: { mergeLane: 'post' }, mill: {} });
  const before = { shop: disk(teams.shop.file), mill: disk(teams.mill.file) };
  assert.deepStrictEqual(verb('shop-lead', teams.shop.root, '[agent:team merge-lane queue]'),
    ['[agent:team] error: merge lane must be post or candidate or review-first, not "queue"']);
  for (const who of ['hand-1', 'mill-lead']) {
    assert.deepStrictEqual(verb(who, teams.shop.root, '[agent:team merge-lane candidate]'),
      ['[agent:team] error: only the team lead (shop-lead) can edit team metadata']);
  }
  assert.deepStrictEqual({ shop: disk(teams.shop.file), mill: disk(teams.mill.file) }, before);
  verb('mill-lead', teams.mill.root, '[agent:team merge-lane candidate]');
  assert.strictEqual(disk(teams.mill.file).mergeLane, 'candidate', 'a lead sets its own team');
  assert.deepStrictEqual(disk(teams.shop.file), before.shop, 'and no other');
});

test('engine: the assembled session manager can write the lane', () => {
  const tmp = mkTmpRoot('clodex-lane-engine-');
  const root = mkTmpRoot('clodex-lane-engine-root-');
  const home = path.join(tmp, 'clodex-home');
  const file = path.join(home, 'teams', 'shop', 'team.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ root, lead: 'shop-lead', roles: { lead: { brief: 'the lead' } } }));
  const { manager } = createEngine({
    userDataPath: tmp,
    seams: { noSeed: true, registryDir: home },
    log: { info() {}, warn() {}, error() {}, debug() {} },
  });
  const injected = [];
  manager._injectText = (s, text) => { injected.push(text); };
  manager._handleTeam({ name: 'shop-lead', type: 'claude', cwd: root }, registry.parseWithRegistry('[agent:team merge-lane candidate]'));
  assert.strictEqual(injected.length, 1);
  assert.match(injected[0], /^\[agent:team\] merge lane of shop set to candidate/);
  assert.strictEqual(disk(file).mergeLane, 'candidate');
});
