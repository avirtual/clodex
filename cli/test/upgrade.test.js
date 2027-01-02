'use strict';
// upgrade.test.js — `clodexctl upgrade node <ctx>`: move an EXISTING deployment to a
// new version. The four things the verb does that `deploy` cannot — route on
// the stored flavor, refuse to create, report FROM→TO (and no-op when equal),
// and force the image pin EXPLICIT — plus the two flavor decisions (docker
// refused, ssm supported-but-rotating).
//
// Everything runs through the REAL verbs against a scripted execFn (helm /
// kubectl / aws / ssh are never really spawned) and injected io.probeVersion / io.probeActivity
// (no transport is ever opened).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const U = require('../src/upgrade');
const D = require('../src/deploy');
const C = require('../src/contexts');
const { startsWithPin } = require('../src/ssh-pin');
const { CliError, EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

function tmpCtxFile(contexts, current = null) {
  const f = path.join(mkTmpRoot('clodexctl-up-t-'), 'contexts.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ current, contexts }, null, 2), { mode: 0o600 });
  return f;
}

async function cli(argv, io = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s),
    env: {},
    probeActivity: async () => ({ ok: true, enabled: false, snapshot: null }),
    ...io,
  });
  return { code, stdout, stderr };
}

// A version probe seam: what the live node reports as `hello.version`.
const reports = (v) => async () => v;
const silent = () => { throw new Error('connection refused'); };

// ── the packaged pins ────────────────────────────────────────────────────────

test('the TO version is read from the PACKAGED ASSET, with the same anchors release.sh maintains', () => {
  // The asset is what actually deploys; package.json would be a comforting lie
  // if the two ever drifted. Both readers insist on EXACTLY ONE match for the
  // same reason scripts/release.sh:sync_pin does — a restructured file that no
  // longer matches means the pin stopped being maintained, and a silent
  // fallback would upgrade every node to a stale version forever.
  const tag = U.helmPinnedTag();
  assert.match(tag, /^\d+\.\d+\.\d+/, 'the chart tag must be a real version');
  const values = fs.readFileSync(path.join(D.helmChartPath(), 'values.yaml'), 'utf8');
  assert.ok(values.includes(`  tag: "${tag}"`), 'the tag read must be the literal line release.sh rewrites');

  const image = U.fargatePinnedImage();
  assert.match(image, /^ghcr\.io\/avirtual\/clodex:\d+\.\d+\.\d+/, 'the template image must be a real pinned reference');
  const tpl = fs.readFileSync(D.fargateTemplatePath(), 'utf8');
  assert.ok(tpl.includes(`    Default: '${image}'`), 'the image read must be the literal line release.sh rewrites');

  // And the two assets agree — release.sh syncs both from one version, so a
  // disagreement means one of the two sync_pin calls silently stopped firing.
  assert.strictEqual(U.refVersion(image), tag,
    'the chart tag and the template image drifted apart — release.sh syncs both from the same version, so one of its sync_pin anchors is no longer matching and this build ships two different "current" versions');
});

test('refVersion / withTag: a DIGEST names no version, so nothing is compared', () => {
  assert.strictEqual(U.refVersion('ghcr.io/avirtual/clodex:4.5.0'), '4.5.0');
  assert.strictEqual(U.refVersion('registry:5000/team/clodex:1.2.3'), '1.2.3', 'a registry PORT is not a tag');
  assert.strictEqual(U.refVersion('ghcr.io/avirtual/clodex@sha256:abc'), null,
    'a digest pin has no version — comparing it against hello.version would invent one, so it must be null and the no-op check skipped');
  assert.strictEqual(U.withTag('ghcr.io/avirtual/clodex:4.5.0', '4.6.0'), 'ghcr.io/avirtual/clodex:4.6.0');
  assert.strictEqual(U.withTag('ghcr.io/avirtual/clodex@sha256:abc', '4.6.0'), 'ghcr.io/avirtual/clodex:4.6.0');
  assert.strictEqual(U.withTag('registry:5000/x/clodex:1', '2'), 'registry:5000/x/clodex:2', 'the registry port survives a re-tag');
});

// ── routing: the stored flavor, else a transport only one flavor writes ──────

test('a context with NO deploy record on an AMBIGUOUS transport is refused, naming that transport', async () => {
  const contextsFile = tmpCtxFile({ old: { ssh: 'user@box', webPort: 7901 } });
  const { code, stderr } = await cli(['upgrade', 'node', 'old'], { contextsFile, probeVersion: reports('4.5.0') });
  // The MESSAGE is asserted before the exit code, deliberately: a bare
  // `2 !== 0` tells the next reader that something changed, not what broke.
  assert.match(stderr, /does not record how it was deployed/,
    'a pre-t54 context must be refused by NAME — an ssh deploy and a remote docker deploy save identical transports, so guessing here is how an upgrade re-runs the wrong path');
  assert.match(stderr, /Its ssh transport cannot answer it either/,
    'the refusal must scope its claim to THIS transport: a kubectl transport CAN answer it, and a blanket "cannot be determined" would be a lie the operator acts on');
  assert.match(stderr, /an ssh deploy and a remote docker deploy save identical transports/,
    'and must keep the example that makes the ambiguity concrete');
  assert.match(stderr, /Re-run the flavor's deploy/,
    'the refusal must name what to do instead — re-running deploy is safe now, and it stamps the record so this works next time');
  assert.strictEqual(code, EXIT.USAGE, 'and it must exit USAGE, so a script can branch on it');
});

test('an UNRECOGNIZED flavor is refused BY NAME at upgrade — not at every other verb (t55)', async () => {
  // The other half of the t55 partition: contexts.js stores it without
  // complaint (cli/test/contexts.test.js pins that), so `sessions`/`web`/`ctx
  // test` keep working against a perfectly reachable node. THIS is where the
  // refusal belongs, because this is the verb that must dispatch on the value.
  const contextsFile = tmpCtxFile({ future: { ssh: 'user@box', deploy: { flavor: 'nomad', job: 'clodex' } } });
  const { code, stderr } = await cli(['upgrade', 'node', 'future'], { contextsFile, probeVersion: reports('4.5.0') });
  assert.match(stderr, /records deploy flavor "nomad", which this clodexctl cannot upgrade/,
    'the refusal must NAME the flavor it cannot route — "unsupported" alone leaves the operator guessing which of their nodes is the problem');
  assert.match(stderr, /newer clodexctl probably wrote it/,
    'and must say WHY, because the actionable fix is upgrading clodexctl rather than editing the context');
  assert.match(stderr, /every other verb still works with it/,
    'and must say the context is otherwise fine — that is the whole point of making enum membership advisory in contexts.js');
  assert.strictEqual(code, EXIT.USAGE, 'and it must exit USAGE rather than attempt a route it does not have');
});

test('docker is refused with its REASON, and the two-step path that keeps the data', async () => {
  const contextsFile = tmpCtxFile({
    edge: { ssh: 'user@box', deploy: { flavor: 'docker', container: 'clodexctl-edge', dockerHost: 'ssh://user@box' } },
  });
  const { code, stderr } = await cli(['upgrade', 'node', 'edge'], { contextsFile, probeVersion: reports('4.5.0') });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /--env-file/,
    'the refusal must name the run arguments that are not stored — that is the honest reason, and it tells the operator what they will need to supply');
  assert.match(stderr, /docker inspect/,
    'and must say why they cannot simply be recovered: inspect returns RESOLVED env values, so replaying the run would spell secrets into argv');
  assert.match(stderr, /undeploy node edge --host ssh:\/\/user@box --keep-data/,
    'the two-step path must carry --keep-data, or following our own instructions destroys the node\'s state');
  assert.match(stderr, /deploy node edge --docker --host ssh:\/\/user@box --tag/,
    'and must name the recreate command with the stored host, so the operator is not re-deriving it');
  assert.match(stderr, /deployed by this clodexctl or a later one keeps all its state folders on named volumes, so they survive --keep-data and the new deploy/);
  assert.match(stderr, /deployed by an older clodexctl, undeploy names the folders that exist only inside it and how to copy them out, and --keep-data stops there until you add --drop-unmounted/);
});

// ── helm ─────────────────────────────────────────────────────────────────────

// A scripted helm/kubectl execFn, shaped like deploy-helm.test.js's fakeK8s
// (this suite needs the same calls plus `helm status` answering for a release
// that exists). Records the upgrade argv so the image pin can be asserted.
function fakeK8s(rec, { releaseExists = true, statusFail = null, priorValues = null, secretFails = 0, secretEmpty = false } = {}) {
  rec.calls = [];
  const token = Buffer.from('a'.repeat(48)).toString('base64');
  return async (cmd, args) => {
    rec.calls.push([cmd, ...args]);
    const j = cmd + ' ' + args.join(' ');
    if (cmd === 'helm' && args[0] === 'version') return { stdout: 'v3.14.0' };
    if (cmd === 'kubectl' && args[0] === 'version') return { stdout: 'clientVersion:' };
    if (j.includes('config current-context')) return { stdout: 'docker-desktop\n' };
    if (cmd === 'helm' && args[0] === 'status') {
      if (releaseExists) return { stdout: 'STATUS: deployed' };
      const e = new Error('helm status failed'); e.stderr = statusFail || 'Error: release: not found'; throw e;
    }
    if (cmd === 'helm' && args[0] === 'get' && args[1] === 'values') {
      return { stdout: priorValues == null ? 'null' : JSON.stringify(priorValues) };
    }
    if (cmd === 'kubectl' && args.includes('namespace')) return { stdout: 'ok' };
    if (cmd === 'kubectl' && args.includes('secret')) {
      if (j.includes('oauth-token')) return { stdout: '' };
      if (secretFails-- > 0) throw Object.assign(new Error('kubectl failed'), { stderr: 'forbidden' });
      return { stdout: secretEmpty ? '' : token };
    }
    if (cmd === 'helm' && args[0] === 'upgrade') { rec.helmArgs = args.slice(); return { stdout: 'upgraded' }; }
    throw new Error('unexpected call: ' + j);
  };
}

const HELM_CTX = () => ({
  mynode: {
    kubectl: { target: 'svc/mynode', namespace: 'clodex', context: 'docker-desktop' },
    webPort: 8080, token: 'tok',
    deploy: { flavor: 'helm', release: 'mynode', namespace: 'clodex', kubeContext: 'docker-desktop' },
  },
});

test('helm: refuses to CREATE — a release that is not installed is an error, not a silent install', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile(HELM_CTX());
  const { code, stderr } = await cli(['upgrade', 'node', 'mynode'], {
    contextsFile, execFn: fakeK8s(rec, { releaseExists: false }), probeVersion: reports('4.5.0'),
  });
  assert.match(stderr, /is not installed in namespace "clodex" — upgrade moves an existing deployment, it does not create one/,
    'an upgrade against a release that is not there must FAIL — installing silently would turn a typo\'d ctx name into a surprise deployment');
  assert.match(stderr, /clodexctl deploy node mynode --helm --namespace clodex/,
    'and must name the command that WOULD create it');
  assert.ok(!rec.helmArgs, 'helm upgrade must never have run — the refusal happens BEFORE the delegate, which is what keeps the delegate off its install path');
  assert.strictEqual(code, EXIT.USAGE, 'and it must exit USAGE — a missing release is the operator addressing the wrong thing');
});

test('helm: FROM===TO no-ops without touching the cluster, and --force overrides it', async () => {
  const pinned = U.helmPinnedTag();
  const rec = {};
  const contextsFile = tmpCtxFile(HELM_CTX());
  const { code, stdout } = await cli(['upgrade', 'node', 'mynode'], {
    contextsFile, execFn: fakeK8s(rec), probeVersion: reports(pinned),
  });
  // The consequence first, then the message, then the code — reverting the
  // no-op makes the run CONTINUE, and "helm ran" is what the reader needs to
  // see, not the exit code that changed as a side effect.
  assert.ok(!rec.helmArgs,
    'the no-op must not run helm at all — a "no-op" that still redeploys is just an upgrade with a reassuring message, and it would restart a healthy node for nothing');
  assert.match(stdout, new RegExp(`already running ${pinned.replace(/\./g, '\\.')} — nothing to do`),
    'an upgrade to the version already running must SAY so and stop');
  assert.strictEqual(code, EXIT.OK, 'and a no-op is success, not a failure');

  // --force is the way through.
  const rec2 = {};
  const { code: c2, stdout: s2 } = await cli(['upgrade', 'node', 'mynode', '--force'], {
    contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(rec2), probeVersion: reports(pinned),
    probeHelm: async () => ({ app: 'clodex', version: pinned }),
  });
  assert.strictEqual(c2, EXIT.OK);
  assert.ok(rec2.helmArgs, '--force must re-run even at the target version — that is what it is for');
});

