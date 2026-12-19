'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { createProc } = require('../operator-assistant-proc.js');

function fakeSpawn(script, stdin, tools = [], later = []) {
  return () => {
    const c = new EventEmitter();
    c.pid = 4242;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    const emit = (o) => c.stdout.write(`${JSON.stringify(o)}\n`);
    const scripts = [script, ...later];
    c.stdin = new Writable({
      write(chunk, enc, cb) {
        const msg = JSON.parse(chunk.toString());
        stdin.push(msg);
        if (msg.type === 'user') for (const o of scripts.shift() || []) emit(o);
        if (msg.type === 'control_request' && msg.request.subtype === 'interrupt') emit(result('', 0.37, null));
        cb();
      },
      final(cb) { setImmediate(() => c.emit('exit', 0, null)); cb(); },
    });
    c.kill = () => setImmediate(() => c.emit('exit', null, 'SIGTERM'));
    setImmediate(() => emit({ type: 'system', subtype: 'init', model: 'm', tools, instruction_files: [], clodent_version: '0.11.0' }));
    return c;
  };
}

const call = (n, name) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `tu${n}`, name, input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 10 } } });
const refused = (n, name) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu${n}`, content: `unknown tool ${name}`, is_error: true }] } });
const answered = (n) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu${n}`, content: 'board clodex: 1 open' }] } });
const result = (text, total, stop = 'end_turn') => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 6, total_cost_usd: total, result: text, stop_reason: stop, usage: { input_tokens: 600 } });

async function runTurn(script, tools = [], later = []) {
  const stdin = [];
  const proc = createProc({ bin: '/fake/clodent', env: {}, workDir: '/tmp', coreFile: '/fake/core.md', settingsFile: '/fake/s.json', model: 'm', effort: 'low', budgetUsd: 1, spawn: fakeSpawn(script, stdin, tools, later), expectedTools: tools, turnTimeoutMs: 2000, killGroup: () => true, randomId: () => 'id' });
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

const REGISTERED = ['mcp__clodex__ticket', 'mcp__clodex__board', 'mcp__clodex__seat_output'];
const batch = (names) => ({ type: 'assistant', message: { role: 'assistant', content: names.map((name, i) => ({ type: 'tool_use', id: `tb${i}`, name, input: {} })), stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 10 } } });
const refusedBatch = (names) => ({ type: 'user', message: { role: 'user', content: names.map((name, i) => ({ type: 'tool_result', tool_use_id: `tb${i}`, content: `unknown tool ${name}`, is_error: true })) } });

test('six parallel bare ticket calls interrupt once and the next input names the callable tool; the turn then answers with both legs counted', async () => {
  const six = Array(6).fill('ticket');
  const { r, stdin, last } = await runTurn([batch(six), refusedBatch(six)], REGISTERED, [[call(7, 'mcp__clodex__ticket'), answered(7), result('t2819 merged.', 0.52)]]);
  assert.deepStrictEqual(stdin.map((m) => (m.type === 'control_request' ? m.request.subtype : m.type)), ['user', 'interrupt', 'user']);
  assert.deepStrictEqual(stdin[2], { type: 'user', message: { role: 'user', content: '[host] There is no tool named ticket: call it as mcp__clodex__ticket. Carry on answering the message above.' }, turn_context: 'ctx' });
  assert.deepStrictEqual([r.text, r.isError, r.refused, r.costUsd, r.numRequests], ['t2819 merged.', false, undefined, 0.52, 12]);
  assert.deepStrictEqual(r.usage, { input_tokens: 1200 });
  assert.strictEqual(last.refused, 6);
});

test('a bare name with no registered match, or a second bare name after the correction, gets no further correction and the five-refusal stop still ends the turn', async () => {
  const { stdin: unmatched } = await runTurn([batch(['holds']), refusedBatch(['holds']), result('No.', 0.01)], REGISTERED);
  assert.deepStrictEqual(unmatched.map((m) => m.type), ['user']);
  const later = [];
  for (let n = 1; n <= 5; n++) later.push(call(n, 'board'), refused(n, 'board'));
  const { r, stdin } = await runTurn([batch(['seat_output']), refusedBatch(['seat_output'])], REGISTERED, [later]);
  assert.deepStrictEqual(stdin.map((m) => (m.type === 'control_request' ? m.request.subtype : m.type)), ['user', 'interrupt', 'user', 'interrupt']);
  assert.ok(stdin[2].message.content.includes('call it as mcp__clodex__seat_output'));
  assert.deepStrictEqual([r.text, r.refused], ['I could not answer this: my tools were refused.', true]);
});

test('a clodent 0.11.1 refusal that already names the exact tool gets no host correction and no interrupt; the older bare refusal still does', async () => {
  const named = (n, name, full) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu${n}`, content: `unknown tool ${name}: call it as ${full}`, is_error: true }] } });
  const { r, stdin, last } = await runTurn([call(1, 'board'), named(1, 'board', 'mcp__clodex__board'), call(2, 'mcp__clodex__board'), answered(2), result('One open.', 0.04)], REGISTERED);
  assert.deepStrictEqual(stdin.map((m) => m.type), ['user']);
  assert.deepStrictEqual([r.text, r.isError, r.refused], ['One open.', false, undefined]);
  assert.strictEqual(last.refused, 1, 'ENTER: the named refusal was seen and counted');
  const old = await runTurn([call(1, 'board'), refused(1, 'board')], REGISTERED, [[result('One open.', 0.04)]]);
  assert.deepStrictEqual(old.stdin.map((m) => (m.type === 'control_request' ? m.request.subtype : m.type)), ['user', 'interrupt', 'user']);
  assert.strictEqual(old.stdin[2].message.content, '[host] There is no tool named board: call it as mcp__clodex__board. Carry on answering the message above.');
});
