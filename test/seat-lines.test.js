'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkTmpRoot } = require('./lib/tmp-roots');
const { seatWorld, dispatchToAccept, HAND } = require('./lib/seat-lines-fixture');
const { createTicketFiles } = require('../ticket-files');

const dirsIn = (text) => [...text.matchAll(/TASK DIR: (\S+)/g)].map((m) => m[1]);
const OLD_RULE = "is relative to the PROJECT'S ARTIFACT DIR";
const NEW_RULE = ' — use this path as it stands: ';
const kindOf = (text) => (/^\[ticket t\d+ [^\]]+\]|^\[ticket t\d+\]/.exec(text) || ['(none)'])[0];

test('switch on: from dispatch to accept, every folder line names the work root and only the loop\'s own files name the data folder', async () => {
  const w = seatWorld({ on: true });
  await dispatchToAccept(w);
  const [t1, t2] = ['merge-fixture', 'second'].map((leaf) => path.join(w.seat, 'tasks', leaf));
  assert.deepStrictEqual(w.toHand().map((t) => [kindOf(t), dirsIn(t)]), [
    ['[ticket t1]', [t1]],
    ['[ticket t1 REPLAY]', [t1, t2]],
    ['[ticket t2 REPLAY]', [t2]],
    ['[ticket t1 HELD]', [t1]],
    ['[ticket t1 rejected]', [t1]],
    ['[ticket t1 more must-fixes]', [t1]],
    ['[ticket t1 more must-fixes REDELIVERY]', [t1]],
    ['[ticket t2 REPLAY]', [t2]],
  ]);
  assert.deepStrictEqual(w.toReviewer().map(dirsIn), [[t1], [], [t1], []]);
  const own = path.join(w.host, 'tasks', 'merge-fixture');
  const texts = [...w.toHand(), ...w.toReviewer()];
  assert.deepStrictEqual(texts.flatMap((t) => [...t.matchAll(new RegExp(`(\\S*)${w.projects}(\\S*)`, 'g'))].map((m) => [m[1], w.projects + m[2]])), [
    ['', 'review-t1-r1.verdict.md'],
    ['', 'review-t1-r1.diff'],
    ['@', 'review-t1-r1.diff'],
    ['', 'review-t1-r2.diff'],
    ['', 'review-t1-r2.delta.diff'],
    ['', 'review-t1-r1.verdict.md'],
    ['@', 'review-t1-r2.diff'],
    ['@', 'review-t1-r2.delta.diff'],
  ].map(([before, name]) => [before, path.join(own, name)]));
  assert.ok(!texts.join('\n').includes(OLD_RULE));
  assert.strictEqual(fs.existsSync(w.workRoot), false, 'the host makes nothing in the work root');
});

test('switch off, or on where the two roots are one: the same run names the data folder in the old words and adds no line', async () => {
  for (const [on, split] of [[false, true], [true, false]]) {
    const w = seatWorld({ on, split });
    await dispatchToAccept(w);
    const [t1, t2] = ['merge-fixture', 'second'].map((leaf) => path.join(w.host, 'tasks', leaf));
    assert.deepStrictEqual(w.toHand().map(dirsIn), [[t1], [t1], [t2], [], [], [], [], [t2]]);
    assert.deepStrictEqual(w.toReviewer().map(dirsIn), [[t1], [], [t1], []]);
    const all = [...w.toHand(), ...w.toReviewer()].join('\n');
    assert.strictEqual(all.split(OLD_RULE).length - 1, 6);
    assert.ok(!all.includes(NEW_RULE) && !all.includes('also open and yours') && !all.includes(w.workRoot), 'nothing of the switch shows');
  }
});

for (const [form, row, below] of [
  ['relative', () => ({ taskDir: 'tasks/x/SPEC.md' }), 'tasks/x'],
  ['absolute below the data folder', (w) => ({ taskDir: path.join(w.host, 'tasks/x') }), 'tasks/x'],
  ['absolute below the work root', (w) => ({ taskDir: path.join(w.seat, 'tasks/x') }), 'tasks/x'],
  ['none, on a report ticket', () => ({ done: 'report' }), 'tasks/t9'],
  ['none, on a branch ticket', () => ({}), null],
  ['one that leaves the folder', () => ({ taskDir: 'tasks/../../../../x' }), null],
]) {
  test(`_ticketTaskDirRender, pointer ${form}`, () => {
    const on = seatWorld({ on: true });
    const got = on.m._ticketTaskDirRender(on.team, { id: 't9', ...row(on) });
    const dir = below && path.join(on.seat, below);
    assert.strictEqual(got.dir, dir);
    assert.deepStrictEqual([got.line.startsWith(`TASK DIR: ${dir}${NEW_RULE}`), got.line.endsWith(' So create it rather than working without one.\n')], [!!below, !!below]);
    assert.strictEqual(got.rule.startsWith(NEW_RULE), !!below);
    const off = seatWorld();
    assert.strictEqual(off.m._ticketTaskDirRender(off.team, { id: 't9', ...row(off) }).line !== '', form === 'relative');
  });
}

