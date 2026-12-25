'use strict';
// plugin-loader-source.test.js — resolveSource/installFromSource/resolveUpdate/
// applyUpdate/removeSourcePlugin (t683, plugins/plugin-sources.md §9), driven
// through the REAL loader against a tmp user root and a tmp core root. The
// network is stubbed (an injected `https` that serves a REAL tarball this file
// builds with system tar); `execFile` is the REAL child_process one, since
// exercising `tar -xzf` itself is the point of extractPlugin. The operator's
// real ~/.clodex/plugins is never touched — every root here is a fresh tmpdir.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFile: realExecFile } = require('node:child_process');
const { EventEmitter } = require('node:events');

const { createPluginLoader } = require('../plugin-loader');
const { HOST_API_VERSION } = require('../plugin-api');
const { mkTmpRoot } = require('./lib/tmp-roots');

const engineFile = 'module.exports.activate = () => {};';

function manifestFor(id, extra = {}) {
  return {
    id, name: `${id} plugin`, version: '1.0.0', hostApi: HOST_API_VERSION,
    entry: { engine: 'engine.js' }, ...extra,
  };
}

// Builds a real .tar.gz whose single top-level dir is `owner-repo-<sha>` and
// whose content is the given plugin manifest/files — the exact shape a GitHub
// tarball has. Returns the tarball's bytes.
function buildTarballBytes(sha, id, extraFiles = {}) {
  const stage = mkTmpRoot('clodex-loader-source-stage-');
  const topDirName = `owner-repo-${sha}`;
  const topDir = path.join(stage, topDirName);
  fs.mkdirSync(topDir, { recursive: true });
  fs.writeFileSync(path.join(topDir, 'manifest.json'), JSON.stringify(manifestFor(id)));
  fs.writeFileSync(path.join(topDir, 'engine.js'), engineFile);
  for (const [rel, body] of Object.entries(extraFiles)) {
    const full = path.join(topDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  const tarFile = path.join(stage, 'out.tar.gz');
  const r = require('node:child_process').execFileSync('tar', ['-czf', tarFile, '-C', stage, topDirName], { timeout: 30000, killSignal: 'SIGKILL' });
  void r;
  return fs.readFileSync(tarFile);
}

// Same shape, but the plugin sits under `subpathRel` inside the top-level dir
// — the clodex-plugins collection-repo case, where one repo holds many plugin
// folders and the spec names one with `owner/repo:sub/path`.
function buildCollectionTarballBytes(sha, subpathRel, id) {
  const stage = mkTmpRoot('clodex-loader-source-stage-');
  const topDirName = `owner-repo-${sha}`;
  const pluginDir = path.join(stage, topDirName, subpathRel);
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifestFor(id)));
  fs.writeFileSync(path.join(pluginDir, 'engine.js'), engineFile);
  const tarFile = path.join(stage, 'out.tar.gz');
  require('node:child_process').execFileSync('tar', ['-czf', tarFile, '-C', stage, topDirName], { timeout: 30000, killSignal: 'SIGKILL' });
  return fs.readFileSync(tarFile);
}

// A caller-supplied SCRIPT of what each successive tarball fetch should
// return, so a test can drive resolveSource then installFromSource then a
// resolveUpdate with a DIFFERENT sha, in sequence. commitSha (the
// `commits/<ref>` API call) is stubbed to fail (resolve null) unless a script
// step opts in — most subjects don't need the full-sha path, only that
// `commitFull` is honestly false when it is unavailable.
function mkHttpsStub(script, commitsUrls) {
  let i = 0;
  return {
    get(url, opts, cb) {
      const req = new EventEmitter();
      req.on = req.on.bind(req);
      req.setTimeout = () => req;
      if (/\/commits\//.test(url)) {
        if (Array.isArray(commitsUrls)) commitsUrls.push(url);
        // No commits API stub configured — behave like an offline/failed
        // lookup, which fetchCommitSha treats as "keep the abbreviated sha".
        const res = new EventEmitter();
        res.statusCode = 404;
        res.resume = () => {};
        setImmediate(() => cb(res));
        return req;
      }
      const step = script[Math.min(i, script.length - 1)];
      i++;
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      res.resume = () => {};
      res.pipe = (dest) => {
        dest.write(step.bytes);
        dest.end();
        return dest;
      };
      setImmediate(() => cb(res));
      return req;
    },
  };
}

// The loader's fetch dir is minted under the injected `os.tmpdir()`, and every
// loader here gets its OWN root for it. A subject that proves cleanup by
// listing that root then sees only the dirs it caused: node --test runs test
// files in parallel processes, and a scan of the shared $TMPDIR attributed
// another process's live fetch dir to this one (t742).
function mkSourceLoader({ script, coreIds = [], coreExtra = {}, commitsUrls } = {}) {
  const base = mkTmpRoot('clodex-loader-source-');
  const coreDir = path.join(base, 'core');
  const userDir = path.join(base, 'plugins');
  const fetchRoot = path.join(base, 'fetch');
  let fetchRootAsks = 0;
  fs.mkdirSync(fetchRoot, { recursive: true });
  fs.mkdirSync(coreDir, { recursive: true });
  for (const id of coreIds) {
    const d = path.join(coreDir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(manifestFor(id, coreExtra)));
    fs.writeFileSync(path.join(d, 'engine.js'), engineFile);
  }
  let ui = {};
  const loader = createPluginLoader({
    fs, path,
    roots: [
      { id: 'core', dir: coreDir, label: 'Built in' },
      { id: 'user', dir: userDir, label: 'User' },
    ],
    getUiSettings: () => ({ get: () => ui, set: (patch) => { ui = { ...ui, ...patch }; } }),
    log: { info: () => {} },
    requireModule: (p) => require(p),
    https: mkHttpsStub(script, commitsUrls),
    execFile: realExecFile,
    os: { tmpdir: () => { fetchRootAsks++; return fetchRoot; } },
  });
  return { loader, userDir, coreDir, fetchRoot, getUi: () => ui, fetchRootAsks: () => fetchRootAsks };
}

// ════════════════════════════════════════════════════════════════════════════
// resolveSource — network + temp writes only, never touches <userRoot>/<id>
// ════════════════════════════════════════════════════════════════════════════

test('resolveSource fetches and validates without writing to the user root', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  const r = await loader.resolveSource('owner/repo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.repo, 'owner/repo');
  assert.strictEqual(r.commit, 'abc1234');
  assert.strictEqual(r.commitFull, false, 'the commits API was not stubbed, so only the abbreviated sha is known');
  assert.strictEqual(r.manifest.id, 'demo');
  assert.ok(!fs.existsSync(userDir), 'resolveSource never creates the user root');
});

test('the projected manifest carries entry, so a caller can see a renderer half before installing', async () => {
  // The projection is a WHITELIST, so a field absent from it reaches the
  // renderer as undefined and the web install note's renderer-half sentence —
  // the only thing that reads it — silently never renders, with every leaf test
  // still green against a hand-built manifest. Both resolve paths project it.
  // extraFiles is written AFTER manifest.json, so the manifest entry here
  // replaces the engine-only default manifestFor() builds.
  const withRenderer = {
    'renderer.js': '// half\n',
    'manifest.json': JSON.stringify(manifestFor('demo', { entry: { engine: 'engine.js', renderer: 'renderer.js' } })),
  };
  const bytes = buildTarballBytes('abc1234', 'demo', withRenderer);
  const updateBytes = buildTarballBytes('def5678', 'demo', { ...withRenderer, 'engine.js': `${engineFile}\n// v2` });
  const { loader } = mkSourceLoader({ script: [{ bytes }, { bytes }, { bytes: updateBytes }] });
  const resolved = await loader.resolveSource('owner/repo@main');
  assert.strictEqual(resolved.ok, true, JSON.stringify(resolved));
  assert.deepStrictEqual(resolved.manifest.entry, { engine: 'engine.js', renderer: 'renderer.js' },
    'resolveSource must project the renderer path, not drop it');
  const installed = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  const update = await loader.resolveUpdate('demo');
  assert.strictEqual(update.ok, true, JSON.stringify(update));
  assert.strictEqual(update.changed, true, 'ENTER: the update really re-resolved to different bytes');
  assert.deepStrictEqual(update.entry, undefined, 'ENTER: the field lives under `manifest`, so the assert below is not vacuous');
  assert.deepStrictEqual(update.manifest.entry, { engine: 'engine.js', renderer: 'renderer.js' },
    'resolveUpdate must project it too — the update note says the same sentence');
});

