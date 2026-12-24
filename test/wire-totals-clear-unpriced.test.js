'use strict';
// Run: node --test
// audit-dec24 COST-ACCOUNTING findings 1 and 8.
//
// 1: a context clear changes a seat's session id. WireTelemetry.noteTurn used
// to overwrite the agent's sessionId and totals in place, and _save rebuilt
// the file from the loaded bases, _dropped and the live agents — the left
// conversation was in none of them, so its lifetime row vanished (or fell
// back to its value at the last app start). The seat's total and its
// ticket's lost everything spent before the clear.
//
// 8: wire/billing.js bump counts a request on a model with no PRICES row in
// unpriced_requests, and _lifetime dropped the count, so the saved row read
// as a complete total while being a floor. The count now rides the row,
// sumSessions, the COST.json record, the ledger rows and the team roll-up.
//
// Every usage record here is synthetic; no wire log or transcript is read.

const { test } = require('node:test');
const assert = require('node:assert');

const { WireTelemetry } = require('../wire-telemetry');
const billing = require('../wire/billing');
const tc = require('../team-cost');

function memPersist(initial = null) {
  let stored = initial;
  return {
    read: () => stored,
    write: (o) => { stored = JSON.parse(JSON.stringify(o)); },
    get: () => stored,
  };
}

function mainTurn(sessionId, est_usd, extra = {}) {
  return {
    agent: 'seat', sessionId, reqId: `r-${sessionId}-${est_usd}`, role: 'main',
    sessionTotals: { est_usd, requests: 1, turns: 1, refusals: 0, unpriced_requests: 0, ...extra },
  };
}

function disarm(wt) { clearTimeout(wt._saveTimer); wt._saveTimer = null; }

test('finding 1: a turn on a new session id keeps the left session\'s lifetime row', () => {
  const persist = memPersist();
  const wt = new WireTelemetry({ persist });
  wt.noteTurn(mainTurn('S1', 10));
  disarm(wt); wt._save();
  assert.strictEqual(persist.get().sessions.S1.cost, 10, 'ENTER: S1 was saved at $10 before the clear');

  wt.noteTurn(mainTurn('S2', 1));
  disarm(wt); wt._save();
  const saved = persist.get().sessions;
  assert.deepStrictEqual(Object.keys(saved).sort(), ['S1', 'S2'], 'both conversations are in the file');
  assert.strictEqual(saved.S1.cost, 10, 'the left conversation keeps what it spent');
  assert.strictEqual(saved.S2.cost, 1);
  assert.strictEqual(tc.sumSessions({ sessions: saved }, ['S1', 'S2']).usd, 11, 'the seat total is both');
  assert.strictEqual(wt.payload('seat').cost.usd, 1, 'the live payload is the current conversation alone');
});

test('finding 1: with a seeded base the left session saves base + launch, not the base alone', () => {
  const persist = memPersist({ version: 1, sessions: { S1: { cost: 2, requests: 3, turns: 2, refusals: 0, ts: 1 } } });
  const wt = new WireTelemetry({ persist });
  wt.noteTurn(mainTurn('S1', 10));
  disarm(wt); wt._save();
  assert.strictEqual(persist.get().sessions.S1.cost, 12, 'ENTER: base + launch while S1 is live');

  wt.noteTurn(mainTurn('S2', 1));
  disarm(wt); wt._save();
  const saved = persist.get().sessions;
  assert.strictEqual(saved.S1.cost, 12, 'S1 must not fall back to its value at the last app start');
  assert.strictEqual(saved.S1.requests, 4);
  assert.strictEqual(saved.S2.cost, 1);
  assert.strictEqual(tc.sumSessions({ sessions: saved }, ['S1', 'S2']).usd, 13);
});

test('finding 1: a side call carrying the new id does not write its totals under the old one', () => {
  const persist = memPersist();
  const wt = new WireTelemetry({ persist });
  wt.noteTurn(mainTurn('S1', 10));
  wt.noteTurn({ ...mainTurn('S2', 0.01), sideCall: true });
  disarm(wt); wt._save();
  assert.strictEqual(persist.get().sessions.S1.cost, 10, 'S1 keeps its own total until a main turn moves the seat');
  assert.strictEqual(wt.sessionFor('seat'), 'S1');
  wt.noteTurn(mainTurn('S2', 1));
  disarm(wt); wt._save();
  assert.strictEqual(persist.get().sessions.S1.cost, 10);
  assert.strictEqual(persist.get().sessions.S2.cost, 1);
});

