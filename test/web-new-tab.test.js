'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mount, navQuery } = require('../renderer/web/menubar');
const { renameAfterRestore } = require('../renderer/lib/web-new-tab');
const { recordingCtx } = require('./lib/menubar-ctx');

const tick = () => new Promise((r) => setImmediate(r));

function node() {
  const n = {
    children: [], handlers: {}, style: {}, dataset: {}, className: '', textContent: '',
    classList: { add() {}, remove() {} },
    appendChild(c) { n.children.push(c); return c; },
    insertBefore(c) { n.children.push(c); return c; },
    addEventListener(t, f) { n.handlers[t] = f; },
    removeEventListener() {},
    remove() {},
    getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0 }),
  };
  return n;
}

async function page({ blocked = false, newWorkspace } = {}) {
  const prev = { window: global.window, document: global.document, location: global.location };
  const calls = [];
  const tab = { opener: 'page', location: { href: 'about:blank' }, close: () => calls.push(['close']) };
  const main = node();
  const body = node();
  global.document = {
    head: node(), body,
    getElementById: (id) => (id === 'main' ? main : null),
    createElement: () => node(),
    addEventListener() {}, removeEventListener() {},
  };
  global.location = {
    search: '?workspace=ws-1&via=tunnel',
    href: 'http://box:7900/?workspace=ws-1&via=tunnel',
    assign: (u) => calls.push(['assign', u]),
  };
  const api = {
    ...recordingCtx().ctx.api,
    listWorkspaces: async () => [{ id: 'ws-1', name: 'Alpha' }, { id: 'ws-2', name: 'Beta' }],
    currentWorkspace: async () => 'ws-1',
    newWorkspace: () => { calls.push(['newWorkspace']); return newWorkspace(); },
  };
  const hides = new Set();
  global.window = {
    api,
    innerWidth: 1000,
    addEventListener: (type, fn) => { if (type === 'pagehide') hides.add(fn); },
    removeEventListener: (type, fn) => { if (type === 'pagehide') hides.delete(fn); },
    open: (...a) => { calls.push(['open', ...a]); return blocked ? null : tab; },
  };
  mount({ emit() {}, invoke: () => Promise.resolve() });
  const bar = main.children.find((c) => c.id === 'clx-menubar');
  const top = bar.children.find((c) => c.textContent === 'Window');
  const labelled = (panel, text) => panel.children.find((c) => c.children[0] && c.children[0].textContent === text);
  const openWindowMenu = async () => {
    top.handlers.mousedown({});
    await tick();
    return body.children.filter((c) => c.className === 'clx-mb-drop').pop();
  };
  const restore = () => { Object.assign(global, prev); };
  return { calls, tab, labelled, openWindowMenu, body, hides, restore };
}

async function clickOther(p, label) {
  const drop = await p.openWindowMenu();
  p.labelled(drop, 'Beta').handlers.mouseenter();
  await tick();
  const sub = p.body.children.filter((c) => c.className === 'clx-mb-drop').pop();
  p.labelled(sub, label).handlers.mouseup();
}

const OTHER_ROWS = [
  ['Open', '?workspace=ws-2&via=tunnel'],
  ['Rename…', '?workspace=ws-2&via=tunnel#rename-workspace'],
];

for (const [label, address] of OTHER_ROWS) {
  test(`${label} on another workspace opens one new tab and leaves this page`, async () => {
    const p = await page();
    try {
      await clickOther(p, label);
      assert.deepStrictEqual(p.calls, [['open', address, '_blank']]);
      assert.equal(p.tab.opener, null);
    } finally { p.restore(); }
  });

  test(`${label} on another workspace with the tab blocked navigates this page`, async () => {
    const p = await page({ blocked: true });
    try {
      await clickOther(p, label);
      assert.deepStrictEqual(p.calls, [['open', address, '_blank'], ['assign', address]]);
    } finally { p.restore(); }
  });
}

async function clickNewWorkspace(p) {
  const drop = await p.openWindowMenu();
  p.labelled(drop, 'New Workspace').handlers.mouseup();
}

test('New Workspace opens the blank tab before the id exists, then sends it the absolute address', async () => {
  let resolve;
  const p = await page({ newWorkspace: () => new Promise((r) => { resolve = r; }) });
  try {
    await clickNewWorkspace(p);
    assert.deepStrictEqual(p.calls, [['open', '', '_blank'], ['newWorkspace']]);
    assert.equal(p.tab.location.href, 'about:blank');
    resolve('ws-9');
    await tick();
    assert.equal(p.tab.location.href, 'http://box:7900/?workspace=ws-9&via=tunnel');
    assert.equal(p.tab.opener, null);
    assert.deepStrictEqual(p.calls, [['open', '', '_blank'], ['newWorkspace']], 'this page did not navigate');
  } finally { p.restore(); }
});

