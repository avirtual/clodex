'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');

const { createWebHost } = require('../web-host');
const { createPluginHostEngine } = require('../plugin-host-engine');
const { initStores } = require('../stores');
const { createOpenRequests } = require('../open-requests');
const { deleteWorkspaceDetail } = require('../workspace-delete');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');

const REPO = path.join(__dirname, '..');
const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const SEATS = [
  { name: 'here', workspaceId: 'ws-a', io: 'stream', agentType: 'claude', pending: 1, attn: { kind: 'permission', ts: 10, message: 'Bash: ls' } },
  { name: 'there', workspaceId: 'ws-b', io: 'stream', agentType: 'claude', pending: 1, attn: { kind: 'permission', ts: 20, message: 'Bash: pwd' } },
];

async function rig(t) {
  const dir = mkTmpRoot('clx-webparity-');
  const stores = initStores(dir, { log: quietLog, registryDir: path.join(dir, 'registry'), resourcesDir: path.join(dir, 'no-seed') });
  const notes = [];
  let web = null;
  const manager = mk({ log: quietLog, getPersistence: () => stores.persistence, notifyOS: (o) => { notes.push(o); web.notify(o); } });
  for (const [id, name] of [['ws-a', 'Alpha'], ['ws-b', 'Beta'], ['ws-c', 'Gamma']]) stores.workspaces.upsert({ id, name, bounds: null });
  const grants = [];
  const killedShells = [];
  const pings = [];
  const moves = [];
  const plugins = createPluginHostEngine({ manager, log: quietLog, userDataPath: dir, fs, path, getUiSettings: () => null });
  plugins.register('probe', { activate: (h) => h.ipc.handle('ping', () => ({ ok: true, pinged: pings.push(1) })) },
    { surfaces: { ping: 'operator' } });
  web = createWebHost({
    engine: {
      manager, stores,
      openRequests: createOpenRequests({ listSeatAttention: () => SEATS, getNotifications: () => stores.notifications, now: () => 1 }),
      setTeamLeadExecGrants: (team, on) => { grants.push([team, on]); return { name: team }; },
      getSandbox: () => ({ bootstrapLog: () => ({ text: 'apt-get ok\n', truncated: false }) }),
      getDrawerPtys: () => ({ kill: (id) => { killedShells.push(id); } }),
      getPluginHost: () => plugins,
      moveAccountByModel: async (model, label) => { moves.push([model, label]); return { ok: true }; },
    },
    log: quietLog, port: 0, host: '127.0.0.1', userDataPath: dir,
  });
  if (!web._server.listening) await new Promise((res) => web._server.once('listening', res));
  t.after(() => web.close());
  return { web, stores, manager, notes, grants, killedShells, pings, moves, port: web._server.address().port };
}

async function page(r, workspaceId) {
  const ws = new WebSocket(`ws://127.0.0.1:${r.port}/`);
  const frames = [];
  const waiting = new Set();
  const wake = () => { for (const res of waiting) res(); waiting.clear(); };
  ws.on('message', (raw) => { frames.push(JSON.parse(raw)); wake(); });
  ws.on('close', wake);
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  const send = (frame) => ws.send(JSON.stringify(frame));
  const find = async (pred) => {
    for (;;) {
      const hit = frames.find(pred);
      if (hit) return hit;
      if (ws.readyState !== WebSocket.OPEN) return null;
      await new Promise((res) => { waiting.add(res); });
    }
  };
  let seq = 0;
  const invoke = async (channel, ...args) => {
    const id = `q${++seq}`;
    send({ t: 'invoke', id, channel, args });
    const f = await find((x) => x.t === 'reply' && x.id === id);
    assert.strictEqual(f.ok, true, `${channel}: ${f.error}`);
    return f.value;
  };
  const answer = async (response, n = 0) => {
    const dialogs = () => frames.filter((f) => f.t === 'dialog-show');
    const d = await find((f) => f === dialogs()[n]);
    send({ t: 'dialog-reply', dialogId: d.dialogId, value: { response } });
    return d.opts;
  };
  send({ t: 'hello', workspaceId });
  await find((f) => f.t === 'welcome');
  const [conn] = [...r.web._workspaceConns.get(workspaceId)].slice(-1);
  const events = (channel) => frames.filter((f) => f.t === 'event' && f.channel === channel).map((f) => f.args);
  return { ws, send, find, invoke, answer, events, conn, frames };
}

