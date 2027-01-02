'use strict';
// undeploy.test.js — `clodexctl undeploy node <name>`: the destructive
// inverse of deploy. Pure argv builders (no secret ever crosses argv — the flow
// reads none), the shared confirm gate + ctx-cleanup helper, and each flavor's
// full flow through main.run against scripted exec seams (aws/helm/kubectl via
// execFn, docker via runDocker). No live cloud, no real account identifiers.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const U = require('../src/undeploy');
const D = require('../src/deploy');
const { EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const ACCT = '000000000000';   // placeholder account — never a real identifier

// ── helpers ──────────────────────────────────────────────────────────────────
async function cli(argv, io = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s),
    env: io.env || {},
    contextsFile: io.contextsFile || path.join(os.tmpdir(), 'nonexistent-clodexctl-undeploy', 'contexts.json'),
    ...io,
  });
  return { code, stdout, stderr };
}
function tmpCtxFile(seed = null) {
  const f = path.join(mkTmpRoot('clodexctl-undeploy-t-'), 'contexts.json');
  if (seed) fs.writeFileSync(f, JSON.stringify(seed, null, 2));
  return f;
}
// stdin confirm seam: canned answer.
function answering(ans) { return async () => ans; }

// ── pure argv builders ───────────────────────────────────────────────────────

test('fargate argv builders: awsBase order (profile before region), --output json on reads', () => {
  assert.deepStrictEqual(
    U.describeStacksArgs({ stackName: 's', region: 'us-west-2', profile: 'p' }),
    ['aws', '--profile', 'p', '--region', 'us-west-2', 'cloudformation', 'describe-stacks', '--stack-name', 's', '--output', 'json']);
  assert.deepStrictEqual(
    U.describeStackResourcesArgs({ stackName: 's', region: 'us-west-2' }),
    ['aws', '--region', 'us-west-2', 'cloudformation', 'describe-stack-resources', '--stack-name', 's', '--output', 'json']);
  assert.deepStrictEqual(
    U.ecsListTasksArgs({ cluster: 'c', region: 'r' }),
    ['aws', '--region', 'r', 'ecs', 'list-tasks', '--cluster', 'c', '--output', 'json']);
  assert.deepStrictEqual(
    U.ecsDescribeTasksArgs({ cluster: 'c', tasks: ['a', 'b'], region: 'r' }),
    ['aws', '--region', 'r', 'ecs', 'describe-tasks', '--cluster', 'c', '--tasks', 'a', 'b', '--output', 'json']);
  assert.deepStrictEqual(
    U.ecsStopTaskArgs({ cluster: 'c', task: 't', region: 'r' }),
    ['aws', '--region', 'r', 'ecs', 'stop-task', '--cluster', 'c', '--task', 't']);
  assert.deepStrictEqual(
    U.deleteStackArgs({ stackName: 's', region: 'r' }),
    ['aws', '--region', 'r', 'cloudformation', 'delete-stack', '--stack-name', 's']);
  // region/profile omitted → no flags (aws resolves the call itself, deploy parity).
  assert.deepStrictEqual(U.deleteStackArgs({ stackName: 's' }), ['aws', 'cloudformation', 'delete-stack', '--stack-name', 's']);
});

test('helm/kubectl argv builders: verified PVC selector + name', () => {
  assert.deepStrictEqual(
    U.helmGetManifestArgs({ name: 'n', namespace: 'ns', kubeContext: 'c' }),
    ['helm', 'get', 'manifest', 'n', '--namespace', 'ns', '--kube-context', 'c']);
  assert.deepStrictEqual(
    U.helmUninstallArgs({ name: 'n', namespace: 'ns' }),
    ['helm', 'uninstall', 'n', '--namespace', 'ns']);
  assert.deepStrictEqual(
    U.kubectlDeletePvcArgs({ name: 'n', namespace: 'ns', kubeContext: 'c' }),
    ['kubectl', '--context', 'c', '-n', 'ns', 'delete', 'pvc', '-l', 'app.kubernetes.io/instance=n,app.kubernetes.io/name=clodex']);
  assert.strictEqual(U.HELM_PVC_SELECTOR('mynode'), 'app.kubernetes.io/instance=mynode,app.kubernetes.io/name=clodex');
  assert.strictEqual(U.HELM_PVC_NAME('mynode'), 'state-mynode-0');
});

test('docker argv builders: no leading `docker` token (runDocker prepends it)', () => {
  assert.deepStrictEqual(U.dockerInspectArgs({ name: 'mybox' }), ['inspect', 'clodexctl-mybox']);
  assert.deepStrictEqual(U.dockerRmArgs({ name: 'mybox' }), ['rm', '-f', 'clodexctl-mybox']);
  assert.deepStrictEqual(U.dockerVolumeRmArgs({ volume: 'clodexctl-mybox-data' }), ['volume', 'rm', 'clodexctl-mybox-data']);
});

test('isServiceTask: only group "service:*" is service-owned (dies with the stack)', () => {
  assert.ok(U.isServiceTask({ group: 'service:clodex-node-node' }));
  assert.ok(!U.isServiceTask({ group: 'family:clodex-node-node' }));
  assert.ok(!U.isServiceTask({ group: undefined }));
  assert.ok(!U.isServiceTask({}));
});

test('dockerVolumes: named volumes only (Type volume + Name); binds/anon skipped', () => {
  assert.deepStrictEqual(
    U.dockerVolumes({ mounts: [
      { Type: 'volume', Name: 'clodexctl-n-data' },
      { Type: 'bind', Source: '/host' },
      { Type: 'volume' },   // anonymous — no Name
    ] }),
    ['clodexctl-n-data']);
  assert.deepStrictEqual(U.dockerVolumes({ mounts: [] }), []);
});

test('parseManifestKinds: Kind/name from `---`-split helm manifest', () => {
  const m = [
    'apiVersion: v1\nkind: Service\nmetadata:\n  name: mynode\nspec: {}',
    'apiVersion: apps/v1\nkind: StatefulSet\nmetadata:\n  name: mynode\nspec: {}',
  ].join('\n---\n');
  assert.deepStrictEqual(U.parseManifestKinds(m), [
    { kind: 'Service', name: 'mynode' },
    { kind: 'StatefulSet', name: 'mynode' },
  ]);
});

// ── shared: ctxCleanup helper (unit-tested once) ─────────────────────────────

test('ctxCleanup: removes matched contexts, clears current, --keep-ctx skips', () => {
  const lines = [];
  const printer = { line: (s) => lines.push(s), json: () => {} };
  // remove the matched one; current pointed at it → cleared.
  const f = tmpCtxFile({ current: 'a', contexts: { a: { url: 'http://x' }, b: { url: 'http://y' } } });
  U.ctxCleanup({ flags: {}, printer, io: { contextsFile: f }, matchFn: (n) => n === 'a' });
  const after = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepStrictEqual(Object.keys(after.contexts), ['b']);
  assert.strictEqual(after.current, null);
  assert.match(lines.join('\n'), /removed context "a".*was current — cleared/);

  // --keep-ctx: nothing touched.
  const lines2 = [];
  const printer2 = { line: (s) => lines2.push(s), json: () => {} };
  const f2 = tmpCtxFile({ current: 'a', contexts: { a: { url: 'http://x' } } });
  U.ctxCleanup({ flags: { 'keep-ctx': true }, printer: printer2, io: { contextsFile: f2 }, matchFn: () => true });
  const after2 = JSON.parse(fs.readFileSync(f2, 'utf8'));
  assert.deepStrictEqual(Object.keys(after2.contexts), ['a']);
  assert.match(lines2.join('\n'), /context kept/);
});

// ── dispatcher: flavor from the RECORD, ssh/ssm honest USAGE ─────────────────

test('undeploy node: an ssh/ssm RECORD → honest USAGE (installer surgery is a separate task)', async () => {
  for (const flavor of ['ssh', 'ssm']) {
    const contextsFile = tmpCtxFile({ current: 'whatever', contexts: { whatever: { ssh: 'user@box', deploy: { flavor } } } });
    const r = await cli(['undeploy', 'node', 'whatever'], { contextsFile });
    assert.strictEqual(r.code, EXIT.USAGE, flavor);
    assert.match(r.stderr, /not yet supported/);
    assert.match(r.stderr, /systemctl --user disable --now clodex\.service/);
  }
});

test('undeploy node: a record with NO flavor on an AMBIGUOUS transport → USAGE naming the forcing flags, nothing runs', async () => {
  let dialled = false;
  const contextsFile = tmpCtxFile({ current: 'plain', contexts: { plain: { ssh: 'user@box' } } });
  const r = await cli(['undeploy', 'node', 'plain'], {
    contextsFile,
    execFn: async () => { dialled = true; throw new Error('execFn called'); },
    runDocker: async () => { dialled = true; throw new Error('runDocker called'); },
  });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /does not record how it was deployed/);
  assert.match(r.stderr, /its ssh transport cannot answer it either/,
    'the refusal must scope its claim to THIS transport — a kubectl transport CAN answer it, and a blanket claim would be a lie');
  assert.match(r.stderr, /an ssh deploy and a remote docker deploy save identical transports/);
  assert.match(r.stderr, /--fargate \| --helm \| --docker/);
  assert.strictEqual(dialled, false, 'nothing ran');
});

