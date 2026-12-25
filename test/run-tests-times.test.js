'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { parseJunit, renderTimes, slowListedFiles, suiteFiles, assignShards } = require('../scripts/run-tests.js');
const { OWN_SCANNERS } = require('../scripts/clodex-run-tests.js');

const ROOT = path.join(__dirname, '..');
const FULL = '.test-times.full.json';
const PART = '.test-times.part.json';
const STUB = "require('node:test').test('stub', () => {});\n";
const SPIN_ON_EXIT = "process.on('exit', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400));\n";

const MIXED = {
  'mixed.test.js': "const { test, describe } = require('node:test');\n"
    + "test('good', () => {});\ntest('bad', () => { throw new Error('red'); });\n"
    + "test('left out', { skip: true }, () => {});\ndescribe('group', () => { test('inner', () => {}); });\n",
  'sour.test.js': `${STUB}process.on('exit', () => { process.exitCode = 4; });\n`,
  'crash.test.js': "process.kill(process.pid, 'SIGKILL');\n",
  'late.test.js': `${STUB}${SPIN_ON_EXIT}`,
  'halfway.test.js': "const { test } = require('node:test');\ntest('done', () => {});\n"
    + "test('exits', () => new Promise(() => { setImmediate(() => process.exit(3)); }));\n",
};

function mkRoot(files, prefix = 'clx-times-') {
  const root = fs.realpathSync(mkTmpRoot(prefix));
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['run-tests.js', 'test-escapes.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}

function run(root, args = [], extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLODEX_(TEST|SUITE)_/.test(k)) delete env[k];
  delete env.NODE_TEST_CONTEXT;
  Object.assign(env, extra);
  const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.js'), ...args],
    { encoding: 'utf8', cwd: root, timeout: 120000, killSignal: 'SIGKILL', env });
  return { code: res.status, out: res.stdout, err: res.stderr };
}

const read = (root, name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const totalsOf = (out) => /^TOTALS: (\d+) pass, (\d+) fail, (\d+) tests$/m.exec(out).slice(1).map(Number);

test('times: a full run records every file, a crashed one included, and the counts add up to TOTALS', () => {
  const root = mkRoot({
    ...MIXED,
    'test/slow-tests.json': JSON.stringify({ stub: 'the fixture', inner: 'the fixture' }),
    'test/skipped-tests.json': JSON.stringify([{ file: 'mixed.test.js', name: 'left out', reason: '', when: 'the fixture' }]),
  });
  const r = run(root);
  assert.strictEqual(r.code, 1);
  const doc = read(root, FULL);
  assert.deepStrictEqual(Object.keys(doc), ['at', 'commit', 'scope', 'wallMs', 'concurrency', 'files']);
  assert.strictEqual(doc.scope, 'full');
  assert.strictEqual(doc.commit, null);
  assert.ok(Number.isInteger(doc.wallMs) && doc.wallMs > 0);
  assert.ok(Number.isInteger(doc.concurrency) && doc.concurrency > 0);
  assert.deepStrictEqual(Object.fromEntries(doc.files.map(({ file, ms, ...rest }) => [file, rest])), {
    'crash.test.js': { pass: 0, fail: 1, tests: 1, slowListed: false },
    'halfway.test.js': { pass: 1, fail: 1, tests: 2, slowListed: false },
    'late.test.js': { pass: 1, fail: 0, tests: 1, slowListed: true },
    'mixed.test.js': { pass: 2, fail: 1, tests: 4, slowListed: true },
    'scripts/test-escapes.js': { pass: 1, fail: 0, tests: 1, slowListed: false },
    'sour.test.js': { pass: 1, fail: 1, tests: 2, slowListed: true },
  });
  const sum = (k) => doc.files.reduce((n, f) => n + f[k], 0);
  assert.deepStrictEqual([sum('pass'), sum('fail'), sum('tests')], totalsOf(r.out));
  assert.ok(doc.files.every((f) => f.ms > 0), JSON.stringify(doc.files));
  assert.deepStrictEqual(doc.files.map((f) => f.ms), doc.files.map((f) => f.ms).sort((a, b) => b - a), 'slowest file first');
  assert.strictEqual(fs.existsSync(path.join(root, PART)), false);
});

test('times: ms is the wall time of the process, not of the tests in it', () => {
  const root = mkRoot({ 'late.test.js': `${STUB}${SPIN_ON_EXIT}` });
  assert.strictEqual(run(root).code, 0);
  assert.ok(read(root, FULL).files.find((f) => f.file === 'late.test.js').ms >= 400);
  const inTests = read(root, '.test-durations.last.json').files.find((f) => f.file === 'late.test.js');
  assert.ok(inTests.ms < 400, 'ENTER: the time spent on exit is outside every test');
});

test('times: a run of named files leaves the full record alone and names its commit and concurrency', () => {
  const root = mkRoot({ 'a.test.js': STUB, 'b.test.js': STUB, [FULL]: '{"kept":true}' });
  const git = (...args) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'fixture');
  assert.strictEqual(run(root, ['--test-concurrency=3', 'a.test.js']).code, 0);
  assert.deepStrictEqual(read(root, FULL), { kept: true });
  const doc = read(root, PART);
  assert.deepStrictEqual(doc.files.map((f) => f.file), ['a.test.js']);
  assert.strictEqual(doc.scope, 'part');
  assert.strictEqual(doc.concurrency, 3);
  assert.match(doc.commit, /^[0-9a-f]{40}$/);
  assert.strictEqual(doc.commit, git('rev-parse', 'HEAD').stdout.trim());
});

