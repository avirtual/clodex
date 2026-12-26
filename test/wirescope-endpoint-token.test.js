const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');

const spawned = [];
let nextPid = 50000;
const realSpawn = cp.spawn;
cp.spawn = (cmd, args, opts) => {
  const child = new EventEmitter();
  child.pid = nextPid++;
  child.exitCode = null;
  child.killed = false;
  child.unref = () => {};
  child.kill = () => { child.killed = true; return true; };
  spawned.push({ cmd, args, opts, child });
  return child;
};

const { createWirescopeSupervisor, uvicornArgs, CODEX_AUTH_FILE_ABSENT, ENDPOINT_TOKEN_BYTES } = require('../wirescope-supervisor');
const { ProxyClient } = require('../wirescope-proxy');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createMemoryStore } = require('../memory-store');

for (const k of ['CLODEX_WIRESCOPE', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'ENDPOINT_TOKEN']) delete process.env[k];

const ROUTED = { proxyEnabled: true, proxyUrl: 'http://127.0.0.1:7800', wirescopePort: 7800, wirescopeDir: '' };
const TOKEN = 'a'.repeat(64);

function makeSup({ settings = ROUTED, probe = null } = {}) {
  const logs = [];
  const settingsWrites = [];
  const userData = mkTmpRoot('ws-token-');
  const client = Object.assign(Object.create(ProxyClient), probe ? { probe } : {});
  const { WirescopeSupervisor } = createWirescopeSupervisor({
    log: (m) => logs.push(String(m)),
    ProxyClient: client,
    getUiSettings: () => ({ get: () => settings, set: (v) => settingsWrites.push(v) }),
    getUserDataPath: () => userData,
    isPackaged: () => false,
    exec: () => { throw new Error('no exec in this test'); },
    processIdentity: (pid) => `boot:${pid}`,
    processCmdline: () => null,
    usableIdentity: (id) => id,
  });
  const sup = new WirescopeSupervisor();
  fs.mkdirSync(path.dirname(sup._pidFile()), { recursive: true });
  return { sup, logs, settingsWrites, settings };
}

function spawnOne(sup, port = 7800) {
  const before = spawned.length;
  sup._spawn('/venv/bin/python', '/src', port);
  assert.strictEqual(spawned.length, before + 1, 'ENTER: _spawn handed one child to the recorder');
  return spawned[before];
}

test('spawn env: ENDPOINT_TOKEN is 32 random bytes and differs between two app starts', () => {
  const a = spawnOne(makeSup().sup).opts.env.ENDPOINT_TOKEN;
  const b = spawnOne(makeSup().sup).opts.env.ENDPOINT_TOKEN;
  assert.strictEqual(ENDPOINT_TOKEN_BYTES, 32);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.match(b, /^[0-9a-f]{64}$/);
  assert.notStrictEqual(a, b, 'two supervisors (two app starts) must not share a token');
});

test('spawn env: the whole built env — token, absent Codex auth file, nothing else new', () => {
  const { sup } = makeSup();
  const { opts } = spawnOne(sup);
  const { logDir, warmthDb } = sup._dirs();
  assert.deepStrictEqual(opts.env, {
    ...process.env,
    PORT: '7800', LOG_DIR: logDir, WARMTH_DB: warmthDb,
    PYTHONDONTWRITEBYTECODE: '1',
    WARMTH_BLOCK_COLD_PING: process.env.WARMTH_BLOCK_COLD_PING ?? '1',
    WARMTH_LOG_FILE: process.env.WARMTH_LOG_FILE ?? '1',
    WS_SPAWNER_HINT: process.env.WS_SPAWNER_HINT ?? '1',
    WS_OMIT_DEFAULT: process.env.WS_OMIT_DEFAULT ?? 'useremail',
    STRIP_TOOLS_GLOBAL: process.env.STRIP_TOOLS_GLOBAL ?? 'EndConversation',
    STRIP_MCP_SERVERS: process.env.STRIP_MCP_SERVERS ?? 'claude_design',
    WIRESCOPE_MACHINE_INPUT_RE: process.env.WIRESCOPE_MACHINE_INPUT_RE ?? '\\[agent:(?!from (?:user|operator-assistant)\\b)',
    ENDPOINT_TOKEN: sup._endpointToken,
    CODEX_AUTH_FILE: '/dev/null/codex-auth.json',
  });
});

