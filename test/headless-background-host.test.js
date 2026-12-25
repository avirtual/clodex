'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { until } = require('./lib/poll');
const { killPid } = require('./lib/kill-pid');
const { hostRoots, launchHeadless, launchHeadlessBackground } = require('./helpers/host-launch');
const { NONCE_ENV, OUTPUT_FILE, OUTPUT_LIMIT_BYTES } = require('../headless-background');
const { OVERRIDE_VAR, readOwner } = require('../host-folder-lock');
const { UNSUPERVISED_REASON } = require('../headless-restart');

const LOG_LINE = /^\d{4}-\d\d-\d\dT\S+ {2}(INFO|WARN|ERROR|DEBUG) {2}\[/m;

async function holdPort() {
  const srv = net.createServer((sock) => sock.destroy());
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  return { port: srv.address().port, close: () => new Promise((resolve) => { srv.close(resolve); }) };
}

async function freePorts(n) {
  const held = [];
  for (let i = 0; i < n; i++) held.push(await holdPort());
  await Promise.all(held.map((h) => h.close()));
  return held.map((h) => h.port);
}

const webEnv = (port) => ({ CLODEX_WEB_PORT: String(port), CLODEX_WEB_HOST: '127.0.0.1' });

function request(port, { method = 'GET', url = '/' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function alive(pid) {
  try { return killPid(pid, 0); } catch (e) { return e.code === 'EPERM'; }
}

const pidOf = (r) => Number(/^Clodex node started in the background, pid (\d+)$/m.exec(r.stdout)[1]);
const logOf = (F) => fs.readFileSync(path.join(F.home, 'clodex.log'), 'utf8');

async function foregroundStarts(t, root, F) {
  const host = launchHeadless(t, root, { ...F, waitMs: 4000 });
  await host.waitFor(/startup complete/);
  assert.strictEqual(host.out.closed, false);
}

test('background start: five lines, exit 0, the node outlives the launcher and answers; SIGTERM ends it and a foreground start follows', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const [web] = await freePorts(1);
  const envOut = path.join(root, 'probe-env.txt');
  const launcher = launchHeadlessBackground(t, root, { ...F, extra: { ...webEnv(web), CLODEX_SUPERVISED: '1', CLODEX_TEST_ENV_OUT: envOut } });
  const r = await launcher.exited;
  assert.strictEqual(r.code, 0, launcher.dump());
  const pid = pidOf(r);
  assert.deepStrictEqual(r.stdout.split('\n'), [
    `Clodex node started in the background, pid ${pid}`,
    `data folder: ${F.data}`,
    `listening: web on ${web}`,
    '0 sessions restored',
    `to stop it: kill -TERM ${pid}`,
    '',
  ]);
  assert.strictEqual(r.stderr, '');
  assert.notStrictEqual(pid, launcher.proc.pid);
  assert.strictEqual(readOwner(F.data, 'data').pid, pid);
  assert.strictEqual(alive(pid), true, 'the node lives after its launcher');
  assert.strictEqual((await request(web)).status, 200);

  const probeEnv = fs.readFileSync(envOut, 'utf8');
  assert.match(probeEnv, /^CLODEX_DATA_DIR=/m, 'ENTER: the first process the node starts, before the engine, wrote its environment');
  assert.doesNotMatch(probeEnv, new RegExp(`^(${NONCE_ENV}|CLODEX_SUPERVISED|NODE_CHANNEL_FD)=`, 'm'));

  const output = path.join(F.home, OUTPUT_FILE);
  assert.match(logOf(F), LOG_LINE, 'ENTER: the log file has log lines');
  assert.match(logOf(F), /INFO {2}\[startup\] {2}startup complete — web on \d+, 0 sessions restored$/m);
  assert.doesNotMatch(fs.readFileSync(output, 'utf8'), LOG_LINE);
  assert.strictEqual(fs.statSync(output).mode & 0o777, 0o600);
  t.diagnostic(r.stdout.trim().replace(/\n/g, ' | '));

  killPid(pid, 'SIGTERM');
  assert.strictEqual(await until(() => !alive(pid), 10000), true, 'gone within 10 s');
  await foregroundStarts(t, root, F);
});

test('background start with the web port taken: non-zero with the port and the reason, no node left', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const held = await holdPort();
  t.after(held.close);
  const launcher = launchHeadlessBackground(t, root, { ...F, extra: webEnv(held.port) });
  const r = await launcher.exited;
  assert.strictEqual(r.code, 1, launcher.dump());
  assert.strictEqual(r.stdout, '');
  assert.deepStrictEqual(r.stderr.split('\n').slice(0, 1), [
    `background start failed: startup incomplete — web not listening on ${held.port} (port already in use), 0 sessions restored`,
  ]);
  assert.match(r.stderr, /\nno node was left running\n$/);
  assert.match(logOf(F), /background launch not acknowledged \(the launcher closed the channel\) — engine\.shutdown\(\)/);
  assert.strictEqual(alive(readOwner(F.data, 'data').pid), false);
  t.diagnostic(r.stderr.trim().replace(/\n/g, ' | '));
  await foregroundStarts(t, root, F);
});

test('background start of a web page that answers only 503: non-zero, no node left', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const [web] = await freePorts(1);
  const launcher = launchHeadlessBackground(t, root, { ...F, extra: { CLODEX_WEB_PORT: String(web) } });
  const r = await launcher.exited;
  assert.strictEqual(r.code, 1, launcher.dump());
  assert.match(r.stderr, new RegExp(`^background start failed: startup incomplete — web on ${web} answers 503 \\(no token on a non-loopback address\\), 0 sessions restored\n`));
  assert.strictEqual(alive(readOwner(F.data, 'data').pid), false);
});