test('times: a record that cannot be written is one stderr line and changes nothing else', () => {
  const root = mkRoot({ 'a.test.js': STUB, [`${FULL}/in-the-way`]: '' });
  const tmp = mkTmpRoot('clx-times-tmp-');
  const r = run(root, [], { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /^TOTALS: 2 pass, 0 fail, 2 tests$/m);
  const lines = r.err.split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 1, r.err);
  assert.match(lines[0], /^run-tests: the per-file times were not recorded: /);
  assert.deepStrictEqual(fs.readdirSync(root).filter((n) => n.includes('.tmp-')), []);
});

test('times: the reporter loads from a checkout whose path holds URL characters', () => {
  const root = mkRoot({ 'a.test.js': STUB }, 'clx-times-#%41-');
  fs.appendFileSync(path.join(root, 'scripts', 'test-escapes.js'), `if (require.main === module) ${SPIN_ON_EXIT}`);
  const r = run(root);
  assert.strictEqual(r.code, 0, r.err);
  assert.deepStrictEqual(read(root, FULL).files.map((f) => f.file).sort(), ['a.test.js', 'scripts/test-escapes.js']);
});

test('times: a slow-list name is matched as the TAP stream spells it', () => {
  const xml = '<testsuites><testcase name="a # b &amp;quot;c&amp;quot;" time="1" classname="test" file="/r/test/x.test.js"/>'
    + '<testcase name="plain" time="1" classname="test" file="/r/test/y.test.js"/></testsuites>';
  const listed = slowListedFiles(parseJunit(xml), { 'a \\# b "c"': 'why' }, '/r');
  assert.deepStrictEqual([...listed], ['test/x.test.js']);
});

const DOC = {
  at: '2026-12-24T10:00:00.000Z', commit: '0123456789abcdef', scope: 'full', wallMs: 900, concurrency: 4,
  files: [
    { file: 'test/b.test.js', ms: 1500, pass: 3, fail: 0, tests: 3, slowListed: true },
    { file: 'test/a.test.js', ms: 500, pass: 2, fail: 0, tests: 2, slowListed: false },
    { file: 'test/c.test.js', ms: null, pass: 0, fail: 1, tests: 1, slowListed: false },
  ],
};

test('times: --times prints the newest record, slowest first with shares, and runs nothing', () => {
  const root = mkRoot({
    'marks.test.js': "require('node:fs').writeFileSync('ran', '');\n",
    [FULL]: JSON.stringify(DOC),
    [PART]: JSON.stringify({ ...DOC, at: '2026-12-24T09:00:00.000Z', files: [] }),
  });
  const r = run(root, ['--times', '1']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.out, '1500 ms  75.0%  3 tests  test/b.test.js  (slow list)\n'
    + '3 files, sum 2000 ms, wall 900 ms, concurrency 4, full run at 012345678, 2026-12-24T10:00:00.000Z\n');
  assert.strictEqual(fs.existsSync(path.join(root, 'ran')), false);
  assert.deepStrictEqual(renderTimes(DOC, 10).slice(1, 3), ['500 ms  25.0%  2 tests  test/a.test.js', '? ms  0.0%  1 tests  test/c.test.js']);
  assert.strictEqual(run(root, ['--times=1']).out, r.out);
  fs.writeFileSync(path.join(root, PART), JSON.stringify({ ...DOC, at: '2026-12-24T11:00:00.000Z', scope: 'part', shard: '1/2', files: [] }));
  assert.match(run(root, ['--times']).out, /^0 files, sum 0 ms, .* shard 1\/2 at 012345678/);
  assert.strictEqual(run(mkRoot({}), ['--times']).out, 'no recorded run\n');
  assert.strictEqual(fs.existsSync(path.join(root, 'ran')), false);
});

