'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createMembers, keyOf, validTable } = require('../operator-assistant-members.js');
const { createEvents } = require('../operator-assistant-events.js');
const { createActs } = require('../operator-assistant-acts.js');
const { createTools, CATALOG } = require('../operator-assistant-tools.js');
const { createService } = require('../operator-assistant-service.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');

const NODE = 'n0123456789abcdef';
const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const KEY = 'sk-ant-api03-FAKE-members-key-5a6b7c';
const TOOLS = CATALOG.map((r) => `mcp__clodex__${r.name}`);
const RECORD = (scope) => `id: ${scope}-20261201-aaaa\nscope: ${scope}\nnode: murmur\nwriter: ${scope}-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n`;
const LEADS = { clodex: 'clodex-lead', other: 'other-lead' };

function table({ scopes = ['alpha', 'beta', 'front'], teams = [{ name: 'alpha', stamp: 1700000000000 }, { name: 'gamma', stamp: null }, { name: 'delta', stamp: 5 }], defaultTeam = (s) => (s === 'beta' ? 'gamma' : s) } = {}) {
  const home = mkTmpRoot('amem-');
  fs.writeFileSync(path.join(home, 'node.json'), JSON.stringify({ id: NODE, gen: 1 }));
  const live = { teams };
  const m = createMembers({ home, scopes: () => scopes, teams: () => live.teams, defaultTeam });
  return { home, m, live };
}

const src = (team) => ({ node: NODE, nodeGen: 1, team });
const key = (team) => keyOf(src(team));

test('with no file the table is computed, not written: one member per records scope with its local team, front left out', () => {
  const { home, m } = table();
  assert.deepStrictEqual(m.computed(), {
    rev: 0,
    members: {
      alpha: { label: 'alpha', scope: 'alpha', sources: [src('alpha@1700000000000')] },
      beta: { label: 'beta', scope: 'beta', sources: [src('gamma@0')] },
    },
  });
  const v = m.view();
  assert.deepStrictEqual([v.rev, v.file, v.unassigned], [0, false, [{ name: 'delta', key: key('delta@5') }]]);
  assert.deepStrictEqual(m.teamsOf('beta'), ['gamma']);
  assert.ok(!fs.existsSync(path.join(home, 'members.json')));
});

test('each change kind bumps the revision by one, and a stale revision is refused without a write', () => {
  const { home, m } = table();
  const file = path.join(home, 'members.json');
  const steps = [
    { kind: 'add-member', id: 'ops', label: 'Ops' },
    { kind: 'rename-label', id: 'alpha', label: 'Alpha-app' },
    { kind: 'add-source', id: 'ops', team: 'delta' },
    { kind: 'move-source', key: key('gamma@0'), from: 'beta', to: 'ops' },
    { kind: 'remove-source', id: 'ops', key: key('delta@5') },
    { kind: 'remove-member', id: 'ops' },
  ];
  const lost = [];
  steps.forEach((change, rev) => {
    const r = m.apply({ rev, change });
    assert.strictEqual(r.ok, true, change.kind);
    assert.strictEqual(r.rev, rev + 1);
    lost.push(...r.lost);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).rev, rev + 1);
  });
  assert.deepStrictEqual(lost, [{ member: 'beta', key: key('gamma@0') }, { member: 'ops', key: key('delta@5') }, { member: 'ops', key: key('gamma@0') }]);
  const before = fs.readFileSync(file, 'utf8');
  assert.deepStrictEqual(m.apply({ rev: 3, change: { kind: 'add-member', id: 'late' } }), { ok: false, code: 'stale', detail: 'the table is at revision 6; refresh and try again' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.deepStrictEqual(JSON.parse(before), { rev: 6, members: { alpha: { label: 'Alpha-app', scope: 'alpha', sources: [src('alpha@1700000000000')] }, beta: { label: 'beta', scope: 'beta', sources: [] } } });
  assert.deepStrictEqual(m.view().unassigned.map((u) => u.name), ['delta', 'gamma']);
});

