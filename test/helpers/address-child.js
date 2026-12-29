'use strict';

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const KILL_AFTER_MS = 5000;

function inChild(call) {
  const run = spawnSync(process.execPath, [__filename, JSON.stringify(call)], { encoding: 'utf8', timeout: KILL_AFTER_MS, killSignal: 'SIGKILL' });
  assert.ok(!run.error && run.signal === null, `cut by the ${KILL_AFTER_MS} ms limit or not started: ${run.error ? run.error.code : run.signal}`);
  assert.strictEqual(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

function answerHere({ fn, sentence, leads, args }) {
  const { forbidsSend } = require('../../operator-assistant-address.js');
  const { askOf } = require('../../operator-assistant-question.js');
  const calls = { forbidsSend: () => forbidsSend(sentence, leads), askOf: () => askOf(args, sentence, leads) };
  const began = performance.now();
  const answer = calls[fn]();
  process.stdout.write(`${JSON.stringify({ answer, ms: performance.now() - began })}\n`);
}

if (require.main === module && process.argv[2]) answerHere(JSON.parse(process.argv[2]));

module.exports = { inChild };
