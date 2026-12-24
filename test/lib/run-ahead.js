'use strict';

const { test } = require('node:test');
const { spawn } = require('node:child_process');

async function runBody(body) {
  const hooks = [];
  try {
    return await body({ after: (fn) => { hooks.push(fn); } });
  } finally {
    for (const fn of hooks) await fn();
  }
}

function aheadTests(width) {
  const rows = [];
  const start = (row) => {
    if (!row.run) {
      row.run = runBody(row.body);
      row.run.catch(() => {});
    }
    return row.run;
  };
  const add = (name, body, alone) => {
    const at = rows.push({ body, alone, run: null }) - 1;
    test(name, () => {
      start(rows[at]);
      if (!alone) for (const row of rows.slice(at + 1, at + width)) {
        if (row.alone) break;
        start(row);
      }
      return rows[at].run;
    });
  };
  const ahead = (name, body) => add(name, body, false);
  ahead.alone = (name, body) => add(name, body, true);
  return ahead;
}

function spawnText(command, args, { input = null, ...opts } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...opts, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const seen = { stdout: '', stderr: '' };
    for (const k of ['stdout', 'stderr']) child[k].setEncoding('utf8').on('data', (d) => { seen[k] += d; });
    child.on('error', (error) => resolve({ status: null, signal: null, error, ...seen }));
    child.on('close', (status, signal) => resolve({ status, signal, ...seen }));
    if (input !== null) child.stdin.on('error', () => {}).end(input);
  });
}

module.exports = { aheadTests, spawnText };
