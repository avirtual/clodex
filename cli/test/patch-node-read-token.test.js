'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { run, PARSE_OPTS } = require('../src/main');
const { parse } = require('../src/args');
const D = require('../src/deploy');
const { readTokenCommand } = D;
const { createCtlService } = require('../../ctl-service');

const TOKEN = '0123456789abcdef'.repeat(3);
const OLD_TOKEN = 'tok-made-up-1';
const BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U';
const OTHER_BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAICGWduk7Bf7CKWtUF1mBPPox2CN7lwXbk1O0sPU9oqbl';
const PIN = { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 22 };
const PLAIN = { ssh: 'user@box', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@box' } };
const PINNED = { ...PLAIN, token: OLD_TOKEN, sshPin: PIN };
const NAS = { url: 'http://nas.example:7900', token: 'tok-made-up-2' };
const KNOWN = `box.example ssh-ed25519 ${BLOB}\n`;
const PIN_NAME = '622986cb107e864d873a9e5d782f1967.pin';
const HOST_KEY = 'debug1: Server host key: ssh-ed25519 SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0\r\n';
const HOST_CERT = 'debug1: Server host certificate: ssh-ed25519-cert-v01@openssh.com SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0\r\n';
const HELLO = { app: 'clodex', version: '1.0.0' };
const ARGV = ['patch', 'node', 'box', '--read-wire-token'];

const FIRST_LINE = 'ssh host key of this host, trusted on first use (no entry for it before this run): ssh-ed25519 SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0\n';
const KNOWN_LINE = 'ssh host key of this host, already in your known hosts: ssh-ed25519 SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0\n';
const KEPT_LINE = 'using the ssh host key pin this context holds: ssh-ed25519 SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0\n';
const CHECKED_LINE = 'checked both ways: a call without a token is refused, a call with it is answered\n';

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');

const CAPTURE = ['settings', 'discovery'];
const READ = ['settings', 'pinned settings', 'read'];
const ASK = ['settings', 'pinned settings', 'open'];
const WHOLE = [...READ, ...ASK, 'hello without a token', ...ASK, 'hello with the token'];

const localPort = (args) => {
  if (args.includes('-L')) return args[args.indexOf('-L') + 1].split(':')[0];
  if (args.includes('port-forward')) return Number(args.at(-1).split(':')[0]);
  return Number(JSON.parse(args[args.indexOf('--parameters') + 1]).localPortNumber[0]);
};

function world(t, {
  entry = PLAIN, settings = 'G-default.txt', pinned = 'GP-pinned.txt', discovery = { code: 0, stdout: '', stderr: HOST_KEY },
  before = null, after = KNOWN, onDisk = null, read = { code: 0, stdout: Buffer.from(`${TOKEN}\n`) },
  anonymous = [401, { error: 'unauthorized' }], withToken = [200, HELLO], open = true, arrange = () => {}, onHello = () => {}, secret = null,
} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.clodex', 'cli'), { recursive: true });
  t.mock.method(os, 'homedir', () => home);
  const w = { root, home, events: [], reads: [], opens: [], execs: [], contextsFile: path.join(root, 'contexts.json'), pinDir: path.join(root, 'pins') };
  const known = path.join(root, 'known');
  if (onDisk) fs.writeFileSync(known, onDisk);
  w.text = `${JSON.stringify({ current: 'nas', contexts: { nas: NAS, box: entry } })}\n`;
  fs.writeFileSync(w.contextsFile, w.text, { mode: 0o600 });
  arrange(w);

  const sshRunFn = async (args) => {
    if (args[0] === '-v') {
      w.events.push('discovery');
      return discovery;
    }
    const isPinned = String(args[2]).startsWith('UserKnownHostsFile=');
    w.events.push(isPinned ? 'pinned settings' : 'settings');
    const stdout = isPinned
      ? fixture(pinned).replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${path.join(w.pinDir, PIN_NAME)}`)
      : fixture(settings).replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${known}`).replace(/^globalknownhostsfile .*$/m, `globalknownhostsfile ${path.join(root, 'absent')}`);
    return { code: 0, stdout, stderr: '' };
  };
  const sshReadFile = async (file) => (file === known ? (w.events.includes('discovery') ? after : before) : null);
  const sshBytesFn = async (args) => {
    w.events.push('read');
    w.reads.push(args);
    if (read instanceof Error) throw read;
    return read;
  };
  const execFn = async (cmd, args) => {
    w.execs.push([cmd, ...args]);
    if (secret === null) throw new Error('nothing may run here');
    if (args.includes('ecs')) return { stdout: args.includes('list-tasks') ? 'arn:aws:ecs:made-up:1:task/stack-1/task1\n' : 'task1-77\n' };
    if (secret instanceof Error) throw secret;
    return { stdout: secret };
  };

  const children = new Map();
  const servers = [];
  let pid = 800000;
  const end = (child) => { child.server.close(); child.server.closeAllConnections(); child.emit('exit', 255, null); };
  t.after(() => {
    for (const child of children.values()) end(child);
    for (const server of servers) { server.close(); server.closeAllConnections(); }
  });
  t.mock.method(process, 'kill', (group) => {
    const child = children.get(-group);
    assert.ok(child, 'only a group of this test is signalled');
    children.delete(-group);
    setImmediate(() => end(child));
    return true;
  });
  const spawnFn = (cmd, args) => {
    w.events.push('open');
    w.opens.push([cmd, ...args]);
    const child = new EventEmitter();
    child.pid = ++pid;
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.server = http.createServer((req, res) => {
      assert.strictEqual(`${req.method} ${req.url}`, 'GET /api/peer/hello');
      const sent = req.headers.authorization;
      w.events.push(sent === undefined ? 'hello without a token' : sent === `Bearer ${TOKEN}` ? 'hello with the token' : 'hello with another token');
      onHello(w);
      const [status, body] = sent === undefined ? anonymous : withToken;
      res.statusCode = status;
      res.end(JSON.stringify(body));
    });
    if (open) {
      children.set(child.pid, child);
      servers.push(child.server);
      child.server.listen(localPort(args), '127.0.0.1');
    } else setImmediate(() => child.emit('exit', 255, null));
    return child;
  };

  w.cli = async (argv = ARGV) => {
    let stdout = '', stderr = '';
    const code = await run(argv, {
      stdout: (s) => { stdout += s; }, stderr: (s) => { stderr += s; }, env: {}, contextsFile: w.contextsFile,
      sshRunFn, sshReadFile, sshBytesFn, spawnFn, execFn,
    });
    for (const secret of [TOKEN, OLD_TOKEN, NAS.token]) assert.strictEqual((stdout + stderr).includes(secret), false, 'no token in the output');
    assert.strictEqual(w.opens.flat().concat(w.reads.flat(), w.execs.flat()).some((word) => word.includes(TOKEN)), false, 'no token in a command');
    const text = fs.readFileSync(w.contextsFile, 'utf8');
    return { code, stdout, stderr, unchanged: text === w.text, store: JSON.parse(text) };
  };
  return w;
}

