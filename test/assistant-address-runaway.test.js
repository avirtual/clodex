'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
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
  assert.strictEqual(inChild({ fn: 'forbidsSend', sentence: "The login page in project or-tools don't ask the lead", leads }).answer, true);
});

test('forbidsSend ends with teams team and -x at 40 repeats of team team or-x', () => {
  const leads = [{ node: '', team: 'team', seat: null }, { node: '', team: '-x', seat: null }];
  assert.strictEqual(inChild({ fn: 'forbidsSend', sentence: sentenceOf('team team or-x', 40), leads }).answer, true);
});

test('the child helper started with no call does nothing, as when a full run sweeps it up', () => {
  const run = spawnSync(process.execPath, [require.resolve('./helpers/address-child')], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.deepStrictEqual({ status: run.status, stdout: run.stdout, stderr: run.stderr }, { status: 0, stdout: '', stderr: '' });
});
