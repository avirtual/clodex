// Standalone, like the rest of cli/: node:* + sibling CLI modules only, never an
// app require().
'use strict';

const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const { execFile } = require('child_process');
const { CliError, EXIT } = require('./errors');
const { openTransport } = require('./transport');
const { WireClient } = require('./client');
const contexts = require('./contexts');
const D = require('./deploy');

const execFileP = promisify(execFile);

// Deliberately not contexts.js's validator: unknown flavors are stored there
// without complaint, so the refusal lives at the one verb that dispatches.
const UPGRADABLE = ['ssh', 'ssm', 'helm', 'fargate'];
const KNOWN_UNSUPPORTED = ['docker'];

// The target version comes from the PACKAGED ASSET, not package.json, and both
// regexes match the anchors scripts/release.sh:sync_pin edits.
const HELM_TAG_RE = /^ {2}tag: "([^"]+)"$/m;
const FARGATE_IMAGE_RE = /^ {4}Default: '(ghcr\.io\/avirtual\/clodex:[^']+)'$/m;

function readPinned(file, re, what) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf-8'); }
  catch (e) { throw new CliError(EXIT.SERVER, `packaged ${what} unreadable at ${file} (${e.message}) — broken install?`); }
  const all = raw.match(new RegExp(re.source, 'gm')) || [];
  if (all.length !== 1) {
    throw new CliError(EXIT.SERVER, `packaged ${what} (${file}): the version pin matched ${all.length} times, expected exactly 1 — the file was restructured, so this build cannot tell what version it ships; upgrade clodexctl`);
  }
  return re.exec(raw)[1];
}

function helmPinnedTag() { return readPinned(path.join(D.helmChartPath(), 'values.yaml'), HELM_TAG_RE, 'helm chart'); }
function fargatePinnedImage() { return readPinned(D.fargateTemplatePath(), FARGATE_IMAGE_RE, 'fargate template'); }

function refVersion(ref) {
  const s = String(ref || '');
  if (s.includes('@')) return null;
  const slash = s.lastIndexOf('/');
  const colon = s.lastIndexOf(':');
  return colon > slash ? s.slice(colon + 1) : null;
}

const IMAGE_TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function withTag(ref, tag) {
  const s = String(ref || '');
  const at = s.indexOf('@');
  const base = at >= 0 ? s.slice(0, at) : s;
  const slash = base.lastIndexOf('/');
  const colon = base.lastIndexOf(':');
  const repo = colon > slash ? base.slice(0, colon) : base;
  return `${repo}:${tag}`;
}

function compareVersions(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*$/.test(String(v || '')) ? String(v).split('.').map(Number) : null);
  const x = parse(a); const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

function stackDescribeArgs({ stackName, region, profile } = {}) {
  return ['aws', ...D.awsBase({ region, profile }), 'cloudformation', 'describe-stacks',
    '--stack-name', stackName, '--output', 'json'];
}

function stackParams(json) {
  let stack;
  try { const o = JSON.parse(json || '{}'); stack = (Array.isArray(o.Stacks) ? o.Stacks : [])[0]; }
  catch { return {}; }
  const out = {};
  for (const p of (stack && stack.Parameters) || []) {
    if (p && p.ParameterKey != null) out[p.ParameterKey] = p.ParameterValue;
  }
  return out;
}

async function probeRunningVersion(entry, { spawnFn, execFn } = {}) {
  const t = await openTransport(entry, { spawnFn, execFn });
  try {
    const client = new WireClient(t, entry.token || null);
    const hello = await client.get('/api/peer/hello', 'upgrade (version probe)');
    return (hello && hello.version) ? String(hello.version) : null;
  } finally {
    try { t.close(); } catch {}
  }
}

async function probeSuiteActivity(entry, { spawnFn, execFn } = {}) {
  const t = await openTransport(entry, { spawnFn, execFn });
  try {
    const client = new WireClient(t, entry.token || null);
    return await client.get('/api/testjobs', 'upgrade (activity probe)');
  } finally {
    try { t.close(); } catch {}
  }
}

