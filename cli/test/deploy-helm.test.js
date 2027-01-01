'use strict';
// deploy-helm.test.js — the `deploy node <name> --helm` flavor: one command from the
// packaged chart to a verified k8s node. Pure argv builders (token FILES in
// argv, values never), release-name validation, the existing-release
// token-reuse branch, ctx-entry shape, dry-run, and the verify-failure exit —
// all against a scripted execFn (helm/kubectl are never really spawned) and an
// injected io.probeHelm (no kubectl port-forward is ever opened).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../src/deploy');
const { EXIT } = require('../src/errors');
const { run } = require('../src/main');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

// ── pure: helmArgv ───────────────────────────────────────────────────────────

test('helmArgv: exact argv — set-file PATHS present, --wait/--timeout, no token value', () => {
  const a = D.helmArgv({ name: 'mynode', chart: '/pkg/helm/clodex', namespace: 'clodex', kubeContext: 'docker-desktop', wireTokenFile: '/tmp/x/wire-token' });
  assert.deepStrictEqual(a, [
    'helm', 'upgrade', '--install', 'mynode', '/pkg/helm/clodex',
    '--namespace', 'clodex',
    '--kube-context', 'docker-desktop',
    '--set-file', 'secrets.wireToken=/tmp/x/wire-token',
    '--wait', '--timeout', D.HELM_TIMEOUT,
  ]);
});

test('helmArgv: oauth set-file, non-default port, --set/--values passthrough in order', () => {
  const a = D.helmArgv({
    name: 'n', chart: '/c', namespace: 'ns', port: 8100,
    wireTokenFile: '/t/wire', oauthTokenFile: '/t/oauth',
    sets: ['persistence.enabled=false', 'image.tag=v9'], valuesFiles: ['/v/f.yaml'],
  });
  const j = a.join(' ');
  assert.match(j, /--set-file secrets\.wireToken=\/t\/wire/);
  assert.match(j, /--set-file secrets\.oauthToken=\/t\/oauth/);
  assert.match(j, /--set wirePort=8100/);
  assert.match(j, /--set persistence\.enabled=false --set image\.tag=v9/);
  assert.match(j, /--values \/v\/f\.yaml/);
  // default port → no wirePort override at all.
  const b = D.helmArgv({ name: 'n', chart: '/c', namespace: 'ns', wireTokenFile: '/t/wire' });
  assert.doesNotMatch(b.join(' '), /wirePort/);
  // no kube-context → flag absent (helm uses the current context).
  assert.doesNotMatch(b.join(' '), /--kube-context/);
});

test('helmArgv: --force-conflicts is ABSENT by default and present only when asked (t56)', () => {
  const base = { name: 'n', chart: '/c', namespace: 'ns', wireTokenFile: '/t/wire' };
  // THE DEFAULT IS THE DECISION. --force-conflicts takes ownership of every
  // conflicting field, including fields a controller legitimately owns (an HPA
  // on replicas, a sidecar injector's patch). "Silently take ownership of
  // whatever disagrees" is the wrong default for a tool touching someone's
  // cluster: the operator opts in, having read WHICH manager they override.
  // This assertion exists so a later "just default it on, it fixes the error"
  // cannot pass quietly.
  assert.ok(!D.helmArgv(base).includes('--force-conflicts'),
    'the default helm argv must NOT force conflicts — the flag is opt-in by design, not a convenience we can flip');
  assert.ok(!D.helmArgv({ ...base, forceConflicts: false }).includes('--force-conflicts'));
  assert.ok(D.helmArgv({ ...base, forceConflicts: true }).includes('--force-conflicts'),
    'and it must actually reach argv when asked, or the documented remedy is a no-op');
  // It is a bare boolean flag: a value after it would be read by helm as the
  // chart argument.
  const a = D.helmArgv({ ...base, forceConflicts: true });
  assert.strictEqual(a[a.indexOf('--force-conflicts') + 1], '--wait', 'must take no value');
});

test('helmStatusArgs / releaseSecretArgs: shapes', () => {
  assert.deepStrictEqual(D.helmStatusArgs({ name: 'n', namespace: 'ns', kubeContext: 'c' }),
    ['helm', 'status', 'n', '--namespace', 'ns', '--kube-context', 'c']);
  assert.deepStrictEqual(D.releaseSecretArgs({ name: 'n', namespace: 'ns', kubeContext: 'c' }),
    ['kubectl', '--context', 'c', '-n', 'ns', 'get', 'secret', 'n-secrets', '-o', 'jsonpath={.data.wire-token}']);
  // key selects the Secret field (oauth preservation reads oauth-token).
  assert.deepStrictEqual(D.releaseSecretArgs({ name: 'n', namespace: 'ns', key: 'oauth-token' }).slice(-1),
    ['jsonpath={.data.oauth-token}']);
  // context optional on both.
  assert.ok(!D.helmStatusArgs({ name: 'n', namespace: 'ns' }).includes('--kube-context'));
  assert.ok(!D.releaseSecretArgs({ name: 'n', namespace: 'ns' }).includes('--context'));
});

test('helmChartPath: resolves to the packaged chart (Chart.yaml exists)', () => {
  assert.ok(fs.existsSync(path.join(D.helmChartPath(), 'Chart.yaml')));
});

test('deploy helm --no-wirescope: warned as ignored (chart value is the route), not silent', async () => {
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--no-wirescope', '--dry-run'], {
    execFn: async () => { throw new Error('nothing runs on --dry-run'); },
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /--no-wirescope is ignored by the helm flavor — use --set wirescope\.enabled=false/);
});

test('deploy helm --wirescope: the ignored line names the chart value, and the helm argv is the same as without it', async () => {
  const helmArgvOf = async (extra) => {
    const rec = {};
    const { code, stdout, stderr } = await cli(['deploy', 'node', 'n', '--helm', '--no-ctx', ...extra], {
      execFn: fakeK8s(rec), probeHelm: async () => ({ app: 'clodex' }),
    });
    assert.strictEqual(code, 0, stderr);
    return { stdout, argv: rec.helmArgs.map((a) => a.replace(/^(secrets\.wireToken)=.*$/, '$1=FILE')) };
  };
  const on = await helmArgvOf(['--wirescope']);
  const plain = await helmArgvOf([]);
  assert.match(on.stdout, /^ {2}--wirescope is ignored by the helm flavor — use --set wirescope\.enabled=true \(the chart value\)$/m);
  assert.doesNotMatch(plain.stdout, /wirescope is ignored/);
  assert.strictEqual(plain.argv[0], 'upgrade', 'ENTER: helm upgrade ran');
  assert.deepStrictEqual(on.argv, plain.argv);
});

test('chart: wirescope.enabled value (T49) — default true; false renders CLODEX_WIRESCOPE=off in the pod env', () => {
  // No helm-template harness in this suite — string assertions on the chart
  // files (the spec's fallback): the value exists with a true default, and the
  // statefulset guards a CLODEX_WIRESCOPE=off env entry on `not enabled`.
  const values = fs.readFileSync(path.join(D.helmChartPath(), 'values.yaml'), 'utf8');
  assert.match(values, /^wirescope:\n  enabled: true$/m, 'values.yaml default is enabled: true');
  const sts = fs.readFileSync(path.join(D.helmChartPath(), 'templates', 'statefulset.yaml'), 'utf8');
  assert.match(sts, /\{\{- if not \.Values\.wirescope\.enabled \}\}/);
  const block = sts.slice(sts.indexOf('{{- if not .Values.wirescope.enabled }}'));
  assert.match(block.slice(0, block.indexOf('{{- end }}')), /name: CLODEX_WIRESCOPE\n\s+value: "off"/);
});

test('chart: the engine is told its wire port, and the Codex/Muse homes persist', () => {
  const sts = fs.readFileSync(path.join(D.helmChartPath(), 'templates', 'statefulset.yaml'), 'utf8');
  assert.match(sts, /- name: CLODEX_REMOTE_PORT\n\s+value: \{\{ \.Values\.wirePort \| quote \}\}/);
  for (const [mount, sub] of [['/home/clodex/.codex', 'dot-codex'], ['/home/clodex/.config', 'dot-config'], ['/home/clodex/.local/share', 'local-share']]) {
    assert.match(sts, new RegExp(`\\{ name: state, mountPath: ${mount.replace(/\./g, '\\.')},\\s+subPath: ${sub} \\}`), mount);
  }
});

test('HELM_RELEASE_RE: DNS-1123 — rejects dots, underscores, uppercase, edges', () => {
  for (const ok of ['a', 'mynode', 'node-1', 'a1-b2']) assert.ok(D.HELM_RELEASE_RE.test(ok), ok);
  for (const bad of ['My.Node', 'a_b', 'UPPER', '-lead', 'trail-', '', 'a'.repeat(54)]) {
    assert.ok(!D.HELM_RELEASE_RE.test(bad), `should reject "${bad}"`);
  }
  assert.ok(D.HELM_RELEASE_RE.test('a'.repeat(53)));
});

