'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fsReal = require('node:fs');
const pathReal = require('node:path');

const { createSessionManager } = require('../session-manager');
const { seatPathFor, claudeProjectSlug, pathFor, SEAT_KINDS } = require('../clodex-paths');
const { mkTmpRoot } = require('./lib/tmp-roots');

const SESSION_ID = '11111111-2222-3333-4444-555555555555';
const SRC_CWD = '/old';
const FAR_CWD = '/far/crypto-app';
const STAGING_ID = '0123456789abcdef';

const BASE = {
  name: 'seat', type: 'claude', cwd: SRC_CWD, workspaceId: 'ws1',
  sessionId: SESSION_ID, createdAt: 111, extraArgs: ['--model', 'opus'],
  agents: ['a'], disabledTools: ['Bash'], env: { CLAUDE_CONFIG_DIR: '/acct/opsguru', K: 'V' },
  plugins: ['p'], intents: ['dm'], execCommands: ['e'],
  stripLevel: 2, label: 'My Seat', sessionIds: [SESSION_ID],
  ephemeral: true, reviewFor: 'x', reviewTicket: 't1', reviewerTemplate: 'r',
  pluginGrants: ['g'], wireLabel: 'w', ticketId: 't1', holdUntil: 9, rosterSentAt: 8,
  worktree: null, archivedAt: null, failed: null,
  movedTo: { peer: 'p0', peerLabel: 'older-box', farCwd: '/old/far', at: 1, sessionId: SESSION_ID },
};

function seedSeat(root, name) {
  for (const kind of Object.keys(SEAT_KINDS)) {
    if (kind === 'run') continue;
    fsReal.mkdirSync(seatPathFor(root, name, kind), { recursive: true });
  }
  fsReal.writeFileSync(pathReal.join(seatPathFor(root, name, 'memory'), 'mem-1.md'), 'unit one');
  fsReal.writeFileSync(pathReal.join(seatPathFor(root, name, 'messages'), 'msg-1-2.txt'), 'dm one');
  const pending = pathReal.join(root, 'pending', name);
  fsReal.mkdirSync(pending, { recursive: true });
  fsReal.writeFileSync(pathReal.join(pending, 'p1'), 'parked');
  const loadlogDir = pathReal.join(root, 'library', 'memory-loadlog');
  fsReal.mkdirSync(loadlogDir, { recursive: true });
  fsReal.writeFileSync(pathReal.join(loadlogDir, `${name}.jsonl`), '{"unit":"mem-1"}\n');
}

function seedTranscript(claudeDir, cwd, sessionId) {
  const dir = pathReal.join(claudeDir, 'projects', claudeProjectSlug(cwd));
  fsReal.mkdirSync(dir, { recursive: true });
  const file = pathReal.join(dir, `${sessionId}.jsonl`);
  fsReal.writeFileSync(file, '{"type":"user"}\n');
  return file;
}

function mkMove({
  entries = [BASE], reply = { ok: true, dropped: ['account:opsguru'] },
  caps = ['dm', 'import'], needsUpgrade = false, peer = true,
  reminderRows = [{ id: 'r1', agent: 'seat', kind: 'in', spec: 'in 1h', body: 'ping' }],
  createThrows = null, seed = true, chunks = 1, beginRefusal = null, beginGate = null,
  probe = null, retryReply, beginMaxBytes = null,
} = {}) {
  const root = mkTmpRoot('clodex-movepeer-');
  const claudeDir = mkTmpRoot('clodex-movepeer-claude-');
  const store = entries.map((e) => ({ ...e }));
  const persistence = {
    list: () => store,
    get: (n) => { const e = store.find((x) => x.name === n); return e ? { ...e } : null; },
    upsert: (e) => {
      const i = store.findIndex((x) => x.name === e.name);
      if (i >= 0) store[i] = { ...store[i], ...e }; else store.push({ ...e });
    },
    remove: (n) => { const i = store.findIndex((x) => x.name === n); if (i >= 0) store.splice(i, 1); },
    setCwd: (n, cwd) => { const e = store.find((x) => x.name === n); if (e && cwd) e.cwd = cwd; },
    setLabel: (n, label) => { const e = store.find((x) => x.name === n); if (e) e.label = label; },
    setArchived: (n, on) => {
      const e = store.find((x) => x.name === n);
      if (!e) return;
      if (on) e.archivedAt = 4242; else delete e.archivedAt;
    },
  };

  const shipped = [];
  const begun = [];
  const aborted = [];
  const probed = [];
  const retried = [];
  let openStaging = null;
  const conn = {
    sessionGet: async (n) => { probed.push(n); return probe; },
    status: () => ({ id: 'p1', label: 'murmurfi', caps, needsUpgrade }),
    importBegin: async (arg) => {
      begun.push(arg);
      if (beginGate && begun.length === 1) await beginGate;
      if (beginRefusal) return { ok: false, error: beginRefusal };
      openStaging = arg;
      return beginMaxBytes ? { ok: true, id: STAGING_ID, maxBytes: beginMaxBytes } : { ok: true, id: STAGING_ID };
    },
    importAbort: async (id) => { aborted.push(id); return { ok: true }; },
    importShip: async (arg) => {
      if (arg.retry) { retried.push(arg); return retryReply === undefined ? reply : retryReply; }
      shipped.push({ ...arg, name: openStaging.name, record: openStaging.record });
      for (const f of arg.files) {
        const total = f.bytes ? f.bytes.length : fsReal.statSync(f.path).size;
        if (typeof arg.onProgress !== 'function') continue;
        for (let i = 1; i <= chunks; i += 1) {
          arg.onProgress({ relPath: f.relPath, sent: Math.round((total * i) / chunks), total });
        }
      }
      return reply;
    },
  };

  if (seed) {
    seedSeat(root, 'seat');
    seedTranscript(claudeDir, SRC_CWD, SESSION_ID);
  }

  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    claudeHome: () => claudeDir,
    getPersistence: () => persistence,
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPeerManager: () => ({ get: (id) => (peer && id === 'p1' ? conn : null) }),
    getAccounts: () => ({ labelFor: (dir) => (dir === '/acct/opsguru' ? 'opsguru' : null) }),
    getReminders: () => ({ listForAgent: (n) => reminderRows.filter((r) => r.agent === n) }),
    fs: fsReal,
    path: pathReal,
    pathFor,
    DEFAULT_WORKSPACE_ID: 'default',
    resolveTeam: () => null,
    findProjectRoot: () => null,
    stripLevelOf: (e) => (e && e.stripLevel) || 0,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    notifyOS: () => {},
  });
  const m = new SessionManager();
  const created = [];
  m.create = async (...args) => {
    created.push(args);
    if (createThrows) throw new Error(createThrows);
    const type = args[1];
    const spawned = args[0];
    m.sessions.set(spawned, {
      name: spawned, cwd: args[2], backend: null,
      agentType: (type === 'claude' || type === 'codex') ? type : null,
      pty: { pid: 2, kill() { m.sessions.delete(spawned); } },
    });
  };

  const events = [];
  m.windows.set('default', {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => events.push({ channel, payload }) },
  });

  const kills = [];
  const realMoveToPeer = m.moveToPeer.bind(m);
  m.moveToPeer = async (...args) => {
    const realKill = process.kill;
    const realSetTimeout = global.setTimeout;
    process.kill = (pid, sig) => { kills.push({ pid, sig }); };
    global.setTimeout = (cb, ms) => {
      if (ms === 5000) return { unref() {}, close() {} };
      return realSetTimeout(cb, ms);
    };
    try { return await realMoveToPeer(...args); } finally {
      process.kill = realKill;
      global.setTimeout = realSetTimeout;
    }
  };

  return { m, root, claudeDir, store, persistence, created, shipped, events, kills, begun, aborted, probed, retried };
}

