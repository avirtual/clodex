'use strict';
// menubar.test.js — the browser frontend's top menu bar (web-frontend Phase 5).
// Two guards:
//   1. structural — buildMenus() takes an injected side-effect context, so the
//      whole tree walks with no DOM. Every action a click can fire is exercised;
//      each request-*/set-theme channel it emits must be a real `on`-channel in
//      api-contract (a typo would otherwise leave a dead entry that fails only
//      when a human clicks). Restart rides the browser-only app:restart invoke;
//      navigation rides ?workspace=.
//   2. DOM mount — mount() builds the bar, tags #main, and names its nodes. This
//      catches the className/id-typo class of bug the channel-only test can't see.

const test = require('node:test');
const assert = require('node:assert');
const { API_CONTRACT } = require('../api-contract');
const { buildMenus, buildPluginsMenu, mount, submenuLeft, THEMES } = require('../renderer/web/menubar');
// Shared with test/menubar-parity.test.js, which drives the same web-side
// harness — see test/lib/menubar-ctx.js.
const { recordingCtx } = require('./lib/menubar-ctx');
const { openNodeFile } = require('../renderer/lib/web-seat-actions');

const ON_CHANNELS = new Set(API_CONTRACT.filter((r) => r.kind === 'on').map((r) => r.channel));

// Walk a rows array: fire every action's run(), and descend one level into
// submenus (fire their runs too).
async function walkRows(rows) {
  for (const row of rows) {
    if (row.run) row.run();
    if (row.submenu) { const sub = await Promise.resolve(row.submenu()); await walkRows(sub); }
  }
}

test('menu tree mirrors the Electron app menu: File / Library / Edit / View / Teams / Window / Help', () => {
  const { ctx } = recordingCtx();
  const menus = buildMenus(ctx);
  assert.deepEqual(menus.map((m) => m.label), ['File', 'Library', 'Edit', 'View', 'Teams', 'Window', 'Help']);
});

test('every menu action targets a real channel (request-*/set-theme are on-channels)', async () => {
  const { ctx, rec } = recordingCtx();
  for (const menu of buildMenus(ctx)) await walkRows(await Promise.resolve(menu.items()));

  assert.ok(rec.emits.length >= 12, 'the bar offers a meaningful set of actions');
  for (const [channel, ...args] of rec.emits) {
    assert.ok(ON_CHANNELS.has(channel), `menu channel "${channel}" is a subscribed on-channel`);
    assert.ok(channel.startsWith('request-') || channel === 'set-theme', `"${channel}" is a request-*/set-theme event`);
    void args;
  }

  // Pin the core mappings so a rename can't silently drift them.
  const chans = rec.emits.map((e) => e[0]);
  for (const c of ['request-open-new-dialog', 'request-open-prompts-drawer', 'request-open-agents-drawer',
    'request-open-skills-drawer', 'request-open-ipc-log', 'request-rename-workspace',
    'request-open-preferences', 'request-open-peers-dialog', 'request-open-peer-session']) {
    assert.ok(chans.includes(c), `File/Library/Window emits ${c}`);
  }
});

test('File ▸ Discover Sessions…, View ▸ Screen and Window ▸ Delete Workspace… are in the web bar', async () => {
  const { ctx, rec } = recordingCtx();
  const deleted = [];
  ctx.api.deleteWorkspace = async (id) => { deleted.push(id); return { ok: false, canceled: true }; };
  const rowsOf = async (label) => Promise.resolve(buildMenus(ctx).find((m) => m.label === label).items());
  (await rowsOf('File')).find((r) => r.label === 'Discover Sessions…').run();
  (await rowsOf('View')).find((r) => r.label === 'Screen').run();
  assert.deepEqual(rec.emits, [['request-open-discovery'], ['request-toggle-raw-terminal']]);
  const win = await rowsOf('Window');
  for (const [label, labels] of [
    ['● Alpha', ['Rename…', 'Delete Workspace…']],
    ['Beta', ['Open', 'Rename…', 'Delete Workspace…']],
  ]) {
    const sub = win.find((r) => r.label === label).submenu();
    assert.deepEqual(sub.filter((r) => !r.sep).map((r) => r.label), labels, label);
    assert.equal(sub[sub.length - 2].sep, true, `${label}: a separator sits above Delete`);
    sub[sub.length - 1].run();
  }
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(deleted, ['w1', 'w2'], 'each row deletes its own workspace');
});

test('Edit carries the commands script can perform, Paste is absent, and View ▸ Reload reloads', async () => {
  const { ctx, rec } = recordingCtx();
  const rowsOf = async (label) => Promise.resolve(buildMenus(ctx).find((m) => m.label === label).items());
  const edit = await rowsOf('Edit');
  assert.deepEqual(edit.map((r) => (r.sep ? '—' : r.label)), ['Undo', 'Redo', '—', 'Cut', 'Copy', 'Select All', '—', 'Find in Terminal']);
  for (const row of edit) if (row.run) row.run();
  assert.deepEqual(rec.edits, ['undo', 'redo', 'cut', 'copy', 'selectAll']);
  assert.equal(rec.finds, 1);
  assert.match(edit.find((r) => r.label === 'Find in Terminal').accel, /^(⌥|Alt\+)⇧F$/);
  (await rowsOf('View')).find((r) => r.label === 'Reload').run();
  assert.equal(rec.reloads, 1);
});

test('File ▸ Check for Updates… asks the node; Update to v… appears only for an update that names a version', async () => {
  const { ctx, rec } = recordingCtx();
  const fileRows = async (info) => {
    ctx.api.getUpdateInfo = async () => info;
    return Promise.resolve(buildMenus(ctx).find((m) => m.label === 'File').items());
  };
  const updateLabels = (rows) => rows.map((r) => r.label || '').filter((l) => /^Update to|Updates…$/.test(l));
  for (const info of [null, {}, { url: 'https://x.test' }]) {
    assert.deepEqual(updateLabels(await fileRows(info)), ['Check for Updates…'], JSON.stringify(info));
  }
  const rows = await fileRows({ version: '9.9.9', url: 'https://x.test' });
  assert.deepEqual(updateLabels(rows), ['Update to v9.9.9', 'Check for Updates…']);
  rows.find((r) => r.label === 'Update to v9.9.9').run();
  rows.find((r) => r.label === 'Check for Updates…').run();
  assert.deepEqual([rec.updateOpens, rec.updateChecks], [1, 1]);
});

test('Delete Workspace… shows a refusal and stays silent on a cancel', async () => {
  const { ctx } = recordingCtx();
  const alerts = [];
  const prev = global.window;
  global.window = { alert: (m) => alerts.push(m) };
  try {
    const win = await Promise.resolve(buildMenus(ctx).find((m) => m.label === 'Window').items());
    const del = win.find((r) => r.label === 'Beta').submenu().find((r) => r.label === 'Delete Workspace…');
    for (const res of [{ ok: false, canceled: true }, { ok: true, kept: [] }, { ok: false, error: 'no such workspace' }]) {
      ctx.api.deleteWorkspace = async () => res;
      del.run();
      await new Promise((r) => setImmediate(r));
    }
    assert.deepEqual(alerts, ['no such workspace']);
  } finally { if (prev === undefined) delete global.window; else global.window = prev; }
});

