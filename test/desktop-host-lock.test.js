'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createDesktopHostLock, consumeOverride } = require('../desktop-host-lock');
const { takeHostFolders, heldLine, OVERRIDE_WARNING, UNSUPPORTED_WARNING, UNKNOWN_ADVICE } = require('../host-folder-lock');

const OWNER = { v: 1, pid: 4711, kind: 'headless', version: '5.9.0', hostname: 'h', startedAt: '2026-12-25T07:23:00.000Z' };
const BUSY = { ok: false, why: 'busy', folder: '/d', owner: OWNER };
const BUSY_NO_OWNER = { ok: false, why: 'busy', folder: '/h', owner: null };
const UNKNOWN = { ok: false, why: 'unknown', folder: '/d', code: 'SQLITE_READONLY', message: 'attempt to write a readonly database' };
const HELD = { ok: true, holderPid: () => 7, release() {} };
const BUSY_LINE = 'refusing to start: /d is in use by another Clodex (last recorded owner: headless 5.9.0, pid 4711, since 2026-12-25T07:23:00.000Z)';

function rig({ answers = [], responses = [], singleInstance = true, take, env = { PATH: '/bin' }, home = '/h', data = '/d' } = {}) {
  const events = [];
  const taken = [];
  const log = {};
  for (const level of ['info', 'warn', 'error']) log[level] = (tag, m) => events.push([level, tag, m]);
  const lock = createDesktopHostLock({
    app: { getPath: (k) => (k === 'userData' ? data : null), getVersion: () => '9.9.9', exit: (code) => events.push(['exit', code]) },
    dialog: { showMessageBoxSync: (o) => { events.push(['dialog', o, lock.held()]); return responses.shift(); } },
    takeHostFolders: take || ((opts) => { taken.push(opts); const a = answers.shift(); if (a instanceof Error) throw a; return a; }),
    log, home, env, singleInstance, beforeExit: () => events.push(['beforeExit']),
  });
  return { lock, events, taken };
}

test('held: one take with the desktop\'s folders, the held line, and held() turns true', () => {
  const r = rig({ answers: [HELD] });
  assert.strictEqual(r.lock.held(), false);
  assert.strictEqual(r.lock.take(), true);
  assert.strictEqual(r.lock.held(), true);
  assert.strictEqual(r.taken.length, 1);
  const { onLost, log, ...rest } = r.taken[0];
  assert.deepStrictEqual(rest, { userDataPath: '/d', home: '/h', kind: 'desktop', version: '9.9.9', env: { PATH: '/bin' }, timeoutMs: undefined });
  assert.deepStrictEqual([typeof onLost, typeof log.warn], ['function', 'function']);
  assert.deepStrictEqual(r.events, [['info', 'startup', heldLine({ userDataPath: '/d', home: '/h' })]]);
});

test('three distinct start-up lines from the real take: held, disabled by the override, unsupported runtime', () => {
  const root = mkTmpRoot('desktop-host-lock-');
  const holder = (line) => { const f = path.join(root, `holder-${line.length}.js`); fs.writeFileSync(f, `console.log(${JSON.stringify(line)}); process.stdin.resume();`); return f; };
  const run = (state, env) => {
    const r = rig({ data: path.join(root, 'd'), home: path.join(root, 'h'), env, take: (o) => takeHostFolders({ ...o, holderScript: holder(`{"state":"${state}"}`) }) });
    assert.strictEqual(r.lock.take(), true);
    assert.strictEqual(r.lock.held(), true);
    return r.events;
  };
  const env = { PATH: process.env.PATH };
  assert.deepStrictEqual(run('unsupported', { ...env }), [['warn', 'host-lock', UNSUPPORTED_WARNING]]);
  assert.deepStrictEqual(run('busy', { ...env, CLODEX_HOST_LOCK: 'off' }), [['warn', 'host-lock', OVERRIDE_WARNING]]);
  const held = run('held', { ...env });
  assert.deepStrictEqual(held, [['info', 'startup', `ownership held: data folder ${root}/d, Clodex home ${root}/h (one cooperating host per supported file system)`]]);
});

const REFUSALS = [
  ['busy with an owner', BUSY, BUSY_LINE, 'Another Clodex is using this folder', `${BUSY_LINE}\n\nQuit the other Clodex, then choose Try Again.`],
  ['busy without an owner', BUSY_NO_OWNER, 'refusing to start: /h is in use by another Clodex', 'Another Clodex is using this folder', 'refusing to start: /h is in use by another Clodex\n\nQuit the other Clodex, then choose Try Again.'],
  ['unknown', UNKNOWN, 'refusing to start: could not establish ownership of /d (SQLITE_READONLY: attempt to write a readonly database)', 'Clodex could not establish ownership of its folder', `refusing to start: could not establish ownership of /d (SQLITE_READONLY: attempt to write a readonly database)\n\n${UNKNOWN_ADVICE}`],
  ['a take that throws', Object.assign(new Error('no worker'), { code: 'ERR_X' }), 'refusing to start: could not establish ownership of /d (ERR_X: no worker)', 'Clodex could not establish ownership of its folder', `refusing to start: could not establish ownership of /d (ERR_X: no worker)\n\n${UNKNOWN_ADVICE}`],
];

