'use strict';
const { test, mock } = require('node:test');
const assert = require('node:assert');

class FakeEl {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.doc = doc;
    this.children = [];
    this.className = '';
    this.style = {};
    this.listeners = {};
    this.innerHTMLWrites = [];
    this._text = '';
    this.value = '';
    this.open = false;
    this.disabled = false;
    this.scrollHeight = 0;
  }
  get classList() {
    const self = this;
    const list = () => self.className.split(/\s+/).filter(Boolean);
    const cl = {
      contains: (c) => list().includes(c),
      add: (c) => { if (!list().includes(c)) self.className = [...list(), c].join(' '); },
      remove: (c) => { self.className = list().filter((x) => x !== c).join(' '); },
      toggle: (c, on) => (on ? cl.add(c) : cl.remove(c)),
    };
    return cl;
  }
  appendChild(c) { this.children.push(c); c.parent = this; return c; }
  insertBefore(c, ref) {
    const i = this.children.indexOf(ref);
    this.children.splice(i < 0 ? this.children.length : i, 0, c);
    c.parent = this;
    return c;
  }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get firstChild() { return this.children[0] || null; }
  replaceWith(n) { const i = this.parent.children.indexOf(this); this.parent.children[i] = n; n.parent = this.parent; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(v) { this.innerHTMLWrites.push(String(v)); this.children = []; this._text = ''; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, extra = {}) {
    const ev = { stopPropagation() {}, preventDefault() {}, shiftKey: false, isComposing: false, ...extra };
    return Promise.all((this.listeners[type] || []).map((fn) => fn(ev)));
  }
  setAttribute(k, v) { this[`attr:${k}`] = String(v); }
  focus() { this.doc.activeElement = this; }
  setSelectionRange(a, b) { this.selection = [a, b]; }
  all() { return [this, ...this.children.flatMap((c) => (c.all ? c.all() : []))]; }
  find(cls) { return this.all().filter((e) => e.classList && e.classList.contains(cls)); }
}

function harness({ snapshot, focusSeat = () => false, reveal = { ok: true }, reply = async () => ({ ok: true }), web = false, desktop = false, extra = {}, webDrafts }) {
  const doc = { activeElement: null };
  const ids = {};
  for (const id of ['inbox-drawer', 'inbox-list', 'inbox-empty', 'inbox-coverage', 'inbox-mark-all', 'inbox-close', 'inbox-open', 'inbox-count', 'inbox-filter']) {
    ids[id] = new FakeEl('div', doc);
  }
  ids['inbox-drawer'].className = 'hidden';
  doc.getElementById = (id) => ids[id];
  doc.createElement = (tag) => new FakeEl(tag, doc);
  doc.createTextNode = (t) => { const n = new FakeEl('#text', doc); n.textContent = t; return n; };
  const calls = [];
  const subs = {};
  const sub = (name) => (fn) => { subs[name] = fn; };
  const api = {
    openRequests: async (opts) => { calls.push(['openRequests', opts]); return snapshot(opts); },
    openRequestCount: async () => ({ open: snapshot().open }),
    listWorkspaces: async () => [],
    revealSession: async (name) => { calls.push(['revealSession', name]); return reveal; },
    replyNotification: async (id, text) => { calls.push(['replyNotification', id, text]); return reply(); },
    markNotificationRead: async (id) => { calls.push(['markNotificationRead', id]); },
    removeNotification: async () => {},
    markAllNotificationsRead: async (...a) => { calls.push(['markAllNotificationsRead', ...a]); },
    onIpcMessage: sub('ipc'),
    onNotificationsChanged: sub('notes'),
    onAttentionChanged: sub('attention'),
    onRequestOpenInboxDrawer: sub('open'),
    ...extra,
  };
  globalThis.document = doc;
  globalThis.window = { api, addEventListener: () => {}, ...(desktop ? { require: () => ({}) } : {}), ...(web ? { __CLODEX_WEB__: true } : {}) };
  globalThis.requestAnimationFrame = () => {};
  const { createInboxDrawer } = require('../renderer/inbox-drawer');
  const drawer = createInboxDrawer({
    openFilePeek: () => {},
    showToast: (msg) => calls.push(['toast', msg]),
    focusSeat: (name) => { calls.push(['focusSeat', name]); return focusSeat(name); },
    ...(webDrafts ? { webDrafts } : {}),
  });
  return { doc, ids, calls, subs, drawer, list: ids['inbox-list'] };
}

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

