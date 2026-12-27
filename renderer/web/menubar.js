'use strict';
// menubar.js — the browser frontend's top menu bar (web-frontend Phase 5). It
// replaces the earlier floating "☰" corner button with a real horizontal menu
// bar that mirrors the Electron application menu (app-menus.js): File / Library /
// Edit / View / Teams / Window / Help. A native role is offered only where script
// can perform it (docs/notes/renderer-web-menubar.md, "editCommand").
//
// Layout: the bar lives in its own strip at the top of #main. mount() adds
// `.has-web-menubar` to #main, which (via styles.css, web-gated) pushes
// #terminal-container down by the bar height. That shrink is observed by the
// renderer's existing ResizeObserver on #terminal-container, so xterm refits to
// the reduced height with no explicit refit call here — the proper fix for the
// fit-measurement concern that once justified the corner button.
//
// Actions: request-* drawer/dialog entries fire LOCALLY into the renderer's own
// subscribers via shim.emit() (identical to the app menu's IPC sends); the few
// engine round-trips go over the wire (window.api.* invokes, or shim.invoke for
// the browser-only app:restart). Workspace switching navigates by ?workspace=.
//
// This module is browser-ONLY: never loaded by the Electron renderer, bundled
// only by build/build-web.js.

const { menuRows: testBoxMenuRows } = require('../../suite-activity-view');
const { DELETE_FAILED_TITLE, teamInUseDialog, deleteTeamDialog, boxNotStoppedDialog } = require('../../team-delete-text');
const { workspaceCountSuffix } = require('../../workspace-delete');
const { RENAME_HASH, openInNewTab, newWorkspaceInNewTab } = require('../lib/web-new-tab');
const { altGlyph } = require('../lib/web-shortcuts');

const BAR_H = 30; // px — kept in sync with the .has-web-menubar offset in styles.css

const FOLD_AT = 16;

const CLODEX_REPO_URL = 'https://github.com/avirtual/clodex';
const CLODEX_PLUGINS_REPO_URL = 'https://github.com/avirtual/clodex-plugins';

const ACCEL_ALT = altGlyph();

const THEMES = [
  { key: 'midnight', label: 'Midnight' },
  { key: 'claude', label: 'Claude' },
  { key: 'paper', label: 'Paper (dim light)' },
  { key: 'light', label: 'Light' },
];

const STYLE = `
#clx-menubar{position:absolute;top:0;left:0;right:0;height:${BAR_H}px;z-index:12;
  display:flex;align-items:stretch;padding:0 5px;
  background:var(--sidebar-bg);border-bottom:1px solid var(--border);
  font:400 13px/1 -apple-system,system-ui,sans-serif;color:var(--text);user-select:none}
#clx-menubar .clx-top{display:flex;align-items:center;padding:0 11px;margin:3px 1px;
  border-radius:5px;cursor:default;color:var(--text)}
#clx-menubar .clx-top:hover,#clx-menubar .clx-top.open{background:var(--sidebar-hover)}
.clx-mb-drop{position:fixed;z-index:100001;min-width:220px;max-width:420px;padding:4px 0;
  background:var(--sidebar-bg);border:1px solid var(--border);border-radius:7px;
  box-shadow:0 8px 28px rgba(0,0,0,.45);
  font:400 13px/1 -apple-system,system-ui,sans-serif;color:var(--text)}
.clx-mb-item{display:flex;align-items:center;justify-content:space-between;gap:18px;
  padding:7px 14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:default}
.clx-mb-item[data-disabled="1"]{opacity:.4;pointer-events:none}
.clx-mb-item:hover{background:var(--accent);color:#fff}
.clx-mb-item .clx-mb-label{overflow:hidden;text-overflow:ellipsis}
.clx-mb-item .clx-accel{opacity:.55;font-size:11px}
.clx-mb-item:hover .clx-accel{opacity:.85;color:#fff}
.clx-mb-item .clx-sub-arrow{opacity:.55}
.clx-mb-sep{height:1px;margin:4px 0;background:var(--border-strong)}
.clx-mb-head{padding:6px 14px 3px;font-size:10px;opacity:.5;text-transform:uppercase;letter-spacing:.05em}
`;

// A colon can't appear in a library name, so ':new' is a safe sentinel telling
// the renderer to open a blank editor (mirrors app-menus.js's New Agent/Skill).
const trunc = (s) => (s && s.length > 60 ? s.slice(0, 57) + '…' : s);

function openExternal(url) {
  if (typeof window !== 'undefined' && typeof window.open === 'function') window.open(url, '_blank', 'noopener');
}

function editCommand(command) {
  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') document.execCommand(command);
}

