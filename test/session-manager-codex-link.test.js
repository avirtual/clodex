'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionManager } = require('../session-manager');
const { createCliHooks } = require('../cli-hooks');
const { pathFor, runDirFor } = require('../clodex-paths');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');
const { isHumanPtyInput, draftChunkSignal } = require('../proxy-util');

const RESUME_ID = '01a0da2a-6469-7632-88a4-67b6ba1a041a';

function mkCodex({ pollMs = 1, deadlineMs = 60000, slowPollMs = 5000, rootPrefix = 'clx-codex-link-', realHooks = false, proxyBase = null } = {}) {
  const root = mkTmpRoot(rootPrefix);
  const userData = mkTmpRoot('clx-codex-link-ud-');
  const home = path.join(root, 'codex-home');
  const work = fs.realpathSync(mkTmpRoot(`${rootPrefix}work-`));
  fs.mkdirSync(home, { recursive: true });
  const spawns = [];
  const warns = [];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    fs, path, pathFor, runDirFor,
    PENDING_DIR: path.join(root, 'pending'),
    MSG_DIR: path.join(root, 'messages'),
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    getPersistence: () => ({ list: () => [], get: () => null, upsert: () => {}, remove: () => {}, setSessionId: () => {}, setStripLevel: () => {}, setLabel: () => {} }),
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getEnvScopes: () => ({ all: () => ({ global: {}, workspaces: {} }) }),
    getUserDataPath: () => userData,
    resolveProxyBase: () => proxyBase,
    ProxyClient: { probe: async () => null, spawnerHint: async () => ({ status: 200 }), registerAccount: async () => ({ status: 200 }) },
    lastTranscriptWrite: () => null,
    memoryStore: { list: () => [] },
    composeDigest: () => null,
    registry: { register: () => {}, unregister: () => {} },
    Transport: class { start() {} stop() {} },
    JsonlWatcher: class { start() {} stop() {} },
    pty: {
      spawn: (cmd, args, opts) => {
        spawns.push({ cmd, args, opts });
        return { onData() {}, onExit() {}, pid: 999, kill() {}, write() {} };
      },
    },
    os: tmpHomeOs(),
    stripLevelOf: () => 0,
    notifyOS: () => {},
    log: { info: () => {}, warn: (scope, msg) => warns.push([scope, msg]), error: () => {}, debug: () => {} },
    resolveProxyAgentId: ({ name }) => name,
    getPromptLibrary: () => ({ list: () => [], get: () => null, raw: () => null }),
    setupCodexHook: realHooks ? createCliHooks({ REGISTRY_DIR: root, memoryStore: { list: () => [] }, getUiSettings: () => ({ get: () => ({}) }), nodeInterp: process.execPath }).setupCodexHook : (n) => fs.mkdirSync(runDirFor(root, n), { recursive: true }),
    cleanupCodexHook: () => {},
    buildIpcPrompt: () => '',
    readAppendBodies: () => [],
    pluginGrammarLines: () => [],
    mergeCodexInstructions: (a) => ({ cleaned: [...a], merged: '' }),
    deliverSkills: () => null,
    codexStatusLineArg: () => '',
    isHumanPtyInput, draftChunkSignal,
  });
  const m = new SessionManager();
  m._sendToSession = () => {};
  m._broadcast = () => {};
  m._codexLinkPollMs = pollMs;
  m._codexLinkDeadlineMs = deadlineMs;
  m._codexLinkSlowPollMs = slowPollMs;
  const create = (name, resumeId = null) => m.create(
    name, 'codex', work, [], resumeId, 'ws', null, false, null,
    [], [], [], [], [], null, [], [], null, { CODEX_HOME: home },
  );
  const stop = (name) => {
    const s = m.sessions.get(name);
    if (!s) return;
    try { if (s.watcher) s.watcher.stop(); } catch {}
    try { if (s.ctxWatcher) s.ctxWatcher.close(); } catch {}
    clearTimeout(s._bootDrainTimer);
    m.sessions.delete(name);
  };
  const writeRollout = (day, file, cwd) => {
    const p = path.join(home, 'sessions', ...day.split('/'), file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `${JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd } })}\n`);
    return p;
  };
  const link = (name) => pathFor(root, name, 'transcript');
  return { m, root, home, work, spawns, warns, create, stop, writeRollout, link };
}

