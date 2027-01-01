'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { run } = require('../src/main');
const { EXIT } = require('../src/errors');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const CONTEXTS = {
  h: { kubectl: { target: 'svc/h', namespace: 'clodex' }, webPort: 8080, token: 't', deploy: { flavor: 'helm', release: 'h', namespace: 'clodex' } },
  f: { ssm: { ecs: 'f/f-node', region: 'us-west-2' }, webPort: 8080, token: 't', deploy: { flavor: 'fargate', stack: 'f', region: 'us-west-2' } },
  s: { ssh: 'u@b', webPort: 7901, token: 't', deploy: { flavor: 'ssh', host: 'u@b' } },
};

const noSsh = async () => { throw new Error('no ssh in this test'); };

async function cli(argv, { execFn, version = '1.0.0', current = null, contexts = CONTEXTS } = {}) {
  const contextsFile = path.join(mkTmpRoot('clodexctl-empty-ref-'), 'contexts.json');
  fs.writeFileSync(contextsFile, JSON.stringify({ current, contexts }));
  const calls = [];
  let probes = 0;
  let stderr = '';
  let stdout = '';
  const probe = async () => { probes += 1; return { app: 'clodex', version }; };
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env: {}, contextsFile,
    execFn: execFn || (async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { stdout: '' }; }),
    spawnFn: (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => { child.emit('exit', 0, null); child.emit('close', 0, null); });
      return child;
    },
    sshRunFn: noSsh, sshReadFile: noSsh,
    pollHello: probe, probeHello: probe, probeHelm: probe, probeFargate: probe,
    probeVersion: async () => { probes += 1; return '1.0.0'; },
    probeActivity: async () => { probes += 1; return { ok: true, enabled: false, snapshot: null }; },
  });
  return { code, stdout, stderr, calls, probes };
}

const DOCKER = ['deploy', 'node', 'x', '--docker'];
const FARGATE = ['deploy', 'node', 'x', '--fargate', '--region', 'us-west-2', '--use-bedrock'];
const up = (ctx) => ['upgrade', 'node', ctx];
const SSH = ['deploy', 'node', 'x', '--ssh', 'u@b'];
const X_HELD = { ...CONTEXTS, x: { ssh: 'u@b', webPort: 7901, deploy: { flavor: 'ssh', host: 'u@b' } } };
const SSM = ['deploy', 'node', 'x', '--ssm', 'i-0abc', '--region', 'us-west-2'];
const HELM = ['deploy', 'node', 'x', '--helm'];

const TAG = (v) => `--tag needs a tag — "${v}" is empty`;
const IMAGE = (v) => `--image needs an image reference — "${v}" is empty`;
const PARAM = (v) => `--param ImageUri needs an image reference — "${v}" is empty`;

const REPO = (v) => `--repo needs a repository — "${v}" is empty`;
const BRANCH = (v) => `--branch needs a branch name — "${v}" is empty`;
const SET_REPO = (v) => `--set image.repository needs a repository — "${v}" is empty`;

const DIGEST = `sha256:${'a'.repeat(64)}`;
const BARE_DIGEST = `--image is missing its repository on the helm flavor (repo:tag or repo@sha256:…) — "@sha256:${'a'.repeat(64)}" names no repository`;
const TAG_ONLY = `--image is missing its repository on the helm flavor (repo:tag or repo@sha256:…) — ":1.2.3" names no repository`;
const BLANK_DIGEST = `--image is missing its repository on the helm flavor (repo:tag or repo@sha256:…) — " @sha256:${'a'.repeat(64)}" names no repository`;

