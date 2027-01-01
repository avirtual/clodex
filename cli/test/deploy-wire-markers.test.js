'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const D = require('../src/deploy');
const { EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const BASE = "export PORT='7900' REPO_URL='r' BRANCH='m'";
const B = { port: 7900, repo: 'r', branch: 'm' };

const PREAMBLE_ROWS = [
  ['neither', {}, `${BASE}\n`],
  ['wireGate token', { wireGate: 'token' }, `${BASE} CLODEX_WIRE_GATE='token'\n`],
  ['wireGate rotate', { wireGate: 'rotate' }, `${BASE} CLODEX_WIRE_GATE='rotate'\n`],
  ['wireGate decline', { wireGate: 'decline' }, `${BASE} CLODEX_WIRE_GATE='decline'\n`],
  ['wireGateFresh token', { wireGateFresh: 'token' }, `${BASE} CLODEX_WIRE_GATE_FRESH='token'\n`],
  ['both after the web page inputs', { wireGate: 'rotate', wireGateFresh: 'token', webPage: 'port', webPageFresh: 'socket', noWirescope: true },
    `${BASE} CLODEX_WEB_PAGE='port' CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE='rotate' CLODEX_WIRE_GATE_FRESH='token' CLODEX_NO_WIRESCOPE='1'\n`],
];

for (const [name, extra, want] of PREAMBLE_ROWS) {
  test(`buildPreamble wire inputs: ${name}`, () => {
    assert.strictEqual(D.buildPreamble({ ...B, ...extra }), want);
  });
}

test('buildPreamble wire inputs: a wrong value throws', () => {
  assert.throws(() => D.buildPreamble({ ...B, wireGate: 'open' }), { exitCode: EXIT.USAGE, message: 'wireGate must be token, rotate or decline' });
  assert.throws(() => D.buildPreamble({ ...B, wireGateFresh: 'rotate' }), { exitCode: EXIT.USAGE, message: 'wireGateFresh must be token' });
});

const MARKER_ROWS = [
  ['::wire-token created', { type: 'wire-token', state: 'created' }],
  ['::wire-token rotated', { type: 'wire-token', state: 'rotated' }],
  ['::wire-token kept', { type: 'wire-token', state: 'kept' }],
  ['::wire-token declined', { type: 'wire-token', state: 'declined' }],
  ['::wire-token other', { type: 'wire-token', state: 'other' }],
  ['::wire-token none', { type: 'wire-token', state: 'none' }],
  ['::wire-gate gated', { type: 'wire-gate', state: 'gated' }],
  ['::wire-gate open', { type: 'wire-gate', state: 'open' }],
  ['::wire-gate stopped', { type: 'wire-gate', state: 'stopped' }],
  ['::wire-gate open-not-stopped', { type: 'wire-gate', state: 'open-not-stopped' }],
  ['::wire-token gated', { type: 'log', text: '::wire-token gated' }],
  ['::wire-gate created', { type: 'log', text: '::wire-gate created' }],
  ['::wire-token', { type: 'log', text: '::wire-token' }],
  ['::wire-gate', { type: 'log', text: '::wire-gate' }],
  ['::wire-token kept kept', { type: 'log', text: '::wire-token kept kept' }],
  ['::wire-gate open now', { type: 'log', text: '::wire-gate open now' }],
  ['::wire-gate closed', { type: 'log', text: '::wire-gate closed' }],
];

for (const [line, want] of MARKER_ROWS) {
  test(`parseMarker: ${line}`, () => {
    assert.deepStrictEqual(D.parseMarker(line), want);
  });
}

const WIRE_LINES = ['::wire-token created', '::wire-gate gated', '::wire-token kept', '::wire-gate open'];

function fakeSsh(rec, lines) {
  return () => {
    const child = new EventEmitter();
    child.pid = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      on: () => {},
      write: (s) => { rec.stdin += s; },
      end: () => setImmediate(() => {
        for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
      }),
    };
    child.kill = () => {};
    return child;
  };
}

function tmpCtxFile() { return path.join(mkTmpRoot('clodexctl-wiremark-'), 'contexts.json'); }

async function cli(argv, io) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {},
    sleepFn: async () => {}, contextsFile: tmpCtxFile(), ...io,
  });
  return { code, stdout, stderr };
}

