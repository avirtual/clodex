'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { until } = require('./lib/poll');
const { killPid } = require('./lib/kill-pid');
const { backgroundRoots, launchHeadless, launchHeadlessBackground, askHost } = require('./helpers/host-launch');
const { OUTPUT_FILE } = require('../headless-background');
const { RECORD_FILE, SOCKET_FILE } = require('../headless-control');
const { liveHolder } = require('../headless-lock');

const REFUSED = '{"ok":false,"error":"refused"}\n';
const NONE = 'no background node for this data folder\n';

function alive(pid) {
  try { return killPid(pid, 0); } catch (e) { return e.code === 'EPERM'; }
}

const inData = (F, name) => path.join(F.data, name);
const recordOf = (F) => JSON.parse(fs.readFileSync(inData(F, RECORD_FILE), 'utf8'));
const left = (F) => [RECORD_FILE, SOCKET_FILE, 'headless.pid'].filter((n) => fs.existsSync(inData(F, n)));
const shape = (r) => ({ code: r.code, stdout: r.stdout, stderr: r.stderr });

async function started(t, root, F, extra = {}) {
  const launcher = launchHeadlessBackground(t, root, { ...F, extra });
  const r = await launcher.exited;
  assert.strictEqual(r.code, 0, launcher.dump());
  return Number(/^Clodex node started in the background, pid (\d+)$/m.exec(r.stdout)[1]);
}

function talk(F, bytes) {
  return new Promise((resolve) => {
    let text = '';
    const sock = net.connect(inData(F, SOCKET_FILE));
    sock.on('error', () => {});
    sock.on('data', (d) => { text += d; });
    sock.on('close', () => resolve(text));
    sock.on('connect', () => sock.write(bytes));
  });
}

async function freePort() {
  const srv = net.createServer();
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  const { port } = srv.address();
  await new Promise((resolve) => { srv.close(resolve); });
  return port;
}

const webStatus = (port) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', (e) => resolve(e.code));
});

function snapshot(...folders) {
  return folders.flatMap((dir) => fs.readdirSync(dir).sort().map((name) => {
    const st = fs.lstatSync(path.join(dir, name), { bigint: true });
    return `${path.join(dir, name)} ${st.ino} ${st.size} ${st.mtimeNs} ${st.mode}`;
  }));
}

test('start, --status, --stop, --status, start again: the pid is the launcher\'s, nothing is left, the second node is another incarnation', async (t) => {
  const { root, folders } = backgroundRoots();
  const F = folders();
  const pid = await started(t, root, F);
  const first = recordOf(F);
  const status = await askHost(t, root, F, '--status');
  assert.deepStrictEqual({ code: status.code, stderr: status.stderr }, { code: 0, stderr: '' });
  const lines = status.stdout.split('\n');
  assert.deepStrictEqual([lines[0], ...lines.slice(2)], [
    `Clodex node running in the background, pid ${pid}`, `data folder: ${F.data}`, 'listening: no listeners asked for', '0 sessions', '',
  ]);
  assert.strictEqual(lines[1].startsWith(`version ${require('../package.json').version}, started ${first.startedAt}, up `), true, lines[1]);
  assert.deepStrictEqual(left(F), [RECORD_FILE, SOCKET_FILE, 'headless.pid'], 'ENTER: all three are there while it runs');
  assert.deepStrictEqual(shape(await askHost(t, root, F, '--stop')), { code: 0, stdout: `Clodex node stopped, pid ${pid}\n`, stderr: '' });
  assert.strictEqual(await until(() => !alive(pid), 10000), true);
  assert.deepStrictEqual(left(F), []);
  assert.match(fs.readFileSync(path.join(F.home, 'clodex.log'), 'utf8'), /--stop — engine\.shutdown\(\), killing all sessions$/m);
  assert.deepStrictEqual(shape(await askHost(t, root, F, '--status')), { code: 1, stdout: '', stderr: NONE });
  await started(t, root, F);
  assert.notStrictEqual(recordOf(F).incarnation, first.incarnation);
});

