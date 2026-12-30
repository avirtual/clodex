'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { twinPeerLabel } = require('../session-manager');
const { createDialerLog } = require('../offer-directory');
const { enqueueOutbox, claimOutbox, markOutboxOrigin } = require('../peer-outbox');

const NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const START = Date.UTC(2026, 0, 5, 12, 0, 0);

function rig(t, { peers = [], known = ['oldlabel'], over = {} } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const root = mkTmpRoot('clx-dm-queued-');
  for (const label of known) markOutboxOrigin(root, label);
  const dialers = createDialerLog({ now: () => Date.now() });
  const lines = [];
  const log = {};
  for (const level of ['info', 'warn', 'error', 'debug']) log[level] = (...a) => lines.push([level, ...a]);
  const m = mk({
    AGENT_NAME_RE: NAME_RE, OUTBOX_DIR: root, SELF_LABEL: 'here', enqueueOutbox, log,
    getPeerManager: () => ({ statuses: () => peers, get: () => null }),
    getDialers: () => dialers,
    ...over,
  });
  t.after(() => { if (m._peerHeldSweep) clearInterval(m._peerHeldSweep); });
  const told = [];
  m._injectText = (s, text, opts) => { told.push([s.name, text, opts]); };
  m._broadcast = () => {};
  m.sessions.set('alpha', { name: 'alpha', agentType: 'claude', workspaceId: 'w' });
  const dm = (target, extra = {}) => m._handleIntent('alpha', { type: 'dm', target, body: 'made-up text', ...extra });
  return { m, root, dialers, lines, told, dm, wait: (ms) => t.mock.timers.setTime(Date.now() + ms) };
}

const LINE_ATTACHED = ['info', 'peer', "outbox dm from alpha to bravo queued for label 'oldlabel' (attached)"];
const LINE_NOT_ATTACHED = ['info', 'peer', "outbox dm from alpha to bravo queued for label 'oldlabel' (not attached)"];

test('a label whose last hello is inside the window: queued, no notice, one info line', async (t) => {
  const r = rig(t);
  r.dialers.note('oldlabel');
  r.wait(44999);
  await r.dm('bravo@oldlabel');
  assert.deepStrictEqual(r.told, []);
  assert.deepStrictEqual(r.lines, [LINE_ATTACHED]);
  assert.strictEqual(claimOutbox(r.root, 'oldlabel').length, 1);
});

for (const [ms, age] of [[45000, 'under 1m'], [59999, 'under 1m'], [60000, '1m'], [3 * 3600000 + 5000, '3h'], [47 * 3600000, '47h'], [48 * 3600000, '2d']]) {
  test(`a label last heard ${ms} ms ago, told as ${age}: one notice with that age, one info line`, async (t) => {
    const r = rig(t);
    r.dialers.note('oldlabel');
    r.dialers.note('newlabel');
    r.wait(ms);
    await r.dm('bravo@oldlabel');
    assert.deepStrictEqual(r.told, [['alpha',
      `[agent:dm] queued for bravo@oldlabel: no node carrying the label 'oldlabel' is attached now (last seen ${age} ago). It may be delivered when that label reconnects. Queued, not failed: do not send it again.`,
      { parkable: true }]]);
    assert.deepStrictEqual(r.lines, [LINE_NOT_ATTACHED]);
    assert.strictEqual(claimOutbox(r.root, 'oldlabel').length, 1);
  });
}

const NOTICE_NO_AGE = "[agent:dm] queued for bravo@oldlabel: no node carrying the label 'oldlabel' is attached now. It may be delivered when that label reconnects. Queued, not failed: do not send it again.";

test('a known dial-in with no hello on record: the notice without the parenthesis', async (t) => {
  const r = rig(t);
  r.dialers.note('newlabel');
  await r.dm('bravo@oldlabel');
  assert.deepStrictEqual(r.told, [['alpha', NOTICE_NO_AGE, { parkable: true }]]);
  assert.deepStrictEqual(r.lines, [LINE_NOT_ATTACHED]);
});

test('a repeat by its ref is queued again as before, with a second info line and no second notice', async (t) => {
  const r = rig(t);
  await r.dm('bravo@oldlabel', { ref: 'r1' });
  await r.dm('bravo@oldlabel', { ref: 'r1' });
  assert.deepStrictEqual(r.told.map((x) => x[1]), [NOTICE_NO_AGE]);
  assert.deepStrictEqual(r.lines, [LINE_NOT_ATTACHED, LINE_NOT_ATTACHED]);
  assert.deepStrictEqual(claimOutbox(r.root, 'oldlabel').map((x) => x.ref), ['r1', 'r1']);
  await r.dm('bravo@oldlabel', { ref: 'r2' });
  assert.deepStrictEqual(r.told.map((x) => x[1]), [NOTICE_NO_AGE, NOTICE_NO_AGE], 'another ref is another message');
});

test('a claim right after the enqueue takes the dm once and tells the sender nothing more', async (t) => {
  const r = rig(t);
  await r.dm('bravo@oldlabel');
  r.dialers.note('oldlabel');
  assert.deepStrictEqual(claimOutbox(r.root, 'oldlabel').map((x) => [x.from, x.to, x.body]), [['alpha', 'bravo', 'made-up text']]);
  assert.deepStrictEqual(claimOutbox(r.root, 'oldlabel'), []);
  assert.deepStrictEqual(r.told.map((x) => x[1]), [NOTICE_NO_AGE]);
  assert.deepStrictEqual(r.lines, [LINE_NOT_ATTACHED]);
});

