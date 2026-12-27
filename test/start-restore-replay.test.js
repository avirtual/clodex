'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const nodePty = require('node-pty');
const WebSocket = require('ws');
const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { bootRestore } = require('./lib/headless-boot');
const { createWebHost } = require('../web-host');

const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const latch = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

async function startNode(t) {
  const ptys = [];
  t.mock.method(nodePty, 'spawn', () => {
    const p = { pid: undefined, cbs: [], onData(cb) { p.cbs.push(cb); }, onExit() {}, write() {}, resize() {}, kill() {}, emit(s) { p.cbs.forEach((cb) => cb(s)); } };
    ptys.push(p);
    return p;
  });
  const userDataPath = mkTmpRoot('start-replay-');
  const put = (name, value) => fs.writeFileSync(path.join(userDataPath, name), JSON.stringify(value));
  put('workspaces.json', [{ id: 'default', name: 'Workspace' }, { id: 'b', name: 'B' }]);
  put('sessions.json', [
    { name: 'a1', type: 'bash', cwd: '/', workspaceId: 'default', createdAt: 1 },
    { name: 'b1', type: 'bash', cwd: '/', workspaceId: 'b', createdAt: 2 },
    { name: 'b2', type: 'bash', cwd: '/', workspaceId: 'b', createdAt: 3 },
  ]);
  const engine = createEngine({ userDataPath, seams: { noSeed: true, registryDir: path.join(userDataPath, 'clodex-home') }, log: quietLog });
  const { manager } = engine;
  const pty = {};
  const before = {};
  const create = manager.create.bind(manager);
  manager.create = async (name, ...rest) => {
    if (before[name]) await before[name]();
    const made = await create(name, ...rest);
    pty[name] = ptys.at(-1);
    return made;
  };
  const host = createWebHost({ engine, log: quietLog, host: '127.0.0.1', port: 0, userDataPath });
  if (!host._server.listening) await new Promise((r) => host._server.once('listening', r));
  t.after(() => { host.close(); manager.sessions.clear(); });
  const port = host._server.address().port;

  async function page(workspaceId) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const waiting = new Map();
    const welcome = latch();
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.t === 'welcome') welcome.open();
      if (m.t === 'reply') waiting.get(m.id)(m);
    });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    ws.send(JSON.stringify({ t: 'hello', workspaceId }));
    await welcome.p;
    const invoke = (channel) => new Promise((res) => {
      waiting.set(waiting.size, res);
      ws.send(JSON.stringify({ t: 'invoke', id: waiting.size - 1, channel, args: [] }));
    });
    return {
      async ask() {
        const rows = invoke('app:restore-sessions').then((m) => { assert.strictEqual(m.ok, true, m.error); return m.value; });
        await invoke('app:getVersion');
        return { rows };
      },
      async close() {
        const { p, open } = latch();
        const unregister = manager.unregisterWindow;
        manager.unregisterWindow = (id) => { manager.unregisterWindow = unregister; unregister.call(manager, id); open(); };
        ws.close();
        await p;
      },
      drop: () => ws.terminate(),
    };
  }
  return { engine, manager, pty, before, page };
}

const replays = (rows) => Object.fromEntries(rows.map((r) => [r.name, r.replay || null]));

test('pages that join the start restore of their workspace get the early output of the sessions started before they attached', async (t) => {
  const { engine, manager, pty, before, page } = await startNode(t);
  let pages;
  let asked;
  before.b2 = async () => {
    pty.b1.emit('early b1');
    assert.strictEqual(manager.sessions.get('b1').pendingOutput, 'early b1', 'ENTER: b1 wrote while no page was attached');
    pages = [await page('b'), await page('b')];
    asked = [await pages[0].ask(), await pages[1].ask()];
  };
  await bootRestore({ engine });
  for (const { rows } of asked) assert.deepStrictEqual(replays(await rows), { b1: 'early b1', b2: null });
  assert.strictEqual(manager.sessions.get('b1').pendingOutput, '');
  pages.forEach((p) => p.drop());
});

test('a page that joined the start restore and closed before it ended leaves the early output for the next page', async (t) => {
  const { engine, pty, before, page } = await startNode(t);
  before.b2 = async () => {
    pty.b1.emit('early b1');
    const first = await page('b');
    await first.ask();
    await first.close();
  };
  await bootRestore({ engine });
  const next = await page('b');
  assert.deepStrictEqual(replays(await (await next.ask()).rows), { b1: 'early b1', b2: null });
  next.drop();
});

test('output written after an early page closed survives the start restore and reaches the next page', async (t) => {
  const { engine, manager, pty, before, page } = await startNode(t);
  before.a1 = async () => {
    const early = await page('b');
    const { rows } = await early.ask();
    assert.deepStrictEqual((await rows).map((r) => r.name), ['b1', 'b2'], 'ENTER: the page started the workspace');
    pty.b1.emit('seen by the early page');
    await early.close();
    pty.b1.emit('after the page closed');
    assert.strictEqual(manager.sessions.get('b1').pendingOutput, 'after the page closed', 'ENTER: the output waits for a page');
  };
  const boot = await bootRestore({ engine });
  assert.ok(boot.lines.includes('info restored workspace b: 2 entries'), boot.lines.join('\n'));
  const next = await page('b');
  assert.deepStrictEqual(replays(await (await next.ask()).rows), { b1: 'after the page closed', b2: null });
  next.drop();
});
