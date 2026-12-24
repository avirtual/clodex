'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const teamTickets = require('../team-tickets');
const realTicketMethods = teamTickets.createTicketMethods;
const ticketDeps = [];
teamTickets.createTicketMethods = (deps, shared) => { ticketDeps.push(deps); return realTicketMethods(deps, shared); };

const { createEngine } = require('./lib/engine-isolation');
const mergeHoldModule = require('../merge-hold');
const gitWorktree = require('../git-worktree');
const { mkTmpRoot } = require('./lib/tmp-roots');

const { createMergeHold, ensureHostId, postMergeVerdict } = mergeHoldModule;

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const HOUR = 3600000;
const MERGE = { ticket: 't1', team: 'alpha', teamRoot: '/r', branch: 'tl-1', site: '/r', reviewRound: 2 };

function mk(over = {}) {
  const warns = [];
  const hold = createMergeHold({
    fs, git: gitWorktree, now: () => 1000, pid: 42, host: 'mac', hostId: 'mac-1', instance: 'one', isAlive: () => true,
    log: { warn: (...a) => warns.push(a.join(' ')) }, ...over,
  });
  return { hold, warns };
}

function mkKey(ref = 'refs/heads/master') {
  const repo = fs.realpathSync(mkTmpRoot('merge-hold-'));
  return { repo, ref, file: path.join(repo, 'clodex', 'merge-holds', 'refs%2Fheads%2Fmaster.json') };
}

const entries = (key) => fs.readdirSync(path.dirname(key.file)).sort();
const enospc = () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };

test('two claims on one key: exactly one wins and the loser is handed the winner\'s record', () => {
  const key = mkKey();
  const { hold } = mk();
  assert.deepStrictEqual(hold.claim(key, MERGE, HOUR), { ok: true });
  const record = {
    v: 1, repo: key.repo, ref: 'refs/heads/master', state: 'claimed', since: 1000,
    owner: { host: 'mac', hostId: 'mac-1', pid: 42, instance: 'one', deadline: 3721000 },
    merges: [{ ticket: 't1', team: 'alpha', teamRoot: '/r', branch: 'tl-1', site: '/r', reviewRound: 2 }],
    runs: [], auto: { crash: 0 },
  };
  assert.deepStrictEqual(mk({ pid: 43, instance: 'two' }).hold.claim(key, { ...MERGE, ticket: 't2' }, HOUR), { ok: false, held: record });
  assert.deepStrictEqual(hold.read(key), record);
});

test('a claim that lands while another claim is between its checks and its create still leaves one winner', () => {
  const key = mkKey();
  const other = mk({ pid: 43, instance: 'two' }).hold;
  let inner = null;
  const { hold } = mk({ fs: { ...fs, openSync: (file, flags) => {
    if (!inner && file === key.file) inner = other.claim(key, { ...MERGE, ticket: 't2' }, HOUR);
    return fs.openSync(file, flags);
  } } });
  const outer = hold.claim(key, MERGE, HOUR);
  assert.deepStrictEqual(inner, { ok: true }, 'ENTER: the other claim ran inside the window');
  assert.strictEqual(outer.ok, false);
  assert.strictEqual(outer.held.merges[0].ticket, 't2');
});

test('a record survives a new module instance, and only release clears it', () => {
  const key = mkKey();
  const first = mk().hold;
  first.claim(key, MERGE, HOUR);
  const moved = first.update(key, (r) => ({ ...r, state: 'verifying', merges: [{ ...r.merges[0], sha: A, headBefore: B }], owner: first.owner(2 * HOUR) }));
  assert.strictEqual(moved.ok, true);
  const second = mk({ pid: 77, instance: 'two' }).hold;
  const record = second.read(key);
  assert.deepStrictEqual(record, moved.record);
  assert.deepStrictEqual([record.state, record.merges[0].sha, record.owner.deadline], ['verifying', A, 7321000]);
  assert.strictEqual(second.claim(key, MERGE, HOUR).ok, false);
  assert.deepStrictEqual(second.release(key, { how: 'override', by: 'lead', tip: B, reason: 'checked by hand' }), { ok: true, record });
  assert.strictEqual(second.read(key), null);
  assert.deepStrictEqual(entries(key), ['history.jsonl']);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(key.file), 'history.jsonl'), 'utf8')), {
    at: 1000, ref: 'refs/heads/master', how: 'override', by: 'lead', team: 'alpha', ticket: 't1', tip: B, reason: 'checked by hand', merges: [A],
  });
  assert.deepStrictEqual(second.claim(key, MERGE, HOUR), { ok: true });
});

