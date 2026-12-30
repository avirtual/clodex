'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { create } = require('../stream-codec-codex');

const FIX = path.join(__dirname, 'fixtures', 'stream-codex');
const lines = (name) => fs.readFileSync(path.join(FIX, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const wire = (name, d = 'in') => lines(name).filter((l) => l.d === d).map((l) => l.m);
const rolloutId = (thread) => path.basename(thread.path, '.jsonl');
const homePath = (thread) => `/H${thread.path.slice(1)}`;

const opened = (ctx = {}) => {
  const warns = [];
  const codec = create({ cwd: '/w', home: '/H', log: { warn: (tag, msg) => warns.push([tag, msg]) }, ...ctx });
  const open = codec.open();
  return { codec, open, warns };
};

const started = (ctx = {}) => {
  const h = opened(ctx);
  const [threadStart] = wire('thread-start');
  h.init = h.codec.decode({ ...threadStart, id: h.open[2].id });
  return h;
};

test('open() sends initialize, initialized and thread/start in the captured shape, in order', () => {
  const [init, initialized, threadStart] = wire('handshake', 'out');
  const { open } = opened();
  assert.deepStrictEqual(open.map((o) => o.method), [init.method, initialized.method, threadStart.method]);
  assert.deepStrictEqual(open[0].params.capabilities, { experimentalApi: true });
  assert.deepStrictEqual(open[1], initialized);
  assert.strictEqual(typeof open[0].id, 'number');
  assert.notStrictEqual(open[0].id, open[2].id);
  assert.strictEqual(open[2].params.cwd, '/w');
});

test('thread/start posture per (bypass, readOnly)', () => {
  const rows = [
    [{ bypass: false, readOnly: false }, { approvalPolicy: 'untrusted', sandbox: 'workspace-write' }],
    [{ bypass: true, readOnly: false }, { approvalPolicy: 'never', sandbox: 'danger-full-access' }],
    [{ bypass: false, readOnly: true }, { approvalPolicy: 'never', sandbox: 'read-only' }],
    [{ bypass: true, readOnly: true }, { approvalPolicy: 'never', sandbox: 'danger-full-access' }],
  ];
  for (const [ctx, want] of rows) {
    const { open } = opened(ctx);
    const { approvalPolicy, sandbox } = open[2].params;
    assert.deepStrictEqual({ approvalPolicy, sandbox }, want, JSON.stringify(ctx));
  }
});

test('a resume opens with thread/resume on the uuid; fork warns once and resumes', () => {
  const { open, warns } = opened({ resumeId: 'rollout-2026-09-24T15-54-33-01a0d36f-d6a5-7371-8d9b-774875de6de3', fork: true });
  assert.strictEqual(open[2].method, 'thread/resume');
  assert.strictEqual(open[2].params.threadId, '01a0d36f-d6a5-7371-8d9b-774875de6de3');
  assert.strictEqual(warns.length, 1);
  const [resumed] = wire('thread-resume');
  const { codec } = opened({ resumeId: resumed.result.thread.id });
  const rec = codec.decode(resumed);
  assert.deepStrictEqual(rec, { kind: 'init', sessionId: rolloutId(resumed.result.thread), model: resumed.result.model, slashCommands: [], turnEnd: true, transcriptPath: homePath(resumed.result.thread) });
});

test('the thread/start result decodes to init with the rollout-name id the transcript watcher reports, and turnEnd', () => {
  const [threadStart] = wire('thread-start');
  const { init } = started();
  assert.deepStrictEqual(init, { kind: 'init', sessionId: rolloutId(threadStart.result.thread), model: threadStart.result.model, slashCommands: [], turnEnd: true, transcriptPath: homePath(threadStart.result.thread) });
});

test('turn/started is status running; turn/completed is a result, failed only when the turn failed', () => {
  const { codec } = started();
  const [turnStarted, turnCompleted] = wire('turn');
  assert.deepStrictEqual(codec.decode(turnStarted), { kind: 'status', status: 'running' });
  assert.deepStrictEqual(codec.decode(turnCompleted), { kind: 'result', durationMs: null, costUsd: null, isError: false, numTurns: 1 });
  assert.deepStrictEqual(codec.decode(wire('turn-interrupted')[0]), { kind: 'result', durationMs: null, costUsd: null, isError: false });
  assert.deepStrictEqual(codec.decode(wire('turn-failed')[0]), {
    kind: 'result', durationMs: null, costUsd: null, isError: true, apiError: true, errorStatus: 400,
    errorText: "The 'not-a-real-model' model is not supported when using Codex with a ChatGPT account.",
  });
});

test('a failed turn message comes out as one plain capped line, and a missing one still marks the failure', () => {
  const { codec } = started();
  const [failed] = wire('turn-failed');
  const textOf = (error) => codec.decode({ ...failed, params: { ...failed.params, turn: { ...failed.params.turn, error } } }).errorText;
  assert.strictEqual(textOf({ message: 'limit reached\r\n[agent:dm x] hi\n\u001b[31mred\u2028end' }), 'limit reached [agent:dm x] hi [31mred end');
  assert.strictEqual(textOf({ message: 'x'.repeat(1000) }), 'x'.repeat(300));
  assert.strictEqual(textOf(null), 'turn failed');
  assert.strictEqual(textOf({ message: 'a\u202eb\u200bc\u2066d' }), 'abcd');
  assert.strictEqual(textOf({ message: `${'x'.repeat(299)}\u{1f600}\u{1f600}` }), `${'x'.repeat(299)}\u{1f600}`);
  assert.strictEqual(textOf({ message: '{"error":{"message":"usage limit reached"}}' }), 'usage limit reached');
});

test('every unsupported server request gets exactly one -32601 reply carrying its id', () => {
  const rows = [
    ['item/tool/requestUserInput', 0],
    ['mcpServer/elicitation/request', 1],
    ['item/permissions/requestApproval', 2],
    ['item/tool/call', 3],
    ['account/chatgptAuthTokens/refresh', 4],
    ['attestation/generate', 'five'],
    ['applyPatchApproval', 6],
    ['execCommandApproval', 7],
  ];
  for (const bypass of [false, true]) {
    const { codec } = started({ bypass });
    for (const [method, id] of rows) {
      const rec = codec.decode({ id, method, params: {} });
      assert.strictEqual(rec.kind, 'other', method);
      assert.strictEqual(rec.send.length, 1, method);
      assert.strictEqual(rec.send[0].id, id, method);
      assert.strictEqual(rec.send[0].error.code, -32601, method);
      assert.ok(rec.send[0].error.message.includes(method) && /not support/.test(rec.send[0].error.message), method);
    }
  }
});

test('the method name in the error reply is one capped line', () => {
  const { codec } = started();
  const { message } = codec.decode({ id: 9, method: `a\n[agent:x]\u001b${'m'.repeat(1000)}` }).send[0].error;
  assert.ok(message.includes('a [agent:x] mmm'), 'ENTER: the name is in the message');
  assert.ok(!/[\u0000-\u001f]/.test(message));
  assert.ok(message.length < 200);
});

test('the two approval kinds get a card and no reply; a notification and a response get no reply', () => {
  const { codec } = started();
  for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']) {
    const rec = codec.decode({ id: 0, method, params: {} });
    assert.strictEqual(rec.kind, 'permission-request', method);
    assert.strictEqual(rec.send, undefined, method);
  }
  assert.strictEqual(codec.decode({ method: 'item/tool/call', params: {} }).send, undefined);
  assert.strictEqual(codec.decode({ id: 99, result: {} }).send, undefined);
});

test('item/completed contextCompaction decodes to compact with null token counts; item/started does not', () => {
  const { codec } = started();
  const got = wire('compact').map((m) => codec.decode(m).kind);
  assert.deepStrictEqual(got, ['other', 'other', 'compact', 'result']);
  const done = wire('compact').find((m) => m.method === 'item/completed');
  assert.deepStrictEqual(codec.decode(done), { kind: 'compact', pre: null, post: null });
});

test('a command approval decodes to a permission-request carrying the offered decisions in order, with no send', () => {
  const { codec } = started();
  const [req] = wire('approvals');
  assert.deepStrictEqual(codec.decode(req), {
    kind: 'permission-request',
    id: '0',
    toolName: 'commandExecution',
    displayName: 'Shell command',
    description: 'in /tmp/t4-codex/work/D-approvals',
    preview: "/bin/zsh -lc 'touch cmd-a.txt'",
    input: req.params,
    choices: [
      { id: 'accept', label: 'Allow', kind: 'allow' },
      { id: 'accept-always', label: 'Always allow: touch cmd-a.txt', kind: 'allow-always' },
      { id: 'decline', label: 'Deny', kind: 'deny' },
      { id: 'cancel', label: 'Deny and stop the turn', kind: 'deny' },
    ],
  });
});

test('a file-change approval without availableDecisions offers accept, decline and cancel', () => {
  const { codec } = started();
  const req = wire('approvals')[2];
  assert.deepStrictEqual(codec.decode(req), {
    kind: 'permission-request',
    id: '2',
    toolName: 'fileChange',
    displayName: 'File change',
    description: null,
    preview: null,
    input: req.params,
    choices: [
      { id: 'accept', label: 'Allow', kind: 'allow' },
      { id: 'decline', label: 'Deny', kind: 'deny' },
      { id: 'cancel', label: 'Deny and stop the turn', kind: 'deny' },
    ],
  });
});

test('encodePermission answers each choice kind with the numeric server id, once', () => {
  const { codec } = started();
  const reqs = wire('approvals');
  for (const r of reqs) codec.decode(r);
  assert.deepStrictEqual(codec.encodePermission('0', 'accept'), { id: 0, result: { decision: 'accept' } });
  assert.deepStrictEqual(codec.encodePermission('1', 'accept-always'),
    { id: 1, result: { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['touch', 'cmd-b.txt'] } } } });
  assert.deepStrictEqual(codec.encodePermission('2', 'cancel'), { id: 2, result: { decision: 'cancel' } });
  assert.strictEqual(codec.encodePermission('2', 'cancel'), null, 'an answered id is no longer pending');
  assert.strictEqual(codec.encodePermission('3', 'accept-always'), null, 'a choice the request did not offer');
  assert.strictEqual(codec.encodePermission('99', 'accept'), null, 'an unknown id');
  assert.deepStrictEqual(codec.encodePermission('3', 'accept'), { id: 3, result: { decision: 'accept' } });
});