function suiteJobsOf(body) {
  const snap = body && body.snapshot;
  if (!snap || typeof snap !== 'object') return 0;
  const n = (list) => (Array.isArray(list) ? list.length : 0);
  return n(snap.running) + n(snap.waiting);
}

async function readSuiteJobs(entry, io) {
  try {
    const probe = io.probeActivity || probeSuiteActivity;
    const body = await probe(entry, { spawnFn: io.spawnFn, execFn: io.execFn });
    if (!body || typeof body !== 'object' || body.ok === false) return { jobs: null, error: 'no activity answer' };
    return { jobs: suiteJobsOf(body), error: null };
  } catch (e) {
    return { jobs: null, error: e.message };
  }
}

function suiteJobsPhrase(n) {
  return `${n} suite job${n === 1 ? '' : 's'}`;
}

function runnerBusyLine(ctxName, n) {
  return `upgrade refused: the node behind context "${ctxName}" is running ${suiteJobsPhrase(n)}, and the upgrade would cut them. Re-run when they finish (\`clodexctl get testjobs\`), or pass --cut-jobs to upgrade now.`;
}

const NODE_TOKEN_NOTE = "the saved context holds no wire token that the node accepts; the checks of this run used the node's token, read with the cluster or cloud login, and left the saved context as it was";

