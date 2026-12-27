'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createPool } = require('../operator-assistant-pool.js');
const { createConversation, MODEL, STRONG_MODEL } = require('../operator-assistant-chat.js');
const { createTools } = require('../operator-assistant-tools.js');
const { createProc } = require('../operator-assistant-proc.js');
const { PRICES, priceFor } = require('../wire/billing.js');
const { effectiveWindowSize } = require('../argv-merge.js');
const { createService } = require('../operator-assistant-service.js');

const NOON = Date.parse('2026-12-14T12:00:00.000Z');
const FABLE = 'claude-fable-5-2';
const SONNET = 'claude-sonnet-5-5';
const ANSWER = 'The answer.\n\nclaims: 1 answered';
const RECORD = (s) => `id: ${s}-20261201-aaaa\nscope: ${s}\nnode: murmur\nwriter: ${s}-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n`;

function fakeSupervisor() {
  const events = [];
  const handles = new Map();
  let spawns = 0;
  const make = (name, opts = {}) => {
    let inc = null;
    let want = opts.model || SONNET;
    let running = null;
    const h = {
      sets: [],
      plan: [],
      async setMessages(messages) {
        if (!inc) { spawns += 1; inc = `i${spawns}`; running = want; events.push(['spawn', name, running]); }
        h.sets.push(JSON.parse(JSON.stringify(messages)));
      },
      async turn() {
        const step = h.plan.shift() || {};
        if (step.during) await step.during();
        return { text: step.text || ANSWER, isError: false, costUsd: step.costUsd ?? 0.01, ms: 1000, usage: {}, numRequests: 1, model: step.model === undefined ? running : step.model, ...(step.unpriced ? { unpriced: step.unpriced } : {}) };
      },
      async stop() { if (inc) events.push(['stop', name]); inc = null; return true; },
      status: () => ({ proc: inc ? 'idle' : 'down', needs: null, version: '0.11.1', pid: inc ? 1000 + Number(inc.slice(1)) : null }),
      incarnation: () => inc,
      useModel: (m) => { want = m; },
      model: () => (inc ? running : want),
    };
    return h;
  };
  const worker = make('worker');
  return {
    events,
    procs: { worker },
    member: (name, opts) => { if (!handles.has(name)) handles.set(name, make(name, opts)); return handles.get(name); },
    handle: (name) => handles.get(name) || (name === 'worker' ? worker : null),
  };
}

function scopes(names) {
  const root = mkTmpRoot('amt-rec-');
  for (const s of names) {
    fs.mkdirSync(path.join(root, s, 'records'), { recursive: true });
    fs.writeFileSync(path.join(root, s, 'records', `${s}-20261201-aaaa.md`), RECORD(s));
  }
  return root;
}

function rig({ models = () => ({ operator: FABLE, other: SONNET }) } = {}) {
  const home = mkTmpRoot('amt-');
  const clock = { t: NOON };
  const sup = fakeSupervisor();
  const pool = createPool({ supervisor: sup, home, now: () => clock.t });
  const entries = [];
  let queued = false;
  const events = {
    take: (thread) => (queued ? { member: thread, upTo: 1, text: '=== events\n- t7 escalated\n', unread: null } : null),
    commit: () => { queued = false; },
  };
  const holdsCalled = [];
  const box = {};
  const conv = createConversation({
    home, recordsRoot: scopes(['a']), records, supervisor: sup, pool, coreText: () => '# core\n', tools: true, events, models,
    now: () => new Date(clock.t), onEntry: (e) => entries.push(e),
  });
  box.tools = createTools({
    ports: { local: {} }, jobOf: conv.jobOf, now: () => 1000,
    consult: ({ proc, args }) => conv.consult(proc, args), holds: async () => { holdsCalled.push(1); return { ok: true, reply: 'none' }; },
  });
  const ledger = () => fs.readdirSync(path.join(home, 'cost')).flatMap((f) => fs.readFileSync(path.join(home, 'cost', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l))).filter((l) => l.kind === 'turn');
  return { home, clock, sup, pool, conv, entries, queue: () => { queued = true; }, tools: box.tools, holdsCalled, ledger };
}

