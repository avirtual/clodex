'use strict';
// menubar-parity.test.js (t905) — the web menubar mirrors the Electron app menu
// with NOTHING enforcing the mirror. t904 was the bill: File > Sandboxes… was a
// snapshot of the desktop taken before the desktop deliberately removed it, and
// the File > Plugins… fallback had correct reasoning with a missing condition,
// so both routes to the dialog showed at once. api-contract.js has exactly this
// problem solved by a parity test; the menus did not.
//
// SCOPE, deliberately narrow: Window-menu section ORDER and manage-row PRESENCE
// only. The two trees legitimately differ elsewhere, so this file must never assert top-level-menu-set equality.
//
// THE TRAP THIS FILE AVOIDS: the expected sequence is a LITERAL written below,
// derived from neither tree. A parity test that computes its expectation from
// one file and compares it to the other asserts only that the code agrees with
// itself, and stays green when both halves drift together.
//
// THE SECOND TRAP: two differently-shaped trees are flattened into comparable
// label sequences here (Electron `type:'separator'` / `enabled:false` vs the
// web's `{sep}` / `{disabled}`). Nearly every assertion below is a universal or
// an absence, and all of those are TRUE of an empty set — so a normalizer that
// quietly dropped the header rows would make the whole file vacuously green.
// Hence the `ENTER:` assertions: the interesting rows are proved to have
// SURVIVED normalization before anything is asserted about their order.

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const path = require('node:path');

const { buildMenus, buildPluginsMenu } = require('../renderer/web/menubar');
const { recordingCtx } = require('./lib/menubar-ctx');

// ── The literal. Derived from the SPEC, not from either implementation. ──────
//
// Peers header → peer rows (or the `(no peers configured)` placeholder) →
// Manage Peered Clodexes… → Sandboxes header → box rows → Manage Clodex
// Sandboxes…
//
// Token space (see normalize* below): `[X]` is an inert row — a section header
// or a disabled placeholder, which are the SAME shape on the desktop and so are
// deliberately not distinguished; `X ▸` is a row that opens a submenu; a bare
// `X` is a clickable action. Separators carry no parity meaning (the web has one
// extra, cosmetically, before `Manage Peered Clodexes…`) and are dropped, which
// is why the literal names none.

const FRESH_INSTALL = [
  '[Peers]',
  '[(no peers configured)]',
  'Manage Peered Clodexes…',
  'Manage Clodex Sandboxes…',
];

const ONE_PEER_ONE_BOX = [
  '[Peers]',
  '● Peer One ▸',
  'Manage Peered Clodexes…',
  '[Sandboxes]',
  '● Box A ▸',
  'Manage Clodex Sandboxes…',
];

const MANAGE_PEERS = 'Manage Peered Clodexes…';
const MANAGE_SANDBOXES = 'Manage Clodex Sandboxes…';
const PEERS_HEAD = '[Peers]';
const SANDBOXES_HEAD = '[Sandboxes]';

// Two spaces on the desktop's peerEntry, one on the web's peerRow. That gap is
// cosmetic, not structural, so it is normalized away rather than pinned.
const squeeze = (s) => String(s).replace(/\s+/g, ' ').trim();

// An Electron menu template row → one token. A `role` row carries no label (the
// OS fills it), so it becomes an explicit `<role:x>` token instead of vanishing:
// the normalizer must never make a row disappear silently.
function normalizeDesktop(rows) {
  const out = [];
  for (const r of rows || []) {
    if (!r) continue;
    if (r.type === 'separator') continue;
    if (!r.label && r.role) { out.push(`<role:${r.role}>`); continue; }
    const label = squeeze(r.label || '');
    if (r.submenu) out.push(`${label} ▸`);
    else if (r.enabled === false || !r.click) out.push(`[${label}]`);
    else out.push(label);
  }
  return out;
}

// The web bar's row shape → the SAME token space.
function normalizeWeb(rows) {
  const out = [];
  for (const r of rows || []) {
    if (!r) continue;
    if (r.sep) continue;
    if (r.head) { out.push(`[${squeeze(r.head)}]`); continue; }
    const label = squeeze(r.label || '');
    if (r.submenu) out.push(`${label} ▸`);
    else if (r.disabled || !r.run) out.push(`[${label}]`);
    else out.push(label);
  }
  return out;
}

