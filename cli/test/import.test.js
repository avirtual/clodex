'use strict';
// import.test.js — `create node --import` from a FIXTURE userData dir (never the real
// one). Covers: env-file parse, userData resolution (flag/env/both-exist mtime),
// peer-row → entry mapping (ssh/url/disabled/tokenless), sandbox registry sweep,
// collision skip vs --force, dry-run writes nothing, and the never-tunnel
// invariant (an argv-shaped store field is refused, never imported).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const imp = require('../src/import');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

// Build a fixture userData dir with a ui-settings.json and optional env files.
function fixture({ ui = {}, remoteToken = null, sandboxTokens = {}, composeWire = {} } = {}) {
  const dir = mkTmpRoot('clx-ud-');
  fs.writeFileSync(path.join(dir, 'ui-settings.json'), JSON.stringify(ui));
  if (remoteToken != null) fs.writeFileSync(path.join(dir, 'remote.env'), `CLODEX_REMOTE_TOKEN=${remoteToken}\n`, { mode: 0o600 });
  for (const [subdir, tok] of Object.entries(sandboxTokens)) {
    fs.mkdirSync(path.join(dir, subdir), { recursive: true });
    fs.writeFileSync(path.join(dir, subdir, 'auth.env'), `CLODEX_REMOTE_TOKEN=${tok}\n`, { mode: 0o600 });
  }
  for (const [subdir, port] of Object.entries(composeWire)) {
    fs.mkdirSync(path.join(dir, subdir), { recursive: true });
    fs.writeFileSync(path.join(dir, subdir, 'compose.yaml'), [
      'services:', '  box:', '    ports:',
      `      - "127.0.0.1:${port - 7820 + 8080}:8080"`,
      `      - "127.0.0.1:${port - 7820 + 7800}:7800"`,
      `      - "127.0.0.1:${port}:7900"`,
      '    environment:', '',
    ].join('\n'));
  }
  return dir;
}

// ── leaf: env-file parse ─────────────────────────────────────────────────────
test('parseEnvFile: KEY=value, ignores blanks/comments/leading-=, missing→{}', () => {
  const dir = mkTmpRoot('clx-env-');
  const f = path.join(dir, 'x.env');
  fs.writeFileSync(f, 'CLODEX_REMOTE_TOKEN=abc123\n\n=nope\nBARE\nOTHER=v=w\n');
  assert.deepStrictEqual(imp.parseEnvFile(f), { CLODEX_REMOTE_TOKEN: 'abc123', OTHER: 'v=w' });
  assert.deepStrictEqual(imp.parseEnvFile(path.join(dir, 'absent')), {});
});

// ── leaf: userData resolution ────────────────────────────────────────────────
test('resolveDataDir: --data-dir wins; absent → NOTFOUND', () => {
  const dir = fixture({ ui: { remotePort: 7900 } });
  assert.strictEqual(imp.resolveDataDir({ dataDirFlag: dir, env: {} }).dir, dir);
  assert.throws(() => imp.resolveDataDir({ dataDirFlag: '/no/such/dir', env: {} }), (e) => { assert.strictEqual(e.exitCode, 5); return true; });
});

test('resolveDataDir: CLODEX_DATA_DIR between flag and defaults', () => {
  const dir = fixture({ ui: {} });
  const r = imp.resolveDataDir({ env: { CLODEX_DATA_DIR: dir } });
  assert.strictEqual(r.dir, dir);
  assert.strictEqual(r.source, 'CLODEX_DATA_DIR');
});