test('a label never seen: the no-route bounce, no info line', async (t) => {
  const r = rig(t);
  await r.dm('bravo@never');
  assert.deepStrictEqual(r.told, [['alpha',
    "[agent:dm] no route to 'bravo@never' — peer 'never' is not configured, has never contacted this box, and no hub advertises it.",
    { parkable: true }]]);
  assert.deepStrictEqual(r.lines, []);
});

test('an offline configured peer row: the held notice, no info line', async (t) => {
  const r = rig(t, { peers: [{ id: 'p1', label: 'boxlabel', online: false, caps: ['dm'] }] });
  await r.dm('bravo@boxlabel', { ref: 'r1' });
  assert.deepStrictEqual(r.told, [['alpha',
    "[agent:dm] peer 'boxlabel' is offline — held; sent when it reconnects (dropped if this host restarts or boxlabel stays offline 10 min). (ref r1)",
    { parkable: true }]]);
  assert.deepStrictEqual(r.lines, []);
});

test('a ticket hand gets the notice as it gets the held notice; a sender on a peer gets neither, and its outbox enqueue is refused as before', async (t) => {
  const r = rig(t, { peers: [{ id: 'p1', label: 'boxlabel', online: false, caps: ['dm'] }] });
  r.m.sessions.set('hand-1', { name: 'hand-1', agentType: 'claude', workspaceId: 'w', ephemeral: true });
  await r.m._handleIntent('hand-1', { type: 'dm', target: 'bravo@boxlabel', body: 'x' });
  await r.m._handleIntent('hand-1', { type: 'dm', target: 'bravo@oldlabel', body: 'x' });
  assert.deepStrictEqual(r.told.map(([to, text, opts]) => [to, text.slice(0, 36), opts]), [
    ['hand-1', "[agent:dm] peer 'boxlabel' is offlin", { parkable: true }],
    ['hand-1', '[agent:dm] queued for bravo@oldlabel', { parkable: true }],
  ]);
  r.told.length = 0;
  assert.strictEqual(r.m._gatedDeliver('bravo@boxlabel', 'carol@lap', 'x', false).queued, true);
  assert.match(r.m._gatedDeliver('bravo@oldlabel', 'carol@lap', 'x', false).error, /^could not queue for bravo@oldlabel: bad ref /, 'the outbox has never taken a sender on a peer');
  assert.deepStrictEqual(r.told, []);
  assert.deepStrictEqual(r.lines, [
    ['info', 'peer', "outbox dm from hand-1 to bravo queued for label 'oldlabel' (not attached)"],
  ]);
});

test('a dm relayed through a hub logs the enqueue under the hub label and keeps its relay notice', async (t) => {
  const r = rig(t, { known: ['hublabel'] });
  r.dialers.note('hublabel');
  r.m._setRelayRoster('hublabel', [{ name: 'bravo', origin: 'spokelabel', type: 'claude' }]);
  await r.dm('bravo@spokelabel');
  assert.deepStrictEqual(r.told.map((x) => x[1]), [
    '[agent:dm] relayed via hublabel → bravo@spokelabel (best-effort; no delivery receipt, held for a warm/active recipient).']);
  assert.deepStrictEqual(r.lines, [['info', 'peer', "outbox dm from alpha to bravo queued for label 'hublabel' (attached)"]]);
});

test('two configured peers under one label: one warning per label, and the first row is still used', async (t) => {
  const peers = [
    { id: 'p1', label: 'twin', online: false, caps: ['dm'] },
    { id: 'p2', label: 'Twin', online: true, caps: ['dm'] },
    { id: 'p3', label: 'single', online: false, caps: ['dm'] },
  ];
  const r = rig(t, { peers });
  await r.dm('bravo@single');
  assert.deepStrictEqual(r.lines, []);
  assert.strictEqual(r.m._isDmReachable('bravo@twin'), true);
  await r.dm('bravo@twin');
  await r.dm('bravo@TWIN');
  assert.deepStrictEqual(r.lines, [['warn', 'peer', "two configured peers carry the label 'twin'; the first is used"]]);
  assert.deepStrictEqual([...r.m._peerHeld].map(([id, held]) => [id, held.length]), [['p3', 1], ['p1', 2]]);
});

test('a ticket assignee and a runner name on a doubled label warn through the same once-per-label mark', (t) => {
  const peers = [
    { id: 'p1', label: 'twin', online: true, caps: ['dm'] },
    { id: 'p2', label: 'twin', online: true, caps: ['dm'] },
  ];
  const r = rig(t, { peers });
  assert.strictEqual(r.m._runnerPeerStatus('twin').id, 'p1');
  assert.strictEqual(r.m._resolveRemoteAssignee('bravo@twin'), 'bravo@twin');
  assert.deepStrictEqual(r.lines, [['warn', 'peer', "two configured peers carry the label 'twin'; the first is used"]]);
});

test('twinPeerLabel names a label two rows are advertised under, by label, host or id, and nothing else', () => {
  const rows = [{ id: 'p1', label: 'one' }, { id: 'p2', host: 'ONE' }, { id: 'p3', label: 'two' }, { id: 'one', label: 'three' }];
  assert.strictEqual(twinPeerLabel(rows, 'One'), 'one');
  assert.strictEqual(twinPeerLabel(rows, 'two'), null);
  assert.strictEqual(twinPeerLabel(rows, 'three'), null);
  assert.strictEqual(twinPeerLabel([], 'one'), null);
  assert.strictEqual(twinPeerLabel(rows, undefined), null);
});