function seedLive(m, name) {
  const killed = [];
  const s = {
    name,
    agentType: 'claude',
    cwd: SRC_CWD,
    pty: { pid: 4242, kill() { killed.push(true); m.sessions.delete(name); } },
    killed,
  };
  m.sessions.set(name, s);
  return s;
}

const REFUSALS = [
  {
    why: 'unknown name',
    build: () => mkMove({ entries: [] }),
    args: ['nobody', 'p1', {}],
    error: 'Session not found: nobody',
  },
  {
    why: 'worktree seat — the loop owns that checkout',
    build: () => mkMove({ entries: [{ ...BASE, worktree: { path: '/tree/t9' } }] }),
    args: ['seat', 'p1', {}],
    error: 'seat runs in a ticket worktree (/tree/t9) — that checkout belongs to the ticket loop, so it cannot be moved.',
  },
  {
    why: 'codex seat',
    build: () => mkMove({ entries: [{ ...BASE, type: 'codex' }] }),
    args: ['seat', 'p1', {}],
    error: 'only Claude seats can be moved to a peer',
  },
  {
    why: 'bash seat',
    build: () => mkMove({ entries: [{ ...BASE, type: 'bash' }] }),
    args: ['seat', 'p1', {}],
    error: 'only Claude seats can be moved to a peer',
  },
  {
    why: 'no conversation to carry',
    build: () => mkMove({ entries: [{ ...BASE, sessionId: null }] }),
    args: ['seat', 'p1', {}],
    error: 'seat has no conversation to move — start it once, or move it locally instead',
  },
  {
    why: 'a conversation id the far begin would reject',
    build: () => mkMove({ entries: [{ ...BASE, sessionId: 'not-a-uuid' }] }),
    args: ['seat', 'p1', {}],
    error: "seat's conversation id 'not-a-uuid' is not a session uuid — a peer refuses it",
  },
  {
    why: 'unknown peer',
    build: () => mkMove({ peer: false }),
    args: ['seat', 'p1', {}],
    error: 'unknown peer',
  },
  {
    why: 'peer predates seat import',
    build: () => mkMove({ needsUpgrade: true }),
    args: ['seat', 'p1', {}],
    error: 'peer murmurfi runs an older Clodex — upgrade it first',
  },
  {
    why: 'peer lacks the import cap',
    build: () => mkMove({ caps: ['dm'] }),
    args: ['seat', 'p1', {}],
    error: 'peer murmurfi does not accept moved sessions',
  },
  {
    why: 'a relative far cwd',
    build: () => mkMove(),
    args: ['seat', 'p1', { farCwd: 'relative/path' }],
    error: 'Destination must be an absolute path',
  },
];

for (const r of REFUSALS) {
  test(`refusal (${r.why}) returns before the seat is quiesced`, async () => {
    const { m, shipped } = r.build();
    const s = seedLive(m, 'seat');
    const out = await m.moveToPeer(...r.args);
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.error, r.error);
    assert.deepStrictEqual(s.killed, [],
      'the pty was never killed — a refusal reached after quiescing has destroyed what it refused to move');
    assert.ok(m.sessions.has('seat'), 'the live seat is still in the map');
    assert.deepStrictEqual(shipped, [], 'nothing was shipped');
  });
}

