'use strict';
// plugin-launch-failures.test.js — a plugin that hangs, exits or throws from a
// timer while loading is counted as a failed launch and held back after
// QUARANTINE_AFTER of them, exactly as one whose activate() throws already is.
// Each launch is a real child process: the three failure modes take the process
// with them, so nothing inside it can observe them.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const EventEmitter = require('node:events');

const { createPluginLoader } = require('../plugin-loader');
const { HOST_API_VERSION } = require('../plugin-api');
const { mkTmpRoot } = require('./lib/tmp-roots');

const CHILD = path.join(__dirname, 'fixtures', 'plugin-launch', 'child.js');
const BOUND_MS = 5000;
const BLOCK_MARKER = 'BLOCKED\n';

const HEALTHY = 'module.exports.activate = () => {};\n';
const HANG = `require('node:fs').writeSync(1, ${JSON.stringify(BLOCK_MARKER)});\n`
  + 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);\n';
const EXIT = 'process.exit(0);\n';
const LATE_THROW = "setTimeout(() => { throw new Error('late boom'); }, 10);\n";

function manifest(id) {
  return JSON.stringify({ id, name: id, version: '1.0.0', hostApi: HOST_API_VERSION, entry: { engine: 'engine.js' } });
}

function mkFixture(boomBody) {
  const root = mkTmpRoot('clodex-plugin-launch-');
  const plugins = path.join(root, 'plugins');
  for (const [id, body] of [['alpha', HEALTHY], ['boom', boomBody]]) {
    fs.mkdirSync(path.join(plugins, id), { recursive: true });
    fs.writeFileSync(path.join(plugins, id, 'manifest.json'), manifest(id));
    fs.writeFileSync(path.join(plugins, id, 'engine.js'), body);
  }
  const uiFile = path.join(root, 'ui-settings.json');
  fs.writeFileSync(uiFile, JSON.stringify({ plugins: { enabled: ['alpha', 'boom'] } }));
  return {
    plugins, uiFile,
    ui: () => JSON.parse(fs.readFileSync(uiFile, 'utf8')),
    fixBoom: () => fs.writeFileSync(path.join(plugins, 'boom', 'engine.js'), HEALTHY),
  };
}

function launch(fx, ...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CHILD, fx.plugins, fx.uiFile, ...args], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let killed = null;
    const bound = setTimeout(() => { killed = 'bound'; child.kill('SIGKILL'); }, BOUND_MS);
    child.stdout.on('data', (d) => {
      stdout += d;
      if (stdout.includes(BLOCK_MARKER) && !killed) { killed = 'marker'; child.kill('SIGKILL'); }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('exit', (code, signal) => {
      clearTimeout(bound);
      const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
      resolve({ code, signal, killed, stderr, result: line ? JSON.parse(line.slice('RESULT '.length)) : null });
    });
  });
}

const row = (r, id) => r.result.find((p) => p.id === id);

for (const [name, body, failed] of [
  ['blocks at top level', HANG, (r) => r.killed === 'marker' && r.result === null],
  ['calls process.exit(0) at top level', EXIT, (r) => r.code === 0 && r.result === null],
  ['throws from a 10 ms timer after load', LATE_THROW, (r) => r.code !== 0 && r.result !== null && row(r, 'boom').ok === true],
]) {
  test(`a plugin that ${name} is held back after two failed launches; a healthy neighbour loads every time; Retry clears it`, async () => {
    const fx = mkFixture(body);

    const first = await launch(fx, 'launch');
    assert.ok(failed(first), `launch 1 did not fail as the fixture should: ${JSON.stringify({ code: first.code, signal: first.signal, killed: first.killed, result: first.result })}`);
    assert.strictEqual((fx.ui().plugins._failures || {}).boom && fx.ui().plugins._failures.boom.count, body === LATE_THROW ? 1 : undefined,
      'a late throw is counted as it happens; a hang or exit leaves only the mark');

    const second = await launch(fx, 'launch');
    assert.ok(failed(second), `launch 2 did not fail as the fixture should: ${JSON.stringify({ code: second.code, signal: second.signal, killed: second.killed })}`);

    const third = await launch(fx, 'launch');
    assert.strictEqual(third.code, 0, `launch 3 did not come up: signal=${third.signal} killed=${third.killed}\n${third.stderr}`);
    assert.strictEqual(row(third, 'boom').skipped, 'quarantined', 'ENTER: boom is held back on launch 3');
    assert.deepStrictEqual(row(third, 'alpha'), { id: 'alpha', ok: true }, 'the healthy neighbour loads');
    const rec = fx.ui().plugins._failures.boom;
    assert.strictEqual(rec.count, 2);
    assert.match(rec.error, body === LATE_THROW ? /engine threw after load: late boom/ : /did not finish loading at the previous launch/,
      'the row says why');
    assert.strictEqual(fx.ui().plugins._loading, undefined, 'a completed launch leaves no mark');

    fx.fixBoom();
    const retry = await launch(fx, 'retry', 'boom');
    assert.strictEqual(retry.code, 0, retry.stderr);
    assert.deepStrictEqual(retry.result, { ok: true });
    assert.strictEqual(fx.ui().plugins._failures.boom, undefined, 'Retry clears the record');

    const fourth = await launch(fx, 'launch');
    assert.strictEqual(fourth.code, 0, fourth.stderr);
    assert.deepStrictEqual(row(fourth, 'boom'), { id: 'boom', ok: true }, 'after Retry the plugin loads again');
  });
}

