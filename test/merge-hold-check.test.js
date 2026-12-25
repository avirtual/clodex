'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { testMergeHold } = require('./lib/merge-hold-fixture');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'merge-hold-check.js');
const SHA = 'c'.repeat(40);
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const HOUR = 3600000;
const OWN_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_ID = '22222222-2222-2222-2222-222222222222';
const MERGE = { ticket: 't77', team: 'alpha', teamRoot: '/r', branch: 'tl-77', site: '/r', reviewRound: 1 };

function treeOf(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name)).sort().map((f) => [f, fs.readFileSync(f, 'utf8')]);
}

async function mk({ host = os.hostname(), hostId = OWN_ID } = {}) {
  const base = fs.realpathSync(mkTmpRoot('merge-hold-check-'));
  const repo = path.join(base, 'repo');
  const home = path.join(base, 'home');
  fs.mkdirSync(repo);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'host-id'), `${OWN_ID}\n`);
  const g = (...a) => execFileSync('git', a, { timeout: 30000, killSignal: 'SIGKILL', cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  g('init', '-q', '-b', 'trunk');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const hold = testMergeHold({ now: () => T0, host, hostId });
  const key = await hold.keyFor(repo, 'trunk');
  assert.strictEqual(key.ok, true, 'ENTER: the hold module names the record of the temp repo');
  assert.ok(key.file.startsWith(`${repo}${path.sep}`), key.file);
  const run = (args = [], cwd = repo) => {
    const before = treeOf(base);
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { timeout: 30000, killSignal: 'SIGKILL', cwd, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: home } });
    assert.deepStrictEqual(treeOf(base), before, 'the check writes nothing');
    assert.strictEqual(r.stderr, '');
    return { code: r.status, out: r.stdout };
  };
  const claim = () => assert.deepStrictEqual(hold.claim(key, MERGE, HOUR), { ok: true });
  const update = (fn) => assert.strictEqual(hold.update(key, fn).ok, true);
  return { base, repo, home, g, hold, key, run, claim, update };
}

const landed = (state, more = {}) => (r) => ({ ...r, state, merges: [{ ...r.merges[0], sha: SHA }], ...more });

test('merge-hold-check: no record is exit 0 and the one line clear, for the current branch and a named one', async () => {
  const x = await mk();
  assert.deepStrictEqual(x.run(), { code: 0, out: 'clear\n' });
  assert.deepStrictEqual(x.run(['--ref', 'trunk']), { code: 0, out: 'clear\n' });
  assert.deepStrictEqual(x.run(['--json']), { code: 0, out: '{"status":"clear","branch":"trunk"}\n' });
  fs.rmSync(path.join(x.home, 'host-id'));
  assert.deepStrictEqual(x.run(), { code: 0, out: 'clear\n' });
});

test('merge-hold-check: a branch that does not exist is exit 2 with the reason, unless a hold names it', async () => {
  const x = await mk();
  x.g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'second');
  x.g('tag', 'v1');
  for (const ref of ['trnuk', 'trunk~1', 'v1']) {
    assert.deepStrictEqual(x.run(['--ref', ref]), { code: 2, out: `the merge hold of ${ref} could not be checked: there is no branch of that name in this repository\n` });
  }
  assert.deepStrictEqual(x.run(['--ref', 'trnuk', '--json']),
    { code: 2, out: '{"status":"error","branch":"trnuk","error":"there is no branch of that name in this repository"}\n' });
  x.claim();
  x.g('branch', '-m', 'trunk', 'renamed');
  assert.strictEqual(x.run(['--ref', 'trunk']).code, 1);
});

test('merge-hold-check: an unverified record is exit 1 with state, cause, ticket, merge, since and both ways out', async () => {
  const x = await mk();
  x.claim();
  x.update(landed('unverified', { cause: { code: 'timeout', at: T0 } }));
  const text = 'trunk is under a merge hold: merge cccccccccccc (t77, team alpha) is unverified since 2026-12-01T10:00:00.000Z, cause: timeout\n'
    + 'Ways out: [agent:task verify t77] runs the suite on trunk as it stands, and a green run ends the hold;\n'
    + '  or [agent:task unhold t77] <reason> ends it without a run.\n';
  assert.deepStrictEqual(x.run(), { code: 1, out: text });
  assert.deepStrictEqual(x.run(['--ref', 'refs/heads/trunk']), { code: 1, out: text });
  const j = x.run(['--json']);
  assert.strictEqual(j.code, 1);
  assert.deepStrictEqual(JSON.parse(j.out), {
    status: 'held', branch: 'trunk', state: 'unverified', cause: 'timeout', ticket: 't77', team: 'alpha', sha: SHA,
    since: '2026-12-01T10:00:00.000Z', owner: null, file: x.key.file,
  });
});