for (const name of ['-h', '-o', '--force']) {
  test(`the printed read-token command reads back context ${name}`, async (t) => {
    const w = world(t, { arrange: (x) => {
      x.text = `${JSON.stringify({ current: 'nas', contexts: { nas: NAS, [name]: PLAIN } })}\n`;
      fs.writeFileSync(x.contextsFile, x.text, { mode: 0o600 });
    } });
    const [program, ...argv] = readTokenCommand(name).split(' ');
    assert.strictEqual(program, 'clodexctl');
    assert.deepStrictEqual(parse(argv, PARSE_OPTS), { _: ['patch', 'node', name], 'read-wire-token': true });
    const r = await w.cli(argv);
    assert.deepStrictEqual([r.code, w.events], [0, [...CAPTURE, ...WHOLE]], r.stderr);
    assert.deepStrictEqual(Object.keys(r.store.contexts), ['nas', name]);
    assert.strictEqual(r.store.contexts[name].token, TOKEN);
    assert.deepStrictEqual(r.store.contexts.nas, NAS);
  });
}

test('a contexts file that warns says so once in a patch node run', async (t) => {
  const w = world(t, { arrange: (x) => fs.chmodSync(x.contextsFile, 0o644) });
  let direct = '';
  const real = process.stderr.write.bind(process.stderr);
  const mocked = t.mock.method(process.stderr, 'write', (s, ...more) => {
    if (!String(s).includes('group/world-readable')) return real(s, ...more);
    direct += s;
    return true;
  });
  const r = await w.cli();
  mocked.mock.restore();
  assert.strictEqual(r.code, 0, r.stderr);
  const count = (r.stderr + direct).split('group/world-readable').length - 1;
  assert.ok(count >= 1, 'ENTER: the warning is printed');
  assert.strictEqual(count, 1);
});

const TAKES = 'patch node takes --read-wire-token';
const NOT_SSH = 'patch node --read-wire-token works on an ssh, helm or fargate context';