test('a healthy plugin loads on every launch and leaves neither a mark nor a strike', async () => {
  const fx = mkFixture(HEALTHY);
  for (let i = 0; i < 2; i++) {
    const r = await launch(fx, 'launch');
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.result, [{ id: 'alpha', ok: true }, { id: 'boom', ok: true }]);
  }
  assert.deepStrictEqual(fx.ui().plugins, { enabled: ['alpha', 'boom'] });
});

// ── The late-failure rule, in process ───────────────────────────────────────

function mkInProcess(priorFailures = {}) {
  const root = mkTmpRoot('clodex-plugin-late-');
  const dir = path.join(root, 'alpha');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), manifest('alpha'));
  fs.writeFileSync(path.join(dir, 'engine.js'), HEALTHY);
  let state = { plugins: { enabled: ['alpha'], _failures: priorFailures } };
  const processApi = new EventEmitter();
  const loader = createPluginLoader({
    fs, path, pluginsDir: root,
    getUiSettings: () => ({ get: () => state, set: (patch) => { state = { ...state, ...patch }; } }),
    log: { info: () => {} },
    requireModule: (p) => require(p),
    processApi,
  });
  loader.loadAll({ register() {}, catalog: () => [] });
  return { dir: fs.realpathSync(dir), processApi, failures: () => state.plugins._failures || {} };
}

function errWithFrames(...files) {
  const e = new Error('boom');
  e.stack = `Error: boom\n${files.map((f) => `    at tick (${f}:3:9)`).join('\n')}\n    at listOnTimeout (node:internal/timers:569:17)`;
  return e;
}

test('an uncaught error whose frames are not under a loaded plugin takes no strike', () => {
  const { dir, processApi, failures } = mkInProcess();
  processApi.emit('uncaughtExceptionMonitor', errWithFrames(path.join(path.dirname(dir), 'alphabet', 'x.js'), '/somewhere/core.js'));
  processApi.emit('uncaughtExceptionMonitor', 'not an error object');
  assert.deepStrictEqual(failures(), {});
});

test('an uncaught error from under a loaded plugin folder is one strike, however many monitors see the same error', () => {
  const { dir, processApi, failures } = mkInProcess();
  const err = errWithFrames('/somewhere/core.js', path.join(dir, 'engine.js'));
  processApi.emit('uncaughtExceptionMonitor', err);
  processApi.emit('uncaughtExceptionMonitor', err);
  assert.strictEqual(failures().alpha.count, 1);
  assert.match(failures().alpha.error, /engine threw after load: boom/);
});

test('a late throw undoes the clear its own successful load just made: strike 1 then a late throw is count 2, not 1', () => {
  const { dir, processApi, failures } = mkInProcess({ alpha: { count: 1, engine: 1, renderer: 0, error: 'engine threw after load: boom', at: 0 } });
  assert.deepStrictEqual(failures(), {}, 'the load itself cleared the strike, as a clean launch does');
  processApi.emit('uncaughtExceptionMonitor', errWithFrames(path.join(dir, 'engine.js')));
  assert.strictEqual(failures().alpha.count, 2);
  assert.strictEqual(failures().alpha.engine, 2);
});
