'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { spawnText } = require('./lib/run-ahead');
const { seatWrapFor, seatProfile, splitGlob, ancestorFilters, SEAT_WRAP_ENV, SANDBOX_EXEC, SANDBOX_SKIP_REASON, EXEC_SECRET_ENV } = require('../exec-seat-wrap');
const { buildCredentialSandbox } = require('../credential-sandbox');
const { validateExecDef } = require('../exec-schema');
const { withoutHostCredentials } = require('../env-scopes');

const ROOT = path.join(__dirname, '..');
const MONITOR = path.join(ROOT, 'scripts', 'clodex-monitor.js');
const RUN_TESTS = path.join(ROOT, 'scripts', 'clodex-run-tests.js');
const DEFS = ['clodex-monitor', 'clodex-run-tests'].map((n) => path.join(ROOT, 'resources', 'library', 'exec', `${n}.json`));
const DARWIN = process.platform === 'darwin';
const darwinOnly = { skip: DARWIN ? false : 'sandbox-exec is macOS only' };
const SECRET = 'AKIA-FAKE-T3148-SECRET';
const TOKEN = 'TOKEN-T3148';
const SANDBOX_APPLY_RE = /sandbox_apply: Operation not permitted/;
const NESTED = DARWIN && spawnSync(SANDBOX_EXEC, ['-p', '(version 1)(allow default)(deny file-read* (literal "/nonexistent-t3148"))', '/usr/bin/true'], { timeout: 20000, killSignal: 'SIGKILL' }).status !== 0;