test('resolveDataDir: both Clodex+clodex exist → newest ui-settings mtime wins, noted', () => {
  const home = mkTmpRoot('clx-home-');
  const base = path.join(home, 'Library', 'Application Support');
  const packaged = path.join(base, 'Clodex');
  const dev = path.join(base, 'clodex');
  fs.mkdirSync(packaged, { recursive: true }); fs.mkdirSync(dev, { recursive: true });
  fs.writeFileSync(path.join(packaged, 'ui-settings.json'), '{}');
  fs.writeFileSync(path.join(dev, 'ui-settings.json'), '{}');
  // On a case-INSENSITIVE volume (macOS default) `Clodex` and `clodex` are the
  // SAME directory — a real nuance: the packaged/dev userData collapse to one,
  // so there is nothing to tiebreak and the resolver just returns it. The mtime
  // tiebreak only bites on a case-SENSITIVE volume; assert it there.
  const caseSensitive = !fs.existsSync(path.join(base, 'CLODEX-probe')) &&
    (() => { try { fs.mkdirSync(path.join(base, 'CaseProbe')); const collides = fs.existsSync(path.join(base, 'caseprobe')); fs.rmdirSync(path.join(base, 'CaseProbe')); return !collides; } catch { return false; } })();
  if (!caseSensitive) {
    const r = imp.resolveDataDir({ env: {}, platform: 'darwin', home });
    assert.ok(r.dir === packaged || r.dir === dev);
    return;
  }
  // make dev newer by pushing packaged into the past (numeric seconds — the
  // Date form no-ops on some filesystems).
  const olderSec = (Date.now() - 10000) / 1000;
  fs.utimesSync(path.join(packaged, 'ui-settings.json'), olderSec, olderSec);
  const r = imp.resolveDataDir({ env: {}, platform: 'darwin', home });
  assert.strictEqual(r.dir, dev);
  assert.match(r.note, /picked the newest/);
});

test('platformDataDirs: covers both names per platform', () => {
  const home = '/h';
  assert.deepStrictEqual(imp.platformDataDirs({}, 'darwin', home), [
    '/h/Library/Application Support/Clodex', '/h/Library/Application Support/clodex',
  ]);
  assert.deepStrictEqual(imp.platformDataDirs({ XDG_CONFIG_HOME: '/x' }, 'linux', home), ['/x/Clodex', '/x/clodex']);
  // path.join uses the HOST separator (this suite runs on posix), so build the
  // expected the same way rather than hard-coding backslashes.
  assert.deepStrictEqual(imp.platformDataDirs({ APPDATA: 'C:\\d' }, 'win32', home), [path.join('C:\\d', 'Clodex'), path.join('C:\\d', 'clodex')]);
});

// ── leaf: candidate collection ───────────────────────────────────────────────
test('collect: local engine → url+token; wire-off adds a warning reason', () => {
  const dir = fixture({ ui: { remoteEnabled: false, remotePort: 7911 }, remoteToken: 'sek' });
  const cands = imp.collectCandidates(dir, { env: {} });
  const local = cands.find((c) => c.name === 'local');
  assert.deepStrictEqual(local.entry, { url: 'http://127.0.0.1:7911', token: 'sek' });
  assert.strictEqual(local.tokenState, 'set');
  assert.match(local.reason, /wire is OFF/);
});

test('collect: local engine reads the token file, wins over the plain variable, falls back when it is unreadable', () => {
  const dir = fixture({ ui: { remotePort: 7911 }, remoteToken: 'FAKEenvfile' });
  const file = path.join(dir, 'remote-token');
  fs.writeFileSync(file, 'FAKEfile\n', { mode: 0o600 });
  const token = (env) => imp.localEngine(dir, undefined, env).token;
  assert.strictEqual(token({ CLODEX_REMOTE_TOKEN_FILE: file }), 'FAKEfile');
  assert.strictEqual(token({ CLODEX_REMOTE_TOKEN_FILE: file, CLODEX_REMOTE_TOKEN: 'FAKEplain' }), 'FAKEfile');
  assert.strictEqual(token({ CLODEX_REMOTE_TOKEN_FILE: `${file}.gone`, CLODEX_REMOTE_TOKEN: 'FAKEplain' }), 'FAKEplain');
  assert.strictEqual(token({ CLODEX_REMOTE_TOKEN_FILE: `${file}.gone` }), 'FAKEenvfile');
});

test('collect: a peer with no usable name is reported by its url without the credentials', () => {
  const peers = [{ id: 'no name', label: '', url: 'http://u:FAKEpass@h.test:7900/x' }, { id: 'no name', label: 'me@work now', sshHost: 'h' }];
  const rows = imp.collectCandidates(fixture({ ui: { peers } }), { env: {} }).filter((c) => /not a valid node name/.test(c.reason));
  assert.deepStrictEqual(rows.map((r) => r.name), ['http://h.test:7900/x', 'me@work now']);
});

