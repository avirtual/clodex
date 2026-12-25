'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkTmpRoot, mkTmpDirIn } = require('./lib/tmp-roots');

const SCRIPT = path.join(__dirname, '..', 'peering', 'clodex-deploy.sh');
const VER = 'v22.13.1';
const BASH = '/bin/bash';
const TAR_EXECS_XZ = /GNU tar/.test(spawnSync('tar', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).stdout || '');
const HAS_XZ = !!spawnSync('/bin/sh', ['-c', 'command -v xz'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).stdout.trim();
const NO_XZ = TAR_EXECS_XZ && !HAS_XZ
  ? 'GNU tar execs an xz binary for -J and this machine has none, so no .tar.xz can be packed or unpacked'
  : false;

function linkReal(bin, tools) {
  for (const tool of tools) {
    const dest = path.join(bin, tool);
    if (fs.existsSync(dest)) continue;
    const real = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).stdout.trim();
    if (real) fs.symlinkSync(real, dest);
  }
}

function extractFn(name) {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const m = src.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'm'));
  assert.ok(m, `ENTER: ${name}() was found in peering/clodex-deploy.sh`);
  return m[0];
}

function fakeNode(version, sqlite, startError = null) {
  return ['#!/bin/sh', 'case "$1" in',
    ...(startError === null ? [] : [startError.length === 0 ? '  -v) exit 1;;'
      : `  -v) printf '%s\\n' ${startError.map((l) => `'${l}'`).join(' ')} >&2; exit 1;;`]),
    `  -e) [ "$2" = "require('node:sqlite')" ] || exit 64; exit ${sqlite ? 0 : 1};;`,
    `  *) echo ${version};;`, 'esac', ''].join('\n');
}

function mkMirror(root, { corruptSum = false, version = VER, sqlite = true, startError = null } = {}) {
  const mirror = mkTmpDirIn(root, 'mirror-');
  const stage = mkTmpDirIn(root, 'stage-');
  const pkg = path.join(stage, `node-${version}-linux-x64`);
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'bin', 'node'),
    fakeNode(version, sqlite, startError), { mode: 0o755 });
  fs.writeFileSync(path.join(pkg, 'bin', 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(pkg, 'bin', 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const verDir = path.join(mirror, version);
  fs.mkdirSync(verDir, { recursive: true });
  const tb = `node-${version}-linux-x64.tar.xz`;
  execFileSync('tar', ['-cJf', path.join(verDir, tb), '-C', stage, `node-${version}-linux-x64`], { timeout: 30000, killSignal: 'SIGKILL' });

  const digest = corruptSum
    ? '0'.repeat(64)
    : crypto.createHash('sha256').update(fs.readFileSync(path.join(verDir, tb))).digest('hex');
  fs.writeFileSync(path.join(verDir, 'SHASUMS256.txt'), `${digest}  ${tb}\n`);
  fs.writeFileSync(path.join(mirror, 'index.json'),
    JSON.stringify([{ version, lts: 'Jod' }, { version: 'v20.1.0', lts: false }]));
  return mirror;
}

function runEnsureNode(root, { mirror, nodeOnPath = null, version = VER, home = null, servicePath = null, after = [], shims = null } = {}) {
  if (!home) home = mkTmpDirIn(root, 'home-');
  const bin = mkTmpDirIn(root, 'pathbin-');
  for (const [name, body] of Object.entries(shims ? shims(home, bin) : {})) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  linkReal(bin, ['curl', 'grep', 'cut', 'head', 'mktemp', 'rm', 'mkdir', 'tar', 'xz', 'mv', 'ln', 'sha256sum', 'sed', 'cat']);
  if (!fs.existsSync(path.join(bin, 'sha256sum'))) {
    fs.writeFileSync(path.join(bin, 'sha256sum'), '#!/bin/sh\nexec shasum -a 256 "$@"\n', { mode: 0o755 });
  }
  if (!fs.existsSync(path.join(bin, 'xz'))) {
    fs.writeFileSync(path.join(bin, 'xz'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\n[ "$1" = "-m" ] && echo x86_64 || echo Linux\n', { mode: 0o755 });
  if (nodeOnPath) {
    fs.writeFileSync(path.join(bin, 'node'),
      fakeNode(...nodeOnPath), { mode: 0o755 });
    fs.chmodSync(path.join(bin, 'node'), 0o755);
  }

  const program = [
    'set -uo pipefail',
    'IS_MAC=0',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    extractFn('ensure_node'),
    'ensure_node',
    'echo "::after-ensure-node"',
    ...after,
  ].join('\n');

  const r = spawnSync(BASH, ['-c', program], {
    timeout: 30000, killSignal: 'SIGKILL',
    encoding: 'utf8',
    env: {
      HOME: home,
      PATH: bin,
      CLODEX_NODE_DIST_URL: `file://${mirror}`,
      CLODEX_SERVICE_PATH: servicePath ? servicePath(home, bin) : `${home}/.local/bin:${bin}`,
      ...(version === false ? {} : { CLODEX_NODE_VERSION: version }),
    },
  });
  return { ...r, home, bin };
}

test('ensure_node: no node on PATH → installs from the mirror, symlinks, ::log line', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-fresh-');
  const mirror = mkMirror(root);
  const r = runEnsureNode(root, { mirror });

  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stderr}`);
  assert.ok(r.stdout.includes('::after-ensure-node'), 'ENTER: ensure_node returned instead of failing');
  assert.ok(r.stdout.includes(`::log node ${VER} installed to ~/.local/node`),
    `the install marker is emitted verbatim; got: ${JSON.stringify(r.stdout)}`);
  for (const b of ['node', 'npm', 'npx']) {
    const link = path.join(r.home, '.local', 'bin', b);
    assert.strictEqual(fs.realpathSync(link), fs.realpathSync(path.join(r.home, '.local', 'node', 'bin', b)),
      `${b} is symlinked into ~/.local/bin`);
  }
  assert.strictEqual(
    execFileSync(path.join(r.home, '.local', 'bin', 'node'), { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim(), VER,
    'the installed node is the one the mirror served');
});

test('ensure_node: a Node 22.13 that loads node:sqlite → returns without downloading anything', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-present-');
  const mirror = mkMirror(root);
  const r = runEnsureNode(root, { mirror, nodeOnPath: ['v22.13.0', true] });

  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stderr}`);
  assert.ok(r.stdout.includes('::after-ensure-node'), 'ENTER: ensure_node returned instead of failing');
  assert.strictEqual(r.stdout.trim(), '::after-ensure-node',
    `a satisfied box emits no marker at all; got: ${JSON.stringify(r.stdout)}`);
  assert.strictEqual(fs.existsSync(path.join(r.home, '.local', 'node')), false,
    '~/.local/node is absent — nothing was downloaded or unpacked');
});

test('ensure_node: a re-run adopts the user-local node it installed and never touches the mirror', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-rerun-');
  const mirror = mkMirror(root);
  const first = runEnsureNode(root, { mirror });
  assert.strictEqual(first.status, 0, `the first run exited ${first.status}: ${first.stderr}`);
  assert.ok(first.stdout.includes(`::log node ${VER} installed to ~/.local/node`),
    'ENTER: the first run really installed');

  const second = runEnsureNode(root, {
    mirror: path.join(root, 'no-such-mirror'), home: first.home,
  });
  assert.strictEqual(second.status, 0, `the re-run exited ${second.status}: ${second.stdout} ${second.stderr}`);
  assert.strictEqual(second.stdout.trim(), '::after-ensure-node',
    `a re-run emits no install marker at all; got: ${JSON.stringify(second.stdout)}`);
});

test('ensure_node: checksum mismatch → ::fail preflight node-checksum-mismatch, nothing linked', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-badsum-');
  const mirror = mkMirror(root, { corruptSum: true });
  const r = runEnsureNode(root, { mirror });

  assert.strictEqual(r.status, 1, 'a bad checksum exits 1');
  assert.ok(r.stdout.includes('::fail preflight node-checksum-mismatch'),
    `the mismatch marker is emitted verbatim; got: ${JSON.stringify(r.stdout)}`);
  assert.ok(!r.stdout.includes('::after-ensure-node'), 'ENTER: the fail stopped the script');
  assert.strictEqual(fs.existsSync(path.join(r.home, '.local', 'bin', 'node')), false,
    'nothing was symlinked into ~/.local/bin');
  assert.strictEqual(fs.existsSync(path.join(r.home, '.local', 'node')), false, '~/.local/node was not created');
});

