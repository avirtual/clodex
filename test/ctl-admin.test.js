'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const cp = require('node:child_process');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const A = require('../scripts/clodex-ctl-admin.js');
const { scratchNodeEnv } = require('./lib/node-env');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'clodex-ctl-admin.js');
const HEX48 = 'ab12'.repeat(12);
const SSH_REC = { ssh: 'u@h' };
const SSM_REFUSED = 'refused: context "ios" is ssm: deploy/upgrade makes or replaces its wire token, so not here; owner runs it in a terminal; restart runs here';

const refusalOf = (fn) => {
  try { fn(); } catch (e) {
    assert.ok(e instanceof A.Refusal, `expected a Refusal, got ${e && e.stack}`);
    return e.message;
  }
  return null;
};
const build = (verb, args, rec = SSH_REC, ctx = 'ios') => A.buildArgv(verb, ctx, rec, A.tokenize(args));
const refusalFor = (verb, args, rec = SSH_REC, ctx = 'ios') => refusalOf(() => build(verb, args, rec, ctx));

test('A1: every record flag is refused by name on deploy, in both groups and both spellings', () => {
  const L = (f) => `refused: --${f} comes from the context record and cannot be set here`;
  const C = (f) => `refused: --${f} is operator-only on this tier (a credential, a local path, or a replication source)`;
  const rows = [
    ['--ssh x', L('ssh')], ['--ssm x', L('ssm')], ['--host x', L('host')], ['--url x', L('url')],
    ['--ctx x', L('ctx')], ['--remote-port x', L('remote-port')], ['--remotePort x', L('remotePort')],
    ['--tunnel x', L('tunnel')], ['--region x', L('region')], ['--profile x', L('profile')], ['--target x', L('target')],
    ['--token x', C('token')], ['--src x', C('src')], ['--repo x', C('repo')],
    ['--claude-token-file x', C('claude-token-file')], ['--env-file x', C('env-file')], ['--ssh-opt x', C('ssh-opt')],
    ['--import x', C('import')], ['--token-file x', C('token-file')],
    ['--ssh=x', L('ssh')], ['--token=x', C('token')], ['--remote-port=x', L('remote-port')],
  ];
  assert.strictEqual(rows.length, 22);
  for (const [args, want] of rows) {
    assert.strictEqual(refusalFor('deploy', args), want, args);
    assert.ok(want.length <= 200, args);
  }
  assert.strictEqual(refusalFor('upgrade', '--url x'), L('url'));
});

test('A2: the per-verb allowlist builds the exact argv and refuses the rest', () => {
  const rec = { ssh: 'u@h', remotePort: 7901 };
  const accepted = [
    ['--set resources.limits.cpu=2 --dry-run', ['deploy', 'node', 'ios', '--ssh', 'u@h', '--port', '7901', '--set', 'resources.limits.cpu=2', '--dry-run', '--force', '-o', 'json']],
    ['--set resources.limits.cpu=1 --set resources.limits.memory=2Gi', ['deploy', 'node', 'ios', '--ssh', 'u@h', '--port', '7901', '--set', 'resources.limits.cpu=1', '--set', 'resources.limits.memory=2Gi', '--force', '-o', 'json']],
  ];
  for (const [args, want] of accepted) assert.deepStrictEqual(build('deploy', args, rec), want, args);
  const DEPLOY_LIST = 'set force-conflicts dry-run';
  const refused = [
    ['--volume x', `refused: --volume is not accepted by deploy here (allowed: ${DEPLOY_LIST})`],
    ['--port 1', `refused: --port is not accepted by deploy here (allowed: ${DEPLOY_LIST})`],
    ['--help', `refused: --help is not accepted by deploy here (allowed: ${DEPLOY_LIST})`],
    ['--docker', `refused: --docker is not accepted by deploy here (allowed: ${DEPLOY_LIST})`],
    ['-o json', 'refused: "-o" — short flags and bare -- are not accepted; spell the long form'],
    ['--', 'refused: "--" — short flags and bare -- are not accepted; spell the long form'],
    ['--set', 'refused: --set needs a value, got ""'],
    ['--set --ssh', 'refused: --set needs a value, got "--ssh"'],
    ['--dry-run=1', 'refused: --dry-run takes no value'],
    ['--force-conflicts --force-conflicts', 'refused: --force-conflicts given twice'],
    ['node ios', 'refused: deploy takes flags only — the node name and its locator come from the context record "ios"'],
    ['--set "resources', 'refused: args: unbalanced double quote'],
  ];
  for (const [args, want] of refused) assert.strictEqual(refusalOf(() => build('deploy', args, rec)), want, args);
  assert.deepStrictEqual(build('upgrade', '--dry-run --force'), ['upgrade', 'node', 'ios', '--dry-run', '--force', '-o', 'json']);
  assert.strictEqual(refusalFor('deploy', '--param Cpu=2048'),
    'refused: --param is not accepted by deploy here (allowed: set force-conflicts dry-run)');
  assert.deepStrictEqual(build('upgrade', '--cut-jobs'), ['upgrade', 'node', 'ios', '--cut-jobs', '-o', 'json']);
});

test('A2: deploy takes no --wire-gate here, and an ordinary deploy line holds none', () => {
  const want = 'refused: --wire-gate is not accepted by deploy here (allowed: set force-conflicts dry-run)';
  for (const args of ['--wire-gate enroll', '--wire-gate=open']) assert.strictEqual(refusalFor('deploy', args), want, args);
  assert.deepStrictEqual(build('deploy', '--dry-run'), ['deploy', 'node', 'ios', '--ssh', 'u@h', '--dry-run', '--force', '-o', 'json']);
});

const SIZING_LINE = ['deploy', 'node', 'ios', '--ssh', 'u@h'];
const DEPLOY_ALLOWED = 'allowed: set force-conflicts dry-run';
const UPGRADE_ALLOWED = 'allowed: set param force dry-run force-conflicts cut-jobs';
const SET_KEYS = 'resources.requests.cpu, resources.requests.memory, resources.limits.cpu, resources.limits.memory';
const PARAM_TEXT = 'sizing values only here: Cpu, Memory (3 to 6 digits; one pair per --param)';

const refusesRow = (verb, args, want) => {
  let argv = null;
  const text = refusalOf(() => { argv = build(verb, args); });
  assert.deepStrictEqual([text, argv], [want, null], `${verb} ${args}`);
  assert.ok(want.length <= 200, `${verb} ${args}: ${want.length}`);
};

test('A2: a flag for the image, the branch, the tag, the network or the environment is refused by name on both verbs', () => {
  const rows = [
    ['--image "img:with space"', 'image'], ['--branch x', 'branch'], ['--tag v1', 'tag'], ['--tag=v1', 'tag'],
    ['--tag v1,image.repository=x/y', 'tag'], ['--branch refs/pull/1/head:refs/remotes/origin/v1', 'branch'],
    ['--image x/y:1', 'image'], ['--subnets a', 'subnets'], ['--security-group sg-1', 'security-group'],
    ['--assign-public-ip ENABLED', 'assign-public-ip'], ['--persistent false', 'persistent'],
    ['--use-bedrock', 'use-bedrock'], ['--no-wirescope', 'no-wirescope'], ['--wirescope', 'wirescope'],
  ];
  for (const [args, name] of rows) {
    refusesRow('deploy', args, `refused: --${name} is not accepted by deploy here (${DEPLOY_ALLOWED})`);
    refusesRow('upgrade', args, `refused: --${name} is not accepted by upgrade here (${UPGRADE_ALLOWED})`);
  }
});

test('A2: --set takes the four resource keys with a plain quantity', () => {
  const rows = [
    ['--set resources.limits.memory=8Gi', ['--set', 'resources.limits.memory=8Gi']],
    ['--set resources.requests.cpu=500m', ['--set', 'resources.requests.cpu=500m']],
    ['--set resources.limits.cpu=1.5', ['--set', 'resources.limits.cpu=1.5']],
    ['--set=resources.requests.memory=512Mi', ['--set', 'resources.requests.memory=512Mi']],
    ['--set resources.limits.cpu=2 --set resources.limits.memory=8Gi', ['--set', 'resources.limits.cpu=2', '--set', 'resources.limits.memory=8Gi']],
  ];
  for (const [args, want] of rows) {
    assert.deepStrictEqual(build('deploy', args), [...SIZING_LINE, ...want, '--force', '-o', 'json'], args);
    assert.deepStrictEqual(build('upgrade', args), ['upgrade', 'node', 'ios', ...want, '-o', 'json'], args);
  }
});

test('A2: --param takes Cpu and Memory with digits', () => {
  const rows = [
    ['--param Cpu=2048', ['--param', 'Cpu=2048']],
    ['--param Memory=8192', ['--param', 'Memory=8192']],
    ['--param Cpu=2048 --param Memory=8192', ['--param', 'Cpu=2048', '--param', 'Memory=8192']],
  ];
  for (const [args, want] of rows) assert.deepStrictEqual(build('upgrade', args), ['upgrade', 'node', 'ios', ...want, '-o', 'json'], args);
});

