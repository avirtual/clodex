// app-menus.js — the tray icon + application menu builders, extracted verbatim
// from main.js (M5). createAppMenus(deps) returns the builder/refresher fns;
// main.js destructures them so its ~30 existing call sites stay byte-identical.
//
// Electron-heavy BY DESIGN: unlike the M3/M4 modules there is no electron-free
// goal here — this file legitimately requires('electron') for Menu/Tray/etc.
// The move is pure relocation; the only body changes are the store/singleton
// getter seams (manager, peerManager, updateInfo, uiSettings, workspaces,
// agentLibrary, skillLibrary) — each is `let`/`const` in main.js and either
// TDZ-bound or whenReady-assigned when createAppMenus is called, so they cross
// as lazy getters (a captured value would be undefined / throw TDZ). Everything
// else (DEFAULT_WORKSPACE_ID, THEME_KEYS, path, and the hoisted functions
// checkForUpdate/confirmRestartClodex/createWindow) is stable and value-injected.
//
// The tray/refresh timer state (tray, trayRefreshTimer, appMenuRefreshTimer)
// moves into the factory closure — same module-private lifetime it had before.

const { app, BrowserWindow, Menu, Tray, dialog, shell, nativeImage } = require('electron');
const os = require('os');
const fs = require('fs');
const { categoryMenu } = require('./library-menu-shape');
const { menuRows: testBoxMenuRows, nextQuietAt: testBoxQuietAt } = require('./suite-activity-view');

const CLODEX_REPO_URL = 'https://github.com/avirtual/clodex';
const CLODEX_PLUGINS_REPO_URL = 'https://github.com/avirtual/clodex-plugins';

// The Delete Workspace… confirm copy, shared by the tray menu and the Window
// menu because both fire the same teardown (F005). It takes BOTH populations:
// `running` (the live map) and `saved` (the workspace's archived /
// saved-but-not-running records, which the live map cannot see). The old copy
// counted only the first, so a workspace holding ten archived conversations and
// nothing running read "This removes the empty workspace record" — the exact
// case where the deletion costs the most. Saved seats are deleted, not
// preserved: their transcripts stay on disk, and dropping the record is what
// makes them adoptable again through Discover Sessions… (discovery excludes
// tracked sessionIds, and the record is what makes an id tracked).
// The workspace-row suffix in the Window menu, counting BOTH populations for
// the same reason the confirm copy does: a workspace holding only archived
// seats read as bare (no suffix at all), then its delete dialog warned about
// losing them. The two numbers are disjoint by construction —
// savedForWorkspace excludes anything in the live map — so they sum.
function workspaceCountSuffix(running, saved) {
  const total = running + saved;
  if (total === 0) return '';
  const s = total === 1 ? '' : 's';
  // Only the running count needs qualifying, and only when it is not the whole
  // story: "3 sessions (1 running)" tells the operator which ones a click reaches.
  return saved > 0 && running > 0
    ? ` — ${total} session${s} (${running} running)`
    : ` — ${total} session${s}`;
}

function worktreeClause(trees) {
  if (!trees) return '';
  return ` ${trees === 1 ? '1 of them is a ticket worktree' : `${trees} of them are ticket worktrees`}: one without uncommitted work is removed from disk; `
    + 'one with uncommitted work, or that cannot be inspected, is kept, its seat archived in the default workspace, and listed afterwards.';
}

function deleteWorkspaceDetail(running, saved, trees = 0) {
  return deleteWorkspaceSessions(running, saved) + worktreeClause(trees);
}

function deleteWorkspaceSessions(running, saved) {
  const s = (n) => (n === 1 ? '' : 's');
  if (running > 0 && saved > 0) {
    return `This will kill ${running} running session${s(running)} and delete ${saved} archived or saved session${s(saved)}, `
      + 'then remove the workspace. Transcripts stay on disk — recent ones can be re-adopted with Discover Sessions….';
  }
  if (saved > 0) {
    return `This workspace is not empty: it holds ${saved} archived or saved session${s(saved)}, which this deletes along with `
      + 'the workspace record. Transcripts stay on disk — recent ones can be re-adopted with Discover Sessions….';
  }
  if (running > 0) {
    return `This will kill ${running} running session${s(running)} and remove the workspace. `
      + 'Conversation transcripts on disk are preserved and can be resumed in a new workspace.';
  }
  return 'This removes the empty workspace record. No sessions will be affected.';
}

function keptWorktreesMessage(kept) {
  const list = kept.map((k) => `${k.name} (${k.path}${k.why ? `: ${k.why}` : ''})`).join(', ');
  return `${kept.length} worktree(s) were kept and their seats stay archived: ${list}`;
}

function showKeptWorktrees(kept) {
  if (!kept || !kept.length) return;
  dialog.showMessageBox({ type: 'warning', buttons: ['OK'], message: keptWorktreesMessage(kept) }).catch(() => {});
}

function tildePath(p) {
  const home = os.homedir();
  return home && p.startsWith(home + '/') ? `~${p.slice(home.length)}` : p;
}

function deleteTeamDetail(dir, check) {
  if (!check.loaded) {
    return `The manifest under ${tildePath(dir)} does not load (${check.error}), so seats and tickets cannot be checked. `
      + (check.sandboxed
        ? `Removes the directory, stops and removes box ${check.boxId}, its state under ~/.clodex/boxes/${check.boxId}/ and its peer entry.`
        : 'Removes the directory; nothing else is touched.');
  }
  if (check.sandboxed && !check.raised) {
    return `Removes ${tildePath(dir)} (the pointer manifest), stops and removes box ${check.boxId}, `
      + `its state under ~/.clodex/boxes/${check.boxId}/ (every seat that lived in the box, their session `
      + "records, messages and the team's ticket history) and its peer entry. "
      + `Keeps: the project at ${check.root}.`;
  }
  const base = `Removes ${tildePath(dir)} (its manifest, prompts and templates). Keeps: the project at ${check.root}, `
    + "its ticket history and task artifacts under ~/.clodex/projects, and every seat's session record";
  const box = check.sandboxed
    ? ` Also stops and removes box ${check.boxId}, its state under ~/.clodex/boxes/${check.boxId}/ and its peer entry.`
    : '';
  if (!check.saved) return `${base}.${box}`;
  return check.saved === 1
    ? `${base} — 1 saved seat on this team becomes a plain session.${box}`
    : `${base} — ${check.saved} saved seats on this team become plain sessions.${box}`;
}

