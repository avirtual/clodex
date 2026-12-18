'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { createProc } = require('../operator-assistant-proc.js');

function fakeSpawn(script, stdin) {
  return () => {
    const c = new EventEmitter();
    c.pid = 4242;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    const emit = (o) => c.stdout.write(`${JSON.stringify(o)}\n`);
    c.stdin = new Writable({
      write(chunk, enc, cb) {
        const msg = JSON.parse(chunk.toString());
        stdin.push(msg);
        if (msg.type === 'user') for (const o of script) emit(o);
        if (msg.type === 'control_request' && msg.request.subtype === 'interrupt') emit(result('', 0.37, null));
        cb();
      },
      final(cb) { setImmediate(() => c.emit('exit', 0, null)); cb(); },
    });
    c.kill = () => setImmediate(() => c.emit('exit', null, 'SIGTERM'));
    setImmediate(() => emit({ type: 'system', subtype: 'init', model: 'm', tools: [], instruction_files: [], clodent_version: '0.11.0' }));
    return c;
  };
}

const call = (n, name) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `tu${n}`, name, input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 10 } } });
const refused = (n, name) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu${n}`, content: `unknown tool ${name}`, is_error: true }] } });
const answered = (n) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu${n}`, content: 'board clodex: 1 open' }] } });
const result = (text, total, stop = 'end_turn') => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 6, total_cost_usd: total, result: text, stop_reason: stop, usage: { input_tokens: 600 } });

async function runTurn(script) {
  const stdin = [];
  const proc = createProc({ bin: '/fake/clodent', env: {}, workDir: '/tmp', coreFile: '/fake/core.md', settingsFile: '/fake/s.json', model: 'm', effort: 'low', budgetUsd: 1, spawn: fakeSpawn(script, stdin), killGroup: () => true, randomId: () => 'id' });
  await proc.start();
  try {
    const r = await proc.turn('[operator] what changed?', 'ctx');
    return { r, stdin, last: proc.lastTurn };
  } finally { proc.kill(); }
}

test('five refused calls in a row interrupt the turn, which answers that its tools were refused, with the cost clodent reported', async () => {
  const script = [];
  for (let n = 1; n <= 5; n++) script.push(call(n, n % 2 ? 'consult' : 'host'), refused(n, n % 2 ? 'consult' : 'host'));
  const { r, stdin, last } = await runTurn(script);
  assert.deepStrictEqual(stdin.map((m) => (m.type === 'control_request' ? m.request.subtype : m.type)), ['user', 'interrupt']);
  assert.strictEqual(r.text, 'I could not answer this: my tools were refused.');
  assert.strictEqual(r.isError, true);
  assert.strictEqual(r.refused, true);
  assert.strictEqual(r.costUsd, 0.37);
  assert.deepStrictEqual(last, { refused: 5, numRequests: 5, usage: { input_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 } });
});

test('four refusals, an answered call, then a fifth refusal leave the turn running to its own end', async () => {
  const script = [];
  for (let n = 1; n <= 4; n++) script.push(call(n, 'consult'), refused(n, 'consult'));
  script.push(call(5, 'mcp__clodex__board'), answered(5), call(6, 'consult'), refused(6, 'consult'), result('Done.', 0.05));
  const { r, stdin, last } = await runTurn(script);
  assert.deepStrictEqual(stdin.map((m) => m.type), ['user']);
  assert.deepStrictEqual([r.text, r.isError, r.refused], ['Done.', false, undefined]);
  assert.strictEqual(last.refused, 5, 'ENTER: five refusals were seen, just not in a row');
});