function fakeHome() {
  const home = mkTmpRoot('t3148-home-');
  fs.mkdirSync(path.join(home, '.aws'), { recursive: true });
  fs.writeFileSync(path.join(home, '.aws', 'credentials'), `${SECRET}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'plain.txt'), 'PLAIN-OK\n');
  const registry = path.join(home, '.clodex');
  fs.mkdirSync(path.join(registry, 'sessions', 'a'), { recursive: true });
  fs.writeFileSync(path.join(registry, 'sessions', 'a', 'client-token'), `${TOKEN}\n`);
  return { home, registry, cred: path.join(home, '.aws', 'credentials'), token: path.join(registry, 'sessions', 'a', 'client-token') };
}

function wrapFor(fx, workRoot = null) {
  return seatWrapFor({ guard: buildCredentialSandbox({ registryDir: fx.registry, list: ['~/.aws'], home: fx.home, workRoot, platform: 'darwin' }), home: fx.home, platform: 'darwin', dataDir: fx.registry });
}

function under(wrap, argv, env = process.env) {
  const full = wrap ? [...wrap.argv, ...argv] : argv;
  const r = spawnSync(full[0], full.slice(1), { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL', env });
  return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status };
}

test('seatWrapFor: no wrapper off macOS or where the guard carries no sandbox; the env names are the guard\'s denied variables plus the exec secrets', () => {
  const fx = fakeHome();
  try {
    const guard = buildCredentialSandbox({ registryDir: fx.registry, list: ['~/.aws'], home: fx.home });
    assert.strictEqual(seatWrapFor({ guard, home: fx.home, platform: 'linux' }), null);
    assert.strictEqual(seatWrapFor({ guard: buildCredentialSandbox({ registryDir: fx.registry, list: ['~/.aws'], home: fx.home, inBox: true }), home: fx.home, platform: 'darwin', dataDir: fx.registry }), null);
    const w = seatWrapFor({ guard, home: fx.home, platform: 'darwin', dataDir: fx.registry });
    assert.deepStrictEqual([w.argv[0], w.argv[1], w.argv.length, w.env], [SANDBOX_EXEC, '-p', 3, ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED']]);
    assert.deepStrictEqual(seatWrapFor({ guard: buildCredentialSandbox({ registryDir: fx.registry, list: [], home: fx.home }), home: fx.home, platform: 'darwin', dataDir: fx.registry }).env, EXEC_SECRET_ENV);
    assert.deepStrictEqual(w.argv[2].split('\n').slice(0, 2), ['(version 1)', '(allow default)']);
    assert.strictEqual(SEAT_WRAP_ENV, 'CLODEX_SEAT_WRAP');
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

test('seatWrapFor: the guard of a role with no protect list gives no wrapper', () => {
  const guard = { deny: [], ask: [], sandbox: null };
  const built = [undefined, null, guard].map((g) => seatWrapFor({ guard: g, home: '/h', platform: 'darwin', dataDir: '/h/.clodex' }));
  assert.deepStrictEqual(built, [null, null, null]);
});

test('splitGlob: the fixed part and the pattern below it, a pattern that climbs out of its fixed part split again where it lands', () => {
  const rows = [
    ['no ..', '/a/b/k*.json', '/h', '', { fixed: '/a/b', rest: 'k*.json' }],
    ['a .. that undoes the wildcard', '/a/*/../b', '/h', '', { fixed: '/a', rest: 'b' }],
    ['one level above the fixed part, to a plain path', '/a/b/*/../../c', '/h', '', { fixed: '/a/c', rest: '' }],
    ['one level above the fixed part, to a second wildcard', '/a/b/*/../../c/k*', '/h', '', { fixed: '/a/c', rest: 'k*' }],
    ['above the root', '/a/*/../../..', '/h', '', { fixed: '/', rest: '' }],
    ['above a host folder whose parent is really named u[z]', '/u[z]/h/*/../../o/k*', '/u[z]/h', '/u[z]/h', { fixed: '/u[z]/o', rest: 'k*' }],
    ['a name that only begins with two dots', '/a/..n.tmp.*', '/h', '', { fixed: '/a', rest: '..n.tmp.*' }],
  ];
  for (const [what, p, home, head, expected] of rows) assert.deepStrictEqual(splitGlob(p, home, head), expected, what);
});

test('seatProfile: a literal path gets literal+subpath at both its given and real spelling, a glob becomes an anchored raw regex', () => {
  const dir = mkTmpRoot('t3148-prof-');
  try {
    fs.mkdirSync(path.join(dir, 'real'));
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'));
    const p = seatProfile({ denyRead: [path.join(dir, 'link', 'f.txt'), path.join(dir, 'link', 's*', 'k.json')], denyWrite: ['~/.zshrc', '/h/deep/**/k[12].pem'], dataDir: '/h/data', home: '/h', fsImpl: fs }).split('\n');
    const real = fs.realpathSync(path.join(dir, 'real'));
    assert.deepStrictEqual([p.length, [...p.slice(0, 3), p[4]].join('\n')], [8, [
      '(version 1)',
      '(allow default)',
      `(deny file-read* (literal "${path.join(dir, 'link', 'f.txt')}") (subpath "${path.join(dir, 'link', 'f.txt')}") (literal "${real}/f.txt") (subpath "${real}/f.txt")`
        + ` (regex #"^${path.join(dir, 'link').replace(/[.]/g, '\\.')}/s[^/]*/k\\.json(/.*)?$") (regex #"^${real.replace(/[.]/g, '\\.')}/s[^/]*/k\\.json(/.*)?$"))`,
      '(deny file-write* (literal "/h/.zshrc") (subpath "/h/.zshrc") (regex #"^/h/deep/.*/k[12]\\.pem(/.*)?$"))',
    ].join('\n')]);
    assert.strictEqual(p[5], p[2].replace('(deny file-read* ', '(deny file-write-unlink '), 'every read-denied path takes the same filters in the unlink rule');
    assert.strictEqual(p[7], '(deny file-mount)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the wrapper denies the listed file and a registry glob through an unresolved tmp path, allows an unlisted one, and refuses a write into the data dir', darwinOnly, () => {
  const fx = fakeHome();
  try {
    const w = wrapFor(fx);
    assert.strictEqual(under(null, ['cat', fx.cred]).out, SECRET, 'ENTER: unwrapped, the file reads');
    const denied = under(w, ['cat', fx.cred]);
    assert.strictEqual(denied.out, '', denied.err);
    if (NESTED) {
      assert.deepStrictEqual([denied.code, SANDBOX_APPLY_RE.test(denied.err)], [71, true], `inside a sandbox the wrapper fails closed: ${denied.err}`);
      return;
    }
    assert.strictEqual(denied.code, 1, denied.err);
    assert.match(denied.err, /Operation not permitted/);
    assert.strictEqual(under(w, ['cat', fx.token]).out, '', 'sessions/*/client-token is a glob rule');
    assert.strictEqual(under(w, ['cat', path.join(fx.home, 'plain.txt')]).out, 'PLAIN-OK');
    assert.notStrictEqual(under(w, ['/bin/sh', '-c', `echo x > ${fx.registry}/sessions/a/new.txt`]).code, 0, 'the data dir is write-denied');
    assert.strictEqual(fs.existsSync(path.join(fx.registry, 'sessions', 'a', 'new.txt')), false);
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

test('the seat profile lets a run append to and rotate suite-runs-seat.jsonl in the work folder and refuses an append to one below projects and to logs/suite-runs.jsonl', darwinOnly, (t) => {
  if (NESTED) { t.skip(SANDBOX_SKIP_REASON); return; }
  const fx = fakeHome();
  try {
    const work = path.join(fx.home, '.clodex-work');
    for (const d of [path.join(fx.registry, 'logs'), path.join(fx.registry, 'projects'), work]) fs.mkdirSync(d);
    const seat = path.join(work, 'suite-runs-seat.jsonl');
    const append = (wrap, file) => under(wrap, ['/bin/sh', '-c', `echo row >> ${file}`]);
    const w = wrapFor(fx, work);
    for (const closed of [path.join(fx.registry, 'logs', 'suite-runs.jsonl'), path.join(fx.registry, 'projects', 'suite-runs-seat.jsonl')]) {
      assert.strictEqual(append(null, closed).code, 0, 'ENTER: unwrapped, the ledger in the data folder takes a row');
      const denied = append(w, closed);
      assert.notStrictEqual(denied.code, 0);
      assert.match(denied.err, /Operation not permitted/);
      assert.strictEqual(fs.readFileSync(closed, 'utf8'), 'row\n');
    }
    const open = append(w, seat);
    assert.strictEqual(open.code, 0, open.err);
    assert.strictEqual(fs.readFileSync(seat, 'utf8'), 'row\n');
    const rotated = under(w, ['/bin/mv', seat, `${seat}.1`]);
    assert.strictEqual(rotated.code, 0, rotated.err);
    assert.strictEqual(fs.readFileSync(`${seat}.1`, 'utf8'), 'row\n');
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

function linkFs({ links = {}, real = {} }) {
  const pick = (map) => (p) => { if (Object.hasOwn(map, p)) return map[p]; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  return { readlinkSync: pick(links), realpathSync: pick(real) };
}

test('seatProfile: the whole text of one fixture whose data folder is a link, in rule order', () => {
  const fsImpl = linkFs({ links: { '/h/.clodex': '/store/data' }, real: { '/h': '/h', '/h/.clodex': '/store/data' } });
  const p = seatProfile({ denyRead: ['/h/.clodex/teams/*/sandbox.json', '~/.aws'], denyWrite: ['~/.config/git'], dataDir: '/h/.clodex', home: '/h', fsImpl });
  assert.strictEqual(p, [
    '(version 1)',
    '(allow default)',
    '(deny file-read* (regex #"^/h/\\.clodex/teams/[^/]*/sandbox\\.json(/.*)?$") (regex #"^/store/data/teams/[^/]*/sandbox\\.json(/.*)?$") (literal "/h/.aws") (subpath "/h/.aws"))',
    '(deny file-write* (literal "/h/.clodex") (subpath "/h/.clodex") (literal "/store/data") (subpath "/store/data"))',
    '(deny file-write* (literal "/h/.config/git") (subpath "/h/.config/git"))',
    '(deny file-write-unlink (regex #"^/h/\\.clodex/teams/[^/]*/sandbox\\.json(/.*)?$") (regex #"^/store/data/teams/[^/]*/sandbox\\.json(/.*)?$") (literal "/h/.aws") (subpath "/h/.aws"))',
    '(deny file-write-unlink file-write-create (literal "/h") (literal "/h/.clodex") (literal "/store") (literal "/store/data") (literal "/store/data/teams") (regex #"^/store/data/teams/[^/]*$") (literal "/h/.config"))',
    '(deny file-mount)',
  ].join('\n'));
});

const ruleLines = (profile, op) => profile.split('\n').filter((l) => l.startsWith(`(deny ${op} `));
const HELD = 'file-write-unlink file-write-create';

test('seatProfile: a real folder name with [, * or ? is quoted literally, and only what a list entry wrote stays a pattern', () => {
  const rows = [
    { what: 'a home named h[x]', home: '/u/h[x]', data: '/u/h[x]/.clodex', asPattern: '/h[x]', present: [
      ['file-write*', '(literal "/u/h[x]/.zshrc") (subpath "/u/h[x]/.zshrc")'],
      ['file-read*', '(literal "/u/h[x]/.clodex/cli/contexts.json") (subpath "/u/h[x]/.clodex/cli/contexts.json")'],
      ['file-read*', '(regex #"^/u/h\\[x\\]/\\.clodex/teams/[^/]*/sandbox\\.json(/.*)?$")'],
      ['file-write-unlink', '(regex #"^/u/h\\[x\\]/\\.clodex/teams/[^/]*/sandbox\\.json(/.*)?$")'],
      [HELD, '(literal "/u/h[x]")'], [HELD, '(regex #"^/u/h\\[x\\]/\\.clodex/teams/[^/]*$")'],
    ] },
    { what: 'a data folder below [x]', data: '/d/[x]/data', asPattern: '/[x]', present: [
      ['file-read*', '(literal "/d/[x]/data/cli/contexts.json") (subpath "/d/[x]/data/cli/contexts.json")'],
      ['file-write-unlink', '(literal "/d/[x]/data/boxes") (subpath "/d/[x]/data/boxes")'],
      ['file-read*', '(regex #"^/d/\\[x\\]/data/sessions/[^/]*/seat\\.json(/.*)?$")'],
      ['file-write*', '(literal "/d/[x]/data/operator-clients.json") (subpath "/d/[x]/data/operator-clients.json")'],
      [HELD, '(literal "/d/[x]")'], [HELD, '(literal "/d/[x]/data")'],
    ] },
    { what: 'a data folder that is a link to a folder below a*b', data: '/d/l', asPattern: 'a[^/]*b', fsImpl: linkFs({ links: { '/d/l': '/s/a*b' }, real: { '/d/l': '/s/a*b' } }), present: [
      ['file-read*', '(literal "/s/a*b/cli/contexts.json") (subpath "/s/a*b/cli/contexts.json")'],
      ['file-read*', '(regex #"^/s/a\\*b/teams/[^/]*/sandbox\\.json(/.*)?$")'],
      [HELD, '(regex #"^/s/a\\*b/teams/[^/]*$")'],
    ] },
    { what: 'a user data folder below q?', userDataPath: '/v/q?/C', asPattern: 'q[^/]', present: [
      ['file-read*', '(literal "/v/q?/C/remote.env") (subpath "/v/q?/C/remote.env")'],
      ['file-read*', '(regex #"^/v/q\\?/C/sandbox[^/]*/tokens/[^/]*(/.*)?$")'],
      ['file-write*', '(literal "/v/q?/C") (subpath "/v/q?/C")'], [HELD, '(literal "/v/q?")'],
    ] },
    { what: 'a cwd below a*b', cwd: '/w/a*b/repo', asPattern: 'a[^/]*b', present: [
      ['file-write*', '(literal "/w/a*b/repo/.git/config") (subpath "/w/a*b/repo/.git/config")'],
      ['file-write*', '(literal "/w/a*b/repo/.claude") (subpath "/w/a*b/repo/.claude")'],
      [HELD, '(literal "/w/a*b") (literal "/w/a*b/repo")'],
    ] },
    { what: 'a cwd below q?', cwd: '/w/q?/repo', asPattern: 'q[^/]', present: [
      ['file-write*', '(literal "/w/q?/repo/.git/config") (subpath "/w/q?/repo/.git/config")'],
      [HELD, '(literal "/w/q?") (literal "/w/q?/repo")'],
    ] },
    { what: 'a CODEX_HOME named c[o]', codexHome: '/w/c[o]', asPattern: 'c[o]', present: [['file-write*', '(literal "/w/c[o]") (subpath "/w/c[o]")']] },
    { what: 'a list entry with a glob below a home named h[x]', home: '/u/h[x]', list: ['~/k*/s[12].pem'], asPattern: '/h[x]', present: [
      ['file-read*', '(regex #"^/u/h\\[x\\]/k[^/]*/s[12]\\.pem(/.*)?$")'],
      ['file-write*', '(regex #"^/u/h\\[x\\]/k[^/]*/s[12]\\.pem(/.*)?$")'],
      ['file-write-unlink', '(regex #"^/u/h\\[x\\]/k[^/]*/s[12]\\.pem(/.*)?$")'],
      [HELD, '(regex #"^/u/h\\[x\\]/k[^/]*$")'],
    ] },
    { what: 'an absolute list entry that starts with the cwd a*b is read both ways', cwd: '/w/a*b', list: ['/w/a*b/s?'], present: [
      ['file-read*', '(regex #"^/w/a[^/]*b/s[^/](/.*)?$") (regex #"^/w/a\\*b/s[^/](/.*)?$")'],
      ['file-write*', '(literal "/w/a*b/.git/config") (subpath "/w/a*b/.git/config")'],
    ] },
    { what: 'a list entry spelled like no host folder stays a pattern', list: ['/w/a*b'], present: [
      ['file-read*', '(regex #"^/w/a[^/]*b(/.*)?$")'], ['file-write-unlink', '(regex #"^/w/a[^/]*b(/.*)?$")'],
    ] },
    { what: 'a plain read-denied path with no write rule', present: [
      ['file-write-unlink', '(literal "/h/.config/clodex/tokens") (subpath "/h/.config/clodex/tokens")'],
    ] },
  ];
  for (const { what, home = '/h', data = '/h/.clodex', list = [], present, asPattern, fsImpl = linkFs({}), ...rest } of rows) {
    const guard = buildCredentialSandbox({ registryDir: data, list, home, fsImpl, ...rest });
    const profile = seatWrapFor({ guard, home, platform: 'darwin', dataDir: data, fsImpl }).argv[2];
    for (const [op, fragment] of present) {
      const lines = ruleLines(profile, op).filter((l) => op === HELD || !l.startsWith(`(deny ${HELD} `));
      assert.ok(lines.length && lines.some((l) => l.includes(fragment)), `ENTER: ${what}: ${op} has ${fragment}\n${lines.join('\n')}`);
    }
    assert.strictEqual(profile.split('\n').filter((l) => l === '(deny file-mount)').length, 1, what);
    if (asPattern) assert.deepStrictEqual((profile.match(/\(regex #"[^"]*"\)/g) || []).filter((r) => r.includes(asPattern)), [], `${what}: no pattern names this folder`);
  }
});

test('seatProfile: names read from disk are quoted literally: a data entry, a plugin link target and the main repository of a linked worktree', () => {
  const root = fs.realpathSync(mkTmpRoot('t3548-'));
  try {
    const data = path.join(root, 'data');
    const gitDir = path.join(root, 'm[m]', 'repo', '.git');
    const cwd = path.join(root, 'wt');
    for (const d of [path.join(data, 'e[e]'), path.join(data, 'plugins'), path.join(root, 'p*p'), path.join(gitDir, 'worktrees', 'wt'), cwd]) fs.mkdirSync(d, { recursive: true });
    fs.symlinkSync(path.join(root, 'p*p'), path.join(data, 'plugins', 'one'));
    fs.writeFileSync(path.join(gitDir, 'worktrees', 'wt', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(cwd, '.git'), `gitdir: ${path.join(gitDir, 'worktrees', 'wt')}\n`);
    const guard = buildCredentialSandbox({ registryDir: data, list: [], home: '/h', cwd });
    const profile = seatWrapFor({ guard, home: '/h', platform: 'darwin', dataDir: data }).argv[2];
    for (const tail of ['data/e[e]', 'p*p', 'm[m]/repo/.git/config', 'm[m]/repo/.git/clodex', 'm[m]/repo/.git/worktrees/wt/config']) {
      assert.ok(ruleLines(profile, 'file-write*').some((l) => l.includes(`(literal "${root}/${tail}") (subpath "${root}/${tail}")`)), `ENTER: ${tail}`);
    }
    assert.ok(ruleLines(profile, HELD)[0].includes(`(literal "${root}/m[m]")`));
    assert.deepStrictEqual((profile.match(/\(regex #"[^"]*"\)/g) || []).filter((r) => /e\[e\]|p\[\^\/\]\*p|m\[m\]/.test(r)), [], 'no pattern names these folders');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('seatProfile: the profile takes the clodex folder of the common git folder from the guard\'s write denies, and has no rule for one below a linked tree\'s own git folder', () => {
  const root = fs.realpathSync(mkTmpRoot('t3552-'));
  try {
    const data = path.join(root, 'data');
    const git = path.join(root, 'main', '.git');
    const cwd = path.join(root, 'wt');
    mkdirs(path.join(data, 'projects'), path.join(git, 'worktrees', 'wt'), cwd);
    fs.writeFileSync(path.join(git, 'worktrees', 'wt', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(cwd, '.git'), `gitdir: ${path.join(git, 'worktrees', 'wt')}\n`);
    const guard = buildCredentialSandbox({ registryDir: data, list: [], home: '/h', cwd });
    const { denyRead, denyWrite } = guard.sandbox.filesystem;
    const built = (list) => seatProfile({ denyRead, denyWrite: list, dataDir: data, home: '/h', literalHeads: guard.literalHeads });
    const profile = seatWrapFor({ guard, home: '/h', platform: 'darwin', dataDir: data }).argv[2];
    const row = ` (literal "${git}/clodex") (subpath "${git}/clodex")`;
    assert.deepStrictEqual(ruleLines(profile, 'file-write*').map((l) => l.split(row).length - 1), [0, 1]);
    assert.strictEqual(profile, built(denyWrite));
    assert.strictEqual(profile.replace(row, ''), built(denyWrite.filter((p) => p !== `${git}/clodex`)), 'the row is the whole difference');
    assert.strictEqual(profile.includes(`${git}/worktrees/wt/clodex`), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('buildCredentialSandbox tells the wrapper the host-supplied part of every denied path, and only the wrapper sees it', () => {
  const args = { registryDir: '/d/[x]/data', list: ['~/.aws', '/abs/k*'], home: '/h', cwd: '/w/a*b', userDataPath: '/ud', codexHome: '/c', clodentHomes: ['/cl'], fsImpl: linkFs({}) };
  const guard = buildCredentialSandbox(args);
  const { denyRead, denyWrite } = guard.sandbox.filesystem;
  assert.ok(denyRead.length > 20 && denyWrite.length > 20, 'ENTER: both lists are filled');
  assert.deepStrictEqual([...denyRead, ...denyWrite].filter((p) => !guard.literalHeads.has(p)), []);
  assert.deepStrictEqual(['/d/[x]/data/teams/*/sandbox.json', '/w/a*b/.git/config', '~/.aws', '/abs/k*'].map((p) => guard.literalHeads.get(p)),
    [['/d/[x]/data'], ['/w/a*b/.git/config'], ['/h'], ['']]);
  assert.deepStrictEqual([Object.keys(guard).sort(), Object.keys(guard.sandbox).sort()], [['ask', 'deny', 'literalHeads', 'sandbox'], ['allowUnsandboxedCommands', 'credentials', 'enabled', 'filesystem']]);
  assert.deepStrictEqual(Object.keys(buildCredentialSandbox({ ...args, inBox: true })).sort(), ['ask', 'deny', 'sandbox']);
});

test('ancestorFilters: every folder and link passed through on the way to a protected path, each at its resolved parent, never the path itself', () => {
  const at = (p, links) => ancestorFilters(p, '/h', linkFs({ links }));
  const rows = [
    ['a plain path', '~/.config/git', {}, ['(literal "/h")', '(literal "/h/.config")']],
    ['a relative link in the middle', '/h/l/x/f', { '/h/l': '../s/t' }, ['(literal "/h")', '(literal "/h/l")', '(literal "/s")', '(literal "/s/t")', '(literal "/s/t/x")']],
    ['a link as the last name', '/h/f', { '/h/f': '/dots/f' }, ['(literal "/h")', '(literal "/h/f")', '(literal "/dots")']],
    ['an absent tail behind a link', '/h/l/gone/deeper/f', { '/h/l': '/s' }, ['(literal "/h")', '(literal "/h/l")', '(literal "/s")', '(literal "/s/gone")', '(literal "/s/gone/deeper")']],
    ['a glob', '~/l/s*.json', { '/h/l': '/s/t' }, ['(literal "/h")', '(literal "/h/l")', '(literal "/s")', '(literal "/s/t")']],
    ['a glob with wildcard folders before further segments', '/u/l/sandbox*/tokens/*', { '/u/l': '/s.d' }, ['(literal "/u")', '(literal "/u/l")', '(literal "/s.d")', '(regex #"^/s\\.d/sandbox[^/]*$")', '(regex #"^/s\\.d/sandbox[^/]*/tokens$")']],
    ['a link loop ends', '/h/a/f', { '/h/a': '/h/a' }, ['(literal "/h")', '(literal "/h/a")'], true],
  ];
  for (const [what, p, links, expected, dedupe] of rows) {
    const got = at(p, links);
    assert.deepStrictEqual(dedupe ? [...new Set(got)] : got, expected, what);
  }
});

test('seatProfile: with nothing listed the data folder is still denied whole and the folders above it held, wherever a projects link leads', () => {
  for (const target of ['/ext/pp', '.', '/h/.clodex', '..', '/h', '/']) {
    const profile = seatProfile({ dataDir: '/h/.clodex', home: '/h', fsImpl: linkFs({ links: { '/h/.clodex/projects': target } }) });
    assert.strictEqual(profile, [
      '(version 1)',
      '(allow default)',
      '(deny file-write* (literal "/h/.clodex") (subpath "/h/.clodex"))',
      '(deny file-write-unlink file-write-create (literal "/h"))',
      '(deny file-mount)',
    ].join('\n'), target);
  }
});

test('seatProfile: with no folder above any protected path, the profile has no create and unlink deny', () => {
  const profile = seatProfile({ dataDir: '/h', home: '/h', fsImpl: linkFs({}) });
  assert.strictEqual(profile, [
    '(version 1)',
    '(allow default)',
    '(deny file-write* (literal "/h") (subpath "/h"))',
    '(deny file-mount)',
  ].join('\n'));
});

test('the built profile holds no allow line that names the data folder or anything below it', () => {
  const rows = [
    ['a plain data folder', linkFs({}), '(literal "/h/.clodex") (subpath "/h/.clodex")'],
    ['a data folder that is a link', linkFs({ links: { '/h/.clodex': '/store/data' }, real: { '/h/.clodex': '/store/data' } }), '(literal "/store/data") (subpath "/store/data")'],
    ['a projects folder that is a link', linkFs({ links: { '/h/.clodex/projects': '/ext/pp' }, real: { '/h/.clodex/projects': '/ext/pp' } }), '(literal "/h/.clodex") (subpath "/h/.clodex")'],
  ];
  for (const [what, fsImpl, denied] of rows) {
    for (const workRoot of ['/h/.clodex-work', null]) {
      const lines = apartWrap({ home: '/h', data: '/h/.clodex' }, workRoot, fsImpl).argv[2].split('\n');
      assert.ok(lines.some((l) => l.startsWith('(deny file-write* ') && l.includes(denied)), `ENTER: ${what}: the data folder is denied`);
      assert.deepStrictEqual(lines.filter((l) => l.includes('(allow')), ['(allow default)'], what);
    }
  }
});

test('a wrapper asked for without a data folder is an error, and building one makes nothing in the data folder', () => {
  const fx = fakeHome();
  try {
    const guard = buildCredentialSandbox({ registryDir: fx.registry, list: ['~/.aws'], home: fx.home });
    for (const dataDir of [undefined, null, '', 'data']) {
      assert.throws(() => seatWrapFor({ guard, home: fx.home, platform: 'darwin', dataDir }), /no absolute data folder given/, String(dataDir));
      assert.throws(() => seatProfile({ home: fx.home, dataDir }), /no absolute data folder given/, String(dataDir));
    }
    const profile = seatWrapFor({ guard, home: fx.home, platform: 'darwin', dataDir: fx.registry }).argv[2];
    assert.ok(profile.split('\n')[3].startsWith(`(deny file-write* (literal "${fx.registry}") (subpath "${fx.registry}")`), profile.split('\n')[3]);
    assert.deepStrictEqual(fs.readdirSync(fx.registry), ['sessions']);
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

const sq = (p) => `'${p}'`;
const has = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const isLink = (p) => has(p) && fs.lstatSync(p).isSymbolicLink();
const read = (p) => fs.readFileSync(p, 'utf8');
const put = (...ps) => { for (const p of ps) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x\n'); } };
const mkdirs = (...ps) => { for (const p of ps) fs.mkdirSync(p, { recursive: true }); };

function realFixture() {
  const root = fs.realpathSync(mkTmpRoot('t3541-'));
  const home = path.join(root, 'home');
  const data = path.join(home, '.clodex');
  mkdirs(home);
  return { root, home, data, projects: path.join(data, 'projects'), work: path.join(home, 'work'), other: path.join(root, 'other') };
}

function fullWrap({ home, data }, cwd = null, userDataPath = path.join(home, 'Library', 'Application Support', 'Clodex')) {
  const guard = buildCredentialSandbox({ registryDir: data, list: ['~/.aws', '~/.config/gh'], home, cwd, userDataPath });
  return seatWrapFor({ guard, home, platform: 'darwin', dataDir: data });
}

const GIT_ENV = {
  PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'seat-a', GIT_AUTHOR_EMAIL: 'seat-a@x', GIT_COMMITTER_NAME: 'seat-a', GIT_COMMITTER_EMAIL: 'seat-a@x',
};

function shIn(wrap, root, line, cwd = root) {
  const argv = [...(wrap ? wrap.argv : []), '/bin/sh', '-c', line];
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL', cwd, env: { ...GIT_ENV, HOME: path.join(root, 'home'), TMPDIR: root } });
  return { code: r.status, err: r.stderr.trim(), out: r.stdout.trim() };
}

function gitRepo(root, dir, worktree) {
  put(path.join(dir, 'f.txt'));
  const lines = ['git init -q -b main', 'git add .', 'git commit -qm a', ...(worktree ? [`git worktree add -q -b wt ${sq(worktree)}`] : [])];
  const r = shIn(null, root, lines.join(' && '), dir);
  assert.strictEqual(r.code, 0, `ENTER: the repo was made: ${r.err}`);
}

function skipNested(t, wrap) {
  if (!NESTED) return false;
  const r = under(wrap, ['/usr/bin/true']);
  assert.deepStrictEqual([r.code, SANDBOX_APPLY_RE.test(r.err)], [71, true], `inside a sandbox the profile still compiles and the wrapper fails closed: ${r.err}`);
  t.skip(SANDBOX_SKIP_REASON);
  return true;
}

function refused(wrap, root, { line, see, before, after, undo }) {
  assert.deepStrictEqual(see(), before, `ENTER: the start state of ${line}`);
  const r = shIn(wrap, root, line);
  assert.notStrictEqual(r.code, 0, `refused under the wrapper: ${line}`);
  assert.match(r.err, /Operation not permitted/, line);
  assert.deepStrictEqual(see(), before, `nothing on disk changed: ${line}`);
  const plain = shIn(null, root, line);
  assert.deepStrictEqual([plain.code, see()], [0, after], `CONTROL: without the wrapper it works: ${line}: ${plain.err}`);
  undo();
}

function works(wrap, root, line, see, expected) {
  const r = shIn(wrap, root, line);
  assert.deepStrictEqual([r.code, see()], [0, expected], `works under the wrapper: ${line}: ${r.err}`);
}

function unreadable(wrap, root, p) {
  const line = `/bin/cat ${sq(p)}`;
  const plain = shIn(null, root, line);
  assert.deepStrictEqual([plain.code, plain.out], [0, 'x'], `CONTROL: without the wrapper it reads: ${p}: ${plain.err}`);
  const r = shIn(wrap, root, line);
  assert.deepStrictEqual([r.code, r.out, /Operation not permitted/.test(r.err)], [1, '', true], `the read is refused under the wrapper: ${p}: ${r.err}`);
}

const move = (a, b) => ({ line: `/bin/mv ${sq(a)} ${sq(b)}`, see: () => [has(a), has(b)], before: [true, false], after: [false, true], undo: () => fs.renameSync(b, a) });
const make = (line, p) => ({ line, see: () => has(p), before: false, after: true, undo: () => fs.rmSync(p, { recursive: true }) });
const append = (p) => ({ line: `echo y >> ${sq(p)}`, see: () => read(p), before: 'x\n', after: 'x\ny\n', undo: () => fs.writeFileSync(p, 'x\n') });
const relink = (link, to, was) => ({
  line: `/bin/rm ${sq(link)} && /bin/ln -s ${sq(to)} ${sq(link)}`, see: () => fs.readlinkSync(link), before: was, after: to,
  undo: () => { fs.unlinkSync(link); fs.symlinkSync(was, link); },
});
const cleanup = (fx) => fs.rmSync(fx.root, { recursive: true, force: true });

test('the wrapper refuses every rename of a folder above a protected path, while a new name beside it works', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const { root, home, data, work } = fx;
    const repo = path.join(work, 'repo');
    const wt = path.join(work, 'wt');
    put(path.join(home, '.config', 'git', 'config'), path.join(home, 'Library', 'LaunchAgents', 'a.plist'), path.join(home, 'src', 'plugin-x', 'p.js'));
    mkdirs(fx.projects, path.join(data, 'plugins'));
    fs.symlinkSync(path.join(home, 'src', 'plugin-x'), path.join(data, 'plugins', 'plugin-x'));
    gitRepo(root, repo, wt);
    const wrap = fullWrap(fx, wt);
    if (skipNested(t, wrap)) return;
    const rows = [
      [wrap, path.join(home, '.config'), path.join(home, 'moved')],
      [wrap, path.join(home, 'Library'), path.join(home, 'moved')],
      [fullWrap(fx, repo), path.join(repo, '.git'), path.join(repo, 'moved')],
      [fullWrap(fx, repo), repo, path.join(work, 'moved')],
      [wrap, path.join(repo, '.git'), path.join(repo, 'moved')],
      [wrap, repo, path.join(work, 'moved')],
      [wrap, wt, path.join(work, 'moved')],
      [wrap, path.join(home, 'src'), path.join(home, 'moved')],
      [wrap, path.join(home, 'src', 'plugin-x'), path.join(home, 'src', 'moved')],
      [wrap, data, path.join(home, 'moved')],
      [wrap, home, path.join(root, 'moved')],
    ];
    for (const [w, from, to] of rows) {
      refused(w, root, move(from, to));
      const beside = path.join(path.dirname(from), 'beside');
      works(w, root, `/bin/mkdir ${sq(beside)}`, () => has(beside), true);
      works(w, root, `/bin/mv ${sq(beside)} ${sq(to)}`, () => [has(beside), has(to)], [false, true]);
      fs.rmdirSync(to);
    }
  } finally { cleanup(fx); }
});

test('the wrapper closes the data folder, projects included: new names, a name made after the build, every write below projects, and projects moved, linked or replaced are refused', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const { root, home, data, projects, work, other } = fx;
    const n = path.join(data, 'n');
    put(path.join(data, 'library', 'a.json'), path.join(projects, 'p1', 'f'), path.join(projects, 'p1', 'd', 'g'), path.join(other, 'f'));
    mkdirs(work);
    const wrap = fullWrap(fx);
    if (skipNested(t, wrap)) return;
    put(path.join(data, 'accounts', 'h'));
    const accounts = path.join(data, 'accounts');
    const swap = (away) => ({
      line: `/bin/mv ${sq(projects)} ${sq(away)} && /bin/ln -s ${sq(other)} ${sq(projects)}`, see: () => [isLink(projects), has(away)], before: [false, false], after: [true, true],
      undo: () => { fs.unlinkSync(projects); fs.renameSync(away, projects); },
    });
    const p = (...s) => path.join(projects, ...s);
    const rows = [
      make(`echo x > ${sq(n)}`, n), make(`/bin/mkdir ${sq(n)}`, n), make(`/bin/ln -s ${sq(other)} ${sq(n)}`, n),
      move(other, n), move(path.join(projects, 'p1'), n),
      make(`echo x > ${sq(path.join(accounts, 'n'))}`, path.join(accounts, 'n')),
      { line: `/bin/rm ${sq(path.join(accounts, 'h'))}`, see: () => has(path.join(accounts, 'h')), before: true, after: false, undo: () => put(path.join(accounts, 'h')) },
      move(accounts, path.join(data, 'm')), move(data, path.join(home, 'm')),
      swap(path.join(data, 'm')), move(projects, path.join(work, 'm')),
      append(path.join(data, 'library', 'a.json')),
      make(`echo x > ${sq(p('n'))}`, p('n')), make(`/bin/mkdir ${sq(p('n'))}`, p('n')), make(`/bin/ln -s ${sq(work)} ${sq(p('n'))}`, p('n')),
      append(p('p1', 'f')), move(p('p1'), p('p2')), move(other, p('n')),
      { line: `/bin/rm ${sq(p('p1', 'd', 'g'))}`, see: () => has(p('p1', 'd', 'g')), before: true, after: false, undo: () => put(p('p1', 'd', 'g')) },
    ];
    for (const row of rows) refused(wrap, root, row);
    works(wrap, root, `echo x > ${sq(path.join(home, 'n'))}`, () => has(path.join(home, 'n')), true);

    fs.rmSync(projects, { recursive: true });
    mkdirs(projects);
    refused(wrap, root, {
      line: `/bin/rmdir ${sq(projects)} && /bin/ln -s ${sq(other)} ${sq(projects)}`, see: () => isLink(projects), before: false, after: true,
      undo: () => { fs.unlinkSync(projects); fs.mkdirSync(projects); },
    });
  } finally { cleanup(fx); }
});

test('with the cwd inside projects every write in its repository is refused: .git/config, .claude and a plain file', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const repo = path.join(fx.projects, 'p1', 'repo');
    gitRepo(fx.root, repo);
    const config = path.join(repo, '.git', 'config');
    fs.writeFileSync(config, 'x\n');
    const wrap = fullWrap(fx, repo);
    if (skipNested(t, wrap)) return;
    refused(wrap, fx.root, append(config));
    refused(wrap, fx.root, make(`/bin/mkdir ${sq(path.join(repo, '.claude'))}`, path.join(repo, '.claude')));
    refused(wrap, fx.root, move(path.join(repo, '.git'), path.join(fx.projects, 'p1', 'm')));
    refused(wrap, fx.root, move(path.join(fx.projects, 'p1'), path.join(fx.projects, 'm')));
    refused(wrap, fx.root, append(path.join(repo, 'f.txt')));
  } finally { cleanup(fx); }
});

test('the wrapper holds when the home folder is reached through a link, and when the temp folder is named in its configured form', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const { root } = fx;
    const link = path.join(root, 'hl');
    const real = path.join(root, 'real', 'home');
    put(path.join(real, '.config', 'git', 'f'), path.join(root, 'elsewhere', '.config', 'git', 'f'));
    mkdirs(path.join(real, '.clodex', 'projects'));
    fs.symlinkSync(real, link);
    const wrap = fullWrap({ home: link, data: path.join(link, '.clodex') });
    const configured = root.replace(/^\/private(?=\/(?:var|tmp)\/)/, '');
    assert.notStrictEqual(configured, root, 'ENTER: the temp folder has a configured spelling that differs from its resolved one');
    const tmpHome = path.join(configured, 'home');
    put(path.join(tmpHome, '.config', 'git', 'f'));
    const tmpWrap = fullWrap({ home: tmpHome, data: path.join(tmpHome, '.clodex') });
    if (skipNested(t, wrap)) return;
    refused(wrap, root, move(path.join(link, '.config'), path.join(link, 'm')));
    refused(wrap, root, move(path.join(real, '.config'), path.join(real, 'm')));
    refused(wrap, root, relink(link, path.join(root, 'elsewhere'), real));
    refused(wrap, root, move(real, path.join(root, 'real', 'm')));
    refused(wrap, root, move(path.join(root, 'real'), path.join(root, 'm')));
    works(wrap, root, `echo x > ${sq(path.join(link, 'new'))}`, () => has(path.join(real, 'new')), true);

    for (const base of [configured, root]) {
      refused(tmpWrap, root, move(path.join(base, 'home', '.config'), path.join(base, 'home', 'm')));
      refused(tmpWrap, root, append(path.join(base, 'home', '.config', 'git', 'f')));
    }
    works(tmpWrap, root, `echo x > ${sq(path.join(tmpHome, 'new'))}`, () => has(path.join(tmpHome, 'new')), true);
  } finally { cleanup(fx); }
});

test('the wrapper holds when the data folder is a link, when an older link leads into it, and when projects itself is a link', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const { root, home, data, projects, other } = fx;
    const store = path.join(root, 'store');
    const real = path.join(store, 'data');
    const alias = path.join(home, 'alias');
    put(path.join(real, 'library', 'a.json'), path.join(other, 'f'));
    mkdirs(path.join(real, 'projects'));
    fs.symlinkSync(real, data);
    fs.symlinkSync(data, alias);
    const wrap = fullWrap(fx);
    if (skipNested(t, wrap)) return;
    for (const base of [data, real, alias]) {
      const n = path.join(base, 'n');
      refused(wrap, root, make(`echo x > ${sq(n)}`, n));
      refused(wrap, root, append(path.join(base, 'library', 'a.json')));
      refused(wrap, root, make(`echo x > ${sq(path.join(base, 'projects', 'n'))}`, path.join(base, 'projects', 'n')));
    }
    refused(wrap, root, relink(data, other, real));
    refused(wrap, root, move(store, path.join(root, 'm')));

    const ext = path.join(root, 'ext', 'pp');
    mkdirs(ext);
    fs.rmdirSync(projects);
    fs.symlinkSync(ext, projects);
    const linked = apartWrap(fx, path.join(home, '.clodex-work'));
    for (const dir of [projects, ext]) refused(linked, root, make(`echo x > ${sq(path.join(dir, 'n'))}`, path.join(dir, 'n')));
    refused(linked, root, relink(projects, other, ext));
    refused(linked, root, move(ext, path.join(root, 'ext', 'm')));
    refused(linked, root, move(path.join(root, 'ext'), path.join(root, 'm')));
  } finally { cleanup(fx); }
});

test('the wrapper holds the folder a wildcard matches: a box folder of a user data folder that contains the data folder cannot be moved out of its read deny', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const userData = path.join(fx.home, 'ud');
    const box = path.join(userData, 'sandbox1');
    const token = path.join(box, 'tokens', 't');
    put(token);
    const wrap = fullWrap({ home: fx.home, data: path.join(userData, 'reg') }, null, userData);
    if (skipNested(t, wrap)) return;
    assert.strictEqual(shIn(wrap, fx.root, `/bin/cat ${sq(token)}`).out, '');
    assert.strictEqual(shIn(null, fx.root, `/bin/cat ${sq(token)}`).out, 'x', 'CONTROL: the token reads without the wrapper');
    refused(wrap, fx.root, move(box, path.join(userData, 'm')));
    refused(wrap, fx.root, move(path.join(box, 'tokens'), path.join(box, 'm')));
    works(wrap, fx.root, `echo x > ${sq(path.join(box, 'n'))} && /bin/mkdir ${sq(path.join(userData, 'beside'))}`, () => [has(path.join(box, 'n')), has(path.join(userData, 'beside'))], [true, true]);
  } finally { cleanup(fx); }
});

test('git add, commit, checkout -b, stash and stash pop exit 0 under the wrapper in a linked worktree', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const wt = path.join(fx.work, 'wt');
    put(path.join(fx.home, '.config', 'git', 'config'));
    gitRepo(fx.root, path.join(fx.work, 'repo'), wt);
    const wrap = fullWrap(fx, wt);
    if (skipNested(t, wrap)) return;
    put(path.join(wt, 'new.txt'));
    const git = (args) => { const r = shIn(wrap, fx.root, `git ${args}`, wt); assert.strictEqual(r.code, 0, `git ${args}: ${r.err}`); return r.out; };
    git('add new.txt');
    git('commit -qm b');
    git('checkout -q -b topic');
    fs.appendFileSync(path.join(wt, 'f.txt'), 'y\n');
    git('stash');
    assert.strictEqual(read(path.join(wt, 'f.txt')), 'x\n');
    git('stash pop');
    assert.strictEqual(read(path.join(wt, 'f.txt')), 'x\ny\n');
    assert.deepStrictEqual([git('branch --show-current'), git('log --format=%s')], ['topic', 'b\na']);
    const head = path.join(fx.work, 'repo', '.git');
    refused(wrap, fx.root, move(head, path.join(fx.work, 'repo', 'm')));
  } finally { cleanup(fx); }
});

test('the wrapper refuses every write and create below clodex in the common git folder, absent or present, while git add and commit work in the linked worktree and in the primary checkout', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const repo = path.join(fx.work, 'repo');
    const wt = path.join(fx.work, 'wt');
    const own = path.join(repo, '.git', 'clodex');
    const hold = path.join(own, 'merge-holds', 'a.json');
    gitRepo(fx.root, repo, wt);
    for (const [cwd, tag] of [[wt, 'one'], [repo, 'two']]) {
      const wrap = fullWrap(fx, cwd);
      if (skipNested(t, wrap)) return;
      refused(wrap, fx.root, make(`/bin/mkdir ${sq(own)}`, own));
      put(hold);
      refused(wrap, fx.root, append(hold));
      refused(wrap, fx.root, make(`echo x > ${sq(path.join(own, 'merge-holds', 'b.json'))}`, path.join(own, 'merge-holds', 'b.json')));
      refused(wrap, fx.root, make(`/bin/mkdir ${sq(path.join(own, 'merge-candidates'))}`, path.join(own, 'merge-candidates')));
      refused(wrap, fx.root, move(hold, path.join(repo, 'taken.json')));
      refused(wrap, fx.root, move(own, path.join(repo, '.git', 'moved')));
      for (const tree of [wt, repo]) {
        put(path.join(tree, `${tag}.txt`));
        const line = `cd ${sq(tree)} && git add ${tag}.txt && git commit -qm ${tag}`;
        works(wrap, fx.root, line, () => shIn(null, fx.root, 'git log -1 --format=%s', tree).out, tag);
      }
      fs.rmSync(own, { recursive: true });
    }
  } finally { cleanup(fx); }
});

test('projects absent: building the wrapper does not make it, and the wrapped child can make neither it nor a folder beside it', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    mkdirs(fx.data);
    const wrap = fullWrap(fx);
    assert.strictEqual(has(fx.projects), false);
    if (skipNested(t, wrap)) return;
    refused(wrap, fx.root, make(`/bin/mkdir ${sq(fx.projects)}`, fx.projects));
    refused(wrap, fx.root, make(`/bin/mkdir ${sq(path.join(fx.data, 'd'))}`, path.join(fx.data, 'd')));
  } finally { cleanup(fx); }
});

const apartWrap = ({ home, data }, workRoot, fsImpl = fs) => seatWrapFor({
  guard: buildCredentialSandbox({ registryDir: data, list: ['~/.aws'], home, workRoot, platform: 'darwin', fsImpl }), home, platform: 'darwin', dataDir: data, fsImpl,
});

test('seatProfile: the data folder\'s own deny is the first write rule, and with the work root apart the listed denies name it too and hold the work root', () => {
  const lines = (workRoot) => apartWrap({ home: '/h', data: '/h/.clodex' }, workRoot, linkFs({})).argv[2].split('\n');
  const whole = '(literal "/h/.clodex") (subpath "/h/.clodex")';
  const lock = '(literal "/h/.clodex-work/.lock") (subpath "/h/.clodex-work/.lock")';
  const shape = (ls) => ls.filter((l) => / file-write\*/.test(l)).map((l) => [l.slice(0, 18), l.includes(whole), l.includes(lock)]);
  assert.deepStrictEqual(shape(lines('/h/.clodex-work')), [
    ['(deny file-write* ', true, false], ['(deny file-write* ', true, true],
  ]);
  assert.deepStrictEqual(shape(lines(null)), [
    ['(deny file-write* ', true, false], ['(deny file-write* ', false, false],
  ]);
  const held = lines('/h/.clodex-work').filter((l) => l.startsWith(`(deny ${HELD} `));
  assert.deepStrictEqual([held.length, held[0].includes('(literal "/h/.clodex-work")')], [1, true]);
});

test('the wrapper with the work root apart: writes below projects and new names in the data folder are refused, writes in the work folder and reads of an old task folder are not, and the work folder and its parent stay in place', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const { root, home, data, projects } = fx;
    const above = path.join(root, 'apart');
    const work = path.join(above, 'work');
    const old = path.join(projects, 'p-1', 'tasks', 't1');
    const now = path.join(work, 'p-1', 'tasks', 't1');
    put(path.join(old, 'NOTES.md'), path.join(projects, 'p-1', 'tickets.json'));
    mkdirs(now);
    const wrap = apartWrap(fx, work);
    if (skipNested(t, wrap)) return;
    const rows = [
      make(`echo x > ${sq(path.join(old, 'n'))}`, path.join(old, 'n')),
      append(path.join(old, 'NOTES.md')),
      append(path.join(projects, 'p-1', 'tickets.json')),
      make(`/bin/mkdir ${sq(path.join(projects, 'p-2'))}`, path.join(projects, 'p-2')),
      make(`/bin/mkdir ${sq(path.join(data, 'n'))}`, path.join(data, 'n')),
      move(projects, path.join(home, 'moved')),
      move(work, path.join(home, 'moved')),
      move(above, path.join(root, 'moved')),
      make(`echo x > ${sq(path.join(work, '.lock'))}`, path.join(work, '.lock')),
    ];
    for (const row of rows) refused(wrap, root, row);
    works(wrap, root, `echo x > ${sq(path.join(now, 'n'))} && /bin/mkdir ${sq(path.join(work, 'p-2'))}`, () => [read(path.join(now, 'n')), has(path.join(work, 'p-2'))], ['x\n', true]);
    const seen = shIn(wrap, root, `/bin/cat ${sq(path.join(old, 'NOTES.md'))}`);
    assert.deepStrictEqual([seen.code, seen.out], [0, 'x'], `the old task folder reads: ${seen.err}`);
  } finally { cleanup(fx); }
});

test('the wrapper with the work root apart: a projects folder that is a link is closed at its target too', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    mkdirs(fx.data, fx.other);
    fs.symlinkSync(fx.other, fx.projects);
    const wrap = apartWrap(fx, path.join(fx.home, '.clodex-work'));
    if (skipNested(t, wrap)) return;
    for (const dir of [fx.projects, fx.other]) refused(wrap, fx.root, make(`echo x > ${sq(path.join(dir, 'n'))}`, path.join(dir, 'n')));
  } finally { cleanup(fx); }
});

test('a path that is only read-protected can be neither renamed nor emptied by a move, while an unlisted folder beside it can', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const { root, home } = fx;
    const tokens = path.join(home, '.config', 'clodex', 'tokens');
    const dropIns = path.join(home, '.config', 'systemd', 'user', 'clodex.service.d');
    const list = buildCredentialSandbox({ registryDir: fx.data, list: [], home }).sandbox.filesystem;
    assert.deepStrictEqual([tokens, dropIns].map((p) => [list.denyRead.includes(p), list.denyWrite.includes(p)]), [[true, false], [true, false]], 'ENTER: read-protected, with no write rule');
    put(path.join(tokens, 'f'), path.join(dropIns, 'f'));
    const wrap = fullWrap(fx);
    if (skipNested(t, wrap)) return;
    for (const dir of [tokens, dropIns]) {
      const file = path.join(dir, 'f');
      const beside = path.join(path.dirname(dir), 'beside');
      unreadable(wrap, root, file);
      refused(wrap, root, move(dir, path.join(path.dirname(dir), 'm')));
      refused(wrap, root, move(file, path.join(home, 'm')));
      mkdirs(beside);
      works(wrap, root, `/bin/mv ${sq(beside)} ${sq(`${beside}2`)}`, () => [has(beside), has(`${beside}2`)], [false, true]);
    }
  } finally { cleanup(fx); }
});

test('the wrapper holds when the folder above the data folder and the one above the cwd are really named [x], a*b or q?', darwinOnly, (t) => {
  const fx = realFixture();
  try {
    const { root, home } = fx;
    const rigs = [['[x]', 'x'], ['a*b', 'azb'], ['q?', 'qz']].map(([name, lookalike]) => {
      const aboveData = path.join(root, 'd', name);
      const aboveCwd = path.join(root, 'w', name);
      const data = path.join(aboveData, 'data');
      const cwd = path.join(aboveCwd, 'repo');
      put(path.join(data, 'cli', 'contexts.json'), path.join(data, 'teams', 't', 'sandbox.json'), path.join(cwd, '.git', 'config'), path.join(root, 'd', lookalike, 'f'));
      mkdirs(path.join(data, 'projects'));
      return { aboveData, aboveCwd, data, cwd, lookalike: path.join(root, 'd', lookalike), wrap: fullWrap({ home, data }, cwd) };
    });
    if (skipNested(t, rigs[0].wrap)) return;
    for (const { aboveData, aboveCwd, data, cwd, lookalike, wrap } of rigs) {
      refused(wrap, root, move(aboveData, path.join(root, 'd', 'm')));
      refused(wrap, root, move(aboveCwd, path.join(root, 'w', 'm')));
      refused(wrap, root, append(path.join(cwd, '.git', 'config')));
      refused(wrap, root, move(cwd, path.join(aboveCwd, 'm')));
      unreadable(wrap, root, path.join(data, 'cli', 'contexts.json'));
      unreadable(wrap, root, path.join(data, 'teams', 't', 'sandbox.json'));
      const n = path.join(data, 'projects', 'n');
      refused(wrap, root, make(`echo x > ${sq(n)}`, n));
      works(wrap, root, `/bin/mv ${sq(lookalike)} ${sq(`${lookalike}2`)}`, () => [has(lookalike), has(`${lookalike}2`)], [false, true]);
    }
  } finally { cleanup(fx); }
});

async function monitorRun(fx, command, extraEnv) {
  const sock = path.join(fx.home, 'a.sock');
  fs.mkdirSync(path.join(fx.registry, 'run', 'a'), { recursive: true });
  fs.writeFileSync(path.join(fx.registry, 'run', 'a', 'agent.json'), JSON.stringify({ socket: sock }));
  const frames = [];
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => { buf += d; });
    c.on('end', () => {
      const f = JSON.parse(buf);
      frames.push(f);
      if (/^\[[^\]]*\] target /.test(f.body)) resolveDone();
    });
  });
  await new Promise((resolve) => server.listen(sock, resolve));
  const deadline = setTimeout(() => rejectDone(new Error(`no "target …" frame within 20 s; frames so far: ${JSON.stringify(frames.map((f) => f.body))}`)), 20000);
  try {
    const env = { ...process.env, CLODEX_HOME: fx.registry, CLODEX_SEAT: 'a', CLODEX_AGENT_CRED: 'sekrit', CLODEX_CLIENT_TOKEN: TOKEN, AWS_SECRET_ACCESS_KEY: 'HOST-AWS-KEY', ...extraEnv };
    const launcher = await spawnText(process.execPath, [MONITOR], { input: JSON.stringify({ action: 'start', agent: 'a', command, timeout_ms: 20000 }), env, timeout: 20000 });
    assert.strictEqual(launcher.status, 0, `ENTER: the launcher must start the watcher: ${launcher.stderr}`);
    await done;
    return frames;
  } finally {
    clearTimeout(deadline);
    server.close();
  }
}

