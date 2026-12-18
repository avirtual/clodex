'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { createTeamReads, activityOf, costOf, parseWindow, ROWS_MAX_BYTES } = require('../ticket-activity');
const { createLocalPorts, createRemotePorts, isUnavailable, NOT_YET } = require('../operator-assistant-ports');
const { createTools, CATALOG } = require('../operator-assistant-tools');
const { RemoteServer } = require('../remote');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-18T12:00:00Z');
const WEEK = { since: '2026-12-11T12:00:00.000Z', until: '2026-12-18T12:00:00.000Z' };
const LONG = 'x'.repeat(120);

function fixtureTicket(i) {
  const at = NOW - 40 * DAY + i * 3 * HOUR;
  const id = `t${i}`;
  const ev = (dt, kind, extra = {}) => ({ at: at + dt, kind, by: 'lead', ...extra });
  const t = { id, team: 'a', role: 'hand', title: `ticket ${i} ${LONG}`, openedAt: at, state: 'done', closedAt: at + 2 * HOUR };
  const events = [ev(0, 'add'), ev(60000, 'start')];
  const merged = [ev(110 * 60000, 'verdict', { verdict: 'ACCEPT', round: 1 }), ev(2 * HOUR - 1000, 'accept'), ev(2 * HOUR, 'merged', { sha: `aaaa${String(i).padStart(4, '0')}bbbbcccc` })];
  const kind = i % 8;
  if (kind <= 2) events.push(...merged);
  if (kind === 3) events.push(ev(2 * HOUR, 'accept'));
  if (kind === 4) {
    events.push(ev(30 * 60000, 'verdict', { verdict: 'REWORK', round: 1 }), ev(31 * 60000, 'reject', { cause: 'review REWORK' }));
    t.reworkReasons = [{ round: 1, at: at + 31 * 60000, by: 'ticket-loop', reason: `the review came back REWORK (review round 1).\n\nMUST-FIX: ${i}` }];
    if (i === 268) {
      events.push(ev(60 * 60000, 'verdict', { verdict: 'REWORK', round: 2 }), ev(61 * 60000, 'reject'));
      t.reworkReasons.push({ round: 2, at: at + 61 * 60000, by: 'lead', reason: 'Second round: the cap test.' });
    }
    events.push(...merged);
  }
  if (kind === 5) { t.state = 'cancelled'; t.closedAt = at + HOUR; events.push(ev(HOUR, 'cancel', { reason: `Ruling: not needed.\nmore ${i}` })); }
  if (kind === 6) events.push(ev(HOUR, 'merge-failed', { step: 'merge' }), ev(HOUR + 1, 'escalated', { step: 'merge: merge' }), ...merged);
  if (kind === 7) { t.state = 'open'; t.closedAt = null; }
  t.events = events;
  return t;
}

const BOARD = Array.from({ length: 320 }, (_, i) => fixtureTicket(i));

function store() {
  return {
    read: () => BOARD.slice(160),
    withArchive: (root, rows) => rows.concat(BOARD.slice(0, 160)),
  };
}

const LEDGER = [
  { kind: 'ticket', ticket: 't1', team: 'a', usd: 5, at: NOW - 3 * DAY },
  { kind: 'ticket', ticket: 't1', team: 'a', usd: 12, at: NOW - 2 * HOUR },
  { kind: 'ticket', ticket: 't2', team: 'a', usd: 3, at: NOW - HOUR },
  { kind: 'ticket', ticket: 't3', team: 'a', usd: 9, attribution: 'seat-lifetime', at: NOW - HOUR },
  { kind: 'review', ticket: 't2', team: 'a', round: 1, usd: 1.5, at: NOW - HOUR },
  { kind: 'review', ticket: 't1', team: 'a', round: 1, usd: 0.25, at: NOW - 2 * DAY },
  { kind: 'seat', seat: 'lead-a', team: 'a', role: 'lead', usd: 20, at: NOW - 3 * HOUR },
  { kind: 'seat', seat: 'lead-b', team: 'b', role: 'lead', usd: 99, at: NOW - 3 * HOUR },
];

