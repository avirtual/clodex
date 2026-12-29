'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-run-tests.js');
const { reducedWorkers, runtimeFor } = require(SCRIPT);
const LABEL = runtimeFor({}).label;
const GREEN = 'TOTALS: 1 pass, 0 fail, 1 tests\n';
const WALL = /\(\d+m \d{2}s(?:, [^)]+)?\)/;

function mkRoot(stub) {
  const root = fs.realpathSync(mkTmpRoot('crt-output-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'test', 'x.test.js'), '');
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), stub);
  return root;
}

function env(root) {
  const home = path.join(root, 'h');
  const e = { ...process.env, HOME: home, CLODEX_HOME: path.join(home, '.clodex') };
  for (const k of Object.keys(e)) if (k.startsWith('CLODEX_SUITE_') || k.startsWith('CLODEX_TEST_') || k === 'CLODEX_RUN_TESTS_REEXEC' || k === 'CLODEX_NODE') delete e[k];
  delete e.CLODEX_SEAT;
  delete e.CLODEX_SEAT_WRAP;
  delete e.CLODEX_SEAT_SANDBOXED;
  delete e.NODE_TEST_CONTEXT;
  return e;
}

const lastLine = (s) => String(s).split('\n').filter((l) => l.trim()).pop() || '';
const wall = (s) => s.replace(WALL, '(<WALL>)').replace(/~\/\.clodex\/test-failures\/@none\/[0-9a-f-]{36}\.txt/, '<KEEP>');

function runLocal(root, payload, extra = {}) {
  const childEnv = Object.assign(env(root), extra);
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: root, env: childEnv, input: payload, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
  return { code: r.status, digest: wall(lastLine(r.stderr)), raw: lastLine(r.stderr) };
}

function runPool(root, payload, reply) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT], { cwd: root, env: env(root), stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.resume();
    child.on('message', () => child.send(reply));
    child.on('close', (code) => resolve({ code, digest: wall(lastLine(stderr)) }));
    child.stdin.end(payload);
  });
}

const remote = (extra) => ({
  run: 'remote', runner: 'r1', status: 0, signal: null, stdout: GREEN, stderr: '', error: null, unknown: null, note: null, ...extra,
});

const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);