test('an engine-only plugin projects renderer null, never a missing field', async () => {
  // `undefined` and `null` read the same at `if (!entry.renderer)` and
  // differently through deepStrictEqual; the leaf's engine-only case is the one
  // that must NOT print the desktop-only sentence.
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader } = mkSourceLoader({ script: [{ bytes }] });
  const r = await loader.resolveSource('owner/repo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(r.manifest.entry, { engine: 'engine.js', renderer: null });
});

test('resolveSource refuses a spec parseSourceSpec refuses, before any network call', async () => {
  const { loader } = mkSourceLoader({ script: [] });
  const r = await loader.resolveSource('not a spec');
  assert.strictEqual(r.ok, false);
});

test('resolveSource asks the commits API for the EXTRACTED commit, never the caller ref (t683 nit a)', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const commitsUrls = [];
  const { loader } = mkSourceLoader({ script: [{ bytes }], commitsUrls });
  const r = await loader.resolveSource('owner/repo@main');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(commitsUrls.length, 1);
  assert.ok(commitsUrls[0].endsWith('/commits/abc1234'),
    `expected the commits lookup to use the extracted sha abc1234, got ${commitsUrls[0]}`);
});

test('installFromSource follows a collection-repo subpath to the right plugin folder', async () => {
  const bytes = buildCollectionTarballBytes('cc00001', 'plugins/foo', 'foo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  const r = await loader.installFromSource('owner/repo:plugins/foo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.id, 'foo');
  assert.ok(fs.existsSync(path.join(userDir, 'foo', 'manifest.json')));
  const sidecar = JSON.parse(fs.readFileSync(path.join(userDir, 'foo', '.clodex-source.json'), 'utf8'));
  assert.strictEqual(sidecar.subpath, 'plugins/foo');
});

// ════════════════════════════════════════════════════════════════════════════
// installFromSource
// ════════════════════════════════════════════════════════════════════════════

test('installFromSource writes the sidecar, registers DISABLED, and rescans', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir, getUi } = mkSourceLoader({ script: [{ bytes }] });
  const r = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.id, 'demo');
  assert.strictEqual(r.commit, 'abc1234');
  assert.ok(fs.existsSync(path.join(userDir, 'demo', 'manifest.json')), 'the plugin dir was placed');
  const sidecar = JSON.parse(fs.readFileSync(path.join(userDir, 'demo', '.clodex-source.json'), 'utf8'));
  assert.strictEqual(sidecar.repo, 'owner/repo');
  assert.strictEqual(sidecar.ref, 'main');
  assert.strictEqual(sidecar.commit, 'abc1234');
  assert.strictEqual(sidecar.hostVersion, HOST_API_VERSION, 't683 nit f: the sidecar names the host version');
  // Registered DISABLED regardless of enabledByDefault (the manifest here has
  // no enabledByDefault at all, so it defaults true — installFromSource must
  // override that, not merely leave it unset).
  assert.deepStrictEqual(getUi().plugins.enabled, [], 'the enabled list now explicitly excludes the new plugin');
  const discovered = loader.discover().find((rec) => rec.id === 'demo');
  assert.ok(discovered, 'ENTER: discovery really sees the installed plugin');
  assert.strictEqual(loader.isEnabled(discovered), false);
});

test('installFromSource removes the placed dir and never enables it when writeSidecar fails (t683 MUST-FIX 3)', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir, getUi } = mkSourceLoader({ script: [{ bytes }] });
  const target = path.join(userDir, 'demo');
  const sidecarFile = path.join(target, '.clodex-source.json');
  const realWriteFileSync = fs.writeFileSync;
  fs.writeFileSync = function patched(file, ...rest) {
    if (String(file).startsWith(`${sidecarFile}.tmp-`)) {
      throw new Error('injected sidecar-write failure');
    }
    return realWriteFileSync(file, ...rest);
  };
  let r;
  try {
    r = await loader.installFromSource('owner/repo@main');
  } finally {
    fs.writeFileSync = realWriteFileSync;
  }
  assert.strictEqual(r.ok, false);
  assert.ok(!fs.existsSync(target), 'the placed dir was rolled back, not left live with no sidecar');
  const enabled = (getUi().plugins || {}).enabled;
  assert.ok(!Array.isArray(enabled) || !enabled.includes('demo'),
    'the plugin was never added to the enabled list — it cannot come back ENABLED at next restart');
});

test('installFromSource refuses a core id and leaves the user root untouched', async () => {
  const bytes = buildTarballBytes('abc1234', 'workbench');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }], coreIds: ['workbench'] });
  const r = await loader.installFromSource('owner/repo');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /built into Clodex/);
  assert.ok(!fs.existsSync(path.join(userDir, 'workbench')), 'nothing was written to the user root');
});

test('installFromSource refuses the id of a built-in plugin this host skipped for an unmet requires', async () => {
  const bytes = buildTarballBytes('abc1234', 'needs');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }], coreIds: ['needs'], coreExtra: { requires: ['electron'] } });
  assert.ok(!loader.discover().some((rec) => rec.id === 'needs'), 'ENTER: the core copy is skipped on this host');
  const r = await loader.installFromSource('owner/repo');
  assert.deepStrictEqual(r, { ok: false, error: '"needs" is the id of a plugin built into Clodex — give the source plugin a different id.' });
  assert.ok(!fs.existsSync(path.join(userDir, 'needs')), 'nothing was written to the user root');
});

test('installFromSource refuses an existing real directory without a sidecar, byte-identical after', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  fs.mkdirSync(path.join(userDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'demo', 'manifest.json'), JSON.stringify(manifestFor('demo', { version: '9.9.9' })));
  fs.writeFileSync(path.join(userDir, 'demo', 'engine.js'), 'module.exports.activate = () => { throw new Error("mine"); };');
  const before = fs.readFileSync(path.join(userDir, 'demo', 'engine.js'), 'utf8');
  const r = await loader.installFromSource('owner/repo');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not from a source/);
  assert.strictEqual(fs.readFileSync(path.join(userDir, 'demo', 'engine.js'), 'utf8'), before,
    'the user directory is untouched, byte for byte');
});

test('installFromSource refuses a symlinked id, naming it as registered', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  const elsewhere = mkTmpRoot('clodex-loader-source-elsewhere-');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(userDir, 'demo'), 'dir');
  const r = await loader.installFromSource('owner/repo');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /registered link/);
});

test('installFromSource refuses on a candidate that fails validateCandidate, leaving no temp dir behind', async () => {
  const stage = mkTmpRoot('clodex-loader-source-stage-');
  const topDir = path.join(stage, 'owner-repo-bad0001');
  fs.mkdirSync(topDir, { recursive: true });
  fs.writeFileSync(path.join(topDir, 'manifest.json'), '{ not json');
  const tarFile = path.join(stage, 'out.tar.gz');
  require('node:child_process').execFileSync('tar', ['-czf', tarFile, '-C', stage, 'owner-repo-bad0001'], { timeout: 30000, killSignal: 'SIGKILL' });
  const bytes = fs.readFileSync(tarFile);
  const { loader, userDir, fetchRoot, fetchRootAsks } = mkSourceLoader({ script: [{ bytes }] });
  const r = await loader.installFromSource('owner/repo');
  assert.strictEqual(r.ok, false);
  assert.ok(!fs.existsSync(userDir) || fs.readdirSync(userDir).length === 0, 'nothing landed in the user root');
  // An empty root proves cleanup only if the fetch dir was minted UNDER it —
  // otherwise a loader that ignored the injected os would pass this vacuously,
  // which is the same green-for-nothing the global scan gave.
  assert.ok(fetchRootAsks() > 0, 'ENTER: the fetch dir was minted under this subject\'s own tmp root');
  assert.deepStrictEqual(fs.readdirSync(fetchRoot), [], 'the temp fetch dir was removed on failure');
});

// ════════════════════════════════════════════════════════════════════════════
// status().source — how the Manage Plugins row knows a row is FETCHED
// ════════════════════════════════════════════════════════════════════════════
//
// The row's Update…/Remove buttons and its "From github.com/…" line are all
// driven by this one field, and it is the only thing separating a fetched
// directory from a hand-copied one in the renderer. `removeSourcePlugin`
// DELETES the directory, so a row that wrongly carries `source` offers a delete
// button over somebody's own folder — the loader refuses it a second time
// sidecar-side, but the button should not be there at all.

