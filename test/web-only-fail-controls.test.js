'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');

const SHIM = require.resolve('../renderer/web/api-shim');

async function shimAnswer({ publicBase, hostname, viewerOnHost }) {
  const saved = { window: global.window, location: global.location, document: global.document, WebSocket: global.WebSocket };
  let ws = null;
  global.window = { addEventListener() {} };
  global.location = { protocol: 'http:', host: `${hostname}:7900`, hostname, search: '?workspace=w1' };
  global.document = { addEventListener() {}, visibilityState: 'visible', hasFocus: () => true, createElement: () => ({}), head: { appendChild() {} }, body: { appendChild() {} } };
  global.WebSocket = class { constructor() { ws = this; this.readyState = 1; } send() {} close() {} };
  delete require.cache[SHIM];
  try {
    const shim = require(SHIM);
    shim.start();
    ws.onopen();
    ws.onmessage({ data: JSON.stringify({ t: 'welcome', workspaceId: 'w1', home: '/h', proxyBase: 'http://127.0.0.1:7800', wirescopePublicBase: publicBase, viewerOnHost }) });
    await new Promise((r) => setImmediate(r));
    return shim.canOpenWirescope('http://127.0.0.1:7800');
  } finally {
    delete require.cache[SHIM];
    Object.assign(global, saved);
  }
}

test('the shim answers whether this page can open the node\'s wirescope', async () => {
  const rows = [
    ['browser on the node\'s machine, public base set', 'http://127.0.0.1:7811', '127.0.0.1', true, true],
    ['another machine, no public base', '', 'node.example', false, false],
    ['another machine, public base set', 'http://node.example:7811', 'node.example', false, true],
  ];
  for (const [name, publicBase, hostname, viewerOnHost, want] of rows) {
    assert.strictEqual(await shimAnswer({ publicBase, hostname, viewerOnHost }), want, name);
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
