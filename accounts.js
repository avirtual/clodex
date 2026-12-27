'use strict';

const LABEL_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PLANS = new Set(['pro', 'max', 'team', 'api', 'unknown']);
const DEFAULT_LABEL = 'default';
const { RESERVED_LABELS } = require('./renderer/lib/account-select');
const API_KEY_MAX = 512;
const SHARED_LINKS = ['projects', 'plugins', 'skills', 'agents', 'commands'];
const { withClaudeConfigLock } = require('./claude-config-lock');
const { createStoreJson } = require('./store-json');

function modelOfArgs(argv) {
  const a = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (typeof v !== 'string') continue;
    if ((v === '--model' || v === '-m') && typeof a[i + 1] === 'string') return a[i + 1];
    if (v.startsWith('--model=')) return v.slice('--model='.length);
  }
  return '';
}

function effectiveModel(entry, { settingsModelFor } = {}) {
  if (!entry || typeof entry !== 'object') return '';
  const arg = modelOfArgs(entry.extraArgs);
  if (arg) return arg;
  const env = (entry.env && typeof entry.env === 'object') ? entry.env : {};
  if (typeof env.ANTHROPIC_MODEL === 'string' && env.ANTHROPIC_MODEL) return env.ANTHROPIC_MODEL;
  if (typeof settingsModelFor !== 'function') return '';
  return String(settingsModelFor(env.CLAUDE_CONFIG_DIR || '') || '');
}

function trustProjects(defaultConfig) {
  const src = (defaultConfig && typeof defaultConfig.projects === 'object' && defaultConfig.projects) || {};
  const out = {};
  for (const [cwd, entry] of Object.entries(src)) {
    if (!entry || typeof entry !== 'object' || entry.hasTrustDialogAccepted !== true) continue;
    const row = { hasTrustDialogAccepted: true };
    if (entry.hasClaudeMdExternalIncludesApproved === true) row.hasClaudeMdExternalIncludesApproved = true;
    out[cwd] = row;
  }
  return out;
}

function modelSelects(argModel, wanted) {
  const have = String(argModel || '');
  const want = String(wanted || '');
  if (!have || !want) return false;
  if (have === want) return true;
  const fableish = (s) => s === 'fable' || /^claude-fable(-|$)/.test(s);
  return fableish(have) && fableish(want);
}

const ACCOUNT_UNREADABLE = 'the accounts registry could not be read';

function resolveAccountLabel(store, label) {
  const want = String(label == null ? '' : label).trim();
  if (!want || want === DEFAULT_LABEL) return { ok: true, label: null, configDir: null, reason: null };
  let configDir = null;
  let labels = [];
  try {
    if (!store || typeof store.configDirFor !== 'function') {
      return { ok: false, label: want, configDir: null, reason: 'unreadable', error: ACCOUNT_UNREADABLE };
    }
    configDir = store.configDirFor(want) || null;
    labels = (typeof store.list === 'function' ? store.list() : [])
      .map((a) => a && a.label).filter(Boolean);
  } catch {
    return { ok: false, label: want, configDir: null, reason: 'unreadable', error: ACCOUNT_UNREADABLE };
  }
  if (!configDir) {
    return {
      ok: false,
      label: want,
      configDir: null,
      reason: 'absent',
      error: `no account "${want}" — accounts: ${labels.length ? labels.join(', ') : DEFAULT_LABEL}`,
    };
  }
  return { ok: true, label: want, configDir, reason: null };
}

function accountMissingError(roleKey, miss) {
  if (miss && miss.reason === 'platform') {
    return `role ${roleKey}: account "${miss.label}" is a Claude config dir; Codex roles take no account yet`;
  }
  const why = (miss && miss.reason === 'unreadable')
    ? 'but the accounts registry could not be read'
    : 'which is not in the accounts registry';
  return `role ${roleKey} names account "${miss ? miss.label : ''}", ${why}`;
}

