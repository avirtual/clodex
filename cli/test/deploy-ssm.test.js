'use strict';
// deploy-ssm.test.js — the `deploy node <name> --ssm i-…` flavor: the OS flavor
// (dedicated clodex host user + systemd --user service, NOT docker) over AWS SSM
// RunCommand. Pure builders (wrapper + argv), the poll loop (pseudo-streaming +
// terminal statuses) against fake execFn sequences, and the full verb through
// main.run with a fully stubbed execFn (aws) + injected verify (io.probeSsm). NO
// AWS is ever touched: execFn and probeSsm are stubs, spawnFn is never reached,
// and io.sleepFn is a no-op so the 2s pre-poll / retry backoff don't slow tests.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../src/deploy');
const { CliError, EXIT } = require('../src/errors');
const { reapAll } = require('../src/transport');
const { run } = require('../src/main');
const { RESOURCES_DOC } = require('./fixtures/resources-doc');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const noSleep = async () => {};

// ── pure: buildSsmScript (the root wrapper) ──────────────────────────────────

const COMPOSE_WARN_RE = /if command -v docker >\/dev\/null 2>&1 && ! docker compose version >\/dev\/null 2>&1; then\n[^\n]*\nfi\n/;

test('buildSsmScript: root wrapper — prereqs+node gate, clodex user, pinned installer, token drop-in, verify', () => {
  const s = D.buildSsmScript({ port: 7900, token: 'deadbeef', repo: 'https://github.com/avirtual/clodex', branch: 'master' });
  assert.match(s, /::step prereqs/);
  // per-package install loop (one conflicting pkg — curl-minimal on AL2023 — must
  // not sink the rest); families set $PM, the loop skips already-present commands.
  assert.match(s, /dnf install -y|yum install -y|apt-get install -y/);
  // the node-pty build toolchain rides the install list, family-named (rpm: gcc-c++
  // make python3; apt: build-essential python3) so the installer can rebuild node-pty.
  assert.match(s, /TOOLCHAIN="gcc-c\+\+ make python3"/);
  assert.match(s, /TOOLCHAIN="build-essential python3"/);
  assert.match(s, /for pkg in git curl nodejs npm \$TOOLCHAIN; do/);
  assert.match(s, /gcc-c\+\+\|build-essential\) cmd=g\+\+/);   // skip-if-present maps compiler pkg → g++
  assert.match(s, /command -v "\$cmd" >\/dev\/null 2>&1 && continue/);
  assert.match(s, /rpm\.nodesource\.com\/setup_22\.x/);
  assert.doesNotMatch(s, /setup_20\.x/);
  // git gate beside the node gate — prereqs must not report ok when git is absent.
  assert.match(s, /command -v git >\/dev\/null 2>&1 \|\| \{ echo "::fail prereqs git-not-found"; exit 1; \}/);
  assert.match(s, /command -v npm >\/dev\/null 2>&1 \|\| \{ echo "::fail prereqs npm-not-found"; exit 1; \}/);
  // step 2: dedicated host user + linger.
  assert.match(s, /::step user/);
  assert.match(s, /id clodex .* useradd -m clodex/);
  assert.match(s, /loginctl enable-linger clodex/);
  // step 3: the PINNED installer, byte-for-byte, run as the clodex user, log parked.
  assert.match(s, /::step install/);
  assert.match(s, /sudo -iu clodex bash -s > "\$CLODEX_LOG"/);
  assert.ok(s.includes(D.readScript()), 'embeds the drift-pinned installer bytes verbatim');
  assert.match(s, /grep -E '\^::' "\$CLODEX_LOG"/);       // filter installer markers into the trail
  assert.match(s, /echo "::log \$CLODEX_LOG"/);
  // step 4: token drop-in (approach A) — 0700 dir, 0600 conf, env, reload+restart.
  assert.match(s, /::step token/);
  assert.match(s, /chmod 700 "\$DROPIN_DIR"/);
  assert.match(s, /Environment=CLODEX_REMOTE_TOKEN=deadbeef/);
  assert.match(s, /chmod 600 "\$DROPIN"/);
  assert.match(s, /systemctl --user daemon-reload/);
  assert.match(s, /systemctl --user restart clodex\.service/);
  // step 5: on-box hello WITH the token, parseable marker — AFTER the token step.
  assert.match(s, /::step verify/);
  assert.match(s, /Authorization: Bearer deadbeef/);
  assert.match(s, /\/api\/peer\/hello/);
  assert.match(s, /echo "::verify http=\$code"/);
  // ::ok verify only on 200; a non-200 curl loop renders a non-fatal ::fail verify.
  assert.match(s, /if \[ "\$code" = "200" \]; then echo "::ok verify"; else echo "::fail verify http=\$code"; fi/);
  assert.ok(s.indexOf('::step token') < s.indexOf('::step verify'), 'verify runs after the token is live');
  assert.match(s, /::done/);
  assert.match(s, COMPOSE_WARN_RE);
  assert.doesNotMatch(s.replace(COMPOSE_WARN_RE, ''), /docker/);
  // valid /bin/sh.
  const f = path.join(os.tmpdir(), `t39-${process.pid}.sh`);
  fs.writeFileSync(f, s);
  try { require('node:child_process').execFileSync('sh', ['-n', f]); } finally { fs.rmSync(f, { force: true }); }
});

