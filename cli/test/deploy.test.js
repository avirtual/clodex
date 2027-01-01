'use strict';
// deploy.test.js — the `deploy` verb: pure helpers (marker parse, preamble,
// ctx-name derivation), the byte-equality drift pin between cli/deploy/ and
// peering/, and the full deploy flow through main.run against a FAKE ssh child
// (the transport.js spawnFn seam) that reads the script off stdin, emits a
// marker transcript, and exits 0/1/42.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const D = require('../src/deploy');
const { startsWithPin } = require('../src/ssh-pin');
const { CliError, EXIT } = require('../src/errors');
const { run, PARSE_OPTS } = require('../src/main');
const { parse } = require('../src/args');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');
const { captureFakes, CAPTURE_CALLS, FIRST_LINE, FIRST_EVENT, NO_WORDS_LINE } = require('./fixtures/ssh-capture');

// ── pure helpers ─────────────────────────────────────────────────────────────

test('parseMarker: the documented ::grammar, garbage → log', () => {
  assert.deepStrictEqual(D.parseMarker('::step clone'), { type: 'step', name: 'clone' });
  assert.deepStrictEqual(D.parseMarker('::ok clone'), { type: 'ok', name: 'clone' });
  assert.deepStrictEqual(D.parseMarker('::fail build npm ci exploded'), { type: 'fail', name: 'build', reason: 'npm ci exploded' });
  assert.deepStrictEqual(D.parseMarker('::need-sudo apt packages'), { type: 'need-sudo', what: 'apt packages' });
  assert.deepStrictEqual(D.parseMarker('::sudo-cmd sudo apt-get install -y nodejs'), { type: 'sudo-cmd', command: 'sudo apt-get install -y nodejs' });
  assert.deepStrictEqual(D.parseMarker('::done'), { type: 'done' });
  assert.deepStrictEqual(D.parseMarker('random detail line'), { type: 'log', text: 'random detail line' });
  assert.deepStrictEqual(D.parseMarker('::unknown thing'), { type: 'log', text: '::unknown thing' });
});

test('buildPreamble: single-quote-escaped exports; CLODEX_SRC only when set', () => {
  const p = D.buildPreamble({ port: 7900, repo: 'https://h/r', branch: 'master' });
  assert.strictEqual(p, "export PORT='7900' REPO_URL='https://h/r' BRANCH='master'\n");
  const withSrc = D.buildPreamble({ port: 8000, repo: "r'x", branch: 'b', src: '~/dir' });
  assert.match(withSrc, /CLODEX_SRC='~\/dir'\n$/);
  assert.match(withSrc, /REPO_URL='r'\\''x'/);   // embedded quote escaped
});

test('buildPreamble: claudeToken (ssh flavor) adds a single-quote-escaped CLODEX_CLAUDE_TOKEN assignment', () => {
  const p = D.buildPreamble({ port: 7900, repo: 'https://h/r', branch: 'master', claudeToken: "tok'v" });
  assert.match(p, /CLODEX_CLAUDE_TOKEN='tok'\\''v'/);   // embedded quote escaped
  // no claudeToken → the assignment is absent (unchanged behavior).
  assert.doesNotMatch(D.buildPreamble({ port: 7900, repo: 'r', branch: 'm' }), /CLODEX_CLAUDE_TOKEN/);
});

test('buildPreamble: noWirescope (T49) adds CLODEX_NO_WIRESCOPE=1 — only with the flag', () => {
  const p = D.buildPreamble({ port: 7900, repo: 'r', branch: 'm', noWirescope: true });
  assert.match(p, /CLODEX_NO_WIRESCOPE='1'\n$/);
  assert.doesNotMatch(D.buildPreamble({ port: 7900, repo: 'r', branch: 'm' }), /CLODEX_NO_WIRESCOPE/);
});

test('installer: wirescope opt-out — CLODEX_NO_WIRESCOPE gates the drop-in + trims python deps', () => {
  const s = D.readScript();
  // The env param the preamble sets, read into a normalized flag.
  assert.match(s, /case "\$\{CLODEX_NO_WIRESCOPE:-\}" in 1\|true\|yes\|on\) WIRESCOPE_OFF=1;; esac/);
  // Drop-in write is gated on the flag, and the flagless path REMOVES it
  // (redeploy converges the node to the flag's state).
  assert.match(s, /if \[ "\$WIRESCOPE_OFF" = "1" \]; then\n  printf '\[Service\]\\nEnvironment=CLODEX_WIRESCOPE=off\\n' > "\$WEB_DROPIN_DIR\/wirescope\.conf"/);
  assert.match(s, /rm -f "\$WEB_DROPIN_DIR\/wirescope\.conf"/);
  // Sys-deps trim: the wirescope-only python venv/pip packages drop off both
  // families when the flag is set; python3 itself stays (node-gyp needs it).
  assert.match(s, /\[ "\$WIRESCOPE_OFF" = "1" \] && APT_PKGS="build-essential python3"/);
  assert.match(s, /\[ "\$WIRESCOPE_OFF" = "1" \] && RPM_PKGS="gcc-c\+\+ make python3"/);
});

test('readClaudeToken: raw token, env-file line, and rejections', () => {
  const dir = mkTmpRoot('clodexctl-tok-');
  const raw = path.join(dir, 'raw'); fs.writeFileSync(raw, '  sk-abc123\n');
  assert.strictEqual(D.readClaudeToken(raw), 'sk-abc123');
  const env = path.join(dir, 'env'); fs.writeFileSync(env, '# comment\nCLAUDE_CODE_OAUTH_TOKEN="sk-env-9"\nOTHER=1\n');
  assert.strictEqual(D.readClaudeToken(env), 'sk-env-9');
  const exp = path.join(dir, 'exp'); fs.writeFileSync(exp, 'export CLAUDE_CODE_OAUTH_TOKEN=sk-exp-7\n');
  assert.strictEqual(D.readClaudeToken(exp), 'sk-exp-7');
  const empty = path.join(dir, 'empty'); fs.writeFileSync(empty, '  \n');
  assert.throws(() => D.readClaudeToken(empty), /no token/);
  const spacey = path.join(dir, 'spacey'); fs.writeFileSync(spacey, 'sk abc');
  assert.throws(() => D.readClaudeToken(spacey), /whitespace\/control/);
  assert.throws(() => D.readClaudeToken(path.join(dir, 'nope')), /unreadable/);
});

test('buildTokenDropinScript: shell-var assignment (not argv), 0600 drop-in, reload+restart', () => {
  const s = D.buildTokenDropinScript("sk-x'y");
  assert.match(s, /CLODEX_CLAUDE_TOKEN='sk-x'\\''y'/);          // single-quote escaped assignment
  assert.match(s, /Environment=CLAUDE_CODE_OAUTH_TOKEN=%s/);    // printf builtin, token via "$VAR"
  assert.match(s, /printf .* "\$CLODEX_CLAUDE_TOKEN" > "\$DROPIN"/);
  assert.match(s, /chmod 600 "\$DROPIN"/);
  assert.match(s, /systemctl --user daemon-reload/);
  assert.match(s, /systemctl --user restart clodex\.service/);
  // The literal token never sits on a command line (only inside the var assign).
  assert.doesNotMatch(s, /Environment=CLAUDE_CODE_OAUTH_TOKEN=sk-x/);
});

test('sshDeployArgs: posture options, extra ssh-opts, then host + bash -s', () => {
  const a = D.sshDeployArgs('user@box', ['-p', '2222']);
  assert.ok(a.includes('BatchMode=yes'));
  assert.ok(a.includes('-p') && a.includes('2222'));
  assert.strictEqual(a[a.length - 2], 'user@box');
  assert.strictEqual(a[a.length - 1], 'bash -s');
});

test('DRIFT PIN: cli/deploy/clodex-deploy.sh is byte-equal to peering/clodex-deploy.sh', () => {
  const copy = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'clodex-deploy.sh'));
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'peering', 'clodex-deploy.sh'));
  assert.ok(copy.equals(source), 'deploy script copy has drifted — edit peering/clodex-deploy.sh and re-copy to cli/deploy/clodex-deploy.sh');
});