test('t680: the Library menu carries one submenu per kind, library first, then each plugin under its name', async () => {
  const { ctx, rec } = recordingCtx();
  const lib = buildMenus(ctx).find((m) => m.label === 'Library');
  const top = await Promise.resolve(lib.items());
  assert.deepStrictEqual(top.map((r) => r.label || (r.sep ? '—' : '?')),
    ['Prompts', 'Templates', 'Agents', 'Skills', 'Exec Commands', 'MCP Servers', '—', 'Requests…']);

  const shape = (rows) => rows.map((r) => (r.sep ? '—' : r.head ? `[${r.head}]` : r.submenu ? `${r.label} ▸` : r.label));
  const sub = async (label) => shape(await Promise.resolve(top.find((r) => r.label === label).submenu()));
  assert.deepStrictEqual(await sub('Prompts'), [
    'System ▸', 'Append ▸', 'Teams ▸', '—', 'New Prompt…', 'Manage Prompts…',
  ], 'the web mirror carries the same three always-folded submenus');
  assert.deepStrictEqual(await sub('Templates'),
    ['tpl-one', '—', '[Team shop]', 'hand', '—', '[Reviewer]', 'audit',
      '—', 'New Template…', 'Manage Templates…'],
    'a plugin template shows its stem, not the plugin-id:stem row the flat list carries');
  assert.deepStrictEqual(await sub('Agents'),
    ['agent-one  —  first', '—', '[Reviewer]', 'critic', '—', 'New Agent…', 'Manage Agent Types…']);
  assert.deepStrictEqual(await sub('Skills'),
    ['skill-one  —  a skill', '—', '[Reviewer]', 'scan', '—', 'New Skill…', 'Manage Skills…']);
  assert.deepStrictEqual(await sub('Exec Commands'),
    ['cmd-one', '—', 'New Exec Command…', 'Manage Exec Commands…']);

  const prompts = await Promise.resolve(top.find((r) => r.label === 'Prompts').submenu());
  const promptKind = async (label) => Promise.resolve(prompts.find((r) => r.label === label).submenu());
  (await promptKind('Append')).find((r) => r.label === 'rules').run();
  (await promptKind('System')).find((r) => r.label === 'lib-sys').run();
  const agents = await Promise.resolve(top.find((r) => r.label === 'Agents').submenu());
  agents.find((r) => r.label === 'critic').run();
  assert.deepStrictEqual(rec.emits, [
    ['request-open-prompts-drawer', { plugin: 'rev', kind: 'append', name: 'rules' }],
    ['request-open-prompts-drawer', { kind: 'system', name: 'lib-sys' }],
    ['request-open-agents-drawer', { plugin: 'rev', name: 'critic' }],
  ], 'a plugin entry carries {plugin, name}; a library prompt carries {kind, name}');

  const file = await Promise.resolve(buildMenus(ctx).find((m) => m.label === 'File').items());
  assert.deepStrictEqual(file.map((r) => r.label).filter((l) => /Prompts…|Templates…|Exec Commands…|Requests…/.test(l || '')), [],
    'the four items left File for the Library menu');
  const view = await Promise.resolve(buildMenus(ctx).find((m) => m.label === 'View').items());
  assert.ok(view.some((r) => r.label === 'Show IPC Traffic…'), 'IPC traffic moved to View with the Agents menu gone');
});

test('t794: a team row clicks with {team, …} and past sixteen rows every group folds', async () => {
  const { ctx, rec } = recordingCtx();
  const top = await Promise.resolve(buildMenus(ctx).find((m) => m.label === 'Library').items());
  const open = async (label) => Promise.resolve(top.find((r) => r.label === label).submenu());

  const templates = await open('Templates');
  templates.find((r) => r.label === 'hand').run();
  const prompts = await open('Prompts');
  const teams = await Promise.resolve(prompts.find((r) => r.label === 'Teams').submenu());
  assert.deepStrictEqual(teams.map((r) => (r.head ? `[${r.head}]` : r.label)),
    ['[Team shop]', 'lib-sys  —  system', 'team-only  —  append']);
  teams.find((r) => r.label === 'lib-sys  —  system').run();
  teams.find((r) => r.label === 'team-only  —  append').run();
  assert.deepStrictEqual(rec.emits, [
    ['request-open-templates-drawer', { team: 'shop', name: 'hand' }],
    ['request-open-prompts-drawer', { team: 'shop', kind: 'system', name: 'lib-sys' }],
    ['request-open-prompts-drawer', { team: 'shop', kind: 'append', name: 'team-only' }],
  ], 'a team row names its team, so the drawer opens the team copy and not the library one');

  const many = { ...ctx, api: { ...ctx.api, listAgents: async () => Array.from({ length: 17 }, (_, i) => ({ name: `a${i + 1}` })) } };
  const agentsTop = await Promise.resolve(buildMenus(many).find((m) => m.label === 'Library').items());
  const agents = await Promise.resolve(agentsTop.find((r) => r.label === 'Agents').submenu());
  assert.deepStrictEqual(agents.map((r) => (r.sep ? '—' : r.label)),
    ['Library', 'Reviewer', '—', 'New Agent…', 'Manage Agent Types…']);
  assert.strictEqual((await Promise.resolve(agents[0].submenu())).length, 17);
  assert.deepStrictEqual((await Promise.resolve(agents[1].submenu())).map((r) => r.label), ['critic']);
});

const webShape = (rows) => rows.map((r) => (r.sep ? '—' : r.head ? `[${r.head}]`
  : r.disabled ? `[${r.label}]` : r.submenu ? `${r.label} ▸` : r.label));

const promptsWith = async (prompts) => {
  const { ctx } = recordingCtx();
  const withPrompts = { ...ctx, api: { ...ctx.api, listPrompts: async () => prompts } };
  const top = await Promise.resolve(buildMenus(withPrompts).find((m) => m.label === 'Library').items());
  return Promise.resolve(top.find((r) => r.label === 'Prompts').submenu());
};

test('t799: an empty kind names the library, so the plugin rows under it are not a contradiction', async () => {
  const prompts = await promptsWith([]);
  const sub = async (label) => webShape(await Promise.resolve(prompts.find((r) => r.label === label).submenu()));
  assert.deepStrictEqual(await sub('System'), ['[(no library system prompts)]', '—', '[Reviewer]', 'strict']);
  assert.deepStrictEqual(await sub('Append'), ['[(no library append prompts)]', '—', '[Reviewer]', 'rules']);
});

const WEB_LONG_STEM = 'team-prompt-with-a-very-long-stem-that-runs-past-the-truncation-point';