const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, '/');

test('t1205: a fresh codex pty seat is linked to the rollout its TUI writes under the seat CODEX_HOME for its cwd', async () => {
  const f = mkCodex();
  await f.create('cx');
  const s = f.m.sessions.get('cx');
  try {
    f.m.write('cx', 'hi');
    assert.throws(() => fs.lstatSync(f.link('cx')), /ENOENT/, 'no rollout yet, no link');
    f.writeRollout(today(), 'rollout-2026-09-25T23-03-26-01a0da2a-0000-7000-8000-000000000009.jsonl', '/somewhere/else');
    await new Promise((r) => setTimeout(r, 10));
    assert.throws(() => fs.lstatSync(f.link('cx')), /ENOENT/, 'a rollout for another cwd is not this seat\'s');
    const target = f.writeRollout(today(), 'rollout-2026-09-25T23-03-27-01a0da2a-0000-7000-8000-000000000001.jsonl', f.work);
    assert.strictEqual(await s._codexLinkDone, 'linked');
    assert.strictEqual(fs.readlinkSync(f.link('cx')), target);
    assert.deepStrictEqual(f.warns, []);
  } finally { f.stop('cx'); }
});

test('t1205: a resumed codex pty seat is linked to the existing rollout named by its id, in whatever date dir it lives', async () => {
  const f = mkCodex();
  const target = f.writeRollout('2026/08/01', `rollout-2026-08-01T10-00-00-${RESUME_ID}.jsonl`, '/elsewhere');
  await f.create('cx', RESUME_ID);
  const s = f.m.sessions.get('cx');
  try {
    assert.deepStrictEqual(f.spawns[0].args.slice(-2), ['resume', RESUME_ID]);
    assert.strictEqual(await s._codexLinkDone, 'linked');
    assert.strictEqual(fs.readlinkSync(f.link('cx')), target);
  } finally { f.stop('cx'); }
});

const until = async (pred) => { while (!pred()) await new Promise((r) => setTimeout(r, 2)); };

test('t1205: a codex pty seat with no rollout by the deadline warns once, keeps polling, and links a rollout born after it', async () => {
  const f = mkCodex({ deadlineMs: 20, slowPollMs: 3 });
  await f.create('cx');
  const s = f.m.sessions.get('cx');
  let outcome = null;
  s._codexLinkDone.then((o) => { outcome = o; });
  f.m.write('cx', 'hi');
  try {
    await until(() => f.warns.length > 0);
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(outcome, null, 'the deadline does not settle the link');
    assert.throws(() => fs.lstatSync(f.link('cx')), /ENOENT/);
    assert.deepStrictEqual(f.warns, [['codex', `cx: no rollout under ${path.join(f.home, 'sessions')} after 60 s — still polling every 5 s`]]);
    const target = f.writeRollout(today(), 'rollout-2026-09-25T23-03-27-01a0da2a-0000-7000-8000-000000000001.jsonl', f.work);
    assert.strictEqual(await s._codexLinkDone, 'linked');
    assert.strictEqual(fs.readlinkSync(f.link('cx')), target);
  } finally { f.stop('cx'); }
});

test('a fresh codex seat nobody has written to logs no rollout warning past the deadline', async () => {
  const f = mkCodex({ deadlineMs: 10, slowPollMs: 3 });
  await f.create('cx');
  try {
    await new Promise((r) => setTimeout(r, 60));
    assert.deepStrictEqual(f.warns, []);
    f.m.write('cx', 'hi');
    await until(() => f.warns.length > 0);
    assert.strictEqual(f.warns.length, 1, 'ENTER: the warning arrives once a write has aged past the deadline');
  } finally { f.stop('cx'); }
});

test('t1205: the slow poll ends as gone when the seat goes, with no link', async () => {
  const f = mkCodex({ deadlineMs: 5, slowPollMs: 3 });
  await f.create('cx');
  const s = f.m.sessions.get('cx');
  f.m.write('cx', 'hi');
  await until(() => f.warns.length > 0);
  f.stop('cx');
  assert.strictEqual(await s._codexLinkDone, 'gone');
  assert.throws(() => fs.lstatSync(f.link('cx')), /ENOENT/);
});

