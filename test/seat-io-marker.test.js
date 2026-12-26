'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { classifySender } = require('../renderer/lib/sender-class');

const rendererSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
const stylesSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'styles.css'), 'utf8');

function slice(startMarker, endMarker) {
  const start = rendererSrc.indexOf(startMarker);
  assert.ok(start >= 0, `ENTER: ${startMarker} not found in the shipped renderer`);
  const end = rendererSrc.indexOf(endMarker, start);
  assert.ok(end > start, `ENTER: end of ${startMarker} not found`);
  return rendererSrc.slice(start, end + endMarker.length);
}
const fnSrc = (name) => slice(`function ${name}(`, '\n}\n');

function mkRenderer(extra = {}) {
  const rows = [];
  const created = [];
  const mkNode = () => {
    const stub = () => ({ dataset: {}, addEventListener() {} });
    const node = {
      className: '', dataset: {}, innerHTML: '', on: {},
      chip: { dataset: {} },
      addEventListener(ev, fn) { node.on[ev] = fn; },
      focus() {}, select() {}, replaceWith() {},
      querySelector(sel) { return sel === '.session-chip' ? node.chip : stub(); },
      remove() { const i = rows.indexOf(node); if (i >= 0) rows.splice(i, 1); },
    };
    created.push(node);
    return node;
  };
  const env = {
    document: { createElement: () => mkNode() },
    window: { api: {} },
    CSS: { escape: (s) => s },
    sessionList: {
      querySelector(sel) {
        const m = /data-name="([^"]*)"/.exec(sel);
        return (m && rows.find((r) => r.dataset.name === m[1])) || null;
      },
    },
    streamSeatNames: new Set(),
    sidebarMeta: new Map(),
    ACCOUNT_DEFAULT: 'default',
    insertLocalSessionRow: (item) => rows.push(item),
    esc: (s) => String(s),
    typeGlyph: () => 'C',
    baseName: (p) => p,
    classifySender,
    applyFixChip() {},
    scheduleSidebarRelayout() {},
    sidebarHold: { hold() {}, unhold() {} },
    exitedLabel: () => 'exited',
    sessions: new Map(),
    accountOfRow: () => null,
    movingFailed: new Map(),
    movingToPeer: new Map(),
    pendingPeerMove: new Map(),
    createTerminal() {},
    switchSession() {},
    showToast: () => () => {},
    removeSession: (name) => { const i = rows.findIndex((r) => r.dataset.name === name); if (i >= 0) rows.splice(i, 1); },
    refreshSidebarView() {},
    peerStatuses: new Map(),
    openPeerSessionDialog() {},
    seatViewMemory: new Map(),
    sidePane: { renameSeat() {} },
    alert() {},
    refreshSeatMcp() {},
    respawnSnapshots: new Map(),
    restartFailed: new Map(),
    archivingSessions: new Map(),
    ...extra,
  };
  const names = Object.keys(env);
  const body = [
    slice('const seatIoKind', '\n}\n'),
    'const ticketSteps = new Map(); const paintTicketStep = () => {};',
    fnSrc('markSeatEffort'), fnSrc('markSeatPosture'),
    fnSrc('rowSnapshot'), fnSrc('rebuildLiveRow'),
    fnSrc('exitedRowSnapshot'), fnSrc('archivedRowEntry'),
    fnSrc('addSessionToSidebar'), fnSrc('addArchivedSessionToSidebar'),
    fnSrc('addFailedSessionToSidebar'), fnSrc('addExitedSessionToSidebar'),
    fnSrc('moveSessionWithPicker'), fnSrc('moveSessionToPeerWithDialog'), fnSrc('startRename'),
    fnSrc('failRowOrStash'), `async ${fnSrc('restartOrFailRow')}`, fnSrc('applyTicketBadge'),
    'return { markSeatIo, markSeatEffort, markSeatPosture, exitedRowSnapshot, archivedRowEntry, addSessionToSidebar, addArchivedSessionToSidebar, addFailedSessionToSidebar, addExitedSessionToSidebar, moveSessionWithPicker, moveSessionToPeerWithDialog, startRename, restartOrFailRow };',
  ].join('\n');
  const fns = new Function(...names, body)(...names.map((n) => env[n]));
  return { rows, env, created, mkNode, ...fns };
}

