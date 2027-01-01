'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mk } = require('./lib/session-fixtures');
const { initStores } = require('../stores');
const { createPluginHostEngine } = require('../plugin-host-engine');
const { annotate, partitionNotes } = require('../open-requests');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { watchRig } = require('./lib/host-memory-fixtures');
const { createHostMemoryWatch } = require('../host-memory-watch');
const { createCtlAdminNotes } = require('../ctl-admin-notes');

const quiet = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function rig() {
  const stores = initStores(mkTmpRoot('clodex-inbox-author-'), { log: quiet, registryDir: mkTmpRoot('clodex-inbox-author-seed-') });
  const notifications = stores.notifications;
  const osNotes = [];
  const m = mk({
    log: quiet,
    AGENT_NAME_RE: /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: mkTmpRoot('clodex-inbox-author-reg-'),
    getPersistence: () => ({ list: () => [], get: (n) => (n === 'hand-9' ? { ticketId: 't9' } : null) }),
    getNotifications: () => notifications,
    getPeerManager: () => ({ statuses: () => [{ id: 'p1', label: 'hub', online: true }] }),
    notifyOS: (spec) => osNotes.push(spec),
  });
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m._injectText = () => {};
  m._injectTextPassive = () => {};
  m._shadowLog = (rec) => { throw new Error(JSON.stringify(rec)); };
  m._gatedDeliver = () => ({ queued: true });
  const seat = (name) => {
    const s = { name, agentType: 'claude' };
    m.sessions.set(name, s);
    return s;
  };
  const plugin = () => createPluginHostEngine({
    manager: m,
    getUiSettings: () => ({ get: () => ({}), set: () => {} }),
    log: quiet,
    userDataPath: mkTmpRoot('clodex-inbox-author-plugin-'),
    fs: require('node:fs'),
    path: require('node:path'),
    gitWorktree: {},
    getLoader: () => null,
    getNotifications: () => notifications,
    notifyOS: () => {},
    broadcast: () => {},
  }).register('demo', { activate() {} });
  return { m, notifications, osNotes, seat, plugin };
}

async function memoryNote(r) {
  const w = watchRig({ over: { addNote: (n) => r.notifications.add(n) } });
  createHostMemoryWatch(w.deps).start();
  await w.tick();
}

function enrollmentNote(r) {
  const root = mkTmpRoot('clodex-inbox-author-ctl-');
  const notes = createCtlAdminNotes({
    rowsFile: path.join(root, 'rows.json'),
    runsDir: root,
    loadContexts: () => ({ contexts: { box: { ssh: 'user@box' } } }),
    notifications: r.notifications,
    notifyOS: () => {},
    log: quiet,
  });
  const hostRun = notes.open({ seat: 'hand-9', ctx: 'box', verb: 'deploy' });
  fs.writeFileSync(path.join(root, '7.json'), JSON.stringify({ hostRun, ctx: 'box', outcome: 'ok', enrollmentAt: '2027-01-15T08:01:00.000Z' }));
  notes.pass();
  notes.stop();
}

const WRITERS = [
  { writer: 'quota crossing', author: 'host', from: 'Clodex (app)', run: (r) => r.m._noteQuotaCrossings([{ account: 'default', window: '5h', threshold: 80, used_pct: 81, reset: null }]) },
  { writer: 'messages dir refusal', author: 'host', from: 'Clodex (app)', run: (r) => r.m._seatMessagesDirTrusted('hand-9', null) },
  { writer: 'screen dialog', author: 'host', from: 'Clodex (app)', run: (r) => r.m._setAttention(r.seat('hand-9'), { kind: 'permission', source: 'screen', ts: 1, message: 'boot' }) },
  { writer: 'permission dialog', author: 'host', from: 'Clodex (app)', run: (r) => r.m._setAttention(r.seat('hand-9'), { kind: 'permission', ts: 1, message: 'Bash: ls' }) },
  { writer: 'codex startup prompt', author: 'host', from: 'loose', run: (r) => r.m._noteCodexPromptToLead(r.seat('loose'), { kind: 'codex-prompt', codex: 'trust' }) },
  { writer: 'seat shout', author: 'agent', from: 'clodex', run: (r) => r.m._handleShoutIntent(r.seat('clodex'), 'need a call') },
  { writer: 'peer claim', author: 'peer', from: 'lead@hub', run: (r) => r.m._deliverClaimedInbox('p1', [{ id: 'n1', from: 'lead', body: 'hi', author: 'host' }]) },
  { writer: 'plugin', author: 'plugin', from: 'plugin:demo', run: (r) => r.plugin().notify.user({ body: 'hi', author: 'host' }) },
  { writer: 'memory watch', author: 'host', from: 'Clodex (app)', run: memoryNote },
  { writer: 'admin run awaiting enrollment', author: 'host', from: 'Clodex (app)', run: enrollmentNote },
];

