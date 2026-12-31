'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const W = require('../src/wire-enroll');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
const no = (reason) => ({ ok: false, reason });

const TOKEN = '0123456789abcdef'.repeat(3);
const BAD_TOKEN = 'tok-made-up-1';
const DEST = 'user@box.example';
const BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U';
const FINGERPRINT = 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0';
const PIN = { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 22 };
const CTX = { ssh: DEST, sshPin: PIN };
const KNOWN_LINE = `box.example ssh-ed25519 ${BLOB}\n`;
const DISCOVERY = { code: 0, stdout: '', stderr: `debug1: Server host key: ssh-ed25519 SHA256:${FINGERPRINT}\r\n` };

const holdsNoToken = (text, label) => {
  for (const token of [TOKEN, BAD_TOKEN]) assert.strictEqual(text.includes(token), false, label);
};

test('the exported names are the fixed ones, and the two texts are literal', () => {
  assert.deepStrictEqual(Object.keys(W).sort(), [
    'READ_TOKEN_COMMAND', 'SSH_EXIT', 'TOKEN_FILE_TEXT', 'bothWayCheck', 'capturePin', 'helloProbe', 'hostKeyEvent', 'hostKeyLine', 'readBackToken',
  ]);
  assert.strictEqual(W.TOKEN_FILE_TEXT, '~/.config/clodex/tokens/remote-token');
  assert.strictEqual(W.READ_TOKEN_COMMAND, 'cat "$HOME/.config/clodex/tokens/remote-token"');
});

test('the installer writes the token this module reads: the same path and the same shape', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'clodex-deploy.sh'), 'utf8');
  assert.ok(script.includes('.config/clodex/tokens/remote-token'));
  const start = script.indexOf('\nwire_token_make() (\n');
  assert.ok(start >= 0, 'ENTER: the function is in the script');
  const body = script.slice(start, script.indexOf('\n)\n', start));
  assert.ok(body.includes('[0-9a-f]{48}'));
});

function ssh({ settings = fixture('G-default.txt'), discovery = DISCOVERY, before = null, after = KNOWN_LINE } = {}) {
  const calls = [];
  return {
    calls,
    run: async (argv) => {
      calls.push(argv);
      return argv[0] === '-G' ? { code: 0, stdout: settings, stderr: '' } : discovery;
    },
    readFile: async (file) => (file === '/home/user/.ssh/known_hosts' ? (calls.length < 2 ? before : after) : null),
  };
}

test('capturePin gives the whole pin with the effective destination', async () => {
  const rows = [
    ['first contact', {}, {}, {
      ok: true,
      sshPin: { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 22 },
      fingerprint: 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0',
      firstContact: true,
    }, ['-G', DEST]],
    ['known, another port', {
      settings: fixture('G-port.txt'), before: `[box.example]:2222 ssh-ed25519 ${BLOB}\n`, after: `[box.example]:2222 ssh-ed25519 ${BLOB}\n`,
    }, { sshArgs: ['-p', '2222'] }, {
      ok: true,
      sshPin: { keyType: 'ssh-ed25519', blob: BLOB, host: 'box.example', user: 'user', port: 2222 },
      fingerprint: 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0',
      firstContact: false,
    }, ['-G', '-p', '2222', DEST]],
  ];
  for (const [label, made, input, expected, settingsCall] of rows) {
    const { run, readFile, calls } = ssh(made);
    assert.deepStrictEqual(await W.capturePin({ dest: DEST, run, readFile, ...input }), expected, label);
    assert.strictEqual(calls.length, 2, label);
    assert.deepStrictEqual(calls[0], settingsCall, label);
  }
});

test('capturePin gives a refusal of the capture back as its reason alone', async () => {
  const other = 'AAAAC3NzaC1lZDI1NTE5AAAAICGWduk7Bf7CKWtUF1mBPPox2CN7lwXbk1O0sPU9oqbl';
  const rows = [
    ['known-host-other-key', { before: `box.example ssh-ed25519 ${other}\n` }],
    ['discovery-failed', { discovery: { code: 255, stdout: '', stderr: '' } }],
    ['jump-host', { settings: fixture('G-jump-host.txt') }],
  ];
  for (const [reason, made] of rows) {
    const { run, readFile } = ssh(made);
    assert.deepStrictEqual(await W.capturePin({ dest: DEST, run, readFile }), no(reason), reason);
  }
});

test('capturePin refuses a destination the contexts file would not take', async () => {
  const rows = [
    ['a blank in the user', /^user user$/m, 'user us er'],
    ['a user that reads as an option', /^user user$/m, 'user -user'],
  ];
  for (const [label, line, changed] of rows) {
    const settings = fixture('G-default.txt').replace(line, changed);
    assert.ok(settings.includes(`\n${changed}\n`), `ENTER: ${label}`);
    const { run, readFile, calls } = ssh({ settings });
    assert.deepStrictEqual(await W.capturePin({ dest: DEST, run, readFile }), no('destination'), label);
    assert.strictEqual(calls.length, 2, label);
  }
});

