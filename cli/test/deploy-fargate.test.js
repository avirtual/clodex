'use strict';
// deploy-fargate.test.js — the `deploy node <stack> --fargate` flavor: one command
// from the packaged CloudFormation template to a verified Fargate node. Pure
// argv builders (secret VALUES never in argv), stack-name validation, the
// ClusterName-defaults-to-stack rule, the Bedrock skip-oauth branch, the
// wire-token-into-memory read, ctx-entry shape, dry-run byte pins, the
// re-run/no-fail-on-empty-changeset idempotence, and the verify-failure exit —
// all against a scripted execFn (aws is never really spawned) and an injected
// io.probeFargate (no SSM tunnel is ever opened). No live AWS, no real account
// identifiers (an all-zeros placeholder stands in).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../src/deploy');
const { EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const ACCT = '000000000000';   // placeholder account — never a real identifier
const noStack = (name) => `An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id ${name} does not exist`;
const WIRE = 'W'.repeat(48);   // the stack's minted wire token (get-secret-value)

// ── pure builders ────────────────────────────────────────────────────────────

test('fargateTemplatePath: resolves to the packaged template (file exists)', () => {
  assert.ok(fs.existsSync(D.fargateTemplatePath()));
  assert.match(D.fargateTemplatePath(), /cli[/\\]deploy[/\\]clodex-fargate\.yaml$/);
});

test('fargateParamOverrides: ClusterName+Persistent always; the rest only when given', () => {
  // minimal: cluster defaults to the stack name, Persistent defaults false here
  // (the caller passes the resolved bool), nothing else.
  assert.deepStrictEqual(
    D.fargateParamOverrides({ stackName: 'clodex-node', persistent: false }),
    ['ClusterName=clodex-node', 'Persistent=false']);
  // full: explicit cluster wins; every optional appears once, params trail.
  assert.deepStrictEqual(
    D.fargateParamOverrides({
      stackName: 's', cluster: 'my-cluster', image: 'repo@sha256:abc', useBedrock: true,
      noWirescope: true, assignPublicIp: 'DISABLED', subnets: 'subnet-a,subnet-b',
      securityGroup: 'sg-1', persistent: true, params: ['Cpu=2048', 'Memory=8192'],
    }),
    ['ClusterName=my-cluster', 'Persistent=true', 'ImageUri=repo@sha256:abc',
     'UseBedrock=true', 'DisableWirescope=true', 'AssignPublicIp=DISABLED',
     'SubnetIds=subnet-a,subnet-b', 'SecurityGroupId=sg-1', 'Cpu=2048', 'Memory=8192']);
  // no useBedrock/noWirescope → those flags absent (not '=false').
  const j = D.fargateParamOverrides({ stackName: 's', persistent: true }).join(' ');
  assert.doesNotMatch(j, /UseBedrock/);
  assert.doesNotMatch(j, /DisableWirescope/);
});

test('fargateDeployArgs: exact argv — capabilities, no-fail-on-empty-changeset, param overrides last', () => {
  const a = D.fargateDeployArgs({
    stackName: 's', templateFile: '/pkg/clodex-fargate.yaml', region: 'us-west-2',
    paramOverrides: ['ClusterName=s', 'Persistent=true'],
  });
  assert.deepStrictEqual(a, [
    'aws', '--region', 'us-west-2',
    'cloudformation', 'deploy',
    '--stack-name', 's',
    '--template-file', '/pkg/clodex-fargate.yaml',
    '--capabilities', 'CAPABILITY_IAM',
    '--no-fail-on-empty-changeset',
    '--parameter-overrides', 'ClusterName=s', 'Persistent=true',
  ]);
  // no overrides → no --parameter-overrides flag at all.
  const b = D.fargateDeployArgs({ stackName: 's', templateFile: '/t', paramOverrides: [] });
  assert.doesNotMatch(b.join(' '), /--parameter-overrides/);
  // profile before region (awsBase order).
  const c = D.fargateDeployArgs({ stackName: 's', templateFile: '/t', region: 'r', profile: 'p' });
  assert.ok(c.indexOf('--profile') < c.indexOf('--region'));
});

test('fargate secret argv: file:// for oauth (path only), get for the wire token', () => {
  assert.deepStrictEqual(
    D.fargatePutOauthArgs({ stackName: 's', tokenFile: '/tmp/tok' }),
    ['aws', 'secretsmanager', 'put-secret-value', '--secret-id', 's/oauth-token',
     '--secret-string', 'file:///tmp/tok']);
  assert.deepStrictEqual(
    D.fargateGetWireTokenArgs({ stackName: 's', region: 'r' }),
    ['aws', '--region', 'r', 'secretsmanager', 'get-secret-value',
     '--secret-id', 's/wire-token', '--query', 'SecretString', '--output', 'text']);
});

test('parseStackOutputs: Outputs array → map; junk → {}', () => {
  const j = JSON.stringify([
    { OutputKey: 'CtxAddCommand', OutputValue: 'clodexctl ctx add …' },
    { OutputKey: 'RunTaskCommand', OutputValue: 'aws ecs run-task …' },
  ]);
  assert.deepStrictEqual(D.parseStackOutputs(j), { CtxAddCommand: 'clodexctl ctx add …', RunTaskCommand: 'aws ecs run-task …' });
  assert.deepStrictEqual(D.parseStackOutputs('not json'), {});
  assert.deepStrictEqual(D.parseStackOutputs('{}'), {});
});

test('parseBoolFlag: true/false/1/0; anything else → USAGE', () => {
  assert.strictEqual(D.parseBoolFlag('true', 'persistent'), true);
  assert.strictEqual(D.parseBoolFlag('1', 'persistent'), true);
  assert.strictEqual(D.parseBoolFlag('false', 'persistent'), false);
  assert.strictEqual(D.parseBoolFlag('0', 'persistent'), false);
  assert.throws(() => D.parseBoolFlag('yes', 'persistent'), /must be true or false/);
});

test('FARGATE_STACK_RE: CFN stack names — letter start, hyphens ok, no dots/underscores', () => {
  for (const ok of ['a', 'clodex', 'clodex-node', 'Node-1']) assert.ok(D.FARGATE_STACK_RE.test(ok), ok);
  for (const bad of ['1node', '-node', 'a_b', 'my.node', '', 'a'.repeat(129)]) {
    assert.ok(!D.FARGATE_STACK_RE.test(bad), `should reject "${bad}"`);
  }
  assert.ok(D.FARGATE_STACK_RE.test('a'.repeat(128)));
});

// ── flow: scripted execFn (aws) ──────────────────────────────────────────────

// A scripted aws execFn. Records every call; answers the four aws invocations
// the verb makes (sts get-caller-identity, cloudformation deploy, describe-
// stacks, secretsmanager get/put). `wire` is what get-secret-value returns;
// override individual steps to fail via the *Fail hooks.
function fakeAws(rec, {
  wire = WIRE, outputs = null, deployFail = null, getWireFail = null, putFail = null, idFail = null,
  // default-VPC networking (T53): what the ec2 describe-* calls answer. Defaults
  // are a clean default VPC (two default-for-az subnets, a factory-empty SG) so
  // pre-existing flow tests that omit --subnets/--security-group keep passing.
  vpc = 'vpc-default', subnets = ['subnet-b', 'subnet-a'], sg = 'sg-default', sgInbound = [],
  vpcFail = null, subnetsFail = null, sgFail = null,
  // effective-region resolution (T55): what `aws configure get region` answers
  // when no --region flag is given. Default a clean profile region so flow tests
  // that omit --region keep passing; configRegion:'' / configRegionFail model
  // an unset key (aws exits non-zero → runAws throws → unresolved + WARN).
  configRegion = 'us-east-1', configRegionFail = null,
  stack = null, stackFail = null, stackStatus = 'CREATE_COMPLETE',
} = {}) {
  rec.calls = [];
  const outs = outputs || [
    { OutputKey: 'RunTaskCommand', OutputValue: 'aws ecs run-task --cluster CL …' },
    { OutputKey: 'PutTokenCommand', OutputValue: 'aws secretsmanager put-secret-value --secret-id S/oauth-token …' },
  ];
  return async (cmd, args) => {
    rec.calls.push([cmd, ...args]);
    const j = cmd + ' ' + args.join(' ');
    if (j.includes('ec2 describe-vpcs')) {
      if (vpcFail) { const e = new Error('vpc failed'); e.stderr = vpcFail; throw e; }
      return { stdout: (vpc || '') + '\n' };   // --output text: id or empty when none
    }
    if (j.includes('ec2 describe-subnets')) {
      if (subnetsFail) { const e = new Error('subnets failed'); e.stderr = subnetsFail; throw e; }
      return { stdout: (subnets || []).join('\t') + '\n' };   // --output text: tab-separated
    }
    if (j.includes('ec2 describe-security-groups')) {
      if (sgFail) { const e = new Error('sg failed'); e.stderr = sgFail; throw e; }
      return { stdout: JSON.stringify({ SecurityGroups: sg ? [{ GroupId: sg, IpPermissions: sgInbound }] : [] }) };
    }
    if (j.includes('configure get region')) {
      // aws exits non-zero for an unset key: model that as a throw (no stderr).
      if (configRegionFail || !configRegion) { const e = new Error('config get failed'); if (configRegionFail) e.stderr = configRegionFail; throw e; }
      return { stdout: configRegion + '\n' };
    }
    if (j.includes('sts get-caller-identity')) {
      if (idFail) { const e = new Error('id failed'); e.stderr = idFail; throw e; }
      return { stdout: JSON.stringify({ Account: ACCT, Arn: `arn:aws:iam::${ACCT}:user/op`, UserId: 'AIDA' }) };
    }
    if (j.includes('cloudformation deploy')) {
      if (deployFail) { const e = new Error('deploy failed'); e.stderr = deployFail; throw e; }
      return { stdout: 'Successfully created/updated stack' };
    }
    if (j.includes('cloudformation describe-stacks')) {
      if (!j.includes('Stacks[0].Outputs')) {
        if (!stack) throw Object.assign(new Error('describe failed'), { stderr: stackFail || noStack(args[args.indexOf('--stack-name') + 1]) });
        return { stdout: JSON.stringify({ Stacks: [{ StackStatus: stackStatus, Parameters: Object.entries(stack).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })) }] }) };
      }
      return { stdout: JSON.stringify(outs) };
    }
    if (j.includes('secretsmanager get-secret-value')) {
      if (getWireFail) { const e = new Error('get failed'); e.stderr = getWireFail; throw e; }
      return { stdout: wire + '\n' };   // real get-secret-value --output text has a trailing newline
    }
    if (j.includes('secretsmanager put-secret-value')) {
      if (putFail) { const e = new Error('put failed'); e.stderr = putFail; throw e; }
      return { stdout: JSON.stringify({ VersionId: 'v1' }) };
    }
    throw new Error('unexpected aws call: ' + j);
  };
}