const POINTERS = [
  ['relative', () => 'tasks/x', 'tasks/x', 'tasks/x'],
  ['absolute, data folder', (w) => `${w.host}/tasks/x/SPEC.md`, 'tasks/x', 'tasks/x'],
  ['absolute, work root', (w) => `${w.seat}/tasks/x/SPEC.md`, 'tasks/x', null],
  ['~/, data folder', (w) => `~/${path.relative(w.home, w.host)}/tasks/x`, 'tasks/x', 'tasks/x'],
  ['~/, work root', (w) => `~/${path.relative(w.home, w.seat)}/tasks/x/`, 'tasks/x', null],
  ['another project, absolute, data folder', (w) => `${w.projects}/other-12345678/tasks/x/SPEC.md`, 'tasks/x', 'tasks/x', 'other-12345678'],
  ['another project, absolute, work root', (w) => `${w.workRoot}/other-12345678/tasks/x/SPEC.md`, 'tasks/x', null, 'other-12345678'],
  ['another project, ~/, data folder', (w) => `~/${path.relative(w.home, w.projects)}/other-12345678/tasks/x`, 'tasks/x', 'tasks/x', 'other-12345678'],
  ['another project, ~/, work root', (w) => `~/${path.relative(w.home, w.workRoot)}/other-12345678/tasks/x/`, 'tasks/x', null, 'other-12345678'],
  ['another project, below no tasks folder, work root', (w) => `${w.workRoot}/other-12345678/x`, 'x', null, 'other-12345678'],
  ['the work root itself', (w) => w.workRoot, null, null],
  ['a project folder of the work root itself', (w) => `${w.workRoot}/other-12345678`, null, null],
  ['a name that only starts like the work root', (w) => `${w.workRoot}x/other-12345678/tasks/x`, null, null],
  ['outside both', () => '/etc/tasks/x', null, null],
  ['.. out of the project, relative', () => 'tasks/../../../x', null, null],
  ['.. out of the project, work root', (w) => `${w.seat}/../other-12345678/tasks/x`, null, null],
  ['.. that stays inside, work root', (w) => `${w.seat}/tasks/y/../x`, null, null],
];
for (const [name, pointer, on, off, other] of POINTERS) {
  test(`_hostTicketDir and _seatTicketDir, pointer: ${name}`, () => {
    for (const [state, below] of [[true, on], [false, off]]) {
      const home = path.dirname(mkTmpRoot('clodex-home-'));
      const w = seatWorld({ on: state, extraDeps: { os: { ...os, homedir: () => home } } });
      w.home = home;
      const row = { id: 't9', taskDir: pointer(w) };
      const at = (r) => (r.ok ? r.dir : null);
      const [host, seat] = other ? [`${w.projects}/${other}`, `${w.workRoot}/${other}`] : [w.host, w.seat];
      assert.strictEqual(at(w.m._hostTicketDir(w.team, row)), below && path.join(host, below), `host, on: ${state}`);
      assert.strictEqual(at(w.m._seatTicketDir(w.team, row)), below && path.join(state ? seat : host, below), `seat, on: ${state}`);
    }
  });
}

test('switch on, a pointer into another project: from dispatch to accept every folder line is below the work root', async () => {
  for (const root of ['projects', 'workRoot']) {
    const w = seatWorld({ on: true });
    w.f.tstore.save(w.team.root, [{ ...w.f.one(), taskDir: `${w[root]}/other-12345678/tasks/far/SPEC.md` }]);
    await dispatchToAccept(w);
    const dirs = [...w.toHand(), ...w.toReviewer()].flatMap(dirsIn);
    const far = path.join(w.workRoot, 'other-12345678', 'tasks', 'far');
    assert.deepStrictEqual([dirs.length, dirs.filter((d) => d === far).length], [11, 8], root);
    assert.deepStrictEqual(dirs.filter((d) => !d.startsWith(`${w.workRoot}/`)), []);
    assert.ok(fs.existsSync(path.join(w.projects, 'other-12345678', 'tasks', 'far', 'review-t1-r1.diff')), 'the loop\'s own files stay in the data folder');
    assert.strictEqual(fs.existsSync(w.workRoot), false, 'the host makes nothing in the work root');
  }
});

