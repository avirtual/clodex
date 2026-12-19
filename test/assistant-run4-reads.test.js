'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { mkTmpRoot } = require('./lib/tmp-roots');
const path = require('node:path');
const { createLocalPorts, createRemotePorts } = require('../operator-assistant-ports');
const { createTools, SPEAKERS_LINE, INBOX_RULE, TEXT_CAP, NARROW_LINE } = require('../operator-assistant-tools');
const records = require('../scripts/clodex-records');
const { jsonlToMessages } = require('../transcript');

const NOW = Date.parse('2026-12-18T22:50:00Z');
const DAY = 24 * 60 * 60 * 1000;

const LEAD_TRANSCRIPT = [
  { role: 'user', text: 'what is left for tonight?', seq: 10, ts: '2026-12-18T22:40:00.000Z', interim: false },
  { role: 'assistant', text: 'Checking the board first.', seq: 20, ts: '2026-12-18T22:41:00.000Z', interim: true },
  { role: 'assistant', text: 'Two things are left.\n[agent:dm clay-lead] I will defer the clodent upgrade and rerun on fable tomorrow.\n[agent:end]\nThen I wait for t2839.', seq: 30, ts: '2026-12-18T22:42:00.000Z', interim: false },
  { role: 'user', text: '[agent:from clay-lead] Agreed: no silent renames in clodent.', seq: 40, ts: '2026-12-18T22:44:00.000Z', interim: false },
  { role: 'assistant', text: 'Noted.\n[agent:task done t2845] report body', seq: 50, ts: '2026-12-18T22:45:00.000Z', interim: false },
  { role: 'user', text: 'This session is being continued from a previous conversation. The operator asked to cancel t2840.', seq: 60, ts: '2026-12-18T22:46:00.000Z', interim: false, compact: true },
  { role: 'user', text: '[agent:task] t2846 added and assigned to clodex-hand-2846\n<pasted_content id="p1">\n[agent:exec] clodex-run-tests: run #3 own: 10/10 green\n</pasted_content>\n[agent:from user] ship it', seq: 70, ts: '2026-12-18T22:47:00.000Z', interim: false },
];

const WANT_ROWS = [
  '#10 [the operator wrote to this seat] what is left for tonight?',
  '#30 [this seat wrote] Two things are left.',
  '#30 [this seat sent to clay-lead] I will defer the clodent upgrade and rerun on fable tomorrow.',
  '#30 [this seat wrote] Then I wait for t2839.',
  '#40 [this seat received from clay-lead] Agreed: no silent renames in clodent.',
  '#50 [this seat wrote] Noted.',
  '#50 [this seat sent its report closing ticket t2845] report body',
  '#60 [the host\'s summary of this seat\'s earlier conversation] This session is being continued from a previous conversation. The operator asked to cancel t2840.',
  '#70 [the host told this seat ([agent:task])] t2846 added and assigned to clodex-hand-2846',
  '#70 [the host told this seat ([agent:exec])] clodex-run-tests: run #3 own: 10/10 green',
  '#70 [the operator wrote to this seat] ship it',
];

test('seat output labels every row with who wrote it from the transcript: the operator, the seat, a message it sent, one it received, its report', async () => {
  const ports = createLocalPorts({
    ticketsStore: { read: () => [], withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'lead' }),
    teamOfSeat: () => 'clodex',
    sessions: () => [{ name: 'lead', team: 'clodex', activityTs: NOW }],
    transcriptPath: (s) => `/t/${s}`,
    tailMessages: () => ({ ok: true, messages: LEAD_TRANSCRIPT }),
    fs: {}, path, now: () => NOW,
  });
  assert.deepStrictEqual(await ports.seatOutput({ seat: 'lead', limit: 20, times: true, speakers: true }), { rows: WANT_ROWS, lastAt: Date.parse('2026-12-18T22:47:00.000Z') });
  assert.deepStrictEqual(await ports.seatOutput({ seat: 'lead', limit: 20 }), ['#30 Two things are left.\n[agent:dm clay-lead] I will defer the clodent upgrade and rerun on fable tomorrow.\n[agent:end]\nThen I wait for t2839.', '#50 Noted.\n[agent:task done t2845] report body']);
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['seat_output', 'board'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const lines = (await tools.handle({ generation: 1 }, { tool: 'seat_output', args: { seat: 'lead' } })).reply.split('\n');
  assert.deepStrictEqual(lines.slice(1, 3), ['output of lead: 11 rows', SPEAKERS_LINE]);
  assert.deepStrictEqual(lines.slice(-11), WANT_ROWS);
});

