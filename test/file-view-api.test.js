'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { mk } = require('./lib/session-fixtures');
const { createFiledRing, seedFiledRing, clipHead, filedEntry, spillHead, HEAD_MAX_BYTES, FILED_CAP } = require('../filed-ring');
const { peekFile, utf8CutAt, imageMediaType, PEEK_MAX_BYTES, IMAGE_MAX_BYTES } = require('../file-peek');
const { spillPathFor, spillDirFor, writeSpill } = require('../intent-spill');
const { projectDirFor, workDirFor } = require('../clodex-paths');
const { createRemoteWiring } = require('../remote-wiring');
const { RemoteServer } = require('../remote');
const { parseIntent, looksLikeIntent } = require('../intent-scanner');
const { durableMessageCopyOf } = require('../file-resolve');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const T = (Math.floor(Date.now() / 1000) - 86400) * 1000;

function writeAt(dir, name, body, mtimeMs) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  fs.writeFileSync(p, body);
  if (mtimeMs != null) fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
  return p;
}

function sansTs(e) { const { ts, ...rest } = e; return rest; }

test('filed ring: newest first, dedupe by path, cap, and list() drops entries whose file is gone', () => {
  const root = mkTmpRoot('clx-fileview-');
  const ring = createFiledRing(3);
  const a = writeAt(root, 'a.md', 'A');
  const b = writeAt(root, 'b.md', 'B');
  const c = writeAt(root, 'c.md', 'C');
  const d = writeAt(root, 'd.md', 'D');
  ring.note({ path: a, kind: 'intent', head: 'ha', bytes: 1, ts: 1 });
  ring.note({ path: b, kind: 'message', head: 'hb', bytes: 1, ts: 2 });
  ring.note({ path: a, kind: 'intent', head: 'ha2', bytes: 1, ts: 3 });
  assert.deepStrictEqual(ring.list().map((e) => [e.path, e.head]), [[a, 'ha2'], [b, 'hb']], 'dedupe by path moves the entry to the front');
  ring.note({ path: c, kind: 'handoff', head: 'handoff', bytes: 1, ts: 4 });
  ring.note({ path: d, kind: 'intent', head: 'hd', bytes: 1, ts: 5 });
  assert.deepStrictEqual(ring.list().map((e) => e.path), [d, c, a], 'cap 3 drops the oldest (b)');
  assert.strictEqual(ring.has(b), false);
  fs.rmSync(c);
  assert.deepStrictEqual(ring.list().map((e) => e.path), [d, a], 'a removed file is dropped at list time');
  assert.strictEqual(ring.has(c), true, 'but the ring still remembers it so a peek can answer gone');
  assert.deepStrictEqual(ring.list()[0], { path: d, kind: 'intent', head: 'hd', bytes: 1, ts: 5 });
  assert.strictEqual(createFiledRing().cap, FILED_CAP);
  assert.strictEqual(FILED_CAP, 50);
});

test('filed ring: seeding lists the spill dir (intent) and the messages dir (message) by mtime, newest first, capped', () => {
  const root = mkTmpRoot('clx-fileview-');
  const spill = path.join(root, 'spill', 'seat');
  const msgs = path.join(root, 'messages', 'seat');
  const s1 = writeAt(spill, '0000000000000001.md', 'Regenerate the prompt\nbody', T + 1000);
  const m1 = writeAt(msgs, 'msg-1-1.txt', 'From: lead\nTime: 1\n\nbody', T + 2000);
  const s2 = writeAt(spill, '0000000000000002.md', '\n  second spill title \nbody', T + 3000);
  const m2 = writeAt(msgs, 'msg-1-2.txt', 'From: bob\n\nbody', T + 4000);
  fs.mkdirSync(path.join(spill, 'sub'));
  const ring = createFiledRing(3);
  assert.strictEqual(seedFiledRing(ring, [{ dir: spill, kind: 'intent' }, { dir: msgs, kind: 'message' }, { dir: path.join(root, 'nope'), kind: 'intent' }]), 3);
  assert.deepStrictEqual(ring.list(), [
    { path: m2, kind: 'message', head: 'From: bob', bytes: fs.statSync(m2).size, ts: T + 4000 },
    { path: s2, kind: 'intent', head: 'second spill title', bytes: fs.statSync(s2).size, ts: T + 3000 },
    { path: m1, kind: 'message', head: 'From: lead', bytes: fs.statSync(m1).size, ts: T + 2000 },
  ], 'the oldest (s1) falls off the cap; a subdirectory is not an entry');
  assert.strictEqual(ring.has(s1), false);
});

test('seedFiledRing names a phone image by its seat-image head, never its raw bytes; a text message still seeds with its first line', () => {
  const root = mkTmpRoot('clx-fileview-');
  const msgs = path.join(root, 'messages', 'seat');
  fs.mkdirSync(msgs, { recursive: true });
  const img = path.join(msgs, 'img-1800000000000-1.png');
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x0a, 0xc3, 0x28]));
  fs.utimesSync(img, (T + 2000) / 1000, (T + 2000) / 1000);
  const txt = writeAt(msgs, 'msg-1-1.txt', 'From: lead\n\nbody', T + 1000);
  const ring = createFiledRing();
  assert.strictEqual(seedFiledRing(ring, [{ dir: msgs, kind: 'message' }]), 2);
  const heads = Object.fromEntries(ring.list().map((e) => [path.basename(e.path), e.head]));
  assert.deepStrictEqual(heads, { 'img-1800000000000-1.png': 'Image #1 (image/png)', 'msg-1-1.txt': 'From: lead' });
  assert.ok(ring.has(img) && ring.has(txt));
});

test('seedFiledRing names a seat file attachment File: <original stem>, never its bytes', () => {
  const root = mkTmpRoot('clx-fileview-');
  const msgs = path.join(root, 'messages', 'seat');
  fs.mkdirSync(msgs, { recursive: true });
  const file = path.join(msgs, 'file-1800000000000-1-report.pdf');
  fs.writeFileSync(file, Buffer.from('%PDF-1.7\nbinary'));
  const ring = createFiledRing();
  assert.strictEqual(seedFiledRing(ring, [{ dir: msgs, kind: 'message' }]), 1);
  assert.deepStrictEqual(ring.list().map((e) => [path.basename(e.path), e.head]), [['file-1800000000000-1-report.pdf', 'File: report.pdf']]);
});

test('head is at most 120 UTF-8 bytes, cut back to a character boundary, never a replacement character', () => {
  const head = `${'é'.repeat(59)}日本`;
  assert.ok(Buffer.byteLength(head) > HEAD_MAX_BYTES, 'ENTER: the head overflows the cap');
  const clipped = clipHead(head);
  assert.ok(Buffer.byteLength(clipped) <= HEAD_MAX_BYTES);
  assert.ok(!clipped.includes('�'));
  assert.strictEqual(clipped, `${'é'.repeat(59)}`, '118 bytes of é, then 日 (3 bytes) would straddle 120 — dropped whole');
  assert.strictEqual(clipHead('one line\nsecond'), 'one line');
  const ring = createFiledRing();
  const root = mkTmpRoot('clx-fileview-');
  const p = writeAt(root, 'x.md', 'x');
  ring.note({ path: p, kind: 'intent', head, bytes: 1, ts: 1 });
  assert.strictEqual(ring.list()[0].head, clipped, 'the ring applies the same cap on note()');
});

test('spillHead: intent head + first line of the file; prose spills say prose', () => {
  const root = mkTmpRoot('clx-fileview-');
  const p = writeAt(root, 'x.md', 'Regenerate the append prompt\nlong body');
  assert.strictEqual(spillHead(p, { verb: 'task.add', head: 'task add hand' }), '[agent:task add hand] Regenerate the append prompt');
  assert.strictEqual(spillHead(p, { verb: 'prose', head: null }), 'prose');
  assert.deepStrictEqual(sansTs(filedEntry(p, 'handoff', 'handoff')), { path: p, kind: 'handoff', head: 'handoff', bytes: fs.statSync(p).size });
});

