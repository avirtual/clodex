'use strict';

// Renderer startup smoke test: LOAD renderer/index.html in a real BrowserWindow
// and fail if startup throws or never reaches a rendered sidebar.
//
// Why this exists (v5.5.0, fixed in 111d80f): two overlay divs sat AFTER
// `<script src="renderer.js">`. That script is classic/synchronous, so it ran
// during parse, and report-panel.js / files-popover.js called
// document.getElementById() at module scope, got null, and the TypeError
// aborted renderer startup — shipped app, empty window, no sidebar. The full
// 4669-test suite was green over it, because every one of those tests reasons
// about the renderer as TEXT (regex over source, module-level require) rather
// than loading it, and scripts/electron-smoke.js only imports wire/ — it never
// opens a window. This is the only check in the repo that would have caught it.
// Do not delete it as redundant with the unit suite; the unit suite cannot see
// this class of bug by construction.
//
// Run:  node scripts/renderer-smoke.js [--shots DIR]  (re-execs under the Electron binary)
// Exits non-zero on the first failure. Wired into scripts/release.sh preflight.
// NOT in `npm test` on purpose: needs an Electron binary and a display.

const path = require('path');
const ROOT = path.join(__dirname, '..');

const SURFACES = [
  { name: 'New Session', channel: 'request-open-new-dialog', root: '#dialog-overlay', close: '#btn-cancel' },
  { name: 'Sandbox', channel: 'request-open-sandbox-dialog', root: '#sandbox-overlay', close: '#btn-sandbox-close', dwellMs: 3300 },
  { name: 'Peers', channel: 'request-open-peers-dialog', root: '#peers-overlay', close: '#btn-peers-cancel' },
  { name: 'Operator Clients', channel: 'request-open-operator-clients', root: '.opclients-overlay', close: '.opclients-overlay [data-act="close"]' },
  { name: 'Discovery', channel: 'request-open-discovery', root: '#discovery-overlay', close: '#discovery-close' },
  { name: 'Plugins', channel: 'request-open-plugins-dialog', root: '#plugins-overlay', close: '#btn-plugins-close' },
  { name: 'Create Team', channel: 'request-open-team-create', root: '.team-create-overlay', close: '.team-create-overlay [data-act="cancel"]' },
  { name: 'Test Box Activity', channel: 'request-open-test-activity', root: '#test-activity-overlay', close: '#test-activity-overlay .dialog-close', dwellMs: 3300, alsoVisible: '#test-output-pane' },
  { name: 'Preferences', channel: 'request-open-preferences', root: '#prefs-overlay', close: '#btn-prefs-cancel', dwellMs: 1800 },
  { name: 'Help', channel: 'request-open-help', root: '#help-overlay', close: '#help-close' },
  { name: 'Messages', channel: 'request-open-messages', root: '.messages-overlay', close: '.messages-overlay [data-act="close"]' },
  { name: 'Assistant Settings', clicks: ['#assistant-entry', '.assistant-settings-btn'], root: '.assistant-settings', close: '.assistant-settings-btn', alsoVisible: '#assistant-console' },
  { name: 'Assistant Settings from Preferences', channel: 'request-open-preferences', clicks: ['#prefs-assistant-open'], root: '.assistant-settings', close: '.assistant-settings-btn', alsoVisible: '#assistant-console' },
];

const OPEN_EXCLUSIONS = {
  'request-open-team-roles': 'session-bound popover: opens on a named live team',
  'request-open-peer-session': 'needs a reachable peer and a remote session id',
  'request-open-agents-drawer': 'drawer, not a dialog',
  'request-open-skills-drawer': 'drawer, not a dialog',
  'request-open-exec-drawer': 'drawer, not a dialog',
  'request-open-mcp-drawer': 'drawer, not a dialog',
  'request-open-inbox-drawer': 'drawer, not a dialog',
  'request-open-prompts-drawer': 'drawer, not a dialog',
  'request-open-templates-drawer': 'drawer, not a dialog',
  'request-open-ipc-log': 'drawer tab, not a dialog',
};

if (require.main !== module && (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE)) {
  module.exports = { SURFACES, OPEN_EXCLUSIONS };
  return;
}

const { fitCases, measureFit, measuredAll, fitProblems, targetNoun, fitDetail, shotsArg, writeShot } = require('./renderer-smoke-fit');
const shots = { ...shotsArg(process.argv.slice(2)), count: 0 };
if (shots.error) {
  console.error(`renderer-smoke: ${shots.error}`);
  process.exit(1);
}