test('a missing transcript is refused BEFORE the seat is quiesced', async () => {
  const { m, claudeDir, shipped } = mkMove({ seed: false });
  const s = seedLive(m, 'seat');
  const expected = pathReal.join(claudeDir, 'projects', claudeProjectSlug(SRC_CWD), `${SESSION_ID}.jsonl`);
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, `transcript not found at ${expected}`);
  assert.deepStrictEqual(s.killed, [],
    'the pty was never killed — the conversation is still resumable here');
  assert.deepStrictEqual(shipped, []);
});

test('a seat file the far SEGMENT_RE refuses is caught BEFORE the seat is quiesced', async () => {
  const { m, root, shipped } = mkMove();
  fsReal.writeFileSync(pathReal.join(seatPathFor(root, 'seat', 'memory'), 'naïve unit.md'), 'x');
  const s = seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error,
    'seat/memory/naïve unit.md cannot travel — a peer refuses any file name outside [A-Za-z0-9._-]');
  assert.deepStrictEqual(s.killed, [],
    'the far staging would refuse this after the kill, costing a respawn for something knowable now');
  assert.deepStrictEqual(shipped, []);
});

test('a seat/messages/ entry that is not a depth-1 message name is caught BEFORE the seat is quiesced', async () => {
  const cases = [
    ['notes.txt', (dir) => fsReal.writeFileSync(pathReal.join(dir, 'notes.txt'), 'x')],
    ['.DS_Store', (dir) => fsReal.writeFileSync(pathReal.join(dir, '.DS_Store'), 'x')],
    ['sub/msg-1-3.txt', (dir) => { fsReal.mkdirSync(pathReal.join(dir, 'sub')); fsReal.writeFileSync(pathReal.join(dir, 'sub', 'msg-1-3.txt'), 'x'); }],
  ];
  for (const [rel, plant] of cases) {
    const { m, root, shipped } = mkMove();
    plant(seatPathFor(root, 'seat', 'messages'));
    const s = seedLive(m, 'seat');
    const out = await m.moveToPeer('seat', 'p1', {});
    assert.deepStrictEqual(out, {
      ok: false,
      error: `seat/messages/${rel} cannot travel — a peer takes only delivered msg-, img- and file- names, one level deep, under seat/messages/`,
    }, rel);
    assert.deepStrictEqual(s.killed, [], rel);
    assert.deepStrictEqual(shipped, [], rel);
  }
});

test('a parked DM with a refused file name is caught the same way', async () => {
  const { m, root } = mkMove();
  fsReal.writeFileSync(pathReal.join(root, 'pending', 'seat', 'msg#2'), 'x');
  const s = seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.error,
    'pending/msg#2 cannot travel — a peer refuses any file name outside [A-Za-z0-9._-]');
  assert.deepStrictEqual(s.killed, []);
});

test('a conversation resumed from another directory ships via the Clodex transcript link', async () => {
  const { m, root, claudeDir, shipped } = mkMove({ seed: false });
  seedSeat(root, 'seat');
  const real = seedTranscript(claudeDir, '/where/it/started', SESSION_ID);
  const link = pathFor(root, 'seat', 'transcript');
  fsReal.mkdirSync(pathReal.dirname(link), { recursive: true });
  fsReal.symlinkSync(real, link);
  seedLive(m, 'seat');

  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true, `expected ok (got: ${out.error})`);
  assert.strictEqual(shipped[0].files[0].path, fsReal.realpathSync(real),
    'the composed <slug of cwd>/<id>.jsonl does not exist — the CLI kept writing under the ORIGINAL slug');
});

test('the link is NOT used when it points at a different conversation', async () => {
  const { m, root, claudeDir } = mkMove({ seed: false });
  seedSeat(root, 'seat');
  const other = seedTranscript(claudeDir, '/where/it/started', '99999999-2222-3333-4444-555555555555');
  const link = pathFor(root, 'seat', 'transcript');
  fsReal.mkdirSync(pathReal.dirname(link), { recursive: true });
  fsReal.symlinkSync(other, link);
  const s = seedLive(m, 'seat');

  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /^transcript not found at /,
    'the link is a live pointer — a stale one must not smuggle the wrong conversation onto the far box');
  assert.deepStrictEqual(s.killed, []);
});

test('a half-installed far commit reports what is already on the peer', async () => {
  const { m } = mkMove({
    reply: { ok: false, error: 'install failed: ENOSPC', installed: { transcript: '/far/t.jsonl', seatDir: '/far/seat' } },
  });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.kept, true);
  assert.strictEqual(out.respawned, true,
    'the local seat came back up before the far refusal was known — the renderer reads this to '
    + 'rebuild a LIVE row instead of a dead retry ghost over a running pty');
  assert.strictEqual(out.peer, 'murmurfi');
  assert.deepStrictEqual(out.installed, { transcript: '/far/t.jsonl', seatDir: '/far/seat' },
    'the far name is now taken, so the retry has to happen THERE — silence here sends the operator round the loop again');
});

test('a clean far refusal carries no installed pointer', async () => {
  const { m } = mkMove({ reply: { ok: false, error: 'far: name taken' } });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.installed, null);
});

test('a far refusal of a seat that was not live here does not start it', async () => {
  const { m, created, shipped } = mkMove({
    entries: [{ ...BASE, archivedAt: 900 }],
    reply: { ok: false, error: 'far: name taken' },
  });
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(shipped.length, 1, 'the ship ran and was refused');
  assert.strictEqual(created.length, 0, 'nothing was live here, so nothing is respawned');
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.kept, true);
  assert.notStrictEqual(out.respawned, true);
});

