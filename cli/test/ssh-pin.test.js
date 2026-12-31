'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/ssh-pin');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
const no = (reason) => ({ ok: false, reason });

const A = {
  keyType: 'ssh-ed25519',
  fingerprint: 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0',
  blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U',
};
const B = {
  keyType: 'ssh-ed25519',
  fingerprint: 'P6A5LbSbK4f93PRXWsuhtVSVPTvtuGQUHg2O2EIfJTY',
  blob: 'AAAAC3NzaC1lZDI1NTE5AAAAICGWduk7Bf7CKWtUF1mBPPox2CN7lwXbk1O0sPU9oqbl',
};
const R = {
  keyType: 'ssh-rsa',
  fingerprint: 'qmLEcXwVjmIsT6penocbTYC2+SDst/2PYvNAhJp2Usk',
  blob: 'AAAAB3NzaC1yc2EAAAADAQABAAABAQDgiBtCXZj6op5CCv1FBo9JfrZf/FtAT+padaay94S802SFxP2ttJyq+xKwCA8yBDKcd9h8HCUMo6cGZxL04KnLMPU5Lx6Y9r8K2yBM//w40S7JnQptOsc3IIII2L4IHiAskj8Z2K2FzacoV1ZSK+YUIWXV7OvrcfzmVBleuSr9vY3qR4JDIghU5X0/wSQ+AOL7PJFd5wc4S2TsRm53tGubr8Fh55Y1x5/VGZpv8HuOYDZuQRW/SrBEkep9dvelI9SshLPJscmShRZEORPmPiFwLpgH7ZfUUTAqTtRwTeVeaJy0nfq7wzbe6MoR7NWXKaScyICQAfao1jeK0jKp386P',
};
const E = {
  keyType: 'ecdsa-sha2-nistp256',
  fingerprint: 'fOgLOFt9DtuVPcMgopXZGreG8UBC9rFQQvLJX4Tf6j8',
  blob: 'AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBG2tQtB2rPAhBrAR2KKpdhruUOWcBTEBxyqtUCYXsyHslgz5kAEt1LXKuJ+m10ONYUx/NJHcnjpZYe0ktDKtRfk=',
};
const lineFor = (hosts, key) => `${hosts} ${key.keyType} ${key.blob}\n`;

const PIN_FILE = '/home/user/.clodex/pins/box-1';
const PIN_16 = [
  '-o', 'UserKnownHostsFile=/home/user/.clodex/pins/box-1',
  '-o', 'GlobalKnownHostsFile=/dev/null',
  '-o', 'StrictHostKeyChecking=yes',
  '-o', 'HostKeyAlias=clodex-pin',
  '-o', 'KnownHostsCommand=none',
  '-o', 'VerifyHostKeyDNS=no',
  '-o', 'ControlPath=none',
  '-o', 'UpdateHostKeys=no',
];
const BAD_PIN_PATHS = [
  'relative/pin', '/', '', '~/pin', '/home/user/a b', '/home/user/pin"', '/home/user/%h', '/home/user/$HOME',
  '/home/user/pin\n', '/home/user/pin,x', undefined, null, 7,
];

const DEFAULT_SETTINGS = {
  hostname: 'box.example',
  user: 'user',
  port: 22,
  hostkeyalias: null,
  stricthostkeychecking: 'ask',
  userknownhostsfile: ['/home/user/.ssh/known_hosts', '/home/user/.ssh/known_hosts2'],
  globalknownhostsfile: ['/etc/ssh/ssh_known_hosts', '/etc/ssh/ssh_known_hosts2'],
  knownhostscommand: null,
  verifyhostkeydns: 'false',
  proxyjump: null,
  proxycommand: null,
  revokedhostkeys: 'none',
  controlpath: null,
};

const SETTINGS_ROWS = [
  ['G-default.txt', {}, null, 'box.example'],
  ['G-accept-new.txt', { stricthostkeychecking: 'accept-new' }, null, 'box.example'],
  ['G-checking-off.txt', { stricthostkeychecking: 'false' }, 'checking-off', 'box.example'],
  ['G-dns-trust.txt', { verifyhostkeydns: 'true' }, 'dns-trust', 'box.example'],
  ['G-jump-host.txt', { proxyjump: 'jump.example' }, 'jump-host', 'box.example'],
  ['G-known-hosts-command.txt', { knownhostscommand: '/usr/bin/true' }, 'known-hosts-command', 'box.example'],
  ['G-port.txt', { port: 2222 }, null, '[box.example]:2222'],
  ['G-port-alias.txt', { port: 2222, hostkeyalias: 'box-alias' }, null, 'box-alias'],
  ['G-proxy-command.txt', { proxycommand: '/usr/bin/true' }, 'proxy-command', 'box.example'],
  ['G-revoked-and-two-files.txt', {
    userknownhostsfile: ['/home/user/kh-one', '/abs/kh-two'], revokedhostkeys: '/tmp/revoked-fx',
  }, null, 'box.example'],
];

test('the module requires crypto and nothing else', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ssh-pin.js'), 'utf8');
  const loads = source.match(/\b(?:require|import)\b[^\n]*/g) || [];
  assert.deepStrictEqual(loads, ["require('crypto');"]);
});

test('the exported names are the fixed ones', () => {
  assert.strictEqual(P.PIN_ALIAS, 'clodex-pin');
  assert.deepStrictEqual(Object.keys(P).sort(), [
    'PIN_ALIAS', 'capture', 'checkPin', 'checkPinnedCall', 'discoveryArgv', 'findPinnedEntry', 'fingerprintOf', 'lookupNameOf',
    'parseDiscovery', 'parseEffective', 'pinFileText', 'pinOptions', 'pinnedArgv', 'pinnedCallReason', 'revokedBlob', 'sameDestination',
    'settingsArgv', 'startsWithPin', 'unsupportedReason',
  ]);
});

