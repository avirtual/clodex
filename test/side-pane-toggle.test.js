'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const views = [];
const fileTabPath = require.resolve(path.join(__dirname, '..', 'renderer', 'file-tab.js'));
require.cache[fileTabPath] = {
  id: fileTabPath,
  filename: fileTabPath,
  loaded: true,
  exports: {
    createFileTab({ doc, filePath, on }) {
      const v = {
        filePath,
        on,
        el: doc.createElement('div'),
        setDataCalls: [],
        render() {},
        setData(peek, diff, opts) { v.setDataCalls.push(opts); },
        defaultView: (want) => want || 'file',
        anchorLine: () => null,
        showBanner() {},
        canEdit: () => true,
      };
      views.push(v);
      return v;
    },
  },
};
const { createSidePane, bindFilesToggle } = require('../renderer/side-pane');

function el(tag = 'div', id = null) {
  const classes = new Set();
  const attrs = {};
  const listeners = {};
  const node = {
    tag, id, hidden: false, textContent: '', title: '', className: '', dataset: {}, children: [], parent: null,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => { const want = on === undefined ? !classes.has(c) : !!on; if (want) classes.add(c); else classes.delete(c); return want; },
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    fire: (type, e = {}) => { for (const fn of listeners[type] || []) fn(e); },
    appendChild(child) { child.parent = node; node.children.push(child); return child; },
    replaceChildren(...kids) { node.children = kids; },
    remove() { if (node.parent) node.parent.children = node.parent.children.filter((c) => c !== node); node.parent = null; },
    querySelector: (sel) => node.children.find((c) => sel === `.${c.className}`) || null,
    clicks: 0,
    click() { node.clicks += 1; },
  };
  return node;
}

function setup(winExtra = {}) {
  views.length = 0;
  const ids = {};
  for (const id of ['side-pane', 'side-pane-tabs', 'side-pane-seat', 'side-pane-close', 'side-pane-body']) ids[id] = el('div', id);
  const created = [];
  const doc = { getElementById: (id) => ids[id] || null, createElement: (tag) => { const n = el(tag); created.push(n); return n; } };
  const dock = { shown: {}, reveals: 0, addPane() {}, setShown(name, on) { dock.shown[name] = on; }, onScreen: () => true, reveal() { dock.reveals += 1; } };
  const api = { remote: false, mtime: 7, diff: async () => ({ ok: true }), peek: async () => api.peekRes || ({ ok: true, mtime: api.mtime }) };
  let active = 'A';
  const win = { confirm: () => true, api: {}, ...winExtra };
  const toasts = [];
  const sp = createSidePane({
    dock, popoverApi: () => api, showToast: (msg, opts) => toasts.push([msg, opts]), getActiveSession: () => active, getFiles: () => [],
    focusTerminal() {}, doc, win,
  });
  const button = el('button', 'files-toggle');
  for (const cls of ['footer-glyph', 'footer-label', 'footer-badge']) { const s = el('span'); s.className = cls; button.appendChild(s); }
  const toggle = bindFilesToggle({ button, sidePane: sp, getActiveSession: () => active });
  const setActive = (seat) => { active = seat; };
  const switchTo = (seat) => { active = seat; sp.showSeat(seat); };
  const state = () => ({
    hidden: button.hidden,
    pressed: button.getAttribute('aria-pressed'),
    on: button.classList.contains('footer-on'),
    badge: button.querySelector('.footer-badge').textContent,
    pane: !!dock.shown.files,
  });
  return { sp, dock, button, ids, api, win, toasts, created, toggle, setActive, switchTo, state };
}

const flush = () => new Promise((r) => setImmediate(r));
const ON = { hidden: false, pressed: 'true', on: true, badge: '✓', pane: true };
const OFF = { hidden: false, pressed: 'false', on: false, badge: '', pane: false };
const NONE = { hidden: true, pressed: 'false', on: false, badge: '', pane: false };

test('files toggle: hidden on a seat with no tabs, and a click there does nothing', () => {
  const t = setup();
  t.switchTo('A');
  assert.deepStrictEqual(t.state(), NONE);
  t.button.fire('click');
  assert.deepStrictEqual(t.state(), NONE);
  assert.strictEqual(t.dock.reveals, 0);
});