const chipTip = (row) => (/<span class="session-chip"[^>]*>/.exec(row.innerHTML) || [''])[0].includes('data-tip=') ? 'tip' : null;

test('a stream seat marked then added carries data-io="stream" and no chip tip', () => {
  const h = mkRenderer();
  h.markSeatIo('s', 'stream');
  h.addSessionToSidebar('s', 'claude', '/w');
  assert.strictEqual(h.rows[0].dataset.io, 'stream');
  assert.match(h.rows[0].innerHTML, /<span class="session-chip"/);
  assert.strictEqual(chipTip(h.rows[0]), null);
});

test('a pty seat added carries data-io="pty" and no chip tip', () => {
  const h = mkRenderer();
  h.markSeatIo('p', 'pty');
  h.addSessionToSidebar('p', 'codex', '/w');
  assert.strictEqual(h.rows[0].dataset.io, 'pty');
  assert.strictEqual(chipTip(h.rows[0]), null);
});

test('a late markSeatIo flips an existing row and leaves its chip without a tip', () => {
  const h = mkRenderer();
  h.addSessionToSidebar('m', 'claude', '/w');
  assert.strictEqual(h.rows[0].dataset.io, 'pty');
  h.markSeatIo('m', 'stream');
  assert.strictEqual(h.rows[0].dataset.io, 'stream');
  assert.strictEqual(h.rows[0].chip.dataset.tip, undefined);
  h.markSeatIo('m', 'pty');
  assert.strictEqual(h.rows[0].dataset.io, 'pty');
  assert.strictEqual(h.rows[0].chip.dataset.tip, undefined);
});

for (const kind of ['Archived', 'Failed', 'Exited']) {
  test(`${kind.toLowerCase()} rows carry the entry's io, pty when absent, and no chip tip`, () => {
    const h = mkRenderer();
    h[`add${kind}SessionToSidebar`]({ name: 'a', type: 'claude', cwd: '/w', io: 'stream' });
    h[`add${kind}SessionToSidebar`]({ name: 'b', type: 'claude', cwd: '/w' });
    assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.dataset.io, chipTip(r)]),
      [['a', 'stream', null], ['b', 'pty', null]]);
  });
}

test('the stylesheet rounds the chip of a stream row and of a stream hovercard head in one rule', () => {
  const m = /\.session-item\[data-io="stream"\] \.session-chip,\s*\.hovercard-head\[data-io="stream"\] \.session-chip \{([^}]*)\}/.exec(stylesSrc);
  assert.ok(m, 'two-selector stream chip rule present');
  assert.match(m[1], /border-radius: 50%;/);
  assert.match(m[1], /box-shadow: inset 0 0 0 1px/);
});