test('a second background start on the folders of a running node reports the refusal with the owner; the first node and its output file are untouched', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const [web] = await freePorts(1);
  const first = await launchHeadlessBackground(t, root, { ...F, extra: webEnv(web) }).exited;
  const pid = pidOf(first);
  const output = path.join(F.home, OUTPUT_FILE);
  const before = fs.readFileSync(output, 'utf8');
  const second = launchHeadlessBackground(t, root, F);
  const r = await second.exited;
  assert.strictEqual(r.code, 1, second.dump());
  assert.strictEqual(r.stdout, '');
  const [head, refusal, last] = r.stderr.split('\n');
  assert.strictEqual(head, 'background start failed: the node ended with exit code 1 before it was up');
  assert.ok(refusal.startsWith(`refusing to start: ${F.data} is in use by another Clodex (last recorded owner: headless `), r.stderr);
  assert.ok(refusal.includes(`, pid ${pid}, since `), r.stderr);
  assert.strictEqual(last, 'no node was left running');
  assert.strictEqual((await request(web)).status, 200);
  assert.strictEqual(readOwner(F.data, 'data').pid, pid);
  assert.strictEqual(fs.readFileSync(output, 'utf8'), before);
  t.diagnostic(r.stderr.trim().replace(/\n/g, ' | '));
});

test('without the folder lock, a second background start refused by the pid file leaves the output file of the running node alone', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const extra = { [OVERRIDE_VAR]: 'off' };
  const first = launchHeadlessBackground(t, root, { ...F, extra });
  const { code } = await first.exited;
  assert.strictEqual(code, 0, first.dump());
  const output = path.join(F.home, OUTPUT_FILE);
  fs.appendFileSync(output, 'x'.repeat(OUTPUT_LIMIT_BYTES + 1));
  const before = fs.readFileSync(output, 'utf8');
  const second = launchHeadlessBackground(t, root, { ...F, extra });
  const r = await second.exited;
  assert.strictEqual(r.code, 1, second.dump());
  assert.match(r.stderr, new RegExp(`^another Clodex headless instance is running \\(pid ${pidOf(first.out)}\\); refusing to start$`, 'm'));
  assert.strictEqual(fs.readFileSync(output, 'utf8').length, before.length);
});

test('two background starts at once on the same folders: exactly one exits 0', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const both = [launchHeadlessBackground(t, root, F), launchHeadlessBackground(t, root, F)];
  const results = await Promise.all(both.map((h) => h.exited));
  assert.deepStrictEqual(results.map((r) => r.code).sort(), [0, 1], both.map((h) => h.dump()).join('\n'));
  const won = results.find((r) => r.code === 0);
  const lost = results.find((r) => r.code === 1);
  assert.match(lost.stderr, /^refusing to start: .* is in use by another Clodex/m);
  assert.strictEqual(readOwner(F.data, 'data').pid, pidOf(won));
  assert.strictEqual(alive(pidOf(won)), true);
});

