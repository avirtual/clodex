'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const D = require('../src/deploy');
const { EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const SOCKET = '/run/user/1000/clodex-web/web.sock';
const SSH_ONLY = 'clodexctl: --web-page applies to ssh host installs only\n';
const BAD_VALUE = 'clodexctl: --web-page must be socket or port\n';
const WARNING = 'the installer reported a web page socket path that is not valid; no web page address is saved';
const BASE = "export PORT='7900' REPO_URL='r' BRANCH='m'";

function linuxServiceStep() {
  const s = D.readScript();
  const step = s.slice(s.indexOf('\nstep service\n'), s.indexOf('\nstep verify\n'));
  const cut = step.indexOf('\nelse\nmkdir -p "$UNIT_DIR"\n');
  assert.ok(cut > 0, 'ENTER: the service step has a macOS half and a Linux half');
  return { mac: step.slice(0, cut), linux: step.slice(cut) };
}

const SOCKET_CONF = '[Service]\nEnvironment=CLODEX_WEB_SOCKET=/run/user/1000/clodex-web/web.sock\n';
const PORT_CONF = '[Service]\nEnvironment=CLODEX_WEB_PORT=7901\nEnvironment=CLODEX_WEB_HOST=127.0.0.1\n';

const COMMENTED_CONF = '[Service]\n#Environment=CLODEX_WEB_SOCKET=/x.sock\n # Environment=CLODEX_WEB_PORT=1\n';
const OTHER_CONF = '[Service]\nEnvironment=CLODEX_WEB_HOST=127.0.0.1\n';
const BOTH_CONF = '[Service]\nEnvironment=CLODEX_WEB_PORT=7901\nEnvironment=CLODEX_WEB_SOCKET=/run/user/1000/clodex-web/web.sock\n';
const FRESH = { CLODEX_WEB_PAGE_FRESH: 'socket' };

const MODE_ROWS = [
  ['explicit socket over a port file', { CLODEX_WEB_PAGE: 'socket' }, PORT_CONF, 'socket', 'unsupported'],
  ['explicit socket with no file', { CLODEX_WEB_PAGE: 'socket' }, null, 'socket', 'unsupported'],
  ['explicit socket beside the fresh default', { CLODEX_WEB_PAGE: 'socket', CLODEX_WEB_PAGE_FRESH: 'socket' }, null, 'socket', 'unsupported'],
  ['explicit port over a socket file', { CLODEX_WEB_PAGE: 'port' }, SOCKET_CONF, 'port', 'port'],
  ['explicit port over the fresh default', { CLODEX_WEB_PAGE: 'port', CLODEX_WEB_PAGE_FRESH: 'socket' }, null, 'port', 'port'],
  ['socket file without the fresh default', {}, SOCKET_CONF, 'socket', 'unsupported'],
  ['socket file with the fresh default', FRESH, SOCKET_CONF, 'socket', 'unsupported'],
  ['port file with the fresh default', FRESH, PORT_CONF, 'port', 'port'],
  ['port file without the fresh default', {}, PORT_CONF, 'port', 'port'],
  ['file with both lines, port first', {}, BOTH_CONF, 'socket', 'unsupported'],
  ['file with both lines and the fresh default', FRESH, BOTH_CONF, 'socket', 'unsupported'],
  ['file with neither line and the fresh default', FRESH, OTHER_CONF, 'socket', 'port-old-source'],
  ['file with neither line, no fresh default', {}, OTHER_CONF, 'port', 'port'],
  ['file with the lines commented out and the fresh default', FRESH, COMMENTED_CONF, 'socket', 'port-old-source'],
  ['file with the lines commented out, no fresh default', {}, COMMENTED_CONF, 'port', 'port'],
  ['empty file with the fresh default', FRESH, '', 'socket', 'port-old-source'],
  ['empty file, no fresh default', {}, '', 'port', 'port'],
  ['no file with the fresh default', FRESH, null, 'socket', 'port-old-source'],
  ['no file, no fresh default', {}, null, 'port', 'port'],
];

function webPageMode(file, source, vars) {
  const fn = D.readScript().match(/^web_page_mode\(\) \{\n[\s\S]*?^\}$/m);
  assert.ok(fn, 'ENTER: web_page_mode was found in the installer');
  return execFileSync('bash', ['-c', `set -uo pipefail\n${fn[0]}\nweb_page_mode "$1" "$2"`, 'bash', file, source], {
    env: { PATH: '/usr/bin:/bin', ...vars }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
  });
}

for (const [name, vars, conf, withSource, withOldSource] of MODE_ROWS) {
  for (const [source, label, want] of [['1', 'this source', withSource], ['0', 'an older source', withOldSource]]) {
    test(`installer web_page_mode: ${name}, ${label}, gives ${want}`, () => {
      const dir = mkTmpRoot('clodexctl-webpage-');
      const file = path.join(dir, 'web.conf');
      if (conf != null) fs.writeFileSync(file, conf);
      assert.strictEqual(webPageMode(file, source, vars), `${want}\n`);
      assert.deepStrictEqual(fs.readdirSync(dir), conf == null ? [] : ['web.conf']);
      if (conf != null) assert.strictEqual(fs.readFileSync(file, 'utf8'), conf);
    });
  }
}

const UNREADABLE_ROWS = [
  ['no choice, no fresh default', {}, SOCKET_CONF, 'unreadable', 'unreadable'],
  ['no choice, the fresh default', FRESH, PORT_CONF, 'unreadable', 'unreadable'],
  ['explicit socket', { CLODEX_WEB_PAGE: 'socket' }, PORT_CONF, 'socket', 'unsupported'],
  ['explicit port', { CLODEX_WEB_PAGE: 'port' }, SOCKET_CONF, 'port', 'port'],
];
const asRoot = !!process.getuid && process.getuid() === 0 && 'uid 0 can read a mode 000 file';

for (const [name, vars, conf, withSource, withOldSource] of UNREADABLE_ROWS) {
  for (const [source, label, want] of [['1', 'this source', withSource], ['0', 'an older source', withOldSource]]) {
    test(`installer web_page_mode: an unreadable file, ${name}, ${label}, gives ${want}`, { skip: asRoot }, () => {
      const dir = mkTmpRoot('clodexctl-webpage-');
      const file = path.join(dir, 'web.conf');
      fs.writeFileSync(file, conf, { mode: 0o000 });
      assert.strictEqual(webPageMode(file, source, vars), `${want}\n`);
      assert.deepStrictEqual(fs.readdirSync(dir), ['web.conf']);
      assert.strictEqual(fs.statSync(file).mode & 0o777, 0);
    });
  }
}

test('installer web_page_mode: a leftover web.conf.tmp is not a choice', () => {
  const dir = mkTmpRoot('clodexctl-webpage-');
  const file = path.join(dir, 'web.conf');
  fs.writeFileSync(`${file}.tmp`, PORT_CONF);
  assert.strictEqual(webPageMode(file, '1', FRESH), 'socket\n');
  fs.writeFileSync(`${file}.tmp`, SOCKET_CONF);
  assert.strictEqual(webPageMode(file, '1', {}), 'port\n');
});

test('installer: an unknown web page choice fails the service step before the mode is read', () => {
  const { linux } = linuxServiceStep();
  const check = `case "\${CLODEX_WEB_PAGE:-}" in\n  ''|socket|port) ;;\n  *) fail service "web-page-choice-invalid" ;;\nesac\n`;
  const at = linux.indexOf(check);
  const use = linux.indexOf('WEB_PAGE="$(web_page_mode "$WEB_DROPIN_DIR/web.conf" "$WEB_SOCKET_SOURCE")"\n');
  assert.ok(at > 0, 'the choice is checked');
  assert.ok(use > at, 'the check comes before the mode is read');
});

test('installer: the mode choice, the refusal of an older source, and exactly these files and lines per half', () => {
  const { linux } = linuxServiceStep();
  const want = [
    'WEB_SOCKET_SOURCE=0',
    '[ -e "$SRC_DIR/web-socket-path.js" ] && WEB_SOCKET_SOURCE=1',
    'WEB_PAGE="$(web_page_mode "$WEB_DROPIN_DIR/web.conf" "$WEB_SOCKET_SOURCE")"',
    'if [ "$WEB_PAGE" = "unreadable" ]; then',
    '  echo "::log web.conf exists but this user cannot read it; fix its owner or mode, or deploy over ssh with --web-page socket|port"',
    '  fail service "web-dropin-unreadable"',
    'fi',
    'if [ "$WEB_PAGE" = "unsupported" ]; then',
    '  echo "::log this source cannot serve the web page on a socket file; deploy with --web-page port, or a newer source"',
    '  fail service "web-socket-unsupported-by-source"',
    'fi',
    'if [ "$WEB_PAGE" = "socket" ]; then',
    '  WEB_SOCKET="$XDG_RUNTIME_DIR/clodex-web/web.sock"',
    '  web_socket_path_ok "$WEB_SOCKET" || fail service "web-socket-path-invalid"',
    '  printf \'[Service]\\nEnvironment=CLODEX_WEB_SOCKET=%s\\n\' "$WEB_SOCKET" > "$WEB_DROPIN_DIR/web.conf.tmp" \\',
    '    || fail service "web-dropin-write-failed"',
    '  mv -f "$WEB_DROPIN_DIR/web.conf.tmp" "$WEB_DROPIN_DIR/web.conf" \\',
    '    || fail service "web-dropin-write-failed"',
    '  echo "::log web page on a socket file"',
    '  echo "::web-socket $WEB_SOCKET"',
    'else',
    '  WEB_PORT=$((PORT + 1))',
    '  printf \'[Service]\\nEnvironment=CLODEX_WEB_PORT=%s\\nEnvironment=CLODEX_WEB_HOST=127.0.0.1\\n\' "$WEB_PORT" > "$WEB_DROPIN_DIR/web.conf.tmp" \\',
    '    || fail service "web-dropin-write-failed"',
    '  mv -f "$WEB_DROPIN_DIR/web.conf.tmp" "$WEB_DROPIN_DIR/web.conf" \\',
    '    || fail service "web-dropin-write-failed"',
    '  echo "::log web port $WEB_PORT"',
    '  if [ "$WEB_PAGE" = "port-old-source" ]; then',
    '    echo "::log this source has no socket page: the web page is on a loopback port"',
    '  elif [ -z "${CLODEX_WEB_PAGE:-}" ] && [ "${CLODEX_WEB_PAGE_FRESH:-}" = "socket" ]; then',
    '    echo "::log web page stays on its port (existing install); deploy with --web-page socket to move it"',
    '  fi',
    'fi',
    '',
  ].join('\n');
  const at = linux.indexOf(want);
  assert.ok(at > 0, 'the two halves are as written here');
  assert.ok(at < linux.indexOf('systemctl --user daemon-reload'), 'and run before the reload');
  assert.strictEqual(D.readScript().split('/web.conf" \\\n').length - 1, 2, 'nothing else writes web.conf');
  assert.ok(!D.readScript().includes('> "$WEB_DROPIN_DIR/web.conf"'), 'web.conf is only ever replaced by a move');
  assert.strictEqual(D.readScript().split('::web-socket').length - 1, 1, 'nothing else prints the marker');
});

test('installer: the socket path check', () => {
  const { linux } = linuxServiceStep();
  assert.ok(linux.includes([
    'web_socket_path_ok() (',
    '  LC_ALL=C',
    '  [ "${#1}" -le 100 ] || exit 1',
    '  case "$1" in',
    '    *[!A-Za-z0-9._/-]*|*//*|*/./*|*/../*) exit 1 ;;',
    '    /*) exit 0 ;;',
    '  esac',
    '  exit 1',
    ')',
    '',
  ].join('\n')));
});

test('installer: on macOS a web page choice is one log line and no marker', () => {
  const { mac } = linuxServiceStep();
  assert.ok(mac.includes('  [ -n "${CLODEX_WEB_PAGE:-}" ] && echo "::log web page choice has no effect on macOS (no service is installed)"\n  ok service'));
  assert.ok(!mac.includes('web-socket'));
  assert.ok(!mac.includes('web.conf'));
});

test('installer: the packaged copy is byte-equal to the one the desktop app sends', () => {
  const desktop = fs.readFileSync(path.join(__dirname, '..', '..', 'peering', 'clodex-deploy.sh'), 'utf8');
  assert.ok(desktop.includes('web_page_mode() {'), 'ENTER: the desktop copy has the new step');
  assert.strictEqual(D.readScript(), desktop);
});

test('buildPreamble: webPage and webPageFresh, whole strings', () => {
  const b = { port: 7900, repo: 'r', branch: 'm' };
  assert.strictEqual(D.buildPreamble(b), `${BASE}\n`);
  assert.strictEqual(D.buildPreamble({ ...b, webPage: 'socket' }), `${BASE} CLODEX_WEB_PAGE='socket'\n`);
  assert.strictEqual(D.buildPreamble({ ...b, webPage: 'port' }), `${BASE} CLODEX_WEB_PAGE='port'\n`);
  assert.strictEqual(D.buildPreamble({ ...b, webPageFresh: 'socket' }), `${BASE} CLODEX_WEB_PAGE_FRESH='socket'\n`);
});

test('parseMarker: the web page socket marker', () => {
  assert.deepStrictEqual(D.parseMarker(`::web-socket ${SOCKET}`), { type: 'web-socket', path: SOCKET });
});

function fakeSsh(rec, lines) {
  rec.runs = [];
  return (cmd, args) => {
    const one = { cmd, args, stdin: '' };
    rec.runs.push(one);
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      on: () => {},
      write: (s) => { one.stdin += s; },
      end: () => setImmediate(() => {
        for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
      }),
    };
    child.kill = () => {};
    return child;
  };
}