// ── Desktop harness. app-menus.js requires('electron') at module load AND uses
// it while buildAppMenu runs, so the stub must be live for both; follows
// test/app-menus-plugins.test.js's buildTemplateWith. ────────────────────────
function desktopTemplate({ peers = [], boxes = [], pluginHost = null, helpCorpus = null, testBoxes, refreshSuiteActivity = null, onMenu = null, onMenus = null, pluginUpdates = [] } = {}) {
  let captured = null;
  const win = { webContents: { send: () => {} } };
  const stub = {
    // setAboutPanelOptions is a no-op on purpose: buildAppMenu calls it on mac
    // and the assertions here read the captured template, not the About panel.
    app: { getName: () => 'Clodex', getVersion: () => '0.0.0', setAboutPanelOptions: () => {} },
    BrowserWindow: { getFocusedWindow: () => win, getAllWindows: () => [win] },
    Menu: { buildFromTemplate: (t) => { captured = t; if (onMenu) onMenu(t); return t; }, setApplicationMenu: () => {} },
    Tray: function Tray() {},
    dialog: {}, shell: {}, nativeImage: { createFromPath: () => ({ setTemplateImage() {} }) },
  };
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return stub;
    return origLoad.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve('../app-menus.js')];
    const { createAppMenus } = require('../app-menus.js');
    const nothing = () => ({ list: () => [], get: () => ({}), sortedByRecent: () => [], statuses: () => [] });
    const menus = createAppMenus({
      DEFAULT_WORKSPACE_ID: 'default', LOG_FILE: '/dev/null', THEME_KEYS: [], path,
      checkForUpdate: () => {}, confirmRestartClodex: () => {}, createWindow: () => null,
      getManager: nothing,
      // No workspaces: the per-workspace block above the Peers section is not
      // what this file pins, and an empty list keeps the Window tail to exactly
      // the two sections under test.
      getWorkspaces: nothing,
      getPeerManager: () => ({ statuses: () => peers }),
      getSandboxManager: () => ({ list: () => boxes }),
      ...(testBoxes !== undefined ? { getSuiteActivity: () => testBoxes } : {}),
      ...(refreshSuiteActivity ? { refreshSuiteActivity } : {}),
      getUpdateInfo: () => null, getUiSettings: nothing,
      getAgentLibrary: nothing, getSkillLibrary: nothing, getEnvScopes: () => null,
      getPromptLibrary: nothing, getTemplates: nothing, getExecLibrary: nothing,
      getPluginHost: () => pluginHost,
      getPluginUpdates: () => pluginUpdates,
      ...(helpCorpus ? { getHelpCorpus: () => helpCorpus } : {}),
    });
    menus.buildAppMenu();
    if (onMenus) onMenus(menus);
    return captured || [];
  } finally {
    Module._load = origLoad;
    delete require.cache[require.resolve('../app-menus.js')];
  }
}

const desktopMenu = (template, label) => (template.find((m) => m && m.label === label) || {});

async function webWindowRows({ peers = [], boxes = [], testBoxes } = {}) {
  const { ctx } = recordingCtx();
  const win = buildMenus({
    ...ctx,
    api: { ...ctx.api, peerList: async () => peers, sandboxListBoxes: async () => boxes, ...(testBoxes !== undefined ? { suiteRunnerActivity: async () => testBoxes } : {}) },
  }).find((m) => m.label === 'Window');
  return normalizeWeb(await Promise.resolve(win.items()));
}

function desktopWindowRows(opts) {
  return normalizeDesktop(desktopMenu(desktopTemplate(opts), 'Window').submenu);
}

// The section under test is the tail of the Window menu on both. Slicing from
// the Peers header (rather than taking the last N rows) means the assertion also
// catches anything APPENDED after Manage Clodex Sandboxes…, which a
// fixed-length tail comparison would silently tolerate.
function peersSection(tokens, where) {
  const at = tokens.indexOf(PEERS_HEAD);
  assert.notStrictEqual(at, -1,
    `ENTER: ${where} — the Peers header row survived normalization (every order assertion below is vacuous without it)`);
  assert.strictEqual(tokens.filter((t) => t === PEERS_HEAD).length, 1,
    `ENTER: ${where} — exactly one Peers header, so slicing from it is unambiguous`);
  return tokens.slice(at);
}