// ── flow: scripted execFn ────────────────────────────────────────────────────

// A scripted helm/kubectl execFn. Records every call; on `helm upgrade` it
// captures the --set-file argv AND the token-file CONTENTS + modes + paths at
// exec time (the verb wipes the tempdir in a finally, so this is the only
// window — the *Paths let tests assert the cleanup happened).
// `oauthB64`: value of the Secret's oauth-token key; null mirrors kubectl's
// real missing-jsonpath-key behavior (EMPTY stdout, exit 0), not an error.
// `statusFail`: override the helm-status stderr (default: the not-found shape).
// `priorValues`: what `helm get values -o json` returns for an existing release
// (t54's carry-forward). `null` is helm's own rendering of "no overrides", so
// that is the default — an existing release with nothing carried.
// `getValuesFail`: make the read-back fail, for the hard-error path.
function fakeK8s(rec, { releaseExists = false, secretB64 = null, oauthB64 = null, nsExists = true, nsCreateFail = null, helmFail = null, statusFail = null, priorValues = null, getValuesFail = null, getValuesFailAfterInstall = false } = {}) {
  rec.calls = [];
  return async (cmd, args) => {
    rec.calls.push([cmd, ...args]);
    const j = cmd + ' ' + args.join(' ');
    if (cmd === 'helm' && args[0] === 'version') return { stdout: 'v3.14.0+g0000000' };
    if (cmd === 'helm' && args[0] === 'get' && args[1] === 'values') {
      if (getValuesFail) { const e = new Error('helm get values failed'); e.stderr = getValuesFail; throw e; }
      if (getValuesFailAfterInstall && rec.helmArgs) throw new Error('helm get values failed');
      if (rec.helmArgs && !helmFail) return { stdout: JSON.stringify(mergedValues(rec)) };
      // helm prints the JSON literal `null` when a release has no overrides.
      return { stdout: priorValues == null ? 'null' : JSON.stringify(priorValues) };
    }
    if (cmd === 'kubectl' && args[0] === 'version') return { stdout: 'clientVersion:\n  gitVersion: v1.29.0' };
    if (j.includes('config current-context')) return { stdout: 'docker-desktop\n' };
    if (cmd === 'kubectl' && args.includes('get') && args.includes('namespace')) {
      if (nsExists) return { stdout: 'NAME  STATUS  AGE' };
      const e = new Error('ns get failed'); e.stderr = 'Error from server (NotFound): namespaces "clodex" not found'; throw e;
    }
    if (cmd === 'kubectl' && args.includes('create') && args.includes('namespace')) {
      if (nsCreateFail) { const e = new Error('ns create failed'); e.stderr = nsCreateFail; throw e; }
      return { stdout: 'namespace/clodex created' };
    }
    if (cmd === 'helm' && args[0] === 'status') {
      if (releaseExists) return { stdout: 'STATUS: deployed' };
      const e = new Error('helm status failed'); e.stderr = statusFail || 'Error: release: not found'; throw e;
    }
    if (cmd === 'kubectl' && args.includes('secret')) {
      if (j.includes('oauth-token')) return { stdout: oauthB64 == null ? '' : oauthB64 };
      if (secretB64 != null) return { stdout: secretB64 };
      const e = new Error('secret get failed'); e.stderr = 'Error from server (NotFound): secrets "n-secrets" not found'; throw e;
    }
    if (cmd === 'helm' && args[0] === 'upgrade') {
      rec.helmArgs = args.slice();
      rec.setFiles = {}; rec.setFileModes = {}; rec.setFilePaths = {};
      args.forEach((a, i) => {
        if (args[i - 1] !== '--set-file') return;
        const eq = a.indexOf('=');
        const key = a.slice(0, eq), file = a.slice(eq + 1);
        rec.setFiles[key] = fs.readFileSync(file, 'utf8');
        rec.setFileModes[key] = fs.statSync(file).mode & 0o777;
        rec.setFilePaths[key] = file;
      });
      // --values PATHS in argv order, plus the CONTENTS of any that exist at
      // exec time. The carried-values file lives in the same tempdir the verb
      // wipes in a finally, so this is the only window in which it is readable
      // — the same reason setFiles is captured here.
      rec.valuesPaths = []; rec.valuesBodies = {};
      args.forEach((a, i) => {
        if (args[i - 1] !== '--values') return;
        rec.valuesPaths.push(a);
        try { rec.valuesBodies[a] = fs.readFileSync(a, 'utf8'); } catch {}
      });
      if (helmFail) { const e = new Error('helm upgrade failed'); e.stderr = helmFail; throw e; }
      return { stdout: 'Release has been upgraded. Happy Helming!' };
    }
    throw new Error('unexpected call: ' + j);
  };
}

function mergedValues(rec) {
  const out = {};
  const deepSet = (obj, keyPath, v) => {
    const keys = keyPath.split('.');
    let o = obj;
    for (const k of keys.slice(0, -1)) o = (o[k] && typeof o[k] === 'object') ? o[k] : (o[k] = {});
    o[keys[keys.length - 1]] = v;
  };
  const merge = (dst, src) => {
    for (const [k, v] of Object.entries(src || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && dst[k] && typeof dst[k] === 'object') merge(dst[k], v);
      else dst[k] = v;
    }
  };
  for (const p of rec.valuesPaths) { try { merge(out, JSON.parse(rec.valuesBodies[p])); } catch {} }
  rec.helmArgs.forEach((a, i) => {
    if (rec.helmArgs[i - 1] !== '--set') return;
    const eq = a.indexOf('=');
    const raw = a.slice(eq + 1);
    const v = /^(true|false)$/.test(raw) ? raw === 'true' : (/^\d+$/.test(raw) ? Number(raw) : raw);
    deepSet(out, a.slice(0, eq), v);
  });
  return out;
}

const noSsh = async () => { throw new Error('no ssh in this test'); };

async function cli(argv, io = {}) {
  let stdout = '', stderr = '';
  const code = await run(argv, {
    stdout: (s) => (stdout += s), stderr: (s) => (stderr += s),
    env: {},
    sshRunFn: noSsh, sshReadFile: noSsh,
    contextsFile: io.contextsFile || path.join(os.tmpdir(), 'nonexistent-clodexctl', 'contexts.json'),
    ...io,
  });
  return { code, stdout, stderr };
}
function tmpCtxFile() { return path.join(mkTmpRoot('clodexctl-helm-t-'), 'contexts.json'); }

test('deploy helm happy path: preflight→mint→helm→ctx (kubectl kind + token)→verify', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  let verifiedWith = null;
  const { code, stdout } = await cli(['deploy', 'node', 'mynode', '--helm'], {
    execFn: fakeK8s(rec),
    probeHelm: async (entry, token) => { verifiedWith = { entry, token }; return { app: 'clodex', host: 'mynode', version: '9.9.9', caps: [] }; },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  // preflight named the cluster (current-context resolved, echoed).
  assert.match(stdout, /kube context "docker-desktop", namespace "clodex"/);
  assert.match(stdout, /minted a fresh wire token/);
  assert.match(stdout, /context "mynode" saved/);
  assert.match(stdout, /verified — clodex host=mynode version=9\.9\.9/);
  // helm argv: packaged chart, release name, set-file PATH — and the token
  // VALUE appears NOWHERE in the argv.
  assert.strictEqual(rec.helmArgs[2], 'mynode');
  assert.strictEqual(rec.helmArgs[3], D.helmChartPath());
  const wireTok = rec.setFiles['secrets.wireToken'];
  assert.match(wireTok, /^[0-9a-f]{48}$/);
  assert.ok(!rec.helmArgs.some((a) => a.includes(wireTok)), 'token value never in argv');
  assert.strictEqual(rec.setFileModes['secrets.wireToken'], 0o600);
  // token value never printed either.
  assert.ok(!stdout.includes(wireTok), 'token value never in output');
  // verify used the FRESH kubectl entry + the minted token.
  assert.deepStrictEqual(verifiedWith.entry.kubectl, { target: 'svc/mynode', namespace: 'clodex', context: 'docker-desktop' });
  assert.strictEqual(verifiedWith.token, wireTok);
  // saved ctx: kubectl kind, svc target, token; default port → no remotePort;
  // webPort = the image's fixed 8080 (the Service now publishes it, so
  // `clodexctl web` resolves to 8080 instead of the unexposed 7901 fallback).
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts.mynode, {
    kubectl: { target: 'svc/mynode', namespace: 'clodex', context: 'docker-desktop' },
    webPort: 8080,
    token: wireTok,
    // deploy (t54): the three names a helm upgrade addresses the release by.
    // `release` equals the ctx key today and is stored anyway — a ctx rename
    // must not silently retarget the upgrade.
    deploy: { flavor: 'helm', release: 'mynode', namespace: 'clodex', kubeContext: 'docker-desktop' },
  });
  assert.strictEqual(saved.current, 'mynode');
  // only vendor CLIs were ever exec'd.
  assert.ok(!rec.calls.some(([c]) => c !== 'helm' && c !== 'kubectl'), 'only vendor CLIs called');
  // token tempfile is GONE after success (finally cleanup).
  assert.ok(!fs.existsSync(rec.setFilePaths['secrets.wireToken']), 'wire-token tempfile removed');
});