const monitorCommand = (fx) => `cat ${fx.cred}; echo wrap=\${CLODEX_SEAT_WRAP:-unset} aws=\${AWS_SECRET_ACCESS_KEY:-unset} token=\${CLODEX_CLIENT_TOKEN:-unset} cred=\${CLODEX_AGENT_CRED:-unset}; cat ${path.join(fx.home, 'plain.txt')}`;

test('clodex-monitor: a sandboxed seat\'s command cannot read the listed file, sees neither the wrapper nor the denied variables, and the watcher still signs its frames', darwinOnly, async () => {
  const fx = fakeHome();
  try {
    const frames = await monitorRun(fx, monitorCommand(fx), { [SEAT_WRAP_ENV]: JSON.stringify(wrapFor(fx)) });
    const bodies = frames.map((f) => f.body).join('\n');
    assert.strictEqual(bodies.includes(SECRET), false, bodies);
    assert.deepStrictEqual([...new Set(frames.map((f) => f.cred))], ['sekrit'], 'the watcher read its cred file outside the wrapper');
    if (NESTED) {
      assert.match(bodies, /target exited \(code 71\)/, `inside a sandbox the wrapped command fails closed:\n${bodies}`);
      assert.match(bodies, SANDBOX_APPLY_RE);
      assert.strictEqual(bodies.includes('PLAIN-OK'), false, bodies);
      return;
    }
    assert.ok(bodies.includes('PLAIN-OK'), `ENTER: the command ran and its output reached the socket:\n${bodies}`);
    assert.match(bodies, /wrap=unset aws=unset token=unset cred=unset/);
    assert.match(bodies, /target exited \(code 0\)/);
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

test('clodex-monitor: the same command from an unsandboxed seat reads the file and the client token', darwinOnly, async () => {
  const fx = fakeHome();
  try {
    const frames = await monitorRun(fx, monitorCommand(fx), {});
    const bodies = frames.map((f) => f.body).join('\n');
    assert.ok(bodies.includes(SECRET), bodies);
    assert.match(bodies, new RegExp(`wrap=unset aws=HOST-AWS-KEY token=${TOKEN} cred=unset`));
  } finally { fs.rmSync(fx.home, { recursive: true, force: true }); }
});

const STUB_SEEN = (fx, file) => [
  "'use strict';",
  "const fs = require('fs');",
  'let cred;',
  `try { cred = fs.readFileSync(${JSON.stringify(fx.cred)}, 'utf8').trim(); } catch (e) { cred = 'ERR:' + e.code; }`,
  `fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ cred, wrap: process.env.CLODEX_SEAT_WRAP || null, aws: process.env.AWS_SECRET_ACCESS_KEY || null, token: process.env.CLODEX_CLIENT_TOKEN || null }));`,
];

function writeStubRunner(root, fx) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'run-tests.js'), [...STUB_SEEN(fx, path.join(root, 'stub-saw.json')), "console.log('TOTALS: 1 pass, 0 fail, 1 tests');"].join('\n'));
}