test('spawn env: CODEX_AUTH_FILE names a path that cannot exist', () => {
  const p = spawnOne(makeSup().sup).opts.env.CODEX_AUTH_FILE;
  assert.strictEqual(p, CODEX_AUTH_FILE_ABSENT);
  assert.strictEqual(fs.existsSync(p), false);
  assert.strictEqual(fs.statSync(path.dirname(p)).isDirectory(), false, `${path.dirname(p)} is not a directory, so nothing can be created under it`);
  assert.throws(() => fs.readFileSync(p), /ENOTDIR|ENOENT/);
});

test('token stays in memory: not in process.env, settings, the pidfile or a log line', () => {
  const { sup, logs, settingsWrites, settings } = makeSup();
  const { opts, child } = spawnOne(sup);
  const tok = opts.env.ENDPOINT_TOKEN;
  assert.strictEqual(process.env.ENDPOINT_TOKEN, undefined, 'a seat inherits process.env; the token must not be there');
  assert.deepStrictEqual(settingsWrites, []);
  assert.ok(!JSON.stringify(settings).includes(tok));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(sup._pidFile(), 'utf8')), { pid: child.pid, port: 7800, identity: `boot:${child.pid}` });
  child.emit('exit', 3, null);
  assert.match(sup.lastError, /wirescope exited \(code 3\)/, 'ENTER: the exit path wrote its error');
  assert.ok(!sup.lastError.includes(tok));
  assert.ok(logs.every((l) => !l.includes(tok)), `a log line carried the token: ${logs.join(' | ')}`);
});

test('start: a managed survivor this launch did not spawn is restarted once; a child it spawned is kept', async () => {
  const probe = async () => ({ product: 'wirescope', version: null, capabilities: { strip_mcp: { available: true, servers: ['claude_design'] } } });
  const rec = JSON.stringify({ pid: process.pid, port: 7800, identity: `boot:${process.pid}` });
  const restarts = [];

  const { sup } = makeSup({ probe });
  sup.restart = async () => { restarts.push('old'); return { ok: true, state: 'restarted' }; };
  fs.writeFileSync(sup._pidFile(), rec);
  assert.strictEqual(sup._survivorPid(), process.pid, 'ENTER: the record reads as our survivor');
  assert.deepStrictEqual(await sup.start(), { ok: true, state: 'restarted' });
  await sup.start();
  assert.deepStrictEqual(restarts, ['old'], 'once per launch, on the _upgradeTried latch');

  const fresh = makeSup({ probe }).sup;
  fresh.restart = async () => { restarts.push('fresh'); return { ok: true, state: 'restarted' }; };
  fresh._tokenedPids.add(process.pid);
  fs.writeFileSync(fresh._pidFile(), rec);
  assert.deepStrictEqual(await fresh.start(), { ok: true, state: 'managed', adopted: false });
  assert.deepStrictEqual(restarts, ['old'], 'a pid this launch spawned carries this launch\'s token and is kept');
});

function fakeProxy(tok) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const auth = req.headers.authorization || '';
    const how = auth === `Bearer ${tok}` ? 'bearer' : u.searchParams.get('token') === tok ? 'query' : auth ? 'wrong' : 'none';
    seen.push({ method: req.method, path: u.pathname, auth: how });
    res.setHeader('content-type', 'application/json');
    if (u.pathname === '/_identity') { res.end(JSON.stringify({ product: 'other' })); return; }
    if (how !== 'bearer' && how !== 'query') { res.statusCode = 401; res.end(JSON.stringify({ error: 'unauthorized' })); return; }
    if (u.pathname === '/_status') { res.end(JSON.stringify({ proxy: { version: '9.9.9' }, sessions: [] })); return; }
    res.end(JSON.stringify({ ok: true, path: u.pathname }));
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
    resolve({ seen, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) });
  }));
}

function getStatus(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
  });
}

