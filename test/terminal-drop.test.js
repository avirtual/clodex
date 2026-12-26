'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { dropToTerminal } = require('../renderer/lib/terminal-drop');

function harness({ reply, reject, style = 'claude', files }) {
  const calls = { reads: [], uploads: [], writes: [], toasts: [] };
  const done = dropToTerminal({
    files,
    read: async (f) => {
      calls.reads.push(f.name);
      return f.bad ? null : { name: f.name, size: 3, mediaType: 'text/plain', data: f.data };
    },
    upload: async (list) => {
      calls.uploads.push(list);
      if (reject) throw new Error('socket closed');
      return reply;
    },
    write: (text) => calls.writes.push(text),
    toast: (msg) => calls.toasts.push(msg),
    style,
  });
  return done.then(() => calls);
}

const ONE = [{ name: 'a.txt', data: 'AAAA' }];
const PATHS = ['/u/s/file-1-0-a.txt', '/u/my dir/b.txt'];

test('a claude seat gets the uploaded paths as @-mentions, written once', async () => {
  const c = await harness({ files: ONE, reply: { ok: true, paths: PATHS } });
  assert.deepStrictEqual(c.writes, ['@/u/s/file-1-0-a.txt @/u/my\\ dir/b.txt ']);
  assert.deepStrictEqual(c.uploads, [[{ name: 'a.txt', data: 'AAAA' }]]);
  assert.deepStrictEqual(c.toasts, []);
});

test('a shell-style seat gets the uploaded paths shell quoted', async () => {
  const c = await harness({ files: ONE, style: 'shell', reply: { ok: true, paths: PATHS } });
  assert.deepStrictEqual(c.writes, ['/u/s/file-1-0-a.txt \'/u/my dir/b.txt\' ']);
});

test('a refused upload toasts its error and writes nothing', async () => {
  const c = await harness({ files: ONE, reply: { ok: false, error: 'x' } });
  assert.deepStrictEqual(c.toasts, ['x']);
  assert.deepStrictEqual(c.writes, []);
});

test('a refusal without an error, or a rejected upload, toasts the fallback and writes nothing', async () => {
  for (const opts of [{ reply: { ok: false } }, { reject: true }]) {
    const c = await harness({ files: ONE, ...opts });
    assert.deepStrictEqual(c.toasts, ['File upload failed.']);
    assert.deepStrictEqual(c.writes, []);
  }
});

test('an ok reply with no paths writes nothing', async () => {
  const c = await harness({ files: ONE, reply: { ok: true, paths: [] } });
  assert.deepStrictEqual(c.writes, []);
});

test('with every file unreadable nothing is uploaded', async () => {
  const c = await harness({ files: [{ name: 'd', bad: true }], reply: { ok: true, paths: PATHS } });
  assert.deepStrictEqual(c.toasts, ['No readable file.']);
  assert.deepStrictEqual(c.uploads, []);
  assert.deepStrictEqual(c.writes, []);
});

test('an unreadable file is left out of the upload', async () => {
  const c = await harness({ files: [{ name: 'd', bad: true }, ...ONE], reply: { ok: true, paths: ['/u/a'] } });
  assert.deepStrictEqual(c.uploads, [[{ name: 'a.txt', data: 'AAAA' }]]);
  assert.deepStrictEqual(c.writes, ['@/u/a ']);
});

test('a file over 10 MB refuses the whole drop before any read', async () => {
  const c = await harness({ files: [...ONE, { name: 'core.dump', size: 10485761, data: 'AAAA' }], reply: { ok: true, paths: PATHS } });
  assert.deepStrictEqual(c.toasts, ['file larger than 10 MB: core.dump']);
  assert.deepStrictEqual([c.reads, c.uploads, c.writes], [[], [], []]);
});

test('a six-file drop is refused before any read', async () => {
  const files = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({ name, data: 'AAAA' }));
  const c = await harness({ files, reply: { ok: true, paths: PATHS } });
  assert.deepStrictEqual(c.toasts, ['at most 5 files per message']);
  assert.deepStrictEqual([c.reads, c.uploads, c.writes], [[], [], []]);
});
