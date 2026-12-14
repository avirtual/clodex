'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { createLocalPorts } = require('../operator-assistant-ports');
const { createTools } = require('../operator-assistant-tools');

const READ_VERBS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'host'];
const READ_AT = 'read at 1970-01-01 00:01Z\n';

function rig(over = {}) {
  const gitCalls = [];
  const storeCalls = [];
  const manifests = {
    a: { name: 'a', root: '/r/a', lead: 'lead-a', roles: { lead: { template: 'lead', dispatch: 'standing', prompt: 'p' }, hand: { template: 'hand', dispatch: 'worktree' } }, roster: [{ seat: 'h1', role: 'hand', gen: 3 }], env: { API_KEY: 'sk-fake-1' } },
    b: { name: 'b', root: '/r/b', lead: 'lead-b', roles: {}, roster: [] },
  };
  const boards = { '/r/a': [{ id: 't1', state: 'open', assignee: 'h1', spec: 'Fix the board\nmore' }], '/r/b': [] };
  const archived = { '/r/a': [{ id: 't0', state: 'done', spec: 'Old work' }], '/r/b': [] };
  const seatTeams = { h1: 'a', 'lead-a': 'a', x1: 'b' };
  const sessionRows = over.sessions || [
    { name: 'lead-a', role: 'lead', team: 'a', activity: 'working', activityTs: 99000, attention: null, ticket: null, cwd: '/r/a', env: { ANTHROPIC_API_KEY: 'sk-fake-lead' }, args: ['--key', 'sk-fake-arg'] },
    { name: 'h1', role: 'hand', team: 'a', activity: 'idle', activityTs: 100000 - 180000, attention: 'permission', ticket: 't1', cwd: '/r/a-t1' },
    { name: 'x1', role: 'hand', team: 'b', activity: 'idle', activityTs: 50000, attention: null, ticket: null, cwd: '/r/b' },
  ];
  const notes = [
    { id: 'n1', from: 'h1', body: 'first note', createdAt: Date.UTC(2026, 0, 1), readAt: 5 },
    { id: 'n2', from: 'lead-a', body: 'y'.repeat(500), createdAt: Date.UTC(2026, 0, 2), readAt: null },
    { id: 'n3', from: 'x1', body: 'other team', createdAt: Date.UTC(2026, 0, 3), readAt: null },
  ];
  const notifications = { list: () => notes.map((n) => ({ ...n })) };
  for (const m of ['add', 'markRead', 'markAllRead', 'remove', 'markReplied']) notifications[m] = (...a) => { storeCalls.push([m, a]); };
  const gitOut = { 'status --porcelain': ' M a.js\n?? b.js\n', 'diff --stat': ' a.js | 2 +-\n 1 file changed\n', 'diff --no-color -- a.js': '-old\n+new\n' };
  const files = { '/r/a-t1': 'dir', '/r/a-t1/a.js': 'const a = 1;\n', '/mem/a/records': 'dir' };
  const fakeFs = {
    realpathSync: (p) => { if (!files[p]) throw new Error('ENOENT'); return p; },
    statSync: (p) => ({ isFile: () => files[p] !== 'dir' }),
    readFileSync: (p) => files[p],
    existsSync: (p) => !!files[p],
  };
  const recs = [
    { record: { id: 'a-20260101-aaaa', recorded_at: '2026-01-01T10:00:00Z', kind: 'decision', topics: ['core'], clauses: [{ id: 'c1', type: 'statement', text: 'ship the board' }], names: [] }, file: 'a/records/a-20260101-aaaa.md', text: 'id: a-20260101-aaaa\nscope: a\n\nstatement: ship the board\n' },
    { record: { id: 'a-20260102-bbbb', recorded_at: '2026-01-02T10:00:00Z', kind: 'decision', topics: ['core'], clauses: [{ id: 'c1', type: 'statement', text: 'drop the inbox' }], names: [] }, file: 'a/records/a-20260102-bbbb.md', text: 'id: a-20260102-bbbb\nscope: a\n\nstatement: drop the inbox\n' },
  ];
  const ports = createLocalPorts({
    ticketsStore: { read: (root) => boards[root], withArchive: (root, rows) => rows.concat(archived[root]) },
    loadManifest: (name) => { if (!manifests[name]) throw new Error(`no team manifest ${name}`); return manifests[name]; },
    teamOfSeat: (s) => seatTeams[s] || null,
    sessions: () => sessionRows,
    transcriptPath: (s) => `/reg/${s}/transcript`,
    tailMessages: (file) => (file === '/reg/h1/transcript' ? { ok: true, messages: [
      { role: 'user', text: 'go', seq: 0 },
      { role: 'assistant', text: 'working on it', seq: 10, interim: false },
      { role: 'assistant', text: 'half', seq: 20, interim: true },
      { role: 'assistant', text: 'done: t1', seq: 30, interim: false },
    ] } : { ok: false, reason: 'missing' }),
    execFile: (cmd, args, opts, cb) => { gitCalls.push([cmd, args, opts]); const o = gitOut[args.join(' ')]; cb(o === undefined ? new Error('git') : null, o || ''); },
    fs: fakeFs,
    path,
    notifications,
    recordsLib: {
      loadScope: (root, scope) => { assert.strictEqual(root, '/mem'); assert.strictEqual(scope, 'a'); return { records: recs, rejected: [] }; },
      buildIndex: (rs) => ({ n: rs.length, rows: [] }),
      formatShow: (entry, loaded, index) => `show ${entry.record.id} of ${loaded.records.length} (${index.n})`,
    },
    recordsRoot: '/mem',
    now: () => 100000,
  });
  return { ports, gitCalls, storeCalls };
}