function writeStubBin(root, fx) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'clodex-run-tests.js'), [...STUB_SEEN(fx, path.join(root, 'stub-reexec.json')), 'process.exit(0);'].join('\n'));
}

async function runTestsRun(root, fx, extraEnv) {
  const env = { ...process.env, HOME: fx.home, CLODEX_HOME: fx.registry, CLODEX_CLIENT_TOKEN: TOKEN, AWS_SECRET_ACCESS_KEY: 'HOST-AWS-KEY', ...extraEnv };
  delete env.CLODEX_RUN_TESTS_REEXEC;
  delete env.CLODEX_SEAT;
  const res = await spawnText(process.execPath, [RUN_TESTS], { cwd: root, input: '{}', timeout: 60000, env });
  const lines = String(res.stderr || '').split('\n').filter((l) => l.trim());
  const read = (name) => { const p = path.join(root, name); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; };
  return { status: res.status, digest: lines[lines.length - 1] || '', saw: read('stub-saw.json'), reexec: read('stub-reexec.json') };
}

const seenDenied = { cred: 'ERR:EPERM', wrap: null, aws: null, token: null };
const seenOpen = { cred: SECRET, wrap: null, aws: 'HOST-AWS-KEY', token: TOKEN };

test('clodex-run-tests: a sandboxed seat\'s runner cannot read the listed file and sees neither the wrapper nor the denied variables', darwinOnly, async () => {
  const fx = fakeHome();
  const root = fs.realpathSync(mkTmpRoot('t3148-tree-'));
  try {
    writeStubRunner(root, fx);
    const r = await runTestsRun(root, fx, { [SEAT_WRAP_ENV]: JSON.stringify(wrapFor(fx)) });
    if (NESTED) {
      assert.deepStrictEqual([r.saw, SANDBOX_APPLY_RE.test(r.digest)], [null, true], `inside a sandbox the wrapped runner never starts: ${r.digest}`);
      return;
    }
    assert.ok(r.saw, `ENTER: the runner ran: ${r.digest}`);
    assert.match(r.digest, /1\/1 green/);
    assert.deepStrictEqual(r.saw, seenDenied);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fx.home, { recursive: true, force: true });
  }
});

