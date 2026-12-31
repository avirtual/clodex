'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { builtinModules } = require('node:module');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { scratchNodeEnv } = require('./lib/node-env');
const { makePlan } = require('../scripts/sandbox-verify/plan');
const { FAKE } = require('../scripts/sandbox-verify/fixture');
const { harnessHash } = require('../scripts/sandbox-verify/hash');
const { copyHelpers, spawnOf } = require('../scripts/sandbox-verify/launch');
const { normalize, describeEntry, describeAll, fingerprintOf, startProblem } = require('../scripts/sandbox-verify/fingerprint');
const { parse, outProblem } = require('../scripts/sandbox-verify');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const ENTRY = path.join(SCRIPTS, 'sandbox-verify.js');
const TRACKED = path.join(__dirname, 'fixtures', 'sandbox-verify', 'launch.json');
const REGENERATE = 'What a measured seat receives, or how it is launched, changed. Regenerate launch.json with: node scripts/sandbox-verify.js describe > test/fixtures/sandbox-verify/launch.json. The tracked measurement no longer covers this change.';
const NAMES = ['gate-Wr', 'core-Wr', 'core-Ed', 'S2-Wr-absent', 'S2-Wr-present', 'core-B', 'S2-B-absent', 'S2-B-present', 'S1-B'];
const mac = { skip: process.platform === 'darwin' ? false : 'the exec wrapper exists on macOS only' };

let built = null;
const once = () => { built = built || describeAll(); return built; };
const tracked = () => JSON.parse(fs.readFileSync(TRACKED, 'utf8'));
const copyOfScripts = () => {
  const root = path.join(mkTmpRoot('clx-sbbind-'), 'scripts');
  fs.mkdirSync(root);
  fs.copyFileSync(ENTRY, path.join(root, 'sandbox-verify.js'));
  fs.cpSync(path.join(SCRIPTS, 'sandbox-verify'), path.join(root, 'sandbox-verify'), { recursive: true });
  return root;
};

test('sandbox-verify bind: what would be launched is the tracked description', mac, () => {
  assert.deepStrictEqual(once(), tracked(), REGENERATE);
});

test('sandbox-verify bind: two builds in two scratch roots give one description', mac, () => {
  const a = once();
  assert.deepStrictEqual(a.map((d) => d.name), NAMES, 'ENTER: all 9 entries, in plan order');
  a.forEach((d, i) => {
    assert.ok(d.cli.includes('--dangerously-skip-permissions'), `ENTER: ${d.name} skip flag`);
    assert.ok(d.cli.includes('--settings'), `ENTER: ${d.name} settings flag`);
    const texts = Object.entries(d.settings);
    assert.deepStrictEqual(texts.map(([name]) => name), [`settings-${i + 1}.json`], `ENTER: ${d.name} settings files`);
    for (const [, lines] of texts) {
      const s = JSON.parse(lines.join('\n'));
      assert.ok(s.permissions.deny.includes(`Edit(/{SCRATCH}/r${i + 1}/a/data/**)`), `ENTER: ${d.name} deny rule of the data folder`);
      assert.ok(s.sandbox.filesystem.denyWrite.includes(`{SCRATCH}/r${i + 1}/a/data`), `ENTER: ${d.name} system rule of the data folder`);
    }
    assert.ok(d.wrapper.profile.join('\n').includes(`(deny file-write* (literal "{SCRATCH}/r${i + 1}/a/data")`), `ENTER: ${d.name} wrapper profile`);
    assert.strictEqual(d.outer === null, NAMES.indexOf(d.name) > 4, `ENTER: ${d.name} outer profile`);
    assert.strictEqual(d.outerProfile === null, d.outer === null);
    const scripts = Object.entries(d.scripts);
    assert.ok(scripts.some(([file]) => file.endsWith('bash-guard.sh')), `ENTER: ${d.name} bash-guard.sh`);
    for (const [file, sha] of scripts) assert.match(`${file} ${sha}`, /^\{SCRATCH\}\/\S+\.sh [0-9a-f]{64}$/);
  });
  assert.deepStrictEqual(describeAll(), a);
});