const PEER_ONE = { id: 'p1', label: 'Peer One', online: true, sessions: [{ name: 'psess' }] };
const BOX_A_REGISTERED = [{ id: 'box-a', label: 'Box A' }];
const BOX_A_STARTED = { id: 'box-a', label: 'Box A', online: true, sessions: [{ name: 'seat' }] };

// ── 1. Section order, both files, against the one literal ───────────────────

test('t905: desktop Window peers/sandboxes section follows the literal order', () => {
  const tokens = desktopWindowRows({ peers: [PEER_ONE, BOX_A_STARTED], boxes: BOX_A_REGISTERED });
  const section = peersSection(tokens, 'desktop');
  assert.ok(section.includes(SANDBOXES_HEAD),
    'ENTER: desktop — the Sandboxes header row survived normalization');
  assert.deepStrictEqual(section, ONE_PEER_ONE_BOX);
});

test('t905: web Window peers/sandboxes section follows the same literal order', async () => {
  const tokens = await webWindowRows({ peers: [PEER_ONE, BOX_A_STARTED], boxes: BOX_A_REGISTERED });
  const section = peersSection(tokens, 'web');
  assert.ok(section.includes(SANDBOXES_HEAD),
    'ENTER: web — the Sandboxes header row survived normalization');
  assert.deepStrictEqual(section, ONE_PEER_ONE_BOX);
});

// ── 2. Manage rows are unconditional on both ────────────────────────────────
//
// The fresh-install state: no peers configured and an EMPTY box registry. This
// is the property t904 relied on — a fresh install whose seed box never started
// still has a menu route to the panel that owns box creation — and the one a
// later "simplify the empty case" edit will try to delete.

test('t905: desktop keeps both manage rows with no peers and an empty box registry', () => {
  const section = peersSection(desktopWindowRows({ peers: [], boxes: [] }), 'desktop fresh install');
  assert.deepStrictEqual(section, FRESH_INSTALL);
  assert.ok(section.includes(MANAGE_PEERS), 'route to the peers panel survives an empty peer list');
  assert.ok(section.includes(MANAGE_SANDBOXES), 'route to the sandbox panel survives an empty registry');
});

test('t905: web keeps both manage rows with no peers and an empty box registry', async () => {
  const section = peersSection(await webWindowRows({ peers: [], boxes: [] }), 'web fresh install');
  assert.deepStrictEqual(section, FRESH_INSTALL);
  assert.ok(section.includes(MANAGE_PEERS), 'route to the peers panel survives an empty peer list');
  assert.ok(section.includes(MANAGE_SANDBOXES), 'route to the sandbox panel survives an empty registry');
});

// ── 3. The Sandboxes HEADER is gated; the manage row beneath it is not ──────
//
// Two rows in the same section with opposite rules is precisely the pair a
// mirror-by-hand gets wrong, so both halves of the pair are asserted in both
// gating states on both trees. A registered box that was never started has no
// peer row (boxList is registry ids ∩ peer ids), which is the ungated state.

const GATING = [
  {
    name: 'a registered box with a peer row shows the header',
    peers: [PEER_ONE, BOX_A_STARTED],
    boxes: BOX_A_REGISTERED,
    header: true,
  },
  {
    name: 'a registered box that never started has no peer row, so no header',
    peers: [PEER_ONE],
    boxes: BOX_A_REGISTERED,
    header: false,
  },
  {
    name: 'an empty registry has no header',
    peers: [PEER_ONE],
    boxes: [],
    header: false,
  },
];

