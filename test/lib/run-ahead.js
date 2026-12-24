'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SLOW_MS = Number(process.env.CLODEX_TEST_SLOW_MS) || 6000;
const SPAWN_MS = 120000;
const FILTERED = process.execArgv.some((a) => /^--test-(name-pattern|skip-pattern|only)(=|$)/.test(a));

const tapUnescape = (s) => s.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v' }[c] || c));

let listed = null;
function slowListed(name) {
  if (!listed) {
    const file = path.join(__dirname, '..', 'slow-tests.json');
    const keys = fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))) : [];
    listed = new Set(keys.map(tapUnescape));
  }
  return listed.has(name);
}

async function runBody(body) {
  const hooks = [];
  const errors = [];
  try { await body({ after: (fn) => { hooks.push(fn); } }); } catch (e) { errors.push(e); }
  for (const fn of hooks) {
    try { await fn(); } catch (e) { errors.push(e); }
  }
  if (errors.length) throw errors[0];
}

function aheadTests(width) {
  const rows = [];
  const start = (row) => {
    if (!row.run) {
      const from = performance.now();
      row.run = runBody(row.body).finally(() => { row.ms = performance.now() - from; });
      row.run.catch(() => {});
    }
    return row.run;
  };
  const add = (body, alone) => {
    const row = { body, alone, run: null, ms: 0 };
    const at = rows.push(row) - 1;
    return async ({ name }) => {
      const called = performance.now();
      const run = start(row);
      if (!alone && !FILTERED) for (const next of rows.slice(at + 1, at + width)) {
        if (next.alone) break;
        start(next);
      }
      await run;
      if (row.ms <= SLOW_MS || slowListed(name)) return;
      for (let left; (left = row.ms - (performance.now() - called)) > 0;) {
        await new Promise((resolve) => { setTimeout(resolve, Math.ceil(left)); });
      }
    };
  };
  const ahead = (body) => add(body, false);
  ahead.alone = (body) => add(body, true);
  return ahead;
}

function spawnText(command, args, { input = null, timeout = SPAWN_MS, ...opts } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...opts, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const seen = { stdout: '', stderr: '' };
    let error;
    const timer = setTimeout(() => {
      error = Object.assign(new Error(`${command} ran past ${timeout} ms`), { code: 'ETIMEDOUT' });
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeout);
    const settle = (res) => { clearTimeout(timer); resolve({ ...res, ...seen }); };
    for (const k of ['stdout', 'stderr']) child[k].setEncoding('utf8').on('data', (d) => { seen[k] += d; });
    child.on('error', (e) => settle({ status: null, signal: null, error: e }));
    child.on('close', (status, signal) => settle({ status, signal, ...(error && { error }) }));
    if (input !== null) child.stdin.on('error', () => {}).end(input);
  });
}

module.exports = { aheadTests, spawnText };
