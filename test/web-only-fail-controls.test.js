'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');

const SHIM = require.resolve('../renderer/web/api-shim');

const PROXY = 'http://127.0.0.1:7800';
const LINK = `${PROXY}/_session?session=abc`;

async function onPage({ publicBase, hostname, viewerOnHost, search = '' }) {
  const saved = { window: global.window, location: global.location, document: global.document, WebSocket: global.WebSocket, setTimeout: global.setTimeout };
  let ws = null;
  const opened = [];
  const toasts = [];
  const el = () => ({ appendChild(c) { if (c.className === 'clx-toast') toasts.push(c.textContent); } });
  global.window = { addEventListener() {}, open: (url) => opened.push(url) };
  global.location = { protocol: 'http:', host: `${hostname}:7900`, hostname, search: `?workspace=w1${search}` };
  global.document = { addEventListener() {}, visibilityState: 'visible', hasFocus: () => true, createElement: el, head: el(), body: el() };
  global.WebSocket = class { constructor() { ws = this; this.readyState = 1; } send() {} close() {} };
  delete require.cache[SHIM];
  try {
    const shim = require(SHIM);
    shim.start();
    ws.onopen();
    ws.onmessage({ data: JSON.stringify({ t: 'welcome', workspaceId: 'w1', home: '/h', proxyBase: PROXY, wirescopePublicBase: publicBase, viewerOnHost }) });
    await new Promise((r) => setImmediate(r));
    const answer = shim.canOpenWirescope(PROXY);
    global.setTimeout = () => {};
    shim.emit('open-external', LINK);
    return { answer, opened, toasts };
  } finally {
    delete require.cache[SHIM];
    Object.assign(global, saved);
  }
}

const NO_ROUTE = "The wirescope dashboard runs on the box's loopback — this browser has no route to it.";
const OWN_MACHINE = `That link points at the box's own machine (${LINK}), which this browser can't reach.`;
const at = (base) => `${base}/_session?session=abc`;

const PAGES = [
  { name: 'same machine, no public base', publicBase: '', hostname: '127.0.0.1', viewerOnHost: true, want: false, opened: [], toasts: [NO_ROUTE] },
  { name: 'another machine, no public base', publicBase: '', hostname: 'node.example', viewerOnHost: false, want: false, opened: [], toasts: [NO_ROUTE] },
  { name: 'another machine, reachable public base', publicBase: 'http://node.example:7811', hostname: 'node.example', viewerOnHost: false, want: true, opened: [at('http://node.example:7811')], toasts: [] },
  { name: 'another machine, loopback public base', publicBase: 'http://localhost:7811', hostname: 'node.example', viewerOnHost: false, want: false, opened: [], toasts: [OWN_MACHINE] },
  { name: 'same machine, loopback public base', publicBase: 'http://localhost:7811', hostname: 'node.local', viewerOnHost: true, want: true, opened: [at('http://localhost:7811')], toasts: [] },
  { name: 'tunnelled page, loopback public base', publicBase: 'http://localhost:7811', hostname: '127.0.0.1', viewerOnHost: true, search: '&via=tunnel', want: false, opened: [], toasts: [OWN_MACHINE] },
  { name: 'page with its own local forward', publicBase: '', hostname: 'node.example', viewerOnHost: false, search: '&wirescope=45501&via=tunnel', want: true, opened: [at('http://127.0.0.1:45501')], toasts: [] },
];

test('the shim answers whether this page can open the node\'s wirescope', async () => {
  for (const row of PAGES) {
    assert.strictEqual((await onPage(row)).answer, row.want, row.name);
  }
});

test('a click opens exactly when the shim answers yes, and toasts otherwise', async () => {
  for (const row of PAGES) {
    const { answer, opened, toasts } = await onPage(row);
    assert.deepStrictEqual(opened, row.opened, row.name);
    assert.deepStrictEqual(toasts, row.toasts, row.name);
    assert.strictEqual(opened.length === 1, answer, row.name);
    assert.strictEqual(toasts.length === 0, answer, row.name);
  }
});

