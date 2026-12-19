'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const recordsLib = require('../scripts/clodex-records');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createLocalPorts } = require('../operator-assistant-ports');
const { createTools } = require('../operator-assistant-tools');
const { createTeamReads } = require('../ticket-activity');

const NOW = Date.parse('2026-12-19T07:02:47Z');
const HOUR = 3600000;
const DAY = 24 * HOUR;

function record(root, { id, kind, at, sources = [], supersedes = [], clauses, extra = [] }) {
  const lines = [`id: ${id}`, 'scope: clodex', 'node: n', 'writer: cli', `recorded_at: ${at}`, `kind: ${kind}`, 'topics: sessions', 'taken_by: self', ...extra,
    ...supersedes.map((s) => `supersedes: ${s}`), ...sources.map((s) => `source: ${s}`), '', ...clauses.map((c, i) => `c${i + 1} statement: ${c}`), ''];
  fs.writeFileSync(path.join(root, 'clodex', 'records', `${id}.md`), lines.join('\n'));
}

const HOOK = 'One action for you after today\'s releases (now on v5.249.1): the contrarian seat is a Codex seat and is waiting at Codex\'s "Hooks need review" question. Open contrarian\'s terminal and choose "Trust all and continue".';
const SHARE = 'Why avh-lead on murmurfi cannot see me: this laptop shares no agents with murmurfi. The murmurfi peer row was created before the "Share my agents" tick existed.';
const LEFTOVERS = 'Correction to what I told you about debian after the test: it was not fully back as it was. Left there by my run: three revoked client rows. Say if you want the rest removed.';
const ASK = 'Sends to a lead on a peer: should the Assistant send to a lead on another Clodex without a click? Say which.';
const ESCALATED = 't9844 (team clodex), "operator-started turns run on the stronger model", was escalated to its lead at 00:23Z. The ticket loop\'s merge failed at the suite step after the reviewer\'s ACCEPT at 00:14Z.';
const DONE_UNPROVEN = 't9804 (team clodex) came back done at 10:21Z, but the real-peer run on debian did not happen.';
const CANNOT_START = (seat) => `Seat ${seat} cannot start: Codex's own startup prompt (hook review) is up in its terminal. Answer it in that terminal; nothing is typed into it until you do.`;
const PERMIT = (seat, id) => `Seat ${seat} (ticket ${id}) is waiting on a permission dialog: Claude needs your permission. Allow or deny it in the attention view; it holds the ticket until you do.`;