function writerFixture() {
  const root = mkTmpRoot('clx-fileview-');
  const notified = [];
  const spilled = [];
  let n = 0;
  const m = mk({
    REGISTRY_DIR: root,
    MSG_DIR: path.join(root, 'messages'),
    PENDING_DIR: path.join(root, 'pending'),
    OUTBOX_DIR: path.join(root, 'outbox'),
    path,
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    MSG_MAX_AGE: 1800,
    MSG_SPILL_THRESHOLD: 500,
    spillToFile: (sender, body, recipient) => {
      const dir = path.join(root, 'messages', recipient);
      fs.mkdirSync(dir, { recursive: true });
      const fpath = path.join(dir, `msg-${process.pid}-${++n}.txt`);
      fs.writeFileSync(fpath, `From: ${sender}\nTime: 00:00:00\nSize: ${body.length} bytes\n\n${body}`);
      spilled.push(fpath);
      return fpath;
    },
    getRemoteServer: () => ({ notifyFiled: (name) => notified.push(name) }),
    parseIntent, looksLikeIntent,
    log: { info() {}, debug() {}, warn() {}, error() {} },
  });
  const seat = (name) => {
    const s = { name, agentType: 'claude', workspaceId: 'ws1', filedRing: createFiledRing() };
    m.sessions.set(name, s);
    return s;
  };
  return { m, root, notified, spilled, seat };
}

test('writer: _handoffText notes a handoff entry whose path is byte-identical to the transcript literal it returns', () => {
  const h = writerFixture();
  const s = h.seat('lead');
  const body = `Continue the ticket\n${'x'.repeat(2000)}`;
  const text = h.m._handoffText(s, body, { snapshot: false });
  const m = text.match(/^Continue from your handoff: @(\S+) $/);
  assert.ok(m, `ENTER: the handoff was spilled: ${text.slice(0, 60)}`);
  const entries = s.filedRing.list();
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].path, m[1], 'the literal in the injected text');
  assert.deepStrictEqual(sansTs(entries[0]), {
    path: spillPathFor(h.root, 'lead', path.basename(m[1], '.md')), kind: 'handoff', head: 'handoff', bytes: fs.statSync(m[1]).size,
  });
  assert.ok(path.isAbsolute(entries[0].path) && !entries[0].path.startsWith('~'));
  assert.deepStrictEqual(h.notified, ['lead'], 'notifyFiled fired once for the seat');
});

test('writer: _buildDeliveryText message spill notes a message entry at exactly the spillToFile return, head From: <sender>', () => {
  const h = writerFixture();
  h.seat('lead');
  const bob = h.seat('bob');
  const body = 'y'.repeat(900);
  const durable = path.join(h.root, 'spill', 'bob', 'messages', `msg-${process.pid}-1.txt`);
  fs.mkdirSync(path.dirname(durable), { recursive: true });
  fs.writeFileSync(durable, body);
  const text = h.m._buildDeliveryText(bob, 'lead', body, 'dm');
  const m = text.match(/attached: @(\S+) /);
  assert.ok(m, `ENTER: the message was spilled: ${text.slice(0, 80)}`);
  assert.strictEqual(h.spilled.length, 1);
  assert.strictEqual(durableMessageCopyOf(h.spilled[0], path), durable, 'ENTER: the durable copy of this spill is on disk');
  const [entry] = bob.filedRing.list();
  assert.strictEqual(entry.path, h.spilled[0], 'entry.path === spillToFile(...) return');
  assert.strictEqual(entry.path, m[1], 'and the literal in the delivery text');
  assert.deepStrictEqual(sansTs(entry), { path: h.spilled[0], kind: 'message', head: 'From: lead', bytes: fs.statSync(h.spilled[0]).size });
  assert.deepStrictEqual(h.notified, ['bob']);
});

test('writer: rejected and denied intent bodies are message entries at the spillToFile return', () => {
  const h = writerFixture();
  const s = h.seat('lead');
  const out = h.m._spillRejectedPayload(s, 'dm', 'z'.repeat(50));
  assert.ok(out.includes(h.spilled[0]), 'ENTER: the reply names the file');
  assert.deepStrictEqual(sansTs(s.filedRing.list()[0]), {
    path: h.spilled[0], kind: 'message', head: 'From: dm (rejected)', bytes: fs.statSync(h.spilled[0]).size,
  });
  assert.deepStrictEqual(h.notified, ['lead']);
});

test('writer: the wire spill listener notes an intent entry at spillPathFor(REGISTRY_DIR, agent, id) — the tee pointer literal', async () => {
  const h = writerFixture();
  h.m._publishAgentText = () => {};
  h.m._maybeSpeak = () => {};
  h.m._maybeDeliverDigest = () => {};
  h.m._maybeRearmHold = () => {};
  h.m._maybeFireCompactLatch = () => {};
  h.m._shadowLog = () => {};
  const broadcasts = [];
  h.m._broadcast = (ch, msg) => broadcasts.push(msg);
  const s = h.seat('a');
  const id = writeSpill(h.root, 'a', `Regenerate the append prompt\n${'w'.repeat(1500)}`);
  assert.ok(id, 'ENTER: a spill file exists');
  const wire = await h.m._ensureWire();
  try {
    wire.emit('spill', { agent: 'a', verb: 'task.add', head: 'task add hand', id, bytes: 1529 });
    const expected = spillPathFor(h.root, 'a', id);
    const row = broadcasts.find((b) => b.type === 'spill');
    assert.strictEqual(row.path, expected, 'ENTER: the transcript pointer names this path');
    assert.deepStrictEqual(sansTs(s.filedRing.list()[0]), {
      path: expected, kind: 'intent', head: '[agent:task add hand] Regenerate the append prompt', bytes: fs.statSync(expected).size,
    });
    assert.deepStrictEqual(h.notified, ['a']);
    wire.emit('spill', { agent: 'a', verb: 'prose', head: null, id: 'fedcba9876543210', bytes: 1200 });
    assert.strictEqual(s.filedRing.has(spillPathFor(h.root, 'a', 'fedcba9876543210')), true);
  } finally {
    await wire.close();
    if (h.m._holdKeeper) h.m._holdKeeper.stop();
  }
});

test('create() seeds session.filedRing from the running host\'s REGISTRY_DIR (spill + messages), not a literal ~/.clodex', () => {
  const h = writerFixture();
  const sp = writeAt(path.join(h.root, 'spill', 'seat'), '00000000000000aa.md', 'Old spill title\nbody', T + 1000);
  const mp = writeAt(path.join(h.root, 'messages', 'seat'), 'msg-9-1.txt', 'From: lead\n\nbody', T + 2000);
  const ring = h.m._seedFiledRing('seat');
  assert.deepStrictEqual(ring.list().map((e) => [e.path, e.kind, e.head]), [[mp, 'message', 'From: lead'], [sp, 'intent', 'Old spill title']]);
  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');
  assert.match(src, /fileTouches: \[\],\n\s*filedRing: this\._seedFiledRing\(name\),/, 'attached in create() beside fileTouches, so resume seeds too');
});

test('peekFile: offset/length echo, clamp to PEEK_MAX_BYTES, truncated, and the default call keeps the old shape', () => {
  const root = mkTmpRoot('clx-fileview-');
  const p = writeAt(root, 'a.txt', 'hello world, this is text');
  const whole = peekFile(p);
  assert.deepStrictEqual(whole, { ok: true, path: p, size: 25, mtime: Math.trunc(fs.statSync(p).mtimeMs), offset: 0, length: 25, truncated: false, binary: false, content: 'hello world, this is text', editable: true });
  const part = peekFile(p, { offset: 6, length: 5 });
  assert.deepStrictEqual([part.offset, part.length, part.truncated, part.content], [6, 5, true, 'world']);
  const tail = peekFile(p, { offset: 20, length: 100 });
  assert.deepStrictEqual([tail.offset, tail.length, tail.truncated, tail.content], [20, 5, false, ' text']);
  const past = peekFile(p, { offset: 99 });
  assert.deepStrictEqual([past.length, past.truncated, past.content], [0, false, '']);
  const big = writeAt(root, 'big.txt', 'a'.repeat(PEEK_MAX_BYTES + 10));
  const capped = peekFile(big, { length: PEEK_MAX_BYTES * 4 });
  assert.deepStrictEqual([capped.length, capped.truncated], [PEEK_MAX_BYTES, true], 'length is clamped and echoed');
  assert.strictEqual(peekFile(big).truncated, true, 'old callers: truncated when the file exceeds the cap');
  const junk = peekFile(p, { offset: 'x', length: -4 });
  assert.deepStrictEqual([junk.offset, junk.length], [0, 25], 'garbage opts fall back to the defaults');
});

