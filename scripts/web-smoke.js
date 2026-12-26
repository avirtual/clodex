'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { headlessSpec } = require('./scratch-host');

const ROOT = path.join(__dirname, '..');
const OVERALL_MS = 120000;
const NODE_START_MS = 60000;
const NODE_STOP_MS = 5000;
const WELCOME_BOUND_MS = 45000;
const SURFACE_BOUND_MS = 5000;
const DWELL_MS = 1200;
const TOP_MENUS = ['File', 'Edit', 'View', 'Window', 'Help'];

const SURFACES = [
  { name: 'New Session', channel: 'request-open-new-dialog', menu: ['File', 'New Session…'], root: '#dialog-overlay', close: '#btn-cancel' },
  { name: 'Sandbox', channel: 'request-open-sandbox-dialog', menu: ['Window', 'Manage Clodex Sandboxes…'], root: '#sandbox-overlay', close: '#btn-sandbox-close', dwellMs: 3300 },
  { name: 'Peers', channel: 'request-open-peers-dialog', menu: ['Window', 'Manage Peered Clodexes…'], root: '#peers-overlay', close: '#btn-peers-cancel' },
  { name: 'Discovery', channel: 'request-open-discovery', menu: ['File', 'Discover Sessions…'], root: '#discovery-overlay', close: '#discovery-close' },
  { name: 'Plugins', channel: 'request-open-plugins-dialog', menu: ['Plugins', 'Manage Plugins…'], root: '#plugins-overlay', close: '#btn-plugins-close' },
  { name: 'Create Team', channel: 'request-open-team-create', menu: ['Teams', 'Create Team…'], root: '.team-create-overlay', close: '.team-create-overlay [data-act="cancel"]' },
  { name: 'Test Box Activity', channel: 'request-open-test-activity', menu: ['Window', 'Test Box Activity…'], root: '#test-activity-overlay', close: '#test-activity-overlay .dialog-close', dwellMs: 3300 },
  { name: 'Preferences', channel: 'request-open-preferences', menu: ['File', 'Preferences…'], root: '#prefs-overlay', close: '#btn-prefs-cancel', dwellMs: 1800 },
  { name: 'Help', channel: 'request-open-help', menu: ['Help', 'Clodex Help'], root: '#help-overlay', close: '#help-close' },
  { name: 'Messages', channel: 'request-open-messages', menu: ['File', 'Messages…'], root: '.messages-overlay', close: '.messages-overlay [data-act="close"]' },
];

const WEB_EXCLUSIONS = {
  'Operator Clients': 'not offered: the web menu bar has no entry for it, only the desktop menu does',
  'Assistant Settings': 'not offered: a headless node runs no Assistant (enableOpAssistant is off), so the page keeps the Assistant entry hidden',
  'Assistant Settings from Preferences': 'not offered: a headless node runs no Assistant, so Preferences keeps its Assistant row hidden',
};

const ALLOWED_CONSOLE_ERRORS = [];

function outsideFolder(base, folders) {
  const root = fs.realpathSync(base);
  return Object.entries(folders).filter(([, dir]) => {
    try { return !fs.realpathSync(dir).startsWith(root + path.sep); } catch { return true; }
  }).map(([name]) => name);
}

function nodeExtras({ webPort, proxyPort, bin }) {
  return {
    CLODEX_WEB_PORT: String(webPort),
    CLODEX_WEB_HOST: '127.0.0.1',
    CLODEX_WIRESCOPE: 'off',
    CLODEX_WIRESCOPE_PORT: String(proxyPort),
    CLODEX_SUITE_RUNNER: '1',
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
  };
}

const frames = (trace) => ((trace && trace.callFrames) || []).slice(0, 12)
  .map((f) => `  at ${f.functionName || '<anonymous>'} (${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1})`).join('\n');
const shown = (o) => String((o && (o.description || o.value)) ?? (o && o.type));