function teamInUseDetail(check) {
  const parts = [];
  if (check.seats.length) parts.push(`Live seats: ${check.seats.join(', ')}.`);
  if (check.tickets.length) parts.push(`In-flight tickets: ${check.tickets.join(', ')}.`);
  const fix = check.seats.length && check.tickets.length
    ? 'Retire the seats and accept or cancel the tickets, then delete.'
    : (check.seats.length ? 'Retire the seats, then delete.' : 'Accept or cancel the tickets, then delete.');
  parts.push(fix);
  return parts.join(' ');
}

function createAppMenus(deps) {
  const {
    // value deps
    DEFAULT_WORKSPACE_ID, LOG_FILE, THEME_KEYS, path,
    checkForUpdate, confirmRestartClodex, createWindow,
    // getter deps (TDZ / whenReady-assigned when this factory runs)
    getManager, getPeerManager, getSandboxManager, getSuiteActivity, refreshSuiteActivity, getUpdateInfo,
    getUiSettings, getWorkspaces, getAgentLibrary, getSkillLibrary, getEnvScopes,
    getPromptLibrary, getTemplates, getExecLibrary, getMcpLibrary, getPluginUpdates, getHelpCorpus,
    // The plugin host (T5) — null under CLODEX_PLUGINS=0 or a failed
    // construction, in which case the Plugins menu is absent rather than empty.
    getPluginHost,
    getTeams,
    listAllTemplates, listAllPrompts,
  } = deps;

  let tray = null;

  function sendWhenReady(win, fresh, ch, ...a) {
    if (fresh) win.webContents.once('did-finish-load', () => win.webContents.send(ch, ...a));
    else win.webContents.send(ch, ...a);
  }

  function revealSession(name) {
    const s = getManager().sessions.get(name);
    if (!s) return { ok: false, error: `no session named ${name}` };
    let win = getManager().windowForWorkspace(s.workspaceId);
    const fresh = !win;
    if (fresh) {
      getWorkspaces().setView(s.workspaceId, { activeSession: name });
      win = createWindow(s.workspaceId);
    }
    if (!win) return { ok: false, error: 'no window for that workspace' };
    win.show();
    win.focus();
    sendWhenReady(win, fresh, 'request-switch-session', name);
    return { ok: true };
  }

  function buildTrayMenu() {
    const sessions = getManager().list();
    const wsList = getWorkspaces().list();
    const template = [];

    // Show all windows
    if (getManager().allLiveWindows().length === 0) {
      template.push({
        label: 'Show Clodex',
        click: () => createWindow(DEFAULT_WORKSPACE_ID),
      });
    } else {
      template.push({
        label: 'Show Clodex',
        click: () => {
          for (const w of getManager().allLiveWindows()) {
            if (w.isMinimized()) w.restore();
            w.show();
          }
          const focused = getManager().allLiveWindows()[0];
          if (focused) focused.focus();
        },
      });
    }
    template.push({ type: 'separator' });

    // Sessions grouped by workspace
    if (sessions.length > 0) {
      const byWs = new Map();
      for (const s of sessions) {
        if (!byWs.has(s.workspaceId)) byWs.set(s.workspaceId, []);
        byWs.get(s.workspaceId).push(s);
      }
      for (const [wsId, list] of byWs) {
        const ws = wsList.find(w => w.id === wsId);
        const wsName = ws ? (ws.name || 'Workspace') : 'Workspace';
        template.push({ label: wsName, enabled: false });
        for (const s of list) {
          // Native menus can't color text without per-item images, so the
          // state rides the glyph: ! blocked on the human · ● mid-turn ·
          // ○ parked at its prompt. Bash sessions have no turn concept.
          const indicator = s.type === 'bash' ? '•'
            : s.attention ? '!'
            : s.activity === 'thinking' ? '●' : '○';
          template.push({
            label: `  ${indicator} ${s.name} (${s.type})`,
            click: () => revealSession(s.name),
          });
        }
        template.push({ type: 'separator' });
      }
    } else {
      template.push({ label: '(no sessions)', enabled: false });
      template.push({ type: 'separator' });
    }

    template.push({
      label: 'New Session…',
      click: () => {
        let win = BrowserWindow.getFocusedWindow() || getManager().allLiveWindows()[0];
        const fresh = !win;
        if (fresh) win = createWindow(DEFAULT_WORKSPACE_ID);
        win.show();
        win.focus();
        sendWhenReady(win, fresh, 'request-open-new-dialog');
      },
    });
    template.push({
      label: 'Discover Sessions…',
      click: () => {
        let win = BrowserWindow.getFocusedWindow() || getManager().allLiveWindows()[0];
        const fresh = !win;
        if (fresh) win = createWindow(DEFAULT_WORKSPACE_ID);
        win.show();
        win.focus();
        sendWhenReady(win, fresh, 'request-open-discovery');
      },
    });
    template.push({
      label: 'New Workspace',
      accelerator: 'Shift+Cmd+N',
      click: () => {
        const id = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        createWindow(id);
        refreshAppMenu();
        refreshTrayMenu();
      },
    });

    // Recent Workspaces — all of them, open or closed, sorted by recency.
    // Each is a submenu with Open/Rename/Delete so users can manage them
    // without needing to open a window first.
    const recent = getWorkspaces().sortedByRecent();
    if (recent.length > 0) {
      template.push({
        label: 'Recent Workspaces',
        submenu: recent.map(ws => {
          const isOpen = !!getManager().windowForWorkspace(ws.id);
          const indicator = isOpen ? '●' : '○';
          const wsSessions = sessions.filter(s => s.workspaceId === ws.id).length;
          const suffix = workspaceCountSuffix(wsSessions, getManager().savedForWorkspace(ws.id).length);
          return {
            label: `${indicator}  ${ws.name || ws.id}${suffix}`,
            submenu: [
              {
                label: isOpen ? 'Focus Window' : 'Open',
                click: () => {
                  const win = getManager().windowForWorkspace(ws.id);
                  if (win) { win.show(); win.focus(); }
                  else createWindow(ws.id);
                },
              },
              {
                label: 'Rename…',
                click: () => {
                  let win = getManager().windowForWorkspace(ws.id);
                  const fresh = !win;
                  if (fresh) win = createWindow(ws.id);
                  win.show();
                  win.focus();
                  sendWhenReady(win, fresh, 'request-rename-workspace');
                },
              },
              { type: 'separator' },
              {
                label: 'Delete Workspace…',
                click: async () => {
                  // BOTH counted at CLICK time, not with the menu template: a
                  // tray menu can sit built for minutes, and these are the
                  // numbers that decide whether the dialog calls a total loss
                  // "empty". The label above may legitimately be stale; the
                  // sentence above a destructive button may not.
                  const wsSaved = getManager().savedForWorkspace(ws.id).length;
                  const wsRunning = getManager().listForWorkspace(ws.id).length;
                  const result = await dialog.showMessageBox({
                    type: 'warning',
                    buttons: ['Delete', 'Cancel'],
                    defaultId: 1,
                    cancelId: 1,
                    message: `Delete workspace "${ws.name || ws.id}"?`,
                    detail: deleteWorkspaceDetail(wsRunning, wsSaved, getManager().worktreeCountForWorkspace(ws.id)),
                  });
                  if (result.response !== 0) return;
                  const { kept } = await getManager().purgeWorkspace(ws.id);
                  getWorkspaces().remove(ws.id);
                  showKeptWorktrees(kept);
                  // Clean this workspace's env-scope entry so no secret husk survives
                  // the workspace it belonged to (T46). Best-effort.
                  try { getEnvScopes && getEnvScopes() && getEnvScopes().removeWorkspace(ws.id); } catch {}
                  const win = getManager().windowForWorkspace(ws.id);
                  if (win) win.close();
                  refreshAppMenu();
                  refreshTrayMenu();
                },
              },
            ],
          };
        }),
      });
    }

    if (getUpdateInfo()) {
      template.push({ type: 'separator' });
      template.push({
        label: `Update to v${getUpdateInfo().version}`,
        click: () => shell.openExternal(getUpdateInfo().url),
      });
    }

    template.push({ type: 'separator' });
    template.push({ label: 'Check for Updates…', click: () => checkForUpdate(false) });
    template.push({ label: 'Restart Clodex…', click: () => { confirmRestartClodex(); } });
    template.push({ label: 'Quit Clodex', role: 'quit' });
    return Menu.buildFromTemplate(template);
  }

  function initTray() {
    const iconPath = path.join(__dirname, 'build', 'tray-iconTemplate.png');
    const img = nativeImage.createFromPath(iconPath);
    img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Clodex');
    tray.setContextMenu(buildTrayMenu());
  }

  function refreshTrayMenu() {
    if (tray) tray.setContextMenu(buildTrayMenu());
  }

  // Activity/attention transitions want the tray's state glyphs fresh, but they
  // fire on every turn boundary — trailing-edge debounce so a burst of
  // transitions costs one rebuild. (macOS snapshots an already-open tray menu,
  // so a rebuild never yanks it out from under the user.)
  let trayRefreshTimer = null;
  function scheduleTrayRefresh() {
    if (trayRefreshTimer || !tray) return;
    trayRefreshTimer = setTimeout(() => {
      trayRefreshTimer = null;
      refreshTrayMenu();
    }, 500);
  }

  // ---------------------------------------------------------------------------
  // Application menu (File > New Window, etc.)
  // ---------------------------------------------------------------------------

  function buildLibraryMenu() {
    const truncate = (label) => (label.length > 60 ? label.slice(0, 57) + '…' : label);
    const listOf = (getter) => {
      try { const s = getter && getter(); return (s && s.list()) || []; } catch { return []; }
    };
    let bundles = [];
    try {
      const host = getPluginHost ? getPluginHost() : null;
      if (host && typeof host.bundles === 'function') bundles = host.bundles() || [];
    } catch { bundles = []; }

    const teamCategories = (rows, rowFor) => [...new Set(rows.map((r) => r.team))]
      .map((team) => ({ label: `Team ${team}`, rows: rows.filter((r) => r.team === team).map(rowFor) }));

    const tail = (channel, newLabel, accelerator, manageLabel) => [
      { type: 'separator' },
      { label: newLabel, ...(accelerator ? { accelerator } : {}), click: () => sendToFocused(channel, ':new') },
      { label: manageLabel, click: () => sendToFocused(channel, null) },
    ];

    const kindMenu = ({ channel, library, teams = [], empty, pluginEntries, newLabel, accelerator, manageLabel }) => {
      const items = categoryMenu([
        { label: 'Library', rows: library },
        ...teams,
        ...bundles.map((b) => ({ label: b.name || b.id, rows: pluginEntries(b) })),
      ], { empty });
      items.push(...tail(channel, newLabel, accelerator, manageLabel));
      return items;
    };
    const described = (e) => truncate(e.description ? `${e.name}  —  ${e.description}` : e.name);
    const bundleItem = (channel, b, name) => ({
      label: truncate(name),
      click: () => sendToFocused(channel, { plugin: b.id, name }),
    });

    const allTemplates = () => {
      try { return (listAllTemplates ? listAllTemplates() : listOf(getTemplates)) || []; } catch { return []; }
    };
    const allPrompts = () => {
      try { return (listAllPrompts ? listAllPrompts() : listOf(getPromptLibrary)) || []; } catch { return []; }
    };

    const promptRowsOf = (rows, kind, click) => (rows || [])
      .filter((p) => p && p.kind === kind)
      .map((p) => ({ label: truncate(p.name), click: () => click(p) }));

    const promptsMenu = () => {
      const channel = 'request-open-prompts-drawer';
      const rows = allPrompts();
      const libraryRows = rows.filter((p) => p && !p.team);
      const teamRows = rows.filter((p) => p && p.team);
      const kindSubmenu = (kind) => categoryMenu([
        { label: 'Library', rows: promptRowsOf(libraryRows, kind, (p) => sendToFocused(channel, { kind, name: p.name })) },
        ...bundles.map((b) => ({
          label: b.name || b.id,
          rows: promptRowsOf(b.prompts, kind, (p) => sendToFocused(channel, { plugin: b.id, kind, name: p.name })),
        })),
      ], { empty: `(no library ${kind} prompts)` });
      const teamsSubmenu = () => {
        const cats = teamCategories(teamRows, (p) => ({
          label: `${truncate(p.name)}  —  ${p.kind}`,
          click: () => sendToFocused(channel, { team: p.team, kind: p.kind, name: p.name }),
        }));
        const items = categoryMenu(cats, { empty: '(no team prompts)' });
        const folded = items.length > 0 && Boolean(items[0].submenu);
        return (cats.length && !folded)
          ? [{ label: cats[0].label, enabled: false }, ...items]
          : items;
      };
      const items = [
        { label: 'System', submenu: kindSubmenu('system') },
        { label: 'Append', submenu: kindSubmenu('append') },
        { label: 'Teams', submenu: teamsSubmenu() },
      ];
      items.push(...tail(channel, 'New Prompt…', null, 'Manage Prompts…'));
      return items;
    };

    const templatesMenu = () => {
      const channel = 'request-open-templates-drawer';
      const rows = allTemplates().filter((t) => t && !t.plugin);
      return kindMenu({
        channel,
        library: rows.filter((t) => !t.team).map((t) => ({
          label: truncate(t.name),
          click: () => sendToFocused(channel, t.id || t.name),
        })),
        teams: teamCategories(rows.filter((t) => t.team), (t) => ({
          label: truncate(t.name),
          click: () => sendToFocused(channel, { team: t.team, name: t.name }),
        })),
        empty: '(no templates in library)',
        pluginEntries: (b) => (b.templates || []).map((t) => bundleItem(channel, b, t.name)),
        newLabel: 'New Template…',
        manageLabel: 'Manage Templates…',
      });
    };

    return {
      label: 'Library',
      submenu: [
        {
          label: 'Prompts',
          submenu: promptsMenu(),
        },
        {
          label: 'Templates',
          submenu: templatesMenu(),
        },
        {
          label: 'Agents',
          submenu: kindMenu({
            channel: 'request-open-agents-drawer',
            library: listOf(getAgentLibrary).map((a) => ({
              label: described(a),
              click: () => sendToFocused('request-open-agents-drawer', a.name),
            })),
            empty: '(no agents in library)',
            pluginEntries: (b) => (b.agents || []).map((a) => bundleItem('request-open-agents-drawer', b, a.name)),
            newLabel: 'New Agent…',
            accelerator: 'CmdOrCtrl+Shift+A',
            manageLabel: 'Manage Agent Types…',
          }),
        },
        {
          label: 'Skills',
          submenu: kindMenu({
            channel: 'request-open-skills-drawer',
            library: listOf(getSkillLibrary).map((sk) => ({
              label: described(sk),
              click: () => sendToFocused('request-open-skills-drawer', sk.name),
            })),
            empty: '(no skills in library)',
            pluginEntries: (b) => (b.skills || []).map((sk) => bundleItem('request-open-skills-drawer', b, sk.name)),
            newLabel: 'New Skill…',
            accelerator: 'CmdOrCtrl+Shift+S',
            manageLabel: 'Manage Skills…',
          }),
        },
        {
          label: 'Exec Commands',
          submenu: kindMenu({
            channel: 'request-open-exec-drawer',
            library: listOf(getExecLibrary).map((c) => ({
              label: truncate(c.name),
              click: () => sendToFocused('request-open-exec-drawer', c.name),
            })),
            empty: '(no exec commands in library)',
            pluginEntries: () => [],
            newLabel: 'New Exec Command…',
            manageLabel: 'Manage Exec Commands…',
          }),
        },
        {
          label: 'MCP Servers',
          submenu: kindMenu({
            channel: 'request-open-mcp-drawer',
            library: listOf(getMcpLibrary).map((m) => ({
              label: truncate(m.name),
              click: () => sendToFocused('request-open-mcp-drawer', m.name),
            })),
            empty: '(no MCP servers in library)',
            pluginEntries: () => [],
            newLabel: 'New MCP Server…',
            manageLabel: 'Manage MCP Servers…',
          }),
        },
        { type: 'separator' },
        {
          label: 'Requests…',
          click: () => sendToFocused('request-open-inbox-drawer'),
        },
      ],
    };
  }

  // The top-level Plugins menu. Returns null when
  // there is nothing to show, and the caller then splices NOTHING into the
  // template — an empty "Plugins" menu is worse than no menu, because it looks
  // like a broken feature rather than an absent one. Two ways to get null:
  // CLODEX_PLUGINS=0 (no host at all) and an install with no plugins on disk.
  //
  // WHY THIS CAN BE A MENU AT ALL. Enable/disable state is ENGINE-side — the
  // loader's enabled set and quarantine record, both read through the host
  // object main.js already holds. So the main process can answer "is this plugin
  // on?" with no renderer round trip, which is exactly what a synchronously-built
  // Menu template needs. (Contrast the View menu's absent "Workbench…" item: a
  // plugin's SURFACES are renderer-side and the main process genuinely cannot
  // see them.)
  function buildPluginsMenu() {
    const host = getPluginHost ? getPluginHost() : null;
    if (!host || typeof host.status !== 'function') return null;
    let plugins = [];
    let problems = [];
    try {
      const st = host.status() || {};
      plugins = st.plugins || [];
      problems = st.problems || [];
    } catch { return null; }
    if (!plugins.length && !problems.length) return null;

    const submenu = plugins.map((p) => ({
      // The checkbox shows the user's INTENT, never the quarantine shadow —
      // keeping those two separate is the whole point of the fail-safe design
      // (a quarantine must not silently rewrite what the user asked for).
      // Quarantine is a THIRD state a native checkbox cannot express, so it goes
      // in the label: ticked + "held back" reads correctly, where an unticked
      // box would be a lie about the user's choice.
      label: p.quarantined
        ? `${p.name || p.id} — held back after ${p.failCount || 0} failed launches`
        : (p.name || p.id),
      type: 'checkbox',
      checked: !!p.enabled,
      click: () => {
        // Route through the SAME setEnabled the dialog's checkbox uses, so the
        // every-window plugin-state broadcast tears down renderer halves for us.
        // Enabling clears the quarantine strike first, which makes clicking a
        // held-back plugin a retry with no second code path.
        try { host.setEnabled(p.id, !p.enabled); } catch {}
        scheduleAppMenuRefresh();
      },
    }));
    // A directory that looks like a plugin but was refused (bad manifest, id/dir
    // mismatch). No toggle: there is no id to key one by when the manifest is
    // what is broken. Listed so it is not silently invisible.
    for (const pr of problems) {
      submenu.push({ label: `${pr.dir} — not loaded`, enabled: false });
    }
    let updates = 0;
    try { updates = ((getPluginUpdates && getPluginUpdates()) || []).length; } catch { updates = 0; }
    submenu.push(
      { type: 'separator' },
      {
        label: updates ? `Manage Plugins… (${updates} update${updates === 1 ? '' : 's'})` : 'Manage Plugins…',
        click: () => sendToFocused('request-open-plugins-dialog'),
      }
    );
    return { label: 'Plugins', submenu };
  }

  // The top-level Teams menu (t288). Structurally the Plugins menu above, with
  // ONE deliberate inversion: it never returns null. A box with zero teams must
  // still show it, because "Create Team…" is the only route to the first team —
  // teams are otherwise reachable only by right-clicking a sidebar group header
  // that exists solely in the 'project' grouping mode. The plugins menu can hide
  // because a packaged build always ships plugins/workbench; that hole is masked
  // by luck (renderer/web/menubar.js documents it), and copying it here would
  // make an empty box a dead end.
  function buildTeamsMenu() {
    const teams = getTeams ? getTeams() : null;
    let names = [];
    try { names = (teams && teams.listTeams()) || []; } catch { names = []; }
    const submenu = [];
    for (const name of names) {
      // A team whose manifest will not load is LISTED, disabled — mirroring the
      // plugins menu's `problems` rows. Omitting it would make a broken team
      // invisible in the one surface that is supposed to enumerate teams, and
      // resolveTeam already skips it, so nothing else would ever mention it.
      let m = null;
      try { m = teams.loadManifest(name); } catch {}
      if (!m) submenu.push({ label: `${name} — not loaded`, enabled: false });
      else if (m.sandboxed) submenu.push(sandboxedTeamRow(name, m.dir));
      else submenu.push({ label: name, click: () => sendToFocused('request-open-team-roles', name) });
    }
    if (!names.length) submenu.push({ label: '(no teams)', enabled: false });
    submenu.push(
      { type: 'separator' },
      { label: 'Create Team…', click: () => sendToFocused('request-open-team-create') },
      buildDeleteTeamRow(teams, names)
    );
    return { label: 'Teams', submenu };
  }

  function sandboxedTeamWebUrl(dir) {
    if (!dir) return null;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, 'sandbox.json'), 'utf-8'));
      const url = (rec && typeof rec.webUrl === 'string' && rec.webUrl) || null;
      if (!url) return null;
      const tok = rec && typeof rec.webToken === 'string' && rec.webToken;
      return tok ? `${url}?token=${encodeURIComponent(tok)}` : url;
    } catch { return null; }
  }

  function sandboxedTeamRow(name, dir) {
    const label = `${name} — sandboxed`;
    const url = sandboxedTeamWebUrl(dir);
    if (!url) return { label, enabled: false };
    return { label, click: () => shell.openExternal(url) };
  }

  function buildDeleteTeamRow(teams, names) {
    if (!names.length) return { label: 'Delete Team…', enabled: false };
    const submenu = names.map((name) => {
      let ok = false;
      try { teams.loadManifest(name); ok = true; } catch {}
      return { label: ok ? name : `${name} — not loaded`, click: () => confirmDeleteTeam(teams, name) };
    });
    return { label: 'Delete Team…', submenu };
  }

  async function confirmDeleteTeam(teams, name) {
    const check = teams.deleteCheck(name);
    if (!check.ok) { dialog.showErrorBox('Delete team failed', check.error); return; }
    const dir = path.join(teams.teamsDir, name);
    if (check.loaded && (check.seats.length || check.tickets.length)) {
      await dialog.showMessageBox({
        type: 'error',
        buttons: ['OK'],
        message: `Team "${name}" is in use`,
        detail: teamInUseDetail(check),
      });
      return;
    }
    const result = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Delete team "${name}"?`,
      detail: deleteTeamDetail(dir, check),
    });
    if (result.response !== 0) return;
    const r = await teams.deleteTeam(name);
    if (!r.ok) { dialog.showErrorBox('Delete team failed', r.error); return; }
    if (r.box && r.box.downError) {
      await dialog.showMessageBox({
        type: 'warning',
        buttons: ['OK'],
        message: `Box ${r.box.id} did not stop cleanly`,
        detail: `${r.box.downError}. Its state under ~/.clodex/boxes/${r.box.id}/ was kept; run docker compose down there by hand.`,
      });
    }
    refreshAppMenu();
    refreshTrayMenu();
  }

  // Theme change from anywhere (View menu or a renderer's Preferences picker):
  // persist the canonical copy, refresh the menu radios, and push to every
  // window so all open workspaces retint together. exceptWc skips the renderer
  // that already applied it locally (the Preferences picker), avoiding a needless
  // re-apply round-trip.
  function setUiTheme(name, exceptWc) {
    if (!THEME_KEYS.includes(name)) return;
    getUiSettings().set({ theme: name });
    refreshAppMenu();
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed() || w.webContents === exceptWc) continue;
      w.webContents.send('set-theme', name);
    }
  }

  // View-menu zoom. Custom items rather than the zoomIn/zoomOut roles: a role
  // adjusts the webContents zoom with no hook to refit xterm or persist the
  // factor ('zoom-changed' only fires for gestures, not menu roles). Steps
  // mirror the roles' 0.5 zoomLevel increments (factor = 1.2^level), clamped
  // to ±3 (≈0.58×–1.73×). The nudge tells the renderer to refit the active
  // terminal to the new CSS-pixel geometry; the factor persists on the
  // workspace record (riding the same flow as bounds) and is re-applied on
  // window create. A focused non-workspace window (wirescope) still zooms but
  // persists nothing.
  function adjustZoom(deltaLevel) {
    const win = BrowserWindow.getFocusedWindow();
    if (!win || win.isDestroyed()) return;
    const wc = win.webContents;
    const level = deltaLevel == null
      ? 0
      : Math.max(-3, Math.min(3, wc.getZoomLevel() + deltaLevel));
    wc.setZoomLevel(level);
    const wsId = getManager().workspaceForWindow(win);
    if (wsId) getWorkspaces().setZoomFactor(wsId, wc.getZoomFactor());
    wc.send('zoom-nudge');
  }

  function helpSectionMenus() {
    let sections = [];
    try {
      const corpus = getHelpCorpus ? getHelpCorpus() : null;
      if (corpus) sections = (corpus.index() || {}).sections || [];
    } catch { sections = []; }
    return sections.map((section) => ({
      label: section.title,
      submenu: (section.pages || []).map((page) => ({
        label: page.title,
        click: () => sendToFocused('request-open-help', page.name),
      })),
    }));
  }

  let quietRefreshTimer = null;
  function armQuietRefresh(due, at) {
    if (quietRefreshTimer) clearTimeout(quietRefreshTimer);
    quietRefreshTimer = null;
    if (due == null) return;
    quietRefreshTimer = setTimeout(() => {
      quietRefreshTimer = null;
      if (typeof refreshSuiteActivity === 'function') refreshSuiteActivity();
      else refreshAppMenu();
    }, Math.max(0, due - at));
    if (typeof quietRefreshTimer.unref === 'function') quietRefreshTimer.unref();
  }

  function buildAppMenu() {
    armQuietRefresh(null, 0);
    const isMac = process.platform === 'darwin';
    // The stock About panel reads the .app bundle's Info.plist, so under `npm start`
    // (running inside Electron's own bundle) it reports Electron's version instead of
    // ours. setAboutPanelOptions overrides those fields at runtime either way.
    if (isMac) {
      app.setAboutPanelOptions({
        applicationName: 'Clodex',
        applicationVersion: app.getVersion(),
        version: `Electron ${process.versions.electron}`,
      });
    }
    const template = [
      ...(isMac ? [{
        label: app.getName(),
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          {
            label: 'Preferences…',
            accelerator: 'CmdOrCtrl+,',
            click: () => {
              const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
              if (win) win.webContents.send('request-open-preferences');
            },
          },
          { label: 'Check for Updates…', click: () => checkForUpdate(false) },
          { label: 'Restart Clodex…', click: () => { confirmRestartClodex(); } },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      }] : []),
      {
        label: 'File',
        submenu: [
          {
            label: 'New Workspace',
            accelerator: 'CmdOrCtrl+Shift+N',
            click: () => {
              const id = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
              createWindow(id);
              refreshAppMenu();
              refreshTrayMenu();
            },
          },
          {
            label: 'New Session…',
            accelerator: 'CmdOrCtrl+T',
            click: () => {
              const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
              if (win) win.webContents.send('request-open-new-dialog');
            },
          },
          {
            label: 'Discover Sessions…',
            click: () => {
              const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
              if (win) win.webContents.send('request-open-discovery');
            },
          },
          {
            label: 'Messages…',
            click: () => sendToFocused('request-open-messages'),
          },
          { type: 'separator' },
          {
            label: 'Rename Workspace…',
            click: () => {
              const win = BrowserWindow.getFocusedWindow();
              if (win) win.webContents.send('request-rename-workspace');
            },
          },
          { type: 'separator' },
          { role: 'close' },
        ],
      },
      buildLibraryMenu(),
      {
        // macOS wires Cmd+C/V/X/A through these roles via the responder chain —
        // the menu must stay present and visible or clipboard shortcuts break in
        // the terminal and dialog inputs. (Looks inapplicable, but it's load-bearing.)
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
      {
        label: 'View',
        submenu: [
          // No "Workbench…" item: the workbench is a plugin now and owns its
          // own entry point (a sidebar footer button it registers itself). A
          // core menu item here would be chrome that survives disabling the
          // plugin and opens nothing.
          //
          // Note this is NOT the same claim the Plugins menu below disproves.
          // That menu reads ENABLE state, which is engine-side and directly
          // readable from the main process. What a main-process menu still
          // cannot do is open a plugin's SURFACE: the overlay lives in one
          // BrowserWindow's DOM, mounted by that window's renderer half, and
          // nothing here knows whether the focused window has it.
          { role: 'reload' },
          { role: 'forceReload' },
          { role: 'toggleDevTools' },
          {
            // The ops log (~/.clodex/clodex.log) is file-only — errors,
            // lifecycle, peer transitions, migrations. This is its sole UI
            // surface; the in-app IPC panel shows agent traffic, not errors.
            label: 'Open Log File',
            click: () => { shell.openPath(LOG_FILE); },
          },
          {
            label: 'Show IPC Traffic…',
            accelerator: 'CmdOrCtrl+Shift+B',
            click: () => sendToFocused('request-open-ipc-log'),
          },
          {
            label: 'Screen',
            accelerator: 'CmdOrCtrl+Shift+T',
            click: () => sendToFocused('request-toggle-raw-terminal'),
          },
          { type: 'separator' },
          {
            label: 'Theme',
            submenu: [
              { key: 'midnight', label: 'Midnight' },
              { key: 'claude', label: 'Claude' },
              { key: 'paper', label: 'Paper (dim light)' },
              { key: 'light', label: 'Light' },
            ].map((t) => ({
              label: t.label,
              type: 'radio',
              checked: getUiSettings().get().theme === t.key,
              click: () => setUiTheme(t.key),
            })),
          },
          { type: 'separator' },
          { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => adjustZoom(0.5) },
          { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => adjustZoom(-0.5) },
          { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => adjustZoom(null) },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      // Plugins sits between View and Window, and is ABSENT (not empty) when
      // there is no host or nothing on disk — see buildPluginsMenu.
      ...(() => { const m = buildPluginsMenu(); return m ? [m] : []; })(),
      // Teams sits next to Plugins but is ALWAYS present — see buildTeamsMenu.
      buildTeamsMenu(),
      {
        label: 'Window',
        submenu: [
          { role: 'minimize' },
          { role: 'zoom' },
          ...(isMac ? [
            { type: 'separator' },
            { role: 'front' },
            { type: 'separator' },
            { role: 'window' },
          ] : []),
        ],
      },
      {
        label: 'Help',
        role: 'help',
        submenu: [
          { label: 'Clodex Help', accelerator: 'CmdOrCtrl+Shift+/', click: () => sendToFocused('request-open-help') },
          { label: 'Clodex Help', accelerator: 'F1', visible: false, click: () => sendToFocused('request-open-help') },
          { type: 'separator' },
          ...helpSectionMenus(),
          { type: 'separator' },
          { label: 'Clodex on GitHub', click: () => shell.openExternal(CLODEX_REPO_URL) },
          { label: 'Plugin library (clodex-plugins)', click: () => shell.openExternal(CLODEX_PLUGINS_REPO_URL) },
        ],
      },
    ];

    // Per-workspace submenu under Window menu: Open / Rename / Delete
    const wsMenu = template.find(m => m.label === 'Window');
    if (wsMenu) {
      const all = getWorkspaces().sortedByRecent();
      if (all.length > 0) {
        wsMenu.submenu.push({ type: 'separator' }, { label: 'Workspaces', enabled: false });
        for (const ws of all) {
          const isOpen = !!getManager().windowForWorkspace(ws.id);
          const indicator = isOpen ? '●' : '○';
          const countSuffix = workspaceCountSuffix(
            getManager().listForWorkspace(ws.id).length,
            getManager().savedForWorkspace(ws.id).length,
          );
          wsMenu.submenu.push({
            label: `${indicator}  ${ws.name || ws.id}${countSuffix}`,
            submenu: [
              {
                label: isOpen ? 'Focus Window' : 'Open',
                click: () => {
                  const win = getManager().windowForWorkspace(ws.id);
                  if (win) { win.show(); win.focus(); }
                  else createWindow(ws.id);
                },
              },
              {
                label: 'Rename…',
                click: () => {
                  let win = getManager().windowForWorkspace(ws.id);
                  const fresh = !win;
                  if (fresh) win = createWindow(ws.id);
                  win.show();
                  win.focus();
                  sendWhenReady(win, fresh, 'request-rename-workspace');
                },
              },
              { type: 'separator' },
              {
                label: isOpen ? 'Close Window (keep workspace)' : 'Already closed',
                enabled: isOpen,
                click: () => {
                  const win = getManager().windowForWorkspace(ws.id);
                  if (win) win.close();
                },
              },
              {
                label: 'Delete Workspace…',
                click: async () => {
                  const parent = BrowserWindow.getFocusedWindow();
                  // Both click-time, for the same reason as the tray copy above.
                  const savedCount = getManager().savedForWorkspace(ws.id).length;
                  const runningCount = getManager().listForWorkspace(ws.id).length;
                  const result = await dialog.showMessageBox(parent, {
                    type: 'warning',
                    buttons: ['Delete', 'Cancel'],
                    defaultId: 1,
                    cancelId: 1,
                    message: `Delete workspace "${ws.name || ws.id}"?`,
                    detail: deleteWorkspaceDetail(runningCount, savedCount, getManager().worktreeCountForWorkspace(ws.id)),
                  });
                  if (result.response !== 0) return;
                  const { kept } = await getManager().purgeWorkspace(ws.id);
                  getWorkspaces().remove(ws.id);
                  showKeptWorktrees(kept);
                  // Clean this workspace's env-scope entry so no secret husk survives
                  // the workspace it belonged to (T46). Best-effort.
                  try { getEnvScopes && getEnvScopes() && getEnvScopes().removeWorkspace(ws.id); } catch {}
                  const win = getManager().windowForWorkspace(ws.id);
                  if (win) win.close();
                  refreshAppMenu();
                  refreshTrayMenu();
                },
              },
            ],
          });
        }
      }

      // A peer status row → a menu entry: online/offline indicator + label, its
      // submenu the live sessions (click = attach in the focused window, matching
      // how peer tabs live today). No control verbs — sessions only, to keep the
      // menu light. Shared by the Peers and Sandboxes sections below.
      const peerEntry = (st) => {
        const indicator = st.online ? '●' : '○';
        const label = st.label || st.host || st.id;
        let sub;
        if (!st.online) {
          sub = [{ label: 'offline', enabled: false }];
        } else if (!st.sessions || st.sessions.length === 0) {
          sub = [{ label: '(no sessions)', enabled: false }];
        } else {
          sub = st.sessions.map((s) => ({
            label: s.name,
            click: () => sendToFocused('request-open-peer-session', st.id, s.name),
          }));
        }
        return { label: `${indicator}  ${label}`, submenu: sub };
      };

      // Split managed sandbox boxes out of the peer list: a box's peer id IS its
      // box id (sandbox.js registerPeer), so the registry ids ∩ peer ids marks
      // them. Peers = genuine remotes only; boxes get their own subsection. A box
      // gets a peer status row once it's first started (and keeps it, online or
      // offline, until deleted), so boxList is exactly that intersection — a
      // never-started seed box has no row and shows nowhere but the panel.
      const sbMgr = getSandboxManager();
      const boxIds = new Set((sbMgr ? sbMgr.list() : []).map((b) => b && b.id).filter(Boolean));
      const allStatuses = getPeerManager() ? getPeerManager().statuses() : [];
      const peerList = allStatuses.filter((st) => !boxIds.has(st.id));
      const boxList = allStatuses.filter((st) => boxIds.has(st.id));

      wsMenu.submenu.push({ type: 'separator' }, {
        label: 'Operator Clients…',
        click: () => sendToFocused('request-open-operator-clients'),
      });

      // Peers section: genuine remote Clodexes. "Manage Peered Clodexes…" owns the
      // add/edit/remove UI that used to sit in Preferences.
      wsMenu.submenu.push({ type: 'separator' }, { label: 'Peers', enabled: false });
      if (peerList.length === 0) {
        wsMenu.submenu.push({ label: '(no peers configured)', enabled: false });
      } else {
        for (const st of peerList) wsMenu.submenu.push(peerEntry(st));
      }
      wsMenu.submenu.push({
        label: 'Manage Peered Clodexes…',
        click: () => sendToFocused('request-open-peers-dialog'),
      });

      // Sandboxes section: managed Docker boxes, same entry shape. The box rows +
      // their header are gated on a box peer actually existing (registry ∩ peers)
      // so a non-sandbox user sees no clutter — but "Manage Clodex Sandboxes…" is
      // always-on, mirroring the always-on "Manage Peered Clodexes…" above. That
      // keeps a menu path to the panel (which owns box creation/config) even for a
      // fresh install whose seed box was never started, now that File > Sandboxes…
      // is gone.
      if (boxList.length > 0) {
        wsMenu.submenu.push({ type: 'separator' }, { label: 'Sandboxes', enabled: false });
        for (const st of boxList) wsMenu.submenu.push(peerEntry(st));
      } else {
        wsMenu.submenu.push({ type: 'separator' });
      }
      wsMenu.submenu.push({
        label: 'Manage Clodex Sandboxes…',
        click: () => sendToFocused('request-open-sandbox-dialog'),
      });
      const suiteState = typeof getSuiteActivity === 'function' ? getSuiteActivity() : null;
      const builtAt = Date.now();
      const testBoxRows = testBoxMenuRows(suiteState, builtAt, 'clock');
      const judgedAt = typeof refreshSuiteActivity === 'function' && suiteState && suiteState.snapshot && suiteState.snapshot.at != null ? suiteState.snapshot.at : builtAt;
      armQuietRefresh(testBoxQuietAt(suiteState, judgedAt), builtAt);
      if (testBoxRows.length) wsMenu.submenu.push({ type: 'separator' });
      for (const row of testBoxRows) {
        if (row.kind === 'open') wsMenu.submenu.push({ label: row.label, click: () => sendToFocused('request-open-test-activity') });
        else wsMenu.submenu.push({ label: row.label, enabled: false });
      }
    }

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  function refreshAppMenu() {
    buildAppMenu();
  }

  // Route a menu action to the window the user is looking at (falling back to any
  // open window), matching how Preferences and workspace actions already resolve.
  function sendToFocused(channel, ...args) {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (win) win.webContents.send(channel, ...args);
  }

  // Peer online/offline (and add/remove) flips the Window > Peers indicators and
  // session lists. peer-state can fire in bursts (hello wake + session refresh),
  // so debounce like the tray — one rebuild per burst. (macOS snapshots an
  // already-open menu, so a rebuild never yanks it out from under the user.)
  let appMenuRefreshTimer = null;
  function scheduleAppMenuRefresh() {
    if (appMenuRefreshTimer) return;
    appMenuRefreshTimer = setTimeout(() => {
      appMenuRefreshTimer = null;
      refreshAppMenu();
    }, 500);
  }

  return {
    buildTrayMenu, initTray, refreshTrayMenu, scheduleTrayRefresh,
    buildLibraryMenu, buildPluginsMenu, buildTeamsMenu, setUiTheme, buildAppMenu,
    refreshAppMenu, scheduleAppMenuRefresh, sendToFocused, revealSession,
  };
}

module.exports = { createAppMenus, deleteWorkspaceDetail, workspaceCountSuffix, keptWorktreesMessage };
