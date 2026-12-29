'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { inChild } = require('./helpers/address-child');

const sentenceOf = (pair, n) => `What is going on in ${Array(n).fill(pair).join(', ')} x don't ask the lead`;

const ROWS = [
  { team: 'team', seat: null, pair: 'team team', want: true },
  { team: 'kites', seat: 'team', pair: 'team team', want: true },
  { team: 'Team', seat: null, pair: 'team team', want: true },
  { team: 'kites', seat: 'PROJECT', pair: 'project project', want: true },
];

for (const { team, seat, pair, want } of ROWS) {
  for (const n of [40, 400]) {
    test(`forbidsSend ends with team ${team} and lead seat ${seat} at ${n} repeats of ${pair}`, (t) => {
      const { answer, ms } = inChild({ fn: 'forbidsSend', sentence: sentenceOf(pair, n), leads: [{ node: '', team, seat }] });
      t.diagnostic(`row ${team}/${seat}/${n}: ${ms.toFixed(1)} ms`);
      assert.strictEqual(answer, want);
    });
  }
}

for (const n of [40, 400]) {
  test(`askOf ends with team team at ${n} repeats of team team`, (t) => {
    const { answer, ms } = inChild({ fn: 'askOf', args: { type: 'state', ticket: 't1' }, sentence: sentenceOf('team team', n), leads: [{ node: '', team: 'team', seat: null }] });
    t.diagnostic(`row askOf team/null/${n}: ${ms.toFixed(1)} ms`);
    assert.deepStrictEqual(answer, { error: 'the operator\'s message says not to ask or send; nothing was asked', gated: true });
  });
}

test('a team called or-tools after the noun project is still read as a place when a team is called project', () => {
  const leads = [{ node: '', team: 'project', seat: null }, { node: '', team: 'or-tools', seat: null }];
  assert.strictEqual(inChild({ fn: 'forbidsSend', sentence: "Look at the tickets in project or-tools don't ask the lead", leads }).answer, true);
});