function confirmRestart(invoke) {
  Promise.resolve(invoke('app:restart', [])).then((res) => {
    if (res && res.ok === false && res.error
      && typeof window !== 'undefined' && typeof window.alert === 'function') window.alert(res.error);
  }).catch(() => { /* socket drops on relaunch */ });
}

async function deleteWorkspace(api, id) {
  const res = await Promise.resolve().then(() => api.deleteWorkspace(id)).catch((e) => ({ ok: false, error: e.message }));
  if (res && res.ok === false && res.error
    && typeof window !== 'undefined' && typeof window.alert === 'function') window.alert(res.error);
}

function chordRows({ emit, newWorkspace }) {
  return {
    'new-workspace': { accel: `${ACCEL_ALT}⇧N`, run: () => newWorkspace() },
    preferences: { accel: `${ACCEL_ALT},`, run: () => emit('request-open-preferences') },
    'ipc-traffic': { accel: `${ACCEL_ALT}⇧B`, run: () => emit('request-open-ipc-log') },
    screen: { accel: `${ACCEL_ALT}⇧T`, run: () => emit('request-toggle-raw-terminal') },
    'new-agent': { accel: `${ACCEL_ALT}⇧A`, run: () => emit('request-open-agents-drawer', ':new') },
    'new-skill': { accel: `${ACCEL_ALT}⇧S`, run: () => emit('request-open-skills-drawer', ':new') },
  };
}

