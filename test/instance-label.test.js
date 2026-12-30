'use strict';
// instance-label.test.js — CLODEX_LABEL, the third of the three env vars that
// let two Clodexes share one box (with CLODEX_HOME and CLODEX_DATA_DIR).
//
// It is the origin an instance presents when it DIALS a peer: that peer tags
// our agents `name@<our label>` and keys their reply outbox by it. Left at the
// default, two instances on one box present the same hostname origin and are
// conflated on every peer they both dial.
//
// Two layers, because either alone is a pin that cannot fail for the right
// reason. resolveSelfLabel's four cases are the policy; the engine case is the
// wiring — SELF_LABEL is not on createEngine's return, it reaches the wire as
// the RemoteServer's `hostLabel`, so that is where a const still hard-coding
// os.hostname() shows up.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine, resolveSelfLabel, thisHostLabel, classifyScutil } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');

function mkLog() {
  const warns = [];
  return { warns, info() {}, error() {}, warn(tag, msg) { warns.push(`${tag} ${msg}`); } };
}

// ── the policy, as a pure function ───────────────────────────────────────────

test('unset CLODEX_LABEL: the hostname, minus a .local suffix', () => {
  const log = mkLog();
  assert.strictEqual(resolveSelfLabel({}, 'box-a.local', log), 'box-a');
  assert.strictEqual(resolveSelfLabel({}, 'box-a', log), 'box-a');
  assert.deepStrictEqual(log.warns, [], 'the default path is not a complaint');
});

test('CLODEX_LABEL=box-b: that, so a second instance on one box is legible', () => {
  const log = mkLog();
  assert.strictEqual(resolveSelfLabel({ CLODEX_LABEL: 'box-b' }, 'shared.local', log), 'box-b');
  assert.strictEqual(resolveSelfLabel({ CLODEX_LABEL: '  box-b  ' }, 'shared.local', log), 'box-b',
    'trimmed: a trailing space in an export block is not part of the name');
  assert.deepStrictEqual(log.warns, []);
});

test('whitespace-only: falls through to the hostname, silently', () => {
  const log = mkLog();
  assert.strictEqual(resolveSelfLabel({ CLODEX_LABEL: '   ' }, 'shared.local', log), 'shared');
  assert.strictEqual(resolveSelfLabel({ CLODEX_LABEL: '' }, 'shared.local', log), 'shared');
  assert.deepStrictEqual(log.warns, [], 'an unset-shaped value is not a mistake worth a warn');
});

test('a value the outbox guard rejects: the hostname, plus one warn naming it', () => {
  // The label becomes an `@origin` suffix AND a path segment under the outbox
  // root, so it must clear the same validOrigin gate a wire-supplied origin
  // does. Each of these passes some looser check and fails that one.
  for (const bad of ['a/b', '..', '.', '../evil', 'has space', 'x'.repeat(65)]) {
    const log = mkLog();
    assert.strictEqual(resolveSelfLabel({ CLODEX_LABEL: bad }, 'shared.local', log), 'shared',
      `${JSON.stringify(bad)} must not reach the wire`);
    assert.strictEqual(log.warns.length, 1, `one warn for ${JSON.stringify(bad)}`);
    assert.match(log.warns[0], /CLODEX_LABEL/);
    assert.ok(log.warns[0].includes(bad.trim()), 'the warn names the rejected value');
    assert.ok(log.warns[0].includes('shared'), 'and the label actually used');
  }
});

test('wireSafeHostname: unset CLODEX_LABEL and a spaced hostname, made wire-safe, else clodex with one warn', () => {
  const log = mkLog();
  assert.strictEqual(resolveSelfLabel({}, 'my host', log), 'my-host');
  assert.strictEqual(resolveSelfLabel({}, 'build--01', log), 'build--01');
  assert.deepStrictEqual(log.warns, []);
  assert.strictEqual(resolveSelfLabel({}, '  ', log), 'clodex');
  assert.strictEqual(log.warns.length, 1);
});

test('a hub whose hostname has a space still lists its own sessions in a spoke roster', () => {
  const { computeRosterFor } = require('../relay-protocol');
  const selfLabel = resolveSelfLabel({}, 'hub team', mkLog());
  const statuses = [{ id: 'dk', label: 'docker', online: true, sessions: [] }];
  const roster = computeRosterFor('dk', statuses, new Set(['dk']), [{ name: 'lead', type: 'claude' }], selfLabel);
  assert.deepStrictEqual(roster, [{ name: 'lead', origin: 'hub-team', type: 'claude' }]);
});

const ADDRESS_WARN = 'peer wire label is address-shaped: it changes when the network does; set CLODEX_LABEL to keep one name';

const READ_WARN = 'peer could not read the fixed host name; the wire label follows the host name';
const LOCAL_WARN = 'peer the local host name is not a usable wire label; the wire label follows the host name';
const UNSET = { unset: true };
const FAILED = { failed: true };

function fakeMac(platform, answers) {
  const reads = [];
  return { reads, platform, read(key) { reads.push(key); return answers[key] || UNSET; } };
}

function mkFullLog() {
  const log = mkLog();
  const infos = [];
  return { ...log, infos, info(tag, msg) { infos.push(`${tag} ${msg}`); } };
}

const LOCAL = { value: 'Made-Up-Mac' };
const BOTH = ['HostName', 'LocalHostName'];

