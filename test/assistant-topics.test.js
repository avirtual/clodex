'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { mkTmpRoot } = require('./lib/tmp-roots');
const topics = require('../operator-assistant-topics.js');

const CARD = { text: '=== cards/avh.md\n# avh\nbody one\n', sha: 'sha-one' };
const CARD2 = { text: '=== cards/avh.md\n# avh\nbody two\n', sha: 'sha-two' };
const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const MIN = 60000;

const SEED_USER = '[host] Start of thread `avh`. The scope card follows. It is derived from records and is never authoritative.\n\n=== cards/avh.md\n# avh\nbody one\n';
const SEED_ASSISTANT = 'Card for avh received. Ready for dispatches.';

function exchange(n, size = 0) {
  return [
    { role: 'user', content: `[operator] question ${n}${'q'.repeat(size)}` },
    { role: 'assistant', content: `answer ${n}` },
  ];
}

function topicWith(n, { agoMs = 10 * MIN, tokens = 7421, cardSha = 'sha-one', size = 0, rebuilt = null } = {}) {
  const messages = [...topics.seed('avh', CARD.text)];
  for (let i = 1; i <= n; i++) messages.push(...exchange(i, size));
  return { v: 1, scope: 'avh', lastTurnAt: new Date(NOW - agoMs).toISOString(), lastPromptTokens: tokens, cardSha, rebuilt, messages };
}

function tmpDir() {
  return mkTmpRoot('assistant-topics-');
}

test('seed is the two stage 2 messages, byte for byte', () => {
  assert.deepStrictEqual(topics.seed('avh', CARD.text), [
    { role: 'user', content: SEED_USER },
    { role: 'assistant', content: SEED_ASSISTANT },
  ]);
});

test('defaults are the plan values', () => {
  assert.deepStrictEqual(
    [topics.COLD_AFTER_MS, topics.CUT_AT_TOKENS, topics.CARRY_PAIRS, topics.CARRY_MAX_BYTES],
    [3300000, 20000, 3, 12288],
  );
});

test('a topic with no history is built from the seed', () => {
  const p = topics.prepare(topics.fresh('avh'), { now: NOW, card: CARD });
  assert.deepStrictEqual(p, {
    messages: [{ role: 'user', content: SEED_USER }, { role: 'assistant', content: SEED_ASSISTANT }],
    notice: null,
    rebuilt: { at: '2026-12-14T10:00:00.000Z', reason: 'first', dropped: 0 },
  });
});

test('a 59-minute-old topic rebuilds and a 10-minute-old one does not', () => {
  const cold = topics.prepare(topicWith(2, { agoMs: 59 * MIN }), { now: NOW, card: CARD });
  assert.deepStrictEqual(cold.rebuilt, { at: '2026-12-14T10:00:00.000Z', reason: 'cold', dropped: 0 });
  const warmTopic = topicWith(2, { agoMs: 10 * MIN });
  const warm = topics.prepare(warmTopic, { now: NOW, card: CARD });
  assert.strictEqual(warm.rebuilt, null);
  assert.strictEqual(warm.notice, null);
  assert.strictEqual(warm.messages, warmTopic.messages);
});

test('a history past the seed of 60001 bytes rebuilds and of 60000 does not, whatever the last prompt cost', () => {
  assert.strictEqual(topics.prepare(topicWith(1, { size: 59972, tokens: 0 }), { now: NOW, card: CARD }).rebuilt.reason, 'size');
  assert.strictEqual(topics.prepare(topicWith(1, { size: 59971, tokens: 400000 }), { now: NOW, card: CARD }).rebuilt, null);
});