test('peekFile: CRLF and non-UTF-8 text views as before but is marked not editable, with the reason', () => {
  const root = mkTmpRoot('clx-fileview-');
  const lf = writeAt(root, 'lf.txt', 'caf\u00e9\nline\n');
  assert.deepStrictEqual(peekFile(lf), {
    ok: true, path: lf, size: 11, mtime: Math.trunc(fs.statSync(lf).mtimeMs), offset: 0, length: 11,
    truncated: false, binary: false, content: 'caf\u00e9\nline\n', editable: true,
  });
  const crlf = writeAt(root, 'crlf.txt', 'one\r\ntwo\r\n');
  assert.deepStrictEqual(peekFile(crlf), {
    ok: true, path: crlf, size: 10, mtime: Math.trunc(fs.statSync(crlf).mtimeMs), offset: 0, length: 10,
    truncated: false, binary: false, content: 'one\r\ntwo\r\n', editable: false, encoding: 'crlf',
  });
  const latin1 = writeAt(root, 'latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xE9, 0x0A]));
  assert.deepStrictEqual(peekFile(latin1), {
    ok: true, path: latin1, size: 5, mtime: Math.trunc(fs.statSync(latin1).mtimeMs), offset: 0, length: 5,
    truncated: false, binary: false, content: 'caf\uFFFD\n', editable: false, encoding: 'non-utf8',
  });
});

test('file-tab: an encoding refusal shows a disabled Edit with its reason', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'file-tab.js'), 'utf8');
  assert.match(src, /const ENCODING_REFUSALS = \{ crlf: 'CRLF file — not editable here', 'non-utf8': 'Not UTF-8 — not editable here' \};/);
  assert.match(src, /ENCODING_REFUSALS\[peekRes\.encoding\]/);
  assert.match(src, /editBtn\.style\.display = \(canEdit\(\) \|\| hasBuffer\(\) \|\| refusal\) \? '' : 'none';/);
  assert.match(src, /editBtn\.disabled = !!refusal;/);
  assert.match(src, /editBtn\.title = refusal \|\| '';/);
});

const PNG_1X1 = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A4944415478DA63000100000500010D0A2DB40000000049454E44AE426082', 'hex');

test('peekFile: a PNG under IMAGE_MAX_BYTES comes back whole as base64 with its media type', () => {
  assert.strictEqual(PNG_1X1.length, 67);
  const root = mkTmpRoot('clx-fileview-');
  const p = writeAt(root, 'dot.png', PNG_1X1);
  assert.deepStrictEqual(peekFile(p, { offset: 10, length: 4 }), {
    ok: true, path: p, size: 67, mtime: Math.trunc(fs.statSync(p).mtimeMs), offset: 0, length: 67,
    truncated: false, binary: true, image: 'image/png', content: PNG_1X1.toString('base64'),
  });
  const edgeBytes = Buffer.concat([PNG_1X1, Buffer.alloc(IMAGE_MAX_BYTES - 67, 0x41)]);
  const edge = writeAt(root, 'edge.png', edgeBytes);
  assert.deepStrictEqual(peekFile(edge), {
    ok: true, path: edge, size: IMAGE_MAX_BYTES, mtime: Math.trunc(fs.statSync(edge).mtimeMs), offset: 0, length: IMAGE_MAX_BYTES,
    truncated: false, binary: true, image: 'image/png', content: edgeBytes.toString('base64'),
  });
  const big = writeAt(root, 'big.png', Buffer.concat([PNG_1X1, Buffer.alloc(IMAGE_MAX_BYTES, 0x41)]));
  assert.deepStrictEqual(peekFile(big), {
    ok: true, path: big, size: 67 + IMAGE_MAX_BYTES, mtime: Math.trunc(fs.statSync(big).mtimeMs), offset: 0, length: 0,
    truncated: false, binary: true, image: 'image/png', content: null,
  });
  const svg = writeAt(root, 'a.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
  const s = peekFile(svg);
  assert.deepStrictEqual([s.binary, s.image, s.content.startsWith('<svg')], [false, undefined, true], 'SVG stays source text');
});

test('file-tab paints an image peek as a file-peek-image <img> with a data: src, before the binary note', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'file-tab.js'), 'utf8');
  const paint = src.slice(src.indexOf('function paintFile('));
  assert.match(paint, /if \(peekRes\.image && peekRes\.content\) return paintImage\(\);[\s\S]*if \(peekRes\.binary\)/,
    'the image branch must run before the "Binary file — use Open" note');
  assert.match(src, /el\(doc, 'img', 'file-peek-image'\)/);
  assert.match(src, /img\.src = 'data:' \+ peekRes\.image \+ ';base64,' \+ peekRes\.content;/);
});

test('file-tab: an image that fails to decode paints a note, and an image peek opens on the File view over a diff', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'file-tab.js'), 'utf8');
  const paintImage = src.slice(src.indexOf('function paintImage('), src.indexOf('function paintFile('));
  assert.ok(paintImage.includes("img.addEventListener('error', () => paintNote(`Image could not be decoded — ${useHint}`));"));
  const dv = src.slice(src.indexOf('function defaultView('), src.indexOf('function paintNote('));
  assert.match(dv, /if \(peekRes && peekRes\.image\) return 'file';\n\s*return \(diffRes/);
});

test('imageMediaType: magic bytes for PNG, JPEG, GIF and WebP; RIFF that is not WebP and short heads are null', () => {
  const rows = [
    [PNG_1X1.subarray(0, 12), 'image/png'],
    [Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), 'image/jpeg'],
    [Buffer.from('GIF87a'), 'image/gif'],
    [Buffer.from('GIF89a'), 'image/gif'],
    [Buffer.from('GIF8xyz notes'), null],
    [Buffer.from('GIF8'), null],
    [Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'latin1'), 'image/webp'],
    [Buffer.from('RIFF\x00\x00\x00\x00WAVE', 'latin1'), null],
    [Buffer.from('RIFF'), null],
    [Buffer.from([0x89, 0x50, 0x4E, 0x47]), null],
    [Buffer.from('hello'), null],
    [Buffer.alloc(0), null],
  ];
  for (const [buf, want] of rows) assert.strictEqual(imageMediaType(buf), want, buf.toString('hex'));
});

test('peekFile: a cut inside a multibyte sequence trims back to the boundary and reports the trimmed length', () => {
  const root = mkTmpRoot('clx-fileview-');
  const p = writeAt(root, 'u.txt', 'ab日本語cd');
  const r = peekFile(p, { offset: 0, length: 4 });
  assert.deepStrictEqual([r.length, r.content, r.truncated], [2, 'ab', true], '4 cuts 日 (bytes 2-4) in half: trimmed by 2');
  const r2 = peekFile(p, { offset: 0, length: 6 });
  assert.deepStrictEqual([r2.length, r2.content], [5, 'ab日'], '6 cuts 本 after one byte: trimmed by 1');
  assert.ok(!r.content.includes('�') && !r2.content.includes('�'));
  const r3 = peekFile(p, { offset: 5, length: 3 });
  assert.deepStrictEqual([r3.length, r3.content], [3, '本']);
  const four = writeAt(root, 'e.txt', 'x😀y');
  const r4 = peekFile(four, { length: 3 });
  assert.deepStrictEqual([r4.length, r4.content], [1, 'x'], 'a 4-byte sequence cut at 2 of 4 is dropped whole');
  assert.strictEqual(utf8CutAt(Buffer.from('😀'), 4), 4);
  assert.strictEqual(peekFile(four).content, 'x😀y', 'no trim at EOF');
});

