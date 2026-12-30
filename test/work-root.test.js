'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { createEngine, built } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { hostRoots, launchHeadless } = require('./helpers/host-launch');
const { createDesktopHostLock } = require('../desktop-host-lock');
const { projectDirFor, workDirFor, workRootFor } = require('../clodex-paths');
const { checkWorkRoot, prepareWorkRoot, workRootRefusal, resolveWorkRoot, isWorkRootRefusal } = require('../work-root');

const BUILT = [
  ['default', { dataDir: '/Users/a/.clodex' }, { root: '/Users/a/.clodex-work', split: true, source: 'default' }],
  ['default, a trailing separator', { dataDir: '/Users/a/.clodex/' }, { root: '/Users/a/.clodex-work', split: true, source: 'default' }],
  ['in a box', { dataDir: '/home/clodex/.clodex', inBox: true }, { root: '/home/clodex/.clodex/projects', split: false, source: 'box' }],
  ['override', { dataDir: '/Users/a/.clodex', override: '/work' }, { root: '/work/.clodex-082ffd3e', split: true, source: 'override' }],
  ['the same override, another data folder', { dataDir: '/Users/b/.clodex', override: '/work' }, { root: '/work/.clodex-f443f91a', split: true, source: 'override' }],
  ['override in a box', { dataDir: '/Users/a/.clodex', override: '/work', inBox: true }, { root: '/work/.clodex-082ffd3e', split: true, source: 'override' }],
  ['a relative override', { dataDir: '/Users/a/.clodex', override: 'work' }, { root: null, split: true, source: 'override', error: 'not-absolute' }],
  ['an empty override', { dataDir: '/Users/a/.clodex', override: '' }, { root: null, split: true, source: 'override', error: 'not-absolute' }],
];

for (const [label, args, expected] of BUILT) {
  test(`workRootFor: ${label}`, () => {
    assert.deepStrictEqual(workRootFor(args), expected);
  });
}

const PROJECTS = [
  ['/srv/proj', 'proj-6b9af143'],
  ['/srv/proj/', 'proj-6b9af143'],
  ['/srv/x/../proj', 'proj-6b9af143'],
  ['/w/api', 'api-6e379464'],
];

for (const [project, key] of PROJECTS) {
  test(`projectDirFor and workDirFor: one key for ${project}, one folder when the root is not split`, () => {
    assert.strictEqual(projectDirFor('/d', project), `/d/projects/${key}`);
    assert.strictEqual(workDirFor('/d-work', project), `/d-work/${key}`);
    assert.strictEqual(workDirFor(workRootFor({ dataDir: '/d', inBox: true }).root, project), `/d/projects/${key}`);
    assert.strictEqual(projectDirFor('rel', project), `rel/projects/${key}`);
  });
}

function checkFixture() {
  const top = fs.realpathSync(mkTmpRoot('work-root-'));
  const at = (...p) => path.join(top, ...p);
  for (const d of ['home/deep/Data/projects', 'home/settings/tokens', 'home/other/x', 'home/shut/teams/a', 'T']) fs.mkdirSync(at(d), { recursive: true });
  fs.writeFileSync(at('home/other/.host-home.lock'), '');
  fs.symlinkSync(at('home/deep/Data/projects'), at('home/link'));
  fs.symlinkSync(at('home/deep'), at('home/deep-link'));
  fs.symlinkSync(at('home/deep/Data/not-made'), at('home/dangling'));
  const check = (root, platform = 'linux') => checkWorkRoot({
    root, platform, dataDir: at('home/deep/Data'), userDataPath: at('home/settings'), home: at('home'), tmpDirs: [at('T')],
    protectedPaths: ['~/.ssh', at('home/shut/teams/*/box.json')],
  });
  return { at, check };
}

