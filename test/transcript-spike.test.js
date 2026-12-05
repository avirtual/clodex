'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { MAX_ENTRIES, CHANGE_DEBOUNCE_MS, parseTranscript, createTranscriptSpikeReader } = require('../transcript-spike');

const rec = (o) => JSON.stringify(o);
const LINES = [
  rec({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'run the tests' } }),
  rec({ type: 'assistant', uuid: 'u2', message: { content: [{ type: 'text', text: 'Running them now.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }),
];
const texts = (records) => records.map((r) => r.text || `${r.name}(${r.arg})`);

test('parseTranscript returns the typed records of the transcript', () => {
  assert.deepStrictEqual(parseTranscript(LINES.join('\n')), [
    { id: 'u1', kind: 'prompt', ts: null, turn: 1, text: 'run the tests', source: 'typed' },
    { id: 'u2', kind: 'assistant', ts: null, turn: 1, text: 'Running them now.' },
    { id: 't1', kind: 'tool', ts: null, turn: 1, name: 'Bash', arg: 'npm test', state: 'pending', sum: null },
  ]);
});

test('MAX_ENTRIES is the record cap, and the cut lands on a turn boundary', () => {
  assert.strictEqual(MAX_ENTRIES, 400);
  const many = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => rec({ type: 'user', uuid: `m${i}`, message: { content: `m${i}` } }));
  const out = parseTranscript(many.join('\n'));
  assert.strictEqual(out.length, MAX_ENTRIES);
  assert.strictEqual(out[0].text, 'm5');
});

test('pull reads through the link, re-reads only after the watcher fires, and follows a repoint', (t) => {
  const root = mkTmpRoot('clodex-tspike-');
  const a = path.join(root, 'a.jsonl');
  const b = path.join(root, 'b.jsonl');
  const link = path.join(root, 'transcript.jsonl');
  fs.writeFileSync(a, `${LINES[0]}\n`);
  fs.writeFileSync(b, `${rec({ type: 'user', message: { content: 'after clear' } })}\n`);
  fs.symlinkSync(a, link);
  const fires = new Map();
  const watch = (p, cb) => { fires.set(p, cb); return { close() { fires.delete(p); }, on() {} }; };
  const reader = createTranscriptSpikeReader({ linkPathFor: () => link, watch });
  t.after(() => reader.dispose());
  const first = reader.pull('s');
  assert.deepStrictEqual([first.ok, first.rev, texts(first.records)], [true, 1, ['run the tests']]);
  fires.get(fs.realpathSync(a))();
  assert.strictEqual(reader.pull('s').rev, 1);
  fs.appendFileSync(a, `${LINES[1]}\n`);
  assert.strictEqual(reader.pull('s').rev, 1);
  fires.get(fs.realpathSync(a))();
  const second = reader.pull('s');
  assert.strictEqual(second.rev, 2);
  assert.deepStrictEqual(texts(second.records), ['run the tests', 'Running them now.', 'Bash(npm test)']);
  fs.unlinkSync(link);
  fs.symlinkSync(b, link);
  const third = reader.pull('s');
  assert.ok(third.rev > second.rev, `rev after repoint ${third.rev} > ${second.rev}`);
  assert.deepStrictEqual(texts(third.records), ['after clear']);
  assert.strictEqual(fires.has(fs.realpathSync(a)), false);
  fs.unlinkSync(link);
  assert.deepStrictEqual(reader.pull('s'), { ok: false, reason: 'unavailable' });
});

function debounceRig() {
  const root = mkTmpRoot('clodex-tspike-');
  const file = path.join(root, 'a.jsonl');
  const link = path.join(root, 'transcript.jsonl');
  fs.writeFileSync(file, `${LINES[0]}\n`);
  fs.symlinkSync(file, link);
  let fire = null;
  const watch = (p, cb) => { fire = cb; return { close() {}, on() {} }; };
  const timers = new Map();
  let seq = 0;
  const setTimer = (fn, ms) => { seq += 1; timers.set(seq, { fn, ms }); return seq; };
  const clearTimer = (id) => { timers.delete(id); };
  const flush = () => { for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); } };
  const changes = [];
  const reader = createTranscriptSpikeReader({ linkPathFor: () => link, watch, onChange: (n) => changes.push(n), setTimer, clearTimer });
  reader.pull('s');
  return { reader, changes, timers, flush, fire: () => fire() };
}

test('watcher callbacks inside the debounce window coalesce into one onChange', (t) => {
  const r = debounceRig();
  t.after(() => r.reader.dispose());
  r.fire();
  r.fire();
  assert.strictEqual(r.timers.size, 1);
  assert.strictEqual([...r.timers.values()][0].ms, CHANGE_DEBOUNCE_MS);
  assert.deepStrictEqual(r.changes, []);
  r.flush();
  assert.deepStrictEqual(r.changes, ['s']);
  r.fire();
  r.flush();
  assert.deepStrictEqual(r.changes, ['s', 's']);
});

test('drop cancels a pending onChange', () => {
  const r = debounceRig();
  r.fire();
  assert.strictEqual(r.timers.size, 1);
  r.reader.drop('s');
  assert.strictEqual(r.timers.size, 0);
  r.flush();
  assert.deepStrictEqual(r.changes, []);
});

test('a reader with no watcher keeps its rev until the file changes', (t) => {
  const root = mkTmpRoot('clodex-tspike-');
  const file = path.join(root, 'a.jsonl');
  fs.writeFileSync(file, `${LINES[0]}\n`);
  const watch = () => { throw new Error('no watch'); };
  const reader = createTranscriptSpikeReader({ linkPathFor: () => file, watch });
  t.after(() => reader.dispose());
  assert.strictEqual(reader.pull('s').rev, 1);
  assert.strictEqual(reader.pull('s').rev, 1);
  fs.appendFileSync(file, `${LINES[1]}\n`);
  const next = reader.pull('s');
  assert.strictEqual(next.rev, 2);
  assert.deepStrictEqual(texts(next.records), ['run the tests', 'Running them now.', 'Bash(npm test)']);
  assert.strictEqual(reader.pull('s').rev, 2);
});

const { fakeDocument } = require('./lib/fake-dom');
const { createTranscriptRows } = require('../renderer/transcript-rows');
const RUN = [
  rec({ type: 'user', message: { content: 'run the tests' } }),
  rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Running.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }),
];
function sourceFixture(t, text) {
  const root = mkTmpRoot('clodex-tspike-');
  const file = path.join(root, 'session.jsonl');
  const link = path.join(root, 'transcript.jsonl');
  fs.writeFileSync(file, text);
  fs.symlinkSync(file, link);
  const reader = createTranscriptSpikeReader({ linkPathFor: () => link, watch: () => null });
  t.after(() => reader.dispose());
  return { file, reader };
}
function runPane() {
  const doc = fakeDocument();
  const pane = doc.createElement('div');
  const rows = createTranscriptRows(doc, pane, { mode: 'conversation' });
  const toggle = () => pane.childNodes.flatMap((n) => n.childNodes).find((n) => /\btr-run-toggle\b/.test(n.className));
  return { rows, toggle, open: () => toggle().getAttribute('aria-expanded') === 'true' };
}