test('deploy script settings step: ui-settings.json is written 0600 under a 0700 dir', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', '..', 'peering', 'clodex-deploy.sh'), 'utf8');
  const step = s.slice(s.indexOf('step settings\n'), s.indexOf('ok settings\n'));
  assert.match(step, /^\( umask 077; mkdir -p "\$CONFIG_DIR" \)\nchmod 700 "\$CONFIG_DIR"$/m);
  assert.doesNotMatch(step, /^mkdir -p "\$CONFIG_DIR"$/m);
  assert.match(step, /fs\.writeFileSync\(tmp, JSON\.stringify\(s, null, 2\), \{ mode: 0o600 \}\);\nfs\.chmodSync\(tmp, 0o600\);\nfs\.renameSync\(tmp, p\);/);
});

test('readScript: resolves off __dirname and returns the real installer bytes', () => {
  const s = D.readScript();
  assert.match(s, /Clodex headless peer-node deploy/);
  assert.match(s, /echo "::done"/);
});

test('installer: agent-clis step installs claude+codex the native way, best-effort', () => {
  const s = D.readScript();
  assert.match(s, /step agent-clis/);
  // The SETTLED native install lines (tool-doctor.js) — curl|sh into ~/.local/bin.
  assert.match(s, /curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash/);
  assert.match(s, /curl -fsSL https:\/\/chatgpt\.com\/codex\/install\.sh \| sh/);
  // Idempotent: a present CLI is skipped.
  assert.match(s, /command -v claude >\/dev\/null 2>&1/);
  assert.match(s, /command -v codex >\/dev\/null 2>&1/);
  // Best-effort: NEVER fails the deploy, NEVER needs sudo — no `fail`/`need_sudo`
  // between the step marker and its ok.
  // Both ENTERs, and they are complementary — the downstream here is TWO
  // ABSENCE assertions, which pass over an empty string. A missing START gives
  // `slice(-1, M)` = empty and the ordered-anchor form cannot see it (`M > -1`
  // is true), so the length check is the one that catches that mode — which is
  // unreachable today, since the `assert.match(s, /step agent-clis/)` above
  // fails loud first. Defence-in-depth against that line being removed; the
  // mode the ordered-anchor guard actually catches here is a missing END, which
  // runs the slice into the tail and picks up an unrelated `need_sudo` — a loud
  // failure on prose that is not the property under test, not a silent green.
  assert.ok(s.indexOf('ok agent-clis') > s.indexOf('step agent-clis'),
    'ENTER: both anchors, in order');
  const seg = s.slice(s.indexOf('step agent-clis'), s.indexOf('ok agent-clis'));
  assert.ok(seg.length > 0, 'ENTER: the agent-clis step body was found — absences must not pass over nothing');
  assert.doesNotMatch(seg, /\bfail agent-clis\b/);
  assert.doesNotMatch(seg, /need_sudo/);
});

test('installer: source step ::logs the deployed ref@sha (a log marker, not a new kind)', () => {
  const s = D.readScript();
  // A ::log line (parses grammar-generically → {type:'log'} in BOTH parsers) —
  // NOT an ::ok overload (the GUI keys the ✓ on the exact step name). Rides the
  // already-provided BRANCH + git's own short sha, no caller data beyond BRANCH.
  assert.match(s, /DEPLOYED_SHA="\$\(git -C "\$SRC_DIR" rev-parse --short HEAD/);
  assert.match(s, /echo "::log deployed \$BRANCH@\$DEPLOYED_SHA"/);
  // It sits in the source step, before its ok, so the trail shows what landed.
  // A missing END anchor gives the whole tail of the installer, and the match
  // below would then pass even if the ::log line moved out of the source step —
  // the location claim this test exists to make.
  assert.ok(s.indexOf('ok source') > s.indexOf('step source'),
    'ENTER: both anchors, in order');
  const seg = s.slice(s.indexOf('step source'), s.indexOf('ok source'));
  assert.match(seg, /::log deployed \$BRANCH@\$DEPLOYED_SHA/);
  // parseMarker treats it as a log line (no orphan step in the GUI checklist).
  assert.deepStrictEqual(D.parseMarker('::log deployed master@abc1234'),
    { type: 'log', text: '::log deployed master@abc1234' });
});

test('service unit: PATH carries ~/.local/bin (native CLIs) ahead of ~/.npm-global/bin', () => {
  const unit = fs.readFileSync(path.join(__dirname, '..', '..', 'peering', 'clodex.service'), 'utf8');
  const m = unit.match(/^Environment=PATH=(.+)$/m);
  assert.ok(m, 'clodex.service must set Environment=PATH');
  const entries = m[1].split(':');
  assert.ok(entries.includes('%h/.local/bin'), 'PATH must include %h/.local/bin (native claude/codex)');
  assert.ok(entries.includes('%h/.npm-global/bin'), 'PATH must keep %h/.npm-global/bin');
  assert.ok(entries.indexOf('%h/.local/bin') < entries.indexOf('%h/.npm-global/bin'),
    '~/.local/bin should precede ~/.npm-global/bin (native install is the deploy default)');
});

// ── flow: fake ssh ───────────────────────────────────────────────────────────

// A fake ssh child (transport.js spawnFn shape): records argv, captures the
// script fed to stdin, and plays a caller-supplied marker script on stdout
// before exiting with `exitCode`. Never opens a socket.
function fakeSsh(rec, { lines = [], exitCode = 0, stderr = '' } = {}) {
  return (cmd, args) => {
    rec.cmd = cmd; rec.args = args; rec.stdin = '';
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { on: () => {}, write: (s) => { rec.stdin += s; }, end: () => {
      // Once the script is delivered, play the transcript then exit — async so
      // the caller's data/exit listeners are attached first.
      setImmediate(() => {
        if (stderr) child.stderr.emit('data', Buffer.from(stderr));
        for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
        child.emit('exit', exitCode, null);
        child.emit('close', exitCode, null);
      });
    } };
    child.kill = () => { rec.killed = true; };
    return child;
  };
}

const HAPPY = ['::step clone', '::ok clone', '::step build', '::ok build', '::step service', '::ok service', '::done'];

const noSsh = async () => { throw new Error('no ssh in this test'); };

async function cli(argv, { spawnFn, probeHello, contextsFile, capture = {} } = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s),
    stderr: (s) => (stderr += s),
    env: {},
    spawnFn,
    probeHello,
    sshRunFn: capture.sshRunFn || noSsh, sshReadFile: capture.sshReadFile || noSsh, sshBytesFn: capture.sshBytesFn || noSsh,
    contextsFile: contextsFile || path.join(os.tmpdir(), 'nonexistent-clodexctl', 'contexts.json'),
  });
  return { code, stdout, stderr };
}

function tmpCtxFile() {
  const dir = mkTmpRoot('clodexctl-deploy-');
  return path.join(dir, 'contexts.json');
}

function ctxFileWith(contexts) {
  const file = tmpCtxFile();
  fs.writeFileSync(file, JSON.stringify({ current: null, contexts }));
  return file;
}

