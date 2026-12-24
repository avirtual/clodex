'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createDmStore } = require('../dm-store');
const { maskSecrets } = require('../log-mask');
const { registerIpcHandlers } = require('../ipc-handlers');
const { buildMenus } = require('../renderer/web/menubar');
const { recordingCtx } = require('./lib/menubar-ctx');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createMessagesDialog, unreadText, PAGE_SIZE, NEW_MESSAGES_LINE } = require('../renderer/lib/messages-dialog');

const REPO = path.join(__dirname, '..');
const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function mkStore(opts = {}) {
  const dir = mkTmpRoot('clx-msgview-');
  return createDmStore({ dbPath: path.join(dir, 'dm-store.sqlite'), fs, maskSecrets, log: quietLog, ...opts });
}

function put(store, over) {
  return store.record({ kind: 'dm', fromName: 'alice', fromGen: 1, fromPeer: null, toName: 'bob', toGen: 2, toPeer: null, team: 't', ts: T0, body: 'x', ...over });
}

function ipc({ store, settings = { dmStore: { retainDays: 90 } }, ...rest }) {
  const surface = 'surface' in rest ? rest.surface : 'desktop';
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn), on: () => {}, log: quietLog,
    getDmStore: () => store, uiSettings: { get: () => settings }, surfaceOfSender: () => surface,
    ...('terminalWrite' in rest ? { terminalWriteOfSender: () => rest.terminalWrite } : {}),
  });
  return handlers;
}

