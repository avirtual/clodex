'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { scanVerdict } = require('../tickets-store');

const STANDARD_TAIL = '\n- **MUST-FIX**: (none)\n- **NITS**:\n- rename `x` to `count`\n- **CHECKED**: read the diff, traced both callers\n';

const ROWS = [
  {
    name: 'audit: a MUST-FIX list under a markdown heading',
    text: '**VERDICT**: ACCEPT\n\n## MUST-FIX\n- a.js:1 the guard is inverted\n\n## NITS\n- none\n',
    verdict: null, stoppedLine: 3, why: /MUST-FIX section under the ACCEPT holds an item/,
  },
  {
    name: 'audit: MUST-FIXES: with a colon',
    text: 'VERDICT: ACCEPT\nMUST-FIXES:\n- b.js:2 the lock is never released\nNITS: none\n',
    verdict: null, stoppedLine: 2, why: /MUST-FIXES section/,
  },
  {
    name: 'audit: a bare BLOCKING heading',
    text: 'VERDICT: ACCEPT\n\nBLOCKING\n- c.js:3 writes before the check\n\nCHECKED: ran it\n',
    verdict: null, stoppedLine: 3, why: /BLOCKING section/,
  },
  {
    name: 'audit: ACCEPT once …',
    text: 'VERDICT: ACCEPT once the nit at a.js:1 is fixed\nMUST-FIX: (none)\nNITS: a.js:1 rename\n',
    verdict: null, stoppedLine: 1, why: /conditional \("once"/,
  },
  {
    name: 'audit: ACCEPT if …, otherwise REWORK',
    text: '- **VERDICT**: ACCEPT if a.js:1 is fixed first, otherwise REWORK\n- **MUST-FIX**: (none)\n',
    verdict: null, stoppedLine: 1, why: /conditional \("if"/,
  },
  {
    name: 'a condition placed after a file name is still in the ACCEPT`s clause',
    text: 'VERDICT: ACCEPT for tickets-store.js once the notice is fixed\nMUST-FIX: (none)\n',
    verdict: null, stoppedLine: 1, why: /conditional \("once"/,
  },
  {
    name: 'a file:line anchor before the condition does not end the clause',
    text: '- **VERDICT**: ACCEPT — a.js:1 must be fixed first, otherwise REWORK\n- **MUST-FIX**: (none)\n',
    verdict: null, stoppedLine: 1, why: /conditional \("otherwise"/,
  },
  {
    name: 'bold MUST-FIXES heading with an inline item',
    text: 'VERDICT: ACCEPT\n**MUST-FIXES:** d.js:4 drops the error\n**NITS**: none\n',
    verdict: null, stoppedLine: 2, why: /MUST-FIXES section/,
  },
  {
    name: 'BLOCKERS heading, lower case, bold with a colon outside',
    text: 'VERDICT: ACCEPT\n\n**Blockers**:\n1. e.js:5 off by one\n',
    verdict: null, stoppedLine: 3, why: /BLOCKERS section/,
  },
  {
    name: 'REQUIRED heading with a colon',
    text: 'VERDICT: ACCEPT\nRequired:\n- f.js:6 add the test\n',
    verdict: null, stoppedLine: 2, why: /REQUIRED section/,
  },
  {
    name: 'MUST FIX with a space, under a hash heading',
    text: 'VERDICT: ACCEPT\n### Must fix\n- g.js:7 wrong default\n',
    verdict: null, stoppedLine: 2, why: /MUST-FIX section/,
  },
  ...[
    ['when', '- **VERDICT**: ACCEPT — both pins now go red when the guarded code is removed, the new behavioural test measures the gate itself, and the swept conversions preserve operand order.'],
    ['once', '- **VERDICT**: ACCEPT — code is byte-identical, both source-shape pins hold with margin intact, and every constraint the spec named as must-survive is still stated exactly once.'],
    ['if', '- **VERDICT**: ACCEPT — both round-1 MUST-FIXes are genuinely fixed, the fixes are pinned by tests that would red if reverted, and the spec\'s non-negotiable (the false "dirty tree ⇒ merged arm removes nothing" claim stays forbidden) holds in every dress I could construct.'],
    ['once', '- **VERDICT**: ACCEPT — the narrowing is correct, the retire path\'s constraint is honoured, write-once is intact, and the collision subject genuinely discriminates (it fails against the unfixed lookup in both directions).'],
    ['once', '- **VERDICT**: ACCEPT — the cadence split (log every run, inbox once per newly-withheld shipped hash) is implemented as adjudicated, the seven new tests each pin a distinct behaviour and none passes vacuously, and both hard constraints (live reviewer template, `NODE_TEST_CONTEXT` guard) are untouched. NITs below are non-blocking.'],
    ['pending', '- **VERDICT**: ACCEPT — the widened `pending` clear, the `blur` repaint and the `{refresh, render}` stub are all correct, and neither round-2 closure regressed. The residual issues are transient display warts that self-heal, not broken invariants.'],
    ['once', '- **VERDICT**: ACCEPT — round-1\'s MUST-FIX is genuinely fixed at the root (the record is resolved once and supplies both the flavor *and* the target), the fix is pinned by a test that actually bites, and all four nits were taken without opening a new hole. Four non-blocking items below.'],
    ['if', '- **VERDICT**: ACCEPT — the three round-3 nits are genuinely closed in the tree (regex now requires the slash on its optional segment, the headerless-diff guard exists and is conditioned on non-empty text, the `${MERGE_TARGET_BRANCH}` in the `//` comment is spelled `master`), each fix is pinned by a subject that would go red if the fix were reverted, the fenced ground is byte-untouched, and none of the three fixes opened a new blocking hole.'],
  ].map(([word, line], i) => ({
    name: `known stop ${i + 1}: a dash-joined justification keeps the ACCEPT's clause open ("${word}")`,
    text: `${line}${STANDARD_TAIL}`,
    verdict: null, stoppedLine: 1, why: /conditional/,
  })),
  ...[
    '- **VERDICT**: ACCEPT. The work meets the spec. Every security pin holds in the code and is backed by a test that would fail if the guarded line were removed.',
    '**VERDICT**: ACCEPT. All five spec items are implemented. I found no path that asks another turn after a stop.',
    '- **VERDICT**: ACCEPT. Every wait the diff touched now has a bound well under the 120s per-test timeout. When one runs out, the test fails with a message naming the wait.',
  ].map((line, i) => ({
    name: `summary sentence ${i + 1}: a condition word after the ACCEPT's own sentence ends is prose`,
    text: `${line}${STANDARD_TAIL}`,
    verdict: 'ACCEPT', stoppedLine: null,
  })),
  {
    name: 'the standard ACCEPT: empty MUST-FIX, a NITS list',
    text: `- **VERDICT**: ACCEPT${STANDARD_TAIL}`,
    verdict: 'ACCEPT', stoppedLine: null,
  },
  {
    name: 'a markdown MUST-FIX heading whose body is a placeholder',
    text: 'VERDICT: ACCEPT\n\n## MUST-FIX\n(none)\n\n## NITS\n- rename `x`\n',
    verdict: 'ACCEPT', stoppedLine: null,
  },
  {
    name: 'BLOCKING: none',
    text: 'VERDICT: ACCEPT\nBLOCKING: none\nNITS: none\n',
    verdict: 'ACCEPT', stoppedLine: null,
  },
  {
    name: 'a REWORK with its MUST-FIX list reads as before',
    text: '- **VERDICT**: REWORK\n- **MUST-FIX**:\n- a.js:1 the guard is inverted\n- **NITS**: none\n',
    verdict: 'REWORK', stoppedLine: null,
  },
  {
    name: 'a REWORK under a markdown MUST-FIX heading reads as before',
    text: 'VERDICT: REWORK\n## MUST-FIX\n- a.js:1 the guard is inverted\n',
    verdict: 'REWORK', stoppedLine: null,
  },
  {
    name: 'MUST-FIX and BLOCKING inside a code fence are not headings',
    text: `- **VERDICT**: ACCEPT${STANDARD_TAIL}\n\`\`\`\n## MUST-FIX\n- not a real item\nBLOCKING:\n- nor this\n\`\`\`\n`,
    verdict: 'ACCEPT', stoppedLine: null,
  },
  {
    name: 'MUST-FIX, BLOCKING and REQUIRED inside a nit sentence are not headings',
    text: '- **VERDICT**: ACCEPT\n- **MUST-FIX**: (none)\n- **NITS**:\n- the docs call the MUST-FIX list "blocking"; nothing REQUIRED here, and BLOCKING a second save is the point\n- Required reading for the next hand: docs/teams.md\n',
    verdict: 'ACCEPT', stoppedLine: null,
  },
  {
    name: 'a quoted earlier verdict with a conditional ACCEPT does not stop the reviewer`s own',
    text: `> VERDICT: ACCEPT once the nit is fixed\n\n- **VERDICT**: ACCEPT${STANDARD_TAIL}`,
    verdict: 'ACCEPT', stoppedLine: null,
  },
];

for (const row of ROWS) {
  test(`clean ACCEPT table: ${row.name}`, () => {
    const scan = scanVerdict(row.text);
    assert.strictEqual(scan.verdict, row.verdict);
    if (row.stoppedLine == null) {
      assert.strictEqual(scan.stopped, null);
    } else {
      assert.ok(scan.stopped, 'ENTER: the scan names the line that stopped it');
      assert.strictEqual(scan.stopped.line, row.stoppedLine);
      assert.strictEqual(scan.stopped.text, row.text.split('\n')[row.stoppedLine - 1].trim());
      assert.match(scan.stopped.why, row.why);
    }
  });
}

test('a line that is only markers under an ACCEPT does not stall the verdict path', () => {
  const evil = `VERDICT: ACCEPT\n${'#'.repeat(60)}\n${'# - * 1. '.repeat(30)}\n`;
  assert.ok(/\n#{60}\n/.test(evil), 'ENTER: the subject carries the long hash run outside a fence');
  const t0 = Date.now();
  const scan = scanVerdict(evil);
  const ms = Date.now() - t0;
  assert.strictEqual(scan.verdict, 'ACCEPT');
  assert.strictEqual(scan.stopped, null);
  assert.ok(ms < 500, `scanVerdict took ${ms}ms on a 60-hash line`);
});