const transcript = (...extra) => ['::step service', ...extra, '::ok service', '::done'];
const GOOD = transcript('::log web page on a socket file', `::web-socket ${SOCKET}`);
const PLAIN = transcript('::log web port 7901');

function ctxFile(contexts = {}) {
  const f = path.join(mkTmpRoot('clodexctl-webpage-ctx-'), 'contexts.json');
  fs.writeFileSync(f, JSON.stringify({ current: null, contexts }));
  return f;
}

const noSsh = async () => { throw new Error('no ssh in this test'); };

async function cli(argv, { lines = PLAIN, contexts } = {}) {
  let stdout = '', stderr = '';
  const rec = {};
  const calls = [];
  const contextsFile = ctxFile(contexts);
  const refuse = (what) => async () => { calls.push(what); throw new Error(`${what} must not run`); };
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {},
    spawnFn: fakeSsh(rec, lines), execFn: refuse('exec'), sleepFn: async () => {},
    sshRunFn: noSsh, sshReadFile: noSsh,
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
    probeVersion: async () => { calls.push('version'); return '1.0.0'; },
    probeActivity: async () => ({ ok: true, enabled: false, snapshot: null }),
    contextsFile,
  });
  return {
    code, stdout, stderr, calls, runs: rec.runs,
    preamble: rec.runs.length ? rec.runs[0].stdin.split('\n')[0] : null,
    saved: JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts,
  };
}