test('ensure_node: an unsupported arch fails by name rather than guessing a tarball', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-arch-');
  const mirror = mkMirror(root);
  const bin = mkTmpDirIn(root, 'archbin-');
  linkReal(bin, ['curl', 'grep', 'cut', 'head', 'mktemp', 'rm', 'mkdir', 'tar', 'mv', 'ln']);
  fs.writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\n[ "$1" = "-m" ] && echo ppc64le || echo Linux\n', { mode: 0o755 });
  const program = [
    'set -uo pipefail', 'IS_MAC=0',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    extractFn('ensure_node'), 'ensure_node', 'echo "::after-ensure-node"',
  ].join('\n');
  const home = mkTmpDirIn(root, 'home-');
  const r = spawnSync(BASH, ['-c', program], {
    timeout: 30000, killSignal: 'SIGKILL',
    encoding: 'utf8',
    env: { HOME: home, PATH: bin, CLODEX_NODE_DIST_URL: `file://${mirror}`, CLODEX_SERVICE_PATH: `${home}/.local/bin:${bin}` },
  });
  assert.strictEqual(r.status, 1, 'an unsupported arch exits 1');
  assert.ok(r.stdout.includes('::fail preflight node-unsupported-arch-ppc64le'),
    `the arch marker names the arch; got: ${JSON.stringify(r.stdout)}`);
});

test('ensure_node: with no CLODEX_NODE_VERSION it picks the first v22.x out of index.json', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-pick-');
  const mirror = mkMirror(root);
  fs.writeFileSync(path.join(mirror, 'index.json'),
    JSON.stringify([{ version: 'v23.5.0' }, { version: VER }, { version: 'v22.1.0' }]));
  const r = runEnsureNode(root, { mirror, version: false });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stderr}`);
  assert.ok(r.stdout.includes(`::log node ${VER} installed to ~/.local/node`),
    `the first v22.x entry was chosen; got: ${JSON.stringify(r.stdout)}`);
});

test('ensure_node: a mac with no node keeps the hard fail (never downloads a Linux tarball)', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-mac-');
  const mirror = mkMirror(root);
  const bin = mkTmpDirIn(root, 'macbin-');
  const program = [
    'set -uo pipefail', 'IS_MAC=1',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    extractFn('ensure_node'), 'ensure_node', 'echo "::after-ensure-node"',
  ].join('\n');
  const home = mkTmpDirIn(root, 'home-');
  const r = spawnSync(BASH, ['-c', program], {
    timeout: 30000, killSignal: 'SIGKILL',
    encoding: 'utf8',
    env: { HOME: home, PATH: bin, CLODEX_NODE_DIST_URL: `file://${mirror}`, CLODEX_SERVICE_PATH: `${home}/.local/bin:${bin}` },
  });
  assert.strictEqual(r.status, 1, 'a mac with no node still exits 1');
  assert.ok(r.stdout.includes('::fail preflight node-not-found-install-node-22.12+-e.g.-brew-install-node'),
    `the mac marker points at brew; got: ${JSON.stringify(r.stdout)}`);
});

