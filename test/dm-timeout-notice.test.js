'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { PeerConnection } = require('../peer-client');
const { RemoteServer } = require('../remote');
const { parseWithRegistry } = require('../intent-registry');
const { mk } = require('./lib/session-fixtures');
const { captureDeliverDm } = require('./lib/deliver-dm');

const { dmRefusalOutcome } = require('../dm-store');

const QUIET = { info() {}, warn() {}, error() {}, debug() {} };
const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');

async function rig(t, { version, urgent = false }) {
  const box = mk({ log: QUIET });
  const delivered = [];
  box._gatedDeliver = (to, from, body) => { delivered.push({ to, from, body }); return { queued: true }; };
  box._broadcast = () => {};
  box._remoteTaskDone = () => ({ ok: true, reply: 'filed', lead: 'alpha' });
  const server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    deliverDm: captureDeliverDm(box),
  });
  await server.start();
  t.after(() => server.stop());

  const realRequest = http.request;
  let drop = true;
  t.mock.method(http, 'request', function (opts, onResponse) {
    if (!drop || opts.path !== '/api/dm') return realRequest.call(http, opts, onResponse);
    drop = false;
    const req = realRequest.call(http, opts, () => {});
    const emit = req.emit.bind(req);
    req.emit = (name, ...args) => (name === 'response' ? (emit('timeout'), true) : emit(name, ...args));
    return req;
  });

  const conn = new PeerConnection({
    id: 'p-box', label: 'box', url: `http://127.0.0.1:${server.port}`, token: null, emit: () => {}, selfLabel: 'laptop',
    helloIntervalMs: 600000, log: () => {}, clock: () => 1000,
  });
  t.after(() => conn.stop());
  conn.hello = { version };

  const sender = mk({ log: QUIET });
  const notices = [];
  const outcomes = [];
  sender._injectText = (_s, text) => notices.push(text);
  sender._dmOutcome = (id, outcome) => outcomes.push([id, outcome]);
  const send = (ref, extra = {}) => new Promise((resolve) => {
    const observed = { hello: conn.hello, dm: (msg, cb) => conn.dm(msg, (r) => { cb(r); resolve(); }) };
    sender._sendFederatedDm(observed, 'box', { to: 'alpha', from: 'bob', body: 'hi', urgent, target: 'alpha@box', ref, dmId: 'd1', ...extra }, () => ({ name: 'bob' }));
  });
  return { send, notices, outcomes, delivered };
}

test('a dm the peer took before the timeout reads "may have arrived", and the repeat it spells is not delivered twice', async (t) => {
  const r = await rig(t, { version: '5.291.0', urgent: true });
  await r.send('r7');
  assert.deepStrictEqual(r.delivered, [{ to: 'alpha', from: 'bob@laptop', body: 'hi' }]);
  assert.deepStrictEqual(r.notices, [
    '[agent:dm] no answer from box in 5 seconds — your dm to alpha@box may have arrived. Repeating it with the same reference within 10 minutes of the first send is safe while that machine keeps running: `[agent:dm alpha@box urgent ref:r7] <message>`. (ref r7)',
  ]);
  assert.deepStrictEqual(r.outcomes, [['d1', 'unknown']]);

  const head = /`(\[agent:dm [^\]]+\]) <message>`/.exec(r.notices[0])[1];
  const typed = parseWithRegistry(`${head} hi`, `${head} hi`);
  assert.deepStrictEqual(typed, { type: 'dm', target: 'alpha@box', urgent: true, ref: 'r7', body: 'hi' });
  await r.send(typed.ref);
  assert.strictEqual(r.delivered.length, 1);
  assert.strictEqual(r.notices[1], '[agent:dm] box already had ref r7 from you — not redelivered (its first result stands).');
});

test('a timeout on a peer older than ref dedupe does not call a repeat safe', async (t) => {
  const r = await rig(t, { version: '5.125.0' });
  await r.send('r8');
  assert.deepStrictEqual(r.notices, [
    '[agent:dm] no answer from box in 5 seconds — your dm to alpha@box may have arrived. Its Clodex does not remove repeats, so sending it again can deliver it twice. (ref r8)',
  ]);
});

test('a task envelope that times out after it was sent may have arrived, with no dm head', async (t) => {
  const r = await rig(t, { version: '5.291.0' });
  await r.send('r9', { task: { kind: 'done', id: 't1' } });
  assert.deepStrictEqual(r.notices, ['[agent:dm] no answer from box in 5 seconds — your task report to alpha@box may have arrived. (ref r9)']);
});

function notify(resp, item) {
  const sender = mk({ log: QUIET });
  const notices = [];
  sender._injectText = (_s, text) => notices.push(text);
  sender._sendFederatedDm({ hello: { version: '5.291.0' }, dm: (_m, cb) => cb(resp) }, 'box', { to: 'alpha', from: 'bob', body: 'hi', target: 'alpha@box', ref: 'r1', ...item }, () => ({ name: 'bob' }));
  return notices;
}

test('a failure before the body was sent keeps the not-delivered wording', () => {
  assert.deepStrictEqual(notify({ ok: false, error: 'read ECONNRESET' }, {}), ['[agent:dm] NOT delivered to alpha@box: read ECONNRESET (ref r1)']);
  assert.deepStrictEqual(notify({ ok: false, error: 'timeout' }, { task: { kind: 'done', id: 't1' } }), ['[agent:dm] NOT delivered to alpha@box: timeout (ref r1)']);
});

test('a ticket message that may have arrived carries no dm to retype', async (t) => {
  const r = await rig(t, { version: '5.291.0' });
  await r.send('r10', { ticketMessage: true });
  assert.deepStrictEqual(r.notices, ['[agent:dm] no answer from box in 5 seconds — the ticket message to alpha@box may have arrived. (ref r10)']);
});

test('the ticket flag reaches the federated notice through _gatedDeliver, sent now or held', () => {
  for (const online of [true, false]) {
    const sender = mk({ log: QUIET, AGENT_NAME_RE: /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/, getPeerManager: () => ({ statuses: () => [{ id: 'p', label: 'box', online, caps: ['dm'] }], get: () => ({}) }) });
    const items = [];
    sender._broadcast = () => {};
    sender._armPeerHeldSweep = () => {};
    sender._sendFederatedDm = (_c, _o, item) => items.push(item);
    sender._gatedDeliver('alpha@box', 'lead', 'spec', false, '', null, { ticketMessage: true });
    const item = online ? items[0] : sender._peerHeld.get('p')[0];
    assert.strictEqual(item.ticketMessage, true, `online=${online}`);
  }
});

test('each cut after the body was sent is stored as unknown, like its notice', () => {
  for (const error of ['socket hang up', 'read ECONNRESET', 'response cut short']) {
    assert.strictEqual(dmRefusalOutcome(error), 'unknown', error);
  }
});