test('release takes the bare name of a release, and refuses an unknown one with the hold intact', () => {
  const key = mkKey();
  const { hold } = mk();
  hold.claim(key, MERGE, HOUR);
  assert.strictEqual(hold.release(key, 'forgotten').ok, false);
  assert.strictEqual(hold.read(key).state, 'claimed');
  assert.strictEqual(hold.release(key, 'claim-dropped').ok, true);
  assert.deepStrictEqual(hold.release(key, 'claim-dropped'), { ok: false, record: null, error: 'the merge hold is gone' });
  const lines = fs.readFileSync(path.join(path.dirname(key.file), 'history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(lines.map((l) => [l.how, l.merges]), [['claim-dropped', []]]);
});

test('update keeps the last six runs, drops the owner of an unverified record, and never recreates a released one', () => {
  const key = mkKey();
  const { hold } = mk();
  hold.claim(key, MERGE, HOUR);
  const out = hold.update(key, (r) => ({ ...r, state: 'unverified', runs: [1, 2, 3, 4, 5, 6, 7, 8].map((at) => ({ at })) }));
  assert.deepStrictEqual(out.record.runs, [{ at: 3 }, { at: 4 }, { at: 5 }, { at: 6 }, { at: 7 }, { at: 8 }]);
  assert.strictEqual('owner' in hold.read(key), false);
  assert.strictEqual(hold.update(key, () => null).ok, false);
  assert.strictEqual(hold.update(key, (r) => ({ ...r, state: 'fine' })).ok, false);
  assert.strictEqual(hold.read(key).state, 'unverified');
  assert.strictEqual(hold.update(key, (r) => { fs.unlinkSync(key.file); return r; }).ok, false, 'released while the update was applying');
  assert.strictEqual(hold.read(key), null);
  let ran = false;
  assert.deepStrictEqual(hold.update(key, (r) => { ran = true; return r; }), { ok: false, record: null, error: 'the merge hold is gone' });
  assert.strictEqual(ran, false);
  assert.deepStrictEqual(entries(key), []);
});

test('lastResult reads the newest result of that ref at that sha from the history, and none for another sha or ref', async () => {
  const key = mkKey();
  const { hold } = mk();
  assert.strictEqual(hold.lastResult(key, A), null, 'no history yet');
  const end = (how, runs = [], on = key) => {
    hold.claim(on, MERGE, HOUR);
    hold.update(on, (r) => ({ ...r, state: 'verifying', runs }));
    assert.strictEqual(hold.release(on, how).ok, true);
  };
  end('override', [{ at: 5, tested: A, failing: ['old'] }, { at: 6, tested: A, failing: ['old', 'older'] }, { at: 7, tested: A }]);
  assert.deepStrictEqual(hold.lastResult(key, A), { at: 6, ticket: 't1', failing: ['old', 'older'] }, 'the last run that finished, from the runs of the hold');
  assert.strictEqual(hold.lastResult(key, B), null);
  assert.strictEqual(hold.lastResult({ ...key, ref: 'refs/heads/other' }, A), null);
  end('claim-dropped');
  assert.deepStrictEqual(hold.lastResult(key, A).failing, ['old', 'older'], 'a line without a result is passed over');
  end({ how: 'green', result: { sha: A, at: 9, failing: [] } });
  fs.appendFileSync(path.join(path.dirname(key.file), 'history.jsonl'), '{"torn');
  assert.deepStrictEqual(hold.lastResult(key, A), { at: 9, ticket: 't1', failing: [] });
});

test('lastResult gives a run that decided nothing only when asked for one, and never in place of a newer result', () => {
  const key = mkKey();
  const { hold } = mk();
  hold.claim(key, MERGE, HOUR);
  const put = (result) => assert.strictEqual(hold.recordResult(key, { merge: MERGE, by: 'ticket-loop', result }).ok, true);
  put({ sha: A, at: 5, failing: null, why: 'no totals' });
  assert.deepStrictEqual([hold.lastResult(key, A), hold.lastResult(key, A, { unusable: true })], [null, { at: 5, ticket: 't1', failing: null, why: 'no totals' }]);
  put({ sha: A, at: 6, failing: ['old'] });
  assert.deepStrictEqual(hold.lastResult(key, A, { unusable: true }), { at: 6, ticket: 't1', failing: ['old'] });
});

test('recordResult adds a result to the history while the hold stands, and says when it could not', () => {
  const key = mkKey();
  const { hold } = mk();
  hold.claim(key, MERGE, HOUR);
  const result = { sha: A, at: 5, failing: ['old'] };
  assert.deepStrictEqual(hold.recordResult(key, { merge: MERGE, by: 'ticket-loop', result }), { ok: true });
  assert.deepStrictEqual(hold.lastResult(key, A), { at: 5, ticket: 't1', failing: ['old'] });
  const [line] = fs.readFileSync(path.join(path.dirname(key.file), 'history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual([line.how, line.ref, line.tip, line.merges, line.result], ['pre-merge', key.ref, A, [], result]);
  assert.strictEqual(hold.read(key).state, 'claimed');
  assert.strictEqual(hold.recordResult(mkKey(), { merge: MERGE, by: 'ticket-loop', result }).ok, false);
});

test('keptNames keeps 200 names at most and drops one too long to store whole', () => {
  const { hold } = mk();
  const names = Array.from({ length: 205 }, (_, i) => `n${i}`);
  assert.deepStrictEqual(hold.keptNames(['x'.repeat(301), 'y'.repeat(300), ...names]), ['y'.repeat(300), ...names.slice(0, 199)]);
});

for (const [name, text] of [
  ['empty', ''],
  ['torn', '{"v":1,"state":"verif'],
  ['JSON null', 'null'],
  ['an object of no known state', '{"v":1,"state":"clear","merges":[]}'],
  ['a record with no merge list', '{"v":1,"state":"claimed"}'],
  ['another version', '{"v":2,"state":"claimed","merges":[]}'],
]) {
  test(`an unusable record reads as a hold, not as clear: ${name}`, () => {
    const key = mkKey();
    const { hold } = mk();
    fs.mkdirSync(path.dirname(key.file), { recursive: true });
    fs.writeFileSync(key.file, text);
    const got = hold.read(key);
    assert.strictEqual(got && got.unreadable, true);
    const second = hold.claim(key, MERGE, HOUR);
    assert.deepStrictEqual([second.ok, second.held && second.held.unreadable], [false, true]);
    assert.strictEqual(hold.update(key, (r) => r).ok, false);
    assert.strictEqual(fs.readFileSync(key.file, 'utf8'), text);
    assert.strictEqual(hold.ownerLive(got), false);
    assert.deepStrictEqual(hold.list(key.repo).map((e) => [e.key, e.record.unreadable]), [[key, true]]);
    assert.strictEqual(hold.release(key, { how: 'override', by: 'lead' }).ok, true);
    assert.strictEqual(hold.read(key), null);
  });
}

test('a record that cannot be opened reads as a hold', () => {
  const key = mkKey();
  const { hold } = mk({ fs: { ...fs, readFileSync: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } } });
  assert.deepStrictEqual(hold.read(key), { unreadable: true, error: 'EACCES' });
});

test('a failed write is returned, never thrown, and leaves the previous state', () => {
  const key = mkKey();
  const { hold } = mk();
  for (const [name, broken] of [
    ['writeFileSync', { writeFileSync: enospc }],
    ['fsyncSync', { fsyncSync: enospc }],
    ['mkdirSync', { mkdirSync: enospc }],
  ]) {
    const { hold: bad, warns } = mk({ fs: { ...fs, ...broken } });
    const out = bad.claim(key, MERGE, HOUR);
    assert.deepStrictEqual(out, { ok: false, held: null, error: 'ENOSPC: no space left on device' }, name);
    assert.strictEqual(warns.length, 1, name);
    assert.strictEqual(hold.read(key), null, `${name}: no torn claim stays behind`);
  }
  hold.claim(key, MERGE, HOUR);
  const before = fs.readFileSync(key.file, 'utf8');
  for (const [name, broken] of [
    ['writeFileSync', { writeFileSync: enospc }],
    ['renameSync', { renameSync: enospc }],
  ]) {
    assert.strictEqual(mk({ fs: { ...fs, ...broken } }).hold.update(key, (r) => ({ ...r, state: 'unverified' })).ok, false, name);
    assert.deepStrictEqual(entries(key), ['refs%2Fheads%2Fmaster.json'], name);
  }
  assert.strictEqual(hold.update(key, () => { throw new Error('caller bug'); }).error, 'caller bug');
  assert.strictEqual(mk({ fs: { ...fs, appendFileSync: enospc } }).hold.release(key, 'green').ok, false, 'an unrecorded release does not happen');
  assert.strictEqual(mk({ fs: { ...fs, unlinkSync: enospc } }).hold.release(key, 'green').ok, false);
  assert.strictEqual(fs.readFileSync(key.file, 'utf8'), before);
});

test('a claim or an owner without the ceiling of its step is refused', () => {
  const key = mkKey();
  const { hold } = mk();
  assert.strictEqual(hold.claim(key, MERGE).ok, false);
  assert.strictEqual(hold.read(key), null);
  assert.throws(() => hold.owner(NaN), /ceiling/);
});

test('update names its temporary file apart from the ref, so a ref that can be claimed can be updated', () => {
  const repo = fs.realpathSync(mkTmpRoot('merge-hold-long-'));
  const name = `refs%2Fheads%2F${'x'.repeat(225)}.json`;
  const key = { repo, ref: `refs/heads/${'x'.repeat(225)}`, file: path.join(repo, 'clodex', 'merge-holds', name) };
  const { hold } = mk({ instance: 'i'.repeat(36) });
  assert.strictEqual(name.length, 245, 'ENTER: within one file name, and past it with a suffix');
  assert.deepStrictEqual(hold.claim(key, MERGE, HOUR), { ok: true });
  assert.strictEqual(hold.update(key, (r) => ({ ...r, state: 'unverified' })).ok, true);
  assert.deepStrictEqual(entries(key), [name]);
});

test('update refuses a claimed or verifying record without an owner deadline', () => {
  const key = mkKey();
  const { hold } = mk();
  hold.claim(key, MERGE, HOUR);
  assert.strictEqual(hold.update(key, (r) => ({ ...r, state: 'unverified' })).ok, true);
  for (const owner of [undefined, { pid: 42, instance: 'one' }]) {
    const out = hold.update(key, (r) => ({ ...r, state: 'verifying', owner }));
    assert.deepStrictEqual([out.ok, out.error], [false, 'a verifying merge hold needs an owner with a deadline']);
  }
  assert.strictEqual(hold.read(key).state, 'unverified');
  assert.strictEqual(hold.update(key, (r) => ({ ...r, state: 'verifying', owner: hold.owner(HOUR) })).ok, true);
});

test('release with a guard leaves a hold that is no longer the caller\'s, and mine tells it apart', () => {
  const key = mkKey();
  const first = mk().hold;
  first.claim(key, MERGE, HOUR);
  assert.strictEqual(first.mine(first.read(key)), true);
  first.release(key, 'claim-dropped');
  const other = mk({ pid: 43, instance: 'two' }).hold;
  other.claim(key, { ...MERGE, ticket: 't2' }, HOUR);
  const out = first.release(key, { how: 'green', when: first.mine });
  assert.deepStrictEqual([out.ok, out.error, first.read(key).merges[0].ticket], [false, 'the release was declined', 't2']);
  for (const [name, over] of [['pid', { pid: 41 }], ['instance', { instance: 'zero' }], ['host', { host: 'box' }], ['host id', { hostId: 'mac-2' }], ['no host id', { hostId: undefined }]]) {
    assert.strictEqual(other.mine({ owner: { host: 'mac', hostId: 'mac-1', pid: 43, instance: 'two', ...over } }), false, name);
  }
  assert.strictEqual(other.mine({ owner: { host: 'mac', hostId: 'mac-1', pid: 43, instance: 'two' } }), true);
  assert.deepStrictEqual([other.mine({}), other.mine(null), other.mine({ unreadable: true })], [false, false, false]);
  assert.strictEqual(other.release(key, { how: 'green', when: other.mine }).ok, true);
});

test('a claim that loses to a hold released before it can be read tries once more', () => {
  const key = mkKey();
  const other = mk({ pid: 43, instance: 'two' }).hold;
  other.claim(key, { ...MERGE, ticket: 't2' }, HOUR);
  const { hold, warns } = mk({ fs: { ...fs, readFileSync: (...a) => {
    if (a[0] === key.file && fs.existsSync(key.file)) fs.unlinkSync(key.file);
    return fs.readFileSync(...a);
  } } });
  assert.deepStrictEqual(hold.claim(key, MERGE, HOUR), { ok: true });
  assert.deepStrictEqual(warns, []);
  assert.strictEqual(other.read(key).merges[0].ticket, 't1');
});

test('owner liveness', () => {
  const { hold } = mk({ isAlive: (pid) => pid === 42 || pid === 50 });
  for (const [name, owner, live] of [
    ['this process, this instance', { host: 'mac', hostId: 'mac-1', pid: 42, instance: 'one', deadline: 1001 }, true],
    ['this pid, an earlier instance', { host: 'mac', hostId: 'mac-1', pid: 42, instance: 'zero', deadline: 1001 }, false],
    ['another live process', { host: 'mac', hostId: 'mac-1', pid: 50, instance: 'other', deadline: 1001 }, true],
    ['a dead process', { host: 'mac', hostId: 'mac-1', pid: 51, instance: 'other', deadline: 1001 }, false],
    ['a live pid at its deadline', { host: 'mac', hostId: 'mac-1', pid: 50, instance: 'other', deadline: 1000 }, false],
    ['a live pid with no deadline', { host: 'mac', hostId: 'mac-1', pid: 50, instance: 'other' }, false],
    ['another host, a pid that is dead here', { host: 'box', hostId: 'mac-1', pid: 51, instance: 'other', deadline: 1001 }, true],
    ['another host, this pid', { host: 'box', hostId: 'mac-1', pid: 42, instance: 'other', deadline: 1001 }, true],
    ['another host at its deadline', { host: 'box', hostId: 'mac-1', pid: 50, instance: 'other', deadline: 1000 }, false],
    ['no host recorded', { pid: 51, instance: 'other', deadline: 1001 }, true],
    ['the same hostname in another container, a pid that is dead here', { host: 'mac', hostId: 'mac-2', pid: 51, instance: 'other', deadline: 1001 }, true],
    ['the same hostname in another container at its deadline', { host: 'mac', hostId: 'mac-2', pid: 50, instance: 'other', deadline: 1000 }, false],
    ['a record from before host ids, a pid that is dead here', { host: 'mac', pid: 51, instance: 'other', deadline: 1001 }, true],
    ['a record from before host ids at its deadline', { host: 'mac', pid: 51, instance: 'other', deadline: 1000 }, false],
    ['this host, no usable pid', { host: 'mac', hostId: 'mac-1', pid: 'x', instance: 'other', deadline: 1001 }, true],
    ['no owner', undefined, false],
  ]) assert.strictEqual(hold.ownerLive({ owner }), live, name);
  assert.strictEqual(hold.ownerLive(null), false);
});

test('elsewhere: an owner on another host, or with no host id, whatever its deadline; never an ownerless record', () => {
  const { hold } = mk();
  for (const [name, owner, away] of [
    ['this host', { host: 'mac', hostId: 'mac-1', pid: 51, deadline: 1 }, false],
    ['another host past its deadline', { host: 'box', hostId: 'mac-1', pid: 42, deadline: 1 }, true],
    ['another container', { host: 'mac', hostId: 'mac-2', pid: 42, deadline: 1001 }, true],
    ['no host id', { host: 'mac', pid: 42, deadline: 1001 }, true],
    ['no owner', undefined, false],
  ]) assert.strictEqual(hold.elsewhere({ owner }), away, name);
  assert.strictEqual(hold.elsewhere(null), false);
});

test('a store that has no host id of its own judges nobody dead by pid', () => {
  const { hold } = mk({ hostId: undefined, isAlive: () => false });
  assert.deepStrictEqual([1001, 1000].map((deadline) => hold.ownerLive({ owner: { host: 'mac', pid: 51, instance: 'other', deadline } })), [true, false]);
});

const mkHostId = (over = {}) => {
  const warns = [];
  const file = path.join(fs.realpathSync(mkTmpRoot('merge-hold-host-')), 'home', 'host-id');
  let n = 0;
  const mint = () => { n += 1; return `00000000-0000-4000-8000-00000000000${n}`; };
  const run = (more = {}) => ensureHostId({ fs, file, mint, log: { warn: (...a) => warns.push(a.join(' ')) }, ...over, ...more });
  return { file, run, warns };
};

test('ensureHostId keeps one id per Clodex home across restarts, and another home gets another', () => {
  const { file, run, warns } = mkHostId();
  assert.strictEqual(run(), '00000000-0000-4000-8000-000000000001');
  assert.strictEqual(run(), '00000000-0000-4000-8000-000000000001', 'the second start reads the first one\'s id');
  assert.strictEqual(run({ fs: { ...fs, writeFileSync: enospc } }), '00000000-0000-4000-8000-000000000001', 'a full disk does not cost a host its id');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '00000000-0000-4000-8000-000000000001\n');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['host-id']);
  const other = mkHostId();
  assert.strictEqual(other.run({ mint: () => '00000000-0000-4000-8000-0000000000aa' }), '00000000-0000-4000-8000-0000000000aa');
  assert.deepStrictEqual(warns, []);
});

test('ensureHostId: two first starts at once agree on one id, and a torn file is replaced', () => {
  const { file, run } = mkHostId();
  let inner = null;
  const outer = run({ fs: { ...fs, linkSync: (...a) => { if (!inner) inner = run(); return fs.linkSync(...a); } } });
  assert.strictEqual(inner, '00000000-0000-4000-8000-000000000002', 'ENTER: the other start ran inside the window');
  assert.strictEqual(outer, inner);
  fs.writeFileSync(file, '00000000-00');
  assert.strictEqual(run(), '00000000-0000-4000-8000-000000000003');
  assert.strictEqual(run(), '00000000-0000-4000-8000-000000000003');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['host-id']);
});