test('clodex-run-tests: the same runner from an unsandboxed seat reads the file and the client token', darwinOnly, async () => {
  const fx = fakeHome();
  const root = fs.realpathSync(mkTmpRoot('t3148-tree-'));
  try {
    writeStubRunner(root, fx);
    const r = await runTestsRun(root, fx, {});
    assert.ok(r.saw, `ENTER: the runner ran: ${r.digest}`);
    assert.deepStrictEqual(r.saw, seenOpen);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fx.home, { recursive: true, force: true });
  }
});

test('clodex-run-tests: the tree\'s own differing scripts/clodex-run-tests.js is re-executed under the wrapper for a sandboxed seat, open for an unsandboxed one', darwinOnly, async () => {
  const fx = fakeHome();
  const root = fs.realpathSync(mkTmpRoot('t3148-tree-'));
  try {
    writeStubRunner(root, fx);
    writeStubBin(root, fx);
    const open = await runTestsRun(root, fx, {});
    assert.deepStrictEqual([open.status, open.saw, open.reexec], [0, null, seenOpen], `ENTER: the tree's bin ran instead of the runner: ${open.digest}`);
    fs.rmSync(path.join(root, 'stub-reexec.json'));
    const wrapped = await runTestsRun(root, fx, { [SEAT_WRAP_ENV]: JSON.stringify(wrapFor(fx)) });
    if (NESTED) {
      assert.deepStrictEqual([wrapped.reexec, wrapped.status], [null, 71], `inside a sandbox the wrapped re-exec never starts: ${wrapped.digest}`);
      return;
    }
    assert.deepStrictEqual([wrapped.status, wrapped.saw, wrapped.reexec], [0, null, seenDenied]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fx.home, { recursive: true, force: true });
  }
});

