'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createTools, SPEAKERS_LINE } = require('../operator-assistant-tools');

const NOW = Date.parse('2026-12-19T03:52:40Z');
const SEATS = {
  clodex: [{ name: 'clodex', role: null, team: 'clodex' }, { name: 'clodex-hand-1', role: 'hand', team: 'clodex' }],
  other: [{ name: 'olead', role: 'lead', team: 'other' }],
};

function rig(team, verbs = ['seat_output', 'seat_files']) {
  const reads = [];
  const local = {
    seatTeam: (s) => Object.keys(SEATS).find((t) => SEATS[t].some((r) => r.name === s)) || null,
    seatLive: () => false,
    seats: async ({ team: t }) => SEATS[t] || [],
    team: async ({ team: t }) => ({ clodex: { lead: 'clodex' }, other: { lead: 'olead' } })[t] || null,
    seatOutput: async (q) => { reads.push(['seat_output', q.seat, q.limit]); return { rows: [`#1 ${q.seat} row`], lastAt: NOW - 60000 }; },
    seatFiles: async (q) => { reads.push(['seat_files', q.seat, q.kind]); return `files of ${q.seat}`; },
    board: async () => [],
  };
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team, verbs } };
  const tools = createTools({ ports: { local }, jobOf: () => job, now: () => NOW, teams: () => ['clodex', 'other'] });
  return { reads, call: (tool, args) => tools.handle({ generation: 1 }, { tool, args }) };
}

const outputOf = (seat) => ({ ok: true, status: 'ok', reply: ['read at 2026-12-19 03:52Z', `output of ${seat}: 1 row`, SPEAKERS_LINE, 'last row written at 2026-12-19T03:51:40Z, 1 min before this read: the rows say what the seat was doing then, not now', `#1 ${seat} row`].join('\n') });

test('run 5\'s recorded seat_output shapes, the role "lead" with team "clodex" given apart, read the lead seat named clodex for a project job and an all-teams job', async () => {
  for (const team of ['clodex', '*']) {
    const { call, reads } = rig(team);
    assert.deepStrictEqual(await call('seat_output', { seat: 'lead', team: 'clodex' }), outputOf('clodex'), team);
    assert.deepStrictEqual(await call('seat_output', { seat: 'lead', team: 'clodex', limit: 15 }), outputOf('clodex'), team);
    assert.deepStrictEqual(await call('seat_files', { seat: 'lead', team: 'clodex', kind: 'files' }), { ok: true, status: 'ok', reply: 'read at 2026-12-19 03:52Z\nfiles of clodex' }, team);
    assert.deepStrictEqual(await call('seat_output', { seat: 'clodex', team: 'clodex' }), outputOf('clodex'), team);
    assert.deepStrictEqual(reads, [['seat_output', 'clodex', 20], ['seat_output', 'clodex', 15], ['seat_files', 'clodex', 'files'], ['seat_output', 'clodex', 20]], team);
  }
});

test('the team given with a role narrows an all-teams job to that team, a bound job refuses another team, and a named seat on another team is refused', async () => {
  const all = rig('*');
  assert.deepStrictEqual(await all.call('seat_output', { seat: 'lead', team: 'other' }), outputOf('olead'));
  const bound = rig('clodex');
  assert.deepStrictEqual(await bound.call('seat_output', { seat: 'lead', team: 'other' }), { ok: false, status: 'not your team', error: 'seat_output refused (not your team): the call reaches outside the team this job is bound to. The data was NOT read.' });
  assert.deepStrictEqual(await all.call('seat_output', { seat: 'clodex-hand-1', team: 'other' }), { ok: false, status: 'not found', error: 'seat_output refused (not found): the source has nothing under the name or id asked for. Why: seat "clodex-hand-1" is on team clodex, not team other. The data was NOT read.' });
  assert.deepStrictEqual(bound.reads, []);
  assert.deepStrictEqual(all.reads, [['seat_output', 'olead', 20]]);
});