async function upgradeVerb({ printer, flags, args, io = {} }) {
  const json = !!flags.json;
  const emit = (o) => printer.json(o);
  const log = (s) => { if (!json) printer.line(s); };
  const dryRun = !!flags['dry-run'];
  if (flags['wire-gate'] != null) {
    throw new CliError(EXIT.USAGE, "upgrade takes no --wire-gate; it goes with deploy node --ssh. An upgrade over ssh leaves an existing installation's wire as it is");
  }
  D.refuseEmptyRef(flags.tag, '--tag needs a tag');
  if (flags.tag != null && !IMAGE_TAG_RE.test(String(flags.tag))) {
    throw new CliError(EXIT.USAGE, `--tag "${flags.tag}" is not an image tag: at most 128 characters, first a letter, digit or underscore, then letters, digits, underscores, dots and hyphens`);
  }
  D.refuseEmptyRef(flags.image, '--image needs an image reference');
  D.refuseEmptyParamImage(flags.param);
  D.refuseEmptySource(flags);
  D.refuseEmptySetRepository(flags.set);

  // Context selection mirrors `web [ctx]`: a positional, else --ctx, else the
  // current one. Resolved against the FILE only — env/flag overrides describe a
  // transport, and an upgrade needs the stored deploy record, which they cannot
  // carry.
  const store = contexts.load(io.contextsFile, { warn: () => {} });
  const ctxName = args[0] ? String(args[0]) : (flags.ctx ? String(flags.ctx) : store.current);
  if (!ctxName) {
    throw new CliError(EXIT.USAGE, 'upgrade needs a context — `clodexctl upgrade node <ctx>` (or set one with `clodexctl use node …`)');
  }
  const entry = Object.hasOwn(store.contexts, ctxName) ? store.contexts[ctxName] : undefined;
  if (!entry) throw new CliError(EXIT.USAGE, `no such node: ${ctxName}`);

  // 1. ROUTE — on the stored flavor, else on a transport only one flavor writes.
  let dep = entry.deploy;
  let inferred = null;
  if (!dep || typeof dep !== 'object' || !dep.flavor) {
    inferred = D.inferDeployFromTransport(ctxName, entry);
    if (!inferred) {
      const kind = D.transportKind(entry);
      throw new CliError(EXIT.USAGE,
        `context "${ctxName}" does not record how it was deployed, so upgrade cannot tell which path to take — it was created before clodexctl stored that (or by hand). Re-run the flavor's deploy instead: it upgrades in place and stamps the record, so this works next time. Its ${kind || 'transport'} transport cannot answer it either, which is exactly the ambiguity the record exists to remove (an ssh deploy and a remote docker deploy save identical transports).`);
    }
    dep = inferred;
    if (json) emit({ type: 'inferred-flavor', ctx: ctxName, flavor: inferred.flavor, from: 'kubectl', release: inferred.release, namespace: inferred.namespace, kubeContext: inferred.kubeContext });
    else log(D.inferredFlavorLine(ctxName, dep));
  }
  const flavor = String(dep.flavor);
  D.readWebPage(flags, flavor);
  if (KNOWN_UNSUPPORTED.includes(flavor)) {
    throw new CliError(EXIT.USAGE, refusalFor(flavor, ctxName, dep));
  }
  if (!UPGRADABLE.includes(flavor)) {
    throw new CliError(EXIT.USAGE,
      `context "${ctxName}" records deploy flavor "${flavor}", which this clodexctl cannot upgrade — a newer clodexctl probably wrote it. Upgrade clodexctl, or re-run that flavor's own deploy command. (The context itself is fine and every other verb still works with it.)`);
  }

  const execFn = io.execFn || execFileP;
  const ctxLine = `context "${ctxName}" — deploy flavor ${flavor}`;
  if (!json) log(ctxLine);

  let answered = null;
  const recordAnswer = (probe) => async (...probeArgs) => {
    const hello = await probe(...probeArgs);
    answered = hello && hello.version ? String(hello.version) : null;
    return hello;
  };
  const runIo = {
    ...io,
    probeHelm: recordAnswer(io.probeHelm || D.helmVerifyHello),
    probeFargate: recordAnswer(io.probeFargate || D.fargatePollHello),
  };
  const plan = await buildPlan({ flavor, ctxName, entry, dep, flags, io: runIo, printer, execFn, log });

  const from = plan.from;
  const to = plan.toVersion;
  const warn = (text) => { if (json) emit({ type: 'warning', text }); else printer.line(`  WARNING: ${text}`); };
  if (json) emit({ type: 'version', from: from || null, to: to || null, target: plan.toRef || null, comparable: !!(from && to) });
  else {
    log(`running: ${from || '(unknown)'}`);
    log(`target:  ${plan.targetLine}`);
  }
  if (plan.checkEntry) plan.warnings.splice(0, 1).forEach(warn);
  if (from && to && from === to && !flags.force) {
    if (json) emit({ type: 'no-op', reason: 'already at target', version: from });
    else printer.line(`already running ${from} — nothing to do (--force re-runs anyway)`);
    return EXIT.OK;
  }
  if (compareVersions(to, from) === -1) {
    if (!plan.named && !flags.force) {
      const message = `upgrade refused: the node behind context "${ctxName}" runs ${from}, and this clodexctl ships ${to}, which would downgrade it. Upgrade clodexctl, or name the version with --tag.`;
      if (json) emit({ type: 'error', reason: 'downgrade-refused', message });
      throw new CliError(EXIT.USAGE, message);
    }
    const text = `this downgrades the node from ${from} to ${to}`;
    if (json) emit({ type: 'warning', text }); else printer.line(`  WARNING: ${text}`);
  }
  plan.warnings.forEach(warn);
  for (const r of plan.reverts) {
    if (json) emit({ type: 'reverts', text: r }); else printer.line(`  note: ${r}`);
  }

  if (!dryRun) {
    const act = await readSuiteJobs(plan.checkEntry || entry, io);
    if (act.jobs == null) {
      const text = `could not read the node's suite activity (${act.error}) — upgrading without checking for suite jobs it is running`;
      if (json) emit({ type: 'warning', text }); else printer.line(`  WARNING: ${text}`);
    } else if (act.jobs > 0 && !flags['cut-jobs']) {
      throw new CliError(EXIT.USAGE, runnerBusyLine(ctxName, act.jobs));
    } else if (act.jobs > 0) {
      const text = `cutting ${suiteJobsPhrase(act.jobs)} (--cut-jobs)`;
      if (json) emit({ type: 'warning', text }); else printer.line(`  WARNING: ${text}`);
    }
  }

  if (!json) log(dryRun ? `dry-run — the ${flavor} deploy path would run:` : `upgrading via the ${flavor} deploy path…`);
  await plan.run();
  if (!dryRun && [-1, 1].includes(compareVersions(answered, to))) {
    const message = `upgrade failed: the node behind context "${ctxName}" answers ${answered} after the run, not the target ${to}`;
    if (json) emit({ type: 'error', reason: 'version-mismatch', message });
    throw new CliError(EXIT.SERVER, message);
  }
  if (json) emit({ type: 'upgrade', ok: true, ctx: ctxName, flavor, from: from || null, to: to || null, dryRun });
  return EXIT.OK;
}