test('status().source names the repo, ref, subpath and commit an installed plugin came from', async () => {
  const bytes = buildCollectionTarballBytes('abc1234', 'plugins/foo', 'foo');
  const { loader } = mkSourceLoader({ script: [{ bytes }] });
  const installed = await loader.installFromSource('owner/repo@v2:plugins/foo');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  const row = loader.status().plugins.find((p) => p.id === 'foo');
  assert.ok(row, 'ENTER: the installed plugin really has a status row');
  assert.deepStrictEqual(row.source, {
    repo: 'owner/repo',
    ref: 'v2',
    subpath: 'plugins/foo',
    commit: 'abc1234',
  }, 'the four fields the row renders and the two the update path re-fetches with');
});

test('status().source keeps a bare-repo install honest: ref and subpath are null, not absent', async () => {
  // sourceLine renders `@the default branch` off a null ref. An undefined one
  // reads the same at the row and differently through deepStrictEqual, and the
  // renderer stamps this object onto the resolveUpdate result before the trust
  // warning is composed from it.
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader } = mkSourceLoader({ script: [{ bytes }] });
  await loader.installFromSource('owner/repo');
  const row = loader.status().plugins.find((p) => p.id === 'demo');
  assert.deepStrictEqual(row.source, { repo: 'owner/repo', ref: null, subpath: null, commit: 'abc1234' });
});

test('a SYMLINKED user plugin carries source null — it keeps Unregister, never Remove', async () => {
  const { loader, userDir } = mkSourceLoader({ script: [] });
  const elsewhere = mkTmpRoot('clodex-loader-source-elsewhere-');
  fs.mkdirSync(path.join(elsewhere, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(elsewhere, 'demo', 'manifest.json'), JSON.stringify(manifestFor('demo')));
  fs.writeFileSync(path.join(elsewhere, 'demo', 'engine.js'), engineFile);
  fs.mkdirSync(userDir, { recursive: true });
  fs.symlinkSync(path.join(elsewhere, 'demo'), path.join(userDir, 'demo'), 'dir');
  const row = loader.status().plugins.find((p) => p.id === 'demo');
  assert.ok(row, 'ENTER: the symlinked plugin is discovered');
  assert.strictEqual(row.source, null);
  assert.strictEqual(row.linkedFrom, fs.realpathSync(path.join(elsewhere, 'demo')),
    'it is the LINKED row, so Unregister — naming the target it points at — is what it gets');
});

test('a symlink pointing at a directory that HAS a sidecar is still source null', async () => {
  // The sidecar travels with the directory, so registering a previously-fetched
  // checkout by symlink would otherwise put a Remove button on a link — and
  // removeSourcePlugin refuses a symlink, so the button could only ever fail.
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  await loader.installFromSource('owner/repo');
  const fetched = path.join(userDir, 'demo');
  const moved = path.join(mkTmpRoot('clodex-loader-source-moved-'), 'demo');
  fs.renameSync(fetched, moved);
  fs.symlinkSync(moved, fetched, 'dir');
  assert.ok(fs.existsSync(path.join(fetched, '.clodex-source.json')), 'ENTER: the sidecar is reachable through the link');
  const row = loader.status().plugins.find((p) => p.id === 'demo');
  assert.strictEqual(row.source, null, 'isLink decides, not the sidecar');
});

test('a hand-copied user directory and a CORE plugin both carry source null', async () => {
  const { loader, userDir } = mkSourceLoader({ script: [], coreIds: ['workbench'] });
  fs.mkdirSync(path.join(userDir, 'mine'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'mine', 'manifest.json'), JSON.stringify(manifestFor('mine')));
  fs.writeFileSync(path.join(userDir, 'mine', 'engine.js'), engineFile);
  const rows = loader.status().plugins;
  assert.deepStrictEqual(rows.map((p) => p.id).sort(), ['mine', 'workbench'],
    'ENTER: both rows are present, so the assertions below are not vacuous');
  assert.strictEqual(rows.find((p) => p.id === 'mine').source, null, 'copied in by hand: no sidecar, no buttons');
  assert.strictEqual(rows.find((p) => p.id === 'workbench').source, null, 'a core plugin is not in the user root at all');
});

test('a fetched row loses its source the moment it is removed', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader } = mkSourceLoader({ script: [{ bytes }] });
  await loader.installFromSource('owner/repo');
  assert.ok(loader.status().plugins.find((p) => p.id === 'demo').source, 'ENTER: it was fetched');
  assert.strictEqual(loader.removeSourcePlugin('demo').ok, true);
  assert.strictEqual(loader.status().plugins.find((p) => p.id === 'demo'), undefined,
    'the row is gone with the directory');
});

// ════════════════════════════════════════════════════════════════════════════
// resolveUpdate / applyUpdate
// ════════════════════════════════════════════════════════════════════════════

test('resolveUpdate refuses without a sidecar', async () => {
  const { loader, userDir } = mkSourceLoader({ script: [] });
  fs.mkdirSync(path.join(userDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'demo', 'manifest.json'), JSON.stringify(manifestFor('demo')));
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not installed from a source/);
});

test('resolveUpdate re-fetches at the SIDECAR ref and reports both shas', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  // The two tarballs must differ INSIDE the plugin folder, not only in the
  // top-level dir name that carries the sha: `changed` is a tree compare, so
  // a fixture whose plugin bytes are identical pins the opposite of the title.
  const updateBytes = buildTarballBytes('def5678', 'demo', { 'engine.js': `${engineFile}\n// v2` });
  const { loader } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  const installed = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.previousCommit, 'abc1234');
  assert.strictEqual(r.commit, 'def5678');
  assert.strictEqual(r.changed, true);
});

// ── `changed` means the FILES moved, not the repo head ──────────────────────
// A collection repo (one repo, many plugin folders — the clodex-plugins shape)
// moves its head on every push to any folder, so the sha compare alone offers
// an update that lands byte-identical files on every unrelated commit.

test('resolveUpdate reports NO change when a new sha carries identical plugin bytes', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo');
  assert.notDeepStrictEqual(installBytes, updateBytes,
    'ENTER: the two tarballs really are different files — the shas differ, so a sha compare alone would say "changed"');
  const { loader } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  const installed = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.previousCommit, 'abc1234',
    'ENTER: the sidecar was read — this is the installed sha, so the answer below is not a refusal path');
  assert.strictEqual(r.commit, 'def5678',
    'ENTER: the fetch really happened and resolved the NEW sha');
  assert.strictEqual(r.changed, false, 'the head moved elsewhere in the repo; this plugin\'s own files did not');
});

test('resolveUpdate reports a change when one byte of the plugin differs under a new sha', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo', { 'engine.js': `${engineFile};` });
  const { loader } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  const installed = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.previousCommit, 'abc1234',
    'ENTER: the sidecar was read — this is the installed sha');
  assert.strictEqual(r.commit, 'def5678', 'ENTER: the fetch resolved the new sha');
  assert.strictEqual(r.changed, true, 'one byte of engine.js is enough');
});

test('resolveUpdate reports a change when the update ADDS a file under the same bytes elsewhere', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo', { 'lib/extra.js': 'module.exports = 1;' });
  const { loader } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  const installed = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.previousCommit, 'abc1234', 'ENTER: the sidecar was read');
  assert.strictEqual(r.changed, true, 'a new file is a changed tree even though every shared file matches');
});

test('the sidecar the install wrote does not itself make the tree look changed', async () => {
  // The installed copy carries `.clodex-source.json`; the freshly fetched one
  // never does. Counting it would make EVERY resolveUpdate report a change and
  // hide the whole mechanism behind a green suite.
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }, { bytes: buildTarballBytes('def5678', 'demo') }] });
  await loader.installFromSource('owner/repo@main');
  assert.strictEqual(fs.existsSync(path.join(userDir, 'demo', '.clodex-source.json')), true,
    'ENTER: the installed copy really has the sidecar the fetched one lacks');
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.changed, false);
});