for (const [version, line] of [
  ['v20.11.0', '::log node v20.11.0 has no node:sqlite (needs 22.13 or later): installing a user-local one'],
  ['v22.9.0', '::log node v22.9.0 has no node:sqlite (needs 22.13 or later): installing a user-local one'],
]) {
  test(`ensure_node: a Node ${version} without node:sqlite is named and replaced by the user-local one`, { skip: NO_XZ }, () => {
    const root = mkTmpRoot('ensure-node-nosqlite-');
    const r = runEnsureNode(root, { mirror: mkMirror(root), nodeOnPath: [version, false] });
    assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
    assert.deepStrictEqual(r.stdout.trim().split('\n'),
      [line, '::log node v22.13.1 installed to ~/.local/node', '::after-ensure-node']);
    assert.strictEqual(
      execFileSync(path.join(r.home, '.local', 'bin', 'node'), ['-v'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim(), 'v22.13.1');
  });
}

test('ensure_node: a pinned Node that cannot load node:sqlite fails by name and leaves the box as it was', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-pin-');
  const mirror = mkMirror(root, { version: 'v22.9.0', sqlite: false });
  const r = runEnsureNode(root, { mirror, version: 'v22.9.0' });
  assert.strictEqual(r.status, 1, 'the unusable pin exits 1');
  assert.strictEqual(r.stdout.trim(), '::fail preflight node-cannot-load-node-sqlite-needs-22.13+-got-v22.9.0');
  assert.deepStrictEqual(fs.readdirSync(path.join(r.home, '.local')), ['bin'], 'the unpacked node was removed');
  assert.deepStrictEqual(fs.readdirSync(path.join(r.home, '.local', 'bin')), [], 'nothing was linked');
});

for (const [version, out] of [
  ['v20.11.0', '::fail preflight node-not-found-install-node-22.12+-e.g.-brew-install-node'],
  ['v22.11.0', '::fail preflight node-not-found-install-node-22.12+-e.g.-brew-install-node'],
  ['v22.12.0', '::after-ensure-node'],
  ['v24.0.0', '::after-ensure-node'],
]) {
  test(`ensure_node: a mac with Node ${version} answers as scripts/setup.sh does`, () => {
    const root = mkTmpRoot('ensure-node-macver-');
    const r = runXzFixture(root, { withXz: true, nodeOnPath: [version, false], isMac: 1 });
    assert.strictEqual(r.stdout.trim(), out);
    assert.strictEqual(r.curlCalled, false, 'a mac never downloads');
  });
}

function runXzFixture(root, { withXz, nodeOnPath = null, isMac = 0, servicePath = null }) {
  const bin = mkTmpDirIn(root, 'xzbin-');
  const curlLog = path.join(bin, 'curl.log');
  linkReal(bin, ['grep', 'cut', 'head', 'mktemp', 'rm', 'mkdir', 'mv', 'ln']);
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(curlLog)}\nexit 22\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\n[ "$1" = "-m" ] && echo x86_64 || echo Linux\n', { mode: 0o755 });
  if (withXz) fs.writeFileSync(path.join(bin, 'xz'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  if (nodeOnPath) {
    fs.writeFileSync(path.join(bin, 'node'),
      fakeNode(...nodeOnPath), { mode: 0o755 });
  }
  const home = mkTmpDirIn(root, 'home-');
  const program = [
    'set -uo pipefail', `IS_MAC=${isMac}`,
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    extractFn('ensure_node'), 'ensure_node', 'echo "::after-ensure-node"',
  ].join('\n');
  const r = spawnSync(BASH, ['-c', program], {
    timeout: 30000, killSignal: 'SIGKILL',
    encoding: 'utf8',
    env: {
      HOME: home, PATH: bin, CLODEX_NODE_DIST_URL: 'https://mirror.invalid',
      CLODEX_SERVICE_PATH: servicePath || `${home}/.local/bin:${bin}`,
    },
  });
  return { ...r, home, curlCalled: fs.existsSync(curlLog) };
}

test('ensure_node: a Linux host with no node and no xz fails by name before any download', () => {
  const root = mkTmpRoot('ensure-node-noxz-');
  const withXz = runXzFixture(root, { withXz: true });
  assert.ok(withXz.curlCalled, `ENTER: the same fixture with xz reaches the download; got: ${JSON.stringify(withXz.stdout)}`);
  assert.ok(!withXz.stdout.includes('node-needs-xz'), 'ENTER: with xz present the xz reason is not emitted');

  const r = runXzFixture(root, { withXz: false });
  assert.strictEqual(r.status, 1, 'a host without xz exits 1');
  assert.ok(r.stdout.includes('::fail preflight node-needs-xz-install-xz-utils'),
    `the xz marker names xz-utils; got: ${JSON.stringify(r.stdout)}`);
  assert.strictEqual(r.curlCalled, false, 'curl was never called — nothing was downloaded');
});

test('ensure_node: an old node with no xz is reported without announcing an install', () => {
  const root = mkTmpRoot('ensure-node-noxz-old-');
  const r = runXzFixture(root, { withXz: false, nodeOnPath: ['v20.11.0', false] });
  assert.strictEqual(r.status, 1, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    '::log node v20.11.0 has no node:sqlite (needs 22.13 or later)',
    '::fail preflight node-needs-xz-install-xz-utils',
  ]);
  assert.ok(!r.stdout.includes('installing a user-local one'), r.stdout);
  assert.strictEqual(r.curlCalled, false, 'curl was never called');
});

test('ensure_node: a Node that loads node:sqlite, with no xz, returns success and never asks for xz', () => {
  const root = mkTmpRoot('ensure-node-noxz-present-');
  const r = runXzFixture(root, { withXz: false, nodeOnPath: ['v22.13.0', true] });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.strictEqual(r.stdout.trim(), '::after-ensure-node',
    `a satisfied box emits no marker at all; got: ${JSON.stringify(r.stdout)}`);
  assert.strictEqual(r.curlCalled, false, 'curl was never called');
});

function mkNodeDir(root, version, sqlite) {
  const dir = mkTmpDirIn(root, 'svc-');
  fs.writeFileSync(path.join(dir, 'node'), fakeNode(version, sqlite), { mode: 0o755 });
  return dir;
}

function seedUserNode(root) {
  const home = mkTmpDirIn(root, 'home-');
  const dest = path.join(home, '.local', 'node', 'bin');
  const links = path.join(home, '.local', 'bin');
  fs.mkdirSync(dest, { recursive: true });
  fs.mkdirSync(links, { recursive: true });
  for (const b of ['node', 'npm', 'npx']) {
    fs.writeFileSync(path.join(dest, b), fakeNode('v20.11.0', false), { mode: 0o755 });
    fs.symlinkSync(path.join(dest, b), path.join(links, b));
  }
  return home;
}

const OLD_LINE = '::log node v20.11.0 has no node:sqlite (needs 22.13 or later): installing a user-local one';
const INSTALLED_LINE = '::log node v22.13.1 installed to ~/.local/node';
const WHICH = ['command -v node'];

test('ensure_node: a good node on the session PATH only installs the user-local one and says so', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-session-only-');
  const empty = mkTmpDirIn(root, 'svc-');
  const r = runEnsureNode(root, {
    mirror: mkMirror(root), nodeOnPath: ['v22.14.0', true],
    servicePath: (home) => `${home}/.local/bin:${empty}`, after: WHICH,
  });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    `::log node ${r.bin}/node is not on the service's PATH: installing a user-local one`,
    INSTALLED_LINE, '::after-ensure-node', `${r.home}/.local/bin/node`,
  ]);
});