const FAILURES = [
  ['a rejected call', () => Promise.reject(new Error('no'))],
  ['a null id', () => Promise.resolve(null)],
];

for (const [name, newWorkspace] of FAILURES) {
  test(`New Workspace on ${name} closes the blank tab and navigates nothing`, async () => {
    const p = await page({ newWorkspace });
    const error = console.error;
    console.error = () => {};
    try {
      await clickNewWorkspace(p);
      await tick();
      assert.deepStrictEqual(p.calls, [['open', '', '_blank'], ['newWorkspace'], ['close']]);
      assert.equal(p.tab.location.href, 'about:blank');
    } finally { console.error = error; p.restore(); }
  });
}

test('New Workspace with the blank tab blocked navigates this page once the id arrives', async () => {
  const p = await page({ blocked: true, newWorkspace: () => Promise.resolve('ws-9') });
  try {
    await clickNewWorkspace(p);
    await tick();
    assert.deepStrictEqual(p.calls, [
      ['open', '', '_blank'], ['newWorkspace'], ['assign', '?workspace=ws-9&via=tunnel'],
    ]);
  } finally { p.restore(); }
});

test('leaving the page while the workspace is being made closes the blank tab once, and the listener goes with the call', async () => {
  let resolve;
  const p = await page({ newWorkspace: () => new Promise((r) => { resolve = r; }) });
  try {
    await clickNewWorkspace(p);
    assert.equal(p.hides.size, 1);
    p.hides.forEach((fn) => fn());
    assert.deepStrictEqual(p.calls, [['open', '', '_blank'], ['newWorkspace'], ['close']]);
    resolve('ws-9');
    await tick();
    assert.equal(p.hides.size, 0);
    assert.equal(p.calls.filter(([c]) => c === 'close').length, 1);
  } finally { p.restore(); }
});

function fragmentPage(hash) {
  const replaced = [];
  const frames = [];
  const win = {
    location: { pathname: '/', search: '?workspace=ws-2', hash },
    history: { state: null, replaceState: (...a) => { replaced.push(a); win.location.hash = ''; } },
    requestAnimationFrame: (f) => frames.push(f),
  };
  return { win, replaced, frames };
}

test('#rename-workspace leaves the address at once and starts one rename after the name and a frame', async () => {
  const { win, replaced, frames } = fragmentPage('#rename-workspace');
  const afterRestore = renameAfterRestore(win);
  assert.deepStrictEqual(replaced, [[null, '', '/?workspace=ws-2']]);
  let started = 0;
  let named;
  const name = new Promise((r) => { named = r; });
  afterRestore(name, () => { started++; });
  afterRestore(name, () => { started++; });
  await tick();
  assert.equal(frames.length, 0, 'the workspace name is not in the sidebar yet');
  named();
  await tick();
  assert.equal(started, 0, 'the restore focuses its terminal on a frame of its own');
  frames.splice(0).forEach((f) => f());
  assert.equal(started, 1);
});

for (const hash of ['', '#other']) {
  test(`a page with the fragment ${JSON.stringify(hash)} starts no rename and keeps its address`, () => {
    const { win, replaced } = fragmentPage(hash);
    assert.equal(renameAfterRestore(win), null);
    assert.deepStrictEqual(replaced, []);
    assert.equal(win.location.hash, hash);
  });
}

test('navQuery drops the rename fragment of the page it is called on', () => {
  const prev = global.location;
  try {
    global.location = { search: '?workspace=ws-2', hash: '#rename-workspace' };
    assert.equal(navQuery('ws-3'), '?workspace=ws-3');
  } finally { global.location = prev; }
});

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('boot reads the fragment before the renderer runs, and the restore calls the hook when it ends', () => {
  const boot = read('renderer/web/boot.js');
  const hooked = boot.indexOf('window.__CLODEX_AFTER_RESTORE__ = renameAfterRestore(window);');
  assert.ok(hooked >= 0 && hooked < boot.indexOf('shim.start()'));
  assert.ok(read('renderer/renderer.js').includes(
    "    document.body.classList.add('sessions-restored');\n"
    + '    if (window.__CLODEX_AFTER_RESTORE__) window.__CLODEX_AFTER_RESTORE__(workspaceNamed, startWorkspaceRename);\n',
  ));
});
