'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createTeamManifest, normalizeLinkPaths } = require('../team-manifest');
const { git, SUITE_STUBS } = require('./lib/ticket-auto-merge-fixture');
const { candidateFixture, isCandidate } = require('./lib/merge-candidate-fixture');
const { mkTmpRoot } = require('./lib/tmp-roots');

const SETUP_RUN = 'made-up-install --zq-run-literal';
const ENV_VALUE = 'zq-env-literal';
const ENV_NAME = 'ZQ_ENV_NAME';
const ROLES = { lead: { brief: 'the lead' }, hand: { brief: 'the hand', dispatch: 'worktree' } };
const setupOf = (paths) => ({ run: SETUP_RUN, key: ['pkg/zq-lock.json'], paths });
const SEVENTEEN = 'p1 p2 p3 p4 p5 p6 p7 p8 p9 p10 p11 p12 p13 p14 p15 p16 p17'.split(' ');

const disk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function mkHome(extra = {}) {
  const home = mkTmpRoot('clodex-link-paths-home-');
  const root = mkTmpRoot('clodex-link-paths-root-');
  const dir = path.join(home, 'teams', 'team');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'team.json');
  fs.writeFileSync(file, JSON.stringify({ root, lead: 'lead', roles: ROLES, version: 3, ...extra }));
  return { root, file, tm: createTeamManifest({ fs, clodexHome: home }) };
}

function quietly(fn) {
  const warned = [];
  const orig = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  try { return { value: fn(), warned }; } finally { console.warn = orig; }
}

for (const [name, input, want] of [
  ['a valid list', ['pkg/node_modules', 'web/node_modules'], ['pkg/node_modules', 'web/node_modules']],
  ['duplicate entries, order kept', ['web/node_modules', 'pkg/node_modules', 'web/node_modules'], ['web/node_modules', 'pkg/node_modules']],
  ['16 entries', SEVENTEEN.slice(0, 16), 'p1 p2 p3 p4 p5 p6 p7 p8 p9 p10 p11 p12 p13 p14 p15 p16'.split(' ')],
]) {
  test(`linkPaths accepted: ${name}`, () => {
    assert.deepStrictEqual(normalizeLinkPaths(input), want);
    const team = mkHome({ linkPaths: input }).tm.loadManifest('team');
    assert.deepStrictEqual([team.linkPaths, team.droppedFields], [want, []]);
  });
}

for (const [name, input] of [
  ['17 entries', SEVENTEEN],
  ['an absolute path', ['pkg/node_modules', '/abs/node_modules']],
  ['a .. segment', ['pkg/node_modules', 'pkg/../../node_modules']],
  ['not an array', 'pkg/node_modules'],
]) {
  test(`linkPaths dropped whole and reported, warned once: ${name}`, () => {
    assert.strictEqual(normalizeLinkPaths(input), null);
    const { tm } = mkHome({ linkPaths: input });
    const { value: team, warned } = quietly(() => { tm.loadManifest('team'); return tm.loadManifest('team'); });
    assert.strictEqual('linkPaths' in team, false);
    assert.deepStrictEqual(team.droppedFields, [{ role: null, field: 'linkPaths', status: 'invalid', remedy: null }]);
    assert.strictEqual(warned.length, 1);
    assert.match(warned[0], /linkPaths is invalid and ignored as a whole/);
  });
}

test('linkPaths absent: no key on the loaded team', () => {
  assert.strictEqual('linkPaths' in mkHome().tm.loadManifest('team'), false);
});

