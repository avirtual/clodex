'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createSidePane } = require('../renderer/side-pane');
const { initFilesPopover } = require('../renderer/popovers/files-popover');

function el(tag) {
  const classes = new Set();
  const listeners = {};
  const n = {
    tag, children: [], style: {}, dataset: {}, textContent: '', title: '', value: '', hidden: false, disabled: false,
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); },
    },
    append: (...xs) => { n.children.push(...xs); },
    appendChild: (x) => { n.children.push(x); return x; },
    replaceChildren: (...xs) => { n.children = xs; n.scrollTop = 0; },
    remove() {},
    setAttribute() {},
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    querySelector: (sel) => n.querySelectorAll(sel).find((r) => sel.includes(`="${r.dataset.line}"`)) || null,
    querySelectorAll: () => {
      const walk = (x) => (x.children || []).flatMap((c) => [c, ...walk(c)]);
      return walk(n).filter((c) => c.dataset && c.dataset.line);
    },
    get offsetTop() { return n.dataset.line ? (Number(n.dataset.line) - 1) * 10 : 0; },
    get offsetHeight() { return n.dataset.line ? 10 : 0; },
    scrollIntoView() {},
    scrollTop: 0, scrollHeight: 0, clientHeight: 0,
  };
  return n;
}

function setup(t, reply) {
  const ids = {};
  const byId = (id) => (ids[id] ||= el('div'));
  const doc = { getElementById: byId, createElement: el, createTextNode: (s) => ({ textContent: s }), addEventListener() {} };
  const prev = { window: global.window, document: global.document };
  global.window = { api: { onSessionFiles() {}, onSessionFileView() {} } };
  global.document = doc;
  t.after(() => { for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete global[k]; else global[k] = prev[k]; } });
  const peeks = [];
  const popoverApi = () => ({ remote: false, diff: async () => ({ ok: false, error: 'no diff' }), peek: async (...a) => { peeks.push(a); return reply(a[1]); } });
  const sidePane = createSidePane({
    dock: { addPane() {}, setShown() {}, onScreen: () => true, reveal() {} },
    popoverApi, showToast() {}, getActiveSession: () => 'A', getFiles: () => [], focusTerminal() {}, doc, win: { __CLODEX_WEB__: true, api: {} },
  });
  const { openFilePeek } = initFilesPopover({ popoverApi, sidePane, filesState: new Map(), filesUnseen: new Set(), peerFilesCount: new Map(), renderProxyBar() {}, getActiveSession: () => 'A' });
  const tabs = () => byId('side-pane-body').children.map((root) => {
    const [, , edit] = root.children[0].children[2].children;
    return { edit: edit.style.display, readOnly: root.children[3].readOnly, note: root.children[2].children[0].textContent };
  });
  const bodyOf = () => byId('side-pane-body').children[0].children[2];
  return { sidePane, openFilePeek, peeks, tabs, bodyOf };
}

const flush = () => new Promise((r) => setImmediate(r));
const TEXT = 'x'.repeat(524288);
const answer = (over) => ({ ok: true, path: '/n/made-up.log', size: 1048576, mtime: 1, offset: 0, length: 524288, truncated: true, binary: false, editable: true, content: TEXT, ...over });

test('a tail tab says which part it shows, and a plain tab on the same file keeps its own', async (t) => {
  const r = setup(t, (opts) => answer(opts && opts.tail ? { tail: true, offset: 524288 } : {}));
  r.openFilePeek('A', '/n/made-up.log', 'file', null, false, null, { tail: true });
  await flush();
  r.openFilePeek('A', '/n/made-up.log', 'file');
  await flush();
  assert.deepStrictEqual(r.peeks, [['/n/made-up.log', { tail: true }], ['/n/made-up.log']]);
  assert.deepStrictEqual(r.tabs().map((x) => x.note), ['Showing the last 512 KB of 1024 KB.', 'Showing the first 512KB of 1024KB.']);
});