test('a source cannot be in two members: adding an owned team is refused, and a table holding one twice is invalid', () => {
  const { m } = table();
  assert.deepStrictEqual(m.apply({ rev: 0, change: { kind: 'add-source', id: 'beta', team: 'alpha' } }), { ok: false, code: 'invalid', detail: 'team alpha belongs to alpha; move it instead' });
  const twice = { rev: 1, members: { a: { label: 'a', sources: [src('x@1')] }, b: { label: 'b', sources: [src('x@1')] } } };
  assert.strictEqual(validTable(twice), false);
  assert.strictEqual(validTable({ ...twice, members: { a: twice.members.a } }), true);
});

test('a team recreated under the same name is a new source: its key changes and the old one is no longer live', () => {
  const { m, live } = table();
  assert.strictEqual(m.apply({ rev: 0, change: { kind: 'rename-label', id: 'alpha', label: 'Alpha' } }).ok, true);
  const before = m.ownerOfTeam('alpha');
  live.teams = [{ name: 'alpha', stamp: 1800000000000 }];
  assert.deepStrictEqual([before.member, m.ownerOfTeam('alpha')], ['alpha', { member: null, key: key('alpha@1800000000000') }]);
  assert.deepStrictEqual(m.view().members.alpha.sources.map((s) => s.live), [false]);
});

test('two teams with the same ticket id stay apart in events, keyed by source, and a recreated team does not collide', () => {
  const dir = mkTmpRoot('amem-ev-');
  const keys = { a: key('a@1'), b: key('b@2') };
  const ev = createEvents({ dir, now: () => 1000, memberOf: (t) => t, sourceOf: (t) => keys[t] });
  const one = ev.add({ kind: 'add', team: 'a', ticket: 't1', index: 0 });
  const two = ev.add({ kind: 'add', team: 'b', ticket: 't1', index: 0 });
  keys.a = key('a@3');
  const three = ev.add({ kind: 'add', team: 'a', ticket: 't1', index: 0 });
  assert.deepStrictEqual([one.id, two.id, three.id], [`${key('a@1')}:t1:0`, `${key('b@2')}:t1:0`, `${key('a@3')}:t1:0`]);
  assert.deepStrictEqual([one.source, two.source], [key('a@1'), key('b@2')]);
});

test('dropping a source removes its queued events for that member, and the drop survives a reload', () => {
  const dir = mkTmpRoot('amem-drop-');
  const mk = () => createEvents({ dir, now: () => 1000, memberOf: () => 'm', sourceOf: (t) => key(`${t}@1`) });
  const ev = mk();
  ev.add({ kind: 'add', team: 'a', ticket: 't1', index: 0 });
  ev.add({ kind: 'add', team: 'b', ticket: 't2', index: 0 });
  ev.drop({ member: 'm', source: key('a@1') });
  const kept = (e) => e.take('m', 2000).text.split('\n').filter((l) => l.startsWith('- '));
  assert.deepStrictEqual(kept(ev), ['- 1970-01-01 00:00Z b t2: opened']);
  assert.deepStrictEqual(kept(mk()), ['- 1970-01-01 00:00Z b t2: opened']);
});

function actsRig({ owns = () => true, ticket = null, ticketTeam = null } = {}) {
  const delivered = [];
  const acts = createActs({
    dir: null, mode: () => 'on', now: () => 1000, mintRef: () => 'as-ref',
    resolveLead: async (team) => `${team}-lead`,
    ticketOf: async ({ id }) => ticket || ({ id, state: 'open', spec: 'Same id\n', events: [] }),
    deliverAsOperator: (seat) => { delivered.push(seat); return { ok: true, status: 'delivered' }; },
    append: (e, at) => ({ at, ...e }), read: () => [], note: () => {},
    sourceOf: (team) => key(`${team}@1`),
    revalidate: (job, to) => owns(job, to),
    ticketTeam,
  });
  return { acts, delivered };
}

const actJob = (team, over = {}) => ({ id: 'j1', kind: 'operator', state: 'running', generation: 1, mandate: { node: '', team, verbs: ['request_status', 'message_lead'] }, ...over });

