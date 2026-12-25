'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { intentEnabled } = require('../intent-catalog');
const { createSessionManager } = require('../session-manager');
const { pathFor, runDirFor } = require('../clodex-paths');
const { promptCacheDir } = require('../ipc-prompt-cache');
const { parseCtxFile } = require('../argv-merge');
const { ctxReminderFor, ctxThresholdsFor, CTX_THRESHOLD_MIN } = require('../ctx-reminder');
const { countPending } = require('../pending-store');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { until, turns } = require('./lib/poll');

function harness(t, { realWatch = false } = {}) {
  const root = mkTmpRoot('clodex-t1532-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = { name: 'seat', type: 'claude', createdAt: 1 };
  const infos = [];
  const watchers = new Map();
  const reads = [];
  const runDir = runDirFor(root, 'seat');
  const fsSpy = Object.assign(Object.create(fs), {
    watch: (p, ...rest) => {
      watchers.set(path.relative(runDir, p), rest[rest.length - 1]);
      return realWatch ? fs.watch(p, ...rest) : { close() {} };
    },
    readFileSync: (p, ...rest) => { reads.push(p); return fs.readFileSync(p, ...rest); },
    statSync: (p, ...rest) => { reads.push(p); return fs.statSync(p, ...rest); },
  });
  const PENDING_DIR = path.join(root, 'pending');
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    fs: fsSpy, path, pathFor,
    promptCacheDir,
    PENDING_DIR,
    countPending,
    appVersion: '5.12.0',
    parseCtxFile,
    ctxReminderFor,
    ctxThresholdsFor,
    CTX_THRESHOLD_MIN,
    versionNoticeFor: () => null,
    enqueueNotice: () => true,
    clearNotices: () => {},
    bakePrompt: (r, n, realIpc) => realIpc,
    setupClaudeHook: (n) => {
      fs.mkdirSync(runDirFor(root, n), { recursive: true });
      return path.join(root, 'settings.json');
    },
    resolveProxyAgentId: ({ name }) => name,
    resolveTeam: () => null,
    formatTeamBlock: () => '',
    matchSeatRole: () => null,
    resolveSystemPromptFile: () => null,
    readAppendBodies: () => [],
    buildIpcPrompt: () => 'IPC PROTOCOL v1\n',
    pluginGrammarLines: () => [], intentEnabled,
    mergeClaudeSystemPrompt: (args, ipcPrompt) => ({ cleaned: [...args], append: ipcPrompt }),
    cleanupClaudeHook: () => {},
    cleanupSkills: () => {}, cleanupAgentPlugin: () => {},
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    MSG_DIR: path.join(root, 'messages'),
    runDirFor,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { constructor() {} start() {} stop() {} },
    JsonlWatcher: class { constructor() {} start() {} stop() {} },
    getAgentLibrary: () => ({ list: () => [] }),
    unionEnabled: () => [],
    writeAgentPlugin: () => null, effectiveInjectedAgents: () => [],
    deliverSkills: () => null, skillDeliveryProviders: () => ['claude', 'codex'],
    effectiveInjectedSkills: () => [],
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => ({
      list: () => [record],
      get: (n) => (n === 'seat' ? record : null),
      upsert: () => {},
      setSessionId: () => {},
    }),
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    resolveProxyBase: () => null,
    lastTranscriptWrite: () => null,
    pty: { spawn: () => ({ onData() {}, onExit() {}, pid: 999 }) },
    os: tmpHomeOs(),
    notifyOS: () => {},
    log: { info: (_c, msg) => infos.push(msg), warn: () => {}, error: () => {}, debug: () => {} },
  });
  const m = new SessionManager();
  m._shadowSink = { append() {} };
  m._sendToSession = () => {};
  const sent = [];
  m._broadcast = (channel, payload) => sent.push({ channel, payload });
  return {
    m, root, sent, PENDING_DIR, infos,
    fire: (fname) => watchers.get(fname)('change', fname),
    watched: () => [...watchers.keys()],
    handled: (kind) => reads.filter((p) => p === pathFor(root, 'seat', kind)).length,
    append: (entry) => fs.appendFileSync(pathFor(root, 'seat', 'delivered'), JSON.stringify(entry) + '\n'),
    spawn: async () => {
      try {
        await m.create(
          'seat', 'claude', os.tmpdir(), [], null, 'ws', null, false, null,
          [], [], [], [], [], null, [], [], null, null, false,
        );
      } finally {
        const s = m.sessions.get('seat');
        if (s) {
          try { if (s.sentinel) s.sentinel.stop(); } catch {}
          try { if (s.watcher) s.watcher.stop(); } catch {}
          clearTimeout(s._bootDrainTimer);
        }
      }
    },
  };
}