test('A2: any other --set value is refused on both verbs', () => {
  const rows = [
    ['image.repository=x/y', 'image.repository=x/y'],
    ['image.tag=v1', 'image.tag=v1'],
    ['extraEnv[0].name=A', 'extraEnv[0].name=A'],
    ['secrets.wireToken=x', 'secrets.wireToken=x'],
    ['serviceAccount.create=true', 'serviceAccount.create=true'],
    ['networkPolicy.enabled=false', 'networkPolicy.enabled=false'],
    ['web.enabled=true', 'web.enabled=true'],
    ['persistence.size=100Gi', 'persistence.size=100Gi'],
    ['wirescope.enabled=false', 'wirescope.enabled=false'],
    ['resources.limits.memory=8Gi,extraEnv[0].name=A', 'resources.limits.memory=8Gi,extraEnv[0]…'],
    ['resources.limits.memory=8Gi\\,x', 'resources.limits.memory=8Gi\\,x'],
    ['resources.limits={memory: 1Gi}', 'resources.limits={memory: 1Gi}'],
    ['resources.limits.memory=null', 'resources.limits.memory=null'],
    ['resources.limits.memory=', 'resources.limits.memory='],
    ['resources.limits.memory=8Gi ', 'resources.limits.memory=8Gi '],
    ['resources.limits.memory="8Gi"', 'resources.limits.memory="8Gi"'],
    ['resources.limits.memory=8Gi=1', 'resources.limits.memory=8Gi=1'],
    ['RESOURCES.limits.memory=8Gi', 'RESOURCES.limits.memory=8Gi'],
    ['xresources.limits.memory=8Gi', 'xresources.limits.memory=8Gi'],
    ['resourcesXlimits.memory=8Gi', 'resourcesXlimits.memory=8Gi'],
    ['resources.limits.memory=8', 'resources.limits.memory=8'],
    ['resources.requests.cpu=8Gi', 'resources.requests.cpu=8Gi'],
  ];
  for (const [token, shown] of rows) {
    const want = `refused: --set "${shown}" — sizing values only here: ${SET_KEYS} (500m, 1.5; 8Gi)`;
    for (const verb of ['deploy', 'upgrade']) refusesRow(verb, `--set '${token}'`, want);
  }
});

test('A2: any other --param value is refused', () => {
  const rows = [
    'ImageUri=x/y:1', 'ClusterName=other', 'SubnetIds=a', 'SecurityGroupId=sg-1', 'AssignPublicIp=ENABLED', 'UseBedrock=true',
    'DisableWirescope=true', 'Persistent=false', 'cpu=2048', 'Cpu=2048,Memory=8192', 'Cpu=', 'Cpu=20', 'Cpu=2048000', 'xCpu=2048',
  ];
  for (const token of rows) refusesRow('upgrade', `--param ${token}`, `refused: --param "${token}" — ${PARAM_TEXT}`);
});

test('A2: a sizing key given twice is refused', () => {
  for (const verb of ['deploy', 'upgrade']) {
    refusesRow(verb, '--set resources.limits.memory=8Gi --set resources.limits.memory=4Gi',
      `refused: --set "resources.limits.memory=4Gi" repeats its key — sizing values only here: ${SET_KEYS}`);
  }
  refusesRow('upgrade', '--param Cpu=2048 --param Cpu=2048', 'refused: --param "Cpu=2048" repeats its key — sizing values only here: Cpu, Memory');
});

test('A2: the longest sizing refusal reaches the seat whole and starts nothing', async () => {
  const token = 'x'.repeat(60);
  const rows = [
    ['set', `refused: --set "${'x'.repeat(39)}…" — sizing values only here: ${SET_KEYS} (500m, 1.5; 8Gi)`, 198],
    ['param', `refused: --param "${'x'.repeat(39)}…" — ${PARAM_TEXT}`, 136],
  ];
  const f = fixture({ ios: SSH_REC });
  for (const [flag, want, length] of rows) {
    assert.strictEqual(want.length, length, flag);
    const verb = flag === 'param' ? 'upgrade' : 'deploy';
    assert.deepStrictEqual(await launch(f.env, { ctx: 'ios', verb, args: `--${flag} ${token}` }), { code: 1, err: want }, flag);
  }
  const digits = '1'.repeat(40);
  refusesRow('deploy', `--set resources.requests.memory=${digits}Gi --set resources.requests.memory=${digits}Gi`,
    `refused: --set "resources.requests.memory=1111111111111…" repeats its key — sizing values only here: ${SET_KEYS}`);
  assert.ok(!fs.existsSync(path.join(f.runs, '1.json')));
});

test('childEnv: the child may not enroll, runs as node and carries none of the wire names', () => {
  const base = { HOME: '/made-up', CLODEX_URL: 'http://box:1', CLODEX_TOKEN: 'tok-made-up-1', CLODEX_AGENT_CRED: 'tok-made-up-2', CLODEX_DEPLOY_NO_ENROLL: '', CLODEX_CTL_RUN_ID: '0f6c2a9e-3b1d-4c7a-9f20-5d8e1a2b3c4d' };
  assert.deepStrictEqual(A.childEnv(base), { HOME: '/made-up', ELECTRON_RUN_AS_NODE: '1', CLODEX_DEPLOY_NO_ENROLL: '1' });
});

const none = async () => { throw new Error('a dry run makes no call'); };
const dryRun = async (argv, contexts, env = {}) => {
  const { run } = require('../cli/src/main');
  const contextsFile = path.join(mkTmpRoot('ctl-admin-deploy-'), 'contexts.json');
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts }));
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s), env, contextsFile,
    spawnFn: none, sshRunFn: none, sshReadFile: none, sshBytesFn: none, probeHello: none, execFn: none,
  });
  assert.deepStrictEqual([code, stderr], [0, '']);
  return JSON.parse(stdout);
};

test('A3: the deploy locator comes from the record, one row per shape', () => {
  const rows = [
    [{ ssh: 'u@h' }, ['deploy', 'node', 'ios', '--ssh', 'u@h', '--force', '-o', 'json']],
    [{ ssh: 'u@h', remotePort: '7902' }, ['deploy', 'node', 'ios', '--ssh', 'u@h', '--port', '7902', '--force', '-o', 'json']],
    [{ ssh: 'd@h', deploy: { flavor: 'ssh', host: 'd@h' } }, ['deploy', 'node', 'ios', '--ssh', 'd@h', '--force', '-o', 'json']],
    [{ ssh: 'u@h', deploy: { flavor: 'ssh' } }, ['deploy', 'node', 'ios', '--ssh', 'u@h', '--force', '-o', 'json']],
    [{ ssh: 'u@h', remotePort: 7902 }, ['deploy', 'node', 'ios', '--ssh', 'u@h', '--port', '7902', '--force', '-o', 'json']],
    [{ ssh: 'u@h', remotePort: '07902' }, ['deploy', 'node', 'ios', '--ssh', 'u@h', '--port', '07902', '--force', '-o', 'json']],
    [{ ssh: 'u@h', remotePort: '' }, ['deploy', 'node', 'ios', '--ssh', 'u@h', '--force', '-o', 'json']],
    [{ ssh: 'u@h', deploy: { flavor: 'docker' } }, ['deploy', 'node', 'ios', '--docker', '--force', '-o', 'json']],
    [{ ssh: 'u@h', remotePort: 7903, deploy: { flavor: 'docker', dockerHost: 'ssh://u@h' } },
      ['deploy', 'node', 'ios', '--docker', '--host', 'ssh://u@h', '--port', '7903', '--force', '-o', 'json']],
    [{ kubectl: { target: 'svc/ios', namespace: 'ns1', context: 'kc1' }, remotePort: 7901 },
      ['deploy', 'node', 'ios', '--helm', '--namespace', 'ns1', '--kube-context', 'kc1', '--force', '-o', 'json']],
    [{ kubectl: { target: 'svc/ios' } }, ['deploy', 'node', 'ios', '--helm', '--namespace', 'clodex', '--force', '-o', 'json']],
  ];
  for (const [rec, want] of rows) assert.deepStrictEqual(build('deploy', '', rec), want, JSON.stringify(rec));
  const refusals = [
    [{ url: 'https://x' }, 'refused: context "ios" records no deploy flavor and its url transport names no installer — the operator runs the first deploy'],
    [{ tunnel: ['a'] }, 'refused: context "ios" records no deploy flavor and its tunnel transport names no installer — the operator runs the first deploy'],
    [{ ssm: { ecs: 'c/f' } }, 'refused: context "ios" records no deploy flavor and its ssm-ecs transport names no installer — the operator runs the first deploy'],
    [{ deploy: { flavor: 'ssh' } }, 'refused: context "ios" records deploy flavor ssh but no host — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 'user@box', deploy: { flavor: 'ssh', host: 'user@other.example' } }, 'refused: context "ios" records deploy host and ssh destination that differ — the operator re-stamps it with a deploy from a terminal'],
    [{ deploy: { flavor: 'ssh', host: 'user@box' } }, 'refused: context "ios" records a deploy host but no ssh destination beside it — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: '', deploy: { flavor: 'ssh', host: 'user@box' } }, 'refused: context "ios" records a deploy host but no ssh destination beside it — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 5, deploy: { flavor: 'ssh', host: 'user@box' } }, 'refused: context "ios" records a deploy host but no ssh destination beside it — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 'user@box', remotePort: '79x' }, 'refused: context "ios" records a node port that is not written as digits only — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 'user@box', remotePort: true }, 'refused: context "ios" records a node port that is not written as digits only — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 'user@box', remotePort: ' 7902' }, 'refused: context "ios" records a node port that is not written as digits only — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 'user@box', remotePort: 7900.5 }, 'refused: context "ios" records a node port that is not written as digits only — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 'user@box', remotePort: -1 }, 'refused: context "ios" records a node port that is not written as digits only — the operator re-stamps it with a deploy from a terminal'],
    [{ ssh: 'user@box', remotePort: '7900.0' }, 'refused: context "ios" records a node port that is not written as digits only — the operator re-stamps it with a deploy from a terminal'],
    [{ ssm: { target: 'i-made-up-1', region: 'eu-west-1', profile: 'p' } }, SSM_REFUSED],
    [{ ssm: { target: 'i-made-up-2' } }, SSM_REFUSED],
    [{ deploy: { flavor: 'ssm' } }, SSM_REFUSED],
    [{ ssh: 'u@h', deploy: { flavor: 'gcloud' } }, 'refused: context "ios" records deploy flavor "gcloud", which this tier does not deploy — the operator runs it from a terminal'],
    [{ kubectl: { target: 'svc/other' } }, 'refused: helm context "ios" records release "other" — deploy would save a context under the release name; use upgrade'],
  ];
  for (const [rec, want] of refusals) assert.strictEqual(refusalFor('deploy', '', rec), want, JSON.stringify(rec));
});

