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

test('FACT: a running seat keeps the rules it was launched with in its shell and its file tools, and an exec command that runs seat code reads the current ones at each run', () => {
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'records.md'), 'utf8');
  assert.ok(doc.includes("While a seat runs, its shell and its Edit and Write tools keep the rules they were launched with; an exec command that runs seat code gets the host's current rules at its next run."), WHY);
  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');
  assert.match(src, /_execSeatWrap\(entry, session, seatRec\) \{[\s\S]*?const guard = buildCredentialSandbox\(\{[\s\S]*?return seatWrapFor\(\{ guard,/, WHY);
  assert.strictEqual(src.split('buildCredentialSandbox(').length - 1, 1, WHY);
});

test('FACT: where the work folder is apart a protected seat may write no name of the data folder, one made later included, and may still read an old task folder', () => {
  const reg = registry(['memory', 'origin', 'projects']);
  const { sandbox, deny } = buildCredentialSandbox({ registryDir: reg, list: [], workRoot: `${reg}-work`, platform: 'darwin' });
  const { denyRead, denyWrite } = sandbox.filesystem;
  const closed = (p) => denyWrite.some((d) => under(p, d));
  assert.deepStrictEqual(['memory', 'origin', 'projects/p/tasks/t1', 'made-later'].map((p) => closed(path.join(reg, p))), [true, true, true, true], WHY);
  assert.ok(deny.includes(`Edit(/${reg}/**)`), WHY);
  assert.strictEqual(closed(path.join(`${reg}-work`, 'p', 'tasks', 't1')), false, WHY);
  const linux = buildCredentialSandbox({ registryDir: reg, list: [], workRoot: `${reg}-work`, platform: 'linux' }).sandbox.filesystem.denyWrite;
  assert.deepStrictEqual(['memory', 'projects'].map((p) => linux.includes(path.join(reg, p))), [true, false], WHY);
  const old = path.join(reg, 'projects', 'p', 'tasks', 't1');
  assert.ok(denyRead.length > 10, 'ENTER: the read list is filled');
  assert.ok(!denyRead.some((d) => under(old, d) || under(d, old)), WHY);
  assert.ok(!deny.some((r) => r.startsWith('Read(') && r.includes(`${reg}/projects`)), WHY);
});