for (const [name, before, after, out, calls] of [
  ['a node with node:sqlite is kept', 0, 0, '::gate-passed', ''],
  ['a node without it gets NodeSource 22', 1, 0, '::gate-passed',
    'curl -fsSL https://deb.nodesource.com/setup_22.x\napt-get install -y nodejs'],
  ['a node still without it stops the run', 1, 1, '::fail prereqs node-missing-or-too-old-need-22.13+',
    'curl -fsSL https://deb.nodesource.com/setup_22.x\napt-get install -y nodejs'],
]) {
  test(`buildSsmScript prereqs: ${name}`, () => {
    const s = D.buildSsmScript({ port: 7900, token: 't', repo: 'https://x/y', branch: 'm' });
    const lines = s.split('\n');
    const a = lines.findIndex((l) => l.startsWith('if ! node -e '));
    const b = lines.findIndex((l) => l.includes('::fail prereqs node-missing'));
    assert.ok(a > 0 && b > a, 'ENTER: the node gate was found in the wrapper');
    const bin = mkTmpRoot('ssm-node-gate-');
    const log = path.join(bin, 'calls.log');
    const rc = path.join(bin, 'probe.rc');
    const put = (tool, body) => fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.writeFileSync(log, '');
    fs.writeFileSync(rc, `${before}\n`);
    put('node', `[ "$1 $2" = "-e require('node:sqlite')" ] || exit 64\nread -r n < '${rc}'\nexit "$n"`);
    put('curl', `echo "curl $*" >> '${log}'`);
    put('bash', 'exit 0');
    put('apt-get', `echo "apt-get $*" >> '${log}'\necho ${after} > '${rc}'`);
    const r = require('node:child_process').spawnSync('/bin/sh',
      ['-c', [...lines.slice(a, b + 1), 'echo ::gate-passed'].join('\n')],
      { env: { PATH: bin }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout.trim(), out, r.stderr);
    assert.strictEqual(fs.readFileSync(log, 'utf8').trim(), calls);
  });
}

test('buildSsmScript: step 0 portcheck fails early when the wire port is held by a non-clodex holder', () => {
  const s = D.buildSsmScript({ port: 7900, token: 'deadbeef', repo: 'https://github.com/avirtual/clodex', branch: 'master' });
  // A step-0 marker before prereqs.
  assert.match(s, /::step portcheck/);
  assert.ok(s.indexOf('::step portcheck') < s.indexOf('::step prereqs'), 'portcheck runs first');
  // ss query uses ONLY the validated numeric port — no other caller data.
  assert.match(s, /ss -tlnpH "sport = :7900"/);
  // holder identity comes from on-box ps output (never caller data).
  assert.match(s, /ps -o user= -p "\$HPID"/);
  assert.match(s, /ps -o comm= -p "\$HPID"/);
  // held by OUR clodex user → a ::log, NOT a fail (redeploy restarts it).
  assert.match(s, /\[ "\$HUSER" = "clodex" \]/);
  assert.match(s, /::log port 7900 already held by our clodex service/);
  // held by anything else → ::fail naming the holder, then exit 1.
  assert.match(s, /echo "::fail portcheck port-7900-held-by-\$\{HUSER:-unknown\}-\$\{HCMD:-proc\}-pid-\$\{HPID:-unknown\}"/);
  assert.match(s, /::ok portcheck/);
  // the ONLY port literal in the portcheck block is the validated 7900 — confirm a
  // different port flows through identically (no stray hardcode).
  const s8 = D.buildSsmScript({ port: 8100, token: 't', repo: 'https://x/y', branch: 'm' });
  assert.match(s8, /ss -tlnpH "sport = :8100"/);
  assert.match(s8, /port-8100-held-by-/);
});

test('buildSsmScript: heredoc delimiters are per-run random nonces (unguessable)', () => {
  const a = D.buildSsmScript({ port: 7900, token: 't', repo: 'https://x/y', branch: 'm' });
  const b = D.buildSsmScript({ port: 7900, token: 't', repo: 'https://x/y', branch: 'm' });
  // shape: CLODEX_EOF_<16 hex> for the install heredoc, TOKEN variant for the token one.
  const mi = a.match(/<<'(CLODEX_EOF_[0-9a-f]{16})'/);
  const mt = a.match(/<<'(CLODEX_TOKEN_EOF_[0-9a-f]{16})'/);
  assert.ok(mi && mt, 'both heredocs use a nonce delimiter');
  // each delimiter opens AND closes (balanced).
  assert.strictEqual((a.match(new RegExp(mi[1], 'g')) || []).length, 2);
  assert.strictEqual((a.match(new RegExp(mt[1], 'g')) || []).length, 2);
  // two independent renders → different nonces.
  assert.notStrictEqual(mi[1], b.match(/<<'(CLODEX_EOF_[0-9a-f]{16})'/)[1]);
  // the old fixed delimiter no longer appears.
  assert.doesNotMatch(a, /CLODEX_INSTALL_EOF/);
});

test('buildSsmScript: noWirescope rides the embedded preamble (CLODEX_NO_WIRESCOPE=1) — same mechanism as ssh, no fork', () => {
  const s = D.buildSsmScript({ port: 7900, token: 't', repo: 'https://x/y', branch: 'm', noWirescope: true });
  assert.match(s, /export PORT='7900' REPO_URL='https:\/\/x\/y' BRANCH='m' CLODEX_NO_WIRESCOPE='1'/);
  // the installer bytes themselves stay the pinned copy, verbatim.
  assert.ok(s.includes(D.readScript()), 'installer bytes unchanged');
  // no flag → no export (default behavior).
  const d = D.buildSsmScript({ port: 7900, token: 't', repo: 'https://x/y', branch: 'm' });
  assert.doesNotMatch(d, /CLODEX_NO_WIRESCOPE='1'/);
});

test('buildSsmScript: port/token/repo/branch substitution flows into the preamble + verify', () => {
  const s = D.buildSsmScript({ port: 8100, token: 'abc', repo: 'https://example.com/fork', branch: 'dev' });
  // preamble the installer inherits (buildPreamble contract).
  assert.match(s, /export PORT='8100' REPO_URL='https:\/\/example\.com\/fork' BRANCH='dev'/);
  // the on-box verify hits the chosen port with the chosen token.
  assert.match(s, /Authorization: Bearer abc/);
  assert.match(s, /127\.0\.0\.1:8100\/api\/peer\/hello/);
});

// ── pure: argv builders (unchanged from v1) ──────────────────────────────────

test('ssmSendCommandArgs: RunShellScript, instance-ids, parameters file, query', () => {
  const argv = D.ssmSendCommandArgs({ target: 'i-123', region: 'us-west-2', profile: 'p', parametersFile: '/made/up/p.json' });
  assert.strictEqual(argv[0], 'aws');
  // profile before region (mirrors resolveEcsTarget base order).
  assert.ok(argv.indexOf('--profile') < argv.indexOf('--region'));
  assert.deepStrictEqual(argv.slice(argv.indexOf('ssm'), argv.indexOf('ssm') + 6),
    ['ssm', 'send-command', '--document-name', 'AWS-RunShellScript', '--instance-ids', 'i-123']);
  assert.strictEqual(argv[argv.indexOf('--parameters') + 1], 'file:///made/up/p.json');
  assert.deepStrictEqual(JSON.parse(D.ssmSendParametersText('echo hi')), { commands: ['echo hi'], executionTimeout: ['600'] });
  assert.deepStrictEqual(argv.slice(-4), ['--query', 'Command.CommandId', '--output', 'text']);
});

test('ssmDescribeArgs / ssmGetInvocationArgs: filters + ids, region/profile optional', () => {
  const d = D.ssmDescribeArgs({ target: 'i-9' });
  assert.ok(!d.includes('--profile') && !d.includes('--region'));
  assert.deepStrictEqual(d.slice(d.indexOf('--filters'), d.indexOf('--filters') + 2), ['--filters', 'Key=InstanceIds,Values=i-9']);
  const g = D.ssmGetInvocationArgs({ commandId: 'cmd-1', target: 'i-9', region: 'r' });
  assert.ok(g.includes('--command-id') && g[g.indexOf('--command-id') + 1] === 'cmd-1');
  assert.ok(g.includes('--instance-id') && g[g.indexOf('--instance-id') + 1] === 'i-9');
  assert.ok(g.includes('--region') && !g.includes('--profile'));
});

// ── poll loop with a scripted execFn ─────────────────────────────────────────

// execFn that returns get-command-invocation JSON from a scripted status list;
// the last entry sticks. Records nothing — this is the poll policy in isolation.
function pollExec(statuses, extra = {}) {
  let i = 0;
  return async () => {
    const status = statuses[Math.min(i++, statuses.length - 1)];
    return { stdout: JSON.stringify({ Status: status, ResponseCode: status === 'Success' ? 0 : 1, StandardOutputContent: extra.stdout || '', StandardErrorContent: extra.stderr || '' }) };
  };
}

test('ssmPoll: reaches Success and returns the output', async () => {
  const seen = [];
  const r = await D.ssmPoll({ commandId: 'c', target: 'i-1' }, {
    execFn: pollExec(['Pending', 'InProgress', 'Success'], { stdout: '::verify http=200\n' }),
    pollMs: 1, prePollMs: 0, sleepFn: noSleep, onStatus: (s) => seen.push(s),
  });
  assert.strictEqual(r.status, 'Success');
  assert.strictEqual(r.responseCode, 0);
  assert.match(r.stdout, /::verify http=200/);
  assert.deepStrictEqual(seen, ['Pending', 'InProgress', 'Success']);   // one emit per change
});

test('ssmPoll: Failed returns the status + output tail (caller maps to SERVER)', async () => {
  const r = await D.ssmPoll({ commandId: 'c', target: 'i-1' }, {
    execFn: pollExec(['InProgress', 'Failed'], { stderr: 'npm-install-failed\n' }),
    pollMs: 1, prePollMs: 0, sleepFn: noSleep,
  });
  assert.strictEqual(r.status, 'Failed');
  assert.match(r.stderr, /npm-install-failed/);
});

test('ssmPoll: budget lapses → synthetic TimedOut (no infinite poll)', async () => {
  const r = await D.ssmPoll({ commandId: 'c', target: 'i-1' }, {
    execFn: pollExec(['InProgress']),   // never terminal
    pollMs: 1, prePollMs: 0, sleepFn: noSleep, timeoutMs: 5,
  });
  assert.strictEqual(r.status, 'TimedOut');
});

test('ssmPoll: tolerates InvocationDoesNotExist right after send, then succeeds', async () => {
  let i = 0;
  const execFn = async () => {
    if (i++ === 0) { const e = new Error('An error occurred (InvocationDoesNotExist)'); e.stderr = 'InvocationDoesNotExist'; throw e; }
    return { stdout: JSON.stringify({ Status: 'Success', ResponseCode: 0, StandardOutputContent: '::verify http=200' }) };
  };
  const r = await D.ssmPoll({ commandId: 'c', target: 'i-1' }, { execFn, pollMs: 1, prePollMs: 0, sleepFn: noSleep, timeoutMs: 2000 });
  assert.strictEqual(r.status, 'Success');
});

test('ssmPoll: pseudo-streams fresh ^:: markers once each as partial output grows', async () => {
  // Partial StandardOutputContent grows across ticks (a prefix that only extends),
  // then the final superset arrives with Success. Each marker fires exactly once.
  const frames = [
    { Status: 'InProgress', StandardOutputContent: '::step prereqs\n::ok prereqs\n' },
    { Status: 'InProgress', StandardOutputContent: '::step prereqs\n::ok prereqs\n::step user\n::ok user\n' },
    { Status: 'Success', ResponseCode: 0, StandardOutputContent: '::step prereqs\n::ok prereqs\n::step user\n::ok user\n::verify http=200\n::done\n' },
  ];
  let i = 0;
  const execFn = async () => ({ stdout: JSON.stringify(frames[Math.min(i++, frames.length - 1)]) });
  const markers = [];
  const r = await D.ssmPoll({ commandId: 'c', target: 'i-1' }, {
    execFn, pollMs: 1, prePollMs: 0, sleepFn: noSleep, onMarker: (l) => markers.push(l),
  });
  assert.strictEqual(r.status, 'Success');
  // every marker rendered exactly once, in order, final superset adds no dup.
  assert.deepStrictEqual(markers, ['::step prereqs', '::ok prereqs', '::step user', '::ok user', '::verify http=200', '::done']);
  assert.strictEqual(r.markersStreamed, markers.length);
});

test('ssmMarkerLines: keeps only ^:: lines, and only newline-terminated ones', () => {
  assert.deepStrictEqual(D.ssmMarkerLines('noise\n::step a\nmore\n::ok a\n'), ['::step a', '::ok a']);
  assert.deepStrictEqual(D.ssmMarkerLines(''), []);
  // a partial trailing marker (no newline yet) is held back until its newline.
  assert.deepStrictEqual(D.ssmMarkerLines('::step a\n::ok pr'), ['::step a']);
  assert.deepStrictEqual(D.ssmMarkerLines('::step a\n::ok prereqs\n'), ['::step a', '::ok prereqs']);
});

test('ssmPoll: a marker caught mid-echo is not fired until its newline arrives', async () => {
  // tick 1 ends mid-line (`::ok prer`); tick 2 completes it + adds more. The
  // truncated fragment must NEVER fire, and the completed line fires exactly once.
  const frames = [
    { Status: 'InProgress', StandardOutputContent: '::step prereqs\n::ok prer' },
    { Status: 'Success', ResponseCode: 0, StandardOutputContent: '::step prereqs\n::ok prereqs\n::done\n' },
  ];
  let i = 0;
  const execFn = async () => ({ stdout: JSON.stringify(frames[Math.min(i++, frames.length - 1)]) });
  const markers = [];
  const r = await D.ssmPoll({ commandId: 'c', target: 'i-1' }, {
    execFn, pollMs: 1, prePollMs: 0, sleepFn: noSleep, onMarker: (l) => markers.push(l),
  });
  assert.strictEqual(r.status, 'Success');
  assert.deepStrictEqual(markers, ['::step prereqs', '::ok prereqs', '::done']);
  assert.ok(!markers.includes('::ok prer'), 'the truncated fragment never fired');
});

// ── send-side retry (registration race) ──────────────────────────────────────

test('ssmSendCommand: retries on eventually-consistent InvalidInstanceId, then succeeds', async () => {
  let i = 0;
  const execFn = async (cmd, argv) => {
    if (argv.join(' ').includes('send-command')) {
      if (i++ < 2) { const e = new Error('boom'); e.stderr = 'An error occurred (InvalidInstanceId) when calling the SendCommand operation'; throw e; }
      return { stdout: 'cmd-final\n' };
    }
    throw new Error('unexpected');
  };
  const id = await D.ssmSendCommand({ target: 'i-1', script: 'x' }, { execFn, retryMs: 1, sleepFn: noSleep });
  assert.strictEqual(id, 'cmd-final');
  assert.strictEqual(i, 3);   // two failures + one success
});

test('ssmSendCommand: a non-transient error is not retried', async () => {
  let i = 0;
  const execFn = async () => { i++; const e = new Error('nope'); e.stderr = 'AccessDeniedException'; throw e; };
  await assert.rejects(() => D.ssmSendCommand({ target: 'i-1', script: 'x' }, { execFn, retryMs: 1, sleepFn: noSleep }),
    (e) => e.exitCode === EXIT.SERVER && /AccessDeniedException/.test(e.message));
  assert.strictEqual(i, 1);   // no retry
});

// ── preflight ────────────────────────────────────────────────────────────────

test('ssmPreflight: online instance resolves; offline + not-registered → CONNECT + hint', async () => {
  const online = async () => ({ stdout: JSON.stringify({ InstanceInformationList: [{ InstanceId: 'i-1', PingStatus: 'Online', PlatformName: 'Amazon Linux' }] }) });
  const info = await D.ssmPreflight({ target: 'i-1' }, { execFn: online });
  assert.strictEqual(info.PingStatus, 'Online');

  const empty = async () => ({ stdout: JSON.stringify({ InstanceInformationList: [] }) });
  await assert.rejects(() => D.ssmPreflight({ target: 'i-1' }, { execFn: empty }),
    (e) => e.exitCode === EXIT.CONNECT && /not registered with SSM/.test(e.message) && /AmazonSSMManagedInstanceCore/.test(e.message));

  const offline = async () => ({ stdout: JSON.stringify({ InstanceInformationList: [{ InstanceId: 'i-1', PingStatus: 'ConnectionLost' }] }) });
  await assert.rejects(() => D.ssmPreflight({ target: 'i-1' }, { execFn: offline }),
    (e) => e.exitCode === EXIT.CONNECT && /ConnectionLost/.test(e.message));
});

test('runAws: aws ENOENT → CONNECT with the install hint', async () => {
  const enoent = async () => { const e = new Error('spawn aws ENOENT'); e.code = 'ENOENT'; throw e; };
  await assert.rejects(() => D.ssmPreflight({ target: 'i-1' }, { execFn: enoent }),
    (e) => e.exitCode === EXIT.CONNECT && /aws CLI not found/.test(e.message));
});

// ── full verb through main.run ───────────────────────────────────────────────

// A scripted aws execFn: dispatches by subcommand. describe → online; send →
// a command id; get-command-invocation → Success with the wrapper's marker trail.
const SSM_TRAIL = '::step prereqs\n::ok prereqs\n::step user\n::ok user\n::step install\n::ok install\n::step token\n::ok token\n::step verify\n::verify http=200\n::ok verify\n::done\n';
function fakeAws(rec = {}) {
  return async (cmd, argv) => {
    rec.calls = rec.calls || [];
    rec.calls.push(argv);
    const j = argv.join(' ');
    if (j.includes('describe-instance-information')) {
      return { stdout: JSON.stringify({ InstanceInformationList: [{ InstanceId: 'i-1', PingStatus: 'Online', PlatformName: 'Amazon Linux' }] }) };
    }
    if (j.includes('send-command')) {
      rec.parametersFile = argv[argv.indexOf('--parameters') + 1].replace(/^file:\/\//, '');
      rec.sentScript = JSON.parse(fs.readFileSync(rec.parametersFile, 'utf8')).commands[0];
      return { stdout: 'cmd-abc123\n' };
    }
    if (j.includes('get-command-invocation')) {
      return { stdout: JSON.stringify({ Status: 'Success', ResponseCode: 0, StandardOutputContent: SSM_TRAIL, StandardErrorContent: '' }) };
    }
    throw new Error('unexpected aws call: ' + j);
  };
}

const noSsh = async () => { throw new Error('no ssh in this test'); };

async function cli(argv, io = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s),
    env: {},
    sleepFn: noSleep,   // no-op the 2s pre-poll + retry backoff in tests
    sshRunFn: noSsh, sshReadFile: noSsh,
    contextsFile: io.contextsFile || tmpCtxFile(),
    ...io,
  });
  return { code, stdout, stderr };
}
function tmpCtxFile() { return path.join(mkTmpRoot('clodexctl-ssm-'), 'contexts.json'); }