test('createLocalPorts returns the ten methods', () => {
  const { ports } = rig();
  assert.deepStrictEqual(Object.keys(ports).sort(), ['board', 'host', 'inbox', 'records', 'seatFiles', 'seatOutput', 'seatTeam', 'seats', 'team', 'ticket']);
});

test('each method returns a literal for the fixture', async () => {
  const { ports } = rig();
  assert.deepStrictEqual(await ports.board({ team: 'a' }), [
    { id: 't1', state: 'open', assignee: 'h1', spec: 'Fix the board\nmore' },
    { id: 't0', state: 'done', spec: 'Old work' },
  ]);
  assert.deepStrictEqual(await ports.ticket({ team: 'a', id: 't0' }), { id: 't0', state: 'done', spec: 'Old work' });
  assert.deepStrictEqual(await ports.team({ team: 'a' }), {
    name: 'a', root: '/r/a', lead: 'lead-a',
    roles: { lead: { template: 'lead', dispatch: 'standing' }, hand: { template: 'hand', dispatch: 'worktree' } },
    roster: [{ seat: 'h1', role: 'hand' }],
  });
  assert.deepStrictEqual(await ports.seats({ team: 'a' }), [
    { name: 'lead-a', role: 'lead', team: 'a', state: 'working', activity: 'last 1s', attention: null, ticket: null },
    { name: 'h1', role: 'hand', team: 'a', state: 'idle', activity: 'last 3m', attention: 'permission', ticket: 't1' },
  ]);
  assert.deepStrictEqual(await ports.seatOutput({ seat: 'h1', limit: 20 }), ['#10 working on it', '#30 done: t1']);
  assert.deepStrictEqual(await ports.seatOutput({ seat: 'h1', limit: 20, after: '10' }), ['#30 done: t1']);
  assert.strictEqual(await ports.seatFiles({ seat: 'h1', kind: 'files' }), 'changed files of h1:\n M a.js\n?? b.js\ndiff --stat:\n a.js | 2 +-\n 1 file changed');
  assert.strictEqual(await ports.seatFiles({ seat: 'h1', kind: 'fileDiff', path: 'a.js' }), 'diff of a.js:\n-old\n+new');
  assert.strictEqual(await ports.seatFiles({ seat: 'h1', kind: 'filePeek', path: 'a.js' }), 'a.js:\nconst a = 1;\n');
  assert.deepStrictEqual(await ports.inbox({ team: 'a', unread: false, limit: 20 }), [
    { id: 'n2', from: 'lead-a', time: '2026-01-02T00:00:00.000Z', text: 'y'.repeat(400) },
    { id: 'n1', from: 'h1', time: '2026-01-01T00:00:00.000Z', text: 'first note' },
  ]);
  assert.deepStrictEqual(await ports.inbox({ unread: true, limit: 20 }), [
    { id: 'n3', from: 'x1', time: '2026-01-03T00:00:00.000Z', text: 'other team' },
    { id: 'n2', from: 'lead-a', time: '2026-01-02T00:00:00.000Z', text: 'y'.repeat(400) },
  ]);
  assert.strictEqual(await ports.records({ scope: 'a', text: 'inbox' }), 'records a: 1 match, best first; metadata only, read one whole with ids\na-20260102-bbbb 2026-01-02 decision [core] closed');
  assert.strictEqual(await ports.records({ scope: 'a', id: 'a-20260101-aaaa' }), 'show a-20260101-aaaa of 2 (2), dated 2026-01-01 10:00Z');
  assert.strictEqual(ports.seatTeam('h1'), 'a');
});

test('a seat, team, ticket, path or scope that does not exist is null, never a throw', async () => {
  const { ports } = rig();
  assert.deepStrictEqual([
    await ports.board({ team: 'zz' }), await ports.ticket({ team: 'a', id: 't9' }), await ports.team({ team: 'zz' }), await ports.seats({ team: 'zz' }),
    await ports.seatOutput({ seat: 'ghost' }), await ports.seatOutput({ seat: 'x1' }), await ports.seatFiles({ seat: 'ghost', kind: 'files' }),
    await ports.seatFiles({ seat: 'h1', kind: 'filePeek', path: '../a/secret' }), await ports.seatFiles({ seat: 'h1', kind: 'filePeek', path: '/etc/passwd' }),
    await ports.records({ scope: 'zz' }), await ports.records({ scope: '..' }), await ports.records({ scope: 'a', id: 'a-20990101-zzzz' }), ports.seatTeam('ghost'),
  ], [null, null, null, null, null, null, null, null, null, null, null, null, null]);
});

