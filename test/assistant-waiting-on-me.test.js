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
    teamOfSeat: (s) => (['clodex', 'contrarian', 'clodex-diag-9790'].includes(s) ? 'clodex' : null),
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
  const guessAt = lines.findIndex((l) => l.startsWith('may need you, a guess'));
  assert.deepStrictEqual(lines.slice(4, 7), [
    'A question is a note an agent raised as one: it stays open until the operator answers it or its raiser or that team\'s lead withdraws it, whatever its age and whether he has read it. The questions are counted over the whole inbox.',
    'questions waiting on the operator: 0 open',
    'closed by a seat in the last 7 days, not by the operator: 0',
  ], r.reply);
  assert.deepStrictEqual(lines.slice(guessAt, guessAt + 3), [
    'may need you, a guess over the unread notes not raised as questions: 2 of the 3 the host could not classify',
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
  assert.ok(lines.includes('Grouped for what is waiting on the operator; the counts cover every note checked. Report the questions as waiting on him, and never say nothing is waiting while any question is open, on this team or another. Report the open group as waiting on him too. The may need you group is a guess by a rule of thumb over notes not raised as questions: list it by name apart from the questions and the open group, say it is a guess and give its count as k of n. Of the remaining not checked notes say only how many there are and that he can ask for them, unless he asks for everything; never present one of them as waiting on him. Settled notes are left out. Mention the questions closed by a seat briefly; the reason given is that agent\'s claim, not a fact.'), r.reply);
  assert.ok(!r.reply.includes('Hooks need review'), r.reply);
  const core = fs.readFileSync(path.join(__dirname, '..', 'resources', 'operator-assistant', 'core.md'), 'utf8');
  assert.ok(core.includes('When the operator asks what is waiting on him, read the inbox with `waiting` set. Report the open questions agents raised as waiting on him, each by name (id, sender, team, age, what it asks), whatever their age, with the count of older ones; when he asks for those, page with `questions_from`. Never say nothing is waiting while the questions count is above zero.'), 'core.md');
  assert.ok(core.includes('You have no tool to close, handle or reopen an inbox note or question'), 'core.md');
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
  const guessAt = lines.findIndex((l) => l.startsWith('may need you, a guess'));
  assert.deepStrictEqual(lines.slice(guessAt, guessAt + 3), [
    'may need you, a guess over the unread notes not raised as questions: 2 of the 3 the host could not classify',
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

const QUOTA_95 = 'Claude plan (account default): weekly window (all models) at 95% — resets 11:00 (in 2h 38m). Seats on this account: wirescope, clodex, clay-lead, clodex-hand-2729-r2, clodex-reviewer-2729-r2.';
const QUOTA_80 = 'Claude plan (account default): weekly window (all models) at 80% — resets 11:00 (in 9h 47m). Seats on this account: wirescope, clodex, clay-lead.';
const QUOTA_OUT = 'Claude plan (account ops): 5-hour window EXHAUSTED — resets 19:00 (in 1h 2m). Seats on this account will fail until then: clodex.';
const DIR_UNTRUSTED = 'seat clodex-hand-9: messages dir not trusted — owned by another user';

test('a note the host raised under the lead\'s name is not in may need you, while the lead\'s own unread note beside it is; both stay counted as not checked', async (t) => {
  const { ports } = rig(t, [
    { id: 'q95new', from: 'clodex', kind: 'quota', createdAt: NOW - HOUR / 2, readAt: null, body: 'Claude plan (account default): the weekly window is at 95% and resets at 11:00.' },
    { id: 'mdnew', from: 'clodex', kind: 'messages-dir', createdAt: NOW - HOUR / 3, readAt: null, body: DIR_UNTRUSTED },
    { id: 'askme', from: 'clodex', createdAt: NOW - HOUR / 4, readAt: null, body: 'Should the next release wait for the debian run? Say which.' },
  ]);
  const page = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20 });
  assert.deepStrictEqual(page.mayNeed.map((n) => n.id), ['askme', 'nleft1', 'nshare1']);
  assert.deepStrictEqual(page.tally, { open: 1, unknown: 6, settled: 5 });
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const r = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { team: 'clodex', unread: true, waiting: true } });
  assert.ok(r.reply.split('\n').includes('not checked, the host cannot tell whether they are settled: 3: mdnew, q95new, tdlive'), r.reply);
});