test('a transcript keeps a compaction summary as its own marked message and the operator\'s words apart from a message just received', () => {
  const u = (text, extra = {}) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: '2026-12-18T22:40:00.000Z', ...extra });
  const a = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' }, requestId: 'r1', timestamp: '2026-12-18T22:41:00.000Z' });
  const file = path.join(mkTmpRoot('assistant-run4-jsonl-'), 'lead.jsonl');
  fs.writeFileSync(file, `${[u('[agent:from clay-lead] Agreed.'), u('[agent:from user] cancel it'), a('Done.'), u('This session is being continued from a previous conversation.', { isCompactSummary: true }), u('next')].map((l) => JSON.stringify(l)).join('\n')}\n`);
  const messages = jsonlToMessages(file);
  assert.deepStrictEqual(messages.map((m) => [m.seq, m.role, m.text, m.compact === true]), [
    [0, 'user', '[agent:from clay-lead] Agreed.', false],
    [1, 'user', 'cancel it', false],
    [2, 'assistant', 'Done.', false],
    [3, 'user', 'This session is being continued from a previous conversation.', true],
    [4, 'user', 'next', false],
  ]);
});

test('the operator\'s words right after a host notice stay their own message and row', async () => {
  const u = (text) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: '2026-12-18T22:40:00.000Z' });
  const file = path.join(mkTmpRoot('assistant-run4-host-op-'), 'lead.jsonl');
  fs.writeFileSync(file, `${[u('[agent:task] t1 added'), u('[agent:from user] ship it')].map((l) => JSON.stringify(l)).join('\n')}\n`);
  const messages = jsonlToMessages(file);
  assert.deepStrictEqual(messages.map((m) => [m.seq, m.role, m.text]), [
    [0, 'user', '[agent:task] t1 added'],
    [1, 'user', 'ship it'],
  ]);
  const ports = createLocalPorts({
    ticketsStore: { read: () => [], withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'lead' }),
    teamOfSeat: () => 'clodex',
    sessions: () => [{ name: 'lead', team: 'clodex', activityTs: NOW }],
    transcriptPath: (s) => `/t/${s}`,
    tailMessages: () => ({ ok: true, messages }),
    fs: {}, path, now: () => NOW,
  });
  const out = await ports.seatOutput({ seat: 'lead', limit: 20, times: true, speakers: true });
  assert.deepStrictEqual(out.rows, [
    '#0 [the host told this seat ([agent:task])] t1 added',
    '#1 [the operator wrote to this seat] ship it',
  ]);
});

test('seat output of a seat on another machine labels its rows the same way', async () => {
  const client = { forNode: () => ({ get: async () => ({ ok: true, value: { ok: true, messages: LEAD_TRANSCRIPT } }) }) };
  const remote = createRemotePorts({ client, baseUrlOf: () => 'http://m:7900', now: () => NOW });
  const out = await remote.seatOutput({ node: 'n', team: 'clodex', seat: 'lead', limit: 20, times: true, speakers: true });
  assert.deepStrictEqual(out.rows, WANT_ROWS);
});