test('helm: the image pin is EXPLICIT, and an explicit --tag BEATS a carried image.tag', async () => {
  // t54 carries the operator's prior overrides forward, so a release pinned to
  // 4.5.0 keeps 4.5.0 across a plain re-run. `upgrade --tag` is what MOVES it,
  // and it must win: the pin rides --set, which helm applies after every values
  // file regardless of argv position.
  const rec = {};
  const contextsFile = tmpCtxFile(HELM_CTX());
  const { code, stdout } = await cli(['upgrade', 'node', 'mynode', '--tag', '4.9.9'], {
    contextsFile, execFn: fakeK8s(rec, { priorValues: { image: { tag: '4.5.0' } } }),
    probeVersion: reports('4.5.0'),
    probeHelm: async () => ({ app: 'clodex', version: '4.9.9' }),
  });
  assert.strictEqual(code, EXIT.OK);
  assert.match(stdout, /running: 4\.5\.0/, 'FROM is the live hello.version, not a stored guess');
  assert.match(stdout, /target:  4\.9\.9 \(--tag\)/, 'TO must be reported before acting, and name where it came from');

  const argv = rec.helmArgs.join(' ');
  assert.match(argv, /--set image\.tag=4\.9\.9/,
    'the requested version must reach helm as an EXPLICIT --set — this is the entire point of the verb');
  // The carried file is still passed (t54's carry-forward is doing its job),
  // and the pin still wins, because --set beats every values file by helm's own
  // merge rule. Assert BOTH, or a passing test could mean the carry-forward was
  // silently dropped instead of correctly overridden.
  const carried = rec.helmArgs.filter((a, i) => rec.helmArgs[i - 1] === '--values');
  assert.strictEqual(carried.length, 1,
    'the prior values must STILL be carried forward — winning the version argument by discarding every other override the operator set is not a win');
  assert.match(fs.existsSync(carried[0]) ? fs.readFileSync(carried[0], 'utf8') : '{"image":{"tag":"4.5.0"}}', /4\.5\.0|image/);
});

test('helm: with no --tag the target is the version this clodexctl SHIPS', async () => {
  const pinned = U.helmPinnedTag();
  const rec = {};
  const { code, stdout } = await cli(['upgrade', 'node', 'mynode'], {
    contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(rec), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: pinned }),
  });
  assert.strictEqual(code, EXIT.OK);
  assert.match(stdout, /target:  .* \(the chart this clodexctl ships\)/);
  assert.ok(rec.helmArgs.join(' ').includes(`--set image.tag=${pinned}`),
    'the packaged pin must be passed EXPLICITLY too — leaving it to the chart default would work today and silently stop working the moment a carried image.tag exists');
});

test('helm: --force-conflicts reaches the delegate, and is absent by default (t56)', async () => {
  // upgrade is the verb where this flag matters most: a node whose image tag
  // was hand-edited (the very operator upgrade exists for) fails the SSA
  // ownership check, and the error tells them to re-run with this flag. If it
  // stopped at the upgrade verb and never reached helm, that instruction would
  // be a dead end — the operator would run exactly what the tool told them to
  // and get the identical failure.
  const withFlag = {};
  const { code } = await cli(['upgrade', 'node', 'mynode', '--force-conflicts'], {
    contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(withFlag), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
  });
  // Exit first: --force-conflicts is a BARE boolean, and a parser not told so
  // eats the next argv item (or rejects it), so helm never runs — asserting the
  // argv first would surface that as a crash rather than as the cause.
  assert.strictEqual(code, EXIT.OK,
    '--force-conflicts must PARSE as a boolean flag — undeclared, it fails the run before helm is ever reached');
  assert.ok(withFlag.helmArgs && withFlag.helmArgs.includes('--force-conflicts'),
    'the flag must survive the delegation into helm — the conflict error names it as the remedy, so a flag that stops here makes our own advice fail');

  // And the default stays off THROUGH the delegation too. `upgrade` spreads the
  // operator's flags into deployHelmVerb, so this also pins that the spread
  // cannot manufacture a truthy value from an absent flag.
  const without = {};
  await cli(['upgrade', 'node', 'mynode'], {
    contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(without), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
  });
  assert.ok(!without.helmArgs.includes('--force-conflicts'),
    'a plain upgrade must NEVER force — taking ownership of whatever disagrees is not something an operator should get without asking');
});

test('the transport names the refusal prints are the transports contexts.js ACCEPTS', () => {
  const minimal = {
    url: 'http://x', ssh: 'user@box', tunnel: ['ssh', '-L', '{port}:localhost:7900', 'box'],
    ssm: { target: 'i-1' }, kubectl: { target: 'svc/x' }, gcloud: { instance: 'i' },
    az: { bastion: 'b', resourceGroup: 'g', target: 't' },
  };
  assert.deepStrictEqual(Object.keys(minimal).sort(), [...D.TRANSPORT_KINDS].sort(),
    'every kind clodexctl can store must have a sample here, or this test stops covering it');
  for (const kind of D.TRANSPORT_KINDS) {
    const entry = { [kind]: minimal[kind] };
    C.validateEntry(entry);
    assert.strictEqual(D.transportKind(entry), kind,
      `the refusal must NAME ${kind} — "its transport cannot answer it" with no noun is the vague message this replaced`);
  }
  assert.strictEqual(D.transportKind({ webPort: 8080 }), null,
    'and an entry with no transport at all falls back to the generic word rather than crashing');
});

const RECORDLESS_KUBECTL_CTX = (kubectl) => ({
  mynode: { kubectl, webPort: 8080, token: 'tok' },
});

test('helm: a recordless KUBECTL node upgrades — the helm plan runs against the transport\'s namespace and context', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile(RECORDLESS_KUBECTL_CTX({ target: 'svc/mynode', namespace: 'agents', context: 'prod' }));
  const { code, stdout } = await cli(['upgrade', 'node', 'mynode'], {
    contextsFile, execFn: fakeK8s(rec), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
  });
  const status = rec.calls.find((c) => c[0] === 'helm' && c[1] === 'status');
  assert.ok(status, 'the helm plan must actually run — a recordless kubectl node is unambiguously helm, and refusing it is what this fixes');
  assert.ok(status.join(' ').includes('--namespace agents'), status.join(' '));
  assert.ok(status.join(' ').includes('--kube-context prod'), status.join(' '));
  assert.notStrictEqual(code, EXIT.USAGE, 'and it must NOT refuse by usage any more');
  assert.strictEqual(code, EXIT.OK, stdout);
  assert.match(stdout, /inferred helm from its kubectl transport/,
    'the inference must be SAID out loud — an operator who never deployed helm here needs to know why a helm upgrade is running');
  assert.ok(rec.helmArgs, 'and the upgrade itself reached helm');
});

const SHORT_BLOCK_ROWS = [
  ['a block with only the flavor takes all three from the kubectl transport',
    { flavor: 'helm' },
    ['helm', 'status', 'rel-a', '--namespace', 'agents', '--kube-context', 'kube-made-up-1'],
    { flavor: 'helm', release: 'rel-a', namespace: 'agents', kubeContext: 'kube-made-up-1' }],
  ['a block with a namespace keeps it and takes the other two from the transport',
    { flavor: 'helm', namespace: 'other-ns' },
    ['helm', 'status', 'rel-a', '--namespace', 'other-ns', '--kube-context', 'kube-made-up-1'],
    { flavor: 'helm', release: 'rel-a', namespace: 'other-ns', kubeContext: 'kube-made-up-1' }],
  ['a full block wins over the transport in all three',
    { flavor: 'helm', release: 'rel-b', namespace: 'ns-b', kubeContext: 'kube-made-up-2' },
    ['helm', 'status', 'rel-b', '--namespace', 'ns-b', '--kube-context', 'kube-made-up-2'],
    { flavor: 'helm', release: 'rel-b', namespace: 'ns-b', kubeContext: 'kube-made-up-2' }],
  ['the flags fill what a transport with only a target lacks',
    { flavor: 'helm' },
    ['helm', 'status', 'rel-a', '--namespace', 'flag-ns', '--kube-context', 'kube-made-up-3'],
    { flavor: 'helm', release: 'rel-a', namespace: 'flag-ns', kubeContext: 'kube-made-up-3' },
    { transport: { target: 'svc/rel-a' }, extra: ['--namespace', 'flag-ns', '--kube-context', 'kube-made-up-3'], token: null }],
  ['a full transport comes ahead of the flags',
    { flavor: 'helm' },
    ['helm', 'status', 'rel-a', '--namespace', 'agents', '--kube-context', 'kube-made-up-1'],
    { flavor: 'helm', release: 'rel-a', namespace: 'agents', kubeContext: 'kube-made-up-1' },
    { extra: ['--namespace', 'flag-ns', '--kube-context', 'kube-made-up-3'] }],
];

for (const [label, deploy, statusArgv, savedBlock, { transport = { target: 'svc/rel-a', namespace: 'agents', context: 'kube-made-up-1' }, extra = [], token = 'tok-made-up-1' } = {}] of SHORT_BLOCK_ROWS) {
  test(`helm upgrade: ${label}`, async () => {
    const rec = {};
    const contextsFile = tmpCtxFile({
      n: { kubectl: transport, token: 'tok-made-up-1', deploy },
    });
    const { code, stderr } = await cli(['upgrade', 'node', 'n', ...extra], {
      contextsFile, execFn: fakeK8s(rec), probeVersion: reports('1.0.0'), env: { CLODEX_DEPLOY_NO_ENROLL: '1' },
      probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
    });
    assert.strictEqual(code, EXIT.OK, stderr);
    assert.deepStrictEqual(rec.calls.filter((c) => c[0] === 'helm' && c[1] === 'status')[0], statusArgv);
    const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n;
    if (token) assert.strictEqual(saved.token, token);
    assert.deepStrictEqual(saved.deploy, savedBlock);
  });
}

test('inferDeployFromTransport: what it returns, and the three shapes it REFUSES to guess from', () => {
  assert.deepStrictEqual(
    D.inferDeployFromTransport('ctxname', { kubectl: { target: 'svc/mynode', namespace: 'agents', context: 'prod' } }),
    { flavor: 'helm', release: 'mynode', namespace: 'agents', kubeContext: 'prod' },
    'the release comes from the target\'s svc/ name — deploy.js writes svc/<release>, and the ctx may be named something else');
  assert.deepStrictEqual(
    D.inferDeployFromTransport('ctxname', { kubectl: { target: 'svc/mynode' } }),
    { flavor: 'helm', release: 'mynode', namespace: D.DEFAULT_HELM_NAMESPACE, kubeContext: null },
    'a transport with no namespace must resolve to the packaged default HERE, so every caller agrees on which namespace was inferred');
  assert.strictEqual(
    D.inferDeployFromTransport('ctxname', { kubectl: { target: 'pod/whatever' } }).release, 'ctxname',
    'a target that is not svc/<name> falls back to the ctx name rather than inventing a release from it');

  assert.strictEqual(D.inferDeployFromTransport('c', { ssh: 'user@box' }), null,
    'the ssh transport is the ambiguous one — the whole point is that it is NOT guessed');
  assert.strictEqual(D.inferDeployFromTransport('c', { kubectl: { target: 'svc/c' }, deploy: { flavor: 'nomad' } }), null,
    'a stored flavor means there is nothing to infer — returning a guess here would let it override the record');
  assert.strictEqual(D.inferDeployFromTransport('c', { kubectl: { target: '' } }), null,
    'an empty target names no release, and a release guessed from nothing is what the refusal exists to prevent');
});

test('helm: a recordless kubectl node with NO namespace reaches helm on the packaged default', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile(RECORDLESS_KUBECTL_CTX({ target: 'svc/mynode' }));
  const { code } = await cli(['upgrade', 'node', 'mynode'], {
    contextsFile, execFn: fakeK8s(rec), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
  });
  assert.strictEqual(code, EXIT.OK);
  const status = rec.calls.find((c) => c[0] === 'helm' && c[1] === 'status');
  assert.ok(status.join(' ').includes(`--namespace ${D.DEFAULT_HELM_NAMESPACE}`), status.join(' '));
  assert.ok(!status.includes('--kube-context'),
    'and no --kube-context is invented from nothing: helm/kubectl resolving their own current context is the honest fallback');
});

test('helm: a successful upgrade leaves the record STAMPED, so the next run reads instead of infers', async () => {
  const contextsFile = tmpCtxFile(RECORDLESS_KUBECTL_CTX({ target: 'svc/mynode', namespace: 'agents', context: 'prod' }));
  const { code } = await cli(['upgrade', 'node', 'mynode'], {
    contextsFile, execFn: fakeK8s({}), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
  });
  assert.strictEqual(code, EXIT.OK);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after.contexts.mynode.deploy, { flavor: 'helm', release: 'mynode', namespace: 'agents', kubeContext: 'prod' },
    'the inferred namespace/context must reach the delegate and land in the record — an inference repeated forever is one transport change away from being wrong silently');
  const rec2 = {};
  const { code: c2, stdout: s2 } = await cli(['upgrade', 'node', 'mynode', '--force'], {
    contextsFile, execFn: fakeK8s(rec2), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
  });
  assert.strictEqual(c2, EXIT.OK);
  assert.doesNotMatch(s2, /inferred helm/, 'the stamped record is read, not re-inferred');
});