test('finding 1: a load followed by one more turn adds nothing twice', () => {
  const first = memPersist();
  const wt1 = new WireTelemetry({ persist: first });
  wt1.noteTurn(mainTurn('S1', 10));
  wt1.noteTurn(mainTurn('S2', 1));
  disarm(wt1); wt1._save();

  const second = memPersist(first.get());
  const wt2 = new WireTelemetry({ persist: second });
  wt2.noteTurn(mainTurn('S2', 0.5));
  disarm(wt2); wt2._save();
  const saved = second.get().sessions;
  assert.strictEqual(saved.S1.cost, 10, 'a dormant row is carried as loaded');
  assert.strictEqual(saved.S2.cost, 1.5, 'the live row is base + this launch, once');
  assert.strictEqual(tc.sumSessions({ sessions: saved }, ['S1', 'S2']).usd, 11.5);
  wt2.noteTurn(mainTurn('S2', 0.5));
  disarm(wt2); wt2._save();
  assert.strictEqual(second.get().sessions.S2.cost, 1.5, 'a repeated snapshot of the same ledger adds nothing');
});

test('finding 8: a request on an unknown model id yields a row with the unpriced count, through save, load and sum', () => {
  const bill = billing.billing('messages', { modelResolved: 'claude-opus-99', usageFinal: { input_tokens: 10, output_tokens: 5 } });
  assert.strictEqual(bill.unpriced, true, 'ENTER: the model id has no PRICES row');
  const totals = billing.newTotals();
  billing.bump(totals, bill, { is_turn: true, stop_reason: 'end_turn' });
  assert.strictEqual(totals.unpriced_requests, 1, 'ENTER: bump marked it');

  const persist = memPersist();
  const wt = new WireTelemetry({ persist });
  wt.noteTurn({ agent: 'seat', sessionId: 'S1', reqId: 'r1', role: 'main', model: 'claude-opus-99', sessionTotals: totals });
  disarm(wt); wt._save();
  const row = persist.get().sessions.S1;
  assert.strictEqual(row.cost, 0);
  assert.strictEqual(row.requests, 1);
  assert.strictEqual(row.unpricedRequests, 1, 'the saved row says its dollars are a floor');
  assert.strictEqual(wt.payload('seat').cost.unpriced, 1, 'and so does the live payload');

  const wt2 = new WireTelemetry({ persist: memPersist(persist.get()) });
  assert.strictEqual(wt2._lifetime({ sessionId: 'S1', totals: null }).unpricedRequests, 1, 'the count survives a load');

  const sum = tc.sumSessions(persist.get(), ['S1']);
  assert.strictEqual(sum.unpricedRequests, 1, 'sumSessions carries it');
  assert.strictEqual(sum.usd, 0);
  assert.deepStrictEqual(tc.perSession(persist.get(), ['S1']), { S1: { usd: 0, tokens: 0, requests: 1, turns: 1, unpriced: 1 } });

  const rec = tc.costRecord({ ticket: { id: 't1' }, team: 'proj', ledger: sum, now: 5 });
  assert.strictEqual(rec.unpricedRequests, 1, 'COST.json carries it');
  const ledgerRow = tc.ticketLedgerRow(rec, 7);
  assert.strictEqual(ledgerRow.unpriced, 1, 'the ticket ledger row carries it');
  const review = tc.reviewCostRecord({ ticket: { id: 't1' }, team: 'proj', round: 1, seat: 'r1', ledger: sum, now: 5 });
  assert.strictEqual(tc.reviewLedgerRow(review, 7).unpriced, 1, 'the review ledger row carries it');

  const roll = tc.rollupTeam([ledgerRow]);
  assert.strictEqual(roll.counts.unpricedRequests, 1, 'the team roll-up counts the floor requests');
  assert.strictEqual(roll.counts.unpriced, 0, 'separately from rows with no dollars at all');
  assert.strictEqual(roll.byTicket.get('t1').unpriced, 1);
});

test('finding 8: a standing seat row books the unpriced requests since its last stamp', () => {
  const sess = (usd, unpriced) => ({ usd, tokens: 1, requests: 2, turns: 1, unpriced });
  const lifetime = { usd: 5, bySession: { a: sess(5, 3) } };
  const row = tc.seatLedgerRow({ seat: 'lead', lifetime, cursor: tc.seatCursorEntry({ a: sess(2, 1) }, null, 1), createdAt: null, now: 2 });
  assert.strictEqual(row.unpriced, 2, 'the delta, like usd');
  assert.strictEqual(row.usd, 3);
  assert.strictEqual(tc.seatCursorEntry(lifetime.bySession, null, 3).sessions.a.unpriced, 3, 'the cursor remembers the count it booked up to');
  assert.strictEqual(tc.rollupTeam([row]).counts.unpricedRequests, 2);
});

test('finding 8: a request with no unpriced mark leaves the count at zero, not absent', () => {
  const persist = memPersist();
  const wt = new WireTelemetry({ persist });
  wt.noteTurn(mainTurn('S1', 1));
  disarm(wt); wt._save();
  assert.strictEqual(persist.get().sessions.S1.unpricedRequests, 0);
  assert.strictEqual(tc.sumSessions(persist.get(), ['S1']).unpricedRequests, 0);
});