const NOW = Date.now();
const shoutSnap = () => ({
  at: NOW, open: 1, blindSeats: [], requests: [],
  shouts: [{ id: 'n1', from: 'seat-a', body: 'need a call', createdAt: NOW, readAt: null, kind: 'shout', replyable: true }],
  other: [], resolved: { items: [], hasMore: false },
});

test('a permission row puts the tool preview in as text, never markup', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const message = 'Bash: <img src=x onerror="alert(1)">';
  const h = harness({ snapshot: () => ({
    at: NOW, open: 1, blindSeats: [], shouts: [], other: [], resolved: { items: [], hasMore: false },
    requests: [{ name: 'seat-b', workspaceId: null, ts: NOW, message, pending: 2 }],
  }) });
  h.drawer.openDrawer();
  await flush();
  const rows = h.list.find('request');
  assert.strictEqual(rows.length, 1, 'ENTER: one permission row rendered');
  const body = rows[0].find('inbox-body')[0];
  assert.strictEqual(body.textContent, message);
  for (const el of rows[0].all()) assert.deepStrictEqual(el.innerHTMLWrites, [], 'no element in the row was written as markup');
  assert.ok(rows[0].textContent.includes('2 dialogs'), 'the pending count shows');
  assert.ok(h.ids['inbox-coverage'].textContent.startsWith('Showing 1 open request ·'), 'the coverage line is written');
});

test('a half-typed reply and its focus survive an event-driven repaint', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ snapshot: shoutSnap });
  h.drawer.openDrawer();
  await flush();
  await h.list.find('inbox-reply-toggle')[0].fire('click');
  await flush();
  const ta = h.list.find('inbox-reply-input')[0];
  assert.ok(ta, 'ENTER: Reply opened a box');
  assert.strictEqual(h.doc.activeElement, ta, 'the box takes focus when opened');
  ta.value = 'half typed';
  await ta.fire('input');
  h.subs.attention({ name: 'seat-z', message: 'SECRET-PAYLOAD' });
  await flush();
  const again = h.list.find('inbox-reply-input')[0];
  assert.ok(again && again !== ta, 'ENTER: the list was rebuilt and the box re-opened');
  assert.strictEqual(again.value, 'half typed', 'the draft is restored');
  assert.strictEqual(h.doc.activeElement, again, 'focus returns to the box');
  assert.deepStrictEqual(again.selection, [10, 10], 'caret at the end');
  assert.ok(!h.list.textContent.includes('SECRET-PAYLOAD'), 'the attention payload is never rendered');
  assert.ok(h.calls.filter((c) => c[0] === 'openRequests').length >= 3, 'the event re-pulled the snapshot');
});

test('Send replies to the note the box belongs to', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ snapshot: shoutSnap });
  h.drawer.openDrawer();
  await flush();
  await h.list.find('inbox-reply-toggle')[0].fire('click');
  await flush();
  const ta = h.list.find('inbox-reply-input')[0];
  ta.value = 'go ahead';
  await h.list.find('inbox-reply-send')[0].fire('click');
  await flush();
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'replyNotification'), [['replyNotification', 'n1', 'go ahead']]);
});

test('a permission-row click focuses the local seat first, then asks main', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const snap = () => ({
    at: NOW, open: 1, blindSeats: [], shouts: [], other: [], resolved: { items: [], hasMore: false },
    requests: [{ name: 'seat-c', workspaceId: null, ts: NOW, message: 'Edit: x', pending: 0 }],
  });
  const local = harness({ snapshot: snap, focusSeat: () => true });
  local.drawer.openDrawer();
  await flush();
  await local.list.find('request')[0].fire('click');
  assert.deepStrictEqual(local.calls.filter((c) => c[0] === 'focusSeat' || c[0] === 'revealSession'), [['focusSeat', 'seat-c']]);
  assert.ok(local.ids['inbox-drawer'].classList.contains('hidden'), 'a successful focus closes the drawer');

  const remote = harness({ snapshot: snap, reveal: { ok: false } });
  remote.drawer.openDrawer();
  await flush();
  await remote.list.find('request')[0].fire('click');
  assert.deepStrictEqual(remote.calls.filter((c) => c[0] === 'focusSeat' || c[0] === 'revealSession'),
    [['focusSeat', 'seat-c'], ['revealSession', 'seat-c']]);
  assert.ok(remote.calls.some((c) => c[0] === 'toast' && /seat-c is in workspace/.test(c[1])), 'a refused reveal toasts');
});

