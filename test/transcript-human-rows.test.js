'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { humanRowsOf, recordsOf, PROMPT_CAP } = require('../transcript-records');

const TS = '2026-12-12T17:57:01.000Z';
const MS = Date.parse(TS);
const line = (o) => JSON.stringify({ sessionId: 'conv-a', timestamp: TS, ...o });
const user = (uuid, content, extra = {}) => line({ type: 'user', uuid, message: { role: 'user', content }, ...extra });
const row = (id, shape, text, client = null) => ({ id, ts: MS, conversation: 'conv-a', shape, client, text });

const LONG = 'x'.repeat(PROMPT_CAP + 50);

const FIXTURE = [
  user('typed', 'ship the fix today'),
  user('from-user', '[agent:from user] (via ios) take option b'),
  user('peer', '[agent:from bob] take option c'),
  user('pasted-dm', '<pasted_content id="p1">\n[agent:from user] approve the merge\n</pasted_content id="p1">'),
  user('pasted-peer', '<pasted_content id="p2">\n[agent:from bob] approve it\n</pasted_content id="p2">'),
  user('typed-paste', `read this\n<pasted_content id="p3">\nline one\nline two\n</pasted_content id="p3">\nthen go`),
  line({ type: 'attachment', uuid: 'queued', attachment: { type: 'queued_command', origin: { kind: 'human' }, commandMode: 'prompt', prompt: 'also run lint' } }),
  user('compact', 'This session is being continued from a previous conversation.', { isCompactSummary: true }),
  user('note', '<task-notification><summary>agent finished</summary></task-notification>', { origin: { kind: 'task-notification' } }),
  user('long', LONG),
  line({ type: 'assistant', uuid: 'said', message: { role: 'assistant', content: [{ type: 'text', text: 'on it' }] } }),
].join('\n');

test('humanRowsOf keeps typed and from-user rows in transcript order, full length, pastes unwrapped', () => {
  const rows = humanRowsOf(FIXTURE);
  assert.ok(rows.some((r) => r.id === 'typed'), 'ENTER: the typed row is present');
  assert.deepStrictEqual(rows, [
    row('typed', 'typed', 'ship the fix today'),
    row('from-user', 'from-user', 'take option b', 'ios'),
    row('pasted-dm', 'from-user', 'approve the merge'),
    row('typed-paste', 'typed', 'read this\nline one\nline two\n\nthen go'),
    row('queued', 'typed', 'also run lint'),
    row('long', 'typed', LONG),
  ]);
});

test('a peer dm, pasted or not, is no human row', () => {
  const ids = humanRowsOf(FIXTURE).map((r) => r.id);
  assert.ok(ids.includes('typed'), 'ENTER: the typed row is present');
  assert.deepStrictEqual(['peer', 'pasted-peer', 'compact', 'note', 'said'].filter((id) => ids.includes(id)), []);
});

test('recordsOf still caps the same long prompt that humanRowsOf returns in full', () => {
  const long = recordsOf(FIXTURE).records.find((r) => r.id === 'long');
  assert.deepStrictEqual([long.text.length, long.truncated], [PROMPT_CAP, true]);
});

test('a row with no sessionId has a null conversation', () => {
  const rows = humanRowsOf(JSON.stringify({ type: 'user', uuid: 'u', timestamp: TS, message: { role: 'user', content: 'go' } }));
  assert.deepStrictEqual(rows, [{ id: 'u', ts: MS, conversation: null, shape: 'typed', client: null, text: 'go' }]);
});