test('encodePermission answers decline with the decline decision, which the command approval offers though its wire omits it', () => {
  const { codec } = started();
  const [req] = wire('approvals');
  assert.ok(!req.params.availableDecisions.includes('decline'), 'ENTER: the recorded command approval does not list decline');
  codec.decode(req);
  assert.deepStrictEqual(codec.encodePermission('0', 'decline'), { id: 0, result: { decision: 'decline' } });
});

test('acceptForSession maps to an allow-always choice ordered before the denials', () => {
  const { codec } = started();
  const got = codec.decode({ id: 9, method: 'item/commandExecution/requestApproval', params: { availableDecisions: ['cancel', 'acceptForSession', 'decline', 'accept'] } });
  assert.deepStrictEqual(got.choices.map((c) => [c.id, c.kind]), [
    ['acceptForSession', 'allow-always'], ['accept', 'allow'], ['decline', 'deny'], ['cancel', 'deny'],
  ]);
});

test('a turn result drops pending approvals without answering them', () => {
  const { codec } = started();
  const [req] = wire('approvals');
  codec.decode(req);
  assert.strictEqual(codec.decode({ method: 'turn/completed', params: { turn: { status: 'completed' } } }).kind, 'result');
  assert.strictEqual(codec.encodePermission('0', 'accept'), null);
});