test('a live node: private modes, a refused second start changes neither record nor socket, foreign requests are refused, the key is nowhere else', async (t) => {
  const { root, folders } = backgroundRoots();
  const F = folders();
  const pid = await started(t, root, F);
  const [record, socket] = [inData(F, RECORD_FILE), inData(F, SOCKET_FILE)];
  assert.deepStrictEqual([record, socket].map((f) => fs.lstatSync(f).mode & 0o777), [0o600, 0o600]);
  assert.strictEqual(fs.lstatSync(socket).isSocket(), true);

  const held = () => [fs.readFileSync(record, 'utf8'), fs.lstatSync(record).ino, fs.lstatSync(socket).ino];
  const before = held();
  const second = await launchHeadless(t, root, { ...F, args: ['--background'] }).exited;
  assert.strictEqual(second.code, 1, second.stdout);
  assert.match(second.stderr, /is in use by another Clodex/);
  assert.deepStrictEqual(held(), before);

  const { incarnation, key } = recordOf(F);
  const line = (o) => `${JSON.stringify(o)}\n`;
  assert.strictEqual(await talk(F, line({ op: 'stop', incarnation, key: key.replace(/./g, '0') })), REFUSED, 'wrong key');
  assert.strictEqual(await talk(F, line({ op: 'stop', incarnation: incarnation.replace(/\w/g, '0'), key })), REFUSED, 'wrong incarnation');
  assert.strictEqual(await talk(F, 'x'.repeat(5000)), REFUSED, 'oversize');

  const status = await askHost(t, root, F, '--status');
  assert.strictEqual(status.code, 0, status.stderr);
  const stop = await askHost(t, root, F, '--stop');
  assert.strictEqual(stop.code, 0, stop.stderr);
  assert.strictEqual(alive(pid), false);
  const seen = { log: path.join(F.home, 'clodex.log'), output: path.join(F.home, OUTPUT_FILE) };
  assert.match(fs.readFileSync(seen.log, 'utf8'), /startup complete/, 'ENTER: the log of this node');
  const texts = [fs.readFileSync(seen.log, 'utf8'), fs.readFileSync(seen.output, 'utf8'), ...[second, status, stop].flatMap((r) => [r.stdout, r.stderr])];
  assert.deepStrictEqual(texts.map((text) => text.includes(key)), texts.map(() => false));
});

test('a node that ended without its own shutdown leaves a stale record: --status and --stop exit 1 and change nothing; so does its record in another folder', async (t) => {
  const { root, folders } = backgroundRoots();
  const F = folders();
  const pid = await started(t, root, F);
  killPid(pid, 'SIGKILL');
  assert.strictEqual(await until(() => !alive(pid), 10000), true);
  assert.deepStrictEqual(left(F), [RECORD_FILE, SOCKET_FILE, 'headless.pid'], 'ENTER: everything is left behind');
  const before = snapshot(F.data, F.home);
  for (const command of ['--status', '--stop']) {
    assert.deepStrictEqual(shape(await askHost(t, root, F, command)), {
      code: 1, stdout: '', stderr: `stale: the node this folder records (pid ${pid}) is not answering, nothing listens on its socket; nothing was changed\n`,
    });
  }
  assert.deepStrictEqual(snapshot(F.data, F.home), before);

  const G = folders();
  fs.copyFileSync(inData(F, RECORD_FILE), inData(G, RECORD_FILE));
  const copied = snapshot(G.data, G.home);
  for (const command of ['--status', '--stop']) {
    assert.deepStrictEqual(shape(await askHost(t, root, G, command)), {
      code: 1, stdout: '', stderr: `the record in this data folder is of another folder (data folder ${F.data}, Clodex home ${F.home}): nothing was changed\n`,
    });
  }
  assert.deepStrictEqual(snapshot(G.data, G.home), copied);
});

test('a foreground node removes a leftover record and socket, opens none of its own, and --stop leaves it running', async (t) => {
  const { root, folders } = backgroundRoots();
  const F = folders();
  const pid = await started(t, root, F);
  killPid(pid, 'SIGKILL');
  await until(() => !alive(pid), 10000);
  assert.deepStrictEqual(left(F), [RECORD_FILE, SOCKET_FILE, 'headless.pid'], 'ENTER: the leftovers are there');
  const web = await freePort();
  const host = launchHeadless(t, root, { ...F, waitMs: 4000, extra: { CLODEX_WEB_PORT: String(web), CLODEX_WEB_HOST: '127.0.0.1' } });
  await host.waitFor(/startup complete/);
  assert.deepStrictEqual(left(F), ['headless.pid']);
  const known = liveHolder({ file: inData(F, 'headless.pid') });
  assert.ok([null, host.proc.pid].includes(known), String(known));
  const r = await askHost(t, root, F, '--stop');
  assert.deepStrictEqual(shape(r), {
    code: 1, stdout: '',
    stderr: NONE + (known ? `the node on this folder (pid ${known}) was not started with --background: stop it from its own terminal or service\n` : ''),
  });
  assert.deepStrictEqual(shape(await askHost(t, root, F, '--status')), shape(r));
  assert.deepStrictEqual([await webStatus(web), await webStatus(web)], [200, 200], 'its event loop turned after the commands and it still serves');
  assert.strictEqual(host.out.closed, false);
  assert.strictEqual(alive(host.proc.pid), true);
});

test('SIGTERM on a background node removes record and socket too; something else at the socket path refuses the next start and is kept', async (t) => {
  const { root, folders } = backgroundRoots();
  const F = folders();
  const pid = await started(t, root, F);
  assert.deepStrictEqual(left(F), [RECORD_FILE, SOCKET_FILE, 'headless.pid'], 'ENTER: they are there');
  killPid(pid, 'SIGTERM');
  assert.strictEqual(await until(() => !alive(pid), 10000), true);
  assert.deepStrictEqual(left(F), []);
  fs.writeFileSync(inData(F, SOCKET_FILE), 'mine');
  const r = await launchHeadlessBackground(t, root, F).exited;
  assert.strictEqual(r.code, 1, r.stdout);
  assert.match(r.stderr, new RegExp(`^refusing to start: .*/\\${SOCKET_FILE} is not a socket and was left as it is$`, 'm'));
  assert.deepStrictEqual(left(F), [SOCKET_FILE]);
  assert.strictEqual(fs.readFileSync(inData(F, SOCKET_FILE), 'utf8'), 'mine');
});