test('t1207: a rollout born after spawn but before the seat was first typed into is not linked', async () => {
  const f = mkCodex();
  await f.create('cx');
  const s = f.m.sessions.get('cx');
  let outcome = null;
  s._codexLinkDone.then((o) => { outcome = o; });
  try {
    f.writeRollout(today(), 'rollout-2026-09-25T23-03-27-01a0da2a-0000-7000-8000-000000000001.jsonl', f.work);
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(outcome, null, 'an untyped seat links nothing');
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 5000 });
    try { f.m.write('cx', 'hi'); } finally { mock.timers.reset(); }
    assert.ok(s.firstInputAt > s.spawnedAt + 4000);
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(outcome, null, 'a rollout older than the first input is not this seat\'s');
    assert.throws(() => fs.lstatSync(f.link('cx')), /ENOENT/);
  } finally { f.stop('cx'); }
});

test('t1207: a rollout born after the seat was first typed into is linked', async () => {
  const f = mkCodex();
  await f.create('cx');
  const s = f.m.sessions.get('cx');
  try {
    f.m.write('cx', 'hi');
    const target = f.writeRollout(today(), 'rollout-2026-09-25T23-03-27-01a0da2a-0000-7000-8000-000000000001.jsonl', f.work);
    assert.strictEqual(await s._codexLinkDone, 'linked');
    assert.strictEqual(fs.readlinkSync(f.link('cx')), target);
  } finally { f.stop('cx'); }
});

test('t1207: of two codex seats in one cwd, only the one typed into links the rollout', async () => {
  const f = mkCodex();
  await f.create('a');
  await f.create('b');
  const a = f.m.sessions.get('a');
  const b = f.m.sessions.get('b');
  let aOutcome = null;
  a._codexLinkDone.then((o) => { aOutcome = o; });
  try {
    f.m.write('b', 'hi');
    const target = f.writeRollout(today(), 'rollout-2026-09-25T23-03-27-01a0da2a-0000-7000-8000-000000000001.jsonl', f.work);
    await Promise.race([a._codexLinkDone, b._codexLinkDone]);
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(aOutcome, null);
    assert.strictEqual(fs.readlinkSync(f.link('b')), target);
    assert.throws(() => fs.lstatSync(f.link('a')), /ENOENT/);
  } finally { f.stop('a'); f.stop('b'); }
});

test('t1207: terminal auto-replies written to an untyped seat do not count as its first input', async () => {
  const f = mkCodex();
  await f.create('cx');
  const s = f.m.sessions.get('cx');
  let outcome = null;
  s._codexLinkDone.then((o) => { outcome = o; });
  try {
    f.m.write('cx', '\x1b[1;1R\x1b[I');
    f.writeRollout(today(), 'rollout-2026-09-25T23-03-27-01a0da2a-0000-7000-8000-000000000001.jsonl', f.work);
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(s.firstInputAt, undefined);
    assert.strictEqual(outcome, null);
    assert.throws(() => fs.lstatSync(f.link('cx')), /ENOENT/);
  } finally { f.stop('cx'); }
});