test('an inbox note says read or unread, its age, and whether the ticket or seat it names is closed; the head names the unread notes not known closed', async () => {
  const board = [
    { id: 't2819', team: 'clodex', state: 'done', events: [{ at: NOW - 3 * DAY, kind: 'merged', sha: 'abc1234' }] },
    { id: 't2770', team: 'clodex', state: 'cancelled', events: [] },
    { id: 't2839', team: 'clodex', state: 'open', events: [] },
  ];
  const notes = [
    { id: 'n1', from: 'lead', createdAt: NOW - 2 * DAY, readAt: null, body: 'Approve the phone answers for t2819?' },
    { id: 'n2', from: 'contrarian', createdAt: NOW - 2 * DAY - 60000, readAt: null, body: 'Hooks need review: trust all and continue?' },
    { id: 'n3', from: 'lead', createdAt: NOW - 3 * DAY, readAt: null, body: 'Delete the idle seat clodex-clodent-api when you can; t2770 is dropped.' },
    { id: 'n4', from: 'lead', createdAt: NOW - 4 * DAY, readAt: NOW - DAY, body: 'Debian leftovers: say if you want the rest removed (t2839).' },
    { id: 'n5', from: 'lead', createdAt: NOW - 5 * DAY, readAt: null, body: 'Which push service for a locked phone?' },
  ];
  const ports = createLocalPorts({
    ticketsStore: { read: () => board, withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'lead' }),
    teamOfSeat: () => 'clodex',
    sessions: () => [{ name: 'lead', team: 'clodex' }],
    notifications: { list: () => notes },
    archivedSeats: () => [['contrarian', NOW - DAY], ['clodex-clodent-api', NOW - 2 * DAY]],
    fs: {}, path, now: () => NOW,
  });
  const page = await ports.inbox({ limit: 20 });
  assert.deepStrictEqual(page.notes.map((n) => [n.id, n.read, n.ageMs, n.closed, n.subjects]), [
    ['n1', false, 2 * DAY, true, ['t2819 merged']],
    ['n2', false, 2 * DAY + 60000, true, ['seat contrarian archived']],
    ['n3', false, 3 * DAY, true, ['t2770 cancelled', 'seat clodex-clodent-api archived']],
    ['n4', true, 4 * DAY, false, ['t2839 open']],
    ['n5', false, 5 * DAY, null, []],
  ]);
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const lines = (await tools.handle({ generation: 1 }, { tool: 'inbox', args: {} })).reply.split('\n');
  assert.deepStrictEqual(lines.slice(2, 5), [INBOX_RULE, 'unread and not known to be closed, of those shown: n5', 'n1 lead 2026-12-16T22:50:00.000Z (unread, 2 days old, subject closed: t2819 merged): Approve the phone answers for t2819?']);
  assert.ok(lines.includes('n4 lead 2026-12-14T22:50:00.000Z (read, 4 days old, subject open: t2839 open): Debian leftovers: say if you want the rest removed (t2839).'), lines.join('\n'));
  assert.ok(lines.includes('n5 lead 2026-12-13T22:50:00.000Z (unread, 5 days old, subject not known to the host): Which push service for a locked phone?'), lines.join('\n'));
});