test('settings output: parsed values, the unsupported reason and the lookup name per fixture', () => {
  assert.strictEqual(SETTINGS_ROWS.length, 10);
  for (const [file, changed, reason, lookupName] of SETTINGS_ROWS) {
    const effective = P.parseEffective(fixture(file));
    assert.deepStrictEqual(effective, { ...DEFAULT_SETTINGS, ...changed }, file);
    assert.strictEqual(P.unsupportedReason(effective), reason, file);
    assert.strictEqual(P.lookupNameOf(effective), lookupName, file);
  }
});

test('settings output without a host name, a user or a usable port is refused', () => {
  const rows = [
    ['port 22\nuser user\n'],
    ['hostname box.example\nport 22\n'],
    ['hostname box.example\nuser user\n'],
    ['hostname box.example\nuser user\nport many\n'],
    ['hostname box.example\nuser user\nport 0\n'],
    ['hostname box.example\nuser user\nport 65536\n'],
    [''], [undefined], [null], [{}],
  ];
  for (const [text] of rows) assert.deepStrictEqual(P.parseEffective(text), no('settings-unreadable'), String(text));
  assert.deepStrictEqual(P.parseEffective('hostname box.example\r\nuser user\r\nport 22\r\n'), no('settings-unreadable'));
});

test('the unsupported reason: every spelling, the none values and the order', () => {
  const rows = [
    [{ stricthostkeychecking: 'false' }, 'checking-off'],
    [{ stricthostkeychecking: 'no' }, 'checking-off'],
    [{ stricthostkeychecking: 'off' }, 'checking-off'],
    [{ stricthostkeychecking: 'true' }, null],
    [{ verifyhostkeydns: 'true' }, 'dns-trust'],
    [{ verifyhostkeydns: 'yes' }, 'dns-trust'],
    [{ verifyhostkeydns: 'ask' }, 'dns-trust'],
    [{ verifyhostkeydns: 'no' }, null],
    [{ knownhostscommand: 'none', proxyjump: 'none', proxycommand: 'none' }, null],
    [{
      stricthostkeychecking: 'no', knownhostscommand: '/x', verifyhostkeydns: 'yes', proxyjump: 'j', proxycommand: 'c',
    }, 'checking-off'],
    [{ knownhostscommand: '/x', verifyhostkeydns: 'yes', proxyjump: 'j', proxycommand: 'c' }, 'known-hosts-command'],
    [{ verifyhostkeydns: 'yes', proxyjump: 'j', proxycommand: 'c' }, 'dns-trust'],
    [{ proxyjump: 'j', proxycommand: 'c' }, 'jump-host'],
    [{ proxycommand: 'c' }, 'proxy-command'],
  ];
  for (const [changed, reason] of rows) {
    assert.strictEqual(P.unsupportedReason({ ...DEFAULT_SETTINGS, ...changed }), reason, JSON.stringify(changed));
  }
  for (const bad of [undefined, null, 'x', no('settings-unreadable')]) {
    assert.strictEqual(P.unsupportedReason(bad), 'settings-unreadable');
  }
});

test('the lookup name is lowercased, and settings without a host are refused', () => {
  assert.strictEqual(P.lookupNameOf({ hostname: 'Box.Example', port: 22 }), 'box.example');
  assert.strictEqual(P.lookupNameOf({ hostname: 'Box.Example', port: 2222 }), '[box.example]:2222');
  assert.strictEqual(P.lookupNameOf({ hostname: 'box.example', port: 22, hostkeyalias: 'Box-Alias' }), 'box-alias');
  for (const bad of [undefined, null, {}]) assert.deepStrictEqual(P.lookupNameOf(bad), no('settings-unreadable'));
});

const KEY_LINE_A = 'debug1: Server host key: ssh-ed25519 SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0';
const KEY_LINE_R = 'debug1: Server host key: ssh-rsa SHA256:qmLEcXwVjmIsT6penocbTYC2+SDst/2PYvNAhJp2Usk';
const AROUND = (...lines) => ['debug1: kex: algorithm: curve25519-sha256', ...lines, 'debug1: Exit status 0', ''].join('\r\n');