test('t799: a long team prompt name is truncated but the kind suffix survives', async () => {
  const prompts = await promptsWith([{ name: WEB_LONG_STEM, kind: 'append', body: 'U', team: 'shop' }]);
  const teams = await Promise.resolve(prompts.find((r) => r.label === 'Teams').submenu());
  assert.deepStrictEqual(webShape(teams), [
    '[Team shop]',
    'team-prompt-with-a-very-long-stem-that-runs-past-the-trun…  —  append',
  ]);
});

test('t799: past sixteen team rows every team is its own submenu and no header row doubles it', async () => {
  const prompts = await promptsWith([
    ...Array.from({ length: 9 }, (_, i) => ({ name: `shop-${i + 1}`, kind: 'system', body: 'S', team: 'shop' })),
    ...Array.from({ length: 8 }, (_, i) => ({ name: `yard-${i + 1}`, kind: 'append', body: 'A', team: 'yard' })),
  ]);
  const teams = await Promise.resolve(prompts.find((r) => r.label === 'Teams').submenu());
  assert.deepStrictEqual(webShape(teams), ['Team shop ▸', 'Team yard ▸'],
    'the folded arm re-heads nothing: a disabled Team row above a live Team ▸ row would be the same name twice');
  const rowsOf = async (r) => Promise.resolve(r.submenu());
  assert.deepStrictEqual((await rowsOf(teams[0])).length, 9);
  assert.deepStrictEqual((await rowsOf(teams[1])).length, 8);
  assert.strictEqual((await rowsOf(teams[0]))[0].label, 'shop-1  —  system');
});

test('New Session… carries the Alt+T accelerator hint, and the seven rows with a working chord are the labelled ones', async () => {
  const { ctx } = recordingCtx();
  const file = buildMenus(ctx).find((m) => m.label === 'File');
  const rows = await Promise.resolve(file.items());
  const newSession = rows.find((r) => r.label === 'New Session…');
  // Platform-cosmetic glyph: ⌥ on a Mac, "Alt+" elsewhere. Node 21+ has a global
  // navigator, so the test sees the HOST's form — assert either, pinned to T.
  assert.match(newSession.accel, /^(⌥|Alt\+)T$/, 'New Session… advertises the Alt chord');
  const labelled = [];
  const collect = async (items) => {
    for (const r of items) {
      if (r.accel) labelled.push([r.label, r.accel.replace('⌥', 'Alt+')]);
      if (r.submenu) await collect(await Promise.resolve(r.submenu()));
    }
  };
  for (const menu of buildMenus(ctx).filter((m) => ['File', 'Library', 'View'].includes(m.label))) {
    await collect(await Promise.resolve(menu.items()));
  }
  assert.deepEqual(labelled, [
    ['New Workspace', 'Alt+⇧N'],
    ['New Session…', 'Alt+T'],
    ['Preferences…', 'Alt+,'],
    ['New Agent…', 'Alt+⇧A'],
    ['New Skill…', 'Alt+⇧S'],
    ['Show IPC Traffic…', 'Alt+⇧B'],
    ['Screen', 'Alt+⇧T'],
  ], 'only the honest accelerators are shown');
});

test('Theme submenu emits set-theme for each of the four themes', async () => {
  const { ctx, rec } = recordingCtx();
  const told = [];
  ctx.api.setTheme = async (k) => { told.push(k); };
  const view = buildMenus(ctx).find((m) => m.label === 'View');
  const themeRow = (await Promise.resolve(view.items())).find((r) => r.label === 'Theme');
  await walkRows([themeRow]);
  const themed = rec.emits.filter((e) => e[0] === 'set-theme').map((e) => e[1]);
  assert.deepEqual(themed, THEMES.map((t) => t.key), 'one set-theme per theme, in order');
  assert.deepEqual(told, ['midnight', 'claude', 'paper', 'light'], 'and the node is told the same');
});

test('Window rows show session counts and what is open elsewhere', async () => {
  const { ctx } = recordingCtx();
  const rows = async (cur) => {
    ctx.api.listWorkspaces = async () => [
      { id: 'w1', name: 'Alpha', running: 2, saved: 1, attached: true },
      { id: 'w2', name: 'Beta', running: 1, saved: 0, attached: true },
      { id: 'w3', name: 'Gamma', running: 0, saved: 0, attached: false },
    ];
    ctx.api.currentWorkspace = async () => cur;
    const win = await buildMenus(ctx).find((m) => m.label === 'Window').items();
    return win.map((r) => r.label).filter((l) => /Alpha|Beta|Gamma/.test(l || ''));
  };
  assert.deepEqual(await rows('w1'), ['● Alpha — 3 sessions (2 running)', 'Beta — 1 session · open elsewhere', 'Gamma']);
  assert.deepEqual(await rows('w2'), ['Alpha — 3 sessions (2 running) · open elsewhere', '● Beta — 1 session', 'Gamma']);
});

test('Restart rides the browser-only app:restart invoke; navigation rides ?workspace=', async () => {
  const { ctx, rec } = recordingCtx();
  for (const menu of buildMenus(ctx)) await walkRows(await Promise.resolve(menu.items()));
  assert.deepEqual(rec.invokes, [['app:restart', []]], 'Restart Clodex invokes app:restart with no args');
  assert.ok(rec.newWorkspaces >= 1, 'New Workspace mints a fresh workspace');
  assert.deepEqual(rec.tabs, [['w2'], ['w2', '#rename-workspace']],
    'Open and Rename… of the other workspace open a tab; the current one opens none');
});

test('Restart: a refusal from app:restart reaches the operator through window.alert', async () => {
  const alerts = [];
  const prevWindow = global.window;
  global.window = { confirm: () => assert.fail('the node asks, not the page'), alert: (m) => alerts.push(m) };
  try {
    const { ctx } = recordingCtx();
    const results = [{ ok: false, error: 'why' }, { ok: true }];
    let i = 0;
    ctx.invoke = () => Promise.resolve(results[i++]);
    const restartRow = (await Promise.resolve(buildMenus(ctx).find((m) => m.label === 'File').items()))
      .find((r) => r.label && /Restart/.test(r.label));
    assert.ok(restartRow, 'ENTER: the File menu carries a Restart row');

    await restartRow.run();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(alerts, ['why'], 'the refusal reason is shown verbatim');

    await restartRow.run();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(alerts, ['why'], 'a successful restart alerts nothing');
  } finally {
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
  }
});

const HELP_SECTIONS = [
  { title: 'Guides', pages: [{ name: 'how-to', title: 'How to' }, { name: 'teams', title: 'Teams' }] },
  { title: 'Reference', pages: [{ name: 'peering', title: 'Peering' }, { name: 'wire', title: 'Wire' }] },
];

async function helpRows(helpIndex) {
  const { ctx, rec } = recordingCtx();
  const withHelp = { ...ctx, api: { ...ctx.api, ...(helpIndex ? { helpIndex } : {}) } };
  const help = buildMenus(withHelp).find((m) => m.label === 'Help');
  assert.ok(help, 'ENTER: the Help menu exists, or every assertion below is vacuous');
  return { rows: await Promise.resolve(help.items()), rec };
}