test('deploy helm: namespace created when absent; --namespace/--kube-context/--port flow through', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--namespace', 'agents', '--kube-context', 'prod', '--port', '8100'], {
    execFn: fakeK8s(rec, { nsExists: false }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  // create namespace ran (get failed first).
  assert.ok(rec.calls.some((c) => c[0] === 'kubectl' && c.includes('create') && c.includes('agents')));
  assert.match(stdout, /namespace "agents" created/);
  // --kube-context given → NO current-context lookup.
  assert.ok(!rec.calls.some((c) => c.join(' ').includes('current-context')));
  assert.match(rec.helmArgs.join(' '), /--namespace agents/);
  assert.match(rec.helmArgs.join(' '), /--kube-context prod/);
  assert.match(rec.helmArgs.join(' '), /--set wirePort=8100/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(saved.contexts.n.kubectl, { target: 'svc/n', namespace: 'agents', context: 'prod' });
  assert.strictEqual(saved.contexts.n.remotePort, 8100);
});

test('deploy helm: --set web.enabled=false → no webPort saved (chart publishes no web port)', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code } = await cli(['deploy', 'node', 'n', '--helm', '--set', 'web.enabled=false'], {
    execFn: fakeK8s(rec),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  // web off → the Service has no web port, so `clodexctl web` must NOT resolve
  // a webPort (it would fall to 7901, which isn't exposed either — no GUI to reach).
  assert.strictEqual(saved.contexts.n.webPort, undefined);
  assert.strictEqual(saved.contexts.n.token, rec.setFiles['secrets.wireToken']);
});

test('deploy helm: existing release REUSES its Secret token (no rotation under a live ctx)', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const existing = 'e'.repeat(48);
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm'], {
    // secret value carries the trailing newline a real token file usually has —
    // the reuse path must trim it (the bearer-corruption trap).
    execFn: fakeK8s(rec, { releaseExists: true, secretB64: Buffer.from(existing + '\n').toString('base64') }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /reusing existing release token/);
  assert.doesNotMatch(stdout, /minted a fresh/);
  // the reused token (trimmed) rode the set-file and landed in the ctx.
  assert.strictEqual(rec.setFiles['secrets.wireToken'], existing);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.n.token, existing);
});

test('deploy helm: flagless re-run PRESERVES the release oauth token (Secret would otherwise drop the key)', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const wire = 'e'.repeat(48);
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm'], {   // NO --claude-token-file
    execFn: fakeK8s(rec, {
      releaseExists: true,
      secretB64: Buffer.from(wire).toString('base64'),
      oauthB64: Buffer.from('sk-oauth-prev\n').toString('base64'),   // trailing newline trimmed
    }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /preserving existing claude oauth token/);
  // the preserved value re-rode --set-file (0600 tempfile), symmetric with wire.
  assert.strictEqual(rec.setFiles['secrets.oauthToken'], 'sk-oauth-prev');
  assert.strictEqual(rec.setFileModes['secrets.oauthToken'], 0o600);
  assert.ok(!rec.helmArgs.some((a) => a.includes('sk-oauth-prev')), 'oauth value never in argv');
  assert.doesNotMatch(stdout, /sk-oauth-prev/);
  assert.ok(!fs.existsSync(rec.setFilePaths['secrets.oauthToken']), 'oauth tempfile removed');
});

test('deploy helm: flagless re-run with NO oauth key in the Secret stages no oauth (empty jsonpath, no error)', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--no-ctx'], {
    execFn: fakeK8s(rec, { releaseExists: true, secretB64: Buffer.from('e'.repeat(48)).toString('base64'), oauthB64: null }),
    probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.setFiles['secrets.oauthToken'], undefined);
  assert.doesNotMatch(rec.helmArgs.join(' '), /oauthToken/);
  assert.doesNotMatch(stdout, /preserving existing claude oauth/);
});

// ── t54: the carry-forward ───────────────────────────────────────────────────
//
// Until t54, a re-run built a fresh value set from THIS run's flags alone, so
// every non-token override the operator had ever set fell back to the chart
// default: a pinned image.tag, a storageClassName, a resources bump. Tokens
// were the one exception (carried by hand above). Now the prior USER-SUPPLIED
// values are read back off the release and re-applied.
//
// The two directions precedence can break each get a test, and they are
// genuinely different failures: carrying nothing is the silent revert, and
// carrying too eagerly means a flag typed on THIS run does nothing.

test('deploy helm: helmGetValuesArgs has NO -a — user-supplied values only, never the computed set', () => {
  const a = D.helmGetValuesArgs({ name: 'n', namespace: 'ns', kubeContext: 'c' });
  // The -a check comes FIRST, before the exact-argv equality below: an argv
  // diff would fail on this too, but it would report "these two arrays differ"
  // where the thing that matters is WHY. -a/--all dumps the COMPUTED set (chart
  // defaults merged in), and re-applying THAT as an override freezes every
  // chart default at the values of the day the release was last touched —
  // including image.tag, which t53 made the authoritative version pin. That is
  // the --reuse-values defect arriving by another route.
  assert.ok(!a.includes('-a') && !a.includes('--all'),
    'helm get values must NEVER ask for the computed set (-a/--all): re-applying chart defaults as overrides freezes them forever, which is precisely the --reuse-values defect this read-back exists to avoid');
  assert.deepStrictEqual(a, ['helm', 'get', 'values', 'n', '--namespace', 'ns', '--kube-context', 'c', '-o', 'json']);
  assert.ok(!D.helmGetValuesArgs({ name: 'n', namespace: 'ns' }).includes('--kube-context'));
});

test('parseCarriedValues: helm\'s empty renderings, the secrets drop, and a non-object refusal', () => {
  // `null` is what helm prints for a release with no overrides; empty stdout is
  // the same statement. Neither is a parse failure.
  for (const empty of ['null', '', '   ', null]) {
    assert.deepStrictEqual(D.parseCarriedValues(empty), { values: {}, carried: [], dropped: [] });
  }
  const r = D.parseCarriedValues(JSON.stringify({ image: { tag: '4.5.0' }, secrets: { wireToken: 'SECRET' }, wirePort: 8100 }));
  // secrets.* is dropped: --set-file makes the token part of the release's
  // user-supplied values, so the read-back hands the VALUE back, and the log
  // line below names what was carried. The Secret read-back owns that value.
  assert.deepStrictEqual(r.values, { image: { tag: '4.5.0' }, wirePort: 8100 });
  assert.deepStrictEqual(r.carried.sort(), ['image', 'wirePort']);
  assert.deepStrictEqual(r.dropped, ['secrets']);
  assert.strictEqual(JSON.stringify(r.values).includes('SECRET'), false, 'no secret value survives into the carried set');
  // Garbage and a non-object both REFUSE rather than degrade to "nothing to
  // carry" — that degradation is the silent revert this exists to prevent.
  assert.throws(() => D.parseCarriedValues('{not json'), /could not parse the release's prior values/);
  assert.throws(() => D.parseCarriedValues('[1,2]'), /not a JSON object \(got an array\)/);
});

test('deploy helm re-run: a prior override SURVIVES (the silent revert, direction 1)', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm'], {   // NO flags: the flagless re-run
    execFn: fakeK8s(rec, {
      releaseExists: true,
      secretB64: Buffer.from('e'.repeat(48)).toString('base64'),
      // the operator pinned an image tag and a storage class on an earlier run
      priorValues: { image: { tag: '4.5.0' }, persistence: { storageClassName: 'gp3' } },
    }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  // The carried set reached helm as a --values file, with the pin intact. Note
  // the ASSERTION IS ON THE FILE'S BYTES, not on the flag's presence: a
  // --values pointing at an empty object would satisfy "we passed a file" and
  // still revert every override.
  const carried = rec.valuesPaths.filter((p) => /carried-values\.json$/.test(p));
  assert.strictEqual(carried.length, 1, 'exactly one carried-values file');
  assert.deepStrictEqual(JSON.parse(rec.valuesBodies[carried[0]]), {
    image: { tag: '4.5.0' }, persistence: { storageClassName: 'gp3' },
  });
  // and the operator is TOLD, by key name — a silent carry-forward is the same
  // class of invisible behaviour as the silent revert.
  assert.match(stdout, /carrying forward your prior values: image, persistence/);
  // NOT --reuse-values, whose whole defect is that it also freezes chart defaults.
  assert.ok(!rec.helmArgs.includes('--reuse-values'), 'never --reuse-values');
  assert.ok(!rec.helmArgs.includes('--reset-then-reuse-values'), 'nor the 3.14+ flag we cannot require');
  // the carried file is cleaned up with the tokens (same tempdir, same finally).
  assert.ok(!fs.existsSync(carried[0]), 'carried-values tempfile removed');
});

test('deploy helm re-run: a flag on THIS run BEATS a carried value (precedence, direction 2)', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'n', '--helm', '--set', 'image.tag=4.6.0', '--values', '/op/mine.yaml', '--no-ctx'], {
    execFn: fakeK8s(rec, {
      releaseExists: true,
      secretB64: Buffer.from('e'.repeat(48)).toString('base64'),
      priorValues: { image: { tag: '4.5.0' } },
    }),
    probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  // --set beats every values file regardless of argv position (helm applies
  // sets after all files — verified against helm v4.1.0, not assumed), so the
  // carried tag loses to the flag by helm's own rule.
  assert.ok(rec.helmArgs.includes('--set') && rec.helmArgs.includes('image.tag=4.6.0'));
  // The operator's OWN --values file is the case ordering can break: values
  // files merge left-to-right, later wins, so the carried file must come
  // FIRST. Asserting the index, because "both files are present" is true in the
  // broken ordering too.
  const iCarried = rec.helmArgs.findIndex((a) => /carried-values\.json$/.test(a));
  const iOperator = rec.helmArgs.indexOf('/op/mine.yaml');
  assert.ok(iCarried >= 0 && iOperator >= 0, 'both values files present');
  assert.ok(iCarried < iOperator,
    `the carried file must precede the operator's own --values (got carried@${iCarried}, operator@${iOperator}) — later files win, so this order is the difference between "your prior values are a fallback" and "your prior values override the file you just passed"`);
});

