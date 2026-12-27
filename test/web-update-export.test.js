'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const { createWebHost } = require('../web-host');
const { registerIpcHandlers } = require('../ipc-handlers');
const { exportMarkdown } = require('../transcript');
const { pathFor } = require('../clodex-paths');
const { mkTmpRoot } = require('./lib/tmp-roots');

const NODE_VERSION = require('../package.json').version;
const RELEASE = { version: '999.1.2', url: 'https://github.com/avirtual/clodex/releases/tag/v999.1.2' };
const TOKEN = 'sekret-token';

function updates(latest) {
  const calls = [];
  return {
    calls,
    set: (next) => { latest = next; },
    check: {
      refreshReleases: async (repo) => { calls.push(['releases', repo]); return [{ tag: 'v999.1.2', published_at: '2026-12-01' }]; },
      fetchLatestUpdate: async (repo, getVersion) => {
        calls.push(['latest', repo, getVersion()]);
        if (latest instanceof Error) throw latest;
        return { updateInfo: latest, current: getVersion() };
      },
    },
  };
}

async function hostOf(t, { updateCheck, engine = {}, dir = mkTmpRoot('clx-webupd-'), errors = [] } = {}) {
  const web = createWebHost({
    engine: { manager: { sessions: new Map(), registerWindow() {}, unregisterWindow() {}, listForWorkspace: () => [] }, stores: {}, ...engine },
    log: { info() {}, warn() {}, error: (tag, m) => errors.push(m) },
    port: 0, host: '127.0.0.1', token: TOKEN, userDataPath: dir, updateCheck,
  });
  if (!web._server.listening) await new Promise((res) => web._server.once('listening', res));
  t.after(() => web.close());
  return { web, dir, errors, port: web._server.address().port };
}

async function page(port, workspaceId) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
  const frames = [];
  const waiting = new Set();
  ws.on('message', (raw) => { frames.push(JSON.parse(raw)); for (const res of waiting) res(); waiting.clear(); });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  const find = async (pred) => {
    for (;;) {
      const hit = frames.find(pred);
      if (hit) return hit;
      await new Promise((res) => { waiting.add(res); });
    }
  };
  let seq = 0;
  const invoke = async (channel, ...args) => {
    const id = `q${++seq}`;
    ws.send(JSON.stringify({ t: 'invoke', id, channel, args }));
    const f = await find((x) => x.t === 'reply' && x.id === id);
    assert.strictEqual(f.ok, true, `${channel}: ${f.error}`);
    return f.value;
  };
  ws.send(JSON.stringify({ t: 'hello', token: TOKEN, workspaceId }));
  await find((f) => f.t === 'welcome');
  const events = (channel) => frames.filter((f) => f.t === 'event' && f.channel === channel).map((f) => f.args);
  return { invoke, events, frames };
}

test('update check: a page that opens later reads the version, link and release list the node\'s own check found', async (t) => {
  const u = updates(RELEASE);
  const { port } = await hostOf(t, { updateCheck: u.check });
  const p = await page(port, 'ws-a');
  assert.deepStrictEqual(u.calls, [['releases', 'avirtual/clodex'], ['latest', 'avirtual/clodex', NODE_VERSION]]);
  assert.deepStrictEqual(await p.invoke('update:info'), RELEASE);
  assert.deepStrictEqual(await p.invoke('update:releases'), [{ tag: 'v999.1.2', published_at: '2026-12-01' }]);
});

test('update check: a page chooses neither what the node fetches nor what Open update opens', async (t) => {
  const u = updates(RELEASE);
  const { port } = await hostOf(t, { updateCheck: u.check });
  const p = await page(port, 'ws-a');
  u.calls.length = 0;
  await p.invoke('update:check', 'https://evil.test/repo', { repo: 'evil/repo' });
  assert.deepStrictEqual(u.calls, [['releases', 'avirtual/clodex'], ['latest', 'avirtual/clodex', NODE_VERSION]]);
  await p.invoke('update:open', 'https://evil.test/');
  assert.deepStrictEqual(p.events('open-external'), [[RELEASE.url]]);
});

