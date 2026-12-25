'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');

const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createWebHost } = require('../web-host');

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const OPEN = { online: true, webHost: { port: 8080, tokenGated: false }, wirescope: { port: 7811 } };
const GATED = { online: true, webHost: { port: 8080, tokenGated: true } };
const DIRECT = { id: 'p1', label: 'box', url: 'https://user:pw@box.example:7900/?token=sekret' };
const TUNNELLED = { id: 'p1', label: 'box', sshHost: 'box' };
const TUNNEL_REFUSAL = 'it is reachable only through a tunnel that ends on the node, and this browser is not on the node';

class FakeSocket extends EventEmitter {
  constructor() { super(); this.OPEN = 1; this.readyState = 1; this.frames = []; }
  send(raw) { this.frames.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.emit('close'); }
}

function fakeTunnels() {
  const managers = [];
  class FakeTunnelManager {
    constructor(opts) { this.opts = opts; this.rows = new Map(); this.opens = []; this.port = 45001 + managers.length * 100; managers.push(this); }
    open(o) {
      this.opens.push(o);
      if (!this.rows.has(o.id)) this.rows.set(o.id, { id: o.id, state: 'down', url: null, localPort: this.port });
      const st = this.rows.get(o.id);
      return { ok: true, status: { ...st }, url: st.url };
    }
    move(id, patch, once = {}) { const st = { ...this.rows.get(id), ...patch }; this.rows.set(id, st); this.opts.onState(id, { ...st, ...once }); }
    up(id) { this.move(id, { state: 'up', url: `http://127.0.0.1:${this.port}` }); }
    ready(id) { this.move(id, { state: 'up', url: `http://127.0.0.1:${this.port}` }, { firstUp: true, ready: true }); }
    close(id) { if (this.rows.has(id)) { this.move(id, { state: 'closed', url: null }); this.rows.delete(id); } return { ok: true }; }
    statusFor(id) { return this.rows.get(id) || null; }
    statuses() { return [...this.rows.values()]; }
    sync() {}
    stopAll() {}
  }
  return { managers, FakeTunnelManager };
}

function rig(t, peer, status, seams = {}) {
  const { managers, FakeTunnelManager } = fakeTunnels();
  const swap = [
    [require('../web-tunnel'), 'WebTunnelManager', FakeTunnelManager],
    [require('../peer-tunnel'), 'TunnelManager', function () { return { sync() {}, urlFor: () => null, statuses: () => [], stopAll() {} }; }],
    [require('../peer-client'), 'PeerManager', function () {
      return { sync() {}, stopAll() {}, statuses: () => [], connections: () => [], get: (id) => (id === peer.id ? { status: () => status } : null) };
    }],
  ].map(([mod, key, fake]) => { const prev = mod[key]; mod[key] = fake; return () => { mod[key] = prev; }; });
  const logs = [];
  const dir = mkTmpRoot('clx-peerweb-');
  const engine = createEngine({
    userDataPath: dir, log: { ...quiet, info: (...a) => logs.push(a.join(' ')) },
    seams: { noSeed: true, enableSandbox: false, registryDir: path.join(dir, 'clodex-home'), ...seams },
  });
  const settings = engine.stores.uiSettings;
  const realGet = settings.get.bind(settings);
  settings.get = () => ({ ...realGet(), peers: [peer] });
  engine.syncPeerManager();
  const web = createWebHost({ engine, log: quiet, host: '127.0.0.1', port: 0, userDataPath: dir });
  t.after(() => {
    web.close();
    try { engine.shutdown(); } catch {}
    for (const undo of swap) undo();
  });

  let seq = 0;
  const page = ({ remoteAddress = '127.0.0.1', headers = {}, hello = {} } = {}) => {
    const ws = new FakeSocket();
    web._wss.emit('connection', ws, { socket: { remoteAddress }, headers });
    const recv = (frame) => ws.emit('message', JSON.stringify(frame));
    recv({ t: 'hello', workspaceId: 'default', ...hello });
    assert.ok(ws.frames.some((f) => f.t === 'welcome'), 'ENTER: the page is connected');
    return {
      ws,
      opened: () => ws.frames.filter((f) => f.t === 'event' && f.channel === 'open-external').map((f) => f.args),
      press: async (channel = 'peer:openWeb') => {
        const id = `q${++seq}`;
        recv({ t: 'invoke', id, channel, args: [peer.id] });
        for (let i = 0; i < 20; i++) {
          const f = ws.frames.find((x) => x.t === 'reply' && x.id === id);
          if (f) { assert.strictEqual(f.ok, true, f.error); return f.value; }
          await new Promise((r) => setImmediate(r));
        }
        throw new Error(`no reply to ${channel}`);
      },
    };
  };
  return { engine, web, page, logs, managers, webTunnel: () => managers.find((m) => m.opens.some((o) => o.remotePort === 8080)) };
}