test('a rebuild carries whole exchanges and says how many it dropped', () => {
  const p = topics.prepare(topicWith(5, { agoMs: 59 * MIN, size: 100 }), { now: NOW, card: CARD, carryMaxBytes: 300 });
  assert.deepStrictEqual(p.messages, [
    { role: 'user', content: SEED_USER },
    { role: 'assistant', content: SEED_ASSISTANT },
    { role: 'user', content: `[host notice] 3 earlier exchanges of this thread are not shown to you; the operator's log holds them.\n\n[operator] question 4${'q'.repeat(100)}` },
    { role: 'assistant', content: 'answer 4' },
    { role: 'user', content: `[operator] question 5${'q'.repeat(100)}` },
    { role: 'assistant', content: 'answer 5' },
  ]);
  assert.deepStrictEqual(p.rebuilt, { at: '2026-12-14T10:00:00.000Z', reason: 'cold', dropped: 3 });
});

test('a rebuild that drops nothing adds no notice', () => {
  const p = topics.prepare(topicWith(2, { agoMs: 59 * MIN }), { now: NOW, card: CARD });
  assert.deepStrictEqual(p.messages.slice(2), [...exchange(1), ...exchange(2)]);
});

test('a second rebuild counts every hidden exchange and does not repeat the notice', () => {
  const first = topics.prepare(topicWith(5, { agoMs: 59 * MIN }), { now: NOW, card: CARD });
  assert.strictEqual(first.rebuilt.dropped, 2);
  const again = {
    v: 1, scope: 'avh', lastTurnAt: new Date(NOW - 59 * MIN).toISOString(), lastPromptTokens: 100,
    cardSha: 'sha-one', rebuilt: first.rebuilt, messages: [...first.messages, ...exchange(6)],
  };
  const second = topics.prepare(again, { now: NOW, card: CARD });
  assert.strictEqual(second.rebuilt.dropped, 3);
  assert.strictEqual(second.messages[2].content, "[host notice] 3 earlier exchanges of this thread are not shown to you; the operator's log holds them.\n\n[operator] question 4");
  assert.strictEqual(second.messages[4].content, '[operator] question 5');
  const same = topics.prepare({ ...again, messages: first.messages }, { now: NOW, card: CARD });
  assert.strictEqual(same.rebuilt.dropped, 2);
  assert.strictEqual(same.messages[2].content, "[host notice] 2 earlier exchanges of this thread are not shown to you; the operator's log holds them.\n\n[operator] question 3");
});

test('a topic exactly 55 minutes old is cold', () => {
  assert.strictEqual(topics.prepare(topicWith(1, { agoMs: 55 * MIN }), { now: NOW, card: CARD }).rebuilt.reason, 'cold');
  assert.strictEqual(topics.prepare(topicWith(1, { agoMs: 55 * MIN - 1 }), { now: NOW, card: CARD }).rebuilt, null);
});

test('a rebuild does not carry a stored card notice', () => {
  const t = topicWith(1, { agoMs: 59 * MIN });
  t.messages.push(
    { role: 'user', content: '[host notice] The avh card was rebuilt from the records; this card replaces the one at the start of this thread.\n\n=== cards/avh.md\n# avh\nbody two\n[end of host notice]\n\n[operator] q' },
    { role: 'assistant', content: 'a' },
  );
  const p = topics.prepare(t, { now: NOW, card: CARD });
  assert.strictEqual(p.messages[0].content, SEED_USER);
  assert.strictEqual(p.messages[4].content, '[operator] q');
  assert.ok(!p.messages.some((m) => m.content.includes('body two')));
});

test('a rebuild that carries nothing hands the dropped count over as the notice', () => {
  const p = topics.prepare(topicWith(2, { agoMs: 59 * MIN, size: 20000 }), { now: NOW, card: CARD });
  assert.deepStrictEqual(p.messages, [{ role: 'user', content: SEED_USER }, { role: 'assistant', content: SEED_ASSISTANT }]);
  assert.strictEqual(p.notice, "[host notice] 2 earlier exchanges of this thread are not shown to you; the operator's log holds them.\n\n");
  assert.strictEqual(p.rebuilt.dropped, 2);
});

