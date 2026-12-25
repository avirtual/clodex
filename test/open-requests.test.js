'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { noteKind, isReplyable, annotate, partitionNotes, coverageText, createOpenRequests } = require('../open-requests');

const AT_1852 = new Date(2026, 0, 1, 18, 52).getTime();

test('noteKind / isReplyable over literal senders', () => {
  const rows = [
    { from: 'alice', kind: 'shout', replyable: true },
    { from: 'alice@box', kind: 'shout', replyable: false },
    { from: 'plugin:ntfy', kind: 'other', replyable: false },
    { from: 'Clodex library', kind: 'other', replyable: false },
    { from: '...', kind: 'other', replyable: false },
    { from: 'plugin:ntfy@box', kind: 'other', replyable: false },
    { from: '', kind: 'other', replyable: false },
    { from: null, kind: 'other', replyable: false },
  ];
  for (const r of rows) {
    assert.strictEqual(noteKind(r.from), r.kind, `noteKind(${JSON.stringify(r.from)})`);
    assert.strictEqual(isReplyable(r.from), r.replyable, `isReplyable(${JSON.stringify(r.from)})`);
  }
});

test('annotate adds kind and replyable without dropping fields', () => {
  assert.deepStrictEqual(annotate({ id: 'n1', from: 'alice', body: 'b', createdAt: 1, readAt: null }),
    { id: 'n1', from: 'alice', body: 'b', createdAt: 1, readAt: null, kind: 'shout', replyable: true });
});

test('partitionNotes: unread shout → shouts, unread plugin note → other, read and replied shouts → resolved', () => {
  const notes = [
    { id: 'shout', from: 'alice', createdAt: 10, readAt: null },
    { id: 'plug', from: 'plugin:ntfy', createdAt: 20, readAt: null },
    { id: 'read', from: 'bob', createdAt: 30, readAt: 31 },
    { id: 'replied', from: 'bob', createdAt: 40, readAt: 41, repliedAt: 41, reply: 'ok' },
  ];
  const p = partitionNotes(notes);
  assert.deepStrictEqual(p.shouts.map((n) => n.id), ['shout'], 'ENTER: the unread shout');
  assert.deepStrictEqual(p.other.map((n) => n.id), ['plug'], 'ENTER: the unread plugin note');
  assert.deepStrictEqual(p.resolved.map((n) => n.id), ['replied', 'read'], 'ENTER: read and replied, newest first');
});

function seat(name, extra = {}) {
  return { name, workspaceId: 'w1', agentType: 'claude', io: 'pty', attn: null, pending: 0, ...extra };
}

function storeOf(notes) {
  return { list: () => notes };
}

function rig(seats, notes, now = () => AT_1852) {
  return createOpenRequests({ listSeatAttention: () => seats, getNotifications: () => storeOf(notes), now });
}

test('summary().open counts permission rows and unread shouts, excluding kind:other facts and unread other notes', () => {
  const r = rig(
    [
      seat('perm', { attn: { kind: 'permission', ts: 5, message: 'Bash: git push' } }),
      seat('stall', { attn: { kind: 'other', ts: 6, message: 'stalled' } }),
    ],
    [
      { id: 'a', from: 'alice', createdAt: 1, readAt: null },
      { id: 'b', from: 'plugin:ntfy', createdAt: 2, readAt: null },
      { id: 'c', from: 'alice', createdAt: 3, readAt: 4 },
    ],
  );
  const s = r.summary();
  assert.deepStrictEqual(s.requests.map((q) => q.name), ['perm'], 'ENTER: the permission row survives, the other fact does not');
  assert.strictEqual(s.open, 2);
  assert.strictEqual(s.at, AT_1852);
  assert.deepStrictEqual(r.count(), { open: 2, unread: 2 });
});

test('requests are sorted by ts ascending and carry the row fields', () => {
  const r = rig([
    seat('late', { attn: { kind: 'permission', ts: 300, message: 'Edit: x' } }),
    seat('early', { io: 'stream', attn: { kind: 'permission', ts: 100, message: 'Bash: ls' }, pending: 2 }),
  ], []);
  assert.deepStrictEqual(r.summary().requests, [
    { name: 'early', workspaceId: 'w1', ts: 100, message: 'Bash: ls', pending: 2 },
    { name: 'late', workspaceId: 'w1', ts: 300, message: 'Edit: x', pending: 0 },
  ]);
});

