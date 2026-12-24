'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createSupervisor } = require('../operator-assistant-supervisor.js');

const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const KEY = 'sk-ant-test-SUPERVISOR-SECRET-987';
const INTERRUPT_WAIT = 3000;
const IDLE = 1000;

function manualTimers() {
  const q = new Map();
  let n = 0;
  return {
    setTimer: (fn, ms) => { n += 1; q.set(n, { fn, ms }); return n; },
    clearTimer: (id) => { q.delete(id); },
    fire(ms) {
      for (const [id, t] of [...q]) if (t.ms === ms) { q.delete(id); t.fn(); }
    },
    pending: () => [...q.values()].map((t) => t.ms).sort((a, b) => a - b),
  };
}

function fakeWorld({ initTools = [], autoReply = true, answerInterrupt = false, firstPid = 4242 } = {}) {
  const children = [];
  const kills = [];
  const order = [];
  const emit = (c, o) => c.stdout.write(`${JSON.stringify(o)}\n`);
  const exit = (c, code, sig) => {
    if (c.exited) return;
    c.exited = true;
    setImmediate(() => c.emit('exit', code, sig));
  };
  const result = (c, { text = 'ok', total = 0.01, budget = false, stopReason = 'end_turn', network = false, apiError = null } = {}) => emit(c, {
    type: 'result', subtype: 'success', is_error: budget || network || !!apiError, num_turns: 1, total_cost_usd: total,
    result: budget ? '[clodent:budget] spent' : text, stop_reason: stopReason, usage: {},
    ...(network ? { api_error: { type: 'network_error', message: 'fetch failed' } } : {}),
    ...(apiError ? { api_error: apiError } : {}),
  });
  function onIn(c, msg) {
    if (msg.type === 'control_request' && msg.request.subtype === 'set_messages') {
      emit(c, { type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { message_count: msg.request.messages.length } } });
    }
    if (msg.type === 'control_request' && msg.request.subtype === 'interrupt' && answerInterrupt) result(c, { text: '', stopReason: null });
    if (msg.type === 'user' && autoReply) result(c, c.nextReply || {});
  }
  const spawn = (cmd, args, opts) => {
    const c = new EventEmitter();
    c.pid = firstPid + children.length;
    c.cmd = cmd;
    c.args = args;
    c.opts = opts;
    c.lines = [];
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.stdin = new Writable({
      write(chunk, enc, cb) {
        const line = chunk.toString();
        c.lines.push(line);
        order.push(`write ${line.trim()}`);
        onIn(c, JSON.parse(line));
        cb();
      },
      final(cb) { exit(c, 0, null); cb(); },
    });
    c.kill = (sig) => exit(c, null, sig);
    children.push(c);
    setImmediate(() => emit(c, { type: 'system', subtype: 'init', model: 'm', tools: initTools, instruction_files: [], clodent_version: '0.11.3' }));
    return c;
  };
  const groupKill = (pid, sig) => {
    kills.push({ pid, sig });
    order.push(`kill ${pid} ${sig}`);
    const c = children.find((x) => x.pid === pid);
    if (c) exit(c, null, sig);
    return true;
  };
  return { spawn, groupKill, children, kills, order, result, emit };
}

function account({ key = KEY, dir = true } = {}) {
  const root = mkTmpRoot('assistant-sup-');
  const accountDir = path.join(root, 'account');
  if (dir) {
    fs.mkdirSync(accountDir);
    fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify(key ? { env: { ANTHROPIC_API_KEY: key } } : { env: {} }));
  }
  return { root, home: path.join(root, 'assistant'), accountDir };
}

function setup({ world = fakeWorld(), timers = manualTimers(), acct = account(), ...over } = {}) {
  const logs = [];
  let ids = 0;
  const sup = createSupervisor({
    home: acct.home, accountDir: acct.accountDir, bin: '/fake/clodent', model: 'claude-sonnet-5-5', effort: 'medium',
    coreFile: '/fake/core.md', spawn: world.spawn, spawnSync: () => ({ stdout: 'clodent 0.11.3\n' }),
    isAlive: () => true, kernelStartTime: (pid) => pid * 10, groupKill: world.groupKill, hostPid: 99,
    now: () => new Date(2026, 11, 14, 12), log: (e) => logs.push(e), env: { PATH: '/bin', HOME: '/home/op', SECRET_OTHER: 'x' },
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, idleMs: { worker: IDLE },
    procOptions: { randomId: () => { ids += 1; return `id-${ids}`; } },
    ...over,
  });
  const procFile = path.join(acct.home, 'proc.json');
  const procJson = () => (fs.existsSync(procFile) ? JSON.parse(fs.readFileSync(procFile, 'utf8')) : null);
  opened.push(sup);
  return { sup, world, timers, acct, logs, procFile, procJson };
}