for (const c of GATING) {
  test(`t905: desktop Sandboxes header is gated on boxList, manage row is not — ${c.name}`, () => {
    const section = peersSection(desktopWindowRows(c), 'desktop gating');
    assert.strictEqual(section.includes(SANDBOXES_HEAD), c.header, 'header follows boxList');
    assert.ok(section.includes(MANAGE_SANDBOXES), 'manage row is always-on, whatever the header does');
  });

  test(`t905: web Sandboxes header is gated on boxList, manage row is not — ${c.name}`, async () => {
    const section = peersSection(await webWindowRows(c), 'web gating');
    assert.strictEqual(section.includes(SANDBOXES_HEAD), c.header, 'header follows boxList');
    assert.ok(section.includes(MANAGE_SANDBOXES), 'manage row is always-on, whatever the header does');
  });
}

// ── 4. The Plugins route rule — asymmetric, and pinned as such ──────────────
//
// The two trees have DIFFERENT rules here and this file pins what is TRUE of
// each rather than inventing a symmetry neither has (spec item 4; behaviour is
// unchanged by this ticket).
//
// Web: exactly one route. File > Plugins… is present iff the top-level Plugins
// menu is absent — the zero-plugins state a fresh install is in, where the
// dialog's "Open Plugins Folder" button is the only way to install a first one.
//
// Desktop: the File menu has NO Plugins row in ANY state, so at zero plugins
// there is no route to the dialog at all. That is the fresh-install hole
// docs/notes/renderer-web-menubar.md records — masked in practice because a
// packaged build ships plugins/workbench, so the top-level menu is present.
// Pinned here so that whoever closes the hole has to come through this test.

const HOST_ONE = { status: () => ({ ok: true, plugins: [{ id: 'demo', name: 'Demo', enabled: true }], problems: [] }) };
const HOST_NONE = { status: () => ({ ok: true, plugins: [], problems: [] }) };

const labelsOf = (menu) => (menu.submenu || []).map((r) => r && r.label).filter(Boolean);

// `pluginsTopMenu` is not exported, but it is exactly buildPluginsMenu composed
// with ctx.pluginStatus — so reading buildPluginsMenu here consults the SAME
// null rule the bar's refreshPluginsTop obeys, not a restatement of it.
test('t905: web File > Plugins… is present exactly when the top-level Plugins menu is absent', async () => {
  const route = async (status) => {
    const { ctx } = recordingCtx();
    const withStatus = { ...ctx, pluginStatus: async () => status };
    const file = await Promise.resolve(buildMenus(withStatus).find((m) => m.label === 'File').items());
    return {
      fileRow: normalizeWeb(file).includes('Plugins…'),
      topMenu: !!buildPluginsMenu(status, withStatus),
    };
  };
  const empty = await route({ ok: true, plugins: [], problems: [] });
  assert.deepStrictEqual(empty, { fileRow: true, topMenu: false },
    'zero plugins: no top-level menu, so the File fallback is the route');
  const one = await route({ ok: true, plugins: [{ id: 'demo', name: 'Demo', enabled: true }], problems: [] });
  assert.deepStrictEqual(one, { fileRow: false, topMenu: true },
    'a top-level menu is showing, so the File row would be a second route to the same dialog');
});

test('desktop and web label Manage Plugins with the same count of waiting updates', async () => {
  const rows = [
    { waiting: [{}], label: 'Manage Plugins… (1 update)' },
    { waiting: [{}, {}], label: 'Manage Plugins… (2 updates)' },
  ];
  for (const row of rows) {
    const desktop = desktopMenu(desktopTemplate({ pluginHost: HOST_ONE, pluginUpdates: row.waiting }), 'Plugins');
    const status = HOST_ONE.status();
    const web = buildPluginsMenu(status,
      { emit() {}, pluginStatus: async () => status, pluginUpdates: async () => row.waiting.length });
    const manage = (labels) => labels.filter((l) => l && l.startsWith('Manage Plugins'));
    assert.deepStrictEqual(manage(labelsOf(desktop)), [row.label]);
    assert.deepStrictEqual(manage((await web.items()).map((r) => r.label)), [row.label]);
  }
});

