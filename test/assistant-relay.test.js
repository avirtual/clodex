'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { createSessionManager } = require('../session-manager');
const { createSupervisor, ROUTE_LOST_MS, ROUTE_LOST_TEXT } = require('../operator-assistant-supervisor.js');
const { mkTmpRoot } = require('./lib/tmp-roots');

const KEY = 'made-up-key-RELAY-SECRET-3041';
const PLAN_HEADERS = {
  'anthropic-ratelimit-unified-status': 'allowed',
  'anthropic-ratelimit-unified-representative-claim': 'seven_day',
  'anthropic-ratelimit-unified-7d-utilization': '0.25',
  'anthropic-ratelimit-unified-7d-status': 'allowed',
  'anthropic-ratelimit-unified-7d-reset': '1787043600',
};

const tick = () => new Promise((r) => setImmediate(r));
async function until(cond, what) {
  const deadline = Date.now() + 5000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 2));
  assert.ok(cond(), what);
}

function stubWirescope() {
  const seen = [];
  let server = null;
  let port = 0;
  let status = 200;
  const up = () => new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seen.push({ url: req.url, rawHeaders: req.rawHeaders, body: Buffer.concat(chunks).toString() });
        res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
        res.end('{"ok":true}');
      });
    });
    server.listen(port, '127.0.0.1', () => { port = server.address().port; resolve(); });
  });
  const down = () => new Promise((resolve) => {
    if (!server) return resolve();
    const s = server;
    server = null;
    s.closeAllConnections();
    return s.close(resolve);
  });
  return { seen, up, down, answer: (n) => { status = n; }, base: () => `http://127.0.0.1:${port}`, live: async () => (server ? `http://127.0.0.1:${port}` : null) };
}

function manualTimers() {
  const q = new Map();
  let n = 0;
  return {
    setTimer: (fn, ms) => { n += 1; q.set(n, { fn, ms }); return n; },
    clearTimer: (id) => { q.delete(id); },
    has: (ms) => [...q.values()].some((t) => t.ms === ms),
    fire: (ms) => { for (const [id, t] of [...q]) if (t.ms === ms) { q.delete(id); t.fn(); } },
  };
}

