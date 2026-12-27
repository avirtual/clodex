'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createWebDrafts, openWebDrafts } = require('../renderer/lib/web-drafts');
const { createMenuMirror } = require('../renderer/lib/menu-mirror');
const { removeChip, ptyComposerWrites, expandAttachChips } = require('../renderer/lib/pty-composer');

const KEY = 'clodex-web-drafts';
const HOUR = 3600000;
const NOW = 1800000000000;
const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');

function fakeStorage(value) {
  const data = new Map(value === undefined ? [] : [[KEY, value]]);
  const storage = {
    data,
    full: false,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { if (storage.full) throw new Error('QuotaExceededError'); data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
  return storage;
}

const open = (storage, at = NOW) => createWebDrafts({ storage, now: () => at });
const saved = (storage) => JSON.parse(storage.data.get(KEY));

test('the saved key is removed as soon as it is read, and take gives each text once', () => {
  const storage = fakeStorage(JSON.stringify({ 'stream:a': { text: 'hello', at: NOW } }));
  const drafts = open(storage);
  assert.strictEqual(storage.data.has(KEY), false);
  assert.strictEqual(drafts.take('stream:b'), '');
  assert.strictEqual(drafts.take('stream:a'), 'hello');
  assert.strictEqual(drafts.take('stream:a'), '');
});

test('saveAll then a new instance on the same storage returns the current text of each input', () => {
  const storage = fakeStorage();
  const drafts = open(storage);
  let text = 'first';
  drafts.register('stream:a', () => text);
  drafts.register('pty:b', () => 'two\nlines');
  text = 'second';
  drafts.saveAll();
  assert.deepStrictEqual(saved(storage), { 'stream:a': { text: 'second', at: 1800000000000 }, 'pty:b': { text: 'two\nlines', at: 1800000000000 } });
  const next = open(storage);
  assert.deepStrictEqual([next.take('stream:a'), next.take('pty:b')], ['second', 'two\nlines']);
});

test('an unregistered input is not saved, and a late unregister leaves its successor in place', () => {
  const storage = fakeStorage();
  const drafts = open(storage);
  const drop = drafts.register('stream:a', () => 'old');
  drafts.register('stream:a', () => 'new');
  drop();
  drafts.register('stream:b', () => 'gone')();
  drafts.saveAll();
  assert.deepStrictEqual(saved(storage), { 'stream:a': { text: 'new', at: 1800000000000 } });
});

test('a loaded entry nobody took is written again with its first saved time; a taken one is not', () => {
  const storage = fakeStorage(JSON.stringify({ 'stream:a': { text: 'kept', at: NOW - 2 * HOUR }, 'pty:b': { text: 'taken', at: NOW } }));
  const drafts = open(storage);
  assert.strictEqual(drafts.take('pty:b'), 'taken');
  drafts.saveAll();
  assert.deepStrictEqual(saved(storage), { 'stream:a': { text: 'kept', at: 1799992800000 } });
});

test('an entry saved 25 hours ago is gone and one saved 23 hours ago is kept', () => {
  const drafts = open(fakeStorage(JSON.stringify({ old: { text: 'old', at: 1799910000000 }, young: { text: 'young', at: 1799917200000 } })));
  assert.deepStrictEqual([drafts.take('old'), drafts.take('young')], ['', 'young']);
});

test('a text of 200001 characters and a blank one are skipped, one of 200000 and one of 5 beside them are kept', () => {
  const storage = fakeStorage();
  const drafts = open(storage);
  drafts.register('long', () => 'x'.repeat(200001));
  drafts.register('limit', () => 'x'.repeat(200000));
  drafts.register('blank', () => ' \n\t ');
  drafts.register('short', () => 'hello');
  drafts.register('broken', () => { throw new Error('gone'); });
  drafts.saveAll();
  assert.deepStrictEqual(Object.entries(saved(storage)).map(([k, e]) => [k, e.text.length]), [['limit', 200000], ['short', 5]]);
});

for (const [name, raw] of [
  ['malformed JSON', '{"stream:a":'],
  ['a JSON array', '[{"text":"x","at":1800000000000}]'],
  ['a JSON string', '"stream:a"'],
  ['JSON null', 'null'],
  ['entries of the wrong shape', '{"stream:a":"x","0":{"text":5,"at":1800000000000},"stream":{"text":"x"}}'],
]) {
  test(`${name} under the key gives an empty store`, () => {
    const storage = fakeStorage(raw);
    const drafts = open(storage);
    assert.deepStrictEqual(['stream:a', '0', 'stream'].map((k) => drafts.take(k)), ['', '', '']);
    assert.strictEqual(storage.data.has(KEY), false);
    open(fakeStorage(raw)).saveAll();
  });
}

test('a setItem that throws does not throw out of saveAll', () => {
  const storage = fakeStorage();
  storage.full = true;
  const drafts = open(storage);
  drafts.register('stream:a', () => 'hello');
  drafts.saveAll();
  assert.strictEqual(storage.data.has(KEY), false);
  storage.full = false;
  drafts.saveAll();
  assert.strictEqual(saved(storage)['stream:a'].text, 'hello', 'ENTER: the same store writes once storage takes it');
});

test('with nothing to save the key is absent after saveAll', () => {
  const storage = fakeStorage();
  const drafts = open(storage);
  let text = 'hello';
  drafts.register('stream:a', () => text);
  drafts.saveAll();
  assert.strictEqual(storage.data.has(KEY), true, 'ENTER: the first save wrote the key');
  text = '';
  drafts.saveAll();
  assert.strictEqual(storage.data.has(KEY), false);
});

function fakeWindow(web, sessionStorage) {
  const listeners = [];
  const reads = [];
  const win = { ...(web ? { __CLODEX_WEB__: true } : {}), addEventListener: (type, fn) => listeners.push([type, fn]) };
  Object.defineProperty(win, 'sessionStorage', { get() { reads.push('sessionStorage'); return sessionStorage(); } });
  Object.defineProperty(win, 'localStorage', { get() { reads.push('localStorage'); return null; } });
  return { win, listeners, reads };
}

function mountLine(win) {
  const lines = SRC.split('\n').filter((l) => l.startsWith('const webDrafts = '));
  assert.strictEqual(lines.length, 1, 'ENTER: renderer.js builds its instance on one line');
  return new Function('window', 'openWebDrafts', `${lines[0]}\nreturn webDrafts;`)(win, openWebDrafts);
}

test('the web page has one instance on sessionStorage, saved on pagehide', () => {
  const storage = fakeStorage();
  const { win, listeners, reads } = fakeWindow(true, () => storage);
  const drafts = mountLine(win);
  assert.deepStrictEqual(reads, ['sessionStorage']);
  assert.deepStrictEqual(listeners.map(([type]) => type), ['pagehide']);
  drafts.register('stream:a', () => 'hello');
  listeners[0][1]();
  assert.strictEqual(saved(storage)['stream:a'].text, 'hello');
});

test('the desktop creates no instance, reads no storage and adds no listener', () => {
  const { win, listeners, reads } = fakeWindow(false, () => fakeStorage());
  assert.strictEqual(mountLine(win), null);
  assert.deepStrictEqual([listeners, reads], [[], []]);
  assert.strictEqual(SRC.split('openWebDrafts(').length, 2, 'renderer.js has no second instance');
  assert.ok(!SRC.includes('sessionStorage'));
});

test('a page whose browser refuses sessionStorage still loads and hides', () => {
  const { win, listeners } = fakeWindow(true, () => { throw new Error('SecurityError'); });
  const drafts = mountLine(win);
  drafts.register('stream:a', () => 'hello');
  listeners[0][1]();
  assert.strictEqual(drafts.take('stream:a'), '');
});

function block(fn, from, to) {
  const start = SRC.indexOf(`\nfunction ${fn}(`);
  const i = SRC.indexOf(from, start);
  const j = SRC.indexOf(to, i);
  assert.ok(start > 0 && i > start && j > i, `ENTER: ${fn} carries ${from}`);
  return SRC.slice(i, j);
}

function streamWiring(webDrafts, name, calls) {
  const composer = { value: '' };
  const src = block('createStreamSeatPane', '  let dropDraft = null;\n  if (webDrafts) {', '  return {\n');
  const drop = new Function('webDrafts', 'name', 'composer', 'fitComposer', 'onComposerInput', `${src}\nreturn dropDraft;`)(
    webDrafts, name, composer, () => calls.push(['fit', composer.value]), () => calls.push(['input', composer.value]));
  return { composer, drop };
}

function ptyWiring(webDrafts, name, calls, pastedThumbs = []) {
  const composerEl = { value: '' };
  const menuMirror = createMenuMirror();
  const src = block('createTerminal', '  let dropDraft = null;\n  if (composerEl && webDrafts) {', '  const agentSeat = !peer;');
  const drop = new Function('webDrafts', 'name', 'composerEl', 'menuMirror', 'composerKit', 'pastedThumbs', 'removeChip', `${src}\nreturn dropDraft;`)(
    webDrafts, name, composerEl, menuMirror, { fit: () => calls.push(['fit', composerEl.value]) }, pastedThumbs, removeChip);
  return { composerEl, menuMirror, drop };
}

test('a stream composer gets its own text back, is refitted and re-sends the seat draft, and stops saving once dropped', () => {
  const storage = fakeStorage(JSON.stringify({ 'stream:a': { text: 'half a mess', at: NOW }, 'pty:a': { text: 'other', at: NOW } }));
  const drafts = open(storage);
  const calls = [];
  const { composer, drop } = streamWiring(drafts, 'a', calls);
  assert.strictEqual(composer.value, 'half a mess');
  assert.deepStrictEqual(calls, [['fit', 'half a mess'], ['input', 'half a mess']]);
  assert.strictEqual(drafts.take('pty:a'), 'other');
  composer.value = 'half a message';
  drafts.saveAll();
  assert.deepStrictEqual(saved(storage), { 'stream:a': { text: 'half a message', at: 1800000000000 } });
  drop();
  drafts.saveAll();
  assert.strictEqual(storage.data.has(KEY), false);
});

test('the composer below a terminal gets its own text back, and an attached image\'s chip is not saved with it', () => {
  const storage = fakeStorage(JSON.stringify({ 'pty:a': { text: 'half', at: NOW } }));
  const drafts = open(storage);
  const calls = [];
  const { composerEl, menuMirror, drop } = ptyWiring(drafts, 'a', calls, [{ kind: 'image', n: 1 }]);
  assert.strictEqual(composerEl.value, 'half');
  assert.deepStrictEqual([calls, menuMirror.on()], [[['fit', 'half']], false]);
  composerEl.value = 'see [Image #1] and [Image #2]';
  drafts.saveAll();
  assert.deepStrictEqual(saved(storage), { 'pty:a': { text: 'see and [Image #2]', at: 1800000000000 } });
  drop();
  drafts.saveAll();
  assert.strictEqual(storage.data.has(KEY), false);
});

test('a slash command carried into the composer below a terminal is mirrored without typing it into the seat a second time', () => {
  const drafts = open(fakeStorage(JSON.stringify({ 'pty:a': { text: '/co', at: NOW } })));
  const { composerEl, menuMirror } = ptyWiring(drafts, 'a', []);
  assert.deepStrictEqual([composerEl.value, menuMirror.on()], ['/co', true]);
  assert.deepStrictEqual(menuMirror.draft('/com'), ['\x7f\x7f\x7f\x7f', '\x1b[200~/com\x1b[201~']);
});

test('with no instance neither composer is touched, nor with no text saved', () => {
  for (const drafts of [null, open(fakeStorage())]) {
    const calls = [];
    const stream = streamWiring(drafts, 'a', calls);
    const pty = ptyWiring(drafts, 'a', calls);
    assert.deepStrictEqual([stream.composer.value, pty.composerEl.value, calls], ['', '', []]);
    assert.deepStrictEqual([typeof stream.drop, typeof pty.drop], drafts ? ['function', 'function'] : ['object', 'object']);
  }
});

test('source pins: both views unregister where they are disposed, and the drawer is handed the instance', () => {
  assert.ok(block('createStreamSeatPane', '    dispose() {\n      disposed = true;', '\n    },\n').includes('      if (dropDraft) dropDraft();\n'));
  assert.match(block('createTerminal', '  sessions.set(name, Object.assign(seat, { terminal, ', '\n'), /, dropDraft, /);
  assert.ok(block('removeSession', '    if (s.liveSplit) s.liveSplit.dispose();', '    sessions.delete(name);').includes('    if (s.dropDraft) s.dropDraft();\n'));
  assert.match(SRC, /\nconst inboxDrawer = createInboxDrawer\(\{[^\n]*\bwebDrafts\b/);
});

function ptySender(page, writes) {
  const i = SRC.indexOf('  const sendPtyComposer = () => {');
  const j = SRC.indexOf('  const ptyImageSink = ', i);
  assert.ok(i > 0 && j > i, 'ENTER: renderer.js carries the composer sends');
  page.composerEl.setSelectionRange = () => {};
  const env = {
    composerEl: page.composerEl, menuMirror: page.menuMirror, writePty: (d) => writes.push(d), syncImageStrip() {},
    composerKit: { fit() {} }, composerTrigger: { resetSpan() {} }, liveSplit: null, ptyComposerWrites, expandAttachChips,
  };
  const body = `let pastedImages = 0, pastedFiles = 0, pastedImagePaths = {}, pastedFilePaths = {}, pastedThumbs = [];
${SRC.slice(i, j)}
return { send: sendPtyComposer, sync: syncMenuMirror };`;
  return new Function(...Object.keys(env), body)(...Object.values(env));
}

function disconnect(menuMirror) {
  const lines = SRC.split('\n').filter((l) => l.startsWith("window.addEventListener('clodex-web-disconnected'") && l.includes('menuMirror'));
  assert.strictEqual(lines.length, 1, 'ENTER: renderer.js tells every mirror about a disconnect on one line');
  const heard = [];
  new Function('window', 'sessions', lines[0])({ addEventListener: (type, fn) => heard.push(fn) }, new Map([['bash', {}], ['a', { menuMirror }]]));
  heard[0]();
}

function reloadedAfterDisconnect(before, after) {
  const storage = fakeStorage();
  const drafts = open(storage);
  const first = ptyWiring(drafts, 'a', []);
  first.composerEl.value = before;
  first.menuMirror.draft(before);
  disconnect(first.menuMirror);
  first.composerEl.value = after;
  first.menuMirror.draft(after);
  disconnect(first.menuMirror);
  drafts.saveAll();
  const entry = saved(storage)['pty:a'];
  const page = ptyWiring(open(storage), 'a', []);
  const writes = [];
  return { entry, page, writes, ...ptySender(page, writes) };
}

const erased = (n) => '\x7f'.repeat(n);
const pasted = (text) => `\x1b[200~${text}\x1b[201~`;

test('the text the mirror had sent at a disconnect is erased once, ahead of the first submit after the reload', () => {
  const p = reloadedAfterDisconnect('/copy', '/copy last message');
  assert.strictEqual(p.entry.left, 5);
  assert.deepStrictEqual(p.writes, []);
  p.send();
  assert.deepStrictEqual(p.writes, [erased(6), ...ptyComposerWrites('/copy last message')]);
  p.writes.length = 0;
  p.page.composerEl.value = 'again';
  p.send();
  assert.deepStrictEqual(p.writes, ptyComposerWrites('again'));
});

test('a restored text retyped as a slash command erases the leftover before the mirror pastes, not after', () => {
  const p = reloadedAfterDisconnect('/copy', '/copy last message');
  p.page.composerEl.value = '/help';
  p.sync();
  p.send();
  assert.deepStrictEqual(p.writes, [erased(6), pasted('/help'), '\r']);
});

test('a restored slash command shorter than what the seat holds erases all of it', () => {
  const p = reloadedAfterDisconnect('/copy', '/co');
  assert.strictEqual(p.entry.left, 5);
  p.send();
  assert.deepStrictEqual(p.writes, [erased(6), pasted('/co'), '\r']);
});

test('the leftover outlives a second reload that comes before any submit', () => {
  const storage = fakeStorage(JSON.stringify({ 'pty:a': { text: 'typed', at: NOW, left: 5 } }));
  const drafts = open(storage);
  ptyWiring(drafts, 'a', []);
  drafts.saveAll();
  assert.strictEqual(saved(storage)['pty:a'].left, 5);
});

test('a draft saved without a disconnect has no leftover and submits with no erase', () => {
  const storage = fakeStorage();
  const drafts = open(storage);
  ptyWiring(drafts, 'a', []).composerEl.value = 'plain';
  drafts.saveAll();
  assert.deepStrictEqual(saved(storage), { 'pty:a': { text: 'plain', at: 1800000000000 } });
  const page = ptyWiring(open(storage), 'a', []);
  const writes = [];
  ptySender(page, writes).send();
  assert.deepStrictEqual(writes, ptyComposerWrites('plain'));
});

test('a taken entry saved again keeps its time while the text is the same, and gets a new one when it changed', () => {
  const storage = fakeStorage(JSON.stringify({ same: { text: 'a', at: NOW - 2 * HOUR }, edited: { text: 'b', at: NOW - 2 * HOUR } }));
  const drafts = open(storage);
  const texts = { same: drafts.take('same'), edited: `${drafts.take('edited')}c` };
  drafts.register('same', () => texts.same);
  drafts.register('edited', () => texts.edited);
  drafts.saveAll();
  assert.deepStrictEqual(saved(storage), { same: { text: 'a', at: 1799992800000 }, edited: { text: 'bc', at: 1800000000000 } });
});
