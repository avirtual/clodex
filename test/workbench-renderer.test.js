'use strict';
// workbench-renderer.test.js — the workbench's RENDERER half, driven through a
// fake rhost and a fake DOM.
//
// Written for a regression Bogdan found by RUNNING the headless workbench: in
// v5.4.0 the Files tree painted; in v5.5.1 the overlay opened but showed no file
// structure, and nothing in it could be clicked — buttons still lit on hover
// (CSS) while every click did nothing. It read like an invisible div on top. It
// was not: `wire()` threw a third of the way in, so the ~28 listeners below the
// throw were never attached and the tree was never painted. A half-wired overlay
// is indistinguishable from an overlaid one by eye, which is why this is pinned
// behaviourally rather than by looking at the source.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const PLUGIN = path.join(__dirname, '..', 'plugins', 'workbench', 'renderer.js');

// ── A fake DOM, sized to what wire() touches ────────────────────────────────
// Elements are minted lazily per id and cached, so any id the renderer asks for
// exists. The ONE behaviour modelled faithfully is the one under test:
// `remove()` detaches the node, and a later query for that id returns null —
// exactly as a real querySelector does. Everything else is a permissive sink.
function makeDom() {
  const byId = new Map();
  const removed = new Set();
  const listeners = [];

  const makeEl = (id) => {
    const el = {
      id,
      isConnected: true,
      disabled: false,
      value: '',
      textContent: '',
      innerHTML: '',
      title: '',
      style: {},
      dataset: {},
      classList: {
        add() {}, remove() {}, toggle() {}, contains() { return false; },
      },
      addEventListener(type, fn) { listeners.push({ id, type, fn }); },
      removeEventListener() {},
      appendChild() {},
      querySelectorAll() { return []; },
      querySelector() { return makeEl(`${id}-child`); },
      closest() { return null; },
      focus() {}, blur() {}, scrollIntoView() {},
      getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; },
      remove() { el.isConnected = false; removed.add(id); byId.delete(id); },
    };
    return el;
  };

  const resolve = (sel) => {
    if (typeof sel !== 'string' || !sel.startsWith('#')) return makeEl(sel);
    const id = sel.slice(1);
    if (removed.has(id)) return null;      // the real DOM's answer after remove()
    if (!byId.has(id)) byId.set(id, makeEl(id));
    return byId.get(id);
  };

  const rootEl = {
    innerHTML: '',
    querySelector: resolve,
    querySelectorAll() { return []; },
    addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  };

  return { rootEl, listeners, removed, resolve };
}