test('_deliverTicketSpec: an absolute pointer gets its line only with the switch on', () => {
  for (const on of [true, false]) {
    const w = seatWorld({ on });
    const row = { ...w.f.one(), assignee: HAND, taskDir: path.join(w.host, 'tasks', 'x') };
    w.m._deliverTicketSpec(w.team, row, 'the spec', 'lead');
    assert.deepStrictEqual(w.toHand().map(dirsIn), [on ? [path.join(w.seat, 'tasks', 'x')] : []]);
  }
});

test('_replayOpenTickets, _alsoOpenLines: every other open ticket of the seat has one line, one with no folder says so, and other seats\' tickets are left out', () => {
  for (const on of [true, false]) {
    const w = seatWorld({ on, ticketOver: { assignee: HAND, role: 'hand', startedAt: 1 } });
    w.add({ id: 't2', spec: 's', taskDir: 'tasks/second' });
    w.add({ id: 't3', spec: 's' });
    w.add({ id: 't4', spec: 's', taskDir: 'tasks/fourth', assignee: 'lead', role: undefined });
    w.sess(HAND).incarnation = 'second-life';
    w.m._replayOpenTickets(w.sess(HAND));
    const lines = w.toHand()[0].split('\n').filter((l) => /ticket t[234]/.test(l));
    assert.strictEqual(w.toHand().length, 1, 'ENTER: one message');
    assert.deepStrictEqual(lines, on ? [
      `TASK DIR: ${path.join(w.seat, 'tasks', 'second')} — ticket t2, also open and yours; its spec is not in this message.`,
      'ALSO OPEN: ticket t3, also yours; it has no task folder and its spec is not in this message.',
    ] : []);
  }
});

test('_taskRejectFollowUp: both bodies built again at delivery carry the line', async () => {
  for (const disposition of ['parked', 'injected']) {
    for (const on of [true, false]) {
      const w = seatWorld({ on, ticketOver: { assignee: HAND, role: 'hand', startedAt: 1, reworkRound: 1 } });
      const rebuilt = [];
      w.m._redirectCarry = () => ({ reason: 'both', carried: true });
      w.m._armSpecConfirm = () => ({ reason: 'both', carried: true });
      w.m._gatedDeliver = (to, by, body, urgent, tag, onWrite, opts) => {
        if (disposition === 'injected') onWrite(disposition);
        rebuilt.push(opts.rebody(disposition));
        return { queued: true };
      };
      await w.verb('_taskReject', 'lead', { body: 'more' });
      assert.strictEqual(rebuilt.length, 1, 'ENTER: one body built again');
      assert.ok(rebuilt[0].endsWith('\nboth'), rebuilt[0]);
      assert.deepStrictEqual(dirsIn(rebuilt[0]), on ? [path.join(w.seat, 'tasks', 'merge-fixture')] : [], `${disposition}, on: ${on}`);
    }
  }
});

test('_reworkSeatFor, _seatSideDir: the first message of a replaced seat names the task folder once as a line and once for the journal', async () => {
  for (const [verb, label, over] of [['_taskReject', 'rejected', { state: 'done' }], ['_taskReject', 'more must-fixes', { reworkRound: 1 }], ['loop', 'rejected', { state: 'done' }]]) {
    for (const on of [true, false]) {
      const w = seatWorld({ on, ticketOver: { assignee: HAND, role: 'hand', startedAt: 1, ...over } });
      w.f.persistence.upsert({ name: HAND, ephemeral: true });
      w.sess(HAND).ctxInfo = { tok: 900000, model: null };
      w.m.archive = async () => {};
      const spawned = [];
      w.m._spawnTicketSeat = (opener, team, ticket, role, seat, mode, backlog, prelude) => {
        w.f.seat(seat.name);
        w.m._deliverTicketSpec(team, ticket, ticket.spec, 'clodex-team', true, false, false, null, backlog, prelude);
        spawned.push(w.said.filter((s) => s.to === seat.name).map((s) => s.text));
      };
      if (verb === 'loop') w.m._rejectTicketFromLoop(w.team, 't1', 'fix it');
      else await w.verb(verb, 'lead', { body: 'fix it' });
      const at = path.join(on ? w.seat : w.host, 'tasks', 'merge-fixture');
      assert.deepStrictEqual(spawned.map((s) => s.length), [1], 'ENTER: one seat, one message');
      const text = spawned[0][0];
      assert.ok(text.includes(`[ticket t1 ${label}] CLOSE WITH`), text);
      assert.deepStrictEqual(dirsIn(text), [at]);
      assert.ok(text.includes(`the diff, and JOURNAL.md in ${on ? at : 'your tree'} before touching anything.`), text);
    }
  }
});

