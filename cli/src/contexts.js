// contexts.js — the kubeconfig for clodexctl. ~/.clodex/cli/contexts.json,
// CLI-owned (deliberately separate from the GUI's peers array). Holds tokens,
// so it is created 0600 and its mode is checked on read (warn, don't fail, if
// group/world-readable — the operator may have reasons, but they should know).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { CliError, EXIT, refuseHyphenValue } = require('./errors');
const { resolveDataDir, localEngine, readNodeTokenFile, platformDataDirs, DEFAULT_REMOTE_PORT, SANDBOX_TOKEN_KEY } = require('./import');
const { checkPin } = require('./ssh-pin');

function cliDir() { return path.join(os.homedir(), '.clodex', 'cli'); }
function contextsPath() { return path.join(cliDir(), 'contexts.json'); }

// Load the raw file, or an empty store if absent. Warns (once) on a loose mode.
function load(file = contextsPath(), { warn = defaultWarn } = {}) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf-8'); }
  catch (e) {
    if (e.code === 'ENOENT') return { current: null, contexts: {} };
    throw Object.assign(new CliError(EXIT.USAGE, `cannot read contexts file: ${e.message}`), { reason: 'unreadable' });
  }
  // Chmod check: warn if group/world can read the token file.
  try {
    const mode = fs.statSync(file).mode & 0o777;
    if (mode & 0o077) warn(`contexts file ${file} is mode ${mode.toString(8)} — tokens are group/world-readable; run: chmod 600 ${file}`);
  } catch {}
  let obj;
  try { obj = JSON.parse(raw); }
  catch (e) { throw Object.assign(new CliError(EXIT.USAGE, `contexts file is not valid JSON: ${e.message}`), { reason: 'not-json' }); }
  if (!obj || typeof obj !== 'object') throw Object.assign(new CliError(EXIT.USAGE, 'contexts file must be a JSON object'), { reason: 'not-an-object' });
  return { current: obj.current || null, contexts: obj.contexts && typeof obj.contexts === 'object' ? obj.contexts : {} };
}

// Persist the store 0600. Creates ~/.clodex/cli with 0700 if needed.
function save(store, file = contextsPath()) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = JSON.stringify({ current: store.current || null, contexts: store.contexts || {} }, null, 2) + '\n';
  let target = file;
  try { target = fs.realpathSync(file); } catch {}
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
  try { fs.chmodSync(target, 0o600); } catch {}
}

function loadOrEmpty(file = contextsPath(), { warn = () => {}, readOnly = false } = {}) {
  try { return load(file, { warn }); }
  catch (e) {
    if (readOnly) return { current: null, contexts: {}, unreadable: e.reason || 'unreadable' };
    throw e;
  }
}

// Validate + normalize one context entry (as stored). Exactly one transport.
// Cloud kinds (ssm/kubectl/gcloud/az) are typed OBJECTS validated per-kind; ssh
// stays a scalar string and tunnel a raw argv array. Unknown sibling fields
// inside a kind object are IGNORED (forward compat), never rejected.
const TRANSPORT_KINDS = ['url', 'ssh', 'tunnel', 'ssm', 'kubectl', 'gcloud', 'az'];