function clodentThatAsks() {
  const children = [];
  const exit = (c, code, sig) => {
    if (c.gone) return;
    c.gone = true;
    setImmediate(() => c.emit('exit', code, sig));
  };
  const spawn = (_cmd, args, opts) => {
    const c = Object.assign(new EventEmitter(), { pid: 6000 + children.length, args, opts, stdout: new PassThrough(), stderr: new PassThrough(), statuses: [] });
    const emit = (o) => c.stdout.write(`${JSON.stringify(o)}\n`);
    c.stdin = new Writable({
      write(chunk, _e, cb) {
        cb();
        const m = JSON.parse(chunk.toString());
        if (m.type === 'control_request' && m.request.subtype === 'set_messages') emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { message_count: 0 } } });
        if (m.type === 'control_request' && m.request.subtype === 'interrupt') emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, result: '', stop_reason: null, usage: {} });
        if (m.type !== 'user') return;
        fetch(`${opts.env.ANTHROPIC_BASE_URL}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': opts.env.ANTHROPIC_API_KEY }, body: '{"model":"m","messages":[]}' }).then(async (res) => {
          const body = await res.text();
          c.statuses.push(res.status);
          if (res.status !== 502) emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.01, result: body, stop_reason: 'end_turn', usage: {} });
        });
      },
      final(cb) { cb(); exit(c, 0, null); },
    });
    c.kill = (sig) => exit(c, null, sig);
    children.push(c);
    setImmediate(() => emit({ type: 'system', subtype: 'init', model: 'm', tools: [], instruction_files: [], clodent_version: '0.11.3' }));
    return c;
  };
  return { spawn, children, groupKill: (pid, sig) => { const c = children.find((x) => x.pid === pid); if (c) exit(c, null, sig); return !!c; } };
}

async function chain(fn) {
  const root = mkTmpRoot('assistant-relay-');
  const registry = path.join(root, 'registry');
  const accountDir = path.join(root, 'account');
  const home = path.join(root, 'assistant');
  for (const d of [registry, accountDir]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  const notes = [];
  const note = (...a) => notes.push(a.map((x) => (x instanceof Error ? x.stack : x)));
  const SessionManager = createSessionManager({
    knownSkillNames: () => [], REGISTRY_DIR: registry, fs, path, getUserDataPath: () => registry, getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }), getPersistence: () => ({ list: () => [], get: () => null }), notifyOS: () => {},
    log: { info: note, warn: note, error: note, debug: note }, WIRE_SHADOW: true,
  });
  const m = new SessionManager();
  const published = [];
  m._broadcast = (channel, payload) => published.push([channel, payload]);
  const wire = await m._ensureWire();
  const events = [];
  const emit = wire.emit.bind(wire);
  wire.emit = (name, ev) => { events.push([name, ev]); return emit(name, ev); };
  const scope = stubWirescope();
  await scope.up();
  const cli = clodentThatAsks();
  const timers = manualTimers();
  const logs = [];
  const sup = createSupervisor({
    home, accountDir, bin: '/fake/clodent', model: 'm', effort: 'low', coreFile: '/fake/core.md', spawn: cli.spawn, spawnSync: () => ({ stdout: 'clodent 0.11.3\n' }),
    isAlive: () => true, kernelStartTime: () => 1, groupKill: cli.groupKill, hostPid: 9, log: (e) => logs.push(e), env: { PATH: '/bin' },
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, proxyBase: scope.live, openRelay: (upstream, link) => m.openRelay(upstream, link),
  });
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  try {
    await fn({ m, wire, events, published, notes, scope, cli, timers, logs, sup, desk: sup.procs.desk, files: () => [...walk(registry), ...walk(home)] });
  } finally {
    sup.dispose();
    await scope.down();
    wire.server.closeAllConnections();
    await wire.close();
    if (m._holdKeeper) m._holdKeeper.stop();
    if (m._quotaStore) m._quotaStore.close();
    if (wire.warmth) wire.warmth.close();
  }
}

test('an API-key turn crosses the port of Clodex to the wirescope route, and the key is in its request header and nowhere else', async () => {
  await chain(async (w) => {
    const kept = [];
    if (w.wire.hold) w.wire.hold.noteRequest = (...a) => kept.push(a);
    await w.desk.setMessages([]);
    const got = await w.desk.turn('hi', 'ctx');
    assert.deepStrictEqual([got.text, got.isError], ['{"ok":true}', false]);
    const [child] = w.cli.children;
    assert.match(child.opts.env.ANTHROPIC_BASE_URL, new RegExp(`^http://127\\.0\\.0\\.1:${w.wire.port}/agent/assistant-[0-9a-f]{16}/[0-9a-f]{32}/anthropic$`));
    assert.strictEqual(w.scope.seen.length, 1);
    const [asked] = w.scope.seen;
    assert.strictEqual(asked.url, '/agent/assistant-desk/anthropic/v1/messages');
    assert.deepStrictEqual(asked.rawHeaders.flatMap((v, i) => (v.includes(KEY) ? [asked.rawHeaders[i - 1].toLowerCase()] : [])), ['x-api-key']);
    assert.strictEqual(asked.body, '{"model":"m","messages":[]}');

    await w.scope.down();
    const lost = w.desk.turn('again', 'ctx');
    const failed = lost.catch((e) => e);
    await until(() => w.timers.has(ROUTE_LOST_MS), 'ENTER: the port reported the refused connection');
    w.timers.fire(ROUTE_LOST_MS);
    const err = await failed;
    assert.strictEqual(err.code, 'route-lost');
    const shadow = () => w.files().filter((f) => fs.readFileSync(f, 'utf8').includes('wire-error'));
    await until(() => shadow().length > 0, 'ENTER: the failed request is in the log of the port');

    assert.deepStrictEqual(w.events.map(([n]) => n), ['request', 'response', 'request', 'proxy-error']);
    assert.deepStrictEqual(kept, []);
    const said = [w.events, w.published, w.notes, w.logs, got, w.sup.status(), w.wire.stats, { message: err.message, stack: err.stack, partial: err.partial }, child.args, child.opts.env.ANTHROPIC_BASE_URL];
    for (const v of said) assert.ok(!JSON.stringify(v).includes(KEY), JSON.stringify(v));
    assert.ok(w.files().some((f) => f.endsWith('replay-settings.json')), 'ENTER: the assistant home was walked');
    for (const f of w.files()) assert.ok(!fs.readFileSync(f).includes(KEY), f);
  });
});

test('an API-key answer leaves the plan quota alone, a refusal without numbers included', async () => {
  await chain(async (w) => {
    w.m.quotaStore().note(PLAN_HEADERS, { status: 200, account: 'default' });
    const before = JSON.stringify(w.m.quotaStore().snapshotAll(1));
    w.scope.answer(429);
    await w.desk.setMessages([]);
    await w.desk.turn('hi', 'ctx');
    await tick();
    assert.deepStrictEqual(w.cli.children[0].statuses, [429], 'ENTER: the refusal came back through the port');
    assert.strictEqual(JSON.stringify(w.m.quotaStore().snapshotAll(1)), before);
    assert.deepStrictEqual(w.published.filter(([c]) => c === 'wire-quota'), []);
  });
});

test('when wirescope goes away the API-key turn ends in one error, and the next message is answered through the chain once it is back', async () => {
  await chain(async (w) => {
    await w.desk.setMessages([]);
    await w.scope.down();
    const failed = w.desk.turn('hi', 'ctx').catch((e) => e);
    await until(() => w.timers.has(ROUTE_LOST_MS), 'the loss was not seen');
    w.timers.fire(ROUTE_LOST_MS);
    const err = await failed;
    assert.deepStrictEqual([err.code, err.message], ['route-lost', ROUTE_LOST_TEXT]);
    assert.strictEqual(w.cli.children.length, 1);
    await w.scope.up();
    await w.desk.setMessages([]);
    assert.strictEqual((await w.desk.turn('hi again', 'ctx')).text, '{"ok":true}');
    assert.deepStrictEqual(w.scope.seen.map((r) => r.url), ['/agent/assistant-desk/anthropic/v1/messages']);
    assert.deepStrictEqual(w.logs.filter((e) => e.kind === 'route').map((e) => [e.via, e.retried]), [['wirescope', undefined], ['restart', false], ['wirescope', undefined]]);
  });
});
