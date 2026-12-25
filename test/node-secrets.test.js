'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { NODE_SECRETS, GATE_SECRETS, LOGIN_SECRETS, readSecretFile, takeNodeSecrets, nodeSecret, withSeatLogin } = require('../node-secrets');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { scratchNodeEnv } = require('./lib/node-env');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const CHILD_LIMIT = { timeout: 15000, killSignal: 'SIGKILL' };
const NAMES = ['CLODEX_WEB_TOKEN', 'CLODEX_REMOTE_TOKEN', 'CLODEX_SUITE_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

function recorder() {
  const lines = [];
  const at = (level) => (tag, message) => lines.push(`${level} ${tag} ${message}`);
  return { lines, log: { info: at('info'), warn: at('warn'), error: at('error') } };
}

function secretFile(value, mode = 0o600) {
  const file = path.join(mkTmpRoot('clx-node-secret-'), 'token');
  fs.writeFileSync(file, value);
  fs.chmodSync(file, mode);
  return file;
}

function take(env) {
  const { lines, log } = recorder();
  const into = new Map();
  let error = null;
  try { takeNodeSecrets(env, { log, into }); } catch (e) { error = e.message; }
  return { env, lines, error, got: Object.fromEntries(into) };
}

test('t3044: the secrets a headless node or one of its launchers reads are exactly the known four', () => {
  assert.deepStrictEqual([...NODE_SECRETS], NAMES);
  assert.deepStrictEqual([...GATE_SECRETS, ...LOGIN_SECRETS], NAMES);
  const files = ['headless-main.js', 'cli/deploy/clodex-deploy.sh', 'cli/deploy/clodex-fargate.yaml',
    'cli/deploy/helm/clodex/templates/statefulset.yaml', 'docker/web/entrypoint.sh', 'docker/web/compose.yaml', 'peering/clodex.service',
    'remote-wiring.js', 'remote.js', 'web-host.js', 'wirescope-proxy.js', 'env-scopes.js'];
  const seen = new Set();
  for (const f of files) {
    for (const [name] of read(f).matchAll(/\b(?:CLODEX|CLAUDE|ANTHROPIC|OPENAI)_[A-Z_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIALS?)(?:_FILE)?\b/g)) seen.add(name.replace(/_FILE$/, ''));
  }
  assert.deepStrictEqual([...seen].sort(), [...NAMES, 'ANTHROPIC_API_KEY', 'CLODEX_CLAUDE_TOKEN'].sort(),
    'CLODEX_CLAUDE_TOKEN is the installer\'s own input, unset before the node starts, and ANTHROPIC_API_KEY is only named in its advice about clodent\'s settings file; any other new name belongs in NODE_SECRETS');
});

test('t3044: a plain variable still works, leaves the environment, and is named once in the log without its value', () => {
  const r = take({ CLODEX_WEB_TOKEN: 'fake-web', CLAUDE_CODE_OAUTH_TOKEN: 'fake-login', KEEP: 'y' });
  assert.deepStrictEqual(r.env, { KEEP: 'y' });
  assert.deepStrictEqual(r.got, { CLODEX_WEB_TOKEN: 'fake-web', CLAUDE_CODE_OAUTH_TOKEN: 'fake-login' });
  assert.strictEqual(r.error, null);
  assert.strictEqual(r.lines.length, 2);
  assert.match(r.lines[0], /^warn startup CLODEX_WEB_TOKEN is set in this node's environment.*mode 0600.*CLODEX_WEB_TOKEN_FILE/);
  assert.match(r.lines[1], /^warn startup CLAUDE_CODE_OAUTH_TOKEN is set .*CLAUDE_CODE_OAUTH_TOKEN_FILE/);
  assert.ok(!r.lines.join('\n').includes('fake-'), 'no value is logged');
  const { maskSecrets } = require('../log-mask');
  for (const l of r.lines) assert.strictEqual(maskSecrets(l), l, 'the log mask leaves the line readable');
});

for (const name of NAMES) {
  test(`t3044: ${name}_FILE supplies the value, trimmed, and wins over the plain variable`, () => {
    const file = secretFile('fake-from-file\n');
    const quiet = take({ [`${name}_FILE`]: file });
    assert.deepStrictEqual([quiet.env, quiet.got, quiet.lines, quiet.error], [{}, { [name]: 'fake-from-file' }, [], null]);
    const both = take({ [`${name}_FILE`]: file, [name]: 'fake-plain' });
    assert.deepStrictEqual([both.env, both.got, both.lines.length], [{}, { [name]: 'fake-from-file' }, 1]);
  });
}

test('t3044: a token file others can read, and a missing one, stop the node for a gate token', () => {
  for (const mode of [0o640, 0o604, 0o660, 0o644]) {
    const file = secretFile('fake-loose', mode);
    const r = take({ CLODEX_REMOTE_TOKEN_FILE: file, CLODEX_REMOTE_TOKEN: 'fake-plain' });
    assert.match(r.error || '', new RegExp(`^CLODEX_REMOTE_TOKEN_FILE \\(.*\\) not used, mode 0${mode.toString(8)} lets other users in, set it to 0600$`));
    assert.ok(!`${r.error}${r.lines}`.includes('fake-'), 'no value in the error or the log');
  }
  assert.match(take({ CLODEX_WEB_TOKEN_FILE: '/nonexistent/t3044' }).error, /CLODEX_WEB_TOKEN_FILE .*ENOENT/);
  assert.match(take({ CLODEX_WEB_TOKEN_FILE: secretFile(' \n') }).error, /empty/);
  assert.match(take({ CLODEX_WEB_TOKEN_FILE: secretFile('fake-a\nfake-b\n') }).error, /more than one line/);
  assert.match(take({ CLODEX_WEB_TOKEN_FILE: mkTmpRoot('clx-node-secret-dir-') }).error, /not a regular file/);
  assert.strictEqual(readSecretFile(secretFile('fake-win', 0o644), { platform: 'win32' }), 'fake-win');
});

test('t3044: a login file that is not there leaves the node running without one', () => {
  const r = take({ CLAUDE_CODE_OAUTH_TOKEN_FILE: '/nonexistent/t3044' });
  assert.deepStrictEqual([r.error, r.got], [null, {}]);
  assert.match(r.lines.join('\n'), /^info startup CLAUDE_CODE_OAUTH_TOKEN_FILE .*ENOENT$/);
  const loose = take({ CLAUDE_CODE_OAUTH_TOKEN_FILE: secretFile('fake-loose', 0o644) });
  assert.deepStrictEqual([loose.error, loose.got], [null, {}]);
  assert.match(loose.lines.join('\n'), /^error startup .*mode 0644/);
});

test('t3044: a child started with the node\'s own environment has none of the four; the seat login is added only where asked', () => {
  const script = `
    const s = require(${JSON.stringify(path.join(ROOT, 'node-secrets.js'))});
    s.takeNodeSecrets(process.env, { log: { info() {}, warn() {}, error() {} } });
    const names = ${JSON.stringify(NAMES)};
    const show = 'process.stdout.write(JSON.stringify(' + JSON.stringify(names) + '.filter((n) => n in process.env || n + "_FILE" in process.env)))';
    const run = (opts) => JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', show], { encoding: 'utf8', timeout: 4000, killSignal: 'SIGKILL', ...opts }));
    process.stdout.write(JSON.stringify({
      held: names.map((n) => s.nodeSecret(n)), inherited: run({}), copied: run({ env: { ...process.env } }), seat: run({ env: s.withSeatLogin(process.env) }),
    }));`;
  const env = scratchNodeEnv({ PATH: process.env.PATH, HOME: process.env.HOME });
  for (const n of NAMES.slice(0, 3)) env[n] = `fake-${n}`;
  env.CLAUDE_CODE_OAUTH_TOKEN_FILE = secretFile('fake-login');
  const r = spawnSync(process.execPath, ['-e', script], { ...CHILD_LIMIT, env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `${r.error || ''}${r.stderr}`);
  assert.deepStrictEqual(JSON.parse(r.stdout), {
    held: ['fake-CLODEX_WEB_TOKEN', 'fake-CLODEX_REMOTE_TOKEN', 'fake-CLODEX_SUITE_TOKEN', 'fake-login'],
    inherited: [], copied: [], seat: ['CLAUDE_CODE_OAUTH_TOKEN'],
  });
});

test('t3044: nodeSecret reads the held value only for this process, and withSeatLogin never adds a gate token', () => {
  assert.strictEqual(nodeSecret('CLODEX_REMOTE_TOKEN', { CLODEX_REMOTE_TOKEN: 'fake-x' }), 'fake-x');
  assert.strictEqual(nodeSecret('CLODEX_REMOTE_TOKEN', {}), null);
  const from = new Map(NAMES.map((n) => [n, `fake-${n}`]));
  assert.deepStrictEqual(withSeatLogin({ A: '1' }, from), { A: '1', CLAUDE_CODE_OAUTH_TOKEN: 'fake-CLAUDE_CODE_OAUTH_TOKEN' });
  assert.deepStrictEqual(withSeatLogin({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-own' }, from), { CLAUDE_CODE_OAUTH_TOKEN: 'fake-own' });
});

test('t3044: headless-main takes the secrets before it starts any child or builds the engine', () => {
  const src = read('headless-main.js');
  const taken = src.indexOf('try { takeNodeSecrets(process.env, { log }); } catch (e) {');
  assert.ok(taken > 0, 'ENTER: headless-main takes the secrets');
  assert.match(src.slice(taken, taken + 260), /process\.exit\(1\);\n}/);
  for (const later of ['const pathMergeFailed = fixPathFromLoginShell();', 'acquirePidLock();\n', 'const engine = ', 'createWebHost({\n']) {
    assert.ok(src.indexOf(later) > taken, `after the secrets: ${later}`);
  }
  assert.match(src, /token: nodeSecret\('CLODEX_WEB_TOKEN'\),/);
});

const SPAWNERS = [
  'bash-live.js',
  'clodent-tools.js',
  'engine.js',
  'git-safe.js',
  'git-worktree.js',
  'headless-background.js',
  'headless-lock.js',
  'headless-main.js',
  'host-folder-lock.js',
  'main.js',
  'operator-assistant-backend-plan.js',
  'operator-assistant-proc-claude.js',
  'operator-assistant-proc.js',
  'operator-assistant-supervisor.js',
  'proc-memory.js',
  'sandbox.js',
  'session-discovery.js',
  'session-meta.js',
  'speaker.js',
  'ssh-run.js',
  'stream-seat.js',
  'suite-box.js',
  'suite-runner.js',
  'suite-snapshot.js',
  'term-shim.js',
  'wirescope-supervisor.js',
];

test('t3044: no root module takes a node secret from process.env itself, and the login reaches only seats, terminals and the voice engine', () => {
  const files = fs.readdirSync(ROOT).filter((f) => f.endsWith('.js'));
  const direct = files.filter((f) => new RegExp(`process\\.env(?:\\.|\\[')(?:${NAMES.join('|')})\\b`).test(read(f).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')));
  assert.deepStrictEqual(direct, []);
  const login = files.flatMap((f) => read(f).split('\n').filter((l) => /withSeatLogin\(/.test(l) && !/^function /.test(l)).map((l) => `${f}: ${l.trim()}`));
  assert.deepStrictEqual(login, [
    'engine.js: env: withSeatLogin(withoutHostCredentials(process.env)),',
    'session-manager.js: const baseEnv = withSeatLogin(withoutHostCredentials(process.env));',
    "session-manager.js: const env = withUtf8Charset({ ...withSeatLogin(withoutHostCredentials(process.env)), TERM: 'xterm-256color' });",
  ]);
  const spawners = files.filter((f) => /require\('(?:node:)?child_process'\)|require\('node-pty'\)/.test(read(f)));
  assert.deepStrictEqual(spawners.sort(), SPAWNERS);
});

test('t3044: the image entrypoint moves the tokens into private files and starts again without them', () => {
  const dir = mkTmpRoot('clx-entrypoint-secrets-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  if (process.platform !== 'linux') {
    fs.writeFileSync(path.join(bin, 'install'), '#!/bin/sh\nif [ "$1" = -d ]; then mkdir -p "$4" && chmod "$3" "$4"; else cat > "$4" && chmod "$2" "$4"; fi\n', { mode: 0o755 });
  }
  const run = (extra) => JSON.parse(execFileSync('/bin/sh', [path.join(ROOT, 'docker', 'web', 'entrypoint.sh'), process.execPath, '-e',
    'process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => /TOKEN|^_ce/.test(k)))))'],
  { ...CHILD_LIMIT, encoding: 'utf8', env: scratchNodeEnv({ PATH: `${bin}:${process.env.PATH}`, ...extra }) }));
  const env = { CLODEX_WEB_TOKEN: 'fake web $x', CLODEX_REMOTE_TOKEN: 'fake-remote', CLAUDE_CODE_OAUTH_TOKEN: 'fake-login' };
  const out = run({ CLODEX_SECRETS_DIR: dir, ...env });
  assert.deepStrictEqual(Object.keys(out).sort(), Object.keys(env).map((n) => `${n}_FILE`).sort());
  for (const [n, v] of Object.entries(env)) assert.strictEqual(readSecretFile(out[`${n}_FILE`]), v);
  assert.strictEqual(fs.statSync(path.join(dir, 'clodex-secrets')).mode & 0o777, 0o700);
  const blocked = path.join(dir, 'a-file');
  fs.writeFileSync(blocked, '');
  assert.deepStrictEqual(run({ CLODEX_SECRETS_DIR: blocked, CLODEX_WEB_TOKEN: 'fake-kept' }), { CLODEX_WEB_TOKEN: 'fake-kept' }, 'nowhere to write: the plain variable stays');
  assert.deepStrictEqual(run({ CLODEX_SECRETS_DIR: dir, CLODEX_WEB_TOKEN_FILE: '/x' }), { CLODEX_WEB_TOKEN_FILE: '/x' });
});

test('t3044: the packaged launchers hand the node a token path, never a token', () => {
  const sts = read('cli/deploy/helm/clodex/templates/statefulset.yaml');
  assert.doesNotMatch(sts, /secretKeyRef/);
  assert.match(sts, /- name: CLODEX_REMOTE_TOKEN_FILE\n\s+value: \/run\/clodex-tokens\/wire-token\n/);
  assert.match(sts, /- name: CLAUDE_CODE_OAUTH_TOKEN_FILE\n\s+value: \/run\/clodex-tokens\/oauth-token\n/);
  assert.match(sts, /set -e; umask 077;/);
  assert.match(sts, /emptyDir: \{ medium: Memory \}/);
  const installer = read('cli/deploy/clodex-deploy.sh');
  const D = require('../cli/src/deploy');
  for (const [text, name] of [[installer, 'CLAUDE_CODE_OAUTH_TOKEN'], [D.buildTokenDropinScript('fake-tok'), 'CLAUDE_CODE_OAUTH_TOKEN']]) {
    const guard = text.indexOf('if [ -f "$SRC_DIR/node-secrets.js" ]; then');
    const byFile = text.indexOf(`Environment=${name}_FILE=%%h/.config/clodex/tokens/`);
    const plain = text.indexOf(`Environment=${name}=`);
    assert.ok(guard > 0 && guard < byFile && byFile < plain, 'the plain form is only the fallback for a checkout that cannot read the file');
  }
  assert.match(D.buildSsmScript({ token: 'fa0e' }), /\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=%h\/\.config\/clodex\/tokens\/remote-token\nCONF\n/);
  assert.match(installer, /TOKEN_DIR="\$HOME\/\.config\/clodex\/tokens"\n\s+\( umask 077; mkdir -p/);
});

for (const able of [true, false]) {
  test(`t3044: the token steps clodexctl sends write ${able ? 'a 0600 file and name it in the drop-in' : 'the plain drop-in on a checkout that cannot read the file'}`, () => {
    const D = require('../cli/src/deploy');
    const ssm = D.buildSsmScript({ token: 'fa0e' });
    const [, , body] = /<<'(CLODEX_TOKEN_EOF_[0-9a-f]+)'\n([\s\S]*?)\n\1\n/.exec(ssm);
    for (const [script, name, value, conf, file] of [
      [D.buildTokenDropinScript("fa'ke"), 'CLAUDE_CODE_OAUTH_TOKEN', "fa'ke", 'claude-token.conf', 'claude-token'],
      [body, 'CLODEX_REMOTE_TOKEN', 'fa0e', 'remote-token.conf', 'remote-token'],
    ]) {
      const home = mkTmpRoot('clx-token-step-');
      const src = path.join(home, 'src');
      const bin = path.join(home, 'bin');
      fs.mkdirSync(src);
      fs.mkdirSync(bin);
      if (able) fs.writeFileSync(path.join(src, 'node-secrets.js'), '');
      fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\ncase "$*" in *WorkingDirectory*) echo '${src}';; *) echo "$*" >> '${home}/calls';; esac\n`, { mode: 0o755 });
      execFileSync('bash', ['-s'], { ...CHILD_LIMIT, input: script, env: { PATH: `${bin}:${process.env.PATH}`, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
      const dropin = path.join(home, '.config/systemd/user/clodex.service.d', conf);
      const stored = path.join(home, '.config/clodex/tokens', file);
      assert.strictEqual(fs.readFileSync(dropin, 'utf8'), able
        ? `[Service]\nEnvironment=${name}_FILE=%h/.config/clodex/tokens/${file}\n` : `[Service]\nEnvironment=${name}=${value}\n`);
      assert.strictEqual(fs.statSync(dropin).mode & 0o777, 0o600);
      assert.strictEqual(fs.existsSync(stored), able);
      if (able) assert.strictEqual(readSecretFile(stored), value);
      assert.strictEqual(fs.readFileSync(path.join(home, 'calls'), 'utf8'), '--user daemon-reload\n--user restart clodex.service\n');
    }
  });
}