test('ensure_node: the service node wins over another good node first on the session PATH', () => {
  const root = mkTmpRoot('ensure-node-both-good-');
  const svc = mkNodeDir(root, 'v22.15.0', true);
  const r = runEnsureNode(root, {
    mirror: path.join(root, 'no-mirror'), nodeOnPath: ['v22.14.0', true],
    servicePath: (home) => `${home}/.local/bin:${svc}`, after: WHICH,
  });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    `::log using the service's node ${svc}/node (the session's PATH named another one)`,
    '::after-ensure-node', `${svc}/node`,
  ]);
});

test('ensure_node: a service node with a session that has none is put on PATH with no line', () => {
  const root = mkTmpRoot('ensure-node-service-only-');
  const svc = mkNodeDir(root, 'v22.15.0', true);
  const r = runEnsureNode(root, {
    mirror: path.join(root, 'no-mirror'),
    servicePath: (home) => `${home}/.local/bin:${svc}`, after: WHICH,
  });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), ['::after-ensure-node', `${svc}/node`]);
});

test('ensure_node: an old node on the service path installs although the session has a good one', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-svc-old-');
  const svc = mkNodeDir(root, 'v20.11.0', false);
  const r = runEnsureNode(root, {
    mirror: mkMirror(root), nodeOnPath: ['v22.14.0', true],
    servicePath: (home) => `${home}/.local/bin:${svc}`,
  });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [OLD_LINE, INSTALLED_LINE, '::after-ensure-node']);
});

const PREFERS = '::fail preflight service-path-prefers-another-node';

for (const [name, spelled] of [['', (d) => d], [' spelled with a trailing slash', (d) => `${d}/`]]) {
  test(`ensure_node: an old node ahead of ~/.local/bin on the service path${name} stops before the download`, () => {
    const root = mkTmpRoot('ensure-node-ahead-');
    const svc = mkNodeDir(root, 'v20.11.0', false);
    const calls = path.join(root, 'curl.log');
    const r = runEnsureNode(root, {
      mirror: path.join(root, 'no-mirror'),
      servicePath: (home) => `${spelled(svc)}:${home}/.local/bin`,
      shims: () => ({ curl: `echo "$*" >> '${calls}'; exit 1` }),
    });
    assert.strictEqual(r.status, 1, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
    assert.deepStrictEqual(r.stdout.trim().split('\n'), [
      '::log node v20.11.0 has no node:sqlite (needs 22.13 or later)',
      `::log the service's PATH finds ${svc}/node before ~/.local/bin, and that node cannot run Clodex: put ~/.local/bin first or remove that node`,
      PREFERS,
    ]);
    assert.strictEqual(fs.existsSync(calls), false, 'curl was never called');
    assert.strictEqual(fs.existsSync(path.join(r.home, '.local')), false);
  });
}

test('ensure_node: an earlier service entry that links to the user-local node does not stop the install', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-linked-');
  const home = seedUserNode(root);
  const lead = mkTmpDirIn(root, 'lead-');
  fs.symlinkSync(path.join(home, '.local', 'bin', 'node'), path.join(lead, 'node'));
  const r = runEnsureNode(root, {
    mirror: mkMirror(root), home,
    servicePath: () => `${lead}:${home}/.local/bin`,
  });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [OLD_LINE, INSTALLED_LINE, '::after-ensure-node']);
});

test('ensure_node: a node that appears ahead of ~/.local/bin during the install fails after the links', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-backstop-');
  const lead = mkTmpDirIn(root, 'lead-');
  const r = runEnsureNode(root, {
    mirror: mkMirror(root),
    servicePath: (home) => `${lead}:${home}/.local/bin`,
    shims: () => ({ ln: `/bin/ln "$@" && printf '#!/bin/sh\\n' > '${lead}/node' && /bin/chmod 755 '${lead}/node'` }),
  });
  assert.strictEqual(r.status, 1, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    `::log the service's PATH finds ${lead}/node before ~/.local/bin, and that node cannot run Clodex: put ~/.local/bin first or remove that node`,
    PREFERS,
  ]);
});

test('ensure_node: no node on the service path after the links says so before the fail', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-backstop-none-');
  const r = runEnsureNode(root, {
    mirror: mkMirror(root),
    servicePath: (home) => `${home}/.local/bin`,
    shims: () => ({ ln: 'exit 0' }),
  });
  assert.strictEqual(r.status, 1, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    "::log the service's PATH finds no node after the install",
    PREFERS,
  ]);
});