const noSsh = async () => { throw new Error('no ssh in this test'); };

async function cli(argv, io = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s),
    env: io.env || {},
    sshRunFn: noSsh, sshReadFile: noSsh,
    contextsFile: io.contextsFile || path.join(os.tmpdir(), 'nonexistent-clodexctl', 'contexts.json'),
    ...io,
  });
  return { code, stdout, stderr };
}
const ALL_FIVE = ['--cluster', 's', '--persistent', 'true', '--subnets', 'subnet-x', '--security-group', 'sg-x', '--assign-public-ip', 'ENABLED'];
function tmpCtxFile() { return path.join(mkTmpRoot('clodexctl-fargate-t-'), 'contexts.json'); }
function tokenFile(body = 'sk-oauth-secret\n') {
  const dir = mkTmpRoot('clodexctl-fargate-tok-');
  const tf = path.join(dir, 'tok'); fs.writeFileSync(tf, body); return tf;
}

test('deploy fargate happy path: preflight→deploy→oauth→wire-token→ctx→verify', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const tf = tokenFile();
  let verifiedWith = null;
  const { code, stdout } = await cli(['deploy', 'node', 'clodex-node', '--fargate', '--region', 'us-west-2', '--token-file', tf], {
    execFn: fakeAws(rec),
    probeFargate: async (entry, token) => { verifiedWith = { entry, token }; return { app: 'clodex', host: 'node', version: '9.9.9', caps: [] }; },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  // preflight echoed identity (account+arn), never a secret.
  assert.match(stdout, new RegExp(`identity: account ${ACCT}`));
  assert.match(stdout, /context "clodex-node" saved/);
  assert.match(stdout, /verified — clodex host=node version=9\.9\.9/);
  // the deploy argv: packaged template, ClusterName defaults to the stack, and
  // the wire token VALUE appears NOWHERE in any argv.
  const deployCall = rec.calls.find((c) => c.join(' ').includes('cloudformation deploy'));
  assert.ok(deployCall.includes(D.fargateTemplatePath()), 'packaged template path');
  assert.ok(deployCall.includes('ClusterName=clodex-node'), 'ClusterName defaults to stack');
  assert.ok(deployCall.includes('Persistent=true'), 'default persistent');
  assert.ok(!rec.calls.some((c) => c.some((a) => String(a).includes(WIRE))), 'wire token value never in argv');
  assert.ok(!stdout.includes(WIRE), 'wire token value never in output');
  // oauth put used file:// (only the PATH crosses argv), never the secret value.
  const putCall = rec.calls.find((c) => c.join(' ').includes('put-secret-value'));
  assert.ok(putCall.includes(`file://${path.resolve(tf)}`), 'oauth rides file://');
  assert.ok(!putCall.some((a) => String(a).includes('sk-oauth-secret')), 'oauth value never in argv');
  // verify used the ssm-ecs entry + the stack's (trimmed) wire token.
  assert.deepStrictEqual(verifiedWith.entry.ssm, { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' });
  assert.strictEqual(verifiedWith.token, WIRE);
  // saved ctx: ssm-ecs kind, token, no stray fields.
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts['clodex-node'], {
    ssm: { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' },
    webPort: 8080,   // T55: the image's fixed web GUI port, pinned so `web` lands on 8080
    token: WIRE,
    // deploy (t54): the CF stack, which is NOT the ssm target above — that
    // names the ECS task family this stack happens to run. Recovering the
    // stack from the transport means splitting off a "-node" suffix.
    deploy: { flavor: 'fargate', stack: 'clodex-node', region: 'us-west-2' },
  });
  assert.strictEqual(saved.current, 'clodex-node');
  // only aws was ever exec'd.
  assert.ok(!rec.calls.some(([c]) => c !== 'aws'), 'only aws called');
});

test('deploy fargate saves into the contexts file as it is at save time, not the copy read before the deploy', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'x', contexts: { x: { url: 'http://x' } } }));
  const aws = fakeAws({});
  const { code, stderr } = await cli(['deploy', 'node', 'clodex-node', '--fargate', '--region', 'us-west-2'], {
    execFn: async (cmd, args) => {
      if (args.join(' ').includes('cloudformation deploy')) {
        fs.writeFileSync(contextsFile, JSON.stringify({ current: 'b', contexts: { x: { url: 'http://x' }, b: { url: 'http://b', token: 'tb' } } }));
      }
      return aws(cmd, args);
    },
    probeFargate: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0, stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.contexts).sort(), ['b', 'clodex-node', 'x']);
  assert.strictEqual(saved.contexts.b.token, 'tb');
  assert.strictEqual(saved.current, 'b');
});

test('deploy fargate: --cluster overrides the default; --profile flows through', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code } = await cli(['deploy', 'node', 's', '--fargate', '--cluster', 'shared', '--profile', 'prod', '--use-bedrock'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  const deployCall = rec.calls.find((c) => c.join(' ').includes('cloudformation deploy'));
  assert.ok(deployCall.includes('ClusterName=shared'));
  assert.ok(deployCall.includes('--profile') && deployCall.includes('prod'));
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  // no --region → resolved from the profile (fakeAws configRegion default) + pinned.
  assert.deepStrictEqual(saved.contexts.s.ssm, { ecs: 'shared/s-node', region: 'us-east-1', profile: 'prod' });
  // the resolved region was queried profile-aware, WITHOUT a --region flag.
  const cfgCall = rec.calls.find((c) => c.join(' ').includes('configure get region'));
  assert.ok(cfgCall, 'configure get region was called when --region was omitted');
  assert.ok(cfgCall.includes('--profile') && cfgCall.includes('prod'), 'profile-aware');
  assert.ok(!cfgCall.includes('--region'), 'never carries --region');
});

test('deploy fargate --use-bedrock: NO oauth secret is touched (put-secret-value never runs)', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.ok(deployHasParam(rec, 'UseBedrock=true'));
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('put-secret-value')), 'no oauth put on Bedrock');
  // no "no claude token" warning either — Bedrock has no oauth secret.
  assert.doesNotMatch(stdout, /no claude token/i);
});

test('deploy fargate: no token file (non-Bedrock) → LOUD warn + manual PutTokenCommand, deploy still succeeds', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--no-ctx'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /WARNING: no claude token/);
  assert.match(stdout, /put-secret-value --secret-id S\/oauth-token/);   // the stack's PutTokenCommand
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('put-secret-value')), 'nothing put when no file');
  assert.match(stdout, /verified/);
});

test('deploy fargate: CLODEX_CLAUDE_TOKEN_FILE env supplies the token file', async () => {
  const rec = {};
  const tf = tokenFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--no-ctx'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
    env: { CLODEX_CLAUDE_TOKEN_FILE: tf },
  });
  assert.strictEqual(code, 0);
  const putCall = rec.calls.find((c) => c.join(' ').includes('put-secret-value'));
  assert.ok(putCall.includes(`file://${path.resolve(tf)}`));
  assert.doesNotMatch(stdout, /WARNING: no claude token/);
});

test('deploy fargate: a missing --token-file fails fast (USAGE) before any AWS call', async () => {
  let ran = false;
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--token-file', '/no/such/token'], {
    execFn: async () => { ran = true; return { stdout: '' }; },
    probeFargate: async () => ({}),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /--token-file not found/);
  assert.strictEqual(ran, false);
});

const DOLLAR_REFUSAL = 'the token file has "$" in its full path, and the aws CLI expands variables in a file:// path: use a file whose full path has no "$"';

async function assertDollarRefused(literal, viaEnv) {
  const root = mkTmpRoot('clodexctl-fargate-tok-');
  const tf = path.join(root, literal);
  fs.mkdirSync(path.dirname(tf), { recursive: true });
  fs.writeFileSync(tf, 'tok-made-up-1\n');
  let calls = 0;
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--no-ctx', ...(viaEnv ? [] : ['--token-file', tf])], {
    execFn: async () => { calls++; return { stdout: '' }; },
    probeFargate: async () => ({}),
    ...(viaEnv ? { env: { CLODEX_CLAUDE_TOKEN_FILE: tf } } : {}),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.ok(stderr.includes(DOLLAR_REFUSAL), stderr);
  assert.ok(!stderr.includes(root), stderr);
  assert.strictEqual(calls, 0);
}

for (const literal of ['a$b/tok', '$HOME/tok', 'a${b}/tok', 'end$/tok', 'plain/tok$1']) {
  test(`deploy fargate: a --token-file at ${literal} is refused before any AWS call`, () => assertDollarRefused(literal, false));
}

test('deploy fargate: a CLODEX_CLAUDE_TOKEN_FILE at a$b/tok is refused before any AWS call', () => assertDollarRefused('a$b/tok', true));

test('deploy fargate: a typed a$b/.. that resolves to a path without "$" is accepted', async () => {
  const root = mkTmpRoot('clodexctl-fargate-tok-');
  fs.mkdirSync(path.join(root, 'a$b'));
  fs.writeFileSync(path.join(root, 'tok'), 'tok-made-up-1\n');
  const typed = root + '/a$b/../tok';
  assert.ok(typed.includes('$'));
  const rec = {};
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--no-ctx', '--token-file', typed], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0, stderr);
  const putCall = rec.calls.find((c) => c.join(' ').includes('put-secret-value'));
  assert.ok(putCall.includes('file://' + path.join(root, 'tok')));
});