function createAccounts(deps = {}) {
  const fs = deps.fs || require('fs');
  const path = deps.path || require('path');
  const os = deps.os || require('os');
  const clodexHome = deps.clodexHome || path.join(os.homedir(), '.clodex');
  const claudeHome = deps.claudeHome || path.join(os.homedir(), '.claude');
  const claudeConfigFile = deps.claudeConfigFile || path.join(path.dirname(claudeHome), '.claude.json');
  const log = deps.log || null;

  const norm = (p) => normDir(path, p);
  const registryFile = path.join(clodexHome, 'accounts.json');
  const accountsDir = path.join(clodexHome, 'accounts');
  const { readStoreJson, refuseUnreadable } = createStoreJson({ fs });
  let registryUnreadable = false;

  function defaultRow() {
    return { label: DEFAULT_LABEL, email: null, configDir: claudeHome, plan: 'unknown', addedAt: null };
  }

  function sanitizeRow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const label = String(raw.label || '');
    if (!LABEL_RE.test(label) || RESERVED_LABELS.has(label)) return null;
    const configDir = String(raw.configDir || '');
    if (!path.isAbsolute(configDir)) return null;
    return {
      label,
      email: raw.email == null ? null : String(raw.email),
      configDir,
      plan: PLANS.has(raw.plan) ? raw.plan : 'unknown',
      addedAt: Number.isFinite(raw.addedAt) ? raw.addedAt : null,
    };
  }

  function load() {
    const r = readStoreJson(registryFile, (obj) => !!obj && typeof obj === 'object' && Array.isArray(obj.accounts));
    registryUnreadable = r.state === 'unreadable';
    if (r.state !== 'ok') return [];
    return r.value.accounts.map(sanitizeRow).filter(Boolean);
  }

  function save(rows) {
    if (registryUnreadable) refuseUnreadable(registryFile);
    try { fs.mkdirSync(clodexHome, { recursive: true }); } catch {}
    const tmp = `${registryFile}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ accounts: rows }, null, 2)}\n`, { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch {}
    fs.renameSync(tmp, registryFile);
  }

  function list() {
    return [defaultRow(), ...load()].map((row) => ({ ...row, apiKey: dirHasApiKey(row.configDir) }));
  }

  function listStrict() {
    const rows = list();
    if (registryUnreadable) throw Object.assign(new Error(ACCOUNT_UNREADABLE), { code: 'ACCOUNT_UNREADABLE' });
    return rows;
  }

  function configDirFor(label) {
    const want = String(label || '');
    if (want === DEFAULT_LABEL) return claudeHome;
    const hit = load().find((a) => a.label === want);
    return hit ? hit.configDir : null;
  }

  function resolveLabel(rows, configDir) {
    const dir = norm(configDir);
    if (!dir) return null;
    if (dir === norm(claudeHome)) return DEFAULT_LABEL;
    const hit = rows.find((a) => norm(a.configDir) === dir);
    if (hit) return hit.label;
    return path.basename(dir);
  }

  function labelFor(configDir) {
    return resolveLabel(load(), configDir);
  }

  function labelResolver() {
    const rows = load();
    return (configDir) => resolveLabel(rows, configDir);
  }

  function readSettingsModel(configDir) {
    const dir = String(configDir || '') || claudeHome;
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'));
      if (obj && typeof obj.model === 'string') return obj.model;
    } catch {}
    return '';
  }

  function settingsModelResolver() {
    const memo = new Map();
    return (configDir) => {
      const key = String(configDir || '');
      if (!memo.has(key)) memo.set(key, readSettingsModel(key));
      return memo.get(key);
    };
  }

  function readDefaultConfig() {
    try {
      const obj = JSON.parse(fs.readFileSync(claudeConfigFile, 'utf-8'));
      return (obj && typeof obj === 'object') ? obj : null;
    } catch { return null; }
  }

  function readTheme() {
    const obj = readDefaultConfig();
    if (obj && typeof obj.theme === 'string' && obj.theme) return obj.theme;
    return 'dark';
  }

  function writeJsonAtomic(file, body) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch {}
    fs.renameSync(tmp, file);
  }

  function mergeTrust(label) {
    const dir = configDirFor(label);
    if (!dir || label === DEFAULT_LABEL) return 0;
    const trusted = trustProjects(readDefaultConfig());
    const cwds = Object.keys(trusted);
    if (!cwds.length) return 0;
    const file = path.join(dir, '.claude.json');
    return withClaudeConfigLock({ fs, file, log, sleepFn: deps.sleepFn, fn: () => {
      let body;
      try { body = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return 0; }
      if (!body || typeof body !== 'object') return 0;
      const projects = (body.projects && typeof body.projects === 'object') ? body.projects : {};
      for (const cwd of cwds) {
        const existing = (projects[cwd] && typeof projects[cwd] === 'object') ? projects[cwd] : {};
        projects[cwd] = { ...existing, ...trusted[cwd] };
      }
      writeJsonAtomic(file, { ...body, projects });
      return cwds.length;
    } });
  }

  function exists(p) {
    try { fs.lstatSync(p); return true; } catch { return false; }
  }

  function copySettings(dir, { overwrite }) {
    const src = path.join(claudeHome, 'settings.json');
    const dest = path.join(dir, 'settings.json');
    if (!fs.existsSync(src)) return false;
    if (exists(dest) && !overwrite) return false;
    fs.writeFileSync(dest, fs.readFileSync(src), { mode: 0o600 });
    return true;
  }

  function mint(label) {
    if (!LABEL_RE.test(String(label || '')) || RESERVED_LABELS.has(label)) {
      throw new Error(`invalid account label "${label}" — must match ${LABEL_RE}`);
    }
    const dir = path.join(accountsDir, label);
    fs.mkdirSync(dir, { recursive: true });
    try { fs.chmodSync(dir, 0o700); } catch {}

    const configFile = path.join(dir, '.claude.json');
    withClaudeConfigLock({ fs, file: configFile, log, sleepFn: deps.sleepFn, fn: () => {
      if (exists(configFile)) return;
      const body = { hasCompletedOnboarding: true, theme: readTheme(), projects: trustProjects(readDefaultConfig()) };
      fs.writeFileSync(configFile, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    } });
    for (const name of SHARED_LINKS) {
      const target = path.join(claudeHome, name);
      const link = path.join(dir, name);
      if (!fs.existsSync(target) || exists(link)) continue;
      try { fs.symlinkSync(target, link); } catch {}
    }
    copySettings(dir, { overwrite: false });
    return dir;
  }

  function resync(label) {
    const dir = configDirFor(label);
    if (!dir) return { ok: false, error: `unknown account "${label}"` };
    if (label === DEFAULT_LABEL) return { ok: false, error: 'the default account is the source, not a copy' };
    const prior = keyedSettings(label);
    const key = prior.error ? undefined : envOf(prior.body).ANTHROPIC_API_KEY;
    const had = typeof key === 'string' && key.length > 0;
    if (had && readSettings(path.join(claudeHome, 'settings.json')).error) {
      return { ok: false, error: 'default settings.json is not a JSON object; the account key would be lost' };
    }
    const copied = copySettings(dir, { overwrite: true });
    const keyKept = copied && norm(dir) !== norm(claudeHome) ? restoreKey(dir, had ? key : null) : had;
    return { ok: true, copied, trusted: mergeTrust(label), keyKept };
  }

  function restoreKey(dir, key) {
    const file = path.join(dir, 'settings.json');
    const read = readSettings(file);
    if (read.error) return false;
    const env = envOf(read.body);
    if (key) {
      writeSettings(file, { ...read.body, env: { ...env, ANTHROPIC_API_KEY: key } });
      return true;
    }
    if (Object.prototype.hasOwnProperty.call(env, 'ANTHROPIC_API_KEY')) {
      const { ANTHROPIC_API_KEY: _drop, ...rest } = env;
      writeSettings(file, { ...read.body, env: rest });
    }
    return false;
  }

  function readSettings(file) {
    if (!exists(file)) return { body: {} };
    let body;
    try { body = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return { error: 'settings.json is not valid JSON' }; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'settings.json is not a JSON object' };
    return { body };
  }

  function keyedSettings(label) {
    const want = String(label || '');
    if (want === DEFAULT_LABEL) return { error: 'the default account is ~/.claude itself; key a registered account' };
    const dir = configDirFor(want);
    if (!dir) return { error: `unknown account "${want}"` };
    if (norm(dir) === norm(claudeHome)) return { error: `account "${want}" points at ~/.claude; key a registered account` };
    const file = path.join(dir, 'settings.json');
    const read = readSettings(file);
    if (read.error) return { error: `account "${want}": ${read.error}` };
    return { dir, file, body: read.body };
  }

  function envOf(body) {
    return (body.env && typeof body.env === 'object' && !Array.isArray(body.env)) ? body.env : {};
  }

  function writeSettings(file, body) {
    writeJsonAtomic(file, body);
    fs.chmodSync(file, 0o600);
  }

  function setApiKey(label, key) {
    if (typeof key !== 'string' || !key.length || /\s/.test(key) || key.length > API_KEY_MAX) {
      return { ok: false, error: `an API key is 1-${API_KEY_MAX} characters with no whitespace` };
    }
    const t = keyedSettings(label);
    if (t.error) return { ok: false, error: t.error };
    fs.mkdirSync(t.dir, { recursive: true });
    writeSettings(t.file, { ...t.body, env: { ...envOf(t.body), ANTHROPIC_API_KEY: key } });
    return { ok: true };
  }

  function clearApiKey(label) {
    const t = keyedSettings(label);
    if (t.error) return { ok: false, error: t.error };
    const env = envOf(t.body);
    if (!Object.prototype.hasOwnProperty.call(env, 'ANTHROPIC_API_KEY')) return { ok: true };
    const { ANTHROPIC_API_KEY: _drop, ...rest } = env;
    writeSettings(t.file, { ...t.body, env: rest });
    return { ok: true };
  }

  function hasApiKey(label) {
    return dirHasApiKey(configDirFor(label));
  }

  function dirHasApiKey(dir) {
    if (!dir) return false;
    const read = readSettings(path.join(dir, 'settings.json'));
    if (read.error) return false;
    const v = envOf(read.body).ANTHROPIC_API_KEY;
    return typeof v === 'string' && v.length > 0;
  }

  function add({ label, email = null, plan = 'unknown', configDir = null } = {}) {
    const want = String(label || '');
    if (!LABEL_RE.test(want)) throw new Error(`invalid account label "${label}" — must match ${LABEL_RE}`);
    if (want === DEFAULT_LABEL) throw new Error(`"${DEFAULT_LABEL}" is the implicit account and cannot be added`);
    if (RESERVED_LABELS.has(want)) throw new Error(`"${want}" is reserved and cannot be added`);
    if (!PLANS.has(plan)) throw new Error(`invalid plan "${plan}" — one of ${[...PLANS].join('|')}`);
    const rows = load();
    if (registryUnreadable) refuseUnreadable(registryFile);
    if (rows.some((a) => a.label === want)) throw new Error(`account "${want}" already exists`);
    let dir = configDir ? String(configDir) : '';
    if (dir && !path.isAbsolute(dir)) throw new Error(`configDir must be absolute, got "${dir}"`);
    if (!dir) dir = mint(want);
    const row = {
      label: want,
      email: email == null ? null : String(email),
      configDir: dir,
      plan,
      addedAt: Date.now(),
    };
    rows.push(row);
    save(rows);
    return row;
  }

  function remove(label) {
    const rows = load();
    const next = rows.filter((a) => a.label !== String(label || ''));
    if (next.length === rows.length) return false;
    save(next);
    return true;
  }

  function update(label, patch) {
    const want = String(label || '');
    if (want === DEFAULT_LABEL) throw new Error(`"${DEFAULT_LABEL}" is the implicit account and cannot be changed`);
    const fields = patch && typeof patch === 'object' ? patch : {};
    if (Object.keys(fields).some((k) => k !== 'plan' && k !== 'email')) throw new Error(`account "${want}": only plan and email can be changed`);
    const hasPlan = fields.plan !== undefined;
    if (hasPlan && !PLANS.has(fields.plan)) throw new Error(`account "${want}": invalid plan — one of ${[...PLANS].join('|')}`);
    listStrict();
    const rows = load();
    if (registryUnreadable) refuseUnreadable(registryFile);
    const row = rows.find((a) => a.label === want);
    if (!row) throw new Error(`unknown account "${want}"`);
    if (hasPlan && row.plan === 'api' && fields.plan !== 'api' && dirHasApiKey(row.configDir)) {
      throw new Error(`account "${want}" holds an API key; clear the key first`);
    }
    if (hasPlan) row.plan = fields.plan;
    if (fields.email !== undefined) row.email = fields.email == null || fields.email === '' ? null : String(fields.email);
    save(rows);
    return row;
  }

  return {
    LABEL_RE,
    PLANS,
    registryFile,
    accountsDir,
    list,
    listStrict,
    add,
    remove,
    update,
    labelFor,
    labelResolver,
    settingsModelResolver,
    configDirFor,
    mint,
    resync,
    setApiKey,
    clearApiKey,
    hasApiKey,
    mergeTrust,
  };
}