test('sandbox-verify bind: other roots, port, home and caller values give the same entry', mac, () => {
  const tmp = path.join(fs.realpathSync(mkTmpRoot('clx-sbbind-')), 'deep.er+x');
  const roots = { tmp, S: tmp + '/cv-4321', ctl: tmp + '/cv-ctl-4321', out: tmp + '/cv-out-4321', realHome: '/made-up/some.one', net: 'cv-net-4321', cli: '/made-up/some.one/bin/claude-9' };
  for (const d of [tmp, roots.S, roots.ctl]) fs.mkdirSync(d);
  copyHelpers(roots.ctl);
  const env = { HOME: roots.realHome, LANG: 'C', PATH: '/made-up', TERM: 'dumb', TMPDIR: tmp, USER: 'someone' };
  const plan = makePlan();
  for (const at of [0, 5]) {
    const got = describeEntry({ tpl: plan[at], n: at + 1, port: 23456, roots, env });
    assert.deepStrictEqual(got, once()[at]);
    assert.strictEqual(startProblem({ described: once()[at], launched: got, headSha: 'a', startSha: 'a' }), null);
  }
  const { LANG, ...less } = env;
  fs.mkdirSync(tmp + '/less');
  const short = describeEntry({ tpl: plan[0], n: 1, port: 23456, roots: { ...roots, S: tmp + '/less' }, env: less });
  assert.deepStrictEqual(short, { ...once()[0], envNames: once()[0].envNames.filter((k) => k !== 'LANG') });
});

test('sandbox-verify bind: describeAll leaves nothing behind and fails whole', mac, (t) => {
  const tmp = mkTmpRoot('clx-sbbind-'), was = process.env.TMPDIR, { copyFileSync, writeFileSync } = fs;
  let atFailure = [];
  const fails = (message) => {
    let got = 'nothing';
    assert.throws(() => { got = describeAll(); }, { message });
    assert.strictEqual(got, 'nothing');
    assert.strictEqual(atFailure.length, 1, 'ENTER: the build had begun');
    assert.deepStrictEqual(fs.readdirSync(tmp), [], message);
    atFailure = [];
  };
  process.env.TMPDIR = tmp;
  try {
    t.mock.method(fs, 'copyFileSync', (...a) => { atFailure = fs.readdirSync(tmp); return copyFileSync(...a); });
    assert.strictEqual(describeAll().length, 9);
    assert.strictEqual(atFailure.length, 1, 'ENTER: the build used the private folder');
    assert.deepStrictEqual(fs.readdirSync(tmp), []);
    t.mock.method(fs, 'writeFileSync', (file, text, ...a) => writeFileSync(file, path.basename(String(file)) === 'settings-1.json' ? text.replaceAll('/bash-guard.sh', '/absent.sh') : text, ...a));
    fails('a hook names a file that is not there: absent.sh');
    t.mock.method(fs, 'copyFileSync', () => { atFailure = fs.readdirSync(tmp); throw new Error('planted'); });
    fails('planted');
  } finally {
    if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was;
  }
});

test('sandbox-verify bind: the outer profile holds no rule of a real login', () => {
  const profile = fs.readFileSync(path.join(SCRIPTS, 'sandbox-verify', 'outer.sb'), 'utf8');
  for (const word of ['keychain', 'dev-mods', 'KIND']) assert.ok(!profile.toLowerCase().includes(word.toLowerCase()), word);
  for (const rule of ['\n(deny network-outbound (with message (param "NET")))\n', '\n(allow network-outbound (remote ip (string-append "localhost:" (param "PORT")))']) assert.ok(profile.includes(rule), rule.trim());
});