test('resolveUpdate treats an abbreviated sha as unchanged against its own full sha (t683 nit a)', async () => {
  // Install with the commits API failing (sidecar keeps the ABBREVIATED sha),
  // then resolveUpdate against a commits API that this time succeeds and
  // reports the FULL sha of the very same commit — a naive `!==` would call
  // this "changed" on length alone.
  const FULL = 'abc1234567890123456789012345678901234567';
  // Two DIFFERENT trees under the SAME top-dir sha. With byte-identical trees
  // `sameTree` alone makes `changed` false and the prefix rule is never
  // consulted — the subject would stay green with commitsMatch deleted, which
  // is exactly what it exists to guard.
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('abc1234', 'demo', { 'engine.js': 'module.exports = { verbs: {} };\n' });
  let commitsCall = 0;
  let tarballCall = 0;
  const httpsStub = {
    get(url, opts, cb) {
      const req = new EventEmitter();
      req.setTimeout = () => req;
      if (/\/commits\//.test(url)) {
        commitsCall++;
        const res = new EventEmitter();
        res.resume = () => {};
        if (commitsCall === 1) {
          res.statusCode = 404;
          setImmediate(() => cb(res));
        } else {
          res.statusCode = 200;
          setImmediate(() => {
            cb(res);
            res.emit('data', Buffer.from(JSON.stringify({ sha: FULL })));
            res.emit('end');
          });
        }
        return req;
      }
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      res.resume = () => {};
      res.pipe = (dest) => { dest.write(tarballCall++ === 0 ? installBytes : updateBytes); dest.end(); return dest; };
      setImmediate(() => cb(res));
      return req;
    },
  };
  const base = mkTmpRoot('clodex-loader-source-');
  const userDir = path.join(base, 'plugins');
  const fetchRoot = path.join(base, 'fetch');
  fs.mkdirSync(fetchRoot, { recursive: true });
  let ui = {};
  const loader = createPluginLoader({
    fs, path,
    roots: [{ id: 'user', dir: userDir, label: 'User' }],
    getUiSettings: () => ({ get: () => ui, set: (patch) => { ui = { ...ui, ...patch }; } }),
    log: { info: () => {} },
    requireModule: (p) => require(p),
    os: { tmpdir: () => fetchRoot },
    https: httpsStub,
    execFile: realExecFile,
  });
  const installed = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  assert.strictEqual(installed.commit, 'abc1234', 'ENTER: install kept the abbreviated sha');
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.commit, FULL);
  assert.strictEqual(tarballCall, 2, 'ENTER: the update fetched its own tarball, so the two trees really differ on disk');
  assert.strictEqual(r.changed, false, 'the full sha is the same commit as the abbreviated one — not changed');
});

test('applyUpdate refuses a sha mismatch against the commit the caller accepted', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  const before = fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8');
  const r = await loader.applyUpdate('demo', 'not-the-real-sha');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not the.*you accepted/);
  assert.strictEqual(fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8'), before,
    'the installed copy is untouched by a refused update');
});

test('applyUpdate accepts an abbreviated-vs-full commit match, not just an exact string (t683 r2 nit)', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo');
  const { loader } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  // Accept the FULL-length form of the same commit the fetch will resolve to
  // the abbreviated 'def5678' — a strict !== would wrongly refuse this.
  const full = 'def5678900000000000000000000000000000000';
  const r = await loader.applyUpdate('demo', full);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('applyUpdate refuses a commit too short to identify anything (t683 r3 nit)', async () => {
  // The prefix match above is what makes an abbreviated sha usable, and it is
  // also what makes a ONE-CHARACTER "commit" match any sha starting with that
  // character. The caller's accepted commit is the whole safety of the swap —
  // it is how "I looked at this code" is expressed — so a prefix too short to
  // name one commit must be refused rather than silently accepted.
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  const before = fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8');
  const r = await loader.applyUpdate('demo', 'd');
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  assert.match(r.error, /not the.*you accepted/);
  assert.strictEqual(fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8'), before,
    'the installed copy is untouched by the refused update');
  // 7 is the boundary: the abbreviated sha the tarball name carries is exactly
  // that long, so refusing at 7 would refuse every ordinary resolve-then-apply.
  const { loader: l2 } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await l2.installFromSource('owner/repo@main');
  const ok = await l2.applyUpdate('demo', 'def5678');
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
});

test('applyUpdate replaces the copy in place, keeps enable state, and updates the sidecar', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo', { 'NEWFILE.txt': 'v2' });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  const resolved = await loader.resolveUpdate('demo');
  const r = await loader.applyUpdate('demo', resolved.commit);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.previousCommit, 'abc1234');
  assert.strictEqual(r.commit, 'def5678');
  assert.ok(fs.existsSync(path.join(userDir, 'demo', 'NEWFILE.txt')), 'the new copy is in place');
  const sidecar = JSON.parse(fs.readFileSync(path.join(userDir, 'demo', '.clodex-source.json'), 'utf8'));
  assert.strictEqual(sidecar.commit, 'def5678');
  const discovered = loader.discover().find((rec) => rec.id === 'demo');
  assert.strictEqual(loader.isEnabled(discovered), false, 'update never flips enable state either way');
  const leftovers = fs.readdirSync(userDir).filter((n) => n.startsWith('.old-demo-'));
  assert.deepStrictEqual(leftovers, [], 'the moved-aside old copy was removed after success');
});

test('applyUpdate restores the old copy when the swap fails after move-aside', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: installBytes }] });
  await loader.installFromSource('owner/repo@main');
  const before = fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8');
  const target = path.join(userDir, 'demo');
  // Force ONLY the rename-in leg to fail: the one whose destination is the
  // final target path itself (the manifest-id rename inside fetchAndValidate
  // renames INTO the fetch tmp dir, never to `target`, so it is unaffected).
  const realRename = fs.renameSync;
  fs.renameSync = function patched(from, to) {
    if (to === target && String(from).includes('clodex-plugin-fetch-')) {
      throw new Error('injected failure');
    }
    return realRename(from, to);
  };
  try {
    const resolved = await loader.resolveUpdate('demo');
    const r = await loader.applyUpdate('demo', resolved.commit);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /old copy was restored/);
  } finally {
    fs.renameSync = realRename;
  }
  assert.strictEqual(fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8'), before,
    'the old copy is back in place, byte for byte');
  const leftovers = fs.readdirSync(userDir).filter((n) => n.startsWith('.old-demo-'));
  assert.deepStrictEqual(leftovers, [], 'no stray moved-aside directory left behind');
});

test('applyUpdate restores the old copy when writeSidecar fails AFTER the rename-in succeeds', async () => {
  // Distinct from the rename-in failure above: here the new copy has already
  // landed at `target` (rename-in succeeded) before the failure hits, so the
  // catch must first clear the occupied target before renaming the old copy
  // back — the exact ENOTEMPTY hole review round 1 found. The install and
  // update tarballs must differ (a marker file), or "the old manifest is
  // back" cannot tell the old copy from the new one — only the `.old-*`
  // leftover assertion would carry the red.
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo', { 'NEWFILE.txt': 'v2' });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  const before = fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8');
  const target = path.join(userDir, 'demo');
  const sidecarFile = path.join(target, '.clodex-source.json');
  const realWriteFileSync = fs.writeFileSync;
  fs.writeFileSync = function patched(file, ...rest) {
    if (String(file).startsWith(`${sidecarFile}.tmp-`)) {
      throw new Error('injected sidecar-write failure');
    }
    return realWriteFileSync(file, ...rest);
  };
  try {
    const resolved = await loader.resolveUpdate('demo');
    const r = await loader.applyUpdate('demo', resolved.commit);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /old copy was restored/);
  } finally {
    fs.writeFileSync = realWriteFileSync;
  }
  assert.ok(fs.existsSync(target), 'the old copy is back at target');
  assert.strictEqual(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8'), before,
    'the old manifest is back, byte for byte');
  assert.ok(!fs.existsSync(path.join(target, 'NEWFILE.txt')),
    'the new copy did not win — its marker file is absent');
  const leftovers = fs.readdirSync(userDir).filter((n) => n.startsWith('.old-demo-'));
  assert.deepStrictEqual(leftovers, [], 'no stray moved-aside directory left behind');
});

function fakePluginHost() {
  const live = new Set();
  const updateBundleCalls = [];
  return {
    updateBundleCalls,
    register(id) { live.add(String(id)); },
    catalog() { return [...live].map((id) => ({ id })); },
    deactivate(id) { live.delete(String(id)); },
    updateBundle(...args) { updateBundleCalls.push(args); },
  };
}