const USAGE_ROWS = [
  ['no flag', ['patch', 'node', 'box'], TAKES],
  ['the flag switched off', ['patch', 'node', 'box', '--read-wire-token=false'], TAKES],
  ['--restart alone', ['patch', 'node', 'box', '--restart'], TAKES],
  ['with --arg', [...ARGV, '--arg', 'x'], TAKES],
  ['with --slots', [...ARGV, '--slots', '1'], TAKES],
  ['with --ssh-opt', [...ARGV, '--ssh-opt', '-p2222'], TAKES],
  ['with --force', [...ARGV, '--force'], TAKES],
  ['with --token', [...ARGV, '--token', 'x'], TAKES],
  ['with --ctx', [...ARGV, '--ctx', 'nas'], TAKES],
  ['no name', ['patch', 'node', '--read-wire-token'], 'patch node needs a node name'],
  ['two names', ['patch', 'node', 'box', 'nas', '--read-wire-token'], 'patch node: unexpected argument "nas"'],
  ['an unknown name', ['patch', 'node', 'gone', '--read-wire-token'], 'no such node: gone'],
  ['a name every object has', ['patch', 'node', 'toString', '--read-wire-token'], 'no such node: toString'],
  ['a url context', ['patch', 'node', 'nas', '--read-wire-token'], NOT_SSH],
  ['-o name', [...ARGV, '-o', 'name'], '-o name is only valid on get'],
];

for (const [label, argv, text] of USAGE_ROWS) {
  test(`patch node is refused before any ssh run: ${label}`, async (t) => {
    const w = world(t);
    const r = await w.cli(argv);
    assert.deepStrictEqual([r.code, r.stdout, r.stderr, r.unchanged, w.events], [2, '', `clodexctl: ${text}\n`, true, []]);
  });
}

const ENTRY_ROWS = [
  ['a tunnel', { tunnel: ['faketunnel', '{port}:7900'] }, NOT_SSH],
  ['a docker flavor', { url: 'http://127.0.0.1:7900', deploy: { flavor: 'docker', container: 'clodex-box' } }, NOT_SSH],
  ['an ssm flavor', { ssm: { target: 'i-madeup1' }, deploy: { flavor: 'ssm', target: 'i-madeup1' } }, NOT_SSH],
  ['a fargate block with a stack name that is none', { ssm: { ecs: 'stack-1/stack-1-node' }, deploy: { flavor: 'fargate', stack: '-stack' } }, NOT_SSH],
  ['a pod with a block of another flavor', { kubectl: { target: 'pod/box' }, deploy: { flavor: 'other' } }, NOT_SSH],
  ['a release name that reads as a flag', { kubectl: { target: 'svc/box' }, deploy: { flavor: 'helm', release: '-box' } }, 'helm accepts no release "-box"; nothing was run'],
  ['a namespace that reads as a flag', { kubectl: { target: 'svc/box', namespace: '-ns' } }, 'helm accepts no namespace "-ns"; nothing was run'],
  ['a release and a namespace that read as flags', { kubectl: { target: 'svc/box' }, deploy: { flavor: 'helm', release: '-box', namespace: '-ns' } }, 'helm accepts no release "-box" and no namespace "-ns"; nothing was run'],
  ['a url with a helm block', { url: 'http://box.example:7900', deploy: { flavor: 'helm', release: 'rel-1', namespace: 'ns-1' } }, NOT_SSH],
  ['a tunnel with a fargate block and a valid stack', { tunnel: ['faketunnel', '{port}:7900'], deploy: { flavor: 'fargate', stack: 'stack-1' } }, NOT_SSH],
  ['a helm block with no transport', { deploy: { flavor: 'helm', release: 'rel-1', namespace: 'ns-1' } }, NOT_SSH],
  ['a fargate block whose ssm has no ecs', { ssm: { target: 'i-madeup1' }, deploy: { flavor: 'fargate', stack: 'stack-1' } }, NOT_SSH],
  ['ssh beside a url', { ssh: 'user@box', url: 'http://box.example:7900' }, NOT_SSH],
  ['ssh beside a tunnel', { ssh: 'user@box', tunnel: ['faketunnel', '{port}:7900'] }, NOT_SSH],
  ['ssh beside a pod with a helm block', { ssh: 'user@box', kubectl: { target: 'svc/rel-1' }, deploy: { flavor: 'helm', release: 'rel-1', namespace: 'ns-1' } }, NOT_SSH],
  ['no object', null, NOT_SSH],
  ['a pin that is null', { ssh: 'user@box', sshPin: null }, 'context "sshPin" must be an object with keyType, blob, host, user, port'],
  ['a pin with no key', { ssh: 'user@box', sshPin: { ...PIN, blob: '' } }, 'context "sshPin.blob" must be the public host key of that type, in base64'],
];

for (const [label, entry, text] of ENTRY_ROWS) {
  test(`patch node is refused before any ssh run for a context that holds ${label}`, async (t) => {
    const w = world(t, { entry });
    const r = await w.cli();
    assert.deepStrictEqual([r.code, r.stdout, r.stderr, r.unchanged, w.events, w.execs], [2, '', `clodexctl: ${text}\n`, true, [], []]);
  });
}