const ofChannel = (sent, ch) => sent.filter((e) => e.channel === ch).map((e) => e.payload);

test('delivered.jsonl tail: a spooled line broadcasts a delivered ipc-message and the fresh pending-count', async (t) => {
  const h = harness(t);
  await h.spawn();
  t.after(() => { try { h.m._cleanup('seat'); } catch {} });
  assert.deepStrictEqual(h.watched(), ['ctx', 'attn.jsonl', 'delivered.jsonl']);
  fs.mkdirSync(path.join(h.PENDING_DIR, 'seat'), { recursive: true });
  fs.writeFileSync(path.join(h.PENDING_DIR, 'seat', '0009.json'), JSON.stringify({ text: 'still parked' }));
  h.m._lastPendingCounts.set('seat', 3);
  h.sent.length = 0;

  h.append({ ts: 1234, ev: 'PostToolUse', file: '0001.json', head: 'hello there' });
  h.fire('delivered.jsonl');

  assert.deepStrictEqual(ofChannel(h.sent, 'ipc-message'), [
    { ts: 1234, from: 'clodex', to: 'seat', kind: 'delivered', body: 'drained by PostToolUse hook: hello there' },
  ]);
  assert.deepStrictEqual(ofChannel(h.sent, 'pending-count'), [{ name: 'seat', count: 1 }]);
  assert.strictEqual(h.m._lastPendingCounts.get('seat'), 1);
});

test('delivered.jsonl tail: a second append broadcasts only the new line (offset tail, no replay)', async (t) => {
  const h = harness(t);
  await h.spawn();
  t.after(() => { try { h.m._cleanup('seat'); } catch {} });
  h.append({ ts: 1, ev: 'UserPromptSubmit', file: 'a.json', head: 'one' });
  h.fire('delivered.jsonl');
  h.sent.length = 0;

  h.append({ ts: 2, ev: 'PostToolUse', file: 'b.json', head: 'two' });
  h.fire('delivered.jsonl');

  const rows = ofChannel(h.sent, 'ipc-message');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].body, 'drained by PostToolUse hook: two');
  assert.deepStrictEqual(ofChannel(h.sent, 'pending-count'), [{ name: 'seat', count: 0 }]);
  assert.ok(!h.m._lastPendingCounts.has('seat'));
});

test('delivered.jsonl tail: an attn.jsonl event does not read the delivered spool', async (t) => {
  const h = harness(t);
  await h.spawn();
  t.after(() => { try { h.m._cleanup('seat'); } catch {} });
  h.append({ ts: 1, ev: 'PostToolUse', file: 'a.json', head: 'one' });
  h.sent.length = 0;
  h.fire('attn.jsonl');
  assert.deepStrictEqual(ofChannel(h.sent, 'ipc-message'), []);
});

test('delivered.jsonl tail: a journal left by an earlier run is not replayed; the first new line logs claimed 1', async (t) => {
  const h = harness(t);
  fs.mkdirSync(runDirFor(h.root, 'seat'), { recursive: true });
  for (let i = 0; i < 5; i++) h.append({ ts: i, ev: 'UserPromptSubmit', file: `100${i}.json`, head: `old ${i}` });
  await h.spawn();
  t.after(() => { try { h.m._cleanup('seat'); } catch {} });
  h.sent.length = 0;
  h.append({ ts: 9, ev: 'PostToolUse', file: '2000.json', head: 'new' });
  h.fire('delivered.jsonl');
  assert.deepStrictEqual(ofChannel(h.sent, 'ipc-message').map((r) => r.body), ['drained by PostToolUse hook: new']);
  const drains = h.infos.filter((l) => /park-drain for seat \(seat turn/.test(l));
  assert.strictEqual(drains.length, 1);
  assert.match(drains[0], /claimed 1 for delivery/);
});

const STATUS_FILES = ['ctx', 'attn', 'delivered'];
const IN_PLACE = {
  write: (p) => fs.writeFileSync(p, 'written\n'),
  append: (p) => fs.appendFileSync(p, 'appended\n'),
  'truncate in place': (p) => fs.truncateSync(p, 0),
};

for (const kind of STATUS_FILES) {
  for (const [op, act] of Object.entries(IN_PLACE)) {
    test(`status files, real watch: ${op} on ${kind} runs its handler`, async (t) => {
      const h = harness(t, { realWatch: true });
      const file = pathFor(h.root, 'seat', kind);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'prior\n');
      await h.spawn();
      t.after(() => { try { h.m._cleanup('seat'); } catch {} });
      await turns(10);
      const before = h.handled(kind);
      act(file);
      assert.ok(await until(() => h.handled(kind) > before), `${kind} handler did not run after ${op}`);
    });
  }
}