function refusalFor(flavor, ctxName, dep) {
  const host = dep.dockerHost ? ` --host ${dep.dockerHost}` : '';
  return [
    `context "${ctxName}" is a docker node, and upgrade deliberately does NOT handle that flavor — not because it is hard, but because it cannot be done honestly from what is stored.`,
    `A container cannot be upgraded in place: it is remove-and-recreate. The recreate needs the run arguments you gave the original deploy — --env-file, extra --volume mounts, --port, --no-wirescope — and NONE of them are stored, because a context records identifying names, not a command line to replay.`,
    `They are not recoverable either: the env-file exists precisely so secrets never cross argv (docker reads it, clodexctl never opens it), and reconstructing the run from \`docker inspect\` would mean spelling every resolved secret into a -e KEY=VALUE. That is the one line this subsystem does not cross.`,
    `So do it in two steps, with the flags only you have:`,
    `  clodexctl undeploy node ${ctxName}${host} --keep-data`,
    `  clodexctl deploy node ${ctxName} --docker${host} --tag <version> --env-file <file> [--volume …]`,
    `A container deployed by this clodexctl or a later one keeps all its state folders on named volumes, so they survive --keep-data and the new deploy. For a container deployed by an older clodexctl, undeploy names the folders that exist only inside it and how to copy them out, and --keep-data stops there until you add --drop-unmounted.`,
  ].join('\n');
}

async function buildPlan({ flavor, ctxName, entry, dep, flags, io, printer, execFn, log }) {
  if (flavor === 'helm') return planHelm({ ctxName, entry, flags, io, printer, execFn, log });
  if (flavor === 'fargate') return planFargate({ ctxName, entry, dep, flags, io, printer, execFn, log });
  return planInstaller({ flavor, ctxName, entry, dep, flags, io, printer, log });
}