test('undeploy node: a recordless KUBECTL node tears down as helm, against the transport\'s namespace and context', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mynode', contexts: { mynode: {
    kubectl: { target: 'svc/mynode', namespace: 'agents', context: 'prod' }, webPort: 8080, token: 'W',
  } } });
  const r = await cli(['undeploy', 'node', 'mynode', '--force'], { execFn: fakeHelm(rec), contextsFile });
  const uninstall = rec.calls.find((c) => c.join(' ').includes('helm uninstall'));
  assert.ok(uninstall, 'the helm teardown must run — the kubectl transport has one writer, so the flavor is not a guess');
  assert.ok(uninstall.join(' ').includes('--namespace agents'), uninstall.join(' '));
  assert.ok(uninstall.join(' ').includes('--kube-context prod'), uninstall.join(' '));
  assert.notStrictEqual(r.code, EXIT.USAGE, 'and it must not refuse by usage any more');
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /inferred helm from its kubectl transport/,
    'the inference must be SAID — this verb DELETES things, so the operator must see which flavor was chosen for them and why');
});

test('undeploy node: a recordless kubectl node with NO namespace uses the packaged default', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mynode', contexts: { mynode: {
    kubectl: { target: 'svc/mynode' }, token: 'W',
  } } });
  const r = await cli(['undeploy', 'node', 'mynode', '--force'], { execFn: fakeHelm(rec), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  const uninstall = rec.calls.find((c) => c.join(' ').includes('helm uninstall'));
  assert.ok(uninstall.join(' ').includes('--namespace clodex'), uninstall.join(' '));
  assert.ok(!uninstall.includes('--kube-context'), 'no kube context is invented — helm resolving its own current one is the honest fallback');
});

test('undeploy node: a STORED flavor beats the transport — a kubectl node recorded "nomad" refuses by name', async () => {
  const contextsFile = tmpCtxFile({ current: 'future', contexts: { future: {
    kubectl: { target: 'svc/future', namespace: 'clodex', context: 'prod' }, deploy: { flavor: 'nomad' },
  } } });
  const r = await cli(['undeploy', 'node', 'future', '--force'], {
    contextsFile,
    execFn: async () => { throw new Error('execFn called'); },
  });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /records deploy flavor "nomad", which this clodexctl cannot tear down/,
    'the inference is a fallback for a MISSING record, never an override of one — otherwise a newer clodexctl\'s node gets torn down by the wrong path');
  assert.doesNotMatch(r.stderr, /inferred helm/, 'and it must not even claim to have inferred one');
  assert.strictEqual(
    D.inferDeployFromTransport('future', JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.future), null,
    'the helper itself must refuse to infer past a stored flavor — this is the call undeploy makes before choosing a teardown');
});

test('undeploy node: a forced --helm on a recordless kubectl node claims NO record it does not have', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mynode', contexts: { mynode: {
    kubectl: { target: 'svc/otherrelease', namespace: 'agents', context: 'prod' }, token: 'W',
  } } });
  const r = await cli(['undeploy', 'node', 'mynode', '--helm', '--force'], { execFn: fakeHelm(rec), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /that context "mynode" records/,
    'an INFERENCE must never be reported as something the context records — the word "records" is the claim, and the context records nothing');
  assert.doesNotMatch(r.stdout, /inferred helm from its kubectl transport/,
    'and nothing is inferred when the operator already named the flavor — the inference exists to fill a gap they just filled');
  const uninstall = rec.calls.find((c) => c.join(' ').includes('helm uninstall'));
  assert.ok(uninstall.join(' ').includes('uninstall mynode'),
    'a forced flag tears down the name TYPED, not the svc/ release an inference would have preferred');
});

test('undeploy node: a forced --helm on a kubectl node routes to the TRANSPORT\'s namespace and context', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'x', contexts: { x: {
    kubectl: { target: 'svc/x', namespace: 'ns1', context: 'ctx1' }, token: 'W',
  } } });
  const r = await cli(['undeploy', 'node', 'x', '--helm', '--force'], { execFn: fakeHelm(rec), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  const uninstall = rec.calls.find((c) => c.join(' ').includes('helm uninstall'));
  assert.ok(uninstall, 'ENTER: no helm uninstall ran, so the routing assertions below prove nothing');
  assert.ok(uninstall.join(' ').includes('--namespace ns1'),
    'naming the flavor the transport would have inferred anyway says nothing about WHERE — dropping '
    + `the route uninstalls from the default namespace of whatever kube context is current: ${uninstall.join(' ')}`);
  assert.ok(uninstall.join(' ').includes('--kube-context ctx1'), uninstall.join(' '));
});

test('undeploy node: a forced flavor that CONTRADICTS the kubectl transport routes nowhere', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'x', contexts: { x: {
    kubectl: { target: 'svc/x', namespace: 'ns1', context: 'ctx1' }, token: 'W',
  } } });
  const r = await cli(['undeploy', 'node', 'x', '--docker', '--force'], {
    contextsFile,
    execFn: fakeHelm(rec),
    runDocker: async (args) => { rec.docker = args; return { code: 0, stdout: '', stderr: '' }; },
  });
  assert.ok(!rec.calls || !rec.calls.some((c) => c.join(' ').includes('helm uninstall')),
    'a --docker teardown must not reach helm at all');
  assert.notStrictEqual(r.code, EXIT.USAGE,
    'a forced flavor the transport disagrees with is still the operator\'s call to make — the kubectl '
    + 'route is taken only when the forced flavor is the one inference would have chosen anyway');
});

test('undeploy node: a flavor this build cannot tear down → USAGE by name', async () => {
  const contextsFile = tmpCtxFile({ current: 'future', contexts: { future: { url: 'http://x', deploy: { flavor: 'nomad' } } } });
  const r = await cli(['undeploy', 'node', 'future'], { contextsFile });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /records deploy flavor "nomad", which this clodexctl cannot tear down/);
});

test('undeploy node: two flavor flags are mutually exclusive; no name is a usage error', async () => {
  const two = await cli(['undeploy', 'node', 'x', '--helm', '--docker']);
  assert.strictEqual(two.code, EXIT.USAGE);
  assert.match(two.stderr, /--helm and --docker are mutually exclusive/);
  const bare = await cli(['undeploy', 'node']);
  assert.strictEqual(bare.code, EXIT.USAGE);
  assert.match(bare.stderr, /undeploy node needs a name/);
  const noResource = await cli(['undeploy']);
  assert.strictEqual(noResource.code, EXIT.USAGE);
  assert.match(noResource.stderr, /undeploy needs a resource \(node\)/);
});

test('undeploy node <name>: the flavor is READ FROM THE CONTEXT RECORD, no flag passed', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mybox', contexts: { mybox: { url: 'http://127.0.0.1:7900', deploy: { flavor: 'docker' } } } });
  const r = await cli(['undeploy', 'node', 'mybox', '--force'], { runDocker: fakeRunDocker(rec), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(rec.calls.some((c) => c.args.join(' ') === 'rm -f clodexctl-mybox'), 'the docker teardown ran off the record alone');
  const recH = {};
  const cfH = tmpCtxFile({ current: 'mynode', contexts: { mynode: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: null }, deploy: { flavor: 'helm' } } } });
  const rH = await cli(['undeploy', 'node', 'mynode', '--force'], { execFn: fakeHelm(recH), contextsFile: cfH });
  assert.strictEqual(rH.code, 0, rH.stderr);
  assert.ok(recH.calls.some((c) => c.join(' ').includes('helm uninstall mynode')), 'the helm teardown ran off the record alone');
});

test('undeploy node <ctx>: the fargate TARGET is the record\'s stack, not the context name', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'prod', contexts: { prod: {
    ssm: { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' }, token: 'W',
    deploy: { flavor: 'fargate', stack: 'clodex-node', region: 'us-west-2' },
  } } });
  const r = await cli(['undeploy', 'node', 'prod', '--force'], { execFn: fakeAws(rec, { clusterParam: 'clodex-node' }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  const described = rec.calls.filter((c) => c.join(' ').includes('describe-stacks'));
  assert.ok(described.length, 'the stack was described');
  assert.ok(described.every((c) => c.includes('clodex-node')), `deploy.stack is the target, not the ctx name: ${described[0].join(' ')}`);
  assert.ok(!described.some((c) => c.includes('prod')), 'the CONTEXT name must never reach --stack-name');
  assert.ok(rec.calls.some((c) => c.join(' ').includes('delete-stack --stack-name clodex-node')));
  assert.match(r.stdout, /region: us-west-2 \[ctx "prod"\]/,
    "the record's pinned region rode along even though the ctx is named differently");
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after.contexts, {}, 'the differently-named context is the one cleaned up');
});

test('undeploy node <ctx>: helm namespace/kube-context come from the record, not kubectl\'s current cluster', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mynode', contexts: { mynode: {
    kubectl: { target: 'svc/mynode', namespace: 'agents', context: 'prod' }, token: 'W',
    deploy: { flavor: 'helm', release: 'mynode', namespace: 'agents', kubeContext: 'prod' },
  } } });
  const r = await cli(['undeploy', 'node', 'mynode', '--force'], { execFn: fakeHelm(rec), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  const uninstall = rec.calls.find((c) => c.join(' ').includes('helm uninstall'));
  assert.ok(uninstall.join(' ').includes('--namespace agents'), uninstall.join(' '));
  assert.ok(uninstall.join(' ').includes('--kube-context prod'), uninstall.join(' '));
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('--namespace clodex')), 'the default namespace must not be used when the record names one');
  const rec2 = {};
  const cf2 = tmpCtxFile({ current: 'mynode', contexts: { mynode: {
    kubectl: { target: 'svc/mynode', namespace: 'agents', context: 'prod' }, token: 'W',
    deploy: { flavor: 'helm', release: 'mynode', namespace: 'agents', kubeContext: 'prod' },
  } } });
  const r2 = await cli(['undeploy', 'node', 'mynode', '--force', '--namespace', 'other', '--keep-ctx'], { execFn: fakeHelm(rec2), contextsFile: cf2 });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.ok(rec2.calls.find((c) => c.join(' ').includes('helm uninstall')).join(' ').includes('--namespace other'));
});

