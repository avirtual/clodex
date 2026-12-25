'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { initStores } = require('../stores');
const { createAccounts } = require('../accounts');
const { createSessionManager } = require('../session-manager');
const { WireTelemetry } = require('../wire-telemetry');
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
  ctx.file = path.join(ctx.dir, row.file);
  return ctx;
}

function movedCopies(ctx, row) {
  return fs.readdirSync(ctx.dir).filter((n) => n.startsWith(`${row.file}.corrupt-`)).map((n) => path.join(ctx.dir, n));
}

for (const row of ROWS) {
  for (const dmg of DAMAGE) {
    test(`${row.file}: a ${dmg.kind} file keeps its bytes through a load and a save, logged once`, (t) => {
      const lines = captureConsole(t);
      const ctx = openRow(t, row);
      const original = Buffer.from(dmg.body(row));
      fs.writeFileSync(ctx.file, original);
      let allow = null;
      if (dmg.kind === 'unreadable') {
        allow = denyRead(t, ctx.file);
        assert.throws(() => fs.readFileSync(ctx.file), /EACCES|EPERM/, 'ENTER: the file is unreadable');
      }

      row.load(ctx);
      if (dmg.moved) {
        row.save(ctx);
        assert.ok(fs.existsSync(ctx.file), 'the save after a quarantine writes a fresh store');
      } else {
        try { row.save(ctx); } catch {}
      }
      row.load(ctx);
      try { row.save(ctx); } catch {}

      const copies = movedCopies(ctx, row);
      if (dmg.moved) {
        assert.strictEqual(copies.length, 1, `one dated copy beside the store: ${copies}`);
        assert.deepStrictEqual(fs.readFileSync(copies[0]), original, 'the dated copy holds the original bytes');
      } else {
        assert.deepStrictEqual(copies, [], 'an unreadable file is not moved');
        allow();
        assert.deepStrictEqual(fs.readFileSync(ctx.file), original, 'the unreadable file is left byte-for-byte');
        row.load(ctx);
        row.save(ctx);
        row.recovered(JSON.parse(fs.readFileSync(ctx.file, 'utf-8')));
        assert.deepStrictEqual(movedCopies(ctx, row), [], 'a file that reads again is not moved');
      }
      const named = lines.filter((l) => l.includes(row.file));
      assert.ok(named.length >= 1, `ENTER: the log names ${row.file}: ${JSON.stringify(lines)}`);
      assert.strictEqual(new Set(named).size, named.length, `each line appears once: ${JSON.stringify(named)}`);
    });
  }

  test(`${row.file}: a missing file starts empty and saves; a good file loads as today`, (t) => {
    captureConsole(t);
    const ctx = openRow(t, row);
    assert.ok(!fs.existsSync(ctx.file), 'ENTER: no file yet');
    row.load(ctx);
    row.save(ctx);
    assert.ok(fs.existsSync(ctx.file), 'the first save creates the store');

    const ctx2 = openRow(t, row);
    fs.writeFileSync(ctx2.file, row.good);
    assert.deepStrictEqual(row.load(ctx2), row.expectGood);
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