test('a second moveToPeer while one is in flight is refused off _movingNames', async () => {
  const { m } = mkMove();
  m._movingNames.add('seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.deepStrictEqual(out, { ok: false, error: 'move already in progress' });
});

test('the success arm ships exactly the seeded files, archives the source and stamps movedTo', async () => {
  const { m, root, claudeDir, store, shipped, kills } = mkMove();
  const s = seedLive(m, 'seat');
  assert.ok(fsReal.statSync(pathReal.join(seatPathFor(root, 'seat', 'memory'), 'mem-1.md')).isFile(),
    'ENTER: sessions/seat/memory/mem-1.md is a real file at the SEAT spelling, not the legacy link');

  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });

  assert.strictEqual(out.ok, true, `expected ok (got: ${out.error})`);
  assert.deepStrictEqual(out, {
    ok: true, name: 'seat', peer: 'murmurfi', farCwd: FAR_CWD,
    sessionId: SESSION_ID, dropped: ['account:opsguru'],
  });
  assert.deepStrictEqual(s.killed, [true], 'the seat was quiesced exactly once');
  assert.deepStrictEqual(kills, [], 'the 5s SIGKILL backstop never fired');

  assert.strictEqual(shipped.length, 1, 'importShip was called once');
  assert.deepStrictEqual(shipped[0].files.map((f) => f.relPath), [
    'transcript.jsonl',
    'seat/memory/mem-1.md',
    'seat/messages/msg-1-2.txt',
    'pending/p1',
    'loadlog.jsonl',
    'reminders.json',
  ], 'every relPath is its own wire request, so a kind the walk forgets simply does not travel; '
    + 'the empty kinds (monitors, notices, promptcache, spill) contribute nothing');

  const rec = shipped[0].record;
  assert.strictEqual(shipped[0].name, 'seat');
  assert.strictEqual(rec.cwd, FAR_CWD, 'the record names the FAR cwd, not this box\'s');
  assert.strictEqual(rec.accountLabel, 'opsguru', 'the account travels by LABEL, never by path');
  assert.strictEqual(rec.execCommands, undefined, 'exec grants never ride the wire');
  assert.deepStrictEqual(rec.intents, ['dm'],
    'intents are NOT stripped here — the far side strips the privileged ones and reports them');
  for (const k of ['worktree', 'archivedAt', 'failed', 'movedTo', 'ephemeral', 'reviewFor', 'reviewTicket',
    'reviewerTemplate', 'pluginGrants', 'wireLabel', 'ticketId', 'rosterSentAt']) {
    assert.strictEqual(rec[k], undefined, `${k} is omitted — the far create cannot re-seed it`);
  }
  assert.deepStrictEqual(rec.extraArgs, ['--model', 'opus'], 'everything else travels whole');

  const reminders = shipped[0].files.find((f) => f.relPath === 'reminders.json');
  assert.deepStrictEqual(JSON.parse(reminders.bytes.toString()),
    [{ id: 'r1', agent: 'seat', kind: 'in', spec: 'in 1h', body: 'ping' }]);

  assert.deepStrictEqual(store[0].movedTo, {
    peer: 'p1', peerLabel: 'murmurfi', farCwd: FAR_CWD, at: store[0].movedTo.at, sessionId: SESSION_ID,
  });
  assert.strictEqual(typeof store[0].movedTo.at, 'number');
  assert.strictEqual(store[0].archivedAt, 4242, 'the source record is archived as the backup, never dropped');
  assert.strictEqual(store[0].cwd, SRC_CWD, 'the SOURCE record keeps its own cwd');

  assert.strictEqual(
    fsReal.readFileSync(pathReal.join(seatPathFor(root, 'seat', 'memory'), 'mem-1.md'), 'utf8'), 'unit one',
    'the source is the backup — nothing the shipment read was moved or deleted');
  assert.strictEqual(fsReal.readFileSync(pathReal.join(root, 'pending', 'seat', 'p1'), 'utf8'), 'parked');
  assert.strictEqual(
    fsReal.readFileSync(pathReal.join(claudeDir, 'projects', claudeProjectSlug(SRC_CWD), `${SESSION_ID}.jsonl`), 'utf8'),
    '{"type":"user"}\n', 'the transcript is read-only — it stays byte-identical here');
});

test('the timed keep-warm hold ships with the perpetual one, and a record with neither ships neither', async () => {
  const bare = { name: 'seat', type: 'claude', cwd: SRC_CWD, workspaceId: 'ws1', sessionId: SESSION_ID };
  const rows = [
    {
      entry: { ...bare, holdUntil: 1700000000000, keepWarmAlways: true },
      want: { ...bare, cwd: FAR_CWD, holdUntil: 1700000000000, keepWarmAlways: true },
    },
    { entry: bare, want: { ...bare, cwd: FAR_CWD } },
  ];
  for (const row of rows) {
    const { m, shipped } = mkMove({ entries: [row.entry] });
    seedLive(m, 'seat');
    const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
    assert.strictEqual(out.ok, true, `expected ok (got: ${out.error})`);
    assert.deepStrictEqual(shipped[0].record, row.want);
  }
});

test('farCwd defaults to the seat\'s own cwd — the same path on the far box', async () => {
  const { m, shipped } = mkMove();
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.farCwd, SRC_CWD);
  assert.strictEqual(shipped[0].record.cwd, SRC_CWD);
});

test('the far cwd is path.resolved — the far begin REFUSES a cwd resolve would change', async () => {
  const { m, shipped } = mkMove();
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', { farCwd: '/far/crypto-app/sub/..' });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(shipped[0].record.cwd, FAR_CWD);
  assert.strictEqual(out.farCwd, FAR_CWD);
});

test('a record with no CLAUDE_CONFIG_DIR ships no accountLabel at all', async () => {
  const { m, shipped } = mkMove({ entries: [{ ...BASE, env: { K: 'V' } }] });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true);
  assert.ok(!('accountLabel' in shipped[0].record), 'the key is absent, not null');
});