test('undeploy node <ctx>: the docker DOCKER_HOST comes from the record', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'edge', contexts: { edge: {
    ssh: 'user@box', deploy: { flavor: 'docker', container: 'clodexctl-edge', dockerHost: 'ssh://user@box' },
  } } });
  const r = await cli(['undeploy', 'node', 'edge', '--force'], { runDocker: fakeRunDocker(rec, { volumes: ['clodexctl-edge-data'] }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(rec.calls.every((c) => c.env && c.env.DOCKER_HOST === 'ssh://user@box'), 'DOCKER_HOST set on every call from the record alone');
});

const edgeDockerStore = (dockerHost) => ({ current: 'edge', contexts: { edge: {
  ssh: 'user@box', deploy: { flavor: 'docker', container: 'clodexctl-edge', dockerHost },
} } });

test('undeploy node <ctx>: a recorded docker host with a hyphen-leading ssh destination is refused before docker', async () => {
  const table = ['ssh://-oProxyCommand=x', '-Jjump', 'SSH://-x'];
  assert.ok(table.includes('-Jjump'), 'ENTER: the bare stored row');
  for (const stored of table) {
    const rec = {};
    const contextsFile = tmpCtxFile(edgeDockerStore(stored));
    const before = fs.readFileSync(contextsFile, 'utf8');
    const r = await cli(['undeploy', 'node', 'edge', '--force'], { runDocker: fakeRunDocker(rec, { volumes: ['clodexctl-edge-data'] }), contextsFile });
    assert.strictEqual(r.code, 2, stored);
    assert.deepStrictEqual(rec.calls, [], stored);
    assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), before, stored);
    assert.strictEqual(r.stdout, '', stored);
    assert.strictEqual(r.stderr, 'clodexctl: docker was not run: the docker host recorded in context "edge" has an ssh destination that begins with a hyphen (a --host you type is used instead of the recorded one)\n', stored);
    for (const leak of [stored, 'ProxyCommand', 'Jjump']) assert.ok(!r.stderr.includes(leak), stored);
  }
});

test('undeploy docker --host: a hyphen-leading ssh destination is refused before docker', async () => {
  for (const flag of ['--host=-Jjump', '--host=ssh://-Jjump']) {
    const rec = {};
    const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force', flag], { runDocker: fakeRunDocker(rec) });
    assert.strictEqual(r.code, 2, flag);
    assert.deepStrictEqual(rec.calls, [], flag);
    assert.strictEqual(r.stdout, '', flag);
    assert.strictEqual(r.stderr, 'clodexctl: docker was not run: the docker host given as --host has an ssh destination that begins with a hyphen\n', flag);
    assert.ok(!r.stderr.includes('Jjump'), flag);
  }
});

test('undeploy node <ctx>: a hyphen-leading typed --host is refused over a good record', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile(edgeDockerStore('ssh://user@box'));
  const before = fs.readFileSync(contextsFile, 'utf8');
  const r = await cli(['undeploy', 'node', 'edge', '--force', '--host=-Jjump'], { runDocker: fakeRunDocker(rec, { volumes: ['clodexctl-edge-data'] }), contextsFile });
  assert.strictEqual(r.code, 2);
  assert.deepStrictEqual(rec.calls, []);
  assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), before);
  assert.match(r.stderr, /the docker host given as --host/);
  assert.ok(!r.stderr.includes('Jjump'));
});

test('undeploy node <ctx>: a good typed --host is used over a hyphen-leading record', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile(edgeDockerStore('-Jjump'));
  const r = await cli(['undeploy', 'node', 'edge', '--force', '--host=ssh://user@box'], { runDocker: fakeRunDocker(rec, { volumes: ['clodexctl-edge-data'] }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(rec.calls[0].env.DOCKER_HOST, 'ssh://user@box');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')), edgeDockerStore('-Jjump'));
});

test('undeploy node <ctx>: a hyphen inside an ssh destination and a tcp host still run docker', async () => {
  for (const stored of ['ssh://x-user@box-2', 'tcp://box.example:2375']) {
    const rec = {};
    const contextsFile = tmpCtxFile(edgeDockerStore(stored));
    const r = await cli(['undeploy', 'node', 'edge', '--force'], { runDocker: fakeRunDocker(rec, { volumes: ['clodexctl-edge-data'] }), contextsFile });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(rec.calls.length > 0, stored);
    assert.ok(rec.calls.every((c) => c.env.DOCKER_HOST === stored), stored);
  }
});

test('undeploy node: a context that does NOT EXIST is told so, not that its record is old', async () => {
  const contextsFile = tmpCtxFile({ current: null, contexts: {} });
  const r = await cli(['undeploy', 'node', 'typo'], { contextsFile });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /no such node: typo/);
  assert.doesNotMatch(r.stderr, /does not record how it was deployed/);
  assert.match(r.stderr, /--fargate \| --helm \| --docker/);
});

test('undeploy node: a flavor FLAG forces the teardown when the record has none', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mybox', contexts: { mybox: { url: 'http://127.0.0.1:7900' } } });
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force'], { runDocker: fakeRunDocker(rec), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(rec.calls.some((c) => c.args.join(' ') === 'rm -f clodexctl-mybox'));
});

test('undeploy refuses a contexts file that fails to parse', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const bytes = '{"current":"mybox","contexts":{"mybox":{"url":"http://x","token":"t"}';
  fs.writeFileSync(contextsFile, bytes);
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force'], { runDocker: fakeRunDocker(rec), contextsFile });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /contexts file is not valid JSON/);
  assert.strictEqual(fs.readFileSync(contextsFile, 'utf8'), bytes);
  assert.strictEqual((rec.calls || []).length, 0, 'refused before any teardown');
});

test('undeploy node <ctx> --fargate: a FORCED target that differs from the record is named, not silently swapped', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'prod', contexts: { prod: {
    token: 'W', deploy: { flavor: 'helm', release: 'prod-release', namespace: 'agents' },
  } } });
  const r = await cli(['undeploy', 'node', 'prod', '--fargate', '--force'], { execFn: fakeAws(rec, { clusterParam: 'prod' }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /--fargate forces the target: tearing down "prod" \(the name you typed\), NOT the helm "prod-release" that context "prod" records/);
  assert.ok(rec.calls.some((c) => c.join(' ').includes('delete-stack --stack-name prod')), 'the typed name is what was deleted');
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('prod-release')), "the record's target never reached an argv");
});

// ── fargate flow ─────────────────────────────────────────────────────────────

// A scripted aws execFn for undeploy. Records calls; answers describe-stacks,
// describe-stack-resources, list-tasks, describe-tasks, stop-task, delete-stack.
function fakeAws(rec, {
  status = 'CREATE_COMPLETE', clusterParam = 'clodex-node', notFound = false,
  resources = [{ LogicalResourceId: 'Service', ResourceType: 'AWS::ECS::Service' }, { LogicalResourceId: 'Cluster', ResourceType: 'AWS::ECS::Cluster' }],
  taskArns = [], tasks = [],
  // --wait: a queue of statuses to return in sequence for successive describe-stacks
  // (after delete-stack). 'GONE' models the stack having disappeared (aws throws).
  waitStatuses = null,
  readError = null, waitError = null, waitAnswer = null,
} = {}) {
  rec.calls = [];
  let deleteRequested = false;
  let waitIdx = 0;
  return async (cmd, args) => {
    rec.calls.push([cmd, ...args]);
    const j = cmd + ' ' + args.join(' ');
    if (j.includes('cloudformation describe-stacks')) {
      const asked = args[args.indexOf('--stack-name') + 1];
      const fail = (text) => { const e = new Error('aws failed'); e.stderr = text; throw e; };
      if (!deleteRequested && readError) fail(readError);
      if (deleteRequested && waitError) fail(waitError);
      if (deleteRequested && waitAnswer !== null) return { stdout: waitAnswer };
      if (deleteRequested && waitStatuses) {
        const s = waitStatuses[Math.min(waitIdx++, waitStatuses.length - 1)];
        if (s === 'GONE') fail(`ValidationError: Stack with id ${asked} does not exist`);
        return { stdout: JSON.stringify({ Stacks: [{ StackName: 's', StackStatus: s, StackStatusReason: s === 'DELETE_FAILED' ? 'a resource is stuck' : undefined }] }) };
      }
      if (notFound) fail(`ValidationError: Stack with id ${asked} does not exist`);
      return { stdout: JSON.stringify({ Stacks: [{ StackName: 's', StackStatus: status,
        Parameters: clusterParam ? [{ ParameterKey: 'ClusterName', ParameterValue: clusterParam }] : [] }] }) };
    }
    if (j.includes('describe-stack-resources')) return { stdout: JSON.stringify({ StackResources: resources }) };
    if (j.includes('ecs list-tasks')) return { stdout: JSON.stringify({ taskArns }) };
    if (j.includes('ecs describe-tasks')) return { stdout: JSON.stringify({ tasks }) };
    if (j.includes('ecs stop-task')) return { stdout: JSON.stringify({ task: { taskArn: 't' } }) };
    if (j.includes('cloudformation delete-stack')) { deleteRequested = true; return { stdout: '' }; }
    throw new Error('unexpected aws call: ' + j);
  };
}

test('undeploy fargate: not found → USAGE with region hint', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--region', 'us-west-2', '--force'], { execFn: fakeAws(rec, { notFound: true }) });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /stack "clodex-node" not found in us-west-2/);
  assert.match(r.stderr, /region/);
});