// Build the declarative menu tree from an injected side-effect context so the
// whole structure is unit-testable without a DOM: ctx = { emit, invoke, openWorkspace,
// newWorkspace, api, getTheme, edit, find, reload, logFile, openNodeFile }. Each top menu is { label, items } where items()
// returns rows (or a promise of rows). A row is a separator ({sep}), a header
// ({head}), an action ({label, accel?, disabled?, run}) or a submenu
// ({label, submenu:()=>rows}).
function buildMenus(ctx) {
  const { emit, invoke, openWorkspace, api, getTheme, edit, find, reload, logFile, openNodeFile } = ctx;
  const chords = chordRows(ctx);
  return [
    {
      label: 'File',
      items: async () => [
        { label: 'New Workspace', ...chords['new-workspace'] },
        { label: 'New Session…', accel: `${ACCEL_ALT}T`, run: () => emit('request-open-new-dialog') },
        { label: 'Discover Sessions…', run: () => emit('request-open-discovery') },
        { label: 'Messages…', run: () => emit('request-open-messages') },
        { sep: true },
        { label: 'Rename Workspace…', run: () => emit('request-rename-workspace') },
        { label: 'Preferences…', ...chords.preferences },
        ...((await pluginsTopMenu(ctx)) ? [] : [{ label: 'Plugins…', run: () => emit('request-open-plugins-dialog') }]),
        { sep: true },
        ...(await updateRows(api)),
        { label: 'Check for Updates…', run: () => api.checkForUpdate() },
        { label: 'Restart Clodex…', run: () => confirmRestart(invoke) },
      ],
    },
    buildLibraryMenu(ctx),
    {
      label: 'Edit',
      items: () => [
        { label: 'Undo', run: () => edit('undo') },
        { label: 'Redo', run: () => edit('redo') },
        { sep: true },
        { label: 'Cut', run: () => edit('cut') },
        { label: 'Copy', run: () => edit('copy') },
        { label: 'Select All', run: () => edit('selectAll') },
        { sep: true },
        { label: 'Find in Terminal', accel: `${ACCEL_ALT}⇧F`, run: () => find() },
      ],
    },
    {
      label: 'View',
      items: () => {
        const cur = getTheme ? getTheme() : null;
        const log = logFile ? logFile() : null;
        return [
          { label: 'Reload', run: () => reload() },
          ...(log ? [{ label: 'Open Log File', run: () => openNodeFile(log, { tail: true }) }] : []),
          { label: 'Show IPC Traffic…', ...chords['ipc-traffic'] },
          { label: 'Screen', ...chords.screen },
          { sep: true },
          {
            label: 'Theme',
            submenu: () => THEMES.map((t) => ({
              label: `${cur === t.key ? '● ' : ''}${t.label}`,
              run: () => {
                emit('set-theme', t.key);
                if (api.setTheme) Promise.resolve(api.setTheme(t.key)).catch(() => {});
              },
            })),
          },
        ];
      },
    },
    // Teams is STATIC in the bar, unlike Plugins (inserted asynchronously, and
    // removed again): it has no null rule to evaluate, so there is nothing to
    // wait for. Plugins lands immediately before it — see refreshPluginsTop.
    buildTeamsMenu(ctx),
    {
      label: 'Window',
      items: async () => {
        const rows = [{ label: 'New Workspace', ...chords['new-workspace'] }];
        const [wss, cur] = await Promise.all([
          Promise.resolve(api.listWorkspaces ? api.listWorkspaces() : []).catch(() => []),
          Promise.resolve(api.currentWorkspace ? api.currentWorkspace() : null).catch(() => null),
        ]);
        if (wss && wss.length) {
          rows.push({ sep: true }, { head: 'Workspaces' });
          for (const ws of wss) {
            const isCur = ws.id === cur;
            rows.push({
              label: `${isCur ? '● ' : ''}${ws.name || ws.id}${workspaceCountSuffix(ws.running || 0, ws.saved || 0)}${!isCur && ws.attached ? ' · open elsewhere' : ''}`,
              submenu: () => [
                ...(isCur
                  ? [{ label: 'Rename…', run: () => emit('request-rename-workspace') }]
                  : [{ label: 'Open', run: () => openWorkspace(ws.id) },
                    { label: 'Rename…', run: () => openWorkspace(ws.id, RENAME_HASH) }]),
                { sep: true },
                { label: 'Delete Workspace…', run: () => deleteWorkspace(api, ws.id) },
              ],
            });
          }
        }
        const peerRow = (p) => ({
          label: `${p.online ? '● ' : '○ '}${p.label || p.host || p.id}`,
          submenu: () => {
            if (!p.online) return [{ label: 'offline', disabled: true }];
            if (!p.sessions || !p.sessions.length) return [{ label: '(no sessions)', disabled: true }];
            return p.sessions.map((s) => ({ label: s.name, run: () => emit('request-open-peer-session', p.id, s.name) }));
          },
        });
        const [allStatuses, boxes, testBoxes] = await Promise.all([
          Promise.resolve(api.peerList ? api.peerList() : []).catch(() => []),
          Promise.resolve(api.sandboxListBoxes ? api.sandboxListBoxes() : []).catch(() => []),
          Promise.resolve(api.suiteRunnerActivity ? api.suiteRunnerActivity() : null).catch(() => null),
        ]);
        const boxIds = new Set((boxes || []).map((b) => b && b.id).filter(Boolean));
        const peers = (allStatuses || []).filter((p) => !boxIds.has(p.id));
        const boxList = (allStatuses || []).filter((p) => boxIds.has(p.id));
        rows.push({ sep: true }, { head: 'Peers' });
        if (!peers.length) {
          rows.push({ label: '(no peers configured)', disabled: true });
        } else {
          for (const p of peers) rows.push(peerRow(p));
        }
        rows.push({ sep: true }, { label: 'Manage Peered Clodexes…', run: () => emit('request-open-peers-dialog') });
        rows.push({ sep: true });
        if (boxList.length) {
          rows.push({ head: 'Sandboxes' });
          for (const b of boxList) rows.push(peerRow(b));
        }
        rows.push({ label: 'Manage Clodex Sandboxes…', run: () => emit('request-open-sandbox-dialog') });
        const testBoxRows = testBoxMenuRows(testBoxes, Date.now(), 'span');
        if (testBoxRows.length) rows.push({ sep: true });
        for (const row of testBoxRows) {
          if (row.kind === 'head') rows.push({ head: row.label });
          else if (row.kind === 'open') rows.push({ label: row.label, run: () => emit('request-open-test-activity') });
          else rows.push({ label: row.label, disabled: true });
        }
        return rows;
      },
    },
    {
      label: 'Help',
      items: async () => {
        const rows = [
          { label: 'Clodex Help', accel: `${ACCEL_ALT}⇧/`, run: () => emit('request-open-help') },
          { sep: true },
        ];
        const res = await Promise.resolve(api.helpIndex ? api.helpIndex() : null).catch(() => null);
        const sections = (res && res.ok && Array.isArray(res.sections)) ? res.sections : [];
        for (const section of sections) {
          const pages = section.pages || [];
          rows.push({
            label: section.title,
            submenu: () => pages.map((p) => ({ label: p.title, run: () => emit('request-open-help', p.name) })),
          });
        }
        if (sections.length) rows.push({ sep: true });
        rows.push(
          { label: 'Clodex on GitHub', run: () => openExternal(CLODEX_REPO_URL) },
          { label: 'Plugin library (clodex-plugins)', run: () => openExternal(CLODEX_PLUGINS_REPO_URL) },
        );
        return rows;
      },
    },
  ];
}

async function updateRows(api) {
  const info = await Promise.resolve(api.getUpdateInfo ? api.getUpdateInfo() : null).catch(() => null);
  return info && info.version ? [{ label: `Update to v${info.version}`, run: () => api.openUpdate() }] : [];
}