test('status files, real watch: files absent at spawn are created empty and each delivers its first content', async (t) => {
  const h = harness(t, { realWatch: true });
  const ctxSent = [];
  h.m._sendToSession = (...a) => { if (a[1] === 'session-ctx') ctxSent.push(a.slice(1)); };
  const attn = [];
  h.m._routeAttnEntry = (s, entry) => attn.push([s.name, entry]);
  await h.spawn();
  t.after(() => { try { h.m._cleanup('seat'); } catch {} });
  assert.deepStrictEqual(STATUS_FILES.map((k) => fs.readFileSync(pathFor(h.root, 'seat', k), 'utf8')), ['', '', '']);
  await turns(10);
  assert.deepStrictEqual([ctxSent, attn, ofChannel(h.sent, 'ipc-message')], [[], [], []], 'an empty file says nothing');

  fs.writeFileSync(pathFor(h.root, 'seat', 'ctx'), '50\t100000\t200000\tclaude-haiku-4-5\t1.5\tM');
  fs.appendFileSync(pathFor(h.root, 'seat', 'attn'), '{"hook_event_name":"Notification"}\n');
  h.append({ ts: 7, ev: 'PostToolUse', file: '0001.json', head: 'hi' });

  assert.ok(await until(() => ctxSent.length && attn.length && ofChannel(h.sent, 'ipc-message').length));
  assert.deepStrictEqual(ctxSent, [['session-ctx', 'seat', 50, 100000, 200000, 1.5, 'M']]);
  assert.deepStrictEqual(attn, [['seat', { hook_event_name: 'Notification' }]]);
  assert.deepStrictEqual(ofChannel(h.sent, 'ipc-message').map((r) => r.body), ['drained by PostToolUse hook: hi']);
});

test('status tails: a line split across two writes is held until its newline, then routed once and whole', async (t) => {
  const h = harness(t);
  const attn = [];
  h.m._routeAttnEntry = (_s, entry) => attn.push(entry);
  await h.spawn();
  t.after(() => { try { h.m._cleanup('seat'); } catch {} });
  const file = pathFor(h.root, 'seat', 'attn');
  const first = { hook_event_name: 'PreToolUse' };
  const split = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'run caf\u00e9' };
  const bytes = Buffer.from(JSON.stringify(split) + '\n');
  const cut = bytes.indexOf(0xc3) + 1;

  fs.appendFileSync(file, JSON.stringify(first) + '\n');
  fs.appendFileSync(file, bytes.subarray(0, cut));
  h.fire('attn.jsonl');
  assert.deepStrictEqual(attn, [first]);
  h.fire('attn.jsonl');
  assert.deepStrictEqual(attn, [first]);

  fs.appendFileSync(file, bytes.subarray(cut));
  h.fire('attn.jsonl');
  h.fire('attn.jsonl');
  assert.deepStrictEqual(attn, [first, split]);
});

test('ctx: an empty read between two identical statuslines is not a change', async (t) => {
  const h = harness(t);
  const ctxSent = [];
  h.m._sendToSession = (...a) => { if (a[1] === 'session-ctx') ctxSent.push(a[3]); };
  await h.spawn();
  t.after(() => { try { h.m._cleanup('seat'); } catch {} });
  for (const body of ['50\t100000\t200000\tclaude-haiku-4-5', '', '50\t100000\t200000\tclaude-haiku-4-5', '51\t102000\t200000\tclaude-haiku-4-5']) {
    fs.writeFileSync(pathFor(h.root, 'seat', 'ctx'), body);
    h.fire('ctx');
  }
  assert.deepStrictEqual(ctxSent, [50, 51]);
});

test('_cleanup logs a file-watch close over 100 ms with the seat name, and nothing at 100 ms', async (t) => {
  for (const [ms, expected] of [[100, []], [101, ['seat: closing its file watches took 101 ms']]]) {
    const h = harness(t);
    await h.spawn();
    let now = 5000;
    const clock = t.mock.method(performance, 'now', () => now);
    let closed = 0;
    h.m.sessions.get('seat').ctxWatcher = { close() { closed += 1; now += ms; } };
    h.m._cleanup('seat');
    clock.mock.restore();
    assert.strictEqual(closed, 1);
    assert.deepStrictEqual(h.infos.filter((l) => /file watches/.test(l)), expected);
  }
});