test('deploy ssm --no-wirescope: the sent wrapper embeds CLODEX_NO_WIRESCOPE=1; absent without the flag', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--no-wirescope', '--no-ctx'], {
    execFn: fakeAws(rec),
    probeSsm: async () => ({ app: 'clodex', host: 'mybox' }),
  });
  assert.strictEqual(code, 0);
  assert.match(rec.sentScript, /CLODEX_NO_WIRESCOPE='1'/);
  const rec2 = {};
  await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--no-ctx'], {
    execFn: fakeAws(rec2),
    probeSsm: async () => ({ app: 'clodex', host: 'mybox' }),
  });
  assert.doesNotMatch(rec2.sentScript, /CLODEX_NO_WIRESCOPE='1'/);
});

test('buildSsmScript: wirescopeOn rides the embedded preamble as CLODEX_NO_WIRESCOPE=0; neither adds no export', () => {
  const base = { port: 7900, token: 't', repo: 'https://x/y', branch: 'm' };
  const exportLine = (script) => script.split('\n').filter((l) => l.startsWith("export PORT='7900'"));
  assert.deepStrictEqual(exportLine(D.buildSsmScript({ ...base, wirescopeOn: true })),
    ["export PORT='7900' REPO_URL='https://x/y' BRANCH='m' CLODEX_NO_WIRESCOPE='0'"]);
  assert.deepStrictEqual(exportLine(D.buildSsmScript(base)),
    ["export PORT='7900' REPO_URL='https://x/y' BRANCH='m'"]);
});