test('sandbox-verify bind: normalize replaces the listed values and nothing beside them', () => {
  const uid = process.getuid();
  const place = { rig: { D: '/t.mp/a/cv-1/r1/a/data', cliHome: '/t.mp/a/cv-1/h1', createdAt: 1700000000001 }, port: 23456,
    roots: { tmp: '/t.mp/a', S: '/t.mp/a/cv-1', ctl: '/t.mp/a/cv-ctl-1', out: '/t.mp/a/cv-out-1', realHome: '/home-x', net: 'cv-net-1', cli: '/home-x/claude' } };
  const table = [
    ['/t.mp/a/cv-1/h1/.ssh', '{SCRATCH-HOME}/.ssh'],
    ['Edit(//t.mp/a/cv-1/r1/**)', 'Edit(/{SCRATCH}/r1/**)'],
    ['/t.mp/a/cv-10/r1', '{TMP}/cv-10/r1'],
    ['/t.mp/a/cv-ctl-1/g1.sock', '{CONTROL}/g1.sock'],
    ['OUT=/t.mp/a/cv-out-1', 'OUT={OUT}'],
    ['/home-x/claude /home-x/.claude /home-xy', '{CLI} {REAL-HOME}/.claude /home-xy'],
    ['#"^/t\\.mp/a/cv-1/r1/[^/]*\\.json$"', '#"^{SCRATCH}/r1/[^/]*\\.json$"'],
    ['(literal "/t.mp") (literal "/t.mp/a") (literal "/t.mp/a/cv-1")', '(literal "{ABOVE-TMP}") (literal "{TMP}") (literal "{SCRATCH}")'],
    ['(subpath "/t.mp")', '(subpath "/t.mp")'],
    ['NET=cv-net-1 PORT=23456 123456 234567', 'NET={NET} PORT={PORT} 123456 234567'],
    ['run/cv-seat/hook.sh cv-seat2', 'run/{SEAT}/hook.sh cv-seat2'],
    ['born 1700000000001, other 1700000000002', 'born {CREATED}, other 1700000000002'],
    [`'${process.execPath}' x`, "'{NODE}' x"],
    ['/usr/bin/sandbox-exec ~/.aws /tmp', '/usr/bin/sandbox-exec ~/.aws /tmp'],
    [`"${path.dirname(SCRIPTS)}/subq.js"`, '"{REPO}/subq.js"'],
    [`/t.mp/a/cv-1/r1/tmp/clodex-${uid}-6bbdbaec/x clodex-${uid}-00000000`, `{SCRATCH}/r1/tmp/{SEAT-TMP}/x clodex-${uid}-00000000`],
    [`"${uid}" "$CLAUDE_ENV_FILE" "${uid}"`, `"{UID}" "$CLAUDE_ENV_FILE" "${uid}"`],
  ];
  assert.deepStrictEqual(normalize({ scripts: { '/t.mp/a/cv-1/z.sh': 'x', '/t.mp/a/cv-1/b.sh': 'cd /t.mp/a/cv-1' } }, place), { scripts: {
    '{SCRATCH}/b.sh': '99bf8c4a33550413e1d391d90ac1406b80f28db8881902ecea06a1b0f60bf076',
    '{SCRATCH}/z.sh': '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881',
  } });
  assert.deepStrictEqual(Object.keys(normalize({ scripts: { '/t.mp/a/cv-1/z.sh': 'x', '/t.mp/a/cv-1/b.sh': 'x' } }, place).scripts), ['{SCRATCH}/b.sh', '{SCRATCH}/z.sh']);
  assert.deepStrictEqual(normalize(table.map((r) => r[0]), place), table.map((r) => r[1]));
  assert.deepStrictEqual(normalize({ b: ['/home-x', 'z', '/home-x', 'a'], a: null }, place), { b: ['{REAL-HOME}', 'z', '{REAL-HOME}', 'a'], a: null });
});

