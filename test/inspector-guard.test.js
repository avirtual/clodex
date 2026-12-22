'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { installInspectorGuard, relaunchOptions } = require('../inspector-guard');

const REPO = path.join(__dirname, '..');

function install({ env = {}, execArgv = [], argv = [], electron = true, url } = {}) {
  const out = { env, exits: [], stderr: '', opened: 0, handler: null };
  const proc = {
    env, execArgv, argv: ['/x/exe', ...argv], versions: electron ? { electron: '43.0.0' } : {},
    on: (sig, fn) => { assert.strictEqual(sig, 'SIGUSR1'); out.handler = fn; },
    exit: (code) => { out.exits.push(code); },
    stderr: { write: (s) => { out.stderr += s; } },
  };
  installInspectorGuard({ proc, inspector: { url: () => url, open: () => { out.opened++; } } });
  return out;
}

test('installInspectorGuard: each start is refused or let through', () => {
  const rows = [
    [{}, []],
    [{ argv: ['.', '--inspector-ish'] }, []],
    [{ env: { NODE_OPTIONS: '--max-old-space-size=4096 --require=/x/--inspect.js' } }, []],
    [{ argv: ['.', '--inspect'] }, [1]],
    [{ argv: ['.', '--inspect-brk=9230'] }, [1]],
    [{ argv: ['.', '--inspect_brk'] }, [1]],
    [{ argv: ['.', '--inspect-port=0'] }, [1]],
    [{ execArgv: ['--inspect-wait'], electron: false }, [1]],
    [{ argv: ['headless-main.js', '--inspect'], electron: false }, []],
    [{ url: 'ws://127.0.0.1:9229/x' }, [1]],
    [{ env: { NODE_OPTIONS: '--inspect' } }, [1]],
    [{ env: { NODE_OPTIONS: '--no-warnings "--inspect-brk=0"' } }, [1]],
    [{ env: { CLODEX_ALLOW_INSPECTOR: '1' }, argv: ['.', '--inspect'], url: 'ws://127.0.0.1:9229/x' }, []],
    [{ env: { CLODEX_ALLOW_INSPECTOR: '0' }, argv: ['.', '--inspect'] }, [1]],
    [{ env: { CLODEX_ALLOW_INSPECTOR: '1', NODE_OPTIONS: '--inspect' } }, [1]],
    [{ argv: ['.', '--remote-debugging-port'] }, [1]],
    [{ argv: ['.', '--remote-debugging-port=9222'] }, [1]],
    [{ argv: ['.', '-remote-debugging-port=0'] }, [1]],
    [{ argv: ['.', ' --remote-debugging-port=0'] }, [1]],
    [{ argv: ['.', '--remote-debugging-pipe'] }, [1]],
    [{ argv: ['.', '--remote-debugging-pipe=cbor'] }, [1]],
    [{ argv: ['--remote-debugging-port=9222'], electron: false }, [1]],
    [{ argv: ['.', '--remote-debugging-pipe'], electron: false }, [1]],
    [{ argv: ['.', '--inspect', '--remote-debugging-port=0'] }, [1]],
    [{ argv: ['.', '--remote-debugging-portal'] }, []],
    [{ argv: ['.', '--title=--remote-debugging-port=0'] }, []],
    [{ env: { CLODEX_ALLOW_INSPECTOR: '1' }, argv: ['.', '--remote-debugging-port=0', '--remote-debugging-pipe'] }, []],
    [{ env: { CLODEX_ALLOW_INSPECTOR: '0' }, argv: ['.', '--remote-debugging-port=0'] }, [1]],
  ];
  for (const [opts, exits] of rows) {
    const label = JSON.stringify(opts);
    const r = install(opts);
    assert.deepStrictEqual(r.exits, exits, label);
    assert.strictEqual(r.stderr.startsWith('clodex: refusing to start with '), exits.length === 1, label);
    assert.strictEqual('CLODEX_ALLOW_INSPECTOR' in r.env, false, label);
  }
});

test('installInspectorGuard: SIGUSR1 opens the inspector only under the allow variable, and once', () => {
  const plain = install();
  plain.handler();
  assert.strictEqual(plain.opened, 0);
  const allowed = install({ env: { CLODEX_ALLOW_INSPECTOR: '1' } });
  allowed.handler();
  assert.strictEqual(allowed.opened, 1);
  const already = install({ env: { CLODEX_ALLOW_INSPECTOR: '1' }, url: 'ws://127.0.0.1:9229/x' });
  already.handler();
  assert.strictEqual(already.opened, 0);
});