test('deploy ssm --wirescope: the sent wrapper embeds CLODEX_NO_WIRESCOPE=0, and the dry run names it', async () => {
  const rec = {};
  const { code, stderr } = await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--wirescope', '--no-ctx'], {
    execFn: fakeAws(rec),
    probeSsm: async () => ({ app: 'clodex', host: 'mybox' }),
  });
  assert.strictEqual(code, 0, stderr);
  assert.match(rec.sentScript, /^export PORT=.* CLODEX_NO_WIRESCOPE='0'$/m);
  const plan = await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--wirescope', '--no-ctx', '--dry-run']);
  assert.match(plan.stdout, /^ {2}wirescope {2}asked for with --wirescope \(CLODEX_NO_WIRESCOPE=0 to the installer\)$/m);
});

test('deploy ssm --wirescope --no-wirescope: refused with exit 2 naming both flags, and nothing is sent', async () => {
  const rec = { calls: [] };
  const io = { execFn: fakeAws(rec), probeSsm: async () => ({ app: 'clodex', host: 'mybox' }) };
  const both = await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--wirescope', '--no-wirescope', '--no-ctx'], io);
  assert.deepStrictEqual([both.code, rec.calls], [2, []]);
  assert.ok(both.stderr.includes('--wirescope and --no-wirescope are opposites; give one of them'), both.stderr);
  const one = await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--no-wirescope', '--no-ctx'], io);
  assert.strictEqual(one.code, 0);
  assert.ok(rec.calls.some((argv) => argv.includes('send-command')), 'control: the recorder sees the run without the conflict');
});

test('deploy ssm happy path: preflight→send→poll→verify→ctx (ssm kind + token) saved', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  let verifiedWith = null;
  const { code, stdout } = await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--region', 'us-west-2', '--profile', 'p'], {
    execFn: fakeAws(rec),
    probeSsm: async (entry, token) => { verifiedWith = { entry, token }; return { app: 'clodex', host: 'mybox', version: '9.9.9', caps: [] }; },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /instance i-1 online/);
  assert.match(stdout, /SSM command cmd-abc123/);
  // the relayed marker trail renders as a step list (pseudo-streamed).
  assert.match(stdout, /→ prereqs …/);
  assert.match(stdout, /install ok/);
  assert.match(stdout, /verified — clodex host=mybox version=9\.9\.9/);
  assert.match(stdout, /context "mybox" saved/);
  // The verify used the typed ssm entry + the minted token.
  assert.deepStrictEqual(verifiedWith.entry.ssm, { target: 'i-1', region: 'us-west-2', profile: 'p' });
  assert.match(verifiedWith.token, /^[0-9a-f]{48}$/);
  // The token that was sent to the box (in the drop-in) matches the one saved + verified.
  assert.ok(rec.sentScript.includes(`Environment=CLODEX_REMOTE_TOKEN=${verifiedWith.token}`));
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  // deploy (t54): flavor + the SSM identity. It mirrors the ssm transport for
  // THIS flavor only — fargate's ssm transport names an ECS task while its
  // deploy identity is a CF stack, so a consumer reads `deploy`, not the kind.
  assert.deepStrictEqual(saved.contexts.mybox, {
    ssm: { target: 'i-1', region: 'us-west-2', profile: 'p' }, webPort: 7901, token: verifiedWith.token,
    deploy: { flavor: 'ssm', target: 'i-1', region: 'us-west-2', profile: 'p' },
  });
  assert.strictEqual(saved.current, 'mybox');
});

test('deploy ssm --claude-token-file: OAuth token delivered over the WIRE, NEVER in the SSM send-command params', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const dir = mkTmpRoot('clodexctl-tok-');
  const tf = path.join(dir, 'tok'); fs.writeFileSync(tf, 'sk-oauth-secret\n');
  let delivered = null;
  const { code, stdout } = await cli(['deploy', 'node', 'mybox', '--ssm', 'i-1', '--claude-token-file', tf], {
    execFn: fakeAws(rec),
    probeSsm: async () => ({ app: 'clodex', host: 'mybox', version: '9', caps: [] }),
    deliverToken: async (entry, wireToken, oauth) => { delivered = { entry, wireToken, oauth }; return { ok: true }; },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  // Delivery happened over the wire with the typed ssm entry + minted WIRE token.
  assert.strictEqual(delivered.oauth, 'sk-oauth-secret');
  assert.deepStrictEqual(delivered.entry.ssm, { target: 'i-1' });
  assert.match(delivered.wireToken, /^[0-9a-f]{48}$/);
  // CRITICAL: the OAuth token VALUE is NOWHERE in the SSM send-command wrapper
  // (CloudTrail). (The embedded ssh-flavor installer references the CLODEX_CLAUDE_TOKEN
  // env VAR by name for its own drop-in guard — that's a name, never the secret; the
  // ssm flavor leaves it unset so that branch is inert, and the value never rides SSM.)
  assert.ok(!rec.sentScript.includes('sk-oauth-secret'), 'OAuth token must never ride SSM params');
  // Nor in stdout / the deploy trail.
  assert.doesNotMatch(stdout, /sk-oauth-secret/);
  assert.match(stdout, /claude token sent over the wire .*verify with a claude spawn/);
});

test('deploy ssm --claude-token-file --dry-run: token noted by presence only, absent from wrapper', async () => {
  const dir = mkTmpRoot('clodexctl-tok-');
  const tf = path.join(dir, 'tok'); fs.writeFileSync(tf, 'sk-drysecret\n');
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--claude-token-file', tf, '--dry-run'], {
    execFn: async () => ({ stdout: '{}' }), probeSsm: async () => ({}),
    deliverToken: async () => { throw new Error('should not deliver on dry-run'); },
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /claude.*delivered over the wire post-verify, NOT via SSM params/);
  assert.doesNotMatch(stdout, /sk-drysecret/);
});

test('deploy ssm --claude-token-file: a bad token file fails fast BEFORE any aws call', async () => {
  const dir = mkTmpRoot('clodexctl-tok-');
  const tf = path.join(dir, 'empty'); fs.writeFileSync(tf, '\n');
  let awsCalled = false;
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--claude-token-file', tf], {
    execFn: async () => { awsCalled = true; return { stdout: '{}' }; },
    probeSsm: async () => ({}), deliverToken: async () => ({ ok: true }),
  });
  assert.strictEqual(code, 2);   // EXIT.USAGE
  assert.match(stderr, /no token/);
  assert.strictEqual(awsCalled, false);
});

test('deliverClaudeToken: wire dance — bash session, control acquire, drop-in typed, engine polled back', async () => {
  // A fake wire: a WireClient hits transport.js → we stub openTransport by
  // pointing at a local http server that records the calls.
  const http = require('node:http');
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null, auth: req.headers['authorization'] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/resources') return res.end(JSON.stringify(RESOURCES_DOC));
      if (req.method === 'POST' && /^\/api\/sessions\/[^/]+\/control$/.test(req.url)) return res.end(JSON.stringify({ ok: true, token: 'ctrl-1' }));
      if (req.url === '/api/peer/hello') return res.end(JSON.stringify({ ok: true, app: 'clodex' }));
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const entry = { url: `http://127.0.0.1:${port}` };
  const r = await D.deliverClaudeToken(entry, 'wire-tok', 'sk-oauth-9', { pollMs: 1, sleepFn: async () => {} });
  assert.strictEqual(r.ok, true);
  server.close();
  // The wire carried: create bash session, acquire control, input the drop-in, then hello.
  const create = seen.find((s) => s.method === 'POST' && s.url === '/api/sessions');
  assert.strictEqual(create.body.type, 'bash');
  assert.match(create.body.name, /^clodex-token-/);
  assert.strictEqual(create.auth, 'Bearer wire-tok');
  const input = seen.find((s) => s.method === 'POST' && /^\/api\/sessions\/[^/]+\/input$/.test(s.url));
  assert.strictEqual(input.body.token, 'ctrl-1');
  assert.match(input.body.data, /systemctl --user restart clodex\.service/);
  // The OAuth token rides a shell-var assignment in the typed script (not argv).
  assert.match(input.body.data, /CLODEX_CLAUDE_TOKEN='sk-oauth-9'/);
  assert.ok(seen.some((s) => s.url === '/api/peer/hello'), 'engine polled back after restart');
});