function withDom(fn) {
  const saved = { document: global.document, window: global.window };
  const card = { style: {}, hidden: true, innerHTML: '', offsetWidth: 0, offsetHeight: 0 };
  global.document = {
    createElement: (tag) => (tag === 'div' && card.id ? {
      set textContent(v) { this.innerHTML = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
    } : card),
    body: { appendChild() {} },
    addEventListener() {},
  };
  global.window = { innerWidth: 1000, innerHeight: 800 };
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try { return fn(card); } finally {
    mock.timers.reset();
    global.document = saved.document;
    global.window = saved.window;
  }
}

function hoverCard(dataset) {
  return withDom((card) => {
    const listeners = {};
    const { initSessionHovercard } = require('../renderer/session-hovercard');
    initSessionHovercard({
      sessionList: { addEventListener: (ev, fn) => { listeners[ev] = fn; } },
      proxyState: new Map(), ctxPct: new Map(), ctxTokens: new Map(),
      proxyPollMs: 1000, typeGlyph: () => 'C',
    });
    const item = {
      dataset: { name: 'seat', type: 'claude', cwd: '/w', ...dataset },
      isConnected: true,
      querySelector: () => null,
      getBoundingClientRect: () => ({ right: 10, top: 10 }),
    };
    listeners.mouseover({ target: { closest: (sel) => (sel === '.session-item' ? item : null) } });
    mock.timers.tick(1000);
    assert.strictEqual(card.hidden, false, 'ENTER: the hovercard was shown');
    const html = card.innerHTML;
    listeners.mouseout({ relatedTarget: null });
    return html;
  });
}

const headIo = (html) => (/<div class="hovercard-head"( data-io="([^"]*)")?>/.exec(html) || [])[2];
const whereLine = (html) => (/<span class="hovercard-type">([^<]*)<\/span>/.exec(html) || [])[1];

test('a stream row renders a hovercard whose head carries data-io="stream" and names the kind', () => {
  const html = hoverCard({ io: 'stream' });
  assert.strictEqual(headIo(html), 'stream');
  assert.strictEqual(whereLine(html), 'claude · stream');
});

test('a pty row renders a hovercard whose head carries data-io="pty" and names it terminal', () => {
  const html = hoverCard({ io: 'pty' });
  assert.strictEqual(headIo(html), 'pty');
  assert.ok(whereLine(html).includes(' · terminal'), whereLine(html));
});

test('the kind follows the backend segment on the hovercard where-line', () => {
  const html = hoverCard({ io: 'stream', backend: 'bedrock' });
  assert.strictEqual(whereLine(html), 'claude · bedrock · stream');
});

test('markSeatEffort stamps the level on an existing row and removes it on null', () => {
  const h = mkRenderer();
  h.addSessionToSidebar('s', 'claude', '/w');
  h.markSeatEffort('s', 'high');
  assert.strictEqual(h.rows[0].dataset.effort, 'high');
  h.markSeatEffort('s', null);
  assert.strictEqual('effort' in h.rows[0].dataset, false);
});

for (const kind of ['Archived', 'Failed', 'Exited']) {
  test(`${kind.toLowerCase()} rows carry the entry's effort, none when absent`, () => {
    const h = mkRenderer();
    h[`add${kind}SessionToSidebar`]({ name: 'a', type: 'codex', cwd: '/w', effort: 'max', posture: 'bypass' });
    h[`add${kind}SessionToSidebar`]({ name: 'b', type: 'claude', cwd: '/w', posture: 'default' });
    assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.dataset.effort, r.dataset.posture]), [['a', 'max', 'bypass'], ['b', undefined, undefined]]);
  });
}

test('the hovercard of an agent row shows the effort level it was spawned with', () => {
  const html = hoverCard({ type: 'claude', effort: 'xhigh' });
  assert.ok(html.includes('<div class="hc-row"><span class="hc-k">effort</span><span class="hc-v">xhigh</span></div>'), html);
});

test('the hovercard of an agent row with no recorded level shows effort default', () => {
  const html = hoverCard({ type: 'claude' });
  assert.ok(html.includes('<div class="hc-row"><span class="hc-k">effort</span><span class="hc-v">default</span></div>'), html);
});

test('the hovercard of a bash row has no effort row', () => {
  const html = hoverCard({ type: 'bash' });
  assert.doesNotMatch(html, /<span class="hc-k">effort<\/span>/);
});

test('the hovercard of an agent row shows its approval posture, default when none, and a bash row shows none', () => {
  const bypass = hoverCard({ type: 'codex', posture: 'bypass' });
  assert.ok(bypass.includes('<div class="hc-row"><span class="hc-k">posture</span><span class="hc-v">bypass</span></div>'), bypass);
  const plain = hoverCard({ type: 'claude' });
  assert.ok(plain.includes('<div class="hc-row"><span class="hc-k">posture</span><span class="hc-v">default</span></div>'), plain);
  assert.doesNotMatch(hoverCard({ type: 'bash' }), /<span class="hc-k">posture<\/span>/);
});