test('an unread note whose subject is open arrives whole up to 1500 bytes, a read or closed one is cut at 400 with … and its id, here and on another machine', async () => {
  const board = [{ id: 't2819', team: 'clodex', state: 'done', events: [{ at: NOW - 3 * DAY, kind: 'merged', sha: 'abc1234' }] }];
  const LONG_NOTE = `Waiting on you: ${'y'.repeat(1184)}`;
  const notes = [
    { id: 'n1', from: 'lead', createdAt: NOW - DAY, readAt: null, body: LONG_NOTE },
    { id: 'n2', from: 'lead', createdAt: NOW - DAY - 60000, readAt: null, body: `About t2819: ${'z'.repeat(1187)}` },
    { id: 'n3', from: 'lead', createdAt: NOW - DAY - 120000, readAt: NOW, body: LONG_NOTE },
    { id: 'n4', from: 'lead', createdAt: NOW - DAY - 180000, readAt: null, body: `Long: ${'q'.repeat(1994)}` },
  ];
  const ports = createLocalPorts({
    ticketsStore: { read: () => board, withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'lead' }),
    teamOfSeat: () => 'clodex', sessions: () => [{ name: 'lead', team: 'clodex' }],
    notifications: { list: () => notes }, archivedSeats: () => [], fs: {}, path, now: () => NOW,
  });
  const text = Object.fromEntries((await ports.inbox({ limit: 20 })).notes.map((n) => [n.id, n.text]));
  assert.strictEqual(Buffer.byteLength(LONG_NOTE), 1200);
  assert.deepStrictEqual(text, {
    n1: LONG_NOTE,
    n2: `About t2819: ${'z'.repeat(387)}… [note n2 cut at 400 of its 1200 bytes]`,
    n3: `Waiting on you: ${'y'.repeat(384)}… [note n3 cut at 400 of its 1200 bytes]`,
    n4: `Long: ${'q'.repeat(1494)}… [note n4 cut at 1500 of its 2000 bytes]`,
  });
  const client = { forNode: () => ({ get: async () => ({ ok: true, value: { ok: true, notes } }) }) };
  const far = await createRemotePorts({ client, baseUrlOf: () => 'http://m:7900', now: () => NOW }).inbox({ node: 'n', limit: 20 });
  assert.deepStrictEqual(far.notes.map((n) => [n.id, Buffer.byteLength(n.text)]), [['n1', 1200], ['n2', 1200], ['n3', 400 + Buffer.byteLength('… [note n3 cut at 400 of its 1200 bytes]')], ['n4', 1500 + Buffer.byteLength('… [note n4 cut at 1500 of its 2000 bytes]')]]);
});

test('an inbox page of long notes stays inside its cap by leaving out closed notes first, then read ones, and names them', async () => {
  const board = [{ id: 't2819', team: 'clodex', state: 'done', events: [{ at: NOW - 3 * DAY, kind: 'merged', sha: 'abc1234' }] }];
  const notes = [
    ...Array.from({ length: 6 }, (_, i) => ({ id: `open${i}`, from: 'lead', createdAt: NOW - i * 60000, readAt: null, body: `open ${'o'.repeat(1400)}` })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `read${i}`, from: 'lead', createdAt: NOW - DAY - i * 60000, readAt: NOW, body: `read ${'r'.repeat(1400)}` })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `shut${i}`, from: 'lead', createdAt: NOW - 2 * DAY - i * 60000, readAt: null, body: `t2819 ${'s'.repeat(1400)}` })),
  ];
  const ports = createLocalPorts({
    ticketsStore: { read: () => board, withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'lead' }),
    teamOfSeat: () => 'clodex', sessions: () => [{ name: 'lead', team: 'clodex' }],
    notifications: { list: () => notes }, archivedSeats: () => [], fs: {}, path, now: () => NOW,
  });
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const reply = (await tools.handle({ generation: 1 }, { tool: 'inbox', args: {} })).reply;
  const lines = reply.split('\n');
  assert.ok(Buffer.byteLength(reply) <= TEXT_CAP && !reply.includes(NARROW_LINE), `${Buffer.byteLength(reply)}`);
  assert.deepStrictEqual(lines.slice(1, 3), ['inbox: 9 notes shown of 14 in all', '[5 notes left out to keep this reply within 11776 bytes, closed ones first, then read ones; closed or read: read3, shut0, shut1, shut2, shut3]']);
  assert.ok(lines.includes('unread and not known to be closed, of those shown: open0, open1, open2, open3, open4, open5'), reply.slice(0, 600));
  assert.ok(lines.includes(`open5 lead 2026-12-18T22:45:00.000Z (unread, 5 min old, subject not known to the host): open ${'o'.repeat(1400)}`), reply.slice(0, 600));
  notes.splice(0, notes.length, ...Array.from({ length: 9 }, (_, i) => ({ id: `open${i}`, from: 'lead', createdAt: NOW - i * 60000, readAt: null, body: `open ${'o'.repeat(1400)}` })));
  const full = (await tools.handle({ generation: 1 }, { tool: 'inbox', args: {} })).reply.split('\n');
  assert.deepStrictEqual(full.slice(1, 3), ['inbox: 7 notes shown of 9 in all', '[2 notes left out to keep this reply within 11776 bytes, closed ones first, then read ones; unread and not known to be closed, left out for room: open7, open8]']);
});