for (const [label, answer, line, message, detail] of REFUSALS) {
  test(`refused, ${label}: one dialog with Try Again and Quit; Quit exits 1 and nothing is held`, () => {
    const r = rig({ answers: [answer], responses: [1] });
    assert.strictEqual(r.lock.take(), false);
    assert.deepStrictEqual(r.events, [
      ['error', 'startup', line],
      ['dialog', { type: 'error', buttons: ['Try Again', 'Quit'], defaultId: 1, cancelId: 1, message, detail }, false],
      ['beforeExit'], ['exit', 1],
    ]);
    assert.strictEqual(r.lock.held(), false);
  });
}

test('Try Again runs the take again until it is held, and a later Quit still exits 1', () => {
  const r = rig({ answers: [BUSY, UNKNOWN, HELD], responses: [0, 0] });
  assert.strictEqual(r.lock.take(), true);
  assert.deepStrictEqual(r.events.map((e) => e[0]), ['error', 'dialog', 'error', 'dialog', 'info']);
  assert.strictEqual(r.taken.length, 3);
  assert.strictEqual(r.lock.held(), true);
  const q = rig({ answers: [BUSY, BUSY, HELD], responses: [0, 1] });
  assert.strictEqual(q.lock.take(), false);
  assert.deepStrictEqual(q.events.map((e) => e[0]), ['error', 'dialog', 'error', 'dialog', 'beforeExit', 'exit']);
  assert.strictEqual(q.taken.length, 2);
});

test('any answer that is not ok: true is refused, and any dialog answer that is not Try Again quits', () => {
  for (const answer of [{ ok: 'yes', why: 'unknown', folder: '/d', code: 'X', message: 'm' }, { why: 'busy', folder: '/d', owner: null }]) {
    const r = rig({ answers: [answer], responses: [undefined] });
    assert.strictEqual(r.lock.take(), false);
    assert.deepStrictEqual(r.events.at(-1), ['exit', 1]);
  }
});

test('onLost: one error line, then exit 1 at once, with no dialog; held() turns false', () => {
  const r = rig({ answers: [HELD] });
  r.lock.take();
  r.events.length = 0;
  r.taken[0].onLost(BUSY);
  assert.deepStrictEqual(r.events, [['error', 'startup', `folder ownership lost: ${BUSY_LINE}`], ['beforeExit'], ['exit', 1]]);
  assert.strictEqual(r.lock.held(), false);
});

test('the loser of the single-instance lock takes nothing, says nothing and shows nothing', () => {
  const r = rig({ answers: [HELD], singleInstance: false });
  assert.strictEqual(r.lock.take(), false);
  assert.deepStrictEqual([r.taken, r.events, r.lock.held()], [[], [], false]);
});

test('consumeOverride: the variable leaves the environment it was read from and is kept in the copy', () => {
  const env = { PATH: '/bin', CLODEX_HOST_LOCK: 'off' };
  assert.deepStrictEqual(consumeOverride(env), { PATH: '/bin', CLODEX_HOST_LOCK: 'off' });
  assert.deepStrictEqual(env, { PATH: '/bin' });
});

const MAIN = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const at = (text) => {
  assert.strictEqual(MAIN.split(text).length, 2, `ENTER: main.js has exactly one: ${text}`);
  return MAIN.indexOf(text);
};

test('main.js order: the child-mode return, then the override, then the login shell, then the take, then the log rotation and the engine', () => {
  const order = [
    'if (electronChild) {\n  require(\'./electron-child\').runChild(electronChild, require(\'electron\'), process.argv);\n  return;\n}\n',
    'const hostLockEnv = consumeOverride(process.env);\n',
    'const { createEngine } = require(\'./engine\');\n',
    'const pathMergeFailed = fixPathFromLoginShell();\n',
    'app.setPath(\'userData\', path.resolve(process.env.CLODEX_DATA_DIR));\n',
    'const singleInstance = app.requestSingleInstanceLock();\n',
    'app.whenReady().then(() => {\n  if (!hostLock.take()) return;\n  initLog();\n',
    'engine = createEngine({\n',
  ].map(at);
  assert.deepStrictEqual(order, [...order].sort((a, b) => a - b));
  assert.strictEqual(MAIN.split('hostLock.take(').length, 2, 'one take');
  assert.strictEqual(MAIN.split('app.whenReady(').length, 2, 'one ready callback');
  assert.strictEqual(MAIN.split('CLODEX_HOST_LOCK').length, 1, 'main.js never names the override itself');
});

test('main.js wiring: the real folders, the consumed environment, the quit flag before an exit, and the second-instance guard first', () => {
  at('const hostLock = createDesktopHostLock({\n  app, dialog, takeHostFolders, log, home: REGISTRY_DIR, env: hostLockEnv, singleInstance,\n  beforeExit: () => { appQuitting = true; },\n});\n');
  at('app.on(\'second-instance\', () => {\n    if (!hostLock.held()) return;\n');
});
