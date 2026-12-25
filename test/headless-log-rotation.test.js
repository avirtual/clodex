'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createLogRotation } = require('../fs-util');
const { maskSecrets } = require('../log-mask');
const { mkTmpRoot } = require('./lib/tmp-roots');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'headless-main.js'), 'utf8');
const LIMIT = 100;

function logger(dir = mkTmpRoot('headless-log-rotation-')) {
  const file = path.join(dir, 'clodex.log');
  const rotation = createLogRotation({ file, limit: LIMIT });
  const start = SRC.indexOf('function writeLog(');
  const end = SRC.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start, 'ENTER: writeLog found');
  const writeLog = new Function(
    'fs', 'LOG_FILE', 'REGISTRY_DIR', 'ensureDir', 'maskSecrets', 'process', 'logRotation',
    `${SRC.slice(start, end + 3)}return writeLog;`,
  )(fs, file, dir, () => {}, maskSecrets, { stdout: { write() {} }, stderr: { write() {} } }, rotation);
  const write = (...messages) => messages.forEach((m) => writeLog('INFO', 'probe', m));
  const read = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => l.slice(-3));
  return { dir, file, old: `${file}.1`, rotation, write, read };
}

test('a running logger that crosses the bound twice keeps two files, the newest lines in the fresh one', () => {
  const { dir, file, old, rotation, write, read } = logger();
  rotation.start();
  write('m00', 'm01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['clodex.log', 'clodex.log.1']);
  assert.deepStrictEqual(read(old), ['m03', 'm04', 'm05']);
  assert.deepStrictEqual(read(file), ['m06', 'm07']);
});

const seeded = (bytes) => {
  const dir = mkTmpRoot('headless-log-rotation-');
  fs.writeFileSync(path.join(dir, 'clodex.log'), `${'x'.repeat(bytes - 4)}old\n`);
  return logger(dir);
};

test('the count starts from the size the file has at start', () => {
  const { file, old, rotation, write, read } = seeded(90);
  rotation.start();
  assert.strictEqual(fs.existsSync(old), false, 'ENTER: under the bound at start');
  write('m00');
  assert.deepStrictEqual(read(old), ['old', 'm00']);
  assert.strictEqual(fs.existsSync(file), false);
});

test('nothing is renamed before start, and start rotates a file that is already past the bound', () => {
  const { file, old, rotation, write, read } = seeded(150);
  write('m00', 'm01', 'm02');
  assert.strictEqual(fs.existsSync(old), false);
  rotation.start();
  assert.deepStrictEqual(read(old), ['old', 'm00', 'm01', 'm02']);
  assert.strictEqual(fs.existsSync(file), false);
});

test('a rename that fails throws nothing into the caller, loses no line and is tried again after another bound', () => {
  const { file, old, rotation, write, read } = logger();
  fs.mkdirSync(path.join(old, 'in-the-way'), { recursive: true });
  rotation.start();
  write('m00', 'm01', 'm02', 'm03');
  assert.deepStrictEqual(read(file), ['m00', 'm01', 'm02', 'm03']);
  fs.rmSync(old, { recursive: true });
  write('m04', 'm05');
  assert.deepStrictEqual(read(old), ['m00', 'm01', 'm02', 'm03', 'm04', 'm05']);
});

test('a file another writer already rotated is not renamed over the old one', () => {
  const { file, old, rotation, write, read } = logger();
  rotation.start();
  write('m00', 'm01', 'm02', 'm03', 'm04');
  fs.renameSync(file, old);
  write('m05');
  assert.deepStrictEqual(read(old), ['m03', 'm04']);
  assert.deepStrictEqual(read(file), ['m05']);
});

test('the headless host rotates its own log file at its own bound', () => {
  assert.match(SRC, /^const logRotation = createLogRotation\(\{ file: LOG_FILE, limit: LOG_ROTATE_BYTES \}\);$/m);
  assert.match(SRC, /^function initLog\(\) \{\n.*\n {2}logRotation\.start\(\);\n\}$/m);
});