test('ipc: messages:search returns rows across participants, newest first, with the seat-reader outcome wording', (t) => {
  const store = mkStore();
  t.after(() => store.close());
  const a = put(store, { body: 'alpha to bob', outcome: 'delivered' });
  const b = put(store, { fromName: 'carol', fromGen: 3, toName: 'dave', toGen: 4, ts: T0 + 1, body: 'carol to dave', outcome: 'sent' });
  const c = put(store, { fromName: 'erin', fromGen: 5, toName: 'frank', toGen: null, toPeer: 'box', ts: T0 + 2, body: 'erin to frank', outcome: 'parked' });
  const h = ipc({ store });
  const r = h.get('messages:search')({}, {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.total, 3);
  assert.deepStrictEqual(r.rows.map((x) => [x.id, x.fromName, x.toName, x.toPeer, x.outcomeLabel, x.snippet]), [
    [c, 'erin', 'frank', 'box', 'parked (last known)', 'erin to frank'],
    [b, 'carol', 'dave', null, 'accepted by peer', 'carol to dave'],
    [a, 'alice', 'bob', null, 'delivered', 'alpha to bob'],
  ]);
  assert.deepStrictEqual(h.get('messages:search')({}, { name: 'DAV' }).rows.map((x) => x.id), [b]);
  assert.deepStrictEqual(h.get('messages:search')({}, { query: 'erin' }).rows.map((x) => x.id), [c]);
  assert.deepStrictEqual(h.get('messages:search')({}, { sinceTs: T0 + 1 }).rows.map((x) => x.id), [c, b]);
  const one = h.get('messages:get')({}, b);
  assert.deepStrictEqual([one.ok, one.row.body, one.row.fromName], [true, 'carol to dave', 'carol']);
  assert.deepStrictEqual(h.get('messages:get')({}, 'nope'), { ok: false, error: 'no such message' });
  const st = h.get('messages:stats')({});
  assert.deepStrictEqual([st.ok, st.available, st.retainDays, st.rows, st.oldestTs], [true, true, 90, 3, T0]);
});

test('store: searchAll words are quoted like the seat reader, so FTS operators match literally', (t) => {
  const store = mkStore();
  t.after(() => store.close());
  const id = put(store, { body: 'see NEAR a:b here' });
  put(store, { body: 'see b then a here', ts: T0 + 1 });
  assert.deepStrictEqual(store.searchAll({ query: 'a:b' }).rows.map((r) => r.id), [id]);
  assert.deepStrictEqual(store.searchAll({ query: 'NEAR' }).rows.map((r) => r.id), [id]);
  assert.strictEqual(store.stats().failures, 0);
});

test('store: searchAll pages 50 at a time by beforeId, and getAny reads any row', (t) => {
  const store = mkStore();
  t.after(() => store.close());
  const ids = [];
  for (let i = 0; i < 120; i++) ids.push(put(store, { ts: T0 + i, body: `m${i}` }));
  const p1 = store.searchAll({});
  assert.deepStrictEqual([p1.rows.length, p1.total, p1.rows[0].id], [50, 120, ids[119]]);
  const p2 = store.searchAll({ beforeId: p1.rows[49].id });
  assert.deepStrictEqual([p2.rows.length, p2.rows[0].id], [50, ids[69]]);
  const p3 = store.searchAll({ beforeId: p2.rows[49].id });
  assert.deepStrictEqual([p3.rows.length, p3.rows[19].id], [20, ids[0]]);
  assert.strictEqual(store.getAny(ids[5]).body, 'm5');
  assert.strictEqual(store.searchAll({ limit: 999 }).rows.length, 120);
});

test('closed door: a surface other than the desktop is refused by every messages channel unless the host says it can write to terminals', (t) => {
  const store = mkStore();
  t.after(() => store.close());
  const id = put(store, { body: 'secret-ish' });
  const refusal = { ok: false, error: 'the message store is not readable from this connection' };
  for (const [label, over] of [
    ['web, no capability wired', { surface: 'web' }],
    ['web, capability false', { surface: 'web', terminalWrite: false }],
    ['web, capability truthy but not true', { surface: 'web', terminalWrite: 'yes' }],
    ['phone', { surface: 'phone', terminalWrite: false }],
    ['unnamed', { surface: undefined }],
  ]) {
    const h = ipc({ store, ...over });
    const e = { sender: { conn: { viewerOnHost: true, workspaceId: 'default' } } };
    assert.deepStrictEqual(h.get('messages:search')(e, {}), refusal, label);
    assert.deepStrictEqual(h.get('messages:get')(e, id), refusal, label);
    assert.deepStrictEqual(h.get('messages:stats')(e), refusal, label);
  }
  assert.strictEqual(ipc({ store, surface: 'web', terminalWrite: true }).get('messages:get')({}, id).row.body, 'secret-ish');
  assert.strictEqual(ipc({ store }).get('messages:get')({}, id).row.body, 'secret-ish');
});

function filesNaming(re, ...pathspecs) {
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-l', '-E', re, '--', ...pathspecs], { timeout: 30000, killSignal: 'SIGKILL', cwd: REPO, encoding: 'utf8' });
  } catch (e) {
    if (e.status !== 1) throw e;
  }
  return out.split('\n').filter(Boolean).sort();
}

const STORE_READ = 'searchAll|getAny|getDmStore|messages:(stats|search|get)';

test('closed door: the reach of searchAll/getAny and the messages channels is exactly the shared IPC handlers', () => {
  assert.deepStrictEqual(filesNaming('searchAll|getAny', '*.js', ':!test/**'), ['dm-store.js', 'ipc-handlers.js']);
  assert.deepStrictEqual(filesNaming('messages:(stats|search|get)', '*.js', ':!test/**'),
    ['api-contract.js', 'ipc-handlers.js', 'scripts/renderer-smoke.js']);
});

test('closed door: no agent intent reaches the operator store reads', () => {
  const files = ['intent-registry.js', 'intent-catalog.js', 'intent-scanner.js', 'intent-socket.js', 'wire-intents.js', 'ipc-prompt.js'];
  for (const f of files) assert.ok(fs.existsSync(path.join(REPO, f)), `ENTER: ${f} exists`);
  assert.deepStrictEqual(filesNaming(STORE_READ, ...files), []);
  assert.deepStrictEqual(filesNaming('searchAll|getAny|messages:(stats|search|get)', 'session-manager.js'), []);
});