const notPinned = (reason) => `the ssh host key of this context could not be pinned (${reason}); nothing was read and the context is unchanged`;
const pinRefused = (reason) => `the ssh host key pin of this context could not be used (${reason}), nothing was sent`;
const UNREADABLE = "the node's wire token could not be read from ~/.config/clodex/tokens/remote-token on that host (token-unreadable): the file is missing, is not a 48-character token the installer made, or the login shell printed other text; the context is unchanged";
const SSH_FAILED = "the pinned ssh call that reads the node's wire token failed (ssh-failed). Possible causes: the login was refused, the host is down, the network is down, or the host key is not the pinned one; the context is unchanged";
const unfinished = (reason) => `the check of the node did not finish (${reason}); the context is unchanged`;
const said = (stdout) => ({ read: { code: 0, stdout: Buffer.from(stdout) } });
const RAN = [...CAPTURE, ...READ];
const ASKED = [...RAN, ...ASK, 'hello without a token'];
const ANSWERED = [...CAPTURE, ...WHOLE];

const FAILURE_ROWS = [
  ['a jump host', { settings: 'G-jump-host.txt' }, 3, '', notPinned('jump-host'), ['settings']],
  ['a proxy command', { settings: 'G-proxy-command.txt' }, 3, '', notPinned('proxy-command'), ['settings']],
  ['KnownHostsCommand', { settings: 'G-known-hosts-command.txt' }, 3, '', notPinned('known-hosts-command'), ['settings']],
  ['DNS host keys', { settings: 'G-dns-trust.txt' }, 3, '', notPinned('dns-trust'), ['settings']],
  ['host key checking off', { settings: 'G-checking-off.txt' }, 3, '', notPinned('checking-off'), ['settings']],
  ['a host certificate', { discovery: { code: 0, stdout: '', stderr: HOST_CERT } }, 3, '', notPinned('host-certificate'), CAPTURE],
  ['a host that does not answer', { discovery: { code: 255, stdout: '', stderr: '' } }, 3, '', notPinned('discovery-failed'), CAPTURE],
  ['another key in the known hosts', { before: `box.example ssh-ed25519 ${OTHER_BLOB}\n` }, 3, '', notPinned('known-host-other-key'), CAPTURE],

  ['a pin folder that is a file', { arrange: (w) => fs.writeFileSync(w.pinDir, '') }, 3, FIRST_LINE, pinRefused('pin-folder'), CAPTURE],
  ['the pinned key revoked', { entry: PINNED, onDisk: `@revoked box.example ssh-ed25519 ${BLOB}\n` }, 3, KEPT_LINE, pinRefused('revoked'), ['settings']],
  ['a read that throws', { read: new Error(`stdout was ${TOKEN}`) }, 3, FIRST_LINE, 'the pinned ssh call of this context did not finish (run-failed); the remote command may have run', RAN],
  ['no token file', { read: { code: 1, stdout: Buffer.from('') } }, 1, FIRST_LINE, UNREADABLE, RAN],
  ['ssh fails in the read under a first pin', { read: { code: 255, stdout: Buffer.from('') } }, 3, FIRST_LINE, SSH_FAILED, RAN],
  ['ssh fails in the read under a kept pin', { entry: PINNED, read: { code: 255, stdout: Buffer.from('') } }, 3, KEPT_LINE, SSH_FAILED, READ],
  ['a login shell that prints', said(`welcome\n${TOKEN}\n`), 1, FIRST_LINE, UNREADABLE, RAN],
  ['a token of another shape', said(`${OLD_TOKEN}\n`), 1, FIRST_LINE, UNREADABLE, RAN],

  ['a wire with no gate', { anonymous: [200, HELLO] }, 1, FIRST_LINE, 'the node answered a call without a token, so its wire has no gate; the token was not saved and the context is unchanged', ASKED],
  ['an error without a token', { anonymous: [500, { error: 'broken' }] }, 1, FIRST_LINE, unfinished('anonymous-check-failed'), ASKED],
  ['a forward that ends', { open: false }, 1, FIRST_LINE, unfinished('anonymous-check-failed'), [...RAN, ...ASK]],
  ['a refused token', { withToken: [401, { error: `not ${TOKEN}` }] }, 1, FIRST_LINE, 'the node refused the token read from its file (the running node uses another one); the context is unchanged', ANSWERED],
  ['an error with the token', { withToken: [500, { error: TOKEN }] }, 1, FIRST_LINE, unfinished('token-check-failed'), ANSWERED],
  ['another service', { withToken: [200, { app: 'other', echo: TOKEN }] }, 1, FIRST_LINE, unfinished('not-clodex'), ANSWERED],
];