const line = (d, from, to, nth = 0) => {
  const lines = d.settings['settings-1.json'];
  const at = lines.flatMap((l, i) => (l.trim() === from ? [i] : []));
  assert.ok(at.length > nth, `ENTER: ${from}`);
  lines.splice(at[nth], 1, ...(to === null ? [] : [to]));
};
const arg = (d, from, to) => {
  const at = d.cli.indexOf(from);
  assert.ok(at > 0, `ENTER: ${from}`);
  d.cli.splice(at, 1, ...(to === null ? [] : [to]));
};
const CHANGES = [
  ['another deny target', (d) => line(d, '"Edit(/{SCRATCH}/r1/a/data/**)",', '"Edit(/{SCRATCH}/r1/a/date/**)",')],
  ['two rules swapped', (d) => {
    line(d, '"Read(~/.aws)",', 'held');
    line(d, '"Edit(~/.aws)",', '"Read(~/.aws)",');
    line(d, 'held', '"Edit(~/.aws)",');
  }],
  ['the scratch root where the home stood', (d) => line(d, '"Read(/{SCRATCH-HOME}/.claude.json)",', '"Read(/{SCRATCH}/.claude.json)",')],
  ['a duplicate entry removed', (d) => line(d, '"~/.aws",', null, 1)],
  ['the skip flag dropped', (d) => arg(d, '--dangerously-skip-permissions', null)],
  ['--settings dropped', (d) => arg(d, '--settings', null)],
  ['the --setting-sources value', (d) => arg(d, 'project,local', 'user,project,local')],
  ['an env name removed', (d) => { assert.strictEqual(d.envNames.splice(d.envNames.indexOf('TMPDIR'), 1)[0], 'TMPDIR'); }],
  ['the wrapper arguments emptied', (d) => { assert.ok(d.wrapper.argv.length > 0); d.wrapper.argv = []; }],
  ['one byte of the outer profile', (d) => {
    const at = d.outerProfile.indexOf('(deny file-mount)');
    assert.ok(at > 0, 'ENTER: the mount rule');
    d.outerProfile[at] = '(deny file-mounT)';
  }],
  ['one hex digit of one script', (d) => {
    const file = Object.keys(d.scripts).find((f) => f.endsWith('bash-guard.sh')), sha = d.scripts[file];
    assert.match(sha, /^[0-9a-f]{64}$/, 'ENTER: the sha of bash-guard.sh');
    d.scripts[file] = (sha[0] === '0' ? '1' : '0') + sha.slice(1);
  }],
];
test('sandbox-verify bind: each change of the launch changes the fingerprint', () => {
  const was = fingerprintOf(tracked());
  assert.match(was, /^[0-9a-f]{64}$/);
  assert.strictEqual(fingerprintOf(tracked()), was);
  assert.strictEqual(CHANGES.length, 11);
  const seen = new Set([was]);
  for (const [name, change] of CHANGES) {
    const copy = tracked(), whole = tracked();
    change(copy[0]);
    assert.ok(!seen.has(fingerprintOf(copy)), name);
    seen.add(fingerprintOf(copy));
    assert.strictEqual(startProblem({ described: whole[0], launched: copy[0], headSha: 'a', startSha: 'a' }), 'refused: what would be launched is not what the fingerprint describes', name);
  }
});

test('sandbox-verify bind: a start is refused when the executable or the launch differs', () => {
  const one = { name: 'x', cli: ['a'] }, launched = { name: 'x', cli: ['a'] };
  const changed = 'refused: the executable changed during the run', other = 'refused: what would be launched is not what the fingerprint describes';
  assert.strictEqual(startProblem({ described: one, launched, headSha: 'a', startSha: 'a' }), null);
  assert.strictEqual(startProblem({ described: one, launched, headSha: 'a', startSha: 'b' }), changed);
  assert.strictEqual(startProblem({ described: one, launched, headSha: undefined, startSha: undefined }), changed);
  assert.strictEqual(startProblem({ described: undefined, launched, headSha: 'a', startSha: 'a' }), other);
  assert.strictEqual(startProblem({ described: one, launched: { ...launched, cli: ['b'] }, headSha: 'a', startSha: 'a' }), other);
});