// helm applies every --set after every -f values file regardless of argv order,
// and among --set the last wins — hence the pin is appended last.
async function planHelm({ ctxName, entry, flags, io, printer, execFn, log }) {
  const { release, namespace, kubeContext } = D.releaseOf(entry, ctxName, { namespace: flags.namespace, kubeContext: flags['kube-context'] });
  if (flags.image != null && !/@./.test(String(flags.image)) && !refVersion(flags.image)) {
    throw new CliError(EXIT.USAGE, `--image needs a tag or a digest on the helm flavor (repo:tag or repo@sha256:…) — "${flags.image}" has neither`);
  }
  if (flags.image != null && /^\s*[:@]/.test(String(flags.image))) {
    throw new CliError(EXIT.USAGE, `--image is missing its repository on the helm flavor (repo:tag or repo@sha256:…) — "${flags.image}" names no repository`);
  }
  if (flags.image != null && /[,\\{}\s]/.test(String(flags.image))) {
    throw new CliError(EXIT.USAGE, `--image holds a comma, a backslash, a brace or white space, and an image reference has none of them — "${flags.image}"`);
  }
  const rejected = D.helmRejected(release, namespace);
  if (rejected.length) {
    throw new CliError(EXIT.USAGE, `helm accepts ${rejected.join(' and ')} (taken from the context's name, deploy record or transport, or from --namespace); no helm command was run`);
  }

  try {
    await D.runVendor(execFn, D.helmStatusArgs({ name: release, namespace, kubeContext }), 'status', EXIT.USAGE);
  } catch (e) {
    if (/not found/i.test(e.message || '')) {
      throw new CliError(EXIT.USAGE, `release "${release}" is not installed in namespace "${namespace}" — upgrade moves an existing deployment, it does not create one. Install it with: clodexctl deploy node ${release} --helm --namespace ${namespace}${kubeContext ? ` --kube-context ${kubeContext}` : ''}${release !== ctxName ? ` --ctx ${ctxName}` : ''}`);
    }
    throw new CliError(EXIT.CONNECT, `could not determine whether release "${release}" exists (helm status failed for a reason other than not-found) — check cluster access and re-run: ${e.message}`);
  }

  const userSets = Array.isArray(flags.set) ? flags.set.map(String) : (flags.set ? [String(flags.set)] : []);
  const setPairs = userSets.flatMap((s) => s.split(/(?<!\\),/));
  const setTag = lastSetValue(setPairs, 'image.tag');
  const setDigest = lastSetValue(setPairs, 'image.digest');
  let pin = null;            // the --set we ADD (null when the operator already said it)
  let toRef; let toVersion; let targetLine;
  const digestLine = `${setDigest} (your --set image.digest — a digest names no version, so nothing is compared)`;
  if (flags.image) {
    const ref = String(flags.image);
    const at = ref.indexOf('@');
    pin = at >= 0
      ? [`image.repository=${ref.slice(0, at)}`, `image.digest=${ref.slice(at + 1)}`, 'image.tag=']
      : [`image.repository=${withTag(ref, '').replace(/:$/, '')}`, `image.tag=${refVersion(ref) || ''}`, ...(setDigest ? [] : ['image.digest='])];
    const digestWins = at < 0 && setDigest;
    toRef = digestWins ? setDigest : ref; toVersion = refVersion(ref);
    targetLine = digestWins ? digestLine : `${ref} (--image)`;
  } else if (flags.tag) {
    toVersion = String(flags.tag); toRef = setDigest || toVersion;
    pin = [`image.tag=${toVersion}`, ...(setDigest ? [] : ['image.digest='])];
    targetLine = setDigest ? digestLine : `${toVersion} (--tag)`;
  } else if (setDigest) {
    toRef = setDigest; toVersion = null;
    targetLine = digestLine;
  } else if (setTag) {
    toVersion = setTag; toRef = setTag;
    targetLine = `${setTag} (your --set image.tag on this run)`;
  } else {
    toVersion = helmPinnedTag(); toRef = toVersion;
    pin = [`image.tag=${toVersion}`, 'image.digest='];
    targetLine = `${toVersion} (the chart this clodexctl ships)`;
  }
  if (setDigest) toVersion = null;

  const from = await probeFrom({
    entry, io, log, warnings: [], onRefused: refusedStop({ ctxName, flags, io, printer }),
    readNodeToken: ownTransport(entry, 'kubectl') ? () => D.readReleaseToken({ name: release, namespace, kubeContext }, execFn) : null,
  });
  const sets = pin ? [...userSets, ...pin] : userSets;
  const digestFile = pin && pin.includes('image.digest=')
    ? [].concat(flags.values || []).map(String).filter((f) => setsDigest(f, io)).pop()
    : null;
  const fileDigestNote = digestFile
    ? [`your --values file ${digestFile} sets image.digest, and the tag on this run overrides it — to deploy by digest, pass --set image.digest=…`]
    : [];

  return {
    from: from.version, checkEntry: from.checkEntry, toVersion, toRef, targetLine,
    named: !!(flags.image || flags.tag || setTag),
    warnings: [...from.warnings, ...fileDigestNote],
    // Nothing reverts: t54's carry-forward re-applies every prior override, and
    // the wire token / claude auth are reused by deployHelmVerb itself. The
    // port is deliberately NOT passed as a flag — the carried wirePort restores
    // it, and passing a flag would make this run's silence look like a choice.
    reverts: [],
    run: () => D.deployHelmVerb({
      printer, flags: { ...flags, force: true, set: sets, namespace, 'kube-context': kubeContext, ctx: ctxName },
      args: [release], io,
    }),
  };
}