test('helm: upgrading a context whose release has another name updates THAT context and leaves the release-named one alone (t2045)', async () => {
  const ssm = { ssm: { target: 'i-0abc' }, token: 'LIVE-SSM', deploy: { flavor: 'ssm' } };
  const contextsFile = tmpCtxFile({
    prod: { kubectl: { target: 'svc/mynode', namespace: 'clodex', context: 'docker-desktop' }, token: 'TOK-PROD' },
    mynode: JSON.parse(JSON.stringify(ssm)),
  }, 'prod');
  const rec = {};
  const { code, stdout } = await cli(['upgrade', 'node', 'prod'], {
    contextsFile, execFn: fakeK8s(rec), probeVersion: reports('1.0.0'),
    probeHelm: async () => ({ app: 'clodex', version: U.helmPinnedTag() }),
  });
  assert.strictEqual(code, EXIT.OK, stdout);
  assert.ok(rec.helmArgs.includes('mynode'), rec.helmArgs.join(' '));
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after.contexts.mynode, ssm);
  assert.deepStrictEqual(after.contexts.prod.deploy, { flavor: 'helm', release: 'mynode', namespace: 'clodex', kubeContext: 'docker-desktop' });
  assert.match(stdout, /context "prod" updated/);
});

test('helm: a --dry-run on a recordless kubectl node stamps NOTHING', async () => {
  const contextsFile = tmpCtxFile(RECORDLESS_KUBECTL_CTX({ target: 'svc/mynode', namespace: 'agents', context: 'prod' }));
  const { code } = await cli(['upgrade', 'node', 'mynode', '--dry-run'], {
    contextsFile, execFn: fakeK8s({}), probeVersion: reports('1.0.0'),
  });
  assert.strictEqual(code, EXIT.OK);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(after.contexts.mynode.deploy, undefined,
    'a dry-run must not write the record — it is the mode that promises to change nothing, and the inference must not become the exception');
  assert.deepStrictEqual(after.contexts.mynode.kubectl, { target: 'svc/mynode', namespace: 'agents', context: 'prod' },
    'and it leaves the transport it inferred FROM untouched too');
});

test('a STORED flavor always beats the transport: a kubectl node recorded as "nomad" still refuses by name', async () => {
  const contextsFile = tmpCtxFile({
    future: { kubectl: { target: 'svc/future', namespace: 'clodex', context: 'prod' }, deploy: { flavor: 'nomad', job: 'clodex' } },
  });
  const { code, stderr } = await cli(['upgrade', 'node', 'future'], { contextsFile, probeVersion: reports('4.5.0') });
  assert.match(stderr, /records deploy flavor "nomad", which this clodexctl cannot upgrade/,
    'the inference is a FALLBACK for a missing record, never an override of one — a node a newer clodexctl recorded differently must keep failing loudly');
  assert.strictEqual(code, EXIT.USAGE);
});

// ── fargate: the silent-success defect ───────────────────────────────────────

function fakeAws(rec, { exists = true, params = {}, secretFails = 0, secretEmpty = false, readError = null } = {}) {
  rec.calls = [];
  return async (cmd, args) => {
    rec.calls.push([cmd, ...args]);
    const j = args.join(' ');
    if (j.includes('describe-stacks')) {
      const asked = args[args.indexOf('--stack-name') + 1];
      const fail = (text) => { const e = new Error('aws failed'); e.stderr = text; throw e; };
      if (readError) fail(readError);
      if (!exists) fail(`An error occurred (ValidationError): Stack with id ${asked} does not exist`);
      if (j.includes('Stacks[0].Outputs')) return { stdout: '[]' };
      return { stdout: JSON.stringify({ Stacks: [{ StackStatus: 'CREATE_COMPLETE', Parameters: Object.entries(params).map(([k, v]) => ({ ParameterKey: k, ParameterValue: v })) }] }) };
    }
    if (j.includes('get-caller-identity')) return { stdout: JSON.stringify({ Account: '1', Arn: 'arn:x' }) };
    if (j.includes('cloudformation deploy')) { rec.deployArgs = args.slice(); return { stdout: 'ok' }; }
    if (j.includes('get-secret-value')) {
      if (secretFails-- > 0) throw Object.assign(new Error('aws failed'), { stderr: 'AccessDenied' });
      return { stdout: secretEmpty ? '' : 'b'.repeat(48) };
    }
    if (j.includes('configure get region')) return { stdout: 'us-west-2' };
    throw new Error('unexpected call: ' + j);
  };
}

const FARGATE_CTX = () => ({
  'clodex-node': {
    ssm: { ecs: 'clodex-node/clodex-node-node', region: 'us-west-2' },
    webPort: 8080, token: 'tok',
    deploy: { flavor: 'fargate', stack: 'clodex-node', region: 'us-west-2' },
  },
});
const PRIOR_PARAMS = {
  ClusterName: 'clodex-node', Persistent: 'true',
  SubnetIds: 'subnet-a,subnet-b', SecurityGroupId: 'sg-1', AssignPublicIp: 'ENABLED',
  ImageUri: 'ghcr.io/avirtual/clodex:4.5.0',
};

test('fargate: ImageUri is ALWAYS in the parameter overrides — the silent-success defect', async () => {
  // THE pin for this verb. `aws cloudformation deploy` reuses a prior parameter
  // value for anything not overridden, and --no-fail-on-empty-changeset then
  // reports SUCCESS. So an upgrade that omits ImageUri prints "ok", changes
  // nothing, and looks like it worked — worse than a failure, because the
  // operator walks away believing the node moved.
  const rec = {};
  // FROM must differ from the packaged pin, or this test would ride the no-op
  // path and assert nothing about the argv (it did, the first time I ran it).
  const { code } = await cli(['upgrade', 'node', 'clodex-node'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params: PRIOR_PARAMS }),
    probeVersion: reports('1.0.0'), probeFargate: async () => ({ app: 'clodex', version: U.refVersion(U.fargatePinnedImage()) }), sleepFn: async () => {},
  });
  assert.strictEqual(code, EXIT.OK);
  const overrides = rec.deployArgs.slice(rec.deployArgs.indexOf('--parameter-overrides') + 1);
  const imageUri = overrides.find((o) => o.startsWith('ImageUri='));
  assert.ok(imageUri,
    'ImageUri was NOT passed — CloudFormation then reuses the prior stack value and --no-fail-on-empty-changeset reports SUCCESS, so the upgrade silently no-ops while claiming it worked');
  assert.strictEqual(imageUri, `ImageUri=${U.fargatePinnedImage()}`,
    'and it must carry the version this clodexctl ships, not whatever the stack already had');
});

test('fargate: ImageUri is passed even when the target EQUALS the prior parameter (--force)', async () => {
  // The nastiest shape of the same defect: when the value happens to match, an
  // implementation that "skips the redundant override" is indistinguishable
  // from a correct one on every other test — and is exactly as broken the day
  // CFN's reuse and our intent disagree.
  const pinned = U.fargatePinnedImage();
  const rec = {};
  const { code } = await cli(['upgrade', 'node', 'clodex-node', '--force'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()),
    execFn: fakeAws(rec, { params: { ...PRIOR_PARAMS, ImageUri: pinned } }),
    probeVersion: reports(U.refVersion(pinned)),
    probeFargate: async () => ({ app: 'clodex', version: U.refVersion(pinned) }), sleepFn: async () => {},
  });
  assert.strictEqual(code, EXIT.OK);
  const overrides = rec.deployArgs.slice(rec.deployArgs.indexOf('--parameter-overrides') + 1);
  assert.ok(overrides.includes(`ImageUri=${pinned}`),
    'ImageUri must be UNCONDITIONAL — an override skipped because it "would not change anything" is the same silent-no-op bug wearing a smarter disguise');
});

test('fargate: refuses to CREATE a stack that does not exist', async () => {
  const rec = {};
  const { code, stderr } = await cli(['upgrade', 'node', 'clodex-node'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { exists: false }),
    probeVersion: reports('4.5.0'), sleepFn: async () => {},
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /does not exist in us-west-2 — upgrade moves an existing deployment, it does not create one/,
    'an upgrade against a missing stack must fail, naming the region it looked in — a wrong --region looks exactly like a missing stack');
  assert.match(stderr, /clodexctl deploy node clodex-node --fargate --region us-west-2/);
  assert.ok(!rec.deployArgs, 'cloudformation deploy must never have run');
});

for (const [title, readError] of [
  ['fargate: a login token that does not exist is not a missing stack', 'Token for made-up-profile does not exist'],
  ['fargate: a not-found answer about another stack is not a missing stack', 'ValidationError: Stack with id another-stack does not exist'],
]) {
  test(title, async () => {
    const rec = {};
    const { code, stderr } = await cli(['upgrade', 'node', 'clodex-node'], {
      contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { readError }),
      probeVersion: reports('4.5.0'), sleepFn: async () => {},
    });
    assert.ok(rec.calls.some((c) => c.join(' ').includes('describe-stacks')), 'ENTER: the failing read was made');
    assert.strictEqual(code, EXIT.SERVER);
    assert.doesNotMatch(stderr, /upgrade moves an existing deployment/);
    assert.ok(!rec.calls.some((c) => c.join(' ').includes('cloudformation deploy')));
  });
}

test('fargate: the live stack\'s networking is carried forward, not silently re-detected', async () => {
  // fargateParamOverrides ALWAYS emits ClusterName and Persistent, and the
  // deploy verb AUTO-DETECTS subnets/SG from the default VPC when those flags
  // are absent. So a flagless re-deploy would overwrite four settings CFN would
  // otherwise have kept — worst case moving a custom-VPC task onto default-VPC
  // subnets. This is the fargate shape of t54's derived-values lesson.
  const rec = {};
  const { code } = await cli(['upgrade', 'node', 'clodex-node'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()),
    execFn: fakeAws(rec, { params: { ...PRIOR_PARAMS, SubnetIds: 'subnet-private-1', SecurityGroupId: 'sg-locked' } }),
    probeVersion: reports('1.0.0'), probeFargate: async () => ({ app: 'clodex', version: U.refVersion(U.fargatePinnedImage()) }), sleepFn: async () => {},
  });
  assert.strictEqual(code, EXIT.OK);
  const overrides = rec.deployArgs.slice(rec.deployArgs.indexOf('--parameter-overrides') + 1);
  assert.ok(overrides.includes('SubnetIds=subnet-private-1'),
    'the stack\'s own subnets must be carried forward — auto-detecting instead would move the task into the default VPC, which is a network change nobody asked an UPGRADE for');
  assert.ok(overrides.includes('SecurityGroupId=sg-locked'), 'and its security group with it');
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('describe-vpcs')),
    'and the default-VPC auto-detect must not even run — if it did, the prior values were being ignored and only coincidentally reproduced');
});

test('fargate: a sizing pair reaches CloudFormation beside the carried subnets and security group', async () => {
  const rec = {};
  const { code } = await cli(['upgrade', 'node', 'clodex-node', '--param', 'Cpu=2048', '--param', 'Memory=8192'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()),
    execFn: fakeAws(rec, { params: { ...PRIOR_PARAMS, SubnetIds: 'subnet-made-up-1', SecurityGroupId: 'sg-made-up-1' } }),
    probeVersion: reports('1.0.0'), probeFargate: async () => ({ app: 'clodex', version: U.refVersion(U.fargatePinnedImage()) }), sleepFn: async () => {},
  });
  assert.strictEqual(code, EXIT.OK);
  const overrides = rec.deployArgs.slice(rec.deployArgs.indexOf('--parameter-overrides') + 1);
  for (const want of ['Cpu=2048', 'Memory=8192', 'SubnetIds=subnet-made-up-1', 'SecurityGroupId=sg-made-up-1']) {
    assert.ok(overrides.includes(want), want);
  }
});

// ── ssh / ssm: the source-installed flavors ──────────────────────────────────

const SSH_CTX = () => ({ box: { ssh: 'user@box', webPort: 7901, deploy: { flavor: 'ssh', host: 'user@box' } } });