// Unlike electron-smoke.js, this must NOT set ELECTRON_RUN_AS_NODE: that flag
// makes Electron a plain node process with no app/BrowserWindow, and a window
// is the entire point here.
if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  let electron;
  try {
    electron = require(path.join(ROOT, 'node_modules', 'electron'));
  } catch (e) {
    console.error(`renderer-smoke: cannot resolve the Electron binary (${e.message})`);
    console.error('renderer-smoke: run `npm install` first. NOT skipping — a skip that reads as a pass is the bug this test exists to eliminate.');
    process.exit(1);
  }
  const r = spawnSync(electron, [__filename, ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, ipcMain } = require('electron');
const { API_CONTRACT } = require(path.join(ROOT, 'api-contract'));

const STARTED_AT = Date.now();
const TIMEOUT_MS = Number(process.env.RENDERER_SMOKE_TIMEOUT || 45000);
const SMOKE_SESSION = 'renderer-smoke-fixture';
const SURFACE_BOUND_MS = 5000;
// A benign startup console.error added later would turn the release red with no
// way to proceed, and the likely response is deleting the hook wholesale rather
// than narrowing it. A regex here suppresses a known-benign message and nothing
// else. Empty (the default) reports every console.error.
const ALLOWED_CONSOLE_ERROR = process.env.RENDERER_SMOKE_ALLOW_CONSOLE_ERROR || '';

// TIMEOUT_MS bounds only the poll loop below. If whenReady() or loadFile() never
// settles — a stalled subresource, a compositor that never comes up over ssh —
// nothing else stops this process, and release.sh has no timeout either, so the
// release WEDGES instead of failing. Measured precedent: a 13h47m suite wedge.
// unref'd so it can never hold a healthy run open.
setTimeout(() => {
  console.error(`renderer-smoke: hung before reaching a verdict (${TIMEOUT_MS * 2}ms)`);
  cleanup();
  app.exit(1);
}, TIMEOUT_MS * 2).unref();

const failures = [];
let openSurface = null;
const fail = (what, detail) => {
  if (openSurface) what = `${what} (while ${openSurface} open)`;
  failures.push(what);
  console.error(`FAIL ${what}${detail ? `\n${detail}` : ''}`);
};

// Software rendering: this runs under a release preflight, possibly over ssh
// with no GPU. Hardware acceleration there aborts the whole process rather than
// failing the window creation we could report on.
app.disableHardwareAcceleration();

// A throwaway userData dir, set BEFORE whenReady() because the path is read as
// the app initializes. Without it the smoke boots the operator's LIVE profile —
// the same dir a dev `npm start` uses — and both directions are wrong at release
// time: renderer/themes.js reads a real `clodex-theme` and drawer-host.js a real
// TALL_KEY, so the gate runs WARM and a startup regression that only bites an
// empty profile (exactly the "new user opens the app and sees nothing" shape
// this exists to catch) passes here; and a second Chromium on a userData dir a
// running Clodex already owns is unsupported, on the operator's real profile.
const PROFILE_PREFIX = 'renderer-smoke-profile-';
// Sweep leftovers from previous runs BEFORE claiming ours (see the cleanup note
// below: the dir cannot be removed reliably on the way out, so it is removed on
// the way in, where nothing is racing us). Anything under 1h old may belong to a
// concurrent run and is left alone.
try {
  const cutoff = Date.now() - 3600_000;
  for (const e of fs.readdirSync(os.tmpdir())) {
    if (!e.startsWith(PROFILE_PREFIX)) continue;
    const p = path.join(os.tmpdir(), e);
    try {
      if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true });
    } catch {}
  }
} catch {}
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
app.setPath('userData', profileDir);