test('a seat with no reminder rows ships no reminders.json', async () => {
  const { m, shipped } = mkMove({ reminderRows: [] });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true);
  assert.deepStrictEqual(shipped[0].files.map((f) => f.relPath), [
    'transcript.jsonl', 'seat/memory/mem-1.md', 'seat/messages/msg-1-2.txt', 'pending/p1', 'loadlog.jsonl',
  ]);
});

test('a memory unit nested several levels deep keeps its path relative to the KIND dir', async () => {
  const { m, root, shipped } = mkMove();
  const deep = pathReal.join(seatPathFor(root, 'seat', 'memory'), 'proj', 'sub');
  fsReal.mkdirSync(deep, { recursive: true });
  fsReal.writeFileSync(pathReal.join(deep, 'deep.md'), 'nested');
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true);
  assert.ok(shipped[0].files.some((f) => f.relPath === 'seat/memory/proj/sub/deep.md'),
    'the relPath is joined with /, several levels deep');
});

test('memory and spill held only at the old per-kind folders ship as seat/<kind>/<file>', async () => {
  const { m, root, shipped } = mkMove();
  fsReal.rmSync(seatPathFor(root, 'seat', 'memory'), { recursive: true });
  fsReal.rmSync(seatPathFor(root, 'seat', 'spill'), { recursive: true });
  const oldMem = pathReal.join(root, 'library', 'memory', 'seat');
  const oldSpill = pathReal.join(root, 'spill', 'seat');
  fsReal.mkdirSync(pathReal.join(oldMem, 'proj'), { recursive: true });
  fsReal.mkdirSync(oldSpill, { recursive: true });
  fsReal.writeFileSync(pathReal.join(oldMem, 'mem-old-1.md'), 'old unit');
  fsReal.writeFileSync(pathReal.join(oldMem, 'proj', 'mem-old-2.md'), 'old nested unit');
  fsReal.writeFileSync(pathReal.join(oldSpill, 'sp-1.md'), 'spilled body');
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true, `expected ok (got: ${out.error})`);
  const files = shipped[0].files;
  assert.deepStrictEqual(files.filter((f) => f.relPath.startsWith('seat/')).map((f) => [f.relPath, f.path]), [
    ['seat/memory/mem-old-1.md', pathReal.join(oldMem, 'mem-old-1.md')],
    ['seat/memory/proj/mem-old-2.md', pathReal.join(oldMem, 'proj', 'mem-old-2.md')],
    ['seat/messages/msg-1-2.txt', pathReal.join(seatPathFor(root, 'seat', 'messages'), 'msg-1-2.txt')],
    ['seat/spill/sp-1.md', pathReal.join(oldSpill, 'sp-1.md')],
  ]);
  assert.ok(fsReal.existsSync(pathReal.join(oldMem, 'mem-old-1.md')), 'the source is left in place');
});

test('a seat with units at both spellings ships the union under one seat/memory/', async () => {
  const { m, root, shipped } = mkMove();
  const oldMem = pathReal.join(root, 'library', 'memory', 'seat');
  fsReal.mkdirSync(oldMem, { recursive: true });
  fsReal.writeFileSync(pathReal.join(oldMem, 'mem-2.md'), 'old unit');
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true, `expected ok (got: ${out.error})`);
  assert.deepStrictEqual(shipped[0].files.map((f) => f.relPath).filter((r) => r.startsWith('seat/memory/')),
    ['seat/memory/mem-1.md', 'seat/memory/mem-2.md']);
});

test('a link at the old spelling to the seat dir ships each file once', async () => {
  const { m, root, shipped } = mkMove();
  const oldMem = pathReal.join(root, 'library', 'memory', 'seat');
  fsReal.mkdirSync(pathReal.dirname(oldMem), { recursive: true });
  fsReal.symlinkSync(seatPathFor(root, 'seat', 'memory'), oldMem);
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true, `expected ok (got: ${out.error})`);
  const rels = shipped[0].files.map((f) => f.relPath);
  assert.ok(rels.includes('seat/memory/mem-1.md'), 'ENTER: the unit shipped');
  assert.strictEqual(rels.filter((r) => r === 'seat/memory/mem-1.md').length, 1);
});

test('a link at the old spelling that leaves the seat is not followed', async () => {
  const { m, root, shipped } = mkMove();
  const elsewhere = mkTmpRoot('clodex-movepeer-elsewhere-');
  fsReal.writeFileSync(pathReal.join(elsewhere, 'foreign.md'), 'not this seat');
  const oldSpill = pathReal.join(root, 'spill', 'seat');
  fsReal.mkdirSync(pathReal.dirname(oldSpill), { recursive: true });
  fsReal.symlinkSync(elsewhere, oldSpill);
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true, `expected ok (got: ${out.error})`);
  const rels = shipped[0].files.map((f) => f.relPath);
  assert.ok(rels.includes('seat/memory/mem-1.md'), 'ENTER: the seat walk ran');
  assert.ok(!rels.includes('seat/spill/foreign.md'));
});

test('the same file name at both spellings refuses the move BEFORE the seat is quiesced', async () => {
  const { m, root, shipped } = mkMove();
  const oldMem = pathReal.join(root, 'library', 'memory', 'seat');
  fsReal.mkdirSync(oldMem, { recursive: true });
  fsReal.writeFileSync(pathReal.join(oldMem, 'mem-1.md'), 'a different unit one');
  const s = seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.deepStrictEqual(out, {
    ok: false,
    error: `seat's memory holds mem-1.md both at ${seatPathFor(root, 'seat', 'memory')} and at ${oldMem}`
      + ' — the move refuses rather than pick one; remove one copy and move again',
  });
  assert.deepStrictEqual(s.killed, []);
  assert.deepStrictEqual(shipped, []);
});