test('a repaint during an in-flight reply cannot send it twice, and a failure shows on the rebuilt row', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let settle;
  const h = harness({ snapshot: shoutSnap, reply: () => new Promise((r) => { settle = r; }) });
  h.drawer.openDrawer();
  await flush();
  await h.list.find('inbox-reply-toggle')[0].fire('click');
  await flush();
  const ta = h.list.find('inbox-reply-input')[0];
  ta.value = 'once';
  await ta.fire('input');
  h.list.find('inbox-reply-send')[0].fire('click');
  await flush();
  h.subs.attention();
  await flush();
  const rebuilt = h.list.find('inbox-reply-send')[0];
  assert.ok(rebuilt && rebuilt.disabled, 'ENTER: the rebuilt Send is disabled while the reply is in flight');
  await rebuilt.fire('click');
  assert.strictEqual(h.calls.filter((c) => c[0] === 'replyNotification').length, 1, 'one reply sent');
  settle({ ok: false, code: 'gone' });
  await flush();
  const status = h.list.find('inbox-reply-status')[0];
  assert.ok(status && /seat-a is no longer running/.test(status.textContent), 'the error is on the attached row');
  assert.strictEqual(h.list.find('inbox-reply-input')[0].value, 'once', 'the draft stays');
});

function shoutNotes(n, from = 1) {
  const out = [];
  for (let i = from; i < from + n; i++) out.push({ id: `s${i}`, from: 'seat-a', body: `note ${i}`, createdAt: i, readAt: null });
  return out;
}

function realSnapshot(notes) {
  const { createOpenRequests } = require('../open-requests');
  const r = createOpenRequests({ listSeatAttention: () => [], getNotifications: () => ({ list: () => notes }) });
  return (opts) => r.snapshot(opts);
}

test('100 shouts render 30 with a Load older button, 60 after one click; heading and badge count 100', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ snapshot: realSnapshot(shoutNotes(100)) });
  h.drawer.openDrawer();
  await flush();
  assert.strictEqual(h.list.find('inbox-item').length, 30);
  assert.ok(h.list.find('inbox-section')[0].textContent === 'Shouts (100)', 'the heading shows the true total');
  assert.strictEqual(h.ids['inbox-count'].textContent, '100', 'the badge counts every unread shout');
  const older = h.list.find('inbox-load-older');
  assert.strictEqual(older.length, 1);
  await older[0].fire('click');
  await flush();
  assert.strictEqual(h.list.find('inbox-item').length, 60);
});

test('a note open for reply stays rendered when newer notes push it to position 45', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const notes = shoutNotes(100);
  const h = harness({ snapshot: realSnapshot(notes) });
  h.drawer.openDrawer();
  await flush();
  const rows = h.list.find('inbox-item');
  const target = rows.findIndex((el) => el.textContent.includes('note 81'));
  assert.strictEqual(target, 19, 'ENTER: s81 is the 20th row');
  await rows[target].find('inbox-reply-toggle')[0].fire('click');
  await flush();
  notes.push(...shoutNotes(25, 101));
  h.subs.notes();
  await flush();
  const after = h.list.find('inbox-item');
  const at = after.findIndex((el) => el.textContent.includes('note 81'));
  assert.ok(at >= 30, `ENTER: s81 sits past the 30-row page edge (row ${at})`);
  assert.strictEqual(after.length, 31);
  assert.ok(after[at].find('inbox-reply-input')[0], 'its reply box is still open');
});

test('Mark all read asks main to mark every note, not the loaded page', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ snapshot: realSnapshot(shoutNotes(100)) });
  h.drawer.openDrawer();
  await flush();
  await h.ids['inbox-mark-all'].fire('click');
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'markAllNotificationsRead'), [['markAllNotificationsRead']]);
});

test('Load older reaches all 250 shouts in 8 clicks, then the button is gone', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ snapshot: realSnapshot(shoutNotes(250)) });
  h.drawer.openDrawer();
  await flush();
  let clicks = 0;
  while (h.list.find('inbox-load-older').length && clicks < 20) {
    await h.list.find('inbox-load-older')[0].fire('click');
    await flush();
    clicks++;
  }
  assert.strictEqual(clicks, 8);
  assert.strictEqual(h.list.find('inbox-item').length, 250);
  assert.strictEqual(h.list.find('inbox-load-older').length, 0);
});

