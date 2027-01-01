'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { scratchNodeEnv } = require('./lib/node-env');
const { NODE_SECRETS, SECRET_FILE_NAMES, takeNodeSecrets } = require('../node-secrets');
const { createSandbox } = require('../sandbox');
const D = require('../cli/src/deploy');

const ROOT = path.join(__dirname, '..');
const quiet = { info() {}, warn() {}, error() {} };

function box(extra = {}, config = {}) {
  const userData = mkTmpRoot('clx-token-box-');
  const sb = createSandbox({
    registryDir: mkTmpRoot('clx-token-registry-'),
    getUiSettings: () => ({ get: () => ({ sandbox: config }), set: () => {} }),
    getUserDataPath: () => userData,
    isPortInUse: () => Promise.resolve(false),
    platform: 'darwin',
    ...extra,
  });
  const dir = path.join(userData, 'sandbox');
  fs.mkdirSync(dir, { recursive: true });
  const write = async (auth) => {
    fs.writeFileSync(path.join(dir, 'auth.env'), auth, { mode: 0o600 });
    await sb.writeComposeFile();
    return fs.readFileSync(sb.composePath(), 'utf8');
  };
  return { dir, write, sb };
}

test('t3055: the sandbox compose names token files and carries no token value or plain token variable', async () => {
  const { dir, write } = box();
  const auth = 'CLAUDE_CODE_OAUTH_TOKEN=fake-login\nCLODEX_REMOTE_TOKEN=fake-remote\nCLODEX_WEB_TOKEN=fake-web\nMY_EXTRA=kept\n';
  const yaml = await write(auth);
  assert.doesNotMatch(yaml, /fake-/);
  assert.doesNotMatch(yaml, /(?:CLODEX_[A-Z]+_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)(?!_FILE)\b/);
  assert.ok(yaml.includes('      CLODEX_WEB_TOKEN_FILE: /run/clodex-tokens/web-token\n'));
  assert.ok(yaml.includes('      CLODEX_REMOTE_TOKEN_FILE: /run/clodex-tokens/remote-token\n'));
  assert.ok(yaml.includes('      CLAUDE_CODE_OAUTH_TOKEN_FILE: /run/clodex-tokens/claude-token\n'));
  assert.ok(yaml.includes(`      - "${path.join(dir, 'tokens')}:/run/clodex-tokens:ro"\n`));
  assert.ok(yaml.includes(`    env_file:\n      - "${path.join(dir, 'box.env')}"\n`));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'box.env'), 'utf8'), 'MY_EXTRA=kept\n');
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'tokens')).sort(), ['claude-token', 'remote-token', 'web-token']);
  const web = path.join(dir, 'tokens', 'web-token');
  assert.strictEqual(fs.readFileSync(web, 'utf8'), 'fake-web\n');
  assert.strictEqual(fs.statSync(web).mode & 0o777, 0o600);
  const rev = (y) => /CLODEX_TOKENS_REV: "([^"]+)"/.exec(y)[1];
  fs.utimesSync(web, new Date(1000), new Date(1000));
  const same = await write(auth);
  assert.match(rev(same), /web-token:1000\b/, 'an unchanged token is not rewritten');
  const changed = await write('CLODEX_WEB_TOKEN=fake-web-2\n');
  assert.notStrictEqual(rev(changed), rev(same));
  assert.doesNotMatch(changed, /env_file|REMOTE_TOKEN/);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'tokens')).sort(), ['claude-token', 'remote-token', 'web-token'], 'writing the compose file removes nothing');
});

function okSpawn(failing) {
  return (cmd, argv) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => child.emit('exit', argv.includes(failing.verb) ? 1 : 0));
    return child;
  };
}