test('peekFile: an offset inside a multibyte sequence moves FORWARD to the next boundary and the moved offset is echoed', () => {
  const root = mkTmpRoot('clx-fileview-');
  const p = writeAt(root, 'e.txt', 'é'.repeat(10));
  const r = peekFile(p, { offset: 5, length: 5 });
  assert.deepStrictEqual([r.offset, r.length, r.content, r.truncated], [6, 4, 'éé', true], 'the contract example: offset 5 length 5 → offset 6 length 4');
  const r2 = peekFile(p, { offset: 19, length: 5 });
  assert.deepStrictEqual([r2.offset, r2.length, r2.content, r2.truncated], [20, 0, '', false], 'a trailing continuation byte moves to EOF');
  const mixed = writeAt(root, 'm.txt', 'a日b😀cé日😀z');
  const bytes = fs.readFileSync(mixed);
  const parts = [];
  let at = 0;
  for (let i = 0; i < 64; i += 1) {
    const step = peekFile(mixed, { offset: at, length: 5 });
    assert.ok(step.ok && !step.content.includes('\uFFFD'), `step ${i} clean`);
    assert.strictEqual(step.offset, at, 'a client resuming from echoed offset + length always lands on a boundary');
    parts.push(step.content);
    at = step.offset + step.length;
    if (!step.truncated) break;
  }
  assert.strictEqual(Buffer.concat(parts.map((c) => Buffer.from(c, 'utf8'))).equals(bytes), true, 'the resume loop reassembles the file byte-identically');
  assert.strictEqual(at, bytes.length);
});

test('peekFile: binary detection and every error code', () => {
  const root = mkTmpRoot('clx-fileview-');
  const bin = writeAt(root, 'b.bin', Buffer.concat([Buffer.from([0x41, 0x00, 0x42]), Buffer.alloc(100, 0x43)]));
  const b = peekFile(bin);
  assert.deepStrictEqual(b, { ok: true, path: bin, size: 103, mtime: Math.trunc(fs.statSync(bin).mtimeMs), offset: 0, length: 0, truncated: false, binary: true, content: null });
  const ranged = peekFile(bin, { offset: 1, length: 4 });
  assert.deepStrictEqual([ranged.offset, ranged.length, ranged.truncated, ranged.binary, ranged.content, ranged.size], [0, 0, false, true, null, 103], 'a binary reply carries no range whatever was asked');
  const nf = peekFile(path.join(root, 'nope.txt'));
  assert.deepStrictEqual([nf.ok, nf.code], [false, 'not-found']);
  const dir = peekFile(root);
  assert.deepStrictEqual([dir.ok, dir.code], [false, 'not-a-file']);
  const target = writeAt(root, 't.txt', 'target');
  fs.symlinkSync(target, path.join(root, 'link.txt'));
  const link = peekFile(path.join(root, 'link.txt'));
  assert.deepStrictEqual([link.ok, link.content], [true, 'target'], 'the desktop viewer follows a symlinked file, as the old statSync peek did');
  const big = writeAt(root, 'late-nul.txt', `${'a'.repeat(9000)}\0`);
  const late = peekFile(big, { offset: 8500 });
  assert.deepStrictEqual([late.binary, late.offset, late.content.length], [false, 8500, 501], 'a NUL past the first 8 KB never flips a text file to binary mid-read');
  assert.strictEqual(peekFile(big, { length: 5 }).binary, false);
  const early = writeAt(root, 'early-nul.txt', `${'b'.repeat(10)}\0${'c'.repeat(200)}`);
  const ranged2 = peekFile(early, { offset: 100 });
  assert.deepStrictEqual([ranged2.binary, ranged2.offset, ranged2.length, ranged2.content], [true, 0, 0, null], 'a NUL in the first 8 KB is binary from any offset');
  assert.strictEqual(peekFile(early, { length: 5 }).binary, true, 'a short range at 0 still sniffs the head');
  const dev = peekFile('/dev/null');
  assert.deepStrictEqual([dev.ok, dev.code], [false, 'not-a-file']);
  const closed = writeAt(root, 'c.txt', 'secret');
  fs.chmodSync(closed, 0o000);
  const un = peekFile(closed);
  fs.chmodSync(closed, 0o600);
  if (process.getuid && process.getuid() !== 0) assert.deepStrictEqual([un.ok, un.code], [false, 'unreadable']);
  assert.ok(typeof nf.error === 'string' && typeof dir.error === 'string');
});

function wiringFixture({ registry, cwd, session, fs: fsDep = fs, deps: extra = {} }) {
  const manager = { sessions: new Map([[session.name, session]]) };
  const peeks = [];
  const diffs = [];
  let srv = null;
  const deps = {
    path, fs: fsDep, os: tmpHomeOs(),
    log: { info() {}, error() {}, warn() {} },
    DEFAULT_WORKSPACE_ID: 'default',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: registry, MSG_DIR: path.join(registry, 'messages'), OUTBOX_DIR: path.join(registry, 'outbox'), SELF_LABEL: 'testbox',
    parseCtxFile: () => null, ensureDir: () => {}, homeRelativize: (x) => x,
    claimOutbox: () => [], listOutboxOrigins: () => [],
    manager, proxyPoller: { snapshot: () => null },
    loadManifest: () => { throw new Error('no team'); },
    restartClodex: () => {}, restartSession: () => {}, peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }), applySessionArgs: () => ({ ok: true }),
    readSkillCatalog: () => ({ ok: false }), applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {}, fetchProxyReport: () => {}, fetchProxyBust: () => {},
    fetchSessionFiles: () => ({ ok: true }),
    fetchFilePeek: (p, opts) => { peeks.push([p, opts]); return peekFile(p, opts); },
    fetchFileDiff: (name, p) => { diffs.push([name, p]); return { ok: true, diff: '' }; },
    CLAUDE_TOOLS: [],
    getPromptLibrary: () => ({ list: () => [] }), getAgentLibrary: () => ({ list: () => [] }), getSkillLibrary: () => ({ list: () => [] }),
    getPersistence: () => ({ get: () => undefined }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0 }) }),
    getWorkspaces: () => ({ get: () => ({}) }),
    getRemoteServer: () => srv, setRemoteServer: (v) => { srv = v; }, setRemoteError: () => {},
    readRemoteEnvToken: () => null, resolveRemoteToken: (a, b) => a || b || null,
    appVersion: '9.9.9', isPackaged: () => false,
    ...extra,
  };
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try { createRemoteWiring(deps).syncRemoteServer(); } finally { remoteMod.RemoteServer = orig; }
  return { query: opts.query, peeks, diffs };
}