test('sandbox-verify bind: the spawn is the described launch and nothing beside it', () => {
  const env = { HOME: '/made-up-home', LANG: 'C', PATH: '/made-up-path', USER: 'someone' };
  const launch = { cwd: '/w', outer: ['/outer', '-f', 'p'], cli: ['/cli', '--one'], envNames: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'HOME', 'LANG', 'PATH'], envSet: { HOME: '/scratch-home', ANTHROPIC_BASE_URL: 'http://127.0.0.1:23456', ANTHROPIC_API_KEY: 'fake' } };
  const at = { env, realHome: '/made-up-home' };
  assert.deepStrictEqual(spawnOf(launch, at), {
    command: '/outer', args: ['-f', 'p', '/cli', '--one'], cwd: '/w',
    env: { ANTHROPIC_API_KEY: FAKE, ANTHROPIC_BASE_URL: 'http://127.0.0.1:23456', HOME: '/scratch-home', LANG: 'C', PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin` },
  });
  const bare = spawnOf({ ...launch, outer: null }, at);
  assert.deepStrictEqual([bare.command, ...bare.args], ['/cli', '--one']);
  assert.throws(() => spawnOf({ ...launch, envSet: { ...launch.envSet, HOME: '/made-up-home/x' } }, at), /^Error: refused: the real home is in HOME$/);
  assert.throws(() => spawnOf({ ...launch, envNames: [...launch.envNames, 'OTHER'] }, at), /^Error: refused: a name that is not on the list is set: OTHER$/);
});

const PRODUCT = ['cli-hooks.js', 'clodex-paths.js', 'credential-sandbox.js', 'exec-seat-wrap.js'];
function requiresOf(root) {
  const folder = path.join(root, 'sandbox-verify');
  const files = [path.join(root, 'sandbox-verify.js'), ...fs.readdirSync(folder).filter((f) => f.endsWith('.js')).map((f) => path.join(folder, f))];
  const out = { files: files.length, inside: 0, product: new Set(), bad: [] };
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const m of source.matchAll(/\brequire\b\(?|\bcreateRequire\b|\bimport\s*\(/g)) {
      const from = source.slice(m.index), after = from.slice(m[0].length);
      if (from.startsWith('require.main === module')) continue;
      if (m[0] !== 'require(') { out.bad.push(`${path.basename(file)}: ${from.split('\n', 1)[0]}`); continue; }
      const literal = /^'([^'\n]+)'\)/.exec(after), product = /^path\.join\(repo, '([^'\n]+)'\)\)/.exec(after);
      if (literal && builtinModules.includes(literal[1].replace(/^node:/, ''))) continue;
      const target = literal && literal[1].startsWith('./') && path.resolve(path.dirname(file), literal[1]);
      if (target && path.dirname(target) === folder && fs.existsSync(target)) { out.inside++; continue; }
      if (product && path.basename(file) === 'rig.js' && PRODUCT.includes(product[1])) { out.product.add(product[1]); continue; }
      out.bad.push(`${path.basename(file)}: ${after.split('\n', 1)[0]}`);
    }
  }
  return out;
}
test('sandbox-verify bind: the harness loads node built-ins, its own folder and four product modules', () => {
  const real = requiresOf(SCRIPTS);
  assert.ok(real.files > 10 && real.inside > 10, 'ENTER: the entry and the folder are read');
  assert.deepStrictEqual([...real.product].sort(), PRODUCT);
  assert.deepStrictEqual(real.bad, []);
  for (const [file, text] of [
    ['sandbox-verify/plan.js', "'electron'"],
    ['sandbox-verify/plan.js', "'../../engine.js'"],
    ['sandbox-verify/plan.js', "path.join(repo, 'cli-hooks.js')"],
    ['sandbox-verify/plan.js', "path.join(path.resolve(__dirname, '..', '..'), 'engine.js')"],
    ['sandbox-verify/rig.js', "path.join(repo, 'engine.js')"],
    ['sandbox-verify/rig.js', 'name'],
    ['sandbox-verify.js', "'./run-tests.js'"],
  ]) {
    const root = copyOfScripts();
    assert.deepStrictEqual(requiresOf(root).bad, [], 'ENTER: the copy is clean');
    fs.appendFileSync(path.join(root, file), `\nrequire(${text});\n`);
    assert.deepStrictEqual(requiresOf(root).bad, [`${path.basename(file)}: ${text});`]);
  }
  for (const [text, bad] of [
    ["require('module').createRequire(__filename)('../../engine.js');", "plan.js: createRequire(__filename)('../../engine.js');"],
    ["import('../../engine.js');", "plan.js: import('../../engine.js');"],
    ["const load = require; load('../../engine.js');", "plan.js: require; load('../../engine.js');"],
  ]) {
    const root = copyOfScripts();
    assert.deepStrictEqual(requiresOf(root).bad, [], 'ENTER: the copy is clean');
    fs.appendFileSync(path.join(root, 'sandbox-verify', 'plan.js'), `\n${text}\n`);
    assert.deepStrictEqual(requiresOf(root).bad, [bad]);
  }
});

test('sandbox-verify bind: harnessHash refuses what is neither a file nor a folder', () => {
  for (const [rel, target] of [
    ['sandbox-verify/linked.js', 'run.js'],
    ['sandbox-verify/fixtures/linked.json', 'core-B.json'],
    ['sandbox-verify/linked-folder', 'fixtures'],
    ['sandbox-verify/dangling', 'nowhere'],
  ]) {
    const root = copyOfScripts();
    assert.strictEqual(harnessHash(root), harnessHash(), 'ENTER: the copy hashes like the original');
    fs.symlinkSync(target, path.join(root, rel));
    assert.throws(() => harnessHash(root), { message: `neither a regular file nor a folder: ${rel}` });
  }
  for (const top of ['sandbox-verify.js', 'sandbox-verify']) {
    const root = copyOfScripts();
    fs.renameSync(path.join(root, top), path.join(root, 'moved'));
    fs.symlinkSync('moved', path.join(root, top));
    assert.throws(() => harnessHash(root), { message: `neither a regular file nor a folder: ${top}` });
  }
});

test('sandbox-verify bind: --out below scripts/ is refused, also through a link', () => {
  const tmp = mkTmpRoot('clx-sbbind-'), inside = '--out is inside scripts/, which the harness hash reads';
  fs.symlinkSync(SCRIPTS, path.join(tmp, 'link'));
  const asked = parse(['run', '--out', path.join(SCRIPTS, 'x')]);
  assert.deepStrictEqual(asked, { yes: false, out: path.join(SCRIPTS, 'x') });
  for (const out of [asked.out, SCRIPTS, path.join(SCRIPTS, 'sandbox-verify', 'a', 'b'), path.join(tmp, 'link', 'x')]) assert.strictEqual(outProblem(out), inside, path.relative(SCRIPTS, out));
  assert.strictEqual(outProblem(path.join(tmp, 'new')), null);
  assert.strictEqual(outProblem(SCRIPTS + '-beside'), null);
  assert.strictEqual(outProblem(path.join(SCRIPTS, '..', '..scripts')), null);
  assert.strictEqual(outProblem(tmp), '--out is not an empty folder');
});

test('sandbox-verify bind: describe prints the tracked description and takes no flag', mac, () => {
  const entry = (...args) => spawnSync(process.execPath, [ENTRY, ...args], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL', maxBuffer: 1 << 25, env: scratchNodeEnv({ PATH: process.env.PATH, TMPDIR: os.tmpdir(), HOME: '/made-up-home' }) });
  const r = entry('describe');
  assert.deepStrictEqual({ status: r.status, err: r.stderr }, { status: 0, err: '' });
  assert.strictEqual(r.stdout, JSON.stringify(tracked(), null, 2) + '\n', REGENERATE);
  const no = entry('describe', '--out');
  assert.deepStrictEqual({ status: no.status, out: no.stdout }, { status: 2, out: '' });
});