test('t3055: token files outlive a failed rebuild and a port change, and are pruned after a successful up', async () => {
  const failing = { verb: null };
  const config = {};
  const { dir, sb } = box({ spawn: okSpawn(failing) }, config);
  const files = () => fs.readdirSync(path.join(dir, 'tokens')).sort();
  assert.strictEqual((await sb.up()).ok, true);
  assert.deepStrictEqual(files(), ['remote-token', 'web-token'], 'ENTER: a box with token files');
  config.image = 'example/typo:1';
  failing.verb = 'pull';
  assert.strictEqual((await sb.rebuild()).ok, false);
  assert.deepStrictEqual(files(), ['remote-token', 'web-token'], 'after a failed rebuild');
  await sb.applyPorts();
  assert.deepStrictEqual(files(), ['remote-token', 'web-token'], 'after a port change');
  failing.verb = null;
  assert.strictEqual((await sb.up()).ok, true);
  assert.deepStrictEqual(files(), []);
});

test('t3055: an image override, or a Linux box with no uid remap, still gets the tokens the old way', async () => {
  for (const [deps, config] of [
    [{}, { image: 'example/old:1' }],
    [{ platform: 'linux', userInfo: () => { throw new Error('none'); } }, {}],
  ]) {
    const { dir, write } = box(deps, config);
    const yaml = await write('CLODEX_WEB_TOKEN=fake-web\n');
    assert.ok(yaml.includes(`    env_file:\n      - "${path.join(dir, 'auth.env')}"\n`));
    assert.doesNotMatch(yaml, /_FILE|clodex-tokens/);
    assert.ok(!fs.existsSync(path.join(dir, 'tokens')));
  }
});

test('t3055: the node deletes the entrypoint\'s memory copy, keeps the value, leaves a mounted file, and a restart works', () => {
  const dir = mkTmpRoot('clx-token-restart-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  if (process.platform !== 'linux') {
    fs.writeFileSync(path.join(bin, 'install'), '#!/bin/sh\nif [ "$1" = -d ]; then mkdir -p "$4" && chmod "$3" "$4"; else cat > "$4" && chmod "$2" "$4"; fi\n', { mode: 0o755 });
  }
  const mounted = path.join(dir, 'mounted');
  fs.writeFileSync(mounted, 'fake-remote\n', { mode: 0o600 });
  const script = `const s = require(${JSON.stringify(path.join(ROOT, 'node-secrets.js'))});
    const file = process.env.CLODEX_WEB_TOKEN_FILE;
    const lines = [];
    const at = (level) => (tag, message) => lines.push(level + ' ' + message);
    s.takeNodeSecrets(process.env, { log: { info: at('info'), warn: at('warn'), error: at('error') } });
    process.stdout.write(JSON.stringify({ lines, file, left: require('fs').existsSync(file), web: s.nodeSecret('CLODEX_WEB_TOKEN'), remote: s.nodeSecret('CLODEX_REMOTE_TOKEN') }));`;
  const start = () => JSON.parse(execFileSync('/bin/sh', [path.join(ROOT, 'docker', 'web', 'entrypoint.sh'), process.execPath, '-e', script], {
    encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
    env: scratchNodeEnv({ PATH: `${bin}:${process.env.PATH}`, CLODEX_SECRETS_DIR: dir, CLODEX_WEB_TOKEN: 'fake-web', CLODEX_REMOTE_TOKEN_FILE: mounted }),
  }));
  const want = { file: path.join(dir, 'clodex-secrets', 'CLODEX_WEB_TOKEN'), left: false, web: 'fake-web', remote: 'fake-remote' };
  for (const which of ['first', 'second']) {
    const { lines, ...got } = start();
    assert.deepStrictEqual(got, want, `the ${which} start`);
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /^warn CLODEX_WEB_TOKEN: given to this container as plain variables.*process 1's environment.*recreate/);
    assert.ok(!lines[0].includes('fake-'), 'no value is logged');
  }
  assert.strictEqual(fs.readFileSync(mounted, 'utf8'), 'fake-remote\n');
  takeNodeSecrets({ CLODEX_REMOTE_TOKEN_FILE: mounted }, { log: quiet, into: new Map() });
  assert.ok(fs.existsSync(mounted));
});