function reads(over = {}) {
  const files = { [path.join('/teams', 'a', 'cost.jsonl')]: LEDGER.map((r) => JSON.stringify(r)).join('\n') };
  const fs = { readFileSync: (f) => { if (f in files) return files[f]; const e = new Error('nope'); e.code = 'ENOENT'; throw e; } };
  return createTeamReads({ ticketsStore: store(), loadManifest: (t) => (t === 'a' ? { root: '/r/a' } : null), teamsDir: '/teams', fs, path, now: () => NOW, ...over });
}

test('a 7-day window over a 320-ticket, 40-day board counts exactly, archive included, and the 3-round row survives the cap', () => {
  const r = reads().activity({ team: 'a', ...WEEK });
  assert.strictEqual(r.ok, true);
  const v = r.value;
  assert.deepStrictEqual(v.counts, { filed: 56, merged: 35, doneWithoutMerge: 7, cancelled: 7, escalated: 7, rejected: 7, openNow: 40 });
  assert.strictEqual(v.total, 56);
  assert.strictEqual(v.truncated, true);
  assert.ok(v.rows.length < 56 && Buffer.byteLength(JSON.stringify(v.rows)) <= ROWS_MAX_BYTES, `${v.rows.length}`);
  assert.strictEqual(v.next, String(v.rows.length));
  assert.deepStrictEqual(v.rows.slice(0, 7).map((x) => x.id), ['t318', 't310', 't302', 't294', 't286', 't278', 't270']);
  const three = v.rows.find((x) => x.id === 't268');
  assert.deepStrictEqual(three, {
    id: 't268', title: `ticket 268 ${'x'.repeat(89)}…`, role: 'hand', state: 'done', closedAt: '2026-12-12T02:00:00.000Z', rounds: 3,
    rejects: [{ at: '2026-12-12T00:31:00.000Z', why: 'the review came back REWORK (review round 1).' }, { at: '2026-12-12T01:01:00.000Z', why: 'Second round: the cap test.' }],
    escalations: [], cancel: null, merged: 'aaaa0268bbbbcccc', last: '2026-12-12T02:00:00.000Z',
  });
  const rest = reads().activity({ team: 'a', ...WEEK, after: v.next }).value;
  assert.strictEqual(rest.from, v.rows.length);
  assert.strictEqual(new Set([...v.rows, ...rest.rows].map((x) => x.id)).size, v.rows.length + rest.rows.length);
});

test('the kind filter keeps the counts of the whole window and only the rows of that kind', () => {
  const v = activityOf(BOARD, { team: 'a', ...WEEK, kind: 'cancelled' }, NOW);
  assert.deepStrictEqual([v.counts.filed, v.total, v.truncated], [56, 7, false]);
  assert.deepStrictEqual(v.rows.map((x) => [x.id, x.cancel]), [['t317', 'Ruling: not needed.'], ['t309', 'Ruling: not needed.'], ['t301', 'Ruling: not needed.'], ['t293', 'Ruling: not needed.'], ['t285', 'Ruling: not needed.'], ['t277', 'Ruling: not needed.'], ['t269', 'Ruling: not needed.']]);
  assert.deepStrictEqual(activityOf(BOARD, { ...WEEK, kind: 'escalated' }, NOW).rows[0].escalations, [{ at: '2026-12-18T07:00:00.001Z', step: 'merge: merge' }]);
});

test('the window defaults to the last 24 hours and refuses one over 31 days, an inverted one and a bad time', () => {
  assert.deepStrictEqual(parseWindow({}, NOW), { since: NOW - DAY, until: NOW });
  assert.deepStrictEqual(parseWindow({ since: '2026-11-17T12:00:00Z' }, NOW), { since: NOW - 31 * DAY, until: NOW });
  assert.deepStrictEqual(parseWindow({ since: '2026-11-17T11:59:59Z' }, NOW), { error: 'the window is over 31 days; ask for a shorter one' });
  assert.deepStrictEqual(parseWindow({ since: '2026-12-18T12:00:00Z' }, NOW), { error: 'since is not before until' });
  assert.deepStrictEqual(parseWindow({ until: 'yesterday' }, NOW), { error: 'until is not an ISO time' });
  assert.deepStrictEqual(reads().activity({ team: 'a', since: '2026-10-01T00:00:00Z' }), { ok: false, code: 'invalid', error: 'the window is over 31 days; ask for a shorter one' });
  assert.deepStrictEqual(reads().activity({ team: 'zz' }), { ok: false, code: 'not found', error: 'Team not found' });
});