test('a seat that exits or is archived mid-session keeps its effort level on the rebuilt entry', () => {
  const h = mkRenderer();
  h.addSessionToSidebar('s', 'claude', '/w');
  h.markSeatEffort('s', 'xhigh');
  h.markSeatPosture('s', 'bypass');
  assert.strictEqual(h.exitedRowSnapshot('s', 1, {}).effort, 'xhigh');
  assert.strictEqual(h.archivedRowEntry('s', h.rows[0]).effort, 'xhigh');
  assert.strictEqual(h.exitedRowSnapshot('s', 1, {}).posture, 'bypass');
  assert.strictEqual(h.archivedRowEntry('s', h.rows[0]).posture, 'bypass');
  h.markSeatEffort('s', null);
  h.markSeatPosture('s', 'default');
  assert.strictEqual(h.exitedRowSnapshot('s', 1, {}).effort, null);
  assert.strictEqual(h.archivedRowEntry('s', h.rows[0]).effort, null);
  assert.strictEqual(h.exitedRowSnapshot('s', 1, {}).posture, null);
  assert.strictEqual(h.archivedRowEntry('s', h.rows[0]).posture, null);
});

test('markSeatEffort refreshes the seat\'s live split chips when it stamps a level and again when it clears one', () => {
  const h = mkRenderer();
  let refreshed = 0;
  h.env.sessions.set('s', { liveSplit: { refreshStatus: () => { refreshed += 1; } } });
  h.addSessionToSidebar('s', 'claude', '/w');
  const before = refreshed;
  h.markSeatEffort('s', 'high');
  assert.strictEqual(refreshed, before + 1);
  h.markSeatEffort('s', null);
  assert.strictEqual('effort' in h.rows[0].dataset, false);
  assert.strictEqual(refreshed, before + 2);
  h.markSeatPosture('s', 'bypass');
  assert.strictEqual(h.rows[0].dataset.posture, 'bypass');
  assert.strictEqual(refreshed, before + 3);
  h.markSeatPosture('s', 'default');
  assert.strictEqual('posture' in h.rows[0].dataset, false);
  assert.strictEqual(refreshed, before + 4);
});

test('a seat moved to another directory keeps its effort level on the rebuilt row', async () => {
  const api = { selectDirectory: async () => '/new' };
  const h = mkRenderer({ window: { api } });
  api.moveSession = async () => { h.rows.length = 0; return { ok: true, type: 'claude', cwd: '/new' }; };
  h.addSessionToSidebar('s', 'claude', '/w');
  h.markSeatEffort('s', 'xhigh');
  h.markSeatPosture('s', 'bypass');
  await h.moveSessionWithPicker('s');
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.dataset.cwd, r.dataset.effort, r.dataset.posture]), [['s', '/new', 'xhigh', 'bypass']]);
});

test('a seat moved to a peer leaves an archived row whose entry carries its effort level', async () => {
  const api = { moveSessionToPeer: async () => ({ ok: true, peer: 'far', farCwd: '/far' }) };
  const h = mkRenderer({ window: { api } });
  h.addSessionToSidebar('s', 'claude', '/w');
  h.markSeatEffort('s', 'xhigh');
  h.markSeatPosture('s', 'bypass');
  h.moveSessionToPeerWithDialog('s', 'p1', 'far', '/w');
  const res = await h.env.pendingPeerMove.get('s')('/far');
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.dataset.effort, r.dataset.posture]), [['s', 'xhigh', 'bypass']]);
  assert.match(h.rows[0].className, /archived/);
});

test('a peer move that fails but respawns the seat here keeps its effort level on the rebuilt row', async () => {
  const api = {};
  const h = mkRenderer({ window: { api } });
  api.moveSessionToPeer = async () => { h.rows.length = 0; return { ok: false, kept: true, respawned: true, type: 'claude', cwd: '/w', error: 'far refused' }; };
  h.addSessionToSidebar('s', 'claude', '/w');
  h.markSeatEffort('s', 'xhigh');
  h.markSeatPosture('s', 'bypass');
  h.moveSessionToPeerWithDialog('s', 'p1', 'far', '/w');
  await h.env.pendingPeerMove.get('s')('/far');
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.dataset.effort, r.dataset.posture]), [['s', 'xhigh', 'bypass']]);
  assert.doesNotMatch(h.rows[0].className, /failed|archived/);
});