const MAC_ROWS = [
  ['darwin, HostName unset, an address hostname', 'darwin', { LocalHostName: LOCAL }, {}, '192.0.2.7',
    'Made-Up-Mac', BOTH, 'local-host-name', []],
  ['darwin, HostName unset, a suffixed hostname', 'darwin', { LocalHostName: LOCAL }, {}, 'made-up-mac.lan',
    'Made-Up-Mac', BOTH, 'local-host-name', []],
  ['darwin with a fixed HostName', 'darwin', { HostName: { value: 'fixed-name' }, LocalHostName: LOCAL }, {}, 'fixed-name',
    'fixed-name', ['HostName'], 'host-name', []],
  ['darwin, the HostName read failed', 'darwin', { HostName: FAILED, LocalHostName: LOCAL }, {}, '192.0.2.7',
    '192.0.2.7', ['HostName'], 'hostname (lookup failed)', [READ_WARN, ADDRESS_WARN]],
  ['darwin, both unset', 'darwin', {}, {}, 'made-up.local',
    'made-up', BOTH, 'hostname (lookup failed)', [LOCAL_WARN]],
  ['darwin, the LocalHostName read failed', 'darwin', { LocalHostName: FAILED }, {}, 'made-up.local',
    'made-up', BOTH, 'hostname (lookup failed)', [LOCAL_WARN]],
  ['darwin, an unusable LocalHostName', 'darwin', { LocalHostName: { value: 'not a label' } }, {}, 'made up.local',
    'made-up', BOTH, 'hostname (lookup failed)', [LOCAL_WARN]],
  ['linux with a reader', 'linux', { LocalHostName: LOCAL }, {}, 'box-a',
    'box-a', [], 'hostname', []],
  ['CLODEX_LABEL on darwin', 'darwin', { LocalHostName: LOCAL }, { CLODEX_LABEL: 'box-b' }, '192.0.2.7',
    'box-b', [], 'env', []],
  ['linux, an address hostname', 'linux', {}, {}, '192.0.2.7',
    '192.0.2.7', [], 'hostname', [ADDRESS_WARN]],
];

for (const [title, platform, answers, env, hostname, label, reads, source, warns] of MAC_ROWS) {
  test(`wire label through hostSelfLabel and isAddressShaped: ${title}`, () => {
    const log = mkFullLog();
    const mac = fakeMac(platform, answers);
    assert.strictEqual(resolveSelfLabel(env, hostname, log, mac), label);
    assert.deepStrictEqual(mac.reads, reads);
    assert.deepStrictEqual(log.infos, [`peer wire label source: ${source}`]);
    assert.deepStrictEqual(log.warns, warns);
  });
}

const SCUTIL_ROWS = [
  ['a set key', { status: 0, stdout: 'Made-Up-Mac\n', stderr: '' }, { value: 'Made-Up-Mac' }],
  ['an unset key', { status: 1, stdout: '', stderr: 'HostName: not set\n' }, { unset: true }],
  ['success with no output', { status: 0, stdout: '', stderr: '' }, { failed: true }],
  ['a timeout', { status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } }, { failed: true }],
  ['another stderr', { status: 1, stdout: '', stderr: 'made-up failure\n' }, { failed: true }],
];

for (const [title, result, expected] of SCUTIL_ROWS) {
  test(`classifyScutil: ${title}`, () => {
    assert.deepStrictEqual(classifyScutil(result), expected);
  });
}

test('the engine passes the platform and a reader to the label rule', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.match(src, /^const SELF_LABEL = resolveSelfLabel\(process\.env, os\.hostname\(\), log, HOST_MAC\);$/m);
  assert.match(src, /^const HOST_MAC = \{ platform: process\.platform, read: readScutilName \};$/m);
});

// ── the wiring: the const the whole peer wire reads ──────────────────────────

// SELF_LABEL is not on createEngine's return object, so drive the real path:
// stand an engine up, patch RemoteServer to capture its construction options,
// and read `hostLabel` — the field the hello puts on the wire. Patching means
// no socket is ever bound. CLODEX_REMOTE_ENABLE=1 is the documented
// headless-container switch that brings the wire up with no settings write.
function engineHostLabel(label) {
  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  const hadEnable = process.env.CLODEX_REMOTE_ENABLE;
  const hadLabel = process.env.CLODEX_LABEL;
  const tmp = mkTmpRoot('clx-label-');
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  process.env.CLODEX_REMOTE_ENABLE = '1';
  if (label === undefined) delete process.env.CLODEX_LABEL;
  else process.env.CLODEX_LABEL = label;
  const log = mkLog();
  try {
    const engine = createEngine({
      userDataPath: tmp,
      seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') },
      log,
    });
    engine.syncRemoteServer();
  } finally {
    remoteMod.RemoteServer = orig;
    if (hadEnable === undefined) delete process.env.CLODEX_REMOTE_ENABLE;
    else process.env.CLODEX_REMOTE_ENABLE = hadEnable;
    if (hadLabel === undefined) delete process.env.CLODEX_LABEL;
    else process.env.CLODEX_LABEL = hadLabel;
  }
  assert.ok(opts, 'the peer wire was constructed');
  return { hostLabel: opts.hostLabel, warns: log.warns };
}

test('the engine const reads the env: CLODEX_LABEL reaches the wire as hostLabel', () => {
  const hostname = thisHostLabel({}, mkLog());
  assert.strictEqual(engineHostLabel(undefined).hostLabel, hostname,
    'unset → the hostname, exactly as before this variable existed');
  assert.strictEqual(engineHostLabel('box-b').hostLabel, 'box-b');
  assert.strictEqual(engineHostLabel('  ').hostLabel, hostname);
  const bad = engineHostLabel('a/b');
  assert.strictEqual(bad.hostLabel, hostname);
  assert.strictEqual(bad.warns.filter((w) => w.includes('CLODEX_LABEL "a/b"')).length, 1);
});