test('closed door: no exec command reaches the operator store reads', () => {
  assert.ok(fs.existsSync(path.join(REPO, 'scripts', 'clodex-run-tests.js')), 'ENTER: exec commands live in scripts/clodex-*.js');
  assert.deepStrictEqual(filesNaming(STORE_READ, 'exec-schema.js', 'scripts/clodex-*.js'), []);
});

test('closed door: no clodexctl verb reaches the operator store reads', () => {
  assert.ok(fs.existsSync(path.join(REPO, 'cli', 'src', 'verbs.js')), 'ENTER: the verb table is in cli/');
  assert.deepStrictEqual(filesNaming(STORE_READ, 'cli/*.js', 'ctl-service.js', 'scripts/clodex-ctl-admin.js'), []);
});

test('closed door: no remote route reaches the operator store reads, and the web page reaches them only through the shared handlers', () => {
  const remote = fs.readFileSync(path.join(REPO, 'remote.js'), 'utf8');
  assert.ok(remote.includes("'/api/dm'"), 'ENTER: the route table is in remote.js');
  assert.doesNotMatch(remote, /\/api\/messages|searchAll|getAny|getDmStore/);
  assert.deepStrictEqual(filesNaming(STORE_READ, 'remote.js', 'remote-wiring.js', 'web-host.js', 'renderer/web/*.js'), []);
  const { ctx, rec } = recordingCtx();
  const walk = async (rows) => {
    for (const row of rows) {
      if (row.run) row.run();
      if (row.submenu) await walk(await Promise.resolve(row.submenu()));
    }
  };
  return (async () => {
    for (const menu of buildMenus(ctx)) await walk(await Promise.resolve(menu.items()));
    assert.ok(rec.emits.some((e) => e[0] === 'request-open-new-dialog'), 'ENTER: the web menubar walk emitted its rows');
    assert.strictEqual(rec.emits.filter((e) => e[0] === 'request-open-messages').length, 1, 'File ▸ Messages opens the view');
  })();
});

test('closed door: no peer-wire call reaches the operator store reads', () => {
  const files = ['peer-client.js', 'peer-wiring.js', 'peer-outbox.js', 'peer-input-queue.js', 'peer-shell.js'];
  for (const f of files) assert.ok(fs.existsSync(path.join(REPO, f)), `ENTER: ${f} exists`);
  assert.deepStrictEqual(filesNaming(STORE_READ, ...files), []);
});

test('closed door: no plugin API reaches the operator store reads', () => {
  const files = ['plugin-api.js', 'plugin-host-engine.js', 'plugin-loader.js', 'renderer/plugin-host.js'];
  for (const f of files) assert.ok(fs.existsSync(path.join(REPO, f)), `ENTER: ${f} exists`);
  assert.deepStrictEqual(filesNaming(STORE_READ, ...files, 'plugins/**/*.js'), []);
});

const WIRING_START = 'const messagesDialog = createMessagesDialog(';

function rendererWiring({ api, doc, button, web }) {
  const src = fs.readFileSync(path.join(REPO, 'renderer', 'renderer.js'), 'utf8');
  const parts = src.split(WIRING_START);
  assert.strictEqual(parts.length, 2, 'ENTER: the renderer builds the view once');
  assert.ok(parts[0].endsWith(';\n'), 'the view is built at top level, on every surface');
  const block = WIRING_START + parts[1].slice(0, parts[1].indexOf('\n\n'));
  const win = new EventTarget();
  win.api = api;
  if (web) win.__CLODEX_WEB__ = true;
  const badge = [];
  const document = { body: doc.body, createElement: doc.createElement, getElementById: (id) => { assert.strictEqual(id, 'messages-open'); return button; } };
  const dialog = new Function('createMessagesDialog', 'window', 'document', 'paintMessagesUnread', `${block}\nreturn messagesDialog;`)(createMessagesDialog, win, document, (n) => badge.push(n));
  return { dialog, win, badge };
}