test('discovery output: one key line gives the pin facts, anything else a fixed reason', () => {
  const foundA = { keyType: 'ssh-ed25519', fingerprint: 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0' };
  const rows = [
    [{ code: 0, stderr: AROUND(KEY_LINE_A) }, foundA],
    [{ code: 0, stderr: `${KEY_LINE_A}\n` }, foundA],
    [{ code: 0, stderr: AROUND() }, no('no-host-key-line')],
    [{ code: 0, stderr: AROUND(` ${KEY_LINE_A}`) }, no('no-host-key-line')],
    [{ code: 0, stderr: AROUND('debug1: Server host key: ssh-ed25519 MD5:00:11') }, no('no-host-key-line')],
    [{ code: 0, stderr: AROUND(KEY_LINE_A, KEY_LINE_R) }, no('several-host-key-lines')],
    [{ code: 0, stderr: AROUND(KEY_LINE_A, KEY_LINE_A) }, no('several-host-key-lines')],
    [{ code: 255, stderr: AROUND(KEY_LINE_A) }, no('discovery-failed')],
    [{ code: null, stderr: AROUND(KEY_LINE_A) }, no('discovery-failed')],
    [{ code: 0, stderr: AROUND(KEY_LINE_A.replace('ssh-ed25519', 'ssh-ed25519-cert-v01@openssh.com')) }, no('host-certificate')],
    [{ code: 0, stderr: AROUND(KEY_LINE_A.replace('ssh-ed25519', 'ssh-dss')) }, no('key-type')],
    [{ code: 0, stderr: AROUND(KEY_LINE_A.replace('ssh-ed25519', 'sk-ssh-ed25519@openssh.com')) }, no('key-type')],
    [{ code: 0 }, no('no-host-key-line')],
    [undefined, no('discovery-failed')],
    [null, no('discovery-failed')],
  ];
  for (const [i, [result, expected]] of rows.entries()) assert.deepStrictEqual(P.parseDiscovery(result), expected, `row ${i}`);
  for (const keyType of ['ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521']) {
    assert.strictEqual(P.parseDiscovery({ code: 0, stderr: KEY_LINE_A.replace('ssh-ed25519', keyType) }).keyType, keyType);
  }
});

test('fingerprints equal the recorded ones, and a bad blob is refused', () => {
  const recorded = fixture('keys.txt');
  for (const key of [A, B, R, E]) {
    assert.ok(recorded.includes(`type=${key.keyType} fingerprint=SHA256:${key.fingerprint} blob=${key.blob}\n`), 'ENTER: recorded key');
    assert.strictEqual(P.fingerprintOf(key.blob), key.fingerprint);
  }
  for (const bad of ['', 'not base64!', 'AAA', undefined, null, 7]) assert.deepStrictEqual(P.fingerprintOf(bad), no('blob'));
});

test('known-hosts lookup gives the same entries on the plain and the hashed file', () => {
  const plain = fixture('known_hosts.plain');
  const hashed = fixture('known_hosts.hashed');
  assert.ok(plain.includes('\nbox.example ssh-ed25519 ') && plain.includes('\n*.wild.example '), 'ENTER: plain names');
  assert.ok(!hashed.includes('box.example') && hashed.includes('\n|1|') && hashed.includes('\n*.wild.example '), 'ENTER: hashed names');
  const absent = no('no-known-hosts-entry');
  const rows = [
    ['box.example', A, { keyType: A.keyType, blob: A.blob }],
    ['Box.Example', A, { keyType: A.keyType, blob: A.blob }],
    ['[box.example]:2222', A, { keyType: A.keyType, blob: A.blob }],
    ['box-alias', B, { keyType: B.keyType, blob: B.blob }],
    ['other.example', B, { keyType: B.keyType, blob: B.blob }],
    ['box.example', R, { keyType: R.keyType, blob: R.blob }],
    ['box.example', E, { keyType: E.keyType, blob: E.blob }],
    ['box.example', B, absent],
    ['box-alias', A, absent],
    ['[box.example]:2222', R, absent],
    ['[box.example]:2200', A, absent],
    ['a.wild.example', A, absent],
    ['*.wild.example', A, absent],
    ['box.example', { keyType: 'ssh-rsa', fingerprint: A.fingerprint }, absent],
    ['box.example', { keyType: 'ssh-ed25519', fingerprint: R.fingerprint }, absent],
    ['', A, absent],
  ];
  for (const text of [plain, hashed]) {
    for (const [i, [lookupName, { keyType, fingerprint }, expected]] of rows.entries()) {
      assert.deepStrictEqual(P.findPinnedEntry({ texts: [text], lookupName, keyType, fingerprint }), expected, `row ${i}`);
    }
  }
});

test('known-hosts lookup: duplicates, patterns, markers and their order', () => {
  const entryA = { keyType: A.keyType, blob: A.blob };
  const plainA = lineFor('box.example', A);
  const HASHED_BOX = '|1|9a1s55L3NGfMtizUZyhdACcDjHM=|deErdHfPPUjiGCNNLCSHa89Qlnk=';
  assert.ok(fixture('known_hosts.hashed').includes(`\n${HASHED_BOX} ssh-ed25519 `), 'ENTER: hashed item');
  const rows = [
    [[plainA + plainA], entryA],
    [[plainA, plainA], entryA],
    [[plainA, lineFor('box.example', B)], entryA],
    [[plainA.replace(/ /g, '\t').replace('\n', '\r\n')], entryA],
    [[lineFor('OTHER.example,BOX.example', A)], entryA],
    [[lineFor('*.example', A)], no('no-known-hosts-entry')],
    [[lineFor('box.exampl?', A)], no('no-known-hosts-entry')],
    [[lineFor('!box.example', A)], no('no-known-hosts-entry')],
    [[lineFor('box.example,!box.*', A)], no('no-known-hosts-entry')],
    [[lineFor('box.example,!nas.*', A)], entryA],
    [[lineFor('# box.example', A)], no('no-known-hosts-entry')],
    [[lineFor('@other box.example', A)], no('no-known-hosts-entry')],
    [[`box.example ssh-ed25519 ${R.blob}\n`], no('no-known-hosts-entry')],
    [[plainA, lineFor('@revoked nas.example', A)], no('revoked')],
    [[plainA, lineFor('@revoked *', B)], entryA],
    [[lineFor('@revoked *', A)], no('no-known-hosts-entry')],
    [[plainA, lineFor('@cert-authority box.example', B)], no('cert-authority')],
    [[plainA, lineFor(`@cert-authority ${HASHED_BOX}`, B)], no('cert-authority')],
    [[plainA, lineFor('@cert-authority *', B)], no('cert-authority')],
    [[plainA, lineFor('@cert-authority nas.example,B?X.*mpl*', B)], no('cert-authority')],
    [[plainA, lineFor('@cert-authority *.nas.example', B)], entryA],
    [[plainA, lineFor('@cert-authority box.exampl', B)], entryA],
    [[plainA, lineFor('@cert-authority ?box.example', B)], entryA],
    [[lineFor('@cert-authority *.example', B)], no('cert-authority')],
    [[plainA + lineFor('@cert-authority *', B) + lineFor('@revoked *', A)], no('revoked')],
    [[], no('no-known-hosts-entry')],
    [undefined, no('no-known-hosts-entry')],
    [[null, 7], no('no-known-hosts-entry')],
  ];
  for (const [i, [texts, expected]] of rows.entries()) {
    assert.deepStrictEqual(P.findPinnedEntry({
      texts, lookupName: 'box.example', keyType: A.keyType, fingerprint: A.fingerprint,
    }), expected, `row ${i}`);
  }
  assert.deepStrictEqual(P.findPinnedEntry(undefined), no('no-known-hosts-entry'));
  assert.deepStrictEqual(P.findPinnedEntry(null), no('no-known-hosts-entry'));
});

test('the markers file: a certificate authority for the name, and one revoked key', () => {
  const texts = [fixture('known_hosts.markers')];
  assert.ok(texts[0].includes('@cert-authority *.example ') && texts[0].includes('\nbox.example '), 'ENTER: both lines');
  assert.deepStrictEqual(P.findPinnedEntry({
    texts, lookupName: 'box.example', keyType: A.keyType, fingerprint: A.fingerprint,
  }), no('cert-authority'));
  assert.strictEqual(P.revokedBlob({ texts, blob: B.blob }), true);
  assert.strictEqual(P.revokedBlob({ texts, blob: A.blob }), false);
  assert.strictEqual(P.revokedBlob({ texts: [fixture('known_hosts.plain')], blob: B.blob }), false);
  assert.strictEqual(P.revokedBlob({ texts: [lineFor('@cert-authority *', B)], blob: B.blob }), false);
  for (const bad of [undefined, null, { texts }, { texts: ['@revoked\n'], blob: '' }, { blob: B.blob }]) {
    assert.strictEqual(P.revokedBlob(bad), false);
  }
});

test('a pin is a known type and a blob of that type', () => {
  const rows = [
    [A, { ok: true }],
    [R, { ok: true }],
    [E, { ok: true }],
    [{ keyType: 'ssh-ed25519', blob: R.blob }, no('blob')],
    [{ keyType: 'ssh-rsa', blob: A.blob }, no('blob')],
    [{ keyType: 'ssh-dss', blob: A.blob }, no('key-type')],
    [{ keyType: 'ssh-ed25519', blob: `${A.blob}\nbox.example` }, no('blob')],
    [{ keyType: 'ssh-ed25519', blob: `${A.blob} x` }, no('blob')],
    [{ keyType: 'ssh-ed25519', blob: 'AAAA' }, no('blob')],
    [{ keyType: 'ssh-ed25519', blob: 'AAAAC3Nz' }, no('blob')],
    [{ keyType: 'ssh-ed25519' }, no('blob')],
    [{ blob: A.blob }, no('key-type')],
    [undefined, no('key-type')],
    [null, no('key-type')],
  ];
  for (const [i, [pin, expected]] of rows.entries()) {
    assert.deepStrictEqual(P.checkPin(pin), expected, `row ${i}`);
    if (expected.ok === false) assert.deepStrictEqual(P.pinFileText(pin), expected, `row ${i}`);
  }
});

test('the pin file is one line of alias, type and blob', () => {
  assert.strictEqual(
    P.pinFileText({ alias: 'x', keyType: A.keyType, blob: A.blob, fingerprint: 'y' }),
    'clodex-pin ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U\n',
  );
});

test('the pin options are the sixteen fixed items, and head the argv', () => {
  assert.strictEqual(PIN_16.length, 16);
  assert.deepStrictEqual(P.pinOptions(PIN_FILE), PIN_16);
  assert.deepStrictEqual(P.pinnedArgv(PIN_FILE, ['-p', '2222', 'user@box.example']), [...PIN_16, '-p', '2222', 'user@box.example']);
  assert.deepStrictEqual(P.pinnedArgv(PIN_FILE, undefined), PIN_16);
  for (const bad of BAD_PIN_PATHS) {
    assert.deepStrictEqual(P.pinOptions(bad), no('pin-path'), JSON.stringify(bad));
    assert.deepStrictEqual(P.pinnedArgv(bad, ['user@box.example']), no('pin-path'), JSON.stringify(bad));
    assert.strictEqual(P.startsWithPin(PIN_16, bad), false, JSON.stringify(bad));
  }
});

test('an argv starts with the pin only when nothing stands before or inside it', () => {
  const rows = [
    [[...PIN_16, 'user@box.example'], true],
    [PIN_16, true],
    [['-4', ...PIN_16, 'user@box.example'], false],
    [['-o', 'StrictHostKeyChecking=no', ...PIN_16, 'user@box.example'], false],
    [PIN_16.slice(0, 15), false],
    [[...PIN_16.slice(2), ...PIN_16.slice(0, 2)], false],
    [PIN_16.map((item) => item.replace('box-1', 'box-2')), false],
    [[], false],
    [undefined, false],
    [PIN_16.join(' '), false],
  ];
  for (const [i, [argv, expected]] of rows.entries()) assert.strictEqual(P.startsWithPin(argv, PIN_FILE), expected, `row ${i}`);
});

test('destinations are the same only when all four parts are present and equal', () => {
  const base = { host: 'box.example', user: 'user', sshPort: 22, wirePort: 7900 };
  const rows = [
    [base, { ...base }, true],
    [base, { ...base, host: 'BOX.example' }, true],
    [base, { ...base, extra: 1 }, true],
    [base, { ...base, host: 'nas.example' }, false],
    [base, { ...base, user: 'User' }, false],
    [base, { ...base, sshPort: 2222 }, false],
    [base, { ...base, wirePort: 7901 }, false],
    [{ ...base, host: undefined }, { ...base, host: undefined }, false],
    [{ ...base, user: '' }, { ...base, user: '' }, false],
    [{ ...base, sshPort: null }, { ...base, sshPort: null }, false],
    [{ host: 'box.example', user: 'user', sshPort: 22 }, { host: 'box.example', user: 'user', sshPort: 22 }, false],
    [undefined, undefined, false],
    [null, base, false],
  ];
  for (const [i, [a, b, expected]] of rows.entries()) {
    assert.strictEqual(P.sameDestination(a, b), expected, `row ${i}`);
    assert.strictEqual(P.sameDestination(b, a), expected, `row ${i} turned`);
  }
});

const SSH_ARGS = ['-p', '2222', '-i', '/home/user/my key'];
const DEST = 'user@box.example';
const SETTINGS_ARGV = ['-G', '-p', '2222', '-i', '/home/user/my key', 'user@box.example'];
const DISCOVERY_ARGV = [
  '-v', '-o', 'ControlPath=none', '-o', 'BatchMode=yes', '-p', '2222', '-i', '/home/user/my key', 'user@box.example', 'true',
];
const FOUR_FILES = [
  '/home/user/.ssh/known_hosts', '/home/user/.ssh/known_hosts2', '/etc/ssh/ssh_known_hosts', '/etc/ssh/ssh_known_hosts2',
];

test('the settings and discovery argv keep each caller argument whole', () => {
  assert.deepStrictEqual(P.settingsArgv(SSH_ARGS, DEST), SETTINGS_ARGV);
  assert.deepStrictEqual(P.discoveryArgv(SSH_ARGS, DEST), DISCOVERY_ARGV);
});

async function captured({ settings, discovery, files = {}, before = files, ...over }) {
  const calls = [];
  const run = async (argv) => {
    calls.push(['run', argv]);
    const result = argv[0] === '-G' ? settings : discovery;
    if (result instanceof Error) throw result;
    return result;
  };
  const readFile = async (file) => {
    calls.push(['readFile', file]);
    const now = calls.some(([kind, argv]) => kind === 'run' && argv[0] === '-v') ? files : before;
    const text = file in now ? now[file] : null;
    if (text instanceof Error) throw text;
    return text;
  };
  const result = await P.capture({ run, readFile, sshArgs: SSH_ARGS, dest: DEST, ...over });
  return { result, calls };
}

const settingsOf = (file) => ({ code: 0, stdout: fixture(file), stderr: '' });
const discoveryOf = (line) => ({ code: 0, stdout: '', stderr: AROUND(line) });
const readsOf = (count) => FOUR_FILES.slice(0, count).map((file) => ['readFile', file]);
const RUN_BOTH = [['run', SETTINGS_ARGV], ...readsOf(4), ['run', DISCOVERY_ARGV]];

test('capture runs settings, the snapshot reads, discovery and the known-hosts reads in order, and gives the pin', async () => {
  const { result, calls } = await captured({
    settings: settingsOf('G-port.txt'),
    discovery: discoveryOf(KEY_LINE_A),
    files: { '/etc/ssh/ssh_known_hosts': fixture('known_hosts.hashed') },
  });
  assert.deepStrictEqual(calls, [
    ['run', SETTINGS_ARGV], ...FOUR_FILES.map((file) => ['readFile', file]),
    ['run', DISCOVERY_ARGV], ...FOUR_FILES.map((file) => ['readFile', file]),
  ]);
  assert.deepStrictEqual(result, {
    ok: true,
    pin: {
      alias: 'clodex-pin',
      keyType: 'ssh-ed25519',
      blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U',
      fingerprint: 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0',
    },
    effective: { host: 'box.example', user: 'user', sshPort: 2222 },
    lookupName: '[box.example]:2222',
    firstContact: false,
  });
});

test('capture tells first contact from a known key by the files as they were before the discovery run', async () => {
  const [first, second, third, fourth] = FOUR_FILES;
  const plainA = lineFor('box.example', A);
  const plainB = lineFor('box.example', B);
  const HASHED_BOX = '|1|9a1s55L3NGfMtizUZyhdACcDjHM=|deErdHfPPUjiGCNNLCSHa89Qlnk=';
  const found = (firstContact) => ({
    ok: true,
    pin: { alias: 'clodex-pin', keyType: A.keyType, blob: A.blob, fingerprint: A.fingerprint },
    effective: { host: 'box.example', user: 'user', sshPort: 22 },
    lookupName: 'box.example',
    firstContact,
  });
  const rows = [
    ['the negotiated key', { [first]: plainA }, found(false)],
    ['the negotiated key beside another one', { [first]: plainB, [third]: plainA }, found(false)],
    ['no file', {}, found(true)],
    ['only another host', { [first]: lineFor('nas.example', A) }, found(true)],
    ['only a line that excludes the host', { [first]: lineFor('box.example,!box.*', B) }, found(true)],
    ['another key', { [first]: plainB }, no('known-host-other-key')],
    ['another key type, in the last file', { [fourth]: lineFor('nas.example,BOX.example', R) }, no('known-host-other-key')],
    ['another key under a hashed name', { [second]: lineFor(HASHED_BOX, B) }, no('known-host-other-key')],
    ['a revoked line and the entry', { [first]: plainA, [second]: lineFor('@revoked *', A) }, no('revoked')],
    ['a revoked line and no entry', { [second]: lineFor('@revoked *', A) }, no('revoked')],
    ['only a wildcard line', { [first]: lineFor('*.example', B) }, found(true)],
    ['a certificate authority', { [first]: lineFor('@cert-authority *.example', B) }, no('cert-authority')],
  ];
  for (const [label, before, expected] of rows) {
    const { result, calls } = await captured({
      settings: settingsOf('G-default.txt'), discovery: discoveryOf(KEY_LINE_A), before, files: { [first]: plainB + plainA },
    });
    assert.deepStrictEqual(result, expected, label);
    assert.strictEqual(calls.filter(([kind]) => kind === 'run').length, 2, label);
  }
});

test('capture refuses a known-hosts path that is not absolute with no discovery run', async () => {
  const stdout = fixture('G-default.txt').replace('/home/user/.ssh/known_hosts2', 'known_hosts2');
  assert.ok(stdout.includes(' known_hosts2\n'), 'ENTER: a path that is not absolute');
  const { result, calls } = await captured({ settings: { code: 0, stdout }, discovery: discoveryOf(KEY_LINE_A) });
  assert.deepStrictEqual(result, no('known-hosts-path'));
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls, [['run', SETTINGS_ARGV]]);
});