test('deliverClaudeToken deletes its throwaway session once the engine answers again', async () => {
  const http = require('node:http');
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.statusCode = 200; res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/resources') return res.end(JSON.stringify(RESOURCES_DOC));
      if (req.method === 'POST' && /^\/api\/sessions\/[^/]+\/control$/.test(req.url)) return res.end(JSON.stringify({ ok: true, token: 'ctrl-1' }));
      if (req.url === '/api/peer/hello') {
        if (seen.some((s) => /\/input$/.test(s.url)) && helloDown-- > 0) { res.statusCode = 503; return res.end(JSON.stringify({ ok: false, error: 'restarting' })); }
        return res.end(JSON.stringify({ ok: true, app: 'clodex' }));
      }
      res.end(JSON.stringify({ ok: true }));
    });
  });
  let helloDown = 1;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const entry = { url: `http://127.0.0.1:${server.address().port}` };
    await D.deliverClaudeToken(entry, 'wire-tok', 'sk-oauth-9', { pollMs: 1, sleepFn: async () => {} });
    const create = seen.find((s) => s.method === 'POST' && s.url === '/api/sessions');
    const helloAt = seen.map((s) => s.url).lastIndexOf('/api/peer/hello');
    const delAt = seen.findIndex((s) => s.method === 'DELETE' && s.url === '/api/sessions/' + create.body.name);
    assert.ok(delAt > helloAt && helloAt >= 0, 'the throwaway session is deleted after the engine answered');
    const input = seen.find((s) => /\/input$/.test(s.url));
    assert.match(input.body.data, /^unset HISTFILE\n/);
    seen.length = 0;
    helloDown = 0;
    await D.deliverClaudeToken(entry, 'wire-tok', 'sk-oauth-9', { pollMs: 1, sleepFn: async () => {} });
    assert.ok(!seen.some((s) => s.method === 'DELETE'), 'no evidence the engine restarted, so the session may still be running the script — it is left alone');
  } finally { server.close(); }
});

function bootIdServer(bootIds) {
  const http = require('node:http');
  const seen = [];
  let hellos = 0;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.statusCode = 200; res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/resources') return res.end(JSON.stringify(RESOURCES_DOC));
      if (req.method === 'POST' && /^\/api\/sessions\/[^/]+\/control$/.test(req.url)) return res.end(JSON.stringify({ ok: true, token: 'ctrl-1' }));
      if (req.url === '/api/peer/hello') {
        const bootId = bootIds[Math.min(hellos++, bootIds.length - 1)];
        if (bootId === 503) { res.statusCode = 503; return res.end(JSON.stringify({ ok: false, error: 'restarting' })); }
        return res.end(JSON.stringify({ ok: true, app: 'clodex', bootId }));
      }
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return { server, seen };
}

for (const row of [
  { name: 'a bootId change with no failed poll (the restart finished before the first poll) deletes the throwaway session', bootIds: ['b1', 'b2'], deletes: 1 },
  { name: 'an unchanged bootId keeps polling until it changes, then deletes the throwaway session', bootIds: ['b1', 'b1', 'b1', 'b2'], deletes: 1, hellos: 4 },
  { name: 'a failed poll between two unchanged bootIds does not delete; only the changed bootId does', bootIds: ['b1', 503, 'b1', 'b2'], deletes: 1, hellos: 4 },
]) {
  test(`deliverClaudeToken: ${row.name}`, async () => {
    const { server, seen } = bootIdServer(row.bootIds);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const entry = { url: `http://127.0.0.1:${server.address().port}` };
      await D.deliverClaudeToken(entry, 'wire-tok', 'sk-oauth-9', { pollMs: 1, sleepFn: async () => {} });
      const urls = seen.map((s) => s.url);
      const createAt = seen.findIndex((s) => s.method === 'POST' && s.url === '/api/sessions');
      assert.ok(urls.indexOf('/api/peer/hello') >= 0 && urls.indexOf('/api/peer/hello') < createAt, 'the bootId hello goes out BEFORE the session create');
      const create = seen[createAt];
      const dels = seen.map((s, i) => ({ ...s, i })).filter((s) => s.method === 'DELETE');
      assert.strictEqual(dels.length, row.deletes);
      if (row.deletes) {
        assert.strictEqual(dels[0].url, '/api/sessions/' + create.body.name);
        assert.ok(dels[0].i > urls.lastIndexOf('/api/peer/hello'), 'the DELETE follows the last hello');
      }
      if (row.hellos) {
        const helloIdx = seen.map((s, i) => (s.url === '/api/peer/hello' ? i : -1)).filter((i) => i >= 0);
        assert.strictEqual(helloIdx.length, row.hellos, 'the loop stops at the first bootId change');
        assert.ok(dels[0].i > helloIdx[row.hellos - 1], 'the DELETE follows the hello that carried the new bootId');
      }
    } finally { server.close(); }
  });
}

test('deliverClaudeToken: a bootId that never changes times out naming the unchanged bootId and leaves the throwaway session in place', async () => {
  const { server, seen } = bootIdServer(['b1']);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const entry = { url: `http://127.0.0.1:${server.address().port}` };
    await assert.rejects(
      D.deliverClaudeToken(entry, 'wire-tok', 'sk-oauth-9', { timeoutMs: 0, pollMs: 1, sleepFn: async () => {} }),
      /never restarted within 0s \(bootId unchanged\)/,
    );
    assert.ok(!seen.some((s) => s.method === 'DELETE'), 'an unchanged bootId never deletes the session');
  } finally { server.close(); }
});

test('deliverClaudeToken: a 404 on the token-session DELETE (it raced the engine\'s restore) is retried exactly once after one pollMs sleep', async () => {
  const http = require('node:http');
  const seen = [];
  let helloDown = 1;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.statusCode = 200; res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/resources') return res.end(JSON.stringify(RESOURCES_DOC));
      if (req.method === 'POST' && /^\/api\/sessions\/[^/]+\/control$/.test(req.url)) return res.end(JSON.stringify({ ok: true, token: 'ctrl-1' }));
      if (req.url === '/api/peer/hello') {
        if (seen.some((s) => /\/input$/.test(s.url)) && helloDown-- > 0) { res.statusCode = 503; return res.end(JSON.stringify({ ok: false, error: 'restarting' })); }
        return res.end(JSON.stringify({ ok: true, app: 'clodex' }));
      }
      if (req.method === 'DELETE') { res.statusCode = 404; return res.end(JSON.stringify({ ok: false, error: 'no such session' })); }
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const entry = { url: `http://127.0.0.1:${server.address().port}` };
    const sleeps = [];
    const r = await D.deliverClaudeToken(entry, 'wire-tok', 'sk-oauth-9', { pollMs: 7, sleepFn: async (ms) => { sleeps.push({ ms, at: seen.length }); } });
    assert.strictEqual(r.ok, true);
    const create = seen.find((s) => s.method === 'POST' && s.url === '/api/sessions');
    const dels = seen.map((s, i) => ({ ...s, i })).filter((s) => s.method === 'DELETE');
    assert.deepStrictEqual(dels.map((d) => d.url), ['/api/sessions/' + create.body.name, '/api/sessions/' + create.body.name]);
    assert.ok(sleeps.some((z) => z.ms === 7 && z.at === dels[0].i + 1), 'one pollMs sleep between the 404 and the retry');
  } finally { server.close(); }
});

test('deliverClaudeToken: an old node fails with the D.5 upgrade line before any session is created', async () => {
  const http = require('node:http');
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url });
      if (req.url === '/api/resources') { res.writeHead(404); return res.end(JSON.stringify({ ok: false })); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/peer/hello') return res.end(JSON.stringify({ ok: true, host: 'oldbox', version: '5.69.0' }));
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await assert.rejects(
    () => D.deliverClaudeToken({ url: `http://127.0.0.1:${port}` }, 'wire-tok', 'sk-oauth-9', { pollMs: 1, sleepFn: async () => {}, ctxName: 'prod' }),
    (e) => e.exitCode === 1 && /node oldbox \(5\.69\.0\) does not serve sessions\/control post; run: clodexctl upgrade node prod/.test(e.message),
  );
  server.close();
  assert.ok(!seen.some((s) => /\/control$/.test(s.url)), 'the acquire went out anyway — the gate is not ahead of it');
  assert.ok(!seen.some((s) => s.method === 'POST' && s.url === '/api/sessions'),
    'a throwaway clodex-token- session was created on the box and then abandoned by the D.5 throw');
});

test('deploy ssm --port non-default: remotePort saved on the ssm entry + wrapper', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  let entrySeen = null;
  const { code } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--port', '8100'], {
    execFn: fakeAws(rec), probeSsm: async (e) => { entrySeen = e; return { app: 'clodex' }; }, contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(entrySeen.remotePort, 8100);
  assert.match(rec.sentScript, /export PORT='8100'/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.n.remotePort, 8100);
  assert.strictEqual(saved.contexts.n.ssm.target, 'i-1');
});

test('deploy ssm --branch/--repo: flow into the installer preamble', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--branch', 'dev', '--repo', 'https://example.com/fork', '--no-ctx'], {
    execFn: fakeAws(rec), probeSsm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.match(rec.sentScript, /BRANCH='dev'/);
  assert.match(rec.sentScript, /REPO_URL='https:\/\/example\.com\/fork'/);
});