test('files toggle: a file click ticks it, and the pane × unticks it with the tab kept', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  assert.deepStrictEqual(t.state(), ON);
  t.ids['side-pane-close'].fire('click');
  assert.deepStrictEqual(t.state(), OFF);
  assert.strictEqual(t.ids['side-pane-tabs'].children.length, 1);
});

test('files toggle: unticking closes the pane, ticking reopens the kept active tab and reveals the dock', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  t.sp.open('A', { kind: 'file', path: '/w/b.js' });
  await flush();
  const reveals = t.dock.reveals;
  t.button.fire('click');
  assert.deepStrictEqual(t.state(), OFF);
  t.button.fire('click');
  await flush();
  assert.deepStrictEqual(t.state(), ON);
  assert.strictEqual(t.dock.reveals, reveals + 1);
  const strip = t.ids['side-pane-tabs'].children;
  assert.deepStrictEqual(strip.map((c) => c.className), ['side-tab', 'side-tab active']);
});

test('files toggle: a seat switch repaints it for the seat now active', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  assert.deepStrictEqual(t.state(), ON);
  t.switchTo('B');
  assert.deepStrictEqual(t.state(), NONE);
  t.switchTo('A');
  assert.deepStrictEqual(t.state(), ON);
  t.ids['side-pane-close'].fire('click');
  t.switchTo('B');
  t.switchTo('A');
  assert.deepStrictEqual(t.state(), OFF);
});

test('files toggle: unticking keeps a dirty edit tab and its buffer', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  const v = views[0];
  v.on.dirty(true);
  v.setDataCalls.length = 0;
  t.button.fire('click');
  assert.deepStrictEqual(t.state(), OFF);
  t.button.fire('click');
  await flush();
  assert.deepStrictEqual(t.state(), ON);
  assert.strictEqual(views.length, 1);
  assert.ok(t.ids['side-pane-body'].children.includes(v.el), 'the edit view is still mounted');
  const tabEl = t.ids['side-pane-tabs'].children[0];
  assert.ok(tabEl.children.some((c) => c.className === 'file-peek-dirty'), 'the tab still shows unsaved changes');
  assert.strictEqual(v.setDataCalls.length, 0, 'the reopen did not push data over the dirty buffer');
});

test('files toggle: a dirty tab whose file changed on disk shows the banner and pushes no data', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  const v = views[0];
  v.on.dirty(true);
  v.setDataCalls.length = 0;
  let banners = 0;
  v.showBanner = () => { banners += 1; };
  t.api.mtime = 8;
  t.button.fire('click');
  t.button.fire('click');
  await flush();
  assert.deepStrictEqual(t.state(), ON);
  assert.strictEqual(banners, 1);
  assert.strictEqual(v.setDataCalls.length, 0);
});

test('files toggle: a dirty tab whose file was deleted re-renders with keepBuffer', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  const v = views[0];
  v.on.dirty(true);
  v.setDataCalls.length = 0;
  t.api.peekRes = { ok: false, code: 'not-found' };
  t.button.fire('click');
  t.button.fire('click');
  await flush();
  assert.deepStrictEqual(v.setDataCalls, [{ keepBuffer: true }]);
});

test('files toggle: lit when another seat\'s file is on screen, and a click closes it', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('B', { kind: 'file', path: '/w/b.js' });
  await flush();
  assert.strictEqual(t.button.hidden, false);
  assert.strictEqual(t.button.getAttribute('aria-pressed'), 'true');
  t.button.fire('click');
  assert.strictEqual(t.sp.paneOpen(), false);
  assert.deepStrictEqual(t.state(), NONE);
});

test('files toggle: a click with another seat on screen closes it instead of opening the active seat', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  t.sp.open('B', { kind: 'file', path: '/w/b.js' });
  await flush();
  assert.deepStrictEqual(t.state(), ON);
  const reveals = t.dock.reveals;
  t.button.fire('click');
  await flush();
  assert.strictEqual(t.sp.paneOpen(), false);
  assert.strictEqual(t.sp.isOpen('A'), false);
  assert.strictEqual(t.dock.reveals, reveals);
  assert.deepStrictEqual(t.state(), OFF);
});

test('files toggle: hidden once the last seat closes, even with a dirty tab kept', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  views[0].on.dirty(true);
  t.sp.forgetSeat('A');
  assert.strictEqual(t.button.hidden, false);
  t.setActive(null);
  t.toggle.refresh();
  assert.deepStrictEqual(t.state(), NONE);
});