const REMOTE = { remoteAddress: '192.168.0.79' };

async function listening(r) {
  if (!r.web._server.listening) await once(r.web._server, 'listening');
  return r.web._server.address().port;
}

test('a direct peer opens in the page that asked, once, and in no other', async (t) => {
  const r = rig(t, DIRECT, OPEN);
  const asker = r.page(REMOTE);
  const other = r.page(REMOTE);
  assert.deepStrictEqual(await asker.press(), {
    ok: true, direct: true, url: 'https://box.example:8080', tokenGated: false, opened: true,
  });
  assert.deepStrictEqual(asker.opened(), [['https://box.example:8080']], 'no credential and no ?token= from the peer record');
  assert.deepStrictEqual(other.opened(), []);
});

test('a token-gated direct peer sends no address to the page', async (t) => {
  const r = rig(t, DIRECT, GATED);
  const asker = r.page();
  assert.deepStrictEqual(await asker.press(), {
    ok: true, direct: true, url: 'https://box.example:8080', tokenGated: true, opened: false,
  });
  assert.deepStrictEqual(asker.opened(), []);
});

test('a direct peer on the node\'s own loopback is refused to a browser elsewhere', async (t) => {
  for (const url of ['http://localhost:7902', 'http://[::1]:7902']) {
    const r = rig(t, { ...DIRECT, url }, OPEN);
    const far = r.page(REMOTE);
    const res = await far.press();
    assert.deepStrictEqual(res, { ok: false, opened: false, error: 'its address is on the node\'s own loopback, and this browser is not on the node' }, url);
    assert.deepStrictEqual(far.opened(), [], url);
    const bound = await listening(r);
    for (const host of [`localhost:${bound}`, `127.0.0.1:${bound}`, `[::1]:${bound}`]) {
      const near = r.page({ headers: { host } });
      assert.strictEqual((await near.press()).opened, true, `${url} from ${host}`);
      assert.strictEqual(near.opened().length, 1, `${url} from ${host}`);
    }
  }
});

for (const [why, how] of [
  ['its socket comes from another machine', REMOTE],
  ['it is itself seen through a peer tunnel', { hello: { viaTunnel: true } }],
  ['a reverse proxy on the node forwarded it', { headers: { 'x-forwarded-for': '203.0.113.9' } }],
  ['a reverse proxy that adds no header passed its public Host through', { headers: { host: 'clodex.example' } }],
  ['it claims to be on the node from another machine', { ...REMOTE, hello: { viewerOnHost: true, viaTunnel: false } }],
]) {
  test(`a tunnel-only peer is refused and no tunnel starts when the page is not on the node: ${why}`, async (t) => {
    for (const status of [OPEN, GATED]) {
      const r = rig(t, TUNNELLED, status);
      const far = r.page(how);
      assert.deepStrictEqual(await far.press(), { ok: false, opened: false, error: TUNNEL_REFUSAL });
      assert.deepStrictEqual(r.managers.flatMap((m) => m.opens), [], 'no web forward and no wirescope forward');
      assert.deepStrictEqual(far.opened(), []);
    }
  });
}

