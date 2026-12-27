'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { bootRestore } = require('./lib/headless-boot');
const { hostRoots, launchHeadless } = require('./helpers/host-launch');
const { initStores } = require('../stores');
const { createRemindScheduler } = require('../remind-scheduler');
const { drainPending } = require('../pending-store');

const PLACES = JSON.stringify([{ id: 'default', name: 'Workspace' }, { id: 'b', name: 'B' }]);

function node(records) {
  const userDataPath = mkTmpRoot('start-ws-');
  const home = path.join(userDataPath, 'clodex-home');
  fs.writeFileSync(path.join(userDataPath, 'workspaces.json'), PLACES);
  fs.writeFileSync(path.join(userDataPath, 'sessions.json'), JSON.stringify(records));
  return {
    userDataPath, home,
    start() {
      const engine = createEngine({ userDataPath, seams: { noSeed: true, registryDir: home }, log: { info() {}, warn() {}, error() {} } });
      const created = [];
      engine.manager.create = async (name) => {
        created.push(name);
        await new Promise((r) => setImmediate(r));
        engine.manager.sessions.set(name, { name, agentType: null, createdAt: 1, pty: { pid: -1, kill() {} } });
      };
      const stop = () => { engine.manager.sessions.clear(); engine.shutdown(); };
      return { engine, created, stop };
    },
  };
}

test('a page that asks for a workspace while the node start restores it starts each session once', async () => {
  const { engine, created, stop } = node([
    { name: 'a1', type: 'bash', cwd: '/', workspaceId: 'default' },
    { name: 'b1', type: 'bash', cwd: '/', workspaceId: 'b' },
    { name: 'b2', type: 'bash', cwd: '/', workspaceId: 'b' },
  ]).start();
  const create = engine.manager.create;
  let page = null;
  engine.manager.create = async (name) => {
    if (name === 'b1' && !page) page = engine.restoreSessionsForWorkspace('b');
    return create(name);
  };
  await bootRestore({ engine });
  assert.ok(page, 'ENTER: the page asked while the start was creating b1');
  assert.deepStrictEqual((await page).map((r) => r.name), ['b1', 'b2']);
  assert.deepStrictEqual(created, ['a1', 'b1', 'b2']);
  stop();
});

test('an overdue reminder of a session that was down is delivered once at the first start, never at the second; a cancelled one never', async () => {
  const n = node([{ name: 'late', type: 'claude', cwd: '/', workspaceId: 'b', createdAt: 1 }]);
  const { reminders } = initStores(n.userDataPath, { log: console, registryDir: n.home });
  const before = createRemindScheduler({ now: () => 1_000_000, setTimer: () => 1, clearTimer() {}, store: reminders, deliver: () => 'delivered' });
  before.add('late', 'in 10m', 'once');
  before.add('late', 'every 30m', 'again');
  const dropped = before.add('late', 'in 20m', 'cancelled');
  assert.strictEqual(before.cancel('late', dropped.record.id), true);
  const now = Date.now();
  assert.deepStrictEqual(reminders.list().map((r) => [r.body, r.nextFireAt < now]), [['once', true], ['again', true]], 'ENTER: two reminders are overdue');

  const delivered = async () => {
    const run = n.start();
    await bootRestore({ engine: run.engine });
    assert.deepStrictEqual(run.created, ['late']);
    run.stop();
    return drainPending(path.join(n.home, 'pending'), 'late', 'hook.1', 1).map((s) => /(once|again|cancelled)$/.exec(s)[1]);
  };
  assert.deepStrictEqual(await delivered(), ['once', 'again']);
  assert.deepStrictEqual(await delivered(), []);
  assert.deepStrictEqual(reminders.list().map((r) => [r.body, r.nextFireAt > now]), [['again', true]]);
});

test('a real node with CLODEX_WORKSPACES empty starts the shells of every workspace', async (t) => {
  const { root, folders } = hostRoots('start-ws-host-');
  const F = folders();
  fs.writeFileSync(path.join(F.data, 'workspaces.json'), PLACES);
  fs.writeFileSync(path.join(F.data, 'sessions.json'), JSON.stringify([
    { name: 'a1', type: 'bash', cwd: root, workspaceId: 'default' },
    { name: 'b1', type: 'bash', cwd: root, workspaceId: 'b' },
    { name: 'b2', type: 'bash', cwd: root, workspaceId: 'b', archivedAt: 1 },
  ]));
  const host = launchHeadless(t, root, { ...F, waitMs: 4000, extra: { CLODEX_WORKSPACES: '' } });
  await host.waitFor(/startup complete/);
  assert.match(host.out.stdout, /workspaces to restore: default \(1 session\), b \(1 session\)\n/);
  assert.match(host.out.stdout, /restored workspace default: 1 entry\n[\s\S]*restored workspace b: 2 entries\n[\s\S]*startup complete — no listeners asked for, 2 sessions restored\n/);
  host.proc.kill('SIGTERM');
  assert.strictEqual((await host.exited).code, 0, host.dump());
});