test('a passing local run with output writes the whole stdout, the printed line in it, and names the file', () => {
  const root = mkRoot("process.stdout.write('HELLO-FROM-TEST\\nTOTALS: 1 pass, 0 fail, 1 tests\\n');\n");
  try {
    const r = runLocal(root, '{"output":"out/tail.txt"}');
    assert.deepStrictEqual([r.code, r.digest, read(path.join(root, 'out', 'tail.txt'))], [
      0,
      `[${path.basename(root)}] 1/1 green (<WALL>) (output out/tail.txt, 48 B)`,
      'HELLO-FROM-TEST\nTOTALS: 1 pass, 0 fail, 1 tests\n',
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a passing pool reply with output writes the reply\'s stdout', async () => {
  const root = mkRoot('');
  try {
    const r = await runPool(root, '{"output":"tail.txt"}', remote({ stdout: `POOL-LINE\n${GREEN}` }));
    assert.deepStrictEqual([r.code, r.digest, read(path.join(root, 'tail.txt'))], [
      0,
      `[${path.basename(root)}] 1/1 green (<WALL>) (runner r1) (output tail.txt, 42 B)`,
      'POOL-LINE\nTOTALS: 1 pass, 0 fail, 1 tests\n',
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a failing run with output writes the file too', () => {
  const root = mkRoot("process.stdout.write('RED-LINE\\nTOTALS: 0 pass, 1 fail, 1 tests\\n'); process.exit(1);\n");
  try {
    const r = runLocal(root, '{"output":"tail.txt"}');
    assert.deepStrictEqual([r.code, r.digest, read(path.join(root, 'tail.txt'))], [
      1,
      `[${path.basename(root)}] 0/1 green, 1 failing (<WALL>) (<KEEP>) (output tail.txt, 41 B)`,
      'RED-LINE\nTOTALS: 0 pass, 1 fail, 1 tests\n',
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a stdout over 256 KiB keeps its tail from a line start, under a dropped-bytes first line', async () => {
  const root = mkRoot('');
  const lines = Array.from({ length: 3072 }, (_, i) => `L${String(i).padStart(4, '0')}${'x'.repeat(94)}`);
  const stdout = `${lines.join('\n')}\n${GREEN}`;
  try {
    const r = await runPool(root, '{"output":"tail.txt"}', remote({ stdout }));
    const got = fs.readFileSync(path.join(root, 'tail.txt'));
    const text = got.toString('utf8').split('\n');
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.digest, `[${path.basename(root)}] 1/1 green (<WALL>) (runner r1) (output tail.txt, 262075 B)`);
    assert.strictEqual(got.length, 262075);
    assert.ok(got.length <= 256 * 1024);
    assert.strictEqual(text[0], '[output tail: 45200 earlier bytes dropped]');
    assert.strictEqual(text[1], `L0452${'x'.repeat(94)}`);
    assert.ok(got.toString('utf8').endsWith(`L3071${'x'.repeat(94)}\n${GREEN}`));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an output path outside the tree is refused and the runner never runs', () => {
  const root = mkRoot("require('fs').writeFileSync(__dirname + '/../RAN', '');\nprocess.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\\n');\n");
  const outside = fs.realpathSync(mkTmpRoot('crt-output-away-'));
  try {
    const rel = path.relative(root, path.join(outside, 'tail.txt'));
    const r = runLocal(root, JSON.stringify({ output: rel }));
    assert.deepStrictEqual([r.code, r.digest, fs.existsSync(path.join(root, 'RAN')), read(path.join(outside, 'tail.txt'))], [
      1,
      `[${path.basename(root)}] refused, nothing measured: output ${path.join(outside, 'tail.txt')} is outside the measured tree`,
      false,
      null,
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

for (const [name, setup, want] of [
  ['a symlinked directory', (root, outside) => fs.symlinkSync(outside, path.join(root, 'link')), 'link/tail.txt'],
  ['a symlinked file', (root, outside) => {
    fs.writeFileSync(path.join(outside, 'tail.txt'), 'KEEP');
    fs.symlinkSync(path.join(outside, 'tail.txt'), path.join(root, 'tail.txt'));
  }, 'tail.txt'],
]) {
  test(`an output path through ${name} pointing outside is refused and nothing is written`, () => {
    const root = mkRoot("require('fs').writeFileSync(__dirname + '/../RAN', '');\nprocess.stdout.write('TOTALS: 1 pass, 0 fail, 1 tests\\n');\n");
    const outside = fs.realpathSync(mkTmpRoot('crt-output-away-'));
    try {
      setup(root, outside);
      const before = read(path.join(outside, 'tail.txt'));
      const r = runLocal(root, JSON.stringify({ output: want }));
      const at = path.join(root, want.split('/')[0]);
      assert.deepStrictEqual([r.code, r.digest, fs.existsSync(path.join(root, 'RAN'))], [
        1,
        `[${path.basename(root)}] refused, nothing measured: output ${path.join(root, want)} has a symlink in its path at ${at}`,
        false,
      ]);
      assert.strictEqual(read(path.join(outside, 'tail.txt')), before);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
}

test('output unavailable writes no file and the digest says why', async () => {
  const root = mkRoot('');
  try {
    const r = await runPool(root, '{"output":"tail.txt"}', remote({
      stdout: '', output: 'unavailable', recorded: { outcome: 'pass', pass: 1, fail: 0, tests: 1 },
    }));
    assert.deepStrictEqual([r.code, r.digest, fs.existsSync(path.join(root, 'tail.txt'))], [
      0,
      `[${path.basename(root)}] 1/1 green (<WALL>) (output unavailable; the counts are the runner's record) (runner r1) (output not written: runner output unavailable)`,
      false,
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an unknown result writes no file and the digest says why', async () => {
  const root = mkRoot('');
  try {
    const r = await runPool(root, '{"output":"tail.txt"}', remote({ unknown: 'runner output unavailable' }));
    assert.deepStrictEqual([r.code, r.digest, fs.existsSync(path.join(root, 'tail.txt'))], [
      1,
      `[${path.basename(root)}] result unknown — the suite did not complete on runner r1: runner output unavailable (output not written: result unknown)`,
      false,
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('without output the digest is the one the base printed for the same reply', async () => {
  const root = mkRoot('');
  try {
    const r = await runPool(root, '{}', remote({ stdout: `POOL-LINE\n${GREEN}` }));
    assert.deepStrictEqual([r.code, r.digest, fs.existsSync(path.join(root, 'tail.txt'))], [
      0, `[${path.basename(root)}] 1/1 green (<WALL>) (runner r1)`, false,
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('output with shots on a long green line: the pool note is cut, the totals, shots and output clauses survive', async () => {
  const root = mkRoot('');
  const note = '(pool: skipped MacBook-Pro-3: no box for this job, portable-debian: not connected) (waited 5m on avh; MacBook-Pro-3 was busy with another job)';
  try {
    const r = await runPool(root, '{"shots":"out","files":["test/x.test.js"],"output":"tail.txt"}', remote({
      runner: 'avh', note, shots: 'shots 32 files 9.8 MB', box: { isolation: 'container', imageId: 'sha256:87b61d5fb540aaaaaaaa' },
    }));
    assert.strictEqual(r.code, 0);
    assert.ok(r.digest.length <= 200, r.digest);
    assert.ok(r.digest.startsWith(`[${path.basename(root)}] named: 1 file: 1/1 green (<WALL>) (shots 32 files 9.8 MB) (runner avh) (box container, image 87b61d5fb540) (output tail.txt, 32 B) (pool: skipped`), r.digest);
    assert.ok(r.digest.endsWith('…'), r.digest);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a pool note cut away for the slow clause gets back the room the slow cut left', async () => {
  const root = mkRoot('');
  const note = '(pool: skipped MacBook-Pro-3: no box for this job, portable-debian: not connected) (waited 5m on avh; MacBook-Pro-3 was busy with another job)';
  const slow = ['a', 'b', 'c'].map((c) => `SLOW (advisory, unlocked run): 9123ms test/${c.repeat(51)}.js\n`).join('');
  try {
    const r = await runPool(root, '{}', remote({ note, stdout: `${slow}${GREEN}` }));
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.digest, `[${path.basename(root)}] 1/1 green (<WALL>) — SLOW(advisory): test/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.js 9123ms — SLOW(advisory):… (runner r1) (pool: skipped MacBook-Pro-3: no box for…`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

const lockPid = (root, text) => {
  const dir = path.join(root, '.test-digest.lock');
  fs.mkdirSync(dir, { recursive: true });
  if (text !== null) fs.writeFileSync(path.join(dir, 'pid'), text);
  return dir;
};

const throws = (code) => () => { throw Object.assign(new Error(code), { code }); };

test('the worker count is reduced only for a lock whose recorded pid is alive', () => {
  const root = mkRoot('');
  try {
    const asked = [];
    const lockDir = lockPid(root, '4242\n');
    const live = (pid) => { asked.push(pid); };
    assert.deepStrictEqual([
      reducedWorkers({ lockDir, cores: 14, kill: live }),
      reducedWorkers({ lockDir, cores: 4, kill: live }),
      reducedWorkers({ lockDir, cores: 2, kill: live }),
      reducedWorkers({ lockDir, cores: 14, kill: throws('EPERM') }),
      reducedWorkers({ lockDir, cores: 14, kill: throws('ESRCH') }),
      asked,
    ], [4, 2, 1, 4, null, [4242, 4242, 4242]]);
    const none = (dir) => reducedWorkers({ lockDir: dir, cores: 14, kill: live });
    assert.deepStrictEqual([
      none(path.join(root, 'absent')),
      none(lockPid(root, 'abc')),
      none(lockPid(root, '0')),
      none(lockPid(root, '-1')),
      asked.length,
    ], [null, null, null, null, 3]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an unlocked run beside a live lock holder passes the flag and says so; no other run does', () => {
  const root = mkRoot(`require('fs').writeFileSync('argv.json', JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(${JSON.stringify(GREEN)});\n`);
  try {
    fs.writeFileSync(path.join(root, 'test', 'wirescope-env-gate.test.js'), '');
    const preload = path.join(root, 'cores.js');
    fs.writeFileSync(preload, "require('os').availableParallelism = () => 14;\n");
    const run = (file) => {
      const r = runLocal(root, JSON.stringify({ files: [file] }), { NODE_OPTIONS: `--require=${preload}` });
      const argv = JSON.parse(read(path.join(root, 'argv.json')));
      return { argv, line: r.raw.replace(/\(\dm \d{2}s/, '(<WALL>') };
    };
    const leaf = path.basename(root);
    const plain = { argv: ['--reporter=dot', 'test/x.test.js'], line: `[${leaf}] named: 1 file: 1/1 green (<WALL>, ${LABEL})` };

    assert.deepStrictEqual(run('test/x.test.js'), plain, 'no lock');
    lockPid(root, String(spawnSync(process.execPath, ['-e', ''], { timeout: 30000, killSignal: 'SIGKILL' }).pid));
    assert.deepStrictEqual(run('test/x.test.js'), plain, 'dead holder');
    lockPid(root, String(process.pid));
    assert.deepStrictEqual(run('test/x.test.js'), {
      argv: ['--reporter=dot', '--test-concurrency=4', 'test/x.test.js'],
      line: `[${leaf}] named: 1 file: 1/1 green (<WALL>, ${LABEL}, 4 workers: suite lock held)`,
    });
    assert.deepStrictEqual(run('test/wirescope-env-gate.test.js'), {
      argv: ['--reporter=dot', 'test/wirescope-env-gate.test.js'],
      line: `[${leaf}] named: 1 file: 1/1 green (<WALL>, ${LABEL})`,
    }, 'locked run');
    runLocal(root, '{}', { NODE_OPTIONS: `--require=${preload}` });
    assert.deepStrictEqual(JSON.parse(read(path.join(root, 'argv.json'))), ['--reporter=dot'], 'full run');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a red reduced run keeps the whole preserved path and the worker count inside the reply cut', () => {
  const outer = mkRoot('');
  const root = path.join(outer, 'wb-wrap-ui-red');
  try {
    for (const d of ['scripts', 'test']) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, 'test', 'x.test.js'), '');
    const names = [1, 2, 3].map((n) => ` ✖ failing-test-number-${n} (1.0ms)\n`).join('');
    fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'),
      `process.stdout.write(${JSON.stringify(`${names}TOTALS: 1 pass, 3 fail, 4 tests\n`)});\nprocess.exitCode = 1;\n`);
    lockPid(root, String(process.pid));
    const preload = path.join(root, 'cores.js');
    fs.writeFileSync(preload, "require('os').availableParallelism = () => 14;\n");
    const seat = 'clodex-hand-lite-3206';
    const r = runLocal(root, '{"files":["test/x.test.js"]}', { NODE_OPTIONS: `--require=${preload}`, CLODEX_SEAT: seat });
    const shape = new RegExp(`^\\[wb-wrap-ui-red\\] named: 1 file: 1/4 green, 3 failing \\(\\dm \\d{2}s, ${LABEL}\\) `
      + `\\(~/\\.clodex/test-failures/${seat}/([0-9a-f-]{36}\\.txt)\\) \\(4 workers: suite lock held\\)`);
    const found = shape.exec(r.raw);
    assert.ok(found, r.raw);
    assert.ok(fs.existsSync(path.join(root, 'h', '.clodex', 'test-failures', seat, found[1])), r.raw);
    assert.ok(r.raw.length <= 200, r.raw);
  } finally { fs.rmSync(outer, { recursive: true, force: true }); }
});