test('a host note stored before notes carried their kind is told apart by the host\'s own fixed text only', async (t) => {
  const { ports } = rig(t, [
    { id: '2v3c9z', from: 'clodex', createdAt: NOW - HOUR / 2, readAt: null, body: QUOTA_95 },
    { id: 'ezid4d', from: 'clodex', createdAt: NOW - HOUR / 3, readAt: null, body: QUOTA_80 },
    { id: 'qout', from: 'clodex', createdAt: NOW - HOUR / 5, readAt: null, body: QUOTA_OUT },
    { id: 'mdold', from: 'clodex', createdAt: NOW - HOUR / 6, readAt: null, body: DIR_UNTRUSTED },
    { id: 'plan1', from: 'clodex', createdAt: NOW - HOUR / 4, readAt: null, body: 'Claude plan for next week: should I move the reviewers to the second account? Say which.' },
  ]);
  const page = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20 });
  assert.deepStrictEqual(page.mayNeed.map((n) => n.id), ['plan1', 'nleft1', 'nshare1']);
  assert.deepStrictEqual(page.tally, { open: 1, unknown: 8, settled: 5 });
});

function peerTools(answer) {
  const { createRemotePorts } = require('../operator-assistant-ports');
  const asked = [];
  const client = { forNode: () => ({ get: async (route, query) => { asked.push([route.join('/'), query]); return answer(route.join('/'), query); } }) };
  const remote = createRemotePorts({ client, baseUrlOf: () => 'http://m:7900', now: () => NOW });
  const job = { kind: 'operator', state: 'running', generation: 1, calls: [], mandate: { node: '', team: '', teams: [], scope: 'm', verbs: ['inbox'], peers: [{ peer: 'murmur', team: 'alpha', node: 'N1', key: 'k' }] } };
  const tools = createTools({ ports: { local: { seatTeam: () => null }, peer: { connected: () => true, inbox: remote.inbox } }, jobOf: () => job, now: () => NOW, log: null });
  return { tools, asked };
}

test('a peer team\'s waiting read takes the peer\'s counts over its whole unread set when the peer answers the grouped read', async () => {
  const grouped = {
    total: 41, atLeast: false,
    notes: [{ id: 'po1', from: 'lead-a', time: '2026-12-19T05:02:47.000Z', text: 'Say which.', read: false, ageMs: 2 * HOUR, closed: false, subjects: ['t5 open'] }],
    tally: { open: 1, unknown: 31, settled: 9 },
    mayNeed: [{ id: 'pm1', from: 'lead-a', ageMs: HOUR, text: 'Should alpha ship today?' }],
  };
  const { tools, asked } = peerTools((route) => (route === 'inbox' ? { ok: true, value: { notes: [], unread: 41, waiting: grouped } } : { ok: false, code: 'not found' }));
  const r = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { peer: 'murmur', team: 'alpha', unread: true, waiting: true } });
  assert.strictEqual(r.status, 'ok', r.reply);
  assert.deepStrictEqual(asked, [['inbox', { limit: 200, waiting: 1, listed: 20, team: 'alpha' }]]);
  const lines = r.reply.split('\n');
  for (const want of [
    'inbox: 41 notes checked of 41 in all',
    'may need you, a guess over the unread notes not raised as questions: 1',
    QUESTIONS_UNKNOWN,
    'not checked, the host cannot tell whether they are settled: 30',
    'settled, left out: 9',
    'open, waiting on the operator: 1',
    'pm1 lead-a, 1 h 0 min old: Should alpha ship today?',
  ]) assert.ok(lines.includes(want), `${want}\n${r.reply}`);
  assert.ok(r.reply.includes('the counts cover every note checked.'), r.reply);
});