test('t989: Help ▸ Clodex Help carries the Alt+Shift+/ hint and opens the default page', async () => {
  const { rows, rec } = await helpRows(async () => ({ ok: true, sections: HELP_SECTIONS }));
  const first = rows[0];
  assert.strictEqual(first.label, 'Clodex Help', 'the chord row leads the menu');
  assert.match(first.accel, /^(⌥|Alt\+)⇧\/$/, 'the web chord is Alt+Shift+/, glyphed per platform');
  first.run();
  assert.deepStrictEqual(rec.emits, [['request-open-help']],
    'no page name: the renderer\'s openHelp() defaults to how-to');
});

test('t989: Help carries one submenu per corpus section, one row per page, in index order', async () => {
  const { rows, rec } = await helpRows(async () => ({ ok: true, sections: HELP_SECTIONS }));
  const sections = rows.filter((r) => r.submenu);
  assert.deepStrictEqual(sections.map((s) => s.label), ['Guides', 'Reference']);
  const guides = await Promise.resolve(sections[0].submenu());
  assert.deepStrictEqual(guides.map((r) => r.label), ['How to', 'Teams']);
  const reference = await Promise.resolve(sections[1].submenu());
  assert.deepStrictEqual(reference.map((r) => r.label), ['Peering', 'Wire']);
  guides[1].run();
  reference[0].run();
  assert.deepStrictEqual(rec.emits, [['request-open-help', 'teams'], ['request-open-help', 'peering']],
    'a page row names its page, so the panel opens on it');
});

test('t989: a failed help index degrades to the chord row plus the two links, with no stray separator', async () => {
  for (const [name, stub] of [
    ['rejecting', async () => { throw new Error('no corpus'); }],
    ['ok:false', async () => ({ ok: false })],
    ['absent', null],
  ]) {
    const { rows } = await helpRows(stub);
    assert.deepStrictEqual(rows.filter((r) => r.submenu), [], `${name}: no section rows`);
    assert.deepStrictEqual(
      rows.map((r) => (r.sep ? '—' : r.label)),
      ['Clodex Help', '—', 'Clodex on GitHub', 'Plugin library (clodex-plugins)'],
      `${name}: one separator only, between the chord row and the links`,
    );
  }
});

test('t989: the Help links open the two literal repo URLs in a new tab', async () => {
  const opened = [];
  const prevWindow = global.window;
  global.window = { open: (...a) => opened.push(a) };
  try {
    const { rows } = await helpRows(async () => ({ ok: true, sections: HELP_SECTIONS }));
    const links = rows.filter((r) => /GitHub|Plugin library/.test(r.label || ''));
    assert.strictEqual(links.length, 2, 'ENTER: both link rows are present');
    for (const r of links) r.run();
    assert.deepStrictEqual(opened, [
      ['https://github.com/avirtual/clodex', '_blank', 'noopener'],
      ['https://github.com/avirtual/clodex-plugins', '_blank', 'noopener'],
    ]);
  } finally {
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
  }
});

// ── DOM mount smoke: a minimal fake DOM, enough for mount() to build the bar.
function fakeClassList() {
  const set = new Set();
  return { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), _set: set };
}
// Parent-tracking, so insertBefore/remove are REAL — the Plugins top element is
// inserted at a position and removed again, and a no-op remove() would let a
// stale menu pass as removed.
function fakeNode(tag, rects) {
  return {
    tag: tag || '', id: '', className: '', textContent: '', style: {}, dataset: {},
    children: [], classList: fakeClassList(), parent: null, listeners: {},
    appendChild(c) { c.parent = this; this.children.push(c); return c; },
    insertBefore(c, ref) {
      const i = this.children.indexOf(ref);
      c.parent = this;
      this.children.splice(i < 0 ? this.children.length : i, 0, c);
      return c;
    },
    remove() { if (this.parent) { const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null; } },
    addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); },
    removeEventListener(type, fn) {
      const a = this.listeners[type] || [];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    fire(type, ev) { for (const fn of (this.listeners[type] || []).slice()) fn(ev || { preventDefault() {} }); },
    contains() { return false; },
    getBoundingClientRect() {
      const r = rects && rects(this);
      return r || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    },
  };
}

test('mount builds #clx-menubar under #main and tags it .has-web-menubar', () => {
  const prev = { window: global.window, document: global.document, location: global.location };
  const main = fakeNode('div'); main.id = 'main';
  const head = fakeNode('head');
  const body = fakeNode('body');
  global.document = {
    head, body,
    getElementById: (id) => (id === 'main' ? main : null),
    createElement: (t) => fakeNode(t),
    addEventListener() {}, removeEventListener() {},
  };
  global.window = { api: {} };
  global.location = { search: '?workspace=w1' };
  try {
    mount({ emit() {}, invoke() { return Promise.resolve(); } });

    assert.ok(main.classList.contains('has-web-menubar'), '#main is tagged for the top-offset');
    assert.ok(body.classList.contains('web-frontend'),
      '<body> is tagged .web-frontend — the sidebar is a sibling of #main, so only a body class '
      + 'can reach #sidebar-header to drop the traffic-light clearance');
    const bar = main.children.find((c) => c.id === 'clx-menubar');
    assert.ok(bar, 'the menu bar mounts inside #main');
    const tops = bar.children.filter((c) => c.className === 'clx-top');
    assert.deepEqual(tops.map((t) => t.textContent), ['File', 'Library', 'Edit', 'View', 'Teams', 'Window', 'Help'],
      'themed top-level menu titles, in order');
    // A <style> is injected for the bar's look.
    assert.ok(head.children.some((c) => c.tag === 'style'), 'bar styles are injected');
  } finally {
    for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete global[k]; else global[k] = prev[k]; }
  }
});

// ── The top-level Plugins menu (t28) ───────────────────────────────────────
// The desktop's version (app-menus.js:342) returns NULL when there is nothing to
// show, and its caller then splices nothing — an empty "Plugins" menu looks like
// a broken feature rather than an absent one. That rule is the whole reason the
// menu is trustworthy, so it is pinned from both sides here: as a pure function,
// and through mount(), where an async insert is exactly where it could rot.

const STATUS_ONE = { ok: true, plugins: [{ id: 'demo', name: 'Demo', enabled: true }], problems: [] };

test('buildPluginsMenu returns null on every "nothing to show" state', () => {
  const ctx = { emit() {}, pluginStatus: async () => null };
  assert.strictEqual(buildPluginsMenu(null, ctx), null, 'no status at all (no transport)');
  assert.strictEqual(buildPluginsMenu({ ok: false, error: 'no host' }, ctx), null, 'a refusal is not a menu');
  assert.strictEqual(buildPluginsMenu({ ok: true, plugins: [], problems: [] }, ctx), null,
    'zero plugins AND zero problems — the desktop null rule verbatim');
  assert.strictEqual(buildPluginsMenu({ ok: true }, ctx), null, 'missing arrays behave as empty');
});