function categoryRows(categories, { empty, foldAt = FOLD_AT } = {}) {
  const all = (Array.isArray(categories) ? categories : []).filter(Boolean);
  const head = all[0] || { label: 'Library', rows: [] };
  const rest = all.slice(1).filter((c) => c.rows && c.rows.length);
  const headRows = (head.rows && head.rows.length)
    ? head.rows
    : (empty ? [{ label: empty, disabled: true }] : []);
  const total = rest.reduce((n, c) => n + c.rows.length, headRows.length);

  if (total > foldAt) {
    const out = [{ label: head.label, submenu: () => headRows }];
    for (const c of rest) out.push({ label: c.label, submenu: () => c.rows });
    return out;
  }

  const out = [...headRows];
  for (const c of rest) out.push({ sep: true }, { head: c.label }, ...c.rows);
  return out;
}

function buildLibraryMenu(ctx) {
  const { emit, api } = ctx;
  const chords = chordRows(ctx);
  const read = async (fn) => {
    try { return (await Promise.resolve(fn ? fn() : [])) || []; } catch { return []; }
  };
  const teamCategories = (rows, rowFor) => [...new Set(rows.map((r) => r.team))]
    .map((team) => ({ label: `Team ${team}`, rows: rows.filter((r) => r.team === team).map(rowFor) }));
  const tail = (channel, newLabel, manageLabel, chord) => [
    { sep: true },
    { label: newLabel, ...(chord || { run: () => emit(channel, ':new') }) },
    { label: manageLabel, run: () => emit(channel, null) },
  ];
  const kindRows = async ({ channel, library, teams = [], empty, pluginEntries, newLabel, manageLabel, chord, bundles }) => {
    const rows = categoryRows([
      { label: 'Library', rows: library },
      ...teams,
      ...(await bundles()).map((b) => ({ label: b.name || b.id, rows: pluginEntries(b) })),
    ], { empty });
    rows.push(...tail(channel, newLabel, manageLabel, chord));
    return rows;
  };
  const described = (e) => trunc(e.description ? `${e.name}  —  ${e.description}` : e.name);
  const bundleRow = (channel, b, name) => ({ label: trunc(name), run: () => emit(channel, { plugin: b.id, name }) });
  const promptRowsOf = (rows, kind, click) => (rows || [])
    .filter((p) => p && p.kind === kind)
    .map((p) => ({ label: trunc(p.name), run: () => click(p) }));
  const promptsRows = async (bundles) => {
    const channel = 'request-open-prompts-drawer';
    const all = await read(api.listPrompts);
    const libraryRows = all.filter((p) => p && !p.team);
    const teamRows = all.filter((p) => p && p.team);
    const catalog = await bundles();
    const kindSubmenu = (kind) => categoryRows([
      { label: 'Library', rows: promptRowsOf(libraryRows, kind, (p) => emit(channel, { kind, name: p.name })) },
      ...catalog.map((b) => ({
        label: b.name || b.id,
        rows: promptRowsOf(b.prompts, kind, (p) => emit(channel, { plugin: b.id, kind, name: p.name })),
      })),
    ], { empty: `(no library ${kind} prompts)` });
    const teamsSubmenu = () => {
      const cats = teamCategories(teamRows, (p) => ({
        label: `${trunc(p.name)}  —  ${p.kind}`,
        run: () => emit(channel, { team: p.team, kind: p.kind, name: p.name }),
      }));
      const rows = categoryRows(cats, { empty: '(no team prompts)' });
      const folded = rows.length > 0 && Boolean(rows[0].submenu);
      return (cats.length && !folded) ? [{ head: cats[0].label }, ...rows] : rows;
    };
    const rows = [
      { label: 'System', submenu: () => kindSubmenu('system') },
      { label: 'Append', submenu: () => kindSubmenu('append') },
      { label: 'Teams', submenu: teamsSubmenu },
    ];
    rows.push(...tail(channel, 'New Prompt…', 'Manage Prompts…'));
    return rows;
  };
  const templatesRows = async (bundles) => {
    const channel = 'request-open-templates-drawer';
    const all = (await read(api.listTemplates)).filter((t) => t && !t.plugin);
    return kindRows({
      channel,
      library: all.filter((t) => !t.team)
        .map((t) => ({ label: trunc(t.name), run: () => emit(channel, t.id || t.name) })),
      teams: teamCategories(all.filter((t) => t.team), (t) => ({
        label: trunc(t.name),
        run: () => emit(channel, { team: t.team, name: t.name }),
      })),
      empty: '(no templates in library)',
      pluginEntries: (b) => (b.templates || []).map((name) => bundleRow(channel, b, name)),
      newLabel: 'New Template…',
      manageLabel: 'Manage Templates…',
      bundles,
    });
  };
  return {
    label: 'Library',
    items: () => {
      let bundlesOnce = null;
      const bundles = () => bundlesOnce || (bundlesOnce = read(api.pluginCatalog));
      return [
        {
          label: 'Prompts',
          submenu: () => promptsRows(bundles),
        },
        {
          label: 'Templates',
          submenu: () => templatesRows(bundles),
        },
        {
          label: 'Agents',
          submenu: async () => kindRows({
            channel: 'request-open-agents-drawer',
            library: (await read(api.listAgents)).map((a) => ({ label: described(a), run: () => emit('request-open-agents-drawer', a.name) })),
            empty: '(no agents in library)',
            pluginEntries: (b) => (b.agents || []).map((name) => bundleRow('request-open-agents-drawer', b, name)),
            newLabel: 'New Agent…',
            manageLabel: 'Manage Agent Types…',
            chord: chords['new-agent'],
            bundles,
          }),
        },
        {
          label: 'Skills',
          submenu: async () => kindRows({
            channel: 'request-open-skills-drawer',
            library: (await read(api.listSkillLib)).map((sk) => ({ label: described(sk), run: () => emit('request-open-skills-drawer', sk.name) })),
            empty: '(no skills in library)',
            pluginEntries: (b) => (b.skills || []).map((name) => bundleRow('request-open-skills-drawer', b, name)),
            newLabel: 'New Skill…',
            manageLabel: 'Manage Skills…',
            chord: chords['new-skill'],
            bundles,
          }),
        },
        {
          label: 'Exec Commands',
          submenu: async () => kindRows({
            channel: 'request-open-exec-drawer',
            library: (await read(api.listExecCommands)).map((c) => ({ label: trunc(c.name), run: () => emit('request-open-exec-drawer', c.name) })),
            empty: '(no exec commands in library)',
            pluginEntries: () => [],
            newLabel: 'New Exec Command…',
            manageLabel: 'Manage Exec Commands…',
            bundles,
          }),
        },
        {
          label: 'MCP Servers',
          submenu: async () => kindRows({
            channel: 'request-open-mcp-drawer',
            library: (await read(api.listMcpServers)).map((m) => ({ label: trunc(m.name), run: () => emit('request-open-mcp-drawer', m.name) })),
            empty: '(no MCP servers in library)',
            pluginEntries: () => [],
            newLabel: 'New MCP Server…',
            manageLabel: 'Manage MCP Servers…',
            bundles,
          }),
        },
        { sep: true },
        { label: 'Requests…', run: () => emit('request-open-inbox-drawer') },
      ];
    },
  };
}