function writeRecord(root, id, lines) {
  const dir = path.join(root, 'sup', 'records');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.md`), `${lines.join('\n')}\n`);
}

test('the records tool sorts a record superseded in full last, marks it superseded by its successor on that date, and moves a superseded clause to the end under that mark', async () => {
  const root = mkTmpRoot('assistant-run4-sup-');
  const head = (id, at) => [`id: ${id}`, 'scope: sup', 'node: murmur', 'writer: lead', `recorded_at: ${at}`, 'kind: decision', 'topics: phone', 'taken_by: self'];
  writeRecord(root, 'sup-20261215-old1', [...head('sup-20261215-old1', '2026-12-15T10:00:00Z'), '', 'c1 statement: Phone answers wait on the operator.']);
  writeRecord(root, 'sup-20261216-part', [...head('sup-20261216-part', '2026-12-16T10:00:00Z'), '', 'c1 statement: Phone answers go through hand_over.', 'c2 statement: Phone answers are refused on a locked phone.']);
  writeRecord(root, 'sup-20261217-new1', [...head('sup-20261217-new1', '2026-12-17T10:00:00Z'), 'supersedes: sup-20261215-old1 all replaces', 'supersedes: sup-20261216-part c2 narrows', '', 'c1 statement: Phone answers are allowed on a locked phone.']);
  const ports = createLocalPorts({ fs, path, recordsLib: records, recordsRoot: root });
  const listed = (await ports.records({ scope: 'sup', text: 'phone answers' })).split('\n');
  assert.deepStrictEqual(listed.slice(1), [
    'sup-20261217-new1 2026-12-17 decision [phone] open',
    'sup-20261216-part 2026-12-16 decision [phone] open; clause c2 superseded by sup-20261217-new1 on 2026-12-17',
    'sup-20261215-old1 2026-12-15 decision [phone] superseded by sup-20261217-new1 on 2026-12-17',
  ]);
  const shown = await ports.records({ scope: 'sup', ids: ['sup-20261215-old1', 'sup-20261216-part', 'sup-20261217-new1'] });
  assert.ok(shown.indexOf('record sup-20261217-new1') < shown.indexOf('sup-20261215-old1 is superseded') && shown.indexOf('record sup-20261216-part') < shown.indexOf('sup-20261215-old1 is superseded by sup-20261217-new1 on 2026-12-17; read sup-20261217-new1 for the current position.'), shown);
  assert.ok(shown.includes('sup-20261216-part is superseded by sup-20261217-new1 on 2026-12-17 in clause c2; read sup-20261217-new1 for the current position.'), shown);
  assert.ok(/c1 statement: Phone answers go through hand_over\.\n\s*superseded by sup-20261217-new1 on 2026-12-17, not current:\n\s*c2 statement: Phone answers are refused on a locked phone\.\n\s*clauses\n/.test(shown), shown);
});

test('the ticket read gives the merge sha, its time and the release on its first lines', async () => {
  const t = { id: 't2819', team: 'clodex', state: 'done', spec: 'Phone answers', events: [{ at: Date.parse('2026-12-17T10:00:00Z'), kind: 'merged', by: 'ticket-loop', sha: 'f894e1c608aa' }] };
  const ports = createLocalPorts({
    ticketsStore: { read: () => [t], withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'lead' }),
    sessions: () => [],
    execFile: (bin, args, opts, cb) => cb(null, 'v5.254.0\nv5.255.0\n', ''),
    fs: {}, path, now: () => NOW,
  });
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['ticket'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const lines = (await tools.handle({ generation: 1 }, { tool: 'ticket', args: { id: 't2819' } })).reply.split('\n');
  assert.deepStrictEqual(lines.slice(1, 4), ['ticket t2819 on team clodex', 'waiting on: nothing; no hold, escalation, park or permission question is recorded on this ticket', 'merge: sha f894e1c608aa at 2026-12-17T10:00:00Z; released in: v5.254.0']);
});
