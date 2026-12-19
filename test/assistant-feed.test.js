'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const context = require('../operator-assistant-context.js');
const topics = require('../operator-assistant-topics.js');
const { createConversation, renderEntry, citationsOf } = require('../operator-assistant-chat.js');
const { createLocalPorts } = require('../operator-assistant-ports.js');
const { createTools } = require('../operator-assistant-tools.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'assistant-feed');
const NOON = Date.parse('2026-12-14T12:00:00.000Z');
const ANSWER = 'The answer.\n\nclaims: 1 answered';
const FEED = `\n\n${topics.FEED_HEAD}\n`;

const day = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const bigId = (i) => `big-${day(i).replace(/-/g, '')}-n${String(i).padStart(3, '0')}`;

function writeRecord(root, scope, id, lines) {
  fs.mkdirSync(path.join(root, scope, 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, scope, 'records', `${id}.md`), `${lines.join('\n')}\n`);
}

function bigScope() {
  const root = mkTmpRoot('assistant-feed-big-');
  for (let i = 0; i < 300; i++) {
    const head = [`id: ${bigId(i)}`, 'scope: big', 'node: murmur', 'writer: big-lead', `recorded_at: ${day(i)}T10:00:00Z`, `kind: ${i % 2 ? 'question' : 'decision'}`, `topics: ${i % 3 ? 'ladder' : 'track'}`, 'taken_by: self'];
    if (i % 2) head.push('owner: big-lead', 'due: 2026-12-31T00:00:00Z');
    if (i >= 100 && i < 150) head.push(`supersedes: ${bigId(i - 100)} all answers`);
    if (i === 150) head.push(`supersedes: ${bigId(50)} all replaces`);
    const word = i === 10 ? 'zeppelin' : 'lap';
    writeRecord(root, 'big', bigId(i), [...head, '', `c1 statement: Rung ${i} of the ladder pays ${i * 10} XP per ${word} on track ${i % 7}.`, `c2 reason: ${'The riders asked for a steadier climb between rungs. '.repeat(4).trim()}`]);
  }
  return root;
}

function copyScope(scope, only = null) {
  const root = mkTmpRoot('assistant-feed-fixture-');
  const keep = (src) => !only || !src.endsWith('.md') || only.includes(path.basename(src, '.md'));
  fs.cpSync(path.join(FIXTURES, scope), path.join(root, scope), { recursive: true, filter: keep });
  return root;
}

function stub() {
  const seen = [];
  const plan = [];
  const handle = (name) => ({
    async setMessages(messages) { seen.push({ proc: name, set: JSON.parse(JSON.stringify(messages)) }); },
    async turn(text, ctx) {
      seen.push({ proc: name, text, ctx });
      const step = plan.shift() || {};
      if (step.during) await step.during();
      return { text: step.text || ANSWER, isError: false, costUsd: 0.01, ms: 1200, usage: {}, numRequests: 1 };
    },
    async abort() { return true; },
  });
  return { seen, plan, supervisor: { procs: { desk: handle('desk'), worker: handle('worker') } } };
}

function setup(root) {
  const home = mkTmpRoot('assistant-feed-home-');
  const s = stub();
  const entries = [];
  const conv = createConversation({ home, recordsRoot: root, records, supervisor: s.supervisor, now: () => new Date(NOON), onEntry: (e) => entries.push(e) });
  const ports = createLocalPorts({ fs, path, recordsLib: records, recordsRoot: root });
  const tools = createTools({ ports: { local: ports }, jobOf: conv.jobOf, now: () => 1000 });
  return {
    conv, entries, plan: s.plan, tools,
    turns: () => s.seen.filter((x) => x.text !== undefined),
    sets: () => s.seen.filter((x) => x.set).map((x) => x.set),
  };
}

const count = (text, needle) => text.split(needle).length - 1;

test('a 300-record head keeps its budgets: the newest open record whole, an old closed one listed by metadata only', () => {
  const root = bigScope();
  const h = context.head('big', { records, root });
  assert.deepStrictEqual([h.bytes, h.tier, h.whole.length, h.listed.length], [47448, 'partial', 42, 218]);
  assert.ok(h.bytes <= context.HEAD_MAX_BYTES);
  assert.ok(h.text.includes(`=== records/${bigId(299)}.md, dated ${day(299)} 10:00Z\n`), 'ENTER: the newest open record is whole');
  assert.ok(h.text.includes('\nbig-20260210-n040 2026-02-10 decision [ladder] closed\n'));
  assert.ok(!h.text.includes(`=== records/${bigId(40)}.md`));
  assert.ok(!h.text.includes('=== records/big-20260220-n050.md'));
  assert.ok(h.text.includes('\n40 records are not listed, recorded from 2026-01-01 to 2026-02-20.\n'));
  assert.ok(h.text.endsWith('\nLoaded whole above: 42 of the 300 records of big, those with an open clause first, then the newest; 1 record superseded in full is never loaded whole and is listed last in the index. Listed in the index by metadata only: 218. Neither loaded nor listed: 40. What you hold is a selection: anything not shown whole in this thread must be looked up with mcp__clodex__records before you answer about it. The newest record here is from 2026-10-27 10:00Z.\n'));
});

test('the index and a search line carry no clause text, not even past the 100th character', async () => {
  const root = bigScope();
  const text = fs.readFileSync(path.join(FIXTURES, 'exception', 'records', 'exception-20261101-x1cp.md'), 'utf8');
  fs.writeFileSync(path.join(root, 'big', 'records', 'big-20260601-x1cp.md'), `${text.replace(/exception/g, 'big').replace('20261101', '20260601').replace('2026-11-01', '2026-06-01')}c2 reason: ${'The riders asked for this rule after the spring meeting. '.repeat(4).trim()}\n`);
  const h = context.head('big', { records, root });
  assert.ok(h.text.includes('\nbig-20260601-x1cp 2026-06-01 rule [ride-xp] open\n'), 'ENTER: the record is in the index');
  const ports = createLocalPorts({ fs, path, recordsLib: records, recordsRoot: root });
  const found = await ports.records({ scope: 'big', text: 'race days' });
  assert.strictEqual(found, 'records big: 1 match, best first; metadata only, read one whole with ids\nbig-20260601-x1cp 2026-06-01 rule [ride-xp] open');
  for (const part of ['Ride XP is paid', 'new ground', 'race days', 'paid at all']) assert.ok(!h.text.includes(part), part);
});

test('the head is byte-identical across turns; the feed attaches the record of a rare word once and nothing for a message with no match', async () => {
  const root = bigScope();
  const { conv, turns, sets, entries } = setup(root);
  await conv.handle('@big hello there');
  await conv.handle('what about the zeppelin');
  await conv.handle('what about the zeppelin');
  const [t1, t2, t3] = turns();
  assert.strictEqual(t1.text, '[operator] @big hello there');
  assert.ok(t2.text.startsWith(`[operator] what about the zeppelin${FEED}=== records/${bigId(10)}.md, dated 2026-01-11 10:00Z\nid: ${bigId(10)}\n`));
  assert.strictEqual(count(t2.text, '=== records/'), 1);
  assert.strictEqual(t3.text, '[operator] what about the zeppelin');
  const s = sets();
  assert.strictEqual(Buffer.byteLength(s[0][0].content), 47558);
  assert.strictEqual(s[1][0].content, s[0][0].content);
  assert.strictEqual(s[2][0].content, s[0][0].content);
  assert.deepStrictEqual(entries.filter((e) => e.kind === 'answer').map((e) => e.delivered), [[], [bigId(10)], []]);
});

test('a reversal written after the head is named each turn and its successor rides first, ahead of eight distractors', async () => {
  const root = copyScope('reversal', ['reversal-20261201-r0ld']);
  const { conv, turns } = setup(root);
  await conv.handle('@reversal when do tournament prize payouts go out');
  fs.cpSync(path.join(FIXTURES, 'reversal'), path.join(root, 'reversal'), { recursive: true });
  await conv.handle('and the tournament prize payouts this week?');
  await conv.handle('and the tournament prize payouts this week?');
  const [t1, t2, t3] = turns();
  const gone = '\nreversal-20261201-r0ld, shown above, has been superseded by reversal-20261210-r2nw on 2026-12-10.\n';
  assert.ok(!t1.ctx.includes('superseded'));
  assert.ok(t2.ctx.includes(gone));
  assert.ok(t2.text.startsWith(`[operator] and the tournament prize payouts this week?${FEED}=== records/reversal-20261210-r2nw.md, dated 2026-12-10 10:00Z\n`));
  assert.ok(t2.text.includes('c1 statement: Winners receive their money each Monday through the wallet app.\n'));
  assert.strictEqual(count(t2.text, '=== records/'), 8);
  assert.ok(t3.ctx.includes(gone));
  assert.ok(!t3.text.includes('reversal-20261210-r2nw'));
});

test('a record superseded in full is never attached to a member feed: its successor rides in its place, and nothing names the old one as current', () => {
  const root = mkTmpRoot('assistant-feed-pair-');
  const base = ['scope: pair', 'node: murmur', 'writer: pair-lead', 'kind: decision', 'topics: core', 'taken_by: self'];
  writeRecord(root, 'pair', 'pair-20261201-old1', ['id: pair-20261201-old1', ...base.slice(0, 3), 'recorded_at: 2026-12-01T10:00:00Z', ...base.slice(3), '', 'c1 statement: The zeppelin docks at noon.']);
  writeRecord(root, 'pair', 'pair-20261202-new1', ['id: pair-20261202-new1', ...base.slice(0, 3), 'recorded_at: 2026-12-02T10:00:00Z', ...base.slice(3), 'supersedes: pair-20261201-old1 all replaces', '', 'c1 statement: The airship moors at dusk.']);
  const others = Array.from({ length: 7 }, (_, k) => `pair-20261203-d00${k + 1}`);
  for (const id of others) writeRecord(root, 'pair', id, [`id: ${id}`, ...base.slice(0, 3), 'recorded_at: 2026-12-03T10:00:00Z', ...base.slice(3), '', 'c1 statement: The zeppelin docks at noon on the east tower.']);
  const f = context.feed('pair', { records, root, text: 'zeppelin docks noon east tower', messages: [] });
  assert.deepStrictEqual(f.ids, ['pair-20261203-d007', 'pair-20261203-d006', 'pair-20261203-d005', 'pair-20261203-d004', 'pair-20261203-d003', 'pair-20261203-d002', 'pair-20261203-d001', 'pair-20261202-new1']);
  assert.ok(!f.block.includes('=== records/pair-20261201-old1.md'));
  assert.ok(!f.block.includes('before answering'), f.block);
});

test('records looks up several words in any order, ids whole, a topic, a date, and cuts with a host line', async () => {
  const root = bigScope();
  const ports = createLocalPorts({ fs, path, recordsLib: records, recordsRoot: root });
  const one = 'records big: 1 match, best first; metadata only, read one whole with ids\nbig-20260111-n010 2026-01-11 decision [ladder] closed';
  assert.strictEqual(await ports.records({ scope: 'big', text: 'zeppelin rung' }), one);
  assert.strictEqual(await ports.records({ scope: 'big', text: 'rung zeppelin' }), one);
  assert.strictEqual(await ports.records({ scope: 'big', text: 'zeppelin blimp' }), 'records big: 1 match, none with all 2 words; these have 1, best first; metadata only, read one whole with ids\nbig-20260111-n010 2026-01-11 decision [ladder] closed');
  const track = (await ports.records({ scope: 'big', topic: 'track' })).split('\n');
  assert.deepStrictEqual([track.length, track[0], track[100]], [101, 'records big (topic track): 100 records, newest first; metadata only, read one whole with ids', 'big-20260101-n000 2026-01-01 decision [track] closed']);
  assert.strictEqual((await ports.records({ scope: 'big', since: '2026-10-20' })).split('\n').length, 9);
  assert.strictEqual(await ports.records({ scope: 'big', text: 'rung', topic: 'track', since: '2026-10-20' }), 'records big (topic track, since 2026-10-20): 2 matches, best first; metadata only, read one whole with ids\nbig-20261025-n297 2026-10-25 question [track] open\nbig-20261022-n294 2026-10-22 decision [track] open');
  const many = (await ports.records({ scope: 'big', text: 'rung' })).split('\n');
  assert.deepStrictEqual([many.length, many[21]], [22, '[280 more not shown: narrow the call with text, topic or since]']);
  const shown = await ports.records({ scope: 'big', ids: [bigId(40), bigId(299), 'big-20990101-zzzz'] });
  assert.ok(shown.startsWith(`record ${bigId(40)} (big/records/${bigId(40)}.md), dated 2026-02-10 10:00Z\n`));
  assert.ok(shown.includes(`\nrecord ${bigId(299)} (big/records/${bigId(299)}.md), dated ${day(299)} 10:00Z\n`));
  assert.ok(shown.endsWith('\nnot found in big: big-20990101-zzzz'));
  assert.ok((await ports.records({ scope: 'big', ids: [bigId(50)] })).startsWith('big-20260220-n050 is superseded by big-20260531-n150 on 2026-05-31; read big-20260531-n150 for the current position.\nrecord big-20260220-n050 '));
  const slugs = Array.from({ length: 4 }, (_, k) => `wide-${String(k).repeat(43)}`).join(' ');
  for (let i = 0; i < 120; i++) {
    const id = `big-20261201-w${String(i).padStart(3, '0')}`;
    writeRecord(root, 'big', id, [`id: ${id}`, 'scope: big', 'node: murmur', 'writer: big-lead', 'recorded_at: 2026-12-01T10:00:00Z', 'kind: decision', `topics: ${slugs}`, 'taken_by: self', '', 'c1 statement: Wide.']);
  }
  const wide = (await ports.records({ scope: 'big', topic: `wide-${'0'.repeat(43)}` })).split('\n');
  assert.ok(Buffer.byteLength(wide.join('\n')) <= 24000);
  assert.deepStrictEqual([wide.length, wide[wide.length - 1]], [99, '[23 more not shown: narrow the call with text, topic or since]']);
});

test('a slug thread reaches a record outside its slug through mcp__clodex__records, and a citation never read whole is marked', async () => {
  const root = copyScope('slugs');
  const { conv, tools, plan, entries } = setup(root);
  let found = null;
  plan.push({
    during: async () => { found = await tools.handle(conv.proc('desk'), { tool: 'records', args: { scope: 'slugs', text: 'quokka mascot' } }); },
    text: 'Per [slugs-20261203-b1bb c1] and [slugs-20261130-zz99 c1].\n\nclaims: 1 answered',
  });
  await conv.handle('@slugs/alpha what is the mascot');
  assert.deepStrictEqual(found, { ok: true, status: 'ok', reply: 'records slugs: 1 match, best first; metadata only, read one whole with ids\nslugs-20261203-b1bb 2026-12-03 decision [beta] open' });
  const answer = entries.find((e) => e.kind === 'answer');
  assert.deepStrictEqual(answer.unread, ['slugs-20261130-zz99']);
  assert.deepStrictEqual(renderEntry(answer).slice(-1), [{ text: 'cited without reading: slugs-20261130-zz99', dim: true }]);
});

test('a record read whole with ids this turn is not marked; one only listed is', async () => {
  const root = bigScope();
  const { conv, tools, plan, entries } = setup(root);
  plan.push({
    during: async () => { await tools.handle(conv.proc('desk'), { tool: 'records', args: { scope: 'big', ids: [bigId(5)] } }); },
    text: `Per [${bigId(5)} c1] and [${bigId(6)} c1].\n\nclaims: 1 answered`,
  });
  await conv.handle('@big hello there');
  assert.deepStrictEqual(entries.find((e) => e.kind === 'answer').unread, [bigId(6)]);
});

test('a citation of an id the host named outside a record is not marked, one named only inside a record it read is a mention, one named nowhere is unread', () => {
  const given = [
    '[host] Start of thread `big`.\n## Owed\n- question big-20261213-own1: debian waits for the operator.\n=== records/big-20261201-read.md, dated 2026-12-01 10:00Z\nid: big-20261201-read\nc1 statement: As big-20261130-ment said.\n=== Index of the records not loaded whole above, newest first\nbig-20261101-list 2026-11-01 decision [x] open\n',
    'big-20261202-tool is superseded by big-20261203-next on 2026-12-03; read big-20261203-next for the current position.\nrecord big-20261202-tool (big/records/big-20261202-tool.md), dated 2026-12-02 10:00Z\nc1 statement: As big-20261129-tmen said.\nnot found in big: big-20261127-gone',
    'records big: 1 match, best first; metadata only, read one whole with ids\nbig-20261128-srch 2026-11-28 decision [x] open',
  ];
  const text = 'Per [big-20261213-own1 c1], [big-20261201-read c1], [big-20261130-ment c1], [big-20261101-list], [big-20261129-tmen], [big-20261203-next], [big-20261128-srch], [big-20261127-gone] and [big-20990101-none].';
  assert.deepStrictEqual(citationsOf(text, ['big-20261201-read', 'big-20261202-tool'], given), { unread: ['big-20261127-gone', 'big-20990101-none'], mentioned: ['big-20261130-ment', 'big-20261129-tmen'] });
  assert.deepStrictEqual(renderEntry({ kind: 'answer', thread: 'big', text: 'x', usd: 0, ms: 0, tier: 'all', unread: ['big-20990101-none'], mentioned: ['big-20261130-ment'] }).slice(-1), [{ text: 'cited without reading: big-20990101-none; cited from a mention, not read: big-20261130-ment', dim: true }]);
});

test('an id the thread head names on its card or index is not marked when cited, and one named only inside a record read this turn is marked as a mention', async () => {
  const root = bigScope();
  const { conv, tools, plan, entries, sets } = setup(root);
  const step = { text: ANSWER };
  let listed = null;
  step.during = async () => {
    const head = sets()[0][0].content;
    const whole = context.wholeIn([{ content: head }]);
    const index = head.slice(head.indexOf('=== Index'));
    listed = (/^(big-\d{8}-n\d{3}) /m.exec(index) || [])[1] || null;
    assert.ok(listed && !whole.has(listed), `ENTER: the head lists ${listed} by metadata only`);
    assert.ok(!head.includes(bigId(5)), 'ENTER: the head never names the record only mentioned');
    await tools.handle(conv.proc('desk'), { tool: 'records', args: { scope: 'big', ids: [bigId(105)] } });
    step.text = `Per [${listed} c1], [${bigId(105)} c1] and [${bigId(5)} c1].\n\nclaims: 1 answered`;
  };
  plan.push(step);
  await conv.handle('@big hello there');
  const answer = entries.find((e) => e.kind === 'answer');
  assert.deepStrictEqual([answer.unread, answer.mentioned], [undefined, [bigId(5)]]);
});

test('ids takes at most 8 and since takes a date only', async () => {
  const root = copyScope('slugs');
  const { conv, tools, plan } = setup(root);
  const got = [];
  plan.push({
    during: async () => {
      got.push(await tools.handle(conv.proc('desk'), { tool: 'records', args: { scope: 'slugs', ids: Array.from({ length: 9 }, () => 'slugs-20261201-a1aa') } }));
      got.push(await tools.handle(conv.proc('desk'), { tool: 'records', args: { scope: 'slugs', since: 'yesterday' } }));
      got.push(await tools.handle(conv.proc('desk'), { tool: 'records', args: { scope: 'slugs', limit: 3 } }));
    },
  });
  await conv.handle('@slugs hello there');
  assert.deepStrictEqual(got.map((r) => r.error), [
    'records refused (invalid): the arguments are not valid for this tool (ids must hold at most 8). The data was NOT read.',
    'records refused (invalid): the arguments are not valid for this tool (since must match ^\\d{4}-\\d{2}-\\d{2}$). The data was NOT read.',
    'records refused (invalid): the arguments are not valid for this tool (an argument this tool does not take). The data was NOT read.',
  ]);
});

test('a carry drops the records the feed attached and keeps the operator\'s words', () => {
  const kept = `[operator] what about the zeppelin${FEED}=== records/big-20260111-n010.md\nid: big-20260111-n010\n`;
  const topic = { ...topics.fresh('big'), lastTurnAt: new Date(NOON).toISOString(), messages: [...topics.seed('big', 'card'), { role: 'user', content: kept }, { role: 'assistant', content: ANSWER }] };
  const out = topics.prepare(topic, { now: NOON, card: { text: 'card', sha: 'x' }, cutAtTokens: 1 });
  assert.strictEqual(out.rebuilt.reason, 'size');
  assert.deepStrictEqual(out.messages.slice(2), [{ role: 'user', content: '[operator] what about the zeppelin' }, { role: 'assistant', content: ANSWER }]);
});