for (const [title, readError] of [
  ['undeploy fargate: a login token that does not exist is not a missing stack', 'Token for made-up-profile does not exist'],
  ['undeploy fargate: a not-found answer about another stack is not a missing stack', 'ValidationError: Stack with id another-stack does not exist'],
]) {
  test(title, async () => {
    const rec = {};
    const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--region', 'us-west-2', '--force'], { execFn: fakeAws(rec, { readError }) });
    assert.ok(rec.calls.some((c) => c.join(' ').includes('describe-stacks')), 'ENTER: the failing read was made');
    assert.strictEqual(r.code, EXIT.SERVER);
    assert.doesNotMatch(r.stderr, /not found/);
    assert.ok(!rec.calls.some((c) => c.join(' ').includes('delete-stack')));
  });
}

const readAfterDelete = (calls) => {
  const joined = calls.map((c) => c.join(' '));
  const del = joined.findIndex((c) => c.includes('delete-stack'));
  return del >= 0 && joined.slice(del + 1).some((c) => c.includes('describe-stacks'));
};

test('undeploy fargate --wait: a login token that does not exist keeps the context', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'clodex-node', contexts: {
    'clodex-node': { ssm: { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' }, webPort: 8080, token: 'W' },
  } });
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--force', '--wait'], {
    execFn: fakeAws(rec, { waitError: 'Token for made-up-profile does not exist' }), contextsFile, sleepFn: async () => {},
  });
  assert.ok(readAfterDelete(rec.calls), 'ENTER: the failing read was made after delete-stack');
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.doesNotMatch(r.stdout, /stack deleted/);
  assert.ok(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts['clodex-node']);
});

test('undeploy fargate --wait: an unrelated ValidationError is not a finished deletion', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--region', 'us-west-2', '--force', '--wait'], {
    execFn: fakeAws(rec, { waitError: 'ValidationError: 1 validation error detected' }), sleepFn: async () => {},
  });
  assert.ok(readAfterDelete(rec.calls), 'ENTER: the failing read was made after delete-stack');
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.doesNotMatch(r.stdout, /stack deleted/);
});

for (const [title, waitAnswer] of [
  ['undeploy fargate --wait: an empty stack list is not a finished deletion', '{"Stacks":[]}'],
  ['undeploy fargate --wait: an empty answer is not a finished deletion', ''],
  ['undeploy fargate --wait: an unreadable answer is not a finished deletion', 'not json'],
]) {
  test(title, async () => {
    const rec = {};
    const contextsFile = tmpCtxFile({ current: 'clodex-node', contexts: {
      'clodex-node': { ssm: { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' }, webPort: 8080, token: 'W' },
    } });
    const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--force', '--wait'], {
      execFn: fakeAws(rec, { waitAnswer }), contextsFile, sleepFn: async () => {},
    });
    assert.ok(readAfterDelete(rec.calls), 'ENTER: the empty read was made after delete-stack');
    assert.strictEqual(r.code, EXIT.SERVER);
    assert.doesNotMatch(r.stdout, /stack deleted/);
    assert.ok(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts['clodex-node']);
  });
}

test('undeploy fargate --dry-run: previews + prints every argv, nothing destructive runs', async () => {
  const rec = {};
  const taskArns = ['arn/svc-1', 'arn/stray-1'];
  const tasks = [{ taskArn: 'arn/svc-1', group: 'service:clodex-node-node' }, { taskArn: 'arn/stray-1', group: 'family:x' }];
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--region', 'us-west-2', '--dry-run'], { execFn: fakeAws(rec, { taskArns, tasks }) });
  assert.strictEqual(r.code, 0);
  // preview lists resources + tasks, marks stray vs service.
  assert.match(r.stdout, /teardown preview for stack "clodex-node"/);
  assert.match(r.stdout, /stray — stopped first/);
  assert.match(r.stdout, /service — dies with the stack/);
  // dry-run prints stop-task (only the stray) + delete-stack argv.
  assert.match(r.stdout, /aws --region us-west-2 ecs stop-task --cluster clodex-node --task arn\/stray-1/);
  assert.match(r.stdout, /aws --region us-west-2 cloudformation delete-stack --stack-name clodex-node/);
  assert.doesNotMatch(r.stdout, /stop-task --cluster clodex-node --task arn\/svc-1/);
  // nothing destructive executed.
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('delete-stack')), 'delete-stack not run on dry-run');
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('stop-task')), 'stop-task not run on dry-run');
});

test('undeploy fargate: confirm mismatch → abort USAGE, nothing destructive fired', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--region', 'us-west-2'], {
    execFn: fakeAws(rec), prompt: answering('wrong-name'), isTTY: true,
  });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /confirmation did not match/);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('delete-stack')), 'no delete after aborted confirm');
});

test('undeploy fargate: --json without --force in non-TTY → USAGE (never destroy in a pipe)', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '-o', 'json'], { execFn: fakeAws(rec) });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('delete-stack')));
});

test('undeploy fargate --force: stops strays (NOT service tasks), delete-stack, ctx removed', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'clodex-node', contexts: {
    'clodex-node': { ssm: { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' }, webPort: 8080, token: 'W' },
  } });
  const tasks = [{ taskArn: 'arn/svc-1', group: 'service:clodex-node-node' }, { taskArn: 'arn/stray-1', group: 'family:x' }];
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--force'], {
    execFn: fakeAws(rec, { taskArns: ['arn/svc-1', 'arn/stray-1'], tasks }), contextsFile,
  });
  assert.strictEqual(r.code, 0);
  // region came from the ctx (no flag).
  assert.match(r.stdout, /region: us-west-2 \[ctx "clodex-node"\]/);
  // stray stopped, service NOT.
  const stops = rec.calls.filter((c) => c.join(' ').includes('stop-task'));
  assert.strictEqual(stops.length, 1);
  assert.ok(stops[0].join(' ').includes('arn/stray-1'));
  // delete-stack ran.
  assert.ok(rec.calls.some((c) => c.join(' ').includes('delete-stack --stack-name clodex-node')));
  // no --wait → prints the check hint, does NOT poll after delete.
  assert.match(r.stdout, /deletion started — check:/);
  // ctx removed + current cleared.
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after.contexts, {});
  assert.strictEqual(after.current, null);
  // secrets note.
  assert.match(r.stdout, /recovery window/);
});

test('undeploy fargate: a node named "constructor" with no such context reads no region or profile off Object.prototype', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: null, contexts: {} });
  Object.ssm = { region: 'eu-polluted-1', profile: 'polluted', ecs: 'polluted/polluted-node' };
  try {
    const r = await cli(['undeploy', 'node', 'constructor', '--fargate', '--dry-run'], { execFn: fakeAws(rec), contextsFile });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /region: \(aws default\) \[aws default\] · profile: \(aws default\) \[aws default\]/);
    assert.ok(!rec.calls.some((c) => c.join(' ').includes('polluted')), 'no aws call carries the prototype-reached value');
  } finally {
    delete Object.ssm;
  }
});

test('undeploy fargate --keep-ctx: ctx survives', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'clodex-node', contexts: { 'clodex-node': { ssm: { ecs: 'clodex-node/clodex-node-node' }, token: 'W' } } });
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--force', '--keep-ctx', '--region', 'r'], { execFn: fakeAws(rec), contextsFile });
  assert.strictEqual(r.code, 0);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.ok(after.contexts['clodex-node'], 'ctx kept');
  assert.match(r.stdout, /context kept/);
});

test('undeploy fargate --wait: polls to DELETE_COMPLETE', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 's', '--fargate', '--force', '--region', 'r', '--wait'], {
    execFn: fakeAws(rec, { clusterParam: 's', waitStatuses: ['DELETE_IN_PROGRESS', 'DELETE_COMPLETE'] }),
    sleepFn: async () => {},
  });
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /stack deleted \(DELETE_COMPLETE\)/);
});

test('undeploy fargate --wait: gone (describe throws) counts as success', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 's', '--fargate', '--force', '--region', 'r', '--wait'], {
    execFn: fakeAws(rec, { clusterParam: 's', waitStatuses: ['GONE'] }), sleepFn: async () => {},
  });
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /stack deleted/);
});

test('undeploy fargate --wait: DELETE_FAILED → EXIT.SERVER with the reason', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 's', '--fargate', '--force', '--region', 'r', '--wait'], {
    execFn: fakeAws(rec, { clusterParam: 's', waitStatuses: ['DELETE_FAILED'] }), sleepFn: async () => {},
  });
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.match(r.stderr, /delete FAILED: a resource is stuck/);
});

test('undeploy fargate: pre-existing cluster (no ECS::Cluster resource) → not-deleted note', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 's', '--fargate', '--force', '--region', 'r', '--keep-ctx'], {
    execFn: fakeAws(rec, { clusterParam: 'shared', resources: [{ LogicalResourceId: 'Service', ResourceType: 'AWS::ECS::Service' }] }),
  });
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /cluster "shared" is not an AWS::ECS::Cluster resource of this stack.*will NOT be deleted/s);
});

// MUST-FIX pin (cold review): on a cluster the stack does NOT own, non-service
// tasks are CO-TENANT workloads, not "strays" — the cluster survives the stack
// delete, so they block nothing and must never be stopped.
test('undeploy fargate: unowned cluster → co-tenant tasks NOT stopped (no collateral)', async () => {
  const rec = {};
  const tasks = [{ taskArn: 'arn/tenant-1', group: 'family:someone-elses' }, { taskArn: 'arn/svc-1', group: 'service:s-node' }];
  const r = await cli(['undeploy', 'node', 's', '--fargate', '--force', '--region', 'r', '--keep-ctx'], {
    execFn: fakeAws(rec, {
      clusterParam: 'shared', taskArns: ['arn/tenant-1', 'arn/svc-1'], tasks,
      resources: [{ LogicalResourceId: 'Service', ResourceType: 'AWS::ECS::Service' }],
    }),
  });
  assert.strictEqual(r.code, 0);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('stop-task')), 'no stop-task fires in an unowned cluster');
  assert.ok(rec.calls.some((c) => c.join(' ').includes('delete-stack')), 'the stack itself still goes');
  assert.match(r.stdout, /\[not ours — left alone\]/);
  assert.match(r.stdout, /its tasks are left alone/);
  assert.doesNotMatch(r.stdout, /stray — stopped first/);
});