for (const [name, own, paths, want] of [
  ['node_modules at the root is left out', undefined, ['node_modules', 'pkg/node_modules'], ['pkg/node_modules']],
  ['the tree itself and ./node_modules are left out', undefined, ['.', './node_modules', 'pkg/node_modules'], ['pkg/node_modules']],
  ['the own entries come first, no duplicate', ['web/node_modules', 'pkg/node_modules'], ['pkg/node_modules', 'api/node_modules'], ['web/node_modules', 'pkg/node_modules', 'api/node_modules']],
]) {
  test(`off copies the link folders of setup.paths into linkPaths: ${name}`, () => {
    const { root, file, tm } = mkHome({ trunk: 'main', maxHands: 2, ...(own ? { linkPaths: own } : {}), testRunner: { peer: 'runner-1', setup: setupOf(paths), env: { [ENV_NAME]: ENV_VALUE } } });
    assert.deepStrictEqual(tm.loadManifest('team').testRunner.setup.paths, paths, 'ENTER: the block loads');
    const m = tm.setTeamTestRunner('team', null);
    assert.deepStrictEqual(disk(file), { root, lead: 'lead', roles: ROLES, version: 3, trunk: 'main', maxHands: 2, linkPaths: want });
    assert.deepStrictEqual([m.linkPaths, 'testRunner' in m], [want, false]);
  });
}

test('off with nothing to copy writes no linkPaths and leaves the team\'s own list alone', () => {
  const a = mkHome({ testRunner: { peer: 'runner-1', setup: setupOf(['node_modules']) } });
  a.tm.setTeamTestRunner('team', null);
  assert.deepStrictEqual(disk(a.file), { root: a.root, lead: 'lead', roles: ROLES, version: 3 });
  const b = mkHome({ linkPaths: ['web/node_modules'], testRunner: { peer: 'runner-1' } });
  b.tm.setTeamTestRunner('team', null);
  assert.deepStrictEqual(disk(b.file), { root: b.root, lead: 'lead', roles: ROLES, version: 3, linkPaths: ['web/node_modules'] });
});

for (const [name, own, why] of [
  ['the merged list would hold 17 entries', SEVENTEEN.slice(0, 16), 'linkPaths together with the folders of its setup.paths would hold 17 entries and is not valid'],
  ['the team\'s own linkPaths is not a list', 'web/node_modules', 'linkPaths is not a list'],
  ['the team\'s own linkPaths holds a bad path', ['../out'], 'linkPaths together with the folders of its setup.paths would hold 2 entries and is not valid'],
]) {
  test(`off is refused and the file keeps its bytes: ${name}`, () => {
    const { file, tm } = mkHome({ linkPaths: own, testRunner: { peer: 'runner-1', setup: setupOf(['pkg/node_modules']) } });
    const before = fs.readFileSync(file);
    let err = null;
    quietly(() => { try { tm.setTeamTestRunner('team', null); } catch (e) { err = e; } });
    assert.strictEqual(err && err.message, `testRunner is not removed and nothing is written: ${why}; it must be a list of at most 16 relative paths with no .. or empty segment and no leading / or - — correct linkPaths in team.json first (${file})`);
    assert.strictEqual(before.equals(fs.readFileSync(file)), true);
  });
}

test('off on a block the validator drops removes it and copies nothing', () => {
  const { root, file, tm } = mkHome({ testRunner: { peer: 'runner-1', zqUnknown: 1, setup: setupOf(['pkg/node_modules']) } });
  quietly(() => {
    assert.strictEqual('testRunner' in tm.loadManifest('team'), false, 'ENTER: the block is dropped');
    tm.setTeamTestRunner('team', null);
  });
  assert.deepStrictEqual(disk(file), { root, lead: 'lead', roles: ROLES, version: 3 });
});

SUITE_STUBS.needsDep = 'try { require(require("path").join(process.cwd(), "pkg", "index.js")); console.log("TOTALS: 5 pass, 0 fail, 5 tests"); process.exit(0); }\n'
  + 'catch (e) { console.error(e.code); console.log("\\u2716 pkg loads (1ms)"); console.log("TOTALS: 4 pass, 1 fail, 5 tests"); process.exit(1); }\n';

const BLOCK = { peer: 'runner-1', hands: 'off', gate: 'off', wire: 'push', setup: setupOf(['node_modules', 'pkg/node_modules']) };