test('confinement (remote query only): cwd, spill, messages and task dirs of the RUNNING registry are readable; anything else is outside', () => {
  const registry = mkTmpRoot('clx-fileview-');
  const cwd = mkTmpRoot('clx-fileview-');
  const outsideRoot = mkTmpRoot('clx-fileview-');
  const session = { name: 'seat', agentType: 'claude', cwd, filedRing: createFiledRing() };
  const f = wiringFixture({ registry, cwd, session });
  const inCwd = writeAt(path.join(cwd, 'src'), 'a.js', 'const a = 1;');
  const r = f.query('seat', 'filePeek', { path: inCwd, offset: 6, length: 1 });
  assert.deepStrictEqual([r.ok, r.offset, r.length, r.content], [true, 6, 1, 'a'], 'inside cwd, with the range passed through');
  const spill = writeAt(spillDirFor(registry, 'seat'), '00000000000000ab.md', 'spilled');
  assert.strictEqual(f.query('seat', 'filePeek', { path: spill }).ok, true, 'spill dir of THIS registry');
  const msg = writeAt(path.join(registry, 'messages', 'seat'), 'msg-1-1.txt', 'From: x\n\nbody');
  assert.strictEqual(f.query('seat', 'filePeek', { path: msg }).ok, true, 'messages dir of THIS registry');
  const task = writeAt(path.join(projectDirFor(registry, cwd), 'tasks', 't1'), 'JOURNAL.md', 'journal');
  assert.strictEqual(f.query('seat', 'filePeek', { path: task }).ok, true, 'project task artifacts');
  const homeMsg = path.join(os.homedir(), '.clodex', 'messages', 'seat', 'msg-0-0.txt');
  const home = f.query('seat', 'filePeek', { path: homeMsg });
  assert.strictEqual(home.code, 'outside', 'a ~/.clodex path is never a root of a non-default registry, whether or not it exists');
  assert.strictEqual(f.query('seat', 'filePeek', { path: '/etc/definitely-not-here' }).code, 'outside', 'confinement decides before existence: no existence oracle');
  assert.strictEqual(f.query('seat', 'filePeek', { path: '/etc/hosts' }).code, 'outside');
  assert.strictEqual(f.query('seat', 'filePeek', { path: path.join(outsideRoot, 'nope', 'deeper.txt') }).code, 'outside', 'a missing path under a missing dir is still outside');
  const otherSpill = writeAt(path.join(registry, 'spill', 'other'), '00000000000000ac.md', 'not yours');
  assert.strictEqual(f.query('seat', 'filePeek', { path: otherSpill }).code, 'outside', 'another seat\'s spill dir');
  const out = writeAt(outsideRoot, 'id_rsa', 'secret');
  const dotdot = f.query('seat', 'filePeek', { path: path.join(cwd, 'src', '..', '..', path.basename(outsideRoot), 'id_rsa') });
  assert.deepStrictEqual([dotdot.ok, dotdot.code], [false, 'outside'], '../../ escape');
  assert.strictEqual(f.query('seat', 'filePeek', { path: out }).code, 'outside');
  fs.symlinkSync(out, path.join(cwd, 'link'));
  const link = f.query('seat', 'filePeek', { path: path.join(cwd, 'link') });
  assert.deepStrictEqual([link.ok, link.code], [false, 'outside'], 'a symlink inside cwd to an outside target is outside');
  fs.symlinkSync(inCwd, path.join(cwd, 'inner-link'));
  const inner = f.query('seat', 'filePeek', { path: path.join(cwd, 'inner-link') });
  assert.deepStrictEqual([inner.ok, inner.code], [false, 'not-a-file'], 'a symlink to an inside target is refused over the remote path');
  assert.strictEqual(r.path, inCwd, 'the reply echoes the requested literal, not the realpath');
  assert.strictEqual(f.peeks[0][0], fs.realpathSync(inCwd), 'while the read itself opens the realpath');
  assert.strictEqual(f.query('seat', 'filePeek', { path: 'relative/x' }).code, 'outside');
  const missing = f.query('seat', 'filePeek', { path: path.join(cwd, 'nope.txt') });
  assert.deepStrictEqual([missing.ok, missing.code], [false, 'not-found']);
  session.filedRing.note({ path: path.join(cwd, 'nope.txt'), kind: 'intent', head: 'h', bytes: 1, ts: 1 });
  const gone = f.query('seat', 'filePeek', { path: path.join(cwd, 'nope.txt') });
  assert.deepStrictEqual([gone.ok, gone.code], [false, 'gone'], 'listed in filed, since removed');
  const sweptMsg = path.join(registry, 'messages', 'seat', 'msg-1-1.txt');
  fs.rmSync(path.join(registry, 'messages', 'seat'), { recursive: true });
  session.filedRing.note({ path: sweptMsg, kind: 'message', head: 'From: x', bytes: 1, ts: 1 });
  assert.strictEqual(f.query('seat', 'filePeek', { path: sweptMsg }).code, 'gone', 'a root swept whole still confines, so a listed file under it is gone, not outside');
  const sweptWithCopy = path.join(registry, 'messages', 'seat', 'msg-1-2.txt');
  writeAt(path.join(registry, 'spill', 'seat', 'messages'), 'msg-1-2.txt', 'From: y\n\nkept');
  const kept = f.query('seat', 'filePeek', { path: sweptWithCopy });
  assert.deepStrictEqual([kept.ok, kept.path, kept.content], [true, sweptWithCopy, 'From: y\n\nkept'], 'a swept message literal peeks its durable copy under the literal identity');
  fs.symlinkSync(out, path.join(registry, 'spill', 'seat', 'messages', 'msg-1-4.txt'));
  const escaped = f.query('seat', 'filePeek', { path: path.join(registry, 'messages', 'seat', 'msg-1-4.txt') });
  assert.deepStrictEqual([escaped.ok, escaped.code], [false, 'outside'], 'the durable copy\'s realpath is confined, not the literal\'s');
  assert.strictEqual(f.query('seat', 'filePeek', { path: path.join(registry, 'messages', 'seat', 'other.txt') }).code, 'not-found');
  assert.strictEqual(f.query('seat', 'filePeek', { path: path.join(cwd, 'src') }).code, 'not-a-file', 'a directory inside cwd');
  assert.strictEqual(f.query('seat', 'filePeek', { path: cwd }).code, 'not-a-file', 'the root itself is a directory, not outside');
  assert.deepStrictEqual(f.query('seat', 'fileDiff', { path: out }), { ok: false, code: 'outside', error: 'path is outside what this seat may read over the phone-access server' });
  assert.strictEqual(f.query('seat', 'fileDiff', { path: inCwd }).ok, true);
  assert.deepStrictEqual(f.diffs, [['seat', inCwd]], 'fileDiff still receives the requested path');
  assert.ok(f.peeks.every(([p]) => path.isAbsolute(p)));
  assert.strictEqual(f.query('seat', 'files').ok, true);
});

test('a remote filePeek ignores tail: the reply is the start of the file', () => {
  const registry = mkTmpRoot('clx-fileview-');
  const cwd = mkTmpRoot('clx-fileview-');
  const session = { name: 'seat', agentType: 'claude', cwd, filedRing: createFiledRing() };
  const f = wiringFixture({ registry, cwd, session });
  const long = writeAt(cwd, 'long.txt', `first\n${'x'.repeat(PEEK_MAX_BYTES)}\nlast\n`);
  const r = f.query('seat', 'filePeek', { path: long, tail: true });
  assert.deepStrictEqual(f.peeks[0][1], { offset: undefined, length: undefined, raw: false });
  assert.deepStrictEqual([r.offset, r.truncated, 'tail' in r, r.content.slice(0, 6)], [0, true, false, 'first\n']);
});

test('remote filePeek forwards raw with offset/length, and a raw read of an image over the preview cap answers base64 bytes', () => {
  const registry = mkTmpRoot('clx-fileview-');
  const cwd = mkTmpRoot('clx-fileview-');
  const session = { name: 'seat', agentType: 'claude', cwd, filedRing: createFiledRing() };
  const f = wiringFixture({ registry, cwd, session });
  const big = writeAt(cwd, 'big.png', Buffer.concat([PNG_1X1, Buffer.alloc(IMAGE_MAX_BYTES, 0x41)]));
  const r = f.query('seat', 'filePeek', { path: big, raw: true, offset: 8, length: 4 });
  assert.deepStrictEqual(f.peeks[0][1], { offset: 8, length: 4, raw: true });
  assert.deepStrictEqual([r.ok, r.path, r.offset, r.length, r.truncated, r.image, Buffer.from(r.content, 'base64').toString('hex')],
    [true, big, 8, 4, true, 'image/png', '0000000d']);
  const plain = f.query('seat', 'filePeek', { path: big, raw: 'yes' });
  assert.deepStrictEqual(f.peeks[1][1], { offset: undefined, length: undefined, raw: false }, 'only a literal true asks for raw');
  assert.strictEqual(plain.content, null);
  const outside = f.query('seat', 'filePeek', { path: '/etc/hosts', raw: true, offset: 0, length: 10 });
  assert.strictEqual(outside.code, 'outside', 'raw does not bypass confinement');
});

test('mtime is integral on both filePeek shapes and on a seeded filed[].ts, whatever the filesystem holds', () => {
  const root = mkTmpRoot('clx-fileview-');
  const frac = T + 448.5999;
  const text = writeAt(root, 'frac.txt', 'text', frac);
  const bin = writeAt(root, 'frac.bin', Buffer.from([0x41, 0x00, 0x42]), frac);
  assert.strictEqual(Number.isInteger(fs.statSync(text).mtimeMs), false, 'the fixture filesystem really keeps the fraction');
  const t = peekFile(text);
  const b = peekFile(bin);
  assert.deepStrictEqual([t.binary, Number.isInteger(t.mtime), t.mtime], [false, true, T + 448]);
  assert.deepStrictEqual([b.binary, Number.isInteger(b.mtime), b.mtime], [true, true, T + 448]);
  const ring = createFiledRing();
  assert.strictEqual(seedFiledRing(ring, [{ dir: root, kind: 'intent' }]), 2);
  assert.ok(ring.list().every((e) => Number.isInteger(e.ts)), `filed[].ts: ${ring.list().map((e) => e.ts)}`);
});

