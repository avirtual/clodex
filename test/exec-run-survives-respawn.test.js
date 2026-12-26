'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { isFilenameToken, parseAndValidate } = require('../exec-schema');
const pendingStore = require('../pending-store');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { mkManager, spawn, settle, moveTruth } = require('./lib/prompt-regen-fixture');

const LONG = {
  argv: ['/bin/sh', '/s.sh'],
  timeoutMs: 420000,
  replyStderr: true,
  schema: { type: 'object', additionalProperties: false },
};
const NAME = 'rx';
const RESULT = '[agent:exec] longrun: run #1 811/811 green';
const NO_RUNS = '[agent:exec] status: no exec runs on this seat yet.';

const turns = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

function mk() {
  const root = mkTmpRoot('clodex-execlive-');
  fs.mkdirSync(path.join(root, 'library', 'exec'), { recursive: true });
  fs.writeFileSync(path.join(root, 'library', 'exec', 'longrun.json'), JSON.stringify(LONG));
  const children = [];
  const infos = [];
  const kills = [];
  const h = mkManager(root, {
    fireExit: true,
    spawnChild: () => {
      const ee = new EventEmitter();
      ee.pid = 4242;
      ee.stdin = { write() {}, end() {}, on() {} };
      ee.stderr = new EventEmitter();
      ee.kill = () => {};
      children.push(ee);
      return ee;
    },
    deps: {
      ...pendingStore,
      isFilenameToken, parseAndValidate,
      INJECT_HOLD_TIMEOUT: 300000,
      execProc: { kill: (pid, sig) => { kills.push([pid, sig]); return true; }, isAlive: () => false, startTimeOf: () => null },
      log: { info: (_t, m) => infos.push(m), warn() {}, error() {}, debug() {} },
    },
  });
  const pending = path.join(root, 'pending');
  const injected = [];
  delete h.m._injectText;
  const real = h.m._injectText;
  h.m._injectText = function (s, text, opts) {
    if (!s._dead) injected.push({ s, text });
    return real.call(this, s, text, opts);
  };
  const parked = (name) => {
    let files = [];
    try { files = fs.readdirSync(path.join(pending, name)).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
    return files.map((f) => ({ text: JSON.parse(fs.readFileSync(path.join(pending, name, f), 'utf8')).text, passive: f.includes('.passive.') }));
  };
  const start = async () => {
    const s = await spawn(h, NAME);
    h.persisted.get(NAME).execCommands = ['longrun'];
    h.m._handleExecIntent(s, 'longrun', '{}');
    await turns();
    assert.deepStrictEqual(h.m.inFlightExecRuns(), ['rx run #1 (longrun)'], 'ENTER: the run is tracked');
    return s;
  };
  const end = async () => {
    children[0].stderr.emit('data', '811/811 green\n');
    children[0].emit('close', 0, null);
    await turns();
  };
  const compact = (s) => h.m._handleContextIntent(s, 'compact', 'carry on');
  const landSummary = () => h.watchers.filter((x) => x.name === NAME).pop().onCompact();
  const status = (name) => {
    h.m._handleExecIntent(h.m.sessions.get(name), 'status', '{}');
    return injected.at(-1).text;
  };
  const got = (text) => injected.filter((r) => r.text === text).map((r) => r.s);
  const gone = async (name) => {
    for (let i = 0; i < 300 && h.m.sessions.has(name); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(!h.m.sessions.has(name), `ENTER: ${name} exited`);
  };
  const ledger = () => JSON.parse(fs.readFileSync(path.join(root, 'exec-runs-inflight.json'), 'utf8')).map((r) => [r.name, r.seq]);
  return { h, root, children, infos, kills, injected, parked, start, end, compact, landSummary, status, got, gone, ledger };
}

test('a run in flight across a prompt-regen compact stays listed and its result reaches the respawned seat', async () => {
  const x = mk();
  try {
    const s = await x.start();
    moveTruth(x.h);
    x.compact(s);
    x.landSummary();
    await settle(x.h, 2);
    const live = x.h.m.sessions.get(NAME);
    assert.ok(live && live !== s, 'ENTER: the compact replaced the session object');
    assert.strictEqual(s._dead, true, 'ENTER: through the real exit handler');

    assert.deepStrictEqual(x.h.m.inFlightExecRuns(), ['rx run #1 (longrun)']);
    x.h.m._writeExecLedger();
    assert.deepStrictEqual(x.ledger(), [['rx', 1]]);
    await x.end();
    assert.deepStrictEqual(x.got(RESULT), [live]);
    assert.match(x.status(NAME), /status: run #1 longrun ok at /);
    assert.deepStrictEqual(x.h.m.inFlightExecRuns(), []);
    assert.ok(x.infos.includes('exec longrun by rx: ok (stderr replied)'));

    x.h.m._handleExecIntent(live, 'longrun', '{}');
    await turns();
    assert.deepStrictEqual(x.h.m.inFlightExecRuns(), ['rx run #2 (longrun)'], 'seq continues across the respawn');
    x.children[1].emit('close', 0, null);
  } finally { x.h.stop(NAME); }
});

test('control: a compact with no pending delta keeps the session, and the run reports as before', async () => {
  const x = mk();
  try {
    const s = await x.start();
    x.compact(s);
    x.landSummary();
    await settle(x.h, 1);
    assert.strictEqual(x.h.m.sessions.get(NAME), s, 'ENTER: no respawn');
    await x.end();
    assert.deepStrictEqual(x.got(RESULT), [s]);
    assert.match(x.status(NAME), /status: run #1 longrun ok at /);
  } finally { x.h.stop(NAME); }
});

test('control: a run that ends during the compact is held, then parked under the name by the respawn', async () => {
  const x = mk();
  try {
    const s = await x.start();
    moveTruth(x.h);
    x.compact(s);
    await x.end();
    assert.ok((s._injectQueue || []).some((e) => e.text === RESULT), 'ENTER: held by the compact window');
    x.landSummary();
    await settle(x.h, 2);
    assert.notStrictEqual(x.h.m.sessions.get(NAME), s, 'ENTER: respawned');
    assert.deepStrictEqual(x.parked(NAME).filter((p) => p.text === RESULT), [{ text: RESULT, passive: false }]);
    assert.match(x.status(NAME), /status: run #1 longrun ok at /);
  } finally { x.h.stop(NAME); }
});

test('a run that ends between the kill and the create is parked active under the name', async () => {
  const x = mk();
  try {
    const s = await x.start();
    await x.h.m.kill(NAME, { respawn: true });
    await x.gone(NAME);
    assert.strictEqual(s._dead, true, 'ENTER: no live seat');
    assert.deepStrictEqual(x.h.m.inFlightExecRuns(), ['rx run #1 (longrun)']);
    await x.end();
    assert.deepStrictEqual(x.parked(NAME).filter((p) => p.text === RESULT), [{ text: RESULT, passive: false }]);
    assert.ok(x.infos.includes('exec longrun by rx: ok (stderr replied)'));
    await spawn(x.h, NAME);
    assert.match(x.status(NAME), /status: run #1 longrun ok at /);
  } finally { x.h.stop(NAME); }
});

test('a status tick after the respawn is parked for the new seat, and the end of the run drops it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const x = mk();
  try {
    const s = await x.start();
    moveTruth(x.h);
    x.compact(s);
    x.landSummary();
    await settle(x.h, 2);
    assert.notStrictEqual(x.h.m.sessions.get(NAME), s, 'ENTER: respawned');
    const ticks = () => x.parked(NAME).filter((p) => /longrun: still running/.test(p.text));
    assert.deepStrictEqual(ticks(), [], 'ENTER: none yet');
    t.mock.timers.tick(180000);
    assert.strictEqual(ticks().length, 1);
    assert.strictEqual(ticks()[0].passive, true);
    await x.end();
    assert.deepStrictEqual(ticks(), []);
  } finally { x.h.stop(NAME); }
});

test('a rename moves the records, and a run in flight reports to the new name', async () => {
  const x = mk();
  try {
    await x.start();
    const r = await x.h.m.rename(NAME, 'ry');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const live = x.h.m.sessions.get('ry');
    assert.ok(live, 'ENTER: renamed and live');
    assert.deepStrictEqual(x.h.m.inFlightExecRuns(), ['ry run #1 (longrun)']);
    assert.deepStrictEqual(x.ledger(), [['ry', 1]]);
    await x.end();
    assert.deepStrictEqual(x.got(RESULT), [live]);
    assert.match(x.status('ry'), /status: run #1 longrun ok at /);
    await spawn(x.h, NAME);
    assert.strictEqual(x.status(NAME), NO_RUNS, 'a new seat under the old name starts empty');
  } finally { x.h.stop('ry'); x.h.stop(NAME); }
});

test('a deleted seat ends its run and drops its runs: no inject, no park, and a new seat under the name starts empty', async () => {
  const x = mk();
  try {
    const s = await x.start();
    await x.h.m.destroy(NAME);
    await x.gone(NAME);
    assert.strictEqual(s._dead, true, 'ENTER: deleted');
    assert.deepStrictEqual(x.kills, [[4242, 'SIGKILL']]);
    assert.deepStrictEqual(x.h.m.inFlightExecRuns(), []);
    assert.deepStrictEqual(x.ledger(), []);
    const fresh = await spawn(x.h, NAME);
    assert.notStrictEqual(fresh, s);
    assert.strictEqual(x.status(NAME), NO_RUNS);
    await x.end();
    assert.deepStrictEqual(x.got(RESULT), []);
    assert.deepStrictEqual(x.parked(NAME), []);
    assert.strictEqual(x.status(NAME), NO_RUNS);
    assert.ok(x.infos.includes('exec longrun by rx: ok (the result had no recipient)'), x.infos.filter((m) => /^exec /.test(m)).join('\n'));
    assert.ok(!x.infos.includes('exec longrun by rx: ok (stderr replied)'));
  } finally { x.h.stop(NAME); }
});

test('a delete that keeps the worktree ends the run but keeps the record, so the run stays listed and what its child still reports is parked', async () => {
  const x = mk();
  try {
    await x.start();
    x.h.persisted.get(NAME).worktree = { path: path.join(x.root, 'tree'), branch: 'b' };
    const r = await x.h.m.destroy(NAME, { beforeRemove: async () => ({ keep: true, why: 'dirty' }) });
    assert.strictEqual(r.kept, true, 'ENTER: the keep arm ran');
    assert.ok(x.h.persisted.get(NAME).archivedAt, 'ENTER: the record is back, archived');
    assert.deepStrictEqual(x.kills, [[4242, 'SIGKILL']]);
    assert.deepStrictEqual(x.h.m.inFlightExecRuns(), ['rx run #1 (longrun)']);
    assert.deepStrictEqual(x.ledger(), [['rx', 1]]);
    await x.end();
    assert.deepStrictEqual(x.parked(NAME).filter((p) => p.text === RESULT), [{ text: RESULT, passive: false }]);
  } finally { x.h.stop(NAME); }
});

test('a new generation of the name, created after its record went by any other route, sees none of the old runs', async () => {
  const x = mk();
  try {
    await x.start();
    await x.h.m.kill(NAME, { respawn: true });
    await x.gone(NAME);
    const born = x.h.persisted.get(NAME).createdAt;
    x.h.persisted.set(NAME, { name: NAME, createdAt: born + 1 });
    const fresh = await spawn(x.h, NAME);
    assert.strictEqual(fresh.createdAt, born + 1, 'ENTER: another generation of the name');
    assert.strictEqual(x.status(NAME), NO_RUNS);
    await x.end();
    assert.deepStrictEqual(x.got(RESULT), []);
  } finally { x.h.stop(NAME); }
});

test('an untracked run whose seat lost its record by any other route parks nothing', async () => {
  const x = mk();
  try {
    fs.writeFileSync(path.join(x.root, 'library', 'exec', 'quick.json'), JSON.stringify({ ...LONG, timeoutMs: 10000 }));
    const s = await spawn(x.h, NAME);
    x.h.persisted.get(NAME).execCommands = ['quick'];
    x.h.m._handleExecIntent(s, 'quick', '{}');
    await turns();
    assert.strictEqual(x.children.length, 1, 'ENTER: the run started');
    await x.h.m.kill(NAME, { respawn: true });
    await x.gone(NAME);
    x.h.persisted.delete(NAME);
    await x.end();
    assert.deepStrictEqual(x.parked(NAME), []);
    assert.ok(x.infos.includes('exec quick by rx: ok (the result had no recipient)'));
  } finally { x.h.stop(NAME); }
});

test('a rename moves the stop: the new name ends the run, a new seat under the old name cannot', async () => {
  const x = mk();
  const stop = (name) => {
    x.h.m._handleExecIntent(x.h.m.sessions.get(name), 'stop', '{"seq":1}');
    return x.injected.at(-1);
  };
  try {
    await x.start();
    const r = await x.h.m.rename(NAME, 'ry');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    await spawn(x.h, NAME);
    assert.strictEqual(stop(NAME).text, '[agent:exec] stop: no run #1 on this seat.');
    assert.deepStrictEqual(x.kills, []);
    stop('ry');
    assert.deepStrictEqual(x.kills, [[4242, 'SIGTERM']]);
    x.children[0].emit('exit', 143, null);
    assert.deepStrictEqual(x.got('[agent:exec] longrun: run #1 stopped by the seat'), [x.h.m.sessions.get('ry')]);
  } finally { x.h.stop('ry'); x.h.stop(NAME); }
});

test('a name reused after a delete has no run to stop', async () => {
  const x = mk();
  try {
    await x.start();
    await x.h.m.destroy(NAME);
    await x.gone(NAME);
    const ended = [[4242, 'SIGKILL']];
    assert.deepStrictEqual(x.kills, ended, 'ENTER: the delete ended the run');
    await spawn(x.h, NAME);
    x.h.m._handleExecIntent(x.h.m.sessions.get(NAME), 'stop', '{"seq":1}');
    assert.strictEqual(x.injected.at(-1).text, '[agent:exec] stop: no run #1 on this seat.');
    assert.deepStrictEqual(x.kills, ended);
    x.children[0].emit('close', null, 'SIGKILL');
  } finally { x.h.stop(NAME); }
});