test('update check: a scheduled run every six hours tells every page, and close stops it', async (t) => {
  mock.timers.enable({ apis: ['setInterval'] });
  t.after(() => mock.timers.reset());
  const u = updates(null);
  const { web, port } = await hostOf(t, { updateCheck: u.check });
  const a = await page(port, 'ws-a');
  const b = await page(port, 'ws-b');
  assert.strictEqual(await a.invoke('update:info'), null);
  u.set(RELEASE);
  u.calls.length = 0;
  mock.timers.tick(6 * 60 * 60 * 1000 - 1);
  assert.deepStrictEqual(u.calls, []);
  mock.timers.tick(1);
  assert.strictEqual(u.calls.length, 2);
  await a.invoke('update:info');
  await b.invoke('update:info');
  const notice = { title: 'Clodex 999.1.2 is available', body: `You have ${NODE_VERSION}. Click to view the release.`, url: RELEASE.url };
  for (const p of [a, b]) {
    assert.deepStrictEqual(p.events('update-available'), [[RELEASE]]);
    assert.deepStrictEqual(p.events('update-notice').map((x) => x[0]), [notice]);
  }
  assert.strictEqual(a.events('update-notice')[0][1], b.events('update-notice')[0][1], 'one notice id across pages, so the browser shows it once');
  u.calls.length = 0;
  web.close();
  mock.timers.tick(6 * 60 * 60 * 1000);
  assert.deepStrictEqual(u.calls, []);
});

test('Check for Updates: the page that asked hears it is up to date, nobody else; a failed check is logged and sends nothing', async (t) => {
  const u = updates(null);
  const { port, errors } = await hostOf(t, { updateCheck: u.check });
  const a = await page(port, 'ws-a');
  const b = await page(port, 'ws-b');
  await a.invoke('update:check');
  await b.invoke('update:info');
  assert.deepStrictEqual(a.events('update-notice').map((x) => x[0]), [{ title: 'Clodex is up to date', body: `You're on the latest version (${NODE_VERSION}).` }]);
  assert.deepStrictEqual(b.events('update-notice'), []);
  u.set(new Error('HTTP 403'));
  await a.invoke('update:check');
  assert.deepStrictEqual(errors, ['update check failed: HTTP 403']);
  assert.strictEqual(a.events('update-notice').length, 1);
});

test('update check: Check for Updates during the start-up run shares its fetch', async (t) => {
  const u = updates(null);
  let calls = 0;
  let release = null;
  const held = new Promise((res) => { release = res; });
  const updateCheck = { ...u.check, fetchLatestUpdate: async () => { calls++; await held; return { updateInfo: null, current: NODE_VERSION }; } };
  const { port } = await hostOf(t, { updateCheck });
  const a = await page(port, 'ws-a');
  const b = await page(port, 'ws-b');
  assert.strictEqual(calls, 1, 'ENTER: the start-up run is pending');
  const asked = a.invoke('update:check');
  await a.invoke('update:info');
  release();
  await asked;
  await b.invoke('update:info');
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(a.events('update-notice').map((x) => x[0]), [{ title: 'Clodex is up to date', body: `You're on the latest version (${NODE_VERSION}).` }]);
  assert.deepStrictEqual(b.events('update-notice'), []);
});

test('update check: headless-main hands the web host the real fetchers', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'headless-main.js'), 'utf8');
  assert.match(src, /const \{ fetchLatestUpdate, refreshReleases \} = require\('\.\/update-checker'\);/);
  assert.match(src, /createWebHost\(\{[\s\S]*?\n\s*updateCheck: \{ fetchLatestUpdate, refreshReleases \},\n\s*\}\);/);
});

function bannerRig(info) {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) {
      const classes = new Set(['hidden']);
      nodes.set(id, { textContent: '', dataset: {}, classes, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, addEventListener() {} });
    }
    return nodes.get(id);
  };
  let push = null;
  const prev = { document: global.document, window: global.window };
  global.document = { getElementById: node };
  global.window = { api: { openUpdate() {}, getUpdateInfo: async () => info, onUpdateAvailable: (cb) => { push = cb; }, getDiagnostics: async () => null } };
  try { require('../renderer/banners').initBanners(); } finally { Object.assign(global, prev); }
  return { banner: node('update-banner'), text: node('update-text'), push: (x) => push(x) };
}