test('applyUpdate on a loaded plugin leaves it restart-required even at the SAME version (t683 r2 MUST-FIX)', async () => {
  // A commit-pinned update very often carries the SAME manifest.version — the
  // whole reason the design pins by sha rather than version (a branch moves
  // without a bump). rescan's moved-dir/moved-version check alone would miss
  // this and pair fresh skills with the stale require-cached engine.
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo'); // same version, different commit
  const { loader, getUi } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  loader.setEnabledInSettings('demo', true);
  assert.ok((getUi().plugins.enabled || []).includes('demo'), 'ENTER: demo is explicitly enabled');
  const pluginHost = fakePluginHost();
  const activated = loader.activateById('demo', pluginHost);
  assert.strictEqual(activated.ok, true, JSON.stringify(activated));

  const resolved = await loader.resolveUpdate('demo');
  const applied = await loader.applyUpdate('demo', resolved.commit);
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));

  const r = loader.rescan(pluginHost);
  assert.deepStrictEqual(r.changed, ['demo'], 'the same-version, same-dir update must still be reported changed');
  assert.deepStrictEqual(pluginHost.updateBundleCalls, [],
    'updateBundle must NOT run for a plugin flagged restart-required — that would pair fresh content with the stale engine');
  const row = loader.status().plugins.find((p) => p.id === 'demo');
  assert.ok(row && row.restartRequired, 'the settings row carries restartRequired');
});

test('applyUpdate refuses an upstream whose manifest id no longer matches the installed id, leaving the old copy in place', async () => {
  const { loader, userDir } = mkSourceLoader({
    script: [
      { bytes: buildTarballBytes('abc1234', 'demo') },
      { bytes: buildTarballBytes('def5678', 'other') },
      { bytes: buildTarballBytes('def5678', 'other') },
    ],
  });
  await loader.installFromSource('owner/repo');
  const resolved = await loader.resolveUpdate('demo');
  assert.strictEqual(resolved.ok, false);
  assert.match(resolved.error, /upstream now declares id "other", not "demo"/);
  const r = await loader.applyUpdate('demo', 'def5678');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /upstream now declares id "other", not "demo"/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(userDir, 'demo', 'manifest.json'), 'utf8')).id, 'demo');
  assert.ok(loader.discover().some((rec) => rec.id === 'demo'));
  assert.deepStrictEqual(loader.status().problems, []);
});

test('applyUpdate flags restart-required for an engine that was required but failed to register', async () => {
  const { loader } = mkSourceLoader({
    script: [{ bytes: buildTarballBytes('abc1234', 'demo') }, { bytes: buildTarballBytes('def5678', 'demo') }],
  });
  await loader.installFromSource('owner/repo@main');
  loader.setEnabledInSettings('demo', true);
  const pluginHost = fakePluginHost();
  const register = pluginHost.register;
  let failFirst = true;
  pluginHost.register = (...args) => {
    if (failFirst) { failFirst = false; throw new Error('activate exploded'); }
    return register(...args);
  };
  assert.strictEqual(loader.loadAll(pluginHost).find((r) => r.id === 'demo').ok, false);

  const applied = await loader.applyUpdate('demo', 'def5678');
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));
  assert.ok(loader.status().plugins.find((p) => p.id === 'demo').restartRequired);
});

test('resolveSource and resolveUpdate project the fetched manifest\'s announce', async () => {
  const announced = (sha) => buildTarballBytes(sha, 'demo', {
    'manifest.json': JSON.stringify(manifestFor('demo', { announce: 'Takes notes.' })),
  });
  const { loader } = mkSourceLoader({
    script: [{ bytes: announced('abc1234') }, { bytes: announced('abc1234') }, { bytes: announced('def5678') }],
  });
  const r = await loader.resolveSource('owner/repo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.manifest.announce, 'Takes notes.');
  await loader.installFromSource('owner/repo');
  const u = await loader.resolveUpdate('demo');
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.strictEqual(u.manifest.announce, 'Takes notes.');
});

// A tarball whose plugin has NO engine and NO renderer half — legal since the
// directory carries a skills/ entry, and the case the row below is about.
function buildBundleOnlyTarballBytes(sha, id, skillBody, version = '1.0.0') {
  const stage = mkTmpRoot('clodex-loader-source-stage-');
  const topDirName = `owner-repo-${sha}`;
  const topDir = path.join(stage, topDirName);
  fs.mkdirSync(path.join(topDir, 'skills', 'note'), { recursive: true });
  fs.writeFileSync(path.join(topDir, 'manifest.json'), JSON.stringify({
    id, name: `${id} plugin`, version, hostApi: HOST_API_VERSION, entry: {},
  }));
  fs.writeFileSync(path.join(topDir, 'skills', 'note', 'SKILL.md'), skillBody);
  require('node:child_process').execFileSync('tar', ['-czf', path.join(stage, 'out.tar.gz'), '-C', stage, topDirName], { timeout: 30000, killSignal: 'SIGKILL' });
  return fs.readFileSync(path.join(stage, 'out.tar.gz'));
}

test('applyUpdate on a BUNDLE-ONLY plugin does NOT set restartRequired (t683 r3 nit)', async () => {
  // restartRequired exists for one reason: the require cache still holds the OLD
  // engine, so fresh content must not be paired with it. A plugin with neither
  // half was never required, so there is nothing stale to protect — and the flag
  // is not free, because rescan withholds updateBundle from a restart-required
  // plugin. Setting it here means an updated skill silently never reaches the
  // seats until the app restarts, which is the whole point of updating a bundle.
  const installBytes = buildBundleOnlyTarballBytes('abc1234', 'demo', 'v1 skill');
  const updateBytes = buildBundleOnlyTarballBytes('def5678', 'demo', 'v2 skill', '1.1.0');
  const { loader, getUi } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  const installed = await loader.installFromSource('owner/repo@main');
  assert.strictEqual(installed.ok, true, JSON.stringify(installed));
  loader.setEnabledInSettings('demo', true);
  assert.ok((getUi().plugins.enabled || []).includes('demo'), 'ENTER: demo is explicitly enabled');
  const pluginHost = fakePluginHost();
  const activated = loader.activateById('demo', pluginHost);
  assert.strictEqual(activated.ok, true, JSON.stringify(activated));

  const resolved = await loader.resolveUpdate('demo');
  const applied = await loader.applyUpdate('demo', resolved.commit);
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));

  const row = loader.status().plugins.find((p) => p.id === 'demo');
  assert.ok(row, 'ENTER: the bundle-only plugin has a settings row at all');
  assert.ok(!row.restartRequired, 'a plugin with no engine and no renderer half has no stale code to guard');

  const r = loader.rescan(pluginHost);
  assert.deepStrictEqual(r.changed, [], 'nothing to restart for, so nothing to report as changed');
  assert.deepStrictEqual(pluginHost.updateBundleCalls.map((c) => c[0]), ['demo'],
    'the refreshed skills must reach the host — the flag would have withheld exactly this');
  assert.ok(!loader.status().plugins.find((p) => p.id === 'demo').restartRequired,
    'the version move is absorbed as a bundle refresh, not flagged for a restart');

  const again = loader.rescan(pluginHost);
  assert.deepStrictEqual(again.changed, [], 'a second rescan does not re-report the already-refreshed version');
});

async function activeBundleOnly() {
  const { loader } = mkSourceLoader({ script: [{ bytes: buildBundleOnlyTarballBytes('abc1234', 'demo', 'v1 skill') }] });
  await loader.installFromSource('owner/repo@main');
  loader.setEnabledInSettings('demo', true);
  const pluginHost = fakePluginHost();
  assert.strictEqual(loader.activateById('demo', pluginHost).ok, true, 'ENTER: the bundle-only plugin activates');
  const dir = loader.discover().find((r) => r.id === 'demo').dir;
  return { loader, pluginHost, dir };
}

test('a version bump on a bundle-only plugin that ships a stylesheet sets restartRequired', async () => {
  const { loader, pluginHost, dir } = await activeBundleOnly();
  fs.writeFileSync(path.join(dir, 'style.css'), '.demo { color: red; }');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'demo', name: 'demo plugin', version: '1.1.0', hostApi: HOST_API_VERSION, entry: {}, style: 'style.css',
  }));
  const r = loader.rescan(pluginHost);
  assert.deepStrictEqual(r.changed, ['demo']);
  assert.deepStrictEqual(pluginHost.updateBundleCalls, []);
  assert.deepStrictEqual(loader.status().plugins.find((p) => p.id === 'demo').restartRequired,
    { was: '1.0.0', now: '1.1.0', dirChanged: false });
});

