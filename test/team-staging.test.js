'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createSessionManager } = require('../session-manager');
const { createTeamManifest } = require('../team-manifest');
const ticketsMod = require('../tickets-store');
const realWorktree = require('../git-worktree');
const { intentEnabled } = require('../intent-catalog');
const { parseWithRegistry } = require('../intent-registry');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z', GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z' };
const IDENT = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false'];
const g = (dir, ...args) => execFileSync('git', ['-C', dir, ...IDENT, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env: ENV }).trim();

const MASTER_SHA = 'd7c4dfb71889e135f365b8c4fb31d44809361933';
const STAGE_SHA = '1146e8265055c4a436365eba2f58c17e5e1fefc9';

function mkRepo() {
  const dir = path.join(fs.realpathSync(mkTmpRoot('clodex-staging-')), 'repo');
  fs.mkdirSync(dir);
  g(dir, 'init', '-q', '-b', 'master');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g(dir, 'add', 'a.txt');
  g(dir, 'commit', '-q', '-m', 'base');
  g(dir, 'checkout', '-q', '-b', 'stage-1');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  g(dir, 'add', 'b.txt');
  g(dir, 'commit', '-q', '-m', 'staged work');
  g(dir, 'checkout', '-q', 'master');
  return dir;
}

function writeManifest(home, name, manifest) {
  const dir = path.join(home, 'teams', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify(manifest));
  return path.join(dir, 'team.json');
}

const manifestBase = (root, extra = {}) => ({ root, lead: 'lead', roles: { lead: { template: 'fable-lead' } }, ...extra });
const fragment = (m) => ({ trunk: m.trunk, staging: m.staging, hasStaging: Object.prototype.hasOwnProperty.call(m, 'staging') });

test('setTeamStaging writes, clears on blank and off, refuses an invalid name; load drops an invalid stored value', () => {
  const home = mkTmpRoot('clodex-staging-home-');
  const file = writeManifest(home, 'shop', manifestBase(mkTmpRoot('clodex-staging-root-'), { trunk: 'master' }));
  writeManifest(home, 'bad', manifestBase(mkTmpRoot('clodex-staging-root-'), { trunk: 'master', staging: '../x' }));
  writeManifest(home, 'head', manifestBase(mkTmpRoot('clodex-staging-root-'), { staging: '@head' }));
  const tm = createTeamManifest({ fs, clodexHome: home });

  assert.deepStrictEqual(fragment(tm.loadManifest('shop')), { trunk: 'master', staging: undefined, hasStaging: false });
  assert.deepStrictEqual(fragment(tm.setTeamStaging('shop', 'stage-1')), { trunk: 'master', staging: 'stage-1', hasStaging: true });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).staging, 'stage-1');
  assert.deepStrictEqual(fragment(tm.loadManifest('shop')), { trunk: 'master', staging: 'stage-1', hasStaging: true }, 'round trip');

  assert.throws(() => tm.setTeamStaging('shop', '-x'), /staging must be a branch name matching/);
  assert.throws(() => tm.setTeamStaging('shop', '@head'), /staging must be a branch name matching/);
  assert.strictEqual(tm.loadManifest('shop').staging, 'stage-1', 'a refused write leaves the stored value');

  assert.deepStrictEqual(fragment(tm.setTeamStaging('shop', 'off')), { trunk: 'master', staging: undefined, hasStaging: false });
  assert.strictEqual('staging' in JSON.parse(fs.readFileSync(file, 'utf8')), false, 'off deletes the key');
  tm.setTeamStaging('shop', 'stage-1');
  assert.deepStrictEqual(fragment(tm.setTeamStaging('shop', '  ')), { trunk: 'master', staging: undefined, hasStaging: false });

  assert.deepStrictEqual(fragment(tm.loadManifest('bad')), { trunk: 'master', staging: undefined, hasStaging: false });
  assert.deepStrictEqual(fragment(tm.loadManifest('head')), { trunk: null, staging: undefined, hasStaging: false });
});