test('writeFilePeek returns the integral mtime the next save is vetted against', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  const start = src.indexOf('function writeFilePeek(');
  assert.ok(start > 0, 'ENTER: writeFilePeek is found by this anchor');
  const body = src.slice(start, src.indexOf('\n}\n', start) + 2);
  const { vetFileWrite } = require('../file-edit');
  const cwd = mkTmpRoot('clx-fileview-');
  const file = writeAt(cwd, 'a.txt', 'one');
  const manager = { sessions: new Map([['seat', { cwd }]]) };
  const writeFilePeek = new Function('manager', 'vetFileWrite', 'fs', 'path', 'PEEK_MAX_BYTES', `${body}\nreturn writeFilePeek;`)(manager, vetFileWrite, fs, path, PEEK_MAX_BYTES);
  const first = writeFilePeek('seat', file, 'two', null);
  assert.strictEqual(first.ok, true, `ENTER: the first save wrote (${first.error})`);
  assert.strictEqual(Number.isInteger(fs.statSync(file).mtimeMs), false, 'ENTER: the filesystem keeps a fraction on the write');
  assert.strictEqual(Number.isInteger(first.mtime), true, `mtime ${first.mtime}`);
  const second = writeFilePeek('seat', file, 'three', first.mtime);
  assert.deepStrictEqual([second.ok, second.error], [true, undefined]);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'three');
  const late = writeAt(cwd, 'late.txt', 'a'.repeat(9000) + '\r\n');
  assert.deepStrictEqual(writeFilePeek('seat', late, 'b', null), { ok: false, error: 'File uses CRLF line endings — edit it outside Clodex' });
  assert.strictEqual(fs.readFileSync(late, 'utf8'), 'a'.repeat(9000) + '\r\n');
});

function writeFilePeekWith(cwd, shimOf) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  const start = src.indexOf('function writeFilePeek(');
  assert.ok(start > 0, 'ENTER: writeFilePeek is found by this anchor');
  const body = src.slice(start, src.indexOf('\n}\n', start) + 2);
  const { vetFileWrite } = require('../file-edit');
  const manager = { sessions: new Map([['seat', { cwd }]]) };
  const shim = { ...fs, ...shimOf(fs) };
  return new Function('manager', 'vetFileWrite', 'fs', 'path', 'PEEK_MAX_BYTES', `${body}\nreturn writeFilePeek;`)(manager, vetFileWrite, shim, path, PEEK_MAX_BYTES);
}

function writeFilePeekWithSwap(cwd, swap) {
  let swapped = false;
  let calls = 0;
  const fn = writeFilePeekWith(cwd, (real) => ({
    realpathSync: (p, ...rest) => {
      calls += 1;
      if (calls === 3 && !swapped) { swapped = true; swap(); }
      return real.realpathSync(p, ...rest);
    },
  }));
  return { fn, swappedYet: () => swapped };
}

function writeFilePeekSwapAfterOpen(cwd, swap) {
  let swapped = false;
  const fn = writeFilePeekWith(cwd, (real) => ({
    openSync: (...args) => {
      const fd = real.openSync(...args);
      if (!swapped) { swapped = true; swap(); }
      return fd;
    },
  }));
  return { fn, swappedYet: () => swapped };
}

test('writeFilePeek refuses when the vetted file is swapped for a symlink before the write', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const outsideRoot = mkTmpRoot('clx-fileview-');
  const file = writeAt(cwd, 'a.txt', 'one');
  const outside = writeAt(outsideRoot, 'outside.txt', 'keep');
  const { fn, swappedYet } = writeFilePeekWithSwap(cwd, () => { fs.unlinkSync(file); fs.symlinkSync(outside, file); });
  const r = fn('seat', file, 'pwned', null);
  assert.strictEqual(swappedYet(), true, 'ENTER: the swap ran after the vet');
  assert.deepStrictEqual(r, { ok: false, error: 'File changed under the editor — reload and retry' });
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.strictEqual(fs.readlinkSync(file), outside);
});

test('writeFilePeek refuses when the vetted file is replaced by a new inode before the write', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const file = writeAt(cwd, 'a.txt', 'one');
  const { fn, swappedYet } = writeFilePeekWithSwap(cwd, () => { fs.unlinkSync(file); fs.writeFileSync(file, 'fresh'); });
  const r = fn('seat', file, 'pwned', null);
  assert.strictEqual(swappedYet(), true, 'ENTER: the swap ran after the vet');
  assert.deepStrictEqual(r, { ok: false, error: 'File changed under the editor — reload and retry' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'fresh');
});

test('writeFilePeek refuses a file recreated at the vetted name right after the vet opened it', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const file = writeAt(cwd, 'a.txt', 'one');
  const { fn, swappedYet } = writeFilePeekSwapAfterOpen(cwd, () => { fs.unlinkSync(file); fs.writeFileSync(file, 'recreated'); });
  const r = fn('seat', file, 'pwned', null);
  assert.strictEqual(swappedYet(), true, 'ENTER: the swap ran after the vet opened the file');
  assert.deepStrictEqual(r, { ok: false, error: 'File changed under the editor — reload and retry' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'recreated');
});

test('writeFilePeek refuses when an ancestor directory is swapped for a symlink out after the realpath check', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const outsideRoot = mkTmpRoot('clx-fileview-');
  const file = writeAt(path.join(cwd, 'sub'), 'a.txt', 'one');
  const outside = writeAt(path.join(outsideRoot, 'sub'), 'a.txt', 'keep');
  let calls = 0;
  let swapped = false;
  const fn = writeFilePeekWith(cwd, (real) => ({
    realpathSync: (p, ...rest) => {
      calls += 1;
      if (calls !== 3) return real.realpathSync(p, ...rest);
      const answer = real.realpathSync(p, ...rest);
      fs.renameSync(path.join(cwd, 'sub'), path.join(cwd, 'sub-old'));
      fs.symlinkSync(path.join(outsideRoot, 'sub'), path.join(cwd, 'sub'));
      swapped = true;
      return answer;
    },
  }));
  const r = fn('seat', file, 'pwned', null);
  assert.strictEqual(swapped, true, 'ENTER: the ancestor swap ran after the post-vet realpath');
  assert.strictEqual(fs.realpathSync(file), fs.realpathSync(outside), 'ENTER: the vetted name now resolves outside the cwd');
  assert.deepStrictEqual(r, { ok: false, error: 'File changed under the editor — reload and retry' });
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.strictEqual(fs.readFileSync(path.join(cwd, 'sub-old', 'a.txt'), 'utf8'), 'one');
});

test('writeFilePeek refuses an ancestor swapped for a symlink out between the vet realpath and its open', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const outsideRoot = mkTmpRoot('clx-fileview-');
  const file = writeAt(path.join(cwd, 'sub'), 'a.txt', 'one');
  const outside = writeAt(path.join(outsideRoot, 'sub'), 'a.txt', 'keep');
  let swapped = false;
  const fn = writeFilePeekWith(cwd, (real) => ({
    openSync: (p, flags, ...rest) => {
      if (!swapped) {
        swapped = true;
        fs.renameSync(path.join(cwd, 'sub'), path.join(cwd, 'sub-old'));
        fs.symlinkSync(path.join(outsideRoot, 'sub'), path.join(cwd, 'sub'));
      }
      return real.openSync(p, flags, ...rest);
    },
  }));
  const r = fn('seat', file, 'pwned', null);
  assert.strictEqual(swapped, true, 'ENTER: the ancestor swap ran before the vet open');
  assert.strictEqual(fs.realpathSync(file), fs.realpathSync(outside), 'ENTER: the swap landed before the open');
  assert.deepStrictEqual(r, { ok: false, error: 'File changed under the editor — reload and retry' });
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.strictEqual(fs.readFileSync(path.join(cwd, 'sub-old', 'a.txt'), 'utf8'), 'one');
});

test('writeFilePeek answers a directory as not a regular file', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  fs.mkdirSync(path.join(cwd, 'd'));
  const fn = writeFilePeekWith(cwd, () => ({}));
  assert.deepStrictEqual(fn('seat', path.join(cwd, 'd'), 'x', null), { ok: false, error: 'Not a regular file' });
});

