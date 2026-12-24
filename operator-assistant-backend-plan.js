'use strict';

const childProcess = require('child_process');
const nodeFs = require('fs');
const nodePath = require('path');

const { createProc, claudeVersion, envFor, keyNames, mcpConfigDoc, MIN_VERSION } = require('./operator-assistant-proc-claude.js');
const { promptOutsideArchive } = require('./operator-assistant-prompt-file.js');

const CONFIG_HOME = 'claude-home';
const MCP_FILE = 'claude-mcp.json';
const STOPS = Object.freeze(['login', 'limit']);

function createHealth({ now = Date.now } = {}) {
  let failed = null;
  let credits = null;
  let failures = 0;
  let watcher = null;
  const iso = (ms) => new Date(ms).toISOString();

  function set(nextFailed, nextCredits) {
    const was = JSON.stringify([failed, credits]);
    failed = nextFailed;
    credits = nextCredits;
    if (watcher && was !== JSON.stringify([failed, credits])) watcher();
  }

  function fail({ cause, text, resetsAt = null }) {
    failures += 1;
    const reset = Number.isFinite(resetsAt) ? { resetsAt: iso(resetsAt * 1000) } : {};
    if (failed && failed.cause === cause && failed.text === text && failed.resetsAt === reset.resetsAt) return;
    set({ cause, text, at: iso(now()), ...reset, switchTo: 'api' }, null);
  }

  function noteTurn(result, since) {
    if (STOPS.includes(result.fault)) fail({ cause: result.fault, text: result.text, resetsAt: result.resetsAt });
    else if (!result.isError && since === failures) set(null, result.plan && result.plan.isUsingOverage === true ? { at: iso(now()) } : null);
  }

  return { fail, noteTurn, mark: () => failures, state: () => ({ failed, credits }), watch: (fn) => { watcher = fn; } };
}

const basisOf = (turn) => (turn && turn.plan && turn.plan.isUsingOverage === true ? 'plan-credits' : 'plan');

function createPlanBackend({ bin, home, fs = nodeFs, path = nodePath, spawnSync = childProcess.spawnSync, interpreter = process.execPath, envOf = envFor, now = Date.now }) {
  const configDir = path.join(home, CONFIG_HOME);
  const health = createHealth({ now });
  let refused = null;
  let seen = null;

  function binSig(kept) {
    const places = bin.includes('/') ? [bin] : String(kept.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, bin));
    for (const file of places) {
      try {
        const st = fs.statSync(file);
        if (st.isFile()) return [fs.realpathSync(file), st.ino, st.size, st.mtimeMs].join(':');
      } catch { }
    }
    return null;
  }

  function version(kept) {
    const childEnv = env({ kept });
    const sig = binSig(kept);
    if (sig && seen && seen.sig === sig) return seen.v;
    const v = claudeVersion(bin, childEnv, spawnSync);
    seen = sig && !v.error ? { sig, v } : null;
    return v;
  }

  function env({ kept, chan = {}, route = null }) {
    const out = envOf({ base: kept, configDir, channel: chan.env || {} });
    const bad = keyNames(out);
    if (bad.length) throw Object.assign(new Error(`The Assistant refused to run, because the environment for the Claude CLI holds an API key variable (${bad.join(', ')}).`), { fault: 'key-source' });
    return route ? { ...out, ANTHROPIC_BASE_URL: route } : out;
  }

  function check(kept) {
    let v;
    try { v = version(kept); } catch (err) { return { needs: err.fault || 'claude', message: err.message }; }
    if (v.error) return { needs: 'claude', message: v.error };
    if (!v.ok) return { needs: 'claude-version', message: `claude ${v.version} at ${bin} is too old: the assistant needs ${MIN_VERSION} or newer.`, version: v.version };
    if (refused && refused.version === v.version) return { needs: refused.fault, message: refused.message, version: v.version };
    return { version: v.version, secret: null };
  }

  function preflight({ env: kept }) {
    const pre = check(kept);
    if (pre.needs) health.fail({ cause: pre.needs, text: pre.message });
    return pre;
  }

  function files({ coreFile = null } = {}) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const mcpConfig = path.join(home, MCP_FILE);
    const tmp = `${mcpConfig}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(mcpConfigDoc({ interpreter }))}\n`, { mode: 0o600 });
    fs.renameSync(tmp, mcpConfig);
    return { mcpConfig, ...(coreFile ? { coreFile: promptOutsideArchive(coreFile, { fs, path, home }) } : {}) };
  }

  function refuse({ fault, message, version: at }) {
    if (fault === 'containment' || fault === 'key-source') refused = { fault, message, version: at };
    health.fail({ cause: fault, text: message });
  }

  return { name: 'plan', prespawn: true, routed: true, relayed: true, gated: true, replays: true, basisOf, preflight, env, files, createProc, refuse, health };
}

module.exports = { createPlanBackend, createHealth, CONFIG_HOME, MCP_FILE };
