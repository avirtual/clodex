'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');

const { createRemoteWiring } = require('../remote-wiring');
const { mkPark } = require('./lib/session-fixtures');
const { tmpHomeOs } = require('./lib/tmp-roots');

const NO_REPLY = '(no reply path)';
const OPEN_REQUESTS = { summary() {}, count() {} };

function wireDoors({ seatIntents = undefined } = {}) {
  const { m, injected } = mkPark({
    getPeerManager: () => null,
    shouldHoldDm: require('../proxy-util').shouldHoldDm,
    MSG_SPILL_THRESHOLD: 500,
    spillToFile: (sender, body, recipient) => `/tmp/spill-${recipient}-${sender}-${body.length}.txt`,
    getPersistence: () => ({ list: () => [], get: (n) => (n === 'seat' ? { intents: seatIntents } : null) }),
  });
  let srv = null;
  const deps = {
    path,
    fs: require('fs'),
    os: tmpHomeOs(),
    log: { info() {}, warn() {}, error() {} },
    DEFAULT_WORKSPACE_ID: 'default',
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    REGISTRY_DIR: '/tmp/reg',
    OUTBOX_DIR: '/tmp/outbox',
    SELF_LABEL: 'testbox',
    parseCtxFile: () => null,
    countTurns: () => ({ ok: true, turns: 0, lastTurnTs: null, skipped: 0 }), jsonlToMessages: () => [],
    sliceSince: () => ({ messages: [] }),
    ensureDir: () => {},
    homeRelativize: (x) => x,
    claimOutbox: () => [],
    listOutboxOrigins: () => [],
    manager: m,
    proxyPoller: { snapshot: () => null },
    loadManifest: () => { throw new Error('no teams here'); },
    restartClodex: () => {},
    restartSession: () => {},
    peerProxyView: () => null,
    readSessionArgs: () => ({ ok: false }),
    applySessionArgs: () => ({ ok: true }),
    readSkillCatalog: () => ({ ok: false }),
    applySessionSkills: () => ({ ok: false }),
    fetchProxyContext: () => {},
    fetchProxyReport: () => {},
    fetchProxyBust: () => {},
    fetchSessionFiles: () => {},
    fetchFilePeek: () => {},
    fetchFileDiff: () => {},
    CLAUDE_TOOLS: ['Bash', 'Read'],
    getPromptLibrary: () => ({ list: () => [] }),
    getAgentLibrary: () => ({ list: () => [] }),
    getSkillLibrary: () => ({ list: () => [] }),
    getPersistence: () => ({ list: () => [], get: () => null }),
    getUiSettings: () => ({ get: () => ({ remoteEnabled: true, remotePort: 0 }) }),
    getWorkspaces: () => ({ get: () => ({}) }),
    getNotifications: () => null,
    openRequests: OPEN_REQUESTS,
    getRemoteServer: () => srv,
    setRemoteServer: (v) => { srv = v; },
    setRemoteError: () => {},
    getDrawerPtys: () => null,
    readRemoteEnvToken: () => null,
    resolveRemoteToken: (a, b) => a || b || null,
    appVersion: '9.9.9',
    isPackaged: () => false,
    getWebInfo: () => null,
    getWirescopeInfo: () => null,
  };

  const remoteMod = require('../remote');
  const orig = remoteMod.RemoteServer;
  let opts = null;
  remoteMod.RemoteServer = function (o) {
    opts = o;
    return { start: () => Promise.resolve(), stop() {}, port: 0, notifySessions() {}, setWtermCallbacks() {} };
  };
  try {
    createRemoteWiring(deps).syncRemoteServer();
  } finally {
    remoteMod.RemoteServer = orig;
  }

  m.sessions.set('seat', { name: 'seat', agentType: 'claude', activityState: 'idle', activityTs: Date.now() });
  return { m, injected, send: opts.send, deliverDm: opts.deliverDm, replyNote: opts.replyNote, openRequests: opts.openRequests };
}

test('t886: the operator door (POST /api/sessions/:name/dm) delivers the canonical [agent:from user] shape', async () => {
  const { injected, send } = wireDoors();
  const out = await send('seat', 'ship it');
  assert.deepStrictEqual(out, { ok: true });
  assert.strictEqual(injected.length, 1, 'exactly one delivery reached the seat');
  assert.strictEqual(injected[0], '[agent:from user] ship it',
    'the operator door produces the canonical shape, and nothing else rides it');
});