// `deploy` (t54) — WHICH flavor created this node, so a later `upgrade <ctx>`
// can route without archaeology. A kubectl transport does answer it (t951: helm
// alone writes one), but ssh cannot: the ssh flavor and a REMOTE-DOCKER deploy
// both save `{ssh: user@host}`. Ambiguous there by construction, hence a field.
//
// Optional and unvalidated-when-absent: contexts written before this field
// simply lack it, so there is no migration. A consumer that needs the flavor
// must say what it cannot determine rather than guess.
//
// DATA, NOT CODE, and the shape check is what makes that mechanical rather
// than a convention: every field must be a scalar (string/number/boolean). An
// argv is an ARRAY and a flag blob is an OBJECT, so both are rejected by the
// shape rule itself — there is no spelling of "the command line we ran" that
// fits through here. That matters because this file is user-editable and a
// persisted argv is a command line the tool would later execute.
//
// SHAPE is strict; ENUM MEMBERSHIP is not, and the split is deliberate (t55).
// validateEntry gates EVERY verb, so rejecting a flavor string this build does
// not recognize would make a context written by a NEWER clodexctl unusable for
// `sessions`, `web`, `describe node --test` — against a node that is up, reachable, and
// whose TRANSPORT this build understands perfectly. That is a working context
// killed by an advisory field only one verb reads. So an unrecognized flavor is
// stored and carried without complaint, and `upgrade` — the verb that actually
// needs to route on it — is what refuses, naming the flavor. The error then
// lands where the operator can act on it.
//
// A flavor that is absent, empty or non-string is a different case: that record
// is MALFORMED, not forward-compatible (the names it carries are meaningless
// without the flavor that interprets them), so it is still rejected here.
const DEPLOY_FLAVORS = ['ssh', 'docker', 'ssm', 'helm', 'fargate'];
function validateDeploy(dep) {
  if (!dep || typeof dep !== 'object' || Array.isArray(dep)) {
    throw new CliError(EXIT.USAGE, 'context "deploy" must be an object (e.g. {"flavor":"helm","release":"n","namespace":"clodex"})');
  }
  if (typeof dep.flavor !== 'string' || dep.flavor === '') {
    throw new CliError(EXIT.USAGE, `context "deploy" needs a non-empty string flavor (this build knows ${DEPLOY_FLAVORS.join(', ')}; an unknown one is stored fine, but a missing one leaves the record uninterpretable)`);
  }
  for (const k of Object.keys(dep)) {
    const v = dep[k];
    if (v == null) continue;
    const t = typeof v;
    if (t !== 'string' && t !== 'number' && t !== 'boolean') {
      throw new CliError(EXIT.USAGE, `context "deploy.${k}" must be a scalar (string/number/boolean), got ${Array.isArray(v) ? 'an array' : t} — "deploy" records identifying NAMES, never an argv or a blob of flags to re-run`);
    }
  }
  return dep;
}

const SSH_PIN_FIELDS = ['keyType', 'blob', 'host', 'user', 'port'];
function validateSshPin(entry) {
  const pin = entry.sshPin;
  const bad = (text) => { throw new CliError(EXIT.USAGE, `context ${text}`); };
  if (entry.ssh == null) bad('"sshPin" goes only with the ssh transport');
  if (!pin || typeof pin !== 'object' || Array.isArray(pin)) bad(`"sshPin" must be an object with ${SSH_PIN_FIELDS.join(', ')}`);
  if (Object.keys(pin).some((k) => !SSH_PIN_FIELDS.includes(k))) bad(`"sshPin" holds a field that is not one of ${SSH_PIN_FIELDS.join(', ')}`);
  const checked = checkPin(pin);
  if (!checked.ok && checked.reason === 'key-type') bad('"sshPin.keyType" must be an ssh host key type this build knows');
  if (!checked.ok) bad('"sshPin.blob" must be the public host key of that type, in base64');
  for (const k of ['host', 'user']) {
    if (typeof pin[k] !== 'string' || !/^[^\s-]\S*$/.test(pin[k])) bad(`"sshPin.${k}" must be a non-empty string with no blank that does not start with "-"`);
  }
  if (!Number.isInteger(pin.port) || pin.port < 1 || pin.port > 65535) bad('"sshPin.port" must be an integer from 1 to 65535');
}

function validateEntry(entry) {
  if (!entry || typeof entry !== 'object') throw new CliError(EXIT.USAGE, 'context entry must be an object');
  const kinds = TRANSPORT_KINDS.filter((k) => entry[k] != null);
  if (kinds.length === 0) throw new CliError(EXIT.USAGE, 'context needs one transport: --url, --ssh, --tunnel, or a cloud kind (--ssm/--ssm-ecs/--kubectl/--gcloud-iap/--az-bastion)');
  if (kinds.length > 1) throw new CliError(EXIT.USAGE, `context has conflicting transports (${kinds.join(', ')}) — pick one`);
  if (entry.tunnel != null && (!Array.isArray(entry.tunnel) || entry.tunnel.length === 0)) {
    throw new CliError(EXIT.USAGE, 'tunnel must be a non-empty argv array');
  }
  if (entry.tunnel != null && !entry.tunnel.some((a) => String(a).includes('{port}'))) {
    throw new CliError(EXIT.USAGE, 'tunnel argv must contain a {port} placeholder');
  }
  if (entry.ssh != null) refuseHyphenValue('ssh', 'destination', '--ssh', entry.ssh);
  if (entry.ssm != null) validateSsm(entry.ssm);
  if (entry.kubectl != null) validateObjKind(entry.kubectl, 'kubectl', 'target', '--kubectl');
  if (entry.gcloud != null) validateObjKind(entry.gcloud, 'gcloud', 'instance', '--gcloud-iap');
  if (entry.az != null) validateAz(entry.az);
  if (entry.deploy != null) validateDeploy(entry.deploy);
  if (entry.sshPin !== undefined) validateSshPin(entry);
  return entry;
}

