'use strict';

const os = require('os');
const {
  isValidPluginId, HOST_API_VERSION, RESERVED_PLUGIN_IDS, PLUGIN_SCOPES, scopeOf,
  PLUGIN_METHOD_SURFACES, PLUGIN_CAPABILITIES, readsOf, PLUGIN_REQUIREMENTS, requiresOf,
} = require('./plugin-api');
const { AGENT_NAME_RE } = require('./catalogs');
const { ENV_KEY_RE } = require('./env-scopes');
const { PLUGIN_VERB_RE } = require('./intent-registry');
const { createPluginSource, SIDECAR_NAME } = require('./plugin-source');
const { namespaceTemplateRefs } = require('./plugin-prompt-refs');
const { atomicWriteFileSync } = require('./fs-util');

function seatBinError(sb) {
  if (typeof sb !== 'object' || Array.isArray(sb)) return 'manifest.seatBin must be an object';
  if (typeof sb.name !== 'string' || !AGENT_NAME_RE.test(sb.name)) return `invalid seatBin.name: ${JSON.stringify(sb.name)} — letters, digits, . _ - (1-64), not dots only`;
  if (typeof sb.src !== 'string' || !sb.src) return 'manifest.seatBin.src must name a file in the plugin directory';
  if (sb.env != null && (!Array.isArray(sb.env) || !sb.env.every((k) => typeof k === 'string' && ENV_KEY_RE.test(k)))) {
    return 'manifest.seatBin.env must be an array of environment variable names';
  }
  if (sb.verb != null && (typeof sb.verb !== 'string' || !PLUGIN_VERB_RE.test(sb.verb))) return `invalid seatBin.verb: ${JSON.stringify(sb.verb)}`;
  return null;
}

function validateManifest(m, dirName, hasBundle = false) {
  if (!m || typeof m !== 'object') return 'manifest is not a JSON object';
  if (typeof m.id === 'string' && RESERVED_PLUGIN_IDS.has(m.id)) {
    return `plugin id ${JSON.stringify(m.id)} is reserved — it is a key in uiSettings.plugins, so a plugin of that name would overwrite the enabled list`;
  }
  if (!isValidPluginId(m.id)) return `invalid plugin id: ${JSON.stringify(m.id)}`;
  if (m.id !== dirName) return `manifest id "${m.id}" does not match its directory "${dirName}"`;
  const want = String(m.hostApi ?? '');
  if (want !== HOST_API_VERSION) return `wants hostApi "${want}" but this host is "${HOST_API_VERSION}"`;
  // REFUSED rather than defaulted: `scopeOf` resolves anything unrecognized to
  // `global`, so a typo'd scope on a plugin meant to be invisible would load it
  // for every session — the exact failure the field exists to prevent, and
  // silent. An absent scope is legal and means global.
  if (m.scope != null && !PLUGIN_SCOPES.includes(m.scope)) {
    return `invalid scope: ${JSON.stringify(m.scope)} — must be ${PLUGIN_SCOPES.map((s) => JSON.stringify(s)).join(' or ')}`;
  }
  if (m.reads != null) {
    if (!Array.isArray(m.reads)) return 'manifest.reads must be an array of capability names';
    for (const cap of m.reads) {
      if (!PLUGIN_CAPABILITIES.includes(cap)) {
        return `invalid read capability: ${JSON.stringify(cap)} — must be ${PLUGIN_CAPABILITIES.map((c) => JSON.stringify(c)).join(' or ')}`;
      }
    }
    if (m.reads.length && scopeOf(m) !== 'session') {
      return `declares reads [${m.reads.map((c) => JSON.stringify(c)).join(', ')}] but its scope is global — grants are offered only to a session-scoped plugin; add "scope": "session"`;
    }
  }
  // Same refusal logic as `scope`, and for a sharper reason: `methodSurfaceOf`
  // resolves anything unrecognized to `desktop`, so a typo here fails CLOSED —
  // the plugin loads and the method silently stops working on the web surface.
  // A named refusal at load time is the only way that reaches the author.
  if (m.surfaces != null) {
    if (typeof m.surfaces !== 'object' || Array.isArray(m.surfaces)) {
      return 'manifest.surfaces must be an object mapping method name to surface';
    }
    for (const [method, want] of Object.entries(m.surfaces)) {
      if (!PLUGIN_METHOD_SURFACES.includes(want)) {
        return `invalid surface for method ${JSON.stringify(method)}: ${JSON.stringify(want)} — must be ${PLUGIN_METHOD_SURFACES.map((s) => JSON.stringify(s)).join(' or ')}`;
      }
    }
  }
  if (m.requires != null) {
    if (!Array.isArray(m.requires)) return 'manifest.requires must be an array of host feature names';
    for (const r of m.requires) {
      if (!PLUGIN_REQUIREMENTS.includes(r)) {
        return `invalid requirement: ${JSON.stringify(r)} — must be ${PLUGIN_REQUIREMENTS.map((x) => JSON.stringify(x)).join(' or ')}`;
      }
    }
  }
  if (m.seatBin != null) {
    const why = seatBinError(m.seatBin);
    if (why) return why;
  }
  if (!m.entry || typeof m.entry !== 'object') return 'manifest.entry is missing';
  if (m.entry.engine && typeof m.entry.engine !== 'string') return 'manifest.entry.engine must be a string';
  if (m.entry.renderer && typeof m.entry.renderer !== 'string') return 'manifest.entry.renderer must be a string';
  if (!m.entry.engine && !m.entry.renderer && !hasBundle) {
    return 'manifest.entry names neither an engine nor a renderer half, and the directory carries no skills/, agents/, prompts/ or templates/ entry';
  }
  return null;
}

const BUNDLE_PROMPT_KINDS = ['system', 'append'];

const SKILL_COMPANION_FILE_CAP = 64;
const SKILL_COMPANION_BYTE_CAP = 1024 * 1024;
const ASIDE_RE = /^\.old-/;
const ASIDE_STALE_MS = 60 * 60 * 1000;

function readSkillCompanions(fs, path, skillDir) {
  const files = {};
  let count = 0;
  let bytes = 0;
  const walk = (rel) => {
    const abs = rel ? path.join(skillDir, ...rel.split('/')) : skillDir;
    let ents;
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); }
    catch (e) {
      return {
        error: `unreadable companion directory — ${(e && e.message) || e}`,
        unreadable: !!(e && e.code !== 'ENOENT'),
      };
    }
    for (const ent of ents) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      if (ent.isSymbolicLink() || (!ent.isDirectory() && !ent.isFile())) continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (!AGENT_NAME_RE.test(ent.name)) {
        return { error: `companion path ${JSON.stringify(childRel)} is not a legal name` };
      }
      if (ent.isDirectory()) {
        const sub = walk(childRel);
        if (sub) return sub;
        continue;
      }
      if (childRel === 'SKILL.md') continue;
      let buf;
      try { buf = fs.readFileSync(path.join(abs, ent.name)); }
      catch (e) {
        return {
          error: `unreadable companion file ${JSON.stringify(childRel)} — ${(e && e.message) || e}`,
          unreadable: !!(e && e.code !== 'ENOENT'),
        };
      }
      count += 1;
      bytes += buf.length;
      if (count > SKILL_COMPANION_FILE_CAP || bytes > SKILL_COMPANION_BYTE_CAP) {
        return { error: `companion files exceed the cap — ${count} files / ${bytes} bytes` };
      }
      files[childRel] = buf;
    }
    return null;
  };
  return walk('') || { files };
}

