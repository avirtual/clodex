'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PeerConnection } = require('../peer-client');
const { peerOriginSuffix } = require('../relay-protocol');
const { AGENT_NAME_RE } = require('../catalogs');
const { parseRules } = require('./lib/css-cascade');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

function mkEl() {
  let html = '';
  const classes = new Set();
  const el = {
    style: {}, dataset: {}, children: [], className: '', disabled: false, value: '', offsetWidth: 0, offsetHeight: 0,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    set textContent(v) { html = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
    set innerHTML(v) { html = v; },
    get innerHTML() { return html; },
    addEventListener() {},
    appendChild(c) { el.children.push(c); return c; },
    querySelector: () => mkEl(),
    querySelectorAll: () => [],
    remove() {},
  };
  return el;
}

function mkUi({ active = null } = {}) {
  const els = new Map();
  const byId = (id) => { if (!els.has(id)) els.set(id, mkEl()); return els.get(id); };
  const handlers = {};
  const toasts = [];
  const api = new Proxy({}, {
    get: (_, prop) => (...args) => {
      if (/^on[A-Z]/.test(String(prop))) handlers[prop] = args[0];
      return Promise.resolve(null);
    },
  });
  const doc = { getElementById: byId, createElement: mkEl, addEventListener() {}, removeEventListener() {}, body: mkEl() };
  const withDom = (fn) => {
    const prev = [global.document, global.window];
    global.document = doc;
    global.window = { api, addEventListener() {}, removeEventListener() {} };
    try { return fn(); } finally { [global.document, global.window] = prev; }
  };
  const noop = () => {};
  const sessions = new Map();
  const peerStatuses = new Map();
  const sessionList = mkEl();
  const ui = withDom(() => {
    delete require.cache[require.resolve('../renderer/peers-ui')];
    return require('../renderer/peers-ui').initPeersUi({
      sessions, sessionList, peerStatuses,
      getActiveSession: () => active,
      createTerminal: noop, switchSession: noop, removeSession: noop, updateSidebarActive: noop,
      showToast: (msg) => toasts.push(msg), appendIpcEntry: noop, remeasureReadonlyPeer: noop,
      peerTunnels: new Map(), peerWebTunnels: new Map(), getOurAppVersion: () => '1.2.3', syncSeatAvailability: noop,
      getDeployLineHandlers: () => [], proxyState: new Map(), ctxPct: new Map(), ctxTokens: new Map(),
      peerFilesCount: new Map(), filesUnseen: new Map(), applyCtxBadge: noop, applyWarmBadge: noop, renderProxyBar: noop,
      openFilePeek: noop, isFilesPopoverForKey: () => false, openArgsDialog: noop, openSkillsPopover: noop, moveSessionToPeer: noop,
    });
  });
  const draw = (st) => {
    peerStatuses.set('p1', st);
    sessionList.children.length = 0;
    withDom(() => handlers.onPeerVisible({}));
    const header = sessionList.children.find((c) => c.className.startsWith('peer-header'));
    const row = sessionList.children.find((c) => c.className.includes('peer-item'));
    assert.ok(header && row, 'ENTER: the peer header and its seat row were drawn');
    return { header, row };
  };
  return { ui, handlers, toasts, sessions, peerStatuses, draw, withDom, byId };
}

const peer = (over) => ({
  id: 'p1', label: 'lab', host: 'box-one', origin: 'lab', online: true, version: '1.2.3', caps: ['create'],
  platform: 'linux', sessions: [{ name: 'worker', type: 'claude', cwd: '/w' }], ...over,
});
const nameHtml = (row) => /<div class="session-name">(.*?)<\/div>/.exec(row.innerHTML)[1];
const originSpan = (header) => (/<span class="peer-origin">[^<]*<\/span>/.exec(header.innerHTML) || [null])[0];

test('peer status().origin is the suffix who prints, for a label, a host and an id', () => {
  for (const row of [
    { id: 'p1', label: 'lab', host: 'box-one', want: 'lab' },
    { id: 'p1', label: 'my lab', host: 'box-one', want: 'box-one' },
    { id: 'p1', label: 'my lab', host: 'box one', want: 'p1' },
    { id: 'p1', label: 'my lab', host: null, want: 'p1' },
    { id: 'p1', label: 'http://box.invalid:7900', host: 'box-one', want: 'box-one' },
  ]) {
    const conn = new PeerConnection({ id: row.id, label: row.label, url: 'http://127.0.0.1:1', emit() {} });
    if (row.host) conn.hello = { host: row.host, version: '1.2.3', caps: [], platform: 'linux' };
    const st = conn.status();
    conn.stop();
    assert.strictEqual(st.origin, row.want, JSON.stringify(row));
    assert.strictEqual(st.origin, peerOriginSuffix(st, AGENT_NAME_RE));
    assert.strictEqual(st.host, row.host, 'the node name still travels as it came');
  }
});

test('peerAddress: the origin, else what the header shows', () => {
  const { ui } = mkUi();
  assert.strictEqual(ui.peerAddress({ origin: 'lab', host: 'box-one', label: 'lab' }), 'lab');
  assert.strictEqual(ui.peerAddress({ host: 'box-one', label: 'lab' }), 'box-one');
  assert.strictEqual(ui.peerAddress({ origin: null, host: null, label: 'lab' }), 'lab');
  assert.strictEqual(ui.peerAddress({ origin: 'box-one', host: 'box-one', label: 'my lab' }), 'box-one');
  assert.strictEqual(ui.peerAddress(undefined), 'peer');
});

test('a peer seat row reads name@address, not the name the node gives itself', () => {
  const { row } = mkUi().draw(peer());
  assert.strictEqual(nameHtml(row), 'worker<span class="peer-suffix">@lab</span>');
});

test('the peer bar reads name@address', () => {
  const h = mkUi({ active: 'worker@p1' });
  h.peerStatuses.set('p1', peer());
  h.sessions.set('worker@p1', { peer: { id: 'p1', name: 'worker' } });
  h.withDom(() => h.ui.renderPeerBar());
  assert.match(h.byId('peer-bar').innerHTML, /^<span class="peer-bar-name">worker@lab<\/span>/);
});

test('the shared-file toast reads name@address', () => {
  const h = mkUi();
  h.peerStatuses.set('p1', peer());
  h.sessions.set('worker@p1', { peer: { id: 'p1', name: 'worker' } });
  h.withDom(() => h.handlers.onPeerUi('p1', 'worker', { kind: 'fileView', args: { path: '/w/notes.md' } }));
  assert.deepStrictEqual(h.toasts, ['worker@lab: shared a file — notes.md']);
});

test('the cache toast reads name@address', () => {
  const src = read('renderer', 'renderer.js');
  const start = src.indexOf('function checkWarmthCooldown(');
  assert.ok(start >= 0, 'ENTER: checkWarmthCooldown is in the shipped renderer');
  const body = src.slice(start, src.indexOf('\n}\n', start) + 3);
  const toasts = [];
  const env = {
    proxyState: new Map([['worker@p1', { at: Date.now(), payload: { linked: true, warmth: { state: 'warm', remaining_s: 120, ttl_s: 3600 } } }]]),
    warmWarned: new Set(), PROXY_POLL_MS: 60000, WARM_WARN_S: 300,
    sessions: new Map([['worker@p1', { peer: { id: 'p1', name: 'worker' } }]]),
    peerStatuses: new Map([['p1', peer()]]),
    peerAddress: mkUi().ui.peerAddress,
    showToast: (msg) => toasts.push(msg),
  };
  new Function(...Object.keys(env), `${body}\ncheckWarmthCooldown('worker@p1');`)(...Object.values(env));
  assert.deepStrictEqual(toasts, ['worker@lab: cache going cold in ~2 min.']);
});

test('a peer header keeps the node name and adds the address only when the two differ', () => {
  const { header } = mkUi().draw(peer());
  assert.match(header.innerHTML, /<span class="peer-label">box-one<\/span><span class="peer-origin">@lab<\/span>/);
  assert.strictEqual(header.dataset.tip, 'address @lab · Clodex v1.2.3 · caps: create · linux');

  const same = mkUi().draw(peer({ label: 'box-one', origin: 'box-one' })).header;
  assert.match(same.innerHTML, /<span class="peer-label">box-one<\/span><span class="peer-count">1<\/span>/);
  assert.strictEqual(originSpan(same), null);
  assert.strictEqual(same.dataset.tip, 'Clodex v1.2.3 · caps: create · linux');
});

test('a peer header with an address and no other hover text ends at the address', () => {
  const { header } = mkUi().draw(peer({ version: null }));
  assert.strictEqual(header.dataset.tip, 'address @lab');
});

test('a node name and an address reach the page escaped', () => {
  const { header, row } = mkUi().draw(peer({ host: '<b>box</b>', origin: '<i>x</i>' }));
  assert.strictEqual(originSpan(header), '<span class="peer-origin">@&lt;i&gt;x&lt;/i&gt;</span>');
  assert.strictEqual(nameHtml(row), 'worker<span class="peer-suffix">@&lt;i&gt;x&lt;/i&gt;</span>');
});

test('the header address gives up its width before the label does', () => {
  const css = parseRules(read('renderer', 'styles.css'));
  const hits = css.filter((r) => r.selector.trim() === '.peer-origin');
  assert.strictEqual(hits.length, 1, 'ENTER: one .peer-origin rule');
  assert.match(hits[0].body, /flex: 0 99999 auto;/);
  assert.match(hits[0].body, /min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/);
  assert.match(hits[0].body, /text-transform: none;/);
  const label = css.filter((r) => r.selector.trim() === '.peer-label').map((r) => r.body).join(';');
  assert.match(label, /text-overflow: ellipsis/);
  assert.doesNotMatch(label, /flex/, 'the label keeps the default shrink of 1');
});

function hoverRows(dataset) {
  const saved = [global.document, global.window];
  const card = mkEl();
  let made = 0;
  global.document = { createElement: () => (made++ ? mkEl() : card), body: { appendChild() {} }, addEventListener() {} };
  global.window = { innerWidth: 1000, innerHeight: 800 };
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const on = {};
    delete require.cache[require.resolve('../renderer/session-hovercard')];
    require('../renderer/session-hovercard').initSessionHovercard({
      sessionList: { addEventListener: (ev, fn) => { on[ev] = fn; } },
      proxyState: new Map(), ctxPct: new Map(), ctxTokens: new Map(), proxyPollMs: 1000, typeGlyph: () => 'C',
    });
    const item = {
      dataset: { name: 'seat', type: 'claude', cwd: '/w', ...dataset }, isConnected: true,
      querySelector: () => null, getBoundingClientRect: () => ({ right: 10, top: 10 }),
    };
    on.mouseover({ target: { closest: (sel) => (sel === '.session-item' ? item : null) } });
    mock.timers.tick(1000);
    const rows = [...card.innerHTML.matchAll(/<span class="hc-k">([^<]*)<\/span><span class="hc-v">([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]);
    on.mouseout({ relatedTarget: null });
    return rows;
  } finally {
    mock.timers.reset();
    [global.document, global.window] = saved;
  }
}

test('the hover card shows team and account after effort, each only when the row carries it', () => {
  assert.deepStrictEqual(hoverRows({ team: 'proj', account: 'spare' }),
    [['effort', 'default'], ['team', 'proj'], ['account', 'spare'], ['posture', 'default']]);
  assert.deepStrictEqual(hoverRows({ team: 'proj' }), [['effort', 'default'], ['team', 'proj'], ['posture', 'default']]);
  assert.deepStrictEqual(hoverRows({ account: 'spare' }), [['effort', 'default'], ['account', 'spare'], ['posture', 'default']]);
  assert.deepStrictEqual(hoverRows({}), [['effort', 'default'], ['posture', 'default']]);
  assert.deepStrictEqual(hoverRows({ account: '<b>' })[1], ['account', '&lt;b&gt;']);
});