function fakeDocker(codes) {
  const calls = [];
  const spawnFn = (cmd, argv) => {
    const call = { argv, input: null, envFileText: null };
    const at = argv.indexOf('--env-file');
    if (at >= 0) { call.envFile = argv[at + 1]; call.envFileText = fs.readFileSync(argv[at + 1], 'utf8'); }
    calls.push(call);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { on() {}, end(text) { call.input = text; } };
    const code = codes[argv.includes('--rm') ? 'seed' : argv[0]];
    queueMicrotask(() => { child.emit('exit', code); child.emit('close', code); });
    return child;
  };
  return { calls, spawnFn };
}

async function deploy(envText, codes, flags = {}) {
  const envFile = path.join(mkTmpRoot('clx-token-env-'), 'auth.env');
  fs.writeFileSync(envFile, envText, { mode: 0o600 });
  const { calls, spawnFn } = fakeDocker({ inspect: 1, seed: 0, run: 0, volume: 0, ...codes });
  const out = [];
  const printer = { line: (s) => out.push(s), json: (o) => out.push(JSON.stringify(o)) };
  const io = { env: { CLAUDE_CODE_OAUTH_TOKEN: 'fake-inherited' }, spawnFn, stderr: (s) => out.push(s), pollHello: async () => ({ tokenGated: true }) };
  let error = null;
  try {
    await D.deployDockerVerb({ printer, args: ['edge'], flags: { 'env-file': envFile, 'no-ctx': true, ...flags }, io });
  } catch (e) { error = e.message; }
  return { calls, out: out.join('\n'), error, envFile };
}

const ENV = 'CLODEX_REMOTE_TOKEN=fake-remote\nCLAUDE_CODE_OAUTH_TOKEN\nMY_EXTRA=kept\n';

test('t3055: deploy node --docker writes the tokens into a volume over stdin and runs with _FILE names only', async () => {
  const { calls, out, error } = await deploy(ENV, {});
  assert.strictEqual(error, null);
  assert.deepStrictEqual(calls.map((c) => c.argv[0]), ['inspect', 'run', 'run']);
  const [, seed, run] = calls;
  assert.deepStrictEqual(seed.argv.slice(0, 10), ['run', '--rm', '-i', '--user', '0', '--entrypoint', '/bin/sh', '-v', 'clodexctl-edge-tokens:/run/clodex-tokens', `${D.DOCKER_IMAGE_REPO}:${D.DOCKER_DEFAULT_TAG}`]);
  assert.strictEqual(seed.input, 'remote-token fake-remote\nclaude-token fake-inherited\n');
  assert.ok(!calls.some((c) => c.argv.join(' ').includes('fake-')), 'no value in any argv');
  assert.doesNotMatch(run.argv.join(' '), /(?:CLODEX_[A-Z]+_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)(?!_FILE)\b/);
  assert.ok(run.argv.includes('clodexctl-edge-tokens:/run/clodex-tokens:ro'));
  assert.ok(run.argv.includes('CLODEX_REMOTE_TOKEN_FILE=/run/clodex-tokens/remote-token'));
  assert.ok(run.argv.includes('CLAUDE_CODE_OAUTH_TOKEN_FILE=/run/clodex-tokens/claude-token'));
  assert.strictEqual(run.envFileText, 'MY_EXTRA=kept\n');
  assert.ok(!fs.existsSync(run.envFile), 'the filtered env-file is removed');
  assert.ok(!out.includes('fake-'));
});