test('update chip: an answer with no version shows nothing; one with a version shows it', async () => {
  for (const info of [null, undefined, {}, { url: 'https://x.test' }, { version: '' }, { version: null }]) {
    const r = bannerRig(info);
    await new Promise((res) => setImmediate(res));
    r.push(info);
    assert.ok(r.banner.classes.has('hidden'), JSON.stringify(info));
    assert.strictEqual(r.text.textContent, '', JSON.stringify(info));
  }
  const asked = bannerRig({ version: '2.0.0' });
  await new Promise((res) => setImmediate(res));
  assert.deepStrictEqual([asked.text.textContent, asked.banner.classes.has('hidden')], ['Update available: v2.0.0', false]);
  const pushed = bannerRig(null);
  pushed.push({ version: '2.0.1' });
  assert.deepStrictEqual([pushed.text.textContent, pushed.banner.classes.has('hidden')], ['Update available: v2.0.1', false]);
});

const JSONL = [
  { type: 'user', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: 'what is 2+2?' } },
  { type: 'assistant', timestamp: '2026-12-01T10:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'four — чотири' }] } },
].map((r) => JSON.stringify(r)).join('\n') + '\n';

function seat(t, dir) {
  const registry = path.join(dir, 'registry');
  const src = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(src, JSONL);
  const link = pathFor(registry, 'shop', 'transcript');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(src, link);
  return {
    REGISTRY_DIR: registry, exportMarkdown, src,
    manager: { sessions: new Map([['shop', { name: 'shop', agentType: 'claude' }]]), registerWindow() {}, unregisterWindow() {}, listForWorkspace: () => [] },
  };
}

function get(port, url) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), disposition: res.headers['content-disposition'] }));
    }).on('error', reject);
  });
}

test('session export: the page is handed a download with the desktop export\'s bytes and default name, and no node path', async (t) => {
  const dir = mkTmpRoot('clx-webexp-');
  const engine = seat(t, dir);

  const saved = path.join(dir, 'desktop.md');
  const offered = [];
  const desktop = new Map();
  registerIpcHandlers({
    ...engine, fs, path, os, log: { info() {}, error() {} },
    handle: (ch, fn) => desktop.set(ch, fn), on: (ch, fn) => desktop.set(ch, fn),
    getDesktopPath: () => '/Desktop',
    showSaveDialog: async (o) => { offered.push(o.defaultPath); return { canceled: false, filePath: saved }; },
  });
  assert.deepStrictEqual(await desktop.get('session:exportMarkdown')(null, 'shop'), { ok: true, path: saved, skipped: 0 });

  const { port } = await hostOf(t, { dir, engine });
  const p = await page(port, 'ws-a');
  const before = p.frames.length;
  assert.deepStrictEqual(await p.invoke('session:exportMarkdown', 'shop'), { ok: true, skipped: 0 });
  const [[name]] = p.events('browser-download');
  const wanted = path.basename(offered[0]);
  assert.match(wanted, /^shop-\d{4}-\d\d-\d\d\.md$/);
  assert.match(name, /^[0-9a-f]{16}-shop-\d{4}-\d\d-\d\d\.md$/);
  assert.deepStrictEqual(p.frames.slice(before).map((f) => f.t), ['event', 'reply'], 'no dialog');
  assert.ok(!JSON.stringify(p.frames.slice(before)).includes(dir));
  assert.ok(!JSON.stringify(p.frames.slice(before)).includes(TOKEN));

  assert.strictEqual((await get(port, `/exports/${name}`)).status, 401);
  const got = await get(port, `/exports/${name}?token=${TOKEN}`);
  assert.strictEqual(got.status, 200);
  assert.match(got.disposition, new RegExp(`^attachment; filename="${wanted}"`));
  assert.match(got.body, /four — чотири/);
  const unstamped = (md) => {
    assert.match(md, /Exported: \d{4}-\S+\*/);
    return md.replace(/Exported: \S+\*/, 'Exported: <now>*');
  };
  assert.strictEqual(unstamped(got.body), unstamped(fs.readFileSync(saved, 'utf8')));
  assert.strictEqual((await get(port, `/exports/${name}?token=${TOKEN}`)).status, 404);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'exports')), []);
});

test('session export: a failed export answers the reason and hands the page no download', async (t) => {
  const dir = mkTmpRoot('clx-webexp-');
  const engine = { ...seat(t, dir), exportMarkdown: async () => ({ ok: false, reason: 'unwritable', code: 'ENOSPC' }) };
  const { port } = await hostOf(t, { dir, engine });
  const p = await page(port, 'ws-a');
  assert.deepStrictEqual(await p.invoke('session:exportMarkdown', 'shop'), { ok: false, error: 'transcript unwritable (ENOSPC)', reason: 'unwritable' });
  assert.deepStrictEqual(p.events('browser-download'), []);
});
