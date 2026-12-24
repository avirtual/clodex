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