for (const web of [false, true]) {
  test(`wiring: the ${web ? 'web page' : 'desktop'} footer button and File ▸ Messages open the view, the unread count follows events, a disconnect empties it`, async () => {
    const doc = { body: new FakeEl('body'), createElement: (tag) => new FakeEl(tag) };
    const button = new FakeEl('button');
    const on = {};
    const api = {
      onRequestOpenMessages: (cb) => { on.open = cb; }, onMessagesChanged: (cb) => { on.changed = cb; },
      messagesStats: async () => LIVE,
      messagesSearch: async () => ({ ok: true, rows: [row(1, { snippet: 'zebra snippet' })], total: 1 }),
      messagesGet: async () => ({ ok: true, row: { ...row(1), body: 'zebra body' } }),
    };
    const { dialog, win, badge } = rendererWiring({ api, doc, button, web });
    on.changed({ id: 'n1', ts: T0, kind: 'dm', from: 'a', to: 'b', outcome: null, bytes: 1 });
    assert.deepStrictEqual(badge, [1]);
    await button.fire('click');
    await new Promise(setImmediate);
    assert.deepStrictEqual([dialog.isOpen(), badge], [true, [1, 0]]);
    const [list] = doc.body.find('messages-list');
    const [body] = doc.body.find('messages-body');
    await doc.body.find('messages-row')[0].fire('click');
    assert.ok(body.textContent.includes('zebra body') && list.textContent.includes('zebra snippet'), 'ENTER: the view holds stored text');
    win.dispatchEvent(new Event('clodex-web-disconnected'));
    assert.deepStrictEqual([dialog.isOpen(), list.textContent, body.textContent, doc.body.children.length], [false, '', '', 0]);
    on.open();
    assert.strictEqual(dialog.isOpen(), true);
  });
}

test('wiring: a reply that lands after the disconnect paints nothing', async () => {
  let answer;
  const { dlg, doc } = dialogRig({ stats: LIVE });
  const late = createMessagesDialog({ doc, api: {
    messagesStats: async () => LIVE,
    messagesSearch: () => new Promise((res) => { answer = res; }),
  } });
  assert.strictEqual(dlg.isOpen(), false);
  const opening = late.open();
  await new Promise(setImmediate);
  const [list] = doc.body.find('messages-list');
  late.close();
  answer({ ok: true, rows: [row(1, { snippet: 'late zebra' })], total: 1 });
  await opening;
  assert.deepStrictEqual([list.textContent, doc.body.children.length], ['', 0]);
});

test('page: the footer button is in the shared page and is not hidden', () => {
  assert.match(fs.readFileSync(path.join(REPO, 'renderer', 'index.html'), 'utf8'), /<button id="messages-open"(?![^>]*\bhidden\b)[^>]*>/);
});

test('page: the view writes nothing to browser storage and runs no download, eval or intent', async (t) => {
  const touched = [];
  const trap = (name) => new Proxy({}, { get: (_o, k) => { touched.push(`${name}.${String(k)}`); return () => null; }, set: (_o, k) => { touched.push(`${name}.${String(k)}=`); return true; } });
  const had = {};
  for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
    had[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, get: () => trap(name) });
  }
  t.after(() => { for (const [name, d] of Object.entries(had)) { if (d) Object.defineProperty(globalThis, name, d); else delete globalThis[name]; } });
  globalThis.localStorage.getItem('x');
  assert.deepStrictEqual(touched.splice(0), ['localStorage.getItem'], 'ENTER: the traps record');
  const { dlg, calls, one } = dialogRig({
    stats: LIVE,
    pages: [{ ok: true, rows: [row(1)], total: 2 }, { ok: true, rows: [row(0)], total: 2 }],
    body: { ok: true, row: { ...row(1), body: 'kept in memory only' } },
  });
  await dlg.open();
  await one('messages-row').fire('click');
  await one('messages-more').fire('click');
  dlg.onChanged({ id: 'id9', ts: T0, kind: 'dm', from: 'a', to: 'b', outcome: null, bytes: 1 });
  dlg.close();
  assert.deepStrictEqual(calls.map((c) => c[0]), ['messagesStats', 'messagesSearch', 'messagesGet', 'messagesSearch']);
  assert.deepStrictEqual(touched, []);
  const src = ['renderer/lib/messages-dialog.js', 'renderer/lib/dm-route.js'].map((f) => fs.readFileSync(path.join(REPO, f), 'utf8')).join('\n');
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|innerHTML|insertAdjacentHTML|console\./);
});