test('a failed move that keeps the seat without respawning carries its effort level on the failed row, on either path', async () => {
  const failed = { ok: false, kept: true, type: 'claude', cwd: '/w', error: 'boom' };
  const api = { selectDirectory: async () => '/new', moveSession: async () => failed, moveSessionToPeer: async () => failed };
  const dir = mkRenderer({ window: { api } });
  dir.addSessionToSidebar('s', 'claude', '/w');
  dir.markSeatEffort('s', 'xhigh');
  dir.markSeatPosture('s', 'bypass');
  await dir.moveSessionWithPicker('s');
  const peer = mkRenderer({ window: { api } });
  peer.addSessionToSidebar('s', 'claude', '/w');
  peer.markSeatEffort('s', 'high');
  peer.markSeatPosture('s', 'read-only');
  peer.moveSessionToPeerWithDialog('s', 'p1', 'far', '/w');
  await peer.env.pendingPeerMove.get('s')('/far');
  assert.deepStrictEqual([dir, peer].map((h) => h.rows.map((r) => [r.dataset.name, r.dataset.effort, r.dataset.posture, /failed/.test(r.className)])),
    [[['s', 'xhigh', 'bypass', true]], [['s', 'high', 'read-only', true]]]);
});

test('a rename that fails but keeps the seat carries its effort level on the failed row', async () => {
  let renamed;
  const api = { renameSession: async () => { const res = { ok: false, kept: true, name: 's', type: 'claude', cwd: '/w', error: 'boom' }; renamed = Promise.resolve(); return res; } };
  const h = mkRenderer({ window: { api } });
  h.addSessionToSidebar('s', 'claude', '/w');
  h.markSeatEffort('s', 'xhigh');
  h.markSeatPosture('s', 'bypass');
  const nameEl = h.mkNode();
  nameEl.textContent = 's';
  h.startRename(h.rows[0], nameEl, 's');
  const input = h.created[h.created.length - 1];
  input.value = 't';
  input.on.blur();
  await renamed;
  await new Promise((r) => setImmediate(r));
  assert.ok(renamed, 'ENTER: the rename reached renameSession');
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.dataset.effort, r.dataset.posture, /failed/.test(r.className)]), [['s', 'xhigh', 'bypass', true]]);
});

const flush = () => new Promise((r) => setImmediate(r));
const noTarget = { target: { closest: () => null } };

test('a failed resume of an archived row leaves the record archived', async () => {
  const calls = [];
  const api = {
    unarchiveSession: async () => { calls.push('unarchive'); },
    retrySpawnSession: async () => { calls.push('retry'); return { ok: false, error: 'x' }; },
  };
  const h = mkRenderer({ window: { api } });
  h.addArchivedSessionToSidebar({ name: 'a', type: 'claude', cwd: '/w' });
  await h.rows[0].on.click(noTarget);
  assert.deepStrictEqual(calls, ['retry']);
  assert.match(h.rows[0].className, /archived/);
});

test('a successful resume of an archived row un-archives the record after the spawn', async () => {
  const calls = [];
  const api = {
    unarchiveSession: async () => { calls.push('unarchive'); },
    retrySpawnSession: async () => { calls.push('retry'); return { ok: true }; },
  };
  const h = mkRenderer({ window: { api } });
  h.addArchivedSessionToSidebar({ name: 'a', type: 'claude', cwd: '/w' });
  await h.rows[0].on.click(noTarget);
  assert.deepStrictEqual(calls, ['retry', 'unarchive']);
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, /archived/.test(r.className)]), [['a', false]]);
});