function loopFixture(suites, pre, extra) {
  const seen = [];
  const look = (kind, cwd) => {
    const p = path.join(cwd, 'pkg', 'node_modules');
    let is = 'absent';
    try { is = fs.lstatSync(p).isSymbolicLink() ? 'link' : 'dir'; } catch { is = 'absent'; }
    seen.push([kind, isCandidate(cwd), is, is === 'link' && fs.realpathSync(p) === fs.realpathSync(path.join(c.repo.dir, 'pkg', 'node_modules'))]);
  };
  const c = candidateFixture(suites, {
    pre, ticketOver: { verdict: 'ACCEPT', mustFix: null, reviewRound: 1, loopStep: undefined },
    during: (x, n) => look('candidate', x.candidateRuns()[n - 1].cwd),
    onTrunk: (x) => look('trunk', x.trunkRuns().at(-1).cwd),
  });
  const root = c.repo.dir;
  fs.mkdirSync(path.join(root, 'pkg'));
  fs.writeFileSync(path.join(root, 'pkg', 'index.js'), "require('dep');\n");
  fs.writeFileSync(path.join(root, 'pkg', 'package.json'), JSON.stringify({ name: 't', dependencies: { dep: '1.0.0' } }));
  git(root, ['add', 'pkg/index.js', 'pkg/package.json']);
  git(root, ['commit', '-q', '-m', 'packages']);
  fs.mkdirSync(path.join(root, 'pkg', 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'pkg', 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
  const { f } = c;
  fs.mkdirSync(path.dirname(f.team.file), { recursive: true });
  fs.writeFileSync(f.team.file, JSON.stringify({ root, lead: 'lead', roles: ROLES, version: 3, ...extra }));
  const tm = createTeamManifest({ fs, clodexHome: f.home });
  Object.assign(f.deps, { setTeamTestRunner: tm.setTeamTestRunner, parkTeamTestRunner: tm.parkTeamTestRunner });
  const said = [];
  const off = () => f.m._handleTeamRunner(tm.loadManifest('team'), { type: 'team', sub: 'runner', value: 'off', hands: null, gate: null, body: '' }, (t) => said.push(t));
  const settle = () => {
    const now = tm.loadManifest('team');
    for (const k of ['testRunner', 'linkPaths']) {
      if (now[k]) f.team[k] = now[k]; else delete f.team[k];
    }
    return [!!now.testRunner, now.linkPaths];
  };
  return { c, seen, tm, off, said, settle };
}

test('after off a merge candidate checkout still has the subfolder packages linked and lands green', async () => {
  const x = loopFixture(['needsDep'], 'needsDep', { testRunner: BLOCK });
  await x.off();
  assert.deepStrictEqual(x.settle(), [false, ['pkg/node_modules']], 'ENTER: the block is gone');
  await x.c.run();
  assert.deepStrictEqual(x.seen, [['candidate', true, 'link', true]]);
  assert.deepStrictEqual([x.c.f.landed().length, x.c.f.esc().length], [1, 0]);
});

test('after off the trunk checkout made under a red candidate has the subfolder packages linked too', async () => {
  const x = loopFixture(['red'], 'red', { testRunner: BLOCK });
  await x.off();
  assert.deepStrictEqual(x.settle(), [false, ['pkg/node_modules']], 'ENTER: the block is gone');
  await x.c.run();
  assert.deepStrictEqual(x.seen, [['candidate', true, 'link', true], ['candidate', true, 'link', true], ['trunk', true, 'link', true]]);
});

test('a team that never had a runner gets the links its linkPaths lists', async () => {
  const x = loopFixture(['needsDep'], 'needsDep', { linkPaths: ['pkg/node_modules'] });
  assert.deepStrictEqual(x.settle(), [false, ['pkg/node_modules']]);
  await x.c.run();
  assert.deepStrictEqual(x.seen, [['candidate', true, 'link', true]]);
  assert.strictEqual(x.c.f.landed().length, 1);
});

test('_linkSetupPaths links the union of linkPaths and setup.paths once each, and refuses the same paths in both', () => {
  const { c } = loopFixture(['green'], 'green', {});
  const root = c.repo.dir;
  fs.mkdirSync(path.join(root, 'web', 'node_modules'), { recursive: true });
  const tree = fs.realpathSync(mkTmpRoot('clodex-link-paths-tree-'));
  const team = { root, linkPaths: ['web/node_modules', '../x', 'gone/node_modules', 'node_modules'], testRunner: { setup: { paths: ['gone/node_modules', '../x', 'pkg/node_modules'] } } };
  assert.deepStrictEqual(c.f.m._linkSetupPaths(team, tree), [
    'setup path "../x" refused: not a relative path inside the tree',
    `setup path gone/node_modules not linked: ${path.join(root, 'gone', 'node_modules')} does not exist — install it in the team root`,
  ]);
  assert.deepStrictEqual(fs.readdirSync(tree).sort(), ['pkg', 'web']);
  const outside = fs.realpathSync(mkTmpRoot('clodex-link-paths-outside-'));
  const tree2 = fs.realpathSync(mkTmpRoot('clodex-link-paths-tree-'));
  fs.symlinkSync(outside, path.join(tree2, 'web'));
  assert.deepStrictEqual(c.f.m._linkSetupPaths({ root, linkPaths: ['web/node_modules'] }, tree2), [`setup path web/node_modules refused: ${path.join(tree2, 'web')} resolves outside the tree`]);
  assert.deepStrictEqual(fs.readdirSync(outside), []);
});

const ENDS = ' [agent:team runner drop] deletes them.';
const GONE = `runner-1 is no known peer now, so naming it does not bring them back; they stay in team.json (parkedRunner).${ENDS}`;
for (const [name, testRunner, want] of [
  ['setup, env and box, with a folder kept', { ...BLOCK, env: { [ENV_NAME]: ENV_VALUE }, box: true }, `peer, hands, gate, wire, setup, env, box. ${GONE} Its link folders were kept as linkPaths: pkg/node_modules.`],
  ['setup and env, nothing to copy', { peer: 'runner-1', setup: setupOf(['node_modules']), env: { [ENV_NAME]: ENV_VALUE } }, `peer, setup, env. ${GONE}`],
  ['box only', { peer: 'runner-1', box: false }, `peer, box. ${GONE}`],
  ['a dropped block: its keys are named, no folder is kept', { peer: 'runner-1', zqUnknown: 1, setup: setupOf(['pkg/node_modules']) },
    `peer, setup, 1 unknown key. The block was ignored as invalid; it is parked as it stood and does not come back until it is corrected in team.json (parkedRunner).${ENDS}`],
  ['none of them', { peer: 'runner-1', hands: 'full' }, `peer, hands. ${GONE}`],
]) {
  test(`the reply to off names the keys it parked and none of their values: ${name}`, async () => {
    const { off, said, c } = loopFixture(['green'], 'green', { testRunner });
    const logged = [];
    for (const k of ['info', 'warn', 'error', 'debug']) c.f.deps.log[k] = (...a) => logged.push(a.join(' '));
    const warned = [];
    const orig = console.warn;
    console.warn = (...a) => warned.push(a.join(' '));
    try { await off(); } finally { console.warn = orig; }
    assert.deepStrictEqual(said, [`test runner of team removed\nIts settings are parked in team.json: ${want}`]);
    for (const secret of [SETUP_RUN, ENV_VALUE, ENV_NAME, 'zq-lock']) assert.strictEqual([...said, ...logged, ...warned].join('\n').includes(secret), false, secret);
  });
}

test('a refused off cancels nothing and says so to nobody but the caller', async () => {
  const { off, said, c } = loopFixture(['green'], 'green', { linkPaths: SEVENTEEN.slice(0, 16), testRunner: BLOCK });
  const calls = [];
  c.f.m._cancelBoxRuns = () => calls.push('cancel');
  c.f.m._reverifyBoxHeld = () => { calls.push('reverify'); return 0; };
  await assert.rejects(off(), /testRunner is not removed and nothing is written: .* would hold 17 entries/);
  assert.deepStrictEqual([calls, said, 'testRunner' in disk(c.f.team.file)], [[], [], true]);
});