const DEPLOY = ['deploy', 'node', 'box', '--ssh', 'user@box', '--repo', 'r', '--branch', 'm'];
const UPGRADE = ['upgrade', 'node', 'box', '--repo', 'r', '--branch', 'm'];
const portNode = () => ({ box: { ssh: 'user@box', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@box' } } });
const socketNode = () => ({ box: { ssh: 'user@box', webSocket: SOCKET, deploy: { flavor: 'ssh', host: 'user@box' } } });
const DEP = { flavor: 'ssh', host: 'user@box' };

const SENT_ROWS = [
  ['deploy without the flag', DEPLOY, " CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE_FRESH='token'"],
  ['deploy --web-page socket', [...DEPLOY, '--web-page', 'socket'], " CLODEX_WEB_PAGE='socket' CLODEX_WIRE_GATE_FRESH='token'"],
  ['deploy --web-page port', [...DEPLOY, '--web-page', 'port'], " CLODEX_WEB_PAGE='port' CLODEX_WIRE_GATE_FRESH='token'"],
  ['upgrade without the flag', UPGRADE, " CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE_FRESH='token'"],
  ['upgrade --web-page socket', [...UPGRADE, '--web-page', 'socket'], " CLODEX_WEB_PAGE='socket' CLODEX_WIRE_GATE_FRESH='token'"],
  ['upgrade --web-page port', [...UPGRADE, '--web-page', 'port'], " CLODEX_WEB_PAGE='port' CLODEX_WIRE_GATE_FRESH='token'"],
];

for (const [name, argv, tail] of SENT_ROWS) {
  test(`what is sent: ${name}`, async () => {
    const r = await cli(argv, { contexts: portNode() });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.strictEqual(r.preamble, `${BASE}${tail}`);
  });
}

const RECORD_ROWS = [
  ['deploy, marker', [...DEPLOY, '--force'], portNode(), GOOD, { ssh: 'user@box', webSocket: SOCKET, deploy: DEP }],
  ['deploy, no marker', [...DEPLOY, '--force'], socketNode(), PLAIN, { ssh: 'user@box', webPort: 7901, deploy: DEP }],
  ['deploy on another wire port, marker', [...DEPLOY, '--port', '8100', '--force'], { box: { ssh: 'user@box', remotePort: 8100, webPort: 8101, deploy: DEP } }, GOOD, { ssh: 'user@box', remotePort: 8100, webSocket: SOCKET, deploy: DEP }],
  ['upgrade of a port node, marker', [...UPGRADE, '--web-page', 'socket'], portNode(), GOOD, { ssh: 'user@box', webSocket: SOCKET, deploy: DEP }],
  ['upgrade of a port node, no marker', UPGRADE, portNode(), PLAIN, { ssh: 'user@box', webPort: 7901, deploy: DEP }],
  ['upgrade of a socket node, marker', UPGRADE, socketNode(), GOOD, { ssh: 'user@box', webSocket: SOCKET, deploy: DEP }],
  ['upgrade of a socket node, no marker', [...UPGRADE, '--web-page', 'port'], socketNode(), PLAIN, { ssh: 'user@box', webPort: 7901, deploy: DEP }],
];

for (const [name, argv, contexts, lines, want] of RECORD_ROWS) {
  test(`the saved record: ${name}`, async () => {
    const r = await cli(argv, { contexts, lines });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.saved.box, want);
    assert.ok(r.stdout.includes('see it in your browser: clodexctl web box'));
    assert.ok(!r.stdout.includes('WARNING: the installer'));
  });
}

const BAD_MARKERS = [
  ['relative', 'marker-junk/web.sock'],
  ['no path', ''],
  ['a parent segment', '/marker-junk/../web.sock'],
  ['a shell character', '/marker-junk/$(x)/web.sock'],
];

for (const [name, bad] of BAD_MARKERS) {
  test(`an invalid marker (${name}): neither key, one fixed warning`, async () => {
    const r = await cli([...DEPLOY, '--force'], { contexts: portNode(), lines: transcript(`::web-socket ${bad}`, `::web-socket ${bad}`) });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.saved.box, { ssh: 'user@box', deploy: DEP });
    assert.strictEqual(r.stdout.split(WARNING).length - 1, 1);
    assert.ok(!r.stdout.includes('marker-junk'));
    assert.ok(!r.stdout.includes('clodexctl web box'));
  });
}

test('an invalid marker beside a valid one still saves neither key', async () => {
  const r = await cli([...DEPLOY, '--force'], { contexts: portNode(), lines: transcript('::web-socket nope', `::web-socket ${SOCKET}`) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.saved.box, { ssh: 'user@box', deploy: DEP });
});

const ndjson = (s) => s.trim().split('\n').map((l) => JSON.parse(l));

test('-o json: the marker and the saved address; an invalid marker is a warning only', async () => {
  const good = ndjson((await cli([...DEPLOY, '--force', '-o', 'json'], { contexts: portNode(), lines: GOOD })).stdout);
  assert.deepStrictEqual(good.filter((e) => e.type === 'web-socket'), [{ type: 'web-socket', path: SOCKET }]);
  assert.deepStrictEqual(good.filter((e) => e.type === 'context'), [{ type: 'context', action: 'overwritten', name: 'box', webSocket: SOCKET }]);
  const bad = ndjson((await cli([...DEPLOY, '--force', '-o', 'json'], { contexts: portNode(), lines: transcript('::web-socket nope') })).stdout);
  assert.deepStrictEqual(bad.filter((e) => e.type === 'web-socket'), []);
  assert.deepStrictEqual(bad.filter((e) => e.type === 'warning'), [{ type: 'warning', text: WARNING }]);
  assert.deepStrictEqual(bad.filter((e) => e.type === 'context'), [{ type: 'context', action: 'overwritten', name: 'box' }]);
});

const STALE = 'the saved web page address of this context is out of date; re-run with --force to update it';
const kept = (web) => ({ box: { ssh: 'user@box', ...web, deploy: DEP } });
const KEPT_ROWS = [
  ['a socket reported, a port kept', DEPLOY, GOOD, kept({ webPort: 7901 }), 1],
  ['a socket reported, another socket kept', DEPLOY, GOOD, kept({ webSocket: '/run/user/1001/clodex-web/web.sock' }), 1],
  ['a socket reported, no address kept', DEPLOY, GOOD, kept({}), 1],
  ['no marker, a socket kept', DEPLOY, PLAIN, kept({ webSocket: SOCKET }), 1],
  ['no marker, another port kept', DEPLOY, PLAIN, kept({ webPort: 8101 }), 1],
  ['no marker, a context of another wire port, no address kept', [...DEPLOY, '--port', '8100'], PLAIN, kept({}), 0],
  ['no marker, the same other wire port, another port kept', [...DEPLOY, '--port', '8100'], PLAIN, kept({ remotePort: 8100, webPort: 7901 }), 1],
  ['the same socket', DEPLOY, GOOD, kept({ webSocket: SOCKET }), 0],
  ['the same port', DEPLOY, PLAIN, kept({ webPort: 7901 }), 0],
  ['no marker, no address kept, so the default port', DEPLOY, PLAIN, kept({}), 0],
  ['no marker, no address kept, the same other wire port', [...DEPLOY, '--port', '8100'], PLAIN, kept({ remotePort: 8100 }), 0],
  ['an invalid marker, which has its own warning', DEPLOY, transcript('::web-socket nope'), kept({ webSocket: SOCKET }), 0],
];

for (const [name, argv, lines, contexts, times] of KEPT_ROWS) {
  test(`a kept record: ${name}: ${times ? 'one line says it is out of date' : 'nothing is said'}`, async () => {
    const r = await cli(argv, { contexts, lines });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes('context "box" already exists — kept it'), 'ENTER: the record was kept');
    assert.deepStrictEqual(r.saved, contexts);
    assert.strictEqual(r.stdout.split('\n').filter((l) => l === `  WARNING: ${STALE}`).length, times);
    assert.strictEqual(r.stdout.split('out of date').length - 1, times);
    const j = ndjson((await cli([...argv, '-o', 'json'], { contexts, lines })).stdout);
    assert.deepStrictEqual(j.filter((e) => e.type === 'warning' && e.text !== WARNING), times ? [{ type: 'warning', text: STALE }] : []);
  });
}

const FOREIGN_ROWS = [
  ['another destination, a port kept, a socket reported', { box: { ssh: 'user@other', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@other' } } }, GOOD],
  ['another destination, a socket kept, no marker', { box: { ssh: 'user@other', webSocket: SOCKET, deploy: { flavor: 'ssh', host: 'user@other' } } }, PLAIN],
  ['another port of the same destination, no marker', { box: { ssh: 'user@box', remotePort: 8100, webPort: 8101, deploy: DEP } }, PLAIN],
];
for (const [name, contexts, lines] of FOREIGN_ROWS) {
  test(`a kept record of another node: ${name}: nothing is said about its web page address`, async () => {
    const r = await cli(DEPLOY, { contexts, lines });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(r.stdout.split('\n').includes('context "box" already exists — kept it (--force to overwrite). It is not a context for this ssh destination and port'), 'ENTER: the record was kept');
    assert.doesNotMatch(r.stdout, /out of date|WARNING/);
    assert.deepStrictEqual(r.saved, contexts);
    const events = ndjson((await cli([...DEPLOY, '-o', 'json'], { contexts, lines })).stdout);
    assert.deepStrictEqual(events.filter((e) => e.type === 'context'), [{ type: 'context', action: 'skipped', name: 'box', reason: 'exists — --force to overwrite' }]);
    assert.deepStrictEqual(events.filter((e) => e.type === 'warning'), []);
  });
}

test('--force over a record that differs updates it and says nothing about an old address', async () => {
  const r = await cli([...DEPLOY, '--force'], { contexts: portNode(), lines: GOOD });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.saved.box, { ssh: 'user@box', webSocket: SOCKET, deploy: DEP });
  assert.ok(!r.stdout.includes('out of date'));
});

const SSM_WARNING = "this node's web page is on a socket file, which an SSM session cannot forward; use an ssh context, or redeploy over ssh with --web-page port";
const SSM_DEPLOY = ['deploy', 'node', 'box', '--ssm', 'i-1'];

async function ssmCli(argv, installerLines, status = 'Success') {
  let stdout = '', stderr = '';
  const contextsFile = ctxFile();
  const trail = ['::step install', ...installerLines, '::ok install', '::step token', '::ok token', '::verify http=200', '::done'].join('\n') + '\n';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {}, sleepFn: async () => {}, contextsFile,
    spawnFn: () => { throw new Error('spawn must not run'); },
    probeSsm: async () => ({ app: 'clodex', host: 'box' }),
    execFn: async (cmd, args) => {
      if (args.includes('describe-instance-information')) return { stdout: '{"InstanceInformationList":[{"InstanceId":"i-1","PingStatus":"Online"}]}' };
      if (args.includes('send-command')) return { stdout: 'cmd-1\n' };
      if (args.includes('get-command-invocation')) return { stdout: JSON.stringify({ Status: status, ResponseCode: status === 'Success' ? 0 : 1, StandardOutputContent: trail, StandardErrorContent: '' }) };
      throw new Error('unexpected aws call');
    },
  });
  const { token, ...box } = JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.box;
  assert.match(token, /^[0-9a-f]{48}$/);
  return { code, stdout, stderr, box };
}

const SSM_DEP = { flavor: 'ssm', target: 'i-1' };
const SSM_ROWS = [
  ['a valid marker', [`::web-socket ${SOCKET}`], { ssm: { target: 'i-1' }, webSocket: SOCKET, deploy: SSM_DEP }, 1],
  ['a valid marker twice', [`::web-socket ${SOCKET}`, `::web-socket ${SOCKET}`], { ssm: { target: 'i-1' }, webSocket: SOCKET, deploy: SSM_DEP }, 1],
  ['no marker', ['::log web port 7901'], { ssm: { target: 'i-1' }, webPort: 7901, deploy: SSM_DEP }, 0],
];

for (const [name, lines, want, times] of SSM_ROWS) {
  test(`an SSM deploy, ${name}: the record and ${times ? 'one warning' : 'no warning'}`, async () => {
    const r = await ssmCli(SSM_DEPLOY, lines);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.box, want);
    assert.strictEqual(r.stdout.split(SSM_WARNING).length - 1, times);
    assert.strictEqual(r.stdout.includes('see it in your browser'), times === 0);
    const j = await ssmCli([...SSM_DEPLOY, '-o', 'json'], lines);
    assert.deepStrictEqual(j.box, want);
    const evs = ndjson(j.stdout);
    assert.deepStrictEqual(evs.filter((e) => e.type === 'warning'), times ? [{ type: 'warning', text: SSM_WARNING }] : []);
    const { ssm, deploy, ...web } = want;
    assert.deepStrictEqual(evs.filter((e) => e.type === 'context'), [{ type: 'context', action: 'added', name: 'box', ...web }]);
  });
}