test('buildPluginsMenu appears for a plugin OR for a problem alone', () => {
  const ctx = { emit() {}, pluginStatus: async () => null };
  assert.ok(buildPluginsMenu(STATUS_ONE, ctx), 'one plugin is enough');
  assert.ok(buildPluginsMenu({ ok: true, plugins: [], problems: [{ dir: 'broken' }] }, ctx),
    'a refused directory alone still earns the menu — it is the only place it is visible');
});

test('the Plugins menu shows enablement without a toggle and offers the shared dialog', async () => {
  const emits = [];
  const status = {
    ok: true,
    plugins: [
      { id: 'demo', name: 'Demo', enabled: true },
      { id: 'off', name: 'Off One', enabled: false },
      { id: 'held', name: 'Held', enabled: true, quarantined: true, failCount: 2 },
    ],
    problems: [{ dir: 'bad-dir' }],
  };
  const ctx = {
    emit: (ch) => emits.push(ch),
    pluginStatus: async () => status,
  };
  const menu = buildPluginsMenu(status, ctx);
  assert.equal(menu.label, 'Plugins');
  const rows = await Promise.resolve(menu.items());

  // Enablement rides the ●/○ glyph this bar already uses for current-ness; the
  // bar has no checkbox row type. Quarantine is a THIRD state and goes in the
  // LABEL, for the desktop's reason: an unticked box would misreport the user's
  // choice, which the fail-safe design exists to keep separate.
  assert.match(rows[0].label, /^● Demo$/);
  assert.match(rows[1].label, /^○ Off One$/);
  assert.match(rows[2].label, /^● Held — held back after 2 failed launches$/);
  assert.equal(rows[3].label, 'bad-dir — not loaded');
  assert.equal(rows[3].disabled, true);

  assert.deepEqual(rows.slice(0, 3).map((r) => [r.disabled, r.run]), [[true, undefined], [true, undefined], [true, undefined]],
    'the web host refuses a plugin toggle, so no row offers one');

  const manage = rows[rows.length - 1];
  assert.equal(manage.label, 'Manage Plugins…');
  manage.run();
  assert.deepEqual(emits, ['request-open-plugins-dialog']);
  assert.ok(ON_CHANNELS.has('request-open-plugins-dialog'), 'and it is a real on-channel');
});

test('the Plugins menu re-reads status on every open, so a checkbox cannot go stale', async () => {
  let enabled = true;
  const ctx = {
    emit() {},
    pluginStatus: async () => ({ ok: true, plugins: [{ id: 'demo', name: 'Demo', enabled }], problems: [] }),
  };
  const menu = buildPluginsMenu(STATUS_ONE, ctx);
  assert.match((await menu.items())[0].label, /^● /);
  enabled = false;
  assert.match((await menu.items())[0].label, /^○ /, 'the second open reflects the new state');
});

const manageLabel = async (menu) => (await menu.items()).at(-1).label;

test('the Plugins menu labels Manage Plugins with the number of waiting updates', async () => {
  const label = (pluginUpdates) => manageLabel(buildPluginsMenu(STATUS_ONE,
    { emit() {}, pluginStatus: async () => STATUS_ONE, pluginUpdates }));
  assert.equal(await label(undefined), 'Manage Plugins…');
  assert.equal(await label(async () => 0), 'Manage Plugins…');
  assert.equal(await label(async () => 1), 'Manage Plugins… (1 update)');
  assert.equal(await label(async () => 2), 'Manage Plugins… (2 updates)');
  assert.equal(await label(async () => { throw new Error('gone'); }), 'Manage Plugins…');
});

test('the Plugins menu starts both reads before either answers, and a failed count still shows the rows', async () => {
  const started = [];
  const settle = {};
  const deferred = (name) => () => new Promise((resolve, reject) => {
    started.push(name);
    settle[name] = { resolve, reject };
  });
  const menu = buildPluginsMenu(STATUS_ONE,
    { emit() {}, pluginStatus: deferred('status'), pluginUpdates: deferred('updates') });
  const rows = menu.items();
  assert.deepEqual(started, ['status', 'updates']);
  settle.updates.reject(new Error('gone'));
  settle.status.resolve(STATUS_ONE);
  const shown = await rows;
  assert.ok(shown.length > 1, 'ENTER: the plugin row is there beside Manage');
  assert.equal(shown.at(-1).label, 'Manage Plugins…');
});

test('the Plugins menu re-reads the update count on every open', async () => {
  let updates = 0;
  const menu = buildPluginsMenu(STATUS_ONE,
    { emit() {}, pluginStatus: async () => STATUS_ONE, pluginUpdates: async () => updates });
  assert.equal(await manageLabel(menu), 'Manage Plugins…');
  updates = 2;
  assert.equal(await manageLabel(menu), 'Manage Plugins… (2 updates)');
});

test('the mounted bar counts waiting updates from the host answer, and reads any other answer as none', async () => {
  const cases = [
    { name: 'two waiting', answer: async () => ({ ok: true, updates: [{}, {}] }), label: 'Manage Plugins… (2 updates)' },
    { name: 'not ok', answer: async () => ({ ok: false, updates: [{}] }), label: 'Manage Plugins…' },
    { name: 'updates not an array', answer: async () => ({ ok: true, updates: { length: 3 } }), label: 'Manage Plugins…' },
    { name: 'a throw', answer: async () => { throw new Error('gone'); }, label: 'Manage Plugins…' },
  ];
  for (const c of cases) {
    const m = mountBar(undefined, {}, {
      pluginInvoke: async (id, method) => (method === 'plugins.updatesAvailable' ? c.answer() : STATUS_ONE),
    });
    try {
      await m.settle();
      const top = m.bar.children.find((el) => el.textContent === 'Plugins');
      assert.ok(top, 'ENTER: the Plugins menu is in the bar');
      top.fire('mousedown');
      await m.settle();
      const manage = itemsOf(m.panels()[0]).map(labelOf).filter((l) => l.startsWith('Manage Plugins'));
      assert.deepEqual(manage, [c.label], c.name);
    } finally { m.restore(); }
  }
});

// mount()-level: presence is decided asynchronously and re-decided on the
// engine's plugin-state broadcast.
function mountWithPlugins(status) {
  const prev = { window: global.window, document: global.document, location: global.location };
  const main = fakeNode('div'); main.id = 'main';
  const head = fakeNode('head');
  const body = fakeNode('body');
  const listeners = [];
  global.document = {
    head, body,
    getElementById: (id) => (id === 'main' ? main : null),
    createElement: (t) => fakeNode(t),
    addEventListener() {}, removeEventListener() {},
  };
  global.window = {
    api: {
      pluginInvoke: async () => (typeof status === 'function' ? status() : status),
      onPluginEvent: (cb) => listeners.push(cb),
    },
  };
  global.location = { search: '' };
  mount({ emit() {}, invoke() { return Promise.resolve(); } });
  const bar = main.children.find((c) => c.id === 'clx-menubar');
  const labels = () => bar.children.map((c) => c.textContent);
  const restore = () => { for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete global[k]; else global[k] = prev[k]; } };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { bar, labels, listeners, restore, settle };
}