function mkFixture({ trunk = 'master', staging, link = false, testRunner } = {}) {
  const realRoot = mkRepo();
  const root = link ? path.join(mkTmpRoot('clodex-staging-link-'), 'work') : realRoot;
  if (link) fs.symlinkSync(realRoot, root);
  const home = mkTmpRoot('clodex-staging-home-');
  const tstore = ticketsMod.createTicketsStore({ clodexHome: home });
  const teamsDir = path.join(home, 'teams');
  const team = {
    name: 'team', root, lead: 'lead', watchdogMs: null, file: path.join(teamsDir, 'team', 'team.json'),
    roles: {
      lead: { brief: 'the lead', dispatch: 'standing' },
      hand: { brief: 'the hand', dispatch: 'worktree', template: 'clodex-team-hand' },
    },
    trunk, done: 'code', worktrees: 'sibling',
    ...(staging ? { staging } : {}),
    ...(testRunner ? { testRunner } : {}),
  };
  const store = [];
  const persistence = {
    list: () => store,
    get: (n) => store.find((e) => e.name === n) || (n === 'lead' ? { name: 'lead', extraArgs: [] } : null),
    upsert: (e) => {
      const i = store.findIndex((x) => x.name === e.name);
      if (i >= 0) store[i] = { ...store[i], ...e }; else store.push({ ...e });
    },
    remove: (n) => { const i = store.findIndex((x) => x.name === n); if (i >= 0) store.splice(i, 1); },
    setWorktree: () => {}, setStripLevel: () => {}, setAutoCompact: () => {},
  };
  const minted = [];
  const delivered = [];
  const deps = {
    knownSkillNames: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => persistence,
    getTemplates: () => ({ list: () => [{ name: 'clodex-team-hand', type: 'claude', systemPromptFile: 'clodex-team-hand' }] }),
    getAccounts: () => ({ list: () => [{ label: 'default', configDir: '/home/u/.claude' }], configDirFor: () => '/home/u/.claude' }),
    notifyOS: () => {},
    intentEnabled,
    withoutPrivilegedIntentsFor: require('../intent-registry').withoutPrivilegedIntentsFor,
    fencedLines: require('../intent-scanner').fencedLines,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    intentEnabledFor: require('../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    pluginRowFor: require('../intent-registry').pluginRowFor,
    validIntentNames: require('../intent-registry').validIntentNames,
    fs,
    path,
    os: tmpHomeOs(),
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
    resolveTeam: (cwd) => (cwd && cwd.startsWith(root) ? team : null),
    findProjectRoot: (cwd) => (cwd && cwd.startsWith(root) ? root : null),
    teamsDir,
    refreshAppMenu: () => {},
    gitWorktree: {
      ...realWorktree,
      createWorktree: async (repo, branch, opts) => { minted.push({ branch, base: opts && opts.base }); return realWorktree.createWorktree(repo, branch, opts); },
    },
    setTeamTrunk: (name, b) => { team.trunk = b; return team; },
    setTeamStaging: (name, b) => { if (b) team.staging = b; else delete team.staging; return team; },
  };
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  const injected = [];
  m._injectText = (s, text, opts) => {
    const out = opts && typeof opts.produce === 'function' ? opts.produce() : text;
    if (out != null && out !== '') injected.push(out);
  };
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m._gatedDeliver = (target, sender, body) => { delivered.push({ target, sender, body }); return { queued: true }; };
  m._deliverMessage = () => {};
  m._deliverPassive = () => {};
  m._deliverParkedActive = () => {};
  m.create = async (...args) => ({ name: args[0] });
  m.kill = async (name) => { persistence.remove(name); m.sessions.delete(name); };
  m.sessions.set('lead', { name: 'lead', type: 'claude', agentType: 'claude', cwd: root, pty: { pid: 1 }, activityState: 'idle' });
  const lead = m.sessions.get('lead');
  const one = (id) => tstore.load(root).find((t) => t.id === id);
  const add = (head, body) => m._handleTask(lead, parseWithRegistry(`[agent:task add ${head}] ${body}\ntasks/x-${tstore.load(root).length + 1}/SPEC.md`));
  const pending = [];
  for (const k of ['_handleTeamStaging', '_handleTeamTrunk']) {
    const orig = m[k].bind(m);
    m[k] = (...a) => { const p = orig(...a); pending.push(p); return p; };
  }
  const teamVerb = async (line) => {
    injected.length = 0;
    pending.length = 0;
    m._handleTeam(lead, parseWithRegistry(line));
    await Promise.all(pending.splice(0));
    return injected.splice(0);
  };
  return { m, team, root, realRoot, tstore, one, add, teamVerb, injected, minted, delivered, lead };
}

const until = async (cond) => { for (let i = 0; i < 1e6 && !cond(); i++) await new Promise((r) => setImmediate(r)); };

test('[agent:team staging]: bare, set, and each refusal with its literal message', async () => {
  const f = mkFixture({ trunk: null });
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging]'), ['[agent:team] staging of team: none set — [agent:team staging <branch>] sets it']);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging nope]'), [`[agent:team] error: no branch "nope" in ${f.root} — it has: master, stage-1`]);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging master]'), ['[agent:team] error: "master" is the trunk of team — the staging branch cannot be the trunk'],
    'the derived trunk counts as the trunk');
  assert.strictEqual(f.team.staging, undefined, 'no refusal wrote anything');
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging stage-1]'), ['[agent:team] staging of team set to "stage-1" — [agent:task add <role> staging] now cuts a ticket from it and merges it back there']);
  assert.strictEqual(f.team.staging, 'stage-1');
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging]'), [`[agent:team] staging of team is "stage-1" — [agent:task add <role> staging] cuts a ticket from it and merges it back there; staging merges happen in a checkout created at the first staging merge (${path.join(path.dirname(f.root), 'repo-staging-stage-1')})\n1 commit ahead of master, 0 of them merges of unreviewed tickets\nlast full check: never run`]);
  assert.deepStrictEqual(await f.teamVerb('[agent:team trunk stage-1]'), ['[agent:team] error: "stage-1" is the staging branch of team — the trunk cannot be the staging branch; clear it with [agent:team staging off] first']);
  assert.strictEqual(f.team.trunk, null, 'the refused trunk was not written');
  assert.deepStrictEqual(await f.teamVerb('[agent:team trunk @head]'), ['[agent:team] error: team has the staging branch "stage-1" — an @head trunk cannot sit beside a staging branch; clear it with [agent:team staging off] first']);
  assert.strictEqual(f.team.trunk, null, 'the refused @head was not written');

  const h = mkFixture({ trunk: '@head' });
  assert.deepStrictEqual(await h.teamVerb('[agent:team staging stage-1]'), ['[agent:team] error: the trunk of team is @head — a staging branch needs a fixed trunk; set one with [agent:team trunk <branch>] first']);
  assert.strictEqual(h.team.staging, undefined);
});