// The renderer's error hooks must be installed BEFORE any page script parses,
// or the very exceptions this test exists to catch land before anyone listens.
// A preload is the only point that runs earlier than the first inline <script>,
// so this wrapper installs the hooks and then delegates to the app's real
// preload.js (which builds window.api — without it the renderer dies on
// undefined and we would be testing our own stub, not the app).
const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'renderer-smoke-'));
const shimPath = path.join(shimDir, 'smoke-preload.js');
fs.writeFileSync(shimPath, `'use strict';
const { ipcRenderer } = require('electron');
const send = (kind, message, stack) => {
  try { ipcRenderer.send('__smoke_error', { kind, message: String(message), stack: stack || null }); } catch {}
};
window.addEventListener('error', (e) => {
  // The listener is CAPTURING, so a resource that failed to load (a <script src>
  // that 404s on file://) arrives here too — but such events carry no e.error,
  // no e.message and no filename/lineno, so the naive report reads
  // "undefined at undefined:undefined:undefined". Still red, but the diagnosis
  // is gone for a failure mode adjacent to the one this exists for.
  if (!e.error && e.target && e.target !== window) {
    send('resource failed to load', e.target.src || e.target.href || e.target.tagName, null);
    return;
  }
  send('uncaught exception', (e.error && e.error.message) || e.message,
    (e.error && e.error.stack) || \`  at \${e.filename}:\${e.lineno}:\${e.colno}\`);
}, true);
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  send('unhandled rejection', (r && r.message) || r, (r && r.stack) || null);
});
const realError = console.error.bind(console);
const allowed = ${JSON.stringify(ALLOWED_CONSOLE_ERROR)};
const allowedRe = allowed ? new RegExp(allowed) : null;
console.error = (...args) => {
  const text = args.map((a) => (a && a.stack) || String(a)).join(' ');
  if (!allowedRe || !allowedRe.test(text)) send('console.error', text, null);
  realError(...args);
};
require(${JSON.stringify(path.join(ROOT, 'preload.js'))});
`);