test('deploy ssh saves into the contexts file as it is at save time, not the copy read before the deploy', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'x', contexts: { x: { url: 'http://x' }, box: { ssh: 'user@box' } } }));
  const { code, stderr } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box'], {
    spawnFn: fakeSsh({}, { lines: HAPPY }),
    probeHello: async () => {
      fs.writeFileSync(contextsFile, JSON.stringify({ current: 'b', contexts: { x: { url: 'http://x' }, b: { url: 'http://b', token: 'tb' } } }));
      return { app: 'clodex' };
    },
    contextsFile,
  });
  assert.strictEqual(code, 0, stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.contexts).sort(), ['b', 'box', 'x']);
  assert.strictEqual(saved.contexts.b.token, 'tb');
  assert.strictEqual(saved.current, 'b');
});

test('deploy happy path: env delivered, script on stdin, hello verified, ctx saved', async () => {
  const rec = {};
  const probeCalls = [];
  const contextsFile = tmpCtxFile();
  const capture = captureFakes();
  const { code, stdout } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--port', '7900', '--repo', 'https://h/r', '--branch', 'dev'], {
    spawnFn: fakeSsh(rec, { lines: HAPPY }),
    probeHello: async (dest, port, opts) => { probeCalls.push({ dest, port }); return { app: 'clodex', host: 'box', version: '9.9.9', caps: ['transcript'] }; },
    contextsFile, capture,
  });
  assert.strictEqual(code, 0);
  assert.deepStrictEqual(capture.calls, CAPTURE_CALLS);
  assert.deepStrictEqual([stdout.split('\n')[0], stdout.split('\n').includes(NO_WORDS_LINE)], [FIRST_LINE, true]);
  // ssh argv shape + script over stdin
  assert.strictEqual(rec.cmd, 'ssh');
  assert.strictEqual(rec.args[rec.args.length - 1], 'bash -s');
  assert.strictEqual(rec.args[rec.args.length - 2], 'user@box');
  // preamble exports rode stdin; the real installer bytes followed
  assert.match(rec.stdin, /^export PORT='7900' REPO_URL='https:\/\/h\/r' BRANCH='dev' CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE_FRESH='token'\n/);
  assert.match(rec.stdin, /Clodex headless peer-node deploy/);
  // progress rendered + verified + ctx saved
  assert.match(stdout, /→ clone …/);
  assert.match(stdout, /clone ok/);
  assert.match(stdout, /verified — clodex host=box version=9\.9\.9 on user@box:7900/);
  assert.match(stdout, /context "box" saved/);
  // hello probed through the tunnel at the deploy port
  assert.deepStrictEqual(probeCalls, [{ dest: 'user@box', port: 7900 }]);
  // context persisted with no token
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  // deploy (t54): flavor + host. See the ambiguity test below for why the
  // flavor cannot be read off the transport.
  assert.deepStrictEqual(saved.contexts.box, {
    ssh: 'user@box', webPort: 7901,
    deploy: { flavor: 'ssh', host: 'user@box' },
  });
  assert.strictEqual(saved.contexts.box.token, undefined);
  assert.strictEqual(saved.current, 'box');
});

test('deploy --claude-token-file: token rides ssh stdin (preamble), NEVER argv/stdout', async () => {
  const rec = {};
  const contextsFile = ctxFileWith({ box: { ssh: 'user@box' } });
  const dir = mkTmpRoot('clodexctl-tok-');
  const tf = path.join(dir, 'tok'); fs.writeFileSync(tf, 'sk-secret-42\n');
  const { code, stdout } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--claude-token-file', tf], {
    spawnFn: fakeSsh(rec, { lines: HAPPY }),
    probeHello: async () => ({ app: 'clodex', host: 'box', version: '1', caps: [] }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  // The token rode the stdin preamble as an env export (the ssh auth boundary).
  assert.match(rec.stdin, /CLODEX_CLAUDE_TOKEN='sk-secret-42'/);
  // REDACTION: the token is nowhere in the ssh argv nor in our stdout.
  assert.ok(!rec.args.some((a) => String(a).includes('sk-secret-42')), 'token must not appear in ssh argv');
  assert.doesNotMatch(stdout, /sk-secret-42/);
});

test('deploy --no-wirescope: CLODEX_NO_WIRESCOPE=1 rides the stdin preamble; absent without the flag', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--no-wirescope', '--no-ctx'], {
    spawnFn: fakeSsh(rec, { lines: HAPPY }),
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
  });
  assert.strictEqual(code, 0);
  // the export rides the PREAMBLE (first line) — the installer bytes follow.
  assert.match(rec.stdin.split('\n')[0], /^export PORT=.*CLODEX_NO_WIRESCOPE='1'$/);
  const rec2 = {};
  await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--no-ctx'], {
    spawnFn: fakeSsh(rec2, { lines: HAPPY }),
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
  });
  assert.doesNotMatch(rec2.stdin.split('\n')[0], /CLODEX_NO_WIRESCOPE/);
});

const WIRESCOPE_CONFLICT = '--wirescope and --no-wirescope are opposites; give one of them';

test('buildPreamble: wirescopeOn adds CLODEX_NO_WIRESCOPE=0; neither adds nothing; noWirescope still adds 1', () => {
  const base = { port: 7900, repo: 'r', branch: 'm' };
  assert.strictEqual(D.buildPreamble({ ...base, wirescopeOn: true }), "export PORT='7900' REPO_URL='r' BRANCH='m' CLODEX_NO_WIRESCOPE='0'\n");
  assert.strictEqual(D.buildPreamble(base), "export PORT='7900' REPO_URL='r' BRANCH='m'\n");
  assert.strictEqual(D.buildPreamble({ ...base, noWirescope: true }), "export PORT='7900' REPO_URL='r' BRANCH='m' CLODEX_NO_WIRESCOPE='1'\n");
});

test('deploy --wirescope: CLODEX_NO_WIRESCOPE=0 rides the stdin preamble, and the dry run names it', async () => {
  const rec = {};
  const { code, stderr } = await cli(['deploy', 'node', 'x', '--ssh', 'user@box', '--wirescope', '--no-ctx'], {
    spawnFn: fakeSsh(rec, { lines: HAPPY }),
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
  });
  assert.strictEqual(code, 0, stderr);
  assert.match(rec.stdin.split('\n')[0], /^export PORT=.* CLODEX_NO_WIRESCOPE='0'$/);
  const plan = await cli(['deploy', 'node', 'x', '--ssh', 'user@box', '--wirescope', '--no-ctx', '--dry-run']);
  assert.match(plan.stdout, /^ {2}wirescope asked for with --wirescope \(CLODEX_NO_WIRESCOPE=0 to the installer\)$/m);
  const silent = await cli(['deploy', 'node', 'x', '--ssh', 'user@box', '--no-ctx', '--dry-run']);
  assert.match(silent.stdout, /would deploy to user@box/, 'ENTER: the flagless plan printed');
  assert.doesNotMatch(silent.stdout, /^ {2}wirescope/m);
});

test('readWirescope: off, on, or null when neither flag is typed', () => {
  assert.strictEqual(D.readWirescope({ 'no-wirescope': true }), 'off');
  assert.strictEqual(D.readWirescope({ wirescope: true }), 'on');
  assert.strictEqual(D.readWirescope({}), null);
});