function rig(t, more = []) {
  const root = mkTmpRoot('waiting-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'clodex', 'records'), { recursive: true });
  record(root, { id: 'clodex-20261217-aa01', kind: 'decision', at: '2026-12-17T05:28:42Z', sources: ['inbox nhook1', 'log tasks/decisions.log @ 2026-12-16T16:57:03Z approved hooks on contrarian'], clauses: ['The operator approved the codex hook in contrarian\'s terminal on 2026-12-16.'] });
  record(root, { id: 'clodex-20261216-aa02', kind: 'decision', at: '2026-12-16T14:26:25Z', sources: ['inbox nshare1'], clauses: ['The share tick is set on the murmurfi peer row.'] });
  record(root, { id: 'clodex-20261218-aa03', kind: 'observation', at: '2026-12-18T01:00:00Z', supersedes: ['clodex-20261216-aa02 c1 reverses'], clauses: ['The share tick on murmurfi is unset again.'] });
  record(root, { id: 'clodex-20261218-aa04', kind: 'decision', at: '2026-12-18T02:00:00Z', clauses: [`Settled: ${LEFTOVERS}`] });
  record(root, { id: 'clodex-20261215-aa05', kind: 'question', at: '2026-12-15T10:00:00Z', sources: ['inbox nask1'], extra: ['owner: operator', 'due: 2026-12-20T00:00:00Z'], clauses: ['Does a send to a lead on a peer need a click?'] });
  record(root, { id: 'clodex-20261216-aa06', kind: 'decision', at: '2026-12-16T09:00:00Z', supersedes: ['clodex-20261215-aa05 c1 answers'], clauses: ['A send to a lead on a peer needs no click.'] });
  const board = [
    { id: 't9844', team: 'clodex', state: 'done', events: [{ kind: 'merged', sha: 'abc' }] },
    { id: 't9804', team: 'clodex', state: 'done', events: [] },
    { id: 't9790', team: 'clodex', state: 'open', events: [] },
  ];
  const notes = [
    { id: '54esc1', from: 'Assistant · clodex', createdAt: NOW - HOUR, readAt: null, body: ESCALATED },
    { id: 'p9790', from: 'clodex', createdAt: NOW - 2 * HOUR, readAt: null, body: PERMIT('clodex-diag-9790', 't9790') },
    { id: '0tdone', from: 'Assistant · clodex', createdAt: NOW - 3 * HOUR, readAt: null, body: DONE_UNPROVEN },
    { id: 'nleft1', from: 'clodex', createdAt: NOW - DAY, readAt: null, body: LEFTOVERS },
    { id: 'nhook1', from: 'clodex', createdAt: NOW - 2 * DAY, readAt: null, body: HOOK },
    { id: 'nshare1', from: 'clodex', createdAt: NOW - 3 * DAY, readAt: null, body: SHARE },
    { id: 'nask1', from: 'clodex', createdAt: NOW - 4 * DAY, readAt: null, body: ASK },
    { id: 'q3gone', from: 'contrarian', createdAt: NOW - 5 * DAY, readAt: null, body: CANNOT_START('clodex-old-codex') },
    { id: 'tdlive', from: 'contrarian', createdAt: NOW - 5 * DAY - 1, readAt: null, body: CANNOT_START('contrarian') },
    { id: 'nother', from: 'Assistant · nosuchteam', createdAt: NOW - 6 * DAY, readAt: null, body: 't9844 (team nosuchteam) was escalated.' },
    ...more,
  ];
  const ports = createLocalPorts({
    ticketsStore: { read: () => board, withArchive: (r, rows) => rows },
    loadManifest: (n) => (n === 'clodex' ? { name: 'clodex', root: '/r/c', lead: 'clodex' } : null),
    teamOfSeat: (s) => (['clodex', 'contrarian'].includes(s) ? 'clodex' : null),
    sessions: () => [{ name: 'clodex', team: 'clodex' }, { name: 'contrarian', team: 'clodex' }, { name: 'clodex-diag-9790', team: 'clodex' }],
    notifications: { list: () => notes },
    archivedSeats: () => [['clodex-old-codex', NOW - DAY]],
    recordsLib, recordsRoot: root, fs, path, now: () => NOW,
  });
  return { ports, root };
}

test('run 6\'s settled notes: a live decision citing the note, or an answer to the question it raised, settles it; a superseded record or one repeating its words does not', async (t) => {
  const { ports } = rig(t);
  const page = await ports.inbox({ limit: 20 });
  const marks = Object.fromEntries(page.notes.map((n) => [n.id, [n.closed, n.subjects, n.settledBy || null]]));
  assert.deepStrictEqual(marks, {
    '54esc1': [true, ['t9844 merged'], null],
    p9790: [false, ['t9790 open', 'seat clodex-diag-9790 live'], null],
    '0tdone': [true, ['t9804 done'], null],
    nleft1: [null, null, null],
    nhook1: [true, ['record clodex-20261217-aa01'], 'clodex-20261217-aa01'],
    nshare1: [null, null, null],
    nask1: [true, ['record clodex-20261216-aa06'], 'clodex-20261216-aa06'],
    q3gone: [true, ['seat clodex-old-codex archived'], null],
    tdlive: [null, null, null],
    nother: [null, null, null],
  });
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const lines = (await tools.handle({ generation: 1 }, { tool: 'inbox', args: {} })).reply.split('\n');
  assert.ok(lines.some((l) => l.startsWith('nhook1 clodex 2026-12-17T07:02:47.000Z (unread, 2 days old, settled: record clodex-20261217-aa01): ')), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('nshare1 clodex 2026-12-16T07:02:47.000Z (unread, 3 days old, subject not checked): ')), lines.join('\n'));
});