test('_ownTicketLine: task add, start and assign by the seat that holds the ticket: the reply ends with the line, and only then', async () => {
  const line = (w, leaf) => `\nTASK DIR: ${path.join(w.seat, 'tasks', leaf)}${NEW_RULE}`;
  for (const on of [true, false]) {
    const w = seatWorld({ on, ticketOver: { worktree: undefined } });
    w.m._taskAck = (s, text) => w.f.injected.push(text);
    const ends = (reply, leaf) => {
      assert.ok(reply.includes('ticket t'), reply);
      const at = reply.indexOf('\nTASK DIR: ');
      assert.deepStrictEqual([at >= 0, dirsIn(reply).length], [on, on ? 1 : 0], reply);
      if (on) assert.ok(reply.slice(at).startsWith(line(w, leaf)) && reply.endsWith('without one.'), reply);
    };
    ends(await w.verb('_taskAdd', 'lead', { id: null, who: 'lead', body: 'one — tasks/one' }), 'one');
    ends(await w.verb('_taskAdd', 'lead', { id: null, who: 'lead', park: true, body: 'two — tasks/two' }), 'two');
    ends(await w.verb('_taskAdd', 'lead', { id: null, who: 'lead', start: true, body: 'three — tasks/three' }), 'three');
    ends(await w.verb('_taskStart', 'lead', { id: 't2' }), 'one');
    ends(await w.verb('_taskAssign', 'lead', { id: 't1', who: 'lead' }), 'merge-fixture');
    for (const reply of [
      await w.verb('_taskAdd', 'lead', { id: null, who: 'hand', body: 'four — tasks/four' }),
      await w.verb('_taskStart', 'lead', { id: 't5' }),
      await w.verb('_taskAssign', 'lead', { id: 't5', who: 'hand' }),
    ]) {
      assert.match(reply, /ticket t5(:| →) /);
      assert.deepStrictEqual(dirsIn(reply), []);
    }
    assert.strictEqual(w.f.one('t4').spec, 'three — tasks/three', 'ENTER: three adds before the last');
  }
});