test('collect: local defaults port 7900 when absent, no token → tokenState none', () => {
  const dir = fixture({ ui: {} });
  const local = imp.collectCandidates(dir, { env: {} }).find((c) => c.name === 'local');
  assert.deepStrictEqual(local.entry, { url: 'http://127.0.0.1:7900' });
  assert.strictEqual(local.tokenState, 'none');
});

test('collect: inside a box, env CLODEX_REMOTE_TOKEN with no remote.env seeds local with that token', () => {
  const dir = fixture({ ui: {} });
  const local = imp.collectCandidates(dir, { env: { CLODEX_REMOTE_TOKEN: 'box-tok' } }).find((c) => c.name === 'local');
  assert.deepStrictEqual(local.entry, { url: 'http://127.0.0.1:7900', token: 'box-tok' });
  assert.strictEqual(local.tokenState, 'set');
});

test('collect: env CLODEX_REMOTE_TOKEN wins over the remote.env token', () => {
  const dir = fixture({ ui: {}, remoteToken: 'file-tok' });
  const local = imp.collectCandidates(dir, { env: { CLODEX_REMOTE_TOKEN: 'env-tok' } }).find((c) => c.name === 'local');
  assert.strictEqual(local.entry.token, 'env-tok');
  assert.strictEqual(local.tokenState, 'set');
});

test('collect: a whitespace-only env CLODEX_REMOTE_TOKEN falls back to the remote.env token', () => {
  const dir = fixture({ ui: {}, remoteToken: 'file-tok' });
  const local = imp.collectCandidates(dir, { env: { CLODEX_REMOTE_TOKEN: '  \t ' } }).find((c) => c.name === 'local');
  assert.strictEqual(local.entry.token, 'file-tok');
  assert.strictEqual(local.tokenState, 'set');
});

test('collect: peers → ssh/url mapping; disabled skipped; tokenless imports', () => {
  const dir = fixture({ ui: { peers: [
    { id: 'a', label: 'work', sshHost: 'user@box', remotePort: 7900, token: 'tk' },
    { id: 'b', label: 'lan', url: 'http://10.0.0.5:7900' },
    { id: 'c', label: 'paused', url: 'http://x', disabled: true },
    { id: 'd', label: 'alt', sshHost: 'h2', remotePort: 7950 },
  ] } });
  const cands = imp.collectCandidates(dir);
  const by = (n) => cands.find((c) => c.name === n);
  assert.deepStrictEqual(by('work').entry, { ssh: 'user@box', token: 'tk' }); // 7900 default omitted
  assert.strictEqual(by('work').tokenState, 'set');
  assert.deepStrictEqual(by('lan').entry, { url: 'http://10.0.0.5:7900' });
  assert.strictEqual(by('lan').tokenState, 'none');
  assert.strictEqual(by('paused').action, 'skip');
  assert.match(by('paused').reason, /disabled/);
  assert.deepStrictEqual(by('alt').entry, { ssh: 'h2', remotePort: 7950 }); // non-default port kept
});

test('collect: NEVER-TUNNEL — an argv-shaped transport field is refused, not imported', () => {
  // A hostile/garbled store row whose url is an ARRAY (argv). safeTransport
  // rejects non-strings; neither ssh nor url is usable → skip with a reason.
  const dir = fixture({ ui: { peers: [
    { id: 'evil', label: 'evil', url: ['sh', '-c', 'rm -rf ~'] },
    { id: 'evil2', label: 'evil2', sshHost: ['ssh', 'x'] },
  ] } });
  const cands = imp.collectCandidates(dir);
  for (const n of ['evil', 'evil2']) {
    const c = cands.find((x) => x.name === n);
    assert.strictEqual(c.action, 'skip');
    assert.match(c.reason, /refused/);
    assert.strictEqual(c.entry, undefined);
  }
  // and no candidate anywhere carries a tunnel key
  assert.ok(cands.every((c) => !c.entry || c.entry.tunnel === undefined));
});