test('mount inserts Plugins between View and Window when there is something to show', async () => {
  const m = mountWithPlugins(STATUS_ONE);
  try {
    assert.deepEqual(m.labels(), ['File', 'Library', 'Edit', 'View', 'Teams', 'Window', 'Help'], 'not there synchronously');
    await m.settle();
    assert.deepEqual(m.labels(), ['File', 'Library', 'Edit', 'View', 'Plugins', 'Teams', 'Window', 'Help'],
      'inserted at the desktop position (app-menus.js:609), not appended at the end');
  } finally { m.restore(); }
});

test('mount inserts NO Plugins element when there is nothing to show', async () => {
  const m = mountWithPlugins({ ok: true, plugins: [], problems: [] });
  try {
    await m.settle();
    assert.deepEqual(m.labels(), ['File', 'Library', 'Edit', 'View', 'Teams', 'Window', 'Help'],
      'absent, not empty — an empty menu reads as a broken feature');
  } finally { m.restore(); }
});

test('mount REMOVES the Plugins element when the last plugin goes', async () => {
  // The half an insert-only implementation would get wrong: a re-scan that drops
  // the last plugin must take the top-level label with it, or the bar advertises
  // a feature that is no longer there.
  let status = STATUS_ONE;
  const m = mountWithPlugins(() => status);
  try {
    await m.settle();
    assert.ok(m.labels().includes('Plugins'));
    status = { ok: true, plugins: [], problems: [] };
    assert.equal(m.listeners.length, 1, 'mount subscribes to the plugin-state broadcast');
    m.listeners[0]('_host', 'plugin-state', { id: 'demo', enabled: false });
    await m.settle();
    assert.deepEqual(m.labels(), ['File', 'Library', 'Edit', 'View', 'Teams', 'Window', 'Help'], 'gone again');
  } finally { m.restore(); }
});

const fileRows = async (over = {}) => {
  const { ctx } = recordingCtx();
  const file = buildMenus({ ...ctx, ...over, api: { ...ctx.api, ...(over.api || {}) } }).find((m) => m.label === 'File');
  return Promise.resolve(file.items());
};

test('t904: File > Plugins… is present exactly when the top-level Plugins menu is absent', async () => {
  // Both directions, because a one-directional pin also passes on an item that is
  // never shown at all. Absent top-level menu is the zero-plugins state a fresh
  // install is in, and there the File row is the only route to the dialog whose
  // "Open/Show Plugins Folder" button installs the first plugin.
  const hasFileRow = async (status) => (await fileRows({ pluginStatus: async () => status }))
    .some((r) => r.label === 'Plugins…');
  assert.equal(await hasFileRow({ ok: true, plugins: [], problems: [] }), true,
    'no top-level menu at zero plugins, so the fallback route is offered');
  assert.equal(await hasFileRow(STATUS_ONE), false,
    'the top-level menu is showing, so the fallback would be a second route to the same dialog');
});

test('t904: File offers no Sandboxes route, and the Window manage row emits the dialog', async () => {
  const rows = await fileRows();
  assert.deepEqual(rows.map((r) => r.label).filter((l) => /Sandbox/.test(l || '')), [],
    'the item the desktop deleted is gone here too');
  const { ctx, rec } = recordingCtx();
  const win = await Promise.resolve(buildMenus(ctx).find((m) => m.label === 'Window').items());
  const manage = win.find((r) => r.label === 'Manage Clodex Sandboxes…');
  assert.ok(manage, 'Window carries the always-on manage row');
  manage.run();
  assert.deepEqual(rec.emits, [['request-open-sandbox-dialog']], 'same channel the File item used');
});

const BOX_A_REGISTERED = [{ id: 'box-a', label: 'Box A' }];
const PEER_ONE = { id: 'p1', label: 'Peer One', online: true, sessions: [{ name: 'psess' }] };

const SANDBOX_GATING = [
  {
    name: 'box-a is registered AND has a peer row: header and row appear, and it is not counted as a peer',
    boxes: BOX_A_REGISTERED,
    peers: [PEER_ONE, { id: 'box-a', label: 'Box A', online: true, sessions: [{ name: 'seat' }] }],
    tail: ['—', '[Peers]', '● Peer One ▸', '—', 'Manage Peered Clodexes…',
      '—', '[Sandboxes]', '● Box A ▸', 'Manage Clodex Sandboxes…'],
  },
  {
    name: 'box-a is registered but never started, so no peer row: no header, no rows, manage row still there',
    boxes: BOX_A_REGISTERED,
    peers: [PEER_ONE],
    tail: ['—', '[Peers]', '● Peer One ▸', '—', 'Manage Peered Clodexes…',
      '—', 'Manage Clodex Sandboxes…'],
  },
];

for (const c of SANDBOX_GATING) {
  test(`t904: ${c.name}`, async () => {
    const { ctx } = recordingCtx();
    const win = buildMenus({
      ...ctx,
      api: { ...ctx.api, peerList: async () => c.peers, sandboxListBoxes: async () => c.boxes },
    }).find((m) => m.label === 'Window');
    const shape = webShape(await Promise.resolve(win.items()));
    assert.deepStrictEqual(shape.slice(-c.tail.length), c.tail);
  });
}

// ── t445: a workspace switch must not disarm the loopback gate ───────────────

test('t445: navQuery carries via=tunnel and wirescope across a workspace switch', () => {
  const { navQuery } = require('../renderer/web/menubar');
  const prev = global.location;
  try {
    global.location = { search: '?workspace=w1&token=sekret&wirescope=45501&via=tunnel' };
    const p = new URLSearchParams(navQuery('w2'));
    assert.equal(p.get('workspace'), 'w2', 'the switch takes effect');
    // The two params whose loss is silent and lasting: the shim reads both at
    // module-eval, so a switch that drops them disarms the t445 gate and t443's
    // forward for the rest of the tab's life.
    assert.equal(p.get('via'), 'tunnel', 'the tunnel mark survives — else every box link opens locally again');
    assert.equal(p.get('wirescope'), '45501', 'and so does the forwarded port');
    assert.equal(p.get('token'), 'sekret', 'the token still rides too');
  } finally { global.location = prev; }
});

test('t445: navQuery on an ordinary local tab adds nothing it was not given', () => {
  const { navQuery } = require('../renderer/web/menubar');
  const prev = global.location;
  try {
    global.location = { search: '?workspace=w1' };
    const p = new URLSearchParams(navQuery('w2'));
    assert.equal(p.get('workspace'), 'w2');
    assert.equal(p.get('via'), null, 'a tab on the box does not acquire a tunnel mark by navigating');
    assert.equal([...p.keys()].length, 1, 'and gains no other params');
  } finally { global.location = prev; }
});