// ── The top-level Plugins menu (t28) ───────────────────────────────────────
// The browser's mirror of app-menus.js:342's buildPluginsMenu, and it reproduces
// that function's NULL RULE verbatim, because that rule is the whole reason the
// menu is trustworthy: an empty "Plugins" menu looks like a broken feature
// rather than an absent one. Null on either of the desktop's two conditions —
// no host/unreadable status, or zero plugins AND zero problems.
//
// Why this is possible at all, since the comment this replaced said it was not:
// the top-level LABELS are a sync array, but mount() appends them imperatively
// into a plain div, so a sixth can be inserted once an async status arrives —
// and removed again when the last plugin goes. The sync-array property was a
// description of the code, not a constraint of the medium.
//
// Takes an already-fetched status rather than fetching, so the null rule is a
// pure function the tests can walk without a transport.
function buildPluginsMenu(status, ctx) {
  if (!status || !status.ok) return null;
  const plugins = status.plugins || [];
  const problems = status.problems || [];
  if (!plugins.length && !problems.length) return null;
  return {
    label: 'Plugins',
    // Re-read on every OPEN, so a checkbox can never show stale enablement —
    // only the menu's PRESENCE is decided at insert time (and re-decided on the
    // plugin-state broadcast; see refreshPluginsTop in mount).
    items: async () => {
      const [st, updates] = await Promise.all([
        ctx.pluginStatus(),
        (async () => { try { return ctx.pluginUpdates ? await ctx.pluginUpdates() : 0; } catch { return 0; } })(),
      ]);
      const ps = (st && st.plugins) || [];
      const probs = (st && st.problems) || [];
      const rows = ps.map((p) => ({
        // No checkbox row type in this bar, so enablement rides the same ●/○
        // glyph the Theme and Workspace menus already use for current-ness.
        // Quarantine is a THIRD state and goes in the LABEL for the desktop's
        // reason: an unticked box would be a lie about the user's choice.
        label: p.quarantined
          ? `● ${p.name || p.id} — held back after ${p.failCount || 0} failed launches`
          : `${p.enabled ? '● ' : '○ '}${p.name || p.id}`,
        disabled: true,
      }));
      for (const pr of probs) rows.push({ label: `${pr.dir} — not loaded`, disabled: true });
      const manage = updates ? `Manage Plugins… (${updates} update${updates === 1 ? '' : 's'})` : 'Manage Plugins…';
      rows.push({ sep: true }, { label: manage, run: () => ctx.emit('request-open-plugins-dialog') });
      return rows;
    },
  };
}