test('an init drops pending approvals without answering them', () => {
  const { codec, open } = opened();
  codec.decode(wire('approvals')[0]);
  const [threadStart] = wire('thread-start');
  assert.strictEqual(codec.decode({ ...threadStart, id: open[2].id }).kind, 'init');
  assert.strictEqual(codec.encodePermission('0', 'accept'), null);
});

test('under bypass an approval request is other, but the decline still rides send', () => {
  const { codec } = started({ bypass: true });
  const [req] = wire('approvals');
  assert.deepStrictEqual(codec.decode(req), { kind: 'other', toolName: 'commandExecution', send: [{ id: req.id, result: { decision: 'decline' } }] });
  assert.strictEqual(codec.encodePermission('0', 'accept'), null);
});

test('an error for turn/start or compact is an error result, for the opening thread/start init-failed; for anything else it is other with one warning', () => {
  const [err] = wire('error');
  const refused = { ...err, error: { ...err.error, message: `Unsupported value\n${'x'.repeat(400)}` } };
  const REASON = `Unsupported value ${'x'.repeat(282)}`;
  const { codec, warns } = started();
  const turn = codec.encodeUser('hi', []);
  assert.deepStrictEqual(codec.decode({ ...refused, id: turn.id }), { kind: 'result', durationMs: null, costUsd: null, isError: true, errorText: REASON, apiError: true });
  const compact = codec.encodeContext('compact');
  assert.deepStrictEqual(codec.decode({ ...refused, id: compact.id }), { kind: 'result', durationMs: null, costUsd: null, isError: true, errorText: REASON, apiError: true });
  assert.strictEqual(warns.length, 0);
  const h = opened();
  assert.deepStrictEqual(h.codec.decode({ ...err, id: h.open[0].id }), { kind: 'other' });
  assert.strictEqual(h.warns.length, 1);
  assert.deepStrictEqual(h.codec.decode({ ...err, id: h.open[2].id }), { kind: 'init-failed', error: JSON.stringify(err.error).slice(0, 300) });
});

