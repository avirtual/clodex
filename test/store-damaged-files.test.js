'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { initStores } = require('../stores');
const { createAccounts } = require('../accounts');
const { createSessionManager } = require('../session-manager');
const { WireTelemetry } = require('../wire-telemetry');
const { createReplies } = require('../operator-assistant-replies');
const { createHolds } = require('../operator-assistant-holds');
const { createEvents, highestHandle } = require('../operator-assistant-events');
const { createSupervisor } = require('../operator-assistant-supervisor');
const { createService } = require('../operator-assistant-service');
const { createTools } = require('../operator-assistant-tools');
const records = require('../scripts/clodex-records');
const { mkTmpRoot } = require('./lib/tmp-roots');

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

function mainTurn() {
  return {
    agent: 'alice', sessionId: 'sid-9', role: 'parent', sideCall: false,
    model: 'claude-sonnet-5', status: 200,
    billing: { tokens: { input_tokens: 100, cache_read_input_tokens: 0, cache_write_5m_tokens: 0, cache_write_1h_tokens: null, cache_write_flat_tokens: null } },
    sessionTotals: { requests: 1, est_usd: 0.5, turns: 1, refusals: 0 },
  };
}

function freshStores(userData, registryDir) {
  return initStores(userData, {
    log: console, registryDir,
    resourcesDir: path.join(registryDir, '__no_seed__'),
    skillsResourcesDir: path.join(registryDir, '__no_seed_skills__'),
    envDefaultsFile: path.join(registryDir, '__no_env_defaults__.json'),
  });
}

function storesRow(file, good, wrong, load, save, expectGood, recovered) {
  return {
    file, good, wrong, expectGood, recovered,
    open(root) {
      const userData = path.join(root, 'ud');
      const registryDir = path.join(root, 'reg');
      fs.mkdirSync(userData, { recursive: true });
      fs.mkdirSync(registryDir, { recursive: true });
      return { dir: userData, stores: freshStores(userData, registryDir) };
    },
    load: (ctx) => load(ctx.stores),
    save: (ctx) => save(ctx.stores),
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 40; i++) await tick(); };
async function until(cond) {
  for (let i = 0; i < 400 && !cond(); i++) await tick();
  assert.ok(cond(), 'condition never held');
}