class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.parent = null;
    this.ownText = '';
    this.className = '';
    this.dataset = {};
    this.value = '';
    this.listeners = {};
    this.innerHTMLWrites = [];
    const self = this;
    const classes = () => new Set(self.className.split(/\s+/).filter(Boolean));
    this.classList = {
      add: (c) => { const s = classes(); s.add(c); self.className = [...s].join(' '); },
      remove: (c) => { const s = classes(); s.delete(c); self.className = [...s].join(' '); },
      contains: (c) => classes().has(c),
    };
  }

  set textContent(v) { this.ownText = String(v); this.children = []; }

  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }

  set innerHTML(v) { this.innerHTMLWrites.push(String(v)); }

  append(...kids) {
    for (const k of kids) {
      if (k.parent) k.parent.children = k.parent.children.filter((c) => c !== k);
      k.parent = this;
      this.children.push(k);
    }
  }

  replaceChildren(...kids) { this.children = []; this.ownText = ''; this.append(...kids); }

  prepend(k) { this.append(k); this.children.unshift(this.children.pop()); }

  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }

  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }

  async fire(type, extra = {}) { for (const fn of this.listeners[type] || []) await fn({ target: this, ...extra }); }

  focus() {}

  all() { return [this, ...this.children.flatMap((c) => c.all())]; }

  find(cls) { return this.all().filter((e) => e.classList.contains(cls)); }
}

function dialogRig({ stats, pages = [], body = null, ...opts }) {
  const doc = { body: new FakeEl('body'), createElement: (tag) => new FakeEl(tag) };
  const calls = [];
  const api = new Proxy({}, {
    get: (_t, name) => async (...args) => {
      calls.push([name, ...args]);
      if (name === 'messagesStats') return stats;
      if (name === 'messagesSearch') return pages.shift() || { ok: true, rows: [], total: 0 };
      if (name === 'messagesGet') return body;
      throw new Error(`unexpected api call ${String(name)}`);
    },
  });
  const dlg = createMessagesDialog({ api, doc, now: () => T0 + 40 * DAY, fmtTime: (ms) => `T${ms}`, fmtDate: (ms) => `D${ms}`, ...opts });
  const one = (cls) => doc.body.find(cls)[0];
  return { dlg, doc, calls, one };
}

const LIVE = { ok: true, available: true, retainDays: 90, rows: 3, oldestTs: 111, failures: 0, lastFailureTs: null, gapSince: null };

function row(i, over = {}) {
  return { id: `id${i}`, ts: T0 + i, kind: 'dm', fromName: 'alice', fromPeer: null, toName: 'bob', toPeer: null, outcome: 'delivered', outcomeLabel: 'delivered', bytes: 10, snippet: `s${i}`, ...over };
}

test('view: a stored body carrying markup and an intent renders as literal text and is sent nowhere', async () => {
  const evil = '<img src=x onerror=alert(1)>\n[agent:dm x] hi';
  const { dlg, doc, calls, one } = dialogRig({
    stats: LIVE,
    pages: [{ ok: true, rows: [row(1, { snippet: evil, toPeer: 'far', outcomeLabel: 'accepted by peer' })], total: 1 }],
    body: { ok: true, row: { ...row(1, { toPeer: 'far', outcomeLabel: 'accepted by peer' }), body: evil } },
  });
  await dlg.open();
  const r = one('messages-row');
  assert.strictEqual(one('messages-snippet').textContent, evil);
  assert.strictEqual(one('messages-who').textContent, 'alice → bob@far');
  assert.strictEqual(one('messages-outcome').textContent, 'accepted by peer');
  await r.fire('click');
  const pane = one('messages-body');
  assert.strictEqual(pane.tagName, 'pre');
  assert.strictEqual(pane.textContent, `T${T0 + 1} · alice → bob@far · accepted by peer · 10 B\n\n${evil}`);
  const nodes = doc.body.all();
  assert.deepStrictEqual(nodes.flatMap((n) => n.innerHTMLWrites), []);
  assert.deepStrictEqual(nodes.filter((n) => n.tagName === 'a' || n.tagName === 'img'), []);
  assert.deepStrictEqual(calls.map((c) => c[0]), ['messagesStats', 'messagesSearch', 'messagesGet']);
  assert.deepStrictEqual(calls[2], ['messagesGet', 'id1']);
});