const opened = [];
afterEach(() => {
  for (const sup of opened.splice(0)) sup.dispose();
});

const tick = () => new Promise((r) => setImmediate(r));
async function until(cond) {
  for (let i = 0; i < 200 && !cond(); i++) await tick();
  assert.ok(cond(), 'condition never held');
}

test('proc.json holds the spawned row as a literal and is gone after exit', async () => {
  const { sup, world, procJson } = setup();
  const st = await sup.procs.desk.ensure();
  assert.deepStrictEqual(st, { proc: 'idle', needs: null, version: '0.11.3', pid: 4242 });
  assert.deepStrictEqual(procJson(), { desk: { pid: 4242, startTime: 42420 }, hostPid: 99 });
  const [c] = world.children;
  assert.strictEqual(c.opts.detached, true);
  assert.deepStrictEqual(Object.keys(c.opts.env).sort(), ['ANTHROPIC_API_KEY', 'CLODENT_HOME', 'HOME', 'PATH']);
  c.kill('SIGTERM');
  await until(() => procJson() === null);
  assert.deepStrictEqual(sup.status(), { desk: { proc: 'down', needs: null, version: '0.11.3', pid: null } });
});

test('a stale proc.json row with the same start time is group-killed, another start time only dropped', async () => {
  const { sup, world, procFile, acct, procJson } = setup({ kernelStartTime: (pid) => ({ 5000: 111, 5001: 333, 5002: null })[pid] });
  fs.mkdirSync(acct.home, { recursive: true });
  fs.writeFileSync(procFile, JSON.stringify({ desk: { pid: 5000, startTime: 111 }, worker: { pid: 5001, startTime: 222 }, spare: { pid: 5002, startTime: null }, hostPid: 1 }));
  assert.deepStrictEqual(sup.reapOrphan(), [
    { proc: 'desk', pid: 5000, action: 'killed' },
    { proc: 'worker', pid: 5001, action: 'dropped' },
    { proc: 'spare', pid: 5002, action: 'dropped' },
  ]);
  assert.deepStrictEqual(world.kills, [{ pid: 5000, sig: 'SIGTERM' }]);
  assert.strictEqual(procJson(), null);
});

test('abort() during a turn writes the interrupt line before any signal, rejects with aborted, and the next turn spawns again', async () => {
  const world = fakeWorld({ autoReply: false });
  const { sup, timers } = setup({ world });
  const desk = sup.procs.desk;
  await desk.ensure();
  const t = desk.turn('hi', 'ctx');
  await tick();
  assert.strictEqual(desk.status().proc, 'busy');
  const aborting = desk.abort();
  await tick();
  assert.deepStrictEqual(world.order, [
    'write {"type":"user","message":{"role":"user","content":"hi"},"turn_context":"ctx"}',
    'write {"type":"control_request","request_id":"id-2","request":{"subtype":"interrupt"}}',
  ]);
  assert.ok(timers.pending().includes(INTERRUPT_WAIT));
  timers.fire(INTERRUPT_WAIT);
  assert.strictEqual(await aborting, true);
  assert.deepStrictEqual(world.order.slice(2), ['kill 4242 SIGTERM']);
  await assert.rejects(t, (err) => err.code === 'aborted');
  const again = desk.turn('again', 'ctx');
  await until(() => world.children.length === 2 && world.children[1].lines.length === 1);
  world.result(world.children[1], { text: 'second' });
  assert.strictEqual((await again).text, 'second');
});

test('an interrupted turn that returns a success result is still aborted by the supervisor flag', async () => {
  const world = fakeWorld({ autoReply: false, answerInterrupt: true });
  const { sup, timers } = setup({ world });
  await sup.procs.desk.ensure();
  const t = sup.procs.desk.turn('hi', 'ctx');
  await tick();
  assert.strictEqual(await sup.procs.desk.abort(), true);
  await assert.rejects(t, (err) => err.code === 'aborted');
  assert.deepStrictEqual(world.kills.slice(0, 1), [{ pid: 4242, sig: 'SIGTERM' }]);
  assert.ok(!timers.pending().includes(INTERRUPT_WAIT));
});

test('dispose() signals the group at once and does not wait', async () => {
  const { sup, world } = setup();
  await sup.procs.desk.ensure();
  assert.strictEqual(sup.dispose(), undefined);
  assert.deepStrictEqual(world.kills, [{ pid: 4242, sig: 'SIGTERM' }]);
  assert.strictEqual(world.children[0].exited, true);
  assert.strictEqual(sup.status().desk.proc, 'down');
  await assert.rejects(sup.procs.desk.turn('hi', 'ctx'), (err) => err.code === 'disposed');
  assert.strictEqual(world.children.length, 1);
});

