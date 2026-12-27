'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { request } = require('../cli/bin/clodex.js');
const records = require('../scripts/clodex-records.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { createService } = require('../operator-assistant-service.js');
const { createApiBackend } = require('../operator-assistant-backend-api.js');
const { createPlanBackend } = require('../operator-assistant-backend-plan.js');
const { BUSY_TEXT } = require('../operator-assistant-proc-claude.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'stream-claude-plan');
const TURN = fs.readFileSync(path.join(FIXTURES, 'e1-turn.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const BUSY = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e10-faults.json'), 'utf8'))['529'];
const QUIET = TURN.slice(0, 2);
const TOOLS = QUIET[0].tools;
const RECORDED_CATALOG = require('../resources/operator-assistant/tools.json').filter((r) => TOOLS.includes(`mcp__clodex__${r.name}`));
const TOOL_USE = { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'u1', name: 'mcp__clodex__board', input: {} }], usage: {} } };
const TOOL_RESULT = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'ok' }] } };
const RESULT = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', total_cost_usd: 0.01, usage: {}, result: 'done' };
const STALL = 'nothing came back for 3 minutes, so it was stopped.';
const WAIT = 'the wait for a lead\'s reply ran past its limit and nothing came back for 3 minutes after it, so it was stopped.';
const CEILING = 'it took 14 minutes, the longest one answer may take, so it was stopped.';

async function settle() {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
}
async function until(cond) {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(cond(), 'condition never held');
}

function virtualClock() {
  const q = new Map();
  let n = 0;
  let t = 0;
  return {
    setTimer: (fn, ms) => { n += 1; q.set(n, { fn, at: t + ms }); return n; },
    clearTimer: (id) => { q.delete(id); },
    now: () => t,
    due: () => [...q.values()].map((x) => x.at).sort((a, b) => a - b),
    async to(target) {
      await settle();
      for (;;) {
        const next = [...q].filter(([, x]) => x.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        q.delete(next[0]);
        t = next[1].at;
        next[1].fn();
        await settle();
      }
      t = target;
    },
  };
}

function fakeCli({ onTurn = () => {} } = {}) {
  const children = [];
  const emit = (c, o) => c.stdout.write(`${JSON.stringify(o)}\n`);
  const exit = (c, code, sig) => {
    if (c.exited) return;
    c.exited = true;
    setImmediate(() => c.emit('exit', code, sig));
  };
  const spawn = (cmd, args, opts) => {
    const c = Object.assign(new EventEmitter(), { pid: 7000 + children.length, opts, lines: [], stdout: new PassThrough(), stderr: new PassThrough() });
    c.stdin = new Writable({
      write(chunk, _enc, cb) {
        const o = JSON.parse(chunk.toString());
        c.lines.push(o);
        cb();
        if (o.shouldQuery === false) for (const l of QUIET) emit(c, l);
        else if (o.type === 'user') onTurn(c);
        else if (o.type === 'control_request' && o.request.subtype === 'set_messages') emit(c, { type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { message_count: 0 } } });
      },
      final(cb) { cb(); exit(c, 0, null); },
    });
    c.kill = (sig) => exit(c, null, sig);
    children.push(c);
    if (cmd === '/fake/clodent') setImmediate(() => emit(c, { type: 'system', subtype: 'init', model: 'm', tools: TOOLS, instruction_files: [], clodent_version: '0.11.3' }));
    return c;
  };
  const groupKill = (pid, sig) => { const c = children.find((x) => x.pid === pid); if (c) exit(c, null, sig); return !!c; };
  return { spawn, groupKill, children, emit };
}

const opened = [];
afterEach(() => { for (const s of opened.splice(0)) s.dispose(); });

