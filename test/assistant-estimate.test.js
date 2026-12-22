'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createLedger, rev, localDay } = require('../operator-assistant-ledger.js');
const { createEstimate, estimateLine } = require('../operator-assistant-estimate.js');

const NOW = new Date('2026-12-14T12:00:00');
const TODAY = localDay(NOW);
const YESTERDAY = localDay(new Date('2026-12-13T12:00:00'));

function ledgerWith(rows) {
  const dir = mkTmpRoot('assistant-estimate-');
  if (rows.length) fs.writeFileSync(path.join(dir, '2026-12.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return { dir, ledger: createLedger({ dir }) };
}

const NONE = { usd: 0, turns: 0, unsettled: 0, unsettledUsd: 0 };
const apiOnly = (api) => ({ api, plan: NONE, 'plan-credits': NONE });
const turn = (id, usd, extra = {}) => ({ at: `2026-12-14T0${id.length % 10}:00:00.000Z`, day: TODAY, id, kind: 'turn', topic: 'avh', usd, cacheRead: 0, cacheWrite: 0, requests: 1, ...extra });

const RESERVE_ROWS = [
  { name: 'empty ledger, no estimate', rows: [], estimateUsd: 0, want: 0.1 },
  { name: 'twice the dearest recent turn', rows: [turn('a', 0.05), turn('bb', 0.12), turn('ccc', 0.02)], estimateUsd: 0, want: 0.24 },
  { name: '1.5 times the estimate', rows: [turn('a', 0.05), turn('bb', 0.12), turn('ccc', 0.02)], estimateUsd: 0.4, want: 0.6 },
];
for (const row of RESERVE_ROWS) {
  test(`reservation: ${row.name}`, () => {
    const { ledger } = ledgerWith(row.rows);
    assert.strictEqual(ledger.reservation(row.estimateUsd), row.want);
    assert.strictEqual(ledger.dispatch({ id: 'x', now: NOW, topic: 'avh', estimateUsd: row.estimateUsd }).reservedUsd, row.want);
  });
}

test('an unsettled reservation from yesterday is not today and still counts in the total', () => {
  const { ledger } = ledgerWith([
    { at: '2026-12-13T10:00:00.000Z', day: YESTERDAY, id: 'old', kind: 'dispatch', topic: 'avh', reservedUsd: 0.3 },
    turn('a', 0.05),
  ]);
  assert.deepStrictEqual(ledger.day(TODAY), apiOnly({ usd: 0.05, turns: 1, unsettled: 0, unsettledUsd: 0 }));
  assert.deepStrictEqual(ledger.day(YESTERDAY), apiOnly({ usd: 0, turns: 1, unsettled: 1, unsettledUsd: 0.3 }));
  assert.deepStrictEqual(ledger.total(), apiOnly({ usd: 0.05, turns: 2, unsettled: 1, unsettledUsd: 0.3 }));
});

test('settleByHand settles an open reservation to the typed amount and refuses a settled id', () => {
  const { ledger } = ledgerWith([{ at: '2026-12-13T10:00:00.000Z', day: YESTERDAY, id: 'old', kind: 'dispatch', topic: 'avh', reservedUsd: 0.3 }, turn('a', 0.05)]);
  assert.deepStrictEqual(ledger.settleByHand('old', 0.21, NOW), { at: NOW.toISOString(), day: YESTERDAY, id: 'old', kind: 'turn', topic: 'avh', basis: 'api', usd: 0.21, byHand: true });
  assert.strictEqual(ledger.settleByHand('a', 1, NOW), null);
  assert.deepStrictEqual(ledger.total(), apiOnly({ usd: 0.26, turns: 2, unsettled: 0, unsettledUsd: 0 }));
});

test('a settled cost line carries its tag, tools counted', () => {
  const { ledger } = ledgerWith([]);
  const line = ledger.settle({
    id: 't-1', now: NOW, day: TODAY, topic: 'avh', basis: 'api', model: 'claude-sonnet-5-5',
    result: { costUsd: 0.019038, numRequests: 2, usage: { input_tokens: 1630, cache_read_input_tokens: 5210, cache_creation_input_tokens: 581, output_tokens: 402 } },
    tag: { rev: '3f9a01bc', role: 'project', kind: 'operator', tools: [{ tool: 'board' }, { tool: 'ticket' }] },
  });
  assert.deepStrictEqual(line, {
    at: NOW.toISOString(), day: TODAY, id: 't-1', kind: 'turn', topic: 'avh', basis: 'api', model: 'claude-sonnet-5-5',
    usd: 0.019038, in: 1630, cacheRead: 5210, cacheWrite: 581, out: 402, requests: 2, error: null,
    tag: { rev: '3f9a01bc', role: 'project', kind: 'operator', tools: 2, requests: 2 },
  });
});

test('compare by rev groups two revs and the untagged lines, and days narrows it', () => {
  const { ledger } = ledgerWith([
    { at: '2026-12-13T09:00:00.000Z', day: YESTERDAY, id: 'u1', kind: 'turn', topic: 'avh', usd: 0.2, requests: 5 },
    { at: '2026-12-14T10:30:00.000Z', day: TODAY, id: 'open', kind: 'dispatch', topic: 'avh', reservedUsd: 0.1 },
  ]);
  const settle = (id, usd, tag) => ledger.settle({ id, now: NOW, day: TODAY, topic: 'avh', model: 'm', result: { costUsd: usd, numRequests: tag.requests, usage: {} }, tag: { role: 'project', kind: 'operator', ...tag } });
  settle('a1', 0.01, { rev: 'aaaaaaaa', tools: 1, requests: 1 });
  settle('a2', 0.02, { rev: 'aaaaaaaa', tools: 2, requests: 1 });
  settle('a3', 0.03, { rev: 'aaaaaaaa', tools: 3, requests: 2 });
  settle('a4', 0.10, { rev: 'aaaaaaaa', tools: 4, requests: 3 });
  settle('b1', 0.05, { rev: 'bbbbbbbb', tools: 0, requests: 2 });
  settle('b2', 0.07, { rev: 'bbbbbbbb', tools: 2, requests: 4 });
  const A = { api: { turns: 4, usd: 0.16, medianUsd: 0.025, p90Usd: 0.1, medianTools: 2.5, medianRequests: 1.5 } };
  const B = { api: { turns: 2, usd: 0.12, medianUsd: 0.06, p90Usd: 0.07, medianTools: 1, medianRequests: 3 } };
  assert.deepStrictEqual(ledger.compare({ by: 'rev', now: NOW }), {
    aaaaaaaa: A, bbbbbbbb: B,
    untagged: { api: { turns: 1, usd: 0.2, medianUsd: 0.2, p90Usd: 0.2, medianTools: 0, medianRequests: 5 } },
  });
  assert.deepStrictEqual(ledger.compare({ by: 'rev', days: 1, now: NOW }), { aaaaaaaa: A, bbbbbbbb: B });
  assert.deepStrictEqual(Object.keys(ledger.compare({ by: 'role', now: NOW })), ['project', 'untagged']);
  assert.throws(() => ledger.compare({ by: 'topic', now: NOW }), /by must be one of rev, role, kind/);
});

test('rev is 8 hex characters and moves with one byte of core.md, the catalog rev and each config key', () => {
  const core = '# core\nYou answer from records.\n';
  const config = { model: 'claude-sonnet-5-5', effort: 'medium', seedMaxBytes: 160000, permit: [] };
  const base = rev({ core, config });
  assert.match(base, /^[0-9a-f]{8}$/);
  assert.strictEqual(rev({ core, config, catalogRev: '' }), base);
  const variants = [
    rev({ core: `${core} `, config }),
    rev({ core, config, catalogRev: 'c1' }),
    rev({ core, config: { ...config, model: 'claude-opus-5-5' } }),
    rev({ core, config: { ...config, effort: 'high' } }),
    rev({ core, config: { ...config, seedMaxBytes: 400000 } }),
    rev({ core, config: { ...config, permit: ['avh'] } }),
    rev({ core, config: { ...config, label: 'try-1' } }),
  ];
  assert.deepStrictEqual(variants.filter((v) => v === base), []);
  assert.strictEqual(new Set(variants).size, variants.length);
  assert.strictEqual(rev({ core, config: { ...config, unrelated: 1 } }), base);
});

test('no spend limit: a dispatch on a day already over any figure is reserved, never refused', () => {
  const { ledger } = ledgerWith([turn('a', 1000)]);
  const line = ledger.dispatch({ id: 'x', now: NOW, topic: 'avh', estimateUsd: 5 });
  assert.deepStrictEqual([line.kind, line.reservedUsd, 'refused' in line], ['dispatch', 2000, false]);
  const src = fs.readFileSync(path.join(__dirname, '..', 'operator-assistant-ledger.js'), 'utf8');
  assert.deepStrictEqual(['day-limit', 'dayLimitUsd', 'refused'].filter((s) => src.includes(s)), []);
});

const coldRow = (id, usd, cacheWrite) => turn(id, usd, { cacheWrite, cacheRead: 10 });
const warmRow = (id, usd) => turn(id, usd, { cacheWrite: 10, cacheRead: 50000 });

const ESTIMATE_ROWS = [
  { name: 'cold with no measured turns uses the default rate', rows: [], thread: { bytes: 129000 }, want: { warm: false, bytes: 129000, usd: 0.38, basis: 'default' } },
  { name: 'cold with two cold turns is still the default', rows: [coldRow('a', 0.4, 20000), coldRow('bb', 0.4, 20000)], thread: { bytes: 64500 }, want: { warm: false, bytes: 64500, usd: 0.19, basis: 'default' } },
  { name: 'cold with three cold turns is measured per cache-write token', rows: [coldRow('a', 0.2, 20000), coldRow('bb', 0.3, 30000), coldRow('ccc', 0.5, 50000)], thread: { bytes: 160000 }, want: { warm: false, bytes: 160000, usd: 0.4, basis: 'measured' } },
  { name: 'warm inside the cold limit, same key, default', rows: [], thread: { bytes: 129000, lastTurnAt: '2026-12-14T11:58:00', seedKey: 'k', loadedKey: 'k' }, want: { warm: true, bytes: 129000, usd: 0.01, basis: 'default' } },
  { name: 'warm measured from three warm turns', rows: [warmRow('a', 0.01), warmRow('bb', 0.03), warmRow('ccc', 0.02)], thread: { bytes: 1, lastTurnAt: '2026-12-14T11:58:00', seedKey: 'k', loadedKey: 'k' }, want: { warm: true, bytes: 1, usd: 0.02, basis: 'measured' } },
  { name: 'a changed seed key is cold', rows: [], thread: { bytes: 129000, lastTurnAt: '2026-12-14T11:58:00', seedKey: 'k2', loadedKey: 'k' }, want: { warm: false, bytes: 129000, usd: 0.38, basis: 'default' } },
  { name: 'past the cold limit is cold', rows: [], thread: { bytes: 129000, lastTurnAt: '2026-12-14T11:50:00', seedKey: 'k', loadedKey: 'k' }, want: { warm: false, bytes: 129000, usd: 0.38, basis: 'default' } },
];
for (const row of ESTIMATE_ROWS) {
  test(`estimate: ${row.name}`, () => {
    const { ledger } = ledgerWith(row.rows);
    assert.deepStrictEqual(createEstimate({ ledger }).estimate(row.thread, NOW), row.want);
  });
}

test('the estimate line reads warm or cold with the bytes it loads', () => {
  assert.strictEqual(estimateLine({ warm: true, bytes: 129000, usd: 0.01, basis: 'default' }), 'next: warm, about 0.01');
  assert.strictEqual(estimateLine({ warm: false, bytes: 129000, usd: 0.38, basis: 'default' }), 'next: cold, loads 129 KB, about 0.38');
});

test('settleByHand settles a turn recorded as cost unknown, and it then no longer counts as unsettled', () => {
  const { ledger } = ledgerWith([turn('u', null, { cost: 'unknown', reservedUsd: 0.3 })]);
  assert.deepStrictEqual(ledger.total(), apiOnly({ usd: 0, turns: 1, unsettled: 1, unsettledUsd: 0.3 }));
  assert.deepStrictEqual(ledger.settleByHand('u', 0.4, NOW), { at: NOW.toISOString(), day: TODAY, id: 'u', kind: 'turn', topic: 'avh', basis: 'api', usd: 0.4, byHand: true });
  assert.deepStrictEqual(ledger.total(), apiOnly({ usd: 0.4, turns: 1, unsettled: 0, unsettledUsd: 0 }));
});

const MIXED = () => {
  const { dir, ledger } = ledgerWith([
    { at: '2026-12-01T09:00:00.000Z', day: '2026-12-01', id: 'old', kind: 'turn', topic: 'avh', usd: 0.5, requests: 1 },
    { at: '2026-11-30T09:00:00.000Z', day: '2026-11-30', id: 'nov', kind: 'turn', topic: 'avh', usd: 7, requests: 1 },
  ]);
  const settle = (id, basis, usd) => ledger.settle({ id, now: NOW, day: TODAY, topic: 'avh', model: 'm', basis, result: { costUsd: usd, numRequests: 1, usage: {} }, tag: { rev: 'r', role: 'project', kind: 'operator', tools: 0, requests: 1 } });
  settle('a1', 'api', 0.1);
  settle('p1', 'plan', 0.02);
  settle('p2', 'plan', 0.04);
  settle('c1', 'plan-credits', 0.3);
  ledger.dispatch({ id: 'p3', now: NOW, topic: 'avh', basis: 'plan' });
  return { dir, ledger };
};

test('each basis has its own sums: plan and credits rows never add to the billed dollars, and a row without a basis is billed', () => {
  const { ledger } = MIXED();
  const plan = { usd: 0.06, turns: 3, unsettled: 1, unsettledUsd: 0.1 };
  const credits = { usd: 0.3, turns: 1, unsettled: 0, unsettledUsd: 0 };
  assert.deepStrictEqual(ledger.day(TODAY), { api: { usd: 0.1, turns: 1, unsettled: 0, unsettledUsd: 0 }, plan, 'plan-credits': credits });
  assert.deepStrictEqual(ledger.month('2026-12'), { api: { usd: 0.6, turns: 2, unsettled: 0, unsettledUsd: 0 }, plan, 'plan-credits': credits });
  assert.deepStrictEqual(ledger.total(), { api: { usd: 7.6, turns: 3, unsettled: 0, unsettledUsd: 0 }, plan, 'plan-credits': credits });
});

test('compare keeps the bases of one group apart', () => {
  const { ledger } = MIXED();
  const row = (turns, usd, medianUsd, p90Usd) => ({ turns, usd, medianUsd, p90Usd, medianTools: 0, medianRequests: 1 });
  assert.deepStrictEqual(ledger.compare({ by: 'role', now: NOW }), {
    project: { api: row(1, 0.1, 0.1, 0.1), plan: row(2, 0.06, 0.03, 0.04), 'plan-credits': row(1, 0.3, 0.3, 0.3) },
    untagged: { api: row(2, 7.5, 3.75, 7) },
  });
});

test('every row written carries its basis, a hand settlement keeps the open row\'s, and a reserve is sized from its own basis', () => {
  const { ledger } = ledgerWith([turn('a', 1), turn('bb', 0.2, { basis: 'plan' })]);
  assert.deepStrictEqual([ledger.reservation(0), ledger.reservation(0, 'plan'), ledger.reservation(0, 'plan-credits')], [2, 0.4, 0.1]);
  const open = ledger.dispatch({ id: 'x', now: NOW, topic: 'avh', basis: 'plan' });
  assert.deepStrictEqual([open.basis, open.reservedUsd, ledger.settleByHand('x', 0.1, NOW).basis], ['plan', 0.4, 'plan']);
  assert.strictEqual(ledger.dispatch({ id: 'y', now: NOW, topic: 'router' }).basis, 'api');
  assert.strictEqual(ledger.settle({ id: 'y', now: NOW, day: TODAY, topic: 'router', model: 'm', result: null }).basis, 'api');
});

test('the next-turn estimate is measured from billed turns only', () => {
  const plan = (id) => warmRow(id, 5);
  const { ledger } = ledgerWith([warmRow('a', 0.01), warmRow('bb', 0.03), warmRow('ccc', 0.02), ...['dddd', 'eeeee', 'ffffff', 'ggggggg'].map((id) => ({ ...plan(id), basis: 'plan' }))]);
  assert.strictEqual(createEstimate({ ledger }).estimate({ bytes: 1, lastTurnAt: '2026-12-14T11:58:00', seedKey: 'k', loadedKey: 'k' }, NOW).usd, 0.02);
});
