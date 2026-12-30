'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { cwdInData } = require('../seat-import');
const { createTicketsStore } = require('../tickets-store');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { mkRepo } = require('./lib/ticket-auto-merge-fixture');
const { seatWorld, HAND } = require('./lib/seat-lines-fixture');

const IN_DATA = "this role has a protect list and its working folder is inside Clodex's data folder, where such a seat cannot write. Give the team or the role a working folder outside the data folder.";
const UNREADABLE = 'this role has a protect list and Clodex could not read where its working folder is, so it cannot tell whether such a seat can write there. Repair the link or the access rights on the way to that folder.';
const TEXTS = { 'cwd-in-data': IN_DATA, 'cwd-unreadable': UNREADABLE };

function world({ platform = 'darwin', env = {}, list = ['~/.aws'], dispatch = 'worktree', tree = null, trees = null, root = null, on = true } = {}) {
  const top = fs.realpathSync(mkTmpRoot('ticket-cwd-'));
  const D = path.join(top, 'data');
  for (const d of ['data/projects/p', 'data/trees', 'data-other']) fs.mkdirSync(path.join(top, d), { recursive: true });
  fs.symlinkSync(path.join(D, 'projects'), path.join(top, 'in'));
  const made = mkRepo();
  if (root) fs.renameSync(made.dir, path.join(top, root));
  const repo = root ? { ...made, dir: path.join(top, root) } : made;
  const at = tree && path.join(top, tree);
  if (at) {
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, '.git'), 'gitdir: /nowhere\n');
  }
  const over = at ? { worktree: { path: at, branch: 'made-up' } } : {};
  const w = seatWorld({ on, repo, ticketOver: { startedAt: 5, assignee: HAND, role: 'hand', ...over }, extraDeps: {
    REGISTRY_DIR: D, platform, env,
    listAllTemplates: () => [{ name: 'guarded', type: 'claude', ...(list ? { protectCredentials: list } : {}) }],
  } });
  Object.assign(w.team.roles.hand, { template: 'guarded', dispatch });
  if (trees) {
    w.team.worktrees = 'in-root';
    fs.symlinkSync(trees === 'itself' ? '.clodex-wt' : path.join(top, trees), path.join(repo.dir, '.clodex-wt'));
  }
  const board = createTicketsStore({ clodexHome: D });
  w.save = (rows) => board.save(w.team.root, rows);
  w.rows = () => board.load(w.team.root);
  w.one = (id) => w.rows().find((t) => t.id === id);
  w.save([w.f.one('t1'), { id: 't2', state: 'open', spec: 'the second — tasks/second', taskDir: 'tasks/second', assignee: 'hand', openedAt: 2, startedAt: null, lastActivityAt: 2, ...over }]);
  w.top = top;
  w.spawned = [];
  w.spawn = w.m._spawnTicketSeat;
  w.m._spawnTicketSeat = (opener, team, ticket, roleKey, minted) => { w.spawned.push(minted.name); };
  w.m.archive = async () => {};
  w.retire = () => {
    w.m.sessions.delete(HAND);
    w.f.persistence.upsert({ name: HAND, ephemeral: true, archivedAt: 7 });
  };
  return w;
}

const VERBS = {
  start: (w, reply) => w.m._taskStart(w.sess('lead'), w.team, { id: 't2' }, reply),
  assign: (w, reply) => w.m._taskAssign(w.sess('lead'), w.team, { id: 't2', who: 'hand' }, reply),
  rework: (w, reply) => {
    w.retire();
    w.given = w.one('t1');
    const out = w.m._reworkSeatFor(w.team, w.given, null, 'fix it');
    if (out.unsent) reply(out.unsent);
  },
};
const SEAT = { start: 'team-hand-2', assign: 'team-hand-2', rework: 'team-hand-1-r2' };
const ALL = ['start', 'assign', 'rework'];
const FRESH = ['start', 'assign'];
const KEPT = ['assign', 'rework'];