for (const [label, made, code, stdout, text, events] of FAILURE_ROWS) {
  test(`patch node --read-wire-token stops and leaves the contexts file as it was: ${label}`, async (t) => {
    const w = world(t, made);
    const r = await w.cli();
    assert.deepStrictEqual([r.code, r.stdout, r.stderr, r.unchanged], [code, stdout, `clodexctl: ${text}\n`, true]);
    assert.deepStrictEqual(w.events, events);
  });
  test(`the same in JSON mode prints no object: ${label}`, async (t) => {
    const w = world(t, made);
    const r = await w.cli([...ARGV, '-o', 'json']);
    assert.deepStrictEqual([r.code, r.stdout, r.stderr, r.unchanged], [code, '', `clodexctl: ${text}\n`, true]);
  });
}

const SUCCESS_ROWS = [
  ['a first pin, trusted on first use', {}, FIRST_LINE, 'enrolled', [...CAPTURE, ...WHOLE], PLAIN],
  ['a first pin of a known key, a held token replaced', { entry: { ...PLAIN, token: OLD_TOKEN }, before: KNOWN }, KNOWN_LINE, 'enrolled', [...CAPTURE, ...WHOLE], PLAIN],
  ['a kept pin, a held token replaced', { entry: PINNED }, KEPT_LINE, 'kept', WHOLE, PLAIN],
];

