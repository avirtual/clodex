'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { createProc } = require('../operator-assistant-proc.js');

const DRY = 'acting is set to dry run, so nothing was sent; it would have gone to clodex on team clodex';
const BEFORE = 'I\'ve asked the clodex lead what the two buttons do.';
const AFTER = 'Nothing was sent: acting is set to dry run. The records describe two kinds of team [clodex-012].';

function fakeSpawn(script) {
  return () => {
    const c = new EventEmitter();
    c.pid = 4242;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    const emit = (o) => c.stdout.write(`${JSON.stringify(o)}\n`);
    c.stdin = new Writable({
      write(chunk, enc, cb) {
        const msg = JSON.parse(chunk.toString());
        if (msg.type === 'user') for (const o of script) emit(o);
        cb();
      },
      final(cb) { setImmediate(() => c.emit('exit', 0, null)); cb(); },
    });
    c.kill = () => setImmediate(() => c.emit('exit', null, 'SIGTERM'));
    setImmediate(() => emit({ type: 'system', subtype: 'init', model: 'm', tools: [], instruction_files: [], clodent_version: '0.11.3' }));
    return c;
  };
}

const said = (content, stop) => ({ type: 'assistant', message: { role: 'assistant', content, stop_reason: stop } });
const toolUse = { type: 'tool_use', id: 'tu1', name: 'message_lead', input: { team: 'clodex', text: 'what do the two buttons do?' } };
const toolResult = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: DRY }] } };
const result = (text) => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, total_cost_usd: 0.01, result: text, stop_reason: 'end_turn', usage: {} });

async function runTurn(script) {
  const proc = createProc({ bin: '/fake/clodent', env: {}, workDir: '/tmp', coreFile: '/fake/core.md', settingsFile: '/fake/s.json', model: 'm', effort: 'low', budgetUsd: 1, spawn: fakeSpawn(script), killGroup: () => true, randomId: () => 'id' });
  await proc.start();
  try { return await proc.turn('[operator] what is the difference?', 'ctx'); } finally { proc.kill(); }
}

test('a turn that writes, calls message_lead (dry run) and writes again shows only the text after the result', async () => {
  const script = [said([{ type: 'text', text: BEFORE }, toolUse], 'tool_use'), toolResult, said([{ type: 'text', text: AFTER }], 'end_turn'), result(AFTER)];
  assert.ok(JSON.stringify(script).includes(BEFORE), 'ENTER: the turn carried pre-result text');
  const r = await runTurn(script);
  assert.strictEqual(r.text, AFTER);
  assert.ok(!r.text.includes('I\'ve asked'));
});

test('a turn with text, a tool call and no later text shows its last pre-result text, never an empty answer', async () => {
  const script = [said([{ type: 'text', text: BEFORE }, toolUse], 'tool_use'), toolResult, said([], 'end_turn'), result('')];
  const r = await runTurn(script);
  assert.strictEqual(r.text, BEFORE);
});

test('a turn with no tool call is unchanged', async () => {
  const script = [said([{ type: 'text', text: AFTER }], 'end_turn'), result(AFTER)];
  const r = await runTurn(script);
  assert.strictEqual(r.text, AFTER);
  assert.strictEqual(r.isError, false);
});