const ROWS = [
  ['a working folder inside', ALL, { tree: 'data/projects/p/wt', root: 'data/projects/p/repo' }, 'cwd-in-data'],
  ['the data folder itself', KEPT, { tree: 'data' }, 'cwd-in-data'],
  ['a working folder in another case', KEPT, { tree: 'DATA/projects/p/wt' }, 'cwd-in-data'],
  ['a link whose target is inside', ALL, { tree: 'in/p/wt', root: 'in/p/repo' }, 'cwd-in-data'],
  ['a tree not made yet, below a link into the folder', FRESH, { trees: 'data/trees' }, 'cwd-in-data'],
  ['a tree not made yet, below a link to a name inside that is not made yet', FRESH, { trees: 'data/later/trees' }, 'cwd-in-data'],
  ['a tree not made yet, below a link outside', FRESH, { trees: 'data-other' }, null],
  ['a tree not made yet, beside a team root inside', FRESH, { root: 'data/projects/p/repo' }, 'cwd-in-data'],
  ['a shared checkout inside', FRESH, { root: 'data/projects/p/repo', dispatch: 'spawn' }, 'cwd-in-data'],
  ['a tree not made yet, beside a team root outside', FRESH, {}, null],
  ['a shared checkout outside', FRESH, { dispatch: 'spawn' }, null],
  ['a path that cannot be resolved', FRESH, { trees: 'itself' }, 'cwd-unreadable'],
  ['a name that begins alike', ALL, { tree: 'data-other/wt', root: 'data-other/repo' }, null],
  ['no protect list, inside', ALL, { tree: 'data/projects/p/wt', root: 'data/projects/p/repo', list: null }, null],
  ['in a box, inside', ALL, { tree: 'data/projects/p/wt', root: 'data/projects/p/repo', env: { CLODEX_IN_SANDBOX: '1' } }, null],
  ['on linux, inside', ALL, { tree: 'data/projects/p/wt', root: 'data/projects/p/repo', platform: 'linux' }, null],
  ['the switch off, inside', ALL, { tree: 'data/projects/p/wt', root: 'data/projects/p/repo', on: false }, null],
];

for (const [what, verbs, opts, reason] of ROWS) {
  for (const verb of verbs) {
    const { tree, root, ...rest } = opts;
    test(`task ${verb}, ${what}: ${reason ? `refused with ${reason}, and the row stays as it was` : 'dispatched'}`, () => {
      const w = world({ ...rest, ...(verb === 'start' || !tree ? { root } : { tree }) });
      const before = w.rows();
      const replies = [];
      VERBS[verb](w, (text) => replies.push(text));
      if (!reason) {
        assert.deepStrictEqual(w.spawned, [SEAT[verb]], replies.join('\n'));
        return;
      }
      assert.deepStrictEqual(replies, [`${verb} refused: ${TEXTS[reason]}`]);
      assert.deepStrictEqual(w.rows(), before);
      if (verb === 'rework') assert.deepStrictEqual(w.given, before[0]);
      assert.deepStrictEqual([w.spawned, w.said, w.f.created, w.f.injected], [[], [], [], []]);
      assert.deepStrictEqual(w.f.logs.map((l) => l.msg).filter((m) => m.includes('work folder')), [
        verb === 'rework' ? `ticket t1: no replacement for seat ${HAND} — work folder: ${reason}` : `task ${verb} by lead: t2 refused — work folder: ${reason}`,
      ]);
    });
  }
}

test('a running seat past its context limit is kept and not replaced when the new seat would work inside the data folder', () => {
  const w = world({ tree: 'data/projects/p/wt' });
  w.sess(HAND).ctxInfo = { tok: 900000 };
  w.f.persistence.upsert({ name: HAND, ephemeral: true });
  const before = w.rows();
  assert.deepStrictEqual(w.m._reworkSeatFor(w.team, w.one('t1'), HAND, 'fix it'), { seat: HAND, replaced: false });
  assert.deepStrictEqual([w.spawned, w.rows()], [[], before]);
});