function assistantHome(root) {
  const dir = path.join(root, 'h');
  fs.mkdirSync(path.join(root, 'rec', 'loose', 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rec', 'loose', 'records', 'loose-20261201-aaaa.md'), 'id: loose-20261201-aaaa\nscope: loose\nnode: n\nwriter: w\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it.\n');
  fs.mkdirSync(path.join(root, 'acct'), { recursive: true });
  fs.writeFileSync(path.join(root, 'acct', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-api03-FAKE-damaged-files' } }));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'off', phone: true }));
  return dir;
}

function assistantService(w, over = {}) {
  const root = path.dirname(w.dir);
  const conn = { online: true, url: 'http://m:7900', teams(cb) { cb({ ok: true, value: [{ name: 'alpha' }] }); } };
  const proc = {
    async setMessages() {}, async abort() { return true; }, async stop() { return true; }, incarnation: () => 'i1', status: () => ({ proc: 'idle', needs: null, pid: null }),
    async turn() { w.turns += 1; return { text: 'Done.\n\nclaims: 1 answered', isError: false, costUsd: 0.01, ms: 5, usage: {}, numRequests: 1 }; },
  };
  return createService({
    home: w.dir, accountDir: path.join(root, 'acct'), bin: '/nonexistent/clodent', recordsRoot: path.join(root, 'rec'), records, log: w.log, routerOptions: { ask: null },
    ports: { local: { board: async () => [], seatTeam: () => null }, peer: { board: async () => w.board.map((r) => ({ ...r })) } },
    deliverAsOperator: () => { throw new Error('a lead was messaged'); }, resolveLead: async () => null, ticketOf: async () => null,
    hasTeam: (t) => /^x\d$/.test(t), listTeams: () => ['x1', 'x2', 'x3', 'x9'],
    peerRows: () => ['p1', 'p2'].map((id) => ({ id, label: id, url: `http://${id}:7900`, token: 'tok' })), peerConnection: () => conn, peerTimers: { setInterval: () => 1, clearInterval() {} },
    makeTools: (deps) => { w.tools = deps; return createTools(deps); },
    createChannel: async () => ({ env: {}, stop() {} }),
    createSupervisor: () => ({ reapOrphan() {}, dispose() {}, status: () => ({ worker: { proc: 'up', needs: null } }), procs: { worker: proc }, member: () => proc, members: () => ({}), handle: () => proc }),
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'utc:start-111', cmdline: () => null },
    ...over,
  });
}

function assistantWorld(root) {
  const w = { dir: assistantHome(root), n: 0, turns: 0, late: [], killed: [], streams: [], board: [{ id: 't1', state: 'done' }], tools: null, on: null };
  w.log = { info() {}, warn: (...a) => console.warn(...a), error: (...a) => console.error(...a) };
  w.queued = () => {
    try { return fs.readFileSync(path.join(w.dir, 'events', 'queue.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.t === 'event').map((l) => [l.ticket, l.kind]); } catch { return []; }
  };
  w.opClient = {
    stored: () => true, has: () => true,
    forNode: () => ({
      hello: async () => ({ ok: true, value: { grants: [{ team: 'alpha', verbs: ['board', 'events'] }], records: [], inbox: false } }),
      events: (o) => { w.streams.push(o); return { close() {}, lastSeen: () => null, cursor: () => null }; },
    }),
  };
  return w;
}

function assistantRow(file, good, wrong, { start = null, load, save, expectGood, recovered }, { opClient = false } = {}) {
  const begin = (w) => {
    if (w.on) return;
    if (!start) {
      fs.writeFileSync(path.join(w.dir, 'members.json'), JSON.stringify({ rev: 0, members: { loose: { label: 'loose', scope: 'loose', sources: [{ node: 'p1', nodeGen: 1, team: 'alpha@0', peer: true }] } } }));
    }
    w.on = start ? start(w) : assistantService(w, opClient ? { opClient: w.opClient } : {});
  };
  return {
    file, good, wrong, expectGood, recovered,
    open: (root) => assistantWorld(root),
    load: (w) => { begin(w); return load(w); },
    save: (w) => { w.n += 1; return save(w); },
    close: (w) => { if (w.on && w.on.dispose) w.on.dispose(); },
  };
}

const ROWS = [
  {
    file: 'accounts.json',
    good: '{"accounts":[{"label":"sub-2","email":null,"configDir":"/tmp/sub-2","plan":"max","addedAt":1}]}',
    wrong: '{"x":1}',
    open(root) {
      const clodexHome = path.join(root, 'clodex');
      const claudeHome = path.join(root, 'home', '.claude');
      fs.mkdirSync(clodexHome, { recursive: true });
      fs.mkdirSync(claudeHome, { recursive: true });
      return { dir: clodexHome, accounts: createAccounts({ fs, path, os: { homedir: () => path.join(root, 'home') }, clodexHome, claudeHome }) };
    },
    load: (ctx) => ctx.accounts.list().map((a) => a.label),
    save: (ctx) => ctx.accounts.add({ label: 'sub-3', plan: 'max', configDir: '/tmp/sub-3' }),
    expectGood: ['default', 'sub-2'],
    recovered: (json) => {
      assert.deepStrictEqual(json.accounts[0], JSON.parse(ROWS[0].good).accounts[0]);
      assert.deepStrictEqual(json.accounts.map((a) => a.label), ['sub-2', 'sub-3']);
    },
  },
  {
    file: 'wire-totals.json',
    good: '{"version":1,"sessions":{"sid-1":{"cost":5,"requests":50,"turns":9,"refusals":0,"ts":1}}}',
    wrong: '{"x":1}',
    open(root) {
      const SessionManager = createSessionManager({
        knownSkillNames: () => [], REGISTRY_DIR: root, fs, path, getUserDataPath: () => root,
      });
      return { dir: root, persist: new SessionManager()._wireTotalsPersist(path.join(root, 'wire-totals.json')) };
    },
    load: (ctx) => {
      if (!ctx.wt) ctx.wt = new WireTelemetry({ persist: ctx.persist });
      return Object.fromEntries(ctx.wt._lifetimeBase);
    },
    save: (ctx) => {
      ctx.wt.noteTurn(mainTurn());
      clearTimeout(ctx.wt._saveTimer); ctx.wt._saveTimer = null;
      ctx.wt._save();
    },
    expectGood: { 'sid-1': { cost: 5, requests: 50, turns: 9, refusals: 0, ts: 1 } },
    recovered: (json) => {
      assert.deepStrictEqual(json.sessions['sid-1'], { cost: 5, requests: 50, turns: 9, refusals: 0, ts: 1 });
      assert.deepStrictEqual(Object.keys(json.sessions).sort(), ['sid-1', 'sid-9']);
    },
  },
  storesRow('workspaces.json', '[{"id":"w1","name":"One","bounds":null}]', '{"x":1}',
    (s) => s.workspaces._load(), (s) => s.workspaces.upsert({ id: 'w2', name: 'Two', bounds: null }),
    [{ id: 'w1', name: 'One', bounds: null }],
    (json) => assert.deepStrictEqual(json, [{ id: 'w1', name: 'One', bounds: null }, { id: 'w2', name: 'Two', bounds: null }])),
  storesRow('reminders.json', '[{"id":"r1","agent":"a","kind":"in","spec":"1m","body":"x","nextFireAt":null,"createdAt":1,"lastFiredAt":null}]', '{"x":1}',
    (s) => s.reminders._load(), (s) => s.reminders.add({ agent: 'b', kind: 'in', spec: '1m' }),
    [{ id: 'r1', agent: 'a', kind: 'in', spec: '1m', body: 'x', nextFireAt: null, createdAt: 1, lastFiredAt: null }],
    (json) => {
      assert.deepStrictEqual(json[0], { id: 'r1', agent: 'a', kind: 'in', spec: '1m', body: 'x', nextFireAt: null, createdAt: 1, lastFiredAt: null });
      assert.deepStrictEqual(json.map((r) => r.agent), ['a', 'b']);
    }),
  storesRow('notifications.json', '[{"id":"n1","from":"a","workspaceId":null,"body":"hi","ts":1,"read":false}]', '{"x":1}',
    (s) => s.notifications._load(), (s) => s.notifications.add({ from: 'b', body: 'yo' }),
    [{ id: 'n1', from: 'a', workspaceId: null, body: 'hi', ts: 1, read: false }],
    (json) => {
      assert.deepStrictEqual(json[0], { id: 'n1', from: 'a', workspaceId: null, body: 'hi', ts: 1, read: false });
      assert.deepStrictEqual(json.map((n) => n.from), ['a', 'b']);
    }),
  storesRow('agent-defaults.json', '{"alice":{"strip":2}}', '[1]',
    (s) => s.agentDefaults._load(), (s) => s.agentDefaults.setStrip('bob', 1),
    { alice: { strip: 2 } },
    (json) => assert.deepStrictEqual(json, { alice: { strip: 2 }, bob: { strip: 1 } })),
  storesRow('ui-settings.json', '{"theme":"light","sidebarFolded":true}', '[1]',
    (s) => { const u = s.uiSettings._load(); return { theme: u.theme, sidebarFolded: u.sidebarFolded }; },
    (s) => s.uiSettings.set({ sidebarFolded: false }),
    { theme: 'light', sidebarFolded: true },
    (json) => assert.deepStrictEqual({ theme: json.theme, sidebarFolded: json.sidebarFolded }, { theme: 'light', sidebarFolded: false })),
  storesRow('env-scopes.json', '{"global":{"K":{"value":"v","secret":true}},"workspaces":{},"seeded":[]}', '[1]',
    (s) => s.envScopes._load(), (s) => s.envScopes.set('global', 'K2', 'v2', false),
    { global: { K: { value: 'v', secret: true } }, workspaces: {}, seeded: [] },
    (json) => assert.deepStrictEqual(json, { global: { K: { value: 'v', secret: true }, K2: { value: 'v2', secret: false } }, workspaces: {}, seeded: [] })),
  storesRow('skills-seen.json', '["a","b"]', '{"x":1}',
    (s) => s.skillsSeen.list(), (s) => s.skillsSeen.record(['c']),
    ['a', 'b'],
    (json) => assert.deepStrictEqual(json, ['a', 'b', 'c'])),
  assistantRow('replies.json', '{"v":1,"pending":[{"op":"op1","ref":"as-1","verb":"message_lead","team":"a","seat":"lead-a","thread":"a","question":"one","sentAt":1,"deliveredAt":1,"cursor":null,"parked":false,"idleSeen":true,"tries":0}],"answered":[{"op":"op2","seat":"lead-c","notice":"n"}]}', '{"x":1}', {
    start: (w) => createReplies({
      home: w.dir, log: w.log, cursorOf: () => null, readAfter: async () => '', seatState: () => 'idle', every: () => 1, stopEvery() {}, onLate: (p) => w.late.push(p.op),
    }),
    load: (w) => w.on.pending().map((p) => p.op),
    save: (w) => w.on.register({ op: `new${w.n}`, ref: `as-new${w.n}`, verb: 'message_lead', team: 'b', seat: 'lead-b', thread: 'b', question: 'two' }),
    expectGood: ['op1'],
    recovered: (json, w) => {
      assert.deepStrictEqual(json.pending.map((p) => p.op).sort(), ['new3', 'op1']);
      assert.deepStrictEqual([json.answered.map((p) => p.op), w.late], [['op2'], ['op2']]);
    },
  }),
  assistantRow('holds.json', `{"v":1,"next":4,"handles":[{"n":3,"source":"s1","node":null,"peer":null,"team":"a","member":"m","seat":"h1","incarnation":null,"id":"r1","fingerprint":"${'ab'.repeat(32)}","state":"open","outcome":null,"by":null,"openedAt":1,"closedAt":null,"shown":null}],"last":{}}`, '{"x":1}', {
    start: (w) => createHolds({ dir: w.dir, log: w.log, highest: () => 3 }),
    load: (w) => w.on.open('m').map((h) => h.n),
    save: (w) => w.on.sync({ key: 's2', team: 'b', member: 'm' }, [{ seat: 'h2', id: `new${w.n}`, fingerprint: 'cd'.repeat(32) }]),
    expectGood: [3],
    recovered: (json) => {
      assert.deepStrictEqual(json.handles.map((h) => [h.n, h.id, h.state]), [[3, 'r1', 'open'], [4, 'new1', 'closed'], [5, 'new2', 'closed'], [6, 'new3', 'open']]);
      assert.strictEqual(json.next, 7);
    },
  }),
  assistantRow('op-cursors.json', '{"v":1,"nodes":{"p1":"b.4","p2":"b.9"}}', '{"v":1,"nodes":[]}', {
    load: async (w) => { await until(() => w.streams.length === 1); return w.streams[0].after; },
    save: async (w) => { w.streams[0].onEvent('ping', { cursor: `c.${w.n}` }); await settle(); },
    expectGood: 'b.4',
    recovered: (json) => assert.deepStrictEqual(json, { v: 1, nodes: { p1: 'c.3', p2: 'b.9' } }),
  }, { opClient: true }),
  assistantRow('peer-snapshots.json', '{"p1:1:alpha@0":{"t1":"open"},"p1:1:alpha@0#heard":{"esc:t9":1}}', '[1]', {
    load: async (w) => { await w.on.pollPeers(); return w.queued(); },
    save: async (w) => { w.board.push({ id: `t${10 + w.n}`, state: 'open' }); await w.on.pollPeers(); },
    expectGood: [['t1', 'ticket-done']],
    recovered: (json) => assert.deepStrictEqual(json, { 'p1:1:alpha@0': { t1: 'done', t11: 'open', t12: 'open', t13: 'open' }, 'p1:1:alpha@0#heard': { 'esc:t9': 1 } }),
  }),
  assistantRow('activity-marks.json', '{"v":2,"marks":{"a":5}}', '{"v":2,"marks":[]}', {
    load: async (w) => { await w.on.setCurrent('front'); return w.tools.marks.get('a'); },
    save: (w) => w.tools.marks.set('b', w.n),
    expectGood: 5,
    recovered: (json) => assert.deepStrictEqual(json, { v: 2, marks: { a: 5, b: 3 } }),
  }),
  assistantRow('proposals.json', '{"v":1,"seq":1,"proposals":[{"id":"p1","rev":0,"member":"loose","team":"x9","from":null,"to":"loose","change":{"kind":"add-source","id":"loose","team":"x9","key":"k9"},"by":"front","at":"2026-12-01T10:00:00.000Z","state":"pending"}]}', '{"v":1,"seq":1,"proposals":[{"id":"p1"}]}', {
    load: async (w) => { await w.on.setCurrent('front'); return w.on.members().proposals.map((p) => [p.id, p.team]); },
    save: (w) => assert.strictEqual(w.tools.propose({ job: { seedOf: 'loose' }, args: { member: 'loose', team: `x${w.n}` } }).ok, true),
    expectGood: [['p1', 'x9']],
    recovered: (json) => assert.deepStrictEqual([json.seq, json.proposals.map((p) => [p.id, p.team])], [4, [['p1', 'x9'], ['p2', 'x1'], ['p3', 'x2'], ['p4', 'x3']]]),
  }),
  assistantRow('phone-rev.json', '{"v":1,"rows":5,"n":2}', '{"v":1,"rows":5}', {
    load: (w) => w.on.phoneSnapshot().rev,
    save: async (w) => { await w.on.setConfig({ acting: w.n % 2 ? 'dry' : 'off' }, { desktop: true }); w.on.phoneSnapshot(); },
    expectGood: 5003,
    recovered: (json) => assert.ok(json.rows === 5 && json.n > 2, JSON.stringify(json)),
  }),
  assistantRow('proc.json', '{"worker":{"pid":77,"startTime":770},"hostPid":5}', '[1]', {
    start: (w) => createSupervisor({
      home: w.dir, accountDir: w.dir, bin: '/fake', model: 'm', effort: 'low', coreFile: '/fake/core.md', procs: ['worker'], idleMs: null, storeLog: w.log, hostPid: 99,
      isAlive: () => true, kernelStartTime: (pid) => pid * 10, groupKill: (pid) => { w.killed.push(pid); return true; },
      backend: {
        preflight: () => ({ secret: null }), files: () => ({}), env: () => ({}),
        createProc: () => ({ pid: 4242, state: 'up', start: async () => ({}), onExit() {}, kill() {} }),
      },
    }),
    load: (w) => w.on.reapOrphan(),
    save: (w) => w.on.procs.worker.ensure(),
    expectGood: [{ proc: 'worker', pid: 77, action: 'killed' }],
    recovered: (json, w) => assert.deepStrictEqual([json, w.killed], [{ worker: { pid: 4242, startTime: 42420 }, hostPid: 99 }, [77]]),
  }),
  assistantRow('state.json', '{"v":1,"current":"loose"}', '{"v":1,"current":7}', {
    load: (w) => w.on.state().current,
    save: async (w) => assert.strictEqual((await w.on.setCurrent(w.n % 2 ? 'front' : 'loose')).ok, true),
    expectGood: 'loose',
    recovered: (json) => assert.deepStrictEqual(json, { v: 1, current: 'front' }),
  }),
];

const DAMAGE = [
  { kind: 'cut', body: (row) => row.good.slice(0, Math.floor(row.good.length / 2)), moved: true },
  { kind: 'empty', body: () => '', moved: true },
  { kind: 'wrong-shaped', body: (row) => row.wrong, moved: true },
  { kind: 'unreadable', body: (row) => row.good, moved: false },
];

function captureConsole(t) {
  const lines = [];
  const orig = { warn: console.warn, error: console.error };
  console.warn = (...a) => lines.push(a.map(String).join(' '));
  console.error = (...a) => lines.push(a.map(String).join(' '));
  t.after(() => { console.warn = orig.warn; console.error = orig.error; });
  return lines;
}

function denyRead(t, file) {
  fs.chmodSync(file, 0o000);
  const orig = fs.readFileSync;
  if (isRoot) {
    fs.readFileSync = function (p, ...rest) {
      if (p === file) { const e = new Error(`EACCES: permission denied, open '${file}'`); e.code = 'EACCES'; throw e; }
      return orig.call(this, p, ...rest);
    };
  }
  const undo = () => { fs.readFileSync = orig; try { fs.chmodSync(file, 0o600); } catch {} };
  t.after(undo);
  return undo;
}

function openRow(t, row) {
  const root = mkTmpRoot('clx-damaged-');
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });
  const ctx = row.open(root);
  if (row.close) t.after(() => row.close(ctx));
  ctx.file = path.join(ctx.dir, row.file);
  return ctx;
}

function movedCopies(ctx, row) {
  return fs.readdirSync(ctx.dir).filter((n) => n.startsWith(`${row.file}.corrupt-`)).map((n) => path.join(ctx.dir, n));
}

for (const row of ROWS) {
  for (const dmg of DAMAGE) {
    test(`${row.file}: a ${dmg.kind} file keeps its bytes through a load and a save, logged once`, async (t) => {
      const lines = captureConsole(t);
      const ctx = openRow(t, row);
      const original = Buffer.from(dmg.body(row));
      fs.writeFileSync(ctx.file, original);
      let allow = null;
      if (dmg.kind === 'unreadable') {
        allow = denyRead(t, ctx.file);
        assert.throws(() => fs.readFileSync(ctx.file), /EACCES|EPERM/, 'ENTER: the file is unreadable');
      }

      await row.load(ctx);
      if (dmg.moved) {
        await row.save(ctx);
        assert.ok(fs.existsSync(ctx.file), 'the save after a quarantine writes a fresh store');
      } else {
        try { await row.save(ctx); } catch {}
      }
      await row.load(ctx);
      try { await row.save(ctx); } catch {}

      const copies = movedCopies(ctx, row);
      if (dmg.moved) {
        assert.strictEqual(copies.length, 1, `one dated copy beside the store: ${copies}`);
        assert.deepStrictEqual(fs.readFileSync(copies[0]), original, 'the dated copy holds the original bytes');
      } else {
        assert.deepStrictEqual(copies, [], 'an unreadable file is not moved');
        allow();
        assert.deepStrictEqual(fs.readFileSync(ctx.file), original, 'the unreadable file is left byte-for-byte');
        await row.load(ctx);
        await row.save(ctx);
        row.recovered(JSON.parse(fs.readFileSync(ctx.file, 'utf-8')), ctx);
        assert.deepStrictEqual(movedCopies(ctx, row), [], 'a file that reads again is not moved');
      }
      const named = lines.filter((l) => l.includes(row.file));
      assert.ok(named.length >= 1, `ENTER: the log names ${row.file}: ${JSON.stringify(lines)}`);
      assert.strictEqual(new Set(named).size, named.length, `each line appears once: ${JSON.stringify(named)}`);
    });
  }

  test(`${row.file}: a missing file starts empty and saves; a good file loads as today`, async (t) => {
    captureConsole(t);
    const ctx = openRow(t, row);
    assert.ok(!fs.existsSync(ctx.file), 'ENTER: no file yet');
    await row.load(ctx);
    await row.save(ctx);
    assert.ok(fs.existsSync(ctx.file), 'the first save creates the store');

    const ctx2 = openRow(t, row);
    fs.writeFileSync(ctx2.file, row.good);
    assert.deepStrictEqual(await row.load(ctx2), row.expectGood);
    assert.deepStrictEqual(movedCopies(ctx2, row), [], 'a good file is never moved');
  });
}

test('wire-totals.json: a launch that could not read the ledger folds the saved base into a pruned seat once it reads again', (t) => {
  captureConsole(t);
  const row = ROWS[1];
  const ctx = openRow(t, row);
  const saved = {
    version: 1,
    sessions: {
      'sid-1': { cost: 5, requests: 50, turns: 9, refusals: 0, ts: 1 },
      'sid-2': { cost: 7, requests: 70, turns: 3, refusals: 1, ts: 2 },
    },
  };
  fs.writeFileSync(ctx.file, JSON.stringify(saved));
  const allow = denyRead(t, ctx.file);
  const wt = new WireTelemetry({ persist: ctx.persist });
  assert.deepStrictEqual(Object.fromEntries(wt._lifetimeBase), {}, 'ENTER: the launch saw no base');
  wt.noteTurn({ ...mainTurn(), sessionId: 'sid-1' });
  clearTimeout(wt._saveTimer); wt._saveTimer = null;
  wt.prune(new Set());
  allow();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(ctx.file, 'utf-8')), saved, 'the refused saves left the ledger alone');
  wt._save();
  const after = JSON.parse(fs.readFileSync(ctx.file, 'utf-8'));
  const sid1 = after.sessions['sid-1'];
  assert.deepStrictEqual({ cost: sid1.cost, requests: sid1.requests, turns: sid1.turns }, { cost: 5.5, requests: 51, turns: 10 });
  assert.deepStrictEqual(after.sessions['sid-2'], saved.sessions['sid-2']);
  wt._save();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(ctx.file, 'utf-8')), after, 'a second save repeats the same numbers');
});