// ssm: an object taking EXACTLY ONE of target | ecs. An ecs spec must parse as
// CLUSTER/FAMILY (validated at add time, not just at open).
function validateSsm(ssm) {
  if (!ssm || typeof ssm !== 'object') throw new CliError(EXIT.USAGE, 'ssm transport must be an object');
  const has = ['target', 'ecs'].filter((k) => ssm[k] != null && String(ssm[k]) !== '');
  if (has.length === 0) throw new CliError(EXIT.USAGE, 'ssm needs one of --ssm TARGET or --ssm-ecs CLUSTER/FAMILY');
  if (has.length > 1) throw new CliError(EXIT.USAGE, 'ssm takes exactly one of --ssm / --ssm-ecs, not both');
  if (ssm.ecs != null && String(ssm.ecs) !== '') {
    const s = String(ssm.ecs);
    const slash = s.indexOf('/');
    if (slash < 0 || slash !== s.lastIndexOf('/') || slash === 0 || slash === s.length - 1) {
      throw new CliError(EXIT.USAGE, `--ssm-ecs must be CLUSTER/FAMILY (one slash, both halves non-empty), got "${s}"`);
    }
  }
}

// A single-required-field object kind (kubectl.target, gcloud.instance).
function validateObjKind(obj, kind, field, flag) {
  if (!obj || typeof obj !== 'object') throw new CliError(EXIT.USAGE, `${kind} transport must be an object`);
  if (obj[field] == null || String(obj[field]) === '') throw new CliError(EXIT.USAGE, `${kind} needs ${flag} — a non-empty ${field}`);
  refuseHyphenValue(kind, field, flag, obj[field]);
}

// az: all three of bastion / resourceGroup / target required; name each missing.
function validateAz(az) {
  if (!az || typeof az !== 'object') throw new CliError(EXIT.USAGE, 'az transport must be an object');
  const need = { bastion: '--az-bastion', resourceGroup: '--az-resource-group', target: '--az-target' };
  const missing = Object.keys(need).filter((k) => az[k] == null || String(az[k]) === '');
  if (missing.length) throw new CliError(EXIT.USAGE, `az transport needs ${missing.map((k) => need[k]).join(', ')}`);
}