test('deploy --wirescope --no-wirescope: refused with exit 2 naming both flags, and no ssh process starts', async () => {
  const thrown = (() => { try { return D.readWirescope({ wirescope: true, 'no-wirescope': true }); } catch (e) { return e; } })();
  assert.ok(thrown instanceof CliError, 'the shared function throws');
  assert.deepStrictEqual([thrown.exitCode, thrown.message], [2, WIRESCOPE_CONFLICT]);
  const spawns = [];
  const io = {
    spawnFn: (cmd, args) => { spawns.push(cmd); return fakeSsh({}, { lines: HAPPY })(cmd, args); },
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
  };
  const both = await cli(['deploy', 'node', 'x', '--ssh', 'user@box', '--wirescope', '--no-wirescope', '--no-ctx'], io);
  assert.deepStrictEqual([both.code, spawns], [2, []]);
  assert.ok(both.stderr.includes(WIRESCOPE_CONFLICT), both.stderr);
  const one = await cli(['deploy', 'node', 'x', '--ssh', 'user@box', '--no-wirescope', '--no-ctx'], io);
  assert.deepStrictEqual([one.code, spawns], [0, ['ssh']], 'control: the recorder sees the run without the conflict');
});

test('--wirescope is a boolean on deploy and upgrade: a plain word after it stays a positional', async () => {
  assert.deepStrictEqual(parse(['upgrade', 'node', '--wirescope', 'box'], PARSE_OPTS), { _: ['upgrade', 'node', 'box'], wirescope: true });
  const { code, stdout, stderr } = await cli(['deploy', 'node', '--wirescope', 'x', '--ssh', 'user@box', '--dry-run', '-o', 'json']);
  assert.strictEqual(code, 0, stderr);
  assert.strictEqual(JSON.parse(stdout).ctxName, 'x');
});

test('installer: only 1, true, yes and on are read as the wirescope off switch, in both script copies', () => {
  const root = path.join(__dirname, '..', '..');
  for (const copy of [['cli', 'deploy', 'clodex-deploy.sh'], ['peering', 'clodex-deploy.sh']]) {
    const lines = fs.readFileSync(path.join(root, ...copy), 'utf8').split('\n');
    assert.deepStrictEqual(lines.filter((l) => !l.startsWith('#') && l.includes('CLODEX_NO_WIRESCOPE')),
      ['case "${CLODEX_NO_WIRESCOPE:-}" in 1|true|yes|on) WIRESCOPE_OFF=1;; esac'], copy.join('/'));
  }
});

test('deploy --claude-token-file --dry-run: notes the token by presence only, redacted', async () => {
  const dir = mkTmpRoot('clodexctl-tok-');
  const tf = path.join(dir, 'tok'); fs.writeFileSync(tf, 'sk-secret-99\n');
  const { code, stdout } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--claude-token-file', tf, '--dry-run'], { contextsFile: ctxFileWith({ box: { ssh: 'user@box' } }) });
  assert.strictEqual(code, 0);
  assert.match(stdout, /claude  token from --claude-token-file/);
  assert.doesNotMatch(stdout, /sk-secret-99/);
});

test('deploy --port non-default: remotePort recorded in the saved context', async () => {
  const rec = {};
  const contextsFile = ctxFileWith({ box: { ssh: 'user@box', remotePort: 8100 } });
  const { code } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--port', '8100', '--force'], {
    spawnFn: fakeSsh(rec, { lines: HAPPY }),
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(rec.stdin, /PORT='8100'/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts.box, {
    ssh: 'user@box', remotePort: 8100, webPort: 8101,
    deploy: { flavor: 'ssh', host: 'user@box' },
  });
});

test('deploy: the first deploy of a client that never saved a context makes the folder the pin needs', async () => {
  const contextsFile = path.join(mkTmpRoot('clodexctl-deploy-'), 'made-up', 'cli', 'contexts.json');
  const capture = captureFakes();
  const { code, stderr } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box'], {
    spawnFn: fakeSsh({}, { lines: HAPPY }), probeHello: async () => ({ app: 'clodex' }), contextsFile, capture,
  });
  assert.deepStrictEqual([code, stderr], [0, '']);
  assert.deepStrictEqual(capture.calls, CAPTURE_CALLS);
  assert.strictEqual(fs.statSync(path.dirname(contextsFile)).mode & 0o777, 0o700);
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts), ['box']);
});

test('deploy: ::fail transcript, exit 1 → EXIT.SERVER, no verify, no ctx', async () => {
  const rec = {};
  let probed = false;
  const contextsFile = tmpCtxFile();
  const capture = captureFakes();
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box'], {
    spawnFn: fakeSsh(rec, { lines: ['::step clone', '::ok clone', '::step build', '::fail build npm ci exploded'], exitCode: 1 }),
    probeHello: async () => { probed = true; return {}; },
    contextsFile, capture,
  });
  assert.deepStrictEqual(capture.calls, CAPTURE_CALLS);
  assert.strictEqual(code, 1);
  assert.match(stdout, /build FAILED — npm ci exploded/);
  assert.match(stderr, /deploy failed on user@box \(exit 1\)/);
  assert.strictEqual(probed, false);
  assert.strictEqual(fs.existsSync(contextsFile), false);   // nothing saved
});

test('deploy: exit 42 surfaces the exact sudo commands + re-run guidance', async () => {
  const rec = {};
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box'], {
    spawnFn: fakeSsh(rec, {
      lines: ['::step apt', '::need-sudo apt packages', '::sudo-cmd sudo apt-get update', '::sudo-cmd sudo apt-get install -y nodejs npm'],
      exitCode: 42,
    }),
    probeHello: async () => ({}),
    contextsFile: ctxFileWith({ box: { ssh: 'user@box' } }),
  });
  assert.strictEqual(code, 1);   // EXIT.SERVER
  assert.match(stdout, /sudo apt-get update/);
  assert.match(stdout, /sudo apt-get install -y nodejs npm/);
  assert.match(stdout, /^deploy needs root on user@box\. Run these on the box, then run the same deploy command again, with the same flags:$/m);
  assert.match(stderr, /2 sudo command\(s\) must be run/);
});

test('deploy --dry-run: describes, spawns nothing', async () => {
  let spawned = false;
  const { code, stdout } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--dry-run', '--port', '7901'], {
    spawnFn: () => { spawned = true; throw new Error('should not spawn'); },
    probeHello: async () => { throw new Error('should not probe'); },
    contextsFile: ctxFileWith({ box: { ssh: 'user@box', remotePort: 7901 } }),
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(spawned, false);
  assert.match(stdout, /dry-run — would deploy to user@box/);
  assert.match(stdout, /port    7901/);
  assert.match(stdout, /script  \d+ bytes/);
  assert.match(stdout, /context box/);
});

test('deploy --no-ctx: verifies but saves nothing', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--no-ctx'], {
    spawnFn: fakeSsh(rec, { lines: HAPPY }),
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /verified/);
  assert.doesNotMatch(stdout, /context .* saved/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy: ctx collision kept unless --force', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { box: { ssh: 'old@box' } } }));
  // no --force → kept
  const skip = await cli(['deploy', 'node', 'box', '--ssh', 'user@box'], { spawnFn: fakeSsh(rec, { lines: HAPPY }), probeHello: async () => ({ app: 'clodex' }), contextsFile });
  assert.strictEqual(skip.code, 0);
  assert.deepStrictEqual(skip.stdout.split('\n').filter((l) => l.startsWith('context ')), ['context "box" already exists — kept it (--force to overwrite). It is not a context for this ssh destination and port']);
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.box.ssh, 'old@box');
  // --force → overwritten
  const rec2 = {};
  const capture = captureFakes();
  const force = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--force'], { spawnFn: fakeSsh(rec2, { lines: HAPPY }), probeHello: async () => ({ app: 'clodex' }), contextsFile, capture });
  assert.deepStrictEqual(capture.calls, CAPTURE_CALLS);
  assert.strictEqual(force.code, 0);
  assert.match(force.stdout, /context "box" updated/);
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.box.ssh, 'user@box');
});