test('a peer on an older Clodex that answers only its page keeps the page counts, and the reply says they cover the page only', async () => {
  const notes = [
    { id: 'o1', from: 'lead-a', createdAt: NOW - HOUR, readAt: null, body: 'Say which.' },
    { id: 'o2', from: 'h1', createdAt: NOW - 2 * HOUR, readAt: null, body: 'done t5' },
    { id: 'o3', from: 'lead-a', createdAt: NOW - 3 * HOUR, readAt: NOW, body: 'read one' },
  ];
  const team = { name: 'alpha', lead: 'lead-a', roster: [{ seat: 'h1', role: 'hand' }] };
  const { tools } = peerTools((route) => (route === 'inbox' ? { ok: true, value: { notes, unread: 2 } } : route === 'teams/alpha' ? { ok: true, value: { team } } : { ok: false, code: 'not found' }));
  const r = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { peer: 'murmur', team: 'alpha', unread: true, waiting: true } });
  assert.strictEqual(r.status, 'ok', r.reply);
  const lines = r.reply.split('\n');
  assert.ok(lines.includes('inbox: 2 notes checked of 2 in all'), r.reply);
  assert.ok(r.reply.includes('Grouped for what is waiting on the operator; that machine runs an older Clodex that does not group its inbox, so the counts cover only the page of notes it served, not its whole inbox; say so when you give them.'), r.reply);
  assert.ok(!r.reply.includes('the counts cover every note checked'), r.reply);
});

const QUESTIONS_UNKNOWN = 'questions: that machine runs an older Clodex that does not report the questions agents raised; say so, and do not conclude from this read that no question is waiting.';
const BY_LEAD = { kind: 'seat', seat: 'clodex', team: 'clodex', onBehalf: true };
const BY_RAISER = { kind: 'seat', seat: 'contrarian', team: 'clodex' };
const q = (id, from, ageMs, over = {}) => ({ id, from, createdAt: NOW - ageMs, readAt: null, body: `Question ${id}: say which.`, ask: true, raisedBy: { seat: from, team: 'clodex', teamRoot: '/r/c', born: 1 }, ...over });
const ASKS = [
  q('qa', 'clodex', HOUR),
  q('qb', 'contrarian', 2 * DAY, { readAt: NOW - DAY }),
  q('qc', 'contrarian', 10 * DAY, { readAt: NOW - DAY }),
  q('qd', 'contrarian', 31 * DAY),
  q('qe', 'contrarian', 35 * DAY),
  q('qf', 'contrarian', 45 * DAY),
  q('qg', 'contrarian', 60 * DAY, { readAt: NOW - 50 * DAY }),
  q('qx', 'outsider', DAY, { raisedBy: { seat: 'outsider', team: 'shop', teamRoot: '/r/s', born: 1 } }),
  q('cw1', 'contrarian', 20 * DAY, { closedAt: NOW - 2 * DAY, closedState: 'superseded', closedBy: BY_LEAD, closedReason: 't9900 covers it' }),
  q('cw3', 'contrarian', 3 * DAY, { closedAt: NOW - HOUR, closedState: 'withdrawn', closedBy: BY_RAISER, closedReason: 'found it in the docs' }),
  q('cw2', 'contrarian', 20 * DAY, { closedAt: NOW - 8 * DAY, closedState: 'withdrawn', closedBy: BY_LEAD, closedReason: 'old' }),
  q('ca1', 'contrarian', 2 * DAY, { readAt: NOW - DAY, closedAt: NOW - DAY, closedState: 'answered', closedBy: { kind: 'operator' }, closedReason: '' }),
];
const qrow = (id, from, ageMs, read) => ({ id, from, team: 'clodex', ageMs, read, text: `Question ${id}: say which.` });