test('holds.json: after a cut file the next permission request takes the number above the highest one in the event queue', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  fs.mkdirSync(path.join(w.dir, 'events'), { recursive: true });
  const hold = (seq, handle) => JSON.stringify({ t: 'event', seq, id: `k:hold:${handle}`, member: 'loose', at: 1, kind: 'hold', team: 'x1', seat: 'h1', handle, source: 'k' });
  fs.writeFileSync(path.join(w.dir, 'events', 'queue.jsonl'), `${hold(1, 7)}\n${hold(2, 41)}\n${hold(3, 12)}\n{"t":"event","seq":4,"handle":9`);
  fs.writeFileSync(path.join(w.dir, 'holds.json'), '{"v":1,"next":42,"handles":[{"n":41,"sou');
  fs.writeFileSync(path.join(w.dir, 'members.json'), JSON.stringify({ rev: 0, members: { loose: { label: 'loose', scope: 'loose', sources: [{ node: 'n0123456789abcdef', nodeGen: 1, team: 'x1@0' }] } } }));
  fs.writeFileSync(path.join(w.dir, 'node.json'), JSON.stringify({ id: 'n0123456789abcdef', gen: 1 }));
  const svc = assistantService(w, { localHolds: async (team) => (team === 'x1' ? [{ seat: 'h1', id: 'r9', fingerprint: 'ef'.repeat(32) }] : []) });
  t.after(() => svc.dispose());
  const handles = () => { try { return JSON.parse(fs.readFileSync(path.join(w.dir, 'holds.json'), 'utf8')).handles; } catch { return []; } };
  await until(() => handles().length > 0);
  assert.deepStrictEqual(handles().map((h) => [h.n, h.id, h.state]), [[42, 'r9', 'open']]);
  assert.strictEqual(movedCopies(w, { file: 'holds.json' }).length, 1);
});