test('a turn sent from the catch of an answered-interrupt abort goes to a fresh process', async () => {
  const world = fakeWorld({ autoReply: false, answerInterrupt: true });
  const { sup } = setup({ world });
  const desk = sup.procs.desk;
  await desk.ensure();
  const t = desk.turn('hi', 'ctx');
  const again = t.catch((err) => {
    assert.strictEqual(err.code, 'aborted');
    return desk.turn('again', 'ctx');
  });
  await tick();
  desk.abort();
  await until(() => world.children.length === 2 && world.children[1].lines.length === 1);
  assert.deepStrictEqual(world.children[0].lines.map((l) => JSON.parse(l).type), ['user', 'control_request']);
  world.result(world.children[1], { text: 'second' });
  assert.strictEqual((await again).text, 'second');
});

test('each missing prerequisite gives its needs and spawns nothing', async (t) => {
  const cases = [
    { name: 'account', acct: () => account({ dir: false }), needs: 'account' },
    { name: 'key', acct: () => account({ key: null }), needs: 'key' },
    { name: 'clodent', acct: () => account(), spawnSync: () => ({ error: Object.assign(new Error('nope'), { code: 'ENOENT' }) }), needs: 'clodent' },
  ];
  for (const c of cases) {
    await t.test(c.name, async () => {
      const world = fakeWorld();
      const over = c.spawnSync ? { spawnSync: c.spawnSync } : {};
      const { sup } = setup({ world, acct: c.acct(), ...over });
      await assert.rejects(sup.procs.desk.ensure(), (err) => err.code === 'needs' && err.needs === c.needs);
      assert.strictEqual(sup.status().desk.needs, c.needs);
      assert.strictEqual(world.children.length, 0);
    });
  }
});