test('a reject whose seat has retired tells the lead that nobody got the rework, and why', async () => {
  const w = world({ tree: 'data/projects/p/wt' });
  w.retire();
  const rows = w.rows();
  Object.assign(rows[0], { state: 'done', closedAt: 6, report: 'did it' });
  w.save(rows);
  const said = await w.verb('_taskReject', 'lead', { body: 'fix it' });
  assert.ok(said.endsWith(` — NOTE: the rework was sent to nobody. rework refused: ${IN_DATA} After the repair, [agent:task reject t1] <reason> sends it.`), said);
  assert.deepStrictEqual([w.spawned, w.said], [[], []]);
});

test('_startCapParked: two held rows refused for their working folder are told and logged once each, and a start that gets past the check is told again after it', () => {
  const w = world({ root: 'data/projects/p/repo' });
  const rows = w.rows();
  const parked = { ...rows[1], parked: true, parkedBy: 'cap', parkedCap: '1/1' };
  w.save([rows[0], parked, { ...parked, id: 't3' }]);
  const pass = () => { w.f.injected.length = 0; w.m._startCapParked(w.team, w.sess('lead')); return w.f.injected.length; };
  assert.deepStrictEqual([pass(), pass(), pass()], [2, 0, 0]);
  assert.strictEqual(w.f.logs.filter((l) => /refused — work folder: cwd-in-data/.test(l.msg)).length, 2);
  assert.deepStrictEqual([w.spawned, w.rows().slice(1).map((t) => t.parkedBy)], [[], ['cap', 'cap']]);
  assert.strictEqual(w.m._ticketCwdRefusal(w.team, w.one('t2'), 'lead', 'start', 'worktree', 'b'), null, 'ENTER: a role with no list gets past');
  assert.deepStrictEqual([pass(), pass()], [1, 0]);
});

for (const [what, opts, cwd, ends] of [
  ['a tree beside the root', {}, null, '-t2-the-second'],
  ['a tree beside a root reached through a link', { root: 'in/p/repo' }, null, 'data/projects/p/repo-t2-the-second'],
  ['a tree below the root', { trees: 'data-other' }, null, '.clodex-wt/t2-the-second'],
  ['a role area in a tree', {}, 'scripts', '-t2-the-second/scripts'],
  ['the shared checkout', { dispatch: 'spawn' }, 'scripts', '/scripts'],
]) {
  test(`_ticketSeatCwd names the folder the seat is then made in: ${what}`, async () => {
    const w = world({ ...opts, platform: 'linux' });
    w.team.roles.hand.cwd = cwd;
    const row = { ...w.one('t2') };
    const mode = w.team.roles.hand.dispatch;
    const said = w.m._ticketSeatCwd(w.team, row, w.team.roles.hand, mode, 't2-the-second');
    assert.ok(said.endsWith(ends), said);
    const made = [];
    const cwdMade = await new Promise((resolve, reject) => {
      w.m._injectText = (s, text) => reject(new Error(text));
      w.m.create = async (name, type, at) => { made.push(name); resolve(at); };
      w.m._deliverTicketSpec = () => ({ queued: true });
      w.spawn.call(w.m, w.sess('lead'), w.team, row, 'hand', { name: 'team-hand-2', branch: 't2-the-second' }, mode);
    });
    assert.deepStrictEqual([made, fs.realpathSync(path.dirname(cwdMade)), path.basename(cwdMade)], [['team-hand-2'], fs.realpathSync(path.dirname(said)), path.basename(said)]);
  });
}

test('cwdInData: only a path that does not exist is resolved from above; every other failure is cwd-unreadable', () => {
  const fake = (code) => ({
    realpathSync: (p) => { if (p.startsWith('/a/b')) throw Object.assign(new Error('x'), { code }); return p; },
    readlinkSync: () => { throw Object.assign(new Error('x'), { code: 'EINVAL' }); },
  });
  for (const [code, dir, want] of [
    ['ENOENT', '/a', 'cwd-in-data'], ['ENOENT', '/z', null], ['EACCES', '/a', 'cwd-unreadable'], ['ELOOP', '/z', 'cwd-unreadable'], ['ENOTDIR', '/z', 'cwd-unreadable'], ['EIO', '/z', 'cwd-unreadable'],
  ]) assert.strictEqual(cwdInData('/a/b/c', dir, { fs: fake(code), platform: 'darwin' }), want, `${code} ${dir}`);
});