function runHintProbe(base, tok) {
  const root = mkTmpRoot('ws-token-mem-');
  createMemoryStore(root).remember('probe-agent', { text: 'The release script bumps the version, builds the dmg and tags the commit.', scope: '' });
  const child = realSpawn(process.execPath, [
    path.join(__dirname, '..', 'scripts', 'hint-probe.js'), 'probe-agent',
    'release script bumps the version builds the dmg and tags the commit',
    `--proxy=${base}`, `--token=${tok}`, '--route=clodex-probe-agent-*',
  ], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_MEMORY_ROOT: root } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr })));
}

const CALLER_ROWS = [
  { caller: 'ProxyClient.probe fallback (supervisor, poller, session-manager, engine, auto-clear)', path: '/_status', method: 'GET',
    call: (c, b) => c.probe(b), check: (r) => assert.strictEqual(r && r.product, 'logproxy') },
  { caller: 'ProxyPoller._tick → status', path: '/_status', method: 'GET',
    call: (c, b) => c.status(b), check: (r) => assert.deepStrictEqual(r.sessions, []) },
  { caller: 'engine fetchProxyContext', path: '/_context', method: 'GET', call: (c, b) => c._getJson(b, '/_context?session=s1') },
  { caller: 'engine fetchProxyReport', path: '/_report', method: 'GET', call: (c, b) => c._getJson(b, '/_report?session=s1') },
  { caller: 'engine fetchProxyBust', path: '/_bust', method: 'GET', call: (c, b) => c.bustSeries(b, 's1') },
  { caller: 'engine maybeCompactBeforeResume', path: '/_compact', method: 'POST', call: (c, b) => c.compact(b, 's1') },
  { caller: 'engine hints POST (_reqJson)', path: '/_hints', method: 'POST', call: (c, b) => c.armHints(b, 'clodex-a-*', [{ id: 'x', text: 't', ttl_s: 1, once: true }]) },
  { caller: 'engine hints GET', path: '/_hints', method: 'GET', call: (c, b) => c.readHints(b, 'clodex-a-*') },
  { caller: 'engine hints DELETE', path: '/_hints', method: 'DELETE', call: (c, b) => c.clearHints(b, 'clodex-a-*', 'x') },
  { caller: 'session-manager spawnerHint', path: '/_hint', method: 'POST', call: (c, b) => c.spawnerHint(b, 'clodex-a', { on: true }) },
  { caller: 'session-manager registerAccount', path: '/_accounts', method: 'POST', call: (c, b) => c.registerAccount(b, '/tmp/acct') },
  { caller: 'session-manager / scratch-clone / ipc strip', path: '/_strip', method: 'POST', call: (c, b) => c.stripThinking(b, 's1', 1, false) },
  { caller: 'ipc proxy:hold', path: '/_hold', method: 'POST', call: (c, b) => c.hold(b, 's1', 1, false) },
  { caller: 'ipc wirescope:pruneInfo', path: '/_prune', method: 'GET', call: (c, b) => c.pruneInfo(b) },
  { caller: 'ipc wirescope:prune / wirescope-auto-clear', path: '/_prune', method: 'POST', call: (c, b) => c.prune(b, { olderThan: 1 }) },
  { caller: 'ProxyClient.subagentDetail', path: '/_subagents', method: 'GET', call: (c, b) => c.subagentDetail(b, 's1', 'k') },
  { caller: 'renderer proxy bar / bust-popover / render-html → /_session (web: endpointTokenUrl)', path: '/_session', method: 'GET', auth: 'query',
    call: (c, b) => getStatus(c.endpointTokenUrl(`${b}/_session?session=s1`)), check: (r) => assert.strictEqual(r, 200) },
  { caller: 'cost-popover → /_timeline (web: endpointTokenUrl)', path: '/_timeline', method: 'GET', auth: 'query',
    call: (c, b) => getStatus(c.endpointTokenUrl(`${b}/_timeline?session=s1`)), check: (r) => assert.strictEqual(r, 200) },
  { caller: 'scripts/hint-probe.js (own fetch, --token)', path: '/_hints', method: 'POST',
    call: (c, b) => runHintProbe(b, TOKEN), check: (r) => assert.match(r.stdout, /POST \/_hints\?agent=clodex-probe-agent-\* -> 200/, r.stdout + r.stderr) },
];