test('source: identical across two ordinary appends', (t) => {
  const f = sourceFixture(t, `${RUN[0]}\n`);
  const a = f.reader.pull('s');
  fs.appendFileSync(f.file, `${RUN[1]}\n`);
  const b = f.reader.pull('s');
  fs.appendFileSync(f.file, `${rec({ type: 'user', message: { content: 'more' } })}\n`);
  const c = f.reader.pull('s');
  assert.deepStrictEqual([a.rev < b.rev, b.rev < c.rev], [true, true], 'ENTER: each append was re-read');
  assert.match(a.source, /^[0-9a-f]{16}:0$/);
  assert.strictEqual(b.source, a.source);
  assert.strictEqual(c.source, a.source);
});

test('source: an observed shrink of the same path bumps the epoch', (t) => {
  const f = sourceFixture(t, `${RUN.join('\n')}\n`);
  const a = f.reader.pull('s');
  fs.writeFileSync(f.file, `${RUN[0]}\n`);
  const b = f.reader.pull('s');
  assert.notStrictEqual(b.source, a.source);
  assert.strictEqual(b.source, a.source.replace(/:0$/, ':1'));
});

test('source: a transient unreadable drop at epoch 1 restarts the epoch, so source changes and the open run closes', (t) => {
  const two = `${RUN.join('\n')}\n`;
  const f = sourceFixture(t, `${two}${rec({ type: 'user', message: { content: 'gone soon' } })}\n`);
  const p = runPane();
  const zero = f.reader.pull('s');
  fs.writeFileSync(f.file, two);
  const one = f.reader.pull('s');
  assert.strictEqual(one.source, zero.source.replace(/:0$/, ':1'), 'ENTER: epoch 1');
  p.rows.render(one.records, one.source);
  p.toggle().listeners.click();
  assert.strictEqual(p.open(), true, 'ENTER: the run is open at epoch 1');
  fs.rmSync(f.file);
  fs.mkdirSync(f.file);
  const drop = f.reader.pull('s');
  assert.deepStrictEqual([drop.ok, drop.reason], [false, 'unreadable']);
  fs.rmdirSync(f.file);
  fs.writeFileSync(f.file, two);
  const back = f.reader.pull('s');
  assert.strictEqual(back.ok, true);
  assert.notStrictEqual(back.source, one.source);
  assert.strictEqual(back.source, zero.source);
  p.rows.render(back.records, back.source);
  assert.strictEqual(p.open(), false);
});

