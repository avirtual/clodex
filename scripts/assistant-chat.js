#!/usr/bin/env node
'use strict';

const path = require('path');
const readline = require('readline');

const records = require('./clodex-records.js');
const { createChat } = require('../plugins/operator-assistant/chat.js');
const { parseArgs, readKey, childEnvFor, checkClodent } = require('../plugins/operator-assistant/launch.js');

async function main(argv, { input = process.stdin, output = process.stdout, errput = process.stderr, env = process.env } = {}) {
  const fail = (line) => { errput.write(`assistant-chat: ${line}\n`); return 1; };
  const args = parseArgs(argv, env);
  if (args.error) return fail(args.error);
  const o = args.options;
  const k = readKey(o.accountDir);
  if (k.error) return fail(k.error);
  const childEnv = childEnvFor(k.key, env);
  const clodentHome = path.join(o.home, 'clodent-home');
  const { ANTHROPIC_API_KEY: _key, ...plainEnv } = childEnv;
  const v = checkClodent(o.clodent, { ...plainEnv, CLODENT_HOME: clodentHome });
  if (v.error) return fail(v.error);
  const tty = !!output.isTTY;
  const print = (text, { dim } = {}) => output.write(dim && tty ? `\x1b[2m${text}\x1b[0m\n` : `${text}\n`);
  const chat = createChat({
    home: o.home, recordsRoot: o.records, records, bin: o.clodent, childEnv, secret: k.key,
    ceilingUsd: o.ceiling, maxBytes: o.maxBytes, print,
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