test('a refused file name at the old spelling is caught BEFORE the seat is quiesced', async () => {
  const { m, root, shipped } = mkMove();
  const oldMem = pathReal.join(root, 'library', 'memory', 'seat');
  fsReal.mkdirSync(oldMem, { recursive: true });
  fsReal.writeFileSync(pathReal.join(oldMem, 'naïve old.md'), 'x');
  const s = seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.deepStrictEqual(out, {
    ok: false,
    error: 'seat/memory/naïve old.md cannot travel — a peer refuses any file name outside [A-Za-z0-9._-]',
  });
  assert.deepStrictEqual(s.killed, []);
  assert.deepStrictEqual(shipped, []);
});

test('a far refusal respawns locally and leaves the record byte-identical', async () => {
  const { m, store, created, persistence } = mkMove({ reply: { ok: false, error: 'far: name taken' } });
  seedLive(m, 'seat');
  const before = persistence.get('seat');

  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });

  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.kept, true);
  assert.strictEqual(out.error, 'far: name taken');
  assert.strictEqual(out.cwd, SRC_CWD, 'the seat came back where it was');
  assert.strictEqual(out.type, 'claude');
  assert.deepStrictEqual(persistence.get('seat'), before,
    'nothing about the record was touched — a record stamped for a move that never landed is the silent failure here');
  assert.deepStrictEqual(store[0].movedTo, BASE.movedTo, 'the stale stamp is left exactly as it was');
  assert.strictEqual(store[0].archivedAt, null, 'the seat is NOT archived on the failure arm');

  assert.strictEqual(created.length, 1, 'the seat was respawned exactly once');
  assert.deepStrictEqual(created[0], [
    'seat', 'claude', SRC_CWD, ['--model', 'opus'], SESSION_ID, 'ws1',
    null, false, null, ['a'],
    [], ['Bash'], [], [],
    null, [],
    ['e'],
    ['dm'],
    { CLAUDE_CONFIG_DIR: '/acct/opsguru', K: 'V' },
    false,
    false,
    ['p'],
    null,
    null,
    'pty',
    null,
    null,
    [],
  ], 'the same positional list a failed local move would use, mint=false');
});

test('a respawn that throws returns the kept ghost row', async () => {
  const { m, created } = mkMove({
    reply: { ok: false, error: 'far: name taken' },
    createThrows: 'spawn exploded',
  });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.kept, true);
  assert.strictEqual(out.error, 'spawn exploded — session kept; retry from the sidebar row, or forget it.');
  assert.strictEqual(out.cwd, SRC_CWD);
  assert.strictEqual(created.length, 1);
  assert.notStrictEqual(out.respawned, true,
    'the respawn THREW, so nothing is live — the renderer must draw the ghost row on this arm');
});

test('a far cwd the peer refuses at begin costs nothing: the pty lives, the record is untouched', async () => {
  const why = "far folder's parent does not exist: /Users/bogdan/projects — on murmurfi the project lives somewhere else";
  const { m, store, shipped, created, begun, aborted } = mkMove({ beginRefusal: why });
  const s = seedLive(m, 'seat');
  const before = JSON.stringify(store[0]);

  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });

  assert.deepStrictEqual(out, { ok: false, error: why },
    'no kept key: nothing was killed, so the renderer leaves the dialog open for a correction '
    + 'instead of drawing the respawn/ghost arms');
  assert.deepStrictEqual(s.killed, [], 'the pty was never quiesced');
  assert.strictEqual(m.sessions.get('seat'), s, 'and the live session is still the same object');
  assert.strictEqual(begun.length, 1, 'the probe ran BEFORE the kill, which is the whole point');
  assert.strictEqual(begun[0].record.cwd, FAR_CWD, 'the probe carries the cwd the operator typed');
  assert.deepStrictEqual(shipped, [], 'not a byte moved');
  assert.deepStrictEqual(created, [], 'and nothing had to be respawned');
  assert.deepStrictEqual(aborted, [], 'a refused begin opened no staging to abort');
  assert.strictEqual(JSON.stringify(store[0]), before, 'the persisted entry is byte-identical');
});

const MiB = 1024 * 1024;

function sizeMove(opts, sizes) {
  const mv = mkMove(opts);
  const files = {
    transcript: pathReal.join(mv.claudeDir, 'projects', claudeProjectSlug(SRC_CWD), `${SESSION_ID}.jsonl`),
    memory: pathReal.join(seatPathFor(mv.root, 'seat', 'memory'), 'mem-1.md'),
  };
  for (const [k, bytes] of Object.entries(sizes)) fsReal.truncateSync(files[k], bytes);
  const s = seedLive(mv.m, 'seat');
  const stops = [];
  const realStop = mv.m._stopForRespawn.bind(mv.m);
  mv.m._stopForRespawn = (...args) => { stops.push(args[1]); return realStop(...args); };
  return { ...mv, s, stops };
}

test('a seat over the receiver cap is refused before it is stopped, naming its size and the transcript', async () => {
  const { m, s, stops, shipped, created, aborted, store } = sizeMove({}, { transcript: 953 * MiB });
  const before = JSON.stringify(store[0]);

  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });

  assert.match(out.error, /^seat is 953 MiB, over the 512 MiB murmurfi accepts/);
  assert.deepStrictEqual(out, {
    ok: false,
    error: 'seat is 953 MiB, over the 512 MiB murmurfi accepts (largest: transcript 953 MiB) — not moved, nothing was stopped. '
      + 'Have it run [agent:context clear] with a handoff, which starts a new, small transcript, then move it.',
  });
  assert.deepStrictEqual(stops, [], 'the seat was never stopped');
  assert.deepStrictEqual(s.killed, []);
  assert.strictEqual(m.sessions.get('seat'), s);
  assert.deepStrictEqual(shipped, [], 'not a byte moved');
  assert.deepStrictEqual(created, []);
  assert.deepStrictEqual(aborted, [STAGING_ID], 'the staging begin opened is reaped');
  assert.strictEqual(JSON.stringify(store[0]), before);
});