function trimmedQueue(dir) {
  const old = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const lines = () => fs.readFileSync(path.join(dir, 'queue.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  let q = createEvents({ dir });
  for (const handle of [41, 12]) q.addHold({ member: 'loose', source: 'k', team: 'x1', seat: 'h1', handle, at: old });
  q.commit({ member: 'loose', upTo: 2 });
  assert.strictEqual(q.trim(), 2);
  q = createEvents({ dir });
  q.add({ kind: 'add', team: 'x1', ticket: 't1', index: 0, at: old });
  q.commit({ member: 'front', upTo: 3 });
  assert.strictEqual(q.trim(), 1, 'ENTER: a second trim rewrites the file from what a restart read');
  assert.deepStrictEqual(lines().filter((l) => l.t === 'event'), [], 'ENTER: no request is left in the queue');
}

test('holds.json: after a cut file the next number is above the highest one ever given, also when the nightly trim dropped every request', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  trimmedQueue(path.join(w.dir, 'events'));
  fs.writeFileSync(path.join(w.dir, 'holds.json'), '{"v":1,"next":42,"handles":[{"n":41,"sou');
  fs.writeFileSync(path.join(w.dir, 'members.json'), JSON.stringify({ rev: 0, members: { loose: { label: 'loose', scope: 'loose', sources: [{ node: 'n0123456789abcdef', nodeGen: 1, team: 'x1@0' }] } } }));
  fs.writeFileSync(path.join(w.dir, 'node.json'), JSON.stringify({ id: 'n0123456789abcdef', gen: 1 }));
  const svc = assistantService(w, { localHolds: async (team) => (team === 'x1' ? [{ seat: 'h1', id: 'r9', fingerprint: 'ef'.repeat(32) }] : []) });
  t.after(() => svc.dispose());
  const handles = () => { try { return JSON.parse(fs.readFileSync(path.join(w.dir, 'holds.json'), 'utf8')).handles; } catch { return []; } };
  await until(() => handles().length > 0);
  assert.deepStrictEqual(handles().map((h) => [h.n, h.id]), [[42, 'r9']]);
});

test('holds.json: after a cut file and with a queue that cannot be read no number is given, and once the queue reads the request gets the one above the highest', (t) => {
  const lines = captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const dir = path.join(w.dir, 'events');
  trimmedQueue(dir);
  const queue = path.join(dir, 'queue.jsonl');
  const bytes = fs.readFileSync(queue, 'utf8');
  fs.writeFileSync(path.join(w.dir, 'holds.json'), '{"v":1,"next":42,"handles":[{"n":41,"sou');
  const allow = denyRead(t, queue);
  const holds = createHolds({ dir: w.dir, log: w.log, highest: highestHandle({ dir, log: w.log }) });
  const src = { key: 'k', team: 'x1', member: 'loose' };
  const row = { seat: 'h1', id: 'r9', fingerprint: 'ef'.repeat(32) };
  assert.deepStrictEqual(holds.sync(src, [row]).added, []);
  assert.deepStrictEqual(holds.sync(src, [row]).added, []);
  assert.strictEqual(holds.waitingLine('loose'), '[host] Waiting for permission: seat h1 on x1 (answer at that machine).');
  assert.strictEqual(fs.existsSync(path.join(w.dir, 'holds.json')), false, 'no next number is written');
  assert.deepStrictEqual(lines.filter((l) => l.includes('queue.jsonl')), ['assistant-events queue.jsonl could not be read (EACCES)']);
  allow();
  assert.strictEqual(fs.readFileSync(queue, 'utf8'), bytes);
  assert.deepStrictEqual(holds.sync(src, [row]).added.map((h) => [h.n, h.id]), [[42, 'r9']]);
  assert.strictEqual(holds.waitingLine('loose'), '[host] Waiting for permission: #42 seat h1 on x1.');
});

test('holds.json: a file that reads keeps giving its own next number while the queue cannot be read', (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  fs.writeFileSync(path.join(w.dir, 'holds.json'), '{"v":1,"next":42,"handles":[],"last":{}}');
  const holds = createHolds({ dir: w.dir, log: w.log, highest: () => null });
  assert.deepStrictEqual(holds.sync({ key: 'k', team: 'x1', member: 'loose' }, [{ seat: 'h1', id: 'r9', fingerprint: 'ef'.repeat(32) }]).added.map((h) => h.n), [42]);
});

test('queue.jsonl: a queue that could not be read at the start is not rewritten by the nightly trim', (t) => {
  const dir = mkTmpRoot('clx-damaged-');
  trimmedQueue(dir);
  const queue = path.join(dir, 'queue.jsonl');
  const allow = denyRead(t, queue);
  const q = createEvents({ dir });
  allow();
  q.addHold({ member: 'loose', source: 'k', team: 'x1', seat: 'h1', handle: 1, at: 1 });
  q.commit({ member: 'loose', upTo: 9 });
  assert.strictEqual(q.trim(), 0);
  assert.strictEqual(highestHandle({ dir })(), 41);
});

test('peer-snapshots.json: a change made while the file could not be read is reported once it reads again, and one already reported is not reported twice', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const file = path.join(w.dir, 'peer-snapshots.json');
  fs.writeFileSync(path.join(w.dir, 'members.json'), JSON.stringify({ rev: 0, members: { loose: { label: 'loose', scope: 'loose', sources: [{ node: 'p1', nodeGen: 1, team: 'alpha@0', peer: true }] } } }));
  fs.writeFileSync(file, '{"p1:1:alpha@0":{"t1":"open","t2":"open"}}');
  const allow = denyRead(t, file);
  w.board = [{ id: 't1', state: 'done' }, { id: 't2', state: 'open' }];
  const svc = assistantService(w);
  t.after(() => svc.dispose());
  await svc.pollPeers();
  assert.deepStrictEqual(w.queued(), [], 'ENTER: the first poll had nothing to compare with');
  w.board[1].state = 'done';
  await svc.pollPeers();
  assert.deepStrictEqual(w.queued(), [['t2', 'ticket-done']]);
  allow();
  await svc.pollPeers();
  await svc.pollPeers();
  assert.deepStrictEqual(w.queued(), [['t2', 'ticket-done'], ['t1', 'ticket-done']]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'p1:1:alpha@0': { t1: 'done', t2: 'done' } });
});

