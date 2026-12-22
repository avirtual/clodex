'use strict';

const childProcess = require('child_process');
const nodeFs = require('fs');
const nodePath = require('path');

const { createProc, claudeVersion, envFor, keyNames, mcpConfigDoc, MIN_VERSION } = require('./operator-assistant-proc-claude.js');

const CONFIG_HOME = 'claude-home';
const MCP_FILE = 'claude-mcp.json';

function createPlanBackend({ bin, home, fs = nodeFs, path = nodePath, spawnSync = childProcess.spawnSync, interpreter = process.execPath }) {
  const configDir = path.join(home, CONFIG_HOME);
  let refused = null;

  function env({ kept, chan = {} }) {
    const out = envFor({ base: kept, configDir, channel: chan.env || {} });
    const bad = keyNames(out);
    if (bad.length) throw new Error(`the built environment holds ${bad.join(', ')}`);
    return out;
  }

  function preflight({ env: kept }) {
    const v = claudeVersion(bin, env({ kept }), spawnSync);
    if (v.error) return { needs: 'claude', message: v.error };
    if (!v.ok) return { needs: 'claude-version', message: `claude ${v.version} at ${bin} is too old: the assistant needs ${MIN_VERSION} or newer.`, version: v.version };
    if (refused && refused.version === v.version) return { needs: refused.fault, message: refused.message, version: v.version };
    return { version: v.version, secret: null };
  }

  function files() {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const mcpConfig = path.join(home, MCP_FILE);
    fs.writeFileSync(mcpConfig, `${JSON.stringify(mcpConfigDoc({ interpreter }))}\n`, { mode: 0o600 });
    return { mcpConfig };
  }

  function refuse({ fault, message, version }) {
    if (fault === 'containment' || fault === 'key-source') refused = { fault, message, version };
  }

  return { name: 'plan', prespawn: true, routed: false, gated: true, preflight, env, files, createProc, refuse };
}

module.exports = { createPlanBackend, CONFIG_HOME, MCP_FILE };