test('a bundle-only version bump seen while the bundle is unreadable waits, then refreshes in place once it reads', async () => {
  const { loader, pluginHost, dir } = await activeBundleOnly();
  fs.mkdirSync(path.join(dir, 'skills', 'memo'));
  fs.writeFileSync(path.join(dir, 'skills', 'memo', 'SKILL.md'), 'memo skill');
  const skill = path.join(dir, 'skills', 'note', 'SKILL.md');
  fs.renameSync(skill, `${skill}.aside`);
  fs.mkdirSync(skill);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'demo', name: 'demo plugin', version: '1.1.0', hostApi: HOST_API_VERSION, entry: {},
  }));
  assert.strictEqual(loader.discover().find((r) => r.id === 'demo').bundleUnreadable, true, 'ENTER: the bundle reads as unreadable');
  const first = loader.rescan(pluginHost);
  assert.deepStrictEqual(first.changed, []);
  assert.deepStrictEqual(pluginHost.updateBundleCalls, []);
  assert.ok(!loader.status().plugins.find((p) => p.id === 'demo').restartRequired);
  fs.rmdirSync(skill);
  fs.renameSync(`${skill}.aside`, skill);
  const second = loader.rescan(pluginHost);
  assert.deepStrictEqual(second.changed, []);
  assert.deepStrictEqual(pluginHost.updateBundleCalls.map((c) => c[0]), ['demo']);
  assert.ok(!loader.status().plugins.find((p) => p.id === 'demo').restartRequired);
});

test('a version bump on a plugin WITH an engine still sets restartRequired', async () => {
  const { loader } = mkSourceLoader({ script: [{ bytes: buildTarballBytes('abc1234', 'demo') }] });
  await loader.installFromSource('owner/repo@main');
  loader.setEnabledInSettings('demo', true);
  const pluginHost = fakePluginHost();
  assert.strictEqual(loader.activateById('demo', pluginHost).ok, true);
  const manifestPath = path.join(loader.discover().find((r) => r.id === 'demo').dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifestFor('demo', { version: '1.1.0' })));

  const r = loader.rescan(pluginHost);
  assert.deepStrictEqual(r.changed, ['demo'], 'ENTER: the engine-carrying version move is reported');
  assert.deepStrictEqual(pluginHost.updateBundleCalls, [], 'no bundle refresh is paired with the stale engine');
  assert.deepStrictEqual(loader.status().plugins.find((p) => p.id === 'demo').restartRequired,
    { was: '1.0.0', now: '1.1.0', dirChanged: false });
});

// ════════════════════════════════════════════════════════════════════════════
// removeSourcePlugin
// ════════════════════════════════════════════════════════════════════════════

test('removeSourcePlugin refuses a directory with no sidecar, leaving it untouched', async () => {
  const { loader, userDir } = mkSourceLoader({ script: [] });
  fs.mkdirSync(path.join(userDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'demo', 'manifest.json'), JSON.stringify(manifestFor('demo')));
  const r = loader.removeSourcePlugin('demo');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not installed from a source/);
  assert.ok(fs.existsSync(path.join(userDir, 'demo', 'manifest.json')), 'the directory is untouched');
});

test('removeSourcePlugin removes a fetched directory', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  await loader.installFromSource('owner/repo');
  assert.ok(fs.existsSync(path.join(userDir, 'demo')), 'ENTER: it really installed');
  const r = loader.removeSourcePlugin('demo');
  assert.strictEqual(r.ok, true);
  assert.ok(!fs.existsSync(path.join(userDir, 'demo')));
});

test('removeSourcePlugin refuses a symlinked id rather than deleting the link target (t683 nit d)', async () => {
  const { loader, userDir } = mkSourceLoader({ script: [] });
  const elsewhere = mkTmpRoot('clodex-loader-source-elsewhere-');
  fs.writeFileSync(path.join(elsewhere, 'canary.txt'), 'do not delete me');
  fs.mkdirSync(userDir, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(userDir, 'demo'), 'dir');
  const r = loader.removeSourcePlugin('demo');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /registered link/);
  assert.ok(fs.existsSync(path.join(elsewhere, 'canary.txt')), 'the link target survives, untouched');
});

// ════════════════════════════════════════════════════════════════════════════
// isValidPluginId gating (t683 nit d)
// ════════════════════════════════════════════════════════════════════════════

test('resolveUpdate/applyUpdate/removeSourcePlugin refuse an invalid id before touching the filesystem', async () => {
  const { loader, userDir } = mkSourceLoader({ script: [] });
  const bad = '../escape';
  const ru = await loader.resolveUpdate(bad);
  assert.strictEqual(ru.ok, false);
  assert.match(ru.error, /invalid plugin id/);
  const au = await loader.applyUpdate(bad, 'whatever');
  assert.strictEqual(au.ok, false);
  assert.match(au.error, /invalid plugin id/);
  const rm = loader.removeSourcePlugin(bad);
  assert.strictEqual(rm.ok, false);
  assert.match(rm.error, /invalid plugin id/);
  assert.ok(!fs.existsSync(userDir) || fs.readdirSync(userDir).length === 0,
    'nothing outside the user root was ever touched');
});

// ════════════════════════════════════════════════════════════════════════════
// libraryCatalog — the same tarball fetch, decorated with what the plugins
// folder already holds. The decoration is the whole value of the method: the
// catalog itself says nothing about THIS machine, and a row that offered
// Install for a core id or for the operator's own folder would offer a click
// installFromSource refuses by name.
// ════════════════════════════════════════════════════════════════════════════

function buildLibraryBytes(sha, dirs) {
  const stage = mkTmpRoot('clodex-loader-library-stage-');
  const topDirName = `avirtual-clodex-plugins-${sha}`;
  for (const [dirName, id] of Object.entries(dirs)) {
    const d = path.join(stage, topDirName, dirName);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(manifestFor(id)));
    fs.writeFileSync(path.join(d, 'engine.js'), engineFile);
  }
  const tarFile = path.join(stage, 'out.tar.gz');
  require('node:child_process').execFileSync('tar', ['-czf', tarFile, '-C', stage, topDirName], { timeout: 30000, killSignal: 'SIGKILL' });
  return fs.readFileSync(tarFile);
}

test('libraryCatalog decorates each row with what the plugins folder holds', async () => {
  const bytes = buildLibraryBytes('abc1234', {
    workbench: 'workbench', notes: 'notes', mine: 'mine', fresh: 'fresh',
  });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }], coreIds: ['workbench'] });
  // `notes` fetched from the library at an OLDER commit; `mine` is the
  // operator's own folder with no sidecar; `fresh` is absent entirely.
  fs.mkdirSync(path.join(userDir, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'notes', 'manifest.json'), JSON.stringify(manifestFor('notes')));
  fs.writeFileSync(path.join(userDir, 'notes', 'engine.js'), engineFile);
  fs.writeFileSync(path.join(userDir, 'notes', '.clodex-source.json'), JSON.stringify({
    source: 'github', repo: 'avirtual/clodex-plugins', ref: null, subpath: 'notes',
    commit: '9999999', commitFull: false, fetchedAt: 1,
  }));
  fs.mkdirSync(path.join(userDir, 'mine'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'mine', 'manifest.json'), JSON.stringify(manifestFor('mine')));
  fs.writeFileSync(path.join(userDir, 'mine', 'engine.js'), engineFile);

  const r = await loader.libraryCatalog();
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.commit, 'abc1234');
  assert.deepStrictEqual(r.plugins.map((p) => p.id).sort(), ['fresh', 'mine', 'notes', 'workbench'],
    'ENTER: all four rows survived the catalog read, so the per-row verdicts below are not about a missing row');
  const by = new Map(r.plugins.map((p) => [p.id, p]));
  assert.strictEqual(by.get('workbench').installed, 'core');
  assert.strictEqual(by.get('mine').installed, 'user-authored');
  assert.strictEqual(by.get('fresh').installed, 'none');
  assert.strictEqual(by.get('notes').installed, 'fetched');
  assert.strictEqual(by.get('notes').installedCommit, '9999999', 'the sidecar\'s commit, not the library\'s');
  assert.strictEqual(by.get('notes').installedRepo, 'avirtual/clodex-plugins');
  assert.strictEqual(by.get('notes').upToDate, false, 'the sidecar is at 9999999, the library at abc1234');
});