test('an old clodent gives needs clodent-version, read from the fake clodent --version', async () => {
  const acct = account();
  fs.mkdirSync(path.join(acct.home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(acct.home, 'clodent-home', 'fake.json'), JSON.stringify({ version: '0.11.2' }));
  const world = fakeWorld();
  const { sup } = setup({ world, acct, bin: FAKE, spawnSync: require('node:child_process').spawnSync, env: { PATH: process.env.PATH } });
  await assert.rejects(sup.procs.desk.ensure(), (err) => err.code === 'needs' && err.needs === 'clodent-version');
  assert.deepStrictEqual(sup.status().desk, { proc: 'down', needs: 'clodent-version', version: '0.11.2', pid: null });
  assert.strictEqual(world.children.length, 0);
});

test('the key reaches only the child env: not status, proc.json, the log or an error message', async () => {
  const world = fakeWorld({ autoReply: false });
  const { sup, logs, procFile } = setup({ world });
  await sup.procs.desk.ensure();
  const [c] = world.children;
  assert.strictEqual(c.opts.env.ANTHROPIC_API_KEY, KEY);
  assert.ok(!JSON.stringify(sup.status()).includes(KEY));
  assert.ok(!fs.readFileSync(procFile, 'utf8').includes(KEY));
  const t = sup.procs.desk.turn('hi', 'ctx');
  await tick();
  c.stderr.write(`auth failed for ${KEY}\n`);
  await tick();
  c.kill('SIGTERM');
  const err = await t.catch((e) => e);
  assert.strictEqual(err.code, 'turn-failed');
  assert.strictEqual(err.message, 'exited SIGTERM: auth failed for [key]');
  assert.ok(logs.some((e) => e.kind === 'exit'));
  assert.ok(!JSON.stringify(logs).includes(KEY));
});

test('the init tool list must equal the channel list exactly; the channel env reaches the child', async () => {
  const chan = () => ({ env: { CLODEX_INTENT_SOCK: '/run/s.sock', CLODEX_INTENT_CRED: 'cred-1' }, tools: ['mcp__clodex__message_lead'] });
  const extra = fakeWorld({ initTools: ['mcp__clodex__message_lead', 'mcp__clodex__extra'] });
  const bad = setup({ world: extra, channelEnv: chan });
  await assert.rejects(bad.sup.procs.desk.ensure(), (err) => err.code === 'spawn'
    && err.message === 'clodent init refused: tools ["mcp__clodex__message_lead","mcp__clodex__extra"]');
  const exact = fakeWorld({ initTools: ['mcp__clodex__message_lead'] });
  const good = setup({ world: exact, channelEnv: chan });
  assert.strictEqual((await good.sup.procs.desk.ensure()).proc, 'idle');
  const env = exact.children[0].opts.env;
  assert.deepStrictEqual([env.CLODEX_INTENT_SOCK, env.CLODEX_INTENT_CRED], ['/run/s.sock', 'cred-1']);
});

test('the worker stops after its idle time and proc.json loses its row', async () => {
  const { sup, world, timers, procJson } = setup({ procs: ['desk', 'worker'] });
  await sup.procs.desk.ensure();
  await sup.procs.worker.ensure();
  assert.deepStrictEqual(procJson(), { desk: { pid: 4242, startTime: 42420 }, worker: { pid: 4243, startTime: 42430 }, hostPid: 99 });
  assert.deepStrictEqual(timers.pending(), [IDLE]);
  timers.fire(IDLE);
  await until(() => world.children[1].exited && procJson() && !procJson().worker);
  assert.deepStrictEqual(procJson(), { desk: { pid: 4242, startTime: 42420 }, hostPid: 99 });
  assert.strictEqual(world.children[0].exited, undefined);
});

test('a new local day and a budget stop each restart the process', async () => {
  const world = fakeWorld();
  const { sup } = setup({ world });
  const desk = sup.procs.desk;
  await desk.ensure({ day: '2026-12-13' });
  await desk.ensure({ day: '2026-12-13' });
  assert.strictEqual(world.children.length, 1);
  await desk.ensure({ day: '2026-12-14' });
  assert.strictEqual(world.children.length, 2);
  assert.strictEqual(world.children[0].exited, true);
  world.children[1].nextReply = { budget: true };
  const r = await desk.turn('hi', 'ctx');
  assert.strictEqual(r.budgetStop, true);
  assert.strictEqual(desk.status().proc, 'down');
  await desk.setMessages([]);
  assert.strictEqual(world.children.length, 3);
  assert.deepStrictEqual(world.children[2].args.slice(world.children[2].args.indexOf('--budget'), world.children[2].args.indexOf('--budget') + 2), ['--budget', '50']);
});

test('with the real fake clodent: a turn runs, proc.json names the child, and it is gone after dispose', async () => {
  const acct = account();
  let exited;
  const gone = new Promise((r) => { exited = r; });
  const sup = createSupervisor({
    home: acct.home, accountDir: acct.accountDir, bin: FAKE, model: 'claude-sonnet-5-5', effort: 'medium',
    coreFile: '/fake/core.md', env: { PATH: process.env.PATH }, log: (e) => { if (e.kind === 'exit') exited(e); },
  });
  try {
    await sup.procs.desk.setMessages([]);
    const r = await sup.procs.desk.turn('hi', 'ctx');
    assert.strictEqual(r.text, 'The answer.\n\nclaims: 1 answered');
    const row = JSON.parse(fs.readFileSync(path.join(acct.home, 'proc.json'), 'utf8'));
    assert.strictEqual(row.desk.pid, sup.status().desk.pid);
    assert.strictEqual(row.hostPid, process.pid);
  } finally {
    sup.dispose();
  }
  assert.strictEqual((await gone).signal, 'SIGTERM');
  assert.strictEqual(fs.existsSync(path.join(acct.home, 'proc.json')), false);
});

test('the child env, whole: with a proxy base it carries the desk route; with null it is exactly the direct env', async () => {
  const routed = setup({ proxyBase: async () => 'http://127.0.0.1:7800' });
  await routed.sup.procs.desk.ensure();
  assert.deepStrictEqual(routed.world.children[0].opts.env, {
    PATH: '/bin', HOME: '/home/op', CLODENT_HOME: path.join(routed.acct.home, 'clodent-home'), ANTHROPIC_API_KEY: KEY,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:7800/agent/assistant-desk/anthropic',
  });
  assert.deepStrictEqual(routed.logs.filter((e) => e.kind === 'route'), [{ kind: 'route', proc: 'desk', via: 'wirescope', route: 'http://127.0.0.1:7800/agent/assistant-desk/anthropic' }]);
  for (const proxyBase of [async () => null, async () => { throw new Error('probe down'); }, null]) {
    const direct = setup({ proxyBase });
    await direct.sup.procs.desk.ensure();
    assert.deepStrictEqual(direct.world.children[0].opts.env, {
      PATH: '/bin', HOME: '/home/op', CLODENT_HOME: path.join(direct.acct.home, 'clodent-home'), ANTHROPIC_API_KEY: KEY,
    });
    assert.deepStrictEqual(direct.logs.filter((e) => e.kind === 'route'), [{ kind: 'route', proc: 'desk', via: 'direct' }]);
  }
});

test('the worker is named assistant-worker on the proxy', async () => {
  const { sup, world } = setup({ procs: ['desk', 'worker'], proxyBase: async () => 'http://127.0.0.1:7800' });
  await sup.procs.worker.ensure();
  assert.strictEqual(world.children[0].opts.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:7800/agent/assistant-worker/anthropic');
});

test('a routed turn that loses the proxy is restarted with a fresh check, replays its messages and is retried once', async () => {
  const bases = ['http://127.0.0.1:7800', null];
  let checks = 0;
  const { sup, world, logs } = setup({ proxyBase: async () => bases[checks++] });
  const desk = sup.procs.desk;
  await desk.setMessages([{ role: 'user', content: 'seed' }]);
  world.children[0].nextReply = { network: true, total: 0.002 };
  const r = await desk.turn('hi', 'ctx', { retry: () => true });
  assert.strictEqual(checks, 2);
  assert.strictEqual(world.children.length, 2);
  assert.strictEqual('ANTHROPIC_BASE_URL' in world.children[1].opts.env, false);
  const second = world.children[1].lines.map((l) => JSON.parse(l));
  assert.deepStrictEqual(second.map((m) => m.type), ['control_request', 'user']);
  assert.deepStrictEqual(second[0].request.messages, [{ role: 'user', content: 'seed' }]);
  assert.deepStrictEqual([r.text, r.isError, r.network, r.costUsd, r.numRequests], ['ok', false, false, 0.012, 2]);
  assert.deepStrictEqual(logs.filter((e) => e.kind === 'route').map((e) => e.via), ['wirescope', 'restart', 'direct']);
  assert.strictEqual(logs.find((e) => e.via === 'restart').retried, true);
});

test('a routed turn that loses the proxy after a call that may have acted is not retried: the proc stops and the turn fails plainly', async () => {
  const { sup, world, logs } = setup({ proxyBase: async () => 'http://127.0.0.1:7800' });
  const desk = sup.procs.desk;
  await desk.setMessages([]);
  world.children[0].nextReply = { network: true };
  const r = await desk.turn('hi', 'ctx', { retry: () => false });
  assert.strictEqual(world.children.length, 1);
  assert.strictEqual(world.children[0].lines.filter((l) => JSON.parse(l).type === 'user').length, 1);
  assert.deepStrictEqual([r.isError, r.text], [true, 'desk lost its connection to wirescope mid-turn; not retried, since the turn made a call that may have acted']);
  assert.strictEqual(desk.status().proc, 'down');
  assert.deepStrictEqual(logs.filter((e) => e.kind === 'route').map((e) => [e.via, e.retried]), [['wirescope', undefined], ['restart', false]]);
});

test('a dispose that lands while the proxy check is pending spawns no child', async () => {
  let answer;
  const { sup, world, procJson } = setup({ proxyBase: () => new Promise((r) => { answer = r; }) });
  const started = sup.procs.desk.ensure();
  await until(() => !!answer);
  sup.dispose();
  answer('http://127.0.0.1:7800');
  await assert.rejects(started, (err) => err.code === 'disposed');
  assert.strictEqual(world.children.length, 0);
  assert.strictEqual(procJson(), null);
});

test('a Stop during the restart window aborts the turn before it is retried', async () => {
  const { sup, world } = setup({ proxyBase: async () => 'http://127.0.0.1:7800' });
  const desk = sup.procs.desk;
  await desk.setMessages([]);
  world.children[0].nextReply = { network: true };
  const users = () => world.children.flatMap((c) => c.lines).filter((l) => JSON.parse(l).type === 'user').length;
  await assert.rejects(desk.turn('hi', 'ctx', { retry: () => { desk.abort(); return true; } }), (err) => err.code === 'aborted');
  assert.strictEqual(users(), 1);
});

test('a network error on a direct process is returned as is, with no restart', async () => {
  const { sup, world, logs } = setup({ proxyBase: async () => null });
  const desk = sup.procs.desk;
  await desk.setMessages([]);
  world.children[0].nextReply = { network: true, text: 'API error: fetch failed' };
  const r = await desk.turn('hi', 'ctx', { retry: () => true });
  assert.deepStrictEqual([r.isError, r.network, r.text], [true, true, 'API error: fetch failed']);
  assert.strictEqual(world.children.length, 1);
  assert.deepStrictEqual(logs.filter((e) => e.kind === 'route').map((e) => e.via), ['direct']);
});

const memberOpts = (acct, enc, route) => ({ coreFile: path.join(acct.home, 'members', enc, 'system.md'), workDir: path.join(acct.home, 'members', enc, 'work'), route, idleMs: 5000 });

test('a member is its own process: its prompt file, its work dir, its route, its proc.json row and a fresh incarnation per start', async () => {
  const seen = [];
  const { sup, world, acct, procJson, logs } = setup({ proxyBase: async () => 'http://127.0.0.1:7800', channelEnv: (name, inc) => { seen.push([name, inc]); return { env: { CLODEX_INTENT_SOCK: `/s/${name}` }, tools: [] }; } });
  const a = sup.member('@a/core', memberOpts(acct, 'a~core', 'assistant-a.core'));
  const front = sup.member('@front', memberOpts(acct, 'front', 'assistant-front'));
  assert.strictEqual(sup.member('@a/core'), a);
  await a.ensure();
  await front.ensure();
  const [ca, cf] = world.children;
  assert.deepStrictEqual([ca.opts.cwd, ca.args[ca.args.indexOf('--system-prompt-file') + 1]], [path.join(acct.home, 'members', 'a~core', 'work'), path.join(acct.home, 'members', 'a~core', 'system.md')]);
  assert.deepStrictEqual([cf.opts.cwd, cf.args[cf.args.indexOf('--system-prompt-file') + 1]], [path.join(acct.home, 'members', 'front', 'work'), path.join(acct.home, 'members', 'front', 'system.md')]);
  assert.deepStrictEqual([ca.opts.env.ANTHROPIC_BASE_URL, cf.opts.env.ANTHROPIC_BASE_URL], ['http://127.0.0.1:7800/agent/assistant-a.core/anthropic', 'http://127.0.0.1:7800/agent/assistant-front/anthropic']);
  assert.deepStrictEqual([ca.opts.env.CLODEX_INTENT_SOCK, cf.opts.env.CLODEX_INTENT_SOCK], ['/s/@a/core', '/s/@front']);
  assert.deepStrictEqual(seen, [['@a/core', '99.1'], ['@front', '99.2']]);
  assert.deepStrictEqual([a.incarnation(), front.incarnation()], ['99.1', '99.2']);
  assert.deepStrictEqual(procJson(), { '@a/core': { pid: 4242, startTime: 42420 }, '@front': { pid: 4243, startTime: 42430 }, hostPid: 99 });
  assert.deepStrictEqual(sup.members(), { '@a/core': { proc: 'idle', needs: null, version: '0.11.3', pid: 4242 }, '@front': { proc: 'idle', needs: null, version: '0.11.3', pid: 4243 } });
  assert.deepStrictEqual(sup.status(), { desk: { proc: 'down', needs: null, version: null, pid: null } });
  assert.strictEqual(await a.stop(), true);
  assert.strictEqual(a.incarnation(), null);
  await a.ensure();
  assert.strictEqual(a.incarnation(), '99.3');
  assert.deepStrictEqual(logs.filter((e) => e.kind === 'route').map((e) => e.route), ['http://127.0.0.1:7800/agent/assistant-a.core/anthropic', 'http://127.0.0.1:7800/agent/assistant-front/anthropic', 'http://127.0.0.1:7800/agent/assistant-a.core/anthropic']);
});

test('a member goes cold after its idle time; stop refuses during a turn; dispose kills every member', async () => {
  const world = fakeWorld({ autoReply: false });
  const { sup, timers, acct, procJson } = setup({ world });
  const a = sup.member('@a', memberOpts(acct, 'a', 'assistant-a'));
  const b = sup.member('@b', memberOpts(acct, 'b', 'assistant-b'));
  await a.ensure();
  await b.ensure();
  assert.deepStrictEqual(timers.pending(), [5000, 5000]);
  const t = b.turn('hi', 'ctx');
  await tick();
  assert.strictEqual(await b.stop(), false);
  timers.fire(5000);
  await until(() => world.children[0].exited && procJson() && !procJson()['@a']);
  assert.deepStrictEqual(sup.members()['@a'].proc, 'down');
  assert.deepStrictEqual(sup.members()['@b'].proc, 'busy');
  sup.dispose();
  assert.strictEqual((await t.catch((e) => e)).code, 'disposed');
  assert.deepStrictEqual(world.kills, [{ pid: 4243, sig: 'SIGTERM' }]);
});

test('abort on a member interrupts its turn only; a stale member row is reaped like any other', async () => {
  const world = fakeWorld({ autoReply: false, answerInterrupt: true });
  const { sup, acct, procFile } = setup({ world, kernelStartTime: (pid) => pid * 10 });
  const a = sup.member('@a', memberOpts(acct, 'a', 'assistant-a'));
  const b = sup.member('@b', memberOpts(acct, 'b', 'assistant-b'));
  await a.ensure();
  await b.ensure();
  const ta = a.turn('one', 'ctx').catch((e) => e);
  const tb = b.turn('two', 'ctx');
  await tick();
  const aborting = a.abort();
  await tick();
  world.result(world.children[1], { text: 'b done' });
  assert.strictEqual((await tb).text, 'b done');
  assert.strictEqual((await ta).code, 'aborted');
  await aborting;
  assert.ok(world.children[0].lines.some((l) => l.includes('"interrupt"')));
  assert.ok(!world.children[1].lines.some((l) => l.includes('"interrupt"')));
  sup.dispose();
  fs.writeFileSync(procFile, JSON.stringify({ '@a': { pid: 7000, startTime: 70000 }, hostPid: 1 }));
  assert.deepStrictEqual(sup.reapOrphan(), [{ proc: '@a', pid: 7000, action: 'killed' }]);
});

test('a turn past its time limit rejects with the cost of the interrupt result, and without one with the usage it streamed', async () => {
  const answered = fakeWorld({ autoReply: false, answerInterrupt: true });
  const a = setup({ world: answered });
  await a.sup.procs.desk.ensure();
  const ta = a.sup.procs.desk.turn('hi', 'ctx', { timeoutMs: 777 }).catch((e) => e);
  await tick();
  a.timers.fire(777);
  const ea = await ta;
  assert.deepStrictEqual([ea.code, ea.result && ea.result.costUsd], ['timeout', 0.01]);
  const silent = fakeWorld({ autoReply: false });
  const b = setup({ world: silent });
  await b.sup.procs.desk.ensure();
  const tb = b.sup.procs.desk.turn('hi', 'ctx', { timeoutMs: 777 }).catch((e) => e);
  await tick();
  silent.emit(silent.children[0], { type: 'assistant', message: { role: 'assistant', content: [], stop_reason: 'tool_use', usage: { input_tokens: 40, output_tokens: 4 } } });
  await tick();
  b.timers.fire(777);
  await tick();
  b.timers.fire(INTERRUPT_WAIT);
  const eb = await tb;
  assert.deepStrictEqual([eb.code, eb.result, eb.partial], ['timeout', undefined, { refused: 0, numRequests: 1, usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 4 } }]);
});

const modelArg = (c) => c.args[c.args.indexOf('--model') + 1];

test('a handle asked for another model restarts before its next messages and sets the same history on the new process', async () => {
  const { sup, world } = setup();
  const desk = sup.procs.desk;
  const history = [{ role: 'user', content: '[operator] one' }, { role: 'assistant', content: 'The answer.' }];
  desk.useModel('claude-fable-5-2');
  await desk.setMessages(history);
  await desk.turn('two', 'ctx');
  assert.strictEqual(desk.model(), 'claude-fable-5-2');
  desk.useModel('claude-sonnet-5-5');
  await desk.setMessages(history);
  await desk.turn('three', 'ctx');
  desk.useModel('claude-sonnet-5-5');
  await desk.setMessages(history);
  assert.deepStrictEqual(world.children.map(modelArg), ['claude-fable-5-2', 'claude-sonnet-5-5']);
  const sets = world.children.map((c) => c.lines.map((l) => JSON.parse(l)).filter((m) => m.type === 'control_request').map((m) => m.request.messages));
  assert.deepStrictEqual(sets, [[history], [history, history]]);
});

test('a turn restarted mid-way after a lost proxy keeps the model it started on, even when another model was asked for during it', async () => {
  const bases = ['http://127.0.0.1:7800', null];
  let checks = 0;
  const { sup, world } = setup({ proxyBase: async () => bases[checks++] });
  const desk = sup.procs.desk;
  await desk.setMessages([{ role: 'user', content: 'seed' }]);
  world.children[0].nextReply = { network: true, total: 0.002 };
  const running = desk.turn('hi', 'ctx', { retry: () => true });
  desk.useModel('claude-fable-5-2');
  const r = await running;
  assert.strictEqual(r.text, 'ok');
  assert.deepStrictEqual(world.children.map(modelArg), ['claude-sonnet-5-5', 'claude-sonnet-5-5']);
});

function lossy({ base = () => null } = {}) {
  const links = [];
  let started = false;
  const s = setup({
    world: fakeWorld({ autoReply: false, answerInterrupt: true }), routeLostMs: 700,
    proxyBase: async () => { if (!started) { started = true; return 'http://127.0.0.1:7800'; } return base(); },
    openRelay: async (upstream, link) => { links.push({ upstream, ...link }); return { url: `http://127.0.0.1:9/r${links.length}`, release: () => {} }; },
  });
  return { ...s, links, desk: s.sup.procs.desk };
}
const usersOf = (c) => c.lines.filter((l) => JSON.parse(l).type === 'user').length;

test('the api backend asks the port of Clodex for its entry, says its answers carry no plan quota, and starts on the url it gets', async () => {
  const { desk, links, world, logs } = lossy();
  await desk.ensure();
  assert.deepStrictEqual(links.map((l) => [l.upstream, l.quota]), [['http://127.0.0.1:7800/agent/assistant-desk/anthropic', false]]);
  assert.strictEqual(world.children[0].opts.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:9/r1');
  assert.strictEqual(JSON.stringify(logs).includes('/r1'), false);
});

test('a lost route stops the turn with one plain error after a short wait, and the next message runs on a fresh process', async () => {
  const { desk, links, world, timers, logs } = lossy();
  await desk.setMessages([]);
  const failed = desk.turn('hi', 'ctx', { retry: () => true }).catch((e) => e);
  await until(() => usersOf(world.children[0]) === 1);
  links[0].onLost();
  links[0].onLost();
  assert.deepStrictEqual(timers.pending().filter((ms) => ms === 700), [700]);
  timers.fire(700);
  const err = await failed;
  assert.deepStrictEqual([err.code, err.message], ['route-lost', 'I could not answer this: the connection to wirescope was lost, so I stopped. Anything I had already done stays done. Send your message again to go on.']);
  assert.deepStrictEqual([world.children.length, desk.status().proc], [1, 'down']);
  assert.deepStrictEqual(logs.filter((e) => e.kind === 'abort' || e.kind === 'route').map((e) => [e.kind, e.reason || e.via, e.retried]), [['route', 'wirescope', undefined], ['abort', 'route-lost', undefined], ['route', 'restart', false]]);
  await desk.setMessages([]);
  const next = desk.turn('again', 'ctx');
  await until(() => usersOf(world.children[1]) === 1);
  world.result(world.children[1], { text: 'back' });
  assert.strictEqual((await next).text, 'back');
});

test('a failed connection on a route that answers again does not stop the turn, and a later loss still does', async () => {
  let up = 'http://127.0.0.1:7800';
  const checks = [];
  const { desk, links, world, timers } = lossy({ base: () => { checks.push(up); return up; } });
  await desk.setMessages([]);
  const failed = desk.turn('hi', 'ctx').catch((e) => e);
  await until(() => usersOf(world.children[0]) === 1);
  links[0].onLost();
  timers.fire(700);
  await until(() => checks.length === 1);
  await tick();
  assert.strictEqual(desk.status().proc, 'busy');
  up = 'http://127.0.0.1:7999';
  links[0].onLost();
  timers.fire(700);
  assert.strictEqual((await failed).code, 'route-lost');
  assert.strictEqual(checks.length, 2);
});

test('a loss outside a turn, from a process already replaced, or overtaken by the answer stops nothing', async () => {
  let answer = null;
  const { desk, links, world, timers } = lossy({ base: () => new Promise((r) => { answer = r; }) });
  await desk.setMessages([]);
  links[0].onLost();
  assert.deepStrictEqual(timers.pending().filter((ms) => ms === 700), []);

  const first = desk.turn('one', 'ctx');
  await until(() => usersOf(world.children[0]) === 1);
  links[0].onLost();
  assert.deepStrictEqual(timers.pending().filter((ms) => ms === 700), [700], 'ENTER: a loss during a turn is timed');
  world.result(world.children[0], { text: 'made it' });
  assert.strictEqual((await first).text, 'made it');
  assert.deepStrictEqual(timers.pending().filter((ms) => ms === 700), []);

  const second = desk.turn('two', 'ctx');
  await until(() => usersOf(world.children[0]) === 2);
  links[0].onLost();
  timers.fire(700);
  await until(() => !!answer);
  world.result(world.children[0], { text: 'just in time' });
  assert.strictEqual((await second).text, 'just in time');
  const third = desk.turn('three', 'ctx');
  await until(() => usersOf(world.children[0]) === 3);
  answer(null);
  await tick();
  await tick();
  assert.strictEqual(desk.status().proc, 'busy', 'a check of an earlier turn does not stop this one');
  world.result(world.children[0], { text: 'three' });
  assert.strictEqual((await third).text, 'three');

  await desk.stop();
  const restart = desk.ensure();
  await tick();
  answer('http://127.0.0.1:7800');
  await restart;
  const fourth = desk.turn('four', 'ctx');
  await until(() => usersOf(world.children[1]) === 1);
  links[0].onLost();
  assert.deepStrictEqual(timers.pending().filter((ms) => ms === 700), []);
  world.result(world.children[1], { text: 'four' });
  assert.strictEqual((await fourth).text, 'four');
});

test('the 502 the port of Clodex writes for a dead wirescope is a lost connection to clodent too; any other 502 is not', async () => {
  const lost = '{"error":"upstream error: connect ECONNREFUSED 127.0.0.1:7800"}';
  const rows = [
    ['the port', lost, { status: 502, type: 'http_error', message: lost, request_id: null }, true],
    ['a 502 from further on', 'Bad Gateway', { status: 502, type: 'http_error', message: 'Bad Gateway', request_id: null }, false],
    ['the same text on another status', lost, { status: 500, type: 'http_error', message: lost, request_id: null }, false],
    ['an answer that quotes it', lost, null, false],
  ];
  for (const [name, text, apiError, network] of rows) {
    const { sup, world } = setup();
    await sup.procs.desk.setMessages([]);
    world.children[0].nextReply = { text, apiError };
    const r = await sup.procs.desk.turn('hi', 'ctx');
    assert.deepStrictEqual([name, r.isError, r.network], [name, !!apiError, network]);
  }
});