test('the stock clodex-monitor and clodex-run-tests defs declare runsSeatCode; the validator takes only a boolean', () => {
  for (const f of DEFS) {
    const def = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.strictEqual(def.runsSeatCode, true, path.basename(f));
    assert.deepStrictEqual(validateExecDef(def, path.basename(f, '.json')), { ok: true });
  }
  const base = { argv: ['/usr/bin/true'], schema: { type: 'object', properties: {} } };
  assert.deepStrictEqual(validateExecDef({ ...base, runsSeatCode: false }), { ok: true });
  assert.deepStrictEqual(validateExecDef({ ...base, runsSeatCode: 'true' }), { ok: false, error: 'runsSeatCode: must be a boolean' });
});

function mkManager({ protectCredentials = null, registryOf = (root) => root } = {}) {
  const { createSessionManager } = require('../session-manager');
  const { pathFor, runDirFor } = require('../clodex-paths');
  const { isFilenameToken, parseAndValidate } = require('../exec-schema');
  const root = mkTmpRoot('t3148-mgr-');
  const spawns = [];
  const quiet = { info() {}, warn() {}, error() {}, debug() {} };
  const execDir = path.join(root, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  const schema = { type: 'object', properties: {} };
  fs.writeFileSync(path.join(execDir, 'plain.json'), JSON.stringify({ argv: ['/usr/bin/true'], description: 'd', schema }));
  fs.writeFileSync(path.join(execDir, 'seatcode.json'), JSON.stringify({ argv: ['/usr/bin/true'], description: 'd', schema, runsSeatCode: true }));
  const os = tmpHomeOs();
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: registryOf(root),
    fs, path, pathFor, runDirFor, isFilenameToken, parseAndValidate,
    PENDING_DIR: path.join(root, 'pending'),
    MSG_DIR: path.join(root, 'messages'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    WIRE_SHADOW: true,
    getPersistence: () => ({
      list: () => [], get: () => ({ execCommands: ['plain', 'seatcode'], ...(protectCredentials ? { protectCredentials } : {}) }), upsert: () => {}, remove: () => {},
      setSessionId: () => {}, setStripLevel: () => {}, setLabel: () => {},
    }),
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
    getUserDataPath: () => root,
    resolveProxyBase: () => null,
    resolveTeam: () => null,
    gitWorktree: { currentBranch: async () => null },
    lastTranscriptWrite: () => null,
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { start() {} stop() {} },
    JsonlWatcher: class { start() {} stop() {} },
    pty: { spawn: () => ({ onData() {}, onExit() {}, write() {}, resize() {}, pid: 999, kill() {} }) },
    childProcess: { spawn: (cmd, args, opts) => { spawns.push({ argv: [cmd, ...args], env: opts.env, projects: fs.existsSync(path.join(root, 'projects')) }); throw new Error('stop'); } },
    os,
    stripLevelOf: () => 0,
    notifyOS: () => {},
    log: quiet,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  m._broadcast = () => {};
  m._injectText = () => {};
  return { m, spawns, root, home: os.homedir() };
}

const EXEC_ENV_NAMES = ['CLODEX_HOME', 'CLODEX_SEAT', 'CLODEX_NODE_LABEL', 'CLODEX_NODE', 'CLODEX_CTL', 'CLODEX_TEAM', 'CLODEX_TEAM_ROOT', 'CLODEX_SUITE_TEST_ROOTS', 'CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED', 'CLODEX_CTL_RUN_ID'];
const expectNames = () => [...new Set([...Object.keys(withoutHostCredentials(process.env)), ...EXEC_ENV_NAMES])].sort();

async function execSpawn(m, spawns, cmd) {
  const before = spawns.length;
  m._handleExecIntent({ name: 's', agentType: 'claude', workspaceId: 'ws', cwd: '/tmp' }, cmd, '{}');
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(spawns.length, before + 1, `ENTER: the dispatcher reached spawn for ${cmd}`);
  const s = spawns[spawns.length - 1];
  return { argv: s.argv, names: Object.keys(s.env).sort(), env: s.env };
}

test('exec dispatch: a def without runsSeatCode spawns the argv and env names it has today, sandboxed seat or not; a declaring def called by an unsandboxed seat is unchanged too', async () => {
  const sandboxed = mkManager({ protectCredentials: ['~/.aws'] });
  const open = mkManager();
  try {
    const plainSandboxed = await execSpawn(sandboxed.m, sandboxed.spawns, 'plain');
    assert.deepStrictEqual([plainSandboxed.argv, plainSandboxed.names], [['/usr/bin/true'], expectNames()]);
    const seatOpen = await execSpawn(open.m, open.spawns, 'seatcode');
    assert.deepStrictEqual([seatOpen.argv, seatOpen.names], [['/usr/bin/true'], expectNames()]);
  } finally {
    fs.rmSync(sandboxed.root, { recursive: true, force: true });
    fs.rmSync(open.root, { recursive: true, force: true });
  }
});

test('exec dispatch: a declaring def called by a sandboxed seat gets CLODEX_SEAT_WRAP built from the seat\'s registry and the injected home', darwinOnly, async () => {
  const sandboxed = mkManager({ protectCredentials: ['~/.aws'] });
  try {
    const seatSandboxed = await execSpawn(sandboxed.m, sandboxed.spawns, 'seatcode');
    assert.deepStrictEqual([seatSandboxed.argv, seatSandboxed.names], [['/usr/bin/true'], [...expectNames(), 'CLODEX_SEAT_WRAP'].sort()]);
    const wrap = JSON.parse(seatSandboxed.env.CLODEX_SEAT_WRAP);
    assert.deepStrictEqual([wrap.argv.slice(0, 2), wrap.env], [[SANDBOX_EXEC, '-p'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'CLODEX_CLIENT_TOKEN', 'CLODEX_AGENT_CRED']]);
    assert.ok(wrap.argv[2].includes(`(subpath "${path.join(sandboxed.root, 'library')}")`), 'the profile is built from the seat\'s registry');
    assert.ok(wrap.argv[2].includes(`(literal "${path.join(sandboxed.home, '.aws')}")`), 'the listed path is expanded against the injected home');
  } finally {
    fs.rmSync(sandboxed.root, { recursive: true, force: true });
    fs.rmSync(sandboxed.home, { recursive: true, force: true });
  }
});

test('exec dispatch: projects is not made for the declaring def; without an absolute data folder the command is refused and nothing is spawned', darwinOnly, async () => {
  const sandboxed = mkManager({ protectCredentials: ['~/.aws'] });
  const broken = mkManager({ protectCredentials: ['~/.aws'], registryOf: (root) => path.relative(process.cwd(), root) });
  try {
    const spawned = await execSpawn(sandboxed.m, sandboxed.spawns, 'seatcode');
    assert.deepStrictEqual([spawned.names.includes(SEAT_WRAP_ENV), sandboxed.spawns[0].projects], [true, false], 'the child got a wrapper and projects was absent when it was spawned');

    const seen = [];
    broken.m._broadcast = (channel, msg) => { if (channel === 'ipc-message') seen.push(msg); };
    await execSpawn(broken.m, broken.spawns, 'plain');
    seen.length = 0;
    broken.m._handleExecIntent({ name: 's', agentType: 'claude', workspaceId: 'ws', cwd: '/tmp' }, 'seatcode', '{}');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(seen, [{ type: 'exec', from: 's', to: 'seatcode', body: 'err: seat sandbox could not be built (no absolute data folder given)' }]);
    assert.strictEqual(broken.spawns.length, 1, 'only the plain def was spawned');
  } finally {
    for (const x of [sandboxed, broken]) for (const d of [x.root, x.home]) fs.rmSync(d, { recursive: true, force: true });
  }
});