test('deploy fargate --persistent false: infra only — prints RunTaskCommand, SKIPS verify', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  let probed = false;
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--persistent', 'false', '--use-bedrock'], {
    execFn: fakeAws(rec), probeFargate: async () => { probed = true; return {}; }, contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(probed, false, 'verify skipped for a non-persistent stack');
  assert.ok(deployHasParam(rec, 'Persistent=false'));
  assert.match(stdout, /infrastructure deployed \(Persistent=false\)/);
  assert.match(stdout, /aws ecs run-task/);
  // ctx still saved BEFORE the (skipped) verify.
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.ok(saved.contexts.s.ssm);
});

test('deploy fargate: re-run is an idempotent update — --no-fail-on-empty-changeset, wire token NEVER re-put', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 's', contexts: { s: { ssm: { ecs: 's/s-node' }, token: WIRE } } }));
  const { code } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--force'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  const deployCall = rec.calls.find((c) => c.join(' ').includes('cloudformation deploy'));
  assert.ok(deployCall.includes('--no-fail-on-empty-changeset'), 'no-change re-run is green');
  // the wire token is READ (get) but NEVER written — the stack owns it, no rotation.
  assert.ok(rec.calls.some((c) => c.join(' ').includes('get-secret-value') && c.join(' ').includes('wire-token')));
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('put-secret-value') && c.join(' ').includes('wire-token')), 'wire token never rotated');
});

test('deploy fargate --dry-run: plan only — deploy/put/get argv with a file:// placeholder, nothing runs', async () => {
  let ran = false;
  const contextsFile = tmpCtxFile();
  const tf = tokenFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--region', 'eu-west-1', '--token-file', tf,
    ...ALL_FIVE, '--dry-run'], {
    execFn: async () => { ran = true; return { stdout: '' }; },
    probeFargate: async () => { throw new Error('should not verify'); },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(ran, false);
  assert.match(stdout, /dry-run — would deploy the Fargate stack "s"/);
  assert.match(stdout, new RegExp(D.fargateTemplatePath().replace(/[/\\.]/g, '.')));
  assert.match(stdout, /ClusterName=s Persistent=true/);
  assert.match(stdout, /put-secret-value --secret-id s\/oauth-token --secret-string file:\/\/<oauth-token-file>/);
  assert.match(stdout, /get-secret-value --secret-id s\/wire-token/);
  assert.match(stdout, /context s \(ssm-ecs s\/s-node/);
  // the real token file path is NOT leaked into the dry-run (placeholder only).
  assert.doesNotMatch(stdout, new RegExp(path.resolve(tf).replace(/[/\\.]/g, '.')));
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy fargate: the wire token value never rides the dry-run (no fetch happens at all)', async () => {
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', ...ALL_FIVE, '--dry-run'], {
    execFn: async () => { throw new Error('nothing runs on --dry-run'); },
    probeFargate: async () => ({}),
  });
  assert.strictEqual(code, 0);
  assert.doesNotMatch(stdout, /[A-Z]{48}/);   // the placeholder WIRE shape never appears
});

test('deploy fargate: verify failure → nonzero exit; ctx already saved, message points at describe node --test', async () => {
  const { CliError } = require('../src/errors');
  const contextsFile = tmpCtxFile();
  const { code, stdout, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws({}),
    probeFargate: async () => { throw new CliError(EXIT.CONNECT, 'no running task for family s-node'); },
    contextsFile,
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stdout, /did not answer over the SSM tunnel/);
  assert.match(stderr, /context was saved.*describe node .*--test --verbose/);
  assert.doesNotMatch(stderr, /[A-Z]{48}/);   // token never rides the error
  // ctx upsert happened BEFORE verify — the stack is live, keep the handle.
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.ok(saved.contexts.s.ssm);
});

test('deploy fargate: verify failure with a SKIPPED ctx (collision, no --force) says NOT saved', async () => {
  const { CliError } = require('../src/errors');
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { s: { url: 'http://old' } } }));
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws({}),
    probeFargate: async () => { throw new CliError(EXIT.CONNECT, 'no running task'); },
    contextsFile,
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stderr, /context was NOT saved/);
  assert.match(stderr, /--force/);
  assert.doesNotMatch(stderr, /context was saved/);
  // the old entry is untouched.
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.s.url, 'http://old');
});

test('deploy fargate --no-ctx: verifies but saves nothing', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws({}), probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /verified/);
  assert.doesNotMatch(stdout, /context .* saved/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy fargate: ctx collision kept unless --force (verify still runs on the fresh entry)', async () => {
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { s: { url: 'http://old' } } }));
  let probed = 0;
  const skip = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws({}), probeFargate: async () => { probed++; return { app: 'clodex' }; }, contextsFile,
  });
  assert.strictEqual(skip.code, 0);
  assert.match(skip.stdout, /already exists — kept it/);
  assert.strictEqual(probed, 1);   // verify ran against the fresh entry regardless
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.s.url, 'http://old');
  const force = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--force'], {
    execFn: fakeAws({}), probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(force.code, 0);
  assert.match(force.stdout, /context "s" updated/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.s.ssm, { ecs: 's/s-node', region: 'us-east-1' });
});

test('deploy fargate --json: NDJSON step/ok + context + verify, no token leak', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '-o', 'json'], {
    execFn: fakeAws({}), probeFargate: async () => ({ app: 'clodex', host: 's', version: '1.0', caps: [] }), contextsFile,
  });
  assert.strictEqual(code, 0);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  for (const n of ['preflight', 'template', 'wire-token', 'verify']) {
    assert.ok(objs.some((o) => o.type === 'step' && o.name === n), `step ${n}`);
    assert.ok(objs.some((o) => o.type === 'ok' && o.name === n), `ok ${n}`);
  }
  assert.ok(objs.some((o) => o.type === 'context' && o.action === 'added' && o.name === 's'));
  assert.deepStrictEqual(objs[objs.length - 1], { type: 'verify', ok: true, host: 's', version: '1.0', caps: [] });
  assert.doesNotMatch(stdout, /[A-Z]{48}/);
});

test('deploy fargate: the stack wire token being empty/malformed → SERVER, no ctx/verify', async () => {
  const contextsFile = tmpCtxFile();
  let probed = false;
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws({}, { wire: '   ' }),   // whitespace-only → malformed
    probeFargate: async () => { probed = true; return {}; }, contextsFile,
  });
  assert.strictEqual(code, EXIT.SERVER);
  assert.match(stderr, /wire token.*empty or malformed/);
  assert.strictEqual(probed, false);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy fargate: cloudformation deploy failure → SERVER with aws stderr, nothing downstream', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws({}, { deployFail: 'ROLLBACK_COMPLETE: resource X failed' }),
    probeFargate: async () => { throw new Error('should not verify'); }, contextsFile,
  });
  assert.strictEqual(code, EXIT.SERVER);
  assert.match(stderr, /cloudformation deploy failed/);
  assert.match(stderr, /ROLLBACK_COMPLETE/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy fargate: --param validates KEY=VALUE; a bad token → USAGE before any AWS call', async () => {
  let ran = false;
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--param', 'not-a-pair'], {
    execFn: async () => { ran = true; return { stdout: '' }; }, probeFargate: async () => ({}),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /bad --param/);
  assert.strictEqual(ran, false);
});

test('deploy fargate: --assign-public-ip rejects a non-ENABLED/DISABLED value', async () => {
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--assign-public-ip', 'yes'], {
    execFn: async () => ({ stdout: '' }), probeFargate: async () => ({}),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /--assign-public-ip must be ENABLED or DISABLED/);
});

const disableWirescope = (argv) => argv.filter((a) => a.startsWith('DisableWirescope'));

test('fargateParamOverrides: DisableWirescope is false for on, true for off, and left out for neither', () => {
  const base = { stackName: 's', useBedrock: true, assignPublicIp: 'DISABLED', persistent: true };
  assert.deepStrictEqual(D.fargateParamOverrides({ ...base, wirescopeOn: true }),
    ['ClusterName=s', 'Persistent=true', 'UseBedrock=true', 'DisableWirescope=false', 'AssignPublicIp=DISABLED']);
  assert.deepStrictEqual(D.fargateParamOverrides({ ...base, noWirescope: true }),
    ['ClusterName=s', 'Persistent=true', 'UseBedrock=true', 'DisableWirescope=true', 'AssignPublicIp=DISABLED']);
  assert.deepStrictEqual(D.fargateParamOverrides(base),
    ['ClusterName=s', 'Persistent=true', 'UseBedrock=true', 'AssignPublicIp=DISABLED']);
});

test('deploy fargate --wirescope: DisableWirescope=false is in the aws argv; no flag sends none', async () => {
  const rec = {};
  const io = { execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }) };
  const deployCall = () => rec.calls.find((c) => c.includes('cloudformation') && c.includes('deploy'));
  const on = await cli(['deploy', 'node', 's', '--fargate', '--wirescope', '--no-ctx'], io);
  assert.strictEqual(on.code, 0, on.stderr);
  assert.deepStrictEqual(disableWirescope(deployCall()), ['DisableWirescope=false']);
  rec.calls.length = 0;
  await cli(['deploy', 'node', 's', '--fargate', '--no-ctx'], io);
  assert.ok(deployCall().includes('ClusterName=s'), 'ENTER: the flagless run deployed');
  assert.deepStrictEqual(disableWirescope(deployCall()), []);
});