test('ensureHostId: a home that cannot be written or read still yields an id, and says so', () => {
  for (const broken of [{ writeFileSync: enospc }, { linkSync: enospc }, { readFileSync: enospc }]) {
    const { run, warns } = mkHostId({ fs: { ...fs, ...broken } });
    assert.match(run(), /^00000000-/);
    assert.match(warns.join('\n'), /the host id .* could not be kept.*ENOSPC/);
  }
});

test('keyFor: one repository is one key from every worktree, and no git answer is no key', async () => {
  const root = fs.realpathSync(mkTmpRoot('merge-hold-git-'));
  const repo = path.join(root, 'repo');
  const tree = path.join(root, 'tree');
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { timeout: 30000, killSignal: 'SIGKILL', stdio: 'pipe' });
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  git('init', '-q', '-b', 'master');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  git('worktree', 'add', '-q', '-b', 'side', tree);
  fs.symlinkSync(repo, path.join(root, 'alias'));
  const { hold } = mk();
  const want = {
    ok: true, repo: path.join(repo, '.git'), ref: 'refs/heads/master',
    file: path.join(repo, '.git', 'clodex', 'merge-holds', 'refs%2Fheads%2Fmaster.json'),
  };
  for (const dir of [repo, path.join(repo, 'sub'), tree, path.join(root, 'alias')]) {
    assert.deepStrictEqual(await hold.keyFor(dir, 'master'), want, dir);
  }
  for (const [dir, target] of [[root, 'master'], [path.join(root, 'absent'), 'master'], [null, 'master'], [repo, ''], [repo, null], [repo, '\ud800']]) {
    const out = await hold.keyFor(dir, target);
    assert.deepStrictEqual([out.ok, typeof out.error, 'file' in out], [false, 'string', false], `${dir} ${JSON.stringify(target)}`);
    assert.notStrictEqual(out.error, '');
  }
});