test('deploy helm re-run: carried wirePort/web.enabled follow through to the SAVED CTX, and a flag still wins', async () => {
  // The half that is easy to miss: the carry-forward looks finished once helm
  // has the file, but this verb DERIVES two ctx fields from the run's flags.
  // Carrying the release's port without carrying it into the ctx saves a ctx
  // whose transport port-forwards to 7900 — a port the release does not serve.
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code } = await cli(['deploy', 'node', 'n', '--helm'], {   // flagless
    execFn: fakeK8s(rec, {
      releaseExists: true,
      secretB64: Buffer.from('e'.repeat(48)).toString('base64'),
      priorValues: { wirePort: 8100, web: { enabled: false } },
    }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.n.remotePort, 8100,
    'the ctx must name the port the release actually serves, not the default the flags fell back to');
  assert.strictEqual(saved.contexts.n.webPort, undefined,
    'web.enabled=false was carried, so the Service publishes no web port and the ctx must not claim one');

  const recNoReadBack = {};
  const contextsFileNoReadBack = tmpCtxFile();
  const { code: cNoReadBack } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s(recNoReadBack, {
      releaseExists: true,
      secretB64: Buffer.from('e'.repeat(48)).toString('base64'),
      priorValues: { wirePort: 8100 },
      getValuesFailAfterInstall: true,
    }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile: contextsFileNoReadBack,
  });
  assert.strictEqual(cNoReadBack, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFileNoReadBack, 'utf8')).contexts.n.remotePort, 8100,
    'with the post-install read-back failing, only the carry can supply the release\'s wirePort');

  // Same release, but this run says otherwise: the flags win both.
  const rec2 = {};
  const contextsFile2 = tmpCtxFile();
  const { code: c2 } = await cli(['deploy', 'node', 'n', '--helm', '--port', '8200', '--set', 'web.enabled=true'], {
    execFn: fakeK8s(rec2, {
      releaseExists: true,
      secretB64: Buffer.from('e'.repeat(48)).toString('base64'),
      priorValues: { wirePort: 8100, web: { enabled: false } },
    }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile: contextsFile2,
  });
  assert.strictEqual(c2, 0);
  const saved2 = JSON.parse(fs.readFileSync(contextsFile2, 'utf8'));
  assert.strictEqual(saved2.contexts.n.remotePort, 8200, 'this run\'s --port beats the carried wirePort');
  assert.strictEqual(saved2.contexts.n.webPort, 8080, 'this run\'s --set web.enabled=true beats the carried false');
});

test('deploy helm: the saved webPort follows web.port — flag, carried, --values read-back; a bad flag is a usage error', async () => {
  const runOnce = async (argv, opts = {}) => {
    const contextsFile = tmpCtxFile();
    const r = await cli(['deploy', 'node', 'n', '--helm', ...argv], {
      execFn: fakeK8s({}, opts), probeHelm: async () => ({ app: 'clodex' }), contextsFile,
    });
    return { ...r, saved: r.code === 0 ? JSON.parse(fs.readFileSync(contextsFile, 'utf8')) : null };
  };
  const rerun = { releaseExists: true, secretB64: Buffer.from('e'.repeat(48)).toString('base64'), priorValues: { web: { port: 9191 } } };

  const a = await runOnce(['--set', 'web.port=9090']);
  assert.strictEqual(a.code, 0, a.stderr);
  assert.strictEqual(a.saved.contexts.n.webPort, 9090);

  const b = await runOnce([], rerun);
  assert.strictEqual(b.code, 0, b.stderr);
  assert.strictEqual(b.saved.contexts.n.webPort, 9191);

  const bNoReadBack = await runOnce([], { ...rerun, getValuesFailAfterInstall: true });
  assert.strictEqual(bNoReadBack.code, 0, bNoReadBack.stderr);
  assert.strictEqual(bNoReadBack.saved.contexts.n.webPort, 9191);

  const b2 = await runOnce(['--set', 'web.port=9090'], rerun);
  assert.strictEqual(b2.code, 0, b2.stderr);
  assert.strictEqual(b2.saved.contexts.n.webPort, 9090);

  const valuesFile = path.join(mkTmpRoot('clodexctl-helm-t-'), 'values.json');
  fs.writeFileSync(valuesFile, JSON.stringify({ web: { port: 9292 } }));
  const c = await runOnce(['--values', valuesFile]);
  assert.strictEqual(c.code, 0, c.stderr);
  assert.strictEqual(c.saved.contexts.n.webPort, 9292);

  const d = await runOnce(['--set', 'web.port=abc']);
  assert.strictEqual(d.code, EXIT.USAGE);
  assert.match(d.stderr, /web\.port=abc/);

  const d2 = await runOnce(['--set', 'web.port=08080']);
  assert.strictEqual(d2.code, EXIT.USAGE);
  assert.match(d2.stderr, /web\.port=08080/);

  const d3 = await runOnce(['--set', 'web.port=65536']);
  assert.strictEqual(d3.code, EXIT.USAGE);
  assert.match(d3.stderr, /web\.port=65536/);

  const d4 = await runOnce(['--set', 'web.port=0']);
  assert.strictEqual(d4.code, EXIT.USAGE);
  assert.match(d4.stderr, /web\.port=0/);

  const e = await runOnce(['--set', 'image.tag=x,web.port=9090']);
  assert.strictEqual(e.code, 0, e.stderr);
  assert.strictEqual(e.saved.contexts.n.webPort, 9090);

  const f = await runOnce(['--set', 'web.enabled=false,image.tag=x']);
  assert.strictEqual(f.code, 0, f.stderr);
  assert.strictEqual(f.saved.contexts.n.webPort, undefined);

  const g = await runOnce(['--set', 'image.tag=x,secrets.foo=1']);
  assert.strictEqual(g.code, EXIT.USAGE);
  assert.match(g.stderr, /--set secrets\.foo is not allowed/);
});

test('deploy helm re-run: an UNREADABLE prior-values set is a hard error, never a silent revert', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s(rec, {
      releaseExists: true,
      secretB64: Buffer.from('e'.repeat(48)).toString('base64'),
      getValuesFail: 'Error from server (Forbidden): secrets is forbidden',
    }),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  // The only other branch is "proceed with no carried values" — i.e. perform
  // the exact silent revert, at the moment we have the most evidence something
  // is wrong. Same posture as the wire-token read-back, which hard-errors
  // rather than mint fresh.
  assert.strictEqual(code, EXIT.SERVER,
    `an unreadable prior-values set must ABORT (exit ${EXIT.SERVER}); exit ${code} means the run continued and deployed a value set with every operator override missing — the silent revert, performed at the moment we had the most evidence something was wrong`);
  assert.match(stderr, /prior values could not be read/);
  assert.match(stderr, /would silently revert every override you set/);
  // and nothing was deployed or saved on the way out.
  assert.ok(!rec.helmArgs, 'helm upgrade never ran');
  assert.ok(!fs.existsSync(contextsFile), 'no ctx written');
});

test('deploy helm FRESH install: no read-back at all (there is no release to read)', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--no-ctx'], {
    execFn: fakeK8s(rec),   // releaseExists: false
    probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  const upgradeAt = rec.calls.findIndex((c) => c[0] === 'helm' && c[1] === 'upgrade');
  assert.ok(!rec.calls.slice(0, upgradeAt).some((c) => c.join(' ').includes('get values')), 'no pre-upgrade get values on a fresh install');
  assert.doesNotMatch(stdout, /carrying forward/);
  assert.doesNotMatch(rec.helmArgs.join(' '), /carried-values/);
});