const fixEntry = { name: 's', type: 'claude', cwd: '/w', fixFor: 'box1' };
const liveFixRow = (h) => h.addSessionToSidebar('s', 'claude', '/w', null, null, null, false, null, 'box1');
const rebuildPaths = [
  { path: 'retry', rebuilt: 's', run: async (h, api) => {
    api.retrySpawnSession = async () => ({ ok: true });
    h.addFailedSessionToSidebar({ ...fixEntry });
    await h.rows[0].on.click(noTarget);
  } },
  { path: 'resume', rebuilt: 's', run: async (h, api) => {
    api.unarchiveSession = async () => ({ ok: true });
    api.retrySpawnSession = async () => ({ ok: true });
    h.addArchivedSessionToSidebar({ ...fixEntry });
    await h.rows[0].on.click(noTarget);
  } },
  { path: 'restart', rebuilt: 's', run: async (h, api) => {
    api.restartSession = async (n) => { h.env.removeSession(n); return { ok: true }; };
    liveFixRow(h);
    await h.restartOrFailRow('s');
  } },
  { path: 'move', rebuilt: 's', run: async (h, api) => {
    api.selectDirectory = async () => '/d';
    api.moveSession = async (n) => { h.env.removeSession(n); return { ok: true, type: 'claude', cwd: '/d' }; };
    liveFixRow(h);
    await h.moveSessionWithPicker('s');
  } },
  { path: 'rename', rebuilt: 't', run: async (h, api) => {
    api.renameSession = async () => ({ ok: true, name: 't', type: 'claude', cwd: '/w' });
    liveFixRow(h);
    h.startRename(h.rows[0], { textContent: 's', replaceWith() {} }, 's');
    const input = h.created[h.created.length - 1];
    input.value = 't';
    input.on.blur();
    await flush();
  } },
];

test('every rebuild path carries a fix seat\'s chip onto the rebuilt row', async () => {
  const got = [];
  for (const { path, rebuilt, run } of rebuildPaths) {
    const api = {};
    const h = mkRenderer({ window: { api }, applyFixChip: (item, f) => { if (f) item.dataset.fixFor = f; } });
    await run(h, api);
    const row = h.rows.find((r) => r.dataset.name === rebuilt && !/failed|archived/.test(r.className));
    assert.ok(row, `ENTER: the ${path} path rebuilt a live row for ${rebuilt}`);
    got.push([path, row.dataset.fixFor]);
  }
  assert.deepStrictEqual(got, [['retry', 'box1'], ['resume', 'box1'], ['restart', 'box1'], ['move', 'box1'], ['rename', 'box1']]);
});

test('a restart keeps the row\'s label, team, wire-off flag, effort and posture', async () => {
  const api = {};
  const h = mkRenderer({ window: { api } });
  api.restartSession = async (n) => { h.env.removeSession(n); return { ok: true }; };
  h.addSessionToSidebar('s', 'claude', '/w', 'lab', null, 'T', true);
  const byClass = h.rows[0].querySelector;
  h.rows[0].querySelector = (sel) => (sel === '.session-name' ? { textContent: 'lab' } : byClass(sel));
  h.markSeatEffort('s', 'xhigh');
  h.markSeatPosture('s', 'bypass');
  await h.restartOrFailRow('s');
  assert.strictEqual(h.rows.length, 1, 'ENTER: one rebuilt row');
  const r = h.rows[0];
  assert.deepStrictEqual([r.dataset.team, r.dataset.noWire, r.dataset.effort, r.dataset.posture, /<div class="session-name">lab<\/div>/.test(r.innerHTML)],
    ['T', '1', 'xhigh', 'bypass', true]);
});

test('a rename re-applies the seat\'s effort and posture on the rebuilt row', async () => {
  const api = { renameSession: async () => ({ ok: true, name: 't', type: 'claude', cwd: '/w' }) };
  const h = mkRenderer({ window: { api } });
  h.addSessionToSidebar('s', 'claude', '/w');
  h.markSeatEffort('s', 'xhigh');
  h.markSeatPosture('s', 'bypass');
  h.startRename(h.rows[0], { textContent: 's', replaceWith() {} }, 's');
  const input = h.created[h.created.length - 1];
  input.value = 't';
  input.on.blur();
  await flush();
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.dataset.effort, r.dataset.posture]), [['t', 'xhigh', 'bypass']]);
});