async function sshDeploy(lines, extra = []) {
  const rec = { stdin: '' };
  const r = await cli(['deploy', 'node', 'box', '--ssh', 'user@box', '--repo', 'r', '--branch', 'm', '--no-ctx', ...extra], {
    spawnFn: fakeSsh(rec, lines), probeHello: async () => ({ app: 'clodex', host: 'box' }),
  });
  return { ...r, preamble: rec.stdin.split('\n')[0] };
}

const jsonRows = (s) => s.trim().split('\n').map((l) => JSON.parse(l));
const SSH_LINES = ['::step service', ...WIRE_LINES, '::ok service', '::done'];

test('deploy ssh -o json: the wire markers are emitted in line order', async () => {
  const r = await sshDeploy(SSH_LINES, ['-o', 'json']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(jsonRows(r.stdout).slice(0, 7), [
    { type: 'step', name: 'service' },
    { type: 'wire-token', state: 'created' },
    { type: 'wire-gate', state: 'gated' },
    { type: 'wire-token', state: 'kept' },
    { type: 'wire-gate', state: 'open' },
    { type: 'ok', name: 'service' },
    { type: 'done' },
  ]);
  assert.strictEqual(r.preamble, `${BASE} CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE_FRESH='token'`);
});

test('deploy ssh: human output has no line for the wire markers', async () => {
  const r = await sshDeploy(SSH_LINES);
  const without = await sshDeploy(['::step service', '::ok service', '::done']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /service ok/);
  assert.doesNotMatch(r.stdout, /::wire-/);
  assert.strictEqual(r.stdout, without.stdout);
  assert.strictEqual(r.preamble, `${BASE} CLODEX_WEB_PAGE_FRESH='socket' CLODEX_WIRE_GATE_FRESH='token'`);
});

function fakeAws(status, stdout) {
  return async (cmd, argv) => {
    const j = argv.join(' ');
    if (j.includes('describe-instance-information')) {
      return { stdout: JSON.stringify({ InstanceInformationList: [{ InstanceId: 'i-1', PingStatus: 'Online', PlatformName: 'Amazon Linux' }] }) };
    }
    if (j.includes('send-command')) return { stdout: 'cmd-abc123\n' };
    if (j.includes('get-command-invocation')) {
      return { stdout: JSON.stringify({ Status: status, ResponseCode: status === 'Success' ? 0 : 1, StandardOutputContent: stdout, StandardErrorContent: '' }) };
    }
    throw new Error('unexpected aws call: ' + j);
  };
}

const SSM_TRAIL = ['::step token', ...WIRE_LINES, '::ok token', '::done', ''].join('\n');
const ssmDeploy = (status, extra = []) => cli(['deploy', 'node', 'box', '--ssm', 'i-1', ...extra], {
  execFn: fakeAws(status, SSM_TRAIL), probeSsm: async () => ({ app: 'clodex', host: 'box' }),
});
const WIRE_LOGS = WIRE_LINES.map((text) => ({ type: 'log', text }));

test('deploy ssm -o json: the streamed marker renderer keeps the wire lines as log events', async () => {
  const r = await ssmDeploy('Success', ['-o', 'json']);
  assert.strictEqual(r.code, 0, r.stderr);
  const rows = jsonRows(r.stdout);
  assert.deepStrictEqual(rows.filter((e) => e.type === 'log'), WIRE_LOGS);
  assert.deepStrictEqual(rows.filter((e) => String(e.type).startsWith('wire-')), []);
});

test('deploy ssm: the streamed marker renderer prints the wire lines as before', async () => {
  const r = await ssmDeploy('Success');
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(WIRE_LINES.map((l) => `  ${l}\n`).join('')), r.stdout);
});

test('deploy ssm: the token marker watcher still saves the context once around wire lines', async () => {
  const r = await ssmDeploy('Success');
  assert.strictEqual(r.stdout.match(/context "box" saved/g).length, 1);
});

test('deploy ssm -o json: the failure tail keeps the wire lines', async () => {
  const r = await ssmDeploy('Failed', ['-o', 'json']);
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.strictEqual(jsonRows(r.stdout).find((e) => e.type === 'error').output, SSM_TRAIL.trim());
});