async function pluginsTopMenu(ctx) {
  const status = ctx && ctx.pluginStatus ? await ctx.pluginStatus() : null;
  return buildPluginsMenu(status, ctx);
}

// ── The top-level Teams menu (t288) ────────────────────────────────────────
// The browser's mirror of app-menus.js's buildTeamsMenu, and it reproduces that
// function's INVERSION of the plugins null rule: it is never null. Zero teams
// still shows the menu, because "Create Team…" is the only way to get the first
// one — hiding it would make an empty box a dead end.
//
// Unlike the desktop, which reads listTeams()/loadManifest() in-process, the
// browser has only the team:* invokes. Broken teams are found the same way the
// desktop finds them (a manifest that will not load), here by asking teamGet per
// name on OPEN — teams are few, and a stale list is worse than N small invokes.
function buildTeamsMenu(ctx) {
  return {
    label: 'Teams',
    items: async () => {
      let names = [];
      try { const r = await ctx.teamNames(); names = (r && r.names) || []; } catch { names = []; }
      const rows = [];
      const deletable = [];
      for (const name of names) {
        let ok = false;
        let sandboxed = false;
        try {
          const g = await ctx.teamGet(name);
          ok = !!(g && g.ok);
          sandboxed = ok && !!g.team && g.team.sandboxed === true;
        } catch { ok = false; }
        if (sandboxed) rows.push({ label: `${name} — sandboxed`, disabled: true });
        else if (ok) rows.push({ label: name, run: () => ctx.emit('request-open-team-roles', name) });
        else rows.push({ label: `${name} — not loaded`, disabled: true });
        deletable.push({ label: ok ? name : `${name} — not loaded`, run: () => confirmDeleteTeam(ctx, name) });
      }
      if (!names.length) rows.push({ label: '(no teams)', disabled: true });
      rows.push({ sep: true }, { label: 'Create Team…', run: () => ctx.emit('request-open-team-create') });
      rows.push(deletable.length
        ? { label: 'Delete Team…', submenu: () => deletable }
        : { label: 'Delete Team…', disabled: true });
      return rows;
    },
  };
}

async function confirmDeleteTeam(ctx, name) {
  const failed = (error) => ctx.messageBox({ type: 'error', buttons: ['OK'], message: DELETE_FAILED_TITLE, detail: error });
  const call = async (fn) => {
    try { return (await fn(name)) || { ok: false, error: 'no reply' }; } catch (e) { return { ok: false, error: e.message }; }
  };
  const check = await call(ctx.teamDeleteCheck);
  if (!check.ok) { await failed(check.error); return; }
  if (check.loaded && (check.seats.length || check.tickets.length)) {
    await ctx.messageBox(teamInUseDialog(name, check));
    return;
  }
  if (await ctx.messageBox(deleteTeamDialog(name, check.dir, check)) !== 0) return;
  const r = await call(ctx.teamDelete);
  if (!r.ok) { await failed(r.error); return; }
  if (r.box && r.box.downError) await ctx.messageBox(boxNotStoppedDialog(r.box));
}

// The target of a workspace switch: THIS page's query with `workspace` swapped,
// never a query rebuilt from the fields we happen to remember (t445).
//
// A switch is a full page load, and the shim reads its connection params at
// module-eval — so any param dropped here is dropped for the rest of the tab's
// life. Two ride along that a rebuild silently lost: `via=tunnel`, which is the
// ONLY thing telling the page it is being viewed through a tunnel rather than on
// the box (lose it and every box-loopback link opens on the viewer's machine
// again — the t445 defect, now intermittent because it takes a workspace switch
// to trigger), and `wirescope=<port>`, t443's forward, whose loss silently
// downgrades dashboard links back to suppressed.
//
// Carrying the whole query forward is what makes that class of loss impossible
// rather than merely fixed twice: a param added later needs no edit here.
function navQuery(id) {
  try {
    const p = new URLSearchParams(location.search);
    p.set('workspace', id);
    return `?${p.toString()}`;
  } catch { return `?workspace=${encodeURIComponent(id)}`; }
}

function submenuLeft({ parentLeft, parentRight, width, viewportWidth }) {
  const preferred = Math.round(parentRight - 3);
  if (!width || !viewportWidth) return preferred;
  if (preferred + width <= viewportWidth - 4) return preferred;
  const flipped = Math.round(parentLeft - width + 3);
  if (flipped >= 4) return flipped;
  return Math.max(4, viewportWidth - width - 4);
}

const keepFocus = (e) => { e.preventDefault(); };

function injectStyle() {
  const el = document.createElement('style');
  el.textContent = STYLE;
  document.head.appendChild(el);
}