test('the waiting read names every open question whatever its age or read state: the newest five, the oldest beside them and a count of the rest, over the whole store', async (t) => {
  const { ports } = rig(t, ASKS);
  const page = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20 });
  assert.deepStrictEqual(page.questions, {
    total: 7, elsewhere: 1, from: 0,
    rows: [qrow('qa', 'clodex', HOUR, false), qrow('qb', 'contrarian', 2 * DAY, true), qrow('qc', 'contrarian', 10 * DAY, true), qrow('qd', 'contrarian', 31 * DAY, false), qrow('qe', 'contrarian', 35 * DAY, false)],
    oldest: qrow('qg', 'contrarian', 60 * DAY, true), older: 1,
  });
  const next = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20, questionsFrom: 5 });
  assert.deepStrictEqual([next.questions.rows.map((r) => r.id), next.questions.oldest, next.questions.older, next.questions.total], [['qf', 'qg'], null, 0, 7]);
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const r = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { team: 'clodex', unread: true, waiting: true, limit: 2 } });
  const lines = r.reply.split('\n');
  const at = lines.indexOf('questions waiting on the operator: 7 open; newest 5 listed; 1 more open on other teams, not listed');
  assert.ok(at > 0, r.reply);
  assert.deepStrictEqual(lines.slice(at + 1, at + 8), [
    'qa clodex (team clodex), 1 h 0 min old, unread: Question qa: say which.',
    'qb contrarian (team clodex), 2 days old, read: Question qb: say which.',
    'qc contrarian (team clodex), 10 days old, read: Question qc: say which.',
    'qd contrarian (team clodex), 31 days old, unread: Question qd: say which.',
    'qe contrarian (team clodex), 35 days old, unread: Question qe: say which.',
    'oldest open question: qg contrarian (team clodex), 60 days old, read: Question qg: say which.',
    '1 older unanswered question not listed; read again with questions_from 5 to page through them',
  ], r.reply);
  const paged = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { team: 'clodex', unread: true, waiting: true, questions_from: 5 } });
  assert.ok(paged.reply.split('\n').includes('questions waiting on the operator: 7 open; numbers 6-7 listed, newest first; 1 more open on other teams, not listed'), paged.reply);
});

test('the waiting read never says nothing is waiting while a question is open, even when every note is read and old', async (t) => {
  const ports = createLocalPorts({
    ticketsStore: { read: () => [], withArchive: (r, rows) => rows },
    loadManifest: (n) => (n === 'clodex' ? { name: 'clodex', root: '/r/c', lead: 'clodex' } : null), teamOfSeat: () => null, sessions: () => [],
    notifications: { list: () => [q('old1', 'someone', 90 * DAY, { readAt: NOW - 80 * DAY })] },
    fs, path, now: () => NOW,
  });
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const r = await tools.handle({ generation: 1 }, { tool: 'inbox', args: { team: 'clodex', unread: true, waiting: true } });
  const lines = r.reply.split('\n');
  assert.ok(lines.includes('inbox: 0 notes checked of 0 in all'), r.reply);
  assert.ok(lines.includes('questions waiting on the operator: 1 open; newest 1 listed'), r.reply);
  assert.ok(lines.includes('old1 someone (team clodex), 90 days old, read: Question old1: say which.'), r.reply);
});

test('may need you is a guess over notes not raised as questions: an unread question from the lead is not in it and not counted in the tally', async (t) => {
  const { ports } = rig(t, ASKS);
  const page = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20 });
  assert.deepStrictEqual(page.mayNeed.map((n) => n.id), ['nleft1', 'nshare1']);
  assert.deepStrictEqual([page.tally, page.guess, page.total], [{ open: 1, unknown: 3, settled: 5 }, { of: 3, k: 2 }, 9]);
});

test('the questions a seat closed in the last 7 days come back with state, actor, on-behalf flag and the reason as the agent\'s claim', async (t) => {
  const { ports } = rig(t, ASKS);
  const page = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20 });
  assert.deepStrictEqual(page.closedForYou, {
    total: 2,
    rows: [
      { id: 'cw3', from: 'contrarian', state: 'withdrawn', by: 'contrarian', onBehalf: false, agoMs: HOUR, reason: 'found it in the docs' },
      { id: 'cw1', from: 'contrarian', state: 'superseded', by: 'clodex', onBehalf: true, agoMs: 2 * DAY, reason: 't9900 covers it' },
    ],
  });
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const lines = (await tools.handle({ generation: 1 }, { tool: 'inbox', args: { team: 'clodex', unread: true, waiting: true } })).reply.split('\n');
  const at = lines.indexOf('closed by a seat in the last 7 days, not by the operator: 2');
  assert.deepStrictEqual(lines.slice(at, at + 3), [
    'closed by a seat in the last 7 days, not by the operator: 2',
    'cw3 contrarian: withdrawn by contrarian, the seat that raised it, 1 h 0 min ago; the agent\'s claim: "found it in the docs"',
    'cw1 contrarian: superseded by clodex, on the operator\'s behalf as the team\'s lead, 2 days ago; the agent\'s claim: "t9900 covers it"',
  ]);
});

