#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const { MODEL, EFFORT, CORE_FILE } = require('../operator-assistant-chat.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { parseArgs, readKey, childEnvFor, checkClodent } = require('../operator-assistant-launch.js');
const headlessLock = require('../headless-lock.js');
const { createRouting, routerHandle, startRouter, processAsk, ROUTER_MODEL } = require('../operator-assistant-routing.js');

const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'assistant-routing-replay.json');
const CHECKED_HOW = Object.freeze(['router', 'check']);
const EXIT_WAIT_MS = 10000;

function splitFlag(argv, flag) {
  const i = argv.indexOf(flag);
  if (i < 0) return { argv, value: null };
  if (argv[i + 1] === undefined) return { error: `${flag} needs a value` };
  return { argv: [...argv.slice(0, i), ...argv.slice(i + 2)], value: argv[i + 1] };
}

function checkedRows(fixture) {
  return fixture.rows.filter((r) => CHECKED_HOW.includes(r.how) && r.router.startsWith('{'));
}

async function main(rawArgv, { output = process.stdout, errput = process.stderr, env = process.env, now = () => Date.now() } = {}) {
  const fail = (line) => { errput.write(`assistant-route-check: ${line}\n`); return 1; };
  const fx = splitFlag(rawArgv, '--fixture');
  if (fx.error) return fail(fx.error);
  const md = splitFlag(fx.argv, '--model');
  if (md.error) return fail(md.error);
  const args = parseArgs(md.argv, env);
  if (args.error) return fail(`${args.error} --fixture --model`);
  const o = args.options;
  const model = md.value || ROUTER_MODEL;
  let fixture;
  try { fixture = JSON.parse(fs.readFileSync(fx.value || FIXTURE, 'utf8')); } catch (e) { return fail(`fixture not read: ${e.message}`); }
  const k = readKey(o.accountDir);
  if (k.error) return fail(k.error);
  const clodentHome = path.join(o.home, 'clodent-home');
  const { ANTHROPIC_API_KEY: _key, ...plainEnv } = childEnvFor(k.key, env);
  const v = checkClodent(o.clodent, { ...plainEnv, CLODENT_HOME: clodentHome });
  if (v.error) return fail(v.error);
  const lockArgs = { file: path.join(o.home, 'service.lock'), cmdline: () => null };
  fs.mkdirSync(o.home, { recursive: true, mode: 0o700 });
  const held = headlessLock.acquireLock(lockArgs);
  if (held.action !== 'take') return fail(`another assistant holds ${lockArgs.file} (pid ${held.pid}); stop it or pass a scratch --home`);
  const live = new Set();
  const exited = [];
  const supervisor = createSupervisor({
    home: o.home, accountDir: o.accountDir, bin: o.clodent, model: MODEL, effort: EFFORT, coreFile: CORE_FILE, env,
    log: (e) => {
      if (e.kind === 'spawn') live.add(e.pid);
      if (e.kind === 'exit') { live.delete(e.pid); exited.splice(0).forEach((r) => r()); }
    },
  });
  const opts = { home: o.home, model };
  const routing = createRouting({ home: o.home, model, ask: processAsk(() => routerHandle(supervisor, opts)) });
  const rows = checkedRows(fixture);
  let matched = 0;
  let usd = 0;
  try {
    if (!(await startRouter(supervisor, opts))) return fail('the router process did not start');
    output.write(`router ${model} · clodent ${v.version} · ${rows.length} sentences\n`);
    output.write(['sentence', 'expected', 'got', 'confidence', 'ms'].join('\t') + '\n');
    for (const row of rows) {
      const members = row.home ? fixture.homes[row.home] : fixture.members;
      const at = now();
      const last = row.last ? { member: row.last[0], at: at - row.last[1] * 60000 } : null;
      const d = await routing.submit({ sentence: row.sentence, members, recent: last ? [{ sentence: row.prior || 'earlier', ...last }] : [], last, waiting: row.waiting || [] });
      if (d.member === row.expect) matched += 1;
      if (typeof d.routerUsd === 'number') usd += d.routerUsd;
      const got = d.how === 'router' ? d.member : `${d.member} (${d.how})`;
      output.write([row.sentence, row.expect, got, d.confidence || '-', d.routerMs == null ? '-' : d.routerMs].join('\t') + '\n');
    }
    output.write(`${matched}/${rows.length} as expected · ${usd.toFixed(5)} USD\n`);
  } finally {
    supervisor.dispose();
    headlessLock.releaseLock(lockArgs);
    const deadline = Date.now() + EXIT_WAIT_MS;
    while (live.size && Date.now() < deadline) {
      await new Promise((r) => { exited.push(r); const t = setTimeout(r, deadline - Date.now()); t.unref(); });
    }
  }
  return matched === rows.length ? 0 : 2;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    process.stderr.write(`assistant-route-check: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, checkedRows };