test('the operator\'s turns ask the operator model and a late reply or a scheduled check the other; the member restarts on each switch and keeps one thread, its history set whole on the new process', async () => {
  const { home, sup, conv, queue, ledger } = rig();
  await conv.handle('@a one');
  await conv.followUp({ thread: 'a', text: '[host] the lead answered', op: 'op-1' });
  await conv.handle('@a two');
  queue();
  await conv.review({ thread: 'a' });
  assert.deepStrictEqual(sup.events, [
    ['spawn', '@a', FABLE], ['stop', '@a'], ['spawn', '@a', SONNET], ['stop', '@a'], ['spawn', '@a', FABLE], ['stop', '@a'], ['spawn', '@a', SONNET],
  ]);
  const sets = sup.handle('@a').sets;
  assert.deepStrictEqual(sets.map((s) => s.length), [0, 2, 4, 6]);
  assert.deepStrictEqual(sets[1], [{ role: 'user', content: '[operator] @a one' }, { role: 'assistant', content: ANSWER }]);
  assert.deepStrictEqual(sets[2].slice(0, 2), sets[1]);
  assert.deepStrictEqual(sets[3].slice(0, 4), sets[2]);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'topics')).filter((f) => f.endsWith('.json')), ['a.json']);
  assert.deepStrictEqual(ledger().map((l) => [l.tag.kind, l.model]), [['operator', FABLE], ['followup', SONNET], ['operator', FABLE], ['review', SONNET]]);
});

test('with no model setting the members keep the one model they were made with and never restart for it', async () => {
  const { sup, conv, queue } = rig({ models: null });
  await conv.handle('@a one');
  queue();
  await conv.review({ thread: 'a' });
  assert.deepStrictEqual(sup.events, [['spawn', '@a', SONNET]]);
});

test('a consult front makes runs on the operator model; its worker\'s holds read is refused and that refusal is on front\'s answer entry, flagged with the consulted scope', async () => {
  const { sup, conv, entries, tools, holdsCalled, ledger } = rig({ models: () => ({ operator: 'claude-opus-5-5', other: SONNET }) });
  const worker = sup.procs.worker;
  let reply = null;
  worker.plan.push({ during: async () => { reply = await tools.handle(conv.proc('worker', worker.incarnation()), { tool: 'holds', args: {} }); } });
  sup.member('@front', {}).plan.push({ during: async () => { await tools.handle(conv.proc('@front', sup.handle('@front').incarnation()), { tool: 'consult', args: { scope: 'a', question: 'what waits on him?' } }); } });
  await conv.handle('@front what waits on me?');
  assert.deepStrictEqual(reply, { ok: false, status: 'not in mandate', error: 'holds refused (not in mandate): the tool is not in this job\'s mandate. The data was NOT read.' });
  assert.deepStrictEqual(holdsCalled, []);
  assert.deepStrictEqual(sup.events, [['spawn', '@front', 'claude-opus-5-5'], ['spawn', 'worker', 'claude-opus-5-5']]);
  const answer = entries.find((e) => e.kind === 'answer');
  assert.ok(answer, 'ENTER: front answered');
  assert.deepStrictEqual(answer.tools.map((t) => [t.tool, t.ok, t.consult || null]), [['consult', true, null], ['holds', false, 'a']]);
  assert.deepStrictEqual(ledger().map((l) => [l.topic, l.tag.kind, l.model]), [['a', 'consult', 'claude-opus-5-5'], ['front', 'operator', 'claude-opus-5-5']]);
});

test('a ledger row names the model the stream says answered and keeps the cost clodent reported for it, not the configured model; an unpriced model leaves the cost unknown', async () => {
  const { sup, conv, ledger } = rig({ models: () => ({ operator: SONNET, other: SONNET }) });
  const a = sup.member('@a', {});
  a.plan.push({ model: FABLE, costUsd: 1.836503 }, { model: 'claude-new-9', unpriced: ['claude-new-9'], costUsd: 0 });
  await conv.handle('@a one');
  await conv.handle('@a two');
  assert.deepStrictEqual(sup.events, [['spawn', '@a', SONNET]]);
  assert.deepStrictEqual(ledger().map((l) => [l.model, l.usd, l.cost || null]), [[FABLE, 1.836503, null], ['claude-new-9', null, 'unknown']]);
});

test('the proc reports the model named on the stream\'s own messages, over the one it was started with', async () => {
  const lines = [
    { type: 'assistant', message: { role: 'assistant', model: FABLE, content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 451, cache_read_input_tokens: 121234, cache_creation_input_tokens: 103333, output_tokens: 3883 } } },
    { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 1.836503, result: 'hi', stop_reason: 'end_turn', usage: { input_tokens: 451 } },
  ];
  const spawn = () => {
    const c = new EventEmitter();
    c.pid = 4243;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    const emit = (o) => c.stdout.write(`${JSON.stringify(o)}\n`);
    c.stdin = new Writable({ write(chunk, enc, cb) { if (JSON.parse(chunk.toString()).type === 'user') lines.forEach(emit); cb(); }, final(cb) { setImmediate(() => c.emit('exit', 0, null)); cb(); } });
    c.kill = () => setImmediate(() => c.emit('exit', null, 'SIGTERM'));
    setImmediate(() => emit({ type: 'system', subtype: 'init', model: SONNET, tools: [], instruction_files: [], clodent_version: '0.11.3' }));
    return c;
  };
  const proc = createProc({ bin: '/fake/clodent', env: {}, workDir: '/tmp', coreFile: '/fake/core.md', settingsFile: '/fake/s.json', model: SONNET, effort: 'low', budgetUsd: 1, spawn, killGroup: () => true, randomId: () => 'id' });
  await proc.start();
  try {
    const r = await proc.turn('[operator] q', 'ctx');
    assert.deepStrictEqual([r.model, r.costUsd], [FABLE, 1.836503]);
  } finally { proc.kill(); }
});