const SSM_BAD = [
  ['alone, twice', ['::web-socket marker-junk/web.sock', '::web-socket /marker-junk/../web.sock']],
  ['beside a valid one', ['::web-socket marker-junk/web.sock', `::web-socket ${SOCKET}`]],
];

for (const [name, lines] of SSM_BAD) {
  test(`an SSM deploy, an invalid marker ${name}: neither key, one fixed warning`, async () => {
    const r = await ssmCli(SSM_DEPLOY, lines);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.box, { ssm: { target: 'i-1' }, deploy: SSM_DEP });
    assert.strictEqual(r.stdout.split(`  WARNING: ${WARNING}\n`).length - 1, 1);
    assert.ok(!r.stdout.includes('marker-junk'));
    assert.ok(!r.stdout.includes('see it in your browser'));
    const j = await ssmCli([...SSM_DEPLOY, '-o', 'json'], lines);
    assert.deepStrictEqual(j.box, { ssm: { target: 'i-1' }, deploy: SSM_DEP });
    const evs = ndjson(j.stdout);
    assert.deepStrictEqual(evs.filter((e) => e.type === 'warning'), [{ type: 'warning', text: WARNING }]);
    assert.ok(!j.stdout.includes('marker-junk'));
  });
}

test('an SSM deploy that fails, -o json: the relayed output drops an invalid marker and keeps the rest', async () => {
  const lines = ['::web-socket marker-junk/web.sock', `::web-socket ${SOCKET}`, '::fail service restart-failed'];
  const r = await ssmCli([...SSM_DEPLOY, '-o', 'json'], lines, 'Failed');
  assert.notStrictEqual(r.code, 0);
  assert.ok(!r.stdout.includes('marker-junk'));
  const evs = ndjson(r.stdout);
  assert.deepStrictEqual(evs.filter((e) => e.type === 'warning' && e.text === WARNING), [{ type: 'warning', text: WARNING }]);
  const [{ output }] = evs.filter((e) => e.type === 'error');
  assert.ok(output.includes('::fail service restart-failed\n'));
  assert.ok(output.includes(`::web-socket ${SOCKET}\n`));
});