test('blindSeats are the live non-stream non-claude seats', () => {
  const r = rig([
    seat('cl', { agentType: 'claude', io: 'pty' }),
    seat('cx-term', { agentType: 'codex', io: 'pty' }),
    seat('cx-stream', { agentType: 'codex', io: 'stream' }),
    seat('mu-term', { agentType: 'muse', io: 'pty' }),
  ], []);
  assert.deepStrictEqual(r.summary().blindSeats, ['cx-term', 'mu-term']);
});

test('coverageText exact sentences', () => {
  const tail = 'not shown: seats that are busy or idle (no claim is made about them), tickets owned by a lead, exec runs';
  assert.strictEqual(coverageText({ open: 0, at: AT_1852, blindSeats: [] }, new Date(AT_1852)), `No open requests for you · last update 18:52 · ${tail}`);
  assert.strictEqual(coverageText({ open: 1, at: AT_1852, blindSeats: [] }, new Date(AT_1852)), `Showing 1 open request · last update 18:52 · ${tail}`);
  assert.strictEqual(coverageText({ open: 3, at: AT_1852, blindSeats: [] }, new Date(AT_1852)), `Showing 3 open requests · last update 18:52 · ${tail}`);
  assert.strictEqual(coverageText({ open: 3, at: AT_1852, blindSeats: ['codex-2', 'muse-1'] }, new Date(AT_1852)),
    `Showing 3 open requests · last update 18:52 · ${tail} · approval prompts on codex-2, muse-1 (terminal-mode seats report none)`);
});

test('snapshot pages resolved with hasMore under a small limit', () => {
  const notes = [1, 2, 3].map((i) => ({ id: `r${i}`, from: 'alice', createdAt: i, readAt: i + 1 }));
  const r = rig([], notes);
  const snap = r.snapshot({ limit: 2 });
  assert.deepStrictEqual(snap.resolved.items.map((n) => n.id), ['r3', 'r2']);
  assert.strictEqual(snap.resolved.hasMore, true);
  assert.strictEqual(r.snapshot({ limit: 3 }).resolved.hasMore, false);
});

test('workspaceId filter drops a foreign permission row and leaves shouts', () => {
  const r = rig([
    seat('mine', { workspaceId: 'w1', attn: { kind: 'permission', ts: 1, message: 'm' } }),
    seat('theirs', { workspaceId: 'w2', attn: { kind: 'permission', ts: 2, message: 'Bash: rm -rf x' } }),
  ], [{ id: 's', from: 'theirs', createdAt: 1, readAt: null }]);
  const snap = r.snapshot({ workspaceId: 'w1' });
  assert.deepStrictEqual(snap.requests.map((q) => q.name), ['mine']);
  assert.deepStrictEqual(snap.shouts.map((n) => n.id), ['s']);
  assert.strictEqual(snap.open, 2);
  assert.deepStrictEqual(r.snapshot().requests.map((q) => q.name), ['mine', 'theirs'], 'ENTER: unscoped sees both');
});

test('t1891: an inject-stuck seat is a request row carrying its kind; a permission row carries none', () => {
  const r = rig([
    seat('stuck', { attn: { kind: 'inject-stuck', ts: 50, message: 'unsubmitted in the composer: "x…"' } }),
    seat('perm', { attn: { kind: 'permission', ts: 60, message: 'Bash: ls' } }),
  ], []);
  assert.deepStrictEqual(r.summary().requests, [
    { kind: 'inject-stuck', name: 'stuck', workspaceId: 'w1', ts: 50, message: 'unsubmitted in the composer: "x…"', pending: 0 },
    { name: 'perm', workspaceId: 'w1', ts: 60, message: 'Bash: ls', pending: 0 },
  ]);
});

