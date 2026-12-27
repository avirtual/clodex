'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createService } = require('../operator-assistant-service.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { createChannel } = require('../operator-assistant-channel.js');
const { createPlanBackend, createHealth } = require('../operator-assistant-backend-plan.js');
const { envFor } = require('../operator-assistant-proc-claude.js');

const CLODENT = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const CLAUDE = path.join(__dirname, 'fixtures', 'assistant-fake-claude');
const FAULTS = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'stream-claude-plan', 'e10-faults.json'), 'utf8'));
const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const RECORD = 'id: clodex-20261201-aaaa\nscope: clodex\nnode: murmur\nwriter: clodex-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n';
const LOGIN = 'The Assistant needs a Claude login: run `claude` in a terminal and sign in, then send your message again.';
const TOOLS = require('../resources/operator-assistant/tools.json').map((r) => `mcp__clodex__${r.name}`);
const DESKTOP = { desktop: true };
const OK = { ok: true, problems: [] };

function world({ config = {}, claude = {}, clodent = {} } = {}) {
  const root = mkTmpRoot('abs-');
  const home = path.join(root, 'h');
  const accountDir = path.join(root, 'acct');
  const recordsRoot = path.join(root, 'rec');
  fs.mkdirSync(path.join(recordsRoot, 'clodex', 'records'), { recursive: true });
  fs.writeFileSync(path.join(recordsRoot, 'clodex', 'records', 'clodex-20261201-aaaa.md'), RECORD);
  fs.mkdirSync(accountDir);
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'made-up-key' } }));
  for (const d of ['clodent-home', 'claude-home']) fs.mkdirSync(path.join(home, d), { recursive: true });
  const fakes = { claude: path.join(home, 'claude-home', 'fake.json'), clodent: path.join(home, 'clodent-home', 'fake.json') };
  const fake = (o) => fs.writeFileSync(fakes.claude, JSON.stringify(o));
  fake(claude);
  fs.writeFileSync(fakes.clodent, JSON.stringify({ version: '0.11.3', router: ['{}'], tools: TOOLS, ...clodent }));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'dry', ...config }));
  const broadcasts = [];
  const built = [];
  const timed = [];
  const versions = [];
  const signals = [];
  const deps = (over = {}) => ({
    home, accountDir, bin: CLODENT, claudeBin: CLAUDE, recordsRoot, records, now: () => new Date(NOW),
    ports: { local: { board: async () => [], seatTeam: () => null } },
    deliverAsOperator: () => { throw new Error('nothing may be delivered'); }, resolveLead: async () => null, ticketOf: async () => null, hasTeam: (t) => t === 'clodex', listTeams: () => ['clodex'],
    broadcast: (e) => broadcasts.push(e), membersChanged: () => signals.push(1),
    createSupervisor: (o) => { const sup = createSupervisor(o); built.push({ keys: Object.keys(o).sort(), bin: o.bin, sup }); return sup; },
    readClodentVersion: (bin) => { versions.push(bin); return { version: '0.11.3' }; },
    timers: { setTimeout: (_fn, ms) => { timed.push(ms / 60000); return timed.length; }, clearTimeout: () => {} },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'x', cmdline: () => null },
    supervisorOptions: { env: { PATH: process.env.PATH, HOME: root, ANTHROPIC_API_KEY: 'from-the-host', CLAUDE_CODE_OAUTH_TOKEN: 't' } },
    routerOptions: { ask: null },
    ...over,
  });
  const logOf = (dir) => { try { return fs.readFileSync(path.join(home, dir, 'fake-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  const starts = () => ({ clodent: logOf('clodent-home').filter((l) => l.spawn).length, claude: logOf('claude-home').filter((l) => l.spawn).length });
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  return { root, home, deps, fake, broadcasts, built, timed, versions, signals, logOf, starts, onDisk };
}

const answers = (w) => w.broadcasts.filter((e) => e.kind === 'answer' || e.kind === 'error').map((e) => [e.kind, e.text]);

test('with no backend key the service runs as before: clodent, its checks timed, and nothing about a plan handed to the supervisor', async () => {
  const w = world();
  const svc = createService(w.deps());
  try {
    assert.deepStrictEqual(w.built.map((b) => [b.keys, b.bin]), [[
      ['accountDir', 'bin', 'channelEnv', 'coreFile', 'effort', 'env', 'home', 'log', 'model', 'openRelay', 'procs', 'proxyBase', 'storeLog'], CLODENT,
    ]]);
    assert.deepStrictEqual(svc.state().backend, { id: 'api' });
    assert.strictEqual(w.timed[0], 30);
    assert.strictEqual((await svc.send({ text: '@clodex one' })).ok, true);
    assert.deepStrictEqual(w.starts(), { clodent: 1, claude: 0 });
    assert.ok(!('backend' in w.onDisk()));
  } finally { svc.dispose(); }
});

test('an unknown backend in the config file is the api account', () => {
  const w = world({ config: { backend: 'other' } });
  const svc = createService(w.deps());
  try { assert.deepStrictEqual([svc.state().backend, w.built[0].bin], [{ id: 'api' }, CLODENT]); } finally { svc.dispose(); }
});

test('setConfig takes api or plan from the desktop only; the next turn runs on the other CLI and back again, with no key given to claude', async () => {
  const w = world();
  const svc = createService(w.deps());
  try {
    await svc.send({ text: '@clodex one' });
    const refused = { ok: false, code: 'refused', detail: 'the account the Assistant runs on is chosen only by the operator, at the desktop' };
    assert.deepStrictEqual(await svc.setConfig({ backend: 'plan' }), refused);
    assert.deepStrictEqual(await svc.setConfig({ acting: 'dry', backend: 'plan' }, { desktop: 1 }), refused);
    assert.deepStrictEqual(await svc.setConfig({ backend: 'max' }, DESKTOP), { ok: false, problems: ['backend must be one of api, plan'] });
    assert.deepStrictEqual([svc.state().backend, w.built.length, 'backend' in w.onDisk()], [{ id: 'api' }, 1, false]);

    assert.deepStrictEqual(await svc.setConfig({ backend: 'plan' }, DESKTOP), OK);
    assert.strictEqual(w.onDisk().backend, 'plan');
    assert.ok(w.signals.length > 0, 'the console is told to read the state again');
    assert.deepStrictEqual(svc.state().backend, { id: 'plan', checks: 'off', failed: null, credits: null });
    assert.deepStrictEqual(svc.state().needs, null);
    await svc.send({ text: '@clodex two' });
    assert.strictEqual(w.starts().clodent, 1);
    const spawned = w.logOf('claude-home').filter((l) => l.spawn);
    assert.ok(spawned.length >= 1, 'ENTER: claude was started');
    for (const s of spawned) assert.deepStrictEqual(s.keys, []);

    const n = w.built.length;
    assert.deepStrictEqual(await svc.setConfig({ backend: 'plan' }, DESKTOP), OK);
    assert.strictEqual(w.built.length, n, 'the same value again restarts nothing');

    assert.deepStrictEqual(await svc.setConfig({ backend: 'api' }, DESKTOP), OK);
    await svc.send({ text: '@clodex three' });
    assert.strictEqual(w.starts().clodent, 2);
    assert.deepStrictEqual(answers(w), [['answer', 'The answer.'], ['answer', 'The answer.'], ['answer', 'The answer.']]);
  } finally { svc.dispose(); }
});

test('on the plan no scheduled check is timed or run, the router is not started, clodent is never asked its version, and the state says checks are off', async () => {
  const minutes = (backend, over) => {
    const w = world({ config: { backend, rebuildAtHour: 3 } });
    const svc = createService(w.deps(over));
    const st = svc.state();
    svc.dispose();
    return [w.timed.filter((m) => m === 30).length, w.versions.length, st.backend.checks];
  };
  assert.deepStrictEqual(minutes('api'), [1, 1, undefined]);
  assert.deepStrictEqual(minutes('plan'), [0, 0, 'off']);

  const routed = async (backend) => {
    const w = world({ config: { backend } });
    const svc = createService(w.deps({ routerOptions: { ask: async () => { w.asked = true; return { text: '{}' }; } } }));
    try {
      await new Promise((r) => setImmediate(r));
      const router = w.built[0].sup.handle('router') !== null;
      const reviewed = await svc.review();
      await svc.send({ text: 'which one is it' });
      return [router, w.asked === true, reviewed];
    } finally { svc.dispose(); }
  };
  assert.deepStrictEqual(await routed('api'), [true, true, { ok: true, reviewed: [] }]);
  assert.deepStrictEqual(await routed('plan'), [false, false, { ok: false, code: 'refused', detail: 'scheduled checks are off on the Claude plan' }]);
});

test('a check already due when the backend moves to the plan is not run', async () => {
  const w = world();
  let fire = null;
  let onEvent = null;
  const svc = createService(w.deps({
    onTicketEvent: (fn) => { onEvent = fn; return () => {}; },
    timers: { setTimeout: (fn, ms) => { if (ms === 30 * 60000) fire = fn; return 1; }, clearTimeout: () => {} },
  }));
  try {
    const due = fire;
    await svc.setConfig({ backend: 'plan' }, DESKTOP);
    onEvent({ root: '/r', team: 'clodex', ticket: 't1', kind: 'done', by: 'x', at: NOW });
    assert.ok(Object.values(svc.state().events).some((c) => c.undelivered > 0), 'ENTER: an event waits for a check');
    await due();
    assert.deepStrictEqual([w.starts(), svc.state().reviews], [{ clodent: 0, claude: 0 }, {}]);
  } finally { svc.dispose(); }
});

test('the stronger model, held back by an old clodent on the API account, is used on the plan', async () => {
  const w = world({ config: { operatorModel: 'claude-fable-5-2' } });
  const svc = createService(w.deps({ readClodentVersion: () => ({ version: '0.1.0' }) }));
  try {
    assert.strictEqual(svc.state().models.operator, 'claude-sonnet-5-6');
    await svc.setConfig({ backend: 'plan' }, DESKTOP);
    assert.deepStrictEqual(svc.state().models, { operator: 'claude-fable-5-2', other: 'claude-sonnet-5-6', clodent: null });
    await svc.send({ text: '@clodex one' });
    const [first] = w.logOf('claude-home').filter((l) => l.spawn);
    assert.strictEqual(first.spawn[first.spawn.indexOf('--model') + 1], 'claude-fable-5-2');
  } finally { svc.dispose(); }
});

const limitText = () => {
  const d = new Date(1797937474000);
  return `Your Claude plan's 5-hour limit is reached. It resets ${d.toDateString() === new Date().toDateString() ? '' : 'on Tue 22 Dec '}at ${d.toTimeString().slice(0, 5)}.`;
};
const STOPS = [
  ['limit', { answers: [FAULTS['429-plan']] }, () => ({ cause: 'limit', text: limitText(), resetsAt: new Date(1797937474000).toISOString() })],
  ['login', { answers: [FAULTS['401']] }, () => ({ cause: 'login', text: LOGIN })],
  ['key-source', { apiKeySource: 'ANTHROPIC_API_KEY' }, () => ({ cause: 'key-source', text: 'The Assistant refused to run, because the Claude CLI would not use your Claude plan (key source: ANTHROPIC_API_KEY).' })],
  ['containment', { extraTools: ['mcp__extra__surprise'] }, () => ({ cause: 'containment', text: 'The Assistant refused to run, because the Claude CLI started with a tool setup it does not allow (unexpected tools: mcp__extra__surprise).' })],
];
for (const [name, claude, want] of STOPS) {
  test(`${name}: the Assistant stops with the cause in the state, never starts clodent, and runs on the API account only after the switch`, async () => {
    const w = world({ config: { backend: 'plan' }, claude });
    const svc = createService(w.deps());
    try {
      assert.strictEqual(svc.state().backend.failed, null);
      await svc.send({ text: '@clodex one' });
      const st = svc.state();
      const failed = { ...want(), at: '2026-12-22T10:00:00.000Z', switchTo: 'api' };
      assert.deepStrictEqual(st.backend, { id: 'plan', checks: 'off', failed, credits: null });
      assert.strictEqual(st.needs, name);
      assert.deepStrictEqual(answers(w), [['error', failed.text]]);
      await svc.send({ text: '@clodex two' });
      assert.deepStrictEqual([w.starts().clodent, w.onDisk().backend], [0, 'plan']);

      assert.deepStrictEqual(await svc.setConfig({ backend: st.backend.failed.switchTo }, DESKTOP), OK);
      assert.deepStrictEqual([svc.state().backend, svc.state().needs], [{ id: 'api' }, null]);
      await svc.send({ text: '@clodex three' });
      assert.deepStrictEqual([w.starts().clodent, answers(w).pop()], [1, ['answer', 'The answer.']]);
    } finally { svc.dispose(); }
  });
}

test('the preflight runs when the service starts: a missing or old claude is in the state before any message, and starts no process', () => {
  const old = world({ config: { backend: 'plan' }, claude: { version: '2.1.354' } });
  const gone = world({ config: { backend: 'plan' } });
  const failedOf = (w, over) => {
    const svc = createService(w.deps(over));
    try { const { cause, text } = svc.state().backend.failed; return [cause, text, w.starts().claude]; } finally { svc.dispose(); }
  };
  assert.deepStrictEqual(failedOf(old), ['claude-version', `claude 2.1.354 at ${CLAUDE} is too old: the assistant needs 2.1.355 or newer.`, 0]);
  assert.deepStrictEqual(failedOf(gone, { claudeBin: '/nonexistent/claude' }), ['claude', 'claude not found: /nonexistent/claude', 0]);
});

test('a stop is cleared by the next answered turn of the operator, and an ordinary error is no stop', async () => {
  const w = world({ config: { backend: 'plan' }, claude: { answers: [FAULTS['401'], {}, FAULTS['529']] } });
  const svc = createService(w.deps());
  const seen = [];
  try {
    for (const q of ['one', 'two', 'three']) {
      await svc.send({ text: `@clodex ${q}` });
      const { failed } = svc.state().backend;
      seen.push([failed && failed.cause, svc.state().needs]);
    }
    assert.deepStrictEqual(seen, [['login', 'login'], [null, null], [null, null]]);
    assert.deepStrictEqual(answers(w).map((a) => a[0]), ['error', 'answer', 'error']);
  } finally { svc.dispose(); }
});

test('a turn on usage credits is answered and marked in the state until a turn inside the plan', async () => {
  const event = (isUsingOverage) => ({ events: [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', isUsingOverage } }] });
  const w = world({ config: { backend: 'plan' }, claude: { answers: [event(true), event(false)] } });
  const svc = createService(w.deps());
  try {
    await svc.send({ text: '@clodex one' });
    assert.deepStrictEqual(svc.state().backend, { id: 'plan', checks: 'off', failed: null, credits: { at: '2026-12-22T10:00:00.000Z' } });
    await svc.send({ text: '@clodex two' });
    assert.deepStrictEqual(svc.state().backend, { id: 'plan', checks: 'off', failed: null, credits: null });
    assert.deepStrictEqual(answers(w), [['answer', 'The answer.'], ['answer', 'The answer.']]);
  } finally { svc.dispose(); }
});

test('a turn on each basis is booked, answered and totalled on its own basis, and /cost and the state never add them up', async () => {
  const onCredits = { events: [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', isUsingOverage: true } }], result: { total_cost_usd: 0.25 } };
  const w = world({ config: { backend: 'plan' }, claude: { answers: [{ result: { total_cost_usd: 0.5 } }, onCredits] } });
  const day = '2026-12-22';
  fs.mkdirSync(path.join(w.home, 'cost'));
  fs.writeFileSync(path.join(w.home, 'cost', '2026-11.jsonl'), `${JSON.stringify({ at: '2026-11-30T10:00:00.000Z', day: '2026-11-30', id: 'old', kind: 'turn', topic: 'clodex', usd: 3 })}\n`);
  const svc = createService(w.deps());
  try {
    await svc.send({ text: '@clodex one' });
    await svc.send({ text: '@clodex two' });
    await svc.setConfig({ backend: 'api' }, DESKTOP);
    await svc.send({ text: '@clodex three' });
    const rows = fs.readFileSync(path.join(w.home, 'cost', '2026-12.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const billed = rows[5].usd;
    assert.ok(billed > 0, 'ENTER: the clodent turn has a cost');
    assert.deepStrictEqual(rows.map((r) => [r.kind, r.basis, r.usd]), [
      ['dispatch', 'plan', undefined], ['turn', 'plan', 0.5], ['dispatch', 'plan', undefined], ['turn', 'plan-credits', 0.25], ['dispatch', 'api', undefined], ['turn', 'api', billed],
    ]);
    assert.deepStrictEqual(w.broadcasts.filter((e) => e.kind === 'answer').map((e) => [e.basis, e.usd]), [['plan', 0.5], ['plan-credits', 0.25], [undefined, billed]]);
    const own = (usd) => ({ usd, turns: 1, unsettled: 0, unsettledUsd: 0, monthUsd: usd });
    assert.deepStrictEqual(svc.state().spend, {
      day, ...own(billed), allUsd: 3 + billed,
      estimates: [{ basis: 'plan', ...own(0.5), allUsd: 0.5 }, { basis: 'plan-credits', ...own(0.25), allUsd: 0.25 }],
    });
    await svc.send({ text: '/cost' });
    const usd = (x) => `${x.toFixed(4)} USD`;
    assert.strictEqual(w.broadcasts.filter((e) => e.kind === 'command').at(-1).text,
      `Billed to the API account: Today ${usd(billed)} (1 turn). All time ${usd(3 + billed)}. Subscription plan, estimated at list price: Today ≈ 0.5000 USD (1 turn). All time ≈ 0.5000 USD. Usage credits, estimated at list price: Today ≈ 0.2500 USD (1 turn). All time ≈ 0.2500 USD. Spend is tracked, not limited.`);
  } finally { svc.dispose(); }
});

test('a prompt file inside app.asar is copied to the Assistant home for either CLI at every start, and no launch line names the archive', async () => {
  for (const backendName of ['plan', 'api']) {
    const w = world({ clodent: { tools: [] } });
    const packed = path.join(w.root, 'Clodex.app', 'Contents', 'Resources', 'app.asar', 'resources', 'operator-assistant');
    fs.mkdirSync(packed, { recursive: true });
    for (const f of ['core.md', 'router.md']) fs.writeFileSync(path.join(packed, f), `one ${f}`);
    const backend = backendName === 'plan' ? { backend: createPlanBackend({ bin: CLAUDE, home: w.home }) } : {};
    const sup = createSupervisor({
      home: w.home, accountDir: path.join(w.root, 'acct'), bin: backendName === 'plan' ? CLAUDE : CLODENT, model: 'm', effort: 'medium', procs: ['worker'],
      coreFile: path.join(packed, 'core.md'), env: { PATH: process.env.PATH, HOME: w.root }, hostPid: process.pid, ...backend,
    });
    try {
      const router = sup.member('router', { coreFile: path.join(packed, 'router.md'), workDir: path.join(w.home, 'router', 'work'), idleMs: 0 });
      const launched = () => w.logOf(backendName === 'plan' ? 'claude-home' : 'clodent-home').filter((l) => l.spawn).map((l) => l.spawn);
      const prompts = () => launched().map((a) => a[a.indexOf('--system-prompt-file') + 1]);
      const copy = (f) => path.join(w.home, 'prompts', f);
      await sup.procs.worker.ensure();
      await router.ensure();
      assert.deepStrictEqual(prompts(), [copy('core.md'), copy('router.md')], backendName);
      assert.deepStrictEqual(launched().flat().filter((a) => a.includes('.asar')), []);
      assert.deepStrictEqual(['core.md', 'router.md'].map((f) => [fs.readFileSync(copy(f), 'utf8'), fs.statSync(copy(f)).mode & 0o777]), [['one core.md', 0o600], ['one router.md', 0o600]]);
      await sup.procs.worker.stop();
      fs.writeFileSync(path.join(packed, 'core.md'), 'two');
      await sup.procs.worker.ensure();
      assert.deepStrictEqual([launched().length, fs.readFileSync(copy('core.md'), 'utf8')], [3, 'two'], 'an updated app is read at the next start');
    } finally { sup.dispose(); }
  }
});

test('a failed turn on usage credits is named by its own error, not as the limit: a busy server is no stop, an ended login is one', async () => {
  const onCredits = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', isUsingOverage: true } };
  const failing = (k) => ({ ...FAULTS[k], events: [onCredits, ...FAULTS[k].events] });
  const w = world({ config: { backend: 'plan' }, claude: { answers: [{ events: [onCredits] }, failing('529'), failing('401')] } });
  const svc = createService(w.deps());
  try {
    await svc.send({ text: '@clodex one' });
    await svc.send({ text: '@clodex two' });
    assert.deepStrictEqual([svc.state().backend, svc.state().needs], [{ id: 'plan', checks: 'off', failed: null, credits: { at: '2026-12-22T10:00:00.000Z' } }, null]);
    await svc.send({ text: '@clodex three' });
    assert.deepStrictEqual(svc.state().backend.failed, { cause: 'login', text: LOGIN, at: '2026-12-22T10:00:00.000Z', switchTo: 'api' });
    assert.deepStrictEqual(answers(w), [['answer', 'The answer.'], ['error', 'Claude is busy; try again in a minute.'], ['error', LOGIN]]);
  } finally { svc.dispose(); }
});

test('a later limit in the same words replaces the reset time the state holds', () => {
  const health = createHealth({ now: () => NOW });
  for (const resetsAt of [1797937474, 1797955474]) health.fail({ cause: 'limit', text: 'x', resetsAt });
  assert.strictEqual(health.state().failed.resetsAt, new Date(1797955474000).toISOString());
});

test('an answer to a turn that began before a stop does not clear the stop, and a change is told once', () => {
  const health = createHealth({ now: () => NOW });
  let told = 0;
  health.watch(() => { told += 1; });
  const before = health.mark();
  health.fail({ cause: 'limit', text: 'x' });
  health.fail({ cause: 'limit', text: 'x' });
  health.noteTurn({ isError: false }, before);
  assert.deepStrictEqual([health.state().failed.cause, told], ['limit', 1]);
  health.noteTurn({ isError: false }, health.mark());
  assert.deepStrictEqual([health.state(), told], [{ failed: null, credits: null }, 2]);
});

test('an API key variable in the environment built for claude refuses the start, at the preflight and at the launch', async () => {
  const text = 'The Assistant refused to run, because the environment for the Claude CLI holds an API key variable (ANTHROPIC_API_KEY).';
  const make = (when) => {
    const ran = [];
    const home = path.join(mkTmpRoot('abs-key-'), 'h');
    const backend = createPlanBackend({
      bin: '/bin/claude', home, now: () => NOW, spawnSync: () => { ran.push('version'); return { stdout: '2.1.355' }; },
      envOf: (o) => ({ ...envFor(o), ...(when(o) ? { ANTHROPIC_API_KEY: 'made-up-key' } : {}) }),
    });
    const sup = createSupervisor({
      home, bin: '/bin/claude', model: 'm', effort: 'medium', coreFile: '/core.md', backend, env: { PATH: '/bin' }, isAlive: () => false, kernelStartTime: () => null, groupKill: () => true,
      spawn: () => { ran.push('spawn'); throw new Error('no spawn'); }, channelEnv: () => ({ env: { CLODEX_INTENT_SOCK: '/s', CLODEX_INTENT_CRED: 'c' }, tools: [] }),
    });
    return { backend, sup, ran };
  };
  for (const [when, ran] of [[() => true, []], [(o) => !!(o.channel && o.channel.CLODEX_INTENT_CRED), ['version']]]) {
    const w = make(when);
    await assert.rejects(w.sup.handle('desk').ensure(), (e) => e.code === 'needs' && e.needs === 'key-source' && e.message === text);
    assert.deepStrictEqual(w.ran, ran);
    assert.deepStrictEqual(w.backend.health.state().failed, { cause: 'key-source', text, at: '2026-12-22T10:00:00.000Z', switchTo: 'api' });
    w.sup.dispose();
  }
});

test('while the plan has stopped the Assistant a lead\'s late reply starts no turn: it reaches the operator as the lead wrote it', async () => {
  const w = world({ config: { backend: 'plan' }, claude: { version: '2.1.354' } });
  fs.writeFileSync(path.join(w.home, 'replies.json'), JSON.stringify({ v: 1, pending: [], answered: [{
    op: 'op-1', ref: 'as-0123456789abcdef', verb: 'message_lead', team: 'clodex', seat: 'clodex-lead', thread: 'clodex', replyTo: null, question: 'q', sentAt: NOW, deliveredAt: NOW, cursor: null,
    parked: false, idleSeen: false, tries: 0, reply: 'Yes: t7 merged.', notice: 'the lead answered',
  }] }));
  const local = { board: async () => [], seatTeam: () => null, seatOutput: async () => [] };
  const svc = createService(w.deps({ ports: { local }, seatCursor: () => null, seatState: () => 'idle' }));
  try {
    for (let i = 0; i < 50 && !w.broadcasts.length; i++) await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(w.broadcasts.map((e) => [e.kind, e.followUp, /Yes: t7 merged\./.test(e.text)]), [['note', 'op-1', true]]);
    assert.strictEqual(w.logOf('claude-home').length, 0);
  } finally { svc.dispose(); }
});

test('a switch during an answer stops that answer as a stop, not as an error, and the next message runs on the new backend', async () => {
  const w = world({ config: { backend: 'plan' }, claude: { hang: true } });
  const svc = createService(w.deps());
  try {
    let ended = false;
    const first = svc.send({ text: '@clodex one' }).finally(() => { ended = true; });
    while (!ended && !w.logOf('claude-home').some((l) => l.in && l.in.type === 'user' && l.in.shouldQuery !== false)) await new Promise((r) => setImmediate(r));
    assert.strictEqual(ended, false, 'ENTER: the turn runs');
    await svc.setConfig({ backend: 'api' }, DESKTOP);
    await first;
    await svc.send({ text: '@clodex two' });
    assert.deepStrictEqual(w.broadcasts.filter((e) => ['aborted', 'answer', 'error'].includes(e.kind)).map((e) => e.kind), ['aborted', 'answer']);
    assert.strictEqual(w.starts().clodent, 1);
  } finally { svc.dispose(); }
});

test('a switch also stops a message that waits behind the running answer: it is never sent on the old backend and ends as a stop', async () => {
  const w = world({ config: { backend: 'plan' }, claude: { hang: true } });
  const svc = createService(w.deps());
  const asked = () => w.logOf('claude-home').filter((l) => l.in && l.in.type === 'user' && l.in.shouldQuery !== false).length;
  const shown = (...kinds) => w.broadcasts.filter((e) => kinds.includes(e.kind)).map((e) => e.kind);
  try {
    let ended = false;
    const first = svc.send({ text: '@clodex one' }).finally(() => { ended = true; });
    while (!ended && !asked()) await new Promise((r) => setImmediate(r));
    const second = svc.send({ text: '@clodex two' }).finally(() => { ended = true; });
    while (!ended && shown('operator').length < 2) await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual([ended, asked()], [false, 1], 'ENTER: one runs, one waits');
    await svc.setConfig({ backend: 'api' }, DESKTOP);
    await Promise.all([first, second]);
    assert.deepStrictEqual([shown('aborted', 'answer', 'error'), asked(), w.starts().clodent], [['aborted', 'aborted'], 1, 0]);
  } finally { svc.dispose(); }
});

test('a message whose tool channel was still being made at the switch is not run on the old backend, and the next one runs on the new', async () => {
  const w = world();
  let release = null;
  let made = 0;
  const gate = new Promise((r) => { release = r; });
  const svc = createService(w.deps({ createChannel: async (o) => { made += 1; if (made === 1) await gate; return createChannel(o); } }));
  try {
    const first = svc.send({ text: '@clodex one' });
    await svc.setConfig({ backend: 'plan' }, DESKTOP);
    release();
    assert.deepStrictEqual(await first, { ok: false, code: 'stopped', detail: 'the service stopped while it was starting' });
    assert.strictEqual((await svc.send({ text: '@clodex two' })).ok, true);
    assert.strictEqual(w.starts().clodent, 0);
    assert.deepStrictEqual(answers(w), [['answer', 'The answer.']]);
  } finally { svc.dispose(); }
});

test('a supervisor that was put away starts nothing more, and its last process leaves the rows of the next supervisor in proc.json', async () => {
  const home = path.join(mkTmpRoot('abs-rows-'), 'h');
  const kids = [];
  const make = () => createSupervisor({
    home, bin: '/bin/x', model: 'm', effort: 'medium', coreFile: '/core.md', env: {}, isAlive: () => false, kernelStartTime: (pid) => pid, groupKill: () => true, hostPid: 9,
    backend: {
      name: 'fake', preflight: () => ({ version: '1', secret: null }), env: () => ({}), files: () => ({}),
      createProc: () => {
        const c = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
        const p = { state: 'up', pid: 100 + kids.length, start: async () => ({}), onExit: (fn) => c.on('exit', fn), kill: () => true, stop: async () => {} };
        kids.push(c);
        return p;
      },
    },
  });
  const rows = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'proc.json'), 'utf8')); } catch { return null; } };
  const old = make();
  await old.member('@a').ensure();
  old.dispose();
  await assert.rejects(old.member('@b').ensure(), (e) => e.code === 'disposed');
  const next = make();
  await next.member('@a').ensure();
  assert.deepStrictEqual(rows(), { '@a': { pid: 101, startTime: 101 }, hostPid: 9 });
  kids[0].emit('exit', 0, null);
  assert.deepStrictEqual(rows(), { '@a': { pid: 101, startTime: 101 }, hostPid: 9 });
  next.dispose();
  kids[1].emit('exit', 0, null);
  assert.strictEqual(rows(), null);
  assert.strictEqual(kids.length, 2);
});

for (const row of [
  { backend: 'api', dir: 'clodent-home', saved: {}, model: 'claude-sonnet-5-6' },
  { backend: 'plan', dir: 'claude-home', saved: {}, model: 'claude-sonnet-5-6' },
  { backend: 'api', dir: 'clodent-home', saved: { model: 'claude-sonnet-5-5' }, model: 'claude-sonnet-5-5' },
  { backend: 'plan', dir: 'claude-home', saved: { model: 'claude-sonnet-5-5' }, model: 'claude-sonnet-5-5' },
]) {
  test(`on ${row.backend}, with ${row.saved.model ? 'a saved model' : 'no model saved'}, a member starts on ${row.model}`, async () => {
    const w = world({ config: { backend: row.backend, ...row.saved } });
    const svc = createService(w.deps());
    try {
      await svc.send({ text: '@clodex one' });
      const spawned = w.logOf(row.dir).filter((l) => l.spawn && !l.router).map((l) => l.spawn[l.spawn.indexOf('--model') + 1]);
      assert.deepStrictEqual(spawned, [row.model]);
      assert.deepStrictEqual([w.onDisk().model, w.onDisk().operatorModel], [row.saved.model, undefined]);
    } finally { svc.dispose(); }
  });
}

test('asking and its teams are written from the desktop only, a wrong value writes nothing, and nothing but the switch turns asking on', async () => {
  const w = world({ config: { enabled: false } });
  const svc = createService(w.deps());
  const saved = () => { const { asking, askingTeams, askingGen } = w.onDisk(); return [asking, askingTeams, askingGen]; };
  try {
    assert.deepStrictEqual(await svc.setConfig({ enabled: true, acting: 'on' }), OK);
    assert.deepStrictEqual([svc.state().asking.mode, saved()], ['off', [undefined, undefined, undefined]]);
    const refused = { ok: false, code: 'refused', detail: 'whether the Assistant asks a lead by itself, and which teams, is chosen only by the operator, at the desktop' };
    for (const patch of [{ asking: 'on' }, { asking: 'off' }, { askingTeams: ['clodex'] }, { acting: 'dry', askingTeams: [] }]) {
      for (const from of [undefined, {}, { desktop: 1 }, { desktop: false }]) assert.deepStrictEqual(await svc.setConfig(patch, from), refused, JSON.stringify([patch, from]));
    }
    const LIST = 'askingTeams must be a list of at most 16 team names';
    for (const [patch, problem] of [
      [{ asking: 'yes' }, 'asking must be one of off, dry, on'], [{ asking: ['on'] }, 'asking must be one of off, dry, on'], [{ asking: true }, 'asking must be one of off, dry, on'],
      [{ askingTeams: 'clodex' }, LIST], [{ askingTeams: null }, LIST], [{ askingTeams: ['clodex', 3] }, LIST], [{ askingTeams: Array.from({ length: 17 }, (_, i) => `t${i}`) }, LIST],
      [{ askingTeams: ['clodex', 'clodex'] }, 'askingTeams names a team twice'], [{ askingTeams: ['clodex', 'rides'] }, 'askingTeams must name only teams of this Clodex'],
      [{ asking: 'on', askingTeams: ['rides'] }, 'askingTeams must name only teams of this Clodex'],
      [{ askingGen: { n: 9, since: 'x' } }, 'unknown key: askingGen'], [{ asking: 'on', askingGen: { n: 9 } }, 'unknown key: askingGen'],
    ]) assert.deepStrictEqual(await svc.setConfig(patch, DESKTOP), { ok: false, problems: [problem] }, JSON.stringify(patch));
    assert.deepStrictEqual([svc.state().acting, saved()], ['on', [undefined, undefined, undefined]]);
  } finally { svc.dispose(); }
  const broken = createService(world({ config: {} }).deps({ listTeams: () => { throw new Error('no folder'); } }));
  try {
    assert.deepStrictEqual(await broken.setConfig({ askingTeams: ['clodex'] }, DESKTOP), { ok: false, problems: ['askingTeams: the teams of this Clodex could not be read'] });
  } finally { broken.dispose(); }
});

test('each move of asking to on stamps a new generation; a move elsewhere, the same value again or a change of teams leaves it', async () => {
  const w = world();
  let at = NOW;
  const svc = createService(w.deps({ now: () => new Date(at) }));
  const seen = [];
  try {
    for (const patch of [{ asking: 'on', askingTeams: ['clodex'] }, { asking: 'on' }, { askingTeams: [] }, { asking: 'dry' }, { asking: 'on' }, { asking: 'off' }, { asking: 'dry' }]) {
      at += 60000;
      assert.deepStrictEqual(await svc.setConfig(patch, DESKTOP), OK);
      const { asking, askingTeams, askingGen } = w.onDisk();
      seen.push([asking, askingTeams, askingGen.n, askingGen.since, w.built.length]);
    }
    assert.deepStrictEqual(seen, [
      ['on', ['clodex'], 1, '2026-12-22T10:01:00.000Z', 2], ['on', ['clodex'], 1, '2026-12-22T10:01:00.000Z', 2], ['on', [], 1, '2026-12-22T10:01:00.000Z', 2],
      ['dry', [], 1, '2026-12-22T10:01:00.000Z', 3], ['on', [], 2, '2026-12-22T10:05:00.000Z', 4], ['off', [], 2, '2026-12-22T10:05:00.000Z', 5], ['dry', [], 2, '2026-12-22T10:05:00.000Z', 6],
    ]);
    assert.deepStrictEqual(await svc.setConfig({ backend: 'plan', asking: 'off' }, DESKTOP), OK);
    assert.deepStrictEqual([w.onDisk().backend, w.onDisk().asking, w.built.length], ['plan', 'off', 7], 'both at once rebuild once');
  } finally { svc.dispose(); }
});