const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const KEY = 'sk-ant-api03-FAKE-tier-key-1a2b3c';

function world() {
  const root = mkTmpRoot('amt-svc-');
  const home = path.join(root, 'h');
  const accountDir = path.join(root, 'acct');
  const recordsRoot = scopes(['clodex']);
  fs.mkdirSync(accountDir, { recursive: true });
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'off' }));
  const bin = path.join(root, 'clodent');
  fs.copyFileSync(FAKE, bin);
  fs.chmodSync(bin, 0o755);
  const tools = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'host', 'activity', 'cost', 'releases', 'brief', 'notes', 'request_status', 'message_lead', 'holds', 'answer_permission', 'consult', 'hand_over', 'propose_assignment'].map((n) => `mcp__clodex__${n}`);
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify({ tools, version: '0.11.3' }));
  const versions = [];
  const warned = [];
  const deps = (readVersion) => ({
    home, accountDir, bin, recordsRoot, records,
    ports: { local: { board: async () => [], seatTeam: () => null } },
    deliverAsOperator: () => ({ ok: false, status: 'refused' }), resolveLead: async () => null, ticketOf: async () => null, hasTeam: (t) => t === 'clodex',
    supervisorOptions: { env: { PATH: process.env.PATH } },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'utc:start-111', cmdline: () => null },
    readClodentVersion: (b) => { versions.push(b); return readVersion(); },
    log: { warn: (mod, msg) => warned.push(msg), info: () => {}, error: () => {} },
  });
  const spawnModels = () => fs.readFileSync(path.join(home, 'clodent-home', 'fake-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.spawn && !l.router).map((l) => l.spawn[l.spawn.indexOf('--model') + 1]);
  return { home, bin, deps, versions, warned, spawnModels };
}

test('below clodent 0.11.1 the operator\'s turns stay on the other model and the state says so once, with no warning per turn; a changed binary is read again and lifts it', async () => {
  const w = world();
  fs.writeFileSync(path.join(w.home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'off', operatorModel: STRONG_MODEL }));
  let found = '0.11.0';
  const svc = createService(w.deps(() => ({ version: found, ok: true })));
  try {
    assert.deepStrictEqual(svc.state().models, { operator: MODEL, other: MODEL, clodent: '0.11.0', note: 'the stronger model needs a newer clodent (0.11.1 or later; found 0.11.0)' });
    assert.strictEqual((await svc.send({ text: '@clodex one' })).ok, true);
    assert.strictEqual((await svc.send({ text: '@clodex two' })).ok, true);
    assert.deepStrictEqual(w.spawnModels(), [MODEL]);
    assert.deepStrictEqual(w.versions, [w.bin]);
    assert.strictEqual(w.warned.filter((m) => m.startsWith('the stronger model needs a newer clodent')).length, 1);
    found = '0.11.1';
    fs.utimesSync(w.bin, new Date(NOON), new Date(NOON + 60000));
    assert.strictEqual((await svc.send({ text: '@clodex three' })).ok, true);
    assert.deepStrictEqual(w.versions, [w.bin, w.bin]);
    assert.deepStrictEqual(w.spawnModels(), [MODEL, STRONG_MODEL]);
    assert.deepStrictEqual(svc.state().models, { operator: STRONG_MODEL, other: MODEL, clodent: '0.11.1' });
  } finally {
    svc.dispose();
  }
});

test('a home without operatorModel answers the operator on the lighter model, below the clodent gate too, with no gate note', async () => {
  const w = world();
  const svc = createService(w.deps(() => ({ version: '0.11.0', ok: true })));
  try {
    assert.deepStrictEqual(svc.state().models, { operator: 'claude-sonnet-5-6', other: 'claude-sonnet-5-6', clodent: '0.11.0' });
    assert.strictEqual((await svc.send({ text: '@clodex one' })).ok, true);
    assert.deepStrictEqual(w.spawnModels(), ['claude-sonnet-5-6']);
  } finally {
    svc.dispose();
  }
});