function parseTomlInline(src) {
  let i = 0;
  const ws = () => { while (src[i] === ' ') i += 1; };
  const str = () => {
    let j = i + 1;
    while (src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
    const out = JSON.parse(src.slice(i, j + 1));
    i = j + 1;
    return out;
  };
  const key = () => {
    if (src[i] === '"') return str();
    const k = /^[A-Za-z0-9_-]+/.exec(src.slice(i))[0];
    i += k.length;
    return k;
  };
  const list = (close, item) => {
    i += 1; ws();
    while (src[i] !== close) { item(); ws(); if (src[i] === ',') { i += 1; ws(); } }
    i += 1;
  };
  const value = () => {
    ws();
    if (src[i] === '"') return str();
    if (src[i] === '[') { const out = []; list(']', () => out.push(value())); return out; }
    if (src[i] === '{') {
      const out = {};
      list('}', () => { const k = key(); ws(); assert.strictEqual(src[i], '='); i += 1; out[k] = value(); });
      return out;
    }
    throw new Error(`unexpected ${src[i]} at ${i}`);
  };
  const v = value();
  assert.strictEqual(i, src.length, 'the whole value parsed');
  return v;
}

test('t2773: a fresh and a resumed codex pty seat carry the hook as a -c override and the update check off, and leave no .codex/hooks.json in the cwd', async () => {
  const f = mkCodex({ realHooks: true });
  await f.create('cx');
  await f.create('cy', RESUME_ID);
  try {
    const hook = `hooks.SessionStart=[{matcher="",hooks=[{type="command",command="${f.root}/codex-session-hook.sh"}]}]`;
    const head = ['--enable', 'hooks', '-c', hook, '--no-alt-screen', '-c', 'check_for_update_on_startup=false', '-c', '', '--add-dir', path.join(f.root, 'messages')];
    assert.deepStrictEqual(f.spawns.map((s) => s.args), [
      [...head, '-c', `model_instructions_file=${f.root}/run/cx/instructions.md`],
      [...head, '-c', `model_instructions_file=${f.root}/run/cy/instructions.md`, 'resume', RESUME_ID],
    ]);
    for (const { args } of f.spawns) {
      assert.deepStrictEqual(args.filter((a) => /^hooks\.SessionStart=|^check_for_update_on_startup=|bypass-hook-trust|bypass_hook_trust/.test(a)), [hook, 'check_for_update_on_startup=false']);
    }
    assert.deepStrictEqual(fs.readdirSync(f.work), []);
  } finally { f.stop('cx'); f.stop('cy'); }
});

test('t2773: a registry path with a space and both quotes round-trips through the hook override value', async () => {
  const f = mkCodex({ realHooks: true, rootPrefix: 'clx codex "q\'s\\ ' });
  await f.create('cx');
  try {
    assert.match(f.root, / codex "q's\\ /, 'ENTER: the fixture path carries the hostile characters');
    const [, value] = f.spawns[0].args.find((a) => a.startsWith('hooks.SessionStart=')).match(/^hooks\.SessionStart=(.*)$/s);
    assert.deepStrictEqual(parseTomlInline(value), [{ matcher: '', hooks: [{ type: 'command', command: path.join(f.root, 'codex-session-hook.sh') }] }]);
    assert.ok(fs.existsSync(path.join(f.root, 'codex-session-hook.sh')));
    assert.deepStrictEqual(fs.readdirSync(f.work), []);
  } finally { f.stop('cx'); }
});

test('t3145: a routed codex seat is pointed at the proxy without /v1, so a proxy holding no Codex login forwards /responses unchanged', async () => {
  const f = mkCodex({ proxyBase: 'http://127.0.0.1:65530' });
  await f.create('cx');
  try {
    const urls = f.spawns[0].args.filter((a) => a.startsWith('openai_base_url='));
    assert.deepStrictEqual(urls, ['openai_base_url=http://127.0.0.1:65530/agent/cx/openai']);
    assert.ok(!f.spawns[0].args.some((a) => /openai\/v1/.test(a)), 'the proxy strips /v1 only when it attaches a login, and it no longer has one');
  } finally { f.stop('cx'); }
});

test('t3145: the proxy control-page token armed in this process reaches no seat — not its argv, not its env', async () => {
  const { ProxyClient: realClient } = require('../wirescope-proxy');
  const TOKEN = 'f'.repeat(64);
  realClient.setEndpointToken('http://127.0.0.1:65530', TOKEN);
  const f = mkCodex({ proxyBase: 'http://127.0.0.1:65530' });
  try {
    await f.create('cx');
    assert.strictEqual(realClient.endpointAuth('http://127.0.0.1:65530/_status'), `Bearer ${TOKEN}`, 'ENTER: the token was armed while the seat was built');
    const { args, opts } = f.spawns[0];
    assert.ok(!JSON.stringify(args).includes(TOKEN), 'argv');
    assert.ok(!JSON.stringify(opts.env).includes(TOKEN), 'env values');
    assert.deepStrictEqual(Object.keys(opts.env).filter((k) => /ENDPOINT_TOKEN/.test(k)), [], 'env keys');
  } finally {
    realClient.setEndpointToken(null, null);
    f.stop('cx');
  }
});
