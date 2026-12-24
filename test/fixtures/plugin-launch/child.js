'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createPluginLoader } = require('../../../plugin-loader');

const [pluginsDir, uiFile, mode, id] = process.argv.slice(2);

process.on('uncaughtException', (err) => {
  fs.writeSync(2, `uncaughtException: ${err && err.stack}\n`);
  throw err;
});

const ui = {
  get: () => { try { return JSON.parse(fs.readFileSync(uiFile, 'utf8')); } catch { return {}; } },
  set: (patch) => { fs.writeFileSync(uiFile, JSON.stringify({ ...ui.get(), ...patch })); },
};

const loader = createPluginLoader({
  fs, path, pluginsDir,
  getUiSettings: () => ui,
  log: { info: () => {} },
  requireModule: (p) => require(p),
  processApi: process,
});

const host = { register() {}, catalog: () => [] };
const result = mode === 'retry' ? loader.activateById(id, host) : loader.loadAll(host);
fs.writeSync(1, `RESULT ${JSON.stringify(result)}\n`);