async function running(name) {
  const root = mkTmpRoot('assistant-stop-');
  const home = path.join(root, 'h');
  const accountDir = path.join(root, 'account');
  fs.mkdirSync(accountDir);
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-test-STOP' } }));
  const cli = fakeCli();
  const clock = virtualClock();
  const real = name === 'plan'
    ? createPlanBackend({ bin: '/bin/claude', home, spawnSync: () => ({ stdout: '2.1.355 (Claude Code)\n' }) })
    : createApiBackend({ fs, path, home, accountDir, bin: '/fake/clodent', spawnSync: () => ({ stdout: 'clodent 0.11.3\n' }) });
  const given = [];
  const backend = { ...real, prespawn: false, createProc: (o) => { given.push(o.turnTimeoutMs); return real.createProc(o); } };
  const stops = [];
  const sup = createSupervisor({
    home, bin: name === 'plan' ? '/bin/claude' : '/fake/clodent', model: 'm', effort: 'medium', coreFile: '/core.md', backend, spawn: cli.spawn, groupKill: cli.groupKill,
    env: { PATH: '/bin', HOME: '/home/op' }, isAlive: () => true, kernelStartTime: (pid) => pid, hostPid: 9, killGraceMs: 5000,
    channelEnv: () => ({ env: {}, tools: TOOLS }), setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    log: (e) => { if (e.kind === 'abort') stops.push([clock.now(), e.reason, e.limit]); },
  });
  opened.push(sup);
  const desk = sup.handle('desk');
  await desk.setMessages([]);
  const w = { cli, clock, desk, stops, given, out: null };
  w.child = cli.children[0];
  w.say = async (...lines) => { for (const l of lines) cli.emit(w.child, l); await settle(); };
  w.done = desk.turn('hi', 'ctx').then((r) => { w.out = r; }, (e) => { w.out = e; });
  w.wait = (tool, ms, over = {}) => {
    const socket = [];
    let answer;
    const call = desk.hostCall({ incarnation: desk.incarnation(), tool, ...over }, { extend: (x) => socket.push(x), closed: () => false }, (ctl) => {
      assert.strictEqual(ctl.closed(), false);
      if (ms) ctl.extend(ms);
      return new Promise((r) => { answer = r; });
    });
    return { socket, end: async () => { answer({ ok: true }); assert.deepStrictEqual(await call, { ok: true }); await settle(); } };
  };
  await settle();
  assert.strictEqual(desk.status().proc, 'busy');
  return w;
}

const failure = (w) => [w.out && w.out.code, w.out && w.out.reason];