// ── A fake rhost ────────────────────────────────────────────────────────────
// `mount` is captured rather than called: the host calls it at first open, and
// the test drives that moment itself.
function makeRhost({ answers = {}, sessions = [], confirmAnswer = true, pickAnswer = null } = {}) {
  const state = { mount: null, onOpen: null, toasts: [], invokes: [], confirms: 0, confirmTexts: [], picks: 0 };
  const rhost = {
    workspaceId: 'default',
    setTimeout(fn) { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    invoke(method, ...args) {
      state.invokes.push({ method, args });
      const canned = answers[method];
      return Promise.resolve(
        typeof canned === 'function' ? canned(...args) : (canned || { ok: true }));
    },
    log: { info() {}, error() {}, warn() {} },
    sessions: {
      active: () => null,
      listWorkspace: () => Promise.resolve(sessions),
      onChange: () => () => {},
availability: () => ({}),
    },
    ui: {
      showToast(msg) { state.toasts.push(msg); },
      pickDirectory: () => { state.picks++; return Promise.resolve(pickAnswer); },
      confirm: (text) => { state.confirms++; state.confirmTexts.push(text); return confirmAnswer; },
      surfaces: {
        overlay(spec) {
          state.mount = spec.mount;
          state.onOpen = spec.onOpen;
          return { open() {}, close() {}, isOpen: () => false };
        },
      },
      commands: { register: () => () => {} },
      sidebar: { rowBadge: () => () => {}, requestRelayout() {}, footerButton: () => () => {} },
      settings: { section: () => () => {} },
      statusBar: { item: () => () => {} },
    },
    on: () => () => {},
    onDispose: () => {},
  };
  return { rhost, state };
}

// Mount the plugin with `window.__CLODEX_WEB__` set to `web`, and report whether
// wire() ran to completion.
function installGlobals({ web, dom, created, rhost }) {
  global.window = { __CLODEX_WEB__: web, addEventListener() {}, removeEventListener() {} };
  global.confirm = rhost.ui.confirm;
  global.document = {
    createElement: () => {
      const listeners = [];
      const el = {
        style: {}, dataset: {}, classList: { add() {}, remove() {} }, listeners,
        appendChild() {}, addEventListener(type, fn) { listeners.push({ type, fn }); },
        textContent: '', innerHTML: '', value: '',
      };
      created.push(el);
      return el;
    },
    addEventListener() {}, removeEventListener() {},
    querySelector: dom.resolve, getElementById: (id) => dom.resolve(`#${id}`),
  };
}

function mountWorkbench({ web }) {
  const savedWindow = global.window;
  const savedDocument = global.document;
  const savedConfirm = global.confirm;
  const dom = makeDom();
  const { rhost, state } = makeRhost();

  installGlobals({ web, dom, created: [], rhost });

  try {
    delete require.cache[require.resolve(PLUGIN)];
    require(PLUGIN).activate(rhost);
    assert.ok(state.mount, 'ENTER: the plugin registered an overlay surface with a mount');
    let error = null;
    try { state.mount(dom.rootEl); } catch (e) { error = e; }
    return { error, dom, state };
  } finally {
    if (savedWindow === undefined) delete global.window; else global.window = savedWindow;
    if (savedDocument === undefined) delete global.document; else global.document = savedDocument;
    if (savedConfirm === undefined) delete global.confirm; else global.confirm = savedConfirm;
  }
}

const drain = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

// Mount AND drive the host's open on the Files tab, against a canned `fs.list`.
// The globals must stay installed across the open (it creates the tree rows) and
// across any click a test drives afterwards, so the caller owns `restore()`.
async function openFilesSession({
  entries = [], cwd = '/tmp/seat', answers = {}, confirmAnswer, pickAnswer, seed, web = false,
} = {}) {
  const saved = { window: global.window, document: global.document, confirm: global.confirm };
  const restore = () => {
    if (saved.window === undefined) delete global.window; else global.window = saved.window;
    if (saved.document === undefined) delete global.document; else global.document = saved.document;
    if (saved.confirm === undefined) delete global.confirm; else global.confirm = saved.confirm;
  };
  const dom = makeDom();
  const created = [];
  const { rhost, state } = makeRhost({
    sessions: [{ name: 'seat', cwd }],
    confirmAnswer,
    pickAnswer,
    answers: {
      'fs.list': (name, rel) => ({ ok: true, dir: rel, entries: rel === '' ? entries : [] }),
      'wt.selected': { ok: true, root: cwd, cwd, selected: null },
      ...answers,
    },
  });

  installGlobals({ web, dom, created, rhost });
  try {
    if (seed) seed(dom);
    delete require.cache[require.resolve(PLUGIN)];
    require(PLUGIN).activate(rhost);
    state.mount(dom.rootEl);
    await state.onOpen({ tab: 'files' });
    // setTab -> refreshTab -> renderExplorer is fired, not awaited; drain the
    // microtask chain behind its two fs.list round trips.
    await drain();
  } catch (e) { restore(); throw e; }
  const rows = () => created.filter((el) => String(el.className || '').includes('explorer-row'));
  const fire = async (id, type = 'click') => {
    await Promise.all(dom.listeners.filter((l) => l.id === id && l.type === type).map((l) => l.fn({})));
    await drain();
  };
  return { dom, rows, state, fire, restore, created };
}

async function openFilesTab(entries) {
  const { rows, state, restore } = await openFilesSession({ entries });
  restore();
  assert.ok(!('confirm' in global) && !('window' in global) && !('document' in global),
    'openFilesSession\'s restore leaves no harness key on global');
  return { rows: rows(), state };
}

test('the overlay wires completely on the WEB frontend', () => {
  // The regression: mount() threw here, so most of the overlay was never wired
  // and the Files tree never painted. The user-visible symptom was "nothing is
  // clickable", which is what an unwired overlay looks like.
  const { error } = mountWorkbench({ web: true });
  assert.equal(error, null,
    `mount() threw on the web frontend, leaving the overlay half-wired: ${error && error.stack}`);
  assert.ok(!('confirm' in global) && !('window' in global) && !('document' in global),
    'the harness leaves no confirm, window or document key on global');
});

test('the overlay wires completely on the DESKTOP frontend', () => {
  const { error } = mountWorkbench({ web: false });
  assert.equal(error, null, `mount() threw on desktop: ${error && error.stack}`);
});

test('wiring reaches the END of wire(), not merely past the browse controls', () => {
  // ENTER: "did not throw" is also true of a mount that silently returned early,
  // so the absence assertion above needs a positive witness that the far end of
  // wire() ran. `workbench-close` is the LAST listener attached (the close X),
  // and the throw sat roughly a third of the way in — so a listener on it means
  // everything between was reached too.
  //
  // Asserted on BOTH surfaces: the web build wires the same set as desktop.
  for (const web of [true, false]) {
    const { listeners } = mountWorkbench({ web }).dom;
    const ids = new Set(listeners.map((l) => l.id));
    assert.ok(ids.has('workbench-close'),
      `${web ? 'web' : 'desktop'}: the close button was never wired — wire() did not reach its end`);
    assert.ok(ids.has('wb-files-refresh'),
      `${web ? 'web' : 'desktop'}: Refresh was never wired`);
    assert.ok(ids.has('wb-worktree-add'),
      `${web ? 'web' : 'desktop'}: Create Worktree was never wired`);
  }
});

test('Up and Go to Folder exist and move the folder on web and on desktop', async () => {
  for (const web of [true, false]) {
    assert.deepStrictEqual([...mountWorkbench({ web }).dom.removed], [], 'no control is removed');
    const s = await openFilesSession({ web, pickAnswer: '/picked' });
    try {
      await s.fire('wb-files-up');
      await s.fire('wb-files-goto');
      assert.equal(s.state.picks, 1);
      assert.deepStrictEqual(setRoots(s.state), [[VIEW, '/tmp'], [VIEW, '/picked']]);
      assert.deepStrictEqual(s.state.toasts, []);
    } finally { s.restore(); }
  }
});

// ── File-row meta: size, and the null-vs-zero distinction ───────────────────
const MTIME = Date.UTC(2026, 0, 2, 3, 4, 5);

test('a file row draws its size; a directory row draws no meta at all', async () => {
  const { rows } = await openFilesTab([
    { name: 'sub', rel: 'sub', type: 'dir', size: null, mtime: null },
    { name: 'big.bin', rel: 'big.bin', type: 'file', size: 2048, mtime: MTIME },
  ]);
  assert.equal(rows.length, 2, 'ENTER: both the dir and the file rows were painted');

  const [dir, file] = rows;
  assert.match(file.innerHTML, /<span class="explorer-meta">2\.0 KB<\/span>/,
    `the file row should carry its size: ${file.innerHTML}`);
  assert.doesNotMatch(dir.innerHTML, /explorer-meta/,
    `a directory's size is not the size of what it holds: ${dir.innerHTML}`);
});

test('a FAILED stat renders nothing, a genuinely EMPTY file renders 0 B', async () => {
  // The whole point of the feature: `size === null` means "could not tell", and
  // showing 0 B for it would assert a fact about the file that nobody measured.
  const { rows } = await openFilesTab([
    { name: 'dangling.txt', rel: 'dangling.txt', type: 'file', size: null, mtime: null },
    { name: 'empty.log', rel: 'empty.log', type: 'file', size: 0, mtime: MTIME },
  ]);
  assert.equal(rows.length, 2, 'ENTER: both the unreadable and the empty file were painted');

  const [failed, empty] = rows;
  assert.doesNotMatch(failed.innerHTML, /explorer-meta/,
    `an unreadable file must show no size at all: ${failed.innerHTML}`);
  assert.match(empty.innerHTML, /<span class="explorer-meta">0 B<\/span>/,
    `an empty file legitimately shows 0 B: ${empty.innerHTML}`);
});

test('the modified date rides the row tooltip, and a null mtime leaves the name alone', async () => {
  const { rows } = await openFilesTab([
    { name: 'dated.txt', rel: 'dated.txt', type: 'file', size: 10, mtime: MTIME },
    { name: 'undated.txt', rel: 'undated.txt', type: 'file', size: null, mtime: null },
  ]);
  assert.equal(rows.length, 2, 'ENTER: both the dated and the undated file were painted');

  const [dated, undated] = rows;
  // Local time, so pin the shape and the components rather than a fixed string:
  // a literal would encode the machine's zone and fail elsewhere.
  const d = new Date(MTIME);
  const pad = (x) => String(x).padStart(2, '0');
  assert.equal(dated.title,
    `dated.txt\nModified ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}`);
  assert.equal(undated.title, 'undated.txt',
    'with no readable mtime the tooltip is the bare filename, not a "Modified" line with nothing after it');
});

test('a file size never reaches innerHTML unescaped by luck — the formatter is total', async () => {
  // fmtSize/fmtWhen are interpolated into innerHTML, so a non-numeric size
  // arriving from a future payload change must yield '' rather than its own
  // string form. Each row's expected output is a literal, not a re-application
  // of the formatter's rule.
  const cases = [
    [undefined, ''],
    [NaN, ''],
    [-1, ''],
    ['12', ''],
    [0, '0 B'],
    [999, '999 B'],
    [1024, '1.0 KB'],
    [1024 * 1024 * 3, '3.0 MB'],
  ];
  const { rows } = await openFilesTab(cases.map(([size], i) => (
    { name: `f${i}.txt`, rel: `f${i}.txt`, type: 'file', size, mtime: MTIME })));
  assert.equal(rows.length, cases.length, 'ENTER: every case row was painted');

  for (let i = 0; i < cases.length; i++) {
    const [, expected] = cases[i];
    const m = /<span class="explorer-meta">([^<]*)<\/span>/.exec(rows[i].innerHTML);
    assert.equal(m ? m[1] : '', expected,
      `size ${JSON.stringify(cases[i][0])} should render as ${JSON.stringify(expected)}: ${rows[i].innerHTML}`);
  }
});

const VIEW = { name: 'seat', root: '/tmp/seat' };
const setRoots = (state) => state.invokes.filter((i) => i.method === 'fs.setRoot').map((i) => i.args);

const DIRTY_OPTS = {
  entries: [{ name: 'a.txt', rel: 'a.txt', type: 'file', size: 1, mtime: MTIME }],
  answers: { 'fs.read': { ok: true, content: 'a' } },
};

async function dirtyEditor(s) {
  const [row] = s.rows();
  assert.ok(row, 'ENTER: the file row was painted');
  await Promise.all(row.listeners.filter((l) => l.type === 'click').map((l) => l.fn({})));
  await drain();
  s.dom.resolve('#wb-textarea').value = 'b';
  await s.fire('wb-textarea', 'input');
  assert.equal(s.dom.resolve('#wb-save').disabled, false, 'ENTER: the open file is dirty');
  assert.equal(s.state.confirms, 0, 'ENTER: opening a clean editor asked nothing');
}

test('Go to Folder opens the host picker', async () => {
  const s = await openFilesSession();
  try {
    await s.fire('wb-files-goto');
    assert.equal(s.state.picks, 1, 'one click, one native dialog, through rhost.ui.pickDirectory');
    assert.equal(s.state.confirms, 0, 'a clean editor is not asked about');
    assert.deepStrictEqual(setRoots(s.state), [], 'a cancelled dialog sets no root');
  } finally { s.restore(); }
});

test('Up is disabled at the fs root and enabled below it', async () => {
  for (const [cwd, disabled] of [['/', true], ['/tmp/seat', false]]) {
    const s = await openFilesSession({
      cwd,
      seed: (dom) => { dom.resolve('#wb-files-up').disabled = !disabled; },
    });
    try {
      assert.equal(s.dom.resolve('#wb-files-up').disabled, disabled,
        `cwd ${cwd}: Up must be ${disabled ? 'disabled, or it loops on dirname("/")' : 'enabled'}`);
    } finally { s.restore(); }
  }
});

test('a declined unsaved-edit prompt stops Go to Folder before the dialog opens', async () => {
  const s = await openFilesSession({ ...DIRTY_OPTS, confirmAnswer: false, pickAnswer: '/picked' });
  try {
    await dirtyEditor(s);
    await s.fire('wb-files-goto');
    assert.equal(s.state.confirms, 1, 'the dirty editor was asked about');
    assert.equal(s.state.picks, 0, 'confirmDiscardEdit guards the dialog, not just the apply');
    assert.deepStrictEqual(setRoots(s.state), [], 'and no root was set');
  } finally { s.restore(); }
});

test('a Go to Folder click asks about unsaved edits exactly ONCE', async () => {
  const s = await openFilesSession({ ...DIRTY_OPTS, confirmAnswer: true, pickAnswer: '/picked' });
  try {
    await dirtyEditor(s);
    await s.fire('wb-files-goto');
    assert.equal(s.state.confirms, 1, 'one modal per click, not one before the dialog and one in setFolderRoot');
    assert.equal(s.state.picks, 1, 'the dialog opened once');
    assert.deepStrictEqual(setRoots(s.state), [[VIEW, '/picked']], 'the picked folder became the root');
  } finally { s.restore(); }
});

test('an Up click with unsaved edits asks exactly once and moves to the parent', async () => {
  const s = await openFilesSession({ ...DIRTY_OPTS, confirmAnswer: true });
  try {
    await dirtyEditor(s);
    await s.fire('wb-files-up');
    assert.equal(s.state.confirms, 1, 'Up never asked itself, so setFolderRoot asks for it');
    assert.deepStrictEqual(setRoots(s.state), [[VIEW, '/tmp']], 'the root moved to the parent');
  } finally { s.restore(); }
});

function askingAnswer(kind, paths) {
  return (...args) => {
    const opts = args[args.length - 1];
    return opts && opts.confirmed ? { ok: true, output: 'pushed' } : { ok: false, error: 'needs a confirmation', confirm: { kind, paths } };
  };
}

for (const web of [false, true]) {
  const where = web ? 'web' : 'desktop';

  test(`${where}: a push to a local repository names it and runs only after the confirm`, async () => {
    for (const confirmAnswer of [false, true]) {
      const s = await openFilesSession({ web, confirmAnswer, answers: {
        'scm.remote': askingAnswer('push-local', ['/srv/x\u202egit']),
        'scm.branches': { ok: true, current: 'main', local: ['main'] },
      } });
      try {
        await s.fire('wb-push');
        const sent = s.state.invokes.filter((i) => i.method === 'scm.remote').map((i) => i.args);
        assert.deepStrictEqual(sent, confirmAnswer
          ? [[VIEW, 'push'], [VIEW, 'push', { confirmed: ['/srv/x\u202egit'] }]]
          : [[VIEW, 'push']]);
        assert.deepStrictEqual(s.state.confirmTexts, [
          'This push writes to a git repository on this machine:\n\n/srv/x\\u{202e}git\n\nPushing runs that repository\'s own hooks. Push anyway?']);
        assert.deepStrictEqual(s.state.toasts, confirmAnswer ? ['git push: pushed'] : []);
      } finally { s.restore(); }
    }
  });

  test(`${where}: a helper push shows the program and url, and a second question keeps the first answer`, async () => {
    const helper = 'git-remote-codecommit codecommit::repo';
    const s = await openFilesSession({ web, confirmAnswer: true, answers: {
      'scm.remote': (name, op, { confirmed = [] } = {}) => {
        for (const [kind, p] of [['push-local', '/srv/r'], ['push-helper', helper]]) {
          if (!confirmed.includes(p)) return { ok: false, error: 'needs a confirmation', confirm: { kind, paths: [p] } };
        }
        return { ok: true, output: 'pushed' };
      },
      'scm.branches': { ok: true, current: 'main', local: ['main'] },
    } });
    try {
      await s.fire('wb-push');
      assert.strictEqual(s.state.confirmTexts.length, 2);
      assert.strictEqual(s.state.confirmTexts[1],
        `This push runs a helper program on this machine:\n\n${helper}\n\nGit's settings here chose the program and the address. Push anyway?`);
      assert.deepStrictEqual(s.state.invokes.filter((i) => i.method === 'scm.remote').pop().args, [VIEW, 'push', { confirmed: ['/srv/r', helper] }]);
      assert.deepStrictEqual(s.state.toasts, ['git push: pushed']);
    } finally { s.restore(); }
  });

  test(`${where}: staging nested repositories asks once for the whole list, from Stage all and from one row`, async () => {
    for (const [label, sentPaths] of [['Stage all', ['a.txt', 'sub/']], ['+', 'a.txt']]) {
      for (const confirmAnswer of [false, true]) {
        const files = ['a.txt', 'sub/'].map((p) => ({ path: p, x: '?', y: '?', untracked: true, staged: false }));
        const s = await openFilesSession({ web, confirmAnswer, answers: {
          'scm.status': { ok: true, branch: 'main', files },
          'scm.branches': { ok: true, current: 'main', local: ['main'] },
          'scm.stage': askingAnswer('stage-nested', ['sub', 'dir/deep']),
        } });
        try {
          await s.fire('wb-scm-refresh');
          const button = s.created.find((el) => el.textContent === label);
          assert.ok(button, `ENTER: the ${label} button was painted`);
          button.listeners[0].fn({ stopPropagation() {} });
          await drain();
          const sent = s.state.invokes.filter((i) => i.method === 'scm.stage').map((i) => i.args);
          assert.deepStrictEqual(sent, confirmAnswer
            ? [[VIEW, sentPaths], [VIEW, sentPaths, { confirmed: ['sub', 'dir/deep'] }]]
            : [[VIEW, sentPaths]]);
          assert.deepStrictEqual(s.state.confirmTexts, [
            'These paths are separate git repositories inside this one:\n\nsub\ndir/deep\n\nStaging them can run their own hooks and filters. Stage anyway?']);
          assert.deepStrictEqual(s.state.toasts, []);
        } finally { s.restore(); }
      }
    }
  });
}

const CHANGE_METHODS = ['fs.write', 'fs.setRoot', 'scm.stage', 'scm.unstage', 'scm.discard',
  'scm.commit', 'scm.checkout', 'scm.remote', 'wt.create', 'wt.remove', 'wt.apply'];
const changesOf = (state) => state.invokes.filter((i) => CHANGE_METHODS.includes(i.method));

const click = async (el, e = {}) => {
  await Promise.all(el.listeners.filter((l) => l.type === 'click').map((l) => l.fn(
    { stopPropagation() {}, target: { closest: () => null }, ...e })));
  await drain();
};
const painted = (s, what, match) => {
  const el = s.created.filter(match).pop();
  assert.ok(el, `ENTER: ${what} was painted`);
  return el;
};
const button = (s, group, label) => painted(s, label, (el) => el.textContent === label && (!group || el.title === group));

const SITES = [
  ['fs.write', ['a.txt', 'b'], async (s) => { await dirtyEditor(s); await s.fire('wb-save'); }],
  ['fs.setRoot', [null], (s) => s.fire('wb-root-indicator')],
  ['fs.setRoot', ['/picked'], (s) => s.fire('wb-files-goto')],
  ['fs.setRoot', ['/repo'], (s) => s.fire('wb-files-up')],
  ['scm.stage', [['dirty.txt']], (s) => click(button(s, null, 'Stage all'))],
  ['scm.stage', ['dirty.txt'], (s) => click(button(s, 'Stage', '+'))],
  ['scm.unstage', [['in.txt']], (s) => click(button(s, null, 'Unstage all'))],
  ['scm.unstage', ['in.txt'], (s) => click(button(s, 'Unstage', '−'))],
  ['scm.discard', ['dirty.txt', { untracked: false }], (s) => click(button(s, 'Discard changes', '⨯'))],
  ['scm.commit', ['a message', {}], (s) => { s.dom.resolve('#wb-commit-msg').value = 'a message'; return s.fire('wb-commit-btn'); }],
  ['scm.checkout', ['other', {}], (s) => { s.dom.resolve('#wb-branch-select').value = 'other'; return s.fire('wb-branch-select', 'change'); }],
  ['scm.checkout', ['new-branch', { create: true }], (s) => s.fire('wb-newbranch')],
  ['scm.remote', ['fetch'], (s) => s.fire('wb-fetch')],
  ['scm.remote', ['pull'], (s) => s.fire('wb-pull')],
  ['scm.remote', ['push'], (s) => s.fire('wb-push')],
  ['wt.apply', ['/repo/linked'], (s) => click(painted(s, 'the linked row', (el) => el.className === 'worktree-item'))],
  ['wt.remove', ['/repo/linked'], (s) => click(button(s, null, 'Remove'))],
  ['wt.create', ['tree-branch', { base: 'main' }], (s) => {
    s.dom.resolve('#wb-worktree-branch').value = 'tree-branch';
    s.dom.resolve('#wb-worktree-base').value = 'main';
    return s.fire('wb-worktree-add');
  }],
];

const SHOWN = { name: 'seat', root: '/repo/shown' };

async function sitesSession({ web, method, reply }) {
  const root = { now: '/repo/shown' };
  const s = await openFilesSession({
    ...DIRTY_OPTS, web, confirmAnswer: true, pickAnswer: '/picked',
    answers: {
      ...DIRTY_OPTS.answers,
      'wt.selected': () => ({ ok: true, root: root.now, cwd: '/tmp/seat', selected: root.now, kind: 'folder' }),
      'scm.status': { ok: true, branch: 'main', files: [
        { path: 'in.txt', x: 'M', y: ' ', staged: true, untracked: false },
        { path: 'dirty.txt', x: ' ', y: 'M', staged: false, untracked: false }] },
      'scm.branches': { ok: true, current: 'main', local: ['main', 'other'] },
      'wt.list': { ok: true, repo: '/repo', worktrees: [
        { path: '/repo', branch: 'main', isMain: true }, { path: '/repo/linked', branch: 'l', isMain: false }] },
      [method]: () => { if (reply.stale) root.now = '/other/shown'; return reply; },
    },
  });
  const savedPrompt = global.prompt;
  global.prompt = () => 'new-branch';
  await s.fire('wb-scm-refresh');
  await s.fire('wb-worktrees-refresh');
  return { ...s, root, restore: () => {
    if (savedPrompt === undefined) delete global.prompt; else global.prompt = savedPrompt;
    s.restore();
  } };
}

test('every change a view starts names the session and the folder the view shows', async () => {
  assert.deepStrictEqual([...new Set(SITES.map(([m]) => m))].sort(), [...CHANGE_METHODS].sort());
  for (const web of [false, true]) {
    for (const [method, args, act] of SITES) {
      const s = await sitesSession({ web, method, reply: { ok: true } });
      try {
        await act(s);
        assert.deepStrictEqual(changesOf(s.state), [{ method, args: [SHOWN, ...args] }], `${method} ${JSON.stringify(args)}`);
      } finally { s.restore(); }
    }
  }
});

test('the renderer sends no change except through the one call that reads a stale reply', () => {
  const src = require('node:fs').readFileSync(PLUGIN, 'utf8');
  for (const m of CHANGE_METHODS) assert.ok(!src.includes(`h.invoke('${m}'`), m);
  const sent = [...src.matchAll(/change(?:Asking)?\('([a-zA-Z.]+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(sent.sort(), ['fs.setRoot', 'fs.setRoot', 'fs.write', 'scm.checkout', 'scm.checkout',
    'scm.commit', 'scm.discard', 'scm.remote', 'scm.stage', 'scm.unstage', 'scm.unstage',
    'wt.apply', 'wt.create', 'wt.remove']);
});

test('a stale reply gives one toast and asks for the folder and the list again', async () => {
  const stale = { ok: false, stale: true, error: 'The Workbench folder of this session was changed elsewhere' };
  const reads = (s) => s.state.invokes.filter((i) => ['wt.selected', 'fs.list'].includes(i.method)).map((i) => i.method);
  for (const [method, args, act] of SITES) {
    const s = await sitesSession({ web: false, method, reply: stale });
    try {
      s.state.toasts.length = 0;
      const before = reads(s).length;
      await act(s);
      assert.deepStrictEqual(s.state.toasts,
        ['Nothing was changed: this session\'s Workbench folder was changed in another window.'], `${method} ${JSON.stringify(args)}`);
      const after = reads(s).slice(before);
      assert.deepStrictEqual(after.slice(0, 2), ['wt.selected', 'fs.list'], `${method} ${JSON.stringify(args)}`);
      assert.equal(s.dom.resolve('#wb-root-indicator').title, '/other/shown');
      assert.equal(s.dom.resolve('#wb-files-scope').textContent, '/other/shown');
    } finally { s.restore(); }
  }
});

test('a stale reply with the Source Control tab active reads the source status again after the folder', async () => {
  const s = await sitesSession({ web: false, method: 'scm.commit', reply: { ok: false, stale: true, error: 'x' } });
  try {
    await s.fire('workbench-tab-scm');
    s.dom.resolve('#wb-commit-msg').value = 'a message';
    const before = s.state.invokes.length;
    await s.fire('wb-commit-btn');
    const after = s.state.invokes.slice(before).map((i) => i.method).filter((m) => ['wt.selected', 'scm.status', 'fs.list'].includes(m));
    assert.deepStrictEqual(after, ['wt.selected', 'scm.status']);
  } finally { s.restore(); }
});

for (const [control, id, list] of [
  ['Source Control Refresh', 'wb-scm-refresh', 'scm.status'],
  ['Worktrees Refresh', 'wb-worktrees-refresh', 'wt.list'],
  ['a tab switch', 'workbench-tab-scm', 'scm.status'],
]) {
  test(`${control} asks for the folder before it reads the list`, async () => {
    const s = await sitesSession({ web: false, method: 'wt.apply', reply: { ok: true } });
    try {
      s.root.now = '/other/shown';
      const before = s.state.invokes.length;
      await s.fire(id);
      const after = s.state.invokes.slice(before).map((i) => i.method).filter((m) => ['wt.selected', list].includes(m));
      assert.deepStrictEqual(after, ['wt.selected', list]);
      assert.equal(s.dom.resolve('#wb-root-indicator').title, '/other/shown');
    } finally { s.restore(); }
  });
}

test('a tab switch overtaken before the folder answers reads no list of its own', async () => {
  const pending = [];
  let hold = false;
  const answer = { ok: true, root: '/tmp/seat', cwd: '/tmp/seat', selected: null };
  const s = await openFilesSession({
    answers: {
      'wt.selected': () => (hold ? new Promise((r) => pending.push(r)) : answer),
      'wt.list': { ok: true, repo: '/repo', worktrees: [] },
      'scm.status': { ok: true, branch: 'main', files: [] },
      'scm.branches': { ok: true, current: 'main', local: [] },
    },
  });
  try {
    hold = true;
    const before = s.state.invokes.length;
    await s.fire('workbench-tab-scm');
    await s.fire('workbench-tab-worktrees');
    assert.equal(pending.length, 2, 'ENTER: both switches are waiting for the folder');
    for (const r of pending) r(answer);
    await drain();
    const lists = s.state.invokes.slice(before).map((i) => i.method).filter((m) => ['scm.status', 'wt.list'].includes(m));
    assert.deepStrictEqual(lists, ['wt.list']);
  } finally { s.restore(); }
});

test('a Back to the session directory that fails is reported from the keyboard too', async () => {
  const s = await sitesSession({ web: false, method: 'fs.setRoot', reply: { ok: false, error: 'why' } });
  try {
    const [key] = s.dom.listeners.filter((l) => l.id === 'wb-root-indicator' && l.type === 'keydown');
    assert.ok(key, 'ENTER: the indicator listens for a key');
    key.fn({ key: 'Enter', preventDefault() {} });
    await drain();
    assert.deepStrictEqual(changesOf(s.state), [{ method: 'fs.setRoot', args: [SHOWN, null] }]);
    assert.deepStrictEqual(s.state.toasts, ['Can\'t go back to the session directory: why']);
  } finally { s.restore(); }
});

test('a stale save keeps the text and the unsaved mark, and a second save still names the folder the file was read from', async () => {
  const s = await sitesSession({ web: false, method: 'fs.write', reply: { ok: false, stale: true, error: 'x' } });
  try {
    const marks = [];
    s.dom.resolve('#wb-dirty').classList.toggle = (cls, on) => marks.push([cls, on]);
    await dirtyEditor(s);
    assert.deepStrictEqual(marks.pop(), ['hidden', false], 'ENTER: the unsaved mark is on');
    marks.length = 0;
    await s.fire('wb-save');
    assert.deepStrictEqual(marks, [], 'nothing touched the mark');
    assert.equal(s.dom.resolve('#wb-textarea').value, 'b');
    assert.equal(s.dom.resolve('#wb-save').disabled, false);
    assert.equal(s.dom.resolve('#wb-files-scope').textContent, '/other/shown', 'ENTER: the view moved on to the other folder');
    await s.fire('wb-save');
    assert.deepStrictEqual(changesOf(s.state).map((i) => i.args), [[SHOWN, 'a.txt', 'b'], [SHOWN, 'a.txt', 'b']]);
  } finally { s.restore(); }
});

test('a change that fails is reported, the per-file Unstage and Discard included', async () => {
  const said = {
    'fs.write': 'Save failed', 'scm.stage': 'Stage failed', 'scm.unstage': 'Unstage failed', 'scm.discard': 'Discard failed',
    'scm.commit': 'Commit failed', 'scm.remote': 'git fetch failed', 'wt.apply': 'Can\'t use that worktree',
    'wt.remove': 'Remove failed', 'wt.create': 'Create worktree failed',
  };
  const saidAt = {
    'scm.checkout ["other",{}]': 'Checkout failed',
    'scm.checkout ["new-branch",{"create":true}]': 'Create branch failed',
    'fs.setRoot [null]': 'Can\'t go back to the session directory',
    'fs.setRoot ["/picked"]': 'Can\'t use that folder',
    'fs.setRoot ["/repo"]': 'Can\'t use that folder',
  };
  let seen = 0;
  for (const [method, args, act] of SITES) {
    const what = saidAt[`${method} ${JSON.stringify(args)}`] || said[method];
    if (!what || ['pull', 'push'].includes(args[0])) continue;
    const s = await sitesSession({ web: false, method, reply: { ok: false, error: 'why' } });
    try {
      await act(s);
      assert.deepStrictEqual(s.state.toasts, [`${what}: why`], `${method} ${JSON.stringify(args)}`);
      seen += 1;
    } finally { s.restore(); }
  }
  assert.equal(seen, 16, 'ENTER: both Unstage buttons, Discard, both checkouts and all three folder moves were pressed');
});

test('removing the worktree the view stands in asks for the folder again and sends nothing more', async () => {
  const s = await sitesSession({ web: false, method: 'wt.remove', reply: { ok: true } });
  try {
    s.root.now = '/repo/linked';
    await s.fire('wb-files-refresh');
    await s.fire('wb-worktrees-refresh');
    const before = s.state.invokes.filter((i) => i.method === 'wt.selected').length;
    await click(button(s, null, 'Remove'));
    assert.deepStrictEqual(changesOf(s.state), [{ method: 'wt.remove', args: [{ name: 'seat', root: '/repo/linked' }, '/repo/linked'] }]);
    assert.equal(s.state.invokes.filter((i) => i.method === 'wt.selected').length, before + 1);
  } finally { s.restore(); }
});