test('undeploy fargate --dry-run on unowned cluster: no stop-task argv in the plan', async () => {
  const rec = {};
  const tasks = [{ taskArn: 'arn/tenant-1', group: 'family:x' }];
  const r = await cli(['undeploy', 'node', 's', '--fargate', '--dry-run', '--region', 'r'], {
    execFn: fakeAws(rec, {
      clusterParam: 'shared', taskArns: ['arn/tenant-1'], tasks,
      resources: [{ LogicalResourceId: 'Service', ResourceType: 'AWS::ECS::Service' }],
    }),
  });
  assert.strictEqual(r.code, 0);
  assert.doesNotMatch(r.stdout, /stop-task/);
  assert.match(r.stdout, /delete-stack/);
});

// NIT pin: cluster-half ctx match must respect a differing pinned region — a
// same-named cluster in another region is a different deployment.
test('undeploy fargate ctx cleanup: same-named cluster in ANOTHER region keeps its ctx', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: {
    other: { ssm: { ecs: 'clodex-node/clodex-node-node', region: 'eu-west-1' }, token: 'T' },
    sameRegion: { ssm: { ecs: 'clodex-node/other-family', region: 'us-west-2' }, token: 'T' },
  } }));
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--force', '--region', 'us-west-2'], {
    execFn: fakeAws({}), contextsFile,
  });
  assert.strictEqual(r.code, 0);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.ok(saved.contexts.other, 'differing pinned region → ctx kept');
  assert.ok(!saved.contexts.sameRegion, 'matching region cluster-half → removed');
});

test('undeploy fargate ctx cleanup: a second context named after the stack is NOT collateral', async () => {
  const contextsFile = tmpCtxFile({ current: 'prod', contexts: {
    prod: { ssm: { ecs: 'prod-cluster/prod-node', region: 'us-west-2' }, token: 'A',
      deploy: { flavor: 'fargate', stack: 'shared-stack', region: 'us-west-2' } },
    'shared-stack': { url: 'http://127.0.0.1:7901', token: 'B' },
  } });
  const r = await cli(['undeploy', 'node', 'prod', '--force'], { execFn: fakeAws({}, { clusterParam: 'prod-cluster' }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.ok(!saved.contexts.prod, 'the context that was torn down is gone');
  assert.ok(saved.contexts['shared-stack'], 'the unrelated context sharing the stack name was removed as collateral');
  assert.match(r.stdout, /^removed context "prod" \(was current — cleared\)$/m, 'only the one context is reported removed');
});

test('undeploy fargate --fargate (no record): a same-named context that does not point at the stack is kept', async () => {
  const contextsFile = tmpCtxFile({ current: 'clodex-node', contexts: {
    'clodex-node': { url: 'http://127.0.0.1:7900', token: 'A' },
    keeper: { url: 'http://127.0.0.1:7901', token: 'B' },
  } });
  const r = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--force'], { execFn: fakeAws({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /removed context/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.contexts).sort(), ['clodex-node', 'keeper']);
});

// NIT pin: a describe-stacks failure that is NOT a not-found (throttle, expired
// creds) must surface as SERVER, not masquerade as an operator USAGE mistake.
test('undeploy fargate: non-not-found describe-stacks failure → SERVER, not USAGE', async () => {
  const execFn = async () => { const e = new Error('throttled'); e.stderr = 'ThrottlingException: Rate exceeded'; throw e; };
  const r = await cli(['undeploy', 'node', 's', '--fargate', '--force', '--region', 'r'], { execFn });
  assert.strictEqual(r.code, EXIT.SERVER);
  assert.doesNotMatch(r.stderr, /not found/);
});

// ── helm flow ────────────────────────────────────────────────────────────────

// A scripted helm/kubectl execFn (execFileP shape: returns {stdout}, throws on fail).
function fakeHelm(rec, { installed = true, manifest = null } = {}) {
  rec.calls = [];
  const m = manifest || 'kind: Service\nmetadata:\n  name: mynode\n---\nkind: StatefulSet\nmetadata:\n  name: mynode';
  return async (cmd, args) => {
    rec.calls.push([cmd, ...args]);
    const j = cmd + ' ' + args.join(' ');
    if (j.includes('helm status')) {
      if (!installed) { const e = new Error('not found'); e.stderr = 'Error: release: not found'; throw e; }
      return { stdout: 'STATUS: deployed' };
    }
    if (j.includes('helm get manifest')) return { stdout: m };
    if (j.includes('helm uninstall')) return { stdout: 'release "mynode" uninstalled' };
    if (j.includes('kubectl') && j.includes('delete pvc')) return { stdout: 'persistentvolumeclaim "state-mynode-0" deleted' };
    throw new Error('unexpected helm/kubectl call: ' + j);
  };
}

test('undeploy helm: not found → USAGE with namespace hint', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mynode', '--helm', '--force'], { execFn: fakeHelm(rec, { installed: false }) });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /release "mynode" not found in namespace "clodex"/);
});

test('undeploy helm --dry-run: previews Kind/name + PVC question, prints argv, nothing destructive', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mynode', '--helm', '--dry-run'], { execFn: fakeHelm(rec) });
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /Service\/mynode/);
  assert.match(r.stdout, /StatefulSet\/mynode/);
  assert.match(r.stdout, /PVC "state-mynode-0".*will be DELETED/);
  assert.match(r.stdout, /helm uninstall mynode --namespace clodex/);
  assert.match(r.stdout, /kubectl -n clodex delete pvc -l app\.kubernetes\.io\/instance=mynode/);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('uninstall')), 'no uninstall on dry-run');
});

test('undeploy helm --force: uninstall + delete PVC with the verified selector, ctx removed', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mynode', contexts: { mynode: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: null }, token: 'W' } } });
  const r = await cli(['undeploy', 'node', 'mynode', '--helm', '--force'], { execFn: fakeHelm(rec), contextsFile });
  assert.strictEqual(r.code, 0);
  assert.ok(rec.calls.some((c) => c.join(' ').includes('helm uninstall mynode --namespace clodex')));
  const pvcCall = rec.calls.find((c) => c.join(' ').includes('delete pvc'));
  assert.ok(pvcCall.join(' ').includes('-l app.kubernetes.io/instance=mynode,app.kubernetes.io/name=clodex'));
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after.contexts, {});
  assert.strictEqual(after.current, null);
});

test('undeploy helm --keep-data: skips the PVC delete, names the kept PVC', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mynode', '--helm', '--force', '--keep-data', '--keep-ctx'], { execFn: fakeHelm(rec) });
  assert.strictEqual(r.code, 0);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('delete pvc')), 'PVC delete skipped');
  assert.match(r.stdout, /kept PVC "state-mynode-0"/);
});

// ── docker flow ──────────────────────────────────────────────────────────────

// A fake runDocker seam: records argv/env, answers inspect/rm/volume-rm.
function fakeRunDocker(rec, { exists = true, volumes = ['clodexctl-mybox-data'], mounts = null, rmCode = 0, volRmCode = 0 } = {}) {
  rec.calls = [];
  return async ({ args, env }) => {
    rec.calls.push({ args, env });
    const j = args.join(' ');
    if (j.startsWith('inspect')) {
      if (!exists) return { code: 1, stdout: '' };
      return { code: 0, stdout: JSON.stringify([{ Config: { Image: 'ghcr.io/avirtual/clodex:latest' }, State: { Status: 'running' },
        Mounts: mounts || volumes.map((v) => ({ Type: 'volume', Name: v })) }]) };
    }
    if (j.startsWith('rm -f')) return { code: rmCode, stdout: 'clodexctl-mybox' };
    if (j.startsWith('volume rm')) return { code: volRmCode, stdout: args[2] };
    throw new Error('unexpected docker call: ' + j);
  };
}

test('undeploy docker: not found → USAGE', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force'], { runDocker: fakeRunDocker(rec, { exists: false }) });
  assert.strictEqual(r.code, EXIT.USAGE);
  assert.match(r.stderr, /container "clodexctl-mybox" not found/);
});

test('undeploy docker --dry-run: previews volumes, prints rm + volume rm argv, nothing destructive', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--dry-run'], { runDocker: fakeRunDocker(rec) });
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /named volumes: clodexctl-mybox-data.*will be DELETED/);
  assert.match(r.stdout, /docker rm -f clodexctl-mybox/);
  assert.match(r.stdout, /docker volume rm clodexctl-mybox-data/);
  assert.ok(!rec.calls.some((c) => c.args.join(' ').startsWith('rm -f')), 'no rm on dry-run');
});

test('undeploy docker --force: rm -f + delete named volume, --host sets DOCKER_HOST, ctx removed', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mybox', contexts: { mybox: { url: 'http://127.0.0.1:7900', deploy: { flavor: 'docker', container: 'clodexctl-mybox', dockerHost: 'ssh://user@box' } } } });
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force', '--host', 'ssh://user@box'], { runDocker: fakeRunDocker(rec), contextsFile });
  assert.strictEqual(r.code, 0);
  assert.ok(rec.calls.some((c) => c.args.join(' ') === 'rm -f clodexctl-mybox'));
  assert.ok(rec.calls.some((c) => c.args.join(' ') === 'volume rm clodexctl-mybox-data'));
  // DOCKER_HOST rode the child env.
  assert.ok(rec.calls.every((c) => c.env && c.env.DOCKER_HOST === 'ssh://user@box'), 'DOCKER_HOST set on every call');
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after.contexts, {});
});

