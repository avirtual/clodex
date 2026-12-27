'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_WORKSPACE_ID } = require('../../catalogs');
const { restoreRow, notRestoredRow } = require('../../headless-startup-report');

const FROM = "const { workspacesToStart, startableIn, sessionCount, DISCOVERED_WHEN } = require('./startable-workspaces');\n";
const TO = "      restoreRows.push(notRestoredRow(wsId, 'restore failed'));\n    }\n  }\n})();\n";

function restoreBlock() {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'headless-main.js'), 'utf8');
  const from = src.indexOf(FROM);
  const to = src.indexOf(TO, from);
  if (from < 0 || to < 0) throw new Error('the restore block of headless-main.js moved: update test/lib/headless-boot.js');
  return src.slice(from, to + TO.length);
}

async function bootRestore({ engine, env = {} }) {
  const lines = [];
  const log = Object.fromEntries(['info', 'warn', 'error', 'debug'].map((level) => [level, (tag, text) => lines.push(`${level} ${text}`)]));
  const run = new Function('require', 'process', 'engine', 'log', 'DEFAULT_WORKSPACE_ID', 'restoreRow', 'notRestoredRow',
    `${restoreBlock()}\nreturn { restoreDone, restoreRows };`);
  const { restoreDone, restoreRows } = run((id) => require(path.join('../..', id)), { env }, engine, log, DEFAULT_WORKSPACE_ID, restoreRow, notRestoredRow);
  await restoreDone;
  return { lines, rows: restoreRows };
}

module.exports = { bootRestore };