const DRY_ROWS = [
  [[], '  web     socket on a fresh install; an existing node keeps the kind its web.conf names', null],
  [['--web-page', 'socket'], '  web     socket (--web-page)', 'socket'],
  [['--web-page', 'port'], '  web     port (--web-page)', 'port'],
];

for (const [extra, line, mode] of DRY_ROWS) {
  test(`dry run names the web page mode: ${extra.join(' ') || 'no flag'}`, async () => {
    const text = await cli([...DEPLOY, ...extra, '--dry-run'], { contexts: portNode() });
    assert.strictEqual(text.code, 0, text.stderr);
    assert.ok(text.stdout.split('\n').includes(line), text.stdout);
    const [ev] = ndjson((await cli([...DEPLOY, ...extra, '--dry-run', '-o', 'json'], { contexts: portNode() })).stdout);
    assert.strictEqual(ev.webPage, mode);
    assert.deepStrictEqual(text.runs, []);
  });
}

const OTHER = {
  ssm: { ssm: { target: 'i-1' }, token: 'fake', deploy: { flavor: 'ssm', target: 'i-1' } },
  docker: { url: 'http://127.0.0.1:7900', deploy: { flavor: 'docker', container: 'clodexctl-box' } },
  helm: { kubectl: { target: 'svc/box', namespace: 'clodex' }, deploy: { flavor: 'helm', release: 'box', namespace: 'clodex' } },
  fargate: { ssm: { ecs: 'c/box-node' }, deploy: { flavor: 'fargate', stack: 'box' } },
};
const REFUSED_ROWS = [
  ['deploy --ssm', ['deploy', 'node', 'box', '--ssm', 'i-1'], {}, 'socket', SSH_ONLY],
  ['deploy --docker', ['deploy', 'node', 'box', '--docker'], {}, 'socket', SSH_ONLY],
  ['deploy --helm', ['deploy', 'node', 'box', '--helm'], {}, 'port', SSH_ONLY],
  ['deploy --fargate', ['deploy', 'node', 'box', '--fargate'], {}, 'port', SSH_ONLY],
  ['upgrade of an ssm node', ['upgrade', 'node', 'box'], { box: OTHER.ssm }, 'socket', SSH_ONLY],
  ['upgrade of a docker node', ['upgrade', 'node', 'box'], { box: OTHER.docker }, 'socket', SSH_ONLY],
  ['upgrade of a helm node', ['upgrade', 'node', 'box'], { box: OTHER.helm }, 'port', SSH_ONLY],
  ['upgrade of a fargate node', ['upgrade', 'node', 'box'], { box: OTHER.fargate }, 'port', SSH_ONLY],
  ['deploy --ssh, another value', DEPLOY, {}, 'tcp', BAD_VALUE],
  ['deploy --ssh, an empty value', DEPLOY, {}, '', BAD_VALUE],
  ['upgrade of an ssh node, another value', UPGRADE, portNode(), 'Socket', BAD_VALUE],
];

for (const [name, argv, contexts, value, want] of REFUSED_ROWS) {
  test(`--web-page is refused before anything runs: ${name}`, async () => {
    const r = await cli([...argv, `--web-page=${value}`], { contexts });
    assert.strictEqual(r.code, EXIT.USAGE);
    assert.ok(r.stderr.endsWith(want), r.stderr);
    assert.deepStrictEqual(r.runs, []);
    assert.deepStrictEqual(r.calls, []);
    assert.deepStrictEqual(r.saved, contexts);
  });
}

test('the SSM wrapper sets neither variable', () => {
  const s = D.buildSsmScript({ port: 7900, token: 'fake', repo: 'r', branch: 'm' });
  assert.ok(s.includes(`${BASE}\n`), 'ENTER: the preamble is in the wrapper');
  assert.doesNotMatch(s, /CLODEX_WEB_PAGE(_FRESH)?='/);
});