test('_taskRespec, _respecUnderTest: the reply to the seat that holds the ticket ends with the line of the new folder, and only then', async () => {
  for (const [holder, on, over] of [
    ['lead', true, { startedAt: 1 }],
    ['lead', true, { startedAt: null }],
    ['lead', true, { state: 'done', mergeWaiting: 'testing-candidate' }],
    ['lead', false, { startedAt: 1 }],
    [HAND, true, { startedAt: 1 }],
  ]) {
    const w = seatWorld({ on, ticketOver: { assignee: holder, startedAt: 1, ...over } });
    const reply = await w.verb('_taskRespec', 'lead', { body: 'again — tasks/moved' });
    assert.match(reply, /^ticket t1 respec'd/);
    assert.strictEqual(w.f.one().taskDir, 'tasks/moved', 'ENTER: the folder changed');
    const line = `\nTASK DIR: ${path.join(w.seat, 'tasks', 'moved')}${NEW_RULE}`;
    const own = on && holder === 'lead';
    assert.deepStrictEqual([reply.includes(line), reply.endsWith('without one.'), dirsIn(reply).length], [own, own, own ? 1 : 0], reply);
  }
});

test('_seatSideLine: with the switch on a name@host seat gets no line and no path of this host', () => {
  const w = seatWorld({ on: true, ticketOver: { assignee: 'far@box', startedAt: 1 } });
  const row = w.f.one();
  w.m._deliverTicketSpec(w.team, row, row.spec, 'lead');
  w.m._notifyHandOfHold(w.team, 't1', 'a step', 'why');
  const box = { team: w.team, ticket: row, seat: 'far@box' };
  const texts = [...w.said.filter((s) => s.to === 'far@box').map((s) => s.text),
    w.m._redirectDeliveryText('t1', 'rejected', 'why', false, 'lead', box), w.m._redirectDeliveryText('t1', 'rejected', 'why', true, null, box)];
  assert.strictEqual(texts.length, 4, 'ENTER: spec, hold and two redirects');
  for (const t of texts) assert.deepStrictEqual([dirsIn(t), t.includes(w.workRoot), t.includes(w.f.home)], [[], false, false], t);
});

test('_spawnTicketReview: a report ticket whose only artifact is its report opens the seat folder only when it is there', () => {
  for (const [on, made, want] of [[true, false, ['host']], [true, true, ['seat', 'host']], [false, false, ['host']]]) {
    const w = seatWorld({ on });
    w.add({ id: 't2', state: 'done', loopStep: 'verify', done: 'report', spec: 's', closedAt: 3, report: 'said', reportedBy: HAND });
    const at = { host: path.join(w.host, 'tasks', 't2'), seat: path.join(w.seat, 'tasks', 't2') };
    if (made) fs.mkdirSync(at.seat, { recursive: true });
    assert.strictEqual(w.m._snapshotArtifacts(w.team, w.f.one('t2'), { write: true }).ok, true, 'ENTER: a snapshot');
    let dirs = null;
    w.m._handleTeamReview = (session, scope, opts) => { dirs = opts.addDirs; };
    w.m._spawnTicketReview(w.team, 't2', null, null, { round: 0 });
    assert.deepStrictEqual(dirs, want.map((k) => at[k]));
  }
});

const PLANTED = [
  ['link', (at, other) => fs.symlinkSync(other, at)],
  ['hard-link', (at, other) => fs.linkSync(other, at)],
  ['not-regular', (at) => cp.execFileSync('mkfifo', [at], { timeout: 30000, killSignal: 'SIGKILL' })],
  ['too-big', (at) => { fs.writeFileSync(at, ''); fs.truncateSync(at, 5 * 1024 * 1024 + 1); }],
  ['unread', (at) => { fs.writeFileSync(path.join(path.dirname(at), 'plain'), 'x'); }],
];

test('readText: the text, null in silence when there is no file, and null with one line of reason and name otherwise', () => {
  const dir = mkTmpRoot('clodex-read-');
  const other = path.join(mkTmpRoot('clodex-outside-'), 'other');
  fs.writeFileSync(other, 'MARK-CONTENT');
  const said = [];
  const lying = { ...fs, openSync: (p, ...rest) => { if (/unread/.test(p)) throw Object.assign(new Error(p), { code: 'EACCES' }); return fs.openSync(p, ...rest); } };
  const files = createTicketFiles({ fs: lying, path, ensureDir: () => {}, log: { warn: (...a) => said.push(a) } });
  const dest = { base: dir, dir };
  const long = `${'é'.repeat(300 * 1024)}\n`;
  fs.writeFileSync(path.join(dir, 'whole.md'), long);
  assert.strictEqual(files.readText(dest, 'whole.md') === long, true, 'a character cut by a read block is whole again');
  assert.strictEqual(files.readText(dest, 'absent.md'), null);
  assert.deepStrictEqual(said, []);
  for (const [reason, plant] of PLANTED) {
    plant(path.join(dir, `at-${reason}`), other);
    assert.strictEqual(files.readText(dest, `at-${reason}`), null, reason);
    assert.deepStrictEqual(said.splice(0), [['ticket', `ticket file refused (${reason}): at-${reason}`]]);
  }
});

test('_artifactScope and _requeueMergeAtBoot: a host file that is a link counts as absent', () => {
  const w = seatWorld({ ticketOver: { state: 'done', verdict: 'ACCEPT', reviewRound: 1, rounds: [{ round: 1, verdictFile: 'review-t1-r1.verdict.md' }] } });
  const dir = path.join(w.host, 'tasks', 'merge-fixture');
  const other = mkTmpRoot('clodex-outside-');
  fs.mkdirSync(dir, { recursive: true });
  const put = (name, body, link) => {
    fs.rmSync(path.join(dir, name), { force: true });
    const at = path.join(link ? other : dir, name);
    fs.writeFileSync(at, body);
    if (link) fs.symlinkSync(at, path.join(dir, name));
  };
  const row = { ...w.f.one(), artifact: { dir, round: 1, files: 1, digest: 'd' } };
  const queued = [];
  w.m._queueAutoMerge = (team, id, landedOn, text) => queued.push(text);
  const refused = () => w.f.logs.filter((l) => l.level === 'warn').map((l) => l.msg);
  for (const link of [false, true]) {
    put('.artifact-r1.json', JSON.stringify({ ticket: 't1', files: [{ path: 'a.md', bytes: 1, sha256: 's' }] }), link);
    put('review-t1-r1.verdict.md', 'VERDICT: ACCEPT\n\nMARK-VERDICT\n', link);
    const { files } = w.m._artifactScope(w.team, row);
    w.m._requeueMergeAtBoot(w.team, row);
    assert.deepStrictEqual([files.length, /MARK-VERDICT/.test(queued.pop())], link ? [0, false] : [1, true]);
    assert.deepStrictEqual(refused(), link ? ['ticket file refused (link): .artifact-r1.json', 'ticket file refused (link): review-t1-r1.verdict.md'] : []);
  }
});