test('libraryCatalog marks a built-in plugin this host skipped for an unmet requires as core', async () => {
  const bytes = buildLibraryBytes('abc1234', { needs: 'needs' });
  const { loader } = mkSourceLoader({ script: [{ bytes }], coreIds: ['needs'], coreExtra: { requires: ['electron'] } });
  assert.ok(!loader.discover().some((rec) => rec.id === 'needs'), 'ENTER: the core copy is skipped on this host');
  const r = await loader.libraryCatalog();
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.plugins.length, 1, 'ENTER: the one row is present');
  assert.strictEqual(r.plugins[0].installed, 'core');
});

test('libraryCatalog carries the sidecar\'s own ref and subpath, which the row\'s Update names', async () => {
  // The catalog is read at the default branch, so cat.ref is null. A row
  // installed at a tag updates from that tag: passing the catalog's ref to
  // openPluginsSourceUpdate would make the trust warning say "at the default
  // branch" about a pin the operator chose.
  const bytes = buildLibraryBytes('abc1234', { 'notes-pack': 'notes' });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  fs.mkdirSync(path.join(userDir, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'notes', 'manifest.json'), JSON.stringify(manifestFor('notes')));
  fs.writeFileSync(path.join(userDir, 'notes', 'engine.js'), engineFile);
  fs.writeFileSync(path.join(userDir, 'notes', '.clodex-source.json'), JSON.stringify({
    source: 'github', repo: 'avirtual/clodex-plugins', ref: 'v2.1.0', subpath: 'notes-pack',
    commit: '9999999', commitFull: false, fetchedAt: 1,
  }));
  const r = await loader.libraryCatalog();
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.ref, null, 'ENTER: the catalog itself was read at the default branch');
  assert.strictEqual(r.plugins.length, 1, 'ENTER: the one row is present');
  assert.strictEqual(r.plugins[0].installed, 'fetched', 'ENTER: the sidecar was read, so the fields below are its own');
  assert.strictEqual(r.plugins[0].installedRef, 'v2.1.0');
  assert.strictEqual(r.plugins[0].installedSubpath, 'notes-pack');
});

test('libraryCatalog reports a symlinked id as registered, not as the operator\'s own folder', async () => {
  // installFromSource refuses a symlink with "unregister it first"; a row that
  // said "move it aside" would name a repair that does not apply.
  const bytes = buildLibraryBytes('abc1234', { notes: 'notes', mine: 'mine' });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  const elsewhere = mkTmpRoot('clodex-loader-registered-');
  fs.mkdirSync(path.join(elsewhere, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(elsewhere, 'notes', 'manifest.json'), JSON.stringify(manifestFor('notes')));
  fs.writeFileSync(path.join(elsewhere, 'notes', 'engine.js'), engineFile);
  fs.mkdirSync(userDir, { recursive: true });
  fs.symlinkSync(path.join(elsewhere, 'notes'), path.join(userDir, 'notes'));
  fs.mkdirSync(path.join(userDir, 'mine'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'mine', 'manifest.json'), JSON.stringify(manifestFor('mine')));
  fs.writeFileSync(path.join(userDir, 'mine', 'engine.js'), engineFile);
  const r = await loader.libraryCatalog();
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const by = new Map(r.plugins.map((p) => [p.id, p]));
  assert.strictEqual(by.size, 2, 'ENTER: both rows survived the catalog read');
  assert.strictEqual(by.get('notes').installed, 'registered');
  assert.strictEqual(by.get('mine').installed, 'user-authored',
    'a real folder with no sidecar is still the operator\'s own — the two repairs differ');
});

test('libraryCatalog calls a fetched row up to date only when its sidecar names the SAME repo', async () => {
  // A plugin of that id fetched from somewhere else is at whatever commit that
  // other repo minted. Comparing shas alone could call it up to date by
  // coincidence, and the row's Update rides resolveUpdate BY ID, which
  // re-resolves the sidecar's repo — so "up to date with the library" would be
  // a claim about a repo nobody consulted.
  const bytes = buildLibraryBytes('abc1234', { notes: 'notes', tasks: 'tasks' });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  for (const [id, repo] of [['notes', 'avirtual/clodex-plugins'], ['tasks', 'someone/else']]) {
    fs.mkdirSync(path.join(userDir, id), { recursive: true });
    fs.writeFileSync(path.join(userDir, id, 'manifest.json'), JSON.stringify(manifestFor(id)));
    fs.writeFileSync(path.join(userDir, id, 'engine.js'), engineFile);
    fs.writeFileSync(path.join(userDir, id, '.clodex-source.json'), JSON.stringify({
      source: 'github', repo, ref: null, subpath: id, commit: 'abc1234', commitFull: false, fetchedAt: 1,
    }));
  }
  const r = await loader.libraryCatalog();
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const by = new Map(r.plugins.map((p) => [p.id, p]));
  assert.strictEqual(by.get('notes').installed, 'fetched', 'ENTER: both rows read as fetched, so the split below is about the repo');
  assert.strictEqual(by.get('tasks').installed, 'fetched');
  assert.strictEqual(by.get('notes').upToDate, true, 'same repo, same commit');
  assert.strictEqual(by.get('tasks').upToDate, false, 'same commit string, a different repo minted it');
});

test('libraryCatalog matches an abbreviated sidecar sha against the full library commit', async () => {
  // The sidecar keeps whatever sha the fetch could determine — abbreviated when
  // the commits API was unreachable. A strict equality here would show Update
  // on every row of a library installed offline, and every press would refetch
  // the identical bytes.
  const bytes = buildLibraryBytes('abc1234def5678abc1234def5678abc1234def56', { notes: 'notes' });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  fs.mkdirSync(path.join(userDir, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'notes', 'manifest.json'), JSON.stringify(manifestFor('notes')));
  fs.writeFileSync(path.join(userDir, 'notes', 'engine.js'), engineFile);
  fs.writeFileSync(path.join(userDir, 'notes', '.clodex-source.json'), JSON.stringify({
    source: 'github', repo: 'avirtual/clodex-plugins', ref: null, subpath: 'notes',
    commit: 'abc1234', commitFull: false, fetchedAt: 1,
  }));
  const r = await loader.libraryCatalog();
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.plugins.length, 1, 'ENTER: the one row is present');
  assert.strictEqual(r.plugins[0].installedCommit, 'abc1234', 'ENTER: the sidecar really is the abbreviated one');
  assert.strictEqual(r.plugins[0].upToDate, true, 'commitsMatch treats a 7-char prefix as the same commit');
});

test('a library row installs through the ordinary source path, spec and all', async () => {
  const bytes = buildLibraryBytes('abc1234', { 'notes-pack': 'notes' });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }, { bytes }, { bytes }] });
  const cat = await loader.libraryCatalog();
  assert.strictEqual(cat.ok, true, JSON.stringify(cat));
  assert.strictEqual(cat.plugins[0].subpath, 'notes-pack', 'ENTER: the row names the FOLDER, which is what the spec carries');
  const r = await loader.installFromSource(`${cat.repo}:${cat.plugins[0].subpath}`);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.id, 'notes');
  const sidecar = JSON.parse(fs.readFileSync(path.join(userDir, 'notes', '.clodex-source.json'), 'utf8'));
  assert.strictEqual(sidecar.repo, 'avirtual/clodex-plugins');
  assert.strictEqual(sidecar.subpath, 'notes-pack', 'the install is an ordinary source install with a fixed repo');
  const after = await loader.libraryCatalog();
  assert.strictEqual(after.plugins[0].installed, 'fetched', 'and the next catalog read sees it');
  assert.strictEqual(after.plugins[0].upToDate, true);
});