// Called from both exit paths: the watchdog above leaves the normal cleanup
// below unreached. Measured: it does not fully win there — Chromium recreates
// the profile dir while it is still initializing — but a hang is a
// human-investigated failure, not a thing that recurs unnoticed.
function cleanup() {
  for (const dir of [shimDir, profileDir]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

// Chromium keeps writing the profile until the process is actually gone, so
// cleanup() removes a dir that is then recreated on the way out — measured, one
// leaked dir per run, on the normal path as well as the watchdog's. A
// process.on('exit') second pass does NOT fix it either (app.exit is a hard
// exit): measured, still +1 per run. So sweep at START instead, where nothing
// is racing us. Skips any dir a concurrent run owns by leaving today's alone
// only if it is ours — there is no lock here, and a smoke run is short.

ipcMain.on('__smoke_error', (_e, { kind, message, stack }) => {
  fail(`renderer ${kind}`, `  ${message}\n${stack || '  <no stack>'}`);
});

// Every window.api.* invoke would otherwise reject with "No handler registered",
// and each rejection is indistinguishable from the startup failure we are hunting.
// The channel list is read from API_CONTRACT rather than hand-listed so a new
// binding cannot silently reintroduce that noise.
const STUBS = {
  // One ARCHIVED entry: this is the `.session-item` the assertion below counts.
  // Archived on purpose — that branch of the restore loop builds the row without
  // constructing an xterm, so a failure means renderer startup broke, not the
  // terminal stack. Emptying this array must turn the run red; if it does not,
  // the assertion has stopped discriminating (it once counted the empty-state
  // note as a row).
  'app:restore-sessions': () => ([{
    name: SMOKE_SESSION, type: 'claude', cwd: ROOT, archived: true, archivedAt: Date.now(),
  }]),
  'settings:get': () => ({ statusline: {}, claudeComponents: [], codexComponents: [] }),
  'session:list': () => ([]),
  'workspace:list': () => ([]),
  'session:cwdSuggestions': () => ({}),
  'session:reservedNames': () => ({}),
  'mcp:appliedStale': () => ({}),
  'accounts:list': () => ({
    ok: true,
    accounts: [
      { label: 'default', email: null, configDir: '/smoke/home/.claude', plan: 'unknown', addedAt: null, apiKey: false },
      { label: 'sub-a', email: null, configDir: '/smoke/home/.clodex/accounts/sub-a', plan: 'max', addedAt: 1, apiKey: false },
      { label: 'key-c', email: null, configDir: '/smoke/home/.clodex/accounts/key-c', plan: 'api', addedAt: 2, apiKey: true },
      { label: 'sub-b', email: null, configDir: '/smoke/home/.clodex/accounts/sub-b', plan: 'max', addedAt: 3, apiKey: false },
    ],
    auto: { mode: 'shadow', pool: ['sub-a'], counts: {} },
  }),
  'settings:skillCatalogFor': () => ({}),
  'settings:toolCatalogFor': () => ({}),
  'worktree:info': () => ({}),
  'team:forCwd': () => ({}),
  'team:names': () => ({}),
  'plugin:catalog': () => ([]),
  'intents:catalog': () => ([]),
  'skilllib:list': () => ([]),
  'exec:list': () => ([]),
  'mcp:list': () => ([]),
  'templates:list': () => ([]),
  'prompts:list': () => ([]),
  'agents:list': () => ([]),
  'sandbox:listBoxes': () => ([]),
  'workspace:getView': () => ({}),
  'sidebar:meta': () => ({}),
  'tools:check': () => ({}),
  'sandbox:detect': () => ({}),
  'sandbox:status': () => ({}),
  'sandbox:ports': () => ({}),
  'discovery:scan': () => ({}),
  'plugin:invoke': () => ({}),
  'settings:voiceMode': () => ({}),
  'suiteRunner:get': () => ({}),
  'offer:get': () => ({}),
  'envDefaults:get': () => ({}),
  'envScopes:get': () => ({}),
  'wirescope:status': () => ({}),
  'wirescope:pruneInfo': () => ({}),
  'wirescope:autoClearStatus': () => ({
    enabled: true, clearAge: '7d', sessionAge: '90d', skipped: null,
    lastSuccessAt: null, lastAttemptAt: null, age: null, filesDeleted: null, bytesReclaimed: null, error: null,
    sessionsRemoved: null, sessionBytesReclaimed: null, sessionError: null,
  }),
  'remote:status': () => ({}),
  'opClients:list': () => ({ ok: true, clients: [{ id: 'opc-0000000000000001', label: 'Smoke client', created: 1, revoked: null, grants: [], records: [], inbox: false }] }),
  'messages:stats': () => ({ ok: true, available: true, retainDays: 90, rows: 1, oldestTs: 1, failures: 0, lastFailureTs: null, gapSince: null }),
  'messages:search': () => ({ ok: true, rows: [{ id: 'm1', ts: 1, kind: 'dm', fromName: 'a', fromPeer: null, toName: 'b', toPeer: null, outcome: 'delivered', outcomeLabel: 'delivered', bytes: 2, snippet: 'hi' }], total: 1 }),
  'help:index': () => ({ ok: true, sections: [] }),
  'help:page': () => ({}),
  'suiteRunner:activity': () => ({ enabled: true, snapshot: { running: [], waiting: [], recent: [{ id: 'smoke-job', kind: 'test', outcome: 'pass', endedAt: Date.now(), waitMs: 0, runMs: 1000 }] } }),
  'suiteRunner:output': () => ({ ok: true, text: '', offset: 0, next: 0, total: 0, live: false }),
  'opAssistant:state': () => ({
    enabled: true, acting: 'on', proc: 'busy', phone: false, scopes: [], needs: null, pool: [],
    models: { operator: 'claude-sonnet-5-6', other: 'claude-sonnet-5-6' },
    backend: { id: 'plan', checks: 'off', failed: null, credits: null },
    spend: { usd: 0, turns: 0, allUsd: 0 },
    asking: {
      mode: 'on', sending: true, why: null, teams: ['harbor', 'mill'], local: ['harbor', 'kites'], localKnown: true, unloaded: [],
      gen: { n: 1, since: '2026-12-18T12:00:00.000Z' }, limits: { perTeam: 6, perDay: 12 }, floorRule: { need: 6, of: 20, withinMs: 600000 },
      floor: { gen: 1, since: '2026-12-18T12:00:00.000Z', dispatched: 9, settled: 8, timely: 4, inTurn: 3, late: 1, of: 20, need: 6, withinMs: 600000, steppedDown: null, teams: { harbor: { dispatched: 9, settled: 8, timely: 4 } } },
    },
  }),
  'opAssistant:log': () => ({ entries: [], more: false }),
  'opAssistant:activity': () => ({ entries: [], more: false }),
  'opAssistant:digest': () => ({ since: null, teams: [] }),
};

const startupUnstubbed = new Set();
const seen = new Set();
for (const { kind, channel } of API_CONTRACT) {
  if (kind !== 'invoke' || seen.has(channel)) continue;
  seen.add(channel);
  ipcMain.handle(channel, async (...args) => {
    if (STUBS[channel]) return STUBS[channel](...args);
    if (openSurface) fail(`unstubbed invoke ${channel}`, startupUnstubbed.has(channel) ? '  (may be a startup poller)' : '');
    else startupUnstubbed.add(channel);
    return null;
  });
}

const evalIn = (win, js) => win.webContents.executeJavaScript(js);
const isVisible = (win, sel) => evalIn(win, `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  return !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
})()`);

async function waitFor(win, sel, want, boundMs) {
  const until = Date.now() + boundMs;
  while (Date.now() < until) {
    if (await isVisible(win, sel) === want) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

async function clickRendered(win, sel) {
  const until = Date.now() + SURFACE_BOUND_MS;
  while (Date.now() < until) {
    const clicked = await evalIn(win, `(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el || !el.getClientRects().length) return false;
      el.click();
      return true;
    })()`);
    if (clicked) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function bounded(promise, ms, what) {
  let timer = null;
  const late = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} took over ${ms}ms`)), ms); });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}

async function grabPage(win) {
  const wc = win.webContents;
  await wc.executeJavaScript(`Promise.race([
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
    new Promise((r) => setTimeout(() => r(false), 500)),
  ])`);
  const image = await wc.capturePage();
  if (!image.isEmpty()) return image.toPNG();
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  try {
    const shot = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(shot.data, 'base64');
  } finally {
    wc.debugger.detach();
  }
}

async function shoot(win, name) {
  if (!shots.dir) return;
  try {
    writeShot(shots.dir, name, await bounded(grabPage(win), SURFACE_BOUND_MS, 'the page capture'));
    shots.count += 1;
  } catch (e) {
    fail(`screenshot of ${name}`, `  ${e.message}`);
  }
}

function mountTranscript(rowsModule, records) {
  document.getElementById('smoke-transcript')?.remove();
  const host = document.createElement('div');
  host.id = 'smoke-transcript';
  host.className = 'terminal-wrapper visible stream-seat';
  host.style.cssText = 'visibility: visible; z-index: 5; background: var(--bg);';
  const pane = document.createElement('div');
  pane.className = 'transcript-pane transcript-pane-full';
  host.appendChild(pane);
  document.getElementById('terminal-container').appendChild(host);
  require(rowsModule).createTranscriptRows(document, pane, { mode: 'internals' }).render(records);
  return true;
}

const FIT_OPENERS = {
  inbox: {
    async open(win) {
      win.webContents.send('request-open-inbox-drawer');
      await clickRendered(win, '#inbox-list .inbox-fold > summary');
    },
    close: (win) => clickRendered(win, '#inbox-close'),
  },
  transcript: {
    open: (win, c) => evalIn(win, `(${mountTranscript.toString()})(${JSON.stringify(path.join(ROOT, 'renderer', 'transcript-rows.js'))}, ${JSON.stringify(c.records)})`),
    close: (win) => evalIn(win, "document.getElementById('smoke-transcript').remove()"),
  },
  sidePane: {
    open: (win, c) => evalIn(win, `sidePane.open(${JSON.stringify(c.seat)}, { kind: 'file', path: ${JSON.stringify(c.file || '/smoke/notes.md')} }, { pushedBy: ${JSON.stringify(c.pushedBy || null)} }); true`),
    close: (win) => clickRendered(win, '#side-pane-close'),
  },
  selection: {
    open: (win) => evalIn(win, `require(${JSON.stringify(path.join(ROOT, 'renderer', 'popovers', 'selection-popover.js'))}).initSelectionPopover({ getActiveSession: () => 'smoke-seat' }).openSelectionPopover()`),
    close: (win) => clickRendered(win, '#selection-popover-close'),
  },
  teamRoles: {
    open: (win) => evalIn(win, `require(${JSON.stringify(path.join(ROOT, 'renderer', 'popovers', 'team-roles-popover.js'))}).initTeamRolesPopover({}).openTeamRolesPopover('smoke-team').then(() => true)`),
    close: (win) => clickRendered(win, '#team-roles-popover-close'),
  },
  assistant: {
    async open(win) {
      await clickRendered(win, '#assistant-entry');
      await clickRendered(win, '.assistant-head .assistant-tab:nth-child(2)');
    },
    close: async () => {},
  },
};

async function settledFit(win, c) {
  const js = `(${measureFit.toString()})(document, (n) => getComputedStyle(n), ${JSON.stringify(c.surface)}, ${JSON.stringify(c.targets)})`;
  const until = Date.now() + SURFACE_BOUND_MS;
  let last = '';
  for (;;) {
    const m = await evalIn(win, js);
    const now = JSON.stringify(m);
    if (measuredAll(m) && now === last) return { m, settled: true };
    if (Date.now() >= until) return { m, settled: false };
    last = now;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function checkDatedTimes(win) {
  const startedAt = Date.now();
  const before = failures.length;
  const fit = fitCases(startedAt);
  STUBS['requests:snapshot'] = () => fit.snapshot;
  STUBS['requests:count'] = () => ({ open: fit.snapshot.open });
  STUBS['workspace:list'] = () => fit.workspaces;
  STUBS['opAssistant:activity'] = () => ({ entries: fit.activity, more: false });
  STUBS['file:peek'] = () => fit.peek;
  STUBS['file:diff'] = () => fit.diff;
  STUBS['drawer:inspectSelection'] = () => fit.selection;
  STUBS['team:get'] = () => ({ ok: true, team: fit.team });
  STUBS['session:reservedNames'] = () => ({ ok: true, names: [fit.team.lead] });
  STUBS['team:rolePrompts'] = () => ({ ok: true, prompts: [], all: [], teamOwned: [] });
  STUBS['team:preflight'] = () => ({ ok: true, findings: [] });
  STUBS['team:stockRoles'] = () => ({ ok: true, roles: [] });
  STUBS['team:gather'] = () => ({ ok: true, items: [] });
  STUBS['team:activity'] = () => ({ ok: false });
  STUBS['team:trunk'] = () => ({ ok: false });
  STUBS['team:runner'] = () => ({ ok: false });
  for (const c of fit.cases) {
    openSurface = c.name;
    const opener = FIT_OPENERS[c.open];
    await opener.open(win, c);
    let defaultWidth = null;
    const styledWidth = await evalIn(win, `document.querySelector(${JSON.stringify(c.resize)}).style.width`);
    for (const at of ['default', 'narrow']) {
      const caseBefore = failures.length;
      if (at === 'narrow') await evalIn(win, `document.querySelector(${JSON.stringify(c.resize)}).style.width = ${JSON.stringify(c.narrow)}; true`);
      const { m, settled } = await settledFit(win, c);
      await shoot(win, `${c.name} ${at}`);
      const where = `${c.name} at its ${at} width, ${Math.round(m.width)}px`;
      c.targets.forEach((t, i) => {
        for (const problem of fitProblems(t, m.targets[i], startedAt)) fail(`${where}: the ${t.label} ${targetNoun(t)} ${problem}`, `  ${fitDetail(m.targets[i], targetNoun(t))}`);
      });
      if (!settled && failures.length === caseBefore) fail(`${where}: the layout never settled`, `  two measurements 50ms apart still differed after ${SURFACE_BOUND_MS}ms`);
      if (at === 'default') defaultWidth = m.width;
      else if (!(m.width < defaultWidth)) fail(`${where}: the surface did not get narrower`, `  its default width is ${defaultWidth}px`);
      if (failures.length === caseBefore) console.log(`ok   ${where}: ${c.targets[0].control ? `the ${targetNoun(c.targets[0])} fits` : `${c.targets.length} dated times fit`}`);
    }
    await evalIn(win, `document.querySelector(${JSON.stringify(c.resize)}).style.width = ${JSON.stringify(styledWidth)}; true`);
    await opener.close(win);
    openSurface = null;
  }
  console.log(`${failures.length === before ? 'ok  ' : 'info'} dated times and head controls checked in ${Date.now() - startedAt}ms`);
}

async function checkAccountRows(win) {
  openSurface = 'Accounts rows';
  const before = failures.length;
  win.webContents.send('request-open-preferences');
  if (!await waitFor(win, '#prefs-overlay', true, SURFACE_BOUND_MS)) {
    fail('Accounts rows: Preferences did not open', `  #prefs-overlay not visible after ${SURFACE_BOUND_MS}ms`);
    return;
  }
  await evalIn(win, `document.querySelector('details[data-group="accounts"]').open = true`);
  await waitFor(win, '#prefs-accounts-list .prefs-account-pool', true, SURFACE_BOUND_MS);
  await evalIn(win, `document.querySelector('#prefs-accounts-list').scrollIntoView({ block: 'center' })`);
  const measure = () => evalIn(win, `(() => {
    const list = document.querySelector('#prefs-accounts-list');
    const right = list.getBoundingClientRect().right;
    return {
      ticks: list.querySelectorAll('.prefs-account-pool').length,
      editors: [...list.querySelectorAll('.prefs-account-edit-plan')]
        .map((el) => el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width),
      rows: [...list.querySelectorAll('.prefs-account-row')].map((row) => {
        const name = row.querySelector('.prefs-account-name');
        return {
          label: row.dataset.label,
          width: name.clientWidth,
          need: name.scrollWidth,
          past: [...row.querySelectorAll('button, input, select, label')]
            .filter((el) => el.getBoundingClientRect().right > right + 0.5)
            .map((el) => el.textContent || el.className),
        };
      }),
    };
  })()`);
  const check = async (where, editors) => {
    const m = await measure();
    if (m.editors.length !== editors || m.editors.some((share) => !(share < 0.5))) {
      fail(`${where}: the plan select is missing or takes the line`, `  ${editors} expected, row shares ${m.editors.join(', ')}`);
    }
    if (m.rows.length !== 4 || !m.ticks) fail(`${where}: the stubbed rows did not render`, `  ${JSON.stringify(m)}`);
    for (const r of m.rows) {
      if (!(r.width > 0) || r.need > r.width) fail(`${where}: the label of ${r.label} is cut`, `  ${r.width}px of ${r.need}px`);
      if (r.past.length) fail(`${where}: a control of ${r.label} ends right of the list`, `  ${r.past.join(', ')}`);
    }
  };
  await check('Accounts rows', 0);
  await shoot(win, 'Accounts rows');
  await evalIn(win, `document.querySelector('#prefs-accounts-list .prefs-account-edit').click()`);
  await check('Accounts rows with the editor open', 1);
  await shoot(win, 'Accounts rows editing');
  await clickRendered(win, '#btn-prefs-cancel');
  await waitFor(win, '#prefs-overlay', false, SURFACE_BOUND_MS);
  openSurface = null;
  if (failures.length === before) console.log('ok   Accounts rows keep their labels and controls inside the list');
}

async function openSurfaces(win) {
  for (const s of SURFACES) {
    const before = failures.length;
    openSurface = s.name;
    if (s.channel) win.webContents.send(s.channel);
    for (const sel of s.clicks || []) await clickRendered(win, sel);
    if (!await waitFor(win, s.root, true, SURFACE_BOUND_MS)) {
      openSurface = null;
      fail(`${s.name} did not open`, `  ${s.root} not visible after ${SURFACE_BOUND_MS}ms`);
      return;
    }
    await new Promise((r) => setTimeout(r, s.dwellMs || 1200));
    await shoot(win, s.name);
    if (failures.length > before) return;
    if (s.alsoVisible && !await isVisible(win, s.alsoVisible)) {
      fail(`${s.alsoVisible} not visible`, `  ${s.name} opened but its ${s.alsoVisible} never showed during the dwell`);
      return;
    }
    const clicked = await evalIn(win, `(() => {
      const b = document.querySelector(${JSON.stringify(s.close)});
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!clicked) {
      openSurface = null;
      fail(`${s.name} close button missing`, `  ${s.close}`);
      return;
    }
    if (!await waitFor(win, s.root, false, SURFACE_BOUND_MS)) {
      openSurface = null;
      fail(`${s.name} did not close`, `  ${s.root} still visible ${SURFACE_BOUND_MS}ms after ${s.close} was clicked`);
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
    openSurface = null;
    if (failures.length > before) return;
    console.log(`ok   ${s.name} opened, ran ${s.dwellMs || 1200}ms, closed`);
  }
}

async function run() {
  if (shots.dir) fs.mkdirSync(shots.dir, { recursive: true });
  let win;
  try {
    win = new BrowserWindow({
      width: 1400,
      height: 900,
      show: false,
      webPreferences: {
        preload: shimPath,
        // Must mirror createWindow() in main.js: the renderer require()s node
        // modules at module scope, so a different posture here tests a renderer
        // the app never runs.
        nodeIntegration: true,
        contextIsolation: false,
        additionalArguments: ['--workspace-id=renderer-smoke'],
      },
    });
  } catch (e) {
    console.error(`renderer-smoke: could not create a BrowserWindow: ${e.message}`);
    console.error('renderer-smoke: no display available? This is a FAILURE, not a skip.');
    return 1;
  }

  win.webContents.on('render-process-gone', (_e, details) => {
    fail('renderer process gone', `  reason=${details.reason} exitCode=${details.exitCode}`);
  });
  win.webContents.on('preload-error', (_e, p, error) => {
    fail('preload error', `  ${p}\n  ${error && error.stack ? error.stack : error}`);
  });

  try {
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  } catch (e) {
    fail('loadFile', `  ${e.stack || e.message}`);
    return 1;
  }
  console.log('ok   renderer/index.html loaded');

  // Startup is async (the restore IIFE awaits IPC), so poll rather than sampling
  // once.
  //
  // Count `.session-item`, NEVER `#session-list`'s children: refreshSidebarView
  // appends a `.session-empty-note` div when nothing is visible, so the child
  // count is 1 whether or not a session was ever restored, and a child-count
  // check passes with the restore stub returning []. Only `.session-item` (the
  // class refreshSidebarView itself selects rows by) discriminates.
  //
  // Pinned to the FIXTURE's data-name, not any `.session-item`: index.html ships
  // #session-list empty today, but refreshSidebarView already filters
  // `[data-peer-ui]` / `.peer-item` / `.session-child` out of its own row set, so
  // other row types are an anticipated future and an unpinned count would start
  // passing on one of them instead.
  //
  // A row proves the script parsed, ran to its final restore IIFE, and completed
  // the round-trip to main. No static element in index.html can prove that —
  // every one of them is present in the v5.5.0 tree that rendered nothing.
  const deadline = Date.now() + TIMEOUT_MS;
  let state = { list: false, rows: 0, note: false, children: 0 };
  while (Date.now() < deadline) {
    if (failures.length) break;
    state = await win.webContents.executeJavaScript(
      `(() => {
         const el = document.getElementById('session-list');
         if (!el) return { list: false, rows: 0, note: false, children: 0 };
         return {
           list: true,
           rows: el.querySelectorAll('.session-item[data-name="${SMOKE_SESSION}"]').length,
           note: !!el.querySelector('.session-empty-note'),
           children: el.children.length,
         };
       })()`
    );
    if (state.rows > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  if (failures.length) {
    // The loop breaks on the first renderer error WITHOUT measuring, so `state`
    // is still its initial value here. Reporting a sidebar verdict from it would
    // print an unmeasured claim ("#session-list is missing") next to the real
    // stack. The thrown error is the diagnosis; say nothing further.
  } else if (state.rows > 0 && state.note) {
    // Both at once means the row exists in the DOM but refreshSidebarView filtered
    // it out of view, so the operator sees "No sessions yet." over a restored
    // session. Counting rows alone would call that a pass.
    fail('sidebar rendered', `  ${state.rows} .session-item present but the empty-state note is showing — the row was built and then filtered out of view`);
  } else if (state.rows > 0) {
    console.log(`ok   sidebar rendered (${state.rows} session row(s), empty-note=${state.note})`);
  } else if (!state.list) {
    fail('sidebar rendered', '  #session-list is missing from the document entirely');
  } else {
    fail('sidebar rendered', `  #session-list has no .session-item after ${TIMEOUT_MS}ms `
      + `(children=${state.children}, empty-note=${state.note}) — renderer startup never built the row for the restored session`);
  }

  if (!failures.length) {
    console.log(`info startup invokes answered null: ${[...startupUnstubbed].sort().join(' ')}`);
    await openSurfaces(win);
    if (!failures.length) await checkDatedTimes(win);
    if (!failures.length) await checkAccountRows(win);
  }

  // Late errors (a rejection settling after the DOM filled) still count.
  await new Promise((r) => setTimeout(r, 500));
  win.destroy();
  return failures.length ? 1 : 0;
}

app.whenReady()
  .then(run)
  .catch((e) => { fail('smoke harness', `  ${e.stack || e.message}`); return 1; })
  .then((code) => {
    cleanup();
    if (failures.length) console.error(`\nrenderer-smoke: ${failures.length} failure(s): ${failures.join(', ')}`);
    else console.log(`\nrenderer-smoke: all green in ${((Date.now() - STARTED_AT) / 1000).toFixed(1)}s`);
    if (shots.dir) console.log(`shots: ${shots.count} files in ${shots.dir}`);
    app.exit(code || (failures.length ? 1 : 0));
  });