test('A3: deploy and upgrade of an ssm record are refused before anything is built', () => {
  const records = [
    { deploy: { flavor: 'ssm', target: 'i-made-up-1' } },
    { ssm: { target: 'i-made-up-1' } },
    { ssm: { target: 'i-made-up-1' }, kubectl: { target: 'svc/ios' } },
    { ssh: 'user@box', deploy: { flavor: ['ssm'], target: 'i-made-up-1' } },
    { deploy: { flavor: ['ssm'] } },
  ];
  for (const rec of records) {
    for (const verb of ['deploy', 'upgrade']) {
      assert.strictEqual(refusalFor(verb, '', rec), SSM_REFUSED, `${verb} ${JSON.stringify(rec)}`);
    }
  }
});

test('A3: the ssm refusal reaches the seat whole and starts nothing', async () => {
  const name = 'x'.repeat(64);
  assert.ok(SSM_REFUSED.length <= 200);
  const f = fixture({ ios: { ssm: { target: 'i-made-up-1' } }, [name]: { ssm: { target: 'i-made-up-1' } } });
  for (const verb of ['deploy', 'upgrade']) {
    for (const ctx of ['ios', name]) {
      const r = await launch(f.env, { ctx, verb });
      assert.deepStrictEqual([r.code, r.err.trim()], [1, SSM_REFUSED.replace('"ios"', `"${ctx}"`)], `${verb} ${ctx}`);
      for (const left of ['1.json', `${ctx}.lock`]) assert.strictEqual(fs.existsSync(path.join(f.runs, left)), false, left);
    }
  }
});

const FARGATE_RECS = [
  { ssm: { ecs: 'clu/fam', region: 'us-east-1' }, deploy: { flavor: 'fargate', stack: 'stk' } },
  { ssm: { ecs: 'clu/fam' }, deploy: { flavor: 'fargate' } },
];
const fargateRefused = (ctx) => `refused: context "${ctx}" is fargate: a deploy here would set its network again from the default VPC; use upgrade, which runs here`;

test('A3: deploy of a fargate record is refused before anything is built, and upgrade still builds its line', () => {
  for (const rec of FARGATE_RECS) {
    let argv = null;
    assert.strictEqual(refusalOf(() => { argv = build('deploy', '', rec); }), fargateRefused('ios'), JSON.stringify(rec));
    assert.strictEqual(argv, null);
    assert.deepStrictEqual(build('upgrade', '--param Cpu=2048', rec), ['upgrade', 'node', 'ios', '--param', 'Cpu=2048', '-o', 'json'], JSON.stringify(rec));
  }
});

test('A3: the fargate refusal reaches the seat whole at a 64-character name and starts nothing', async () => {
  const name = 'x'.repeat(64);
  assert.strictEqual(fargateRefused(name).length, 188);
  const f = fixture({ [name]: FARGATE_RECS[0] });
  assert.deepStrictEqual(await launch(f.env, { ctx: name, verb: 'deploy' }), { code: 1, err: fargateRefused(name) });
  for (const left of ['1.json', `${name}.lock`]) assert.strictEqual(fs.existsSync(path.join(f.runs, left)), false, left);
});

test('A2: a value flag with no sizing rule is refused, never passed through', (t) => {
  A.VERB_TABLE.restart.flags['made-up'] = 'multi';
  t.after(() => { delete A.VERB_TABLE.restart.flags['made-up']; });
  assert.strictEqual(refusalFor('restart', '--made-up x'), 'refused: --made-up has no sizing rule on this tier, so it takes no value here');
});

test('A3: upgrade still builds its line for ssh, helm and fargate records, and restart for an ssm record', () => {
  const upgradable = [
    { ssh: 'user@box', deploy: { flavor: 'ssh', host: 'user@box' } },
    { kubectl: { target: 'svc/ios' }, deploy: { flavor: 'helm' } },
    { ssm: { ecs: 'clu/fam' }, deploy: { flavor: 'fargate' } },
    { ssm: { ecs: 'clu/fam' } },
  ];
  for (const rec of upgradable) {
    assert.deepStrictEqual(build('upgrade', '', rec), ['upgrade', 'node', 'ios', '-o', 'json'], JSON.stringify(rec));
  }
  assert.deepStrictEqual(build('restart', '', { ssm: { target: 'i-made-up-1' }, deploy: { flavor: 'ssm' } }),
    ['--ctx', 'ios', 'restart', 'node', '--force', '-o', 'json']);
});

test('A3: a deploy line for an ssh record is never a first deploy, so it captures no host key', async () => {
  const records = [
    { ssh: 'u@h' },
    { ssh: 'u@h', remotePort: '7902' },
    { ssh: 'd@h', deploy: { flavor: 'ssh', host: 'd@h' } },
    { ssh: 'u@h', deploy: { flavor: 'ssh' } },
    { ssh: 'u@h', remotePort: 7902 },
    { ssh: 'u@h', remotePort: '07902' },
    { ssh: 'u@h', remotePort: '' },
  ];
  for (const rec of records) {
    const argv = build('deploy', '--dry-run', rec);
    assert.deepStrictEqual(argv.slice(0, 4), ['deploy', 'node', 'ios', '--ssh']);
    const { type, wireGate } = await dryRun(argv, { ios: rec });
    assert.deepStrictEqual([type, wireGate], ['dry-run', null], JSON.stringify(rec));
  }
  assert.strictEqual((await dryRun(build('deploy', '--dry-run'), {})).wireGate, 'enroll', 'the record is what makes it no first deploy');
  assert.strictEqual((await dryRun(build('deploy', '--dry-run'), {}, A.childEnv({}))).wireGate, null, 'the admin child does not enroll without the record either');
});

const neverFirst = async (rec) => {
  let argv;
  if (refusalOf(() => { argv = build('deploy', '--dry-run', rec); }) !== null) return;
  assert.strictEqual((await dryRun(argv, { ios: rec })).wireGate, null);
};

test('A3: an agent deploy of a record with a deploy host with no ssh destination is never a first deploy', () => neverFirst({ deploy: { flavor: 'ssh', host: 'user@box' } }));

test('A3: an agent deploy of a record with a deploy host beside an empty ssh destination is never a first deploy', () => neverFirst({ ssh: '', deploy: { flavor: 'ssh', host: 'user@box' } }));

test('A3: an agent deploy of a record with a deploy host beside an ssh destination that is no string is never a first deploy', () => neverFirst({ ssh: 5, deploy: { flavor: 'ssh', host: 'user@box' } }));

test('A3: an agent deploy of a record with a port with a letter in it is never a first deploy', () => neverFirst({ ssh: 'user@box', remotePort: '79x' }));

test('A3: an agent deploy of a record with a port that is a boolean is never a first deploy', () => neverFirst({ ssh: 'user@box', remotePort: true }));

test('A3: an agent deploy of a record with a port with a leading space is never a first deploy', () => neverFirst({ ssh: 'user@box', remotePort: ' 7902' }));

test('A3: an agent deploy of a record with a port with a fraction is never a first deploy', () => neverFirst({ ssh: 'user@box', remotePort: 7900.5 }));

test('A3: an agent deploy of a record with a negative port is never a first deploy', () => neverFirst({ ssh: 'user@box', remotePort: -1 }));

test('A4: restart is restart node, forced', () => {
  assert.deepStrictEqual(build('restart', ''), ['--ctx', 'ios', 'restart', 'node', '--force', '-o', 'json']);
  assert.deepStrictEqual(build('restart', 'node'), ['--ctx', 'ios', 'restart', 'node', '--force', '-o', 'json']);
  assert.strictEqual(refusalFor('restart', 'session x'),
    'refused: restart here is `restart node` (args empty or "node"); restart session is in clodex-ctl-seats');
  assert.strictEqual(refusalFor('restart', '--fresh'), 'refused: --fresh is not accepted by restart here (allowed: wait cut-jobs)');
  assert.deepStrictEqual(build('restart', '--wait'), ['--ctx', 'ios', 'restart', 'node', '--wait', '--force', '-o', 'json']);
  assert.deepStrictEqual(build('restart', 'node --cut-jobs'), ['--ctx', 'ios', 'restart', 'node', '--cut-jobs', '--force', '-o', 'json']);
});