function pageFailure(method, params, allowed = ALLOWED_CONSOLE_ERRORS) {
  if (method === 'Runtime.exceptionThrown') {
    const d = params.exceptionDetails;
    const what = /in promise/.test(d.text) ? 'unhandled rejection' : 'uncaught exception';
    const at = `  at ${d.url || '<page>'}:${d.lineNumber + 1}:${d.columnNumber + 1}`;
    return { what, detail: `  ${d.exception ? shown(d.exception) : d.text}\n${frames(d.stackTrace) || at}` };
  }
  if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
    const text = params.args.map(shown).join(' ');
    if (allowed.some((a) => a.pattern.test(text))) return null;
    return { what: 'console.error', detail: `  ${text}\n${frames(params.stackTrace)}` };
  }
  if (method === 'Log.entryAdded' && params.entry.level === 'error') {
    const { source, text, url } = params.entry;
    return { what: source === 'network' ? 'resource failed to load' : `browser error (${source})`, detail: `  ${text}${url ? `\n  ${url}` : ''}` };
  }
  return null;
}

function noVerdictLine(how) {
  return how === 0 || how === 1 ? null : `FAIL the window ended without a verdict (${how})`;
}

const windowed = process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;
if (require.main !== module && !windowed) {
  module.exports = { SURFACES, WEB_EXCLUSIONS, ALLOWED_CONSOLE_ERRORS, outsideFolder, nodeExtras, pageFailure, noVerdictLine };
  return;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (windowed) runWindow();
else runCheck();

function pageState() {
  const banner = document.querySelector('.clx-banner');
  return {
    menus: [...document.querySelectorAll('#clx-menubar .clx-top')].map((e) => e.textContent),
    sidebar: !!document.querySelector('#session-list .session-empty-note, #session-list .session-item'),
    banner: banner && banner.style.display !== 'none' ? banner.textContent : null,
  };
}

async function pickMenu(top, label, boundMs) {
  const bar = [...document.querySelectorAll('#clx-menubar .clx-top')].find((e) => e.textContent === top);
  if (!bar) return `the menu bar has no ${top} menu`;
  bar.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  const until = Date.now() + boundMs;
  while (Date.now() < until) {
    const row = [...document.querySelectorAll('.clx-mb-drop .clx-mb-item:not([data-disabled])')]
      .find((e) => e.querySelector('.clx-mb-label').textContent === label);
    if (row) {
      row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      return null;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return `the ${top} menu has no "${label}" entry`;
}

function rootVisible(sel) {
  const el = document.querySelector(sel);
  return !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
}

function clickClose(sel) {
  const b = document.querySelector(sel);
  if (b) b.click();
  return !!b;
}

function runWindow() {
  const { app, BrowserWindow } = require('electron');
  const [port, profile] = process.argv.slice(-2);
  const url = `http://127.0.0.1:${port}/`;
  const failures = [];
  let openSurface = null;
  let done = false;
  const fail = (what, detail) => {
    if (openSurface) what = `${what} (while ${openSurface} open)`;
    failures.push(what);
    console.error(`FAIL ${what}${detail ? `\n${detail}` : ''}`);
  };

  app.disableHardwareAcceleration();
  app.setPath('userData', profile);
  app.on('before-quit', () => {
    if (done) return;
    done = true;
    console.error('info the window was told to quit before it had a verdict');
    app.exit(1);
  });

  async function run() {
    const win = new BrowserWindow({
      width: 1400, height: 900, show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    const wc = win.webContents;
    const lost = new Promise((_resolve, reject) => {
      wc.on('render-process-gone', (_e, d) => reject(new Error(`render process gone: reason=${d.reason} exitCode=${d.exitCode}`)));
    });
    lost.catch(() => {});
    const inPage = (fn, ...args) => Promise.race([wc.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`), lost]);
    const waitVisible = async (sel, want) => {
      const until = Date.now() + SURFACE_BOUND_MS;
      while (Date.now() < until) {
        if (await inPage(rootVisible, sel) === want) return true;
        await sleep(50);
      }
      return false;
    };
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    await win.loadURL('about:blank');
    wc.debugger.attach('1.3');
    wc.debugger.on('detach', (_e, reason) => { if (!done) fail('error listeners lost', `  ${reason}`); });
    wc.debugger.on('message', (_e, method, params) => {
      const f = pageFailure(method, params);
      if (f) fail(f.what, f.detail);
    });
    await wc.debugger.sendCommand('Runtime.enable');
    await wc.debugger.sendCommand('Log.enable');
    let loads = 0;
    wc.on('did-navigate', () => { loads += 1; if (loads > 1) fail('the page loaded again during the check'); });

    await Promise.race([win.loadURL(url), lost]);
    console.log('ok   the web page loaded');

    const deadline = Date.now() + WELCOME_BOUND_MS;
    let state = { menus: [], sidebar: false, banner: null };
    const past = () => state.menus.length > 0 && state.sidebar && !state.banner;
    while (Date.now() < deadline && !failures.length) {
      state = await inPage(pageState);
      if (past()) break;
      await sleep(100);
    }
    if (!failures.length && !past()) {
      fail('the page did not get past its first screen', `  after ${WELCOME_BOUND_MS}ms: menus=[${state.menus.join(', ')}] sidebar=${state.sidebar} banner=${state.banner || 'none'}`);
    }
    if (!failures.length) {
      const missing = TOP_MENUS.filter((m) => !state.menus.includes(m));
      if (missing.length) fail('menu bar', `  missing ${missing.join(', ')}; it shows ${state.menus.join(', ')}`);
      else console.log(`ok   welcome received, sidebar drawn, menu bar: ${state.menus.join(', ')}`);
    }
    if (!failures.length) await openSurfaces(inPage, waitVisible);

    await sleep(500);
    if (!failures.length) {
      const end = await inPage(pageState);
      if (end.banner) fail('connection banner', `  ${end.banner}`);
    }
  }

  async function openSurfaces(inPage, waitVisible) {
    for (const s of SURFACES) {
      const before = failures.length;
      const dwell = s.dwellMs || DWELL_MS;
      openSurface = s.name;
      const refused = await inPage(pickMenu, s.menu[0], s.menu[1], SURFACE_BOUND_MS);
      if (refused || !await waitVisible(s.root, true)) {
        openSurface = null;
        fail(`${s.name} did not open`, `  ${refused || `${s.root} not visible after ${SURFACE_BOUND_MS}ms`}`);
        continue;
      }
      await sleep(dwell);
      const clicked = await inPage(clickClose, s.close);
      if (!clicked || !await waitVisible(s.root, false)) {
        openSurface = null;
        fail(clicked ? `${s.name} did not close` : `${s.name} close button missing`, `  ${s.root} still visible, close control ${s.close}`);
        return;
      }
      await sleep(100);
      openSurface = null;
      if (failures.length === before) console.log(`ok   ${s.name} opened, ran ${dwell}ms, closed`);
    }
  }

  app.whenReady().then(run)
    .catch((e) => fail(e.message, e.stack))
    .then(() => {
      if (done) return;
      done = true;
      if (failures.length) console.error(`\nweb-smoke: ${failures.length} failure(s): ${failures.join(', ')}`);
      app.exit(failures.length ? 1 : 0);
    });
}

async function freePorts(n) {
  const servers = [];
  try {
    for (let i = 0; i < n; i += 1) {
      const srv = net.createServer();
      servers.push(srv);
      await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
    }
    return servers.map((s) => s.address().port);
  } finally {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  }
}

function startChild(kids, name, command, args, opts) {
  if (kids.ending) throw new Error(`${name} not started: the check is ending`);
  const proc = spawn(command, args, opts);
  const kid = { name, proc, over: false };
  kid.exited = new Promise((resolve) => {
    proc.on('error', (e) => { kid.over = true; resolve(e.message); });
    proc.on('exit', (code, signal) => { kid.over = true; resolve(signal || code); });
  });
  kids.list.push(kid);
  return kid;
}

async function endChild(kid) {
  if (kid.over) return;
  kid.proc.kill('SIGTERM');
  if (await Promise.race([kid.exited.then(() => true), sleep(NODE_STOP_MS)])) return;
  console.error(`info the ${kid.name} did not stop in ${NODE_STOP_MS}ms, killing it`);
  kid.proc.kill('SIGKILL');
  await Promise.race([kid.exited, sleep(NODE_STOP_MS)]);
}

async function startNode(kids, base) {
  const make = (name) => { const d = path.join(base, name); fs.mkdirSync(d); return d; };
  const F = { home: make('home'), data: make('data') };
  const bin = make('bin');
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\necho "Cannot connect to the Docker daemon: hidden from the web smoke" >&2\nexit 1\n', { mode: 0o755 });
  const [webPort, proxyPort] = await freePorts(2);
  const spec = headlessSpec(base, { ...F, extra: nodeExtras({ webPort, proxyPort, bin }) });
  const outside = outsideFolder(base, { CLODEX_HOME: spec.env.CLODEX_HOME, CLODEX_DATA_DIR: spec.env.CLODEX_DATA_DIR });
  if (outside.length) throw new Error(`refusing to start the node: ${outside.join(' and ')} not below the temp folder of this run`);

  const node = startChild(kids, 'node', spec.command, spec.args, { env: spec.env, stdio: ['ignore', 'pipe', 'pipe'] });
  node.output = '';
  const up = new Promise((resolve, reject) => {
    const take = (d) => {
      node.output += d;
      const m = node.output.match(/startup (complete|incomplete) — .*\n/);
      if (m) (m[1] === 'complete' ? resolve : reject)(m[1] === 'complete' ? m[0].trim() : new Error(`the node reports ${m[0].trim()}`));
    };
    node.proc.stdout.on('data', take);
    node.proc.stderr.on('data', take);
    node.exited.then((how) => reject(new Error(`the node ended before it was up (${how})`)));
    setTimeout(() => reject(new Error(`the node was not up after ${NODE_START_MS}ms`)), NODE_START_MS).unref();
  });
  console.log(`ok   node: ${await up}`);
  return { node, webPort };
}

async function check(kids, base, electron) {
  const { node, webPort } = await startNode(kids, base);
  const env = Object.fromEntries(['HOME', 'PATH', 'TMPDIR', 'DISPLAY'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  const profile = path.join(base, 'profile');
  const page = startChild(kids, 'window', electron, [__filename, String(webPort), profile], { env, stdio: 'inherit' });
  const how = await Promise.race([
    page.exited,
    node.exited.then((h) => { throw new Error(`the node ended during the check (${h})`); }),
  ]);
  const lost = noVerdictLine(how);
  if (lost) console.log(lost);
  return how === 0;
}

async function runCheck() {
  const startedAt = Date.now();
  let electron;
  try {
    electron = require(path.join(ROOT, 'node_modules', 'electron'));
  } catch (e) {
    console.error(`web-smoke: cannot resolve the Electron binary (${e.message})`);
    console.error('web-smoke: run `npm install` first. This is a FAILURE, not a skip.');
    process.exit(1);
  }
  const kids = { list: [], ending: false };
  let stop;
  const stopped = new Promise((_resolve, reject) => { stop = (why) => reject(new Error(why)); });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop(`stopped by ${sig}`));
  const limit = setTimeout(() => stop(`no verdict after ${OVERALL_MS}ms`), OVERALL_MS);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-web-smoke-')));
  let ok = false;
  try {
    ok = await Promise.race([check(kids, base, electron), stopped]);
  } catch (e) {
    console.error(`FAIL ${e.message}`);
  }
  clearTimeout(limit);
  kids.ending = true;
  for (const kid of [...kids.list].reverse()) await endChild(kid);
  const node = kids.list.find((k) => k.name === 'node');
  if (!ok && node) console.error(`node log, last lines:\n${node.output.split(base).join('<temp>').trimEnd().split('\n').slice(-20).join('\n')}`);
  try {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (e) {
    ok = false;
    console.error(`FAIL temp folder not removed: ${e.message}`);
  }
  const took = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  if (ok) console.log(`\nweb-smoke: all green in ${took}`);
  else console.error(`\nweb-smoke: failed after ${took}`);
  process.exit(ok ? 0 : 1);
}