test('capture: each refusal, with exactly the calls made before it', async () => {
  const good = {
    settings: settingsOf('G-default.txt'),
    discovery: discoveryOf(KEY_LINE_A),
    files: { [FOUR_FILES[0]]: fixture('known_hosts.plain') },
  };
  const control = await captured(good);
  assert.strictEqual(control.result.ok, true, 'ENTER: the unchanged input is captured');

  const one = RUN_BOTH.slice(0, 1);
  const snapshot = (count) => [...one, ...readsOf(count)];
  const reads = (count) => [...RUN_BOTH, ...readsOf(count)];
  const relative = { code: 0, stdout: fixture('G-default.txt').replace('/etc/ssh/ssh_known_hosts2', 'known_hosts2') };
  assert.ok(relative.stdout.includes(' known_hosts2\n'), 'ENTER: a path that is not absolute');
  const denied = new Error('EACCES: /home/user/.ssh/known_hosts2');
  const rows = [
    ['settings-unreadable', { settings: { code: 255, stdout: fixture('G-default.txt') } }, one],
    ['settings-unreadable', { settings: { code: 0, stdout: 'garbage' } }, one],
    ['settings-unreadable', { settings: undefined }, one],
    ['settings-unreadable', { settings: new Error('spawn failed') }, one],
    ['settings-unreadable', { sshArgs: '-p 2222' }, []],
    ['settings-unreadable', { sshArgs: ['-p', 2222] }, []],
    ['settings-unreadable', { dest: '' }, []],
    ['settings-unreadable', { dest: '-oProxyCommand=x' }, []],
    ['settings-unreadable', { run: undefined }, []],
    ['settings-unreadable', { readFile: undefined }, []],
    ['checking-off', { settings: settingsOf('G-checking-off.txt') }, one],
    ['known-hosts-command', { settings: settingsOf('G-known-hosts-command.txt') }, one],
    ['dns-trust', { settings: settingsOf('G-dns-trust.txt') }, one],
    ['jump-host', { settings: settingsOf('G-jump-host.txt') }, one],
    ['proxy-command', { settings: settingsOf('G-proxy-command.txt') }, one],
    ['discovery-failed', { discovery: { code: 255, stderr: KEY_LINE_A } }, RUN_BOTH],
    ['discovery-failed', { discovery: new Error('spawn failed') }, RUN_BOTH],
    ['no-host-key-line', { discovery: { code: 0, stderr: '' } }, RUN_BOTH],
    ['several-host-key-lines', { discovery: discoveryOf(`${KEY_LINE_A}\n${KEY_LINE_R}`) }, RUN_BOTH],
    ['host-certificate', { discovery: discoveryOf(KEY_LINE_A.replace('ssh-ed25519', 'ssh-ed25519-cert-v01@openssh.com')) }, RUN_BOTH],
    ['key-type', { discovery: discoveryOf(KEY_LINE_A.replace('ssh-ed25519', 'ssh-dss')) }, RUN_BOTH],
    ['known-hosts-path', { settings: relative }, one],
    ['known-hosts-unreadable', { files: { ...good.files, [FOUR_FILES[1]]: denied } }, snapshot(2)],
    ['known-hosts-unreadable', { files: { ...good.files, [FOUR_FILES[2]]: 7 } }, snapshot(3)],
    ['known-hosts-unreadable', { before: good.files, files: { ...good.files, [FOUR_FILES[1]]: denied } }, reads(2)],
    ['known-hosts-unreadable', { before: good.files, files: { ...good.files, [FOUR_FILES[2]]: 7 } }, reads(3)],
    ['no-known-hosts-entry', { files: {} }, reads(4)],
    ['cert-authority', { files: { [FOUR_FILES[3]]: fixture('known_hosts.markers') } }, reads(4)],
    ['revoked', { files: { ...good.files, [FOUR_FILES[3]]: lineFor('@revoked *', A) } }, reads(4)],
  ];
  for (const [i, [reason, changed, calls]] of rows.entries()) {
    const seen = await captured({ ...good, ...changed });
    assert.deepStrictEqual(seen.result, no(reason), `row ${i}`);
    assert.deepStrictEqual(seen.calls, calls, `row ${i}`);
  }
  assert.deepStrictEqual(await P.capture(undefined), no('settings-unreadable'));
  assert.deepStrictEqual(await P.capture(null), no('settings-unreadable'));
});

