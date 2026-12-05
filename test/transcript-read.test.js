const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { recordsIn, openSnapshot } = require('../transcript-read');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { exportMarkdown, tailMessages, jsonlToMarkdown, sliceSince, countTurns, jsonlToMessages } = require('../transcript');

const U = (t) => JSON.stringify({ type: 'user', message: { content: t } });
const A = (t) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: t }], stop_reason: 'end_turn' } });
const FOUR = [U('q1'), A('a1'), U('q2'), A('a2')].join('\n') + '\n';

function tmpDir() {
  return mkTmpRoot('transcript-read-');
}

function collect(file, opts = {}) {
  const snap = openSnapshot(fs, file);
  try { return [...recordsIn({ fd: snap.fd, end: snap.size, ...opts })]; } finally { fs.closeSync(snap.fd); }
}

test('recordsIn: a multi-byte character across a chunk edge decodes whole', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, 'abé€cd\nx\n');
  try {
    assert.deepStrictEqual(collect(p, { chunk: 3 }), [
      { kind: 'record', offset: 0, text: 'abé€cd' },
      { kind: 'record', offset: 10, text: 'x' },
    ]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('recordsIn: a record over the cap is skipped and reported with its size, the next one is intact', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, 'ok\n' + 'x'.repeat(40) + '\nfine\n' + 'y'.repeat(40));
  try {
    assert.deepStrictEqual(collect(p, { cap: 16, chunk: 7 }), [
      { kind: 'record', offset: 0, text: 'ok' },
      { kind: 'skipped', offset: 3, bytes: 41 },
      { kind: 'record', offset: 44, text: 'fine' },
      { kind: 'skipped', offset: 49, bytes: 40 },
    ]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

function sparseTranscript(dir) {
  const p = path.join(dir, 'big.jsonl');
  fs.writeFileSync(p, '');
  fs.truncateSync(p, 600000000);
  fs.appendFileSync(p, '\n' + U('late question') + '\n' + A('the last answer') + '\n');
  return p;
}

test('exportMarkdown: a sparse transcript past the string limit exports its last records and counts the run it skipped', async () => {
  const dir = tmpDir();
  const src = sparseTranscript(dir);
  const dest = path.join(dir, 'out.md');
  try {
    const out = await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 'big' });
    assert.deepStrictEqual(out, { ok: true, path: dest, skipped: 1 });
    const md = fs.readFileSync(dest, 'utf8');
    assert.ok(md.includes('late question\n\n## 🤖 Assistant\n\nthe last answer\n'), md.slice(-300));
    assert.ok(md.includes('*1 record(s) over the 8388608-byte record cap were left out of this export.*'));
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: a sparse transcript past the string limit returns its last records and says older ones were left out', () => {
  const dir = tmpDir();
  const src = sparseTranscript(dir);
  try {
    const tail = tailMessages(src);
    assert.deepStrictEqual(tail.messages.map((m) => [m.role, m.text, m.seq]), [['assistant', 'the last answer', 600000055]]);
    assert.deepStrictEqual([tail.olderOmitted, tail.fileBytes, tail.bytesReturned, tail.skipped], [true, 600000166, 111, 0]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('exportMarkdown: a record over the cap is left out, counted, and named in the export', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 't.jsonl');
  const dest = path.join(dir, 'out.md');
  fs.writeFileSync(src, U('q1') + '\n' + A('x'.repeat(200)) + '\n' + A('a1') + '\n');
  try {
    const out = await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's', cap: 100 });
    assert.deepStrictEqual(out, { ok: true, path: dest, skipped: 1 });
    const md = fs.readFileSync(dest, 'utf8');
    assert.ok(md.endsWith('\n## 👤 User\n\nq1\n\n## 🤖 Assistant\n\na1\n\n*1 record(s) over the 100-byte record cap were left out of this export.*\n'), md);
    assert.ok(!md.includes('xxxx'));
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('exportMarkdown: renders exactly what jsonlToMarkdown renders, header aside', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 't.jsonl');
  const dest = path.join(dir, 'out.md');
  fs.writeFileSync(src, FOUR);
  try {
    await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's', chunk: 5 });
    const body = (md) => md.split('---')[1];
    assert.strictEqual(body(fs.readFileSync(dest, 'utf8')), body(jsonlToMarkdown(src, 'claude', 's')));
    assert.strictEqual(body(fs.readFileSync(dest, 'utf8')), '\n\n## 👤 User\n\nq1\n\n## 🤖 Assistant\n\na1\n\n## 👤 User\n\nq2\n\n## 🤖 Assistant\n\na2\n');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('exportMarkdown: a record appended during the export is past the snapshot and left out', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 't.jsonl');
  const dest = path.join(dir, 'out.md');
  fs.writeFileSync(src, FOUR);
  let reads = 0;
  const files = { ...fs, readSync: (...a) => { if (reads++ === 0) fs.appendFileSync(src, U('appended later') + '\n'); return fs.readSync(...a); } };
  try {
    const out = await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's', files, chunk: 64 });
    assert.deepStrictEqual(out, { ok: true, path: dest, skipped: 0 });
    const md = fs.readFileSync(dest, 'utf8');
    assert.ok(md.endsWith('\n\nq2\n\n## 🤖 Assistant\n\na2\n'), md);
    assert.ok(!md.includes('appended later'));
    assert.ok(fs.readFileSync(src, 'utf8').includes('appended later'), 'ENTER: the append landed in the source');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('exportMarkdown: a read failing midway leaves the old destination byte-identical and no temporary file', async () => {
  const dir = tmpDir();
  const srcDir = tmpDir();
  const src = path.join(srcDir, 't.jsonl');
  const dest = path.join(dir, 'out.md');
  fs.writeFileSync(src, FOUR);
  fs.writeFileSync(dest, 'OLD EXPORT\n');
  let reads = 0;
  const files = { ...fs, readSync: (...a) => { if (reads++ === 2) throw Object.assign(new Error('boom'), { code: 'EIO' }); return fs.readSync(...a); } };
  try {
    const out = await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's', files, chunk: 64 });
    assert.deepStrictEqual(out, { ok: false, reason: 'unreadable', code: 'EIO' });
    assert.strictEqual(reads, 3, 'ENTER: the failure struck after two chunks were read');
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'OLD EXPORT\n');
    assert.deepStrictEqual(fs.readdirSync(dir), ['out.md']);
  } finally { fs.rmSync(dir, { recursive: true }); fs.rmSync(srcDir, { recursive: true }); }
});

test('exportMarkdown: a write failing midway leaves the old destination byte-identical and no temporary file', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 't.jsonl');
  const dest = path.join(dir, 'out.md');
  fs.writeFileSync(src, FOUR);
  fs.writeFileSync(dest, 'OLD EXPORT\n');
  const files = {
    ...fs,
    createWriteStream: (p, o) => {
      const s = fs.createWriteStream(p, o);
      let n = 0;
      const write = s.write.bind(s);
      s.write = (chunk) => { if (++n === 3) { s.destroy(Object.assign(new Error('disk full'), { code: 'ENOSPC' })); return false; } return write(chunk); };
      return s;
    },
  };
  try {
    const out = await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's', files });
    assert.deepStrictEqual(out, { ok: false, reason: 'unwritable', code: 'ENOSPC' });
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'OLD EXPORT\n');
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['out.md', 't.jsonl']);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('exportMarkdown: a missing, replaced or truncated source returns its reason and leaves the destination alone', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 't.jsonl');
  const dest = path.join(dir, 'out.md');
  fs.writeFileSync(dest, 'OLD EXPORT\n');
  try {
    assert.deepStrictEqual(await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's' }), { ok: false, reason: 'missing', code: 'ENOENT' });
    fs.writeFileSync(src, FOUR);
    const replaced = { ...fs, statSync: (p, o) => (p === src ? { ...fs.statSync(p, o), ino: -1 } : fs.statSync(p, o)) };
    assert.deepStrictEqual(await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's', files: replaced }), { ok: false, reason: 'replaced' });
    const truncated = { ...fs, readSync: (fd, buf, off, len, pos) => (pos >= 141 ? 0 : fs.readSync(fd, buf, off, len, pos)) };
    assert.deepStrictEqual(await exportMarkdown(src, dest, { agentType: 'claude', sessionName: 's', files: truncated, chunk: 47 }), { ok: false, reason: 'truncated' });
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'OLD EXPORT\n');
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['out.md', 't.jsonl']);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: truncation metadata on a file smaller than the cap and on one larger, whose first message may be cut and is left out', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, FOUR);
  try {
    const whole = tailMessages(p);
    assert.deepStrictEqual(whole.messages.map((m) => [m.text, m.seq]), [['q1', 0], ['a1', 43], ['q2', 141], ['a2', 184]]);
    assert.deepStrictEqual([whole.olderOmitted, whole.fileBytes, whole.bytesReturned, whole.skipped], [false, 282, 282, 0]);
    const cut = tailMessages(p, { capBytes: 200 });
    assert.deepStrictEqual(cut.messages.map((m) => [m.text, m.seq]), [['a2', 184]]);
    assert.deepStrictEqual([cut.olderOmitted, cut.fileBytes, cut.bytesReturned, cut.skipped], [true, 282, 98, 0]);
    const edge = tailMessages(p, { capBytes: 141 });
    assert.deepStrictEqual([edge.messages.map((m) => m.text), edge.olderOmitted, edge.bytesReturned], [['a2'], true, 98]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: a file starting with an empty line, under the cap, leaves nothing out', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, '\n' + FOUR);
  try {
    const tail = tailMessages(p);
    assert.deepStrictEqual([tail.messages.map((m) => m.text), tail.olderOmitted, tail.bytesReturned], [['q1', 'a1', 'q2', 'a2'], false, 283]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

const AI = (t) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });

test('tailMessages: an interim run cut by the window is never served, so a follower never sees it again under a moved seq', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, [U('go'), ...['s00', 's01', 's02', 's03', 's04', 's05', 's06', 's07', 's08', 's09'].map(AI)].join('\n') + '\n');
  try {
    const before = tailMessages(p, { capBytes: 200 });
    fs.appendFileSync(p, ['s10', 's11', 's12', 's13', 's14'].map(AI).join('\n') + '\n');
    const after = tailMessages(p, { capBytes: 200 });
    assert.deepStrictEqual([before.olderOmitted, before.fileBytes, after.olderOmitted, after.fileBytes], [true, 783, true, 1153], 'ENTER: the window moved past the run start between the fetches');
    assert.deepStrictEqual([before.messages, after.messages], [[], []]);
    const lastSeq = before.messages.length ? before.messages[before.messages.length - 1].seq : -1;
    assert.deepStrictEqual(sliceSince(after.messages, lastSeq + 1, 500).messages, []);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: a record keeps its seq when the file grows, so a since cursor stays valid', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, FOUR);
  try {
    const before = tailMessages(p, { capBytes: 200 });
    fs.appendFileSync(p, U('q3') + '\n');
    const grown = tailMessages(p, { capBytes: 200 });
    assert.deepStrictEqual([before.messages.map((m) => [m.text, m.seq]), grown.messages.map((m) => [m.text, m.seq])], [[['a2', 184]], [['a2', 184], ['q3', 282]]]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: a record over the cap is skipped and counted', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, U('q1') + '\n' + A('x'.repeat(200)) + '\n' + A('a1') + '\n');
  try {
    const tail = tailMessages(p, { cap: 100 });
    assert.deepStrictEqual(tail.messages.map((m) => [m.text, m.seq]), [['q1', 0], ['a1', 339]]);
    assert.deepStrictEqual([tail.olderOmitted, tail.skipped], [false, 1]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: several files read as one, each seq offset by the files before it, the window spilling into the earlier file', () => {
  const dir = tmpDir();
  const a = path.join(dir, 'a.jsonl');
  const b = path.join(dir, 'b.jsonl');
  fs.writeFileSync(a, FOUR);
  fs.writeFileSync(b, U('q3') + '\n');
  try {
    const tail = tailMessages([path.join(dir, 'gone.jsonl'), a, b], { capBytes: 250, skipUnopened: true });
    assert.deepStrictEqual(tail.messages.map((m) => [m.text, m.seq]), [['a2', 184], ['q3', 282]]);
    assert.deepStrictEqual([tail.olderOmitted, tail.fileBytes, tail.bytesReturned], [true, 325, 141]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: a window that fills exactly at an empty earlier file leaves nothing out and keeps the first message', () => {
  const dir = tmpDir();
  const e = path.join(dir, 'e.jsonl');
  const b = path.join(dir, 'b.jsonl');
  fs.writeFileSync(e, '');
  fs.writeFileSync(b, FOUR);
  try {
    const tail = tailMessages([e, b], { capBytes: 282 });
    assert.deepStrictEqual(tail.messages.map((m) => [m.text, m.seq]), [['q1', 0], ['a1', 43], ['q2', 141], ['a2', 184]]);
    assert.deepStrictEqual([tail.olderOmitted, tail.fileBytes, tail.bytesReturned], [false, 282, 282]);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('tailMessages: a missing, replaced or truncated file returns its reason', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  try {
    assert.deepStrictEqual(tailMessages(p), { ok: false, reason: 'missing', code: 'ENOENT' });
    fs.writeFileSync(p, FOUR);
    const replaced = { ...fs, statSync: (f, o) => ({ ...fs.statSync(f, o), ino: -1 }) };
    assert.deepStrictEqual(tailMessages(p, { files: replaced }), { ok: false, reason: 'replaced' });
    const truncated = { ...fs, readSync: (fd, buf, off, len, pos) => (pos >= 141 ? 0 : fs.readSync(fd, buf, off, len, pos)) };
    assert.deepStrictEqual(tailMessages(p, { files: truncated, chunk: 47 }), { ok: false, reason: 'truncated' });
  } finally { fs.rmSync(dir, { recursive: true }); }
});

const TS = (o, ts) => JSON.stringify({ ...JSON.parse(o), timestamp: ts });
const AT = (t) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: t }], stop_reason: 'tool_use' } });

test('countTurns: a sparse transcript past the string limit counts its turns and the run over the cap as skipped', () => {
  const dir = tmpDir();
  const src = sparseTranscript(dir);
  try {
    assert.deepStrictEqual(countTurns(src, { cache: new Map() }), { ok: true, turns: 1, lastTurnTs: null, skipped: 1 });
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('countTurns: counts the assistant messages jsonlToMessages folds, interim runs and an unfinished turn included', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, [
    TS(A('opening'), 't0'), TS(U('q1'), 't1'), TS(AT('thinking'), 't2'), TS(AT('still'), 't3'), TS(A('final'), 't4'),
    TS(U('q2'), 't5'), TS(U('q2b'), 't6'), TS(AT('working'), 't7'), TS(AT('more'), 't8'),
  ].join('\n') + '\n');
  try {
    assert.deepStrictEqual(countTurns(p, { cache: new Map() }), { ok: true, turns: 4, lastTurnTs: 't7', skipped: 0 });
    assert.strictEqual(jsonlToMessages(p, Infinity).filter((m) => m.role === 'assistant').length, 4);
    fs.appendFileSync(p, TS(U('q3'), 't9') + '\n');
    assert.deepStrictEqual(countTurns(p, { cache: new Map() }), { ok: true, turns: 5, lastTurnTs: 't9', skipped: 0 });
    assert.strictEqual(jsonlToMessages(p, Infinity).filter((m) => m.role === 'assistant').length, 5);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('countTurns: an unchanged file is not read again, and an appended one is read from the previous end only', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, FOUR);
  const reads = [];
  const files = { ...fs, readSync: (fd, buf, off, len, pos) => { reads.push(pos); return fs.readSync(fd, buf, off, len, pos); } };
  const cache = new Map();
  try {
    assert.deepStrictEqual(countTurns(p, { files, cache }), { ok: true, turns: 2, lastTurnTs: null, skipped: 0 });
    reads.length = 0;
    assert.deepStrictEqual(countTurns(p, { files, cache }), { ok: true, turns: 2, lastTurnTs: null, skipped: 0 });
    assert.deepStrictEqual(reads, []);
    fs.appendFileSync(p, U('q3') + '\n' + A('a3') + '\n');
    assert.deepStrictEqual(countTurns(p, { files, cache }), { ok: true, turns: 3, lastTurnTs: null, skipped: 0 });
    assert.strictEqual(Math.min(...reads), 218, reads.join(','));
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('countTurns: a file rewritten in place to longer, different content is counted from the start', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, FOUR);
  const cache = new Map();
  try {
    const ino = fs.statSync(p).ino;
    assert.deepStrictEqual(countTurns(p, { cache }), { ok: true, turns: 2, lastTurnTs: null, skipped: 0 });
    fs.writeFileSync(p, [U('a much longer opening question '.repeat(10)), A('r1'), U('q2'), AT('r2'), A('r2b'), U('q3'), A('r3')].join('\n') + '\n');
    assert.strictEqual(fs.statSync(p).ino, ino);
    assert.deepStrictEqual(countTurns(p, { cache }), { ok: true, turns: 4, lastTurnTs: null, skipped: 0 });
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('countTurns: a last line still being written is counted again once it is complete, not twice', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, U('q1') + '\n' + A('a1'));
  const cache = new Map();
  try {
    assert.deepStrictEqual(countTurns(p, { cache }), { ok: true, turns: 1, lastTurnTs: null, skipped: 0 });
    fs.appendFileSync(p, '\n' + U('q2') + '\n' + A('a2') + '\n');
    assert.deepStrictEqual(countTurns(p, { cache }), { ok: true, turns: 2, lastTurnTs: null, skipped: 0 });
    fs.appendFileSync(p, U('q3') + '\n' + A('a3').slice(0, 20));
    assert.deepStrictEqual(countTurns(p, { cache }), { ok: true, turns: 2, lastTurnTs: null, skipped: 0 });
    fs.appendFileSync(p, A('a3').slice(20) + '\n');
    assert.deepStrictEqual(countTurns(p, { cache }), { ok: true, turns: 3, lastTurnTs: null, skipped: 0 });
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('countTurns: a record over the cap is skipped and counted, the turns around it are not', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  fs.writeFileSync(p, U('q1') + '\n' + A('a1') + '\n' + A('x'.repeat(200)) + '\n' + U('q2') + '\n' + A('a2') + '\n');
  try {
    assert.deepStrictEqual(countTurns(p, { cache: new Map(), cap: 100 }), { ok: true, turns: 2, lastTurnTs: null, skipped: 1 });
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('countTurns: a missing, replaced or truncated file returns its reason', () => {
  const dir = tmpDir();
  const p = path.join(dir, 't.jsonl');
  try {
    assert.deepStrictEqual(countTurns(p, { cache: new Map() }), { ok: false, reason: 'missing', code: 'ENOENT' });
    fs.writeFileSync(p, FOUR);
    const replaced = { ...fs, statSync: (f, o) => ({ ...fs.statSync(f, o), ino: -1 }) };
    assert.deepStrictEqual(countTurns(p, { files: replaced, cache: new Map() }), { ok: false, reason: 'replaced' });
    const truncated = { ...fs, readSync: (fd, buf, off, len, pos) => (pos >= 141 ? 0 : fs.readSync(fd, buf, off, len, pos)) };
    assert.deepStrictEqual(countTurns(p, { files: truncated, chunk: 47, cache: new Map() }), { ok: false, reason: 'truncated' });
  } finally { fs.rmSync(dir, { recursive: true }); }
});