test('t885: submenuLeft prefers the parent\'s right edge, flips left on overflow, clamps only when neither side fits', () => {
  const cases = [
    { name: 'fits on the right', geo: { parentLeft: 100, parentRight: 300, width: 200, viewportWidth: 1000 }, expected: 297 },
    { name: 'exactly fills the 4px gutter, still on the right', geo: { parentLeft: 300, parentRight: 500, width: 199, viewportWidth: 700 }, expected: 497 },
    { name: 'one past the gutter flips to the parent\'s left side', geo: { parentLeft: 300, parentRight: 500, width: 200, viewportWidth: 700 }, expected: 103 },
    { name: 'the operator\'s case: parent mid-screen, panel overflows', geo: { parentLeft: 700, parentRight: 900, width: 200, viewportWidth: 1000 }, expected: 503 },
    { name: 'too narrow for either side falls back to the clamp', geo: { parentLeft: 40, parentRight: 240, width: 300, viewportWidth: 400 }, expected: 96 },
    { name: 'a clamp that would go negative stops at the 4px floor', geo: { parentLeft: 10, parentRight: 60, width: 400, viewportWidth: 200 }, expected: 4 },
    { name: 'an unmeasured panel keeps the preferred position', geo: { parentLeft: 700, parentRight: 900, width: 0, viewportWidth: 1000 }, expected: 897 },
  ];
  for (const c of cases) assert.strictEqual(submenuLeft(c.geo), c.expected, c.name);
});

function itemsOf(panel) { return panel.children.filter((c) => c.className === 'clx-mb-item'); }
function labelOf(el) {
  const l = el.children.find((c) => c.className === 'clx-mb-label');
  return l ? l.textContent : '';
}
function itemNamed(panel, text) { return itemsOf(panel).find((el) => labelOf(el) === text); }

function mountBar(rects, shimExtra = {}, apiExtra = {}) {
  const prev = { window: global.window, document: global.document, location: global.location };
  const main = fakeNode('div'); main.id = 'main';
  const head = fakeNode('head');
  const body = fakeNode('body');
  const emits = [];
  const events = fakeNode('document');
  global.document = {
    head, body,
    getElementById: (id) => (id === 'main' ? main : null),
    createElement: (t) => fakeNode(t, rects),
    addEventListener: (type, fn) => events.addEventListener(type, fn), removeEventListener: (type, fn) => events.removeEventListener(type, fn),
  };
  global.window = { api: { ...recordingCtx().ctx.api, ...apiExtra }, innerWidth: 1000 };
  global.location = { search: '' };
  mount({ emit: (ch, ...a) => emits.push([ch, ...a]), invoke() { return Promise.resolve(); }, ...shimExtra });
  const bar = main.children.find((c) => c.id === 'clx-menubar');
  const panels = () => body.children.filter((c) => c.className === 'clx-mb-drop');
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const restore = () => { for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete global[k]; else global[k] = prev[k]; } };
  return { bar, body, document: events, panels, emits, settle, restore };
}

async function openPromptsThenSystem(m) {
  const library = m.bar.children.find((c) => c.textContent === 'Library');
  library.fire('mousedown');
  await m.settle();
  const prompts = itemNamed(m.panels()[0], 'Prompts');
  assert.ok(prompts, 'ENTER: the Library drop carries a Prompts row');
  prompts.fire('mouseenter');
  await m.settle();
  assert.equal(m.panels().length, 2, 'ENTER: hovering Prompts opens a second panel');
  const system = itemNamed(m.panels()[1], 'System');
  assert.ok(system, 'ENTER: the Prompts panel carries a System row');
  system.fire('mouseenter');
  await m.settle();
  return { prompts, system };
}

test('t885: opening the third-level panel keeps the second-level panel, and a leaf hover closes only what is deeper', async () => {
  const m = mountBar();
  try {
    await openPromptsThenSystem(m);
    const ps = m.panels();
    assert.equal(ps.length, 3, 'ENTER: three distinct panels are in the document');
    assert.equal(new Set(ps).size, 3, 'ENTER: and they are three different elements, not one matched thrice');
    const [, sub1, sub2] = ps;
    assert.ok(itemNamed(sub1, 'System'), 'the Prompts panel the pointer is standing in survives its own submenu opening');
    assert.ok(itemNamed(sub2, 'lib-sys'), 'and the third-level panel rendered its library rows');

    itemNamed(sub1, 'New Prompt…').fire('mouseenter');
    assert.deepEqual(m.panels(), [ps[0], sub1], 'hovering a leaf in the Prompts panel closes the deeper panel only');
  } finally { m.restore(); }
});

test('t885: Library ▸ Prompts ▸ New Prompt… is still clickable after the pointer crosses a submenu row', async () => {
  const m = mountBar();
  try {
    await openPromptsThenSystem(m);
    const sub1 = m.panels()[1];
    const tail = itemNamed(sub1, 'New Prompt…');
    assert.ok(tail, 'the tail row below System/Append/Teams is still in the document');
    tail.fire('mouseup');
    assert.deepEqual(m.emits, [['request-open-prompts-drawer', ':new']], 'and reaching it fires its action');
  } finally { m.restore(); }
});

test('an Edit row acts on the field that had focus: the press keeps it and the release runs the browser command', async () => {
  const m = mountBar();
  try {
    const ran = [];
    global.document.execCommand = (command) => ran.push(command);
    m.bar.children.find((c) => c.textContent === 'Edit').fire('mousedown');
    await m.settle();
    const [panel] = m.panels();
    let prevented = 0;
    panel.fire('mousedown', { preventDefault: () => { prevented++; } });
    assert.equal(prevented, 1);
    itemNamed(panel, 'Copy').fire('mouseup');
    assert.deepEqual(ran, ['copy']);
  } finally { m.restore(); }
});

test('Edit ▸ Find in Terminal on the mounted bar raises the page find event', async () => {
  const m = mountBar();
  try {
    const raised = [];
    global.document.dispatchEvent = (event) => raised.push(event.type);
    m.bar.children.find((c) => c.textContent === 'Edit').fire('mousedown');
    await m.settle();
    itemNamed(m.panels()[0], 'Find in Terminal').fire('mouseup');
    assert.deepEqual(raised, ['clodex-find']);
  } finally { m.restore(); }
});

test('View ▸ Reload on the mounted bar reloads the page', async () => {
  const m = mountBar();
  try {
    let reloads = 0;
    global.location.reload = () => { reloads++; };
    m.bar.children.find((c) => c.textContent === 'View').fire('mousedown');
    await m.settle();
    itemNamed(m.panels()[0], 'Reload').fire('mouseup');
    assert.equal(reloads, 1);
  } finally { m.restore(); }
});

for (const [why, extra] of [['the welcome named no log', { logFile: () => null }], ['the shim has no log getter', {}]]) {
  test(`View has no Open Log File row when ${why}`, async () => {
    const m = mountBar(undefined, extra);
    try {
      m.bar.children.find((c) => c.textContent === 'View').fire('mousedown');
      await m.settle();
      assert.deepEqual(m.panels()[0].children.map(labelOf).filter(Boolean), ['Reload', 'Show IPC Traffic…', 'Screen', 'Theme']);
    } finally { m.restore(); }
  });
}