test('files toggle: the renderer refreshes it on the no-seat-left branch', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  const at = src.indexOf('      activeSession = null;');
  assert.ok(at > 0);
  const branch = src.slice(at, src.indexOf('\n    }\n', at));
  assert.ok(branch.includes('filesToggle.refresh();'));
});

test('side pane: renameSeat carries a dirty tab to the new name and saves through it', async () => {
  const t = setup();
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/a.js' });
  await flush();
  const v = views[0];
  v.on.dirty(true);
  t.sp.renameSeat('A', 'B');
  t.sp.forgetSeat('A');
  assert.strictEqual(t.sp.hasTabs('A'), false, 'nothing is left under the old name');
  assert.strictEqual(t.sp.hasTabs('B'), true, 'the tab is reachable under the new name');
  t.switchTo('B');
  const tabEl = t.ids['side-pane-tabs'].children[0];
  assert.ok(tabEl && tabEl.children.some((c) => c.className === 'file-peek-dirty'), 'the tab under the new name still shows unsaved changes');
  const writes = [];
  t.win.api.fileWrite = async (...args) => { writes.push(args); return { ok: true, mtime: 9 }; };
  Object.assign(v, { getText: () => 'edited', setSaving() {}, markSaved() {}, setDiff() {} });
  await v.on.save();
  assert.deepStrictEqual(writes, [['B', '/w/a.js', 'edited', 7]]);
});

function webWin(openResult) {
  const opens = [];
  const blobs = [];
  return {
    opens,
    blobs,
    extra: {
      __CLODEX_WEB__: true,
      URL: { createObjectURL: () => 'blob:https://node.example/uuid', revokeObjectURL() {} },
      Blob: class { constructor(parts, opts) { this.parts = parts; this.type = opts.type; blobs.push(this); } },
      setTimeout() {},
      open: (url, target) => { opens.push([url, target]); return openResult; },
    },
  };
}

async function openLocalOnWeb(openResult, image = 'image/png', body = 'png') {
  const w = webWin(openResult);
  const t = setup(w.extra);
  t.switchTo('A');
  t.sp.open('A', { kind: 'file', path: '/w/pic.png' });
  await flush();
  t.api.peekRes = { ok: true, content: Buffer.from(body).toString('base64'), image, truncated: false };
  t.created.length = 0;
  await views[0].on.openLocal(3);
  return { t, blobs: w.blobs, opens: w.opens, anchors: t.created.filter((n) => n.tag === 'a') };
}

test('side pane web Open: a blocked pop-up falls back to the download anchor and says so', async () => {
  const { t, opens, anchors } = await openLocalOnWeb(null);
  assert.deepStrictEqual(opens, [['blob:https://node.example/uuid', '_blank']]);
  assert.strictEqual(anchors.length, 1);
  assert.deepStrictEqual([anchors[0].href, anchors[0].download, anchors[0].clicks], ['blob:https://node.example/uuid', 'pic.png', 1]);
  assert.deepStrictEqual(t.toasts, [['Opened as a download: pop-ups are blocked here', { kind: 'warn' }]]);
});

test('side pane web Open: an opened pop-up clicks no anchor and raises no toast', async () => {
  const { t, opens, anchors } = await openLocalOnWeb({ closed: false });
  assert.strictEqual(opens.length, 1);
  assert.deepStrictEqual(anchors, []);
  assert.deepStrictEqual(t.toasts, []);
});

for (const [sent, blobType] of [
  ['text/html', 'application/octet-stream'],
  ['image/svg+xml', 'application/octet-stream'],
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/gif', 'image/gif'],
  ['image/webp', 'image/webp'],
]) {
  test(`side pane web Open: a reply typed ${sent} yields a ${blobType} blob`, async () => {
    const { blobs } = await openLocalOnWeb({ closed: false }, sent, '<script>opener.api</script>');
    assert.deepStrictEqual(blobs.map((b) => b.type), [blobType]);
  });
}

test('side pane head: another seat\'s name is shown with the full name as its title', async () => {
  const t = setup();
  t.switchTo('A');
  const seat = 'B'.repeat(64);
  t.sp.open(seat, { kind: 'file', path: '/w/a.js' });
  await flush();
  const seatEl = t.ids['side-pane-seat'];
  assert.deepStrictEqual([seatEl.hidden, seatEl.textContent, seatEl.title], [false, seat, seat]);
});
