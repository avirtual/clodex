'use strict';

const { createProc, clodentVersion, MIN_VERSION } = require('./operator-assistant-proc.js');

const { promptOutsideArchive } = require('./operator-assistant-prompt-file.js');

const SETTINGS = { statusLine: { type: 'command', command: 'true' } };
const ENV_KEEP = ['PATH', 'HOME', 'TMPDIR', 'LANG'];

function pick(env) {
  const out = {};
  for (const k of ENV_KEEP) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

function createApiBackend({ fs, path, home, accountDir, bin, spawnSync }) {
  const clodentHome = path.join(home, 'clodent-home');
  const settingsFile = path.join(home, 'replay-settings.json');

  function preflight({ env: kept }) {
    let isDir = false;
    try { isDir = fs.statSync(accountDir).isDirectory(); } catch { }
    if (!isDir) return { needs: 'account', message: `account dir not found: ${accountDir}` };
    const settings = path.join(accountDir, 'settings.json');
    let key = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(settings, 'utf8'));
      key = parsed && parsed.env && parsed.env.ANTHROPIC_API_KEY;
    } catch { }
    if (typeof key !== 'string' || !key) return { needs: 'key', message: `${settings} has no env.ANTHROPIC_API_KEY` };
    const v = clodentVersion(bin, { ...pick(kept), CLODENT_HOME: clodentHome }, spawnSync);
    if (v.error) return { needs: 'clodent', message: v.error };
    if (!v.ok) return { needs: 'clodent-version', message: `clodent ${v.version} at ${bin} is too old: the assistant needs ${MIN_VERSION} or newer.`, version: v.version };
    return { secret: key, version: v.version };
  }

  function env({ kept, chan, route, pre }) {
    return { ...pick(kept), ...(chan.env || {}), CLODENT_HOME: clodentHome, ANTHROPIC_API_KEY: pre.secret, ...(route ? { ANTHROPIC_BASE_URL: route } : {}) };
  }

  function files({ coreFile = null } = {}) {
    fs.mkdirSync(clodentHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(settingsFile, `${JSON.stringify(SETTINGS)}\n`, { mode: 0o600 });
    return { settingsFile, ...(coreFile ? { coreFile: promptOutsideArchive(coreFile, { fs, path, home }) } : {}) };
  }

  return { name: 'api', prespawn: false, routed: true, relayed: true, quota: false, gated: false, basisOf: () => 'api', preflight, env, files, createProc };
}

module.exports = { createApiBackend };