test('every /_ caller sends the token, and the fake proxy answers 200 only to it', async () => {
  const p = await fakeProxy(TOKEN);
  try {
    ProxyClient.setEndpointToken(p.base, TOKEN);
    for (const row of CALLER_ROWS) {
      const before = p.seen.length;
      const r = await row.call(ProxyClient, p.base);
      const hit = p.seen.slice(before).find((s) => s.path === row.path && s.method === row.method);
      assert.ok(hit, `${row.caller}: ENTER: the fake saw ${row.method} ${row.path}`);
      assert.strictEqual(hit.auth, row.auth || 'bearer', `${row.caller}: the request must carry the token`);
      if (row.check) row.check(r);
      else assert.strictEqual(r.status, 200, `${row.caller}: ${JSON.stringify(r)}`);
    }
  } finally {
    ProxyClient.setEndpointToken(null, null);
    await p.close();
  }
});

test('control: without an armed token the same fake refuses, and another origin never receives it', async () => {
  const p = await fakeProxy(TOKEN);
  const other = await fakeProxy('b'.repeat(64));
  try {
    assert.deepStrictEqual(await ProxyClient.status(p.base), { sessions: [], quota: null, authRefresh: null });
    assert.deepStrictEqual(p.seen.at(-1), { method: 'GET', path: '/_status', auth: 'none' }, 'ENTER: the bare request reached the fake');
    assert.strictEqual((await ProxyClient._getJson(p.base, '/_status')).status, 401);

    ProxyClient.setEndpointToken(p.base, TOKEN);
    await ProxyClient._getJson(other.base, '/_status');
    assert.deepStrictEqual(other.seen.at(-1), { method: 'GET', path: '/_status', auth: 'none' }, 'a different origin must not be handed the token');
    assert.strictEqual(ProxyClient.endpointAuth(`${other.base}/_session?session=x`), null);
    assert.strictEqual(ProxyClient.endpointTokenUrl(`${other.base}/_session?session=x`), `${other.base}/_session?session=x`);
    assert.strictEqual(ProxyClient.endpointAuth(`${p.base}/_session?session=x`), `Bearer ${TOKEN}`);
    assert.strictEqual(ProxyClient.endpointAuth('not a url'), null);
  } finally {
    ProxyClient.setEndpointToken(null, null);
    await p.close();
    await other.close();
  }
});

test('_spawn arms ProxyClient for the spawned port only', () => {
  const { sup } = makeSup();
  try {
    spawnOne(sup, 7801);
    assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7801/_status'), `Bearer ${sup._endpointToken}`);
    assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7800/_status'), null);
  } finally {
    ProxyClient.setEndpointToken(null, null);
  }
});

test('source: the web view gets a tokened dashboard url; an armed-origin app:openExternal opens the Clodex window; that window sends the header', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.ok(read('web-host.js').includes('openWirescopeWindow: (url) => openExternal(engine.ProxyClient.endpointTokenUrl(url)),'));
  assert.ok(read('ipc-handlers.js').includes("handle('app:openExternal', (_e, url) => {\n    if (typeof url !== 'string' || !/^https?:\\/\\//i.test(url)) return;\n    if (ProxyClient.endpointAuth(url)) openWirescopeWindow(url);\n    else openExternal(url);"));
  const main = read('main.js');
  assert.ok(main.includes('session.fromPartition(WIRESCOPE_PARTITION).webRequest.onBeforeSendHeaders('));
  assert.ok(main.includes('engine.ProxyClient.headerAllowed(top, details.url) ? engine.ProxyClient.endpointAuth(details.url) : null'));
  assert.ok(main.includes("if (!(engine && engine.ProxyClient.dashboardPage(url))) { openRemoteWindow('wirescope:ext', url, opts); return; }"));
  assert.ok(main.includes("if (existing && !existing.isDestroyed() && !engine.ProxyClient.endpointAuth(existing.webContents.getURL())) existing.destroy();"));
  assert.ok(main.includes("openRemoteWindow('wirescope', url, { ...opts, partition: WIRESCOPE_PARTITION });"));
});