for (const backend of ['api', 'plan']) {
  test(`${backend}: with no wait a silent turn stops at 180 s, and the reason names that limit`, async () => {
    const w = await running(backend);
    await w.clock.to(179999);
    assert.deepStrictEqual([w.stops, w.out], [[], null]);
    await w.clock.to(190000);
    await w.done;
    assert.deepStrictEqual([w.stops, failure(w)], [[[180000, 'timeout', 'stall']], ['timeout', STALL]]);
  });

  test(`${backend}: an answer line and a tool result each start the 180 s again`, async () => {
    const w = await running(backend);
    await w.clock.to(100000);
    await w.say(TOOL_USE);
    await w.clock.to(270000);
    await w.say(TOOL_RESULT);
    await w.clock.to(460000);
    assert.deepStrictEqual(w.stops, [[450000, 'timeout', 'stall']]);
  });

  test(`${backend}: a lead wait of 300 s granted at 170 s is alive at 300 s and stopped 180 s after its limit`, async () => {
    const w = await running(backend);
    await w.clock.to(170000);
    const lead = w.wait('message_lead', 300000);
    assert.deepStrictEqual(lead.socket, [300000]);
    await w.clock.to(300000);
    assert.deepStrictEqual([w.stops, w.out], [[], null]);
    await w.clock.to(649999);
    assert.deepStrictEqual(w.stops, []);
    await w.clock.to(660000);
    await w.done;
    assert.deepStrictEqual([w.stops, failure(w)], [[[650000, 'timeout', 'wait']], ['timeout', WAIT]]);
  });

  test(`${backend}: a consult of 480 s is alive at 400 s, and its answer is used`, async () => {
    const w = await running(backend);
    await w.clock.to(10000);
    const consult = w.wait('consult', 480000);
    await w.clock.to(400000);
    assert.deepStrictEqual([w.stops, w.out], [[], null]);
    await consult.end();
    await w.say(TOOL_RESULT, RESULT);
    await w.done;
    assert.deepStrictEqual([w.out.text, w.stops], ['done', []]);
  });

  test(`${backend}: a wait that ended does not keep extending`, async () => {
    const w = await running(backend);
    await w.clock.to(170000);
    const lead = w.wait('message_lead', 300000);
    await w.clock.to(200000);
    await lead.end();
    await w.clock.to(390000);
    assert.deepStrictEqual(w.stops, [[380000, 'timeout', 'stall']]);
  });

  test(`${backend}: of two calls in flight the last one to end decides, and a call given no longer limit counts for the socket's 10 s`, async () => {
    const two = await running(backend);
    const first = two.wait('board', 0);
    const second = two.wait('consult', 480000);
    await two.clock.to(5000);
    await first.end();
    await two.clock.to(400000);
    assert.deepStrictEqual(two.stops, []);
    await second.end();
    await two.clock.to(590000);
    assert.deepStrictEqual(two.stops, [[580000, 'timeout', 'stall']]);

    const plain = await running(backend);
    await plain.clock.to(170000);
    plain.wait('board', 0);
    await plain.clock.to(370000);
    assert.deepStrictEqual(plain.stops, [[360000, 'timeout', 'wait']]);
    assert.ok(plain.out.reason.startsWith('the wait for a tool call ran past its limit'), plain.out.reason);
  });

  test(`${backend}: a call from a process that was replaced extends nothing`, async () => {
    const w = await running(backend);
    await w.clock.to(170000);
    const old = w.wait('consult', 480000, { incarnation: '9.0' });
    assert.deepStrictEqual(old.socket, [480000]);
    await w.clock.to(190000);
    assert.deepStrictEqual(w.stops, [[180000, 'timeout', 'stall']]);
  });

  test(`${backend}: a cancel during a wait ends the turn at once, and the wait ending later starts no timer`, async () => {
    const w = await running(backend);
    await w.clock.to(170000);
    const lead = w.wait('message_lead', 300000);
    await w.clock.to(200000);
    const before = w.child.lines.length;
    const cancelled = w.desk.abort();
    assert.deepStrictEqual(w.child.lines.slice(before).map((l) => l.request.subtype), ['interrupt']);
    assert.deepStrictEqual([w.stops, w.clock.due()], [[[200000, 'aborted', undefined]], [203000]]);
    await w.clock.to(203000);
    assert.strictEqual(await cancelled, true);
    await w.done;
    assert.strictEqual(w.out.code, 'aborted');
    await lead.end();
    assert.deepStrictEqual(w.clock.due(), []);
  });

  test(`${backend}: a turn that keeps making progress and waiting is stopped at 840 s, before the process's own limit`, async () => {
    const w = await running(backend);
    for (const at of [150000, 300000, 450000, 600000]) {
      await w.clock.to(at);
      await w.say(TOOL_RESULT);
    }
    w.wait('consult', 480000);
    await w.clock.to(850000);
    await w.done;
    assert.deepStrictEqual([w.stops, failure(w)], [[[840000, 'timeout', 'ceiling']], ['timeout', CEILING]]);
    assert.deepStrictEqual(w.given, [848000]);
  });
}

test('plan: a CLI that retries a busy server ends in its own error: silent for the measured 177 s, after a wait that ran out, and announced for longer than 180 s', async () => {
  const [notice, said] = BUSY.events;
  assert.strictEqual(notice.subtype, 'api_retry');
  const ended = async (w) => {
    await w.say(said, BUSY.result);
    await w.done;
    assert.deepStrictEqual([w.stops, w.out.fault, w.out.text], [[], 'transient', BUSY_TEXT]);
  };

  const silent = await running('plan');
  await silent.clock.to(177343);
  await ended(silent);

  const waited = await running('plan');
  await waited.clock.to(170000);
  waited.wait('message_lead', 300000);
  await waited.clock.to(647343);
  await ended(waited);

  const long = await running('plan');
  let at = 1000;
  for (const [i, ms] of [625, 1250, 2500, 5000, 10000, 20000, 40000, 40000, 40000, 40000].entries()) {
    await long.clock.to(at);
    await long.say({ ...notice, attempt: i + 1, retry_delay_ms: ms });
    at += ms + 1000;
  }
  assert.strictEqual(at, 210375);
  await long.clock.to(at);
  await ended(long);
});