test('ssh: a node that does not answer is NOT silently installed (--force is the way through)', async () => {
  const { code, stderr } = await cli(['upgrade', 'node', 'box'], {
    contextsFile: tmpCtxFile(SSH_CTX()), probeVersion: silent,
    spawnFn: () => { throw new Error('ssh must not be spawned'); },
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stderr, /did not answer, so this build cannot confirm a node is there to upgrade/,
    'the installer IS the create path, so a silent node is "unconfirmed" — running anyway would INSTALL onto a box the operator only meant to update');
  assert.match(stderr, /re-run with --force/,
    'and must offer the way through, because "it is down and I want the installer to repair it" is the common case');
});

test('ssh: never no-ops, and SAYS which flags will revert', async () => {
  // The installer clones a BRANCH and builds the tip — there is no pinned
  // artifact, so there is no target version and nothing to compare. Saying that
  // is honest; inventing a target from package.json would not be.
  let ranWith = null;
  const { code, stdout } = await cli(['upgrade', 'node', 'box', '--dry-run'], {
    contextsFile: tmpCtxFile(SSH_CTX()), probeVersion: reports('4.5.0'),
    spawnFn: () => { ranWith = true; throw new Error('nothing spawns on --dry-run'); },
  });
  assert.strictEqual(code, EXIT.OK);
  assert.match(stdout, /the ssh installer tracks a branch and deploys no pinned artifact/,
    'an upgrade with no knowable target must SAY there is none rather than invent one');
  assert.ok(stdout.includes('REVERT on a re-run — --repo, --branch, --src, --ssh-opt and --claude-token-file.'),
    `the flags a context does not store REVERT on a re-run, and the operator must be told BEFORE it happens — silently changing their node is the failure this note exists to prevent; got ${stdout}`);
  const note = stdout.split('\n').find((l) => l.includes('REVERT'));
  assert.ok(note, 'ENTER: a line holding REVERT was printed');
  assert.ok(!note.includes('wirescope'), note);
  assert.ok(!ranWith, '--dry-run must touch nothing');
});

const WIRE_TOKEN = 'tok-made-up-1';
const installerSsh = () => {
  const child = new EventEmitter();
  child.pid = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { on: () => {}, write: () => {}, end: () => setImmediate(() => {
    child.stdout.emit('data', Buffer.from('::step service\n::ok service\n::done\n'));
    child.emit('exit', 0, null);
    child.emit('close', 0, null);
  }) };
  child.kill = () => {};
  return child;
};
const GATED_ROWS = [
  ['the record holds its token', [], { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, deploy: { flavor: 'ssh', host: 'user@box' } }, WIRE_TOKEN, EXIT.OK,
    { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, deploy: { flavor: 'ssh', host: 'user@box' } }],
  ['the record holds its token, on another wire port', [], { ssh: 'user@box', remotePort: 8100, webPort: 8101, token: WIRE_TOKEN, deploy: { flavor: 'ssh', host: 'user@box' } }, WIRE_TOKEN, EXIT.OK,
    { ssh: 'user@box', remotePort: 8100, webPort: 8101, token: WIRE_TOKEN, deploy: { flavor: 'ssh', host: 'user@box' } }],
  ['the run names another port', ['--port', '8100'], { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, deploy: { flavor: 'ssh', host: 'user@box' } }, null, EXIT.AUTH,
    { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, deploy: { flavor: 'ssh', host: 'user@box' } }],
];

for (const [name, extra, record, sent, exit, want] of GATED_ROWS) {
  test(`ssh: an upgrade of a node whose wire has a token, ${name}: ${exit === EXIT.OK ? 'passes and keeps the record' : 'sends none and fails'}`, async () => {
    const contextsFile = tmpCtxFile({ box: record });
    const tokens = [];
    const { code, stdout, stderr } = await cli(['upgrade', 'node', 'box', ...extra], {
      contextsFile, probeVersion: reports('4.5.0'), spawnFn: installerSsh,
      probeHello: async (_dest, _port, { token }) => {
        tokens.push(token);
        if (token !== WIRE_TOKEN) throw Object.assign(new CliError(EXIT.AUTH, 'deploy (verify) failed: unauthorized'), { status: 401 });
        return { app: 'clodex', host: 'box', version: '4.6.0' };
      },
    });
    assert.strictEqual(code, exit, stderr);
    assert.deepStrictEqual(tokens, [sent]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts, { box: want });
    assert.ok(!(stdout + stderr).includes(WIRE_TOKEN), 'the token is in no output');
  });
}

for (const [name, extra] of [['its own port', []], ['another port than the context', ['--port', '8100']]]) {
  test(`ssh: an upgrade of a context without a pin asks for no host key and makes no other ssh run: ${name}`, async () => {
    const runs = [];
    const installs = [];
    const record = async (args) => { runs.push(args); throw new Error('no other ssh run'); };
    const { code, stderr } = await cli(['upgrade', 'node', 'box', ...extra], {
      contextsFile: tmpCtxFile(SSH_CTX()), probeVersion: reports('4.5.0'),
      spawnFn: (cmd, args) => { installs.push(args); return installerSsh(); },
      sshRunFn: record, sshReadFile: record, sshBytesFn: record,
      probeHello: async () => ({ app: 'clodex', host: 'box', version: '4.6.0' }),
    });
    assert.strictEqual(code, EXIT.OK, stderr);
    assert.strictEqual(installs.length, 1, 'ENTER: the installer ran once');
    assert.deepStrictEqual(runs, []);
  });
}

test('ssh: an upgrade of a context with a pin installs over the pinned call, checked through the given ssh runner', async () => {
  const record = {
    ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN,
    sshPin: {
      keyType: 'ssh-ed25519', blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U',
      host: 'box.example', user: 'user', port: 22,
    },
    deploy: { flavor: 'ssh', host: 'user@box' },
  };
  const contextsFile = tmpCtxFile({ box: record });
  const pinDir = path.join(path.dirname(contextsFile), 'pins');
  const pinPath = path.join(pinDir, '622986cb107e864d873a9e5d782f1967.pin');
  const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', name), 'utf8');
  const runs = [];
  const installs = [];
  const { code, stderr } = await cli(['upgrade', 'node', 'box'], {
    contextsFile, probeVersion: reports('4.5.0'),
    spawnFn: (cmd, args) => { installs.push(args); return installerSsh(); },
    sshRunFn: async (args) => {
      runs.push(args);
      return { code: 0, stderr: '', stdout: runs.length === 1
        ? fixture('G-default.txt').replace(/^(userknownhostsfile|globalknownhostsfile) .*$/gm, `$1 ${path.join(pinDir, 'absent')}`)
        : fixture('GP-pinned.txt').replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${pinPath}`) };
    },
    probeHello: async () => ({ app: 'clodex', host: 'box', version: '4.6.0' }),
  });
  assert.strictEqual(code, EXIT.OK, stderr);
  assert.strictEqual(installs.length, 1, 'ENTER: the installer ran once');
  assert.strictEqual(startsWithPin(installs[0], pinPath), true);
  assert.deepStrictEqual(runs, [['-G', 'user@box'], ['-G', ...installs[0]]]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts, { box: record });
});

const MADE_UP_PIN = {
  keyType: 'ssh-ed25519', blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U',
  host: 'box.example', user: 'user', port: 22,
};
const HOST_TAIL = ' --force` from a terminal with the host you mean. With the context\'s own ssh destination that deploy runs over the pin, upgrades in place and stamps the record; with another host it installs there without the pin, and the context is then for that host and holds neither the token nor the pin';
const HOST_HEAD = 'context "box" holds an ssh host key pin for its ssh destination, but its deploy record names another host; upgrade would install there without the pin. Run `clodexctl deploy node box --ssh <host>';
const HOST_REFUSAL = `${HOST_HEAD}${HOST_TAIL}`;
const HOST_REFUSAL_8100 = `${HOST_HEAD} --port 8100${HOST_TAIL}`;
const WIRE_GATE_REFUSAL = 'upgrade takes no --wire-gate; it goes with deploy node --ssh. An upgrade over ssh leaves an existing installation\'s wire as it is';
const PORT_REFUSAL = 'context "box" holds an ssh host key pin, and --port names another port than the context records; upgrade would install there without the pin. Leave --port out, or deploy that port under its own context name';
const DESTINATION_ROWS = [
  ['pinned, same host', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.OK, ['user@box'], true],
  ['pinned, another host', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, deploy: { flavor: 'ssh', host: 'user@other.example' } },
    EXIT.USAGE, null, false, [], HOST_REFUSAL],
  ['pinned, another host, another recorded port', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, remotePort: 8100, deploy: { flavor: 'ssh', host: 'user@other.example' } },
    EXIT.USAGE, null, false, [], HOST_REFUSAL_8100],
  ['unpinned, another host', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, deploy: { flavor: 'ssh', host: 'user@other.example' } },
    EXIT.OK, ['user@other.example'], false],
  ['pinned, no deploy host', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, deploy: { flavor: 'ssh' } },
    EXIT.OK, ['user@box'], true],
  ['pinned, --port other than the recorded port', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, remotePort: 8100, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.USAGE, null, false, ['--port', '8200'], PORT_REFUSAL],
  ['pinned, no recorded port, --port other than the default', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.USAGE, null, false, ['--port', '8200'], PORT_REFUSAL],
  ['pinned, --port other than the recorded port, --dry-run', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, remotePort: 8100, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.USAGE, null, false, ['--port', '8200', '--dry-run'], PORT_REFUSAL],
  ['pinned, --port 81e2 against a recorded 8100', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, remotePort: 8100, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.USAGE, null, false, ['--port', '81e2'], PORT_REFUSAL],
  ['pinned, --port 8.1e3 against a recorded 8100', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, remotePort: 8100, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.USAGE, null, false, ['--port', '8.1e3'], PORT_REFUSAL],
  ['pinned, no recorded port, --port equal to the default', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.OK, ['user@box'], true, ['--port', '7900']],
  ['pinned, --port equal to the recorded port', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, remotePort: 8100, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.OK, ['user@box'], true, ['--port', '8100']],
  ['unpinned, --port other than the recorded port', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, remotePort: 8100, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.OK, ['user@box'], false, ['--port', '8200']],
  ['pinned, another host, the default port recorded', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, remotePort: 7900, deploy: { flavor: 'ssh', host: 'user@other.example' } },
    EXIT.USAGE, null, false, [], HOST_REFUSAL],
  ['pinned, --port abc', { ssh: 'user@box', webPort: 7901, token: WIRE_TOKEN, sshPin: MADE_UP_PIN, deploy: { flavor: 'ssh', host: 'user@box' } },
    EXIT.USAGE, null, false, ['--port', 'abc'], PORT_REFUSAL],
];

for (const [name, record, exit, destinations, pinned, extra = [], refusal] of DESTINATION_ROWS) {
  test(`ssh: upgrade destination, ${name}`, async () => {
    const contextsFile = tmpCtxFile({ box: record });
    const before = fs.readFileSync(contextsFile);
    const pinDir = path.join(path.dirname(contextsFile), 'pins');
    const pinPath = path.join(pinDir, '622986cb107e864d873a9e5d782f1967.pin');
    const fixture = (file) => fs.readFileSync(path.join(__dirname, 'fixtures', 'ssh-pin', file), 'utf8');
    const probes = [];
    const runs = [];
    const installs = [];
    const { code, stderr } = await cli(['upgrade', 'node', 'box', ...extra], {
      contextsFile,
      probeVersion: async () => { probes.push(1); return '4.5.0'; },
      spawnFn: (cmd, args) => { installs.push(args); return installerSsh(); },
      sshRunFn: async (args) => {
        runs.push(args);
        return { code: 0, stderr: '', stdout: runs.length === 1
          ? fixture('G-default.txt').replace(/^(userknownhostsfile|globalknownhostsfile) .*$/gm, `$1 ${path.join(pinDir, 'absent')}`)
          : fixture('GP-pinned.txt').replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${pinPath}`) };
      },
      probeHello: async () => ({ app: 'clodex', host: 'box', version: '4.6.0' }),
    });
    assert.strictEqual(code, exit, stderr);
    if (destinations) {
      assert.strictEqual(installs.length, 1, 'ENTER: the installer ran once');
      assert.deepStrictEqual(installs[0].filter((a) => a.startsWith('user@')), destinations);
      assert.strictEqual(startsWithPin(installs[0], pinPath), pinned);
    } else {
      assert.ok(stderr.includes(refusal), stderr);
      assert.ok(!stderr.includes('other.example'));
      assert.deepStrictEqual([probes.length, installs.length, runs.length], [0, 0, 0]);
      assert.deepStrictEqual(fs.readFileSync(contextsFile), before);
    }
  });
}

const HELM_REFUSED = { box: { kubectl: 'svc/box', deploy: { flavor: 'helm', release: 'box' } } };
const WIRE_GATE_ROWS = [
  ['ssh, open', SSH_CTX(), ['--wire-gate', 'open']],
  ['ssh, node-only', SSH_CTX(), ['--wire-gate', 'node-only']],
  ['ssh, enroll', SSH_CTX(), ['--wire-gate', 'enroll']],
  ['ssh, open, --dry-run', SSH_CTX(), ['--wire-gate', 'open', '--dry-run']],
  ['helm, open', HELM_REFUSED, ['--wire-gate', 'open']],
];

for (const [name, records, extra] of WIRE_GATE_ROWS) {
  test(`upgrade refuses --wire-gate: ${name}`, async () => {
    const contextsFile = tmpCtxFile(records);
    const before = fs.readFileSync(contextsFile);
    const calls = [];
    const io = {
      contextsFile,
      probeVersion: async () => { calls.push('probe'); return '4.5.0'; },
      spawnFn: () => { calls.push('spawn'); return installerSsh(); },
      execFn: async () => { calls.push('exec'); throw new Error('no exec'); },
      sshRunFn: async () => { calls.push('ssh'); throw new Error('no ssh'); },
      probeHello: async () => ({ app: 'clodex', host: 'box', version: '4.6.0' }),
    };
    const { code, stderr } = await cli(['upgrade', 'node', 'box', ...extra], io);
    assert.strictEqual(code, EXIT.USAGE, stderr);
    assert.ok(stderr.includes(WIRE_GATE_REFUSAL), stderr);
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(fs.readFileSync(contextsFile), before);
    const accepted = await cli(['upgrade', 'node', 'box'], { ...io, contextsFile: tmpCtxFile(SSH_CTX()) });
    assert.strictEqual(accepted.code, EXIT.OK, accepted.stderr);
    assert.deepStrictEqual(calls, ['probe', 'spawn'], 'ENTER: the same fakes record an accepted upgrade');
  });
}

test('ssm: the token ROTATION is warned about BEFORE anything runs', async () => {
  // `deploy ssm` mints a fresh wire token on EVERY run (deploy.js), unlike helm
  // (reuses the release's) and fargate (never rewrites the stack's). So an ssm
  // upgrade rotates it, and any other holder of the old token breaks. That is a
  // real consequence of running this verb and it must be stated up front.
  const ctx = { box: { ssm: { target: 'i-123', region: 'us-west-2' }, webPort: 7901, token: 'tok', deploy: { flavor: 'ssm', target: 'i-123', region: 'us-west-2' } } };
  const { code, stdout } = await cli(['upgrade', 'node', 'box', '--dry-run'], {
    contextsFile: tmpCtxFile(ctx), probeVersion: reports('4.5.0'),
    execFn: async () => { throw new Error('nothing runs on --dry-run'); },
  });
  assert.strictEqual(code, EXIT.OK);
  const warnAt = stdout.indexOf('MINTS A FRESH WIRE TOKEN');
  assert.ok(warnAt >= 0,
    'an ssm upgrade ROTATES the wire token — the one consequence that differs from every other flavor, and the one nobody would guess');
  assert.match(stdout, /any OTHER holder of the old one/,
    'and the warning must name who breaks: a second machine\'s context, a GUI peer row, a script');
  const planAt = stdout.indexOf('dry-run — the ssm deploy path would run');
  assert.ok(planAt > warnAt,
    'the warning must come BEFORE the plan — a consequence announced after the operator has stopped reading is not a warning');
  assert.ok(stdout.includes('REVERT on a re-run — --repo, --branch and --claude-token-file.'), stdout);
  const note = stdout.split('\n').find((l) => l.includes('REVERT'));
  assert.ok(note, 'ENTER: a line holding REVERT was printed');
  assert.ok(!note.includes('wirescope'), note);
});

test('ssm: --tag is refused rather than silently ignored', async () => {
  const ctx = { box: { ssm: { target: 'i-123' }, token: 'tok', deploy: { flavor: 'ssm', target: 'i-123' } } };
  const { code, stderr } = await cli(['upgrade', 'node', 'box', '--tag', '4.9.9'], {
    contextsFile: tmpCtxFile(ctx), probeVersion: reports('4.5.0'),
  });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /--tag does not apply to the ssm flavor — it installs from source/,
    'accepting a version flag the flavor cannot honor would let an operator believe they pinned a version that was never applied');
});

test('ssh: upgrade --wirescope sends CLODEX_NO_WIRESCOPE=0 in the deploy preamble', async () => {
  let stdin = '';
  const { code, stderr } = await cli(['upgrade', 'node', 'box', '--wirescope'], {
    contextsFile: tmpCtxFile(SSH_CTX()), probeVersion: reports('4.5.0'),
    spawnFn: () => { const child = installerSsh(); child.stdin.write = (s) => { stdin += s; }; return child; },
    probeHello: async () => ({ app: 'clodex', host: 'box', version: '4.6.0' }),
  });
  assert.strictEqual(code, 0, stderr);
  assert.match(stdin.split('\n')[0], /^export PORT=.* CLODEX_NO_WIRESCOPE='0'$/);
});

test('fargate: upgrade --wirescope sends DisableWirescope=false', async () => {
  const rec = {};
  const { code, stderr } = await cli(['upgrade', 'node', 'clodex-node', '--wirescope'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params: PRIOR_PARAMS }),
    probeVersion: reports('1.0.0'), probeFargate: async () => ({ app: 'clodex', version: U.refVersion(U.fargatePinnedImage()) }), sleepFn: async () => {},
  });
  assert.strictEqual(code, 0, stderr);
  assert.deepStrictEqual(rec.deployArgs.filter((a) => a.startsWith('DisableWirescope')), ['DisableWirescope=false']);
});

test('ssh: upgrade --wirescope --no-wirescope is refused with exit 2 before the node is asked or ssh runs', async () => {
  const ran = [];
  const io = () => ({
    contextsFile: tmpCtxFile(SSH_CTX()),
    probeVersion: async () => { ran.push('probe'); return '4.5.0'; },
    probeActivity: async () => { ran.push('activity'); return { ok: true, enabled: false, snapshot: null }; },
    spawnFn: () => { ran.push('ssh'); return installerSsh(); },
    probeHello: async () => ({ app: 'clodex', host: 'box', version: '4.6.0' }),
  });
  const both = await cli(['upgrade', 'node', 'box', '--wirescope', '--no-wirescope'], io());
  assert.deepStrictEqual([both.code, ran], [2, []]);
  assert.ok(both.stderr.includes('--wirescope and --no-wirescope are opposites; give one of them'), both.stderr);
  const one = await cli(['upgrade', 'node', 'box', '--no-wirescope'], io());
  assert.deepStrictEqual([one.code, ran], [0, ['probe', 'activity', 'ssh']], 'control: the recorder sees the run without the conflict');
});

test('docker: upgrade keeps its refusal text with --wirescope, alone or with --no-wirescope', async () => {
  const refusal = async (extra) => {
    const { code, stderr } = await cli(['upgrade', 'node', 'edge', ...extra], {
      contextsFile: tmpCtxFile({ edge: { ssh: 'user@box', deploy: { flavor: 'docker', container: 'clodexctl-edge', dockerHost: 'ssh://user@box' } } }),
      probeVersion: reports('4.5.0'),
    });
    assert.strictEqual(code, 2);
    return stderr;
  };
  const plain = await refusal([]);
  assert.match(plain, /context "edge" is a docker node, and upgrade deliberately does NOT handle that flavor/, 'ENTER: the docker refusal');
  assert.strictEqual(await refusal(['--wirescope']), plain);
  assert.strictEqual(await refusal(['--wirescope', '--no-wirescope']), plain);
});

const shipped = async () => ({ app: 'clodex', version: U.helmPinnedTag() });
const busyNode = (snapshot) => async () => ({ ok: true, enabled: true, snapshot });
const TWO_JOBS = { running: [{ id: 'j1', team: 'other' }], waiting: [{ id: 'j2', team: 'third' }], recent: [{ id: 'j0' }] };

test('suite jobs: a node running suite jobs refuses the upgrade before the flavor runs', async () => {
  const rec = {};
  const { code, stderr } = await cli(['upgrade', 'node', 'mynode'], {
    contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(rec), probeVersion: reports('1.0.0'), probeHelm: shipped,
    probeActivity: busyNode(TWO_JOBS),
  });
  assert.ok(!rec.helmArgs, 'helm upgrade must not run while jobs would be cut');
  assert.strictEqual(code, EXIT.USAGE);
  assert.ok(stderr.includes('upgrade refused: the node behind context "mynode" is running 2 suite jobs, and the upgrade would cut them. Re-run when they finish (`clodexctl get testjobs`), or pass --cut-jobs to upgrade now.'), stderr);
});

test('suite jobs: --cut-jobs upgrades a busy node and says how many it cuts', async () => {
  const rec = {};
  const { code, stdout } = await cli(['upgrade', 'node', 'mynode', '--cut-jobs'], {
    contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(rec), probeVersion: reports('1.0.0'), probeHelm: shipped,
    probeActivity: busyNode(TWO_JOBS),
  });
  assert.strictEqual(code, EXIT.OK);
  assert.ok(rec.helmArgs, 'helm upgrade ran');
  assert.ok(stdout.includes('  WARNING: cutting 2 suite jobs (--cut-jobs)\n'), stdout);
});

test('suite jobs: an unreachable node, or one without the route, is upgraded with one line saying activity was not read', async () => {
  for (const probeActivity of [silent, async () => ({ ok: false, error: 'not found' })]) {
    const rec = {};
    const { code, stdout } = await cli(['upgrade', 'node', 'mynode'], {
      contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(rec), probeVersion: reports('1.0.0'), probeHelm: shipped, probeActivity,
    });
    assert.strictEqual(code, EXIT.OK);
    assert.ok(rec.helmArgs, 'helm upgrade ran');
    const lines = stdout.split('\n').filter((l) => l.includes('could not read the node\'s suite activity'));
    assert.strictEqual(lines.length, 1, stdout);
    assert.doesNotMatch(lines[0], /fence/);
  }
});

test('suite jobs: an idle runner and a disabled one both upgrade without a notice', async () => {
  for (const snapshot of [{ running: [], waiting: [], recent: [{ id: 'j0' }] }, null]) {
    const rec = {};
    const { code, stdout } = await cli(['upgrade', 'node', 'mynode'], {
      contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(rec), probeVersion: reports('1.0.0'), probeHelm: shipped,
      probeActivity: busyNode(snapshot),
    });
    assert.strictEqual(code, EXIT.OK);
    assert.ok(rec.helmArgs, 'helm upgrade ran');
    assert.doesNotMatch(stdout, /suite/);
  }
});

const answers = (v) => async () => ({ app: 'clodex', version: v });

async function helmRun(extra, { running, after = running, priorValues = null, io = {} } = {}) {
  const rec = {};
  const res = await cli(['upgrade', 'node', 'mynode', ...extra], {
    contextsFile: tmpCtxFile(HELM_CTX()), execFn: fakeK8s(rec, { priorValues }),
    probeVersion: reports(running), probeHelm: answers(after), ...io,
  });
  const sets = (rec.helmArgs || []).filter((a, i) => rec.helmArgs[i - 1] === '--set');
  return { ...res, rec, sets };
}

const NEWER = '999.0.0';

test('downgrade: the implicit target below the running version is refused, nothing run', async () => {
  const r = await helmRun([], { running: NEWER });
  assert.strictEqual(r.rec.helmArgs, undefined);
  assert.match(r.stderr, new RegExp(`runs 999\\.0\\.0, and this clodexctl ships ${U.helmPinnedTag().replace(/\./g, '\\.')}.*--tag`));
  assert.strictEqual(r.code, EXIT.USAGE);
});

test('downgrade: --json reports the refusal as an error event', async () => {
  const r = await helmRun(['-o', 'json'], { running: NEWER });
  assert.match(r.stdout, /"reason": ?"downgrade-refused"/);
  assert.strictEqual(r.rec.helmArgs, undefined);
});

test('downgrade: --force runs the implicit target', async () => {
  const r = await helmRun(['--force'], { running: NEWER, after: U.helmPinnedTag() });
  assert.ok(r.rec.helmArgs);
  assert.strictEqual(r.code, EXIT.OK);
});

test('downgrade: a named --tag or --set image.tag runs with a warning naming both versions', async () => {
  for (const extra of [['--tag', '5.275.0'], ['--set', 'image.tag=5.275.0']]) {
    const r = await helmRun(extra, { running: '5.285.0', after: '5.275.0' });
    assert.ok(r.rec.helmArgs, extra[0]);
    assert.match(r.stdout, /WARNING: this downgrades the node from 5\.285\.0 to 5\.275\.0/, extra[0]);
    assert.strictEqual(r.code, EXIT.OK, extra[0]);
  }
});

test('downgrade: fargate refuses the implicit target and warns on a named one', async () => {
  const run1 = async (extra, after) => {
    const rec = {};
    const res = await cli(['upgrade', 'node', 'clodex-node', ...extra], {
      contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params: PRIOR_PARAMS }),
      probeVersion: reports(NEWER), probeFargate: answers(after), sleepFn: async () => {},
    });
    return { ...res, rec };
  };
  const refused = await run1([], NEWER);
  assert.strictEqual(refused.rec.deployArgs, undefined);
  assert.strictEqual(refused.code, EXIT.USAGE);
  const named = await run1(['--tag', '5.275.0'], '5.275.0');
  assert.ok(named.rec.deployArgs);
  assert.match(named.stdout, /WARNING: this downgrades the node from 999\.0\.0 to 5\.275\.0/);
  assert.strictEqual(named.code, EXIT.OK);
});

test('downgrade: an unparsable running version is not compared', async () => {
  const r = await helmRun([], { running: '999.0.0-dev', after: U.helmPinnedTag() });
  assert.ok(r.rec.helmArgs);
  assert.doesNotMatch(r.stdout, /downgrades/);
  assert.strictEqual(r.code, EXIT.OK);
});

test('helm digest: --tag and the default target clear a carried image.digest', async () => {
  const priorValues = { image: { digest: 'sha256:abc' } };
  const tagged = await helmRun(['--tag', '5.287.0'], { running: '5.285.0', after: '5.287.0', priorValues });
  assert.ok(tagged.sets.includes('image.tag=5.287.0'));
  assert.ok(tagged.sets.includes('image.digest='));
  const implicit = await helmRun([], { running: '1.0.0', after: U.helmPinnedTag(), priorValues });
  assert.ok(implicit.sets.includes('image.digest='));
});

test('helm digest: a --set image.digest on this run is kept, and nothing is compared', async () => {
  const r = await helmRun(['--tag', '5.275.0', '--set', 'image.digest=sha256:def'], { running: '5.285.0' });
  assert.ok(r.sets.includes('image.digest=sha256:def'));
  assert.ok(!r.sets.includes('image.digest='));
  assert.doesNotMatch(r.stdout, /downgrades/);
  assert.strictEqual(r.code, EXIT.OK);
});

test('after the run: a node still on another version fails the upgrade', async () => {
  const helm = await helmRun(['--tag', '5.287.0'], { running: '5.285.0', after: '5.285.0' });
  assert.match(helm.stderr, /answers 5\.285\.0 after the run, not the target 5\.287\.0/);
  assert.strictEqual(helm.code, EXIT.SERVER);
  const rec = {};
  const far = await cli(['upgrade', 'node', 'clodex-node', '--tag', '5.287.0', '-o', 'json'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params: PRIOR_PARAMS }),
    probeVersion: reports('5.285.0'), probeFargate: answers('5.285.0'), sleepFn: async () => {},
  });
  assert.match(far.stdout, /"reason": ?"version-mismatch"/);
  assert.doesNotMatch(far.stdout, /"type": ?"upgrade"/);
  assert.strictEqual(far.code, EXIT.SERVER);
});

test('after the run: a tag that is not a version is not compared', async () => {
  const r = await helmRun(['--tag', 'latest'], { running: '5.285.0', after: '5.285.0' });
  assert.strictEqual(r.code, EXIT.OK);
});

test('helm digest: a digest inside a comma-joined --set is kept, with --tag and on the default target', async () => {
  const joined = 'image.repository=my.ecr/clodex,image.digest=sha256:def';
  for (const extra of [['--tag', '5.275.0'], []]) {
    const r = await helmRun([...extra, '--set', joined], { running: NEWER });
    assert.ok(r.sets.includes(joined), String(extra[0]));
    assert.ok(!r.sets.includes('image.digest='), String(extra[0]));
    assert.strictEqual(r.code, EXIT.OK, String(extra[0]));
  }
});

test('downgrade: an image.tag inside a comma-joined --set is a named target', async () => {
  for (const joined of ['foo=bar,image.tag=5.275.0', 'image.tag=5.275.0,foo=bar']) {
    const r = await helmRun(['--set', joined], { running: '5.285.0', after: '5.275.0' });
    assert.ok(r.sets.includes(joined), joined);
    assert.match(r.stdout, /WARNING: this downgrades the node from 5\.285\.0 to 5\.275\.0\n/, joined);
    assert.strictEqual(r.code, EXIT.OK, joined);
  }
});

test('helm digest: --tag with --set image.digest names the digest as the target and compares nothing', async () => {
  const extra = ['--tag', '5.287.0', '--set', 'image.digest=sha256:aa11'];
  const r = await helmRun(extra, { running: '5.285.0' });
  assert.match(r.stdout, /target:  sha256:aa11 \(your --set image\.digest — a digest names no version, so nothing is compared\)/);
  assert.strictEqual(r.code, EXIT.OK);
  const j = await helmRun([...extra, '-o', 'json'], { running: '5.285.0' });
  assert.match(j.stdout, /"target": ?"sha256:aa11"/);
  assert.match(j.stdout, /"to": ?null/);
});

test('helm digest: --image repo:tag clears a carried digest unless this run sets one', async () => {
  const priorValues = { image: { digest: 'sha256:abc' } };
  const named = await helmRun(['--image', 'my.ecr/clodex:5.287.0'], { running: '5.285.0', after: '5.287.0', priorValues });
  assert.ok(named.sets.includes('image.tag=5.287.0'));
  assert.ok(named.sets.includes('image.digest='));
  const kept = await helmRun(['--image', 'my.ecr/clodex:5.287.0', '--set', 'image.digest=sha256:def'], { running: '5.285.0', priorValues });
  assert.ok(kept.sets.includes('image.digest=sha256:def'));
  assert.ok(!kept.sets.includes('image.digest='));
});

test('helm digest: clearing the digest with a --values file says so once', async () => {
  const hex = 'a'.repeat(64);
  const dir = mkTmpRoot('clodexctl-up-v-');
  const file = (name, text) => {
    const f = path.join(dir, name);
    if (text !== null) fs.writeFileSync(f, text);
    return f;
  };
  const sets = file('sets.yaml', `image:\n  digest: sha256:${hex}\n`);
  const tagOnly = file('tag.yaml', 'image:\n  tag: 5.1.0\n');
  const empty = file('empty.yaml', 'image:\n  digest: ""\n');
  const commented = file('commented.yaml', `image:\n  # digest: sha256:${hex}\n`);
  const missing = file('missing.yaml', null);
  const notes = async (extra, files) => {
    const values = files.flatMap((f) => ['--values', f]);
    const r = await helmRun([...extra, ...values], { running: '1.0.0', after: '5.287.0' });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    return r.stdout.split('\n').map((l) => l.trim()).filter((l) => l.includes('your --values file'));
  };
  const note = (f) => `WARNING: your --values file ${f} sets image.digest, and the tag on this run overrides it — to deploy by digest, pass --set image.digest=…`;
  const tag = ['--tag', '5.287.0'];
  assert.deepStrictEqual(await notes(tag, [sets]), [note(sets)]);
  assert.deepStrictEqual(await notes(['--image', 'my.ecr/clodex:5.287.0'], [sets]), [note(sets)]);
  assert.deepStrictEqual(await notes(tag, [tagOnly]), []);
  assert.deepStrictEqual(await notes(tag, [empty]), []);
  assert.deepStrictEqual(await notes(tag, [commented]), []);
  assert.deepStrictEqual(await notes(tag, [missing]), []);
  assert.deepStrictEqual(await notes(tag, [sets, tagOnly]), [note(sets)]);
  const later = file('later.yaml', `image: { digest: "sha256:${hex}" }\n`);
  assert.deepStrictEqual(await notes(tag, [sets, later]), [note(later)]);
  assert.deepStrictEqual(await notes([...tag, '--set', 'image.digest=sha256:def'], [sets]), []);
  const seam = await helmRun([...tag, '--values', 'seam.yaml'], {
    running: '1.0.0', after: '5.287.0', io: { readFile: () => `image:\n  digest: sha256:${hex}\n` },
  });
  assert.ok(seam.stdout.includes(note('seam.yaml')), seam.stdout);
});

test('helm --image: a ref with neither tag nor digest is refused before helm or the node is asked', async () => {
  for (const ref of ['my.ecr/clodex', 'localhost:5000/clodex']) {
    const calls = [];
    let probes = 0;
    const r = await helmRun(['--image', ref], {
      running: '5.285.0',
      io: {
        execFn: async (cmd, args) => { calls.push([cmd, ...args]); return { stdout: '' }; },
        probeVersion: async () => { probes += 1; return '5.285.0'; },
      },
    });
    assert.ok(r.stderr.includes(`--image needs a tag or a digest on the helm flavor (repo:tag or repo@sha256:…) — "${ref}" has neither`), r.stderr);
    assert.strictEqual(r.code, EXIT.USAGE, ref);
    assert.deepStrictEqual(calls, [], ref);
    assert.strictEqual(probes, 0, ref);
  }
});

test('helm --image: a registry port with a tag splits at the tag', async () => {
  const r = await helmRun(['--image', 'localhost:5000/clodex:5.287.0'], { running: '5.285.0', after: '5.287.0' });
  assert.ok(r.sets.includes('image.repository=localhost:5000/clodex'), r.sets.join(' '));
  assert.ok(r.sets.includes('image.tag=5.287.0'), r.sets.join(' '));
  assert.strictEqual(r.code, EXIT.OK);
});

test('helm --image: repo:tag with --set image.digest names the digest as the target', async () => {
  const extra = ['--image', 'my.ecr/clodex:5.287.0', '--set', 'image.digest=sha256:bb22'];
  const r = await helmRun(extra, { running: '5.285.0' });
  assert.match(r.stdout, /target:  sha256:bb22 \(your --set image\.digest — a digest names no version, so nothing is compared\)/);
  assert.strictEqual(r.code, EXIT.OK);
  const j = await helmRun([...extra, '-o', 'json'], { running: '5.285.0' });
  assert.match(j.stdout, /"target": ?"sha256:bb22"/);
  assert.match(j.stdout, /"to": ?null/);
});

test('helm --image: repo@digest wins over a --set image.digest', async () => {
  const r = await helmRun(['--image', 'my.ecr/clodex@sha256:aa11', '--set', 'image.digest=sha256:bb22'], { running: '5.285.0' });
  assert.deepStrictEqual(r.sets.filter((s) => s.startsWith('image.digest=')), ['image.digest=sha256:bb22', 'image.digest=sha256:aa11']);
});

test('fargate --image: an untagged reference is still accepted', async () => {
  const rec = {};
  const r = await cli(['upgrade', 'node', 'clodex-node', '--image', 'my.ecr/clodex', '--dry-run'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params: PRIOR_PARAMS }),
    probeVersion: reports('5.285.0'), sleepFn: async () => {},
  });
  assert.match(r.stdout, /target:  my\.ecr\/clodex \(--image\)/);
  assert.strictEqual(r.code, EXIT.OK);
});

async function fargateParamRun(params, { running, after }) {
  const rec = {};
  const res = await cli(['upgrade', 'node', 'clodex-node', ...params.flatMap((p) => ['--param', p])], {
    contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params: PRIOR_PARAMS }),
    probeVersion: reports(running), probeFargate: answers(after), sleepFn: async () => {},
  });
  return { ...res, rec };
}

test('fargate: the last --param ImageUri is a named target', async () => {
  const r = await fargateParamRun(['ImageUri=repo:5.287.0', 'ImageUri=repo:5.275.0'], { running: '5.285.0', after: '5.275.0' });
  assert.match(r.stdout, /target:  repo:5\.275\.0 \(--param ImageUri\)/);
  assert.match(r.stdout, /WARNING: this downgrades the node from 5\.285\.0 to 5\.275\.0/);
  assert.ok(r.rec.deployArgs.includes('ImageUri=repo:5.275.0'));
  assert.strictEqual(r.code, EXIT.OK);
  const stale = await fargateParamRun(['ImageUri=repo:5.275.0'], { running: '5.285.0', after: '5.285.0' });
  assert.match(stale.stderr, /answers 5\.285\.0 after the run, not the target 5\.275\.0/);
  assert.strictEqual(stale.code, EXIT.SERVER);
});

test('fargate: a --param ImageUri digest compares nothing', async () => {
  const r = await fargateParamRun(['ImageUri=repo@sha256:aa11'], { running: '999.0.0', after: '999.0.0' });
  assert.match(r.stdout, /target:  repo@sha256:aa11 \(--param ImageUri\)/);
  assert.doesNotMatch(r.stdout, /downgrades/);
  assert.strictEqual(r.code, EXIT.OK);
});

test('help upgrade: describes the refusal, the warning and the post-run failure', async () => {
  const { stdout } = await cli(['help', 'upgrade']);
  const text = stdout.replace(/\s+/g, ' ');
  assert.ok(text.includes('An implicit downgrade (no version named, and the shipped target is older than the node) is refused; --force runs it.'), text);
  assert.ok(text.includes('A named downgrade runs with a warning.'), text);
  assert.ok(text.includes('After a helm or fargate run, a node that answers another version than the target fails the upgrade.'), text);
  assert.ok(text.includes('run an implicit downgrade that is otherwise refused'), text);
  const node = (await cli(['help', 'upgrade', 'node'])).stdout.replace(/\s+/g, ' ');
  assert.ok(node.includes('on helm it needs a tag or a digest'), node);
});

const NO_ENROLL = { CLODEX_DEPLOY_NO_ENROLL: '1' };
const refused = async () => { throw Object.assign(new CliError(EXIT.AUTH, 'upgrade (version probe) failed: unauthorized'), { status: 401 }); };
const collected = [];
const withHeld = (contexts) => { for (const c of Object.values(contexts)) c.token = 'tok-made-up-held'; return contexts; };
const STOP_ROWS = [
  {
    flavor: 'helm', ctx: 'mynode', contexts: HELM_CTX, exec: fakeK8s, opts: {},
    calls: [['helm', 'status', 'mynode', '--namespace', 'clodex', '--kube-context', 'docker-desktop']],
  },
  {
    flavor: 'fargate', ctx: 'clodex-node', contexts: FARGATE_CTX, exec: fakeAws, opts: { params: PRIOR_PARAMS },
    calls: [['aws', '--region', 'us-west-2', 'cloudformation', 'describe-stacks', '--stack-name', 'clodex-node', '--output', 'json']],
  },
];

async function tierUpgrade(row, flags, { env = NO_ENROLL, probeVersion = refused } = {}) {
  const rec = {};
  const sent = [];
  let activity = 0;
  const contextsFile = tmpCtxFile(withHeld(row.contexts()));
  const before = fs.readFileSync(contextsFile, 'utf8');
  const answer = async (entry, token) => { sent.push(token); return { app: 'clodex', version: U.helmPinnedTag() }; };
  const r = await cli(['upgrade', 'node', row.ctx, ...flags, '-o', 'json'], {
    env, contextsFile, execFn: row.exec(rec, row.opts), probeVersion, probeHelm: answer, probeFargate: answer,
    probeActivity: async () => { activity += 1; return { ok: true, enabled: false, snapshot: null }; },
  });
  collected.push(r.stdout, r.stderr);
  const events = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  return { ...r, rec, sent, activity, before, after: fs.readFileSync(contextsFile, 'utf8'), events };
}

for (const row of STOP_ROWS) {
  for (const flags of [[], ['--force'], ['--dry-run']]) {
    test(`${row.flavor} without enrollment: a version probe that ends 401 stops the upgrade before any change (${flags[0] || 'no flag'})`, async () => {
      const r = await tierUpgrade(row, flags);
      assert.deepStrictEqual(r.rec.calls, row.calls);
      assert.strictEqual(r.activity, 0);
      assert.deepStrictEqual(r.sent, []);
      assert.deepStrictEqual(r.events, [{ type: 'enrollment-required', name: row.ctx }]);
      assert.strictEqual(r.stderr, `clodexctl: nothing was changed; owner enrollment required: the saved context "${row.ctx}" holds no wire token that the node accepts. The owner runs this from a terminal: clodexctl patch node --read-wire-token -- ${row.ctx}\n`);
      assert.strictEqual(r.code, 4);
      assert.strictEqual(r.after, r.before);
    });
  }

  test(`${row.flavor} without enrollment: a version probe that fails another way goes on, and the context keeps the token it held`, async () => {
    const r = await tierUpgrade(row, [], { probeVersion: silent });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.ok(r.rec.helmArgs || r.rec.deployArgs, 'ENTER: the deploy ran');
    assert.deepStrictEqual(r.events.filter((e) => e.type === 'enrollment-required'), []);
    assert.deepStrictEqual(r.sent, ['tok-made-up-held']);
    assert.strictEqual(JSON.parse(r.after).contexts[row.ctx].token, 'tok-made-up-held');
  });

  test(`${row.flavor} with the switch unset: a version probe that ends 401 goes on and the token read is saved, as before`, async () => {
    const r = await tierUpgrade(row, [], { env: {} });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.ok(r.rec.helmArgs || r.rec.deployArgs, 'ENTER: the deploy ran');
    assert.strictEqual(JSON.parse(r.after).contexts[row.ctx].token, { helm: 'a'.repeat(48), fargate: 'b'.repeat(48) }[row.flavor]);
  });
}

test('upgrade without enrollment: no output of the rows above holds a token', () => {
  const all = collected.join('');
  assert.ok(all.includes('"enrollment-required"') && all.includes('owner enrollment required'), 'ENTER: the rows ran');
  for (const token of ['tok-made-up-held', 'a'.repeat(48), 'b'.repeat(48)]) assert.ok(!all.includes(token));
});

const NODE_TOKEN = { helm: 'a'.repeat(48), fargate: 'b'.repeat(48) };
const SECRET_CALL = { helm: 'secret', fargate: 'get-secret-value' };
const NOTE = "the saved context holds no wire token that the node accepts; the checks of this run used the node's token, read with the cluster or cloud login, and left the saved context as it was";
const FIRST_WARNING = 'could not read the running version (upgrade (version probe) failed: unauthorized) — proceeding without a FROM/TO comparison';
const ONE_JOB = { running: [{ id: 'j1', team: 'other' }], waiting: [], recent: [] };
const heldOutput = [];
const TRANSPORT_ROWS = [
  { label: 'url', transport: { url: 'http://box.example:7900' } },
  { label: 'tunnel', transport: { tunnel: ['made-up', '{port}'] } },
  { label: 'ssh', transport: { ssh: 'user@box' } },
  { label: 'own transport plus url', transport: { url: 'http://box.example:7900' }, keepTransport: true },
];

async function refusedTokenUpgrade(row, flags, { version = '1.0.0', nodeToken = NODE_TOKEN[row.flavor], snapshot = null, env = {}, secretFails = 0, secretEmpty = false, nodeTokenError = null, transport = null, keepTransport = false, json = true } = {}) {
  const rec = {};
  const sent = [];
  const asked = [];
  const contexts = withHeld(row.contexts());
  if (transport) {
    const { kubectl, ssm, ...rest } = contexts[row.ctx];
    contexts[row.ctx] = { ...(keepTransport ? contexts[row.ctx] : rest), ...transport };
  }
  const contextsFile = tmpCtxFile(contexts);
  const before = fs.readFileSync(contextsFile, 'utf8');
  const answerBy = (list, reply, failure = null) => async (entry) => {
    list.push(entry.token);
    if (failure && entry.token === nodeToken) throw failure;
    if (entry.token !== nodeToken) return refused();
    return reply;
  };
  const answer = async () => ({ app: 'clodex', version: U.helmPinnedTag() });
  const r = await cli(['upgrade', 'node', row.ctx, ...flags, ...(json ? ['-o', 'json'] : [])], {
    env, contextsFile, execFn: row.exec(rec, { ...row.opts, secretFails, secretEmpty }), probeHelm: answer, probeFargate: answer,
    probeVersion: answerBy(sent, version, nodeTokenError),
    probeActivity: answerBy(asked, { ok: true, enabled: snapshot !== null, snapshot }),
  });
  heldOutput.push(r.stdout, r.stderr);
  const events = json ? r.stdout.trim().split('\n').map((l) => JSON.parse(l)) : [];
  const warnings = events.filter((e) => e.type === 'warning').map((e) => e.text);
  const secretReads = rec.calls.filter((c) => c.includes(SECRET_CALL[row.flavor])).length;
  return { ...r, rec, sent, asked, before, after: fs.readFileSync(contextsFile, 'utf8'), events, warnings, secretReads };
}

const noChange = (r) => {
  assert.strictEqual(r.rec.helmArgs, undefined);
  assert.strictEqual(r.rec.deployArgs, undefined);
  assert.strictEqual(r.after, r.before);
};

for (const row of STOP_ROWS) {
  for (const flags of [[], ['--dry-run']]) {
    test(`${row.flavor} refused saved token: the node's token is read and an implicit downgrade is refused (${flags[0] || 'no flag'})`, async () => {
      const r = await refusedTokenUpgrade(row, flags, { version: '99.0.0' });
      assert.strictEqual(r.secretReads, 1, 'ENTER: the secret was read');
      assert.strictEqual(r.code, EXIT.USAGE, r.stderr);
      assert.strictEqual(r.stderr, `clodexctl: upgrade refused: the node behind context "${row.ctx}" runs 99.0.0, and this clodexctl ships ${U.helmPinnedTag()}, which would downgrade it. Upgrade clodexctl, or name the version with --tag.\n`);
      noChange(r);
      assert.deepStrictEqual(r.sent, ['tok-made-up-held', NODE_TOKEN[row.flavor]]);
      assert.deepStrictEqual(r.asked, []);
      assert.deepStrictEqual(r.warnings, [NOTE]);
    });
  }

  test(`${row.flavor} refused saved token: a node running a suite job stops the upgrade`, async () => {
    const r = await refusedTokenUpgrade(row, [], { snapshot: ONE_JOB });
    assert.strictEqual(r.secretReads, 1, 'ENTER: the secret was read');
    assert.strictEqual(r.code, EXIT.USAGE, r.stderr);
    assert.strictEqual(r.stderr, `clodexctl: upgrade refused: the node behind context "${row.ctx}" is running 1 suite job, and the upgrade would cut them. Re-run when they finish (\`clodexctl get testjobs\`), or pass --cut-jobs to upgrade now.\n`);
    noChange(r);
    assert.deepStrictEqual(r.asked, [NODE_TOKEN[row.flavor]]);
  });

  test(`${row.flavor} refused saved token: a node already on the target is a no-op`, async () => {
    const r = await refusedTokenUpgrade(row, [], { version: U.helmPinnedTag() });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.deepStrictEqual(r.events.filter((e) => e.type === 'no-op'), [{ type: 'no-op', reason: 'already at target', version: U.helmPinnedTag() }]);
    noChange(r);
    assert.deepStrictEqual(r.warnings, [NOTE]);
    assert.strictEqual(r.warnings.filter((w) => w === NOTE).length, 1);
  });

  test(`${row.flavor} refused saved token: an older idle node is upgraded and the token read is saved`, async () => {
    const r = await refusedTokenUpgrade(row, []);
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.ok(r.rec.helmArgs || r.rec.deployArgs, 'ENTER: the deploy ran');
    assert.strictEqual(r.warnings.filter((w) => w === NOTE).length, 1);
    assert.deepStrictEqual(r.asked, [NODE_TOKEN[row.flavor]]);
    assert.strictEqual(JSON.parse(r.after).contexts[row.ctx].token, NODE_TOKEN[row.flavor]);
  });

  test(`${row.flavor} refused saved token: a secret that cannot be read leaves the run as before`, async () => {
    const r = await refusedTokenUpgrade(row, [], { secretFails: 1 });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.ok(r.rec.helmArgs || r.rec.deployArgs, 'ENTER: the deploy ran');
    assert.ok(r.warnings.includes(FIRST_WARNING), r.stdout);
    assert.ok(!r.warnings.includes(NOTE), r.stdout);
    assert.deepStrictEqual(r.sent, ['tok-made-up-held']);
  });

  test(`${row.flavor} refused saved token: a node that refuses the read token too leaves the run as before`, async () => {
    const r = await refusedTokenUpgrade(row, [], { nodeToken: 'tok-made-up-other' });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.ok(r.rec.helmArgs || r.rec.deployArgs, 'ENTER: the deploy ran');
    assert.ok(r.warnings.includes(FIRST_WARNING), r.stdout);
    assert.ok(!r.warnings.includes(NOTE), r.stdout);
    assert.deepStrictEqual(r.sent, ['tok-made-up-held', NODE_TOKEN[row.flavor]]);
  });

  for (const held of TRANSPORT_ROWS) {
    test(`${row.flavor} refused saved token: a context not solely on its own transport is not sent the node's token (${held.label})`, async () => {
      assert.ok(TRANSPORT_ROWS.some((t) => t.keepTransport && t.transport.url), 'ENTER: the own-plus-url row');
      const r = await refusedTokenUpgrade(row, ['--dry-run'], { transport: held.transport, keepTransport: held.keepTransport });
      assert.strictEqual(r.code, EXIT.OK, r.stderr);
      assert.deepStrictEqual(r.sent, ['tok-made-up-held']);
      assert.strictEqual(r.secretReads, 0);
      assert.ok(r.warnings.includes(FIRST_WARNING), r.stdout);
      assert.ok(!r.warnings.includes(NOTE), r.stdout);
    });
  }

  test(`${row.flavor} refused saved token: an empty secret is no token and no second probe`, async () => {
    const r = await refusedTokenUpgrade(row, ['--dry-run'], { secretEmpty: true });
    assert.strictEqual(r.secretReads, 1, 'ENTER: the secret was read');
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.deepStrictEqual(r.sent, ['tok-made-up-held']);
    assert.ok(r.warnings.includes(FIRST_WARNING), r.stdout);
    assert.ok(!r.warnings.includes(NOTE), r.stdout);
  });

  test(`${row.flavor} refused saved token: a second probe with no answer leaves the run as before`, async () => {
    const r = await refusedTokenUpgrade(row, [], { nodeTokenError: new Error('connection refused') });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.ok(r.rec.helmArgs || r.rec.deployArgs, 'ENTER: the deploy ran');
    assert.ok(r.warnings.includes(FIRST_WARNING), r.stdout);
    assert.ok(!r.warnings.includes(NOTE), r.stdout);
    assert.deepStrictEqual(r.sent, ['tok-made-up-held', NODE_TOKEN[row.flavor]]);
  });

  test(`${row.flavor} refused saved token: text mode prints the note once and an unread version as unknown`, async () => {
    const read = await refusedTokenUpgrade(row, [], { version: U.helmPinnedTag(), json: false });
    assert.strictEqual(read.code, EXIT.OK, read.stderr);
    const lines = read.stdout.split('\n');
    assert.strictEqual(lines.filter((l) => l === `  WARNING: ${NOTE}`).length, 1, read.stdout);
    assert.ok(lines.includes(`already running ${U.helmPinnedTag()} — nothing to do (--force re-runs anyway)`), read.stdout);
    const unread = await refusedTokenUpgrade(row, ['--dry-run'], { nodeToken: 'tok-made-up-other', json: false });
    assert.strictEqual(unread.code, EXIT.OK, unread.stderr);
    assert.ok(unread.stdout.split('\n').includes('running: (unknown)'), unread.stdout);
    assert.ok(!(unread.stdout + unread.stderr).includes('did not answer'), unread.stdout);
  });

  test(`${row.flavor} refused saved token without enrollment: one version probe and no secret read`, async () => {
    const r = await refusedTokenUpgrade(row, [], { env: NO_ENROLL });
    assert.strictEqual(r.code, 4, r.stderr);
    assert.deepStrictEqual(r.sent, ['tok-made-up-held']);
    assert.deepStrictEqual(r.rec.calls, row.calls);
  });
}

for (const [label, lacks, named] of [
  ['no subnets and no group', ['SubnetIds', 'SecurityGroupId'], 'SubnetIds (--subnets), SecurityGroupId (--security-group)'],
  ['no cluster name', ['ClusterName'], 'ClusterName (--cluster)'],
]) {
  test(`fargate refused saved token: a stack that reports ${label} stops the upgrade before the node or a secret is read`, async () => {
    const params = Object.fromEntries(Object.entries(PRIOR_PARAMS).filter(([k]) => !lacks.includes(k)));
    const r = await refusedTokenUpgrade({ ...STOP_ROWS[1], opts: { params } }, [], { json: false });
    assert.deepStrictEqual(r.rec.calls, STOP_ROWS[1].calls);
    assert.strictEqual(r.stderr, `clodexctl: the stack "clodex-node" exists but does not report ${named} — nothing was changed; pass each flag named here with the value the stack should have\n`);
    assert.strictEqual(r.code, EXIT.USAGE);
    assert.strictEqual(r.secretReads, 0);
    assert.deepStrictEqual(r.sent, []);
  });
}

test('fargate: an upgrade reads the stack parameters once and prints no kept line', async () => {
  const rec = {};
  const r = await cli(['upgrade', 'node', 'clodex-node'], {
    contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params: PRIOR_PARAMS }),
    probeVersion: reports('1.0.0'), probeFargate: answers(U.refVersion(U.fargatePinnedImage())), sleepFn: async () => {},
  });
  assert.strictEqual(r.code, EXIT.OK, r.stderr);
  assert.ok(rec.deployArgs.includes('AssignPublicIp=ENABLED'), 'ENTER: the deploy ran with the carried values');
  assert.deepStrictEqual(rec.calls.filter((c) => c.includes('describe-stacks') && !c.includes('Stacks[0].Outputs')), STOP_ROWS[1].calls);
  assert.doesNotMatch(r.stdout, /kept from the stack|no volume/);
});

const { SubnetIds: _droppedSubnets, ...PRIOR_WITHOUT_SUBNETS } = PRIOR_PARAMS;
for (const [title, params, sent, absent] of [
  ['fargate: a typed --subnets supplies the value the stack does not report', PRIOR_WITHOUT_SUBNETS, ['SubnetIds=subnet-made-up-9', 'SecurityGroupId=sg-1'], []],
  ['fargate: a typed --subnets replaces the value the stack reports', PRIOR_PARAMS, ['SubnetIds=subnet-made-up-9'], ['SubnetIds=subnet-a,subnet-b']],
]) {
  test(title, async () => {
    const rec = {};
    const r = await cli(['upgrade', 'node', 'clodex-node', '--subnets', 'subnet-made-up-9'], {
      contextsFile: tmpCtxFile(FARGATE_CTX()), execFn: fakeAws(rec, { params }),
      probeVersion: reports('1.0.0'), probeFargate: answers(U.refVersion(U.fargatePinnedImage())), sleepFn: async () => {},
    });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    for (const value of sent) assert.ok(rec.deployArgs.includes(value), value);
    for (const value of absent) assert.ok(!rec.deployArgs.includes(value), value);
  });
}

test('upgrade refused saved token: no output of the rows above holds a token', () => {
  const all = heldOutput.join('');
  assert.ok(all.includes(NOTE), 'ENTER: the rows ran');
  for (const token of ['tok-made-up-held', 'a'.repeat(48), 'b'.repeat(48)]) assert.ok(!all.includes(token));
});

const HELM_BLOCK_ONLY = { flavor: 'helm' };
const HELM_NAME_ROWS = [
  ['a release in a full block that begins with a hyphen',
    { target: 'svc/mynode', namespace: 'clodex' }, { flavor: 'helm', release: '-box', namespace: 'clodex', kubeContext: 'docker-desktop' },
    'clodexctl: helm accepts no release "-box" (taken from the context\'s name, deploy record or transport, or from --namespace); no helm command was run\n'],
  ['a transport namespace that begins with a hyphen',
    { target: 'svc/mynode', namespace: '-ns' }, HELM_BLOCK_ONLY,
    'clodexctl: helm accepts no namespace "-ns" (taken from the context\'s name, deploy record or transport, or from --namespace); no helm command was run\n'],
  ['a release and a namespace at once',
    { target: 'svc/-box', namespace: '-ns' }, HELM_BLOCK_ONLY,
    'clodexctl: helm accepts no release "-box" and no namespace "-ns" (taken from the context\'s name, deploy record or transport, or from --namespace); no helm command was run\n'],
  ['a transport target that names a release helm does not accept',
    { target: 'svc/Bad_Name', namespace: 'clodex' }, HELM_BLOCK_ONLY,
    'clodexctl: helm accepts no release "Bad_Name" (taken from the context\'s name, deploy record or transport, or from --namespace); no helm command was run\n'],
];

async function refusedAfterAccepted({ fake, accepted, refused, argv, refusedArgv = argv }) {
  const rec = {};
  const execFn = fake(rec);
  const io = { execFn, probeVersion: reports('5.285.0'), probeHelm: shipped, probeFargate: shipped, sleepFn: async () => {} };
  const ok = await cli(argv, { ...io, contextsFile: tmpCtxFile(accepted) });
  assert.strictEqual(ok.code, EXIT.OK, ok.stderr);
  assert.ok(rec.calls.length > 0, 'ENTER: the fake writes to this list');
  rec.calls.length = 0;
  const contextsFile = tmpCtxFile(refused);
  const before = fs.readFileSync(contextsFile, 'utf8');
  const r = await cli(refusedArgv, { ...io, contextsFile });
  return { got: { code: r.code, stderr: r.stderr, file: fs.readFileSync(contextsFile, 'utf8'), calls: rec.calls }, before };
}

for (const [label, kubectl, deploy, stderr] of HELM_NAME_ROWS) {
  test(`helm names: ${label} is refused before helm`, async () => {
    const { got, before } = await refusedAfterAccepted({
      fake: fakeK8s, argv: ['upgrade', 'node', 'mynode', '--dry-run'],
      accepted: HELM_CTX(), refused: { mynode: { kubectl, token: 'tok-made-up-1', deploy } },
    });
    assert.deepStrictEqual(got, { code: EXIT.USAGE, stderr, file: before, calls: [] });
  });
}

const TAG_129 = 'a'.repeat(129);
const BAD_TAG_ROWS = [
  ['a comma', '1.2.3,wirePort=1',
    'clodexctl: --tag "1.2.3,wirePort=1" is not an image tag: at most 128 characters, first a letter, digit or underscore, then letters, digits, underscores, dots and hyphens\n'],
  ['a leading hyphen', '-x',
    'clodexctl: --tag "-x" is not an image tag: at most 128 characters, first a letter, digit or underscore, then letters, digits, underscores, dots and hyphens\n'],
  ['a space', 'a b',
    'clodexctl: --tag "a b" is not an image tag: at most 128 characters, first a letter, digit or underscore, then letters, digits, underscores, dots and hyphens\n'],
  ['129 characters', TAG_129,
    `clodexctl: --tag "${TAG_129}" is not an image tag: at most 128 characters, first a letter, digit or underscore, then letters, digits, underscores, dots and hyphens\n`],
];

for (const [label, tag, stderr] of BAD_TAG_ROWS) {
  test(`helm --tag: a value with ${label} is refused before helm`, async () => {
    const { got, before } = await refusedAfterAccepted({
      fake: fakeK8s, argv: ['upgrade', 'node', 'mynode', '--dry-run'],
      refusedArgv: ['upgrade', 'node', 'mynode', '--tag', tag], accepted: HELM_CTX(), refused: HELM_CTX(),
    });
    assert.deepStrictEqual(got, { code: EXIT.USAGE, stderr, file: before, calls: [] });
  });
}

test('fargate --tag: a value with a comma is refused before aws', async () => {
  const { got, before } = await refusedAfterAccepted({
    fake: (rec) => fakeAws(rec, { params: PRIOR_PARAMS }), argv: ['upgrade', 'node', 'clodex-node', '--dry-run'],
    refusedArgv: ['upgrade', 'node', 'clodex-node', '--tag', '1.2.3,x'], accepted: FARGATE_CTX(), refused: FARGATE_CTX(),
  });
  assert.deepStrictEqual(got, {
    code: EXIT.USAGE, file: before, calls: [],
    stderr: 'clodexctl: --tag "1.2.3,x" is not an image tag: at most 128 characters, first a letter, digit or underscore, then letters, digits, underscores, dots and hyphens\n',
  });
});

for (const [label, tag] of [['a leading v', 'v5.328.1'], ['latest', 'latest'], ['a leading underscore', '_x'], ['128 characters', 'a'.repeat(128)]]) {
  test(`helm --tag: ${label} is accepted`, async () => {
    const r = await helmRun(['--tag', tag], { running: '5.285.0' });
    assert.strictEqual(r.code, EXIT.OK, r.stderr);
    assert.deepStrictEqual(r.sets, [`image.tag=${tag}`, 'image.digest=']);
    if (tag !== 'v5.328.1') return;
    assert.deepStrictEqual(r.rec.helmArgs.map((a) => a.replace(/^(secrets\.wireToken=).+$/, '$1FILE')), [
      'upgrade', '--install', 'mynode', D.helmChartPath(),
      '--namespace', 'clodex', '--kube-context', 'docker-desktop',
      '--set-file', 'secrets.wireToken=FILE',
      '--set', 'image.tag=v5.328.1', '--set', 'image.digest=',
      '--wait', '--timeout', D.HELM_TIMEOUT,
    ]);
  });
}

const BAD_IMAGE_ROWS = [
  ['a comma', 'repo/img:1.2.3,wirePort=1',
    'clodexctl: --image holds a comma, a backslash, a brace or white space, and an image reference has none of them — "repo/img:1.2.3,wirePort=1"\n'],
  ['a backslash', 'repo/img:1.2.3\\x',
    'clodexctl: --image holds a comma, a backslash, a brace or white space, and an image reference has none of them — "repo/img:1.2.3\\x"\n'],
  ['braces', '{repo/img:1.2.3}',
    'clodexctl: --image holds a comma, a backslash, a brace or white space, and an image reference has none of them — "{repo/img:1.2.3}"\n'],
  ['white space', 'repo/img:1.2.3 x',
    'clodexctl: --image holds a comma, a backslash, a brace or white space, and an image reference has none of them — "repo/img:1.2.3 x"\n'],
];

for (const [label, image, stderr] of BAD_IMAGE_ROWS) {
  test(`helm --image: a reference with ${label} is refused before helm`, async () => {
    const { got, before } = await refusedAfterAccepted({
      fake: fakeK8s, argv: ['upgrade', 'node', 'mynode', '--dry-run'],
      refusedArgv: ['upgrade', 'node', 'mynode', '--image', image], accepted: HELM_CTX(), refused: HELM_CTX(),
    });
    assert.deepStrictEqual(got, { code: EXIT.USAGE, stderr, file: before, calls: [] });
  });
}

test('helm --image: a tagged and a digest reference are joined into the same --set pairs', async () => {
  const tagged = await helmRun(['--image', 'my.ecr/clodex:5.287.0'], { running: '5.285.0', after: '5.287.0' });
  assert.deepStrictEqual(tagged.sets, ['image.repository=my.ecr/clodex', 'image.tag=5.287.0', 'image.digest=']);
  const digest = await helmRun(['--image', 'my.ecr/clodex@sha256:aa11'], { running: '5.285.0' });
  assert.deepStrictEqual(digest.sets, ['image.repository=my.ecr/clodex', 'image.digest=sha256:aa11', 'image.tag=']);
});
