'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readFirstLine, createSessionMetaReader } = require('../jsonl-scan');
const { codexRolloutsForCwd } = require('../seat-config');

function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  test.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

function countingFs() {
  const c = { opens: 0, reads: 0, bytes: 0 };
  const wrapped = {
    ...fs,
    openSync: (...a) => { c.opens++; return fs.openSync(...a); },
    readSync: (...a) => { c.reads++; const n = fs.readSync(...a); c.bytes += n; return n; },
    readFileSync: (...a) => { c.reads++; const out = fs.readFileSync(...a); c.bytes += Buffer.byteLength(out); return out; },
  };
  return { fs: wrapped, c };
}

const FIXTURE_LINES = [
  '{"type":"summary","summary":"s"}',
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'first prompt' }, timestamp: '2026-01-01T00:00:00.000Z' }),
  '{"type":"ai-title","aiTitle":"Old title"}',
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] }, timestamp: '2026-01-01T00:01:00.000Z' }),
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }, { type: 'text', text: 'and a note' }] }, timestamp: '2026-01-01T00:02:00.000Z' }),
  '{"type":"ai-title","aiTitle":"Café ☕ title"}',
  '{"type":"ai-title","aiTitle":""}',
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }, timestamp: '2026-01-01T00:03:00.000Z' }),
  '',
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'tail prompt' }, timestamp: '2026-01-01T00:04:00.000Z' }),
];
const FIXTURE = FIXTURE_LINES.join('\n');
const FIXTURE_META = { title: 'Café ☕ title', first: '2026-01-01T00:00:00.000Z', last: '2026-01-01T00:04:00.000Z', turns: 3 };

test('readSessionMeta: chunked scan equals the whole-file result, at every chunk size, including one splitting a multi-byte character', () => {
  const dir = tmpDir('clodex-jsonl-scan-');
  const file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, FIXTURE);
  const buf = Buffer.from(FIXTURE);
  const cafe = buf.indexOf(Buffer.from('é'));
  assert.ok(cafe > 0 && buf[cafe] === 0xc3, 'ENTER: the fixture holds a two-byte é');
  const sizes = [cafe + 1, 1, 2, 3, 7, 64, 1024 * 1024];
  for (let n = 1; n <= 64; n++) sizes.push(n);
  for (const chunkSize of sizes) {
    const read = createSessionMetaReader({ fs, chunkSize });
    assert.deepStrictEqual(read(file), FIXTURE_META, `chunkSize ${chunkSize}`);
  }
});

test('readSessionMeta: a transcript with no timestamp and no title is null; a missing file is null', () => {
  const dir = tmpDir('clodex-jsonl-scan-');
  const file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, '{"type":"user","message":{"content":"p"}}\n');
  const read = createSessionMetaReader({ fs, chunkSize: 8 });
  assert.strictEqual(read(file), null);
  assert.strictEqual(read(path.join(dir, 'missing.jsonl')), null);
});

test('readSessionMeta: an unchanged file returns the cached result with zero opens and reads', () => {
  const dir = tmpDir('clodex-jsonl-scan-');
  const file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, FIXTURE);
  const { fs: cfs, c } = countingFs();
  const read = createSessionMetaReader({ fs: cfs, chunkSize: 16 });
  assert.deepStrictEqual(read(file), FIXTURE_META);
  assert.ok(c.reads > 0, 'ENTER: the first call read the file');
  c.opens = 0; c.reads = 0; c.bytes = 0;
  assert.deepStrictEqual(read(file), FIXTURE_META);
  assert.deepStrictEqual(c, { opens: 0, reads: 0, bytes: 0 });
});

test('readSessionMeta: after an append the next call reads only the appended bytes and reflects the newest lines', () => {
  const dir = tmpDir('clodex-jsonl-scan-');
  const file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, FIXTURE + '\n');
  const { fs: cfs, c } = countingFs();
  const read = createSessionMetaReader({ fs: cfs, chunkSize: 16 });
  assert.deepStrictEqual(read(file), FIXTURE_META);
  const more = [
    '{"type":"ai-title","aiTitle":"Newest title"}',
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'after append' }, timestamp: '2026-01-02T00:00:00.000Z' }),
    '',
  ].join('\n');
  fs.appendFileSync(file, more);
  c.opens = 0; c.reads = 0; c.bytes = 0;
  assert.deepStrictEqual(read(file), { title: 'Newest title', first: '2026-01-01T00:00:00.000Z', last: '2026-01-02T00:00:00.000Z', turns: 4 });
  assert.strictEqual(c.bytes, Buffer.byteLength(more));
});