test('deploy fargate --wirescope --no-wirescope: refused with exit 2 naming both flags, before any AWS call', async () => {
  const rec = {};
  const io = { execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }) };
  const both = await cli(['deploy', 'node', 's', '--fargate', '--wirescope', '--no-wirescope', '--no-ctx'], io);
  assert.deepStrictEqual([both.code, rec.calls], [2, []]);
  assert.ok(both.stderr.includes('--wirescope and --no-wirescope are opposites; give one of them'), both.stderr);
  const one = await cli(['deploy', 'node', 's', '--fargate', '--no-wirescope', '--no-ctx'], io);
  assert.strictEqual(one.code, 0, one.stderr);
  assert.ok(rec.calls.length > 0, 'control: the recorder sees the run without the conflict');
});

// ── default-VPC networking auto-detect (T53) ─────────────────────────────────

// pure builders + posture gate
test('fargateDescribe*Args: exact ec2 argv — default-VPC filters, query/output shape', () => {
  assert.deepStrictEqual(D.fargateDescribeVpcsArgs({ region: 'us-west-2' }), [
    'aws', '--region', 'us-west-2', 'ec2', 'describe-vpcs',
    '--filters', 'Name=is-default,Values=true', '--query', 'Vpcs[].VpcId', '--output', 'text']);
  assert.deepStrictEqual(D.fargateDescribeSubnetsArgs({ vpcId: 'vpc-1', profile: 'p' }), [
    'aws', '--profile', 'p', 'ec2', 'describe-subnets',
    '--filters', 'Name=vpc-id,Values=vpc-1', 'Name=default-for-az,Values=true',
    '--query', 'Subnets[].SubnetId', '--output', 'text']);
  assert.deepStrictEqual(D.fargateDescribeSgArgs({ vpcId: 'vpc-1' }), [
    'aws', 'ec2', 'describe-security-groups',
    '--filters', 'Name=vpc-id,Values=vpc-1', 'Name=group-name,Values=default', '--output', 'json']);
});

test('fargateSgInboundWarning: factory-benign → null; a real inbound rule → offender line', () => {
  // empty → benign
  assert.strictEqual(D.fargateSgInboundWarning('sg-1', []), null);
  // only self-referencing pair → benign (the default SG's factory all-self rule)
  assert.strictEqual(D.fargateSgInboundWarning('sg-1', [{ IpProtocol: '-1', UserIdGroupPairs: [{ GroupId: 'sg-1' }] }]), null);
  // a CIDR grant → warned, with proto/port/source
  const w = D.fargateSgInboundWarning('sg-1', [{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: '0.0.0.0/0' }] }]);
  assert.match(w, /sg-1 has inbound rules: tcp 22 from 0\.0\.0\.0\/0/);
  assert.match(w, /needs NO inbound/);
  // a FOREIGN group reference is not factory → warned
  assert.match(D.fargateSgInboundWarning('sg-1', [{ IpProtocol: '-1', UserIdGroupPairs: [{ GroupId: 'sg-other' }] }]), /all from sg-other/);
  // a port RANGE renders as from-to
  assert.match(D.fargateSgInboundWarning('sg-1', [{ IpProtocol: 'tcp', FromPort: 8000, ToPort: 8100, IpRanges: [{ CidrIp: '10.0.0.0/8' }] }]), /tcp 8000-8100 from 10\.0\.0\.0\/8/);
});

test('deploy fargate: both --subnets and --security-group given → ZERO ec2 calls, explicit ids used', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx',
    '--subnets', 'subnet-A,subnet-B', '--security-group', 'sg-X'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('ec2 describe')), 'no detection when both flags given');
  assert.ok(deployHasParam(rec, 'SubnetIds=subnet-A,subnet-B'), 'explicit subnets used');
  assert.ok(deployHasParam(rec, 'SecurityGroupId=sg-X'), 'explicit sg used');
  // no auto AssignPublicIp when subnets were explicit and the flag was omitted.
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('AssignPublicIp')), 'no implied public ip on explicit subnets');
});

test('deploy fargate: BOTH flags missing → full detect, resolved ids in overrides, ENABLED implied, loud lines', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  // all three describes ran (vpc, subnets, sg).
  assert.ok(rec.calls.some((c) => c.join(' ').includes('ec2 describe-vpcs')));
  assert.ok(rec.calls.some((c) => c.join(' ').includes('ec2 describe-subnets')));
  assert.ok(rec.calls.some((c) => c.join(' ').includes('ec2 describe-security-groups')));
  // resolved ids fed the SAME template params; subnets are SORTED (stable order).
  assert.ok(deployHasParam(rec, 'SubnetIds=subnet-a,subnet-b'), 'subnets resolved + sorted');
  assert.ok(deployHasParam(rec, 'SecurityGroupId=sg-default'));
  assert.ok(deployHasParam(rec, 'AssignPublicIp=ENABLED'), 'public ip implied by auto subnets');
  // loud, one line per resolved item.
  assert.match(stdout, /network: default VPC vpc-default \[auto-detected\]/);
  assert.match(stdout, /network: subnets subnet-a,subnet-b \[auto-detected\]/);
  assert.match(stdout, /network: security-group sg-default \[auto-detected\]/);
  assert.match(stdout, /network: assign-public-ip ENABLED \[implied by default-VPC subnets\]/);
});

test('deploy fargate: only --security-group given → detect SUBNETS only (one describe path skipped)', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx', '--security-group', 'sg-mine'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.ok(rec.calls.some((c) => c.join(' ').includes('ec2 describe-vpcs')));
  assert.ok(rec.calls.some((c) => c.join(' ').includes('ec2 describe-subnets')));
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('ec2 describe-security-groups')), 'no SG describe when sg explicit');
  assert.ok(deployHasParam(rec, 'SubnetIds=subnet-a,subnet-b'));
  assert.ok(deployHasParam(rec, 'SecurityGroupId=sg-mine'), 'explicit sg wins');
  assert.ok(deployHasParam(rec, 'AssignPublicIp=ENABLED'), 'implied by the auto-detected subnets');
  assert.doesNotMatch(stdout, /network: security-group/);   // sg wasn't auto-detected
});

test('deploy fargate: only --subnets given → detect SG only, NO implied public ip (subnets were explicit)', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx', '--subnets', 'subnet-mine'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('ec2 describe-subnets')), 'no subnet describe when subnets explicit');
  assert.ok(rec.calls.some((c) => c.join(' ').includes('ec2 describe-security-groups')));
  assert.ok(deployHasParam(rec, 'SubnetIds=subnet-mine'));
  assert.ok(deployHasParam(rec, 'SecurityGroupId=sg-default'));
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('AssignPublicIp')), 'public ip NOT implied — subnets were explicit');
  assert.doesNotMatch(stdout, /assign-public-ip ENABLED \[implied/);
});

test('deploy fargate: explicit --assign-public-ip DISABLED SURVIVES auto-detected subnets (explicit wins the trap)', async () => {
  // break-verify of the implied-ENABLED rule: a user who deliberately passes
  // DISABLED (private subnets they detect for) must NOT be overridden.
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx', '--assign-public-ip', 'DISABLED'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.ok(deployHasParam(rec, 'AssignPublicIp=DISABLED'), 'explicit DISABLED survives detection');
  assert.ok(!deployHasParam(rec, 'AssignPublicIp=ENABLED'), 'never flipped to ENABLED');
  assert.doesNotMatch(stdout, /implied by default-VPC subnets/);
});

test('deploy fargate: no default VPC → USAGE naming BOTH flags, nothing deployed', async () => {
  const rec = {};
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws(rec, { vpc: '' }), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /no default VPC/);
  assert.match(stderr, /--subnets and --security-group/);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('cloudformation deploy')), 'aborts before deploy');
});

test('deploy fargate: default VPC with no default-for-az subnets → USAGE naming both flags', async () => {
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws({}, { subnets: [] }), probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /no default-for-az subnets/);
  assert.match(stderr, /--subnets and --security-group/);
});

test('deploy fargate: an auto-detected SG with a real inbound rule → loud WARNING, deploy PROCEEDS', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws(rec, { sgInbound: [{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: '0.0.0.0/0' }] }] }),
    probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);   // warn-don't-block
  assert.match(stdout, /WARNING: detected default SG sg-default has inbound rules: tcp 22 from 0\.0\.0\.0\/0/);
  assert.ok(rec.calls.some((c) => c.join(' ').includes('cloudformation deploy')), 'proceeds past the warning');
  assert.match(stdout, /verified|verify/);
});

test('deploy fargate: a factory default SG (all-self rule) → NO warning', async () => {
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws({}, { sgInbound: [{ IpProtocol: '-1', UserIdGroupPairs: [{ GroupId: 'sg-default' }] }] }),
    probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.doesNotMatch(stdout, /WARNING: detected default SG/);
});

test('deploy fargate --dry-run: detection RUNS (read-only) and the plan carries the resolved ids', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--dry-run'], {
    execFn: fakeAws(rec), probeFargate: async () => { throw new Error('no verify on dry-run'); },
  });
  assert.strictEqual(code, 0);
  // the read-only describes ran; the mutating deploy did NOT.
  assert.ok(rec.calls.some((c) => c.join(' ').includes('ec2 describe-vpcs')), 'detection runs on dry-run (read-only)');
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('cloudformation deploy')), 'no mutating deploy on dry-run');
  // the plan shows the REAL resolved ids + the auto-detected network lines.
  assert.match(stdout, /network: default VPC vpc-default \[auto-detected\]/);
  assert.match(stdout, /SubnetIds=subnet-a,subnet-b/);
  assert.match(stdout, /AssignPublicIp=ENABLED/);
});

test('deploy fargate --json --dry-run: the dry-run event carries network{vpcId,subnets,securityGroup,assignPublicIp,autoDetected}', async () => {
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--dry-run', '-o', 'json'], {
    execFn: fakeAws({}), probeFargate: async () => { throw new Error('no verify'); },
  });
  assert.strictEqual(code, 0);
  const obj = stdout.trim().split('\n').map((l) => JSON.parse(l)).find((o) => o.type === 'dry-run');
  assert.deepStrictEqual(obj.network, {
    vpcId: 'vpc-default', subnets: ['subnet-a', 'subnet-b'], securityGroup: 'sg-default',
    assignPublicIp: 'ENABLED', autoDetected: { subnets: true, securityGroup: true },
  });
  assert.deepStrictEqual(obj.kept, []);
});