test('the team-filtered inbox read keeps the Assistant\'s own notes on that team', async (t) => {
  const { ports } = rig(t);
  const page = await ports.inbox({ team: 'clodex', limit: 20 });
  assert.deepStrictEqual(page.notes.map((n) => n.id), ['54esc1', 'p9790', '0tdone', 'nleft1', 'nhook1', 'nshare1', 'nask1', 'q3gone', 'tdlive']);
});

test('an inbox read for what is waiting gives the open group whole, the not checked group as a count with ids, and leaves the settled ones out', async (t) => {
  const { ports } = rig(t);
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const r = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { team: 'clodex', unread: true, waiting: true } });
  assert.strictEqual(r.ok, true, r.reply);
  const lines = r.reply.split('\n');
  assert.strictEqual(lines[1], 'inbox: 9 notes checked of 9 in all', r.reply);
  assert.deepStrictEqual(lines.slice(4, 7), [
    'may need you, unread notes a lead sent that nothing found settles: 2',
    'not checked, the host cannot tell whether they are settled: 1: tdlive',
    'settled, left out: 5: 54esc1, 0tdone, nhook1, nask1, q3gone',
  ], r.reply);
  const open = lines.indexOf('open, waiting on the operator: 1');
  assert.ok(open > 0, r.reply);
  assert.ok(lines[open + 1].startsWith('p9790 clodex 2026-12-19T05:02:47.000Z (unread, 2 h 0 min old, subject open: t9790 open, seat clodex-diag-9790 live): Seat clodex-diag-9790'), r.reply);
  assert.deepStrictEqual(lines.slice(open + 2), [
    'may need you:',
    `nleft1 clodex, 24 h 0 min old: ${LEFTOVERS.slice(0, 200)}`,
    `nshare1 clodex, 3 days old: ${SHARE}`,
  ], r.reply);
  assert.ok(lines.includes('Grouped for what is waiting on the operator; the counts cover every note checked. Report the open group as waiting on him. List the may need you group by name, as possibly waiting, apart from the open group. Of the remaining not checked notes say only how many there are and that he can ask for them, unless he asks for everything; never present one of them as waiting on him. Settled notes are left out.'), r.reply);
  assert.ok(!r.reply.includes('Hooks need review'), r.reply);
  const core = fs.readFileSync(path.join(__dirname, '..', 'resources', 'operator-assistant', 'core.md'), 'utf8');
  assert.ok(core.includes('When the operator asks what is waiting on him, read the inbox with `waiting` set. Report the open group as waiting. List the may need you group by name (sender, age, what it says) as possibly waiting on him, clearly apart from the open group. Of the remaining not checked notes give only how many there are and that he can ask for them, unless he asks for everything; never present a not checked note as waiting on him.'), 'core.md');
});

test('the may need you group holds an unread note a lead sent that nothing settles, newest first and at most five; not a settled note, not a seat\'s status note', async (t) => {
  const more = Array.from({ length: 5 }, (_, i) => ({ id: `nlead${i}`, from: 'clodex', createdAt: NOW - 7 * DAY - i, readAt: null, body: `Old ask ${i}: say which.` }));
  more.push({ id: 'gone1', from: 'clodex', createdAt: NOW - DAY / 2, readAt: null, body: 'Seat gone-seat (spawned by clodex) cannot start: Codex\'s own startup prompt (hook review) is up in its terminal.' });
  const { ports } = rig(t, more);
  const page = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20 });
  assert.deepStrictEqual(page.mayNeed.map((n) => [n.id, n.from]), [['nleft1', 'clodex'], ['nshare1', 'clodex'], ['nlead0', 'clodex'], ['nlead1', 'clodex'], ['nlead2', 'clodex']]);
  assert.deepStrictEqual(page.mayNeed[0], { id: 'nleft1', from: 'clodex', ageMs: DAY, text: LEFTOVERS.slice(0, 200) });
  assert.deepStrictEqual(page.tally, { open: 1, unknown: 9, settled: 5 });
});

