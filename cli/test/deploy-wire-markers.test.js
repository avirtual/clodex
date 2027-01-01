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
  ['::wirescope-off kept', { type: 'wirescope-off', state: 'kept' }],
  ['::wirescope-off asked', { type: 'wirescope-off', state: 'asked' }],
  ['::wirescope-off removal-asked', { type: 'wirescope-off', state: 'removal-asked' }],
  ['::wirescope-off none', { type: 'wirescope-off', state: 'none' }],
  ['::wirescope-off off-kept', { type: 'log', text: '::wirescope-off off-kept' }],
  ['::wirescope-off', { type: 'log', text: '::wirescope-off' }],
  ['::wirescope-off kept kept', { type: 'log', text: '::wirescope-off kept kept' }],
  ['::wirescope-off-env off', { type: 'wirescope-off-env', state: 'off' }],
  ['::wirescope-off-env unset', { type: 'wirescope-off-env', state: 'unset' }],
  ['::wirescope-off-env off-unexpected', { type: 'wirescope-off-env', state: 'off-unexpected' }],
  ['::wirescope-off-env unset-unexpected', { type: 'wirescope-off-env', state: 'unset-unexpected' }],
  ['::wirescope-off-env other', { type: 'wirescope-off-env', state: 'other' }],
  ['::wirescope-off-env unread', { type: 'wirescope-off-env', state: 'unread' }],
  ['::wirescope-off-env off-kept', { type: 'log', text: '::wirescope-off-env off-kept' }],
  ['::wirescope-off-env', { type: 'log', text: '::wirescope-off-env' }],
  ['::wirescope-off-env off off', { type: 'log', text: '::wirescope-off-env off off' }],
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

const CHOICE_LOG = 'wirescope off switch (clodex.service.d/wirescope.conf): made-up choice line';
const CHOICE_LINES = ['::step preflight', `::log ${CHOICE_LOG}`, '::wirescope-off kept', '::ok preflight', '::ok token', '::done'];
const WITHOUT_CHOICE = ['::step preflight', `::log ${CHOICE_LOG}`, '::ok preflight', '::ok token', '::done'];
const CHOICE_EVENTS = [
  { type: 'step', name: 'preflight' },
  { type: 'log', text: `::log ${CHOICE_LOG}` },
  { type: 'wirescope-off', state: 'kept' },
  { type: 'ok', name: 'preflight' },
];
const ssmChoice = (status, lines, extra = []) => cli(['deploy', 'node', 'box', '--ssm', 'i-1', ...extra], {
  execFn: fakeAws(status, `${lines.join('\n')}\n`), probeSsm: async () => ({ app: 'clodex', host: 'box' }),
});
const around = (stdout) => {
  const rows = jsonRows(stdout);
  const from = rows.findIndex((e) => e.type === 'step' && e.name === 'preflight');
  assert.ok(from >= 0, 'ENTER: the preflight step was emitted');
  return rows.slice(from, from + 4);
};

test('deploy ssh -o json: the wirescope choice is emitted between its neighbours', async () => {
  const r = await sshDeploy(CHOICE_LINES, ['-o', 'json']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(around(r.stdout), CHOICE_EVENTS);
});

test('deploy ssh: human output prints the log line and has no line for the wirescope choice', async () => {
  const r = await sshDeploy(CHOICE_LINES);
  const without = await sshDeploy(WITHOUT_CHOICE);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(CHOICE_LOG), r.stdout);
  assert.doesNotMatch(r.stdout, /wirescope-off/);
  assert.strictEqual(r.stdout, without.stdout);
});

test('deploy ssm -o json: the wirescope choice is emitted typed between its neighbours', async () => {
  const r = await ssmChoice('Success', CHOICE_LINES, ['-o', 'json']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(around(r.stdout), CHOICE_EVENTS);
});

for (const [status, code] of [['Success', 0], ['Failed', EXIT.SERVER]]) {
  test(`deploy ssm: human output of a ${status} run prints the log line and has no line for the wirescope choice`, async () => {
    const r = await ssmChoice(status, CHOICE_LINES);
    const without = await ssmChoice(status, WITHOUT_CHOICE);
    assert.strictEqual(r.code, code, r.stderr);
    assert.ok(r.stdout.includes(CHOICE_LOG), r.stdout);
    assert.doesNotMatch(r.stdout, /wirescope-off/);
    assert.strictEqual(r.stdout, without.stdout);
  });
}

test('deploy ssm -o json: the failure tail keeps the wirescope choice line', async () => {
  const r = await ssmChoice('Failed', CHOICE_LINES, ['-o', 'json']);
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.strictEqual(jsonRows(r.stdout).find((e) => e.type === 'error').output, CHOICE_LINES.join('\n'));
});

const REPORT_LOG = 'wirescope off switch after the restart: made-up report line';
const REPORT_LINES = ['::step verify', '::ok verify', `::log ${REPORT_LOG}`, '::wirescope-off-env off-unexpected', '::ok token', '::done'];
const WITHOUT_REPORT = ['::step verify', '::ok verify', `::log ${REPORT_LOG}`, '::ok token', '::done'];
const REPORT_EVENTS = [
  { type: 'step', name: 'verify' },
  { type: 'ok', name: 'verify' },
  { type: 'log', text: `::log ${REPORT_LOG}` },
  { type: 'wirescope-off-env', state: 'off-unexpected' },
  { type: 'ok', name: 'token' },
];
const fromVerify = (stdout) => {
  const rows = jsonRows(stdout);
  const from = rows.findIndex((e) => e.type === 'step' && e.name === 'verify');
  assert.ok(from >= 0, 'ENTER: the verify step was emitted');
  return rows.slice(from, from + 5);
};

test('deploy ssh -o json: the wirescope report is emitted between its neighbours', async () => {
  const r = await sshDeploy(REPORT_LINES, ['-o', 'json']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(fromVerify(r.stdout), REPORT_EVENTS);
});

test('deploy ssh: human output prints the log line and has no line for the wirescope report', async () => {
  const r = await sshDeploy(REPORT_LINES);
  const without = await sshDeploy(WITHOUT_REPORT);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(REPORT_LOG), r.stdout);
  assert.doesNotMatch(r.stdout, /wirescope-off-env/);
  assert.strictEqual(r.stdout, without.stdout);
});

test('deploy ssm -o json: the wirescope report is emitted typed between its neighbours', async () => {
  const r = await ssmChoice('Success', REPORT_LINES, ['-o', 'json']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(fromVerify(r.stdout), REPORT_EVENTS);
});

for (const [status, code] of [['Success', 0], ['Failed', EXIT.SERVER]]) {
  test(`deploy ssm: human output of a ${status} run prints the log line and has no line for the wirescope report`, async () => {
    const r = await ssmChoice(status, REPORT_LINES);
    const without = await ssmChoice(status, WITHOUT_REPORT);
    assert.strictEqual(r.code, code, r.stderr);
    assert.ok(r.stdout.includes(REPORT_LOG), r.stdout);
    assert.doesNotMatch(r.stdout, /wirescope-off-env/);
    assert.strictEqual(r.stdout, without.stdout);
  });
}

test('deploy ssm -o json: the failure tail keeps the wirescope report line', async () => {
  const r = await ssmChoice('Failed', REPORT_LINES, ['-o', 'json']);
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.strictEqual(jsonRows(r.stdout).find((e) => e.type === 'error').output, REPORT_LINES.join('\n'));
});