const LIVE = {
  ClusterName: 'custom-made-up', Persistent: 'false', SubnetIds: 'subnet-made-up-1,subnet-made-up-2',
  SecurityGroupId: 'sg-made-up-1', AssignPublicIp: 'DISABLED',
};
const OVER = ['deploy', 'node', 's', '--fargate', '--use-bedrock'];
const READ = ['aws', 'cloudformation', 'describe-stacks', '--stack-name', 's', '--output', 'json'];
const LIVE_OVERRIDES = ['ClusterName=custom-made-up', 'Persistent=false', 'UseBedrock=true', 'AssignPublicIp=DISABLED',
  'SubnetIds=subnet-made-up-1,subnet-made-up-2', 'SecurityGroupId=sg-made-up-1'];
const KEPT_LINES = [
  '  stack: ClusterName custom-made-up [kept from the stack]',
  '  stack: Persistent false [kept from the stack]',
  '  stack: SubnetIds subnet-made-up-1,subnet-made-up-2 [kept from the stack]',
  '  stack: SecurityGroupId sg-made-up-1 [kept from the stack]',
  '  stack: AssignPublicIp DISABLED [kept from the stack]',
  '  note: if this update replaces the task, the node starts without its sessions and local state, because the stack has no volume',
];
const isDeploy = (c) => c.join(' ').includes('cloudformation deploy');
const ec2Calls = (rec) => rec.calls.filter((c) => c.includes('ec2'));
const overridesOf = (rec) => { const c = rec.calls.find(isDeploy) || []; return c.slice(c.indexOf('--parameter-overrides') + 1); };
const stackLines = (stdout) => stdout.split('\n').filter((l) => /^ {2}(stack|note|network):/.test(l));

async function overStack(extra, opts, argv = OVER) {
  const rec = {};
  const contextsFile = tmpCtxFile();
  let probes = 0;
  const r = await cli([...argv, ...extra], {
    execFn: fakeAws(rec, opts), probeFargate: async () => { probes += 1; return { app: 'clodex' }; }, contextsFile,
  });
  return { ...r, rec, probes, contextsFile };
}

test('deploy fargate over a stack: no flag typed sends the five values the stack reports and detects nothing', async () => {
  const r = await overStack([], { stack: LIVE });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(overridesOf(r.rec), LIVE_OVERRIDES);
  assert.deepStrictEqual(r.rec.calls[0], READ);
  assert.deepStrictEqual(ec2Calls(r.rec), []);
  assert.strictEqual(r.probes, 0);
  assert.deepStrictEqual(stackLines(r.stdout), KEPT_LINES);
  assert.strictEqual(JSON.parse(fs.readFileSync(r.contextsFile, 'utf8')).contexts.s.ssm.ecs, 'custom-made-up/s-node');
});

for (const [flag, value, overrides] of [
  ['--cluster', 'typed-made-up', ['ClusterName=typed-made-up', 'Persistent=false', 'UseBedrock=true', 'AssignPublicIp=DISABLED', 'SubnetIds=subnet-made-up-1,subnet-made-up-2', 'SecurityGroupId=sg-made-up-1']],
  ['--persistent', 'true', ['ClusterName=custom-made-up', 'Persistent=true', 'UseBedrock=true', 'AssignPublicIp=DISABLED', 'SubnetIds=subnet-made-up-1,subnet-made-up-2', 'SecurityGroupId=sg-made-up-1']],
  ['--subnets', 'subnet-made-up-9', ['ClusterName=custom-made-up', 'Persistent=false', 'UseBedrock=true', 'AssignPublicIp=DISABLED', 'SubnetIds=subnet-made-up-9', 'SecurityGroupId=sg-made-up-1']],
  ['--security-group', 'sg-made-up-9', ['ClusterName=custom-made-up', 'Persistent=false', 'UseBedrock=true', 'AssignPublicIp=DISABLED', 'SubnetIds=subnet-made-up-1,subnet-made-up-2', 'SecurityGroupId=sg-made-up-9']],
  ['--assign-public-ip', 'ENABLED', ['ClusterName=custom-made-up', 'Persistent=false', 'UseBedrock=true', 'AssignPublicIp=ENABLED', 'SubnetIds=subnet-made-up-1,subnet-made-up-2', 'SecurityGroupId=sg-made-up-1']],
]) {
  test(`deploy fargate over a stack: a typed ${flag} wins and the other four are the stack's`, async () => {
    const r = await overStack([flag, value], { stack: LIVE });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.deepStrictEqual(overridesOf(r.rec), overrides);
    assert.strictEqual(stackLines(r.stdout).filter((l) => l.endsWith('[kept from the stack]')).length, 4);
    assert.deepStrictEqual(ec2Calls(r.rec), []);
  });
}

test('deploy fargate over a stack: --subnets alone keeps the public-address setting and implies nothing', async () => {
  const r = await overStack(['--subnets', 'subnet-made-up-9'], { stack: LIVE });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(deployHasParam(r.rec, 'AssignPublicIp=DISABLED'), 'ENTER: the deploy ran with the stack value');
  assert.ok(r.stdout.includes('stack: AssignPublicIp DISABLED [kept from the stack]'), r.stdout);
  assert.doesNotMatch(r.stdout, /implied/);
});

test('deploy fargate: with all five flags typed the stack is not read before the deploy', async () => {
  const r = await overStack(ALL_FIVE, { stack: LIVE });
  assert.strictEqual(r.code, 0, r.stderr);
  const at = r.rec.calls.findIndex(isDeploy);
  assert.ok(at >= 0, 'ENTER: the deploy ran');
  assert.ok(r.rec.calls.slice(at).some((c) => c.includes('describe-stacks')), 'ENTER: the outputs read is recorded');
  assert.deepStrictEqual(r.rec.calls.slice(0, at).filter((c) => c.includes('describe-stacks')), []);
  assert.deepStrictEqual(stackLines(r.stdout), []);
});

for (const [label, stackFail] of [
  ['AccessDenied', 'An error occurred (AccessDenied) when calling the DescribeStacks operation: not authorized'],
  ['a ValidationError that names no missing stack', 'An error occurred (ValidationError) when calling the DescribeStacks operation: made-up refusal'],
  ['a login failure about a token that does not exist', 'Error loading SSO Token: Token for made-up-profile does not exist'],
  ['a not-found answer about another stack', 'An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id other-made-up does not exist'],
]) {
  test(`deploy fargate: a stack read that fails with ${label} stops the run after that one call`, async () => {
    const r = await overStack([], { stackFail });
    assert.deepStrictEqual(r.rec.calls, [READ]);
    assert.strictEqual(r.stderr, `clodexctl: could not read the stack "s" — nothing was changed: aws cloudformation describe-stacks failed: ${stackFail}\n`);
    assert.strictEqual(r.code, EXIT.SERVER);
  });
}

test('deploy fargate over a stack: values it does not report stop the run and name only their flags', async () => {
  const { SubnetIds, AssignPublicIp, ...stack } = LIVE;
  const r = await overStack([], { stack });
  assert.deepStrictEqual(r.rec.calls, [READ]);
  assert.strictEqual(r.stderr, 'clodexctl: the stack "s" exists but does not report SubnetIds (--subnets), AssignPublicIp (--assign-public-ip) — nothing was changed; pass each flag named here with the value the stack should have\n');
  assert.doesNotMatch(r.stderr, /--cluster|--persistent|--security-group/);
  assert.strictEqual(r.code, EXIT.USAGE);
});

test('deploy fargate over a stack: an empty value and a Persistent that is no boolean count as not reported', async () => {
  const r = await overStack([], { stack: { ...LIVE, ClusterName: '', Persistent: 'maybe' } });
  assert.deepStrictEqual(r.rec.calls, [READ]);
  assert.match(r.stderr, /does not report ClusterName \(--cluster\), Persistent \(--persistent\) — nothing was changed/);
  assert.strictEqual(r.code, EXIT.USAGE);
});

test('deploy fargate: the stack read carries the typed region and profile, and no region when none is typed', async () => {
  const typed = await overStack(['--region', 'region-made-up', '--profile', 'profile-made-up'], { stack: LIVE });
  assert.deepStrictEqual(typed.rec.calls[0], ['aws', '--profile', 'profile-made-up', '--region', 'region-made-up',
    'cloudformation', 'describe-stacks', '--stack-name', 's', '--output', 'json']);
  const bare = await overStack([], { stack: LIVE, configRegion: 'region-made-up' });
  assert.ok(bare.stdout.includes('region: region-made-up [resolved from profile'), 'ENTER: the configured region was resolved');
  assert.deepStrictEqual(bare.rec.calls[0], ['aws', 'cloudformation', 'describe-stacks', '--stack-name', 's', '--output', 'json']);
});

test('deploy fargate --dry-run over a stack: the stack is read, nothing is deployed, and the plan shows the kept values', async () => {
  const text = await overStack(['--dry-run'], { stack: LIVE });
  assert.strictEqual(text.code, 0, text.stderr);
  assert.deepStrictEqual(text.rec.calls[0], READ);
  assert.ok(!text.rec.calls.some(isDeploy));
  assert.deepStrictEqual(stackLines(text.stdout), KEPT_LINES);
  const r = await overStack(['--dry-run', '-o', 'json'], { stack: LIVE });
  assert.deepStrictEqual(r.rec.calls[0], READ);
  assert.ok(!r.rec.calls.some(isDeploy));
  const event = JSON.parse(r.stdout);
  assert.strictEqual(event.type, 'dry-run');
  assert.deepStrictEqual(event.kept, ['ClusterName', 'Persistent', 'SubnetIds', 'SecurityGroupId', 'AssignPublicIp']);
  assert.deepStrictEqual(event.network, {
    vpcId: null, subnets: ['subnet-made-up-1', 'subnet-made-up-2'], securityGroup: 'sg-made-up-1',
    assignPublicIp: 'DISABLED', autoDetected: { subnets: false, securityGroup: false },
  });
});