const CHECKED = [
  ['a clean sibling of the data folder', 'home/deep/Data-work', 'ok'],
  ['a folder inside a temporary folder', 'T/w', 'ok'],
  ['the data folder under another letter case, linux', 'home/deep/DATA/w', 'ok'],
  ['the data folder under another letter case, darwin', 'home/deep/DATA/w', 'inside-data', 'darwin'],
  ['the data folder', 'home/deep/Data', 'inside-data'],
  ['inside the data folder', 'home/deep/Data/projects/w', 'inside-data'],
  ['a link whose target lies inside the data folder', 'home/link/w', 'inside-data'],
  ['a link whose target does not exist yet', 'home/dangling', 'link'],
  ['below a link whose target does not exist yet', 'home/dangling/w', 'link'],
  ['above the data folder', 'home/deep', 'above-data'],
  ['above the data folder through a link', 'home/deep-link', 'above-data'],
  ['the user-data folder', 'home/settings', 'user-data'],
  ['inside the user-data folder', 'home/settings/w', 'user-data'],
  ['the home folder', 'home', 'home-or-root'],
  ['above the home folder', '.', 'home-or-root'],
  ['a temporary folder', 'T', 'home-or-root'],
  ['inside a protected folder written with a tilde', 'home/.ssh/w', 'protected-path'],
  ['above the fixed part of a protected glob', 'home/shut', 'protected-path'],
  ['inside the fixed part of a protected glob', 'home/shut/teams/w', 'protected-path'],
  ['a folder that holds a host lock file', 'home/other', 'other-instance'],
  ['a parent that holds a host lock file', 'home/other/x/w', 'other-instance'],
];

for (const [label, rel, expected, platform] of CHECKED) {
  test(`checkWorkRoot: ${label}`, () => {
    const { at, check } = checkFixture();
    assert.deepStrictEqual(check(at(rel), platform), expected === 'ok' ? { ok: true } : { ok: false, reason: expected });
  });
}

test('checkWorkRoot: the root of the disk and a path that is not absolute', () => {
  const { check } = checkFixture();
  assert.deepStrictEqual(check('/'), { ok: false, reason: 'home-or-root' });
  assert.deepStrictEqual(check('w'), { ok: false, reason: 'not-absolute' });
});

test('resolveWorkRoot: pattern characters in the name of the data folder are not read as a pattern', () => {
  const top = fs.realpathSync(mkTmpRoot('work-root-name-'));
  const at = (...p) => path.join(top, ...p);
  for (const d of ['home', 'ud', 'a[1]']) fs.mkdirSync(at(d));
  const args = { env: {}, dataDir: at('a[1]'), userDataPath: at('ud'), home: at('home'), inBox: false, seatFolderSplit: () => false };
  assert.deepStrictEqual(resolveWorkRoot(args).getWorkRoot(), { root: at('a[1]-work'), split: true, source: 'default', usable: true, reason: null });
  const shut = resolveWorkRoot({ ...args, env: { CODEX_HOME: at('a[1]-work', 'codex') } }).getWorkRoot();
  assert.deepStrictEqual([shut.usable, shut.reason], [false, 'protected-path'], 'ENTER: a protected path is still seen');
});

const modeOf = (p) => (fs.statSync(p).mode & 0o777).toString(8);
const dirWith = (mode) => (p) => { fs.mkdirSync(p); fs.chmodSync(p, mode); };
const failing = (name, code) => ({ ...fs, [name]: () => { throw Object.assign(new Error(code), { code }); } });

const PREPARED = [
  ['absent', () => {}, { ok: true }, '700'],
  ['0755 and owned', dirWith(0o755), { ok: true }, '755'],
  ['0775', dirWith(0o775), { reason: 'mode' }, '775'],
  ['0777', dirWith(0o777), { reason: 'mode' }, '777'],
  ['another owner', dirWith(0o700), { reason: 'owner' }, '700', { uid: process.getuid() + 1 }],
  ['a file', (p) => fs.writeFileSync(p, 'x', { mode: 0o600 }), { reason: 'not-directory' }, '600'],
  ['a link to a good folder', (p, at) => { fs.mkdirSync(at('home/good'), { mode: 0o700 }); fs.symlinkSync(at('home/good'), p); }, { reason: 'link' }, '700'],
  ['a dangling link', (p, at) => fs.symlinkSync(at('home/none'), p), { reason: 'link' }, null],
  ['a protected path', () => {}, { reason: 'protected-path' }, null, { protectedPaths: ['~/w/x'] }],
  ['a folder that cannot be made', () => {}, { reason: 'not-created' }, null, { fsImpl: failing('mkdirSync', 'EACCES') }],
  ['a folder that cannot be read', () => {}, { reason: 'not-read' }, null, { fsImpl: failing('lstatSync', 'EACCES') }],
];