function normDir(path, p) {
  if (typeof p !== 'string' || !p) return '';
  const r = path.resolve(p);
  return r.length > 1 && r.endsWith(path.sep) ? r.slice(0, -1) : r;
}

async function sweepAccountMove({ model, label, liveSessions, getEntry, configDirFor, applyArgs, settingsModelFor, mergeTrust, path = require('path') }) {
  const norm = (p) => normDir(path, p);
  const dir = configDirFor(label);
  if (!dir) return { ok: false, error: `unknown account "${label}"`, moved: [], skipped: [] };
  const toDefault = String(label) === DEFAULT_LABEL;
  if (!toDefault && typeof mergeTrust === 'function') {
    try { mergeTrust(label); } catch {}
  }

  const moved = [];
  const skipped = [];
  for (const live of Array.from(liveSessions)) {
    const name = live.name;
    if (live.type !== 'claude') { skipped.push({ name, reason: 'not a claude session' }); continue; }
    const entry = getEntry(name);
    const have = effectiveModel(entry, { settingsModelFor });
    if (!modelSelects(have, model)) {
      const why = have ? '' : ' (no --model flag and no settings.json model)';
      skipped.push({ name, reason: `model ${model} not selected${why}` });
      continue;
    }
    const prevEnv = (entry && entry.env && typeof entry.env === 'object') ? entry.env : {};
    const already = prevEnv.CLAUDE_CONFIG_DIR ? !toDefault && norm(prevEnv.CLAUDE_CONFIG_DIR) === norm(dir) : toDefault;
    if (already) { skipped.push({ name, reason: `already on account ${label}` }); continue; }
    if (live.activityState && live.activityState !== 'idle') {
      skipped.push({ name, reason: 'session is mid-turn' });
      continue;
    }
    const env = { ...prevEnv };
    if (toDefault) delete env.CLAUDE_CONFIG_DIR;
    else env.CLAUDE_CONFIG_DIR = dir;
    const res = await applyArgs(name, {
      extraArgs: (entry && entry.extraArgs) || [],
      proxy: (entry && entry.proxy) ?? null,
      env,
      restart: true,
    }, entry && entry.workspaceId);
    if (res && res.ok) moved.push(name);
    else skipped.push({ name, reason: (res && res.error) || 'restart failed' });
  }
  return { ok: true, moved, skipped };
}

module.exports = { createAccounts, sweepAccountMove, modelOfArgs, modelSelects, effectiveModel, trustProjects, resolveAccountLabel, accountMissingError, LABEL_RE, PLANS, SHARED_LINKS, DEFAULT_LABEL, ACCOUNT_UNREADABLE };