test('a certificate line refuses the discovery, with or without a key line', () => {
  const certLine = 'debug1: Server host certificate: ssh-ed25519-cert-v01@openssh.com SHA256:DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0';
  for (const lines of [[certLine], [certLine, KEY_LINE_A], [KEY_LINE_A, certLine]]) {
    assert.deepStrictEqual(P.parseDiscovery({ code: 0, stderr: AROUND(...lines) }), no('host-certificate'), lines.join(' | '));
  }
});

test('a negated item keeps a certificate authority line from naming the host', () => {
  const texts = [lineFor('box.example', A) + lineFor('other.example', A) + lineFor('@cert-authority *.example,!box.example', B)];
  const rows = [
    ['box.example', { keyType: A.keyType, blob: A.blob }],
    ['other.example', no('cert-authority')],
  ];
  for (const [lookupName, expected] of rows) {
    assert.deepStrictEqual(P.findPinnedEntry({
      texts, lookupName, keyType: A.keyType, fingerprint: A.fingerprint,
    }), expected, lookupName);
  }
});

const CALL_PIN = '/home/user/.clodex/cli/pins/box.pin';
const CALL_DEST = { host: 'box.example', user: 'user', sshPort: 22 };
const CALL_ROWS = [
  ['GP-pinned.txt', 22, null],
  ['GP-revoked-after.txt', 22, null],
  ['GP-controlpath-after.txt', 22, null],
  ['GP-alias-after.txt', 22, null],
  ['GP-S-after.txt', 22, 'control-path'],
  ['GP-S-joined.txt', 22, 'control-path'],
  ['GP-S-clustered.txt', 22, 'control-path'],
  ['GP-J-after.txt', 22, 'jump-host'],
  ['GP-proxycommand-after.txt', 22, 'proxy-command'],
  ['GP-p-after.txt', 22, 'destination'],
  ['GP-l-after.txt', 22, 'destination'],
  ['GP-hostname-after.txt', 22, 'destination'],
  ['GP-checking-before.txt', 22, 'checking'],
  ['GP-pinned-port.txt', 22, 'destination'],
  ['GP-pinned-port.txt', 2222, null],
];