test('times: an empty --reporter= is refused and runs nothing', () => {
  const root = mkRoot({ 'marks.test.js': "require('node:fs').writeFileSync('ran', '');\n" });
  const r = run(root, ['--reporter=']);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.err, 'run-tests: --reporter takes a reporter name, got ""\n');
  assert.strictEqual(fs.existsSync(path.join(root, 'ran')), false);
});

test('times: both records and their temp names are git-ignored', () => {
  for (const name of [FULL, PART, `${FULL}.tmp-123`, `${PART}.tmp-123`]) {
    assert.strictEqual(spawnSync('git', ['check-ignore', '-q', name], { timeout: 30000, killSignal: 'SIGKILL', cwd: ROOT }).status, 0, name);
  }
});

test('shard: the shards of this repo hold every file exactly once, for several n, with and without times', () => {
  const all = suiteFiles(ROOT);
  assert.ok(all.length > 900 && all.includes('test/run-tests-times.test.js') && all.includes('cli/test/args.test.js'));
  const times = all.filter((f, i) => i % 5).map((file, i) => ({ file, ms: (i * 7919) % 30000 }));
  for (const n of [1, 2, 3, 4, 7, 16, all.length + 3]) {
    for (const opts of [{}, { first: OWN_SCANNERS }, { first: OWN_SCANNERS, times }]) {
      const shards = assignShards(all, n, opts);
      assert.strictEqual(shards.length, n);
      assert.deepStrictEqual(shards.flat().sort(), all, `n=${n} ${Object.keys(opts)}`);
      if (opts.first) assert.deepStrictEqual(OWN_SCANNERS.filter((f) => !shards[0].includes(f)), [], `n=${n}`);
    }
  }
});

test('shard: the assignment does not depend on the order of the file list', () => {
  const files = ['e', 'b', 'd', 'a', 'c'];
  const times = [{ file: 'c', ms: 5 }, { file: 'a', ms: 5 }];
  assert.deepStrictEqual(assignShards(files, 3, { times }), assignShards([...files].reverse(), 3, { times: [...times].reverse() }));
});

test('shard: without times files are dealt in turn; with times the summed time is even', () => {
  const files = ['a', 'b', 'c', 'd', 'e', 'f'];
  assert.deepStrictEqual(assignShards(files, 3), [['a', 'd'], ['b', 'e'], ['c', 'f']]);
  assert.deepStrictEqual(assignShards(files, 3, { first: ['e', 'f'] }), [['e', 'f'], ['a', 'c'], ['b', 'd']]);
  const times = [['a', 90], ['b', 80], ['c', 30], ['d', 20], ['e', 10], ['f', 10]].map(([file, ms]) => ({ file, ms }));
  assert.deepStrictEqual(assignShards(files, 2, { times }), [['a', 'd', 'e'], ['b', 'c', 'f']]);
});

const SPREAD = {
  'a.test.js': STUB,
  'test/b.js': STUB,
  'test/lib/deep.mjs': 'export {};\n',
  'pkg/test/c.test.cjs': STUB,
  'pkg/test-d.js': STUB,
  'pkg/e_test.js': STUB,
  'pkg/plain.js': 'throw new Error("not a test file");\n',
  '.hidden/f.test.js': STUB,
  'node_modules/m/g.test.js': 'throw new Error("not ours");\n',
  'pkg/node_modules/m/h.test.js': 'throw new Error("not ours");\n',
};

test('shard: the shards run exactly the files a full run opens, and each names itself before its own TOTALS', () => {
  const root = mkRoot(SPREAD);
  assert.strictEqual(run(root).code, 0);
  const swept = read(root, FULL);
  const opened = swept.files.map((f) => f.file).sort();
  assert.ok(opened.includes('pkg/test/c.test.cjs') && !opened.includes('pkg/plain.js'), opened.join(' '));
  const last = fs.readFileSync(path.join(root, '.test-digest.last'), 'utf8');
  const durations = fs.readFileSync(path.join(root, '.test-durations.last.json'), 'utf8');
  const ran = [];
  for (const i of [1, 2, 3]) {
    const r = run(root, i === 2 ? [`--shard=${i}/3`] : ['--shard', `${i}/3`]);
    assert.strictEqual(r.code, 0, r.err);
    const doc = read(root, PART);
    assert.deepStrictEqual([doc.scope, doc.shard], ['part', `${i}/3`]);
    const lines = r.out.split('\n');
    const named = lines.indexOf(`SHARD: ${i}/3, ${doc.files.length} files`);
    assert.ok(named >= 0 && named < lines.findIndex((l) => l.startsWith('TOTALS: ')), r.out);
    assert.deepStrictEqual(totalsOf(r.out), [doc.files.length, 0, doc.files.length]);
    ran.push(...doc.files.map((f) => f.file));
  }
  assert.deepStrictEqual(ran.sort(), opened);
  assert.deepStrictEqual(read(root, FULL), swept);
  assert.strictEqual(fs.readFileSync(path.join(root, '.test-digest.last'), 'utf8'), last);
  assert.strictEqual(fs.readFileSync(path.join(root, '.test-durations.last.json'), 'utf8'), durations);
});

