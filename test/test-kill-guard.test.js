'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const EXEMPT = new Set(['test/lib/kill-pid.js', 'test/sigkill-pid-census.test.js']);
const UNGUARDED = /process\.kill\((?:Number\(|parseInt\(|\+)/;

function testFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testFiles(full));
    else if (/\.[cm]?js$/.test(entry.name)) out.push(path.relative(ROOT, full).split(path.sep).join('/'));
  }
  return out;
}

test('no test file signals a pid parsed inline; parsed pids go through test/lib/kill-pid.js', () => {
  const scanned = testFiles(path.join(ROOT, 'test'));
  for (const f of ['test/suite-run-ledger.test.js', 'test/cloud-review.test.js', 'test/sandbox-image.test.js']) {
    assert.ok(scanned.includes(f), `ENTER: the scan covered ${f}`);
  }
  const offenders = [];
  for (const f of scanned) {
    if (EXEMPT.has(f)) continue;
    fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').forEach((line, i) => {
      if (UNGUARDED.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepStrictEqual(offenders, [], 'signal a pid read from a file, listing or record with killPid/killGroup from test/lib/kill-pid.js');
});