test('[agent:team staging off] is refused while an open ticket is stamped for staging, naming it, and clears once none is', async () => {
  const f = mkFixture({ staging: 'stage-1' });
  f.add('park staging', 'staged work');
  f.add('park', 'trunk work');
  assert.strictEqual(f.one('t1').staging, 'stage-1', 'ENTER: t1 is stamped');
  const shared = f.tstore.load(f.root);
  shared.push({ ...shared[0], id: 't9', team: 'other', title: 'another team on this root' });
  f.tstore.save(f.root, shared);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging off]'), ['[agent:team] error: staging of team cannot be cleared while open tickets are stamped for it: t1 — close or cancel them first']);
  assert.strictEqual(f.team.staging, 'stage-1');
  const rows = f.tstore.load(f.root);
  rows[0].state = 'cancelled';
  f.tstore.save(f.root, rows);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging off]'), ['[agent:team] staging of team cleared']);
  assert.strictEqual(f.team.staging, undefined);
});

test('[agent:team staging] names where staging merges happen; off and a change remove a clean loop checkout and keep a dirty one, naming it', async () => {
  const f = mkFixture({ staging: 'stage-1' });
  const tree = path.join(path.dirname(f.root), 'repo-staging-stage-1');
  const bare = '[agent:team] staging of team is "stage-1" — [agent:task add <role> staging] cuts a ticket from it and merges it back there; staging merges happen ';
  const set = (b) => `[agent:team] staging of team set to "${b}" — [agent:task add <role> staging] now cuts a ticket from it and merges it back there`;
  const one = '\n1 commit ahead of master, 0 of them merges of unreviewed tickets\nlast full check: never run';
  const none = '\n0 commits ahead of master, 0 of them merges of unreviewed tickets\nlast full check: never run';

  assert.deepStrictEqual(await f.teamVerb('[agent:team staging]'), [`${bare}in a checkout created at the first staging merge (${tree})${one}`]);
  assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-1'), { ok: true, where: 'worktree', dir: tree, created: true });
  assert.strictEqual(g(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'stage-1');
  assert.strictEqual(g(tree, 'rev-parse', 'HEAD'), STAGE_SHA, 'the existing branch was checked out, not reset');
  assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-1'), { ok: true, where: 'worktree', dir: tree, created: false });
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging]'), [`${bare}in the loop's checkout ${tree}${one}`]);
  f.tstore.save(f.root, [{ id: 't5', state: 'done', staging: 'stage-1', mergeWaiting: 'merging' }]);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging off]'), [`[agent:team] staging of team cleared; kept the loop's checkout of stage-1 at ${tree} (the merge of t5 is in flight)`]);
  assert.strictEqual(g(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'stage-1', 'the checkout under a running merge survives');
  f.tstore.save(f.root, []);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging stage-1]'), [set('stage-1')]);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging off]'), [`[agent:team] staging of team cleared; removed the loop's checkout of stage-1 at ${tree}`]);
  assert.strictEqual(fs.existsSync(tree), false);

  assert.deepStrictEqual(await f.teamVerb('[agent:team staging stage-1]'), [set('stage-1')]);
  await f.m._stagingMergeDir(f.team, 'stage-1');
  fs.writeFileSync(path.join(tree, 'scratch.txt'), 'x\n');
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging off]'), [`[agent:team] staging of team cleared; kept the loop's checkout of stage-1 at ${tree} (it has uncommitted changes)`]);
  assert.strictEqual(fs.readFileSync(path.join(tree, 'scratch.txt'), 'utf8'), 'x\n', 'the dirty checkout was left as it was');

  fs.rmSync(path.join(tree, 'scratch.txt'));
  g(f.root, 'branch', 'stage-2');
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging stage-1]'), [set('stage-1')]);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging stage-2]'), [`${set('stage-2')}; removed the loop's checkout of stage-1 at ${tree}`]);
  assert.strictEqual(fs.existsSync(tree), false);

  const tree2 = path.join(path.dirname(f.root), 'repo-staging-stage-2');
  fs.mkdirSync(tree2);
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging]'), [`[agent:team] staging of team is "stage-2" — [agent:task add <role> staging] cuts a ticket from it and merges it back there; staging merges happen nowhere yet — blocked: ${tree2} exists and is not a worktree of stage-2${none}`]);
  fs.rmdirSync(tree2);

  g(f.root, 'checkout', '-q', 'stage-2');
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging]'), [`[agent:team] staging of team is "stage-2" — [agent:task add <role> staging] cuts a ticket from it and merges it back there; staging merges happen in the root checkout ${f.root}${none}`]);
  assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-2'), { ok: true, where: 'root', dir: f.root, created: false });
});