test('a fresh home with no config file reports the lighter model for the operator', () => {
  const w = world();
  fs.rmSync(path.join(w.home, 'config.json'));
  const svc = createService(w.deps(() => ({ version: '0.11.1', ok: true })));
  try {
    assert.deepStrictEqual([svc.state().models.operator, svc.state().models.other], ['claude-sonnet-5-6', 'claude-sonnet-5-6']);
  } finally {
    svc.dispose();
  }
});

test('an explicit operatorModel in config.json survives and answers the operator', async () => {
  const w = world();
  fs.writeFileSync(path.join(w.home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'off', operatorModel: 'claude-fable-5-2' }));
  const svc = createService(w.deps(() => ({ version: '0.11.1', ok: true })));
  try {
    assert.deepStrictEqual(svc.state().models, { operator: 'claude-fable-5-2', other: 'claude-sonnet-5-6', clodent: '0.11.1' });
    assert.strictEqual((await svc.send({ text: '@clodex one' })).ok, true);
    assert.deepStrictEqual(w.spawnModels(), ['claude-fable-5-2']);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(w.home, 'config.json'), 'utf8')).operatorModel, 'claude-fable-5-2');
  } finally {
    svc.dispose();
  }
});

test('the phone and web surfaces have no path to operatorModel: remote.js and the phone page never name it or setConfig, and web-host builds no Assistant channels', () => {
  const root = path.join(__dirname, '..');
  for (const f of ['remote.js', path.join('renderer', 'remote.html')]) assert.deepStrictEqual([f, /operatorModel|setConfig/.test(fs.readFileSync(path.join(root, f), 'utf8'))], [f, false]);
  assert.ok(fs.readFileSync(path.join(root, 'web-host.js'), 'utf8').includes('enableOpAssistant: false'));
});

test('both models are settings: setConfig takes a model id for each and the next operator turn runs on it; anything else is refused', async () => {
  const w = world();
  const svc = createService(w.deps(() => ({ version: '0.11.1', ok: true })));
  try {
    assert.deepStrictEqual(svc.state().models, { operator: 'claude-sonnet-5-6', other: 'claude-sonnet-5-6', clodent: '0.11.1' });
    assert.deepStrictEqual(await svc.setConfig({ operatorModel: 'Not A Model' }), { ok: false, problems: ['operatorModel must be a model id'] });
    assert.deepStrictEqual(await svc.setConfig({ model: 7 }), { ok: false, problems: ['model must be a model id'] });
    assert.deepStrictEqual(await svc.setConfig({ operatorModel: 'claude-opus-5-5', model: 'claude-haiku-5-5' }), { ok: true, problems: [] });
    const onDisk = JSON.parse(fs.readFileSync(path.join(w.home, 'config.json'), 'utf8'));
    assert.deepStrictEqual([onDisk.operatorModel, onDisk.model], ['claude-opus-5-5', 'claude-haiku-5-5']);
    assert.strictEqual((await svc.send({ text: '@clodex one' })).ok, true);
    assert.deepStrictEqual(w.spawnModels(), ['claude-opus-5-5']);
    assert.deepStrictEqual(svc.state().models, { operator: 'claude-opus-5-5', other: 'claude-haiku-5-5', clodent: '0.11.1' });
  } finally {
    svc.dispose();
  }
});

for (const row of [
  { key: 'model', models: { operator: 'claude-sonnet-5-5', other: 'claude-sonnet-5-5', clodent: '0.11.0' } },
  { key: 'operatorModel', models: { operator: 'claude-sonnet-5-5', other: 'claude-sonnet-5-6', clodent: '0.11.0' } },
]) {
  test(`a saved ${row.key} of the former default still answers the operator, below the stronger model's clodent gate too, and stays in the file as written`, async () => {
    const w = world();
    const file = path.join(w.home, 'config.json');
    const saved = JSON.stringify({ v: 1, enabled: true, acting: 'off', [row.key]: 'claude-sonnet-5-5' });
    fs.writeFileSync(file, saved);
    const svc = createService(w.deps(() => ({ version: '0.11.0', ok: true })));
    try {
      assert.strictEqual((await svc.send({ text: '@clodex one' })).ok, true);
      assert.deepStrictEqual(w.spawnModels(), ['claude-sonnet-5-5']);
      assert.deepStrictEqual(svc.state().models, row.models);
      assert.strictEqual(fs.readFileSync(file, 'utf8'), saved);
    } finally {
      svc.dispose();
    }
  });
}

test('the default model has a price row and a context window of its own', () => {
  assert.strictEqual(MODEL, 'claude-sonnet-5-6');
  assert.ok(Object.prototype.hasOwnProperty.call(PRICES, MODEL));
  assert.deepStrictEqual({ ...priceFor(MODEL) }, { in: 2, out: 10, cache_write_5m: 2.5, cache_write_1h: 4, cache_read: 0.1 });
  assert.strictEqual(effectiveWindowSize(MODEL, 200000), 1000000);
});