test('an archived entry keeps the seat\'s io and wire-off flag', () => {
  const h = mkRenderer();
  h.markSeatIo('s', 'stream');
  h.addSessionToSidebar('s', 'claude', '/w', null, null, null, true);
  const e = h.archivedRowEntry('s', h.rows[0]);
  assert.deepStrictEqual({ ...e, archivedAt: 0 },
    { name: 's', type: 'claude', cwd: '/w', label: null, backend: null, team: null, effort: null, posture: null, io: 'stream', noWire: true, ephemeral: false, archivedAt: 0, createdAt: null });
});

test('blurring an unedited rename box on a labelled row does not rename', async () => {
  const calls = [];
  const api = { renameSession: async (...a) => { calls.push(a); return { ok: true, name: a[1], type: 'claude', cwd: '/w' }; } };
  const h = mkRenderer({ window: { api } });
  h.addSessionToSidebar('seat1', 'claude', '/w', 'x2');
  h.startRename(h.rows[0], { textContent: 'x2', replaceWith() {} }, 'seat1');
  const input = h.created[h.created.length - 1];
  assert.strictEqual(input.value, 'x2', 'ENTER: the rename box is seeded with the label');
  input.on.blur();
  await flush();
  assert.strictEqual(calls.length, 0);
});

test('a restart whose respawn fails after the kill removed the row leaves one failed row with the error, and no alert', async () => {
  const api = {};
  const alerts = [];
  const toasts = [];
  const h = mkRenderer({ window: { api }, alert: (m) => alerts.push(m), showToast: (m) => { toasts.push(m); } });
  api.restartSession = async (n) => { h.env.removeSession(n); return { ok: false, error: 'spawn failed' }; };
  h.addSessionToSidebar('s', 'claude', '/w', null, null, 'T');
  await h.restartOrFailRow('s');
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.className, r.dataset.error, r.dataset.team]),
    [['s', 'session-item failed', 'spawn failed', 'T']]);
  assert.deepStrictEqual(alerts, []);
  assert.deepStrictEqual(toasts, ['Restart failed: spawn failed']);
});

test('a restart refused while the seat is still live keeps its live row and draws no failed row', async () => {
  const api = { restartSession: async () => ({ ok: false, error: 'busy' }) };
  const h = mkRenderer({ window: { api } });
  h.addSessionToSidebar('s', 'claude', '/w');
  h.env.sessions.set('s', {});
  await h.restartOrFailRow('s');
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.className]), [['s', 'session-item']]);
});

test('a restart keeps the row\'s ticket dot', async () => {
  const api = {};
  const h = mkRenderer({ window: { api } });
  api.restartSession = async (n) => { h.env.removeSession(n); return { ok: true }; };
  h.addSessionToSidebar('s', 'claude', '/w');
  h.rows[0].dataset.ticket = 't7';
  await h.restartOrFailRow('s');
  assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.className, r.dataset.ticket]), [['s', 'session-item', 't7']]);
});

for (const row of [
  { cls: 'session-item failed', draw: (h) => h.addFailedSessionToSidebar({ name: 's', type: 'claude', cwd: '/w', error: 'x' }) },
  { cls: 'session-item exited', draw: (h) => h.addExitedSessionToSidebar({ name: 's', type: 'claude', cwd: '/w', exitCode: 1 }) },
  { cls: 'session-item archived', draw: (h) => h.addArchivedSessionToSidebar({ name: 's', type: 'claude', cwd: '/w', archivedAt: 1 }) },
]) {
  test(`addSessionToSidebar over a "${row.cls}" row of that name leaves exactly one live row`, () => {
    const h = mkRenderer();
    row.draw(h);
    assert.deepStrictEqual(h.rows.map((r) => r.className), [row.cls], 'ENTER: the placeholder row was drawn');
    h.addSessionToSidebar('s', 'claude', '/w');
    assert.deepStrictEqual(h.rows.map((r) => [r.dataset.name, r.className]), [['s', 'session-item']]);
  });
}