for (const [name, nodeOnPath, line, layout] of [
  ['an old node on the service path', ['v20.11.0', false], () => '::log node v20.11.0 has no node:sqlite (needs 22.13 or later)', (bin) => bin],
  ['a node on the session path only', ['v22.14.0', true], (bin) => `::log node ${bin}/node is not on the service's PATH`, (bin, svc) => svc],
]) {
  test(`ensure_node: ${name}, with no ~/.local/bin on the service path, is not announced as being replaced`, () => {
    const root = mkTmpRoot('ensure-node-unannounced-');
    const svc = mkTmpDirIn(root, 'svc-');
    const calls = path.join(root, 'curl.log');
    const r = runEnsureNode(root, {
      mirror: path.join(root, 'no-mirror'), nodeOnPath,
      servicePath: (home, bin) => layout(bin, svc),
      shims: () => ({ curl: `echo "$*" >> '${calls}'; exit 1` }),
    });
    assert.strictEqual(r.status, 1, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
    assert.deepStrictEqual(r.stdout.trim().split('\n'), [
      line(r.bin),
      '::fail preflight service-path-lacks-home-local-bin',
    ]);
    assert.strictEqual(fs.existsSync(calls), false, 'curl was never called');
  });
}

test('ensure_node: the same good node on both, reached through a link, installs nothing and says nothing', () => {
  const root = mkTmpRoot('ensure-node-same-');
  const svc = mkNodeDir(root, 'v22.15.0', true);
  const session = mkTmpDirIn(root, 'session-');
  fs.symlinkSync(path.join(svc, 'node'), path.join(session, 'node'));
  const home = mkTmpDirIn(root, 'home-');
  const program = [
    'set -uo pipefail', 'IS_MAC=0',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    extractFn('ensure_node'), 'ensure_node', 'echo "::after-ensure-node"', 'command -v node',
  ].join('\n');
  const r = spawnSync(BASH, ['-c', program], {
    timeout: 30000, killSignal: 'SIGKILL',
    encoding: 'utf8',
    env: { HOME: home, PATH: session, CLODEX_SERVICE_PATH: `${home}/.local/bin:${svc}` },
  });
  assert.strictEqual(r.status, 0, `ensure_node exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), ['::after-ensure-node', `${session}/node`]);
});

test("ensure_node: the default service path is the unit's own PATH", () => {
  const unit = fs.readFileSync(path.join(__dirname, '..', 'peering', 'clodex.service'), 'utf8');
  const unitPath = unit.match(/^Environment=PATH=(.*)$/m);
  const scriptPath = extractFn('ensure_node').match(/\$\{CLODEX_SERVICE_PATH:-(\$HOME\/\.local\/bin:[^}]*)\}/);
  assert.ok(unitPath && scriptPath, 'ENTER: both PATH values were found');
  assert.strictEqual(scriptPath[1], unitPath[1].replace(/%h/g, '$HOME'));
});

test('ensure_node: a bad pin leaves the seeded user-local node and its links as they were', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-pin-seeded-');
  const home = seedUserNode(root);
  const seeded = path.join(home, '.local', 'node', 'bin', 'node');
  const before = fs.readFileSync(seeded, 'utf8');
  const mirror = mkMirror(root, { version: 'v22.9.0', sqlite: false });
  const r = runEnsureNode(root, { mirror, version: 'v22.9.0', home });
  assert.deepStrictEqual(r.stdout.trim().split('\n'),
    [OLD_LINE, '::fail preflight node-cannot-load-node-sqlite-needs-22.13+-got-v22.9.0']);
  assert.strictEqual(fs.readFileSync(seeded, 'utf8'), before);
  for (const b of ['node', 'npm', 'npx']) {
    assert.strictEqual(fs.readlinkSync(path.join(home, '.local', 'bin', b)), path.join(home, '.local', 'node', 'bin', b));
  }
  assert.strictEqual(fs.existsSync(path.join(home, '.local', 'node.new')), false);
});

test('ensure_node: a seeded user-local node without node:sqlite is replaced and is the service node', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-replace-');
  const home = seedUserNode(root);
  const mirror = mkMirror(root);
  const r = runEnsureNode(root, { mirror, home, after: WHICH });
  assert.deepStrictEqual(r.stdout.trim().split('\n'),
    [OLD_LINE, INSTALLED_LINE, '::after-ensure-node', `${home}/.local/bin/node`]);
  for (const b of ['node', 'npm', 'npx']) {
    assert.strictEqual(fs.readlinkSync(path.join(home, '.local', 'bin', b)), path.join(home, '.local', 'node', 'bin', b));
  }
  assert.strictEqual(
    execFileSync(path.join(home, '.local', 'bin', 'node'), ['-v'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' }).trim(), 'v22.13.1');
  const again = runEnsureNode(root, { mirror: path.join(root, 'no-mirror'), home });
  assert.strictEqual(again.stdout.trim(), '::after-ensure-node');
});

test('ensure_node: a downloaded node that does not start says so with its own stderr line', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-nostart-');
  const home = seedUserNode(root);
  const seeded = path.join(home, '.local', 'node', 'bin', 'node');
  const before = fs.readFileSync(seeded, 'utf8');
  const mirror = mkMirror(root, { startError: [`GLIBC_2.28 not found ${'x'.repeat(179)}CUT`, 'second line'] });
  const r = runEnsureNode(root, { mirror, home });
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    OLD_LINE,
    `::log the downloaded node v22.13.1 does not start on this box: GLIBC_2.28 not found ${'x'.repeat(179)}`,
    '::fail preflight node-v22.13.1-does-not-start-on-this-box',
  ]);
  assert.strictEqual(fs.existsSync(path.join(home, '.local', 'node.new')), false);
  assert.strictEqual(fs.readFileSync(seeded, 'utf8'), before);
});

test('ensure_node: a downloaded node that does not start and writes nothing says no error text', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-nostart-silent-');
  const r = runEnsureNode(root, { mirror: mkMirror(root, { startError: [] }) });
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    '::log the downloaded node v22.13.1 does not start on this box: no error text',
    '::fail preflight node-v22.13.1-does-not-start-on-this-box',
  ]);
});

test('ensure_node: error text that begins with a blank line is still logged', { skip: NO_XZ }, () => {
  const root = mkTmpRoot('ensure-node-nostart-blank-');
  const r = runEnsureNode(root, { mirror: mkMirror(root, { startError: ['', 'Fatal error in X'] }) });
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(r.stdout.trim().split('\n'), [
    '::log the downloaded node v22.13.1 does not start on this box: Fatal error in X',
    '::fail preflight node-v22.13.1-does-not-start-on-this-box',
  ]);
});

for (const [name, startError, text] of [
  ['a banner', ['', '#', '# Fatal error in X'], 'Fatal error in X'],
  ['only # lines and blanks', ['#', '', '# ', ''], 'no error text'],
  ['a loader error', ['node: error while loading shared libraries'], 'node: error while loading shared libraries'],
]) {
  test(`ensure_node: a downloaded node that does not start with ${name} logs the error`, { skip: NO_XZ }, () => {
    const root = mkTmpRoot('ensure-node-nostart-banner-');
    const r = runEnsureNode(root, { mirror: mkMirror(root, { startError }) });
    assert.strictEqual(r.status, 1);
    assert.deepStrictEqual(r.stdout.trim().split('\n'), [
      `::log the downloaded node v22.13.1 does not start on this box: ${text}`,
      '::fail preflight node-v22.13.1-does-not-start-on-this-box',
    ]);
  });
}

test('ensure_node: a service path without ~/.local/bin and no good node fails before any download', () => {
  const root = mkTmpRoot('ensure-node-lacks-');
  const svc = mkTmpDirIn(root, 'svc-');
  const r = runXzFixture(root, { withXz: true, servicePath: svc });
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stdout.trim(), '::fail preflight service-path-lacks-home-local-bin');
  assert.strictEqual(r.curlCalled, false);
  assert.strictEqual(fs.existsSync(path.join(r.home, '.local')), false);
});

function extractRange(startRe, endRe) {
  const lines = fs.readFileSync(SCRIPT, 'utf8').split('\n');
  const a = lines.findIndex((l) => startRe.test(l));
  assert.ok(a >= 0, `ENTER: the block start ${startRe} was found`);
  const b = lines.findIndex((l, i) => i > a && endRe.test(l));
  assert.ok(b > a, `ENTER: the block end ${endRe} was found after it`);
  return lines.slice(a, b + 1).join('\n');
}

function extractLingerBlock() {
  const lines = fs.readFileSync(SCRIPT, 'utf8').split('\n');
  const a = lines.findIndex((l) => /^# enable-linger so the --user service runs/.test(l));
  assert.ok(a >= 0, 'ENTER: the linger block start was found');
  const b = lines.findIndex((l, i) => i > a && /^systemctl --user daemon-reload/.test(l));
  assert.ok(b > a, 'ENTER: the daemon-reload after it was found');
  const block = lines.slice(a, b).join('\n');
  assert.match(block, /loginctl enable-linger 2>\/dev\/null/, 'ENTER: the self-linger attempt is inside the block');
  assert.match(block, /need_sudo /, 'ENTER: the sudo arm is inside the block');
  return block;
}

function shimDir(root, prefix, shims) {
  const bin = mkTmpDirIn(root, prefix);
  const log = path.join(bin, 'argv.log');
  for (const [name, body] of Object.entries(shims)) {
    fs.writeFileSync(path.join(bin, name),
      `#!/bin/sh\nprintf '%s %s\\n' ${name} "$*" >> ${JSON.stringify(log)}\n${body}\n`, { mode: 0o755 });
  }
  linkReal(bin, ['grep', 'rm', 'mktemp', 'cat', 'sed']);
  return { bin, log };
}

test('sys-deps apt: a functional python3 venv+pip means NO need-sudo, and dpkg is never asked about them', () => {
  const root = mkTmpRoot('sysdeps-apt-');
  const { bin, log } = shimDir(root, 'aptbin-', {
    'apt-get': 'exit 0',
    dpkg: 'exit 0',
    sudo: 'exit 1',
    python3: 'exit 0',
  });

  const block = extractRange(/^step sys-deps$/, /^fi$/);
  const program = [
    'set -uo pipefail',
    'IS_MAC=0', 'WIRESCOPE_OFF=0', 'SUDO=""',
    'step() { echo "::step $1"; }',
    'ok() { echo "::ok $1"; }',
    'log() { echo "$*" >&2; }',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    'need_sudo() { echo "::need-sudo $1"; exit 42; }',
    'can_sudo() { return 1; }',
    extractFn('py_present'),
    block,
  ].join('\n');

  const r = spawnSync(BASH, ['-c', program], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env: { HOME: mkTmpDirIn(root, 'home-'), PATH: bin } });
  assert.strictEqual(r.status, 0, `sys-deps exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.ok(r.stdout.includes('::step sys-deps'), 'ENTER: the sys-deps block ran');
  assert.ok(r.stdout.includes('::ok sys-deps'), `sys-deps is satisfied; got: ${JSON.stringify(r.stdout)}`);
  assert.ok(!r.stdout.includes('::need-sudo'), 'no sudo is asked for when every check passes');

  const argv = fs.readFileSync(log, 'utf8');
  assert.match(argv, /^python3 -m venv --without-pip /m, 'venv presence was probed by running the module');
  assert.match(argv, /^python3 -m pip --version$/m, 'pip presence was probed by running the module');
  assert.ok(!/^dpkg .*python3-venv/m.test(argv), 'dpkg was NOT consulted about python3-venv');
  assert.ok(!/^dpkg .*python3-pip/m.test(argv), 'dpkg was NOT consulted about python3-pip');
  assert.match(argv, /^dpkg -s build-essential$/m, 'build-essential still goes through dpkg -s');
});

test('sys-deps apt: a python3 that cannot make a venv still reaches the need-sudo arm for it', () => {
  const root = mkTmpRoot('sysdeps-apt-novenv-');
  const { bin } = shimDir(root, 'aptbin-', {
    'apt-get': 'exit 0',
    dpkg: 'exit 0',
    sudo: 'exit 1',
    python3: 'case "$2" in venv) exit 1;; *) exit 0;; esac',
  });
  const block = extractRange(/^step sys-deps$/, /^fi$/);
  const program = [
    'set -uo pipefail', 'IS_MAC=0', 'WIRESCOPE_OFF=0', 'SUDO=""',
    'step() { echo "::step $1"; }', 'ok() { echo "::ok $1"; }', 'log() { echo "$*" >&2; }',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    'need_sudo() { echo "::need-sudo $1"; shift; for c in "$@"; do echo "::sudo-cmd $c"; done; exit 42; }',
    'can_sudo() { return 1; }',
    extractFn('py_present'), block,
  ].join('\n');
  const r = spawnSync(BASH, ['-c', program], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env: { HOME: mkTmpDirIn(root, 'home-'), PATH: bin } });
  assert.strictEqual(r.status, 42, 'a genuinely missing venv exits with the need-sudo code');
  assert.match(r.stdout, /::sudo-cmd sudo DEBIAN_FRONTEND=noninteractive apt-get install -y python3-venv/,
    `only the venv package is asked for; got: ${JSON.stringify(r.stdout)}`);
});

test('sys-deps apt: a venv module without ensurepip (the Debian split) still asks for python3-venv', () => {
  const root = mkTmpRoot('sysdeps-apt-noensurepip-');
  const { bin, log } = shimDir(root, 'aptbin-', {
    'apt-get': 'exit 0',
    dpkg: 'exit 0',
    sudo: 'exit 1',
    python3: `case "$1 $2" in "-c import ensurepip") exit 1;; esac
case "$2" in venv) exit 0;; esac
exit 0`,
  });
  const block = extractRange(/^step sys-deps$/, /^fi$/);
  const program = [
    'set -uo pipefail', 'IS_MAC=0', 'WIRESCOPE_OFF=0', 'SUDO=""',
    'step() { echo "::step $1"; }', 'ok() { echo "::ok $1"; }', 'log() { echo "$*" >&2; }',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    'need_sudo() { echo "::need-sudo $1"; shift; for c in "$@"; do echo "::sudo-cmd $c"; done; exit 42; }',
    'can_sudo() { return 1; }',
    extractFn('py_present'), block,
  ].join('\n');
  const r = spawnSync(BASH, ['-c', program], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env: { HOME: mkTmpDirIn(root, 'home-'), PATH: bin } });
  assert.strictEqual(r.status, 42, 'a venv that cannot bootstrap pip still exits with the need-sudo code');
  assert.match(r.stdout, /::sudo-cmd sudo DEBIAN_FRONTEND=noninteractive apt-get install -y python3-venv/,
    `python3-venv is asked for; got: ${JSON.stringify(r.stdout)}`);
  assert.match(fs.readFileSync(log, 'utf8'), /^python3 -c import ensurepip$/m,
    'the probe asked the interpreter about ensurepip, not just about venv');
});

test('linger: an argument-less enable-linger that works means no sudo is asked for', () => {
  const root = mkTmpRoot('linger-self-');
  const state = path.join(root, 'linger-state');
  const { bin, log } = shimDir(root, 'lingerbin-', {
    loginctl: `case "$1" in
  show-user) [ -f ${JSON.stringify(state)} ] && echo Linger=yes || echo Linger=no; exit 0;;
  enable-linger) [ $# -eq 1 ] && { : > ${JSON.stringify(state)}; exit 0; }; exit 1;;
esac
exit 0`,
    sudo: 'exit 1',
  });

  const block = extractLingerBlock();
  const program = [
    'set -uo pipefail', 'USER="tester"', 'SUDO=""',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    'need_sudo() { echo "::need-sudo $1"; exit 42; }',
    'can_sudo() { return 1; }',
    block,
    'echo "::after-linger"',
  ].join('\n');

  const r = spawnSync(BASH, ['-c', program], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env: { HOME: mkTmpDirIn(root, 'home-'), PATH: bin } });
  assert.strictEqual(r.status, 0, `the linger block exited ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.ok(r.stdout.includes('::after-linger'), 'ENTER: the linger block ran through');
  assert.ok(!r.stdout.includes('::need-sudo'), 'the self-linger succeeded, so no sudo is asked for');
  const argv = fs.readFileSync(log, 'utf8');
  assert.match(argv, /^loginctl enable-linger$/m, 'enable-linger was tried with NO argument first');
  assert.ok(!/^loginctl enable-linger tester$/m.test(argv), 'the username form was never needed');
});

