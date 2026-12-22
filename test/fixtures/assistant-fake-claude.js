'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const readline = require('readline');

const IDLE_EXIT_MS = 10000;
const argv = process.argv.slice(2);
const valueOf = (flag) => argv[argv.indexOf(flag) + 1];

if (argv.includes('--version')) {
  process.stdout.write('2.1.355 (Claude Code)\n');
  process.exit(0);
}
if (!argv.includes('--input-format')) process.exit(0);

const home = process.env.CLAUDE_CONFIG_DIR;
let config = {};
try { config = JSON.parse(fs.readFileSync(path.join(home, 'fake.json'), 'utf8')); } catch { }
const record = (o) => fs.appendFileSync(path.join(home, 'fake-log.jsonl'), `${JSON.stringify(o)}\n`);
const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const tools = argv.includes('--allowedTools') ? valueOf('--allowedTools').split(',') : [];
const init = () => emit({
  type: 'system', subtype: 'init', tools: [...tools, ...(config.extraTools || [])], mcp_servers: tools.length ? [{ name: 'clodex', status: 'connected' }] : [],
  model: valueOf('--model'), slash_commands: [], skills: [], plugins: [], apiKeySource: config.apiKeySource || 'none', claude_code_version: '2.1.355',
});
const result = (o) => emit({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', total_cost_usd: 0.001, usage: {}, ...o });

function call({ tool, args }) {
  return new Promise((resolve) => {
    const sock = net.connect(process.env.CLODEX_INTENT_SOCK || '');
    let buf = '';
    sock.on('data', (d) => { buf += d; });
    sock.on('error', (e) => resolve({ ok: false, error: e.code }));
    sock.on('close', () => { try { resolve(JSON.parse(buf)); } catch { resolve({ ok: false, error: 'bad reply' }); } });
    sock.write(`${JSON.stringify({ cred: process.env.CLODEX_INTENT_CRED, tool, args })}\n`);
  });
}

async function onLine(line) {
  const o = JSON.parse(line);
  record({ in: o, pid: process.pid });
  if (o.type === 'control_request') {
    if (config.signalAgain) process.kill(process.ppid, config.signalAgain);
    return result({ subtype: 'error_during_execution', is_error: true, stop_reason: null });
  }
  if (o.type !== 'user') return;
  init();
  if (o.shouldQuery === false) return result({ stop_reason: null, result: '' });
  if (config.hang) return;
  for (const c of config.calls || []) record({ call: c, reply: await call(c) });
  result({ result: 'The answer.\n\nclaims: 1 answered' });
}

record({ spawn: argv, pid: process.pid });
setTimeout(() => process.exit(4), IDLE_EXIT_MS).unref();
let chain = Promise.resolve();
readline.createInterface({ input: process.stdin }).on('line', (l) => { chain = chain.then(() => onLine(l)); }).on('close', () => process.exit(0));