test('A5: delete is delete session <name>, forced', () => {
  assert.deepStrictEqual(build('delete', 'session w'), ['--ctx', 'ios', 'delete', 'session', 'w', '--force', '-o', 'json']);
  assert.deepStrictEqual(build('delete', 'session/w'), ['--ctx', 'ios', 'delete', 'session', 'w', '--force', '-o', 'json']);
  assert.strictEqual(refusalFor('delete', 'node ios'), 'refused: delete here is `delete session <name>`; delete node is operator-only');
  const R17 = 'refused: delete session needs a plain session name ([A-Za-z0-9._-]{1,64})';
  assert.strictEqual(refusalFor('delete', 'session'), R17);
  assert.strictEqual(refusalFor('delete', 'session ../x'), R17);
  assert.strictEqual(refusalFor('delete', 'session ..'), R17);
});

test('A6: undeploy keeps the context and refuses flavor and record overrides', () => {
  assert.deepStrictEqual(build('undeploy', ''), ['undeploy', 'node', 'ios', '--force', '--keep-ctx', '-o', 'json']);
  assert.deepStrictEqual(build('undeploy', '--keep-data --wait'), ['undeploy', 'node', 'ios', '--keep-data', '--wait', '--force', '--keep-ctx', '-o', 'json']);
  assert.strictEqual(refusalFor('undeploy', '--keep-ctx'), 'refused: --keep-ctx is not accepted by undeploy here (allowed: keep-data dry-run wait)');
  assert.strictEqual(refusalFor('undeploy', '--helm'), 'refused: --helm is not accepted by undeploy here (allowed: keep-data dry-run wait)');
  assert.strictEqual(refusalFor('undeploy', '--host x'), 'refused: --host comes from the context record and cannot be set here');
});

test('A7: verbs outside the table are refused as interactive', () => {
  for (const verb of ['attach', 'logs', 'exec', 'input', 'create', 'patch', 'use', 'port-forward', 'web', 'get']) {
    assert.strictEqual(refusalOf(() => A.buildArgv(verb, 'ios', SSH_REC, [])),
      `refused: ${verb} has no non-interactive spelling on this tier (verbs: help deploy upgrade restart; undeploy, delete by operator enum edit)`, verb);
  }
});

test('A9: redact hides tokens and token-shaped values, leaves short tokens alone', () => {
  const rows = [
    ['pre secrettoken123 post', ['secrettoken123'], 'pre *** post'],
    [`minted ${HEX48} now`, [], 'minted *** now'],
    ['{"token":"abcdefgh12345678"}', [], '{"token":"***"}'],
    ['Environment=CLODEX_REMOTE_TOKEN=zzzzzzzzzzzz', [], 'Environment=CLODEX_REMOTE_TOKEN=***'],
    ['Authorization: Bearer qwertyuiop', [], 'Authorization: Bearer ***'],
    ['short abcdefg kept', ['abcdefg'], 'short abcdefg kept'],
    ['xx secrettoken123secrettoken123 yy', ['secrettoken123secrettoken123', 'secrettoken123'], 'xx *** yy'],
  ];
  for (const [input, tokens, want] of rows) assert.strictEqual(A.redact(input, tokens), want, input);
  assert.ok(rows[5][0].includes('abcdefg'), 'ENTER: the 7-char token is still in the input');
});

test('resultBody: a failed run with a reason carries it in the head', () => {
  const rec = { seq: 9, verb: 'deploy', ctx: 'ios', outcome: 'failed', exitCode: null, signal: null,
    reason: 'clodexctl spawn failed: x', startedAt: '2026-01-02T03:04:05.000Z', endedAt: '2026-01-02T03:04:07.000Z' };
  assert.strictEqual(A.resultBody(rec, '/r', ['tail one']),
    '[run 9 deploy ios] exit null (failed: clodexctl spawn failed: x) after 2s — log /r/9.log\ntail one');
});

test('A14: every prompt site in the CLI throws EXIT.USAGE under -o json before it prompts', () => {
  let sites = 0;
  for (const rel of ['cli/src/verbs.js', 'cli/src/undeploy.js']) {
    const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/\bprompt\(/.test(line) || /function defaultPrompt/.test(line)) return;
      const before = lines.slice(Math.max(0, i - 8), i).join('\n');
      assert.match(before, /flags\.json/, `${rel}:${i + 1}`);
      assert.match(before, /EXIT\.USAGE/, `${rel}:${i + 1}`);
      sites++;
    });
  }
  assert.ok(sites >= 3, `ENTER: at least three prompt sites (got ${sites})`);
});

function fixture(contexts = { ios: { ssh: 'u@h', token: 'tok-ios-0123456789' } }) {
  const tmp = mkTmpRoot('clodex-mon-');
  const home = path.join(tmp, '.clodex');
  fs.mkdirSync(path.join(home, 'cli'), { recursive: true });
  fs.mkdirSync(path.join(home, 'run', 'a'), { recursive: true });
  fs.writeFileSync(path.join(home, 'cli', 'contexts.json'), JSON.stringify({ current: null, contexts }));
  const sock = path.join(mkTmpRoot('clodex-mon-'), 's.sock');
  fs.writeFileSync(path.join(home, 'run', 'a', 'agent.json'), JSON.stringify({ socket: sock }));
  const fake = path.join(tmp, 'fake-clodexctl.js');
  fs.writeFileSync(fake, [
    "'use strict';",
    'const a = process.argv.slice(2);',
    "if (a[0] === 'help') { process.stdout.write('HELP ' + JSON.stringify(a) + '\\n'); process.exit(0); }",
    'const go = () => {',
    "const out = [JSON.stringify(a), JSON.stringify({ erun: process.env.ELECTRON_RUN_AS_NODE, hasUrl: 'CLODEX_URL' in process.env })];",
    "for (const l of JSON.parse(process.env.FAKE_LINES || '[]')) out.push(l);",
    "process.stdout.write(out.join('\\n') + '\\n');",
    "for (const l of JSON.parse(process.env.FAKE_ERR || '[]')) process.stderr.write(l + '\\n');",
    "const hold = process.env.FAKE_HOLD;",
    "if (hold) { const t = setInterval(() => { if (require('fs').existsSync(hold)) clearInterval(t); }, 20); }",
    "process.exitCode = Number(process.env.FAKE_EXIT || 0);",
    '};',
    "const rel = process.env.FAKE_RELEASE;",
    "if (rel) { const t = setInterval(() => { if (require('fs').existsSync(rel)) { clearInterval(t); go(); } }, 20); } else go();",
  ].join('\n'));
  const dms = [];
  const waiters = [];
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => { buf += d; });
    c.on('end', () => {
      dms.push(JSON.parse(buf));
      for (const w of waiters.splice(0)) w();
    });
  });
  const env = {
    ...process.env, HOME: tmp, CLODEX_HOME: home, CLODEX_SEAT: 'a', CLODEX_NODE: process.execPath,
    CLODEX_CTL: fake, CLODEX_URL: 'http://decoy', TZ: 'UTC',
  };
  const waitDm = (pred, label) => new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`no dm matching ${label} within 10s: ${JSON.stringify(dms)}`)), 10000);
    const check = () => {
      const hit = dms.find(pred);
      if (hit) { clearTimeout(deadline); resolve(hit); } else waiters.push(check);
    };
    check();
  });
  const runs = path.join(home, 'ctl-runs');
  return {
    tmp, home, runs, env, dms, waitDm, server,
    listen: () => new Promise((r) => server.listen(sock, r)),
    close: () => new Promise((r) => server.close(r)),
  };
}