test('a ref name cannot leave the holds directory, and distinct refs get distinct files', async () => {
  const repo = fs.realpathSync(mkTmpRoot('merge-hold-ref-'));
  const { hold } = mk({ git: { commonDir: async () => ({ ok: true, dir: repo }) } });
  const names = {
    '../../../escape': 'refs%2Fheads%2F..%2F..%2F..%2Fescape.json',
    '..': 'refs%2Fheads%2F...json',
    '/etc/passwd': 'refs%2Fheads%2F%2Fetc%2Fpasswd.json',
    'a\\..\\b': 'refs%2Fheads%2Fa%5C..%5Cb.json',
    'feature/x': 'refs%2Fheads%2Ffeature%2Fx.json',
    'feature%2Fx': 'refs%2Fheads%2Ffeature%252Fx.json',
  };
  for (const [target, name] of Object.entries(names)) {
    const key = await hold.keyFor(repo, target);
    assert.strictEqual(key.file, path.join(repo, 'clodex', 'merge-holds', name));
    assert.deepStrictEqual(hold.claim(key, MERGE, HOUR), { ok: true }, target);
  }
  assert.deepStrictEqual(fs.readdirSync(repo), ['clodex']);
  assert.deepStrictEqual(fs.readdirSync(path.join(repo, 'clodex')), ['merge-holds']);
  assert.deepStrictEqual(fs.readdirSync(path.join(repo, 'clodex', 'merge-holds')).sort(), Object.values(names).sort());
  assert.deepStrictEqual(hold.list(repo).map((e) => e.record.ref).sort(), Object.keys(names).map((t) => `refs/heads/${t}`).sort());
  assert.deepStrictEqual(hold.list(repo).map((e) => e.key.ref), hold.list(repo).map((e) => e.record.ref));
});