test('readSessionMeta: a shrunk file, or a same-size rewrite with a new mtime, is rescanned from the start', () => {
  const dir = tmpDir('clodex-jsonl-scan-');
  const file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, FIXTURE);
  const { fs: cfs, c } = countingFs();
  const read = createSessionMetaReader({ fs: cfs, chunkSize: 16 });
  assert.deepStrictEqual(read(file), FIXTURE_META);

  const short = '{"type":"ai-title","aiTitle":"Short"}\n{"type":"user","message":{"content":"x"},"timestamp":"2026-03-01T00:00:00.000Z"}\n';
  fs.writeFileSync(file, short);
  c.bytes = 0;
  assert.deepStrictEqual(read(file), { title: 'Short', first: '2026-03-01T00:00:00.000Z', last: '2026-03-01T00:00:00.000Z', turns: 1 });
  assert.strictEqual(c.bytes, Buffer.byteLength(short));

  const same = short.replace('Short', 'Other');
  assert.strictEqual(same.length, short.length, 'ENTER: the rewrite keeps the size');
  fs.writeFileSync(file, same);
  const t = new Date('2026-04-01T00:00:00.000Z');
  fs.utimesSync(file, t, t);
  c.bytes = 0;
  assert.deepStrictEqual(read(file), { title: 'Other', first: '2026-03-01T00:00:00.000Z', last: '2026-03-01T00:00:00.000Z', turns: 1 });
  assert.strictEqual(c.bytes, Buffer.byteLength(same));
});

test('readSessionMeta: the cache holds at most maxEntries paths, dropping the oldest', () => {
  const dir = tmpDir('clodex-jsonl-scan-');
  const files = ['a', 'b', 'c'].map((n) => path.join(dir, `${n}.jsonl`));
  for (const f of files) fs.writeFileSync(f, FIXTURE);
  const { fs: cfs, c } = countingFs();
  const read = createSessionMetaReader({ fs: cfs, maxEntries: 2 });
  for (const f of files) read(f);
  c.opens = 0;
  read(files[2]);
  read(files[1]);
  assert.strictEqual(c.opens, 0, 'the two newest stay cached');
  read(files[0]);
  assert.strictEqual(c.opens, 1, 'the oldest was dropped and is read again');
});

test('readFirstLine: returns the first line, the whole text without a newline, and null past the cap', () => {
  const dir = tmpDir('clodex-jsonl-scan-');
  const a = path.join(dir, 'a'); fs.writeFileSync(a, 'héllo\nworld\n');
  const b = path.join(dir, 'b'); fs.writeFileSync(b, 'no newline');
  const c = path.join(dir, 'c'); fs.writeFileSync(c, 'x'.repeat(40));
  assert.strictEqual(readFirstLine(fs, a, { chunkSize: 2, cap: 64 }), 'héllo');
  assert.strictEqual(readFirstLine(fs, b, { chunkSize: 3, cap: 64 }), 'no newline');
  assert.strictEqual(readFirstLine(fs, c, { chunkSize: 8, cap: 32 }), null);
  assert.strictEqual(readFirstLine(fs, path.join(dir, 'missing')), null);
});

test('codexRolloutsForCwd reads at most the first-line cap of a large rollout and still matches its cwd', () => {
  const home = tmpDir('clodex-jsonl-scan-cx-');
  const day = path.join(home, 'sessions', '2026', '09', '25');
  fs.mkdirSync(day, { recursive: true });
  const p = path.join(day, 'rollout-2026-09-25T23-03-26-01a0da2a-0000-7000-8000-000000000001.jsonl');
  const body = `${'{"type":"event_msg","payload":{"text":"' + 'z'.repeat(1000) + '"}}\n'}`.repeat(4096);
  fs.writeFileSync(p, `${JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd: '/w' } })}\n${body}`);
  assert.ok(fs.statSync(p).size > 4 * 1024 * 1024, 'ENTER: the rollout body is large');
  const { fs: cfs, c } = countingFs();
  assert.deepStrictEqual(codexRolloutsForCwd({ fs: cfs, path }, home, { cwd: '/w', sinceMs: 0 }), [p]);
  assert.ok(c.bytes > 0 && c.bytes <= 1024 * 1024, `read ${c.bytes} bytes`);
});