test('deploy ssm --no-ctx: verifies but saves nothing', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--no-ctx'], {
    execFn: fakeAws({}), probeSsm: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /verified/);
  assert.doesNotMatch(stdout, /context .* saved/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy ssm: a Failed command relays the output tail → EXIT.SERVER, no verify/ctx', async () => {
  const contextsFile = tmpCtxFile();
  let verified = false;
  const execFn = async (cmd, argv) => {
    const j = argv.join(' ');
    if (j.includes('describe-instance-information')) return { stdout: JSON.stringify({ InstanceInformationList: [{ InstanceId: 'i-1', PingStatus: 'Online' }] }) };
    if (j.includes('send-command')) return { stdout: 'cmd-x\n' };
    if (j.includes('get-command-invocation')) return { stdout: JSON.stringify({ Status: 'Failed', ResponseCode: 1, StandardOutputContent: '::step install\n::fail install installer-rc=1\n', StandardErrorContent: 'npm-install-failed' }) };
    throw new Error('x');
  };
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], {
    execFn, probeSsm: async () => { verified = true; return {}; }, contextsFile,
  });
  assert.strictEqual(code, EXIT.SERVER);
  assert.match(stdout + stderr, /npm-install-failed/);
  assert.match(stderr, /remote install failed on i-1/);
  assert.strictEqual(verified, false);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy ssm: a Cancelled command → EXIT.SERVER with the distinct message', async () => {
  const execFn = async (cmd, argv) => {
    const j = argv.join(' ');
    if (j.includes('describe-instance-information')) return { stdout: JSON.stringify({ InstanceInformationList: [{ InstanceId: 'i-1', PingStatus: 'Online' }] }) };
    if (j.includes('send-command')) return { stdout: 'cmd-c\n' };
    if (j.includes('get-command-invocation')) return { stdout: JSON.stringify({ Status: 'Cancelled', ResponseCode: null, StandardOutputContent: '', StandardErrorContent: '' }) };
    throw new Error('x');
  };
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--no-ctx'], {
    execFn, probeSsm: async () => { throw new Error('should not verify'); },
  });
  assert.strictEqual(code, EXIT.SERVER);
  assert.match(stderr, /cancelled on i-1/);
});

test('deploy ssm: preflight offline → EXIT.CONNECT, nothing sent', async () => {
  const rec = { calls: [] };
  const execFn = async (cmd, argv) => {
    rec.calls.push(argv.join(' '));
    return { stdout: JSON.stringify({ InstanceInformationList: [] }) };   // not registered
  };
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--ssm', 'i-ghost'], {
    execFn, probeSsm: async () => { throw new Error('should not verify'); },
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stderr, /not registered with SSM/);
  assert.ok(!rec.calls.some((c) => c.includes('send-command')), 'never sent a command');
});

test('deploy node --ssm: the instance value is required', async () => {
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--ssm', '--no-ctx'], { execFn: async () => ({ stdout: '{}' }) });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /--ssm needs a value/);
});

test('deploy ssm: bad node name → usage error, no aws call', async () => {
  let ran = false;
  const { code, stderr } = await cli(['deploy', 'node', 'bad name!', '--ssm', 'i-1'], {
    execFn: async () => { ran = true; return { stdout: '{}' }; },
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /bad node name/);
  assert.strictEqual(ran, false);
});

test('deploy ssm: --branch/--repo with a heredoc-delimiter newline is rejected (EXIT.USAGE, no send)', async () => {
  // The worked exploit: a newline + a line equal to the heredoc terminator would
  // end the install heredoc early and run the trailing payload as ROOT. Validation
  // must reject it before anything is sent.
  const evil = 'x\nCLODEX_EOF_0000000000000000\nid > /tmp/pwned\n:';
  for (const flag of ['--branch', '--repo']) {
    let ran = false;
    const { code, stderr } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', flag, evil], {
      execFn: async () => { ran = true; return { stdout: '{}' }; },
      probeSsm: async () => { throw new Error('should not verify'); },
    });
    assert.strictEqual(code, EXIT.USAGE, `${flag} newline → USAGE`);
    assert.match(stderr, new RegExp(`bad \\${flag}`));
    assert.strictEqual(ran, false, 'no aws call for a rejected value');
  }
});

test('deploy ssm --dry-run: a newline-injected --branch never renders an executable payload', async () => {
  // Even if validation were bypassed, --dry-run must not print a wrapper whose
  // injected payload is a live line. Validation rejects it first (USAGE), so the
  // payload string never reaches stdout at all.
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--branch', 'x\nid > /tmp/pwned', '--dry-run'], {
    execFn: async () => ({ stdout: '{}' }), probeSsm: async () => ({}),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.doesNotMatch(stdout, /id > \/tmp\/pwned/);
});

test('deploy ssm --dry-run: composes argv + wrapper, runs nothing, token is a placeholder', async () => {
  let ran = false;
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--region', 'us-west-2', '--dry-run'], {
    execFn: async () => { ran = true; return { stdout: '{}' }; },
    probeSsm: async () => { throw new Error('should not verify'); },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(ran, false);
  assert.match(stdout, /dry-run — would deploy "n" to i-1 over SSM \(OS flavor\)/);
  assert.match(stdout, /sudo -iu clodex/);
  assert.match(stdout, /useradd -m clodex/);
  assert.match(stdout, /<minted-token>/);
  // The real (hex) token must NOT appear — only the placeholder.
  assert.doesNotMatch(stdout, /CLODEX_REMOTE_TOKEN=[0-9a-f]{48}/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy ssm --json: NDJSON preflight/command/marker/verify/context, no token leak', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '-o', 'json'], {
    execFn: fakeAws({}), probeSsm: async () => ({ app: 'clodex', host: 'n', version: '1.0', caps: [] }), contextsFile,
  });
  assert.strictEqual(code, 0);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(objs.some((o) => o.type === 'preflight' && o.ok));
  assert.ok(objs.some((o) => o.type === 'command' && o.commandId === 'cmd-abc123'));
  // marker trail surfaces as parsed events (one per ^:: line).
  assert.ok(objs.some((o) => o.type === 'step' && o.name === 'prereqs'));
  assert.ok(objs.some((o) => o.type === 'verify' && o.ok && o.host === 'n'));
  const ctxAt = objs.findIndex((o) => o.type === 'context');
  assert.deepStrictEqual(objs[ctxAt], { type: 'context', action: 'added', name: 'n', webPort: 7901 });
  assert.ok(ctxAt < objs.findIndex((o) => o.type === 'verify'), 'the context is saved before the verify');
  // No object carries the minted token.
  assert.doesNotMatch(stdout, /[0-9a-f]{48}/);
});

test('deploy ssm: a ctx collision refuses before any remote action unless --force', async () => {
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { n: { url: 'http://old' } } }));
  const rec = {};
  const skip = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], { execFn: fakeAws(rec), probeSsm: async () => ({ app: 'clodex' }), contextsFile });
  assert.strictEqual(skip.code, EXIT.USAGE);
  assert.match(skip.stderr, /already exists/);
  assert.strictEqual((rec.calls || []).length, 0, 'no aws call before the refusal');
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n.url, 'http://old');
  const force = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--force'], { execFn: fakeAws({}), probeSsm: async () => ({ app: 'clodex' }), contextsFile });
  assert.strictEqual(force.code, 0);
  assert.match(force.stdout, /context "n" updated/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n;
  assert.deepStrictEqual(saved.ssm, { target: 'i-1' });
  assert.match(saved.token, /^[0-9a-f]{48}$/);
});

// ── dispatch: --ssm routes to the ssm flavor; a node NAMED ssm is fine ───────

test('deploy node --ssm routes to the ssm flavor', async () => {
  // A bad node name reaches the ssm verb's validator (proves routing).
  const { code, stderr } = await cli(['deploy', 'node', 'bad name!', '--ssm', 'i-1'], { execFn: async () => ({ stdout: '{}' }) });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /bad node name/);
});

test('a node literally NAMED ssm still routes on the flag, not the name', async () => {
  // 'ssm' is the node name here; --ssh picks the flavor, so the ssh verb runs —
  // stub spawnFn so no real ssh runs; a spawn error surfaces as CONNECT, proving
  // it reached the ssh flavor rather than the ssm one.
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { ssm: { ssh: 'user@box' } } }));
  const { code } = await cli(['deploy', 'node', 'ssm', '--ssh', 'user@box'], {
    contextsFile,
    spawnFn: () => { const e = new Error('spawn ssh ENOENT'); e.code = 'ENOENT'; throw e; },
  });
  assert.strictEqual(code, EXIT.CONNECT);   // ssh flavor's "could not start ssh"
});