test('deploy helm re-run with NO prior overrides: says so, and passes no empty values file', async () => {
  const rec = {};
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--no-ctx'], {
    execFn: fakeK8s(rec, { releaseExists: true, secretB64: Buffer.from('e'.repeat(48)).toString('base64'), priorValues: null }),
    probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /no prior values to carry forward/);
  assert.doesNotMatch(rec.helmArgs.join(' '), /carried-values/);
});

test('deploy helm re-run: the release\'s own token is NOT re-applied through values (secrets stay the Secret\'s)', async () => {
  const rec = {};
  const wire = 'e'.repeat(48);
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--no-ctx'], {
    execFn: fakeK8s(rec, {
      releaseExists: true,
      secretB64: Buffer.from(wire).toString('base64'),
      // --set-file put the token into the release's user-supplied values, so
      // this is what a REAL `helm get values` hands back on any release this
      // verb installed. It must not survive into the carried file or the log.
      priorValues: { secrets: { wireToken: wire }, image: { tag: '4.5.0' } },
    }),
    probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  const carried = rec.valuesPaths.filter((p) => /carried-values\.json$/.test(p));
  assert.strictEqual(carried.length, 1);
  const body = rec.valuesBodies[carried[0]];
  assert.ok(!body.includes(wire), 'the token value never reaches a file we wrote from values');
  assert.deepStrictEqual(JSON.parse(body), { image: { tag: '4.5.0' } });
  assert.ok(!stdout.includes(wire), 'token value never printed');
  assert.match(stdout, /not carried \(owned by the release Secret[^)]*\): secrets/);
});

test('deploy helm: --claude-token-file on re-run WINS over the release oauth (rotation path)', async () => {
  const rec = {};
  const dir = mkTmpRoot('clodexctl-helm-tok-');
  const tf = path.join(dir, 'tok'); fs.writeFileSync(tf, 'sk-oauth-new\n');
  const { code } = await cli(['deploy', 'node', 'n', '--helm', '--claude-token-file', tf, '--no-ctx'], {
    execFn: fakeK8s(rec, {
      releaseExists: true,
      secretB64: Buffer.from('e'.repeat(48)).toString('base64'),
      oauthB64: Buffer.from('sk-oauth-prev').toString('base64'),
    }),
    probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.setFiles['secrets.oauthToken'], 'sk-oauth-new');
  // the flagged run never even reads the oauth key (flag wins outright) —
  // check kubectl secret-get calls only (the helm argv's tempfile is named
  // oauth-token too).
  assert.ok(!rec.calls.some((c) => c[0] === 'kubectl' && c.includes('secret') && c.join(' ').includes('{.data.oauth-token}')),
    'no oauth Secret read when flag present');
});

test('deploy helm: helm status failing for a NON-not-found reason → hard error, never a silent fresh mint', async () => {
  const rec = {};
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s(rec, { statusFail: 'Error: Kubernetes cluster unreachable: Get "https://…": dial tcp: connect: connection refused' }),
    probeHelm: async () => { throw new Error('should not verify'); },
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stderr, /could not determine whether release "n" exists/);
  assert.match(stderr, /check cluster access/);
  // never reached helm upgrade — no fresh token rode anywhere.
  assert.strictEqual(rec.helmArgs, undefined);
  assert.doesNotMatch(stderr, /[0-9a-f]{48}/);
});

test('deploy helm: release exists but its Secret is unreadable → SERVER error naming the operator-managed mode', async () => {
  const rec = {};
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s(rec, { releaseExists: true, secretB64: null }),
    probeHelm: async () => { throw new Error('should not verify'); },
  });
  assert.strictEqual(code, EXIT.SERVER);
  assert.match(stderr, /wire token could not be read/);
  assert.match(stderr, /existingSecret/);
  // never reached helm upgrade (no silent rotation attempt).
  assert.strictEqual(rec.helmArgs, undefined);
});

test('deploy helm --claude-token-file: extracted value staged 0600 → --set-file, never argv/stdout', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const dir = mkTmpRoot('clodexctl-helm-tok-');
  const tf = path.join(dir, 'tok');
  // env-file format: the EXTRACTED value must ride, not the raw file bytes.
  fs.writeFileSync(tf, '# auth\nCLAUDE_CODE_OAUTH_TOKEN=sk-oauth-secret\n');
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--claude-token-file', tf], {
    execFn: fakeK8s(rec),
    probeHelm: async () => ({ app: 'clodex' }),
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(rec.setFiles['secrets.oauthToken'], 'sk-oauth-secret');
  assert.strictEqual(rec.setFileModes['secrets.oauthToken'], 0o600);
  // the VALUE is nowhere in argv (only the tempfile path) nor in output.
  assert.ok(!rec.helmArgs.some((a) => a.includes('sk-oauth-secret')));
  assert.doesNotMatch(stdout, /sk-oauth-secret/);
  assert.match(stdout, /claude token staged .*redacted/);
});

test('deploy helm: bad release name (dots/underscore/uppercase) → USAGE, nothing runs', async () => {
  for (const bad of ['My.Node', 'a_b', 'UPPER']) {
    let ran = false;
    const { code, stderr } = await cli(['deploy', 'node', bad, '--helm'], {
      execFn: async () => { ran = true; return { stdout: '' }; },
      probeHelm: async () => ({}),
    });
    assert.strictEqual(code, EXIT.USAGE, bad);
    assert.match(stderr, /bad release name/);
    assert.match(stderr, /DNS-1123/);
    assert.strictEqual(ran, false);
  }
});

test('deploy node --helm: no name → USAGE', async () => {
  const { code, stderr } = await cli(['deploy', 'node', '--helm'], { execFn: async () => ({ stdout: '' }) });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /deploy node needs a name/);
});

test('deploy helm --dry-run: plan only — cluster/ns/release/chart/ctx entry, claude by presence, nothing runs', async () => {
  let ran = false;
  const contextsFile = tmpCtxFile();
  const dir = mkTmpRoot('clodexctl-helm-tok-');
  const tf = path.join(dir, 'tok'); fs.writeFileSync(tf, 'sk-drysecret\n');
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--kube-context', 'prod', '--claude-token-file', tf, '--dry-run'], {
    execFn: async () => { ran = true; return { stdout: '' }; },
    probeHelm: async () => { throw new Error('should not verify'); },
    contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(ran, false);
  assert.match(stdout, /dry-run — would deploy release "n"/);
  assert.match(stdout, /namespace {2}clodex/);
  assert.match(stdout, /kube-ctx {3}prod/);
  assert.match(stdout, new RegExp(`chart\\s+${D.helmChartPath().replace(/[/\\]/g, '.')}`));
  assert.match(stdout, /claude .*redacted/);
  assert.match(stdout, /context n \(kubectl svc\/n -n clodex/);
  assert.doesNotMatch(stdout, /sk-drysecret/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy helm --json --dry-run: the ctxEntry preview carries webPort unless web is disabled', async () => {
  const preview = async (extra) => {
    const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '-o', 'json', '--dry-run', ...extra], {
      execFn: async () => { throw new Error('should not run'); }, probeHelm: async () => { throw new Error('should not verify'); }, contextsFile: tmpCtxFile(),
    });
    assert.strictEqual(code, 0);
    return stdout.trim().split('\n').map((l) => JSON.parse(l)).find((o) => o.type === 'dry-run').ctxEntry;
  };
  assert.strictEqual((await preview([])).webPort, 8080);
  assert.strictEqual((await preview(['--set', 'web.port=9090'])).webPort, 9090);
  assert.strictEqual('webPort' in (await preview(['--set', 'web.enabled=false'])), false);
});

test('deploy helm: helm failure mid---wait → SERVER + "exists; fix and re-run" honesty, no ctx/verify', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  let verified = false;
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s(rec, { helmFail: 'Error: timed out waiting for the condition' }),
    probeHelm: async () => { verified = true; return {}; },
    contextsFile,
  });
  assert.strictEqual(code, EXIT.SERVER);
  assert.match(stderr, /timed out waiting/);           // helm's own stderr relayed
  assert.match(stderr, /partial state .*re-run/);      // no auto-rollback; upgrade in place
  assert.match(stderr, /helm status n -n clodex/);
  assert.doesNotMatch(stderr, /[0-9a-f]{48}/);         // token never rides the error
  assert.strictEqual(verified, false);
  assert.strictEqual(fs.existsSync(contextsFile), false);
  // token tempfile is GONE even on the failure path (finally cleanup).
  assert.ok(!fs.existsSync(rec.setFilePaths['secrets.wireToken']), 'wire-token tempfile removed on failure');
});