test('through the service a real lead question holds the turn past 180 s until the reply wait ends, and the turn then answers', async () => {
  const root = mkTmpRoot('ast-');
  const home = path.join(root, 'h');
  const clock = virtualClock();
  const got = [];
  const aborts = [];
  const cli = fakeCli({
    onTurn: async (c) => {
      await clock.to(170000);
      const env = c.opts.env;
      const r = await request({ sockPath: env.CLODEX_INTENT_SOCK, payload: { cred: env.CLODEX_INTENT_CRED, tool: 'message_lead', args: { team: 'clodex', text: 'Is t7 merged?' } }, timeoutMs: 5000 });
      got.push([clock.now(), r.res]);
      cli.emit(c, TOOL_RESULT);
      cli.emit(c, { ...RESULT, result: 'The lead was asked.\n\nclaims: 1 answered' });
    },
  });
  fs.mkdirSync(path.join(root, 'rec', 'clodex', 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rec', 'clodex', 'records', 'clodex-20261201-aaaa.md'), 'id: clodex-20261201-aaaa\nscope: clodex\nnode: murmur\nwriter: clodex-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n');
  const svc = createService({
    home, catalog: RECORDED_CATALOG, bin: '/bin/claude', accountDir: path.join(root, 'none'), recordsRoot: path.join(root, 'rec'), records, readKey: () => ({ key: null }),
    ports: { local: { board: async () => [], seatTeam: (s) => (s === 'clodex-lead' ? 'clodex' : null), seatOutput: async () => [] } },
    deliverAsOperator: (_seat, _text, opts) => { opts.onWrite('injected'); return { ok: true, io: 'stream', ref: opts.ref, status: 'delivered' }; },
    resolveLead: async () => 'clodex-lead', ticketOf: async () => null, hasTeam: (t) => t === 'clodex', listTeams: () => ['clodex'], broadcast: (e) => { if (e.kind === 'error' || e.kind === 'aborted') aborts.push(e.text); if (e.kind === 'answer') got.push(e.text); },
    seatCursor: () => ({ file: '/t.jsonl', bytes: 1 }), seatState: () => 'working',
    replyOptions: { setTimer: clock.setTimer, clearTimer: clock.clearTimer, every: () => 1, stopEvery: () => {} },
    force: { enabled: true, acting: 'on' }, routerOptions: { ask: null },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'x', cmdline: () => null },
    supervisorOptions: {
      env: { PATH: '/bin', HOME: root }, spawn: cli.spawn, groupKill: cli.groupKill, isAlive: () => true, kernelStartTime: (pid) => pid,
      setTimer: clock.setTimer, clearTimer: clock.clearTimer,
      backend: createPlanBackend({ bin: '/bin/claude', home, spawnSync: () => ({ stdout: '2.1.355' }) }),
    },
  });
  try {
    const sent = svc.send({ text: '@clodex ask the lead whether t7 is merged' });
    await until(() => clock.due().includes(410000));
    assert.deepStrictEqual(clock.due(), [410000, 470000, 840000]);
    await clock.to(300000);
    assert.deepStrictEqual([aborts, got], [[], []]);
    await clock.to(410000);
    assert.strictEqual((await sent).ok, true);
    assert.deepStrictEqual([got.map((g) => (Array.isArray(g) ? [g[0], g[1].ok, g[1].status] : g)), aborts], [[[410000, true, 'delivered'], 'The lead was asked.'], []]);
  } finally { svc.dispose(); }
});
