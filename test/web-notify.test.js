'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { attentionNotice, shoutNotice, recordNotice, nodeNotice, badgeTitle, createWebNotifier } = require('../renderer/lib/web-notify');

test('attentionNotice distinguishes a permission block from a plain one, keyed by session', () => {
  const perm = attentionNotice('agent-x', { kind: 'permission', message: 'Allow write?' });
  assert.equal(perm.title, 'agent-x needs permission');
  assert.equal(perm.body, 'Allow write?');
  assert.equal(perm.tag, 'clx-attn-agent-x', 'one coalescing tag per session');

  const other = attentionNotice('agent-x', { kind: 'other' });
  assert.equal(other.title, 'agent-x needs you');
  assert.equal(other.body, 'Wants your attention.', 'falls back when no message');
});

test('shoutNotice is titled by the sender, with a fallback body and one tag per sender', () => {
  assert.deepEqual(shoutNotice('bob', 'build is red'), { title: 'bob', body: 'build is red', tag: 'clx-shout-bob' });
  assert.deepEqual(shoutNotice('bob', ''), { title: 'bob', body: 'wants your attention', tag: 'clx-shout-bob' });
});

test('recordNotice raises a shout whether or not the seat has a row or the page is focused', () => {
  const msg = { type: 'notify', from: 'bob', to: 'user', body: 'hi' };
  const want = { title: 'bob', body: 'hi', tag: 'clx-shout-bob' };
  assert.deepEqual(recordNotice(msg, { rowNames: [], focused: false }), want);
  assert.deepEqual(recordNotice(msg, { rowNames: ['bob'], focused: true }), want);
});

test('recordNotice raises needs-you for a seat with no row while the page is unfocused', () => {
  const at = { rowNames: ['other'], focused: false };
  assert.deepEqual(recordNotice({ type: 'attention', from: 'bob', body: 'permission: Bash: rm x' }, at),
    { title: 'bob needs permission', body: 'Bash: rm x', tag: 'clx-attn-bob' });
  assert.deepEqual(recordNotice({ type: 'attention', from: 'bob', body: 'other: (no message)' }, at),
    { title: 'bob needs you', body: 'Wants your attention.', tag: 'clx-attn-bob' });
  assert.equal(recordNotice({ type: 'attention', from: 'bob', body: 'other: x' }, { rowNames: [], focused: true }), null);
});

test('a seat with a row gets no second notice from the needs-you record', () => {
  assert.equal(recordNotice({ type: 'attention', from: 'bob', body: 'permission: Bash' }, { rowNames: ['bob'], focused: false }), null);
});

test('recordNotice ignores a direct message', () => {
  assert.equal(recordNotice({ type: 'dm', from: 'bob', to: 'amy', body: 'hi' }, { rowNames: [], focused: false }), null);
});

test('badgeTitle prefixes a positive count and is invisible at zero', () => {
  assert.equal(badgeTitle('Clodex (2 sessions)', 3), '(3) Clodex (2 sessions)');
  assert.equal(badgeTitle('Clodex', 0), 'Clodex');
  assert.equal(badgeTitle('', 1), '(1) Clodex', 'defaults the base');
});

// A fake Notification: constructable (records the last instance), with the
// static permission/requestPermission surface the wrapper reads.
function fakeNotification(permission) {
  let asks = 0;
  const F = function (title, opts) { F.last = { title, opts }; };
  F.permission = permission;
  F.requestPermission = () => { asks++; return Promise.resolve('granted'); };
  F.asks = () => asks;
  return F;
}

test('ensurePermission asks exactly once, and only from the default state', async () => {
  const F = fakeNotification('default');
  const n = createWebNotifier({ Notification: F });
  n.ensurePermission();
  n.ensurePermission();
  assert.equal(F.asks(), 1, 'idempotent — asked once despite repeated gestures');

  const G = fakeNotification('granted');
  createWebNotifier({ Notification: G }).ensurePermission();
  assert.equal(G.asks(), 0, 'already-granted needs no prompt');
});

test('raise builds a Notification only when granted', () => {
  const denied = fakeNotification('denied');
  assert.equal(createWebNotifier({ Notification: denied }).raise(shoutNotice('a', 'x')), null,
    'no notification while permission is denied');

  const granted = fakeNotification('granted');
  const n = createWebNotifier({ Notification: granted });
  n.raise(attentionNotice('a', { kind: 'permission', message: 'ok?' }));
  assert.deepEqual(granted.last, { title: 'a needs permission', opts: { body: 'ok?', tag: 'clx-attn-a' } });
});

test('the whole wrapper is a safe no-op when Notification is unavailable', () => {
  const n = createWebNotifier({ Notification: null });
  assert.doesNotThrow(() => n.ensurePermission());
  assert.equal(n.raise(shoutNotice('a', 'x')), null);
});

test('nodeNotice: the two node kinds become a notice, anything else is null', () => {
  const rows = [
    [{ kind: 'turn-failed', title: 'a turn failed', body: 'why' }, 7, { title: 'a turn failed', body: 'why', tag: 'clx-turn-failed-7' }],
    [{ kind: 'restart-gave-up', title: 'Restart dropped', body: '' }, 8, { title: 'Restart dropped', body: '', tag: 'clx-restart-gave-up-8' }],
    [{ kind: 'other', title: 't', body: 'b' }, 9, null],
    [{ kind: 'turn-failed', title: 1, body: 'b' }, 10, null],
    [{ kind: 'turn-failed', title: 't' }, 11, null],
    [null, 12, null],
  ];
  for (const [n, id, want] of rows) assert.deepStrictEqual(nodeNotice(n, id), want);
});