test('t905: desktop offers no File > Plugins… route in either state (the fresh-install hole)', () => {
  const withOne = desktopTemplate({ pluginHost: HOST_ONE });
  assert.ok(labelsOf(desktopMenu(withOne, 'File')).length > 0,
    'ENTER: the desktop File menu was found and has rows (an absence is true of an empty menu)');
  assert.ok(withOne.some((m) => m && m.label === 'Plugins'),
    'ENTER: one plugin puts the top-level Plugins menu in the template');
  assert.deepStrictEqual(labelsOf(desktopMenu(withOne, 'File')).filter((l) => /Plugins/.test(l)), []);

  const withNone = desktopTemplate({ pluginHost: HOST_NONE });
  assert.ok(labelsOf(desktopMenu(withNone, 'File')).length > 0,
    'ENTER: the desktop File menu was found and has rows in the zero-plugin state too');
  assert.strictEqual(withNone.some((m) => m && m.label === 'Plugins'), false,
    'zero plugins: the top-level menu is absent by its null rule');
  assert.deepStrictEqual(labelsOf(desktopMenu(withNone, 'File')).filter((l) => /Plugins/.test(l)), [],
    'and File still offers nothing, so the desktop has NO route at zero plugins — unlike the web');
});

const CORPUS_INDEX = {
  sections: [
    { title: 'Guides', pages: [{ name: 'how-to', title: 'How to', headings: [] }, { name: 'teams', title: 'Teams', headings: [] }] },
    { title: 'Reference', pages: [{ name: 'peering', title: 'Peering', headings: [] }] },
  ],
};

const HELP_TREE = [['Guides', ['How to', 'Teams']], ['Reference', ['Peering']]];

test('t989: desktop and web Help menus carry the same section → page tree', async () => {
  const desktop = (desktopMenu(desktopTemplate({ helpCorpus: { index: () => CORPUS_INDEX } }), 'Help').submenu || [])
    .filter((r) => Array.isArray(r.submenu))
    .map((r) => [r.label, r.submenu.map((p) => p.label)]);
  assert.ok(desktop.length > 0, 'ENTER: desktop — the Help menu has section submenus (an equality is vacuous without them)');
  assert.deepStrictEqual(desktop, HELP_TREE);

  const { ctx } = recordingCtx();
  const help = buildMenus({ ...ctx, api: { ...ctx.api, helpIndex: async () => ({ ok: true, ...CORPUS_INDEX }) } })
    .find((m) => m.label === 'Help');
  assert.ok(help, 'ENTER: web — the Help menu exists');
  const rows = await Promise.resolve(help.items());
  const web = [];
  for (const r of rows.filter((x) => x.submenu)) {
    web.push([r.label, (await Promise.resolve(r.submenu())).map((p) => p.label)]);
  }
  assert.ok(web.length > 0, 'ENTER: web — the Help menu has section submenus');
  assert.deepStrictEqual(web, HELP_TREE);
});

const HELD_RUNNER = { enabled: true, snapshot: { at: 1, slots: { total: 1, inUse: 0 }, running: [], waiting: [], recent: [], box: { state: 'held', why: 'docker ps failed: down' } } };
const WITH_TEST_BOXES = [
  ...FRESH_INSTALL,
  '[Test Boxes]',
  '[idle]',
  '[Box held: docker ps failed: down]',
  'Test Box Activity…',
];

test('desktop and web Window menus end with the same Test Boxes section, and neither shows it with the runner off', async () => {
  const desktop = peersSection(desktopWindowRows({ testBoxes: HELD_RUNNER }), 'desktop');
  const web = peersSection(await webWindowRows({ testBoxes: HELD_RUNNER }), 'web');
  assert.deepStrictEqual([desktop, web], [WITH_TEST_BOXES, WITH_TEST_BOXES]);
  const off = { enabled: false, snapshot: null };
  assert.deepStrictEqual([peersSection(desktopWindowRows({ testBoxes: off }), 'desktop'), peersSection(await webWindowRows({ testBoxes: off }), 'web')],
    [FRESH_INSTALL, FRESH_INSTALL]);
});