test('merge-hold-check: the default is the current branch, and a hold on another branch is not its hold', async () => {
  const x = await mk();
  x.claim();
  x.g('checkout', '-q', '-b', 'side');
  assert.deepStrictEqual(x.run(), { code: 0, out: 'clear\n' });
  assert.strictEqual(x.run(['--ref', 'trunk']).code, 1);
  const linked = path.join(x.base, 'linked');
  x.g('worktree', 'add', '-q', linked, 'trunk');
  assert.strictEqual(x.run([], linked).code, 1, 'a linked worktree meets the record of the common directory');
});

test('merge-hold-check: a claimed record, before its merge has a sha, is a hold', async () => {
  const x = await mk();
  x.claim();
  const r = x.run();
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /^trunk is under a merge hold: a merge with no sha recorded yet \(t77, team alpha\) is claimed since 2026-12-01T10:00:00\.000Z, cause: no result yet\n/);
  assert.match(r.out, /That run ends the hold itself on a green result or a revert; its limit is 2026-12-01T11:02:00\.000Z\./);
  assert.doesNotMatch(r.out, /Owner:/);
});

test('merge-hold-check: a verifying record is a hold', async () => {
  const x = await mk();
  x.claim();
  x.update(landed('verifying'));
  const r = x.run();
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /merge cccccccccccc \(t77, team alpha\) is verifying since /);
  assert.match(r.out, /\[agent:task verify t77\] runs .*\n {2}or \[agent:task unhold t77\] <reason> ends it without a run\.\n$/);
  assert.doesNotMatch(r.out, /Owner:/);
});

for (const [label, owner, name] of [
  ['another host name', { host: 'box-9', hostId: OTHER_ID }, 'box-9'],
  ['this host name with another host id', { hostId: OTHER_ID }, os.hostname()],
]) {
  test(`merge-hold-check: a record owned by ${label} names the owner and its limit`, async () => {
    const x = await mk(owner);
    x.claim();
    x.update(landed('verifying'));
    const r = x.run();
    assert.strictEqual(r.code, 1);
    assert.ok(r.out.includes(`\nOwner: Clodex process ${process.pid} on ${name}, which is another machine or another Clodex home, until 2026-12-01T11:02:00.000Z\n`), r.out);
    assert.match(r.out, /\(only from the Clodex that owns it\);/);
    assert.match(r.out, /\(from here only after 2026-12-01T11:02:00\.000Z\)\.\n$/);
    assert.deepStrictEqual(JSON.parse(x.run(['--json']).out).owner,
      { host: name, pid: process.pid, deadline: '2026-12-01T11:02:00.000Z', elsewhere: true });
  });
}

test('merge-hold-check: a record that cannot be read is a hold and says unreadable', async () => {
  for (const [body, why] of [['', /Unexpected end of JSON input/], ['{"v":2}', /not a merge-hold record/]]) {
    const x = await mk();
    x.claim();
    fs.writeFileSync(x.key.file, body);
    const r = x.run();
    assert.strictEqual(r.code, 1);
    assert.match(r.out, /^trunk is under a merge hold: its record is unreadable \(/);
    assert.match(r.out, why);
    assert.match(r.out, /\[agent:task unhold <id>\] <reason>/);
    assert.strictEqual(JSON.parse(x.run(['--json']).out).state, 'unreadable');
  }
});

test('merge-hold-check: a line break inside the record cannot split the first line', async () => {
  const x = await mk();
  x.claim();
  x.update((r) => ({ ...landed('unverified')(r), cause: { code: 'time\nout', at: T0 }, since: 1e20 }));
  assert.match(x.run().out, /^trunk is .* since an unrecorded time, cause: time out\nWays out: /);
});

test('merge-hold-check: no repository, a detached HEAD and a bad argument are exit 2 with the reason', async () => {
  const x = await mk();
  assert.deepStrictEqual([x.run([], x.home).code, x.run(['--ref', 'trunk'], x.home).code], [2, 2]);
  assert.match(x.run([], x.home).out, /^the merge hold could not be checked: .*not a git repository/);
  assert.match(x.run(['--ref', 'trunk'], x.home).out, /^the merge hold of trunk could not be checked: .*not a git repository/);
  const j = JSON.parse(x.run(['--json'], x.home).out);
  assert.deepStrictEqual([j.status, j.branch], ['error', null]);
  x.g('checkout', '-q', '--detach');
  assert.deepStrictEqual(x.run(), { code: 2, out: 'the merge hold could not be checked: HEAD is detached, so there is no current branch; name one with --ref <branch>\n' });
  for (const args of [['--ref'], ['--ref', '--json'], ['trunk']]) {
    const r = x.run(args);
    assert.strictEqual(r.code, 2, args.join(' '));
    assert.match(r.out, /usage: scripts\/merge-hold-check\.js/);
  }
});