const NODE_VOLUMES = [
  ['clodexctl-mybox-data', '/data'],
  ['clodexctl-mybox-dot-clodex', '/home/clodex/.clodex'],
  ['clodexctl-mybox-dot-claude', '/home/clodex/.claude'],
  ['clodexctl-mybox-work', '/home/clodex/work'],
  ['clodexctl-mybox-dot-codex', '/home/clodex/.codex'],
  ['clodexctl-mybox-dot-config', '/home/clodex/.config'],
  ['clodexctl-mybox-local-share', '/home/clodex/.local/share'],
];
const NEW_SHAPE = NODE_VOLUMES.map(([Name, Destination]) => ({ Type: 'volume', Name, Destination }));
const OLD_SHAPE = [
  { Type: 'volume', Name: 'clodexctl-mybox-data', Destination: '/data' },
  { Type: 'volume', Name: 'clodexctl-mybox-tokens', Destination: '/run/clodex-tokens' },
  { Type: 'volume', Name: 'projects', Destination: '/srv/projects' },
];
const COPY_OUT = [
  'These folders exist only inside container "clodexctl-mybox" and are deleted with it:',
  '  /home/clodex/.clodex',
  '  /home/clodex/.claude',
  '  /home/clodex/work',
  '  /home/clodex/.codex',
  '  /home/clodex/.config',
  '  /home/clodex/.local/share',
  'To keep them, copy them out first, into a new folder:',
  '  docker stop clodexctl-mybox',
  '  mkdir -m 700 ./clodexctl-mybox-state',
  '  docker cp -a clodexctl-mybox:/home/clodex/.clodex ./clodexctl-mybox-state/dot-clodex',
  '  docker cp -a clodexctl-mybox:/home/clodex/.claude ./clodexctl-mybox-state/dot-claude',
  '  docker cp -a clodexctl-mybox:/home/clodex/work ./clodexctl-mybox-state/work',
  '  docker cp -a clodexctl-mybox:/home/clodex/.codex ./clodexctl-mybox-state/dot-codex',
  '  docker cp -a clodexctl-mybox:/home/clodex/.config ./clodexctl-mybox-state/dot-config',
  '  docker cp -a clodexctl-mybox:/home/clodex/.local/share ./clodexctl-mybox-state/local-share',
];
const PUT_BACK = [
  'Put them back after the next deploy, and give them to the node\'s user before it starts:',
  '  docker stop clodexctl-mybox',
  '  docker cp ./clodexctl-mybox-state/dot-clodex/. clodexctl-mybox:/home/clodex/.clodex',
  '  docker cp ./clodexctl-mybox-state/dot-claude/. clodexctl-mybox:/home/clodex/.claude',
  '  docker cp ./clodexctl-mybox-state/work/. clodexctl-mybox:/home/clodex/work',
  '  docker cp ./clodexctl-mybox-state/dot-codex/. clodexctl-mybox:/home/clodex/.codex',
  '  docker cp ./clodexctl-mybox-state/dot-config/. clodexctl-mybox:/home/clodex/.config',
  '  docker cp ./clodexctl-mybox-state/local-share/. clodexctl-mybox:/home/clodex/.local/share',
  '  docker run --rm --user 0 --entrypoint chown --volumes-from clodexctl-mybox "$(docker inspect -f \'{{.Config.Image}}\' clodexctl-mybox)" -R clodex:clodex /home/clodex/.clodex /home/clodex/.claude /home/clodex/work /home/clodex/.codex /home/clodex/.config /home/clodex/.local/share && \\',
  '  docker start clodexctl-mybox',
  'The copy holds the node\'s logins and tokens: delete it afterwards.',
];
const COPY_TEXT = [...COPY_OUT, ...PUT_BACK];
const REFUSED_TEXT = [...COPY_OUT, 'Then run undeploy again with --keep-data --drop-unmounted.', ...PUT_BACK];
const SIX_PATHS = ['/home/clodex/.clodex', '/home/clodex/.claude', '/home/clodex/work', '/home/clodex/.codex', '/home/clodex/.config', '/home/clodex/.local/share'];
const undeployBox = async (mounts, flags) => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--keep-ctx', ...flags], { runDocker: fakeRunDocker(rec, { mounts }) });
  return { ...r, calls: rec.calls.map((c) => c.args.join(' ')), events: flags.includes('json') ? r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] };
};

test('undeploy docker: every state volume goes with the node, and stays with --keep-data', async () => {
  const names = NODE_VOLUMES.map(([n]) => n);
  assert.strictEqual(names.length, 7);
  const all = await undeployBox(NEW_SHAPE, ['--force', '-o', 'json']);
  assert.strictEqual(all.code, 0, all.stderr);
  assert.deepStrictEqual(all.calls, ['inspect clodexctl-mybox', 'rm -f clodexctl-mybox', ...names.map((n) => `volume rm ${n}`)]);
  assert.deepStrictEqual(all.events[0], { type: 'preview', container: 'clodexctl-mybox', image: 'ghcr.io/avirtual/clodex:latest', state: 'running', volumes: names, otherVolumes: [], unmounted: [], keepData: false });
  assert.deepStrictEqual(all.events.filter((e) => e.type === 'data').map((e) => `${e.action} ${e.volume}`), names.map((n) => `deleted ${n}`));

  const dry = await undeployBox(NEW_SHAPE, ['--dry-run']);
  assert.ok(dry.stdout.includes(`  named volumes: ${names.join(', ')} — will be DELETED`), dry.stdout);
  assert.deepStrictEqual(dry.stdout.split('\n').filter((l) => l.startsWith('  docker ')), ['  docker rm -f clodexctl-mybox', ...names.map((n) => `  docker volume rm ${n}`)]);

  const kept = await undeployBox(NEW_SHAPE, ['--force', '--keep-data']);
  assert.strictEqual(kept.code, 0, kept.stderr);
  assert.deepStrictEqual(kept.calls, ['inspect clodexctl-mybox', 'rm -f clodexctl-mybox']);
  assert.ok(kept.stdout.includes(`kept named volume(s): ${names.join(', ')} (--keep-data)`), kept.stdout);
  assert.doesNotMatch(kept.stdout, /exist only inside/);
});

test('undeploy docker: a container with only /data on a volume is torn down with the lost folders named', async () => {
  const r = await undeployBox(OLD_SHAPE, ['--force']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(COPY_TEXT.map((l) => `  ${l}\n`).join('')), r.stdout);
  assert.deepStrictEqual(r.calls, ['inspect clodexctl-mybox', 'rm -f clodexctl-mybox', 'volume rm clodexctl-mybox-tokens', 'volume rm clodexctl-mybox-data']);
  const remote = await undeployBox(OLD_SHAPE, ['--dry-run', '--host', 'user@box']);
  assert.match(remote.stdout, /into a new folder:\n\s+export DOCKER_HOST=ssh:\/\/user@box\n\s+docker stop clodexctl-mybox\n\s+mkdir /);
  assert.match(remote.stdout, /before it starts:\n\s+export DOCKER_HOST=ssh:\/\/user@box\n\s+docker stop clodexctl-mybox\n\s+docker cp /);
  assert.doesNotMatch(r.stdout, /export /);
});

test('undeploy docker --keep-data: refused before any removal while state folders exist only in the container', async () => {
  for (const flags of [['--force', '--keep-data'], ['--dry-run', '--keep-data'], ['--force', '--keep-data', '-o', 'json']]) {
    const label = flags.join(' ');
    const r = await undeployBox(OLD_SHAPE, flags);
    assert.strictEqual(r.code, EXIT.USAGE, label);
    assert.deepStrictEqual(r.calls, ['inspect clodexctl-mybox'], label);
    assert.ok(r.stderr.includes(`undeploy refused: --keep-data cannot keep all of this node's state, and nothing was removed.\n${REFUSED_TEXT.join('\n')}\n`), r.stderr);
    if (!flags.includes('json')) continue;
    assert.deepStrictEqual(r.events.map((e) => e.type), ['preview', 'error']);
    assert.deepStrictEqual(r.events[0].unmounted, SIX_PATHS);
    const { message, ...refusal } = r.events[1];
    assert.deepStrictEqual(refusal, { type: 'error', reason: 'unmounted-state', container: 'clodexctl-mybox', unmounted: SIX_PATHS });
    assert.ok(message.endsWith(REFUSED_TEXT.join('\n')), message);
  }
  let asked = false;
  const rec = {};
  const typed = await cli(['undeploy', 'node', 'mybox', '--docker', '--keep-data'], { runDocker: fakeRunDocker(rec, { mounts: OLD_SHAPE }), isTTY: true, prompt: async () => { asked = true; return 'mybox'; } });
  assert.strictEqual(typed.code, EXIT.USAGE);
  assert.strictEqual(asked, false, 'refused before the confirmation');
});

test('undeploy docker --keep-data --drop-unmounted: goes on, and keeps the data volume', async () => {
  const r = await undeployBox(OLD_SHAPE, ['--force', '--keep-data', '--drop-unmounted']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.calls, ['inspect clodexctl-mybox', 'rm -f clodexctl-mybox', 'volume rm clodexctl-mybox-tokens']);
  assert.match(r.stdout, /kept named volume\(s\): clodexctl-mybox-data \(--keep-data\)/);
  assert.ok(r.stdout.includes(COPY_TEXT.map((l) => `  ${l}\n`).join('')), r.stdout);
});

test('undeploy docker: a state path under any mount is not named as lost', async () => {
  const rows = [
    ['/home/clodex/.clodex', ['/home/clodex/.claude', '/home/clodex/work', '/home/clodex/.codex', '/home/clodex/.config', '/home/clodex/.local/share']],
    ['/home/clodex', []],
    ['/home/clodex/.clodex/library', SIX_PATHS],
  ];
  for (const [Destination, lost] of rows) {
    const r = await undeployBox([...OLD_SHAPE, { Type: 'bind', Source: '/srv/mybox', Destination }], ['--dry-run', '-o', 'json']);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(r.events[0].unmounted, lost, Destination);
    assert.deepStrictEqual(r.events[0].volumes, ['clodexctl-mybox-data'], Destination);
  }
});