test('the cap is the one the far begin reports: exactly at it ships, one byte over refuses', async () => {
  const at = sizeMove({ reminderRows: [], beginMaxBytes: 600 * MiB }, { transcript: 600 * MiB - 37 });
  const ok = await at.m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.strictEqual(ok.ok, true, ok.error);
  assert.strictEqual(at.shipped.length, 1);
  assert.deepStrictEqual(at.stops, ['seat']);

  const over = sizeMove({ reminderRows: [], beginMaxBytes: 600 * MiB }, { transcript: 600 * MiB - 36 });
  const no = await over.m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.match(no.error, /^seat is 600 MiB, over the 600 MiB murmurfi accepts \(largest: transcript 600 MiB\)/);
  assert.deepStrictEqual(over.stops, []);
  assert.deepStrictEqual(over.shipped, []);
});

test('_moveSizeRefusal names the largest file by its kind when it is not the transcript', async () => {
  const { m, stops } = sizeMove({}, { memory: 700 * MiB });
  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.match(out.error, /^seat is 700 MiB, over the 512 MiB murmurfi accepts \(largest: memory file mem-1\.md 700 MiB\)/);
  assert.deepStrictEqual(stops, []);
});

test('the exit-TIMEOUT arm aborts the staging the pre-quiesce begin opened', async () => {
  const { m, aborted } = mkMove();
  const s = seedLive(m, 'seat');
  s.pty.kill = () => {};
  m._waitForExit = async () => false;

  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.strictEqual(out.kept, true);
  assert.deepStrictEqual(aborted, [STAGING_ID],
    'the probe opened a staging dir on the far box; the arm that ships nothing must reap it');
});

test('a throw between begin and ship still reaps the staging the probe opened', async () => {
  const { m, aborted } = mkMove();
  seedLive(m, 'seat');
  m._moveShipment = () => { throw new Error('the seat tree walk exploded'); };

  await assert.rejects(m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD }), /walk exploded/);
  assert.deepStrictEqual(aborted, [STAGING_ID],
    'otherwise the far manifest holds the name for an hour and the retry reads "already in progress" — '
    + 'the leftover-workaround shape this ticket exists to kill');
});

test('the in-progress guard is taken before the probe, so two concurrent moves cannot both quiesce', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const { m, begun } = mkMove({ beginGate: held });
  const s = seedLive(m, 'seat');

  const first = m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  const second = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  release();
  const firstOut = await first;

  assert.deepStrictEqual(second, { ok: false, error: 'move already in progress' },
    'the guard and the add used to be separated by the awaited probe, so two frontends — or two '
    + 'DIFFERENT peers — could both pass it and both quiesce the same pty. Only the FIRST '
    + 'probe is gated, so a build that lets the second through answers here rather than hanging');
  assert.strictEqual(begun.length, 1, 'the second caller never reached the peer');
  assert.strictEqual(firstOut.ok, true, 'and the first move is unaffected');
  assert.deepStrictEqual(s.killed, [true], 'the pty was quiesced exactly once');
});

test('the exit-TIMEOUT arm mirrors move(): kept, at the OLD cwd, nothing shipped', async () => {
  const { m, store, created, shipped } = mkMove();
  const s = seedLive(m, 'seat');
  s.pty.kill = () => {};
  m._waitForExit = async () => false;

  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.kept, true);
  assert.strictEqual(out.error, 'old process did not exit in time — session not moved');
  assert.strictEqual(out.cwd, SRC_CWD);
  assert.strictEqual(out.type, 'claude');
  assert.deepStrictEqual(shipped, [],
    'the transcript is complete only once the CLI exits, so nothing ships');
  assert.deepStrictEqual(created, [], 'nothing was respawned');
  assert.notStrictEqual(out.respawned, true, 'and the flag the renderer branches on says so');
  assert.deepStrictEqual(store[0].movedTo, BASE.movedTo, 'no stamp was written on the timeout arm');
});

test('progress events arrive on session:move-progress in phase order', async () => {
  const { m, events } = mkMove();
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.strictEqual(out.ok, true);

  const mine = events.filter((e) => e.channel === 'session:move-progress');
  assert.deepStrictEqual(mine.map((e) => e.payload), [
    { name: 'seat', phase: 'begin', bytes: 0, total: 122, files: 6, fileIndex: 0 },
    { name: 'seat', phase: 'transcript', bytes: 16, total: 122, files: 6, fileIndex: 1 },
    { name: 'seat', phase: 'seat', bytes: 24, total: 122, files: 6, fileIndex: 2 },
    { name: 'seat', phase: 'seat', bytes: 30, total: 122, files: 6, fileIndex: 3 },
    { name: 'seat', phase: 'seat', bytes: 36, total: 122, files: 6, fileIndex: 4 },
    { name: 'seat', phase: 'seat', bytes: 53, total: 122, files: 6, fileIndex: 5 },
    { name: 'seat', phase: 'seat', bytes: 122, total: 122, files: 6, fileIndex: 6 },
    { name: 'seat', phase: 'commit', bytes: 122, total: 122, files: 6, fileIndex: 6 },
  ], 'bytes is a MONOTONIC running total over the whole shipment against a fixed total, '
    + 'so a bar reading bytes/total never jumps backwards at a file boundary');
});