test('a sidebar refresh pass applies the ticket listSessions reports to each row', async () => {
  const rows = { s: { dataset: { name: 's' } }, u: { dataset: { name: 'u', ticket: 't1' } } };
  const painted = [];
  const env = {
    metaRefreshInFlight: false, metaRefreshQueued: null, sidebarMeta: new Map(), mergeMeta: (a, b) => ({ ...a, ...b }),
    window: { api: { sidebarMeta: async () => ({ ok: false }), listSessions: async () => [{ name: 's', ticket: 't9', ticketStep: { code: 'working', text: 'working', since: null } }, { name: 'u', ticket: null, ticketStep: null }] } },
    paintTicketStep: (el, step) => painted.push([el.dataset.name, step && step.text]),
    CSS: { escape: (s) => s },
    sessionList: { querySelector: (sel) => rows[(/data-name="([^"]*)"/.exec(sel) || [])[1]] || null },
    refreshSeatsMcp() {}, applyAccountChip() {}, markSeatVoice() {}, markSeatEffort() {}, markSeatPosture() {}, applyCloneChip() {},
    refreshSidebarView() {}, scheduleSidebarRelayout() {}, pluginBar: { renderFooterButtons() {} },
  };
  const refresh = new Function(...Object.keys(env), `const ticketSteps = new Map();\n${fnSrc('applyTicketBadge')}\nreturn async ${fnSrc('refreshSidebarMeta')}`)(...Object.values(env));
  await refresh();
  assert.deepStrictEqual([rows.s.dataset.ticket, rows.u.dataset.ticket], ['t9', undefined]);
  assert.deepStrictEqual(painted, [['s', 'working'], ['u', null]]);
});

test('a session-ticket push paints the step on the seat\'s row, and a rebuilt row keeps it', () => {
  const rows = { s: { dataset: { name: 's' } } };
  const painted = [];
  let push = null;
  const env = {
    window: { api: { onSessionTicket: (fn) => { push = fn; } } },
    CSS: { escape: (s) => s },
    sessionList: { querySelector: (sel) => rows[(/data-name="([^"]*)"/.exec(sel) || [])[1]] || null },
    paintTicketStep: (el, step) => painted.push([el.dataset.ticket, step]),
  };
  const apply = new Function(...Object.keys(env), `const ticketSteps = new Map();\n${fnSrc('applyTicketBadge')}\n${slice('window.api.onSessionTicket(', '\n});\n')}\nreturn applyTicketBadge;`)(...Object.values(env));
  const ticketStep = { code: 'review', text: 'in review, round 2 (3m)', since: 5 };
  push({ name: 's', ticket: null, ticketStep });
  apply('s', 't4');
  push({ name: 's', ticket: 't4', ticketStep: null });
  assert.deepStrictEqual(painted, [[undefined, ticketStep], ['t4', ticketStep], ['t4', null]]);
  const h = mkRenderer();
  h.addSessionToSidebar('s', 'claude', '/w');
  assert.match(h.rows[0].innerHTML, /<span class="session-loop"><\/span>/, 'the row has the place the step is painted in');
});

test('a seat moved into a window keeps the step the window already had, since its snapshot carries none', () => {
  const row = { dataset: { name: 's' } };
  const painted = [];
  const noop = () => {};
  const env = {
    markSeatIo: noop, markSeatVoice: noop, createTerminal: () => ({ terminal: null }), addSessionToSidebar: noop, markSeatEffort: noop,
    refreshSeatMcp: noop, markSeatPosture: noop, sidebarMeta: new Map(), CSS: { escape: (s) => s }, sessionList: { querySelector: () => row },
    paintTicketStep: (el, step) => painted.push(step && step.text),
  };
  const { apply, mount } = new Function(...Object.keys(env), `const ticketSteps = new Map();\n${fnSrc('applyTicketBadge')}\n${fnSrc('mountRestoredSession')}\nreturn { apply: applyTicketBadge, mount: mountRestoredSession };`)(...Object.values(env));
  apply('s', null, { code: 'review', text: 'in review, round 2', since: null });
  mount({ name: 's', type: 'claude', cwd: '/w' });
  mount({ name: 's', type: 'claude', cwd: '/w', ticketStep: null });
  assert.deepStrictEqual(painted, ['in review, round 2', 'in review, round 2', null]);
});