test('t3055: an image that cannot read token files gets the env-file as before, and an existing node is left alone', async () => {
  const old = await deploy(ENV, { seed: 3 });
  assert.strictEqual(old.error, null);
  assert.deepStrictEqual(old.calls[2].argv, ['volume', 'rm', 'clodexctl-edge-tokens']);
  const run = old.calls[3];
  assert.strictEqual(run.envFile, old.envFile);
  assert.doesNotMatch(run.argv.join(' '), /_FILE|clodex-tokens/);
  assert.match(old.out, /cannot read token files/);
  const there = await deploy(ENV, { inspect: 0 });
  assert.match(there.error, /already exists/);
  assert.strictEqual(there.calls.length, 1);
  const failed = await deploy(ENV, { seed: 1 });
  assert.match(failed.error, /could not write the token files/);
  assert.deepStrictEqual(failed.calls.slice(2).map((c) => c.argv.join(' ')), ['volume rm clodexctl-edge-tokens']);
  const unrun = await deploy(ENV, { run: 1 });
  assert.match(unrun.error, /docker run failed/);
  assert.deepStrictEqual(unrun.calls.at(-1).argv, ['volume', 'rm', 'clodexctl-edge-tokens']);
});

test('t3055: the seed script writes one private file per token', () => {
  const dir = mkTmpRoot('clx-token-seed-');
  const bin = path.join(dir, 'bin');
  const out = path.join(dir, 'out');
  fs.mkdirSync(bin);
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(bin, 'chown'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const script = D.dockerTokenSeedArgs({ name: 'edge', image: 'x' }).at(-1)
    .replace('/app/node-secrets.js', path.join(ROOT, 'node-secrets.js')).replaceAll('/run/clodex-tokens', out);
  execFileSync('/bin/sh', ['-c', script], { input: 'web-token fake a $b\\n\n', env: { PATH: `${bin}:${process.env.PATH}` }, timeout: 15000, killSignal: 'SIGKILL' });
  assert.strictEqual(fs.readFileSync(path.join(out, 'web-token'), 'utf8'), 'fake a $b\\n\n');
  assert.strictEqual(fs.statSync(path.join(out, 'web-token')).mode & 0o777, 0o600);
});

test('t3055: clodexctl and the node agree on the token file names', () => {
  assert.deepStrictEqual({ ...D.DOCKER_TOKEN_FILES }, { ...SECRET_FILE_NAMES });
  assert.deepStrictEqual(Object.keys(SECRET_FILE_NAMES), [...NODE_SECRETS]);
});

test('t3055: undeploy node deletes the token volume even when the data volume is kept', async () => {
  const { undeployVerb } = require('../cli/src/undeploy');
  const mounts = [
    { Type: 'volume', Name: 'clodexctl-edge-data', Destination: '/data' },
    { Type: 'volume', Name: 'clodexctl-edge-tokens', Destination: '/run/clodex-tokens' },
    { Type: 'bind', Source: '/srv/edge-home', Destination: '/home/clodex' },
  ];
  const calls = [];
  const runDocker = async ({ args }) => {
    calls.push(args.join(' '));
    return { code: 0, stdout: args[0] === 'inspect' ? JSON.stringify([{ Mounts: mounts }]) : '' };
  };
  await undeployVerb({ printer: { line() {}, json() {} }, args: ['edge'], flags: { docker: true, force: true, 'keep-data': true, 'keep-ctx': true }, io: { runDocker, contextsFile: path.join(mkTmpRoot('clx-token-ctx-'), 'contexts.json') } });
  assert.deepStrictEqual(calls, ['inspect clodexctl-edge', 'rm -f clodexctl-edge', 'volume rm clodexctl-edge-tokens']);
  const events = [];
  await undeployVerb({ printer: { line() {}, json: (o) => events.push(o) }, args: ['edge'], flags: { docker: true, force: true, 'keep-ctx': true, json: true }, io: { runDocker, contextsFile: path.join(mkTmpRoot('clx-token-ctx-'), 'contexts.json') } });
  assert.deepStrictEqual(events[0].tokenVolumes, ['clodexctl-edge-tokens']);
  assert.deepStrictEqual(events.filter((e) => e.type === 'data').map((e) => `${e.action} ${e.volume}`), ['deleted clodexctl-edge-tokens', 'deleted clodexctl-edge-data']);
});
