'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
require('./lib/engine-isolation');

const ROOT = path.join(__dirname, '..');

function splitFrames(buf) {
  const raw = [];
  let frames = 0;
  let i = 0;
  while (i < buf.length) {
    if (buf[i] === 0xff && buf[i + 1] === 0x0f && i + 6 <= buf.length) {
      const end = i + 6 + buf.readUInt32BE(i + 2);
      if (end <= buf.length && buf[i + 6] === 0xff && buf[i + 7] === 0x0f) { frames += 1; i = end; continue; }
    }
    const next = buf.indexOf(Buffer.from([0xff, 0x0f]), i + 1);
    const stop = next === -1 ? buf.length : next;
    raw.push(buf.subarray(i, stop).toString('utf8'));
    i = stop;
  }
  return { frames, raw };
}

test('an engine built inside a node --test child writes only report frames to the runner pipe', () => {
  const dir = mkTmpRoot('engine-stdout-frames-');
  const file = path.join(dir, 'build-engine.js');
  fs.writeFileSync(file, `'use strict';
const path = require('node:path');
const v8 = require('node:v8');
const { createEngine } = require(${JSON.stringify(path.join(ROOT, 'test', 'lib', 'engine-isolation'))});
const payload = v8.serialize({ type: 'test:pass' });
const head = Buffer.from([0xff, 0x0f, 0, 0, 0, 0]);
head.writeUInt32BE(payload.length, 2);
process.stdout.write(Buffer.concat([head, payload]));
const tmp = ${JSON.stringify(dir)};
createEngine({ userDataPath: tmp, seams: { noSeed: true, registryDir: path.join(tmp, 'clodex-home') },
  log: { info() {}, warn() {}, error() {} } });
process.exit(0);
`);
  const r = spawnSync(process.execPath, [file], { cwd: ROOT, env: process.env, timeout: 60000 });
  const { frames, raw } = splitFrames(r.stdout);
  assert.ok(frames > 0, 'ENTER: the child reported through the v8 frame stream');
  assert.match(r.stdout.toString() + r.stderr.toString(), /Clodex startup diagnostics/, 'ENTER: the engine really started and printed its banner');
  assert.deepStrictEqual(raw, [], 'engine startup must not write raw bytes to fd 1: node 25 fails the whole file when non-ASCII output shares a read with a report frame');
});