test('source: KNOWN LIMITATION — a same-size rewrite between reads is not detected, so source is unchanged', (t) => {
  const f = sourceFixture(t, `${rec({ type: 'user', message: { content: 'aaaa' } })}\n`);
  const a = f.reader.pull('s');
  fs.writeFileSync(f.file, `${rec({ type: 'user', message: { content: 'bbbb' } })}\n`);
  const later = new Date(Date.now() + 10000);
  fs.utimesSync(f.file, later, later);
  const b = f.reader.pull('s');
  assert.deepStrictEqual([a.records[0].text, b.records[0].text], ['aaaa', 'bbbb'], 'ENTER: the rewrite was re-read');
  assert.strictEqual(b.source, a.source);
});

for (const [row, linked, turned, reason] of [
  ['a dangling link on a seat with no turn', true, false, 'not-started'],
  ['the same dangling link after a turn was recorded', true, true, 'unavailable'],
  ['a missing link on a seat with no turn', false, false, 'unavailable'],
]) {
  test(`pull on ${row} fails ${reason}`, (t) => {
    const root = mkTmpRoot('clodex-tspike-');
    const link = path.join(root, 'transcript.jsonl');
    if (linked) fs.symlinkSync(path.join(root, 'project', 'sid.jsonl'), link);
    const asked = [];
    const reader = createTranscriptSpikeReader({ linkPathFor: () => link, started: (n) => { asked.push(n); return turned; }, watch: () => null });
    t.after(() => reader.dispose());
    assert.deepStrictEqual(reader.pull('s'), { ok: false, reason });
    if (linked && !turned) assert.deepStrictEqual(asked, ['s']);
  });
}

const prompt = (text) => rec({ type: 'user', message: { content: text } });
function tailFixture(t, text, opts = {}) {
  const root = mkTmpRoot('clodex-tspike-');
  const file = path.join(root, 'session.jsonl');
  const link = path.join(root, 'transcript.jsonl');
  fs.writeFileSync(file, text);
  fs.symlinkSync(file, link);
  const warns = [];
  const counter = { bytes: 0 };
  const files = { ...fs, readSync: (...a) => { const n = fs.readSync(...a); counter.bytes += n; return n; } };
  const reader = createTranscriptSpikeReader({ linkPathFor: () => link, watch: () => null, files, log: { warn: (scope, msg) => warns.push(`${scope}: ${msg}`) }, ...opts });
  t.after(() => reader.dispose());
  return { root, file, link, reader, warns, counter };
}