test('shard: --shard-times balances the run, and the recorded times are never read without it', () => {
  const heavy = { files: [{ file: 'a.test.js', ms: 9000 }, { file: 'b.test.js', ms: 10 }, { file: 'c.test.js', ms: 10 }, { file: 'scripts/test-escapes.js', ms: 10 }] };
  const root = mkRoot({ 'a.test.js': STUB, 'b.test.js': STUB, 'c.test.js': STUB, [FULL]: JSON.stringify(heavy) });
  const files = () => read(root, PART).files.map((f) => f.file).sort();
  assert.strictEqual(run(root, ['--shard', '1/2']).code, 0);
  assert.deepStrictEqual(files(), ['a.test.js', 'c.test.js']);
  assert.strictEqual(run(root, ['--shard', '1/2', '--shard-times', path.join(root, FULL)]).code, 0);
  assert.deepStrictEqual(files(), ['a.test.js']);
});

test('shard: a shard run takes the suite lock and excuses the slow-list entries of other shards', () => {
  const root = mkRoot({
    'a.test.js': STUB, 'b.test.js': "require('node:test').test('elsewhere', () => {});\n",
    'test/slow-tests.json': JSON.stringify({ elsewhere: 'the fixture' }),
  });
  assert.strictEqual(run(root, ['--shard', '1/2']).code, 0);
  assert.deepStrictEqual(read(root, PART).files.map((f) => f.file).includes('b.test.js'), false, 'ENTER: the listed test is in the other shard');
  fs.mkdirSync(path.join(root, '.test-digest.lock'));
  fs.writeFileSync(path.join(root, '.test-digest.lock', 'pid'), String(process.pid));
  const held = run(root, ['--shard', '1/2']);
  assert.strictEqual(held.code, 1);
  assert.match(held.err, /another suite run is already going/);
});

test('shard: bad arguments are refused by name and run nothing', () => {
  const root = mkRoot({ 'a.test.js': STUB, 'bad.json': '{"files":1}' });
  const rows = [
    [['--shard', '0/2'], '--shard takes <i>/<n> with i from 1 to n, got "0/2"'],
    [['--shard', '3/2'], '--shard takes <i>/<n> with i from 1 to n, got "3/2"'],
    [['--shard'], '--shard takes <i>/<n> with i from 1 to n, got ""'],
    [['--shard', '1/2', 'a.test.js'], '--shard splits the whole suite and takes no test paths'],
    [['--shard', '1/2', '--test-shard=1/2'], '--shard and --test-shard cannot be used together'],
    [['--shard-times', 'bad.json'], '--shard-times needs --shard <i>/<n>'],
    [['--shard', '1/2', '--shard-times', 'gone.json'], '--shard-times gone.json is not readable: ENOENT'],
    [['--shard', '1/2', '--shard-times', 'bad.json'], '--shard-times bad.json holds no "files" list'],
    [['--shard', '3/3'], 'shard 3/3 holds no files: the suite has 2'],
    [['--shard='], '--shard takes <i>/<n> with i from 1 to n, got ""'],
    [['--shard-times='], '--shard-times needs --shard <i>/<n>'],
    [['--shard', '1/2', '--shard-times='], '--shard-times  is not readable: EISDIR'],
    [['--times='], '--times takes a count of files, got ""'],
    [['--times=0'], '--times takes a count of files, got "0"'],
    [['--times=all'], '--times takes a count of files, got "all"'],
  ];
  for (const [args, said] of rows) {
    const r = run(root, args);
    assert.strictEqual(r.code, 1, args.join(' '));
    assert.ok(r.err.startsWith(`run-tests: ${said}`), r.err);
    assert.strictEqual(r.out, '', args.join(' '));
  }
});