test('snapshot pages shouts and other per section and reports each true total', () => {
  const notes = [];
  for (let i = 1; i <= 100; i++) notes.push({ id: `s${i}`, from: 'alice', createdAt: i, readAt: null });
  for (let i = 1; i <= 40; i++) notes.push({ id: `o${i}`, from: 'plugin:weather', createdAt: i, readAt: null });
  const r = rig([], notes);
  const snap = r.snapshot({ limits: { shouts: 30, other: 60 } });
  assert.strictEqual(snap.shouts.length, 30);
  assert.strictEqual(snap.shouts[0].id, 's100', 'newest first');
  assert.strictEqual(snap.other.length, 40);
  assert.deepStrictEqual(snap.totals, { shouts: 100, other: 40, resolved: 0, asksOpen: 0, asksClosedForYou: 0 });
  assert.strictEqual(r.count().unread, 140, 'the count covers every unread note, not the page');
  assert.strictEqual(r.count().open, 100);
});

test('snapshot keeps the note named by keep when it falls past its page', () => {
  const notes = [];
  for (let i = 1; i <= 100; i++) notes.push({ id: `s${i}`, from: 'alice', createdAt: i, readAt: null });
  const r = rig([], notes);
  const snap = r.snapshot({ limits: { shouts: 30 }, keep: 's56' });
  assert.strictEqual(snap.shouts.length, 31);
  assert.strictEqual(snap.shouts[30].id, 's56');
  assert.strictEqual(r.snapshot({ limits: { shouts: 30 }, keep: 's90' }).shouts.length, 30, 'a kept note already on the page is not doubled');
});

test('a section limit above 200 is honoured, so every note stays reachable', () => {
  const notes = [];
  for (let i = 1; i <= 250; i++) notes.push({ id: `s${i}`, from: 'alice', createdAt: i, readAt: null });
  const r = rig([], notes);
  assert.strictEqual(r.snapshot({ limits: { shouts: 250 } }).shouts.length, 250);
});

test('snapshot filters to open questions or to seat closures of the last 7 days, and counts both over every note', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const notes = [
    { id: 'open', from: 'alice', createdAt: 6, readAt: null, ask: true },
    { id: 'open-read', from: 'alice', createdAt: 5, readAt: 1, ask: true },
    { id: 'withdrawn', from: 'bob', createdAt: 4, readAt: null, ask: true, closedAt: AT_1852 - 6 * DAY, closedState: 'withdrawn', closedBy: { kind: 'seat', seat: 'bob' } },
    { id: 'stale', from: 'bob', createdAt: 3, readAt: null, ask: true, closedAt: AT_1852 - 8 * DAY, closedState: 'withdrawn', closedBy: { kind: 'seat', seat: 'bob' } },
    { id: 'handled', from: 'bob', createdAt: 2, readAt: null, ask: true, closedAt: AT_1852, closedState: 'handled', closedBy: { kind: 'operator' } },
    { id: 'plain', from: 'carol', createdAt: 1, readAt: null },
  ];
  const r = rig([seat('perm', { attn: { kind: 'permission', ts: 5, message: 'x' } })], notes);
  const all = r.snapshot();
  assert.deepStrictEqual([all.totals.asksOpen, all.totals.asksClosedForYou], [2, 1]);
  assert.strictEqual(all.requests.length, 1, 'ENTER: the unfiltered snapshot carries the permission row');
  const ids = (s) => [...s.shouts, ...s.other, ...s.resolved.items].map((n) => n.id).sort();
  const open = r.snapshot({ filter: 'open-asks' });
  assert.deepStrictEqual(ids(open), ['open', 'open-read']);
  assert.deepStrictEqual(open.requests, [], 'a question filter hides the permission rows');
  assert.deepStrictEqual(ids(r.snapshot({ filter: 'closed-for-you' })), ['withdrawn']);
  assert.strictEqual(open.open, all.open, 'the badge count ignores the filter');
});

test('coverageText dates an update from another day and leaves today as a bare time', () => {
  const tail = 'not shown: seats that are busy or idle (no claim is made about them), tickets owned by a lead, exec runs';
  const now = new Date(2026, 11, 25, 12, 0);
  const old = new Date(2026, 11, 21, 14, 5).getTime();
  const today = new Date(2026, 11, 25, 9, 5).getTime();
  assert.strictEqual(coverageText({ open: 0, at: old }, now), `No open requests for you · last update 21 Dec 14:05 · ${tail}`);
  assert.strictEqual(coverageText({ open: 0, at: today }, now), `No open requests for you · last update 09:05 · ${tail}`);
});