test('a symlinked root in a read-only parent gets its staging checkout beside the real repo, not beside the link', async () => {
  const f = mkFixture({ staging: 'stage-1', link: true });
  const linkParent = path.dirname(f.root);
  const tree = path.join(path.dirname(f.realRoot), 'repo-staging-stage-1');
  fs.chmodSync(linkParent, 0o555);
  try {
    assert.notStrictEqual(f.root, f.realRoot, 'ENTER: the team root is the link, not the repo');
    assert.strictEqual(await f.m._stagingTreeTarget(f.team, 'stage-1'), tree);
    assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-1'), { ok: true, where: 'worktree', dir: tree, created: true });
    assert.strictEqual(g(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'stage-1');
    assert.deepStrictEqual(fs.readdirSync(linkParent), ['work'], 'nothing was created beside the link');
    assert.deepStrictEqual(await f.teamVerb('[agent:team staging off]'), [`[agent:team] staging of team cleared; removed the loop's checkout of stage-1 at ${tree}`]);
    assert.strictEqual(fs.existsSync(tree), false);
  } finally {
    fs.chmodSync(linkParent, 0o755);
  }
});

test('a symlinked root reuses a worktree of the staging branch already at the link-derived path, and staging off retires it', async () => {
  const f = mkFixture({ staging: 'stage-1', link: true });
  const legacy = path.join(path.dirname(f.root), 'work-staging-stage-1');
  g(f.realRoot, 'worktree', 'add', '-q', legacy, 'stage-1');
  const count = () => g(f.realRoot, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
  assert.strictEqual(count(), 2, 'ENTER: the root and the hand-made checkout');
  assert.strictEqual(await f.m._stagingTreeTarget(f.team, 'stage-1'), legacy);
  assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-1'), { ok: true, where: 'worktree', dir: legacy, created: false });
  assert.strictEqual(count(), 2, 'no second worktree was added');
  assert.strictEqual(fs.existsSync(path.join(path.dirname(f.realRoot), 'repo-staging-stage-1')), false);
  const [status] = await f.teamVerb('[agent:team staging]');
  assert.match(status, new RegExp(`staging merges happen in the loop's checkout ${legacy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));
  assert.deepStrictEqual(await f.teamVerb('[agent:team staging off]'), [`[agent:team] staging of team cleared; removed the loop's checkout of stage-1 at ${legacy}`]);
  assert.strictEqual(fs.existsSync(legacy), false);
  assert.strictEqual(count(), 1);
});

test('a symlinked root ignores a worktree of another branch at the link-derived path and uses the resolved target', async () => {
  const f = mkFixture({ staging: 'stage-1', link: true });
  const legacy = path.join(path.dirname(f.root), 'work-staging-stage-1');
  const tree = path.join(path.dirname(f.realRoot), 'repo-staging-stage-1');
  g(f.realRoot, 'branch', 'other');
  g(f.realRoot, 'worktree', 'add', '-q', legacy, 'other');
  assert.strictEqual(await f.m._stagingTreeTarget(f.team, 'stage-1'), tree);
  assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-1'), { ok: true, where: 'worktree', dir: tree, created: true });
  assert.strictEqual(g(legacy, 'rev-parse', '--abbrev-ref', 'HEAD'), 'other', 'the foreign worktree was left alone');
});

test('a non-symlinked root keeps its staging target byte for byte', async () => {
  const f = mkFixture({ staging: 'stage-1' });
  assert.strictEqual(fs.realpathSync(f.root), f.root, 'ENTER: the root is not behind a link');
  const want = `${path.dirname(f.root)}/repo-staging-stage-1`;
  assert.strictEqual(await f.m._stagingTreeTarget(f.team, 'stage-1'), want);
  assert.strictEqual(await f.m._stagingTreeTarget(f.team, 'feat/x'), `${path.dirname(f.root)}/repo-staging-feat-x`);
});

test('task add staging is refused without a staging branch and on a done: report team', () => {
  const f = mkFixture();
  f.injected.length = 0;
  f.add('park staging', 'staged work');
  assert.match(f.injected.join('\n'), /error: team has no staging branch — set one with \[agent:team staging <branch>\] first/);
  assert.strictEqual(f.tstore.load(f.root).length, 0, 'no ticket filed');
  const r = mkFixture({ staging: 'stage-1' });
  r.team.done = 'report';
  r.injected.length = 0;
  r.add('park staging', 'staged report');
  assert.match(r.injected.join('\n'), /error: a done: report ticket has no branch to stage — staging is for code tickets/);
  assert.strictEqual(r.tstore.load(r.root).length, 0, 'no ticket filed');
});

test('a staging ticket is cut from the staging tip and targets staging; an unstamped one in the same team forks HEAD and targets the trunk', async () => {
  const f = mkFixture({ staging: 'stage-1' });
  f.add('hand staging start', 'staged work');
  await until(() => !!(f.one('t1') && f.one('t1').worktree));
  f.add('hand start', 'trunk work');
  await until(() => !!(f.one('t2') && f.one('t2').worktree));
  const t1 = f.one('t1');
  const t2 = f.one('t2');
  assert.strictEqual(t1.staging, 'stage-1');
  assert.strictEqual('staging' in t2, false);
  assert.deepStrictEqual(f.minted.map((x) => x.base), ['stage-1', 'HEAD']);
  assert.strictEqual(t1.worktree.baseSha, STAGE_SHA);
  assert.strictEqual(t1.worktree.baseBranch, 'stage-1');
  assert.strictEqual(g(t1.worktree.path, 'rev-parse', 'HEAD'), STAGE_SHA);
  assert.strictEqual(t2.worktree.baseSha, MASTER_SHA);
  assert.strictEqual(await realWorktree.mergeTargetFor(f.team, t1), 'stage-1');
  assert.strictEqual(await realWorktree.mergeTargetFor(f.team, t2), 'master');
});

test('a ticket stamped for stage-a has no merge target while the team is on stage-b and has it again when the team is back, and its MERGED notice names stage-a', async () => {
  const f = mkFixture({ staging: 'stage-a' });
  f.add('park staging', 'staged work');
  f.team.staging = 'stage-b';
  f.add('park staging', 'more staged work');
  const t1 = f.one('t1');
  assert.strictEqual(t1.staging, 'stage-a');
  assert.strictEqual(f.one('t2').staging, 'stage-b');
  assert.strictEqual(await realWorktree.mergeTargetFor(f.team, t1), null);
  assert.strictEqual(realWorktree.mergeTargetForSync(f.team, t1), null);
  f.team.staging = 'stage-a';
  assert.strictEqual(await realWorktree.mergeTargetFor(f.team, t1), 'stage-a');
  f.m._notifyMergeLanded(f.team, 't1', { branch: 't1-staged-work', sha: 'abc1234', rounds: 1, summary: '' });
  assert.strictEqual(f.delivered.length, 1);
  assert.match(f.delivered[0].body, /^\[ticket t1 MERGED\] t1-staged-work → stage-a as abc1234/);
});

test('task list marks a staging row [staging] in open and closed rows', () => {
  const f = mkFixture({ staging: 'stage-1' });
  f.add('park staging', 'staged work');
  f.add('park', 'trunk work');
  f.add('park staging', 'closed staged work');
  const rows = f.tstore.load(f.root);
  Object.assign(rows[2], { state: 'done', parked: false, closedAt: Date.now() });
  f.tstore.save(f.root, rows);
  f.injected.length = 0;
  f.m._handleTask(f.lead, { type: 'task', sub: 'list', who: null, id: null, body: '' });
  const listing = f.injected.join('\n');
  assert.match(listing, /t1 \[open parked\] \[staging\] /);
  assert.match(listing, /t2 \[open parked\] (?!\[staging\])/);
  assert.match(listing, /t3 \[done\] \[staging\] /);
});

const SETUP_RUNNER = { peer: 'runner', hands: 'off', gate: 'off', setup: { run: 'cd v1 && npm ci', key: ['v1/package-lock.json'], paths: ['v1/node_modules'] } };
const rootModules = (root) => {
  const dir = path.join(root, 'v1', 'node_modules');
  fs.mkdirSync(path.join(dir, 'three'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'three', 'index.js'), 'module.exports = 3;\n');
  return dir;
};
const ignoreModulesOnStage = (root) => {
  g(root, 'checkout', '-q', 'stage-1');
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
  g(root, 'add', '.gitignore');
  g(root, 'commit', '-q', '-m', 'ignore node_modules');
  g(root, 'checkout', '-q', 'master');
};
const excludeLines = (root) => {
  try { return fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8').split('\n').filter((l) => l === '/v1/node_modules').length; } catch { return 0; }
};

test('a linked setup path under a node_modules/ ignore line leaves the staging checkout clean for every isDirty gate, once-written, without hiding a tracked change', async () => {
  const f = mkFixture({ staging: 'stage-1', testRunner: SETUP_RUNNER });
  ignoreModulesOnStage(f.root);
  rootModules(f.root);
  const tree = path.join(path.dirname(f.root), 'repo-staging-stage-1');
  await f.m._stagingMergeDir(f.team, 'stage-1');
  assert.strictEqual(fs.lstatSync(path.join(tree, 'v1', 'node_modules')).isSymbolicLink(), true);
  assert.deepStrictEqual(await realWorktree.isDirty(tree), { ok: true, dirty: false });
  assert.deepStrictEqual(await f.m._stagingCheckSite(f.team, 'stage-1'), { ok: true, dir: tree });
  await f.m._stagingMergeDir(f.team, 'stage-1');
  assert.strictEqual(excludeLines(f.root), 1, 'the pattern is written once across merges');
  fs.writeFileSync(path.join(tree, 'a.txt'), 'changed\n');
  assert.deepStrictEqual(await realWorktree.isDirty(tree), { ok: true, dirty: true }, 'a tracked change still reads dirty');
  g(tree, 'checkout', '--', 'a.txt');
  await f.teamVerb('[agent:team staging off]');
  assert.strictEqual(fs.existsSync(tree), false, 'staging off removes the linked checkout');
});

test('a link already in place in an existing staging checkout gets its exclude pattern on the next merge', async () => {
  const f = mkFixture({ staging: 'stage-1' });
  ignoreModulesOnStage(f.root);
  const src = rootModules(f.root);
  const tree = path.join(path.dirname(f.root), 'repo-staging-stage-1');
  await f.m._stagingMergeDir(f.team, 'stage-1');
  fs.mkdirSync(path.join(tree, 'v1'));
  fs.symlinkSync(src, path.join(tree, 'v1', 'node_modules'));
  assert.deepStrictEqual(await realWorktree.isDirty(tree), { ok: true, dirty: true }, 'ENTER: the hand-made link reads dirty');
  f.team.testRunner = SETUP_RUNNER;
  await f.m._stagingMergeDir(f.team, 'stage-1');
  assert.strictEqual(excludeLines(f.root), 1);
  assert.deepStrictEqual(await realWorktree.isDirty(tree), { ok: true, dirty: false });
});


test('a staging checkout of a team with no root package.json gets each declared setup path linked to the root copy', async () => {
  const f = mkFixture({ staging: 'stage-1', testRunner: SETUP_RUNNER });
  rootModules(f.root);
  const tree = path.join(path.dirname(f.root), 'repo-staging-stage-1');
  assert.strictEqual(fs.existsSync(path.join(f.root, 'package.json')), false);
  assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-1'), { ok: true, where: 'worktree', dir: tree, created: true });
  const link = path.join(tree, 'v1', 'node_modules');
  assert.strictEqual(fs.lstatSync(link).isSymbolicLink(), true);
  assert.strictEqual(fs.readlinkSync(link), path.join(path.dirname(tree), 'repo', 'v1', 'node_modules'), 'a sibling tree links by absolute path');
  assert.strictEqual(fs.realpathSync(link), path.join(path.dirname(tree), 'repo', 'v1', 'node_modules'));
});

test('an existing staging checkout gains the setup path on its next merge; a real directory already there is left alone', async () => {
  const f = mkFixture({ staging: 'stage-1' });
  rootModules(f.root);
  const tree = path.join(path.dirname(f.root), 'repo-staging-stage-1');
  await f.m._stagingMergeDir(f.team, 'stage-1');
  const link = path.join(tree, 'v1', 'node_modules');
  assert.strictEqual(fs.existsSync(link), false, 'no setup declared: nothing linked');
  f.team.testRunner = SETUP_RUNNER;
  assert.deepStrictEqual(await f.m._stagingMergeDir(f.team, 'stage-1'), { ok: true, where: 'worktree', dir: tree, created: false });
  assert.strictEqual(fs.realpathSync(link), path.join(path.dirname(tree), 'repo', 'v1', 'node_modules'));

  const g2 = mkFixture({ staging: 'stage-1', testRunner: SETUP_RUNNER });
  rootModules(g2.root);
  const tree2 = path.join(path.dirname(g2.root), 'repo-staging-stage-1');
  fs.mkdirSync(path.join(tree2, 'v1', 'node_modules'), { recursive: true });
  await g2.m._stagingMergeDir(g2.team, 'stage-1');
  const st = fs.lstatSync(path.join(tree2, 'v1', 'node_modules'));
  assert.strictEqual(st.isDirectory() && !st.isSymbolicLink(), true, 'the real directory is kept');
});

test('a promotion tree gets the declared setup path linked; a hand ticket tree does not', async () => {
  const f = mkFixture({ staging: 'stage-1', testRunner: SETUP_RUNNER });
  ignoreModulesOnStage(f.root);
  rootModules(f.root);
  await f.teamVerb('[agent:team staging promote]');
  const ptree = g(f.root, 'worktree', 'list', '--porcelain').split('\n\n')
    .find((b) => b.includes(`branch refs/heads/promote-${g(f.root, 'rev-parse', 'stage-1').slice(0, 12)}`));
  assert.ok(ptree, 'the promotion tree was created');
  const pdir = ptree.split('\n')[0].replace(/^worktree /, '');
  assert.strictEqual(fs.realpathSync(path.join(pdir, 'v1', 'node_modules')), path.join(path.dirname(f.root), 'repo', 'v1', 'node_modules'));
  assert.deepStrictEqual(await realWorktree.isDirty(pdir), { ok: true, dirty: false }, 'the linked promotion tree reads clean');

  f.add('hand staging start', 'staged work');
  await until(() => !!(f.one('t2') && f.one('t2').worktree));
  assert.strictEqual(fs.existsSync(f.one('t2').worktree.path), true);
  assert.throws(() => fs.lstatSync(path.join(f.one('t2').worktree.path, 'v1', 'node_modules')), { code: 'ENOENT' });
});

test('setup paths: the manifest refuses absolute and .. entries, the linker refuses them too, and never writes through a parent that leaves the tree', () => {
  const { normalizeTestRunner } = require('../team-manifest');
  for (const bad of ['/abs/node_modules', '../x', 'v1/../../x']) {
    assert.strictEqual(normalizeTestRunner({ peer: 'runner', setup: { run: 'x', key: [], paths: [bad] } }), null, bad);
  }
  const f = mkFixture({});
  rootModules(f.root);
  const tree = fs.realpathSync(mkTmpRoot('clodex-setup-tree-'));
  const outside = fs.realpathSync(mkTmpRoot('clodex-setup-outside-'));
  fs.symlinkSync(outside, path.join(tree, 'v1'));
  const team = (paths) => ({ root: f.root, testRunner: { setup: { paths } } });
  assert.deepStrictEqual(f.m._linkSetupPaths(team(['/abs/node_modules', '../x', 'v1/../../x']), tree), [
    'setup path "/abs/node_modules" refused: not a relative path inside the tree',
    'setup path "../x" refused: not a relative path inside the tree',
    'setup path "v1/../../x" refused: not a relative path inside the tree',
  ]);
  assert.deepStrictEqual(f.m._linkSetupPaths(team(['v1/node_modules']), tree), [`setup path v1/node_modules refused: ${path.join(tree, 'v1')} resolves outside the tree`]);
  assert.deepStrictEqual(fs.readdirSync(outside), [], 'nothing was written outside the tree');
  assert.deepStrictEqual(f.m._linkSetupPaths(team(['v2/node_modules', 'node_modules']), tree), [`setup path v2/node_modules not linked: ${path.join(f.root, 'v2', 'node_modules')} does not exist — install it in the team root`]);
  assert.deepStrictEqual(fs.readdirSync(tree), ['v1'], 'node_modules is left to the root package.json helper');
  assert.deepStrictEqual(f.m._linkSetupPaths({ root: f.root }, tree), []);
});
