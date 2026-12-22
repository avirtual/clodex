'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { watchSeatFiles } = require('../seat-file-watch');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { until, turns } = require('./lib/poll');

function open(t, prior, onEvent) {
  const dir = mkTmpRoot('clodex-t2937-');
  const file = path.join(dir, 'f');
  if (prior !== null) fs.writeFileSync(file, prior);
  const seen = [];
  const w = watchSeatFiles({
    fs,
    files: [[file, () => {
      seen.push(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
      if (onEvent) onEvent({ file, seen });
    }]],
  });
  t.after(() => w.close());
  return { dir, file, seen, w, last: () => seen[seen.length - 1] };
}

test('an absent file is created empty before its watch opens, and its first write is seen', async (t) => {
  const h = open(t, null);
  assert.strictEqual(fs.readFileSync(h.file, 'utf8'), '');
  await turns(5);
  fs.appendFileSync(h.file, 'one');
  assert.ok(await until(() => h.last() === 'one'), JSON.stringify(h.seen));
});

test('a file that already has content keeps it', async (t) => {
  const h = open(t, 'kept');
  assert.strictEqual(fs.readFileSync(h.file, 'utf8'), 'kept');
});

test('a file renamed over is watched again: a later append to the new file is seen', async (t) => {
  const h = open(t, 'old');
  await turns(5);
  const next = path.join(h.dir, 'next');
  fs.writeFileSync(next, 'new');
  fs.renameSync(next, h.file);
  assert.ok(await until(() => h.last() === 'new'), JSON.stringify(h.seen));
  await turns(20);
  fs.appendFileSync(h.file, '+more');
  assert.ok(await until(() => h.last() === 'new+more'), JSON.stringify(h.seen));
});

test('a deleted file is created again and watched: a later append is seen', async (t) => {
  const h = open(t, 'old');
  await turns(5);
  fs.rmSync(h.file);
  assert.ok(await until(() => h.last() === ''), JSON.stringify(h.seen));
  await turns(20);
  fs.appendFileSync(h.file, 'back');
  assert.ok(await until(() => h.last() === 'back'), JSON.stringify(h.seen));
});

test('a write made in the same tick as the watch opens is seen', async (t) => {
  const h = open(t, '');
  fs.appendFileSync(h.file, 'early');
  assert.ok(await until(() => h.last() === 'early'), JSON.stringify(h.seen));
});

test('a write that lands while the handler is running is seen', async (t) => {
  let armed = false;
  const h = open(t, '', ({ file, seen }) => {
    if (!armed || seen[seen.length - 1] !== 'one') return;
    armed = false;
    fs.appendFileSync(file, '+two');
  });
  await turns(5);
  armed = true;
  fs.appendFileSync(h.file, 'one');
  assert.ok(await until(() => h.last() === 'one+two'), JSON.stringify(h.seen));
  assert.ok(h.seen.includes('one'), 'ENTER: the handler ran between the two writes');
});

test('a closed watch runs no handler and creates nothing, even with a read still owed', async (t) => {
  const h = open(t, null);
  h.w.close();
  fs.rmSync(h.file);
  await turns(20);
  assert.deepStrictEqual(h.seen, []);
  assert.strictEqual(fs.existsSync(h.file), false);
});

test('a missing directory opens no watch, throws nothing and closes cleanly', async () => {
  const file = path.join(mkTmpRoot('clodex-t2937-'), 'absent', 'f');
  let ran = 0;
  const w = watchSeatFiles({ fs, files: [[file, () => { ran += 1; }]] });
  await turns(5);
  w.close();
  assert.strictEqual(ran, 0);
  assert.strictEqual(fs.existsSync(file), false);
});

test('closing three file watches takes under 50 ms', async () => {
  const dir = mkTmpRoot('clodex-t2937-');
  const opened = [];
  const spy = Object.assign(Object.create(fs), {
    watch: (p, cb) => { opened.push(path.basename(p)); return fs.watch(p, cb); },
  });
  const w = watchSeatFiles({ fs: spy, files: ['a', 'b', 'c'].map((f) => [path.join(dir, f), () => {}]) });
  await turns(5);
  assert.deepStrictEqual(opened, ['a', 'b', 'c']);
  const at = performance.now();
  w.close();
  const ms = performance.now() - at;
  assert.ok(ms < 50, `took ${ms} ms`);
});