function setsDigest(file, io) {
  const readFile = io.readFile || ((f) => fs.readFileSync(f, 'utf8'));
  let text;
  try { text = String(readFile(file)); } catch { return false; }
  return text.split('\n').some((line) => !/^\s*#/.test(line) && /\bdigest["']?\s*:\s*["']?[a-z0-9]+:[0-9a-f]{32,}/i.test(line));
}

function lastSetValue(sets, key) {
  let out = null;
  for (const s of sets) {
    const m = new RegExp(`^${key.replace(/\./g, '\\.')}=(.*)$`).exec(s);
    if (m) out = m[1].trim();
  }
  return out || null;
}

// ── fargate ──────────────────────────────────────────────────────────────────
// ImageUri must be passed EXPLICITLY and UNCONDITIONALLY. Omitting it makes
// CloudFormation reuse the prior stack value, and --no-fail-on-empty-changeset
// then reports SUCCESS — a silent no-op upgrade, which is worse than a failure
// because it looks like it worked.
async function planFargate({ ctxName, entry, dep, flags, io, printer, execFn, log }) {
  const stackName = String(dep.stack || ctxName);
  const region = flags.region ? String(flags.region) : (dep.region ? String(dep.region) : null);
  const profile = flags.profile ? String(flags.profile) : (dep.profile ? String(dep.profile) : null);

  let raw;
  try {
    raw = await D.runAws(execFn, stackDescribeArgs({ stackName, region, profile }), 'cloudformation describe-stacks', EXIT.SERVER);
  } catch (e) {
    if (e instanceof CliError && /does not exist|ValidationError/i.test(e.message)) {
      throw new CliError(EXIT.USAGE, `stack "${stackName}" does not exist in ${region || 'the default region'} — upgrade moves an existing deployment, it does not create one. Create it with: clodexctl deploy node ${stackName} --fargate${region ? ` --region ${region}` : ''}`);
    }
    throw e;
  }
  const prior = stackParams(raw);

  const pinned = fargatePinnedImage();
  let toRef; let targetLine;
  const paramImage = lastSetValue([].concat(flags.param || []).map(String), 'ImageUri');
  if (paramImage) { toRef = paramImage; targetLine = `${toRef} (--param ImageUri)`; }
  else if (flags.image) { toRef = String(flags.image); targetLine = `${toRef} (--image)`; }
  else if (flags.tag) { toRef = withTag(pinned, String(flags.tag)); targetLine = `${toRef} (--tag)`; }
  else { toRef = pinned; targetLine = `${toRef} (the template this clodexctl ships)`; }
  const toVersion = refVersion(toRef);

  const warnings = [];
  const from = await probeFrom({
    entry, io, log, warnings, onRefused: refusedStop({ ctxName, flags, io, printer }),
    readNodeToken: ownTransport(entry, 'ssm') ? () => D.readStackToken({ stackName, region, profile }, execFn) : null,
  });

  // CloudFormation reuses a prior parameter value for anything not overridden, but
  // the fargate param builder ALWAYS emits ClusterName and Persistent and
  // auto-detects SubnetIds/SecurityGroupId, so a flagless re-deploy would overwrite
  // all four — worst case moving the task onto default-VPC subnets.
  const cluster = flags.cluster ? String(flags.cluster)
    : (prior.ClusterName || clusterFromEcs(entry) || stackName);
  const persistent = flags.persistent != null ? flags.persistent
    : (prior.Persistent != null ? String(prior.Persistent) : 'true');
  const subnets = flags.subnets ? String(flags.subnets) : (prior.SubnetIds || null);
  const securityGroup = flags['security-group'] ? String(flags['security-group']) : (prior.SecurityGroupId || null);
  const assignPublicIp = flags['assign-public-ip'] ? String(flags['assign-public-ip']) : (prior.AssignPublicIp || null);
  if (!subnets || !securityGroup) {
    warnings.push(`the live stack does not report SubnetIds/SecurityGroupId, so this re-deploy will auto-detect them from the default VPC — if the node runs in a custom VPC, pass --subnets and --security-group explicitly to keep it there`);
  }

  return {
    from: from.version, checkEntry: from.checkEntry, toVersion, toRef, targetLine, warnings,
    named: !!(paramImage || flags.image || flags.tag),
    reverts: [`carrying the live stack's networking and Persistent settings forward (cluster ${cluster}${subnets ? `, subnets ${subnets}` : ''}${securityGroup ? `, sg ${securityGroup}` : ''}) — everything else CloudFormation keeps by itself`],
    run: () => D.deployFargateVerb({
      printer,
      flags: {
        ...flags, force: true, image: toRef, cluster, persistent,
        ...(subnets ? { subnets } : {}), ...(securityGroup ? { 'security-group': securityGroup } : {}),
        ...(assignPublicIp ? { 'assign-public-ip': assignPublicIp } : {}),
        ...(region ? { region } : {}), ...(profile ? { profile } : {}),
        ctx: ctxName,
      },
      args: [stackName], io,
    }),
  };
}

function clusterFromEcs(entry) {
  const ecs = entry && entry.ssm && entry.ssm.ecs;
  return (typeof ecs === 'string' && ecs.includes('/')) ? ecs.split('/')[0] : null;
}

async function planInstaller({ flavor, ctxName, entry, dep, flags, io, printer, log }) {
  const port = entry.remotePort ? Number(entry.remotePort) : null;
  if (flags.tag || flags.image) {
    throw new CliError(EXIT.USAGE, `--${flags.tag ? 'tag' : 'image'} does not apply to the ${flavor} flavor — it installs from source, not from a container image. The version knob is --branch (default ${D.DEFAULT_BRANCH}).`);
  }
  if (flavor === 'ssh' && entry.sshPin && typeof dep.host === 'string' && dep.host
      && typeof entry.ssh === 'string' && entry.ssh && dep.host !== entry.ssh) {
    throw new CliError(EXIT.USAGE, `context "${ctxName}" holds an ssh host key pin for its ssh destination, but its deploy record names another host; upgrade would install there without the pin. Run \`clodexctl deploy node ${ctxName} --ssh <host>${port && port !== D.DEFAULT_PORT ? ` --port ${port}` : ''} --force\` from a terminal with the host you mean. With the context's own ssh destination that deploy runs over the pin, upgrades in place and stamps the record; with another host it installs there without the pin, and the context is then for that host and holds neither the token nor the pin`);
  }
  if (flavor === 'ssh' && Object.hasOwn(entry, 'sshPin') && flags.port != null && parseInt(String(flags.port), 10) !== (port || D.DEFAULT_PORT)) {
    throw new CliError(EXIT.USAGE, `context "${ctxName}" holds an ssh host key pin, and --port names another port than the context records; upgrade would install there without the pin. Leave --port out, or deploy that port under its own context name`);
  }

  const warnings = [];
  const from = await probeFrom({ entry, io, log, warnings });
  if (!from.version && !flags.force) {
    throw new CliError(EXIT.CONNECT, `context "${ctxName}" did not answer, so this build cannot confirm a node is there to upgrade (${from.error || 'no response'}) — and upgrade refuses to silently INSTALL one. If the node is merely down and you want the installer to repair it, re-run with --force; if it was never deployed, use: clodexctl deploy node ${ctxName} ${flavor === 'ssm' ? '--ssm <i-…>' : `--ssh ${String(dep.host || entry.ssh || ctxName)}`}`);
  }

  const reverts = [
    `flags that are not stored in a context REVERT on a re-run — --no-wirescope, --repo, --branch${flavor === 'ssh' ? ', --src, --ssh-opt' : ''} and --claude-token-file. If you set any of them at deploy time, pass them again here; otherwise the node returns to the defaults.`,
  ];
  if (flavor === 'ssm') {
    warnings.push('the `--ssm` deploy MINTS A FRESH WIRE TOKEN on every run, so this upgrade will ROTATE it. This context is rewritten with the new token, but any OTHER holder of the old one — a second machine\'s context, a GUI peer row, a script — stops being able to reach the node until you re-share it.');
  }

  const targetLine = `whatever ${flags.branch ? `branch "${String(flags.branch)}"` : `branch "${D.DEFAULT_BRANCH}"`} currently builds — the ${flavor} installer tracks a branch and deploys no pinned artifact, so there is no version to compare and this never no-ops`;

  if (flavor === 'ssm') {
    const target = dep.target ? String(dep.target) : (flags.target ? String(flags.target) : null);
    if (!target) throw new CliError(EXIT.USAGE, `context "${ctxName}" records an ssm deploy but no --target instance — pass --target i-… (the record predates it, or was hand-edited)`);
    return {
      from: from.version, toVersion: null, toRef: null, targetLine, warnings, reverts,
      run: () => D.deploySsmVerb({
        printer,
        flags: { ...flags, force: true, ssm: target,
          ...(dep.region && !flags.region ? { region: String(dep.region) } : {}),
          ...(dep.profile && !flags.profile ? { profile: String(dep.profile) } : {}),
          ...(port && flags.port == null ? { port } : {}) },
        args: [ctxName], io,
      }),
    };
  }

  const host = dep.host ? String(dep.host) : (entry.ssh ? String(entry.ssh) : null);
  if (!host) throw new CliError(EXIT.USAGE, `context "${ctxName}" records an ssh deploy but no host to reach — re-run \`clodexctl deploy node ${ctxName} --ssh <user@host>\` to restamp it`);
  return {
    from: from.version, toVersion: null, toRef: null, targetLine, warnings, reverts,
    run: () => D.deployVerb({
      printer,
      flags: { ...flags, force: true, ssh: host, ...(port && flags.port == null ? { port } : {}) },
      args: [ctxName], io,
    }),
  };
}

function refusedStop({ ctxName, flags, io, printer }) {
  if (!D.noEnroll(io)) return null;
  return () => {
    if (flags.json) printer.json({ type: 'enrollment-required', name: ctxName });
    return D.enrollmentRequired('nothing was changed', ctxName);
  };
}

const ownTransport = (entry, own) => D.TRANSPORT_KINDS.every((k) => (k === own) === (entry[k] != null));

async function probeFrom({ entry, io, log, warnings, onRefused = null, readNodeToken = null }) {
  const probe = io.probeVersion || probeRunningVersion;
  const ask = (target) => probe(target, { spawnFn: io.spawnFn, execFn: io.execFn });
  try {
    const version = await ask(entry);
    return { version, warnings, error: null };
  } catch (e) {
    if (onRefused && D.nodeRefused(e)) throw onRefused();
    if (readNodeToken && D.nodeRefused(e)) {
      try {
        const token = await readNodeToken();
        if (token !== null) {
          const checkEntry = { ...entry, token };
          const version = await ask(checkEntry);
          warnings.push(NODE_TOKEN_NOTE);
          return { version, warnings, error: null, checkEntry };
        }
      } catch {}
    }
    warnings.push(`could not read the running version (${e.message}) — proceeding without a FROM/TO comparison`);
    return { version: null, warnings, error: e.message };
  }
}

module.exports = {
  upgradeVerb, UPGRADABLE, KNOWN_UNSUPPORTED,
  helmPinnedTag, fargatePinnedImage, refVersion, withTag,
  stackDescribeArgs, stackParams, clusterFromEcs, lastSetValue, probeRunningVersion,
};