test('linger: when the argument-less form does not take, the sudo arm still fires', () => {
  const root = mkTmpRoot('linger-fallback-');
  const { bin } = shimDir(root, 'lingerbin-', {
    loginctl: `case "$1" in
  show-user) echo Linger=no; exit 0;;
  enable-linger) exit 1;;
esac
exit 0`,
    sudo: 'exit 1',
  });
  const block = extractLingerBlock();
  const program = [
    'set -uo pipefail', 'USER="tester"', 'SUDO=""',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    'need_sudo() { echo "::need-sudo $1"; shift; for c in "$@"; do echo "::sudo-cmd $c"; done; exit 42; }',
    'can_sudo() { return 1; }',
    block, 'echo "::after-linger"',
  ].join('\n');
  const r = spawnSync(BASH, ['-c', program], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env: { HOME: mkTmpDirIn(root, 'home-'), PATH: bin } });
  assert.strictEqual(r.status, 42, 'a linger that will not set without root still exits 42');
  assert.match(r.stdout, /::sudo-cmd sudo loginctl enable-linger tester/,
    `the exact sudo command is still offered; got: ${JSON.stringify(r.stdout)}`);
});

test('link_clodexctl: a fresh HOME gets ~/.local/bin/clodexctl symlinked to the checkout, after npm-install', () => {
  const root = mkTmpRoot('link-clodexctl-');
  const home = mkTmpDirIn(root, 'home-');
  const src = mkTmpDirIn(root, 'src-');
  const bin = mkTmpDirIn(root, 'bin-');
  linkReal(bin, ['mkdir', 'ln']);
  const r = spawnSync(BASH, ['-c', [extractFn('link_clodexctl'), 'link_clodexctl'].join('\n')], {
    timeout: 30000, killSignal: 'SIGKILL',
    encoding: 'utf8',
    env: { HOME: home, PATH: bin, SRC_DIR: src },
  });
  assert.strictEqual(r.status, 0, `link_clodexctl exited ${r.status}: ${r.stderr}`);
  const link = path.join(home, '.local', 'bin', 'clodexctl');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.strictEqual(fs.readlinkSync(link), path.join(src, 'cli', 'bin', 'clodexctl.js'));

  const script = fs.readFileSync(SCRIPT, 'utf8');
  const call = script.indexOf('\nlink_clodexctl || fail clodexctl');
  assert.ok(call > script.indexOf('\nok npm-install\n'), 'the link step runs after the source + npm-install steps');
  assert.ok(script.indexOf('\nok npm-install\n') > script.indexOf('\ncd "$SRC_DIR"'), 'ENTER: anchors found in order');
});

