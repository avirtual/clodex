'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const D = require('../src/deploy');
const contextsModule = require('../src/contexts');
const { startsWithPin } = require('../src/ssh-pin');
const { CliError, EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const TOKEN = '0123456789abcdef'.repeat(3);
const STALE = 'tok-made-up-1';
const BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U';
const FINGERPRINT = 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0';
const PIN = { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 22 };
const DEP = { flavor: 'ssh', host: 'user@box' };
const BARE = { ssh: 'user@box', webPort: 7901, deploy: DEP };
const STALE_BOX = { ssh: 'user@box', webPort: 7901, token: STALE, deploy: DEP };
const PINNED = { ...STALE_BOX, sshPin: PIN };
const OTHER = { ssh: 'user@other', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@other' } };
const PIN_FILE = '622986cb107e864d873a9e5d782f1967.pin';

const DEPLOY = ['deploy', 'node', 'box', '--ssh', 'user@box', '--repo', 'r', '--branch', 'm', '--wire-gate', 'enroll'];
const HEAD = '-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=2';
const ACCEPT_NEW = '-o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=15 -o ServerAliveCountMax=2';
const LOGIN = '-o BatchMode=yes -o ConnectTimeout=10 user@box true';
const READ = '-o BatchMode=yes -o ConnectTimeout=10 user@box cat "$HOME/.config/clodex/tokens/remote-token"';

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
const refused401 = async () => { throw Object.assign(new CliError(EXIT.AUTH, `made-up refusal ${TOKEN}`), { status: 401 }); };
const ended = async () => { throw new CliError(EXIT.CONNECT, `made-up tunnel end ${TOKEN}`); };
const hello = async () => ({ app: 'clodex', host: 'box', version: '1.0.0', caps: ['a'] });

function installerLines([token, gate]) {
  return ['::step service', ...(token ? [`::wire-token ${token}`] : []), ...(gate ? [`::wire-gate ${gate}`] : []), '::ok service', '::done'];
}

async function deploy(argv, {
  contexts = { other: OTHER }, words = ['created', 'gated'], exit = 0, anonymous = refused401, authenticated = hello,
  settings = 'GP-pinned.txt', discovery = { code: 0, stdout: '', stderr: `debug1: Server host key: ssh-ed25519 SHA256:${FINGERPRINT}\r\n` },
  known = null, readBack = async () => ({ code: 0, stdout: Buffer.from(`${TOKEN}\n`) }), onInstall = () => {},
  login = async () => ({ code: 0, stdout: Buffer.from(`${TOKEN}\n`) }), lines = installerLines(words),
} = {}, t = null) {
  let stdout = '', stderr = '';
  const root = mkTmpRoot('clodexctl-enroll-');
  const contextsFile = path.join(root, 'contexts.json');
  const pinDir = path.join(root, 'pins');
  const before = JSON.stringify({ current: null, contexts });
  fs.writeFileSync(contextsFile, before);
  const calls = [];
  const runs = [];
  const sshCalls = [];
  const probes = [];
  const installs = [];
  let discovered = false;
  const shown = (args) => {
    const at = args.findIndex((a) => a.startsWith('UserKnownHostsFile='));
    if (at < 0) return args.join(' ');
    assert.ok(startsWithPin(args.slice(at - 1), args[at].slice('UserKnownHostsFile='.length)), 'a pinned call starts with the whole pin');
    return [...args.slice(0, at - 1), 'PIN', ...args.slice(at + 15)].join(' ');
  };
  const sshRunFn = async (args) => {
    sshCalls.push(args);
    calls.push(shown(args));
    if (args[0] === '-v') { discovered = true; return discovery; }
    assert.strictEqual(args[0], '-G');
    const otherPort = args.includes('2222');
    const pinned = args.find((a) => a.startsWith('UserKnownHostsFile='));
    const stdoutText = pinned
      ? fixture(otherPort ? 'GP-pinned-port.txt' : settings).replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${pinned.slice('UserKnownHostsFile='.length)}`)
      : fixture(otherPort ? 'G-port.txt' : 'G-default.txt').replace(/^(userknownhostsfile|globalknownhostsfile) .*$/gm, `$1 ${path.join(root, 'absent')}`);
    return { code: 0, stderr: '', stdout: stdoutText };
  };
  const spawnFn = (cmd, args) => {
    calls.push(`spawn ${cmd} ${shown(args)}`);
    const one = { cmd, args, stdin: '' };
    installs.push(one);
    onInstall(contextsFile);
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      on: () => {},
      write: (s) => { one.stdin += s; },
      end: () => setImmediate(() => {
        for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
        child.emit('exit', exit, null);
        child.emit('close', exit, null);
      }),
    };
    child.kill = () => {};
    return child;
  };
  if (t) {
    const save = contextsModule.save;
    t.mock.method(contextsModule, 'save', (...args) => { calls.push('save'); return save(...args); });
  }
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {}, contextsFile, spawnFn, sshRunFn,
    sshReadFile: async () => (discovered ? `box.example ssh-ed25519 ${BLOB}\n[box.example]:2222 ssh-ed25519 ${BLOB}\n` : known),
    sshBytesFn: async (args) => { runs.push(args); calls.push(`run ${shown(args)}`); return args.at(-1) === 'true' ? login() : readBack(); },
    probeHello: async (dest, port, opts) => {
      calls.push(opts.token ? 'probe with the token' : 'probe without a token');
      probes.push({ dest, port, ...opts });
      return (opts.token ? authenticated : anonymous)();
    },
    probeVersion: async () => '1.0.0',
    probeActivity: async () => ({ ok: true, enabled: false, snapshot: null }),
    sleepFn: async () => { throw new Error('no wait may run'); },
    execFn: async () => { throw new Error('no vendor command may run'); },
  });
  const out = stdout + stderr;
  for (const secret of [TOKEN, STALE]) assert.strictEqual(out.includes(secret), false, 'no token is in the output');
  const text = fs.readFileSync(contextsFile, 'utf8');
  return { code, stdout, stderr, calls, runs, sshCalls, probes, installs, pinDir, spawnFn, sshRunFn, before, text, store: () => JSON.parse(text) };
}

const linesOf = (r) => r.stdout.split('\n').filter(Boolean);
const eventsOf = (r) => linesOf(r).map((l) => JSON.parse(l));
const readBacks = (r) => r.calls.filter((c) => c.startsWith('run ') && c !== `run PIN ${LOGIN}`);
const logins = (r) => r.calls.filter((c) => c === `run PIN ${LOGIN}`);
const discoveries = (r) => r.calls.filter((c) => c.startsWith('-v '));
const unchanged = (r) => {
  assert.ok(r.before.length > 40, 'ENTER: the contexts file had content');
  assert.strictEqual(r.text, r.before);
};

const FIRST_LINE = `ssh host key of this host, trusted on first use (no entry for it before this run): ssh-ed25519 SHA256:${FINGERPRINT}`;
const FIRST_EVENT = { type: 'ssh-host-key', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, firstContact: true };
const HELD_LINE = `using the ssh host key pin this context holds: ssh-ed25519 SHA256:${FINGERPRINT}`;
const HELD_EVENT = { type: 'ssh-host-key', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, held: true };
const INSTALLER_LINES = ['→ service …', '  service ok'];
const installerEvents = (token, gate) => [
  { type: 'step', name: 'service' }, ...(token ? [{ type: 'wire-token', state: token }] : []), ...(gate ? [{ type: 'wire-gate', state: gate }] : []),
  { type: 'ok', name: 'service' }, { type: 'done' },
];
const result = (token, gate, anonymous, authenticated) => ({ type: 'wire-gate-result', mode: 'enroll', token, gate, anonymous, authenticated });
const VERIFIED = 'verified — clodex host=box version=1.0.0 on user@box:7900';
const VERIFY = { type: 'verify', ok: true, host: 'box', version: '1.0.0', caps: ['a'] };
const READ_LINE = 'the node made its wire token; this client read it over the pinned call';
const CHECKED_LINE = 'checked both ways: a call without a token is refused, a call with it is answered';
const SAVED = ['context "box" saved — you can now: clodexctl --ctx box get sessions', '  see it in your browser: clodexctl web box'];
const UPDATED = ['context "box" updated — you can now: clodexctl --ctx box get sessions', '  see it in your browser: clodexctl web box'];
const SAVED_NO_TOKEN = ['context "box" saved — it holds no wire token for this node; read it with: clodexctl patch node --read-wire-token -- box', '  see it in your browser: clodexctl web box'];
const DROP_LINE = 'context "box" held the wire token of the installation this deploy replaced; it was removed from the context';
const DROPPED = { type: 'context', action: 'token-dropped', name: 'box' };
const ENROLLMENT = { type: 'enrollment-required', name: 'box' };

test('enroll, a fresh node: the key is pinned, the install, the read and both checks go over it, and the entry holds token and pin', async (t) => {
  const r = await deploy([...DEPLOY, '--ssh-opt=-4'], {}, t);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(r.calls, [
    `-G ${ACCEPT_NEW} -4 user@box`,
    `-v -o ControlPath=none -o BatchMode=yes ${ACCEPT_NEW} -4 user@box true`,
    '-G user@box',
    `-G PIN ${LOGIN}`,
    `run PIN ${LOGIN}`,
    '-G -4 user@box',
    `-G PIN ${HEAD} -4 user@box bash -s`,
    `spawn ssh PIN ${HEAD} -4 user@box bash -s`,
    '-G user@box',
    `-G PIN ${READ}`,
    `run PIN ${READ}`,
    'probe without a token',
    'probe with the token',
    'save',
  ]);
  assert.deepStrictEqual(linesOf(r), [FIRST_LINE, ...INSTALLER_LINES, READ_LINE, CHECKED_LINE, VERIFIED, ...SAVED]);
  assert.deepStrictEqual(r.probes, [null, TOKEN].map((token) => (
    { dest: 'user@box', port: 7900, token, sshOpts: [], spawnFn: r.spawnFn, sshPin: PIN, sshRunFn: r.sshRunFn, pinDir: r.pinDir })));
  assert.deepStrictEqual(r.store(), {
    current: 'box',
    contexts: {
      other: OTHER,
      box: {
        ssh: 'user@box', webPort: 7901, token: '0123456789abcdef0123456789abcdef0123456789abcdef',
        sshPin: { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 22 },
        deploy: { flavor: 'ssh', host: 'user@box' },
      },
    },
  });
  assert.strictEqual(r.installs[0].stdin, `export PORT='7900' REPO_URL='r' BRANCH='m' CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE_FRESH='token'\n${D.readScript()}`);
});

test('enroll, a fresh node, -o json: the events and their order', async () => {
  const r = await deploy([...DEPLOY, '-o', 'json']);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(eventsOf(r), [
    FIRST_EVENT, ...installerEvents('created', 'gated'), result('created', 'gated', 'refused', 'checked'), VERIFY,
    { type: 'context', action: 'added', name: 'box', webPort: 7901 },
  ]);
});

test('enroll, a fresh name: a context under another name of that node loses its old token before the read-back, and is named', async (t) => {
  const opts = { contexts: { alias: STALE_BOX } };
  const text = await deploy(DEPLOY, opts, t);
  assert.deepStrictEqual(linesOf(text), [
    FIRST_LINE, ...INSTALLER_LINES,
    'context "alias" held the wire token of the installation this deploy replaced; it was removed from the context. Read the new one into it with: clodexctl patch node --read-wire-token -- alias',
    READ_LINE, CHECKED_LINE, VERIFIED, ...SAVED,
  ]);
  assert.deepStrictEqual(text.calls.slice(text.calls.findIndex((c) => c.startsWith('spawn '))), [
    `spawn ssh PIN ${HEAD} user@box bash -s`, 'save',
    '-G user@box', `-G PIN ${READ}`, `run PIN ${READ}`, 'probe without a token', 'probe with the token', 'save',
  ]);
  const json = await deploy([...DEPLOY, '-o', 'json'], opts);
  assert.deepStrictEqual(eventsOf(json), [
    FIRST_EVENT, ...installerEvents('created', 'gated'),
    { type: 'context', action: 'token-dropped', name: 'alias' }, { type: 'enrollment-required', name: 'alias' },
    result('created', 'gated', 'refused', 'checked'), VERIFY,
    { type: 'context', action: 'added', name: 'box', webPort: 7901 },
  ]);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [0, '']);
    assert.deepStrictEqual(r.store(), { current: 'box', contexts: { alias: BARE, box: { ...BARE, token: TOKEN, sshPin: PIN } } });
  }
});

test('enroll: the install call is the pin options, the deploy options without host key checking, the caller option, the destination, the script', async () => {
  const r = await deploy([...DEPLOY, '--ssh-opt=-4']);
  assert.strictEqual(r.installs.length, 1, 'ENTER: the installer ran once');
  assert.deepStrictEqual([r.installs[0].cmd, ...r.installs[0].args], [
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
  ]);
});

test('enroll: the login run before the install is the pin options, the destination and true, with no caller option', async () => {
  const r = await deploy([...DEPLOY, '--ssh-opt=-i', '--ssh-opt=made-up-key']);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.strictEqual(r.installs.length, 1, 'ENTER: the installer ran once');
  assert.deepStrictEqual(r.installs[0].args.slice(-4), ['-i', 'made-up-key', 'user@box', 'bash -s']);
  assert.deepStrictEqual(r.runs[0], [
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
    'user@box',
    'true',
  ]);
});

test('enroll: a key the known hosts held before the run is told as known', async () => {
  const known = `box.example ssh-ed25519 ${BLOB}\n`;
  const text = await deploy(DEPLOY, { known });
  assert.strictEqual(linesOf(text)[0], `ssh host key of this host, already in your known hosts: ssh-ed25519 SHA256:${FINGERPRINT}`);
  const json = await deploy([...DEPLOY, '-o', 'json'], { known });
  assert.deepStrictEqual(eventsOf(json)[0], { type: 'ssh-host-key', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, firstContact: false });
});

const NO_CTX = "--wire-gate enroll saves the node's wire token in a context; with --no-ctx use --wire-gate node-only";
const EXISTS = '--wire-gate enroll writes context "box", which already exists; add --force to replace it or use --wire-gate node-only';
const USAGE_ROWS = [
  ['--no-ctx', [...DEPLOY, '--no-ctx'], { other: OTHER }, NO_CTX],
  ['--no-ctx and --force', [...DEPLOY, '--no-ctx', '--force'], { box: BARE }, NO_CTX],
  ['an existing name without --force', DEPLOY, { box: BARE }, EXISTS],
  ['an existing name for another destination without --force', DEPLOY, { box: OTHER }, EXISTS],
];
for (const [name, argv, contexts, message] of USAGE_ROWS) {
  for (const dry of [[], ['--dry-run']]) {
    test(`enroll is refused before any ssh call: ${[name, ...dry].join(', ')}`, async () => {
      const r = await deploy([...argv, ...dry], { contexts });
      assert.deepStrictEqual([r.code, r.stdout, r.stderr], [EXIT.USAGE, '', `clodexctl: ${message}\n`]);
      assert.deepStrictEqual(r.calls, []);
      unchanged(r);
    });
  }
}

test('enroll, a dry run: its line is printed and nothing is run', async () => {
  for (const [argv, contexts] of [[DEPLOY, { other: OTHER }], [[...DEPLOY, '--force'], { box: PINNED }]]) {
    const text = await deploy([...argv, '--dry-run'], { contexts });
    assert.deepStrictEqual(linesOf(text).filter((l) => l.includes('wire gate')),
      ['  wire gate  enroll — a fresh node makes its wire token; this client pins the ssh host key first, then reads and saves the token']);
    const json = await deploy([...argv, '--dry-run', '-o', 'json'], { contexts });
    assert.deepStrictEqual(eventsOf(json).map((e) => [e.type, e.wireGate]), [['dry-run', 'enroll']]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.calls], [0, []]);
      unchanged(r);
    }
  }
});

const UNPINNED = (reason) => `the ssh host key of this host could not be pinned (${reason}); nothing was installed. With --wire-gate node-only the node makes its wire token and this client reads none; with --wire-gate open the node runs without a token`;
const OTHER_DESTINATION = 'with the given --ssh-opt values this deploy reaches a destination a saved context could not reach over the pin; nothing was installed. Name the destination in your ssh configuration instead, or use --wire-gate node-only: the ssh host key pin of this context could not be used (destination), nothing was sent';
const OTHER_BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAICGWduk7Bf7CKWtUF1mBPPox2CN7lwXbk1O0sPU9oqbl';
const PIN_ROWS = [
  ['the discovery call fails', [], { discovery: { code: 255, stdout: '', stderr: '' } }, UNPINNED('discovery-failed'), [], []],
  ['the known hosts hold another key', [], { known: `box.example ssh-ed25519 ${OTHER_BLOB}\n` }, UNPINNED('known-host-other-key'), [], []],
  ['a caller option names another port', ['--ssh-opt=-p', '--ssh-opt=2222'], {}, OTHER_DESTINATION, [FIRST_LINE], [FIRST_EVENT]],
];
for (const [name, extra, opts, message, human, events] of PIN_ROWS) {
  test(`enroll stops before the install: ${name}`, async () => {
    const text = await deploy([...DEPLOY, ...extra], opts);
    assert.deepStrictEqual(linesOf(text), human);
    const json = await deploy([...DEPLOY, ...extra, '-o', 'json'], opts);
    assert.deepStrictEqual(eventsOf(json), [...events, { type: 'error', reason: 'ssh-pin', message }]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.CONNECT, `clodexctl: ${message}\n`]);
      assert.strictEqual(discoveries(r).length, 1, 'ENTER: the host key was asked for');
      assert.deepStrictEqual([r.installs, r.probes, r.runs], [[], [], []]);
      unchanged(r);
    }
  });
}

const NO_LOGIN_255 = 'this client could not log in over the pinned call without the --ssh-opt values (ssh exit 255); nothing was installed. Possible causes: the login was refused, the host is down, the network is down, or the host key is not the pinned one. A saved context is opened without them: if the login needs one of them, for example an identity file, put it in your ssh configuration, or use --wire-gate node-only';
const NO_LOGIN_255_PLAIN = 'this client could not log in over the pinned call (ssh exit 255); nothing was installed. Possible causes: the login was refused, the host is down, the network is down, or the host key is not the pinned one';
const NO_LOGIN_1 = 'the login run ("true" on the host, over the pinned call without the --ssh-opt values) ended with exit code 1 instead of 0; nothing was installed';
const NO_LOGIN_1_PLAIN = 'the login run ("true" on the host, over the pinned call) ended with exit code 1 instead of 0; nothing was installed';
const NO_LOGIN_UNKNOWN = 'the login run ("true" on the host, over the pinned call without the --ssh-opt values) ended with exit code ? instead of 0; nothing was installed';
const NO_LOGIN_UNKNOWN_PLAIN = 'the login run ("true" on the host, over the pinned call) ended with exit code ? instead of 0; nothing was installed';
const PIN_REFUSED_PLAIN = 'the ssh host key pin of this context could not be used (destination), nothing was sent; nothing was installed';
const KEY_REFUSED_PLAIN = 'the ssh host key pin of this context could not be used (key-type), nothing was sent; nothing was installed';
const LOGIN_UNFINISHED_PLAIN = 'the pinned ssh call of this context did not finish (run-failed); the remote command may have run; nothing was installed';
const LOGIN_UNFINISHED = 'with the given --ssh-opt values this deploy reaches a destination a saved context could not reach over the pin; nothing was installed. Name the destination in your ssh configuration instead, or use --wire-gate node-only: the pinned ssh call of this context did not finish (run-failed); the remote command may have run';
const loginExit = (code) => ({ login: async () => ({ code, stdout: Buffer.from('made-up login text\n') }) });
const GIVEN = ['--ssh-opt=-4'];
const LOGIN_ROWS = [
  ['a pin refusal', GIVEN, { settings: 'GP-hostname-after.txt' }, OTHER_DESTINATION, 0],
  ['a pin refusal, no options', [], { settings: 'GP-hostname-after.txt' }, PIN_REFUSED_PLAIN, 0],
  ['the run does not finish', GIVEN, { login: async () => { throw new Error('made-up login text'); } }, LOGIN_UNFINISHED, 1],
  ['the run does not finish, no options', [], { login: async () => { throw new Error('made-up login text'); } }, LOGIN_UNFINISHED_PLAIN, 1],
  ['the run returns 255', GIVEN, loginExit(255), NO_LOGIN_255, 1],
  ['the run returns 255, no options', [], loginExit(255), NO_LOGIN_255_PLAIN, 1],
  ['the run returns 1', GIVEN, loginExit(1), NO_LOGIN_1, 1],
  ['the run returns 1, no options', [], loginExit(1), NO_LOGIN_1_PLAIN, 1],
  ['the run returns no code', GIVEN, loginExit(null), NO_LOGIN_UNKNOWN, 1],
  ['the run returns no code, no options', [], loginExit(null), NO_LOGIN_UNKNOWN_PLAIN, 1],
  ['a held pin, and the run returns 255', GIVEN, { ...loginExit(255), contexts: { box: PINNED } }, NO_LOGIN_255, 1],
  ['a held pin, and the run returns 255, no options', [], { ...loginExit(255), contexts: { box: PINNED } }, NO_LOGIN_255_PLAIN, 1],
  ['a held pin, and the run does not finish', GIVEN, { login: async () => { throw new Error('made-up login text'); }, contexts: { box: PINNED } }, LOGIN_UNFINISHED_PLAIN, 1],
];
for (const [name, given, opts, message, ran] of LOGIN_ROWS) {
  test(`enroll installs nothing when the login without the caller options fails: ${name}`, async () => {
    const held = !!opts.contexts;
    const argv = [...DEPLOY, ...given, ...(held ? ['--force'] : [])];
    const text = await deploy(argv, opts);
    assert.deepStrictEqual(linesOf(text), [held ? HELD_LINE : FIRST_LINE]);
    const json = await deploy([...argv, '-o', 'json'], opts);
    assert.deepStrictEqual(eventsOf(json), [held ? HELD_EVENT : FIRST_EVENT, { type: 'error', reason: 'ssh-pin', message }]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.CONNECT, `clodexctl: ${message}\n`]);
      assert.deepStrictEqual([logins(r).length, r.installs.length, r.runs.length, r.probes], [ran, 0, ran, []]);
      assert.doesNotMatch(r.stdout + r.stderr, /made-up login text/);
      unchanged(r);
    }
  });
}

test('enroll with a held pin: no discovery, the held pin is told and kept, the token is the one read back', async () => {
  const opts = { contexts: { box: PINNED } };
  const text = await deploy([...DEPLOY, '--force'], opts);
  assert.deepStrictEqual(linesOf(text), [HELD_LINE, ...INSTALLER_LINES, DROP_LINE, READ_LINE, CHECKED_LINE, VERIFIED, ...UPDATED]);
  const json = await deploy([...DEPLOY, '--force', '-o', 'json'], opts);
  assert.deepStrictEqual(eventsOf(json), [
    HELD_EVENT, ...installerEvents('created', 'gated'), DROPPED, result('created', 'gated', 'refused', 'checked'), VERIFY,
    { type: 'context', action: 'overwritten', name: 'box', webPort: 7901 },
  ]);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [0, '']);
    assert.deepStrictEqual(r.calls, [
      '-G user@box', `-G PIN ${LOGIN}`, `run PIN ${LOGIN}`,
      '-G user@box', `-G PIN ${HEAD} user@box bash -s`, `spawn ssh PIN ${HEAD} user@box bash -s`,
      '-G user@box', `-G PIN ${READ}`, `run PIN ${READ}`, 'probe without a token', 'probe with the token',
    ]);
    assert.deepStrictEqual(r.probes.map((p) => [p.token, p.sshPin]), [[null, PIN], [TOKEN, PIN]]);
    assert.deepStrictEqual(r.store(), { current: 'box', contexts: { box: { ...BARE, token: TOKEN, sshPin: PIN } } });
  }
});

test('enroll --force: the old token is out of the file before the read-back and the checks', async (t) => {
  let atRead = null;
  let file = null;
  const r = await deploy([...DEPLOY, '--force'], {
    contexts: { box: PINNED }, onInstall: (contextsFile) => { file = contextsFile; },
    readBack: async () => { atRead = JSON.parse(fs.readFileSync(file, 'utf8')); return { code: 0, stdout: Buffer.from(`${TOKEN}\n`) }; },
  }, t);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(atRead, { current: null, contexts: { box: { ...BARE, sshPin: PIN } } });
  assert.deepStrictEqual(r.calls.slice(r.calls.findIndex((c) => c.startsWith('spawn '))), [
    `spawn ssh PIN ${HEAD} user@box bash -s`, 'save',
    '-G user@box', `-G PIN ${READ}`, `run PIN ${READ}`, 'probe without a token', 'probe with the token', 'save',
  ]);
});

test('enroll --force: a made token without a gated wire fails, and the old token is removed', async () => {
  const r = await deploy([...DEPLOY, '--force'], { contexts: { box: STALE_BOX }, words: ['created', 'open'] });
  assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, 'clodexctl: the node made a wire token but did not report a gated wire (wire-gate: open)\n']);
  assert.deepStrictEqual(linesOf(r), [FIRST_LINE, ...INSTALLER_LINES, DROP_LINE]);
  assert.deepStrictEqual([r.probes, readBacks(r)], [[], []]);
  assert.deepStrictEqual(r.store(), { current: null, contexts: { box: BARE } });
});

for (const [name, given, sshPin, message, human, events] of [
  ['the settings name another host', GIVEN, PIN, PIN_REFUSED_PLAIN, [HELD_LINE], [HELD_EVENT]],
  ['the pin is not a key', GIVEN, null, KEY_REFUSED_PLAIN, [], []],
  ['the settings name another host, no options', [], PIN, PIN_REFUSED_PLAIN, [HELD_LINE], [HELD_EVENT]],
  ['the pin is not a key, no options', [], null, KEY_REFUSED_PLAIN, [], []],
]) {
  test(`enroll with a held pin that is refused installs nothing and takes no other pin: ${name}`, async () => {
    const opts = { contexts: { box: { ...STALE_BOX, sshPin } }, settings: 'GP-hostname-after.txt' };
    const text = await deploy([...DEPLOY, ...given, '--force'], opts);
    assert.deepStrictEqual(linesOf(text), human);
    const json = await deploy([...DEPLOY, ...given, '--force', '-o', 'json'], opts);
    assert.deepStrictEqual(eventsOf(json), [...events, { type: 'error', reason: 'ssh-pin', message }]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.CONNECT, `clodexctl: ${message}\n`]);
      assert.deepStrictEqual([discoveries(r), r.installs, r.probes, r.runs], [[], [], [], []]);
      unchanged(r);
    }
  });
}

const OTHER_PORT_OPTS = ['--ssh-opt=-p', '--ssh-opt=2222'];
const ELSEWHERE = "the ssh host key pin of this context could not be used (destination), nothing was sent; nothing was installed. With this run's ssh settings, the given --ssh-opt values included, ssh would use another host, user or port than the one this context's pin is held for. If the given values are what names that other host, user or port, give that destination its own name in your ssh configuration, and deploy to that name (deploy node --ssh) without those values";
const NO_GATE_FLAG = DEPLOY.slice(0, DEPLOY.indexOf('--wire-gate'));
for (const [name, argv, sshPin, settings, message, human, events, ran] of [
  ['enroll, options that name another port', [...DEPLOY, '--force', ...OTHER_PORT_OPTS], PIN, 'GP-pinned.txt', ELSEWHERE, [HELD_LINE], [HELD_EVENT], 1],
  ['no --wire-gate, options that name another port', [...NO_GATE_FLAG, ...OTHER_PORT_OPTS], PIN, 'GP-pinned.txt', ELSEWHERE, [], [], 0],
  ['node-only, options that name another port', [...NO_GATE_FLAG, '--wire-gate', 'node-only', ...OTHER_PORT_OPTS], PIN, 'GP-pinned.txt', ELSEWHERE, [], [], 0],
  ['no --wire-gate, no options, the settings name another host', NO_GATE_FLAG, PIN, 'GP-hostname-after.txt',
    'the ssh host key pin of this context could not be used (destination), nothing was sent', [], [], 0],
  ['no --wire-gate, options, the pin is not a key', [...NO_GATE_FLAG, ...OTHER_PORT_OPTS], null, 'GP-pinned.txt',
    'the ssh host key pin of this context could not be used (key-type), nothing was sent', [], [], 0],
  ['node-only, options, the settings name another host', [...NO_GATE_FLAG, '--wire-gate', 'node-only', ...GIVEN, '--force'], PIN, 'GP-hostname-after.txt', ELSEWHERE, [], [], 0],
  ['node-only, options, the pin is not a key', [...NO_GATE_FLAG, '--wire-gate', 'node-only', ...GIVEN, '--force'], null, 'GP-hostname-after.txt',
    'the ssh host key pin of this context could not be used (key-type), nothing was sent', [], [], 0],
]) {
  test(`a held pin the install call cannot use installs nothing: ${name}`, async () => {
    const opts = { contexts: { box: { ...STALE_BOX, sshPin } }, settings };
    const text = await deploy(argv, opts);
    assert.deepStrictEqual(linesOf(text), human);
    const json = await deploy([...argv, '-o', 'json'], opts);
    assert.deepStrictEqual(eventsOf(json), [...events, { type: 'error', reason: 'ssh-pin', message }]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [3, `clodexctl: ${message}\n`]);
      assert.deepStrictEqual([logins(r).length, r.runs.length, r.installs, r.probes, discoveries(r)], [ran, ran, [], [], []]);
      unchanged(r);
    }
  });
}

test('upgrade with a held pin and options that name another port installs nothing and names the cause', async () => {
  const argv = ['upgrade', 'node', 'box', '--repo', 'r', '--branch', 'm', ...OTHER_PORT_OPTS];
  const opts = { contexts: { box: PINNED } };
  const text = await deploy(argv, opts);
  const json = await deploy([...argv, '-o', 'json'], opts);
  assert.deepStrictEqual(eventsOf(json).filter((e) => e.type === 'error'), [{ type: 'error', reason: 'ssh-pin', message: ELSEWHERE }]);
  for (const r of [text, json]) {
    assert.ok(r.stdout.length > 0, 'ENTER: the upgrade head was printed');
    assert.deepStrictEqual([r.code, r.stderr], [3, `clodexctl: ${ELSEWHERE}\n`]);
    assert.deepStrictEqual([r.installs, r.probes, r.runs], [[], [], []]);
    unchanged(r);
  }
});

const REFUSED_LINE = 'installed; anonymous access is refused; an authenticated connection was not checked';
const KEPT_LINE = 'the node kept the wire token it had; this client did not read it';
const EXISTING_ROWS = [
  {
    name: 'kept and gated', words: ['kept', 'gated'], human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', REFUSED_LINE, KEPT_LINE],
    asked: { token: null }, events: [result('kept', 'gated', 'refused', 'not-checked')], context: SAVED_NO_TOKEN, more: [ENROLLMENT], after: BARE,
  },
  {
    name: 'none and open', words: ['none', 'open'], anonymous: hello, human: ['the node made no new wire token (wire-token: none, wire-gate: open)', VERIFIED],
    asked: { token: null }, events: [result('none', 'open', 'answered', 'not-checked'), VERIFY], after: BARE,
  },
  {
    name: 'no words', words: [null, null], anonymous: hello, human: ['the node made no new wire token (wire-token: not reported, wire-gate: not reported)', VERIFIED],
    asked: { token: null }, events: [result(null, null, 'answered', 'not-checked'), VERIFY], after: BARE,
  },
  {
    name: 'kept and gated, a held pin and token', words: ['kept', 'gated'], held: true, human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', VERIFIED],
    asked: { token: STALE, sshPin: PIN }, events: [result('kept', 'gated', 'not-checked', 'checked'), VERIFY], after: PINNED,
  },
];
for (const row of EXISTING_ROWS) {
  test(`enroll on a node that made no token reads none and saves no captured pin: ${row.name}`, async () => {
    const argv = [...DEPLOY, ...(row.held ? ['--force'] : [])];
    const opts = { ...row, ...(row.held ? { contexts: { box: PINNED } } : {}) };
    const text = await deploy(argv, opts);
    assert.deepStrictEqual(linesOf(text), [row.held ? HELD_LINE : FIRST_LINE, ...INSTALLER_LINES, ...row.human, ...(row.context || (row.held ? UPDATED : SAVED))]);
    const json = await deploy([...argv, '-o', 'json'], opts);
    assert.deepStrictEqual(eventsOf(json), [
      row.held ? HELD_EVENT : FIRST_EVENT, ...installerEvents(...row.words), ...row.events,
      { type: 'context', action: row.held ? 'overwritten' : 'added', name: 'box', webPort: 7901 }, ...(row.more || []),
    ]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [0, '']);
      assert.strictEqual(discoveries(r).length, row.held ? 0 : 1);
      assert.strictEqual(r.installs.length, 1, 'ENTER: the installer ran');
      assert.deepStrictEqual(readBacks(r), []);
      assert.deepStrictEqual(r.probes, [{
        dest: 'user@box', port: 7900, sshOpts: [], spawnFn: r.spawnFn, ...row.asked, ...(row.held ? { sshRunFn: r.sshRunFn, pinDir: r.pinDir } : {}),
      }]);
      assert.deepStrictEqual(r.store().contexts.box, row.after);
    }
  });
}

test('enroll: a made token without a gated wire fails as node-only does', async () => {
  const message = 'the node made a wire token but did not report a gated wire (wire-gate: open)';
  const r = await deploy([...DEPLOY, '-o', 'json'], { words: ['created', 'open'] });
  assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, `clodexctl: ${message}\n`]);
  assert.deepStrictEqual(eventsOf(r).slice(-2), [result('created', 'open', 'not-checked', 'not-checked'), { type: 'error', reason: 'verify-failed', message }]);
  assert.deepStrictEqual([r.probes, readBacks(r)], [[], []]);
  unchanged(r);
});

const AFTER_TOKEN = (what) => `the node made its wire token and keeps it in ~/.config/clodex/tokens/remote-token on that host, but this client ${what}; context "box" no longer holds the old wire token. Read the new one into it with: clodexctl patch node --read-wire-token -- box`;
const NO_GATE = 'the node made its wire token and keeps it in ~/.config/clodex/tokens/remote-token on that host, but this client could not confirm it (anonymous-accepted): the node answered a call without a token, so its wire has no gate; ';
const FAILURE_ROWS = [
  ['the read gives no token', { readBack: async () => ({ code: 1, stdout: Buffer.from(`${TOKEN}\n`) }) }, 'could not read it over the pinned call (token-unreadable)', 'not-checked', 'not-checked', 0],
  ['ssh fails in the read', { readBack: async () => ({ code: 255, stdout: Buffer.from('') }) }, 'could not read it over the pinned call (ssh-failed)', 'not-checked', 'not-checked', 0],
  ['the read does not finish', { readBack: async () => { throw new Error(`made-up ${TOKEN}`); } },
    'could not read it over the pinned call (call-failed): the pinned ssh call of this context did not finish (run-failed); the remote command may have run', 'not-checked', 'not-checked', 0],
  ['a call without a token is answered', { anonymous: hello }, null, 'answered', 'not-checked', 1],
  ['the call without a token ends another way', { anonymous: ended }, 'could not confirm it (anonymous-check-failed)', 'not-checked', 'not-checked', 1],
  ['the token is refused', { authenticated: refused401 }, 'could not confirm it (token-refused)', 'refused', 'refused', 2],
  ['the call with the token ends another way', { authenticated: ended }, 'could not confirm it (token-check-failed)', 'refused', 'not-checked', 2],
  ['the answer is not from clodex', { authenticated: async () => ({ app: 'other' }) }, 'could not confirm it (not-clodex)', 'refused', 'not-checked', 2],
];
for (const [name, opts, what, anonymous, authenticated, asked] of FAILURE_ROWS) {
  test(`enroll, a failure after the token was made only removes the old one from the context: ${name}`, async () => {
    const message = what ? AFTER_TOKEN(what) : `${NO_GATE}context "box" no longer holds the old wire token`;
    const contexts = { box: STALE_BOX };
    const text = await deploy([...DEPLOY, '--force'], { ...opts, contexts });
    assert.deepStrictEqual(linesOf(text), [FIRST_LINE, ...INSTALLER_LINES, DROP_LINE]);
    const json = await deploy([...DEPLOY, '--force', '-o', 'json'], { ...opts, contexts });
    assert.deepStrictEqual(eventsOf(json), [
      FIRST_EVENT, ...installerEvents('created', 'gated'), DROPPED, result('created', 'gated', anonymous, authenticated), { type: 'error', reason: 'verify-failed', message }, ENROLLMENT,
    ]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, `clodexctl: ${message}\n`]);
      assert.deepStrictEqual([readBacks(r).length, r.probes.length], [1, asked]);
      assert.doesNotMatch(r.stdout + r.stderr, /verified/);
      assert.deepStrictEqual(r.store(), { current: null, contexts: { box: BARE } });
    }
  });
}

const UNREADABLE = { readBack: async () => ({ code: 1, stdout: Buffer.from('') }) };
const UNSAVED = 'the node made its wire token and keeps it in ~/.config/clodex/tokens/remote-token on that host, but this client could not read it over the pinned call (token-unreadable); the context was not saved. Run this deploy again with the same flags to save the context without the token, then read the token with: clodexctl patch node --read-wire-token -- box';
const NEXT_ROWS = [
  ['no saved entry', [], { other: OTHER }, UNSAVED, undefined, []],
  ['a saved entry for another destination', ['--force'], { box: { ...OTHER, token: STALE } }, UNSAVED, undefined, []],
  ['a saved entry without a token', ['--force'], { box: BARE },
    'the node made its wire token and keeps it in ~/.config/clodex/tokens/remote-token on that host, but this client could not read it over the pinned call (token-unreadable); context "box" was not changed. Read the token into it with: clodexctl patch node --read-wire-token -- box', undefined, [ENROLLMENT]],
  ['a saved entry with an older token and a pin', ['--force'], { box: PINNED, other: OTHER },
    'the node made its wire token and keeps it in ~/.config/clodex/tokens/remote-token on that host, but this client could not read it over the pinned call (token-unreadable); context "box" no longer holds the old wire token. Read the new one into it with: clodexctl patch node --read-wire-token -- box', { box: { ...BARE, sshPin: PIN }, other: OTHER }, [ENROLLMENT]],
];
const OPEN_ROWS = [
  ['no saved entry', [], { other: OTHER }, 'the context was not saved', false, []],
  ['a saved entry for another destination', ['--force'], { box: { ...OTHER, token: STALE } }, 'the context was not saved', false, []],
  ['a saved entry without a token', ['--force'], { box: BARE }, 'context "box" was not changed', false, [ENROLLMENT]],
  ['a saved entry with an older token', ['--force'], { box: STALE_BOX }, 'context "box" no longer holds the old wire token', true, [ENROLLMENT]],
];
for (const [name, extra, contexts, state, dropped, owed] of OPEN_ROWS) {
  test(`enroll, a node that answers without a token: the message says so and names no command: ${name}`, async () => {
    for (const shape of [[], ['-o', 'json']]) {
      const r = await deploy([...DEPLOY, ...extra, ...shape], { anonymous: hello, contexts });
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, `clodexctl: ${NO_GATE}${state}\n`]);
      assert.deepStrictEqual([r.installs.length, r.probes.length], [1, 1], 'ENTER: the node was asked without a token');
      if (shape.length) assert.deepStrictEqual(eventsOf(r).slice(-1 - owed.length), [{ type: 'error', reason: 'verify-failed', message: `${NO_GATE}${state}` }, ...owed]);
      if (dropped) assert.deepStrictEqual(r.store(), { current: null, contexts: { box: BARE } });
      else unchanged(r);
    }
  });
}
const ALIAS_LINE = 'context "alias" held the wire token of the installation this deploy replaced; it was removed from the context. Read the new one into it with: clodexctl patch node --read-wire-token -- alias';
const ALIAS_EVENTS = [{ type: 'context', action: 'token-dropped', name: 'alias' }, { type: 'enrollment-required', name: 'alias' }];
const NAMED_READ = "; while the wire has no gate, the node's new wire token cannot be read into any context";
for (const [name, extra, contexts, opts, own, message, checks] of [
  ['a node that answers without a token, a fresh name', [], { alias: STALE_BOX }, { anonymous: hello }, false, `${NO_GATE}the context was not saved${NAMED_READ}`, ['answered', 'not-checked']],
  ['a node that answers without a token, a replaced name', ['--force'], { box: STALE_BOX, alias: STALE_BOX }, { anonymous: hello }, true, `${NO_GATE}context "box" no longer holds the old wire token${NAMED_READ}`, ['answered', 'not-checked']],
  ['the read gives no token', [], { alias: STALE_BOX }, UNREADABLE, false, UNSAVED, ['not-checked', 'not-checked']],
]) {
  test(`enroll, a context under another name held the old token: its advice is printed once, and the error speaks of it only when the wire has no gate: ${name}`, async () => {
    const text = await deploy([...DEPLOY, ...extra], { ...opts, contexts });
    assert.deepStrictEqual(linesOf(text), [FIRST_LINE, ...INSTALLER_LINES, ...(own ? [DROP_LINE] : []), ALIAS_LINE]);
    const json = await deploy([...DEPLOY, ...extra, '-o', 'json'], { ...opts, contexts });
    assert.deepStrictEqual(eventsOf(json), [
      FIRST_EVENT, ...installerEvents('created', 'gated'), ...(own ? [DROPPED] : []), ...ALIAS_EVENTS,
      result('created', 'gated', ...checks), { type: 'error', reason: 'verify-failed', message }, ...(own ? [ENROLLMENT] : []),
    ]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [1, `clodexctl: ${message}\n`]);
      assert.deepStrictEqual(r.store(), { current: null, contexts: own ? { box: BARE, alias: BARE } : { alias: BARE } });
    }
  });
}
for (const [name, extra, contexts, message, after, owed] of NEXT_ROWS) {
  test(`enroll, a failure after the token was made names the next command: ${name}`, async () => {
    const text = await deploy([...DEPLOY, ...extra], { ...UNREADABLE, contexts });
    assert.deepStrictEqual(linesOf(text), [contexts.box?.sshPin ? HELD_LINE : FIRST_LINE, ...INSTALLER_LINES, ...(after ? [DROP_LINE] : [])]);
    const json = await deploy([...DEPLOY, ...extra, '-o', 'json'], { ...UNREADABLE, contexts });
    assert.deepStrictEqual(eventsOf(json).slice(-1 - owed.length), [{ type: 'error', reason: 'verify-failed', message }, ...owed]);
    assert.deepStrictEqual(eventsOf(json).filter((e) => e.type === 'context'), after ? [DROPPED] : []);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, `clodexctl: ${message}\n`]);
      assert.doesNotMatch(r.stdout + r.stderr, /verified/);
      if (after) assert.deepStrictEqual(r.store(), { current: null, contexts: after });
      else unchanged(r);
    }
  });
}

test('enroll --force: the installer needs sudo, and the line says to run the same command again', async () => {
  const lines = ['::step sys-deps', '::need-sudo apt packages', '::sudo-cmd sudo apt-get update'];
  const r = await deploy([...DEPLOY, '--force'], { contexts: { box: PINNED }, lines, exit: 42 });
  assert.deepStrictEqual(linesOf(r), [
    HELD_LINE, '→ sys-deps …', '  needs sudo: apt packages', '    sudo apt-get update',
    'deploy needs root on user@box. Run these on the box, then run the same deploy command again, with the same flags:', '  sudo apt-get update',
  ]);
  assert.deepStrictEqual([r.code, r.stderr], [EXIT.SERVER, 'clodexctl: deploy incomplete — 1 sudo command(s) must be run on user@box first\n']);
  assert.strictEqual(r.installs.length, 1, 'ENTER: the installer ran');
  unchanged(r);
});

test('enroll: a context another run wrote during the install is kept without --force, and the command that reads the token into it is named', async () => {
  const written = JSON.stringify({ current: 'other', contexts: { box: BARE } });
  const opts = { onInstall: (file) => fs.writeFileSync(file, written) };
  const sentence = "this run read the node's wire token and did not save it, because the context appeared while the deploy ran; read it into the context with: clodexctl patch node --read-wire-token -- box";
  const text = await deploy(DEPLOY, opts);
  assert.deepStrictEqual(linesOf(text).slice(-3), [
    VERIFIED, 'context "box" already exists — kept it (--force to overwrite). Use: clodexctl --ctx box get sessions', sentence,
  ]);
  const json = await deploy([...DEPLOY, '-o', 'json'], opts);
  assert.deepStrictEqual(eventsOf(json).slice(-4), [
    VERIFY, { type: 'context', action: 'skipped', name: 'box', reason: 'exists — --force to overwrite' }, ENROLLMENT, { type: 'warning', text: sentence },
  ]);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [0, '']);
    assert.strictEqual(readBacks(r).length, 1, 'ENTER: the token was read');
    assert.strictEqual(r.text, written);
  }
});

test('enroll: a context for another destination that took the name during the install is kept, and no command names it as the place for the token', async () => {
  const written = JSON.stringify({ current: 'box', contexts: { box: OTHER } });
  const opts = { onInstall: (file) => fs.writeFileSync(file, written) };
  const text = await deploy(DEPLOY, opts);
  assert.deepStrictEqual(linesOf(text).slice(-5), [
    'checked both ways: a call without a token is refused, a call with it is answered',
    VERIFIED, 'context "box" already exists — kept it (--force to overwrite). It is not a context for this ssh destination and port',
    'no context here reaches this node. Make one, then read the token into it: clodexctl create node <name> --ssh user@box',
    '  clodexctl patch node --read-wire-token -- <name>',
  ]);
  const json = await deploy([...DEPLOY, '-o', 'json'], opts);
  assert.deepStrictEqual(eventsOf(json).slice(-3), [
    VERIFY, { type: 'context', action: 'skipped', name: 'box', reason: 'exists — --force to overwrite' }, { type: 'enrollment-required', name: null },
  ]);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [0, '']);
    assert.strictEqual(readBacks(r).length, 1, 'ENTER: the token was read');
    assert.doesNotMatch(r.stdout, /patch node --read-wire-token -- box/);
    assert.strictEqual(r.text, written);
  }
});

test('enroll: a context that appeared is kept without the token sentence when this run read no token', async () => {
  const r = await deploy(DEPLOY, { words: ['kept', 'gated'], onInstall: (file) => fs.writeFileSync(file, JSON.stringify({ current: null, contexts: { box: BARE } })) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(linesOf(r).slice(-1), ['context "box" already exists — kept it (--force to overwrite). It holds no wire token for this node; read it with: clodexctl patch node --read-wire-token -- box']);
});

test('enroll --force: a context another run wrote during the install gets the pin and the token of this run', async () => {
  const forced = await deploy([...DEPLOY, '--force'], {
    contexts: { box: PINNED }, onInstall: (file) => fs.writeFileSync(file, JSON.stringify({ current: 'other', contexts: { box: STALE_BOX, other: OTHER } })),
  });
  assert.strictEqual(forced.code, 0, forced.stderr);
  assert.deepStrictEqual(forced.store(), { current: 'other', contexts: { box: { ...BARE, token: TOKEN, sshPin: PIN }, other: OTHER } });
});

const DEFAULT = DEPLOY.slice(0, -2);
const FRESH_CALLS = [
  `-G ${ACCEPT_NEW} user@box`,
  `-v -o ControlPath=none -o BatchMode=yes ${ACCEPT_NEW} user@box true`,
  '-G user@box',
  `-G PIN ${LOGIN}`,
  `run PIN ${LOGIN}`,
  '-G user@box',
  `-G PIN ${HEAD} user@box bash -s`,
  `spawn ssh PIN ${HEAD} user@box bash -s`,
];
const READ_CALLS = ['-G user@box', `-G PIN ${READ}`, `run PIN ${READ}`];
const CHECK_CALLS = ['probe without a token', 'probe with the token'];

test('a first deploy without the flag: a new name, the same calls, lines and saved entry as with enroll', async (t) => {
  assert.deepStrictEqual(DEFAULT, ['deploy', 'node', 'box', '--ssh', 'user@box', '--repo', 'r', '--branch', 'm']);
  const r = await deploy([...DEFAULT, '--ssh-opt=-4'], {}, t);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(r.calls, [
    `-G ${ACCEPT_NEW} -4 user@box`,
    `-v -o ControlPath=none -o BatchMode=yes ${ACCEPT_NEW} -4 user@box true`,
    '-G user@box',
    `-G PIN ${LOGIN}`,
    `run PIN ${LOGIN}`,
    '-G -4 user@box',
    `-G PIN ${HEAD} -4 user@box bash -s`,
    `spawn ssh PIN ${HEAD} -4 user@box bash -s`,
    '-G user@box',
    `-G PIN ${READ}`,
    `run PIN ${READ}`,
    'probe without a token',
    'probe with the token',
    'save',
  ]);
  assert.deepStrictEqual(linesOf(r), [FIRST_LINE, ...INSTALLER_LINES, READ_LINE, CHECKED_LINE, VERIFIED, ...SAVED]);
  assert.deepStrictEqual(r.probes, [null, TOKEN].map((token) => (
    { dest: 'user@box', port: 7900, token, sshOpts: [], spawnFn: r.spawnFn, sshPin: PIN, sshRunFn: r.sshRunFn, pinDir: r.pinDir })));
  assert.deepStrictEqual(r.store(), {
    current: 'box',
    contexts: {
      other: OTHER,
      box: {
        ssh: 'user@box', webPort: 7901, token: '0123456789abcdef0123456789abcdef0123456789abcdef',
        sshPin: { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 22 },
        deploy: { flavor: 'ssh', host: 'user@box' },
      },
    },
  });
  assert.strictEqual(r.installs[0].stdin, `export PORT='7900' REPO_URL='r' BRANCH='m' CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE_FRESH='token'\n${D.readScript()}`);
});

test('a first deploy without the flag, -o json: the events and their order', async () => {
  const r = await deploy([...DEFAULT, '-o', 'json']);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(eventsOf(r), [
    FIRST_EVENT, ...installerEvents('created', 'gated'),
    { type: 'wire-gate-result', mode: 'enroll', token: 'created', gate: 'gated', anonymous: 'refused', authenticated: 'checked' }, VERIFY,
    { type: 'context', action: 'added', name: 'box', webPort: 7901 },
  ]);
});

test('a first deploy without the flag, --force onto a context for another destination: the context is replaced only after both checks', async (t) => {
  const contexts = { box: { ...OTHER, token: STALE } };
  const seen = [];
  let file = null;
  const look = (when) => seen.push([when, fs.readFileSync(file, 'utf8')]);
  const r = await deploy([...DEFAULT, '--force'], {
    contexts, onInstall: (contextsFile) => { file = contextsFile; },
    readBack: async () => { look('read'); return { code: 0, stdout: Buffer.from(`${TOKEN}\n`) }; },
    anonymous: async () => { look('without'); return refused401(); },
    authenticated: async () => { look('with'); return hello(); },
  }, t);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(r.calls, [...FRESH_CALLS, ...READ_CALLS, ...CHECK_CALLS, 'save']);
  assert.deepStrictEqual(linesOf(r), [FIRST_LINE, ...INSTALLER_LINES, READ_LINE, CHECKED_LINE, VERIFIED, ...UPDATED]);
  assert.deepStrictEqual(seen, [['read', r.before], ['without', r.before], ['with', r.before]]);
  assert.deepStrictEqual(r.store(), { current: 'box', contexts: { box: { ...BARE, token: TOKEN, sshPin: PIN } } });
});

test('a first deploy without the flag, --force and another port onto a context for the same destination', async (t) => {
  const r = await deploy([...DEFAULT, '--force', '--port', '8100'], { contexts: { box: STALE_BOX } }, t);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(r.calls, [...FRESH_CALLS, ...READ_CALLS, ...CHECK_CALLS, 'save']);
  assert.deepStrictEqual(r.probes.map((p) => [p.port, p.token, p.sshPin]), [[8100, null, PIN], [8100, TOKEN, PIN]]);
  assert.deepStrictEqual(linesOf(r), [FIRST_LINE, ...INSTALLER_LINES, READ_LINE, CHECKED_LINE, 'verified — clodex host=box version=1.0.0 on user@box:8100', ...UPDATED]);
  assert.deepStrictEqual(r.store(), { current: 'box', contexts: { box: { ssh: 'user@box', remotePort: 8100, webPort: 8101, token: TOKEN, sshPin: PIN, deploy: DEP } } });
});

for (const [name, extra, opts, message, human, events] of PIN_ROWS) {
  test(`a first deploy without the flag stops before the install: ${name}`, async () => {
    const text = await deploy([...DEFAULT, ...extra], opts);
    assert.deepStrictEqual(linesOf(text), human);
    const json = await deploy([...DEFAULT, ...extra, '-o', 'json'], opts);
    assert.deepStrictEqual(eventsOf(json), [...events, { type: 'error', reason: 'ssh-pin', message }]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [EXIT.CONNECT, `clodexctl: ${message}\n`]);
      assert.strictEqual(discoveries(r).length, 1, 'ENTER: the host key was asked for');
      assert.deepStrictEqual([r.installs, r.probes, r.runs], [[], [], []]);
      unchanged(r);
    }
  });
}

test('a first deploy without the flag installs nothing when the login run returns 255', async () => {
  const text = await deploy([...DEFAULT, '--ssh-opt=-4'], loginExit(255));
  assert.deepStrictEqual(linesOf(text), [FIRST_LINE]);
  const json = await deploy([...DEFAULT, '--ssh-opt=-4', '-o', 'json'], loginExit(255));
  assert.deepStrictEqual(eventsOf(json), [FIRST_EVENT, { type: 'error', reason: 'ssh-pin', message: NO_LOGIN_255 }]);
  for (const r of [text, json]) {
    assert.deepStrictEqual([r.code, r.stderr], [EXIT.CONNECT, `clodexctl: ${NO_LOGIN_255}\n`]);
    assert.deepStrictEqual([logins(r).length, r.installs, r.probes], [1, [], []]);
    unchanged(r);
  }
});

for (const row of [
  {
    name: 'kept and gated', words: ['kept', 'gated'], anonymous: refused401,
    human: ['the node made no new wire token (wire-token: kept, wire-gate: gated)', REFUSED_LINE, KEPT_LINE, ...SAVED_NO_TOKEN],
    events: [result('kept', 'gated', 'refused', 'not-checked'), { type: 'context', action: 'added', name: 'box', webPort: 7901 }, ENROLLMENT],
  },
  {
    name: 'none and open', words: ['none', 'open'], anonymous: hello,
    human: ['the node made no new wire token (wire-token: none, wire-gate: open)', VERIFIED, ...SAVED],
    events: [result('none', 'open', 'answered', 'not-checked'), VERIFY, { type: 'context', action: 'added', name: 'box', webPort: 7901 }],
  },
]) {
  test(`a first deploy without the flag on a node that made no token reads none and saves no pin: ${row.name}`, async (t) => {
    const text = await deploy(DEFAULT, row, t);
    assert.deepStrictEqual(linesOf(text), [FIRST_LINE, ...INSTALLER_LINES, ...row.human]);
    assert.deepStrictEqual(text.calls, [...FRESH_CALLS, 'probe without a token', 'save']);
    const json = await deploy([...DEFAULT, '-o', 'json'], row);
    assert.deepStrictEqual(eventsOf(json), [FIRST_EVENT, ...installerEvents(...row.words), ...row.events]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [0, '']);
      assert.deepStrictEqual([discoveries(r).length, readBacks(r)], [1, []]);
      assert.deepStrictEqual(r.probes, [{ dest: 'user@box', port: 7900, token: null, sshOpts: [], spawnFn: r.spawnFn }]);
      assert.deepStrictEqual(r.store(), { current: 'box', contexts: { other: OTHER, box: BARE } });
    }
  });
}

test('a first deploy without the flag whose read-back gives no token is finished by the same command', async () => {
  const first = await deploy(DEFAULT, UNREADABLE);
  assert.deepStrictEqual([first.code, first.stderr], [EXIT.SERVER, `clodexctl: ${UNSAVED}\n`]);
  assert.match(UNSAVED, /Run this deploy again with the same flags/);
  assert.deepStrictEqual(linesOf(first), [FIRST_LINE, ...INSTALLER_LINES]);
  assert.strictEqual(readBacks(first).length, 1, 'ENTER: the token was asked for');
  unchanged(first);
  const second = await deploy(DEFAULT, { contexts: first.store().contexts, words: ['kept', 'gated'] });
  assert.strictEqual(second.before, first.text);
  assert.deepStrictEqual([second.code, second.stderr], [0, '']);
  assert.deepStrictEqual(linesOf(second), [
    FIRST_LINE, ...INSTALLER_LINES, 'the node made no new wire token (wire-token: kept, wire-gate: gated)', REFUSED_LINE, KEPT_LINE, ...SAVED_NO_TOKEN,
  ]);
  assert.deepStrictEqual(readBacks(second), []);
  assert.deepStrictEqual(second.store(), { current: 'box', contexts: { other: OTHER, box: BARE } });
});

const NOT_READ = 'installed; owner enrollment required: clodexctl patch node --read-wire-token -- box';
const NOT_FIRST_ROWS = [
  ['--no-ctx', ['--no-ctx'], { other: OTHER }, 0, ''],
  ['--no-ctx and --force, the name is for another destination', ['--no-ctx', '--force'], { box: OTHER }, 0, ''],
  ['the name is for the same destination', [], { box: BARE }, EXIT.AUTH, `clodexctl: ${NOT_READ}\n`],
  ['the name is for the same destination, --force', ['--force'], { box: BARE }, EXIT.AUTH, `clodexctl: ${NOT_READ}\n`],
  ['the name is for another destination', [], { box: OTHER }, 0, ''],
];
for (const [name, extra, contexts, exit, error] of NOT_FIRST_ROWS) {
  test(`without the flag this is no first deploy, and no key is captured and no token read: ${name}`, async () => {
    const text = await deploy([...DEFAULT, ...extra], { contexts });
    const json = await deploy([...DEFAULT, ...extra, '-o', 'json'], { contexts });
    assert.deepStrictEqual(eventsOf(json).filter((e) => e.type === 'wire-gate-result').map((e) => e.mode), ['default']);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.stderr], [exit, error]);
      assert.deepStrictEqual([discoveries(r), logins(r), readBacks(r)], [[], [], []]);
      assert.deepStrictEqual(r.calls, [`spawn ssh ${ACCEPT_NEW} user@box bash -s`, 'probe without a token']);
      for (const entry of Object.values(r.store().contexts)) assert.deepStrictEqual([entry.token, entry.sshPin], [undefined, undefined]);
    }
  });
}

test('a dry run without the flag tells a first deploy from another run, and nothing is run', async () => {
  for (const [contexts, extra, line, mode] of [
    [{ other: OTHER }, [], '  wire gate  enroll — a fresh node makes its wire token; this client pins the ssh host key first, then reads and saves the token (no --wire-gate: a first deploy works as enroll)', 'enroll'],
    [{ box: OTHER }, ['--force'], '  wire gate  enroll — a fresh node makes its wire token; this client pins the ssh host key first, then reads and saves the token (no --wire-gate: a first deploy works as enroll)', 'enroll'],
    [{ box: BARE }, [], '  wire gate  default — a host with no installation makes its wire token; this client reads and saves none', null],
  ]) {
    const text = await deploy([...DEFAULT, ...extra, '--dry-run'], { contexts });
    assert.deepStrictEqual(linesOf(text), [
      'dry-run — would deploy to user@box:',
      '  port    7900',
      '  web     socket on a fresh install; an existing node keeps the kind its web.conf names',
      line,
      '  repo    r',
      '  branch  m',
      `  script  ${D.readScript().length} bytes (${D.scriptPath()})`,
      '  context box',
    ]);
    const json = await deploy([...DEFAULT, ...extra, '--dry-run', '-o', 'json'], { contexts });
    assert.deepStrictEqual(eventsOf(json).map((e) => [e.type, e.wireGate]), [['dry-run', mode]]);
    for (const r of [text, json]) {
      assert.deepStrictEqual([r.code, r.calls], [0, []]);
      unchanged(r);
    }
  }
});

test('the token is read back at one place of each module that names the read', () => {
  const src = path.join(__dirname, '..', 'src');
  const files = fs.readdirSync(src).filter((f) => f.endsWith('.js')).sort();
  assert.ok(files.includes('main.js'), 'ENTER: the folder is the one with the verbs');
  const named = files.map((f) => [f, fs.readFileSync(path.join(src, f), 'utf8')]).filter(([, text]) => text.includes('readBackToken'));
  assert.deepStrictEqual(named.map(([f, text]) => [f, text.split('readBackToken(').length - 1]), [['deploy.js', 1], ['verbs.js', 1], ['wire-enroll.js', 1]]);
});

const NO_ENROLL_REFUSAL = "clodexctl: --wire-gate enroll is refused: CLODEX_DEPLOY_NO_ENROLL is set, so this run may not read a node's wire token into a context; nothing was run\n";

test('the no-enroll env takes enrollment away from a deploy and never adds it', async () => {
  const rows = [
    [{}, [], 0, '', ['enroll']],
    [{ CLODEX_DEPLOY_NO_ENROLL: '1' }, [], 0, '', [null]],
    [{ CLODEX_DEPLOY_NO_ENROLL: '' }, [], 0, '', ['enroll']],
    [{ CLODEX_DEPLOY_NO_ENROLL: '1' }, ['--wire-gate', 'enroll'], 2, NO_ENROLL_REFUSAL, []],
    [{ CLODEX_DEPLOY_NO_ENROLL: '1' }, ['--wire-gate', 'node-only'], 0, '', ['node-only']],
  ];
  const none = async () => { throw new Error('a dry run makes no call'); };
  for (const [env, extra, code, stderr, gates] of rows) {
    const contextsFile = path.join(mkTmpRoot('clodexctl-no-enroll-'), 'contexts.json');
    fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: {} }));
    const out = { stdout: '', stderr: '' };
    const got = await run(['deploy', 'node', 'ios', '--ssh', 'user@box', '--force', '--dry-run', '-o', 'json', ...extra], {
      stdout: (s) => (out.stdout += s), stderr: (s) => (out.stderr += s), env, contextsFile,
      spawnFn: none, sshRunFn: none, sshReadFile: none, sshBytesFn: none, probeHello: none, execFn: none,
    });
    assert.deepStrictEqual([got, out.stderr, eventsOf(out).map((e) => e.wireGate)], [code, stderr, gates], JSON.stringify([env, extra]));
  }
});

const OWN_EVENT_ROWS = [
  ['a run that enrolls and succeeds', [], { other: OTHER }, {}, 0, 0, VERIFY],
  ['the enrollment fails and the saved entry of that name holds no token', ['--force'], { box: BARE }, UNREADABLE, EXIT.SERVER, 1, result('created', 'gated', 'not-checked', 'not-checked')],
  ['the enrollment fails and no entry of that name is saved', [], { other: OTHER }, UNREADABLE, EXIT.SERVER, 0, result('created', 'gated', 'not-checked', 'not-checked')],
];
for (const [name, extra, contexts, opts, code, count, present] of OWN_EVENT_ROWS) {
  test(`enroll, -o json, the enrollment event of the run's own context: ${name}`, async () => {
    const r = await deploy([...DEPLOY, ...extra, '-o', 'json'], { ...opts, contexts });
    const events = eventsOf(r);
    assert.deepStrictEqual(events.find((e) => e.type === present.type), present, 'ENTER: the run got that far');
    assert.strictEqual(events.filter((e) => e.type === 'enrollment-required' && e.name === 'box').length, count);
    for (const e of events) if (e.type === 'enrollment-required') assert.deepStrictEqual(e, ENROLLMENT);
    assert.strictEqual(r.code, code, r.stderr);
  });
}