test('cost sums one team over the window: a ticket by how much its booked cost grew, reviews, seats, the top tickets', () => {
  const v = costOf(LEDGER, { team: 'a', since: new Date(NOW - DAY).toISOString(), until: new Date(NOW).toISOString() }, NOW);
  assert.deepStrictEqual(v, {
    team: 'a', since: '2026-12-17T12:00:00.000Z', until: '2026-12-18T12:00:00.000Z',
    usd: { tickets: 10, reviews: 1.5, seats: 20, total: 31.5 },
    counts: { tickets: 3, reviews: 1, seats: 1, unattributed: 1, unpriced: 0 },
    top: [{ ticket: 't1', usd: 7 }, { ticket: 't2', usd: 4.5 }],
  });
});

function toolRig({ kind = 'operator', marks = null, local = null } = {}) {
  const ports = { local: local || createLocalPorts({ ticketsStore: store(), loadManifest: (t) => (t === 'a' ? { root: '/r/a' } : null), sessions: () => [], fs: {}, path, teamReads: reads() }) };
  const job = { kind, thread: 'a', state: 'running', generation: 1, calls: [], mandate: { node: '', team: 'a', teams: ['a'], peers: [], verbs: ['activity', 'cost', 'board'] } };
  const tools = createTools({ ports, jobOf: () => job, marks, now: () => NOW, teams: () => ['a'] });
  return { job, call: (tool, args) => tools.handle({ generation: 1 }, { tool, args }) };
}

function memMarks() {
  const m = new Map();
  return { m, get: (member, team) => (m.has(`${member} ${team}`) ? m.get(`${member} ${team}`) : null), set: (member, team, at) => m.set(`${member} ${team}`, at) };
}

test('the activity tool states the host counts and the cursor; cost states what it covers and what it does not', async () => {
  const { call } = toolRig();
  const a = await call('activity', WEEK);
  assert.strictEqual(a.ok, true);
  const lines = a.reply.split('\n');
  assert.deepStrictEqual(lines.slice(0, 4), [
    'read at 2026-12-18 12:00Z',
    'activity of team a from 2026-12-11 12:00Z to 2026-12-18 12:00Z',
    'counted by the host from the ticket store and its archive, tickets with that event in the window: 56 filed, 35 merged, 7 done without a merge, 7 cancelled, 7 escalated, 7 rejected at least once; 40 open now',
    `56 tickets changed in the window; rows 1-${a.reply.match(/rows 1-(\d+)/)[1]} shown, escalated, cancelled and reworked (two or more review rounds) first, then newest`,
  ]);
  const shown = Number(a.reply.match(/rows 1-(\d+)/)[1]);
  assert.strictEqual(lines[4], `[${56 - shown} not shown: call activity again with since "2026-12-11T12:00:00.000Z", until "2026-12-18T12:00:00.000Z" and after "${shown}"]`);
  assert.ok(lines.includes('t268, done, hand, closed 2026-12-12 02:00Z, 3 review rounds, merged aaaa0268b <<< ticket 268 ' + 'x'.repeat(89) + '… >>>'));
  assert.ok(lines.includes('  rejected 2026-12-12 01:01Z: <<< Second round: the cap test. >>>'));
  const c = await call('cost', {});
  assert.deepStrictEqual(c.reply.split('\n').filter((l) => /^(total|covers|does not cover)/.test(l)).map((l) => l.split(':')[0]), ['total 31.50 USD', 'covers', 'does not cover']);
  assert.match(c.reply, /does not cover: the Assistant's own spend, other teams, spend not booked yet .*1 ticket booked only as a whole seat's lifetime/);
  assert.deepStrictEqual(await call('activity', { since: '2026-10-01T00:00:00Z' }), { ok: false, status: 'invalid', error: 'activity refused (invalid): the arguments are not valid for this tool (the window is over 31 days; ask for a shorter one). The data was NOT read.' });
});