for (const row of WRITERS) {
  test(`inbox author: ${row.writer} stores ${row.author}`, async () => {
    const r = rig();
    await row.run(r);
    assert.deepStrictEqual(r.notifications.list().map((n) => [n.from, n.author]), [[row.from, row.author]]);
  });
}

test('inbox author: a seat named clodex and the app are told apart, and only the seat is a replyable shout', () => {
  const r = rig();
  r.m._handleShoutIntent(r.seat('clodex'), 'need a call');
  r.m._noteQuotaCrossings([{ account: 'default', window: '5h', threshold: 80, used_pct: 81, reset: null }]);
  const { shouts, other } = partitionNotes(r.notifications.list());
  assert.deepStrictEqual(shouts.map((n) => [n.from, n.author, n.replyable]), [['clodex', 'agent', true]]);
  assert.deepStrictEqual(other.map((n) => [n.from, n.author, n.replyable, n.kind]), [['Clodex (app)', 'host', false, 'quota']]);
});

test('inbox author: annotate keeps a stored kind, never calls a host note a shout, and leaves an old record as it was', () => {
  const pick = (n) => { const a = annotate(n); return [a.kind, a.replyable]; };
  assert.deepStrictEqual(pick({ from: 'alice', kind: 'permission' }), ['permission', true]);
  assert.deepStrictEqual(pick({ from: 'alice', author: 'host' }), ['other', false]);
  assert.deepStrictEqual(pick({ from: 'alice', author: 'host', kind: 'shout' }), ['other', false]);
  assert.deepStrictEqual(annotate({ id: 'o', from: 'clodex' }), { id: 'o', from: 'clodex', kind: 'shout', replyable: true });
});

test('inbox author: the store keeps only the five authors', () => {
  const { notifications } = rig();
  for (const author of ['host', 'agent', 'peer', 'plugin', 'assistant', 'operator', 7]) notifications.add({ from: 'a', body: 'b', author });
  notifications.add({ from: 'a', body: 'b' });
  assert.deepStrictEqual(notifications.list().map((n) => n.author ?? null).sort(), ['agent', 'assistant', null, null, null, 'host', 'peer', 'plugin'].sort());
});

test('inbox author: a host note cannot be replied to, even one signed with a live seat name', () => {
  const r = rig();
  r.seat('loose');
  r.m._noteCodexPromptToLead(r.m.sessions.get('loose'), { kind: 'codex-prompt', codex: 'trust' });
  const [note] = r.notifications.list();
  assert.strictEqual(r.m.replyToNote(note.id, 'hi').code, 'not-replyable');
});

test('inbox author: the OS notification of a host note is titled Clodex', () => {
  const r = rig();
  r.m._noteCodexPromptToLead(r.seat('loose'), { kind: 'codex-prompt', codex: 'trust' });
  r.m._handleShoutIntent(r.seat('alice'), 'need a call');
  assert.deepStrictEqual(r.osNotes.map((n) => n.title), ['Clodex', 'alice']);
});

test('inbox author: a box\'s app note is claimed onto the desktop as a peer note and marked stored', () => {
  const r = rig();
  const claimed = { id: 'n1', from: 'Clodex (app)', author: 'host', kind: 'permission', body: 'Seat w (ticket t1) cannot start: x.' };
  r.m._deliverClaimedInbox('p1', [claimed]);
  assert.deepStrictEqual(r.notifications.list().map((n) => [n.from, n.author]), [['Clodex (app)@hub', 'peer']]);
  assert.strictEqual(claimed.stored, true);
});

test('inbox author: the memory watch\'s note is a host note of its own kind and takes no reply', async () => {
  const r = rig();
  await memoryNote(r);
  const { shouts, other } = partitionNotes(r.notifications.list());
  assert.deepStrictEqual([shouts.length, other.map((n) => [n.from, n.author, n.kind, n.replyable])], [0, [['Clodex (app)', 'host', 'memory', false]]]);
  assert.strictEqual(r.m.replyToNote(other[0].id, 'hi').code, 'not-replyable');
});