test('writeFilePeek refuses a leaf swapped for a symlink between the vet realpath and its open', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const outsideRoot = mkTmpRoot('clx-fileview-');
  const file = writeAt(cwd, 'a.txt', 'one');
  const outside = writeAt(outsideRoot, 'outside.txt', 'keep');
  let swapped = false;
  const opened = [];
  const fn = writeFilePeekWith(cwd, (real) => ({
    openSync: (p, flags, ...rest) => {
      if (!swapped) { swapped = true; fs.unlinkSync(file); fs.symlinkSync(outside, file); }
      const fd = real.openSync(p, flags, ...rest);
      opened.push(p);
      return fd;
    },
  }));
  const r = fn('seat', file, 'pwned', null);
  assert.strictEqual(swapped, true, 'ENTER: the leaf swap ran before the vet open');
  assert.deepStrictEqual(r, { ok: false, error: 'File changed under the editor — reload and retry' });
  assert.deepStrictEqual(opened, [], 'the open itself refused the symlinked leaf');
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'keep');
});

test('confinement follow-up: a non-traversable ancestor is outside, a loop is unreadable; a root itself and a dangling link inside cwd are not-a-file', () => {
  const registry = mkTmpRoot('clx-fileview-');
  const cwd = mkTmpRoot('clx-fileview-');
  const outsideRoot = mkTmpRoot('clx-fileview-');
  const session = { name: 'seat', agentType: 'claude', cwd, filedRing: createFiledRing() };
  const guarded = path.join(outsideRoot, 'guarded');
  const sealed = path.join(outsideRoot, 'sealed');
  const looped = path.join(outsideRoot, 'looped');
  const fail = (code) => Object.assign(new Error(`${code}: fixture`), { code });
  const throwsBelow = { [guarded]: 'EACCES', [sealed]: 'EPERM', [looped]: 'ELOOP' };
  const seen = [];
  const fakeFs = Object.create(fs, {
    realpathSync: {
      value: (p) => {
        seen.push(String(p));
        for (const [dir, code] of Object.entries(throwsBelow)) if (String(p) === dir || String(p).startsWith(dir + path.sep)) throw fail(code);
        return fs.realpathSync(p);
      },
    },
  });
  const f = wiringFixture({ registry, cwd, session, fs: fakeFs });
  const eacces = f.query('seat', 'filePeek', { path: path.join(guarded, 'deep', 'x.txt') });
  assert.deepStrictEqual([eacces.ok, eacces.code], [false, 'outside'], 'EACCES walks up and lands in the roots check, not in unreadable');
  assert.ok(seen.includes(outsideRoot), `walked up to ${outsideRoot}: ${seen}`);
  const eperm = f.query('seat', 'filePeek', { path: path.join(sealed, 'x.txt') });
  assert.deepStrictEqual([eperm.ok, eperm.code], [false, 'outside']);
  const eloop = f.query('seat', 'filePeek', { path: path.join(looped, 'x.txt') });
  assert.deepStrictEqual([eloop.ok, eloop.code], [false, 'unreadable'], 'ELOOP does not walk up');
  assert.strictEqual(f.query('seat', 'filePeek', { path: cwd }).code, 'not-a-file', 'the cwd root itself');
  const msgRoot = path.join(registry, 'messages', 'seat');
  fs.mkdirSync(msgRoot, { recursive: true });
  fs.mkdirSync(path.join(registry, 'messages', 'other'), { recursive: true });
  assert.strictEqual(f.query('seat', 'filePeek', { path: msgRoot }).code, 'not-a-file', 'the messages root itself');
  assert.strictEqual(f.query('seat', 'filePeek', { path: path.join(registry, 'messages', 'other') }).code, 'outside', 'a sibling of a root');
  assert.strictEqual(f.query('seat', 'filePeek', { path: `${cwd}2` }).code, 'outside', 'a sibling sharing the root\'s prefix');
  fs.symlinkSync(path.join(cwd, 'missing.txt'), path.join(cwd, 'dangling'));
  const dangling = f.query('seat', 'filePeek', { path: path.join(cwd, 'dangling') });
  assert.deepStrictEqual([dangling.ok, dangling.code], [false, 'not-a-file'], 'a dangling symlink inside cwd');
  fs.symlinkSync(path.join(outsideRoot, 'missing.txt'), path.join(outsideRoot, 'dangling'));
  const outLink = f.query('seat', 'filePeek', { path: path.join(outsideRoot, 'dangling') });
  assert.deepStrictEqual([outLink.ok, outLink.code], [false, 'outside'], 'a dangling symlink outside every root is outside, never not-a-file');
  assert.strictEqual(f.query('seat', 'filePeek', { path: path.join(cwd, 'nope.txt') }).code, 'not-found', 'a plain missing file inside cwd is still not-found');
  assert.strictEqual(f.peeks.length, 2, 'only the two roots reached the peek');
});

test('confinement: a non-traversable ancestor INSIDE a root answers unreadable (500), never not-found or gone; a vanished ancestor is still not-found', async () => {
  const registry = mkTmpRoot('clx-fileview-');
  const cwd = mkTmpRoot('clx-fileview-');
  const ring = createFiledRing();
  const session = { name: 'seat', agentType: 'claude', cwd, filedRing: ring };
  const locked = path.join(cwd, 'locked');
  const vanished = path.join(cwd, 'vanished');
  const fail = (code) => Object.assign(new Error(`${code}: fixture`), { code });
  const throwsBelow = { [locked]: 'EACCES', [vanished]: 'ENOENT' };
  const codeFor = (p) => { for (const [dir, code] of Object.entries(throwsBelow)) if (String(p) === dir || String(p).startsWith(dir + path.sep)) return code; return null; };
  const seen = [];
  const fakeFs = Object.create(fs, {
    realpathSync: { value: (p) => { seen.push(String(p)); const c = codeFor(p); if (c) throw fail(c); return fs.realpathSync(p); } },
    lstatSync: { value: (p, ...rest) => { const c = codeFor(p); if (c) throw fail(c); return fs.lstatSync(p, ...rest); } },
  });
  const f = wiringFixture({ registry, cwd, session, fs: fakeFs });
  const lockedFile = path.join(locked, 'x.txt');
  const eacces = f.query('seat', 'filePeek', { path: lockedFile });
  assert.deepStrictEqual([eacces.ok, eacces.code], [false, 'unreadable'], 'EACCES from lstat after an EACCES walk-up inside cwd is unreadable, not not-found');
  assert.ok(seen.includes(cwd), `walked up to ${cwd}: ${seen}`);
  ring.note({ path: lockedFile, kind: 'intent', head: 'h', bytes: 1, ts: 1 });
  const listed = f.query('seat', 'filePeek', { path: lockedFile });
  assert.deepStrictEqual([listed.ok, listed.code], [false, 'unreadable'], 'a ring entry does not turn EACCES into gone');
  const enoent = f.query('seat', 'filePeek', { path: path.join(vanished, 'x.txt') });
  assert.deepStrictEqual([enoent.ok, enoent.code], [false, 'not-found'], 'ENOENT from lstat after an ENOENT walk-up is still not-found');
  assert.strictEqual(f.peeks.length, 0);
  const server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    query: f.query,
  });
  await server.start();
  try {
    const { status, json } = await req(server, 'POST', '/api/sessions/seat/query', { kind: 'filePeek', args: { path: lockedFile } });
    assert.deepStrictEqual([status, json.ok, json.code], [500, false, 'unreadable']);
    const nf = await req(server, 'POST', '/api/sessions/seat/query', { kind: 'filePeek', args: { path: path.join(vanished, 'x.txt') } });
    assert.deepStrictEqual([nf.status, nf.json.code], [404, 'not-found']);
  } finally { server.stop(); }
});

test('fetchSessionFiles shape: filed rides beside files (engine source pin)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.match(src, /files: s\.fileTouches \|\| \[\], filed: s\.filedRing \? s\.filedRing\.list\(\) : \[\] \}/);
  assert.match(src, /function fetchFilePeek\(filePath, opts = \{\}\) \{\n  return templateView\.peek\(filePath, opts\);/);
});

function req(server, method, p, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: server.port, path: p, method, headers: { 'content-type': 'application/json' } }, (res) => {
      let buf = '';
      res.on('data', (d) => { buf += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

function collect(server, emit) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: server.port, path: '/api/events' }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        if (!buf.includes('\n\n')) return;
        if (!r._emitted) { r._emitted = true; emit(); return; }
        r.destroy();
        resolve(buf.slice(buf.indexOf('\n\n') + 2));
      });
    });
    r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    r.end();
  });
}