for (const [why, activeSession, opened, toasts] of [
  ['opens the log beside the selected local session', 'a', [['a', '/n/node.log', 'file', null, false, null, { tail: true }]], []],
  ['with no session selected says so and opens nothing', null, [], ['Select a session on this machine to view the file beside it.']],
]) {
  test(`View ▸ Open Log File ${why}`, async () => {
    const m = mountBar(undefined, { logFile: () => '/n/node.log' });
    try {
      const calls = [];
      const peeks = [];
      const said = [];
      global.window.__CLODEX_OPEN_NODE_FILE__ = (filePath, opts) => {
        calls.push([filePath, opts]);
        return openNodeFile(filePath, {
          activeSession, isLocalSession: () => true, openFilePeek: (...a) => peeks.push(a), showToast: (msg) => said.push(msg),
        }, opts);
      };
      m.bar.children.find((c) => c.textContent === 'View').fire('mousedown');
      await m.settle();
      const [panel] = m.panels();
      assert.deepEqual(panel.children.map(labelOf).filter(Boolean), ['Reload', 'Open Log File', 'Show IPC Traffic…', 'Screen', 'Theme']);
      itemNamed(panel, 'Open Log File').fire('mouseup');
      assert.deepEqual(calls, [['/n/node.log', { tail: true }]]);
      assert.deepEqual([peeks, said], [opened, toasts]);
    } finally { m.restore(); }
  });
}

test('t885: mount places an overflowing submenu beside its parent, not at the window edge', async () => {
  const overflowing = (node) => {
    if (node.className === 'clx-mb-drop') {
      const left = parseFloat(node.style.left) || 0;
      return { left, top: 0, right: left + 200, bottom: 300, width: 200, height: 300 };
    }
    if (labelOf(node) === 'System') return { left: 700, top: 120, right: 900, bottom: 140, width: 200, height: 20 };
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  };
  const m = mountBar(overflowing);
  try {
    await openPromptsThenSystem(m);
    const third = m.panels()[2];
    assert.ok(third, 'ENTER: the third-level panel exists to be placed');
    assert.equal(third.style.left, '503px',
      'flipped to the parent\'s left side (700 - 200 + 3), not clamped to 1000 - 200 - 4 = 796');
  } finally { m.restore(); }
});

test('styles.css: one body.web-frontend #sidebar-header rule trims the top padding, Electron keeps 40px', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { parseRules, winningDeclaration } = require('./lib/css-cascade');
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer/styles.css'), 'utf-8');

  const webRules = parseRules(cssSrc).flatMap((rule) => rule.selector.split(',')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('body.web-frontend #sidebar-header'))
    .map((s) => ({ selector: s, body: rule.body })));
  assert.equal(webRules.length, 1,
    `expected exactly one \`body.web-frontend #sidebar-header\` rule, found ${webRules.length}: `
    + `${webRules.map((r) => r.selector).join(' | ') || '(none)'}`);
  const declared = webRules[0].body.match(/(?:^|;)\s*padding-top\s*:\s*([^;]+)/);
  assert.ok(declared, `\`${webRules[0].selector}\` sets no padding-top`);
  assert.match(declared[1].trim(), /^var\(--sp-\d+\)$/,
    `\`${webRules[0].selector}\` sets padding-top: ${declared[1].trim()} — it must ride a --sp-* token`);

  const resolveTop = (chain) => {
    const short = winningDeclaration(cssSrc, chain, 'padding');
    const long = winningDeclaration(cssSrc, chain, 'padding-top');
    const top = short && { ...short, value: short.value.split(/\s+/)[0] };
    if (!top) return long;
    if (!long) return top;
    return (long.score > top.score || (long.score === top.score && long.at > top.at)) ? long : top;
  };
  const sidebar = { tag: 'div', id: 'sidebar', classes: [], attrs: {} };
  const header = { tag: 'div', id: 'sidebar-header', classes: [], attrs: {} };
  const electron = resolveTop([{ tag: 'body', id: null, classes: [], attrs: {} }, sidebar, header]);
  assert.ok(electron, 'ENTER: no padding rule resolves onto the Electron #sidebar-header');
  assert.equal(electron.value, '40px',
    `\`${electron.selector}\` wins padding-top on the Electron #sidebar-header with \`${electron.value}\` — `
    + 'the macOS traffic lights need the full 40px clearance under titleBarStyle hiddenInset');

  const web = resolveTop([{ tag: 'body', id: null, classes: ['web-frontend'], attrs: {} }, sidebar, header]);
  assert.ok(web, 'ENTER: no padding rule resolves onto the web #sidebar-header');
  assert.equal(web.selector, webRules[0].selector,
    `\`${web.selector}\` wins padding-top on the web #sidebar-header, not the web-frontend rule`);
});

const CHORD_ROWS = [
  ['new-workspace', ['File'], 'New Workspace', ['open tab', 'mint workspace']],
  ['new-workspace', ['Window'], 'New Workspace', ['open tab', 'mint workspace']],
  ['preferences', ['File'], 'Preferences…', [['request-open-preferences']]],
  ['ipc-traffic', ['View'], 'Show IPC Traffic…', [['request-open-ipc-log']]],
  ['screen', ['View'], 'Screen', [['request-toggle-raw-terminal']]],
  ['new-agent', ['Library', 'Agents'], 'New Agent…', [['request-open-agents-drawer', ':new']]],
  ['new-skill', ['Library', 'Skills'], 'New Skill…', [['request-open-skills-drawer', ':new']]],
];

for (const [type, [top, sub], label, want] of CHORD_ROWS) {
  test(`the ${type} chord does what ${[top, sub, label].filter(Boolean).join(' ▸ ')} does, before the key event returns`, async () => {
    const did = [];
    const m = mountBar(null, { emit: (...a) => did.push(a) }, { newWorkspace: async () => { did.push('mint workspace'); return null; } });
    try {
      global.window.open = () => { did.push('open tab'); return null; };
      m.document.fire('clodex-menu-chord', { detail: type });
      assert.deepEqual(did, want);

      did.length = 0;
      await m.settle();
      m.bar.children.find((c) => c.textContent === top).fire('mousedown');
      await m.settle();
      if (sub) {
        itemNamed(m.panels()[0], sub).fire('mouseenter');
        await m.settle();
      }
      itemNamed(m.panels().at(-1), label).fire('mouseup');
      assert.deepEqual(did, want);
    } finally { await m.settle(); m.restore(); }
  });
}

test('a menu chord closes an open menu, as a click on its row does', async () => {
  const m = mountBar();
  try {
    m.bar.children.find((c) => c.textContent === 'View').fire('mousedown');
    await m.settle();
    assert.equal(m.panels().length, 1, 'ENTER: the View menu is open');
    m.document.fire('clodex-menu-chord', { detail: 'ipc-traffic' });
    assert.equal(m.panels().length, 0);
  } finally { m.restore(); }
});