// ── TOKEN DISCIPLINE ─────────────────────────────────────────────────────────

test('TOKEN DISCIPLINE: a ctx token never surfaces in argv or output during teardown', async () => {
  const SECRET = 'S'.repeat(48);
  // fargate: the ctx entry carries a token; teardown must never read/print it.
  const recA = {};
  const cfA = tmpCtxFile({ current: 'clodex-node', contexts: { 'clodex-node': { ssm: { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' }, token: SECRET } } });
  const rA = await cli(['undeploy', 'node', 'clodex-node', '--fargate', '--force'], { execFn: fakeAws(recA), contextsFile: cfA });
  assert.strictEqual(rA.code, 0);
  assert.ok(!rA.stdout.includes(SECRET) && !rA.stderr.includes(SECRET), 'token not in fargate output');
  assert.ok(!recA.calls.some((c) => c.some((a) => String(a).includes(SECRET))), 'token not in any aws argv');
  // helm: same guarantee.
  const recH = {};
  const cfH = tmpCtxFile({ current: 'mynode', contexts: { mynode: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: null }, token: SECRET } } });
  const rH = await cli(['undeploy', 'node', 'mynode', '--helm', '--force'], { execFn: fakeHelm(recH), contextsFile: cfH });
  assert.strictEqual(rH.code, 0);
  assert.ok(!rH.stdout.includes(SECRET) && !rH.stderr.includes(SECRET), 'token not in helm output');
  assert.ok(!recH.calls.some((c) => c.some((a) => String(a).includes(SECRET))), 'token not in any helm/kubectl argv');
});

test('undeploy docker: no named volumes → rm only, no volume rm', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force', '--keep-ctx'], { runDocker: fakeRunDocker(rec, { volumes: [] }) });
  assert.strictEqual(r.code, 0);
  assert.ok(rec.calls.some((c) => c.args.join(' ') === 'rm -f clodexctl-mybox'));
  assert.ok(!rec.calls.some((c) => c.args.join(' ').startsWith('volume rm')));
});

const MIXED_MOUNTS = [
  { Type: 'volume', Name: 'clodexctl-mybox-data' },
  { Type: 'volume', Name: 'projects' },
  { Type: 'volume', Name: '3f9a0c1e7b2d4a5f8e6c9b0a1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e' },
  { Type: 'bind', Source: '/srv/x' },
];

test('undeploy docker: only clodexctl-<name>-data is removed; --volume mounts are left alone', async () => {
  const rec = {};
  assert.ok(MIXED_MOUNTS.some((m) => m.Name === 'projects'), 'ENTER: the fixture attaches an operator volume');
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force', '--keep-ctx', '-o', 'json'], { runDocker: fakeRunDocker(rec, { mounts: MIXED_MOUNTS }) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(rec.calls.map((c) => c.args), [
    ['inspect', 'clodexctl-mybox'],
    ['rm', '-f', 'clodexctl-mybox'],
    ['volume', 'rm', 'clodexctl-mybox-data'],
  ]);
  const preview = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((o) => o.type === 'preview');
  assert.deepStrictEqual(preview.volumes, ['clodexctl-mybox-data']);
  assert.deepStrictEqual(preview.otherVolumes, ['projects', '3f9a0c1e7b2d4a5f8e6c9b0a1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e']);
});

test('undeploy docker: text preview names the volumes it leaves alone', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--dry-run'], { runDocker: fakeRunDocker(rec, { mounts: MIXED_MOUNTS }) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /left alone: projects, 3f9a0c1e/);
  assert.doesNotMatch(r.stdout, /docker volume rm projects/);
});

test('undeploy docker: no data volume attached → nothing rm\'d, ctx still removed', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mybox', contexts: { mybox: { url: 'http://127.0.0.1:7900', deploy: { flavor: 'docker', container: 'clodexctl-mybox' } } } });
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force'], { runDocker: fakeRunDocker(rec, { volumes: ['projects'] }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(!rec.calls.some((c) => c.args[0] === 'volume'), 'projects is never removed');
  assert.match(r.stdout, /no data volume found/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts, {});
});

test('undeploy docker: data volume rm failing → failed emitted, ctx removed, exit 0', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile({ current: 'mybox', contexts: { mybox: { url: 'http://127.0.0.1:7900', deploy: { flavor: 'docker', container: 'clodexctl-mybox' } } } });
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force', '-o', 'json'], { runDocker: fakeRunDocker(rec, { volRmCode: 1 }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  const events = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(events.some((o) => o.type === 'data' && o.action === 'failed' && o.volume === 'clodexctl-mybox-data' && o.exit === 1), r.stdout);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts, {});
});

test('undeploy docker: data volume rm failing (text) → names the manual command', async () => {
  const rec = {};
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--force', '--keep-ctx'], { runDocker: fakeRunDocker(rec, { volRmCode: 1 }) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /remove it by hand: docker volume rm clodexctl-mybox-data/);
});

const SHARED_CLUSTER_CTXS = () => ({ current: 'b', contexts: {
  a: { ssm: { ecs: 'shared/a-node', region: 'r' }, token: 'A' },
  b: { ssm: { ecs: 'shared/b-node', region: 'r' }, token: 'B' },
} });