function runNpmInstallStep(isMac, { npx = 'exit 0', bash = 'exit 0' } = {}) {
  const root = mkTmpRoot(`npm-install-mac${isMac}-`);
  const { bin, log } = shimDir(root, 'npmbin-', {
    npm: 'printf \'%s build_from_source=%s\\n\' "$1" "${npm_config_build_from_source:-}" >> "${0%/*}/npm-env.log"; exit 0',
    npx, bash,
  });
  const src = mkTmpDirIn(root, 'src-');
  const partial = path.join(src, 'node_modules', 'node-pty', 'build', 'Release');
  fs.mkdirSync(partial, { recursive: true });
  const program = [
    'set -uo pipefail', `IS_MAC=${isMac}`,
    'step() { echo "::step $1"; }', 'ok() { echo "::ok $1"; }', 'log() { echo "$*" >&2; }',
    'fail() { echo "::fail $1 ${2:-}"; exit 1; }',
    extractRange(/^step npm-install$/, /^ok npm-install$/),
  ].join('\n');
  const r = spawnSync(BASH, ['-c', program], { timeout: 30000, killSignal: 'SIGKILL', cwd: src, encoding: 'utf8', env: { HOME: mkTmpDirIn(root, 'home-'), PATH: bin } });
  assert.ok(r.stdout.includes('::step npm-install'), `ENTER: the npm-install block ran; got: ${r.stdout} ${r.stderr}`);
  return {
    status: r.status,
    markers: r.stdout.trim().split('\n'),
    argv: fs.readFileSync(log, 'utf8').trim().split('\n'),
    npmEnv: fs.readFileSync(path.join(bin, 'npm-env.log'), 'utf8').trim().split('\n'),
    partialBuildLeft: fs.existsSync(partial),
  };
}