const ROWS = [
  [DOCKER, ['--tag', ''], TAG('')],
  [DOCKER, ['--tag='], TAG('')],
  [DOCKER, ['--tag', ' '], TAG(' ')],
  [DOCKER, ['--image', ''], IMAGE('')],
  [DOCKER, ['--image='], IMAGE('')],
  [DOCKER, ['--image', '  '], IMAGE('  ')],
  [DOCKER, ['--image', '-x'], 'docker refuses --image — the image reference begins with a hyphen and would be read as an option'],
  [DOCKER, ['--image=--x'], 'docker refuses --image — the image reference begins with a hyphen and would be read as an option'],
  [DOCKER, ['--image', 'repo:1', '--tag='], TAG('')],
  [FARGATE, ['--image', ''], IMAGE('')],
  [FARGATE, ['--image='], IMAGE('')],
  [FARGATE, ['--image', ' '], IMAGE(' ')],
  [FARGATE, ['--param', 'ImageUri='], PARAM('')],
  [FARGATE, ['--param=ImageUri= '], PARAM(' ')],
  [up('h'), ['--tag', ''], TAG('')],
  [up('h'), ['--tag='], TAG('')],
  [up('h'), ['--tag', ' '], TAG(' ')],
  [up('h'), ['--image', ''], IMAGE('')],
  [up('h'), ['--image='], IMAGE('')],
  [up('h'), ['--image', ' '], IMAGE(' ')],
  [up('f'), ['--tag', ''], TAG('')],
  [up('f'), ['--tag='], TAG('')],
  [up('f'), ['--tag', ' '], TAG(' ')],
  [up('f'), ['--image', ''], IMAGE('')],
  [up('f'), ['--image='], IMAGE('')],
  [up('f'), ['--image', ' '], IMAGE(' ')],
  [up('f'), ['--param', 'ImageUri='], PARAM('')],
  [up('f'), ['--param=ImageUri='], PARAM('')],
  [up('f'), ['--param', 'ImageUri= '], PARAM(' ')],
  [up('f'), ['--param', 'ImageUri=repo:1', '--param', 'ImageUri='], PARAM('')],
  [up('s'), ['--tag='], TAG('')],
  [up('s'), ['--image='], IMAGE('')],
  [SSH, ['--repo', ''], REPO('')],
  [SSH, ['--repo='], REPO('')],
  [SSH, ['--repo', ' '], REPO(' ')],
  [SSH, ['--branch', ''], BRANCH('')],
  [SSH, ['--branch='], BRANCH('')],
  [SSH, ['--branch', ' '], BRANCH(' ')],
  [SSM, ['--repo', ''], REPO('')],
  [SSM, ['--repo='], REPO('')],
  [SSM, ['--repo', ' '], REPO(' ')],
  [SSM, ['--branch', ''], BRANCH('')],
  [SSM, ['--branch='], BRANCH('')],
  [SSM, ['--branch', ' '], BRANCH(' ')],
  [up('s'), ['--repo', ''], REPO('')],
  [up('s'), ['--repo='], REPO('')],
  [up('s'), ['--repo', ' '], REPO(' ')],
  [up('s'), ['--branch', ''], BRANCH('')],
  [up('s'), ['--branch='], BRANCH('')],
  [up('s'), ['--branch', ' '], BRANCH(' ')],
  [up('h'), ['--repo', ''], REPO('')],
  [up('h'), ['--repo='], REPO('')],
  [up('h'), ['--repo', ' '], REPO(' ')],
  [up('h'), ['--branch', ''], BRANCH('')],
  [up('h'), ['--branch='], BRANCH('')],
  [up('h'), ['--branch', ' '], BRANCH(' ')],
  [up('f'), ['--repo', ''], REPO('')],
  [up('f'), ['--repo='], REPO('')],
  [up('f'), ['--repo', ' '], REPO(' ')],
  [up('f'), ['--branch', ''], BRANCH('')],
  [up('f'), ['--branch='], BRANCH('')],
  [up('f'), ['--branch', ' '], BRANCH(' ')],
  [HELM, ['--set', 'image.repository='], SET_REPO('')],
  [HELM, ['--set=image.repository='], SET_REPO('')],
  [HELM, ['--set', 'image.repository= '], SET_REPO(' ')],
  [HELM, ['--set', 'image.repository=a', '--set', 'image.repository='], SET_REPO('')],
  [up('h'), ['--set', 'image.repository='], SET_REPO('')],
  [up('h'), ['--set=image.repository='], SET_REPO('')],
  [up('h'), ['--set', 'image.repository= '], SET_REPO(' ')],
  [up('h'), ['--set', 'image.repository=a', '--set', 'image.repository='], SET_REPO('')],
  [HELM, ['--set', 'image.repository=,image.tag=1'], SET_REPO('')],
  [up('h'), ['--image', `@${DIGEST}`], BARE_DIGEST],
  [up('h'), ['--image', ':1.2.3'], TAG_ONLY],
  [up('h'), ['--image', ` @${DIGEST}`], BLANK_DIGEST],
];