test('seatOutput is refused for a seat whose team is not the one asked for', async () => {
  const { ports } = rig();
  assert.strictEqual(await ports.seatOutput({ seat: 'h1', team: 'b' }), null);
  assert.deepStrictEqual(await ports.seatOutput({ seat: 'h1', team: 'a' }), ['#10 working on it', '#30 done: t1']);
});

test('seatFiles runs the literal git argument lists in the seat cwd with a 5 s timeout', async () => {
  const { ports, gitCalls } = rig();
  await ports.seatFiles({ seat: 'h1', kind: 'files' });
  await ports.seatFiles({ seat: 'h1', kind: 'fileDiff', path: 'a.js' });
  assert.deepStrictEqual(gitCalls, [
    ['git', ['status', '--porcelain'], { cwd: '/r/a-t1', timeout: 5000, maxBuffer: 1048576 }],
    ['git', ['diff', '--stat'], { cwd: '/r/a-t1', timeout: 5000, maxBuffer: 1048576 }],
    ['git', ['diff', '--no-color', '--', 'a.js'], { cwd: '/r/a-t1', timeout: 5000, maxBuffer: 1048576 }],
  ]);
});

test('inbox makes zero write calls on the store', async () => {
  const { ports, storeCalls } = rig();
  const rows = await ports.inbox({ unread: true, limit: 1 });
  assert.deepStrictEqual(rows.map((r) => r.id), ['n3']);
  assert.deepStrictEqual(storeCalls, []);
});

test('a session row carrying env and args yields seats and team results without them', async () => {
  const { ports } = rig();
  const text = JSON.stringify([await ports.seats({ team: 'a' }), await ports.team({ team: 'a' })]);
  assert.ok(text.includes('lead-a'));
  for (const secret of ['sk-fake-lead', 'sk-fake-arg', 'sk-fake-1', 'env', 'args']) assert.ok(!text.includes(secret), secret);
});

test('the ports run through the real createTools handle with a team-a mandate', async () => {
  const { ports } = rig();
  const proc = { generation: 1 };
  const job = { state: 'running', generation: 1, mandate: { node: '', team: 'a', verbs: READ_VERBS }, calls: [] };
  const tools = createTools({ ports: { local: ports }, jobOf: (p) => (p === proc ? job : null), now: () => 100000 });
  const call = (tool, args) => tools.handle(proc, { tool, args });
  assert.deepStrictEqual(await call('board', {}), { ok: true, status: 'ok', reply: READ_AT + 'board a: 1 open, 0 in verify, 1 closed\nt1 open @h1 Fix the board\nt0 done Old work' });
  assert.deepStrictEqual(await call('seats', {}), { ok: true, status: 'ok', reply: READ_AT + 'seats of a: 2\nlead-a lead working last 1s - -\nh1 hand idle last 3m permission t1' });
  assert.deepStrictEqual(await call('seat_output', { seat: 'h1' }), { ok: true, status: 'ok', reply: READ_AT + 'output of h1: 2 rows\n#10 working on it\n#30 done: t1' });
  assert.deepStrictEqual(await call('inbox', { limit: 1 }), { ok: true, status: 'ok', reply: READ_AT + `inbox: 1 note\nn2 lead-a 2026-01-02T00:00:00.000Z: ${'y'.repeat(400)}` });
  assert.deepStrictEqual(await call('seat_output', { seat: 'x1' }), { ok: false, status: 'not your team', error: 'seat_output refused (not your team): the call reaches outside the team this job is bound to. The data was NOT read.' });
  assert.deepStrictEqual(await call('ticket', { id: 't9' }), { ok: false, status: 'not found', error: 'ticket refused (not found): the source has nothing under the name or id asked for. The data was NOT read.' });
  for (const [tool, args] of [['ticket', { id: 't1' }], ['team', {}], ['seat_files', { seat: 'h1', kind: 'files' }], ['records', { scope: 'a' }]]) {
    assert.strictEqual((await call(tool, args)).status, 'ok', tool);
  }
});

test('an existing team with no tickets or seats reads as empty, not as not found', async () => {
  const { ports } = rig({ sessions: [] });
  const proc = { generation: 1 };
  const job = { state: 'running', generation: 1, mandate: { node: '', team: 'b', verbs: READ_VERBS }, calls: [] };
  const tools = createTools({ ports: { local: ports }, jobOf: (p) => (p === proc ? job : null), now: () => 100000 });
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'board', args: {} }), { ok: true, status: 'ok', reply: READ_AT + 'board b: 0 open, 0 in verify, 0 closed' });
  assert.deepStrictEqual(await tools.handle(proc, { tool: 'seats', args: {} }), { ok: true, status: 'ok', reply: READ_AT + 'seats of b: 0' });
});