test('npm-install on a macOS desktop checkout keeps dev deps (Electron) and rebuilds node-pty for Electron', () => {
  assert.deepStrictEqual(runNpmInstallStep(1), {
    status: 0,
    markers: [
      '::step npm-install',
      '::log macOS desktop checkout: installing with dev dependencies (Electron) and rebuilding node-pty for Electron',
      '::ok npm-install',
    ],
    argv: ['npm ci --no-audit --no-fund --loglevel=error', 'npx electron-rebuild'],
    npmEnv: ['ci build_from_source='],
    partialBuildLeft: true,
  });
});

test('npm-install on macOS: a failed electron-rebuild whose prebuilt node-pty spawns under Electron still succeeds', () => {
  assert.deepStrictEqual(runNpmInstallStep(1, { npx: 'exit 1', bash: 'exit 0' }), {
    status: 0,
    markers: [
      '::step npm-install',
      '::log macOS desktop checkout: installing with dev dependencies (Electron) and rebuilding node-pty for Electron',
      '::log electron-rebuild failed; node-pty spawns under Electron with its prebuilt addon, using that',
      '::ok npm-install',
    ],
    argv: [
      'npm ci --no-audit --no-fund --loglevel=error',
      'npx electron-rebuild',
      'bash scripts/setup.sh --check --quiet',
    ],
    npmEnv: ['ci build_from_source='],
    partialBuildLeft: false,
  });
});

test('npm-install on macOS: a failed electron-rebuild and a failed spawn probe fail the step naming both', () => {
  assert.deepStrictEqual(runNpmInstallStep(1, { npx: 'exit 1', bash: 'exit 1' }), {
    status: 1,
    markers: [
      '::step npm-install',
      '::log macOS desktop checkout: installing with dev dependencies (Electron) and rebuilding node-pty for Electron',
      '::fail npm-install electron-rebuild-failed-and-prebuilt-node-pty-cannot-spawn-under-electron',
    ],
    argv: [
      'npm ci --no-audit --no-fund --loglevel=error',
      'npx electron-rebuild',
      'bash scripts/setup.sh --check --quiet',
    ],
    npmEnv: ['ci build_from_source='],
    partialBuildLeft: false,
  });
});

test('npm-install on a headless Linux node still omits dev deps and rebuilds node-pty for Node from source, past the linux prebuilds', () => {
  assert.deepStrictEqual(runNpmInstallStep(0), {
    status: 0,
    markers: ['::step npm-install', '::ok npm-install'],
    argv: ['npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error', 'npm rebuild node-pty'],
    npmEnv: ['ci build_from_source=', 'rebuild build_from_source=true'],
    partialBuildLeft: true,
  });
});