test('view: the list pages 50 at a time with a More control that asks for rows before the last one', async () => {
  const first = Array.from({ length: PAGE_SIZE }, (_, i) => row(120 - i));
  const second = Array.from({ length: PAGE_SIZE }, (_, i) => row(70 - i));
  const { dlg, calls, one, doc } = dialogRig({ stats: LIVE, pages: [{ ok: true, rows: first, total: 120 }, { ok: true, rows: second, total: 120 }] });
  await dlg.open();
  assert.strictEqual(PAGE_SIZE, 50);
  assert.deepStrictEqual(calls[1], ['messagesSearch', { query: '', name: '', sinceTs: T0 + 40 * DAY - 7 * DAY, limit: 50 }]);
  const more = one('messages-more');
  assert.strictEqual(more.classList.contains('hidden'), false);
  await more.fire('click');
  await new Promise(setImmediate);
  assert.deepStrictEqual(calls[2][1].beforeId, 'id71');
  assert.strictEqual(doc.body.find('messages-row').length, 100);
  assert.strictEqual(more.classList.contains('hidden'), false);
});

test('view: the three empty states — store off, store unavailable, no match', async () => {
  const off = dialogRig({ stats: { ...LIVE, retainDays: 0 } });
  await off.dlg.open();
  assert.match(off.one('messages-empty').textContent, /^The message store is off/);
  assert.deepStrictEqual(off.calls.map((c) => c[0]), ['messagesStats']);

  const gone = dialogRig({ stats: { ...LIVE, available: false } });
  await gone.dlg.open();
  assert.strictEqual(gone.one('messages-empty').textContent, 'The message store is unavailable on this host.');
  assert.deepStrictEqual(gone.calls.map((c) => c[0]), ['messagesStats']);

  const none = dialogRig({ stats: LIVE, pages: [{ ok: true, rows: [], total: 0 }] });
  await none.dlg.open();
  assert.strictEqual(none.one('messages-empty').textContent, 'No message matches.');
  assert.strictEqual(none.one('messages-more').classList.contains('hidden'), true);
});

test('view: the header shows the row count, the oldest date and the gap line when stats reports failures', async () => {
  const clean = dialogRig({ stats: LIVE, pages: [{ ok: true, rows: [row(1)], total: 1 }] });
  await clean.dlg.open();
  assert.strictEqual(clean.one('messages-head').textContent, '3 messages stored, oldest D111');

  const gap = dialogRig({ stats: { ...LIVE, failures: 2, gapSince: 222 }, pages: [{ ok: true, rows: [row(1)], total: 1 }] });
  await gap.dlg.open();
  assert.strictEqual(gap.one('messages-head').textContent, '3 messages stored, oldest D111, archive has gaps since D222');

  const lastFail = dialogRig({ stats: { ...LIVE, failures: 1, lastFailureTs: 333 }, pages: [] });
  await lastFail.dlg.open();
  assert.strictEqual(lastFail.one('messages-head').textContent, '3 messages stored, oldest D111, archive has gaps since D333');
});

