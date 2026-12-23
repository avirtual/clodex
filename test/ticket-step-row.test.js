'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { paintTicketStep } = require('../renderer/lib/ticket-step-row');

const NOW = 1_800_000_000_000;
const row = () => {
  const line = { textContent: '', dataset: {} };
  return { line, dataset: {}, querySelector: (sel) => (sel === '.session-loop' ? line : null) };
};

for (const [step, loop, text] of [
  [{ code: 'working', text: 'working', since: null }, 'working', 'working'],
  [{ code: 'rework', text: 'rework, round 2', since: null }, 'working', 'rework, round 2'],
  [{ code: 'suite-wait', text: 'checking: waiting for the suite, 2 runs ahead (1m)', since: NOW - 11 * 60000 }, 'waiting', 'checking: waiting for the suite, 2 runs ahead (11m)'],
  [{ code: 'review', text: 'in review, round 2 (0s)', since: NOW - 3 * 60000 }, 'waiting', 'in review, round 2 (3m)'],
  [{ code: 'stopped', text: 'stopped: needs the lead (verify: suite)', since: null }, 'stopped', 'stopped: needs the lead (verify: suite)'],
  [{ code: 'merge-unverified', text: 'merge not verified: run cut short', since: null }, 'stopped', 'merge not verified: run cut short'],
]) {
  test(`a seat row at "${step.code}" is marked ${loop} and reads "${text}"`, () => {
    const el = row();
    paintTicketStep(el, step, NOW);
    assert.deepStrictEqual([el.dataset.loop, el.line.textContent], [loop, text]);
    assert.ok(el.line.dataset.tip.startsWith(`${text}\n`));
  });
}

test('a seat with no ticket step goes back to a plain row', () => {
  const el = row();
  paintTicketStep(el, { code: 'working', text: 'working', since: null }, NOW);
  assert.strictEqual(el.dataset.loop, 'working', 'ENTER: the row was marked');
  paintTicketStep(el, null, NOW);
  assert.deepStrictEqual([el.dataset, el.line.textContent, el.line.dataset], [{}, '', {}]);
});