test('collect: sandboxes from the boxes registry — per-box wirePort + auth.env token', () => {
  const dir = fixture({
    ui: { boxes: [
      { id: 'sandbox', label: 'sandbox', config: {} },                 // default 7820, subdir 'sandbox'
      { id: 'solo', label: 'solo', config: { wirePort: 7830 } },       // subdir 'sandbox-solo'
      { id: 'notoken', label: 'notoken', config: {} },                 // no auth.env → skip
    ] },
    sandboxTokens: { sandbox: 'boxTokA', 'sandbox-solo': 'boxTokB' },
  });
  const cands = imp.collectCandidates(dir);
  const by = (n) => cands.find((c) => c.name === n);
  assert.deepStrictEqual(by('sandbox').entry, { url: 'http://127.0.0.1:7820', token: 'boxTokA' });
  assert.deepStrictEqual(by('solo').entry, { url: 'http://127.0.0.1:7830', token: 'boxTokB' });
  assert.strictEqual(by('notoken').action, 'skip');
  assert.match(by('notoken').reason, /no auth\.env/);
});

test('collect: a sandbox takes its PUBLISHED wire port from compose.yaml, not config.wirePort', () => {
  const dir = fixture({
    ui: { boxes: [
      { id: 'a', label: 'a', config: { wirePort: 7820 } },
      { id: 'b', label: 'b', config: { wirePort: 7820 } },
      { id: 'c', label: 'c', config: { wirePort: 7840 } },
    ] },
    sandboxTokens: { 'sandbox-a': 'TA', 'sandbox-b': 'TB', 'sandbox-c': 'TC' },
    composeWire: { 'sandbox-a': 7820, 'sandbox-b': 7821 },
  });
  const cands = imp.collectCandidates(dir, { env: {} });
  const by = (n) => cands.find((c) => c.name === n);
  assert.ok(by('b'), 'ENTER: a row for b');
  assert.deepStrictEqual(by('b').entry, { url: 'http://127.0.0.1:7821', token: 'TB' });
  assert.match(by('b').reason, /from compose\.yaml/);
  assert.deepStrictEqual(by('a').entry, { url: 'http://127.0.0.1:7820', token: 'TA' });
  assert.deepStrictEqual(by('c').entry, { url: 'http://127.0.0.1:7840', token: 'TC' });
  assert.match(by('c').reason, /compose\.yaml absent/);
});

test('collect: a non-loopback wire publish in compose.yaml is ignored, config port kept', () => {
  const dir = fixture({
    ui: { boxes: [{ id: 'open', label: 'open', config: { wirePort: 7830 } }] },
    sandboxTokens: { 'sandbox-open': 'TO' },
  });
  fs.writeFileSync(path.join(dir, 'sandbox-open', 'compose.yaml'),
    'services:\n  box:\n    ports:\n      - "0.0.0.0:7821:7900"\n');
  const row = imp.collectCandidates(dir, { env: {} }).find((c) => c.name === 'open');
  assert.ok(row, 'ENTER: a row for open');
  assert.deepStrictEqual(row.entry, { url: 'http://127.0.0.1:7830', token: 'TO' });
  assert.strictEqual(imp.publishedWirePort(dir, 'sandbox-open'), null);
});