test('run 5\'s inbox notes: a permission note is settled by its done ticket or archived seat, a note that only names a seat or comes from an archived sender is not checked', async () => {
  const path = require('node:path');
  const { createLocalPorts } = require('../operator-assistant-ports');
  const DAY = 86400000;
  const PERMIT = (seat, id) => `Seat ${seat} (ticket ${id}) is waiting on a permission dialog: Claude needs your permission. Allow or deny it in the attention view; it holds the ticket until you do.`;
  const board = [
    { id: 't2775', team: 'clodex', state: 'done', events: [{ kind: 'done' }] },
    { id: 't2790', team: 'clodex', state: 'open', events: [] },
    { id: 't2791', team: 'clodex', state: 'done', events: [] },
    { id: 't2792', team: 'clodex', state: 'open', events: [] },
  ];
  const notes = [
    { id: 'laux0u', from: 'clodex', createdAt: NOW - 2 * DAY, readAt: null, body: PERMIT('clodex-diag-2775', 't2775') },
    { id: 'p2790', from: 'clodex', createdAt: NOW - 2 * DAY - 1, readAt: null, body: PERMIT('clodex-diag-2790', 't2790') },
    { id: 'p2791', from: 'clodex', createdAt: NOW - 2 * DAY - 2, readAt: null, body: PERMIT('clodex-diag-2791', 't2791') },
    { id: 'p2792', from: 'clodex', createdAt: NOW - 2 * DAY - 2.5, readAt: null, body: PERMIT('clodex-diag-2792', 't2792') },
    { id: 'spawn1', from: 'clodex', createdAt: NOW - 2 * DAY - 3, readAt: null, body: 'Seat clodex-scout (spawned by clodex) is waiting on a permission dialog: Claude needs your permission. Allow or deny it in the attention view; it waits until you do.' },
    { id: '1c3xdp', from: 'clodex', createdAt: NOW - 3 * DAY, readAt: null, body: 'Why avh-lead on murmurfi cannot see me: tick "Share my agents with this peer"; avh-lead should then see clodex, clay-lead, wirescope and contrarian.' },
    { id: '4aryj1', from: 'clodex', createdAt: NOW - 4 * DAY, readAt: null, body: 'Team jarvis now runs on the avh Linux box. (1) On the avh box, grant jarvis-lead its exec commands again. (2) Decide whether I delete the laptop\'s copy of the team.' },
    { id: 'hooks1', from: 'contrarian', createdAt: NOW - 5 * DAY, readAt: null, body: 'Hooks need review: trust all and continue?' },
  ];
  const ports = createLocalPorts({
    ticketsStore: { read: () => board, withArchive: (root, r) => r },
    loadManifest: () => ({ name: 'clodex', root: '/r/c', lead: 'clodex' }),
    teamOfSeat: () => 'clodex',
    sessions: () => [{ name: 'clodex', team: 'clodex' }, { name: 'clay-lead', team: 'clay' }, { name: 'clodex-diag-2790', team: 'clodex' }, { name: 'clodex-diag-2791', team: 'clodex' }],
    notifications: { list: () => notes },
    archivedSeats: () => [['clodex-diag-2775', NOW - DAY], ['clodex-diag-2792', NOW - DAY], ['clodex-scout', NOW - DAY], ['jarvis-lead', NOW - DAY], ['contrarian', NOW - DAY]],
    fs: {}, path, now: () => NOW,
  });
  const page = await ports.inbox({ limit: 20 });
  assert.deepStrictEqual(page.notes.map((n) => [n.id, n.closed, n.subjects]), [
    ['laux0u', true, ['t2775 done', 'seat clodex-diag-2775 archived']],
    ['p2790', false, ['t2790 open', 'seat clodex-diag-2790 live']],
    ['p2791', true, ['t2791 done']],
    ['p2792', true, ['seat clodex-diag-2792 archived']],
    ['spawn1', true, ['seat clodex-scout archived']],
    ['1c3xdp', null, null],
    ['4aryj1', null, null],
    ['hooks1', null, null],
  ]);
  const job = { state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'clodex', verbs: ['inbox'] } };
  const tools = createTools({ ports: { local: ports }, jobOf: () => job, now: () => NOW, teams: () => ['clodex'] });
  const lines = (await tools.handle({ generation: 1 }, { tool: 'inbox', args: {} })).reply.split('\n');
  assert.ok(lines.some((l) => l.startsWith('1c3xdp clodex 2026-12-16T03:52:40.000Z (unread, 3 days old, subject not checked): ')), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('laux0u clodex 2026-12-17T03:52:40.000Z (unread, 2 days old, subject closed: t2775 done, seat clodex-diag-2775 archived): ')), lines.join('\n'));
});
