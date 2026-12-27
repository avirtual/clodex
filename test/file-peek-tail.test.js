'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { peekFile } = require('../file-peek');

const CAP = 524288;

function made(body) {
  const p = path.join(mkTmpRoot('clx-peektail-'), 'made-up.log');
  fs.writeFileSync(p, body);
  return p;
}

const shape = ({ path: _p, mtime, content, ...rest }) => rest;

test('ENTER: the cap these cases are built around is the shipped one', () => {
  assert.strictEqual(require('../file-peek').PEEK_MAX_BYTES, CAP);
});

test('tail on a file that fits answers exactly what a plain read answers', () => {
  const small = made('one\ntwo\n');
  const r = peekFile(small, { tail: true });
  assert.deepStrictEqual(shape(r), { ok: true, size: 8, offset: 0, length: 8, truncated: false, binary: false, editable: true });
  assert.strictEqual(r.content, 'one\ntwo\n');
  assert.deepStrictEqual(r, peekFile(small));
  const exact = made(`${'a'.repeat(CAP - 1)}\n`);
  assert.deepStrictEqual(shape(peekFile(exact, { tail: true })), { ok: true, size: 524288, offset: 0, length: 524288, truncated: false, binary: false, editable: true });
});

test('tail on a longer file answers the last window from its first whole line', () => {
  const p = made('0123456\n'.repeat((CAP + 1000) / 8 - 1) + 'the end\n');
  assert.strictEqual(fs.statSync(p).size, 525288);
  const onLine = peekFile(p, { tail: true });
  assert.deepStrictEqual(shape(onLine), { ok: true, size: 525288, offset: 1000, length: 524288, truncated: true, tail: true, binary: false, editable: true });
  fs.appendFileSync(p, 'x\n');
  const cut = peekFile(p, { tail: true });
  assert.deepStrictEqual(shape(cut), { ok: true, size: 525290, offset: 1008, length: 524282, truncated: true, tail: true, binary: false, editable: true });
  assert.strictEqual(cut.content.slice(0, 16), '0123456\n0123456\n');
  assert.strictEqual(cut.content.slice(-10), 'the end\nx\n');
});

test('tail with no line break to start after answers the whole window', () => {
  const none = peekFile(made('a'.repeat(CAP + 1000)), { tail: true });
  assert.deepStrictEqual([none.offset, none.length, none.truncated, none.tail], [1000, 524288, true, true]);
  const atEnd = peekFile(made(`${'a'.repeat(CAP + 1000)}\n`), { tail: true });
  assert.deepStrictEqual([atEnd.offset, atEnd.length], [1001, 524288]);
});

test('tail starts after a character its window cuts in half', () => {
  const p = made(`${'a'.repeat(998)}😀${'b'.repeat(CAP - 2)}`);
  assert.strictEqual(fs.statSync(p).size, 525288);
  const r = peekFile(p, { tail: true });
  assert.deepStrictEqual([r.offset, r.length, r.editable], [1002, 524286, true]);
  assert.strictEqual(r.content.slice(0, 3), 'bbb');
});

test('tail is ignored with raw, for a binary file and for an image', () => {
  const p = made(`first\n${'a'.repeat(CAP)}\nlast\n`);
  const raw = peekFile(p, { raw: true, tail: true, offset: 0, length: 5 });
  assert.deepStrictEqual(shape(raw), { ok: true, size: 524300, offset: 0, length: 5, truncated: true, binary: true, image: null });
  assert.strictEqual(raw.content, 'Zmlyc3Q=');
  const bin = made(Buffer.concat([Buffer.from([1, 0, 2]), Buffer.alloc(CAP, 0x41)]));
  assert.deepStrictEqual(shape(peekFile(bin, { tail: true })), { ok: true, size: 524291, offset: 0, length: 0, truncated: false, binary: true });
  const png = made(Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(CAP, 0x41)]));
  assert.deepStrictEqual(shape(peekFile(png, { tail: true })), { ok: true, size: 524296, offset: 0, length: 524296, truncated: false, binary: true, image: 'image/png' });
});