const launch = (env, payload) => new Promise((resolve) => {
  const ch = cp.spawn(process.execPath, [SCRIPT], { env: scratchNodeEnv(env), stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ch.stderr.on('data', (d) => { err += d; });
  ch.on('exit', (code) => resolve({ code, err: err.trim() }));
  ch.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
});

const until = async (pred, label) => {
  const end = Date.now() + 10000;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const readRec = (runs, seq) => { try { return JSON.parse(fs.readFileSync(path.join(runs, `${seq}.json`), 'utf8')); } catch { return null; } };

test('A10: a deploy runs detached, streams redacted milestones, and reports a waking result', async () => {
  const f = fixture();
  await f.listen();
  try {
    const env = {
      ...f.env, FAKE_EXIT: '3',
      FAKE_LINES: JSON.stringify([
        '{"type":"step","name":"a"}', '{"type":"ok","name":"a"}',
        JSON.stringify({ type: 'log', text: `"token":"${HEX48}"` }),
      ]),
    };
    const r = await launch(env, { ctx: 'ios', verb: 'deploy', args: '' });
    assert.strictEqual(r.code, 0, r.err);
    const [l1, l2] = r.err.split('\n');
    assert.match(l1, /^run 1 started: deploy on ios — progress and the result arrive as dms from ctl-admin; log \/.*\/ctl-runs\/1\.log$/);
    assert.strictEqual(l2, 'argv: clodexctl deploy node ios --ssh u@h --force -o json');
    const final = await f.waitDm((m) => !m.delivery, 'the result');
    await until(() => (readRec(f.runs, 1) || {}).notified === true, 'notified:true');
    const passive = f.dms.filter((m) => m.delivery === 'passive');
    assert.ok(passive.length >= 1, 'ENTER: at least one progress dm');
    assert.match(passive[0].body, /^\[run 1 deploy ios\]\n→ a …/);
    const progress = passive.map((m) => m.body).join('\n');
    assert.match(progress, /\na ok(\n|$)/);
    assert.ok(!/"type":"log"|token/.test(progress), progress);
    assert.ok(f.dms.every((m) => m.from === 'ctl-admin' && m.type === 'dm'));
    assert.ok(passive.every((m) => !('supersede' in m)), 'a progress batch carries no key');
    assert.strictEqual(final.supersede, A.heartbeatKey(1, readRec(f.runs, 1).startedAt));
    const [head, ...tail] = final.body.split('\n');
    assert.match(head, /^\[run 1 deploy ios\] exit 3 \(failed\) after \d+s — log \/.*\/ctl-runs\/1\.log$/);
    assert.ok(tail.join('\n').includes('***'));
    assert.ok(!final.body.includes(HEX48));
    const logFile = path.join(f.runs, '1.log');
    assert.strictEqual(fs.statSync(logFile).mode & 0o777, 0o600);
    const log = fs.readFileSync(logFile, 'utf8');
    assert.ok(!log.includes(HEX48));
    assert.ok(log.includes('out {"erun":"1","hasUrl":false}'), log);
    assert.ok(log.includes('out ["deploy","node","ios","--ssh","u@h","--force","-o","json"]'), log);
    const rec = readRec(f.runs, 1);
    assert.deepStrictEqual({ outcome: rec.outcome, exitCode: rec.exitCode, notified: rec.notified, seat: rec.seat },
      { outcome: 'failed', exitCode: 3, notified: true, seat: 'a' });
    assert.ok(!fs.existsSync(path.join(f.runs, 'ios.lock')));
  } finally {
    await f.close();
  }
});

test('A8: a live lock refuses naming the run; a dead one is swept to unknown and the run proceeds', async () => {
  const f = fixture();
  await f.listen();
  try {
    fs.mkdirSync(f.runs, { recursive: true });
    const lockFile = path.join(f.runs, 'ios.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ seq: 4, pid: process.pid, seat: 'b', verb: 'upgrade', startedAt: '2026-01-02T03:04:05.000Z' }));
    const live = await launch(f.env, { ctx: 'ios', verb: 'deploy' });
    assert.strictEqual(live.code, 1);
    assert.ok(live.err.startsWith('refused: run 4 is in flight on ios (upgrade, started 03:04:05, seat b) — wait for its result dm; log '), live.err);
    assert.ok(live.err.endsWith('ctl-runs/4.log') && live.err.length <= 200, live.err);

    const dead = cp.spawnSync(process.execPath, ['-e', '0'], { timeout: 30000, killSignal: 'SIGKILL' }).pid;
    fs.writeFileSync(lockFile, JSON.stringify({ seq: 7, pid: dead, seat: 'a', verb: 'deploy', startedAt: '2026-01-02T03:04:05.000Z' }));
    fs.writeFileSync(path.join(f.runs, '7.json'), JSON.stringify({ seq: 7, ctx: 'ios', seat: 'a', verb: 'deploy', startedAt: '2026-01-02T03:04:05.000Z', outcome: 'running', notified: false }));
    const r = await launch(f.env, { ctx: 'ios', verb: 'deploy' });
    assert.strictEqual(r.code, 0, r.err);
    assert.match(r.err, /^run 1 started: deploy on ios/);
    const unknown = await f.waitDm((m) => /outcome UNKNOWN/.test(m.body), 'the sweep dm');
    assert.strictEqual(unknown.delivery, undefined);
    assert.match(unknown.body, new RegExp(`^\\[run 7 deploy ios\\] outcome UNKNOWN — worker pid ${dead} gone without a result; nothing was re-run\\. log /.*/ctl-runs/7\\.log$`));
    const swept = readRec(f.runs, 7);
    assert.deepStrictEqual({ outcome: swept.outcome, reason: swept.reason, notified: swept.notified },
      { outcome: 'unknown', reason: `worker pid ${dead} gone without a result`, notified: true });
    await f.waitDm((m) => /^\[run 1 deploy ios\] exit 0 \(ok\)/.test(m.body), 'the new run result');
    await until(() => (readRec(f.runs, 1) || {}).notified === true, 'run 1 notified');
    assert.ok(!fs.existsSync(lockFile));
  } finally {
    await f.close();
  }
});

const orphanRuns = (childPid) => {
  const runs = path.join(mkTmpRoot('clodex-ctla-orphan-'), 'ctl-runs');
  fs.mkdirSync(runs, { recursive: true });
  const dead = cp.spawnSync(process.execPath, ['-e', '0'], { timeout: 30000, killSignal: 'SIGKILL' }).pid;
  fs.writeFileSync(path.join(runs, 'ios.lock'), JSON.stringify({ seq: 7, pid: dead, seat: 'a', verb: 'deploy', startedAt: '2026-01-02T03:04:05.000Z' }));
  const rec = { seq: 7, ctx: 'ios', seat: 'a', verb: 'deploy', startedAt: '2026-01-02T03:04:05.000Z', outcome: 'running', notified: false };
  if (childPid !== undefined) rec.childPid = childPid;
  fs.writeFileSync(path.join(runs, '7.json'), JSON.stringify(rec));
  return { runs, dead };
};

test('A15: a dead worker whose clodexctl child still runs keeps the lock and logs it once', async () => {
  const { runs, dead } = orphanRuns(process.pid);
  const sent = [];
  const send = async (seat, body) => { sent.push(body); return true; };
  await A.sweep(runs, { send });
  await A.sweep(runs, { send });
  assert.ok(fs.existsSync(path.join(runs, 'ios.lock')));
  assert.strictEqual(readRec(runs, 7).outcome, 'running');
  assert.deepStrictEqual(sent, []);
  const log = fs.readFileSync(path.join(runs, '7.log'), 'utf8');
  assert.match(log, new RegExp(`^# worker pid ${dead} gone; clodexctl pid ${process.pid} still running — lock kept \\(swept [^)]+\\)\\n$`));
});

test('A15: a dead worker and a dead clodexctl child sweep to unknown naming both pids', async () => {
  const deadChild = cp.spawnSync(process.execPath, ['-e', '0'], { timeout: 30000, killSignal: 'SIGKILL' }).pid;
  const { runs, dead } = orphanRuns(deadChild);
  const sent = [];
  await A.sweep(runs, { send: async (seat, body) => { sent.push(body); return true; } });
  assert.ok(!fs.existsSync(path.join(runs, 'ios.lock')));
  const rec = readRec(runs, 7);
  assert.deepStrictEqual({ outcome: rec.outcome, reason: rec.reason },
    { outcome: 'unknown', reason: `worker pid ${dead} and clodexctl pid ${deadChild} gone without a result` });
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0], new RegExp(`^\\[run 7 deploy ios\\] outcome UNKNOWN — worker pid ${dead} and clodexctl pid ${deadChild} gone without a result; nothing was re-run\\. log /.*/7\\.log$`));
});

test('A15: a record without childPid sweeps to unknown on the worker pid alone', async () => {
  const { runs, dead } = orphanRuns();
  await A.sweep(runs, { send: async () => true });
  assert.ok(!fs.existsSync(path.join(runs, 'ios.lock')));
  const rec = readRec(runs, 7);
  assert.deepStrictEqual({ outcome: rec.outcome, reason: rec.reason },
    { outcome: 'unknown', reason: `worker pid ${dead} gone without a result` });
});

test('A15: a submit while an orphaned clodexctl holds the context is refused naming the child', async () => {
  const f = fixture();
  await f.listen();
  try {
    fs.mkdirSync(f.runs, { recursive: true });
    const dead = cp.spawnSync(process.execPath, ['-e', '0'], { timeout: 30000, killSignal: 'SIGKILL' }).pid;
    fs.writeFileSync(path.join(f.runs, 'ios.lock'), JSON.stringify({ seq: 7, pid: dead, seat: 'b', verb: 'upgrade', startedAt: '2026-01-02T03:04:05.000Z' }));
    fs.writeFileSync(path.join(f.runs, '7.json'), JSON.stringify({ seq: 7, ctx: 'ios', seat: 'b', verb: 'upgrade', startedAt: '2026-01-02T03:04:05.000Z', outcome: 'running', notified: false, childPid: process.pid }));
    const r = await launch(f.env, { ctx: 'ios', verb: 'deploy' });
    assert.strictEqual(r.code, 1);
    assert.ok(r.err.startsWith(`refused: run 7 is in flight on ios (upgrade, started 03:04:05, seat b) — its clodexctl (pid ${process.pid}) is still running; the worker (pid ${dead}) is gone; log `), r.err);
    assert.ok(fs.existsSync(path.join(f.runs, 'ios.lock')));
    assert.strictEqual(readRec(f.runs, 7).outcome, 'running');
  } finally {
    await f.close();
  }
});

test('A10b: a silent run gets a passive heartbeat before its result', async () => {
  const f = fixture();
  await f.listen();
  try {
    const release = path.join(f.tmp, 'release');
    const env = { ...f.env, CTLA_HEARTBEAT_MS: '50', FAKE_RELEASE: release };
    const r = await launch(env, { ctx: 'ios', verb: 'restart', args: '' });
    assert.strictEqual(r.code, 0, r.err);
    const beat = await f.waitDm((m) => /still running/.test(m.body), 'the heartbeat');
    assert.strictEqual(beat.delivery, 'passive');
    assert.match(beat.body, /^\[run 1 restart ios\] still running — \d+s; last: $/);
    const beatKey = A.heartbeatKey(1, readRec(f.runs, 1).startedAt);
    assert.ok(beatKey, 'ENTER: the record has a start');
    assert.strictEqual(beat.supersede, beatKey);
    assert.ok(!f.dms.some((m) => !m.delivery), 'no result before the child exits');
    fs.writeFileSync(release, '');
    const result = await f.waitDm((m) => /^\[run 1 restart ios\] exit 0 \(ok\)/.test(m.body), 'the result');
    assert.strictEqual(result.supersede, beatKey);
    assert.strictEqual(result.delivery, undefined);
    await until(() => (readRec(f.runs, 1) || {}).notified === true, 'notified:true');
  } finally {
    await f.close();
  }
});

test('A11: help relays clodexctl help locally, takes no lock and writes no record', async () => {
  const f = fixture();
  const r = await launch(f.env, { ctx: 'ios', verb: 'help', args: 'deploy' });
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(r.err.includes('HELP ["help","deploy"]'), r.err);
  assert.ok(r.err.endsWith('[clodex-ctl-admin] on this tier deploy takes: --set --force-conflicts --dry-run; the node and its locator come from the context record'), r.err);
  assert.ok(!fs.existsSync(f.runs));
  const bad = await launch(f.env, { ctx: 'ios', verb: 'help', args: '--ssh' });
  assert.deepStrictEqual(bad, { code: 1, err: 'refused: help takes up to three verb words ([a-z-]+), e.g. args "deploy"' });
});

test('A12 + launcher refusals: env guard, payload, ctx, verb, record', async () => {
  const f = fixture();
  const noSeat = { ...f.env };
  delete noSeat.CLODEX_SEAT;
  const rows = [
    [noSeat, { ctx: 'ios', verb: 'deploy' }, 'refused: this host does not pass CLODEX_SEAT/CLODEX_NODE/CLODEX_CTL to exec commands — restart Clodex on a build with the admin tier'],
    [f.env, 'not json', 'refused: payload is not valid JSON'],
    [f.env, { ctx: '../x', verb: 'deploy' }, 'refused: ctx must be a plain context name ([A-Za-z0-9._-]{1,64})'],
    [f.env, { ctx: 'ios', verb: 'attach' }, 'refused: attach has no non-interactive spelling on this tier (verbs: help deploy upgrade restart; undeploy, delete by operator enum edit)'],
    [f.env, { ctx: 'ios', verb: 'deploy', args: 'a\u0007' }, 'refused: args may not contain control characters'],
    [f.env, { ctx: 'nope', verb: 'deploy' }, 'refused: context "nope" is not in ~/.clodex/cli/contexts.json — the enum names it, the operator creates it'],
    [f.env, { ctx: 'ios', verb: 'deploy', args: '--ssh evil' }, 'refused: --ssh comes from the context record and cannot be set here'],
  ];
  for (const [env, payload, want] of rows) {
    assert.deepStrictEqual(await launch(env, payload), { code: 1, err: want }, JSON.stringify(payload));
  }
  assert.ok(!fs.existsSync(path.join(f.runs, '1.json')), 'no refused call allocated a run');
});

async function execEnvProbe(deps = {}, { token } = {}) {
  const { mk: mkBase } = require('./lib/session-fixtures');
  const { isFilenameToken, parseAndValidate, clampReplyBody } = require('../exec-schema');
  const REGISTRY_DIR = mkTmpRoot('clx-ctl-exec-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, 'probe.json'), JSON.stringify({
    argv: ['/usr/bin/env', 'node', '${CLODEX_BIN}/probe.js'], description: 'probe', timeoutMs: 5000,
    schema: { type: 'object', additionalProperties: false, properties: { x: { type: 'string' } } },
  }));
  if (token !== undefined) {
    const tokenPath = require('../assistant-sleep').clientTokenPathFor(REGISTRY_DIR, 'a');
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, token, { mode: 0o600 });
  }
  const spawned = [];
  const QUIET = { info() {}, warn() {}, error() {}, debug() {} };
  const m = mkBase({
    log: QUIET, isFilenameToken, fs, path, os: tmpHomeOs(), REGISTRY_DIR, clampReplyBody, parseAndValidate,
    resolveTeam: () => null,
    getPersistence: () => ({ list: () => [], get: () => ({ name: 'a', execCommands: ['probe'] }) }),
    childProcess: { spawn: (cmd, args, opts) => { spawned.push(opts); throw new Error('stop'); } },
    SELF_LABEL: 'node-made-up',
    ...deps,
  });
  m._injectText = () => {};
  m._broadcast = () => {};
  await m._handleExecIntent({ name: 'a', agentType: 'claude', workspaceId: 'ws1', cwd: '/tmp' }, 'probe', '{"x":"y"}');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(spawned.length, 1, 'ENTER: the dispatcher reached spawn');
  return { env: spawned[0].env, REGISTRY_DIR };
}