test('ipc: stats with no store reads as unavailable; retainDays 0 is carried for the off state', () => {
  assert.deepStrictEqual(ipc({ store: null }).get('messages:stats')({}),
    { ok: true, available: false, retainDays: 90, rows: 0, oldestTs: null, failures: 0, lastFailureTs: null, gapSince: null });
  assert.deepStrictEqual(ipc({ store: null }).get('messages:search')({}, {}), { ok: true, rows: [], total: 0 });
  const store = mkStore({ getRetainDays: () => 0 });
  try {
    const st = ipc({ store, settings: { dmStore: { retainDays: 0 } } }).get('messages:stats')({});
    assert.deepStrictEqual([st.retainDays, st.available], [0, true]);
  } finally { store.close(); }
});

function liveMeta(i, over = {}) {
  return { id: `new${i}`, ts: T0 + 40 * DAY - 60_000 + i, kind: 'dm', from: 'carol', fromPeer: null, to: 'dave', toPeer: null, outcome: null, bytes: 7, ...over };
}

function liveRig(over = {}) {
  const queued = [];
  const unread = [];
  const rig = dialogRig({
    stats: LIVE,
    pages: [{ ok: true, rows: [row(1, { ts: T0 + 40 * DAY - DAY })], total: 1 }],
    schedule: (fn) => queued.push(fn),
    onUnread: (n) => unread.push(n),
    ...over,
  });
  const flush = () => { const fns = queued.splice(0); for (const fn of fns) fn(); return fns.length; };
  const ids = () => rig.doc.body.find('messages-row').map((r) => r.dataset.id);
  return { ...rig, queued, unread, flush, ids };
}

test('live: an open view on its first page inserts a new matching row on top and updates an outcome in place', async () => {
  const r = liveRig();
  await r.dlg.open();
  assert.deepStrictEqual(r.ids(), ['id1']);
  r.dlg.onChanged(liveMeta(1));
  assert.strictEqual(r.flush(), 1);
  assert.deepStrictEqual(r.ids(), ['new1', 'id1']);
  const top = r.doc.body.find('messages-row')[0];
  assert.strictEqual(top.find('messages-who')[0].textContent, 'carol → dave');
  assert.strictEqual(top.find('messages-outcome')[0].textContent, 'unknown (last known)');
  r.dlg.onChanged(liveMeta(1, { outcome: 'refused:no-such-agent' }));
  r.flush();
  assert.deepStrictEqual(r.ids(), ['new1', 'id1']);
  assert.strictEqual(top.find('messages-outcome')[0].textContent, 'refused:no-such-agent');
  assert.strictEqual(top.classList.contains('messages-refused'), true);
  assert.strictEqual(r.doc.body.find('messages-row')[1].classList.contains('messages-refused'), false);
});

test('live: a row outside the participant or since filter, or a view past its first page, gets no insert', async () => {
  const r = liveRig();
  await r.dlg.open();
  const nameInput = r.doc.body.all().find((e) => e.dataset.f === 'name');
  nameInput.value = 'ALI';
  await r.doc.body.all().find((e) => e.dataset.act === 'search').fire('click');
  r.dlg.onChanged(liveMeta(1));
  r.dlg.onChanged(liveMeta(2, { from: 'alice', ts: T0 }));
  r.dlg.onChanged(liveMeta(3, { to: 'Alicia' }));
  r.flush();
  assert.deepStrictEqual(r.ids(), ['new3']);

  const paged = liveRig({ pages: [{ ok: true, rows: [row(2)], total: 2 }, { ok: true, rows: [row(1)], total: 2 }] });
  await paged.dlg.open();
  await paged.one('messages-more').fire('click');
  await new Promise(setImmediate);
  assert.deepStrictEqual(paged.ids(), ['id2', 'id1'], 'ENTER: the second page loaded');
  paged.dlg.onChanged(liveMeta(1));
  paged.flush();
  assert.deepStrictEqual(paged.ids(), ['id2', 'id1']);
});