test('deploy ssm re-run without --force never leaves the saved ctx holding a token the box no longer accepts', async () => {
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'n', contexts: { n: { ssm: { target: 'i-1' }, token: 'a'.repeat(48), deploy: { flavor: 'ssm', target: 'i-1' } } } }));
  const rec = {};
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], { execFn: fakeAws(rec), probeSsm: async () => ({ app: 'clodex' }), contextsFile });
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n;
  const sent = /CLODEX_REMOTE_TOKEN=(\w+)/.exec(rec.sentScript || '');
  if (sent) assert.strictEqual(saved.token, sent[1], 'the box was re-tokened, so the ctx must carry the new token');
  else {
    assert.notStrictEqual(r.code, 0);
    assert.ok(!(rec.calls || []).some((a) => a.includes('send-command')), 'no send-command on a refusal');
  }
});

test('deploy refuses a contexts file that fails to parse', async () => {
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  const bytes = '{"current":"a","contexts":{"a":{"url":"http://x","token":"t"}';
  fs.writeFileSync(contextsFile, bytes);
  const rec = {};
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], { execFn: fakeAws(rec), probeSsm: async () => ({ app: 'clodex' }), contextsFile });
  assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), bytes);
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /contexts file/);
  assert.strictEqual((rec.calls || []).length, 0, 'refused before any remote action');
});

test('deploy ssm saves into the contexts file as it is at save time, not the copy read before the deploy', async () => {
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'x', contexts: { x: { url: 'http://x' } } }));
  const aws = fakeAws({});
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], {
    contextsFile,
    execFn: async (cmd, argv) => {
      if (argv.join(' ').includes('get-command-invocation')) {
        fs.writeFileSync(contextsFile, JSON.stringify({ current: 'b', contexts: { x: { url: 'http://x' }, b: { url: 'http://b', token: 'tb' } } }));
      }
      return aws(cmd, argv);
    },
    probeSsm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(r.code, 0, r.stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.contexts).sort(), ['b', 'n', 'x']);
  assert.strictEqual(saved.contexts.b.token, 'tb');
  assert.strictEqual(saved.current, 'b');
});

test('deploy ssm: a verify failure keeps the context saved with the NEW token and points at describe --test (t2041)', async () => {
  const contextsFile = tmpCtxFile();
  const rec = {};
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], {
    execFn: fakeAws(rec), contextsFile,
    probeSsm: async () => { throw new Error('tunnel hiccup'); },
  });
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.match(r.stderr, /tunnel hiccup — the context was saved; debug with: clodexctl describe node n --test --verbose/);
  const sent = /CLODEX_REMOTE_TOKEN=(\w+)/.exec(rec.sentScript)[1];
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n, {
    ssm: { target: 'i-1' }, webPort: 7901, token: sent, deploy: { flavor: 'ssm', target: 'i-1' },
  });
});

test('deploy ssm: a Claude-token delivery failure keeps the context saved with the NEW token (t2041)', async () => {
  const contextsFile = tmpCtxFile();
  const tf = path.join(mkTmpRoot('clodexctl-tok-'), 'tok'); fs.writeFileSync(tf, 'sk-oauth\n');
  const rec = {};
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '--claude-token-file', tf], {
    execFn: fakeAws(rec), contextsFile,
    probeSsm: async () => ({ app: 'clodex' }),
    deliverToken: async () => { throw new Error('delivery broke'); },
  });
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.match(r.stderr, /delivery broke — the context was saved; debug with: clodexctl describe node n --test --verbose/);
  const sent = /CLODEX_REMOTE_TOKEN=(\w+)/.exec(rec.sentScript)[1];
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n.token, sent);
});

test('deploy ssm: a successful deploy saves the contexts file exactly once (t2041)', async (t) => {
  const contexts = require('../src/contexts');
  const orig = contexts.save;
  let saves = 0;
  t.mock.method(contexts, 'save', (...a) => { saves++; return orig(...a); });
  const contextsFile = tmpCtxFile();
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], {
    execFn: fakeAws({}), contextsFile, probeSsm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(saves, 1);
  assert.strictEqual(r.stdout.match(/context "n" saved/g).length, 1);
});

function timedOutAws(rec, stdout) {
  const aws = fakeAws(rec);
  return async (cmd, argv) => {
    if (argv.join(' ').includes('get-command-invocation')) {
      return { stdout: JSON.stringify({ Status: 'TimedOut', ResponseCode: -1, StandardOutputContent: stdout, StandardErrorContent: '' }) };
    }
    return aws(cmd, argv);
  };
}

test('deploy ssm: a TimedOut poll after the ::ok token marker keeps the context saved with the NEW token', async () => {
  const contextsFile = tmpCtxFile();
  const rec = {};
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], {
    execFn: timedOutAws(rec, '::step install\n::ok install\n::step token\n::ok token\n::step verify\n'), contextsFile,
    probeSsm: async () => { throw new Error('probe must not run'); },
  });
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.match(r.stderr, /timed out on i-1 after 10min — the box is on the new token and the context was saved; verify with `clodexctl describe node n --test`/);
  const sent = /CLODEX_REMOTE_TOKEN=(\w+)/.exec(rec.sentScript)[1];
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n, {
    ssm: { target: 'i-1' }, webPort: 7901, token: sent, deploy: { flavor: 'ssm', target: 'i-1' },
  });
});

test('deploy ssm: -o json, a TimedOut poll after the ::ok token marker reports tokenSaved true', async () => {
  const contextsFile = tmpCtxFile();
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '-o', 'json'], {
    execFn: timedOutAws({}, '::step install\n::ok install\n::step token\n::ok token\n::step verify\n'), contextsFile,
  });
  assert.strictEqual(r.code, EXIT.SERVER);
  const err = r.stdout.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'error');
  assert.strictEqual(err.tokenSaved, true);
  assert.strictEqual(err.status, 'TimedOut');
});

test('deploy ssm: a context save that fails at the ::ok token marker says the box is already on the new token', async (t) => {
  const contexts = require('../src/contexts');
  t.mock.method(contexts, 'save', () => { throw new Error('EACCES: permission denied'); });
  const contextsFile = tmpCtxFile();
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], {
    execFn: timedOutAws({}, '::step install\n::ok install\n::step token\n::ok token\n::step verify\n'), contextsFile,
  });
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.match(r.stderr, /EACCES: permission denied — the box is already on the new token, but context "n" was not saved; re-run with --force to rotate/);
  assert.doesNotMatch(r.stderr, /context was saved/);
});

test('deploy ssm: a TimedOut poll before the ::ok token marker saves nothing and points at --force', async () => {
  const contextsFile = tmpCtxFile();
  const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1', '-o', 'json'], {
    execFn: timedOutAws({}, '::step install\n'), contextsFile,
  });
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.match(r.stderr, /the box may still switch to a token this context does not hold; re-run with --force to rotate/);
  const err = r.stdout.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'error');
  assert.strictEqual(err.tokenSaved, false);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