const CHANNELS = [
  {
    label: 'close a note', channel: 'notifications:handled',
    args: (r) => [r.noteId, 'did it'], granted: (v) => assert.strictEqual(v.ok, true),
    effect: (r) => r.stores.notifications.list()[0].closedState, before: undefined, after: 'handled',
    refusal: 'a note cannot be closed or reopened from this connection',
  },
  {
    label: 'reopen a note', channel: 'notifications:reopen',
    seed: (r) => r.stores.notifications.handled(r.noteId, ''),
    args: (r) => [r.noteId], granted: (v) => assert.strictEqual(v.ok, true),
    effect: (r) => r.stores.notifications.list()[0].closedState, before: 'handled', after: undefined,
    refusal: 'a note cannot be closed or reopened from this connection',
  },
  {
    label: 'read the sandbox setup log', channel: 'sandbox:bootstrapLog',
    args: () => ['b1'], granted: (v) => assert.deepStrictEqual(v, { text: 'apt-get ok\n', truncated: false }),
    refusal: 'the setup log is not readable from this connection',
  },
  {
    label: 'set lead exec grants', channel: 'team:setLeadExecGrants',
    args: () => ['shop', false], granted: (v) => assert.deepStrictEqual(v, { ok: true, team: { name: 'shop' } }),
    effect: (r) => r.grants.length, before: 0, after: 1,
    refusal: 'whether a lead may give its team\'s exec commands to seats cannot be set from this connection',
  },
  {
    label: 'call a plugin method marked operator', channel: 'plugin:invoke',
    args: () => ['probe', 'ping', []], granted: (v) => assert.deepStrictEqual(v, { ok: true, pinged: 1 }),
    effect: (r) => r.pings.length, before: 0, after: 1,
    refusal: 'plugin method not available on this surface',
  },
];

for (const row of CHANNELS) {
  test(`isOperator gate: ${row.label}: granted to a page that can type into seats, refused once it cannot`, async (t) => {
    const r = await rig(t);
    r.noteId = r.stores.notifications.add({ from: 'here', body: 'which?', workspaceId: 'ws-a', kind: 'shout', ask: true }).id;
    if (row.seed) row.seed(r);
    const c = await page(r, 'ws-a');
    const handler = r.web._handlers.get(row.channel);
    c.conn.authed = false;
    assert.deepStrictEqual(await handler(c.conn.senderToken, ...row.args(r)), { ok: false, error: row.refusal });
    if (row.effect) assert.strictEqual(row.effect(r), row.before, 'the refused call changed nothing');
    c.conn.authed = true;
    row.granted(await c.invoke(row.channel, ...row.args(r)));
    if (row.effect) assert.strictEqual(row.effect(r), row.after);
  });
}

test('isOperator gate: a capable page sees requests from every workspace; one without the capability only its own', async (t) => {
  const r = await rig(t);
  const c = await page(r, 'ws-a');
  assert.deepStrictEqual((await c.invoke('requests:snapshot', {})).requests.map((x) => x.name), ['here', 'there']);
  assert.strictEqual((await c.invoke('requests:count')).open, 2);
  c.conn.authed = false;
  assert.deepStrictEqual(r.web._handlers.get('requests:snapshot')(c.conn.senderToken, {}).requests.map((x) => x.name), ['here']);
  assert.strictEqual(r.web._handlers.get('requests:count')(c.conn.senderToken).open, 1);
});

test('reveal: a request row for a seat in another workspace moves this page there with the seat remembered', async (t) => {
  const r = await rig(t);
  r.manager.sessions.set('there', { name: 'there', workspaceId: 'ws-b' });
  const c = await page(r, 'ws-a');
  const other = await page(r, 'ws-a');
  assert.deepStrictEqual(await c.invoke('session:reveal', 'there'), { ok: true });
  assert.deepStrictEqual(c.events('open-workspace'), [['ws-b']]);
  assert.strictEqual(r.stores.workspaces.get('ws-b').view.activeSession, 'there');
  assert.deepStrictEqual(await c.invoke('session:reveal', 'nobody'), { ok: false, error: 'no session named nobody' });
  await other.invoke('workspace:current');
  assert.deepStrictEqual(other.events('open-workspace'), [], 'only the page that asked moves');
});

function seedDoomed(r) {
  for (const name of ['old-1', 'old-2']) {
    r.stores.persistence.upsert({ name, type: 'claude', cwd: '/tmp', workspaceId: 'ws-b' });
    r.stores.persistence.setArchived(name, true);
  }
  r.stores.persistence.upsert({ name: 'keeper', type: 'claude', cwd: '/tmp', workspaceId: 'ws-a' });
  r.stores.envScopes.set('ws-b', 'TOKEN', 'x', true);
}
const wsIds = (r) => r.stores.workspaces.list().map((w) => w.id);