test('a launcher killed before the node was ready leaves no node on the folders', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const started = path.join(root, 'probe-started');
  const gate = path.join(root, 'gate');
  const shell = path.join(root, 'gated-shell');
  fs.writeFileSync(shell, '#!/bin/sh\n: > "$CLODEX_TEST_STARTED"\nwhile [ ! -e "$CLODEX_TEST_GATE" ] && [ -d "${CLODEX_TEST_GATE%/*}" ]; do sleep 0.02; done\nprintf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"\n', { mode: 0o755 });
  const launcher = launchHeadlessBackground(t, root, { ...F, extra: { SHELL: shell, CLODEX_TEST_STARTED: started, CLODEX_TEST_GATE: gate } });
  assert.strictEqual(await until(() => fs.existsSync(started) || launcher.out.closed, 60000), true);
  assert.strictEqual(launcher.out.closed, false, `ENTER: the launcher still waits ${launcher.dump()}`);
  const { pid } = readOwner(F.data, 'data');
  assert.strictEqual(alive(pid), true, 'ENTER: the node holds the folders and is not ready');
  launcher.proc.kill('SIGKILL');
  await launcher.exited;
  fs.writeFileSync(gate, '');
  assert.strictEqual(await until(() => !alive(pid), 30000), true, logOf(F));
  assert.match(logOf(F), /background launch not acknowledged \(the launcher closed the channel\) — engine\.shutdown\(\)/);
});

test('a background node started from a supervised environment refuses a restart over the peer wire and runs on', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const [wire] = await freePorts(1);
  const launcher = launchHeadlessBackground(t, root, { ...F, extra: { CLODEX_SUPERVISED: '1', CLODEX_REMOTE_ENABLE: '1', CLODEX_REMOTE_PORT: String(wire) } });
  const r = await launcher.exited;
  assert.strictEqual(r.code, 0, launcher.dump());
  assert.match(r.stdout, new RegExp(`^listening: peer wire on ${wire}$`, 'm'));
  const answer = await request(wire, { method: 'POST', url: '/api/restart' });
  assert.deepStrictEqual({ status: answer.status, body: JSON.parse(answer.body) }, { status: 409, body: { ok: false, error: UNSUPERVISED_REASON } });
  assert.match(logOf(F), /restart capability: unsupervised — \[agent:reboot\] is refused/);
  assert.strictEqual(alive(pidOf(r)), true);
});

test('a background start rotates an oversized clodex.log and starts an oversized output file afresh, mode 0600', async (t) => {
  const { root, folders } = hostRoots('background-host-');
  const F = folders();
  const log = path.join(F.home, 'clodex.log');
  const output = path.join(F.home, OUTPUT_FILE);
  fs.writeFileSync(log, 'old log\n');
  fs.truncateSync(log, 5 * 1024 * 1024 + 1);
  fs.writeFileSync(output, 'x'.repeat(OUTPUT_LIMIT_BYTES + 1), { mode: 0o644 });
  const launcher = launchHeadlessBackground(t, root, F);
  assert.strictEqual((await launcher.exited).code, 0, launcher.dump());
  assert.ok(fs.statSync(`${log}.1`).size > 5 * 1024 * 1024);
  assert.match(logOf(F), /startup — Clodex headless/);
  assert.ok(fs.statSync(log).size < 1024 * 1024);
  assert.ok(fs.statSync(output).size < 64 * 1024, 'started afresh');
  assert.strictEqual(fs.statSync(output).mode & 0o777, 0o600);
});

test('an unknown option is refused with exit 2 before a folder is touched', async (t) => {
  const { root } = hostRoots('background-host-');
  const F = { data: path.join(root, 'no-data'), home: path.join(root, 'no-home') };
  const host = launchHeadless(t, root, { ...F, args: ['--background', '--backgruond=now'] });
  const r = await host.exited;
  assert.deepStrictEqual({ code: r.code, stdout: r.stdout, stderr: r.stderr }, { code: 2, stdout: '', stderr: 'clodex: unknown option --backgruond\n' });
  assert.deepStrictEqual([fs.existsSync(F.data), fs.existsSync(F.home)], [false, false]);
});