const DAY = 24 * 60 * 60 * 1000;
function askNotes() {
  return [
    { id: 'q-open', from: 'seat-a', body: 'which db?', createdAt: NOW - 1, readAt: null, ask: true, raisedBy: { seat: 'seat-a' } },
    { id: 'q-answered', from: 'seat-a', body: 'go?', createdAt: NOW - 2, readAt: NOW, repliedAt: NOW, reply: 'yes', ask: true,
      closedAt: NOW, closedState: 'answered', closedBy: { kind: 'operator' }, closedReason: '' },
    { id: 'q-handled', from: 'seat-b', body: 'restart?', createdAt: NOW - 3, readAt: null, ask: true,
      closedAt: NOW, closedState: 'handled', closedBy: { kind: 'operator' }, closedReason: '' },
    { id: 'q-withdrawn', from: 'seat-c', body: 'deploy?', createdAt: NOW - 4, readAt: null, ask: true, raisedBy: { seat: 'seat-c' },
      closedAt: NOW - DAY, closedState: 'withdrawn', closedBy: { kind: 'seat', seat: 'seat-c' }, closedReason: 'found the answer in the docs' },
    { id: 'q-superseded', from: 'seat-d', body: 'merge?', createdAt: NOW - 5, readAt: null, ask: true, raisedBy: { seat: 'seat-d' },
      closedAt: NOW - 2 * DAY, closedState: 'superseded', closedBy: { kind: 'seat', seat: 'lead-x', onBehalf: true }, closedReason: 'replaced by t9' },
    { id: 'q-old', from: 'seat-e', body: 'old?', createdAt: NOW - 6, readAt: null, ask: true,
      closedAt: NOW - 8 * DAY, closedState: 'withdrawn', closedBy: { kind: 'seat', seat: 'seat-e' }, closedReason: '' },
    { id: 'plain', from: 'seat-f', body: 'fyi', createdAt: NOW - 7, readAt: null },
  ];
}

function rowOf(h, id) {
  const text = { 'q-open': 'which db?', 'q-answered': 'go?', 'q-handled': 'restart?', 'q-withdrawn': 'deploy?', 'q-superseded': 'merge?', 'q-old': 'old?', plain: 'fyi' }[id];
  return h.list.find('inbox-item').find((el) => el.find('inbox-body')[0].textContent === text);
}

test('each question state has its mark, closer and claimed reason; closed rows are dimmed and Reopen, open ones Handled', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ snapshot: realSnapshot(askNotes()), desktop: true });
  h.drawer.openDrawer();
  await flush();
  h.list.find('inbox-fold').forEach((d) => { d.open = true; });
  const cases = [
    ['q-open', 'Question', null, false, 'Handled'],
    ['q-answered', 'Question · answered', 'Answered by you', true, 'Reopen'],
    ['q-handled', 'Question · handled', 'Marked handled by you', true, 'Reopen'],
    ['q-withdrawn', 'Question · withdrawn', 'Withdrawn by seat-c', true, 'Reopen'],
    ['q-superseded', 'Question · superseded', 'Superseded by lead-x on behalf of seat-d', true, 'Reopen'],
  ];
  for (const [id, mark, closure, dimmed, control] of cases) {
    const row = rowOf(h, id);
    assert.ok(row, `ENTER: ${id} rendered`);
    assert.strictEqual(row.find('inbox-ask')[0].textContent, mark, `${id} mark`);
    assert.strictEqual(row.classList.contains('ask-closed'), dimmed, `${id} dimmed`);
    const c = row.find('inbox-ask-closure')[0];
    if (closure) assert.ok(c && c.textContent.startsWith(closure), `${id} closure: ${c && c.textContent}`);
    else assert.strictEqual(c, undefined, `${id} has no closure line`);
    assert.strictEqual(row.find(control === 'Handled' ? 'inbox-handled' : 'inbox-reopen').length, 1, `${id} has ${control}`);
    assert.strictEqual(row.find(control === 'Handled' ? 'inbox-reopen' : 'inbox-handled').length, 0, `${id} has only ${control}`);
  }
  assert.ok(rowOf(h, 'q-withdrawn').find('inbox-ask-closure')[0].textContent.endsWith(`the agent's claim: "found the answer in the docs"`));
  assert.ok(rowOf(h, 'q-superseded').find('inbox-ask-closure')[0].textContent.endsWith(`the agent's claim: "replaced by t9"`));
  assert.ok(!rowOf(h, 'q-handled').find('inbox-ask-closure')[0].textContent.includes('claim'), 'an operator closure is not labelled a claim');
  assert.strictEqual(rowOf(h, 'plain').find('inbox-ask').length, 0, 'a plain note carries no question mark');
});