test('capturePin reads utf8 files by default, and a missing one is no entry', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'we-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const known = path.join(root, 'known');
  const settings = (file) => fixture('G-default.txt')
    .replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${file} ${path.join(root, 'absent')}`)
    .replace(/^globalknownhostsfile .*$/m, `globalknownhostsfile ${path.join(root, 'absent')}`);
  const go = (file, onDiscovery = () => {}) => {
    const { run } = ssh({ settings: settings(file) });
    return W.capturePin({ dest: DEST, run: async (argv) => { if (argv[0] === '-v') onDiscovery(); return run(argv); } });
  };
  const found = { ok: true, sshPin: PIN, fingerprint: FINGERPRINT };
  assert.deepStrictEqual(await go(known, () => fs.writeFileSync(known, KNOWN_LINE)), { ...found, firstContact: true });
  assert.deepStrictEqual(await go(known), { ...found, firstContact: false });
  assert.deepStrictEqual(await go(root), no('known-hosts-unreadable'));
});

test('the host key event and line for a first contact and a known key', () => {
  const rows = [
    [true, `ssh host key of this host, trusted on first use (no entry for it before this run): ssh-ed25519 SHA256:${FINGERPRINT}`],
    [false, `ssh host key of this host, already in your known hosts: ssh-ed25519 SHA256:${FINGERPRINT}`],
  ];
  for (const [firstContact, line] of rows) {
    const input = { sshPin: PIN, fingerprint: FINGERPRINT, firstContact };
    assert.deepStrictEqual(W.hostKeyEvent(input), {
      type: 'ssh-host-key', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, firstContact,
    });
    assert.strictEqual(W.hostKeyLine(input), line);
  }
});

test('readBackToken takes the whole stdout as the token or refuses', async () => {
  const good = { ok: true, token: '0123456789abcdef0123456789abcdef0123456789abcdef' };
  const bad = no('token-unreadable');
  const highBit = Buffer.from(TOKEN);
  highBit[0] |= 0x80;
  const rows = [
    ['with a newline', 0, `${TOKEN}\n`, good],
    ['without a newline', 0, TOKEN, good],
    ['two newlines', 0, `${TOKEN}\n\n`, bad],
    ['a carriage return', 0, `${TOKEN}\r\n`, bad],
    ['a line before it', 0, `welcome\n${TOKEN}\n`, bad],
    ['a line after it', 0, `${TOKEN}\nbye\n`, bad],
    ['a space before it', 0, ` ${TOKEN}\n`, bad],
    ['a space after it', 0, `${TOKEN} \n`, bad],
    ['an empty line before it', 0, `\n${TOKEN}`, bad],
    ['one character short', 0, TOKEN.slice(1), bad],
    ['one character more', 0, `${TOKEN}0`, bad],
    ['upper case', 0, TOKEN.toUpperCase(), bad],
    ['a byte with the high bit set', 0, highBit, bad],
    ['another shape', 0, `${BAD_TOKEN}\n`, bad],
    ['nothing', 0, '', bad],
    ['an exit code', 1, `${TOKEN}\n`, bad],
    ['no exit code', null, `${TOKEN}\n`, bad],
    ['the exit code of ssh itself', 255, '', no('ssh-failed')],
    ['the exit code of ssh itself beside a token', 255, `${TOKEN}\n`, no('ssh-failed')],
  ];
  for (const [label, code, out, expected] of rows) {
    const calls = [];
    const pinnedRun = async (...args) => { calls.push(args); return { code, stdout: Buffer.from(out) }; };
    const opts = { sshOpts: ['-p', '22'], sshRunFn: () => {}, pinDir: '/made/up', runFn: () => {} };
    const result = await W.readBackToken(CTX, { pinnedRun, ...opts });
    assert.deepStrictEqual(result, expected, label);
    assert.deepStrictEqual(calls, [[CTX, 'cat "$HOME/.config/clodex/tokens/remote-token"', opts]], label);
    if (!expected.ok) holdsNoToken(JSON.stringify(result), label);
  }
  const noOutput = await W.readBackToken(CTX, { pinnedRun: async () => ({ code: 0, stdout: undefined }) });
  assert.deepStrictEqual(noOutput, bad);
});

test('readBackToken passes a throw of the pinned run through unchanged', async () => {
  const thrown = new Error('made-up refusal');
  await assert.rejects(W.readBackToken(CTX, { pinnedRun: async () => { throw thrown; } }), (e) => {
    assert.strictEqual(e, thrown);
    assert.strictEqual(e.message, 'made-up refusal');
    return true;
  });
});

test('readBackToken through the real pinned run: the command is the last argument, and a failed run shows no output', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'we-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pinDir = path.join(root, 'pins');
  const sshRunFn = async (args) => {
    const pinned = /^UserKnownHostsFile=(.*)$/.exec(args[2]);
    const file = pinned ? pinned[1] : path.join(root, 'absent');
    const stdout = fixture(pinned ? 'GP-pinned.txt' : 'G-default.txt')
      .replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${file}`)
      .replace(/^globalknownhostsfile .*$/m, `globalknownhostsfile ${pinned ? '/dev/null' : file}`);
    return { code: 0, stdout, stderr: '' };
  };
  const seen = [];
  const runFn = async (args) => { seen.push(args); return { code: 0, stdout: Buffer.from(`${TOKEN}\n`) }; };
  assert.deepStrictEqual(await W.readBackToken(CTX, { sshRunFn, pinDir, runFn }), { ok: true, token: TOKEN });
  assert.strictEqual(seen.length, 1);
  assert.deepStrictEqual(seen[0].slice(-2), [DEST, 'cat "$HOME/.config/clodex/tokens/remote-token"']);

  const failing = async () => { throw new Error(`stdout was ${TOKEN}`); };
  await assert.rejects(W.readBackToken(CTX, { sshRunFn, pinDir, runFn: failing }), (e) => {
    holdsNoToken(e.message);
    return true;
  });
});