test('a note stored as the app\'s own is never guessed as waiting, whatever its body and sender say', async (t) => {
  const more = [
    { id: 'hostx', from: 'clodex', author: 'host', createdAt: NOW - HOUR / 10, readAt: null, body: 'Say which.' },
    { id: 'memx', from: 'clodex', author: 'host', kind: 'memory', createdAt: NOW - HOUR / 11, readAt: null, body: 'Say which.' },
    { id: 'agentx', from: 'clodex', author: 'agent', createdAt: NOW - HOUR / 9, readAt: null, body: 'Say which.' },
  ];
  const { ports } = rig(t, more);
  const page = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 20 });
  assert.deepStrictEqual(page.mayNeed.map((n) => n.id).filter((id) => id === 'hostx' || id === 'memx' || id === 'agentx'), ['agentx']);
});

test('the app\'s permission and messages dir notes join the team read of the seat they name, not another team\'s', async (t) => {
  const { ports } = rig(t, [
    { id: 'apperm', from: 'Clodex (app)', author: 'host', kind: 'permission', createdAt: NOW - HOUR / 8, readAt: null, body: PERMIT('clodex-diag-9790', 't9790') },
    { id: 'appterm', from: 'Clodex (app)', author: 'host', kind: 'permission', createdAt: NOW - HOUR / 8 - 1, readAt: null, body: "Seat clodex-diag-9790 (ticket t9790) is waiting on a permission dialog: Claude needs your permission. Answer it in that seat's terminal; it holds the ticket until you do." },
    { id: 'appdir', from: 'Clodex (app)', author: 'host', kind: 'messages-dir', createdAt: NOW - HOUR / 9, readAt: null, body: 'seat contrarian: messages dir not trusted — owned by another user' },
    { id: 'boxed', from: 'clodex', author: 'peer', createdAt: NOW - HOUR / 10, readAt: null, body: 'Claude plan (account default): the weekly window at 95% — resets 11:00.' },
  ]);
  const mine = await ports.inbox({ team: 'clodex', unread: true, waiting: true, limit: 30 });
  const byId = new Map(mine.notes.map((n) => [n.id, n]));
  assert.deepStrictEqual([byId.get('apperm').closed, byId.get('apperm').subjects], [false, ['t9790 open', 'seat clodex-diag-9790 live']]);
  assert.deepStrictEqual([byId.get('appterm').closed, byId.get('appterm').subjects], [false, ['t9790 open', 'seat clodex-diag-9790 live']]);
  assert.ok(byId.has('appdir'));
  assert.ok(!mine.mayNeed.some((n) => n.id === 'boxed'));
  const other = await ports.inbox({ team: 'elsewhere', unread: true, waiting: true, limit: 30 });
  assert.deepStrictEqual(other.notes.map((n) => n.id).filter((id) => id === 'apperm' || id === 'appterm' || id === 'appdir'), []);
});

test('the memory watch\'s note is read as a host note, neither a question nor a guess', async (t) => {
  const body = 'Memory warning on studio, 2026-12-19 06:55 UTC: one process keeps growing.\nPhysical memory: 48.0 GB. Swap in use: 0 MB. Pressure level: normal.\nProcesses by resident size:\n- fseventsd: 2.9 GB, grew 2.4 GB in the last 1.9 h';
  const { ports } = rig(t, [{ id: 'memapp', from: 'Clodex (app)', author: 'host', kind: 'memory', createdAt: NOW - HOUR / 8, readAt: null, body }]);
  const page = await ports.inbox({ unread: true, waiting: true, limit: 50 });
  assert.deepStrictEqual(page.notes.filter((n) => n.id === 'memapp').map((n) => n.from), ['Clodex (app)'], 'ENTER: the read serves the note');
  assert.ok(!page.mayNeed.some((n) => n.id === 'memapp'));
  assert.deepStrictEqual([page.questions.total, page.questions.rows], [0, []]);
});