const PEER_LINK = 'http://127.0.0.1:7800/_ping?session=s&force=1#/_session?session=x';
const ROUTING_ROWS = [
  { what: 'session dashboard', url: 'http://127.0.0.1:7800/_session?session=x', tokened: true },
  { what: 'timeline dashboard, trailing slash', url: 'http://localhost:7800/_timeline/?session=x', tokened: true },
  { what: 'a peer base that is itself a control URL', url: PEER_LINK, tokened: false },
  { what: 'a control URL with the dashboard path in its query', url: 'http://127.0.0.1:7800/_end?session=s&z=/_session?session=x', tokened: false },
  { what: 'an armed-origin admin page is not a link Clodex makes', url: 'http://127.0.0.1:7800/_admin', tokened: false },
  { what: 'a forward route', url: 'http://127.0.0.1:7800/v1/models', tokened: false },
  { what: 'a foreign origin dashboard', url: 'http://localhost:7811/_session?session=x', tokened: false },
];

test('only the two dashboard pages Clodex links get the tokened window or a ?token= url', () => {
  ProxyClient.setEndpointToken('http://127.0.0.1:7800', TOKEN);
  try {
    for (const row of ROUTING_ROWS) {
      assert.strictEqual(ProxyClient.dashboardPage(row.url), row.tokened, row.what);
      const out = ProxyClient.endpointTokenUrl(row.url);
      assert.strictEqual(out.includes('token='), row.tokened, `endpointTokenUrl: ${row.what}`);
      if (!row.tokened) assert.strictEqual(out, row.url);
    }
    assert.strictEqual(ProxyClient.endpointAuth(PEER_LINK), `Bearer ${TOKEN}`, 'ENTER: the peer link is on the armed origin, so only the page check keeps it out');
  } finally {
    ProxyClient.setEndpointToken(null, null);
  }
});

test('a localhost proxyUrl is the same managed proxy: the token armed at 127.0.0.1 is sent to it', async () => {
  const p = await fakeProxy(TOKEN);
  const port = new URL(p.base).port;
  try {
    ProxyClient.setEndpointToken(`http://127.0.0.1:${port}`, TOKEN);
    assert.deepStrictEqual(await ProxyClient.status(`http://localhost:${port}`), { sessions: [], quota: null, authRefresh: null });
    assert.deepStrictEqual(p.seen.at(-1), { method: 'GET', path: '/_status', auth: 'bearer' });
    assert.strictEqual(await getStatus(ProxyClient.endpointTokenUrl(`http://localhost:${port}/_session?session=s1`)), 200);
    assert.deepStrictEqual(p.seen.at(-1), { method: 'GET', path: '/_session', auth: 'query' });
    assert.strictEqual(ProxyClient.endpointAuth(`http://[::1]:${port}/_status`), null, 'the proxy binds IPv4 only; a [::1] listener is never ours');
    assert.strictEqual(ProxyClient.endpointAuth(`http://127.0.0.1:${Number(port) + 1}/_status`), null, 'another port is another proxy');
    assert.strictEqual(ProxyClient.endpointAuth(`https://127.0.0.1:${port}/_status`), null, 'another protocol is another proxy');
    assert.strictEqual(ProxyClient.endpointAuth(`http://host.docker.internal:${port}/_status`), null);
  } finally {
    ProxyClient.setEndpointToken(null, null);
    await p.close();
  }
});

const HEADER_ROWS = [
  { what: 'first load (empty top) → session dashboard', top: '', url: 'http://127.0.0.1:7800/_session?session=s', allowed: true },
  { what: 'first load → timeline dashboard', top: '', url: 'http://localhost:7800/_timeline?session=s', allowed: true },
  { what: 'first load → a control URL on the armed origin', top: '', url: 'http://127.0.0.1:7800/_ping?session=s&force=1#/_session?session=x', allowed: false },
  { what: 'first load → /_end with the dashboard path in its query', top: '', url: 'http://127.0.0.1:7800/_end?session=s&z=/_session?session=x', allowed: false },
  { what: 'first load → /_status', top: '', url: 'http://127.0.0.1:7800/_status', allowed: false },
  { what: 'about:blank top → dashboard', top: 'about:blank', url: 'http://127.0.0.1:7800/_session?session=s', allowed: false },
  { what: 'armed top → armed subresource', top: 'http://localhost:7800/_admin', url: 'http://127.0.0.1:7800/_ping?session=s&force=1', allowed: true },
  { what: 'armed top → a forward route on the armed origin', top: 'http://127.0.0.1:7800/_session?session=s', url: 'http://127.0.0.1:7800/v1/models', allowed: false },
  { what: 'foreign top → armed url', top: 'http://localhost:7811/_session?session=s', url: 'http://127.0.0.1:7800/_ping?session=s&force=1', allowed: false },
  { what: 'armed top → foreign url', top: 'http://127.0.0.1:7800/_admin', url: 'http://localhost:7811/_status', allowed: false },
  { what: 'no webContents (null top) → armed url', top: null, url: 'http://127.0.0.1:7800/_status', allowed: false },
  { what: 'first load → foreign url', top: '', url: 'https://example.com/x', allowed: false },
];