test('desktop Window menu job rows read a clock time that does not change as time passes', (t) => {
  const tz = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const startedAt = Date.UTC(2026, 10, 13, 10, 42, 40);
  const running = { id: 'j1', team: 'avh', ticket: 't1579', kind: 'verify', origin: null, isolation: 'container', image: 'bbbbbbbbbbbb', definition: null, phase: 'run', queuedAt: startedAt - 1000, startedAt, runStartedAt: startedAt, lastOutputAt: startedAt + 5000 };
  const testBoxes = { enabled: true, snapshot: { at: startedAt, slots: { total: 1, inUse: 1 }, running: [running], waiting: [], recent: [], box: { state: 'ready', image: 'bbbbbbbbbbbb' } } };
  t.mock.timers.enable({ apis: ['Date'], now: startedAt + 5000 });
  const early = peersSection(desktopWindowRows({ testBoxes }), 'desktop early');
  t.mock.timers.tick(4 * 60000);
  const late = peersSection(desktopWindowRows({ testBoxes }), 'desktop late');
  assert.ok(early.includes('[avh · t1579 · verify · box · since 10:42]'), `ENTER: the running job row reads since 10:42: ${early.join(' | ')}`);
  assert.deepStrictEqual(late, early);
});

test('desktop Window menu rebuilds itself when a silent job crosses the quiet threshold, with one timer and none when idle', (t) => {
  const tz = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const now = Date.UTC(2026, 10, 13, 10, 42, 40);
  const running = { id: 'j1', team: 'avh', ticket: 't1579', kind: 'verify', origin: null, isolation: 'container', image: 'bbbbbbbbbbbb', definition: null, phase: 'run', queuedAt: now - 601000, startedAt: now - 600000, runStartedAt: now - 600000, lastOutputAt: now - 241000 };
  const live = { enabled: true, snapshot: { at: now, slots: { total: 1, inUse: 1 }, running: [running], waiting: [], recent: [], box: { state: 'ready', image: 'bbbbbbbbbbbb' } } };
  const idle = { enabled: true, snapshot: { at: now, slots: { total: 1, inUse: 0 }, running: [], waiting: [], recent: [], box: { state: 'ready', image: 'bbbbbbbbbbbb' } } };
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const builds = [];
  const rows = (tpl) => peersSection(normalizeDesktop(desktopMenu(tpl, 'Window').submenu), 'desktop');
  const holder = { ...live };
  let menus = null;
  desktopTemplate({ testBoxes: holder, onMenu: (tpl) => builds.push(rows(tpl)), onMenus: (m) => { menus = m; } });
  assert.ok(menus && builds.length === 1, 'ENTER: the menu was built once');
  assert.ok(builds[0].includes('[avh · t1579 · verify · box · since 10:32]'), `ENTER: four minutes of silence reads as a plain row: ${builds[0].join(' | ')}`);
  menus.buildAppMenu();
  t.mock.timers.tick(60000);
  assert.strictEqual(builds.length, 3, 'one more minute with no runner event rebuilds the menu once, though it was built twice');
  assert.ok(builds[2].includes('[avh · t1579 · verify · box · since 10:32 · quiet since 10:38]'), `the rebuilt row reads quiet: ${builds[2].join(' | ')}`);
  t.mock.timers.tick(3600000);
  assert.strictEqual(builds.length, 3, 'a job already quiet arms no further rebuild');
  holder.snapshot = { ...live.snapshot, running: [{ ...running, lastOutputAt: Date.now() }] };
  menus.buildAppMenu();
  holder.snapshot = idle.snapshot;
  menus.buildAppMenu();
  t.mock.timers.tick(3600000);
  assert.strictEqual(builds.length, 5, 'with no live job the pending timer is cleared and none fires');
});