test('the operator door refuses a dm to a bash session by saying it is a bash session', async () => {
  const { m, injected, send } = wireDoors();
  m.sessions.set('sh', { name: 'sh', type: 'bash', agentType: null });
  const before = injected.length;
  assert.deepStrictEqual(await send('sh', 'ls'), {
    ok: false, code: 409,
    error: '"sh" is a bash session — only agent sessions receive dms (run a command in it with: exec sh <command>)',
  });
  assert.strictEqual(injected.length, before, 'nothing was delivered');
  assert.deepStrictEqual(await send('ghost', 'hi'), { ok: false, error: 'Session not found' });
  m.sessions.set('deadsh', { name: 'deadsh', type: 'bash', agentType: null, _dead: true });
  assert.deepStrictEqual(await send('deadsh', 'ls'), { ok: false, error: 'Session not found' });
  assert.strictEqual(injected.length, before, 'nothing was delivered');
});

test('t886: an operator delivery contains no [agent:dm substring anywhere', () => {
  const { m, injected, send } = wireDoors();
  m.sessions.set('user', { name: 'user', agentType: 'claude', activityState: 'idle', activityTs: Date.now() });
  assert.strictEqual(m._isDmReachable('user'), true,
    'ENTER: `user` is dm-reachable, so the trailer is suppressed by the guard under test '
    + 'rather than by an unreachable sender — without this the absence below is vacuous');
  send('seat', 'ship it');
  assert.strictEqual(injected.at(-1).includes('[agent:dm'), false,
    'a human has no dm address: an advertised one is a hole that silently discards the reply');
  assert.strictEqual(injected.at(-1).includes(NO_REPLY), false,
    'and no no-reply marker either: `user` is a system sender, not a correspondent that failed');
});

test('t886/t936: the peer-agent door (/api/dm) delivers a reachable peer bare — no trailer, no marker', () => {
  const { injected, deliverDm } = wireDoors();
  const out = deliverDm({ to: 'seat', from: 'bob', origin: 'peerbox', body: 'hi' });
  assert.deepStrictEqual(out, { ok: true, delivered: true });
  assert.strictEqual(injected.at(-1), '[agent:from bob@peerbox] hi',
    'an answerable peer dm costs zero bytes beyond the prefix');
});

test('t886/t936: a GATED receiver on the agent path IS marked — the operator-path silence is measured', () => {
  const { injected, deliverDm } = wireDoors({ seatIntents: [] });
  deliverDm({ to: 'seat', from: 'bob', origin: 'peerbox', body: 'hi' });
  assert.strictEqual(injected.at(-1), '[agent:from bob@peerbox] hi ' + NO_REPLY,
    'the seat cannot dm, so its reply would drop and the delivery says so. Same door and same sender '
    + 'as the operator case above — only the receiver gate differs, which is the ENTER the old byte-pin '
    + 'gave: without it, `user` drawing no marker cannot be told from a marker nothing emits anywhere');
});

test('t886: an operator delivery over the spill threshold keeps the shape and the silence', () => {
  const { m, injected, send } = wireDoors();
  m.sessions.set('user', { name: 'user', agentType: 'claude', activityState: 'idle', activityTs: Date.now() });
  send('seat', 'x'.repeat(4000));
  const text = injected.at(-1);
  assert.ok(text.startsWith('[agent:from user] Message ('),
    'the pointer line carries the same operator prefix');
  assert.strictEqual(text.includes('[agent:dm'), false,
    'the trailer rides the POINTER line, so a spilled operator message is where a suppression bug would surface');
});

test('t1457: a client tag rides right after the operator marker, inline and on the spill pointer line', () => {
  const { injected, send } = wireDoors();
  send('seat', 'ship it', [], 'ios');
  assert.strictEqual(injected.at(-1), '[agent:from user] (via ios) ship it');
  send('seat', 'x'.repeat(4000), [], 'ios');
  assert.ok(injected.at(-1).startsWith('[agent:from user] (via ios) Message ('), injected.at(-1));
  send('seat', 'ship it');
  assert.strictEqual(injected.at(-1), '[agent:from user] ship it');
});

test('the phone reply door hands openRequests through and tags replyToNote with the send door\'s spoof check', () => {
  const { m, replyNote, openRequests } = wireDoors();
  assert.strictEqual(openRequests, OPEN_REQUESTS);
  const calls = [];
  m.replyToNote = (...a) => { calls.push(a); return { ok: true }; };
  assert.deepStrictEqual(replyNote('n1', 'yes', 'phone'), { ok: true });
  replyNote('n2', 'no', 'seat');
  replyNote('n3', 'eh', 'team');
  replyNote('n4', 'ok');
  assert.deepStrictEqual(calls, [
    ['n1', 'yes', '(via phone)'],
    ['n2', 'no', ''],
    ['n3', 'eh', ''],
    ['n4', 'ok', ''],
  ]);
});