for (const [label, made, line, pin, events, rest] of SUCCESS_ROWS) {
  test(`patch node --read-wire-token saves token and pin: ${label}`, async (t) => {
    const w = world(t, made);
    const r = await w.cli();
    assert.deepStrictEqual([r.code, r.stdout, r.stderr], [0, `${line}node "box": wire token read and saved; ssh host key pin ${pin}\n${CHECKED_LINE}`, '']);
    assert.deepStrictEqual(r.store, {
      current: 'nas',
      contexts: {
        nas: { url: 'http://nas.example:7900', token: 'tok-made-up-2' },
        box: {
          ...rest,
          token: '0123456789abcdef0123456789abcdef0123456789abcdef',
          sshPin: { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 22 },
        },
      },
    });
    assert.deepStrictEqual(w.events, events);
    const pinned = ['-o', `UserKnownHostsFile=${path.join(w.pinDir, PIN_NAME)}`, '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'StrictHostKeyChecking=yes'];
    assert.strictEqual(w.reads.length, 1);
    assert.deepStrictEqual(w.reads[0].slice(0, 6), pinned);
    assert.deepStrictEqual(w.reads[0].slice(-2), ['user@box', 'cat "$HOME/.config/clodex/tokens/remote-token"']);
    assert.strictEqual(w.opens.length, 2);
    for (const call of w.opens) assert.deepStrictEqual(call.slice(0, 7), ['ssh', ...pinned]);
    assert.deepStrictEqual(fs.readdirSync(path.join(w.home, '.clodex', 'cli')), []);
  });
}

const FINGERPRINT = 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0';
const OBJECT_ROWS = [
  ['a first contact', {}, { name: 'box', token: 'saved', pin: 'enrolled', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, firstContact: true }],
  ['a known key', { before: KNOWN }, { name: 'box', token: 'saved', pin: 'enrolled', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, firstContact: false }],
  ['a kept pin', { entry: PINNED }, { name: 'box', token: 'saved', pin: 'kept', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, firstContact: null }],
];

for (const [label, made, object] of OBJECT_ROWS) {
  test(`-o json prints one object: ${label}`, async (t) => {
    const r = await world(t, made).cli([...ARGV, '-o', 'json']);
    assert.deepStrictEqual([r.code, r.stderr, JSON.parse(r.stdout)], [0, '', object]);
    assert.strictEqual(r.store.contexts.box.token, TOKEN);
  });
}

test('-o yaml prints the same object', async (t) => {
  const r = await world(t).cli([...ARGV, '-o', 'yaml']);
  assert.deepStrictEqual([r.code, r.stderr], [0, '']);
  assert.deepStrictEqual(r.stdout.trim().split('\n').map((l) => l.split(':')[0]), ['name', 'token', 'pin', 'keyType', 'fingerprint', 'firstContact']);
});

const writes = (change) => (w) => {
  if (w.events.at(-1) !== 'hello with the token') return;
  const store = JSON.parse(w.text);
  change(store);
  w.text = JSON.stringify(store);
  fs.writeFileSync(w.contextsFile, w.text);
};

test('a write of another run in the meantime: another node stays, this node changed is a refusal', async (t) => {
  const added = await world(t, { onHello: writes((s) => { s.current = 'box'; s.contexts.lab = { ssh: 'user@lab' }; }) }).cli();
  assert.strictEqual(added.code, 0, added.stderr);
  assert.deepStrictEqual([added.store.current, added.store.contexts.lab, added.store.contexts.box.token], ['box', { ssh: 'user@lab' }, TOKEN]);

  const REFUSED = 'clodexctl: the contexts file holds another entry for this node than when this run started; the token was not saved\n';
  for (const [label, change] of [
    ['another destination', (s) => { s.contexts.box.ssh = 'user@lab'; }],
    ['a pin from another run', (s) => { s.contexts.box.sshPin = { ...PIN, blob: OTHER_BLOB }; }],
    ['deleted', (s) => { delete s.contexts.box; }],
  ]) {
    const r = await world(t, { onHello: writes(change) }).cli();
    assert.deepStrictEqual([r.code, r.stderr, r.unchanged], [1, REFUSED, true], label);
  }
});

const b64 = (value) => Buffer.from(value).toString('base64');
const HELM = { kubectl: { target: 'svc/rel-1', namespace: 'ns-1', context: 'kube-1' }, webPort: 7901, token: OLD_TOKEN, deploy: { flavor: 'helm', release: 'rel-1', namespace: 'ns-1', kubeContext: 'kube-1' } };
const FARGATE = { ssm: { ecs: 'stack-1/stack-1-node', region: 'xx-west-1', profile: 'prof-1' }, webPort: 7901, token: OLD_TOKEN, deploy: { flavor: 'fargate', stack: 'stack-1', region: 'xx-west-1', profile: 'prof-1' } };
const CLOUD_ASKED = ['open', 'hello without a token'];
const CLOUD_WHOLE = [...CLOUD_ASKED, 'open', 'hello with the token'];

const CLOUD_ROWS = [
  ['a helm context with a deploy block', HELM, b64(TOKEN), 0, 'helm', '', 'helm release "rel-1"',
    ['kubectl', '--context', 'kube-1', '-n', 'ns-1', 'get', 'secret', 'rel-1-secrets', '-o', 'jsonpath={.data.wire-token}']],
  ['a service with no deploy block', { kubectl: { target: 'svc/rel-2', namespace: 'ns-2', context: 'kube-2' } }, b64(TOKEN), 0, 'helm',
    'context "box" records no deploy flavor — inferred helm from its kubectl transport (release "rel-2", namespace "ns-2", kube context "kube-2"): the kubectl transport is written by the helm flavor alone\n', 'helm release "rel-2"',
    ['kubectl', '--context', 'kube-2', '-n', 'ns-2', 'get', 'secret', 'rel-2-secrets', '-o', 'jsonpath={.data.wire-token}']],
  ['a pod with no deploy block', { kubectl: { target: 'pod/box' } }, b64(TOKEN), 0, 'helm',
    'context "box" records no deploy flavor — inferred helm from its kubectl transport (release "box", namespace "clodex"): the kubectl transport is written by the helm flavor alone\n', 'helm release "box"',
    ['kubectl', '-n', 'clodex', 'get', 'secret', 'box-secrets', '-o', 'jsonpath={.data.wire-token}']],
  ['a fargate context', FARGATE, `${TOKEN}\n`, 4, 'fargate', '', 'stack "stack-1"',
    ['aws', '--profile', 'prof-1', '--region', 'xx-west-1', 'secretsmanager', 'get-secret-value', '--secret-id', 'stack-1/wire-token', '--query', 'SecretString', '--output', 'text']],
  ['a fargate block without a stack', { ...FARGATE, deploy: { flavor: 'fargate', region: 'xx-west-1', profile: 'prof-1' } }, `${TOKEN}\n`, 4, 'fargate', '', 'stack "box"',
    ['aws', '--profile', 'prof-1', '--region', 'xx-west-1', 'secretsmanager', 'get-secret-value', '--secret-id', 'box/wire-token', '--query', 'SecretString', '--output', 'text']],
];

test('patch node is refused before any run for a fargate block without a stack in a context whose name is no stack name', async (t) => {
  const w = world(t, { arrange: (made) => {
    made.text = `${JSON.stringify({ current: 'nas', contexts: { nas: NAS, 'my.node': { ssm: { ecs: 'stack-1/stack-1-node' }, deploy: { flavor: 'fargate' } } } })}\n`;
    fs.writeFileSync(made.contextsFile, made.text, { mode: 0o600 });
  } });
  const r = await w.cli(['patch', 'node', 'my.node', '--read-wire-token']);
  assert.deepStrictEqual([r.code, r.stdout, r.stderr, r.unchanged, w.events, w.execs], [2, '', `clodexctl: ${NOT_SSH}\n`, true, [], []]);
});

for (const [label, entry, secret, ecsReads, flavor, line, where, argv] of CLOUD_ROWS) {
  const saved = (w, r) => {
    const { token, ...rest } = r.store.contexts.box;
    const { token: _old, ...was } = entry;
    assert.strictEqual(token, '0123456789abcdef0123456789abcdef0123456789abcdef');
    assert.deepStrictEqual(rest, was);
    assert.deepStrictEqual([r.store.current, Object.keys(r.store.contexts)], ['nas', ['nas', 'box']]);
    assert.strictEqual(JSON.stringify(r.store.contexts.nas), JSON.stringify(NAS));
    assert.deepStrictEqual(w.execs[0], argv);
    assert.deepStrictEqual(w.execs.slice(1).map((a) => a.includes('ecs')), Array(ecsReads).fill(true));
    assert.deepStrictEqual(w.events, CLOUD_WHOLE);
  };
  test(`patch node --read-wire-token saves the token alone: ${label}`, async (t) => {
    const w = world(t, { entry, secret });
    const r = await w.cli();
    assert.deepStrictEqual([r.code, r.stdout, r.stderr], [0, `${line}node "box": wire token read from the secret of ${where} and saved\n${CHECKED_LINE}`, '']);
    saved(w, r);
  });
  test(`-o json and -o yaml print three keys: ${label}`, async (t) => {
    const w = world(t, { entry, secret });
    const r = await w.cli([...ARGV, '-o', 'json']);
    assert.deepStrictEqual([r.code, r.stderr, JSON.parse(r.stdout)], [0, '', { name: 'box', token: 'saved', flavor }]);
    saved(w, r);
    const y = await world(t, { entry, secret }).cli([...ARGV, '-o', 'yaml']);
    assert.deepStrictEqual([y.code, y.stderr, y.stdout.trim().split('\n').map((l) => l.split(':')[0])], [0, '', ['name', 'token', 'flavor']]);
  });
}

const FLAVOR_ONLY = { kubectl: { target: 'svc/rel-a', namespace: 'agents', context: 'kube-made-up-1' }, token: OLD_TOKEN, deploy: { flavor: 'helm' } };
const FLAVOR_ONLY_ARGV = ['kubectl', '--context', 'kube-made-up-1', '-n', 'agents', 'get', 'secret', 'rel-a-secrets', '-o', 'jsonpath={.data.wire-token}'];
const withContexts = (contexts) => (x) => {
  x.text = `${JSON.stringify({ current: 'nas', contexts: { nas: NAS, ...contexts } })}\n`;
  fs.writeFileSync(x.contextsFile, x.text, { mode: 0o600 });
};

test('patch node --read-wire-token on a helm block with only the flavor reads the transport\'s release', async (t) => {
  const w = world(t, { secret: b64(TOKEN), arrange: withContexts({ n: FLAVOR_ONLY }) });
  const r = await w.cli(['patch', 'node', 'n', '--read-wire-token']);
  assert.deepStrictEqual([r.code, r.stdout, r.stderr], [0, `node "n": wire token read from the secret of helm release "rel-a" and saved\n${CHECKED_LINE}`, '']);
  assert.deepStrictEqual(w.execs[0], FLAVOR_ONLY_ARGV);
  assert.strictEqual(r.store.contexts.n.token, TOKEN);
});

test('patch node is refused before any run when the transport of a flavor-only helm block names no release helm accepts', async (t) => {
  const bad = { ...FLAVOR_ONLY, kubectl: { target: 'svc/Bad_Name' } };
  const w = world(t, { secret: b64(TOKEN), arrange: withContexts({ bad, n: FLAVOR_ONLY }) });
  const r = await w.cli(['patch', 'node', 'bad', '--read-wire-token']);
  assert.deepStrictEqual([r.code, r.stderr, r.unchanged, w.execs], [2, 'clodexctl: helm accepts no release "Bad_Name"; nothing was run\n', true, []]);
  await w.cli(['patch', 'node', 'n', '--read-wire-token']);
  assert.deepStrictEqual(w.execs, [FLAVOR_ONLY_ARGV]);
});

const SPACED = 'tok-made-up 7';
const childFails = () => Object.assign(new Error(`stdout was ${TOKEN}`), { code: 1, stdout: TOKEN, stderr: 'made-up refusal\n' });
const noChild = () => Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
const CLOUD_KINDS = [
  ['helm', HELM, b64, 'the secret of helm release "rel-1"', 'kubectl get secret rel-1-secrets failed: made-up refusal', 'kubectl: command not found — is kubectl installed and on PATH?'],
  ['fargate', FARGATE, (v) => v, 'the secret of stack "stack-1"', 'aws secretsmanager get-secret-value (wire-token) failed: made-up refusal', 'aws CLI not found — is it installed and on PATH?'],
];

for (const [flavor, entry, encode, where, failed, absent] of CLOUD_KINDS) {
  const good = encode(TOKEN);
  const bad = `the wire token in ${where} is missing, is empty, or holds whitespace or control characters; the context is unchanged`;
  for (const [label, made, code, text, events] of [
    ['the reading command fails', { secret: childFails() }, 1, `the wire token could not be read from ${where} (${failed}); the context is unchanged`, []],
    ['the reading command is not installed', { secret: noChild() }, 3, `the wire token could not be read from ${where} (${absent}); the context is unchanged`, []],
    ['the value is empty', { secret: '\n' }, 1, bad, []],
    ['the value holds whitespace', { secret: encode(SPACED) }, 1, bad, []],
    ['a wire with no gate', { secret: good, anonymous: [200, HELLO] }, 1, 'the node answered a call without a token, so its wire has no gate; the token was not saved and the context is unchanged', CLOUD_ASKED],
    ['a refused token', { secret: good, withToken: [401, { error: `not ${TOKEN}` }] }, 1, `the node refused the token read from ${where}; the context is unchanged`, CLOUD_WHOLE],
    ['an error without a token', { secret: good, anonymous: [500, { error: 'broken' }] }, 1, unfinished('anonymous-check-failed'), CLOUD_ASKED],
    ['a forward that ends', { secret: good, open: false }, 1, unfinished('anonymous-check-failed'), ['open']],
    ['another service', { secret: good, withToken: [200, { app: 'other', echo: TOKEN }] }, 1, unfinished('not-clodex'), CLOUD_WHOLE],
  ]) {
    test(`a ${flavor} context stays as it was: ${label}`, async (t) => {
      for (const more of [[], ['-o', 'json']]) {
        const w = world(t, { entry, ...made });
        const r = await w.cli([...ARGV, ...more]);
        assert.deepStrictEqual([r.code, r.stdout, r.stderr, r.unchanged, w.events], [code, '', `clodexctl: ${text}\n`, true, events]);
        assert.strictEqual(r.stderr.includes(SPACED), false);
      }
    });
  }
}

test('a helm context changed by another run before the save is not saved', async (t) => {
  const r = await world(t, { entry: HELM, secret: b64(TOKEN), onHello: writes((s) => { s.contexts.box.kubectl.namespace = 'ns-9'; }) }).cli();
  assert.deepStrictEqual([r.code, r.stdout, r.stderr, r.unchanged], [1, '', 'clodexctl: the contexts file holds another entry for this node than when this run started; the token was not saved\n', true]);
  assert.deepStrictEqual([r.store.contexts.box.kubectl.namespace, r.store.contexts.box.token], ['ns-9', OLD_TOKEN]);
});

for (const argv of [['info', '--ctx', 'box'], ['describe', 'node', 'box'], ['describe', 'node', 'box', '--test']]) {
  test(`the pins folder of an ordinary call is beside the contexts file of the run: ${argv.join(' ')}`, async (t) => {
    const w = world(t, { entry: PINNED, anonymous: [500, {}] });
    const r = await w.cli(argv);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(w.events, [...ASK, 'hello with another token']);
    assert.deepStrictEqual(fs.readdirSync(w.pinDir), [PIN_NAME]);
    assert.deepStrictEqual(fs.readdirSync(path.join(w.home, '.clodex', 'cli')), []);
  });
}

test('a 401 on an ordinary call reads no token and leaves the contexts file as it was', async (t) => {
  const w = world(t, { entry: PINNED, withToken: [401, { error: 'unauthorized' }] });
  const r = await w.cli(['info', '--ctx', 'box']);
  assert.deepStrictEqual([r.code, r.unchanged, w.reads, w.events], [4, true, [], [...ASK, 'hello with another token']]);
});

test('the ctl tab and an agent there do not run it, and nothing is opened', async (t) => {
  const w = world(t);
  const svc = createCtlService({ contextsFile: w.contextsFile, env: {}, openTransport: () => { throw new Error('opened'); } });
  t.after(() => svc.dispose());
  const b = await svc.run('patch node box --read-wire-token');
  assert.deepStrictEqual([b.exitCode, b.output], [2, 'clodexctl: patch node is not supported (session|testjobs)\n']);
  assert.strictEqual(fs.readFileSync(w.contextsFile, 'utf8'), w.text);
});

for (const [label, entry] of [['helm', HELM], ['fargate', FARGATE]]) {
  test(`the ctl tab and an agent there do not run it for a ${label} context, and nothing is opened`, async (t) => {
    const w = world(t, { entry });
    const ran = [];
    for (const name of ['readReleaseToken', 'readStackToken', 'helmVerifyHello']) t.mock.method(D, name, () => { ran.push(name); throw new Error('ran'); });
    const svc = createCtlService({ contextsFile: w.contextsFile, env: {}, openTransport: () => { throw new Error('opened'); } });
    t.after(() => svc.dispose());
    const b = await svc.run('patch node box --read-wire-token');
    assert.deepStrictEqual([b.exitCode, b.output, ran], [2, 'clodexctl: patch node is not supported (session|testjobs)\n', []]);
    assert.strictEqual(fs.readFileSync(w.contextsFile, 'utf8'), w.text);
  });
}

test('the patch help shows an example of patch node', () => {
  const { text } = require('../src/help').help(['patch']);
  const examples = text.slice(text.indexOf('\nEXAMPLES\n'));
  assert.ok(examples.split('\n').some((l) => l.trim() === 'clodexctl patch node work --read-wire-token'), text);
});
