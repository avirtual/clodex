'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const { createTicketsStore } = require('../tickets-store');
const { createTicketEvents } = require('../ticket-events');
const { mkTmpRoot } = require('./lib/tmp-roots');

const ROOT = '/proj/events';
const START = 1000;

function row(id, events, extra = {}) {
  return { id, state: 'open', assignee: 'hand-1', title: `Title ${id}`, team: 'alpha', spec: `Title ${id}\nbody`, events, ...extra };
}

function mk({ teamsOfRoot } = {}) {
  const home = mkTmpRoot('clodex-tev-');
  const warnings = [];
  const store = createTicketsStore({ clodexHome: home, warn: (m) => warnings.push(m) });
  const tev = createTicketEvents({ store, teamsOfRoot, now: () => START, warn: (m) => warnings.push(m) });
  const got = [];
  tev.on((ev) => got.push(ev));
  return { store, tev, got, warnings };
}

function seededBoard() {
  return [
    row('t1', [{ at: 100, kind: 'add', by: 'lead' }]),
    row('t2', [{ at: 200, kind: 'add', by: 'lead' }, { at: 300, kind: 'start', by: 'hand-1' }]),
  ];
}

test('ticket-events: the seeding save emits nothing for events older than start', () => {
  const { store, tev, got } = mk();
  store.save(ROOT, seededBoard());
  assert.deepStrictEqual(got, []);
  assert.deepStrictEqual(tev.seen(ROOT), { t1: 1, t2: 2 });
});

test('ticket-events: a done event added to one of two tickets emits exactly that event', () => {
  const { store, got } = mk();
  const board = seededBoard();
  store.save(ROOT, board);
  board[1].events.push({ at: 5000, kind: 'done', by: 'hand-1', report: 'all green' });
  board[1].state = 'done';
  store.save(ROOT, board);
  assert.deepStrictEqual(got, [{
    root: '/proj/events', team: 'alpha', ticket: 't2', index: 2, kind: 'done', by: 'hand-1', at: 5000,
    state: 'done', assignee: 'hand-1', title: 'Title t2', report: 'all green',
  }]);
});

test('ticket-events: each appended kind is emitted with its own kind', () => {
  const table = [
    { kind: 'reject', by: 'lead' },
    { kind: 'merge-failed', by: 'loop' },
    { kind: 'undelivered', by: 'loop' },
    { kind: 'verify-hold', by: 'loop' },
    { kind: 'cancel', by: 'lead' },
  ];
  for (const { kind, by } of table) {
    const { store, got } = mk();
    const board = seededBoard();
    store.save(ROOT, board);
    board[0].events.push({ at: 6000, kind, by });
    store.save(ROOT, board);
    assert.deepStrictEqual(got.map((e) => [e.ticket, e.kind, e.by, e.index]), [['t1', kind, by, 1]], kind);
  }
});

test('ticket-events: a first save emits events dated at or after start', () => {
  const { store, got } = mk();
  store.save(ROOT, [row('t1', [{ at: 100, kind: 'add', by: 'lead' }, { at: 1000, kind: 'start', by: 'hand-1' }])]);
  assert.deepStrictEqual(got.map((e) => [e.ticket, e.kind, e.index]), [['t1', 'start', 1]]);
});

test('ticket-events: a ticket new to a seeded root emits only events dated after start', () => {
  const { store, got } = mk();
  const board = seededBoard();
  store.save(ROOT, board);
  board.push(row('t3', [{ at: 2000, kind: 'add', by: 'lead' }]));
  board.push(row('t4', [{ at: 50, kind: 'add', by: 'lead' }]));
  store.save(ROOT, board);
  assert.deepStrictEqual(got.map((e) => [e.ticket, e.kind]), [['t3', 'add']]);
});

test('ticket-events: event scalars never overwrite the ticket fields', () => {
  const { store, got } = mk();
  const board = seededBoard();
  store.save(ROOT, board);
  board[0].events.push({ at: 7000, kind: 'note', by: 'lead', state: 'bogus', ticket: 't999', root: '/elsewhere' });
  store.save(ROOT, board);
  assert.strictEqual(got.length, 1);
  assert.deepStrictEqual([got[0].state, got[0].ticket, got[0].root], ['open', 't1', '/proj/events']);
});

test('ticket-events: team falls back to the root\'s only team, else null', () => {
  const cases = [
    { teams: ['solo'], want: 'solo' },
    { teams: ['a', 'b'], want: null },
    { teams: [], want: null },
  ];
  for (const { teams, want } of cases) {
    const { store, got } = mk({ teamsOfRoot: () => teams });
    const board = [row('t1', [], { team: undefined })];
    store.save(ROOT, board);
    board[0].events.push({ at: 8000, kind: 'add', by: 'lead' });
    store.save(ROOT, board);
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].team, want, JSON.stringify(teams));
  }
});

test('ticket-events: a throwing listener does not fail save and the file is written', () => {
  const { store, tev, warnings } = mk();
  const later = [];
  tev.on(() => { throw new Error('boom-tev'); });
  tev.on((ev) => later.push(ev.kind));
  store.onSave(() => { throw new Error('boom-store'); });
  const board = seededBoard();
  store.save(ROOT, board);
  board[0].events.push({ at: 9000, kind: 'done', by: 'hand-1' });
  assert.doesNotThrow(() => store.save(ROOT, board));
  const onDisk = JSON.parse(fs.readFileSync(store.ticketsPath(ROOT), 'utf-8'));
  assert.deepStrictEqual(onDisk[0].events.map((e) => e.kind), ['add', 'done']);
  assert.deepStrictEqual(later, ['done']);
  assert.ok(warnings.some((w) => w.includes('boom-store')), 'ENTER: store listener warning');
  assert.ok(warnings.some((w) => w.includes('boom-tev')), 'ENTER: ticket-events listener warning');
});

test('ticket-events: a refused write emits nothing', () => {
  const { store, got } = mk();
  const board = seededBoard();
  store.save(ROOT, board);
  fs.writeFileSync(store.ticketsPath(ROOT), '{not json');
  board[0].events.push({ at: 9500, kind: 'done', by: 'hand-1' });
  assert.throws(() => store.save(ROOT, board), /refusing to overwrite/);
  assert.deepStrictEqual(got, []);
});

test('ticket-events: an archived ticket\'s row is gone', () => {
  const { store, tev } = mk();
  const board = seededBoard();
  store.save(ROOT, board);
  assert.deepStrictEqual(tev.seen(ROOT), { t1: 1, t2: 2 });
  store.save(ROOT, [board[1]]);
  assert.deepStrictEqual(tev.seen(ROOT), { t2: 2 });
});

test('ticket-events: onSave unsubscribe and dispose stop delivery', () => {
  const { store, tev, got } = mk();
  const calls = [];
  const off = store.onSave((root) => calls.push(root));
  const board = seededBoard();
  store.save(ROOT, board);
  off();
  tev.dispose();
  board[0].events.push({ at: 9900, kind: 'done', by: 'hand-1' });
  store.save(ROOT, board);
  assert.deepStrictEqual(calls, ['/proj/events']);
  assert.deepStrictEqual(got, []);
});