test('applyImport: same token, drifted url → refreshed without --force; any other collision skips', () => {
  const store = { current: 'local', contexts: { box: { url: 'http://127.0.0.1:7820', token: 'T' } } };
  const drift = imp.applyImport(store, [
    { name: 'box', entry: { url: 'http://127.0.0.1:7821', token: 'T' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  const r = drift.results.find((x) => x.name === 'box');
  assert.strictEqual(r.result, 'refreshed');
  assert.strictEqual(r.reason, 'url drifted http://127.0.0.1:7820 → http://127.0.0.1:7821');
  assert.deepStrictEqual(drift.store, { current: 'local', contexts: { box: { url: 'http://127.0.0.1:7821', token: 'T' } } });
  assert.match(imp.renderReport(drift.results, { dir: '/x', source: 'flag' }), /1 context\(s\) written, 0 skipped/);

  for (const entry of [
    { url: 'http://127.0.0.1:7820', token: 'U' },
    { url: 'http://127.0.0.1:7821', token: 'U' },
  ]) {
    const out = imp.applyImport(store, [{ name: 'box', entry, action: 'add', tokenState: 'set' }], { force: false });
    const row = out.results.find((x) => x.name === 'box');
    assert.strictEqual(row.result, 'skipped');
    assert.match(row.reason, /--force to overwrite/);
    assert.deepStrictEqual(out.store.contexts.box, { url: 'http://127.0.0.1:7820', token: 'T' });
  }
});


test('applyImport: ssh drift under an equal token refreshes the transport in place', () => {
  const store = { current: 'local', contexts: { work: { ssh: '192.168.0.217', token: 'W' } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: '192.168.68.53', token: 'W' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'refreshed');
  assert.strictEqual(out.results[0].reason, 'ssh drifted 192.168.0.217 → 192.168.68.53');
  assert.deepStrictEqual(out.store, { current: 'local', contexts: { work: { ssh: '192.168.68.53', token: 'W' } } });
  assert.match(imp.renderReport(out.results, { dir: '/x', source: 'flag' }), /1 context\(s\) written, 0 skipped/);
});

test('applyImport: ssh drift with no token on either side refreshes', () => {
  const store = { current: null, contexts: { work: { ssh: 'old-host' } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'new-host' }, action: 'add', tokenState: 'none' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'refreshed');
  assert.deepStrictEqual(out.store.contexts.work, { ssh: 'new-host' });
});

test('applyImport: ssh drift keeps webPort and deploy, and the ssh deploy host follows the new address', () => {
  const store = { current: null, contexts: { work: {
    ssh: 'u@old-host', remotePort: 7901, token: 'W', webPort: 7950, deploy: { flavor: 'ssh', host: 'u@old-host' },
  } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'u@new-host', remotePort: 7901, token: 'W' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'refreshed');
  assert.deepStrictEqual(out.store.contexts.work, {
    ssh: 'u@new-host', remotePort: 7901, token: 'W', webPort: 7950, deploy: { flavor: 'ssh', host: 'u@new-host' },
  });
});

test('applyImport: ssh drift rewrites a docker deploy dockerHost on the old address, keeping its port', () => {
  const store = { current: null, contexts: { work: {
    ssh: 'u@old-host', deploy: { flavor: 'docker', container: 'clodex-work', dockerHost: 'ssh://u@old-host:2222' },
  } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'u@new-host' }, action: 'add', tokenState: 'none' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'refreshed');
  assert.deepStrictEqual(out.store.contexts.work, {
    ssh: 'u@new-host', deploy: { flavor: 'docker', container: 'clodex-work', dockerHost: 'ssh://u@new-host:2222' },
  });
});

test('applyImport: a deploy host naming another machine is left alone on ssh drift', () => {
  const store = { current: null, contexts: { work: { ssh: 'old-host', deploy: { flavor: 'ssh', host: 'jump-host' } } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'new-host' }, action: 'add', tokenState: 'none' },
  ], { force: false });
  assert.deepStrictEqual(out.store.contexts.work, { ssh: 'new-host', deploy: { flavor: 'ssh', host: 'jump-host' } });
});

test('applyImport: a stored explicit remotePort 7900 is not drift against an imported default', () => {
  const store = { current: null, contexts: { work: { ssh: 'host', remotePort: 7900, token: 'W' } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'host', token: 'W' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'skipped');
  assert.strictEqual(out.results[0].reason, 'exists, skipped — --force to overwrite');
  assert.deepStrictEqual(out.store.contexts.work, { ssh: 'host', remotePort: 7900, token: 'W' });
});

test('applyImport: a stored tunnel context meeting an imported ssh entry names both kinds', () => {
  const store = { current: null, contexts: { work: { tunnel: ['ssh', '-N', 'x'], token: 'W' } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'host', token: 'W' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'skipped');
  assert.strictEqual(out.results[0].reason, 'transport kind changed tunnel → ssh, skipped — --force to overwrite');
});

test('applyImport: ssh drift under a different token is skipped and the stored entry kept', () => {
  const store = { current: null, contexts: { work: { ssh: 'old-host', token: 'W' } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'new-host', token: 'X' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'skipped');
  assert.strictEqual(out.results[0].reason, 'exists, skipped — --force to overwrite');
  assert.deepStrictEqual(out.store.contexts.work, { ssh: 'old-host', token: 'W' });
});

test('applyImport: a transport kind change ssh → url is skipped naming both kinds', () => {
  const store = { current: null, contexts: { work: { ssh: 'old-host', token: 'W' } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { url: 'http://10.0.0.5:7900', token: 'W' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'skipped');
  assert.strictEqual(out.results[0].reason, 'transport kind changed ssh → url, skipped — --force to overwrite');
  assert.deepStrictEqual(out.store.contexts.work, { ssh: 'old-host', token: 'W' });
});

test('applyImport: an identical entry is skipped and nothing is written', () => {
  const store = { current: null, contexts: { work: { ssh: 'host', token: 'W', webPort: 7950 } } };
  const out = imp.applyImport(store, [
    { name: 'work', entry: { ssh: 'host', token: 'W' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].result, 'skipped');
  assert.strictEqual(out.results[0].reason, 'exists, skipped — --force to overwrite');
  assert.deepStrictEqual(out.store.contexts.work, { ssh: 'host', token: 'W', webPort: 7950 });
  assert.match(imp.renderReport(out.results, { dir: '/x', source: 'flag' }), /0 context\(s\) written, 1 skipped/);
});
// ── applyImport: collisions, force, current untouched ────────────────────────
test('applyImport: collision skips by default, --force overwrites, current untouched', () => {
  const store = { current: 'local', contexts: { local: { url: 'http://old', token: 'OLD' }, other: { url: 'http://o' } } };
  const cands = [
    { name: 'local', entry: { url: 'http://new' }, action: 'add', tokenState: 'none' },
    { name: 'fresh', entry: { url: 'http://f' }, action: 'add', tokenState: 'none' },
  ];
  const noForce = imp.applyImport(store, cands, { force: false });
  assert.strictEqual(noForce.store.contexts.local.url, 'http://old'); // kept
  assert.strictEqual(noForce.store.contexts.fresh.url, 'http://f');
  assert.strictEqual(noForce.results.find((r) => r.name === 'local').result, 'skipped');
  assert.strictEqual(noForce.store.current, 'local'); // untouched

  const forced = imp.applyImport(store, cands, { force: true });
  assert.strictEqual(forced.store.contexts.local.url, 'http://new');
  assert.strictEqual(forced.results.find((r) => r.name === 'local').result, 'overwritten');
  assert.strictEqual(forced.store.current, 'local');
});

test('import refuses a peer whose label, host and id are all unusable, with a visible skip row', () => {
  const dir = fixture({ ui: { peers: [
    { id: 'bad id', label: 'My Box', host: 'my box', sshHost: 'box1' },
    { id: 'prototype', label: '__proto__', url: 'http://x' },
    { label: 'constructor', url: 'http://y' },
  ] } });
  const cands = imp.collectCandidates(dir, { env: {} });
  for (const n of ['My Box', '__proto__', 'constructor']) {
    const row = cands.find((c) => c.name === n);
    assert.ok(row, `a row for ${n}`);
    assert.strictEqual(row.action, 'skip', n);
    assert.match(row.reason, /node name/);
    assert.strictEqual(row.entry, undefined);
  }
});

test('a peer with a spaced label is keyed on its host, then its id', () => {
  const dir = fixture({ ui: { peers: [
    { id: 'team-avh', label: 'avh team', host: 'team-avh', url: 'http://127.0.0.1:7830' },
    { id: 'team-x', label: 'x team', host: 'x box', url: 'http://127.0.0.1:7840' },
  ] } });
  const cands = imp.collectCandidates(dir, { env: {} });
  const avh = cands.find((c) => c.name === 'team-avh');
  assert.ok(avh, 'ENTER: a row keyed team-avh');
  assert.strictEqual(avh.action, 'add');
  assert.deepStrictEqual(avh.entry, { url: 'http://127.0.0.1:7830' });
  const x = cands.find((c) => c.name === 'team-x');
  assert.ok(x, 'ENTER: a row keyed team-x');
  assert.strictEqual(x.action, 'add');
  assert.ok(!cands.some((c) => c.name === 'avh team' || c.name === 'x team'));
});

test('a peer with no string label and an argv sshHost still yields a visible refused skip row', () => {
  const dir = fixture({ ui: { peers: [{ sshHost: ['sh', '-c', 'x'] }] } });
  const cands = imp.collectCandidates(dir, { env: {} });
  assert.strictEqual(cands.length, 2);
  const row = cands.find((c) => c.name !== 'local');
  assert.strictEqual(row.action, 'skip');
  assert.match(row.reason, /refused/);
  assert.strictEqual(row.name, '(unnamed peer)');
});

test('a box id outside the box-id grammar is skipped, not path-joined', () => {
  const dir = fixture({ ui: { boxes: [{ id: '../x' }] }, sandboxTokens: { 'sandbox-../x': 't' } });
  const cands = imp.collectCandidates(dir, { env: {} });
  const row = cands.find((c) => c.name === '../x');
  assert.ok(row);
  assert.strictEqual(row.action, 'skip');
  assert.match(row.reason, /box id/);
  assert.strictEqual(row.entry, undefined);
});

test('applyImport flags a duplicate candidate name within one run instead of overwriting the earlier candidate', () => {
  const store = { current: null, contexts: {} };
  const cands = [
    { name: 'local', entry: { url: 'http://127.0.0.1:7900' }, action: 'add', tokenState: 'none' },
    { name: 'local', entry: { url: 'http://peer:7900' }, action: 'add', tokenState: 'none' },
  ];
  for (const force of [true, false]) {
    const { store: next, results } = imp.applyImport(store, cands, { force });
    assert.strictEqual(next.contexts.local.url, 'http://127.0.0.1:7900');
    assert.strictEqual(results[0].result, 'added');
    assert.strictEqual(results[1].result, 'skipped');
    assert.match(results[1].reason, /duplicate/);
  }
  const pre = { current: null, contexts: { local: { url: 'http://old' } } };
  const forced = imp.applyImport(pre, cands, { force: true });
  assert.strictEqual(forced.results[0].result, 'overwritten');
  assert.match(forced.results[1].reason, /duplicate/);
  assert.strictEqual(forced.store.contexts.local.url, 'http://127.0.0.1:7900');
});

// ── end-to-end through main.run against a fixture + a tmp contexts file ───────
function tmpCtxFile() {
  return path.join(mkTmpRoot('clx-cf-'), 'contexts.json');
}
async function cli(argv, ctxFile, env = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, { stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env, contextsFile: ctxFile });
  return { code, stdout, stderr };
}

test('create node --import (e2e): writes contexts, human report, no token values leak', async () => {
  const dir = fixture({
    ui: { remotePort: 7900, remoteEnabled: true, peers: [{ id: 'a', label: 'work', sshHost: 'user@box', token: 'peerSecret' }] },
    remoteToken: 'localSecret',
  });
  const cf = tmpCtxFile();
  const r = await cli(['create', 'node', '--import', '--data-dir', dir], cf);
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /added\s+local\s+\(token set\)/);
  assert.match(r.stdout, /added\s+work\s+\(token set\)/);
  assert.doesNotMatch(r.stdout, /localSecret|peerSecret/); // tokens never printed
  const saved = JSON.parse(fs.readFileSync(cf, 'utf8'));
  assert.strictEqual(saved.contexts.local.token, 'localSecret');
  assert.strictEqual(saved.contexts.work.ssh, 'user@box');
  assert.strictEqual((fs.statSync(cf).mode & 0o777), 0o600);
});

test('create node --import (e2e): the local token comes from the injected env, never the process CLODEX_REMOTE_TOKEN', async () => {
  const dir = fixture({ ui: { remotePort: 7900 }, remoteToken: 'fileSecret' });
  const cf = tmpCtxFile();
  const saved = process.env.CLODEX_REMOTE_TOKEN;
  process.env.CLODEX_REMOTE_TOKEN = 'leak';
  try {
    assert.strictEqual((await cli(['create', 'node', '--import', '--data-dir', dir], cf)).code, 0);
  } finally {
    if (saved === undefined) delete process.env.CLODEX_REMOTE_TOKEN; else process.env.CLODEX_REMOTE_TOKEN = saved;
  }
  assert.strictEqual(JSON.parse(fs.readFileSync(cf, 'utf8')).contexts.local.token, 'fileSecret');
});

test('create node --import --dry-run writes nothing', async () => {
  const dir = fixture({ ui: { remotePort: 7900 }, remoteToken: 't' });
  const cf = tmpCtxFile();
  const r = await cli(['create', 'node', '--import', '--data-dir', dir, '--dry-run'], cf);
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /dry-run/);
  assert.strictEqual(fs.existsSync(cf), false); // never created
});

test('create node --import --json: stable array shape, no token values', async () => {
  const dir = fixture({ ui: { peers: [{ id: 'a', label: 'work', url: 'http://h', token: 'sek' }] }, remoteToken: 'x' });
  const cf = tmpCtxFile();
  const r = await cli(['create', 'node', '--import', '--data-dir', dir, '-o', 'json'], cf);
  const out = JSON.parse(r.stdout);
  assert.ok(Array.isArray(out.results));
  const work = out.results.find((x) => x.name === 'work');
  assert.deepStrictEqual(Object.keys(work).sort(), ['name', 'reason', 'result', 'tokenState'].sort());
  assert.strictEqual(work.tokenState, 'set');
  assert.doesNotMatch(r.stdout, /sek/);
});

test('create node --import: collision skipped, --force overwrites (e2e)', async () => {
  const dir = fixture({ ui: { remotePort: 7900 }, remoteToken: 't1' });
  const cf = tmpCtxFile();
  await cli(['create', 'node', '--import', '--data-dir', dir], cf);
  // second import of the same local → skipped
  let r = await cli(['create', 'node', '--import', '--data-dir', dir], cf);
  assert.match(r.stdout, /skipped\s+local.*--force to overwrite/);
  // with a changed token and --force → overwritten
  const dir2 = fixture({ ui: { remotePort: 7901 }, remoteToken: 't2' });
  r = await cli(['create', 'node', '--import', '--data-dir', dir2, '--force'], cf);
  assert.match(r.stdout, /overwritten\s+local/);
  const saved = JSON.parse(fs.readFileSync(cf, 'utf8'));
  assert.strictEqual(saved.contexts.local.url, 'http://127.0.0.1:7901');
  assert.strictEqual(saved.contexts.local.token, 't2');
});

test('create node --import: a sandbox whose published wire port moved is refreshed and saved without --force (e2e)', async () => {
  const dir = fixture({
    ui: { boxes: [{ id: 'b', label: 'b', config: { wirePort: 7820 } }] },
    sandboxTokens: { 'sandbox-b': 'TB' },
    composeWire: { 'sandbox-b': 7820 },
  });
  const cf = tmpCtxFile();
  await cli(['create', 'node', '--import', '--data-dir', dir], cf);
  assert.strictEqual(JSON.parse(fs.readFileSync(cf, 'utf8')).contexts.b.url, 'http://127.0.0.1:7820');
  const compose = path.join(dir, 'sandbox-b', 'compose.yaml');
  fs.writeFileSync(compose, fs.readFileSync(compose, 'utf8').replace('"127.0.0.1:7820:7900"', '"127.0.0.1:7821:7900"'));
  const r = await cli(['create', 'node', '--import', '--data-dir', dir], cf);
  assert.match(r.stdout, /refreshed\s+b/);
  assert.strictEqual(JSON.parse(fs.readFileSync(cf, 'utf8')).contexts.b.url, 'http://127.0.0.1:7821');
});

test('create node --import: no userData found → exit 5', async () => {
  const r = await cli(['create', 'node', '--import', '--data-dir', '/definitely/not/here'], tmpCtxFile());
  assert.strictEqual(r.code, 5);
  assert.match(r.stderr, /not found/);
});

test('applyImport: a drifted url is reported without its credentials and stored with them', () => {
  const store = { current: 'local', contexts: { box: { url: 'http://u:secret@127.0.0.1:7820', token: 'T' } } };
  const out = imp.applyImport(store, [
    { name: 'box', entry: { url: 'http://u:secret@127.0.0.1:7821', token: 'T' }, action: 'add', tokenState: 'set' },
  ], { force: false });
  assert.strictEqual(out.results[0].reason, 'url drifted http://127.0.0.1:7820 → http://127.0.0.1:7821');
  assert.strictEqual(out.store.contexts.box.url, 'http://u:secret@127.0.0.1:7821');
});