test('workspace delete: refused with no dialog and no change without the capability', async (t) => {
  const r = await rig(t);
  seedDoomed(r);
  const c = await page(r, 'ws-a');
  c.conn.authed = false;
  assert.deepStrictEqual(await r.web._handlers.get('workspace:delete')(c.conn.senderToken, 'ws-b'),
    { ok: false, error: 'a workspace cannot be deleted from this connection' });
  assert.strictEqual(c.conn.pendingDialogs.size, 0);
  assert.deepStrictEqual(wsIds(r), ['ws-a', 'ws-b', 'ws-c']);
  assert.ok(r.stores.persistence.get('old-1'));
});

test('workspace delete: the page confirms with the desktop copy, then records, workspace, env scope and shells go and pages on it move', async (t) => {
  const r = await rig(t);
  seedDoomed(r);
  assert.strictEqual(Object.keys(r.stores.envScopes.getScope('ws-b')).length, 1, 'ENTER: the workspace has a scoped variable');
  const c = await page(r, 'ws-a');
  const onIt = await page(r, 'ws-b');
  const cancelled = c.invoke('workspace:delete', 'ws-b');
  const opts = await c.answer(1);
  assert.strictEqual(opts.message, 'Delete workspace "Beta"?');
  assert.strictEqual(opts.detail, deleteWorkspaceDetail(0, 2, 0));
  assert.deepStrictEqual([opts.buttons, opts.defaultId, opts.cancelId], [['Delete', 'Cancel'], 1, 1]);
  assert.deepStrictEqual(await cancelled, { ok: false, canceled: true });
  assert.deepStrictEqual(wsIds(r), ['ws-a', 'ws-b', 'ws-c'], 'Cancel deletes nothing');

  const done = c.invoke('workspace:delete', 'ws-b');
  await c.answer(0, 1);
  assert.deepStrictEqual(await done, { ok: true, kept: [] });
  assert.deepStrictEqual(wsIds(r), ['ws-a', 'ws-c']);
  assert.deepStrictEqual(r.stores.persistence.list().map((e) => e.name), ['keeper']);
  assert.strictEqual(Object.keys(r.stores.envScopes.getScope('ws-b')).length, 0);
  assert.deepStrictEqual(r.killedShells, ['ws-b']);
  await onIt.find((f) => f.channel === 'open-workspace');
  assert.deepStrictEqual(onIt.events('open-workspace'), [['ws-a']]);
  assert.deepStrictEqual(c.events('open-workspace'), [], 'a page on another workspace stays');
  assert.deepStrictEqual(await c.invoke('workspace:delete', 'ws-b'), { ok: false, error: 'no such workspace' });
});

test('workspace delete: a kept worktree is named on the page before it moves', async (t) => {
  const r = await rig(t);
  const c = await page(r, 'ws-b');
  r.manager.purgeWorkspace = async () => ({ killed: [], dropped: [], kept: [{ name: 'hand-1', path: '/wt/1', why: 'uncommitted work' }] });
  const done = c.invoke('workspace:delete', 'ws-b');
  await c.answer(0);
  const opts = await c.answer(0, 1);
  assert.strictEqual(opts.message, '1 worktree(s) were kept and their seats stay archived: hand-1 (/wt/1: uncommitted work)');
  assert.deepStrictEqual(c.events('open-workspace'), []);
  assert.strictEqual((await done).kept.length, 1);
  assert.deepStrictEqual(c.events('open-workspace'), [['ws-a']]);
});