for (const [why, host, bound, onNode] of [
  ['127.0.0.1 on the bound port', '127.0.0.1:7801', 7801, true],
  ['127.0.0.1 one port above the bound one', '127.0.0.1:7802', 7801, false],
  ['127.0.0.1 with no port', '127.0.0.1', 7801, false],
  ['127.0.0.1 with no port while bound to 80', '127.0.0.1', 80, true],
  ['[::1] on the bound port', '[::1]:7801', 7801, true],
  ['another port while the bound one is unreadable', '127.0.0.1:9000', null, true],
]) {
  test(`the Host port decides whether the page is on the node: ${why}`, async (t) => {
    const r = rig(t, { ...DIRECT, url: 'http://localhost:7902' }, OPEN);
    await listening(r);
    r.web._server.address = () => (bound === null ? null : { port: bound });
    const page = r.page({ headers: { host } });
    assert.strictEqual((await page.press()).opened, onNode);
    assert.strictEqual(page.opened().length, onNode ? 1 : 0);
  });
}

test('a page reached on another port than the node listens on is refused and sent nothing', async (t) => {
  const r = rig(t, TUNNELLED, OPEN);
  const bound = await listening(r);
  const far = r.page({ headers: { host: `127.0.0.1:${bound === 65535 ? 1 : bound + 1}` } });
  assert.deepStrictEqual(await far.press(), { ok: false, opened: false, error: TUNNEL_REFUSAL });
  assert.deepStrictEqual(r.managers.flatMap((m) => m.opens), []);
  assert.deepStrictEqual(far.opened(), []);
});

test('on the node, each page that pressed before the tunnel was ready gets its address once', async (t) => {
  const r = rig(t, TUNNELLED, OPEN);
  const a = r.page();
  const b = r.page();
  const idle = r.page();
  assert.strictEqual((await a.press()).opened, false, 'nothing is open until the tunnel is');
  await a.press();
  await b.press();
  const tun = r.webTunnel();
  tun.up('p1');
  assert.deepStrictEqual([a.opened(), b.opened()], [[], []], 'up is not ready: the port may not accept yet');
  tun.ready('p1');
  tun.up('p1');
  const url = `http://127.0.0.1:${tun.port}?wirescope=45001&via=tunnel`;
  assert.deepStrictEqual([a.opened(), b.opened(), idle.opened()], [[[url]], [[url]], []]);

  const res = await idle.press();
  assert.strictEqual(res.opened, true, 'a tunnel that is already up opens at once');
  assert.deepStrictEqual([a.opened(), b.opened(), idle.opened()], [[[url]], [[url]], [[url]]]);
});

test('a page that asks while a known tunnel is respawning is served when it is back', async (t) => {
  const r = rig(t, TUNNELLED, OPEN);
  const a = r.page();
  const b = r.page();
  await a.press();
  const tun = r.webTunnel();
  tun.ready('p1');
  tun.move('p1', { state: 'down', url: null });
  assert.strictEqual((await b.press()).opened, false);
  tun.up('p1');
  assert.deepStrictEqual([a.opened().length, b.opened().length], [1, 1]);
});

test('a closed page, a cancelled tunnel and one that gave up send nothing later', async (t) => {
  const r = rig(t, TUNNELLED, OPEN);
  const a = r.page();
  const b = r.page();
  await a.press();
  const tun = r.webTunnel();
  a.ws.readyState = 3;
  tun.ready('p1');
  assert.deepStrictEqual(a.opened(), []);
  assert.ok(r.logs.some((l) => l.includes('not sent: the page that asked is gone')), 'and it is not recorded as sent');

  await b.press('peer:closeWeb');
  assert.strictEqual((await b.press()).opened, false);
  tun.move('p1', { state: 'gave-up', url: null });
  tun.ready('p1');
  assert.deepStrictEqual(b.opened(), [], 'the request ended with the tunnel it was for');
});