test('deploy fargate --dry-run with no stack: nothing is kept and the network is detected', async () => {
  const r = await overStack(['--dry-run', '-o', 'json'], {});
  assert.strictEqual(r.code, 0, r.stderr);
  assert.deepStrictEqual(r.rec.calls[0], READ);
  assert.strictEqual(ec2Calls(r.rec).length, 3);
  const event = JSON.parse(r.stdout);
  assert.deepStrictEqual(event.kept, []);
  assert.deepStrictEqual(event.paramOverrides, ['ClusterName=s', 'Persistent=true', 'UseBedrock=true', 'AssignPublicIp=ENABLED',
    'SubnetIds=subnet-a,subnet-b', 'SecurityGroupId=sg-default']);
});

test('deploy fargate: a stack in review with no parameters is no stack, so the defaults and the detection apply', async () => {
  const r = await overStack([], { stack: {}, stackStatus: 'REVIEW_IN_PROGRESS' });
  assert.ok(r.rec.calls.some((c) => c.includes('describe-vpcs')), `ENTER: the network was detected: ${r.stderr}`);
  assert.ok(r.rec.calls.some(isDeploy), 'ENTER: the deploy ran');
  assert.ok(deployHasParam(r.rec, 'ClusterName=s'), 'ENTER: the default cluster');
  assert.ok(deployHasParam(r.rec, 'Persistent=true'), 'ENTER: the default persistence');
  assert.ok(!r.stdout.includes('[kept from the stack]'), r.stdout);
  assert.deepStrictEqual(stackLines(r.stdout).filter((l) => l.startsWith('  note: if this update')), []);
  assert.strictEqual(r.code, 0, r.stderr);
});

test('deploy fargate: a created stack with no parameters stops the run and names the five flags', async () => {
  const r = await overStack([], { stack: {}, stackStatus: 'CREATE_COMPLETE' });
  assert.deepStrictEqual(r.rec.calls, [READ]);
  assert.strictEqual(r.stderr, 'clodexctl: the stack "s" exists but does not report ClusterName (--cluster), Persistent (--persistent), SubnetIds (--subnets), SecurityGroupId (--security-group), AssignPublicIp (--assign-public-ip) — nothing was changed; pass each flag named here with the value the stack should have\n');
  assert.strictEqual(r.code, EXIT.USAGE);
});

test('deploy fargate over a stack: a --param key is left out of the event kept list and its value follows the stack value', async () => {
  const r = await overStack(['--param', 'SubnetIds=subnet-made-up-9', '--dry-run', '-o', 'json'], { stack: LIVE });
  assert.strictEqual(r.code, 0, r.stderr);
  const event = JSON.parse(r.stdout);
  const carried = event.paramOverrides.indexOf('SubnetIds=subnet-made-up-1,subnet-made-up-2');
  const typed = event.paramOverrides.indexOf('SubnetIds=subnet-made-up-9');
  assert.ok(carried >= 0 && typed > carried, `ENTER: both are sent, the typed one later: ${event.paramOverrides}`);
  assert.deepStrictEqual(event.kept, ['ClusterName', 'Persistent', 'SecurityGroupId', 'AssignPublicIp']);
});

test('deploy fargate over a stack: a --param key gets no kept line and the note line stays', async () => {
  const r = await overStack(['--param', 'SubnetIds=subnet-made-up-9', '--dry-run'], { stack: LIVE });
  assert.strictEqual(r.code, 0, r.stderr);
  const lines = stackLines(r.stdout);
  const kept = lines.filter((l) => l.includes('[kept from the stack]'));
  assert.strictEqual(kept.length, 4, r.stdout);
  assert.deepStrictEqual(kept.filter((l) => l.includes('SubnetIds')), []);
  assert.ok(lines.includes(KEPT_LINES[5]), r.stdout);
});

// ── ctx entry completeness: webPort + resolved region (T55) ──────────────────

test('fargateConfigureGetRegionArgs: profile-aware, NEVER carries --region', () => {
  assert.deepStrictEqual(D.fargateConfigureGetRegionArgs({ profile: 'prod' }),
    ['aws', '--profile', 'prod', 'configure', 'get', 'region']);
  assert.deepStrictEqual(D.fargateConfigureGetRegionArgs({}),
    ['aws', 'configure', 'get', 'region']);
});

test('deploy fargate: ctx entry stamps webPort 8080 (the image web GUI port)', async () => {
  const contextsFile = tmpCtxFile();
  const { code } = await cli(['deploy', 'node', 's', '--fargate', '--region', 'us-west-2', '--use-bedrock'], {
    execFn: fakeAws({}), probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.s.webPort, 8080, 'web GUI port pinned so `web` lands on 8080, not wire+1');
});

test('deploy fargate: no --region → resolved from the profile, pinned into ctx + identity line', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws(rec, { configRegion: 'us-west-2' }), probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  // the honest resolved region rides the identity line + a loud resolved-from-profile note.
  assert.match(stdout, /identity: account .* region us-west-2/);
  assert.match(stdout, /region: us-west-2 \[resolved from profile — pin with --region\]/);
  // pinned into the ctx so future connects don't depend on implicit resolution.
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.s.ssm.region, 'us-west-2');
  // the query was profile-unaware here (no --profile) but never carried --region.
  const cfg = rec.calls.find((c) => c.join(' ').includes('configure get region'));
  assert.ok(cfg && !cfg.includes('--region'));
});

// The aws CLI's own precedence is flag > AWS_REGION/AWS_DEFAULT_REGION env >
// profile config. The un-flagged deploy honors the env vars, so recording the
// CONFIG region while env is set would pin a region the stack did NOT land in
// (transport would then open the wrong region) — env must win the record too,
// and the configure-get query must not even run.
test('deploy fargate: no --region, AWS_REGION env set and profile config differs → env wins the record', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws(rec, { configRegion: 'us-east-1' }),   // profile config says east…
    env: { AWS_REGION: 'us-west-2' },                      // …but env steers the deploy west
    probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /identity: account .* region us-west-2/);
  assert.match(stdout, /region: us-west-2 \[resolved from AWS_REGION\/AWS_DEFAULT_REGION env — pin with --region\]/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.s.ssm.region, 'us-west-2', 'the ENV region is pinned, not the config one');
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('configure get region')),
    'env resolved it — the profile-config query never runs');
});

test('deploy fargate: AWS_DEFAULT_REGION honored when AWS_REGION unset (aws CLI precedence)', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws({}, { configRegion: 'us-east-1' }),
    env: { AWS_DEFAULT_REGION: 'eu-central-1' },
    probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /region: eu-central-1 \[resolved from AWS_REGION\/AWS_DEFAULT_REGION env/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.s.ssm.region, 'eu-central-1');
});

test('deploy fargate: no --region and the profile has none → WARNING, region left unpinned', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock'], {
    execFn: fakeAws({}, { configRegion: '' }),   // unset key → aws exits non-zero → runAws throws
    probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);   // observe-and-record: never blocks the deploy
  assert.match(stdout, /WARNING: no region resolved — the stack goes wherever AWS defaults; pass --region/);
  assert.match(stdout, /identity: account .* region \?/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.s.ssm.region, undefined, 'nothing pinned when unresolvable');
});

test('deploy fargate: explicit --region is unchanged — no configure query, pinned as given', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--region', 'eu-west-1', '--use-bedrock'], {
    execFn: fakeAws(rec), probeFargate: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('configure get region')), 'no resolution when the flag is given');
  assert.match(stdout, /identity: account .* region eu-west-1/);
  assert.match(stdout, /region: eu-west-1(?! \[resolved)/);   // plain line, no "resolved from profile"
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.s.ssm.region, 'eu-west-1');
});

test('deploy fargate --dry-run: prints the resolved region line (read-only resolution runs)', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--dry-run'], {
    execFn: fakeAws(rec, { configRegion: 'ap-south-1' }), probeFargate: async () => { throw new Error('no verify'); },
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /region: ap-south-1 \[resolved from profile — pin with --region\]/);
  assert.ok(rec.calls.some((c) => c.join(' ').includes('configure get region')), 'resolution is read-only → runs on dry-run');
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('cloudformation deploy')), 'nothing mutating on dry-run');
});

test('deploy fargate --json --dry-run: the dry-run event carries the resolved region', async () => {
  const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--dry-run', '-o', 'json'], {
    execFn: fakeAws({}, { configRegion: 'us-west-2' }), probeFargate: async () => { throw new Error('no verify'); },
  });
  assert.strictEqual(code, 0);
  const obj = stdout.trim().split('\n').map((l) => JSON.parse(l)).find((o) => o.type === 'dry-run');
  assert.strictEqual(obj.region, 'us-west-2');
  assert.strictEqual(obj.regionResolvedFromProfile, true);
});

// `web` sugar against a fargate-shaped (ssm-ecs) ctx WITH webPort 8080 resolves
// remote 8080 — the miss this task fixes (fell back to wire+1=7901 before).
test('parseForwardSpec: an ssm-ecs ctx with webPort 8080 resolves `web` → 8080', () => {
  const { parseForwardSpec } = require('../src/port-forward');
  const ctx = { ssm: { ecs: 's/s-node', region: 'us-west-2' }, webPort: 8080, token: 'x' };
  assert.strictEqual(parseForwardSpec('9000:web', ctx).remote, 8080);
});

test('deploy fargate: an ec2 describe failure rides the runAws CliError shape', async () => {
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: fakeAws({}, { vpcFail: 'AccessDenied: not authorized to DescribeVpcs' }),
    probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.notStrictEqual(code, 0);
  assert.match(stderr, /aws ec2 describe-vpcs failed/);
  assert.match(stderr, /AccessDenied/);
});