function readBundle(fs, path, dir, onSkip, pluginId) {
  const skip = typeof onSkip === 'function' ? onSkip : () => {};
  let unreadable = false;
  const listing = (sub) => {
    try { return fs.readdirSync(path.join(dir, sub), { withFileTypes: true }); }
    catch (e) {
      const code = e && e.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        unreadable = true;
        skip(sub, `unreadable directory — ${(e && e.message) || e}`);
      }
      return [];
    }
  };
  const skills = [];
  for (const ent of listing('skills')) {
    if (!ent.isDirectory()) continue;
    if (!AGENT_NAME_RE.test(ent.name)) { skip(`skills/${ent.name}`, 'not a legal skill name'); continue; }
    let content;
    try { content = fs.readFileSync(path.join(dir, 'skills', ent.name, 'SKILL.md'), 'utf8'); }
    catch (e) {
      if (e && e.code !== 'ENOENT') unreadable = true;
      skip(`skills/${ent.name}`, `no readable SKILL.md — ${(e && e.message) || e}`);
      continue;
    }
    const companions = readSkillCompanions(fs, path, path.join(dir, 'skills', ent.name));
    if (companions.error) {
      if (companions.unreadable) unreadable = true;
      skip(`skills/${ent.name}`, companions.error);
      continue;
    }
    skills.push({ name: ent.name, content, files: companions.files });
  }
  const agents = [];
  for (const ent of listing('agents')) {
    if (!ent.isFile() && !ent.isSymbolicLink()) continue;
    if (!ent.name.endsWith('.md')) continue;
    const name = ent.name.slice(0, -3);
    if (!AGENT_NAME_RE.test(name)) { skip(`agents/${ent.name}`, 'not a legal agent name'); continue; }
    let content;
    try { content = fs.readFileSync(path.join(dir, 'agents', ent.name), 'utf8'); }
    catch (e) {
      if (e && e.code !== 'ENOENT') unreadable = true;
      skip(`agents/${ent.name}`, `unreadable — ${(e && e.message) || e}`);
      continue;
    }
    agents.push({ name, content });
  }
  const prompts = [];
  for (const kind of BUNDLE_PROMPT_KINDS) {
    for (const ent of listing(path.join('prompts', kind))) {
      if (!ent.isFile() && !ent.isSymbolicLink()) continue;
      if (!ent.name.endsWith('.md')) continue;
      const name = ent.name.slice(0, -3);
      if (!AGENT_NAME_RE.test(name)) { skip(`prompts/${kind}/${ent.name}`, 'not a legal prompt name'); continue; }
      let body;
      try { body = fs.readFileSync(path.join(dir, 'prompts', kind, ent.name), 'utf8'); }
      catch (e) {
        if (e && e.code !== 'ENOENT') unreadable = true;
        skip(`prompts/${kind}/${ent.name}`, `unreadable — ${(e && e.message) || e}`);
        continue;
      }
      prompts.push({ name, kind, body });
    }
  }
  const templates = [];
  for (const ent of listing('templates')) {
    if (!ent.isFile() && !ent.isSymbolicLink()) continue;
    if (!ent.name.endsWith('.json')) continue;
    const name = ent.name.slice(0, -'.json'.length);
    if (!AGENT_NAME_RE.test(name)) { skip(`templates/${ent.name}`, 'not a legal template name'); continue; }
    let raw;
    try { raw = fs.readFileSync(path.join(dir, 'templates', ent.name), 'utf8'); }
    catch (e) {
      if (e && e.code !== 'ENOENT') unreadable = true;
      skip(`templates/${ent.name}`, `unreadable — ${(e && e.message) || e}`);
      continue;
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) {
      skip(`templates/${ent.name}`, `not valid JSON — ${(e && e.message) || e}`);
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      skip(`templates/${ent.name}`, 'not a JSON object');
      continue;
    }
    templates.push({ name, body: namespaceTemplateRefs(parsed, pluginId || path.basename(dir)) });
  }
  skills.sort((a, b) => (a.name < b.name ? -1 : 1));
  agents.sort((a, b) => (a.name < b.name ? -1 : 1));
  prompts.sort((a, b) => (a.name < b.name ? -1 : 1));
  templates.sort((a, b) => (a.name < b.name ? -1 : 1));
  return { skills, agents, prompts, templates, unreadable };
}

function bundleIsEmpty(bundle) {
  return !(bundle.skills.length || bundle.agents.length
    || bundle.prompts.length || bundle.templates.length);
}