function hostEnv(REGISTRY_DIR, team, clientToken = '') {
  return {
    ...process.env,
    CLODEX_HOME: REGISTRY_DIR,
    CLODEX_SEAT: 'a',
    CLODEX_NODE_LABEL: 'node-made-up',
    CLODEX_NODE: process.execPath,
    CLODEX_CTL: path.join(__dirname, '..', 'cli', 'bin', 'clodexctl.js'),
    CLODEX_TEAM: team ? team.name : '',
    CLODEX_TEAM_ROOT: team ? team.root : '',
    CLODEX_SUITE_TEST_ROOTS: '',
    CLODEX_CLIENT_TOKEN: clientToken,
    CLODEX_AGENT_CRED: '',
    CLODEX_CTL_RUN_ID: '',
  };
}

test('A13: the exec dispatcher passes seat, interpreter and CLI script to the child', async () => {
  const { env, REGISTRY_DIR } = await execEnvProbe();
  assert.strictEqual(env.CLODEX_SEAT, 'a');
  assert.strictEqual(env.CLODEX_NODE, process.execPath);
  assert.ok(path.isAbsolute(env.CLODEX_CTL) && env.CLODEX_CTL.endsWith(path.join('cli', 'bin', 'clodexctl.js')), env.CLODEX_CTL);
  assert.strictEqual(env.CLODEX_HOME, REGISTRY_DIR);
});

test('A13: a seat on a team gets its team name and root in CLODEX_TEAM / CLODEX_TEAM_ROOT', async () => {
  const team = { name: 'tm', root: '/srv/tm-root' };
  const { env, REGISTRY_DIR } = await execEnvProbe({ teamOf: ({ name }) => (name === 'a' ? team : null) });
  assert.deepStrictEqual(env, hostEnv(REGISTRY_DIR, team));
});

test('A13: a seat on no team gets CLODEX_TEAM / CLODEX_TEAM_ROOT as empty strings, never the app env', async () => {
  const saved = { t: process.env.CLODEX_TEAM, r: process.env.CLODEX_TEAM_ROOT };
  process.env.CLODEX_TEAM = 'decoy';
  process.env.CLODEX_TEAM_ROOT = '/decoy';
  try {
    const { env, REGISTRY_DIR } = await execEnvProbe({ teamOf: () => null });
    assert.deepStrictEqual(env, hostEnv(REGISTRY_DIR, null));
    assert.strictEqual(env.CLODEX_TEAM, '');
    assert.strictEqual(env.CLODEX_TEAM_ROOT, '');
  } finally {
    if (saved.t === undefined) delete process.env.CLODEX_TEAM; else process.env.CLODEX_TEAM = saved.t;
    if (saved.r === undefined) delete process.env.CLODEX_TEAM_ROOT; else process.env.CLODEX_TEAM_ROOT = saved.r;
  }
});

test('A13: CLODEX_CLIENT_TOKEN carries the seat\'s client-token file, trimmed, and is empty without one even when the app env sets it', async () => {
  const tok = 'g'.repeat(20);
  const withFile = await execEnvProbe({ teamOf: () => null }, { token: `${tok}\n` });
  assert.deepStrictEqual(withFile.env, hostEnv(withFile.REGISTRY_DIR, null, tok));
  const saved = process.env.CLODEX_CLIENT_TOKEN;
  process.env.CLODEX_CLIENT_TOKEN = 'decoy-decoy-decoy-decoy';
  try {
    const bare = await execEnvProbe({ teamOf: () => null });
    assert.deepStrictEqual(bare.env, hostEnv(bare.REGISTRY_DIR, null, ''));
    assert.strictEqual(bare.env.CLODEX_CLIENT_TOKEN, '');
  } finally {
    if (saved === undefined) delete process.env.CLODEX_CLIENT_TOKEN; else process.env.CLODEX_CLIENT_TOKEN = saved;
  }
});

const ENROLL = (name) => JSON.stringify({ type: 'enrollment-required', name });
const WORDS = 'owner enrollment required. At the end of this run the saved context of this name held no wire token, or one the node refused, so access with a token was not confirmed. Another run through this command cannot read the token; the owner reads it from a terminal.';
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const ENDED_REC = { seq: 1, ctx: 'ios', verb: 'deploy', startedAt: '2026-01-02T03:04:05.000Z', endedAt: '2026-01-02T03:04:06.000Z', signal: null, reason: null };
const RESULT_ROWS = [
  ['exit 0', { outcome: 'ok', exitCode: 0 }, '[run 1 deploy ios] exit 0 (ok) after '],
  ['the AUTH exit', { outcome: 'failed', exitCode: 4 }, '[run 1 deploy ios] exit 4 (failed) after '],
  ['exit 3', { outcome: 'failed', exitCode: 3 }, '[run 1 deploy ios] exit 3 (failed) after '],
  ['killed by a signal', { outcome: 'failed', exitCode: null, signal: 'SIGTERM' }, '[run 1 deploy ios] killed (SIGTERM) after '],
  ['outcome unknown', { outcome: 'unknown', exitCode: null, reason: 'made-up reason' }, '[run 1 deploy ios] outcome unknown (made-up reason) after '],
];