test('deploy --json: NDJSON per marker then verify + context objects', async () => {
  const rec = {};
  const contextsFile = ctxFileWith({ box: { ssh: 'user@box' } });
  const { code, stdout } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '-o', 'json', '--force'], {
    spawnFn: fakeSsh(rec, { lines: ['::step clone', '::ok clone', '::done'] }),
    probeHello: async () => ({ app: 'clodex', host: 'box', version: '1.0', caps: [] }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(objs[0], { type: 'step', name: 'clone' });
  assert.deepStrictEqual(objs[1], { type: 'ok', name: 'clone' });
  assert.deepStrictEqual(objs[2], { type: 'done' });
  assert.deepStrictEqual(objs[3], { type: 'verify', ok: true, host: 'box', version: '1.0', caps: [] });
  assert.deepStrictEqual(objs[4], { type: 'context', action: 'overwritten', name: 'box', webPort: 7901 });
});

test('deploy: bad --ssh destination is a usage error, no spawn', async () => {
  let spawned = false;
  const { code, stderr } = await cli(['deploy', 'node', 'box', '--ssh', 'host:7900', '--no-ctx'], { spawnFn: () => { spawned = true; throw new Error('x'); }, probeHello: async () => ({}) });
  assert.strictEqual(code, 2);
  assert.match(stderr, /bad ssh destination/);
  assert.strictEqual(spawned, false);
});

test('deploy: an --ssh destination that begins with a hyphen is a usage error, no spawn', async () => {
  const table = ['-x', '-oProxyCommand=x', '-Jjump'];
  assert.ok(table.includes('-x'), 'ENTER: the row only the hyphen rule refuses');
  for (const dest of [...table, 'user@box:7900']) {
    let spawned = false;
    const { code, stderr } = await cli(['deploy', 'node', 'box', '--ssh', dest, '--no-ctx'], { spawnFn: () => { spawned = true; throw new Error('x'); }, probeHello: async () => ({}) });
    assert.strictEqual(code, 2, dest);
    assert.match(stderr, /bad ssh destination/, dest);
    assert.strictEqual(spawned, false, dest);
  }
});

test('deploy: the positional is the ctx name, independent of the --ssh host', async () => {
  const rec = {};
  const contextsFile = ctxFileWith({ edge1: { ssh: 'deploy@box.example.com' } });
  const { code, stdout } = await cli(['deploy', 'node', 'edge1', '--ssh', 'deploy@box.example.com', '--force'], {
    spawnFn: fakeSsh(rec, { lines: HAPPY }),
    probeHello: async () => ({ app: 'clodex', host: 'box' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /context "edge1" updated/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts.edge1, {
    ssh: 'deploy@box.example.com', webPort: 7901,
    deploy: { flavor: 'ssh', host: 'deploy@box.example.com' },
  });
  assert.strictEqual(saved.contexts.box, undefined, 'no name is derived from the host');
});

test('deploy: a bad node name is a usage error before any spawn', async () => {
  let spawned = false;
  const { code, stderr } = await cli(['deploy', 'node', 'bad name!', '--ssh', 'user@box', '--no-ctx'], {
    spawnFn: () => { spawned = true; throw new Error('x'); }, probeHello: async () => ({}),
  });
  assert.strictEqual(code, 2);
  assert.match(stderr, /bad node name/);
  assert.strictEqual(spawned, false);
});

test('deploy: --ssh without a destination is a usage error, no spawn', async () => {
  let spawned = false;
  const { code, stderr } = await cli(['deploy', 'node', 'box', '--ssh'], {
    spawnFn: () => { spawned = true; throw new Error('x'); }, probeHello: async () => ({}),
  });
  assert.strictEqual(code, 2);
  assert.match(stderr, /--ssh needs a value/);
  assert.strictEqual(spawned, false);
});

test('deploy: ssh exiting before the installer is delivered (stdin EPIPE) reports the exit, does not crash', async () => {
  const rec = {};
  let probed = false;
  const spawnFn = (cmd, args) => {
    rec.cmd = cmd; rec.args = args;
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = () => {
      setImmediate(() => {
        child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
        child.stderr.emit('data', Buffer.from('Permission denied (publickey).'));
        child.emit('exit', 255, null);
        child.emit('close', 255, null);
      });
      return false;
    };
    child.stdin.end = () => {};
    child.kill = () => { rec.killed = true; };
    return child;
  };
  const { code, stderr } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box'], {
    spawnFn,
    probeHello: async () => { probed = true; return {}; },
    contextsFile: ctxFileWith({ box: { ssh: 'user@box' } }),
  });
  assert.strictEqual(code, 3);
  assert.match(stderr, /ssh could not connect to user@box/);
  assert.match(stderr, /Permission denied \(publickey\)/);
  assert.strictEqual(probed, false);
});

test('deploy: ssh connect failure (exit 255) → EXIT.CONNECT, no verify', async () => {
  const rec = {};
  let probed = false;
  const { code, stderr } = await cli(['deploy', 'node', 'box', '--ssh', 'user@box'], {
    spawnFn: fakeSsh(rec, { lines: [], exitCode: 255, stderr: 'ssh: could not resolve hostname box' }),
    probeHello: async () => { probed = true; return {}; },
    contextsFile: ctxFileWith({ box: { ssh: 'user@box' } }),
  });
  assert.strictEqual(code, 3);
  assert.match(stderr, /ssh could not connect to user@box/);
  assert.strictEqual(probed, false);
});

const TOK = 'tok-made-up-1';
const DEP = { flavor: 'ssh', host: 'user@box' };
const HELD = { ssh: 'user@box', webPort: 7901, token: TOK, deploy: DEP };
const HELD_PORT = { ssh: 'user@box', remotePort: 8100, webPort: 8101, token: TOK, deploy: DEP };
const HELD_OTHER = { ssh: 'user@other', webPort: 7901, token: TOK, deploy: { flavor: 'ssh', host: 'user@other' } };
const BARE = { ssh: 'user@box', webPort: 7901, deploy: DEP };
const BARE_PORT = { ssh: 'user@box', remotePort: 8100, webPort: 8101, deploy: DEP };
const TO_BOX = ['deploy', 'node', 'box', '--ssh', 'user@box'];
const NODE_REFUSED = "the node refused this context's wire token";
const CONTEXT_HOLDS_NONE = "the node's wire asks for a token and this context holds none";

function unauthorized() {
  return Object.assign(new CliError(EXIT.AUTH, 'deploy (verify) failed: unauthorized'), { status: 401 });
}

async function tokenRun(argv, contexts, { answer = async () => ({ app: 'clodex', host: 'box' }), first = false } = {}) {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts }));
  const probes = [];
  const capture = first ? captureFakes() : undefined;
  const r = await cli(argv, {
    spawnFn: fakeSsh({}, { lines: HAPPY }), contextsFile, capture,
    probeHello: async (dest, port, { token, sshOpts }) => { probes.push({ dest, port, token, sshOpts }); return answer({ token, contextsFile }); },
  });
  assert.ok(!(r.stdout + r.stderr).includes(TOK), 'the token is in no output');
  if (first) {
    assert.deepStrictEqual(capture.calls, CAPTURE_CALLS);
    const told = r.stdout.split('\n');
    if (argv.includes('json')) assert.deepStrictEqual(JSON.parse(told[0]), FIRST_EVENT);
    else assert.deepStrictEqual([told[0], told.includes(NO_WORDS_LINE)], [FIRST_LINE, true]);
  }
  return { ...r, probes, saved: JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts };
}