test('deploy helm: an SSA field conflict REPLACES the re-run hint (t56)', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  // The operator's real failure, verbatim — hand-edited image tag, so
  // "kubectl-edit" owns the field helm needs.
  const conflict = 'Error: UPGRADE FAILED: conflict occurred while applying object clodex/clodex apps/v1, Kind=StatefulSet: Apply failed with 1 conflict: conflict with "kubectl-edit" using apps/v1: .spec.template.spec.containers[name="clodex"].image';
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s(rec, { helmFail: conflict }),
    probeHelm: async () => ({}),
    contextsFile,
  });
  assert.strictEqual(code, EXIT.SERVER);
  assert.match(stderr, /conflict with "kubectl-edit"/, "helm's own stderr is still relayed — we add to it, never replace it");
  assert.match(stderr, /--force-conflicts/, 'and the actionable hint must be there');
  // The POINT of the whole change: the generic hint must be GONE for this case.
  // "fix the cause and re-run: the same command upgrades in place" is false
  // here — the same command fails identically every time, and an operator who
  // believes it burns their afternoon proving it.
  assert.doesNotMatch(stderr, /partial state/,
    'the generic "partial state, fix and re-run" hint must NOT appear for a conflict — nothing is partial, and re-running is precisely what cannot work');
});

test('deploy helm: --force-conflicts reaches helm, and is absent without the flag (t56)', async () => {
  const withFlag = {};
  const { code } = await cli(['deploy', 'node', 'n', '--helm', '--force-conflicts'], {
    execFn: fakeK8s(withFlag), probeHelm: async () => ({}), contextsFile: tmpCtxFile(),
  });
  // Checked BEFORE the argv: --force-conflicts is a BARE boolean, and a parser
  // that has not been told so consumes the next argv item as its value (or
  // rejects the flag outright) — helm then never runs at all, and asserting on
  // an argv that was never built would report a crash instead of the cause.
  assert.strictEqual(code, EXIT.OK,
    '--force-conflicts must PARSE as a boolean flag — if it is not declared as one the deploy fails before helm is reached');
  assert.ok(withFlag.helmArgs && withFlag.helmArgs.includes('--force-conflicts'),
    'the flag must reach the real helm argv, not just the dry-run preview');

  const without = {};
  await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s(without), probeHelm: async () => ({}), contextsFile: tmpCtxFile(),
  });
  assert.ok(!without.helmArgs.includes('--force-conflicts'),
    'and a plain deploy must never force — this is the pin against the flag leaking into the default path');
});

test('deploy helm: verify failure → nonzero exit; ctx already saved, message points at describe node --test', async () => {
  const { CliError } = require('../src/errors');
  const contextsFile = tmpCtxFile();
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s({}),
    probeHelm: async () => { throw new CliError(EXIT.CONNECT, 'tunnel did not open a local port within 10s'); },
    contextsFile,
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stdout, /helm --wait passed.*did not answer through kubectl port-forward/);
  assert.match(stderr, /context was saved.*describe node .*--test --verbose/);
  assert.doesNotMatch(stderr, /[0-9a-f]{48}/);   // token never rides the error
  // ctx upsert happened BEFORE verify — the release is live, keep the handle.
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.ok(saved.contexts.n.kubectl);
});

test('deploy helm: verify failure with a SKIPPED ctx (collision, no --force) says NOT saved, not "saved"', async () => {
  const { CliError } = require('../src/errors');
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { n: { url: 'http://old' } } }));
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: fakeK8s({}),
    probeHelm: async () => { throw new CliError(EXIT.CONNECT, 'tunnel did not open a local port within 10s'); },
    contextsFile,
  });
  assert.strictEqual(code, EXIT.CONNECT);
  // the hint must NOT point at the (old) saved entry.
  assert.match(stderr, /context was NOT saved/);
  assert.match(stderr, /--force/);
  assert.doesNotMatch(stderr, /context was saved/);
  assert.doesNotMatch(stderr, /[0-9a-f]{48}/);
  // the old entry is untouched.
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n.url, 'http://old');
});

test('deploy helm --no-ctx: verifies but saves nothing', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '--no-ctx'], {
    execFn: fakeK8s({}), probeHelm: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0);
  assert.match(stdout, /verified/);
  assert.doesNotMatch(stdout, /context .* saved/);
  assert.strictEqual(fs.existsSync(contextsFile), false);
});

test('deploy helm: ctx collision kept unless --force (verify still runs on the fresh entry)', async () => {
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { n: { url: 'http://old' } } }));
  let probed = 0;
  const skip = await cli(['deploy', 'node', 'n', '--helm'], { execFn: fakeK8s({}), probeHelm: async () => { probed++; return { app: 'clodex' }; }, contextsFile });
  assert.strictEqual(skip.code, 0);
  assert.match(skip.stdout, /already exists — kept it/);
  assert.strictEqual(probed, 1);   // verify ran against the fresh entry regardless
  assert.strictEqual(JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n.url, 'http://old');
  const force = await cli(['deploy', 'node', 'n', '--helm', '--force'], { execFn: fakeK8s({}), probeHelm: async () => ({ app: 'clodex' }), contextsFile });
  assert.strictEqual(force.code, 0);
  assert.match(force.stdout, /context "n" updated/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n;
  assert.deepStrictEqual(saved.kubectl, { target: 'svc/n', namespace: 'clodex', context: 'docker-desktop' });
  assert.match(saved.token, /^[0-9a-f]{48}$/);
});

test('deploy helm --ctx saves under that name and leaves a context named after the release alone (t2045)', async () => {
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  const ssm = { ssm: { target: 'i-0abc' }, token: 'LIVE-SSM', deploy: { flavor: 'ssm' } };
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'mynode', contexts: { mynode: ssm, prod: { url: 'http://old' } } }));
  const r = await cli(['deploy', 'node', 'mynode', '--helm', '--ctx', 'prod', '--force'], { execFn: fakeK8s({}), probeHelm: async () => ({ app: 'clodex' }), contextsFile });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /context "prod" updated — you can now: clodexctl --ctx prod get sessions/);
  const after = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(after.contexts.mynode, ssm);
  assert.deepStrictEqual(after.contexts.prod.kubectl, { target: 'svc/mynode', namespace: 'clodex', context: 'docker-desktop' });
  assert.deepStrictEqual(after.contexts.prod.deploy, { flavor: 'helm', release: 'mynode', namespace: 'clodex', kubeContext: 'docker-desktop' });
  const dry = await cli(['deploy', 'node', 'mynode', '--helm', '--ctx', 'prod', '--dry-run'], { execFn: async () => { throw new Error('nothing runs'); }, contextsFile });
  assert.strictEqual(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /would deploy release "mynode"/);
  assert.match(dry.stdout, /context prod \(kubectl svc\/mynode/);
  const bad = await cli(['deploy', 'node', 'mynode', '--helm', '--ctx', '..'], { execFn: async () => { throw new Error('nothing runs'); }, contextsFile });
  assert.strictEqual(bad.code, EXIT.USAGE);
  assert.match(bad.stderr, /bad --ctx "\.\."/);
});

test('deploy helm --json: NDJSON step/ok/log + context + verify, no token leak', async () => {
  const contextsFile = tmpCtxFile();
  const { code, stdout } = await cli(['deploy', 'node', 'n', '--helm', '-o', 'json'], {
    execFn: fakeK8s({}), probeHelm: async () => ({ app: 'clodex', host: 'n', version: '1.0', caps: [] }), contextsFile,
  });
  assert.strictEqual(code, 0);
  const objs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  for (const n of ['preflight', 'token', 'helm', 'verify']) {
    assert.ok(objs.some((o) => o.type === 'step' && o.name === n), `step ${n}`);
    assert.ok(objs.some((o) => o.type === 'ok' && o.name === n), `ok ${n}`);
  }
  assert.ok(objs.some((o) => o.type === 'context' && o.action === 'added' && o.name === 'n'));
  assert.deepStrictEqual(objs[objs.length - 1], { type: 'verify', ok: true, host: 'n', version: '1.0', caps: [] });
  assert.doesNotMatch(stdout, /[0-9a-f]{48}/);
});

test('deploy helm --set repeatable + --values repeatable ride through to helm', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'n', '--helm', '--set', 'persistence.enabled=false', '--set', 'image.tag=v9', '--values', '/v/f.yaml', '--values', '/v/g.yaml', '--no-ctx'], {
    execFn: fakeK8s(rec), probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);
  const j = rec.helmArgs.join(' ');
  assert.match(j, /--set persistence\.enabled=false/);
  assert.match(j, /--set image\.tag=v9/);
  assert.match(j, /--values \/v\/f\.yaml --values \/v\/g\.yaml/);
});

test('deploy helm --set secrets.* is rejected (argv secret + minted-token override footgun)', async () => {
  for (const bad of ['secrets.wireToken=abc', 'secrets.oauthToken=xyz', 'secrets.existingSecret=mine']) {
    let ran = false;
    const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm', '--set', bad], {
      execFn: async () => { ran = true; return { stdout: '' }; },
      probeHelm: async () => ({}),
    });
    assert.strictEqual(code, EXIT.USAGE, bad);
    assert.match(stderr, /--set secrets\./);
    assert.match(stderr, /never ride argv/);
    // the VALUE half never echoes back (only the key is named).
    assert.doesNotMatch(stderr, /abc|xyz|mine/);
    assert.strictEqual(ran, false);
  }
});