// T53 review nit 1: the SG describe JSON parse is try/catch-guarded (→ []); a
// garbage stdout must fail SAFE (no default SG found → USAGE, deploy blocked)
// rather than throwing an unhandled parse error or silently deploying SG-less.
test('deploy fargate: malformed SG describe output (unparseable JSON) → USAGE, deploy blocked', async () => {
  const rec = {};
  const gibberish = async (cmd, args) => {
    const j = cmd + ' ' + args.join(' ');
    if (j.includes('ec2 describe-security-groups')) return { stdout: 'not-json <<<garbage>>>' };
    return fakeAws(rec)(cmd, args);   // everything else answers normally
  };
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate', '--use-bedrock', '--no-ctx'], {
    execFn: gibberish, probeFargate: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /no default security group/);
  assert.match(stderr, /--subnets and --security-group/);
});

// T53 review nit 2: a MIXED permission entry (self-ref pair the factory allows
// AND a real CIDR) must still warn, and name the CIDR — the self-ref filter
// must not swallow the whole entry.
test('fargateSgInboundWarning: a mixed self-ref + CIDR permission → warns, names the CIDR', () => {
  const w = D.fargateSgInboundWarning('sg-1', [{
    IpProtocol: 'tcp', FromPort: 443, ToPort: 443,
    UserIdGroupPairs: [{ GroupId: 'sg-1' }],        // factory self-ref — benign alone
    IpRanges: [{ CidrIp: '203.0.113.0/24' }],       // but a real CIDR rides the same entry
  }]);
  assert.match(w, /tcp 443 from 203\.0\.113\.0\/24/, 'the CIDR is named despite the benign self-ref pair');
  assert.doesNotMatch(w, /from sg-1/, 'the self-referencing pair is NOT reported as an offender');
});

test('deploy fargate: bad stack name (dots/underscore/leading digit) → USAGE, nothing runs', async () => {
  for (const bad of ['my.stack', 'a_b', '1node']) {
    let ran = false;
    const { code, stderr } = await cli(['deploy', 'node', bad, '--fargate'], {
      execFn: async () => { ran = true; return { stdout: '' }; }, probeFargate: async () => ({}),
    });
    assert.strictEqual(code, EXIT.USAGE, bad);
    assert.match(stderr, /bad stack name/);
    assert.strictEqual(ran, false);
  }
});

test('deploy node --fargate: no stack name → USAGE', async () => {
  const { code, stderr } = await cli(['deploy', 'node', '--fargate'], { execFn: async () => ({ stdout: '' }) });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /deploy node needs a name/);
});

test('deploy fargate: missing aws binary (ENOENT) → CONNECT with the aws hint', async () => {
  const { code, stderr } = await cli(['deploy', 'node', 's', '--fargate'], {
    execFn: async () => { const e = new Error('spawn aws ENOENT'); e.code = 'ENOENT'; throw e; },
    probeFargate: async () => ({}),
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stderr, /aws CLI not found/);
});

// ── dispatch: --fargate routes to the fargate flavor ─────────────────────────

test('deploy node --fargate routes to the fargate flavor', async () => {
  // "My.Stack" passes the generic node-name shape but is an invalid fargate
  // stack name — the "bad stack name" USAGE error proves the fargate validator ran.
  const { code, stderr } = await cli(['deploy', 'node', 'My.Stack', '--fargate'], { execFn: async () => ({ stdout: '' }) });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /bad stack name/);
});

test('a node literally NAMED fargate still routes on the flag, not the name', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { fargate: { ssh: 'user@box' } } }));
  const { code } = await cli(['deploy', 'node', 'fargate', '--ssh', 'user@box'], {
    contextsFile,
    spawnFn: () => { const e = new Error('spawn ssh ENOENT'); e.code = 'ENOENT'; throw e; },
  });
  assert.strictEqual(code, EXIT.CONNECT);   // ssh flavor's "could not start ssh"
});

// helper: did the cloudformation deploy call carry this parameter override?
function deployHasParam(rec, param) {
  const c = rec.calls.find((x) => x.join(' ').includes('cloudformation deploy'));
  return !!c && c.includes(param);
}

// ── fargatePollHello: the retry/deadline loop (T50 followup) ──────────────────
// The flow tests above inject io.probeFargate, so the poll loop itself
// (deploy.js:1667) went uncovered. Exercise it DIRECTLY. openTransport is a hard
// module require (not an injectable seam) and the loop doesn't thread the
// forwarded local port, so the only ctx that can reach a live hello is a `{ url }`
// entry pointed at a REAL throwaway HTTP server — the spawn/ssm paths pick their
// own free port and would time out. The clock is faked (Date only, so the http
// server's real timers still fire) and sleepFn is injected — NO real waiting.
const http = require('node:http');
const { CliError } = require('../src/errors');

