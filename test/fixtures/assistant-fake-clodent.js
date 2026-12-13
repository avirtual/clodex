#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const IDLE_EXIT_MS = 10000;

if (!process.argv.includes('--version') && !process.argv.includes('--input-format')) process.exit(0);

const home = process.env.CLODENT_HOME || process.cwd();
let config = {};
try { config = JSON.parse(fs.readFileSync(path.join(home, 'fake.json'), 'utf8')); } catch { }
const version = config.version || '0.11.0';
const record = (obj) => fs.appendFileSync(path.join(home, 'fake-log.jsonl'), `${JSON.stringify(obj)}\n`);
const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

if (process.argv.includes('--version')) {
  process.stdout.write(`clodent ${version}\n`);
  process.exit(0);
}

record({ spawn: process.argv.slice(2), pid: process.pid, cwd: process.cwd(), envKeys: Object.keys(process.env).filter((k) => !k.startsWith('__CF_')).sort(), keyPresent: !!process.env.ANTHROPIC_API_KEY });
emit({ type: 'system', subtype: 'init', model: 'claude-sonnet-5-5', tools: config.tools || [], instruction_files: [], clodent_version: version });

let total = 0;
let turns = 0;
let idle = setTimeout(() => process.exit(4), IDLE_EXIT_MS);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  clearTimeout(idle);
  idle = setTimeout(() => process.exit(4), IDLE_EXIT_MS);
  const msg = JSON.parse(line);
  record({ in: msg });
  if (msg.type === 'control_request') {
    emit({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { message_count: msg.request.messages.length } } });
    return;
  }
  if (msg.type !== 'user') return;
  turns += 1;
  if (config.crashOnTurn === turns) process.exit(3);
  const costs = config.costs || [0.019038];
  total = Math.round((total + costs[(turns - 1) % costs.length]) * 1e6) / 1e6;
  const replies = config.replies || ['The answer.\n\nclaims: 1 answered'];
  const result = replies[(turns - 1) % replies.length];
  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: result }] } });
  emit({
    type: 'result', subtype: 'success', is_error: false, num_turns: 1, result, total_cost_usd: total, stop_reason: 'end_turn',
    usage: { input_tokens: 1630, cache_read_input_tokens: 5210, cache_creation_input_tokens: 581, output_tokens: 402 },
  });
});
rl.on('close', () => process.exit(0));