for (const [base, extra, message] of ROWS) {
  test(`${[...base, ...extra].map((a) => JSON.stringify(a)).join(' ')} is refused before any vendor call or probe`, async () => {
    const r = await cli([...base, ...extra], { contexts: base === SSH ? X_HELD : CONTEXTS });
    assert.deepStrictEqual(r.calls, []);
    assert.strictEqual(r.probes, 0);
    assert.ok(r.stderr.includes(message), r.stderr);
    assert.strictEqual(r.code, EXIT.USAGE);
  });
}

const LIVE_PARAMS = [
  ['ClusterName', 'custom-made-up'], ['Persistent', 'true'], ['SubnetIds', 'subnet-made-up-1'],
  ['SecurityGroupId', 'sg-made-up-1'], ['AssignPublicIp', 'DISABLED'],
].map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue }));

function vendor(seen) {
  return async (cmd, args) => {
    const j = [cmd, ...args].join(' ');
    if (j.includes('upgrade --install')) { seen.sets = args.filter((a, i) => args[i - 1] === '--set'); return { stdout: 'ok' }; }
    if (j.includes('cloudformation deploy')) { seen.overrides = args.slice(args.indexOf('--parameter-overrides') + 1); return { stdout: 'ok' }; }
    if (j.includes('describe-stacks')) return { stdout: JSON.stringify({ Stacks: [{ StackStatus: 'CREATE_COMPLETE', Parameters: LIVE_PARAMS }] }) };
    if (j.includes('get-caller-identity')) return { stdout: '{}' };
    if (j.includes('get-secret-value')) return { stdout: 'b'.repeat(48) };
    if (j.includes('get secret')) return { stdout: Buffer.from('tok').toString('base64') };
    if (j.includes('get values')) return { stdout: '{}' };
    if (j.includes('current-context')) return { stdout: 'kc' };
    return { stdout: '' };
  };
}

const FARGATE_NET = ['--subnets', 'subnet-a', '--security-group', 'sg-1'];
const images = (list) => list.filter((p) => p.startsWith('ImageUri='));
const keyed = (key) => (list) => list.filter((p) => p.startsWith(`${key}=`));
const TWICE = ['--param', 'ImageUri=', '--param', 'ImageUri=repo:1'];
const REPO_TWICE = ['--set', 'image.repository=', '--set', 'image.repository=r'];

const ACCEPTED = [
  [[...HELM, '--set', 'image.repository=,image.repository=r'], '1.0.0', 'sets', (list) => list.filter((p) => p.includes('image.repository')), ['image.repository=,image.repository=r']],
  [[...up('h'), '--image', `repo@${DIGEST}`], '1.0.0', 'sets', (list) => list.filter((p) => p.startsWith('image.')), ['image.repository=repo', `image.digest=${DIGEST}`, 'image.tag=']],
  [[...up('h'), '--image', 'repo:1.2.3'], '1.2.3', 'sets', (list) => list.filter((p) => p.startsWith('image.')), ['image.repository=repo', 'image.tag=1.2.3', 'image.digest=']],
  [[...FARGATE, ...FARGATE_NET, ...TWICE], '1.0.0', 'overrides', images, ['ImageUri=', 'ImageUri=repo:1']],
  [[...up('f'), ...FARGATE_NET, ...TWICE, '--use-bedrock'], '1', 'overrides', images, ['ImageUri=repo:1', 'ImageUri=', 'ImageUri=repo:1']],
  [[...HELM, ...REPO_TWICE], '1.0.0', 'sets', keyed('image.repository'), ['image.repository=', 'image.repository=r']],
  [[...up('h'), ...REPO_TWICE, '--tag', '999.0.1'], '999.0.1', 'sets', keyed('image.repository'), ['image.repository=', 'image.repository=r']],
  [[...HELM, '--set', 'image.tag='], '1.0.0', 'sets', keyed('image.tag'), ['image.tag=']],
  [[...up('h'), '--set', 'image.tag=', '--tag', '999.0.1'], '999.0.1', 'sets', keyed('image.tag'), ['image.tag=', 'image.tag=999.0.1']],
];