test('a fetched user-root plugin is read-only: editable false and writeBundleFile refuses by name', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  await loader.installFromSource('owner/repo@main');
  fs.mkdirSync(path.join(userDir, 'mine'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'mine', 'manifest.json'), JSON.stringify(manifestFor('mine')));
  fs.writeFileSync(path.join(userDir, 'mine', 'engine.js'), engineFile);
  const recs = loader.discover();
  const fetched = recs.find((rec) => rec.id === 'demo');
  const mine = recs.find((rec) => rec.id === 'mine');
  assert.ok(fetched && mine, 'ENTER: both user-root plugins were discovered');
  assert.strictEqual(fetched.editable, false);
  assert.strictEqual(mine.editable, true);
  const w = loader.writeBundleFile('demo', 'skills', 'note', 'edited');
  assert.deepStrictEqual(w, {
    ok: false,
    error: '"demo" was fetched from owner/repo and is read-only here — copy it into your plugins folder under a new id to edit it',
  });
  assert.strictEqual(fs.existsSync(path.join(userDir, 'demo', 'skills')), false, 'nothing was written into the fetched tree');
  const own = loader.writeBundleFile('mine', 'skills', 'note', 'edited');
  assert.strictEqual(own.ok, true, JSON.stringify(own));
});

test('write → resolveUpdate → applyUpdate on a fetched plugin: the write is refused, an unrelated upstream commit is no update', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  assert.strictEqual(loader.writeBundleFile('demo', 'skills', 'note', 'edited').ok, false);
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.commit, 'def5678', 'ENTER: the upstream commit really moved');
  assert.strictEqual(r.changed, false);
  assert.strictEqual(r.drifted, false);
  const applied = await loader.applyUpdate('demo', r.commit);
  assert.deepStrictEqual(applied, { ok: true, id: 'demo', previousCommit: 'abc1234', commit: 'def5678' });
  assert.deepStrictEqual(fs.readdirSync(userDir).filter((n) => n.startsWith('.old-')), []);
});

test('an outside edit drifts the tree: resolveUpdate says so and compares upstream with the recorded install', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  fs.writeFileSync(path.join(userDir, 'demo', 'engine.js'), `${engineFile} // mine`);
  const r = await loader.resolveUpdate('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.drifted, true);
  assert.strictEqual(r.changed, false, 'upstream still matches what was installed');
});

test('applyUpdate on a drifted tree keeps the edited copy aside and names it', async () => {
  const installBytes = buildTarballBytes('abc1234', 'demo');
  const updateBytes = buildTarballBytes('def5678', 'demo', { 'engine.js': `${engineFile};` });
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes: installBytes }, { bytes: updateBytes }] });
  await loader.installFromSource('owner/repo@main');
  fs.writeFileSync(path.join(userDir, 'demo', 'engine.js'), `${engineFile} // mine`);
  const longAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(path.join(userDir, 'demo'), longAgo, longAgo);
  const r = await loader.applyUpdate('demo', 'def5678');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.match(String(r.kept), /\.old-demo-/);
  assert.ok(Date.now() - fs.statSync(r.kept).mtimeMs < 60 * 1000, 'the kept aside carries a fresh mtime, not the tree\'s old one');
  assert.strictEqual(path.dirname(r.kept), userDir);
  assert.strictEqual(fs.readFileSync(path.join(r.kept, 'engine.js'), 'utf8'), `${engineFile} // mine`);
  assert.strictEqual(fs.readFileSync(path.join(userDir, 'demo', 'engine.js'), 'utf8'), `${engineFile};`);
  const twoHoursAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(r.kept, twoHoursAgo, twoHoursAgo);
  loader.ensureUserRoot();
  assert.strictEqual(fs.existsSync(r.kept), true, 'a kept edited copy is never swept as stale');
});

test('removeSourcePlugin on a drifted tree keeps the edited copy aside and names it', async () => {
  const bytes = buildTarballBytes('abc1234', 'demo');
  const { loader, userDir } = mkSourceLoader({ script: [{ bytes }] });
  await loader.installFromSource('owner/repo');
  fs.writeFileSync(path.join(userDir, 'demo', 'extra.md'), 'mine');
  const twoHoursAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(path.join(userDir, 'demo'), twoHoursAgo, twoHoursAgo);
  const r = loader.removeSourcePlugin('demo');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.match(String(r.kept), /\.old-demo-/);
  assert.strictEqual(fs.existsSync(path.join(userDir, 'demo')), false);
  assert.strictEqual(fs.readFileSync(path.join(r.kept, 'extra.md'), 'utf8'), 'mine');
  assert.ok(fs.statSync(r.kept).mtimeMs > Date.now() - 60 * 1000, 'the aside is stamped at the move, not at the plugin\'s last change');
});

test('a sidecar with no treeDigest counts as not drifted, so Remove deletes it outright', async () => {
  const { loader, userDir } = mkSourceLoader({ script: [] });
  fs.mkdirSync(path.join(userDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'demo', 'manifest.json'), JSON.stringify(manifestFor('demo')));
  fs.writeFileSync(path.join(userDir, 'demo', '.clodex-source.json'), JSON.stringify({ source: 'github', repo: 'owner/repo', commit: 'abc1234' }));
  assert.deepStrictEqual(loader.removeSourcePlugin('demo'), { ok: true, id: 'demo' });
  assert.deepStrictEqual(fs.readdirSync(userDir), []);
});

test('an .old- aside is never a problems row, and ensureUserRoot sweeps only a stale one', () => {
  const { loader, userDir } = mkSourceLoader({ script: [] });
  fs.mkdirSync(userDir, { recursive: true });
  for (const name of ['.old-x-123', '.old-y-456']) {
    fs.mkdirSync(path.join(userDir, name));
    fs.writeFileSync(path.join(userDir, name, 'manifest.json'), JSON.stringify(manifestFor('x')));
  }
  const twoHoursAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(path.join(userDir, '.old-x-123'), twoHoursAgo, twoHoursAgo);
  assert.deepStrictEqual(loader.status().problems, []);
  loader.ensureUserRoot();
  assert.deepStrictEqual(fs.readdirSync(userDir).sort(), ['.old-y-456']);
});

const SHA_SHOWN = '1111111111111111111111111111111111111111';

test('installFromSource installs when the fetch returns the commit Resolve showed', async () => {
  const { loader, userDir } = mkSourceLoader({
    script: [{ bytes: buildTarballBytes('1111111', 'demo') }],
  });
  const r = await loader.installFromSource('owner/repo@main', SHA_SHOWN);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(fs.existsSync(path.join(userDir, 'demo', 'manifest.json')), true);
});

test('installFromSource installs nothing when the fetch returns another commit, and names both', async () => {
  const { loader, userDir, fetchRoot } = mkSourceLoader({
    script: [{ bytes: buildTarballBytes('2222222', 'demo') }],
  });
  const r = await loader.installFromSource('owner/repo@main', SHA_SHOWN);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /2222222/);
  assert.match(r.error, new RegExp(SHA_SHOWN));
  assert.strictEqual(fs.existsSync(path.join(userDir, 'demo')), false);
  assert.deepStrictEqual(fs.readdirSync(fetchRoot), []);
});

test('the saved row names the repository that was fetched', async () => {
  const rows = [
    ['owner/repo@release/1.0', 'installed'],
    ['owner/repo@../../../evil/other/tarball/main', 'refused'],
  ];
  for (const [spec, outcome] of rows) {
    const asked = [];
    const stub = mkHttpsStub([{ bytes: buildTarballBytes('abcdef1', 'demo') }]);
    const base = mkTmpRoot('clodex-loader-source-repo-');
    const userDir = path.join(base, 'plugins');
    const loader = createPluginLoader({
      fs, path,
      roots: [{ id: 'user', dir: userDir, label: 'User' }],
      getUiSettings: () => ({ get: () => ({}), set: () => {} }),
      log: { info: () => {} },
      requireModule: (p) => require(p),
      https: { get: (url, opts, cb) => { asked.push(new URL(url).pathname); return stub.get(url, opts, cb); } },
      execFile: realExecFile,
      os: { tmpdir: () => base },
    });
    const r = await loader.installFromSource(spec);
    assert.strictEqual(r.ok ? 'installed' : 'refused', outcome, `${spec}: ${r.error}`);
    if (!r.ok) { assert.deepStrictEqual(asked, [], spec); continue; }
    const saved = JSON.parse(fs.readFileSync(path.join(userDir, 'demo', '.clodex-source.json'), 'utf8')).repo;
    assert.strictEqual(saved, 'owner/repo');
    assert.ok(asked.length > 0, 'ENTER: the install fetched');
    assert.deepStrictEqual(asked.filter((p) => !p.startsWith(`/repos/${saved}/`)), [], spec);
  }
});