for (const [label, make, expected, mode, over = {}] of PREPARED) {
  test(`prepareWorkRoot: ${label}`, () => {
    const { at } = checkFixture();
    const root = at('home/w');
    make(root, at);
    const seen = () => fs.readdirSync(at('home')).sort().map((n) => [n, fs.lstatSync(at('home', n)).mode]);
    const before = seen();
    const args = { root, dataDir: at('home/deep/Data'), userDataPath: at('home/settings'), home: at('home'), tmpDirs: [at('T')], ...over };
    assert.deepStrictEqual(prepareWorkRoot(args), { ...(expected.ok ? {} : { ok: false }), ...expected, root });
    assert.strictEqual(fs.existsSync(root) ? modeOf(root) : null, mode);
    assert.deepStrictEqual(seen().filter(([n]) => label !== 'absent' || n !== 'w'), before, 'nothing found is changed and nothing else is made');
    if (expected.ok) assert.deepStrictEqual(fs.readdirSync(root), []);
  });
}

test('prepareWorkRoot: a missing parent, and a parent that is a file, are refused and nothing is made', () => {
  const { at } = checkFixture();
  fs.writeFileSync(at('home/file'), '');
  for (const rel of ['home/none/w', 'home/file/w']) {
    const args = { root: at(rel), dataDir: at('home/deep/Data'), userDataPath: at('home/settings'), home: at('home'), tmpDirs: [at('T')] };
    assert.deepStrictEqual(prepareWorkRoot(args), { ok: false, reason: 'parent-missing', root: at(rel) });
  }
  assert.strictEqual(fs.existsSync(at('home/none')), false);
});

test('prepareWorkRoot: the overlap check runs again on what is there after the folder was made', () => {
  const { at } = checkFixture();
  const root = at('home/w');
  const mkdirSync = (p, o) => { fs.mkdirSync(p, o); fs.writeFileSync(path.join(p, '.host-home.lock'), ''); };
  const args = { root, dataDir: at('home/deep/Data'), userDataPath: at('home/settings'), home: at('home'), tmpDirs: [at('T')], fsImpl: { ...fs, mkdirSync } };
  assert.deepStrictEqual(prepareWorkRoot(args), { ok: false, reason: 'other-instance', root });
});

const ELSEWHERE = 'restart Clodex with CLODEX_WORK_ROOT set to a folder elsewhere.';
const SENTENCES = [
  ['not-absolute', 'The seat work folder /w is not an absolute path; restart Clodex with CLODEX_WORK_ROOT set to an absolute path.'],
  ['inside-data', `The seat work folder /w lies inside the Clodex data folder; ${ELSEWHERE}`],
  ['above-data', `The seat work folder /w holds the Clodex data folder; ${ELSEWHERE}`],
  ['user-data', `The seat work folder /w overlaps the folder that holds the Clodex settings; ${ELSEWHERE}`],
  ['home-or-root', `The seat work folder /w is or holds the home folder, a temporary folder or the root of the disk; ${ELSEWHERE}`],
  ['protected-path', `The seat work folder /w overlaps a file or folder that agents may not write; ${ELSEWHERE}`],
  ['other-instance', `The seat work folder /w lies inside a folder that another Clodex uses; ${ELSEWHERE}`],
  ['link', 'The seat work folder /w is a link, or is reached through a link that leads nowhere; put a real folder in place of the link.'],
  ['not-directory', 'The seat work folder /w is not a folder; move the file at that path away, and Clodex makes the folder itself.'],
  ['owner', 'The seat work folder /w belongs to another user; make the user who runs Clodex its owner.'],
  ['mode', 'The seat work folder /w can be written by its group or by others; remove write access for group and others.'],
  ['parent-missing', 'The seat work folder /w is to be made in a folder that does not exist; create the folder above it, or move away the file that is in its place.'],
  ['not-created', 'The seat work folder /w could not be created; check that the user who runs Clodex can write in the folder above it and that the disk has space.'],
  ['not-read', 'The seat work folder /w could not be read; give the user who runs Clodex access to the folder above it.'],
];