test('undeploy fargate ctx cleanup: shared (unowned) cluster → only this stack\'s ctx removed', async () => {
  const contextsFile = tmpCtxFile(SHARED_CLUSTER_CTXS());
  const r = await cli(['undeploy', 'node', 'a', '--fargate', '--force', '--region', 'r'], {
    execFn: fakeAws({}, { clusterParam: 'shared', resources: [{ LogicalResourceId: 'Service', ResourceType: 'AWS::ECS::Service' }] }), contextsFile,
  });
  assert.strictEqual(r.code, 0, r.stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.ok(!saved.contexts.a, 'shared/a-node → removed');
  assert.deepStrictEqual(saved.contexts.b, { ssm: { ecs: 'shared/b-node', region: 'r' }, token: 'B' });
  assert.strictEqual(saved.current, 'b');
});

test('undeploy fargate ctx cleanup: owned cluster → every ctx on it removed', async () => {
  const contextsFile = tmpCtxFile(SHARED_CLUSTER_CTXS());
  const r = await cli(['undeploy', 'node', 'a', '--fargate', '--force', '--region', 'r'], {
    execFn: fakeAws({}, { clusterParam: 'shared' }), contextsFile,
  });
  assert.strictEqual(r.code, 0, r.stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts, {});
});

const LIVE_SSM = () => ({ ssm: { target: 'i-0abc' }, token: 'LIVE-SSM', deploy: { flavor: 'ssm' } });

test('undeploy helm ctx cleanup: a forced teardown keeps an unrelated context that merely shares the release name (t2045)', async () => {
  const contextsFile = tmpCtxFile({ current: 'mynode', contexts: { mynode: LIVE_SSM() } });
  const r = await cli(['undeploy', 'node', 'mynode', '--helm', '--kube-context', 'staging', '--force'], { execFn: fakeHelm({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /removed context/);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after, { current: 'mynode', contexts: { mynode: LIVE_SSM() } });
});

test('undeploy fargate ctx cleanup: a forced teardown keeps an unrelated SSM context that merely shares the stack name', async () => {
  const contextsFile = tmpCtxFile({ current: 'mynode', contexts: { mynode: LIVE_SSM() } });
  const r = await cli(['undeploy', 'node', 'mynode', '--fargate', '--force'], { execFn: fakeAws({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /removed context/);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after, { current: 'mynode', contexts: { mynode: LIVE_SSM() } });
});

test('undeploy fargate ctx cleanup: a routed fargate context is removed', async () => {
  const contextsFile = tmpCtxFile({ current: 'prod', contexts: {
    prod: { url: 'http://127.0.0.1:7900', token: 'A', deploy: { flavor: 'fargate', stack: 'prod-stack', region: 'us-west-2' } },
  } });
  const r = await cli(['undeploy', 'node', 'prod', '--force'], { execFn: fakeAws({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^removed context "prod" \(was current — cleared\)$/m);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts, {});
});

test('undeploy helm ctx cleanup: an inferred release removes the routed context only, not one named after the release (t2045)', async () => {
  const contextsFile = tmpCtxFile({ current: 'prod', contexts: {
    prod: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: 'kind' }, token: 'TOK-PROD' },
    mynode: LIVE_SSM(),
  } });
  const r = await cli(['undeploy', 'node', 'prod', '--force'], { execFn: fakeHelm({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /removed context "prod" \(was current — cleared\)/);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after, { current: null, contexts: { mynode: LIVE_SSM() } });
});

test('undeploy helm ctx cleanup: a context saved under another name for this release IS removed, one in another namespace or cluster is not (t2045)', async () => {
  const helmCtx = (ns, kc) => ({ kubectl: { target: 'svc/mynode', namespace: ns, context: kc }, token: 'T', deploy: { flavor: 'helm', release: 'mynode', namespace: ns, kubeContext: kc } });
  const contextsFile = tmpCtxFile({ current: null, contexts: {
    prod: helmCtx('clodex', 'staging'),
    other: helmCtx('agents', 'staging'),
    elsewhere: helmCtx('clodex', 'live'),
    bare: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: 'staging' }, token: 'B' },
  } });
  const r = await cli(['undeploy', 'node', 'mynode', '--helm', '--kube-context', 'staging', '--force'], { execFn: fakeHelm({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /removed context "prod", "bare"/);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(after.contexts).sort(), ['elsewhere', 'other']);
});

test('undeploy docker ctx cleanup: a forced teardown on another host keeps a same-named context (t2045)', async () => {
  const contextsFile = tmpCtxFile({ current: 'mybox', contexts: {
    mybox: { ssh: 'user@box', token: 'LIVE', deploy: { flavor: 'docker', container: 'clodexctl-mybox', dockerHost: 'ssh://user@box' } },
  } });
  const before = fs.readFileSync(contextsFile, 'utf8');
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--host', 'ssh://other-box', '--force'], { runDocker: fakeRunDocker({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /removed context/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')), JSON.parse(before));
});

test('undeploy docker ctx cleanup: a routed context is removed, the same container name on another host is not (t2045)', async () => {
  const edgeOn = (host) => ({ ssh: 'user@box', token: 'E', deploy: { flavor: 'docker', container: 'clodexctl-edge', dockerHost: host } });
  const contextsFile = tmpCtxFile({ current: 'edge', contexts: { edge: edgeOn('ssh://user@box'), 'edge-b': edgeOn('ssh://other-box'), mybox: LIVE_SSM() } });
  const r = await cli(['undeploy', 'node', 'edge', '--force'], { runDocker: fakeRunDocker({}, { volumes: ['clodexctl-edge-data'] }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes('removed context "edge" (was current — cleared)'), r.stdout);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')), { current: null, contexts: { 'edge-b': edgeOn('ssh://other-box'), mybox: LIVE_SSM() } });
});

test('undeploy docker ctx cleanup: a context recording this container on this host IS removed whatever its name (t2045)', async () => {
  const dockerCtx = (host) => ({ url: 'http://127.0.0.1:7900', token: 'T', deploy: { flavor: 'docker', container: 'clodexctl-mybox', ...(host ? { dockerHost: host } : {}) } });
  const contextsFile = tmpCtxFile({ current: null, contexts: {
    renamed: dockerCtx('ssh://user@box'),
    local: dockerCtx(null),
    mybox: LIVE_SSM(),
  } });
  const r = await cli(['undeploy', 'node', 'mybox', '--docker', '--host', 'ssh://user@box', '--force'], { runDocker: fakeRunDocker({}), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes('removed context "renamed"'), r.stdout);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(after.contexts).sort(), ['local', 'mybox']);
});

test('undeploy helm ctx cleanup: a forced teardown of the typed name keeps a same-named context that records another release (t2045)', async () => {
  const variants = {
    stored: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: 'kind' }, token: 'T', deploy: { flavor: 'helm', release: 'mynode', namespace: 'clodex', kubeContext: 'kind' } },
    inferred: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: 'kind' }, token: 'T' },
  };
  for (const [label, prod] of Object.entries(variants)) {
    const contextsFile = tmpCtxFile({ current: 'prod', contexts: { prod } });
    const rec = {};
    const r = await cli(['undeploy', 'node', 'prod', '--helm', '--force'], { execFn: fakeHelm(rec), contextsFile });
    assert.strictEqual(r.code, 0, `${label}: ${r.stderr}`);
    assert.ok(rec.calls.some((c) => c.join(' ').startsWith('helm uninstall prod ')), `${label}: the typed name is what is torn down`);
    assert.doesNotMatch(r.stdout, /removed context/, label);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')), { current: 'prod', contexts: { prod } }, label);
  }
});

test('undeploy docker ctx cleanup: a routed record naming another container keeps its context (t2045)', async () => {
  const edge = { ssh: 'user@box', token: 'E', deploy: { flavor: 'docker', container: 'clodexctl-other' } };
  const contextsFile = tmpCtxFile({ current: 'edge', contexts: { edge } });
  const r = await cli(['undeploy', 'node', 'edge', '--force'], { runDocker: fakeRunDocker({}, { volumes: ['clodexctl-edge-data'] }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /removed context/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')), { current: 'edge', contexts: { edge } });
});

const WIRE_A = { target: 'svc/rel-a', namespace: 'agents', context: 'kube-made-up-1' };
const OTHER_N = { url: 'http://127.0.0.1:7900', token: 'tok-made-up-3', deploy: { flavor: 'helm', release: 'n', namespace: 'clodex', kubeContext: null } };
const TWIN_CTX = { kubectl: WIRE_A, token: 'tok-made-up-2', deploy: { flavor: 'helm' } };
const shortFile = (deploy) => ({ current: 'n', contexts: { n: { kubectl: WIRE_A, token: 'tok-made-up-1', deploy }, 'twin-ctx': TWIN_CTX, other: OTHER_N } });
const teardownOf = (release, namespace, kubeContext) => [
  ['helm', 'status', release, '--namespace', namespace, '--kube-context', kubeContext],
  ['helm', 'get', 'manifest', release, '--namespace', namespace, '--kube-context', kubeContext],
  ['helm', 'uninstall', release, '--namespace', namespace, '--kube-context', kubeContext],
  ['kubectl', '--context', kubeContext, '-n', namespace, 'delete', 'pvc', '-l', `app.kubernetes.io/instance=${release},app.kubernetes.io/name=clodex`],
];

function withoutBlockOfN(file) {
  const copy = structuredClone(file);
  if (copy.contexts.n) delete copy.contexts.n.deploy;
  return copy;
}

async function runTwins(shortBlock, fullBlock, extra) {
  const runs = [];
  for (const deploy of [shortBlock, fullBlock]) {
    const rec = {};
    const contextsFile = tmpCtxFile(shortFile(deploy));
    const r = await cli(['undeploy', 'node', 'n', ...extra], { execFn: fakeHelm(rec), contextsFile });
    assert.strictEqual(r.code, 0, r.stderr);
    runs.push({ calls: rec.calls, stdout: r.stdout, saved: JSON.parse(fs.readFileSync(contextsFile, 'utf8')) });
  }
  const [short, twin] = runs;
  assert.deepStrictEqual(short.calls, twin.calls);
  assert.deepStrictEqual(withoutBlockOfN(short.saved), withoutBlockOfN(twin.saved));
  assert.strictEqual(short.stdout, twin.stdout);
  return { ...short, twin };
}

const HELM_TWIN_ROWS = [
  ['a block with only the flavor tears down the transport\'s release and removes its contexts',
    { flavor: 'helm' }, { flavor: 'helm', release: 'rel-a', namespace: 'agents', kubeContext: 'kube-made-up-1' },
    ['--force'], teardownOf('rel-a', 'agents', 'kube-made-up-1'), ['other']],
  ['a block with a namespace keeps it and takes the other two from the transport',
    { flavor: 'helm', namespace: 'other-ns' }, { flavor: 'helm', release: 'rel-a', namespace: 'other-ns', kubeContext: 'kube-made-up-1' },
    ['--force'], teardownOf('rel-a', 'other-ns', 'kube-made-up-1'), ['twin-ctx', 'other']],
  ['a full block wins over the transport in all three',
    { flavor: 'helm', release: 'rel-b', namespace: 'ns-b', kubeContext: 'kube-made-up-2' }, { flavor: 'helm', release: 'rel-b', namespace: 'ns-b', kubeContext: 'kube-made-up-2' },
    ['--force'], teardownOf('rel-b', 'ns-b', 'kube-made-up-2'), ['twin-ctx', 'other']],
  ['the namespace and kube context flags come ahead of the record',
    { flavor: 'helm' }, { flavor: 'helm', release: 'rel-a', namespace: 'agents', kubeContext: 'kube-made-up-1' },
    ['--namespace', 'flag-ns', '--kube-context', 'kube-made-up-3', '--force'], teardownOf('rel-a', 'flag-ns', 'kube-made-up-3'), ['n', 'twin-ctx', 'other']],
  ['--helm forces the typed name and names the record\'s release',
    { flavor: 'helm' }, { flavor: 'helm', release: 'rel-a', namespace: 'agents', kubeContext: 'kube-made-up-1' },
    ['--helm', '--force'], teardownOf('n', 'agents', 'kube-made-up-1'), ['n', 'twin-ctx', 'other']],
];

for (const [label, shortBlock, fullBlock, extra, calls, kept] of HELM_TWIN_ROWS) {
  test(`undeploy helm short block: ${label}`, async () => {
    const r = await runTwins(shortBlock, fullBlock, extra);
    assert.strictEqual(r.calls.length, 4);
    assert.deepStrictEqual(r.calls, calls);
    assert.deepStrictEqual(Object.keys(r.saved.contexts), kept);
    assert.deepStrictEqual(r.saved.contexts.other, OTHER_N);
    if (kept.includes('n')) assert.deepStrictEqual([r.saved.contexts.n.deploy, r.twin.saved.contexts.n.deploy], [shortBlock, fullBlock]);
    if (extra.includes('--helm')) assert.match(r.stdout, /--helm forces the target: tearing down "n" \(the name you typed\), NOT the helm "rel-a" that context "n" records/);
  });
}

test('undeploy node: another context\'s short block is resolved under that context\'s own name', async () => {
  const bare = { url: 'http://127.0.0.1:7900', token: 'tok-made-up-2', deploy: { flavor: 'helm' } };
  const contextsFile = tmpCtxFile({ current: 'n', contexts: {
    n: { kubectl: { target: 'svc/n', namespace: 'clodex' }, token: 'tok-made-up-1', deploy: { flavor: 'helm', release: 'n', namespace: 'clodex', kubeContext: null } },
    bare,
  } });
  const rec = {};
  const r = await cli(['undeploy', 'node', 'n', '--force'], { execFn: fakeHelm(rec), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(rec.calls.some((c) => c[0] === 'helm' && c[1] === 'uninstall' && c[2] === 'n'), 'ENTER: release n was torn down');
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts;
  assert.deepStrictEqual(saved, { bare: { url: 'http://127.0.0.1:7900', token: 'tok-made-up-2', deploy: { flavor: 'helm' } } });
});