test('a note from a sender on no roster joins the team read when that team\'s records cite it, and a live record in the read\'s scope settles it', async (t) => {
  const more = [
    { id: 'tdx5', from: 'outsider', createdAt: NOW - 8 * DAY, readAt: null, body: CANNOT_START('outsider') },
    { id: 'tdx6', from: 'outsider', createdAt: NOW - 9 * DAY, readAt: null, body: CANNOT_START('outsider') },
  ];
  const { ports, root } = rig(t, more);
  record(root, { id: 'clodex-20261218-aa07', kind: 'decision', at: '2026-12-18T03:00:00Z', sources: ['inbox tdx5 (hook trusted)'], clauses: ['The operator trusted the hooks on outsider.'] });
  const page = await ports.inbox({ team: 'clodex', unread: true, limit: 20 });
  const got = page.notes.find((n) => n.id === 'tdx5');
  assert.deepStrictEqual(got && [got.closed, got.subjects, got.settledBy], [true, ['record clodex-20261218-aa07'], 'clodex-20261218-aa07']);
  assert.ok(!page.notes.some((n) => n.id === 'tdx6'), 'an uncited note from a rosterless sender stays out of the team read');
});

test('the waiting read counts every unread note while the limit caps only the notes listed', async (t) => {
  const { ports } = rig(t);
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const r = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { team: 'clodex', unread: true, waiting: true, limit: 2 } });
  const lines = r.reply.split('\n');
  assert.strictEqual(lines[1], 'inbox: 9 notes checked of 9 in all', r.reply);
  assert.deepStrictEqual(lines.slice(4, 7), [
    'may need you, unread notes a lead sent that nothing found settles: 2',
    'not checked, the host cannot tell whether they are settled: 1',
    'settled, left out: 5; 1 of them listed: 54esc1',
  ], r.reply);
  assert.ok(lines.includes('open, waiting on the operator: 1'), r.reply);
});

test('an activity row whose must-fix headline was cut says so and names the ticket read', async () => {
  const at = NOW - DAY;
  const mustFix = '1. **`operator-assistant-ports.js:789-801` (subjects): a permission or cannot-start note whose seat is archived stays open.** detail';
  const board = [{
    id: 't9852', team: 'a', role: 'hand', title: 'inbox marks', openedAt: at, state: 'done', closedAt: at + 2 * HOUR,
    events: [{ at, kind: 'add', by: 'lead' }, { at: at + 60000, kind: 'start', by: 'lead' }, { at: at + 30 * 60000, kind: 'verdict', verdict: 'REWORK', round: 1, by: 'lead' },
      { at: at + 31 * 60000, kind: 'reject', cause: 'review REWORK', by: 'lead' }, { at: at + 90 * 60000, kind: 'verdict', verdict: 'REWORK', round: 2, by: 'lead' }],
    rounds: [{ round: 1, mustFix }, { round: 2, mustFix: '1. **Short one.**' }],
  }];
  const ticketsStore = { read: () => board, withArchive: (r, rows) => rows };
  const loadManifest = (n) => (n === 'a' ? { root: '/r/a' } : null);
  const teamReads = createTeamReads({ ticketsStore, loadManifest, teamsDir: '/teams', fs: { readFileSync: () => { const e = new Error('no'); e.code = 'ENOENT'; throw e; } }, path, now: () => NOW });
  const ports = createLocalPorts({ ticketsStore, loadManifest, sessions: () => [], fs: {}, path, teamReads, now: () => NOW });
  const job = { kind: 'operator', thread: 'a', state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'a', teams: ['a'], peers: [], verbs: ['activity'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['a'] });
  const r = await tools.handle({ generation: 1 }, { tool: 'activity', args: { since: '2026-12-11T00:00:00.000Z', until: '2026-12-19T07:00:00.000Z' } });
  const lines = r.reply.split('\n');
  const cut = lines.find((l) => l.startsWith('  review round 1 REWORK'));
  assert.strictEqual(cut, '  review round 1 REWORK, verdict_at 2026-12-18T07:32Z: <<< `operator-assistant-ports.js:789-801` (subjects): a permission or cannot-start n… >>> [must-fix cut at 80 characters, not its whole text: read ticket t9852 before you give it as the reason]', r.reply);
  assert.strictEqual(lines.find((l) => l.startsWith('  review round 2 REWORK')), '  review round 2 REWORK, verdict_at 2026-12-18T08:32Z: <<< Short one. >>>', r.reply);
});