test('finished notice: sent as the desktop raises it — owning page unfocused or absent, turn ended, turn not failed', async (t) => {
  const r = await rig(t);
  const owner = await page(r, 'ws-a');
  const other = await page(r, 'ws-b');
  const seat = (over) => r.manager.sessions.set('here', { name: 'here', workspaceId: 'ws-a', activityState: 'thinking', ...over });
  const fence = async () => { await owner.invoke('workspace:current'); await other.invoke('workspace:current'); return [owner.events('session-finished').length, other.events('session-finished').length]; };

  owner.send({ t: 'visible', visible: true });
  await fence();
  seat(); r.manager._emitActivity('here', 'idle', true);
  assert.deepStrictEqual(await fence(), [0, 0], 'the operator is looking at that workspace');

  owner.send({ t: 'visible', visible: false });
  await fence();
  seat(); r.manager._emitActivity('here', 'idle', false);
  seat({ turnFailed: true }); r.manager._emitActivity('here', 'idle', true);
  assert.deepStrictEqual(await fence(), [0, 0], 'a mid-turn idle and a failed turn are not a finish');
  r.web.notify({ title: 'here turn failed', body: 'why', silent: false, page: 'turn-failed' });
  assert.deepStrictEqual(await fence(), [0, 0], 'a failed turn is still not a finish');
  assert.strictEqual(other.events('node-notice').length, 1, 'and is one node notice');

  seat(); r.manager._emitActivity('here', 'idle', true);
  assert.deepStrictEqual(await fence(), [1, 1]);
  const [[name, first]] = other.events('session-finished');
  assert.strictEqual(name, 'here');
  assert.strictEqual(typeof first, 'number');
  assert.deepStrictEqual(owner.events('session-finished'), [['here', first]], 'every page gets the same id for one finish');

  owner.conn.authed = false;
  seat(); r.manager._emitActivity('here', 'idle', true);
  await other.invoke('workspace:current');
  assert.strictEqual(other.events('session-finished').length, 2);
  assert.notStrictEqual(other.events('session-finished')[1][1], first, 'a later finish gets its own id');
  assert.strictEqual(owner.events('session-finished').length, 1, 'a page without the capability gets none');
  const before = other.events('session-finished').length;
  r.web.notify({ title: 'here needs you', body: 'x' });
  await other.invoke('workspace:current');
  assert.strictEqual(other.events('session-finished').length, before, 'only a finish crosses; attention has its own event');
});