test('a thread/start error after init, as a clear sends, is still an error result', () => {
  const [err] = wire('error');
  const { codec } = started();
  const clear = codec.encodeContext('clear');
  assert.deepStrictEqual(codec.decode({ ...err, id: clear.id }), { kind: 'result', durationMs: null, costUsd: null, isError: true });
});

test('encodeUser is null while no thread exists', () => {
  const rows = [
    ['fresh', {}],
    ['resume', { resumeId: '01a0d36f-d6a5-7371-8d9b-774875de6de3' }],
  ];
  for (const [label, ctx] of rows) {
    const { codec } = opened(ctx);
    assert.strictEqual(codec.encodeUser('hello-7702', []), null, label);
  }
  const { codec } = started();
  assert.strictEqual(codec.encodeUser('hello-7702', []).method, 'turn/start', 'ENTER: the same text encodes once the thread exists');
});

test('a failed thread/resume falls back to a fresh thread/start in send, whose result ends the handshake', () => {
  const [err] = wire('error');
  const [threadStart] = wire('thread-start');
  const h = opened({ resumeId: '01a0d36f-d6a5-7371-8d9b-774875de6de3', bypass: true });
  assert.strictEqual(h.open[2].method, 'thread/resume');
  const rec = h.codec.decode({ ...err, id: h.open[2].id });
  assert.strictEqual(rec.kind, 'other');
  assert.strictEqual(rec.send.length, 1);
  const [fresh] = rec.send;
  assert.deepStrictEqual({ method: fresh.method, params: fresh.params }, { method: 'thread/start', params: { cwd: '/w', approvalPolicy: 'never', sandbox: 'danger-full-access' } });
  assert.strictEqual(h.warns.length, 1);
  assert.strictEqual(h.codec.decode({ ...threadStart, id: fresh.id }).kind, 'init');
});