test('a transcript above the V8 string limit returns ok with its last records', (t) => {
  const f = tailFixture(t, '');
  fs.truncateSync(f.file, 600000000);
  fs.appendFileSync(f.file, `\n${prompt('an older prompt')}\n${prompt('the newest prompt survives')}\n`);
  const res = f.reader.pull('s');
  assert.deepStrictEqual([res.ok, res.reason], [true, undefined]);
  assert.deepStrictEqual(texts(res.records), ['an older prompt', 'the newest prompt survives']);
  assert.ok(f.counter.bytes <= 8 * 1024 * 1024 + 1, `read ${f.counter.bytes} bytes`);
});

test('an incremental pull returns only the appended records and reads only the appended bytes', (t) => {
  const f = tailFixture(t, `${prompt('first')}\n`);
  assert.deepStrictEqual(texts(f.reader.pull('s').records), ['first']);
  const added = `${prompt('second')}\n${prompt('third')}\n`;
  fs.appendFileSync(f.file, added);
  f.counter.bytes = 0;
  const next = f.reader.pull('s');
  assert.deepStrictEqual(texts(next.records), ['first', 'second', 'third']);
  assert.strictEqual(f.counter.bytes, Buffer.byteLength(added));
});

test('a first pull keeps only the newest records that fit the bound and drops the partial first line', (t) => {
  const f = tailFixture(t, `${prompt('a long prompt that falls out of the tail window')}\n${prompt('kept one')}\n${prompt('kept two')}\n`, { tailBytes: 120 });
  assert.deepStrictEqual(texts(f.reader.pull('s').records), ['kept one', 'kept two']);
});

test('a file truncated between pulls restarts from the tail and bumps the epoch', (t) => {
  const f = tailFixture(t, `${prompt('before one')}\n${prompt('before two')}\n`);
  const a = f.reader.pull('s');
  fs.writeFileSync(f.file, `${prompt('after')}\n`);
  const b = f.reader.pull('s');
  assert.deepStrictEqual(texts(b.records), ['after']);
  assert.strictEqual(b.source, a.source.replace(/:0$/, ':1'));
});

test('a file replaced by another inode at the same path restarts from the tail', (t) => {
  const f = tailFixture(t, `${prompt('old file')}\n`);
  f.reader.pull('s');
  const next = path.join(f.root, 'next.jsonl');
  fs.writeFileSync(next, `${prompt('new file, a longer first line')}\n${prompt('new two')}\n`);
  fs.renameSync(next, f.file);
  assert.deepStrictEqual(texts(f.reader.pull('s').records), ['new file, a longer first line', 'new two']);
});

test('a record growing past the bound between pulls is skipped with one WARN of its size, and the pulls stay ok', (t) => {
  const f = tailFixture(t, `${prompt('small a')}\n`, { tailBytes: 256 });
  f.reader.pull('s');
  fs.appendFileSync(f.file, 'y'.repeat(256));
  assert.deepStrictEqual(texts(f.reader.pull('s').records), ['small a']);
  fs.appendFileSync(f.file, `${'y'.repeat(44)}\n${prompt('small b')}\n`);
  const res = f.reader.pull('s');
  assert.deepStrictEqual([res.ok, texts(res.records)], [true, ['small a', 'small b']]);
  assert.deepStrictEqual(f.warns, ['transcript: s: skipped a transcript record of 300 bytes, over the 256-byte read bound']);
});