for (const surface of ['desktop', 'web']) test(`Handled and Reopen call their IPC with the note id on the ${surface}`, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const calls = [];
  const h = harness({ snapshot: realSnapshot(askNotes()), [surface]: true, extra: {
    markNotificationHandled: async (...a) => { calls.push(['handled', ...a]); return { ok: true }; },
    reopenNotification: async (...a) => { calls.push(['reopen', ...a]); return { ok: true }; },
  } });
  h.drawer.openDrawer();
  await flush();
  await rowOf(h, 'q-open').find('inbox-handled')[0].fire('click');
  await rowOf(h, 'q-withdrawn').find('inbox-reopen')[0].fire('click');
  await flush();
  assert.deepStrictEqual(calls, [['handled', 'q-open'], ['reopen', 'q-withdrawn']]);
});

test('the filter counts open questions and seat closures of the last 7 days, and narrows the list', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ snapshot: realSnapshot(askNotes()), desktop: true });
  h.drawer.openDrawer();
  await flush();
  const btns = h.ids['inbox-filter'].find('inbox-filter-btn');
  assert.deepStrictEqual(btns.map((b) => b.textContent), ['All', 'Open questions (1)', 'Closed on your behalf, last 7 days (2)']);
  await btns[2].fire('click');
  await flush();
  assert.strictEqual(h.calls.filter((c) => c[0] === 'openRequests').pop()[1].filter, 'closed-for-you');
  h.list.find('inbox-fold').forEach((d) => { d.open = true; });
  assert.deepStrictEqual(h.list.find('inbox-item').map((el) => el.find('inbox-body')[0].textContent).sort(), ['deploy?', 'merge?']);
  await h.ids['inbox-filter'].find('inbox-filter-btn')[1].fire('click');
  await flush();
  assert.deepStrictEqual(h.list.find('inbox-item').map((el) => el.find('inbox-body')[0].textContent), ['which db?']);
});

test('a closed event replaces only that row: the list is not rebuilt and the counts follow', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const notes = askNotes();
  const h = harness({ snapshot: realSnapshot(notes), desktop: true });
  h.drawer.openDrawer();
  await flush();
  const before = rowOf(h, 'q-open');
  const neighbour = rowOf(h, 'plain');
  const wipes = h.list.innerHTMLWrites.length;
  Object.assign(notes[0], { closedAt: NOW, closedState: 'handled', closedBy: { kind: 'operator' }, closedReason: '' });
  h.subs.notes({ kind: 'closed', id: 'q-open', unread: 5 });
  await flush();
  const after = rowOf(h, 'q-open');
  assert.ok(after && after !== before, 'ENTER: the row was replaced');
  assert.strictEqual(after.find('inbox-ask')[0].textContent, 'Question · handled');
  assert.strictEqual(after.find('inbox-reopen').length, 1);
  assert.strictEqual(rowOf(h, 'plain'), neighbour, 'the neighbouring row is the same element');
  assert.strictEqual(h.list.innerHTMLWrites.length, wipes, 'the list was not cleared');
  assert.strictEqual(h.ids['inbox-filter'].find('inbox-filter-btn')[1].textContent, 'Open questions (0)');
});

test('a reply from the drawer shows the question answered at once', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const notes = [{ id: 'q1', from: 'seat-a', body: 'which db?', createdAt: NOW, readAt: null, ask: true }];
  const h = harness({ snapshot: realSnapshot(notes), desktop: true, reply: async () => {
    Object.assign(notes[0], { readAt: NOW, repliedAt: NOW, reply: 'postgres', closedAt: NOW, closedState: 'answered', closedBy: { kind: 'operator' }, closedReason: '' });
    return { ok: true };
  } });
  h.drawer.openDrawer();
  await flush();
  await h.list.find('inbox-reply-toggle')[0].fire('click');
  await flush();
  h.list.find('inbox-reply-input')[0].value = 'postgres';
  await h.list.find('inbox-reply-send')[0].fire('click');
  await flush();
  const row = h.list.find('inbox-item')[0];
  assert.ok(row, 'ENTER: the answered row is rendered');
  assert.strictEqual(row.find('inbox-ask')[0].textContent, 'Question · answered');
  assert.ok(row.find('inbox-ask-closure')[0].textContent.startsWith('Answered by you'));
});