test('desktop quiet timer refreshes the cached runner snapshot before it rebuilds, so a job still writing is not called quiet', (t) => {
  const tz = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const now = Date.UTC(2026, 10, 13, 10, 42, 40);
  const running = { id: 'j1', team: 'avh', ticket: 't1579', kind: 'verify', origin: null, isolation: 'container', image: 'bbbbbbbbbbbb', definition: null, phase: 'run', queuedAt: now - 601000, startedAt: now - 600000, runStartedAt: now - 600000, lastOutputAt: now - 241000 };
  const snapOf = (job, at = now) => ({ at, slots: { total: 1, inUse: 1 }, running: [job], waiting: [], recent: [], box: { state: 'ready', image: 'bbbbbbbbbbbb' } });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const rows = (tpl) => peersSection(normalizeDesktop(desktopMenu(tpl, 'Window').submenu), 'desktop');
  const runCase = (fresh) => {
    t.mock.timers.setTime(now);
    const holder = { enabled: true, snapshot: snapOf(running) };
    const builds = [];
    let refreshes = 0;
    let menus = null;
    desktopTemplate({
      testBoxes: holder,
      refreshSuiteActivity: () => { refreshes += 1; holder.snapshot = snapOf(fresh(), Date.now()); menus.buildAppMenu(); },
      onMenu: (tpl) => builds.push(rows(tpl)),
      onMenus: (m) => { menus = m; },
    });
    assert.ok(builds.length === 1 && builds[0].includes('[avh · t1579 · verify · box · since 10:32]'), `ENTER: the cached row is plain: ${builds[0].join(' | ')}`);
    t.mock.timers.tick(60000);
    const out = { refreshes, last: builds[builds.length - 1], builds: builds.length };
    holder.snapshot = { ...holder.snapshot, running: [] };
    menus.buildAppMenu();
    return out;
  };
  const writing = runCase(() => ({ ...running, lastOutputAt: Date.now() - 1000 }));
  assert.deepStrictEqual([writing.refreshes, writing.builds], [1, 2]);
  assert.ok(writing.last.includes('[avh · t1579 · verify · box · since 10:32]'), `a job that kept writing reads plain: ${writing.last.join(' | ')}`);
  assert.ok(!writing.last.some((r) => r.includes('quiet')), 'no quiet text for a job still writing');
  const stuck = runCase(() => running);
  assert.deepStrictEqual([stuck.refreshes, stuck.builds], [1, 2]);
  assert.ok(stuck.last.includes('[avh · t1579 · verify · box · since 10:32 · quiet since 10:38]'), `a job that stayed silent reads quiet: ${stuck.last.join(' | ')}`);
});

test('desktop: an unrelated rebuild after the clock jumps past the crossing refreshes the stale snapshot at once, and does not loop', (t) => {
  const tz = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  const now = Date.UTC(2026, 10, 13, 10, 42, 40);
  const running = { id: 'j1', team: 'avh', ticket: 't1579', kind: 'verify', origin: null, isolation: 'container', image: 'bbbbbbbbbbbb', definition: null, phase: 'run', queuedAt: now - 601000, startedAt: now - 600000, runStartedAt: now - 600000, lastOutputAt: now - 241000 };
  const snapOf = (job, at) => ({ at, slots: { total: 1, inUse: 1 }, running: [job], waiting: [], recent: [], box: { state: 'ready', image: 'bbbbbbbbbbbb' } });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const holder = { enabled: true, snapshot: snapOf(running, now) };
  const builds = [];
  let refreshes = 0;
  let menus = null;
  desktopTemplate({
    testBoxes: holder,
    refreshSuiteActivity: () => { refreshes += 1; holder.snapshot = snapOf({ ...running, lastOutputAt: Date.now() - 1000 }, Date.now()); menus.buildAppMenu(); },
    onMenu: (tpl) => builds.push(peersSection(normalizeDesktop(desktopMenu(tpl, 'Window').submenu), 'desktop')),
    onMenus: (m) => { menus = m; },
  });
  assert.ok(builds.length === 1 && builds[0].includes('[avh · t1579 · verify · box · since 10:32]'), `ENTER: the cached row is plain: ${builds[0].join(' | ')}`);
  t.mock.timers.setTime(now + 120000);
  menus.buildAppMenu();
  t.mock.timers.tick(0);
  assert.strictEqual(refreshes, 1, 'the unrelated rebuild sees a crossing past the snapshot time and refreshes at once');
  assert.strictEqual(builds.length, 3);
  assert.ok(builds[2].includes('[avh · t1579 · verify · box · since 10:32]'), `the refreshed row, with fresh output, reads plain: ${builds[2].join(' | ')}`);
  t.mock.timers.tick(0);
  t.mock.timers.tick(0);
  assert.deepStrictEqual([refreshes, builds.length], [1, 3], 'no rebuild loop follows');
});