test('a refresh keeps tail, also after a session rename, and a second open reuses the tab', async (t) => {
  const r = setup(t, () => answer({ tail: true, offset: 524288 }));
  const open = (seat) => r.openFilePeek(seat, '/n/made-up.log', 'file', null, false, null, { tail: true });
  open('A');
  await flush();
  r.sidePane.showSeat('A');
  await flush();
  r.sidePane.renameSeat('A', 'B');
  r.sidePane.showSeat('B');
  await flush();
  open('B');
  await flush();
  assert.deepStrictEqual(r.peeks, Array(4).fill(['/n/made-up.log', { tail: true }]));
  assert.deepStrictEqual(r.peeks[3], ['/n/made-up.log', { tail: true }]);
  assert.strictEqual(r.tabs().length, 1);
});

test('a tail tab is read-only for a file that fits whole, where a plain tab can be edited', async (t) => {
  const r = setup(t, () => answer({ size: 4, length: 4, truncated: false, content: 'abc\n' }));
  r.openFilePeek('A', '/n/made-up.log', 'file', null, false, null, { tail: true });
  r.openFilePeek('A', '/n/made-up.log', 'file');
  await flush();
  assert.deepStrictEqual(r.tabs().map((x) => [x.edit, x.readOnly]), [['none', true], ['', false]]);
});

test('a second open of an ordinary tab that is showing fetches nothing', async (t) => {
  const r = setup(t, () => answer({}));
  r.openFilePeek('A', '/n/made-up.log', 'file');
  await flush();
  r.openFilePeek('A', '/n/made-up.log', 'file');
  await flush();
  assert.deepStrictEqual(r.peeks, [['/n/made-up.log']]);
});

async function openRows(t, tail) {
  let mtime = 0;
  let rows = 100;
  const r = setup(t, () => answer({ tail, mtime: ++mtime, truncated: false, content: Array(rows).fill('made up').join('\n') }));
  const open = async () => {
    r.openFilePeek('A', '/n/made-up.log', 'file', null, false, null, { tail });
    const body = r.bodyOf();
    Object.defineProperty(body, 'scrollHeight', { configurable: true, get: () => body.querySelectorAll('.diff-line[data-line]').length * 10 });
    body.clientHeight = 200;
    await flush();
  };
  await open();
  const grow = async () => {
    rows = 150;
    if (tail) await open();
    else { r.sidePane.showSeat('A'); await flush(); }
    assert.strictEqual(r.bodyOf().querySelectorAll('.diff-line[data-line]').length, 150);
  };
  return { body: r.bodyOf(), grow };
}

test('a tail tab opens at the bottom and stays there when a refresh finds it there', async (t) => {
  const { body, grow } = await openRows(t, true);
  assert.strictEqual(body.scrollTop, 1000);
  body.scrollTop = 790;
  await grow();
  assert.strictEqual(body.scrollTop, 1500);
});

test('a refresh of a tail tab that was scrolled up keeps the row', async (t) => {
  const { body, grow } = await openRows(t, true);
  body.scrollTop = 425;
  await grow();
  assert.strictEqual(body.scrollTop, 420);
});

test('an ordinary tab opens at the top and a refresh at its bottom keeps the row', async (t) => {
  const { body, grow } = await openRows(t, false);
  assert.strictEqual(body.scrollTop, 0);
  body.scrollTop = 795;
  await grow();
  assert.strictEqual(body.scrollTop, 790);
});

for (const [name, failure] of [
  ['a rejected read', { ok: false, error: 'request failed' }],
  ['a missing file', { ok: false, code: 'not-found', error: 'no such file' }],
]) {
  test(`a tail tab returns to the bottom after ${name}`, async (t) => {
    const good = (mtime) => answer({ tail: true, mtime, truncated: false, content: Array(100).fill('made up').join('\n') });
    const replies = [good(1), failure, good(2)];
    const r = setup(t, () => replies.shift());
    const open = () => r.openFilePeek('A', '/n/made-up.log', 'file', null, false, null, { tail: true });
    open();
    const body = r.bodyOf();
    const count = () => body.querySelectorAll('.diff-line[data-line]').length;
    Object.defineProperty(body, 'scrollHeight', { configurable: true, get: () => count() * 10 });
    body.clientHeight = 200;
    await flush();
    assert.deepStrictEqual([count(), body.scrollTop], [100, 1000]);
    open();
    await flush();
    assert.deepStrictEqual([count(), body.scrollTop], [0, 0]);
    open();
    await flush();
    assert.deepStrictEqual([count(), body.scrollTop], [100, 1000]);
  });
}