// A local server whose /api/peer/hello replies come from a scripted status
// sequence (last entry sticks). Returns { url, hits, close }. hits counts hello
// requests so a test can prove how many retries happened.
async function helloServer(statuses) {
  let i = 0;
  const hits = [];
  const srv = http.createServer((req, res) => {
    hits.push(req.url);
    const status = statuses[Math.min(i, statuses.length - 1)];
    i += 1;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    // 2xx → a hello body; non-2xx → a coded error body (server's honest reason).
    res.end(status >= 200 && status < 300
      ? JSON.stringify({ app: 'clodex', host: 'node', version: '9.9.9', caps: [] })
      : JSON.stringify({ error: `boom ${status}` }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  return { url: `http://127.0.0.1:${port}`, hits, close: () => new Promise((r) => srv.close(r)) };
}

test('fargatePollHello: retries past transient failures and RETURNS the hello (through the finally-close); sleeps are injected, not real', async () => {
  // Two 503s then a 200 — the loop must survive the catch/finally twice and return
  // the success body on the third open. A large timeout keeps the deadline out of
  // play; the injected sleepFn resolves instantly so no wall-clock time passes.
  const srv = await helloServer([503, 503, 200]);
  const slept = [];
  try {
    const hello = await D.fargatePollHello(
      { url: srv.url }, WIRE,
      { timeoutMs: 60_000, pollMs: 250, sleepFn: async (ms) => { slept.push(ms); } },
    );
    assert.deepStrictEqual(hello, { app: 'clodex', host: 'node', version: '9.9.9', caps: [] },
      'the success body is returned even though two prior opens threw (return passes through the finally)');
    assert.strictEqual(srv.hits.length, 3, 'polled three times: two failures + the success');
    assert.deepStrictEqual(slept, [250, 250], 'slept once per failure (injected sleepFn, real pollMs), never before the success');
  } finally {
    await srv.close();
  }
});

test('fargatePollHello: deadline exhaustion throws the HONEST last error (CliError passthrough), driven by the injected clock', async (t) => {
  // A server that never recovers (always 500). The clock is faked and advanced
  // only inside sleepFn, so the deadline is crossed deterministically after a
  // known number of polls — no real time elapses.
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(1_000_000);
  const srv = await helloServer([500]);
  let sleeps = 0;
  try {
    await assert.rejects(
      D.fargatePollHello(
        { url: srv.url }, WIRE,
        { timeoutMs: 100, pollMs: 40, sleepFn: async (ms) => { sleeps += 1; t.mock.timers.tick(ms); } },
      ),
      (e) => {
        // The last WireClient error is a CliError (500 → EXIT.SERVER); the loop
        // rethrows it UNCHANGED (instanceof passthrough), so the operator sees the
        // server's own reason, not a generic "wire did not answer".
        assert.ok(e instanceof CliError, 'throws a coded CliError');
        assert.strictEqual(e.exitCode, EXIT.SERVER, '500 maps to EXIT.SERVER');
        assert.match(e.message, /boom 500/, 'carries the honest last-error detail (passthrough), not a generic message');
        return true;
      },
    );
    // deadline = t0+100, pollMs 40: fail(t0)→tick→fail(40)→tick→fail(80)→tick→
    // fail(120 ≥ 100)→throw. Three sleeps, four polls.
    assert.strictEqual(sleeps, 3, 'slept exactly until the deadline was crossed (injected clock, no real waiting)');
    assert.strictEqual(srv.hits.length, 4, 'polled until the deadline, then gave up');
  } finally {
    await srv.close();
  }
});

// ── runAws default seam ──────────────────────────────────────────────────────
// The live path calls runAws(undefined, …) (io.execFn unset outside tests);
// the default must be a real exec, not a crash. Regression: "execFn is not a
// function" on the first real `deploy fargate` run — every earlier test
// injected execFn, so the default seam was never exercised.
test('runAws with NO execFn injected execs the argv via the real child-process seam', async () => {
  const out = await D.runAws(undefined, ['node', '-e', 'console.log("live-seam-ok")'], 'seam probe');
  assert.strictEqual(out, 'live-seam-ok');
});

test('deploy fargate: the manual oauth hint carries --profile when the deploy used one', async () => {
  for (const outputs of [[], null]) {
    const rec = {};
    const { code, stdout } = await cli(['deploy', 'node', 's', '--fargate', '--no-ctx', '--profile', 'p'], {
      execFn: fakeAws(rec, { outputs }), probeFargate: async () => ({ app: 'clodex' }),
    });
    assert.strictEqual(code, 0);
    assert.match(stdout, /put-secret-value[^\n]*--profile p/);
  }
});

const NO_ENROLL = { CLODEX_DEPLOY_NO_ENROLL: '1' };
const UPGRADE_ARGV = ['deploy', 'node', 's', '--fargate', '--force', '--image', 'ghcr.io/avirtual/clodex:9.9.9', '--cluster', 's', '--persistent', 'true',
  '--subnets', 'subnet-a', '--security-group', 'sg-1', '--region', 'us-east-1', '--ctx', 's', '-o', 'json'];
const STACK_TOKEN = 'tok-made-up-stack';
const TOKENLESS = { ssm: { ecs: 's/s-node', region: 'us-east-1' }, webPort: 8080, deploy: { flavor: 'fargate', stack: 's', region: 'us-east-1' } };
const ENROLLMENT = [{ type: 'enrollment-required', name: 's' }];
const ENROLL_TEXT = 'clodexctl: stack deployed; owner enrollment required: the saved context "s" holds no wire token that the node accepts. The owner runs this from a terminal: clodexctl patch node --read-wire-token -- s\n';
const collected = [];

async function tierRun({ contexts, env = NO_ENROLL, argv = UPGRADE_ARGV, probe }) {
  const rec = {};
  const sent = [];
  const slept = [];
  const contextsFile = tmpCtxFile();
  if (contexts) fs.writeFileSync(contextsFile, JSON.stringify({ current: 's', contexts }));
  const aws = fakeAws(rec, { wire: STACK_TOKEN });
  const r = await cli(argv, {
    env, contextsFile, sleepFn: async (ms) => { slept.push(ms); },
    execFn: async (cmd, args) => {
      if (env.CLODEX_DEPLOY_NO_ENROLL && args.includes('get-secret-value')) { rec.calls.push([cmd, ...args]); throw new Error('this case reads no secret'); }
      return aws(cmd, args);
    },
    probeFargate: async (entry, token, opts) => {
      sent.push(token);
      if (probe) return probe(entry, token, opts);
      if (token === STACK_TOKEN) return { app: 'clodex', host: 'h', version: '9.9.9', caps: [] };
      throw Object.assign(new CliError(EXIT.AUTH, 'deploy fargate (verify) failed: unauthorized'), { status: 401 });
    },
  });
  collected.push(r.stdout, r.stderr);
  const events = argv.includes('json') ? r.stdout.trim().split('\n').map((l) => JSON.parse(l)) : [];
  const saved = fs.existsSync(contextsFile) ? JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.s : undefined;
  const secretReads = rec.calls.filter((c) => c.includes('get-secret-value')).length;
  return { ...r, rec, sent, slept, events, saved, secretReads, enrollment: events.filter((e) => e.type === 'enrollment-required'), failed: events.filter((e) => e.type === 'error') };
}

const FARGATE_ROWS = [
  {
    title: 'a context that holds the working token keeps it and the run ends 0',
    held: { ...TOKENLESS, token: 'tok-made-up-stack' },
    saved: { ...TOKENLESS, token: 'tok-made-up-stack' }, sent: ['tok-made-up-stack'], code: 0, enrollment: [], stderr: '',
  },
  {
    title: 'a context that holds no token gets none',
    held: TOKENLESS,
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: ENROLL_TEXT,
  },
  {
    title: 'a context that holds another value keeps that value',
    held: { ...TOKENLESS, token: 'tok-made-up-held' },
    saved: { ...TOKENLESS, token: 'tok-made-up-held' }, sent: ['tok-made-up-held'], code: 4, enrollment: ENROLLMENT, stderr: ENROLL_TEXT,
  },
  {
    title: 'a context of another stack gets no token',
    held: { ...TOKENLESS, token: 'tok-made-up-stack', deploy: { ...TOKENLESS.deploy, stack: 'other' } },
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: ENROLL_TEXT,
  },
  {
    title: 'a record that names no stack is for the stack of its own name, as upgrade reads it',
    held: { ...TOKENLESS, token: 'tok-made-up-stack', deploy: { flavor: 'fargate', region: 'us-east-1' } },
    saved: { ...TOKENLESS, token: 'tok-made-up-stack' }, sent: ['tok-made-up-stack'], code: 0, enrollment: [], stderr: '',
  },
];
for (const row of FARGATE_ROWS) {
  test(`deploy fargate without enrollment: ${row.title}`, async () => {
    const r = await tierRun({ contexts: { s: row.held } });
    assert.ok(deployHasParam(r.rec, 'ClusterName=s'), 'ENTER: the stack deploy ran');
    assert.strictEqual(r.secretReads, 0);
    assert.strictEqual(r.stderr, row.stderr);
    assert.strictEqual(r.code, row.code);
    assert.deepStrictEqual(r.saved, row.saved);
    assert.deepStrictEqual(r.sent, row.sent);
    assert.deepStrictEqual(r.enrollment, row.enrollment);
    assert.deepStrictEqual(r.failed, []);
  });
}

test('deploy fargate without enrollment: a first deploy saves the context without a token', async () => {
  const r = await tierRun({ contexts: null });
  assert.strictEqual(r.secretReads, 0);
  assert.strictEqual(r.code, 4);
  assert.deepStrictEqual(r.saved, TOKENLESS);
  assert.deepStrictEqual(r.enrollment, ENROLLMENT);
});

const OF_OTHER_STACK = { ...TOKENLESS, token: 'tok-made-up-stack', deploy: { ...TOKENLESS.deploy, stack: 'other' } };
const NOT_FORCED = UPGRADE_ARGV.filter((a) => a !== '--force');
const KEPT_ROWS = [
  {
    title: 'a kept context of another stack is not named in the event', contexts: { s: OF_OTHER_STACK }, argv: NOT_FORCED,
    saved: OF_OTHER_STACK, sent: [null], name: null,
    stderr: 'clodexctl: stack deployed; owner enrollment required: the node refused a call without a wire token, and this run saved no context for it (name "s" exists). Run the deploy again with --force to overwrite that one\n',
  },
  {
    title: 'a run with --no-ctx names no context in the event', contexts: null, argv: [...UPGRADE_ARGV, '--no-ctx'],
    saved: undefined, sent: [null], name: null,
    stderr: 'clodexctl: stack deployed; owner enrollment required: the node refused a call without a wire token, and this run saved no context (--no-ctx). Run the deploy again without --no-ctx\n',
  },
  {
    title: 'a kept context of this stack is named in the event', contexts: { s: { ...TOKENLESS, token: 'tok-made-up-held' } }, argv: NOT_FORCED,
    saved: { ...TOKENLESS, token: 'tok-made-up-held' }, sent: ['tok-made-up-held'], name: 's', stderr: ENROLL_TEXT,
  },
];
for (const row of KEPT_ROWS) {
  test(`deploy fargate without enrollment: ${row.title}`, async () => {
    const r = await tierRun({ contexts: row.contexts, argv: row.argv });
    assert.ok(r.events.some((e) => e.type === 'context' && e.action === 'skipped'), 'ENTER: no context was saved');
    assert.deepStrictEqual(r.enrollment, [{ type: 'enrollment-required', name: row.name }]);
    assert.deepStrictEqual([r.stderr, r.code, r.saved, r.sent], [row.stderr, 4, row.saved, row.sent]);
  });
}

const WAIT_ROWS = [
  { title: 'without enrollment: a 401 ends the wait after one try', env: NO_ENROLL, statuses: [401, 200], hits: 1, slept: [], code: 4, enrollment: ENROLLMENT },
  { title: 'without enrollment: an error that is no 401 is still retried', env: NO_ENROLL, statuses: [503, 503, 200], hits: 3, slept: [5000, 5000], code: 0, enrollment: [] },
  { title: 'without enrollment: a 403 is no 401 and is retried', env: NO_ENROLL, statuses: [403, 200], hits: 2, slept: [5000], code: 0, enrollment: [] },
  { title: 'with the switch unset: a 401 is retried, as before', env: {}, statuses: [401, 200], hits: 2, slept: [5000], code: 0, enrollment: [] },
];
for (const row of WAIT_ROWS) {
  test(`deploy fargate ${row.title}`, async () => {
    const srv = await helloServer(row.statuses);
    try {
      const r = await tierRun({ contexts: { s: TOKENLESS }, env: row.env, probe: (entry, token, opts) => D.fargatePollHello({ url: srv.url }, token, opts) });
      assert.strictEqual(srv.hits.length, row.hits);
      assert.deepStrictEqual(r.slept, row.slept);
      assert.strictEqual(r.code, row.code);
      assert.deepStrictEqual(r.enrollment, row.enrollment);
    } finally {
      await srv.close();
    }
  });
}

test('deploy fargate without enrollment: a failure that is no 401 ends as verify-failed', async () => {
  const r = await tierRun({ contexts: { s: TOKENLESS }, probe: async () => { throw new CliError(EXIT.CONNECT, 'no running task'); } });
  assert.strictEqual(r.code, EXIT.CONNECT);
  assert.deepStrictEqual(r.enrollment, []);
  assert.deepStrictEqual(r.failed, [{ type: 'error', reason: 'verify-failed', message: 'no running task' }]);
});

test('deploy fargate without enrollment: the text output and the dry run claim no token', async () => {
  const text = await tierRun({ contexts: { s: TOKENLESS }, argv: UPGRADE_ARGV.slice(0, -2) });
  assert.ok(text.stdout.split('\n').includes('context "s" updated'), text.stdout);
  assert.doesNotMatch(text.stdout, /wire-token/);
  const dry = await tierRun({ contexts: null, argv: [...UPGRADE_ARGV, '--dry-run'] });
  assert.strictEqual(dry.events[0].type, 'dry-run');
  assert.strictEqual(dry.events[0].getWireTokenArgv, null);
  const dryText = await tierRun({ contexts: null, argv: [...UPGRADE_ARGV.slice(0, -2), '--dry-run'] });
  assert.ok(dryText.stdout.split('\n').includes('  context s (ssm-ecs s/s-node, no wire token is read into it)'), dryText.stdout);
  assert.doesNotMatch(dryText.stdout, /get-secret-value|wire-token/);
});

test('deploy fargate with the switch unset: the token of the stack is saved over another value, as before', async () => {
  const r = await tierRun({ env: {}, contexts: { s: { ...TOKENLESS, token: 'tok-made-up-held' } } });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.secretReads, 1);
  assert.deepStrictEqual(r.saved, { ...TOKENLESS, token: 'tok-made-up-stack' });
  assert.deepStrictEqual(r.sent, ['tok-made-up-stack']);
});

test('deploy fargate without enrollment: no output of the rows above holds a token', () => {
  const all = collected.join('');
  assert.ok(all.includes('"enrollment-required"') && all.includes('owner enrollment required'), 'ENTER: the rows ran');
  for (const token of ['tok-made-up-stack', 'tok-made-up-held']) assert.ok(!all.includes(token));
});