function mount(shim) {
  injectStyle();

  const openWorkspace = (id, hash = '') => openInNewTab(window, location, `${navQuery(id)}${hash}`);
  // Mint the workspace ENGINE-side (workspace:new persists the record and returns
  // its id) — a client-side id mint would be a phantom absent
  // from workspaces.json (missing from the switcher, gone at relaunch).
  const newWorkspace = async () => {
    try {
      const api = (typeof window !== 'undefined' && window.api) || {};
      await newWorkspaceInNewTab({ win: window, loc: location, api, addressOf: navQuery });
    } catch (err) { console.error('menubar newWorkspace', err); }
  };
  const api = (typeof window !== 'undefined' && window.api) || {};
  const ctx = {
    emit: (ch, ...a) => shim.emit(ch, ...a),
    invoke: (ch, args) => shim.invoke(ch, args),
    openWorkspace,
    newWorkspace,
    api,
    edit: editCommand,
    find: () => document.dispatchEvent(new Event('clodex-find')),
    reload: () => location.reload(),
    logFile: () => (shim.logFile ? shim.logFile() : null),
    openNodeFile: (filePath, opts) => window.__CLODEX_OPEN_NODE_FILE__(filePath, opts),
    getTheme: () => { try { return localStorage.getItem('clodex-theme'); } catch { return null; } },
    // Plugin state rides the frozen five-row transport (api-contract.js:284-287),
    // which the browser inherits free — no new wire surface for this menu.
    pluginStatus: async () => {
      if (!api.pluginInvoke) return null;
      try { return await api.pluginInvoke('_host', 'plugins.status'); } catch { return null; }
    },
    pluginUpdates: async () => {
      if (!api.pluginInvoke) return 0;
      try {
        const r = await api.pluginInvoke('_host', 'plugins.updatesAvailable');
        return r && r.ok === true && Array.isArray(r.updates) ? r.updates.length : 0;
      } catch { return 0; }
    },
    // The Teams menu's two reads (t288), both already on the contract — the
    // browser inherits them free, no new wire surface for this menu either.
    teamNames: async () => {
      if (!api.teamNames) return null;
      try { return await api.teamNames(); } catch { return null; }
    },
    teamGet: async (name) => {
      if (!api.teamGet) return null;
      try { return await api.teamGet(name); } catch { return null; }
    },
    teamDeleteCheck: (name) => api.teamDeleteCheck(name),
    teamDelete: (name) => api.teamDelete(name),
    messageBox: (opts) => shim.messageBox(opts),
  };
  const menus = buildMenus(ctx);

  const main = document.getElementById('main');
  if (main && main.classList) main.classList.add('has-web-menubar');
  if (document.body && document.body.classList) document.body.classList.add('web-frontend');

  const bar = document.createElement('div');
  bar.id = 'clx-menubar';

  let state = null; // { top, drop, subs: [] } while a top menu is open
  const closeAll = () => {
    if (!state) return;
    if (state.top.classList) state.top.classList.remove('open');
    state.drop.remove();
    clearSubs();
    state = null;
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onDocDown = (e) => {
    if (!state) return;
    if (bar.contains(e.target) || state.drop.contains(e.target) || state.subs.some((s) => s.contains(e.target))) return;
    closeAll();
  };
  const onKey = (e) => { if (e.key === 'Escape') closeAll(); };

  const clampX = (drop) => {
    const r = drop.getBoundingClientRect();
    if (r.width && r.right > window.innerWidth - 4) drop.style.left = `${Math.max(4, window.innerWidth - r.width - 4)}px`;
  };
  const clearSubsFrom = (depth) => {
    if (!state) return;
    const keep = Math.max(0, depth - 1);
    for (const s of state.subs.slice(keep)) s.remove();
    state.subs.length = keep;
  };
  const clearSubs = () => clearSubsFrom(1);
  const placeSub = (drop, parentRect) => {
    const r = drop.getBoundingClientRect();
    drop.style.left = `${submenuLeft({
      parentLeft: parentRect.left,
      parentRight: parentRect.right,
      width: r.width,
      viewportWidth: window.innerWidth,
    })}px`;
  };

  const openSub = (anchor, row, depth) => {
    clearSubsFrom(depth);
    const drop = document.createElement('div');
    drop.className = 'clx-mb-drop';
    drop.addEventListener('mousedown', keepFocus);
    const r = anchor.getBoundingClientRect();
    drop.style.left = `${Math.round(r.right - 3)}px`;
    drop.style.top = `${Math.round(r.top - 5)}px`;
    document.body.appendChild(drop);
    state.subs[depth - 1] = drop;
    Promise.resolve().then(() => row.submenu()).then((rows) => {
      if (!state || state.subs[depth - 1] !== drop) return;
      renderRows(drop, rows, depth);
      placeSub(drop, r);
    }).catch((err) => console.error('menubar submenu', row.label, err));
  };

  function renderRows(container, rows, depth) {
    for (const row of (rows || [])) {
      if (row.sep) { const s = document.createElement('div'); s.className = 'clx-mb-sep'; container.appendChild(s); continue; }
      if (row.head) { const h = document.createElement('div'); h.className = 'clx-mb-head'; h.textContent = row.head; container.appendChild(h); continue; }
      const el = document.createElement('div');
      el.className = 'clx-mb-item';
      if (row.disabled) el.dataset.disabled = '1';
      const label = document.createElement('span');
      label.className = 'clx-mb-label';
      label.textContent = row.label;
      el.appendChild(label);
      if (row.submenu) {
        const arr = document.createElement('span');
        arr.className = 'clx-sub-arrow';
        arr.textContent = '▸';
        el.appendChild(arr);
        if (!row.disabled) el.addEventListener('mouseenter', () => openSub(el, row, depth + 1));
      } else {
        if (row.accel) { const a = document.createElement('span'); a.className = 'clx-accel'; a.textContent = row.accel; el.appendChild(a); }
        el.addEventListener('mouseenter', () => clearSubsFrom(depth + 1));
        if (!row.disabled) el.addEventListener('mouseup', () => { closeAll(); try { row.run && row.run(); } catch (err) { console.error('menubar action', row.label, err); } });
      }
      container.appendChild(el);
    }
  }

  const openMenu = (topEl, menu) => {
    const wasOpen = !!state && state.top === topEl;
    closeAll();
    if (wasOpen) return; // clicking the open menu's title toggles it shut
    if (topEl.classList) topEl.classList.add('open');
    const drop = document.createElement('div');
    drop.className = 'clx-mb-drop';
    drop.addEventListener('mousedown', keepFocus);
    const r = topEl.getBoundingClientRect();
    drop.style.left = `${Math.round(r.left)}px`;
    drop.style.top = `${Math.round(r.bottom + 2)}px`;
    document.body.appendChild(drop);
    state = { top: topEl, drop, subs: [] };
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    Promise.resolve().then(() => menu.items()).then((rows) => {
      if (!state || state.drop !== drop) return;
      renderRows(drop, rows, 0);
      clampX(drop);
    }).catch((err) => console.error('menubar items', menu.label, err));
  };

  const makeTop = (menu) => {
    const top = document.createElement('div');
    top.className = 'clx-top';
    top.textContent = menu.label;
    top.addEventListener('mousedown', (e) => { if (e.preventDefault) e.preventDefault(); openMenu(top, menu); });
    // Hover-follow once a menu is open, matching a native menu bar.
    top.addEventListener('mouseenter', () => { if (state && state.top !== top) openMenu(top, menu); });
    return top;
  };

  for (const menu of menus) bar.appendChild(makeTop(menu));

  const chords = chordRows(ctx);
  document.addEventListener('clodex-menu-chord', (e) => {
    closeAll();
    chords[e.detail].run();
  });

  (main || document.body).appendChild(bar);

  // ── Plugins: inserted asynchronously, and removed again ────────────────────
  // The null rule is enforced HERE, on every evaluation, not once at mount: a
  // plugin removed by a re-scan must take the menu with it, or the bar keeps a
  // top-level label for a feature that is no longer there. Re-runs on the
  // engine's plugin-state broadcast — the same signal the renderer's own plugin
  // teardown listens to — so enable/disable/rescan all reach it by one path.
  let pluginsTop = null;
  const refreshPluginsTop = async () => {
    const menu = await pluginsTopMenu(ctx);
    if (pluginsTop) { if (state && state.top === pluginsTop) closeAll(); pluginsTop.remove(); pluginsTop = null; }
    if (!menu) return;
    pluginsTop = makeTop(menu);
    // Between View and Teams, matching the desktop's template order. insertBefore
    // rather than append because the menus after it are built before we know
    // whether there are plugins at all; falling back to append keeps the menu
    // reachable if the anchor is ever missing, rather than dropping it silently.
    const anchor = bar.children && Array.prototype.find.call(bar.children, (c) => c.textContent === 'Teams' || c.textContent === 'Window');
    if (anchor && bar.insertBefore) bar.insertBefore(pluginsTop, anchor);
    else bar.appendChild(pluginsTop);
  };
  refreshPluginsTop();
  if (api.onPluginEvent) {
    api.onPluginEvent((pluginId, topic) => {
      if (pluginId === '_host' && topic === 'plugin-state') refreshPluginsTop();
    });
  }
}

module.exports = {
  mount, buildMenus, buildLibraryMenu, buildPluginsMenu, buildTeamsMenu,
  categoryRows, navQuery, submenuLeft, BAR_H, FOLD_AT, THEMES,
};