test('the pinned call reason for each real settings output', () => {
  assert.strictEqual(CALL_ROWS.filter((row) => row[2] === null).length, 5, 'ENTER: null rows');
  assert.strictEqual(CALL_ROWS.filter((row) => row[2] === 'control-path').length, 3, 'ENTER: control-path rows');
  for (const [file, sshPort, reason] of CALL_ROWS) {
    const effective = P.parseEffective(fixture(file));
    assert.strictEqual(P.pinnedCallReason(effective, { ...CALL_DEST, sshPort, pinFilePath: CALL_PIN }), reason, `${file} ${sshPort}`);
  }
});

const PINNED_SETTINGS = {
  ...DEFAULT_SETTINGS,
  hostkeyalias: 'clodex-pin',
  stricthostkeychecking: 'true',
  userknownhostsfile: [CALL_PIN],
  globalknownhostsfile: ['/dev/null'],
};

test('the pinned call reason is the first failing key in the fixed order', () => {
  const rows = [
    [{}, null],
    [{ hostname: 'Box.Example', stricthostkeychecking: 'yes', verifyhostkeydns: 'no' }, null],
    [{ controlpath: 'none', knownhostscommand: 'none', proxyjump: 'none', proxycommand: 'none' }, null],
    [{ userknownhostsfile: [CALL_PIN, '/x'], globalknownhostsfile: ['/x'], port: 1 }, 'pin-file'],
    [{ globalknownhostsfile: ['/dev/null', '/x'], stricthostkeychecking: 'ask', port: 1 }, 'global-file'],
    [{ stricthostkeychecking: 'accept-new', hostkeyalias: null, port: 1 }, 'checking'],
    [{ hostkeyalias: 'other', knownhostscommand: '/x', port: 1 }, 'alias'],
    [{ knownhostscommand: '/x', verifyhostkeydns: 'ask', port: 1 }, 'known-hosts-command'],
    [{ verifyhostkeydns: 'ask', controlpath: '/x', port: 1 }, 'dns-trust'],
    [{ controlpath: '/x', proxyjump: 'j', port: 1 }, 'control-path'],
    [{ proxyjump: 'j', proxycommand: 'c', port: 1 }, 'jump-host'],
    [{ proxycommand: 'c', port: 1 }, 'proxy-command'],
    [{ user: 'User' }, 'destination'],
  ];
  for (const [i, [changed, reason]] of rows.entries()) {
    assert.strictEqual(P.pinnedCallReason({ ...PINNED_SETTINGS, ...changed }, { ...CALL_DEST, pinFilePath: CALL_PIN }), reason, `row ${i}`);
  }
  assert.strictEqual(P.pinnedCallReason(undefined, undefined), 'pin-file');
  assert.strictEqual(P.pinnedCallReason(PINNED_SETTINGS, { pinFilePath: CALL_PIN }), 'destination');
});