test('a token-gated tunnel sends no address, even to a page that asked before the gate went up', async (t) => {
  const status = { ...OPEN };
  const r = rig(t, TUNNELLED, status);
  const a = r.page();
  await a.press();
  status.webHost = GATED.webHost;
  const res = await a.press();
  assert.strictEqual(res.tokenGated, true);
  assert.strictEqual(res.opened, false);
  r.webTunnel().ready('p1');
  assert.deepStrictEqual(a.opened(), []);
});

test('the desktop call opens its own window and says so', (t) => {
  const windows = [];
  const desk = rig(t, DIRECT, OPEN, { openRemoteWindow: (...a) => { windows.push(a); } });
  assert.strictEqual(desk.engine.openPeerWeb('p1').opened, true);
  assert.deepStrictEqual(windows, [['peer:p1', 'https://box.example:8080', { title: 'box — Clodex' }]]);
});

test('a host with neither a window nor a page reports that nothing was opened', (t) => {
  const bare = rig(t, DIRECT, OPEN);
  const res = bare.engine.openPeerWeb('p1');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.opened, false);
});

async function toastFor(reply) {
  const made = [];
  const el = () => {
    const found = new Map();
    const node = {
      style: {}, dataset: {}, listeners: {}, innerHTML: '',
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { node.listeners[type] = fn; },
      appendChild() {}, insertBefore() {}, remove() {}, setAttribute() {},
      querySelector(sel) { if (!found.has(sel)) found.set(sel, el()); return found.get(sel); },
      querySelectorAll: () => [],
    };
    return node;
  };
  const toasts = [];
  const prev = [global.document, global.window];
  const none = () => {};
  const api = new Proxy({}, { get: (_, p) => () => Promise.resolve({ peerOpenWeb: reply, getSidebarView: { ok: true, view: { expandedPeers: [] } } }[p] || null) });
  global.window = { api, addEventListener: none };
  global.document = { getElementById: el, createElement: () => { const n = el(); made.push(n); return n; }, addEventListener: none };
  try {
    delete require.cache[require.resolve('../renderer/peers-ui')];
    const { initPeersUi } = require('../renderer/peers-ui');
    initPeersUi({
      sessions: new Map(), sessionList: el(), showToast: (msg) => toasts.push(msg), getOurAppVersion: () => null,
      peerStatuses: new Map([['p1', { ...OPEN, direct: true, url: 'https://box.example', label: 'box', sessions: [] }]]),
      peerTunnels: new Map(), peerWebTunnels: new Map(), peerFilesCount: new Map(), filesUnseen: new Map(),
      updateSidebarActive: none, syncSeatAvailability: none, renderProxyBar: none, getActiveSession: none,
    });
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    const header = made.find((n) => n.innerHTML.includes('peer-webview'));
    assert.ok(header, 'ENTER: the row has the arrow');
    header.querySelector('.peer-webview').listeners.click({ stopPropagation: none });
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    return toasts;
  } finally { [global.document, global.window] = prev; }
}

test('the toast says Opened only when the reply says something was opened', async () => {
  const base = { ok: true, direct: true, url: 'https://box.example:8080', tokenGated: false };
  assert.deepStrictEqual(await toastFor({ ...base, opened: true }), ['Opened box\'s web UI at https://box.example:8080.']);
  assert.deepStrictEqual(await toastFor({ ...base, opened: false }), ['box\'s web UI is at https://box.example:8080 — it could not be opened from here.']);
  assert.deepStrictEqual(await toastFor({ ...base, tokenGated: true, opened: false }),
    ['box\'s web UI is at https://box.example:8080 — it needs a token, so open it with ?token=…']);
  assert.deepStrictEqual(await toastFor({ ok: false, opened: false, error: TUNNEL_REFUSAL }), [`Can't open box's web UI: ${TUNNEL_REFUSAL}`]);
});