test('--stop ends a node with a live session, and the session with it', async (t) => {
  const { root, folders } = backgroundRoots();
  const F = folders();
  const shell = path.join(root, 'live-shell');
  const seen = path.join(root, 'shell-pid');
  fs.writeFileSync(shell, `#!/bin/sh\nif [ "$1" = -ilc ]; then printf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"; exit; fi\necho $$ > ${seen}\nexec cat\n`, { mode: 0o755 });
  fs.writeFileSync(inData(F, 'sessions.json'), JSON.stringify([{ name: 'shell', type: 'bash', cwd: root, workspaceId: 'default' }]));
  const pid = await started(t, root, F, { SHELL: shell });
  assert.strictEqual(await until(() => fs.existsSync(seen) && fs.readFileSync(seen, 'utf8').endsWith('\n'), 10000), true, 'ENTER: the session shell runs');
  const session = Number(fs.readFileSync(seen, 'utf8'));
  assert.strictEqual(alive(session), true);
  assert.match((await askHost(t, root, F, '--status')).stdout, /^1 session$/m);
  assert.deepStrictEqual(shape(await askHost(t, root, F, '--stop')), { code: 0, stdout: `Clodex node stopped, pid ${pid}\n`, stderr: '' });
  assert.strictEqual(await until(() => !alive(session), 10000), true, 'the session ended');
  assert.deepStrictEqual(left(F), []);
});

test('--status and --stop on folders that do not exist create nothing; combined options exit 2', async (t) => {
  const { root } = backgroundRoots();
  const F = { data: path.join(root, 'no-data'), home: path.join(root, 'no-home') };
  for (const command of ['--status', '--stop']) assert.deepStrictEqual(shape(await askHost(t, root, F, command)), { code: 1, stdout: '', stderr: NONE });
  const both = await launchHeadless(t, root, { ...F, args: ['--stop', '--status'] }).exited;
  assert.deepStrictEqual(shape(both), { code: 2, stdout: '', stderr: 'clodex: --status and --stop cannot be used together\n' });
  assert.deepStrictEqual([fs.existsSync(F.data), fs.existsSync(F.home)], [false, false]);
});

test('a data folder whose control socket path is over the limit is refused by the launcher before a node is started', async (t) => {
  const { root, folders } = backgroundRoots();
  const F = folders();
  F.data = path.join(F.data, 'd'.repeat(100));
  const bytes = Buffer.byteLength(path.join(F.data, SOCKET_FILE));
  const r = await launchHeadlessBackground(t, root, F).exited;
  assert.strictEqual(r.code, 1, r.stdout);
  assert.ok(r.stderr.startsWith(`background start refused: the path of the control socket is ${bytes} bytes long and the limit is ${process.platform === 'linux' ? 107 : 103}: `), r.stderr);
  assert.deepStrictEqual([fs.existsSync(F.data), fs.readdirSync(F.home)], [false, []]);
});

const AT_ACK = `const real = process.emit; process.emit = function (name, m, ...rest) {
  if (name !== 'message' || !m || m.type !== 'ack') return real.call(this, name, m, ...rest);
  require('node:fs').writeFileSync(process.env.CLODEX_TEST_PID, String(process.pid)); process.kill(process.pid, 'SIGTERM'); return true;
};
`;
const AT_RECORD = `const fs = require('node:fs'); const real = fs.renameSync; fs.renameSync = (from, to) => {
  real(from, to);
  if (String(to).endsWith('.node-record.json')) { fs.writeFileSync(process.env.CLODEX_TEST_PID, String(process.pid)); process.kill(process.pid, 'SIGTERM'); }
};
`;
for (const [moment, hook] of [['before the node has read it', AT_ACK], ['while the node writes its record', AT_RECORD]]) {
  test(`SIGTERM after the launcher's ack, ${moment}: the node ends through its own stop, nothing is left, the launcher says so`, async (t) => {
    const { root, folders } = backgroundRoots();
    const F = folders();
    const preload = path.join(root, 'sigterm.js');
    const pidFile = path.join(root, 'node-pid');
    fs.writeFileSync(preload, hook);
    const r = await launchHeadlessBackground(t, root, { ...F, extra: { NODE_OPTIONS: `--require ${JSON.stringify(preload)}`, CLODEX_TEST_PID: pidFile } }).exited;
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.strictEqual(await until(() => !alive(pid), 10000), true);
    assert.match(fs.readFileSync(path.join(F.home, 'clodex.log'), 'utf8'), /SIGTERM — engine\.shutdown\(\), killing all sessions$/m);
    assert.deepStrictEqual(left(F), []);
    assert.strictEqual(r.code, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^background start failed: /);
  });
}