test('list: no directory is no holds, a directory that cannot be read is one unreadable hold', () => {
  const key = mkKey();
  assert.deepStrictEqual(mk().hold.list(key.repo), []);
  const { hold } = mk({ fs: { ...fs, readdirSync: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } } });
  assert.deepStrictEqual(hold.list(key.repo), [{ key: { repo: key.repo, ref: null, file: path.dirname(key.file) }, record: { unreadable: true, error: 'EACCES' } }]);
});

const GREEN = { ran: true, green: true, slowOnly: false, code: 0, totals: { pass: 10, fail: 0, tests: 10 } };
const RED = { ran: true, green: false, slowOnly: false, code: 1, totals: { pass: 8, fail: 2, tests: 10 } };
const KILLED = { ran: false, green: false, slowOnly: false, code: null, error: 'killed' };
const STILL = { expect: A, before: A, after: A, now: A, branchOk: true, dirty: false };

for (const [name, suite, bound, verdict, code] of [
  ['green on an unchanged tree', GREEN, {}, 'green', null],
  ['only slow-test failures', { ...GREEN, green: false, slowOnly: true, code: 1 }, {}, 'green', null],
  ['failing tests on an unchanged tree', RED, {}, 'red', null],
  ['one failing test', { ...RED, totals: { pass: 9, fail: 1, tests: 10 } }, {}, 'red', null],
  ['green, HEAD was elsewhere before', GREEN, { before: B }, 'undecided', 'head-moved'],
  ['green, HEAD was elsewhere after', GREEN, { after: B }, 'undecided', 'head-moved'],
  ['green, HEAD is elsewhere now', GREEN, { now: B }, 'undecided', 'head-moved'],
  ['green, HEAD unreadable before', GREEN, { before: null }, 'undecided', 'head-moved'],
  ['green, HEAD unreadable after', GREEN, { after: null }, 'undecided', 'head-moved'],
  ['green, HEAD unreadable now', GREEN, { now: null }, 'undecided', 'head-moved'],
  ['green, HEAD unreadable on both sides of the run', GREEN, { before: null, after: null }, 'undecided', 'head-moved'],
  ['green, no expected sha and nothing readable', GREEN, { expect: null, before: null, after: null, now: null }, 'undecided', 'head-moved'],
  ['green, on another branch', GREEN, { branchOk: false }, 'undecided', 'head-moved'],
  ['green, branch not reported', GREEN, { branchOk: undefined }, 'undecided', 'head-moved'],
  ['red, HEAD was elsewhere before', RED, { before: B }, 'undecided', 'head-moved'],
  ['red, HEAD was elsewhere after', RED, { after: B }, 'undecided', 'head-moved'],
  ['red, HEAD is elsewhere now', RED, { now: B }, 'undecided', 'head-moved'],
  ['red, on another branch', RED, { branchOk: false }, 'undecided', 'head-moved'],
  ['timeout after HEAD moved', { ...KILLED, timedOut: true }, { after: B }, 'undecided', 'head-moved'],
  ['green, dirty tree', GREEN, { dirty: true }, 'undecided', 'tree-dirty'],
  ['green, dirty check unanswered', GREEN, { dirty: undefined }, 'undecided', 'tree-dirty'],
  ['red, dirty tree', RED, { dirty: true }, 'undecided', 'tree-dirty'],
  ['held, no home run', { ...KILLED, held: true, heldCode: 'runner-undecided' }, { after: null }, 'undecided', 'runner-undecided'],
  ['held with no code', { ...KILLED, held: true }, { after: null }, 'undecided', 'runner-undecided'],
  ['held for a restart, no after-run branch', { ...KILLED, held: true, heldCode: 'restart' }, { after: null, branchOk: false }, 'undecided', 'restart'],
  ['held, HEAD is elsewhere now', { ...KILLED, held: true }, { after: null, now: B }, 'undecided', 'head-moved'],
  ['killed at the limit', { ...KILLED, timedOut: true }, {}, 'undecided', 'timeout'],
  ['zero tests', { ran: false, green: false, code: 0, totals: { pass: 0, fail: 0, tests: 0 }, error: 'ZERO' }, {}, 'undecided', 'zero-tests'],
  ['no TOTALS line, exit 1', { ...KILLED, code: 1 }, {}, 'undecided', 'no-totals'],
  ['no TOTALS line, exit 0', { ...KILLED, code: 0 }, {}, 'undecided', 'no-totals'],
  ['the runner could not start', KILLED, {}, 'undecided', 'error'],
  ['the run ended before it read HEAD', KILLED, { before: null, after: null, branchOk: false }, 'undecided', 'error'],
  ['no suite result at all', null, {}, 'undecided', 'error'],
  ['non-zero exit with zero failing tests', { ran: true, green: false, slowOnly: false, code: 1, totals: { pass: 10, fail: 0, tests: 10 } }, {}, 'undecided', 'red-unattributed'],
  ['failing tests, then killed by a signal', { ...RED, code: null }, {}, 'undecided', 'error'],
  ['ran, not green, no totals', { ran: true, green: false, slowOnly: false, code: 1 }, {}, 'undecided', 'red-unattributed'],
]) {
  test(`postMergeVerdict: ${name}`, () => {
    assert.deepStrictEqual(postMergeVerdict(suite, { ...STILL, ...bound }), { verdict, code });
  });
}