const CARRY_ROWS = [
  ['--force to the same destination and port', [...TO_BOX, '--force'], { box: HELD }, 7900, TOK, { box: HELD }],
  ['--force to the same destination and another port than the default', [...TO_BOX, '--force', '--port', '8100'], { box: HELD_PORT }, 8100, TOK, { box: HELD_PORT }],
  ['--force to another destination', [...TO_BOX, '--force'], { box: HELD_OTHER }, 7900, null, { box: BARE }, true],
  ['--force to another port', [...TO_BOX, '--force', '--port', '8100'], { box: HELD }, 8100, null, { box: BARE_PORT }, true],
  ['--force from another port to the default', [...TO_BOX, '--force'], { box: HELD_PORT }, 7900, null, { box: BARE }, true],
  ['--force over a record without a token', [...TO_BOX, '--force'], { box: BARE }, 7900, null, { box: BARE }],
  ['a new name beside a record with the same destination', TO_BOX, { box2: HELD }, 7900, null, { box2: HELD, box: BARE }, true],
  ['a kept record of the same destination', TO_BOX, { box: HELD }, 7900, TOK, { box: HELD }],
  ['a kept record of another destination', TO_BOX, { box: HELD_OTHER }, 7900, null, { box: HELD_OTHER }],
  ['--no-ctx with a record of the same destination', [...TO_BOX, '--no-ctx'], { box: HELD }, 7900, TOK, { box: HELD }],
];

for (const [name, argv, contexts, port, sent, want, first = false] of CARRY_ROWS) {
  test(`the wire token of a saved context: ${name}: ${sent ? 'sent' : 'not sent'}`, async () => {
    const r = await tokenRun(argv, contexts, { first });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.probes, [{ dest: 'user@box', port, token: sent, sshOpts: [] }]);
    assert.deepStrictEqual(r.saved, want);
    const j = await tokenRun([...argv, '-o', 'json'], contexts, { first });
    assert.strictEqual(j.code, 0, j.stderr);
    assert.deepStrictEqual(j.saved, want);
  });
}

test('the wire token kept by a rewrite is the one in the contexts file at save time', async () => {
  const later = 'tok-made-up-2';
  const r = await tokenRun([...TO_BOX, '--force'], { box: HELD }, {
    answer: async ({ contextsFile }) => {
      fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { box: { ...HELD, token: later } } }));
      return { app: 'clodex' };
    },
  });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.saved, { box: { ssh: 'user@box', webPort: 7901, token: later, deploy: DEP } });
});

test('deploy --no-ctx: a contexts file that cannot be read sends no token and does not stop the check', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, 'not json');
  const sent = [];
  const r = await cli([...TO_BOX, '--no-ctx'], {
    spawnFn: fakeSsh({}, { lines: HAPPY }), contextsFile,
    probeHello: async (dest, port, { token }) => { sent.push(token); return { app: 'clodex' }; },
  });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(sent, [null]);
  assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), 'not json');
});

test('deploy --no-ctx: a contexts file that cannot be used stops a deploy that sends a Claude token, before the install', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, 'not json');
  const tokenFile = path.join(mkTmpRoot('clodexctl-tok-'), 'tok');
  fs.writeFileSync(tokenFile, 'sk-made-up-42\n');
  const calls = [];
  const r = await cli([...TO_BOX, '--no-ctx', '--claude-token-file', tokenFile], {
    contextsFile,
    spawnFn: () => { calls.push('spawn'); throw new Error('no spawn'); },
    probeHello: async () => { calls.push('probe'); return { app: 'clodex' }; },
  });
  assert.deepStrictEqual([r.code, r.stdout, r.stderr], [EXIT.USAGE, '', 'clodexctl: the contexts file could not be used (not-json), so this deploy cannot tell whether the context holds an ssh host key pin; a Claude token is not sent over an unchecked call. Fix the file or run without --claude-token-file\n']);
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), 'not json');
});

const REFUSED_CHECK_ROWS = [
  ['a token was sent', { box: HELD }, NODE_REFUSED],
  ['the record is for another destination', { box: HELD_OTHER }, CONTEXT_HOLDS_NONE, true],
  ['the record has no token', { box: BARE }, CONTEXT_HOLDS_NONE],
  ['there is no record', {}, CONTEXT_HOLDS_NONE, true],
];

for (const [name, contexts, text, first = false] of REFUSED_CHECK_ROWS) {
  test(`a check answered 401 when ${name}: one fixed text, exit 4, the record untouched`, async () => {
    const answer = async () => { throw unauthorized(); };
    const r = await tokenRun([...TO_BOX, '--force'], contexts, { answer, first });
    assert.strictEqual(r.code, 4);
    assert.strictEqual(r.stderr, `clodexctl: ${text}\n`);
    assert.strictEqual(r.stdout.trimEnd().split('\n').pop(), `installed, but ${text}`);
    assert.deepStrictEqual(r.saved, contexts);
    const j = await tokenRun([...TO_BOX, '--force', '-o', 'json'], contexts, { answer, first });
    assert.strictEqual(j.code, 4);
    assert.deepStrictEqual(j.stdout.trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'error'),
      [{ type: 'error', reason: 'verify-failed', message: text }]);
    assert.deepStrictEqual(j.saved, contexts);
  });
}

test('the check itself: the token is its credential and --ssh-opt is in its ssh arguments, before the destination', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { box: HELD } }));
  const install = {};
  const installer = fakeSsh(install, { lines: HAPPY });
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    const ok = req.headers.authorization === `Bearer ${TOK}`;
    res.writeHead(ok ? 200 : 401, { Connection: 'close' });
    res.end(ok ? '{"app":"clodex","host":"box"}' : 'unauthorized');
  });
  let argv = null;
  let forwardChild = null;
  const spawnFn = (cmd, args, opts) => {
    if (args[args.length - 1] === 'bash -s') return installer(cmd, args, opts);
    argv = [cmd, ...args];
    server.listen(args[args.indexOf('-L') + 1].split(':')[0]);
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    forwardChild = child;
    return child;
  };
  try {
    const r = await cli([...TO_BOX, '--force', '--ssh-opt=-oProxyJump=jump', '--ssh-opt=-p2222'], { spawnFn, contextsFile });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(!(r.stdout + r.stderr).includes(TOK), 'the token is in no output');
  } finally {
    if (forwardChild) forwardChild.emit('exit', 0, null);
    server.close();
  }
  assert.deepStrictEqual(requests, [{ url: '/api/peer/hello', authorization: `Bearer ${TOK}` }]);
  const forward = argv[argv.indexOf('-L') + 1];
  assert.match(forward, /^\/[^:]+\/cx-[A-Za-z0-9]{6}\/w\.sock:127\.0\.0\.1:7900$/);
  assert.deepStrictEqual(argv, [
    'ssh', '-N',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '-o', 'ConnectTimeout=10',
    '-L', forward,
    '-oProxyJump=jump', '-p2222',
    'user@box',
  ]);
  assert.deepStrictEqual(install.args.slice(-4), ['-oProxyJump=jump', '-p2222', 'user@box', 'bash -s']);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts, { box: HELD });
});

const BLOB_A = 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U';
const PIN = { keyType: 'ssh-ed25519', blob: BLOB_A, host: 'box.example', user: 'user', port: 22 };
const PINNED = { ...HELD, sshPin: PIN };
const PINNED_BARE = { ...BARE, sshPin: PIN };

const PIN_FILE = '622986cb107e864d873a9e5d782f1967.pin';