test('relaunchOptions: a relaunch drops debugger flags, whose allow variable is gone by then', () => {
  assert.deepStrictEqual(relaunchOptions(['/x/exe', '.', '--port', '9']), {});
  assert.deepStrictEqual(relaunchOptions(['/x/exe', '.', '--inspect=9230', '--port', '9']), { args: ['.', '--port', '9'] });
  assert.deepStrictEqual(relaunchOptions(['/x/exe', '.', '--remote-debugging-port=9222', '--port', '9']), { args: ['.', '--port', '9'] });
  assert.deepStrictEqual(relaunchOptions(['/x/exe', '.', '--remote-debugging-pipe', '--inspect', '--port', '9']), { args: ['.', '--port', '9'] });
  for (const file of ['main.js', 'dev-reload.js']) {
    const calls = fs.readFileSync(path.join(REPO, file), 'utf8').match(/app\.relaunch\(.*?\);/g);
    assert.deepStrictEqual(calls, ['app.relaunch(relaunchOptions());'], file);
  }
});

test('both hosts install the guard before any other module loads', () => {
  const line = "require('./inspector-guard').installInspectorGuard();\n";
  assert.ok(fs.readFileSync(path.join(REPO, 'main.js'), 'utf8').startsWith(line));
  assert.ok(fs.readFileSync(path.join(REPO, 'headless-main.js'), 'utf8').startsWith(`'use strict';\n${line}`));
});

function runNode(args, env, onLine = () => {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.CLODEX_ALLOW_INSPECTOR;
  if (!env.NODE_OPTIONS) delete childEnv.NODE_OPTIONS;
  if (env.CLODEX_ALLOW_INSPECTOR) childEnv.CLODEX_ALLOW_INSPECTOR = env.CLODEX_ALLOW_INSPECTOR;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; onLine(child, String(d)); });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

for (const [name, nodeArgs, hostArgs, env] of [
  ['--inspect', ['--inspect=0'], [], {}],
  ['NODE_OPTIONS', [], [], { NODE_OPTIONS: '--inspect=0' }],
  ['--remote-debugging-port', [], ['--remote-debugging-port=0'], {}],
]) {
  test(`headless-main.js refuses to start with ${name}`, async () => {
    const root = mkTmpRoot('clodex-inspector-headless-');
    const r = await runNode([...nodeArgs, path.join(REPO, 'headless-main.js'), ...hostArgs], {
      ...env, HOME: root, CLODEX_HOME: path.join(root, 'home'), CLODEX_DATA_DIR: path.join(root, 'data'),
    }, (child) => child.kill('SIGKILL'));
    assert.strictEqual(r.code, 1, r.stderr);
    assert.match(r.stderr, /clodex: refusing to start with /);
    assert.strictEqual(fs.existsSync(path.join(root, 'data')), false, 'refused before the host touched its data dir');
  });
}

for (const [allow, opens] of [[undefined, false], ['1', true]]) {
  test(`plain Node: SIGUSR1 ${opens ? 'opens the inspector under the allow variable' : 'opens nothing and the process survives'}`, async () => {
    const fixture = path.join(mkTmpRoot('clodex-inspector-node-'), 'host.js');
    fs.writeFileSync(fixture, `require(${JSON.stringify(path.join(REPO, 'inspector-guard.js'))}).installInspectorGuard();
process.debugPort = 0;
process.stdin.resume();
if (!process.listenerCount('SIGUSR1')) process.exit(9);
process.on('SIGUSR1', () => { console.log('URL ' + require('node:inspector').url()); process.exit(0); });
console.log('READY');
`);
    const r = await runNode([fixture], { CLODEX_ALLOW_INSPECTOR: allow }, (child, text) => {
      if (text.includes('READY')) child.kill('SIGUSR1');
    });
    assert.strictEqual(r.code, 0, `${r.signal} ${r.stderr}`);
    assert.match(r.stdout, opens ? /^URL ws:\/\/127\.0\.0\.1:\d+\//m : /^URL undefined$/m);
  });
}