const CALL_ARGV = [
  '-o', 'UserKnownHostsFile=/home/user/.clodex/cli/pins/box.pin',
  '-o', 'GlobalKnownHostsFile=/dev/null',
  '-o', 'StrictHostKeyChecking=yes',
  '-o', 'HostKeyAlias=clodex-pin',
  '-o', 'KnownHostsCommand=none',
  '-o', 'VerifyHostKeyDNS=no',
  '-o', 'ControlPath=none',
  '-o', 'UpdateHostKeys=no',
  'user@box.example', 'true',
];

async function checked(answer, over = {}) {
  const calls = [];
  const run = async (argv) => {
    calls.push(argv);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const result = await P.checkPinnedCall({ run, pinFilePath: CALL_PIN, argv: CALL_ARGV, destination: CALL_DEST, ...over });
  return { result, calls };
}

test('a pinned call is checked by one settings run on the exact argv', async () => {
  assert.deepStrictEqual(await checked(settingsOf('GP-pinned.txt')), { result: { ok: true }, calls: [['-G', ...CALL_ARGV]] });
});

test('a pinned call check refuses with a fixed reason and runs nothing further', async () => {
  const one = [['-G', ...CALL_ARGV]];
  for (const argv of [['-4', ...CALL_ARGV], undefined]) {
    assert.deepStrictEqual(await checked(settingsOf('GP-pinned.txt'), { argv }), { result: no('not-pinned'), calls: [] });
  }
  const rows = [
    [{ code: 255, stdout: fixture('GP-pinned.txt') }, 'settings-unreadable'],
    [{ code: 0, stdout: 'garbage' }, 'settings-unreadable'],
    [undefined, 'settings-unreadable'],
    [new Error('spawn /home/user/ssh failed'), 'settings-unreadable'],
    [settingsOf('GP-S-after.txt'), 'control-path'],
  ];
  for (const [i, [answer, reason]] of rows.entries()) {
    assert.deepStrictEqual(await checked(answer), { result: no(reason), calls: one }, `row ${i}`);
  }
  assert.deepStrictEqual(await P.checkPinnedCall(undefined), no('not-pinned'));
});

test('a key printed with a blank value is kept', () => {
  const head = 'hostname box.example\nuser user\nport 22\n';
  assert.deepStrictEqual(P.parseEffective(`${head}controlpath \ncontrolpath none\n`), no('settings-unreadable'));
  assert.strictEqual(P.parseEffective(`${head}controlpath\n`).controlpath, '');
  assert.deepStrictEqual(P.parseEffective(`${head}userknownhostsfile \n`).userknownhostsfile, []);
  assert.deepStrictEqual(P.parseEffective(`${head}globalknownhostsfile   \n`).globalknownhostsfile, []);
  for (const text of ['hostname \nuser user\nport 22\n', 'hostname box.example\nuser \nport 22\n', 'hostname box.example\nuser user\nport \n']) {
    assert.deepStrictEqual(P.parseEffective(text), no('settings-unreadable'), JSON.stringify(text));
  }
  assert.deepStrictEqual(P.parseEffective(`hostname \n${head}`), no('settings-unreadable'));
});

test('a blank value refuses the pinned call with the reason of its key', () => {
  const reasonOf = (text) => P.pinnedCallReason(P.parseEffective(text), { ...CALL_DEST, pinFilePath: CALL_PIN });
  assert.strictEqual(reasonOf(fixture('GP-pinned.txt')), null);
  assert.strictEqual(reasonOf(fixture('GP-S-empty.txt')), 'control-path');
  assert.strictEqual(reasonOf(fixture('GP-S-blank.txt')), 'control-path');
  const rows = [
    ['knownhostscommand ', 'known-hosts-command'],
    ['proxyjump ', 'jump-host'],
    ['proxycommand ', 'proxy-command'],
  ];
  for (const [line, reason] of rows) {
    assert.strictEqual(reasonOf(`${fixture('GP-pinned.txt')}\n${line}\n`), reason, line);
  }
});

test('a blank value is refused on the capture side', () => {
  const rows = [
    ['knownhostscommand ', 'known-hosts-command'],
    ['proxyjump ', 'jump-host'],
    ['proxycommand ', 'proxy-command'],
  ];
  for (const [line, reason] of rows) {
    assert.strictEqual(P.unsupportedReason(P.parseEffective(`${fixture('G-default.txt')}\n${line}\n`)), reason, line);
  }
});

test('a pinned call check refuses a blank control path and a destination that differs or is missing', async () => {
  const rows = [
    ['GP-S-empty.txt', {}, 'control-path'],
    ['GP-p-after.txt', {}, 'destination'],
    ['GP-pinned.txt', { destination: undefined }, 'destination'],
  ];
  for (const [file, over, reason] of rows) {
    assert.deepStrictEqual((await checked(settingsOf(file), over)).result, no(reason), `${file} ${reason}`);
  }
});

test('a settings value that only looks like none, or a second printed line, refuses the pinned call', async () => {
  const rows = [
    ['GP-S-none-blank.txt', 'control-path'],
    ['GP-S-blank-none.txt', 'control-path'],
    ['GP-S-cr.txt', 'control-path'],
    ['GP-b-inject.txt', 'settings-unreadable'],
  ];
  for (const [file, reason] of rows) {
    assert.deepStrictEqual((await checked(settingsOf(file))).result, no(reason), file);
  }
});

function changedPinned(from, to) {
  const text = fixture('GP-pinned.txt');
  const changed = text.replace(from, to);
  assert.notStrictEqual(changed, text, `ENTER: ${from}`);
  return changed;
}

test('settings text outside the line grammar, or with a read key twice, is refused', async () => {
  const rows = [
    ['value ends in a carriage return', /^(?=port )/m, 'controlpath none\r\n', 'control-path'],
    ['line starts with a blank', /^(?=port )/m, ' controlpath /tmp/x\n', 'settings-unreadable'],
    ['tab after the key', /^(?=port )/m, 'controlpath\t/tmp/x\n', 'settings-unreadable'],
    ['hostname twice', /^hostname .*\n/m, '$&$&', 'settings-unreadable'],
    ['userknownhostsfile twice', /^userknownhostsfile .*\n/m, '$&$&', 'settings-unreadable'],
  ];
  for (const [name, from, to, reason] of rows) {
    const answer = { code: 0, stdout: changedPinned(from, to) };
    assert.deepStrictEqual((await checked(answer)).result, no(reason), name);
  }
});

test('a key the library does not read may repeat', () => {
  const plain = P.parseEffective(fixture('GP-pinned.txt'));
  assert.strictEqual(plain.hostname, 'box.example', 'ENTER: the unchanged text is read');
  const rows = [
    [/^identityfile .*\n/m, '$&$&'],
    [/^(?=port )/m, 'sendenv LANG\nsendenv LANG\n'],
  ];
  for (const [from, to] of rows) assert.deepStrictEqual(P.parseEffective(changedPinned(from, to)), plain, String(from));
});

test('a repeated line of any key the parser reads is refused', () => {
  const text = fixture('GP-pinned.txt');
  const keys = Object.keys(P.parseEffective(text));
  for (const key of keys) {
    const line = `${key} ${key === 'port' ? '22' : 'x'}\n`;
    assert.deepStrictEqual(P.parseEffective(`${text}${line}${line}`), no('settings-unreadable'), key);
  }
  assert.ok(keys.length > 10, `ENTER: ${keys.length} keys`);
});

test('a pinned call with a control character or a non-string argument runs nothing', async () => {
  const rows = [
    ['line feed', 'a\nb'],
    ['carriage return', 'a\rb'],
    ['tab', 'a\tb'],
    ['nul', 'a\u0000b'],
    ['delete', 'a\u007fb'],
    ['unit separator', 'a\u001fb'],
    ['non-string', 7],
  ];
  for (const [name, item] of rows) {
    const argv = [...CALL_ARGV, item];
    assert.deepStrictEqual(await checked(settingsOf('GP-pinned.txt'), { argv }), { result: no('argv-control'), calls: [] }, name);
  }
  const plain = await checked(settingsOf('GP-pinned.txt'), { argv: [...CALL_ARGV, 'a b'] });
  assert.deepStrictEqual(plain.result, { ok: true });
  assert.strictEqual(plain.calls.length, 1);
});

test('capture with a control character in an option or the destination runs nothing', async () => {
  const rows = [
    ['line feed', { sshArgs: ['-b', 'a\nb'] }],
    ['carriage return', { sshArgs: ['-b', 'a\rb'] }],
    ['tab', { sshArgs: ['-b', 'a\tb'] }],
    ['nul', { sshArgs: ['-b', 'a\u0000b'] }],
    ['delete', { sshArgs: ['-b', 'a\u007fb'] }],
    ['destination', { dest: 'user@box.example\n' }],
  ];
  for (const [name, changed] of rows) {
    const seen = await captured({ settings: settingsOf('G-default.txt'), ...changed });
    assert.deepStrictEqual(seen, { result: no('argv-control'), calls: [] }, name);
  }
});