test('a result with enrollmentAt says enrollment is required and claims no install, whatever the outcome', () => {
  for (const [label, fields, head] of RESULT_ROWS) {
    const body = A.resultBody({ ...ENDED_REC, ...fields, enrollmentAt: '2026-01-02T03:04:05.500Z' }, '/made-up/runs', []);
    assert.ok(body.startsWith(head), `ENTER: ${label}`);
    assert.ok(body.includes('owner enrollment required'), label);
    assert.doesNotMatch(body, /installed/, label);
  }
  const plain = A.resultBody({ ...ENDED_REC, outcome: 'failed', exitCode: 3 }, '/made-up/runs', []);
  assert.ok(plain.startsWith('[run 1 deploy ios] exit 3 (failed) after '), 'ENTER: no enrollmentAt');
  assert.ok(!plain.includes('owner enrollment required'));
});

test('the result of a finished helm run with enrollmentAt holds the whole line', () => {
  const rec = {
    ...ENDED_REC, verb: 'upgrade', argv: ['upgrade', 'node', 'ios', '-o', 'json'], outcome: 'failed', exitCode: 4, enrollmentAt: '2026-01-02T03:04:05.500Z',
  };
  const last = '{"type":"enrollment-required","name":"ios"}';
  assert.deepStrictEqual(A.resultBody(rec, '/made-up/runs', [last]).split('\n').slice(1), [WORDS, last]);
});

test('a swept record with enrollmentAt says enrollment is required and claims no install', async () => {
  const { runs } = orphanRuns();
  const file = path.join(runs, '7.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), enrollmentAt: '2026-01-02T03:04:05.500Z' }));
  const sent = [];
  await A.sweep(runs, { send: async (seat, body) => { sent.push(body); return true; } });
  assert.ok(sent[0].startsWith('[run 7 deploy ios] outcome UNKNOWN — '), 'ENTER: the sweep sent the unknown result');
  assert.ok(sent[0].includes('owner enrollment required'), sent[0]);
  assert.doesNotMatch(sent[0], /installed/);
});

const runToResult = async (f, extra, ctx = 'ios', seq = 1) => {
  const r = await launch({ ...f.env, ...extra }, { ctx, verb: 'deploy', args: '' });
  assert.strictEqual(r.code, 0, r.err);
  const dm = await f.waitDm((m) => !m.delivery && m.body.startsWith(`[run ${seq} deploy `), `result of run ${seq}`);
  await until(() => (readRec(f.runs, seq) || {}).notified === true, 'notified:true');
  return { body: dm.body, rec: readRec(f.runs, seq) };
};

const enrolled = (exit, outcome, head) => async () => {
  const f = fixture();
  await f.listen();
  try {
    const { body, rec } = await runToResult(f, { FAKE_EXIT: exit, FAKE_LINES: JSON.stringify([ENROLL('ios')]) });
    assert.match(rec.enrollmentAt, ISO_RE);
    assert.deepStrictEqual([rec.outcome, rec.exitCode], [outcome, Number(exit)]);
    const lines = body.split('\n');
    assert.match(lines[0], head);
    assert.strictEqual(lines[1], WORDS);
  } finally {
    await f.close();
  }
};

test('T1: the enrollment event with exit 4 is recorded and said in the result', enrolled('4', 'failed', /^\[run 1 deploy ios\] exit 4 \(failed\) after \d+s — log /));

test('T2: the enrollment event with exit 0 is recorded and said in the result', enrolled('0', 'ok', /^\[run 1 deploy ios\] exit 0 \(ok\) after \d+s — log /));

test('T3: only a stdout event naming this context sets the field', async () => {
  const f = fixture();
  await f.listen();
  try {
    const rows = [
      ['another name', { FAKE_LINES: JSON.stringify([ENROLL('other')]) }],
      ['null name', { FAKE_LINES: JSON.stringify([ENROLL(null)]) }],
      ['stderr JSON', { FAKE_ERR: JSON.stringify([ENROLL('ios')]) }],
      ['stderr sentence', { FAKE_ERR: JSON.stringify(['installed; owner enrollment required: read it']) }],
      ['no event', {}],
      ['prefixed line', { FAKE_LINES: JSON.stringify([`note ${ENROLL('ios')}`]) }],
    ];
    let seq = 0;
    for (const [label, extra] of rows) {
      seq++;
      const { body, rec } = await runToResult(f, { FAKE_EXIT: '4', ...extra }, 'ios', seq);
      assert.strictEqual(rec.exitCode, 4, label);
      assert.ok(!('enrollmentAt' in rec), label);
      assert.strictEqual(body.split('\n')[0].replace(/after \d+s/, 'after Ns'),
        `[run ${seq} deploy ios] exit 4 (failed) after Ns — log ${path.join(f.runs, `${seq}.log`)}`, label);
      assert.ok(!body.includes(WORDS), label);
    }
  } finally {
    await f.close();
  }
});

test('T4: a context name that redaction replaces still sets the field', async () => {
  const f = fixture({ [HEX48]: { ssh: 'u@h' } });
  await f.listen();
  try {
    const { rec } = await runToResult(f, { FAKE_EXIT: '4', FAKE_LINES: JSON.stringify([ENROLL(HEX48)]) }, HEX48);
    assert.ok(fs.readFileSync(path.join(f.runs, '1.log'), 'utf8').includes(ENROLL('***')), 'ENTER: the logged line is redacted');
    assert.match(rec.enrollmentAt, ISO_RE);
  } finally {
    await f.close();
  }
});

test('T5: a worker killed after the event leaves the field, and both swept results say it', async () => {
  const f = fixture();
  await f.listen();
  const release = path.join(f.tmp, 'release');
  try {
    const r = await launch({ ...f.env, FAKE_HOLD: release, FAKE_LINES: JSON.stringify([ENROLL('ios')]) }, { ctx: 'ios', verb: 'deploy' });
    assert.strictEqual(r.code, 0, r.err);
    const logFile = path.join(f.runs, '1.log');
    await until(() => fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes(ENROLL('ios')), 'the event line');
    const { workerPid, childPid } = readRec(f.runs, 1);
    const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
    process.kill(workerPid, 'SIGKILL');
    await until(() => gone(workerPid), 'the worker to die');
    fs.writeFileSync(release, '');
    await until(() => gone(childPid), 'clodexctl to end');
    const sent = [];
    await A.sweep(f.runs, { send: async (seat, body) => { sent.push(body); return false; } });
    const rec = readRec(f.runs, 1);
    assert.strictEqual(rec.outcome, 'unknown');
    assert.match(rec.enrollmentAt, ISO_RE);
    assert.strictEqual(sent.length, 2);
    assert.ok(sent[0].startsWith('[run 1 deploy ios] outcome UNKNOWN — '), sent[0]);
    assert.strictEqual(sent[0].split('\n')[1], WORDS);
    assert.ok(sent[1].startsWith('[run 1 deploy ios] outcome unknown ('), sent[1]);
    assert.strictEqual(sent[1].split('\n')[1], WORDS);
  } finally {
    fs.writeFileSync(release, '');
    await f.close();
  }
});

test('T6: a failed write of the field leaves the worker running, and the final record holds it', async () => {
  const f = fixture();
  await f.listen();
  const release = path.join(f.tmp, 'release');
  const hold = path.join(f.tmp, 'hold');
  try {
    const env = { ...f.env, FAKE_RELEASE: release, FAKE_HOLD: hold, FAKE_LINES: JSON.stringify([ENROLL('ios')]) };
    const r = await launch(env, { ctx: 'ios', verb: 'deploy' });
    assert.strictEqual(r.code, 0, r.err);
    await until(() => (readRec(f.runs, 1) || {}).childPid > 0, 'childPid');
    const block = path.join(f.runs, `1.json.${readRec(f.runs, 1).workerPid}.tmp`);
    fs.mkdirSync(block);
    fs.writeFileSync(release, '');
    const logFile = path.join(f.runs, '1.log');
    await until(() => fs.readFileSync(logFile, 'utf8').includes(ENROLL('ios')), 'the event line');
    assert.ok(!('enrollmentAt' in readRec(f.runs, 1)), 'ENTER: the write failed');
    fs.rmdirSync(block);
    fs.writeFileSync(hold, '');
    const dm = await f.waitDm((m) => !m.delivery, 'the result');
    assert.strictEqual(dm.body.split('\n')[1], WORDS);
    await until(() => (readRec(f.runs, 1) || {}).notified === true, 'notified:true');
    assert.match(readRec(f.runs, 1).enrollmentAt, ISO_RE);
    assert.strictEqual(readRec(f.runs, 1).outcome, 'ok');
  } finally {
    fs.writeFileSync(release, '');
    fs.writeFileSync(hold, '');
    await f.close();
  }
});

test('T7: hostRun keeps only a lower-case UUID from CLODEX_CTL_RUN_ID', async () => {
  const f = fixture();
  await f.listen();
  const release = path.join(f.tmp, 'release');
  try {
    const id = '0f6c2a9e-3b1d-4c7a-9f20-5d8e1a2b3c4d';
    const rows = [
      [id, '0f6c2a9e-3b1d-4c7a-9f20-5d8e1a2b3c4d'],
      ['0F6C2A9E-3B1D-4C7A-9F20-5D8E1A2B3C4D', null],
      [`${id}\n`, null],
      ['a'.repeat(300), null],
      ['', null],
      [undefined, null],
    ];
    let seq = 0;
    for (const [value, want] of rows) {
      seq++;
      const env = { ...f.env };
      delete env.CLODEX_CTL_RUN_ID;
      if (value !== undefined) env.CLODEX_CTL_RUN_ID = value;
      if (seq === 1) env.FAKE_RELEASE = release;
      const r = await launch(env, { ctx: 'ios', verb: 'deploy' });
      assert.strictEqual(r.code, 0, r.err);
      const first = readRec(f.runs, seq);
      assert.strictEqual(first.hostRun, want, JSON.stringify(value));
      if (seq === 1) {
        assert.strictEqual(first.outcome, 'running');
        fs.writeFileSync(release, '');
      }
      await until(() => (readRec(f.runs, seq) || {}).notified === true, `run ${seq} notified`);
      assert.strictEqual(readRec(f.runs, seq).hostRun, want, JSON.stringify(value));
    }
  } finally {
    fs.writeFileSync(release, '');
    await f.close();
  }
});

test('T8: a context name that begins with "-" is refused before any record or lock', async () => {
  const f = fixture({ '-x': { ssh: 'u@h' }, '--force': { ssh: 'u@h' }, '-': { ssh: 'u@h' }, 'a-b': { ssh: 'u@h' }, '.hidden': { ssh: 'u@h' } });
  await f.listen();
  try {
    for (const ctx of ['-x', '--force', '-']) {
      assert.deepStrictEqual(await launch(f.env, { ctx, verb: 'upgrade' }),
        { code: 1, err: 'refused: ctx must not begin with "-" (clodexctl would read it as a flag)' }, ctx);
    }
    assert.ok(!fs.existsSync(f.runs), 'no run record or lock');
    let seq = 0;
    for (const ctx of ['a-b', '.hidden']) {
      seq++;
      const r = await launch(f.env, { ctx, verb: 'deploy' });
      assert.strictEqual(r.code, 0, r.err);
      await until(() => (readRec(f.runs, seq) || {}).notified === true, `${ctx} notified`);
    }
  } finally {
    await f.close();
  }
});

test('a reverts event renders as a note line', () => {
  assert.strictEqual(A.renderMilestone({ type: 'reverts', text: 'made-up note 1' }), 'note: made-up note 1');
});

test('a reverts event with no text renders nothing', () => {
  assert.strictEqual(A.renderMilestone({ type: 'reverts' }), null);
  assert.strictEqual(A.renderMilestone({ type: 'reverts', text: '' }), null);
});

test('an unknown event renders nothing and a warning event renders as a warning line', () => {
  assert.strictEqual(A.renderMilestone({ type: 'made-up-type', text: 'x' }), null);
  assert.strictEqual(A.renderMilestone({ type: 'warning', text: 'w' }), 'WARNING: w');
});

test('the CLI emits reverts under the type this command renders', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'cli', 'src', 'upgrade.js'), 'utf8');
  assert.ok(src.includes("emit({ type: 'reverts', text: r })"));
});