test('_handleQuery maps code to status; no such session is codeless; notifyFiled broadcasts filed {name}; hello advertises filed', async () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const wiring = wiringFixture({ registry: mkTmpRoot('clx-fileview-'), cwd, session: { name: 'seat', agentType: 'claude', cwd, filedRing: createFiledRing() } });
  const server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    query: (name, kind, args) => (name !== 's' ? wiring.query(name, kind, args) : args.code ? { ok: false, code: args.code, error: 'e' } : { ok: true, name, kind }),
  });
  await server.start();
  try {
    for (const kind of ['files', 'filePeek']) {
      const none = await req(server, 'POST', '/api/sessions/nope/query', { kind, args: { path: path.join(cwd, 'a.txt') } });
      assert.deepStrictEqual([none.status, none.json], [404, { ok: false, error: 'no such session' }], `${kind}: no such session is a 404 with NO code`);
    }
    for (const [code, status] of [['outside', 403], ['not-found', 404], ['gone', 410], ['not-a-file', 400], ['unreadable', 500], ['whatever', 404]]) {
      const { status: got, json } = await req(server, 'POST', '/api/sessions/s/query', { kind: 'filePeek', args: { code } });
      assert.strictEqual(got, status, `code ${code} → ${status}`);
      assert.strictEqual(json.ok, false);
      assert.strictEqual(got === 200, json.ok, 'ok:false never rides a 2xx');
    }
    const ok = await req(server, 'POST', '/api/sessions/s/query', { kind: 'files', args: {} });
    assert.deepStrictEqual([ok.status, ok.json], [200, { ok: true, name: 's', kind: 'files' }]);
    assert.strictEqual(ok.status === 200, ok.json.ok);
    const frames = await collect(server, () => server.notifyFiled('seat-1'));
    assert.strictEqual(frames, 'event: filed\ndata: {"name":"seat-1"}\n\n');
    const hello = await req(server, 'GET', '/api/peer/hello');
    assert.ok(hello.json.caps.includes('filed'), `caps: ${hello.json.caps}`);
    assert.ok(hello.json.caps.includes('query'));
  } finally {
    server.stop();
  }
});

test('a peer ctx query that asks for the plain read gets the plain read, not the owner\'s utilization scan', () => {
  const cwd = mkTmpRoot('clx-fileview-');
  const session = { name: 'seat', agentType: 'claude', cwd, filedRing: createFiledRing() };
  let caps = { context_utilization: true };
  const recorded = [];
  const f = wiringFixture({
    registry: mkTmpRoot('clx-fileview-'), cwd, session,
    deps: {
      proxyPoller: { snapshot: () => (caps ? { capabilities: caps } : null) },
      fetchProxyContext: (name, opts) => { recorded.push(opts); return { ok: true, data: { agents: [] } }; },
    },
  });
  f.query('seat', 'ctx', { utilization: false });
  assert.strictEqual(recorded.length, 1, 'ENTER: the owner fetched once');
  assert.deepStrictEqual(recorded[0], { utilization: false });
  f.query('seat', 'ctx', { utilization: true });
  assert.deepStrictEqual(recorded[1], { utilization: true }, 'a scan asked for and advertised is run');
  caps = null;
  f.query('seat', 'ctx', { utilization: true });
  assert.deepStrictEqual(recorded[2], { utilization: false }, 'the owner still decides whether a scan is possible');
  caps = { context_utilization: true };
  f.query('seat', 'ctx', undefined);
  assert.deepStrictEqual(recorded[3], { utilization: true }, 'an older viewer sending no args still gets the scan');
});

test('the peer popoverApi forwards ctx opts, and a scan-capable owner advertises ctxScan to its viewers', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  assert.match(src, /ctx: \(opts\) => q\('ctx', opts\),/);
  const engineSrc = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  const fn = engineSrc.match(/\nfunction peerProxyView\(p\) \{[\s\S]*?\n\}\n/);
  assert.ok(fn, 'ENTER: peerProxyView is still found by this anchor');
  const peerProxyView = new Function('boxWirescopeView', 'process', 'ProxyClient', `${fn[0]}\nreturn peerProxyView;`)(() => null, { env: {} }, { endpointAuth: () => null });
  assert.ok(peerProxyView({ capabilities: { context_utilization: true } }).queries.includes('ctxScan'));
  assert.ok(peerProxyView({ capabilities: { context_skills: true } }).queries.includes('ctxScan'));
  assert.ok(!peerProxyView({ capabilities: { context_composition: true } }).queries.includes('ctxScan'));
});

test('t3145: a box whose proxy wants a token the viewer cannot hold passes no dashboard base to peers', () => {
  const engineSrc = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  const fn = engineSrc.match(/\nfunction peerProxyView\(p\) \{[\s\S]*?\n\}\n/);
  assert.ok(fn, 'ENTER: peerProxyView is still found by this anchor');
  const { boxWirescopeView } = require('../proxy-util');
  const build = (endpointAuth) => new Function('boxWirescopeView', 'process', 'ProxyClient', `${fn[0]}\nreturn peerProxyView;`)(
    boxWirescopeView, { env: { CLODEX_WIRESCOPE_PUBLIC_URL: 'http://localhost:7811' } }, { endpointAuth });
  const p = { base: 'http://127.0.0.1:7800', sessionId: 's1', linked: true, capabilities: { context_timeline: true } };
  const rows = [
    { what: 'an open proxy (no token armed)', auth: () => null, base: 'http://localhost:7811', sessionId: 's1' },
    { what: 'a token-armed proxy', auth: (u) => (u === 'http://127.0.0.1:7800' ? 'Bearer x' : null), base: undefined, sessionId: undefined },
  ];
  for (const row of rows) {
    const view = build(row.auth)(p);
    assert.strictEqual(view.base, row.base, row.what);
    assert.strictEqual(view.sessionId, row.sessionId, row.what);
    assert.ok(view.queries.includes('cost'), `${row.what}: the owner-side queries still ride`);
  }
});

for (const on of [false, true]) {
  test(`remoteReadRoots, switch ${on ? 'on' : 'off'}: the tasks folder is a root only in its own place`, () => {
    const registry = mkTmpRoot('clx-fileview-');
    const cwd = mkTmpRoot('clx-fileview-');
    const work = path.join(mkTmpRoot('clx-fileview-'), 'work');
    const warned = [];
    const f = wiringFixture({ registry, cwd, session: { name: 'seat', agentType: 'claude', cwd, filedRing: createFiledRing() },
      deps: { log: { info() {}, error() {}, warn: (...a) => warned.push(a) }, getWorkRoot: () => ({ root: work, split: true, usable: true }), seatFolderSplit: () => on } });
    const host = projectDirFor(registry, cwd);
    const seat = workDirFor(work, cwd);
    const peek = (p) => { const r = f.query('seat', 'filePeek', { path: p }); return r.ok ? 'read' : r.code; };
    const inHost = writeAt(path.join(host, 'tasks', 't1'), 'a.md', 'a');
    const inSeat = writeAt(path.join(seat, 'tasks', 't1'), 'b.md', 'b');
    assert.deepStrictEqual([peek(inHost), peek(inSeat), warned], ['read', on ? 'read' : 'outside', []]);

    const LEFT_OUT = ['remote', 'read root left out (folder-link): tasks'];
    for (const [dir, file, checked] of [[host, inHost, true], [seat, inSeat, on]]) {
      const away = path.join(mkTmpRoot('clx-fileview-'), 'away');
      fs.renameSync(path.join(dir, 'tasks'), away);
      fs.symlinkSync(away, path.join(dir, 'tasks'));
      warned.length = 0;
      assert.strictEqual(peek(file), 'outside');
      assert.deepStrictEqual(warned, checked ? [LEFT_OUT] : []);
      fs.unlinkSync(path.join(dir, 'tasks'));
      fs.renameSync(away, path.join(dir, 'tasks'));
      assert.strictEqual(peek(file), checked ? 'read' : 'outside');
    }
    const moved = path.join(mkTmpRoot('clx-fileview-'), 'moved');
    fs.renameSync(seat, moved);
    fs.symlinkSync(moved, seat);
    assert.strictEqual(peek(inSeat), 'outside', 'the project folder in the work root is a link');
  });
}