test('a changed card on a warm topic gives the host notice and keeps the messages', () => {
  const t = topicWith(2);
  const before = structuredClone(t.messages);
  const p = topics.prepare(t, { now: NOW, card: CARD2 });
  assert.strictEqual(p.notice, '[host notice] The avh card was rebuilt from the records; this card replaces the one at the start of this thread.\n\n=== cards/avh.md\n# avh\nbody two\n[end of host notice]\n\n');
  assert.strictEqual(p.rebuilt, null);
  assert.deepStrictEqual(p.messages, before);
});

test('commit then load round-trips to an equal object', () => {
  const dir = tmpDir();
  try {
    const t = topics.load('avh', { dir });
    assert.deepStrictEqual(t, topics.fresh('avh'));
    const prepared = topics.prepare(t, { now: NOW, card: CARD });
    const usage = { input_tokens: 21, cache_read_input_tokens: 7000, cache_creation_input_tokens: 400, output_tokens: 99 };
    const saved = topics.commit(t, { prepared, kept: '[operator] hi', reply: 'hello', usage, now: NOW, cardSha: CARD.sha, dir });
    assert.deepStrictEqual(saved, {
      v: 1, scope: 'avh', lastTurnAt: '2026-12-14T10:00:00.000Z', lastPromptTokens: 7421, cardSha: 'sha-one',
      rebuilt: { at: '2026-12-14T10:00:00.000Z', reason: 'first', dropped: 0 },
      messages: [
        { role: 'user', content: SEED_USER },
        { role: 'assistant', content: SEED_ASSISTANT },
        { role: 'user', content: '[operator] hi' },
        { role: 'assistant', content: 'hello' },
      ],
    });
    assert.deepStrictEqual(topics.load('avh', { dir }), saved);
    assert.deepStrictEqual(fs.readdirSync(dir), ['avh.json']);
    const warm = topics.prepare(saved, { now: NOW + MIN, card: CARD });
    const next = topics.commit(saved, { prepared: warm, kept: '[operator] again', reply: 'yes', usage: { input_tokens: 5 }, now: NOW + MIN, cardSha: CARD.sha, dir });
    assert.strictEqual(next.messages.length, 6);
    assert.deepStrictEqual(next.rebuilt, saved.rebuilt);
    assert.deepStrictEqual(topics.load('avh', { dir }), next);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('save refuses a messages array set_messages would not take', () => {
  const dir = tmpDir();
  try {
    const bad = { ...topics.fresh('avh'), messages: [{ role: 'assistant', content: 'x' }, { role: 'user', content: 'y' }] };
    assert.throws(() => topics.save(bad, { dir }), /message 0/);
    const odd = { ...topics.fresh('avh'), messages: [{ role: 'user', content: 'x' }] };
    assert.throws(() => topics.save(odd, { dir }), /end with an assistant/);
    assert.throws(() => topics.load('..', { dir }), /bad scope/);
    assert.throws(() => topics.commit(topics.fresh('avh'), { kept: 'k', reply: 'r', usage: {}, now: NOW, cardSha: 's', dir }), /result of prepare/);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a thread gets its marker once: it is on disk before any turn succeeds, commit keeps it, and a thread with no exchanges is not written for it', () => {
  const dir = mkTmpRoot('assistant-topics-marker-');
  const mints = ['00112233445566aa', 'ffffffffffffffff'];
  const mint = () => mints.shift();
  assert.strictEqual(topics.marked(topics.load('avh', { dir }), { dir, mint: () => '0123456789abcdef' }).marker, '0123456789abcdef');
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  topics.save(topicWith(2), { dir });
  topics.marked(topics.load('avh', { dir }), { dir, mint });
  const again = topics.marked(topics.load('avh', { dir }), { dir, mint });
  assert.deepStrictEqual([again, mints.length], [{ ...topicWith(2), marker: '00112233445566aa' }, 1]);
  const prepared = topics.prepare(again, { now: NOW, card: CARD });
  topics.commit(again, { prepared, kept: 'q', reply: 'a', usage: {}, now: NOW, cardSha: 'sha-one', dir });
  assert.strictEqual(topics.load('avh', { dir }).marker, '00112233445566aa');
});