test('the wirescope window attaches the header to a first load only for a dashboard page, and from an armed page only to /_ requests', () => {
  ProxyClient.setEndpointToken('http://127.0.0.1:7800', TOKEN);
  try {
    for (const row of HEADER_ROWS) {
      assert.strictEqual(ProxyClient.headerAllowed(row.top, row.url), row.allowed, row.what);
    }
  } finally {
    ProxyClient.setEndpointToken(null, null);
  }
  assert.strictEqual(ProxyClient.headerAllowed('', 'http://127.0.0.1:7800/_status'), false, 'nothing armed → never');
});

test('stop() and an external adoption disarm the token; an external tokened proxy is explained', async () => {
  const { sup } = makeSup();
  spawnOne(sup, 7802);
  assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7802/_status'), `Bearer ${sup._endpointToken}`, 'ENTER: armed by the spawn');
  sup.stop();
  assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7802/_status'), null, 'stop() must disarm');

  const probe = async () => ({ product: 'wirescope', version: 'v9', capabilities: { endpoint_token: true } });
  const ext = makeSup({ probe }).sup;
  ProxyClient.setEndpointToken('http://127.0.0.1:7800', TOKEN);
  assert.deepStrictEqual(await ext.start(), { ok: true, state: 'external', adopted: true });
  assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7800/_status'), null, 'an external proxy is never sent the token');
  assert.strictEqual(ext.lastError, 'proxy on port 7800 needs a control-page token this Clodex does not hold — started by another Clodex or by hand');

  const open = makeSup({ probe: async () => ({ product: 'wirescope', version: 'v9', capabilities: {} }) }).sup;
  assert.deepStrictEqual(await open.start(), { ok: true, state: 'external', adopted: true });
  assert.strictEqual(open.lastError, null, 'an open external proxy needs no explanation');
});

test('start() re-arms the token once ownership of a pid this launch spawned is proven again', async () => {
  const probe = async () => ({ product: 'wirescope', version: null, capabilities: { endpoint_token: true, strip_mcp: { available: true, servers: ['claude_design'] } } });
  const { sup } = makeSup({ probe });
  sup._tokenedPids.add(process.pid);
  const rec = JSON.stringify({ pid: process.pid, port: 7800, identity: `boot:${process.pid}` });
  fs.writeFileSync(sup._pidFile(), rec);
  assert.deepStrictEqual(await sup.start(), { ok: true, state: 'managed', adopted: false });
  assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7800/_status'), `Bearer ${sup._endpointToken}`, 'ENTER: armed while managed');

  const survivor = sup._survivorPid;
  sup._survivorPid = () => null;
  sup._reclaimPidFile = () => null;
  assert.deepStrictEqual(await sup.start(), { ok: true, state: 'external', adopted: true });
  assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7800/_status'), null, 'ENTER: one failed ownership proof disarms');

  sup._survivorPid = survivor;
  assert.deepStrictEqual(await sup.start(), { ok: true, state: 'managed', adopted: false });
  assert.strictEqual(ProxyClient.endpointAuth('http://127.0.0.1:7800/_status'), `Bearer ${sup._endpointToken}`, 'the next proven start() arms again');
  assert.strictEqual(sup.lastError, null);
  ProxyClient.setEndpointToken(null, null);
});

test('uvicorn runs without an access log, so a ?token= page open never lands in uvicorn.log', () => {
  assert.deepStrictEqual(uvicornArgs(7800, {}), ['-m', 'uvicorn', 'logproxy:app', '--host', '127.0.0.1', '--port', '7800', '--no-access-log']);
});

test.after(() => { cp.spawn = realSpawn; });