for (const [argv, version, field, pick, handed] of ACCEPTED) {
  test(`${argv.map((a) => JSON.stringify(a)).join(' ')} reaches the vendor command`, async () => {
    const seen = {};
    const r = await cli(argv, { execFn: vendor(seen), version });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.deepStrictEqual(pick(seen[field]), handed);
  });
}

const CREATE = ['create', 'node', 'n', '--url', 'http://127.0.0.1:9'];

const BLANK_ROWS = [
  ['ctx', ['get', 'sessions'], ['--ctx', ''], '--ctx needs a value — "" is empty'],
  ['ctx', ['get', 'sessions'], ['--ctx='], '--ctx needs a value — "" is empty'],
  ['ctx', ['get', 'sessions'], ['--ctx', ' '], '--ctx needs a value — " " is empty'],
  ['namespace', HELM, ['--namespace', ''], '--namespace needs a value — "" is empty'],
  ['kube-context', HELM, ['--kube-context', ''], '--kube-context needs a value — "" is empty'],
  ['kube-context', HELM, ['--kube-context='], '--kube-context needs a value — "" is empty'],
  ['kube-context', HELM, ['--kube-context', ' '], '--kube-context needs a value — " " is empty'],
  ['chart', HELM, ['--chart', ''], '--chart needs a value — "" is empty'],
  ['src', SSH, ['--src', ''], '--src needs a value — "" is empty'],
  ['region', ['deploy', 'node', 'x', '--ssm', 'i-0abc'], ['--region', ''], '--region needs a value — "" is empty'],
  ['region', ['deploy', 'node', 'x', '--ssm', 'i-0abc'], ['--region='], '--region needs a value — "" is empty'],
  ['region', ['deploy', 'node', 'x', '--ssm', 'i-0abc'], ['--region', ' '], '--region needs a value — " " is empty'],
  ['profile', SSM, ['--profile', ''], '--profile needs a value — "" is empty'],
  ['cluster', FARGATE, ['--cluster', ''], '--cluster needs a value — "" is empty'],
  ['host', DOCKER, ['--host', ''], '--host needs a value — "" is empty'],
  ['env-file', DOCKER, ['--env-file', ''], '--env-file needs a value — "" is empty'],
  ['claude-token-file', SSH, ['--claude-token-file', ''], '--claude-token-file needs a value — "" is empty'],
  ['token-file', CREATE, ['--token-file', ''], '--token-file needs a value — "" is empty'],
  ['subnets', FARGATE, ['--subnets', ''], '--subnets needs a value — "" is empty'],
  ['security-group', FARGATE, ['--security-group', ''], '--security-group needs a value — "" is empty'],
  ['assign-public-ip', FARGATE, ['--assign-public-ip', ''], '--assign-public-ip needs a value — "" is empty'],
  ['target', up('s'), ['--target', ''], '--target needs a value — "" is empty'],
];

for (const [flag, base, extra, message] of BLANK_ROWS) {
  test(`--${flag}: ${[...base, ...extra].map((a) => JSON.stringify(a)).join(' ')} is refused before the verb runs`, async () => {
    const r = await cli([...base, ...extra], { current: 'h' });
    assert.deepStrictEqual(r.calls, []);
    assert.strictEqual(r.probes, 0);
    assert.strictEqual(r.stderr, `clodexctl: ${message}\n`);
    assert.strictEqual(r.code, EXIT.USAGE);
  });
}

test('a non-empty --kube-context passes the blank check and reaches the helm verb', async () => {
  const r = await cli([...HELM, '--kube-context', 'kc1', '--dry-run'], { execFn: vendor({}) });
  assert.strictEqual(r.code, EXIT.OK, r.stderr);
  assert.strictEqual(r.stderr, '');
  assert.match(r.stdout, /kube-ctx.*kc1/);
});

test('an empty --box-args-label is still accepted: patch goes on to dial the context', async () => {
  const r = await cli(['patch', 'testjobs', '--box-args-label', ''], { current: 'h' });
  assert.ok(r.calls.some((c) => c.startsWith('kubectl ') && c.includes('svc/h')), r.stderr);
  assert.ok(!r.stderr.includes('is empty'), r.stderr);
});