test('live: with a search query active a new row shows the refresh line instead of re-running the query', async () => {
  const r = liveRig({ pages: [{ ok: true, rows: [row(1)], total: 1 }, { ok: true, rows: [], total: 0 }] });
  await r.dlg.open();
  r.doc.body.all().find((e) => e.dataset.f === 'query').value = 'lantern';
  await r.doc.body.all().find((e) => e.dataset.act === 'search').fire('click');
  const searches = () => r.calls.filter((c) => c[0] === 'messagesSearch').length;
  assert.strictEqual(searches(), 2, 'ENTER: the query ran');
  const line = r.one('messages-new');
  assert.strictEqual(line.classList.contains('hidden'), true);
  for (let i = 0; i < 5; i++) r.dlg.onChanged(liveMeta(i));
  r.flush();
  assert.strictEqual(searches(), 2);
  assert.deepStrictEqual(r.ids(), []);
  assert.strictEqual(line.classList.contains('hidden'), false);
  assert.strictEqual(line.textContent, 'new messages: refresh');
  assert.strictEqual(NEW_MESSAGES_LINE, 'new messages: refresh');
  await line.fire('click');
  assert.strictEqual(searches(), 3);
  assert.strictEqual(line.classList.contains('hidden'), true);
});

test('live: a burst of 50 events is one scheduled repaint carrying all of them', async () => {
  const r = liveRig();
  await r.dlg.open();
  for (let i = 0; i < 50; i++) r.dlg.onChanged(liveMeta(i));
  assert.strictEqual(r.queued.length, 1);
  assert.strictEqual(r.flush(), 1);
  assert.strictEqual(r.ids().length, 51);
  assert.strictEqual(r.ids()[0], 'new49');
  assert.strictEqual(r.queued.length, 0);
});

test('live: a closed view keeps nothing; the unread count counts recorded rows but not outcomes or the operator, and resets on open', async () => {
  const r = liveRig();
  r.dlg.onChanged(liveMeta(1));
  r.dlg.onChanged(liveMeta(2));
  r.dlg.onChanged(liveMeta(1, { outcome: 'delivered' }));
  r.dlg.onChanged(liveMeta(3, { kind: 'operator', from: 'user' }));
  r.dlg.onChanged(liveMeta(4));
  assert.deepStrictEqual(r.queued, []);
  assert.strictEqual(r.dlg.unread(), 3);
  assert.deepStrictEqual(r.unread, [1, 2, 3]);
  await r.dlg.open();
  assert.strictEqual(r.dlg.unread(), 0);
  assert.deepStrictEqual(r.unread, [1, 2, 3, 0]);
  assert.deepStrictEqual(r.ids(), ['id1']);
  r.dlg.onChanged(liveMeta(5));
  assert.strictEqual(r.dlg.unread(), 0);
  r.dlg.close();
  assert.strictEqual(r.flush(), 1);
  assert.strictEqual(r.dlg.unread(), 0);
  assert.deepStrictEqual([unreadText(0), unreadText(1), unreadText(99), unreadText(100), unreadText(5000)], ['', '1', '99', '99+', '99+']);
});

test('view: a refused row on a fetched page is styled as refused', async () => {
  const { dlg, doc } = dialogRig({
    stats: LIVE,
    pages: [{ ok: true, rows: [row(2, { outcome: 'refused:no-such-agent', outcomeLabel: 'refused: no-such-agent' }), row(1)], total: 2 }],
  });
  await dlg.open();
  const rows = doc.body.find('messages-row');
  assert.deepStrictEqual(rows.map((r) => r.dataset.id), ['id2', 'id1']);
  assert.strictEqual(rows[0].classList.contains('messages-refused'), true);
  assert.strictEqual(rows[1].classList.contains('messages-refused'), false);
});

test('live: an event that lands while the first page is still loading is kept and applied once the page arrives', async () => {
  let release;
  const first = new Promise((res) => { release = res; });
  const r = liveRig({ pages: [first] });
  const opening = r.dlg.open();
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  assert.deepStrictEqual(r.ids(), [], 'ENTER: the first page has not arrived');
  r.dlg.onChanged(liveMeta(1));
  r.flush();
  release({ ok: true, rows: [row(1, { ts: T0 + 40 * DAY - DAY })], total: 1 });
  await opening;
  assert.deepStrictEqual(r.ids(), ['new1', 'id1']);
});