const WIRESCOPE_OFF_ROWS = [
  ['kept', "wirescope off switch: this host already holds it and no flag was given, so it stays; --wirescope, the owner's flag from a terminal, removes it"],
  ['asked', "wirescope off switch: asked for with --no-wirescope, to be written in the service step; --wirescope, the owner's flag from a terminal, removes it"],
  ['removal-asked', "wirescope off switch: its removal was asked for with --wirescope, the owner's flag from a terminal; a file this host holds is to be removed in the service step"],
  ['none', 'wirescope off switch: this host holds none and no flag was given, so none is added'],
];

for (const [state, want] of WIRESCOPE_OFF_ROWS) {
  test(`a wirescope-off event with the state ${state} renders as its own line`, () => {
    assert.strictEqual(A.renderMilestone({ type: 'wirescope-off', state }), want);
  });
}

test('a wirescope-off event with a missing or unknown state renders nothing', () => {
  assert.strictEqual(A.renderMilestone({ type: 'wirescope-off' }), null);
  assert.strictEqual(A.renderMilestone({ type: 'wirescope-off', state: 'off-kept' }), null);
  assert.strictEqual(A.renderMilestone({ type: 'wirescope-off', state: 'constructor' }), null);
});

test('a wirescope-off event on the stdout of a run reaches the seat as a progress line', async () => {
  const f = fixture();
  await f.listen();
  try {
    const env = {
      ...f.env,
      FAKE_LINES: JSON.stringify([
        '{"type":"step","name":"preflight"}',
        '{"type":"log","text":"::log made-up choice line"}',
        '{"type":"wirescope-off","state":"kept"}',
        '{"type":"ok","name":"preflight"}',
      ]),
    };
    const r = await launch(env, { ctx: 'ios', verb: 'upgrade', args: '' });
    assert.strictEqual(r.code, 0, r.err);
    await f.waitDm((m) => !m.delivery, 'the result');
    await until(() => (readRec(f.runs, 1) || {}).notified === true, 'notified:true');
    const lines = f.dms.filter((m) => m.delivery === 'passive').flatMap((m) => m.body.split('\n'));
    const from = lines.indexOf('→ preflight …');
    assert.ok(from >= 0, `ENTER: the step line arrived: ${lines.join(' | ')}`);
    assert.deepStrictEqual(lines.slice(from, from + 3), [
      '→ preflight …',
      "wirescope off switch: this host already holds it and no flag was given, so it stays; --wirescope, the owner's flag from a terminal, removes it",
      'preflight ok',
    ]);
    assert.deepStrictEqual(lines.filter((l) => l.startsWith('wirescope off switch: ')), [
      "wirescope off switch: this host already holds it and no flag was given, so it stays; --wirescope, the owner's flag from a terminal, removes it",
    ]);
    assert.ok(!lines.some((l) => l.includes('made-up choice line')), lines.join(' | '));
  } finally {
    await f.close();
  }
});

test('the installer, the CLI and this command hold the same four wirescope-off words', () => {
  const read = (...at) => fs.readFileSync(path.join(ROOT, ...at), 'utf8');
  const { parseMarker } = require('../cli/src/deploy');
  const want = ['asked', 'kept', 'none', 'removal-asked'];
  const installer = read('cli', 'deploy', 'clodex-deploy.sh');
  const echoed = [...installer.matchAll(/echo "::wirescope-off ([^"]*)"/g)].map((m) => m[1]);
  assert.strictEqual(installer.split('::wirescope-off ').length - 1, 4);
  assert.deepStrictEqual(echoed.sort(), want);
  const words = (src) => [...new Set(src.match(/[a-z]+(?:-[a-z]+)*/g))];
  const accepted = words(read('cli', 'src', 'deploy.js')).filter((w) => parseMarker(`::wirescope-off ${w}`).type === 'wirescope-off');
  assert.deepStrictEqual(accepted.sort(), want);
  const rendered = words(read('scripts', 'clodex-ctl-admin.js')).filter((state) => A.renderMilestone({ type: 'wirescope-off', state }) !== null);
  assert.deepStrictEqual(rendered.sort(), want);
});

const WIRESCOPE_OFF_ENV_ROWS = [
  ['off', "wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE=off, as chosen"],
  ['unset', "wirescope off switch after the restart: the node's process was started without CLODEX_WIRESCOPE, as chosen"],
  ['off-unexpected', "WARNING: wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE=off although this run left no off switch of the installer; something else sets it, such as another unit file or the user manager's environment"],
  ['unset-unexpected', "WARNING: wirescope off switch after the restart: the node's process was started without CLODEX_WIRESCOPE although the installer's off switch is in place; something else removes or overrides it"],
  ['other', "WARNING: wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE set to a value that is not off, which the installer does not write; the node decides what that value means"],
  ['unread', "wirescope off switch after the restart: the environment the node's process was started with could not be read, so nothing is known about it"],
];

for (const [state, want] of WIRESCOPE_OFF_ENV_ROWS) {
  test(`a wirescope-off-env event with the state ${state} renders as its own line`, () => {
    assert.strictEqual(A.renderMilestone({ type: 'wirescope-off-env', state }), want);
  });
}

test('a wirescope-off-env event with a missing or unknown state renders nothing', () => {
  assert.strictEqual(A.renderMilestone({ type: 'wirescope-off-env' }), null);
  assert.strictEqual(A.renderMilestone({ type: 'wirescope-off-env', state: 'kept' }), null);
  assert.strictEqual(A.renderMilestone({ type: 'wirescope-off-env', state: 'constructor' }), null);
});

test('the installer, the CLI and this command hold the same six wirescope-off-env words', () => {
  const read = (...at) => fs.readFileSync(path.join(ROOT, ...at), 'utf8');
  const { parseMarker } = require('../cli/src/deploy');
  const want = ['off', 'off-unexpected', 'other', 'unread', 'unset', 'unset-unexpected'];
  const installer = read('cli', 'deploy', 'clodex-deploy.sh');
  const echoed = [...installer.matchAll(/echo "::wirescope-off-env ([^"]*)"/g)].map((m) => m[1]);
  assert.strictEqual(installer.split('::wirescope-off-env').length - 1, 6);
  assert.deepStrictEqual(echoed.sort(), want);
  const words = (src) => [...new Set(src.match(/[a-z]+(?:-[a-z]+)*/g))];
  const accepted = words(read('cli', 'src', 'deploy.js')).filter((w) => parseMarker(`::wirescope-off-env ${w}`).type === 'wirescope-off-env');
  assert.deepStrictEqual(accepted.sort(), want);
  const rendered = words(read('scripts', 'clodex-ctl-admin.js')).filter((state) => A.renderMilestone({ type: 'wirescope-off-env', state }) !== null);
  assert.deepStrictEqual(rendered.sort(), want);
});