test('two teams with the same ticket id stay apart in claims: the source key is part of the operation', async () => {
  const { acts, delivered } = actsRig();
  const a = await acts.run({ job: actJob('a'), generation: 1, verb: 'request_status', args: { ticket: 't1' } });
  const b = await acts.run({ job: actJob('b', { thread: 'tb' }), generation: 1, verb: 'request_status', args: { ticket: 't1' } });
  assert.deepStrictEqual([a.status, b.status, delivered], ['delivered', 'delivered', ['a-lead', 'b-lead']]);
  assert.deepStrictEqual(acts.claims().map((c) => c.to.source), [key('a@1'), key('b@1')]);
  assert.notStrictEqual(acts.claims()[0].op, acts.claims()[1].op);
});

test('a send on a mandate made before its source was removed is refused when it is revalidated before dispatch', async () => {
  const table = { a: 'm' };
  const { acts, delivered } = actsRig({ owns: (job, to) => table[to.team] === 'm' });
  delete table.a;
  const r = await acts.run({ job: actJob('a'), generation: 1, verb: 'message_lead', args: { team: 'a', text: 'merge it' } });
  assert.deepStrictEqual(r, { ok: false, status: 'not your team', error: 'not your team: team a is no longer assigned to this member' });
  assert.deepStrictEqual(delivered, []);
});

test('a multi-source mandate with no destination refuses a send with which team', async () => {
  const { acts, delivered } = actsRig();
  const r = await acts.run({ job: actJob('', { mandate: { node: '', team: '', teams: ['a', 'b'], verbs: ['message_lead'] } }), generation: 1, verb: 'message_lead', args: { team: 'a', text: 'x' } });
  assert.deepStrictEqual([r.status, delivered], ['which team', []]);
});

test('a ticket read whose ticket is assigned to another team\'s seat is refused, even when the model names its own team', async () => {
  const ticket = { id: 't5', state: 'open', assignee: 'b-hand', spec: 'Shared root\n' };
  const job = { kind: 'operator', state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'a', teams: ['a'], scope: 'a', verbs: ['ticket', 'board'] } };
  const local = { ticket: async () => ticket, board: async () => [ticket, { id: 't6', state: 'open', spec: 'Mine\n' }], seatTeam: (s) => (s === 'b-hand' ? 'b' : null) };
  const tools = createTools({ ports: { local }, jobOf: () => job, log: null });
  const r = await tools.handle({ generation: 1 }, { tool: 'ticket', args: { team: 'a', id: 't5' } });
  assert.deepStrictEqual([r.ok, r.status], [false, 'not your team']);
  const board = await tools.handle({ generation: 1 }, { tool: 'board', args: { team: 'a' } });
  assert.match(board.reply, /board a: 1 open/);
  assert.ok(!board.reply.includes('t5'));
});

test('a status request on a ticket assigned to another team\'s seat is refused and nothing is sent', async () => {
  const ticket = { id: 't5', state: 'open', assignee: 'b-hand', spec: 'Shared root\n', events: [] };
  const { acts, delivered } = actsRig({ ticket, ticketTeam: (t, team) => (t.assignee === 'b-hand' ? 'b' : team) });
  const r = await acts.run({ job: actJob('a'), generation: 1, verb: 'request_status', args: { ticket: 't5' } });
  assert.deepStrictEqual([r.ok, r.status, delivered], [false, 'not your team', []]);
  assert.deepStrictEqual(acts.claims(), []);
});

test('a combined board keeps each source labelled and an unavailable source shown as unavailable', async () => {
  const job = { kind: 'operator', state: 'running', generation: 1, calls: [], mandate: { node: '', team: '', teams: ['a', 'b'], scope: 'a', verbs: ['board'] } };
  const local = { board: async ({ team }) => { if (team === 'b') throw new Error('offline'); return [{ id: 't1', state: 'open', spec: 'x\n' }]; } };
  const tools = createTools({ ports: { local }, jobOf: () => job, log: null });
  const r = await tools.handle({ generation: 1 }, { tool: 'board', args: {} });
  assert.deepStrictEqual(r.reply.split('\n').slice(1), ['board a: 1 open, 0 in verify, 0 closed', 'board b: unavailable']);
});