const failed = (status) => Object.assign(new Error(`refused with ${TOKEN}`), status === undefined ? {} : { status });

test('bothWayCheck needs the refusal without a token first, then the node with it', async () => {
  const hello = { app: 'clodex', version: '1.0.0' };
  const rows = [
    ['both ways', failed(401), hello, { ok: true, hello: { app: 'clodex', version: '1.0.0' } }, 2],
    ['open to all', hello, hello, no('anonymous-accepted'), 1],
    ['open to all, another app', { token: TOKEN }, hello, no('anonymous-accepted'), 1],
    ['forbidden without a token', failed(403), hello, no('anonymous-check-failed'), 1],
    ['no status without a token', failed(), hello, no('anonymous-check-failed'), 1],
    ['a status that is text', failed('401'), hello, no('anonymous-check-failed'), 1],
    ['a rejection with nothing', null, hello, no('anonymous-check-failed'), 1],
    ['another app', failed(401), { app: 'other', echo: TOKEN }, no('not-clodex'), 2],
    ['no app', failed(401), {}, no('not-clodex'), 2],
    ['no object', failed(401), undefined, no('not-clodex'), 2],
    ['the token refused', failed(401), failed(401), no('token-refused'), 2],
    ['forbidden with the token', failed(401), failed(403), no('token-check-failed'), 2],
    ['no status with the token', failed(401), failed(), no('token-check-failed'), 2],
  ];
  for (const [label, anonymous, withToken, expected, count] of rows) {
    const calls = [];
    const probe = async (token) => {
      calls.push(token);
      const answer = token === null ? anonymous : withToken;
      if (answer === null || answer instanceof Error) throw answer;
      return answer;
    };
    const result = await W.bothWayCheck({ probe, token: TOKEN });
    assert.deepStrictEqual(result, expected, label);
    assert.deepStrictEqual(calls, [null, TOKEN].slice(0, count), label);
    if (!expected.ok) holdsNoToken(JSON.stringify(result), label);
  }
});

test('helloProbe opens the context as it is, asks the hello route with the given token alone, and always closes', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.method, req.url, req.headers.authorization]);
    res.statusCode = req.headers.authorization === `Bearer ${TOKEN}` ? 200 : 401;
    res.end(JSON.stringify(res.statusCode === 200 ? { app: 'clodex' } : { error: 'unauthorized' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const ctx = { ...CTX, token: BAD_TOKEN };
  const opened = [];
  let closed = 0;
  const open = async (...args) => {
    opened.push(args);
    return { baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => { closed++; } };
  };
  const spawnFn = () => {}; const sshRunFn = () => {};
  const probe = W.helloProbe(ctx, { spawnFn, sshRunFn, pinDir: '/made/up', open });
  assert.deepStrictEqual(opened, []);
  await assert.rejects(probe(null), (e) => {
    assert.strictEqual(e.status, 401);
    return true;
  });
  assert.strictEqual(closed, 1);
  assert.deepStrictEqual(await probe(TOKEN), { app: 'clodex' });
  assert.strictEqual(closed, 2);
  assert.deepStrictEqual(seen, [['GET', '/api/peer/hello', undefined], ['GET', '/api/peer/hello', `Bearer ${TOKEN}`]]);
  assert.deepStrictEqual(opened, [[ctx, { spawnFn, sshRunFn, pinDir: '/made/up' }], [ctx, { spawnFn, sshRunFn, pinDir: '/made/up' }]]);
});