test('peer-snapshots.json: the heard marks on disk are kept beside those added while the file could not be read', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const file = path.join(w.dir, 'peer-snapshots.json');
  fs.writeFileSync(path.join(w.dir, 'members.json'), JSON.stringify({ rev: 0, members: { loose: { label: 'loose', scope: 'loose', sources: [{ node: 'p1', nodeGen: 1, team: 'alpha@0', peer: true }] } } }));
  fs.writeFileSync(file, '{"p1:1:alpha@0":{"t1":"open"},"p1:1:alpha@0#heard":{"esc:t9":1}}');
  const allow = denyRead(t, file);
  const svc = assistantService(w, { opClient: w.opClient });
  t.after(() => svc.dispose());
  await until(() => w.streams.length === 1);
  await settle();
  const blocked = async (ticket) => { w.streams[0].onEvent('ticket-blocked', { team: 'alpha', ticket, cursor: `${'ab'.repeat(8)}.${ticket.slice(1)}` }); await settle(); };
  await blocked('t5');
  assert.deepStrictEqual(w.queued(), [['t5', 'ticket-blocked']], 'ENTER: a mark was added while the file could not be read');
  allow();
  await blocked('t6');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8'))['p1:1:alpha@0#heard'], { 'esc:t9': 1, 'hold:t5': true, 'hold:t6': true });
  await svc.pollPeers();
  assert.deepStrictEqual(w.queued(), [['t5', 'ticket-blocked'], ['t6', 'ticket-blocked'], ['t1', 'ticket-done']]);
});