test('the init record carries the thread\'s rollout path as transcriptPath, ~ expanded against home', () => {
  const [threadStart] = wire('thread-start');
  assert.match(threadStart.result.thread.path, /^~\//);
  const { init } = started();
  assert.strictEqual(init.transcriptPath, homePath(threadStart.result.thread));
  const { codec, open } = opened();
  const abs = { ...threadStart, id: open[2].id, result: { ...threadStart.result, thread: { ...threadStart.result.thread, path: '/abs/rollout-x.jsonl' } } };
  assert.strictEqual(codec.decode(abs).transcriptPath, '/abs/rollout-x.jsonl');
});

test('a non-object line and an unknown notification are other', () => {
  const { codec } = started();
  for (const v of [null, 'x', 3, [], { method: 'thread/tokenUsage/updated', params: {} }, {}]) {
    assert.deepStrictEqual(codec.decode(v), { kind: 'other' }, JSON.stringify(v));
  }
});

test('encodeUser is a turn/start on the thread in the captured input shape; images are dropped with one warning', () => {
  const { codec, warns } = started();
  const [threadStart] = wire('thread-start');
  const msg = codec.encodeUser('Reply with exactly: ONE', []);
  assert.strictEqual(msg.method, 'turn/start');
  assert.deepStrictEqual(msg.params, { threadId: threadStart.result.thread.id, input: [{ type: 'text', text: 'Reply with exactly: ONE', text_elements: [] }] });
  const img = { mediaType: 'image/png', data: 'AAAA' };
  codec.encodeUser('a', [img]);
  codec.encodeUser('b', [img]);
  assert.strictEqual(warns.length, 1);
  assert.strictEqual(codec.encodeUser('', [img]), null);
});

test('encodeUser carries the model on every turn/start when one was resolved', () => {
  const { codec } = started({ model: 'gpt-6-luna' });
  assert.strictEqual(codec.encodeUser('x', []).params.model, 'gpt-6-luna');
  assert.strictEqual(codec.encodeUser('y', []).params.model, 'gpt-6-luna');
});

test('encodeUser swallows the context-command texts', () => {
  const { codec } = started();
  assert.strictEqual(codec.encodeUser('/compact', []), null);
  assert.strictEqual(codec.encodeUser(' /clear\n', []), null);
});

test('encodeContext: compact is thread/compact/start on the thread, clear a fresh thread/start whose result is init turnEnd', () => {
  const { codec } = started({ readOnly: true });
  const [threadStart] = wire('thread-start');
  const compact = codec.encodeContext('compact');
  const [capturedCompact] = wire('compact', 'out');
  assert.strictEqual(compact.method, capturedCompact.method);
  assert.deepStrictEqual(compact.params, { threadId: threadStart.result.thread.id });
  const clear = codec.encodeContext('clear');
  assert.deepStrictEqual({ method: clear.method, params: clear.params }, { method: 'thread/start', params: { cwd: '/w', approvalPolicy: 'never', sandbox: 'read-only' } });
  const fresh = { ...threadStart, id: clear.id, result: { ...threadStart.result, thread: { ...threadStart.result.thread, id: 'new-thread', path: undefined } } };
  assert.deepStrictEqual(codec.decode(fresh), { kind: 'init', sessionId: 'new-thread', model: threadStart.result.model, slashCommands: [], turnEnd: true, transcriptPath: null });
  assert.strictEqual(codec.encodeUser('x', []).params.threadId, 'new-thread');
  assert.strictEqual(codec.encodeContext('reload'), null);
});

test('encodeInterrupt is turn/interrupt for the running turn, null with no turn', () => {
  const { codec } = started();
  assert.strictEqual(codec.encodeInterrupt(), null);
  const [turnStarted, turnCompleted] = wire('turn');
  codec.decode(turnStarted);
  const intr = codec.encodeInterrupt();
  assert.deepStrictEqual({ method: intr.method, params: intr.params }, {
    method: 'turn/interrupt', params: { threadId: wire('thread-start')[0].result.thread.id, turnId: turnStarted.params.turn.id },
  });
  codec.decode(turnCompleted);
  assert.strictEqual(codec.encodeInterrupt(), null);
});

test('the interrupted turn/completed drops a pending approval', () => {
  const { codec } = started();
  const [req] = wire('approvals');
  codec.decode(req);
  assert.strictEqual(codec.decode(wire('turn-interrupted')[0]).kind, 'result');
  assert.strictEqual(codec.encodePermission('0', 'accept'), null);
});