// Comparable versions are dot-separated runs of digits, compared NUMERICALLY
// (string order puts "1.10" below "1.9"). Semver pre-release ordering is
// deliberately not implemented: `1.0.0-beta` is uncomparable and simply loses.
function parseVersion(v) {
  if (typeof v !== 'string') return null;
  const parts = v.trim().split('.');
  if (!parts.length || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.map(Number);
}

function isNewerVersion(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

// Runtime twin of the static no-backdoor lint in test/plugin-boundary.test.js:
// a static scanner cannot see a path assembled in a manifest, so neither is redundant.
function insideDir(path, dir, rel) {
  const resolved = path.resolve(dir, rel);
  return resolved === dir || resolved.startsWith(dir + path.sep);
}

function realPathOf(fs, path, target) {
  const missing = [];
  for (let at = target; ; at = path.dirname(at)) {
    try { return path.join(fs.realpathSync(at), ...missing); } catch {}
    try { fs.lstatSync(at); return null; } catch (e) { if (!e || e.code !== 'ENOENT') return null; }
    if (path.dirname(at) === at) return null;
    missing.unshift(path.basename(at));
  }
}

function isTemplateText(text) {
  try {
    const parsed = JSON.parse(text);
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch { return false; }
}

function checkEntryPaths(path, dir, manifest) {
  const entry = (manifest && manifest.entry) || {};
  for (const half of ['engine', 'renderer']) {
    if (entry[half] && !insideDir(path, dir, entry[half])) return `entry.${half} escapes the plugin directory`;
  }
  if (manifest && manifest.style && !insideDir(path, dir, manifest.style)) return 'style escapes the plugin directory';
  if (manifest && manifest.seatBin && typeof manifest.seatBin.src === 'string' && (!insideDir(path, dir, manifest.seatBin.src) || path.resolve(dir, manifest.seatBin.src) === dir)) return 'seatBin.src escapes the plugin directory';
  return null;
}

function createPluginLoader(deps) {
  const {
    fs, path,
    pluginsDir,        // legacy single-root form; equivalent to roots: [{ dir }]
    roots: rootsIn,    // [{ id, dir, label }] in PRECEDENCE order — plugins/plugin-sources.md §3
    getUiSettings,     // getter: the store seam, assigned in the bootstrap
    log,
    requireModule,     // seam: node's require, injectable so tests load fakes
    https, execFile,
    os: osIn,
    hostFeatures,
    processApi = null,
  } = deps;

  const osApi = osIn || os;
  const features = new Set(Array.isArray(hostFeatures) ? hostFeatures.map(String) : []);

  const roots = (Array.isArray(rootsIn) && rootsIn.length
    ? rootsIn
    : [{ id: 'core', dir: pluginsDir, label: 'Built in' }]
  ).filter((r) => r && r.dir);

  const source = createPluginSource({ fs, path, https, execFile, os: osApi });

  const logIt = (msg) => { try { log.info('plugin', String(msg)); } catch {} };

  // Quarantine must NEVER write uiSettings.plugins.enabled — that array is the
  // user's intent; this counter shadows it instead. `_failures` needs no
  // reservation: a plugin id may not begin with an underscore (`enabled` may, so
  // it is reserved explicitly in plugin-api).
  const FAILURES_KEY = '_failures';
  const QUARANTINE_AFTER = 2;

  function failureRecord() {
    let plugins;
    try { plugins = getUiSettings().get().plugins; } catch { plugins = null; }
    const f = plugins && plugins[FAILURES_KEY];
    return (f && typeof f === 'object') ? f : {};
  }

  function writeFailureRecord(next) {
    try {
      const ui = getUiSettings();
      const all = ui.get().plugins || {};
      ui.set({ plugins: { ...all, [FAILURES_KEY]: next } });
    } catch (e) { logIt(`could not persist plugin failure record: ${e && e.message}`); }
  }

  function strikesOf(f, half) {
    if (!f || typeof f !== 'object') return 0;
    if (typeof f.engine !== 'number' && typeof f.renderer !== 'number') {
      return half === 'engine' ? (Number(f.count) || 0) : 0;
    }
    return Number(f[half]) || 0;
  }

  function recordFailure(id, why, half = 'engine') {
    const key = String(id);
    const rec = failureRecord();
    const halves = { engine: strikesOf(rec[key], 'engine'), renderer: strikesOf(rec[key], 'renderer') };
    halves[half] += 1;
    const count = Math.max(halves.engine, halves.renderer);
    writeFailureRecord({ ...rec, [key]: { count, ...halves, error: String(why || 'activation failed'), at: Date.now() } });
    logIt(count >= QUARANTINE_AFTER
      ? `${key}: strike ${count} — QUARANTINED (Preferences ▸ Plugins offers Retry; your enabled setting is untouched)`
      : `${key}: strike ${count} of ${QUARANTINE_AFTER} — ${why}`);
    return count;
  }

  function clearFailures(id, half) {
    const key = String(id);
    const rec = failureRecord();
    if (!(key in rec)) return false;
    if (half && !strikesOf(rec[key], half)) return false;
    const other = half === 'engine' ? 'renderer' : 'engine';
    const left = half ? strikesOf(rec[key], other) : 0;
    const next = { ...rec };
    if (left) {
      next[key] = { ...rec[key], count: left, [half]: 0, [other]: left };
      delete next[key].error;
    } else delete next[key];
    writeFailureRecord(next);
    return true;
  }

  function failureFor(id) { return failureRecord()[String(id)] || null; }

  function isQuarantined(id) {
    const f = failureFor(id);
    return Number(f && f.count) >= QUARANTINE_AFTER;
  }

  const LOADING_KEY = '_loading';
  const LATE_FAILURE_WINDOW_MS = 10_000;

  function loadingMark() {
    let plugins;
    try { plugins = getUiSettings().get().plugins; } catch { plugins = null; }
    const m = plugins && plugins[LOADING_KEY];
    return (m && typeof m === 'object' && typeof m.id === 'string') ? m : null;
  }

  function writeLoadingMark(mark) {
    try {
      const ui = getUiSettings();
      const all = { ...(ui.get().plugins || {}) };
      if (mark) all[LOADING_KEY] = mark; else delete all[LOADING_KEY];
      ui.set({ plugins: all });
    } catch (e) { logIt(`could not persist plugin loading mark: ${e && e.message}`); }
  }

  function countUnfinishedLoad() {
    const mark = loadingMark();
    if (!mark) return null;
    writeLoadingMark(null);
    recordFailure(mark.id, 'did not finish loading at the previous launch (it hung, exited or crashed the app)');
    return mark.id;
  }

  const loadedAt = new Map();
  const lateFailuresSeen = new WeakSet();

  function pluginOfStack(stack) {
    for (const line of String(stack || '').split('\n')) {
      const m = /^\s+at\s+(?:.*?\()?(?:file:\/\/)?(.+?):\d+:\d+\)?$/.exec(line);
      if (!m) continue;
      for (const [id, { at, dir }] of loadedAt) {
        if (m[1].startsWith(dir + path.sep) && Date.now() - at <= LATE_FAILURE_WINDOW_MS) return id;
      }
    }
    return null;
  }

  function onLateFailure(err) {
    if (!err || typeof err !== 'object' || lateFailuresSeen.has(err)) return null;
    lateFailuresSeen.add(err);
    const id = pluginOfStack(err.stack);
    if (!id) return null;
    const info = loadedAt.get(id);
    if (info.cleared) {
      const rec = failureRecord();
      const renderer = strikesOf(rec[id], 'renderer');
      writeFailureRecord({ ...rec, [id]: { count: Math.max(info.cleared, renderer), engine: info.cleared, renderer, at: Date.now() } });
      info.cleared = 0;
    }
    recordFailure(id, `engine threw after load: ${String(err.message || err)}`);
    return id;
  }

  let lateFailureWatch = false;
  function watchLateFailures() {
    if (lateFailureWatch || !processApi || typeof processApi.on !== 'function') return;
    lateFailureWatch = true;
    processApi.on('uncaughtExceptionMonitor', (err) => { onLateFailure(err); });
  }

  // Only the FIRST renderer activation report per app run counts a strike: a
  // renderer half activates once per BrowserWindow, so per-window counting would
  // quarantine on the first bad launch of a multi-window user. verbConflicts stays
  // in memory — a persisted row would outlive the plugin that held the verb.
  const verbConflicts = new Map();

  // `require` caches by resolved path, so re-requiring an engine half already
  // loaded this run hands back the OLD module object: a changed plugin cannot be
  // hot-reloaded, only restart-required. In memory only — a persisted copy would
  // outlive the restart that resolves it.
  const restartRequired = new Map(); // id -> { was, now, dirChanged }
  const requiredPaths = new Map(); // enginePath -> version first required
  const loadedFrom = new Map();

  const rendererReportedThisRun = new Set();
  function noteRendererActivation(id, ok, error) {
    const key = String(id);
    if (rendererReportedThisRun.has(key)) return { counted: false };
    rendererReportedThisRun.add(key);
    if (ok) { clearFailures(key); return { counted: true, ok: true }; }
    return { counted: true, ok: false, count: recordFailure(key, `renderer activate() threw: ${error || 'unknown error'}`, 'renderer') };
  }

  let discoveryProblems = [];
  let discoveryShadowed = [];
  let discoverySkipped = [];
  const skippedCore = new Set();

  // A symlinked plugin directory is FOLLOWED. readdirSync(withFileTypes) reports
  // a symlink-to-directory as isSymbolicLink() and NOT isDirectory(), so the
  // obvious filter skips it — and skips it silently, since a directory with no
  // readable manifest is not an error. Symlinking a plugin out of a working
  // checkout is the most likely thing a developer does in the user root, so that
  // silence would be the first thing a real user hit. The resolved path is what
  // every later check runs against (see resolveDir).
  function isCandidateDir(rootDir, ent) {
    if (ent.isDirectory()) return true;
    if (!ent.isSymbolicLink()) return false;
    try { return fs.statSync(path.join(rootDir, ent.name)).isDirectory(); } catch { return false; }
  }

  // The directory a plugin's paths are judged against. A SYMLINKED entry is
  // collapsed so `insideDir` compares like with like — otherwise an entry inside
  // a symlinked plugin resolves through the link target and fails a prefix test
  // against the link path, or worse passes one it should not.
  //
  // Only symlinks are resolved, deliberately. Calling realpathSync on every
  // directory also rewrites paths that contain no link at all — on macOS
  // /var/... becomes /private/var/... — which changes the `dir`, `enginePath`
  // and `rendererPath` every existing caller already sees. Caught by an existing
  // rendererInfo test, which is the whole reason this is conditional.
  function resolveDir(dir, isLink) {
    if (!isLink) return dir;
    try { return fs.realpathSync(dir); } catch { return dir; }
  }

  // `reason` is stamped here rather than inferred downstream from a version diff:
  // a copy with an unparseable version loses as UNCOMPARABLE, not as lower, and a
  // row reading "superseded" would send its author chasing a version bump that
  // cannot help. Both sides are named because the loser can be the built-in copy.
  function shadowRow(loser, winner, reason) {
    return {
      id: loser.manifest.id,
      dir: loser.dir,
      root: loser.root,
      rootLabel: loser.rootLabel,
      version: loser.manifest.version || null,
      comparable: !!parseVersion(loser.manifest.version),
      reason,
      shadowedBy: winner.root,
      shadowedByLabel: winner.rootLabel,
      shadowedByVersion: winner.manifest.version || null,
    };
  }

  function discoverRoot(root, claimed, problems, shadowed, out, skipped) {
    let entries;
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      return; // a root that does not exist is a legal, silent state
    }
    const note = (dir, why) => { problems.push({ dir, why: String(why), root: root.id }); };
    for (const ent of entries.filter((d) => !ASIDE_RE.test(d.name) && isCandidateDir(root.dir, d)).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const dir = resolveDir(path.join(root.dir, ent.name), ent.isSymbolicLink());
      const manifestPath = path.join(dir, 'manifest.json');
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch (e) {
        if (fs.existsSync(manifestPath)) {
          logIt(`skipping ${ent.name}: unreadable manifest — ${e && e.message}`);
          note(ent.name, `unreadable manifest — ${(e && e.message) || e}`);
        }
        continue;
      }
      const bundle = readBundle(fs, path, dir, (what, reason) => {
        logIt(`${ent.name}: skipping ${what} — ${reason}`);
      }, manifest && manifest.id);
      // The dirname compared is the one in the ROOT, not the symlink target's:
      // what the user named the directory is what they meant the id to be.
      const why = validateManifest(manifest, ent.name, !bundleIsEmpty(bundle));
      if (why) { logIt(`skipping ${ent.name}: ${why}`); note(ent.name, why); continue; }
      const escapes = checkEntryPaths(path, dir, manifest);
      if (escapes) { logIt(`skipping ${ent.name}: ${escapes}`); note(ent.name, escapes); continue; }
      const unmet = requiresOf(manifest).find((r) => !features.has(r));
      if (unmet) {
        logIt(`skipping ${ent.name}: requires ${unmet}, which this host does not provide`);
        if (root.id === 'core') skippedCore.add(manifest.id);
        skipped.push({ id: manifest.id, name: manifest.name || manifest.id, requires: unmet });
        continue;
      }
      const entry = manifest.entry || {};
      const fetched = root.id === 'user' ? source.readSidecar(dir) : null;
      const rec = {
        id: manifest.id,
        dir,
        isLink: ent.isSymbolicLink(),
        root: root.id,
        rootLabel: root.label || root.id,
        manifest,
        enginePath: entry.engine ? path.join(dir, entry.engine) : null,
        rendererPath: entry.renderer ? path.join(dir, entry.renderer) : null,
        stylePath: manifest.style ? path.join(dir, manifest.style) : null,
        skills: bundle.skills,
        agents: bundle.agents,
        prompts: bundle.prompts,
        templates: bundle.templates,
        editable: root.id === 'user' && !fetched,
        bundleUnreadable: bundle.unreadable,
      };
      const held = claimed.get(manifest.id);
      if (held) {
        if (isNewerVersion(manifest.version, held.rec.manifest.version)) {
          logIt(`${manifest.id}: the ${rec.rootLabel} copy v${manifest.version} supersedes the ${held.rec.rootLabel} copy v${held.rec.manifest.version || '?'}`);
          shadowed.push(shadowRow(held.rec, rec, 'superseded'));
          out[held.index] = rec;               // the winner takes the incumbent's slot
          claimed.set(manifest.id, { rec, index: held.index });
        } else {
          logIt(`skipping ${ent.name} in ${root.id}: shadowed by the ${held.rec.rootLabel} copy`);
          shadowed.push(shadowRow(rec, held.rec, 'precedence'));
        }
        continue;
      }
      claimed.set(manifest.id, { rec, index: out.length });
      out.push(rec);
    }
  }

  function discover() {
    skippedCore.clear();
    const problems = [];
    const shadowed = [];
    const skipped = [];
    const claimed = new Map(); // id -> { rec, index } — the copy currently winning
    const out = [];
    for (const root of roots) discoverRoot(root, claimed, problems, shadowed, out, skipped);
    discoveryProblems = problems;
    discoveryShadowed = shadowed;
    const seen = new Set(out.map((rec) => rec.id));
    discoverySkipped = skipped.filter((s) => !seen.has(s.id) && seen.add(s.id));
    return out;
  }

  const RESERVED_SETTINGS_KEY = 'enabled';

  function enabledSet() {
    let plugins;
    try { plugins = getUiSettings().get().plugins; } catch { plugins = null; }
    const list = plugins && plugins[RESERVED_SETTINGS_KEY];
    return Array.isArray(list) ? list.map(String) : null; // null = "never chosen"
  }

  function isEnabled(rec) {
    const list = enabledSet();
    if (list) return list.includes(rec.id);
    return rec.manifest.enabledByDefault !== false;
  }

  function setEnabledInSettings(id, enabled) {
    const ui = getUiSettings();
    const all = ui.get().plugins || {};
    // Materialize the CURRENT effective set before mutating it, so the first
    // ever toggle doesn't silently disable every default-on plugin by writing a
    // one-element array over an absent list.
    const current = enabledSet() || discover().filter(isEnabled).map((r) => r.id);
    const next = enabled
      ? [...new Set([...current, String(id)])]
      : current.filter((x) => x !== String(id));
    ui.set({ plugins: { ...all, [RESERVED_SETTINGS_KEY]: next } });
    return next;
  }

  function loadOne(rec, pluginHost, { count = true } = {}) {
    if (count) writeLoadingMark({ id: rec.id, at: Date.now() });
    try {
      return activateRecord(rec, pluginHost, count);
    } finally {
      if (count) writeLoadingMark(null);
    }
  }

  function activateRecord(rec, pluginHost, count) {
    try {
      // Must run BEFORE the require: once the path is in the require cache, which
      // version the running code came from is no longer answerable.
      const priorVersion = rec.enginePath ? requiredPaths.get(rec.enginePath) : undefined;
      const nowVersion = rec.manifest.version || null;
      if (priorVersion !== undefined && priorVersion !== nowVersion) {
        restartRequired.set(rec.id, { was: priorVersion, now: nowVersion, dirChanged: false });
      } else if (restartRequired.has(rec.id)) {
        restartRequired.set(rec.id, { ...restartRequired.get(rec.id), now: nowVersion });
      }
      const mod = rec.enginePath ? requireModule(rec.enginePath) : {};
      if (rec.enginePath && priorVersion === undefined) requiredPaths.set(rec.enginePath, nowVersion);
      pluginHost.register(rec.id, mod, rec.manifest, {
        shipped: rec.root === 'core',
        skills: rec.skills || [],
        agents: rec.agents || [],
        prompts: rec.prompts || [],
        templates: rec.templates || [],
        editable: rec.editable === true,
        dir: rec.dir,
      });
      logIt(`loaded ${rec.id} v${rec.manifest.version || '?'}`);
      verbConflicts.delete(rec.id);
      loadedFrom.set(rec.id, { dir: rec.dir, version: rec.manifest.version || null, enginePath: rec.enginePath || null });
      loadedAt.set(rec.id, { at: Date.now(), dir: resolveDir(rec.dir, true), cleared: count ? strikesOf(failureFor(rec.id), 'engine') : 0 });
      if (count) clearFailures(rec.id, 'engine');
      return { ok: true };
    } catch (e) {
      const error = String((e && e.message) || e);
      // No strike for a verb collision: it reproduces on every launch, so a counter
      // would quarantine a working plugin with Retry unable to recover it. Recorded
      // for the settings row and deliberately not persisted.
      if (e && (e.code === 'EVERBTAKEN' || e.code === 'ETOOLTAKEN')) {
        const verb = e.verb || e.tool;
        verbConflicts.set(rec.id, { verb, heldBy: e.heldBy });
        const what = e.code === 'ETOOLTAKEN' ? `MCP tool "${e.tool}"` : `intent verb "${e.verb}"`;
        logIt(`${rec.id}: NOT loaded — ${what} is already held by "${e.heldBy}". No strike; disable one of the two.`);
        return { ok: false, error, verbConflict: { verb, heldBy: e.heldBy } };
      }
      logIt(`FAILED to load ${rec.id}: ${error}`);
      const strikes = count ? recordFailure(rec.id, `engine activate() threw: ${error}`) : 0;
      return { ok: false, error, ...(strikes >= QUARANTINE_AFTER ? { quarantined: true } : {}) };
    }
  }

  function loadAll(pluginHost) {
    countUnfinishedLoad();
    watchLateFailures();
    const results = [];
    for (const rec of discover()) {
      if (!isEnabled(rec)) { results.push({ id: rec.id, ok: true, skipped: 'disabled' }); continue; }
      if (isQuarantined(rec.id)) {
        results.push({ id: rec.id, ok: true, skipped: 'quarantined' });
        logIt(`${rec.id}: skipped — quarantined after ${QUARANTINE_AFTER} consecutive failed activations (Preferences ▸ Plugins ▸ Retry)`);
        continue;
      }
      results.push({ id: rec.id, ...loadOne(rec, pluginHost) });
    }
    return results;
  }

  // The seam plugin-host-engine's setEnabled(id, true) calls — the honest other
  // half of Phase 1's disable-only story. An explicit enable is also the Retry
  // button: it clears the counter FIRST, so a user who fixed the plugin is not
  // refused by a stale strike, and a still-broken one starts its count over.
  function activateById(id, pluginHost) {
    const rec = discover().find((r) => r.id === String(id));
    if (!rec) return { ok: false, error: `no such plugin: ${id}` };
    clearFailures(rec.id);
    verbConflicts.delete(String(id));
    rendererReportedThisRun.delete(String(id));
    // restartRequired is deliberately NOT cleared here: an enable does not empty the
    // require cache, so a toggle must not launder stale code into looking fresh.
    return loadOne(rec, pluginHost);
  }

  // count:false below is deliberate — pressing Re-scan must not quarantine a plugin
  // that happened to be half-copied at the moment of the scan.
  function rescan(pluginHost) {
    // "Is this id running?" is the host's fact, not loadedFrom's: loadedFrom keeps
    // its entry after a disable, so trusting it alone would report restart-required
    // for a plugin that is not running and could simply be loaded.
    const running = new Set((pluginHost.catalog() || []).map((p) => p.id));
    const before = new Set([...loadedFrom.keys()].filter((id) => running.has(id)));
    const recs = discover();
    const seen = new Set();
    const added = [];
    const failed = [];
    const changed = [];

    for (const rec of recs) {
      seen.add(rec.id);
      const live = running.has(rec.id) ? loadedFrom.get(rec.id) : null;
      if (live) {
        const movedDir = live.dir !== rec.dir;
        const movedVersion = (live.version || null) !== (rec.manifest.version || null);
        const contentOnly = !rec.enginePath && !rec.rendererPath && !rec.stylePath && !movedDir && !restartRequired.has(rec.id);
        if (movedVersion && contentOnly && rec.bundleUnreadable) continue;
        if (movedVersion && contentOnly && !rec.bundleUnreadable && typeof pluginHost.updateBundle === 'function') {
          try {
            pluginHost.updateBundle(rec.id, rec.skills, rec.agents, rec.prompts, rec.templates);
            if (typeof pluginHost.updateManifest === 'function') pluginHost.updateManifest(rec.id, rec.manifest);
            live.version = rec.manifest.version || null;
          } catch {}
          continue;
        }
        if (!movedDir && !movedVersion && !rec.bundleUnreadable && !restartRequired.has(rec.id)
            && typeof pluginHost.updateBundle === 'function') {
          try {
            pluginHost.updateBundle(rec.id, rec.skills, rec.agents, rec.prompts, rec.templates);
          } catch {}
        }
        if (movedDir || movedVersion) {
          restartRequired.set(rec.id, {
            was: live.version, now: rec.manifest.version || null, dirChanged: movedDir,
          });
        }
        if (movedDir || movedVersion || restartRequired.has(rec.id)) changed.push(rec.id);
        continue;
      }
      if (!isEnabled(rec)) continue;
      if (isQuarantined(rec.id)) continue;
      const r = loadOne(rec, pluginHost, { count: false });
      if (r.ok && restartRequired.has(rec.id)) changed.push(rec.id);
      else if (r.ok) added.push(rec.id);
      else failed.push({ id: rec.id, error: r.error, ...(r.verbConflict ? { verbConflict: r.verbConflict } : {}) });
    }

    const removed = [];
    for (const id of before) {
      if (seen.has(id)) continue;
      try { pluginHost.deactivate(id); } catch {}
      const gone = loadedFrom.get(id);
      loadedFrom.delete(id);
      if (!(gone && gone.enginePath && requiredPaths.has(gone.enginePath))) restartRequired.delete(id);
      rendererReportedThisRun.delete(id);
      removed.push(id);
      logIt(`${id}: removed from disk — deactivated`);
    }

    logIt(`re-scan: ${added.length} added, ${removed.length} removed, ${changed.length} changed (restart required), ${failed.length} failed`);
    return { added, removed, changed, failed };
  }

  function sweepStaleAsides(rootDir) {
    let names = [];
    try { names = fs.readdirSync(rootDir).filter((n) => ASIDE_RE.test(n)); } catch { return; }
    const cutoff = Date.now() - ASIDE_STALE_MS;
    for (const name of names) {
      const dir = path.join(rootDir, name);
      let st = null;
      try { st = fs.lstatSync(dir); } catch { continue; }
      if (!st.isDirectory() || st.mtimeMs > cutoff) continue;
      if (hasDrifted(dir, source.readSidecar(dir))) continue;
      rmQuiet(dir);
      logIt(`removed stale update leftover ${name}`);
    }
  }

  function hasDrifted(dir, sidecar) {
    return !!(sidecar && sidecar.treeDigest) && source.treeDigest(dir) !== sidecar.treeDigest;
  }

  // Startup must never create the user plugins root — its absence is the honest
  // representation of no user plugins. Created here only because this runs when a
  // user explicitly asks to be shown the path, and revealing a path that does not
  // exist is a broken action on every platform.
  function ensureUserRoot() {
    const root = roots.find((r) => r.id === 'user');
    if (!root) return null;
    try { fs.mkdirSync(root.dir, { recursive: true }); } catch (e) {
      logIt(`could not create the user plugins dir: ${e && e.message}`);
    }
    sweepStaleAsides(root.dir);
    return root.dir;
  }

  // No path argument, no recursion: the root comes from `roots` and
  // cannot be influenced by the caller, so this one answers every surface. The
  // three below DO take a caller-supplied path and are desktop-gated in dispatch.
  function listUserRoot() {
    const dir = ensureUserRoot();
    if (!dir) return null;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .map((d) => ({
          name: d.name, isDir: isCandidateDir(dir, d),
          source: d.isDirectory() ? source.readSidecar(path.join(dir, d.name)) : null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      logIt(`could not read the user plugins dir: ${e && e.message}`);
      return { dir, entries: null, error: String((e && e.message) || e) };
    }
    return { dir, entries };
  }

  function validateCandidate(dir) {
    const given = String(dir || '');
    if (!given || !path.isAbsolute(given)) {
      return { ok: false, error: 'a plugin folder must be given as an absolute path' };
    }
    const abs = path.resolve(given);
    let st;
    try { st = fs.statSync(abs); } catch (e) {
      return { ok: false, error: `cannot read ${abs} — ${(e && e.message) || e}` };
    }
    if (!st.isDirectory()) {
      return { ok: false, error: `${abs} is not a directory — pick the plugin's own folder, the one holding its manifest.json` };
    }
    const manifestPath = path.join(abs, 'manifest.json');
    let raw;
    try { raw = fs.readFileSync(manifestPath, 'utf8'); } catch (e) {
      return { ok: false, error: `could not read ${manifestPath} — ${(e && e.message) || e}` };
    }
    let manifest;
    try { manifest = JSON.parse(raw); } catch (e) {
      return { ok: false, error: `${manifestPath} is not valid JSON — ${(e && e.message) || e}` };
    }
    const dirName = path.basename(abs);
    const bundle = readBundle(fs, path, abs, null, manifest && manifest.id);
    const why = validateManifest(manifest, dirName, !bundleIsEmpty(bundle));
    if (why) {
      if (manifest && typeof manifest === 'object' && isValidPluginId(manifest.id)
          && !RESERVED_PLUGIN_IDS.has(manifest.id) && manifest.id !== dirName) {
        return {
          ok: false,
          error: `${why} — a plugin's folder must be named for its id, so rename "${dirName}" to "${manifest.id}" and pick it again`,
        };
      }
      return { ok: false, error: why };
    }
    const escapes = checkEntryPaths(path, abs, manifest);
    if (escapes) return { ok: false, error: escapes };
    const unmet = requiresOf(manifest).find((r) => !features.has(r));
    if (unmet) return { ok: false, error: `requires ${unmet}, which this host does not provide — install it on the desktop app` };
    const entry = manifest.entry || {};
    return {
      ok: true,
      id: manifest.id,
      name: manifest.name || manifest.id,
      version: manifest.version || null,
      entry: { engine: entry.engine || null, renderer: entry.renderer || null },
      scope: scopeOf(manifest),
      hasRenderer: !!entry.renderer,
      announce: manifest.announce ?? null,
    };
  }

  function registerUserPlugin(dir) {
    const v = validateCandidate(dir);
    if (!v.ok) return v;
    const root = ensureUserRoot();
    if (!root) return { ok: false, error: 'no user plugin root configured' };
    let target;
    try { target = fs.realpathSync(String(dir)); } catch { target = String(dir); }
    let rootReal;
    try { rootReal = fs.realpathSync(root); } catch { rootReal = root; }
    if (target === rootReal || target.startsWith(rootReal + path.sep)) {
      return { ok: false, error: `${target} is already inside the plugins folder ${root} — it needs no registering, press Re-scan instead` };
    }
    const link = path.join(root, v.id);
    let lst = null;
    try { lst = fs.lstatSync(link); } catch { lst = null; }
    if (lst) {
      if (lst.isSymbolicLink()) {
        let points = null;
        try { points = fs.readlinkSync(link); } catch { points = null; }
        return {
          ok: false,
          error: `"${v.id}" is already registered: ${link} is a link to ${points || 'a target that cannot be read'}. Unregister it first to point it somewhere else.`,
        };
      }
      return {
        ok: false,
        error: `${link} already exists and is ${lst.isDirectory() ? 'a real directory' : 'a file'}, not a registered link — Clodex will not touch it. Move or remove it by hand first.`,
      };
    }
    const coreRoot = roots.find((r) => r.id === 'core');
    if (coreRoot && fs.existsSync(path.join(coreRoot.dir, v.id, 'manifest.json'))) {
      return {
        ok: false,
        error: `"${v.id}" is the id of a plugin built into Clodex, and only one copy of an id can run — which one is decided by version precedence, not by you. Give your plugin a different id and rename its folder to match.`,
      };
    }
    try {
      fs.symlinkSync(target, link, 'dir');
    } catch (e) {
      return { ok: false, error: `could not link ${link} to ${target} — ${(e && e.message) || e}` };
    }
    logIt(`registered ${v.id}: ${link} -> ${target}`);
    return { ok: true, id: v.id, dir: link, target };
  }

  function nonce() { return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }
  function mkFetchDir() {
    const dir = path.join(osApi.tmpdir(), `clodex-plugin-fetch-${nonce()}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  function rmQuiet(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  function touchQuiet(dir) { try { const now = new Date(); fs.utimesSync(dir, now, now); } catch {} }

  function renameOrCopy(from, to) {
    try {
      fs.renameSync(from, to);
    } catch (e) {
      if (!e || e.code !== 'EXDEV') throw e;
      fs.cpSync(from, to, { recursive: true });
      rmQuiet(from);
    }
  }

  async function fetchAndValidate({ repo, ref, subpath }) {
    const work = mkFetchDir();
    const fail = (error) => { rmQuiet(work); return { ok: false, error }; };
    try {
      const tarFile = path.join(work, 'src.tar.gz');
      const fetched = await source.fetchTarball({ repo, ref }, tarFile);
      if (!fetched.ok) return fail(fetched.error);
      const extracted = await source.extractPlugin(tarFile, path.join(work, 'x'), subpath);
      if (!extracted.ok) return fail(extracted.error);
      const full = await source.fetchCommitSha({ repo, ref: extracted.commit });
      const commit = full || extracted.commit;
      const commitFull = !!full;
      if (!commit) return fail('could not determine the fetched commit');
      let dir = extracted.dir;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
        if (raw && isValidPluginId(raw.id)) {
          const renamed = path.join(path.dirname(dir), raw.id);
          fs.renameSync(dir, renamed);
          dir = renamed;
        }
      } catch {}
      const v = validateCandidate(dir);
      if (!v.ok) return fail(v.error);
      return { ok: true, dir, work, commit, commitFull, manifest: v };
    } catch (e) {
      return fail(String((e && e.message) || e));
    }
  }

  async function resolveSource(spec) {
    const parsed = source.parseSourceSpec(spec);
    if (!parsed.ok) return parsed;
    const r = await fetchAndValidate(parsed);
    if (!r.ok) return r;
    rmQuiet(r.work);
    return {
      ok: true,
      repo: parsed.repo,
      ref: parsed.ref,
      subpath: parsed.subpath,
      commit: r.commit,
      commitFull: r.commitFull,
      id: r.manifest.id,
      manifest: {
        id: r.manifest.id,
        name: r.manifest.name,
        version: r.manifest.version,
        announce: (r.manifest.announce != null ? r.manifest.announce : null),
        entry: {
          engine: r.manifest.entry.engine || null,
          renderer: r.manifest.entry.renderer || null,
        },
      },
    };
  }

  async function installFromSource(spec, commit) {
    const parsed = source.parseSourceSpec(spec);
    if (!parsed.ok) return parsed;
    const r = await fetchAndValidate(parsed);
    if (!r.ok) return r;
    if (commit && !commitsMatch(r.commit, commit)) {
      rmQuiet(r.work);
      return { ok: false, error: `the source now resolves to ${r.commit}, not the ${commit} that was shown — nothing was installed; resolve it again` };
    }
    const id = r.manifest.id;
    const root = ensureUserRoot();
    if (!root) { rmQuiet(r.work); return { ok: false, error: 'no user plugin root configured' }; }
    const core = discover().find((rec) => rec.id === id && rec.root === 'core') || skippedCore.has(id);
    if (core) {
      rmQuiet(r.work);
      return { ok: false, error: `"${id}" is the id of a plugin built into Clodex — give the source plugin a different id.` };
    }
    const target = path.join(root, id);
    let lst = null;
    try { lst = fs.lstatSync(target); } catch { lst = null; }
    if (lst) {
      rmQuiet(r.work);
      if (lst.isSymbolicLink()) {
        return { ok: false, error: `"${id}" is a registered link, not a directory from a source — unregister it first.` };
      }
      const existingSidecar = source.readSidecar(target);
      return existingSidecar
        ? { ok: false, error: `"${id}" is already installed from a source — use update instead of installing again.` }
        : { ok: false, error: `"${id}" already exists in your plugins folder and is not from a source — that folder is yours, not from a source.` };
    }
    setEnabledInSettings(id, false);
    try {
      renameOrCopy(r.dir, target);
    } catch (e) {
      rmQuiet(r.work);
      return { ok: false, error: `could not place ${target} — ${(e && e.message) || e}` };
    }
    rmQuiet(r.work);
    try {
      source.writeSidecar(target, {
        source: 'github', repo: parsed.repo, ref: parsed.ref, subpath: parsed.subpath,
        commit: r.commit, commitFull: r.commitFull, fetchedAt: Date.now(), hostVersion: HOST_API_VERSION,
        treeDigest: source.treeDigest(target),
      });
    } catch (e) {
      rmQuiet(target);
      return { ok: false, error: `could not write the source sidecar for ${id} — ${(e && e.message) || e}` };
    }
    logIt(`installed ${id} from ${parsed.repo}@${parsed.ref || 'default'} at ${r.commit}`);
    return { ok: true, id, dir: target, commit: r.commit };
  }

  function commitsMatch(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    if (Math.min(a.length, b.length) < 7) return false;
    return a.length < b.length ? b.startsWith(a) : a.startsWith(b);
  }

  async function resolveUpdate(id) {
    if (!isValidPluginId(String(id || ''))) return { ok: false, error: `invalid plugin id: ${JSON.stringify(id)}` };
    const root = ensureUserRoot();
    if (!root) return { ok: false, error: 'no user plugin root configured' };
    const dir = path.join(root, String(id || ''));
    const sidecar = source.readSidecar(dir);
    if (!sidecar) return { ok: false, error: `"${id}" is not installed from a source` };
    const r = await fetchAndValidate({ repo: sidecar.repo, ref: sidecar.ref, subpath: sidecar.subpath });
    if (!r.ok) return r;
    if (r.manifest.id !== id) {
      rmQuiet(r.work);
      return { ok: false, error: `upstream now declares id "${r.manifest.id}", not "${id}"` };
    }
    const changed = !commitsMatch(sidecar.commit, r.commit) && (sidecar.treeDigest
      ? source.treeDigest(r.dir) !== sidecar.treeDigest
      : !source.sameTree(r.dir, dir));
    const drifted = hasDrifted(dir, sidecar);
    rmQuiet(r.work);
    return {
      ok: true,
      drifted,
      id: r.manifest.id,
      previousCommit: sidecar.commit,
      commit: r.commit,
      changed,
      manifest: {
        id: r.manifest.id, name: r.manifest.name, version: r.manifest.version,
        announce: (r.manifest.announce != null ? r.manifest.announce : null),
        entry: {
          engine: r.manifest.entry.engine || null,
          renderer: r.manifest.entry.renderer || null,
        },
      },
    };
  }

  async function applyUpdate(id, commit) {
    if (!isValidPluginId(String(id || ''))) return { ok: false, error: `invalid plugin id: ${JSON.stringify(id)}` };
    const root = ensureUserRoot();
    if (!root) return { ok: false, error: 'no user plugin root configured' };
    const target = path.join(root, String(id || ''));
    const sidecar = source.readSidecar(target);
    if (!sidecar) return { ok: false, error: `"${id}" is not installed from a source` };
    const r = await fetchAndValidate({ repo: sidecar.repo, ref: sidecar.ref, subpath: sidecar.subpath });
    if (!r.ok) return r;
    if (r.manifest.id !== id) {
      rmQuiet(r.work);
      return { ok: false, error: `upstream now declares id "${r.manifest.id}", not "${id}"` };
    }
    if (!commitsMatch(r.commit, commit)) {
      rmQuiet(r.work);
      return { ok: false, error: `the source now resolves to ${r.commit}, not the ${commit} you accepted — resolve the update again` };
    }
    const drifted = hasDrifted(target, sidecar);
    const aside = path.join(root, `.old-${id}-${nonce()}`);
    try {
      fs.renameSync(target, aside);
      touchQuiet(aside);
    } catch (e) {
      rmQuiet(r.work);
      return { ok: false, error: `could not move the old copy aside — ${(e && e.message) || e}` };
    }
    try {
      renameOrCopy(r.dir, target);
      rmQuiet(r.work);
      source.writeSidecar(target, {
        source: 'github', repo: sidecar.repo, ref: sidecar.ref, subpath: sidecar.subpath,
        commit: r.commit, commitFull: r.commitFull, fetchedAt: Date.now(), hostVersion: HOST_API_VERSION,
        treeDigest: source.treeDigest(target),
      });
      if (!drifted) rmQuiet(aside);
      const live = loadedFrom.get(id);
      const enginePath = r.manifest.entry.engine ? path.join(target, r.manifest.entry.engine) : null;
      const required = !!enginePath && requiredPaths.has(enginePath);
      if ((live || required) && (r.manifest.entry.engine || r.manifest.entry.renderer)) {
        restartRequired.set(id, {
          was: live ? live.version : requiredPaths.get(enginePath), now: r.manifest.version || null, dirChanged: false,
        });
      }
      logIt(`updated ${id}: ${sidecar.commit} -> ${r.commit}${drifted ? `, edited copy kept at ${aside}` : ''}`);
      return drifted
        ? { ok: true, id, previousCommit: sidecar.commit, commit: r.commit, kept: aside }
        : { ok: true, id, previousCommit: sidecar.commit, commit: r.commit };
    } catch (e) {
      rmQuiet(r.work);
      rmQuiet(target);
      let restored = false;
      try { fs.renameSync(aside, target); restored = true; } catch {}
      return {
        ok: false,
        error: restored
          ? `update failed and the old copy was restored — ${(e && e.message) || e}`
          : `update failed and the old copy could not be restored to ${target} — it is at ${aside} — ${(e && e.message) || e}`,
      };
    }
  }

  function removeSourcePlugin(id) {
    if (!isValidPluginId(String(id || ''))) return { ok: false, error: `invalid plugin id: ${JSON.stringify(id)}` };
    const root = ensureUserRoot();
    if (!root) return { ok: false, error: 'no user plugin root configured' };
    const target = path.join(root, String(id || ''));
    let lst = null;
    try { lst = fs.lstatSync(target); } catch { lst = null; }
    if (lst && lst.isSymbolicLink()) {
      return { ok: false, error: `"${id}" is a registered link, not a directory from a source — unregister it instead.` };
    }
    const sidecar = source.readSidecar(target);
    if (!sidecar) return { ok: false, error: `"${id}" is not installed from a source` };
    if (hasDrifted(target, sidecar)) {
      const aside = path.join(root, `.old-${id}-${nonce()}`);
      try {
        fs.renameSync(target, aside);
        touchQuiet(aside);
      } catch (e) {
        return { ok: false, error: `could not move the edited copy of ${id} aside — ${(e && e.message) || e}` };
      }
      logIt(`removed source plugin ${id}, edited copy kept at ${aside}`);
      return { ok: true, id, kept: aside };
    }
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (e) {
      return { ok: false, error: `could not remove ${target} — ${(e && e.message) || e}` };
    }
    logIt(`removed source plugin ${id}`);
    return { ok: true, id };
  }

  async function libraryCatalog(opts) {
    const cat = await source.fetchLibraryCatalog(opts || {});
    if (!cat.ok) return cat;
    const root = ensureUserRoot();
    const recs = discover();
    const core = new Set(recs.filter((rec) => rec.root === 'core').map((rec) => rec.id));
    for (const id of skippedCore) core.add(id);
    const versions = new Map(recs.map((rec) => [rec.id, rec.manifest.version || null]));
    const bare = {
      installed: 'none',
      installedCommit: null,
      installedRepo: null,
      installedRef: null,
      installedSubpath: null,
      installedVersion: null,
      upToDate: false,
    };
    const plugins = cat.plugins.map((p) => {
      if (core.has(p.id)) return { ...p, ...bare, installed: 'core' };
      if (!root) return { ...p, ...bare };
      const target = path.join(root, p.id);
      let lst = null;
      try { lst = fs.lstatSync(target); } catch { lst = null; }
      if (!lst) return { ...p, ...bare };
      if (lst.isSymbolicLink()) return { ...p, ...bare, installed: 'registered' };
      const sidecar = source.readSidecar(target);
      if (!sidecar || !sidecar.repo) return { ...p, ...bare, installed: 'user-authored' };
      return {
        ...p,
        installed: 'fetched',
        installedCommit: sidecar.commit == null ? null : sidecar.commit,
        installedRepo: sidecar.repo,
        installedRef: sidecar.ref == null ? null : sidecar.ref,
        installedSubpath: sidecar.subpath == null ? null : sidecar.subpath,
        installedVersion: versions.get(p.id) || null,
        upToDate: sidecar.repo === cat.repo && commitsMatch(sidecar.commit, cat.commit),
      };
    });
    return { ok: true, repo: cat.repo, ref: cat.ref, commit: cat.commit, plugins };
  }

  function unregisterUserPlugin(id) {
    const name = String(id || '');
    if (!isValidPluginId(name)) return { ok: false, error: `invalid plugin id: ${JSON.stringify(name)}` };
    const userRoot = roots.find((r) => r.id === 'user');
    if (!userRoot) return { ok: false, error: 'no user plugin root configured' };
    const root = userRoot.dir;
    const link = path.join(root, name);
    let lst;
    try { lst = fs.lstatSync(link); } catch (e) {
      return { ok: false, error: `nothing to unregister at ${link} — ${(e && e.message) || e}` };
    }
    if (!lst.isSymbolicLink()) {
      return {
        ok: false,
        error: `${link} is ${lst.isDirectory() ? 'a real directory' : 'a real file'}, not a registered link — it was copied in, not registered, so removing it here would delete it. Move it out by hand instead.`,
      };
    }
    try {
      fs.unlinkSync(link);
    } catch (e) {
      return { ok: false, error: `could not remove ${link} — ${(e && e.message) || e}` };
    }
    logIt(`unregistered ${name}: removed the link at ${link}`);
    return { ok: true, id: name };
  }

  // css, and on request the renderer half, as TEXT rather than a path: no path
  // resolves in the built web bundle. The flag guards a read the desktop never needs.
  function rendererInfo(id, opts) {
    const rec = discover().find((r) => r.id === String(id));
    if (!rec) return null;
    let css = null;
    if (rec.stylePath) {
      try { css = fs.readFileSync(rec.stylePath, 'utf8'); } catch { css = null; }
    }
    const out = { rendererPath: rec.rendererPath, css };
    if (opts && opts.source && rec.rendererPath) {
      try { out.source = fs.readFileSync(rec.rendererPath, 'utf8'); } catch { out.source = null; }
    }
    return out;
  }

  const BUNDLE_FILE_PATHS = {
    skills: (stem) => ['skills', stem, 'SKILL.md'],
    agents: (stem) => ['agents', `${stem}.md`],
    'prompts/system': (stem) => ['prompts', 'system', `${stem}.md`],
    'prompts/append': (stem) => ['prompts', 'append', `${stem}.md`],
    templates: (stem) => ['templates', `${stem}.json`],
  };

  function isPluginCode(rec, target) {
    const { entry, seatBin } = rec.manifest;
    return ['manifest.json', 'package.json', SIDECAR_NAME, entry.engine, entry.renderer, seatBin && seatBin.src].filter(Boolean).some((rel) => {
      const code = realPathOf(fs, path, path.resolve(rec.dir, rel));
      return code === null || insideDir(path, code.toLowerCase(), target.toLowerCase());
    });
  }

  function isTemplateFile(file) {
    const abs = path.resolve(String(file || ''));
    const parent = realPathOf(fs, path, path.dirname(abs));
    const folders = [parent && path.join(parent, path.basename(abs)), realPathOf(fs, path, abs)]
      .filter((at) => at && /\.json$/i.test(at)).map((at) => path.dirname(at).toLowerCase());
    return folders.length > 0 && roots.some((root) => {
      const base = realPathOf(fs, path, root.dir);
      if (base && folders.some((at) => path.basename(at) === 'templates' && path.dirname(path.dirname(at)) === base.toLowerCase())) return true;
      let names;
      try { names = fs.readdirSync(root.dir); } catch { return false; }
      const lostTarget = (name) => {
        const dir = base || root.dir;
        try { return realPathOf(fs, path, path.resolve(dir, fs.readlinkSync(path.join(dir, name)), 'templates')); } catch { return null; }
      };
      return names.some((name) => {
        const templates = realPathOf(fs, path, path.join(root.dir, name, 'templates')) || lostTarget(name);
        return !!templates && folders.includes(templates.toLowerCase());
      });
    });
  }

  function writeBundleFile(id, kind, stem, body, { overPrior = null } = {}) {
    if (typeof kind !== 'string' || !Object.hasOwn(BUNDLE_FILE_PATHS, kind)) {
      return { ok: false, error: `unknown bundle kind: ${typeof kind === 'string' ? kind : typeof kind}` };
    }
    const rel = BUNDLE_FILE_PATHS[kind];
    const name = String(stem || '');
    if (!AGENT_NAME_RE.test(name)) return { ok: false, error: `invalid name: ${JSON.stringify(stem)}` };
    const rec = discover().find((r) => r.id === String(id));
    if (!rec) return { ok: false, error: `no such plugin: ${id}` };
    const fetched = rec.root === 'user' ? source.readSidecar(rec.dir) : null;
    if (fetched) {
      return {
        ok: false,
        error: `"${rec.id}" was fetched from ${fetched.repo} and is read-only here — copy it into your plugins folder under a new id to edit it`,
      };
    }
    if (!rec.editable) {
      return {
        ok: false,
        error: `"${rec.id}" comes from ${rec.rootLabel || rec.root} and is read-only here — only a plugin in your own plugins folder can be edited in the app.`,
      };
    }
    const parts = rel(name);
    const relPath = path.join(...parts);
    if (!insideDir(path, rec.dir, relPath)) {
      return { ok: false, error: `${relPath} escapes the plugin directory` };
    }
    const file = path.join(rec.dir, relPath);
    const realRoot = realPathOf(fs, path, rec.dir);
    const realParent = realPathOf(fs, path, path.dirname(file));
    if (!realRoot || !realParent || !insideDir(path, realRoot, realParent)) {
      return { ok: false, error: `${relPath} does not lead to a place inside the plugin directory` };
    }
    const target = path.join(realParent, path.basename(file));
    if (isPluginCode(rec, target)) {
      return { ok: false, error: `${relPath} is part of this plugin's code or manifest, so it is read-only here` };
    }
    try {
      const text = String(body ?? '');
      if (kind === 'templates' && !isTemplateText(text)) {
        return { ok: false, error: `${relPath} was not saved — the new text is not a template` };
      }
      const st = fs.lstatSync(target, { throwIfNoEntry: false });
      if (st && !st.isFile()) return { ok: false, error: `${relPath} is not a regular file, so it is read-only here` };
      const prior = st && kind === 'templates' ? fs.readFileSync(target, 'utf8') : null;
      if (prior !== null && !isTemplateText(prior)) {
        return { ok: false, error: `${relPath} cannot be read as a template, so it is not saved over — repair or remove the file first` };
      }
      atomicWriteFileSync(target, prior !== null && overPrior ? overPrior(prior, text) : text);
    } catch (e) {
      return { ok: false, error: `could not write ${file} — ${(e && e.message) || e}` };
    }
    logIt(`${rec.id}: wrote ${relPath}`);
    return { ok: true, id: rec.id, file };
  }

  function isReadableFile(file) {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  }

  function sourceOf(rec) {
    if (rec.root !== 'user' || rec.isLink) return null;
    const sidecar = source.readSidecar(rec.dir);
    if (!sidecar || !sidecar.repo) return null;
    return {
      repo: sidecar.repo,
      ref: sidecar.ref == null ? null : sidecar.ref,
      subpath: sidecar.subpath == null ? null : sidecar.subpath,
      commit: sidecar.commit == null ? null : sidecar.commit,
    };
  }

  // What the settings Plugins section renders: one row per DISCOVERED plugin —
  // present on disk, whatever its state — plus the directories that failed
  // validation. A plugin that is quarantined must still appear, otherwise the
  // only UI that could clear it is the one that hides it.
  function status() {
    const recs = discover();
    const failures = failureRecord();
    return {
      plugins: recs.map((rec) => {
        const f = failures[rec.id] || null;
        return {
          id: rec.id,
          name: rec.manifest.name || rec.id,
          version: rec.manifest.version || null,
          description: rec.manifest.announce || null,
          enabled: isEnabled(rec),
          quarantined: isQuarantined(rec.id),
          failCount: Number(f && f.count) || 0,
          lastError: (f && f.error) || null,
          verbConflict: verbConflicts.get(rec.id) || null,
          restartRequired: restartRequired.get(rec.id) || null,
          root: rec.root || null,
          rootLabel: rec.rootLabel || null,
          linkedFrom: rec.root === 'user' && rec.isLink ? rec.dir : null,
          source: sourceOf(rec),
          scope: scopeOf(rec.manifest),
          reads: readsOf(rec.manifest),
          hasReadme: isReadableFile(path.join(rec.dir, 'README.md')),
        };
      }),
      problems: discoveryProblems.slice(),
      shadowed: discoveryShadowed.slice(),
      skipped: discoverySkipped.slice(),
    };
  }

  return {
    discover, isEnabled, enabledSet, setEnabledInSettings,
    loadAll, activateById, rescan, ensureUserRoot, listUserRoot, rendererInfo,
    validateCandidate, registerUserPlugin, unregisterUserPlugin, writeBundleFile, isTemplateFile,
    status, noteRendererActivation, clearFailures, isQuarantined,
    resolveSource, installFromSource, resolveUpdate, applyUpdate, removeSourcePlugin,
    libraryCatalog,
    _validateManifest: validateManifest,
    _isNewerVersion: isNewerVersion,
    _quarantineAfter: QUARANTINE_AFTER,
  };
}

module.exports = {
  createPluginLoader, validateManifest, isNewerVersion,
  readBundle, namespaceTemplateRefs, BUNDLE_PROMPT_KINDS, realPathOf,
};