test('deploy helm: a lost namespace-create race (AlreadyExists) is tolerated', async () => {
  const rec = {};
  const { code } = await cli(['deploy', 'node', 'n', '--helm', '--no-ctx'], {
    execFn: fakeK8s(rec, { nsExists: false, nsCreateFail: 'Error from server (AlreadyExists): namespaces "clodex" already exists' }),
    probeHelm: async () => ({ app: 'clodex' }),
  });
  assert.strictEqual(code, 0);   // the namespace exists — the state we wanted
  assert.ok(rec.helmArgs, 'helm upgrade still ran');
});

test('deploy helm: missing helm binary (ENOENT) → CONNECT with the vendor-CLI hint', async () => {
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], {
    execFn: async (cmd) => { const e = new Error(`spawn ${cmd} ENOENT`); e.code = 'ENOENT'; throw e; },
    probeHelm: async () => ({}),
  });
  assert.strictEqual(code, EXIT.CONNECT);
  assert.match(stderr, /helm: command not found — is helm installed and on PATH\?/);
});

// ── dispatch: --helm routes to the helm flavor ───────────────────────────────

test('deploy node --helm routes to the helm flavor', async () => {
  // "My.Node" passes the generic node-name shape but is an invalid helm release
  // name — so the "bad release name" USAGE error proves the helm validator ran.
  const { code, stderr } = await cli(['deploy', 'node', 'My.Node', '--helm'], { execFn: async () => ({ stdout: '' }) });
  assert.strictEqual(code, EXIT.USAGE);
  assert.match(stderr, /bad release name/);
});

test('a node literally NAMED helm still routes on the flag, not the name', async () => {
  const contextsFile = tmpCtxFile();
  fs.writeFileSync(contextsFile, JSON.stringify({ current: null, contexts: { helm: { ssh: 'user@box' } } }));
  const { code } = await cli(['deploy', 'node', 'helm', '--ssh', 'user@box'], {
    contextsFile,
    spawnFn: () => { const e = new Error('spawn ssh ENOENT'); e.code = 'ENOENT'; throw e; },
  });
  assert.strictEqual(code, EXIT.CONNECT);   // ssh flavor's "could not start ssh"
});

test('deploy helm: a this-run --set wirePort=N reaches the saved ctx as remotePort', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  let seen = null;
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm', '--set', 'wirePort=7950'], {
    execFn: fakeK8s(rec), probeHelm: async (e) => { seen = e; return { app: 'clodex' }; }, contextsFile,
  });
  assert.strictEqual(code, 0, stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.n.remotePort, 7950);
  assert.strictEqual(seen.remotePort, 7950);
});

test('deploy helm: web.enabled=false from a this-run --values file leaves no webPort on the ctx', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const valuesFile = path.join(mkTmpRoot('clodexctl-helm-t-'), 'values.json');
  fs.writeFileSync(valuesFile, JSON.stringify({ web: { enabled: false } }));
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm', '--values', valuesFile], {
    execFn: fakeK8s(rec), probeHelm: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0, stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.n.webPort, undefined);
});

test('deploy helm: --port still wins over the read-back wirePort, and web stays on by default', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm', '--port', '8200'], {
    execFn: fakeK8s(rec), probeHelm: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0, stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.n.remotePort, 8200);
  assert.strictEqual(saved.contexts.n.webPort, 8080);
});

test('deploy helm: a failed post-install read-back is not fatal and keeps the flag-derived ports and web state', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  const { code, stdout, stderr } = await cli(['deploy', 'node', 'n', '--helm', '--port', '8200', '--set', 'web.enabled=false'], {
    execFn: fakeK8s(rec, { getValuesFail: 'Error: boom' }), probeHelm: async () => ({ app: 'clodex' }), contextsFile,
  });
  assert.strictEqual(code, 0, stderr);
  assert.match(stdout, /could not read back the installed values/);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.strictEqual(saved.contexts.n.remotePort, 8200);
  assert.strictEqual(saved.contexts.n.webPort, undefined);
});

test('deploy helm saves into the contexts file as it is at save time, not the copy read before the deploy', async () => {
  const rec = {};
  const contextsFile = tmpCtxFile();
  fs.mkdirSync(path.dirname(contextsFile), { recursive: true });
  fs.writeFileSync(contextsFile, JSON.stringify({ current: 'x', contexts: { x: { url: 'http://x' } } }));
  const inner = fakeK8s(rec);
  const execFn = async (cmd, args) => {
    if (cmd === 'helm' && args[0] === 'upgrade') {
      fs.writeFileSync(contextsFile, JSON.stringify({ current: 'b', contexts: { x: { url: 'http://x' }, b: { url: 'http://b' } } }));
    }
    return inner(cmd, args);
  };
  const { code, stderr } = await cli(['deploy', 'node', 'n', '--helm'], { execFn, probeHelm: async () => ({ app: 'clodex' }), contextsFile });
  assert.strictEqual(code, 0, stderr);
  const saved = JSON.parse(fs.readFileSync(contextsFile, 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.contexts).sort(), ['b', 'n', 'x']);
  assert.strictEqual(saved.current, 'b');
});

test('deploy helm: a signal reap during helm removes the token tempdir (t2041)', async () => {
  const T = require('../src/transport');
  const rec = {};
  const base = fakeK8s(rec);
  let dir = null, existedBefore = null, goneAfterReap = null;
  const execFn = async (cmd, args) => {
    const r = await base(cmd, args);
    if (cmd === 'helm' && args[0] === 'upgrade') {
      dir = path.dirname(rec.setFilePaths['secrets.wireToken']);
      existedBefore = fs.existsSync(dir);
      T.reapAll();
      goneAfterReap = !fs.existsSync(dir);
    }
    return r;
  };
  const { code } = await cli(['deploy', 'node', 'mynode', '--helm'], {
    execFn,
    probeHelm: async () => ({ app: 'clodex', host: 'mynode', version: '9.9.9', caps: [] }),
    contextsFile: tmpCtxFile(),
  });
  assert.strictEqual(code, 0);
  assert.match(path.basename(dir), /^clodexctl-helm-/);
  assert.strictEqual(existedBefore, true);
  assert.strictEqual(goneAfterReap, true);
});

const { CliError: WireError } = require('../src/errors');
const NO_ENROLL = { CLODEX_DEPLOY_NO_ENROLL: '1' };
const TIER_ARGV = ['deploy', 'node', 'n', '--helm', '--namespace', 'clodex', '--kube-context', 'docker-desktop', '--force', '-o', 'json'];
const RELEASE_TOKEN = 'tok-made-up-release';
const HELD_TOKEN = 'tok-made-up-held';
const TOKENLESS = {
  kubectl: { target: 'svc/n', namespace: 'clodex', context: 'docker-desktop' }, webPort: 8080,
  deploy: { flavor: 'helm', release: 'n', namespace: 'clodex', kubeContext: 'docker-desktop' },
};
const OF_OTHER_RELEASE = {
  kubectl: { target: 'svc/other', namespace: 'clodex', context: 'docker-desktop' }, webPort: 8080, token: 'tok-made-up-release',
  deploy: { flavor: 'helm', release: 'other', namespace: 'clodex', kubeContext: 'docker-desktop' },
};
const ENROLL_TAIL = '; owner enrollment required: the saved context "n" holds no wire token that the node accepts. The owner runs this from a terminal: clodexctl patch node --read-wire-token -- n\n';
const collected = [];

async function tierRun({ contexts, env = NO_ENROLL, argv = TIER_ARGV, releaseExists = true, accepts = RELEASE_TOKEN, refuse = null }) {
  const rec = {};
  const sent = [];
  const contextsFile = tmpCtxFile();
  if (contexts) fs.writeFileSync(contextsFile, JSON.stringify({ current: 'n', contexts }));
  const r = await cli(argv, {
    env, contextsFile,
    execFn: fakeK8s(rec, { releaseExists, secretB64: releaseExists ? Buffer.from(RELEASE_TOKEN).toString('base64') : null }),
    probeHelm: async (entry, token) => {
      sent.push(token);
      if (refuse) throw refuse;
      if (token === accepts) return { app: 'clodex', host: 'h', version: '1.0.0', caps: [] };
      throw Object.assign(new WireError(EXIT.AUTH, 'deploy helm (verify) failed: unauthorized'), { status: 401 });
    },
  });
  collected.push(r.stdout, r.stderr);
  const events = argv.includes('json') ? r.stdout.trim().split('\n').map((l) => JSON.parse(l)) : [];
  const saved = fs.existsSync(contextsFile) ? JSON.parse(fs.readFileSync(contextsFile, 'utf8')).contexts.n : undefined;
  return { ...r, rec, sent, events, saved, enrollment: events.filter((e) => e.type === 'enrollment-required'), failed: events.filter((e) => e.type === 'error') };
}

