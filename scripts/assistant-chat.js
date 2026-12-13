#!/usr/bin/env node
'use strict';

const path = require('path');
const readline = require('readline');

const records = require('./clodex-records.js');
const { createConversation, renderEntry, MODEL, EFFORT, CORE_FILE } = require('../operator-assistant-chat.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { parseArgs, readKey, childEnvFor, checkClodent } = require('../operator-assistant-launch.js');

const EXIT_WAIT_MS = 10000;

async function main(argv, { input = process.stdin, output = process.stdout, errput = process.stderr, env = process.env } = {}) {
  const fail = (line) => { errput.write(`assistant-chat: ${line}\n`); return 1; };
  const args = parseArgs(argv, env);
  if (args.error) return fail(args.error);
  const o = args.options;
  const k = readKey(o.accountDir);
  if (k.error) return fail(k.error);
  const clodentHome = path.join(o.home, 'clodent-home');
  const { ANTHROPIC_API_KEY: _key, ...plainEnv } = childEnvFor(k.key, env);
  const v = checkClodent(o.clodent, { ...plainEnv, CLODENT_HOME: clodentHome });
  if (v.error) return fail(v.error);
  const tty = !!output.isTTY;
  const print = (text, { dim } = {}) => output.write(dim && tty ? `\x1b[2m${text}\x1b[0m\n` : `${text}\n`);
  const live = new Set();
  const exited = [];
  const supervisor = createSupervisor({
    home: o.home, accountDir: o.accountDir, bin: o.clodent, model: MODEL, effort: EFFORT, coreFile: CORE_FILE, env,
    log: (e) => {
      if (e.kind === 'spawn') live.add(e.pid);
      if (e.kind === 'exit') { live.delete(e.pid); exited.splice(0).forEach((r) => r()); }
    },
  });
  const chat = createConversation({
    home: o.home, recordsRoot: o.records, records, supervisor, secret: k.key, maxBytes: o.maxBytes,
    onEntry: (e) => { for (const l of renderEntry(e)) print(l.text, l); },
  });
  print(`Assistant (clodent ${v.version}). /help for commands.${chat.current ? ` Current topic: ${chat.current}.` : ''}`, { dim: true });
  const rl = readline.createInterface({ input, output, terminal: tty, prompt: '> ' });
  if (tty) rl.prompt();
  try {
    for await (const line of rl) {
      const r = await chat.handle(line);
      if (r.quit) break;
      if (tty) rl.prompt();
    }
  } finally {
    rl.close();
    await chat.close();
    const pid = supervisor.status().desk.pid;
    if (pid) live.add(pid);
    supervisor.dispose();
    const deadline = Date.now() + EXIT_WAIT_MS;
    while (live.size && Date.now() < deadline) {
      await new Promise((r) => { exited.push(r); const t = setTimeout(r, deadline - Date.now()); t.unref(); });
    }
  }
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    process.stderr.write(`assistant-chat: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main };