test('postMergeVerdict without a bound claims nothing', () => {
  assert.deepStrictEqual(postMergeVerdict(GREEN), { verdict: 'undecided', code: 'head-moved' });
});

test('the engine builds one store on its own dependencies and hands it to the ticket methods', (t) => {
  const built = [];
  t.mock.method(mergeHoldModule, 'createMergeHold', (deps) => {
    const hold = createMergeHold(deps);
    built.push({ deps, hold });
    return hold;
  });
  const tmp = mkTmpRoot('merge-hold-eng-');
  const log = { debug() {}, info() {}, warn() {}, error() {} };
  createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') }, log });
  createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') }, log });
  assert.strictEqual(built.length, 2);
  const [{ deps, hold }, second] = built;
  const { instance, hostId, isAlive, log: wiredLog, ...rest } = deps;
  assert.deepStrictEqual(rest, { fs, git: gitWorktree, now: Date.now, pid: process.pid, host: os.hostname() });
  assert.match(instance, /^[0-9a-f-]{36}$/);
  assert.notStrictEqual(second.deps.instance, instance);
  assert.match(hostId, /^[0-9a-f-]{36}$/);
  assert.strictEqual(second.deps.hostId, hostId, 'a second start in one home is the same host');
  assert.strictEqual(fs.readFileSync(path.join(tmp, 'clodex-home', 'host-id'), 'utf8'), `${hostId}\n`);
  assert.deepStrictEqual([isAlive(process.pid), isAlive(0)], [true, false]);
  assert.strictEqual(typeof wiredLog.warn, 'function');
  assert.strictEqual(ticketDeps.length, 2, 'ENTER: both engines built their ticket methods');
  assert.strictEqual(ticketDeps[0].mergeHold, hold);
});