test('finished notice: headless hands its notifications to the web host, and the renderer raises them with a click to the inbox', () => {
  const headless = fs.readFileSync(path.join(REPO, 'headless-main.js'), 'utf8');
  assert.match(headless, /function notifyOS\(opts\) \{\n[^\n]*\n\s*if \(webHost\) webHost\.notify\(opts\);/);
  assert.match(headless, /\n {4}notifyOS,\n/);
  assert.match(headless, /createHeadlessRestart\(\{\n {2}notifyOS,\n/);
  const src = fs.readFileSync(path.join(REPO, 'renderer', 'renderer.js'), 'utf8');
  const hit = /function openRequestsFromNotice\(\) \{[\s\S]*?window\.api\.onSessionFinished\([\s\S]*?\n\}\);/.exec(src);
  assert.ok(hit, 'ENTER: the renderer subscribes');
  const { finishedNotice, createWebNotifier } = require('../renderer/lib/web-notify');
  const made = [];
  const N = function (title, opts) { this.title = title; this.opts = opts; made.push(this); };
  N.permission = 'granted';
  let cb = null;
  const did = [];
  new Function('window', 'webNotifier', 'finishedNotice', 'inboxDrawer', hit[0])(
    { api: { onSessionFinished: (f) => { cb = f; } }, focus: () => did.push('focus') },
    createWebNotifier({ Notification: N }), finishedNotice, { openDrawer: () => did.push('inbox') });
  cb('shop-hand', 7);
  cb('shop-hand', 7);
  cb('shop-hand', 8);
  const body = 'Agent completed a turn.';
  assert.deepStrictEqual(made.map((n) => [n.title, n.opts]), [
    ['shop-hand finished', { body, tag: 'clx-finished-shop-hand-7' }],
    ['shop-hand finished', { body, tag: 'clx-finished-shop-hand-7' }],
    ['shop-hand finished', { body, tag: 'clx-finished-shop-hand-8' }],
  ], 'one finish coalesces across pages; the next finish is a new notice');
  made[0].onclick();
  assert.deepStrictEqual(did, ['focus', 'inbox']);

  const node = /window\.api\.onNodeNotice\([\s\S]*?\n\}\);/.exec(src);
  assert.ok(node, 'ENTER: the renderer subscribes to node notices');
  const { nodeNotice } = require('../renderer/lib/web-notify');
  made.length = 0;
  did.length = 0;
  let onNode = null;
  new Function('window', 'webNotifier', 'nodeNotice', 'inboxDrawer', 'openRequestsFromNotice', node[0])(
    { api: { onNodeNotice: (f) => { onNode = f; } }, focus: () => did.push('focus') },
    createWebNotifier({ Notification: N }), nodeNotice, { openDrawer: () => did.push('inbox') }, () => did.push('inbox'));
  onNode({ kind: 'turn-failed', title: 'shop-hand failed', body: 'overloaded' }, 9);
  assert.deepStrictEqual(made.map((n) => [n.title, n.opts.body]), [['shop-hand failed', 'overloaded']]);
  made[0].onclick();
  assert.deepStrictEqual(did, ['focus']);
});

test('closed door: the lead exec grants setting is written by the shared IPC handler alone', () => {
  const out = execFileSync('git', ['grep', '-l', '-E', '[sS]et(Team)?LeadExecGrants', '--', '*.js', ':!test/**', ':!web-dist/**'], { timeout: 30000, killSignal: 'SIGKILL', cwd: REPO, encoding: 'utf8' });
  assert.deepStrictEqual(out.split('\n').filter(Boolean).sort(), ['api-contract.js', 'engine.js', 'ipc-handlers.js', 'renderer/popovers/team-roles-popover.js', 'team-manifest.js'],
    'no intent, exec command, clodexctl verb, remote route or plugin API names it');
});

test('the lead exec grants row in the team popover is shown on every surface', () => {
  const popover = fs.readFileSync(path.join(REPO, 'renderer', 'popovers', 'team-roles-popover.js'), 'utf8');
  const html = fs.readFileSync(path.join(REPO, 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<label class="team-roles-lead-exec" id="team-roles-lead-exec-row"><input type="checkbox" id="team-roles-lead-exec-grants">/);
  assert.match(popover, /teamSetLeadExecGrants\(name, on\)/, 'ENTER: the checkbox saves through the shared API');
  assert.doesNotMatch(popover, /__CLODEX_WEB__|team-roles-lead-exec-row/);
});

test('node notice: only a failed turn and a given-up restart wait cross, cut to size, to pages that may write', async (t) => {
  const r = await rig(t);
  const owner = await page(r, 'ws-a');
  const other = await page(r, 'ws-b');
  owner.conn.authed = false;
  const stranger = new WebSocket(`ws://127.0.0.1:${r.port}/`);
  const strangerGot = [];
  stranger.on('message', (raw) => strangerGot.push(JSON.parse(raw)));
  const closed = new Promise((res) => stranger.once('close', res));
  await new Promise((res, rej) => { stranger.once('open', res); stranger.once('error', rej); });
  const fence = () => other.invoke('workspace:current');
  await fence();

  r.web.notify({ title: 'T'.repeat(500), body: 'B'.repeat(500), page: 'turn-failed' });
  await fence();
  assert.strictEqual(other.events('node-notice').length, 1, 'ENTER: the failed turn crossed');
  const [[first, id]] = other.events('node-notice');
  assert.deepStrictEqual(first, { kind: 'turn-failed', title: 'T'.repeat(120), body: 'B'.repeat(300) });
  assert.strictEqual(typeof id, 'number');

  r.web.notify({ page: 'restart-gave-up' });
  await fence();
  assert.deepStrictEqual(other.events('node-notice')[1][0], { kind: 'restart-gave-up', title: '', body: '' });

  r.web.notify({ title: 'a', body: 'b', page: 'other' });
  r.web.notify({ title: 'a', body: 'b' });
  r.web.notify({ title: 'here finished', body: 'b', finished: 'here' });
  await fence();
  assert.strictEqual(other.events('session-finished').length, 1, 'ENTER: the finished notice was delivered');
  assert.strictEqual(other.events('node-notice').length, 2);
  const ownerClosed = new Promise((res) => owner.ws.once('close', res));
  owner.send({ t: 'visible', visible: true });
  stranger.send(JSON.stringify({ t: 'visible', visible: true }));
  await Promise.all([ownerClosed, closed]);
  assert.deepStrictEqual(owner.events('node-notice'), [], 'a page without the capability gets none');
  assert.deepStrictEqual(strangerGot, []);
});

test('accounts:move-by-model: a page that may not type into seats is cut off before the handler', async (t) => {
  const r = await rig(t);
  const c = await page(r, 'ws-a');
  assert.deepStrictEqual(await c.invoke('accounts:move-by-model', { model: 'opus', label: 'blue' }), { ok: true });
  assert.strictEqual(r.moves.length, 1, 'ENTER: the channel reaches the sweep');
  c.conn.authed = false;
  const closed = new Promise((res) => c.ws.once('close', res));
  c.send({ t: 'invoke', id: 'x', channel: 'accounts:move-by-model', args: [{ model: 'opus', label: 'blue' }] });
  const answered = c.find((f) => f.t === 'reply' && f.id === 'x').then((f) => (f ? 'answered' : 'cut off'));
  assert.strictEqual(await Promise.race([closed.then(() => 'cut off'), answered]), 'cut off');
  assert.strictEqual(r.moves.length, 1);
});