async function popoverBody(kind, canOpenWirescope) {
  const saved = { window: global.window, document: global.document };
  const fake = () => ({
    dataset: {}, style: {}, innerHTML: '', offsetWidth: 320,
    classList: { add() {}, remove() {}, contains: () => false },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }),
    addEventListener() {}, contains: () => false,
  });
  const els = new Map();
  global.document = {
    getElementById: (id) => { if (!els.has(id)) els.set(id, fake()); return els.get(id); },
    createElement: () => { let t = ''; return { set textContent(v) { t = String(v); }, get innerHTML() { return t; } }; },
    addEventListener() {},
  };
  global.window = { innerWidth: 1200, innerHeight: 800, api: {} };
  try {
    const { createPopoverGroup } = require('../renderer/lib/popover-group');
    const init = kind === 'bust'
      ? require('../renderer/popovers/bust-popover').initBustPopover
      : require('../renderer/popovers/cost-popover').initCostPopover;
    const api = init({
      popoverApi: () => ({ bust: async () => ({ ok: true, data: {} }), report: async () => ({ ok: true, data: {} }) }),
      proxyState: new Map([['s', { payload: { base: PROXY, sessionId: 'abc' } }]]),
      barPopovers: createPopoverGroup(),
      canOpenWirescope,
    });
    await api[kind === 'bust' ? 'openBustPopover' : 'openCostPopover']('s', fake());
    return els.get(`${kind}-popover-body`).innerHTML;
  } finally {
    Object.assign(global, saved);
  }
}

test('the two popover links follow the answer', async () => {
  for (const [kind, label] of [['bust', 'Open navigator →'], ['cost', 'Open full dashboard →']]) {
    assert.ok((await popoverBody(kind, () => true)).includes(label), `ENTER: ${kind} link is there with a route`);
    assert.ok((await popoverBody(kind, undefined)).includes(label), `${kind} link is there by default`);
    const without = await popoverBody(kind, (base) => base !== PROXY);
    assert.ok(without.includes('cost-note'), `ENTER: ${kind} body rendered`);
    assert.ok(!without.includes(label), `${kind} link is left out`);
  }
});

test('the run bar segment and the per-turn link are left out when the page cannot open them', () => {
  global.document = { createElement: () => { let t = ''; return { set textContent(v) { t = String(v); }, get innerHTML() { return t; } }; } };
  try {
    const { bustRow, wirescopeSegment } = require('../renderer/lib/render-html');
    const turn = { i: 3, fault: 'content' };
    const base = 'http://127.0.0.1:7800';
    assert.ok(bustRow(turn, base, 'sid').includes('px-link-ext'), 'ENTER: the link is there by default');
    assert.ok(bustRow(turn, base, 'sid', true).includes('px-link-ext'));
    assert.ok(!bustRow(turn, base, 'sid', false).includes('px-link-ext'));
    assert.ok(bustRow(turn, base, 'sid', false).includes('turn 3'), 'the row keeps its turn number');
    assert.ok(wirescopeSegment(base, 'sid', true).includes('px-link'), 'ENTER: the segment is there with a route');
    assert.strictEqual(wirescopeSegment(base, 'sid', false), '');
  } finally {
    delete global.document;
  }
});

test('the run bar and the bust popover hand the answer to the builders', () => {
  const renderer = fs.readFileSync(require.resolve('../renderer/renderer.js'), 'utf8');
  const popover = fs.readFileSync(require.resolve('../renderer/popovers/bust-popover.js'), 'utf8');
  assert.ok(renderer.includes('wirescopeSegment(p.base, p.sessionId, canOpenWirescope(p.base))'));
  assert.ok(renderer.includes('initBustPopover({ popoverApi, proxyState, barPopovers, canOpenWirescope })'));
  assert.ok(popover.includes('bustRow(t, base, sid, canOpenWirescope(base))'));
  assert.ok(renderer.includes('initCostPopover({ popoverApi, proxyState, barPopovers, canOpenWirescope })'));
});

test('the Terminal tab is not offered for a peer seat on a web page', () => {
  const origLoad = Module._load;
  const saved = global.window;
  Module._load = function (request, ...rest) {
    if (request === '@xterm/xterm') return { Terminal: class {} };
    if (request === '@xterm/addon-fit') return { FitAddon: class {} };
    if (request === './lib/term-webgl') return { loadWebglIfEnabled() {} };
    return origLoad.call(this, request, ...rest);
  };
  try {
    const { createTermTab } = require('../renderer/term-tab');
    const rows = [
      ['desktop, peer seat with shell', false, 'remote', true],
      ['web, peer seat with shell', true, 'remote', false],
      ['web, local seat', true, 'claude', true],
      ['desktop, local seat', false, 'claude', true],
    ];
    for (const [name, web, type, offered] of rows) {
      global.window = { __CLODEX_WEB__: web };
      let def = null;
      createTermTab({
        host: { register: (d) => { def = d; return () => {}; } },
        xtermTheme: {},
        getActiveSession: () => 's',
        getSeatType: () => type,
        getSeatShellCap: () => true,
      });
      assert.ok(def, `ENTER: registered (${name})`);
      assert.strictEqual(def.availableFor(), offered, name);
    }
  } finally {
    Module._load = origLoad;
    global.window = saved;
  }
});