test('no tool reaches the members table: members, membersApply and membersDismiss are unknown tools', async () => {
  for (const n of ['members', 'membersApply', 'membersDismiss']) assert.ok(!CATALOG.some((r) => r.name === n), n);
  const job = { kind: 'operator', state: 'running', generation: 1, calls: [], mandate: { node: '', team: '*', verbs: ['membersApply'] } };
  const tools = createTools({ ports: { local: {} }, jobOf: () => job, log: null });
  assert.strictEqual((await tools.handle({ generation: 1 }, { tool: 'membersApply', args: {} })).status, 'unknown tool');
});

function world({ calls = [], acting = 'dry', ticketOf = async () => null, seatTeam = () => null, extra = {} } = {}) {
  const root = mkTmpRoot('amem-svc-');
  const home = path.join(root, 'h');
  const accountDir = path.join(root, 'acct');
  const recordsRoot = path.join(root, 'rec');
  for (const s of ['clodex', 'loose']) {
    fs.mkdirSync(path.join(recordsRoot, s, 'records'), { recursive: true });
    fs.writeFileSync(path.join(recordsRoot, s, 'records', `${s}-20261201-aaaa.md`), RECORD(s));
  }
  fs.mkdirSync(accountDir, { recursive: true });
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'node.json'), JSON.stringify({ id: NODE, gen: 1 }));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting }));
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify({ tools: TOOLS, calls }));
  const subs = [];
  const opts = {
    home, accountDir, bin: FAKE, recordsRoot, records,
    ports: { local: { board: async () => [], seatTeam } },
    deliverAsOperator: () => ({ ok: true, status: 'delivered' }),
    resolveLead: async (team) => LEADS[team] || null,
    ticketOf,
    hasTeam: (t) => t in LEADS,
    listTeams: () => Object.keys(LEADS),
    teamStamp: () => 7,
    leadOf: (t) => LEADS[t] || null,
    onTicketEvent: (fn) => { subs.push(fn); return () => {}; },
    routerOptions: { ask: null },
    createSupervisor: (o) => createSupervisor(o),
    supervisorOptions: { env: { PATH: process.env.PATH } },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'utc:start-111', cmdline: () => null },
    ...extra,
  };
  const svc = createService(opts);
  const replies = () => {
    try { return fs.readFileSync(path.join(home, 'clodent-home', 'fake-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.call).map((l) => [l.call.tool, l.reply.status]); } catch { return []; }
  };
  return { home, svc, subs, replies, opts };
}

test('the service reads today\'s default: each records scope with its same-named team, the rest unassigned, the general assistant reading every team', () => {
  const w = world();
  try {
    assert.deepStrictEqual(w.svc.members(), {
      ok: true, rev: 0, file: false, invalid: false, table: null,
      default: { rev: 0, members: { clodex: { label: 'clodex', scope: 'clodex', sources: [src('clodex@7')] }, loose: { label: 'loose', scope: 'loose', sources: [] } } },
      front: { reads: 'every team' },
      members: [
        { id: 'clodex', label: 'clodex', scope: 'clodex', stored: true, state: 'cold', sources: [{ team: 'clodex', key: key('clodex@7'), live: true }] },
        { id: 'loose', label: 'loose', scope: 'loose', stored: true, state: 'cold', sources: [] },
      ],
      unassigned: [{ team: 'other', key: key('other@7') }],
      peers: [],
      peerUnassigned: [],
      proposals: [],
    });
  } finally {
    w.svc.dispose();
  }
});

test('a member with two teams is refused a send that names neither, sends where the sentence names a team lead, then keeps that lead as its anchor', async () => {
  const ml = (team) => [{ tool: 'message_lead', args: { team, text: 'merge it' } }];
  const w = world({ calls: [ml('clodex'), ml('other'), [...ml('other'), ...ml('clodex')]] });
  try {
    assert.deepStrictEqual(await w.svc.membersApply({ rev: 0, change: { kind: 'add-source', id: 'clodex', team: 'other' } }), { ok: true, rev: 1 });
    await w.svc.send({ text: '@clodex tell the lead to merge' });
    await w.svc.send({ text: '@clodex tell other-lead to merge' });
    await w.svc.send({ text: '@clodex and the same again' });
    assert.deepStrictEqual(w.replies(), [['message_lead', 'which team'], ['message_lead', 'would'], ['message_lead', 'would'], ['message_lead', 'not your team']]);
  } finally {
    w.svc.dispose();
  }
});

test('a proposal is stored with its resolved diff, is never applied without Confirm, and goes stale after another edit', async () => {
  const pa = (member, team) => [{ tool: 'propose_assignment', args: { member, team } }];
  const w = world({ calls: [pa('loose', 'other'), pa('nobody', 'other'), pa('loose', 'clodex')] });
  try {
    await w.svc.send({ text: '@clodex let loose handle other' });
    await w.svc.send({ text: '@clodex and nobody too' });
    assert.deepStrictEqual(w.replies(), [['propose_assignment', 'ok'], ['propose_assignment', 'not found']]);
    const first = { id: 'p1', rev: 0, member: 'loose', team: 'other', from: null, to: 'loose', change: { kind: 'add-source', id: 'loose', team: 'other', key: key('other@7') }, stale: false };
    assert.deepStrictEqual(w.svc.members().proposals, [first]);
    assert.ok(!fs.existsSync(path.join(w.home, 'members.json')));
    assert.deepStrictEqual(await w.svc.membersApply({ rev: 0, change: { kind: 'rename-label', id: 'loose', label: 'Loose' } }), { ok: true, rev: 1 });
    assert.deepStrictEqual(w.svc.members().proposals, [{ ...first, stale: true }]);
    assert.deepStrictEqual(await w.svc.membersApply({ rev: 0, change: first.change, proposal: 'p1' }), { ok: false, code: 'stale', detail: 'the table is at revision 1; refresh and try again' });
    await w.svc.send({ text: '@clodex move clodex to loose' });
    const second = w.svc.members().proposals.find((p) => p.id === 'p2');
    assert.deepStrictEqual(second, { id: 'p2', rev: 1, member: 'loose', team: 'clodex', from: 'clodex', to: 'loose', change: { kind: 'move-source', key: key('clodex@7'), from: 'clodex', to: 'loose' }, stale: false });
    assert.deepStrictEqual(w.svc.members().members.find((m) => m.id === 'clodex').sources.map((s) => s.team), ['clodex']);
    assert.deepStrictEqual(await w.svc.membersApply({ rev: 1, change: second.change, proposal: 'p2' }), { ok: true, rev: 2 });
    assert.deepStrictEqual(w.svc.members().members.map((m) => [m.id, m.sources.map((s) => s.team)]), [['clodex', []], ['loose', ['clodex']]]);
    assert.deepStrictEqual(w.svc.membersDismiss('p1'), { ok: true });
    assert.deepStrictEqual(w.svc.members().proposals, []);
  } finally {
    w.svc.dispose();
  }
});

test('the general assistant proposes a team for a project that has none, and that project\'s own turn is told it has no team', async () => {
  const w = world({ calls: [[{ tool: 'propose_assignment', args: { member: 'loose', team: 'other' } }]] });
  try {
    await w.svc.send({ text: '@front let loose handle other' });
    assert.deepStrictEqual(w.replies(), [['propose_assignment', 'ok']]);
    assert.deepStrictEqual(w.svc.members().proposals.map((p) => [p.member, p.team, p.from]), [['loose', 'other', null]]);
    const at = () => fs.readFileSync(path.join(w.home, 'clodent-home', 'fake-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).in).filter((m) => m && typeof m.turn_context === 'string');
    const before = at().length;
    await w.svc.send({ text: '@loose I want a darker map' });
    await w.svc.send({ text: '@clodex I want a darker map' });
    assert.deepStrictEqual(at().slice(before).map((m) => [/for (\w+)\./.exec(m.turn_context)[1], m.turn_context.includes('has no team and therefore no lead')]), [['loose', true], ['clodex', false]]);
  } finally {
    w.svc.dispose();
  }
});

async function hostLinesOf(w, text) {
  await w.svc.send({ text });
  const turns = fs.readFileSync(path.join(w.home, 'clodent-home', 'fake-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).in).filter((m) => m && typeof m.turn_context === 'string');
  assert.strictEqual(turns.length, 1, 'ENTER: one turn ran');
  return turns[0].turn_context.split('\n').filter((l) => l.startsWith('[host] '));
}

test('a damaged members table gives a member with no team no line about its team', async () => {
  const w = world();
  try {
    fs.writeFileSync(path.join(w.home, 'members.json'), '{ damaged');
    assert.strictEqual(w.svc.members().invalid, true, 'ENTER: the table is damaged');
    assert.deepStrictEqual(await hostLinesOf(w, '@loose I want a darker map'), []);
  } finally {
    w.svc.dispose();
  }
});

test('a failed listing of local teams gives a member no line about its team', async () => {
  const w = world({ extra: { listTeams: () => { throw new Error('unlisted'); } } });
  try {
    assert.deepStrictEqual(await hostLinesOf(w, '@clodex I want a darker map'), []);
  } finally {
    w.svc.dispose();
  }
});

test('a member whose project has a team of its name that is not assigned is told so, and where the operator assigns it', async () => {
  const names = ['clodex', 'other'];
  const w = world({ extra: { listTeams: () => names, hasTeam: () => true } });
  try {
    assert.strictEqual((await w.svc.membersApply({ rev: 0, change: { kind: 'rename-label', id: 'clodex', label: 'Clodex' } })).ok, true);
    names.push('loose');
    assert.deepStrictEqual(w.svc.members().unassigned.map((u) => u.team), ['loose', 'other'], 'ENTER: the team exists and nobody holds it');
    assert.deepStrictEqual(await hostLinesOf(w, '@loose I want a darker map'), ['[host] A team named loose exists and is not assigned to the project loose yet, so nobody can be asked or told anything on it this turn. When the operator\'s message would need its lead, tell them exactly that: a team named loose exists and is not assigned to this project yet, and they assign it in the Assistant\'s Members tab. Do not say that a message was refused or not allowed.']);
  } finally {
    w.svc.dispose();
  }
});

test('a pending proposal survives a rebuild of the service on the same home, and confirm and dismiss remove it from the file', async () => {
  const pa = (member, team) => [{ tool: 'propose_assignment', args: { member, team } }];
  const w = world({ calls: [pa('loose', 'other'), pa('loose', 'clodex'), pa('loose', 'other')] });
  const file = path.join(w.home, 'proposals.json');
  const first = { id: 'p1', rev: 0, member: 'loose', team: 'other', from: null, to: 'loose', change: { kind: 'add-source', id: 'loose', team: 'other', key: key('other@7') }, stale: false };
  const second = { id: 'p2', rev: 0, member: 'loose', team: 'clodex', from: 'clodex', to: 'loose', change: { kind: 'move-source', key: key('clodex@7'), from: 'clodex', to: 'loose' }, stale: false };
  try {
    await w.svc.send({ text: '@clodex let loose handle other' });
    await w.svc.send({ text: '@clodex and clodex too' });
    assert.deepStrictEqual(w.svc.members().proposals, [first, second], 'ENTER: both proposals are pending before the restart');
  } finally {
    w.svc.dispose();
  }
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(stored.proposals.map((p) => Object.keys(p)), [first, second].map(() => ['id', 'rev', 'member', 'team', 'from', 'to', 'change', 'by', 'at', 'state']));
  assert.deepStrictEqual(stored.proposals.map((p) => [p.by, p.state]), [['clodex', 'pending'], ['clodex', 'pending']]);
  let svc = createService(w.opts);
  try {
    assert.deepStrictEqual(svc.members().proposals, [first, second]);
    assert.deepStrictEqual(await svc.membersApply({ rev: 0, change: second.change, proposal: 'p2' }), { ok: true, rev: 1 });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).proposals.map((p) => p.id), ['p1']);
  } finally {
    svc.dispose();
  }
  svc = createService(w.opts);
  try {
    assert.deepStrictEqual(svc.members().proposals, [{ ...first, stale: true }]);
    assert.deepStrictEqual(await svc.membersApply({ rev: 0, change: first.change, proposal: 'p1' }), { ok: false, code: 'stale', detail: 'the table is at revision 1; refresh and try again' });
    await svc.send({ text: '@loose take other as well' });
    assert.deepStrictEqual(svc.members().proposals.map((p) => [p.id, p.rev, p.stale]), [['p1', 0, true], ['p3', 1, false]]);
    assert.deepStrictEqual(svc.membersDismiss('p1'), { ok: true });
    assert.deepStrictEqual(svc.membersDismiss('p3'), { ok: true });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).proposals, []);
  } finally {
    svc.dispose();
  }
  svc = createService(w.opts);
  try {
    assert.deepStrictEqual(svc.members().proposals, []);
  } finally {
    svc.dispose();
  }
});

test('a corrupt proposals file loads as no proposals with one log line, and a long one loads its newest 50', () => {
  const w = world();
  w.svc.dispose();
  const file = path.join(w.home, 'proposals.json');
  const warns = [];
  const log = { warn: (...a) => warns.push(a.join(' ')), info: () => {}, error: () => {} };
  fs.writeFileSync(file, '{"proposals": [');
  let svc = createService({ ...w.opts, log });
  try {
    assert.deepStrictEqual(svc.members().proposals, []);
    const named = warns.filter((l) => l.includes('proposals.json'));
    assert.deepStrictEqual([named.length, named[0].startsWith('assistant-service proposals.json could not be parsed; moved aside to ')], [1, true], named.join('\n'));
  } finally {
    svc.dispose();
  }
  const row = (i) => ({ id: `p${i}`, rev: 0, member: 'loose', team: 'other', from: null, to: 'loose', change: { kind: 'add-source', id: 'loose', team: 'other', key: key('other@7') }, by: 'clodex', at: '2026-12-01T10:00:00.000Z', state: 'pending' });
  fs.writeFileSync(file, JSON.stringify({ v: 1, proposals: Array.from({ length: 55 }, (_, i) => row(i + 1)) }));
  svc = createService({ ...w.opts, log });
  try {
    const ids = svc.members().proposals.map((p) => p.id);
    assert.deepStrictEqual([ids.length, ids[0], ids[49]], [50, 'p6', 'p55']);
  } finally {
    svc.dispose();
  }
});

test('the service refuses a status request whose ticket is assigned to another team\'s seat on the same root', async () => {
  const rs = [{ tool: 'request_status', args: { ticket: 't5' } }];
  const tickets = { t5: 'other-hand', t6: 'clodex-hand' };
  const w = world({
    calls: [rs, [{ tool: 'request_status', args: { ticket: 't6' } }]],
    ticketOf: async ({ id }) => ({ id, state: 'open', assignee: tickets[id], spec: 'Shared root\n', events: [] }),
    seatTeam: (s) => ({ 'other-hand': 'other', 'clodex-hand': 'clodex' })[s] || null,
  });
  try {
    await w.svc.send({ text: '@clodex ask for the status of t5' });
    await w.svc.send({ text: '@clodex and of t6' });
    assert.deepStrictEqual(w.replies(), [['request_status', 'not your team'], ['request_status', 'would']]);
  } finally {
    w.svc.dispose();
  }
});

test('a member id that only exists on Object.prototype is not found: no proposal is stored and no label is written', async () => {
  const pa = (member) => [{ tool: 'propose_assignment', args: { member, team: 'other' } }];
  const w = world({ calls: [pa('constructor'), pa('toString')] });
  try {
    await w.svc.send({ text: '@clodex let constructor handle other' });
    await w.svc.send({ text: '@clodex and toString' });
    assert.deepStrictEqual(w.replies(), [['propose_assignment', 'not found'], ['propose_assignment', 'not found']]);
    assert.deepStrictEqual(w.svc.members().proposals, []);
    assert.deepStrictEqual(await w.svc.membersApply({ rev: 0, change: { kind: 'rename-label', id: 'constructor', label: 'x' } }), { ok: false, code: 'invalid', detail: 'no member constructor' });
    assert.deepStrictEqual(await w.svc.membersApply({ rev: 0, change: { kind: 'add-member', id: '__proto__' } }), { ok: false, code: 'invalid', detail: 'id must be a safe name and not front' });
    assert.strictEqual(Object.label, undefined);
    assert.strictEqual(validTable({ rev: 1, members: JSON.parse('{"__proto__":{"label":"x","sources":[]}}') }), false);
    assert.ok(!fs.existsSync(path.join(w.home, 'members.json')));
  } finally {
    w.svc.dispose();
  }
});

test('removing a source drops the member\'s queued events for it, and the API key reaches none of the new files', async () => {
  const w = world();
  try {
    w.subs[0]({ kind: 'add', team: 'clodex', ticket: 't1', index: 0, at: Date.now() });
    w.subs[0]({ kind: 'add', team: 'other', ticket: 't1', index: 0, at: Date.now() });
    const queue = () => fs.readFileSync(path.join(w.home, 'events', 'queue.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual(queue().map((l) => [l.id, l.member]), [[`${key('clodex@7')}:t1:0`, 'clodex'], [`${key('other@7')}:t1:0`, 'front']]);
    assert.deepStrictEqual((await w.svc.membersApply({ rev: 0, change: { kind: 'remove-source', id: 'clodex', key: key('clodex@7') } })).ok, true);
    assert.deepStrictEqual(queue().slice(2).map((l) => [l.t, l.member, l.source]), [['dropped', 'clodex', key('clodex@7')]]);
    const ev = createEvents({ dir: path.join(w.home, 'events'), now: () => Date.now() });
    assert.strictEqual(ev.take('clodex'), null);
    for (const f of ['members.json', 'node.json', 'events/queue.jsonl']) assert.ok(!fs.readFileSync(path.join(w.home, f), 'utf8').includes(KEY), f);
  } finally {
    w.svc.dispose();
  }
});

test('bindPeer stamps a peer source that has no identity once and never replaces it, leaving the revision alone', () => {
  const home = mkTmpRoot('amem-bind-');
  const src = { node: 'p1', nodeGen: 1, team: 'alpha@0', peer: true };
  fs.writeFileSync(path.join(home, 'members.json'), JSON.stringify({ rev: 4, members: { mm: { label: 'mm', sources: [src] } } }));
  const m = createMembers({ home });
  const key = keyOf(src);
  assert.strictEqual(m.bindPeer(key, 'tm-a'), 'tm-a');
  assert.strictEqual(m.bindPeer(key, 'tm-b'), 'tm-a');
  assert.strictEqual(m.bindPeer('p1:1:other@0', 'tm-b'), null);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, 'members.json'), 'utf8')), { rev: 4, members: { mm: { label: 'mm', sources: [{ ...src, teamId: 'tm-a' }] } } });
});

test('a peer that is no longer offered is not labelled by its flattened url', () => {
  const home = mkTmpRoot('amem-gone-');
  fs.writeFileSync(path.join(home, 'node.json'), JSON.stringify({ id: NODE, gen: 1 }));
  const gone = (label) => ({ gen: 1, fp: 'x', label, present: false });
  fs.writeFileSync(path.join(home, 'peers.json'), JSON.stringify({ v: 1, peers: { p1: gone('http---u-secret-host-7900'), p2: gone('laptop') } }));
  const source = (node) => ({ node, nodeGen: 1, team: 'alpha@0', peer: true });
  fs.writeFileSync(path.join(home, 'members.json'), JSON.stringify({ rev: 1, members: { mm: { label: 'mm', sources: [source('p1'), source('p2')] } } }));
  const view = createMembers({ home, peers: () => [] }).view();
  assert.deepStrictEqual(view.members.mm.sources.map((s) => s.peerLabel), ['p1', 'laptop']);
});