function resolve(store, { ctxName = null, env = process.env, flags = {}, platform = process.platform, home = os.homedir(), nodeTokenFile = false, warn = () => {} } = {}) {
  let entry = null;
  let label = null;

  // Base: a named context, or the current one (only if neither --url nor env
  // URL fully overrides — but we still honor an explicit --ctx even alongside
  // flags, to allow "this context but a different token").
  const wanted = ctxName || store.current;
  if (wanted) {
    entry = Object.hasOwn(store.contexts, wanted) ? store.contexts[wanted] : undefined;
    if (ctxName && !entry) throw new CliError(EXIT.USAGE, `no such node: ${ctxName}`
      + (store.unreadable ? ` (the contexts file could not be used: ${store.unreadable})` : ''));
    if (entry) { entry = { ...entry }; label = wanted; }
  }

  // Env layer (CLODEX_URL / CLODEX_TOKEN). A URL switches transport to direct.
  let envUrl = env.CLODEX_URL && String(env.CLODEX_URL).trim();
  let envToken = env.CLODEX_TOKEN && String(env.CLODEX_TOKEN).trim();
  if (flags.ctx && (envUrl || envToken)) {
    if (!flags.url && !flags.ssh) warn(`using the named context "${wanted}"; CLODEX_URL/CLODEX_TOKEN from the environment ignored`);
    envUrl = '';
    envToken = '';
  }
  if (envUrl) { entry = { url: envUrl }; label = '(env)'; }
  if (envToken) { entry = { ...(entry || {}), token: envToken }; if (!envUrl && !label) label = '(env)'; }

  // Flag layer (highest). --url wins over everything and forces direct.
  // --url and --ssh together is a contradiction (two transports, one call) —
  // reject rather than let code order silently pick a winner.
  if (flags.url && flags.ssh) {
    throw new CliError(EXIT.USAGE, 'pass either --url or --ssh, not both (one transport per call)');
  }
  if (flags.url) { entry = { url: String(flags.url) }; label = '(flags)'; }
  if (flags.ssh) { entry = { ssh: String(flags.ssh), ...(flags.remotePort ? { remotePort: flags.remotePort } : {}) }; label = '(flags)'; }
  if (flags.token) { entry = { ...(entry || {}), token: String(flags.token) }; if (!label) label = '(flags)'; }
  if (flags.remotePort && entry && entry.ssh && !flags.ssh) entry.remotePort = flags.remotePort;

  if (entry && entry.url && !entry.token && isLoopbackUrl(entry.url)) {
    const local = localEngineEntry({ env, platform, home });
    if (local && local.token && targetsLocalEngine(entry.url, local.url)) entry.token = local.token;
  }

  let refused = null;
  if (!entry) {
    const lookup = nodeTokenFile && !store.unreadable && !wanted && !namesTarget(flags) && !engineSteered({ env, flags, platform, home });
    entry = localEngineEntry({ env, platform, home, nodeTokenFile: lookup });
    if (entry && !entry.url) { refused = entry.tokenFileReason; entry = null; }
    if (entry) {
      label = '(local engine)';
      if (store.unreadable && !entry.token) entry.storeReason = store.unreadable;
    }
  }
  if (!entry) {
    throw new CliError(EXIT.USAGE,
      'no context selected — set one with `clodexctl create node … && clodexctl use node …`, or pass --url/--token (or CLODEX_URL/CLODEX_TOKEN), or run inside a Clodex box, where the local engine is the default'
      + (refused ? ` (the node's wire token file was not used: ${refused})` : '')
      + (store.unreadable ? ` (the contexts file could not be used: ${store.unreadable})` : ''));
  }
  validateEntry(entry);
  return { ...entry, name: label };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function urlHostPort(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
  return { host: u.hostname.toLowerCase(), port };
}

function isLoopbackUrl(url) {
  const target = urlHostPort(url);
  return target != null && LOOPBACK_HOSTS.has(target.host);
}

function targetsLocalEngine(url, engineUrl) {
  const target = urlHostPort(url);
  const engine = urlHostPort(engineUrl);
  return target != null && engine != null && LOOPBACK_HOSTS.has(target.host) && target.port === engine.port;
}

const TARGET_FLAGS = [
  'ctx', 'url', 'host', 'port', 'remotePort', 'target', 'ssh', 'tunnel', 'ssm', 'ssm-ecs', 'kubectl',
  'gcloud-iap', 'az-bastion', 'az-resource-group', 'az-target',
];
const namesTarget = (flags) => TARGET_FLAGS.some((f) => flags[f] != null);

const SEAT_ENV = ['CLODEX_SEAT', 'CLODEX_INTENT_SOCK', 'CLODEX_SEAT_WORK'];
const inSeat = (env) => SEAT_ENV.some((k) => env[k] !== undefined);

function engineSteered({ env, flags, platform, home }) {
  if (env.CLODEX_DATA_DIR || flags['data-dir'] != null) return true;
  const fixed = platformDataDirs({}, platform, home);
  return platformDataDirs(env, platform, home).some((dir, i) => path.resolve(dir) !== path.resolve(fixed[i]));
}

function localEngineEntry({ env, platform, home, nodeTokenFile = false }) {
  let dataDir = null;
  try { dataDir = resolveDataDir({ env, platform, home }).dir; } catch (e) {
    if (!(e instanceof CliError) || e.exitCode !== EXIT.NOTFOUND) throw e;
  }
  const found = dataDir ? localEngine(dataDir, undefined, env) : { url: `http://127.0.0.1:${DEFAULT_REMOTE_PORT}`, token: null };
  const envToken = env[SANDBOX_TOKEN_KEY] && String(env[SANDBOX_TOKEN_KEY]).trim();
  const token = envToken || found.token;
  if (token) return { url: found.url, token };
  let tokenFileReason = null;
  if (nodeTokenFile) {
    const read = inSeat(env) ? { token: null, reason: 'seat' } : readNodeTokenFile(home);
    if (read.token) return { url: found.url, token: read.token };
    tokenFileReason = read.reason;
  }
  if (!dataDir || !fs.existsSync(path.join(dataDir, 'ui-settings.json'))) {
    return tokenFileReason && !['missing', 'seat'].includes(tokenFileReason) ? { url: null, tokenFileReason } : null;
  }
  return { url: found.url, ...(tokenFileReason ? { tokenFileReason } : {}) };
}

function defaultWarn(msg) { process.stderr.write(`clodexctl: warning: ${msg}\n`); }

// validateDeploy and DEPLOY_FLAVORS stay PRIVATE, like every other per-kind
// validator here: validateEntry is the only door (pinned by
// test/stores.test.js, which explains why widening this surface is how a leaf
// stops being a leaf).
module.exports = {
  cliDir, contextsPath, load, loadOrEmpty, save, validateEntry, resolve,
};