test('since "last" resolves to the last activity read an operator turn served for that member and team, and says the instant', async () => {
  const marks = memMarks();
  const first = toolRig({ marks });
  const r1 = await first.call('activity', { since: 'last' });
  assert.strictEqual(r1.reply.split('\n')[2], 'since "last": no earlier activity read of team a is kept for this conversation, so the window is the default, the 24 hours before until');
  assert.deepStrictEqual([...marks.m], [['a a', NOW]]);
  const again = await first.call('activity', { since: 'last' });
  assert.strictEqual(again.reply.split('\n')[2], r1.reply.split('\n')[2]);
  marks.set('a', 'a', NOW - 5 * HOUR);
  const second = toolRig({ marks });
  const r2 = await second.call('activity', { since: 'last' });
  assert.deepStrictEqual(r2.reply.split('\n').slice(1, 3), ['activity of team a from 2026-12-18 07:00Z to 2026-12-18 12:00Z', 'since "last" resolved to 2026-12-18T07:00:00.000Z, when this conversation last read the activity of team a']);
  const host = toolRig({ kind: 'followup', marks });
  marks.set('a', 'a', NOW - 2 * HOUR);
  await host.call('activity', {});
  assert.deepStrictEqual([...marks.m], [['a a', NOW - 2 * HOUR]]);
});

test('an older node without the activity or cost route reads as cannot answer yet; an unknown team there reads as not found', async () => {
  const answers = [];
  const client = { forNode: () => ({ get: async (route) => { answers.push(route.join('/')); return route[1] === 'gone' ? { ok: false, code: 'not found', error: 'Team not found', status: 404 } : { ok: false, code: 'not found', error: 'not found', status: 404 }; } }) };
  const remote = createRemotePorts({ client, baseUrlOf: () => 'http://m:7900' });
  for (const v of [await remote.activity({ node: 'n', team: 'a', since: WEEK.since }), await remote.cost({ node: 'n', team: 'a' })]) {
    assert.ok(isUnavailable(v));
    assert.strictEqual(v.reason, NOT_YET);
  }
  assert.strictEqual(await remote.activity({ node: 'n', team: 'gone' }), null);
  assert.deepStrictEqual(answers, ['teams/a/activity', 'teams/a/cost', 'teams/gone/activity']);
  assert.strictEqual(NOT_YET, 'that machine cannot answer that yet: it runs an older Clodex that does not serve this read');
});

test('the catalog describes activity by question and board as the current board only', () => {
  const desc = (n) => CATALOG.find((r) => r.name === n).description;
  assert.ok(desc('activity').startsWith('What happened on a team in a period: which tickets were filed, merged, closed without a merge, reworked (two or more review rounds), rejected, escalated or cancelled.'));
  assert.ok(desc('board').startsWith('The current board only: what is open now.'));
  assert.ok(desc('board').includes('for what happened in a period, use activity'));
  assert.ok(desc('cost').startsWith('What a team\'s work cost in a period, in USD'));
});

function route(server, pathname) {
  const out = {};
  const res = { writableEnded: false, writeHead: (code) => { out.status = code; }, end: (body) => { out.json = JSON.parse(body); } };
  const url = new URL(`http://h${pathname}`);
  server._handleOpV1({ method: 'GET', opClient: server.clientId ? { id: server.clientId } : null }, res, url.pathname, url);
  return out;
}

test('the op/v1 activity and cost routes serve the host read, refuse a bad window, and need the board grant', () => {
  const server = Object.create(RemoteServer.prototype);
  server._opTeamReads = reads();
  const a = route(server, `/api/op/v1/teams/a/activity?since=${WEEK.since}&until=${WEEK.until}&kind=cancelled`);
  assert.deepStrictEqual([a.status, a.json.ok, a.json.activity.total, a.json.activity.counts.filed], [200, true, 7, 56]);
  assert.deepStrictEqual(route(server, '/api/op/v1/teams/a/cost').json.cost.usd, { tickets: 10, reviews: 1.5, seats: 20, total: 31.5 });
  assert.deepStrictEqual(route(server, '/api/op/v1/teams/a/activity?since=2026-10-01T00:00:00Z'), { status: 400, json: { ok: false, error: 'the window is over 31 days; ask for a shorter one' } });
  assert.deepStrictEqual(route(server, '/api/op/v1/teams/zz/cost'), { status: 404, json: { ok: false, error: 'Team not found' } });
  server.clientId = 'c1';
  server._opClients = { get: () => ({ id: 'c1' }), allows: (id, team, verb) => verb === 'board' && team === 'a' };
  assert.strictEqual(route(server, '/api/op/v1/teams/a/activity').status, 200);
  server._opClients.allows = () => false;
  assert.deepStrictEqual(route(server, '/api/op/v1/teams/a/activity'), { status: 403, json: { ok: false, error: 'not granted', team: 'a', verb: 'board' } });
});