const ENROLLMENT = [{ type: 'enrollment-required', name: 'n' }];
const HELM_ROWS = [
  {
    title: 'a context that holds the working token keeps it and the run ends 0',
    contexts: { n: { ...TOKENLESS, token: 'tok-made-up-release' } },
    saved: { ...TOKENLESS, token: 'tok-made-up-release' }, sent: ['tok-made-up-release'], code: 0, enrollment: [], stderr: '',
  },
  {
    title: 'a context that holds no token gets none',
    contexts: { n: TOKENLESS },
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: `clodexctl: release upgraded${ENROLL_TAIL}`,
  },
  {
    title: 'a context that holds another value keeps that value, and the chart gets the value of the release',
    contexts: { n: { ...TOKENLESS, token: 'tok-made-up-held' } },
    saved: { ...TOKENLESS, token: 'tok-made-up-held' }, sent: ['tok-made-up-held'], code: 4, enrollment: ENROLLMENT, stderr: `clodexctl: release upgraded${ENROLL_TAIL}`,
  },
  {
    title: 'a context of the same name that belongs to another release loses its token',
    contexts: { n: OF_OTHER_RELEASE },
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: `clodexctl: release upgraded${ENROLL_TAIL}`,
  },
  {
    title: 'a context of the same release name in another namespace loses its token',
    contexts: { n: { ...TOKENLESS, token: 'tok-made-up-release', deploy: { ...TOKENLESS.deploy, namespace: 'agents' } } },
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: `clodexctl: release upgraded${ENROLL_TAIL}`,
  },
  {
    title: 'a context of the same release name in another kube context loses its token',
    contexts: { n: { ...TOKENLESS, token: 'tok-made-up-release', deploy: { ...TOKENLESS.deploy, kubeContext: 'prod' } } },
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: `clodexctl: release upgraded${ENROLL_TAIL}`,
  },
  {
    title: 'a context without a deploy record is matched by its kubectl transport',
    contexts: { n: { kubectl: TOKENLESS.kubectl, token: 'tok-made-up-release' } },
    saved: { ...TOKENLESS, token: 'tok-made-up-release' }, sent: ['tok-made-up-release'], code: 0, enrollment: [], stderr: '',
  },
  {
    title: 'a context that names no kube context is matched by a run that names none',
    contexts: { n: { kubectl: { target: 'svc/n', namespace: 'clodex' }, token: 'tok-made-up-release' } },
    argv: ['deploy', 'node', 'n', '--helm', '--namespace', 'clodex', '--force', '-o', 'json'],
    saved: { ...TOKENLESS, token: 'tok-made-up-release' }, sent: ['tok-made-up-release'], code: 0, enrollment: [], stderr: '',
  },
  {
    title: 'a context that names no kube context is not matched by a run that names one',
    contexts: { n: { kubectl: { target: 'svc/n', namespace: 'clodex' }, token: 'tok-made-up-release' } },
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: `clodexctl: release upgraded${ENROLL_TAIL}`,
  },
  {
    title: 'a deploy record with only a flavor beside a kubectl transport in another namespace loses its token',
    contexts: { n: { kubectl: { target: 'svc/n', namespace: 'agents', context: 'docker-desktop' }, token: 'tok-made-up-release', deploy: { flavor: 'helm' } } },
    saved: TOKENLESS, sent: [null], code: 4, enrollment: ENROLLMENT, stderr: `clodexctl: release upgraded${ENROLL_TAIL}`,
  },
  {
    title: 'a deploy record with only a flavor beside the matching kubectl transport keeps its token',
    contexts: { n: { kubectl: { target: 'svc/n', namespace: 'clodex', context: 'docker-desktop' }, token: 'tok-made-up-release', deploy: { flavor: 'helm' } } },
    saved: { ...TOKENLESS, token: 'tok-made-up-release' }, sent: ['tok-made-up-release'], code: 0, enrollment: [], stderr: '',
  },
];
for (const row of HELM_ROWS) {
  test(`deploy helm without enrollment: ${row.title}`, async () => {
    const r = await tierRun({ contexts: row.contexts, argv: row.argv });
    assert.strictEqual(r.stderr, row.stderr);
    assert.strictEqual(r.code, row.code);
    assert.deepStrictEqual(r.saved, row.saved);
    assert.deepStrictEqual(r.sent, row.sent);
    assert.deepStrictEqual(r.enrollment, row.enrollment);
    assert.deepStrictEqual(r.failed, []);
    assert.deepStrictEqual(r.rec.setFiles, { 'secrets.wireToken': 'tok-made-up-release' });
  });
}

test('deploy helm without enrollment: a first install saves the context without the token it made', async () => {
  const r = await tierRun({ contexts: null, releaseExists: false });
  const made = r.rec.setFiles['secrets.wireToken'];
  assert.match(made, /^[0-9a-f]{48}$/);
  assert.strictEqual(r.stderr, `clodexctl: release installed${ENROLL_TAIL}`);
  assert.strictEqual(r.code, 4);
  assert.deepStrictEqual(r.saved, TOKENLESS);
  assert.deepStrictEqual(r.sent, [null]);
  assert.deepStrictEqual(r.enrollment, ENROLLMENT);
  assert.ok(!(r.stdout + r.stderr).includes(made));
});

test('deploy helm without enrollment: a failure that is no 401 ends as verify-failed', async () => {
  const r = await tierRun({ contexts: { n: TOKENLESS }, refuse: new WireError(EXIT.CONNECT, 'cannot reach the engine: made up') });
  assert.strictEqual(r.code, EXIT.CONNECT);
  assert.deepStrictEqual(r.enrollment, []);
  assert.deepStrictEqual(r.failed, [{ type: 'error', reason: 'verify-failed', message: 'cannot reach the engine: made up' }]);
});

test('deploy helm without enrollment: a run that saved no context says so and names no read command', async () => {
  const head = 'clodexctl: release upgraded; owner enrollment required: the node refused a call without a wire token, and this run saved no context';
  const kept = await tierRun({ contexts: { n: OF_OTHER_RELEASE }, argv: TIER_ARGV.filter((a) => a !== '--force') });
  assert.strictEqual(kept.stderr, `${head} for it (name "n" exists). Run the deploy again with --force to overwrite that one\n`);
  assert.deepStrictEqual(kept.saved, OF_OTHER_RELEASE);
  const noCtx = await tierRun({ contexts: null, argv: [...TIER_ARGV, '--no-ctx'] });
  assert.strictEqual(noCtx.stderr, `${head} (--no-ctx). Run the deploy again without --no-ctx\n`);
  assert.strictEqual(noCtx.saved, undefined);
  for (const r of [kept, noCtx]) {
    assert.strictEqual(r.code, 4);
    assert.deepStrictEqual(r.sent, [null]);
    assert.deepStrictEqual(r.enrollment, [{ type: 'enrollment-required', name: null }]);
  }
});

test('deploy helm without enrollment: a kept context of this release is named in the event', async () => {
  const held = { ...TOKENLESS, token: 'tok-made-up-held' };
  const r = await tierRun({ contexts: { n: held }, argv: TIER_ARGV.filter((a) => a !== '--force') });
  assert.ok(r.events.some((e) => e.type === 'context' && e.action === 'skipped'), 'ENTER: the context was kept');
  assert.deepStrictEqual(r.enrollment, [{ type: 'enrollment-required', name: 'n' }]);
  assert.deepStrictEqual([r.stderr, r.code, r.saved], [`clodexctl: release upgraded${ENROLL_TAIL}`, 4, held]);
});

test('deploy helm without enrollment: the text output and the dry run claim no token', async () => {
  const text = await tierRun({ contexts: { n: TOKENLESS }, argv: TIER_ARGV.slice(0, -2) });
  assert.ok(text.stdout.split('\n').includes('context "n" updated'), text.stdout);
  const dry = await tierRun({ contexts: null, argv: [...TIER_ARGV, '--dry-run'] });
  assert.deepStrictEqual(dry.rec.calls, []);
  assert.deepStrictEqual(dry.events[0].ctxEntry, { ...TOKENLESS, token: '<only-one-the-context-holds>' });
  const dryText = await tierRun({ contexts: null, argv: [...TIER_ARGV.slice(0, -2), '--dry-run'] });
  assert.ok(dryText.stdout.split('\n').includes('  context n (kubectl svc/n -n clodex, no wire token is read into it)'), dryText.stdout);
});

test('deploy helm with the switch unset or empty: the token of the release is saved over another value, as before', async () => {
  for (const env of [{}, { CLODEX_DEPLOY_NO_ENROLL: '' }]) {
    const r = await tierRun({ env, contexts: { n: { ...TOKENLESS, token: 'tok-made-up-held' } } });
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(r.saved, { ...TOKENLESS, token: 'tok-made-up-release' });
    assert.deepStrictEqual(r.sent, ['tok-made-up-release']);
    assert.deepStrictEqual(r.enrollment, []);
  }
});

test('deploy helm without enrollment: no output of the rows above holds a token', () => {
  const all = collected.join('');
  assert.ok(all.includes('"enrollment-required"') && all.includes('owner enrollment required'), 'ENTER: the rows ran');
  for (const token of [RELEASE_TOKEN, HELD_TOKEN]) assert.ok(!all.includes(token));
});
