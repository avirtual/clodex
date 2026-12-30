'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const LEAD = path.join(__dirname, '..', 'resources', 'library', 'prompts', 'system', 'clodex-team-lead.md');

function read() {
  return fs.readFileSync(LEAD, 'utf-8').replace(/\s+/g, ' ');
}

const PINS = [
  ['G3 REWORK verdict auto-rejects', 'A REWORK verdict rejects the ticket itself'],
  ['C12 only worktree hands commit', 'A worktree hand commits'],
  ['G6 append reach is per template', 'whose template lists the append'],
  ['C7 shout list defers to the harness', 'blocked permission dialog is one such case'],
];

for (const [name, needle] of PINS) {
  test(`lead prompt ruling ${name}`, () => {
    assert.ok(read().includes(needle), `missing: ${needle}`);
  });
}

test('lead prompt no longer says every hand commits', () => {
  assert.ok(!read().includes('The hand commits to its own branch'));
});

const LEAD_PROMPTS = [
  LEAD,
  path.join(__dirname, '..', 'resources', 'library', 'kits', 'clodex', 'prompts', 'system', 'clodex-team-lead.md'),
  path.join(__dirname, '..', 'resources', 'library', 'kits', 'default', 'prompts', 'system', 'lead.md'),
];

for (const file of LEAD_PROMPTS) {
  test(`lead prompt ${path.relative(path.join(__dirname, '..'), file)} defers the per-ticket reminder to the loop's ticket watch`, () => {
    const text = fs.readFileSync(file, 'utf-8').replace(/\s+/g, ' ');
    assert.ok(text.includes('ticket watch'), 'missing: ticket watch');
    assert.ok(!text.includes('set a self-reminder'), 'still tells the lead to set a self-reminder');
  });

  test(`lead prompt ${path.relative(path.join(__dirname, '..'), file)} lists the MERGE FAILED steps without unverified`, () => {
    const text = fs.readFileSync(file, 'utf-8').replace(/\s+/g, ' ');
    const from = text.indexOf('`!! MERGE FAILED` keeps tree and branch');
    const to = text.indexOf('The teardown matrix is in Clodex', from);
    assert.ok(from >= 0 && to > from, 'ENTER: the MERGE FAILED clause is there');
    assert.strictEqual(text.slice(from, to).trim(), '`!! MERGE FAILED` keeps tree and branch (unless it has 0 commits past the fork point) and clears the mark, '
      + 'so a second accept would tear down normally — act on the failing step first: `suite` — confirm the trunk still has the merge; '
      + '`unexpected` — the escalation says whether it merged; any other step merged nothing, so an ancestor branch was merged by hand.');
  });

  test(`lead prompt ${path.relative(path.join(__dirname, '..'), file)} says what each merge mark on the board owes`, () => {
    const text = fs.readFileSync(file, 'utf-8').replace(/\s+/g, ' ');
    assert.ok(text.includes('`merge unverified: <cause>`: the merge is kept and holds its branch — `task verify <id>` or `task unhold <id> <reason>`; '
      + 'never accept again, never revert by hand without reading the cause. '
      + '`merge verifying`, `merge waiting on <id>` (starts by itself) and a closed `flaky first run` owe nothing. '
      + 'Lines under the board name each held branch and who ends the hold.'));
  });

  test(`lead prompt ${path.relative(path.join(__dirname, '..'), file)} lists verify on a landed merge and unhold`, () => {
    const text = fs.readFileSync(file, 'utf-8').replace(/\s+/g, ' ');
    assert.ok(text.includes('`[agent:task verify <id>]` — retries the box for a ticket held at `verify: box`, or re-tests the trunk under an `unverified` merge.'));
    assert.ok(text.includes('`[agent:task unhold <id>]` + the reason — ends that hold untested. - `[agent:task retry <id>]` — re-runs the step when its escalation notice offers it, '
      + 'or forces one review of a ticket held at `review: rework-unchanged`. - `[agent:task accept <id>]`'));
    assert.ok(text.includes('re-tests the trunk under an `unverified` merge. - `[agent:task verify <id> home]` + the reason — the same on the home suite.'));
  });
}
