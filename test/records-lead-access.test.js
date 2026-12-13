'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { buildCredentialSandbox } = require('../credential-sandbox');
const { mkTmpRoot } = require('./lib/tmp-roots');

const WHY = 'the lead-access fact changed; update section 1 of the records trust claim in docs/records.md before changing this test';

function registry(dirs) {
  const reg = mkTmpRoot('records-access-');
  for (const d of dirs) fs.mkdirSync(path.join(reg, d));
  return reg;
}

const under = (p, dir) => p === dir || p.startsWith(dir + path.sep);

test('FACT: a protected seat may read the store and the ledger, may not write them once they exist, and an unprotected seat gets no sandbox at all', () => {
  const reg = registry(['memory', 'origin', 'projects']);
  const fsBlock = buildCredentialSandbox({ registryDir: reg, list: [] }).sandbox.filesystem;
  const memory = path.join(reg, 'memory');
  const origin = path.join(reg, 'origin');
  assert.ok(fsBlock.denyWrite.includes(memory), WHY);
  assert.ok(fsBlock.denyWrite.includes(origin), WHY);
  assert.ok(!fsBlock.denyRead.some((p) => under(p, memory) || under(p, origin)), WHY);
  assert.ok(!fsBlock.denyWrite.includes(path.join(reg, 'projects')), WHY);

  const late = registry(['origin', 'projects']);
  const lateBlock = buildCredentialSandbox({ registryDir: late, list: [] }).sandbox.filesystem;
  assert.ok(lateBlock.denyWrite.includes(path.join(late, 'origin')), `ENTER: the second registry's origin is denied; ${WHY}`);
  assert.ok(!lateBlock.denyWrite.some((p) => under(p, path.join(late, 'memory'))), WHY);

  const src = fs.readFileSync(path.join(__dirname, '..', 'cli-hooks.js'), 'utf8');
  assert.strictEqual(src.split('buildCredentialSandbox(').length - 1, 1, WHY);
  assert.match(src, /const guard = Array\.isArray\(protectCredentials\)\s*\?\s*buildCredentialSandbox\(\{[\s\S]*?\}\)\s*:\s*null;/, WHY);
});