function settingsRun(settings, pinDir, runs = []) {
  const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
  return async (args) => {
    runs.push(args);
    return {
      code: 0, stderr: '',
      stdout: args[2] && args[2].startsWith('UserKnownHostsFile=')
        ? fixture(settings).replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${path.join(pinDir, PIN_FILE)}`)
        : fixture('G-default.txt').replace(/^(userknownhostsfile|globalknownhostsfile) .*$/gm, `$1 ${path.join(pinDir, 'absent')}`),
    };
  };
}

async function pinRaw(argv, contexts, { settings = 'GP-pinned.txt', onInstall = () => {}, exitCode = 0, capture = null } = {}) {
  const contextsFile = tmpCtxFile();
  const before = JSON.stringify({ current: 'box', contexts });
  fs.writeFileSync(contextsFile, before);
  const pinDir = path.join(path.dirname(contextsFile), 'pins');
  const installs = [];
  const runs = [];
  const checks = [];
  const installer = fakeSsh({}, { lines: HAPPY, exitCode });
  const spawnFn = (cmd, args) => { installs.push([cmd, ...args]); onInstall(contextsFile); return installer(cmd, args); };
  const { sshRunFn, sshReadFile, sshBytesFn } = capture || { sshRunFn: settingsRun(settings, pinDir, runs), sshReadFile: noSsh, sshBytesFn: noSsh };
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {}, contextsFile, spawnFn, sshRunFn, sshReadFile, sshBytesFn,
    probeHello: async (dest, port, opts) => { checks.push(opts); return { app: 'clodex' }; },
  });
  return { code, stdout, stderr, checks, installs, runs, spawnFn, sshRunFn, pinDir, before, text: fs.readFileSync(contextsFile, 'utf8') };
}

async function pinRun(argv, contexts, opts) {
  const r = await pinRaw(argv, contexts, opts);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(r.checks.length, 1, 'ENTER: the node was checked');
  assert.strictEqual(r.installs.length, 1, 'ENTER: the installer ran once');
  return { ...r, check: r.checks[0] };
}

const savedContexts = (r) => JSON.parse(r.text).contexts;

test('redeploy of a context with a token and a pin: the check gets both and the saved entry holds both', async () => {
  const r = await pinRun([...TO_BOX, '--force'], { box: PINNED });
  assert.deepStrictEqual(r.check, { token: TOK, sshOpts: [], spawnFn: r.spawnFn, sshPin: PIN, sshRunFn: r.sshRunFn, pinDir: r.pinDir });
  assert.deepStrictEqual(savedContexts(r), { box: PINNED });
});

test('redeploy of a context with a pin and no token keeps the pin', async () => {
  const r = await pinRun([...TO_BOX, '--force'], { box: PINNED_BARE });
  assert.deepStrictEqual(r.check, { token: null, sshOpts: [], spawnFn: r.spawnFn, sshPin: PIN, sshRunFn: r.sshRunFn, pinDir: r.pinDir });
  assert.deepStrictEqual(savedContexts(r), { box: PINNED_BARE });
});

for (const [name, argv, want] of [
  ['another destination', ['deploy', 'node', 'box', '--ssh', 'user@other', '--force'], { ssh: 'user@other', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@other' } }],
  ['another port', [...TO_BOX, '--force', '--port', '8100'], BARE_PORT],
]) {
  test(`--force to ${name}: neither token nor pin goes to the check or into the saved entry`, async () => {
    const capture = captureFakes();
    const r = await pinRun(argv, { box: PINNED }, { capture });
    assert.deepStrictEqual(capture.calls, CAPTURE_CALLS);
    assert.deepStrictEqual([r.stdout.split('\n')[0], r.stdout.split('\n').includes(NO_WORDS_LINE)], [FIRST_LINE, true]);
    assert.deepStrictEqual(r.check, { token: null, sshOpts: [], spawnFn: r.spawnFn });
    assert.deepStrictEqual(savedContexts(r), { box: want });
  });
}

test('redeploy of a context with a token and no pin: the check holds no pin key and the saved bytes are unchanged', async () => {
  const r = await pinRun([...TO_BOX, '--force'], { box: HELD });
  assert.deepStrictEqual(r.check, { token: TOK, sshOpts: [], spawnFn: r.spawnFn });
  assert.strictEqual(r.text, `{
  "current": "box",
  "contexts": {
    "box": {
      "ssh": "user@box",
      "webPort": 7901,
      "token": "tok-made-up-1",
      "deploy": {
        "flavor": "ssh",
        "host": "user@box"
      }
    }
  }
}
`);
});

test('a kept record with a pin, without --force: the check gets the token and the pin and the file is unchanged', async () => {
  const r = await pinRun(TO_BOX, { box: PINNED });
  assert.deepStrictEqual(r.check, { token: TOK, sshOpts: [], spawnFn: r.spawnFn, sshPin: PIN, sshRunFn: r.sshRunFn, pinDir: r.pinDir });
  assert.strictEqual(r.text, r.before);
});

test('the install call of a context with a pin: the pin options, the deploy options without host key checking, the caller option, the destination, the script', async () => {
  const r = await pinRun([...TO_BOX, '--force', '--ssh-opt=-4'], { box: PINNED });
  assert.deepStrictEqual(r.installs, [[
    'ssh',
    '-o', `UserKnownHostsFile=${path.join(r.pinDir, PIN_FILE)}`,
    '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'HostKeyAlias=clodex-pin',
    '-o', 'KnownHostsCommand=none',
    '-o', 'VerifyHostKeyDNS=no',
    '-o', 'ControlPath=none',
    '-o', 'UpdateHostKeys=no',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '-4',
    'user@box',
    'bash -s',
  ]]);
  assert.deepStrictEqual(r.runs, [['-G', '-4', 'user@box'], ['-G', ...r.installs[0].slice(1)]]);
});

test('the install call of a context without a pin is the plain one, with no settings run', async () => {
  const r = await pinRun([...TO_BOX, '--force', '--ssh-opt=-4'], { box: HELD });
  assert.deepStrictEqual(r.installs, [[
    'ssh',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '-4',
    'user@box',
    'bash -s',
  ]]);
  assert.deepStrictEqual(r.runs, []);
  assert.strictEqual(fs.existsSync(r.pinDir), false);
});

const PIN_REFUSED = 'the ssh host key pin of this context could not be used (destination), nothing was sent';
for (const [mode, out, events] of [
  ['text', [], []],
  ['JSON', ['-o', 'json'], [{ type: 'error', reason: 'ssh-pin', message: PIN_REFUSED }]],
]) {
  test(`settings that name another host than the pin stop the deploy before the install call: ${mode} mode`, async () => {
    const r = await pinRaw([...TO_BOX, '--force', ...out], { box: PINNED }, { settings: 'GP-hostname-after.txt' });
    assert.strictEqual(r.code, 3);
    assert.strictEqual(r.stderr, `clodexctl: ${PIN_REFUSED}\n`);
    assert.strictEqual(r.runs.length, 2, 'ENTER: the settings of the pinned call were read');
    assert.deepStrictEqual(r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)), events);
    assert.deepStrictEqual([r.installs, r.checks], [[], []]);
    assert.strictEqual(r.text, r.before);
  });
}

test('ssh exit 255 over a pin names the pin, and without one keeps the plain text', async () => {
  for (const [held, message] of [
    [PINNED, "ssh could not connect to user@box over this context's ssh host key pin (auth, host, network, or a host key that is not the pinned one); ssh's own lines above say which"],
    [HELD, 'ssh could not connect to user@box (auth/host/network) — check `ssh user@box` works'],
  ]) {
    const r = await pinRaw([...TO_BOX, '--force'], { box: held }, { exitCode: 255 });
    assert.deepStrictEqual([r.code, r.stderr], [EXIT.CONNECT, `clodexctl: ${message}\n`]);
    assert.deepStrictEqual([r.installs.length, r.checks.length], [1, 0]);
    assert.strictEqual(r.text, r.before);
  }
});

test('a dry run of a context with a pin runs no ssh at all', async () => {
  const r = await pinRaw([...TO_BOX, '--force', '--dry-run'], { box: PINNED });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^dry-run — would deploy to user@box:/);
  assert.deepStrictEqual([r.runs, r.installs, r.checks], [[], [], []]);
  assert.strictEqual(r.text, r.before);
});

test('the pin of a run is the one read before the install; the saved entry takes the one in the file at save time', async () => {
  const onInstall = (file) => fs.writeFileSync(file, JSON.stringify({ current: 'box', contexts: { box: HELD } }));
  const r = await pinRun([...TO_BOX, '--force'], { box: PINNED }, { onInstall });
  assert.deepStrictEqual(r.check, { token: TOK, sshOpts: [], spawnFn: r.spawnFn, sshPin: PIN, sshRunFn: r.sshRunFn, pinDir: r.pinDir });
  assert.deepStrictEqual(savedContexts(r), { box: HELD });
});

function pinWorld(settings) {
  const pinDir = path.join(mkTmpRoot('clodexctl-deploypin-'), 'pins');
  const pinPath = path.join(pinDir, PIN_FILE);
  const spawned = [];
  const sshRunFn = settingsRun(settings, pinDir);
  const spawnFn = (cmd, args) => {
    spawned.push({ cmd, args });
    const child = new EventEmitter();
    child.pid = null;
    child.stderr = new EventEmitter();
    setImmediate(() => child.emit('exit', 255, null));
    return child;
  };
  return { pinDir, pinPath, spawned, sshRunFn, spawnFn };
}

test('probeHello with a pin spawns a call that starts with the pin options', async () => {
  const w = pinWorld('GP-pinned.txt');
  await assert.rejects(D.probeHello('user@box.example', 7900, { token: TOK, spawnFn: w.spawnFn, sshRunFn: w.sshRunFn, pinDir: w.pinDir, sshPin: PIN }),
    { message: /^tunnel command exited before the (?:port|socket) opened$/ });
  assert.strictEqual(w.spawned.length, 1, 'ENTER: one call was spawned');
  assert.strictEqual(w.spawned[0].cmd, 'ssh');
  assert.strictEqual(startsWithPin(w.spawned[0].args, w.pinPath), true);
});

test('probeHello with a pin and a control path in the settings spawns nothing', async () => {
  const w = pinWorld('GP-S-after.txt');
  await assert.rejects(D.probeHello('user@box.example', 7900, { token: TOK, sshOpts: ['-S', '/tmp/other.sock'], spawnFn: w.spawnFn, sshRunFn: w.sshRunFn, pinDir: w.pinDir, sshPin: PIN }),
    { exitCode: 3, message: 'the ssh host key pin of this context could not be used (control-path), nothing was sent' });
  assert.deepStrictEqual(w.spawned, []);
});

function handChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.write = () => {};
  child.stdin.end = () => {};
  child.kill = () => {};
  return child;
}

function startDeploy(opts = {}) {
  const child = handChild();
  const seen = [];
  const pending = D.runDeploy({ host: 'user@box', stdin: '', spawnFn: () => child, onLine: (l) => seen.push(l), ...opts })
    .then((r) => { seen.push('resolved'); return r; });
  return { child, seen, pending };
}

test('runDeploy: a line read after exit reaches onLine before the promise resolves on close', async () => {
  const { child, seen, pending } = startDeploy();
  child.emit('exit', 1, null);
  await new Promise((r) => setImmediate(r));
  child.stdout.emit('data', Buffer.from('::late marker\n'));
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(seen, ['::late marker']);
  child.emit('close', 1, null);
  assert.deepStrictEqual(await pending, { code: 1, timedOut: false });
  assert.deepStrictEqual(seen, ['::late marker', 'resolved']);
});

function within(pending) {
  let guard;
  const late = new Promise((r) => { guard = setTimeout(() => r('still pending'), 1000); });
  return Promise.race([pending, late]).finally(() => clearTimeout(guard));
}

test('runDeploy: exit with no close resolves after the grace and flushes the partial line', async () => {
  const { child, seen, pending } = startDeploy({ closeGraceMs: 20 });
  child.stdout.emit('data', Buffer.from('::partial'));
  child.emit('exit', 7, null);
  assert.deepStrictEqual(await within(pending), { code: 7, timedOut: false });
  assert.deepStrictEqual(seen, ['::partial', 'resolved']);
});

test('runDeploy: an error event after exit is ignored', async () => {
  const { child, pending } = startDeploy();
  child.emit('exit', 0, null);
  child.emit('error', new Error('late'));
  child.emit('close', 0, null);
  assert.deepStrictEqual(await pending, { code: 0, timedOut: false });
});

test('runDeploy: close with no exit before it resolves with its code', async () => {
  const { child, pending } = startDeploy();
  child.emit('close', 5, null);
  assert.deepStrictEqual(await pending, { code: 5, timedOut: false });
});

test('runDeploy: output that arrives after the grace resolved reaches neither onLine nor onStderr', async () => {
  const errs = [];
  const { child, seen, pending } = startDeploy({ closeGraceMs: 20, onStderr: (s) => errs.push(s) });
  child.stdout.emit('data', Buffer.from('::partial'));
  child.stderr.emit('data', Buffer.from('early err'));
  child.emit('exit', 0, null);
  await pending;
  child.stdout.emit('data', Buffer.from(' more\n'));
  child.stderr.emit('data', Buffer.from('late err'));
  assert.deepStrictEqual(seen, ['::partial', 'resolved']);
  assert.deepStrictEqual(errs, ['early err']);
});

test('runDeploy: output that arrives after an error rejected reaches neither onLine nor onStderr', async () => {
  const errs = [];
  const { child, seen, pending } = startDeploy({ onStderr: (s) => errs.push(s) });
  child.emit('error', new Error('made-up failure'));
  await assert.rejects(pending, /made-up failure/);
  child.stdout.emit('data', Buffer.from('::late\n'));
  child.stderr.emit('data', Buffer.from('late err'));
  assert.deepStrictEqual(seen, []);
  assert.deepStrictEqual(errs, []);
});

test('runDeploy: a run killed by the timeout resolves with no code and timedOut', async () => {
  const { child, pending } = startDeploy({ timeoutMs: 5 });
  child.kill = () => { child.emit('exit', null, 'SIGKILL'); child.emit('close', null, 'SIGKILL'); };
  assert.deepStrictEqual(await pending, { code: null, timedOut: true });
});

test('runDeploy: a run that timed out reports no code even when the child exits with one', async () => {
  const { child, pending } = startDeploy({ timeoutMs: 5 });
  child.kill = () => { child.emit('exit', 0, null); child.emit('close', 0, null); };
  assert.deepStrictEqual(await pending, { code: null, timedOut: true });
});

test('runDeploy: the code is the one exit reported, not the one close reports', async () => {
  const { child, pending } = startDeploy();
  child.emit('exit', 0, null);
  child.emit('close', 9, null);
  assert.deepStrictEqual(await pending, { code: 0, timedOut: false });
});

test('runDeploy: an error before exit rejects, and a later exit starts no grace timer', async (t) => {
  const timers = t.mock.method(global, 'setTimeout');
  const delays = () => timers.mock.calls.map((c) => c.arguments[1]);
  const failed = startDeploy({ closeGraceMs: 20 });
  failed.child.emit('error', new Error('made-up failure'));
  failed.child.emit('exit', 0, null);
  failed.child.emit('close', 0, null);
  await assert.rejects(failed.pending, /made-up failure/);
  assert.strictEqual(delays().filter((d) => d === 20).length, 0);
  const exited = startDeploy({ closeGraceMs: 20 });
  exited.child.emit('exit', 0, null);
  assert.strictEqual(delays().filter((d) => d === 20).length, 1);
  exited.child.emit('close', 0, null);
  await exited.pending;
});