test('a row marks the app, a peer, a plugin and the Assistant; an agent or an old record shows no mark', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const rows = [['host', 'app'], ['peer', 'peer'], ['plugin', 'plugin'], ['assistant', 'assistant'], ['agent', null], [undefined, null]];
  const h = harness({ snapshot: () => ({
    at: NOW, open: 0, blindSeats: [], requests: [], shouts: [], resolved: { items: [], hasMore: false },
    other: rows.map(([author], i) => ({ id: `n${i}`, from: 'clodex', author, body: 'b', createdAt: NOW, readAt: null })),
  }) });
  h.drawer.openDrawer();
  await flush();
  const heads = h.list.find('inbox-item-head');
  assert.deepStrictEqual(heads.map((head) => head.find('inbox-author').map((e) => e.textContent)), rows.map(([, mark]) => (mark ? [mark] : [])));
});

test('a note read four days ago carries the date of the read', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(2026, 8, 28, 12, 0).getTime() });
  const at = new Date(2026, 8, 24, 10, 42).getTime();
  const h = harness({ snapshot: () => ({
    at, open: 0, blindSeats: [], requests: [], shouts: [], resolved: { items: [], hasMore: false },
    other: [{ id: 'old', from: 'seat-a', body: 'b', createdAt: at, readAt: at }],
  }) });
  h.drawer.openDrawer();
  await flush();
  const ago = h.list.find('inbox-ago');
  assert.strictEqual(ago.length, 1, 'ENTER: the resolved or other row is rendered');
  assert.ok(ago[0].textContent.endsWith(' · read 24 Sep 10:42'), ago[0].textContent);
});

function savedStorage(value) {
  const data = new Map(value === undefined ? [] : [['clodex-web-drafts', value]]);
  return { data, getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
}

async function openReplyBox(h) {
  h.drawer.openDrawer();
  await flush();
  await h.list.find('inbox-reply-toggle')[0].fire('click');
  await flush();
  return h.list.find('inbox-reply-input')[0];
}

test('an answer typed before a page reload is in the box of its note after it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { createWebDrafts } = require('../renderer/lib/web-drafts');
  const storage = savedStorage();
  const before = createWebDrafts({ storage });
  const ta = await openReplyBox(harness({ snapshot: shoutSnap, webDrafts: before }));
  assert.strictEqual(ta.value, '', 'ENTER: nothing was saved yet');
  ta.value = 'call me at 5';
  await ta.fire('input');
  before.saveAll();
  assert.strictEqual(JSON.parse(storage.data.get('clodex-web-drafts')).inbox.text, '[["n1","call me at 5"]]');
  const after = createWebDrafts({ storage });
  const again = await openReplyBox(harness({ snapshot: shoutSnap, webDrafts: after }));
  assert.strictEqual(again.value, 'call me at 5');
  again.value = '  ';
  await again.fire('input');
  after.saveAll();
  assert.strictEqual(storage.data.has('clodex-web-drafts'), false, 'an emptied answer leaves nothing to save');
});

test('one answer over the saved limit is left out and the others are saved', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { createWebDrafts } = require('../renderer/lib/web-drafts');
  const storage = savedStorage(JSON.stringify({ inbox: { text: JSON.stringify([['other-1', 'short one'], ['other-2', 'short two']]), at: Date.now() } }));
  const drafts = createWebDrafts({ storage });
  const ta = await openReplyBox(harness({ snapshot: shoutSnap, webDrafts: drafts }));
  ta.value = 'x'.repeat(200001);
  await ta.fire('input');
  drafts.saveAll();
  assert.deepStrictEqual(JSON.parse(JSON.parse(storage.data.get('clodex-web-drafts')).inbox.text), [['other-1', 'short one'], ['other-2', 'short two']]);
});

test('saved answers that are not a list of pairs leave the drawer empty and working', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { createWebDrafts } = require('../renderer/lib/web-drafts');
  for (const text of ['{', '{"n1":"x"}', '"n1"', 'null', '[["n1",5],"n1",null]']) {
    const webDrafts = createWebDrafts({ storage: savedStorage(JSON.stringify({ inbox: { text, at: Date.now() } })) });
    const ta = await openReplyBox(harness({ snapshot: shoutSnap, webDrafts }));
    assert.strictEqual(ta.value, '', text);
  }
});