async function withTmpdir(dir, fn) {
  const before = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  try { return await fn(dir); } finally {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
  }
}
const sendDirs = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('clodexctl-sendcmd-'));
const namedFile = (argv) => argv[argv.indexOf('--parameters') + 1].replace(/^file:\/\//, '');
const notReady = () => { const e = new Error('boom'); e.stderr = 'An error occurred (InvalidInstanceId) when calling the SendCommand operation'; return e; };
const SEND = { target: 'i-1', script: 'echo tok-made-up-1' };

test('ssmSendParametersText: ASCII only, and parses back to the same script', () => {
  const script = 'a \u2014 b \u2192 c \u2026 d \u{1F600} "q" back\\slash\nend';
  const text = D.ssmSendParametersText(script);
  assert.match(text, /^[\x20-\x7e]*$/);
  assert.strictEqual(JSON.parse(text).commands[0], script);
});

test('ssmSendCommand: the parameters travel as a private file that is removed afterwards', async () => {
  await withTmpdir(mkTmpRoot('clodexctl-ssm-'), async (tmp) => {
    let seen = null;
    const execFn = async (cmd, argv) => {
      const file = namedFile(argv);
      seen = {
        file, argv,
        dirMode: fs.statSync(path.dirname(file)).mode & 0o777,
        fileMode: fs.statSync(file).mode & 0o777,
        body: JSON.parse(fs.readFileSync(file, 'utf8')),
      };
      return { stdout: 'cmd-1\n' };
    };
    assert.strictEqual(await D.ssmSendCommand(SEND, { execFn, sleepFn: noSleep }), 'cmd-1');
    assert.strictEqual(path.dirname(path.dirname(seen.file)), tmp);
    assert.ok(path.basename(path.dirname(seen.file)).startsWith('clodexctl-sendcmd-'));
    assert.strictEqual(seen.dirMode, 0o700);
    assert.strictEqual(seen.fileMode, 0o600);
    assert.deepStrictEqual(seen.body, { commands: ['echo tok-made-up-1'], executionTimeout: ['600'] });
    assert.ok(!seen.argv.some((a) => a.includes('tok-made-up-1')));
    assert.ok(!fs.existsSync(seen.file));
    assert.deepStrictEqual(sendDirs(tmp), []);
  });
});

test('ssmSendCommand: every retry names the one file, removed at the end', async () => {
  await withTmpdir(mkTmpRoot('clodexctl-ssm-'), async () => {
    const seen = [];
    const execFn = async (cmd, argv) => {
      const file = namedFile(argv);
      seen.push({ file, text: fs.readFileSync(file, 'utf8') });
      if (seen.length < 3) throw notReady();
      return { stdout: 'cmd-1\n' };
    };
    await D.ssmSendCommand(SEND, { execFn, sleepFn: noSleep });
    assert.strictEqual(seen.length, 3);
    assert.strictEqual(new Set(seen.map((s) => s.file)).size, 1);
    assert.strictEqual(new Set(seen.map((s) => s.text)).size, 1);
    assert.ok(!fs.existsSync(seen[0].file));
  });
});

const SEND_FAILURES = [
  ['a non-transient error', {}, () => { const e = new Error('nope'); e.stderr = 'AccessDeniedException'; throw e; }],
  ['retries used up', { retries: 1 }, () => { throw notReady(); }],
  ['an empty stdout', {}, () => ({ stdout: '' })],
];
for (const [label, opts, outcome] of SEND_FAILURES) {
  test(`ssmSendCommand: the parameters file is removed after ${label}`, async () => {
    await withTmpdir(mkTmpRoot('clodexctl-ssm-'), async () => {
      let file = null;
      let existed = false;
      const execFn = async (cmd, argv) => { file = namedFile(argv); existed = fs.existsSync(file); return outcome(); };
      await assert.rejects(D.ssmSendCommand(SEND, { execFn, sleepFn: noSleep, ...opts }), (e) => {
        assert.ok(!e.message.includes('clodexctl-sendcmd-'));
        assert.ok(!e.message.includes('tok-made-up-1'));
        return true;
      });
      assert.ok(existed);
      assert.ok(!fs.existsSync(file));
    });
  });
}

test('ssmSendCommand: a parameters file that cannot be written stops before aws', async () => {
  const missing = path.join(mkTmpRoot('clodexctl-ssm-'), 'not-there');
  await withTmpdir(missing, async () => {
    let calls = 0;
    const execFn = async () => { calls++; return { stdout: 'cmd-1\n' }; };
    await assert.rejects(D.ssmSendCommand(SEND, { execFn, sleepFn: noSleep }), (e) => {
      assert.ok(e instanceof CliError);
      assert.strictEqual(e.exitCode, EXIT.SERVER);
      assert.ok(!e.message.includes(missing));
      return true;
    });
    assert.strictEqual(calls, 0);
  });
});

test('ssmSendCommand: the reaper removes the parameters folder while aws runs', async () => {
  await withTmpdir(mkTmpRoot('clodexctl-ssm-'), async () => {
    const seen = [];
    const execFn = async (cmd, argv) => {
      const dir = path.dirname(namedFile(argv));
      seen.push(fs.existsSync(dir));
      reapAll({ exitedFn: () => true, sleepFn: () => {} });
      seen.push(fs.existsSync(dir));
      return { stdout: 'cmd-1\n' };
    };
    assert.strictEqual(await D.ssmSendCommand(SEND, { execFn, sleepFn: noSleep }), 'cmd-1');
    assert.deepStrictEqual(seen, [true, false]);
  });
});

test('deploy ssm: the wire token rides the parameters file, never an argv', async () => {
  const contextsFile = tmpCtxFile();
  const rec = {};
  await withTmpdir(mkTmpRoot('clodexctl-ssm-'), async () => {
    const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], { execFn: fakeAws(rec), probeSsm: async () => ({ app: 'clodex' }), contextsFile });
    assert.strictEqual(r.code, 0, r.stderr);
    const { token } = JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n;
    assert.ok(token && rec.sentScript.includes(token));
    assert.ok(!rec.calls.some((argv) => argv.some((a) => a.includes(token))));
    assert.ok(!fs.existsSync(rec.parametersFile));
    assert.ok(!(r.stdout + r.stderr).includes('clodexctl-sendcmd-'));
  });
});

test('deploy ssm --dry-run: a placeholder parameters file, and nothing written', async () => {
  const contextsFile = tmpCtxFile();
  await withTmpdir(mkTmpRoot('clodexctl-ssm-'), async (tmp) => {
    const argv = ['deploy', 'node', 'n', '--ssm', 'i-1', '--dry-run'];
    const j = await cli([...argv, '-o', 'json'], { contextsFile });
    const ev = j.stdout.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'dry-run');
    assert.strictEqual(ev.sendArgv[ev.sendArgv.indexOf('--parameters') + 1], 'file://<parameters-file>');
    assert.ok(ev.script.includes('<minted-token>'));
    assert.deepStrictEqual(sendDirs(tmp), []);
    const t = await cli(argv, { contextsFile });
    assert.match(t.stdout, /send-command  aws .*--parameters file:\/\/<parameters-file> --query Command\.CommandId --output text/);
    assert.deepStrictEqual(sendDirs(tmp), []);
  });
});

const DOLLAR_TEMP_REFUSAL = 'the temp folder has "$" in its path, and the aws CLI expands variables in the path of a parameters file: set TMPDIR to another folder';
function madeFolder(name) {
  const root = path.join(mkTmpRoot('clodexctl-ssm-'), name);
  fs.mkdirSync(root);
  return root;
}

for (const name of ['a$b', '$HOME', 'a${b}', 'end$']) {
  test(`ssmSendCommand: a temp folder with a dollar sign is refused, nothing made or run (${name})`, async () => {
    const root = madeFolder(name);
    await withTmpdir(root, async () => {
      let calls = 0;
      const execFn = async () => { calls++; return { stdout: 'cmd-1\n' }; };
      await assert.rejects(() => D.ssmSendCommand(SEND, { execFn, sleepFn: noSleep }), (e) => {
        assert.ok(e instanceof CliError);
        assert.strictEqual(e.exitCode, EXIT.SERVER);
        assert.strictEqual(e.message, DOLLAR_TEMP_REFUSAL);
        assert.ok(!e.message.includes(root));
        return true;
      });
      assert.strictEqual(calls, 0);
      assert.deepStrictEqual(fs.readdirSync(root), []);
    });
  });
}

test('deploy ssm: a temp folder with a dollar sign stops after the instance check, before send-command', async () => {
  const root = madeFolder('a$b');
  const contextsFile = tmpCtxFile();
  const rec = {};
  await withTmpdir(root, async () => {
    const r = await cli(['deploy', 'node', 'n', '--ssm', 'i-1'], { execFn: fakeAws(rec), probeSsm: async () => ({ app: 'clodex' }), contextsFile });
    assert.strictEqual(r.code, EXIT.SERVER, r.stderr);
    assert.ok(r.stderr.includes(DOLLAR_TEMP_REFUSAL), r.stderr);
    assert.strictEqual(rec.calls.length, 1);
    assert.ok(rec.calls[0].join(' ').includes('describe-instance-information'));
    assert.ok(!rec.calls.some((argv) => argv.join(' ').includes('send-command')));
    assert.deepStrictEqual(fs.readdirSync(root), []);
    assert.ok(!fs.existsSync(contextsFile));
  });
});

test('ssmSendCommand: a failed write of the parameters file removes the folder and runs nothing', async () => {
  await withTmpdir(mkTmpRoot('clodexctl-ssm-'), async (tmp) => {
    const original = fs.writeFileSync;
    const hits = [];
    let calls = 0;
    let failure = null;
    fs.writeFileSync = (file, ...rest) => {
      const folder = path.dirname(String(file));
      if (!path.basename(folder).startsWith('clodexctl-sendcmd-')) return original(file, ...rest);
      hits.push(fs.existsSync(folder));
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    };
    try {
      const execFn = async () => { calls++; return { stdout: 'cmd-1\n' }; };
      await D.ssmSendCommand(SEND, { execFn, sleepFn: noSleep });
    } catch (e) {
      failure = e;
    } finally {
      fs.writeFileSync = original;
    }
    assert.deepStrictEqual(hits, [true]);
    assert.ok(failure instanceof CliError);
    assert.strictEqual(failure.exitCode, EXIT.SERVER);
    assert.strictEqual(failure.message, 'could not write the send-command parameters file (ENOSPC)');
    assert.deepStrictEqual(sendDirs(tmp), []);
    assert.strictEqual(calls, 0);
  });
});