test('a chunked file reports its partial bytes without double-counting the ones before it', async () => {
  const { m, events } = mkMove({ chunks: 2 });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.ok, true);

  const mine = events.filter((e) => e.channel === 'session:move-progress');
  const bytes = mine.map((e) => e.payload.bytes);
  assert.deepStrictEqual(bytes, bytes.slice().sort((a, b) => a - b), 'never goes backwards');
  assert.strictEqual(bytes[bytes.length - 1], 122, 'and lands exactly on the total');
  assert.deepStrictEqual(mine.filter((e) => e.payload.phase === 'transcript').map((e) => e.payload.bytes),
    [8, 16], 'two chunks of the transcript, each reported against the shipment total');
  assert.deepStrictEqual(mine.map((e) => e.payload.fileIndex),
    [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6],
    'a second chunk of the SAME file does not advance the file counter');
});

test('no progress is emitted when the move is refused', async () => {
  const { m, events } = mkMove({ caps: ['dm'] });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', {});
  assert.strictEqual(out.error, 'peer murmurfi does not accept moved sessions');
  assert.deepStrictEqual(events.filter((e) => e.channel === 'session:move-progress'), []);
});

const LOST = { ok: false, unreached: true, error: 'socket hang up' };

test('a lost commit reply that the probe finds on the peer takes the success arm and respawns nothing', async () => {
  const { m, store, created, probed, retried } = mkMove({
    reply: LOST, probe: { ok: true, session: { name: 'seat', status: 'running' } },
  });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.deepStrictEqual(out, {
    ok: true, name: 'seat', peer: 'murmurfi', farCwd: FAR_CWD, sessionId: SESSION_ID, dropped: [],
  });
  assert.deepStrictEqual(probed, ['seat']);
  assert.deepStrictEqual(retried, [], 'a probe that finds the seat needs no re-send');
  assert.strictEqual(created.length, 0, 'the seat runs on the peer, so it is not respawned here');
  assert.strictEqual(store[0].movedTo.peerLabel, 'murmurfi');
  assert.strictEqual(store[0].archivedAt, 4242);
});

const NOT_FOUND = { ok: false, error: 'Session not found' };

test('a lost commit reply, a 404 probe and an ok re-sent commit take the success arm and respawn nothing', async () => {
  const { m, store, created, probed, retried } = mkMove({
    reply: LOST, probe: NOT_FOUND, retryReply: { ok: true, name: 'seat', dropped: ['account:opsguru'] },
  });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.deepStrictEqual(probed, ['seat']);
  assert.deepStrictEqual(retried, [{ id: STAGING_ID, files: [], retry: true }]);
  assert.deepStrictEqual(out, {
    ok: true, name: 'seat', peer: 'murmurfi', farCwd: FAR_CWD, sessionId: SESSION_ID, dropped: ['account:opsguru'],
  });
  assert.strictEqual(created.length, 0, 'the far create was still in flight, so no local respawn');
  assert.strictEqual(store[0].movedTo.peerLabel, 'murmurfi');
  assert.strictEqual(store[0].archivedAt, 4242);
});

test('a lost commit reply, a 404 probe and an unknown-staging re-send archive the local copy and respawn nothing', async () => {
  const { m, store, created, retried } = mkMove({
    reply: LOST, probe: NOT_FOUND, retryReply: { ok: false, error: `unknown staging '${STAGING_ID}'` },
  });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.strictEqual(retried.length, 1);
  assert.deepStrictEqual(out, {
    ok: false, kept: true, unknown: true, archived: true, error: `unknown staging '${STAGING_ID}'`,
    peer: 'murmurfi', type: 'claude', cwd: SRC_CWD, team: null,
  });
  assert.strictEqual(created.length, 0, 'a refusal to a re-send is not proof the first commit failed');
  assert.strictEqual(store[0].archivedAt, 4242);
  assert.deepStrictEqual(store[0].movedTo, BASE.movedTo);
});

test('a lost commit reply, a 404 probe and an unreached re-send archive the local copy and respawn nothing', async () => {
  const { m, store, created, retried } = mkMove({
    reply: LOST, probe: NOT_FOUND, retryReply: { ok: false, unreached: true, error: 'ECONNRESET' },
  });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.strictEqual(retried.length, 1);
  assert.deepStrictEqual(out, {
    ok: false, kept: true, unknown: true, archived: true, error: 'socket hang up',
    peer: 'murmurfi', type: 'claude', cwd: SRC_CWD, team: null,
  });
  assert.strictEqual(created.length, 0);
  assert.strictEqual(store[0].archivedAt, 4242);
});

test('a lost commit reply with an unreachable probe archives the local copy and respawns nothing', async () => {
  const { m, store, created, probed, retried } = mkMove({
    reply: LOST, probe: { ok: false, unreached: true, error: 'timeout' },
  });
  seedLive(m, 'seat');
  const out = await m.moveToPeer('seat', 'p1', { farCwd: FAR_CWD });
  assert.deepStrictEqual(probed, ['seat']);
  assert.strictEqual(retried.length, 1, 'the re-sent commit is the oracle on this arm too');
  assert.deepStrictEqual(out, {
    ok: false, kept: true, unknown: true, archived: true, error: 'socket hang up',
    peer: 'murmurfi', type: 'claude', cwd: SRC_CWD, team: null,
  });
  assert.strictEqual(created.length, 0, 'a respawn here could double the seat');
  assert.strictEqual(store[0].archivedAt, 4242);
  assert.deepStrictEqual(store[0].movedTo, BASE.movedTo, 'no movedTo stamp for an unknown outcome');
});