test('workRootRefusal: null for a usable root, else one sentence for every reason key the module can give', () => {
  assert.strictEqual(workRootRefusal({ root: '/w', usable: true, reason: null }), null);
  for (const [reason, line] of SENTENCES) assert.strictEqual(workRootRefusal({ root: '/w', usable: false, reason }), line);
  const src = fs.readFileSync(path.join(__dirname, '..', 'work-root.js'), 'utf8');
  const given = [...src.matchAll(/refuse\((?:[^()]*\? )?'([a-z-]+)'(?: : '([a-z-]+)')?\)/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean);
  assert.deepStrictEqual([...new Set(['not-absolute', ...given])].sort(), SENTENCES.map(([k]) => k).sort());
});

const INSIDE_LINE = 'refusing to start: the work folder named by CLODEX_WORK_ROOT lies inside the Clodex data folder; name another folder, or unset CLODEX_WORK_ROOT to use the default';
const RELATIVE_LINE = 'refusing to start: the work folder named by CLODEX_WORK_ROOT is not an absolute path; name another folder, or unset CLODEX_WORK_ROOT to use the default';

async function withEnv(vars, fn) {
  const saved = Object.keys(vars).map((k) => [k, process.env[k]]);
  Object.assign(process.env, vars);
  try { return await fn(); } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

function folders({ nested = false } = {}) {
  const top = fs.realpathSync(mkTmpRoot('work-root-engine-'));
  const data = path.join(top, nested ? 'ud/dot' : 'dot');
  const ud = path.join(top, 'ud');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(ud, { recursive: true });
  return { top, data, ud };
}

function start({ data, ud }, make = createEngine) {
  const lines = [];
  const say = (level) => (tag, m) => lines.push([level, tag, m]);
  const engine = make({ userDataPath: ud, seams: { registryDir: data, noSeed: true }, log: { info: say('info'), warn: say('warn'), error: say('error') } });
  return { engine, own: lines.filter((l) => l[1] === 'work-root') };
}

test('createEngine: the default root is kept as usable, CLODEX_SEAT_WORK is not read, and the root is not created', async () => {
  const F = folders();
  await withEnv({ CLODEX_SEAT_WORK: path.join(F.top, 'elsewhere') }, () => {
    const { engine, own } = start(F);
    assert.deepStrictEqual(engine.getWorkRoot(), { root: `${F.top}/dot-work`, split: true, source: 'default', usable: true, reason: null });
    assert.deepStrictEqual(own, [['info', 'work-root', 'seat work folder layout: one folder (source: default)']]);
    const state = engine.getWorkRoot();
    assert.strictEqual(engine.recheckWorkRoot(), state, 'the switch is off');
    assert.deepStrictEqual(fs.readdirSync(F.top).sort(), ['dot', 'ud']);
  });
});

test('createEngine: an overlapping default starts, keeps the reason and logs it once without a path', () => {
  const F = folders({ nested: true });
  const { engine, own } = start(F);
  assert.deepStrictEqual(engine.getWorkRoot(), { root: `${F.top}/ud/dot-work`, split: true, source: 'default', usable: false, reason: 'user-data' });
  assert.deepStrictEqual(own, [
    ['warn', 'work-root', 'the default work folder is not usable: user-data'],
    ['info', 'work-root', 'seat work folder layout: one folder (source: default)'],
  ]);
  assert.deepStrictEqual(engine.stores.notifications.list().filter((n) => n.kind === 'work-folder'), []);
  assert.strictEqual(fs.existsSync(`${F.top}/ud/dot-work`), false);
});

test('createEngine: in a box the root stays below the data folder and no check runs', async () => {
  const F = folders({ nested: true });
  await withEnv({ CLODEX_IN_SANDBOX: '1' }, () => {
    const { engine, own } = start(F);
    assert.deepStrictEqual(engine.getWorkRoot(), { root: `${F.top}/ud/dot/projects`, split: false, source: 'box', usable: true, reason: null });
    assert.deepStrictEqual(own, [['info', 'work-root', 'seat work folder layout: one folder (source: box)']]);
  });
});

let switchedOn = null;
function createSwitchedEngine(opts) {
  if (!switchedOn) {
    const file = require.resolve('../engine');
    const parts = fs.readFileSync(file, 'utf8').split('const seatFolderSplit = () => false;');
    assert.strictEqual(parts.length, 2, 'ENTER: engine.js has the one switch');
    const m = new Module(file, module);
    m.filename = file;
    m.paths = Module._nodeModulePaths(path.dirname(file));
    m._compile(parts.join('const seatFolderSplit = () => true;'), file);
    switchedOn = m.exports;
  }
  const engine = switchedOn.createEngine({ ...opts, log: { debug() {}, ...opts.log } });
  built.push(engine);
  return engine;
}
const workNotes = (engine) => engine.stores.notifications.list().filter((n) => n.kind === 'work-folder');

test('createEngine with the switch on: the start makes the root 0700 and nothing in it, and says apart', () => {
  const F = folders();
  const { engine, own } = start(F, createSwitchedEngine);
  assert.deepStrictEqual(engine.getWorkRoot(), { root: `${F.top}/dot-work`, split: true, source: 'default', usable: true, reason: null });
  assert.strictEqual(engine.manager.seatWorkRoot(), `${F.top}/dot-work`, 'ENTER: the switch is on');
  assert.deepStrictEqual([fs.readdirSync(F.top).sort(), fs.readdirSync(`${F.top}/dot-work`), modeOf(`${F.top}/dot-work`)], [['dot', 'dot-work', 'ud'], [], '700']);
  assert.deepStrictEqual(own, [['info', 'work-root', 'seat work folder layout: apart (source: default)']]);
  assert.deepStrictEqual(workNotes(engine), []);
});

test('createEngine with the switch on, in a box: nothing is made and the layout is one folder', async () => {
  const F = folders();
  await withEnv({ CLODEX_IN_SANDBOX: '1' }, () => {
    const { engine, own } = start(F, createSwitchedEngine);
    const state = engine.getWorkRoot();
    assert.deepStrictEqual(state, { root: `${F.top}/dot/projects`, split: false, source: 'box', usable: true, reason: null });
    assert.strictEqual(engine.recheckWorkRoot(), state);
    assert.deepStrictEqual([fs.readdirSync(F.top).sort(), fs.existsSync(state.root)], [['dot', 'ud'], false]);
    assert.deepStrictEqual(own, [['info', 'work-root', 'seat work folder layout: one folder (source: box)']]);
  });
});

test('createEngine with the switch on: one note per reason, and a repaired folder is usable without a new engine', async () => {
  const F = folders();
  const over = path.join(F.top, 'over');
  await withEnv({ CLODEX_WORK_ROOT: over }, () => {
    const { engine } = start(F, createSwitchedEngine);
    const { root, usable, reason, source } = engine.getWorkRoot();
    assert.deepStrictEqual([path.dirname(root), usable, reason, source, fs.existsSync(over)], [over, false, 'parent-missing', 'override', false]);
    const first = `Seats cannot be given tickets until the work folder is usable. The seat work folder ${root} is to be made in a folder that does not exist; create the folder above it, or move away the file that is in its place.`;
    const shown = () => workNotes(engine).map(({ from, author, workspaceId, ask, body }) => ({ from, author, workspaceId, ask, body }));
    const note = (body) => ({ from: 'Clodex (app)', author: 'host', workspaceId: null, ask: undefined, body });
    assert.deepStrictEqual(shown(), [note(first)]);

    assert.strictEqual(engine.recheckWorkRoot().reason, 'parent-missing');
    assert.strictEqual(workNotes(engine).length, 1);

    fs.mkdirSync(root, { recursive: true });
    fs.chmodSync(root, 0o777);
    assert.strictEqual(engine.recheckWorkRoot().reason, 'mode');
    const second = `Seats cannot be given tickets until the work folder is usable. The seat work folder ${root} can be written by its group or by others; remove write access for group and others.`;
    assert.deepStrictEqual(shown(), [note(first), note(second)]);
    assert.strictEqual(modeOf(root), '777', 'the host does not repair it');

    fs.chmodSync(root, 0o755);
    const fixed = { root, split: true, source: 'override', usable: true, reason: null };
    assert.deepStrictEqual([engine.recheckWorkRoot(), engine.getWorkRoot(), engine.manager.seatWorkRoot()], [fixed, fixed, root]);
    assert.strictEqual(workNotes(engine).length, 2);
  });
});

test('createEngine with the switch on: a root whose parent is made after the first check is made at the start, and no note is written', () => {
  const F = folders();
  const data = path.join(F.top, 'late', 'dot');
  const { engine, own } = start({ data, ud: F.ud }, createSwitchedEngine);
  assert.deepStrictEqual(own.map(([level, , line]) => [level, line]), [
    ['warn', 'the default work folder is not usable: parent-missing'],
    ['info', 'seat work folder layout: apart (source: default)'],
    ['info', 'the default work folder is usable now'],
  ]);
  assert.deepStrictEqual([engine.getWorkRoot().usable, modeOf(`${F.top}/late/dot-work`), workNotes(engine)], [true, '700', []]);
});

test('noteWorkRoot: a failed note write is logged, does not throw, and is tried again at the next check', () => {
  const F = folders();
  fs.mkdirSync(`${F.top}/dot-work`);
  fs.chmodSync(`${F.top}/dot-work`, 0o775);
  const lines = [];
  const notes = [];
  let broken = true;
  const say = (level) => (tag, m) => lines.push([level, tag, m]);
  const work = resolveWorkRoot({
    env: {}, dataDir: F.data, userDataPath: F.ud, home: path.join(F.top, 'home'), inBox: false, log: { info: say('info'), warn: say('warn') }, seatFolderSplit: () => true,
    addNote: (n) => { if (broken) throw new Error('disk full'); notes.push(n); },
  });
  work.noteWorkRoot();
  broken = false;
  work.recheckWorkRoot();
  work.recheckWorkRoot();
  assert.deepStrictEqual(lines, [
    ['warn', 'work-root', 'the default work folder is not usable: mode'],
    ['info', 'work-root', 'seat work folder layout: apart (source: default)'],
    ['warn', 'work-root', 'inbox note not written: disk full'],
  ]);
  assert.deepStrictEqual(notes, [{
    from: 'Clodex (app)', author: 'host', kind: 'work-folder', ask: false, workspaceId: null,
    body: `Seats cannot be given tickets until the work folder is usable. The seat work folder ${F.top}/dot-work can be written by its group or by others; remove write access for group and others.`,
  }]);
});

test('createEngine: an override that overlaps or is not absolute is refused with the fixed line, before the data folder is written', async () => {
  const F = folders();
  for (const [value, message] of [[path.join(F.data, 'w'), INSIDE_LINE], ['w', RELATIVE_LINE], ['', RELATIVE_LINE]]) {
    await withEnv({ CLODEX_WORK_ROOT: value }, () => {
      assert.throws(() => start(F), (e) => isWorkRootRefusal(e) && e.message === message);
    });
  }
  assert.deepStrictEqual([fs.readdirSync(F.data), fs.readdirSync(F.ud)], [[], []]);
});

function envMinus(env, name) {
  const out = { ...env };
  delete out[name];
  return out;
}

test('createEngine: the override is consumed, a seat and an exec child get the folder the loop reads and not the override, and a relaunch gets the override back', async () => {
  const F = folders();
  const override = path.join(F.top, 'over');
  fs.mkdirSync(path.join(F.data, 'library', 'exec'), { recursive: true });
  fs.writeFileSync(path.join(F.data, 'library', 'exec', 'digest.json'), JSON.stringify({ argv: ['/usr/bin/true'], description: 'd', schema: { type: 'object', properties: {} } }));
  await withEnv({ CLODEX_WORK_ROOT: override, LC_CTYPE: 'UTF-8' }, async () => {
    const { engine } = start(F);
    const { root, usable, source } = engine.getWorkRoot();
    assert.strictEqual(engine.manager.seatWorkRoot(), null, 'the switch is off');
    const { seatWorkRoot } = engine.manager;
    assert.deepStrictEqual([null, root].map((r) => { engine.manager.seatWorkRoot = () => r; return engine.seatFolderApart(); }), [false, true]);
    engine.manager.seatWorkRoot = seatWorkRoot;
    assert.deepStrictEqual([path.dirname(root), usable, source], [override, true, 'override']);
    assert.match(path.basename(root), /^dot-[0-9a-f]{8}$/);
    assert.strictEqual('CLODEX_WORK_ROOT' in process.env, false, 'every later child starts from an environment without it');
    assert.strictEqual(fs.existsSync(override), false, 'the root is not created');

    const envs = [];
    const realPty = engine.pty.spawn;
    engine.pty.spawn = (_cmd, _args, opts) => { envs.push(opts.env); return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {}, pid: 999999 }; };
    try {
      await engine.manager.create('s', 'bash', os.tmpdir(), [], null, 'ws', null, false, null,
        [], [], [], [], [], null, [], [], null, { CLODEX_WORK_ROOT: '/scoped', CLODEX_SEAT_WORK: '/scoped' });
    } finally { engine.pty.spawn = realPty; }
    const seat = engine.manager.sessions.get('s');
    if (seat) clearTimeout(seat._bootDrainTimer);
    engine.manager.sessions.delete('s');
    assert.strictEqual(envs.length, 1, 'ENTER: the seat reached the pty');
    assert.deepStrictEqual(envs[0], { ...process.env, TERM: 'xterm-256color', CLODEX_HOME: F.data, CLODEX_SEAT_WORK: path.join(F.data, 'projects'), FORCE_HYPERLINK: '1' });

    engine.stores.persistence.upsert({ name: 'e', type: 'claude', cwd: F.top, execCommands: ['digest'] });
    const execs = [];
    const realSpawn = childProcess.spawn;
    childProcess.spawn = (cmd, _args, opts) => { execs.push([cmd, opts.env]); throw new Error('stop'); };
    try {
      await engine.manager._handleExecIntent({ name: 'e', agentType: 'claude', workspaceId: 'ws', cwd: F.top }, 'digest', '{}');
      await new Promise((r) => setImmediate(r));
    } finally { childProcess.spawn = realSpawn; }
    assert.deepStrictEqual(execs.map((x) => x[0]), ['/usr/bin/true'], 'ENTER: the exec command reached spawn');
    assert.deepStrictEqual(execs[0][1], {
      ...process.env, CLODEX_HOME: F.data, CLODEX_SEAT_WORK: path.join(F.data, 'projects'), CLODEX_SEAT: 'e', CLODEX_NODE: process.execPath,
      CLODEX_CTL: path.join(__dirname, '..', 'cli', 'bin', 'clodexctl.js'), CLODEX_TEAM: '', CLODEX_TEAM_ROOT: '', CLODEX_SUITE_TEST_ROOTS: '', CLODEX_CLIENT_TOKEN: '', CLODEX_AGENT_CRED: '',
    });

    engine.restoreWorkRootEnv();
    assert.strictEqual(process.env.CLODEX_WORK_ROOT, override);
  });
});

test('headless: an overlapping override exits 1 with the line, builds no engine and leaves no pidfile', async (t) => {
  const { root, folders: pair } = hostRoots('work-root-host-');
  const F = pair();
  const host = launchHeadless(t, root, { ...F, extra: { CLODEX_WORK_ROOT: path.join(F.home, 'w') } });
  await host.waitFor(/refusing to start|engine up/);
  assert.doesNotMatch(host.out.stdout, /engine up/, host.dump());
  const r = await host.exited;
  assert.strictEqual(r.code, 1, `${r.stdout}\n${r.stderr}`);
  const lines = r.stderr.split('\n').filter((l) => /refusing to start/.test(l));
  assert.deepStrictEqual(lines.map((l) => l.replace(/^\S+\s+/, '')), [`ERROR  [startup]  ${INSIDE_LINE}`]);
  assert.match(r.stdout, /ownership held/, 'ENTER: the start got past the folder lock');
  assert.doesNotMatch(r.stdout, /engine up|restored workspace/);
  assert.strictEqual(fs.existsSync(path.join(F.data, 'headless.pid')), false);
});

test('desktop: refuseStart logs the line, shows it once with Quit only, and exits 1', () => {
  const events = [];
  const lock = createDesktopHostLock({
    app: { getPath: () => '/d', getVersion: () => '9.9.9', exit: (code) => events.push(['exit', code]) }, home: '/h', env: {},
    takeHostFolders: () => ({ ok: true, degraded: true }),
    dialog: { showMessageBoxSync: (o) => events.push(['dialog', o, lock.held()]) },
    log: { error: (tag, m) => events.push(['error', tag, m]) },
    beforeExit: () => events.push(['beforeExit']), singleInstance: true,
  });
  assert.deepStrictEqual([lock.take(), lock.held()], [true, true], 'ENTER: the folders are held');
  lock.refuseStart(INSIDE_LINE);
  assert.deepStrictEqual(events, [
    ['error', 'startup', INSIDE_LINE],
    ['dialog', { type: 'error', buttons: ['Quit'], defaultId: 0, cancelId: 0, message: 'Clodex could not start', detail: INSIDE_LINE }, false],
    ['beforeExit'], ['exit', 1],
  ]);
});

test('main.js: a refused work root stops before the sessions, and both relaunches put the override back first', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const at = (text) => { assert.strictEqual(main.split(text).length, 2, `ENTER: main.js has exactly one: ${text}`); return main.indexOf(text); };
  at("if (!isWorkRootRefusal(e)) throw e;\n    hostLock.refuseStart(e.message);\n    return null;\n");
  assert.ok(at('  engine = createEngineOrRefuse({\n') < at('  if (!engine) return;\n  manager = engine.manager;\n'));
  at('if (engine) engine.restoreWorkRootEnv(); app.relaunch(relaunchOptions());');
  at('if (engine) { engine.restoreWorkRootEnv(); engine.shutdown(); }');
});