test('a record over the bound ending at EOF, appended in one go, is skipped with one WARN and the pull stays ok', (t) => {
  const f = tailFixture(t, `${prompt('small a')}\n`, { tailBytes: 256 });
  f.reader.pull('s');
  fs.appendFileSync(f.file, `${'y'.repeat(1000)}\n`);
  const res = f.reader.pull('s');
  assert.deepStrictEqual([res.ok, texts(res.records)], [true, []]);
  assert.deepStrictEqual(f.warns, ['transcript: s: skipped a transcript record of at least 256 bytes, over the 256-byte read bound']);
  fs.appendFileSync(f.file, `${prompt('small b')}\n`);
  assert.deepStrictEqual(texts(f.reader.pull('s').records), ['small b']);
});

test('more than the bound appended between pulls restarts from the tail and reads at most the bound', (t) => {
  const f = tailFixture(t, `${prompt('first')}\n`, { tailBytes: 256 });
  f.reader.pull('s');
  const filler = Array.from({ length: 40 }, (_, i) => prompt(`filler ${i}`)).join('\n');
  fs.appendFileSync(f.file, `${filler}\n${prompt('the newest')}\n`);
  f.counter.bytes = 0;
  const res = f.reader.pull('s');
  assert.ok(f.counter.bytes <= 257, `read ${f.counter.bytes} bytes`);
  assert.deepStrictEqual([res.ok, texts(res.records).slice(-1)], [true, ['the newest']]);
  assert.ok(!texts(res.records).includes('first'), 'the stale window was dropped');
});

test('a file replaced by another inode gets a fresh watcher on the new file', (t) => {
  const root = mkTmpRoot('clodex-tspike-');
  const file = path.join(root, 'session.jsonl');
  fs.writeFileSync(file, `${prompt('old file')}\n`);
  const watchers = [];
  const watch = (p, cb) => { const w = { cb, closed: false, close() { this.closed = true; }, on() {} }; watchers.push(w); return w; };
  const reader = createTranscriptSpikeReader({ linkPathFor: () => file, watch });
  t.after(() => reader.dispose());
  reader.pull('s');
  assert.strictEqual(watchers.length, 1, 'ENTER: one watcher before the replacement');
  const next = path.join(root, 'next.jsonl');
  fs.writeFileSync(next, `${prompt('new file')}\n`);
  fs.renameSync(next, file);
  watchers[0].cb();
  assert.deepStrictEqual(texts(reader.pull('s').records), ['new file']);
  assert.deepStrictEqual([watchers.length, watchers[0].closed, watchers[1].closed], [2, true, false]);
  fs.appendFileSync(file, `${prompt('appended to the new file')}\n`);
  watchers[1].cb();
  assert.deepStrictEqual(texts(reader.pull('s').records), ['new file', 'appended to the new file']);
});

test('a line cut mid-write at the end of the file is left for the next pull', (t) => {
  const f = tailFixture(t, `${prompt('whole')}\n`);
  const a = f.reader.pull('s');
  const line = prompt('cut then completed');
  fs.appendFileSync(f.file, line.slice(0, 20));
  const b = f.reader.pull('s');
  assert.deepStrictEqual([b.rev, texts(b.records)], [a.rev, ['whole']]);
  fs.appendFileSync(f.file, `${line.slice(20)}\n`);
  assert.deepStrictEqual(texts(f.reader.pull('s').records), ['whole', 'cut then completed']);
});

test('an unreadable transcript names its error code and is logged once per seat per reason', (t) => {
  const f = tailFixture(t, '');
  fs.rmSync(f.file);
  fs.mkdirSync(f.file);
  for (let i = 0; i < 3; i++) assert.deepStrictEqual(f.reader.pull('s'), { ok: false, reason: 'unreadable', code: 'EISDIR' });
  fs.rmdirSync(f.file);
  for (let i = 0; i < 3; i++) assert.deepStrictEqual(f.reader.pull('s'), { ok: false, reason: 'unavailable' });
  assert.deepStrictEqual(f.warns, ['transcript: s: transcript unreadable (EISDIR)', 'transcript: s: transcript unavailable']);
});