test('phone-requests.jsonl: a known request is not run a second time when only the first read of its retry failed', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const file = path.join(w.dir, 'phone-requests.jsonl');
  const good = '{"id":"req-00000001","at":"2026-12-26T10:00:00.000Z","surface":"web","seenRev":null}\n';
  fs.writeFileSync(file, good);
  const orig = fs.readFileSync;
  const undo = () => { fs.readFileSync = orig; };
  t.after(undo);
  let reads = 0;
  fs.readFileSync = function (p, ...rest) {
    if (p === file && (reads += 1) === 1) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
    return orig.call(this, p, ...rest);
  };
  const svc = assistantService(w);
  t.after(() => svc.dispose());
  assert.deepStrictEqual(svc.submit({ requestId: 'req-00000001', text: '@front hello' }), { ok: true, requestId: 'req-00000001', status: 'known' });
  assert.strictEqual(reads, 2, 'ENTER: the first read failed and the second one found the id');
  undo();
  await settle();
  assert.strictEqual(w.turns, 0);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), good);
});

test('phone-requests.jsonl: a request recorded after a torn line is found after a restart and is not run a second time', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const file = path.join(w.dir, 'phone-requests.jsonl');
  fs.writeFileSync(file, '{"id":"req-00000001","at":"2026-12-26T10:00:00.000Z","surface":"web","seenRev":null}\n{"id":"req-000');
  const ask = (svc, requestId) => svc.submit({ requestId, text: '@front hello' });
  let svc = assistantService(w);
  try {
    assert.deepStrictEqual(ask(svc, 'req-00000002'), { ok: true, requestId: 'req-00000002', status: 'accepted' });
    await until(() => w.turns === 1);
    await settle();
  } finally {
    svc.dispose();
  }
  assert.ok(fs.readFileSync(file, 'utf8').includes('{"id":"req-000\n{"id":"req-00000002",'), 'ENTER: the torn line is still there, ended');
  svc = assistantService(w);
  t.after(() => svc.dispose());
  for (const id of ['req-00000001', 'req-00000002']) assert.deepStrictEqual(ask(svc, id), { ok: true, requestId: id, status: 'known' });
  await settle();
  assert.strictEqual(w.turns, 1);
});

test('phone-requests.jsonl: while it cannot be read a phone message is refused, and once it reads again a retry of a known one is not run', async (t) => {
  const lines = captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const file = path.join(w.dir, 'phone-requests.jsonl');
  const good = '{"id":"req-00000001","at":"2026-12-26T10:00:00.000Z","surface":"web","seenRev":null}\n';
  fs.writeFileSync(file, good);
  const orig = fs.readFileSync;
  const undo = () => { fs.readFileSync = orig; };
  t.after(undo);
  fs.readFileSync = function (p, ...rest) {
    if (p === file) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
    return orig.call(this, p, ...rest);
  };
  const svc = assistantService(w);
  t.after(() => svc.dispose());
  assert.deepStrictEqual(svc.submit({ requestId: 'req-00000001', text: '@front hello' }), { ok: false, code: 'error', detail: 'the request could not be recorded' });
  assert.strictEqual(lines.filter((l) => l.includes('phone-requests.jsonl')).length, 1, JSON.stringify(lines));
  undo();
  assert.strictEqual(fs.readFileSync(file, 'utf8'), good);
  assert.strictEqual(svc.submit({ requestId: 'req-00000001', text: '@front hello' }).status, 'known');
  await settle();
  assert.strictEqual(w.turns, 0);
});

test('holds.json: a file that reads does not stop the queue being asked again, and its higher number is taken once it reads', (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  fs.writeFileSync(path.join(w.dir, 'holds.json'), '{"v":1,"next":3,"handles":[],"last":{}}');
  let top = null;
  const holds = createHolds({ dir: w.dir, log: w.log, highest: () => top });
  top = 41;
  assert.deepStrictEqual(holds.sync({ key: 'k', team: 'x1', member: 'loose' }, [{ seat: 'h1', id: 'r9', fingerprint: 'ef'.repeat(32) }]).added.map((h) => h.n), [42]);
});

test('holds.json: a queue an older trim emptied gets the highest number at the start, so a cut file after the next trim is not numbered from 1', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const old = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const queue = path.join(w.dir, 'events', 'queue.jsonl');
  fs.mkdirSync(path.dirname(queue), { recursive: true });
  fs.writeFileSync(queue, [
    { t: 'event', seq: 1, id: 'k:x1:t9', member: 'loose', at: old, kind: 'ticket-done', team: 'x1', ticket: 't9' },
    { t: 'inspected', member: 'loose', upTo: 1, at: old },
  ].map((l) => `${JSON.stringify(l)}\n`).join(''));
  fs.writeFileSync(path.join(w.dir, 'holds.json'), '{"v":1,"next":42,"handles":[],"last":{}}');
  fs.writeFileSync(path.join(w.dir, 'members.json'), JSON.stringify({ rev: 0, members: { loose: { label: 'loose', scope: 'loose', sources: [{ node: 'n0123456789abcdef', nodeGen: 1, team: 'x1@0' }] } } }));
  fs.writeFileSync(path.join(w.dir, 'node.json'), JSON.stringify({ id: 'n0123456789abcdef', gen: 1 }));
  const due = [];
  let svc = assistantService(w, { timers: { setTimeout: (fn) => due.push(fn), clearTimeout() {} } });
  try {
    for (const fn of due.splice(0)) await fn();
  } finally {
    svc.dispose();
  }
  const marks = fs.readFileSync(queue, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.t === 'mark');
  assert.deepStrictEqual(marks.map((l) => l.handle), [41]);
  fs.writeFileSync(path.join(w.dir, 'holds.json'), '{"v":1,"next":42,"handles":[{"n":41,"sou');
  svc = assistantService(w, { localHolds: async (team) => (team === 'x1' ? [{ seat: 'h1', id: 'r9', fingerprint: 'ef'.repeat(32) }] : []) });
  t.after(() => svc.dispose());
  const handles = () => { try { return JSON.parse(fs.readFileSync(path.join(w.dir, 'holds.json'), 'utf8')).handles; } catch { return []; } };
  await until(() => handles().length > 0);
  assert.deepStrictEqual(handles().map((h) => h.n), [42]);
});

test('peer-snapshots.json: a ticket that left its first state and came back while the file could not be read is told once', async (t) => {
  captureConsole(t);
  const w = assistantWorld(mkTmpRoot('clx-damaged-'));
  const file = path.join(w.dir, 'peer-snapshots.json');
  fs.writeFileSync(path.join(w.dir, 'members.json'), JSON.stringify({ rev: 0, members: { loose: { label: 'loose', scope: 'loose', sources: [{ node: 'p1', nodeGen: 1, team: 'alpha@0', peer: true }] } } }));
  fs.writeFileSync(file, '{"p1:1:alpha@0":{"t1":"open"}}');
  const allow = denyRead(t, file);
  const svc = assistantService(w);
  t.after(() => svc.dispose());
  const poll = async (state) => { w.board = [{ id: 't1', state }]; await svc.pollPeers(); };
  const told = () => w.queued().filter(([, kind]) => kind === 'ticket-done').length;
  await poll('done');
  await poll('open');
  await poll('done');
  assert.strictEqual(told(), 1, 'ENTER: the second done was told while the file could not be read');
  allow();
  await poll('done');
  await poll('done');
  assert.strictEqual(told(), 1);
});

test('notifications.json: rows that are not objects are skipped, and a new note is saved beside the valid row', (t) => {
  captureConsole(t);
  const root = mkTmpRoot('clx-inbox-rows-');
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });
  const dir = path.join(root, 'ud');
  fs.mkdirSync(dir, { recursive: true });
  const { notifications } = freshStores(dir, path.join(root, 'reg'));
  const file = path.join(dir, 'notifications.json');
  fs.writeFileSync(file, '[null,7,"x",[],{"id":"keep01","from":"a","author":"agent","body":"made-up note","createdAt":1,"readAt":null}]');

  const added = notifications.add({ from: 'b', body: 'yo' });
  assert.strictEqual(typeof added.id, 'string');
  assert.strictEqual(notifications.unreadCount(), 2);
  const ids = notifications.page().items.map((n) => n.id);
  assert.ok(ids.includes('keep01'), 'ENTER: the valid row is on the page');
  assert.deepStrictEqual(ids.sort(), ['keep01', added.id].sort());
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.strictEqual(onDisk.length, 2);
  assert.deepStrictEqual(onDisk.map((n) => n.id), ['keep01', added.id]);
});

function rowsStore(t, prefix, name, rows) {
  captureConsole(t);
  const root = mkTmpRoot(prefix);
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });
  const dir = path.join(root, 'ud');
  fs.mkdirSync(dir, { recursive: true });
  const stores = freshStores(dir, path.join(root, 'reg'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, rows);
  return { stores, file };
}

test('workspaces.json: rows that are not objects are skipped, and an upsert saves beside the valid row', (t) => {
  const { stores, file } = rowsStore(t, 'clx-ws-rows-', 'workspaces.json',
    '[null,7,"x",[],{"id":"w1","name":"made-up one","bounds":null}]');
  const { workspaces } = stores;

  const ids = workspaces.list().map((w) => w.id);
  assert.ok(ids.includes('w1'), 'ENTER: the valid row is listed');
  assert.deepStrictEqual(ids, ['w1']);
  assert.strictEqual(workspaces.get('w1').name, 'made-up one');
  workspaces.upsert({ id: 'w2', name: 'made-up two', bounds: null });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')), [
    { id: 'w1', name: 'made-up one', bounds: null },
    { id: 'w2', name: 'made-up two', bounds: null },
  ]);
});

test('reminders.json: rows that are not objects are skipped, and the valid row still works', (t) => {
  const { stores, file } = rowsStore(t, 'clx-rem-rows-', 'reminders.json',
    '[null,7,"x",[],{"id":"r1","agent":"a","kind":"in","spec":"in 1m","body":"made-up note","nextFireAt":5}]');
  const { reminders } = stores;

  const mine = reminders.listForAgent('a').map((r) => r.id);
  assert.ok(mine.includes('r1'), 'ENTER: the valid row is listed');
  assert.deepStrictEqual(mine, ['r1']);
  const added = reminders.add({ agent: 'a', kind: 'in', spec: 'in 2m', body: 'made-up second' });
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.strictEqual(onDisk.length, 2);
  assert.deepStrictEqual(onDisk.map((r) => r.id), ['r1', added.id]);
  assert.strictEqual(reminders.get('r1').body, 'made-up note');
  assert.strictEqual(reminders.markFired('r1', 10, 20), true);
  assert.strictEqual(reminders.get('r1').nextFireAt, 20);
  assert.strictEqual(reminders.remove('r1'), true);
  assert.deepStrictEqual(reminders.listForAgent('a').map((r) => r.id), [added.id]);
});

test('workspaces.json: only a null row answers the default row', (t) => {
  const { stores } = rowsStore(t, 'clx-ws-null-', 'workspaces.json', '[null]');

  assert.deepStrictEqual(stores.workspaces.list(), [{ id: 'default', name: 'Workspace', bounds: null }]);
});
