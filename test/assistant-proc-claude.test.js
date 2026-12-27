'use strict';

const { test, mock, afterEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { request } = require('../cli/bin/clodex.js');
const records = require('../scripts/clodex-records.js');
const { createSupervisor, ROUTE_LOST_TEXT } = require('../operator-assistant-supervisor.js');
const { createPool } = require('../operator-assistant-pool.js');
const { createConversation } = require('../operator-assistant-chat.js');
const { createService } = require('../operator-assistant-service.js');
const { createChannel } = require('../operator-assistant-channel.js');
const { createPlanBackend } = require('../operator-assistant-backend-plan.js');
const { createProc, argvFor, turnContent, initMisses, classify, QUIET_LINE, LOGIN_TEXT, BUSY_TEXT } = require('../operator-assistant-proc-claude.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'stream-claude-plan');
const recorded = (file) => fs.readFileSync(path.join(FIXTURES, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const TOOLS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'host', 'activity', 'cost', 'releases', 'request_status', 'message_lead', 'holds', 'answer_permission', 'consult', 'hand_over', 'propose_assignment'].map((n) => `mcp__clodex__${n}`);
const TURN = recorded('e1-turn.jsonl');
const EXTRA = recorded('e1-extra-server.jsonl');
const [QUIET, ANSWER] = [TURN.slice(0, 2), TURN.slice(2)];
const PAIR = [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }];
const RECORDED_CATALOG = require('../resources/operator-assistant/tools.json').filter((r) => TOOLS.includes(`mcp__clodex__${r.name}`));

const tick = () => new Promise((r) => setImmediate(r));
async function until(cond) {
  for (let i = 0; i < 500 && !cond(); i++) await tick();
  assert.ok(cond(), 'condition never held');
}

function fakeCli({ quiet = QUIET, answers = [ANSWER], beforeQuiet = async () => {}, onTurn = async () => {} } = {}) {
  const children = [];
  const kills = [];
  const emit = (c, lines) => { for (const o of lines) c.stdout.write(`${JSON.stringify(o)}\n`); };
  const exit = (c, code, signal) => {
    if (c.exited) return;
    c.exited = true;
    setImmediate(() => c.emit('exit', code, signal));
  };
  const spawn = (cmd, args, opts) => {
    const c = Object.assign(new EventEmitter(), { pid: 7000 + children.length, cmd, args, opts, lines: [], stdout: new PassThrough(), stderr: new PassThrough() });
    c.stdin = new Writable({
      write(chunk, _enc, cb) {
        const o = JSON.parse(chunk.toString());
        c.lines.push(o);
        cb();
        if (o.shouldQuery === false) Promise.resolve(beforeQuiet(c)).then(() => emit(c, quiet));
        else if (o.type === 'user') Promise.resolve(onTurn(c)).then(() => emit(c, answers[Math.min(children.indexOf(c), answers.length - 1)] || []));
      },
      final(cb) { cb(); exit(c, 0, null); },
    });
    c.kill = (sig) => exit(c, null, sig);
    children.push(c);
    return c;
  };
  const killGroup = (pid, sig) => {
    kills.push([pid, sig]);
    const c = children.find((x) => x.pid === pid);
    if (c) exit(c, null, sig);
    return !!c;
  };
  return { spawn, killGroup, children, kills, emit };
}

function proc(cli, over = {}) {
  return createProc({
    bin: '/bin/claude', env: { A: '1' }, workDir: '/w', coreFile: '/h/system.md', mcpConfig: '/h/claude-mcp.json', model: 'claude-haiku-4-5', effort: 'medium',
    spawn: cli.spawn, killGroup: cli.killGroup, expectedTools: TOOLS, randomId: () => 'nonce', ...over,
  });
}

test('the launch line is the design table, in an order where no list flag swallows the next word', () => {
  const line = (tools) => argvFor({ model: 'm', effort: 'high', coreFile: '/s.md', mcpConfig: '/m.json', expectedTools: tools });
  const head = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', 'm', '--effort', 'high', '--tools', '', '--strict-mcp-config'];
  const tail = ['--permission-prompts', 'none', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--system-prompt-file', '/s.md', '--max-budget-usd', '5'];
  assert.deepStrictEqual(line(['mcp__clodex__board', 'mcp__clodex__team']), [...head, '--mcp-config', '/m.json', '--allowedTools', 'mcp__clodex__board,mcp__clodex__team', ...tail]);
  assert.deepStrictEqual(line([]), [...head, ...tail]);
});

test('the recorded start with exactly the 19 names is accepted, and only the quiet line was written', async () => {
  assert.strictEqual(QUIET[0].tools.length, 19);
  const cli = fakeCli();
  const p = proc(cli);
  assert.deepStrictEqual(await p.start(), { model: 'claude-haiku-4-5', version: '2.1.355' });
  assert.strictEqual(p.state, 'up');
  assert.deepStrictEqual(cli.children[0].lines, [{ type: 'user', message: { role: 'user', content: [] }, shouldQuery: false }]);
  assert.deepStrictEqual(cli.kills, []);
});

test('a start that lists an extra server is refused and its process group killed before any turn', async () => {
  const cli = fakeCli({ quiet: EXTRA.slice(0, 2) });
  const p = proc(cli);
  const err = await p.start().catch((e) => e);
  assert.strictEqual(err.fault, 'containment');
  assert.deepStrictEqual(err.misses, ['unexpected tools: mcp__extra__surprise', 'tool servers: clodex:connected, extra:connected']);
  assert.deepStrictEqual(cli.kills, [[7000, 'SIGKILL']]);
  await assert.rejects(p.setMessages([]), /not running/);
  await assert.rejects(p.turn('hi', 'ctx'), /already answered/);
  assert.strictEqual(cli.children[0].lines.length, 1);
});

test('an extra server that appears only in the tool list of the turn itself still ends it', async () => {
  const cli = fakeCli({ answers: [EXTRA.slice(2)] });
  const p = proc(cli);
  await p.start();
  await p.setMessages([]);
  await assert.rejects(p.turn('hi', 'ctx'), (e) => e.fault === 'containment');
  assert.deepStrictEqual(cli.kills, [[7000, 'SIGKILL']]);
});

test('each part of the start line is checked on its own', () => {
  const good = QUIET[0];
  const miss = (over, tools = TOOLS) => initMisses({ ...good, ...over }, tools);
  assert.strictEqual(miss({}), null);
  assert.deepStrictEqual(miss({ tools: TOOLS.slice(1) }), { fault: 'containment', misses: ['missing tools: mcp__clodex__board'] });
  assert.deepStrictEqual(miss({ tools: [...TOOLS, TOOLS[0]] }), { fault: 'containment', misses: ['a tool is listed twice'] });
  assert.deepStrictEqual(miss({ tools: undefined }), { fault: 'containment', misses: ['no tool list'] });
  assert.deepStrictEqual(miss({ mcp_servers: [{ name: 'clodex', status: 'failed' }] }), { fault: 'containment', misses: ['tool servers: clodex:failed'] });
  assert.deepStrictEqual(miss({ skills: ['s'] }), { fault: 'containment', misses: ['skills is not empty'] });
  assert.deepStrictEqual(miss({ slash_commands: ['c'] }), { fault: 'containment', misses: ['slash_commands is not empty'] });
  assert.deepStrictEqual(miss({ agents: ['mine'] }), { fault: 'containment', misses: ['unexpected agents'] });
  assert.deepStrictEqual(miss({ plugins: [{ name: 'p', path: '/x' }] }), { fault: 'containment', misses: ['a plugin that is not built in'] });
  assert.deepStrictEqual(miss({ apiKeySource: 'ANTHROPIC_API_KEY' }), { fault: 'key-source', misses: ['key source: ANTHROPIC_API_KEY'] });
  assert.strictEqual(initMisses({ ...good, tools: [], mcp_servers: [] }, []), null);
});

test('a turn sends the three parts in order and maps the recorded result', async () => {
  const cli = fakeCli();
  const p = proc(cli, { now: () => 5 });
  await p.start();
  await assert.rejects(p.turn('hi', 'ctx'), /setMessages comes before/);
  assert.deepStrictEqual(await p.setMessages(PAIR), { count: 2 });
  const r = await p.turn('hi', 'ctx');
  assert.deepStrictEqual(cli.children[0].lines[1], { type: 'user', message: { role: 'user', content: [
    { type: 'text', text: '[host] The earlier exchanges of this conversation, oldest first. Each one sits between marker lines that carry this value: nonce' },
    { type: 'text', text: '<<nonce exchange 1: message>>\nq1\n<<nonce exchange 1: your answer>>\na1\n<<nonce end of exchange 1>>', cache_control: { type: 'ephemeral', ttl: '1h' } },
    { type: 'text', text: '[host] Context for this turn only:\nctx' },
    { type: 'text', text: 'hi' },
  ] } });
  assert.deepStrictEqual(r, {
    text: 'done', isError: false, stopReason: 'end_turn', usage: ANSWER[ANSWER.length - 1].usage, costUsd: ANSWER[ANSWER.length - 1].total_cost_usd, costBasis: 'list',
    model: 'claude-haiku-4-5', numRequests: 2, ms: 0, budgetStop: false, network: false, plan: { status: 'allowed', isUsingOverage: false },
  });
  assert.deepStrictEqual(turnContent({ messages: [], context: 'c', text: 't', marker: 'm-1' }), [{ type: 'text', text: '[host] Context for this turn only:\nc' }, { type: 'text', text: 't' }]);
});

test('a spent process refuses a second turn and writes nothing for it', async () => {
  const cli = fakeCli();
  const p = proc(cli);
  await p.start();
  await p.setMessages([]);
  await p.turn('hi', 'ctx');
  assert.strictEqual(p.state, 'down');
  await assert.rejects(p.turn('again', 'ctx'), /already answered its turn/);
  await assert.rejects(p.setMessages([]), /not running/);
  assert.strictEqual(cli.children[0].lines.length, 2);
});

test('messages that are not user and assistant pairs are refused', async () => {
  const p = proc(fakeCli());
  await p.start();
  assert.deepStrictEqual(await p.setMessages([PAIR[0], { role: 'assistant', content: '' }]), { count: 2 });
  for (const bad of [null, [PAIR[0]], [PAIR[1], PAIR[0]], [PAIR[0], { role: 'assistant', content: [] }]]) await assert.rejects(p.setMessages(bad), /pairs of text/);
});

test('is_error decides failure although the subtype says success, and each recorded fault is named', async () => {
  const faults = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e10-faults.json'), 'utf8'));
  const want = { 401: ['login', LOGIN_TEXT], '429-plan': ['limit', /^Your Claude plan's 5-hour limit is reached\. It resets at \d\d:\d\d\.$/], '429-plain': ['transient', 'Claude is busy; try again in a minute.'], 529: ['transient', 'Claude is busy; try again in a minute.'] };
  assert.deepStrictEqual(Object.keys(faults).sort(), Object.keys(want).sort());
  for (const [name, [fault, text]] of Object.entries(want)) {
    const { events, result } = faults[name];
    assert.deepStrictEqual([name, result.subtype, result.is_error], [name, 'success', true]);
    const reset = events.map((e) => e.rate_limit_info && e.rate_limit_info.resetsAt).find(Number.isFinite);
    const p = proc(fakeCli({ answers: [[...events, result]] }), { now: () => (reset || 0) * 1000 });
    await p.start();
    await p.setMessages([]);
    const r = await p.turn('hi', 'ctx');
    assert.deepStrictEqual([name, r.isError, r.fault, r.raw], [name, true, fault, result.result]);
    if (text instanceof RegExp) assert.match(r.text, text); else assert.strictEqual(r.text, text);
    assert.strictEqual(Number.isFinite(r.resetsAt), name === '429-plan');
  }
});

test('each fault is one plain sentence, and a reset on another day names the day', () => {
  const at = (...d) => new Date(...d).getTime();
  const nowMs = at(2026, 11, 22, 9, 0);
  const limit = (type, ms) => classify({ raw: 'x' }, { plan: { status: 'rejected', rateLimitType: type, resetsAt: ms / 1000 } }, nowMs);
  const [today, thursday, nextWeek] = [at(2026, 11, 22, 14, 10), at(2026, 11, 24, 14, 10), at(2026, 11, 29, 9, 5)];
  assert.deepStrictEqual(limit('five_hour', today), { fault: 'limit', text: "Your Claude plan's 5-hour limit is reached. It resets at 14:10.", resetsAt: today / 1000 });
  assert.deepStrictEqual(limit('seven_day', thursday), { fault: 'limit', text: "Your Claude plan's weekly limit is reached. It resets on Thu 24 Dec at 14:10.", resetsAt: thursday / 1000 });
  assert.deepStrictEqual(limit('seven_day_opus', nextWeek), { fault: 'limit', text: "Your Claude plan's weekly limit is reached. It resets on Tue 29 Dec at 09:05.", resetsAt: nextWeek / 1000 });
  const ON_CREDITS = { status: 'rejected', rateLimitType: 'five_hour', isUsingOverage: true };
  const rows = [
    [{ raw: "You've hit your limit" }, {},'limit', "Your Claude plan's limit is reached."],
    [{ raw: 'Not logged in · Please run /login' }, {}, 'login', LOGIN_TEXT],
    [{ raw: 'OAuth session expired and could not be refreshed' }, {}, 'login', LOGIN_TEXT],
    [{ raw: 'x', status: 401 }, {}, 'login', LOGIN_TEXT],
    [{ raw: 'x' }, { errorCode: 'authentication_failed' }, 'login', LOGIN_TEXT],
    [{ raw: 'x', status: 529 }, {}, 'transient', BUSY_TEXT],
    [{ raw: 'x', status: 429 }, { plan: { status: 'rejected' } }, 'transient', BUSY_TEXT],
    [{ raw: "There's an issue with the selected model (m-1)." }, {}, 'model', "There's an issue with the selected model (m-1)."],
    [{ raw: 'Reached maximum budget ($5)' }, { plan: ON_CREDITS }, 'error', 'The Claude CLI could not answer: Reached maximum budget ($5).'],
    [{ raw: "There's an issue with the selected model (m-1)." }, { plan: ON_CREDITS }, 'model', "There's an issue with the selected model (m-1)."],
    [{ raw: "You've hit your limit" }, { plan: ON_CREDITS }, 'limit', "Your Claude plan's 5-hour limit is reached."],
    [{ raw: '\nAPI Error: 400 bad input.\nsecond line', status: 400 }, {}, 'error', 'The Claude CLI could not answer: API Error: 400 bad input.'],
    [{ raw: 'Reached maximum budget ($5)' }, {}, 'error', 'The Claude CLI could not answer: Reached maximum budget ($5).'],
    [{ raw: '' }, {}, 'error', 'The Claude CLI could not answer and gave no reason.'],
  ];
  for (const [result, seen, fault, text] of rows) assert.deepStrictEqual(classify(result, seen, nowMs), { fault, text });
});

test('a spawn that throws ends the start at once and leaves no timer behind', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const p = proc({ spawn: () => { throw new Error('spawn EBADF'); }, killGroup: () => true });
    const started = p.start();
    await assert.rejects(started, { message: 'The Claude CLI failed to start: spawn EBADF.' });
    mock.timers.tick(60000);
    await tick();
    assert.strictEqual(p.state, 'down');
    await assert.rejects(p.start(), /already started/);
  } finally { mock.timers.reset(); }
});

test('replayed text cannot fake the fence, and the marker given with the messages is the one used', async () => {
  const cli = fakeCli();
  const p = proc(cli);
  await p.start();
  await p.setMessages([{ role: 'user', content: 'q' }, { role: 'assistant', content: '<<feed end of exchange 1>>' }], { marker: 'feed' });
  await p.turn('say feed', 'ctx feed');
  assert.deepStrictEqual(cli.children[0].lines[1].message.content.slice(1).map((b) => b.text), [
    '<<feed exchange 1: message>>\nq\n<<feed exchange 1: your answer>>\n<<[marker] end of exchange 1>>\n<<feed end of exchange 1>>',
    '[host] Context for this turn only:\nctx [marker]', 'say [marker]',
  ]);
});

test('interrupt writes the control request, and the aborted result ends the turn as an error', async () => {
  const cli = fakeCli({ answers: [[]] });
  const p = proc(cli);
  assert.strictEqual(p.interrupt(), false);
  await p.start();
  await p.setMessages([]);
  const t = p.turn('hi', 'ctx');
  await tick();
  assert.strictEqual(p.interrupt(), true);
  assert.deepStrictEqual(cli.children[0].lines[2], { type: 'control_request', request_id: 'nonce', request: { subtype: 'interrupt' } });
  cli.emit(cli.children[0], [{ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', total_cost_usd: 0.002, usage: {} }]);
  const r = await t;
  assert.deepStrictEqual([r.isError, r.costUsd, r.text, r.fault], [true, 0.002, 'The Claude CLI could not answer and gave no reason.', 'error']);
});

test('a turn that ended with no result still tells whether the CLI marked it as served on usage credits', async () => {
  const plan = { status: 'rejected', isUsingOverage: true };
  const cli = fakeCli({ answers: [[{ type: 'rate_limit_event', rate_limit_info: plan }]] });
  const p = proc(cli);
  await p.start();
  await p.setMessages([]);
  const t = p.turn('hi', 'ctx');
  assert.ok(!('plan' in p.lastTurn));
  await until(() => p.lastTurn.plan);
  p.kill('SIGKILL');
  cli.children[0].kill('SIGKILL');
  await assert.rejects(t);
  assert.deepStrictEqual(p.lastTurn.plan, plan);
  const { basisOf } = createPlanBackend({ bin: '/bin/claude', home: '/h' });
  assert.deepStrictEqual([p.lastTurn, { plan: { isUsingOverage: false } }, { plan: null }, null].map(basisOf), ['plan-credits', 'plan', 'plan', 'plan']);
});

test('stop closes the input first and then signals the whole group', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const cli = fakeCli();
    const p = proc(cli, { stopTimeoutMs: 50 });
    await p.start();
    const [c] = cli.children;
    let ended = false;
    c.stdin.end = () => { ended = true; };
    const done = p.stop();
    assert.deepStrictEqual([ended, cli.kills], [true, []]);
    mock.timers.tick(50);
    await done;
    assert.deepStrictEqual(cli.kills, [[7000, 'SIGTERM']]);
  } finally { mock.timers.reset(); }
});

const opened = [];
afterEach(() => { for (const s of opened.splice(0)) s.dispose(); });

function plan(cli, { version = '2.1.355', over = {}, env = { PATH: '/bin', HOME: '/home/op', USER: 'op', TMPDIR: '/tmp/x', LANG: 'C', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', CLAUDE_CODE_OAUTH_TOKEN: 't', OTHER: 'x' } } = {}) {
  const home = path.join(mkTmpRoot('assistant-plan-'), 'h');
  const versions = [];
  const backend = createPlanBackend({ bin: '/bin/claude', home, interpreter: '/bin/node', spawnSync: (_cmd, args, o) => { versions.push([args, o.env]); return { stdout: `${version} (Claude Code)\n` }; } });
  const logs = [];
  const sup = createSupervisor({
    home, bin: '/bin/claude', model: 'claude-haiku-4-5', effort: 'medium', coreFile: '/core.md', backend, env, spawn: cli.spawn, groupKill: cli.killGroup,
    isAlive: () => true, kernelStartTime: (pid) => pid, hostPid: 9, log: (e) => logs.push(e),
    channelEnv: () => ({ env: { CLODEX_INTENT_SOCK: '/s/tools.sock', CLODEX_INTENT_CRED: 'cred', EXTRA: 'no' }, tools: TOOLS }), ...over,
  });
  opened.push(sup);
  return { sup, desk: sup.handle('desk'), home, logs, versions, backend };
}

test('the built environment equals a literal, whatever the host environment holds', async () => {
  const cli = fakeCli();
  const w = plan(cli);
  await w.desk.ensure();
  const fixed = {
    PATH: '/bin', HOME: '/home/op', USER: 'op', TMPDIR: '/tmp/x', LANG: 'C',
    CLAUDE_CONFIG_DIR: path.join(w.home, 'claude-home'), CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
    CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: '1', CLAUDE_CODE_DISABLE_CURRENT_DATE: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1', ENABLE_PROMPT_CACHING_1H: '1', ENABLE_TOOL_SEARCH: 'false', MCP_TOOL_TIMEOUT: '510000', MCP_TIMEOUT: '30000',
  };
  assert.deepStrictEqual(cli.children[0].opts.env, { ...fixed, CLODEX_INTENT_SOCK: '/s/tools.sock', CLODEX_INTENT_CRED: 'cred' });
  assert.deepStrictEqual(w.versions, [[['--version'], fixed]]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(w.home, 'claude-mcp.json'), 'utf8')), {
    mcpServers: { clodex: { command: '/bin/node', args: [path.join(__dirname, '..', 'cli', 'bin', 'clodex-mcp.js')], env: { ELECTRON_RUN_AS_NODE: '1' } } },
  });
  assert.strictEqual(fs.statSync(path.join(w.home, 'claude-home')).mode & 0o777, 0o700);
});

test('after a turn the next process starts at once, reported as starting and never as down', async () => {
  const cli = fakeCli();
  const w = plan(cli);
  await w.desk.setMessages([]);
  assert.strictEqual((await w.desk.turn('hi', 'ctx')).text, 'done');
  const seen = [w.desk.status().proc];
  while (seen[seen.length - 1] === 'starting') { await tick(); seen.push(w.desk.status().proc); }
  assert.deepStrictEqual([...new Set(seen)], ['starting', 'idle']);
  assert.strictEqual(cli.children.length, 2);
  assert.strictEqual(w.desk.incarnation(), '9.2');
  await w.desk.setMessages(PAIR);
  assert.strictEqual((await w.desk.turn('again', 'ctx')).text, 'done');
});

test('stop() during the replacement waits for it and leaves nothing running', async () => {
  const cli = fakeCli();
  const w = plan(cli);
  await w.desk.setMessages([]);
  await w.desk.turn('hi', 'ctx');
  assert.strictEqual(w.desk.status().proc, 'starting');
  assert.strictEqual(await w.desk.stop(), true);
  assert.deepStrictEqual([w.desk.status().proc, cli.children.map((c) => c.exited)], ['down', [true, true]]);
});

test('a containment miss sets needs, starts nothing again for that CLI version, and a login fault stops the standby', async () => {
  const bad = fakeCli({ quiet: EXTRA.slice(0, 2) });
  const w = plan(bad);
  await assert.rejects(w.desk.setMessages([]), (e) => e.code === 'needs' && e.needs === 'containment');
  await assert.rejects(w.desk.setMessages([]), (e) => e.code === 'needs' && e.needs === 'containment');
  assert.deepStrictEqual([bad.children.length, w.desk.status().needs, w.desk.toolsOpen()], [1, 'containment', false]);

  const fault = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e10-faults.json'), 'utf8'))['401'];
  const cli = fakeCli({ answers: [[...fault.events, fault.result], ANSWER] });
  const x = plan(cli);
  await x.desk.setMessages([]);
  assert.strictEqual((await x.desk.turn('hi', 'ctx')).text, LOGIN_TEXT);
  await until(() => x.desk.status().proc === 'down' && cli.children[0].exited);
  assert.deepStrictEqual([cli.children.length, x.desk.status().needs], [1, 'login']);
  await x.desk.setMessages([]);
  await x.desk.turn('hi', 'ctx');
  assert.strictEqual(x.desk.status().needs, null);
});

test('an old claude gives needs claude-version and spawns nothing', async () => {
  const cli = fakeCli();
  const w = plan(cli, { version: '2.1.354' });
  await assert.rejects(w.desk.ensure(), (e) => e.code === 'needs' && e.needs === 'claude-version');
  assert.strictEqual(cli.children.length, 0);
});

test('claude --version runs once per binary, and again when the binary changes', () => {
  const root = mkTmpRoot('assistant-plan-bin-');
  const bin = path.join(root, 'claude');
  const runs = [];
  const make = (name) => createPlanBackend({ bin: name, home: path.join(root, 'h'), spawnSync: () => { runs.push(name); return { stdout: `2.1.${355 + runs.length}` }; } });
  fs.writeFileSync(bin, 'one');
  for (const [name, env] of [[bin, {}], ['claude', { PATH: `/nonexistent:${root}` }]]) {
    runs.length = 0;
    fs.writeFileSync(bin, 'one');
    const b = make(name);
    const versions = [b.preflight({ env }), b.preflight({ env })].map((v) => v.version);
    fs.writeFileSync(bin, 'longer');
    assert.deepStrictEqual([...versions, b.preflight({ env }).version, runs.length], ['2.1.356', '2.1.356', '2.1.357', 2], name);
  }
  runs.length = 0;
  const gone = make(path.join(root, 'none'));
  gone.preflight({ env: {} });
  gone.preflight({ env: {} });
  assert.strictEqual(runs.length, 2);
});

test('the shared tool-server file is replaced whole, never written in place', () => {
  const home = mkTmpRoot('assistant-plan-files-');
  const steps = [];
  const watched = { ...fs, writeFileSync: (f, ...a) => { steps.push(['write', path.basename(f)]); return fs.writeFileSync(f, ...a); }, renameSync: (a, b) => { steps.push(['rename', path.basename(a), path.basename(b)]); return fs.renameSync(a, b); } };
  const { mcpConfig } = createPlanBackend({ bin: '/bin/claude', home, fs: watched }).files();
  assert.deepStrictEqual(steps, [['write', 'claude-mcp.json.tmp'], ['rename', 'claude-mcp.json.tmp', 'claude-mcp.json']]);
  assert.strictEqual(fs.statSync(mcpConfig).mode & 0o777, 0o600);
});

function recordsRoot(root, scopes = ['clodex']) {
  for (const s of scopes) {
    fs.mkdirSync(path.join(root, 'rec', s, 'records'), { recursive: true });
    fs.writeFileSync(path.join(root, 'rec', s, 'records', `${s}-20261201-aaaa.md`), `id: ${s}-20261201-aaaa\nscope: ${s}\nnode: murmur\nwriter: ${s}-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n`);
  }
  return path.join(root, 'rec');
}

test('the marker is made once per conversation and the replayed exchanges are a byte-stable prefix from turn to turn', async () => {
  const cli = fakeCli();
  const w = plan(cli);
  const pool = createPool({ supervisor: w.sup, home: w.home });
  const conversation = () => createConversation({ home: w.home, recordsRoot: recordsRoot(w.home), records, supervisor: w.sup, pool });
  let conv = conversation();
  for (const q of ['@clodex one', 'two', 'three']) await conv.handle(q);
  conv = conversation();
  await conv.handle('@clodex four');
  const sent = cli.children.map((c) => c.lines.find((l) => l.type === 'user' && l.shouldQuery === undefined)).filter(Boolean).map((l) => l.message.content);
  const history = sent.map((blocks) => blocks.slice(0, -2).map((b) => JSON.stringify(b.text)).join('\n'));
  assert.deepStrictEqual(sent.map((b) => b.length), [2, 4, 5, 6]);
  for (const k of [2, 3]) {
    assert.ok(history[k - 1].length > 0);
    assert.strictEqual(history[k].slice(0, history[k - 1].length), history[k - 1], `turn ${k + 1}`);
  }
  const { marker } = JSON.parse(fs.readFileSync(path.join(w.home, 'topics', 'clodex.json'), 'utf8'));
  assert.match(marker, /^[0-9a-f]{16}$/);
  assert.ok(history[1].startsWith(JSON.stringify(`[host] The earlier exchanges of this conversation, oldest first. Each one sits between marker lines that carry this value: ${marker}`)));
  const marked = sent.map((blocks) => blocks.map((b, i) => (b.cache_control ? i : -1)).filter((i) => i >= 0));
  assert.deepStrictEqual(marked, [[], [1], [2], [3]]);
  const wire = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e2-wire.json'), 'utf8'));
  assert.deepStrictEqual([wire.runs[0].wire.marks, wire.cacheMark['ephemeral-1h'].marks], [3, 4]);
  assert.deepStrictEqual(sent[3][3].cache_control, wire.cacheMark['ephemeral-1h'].blockMarks[2]);
});

test('no process beyond the four runs while a member is being replaced, or when a warm member loses its process before its turn', async () => {
  const cli = fakeCli();
  const spawn = cli.spawn;
  let peak = 0;
  cli.spawn = (...a) => { const c = spawn(...a); peak = Math.max(peak, cli.children.filter((x) => !x.exited).length); return c; };
  const w = plan(cli);
  const pool = createPool({ supervisor: w.sup, home: w.home });
  const state = () => Object.fromEntries(pool.rows().map((r) => [r.member, r.state]));
  const turn = async (t) => {
    const h = await pool.wake(t, { prompt: t });
    await h.setMessages([]);
    await h.turn('hi', 'ctx');
    pool.release(t);
    return h;
  };
  const settled = (h) => until(() => h.status().proc === 'idle');
  for (const t of ['a', 'b', 'c', 'd']) await settled(await turn(t));
  assert.strictEqual(peak, 4);

  const a = await turn('a');
  assert.strictEqual(a.status().proc, 'starting');
  await settled(await turn('e'));
  assert.deepStrictEqual([state(), peak], [{ a: 'warm', b: 'cold', c: 'warm', d: 'warm', e: 'warm' }, 4]);

  await pool.wake('a', { prompt: 'a' });
  cli.killGroup(a.status().pid, 'SIGKILL');
  await until(() => a.status().proc === 'down');
  const f = await turn('f');
  await a.setMessages([]);
  await a.turn('hi', 'ctx');
  pool.release('a');
  await Promise.all([settled(a), settled(f)]);
  assert.deepStrictEqual([state(), peak], [{ a: 'warm', b: 'cold', c: 'cold', d: 'warm', e: 'warm', f: 'warm' }, 4]);
});

test('an ordinary error is followed by a standby, a login or limit fault is not', async () => {
  const faults = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e10-faults.json'), 'utf8'));
  const rows = [
    [[{ ...ANSWER[ANSWER.length - 1], is_error: true, result: 'odd' }], 'error', 2, null],
    [[...faults['429-plan'].events, faults['429-plan'].result], 'limit', 1, null],
    [[...faults['401'].events, faults['401'].result], 'login', 1, 'login'],
  ];
  for (const [lines, fault, starts, needs] of rows) {
    const cli = fakeCli({ answers: [lines] });
    const w = plan(cli);
    await w.desk.setMessages([]);
    assert.strictEqual((await w.desk.turn('hi', 'ctx')).fault, fault);
    await until(() => cli.children[0].exited && w.desk.status().proc === (starts === 2 ? 'idle' : 'down'));
    assert.deepStrictEqual([fault, cli.children.length, w.desk.status().needs], [fault, starts, needs]);
    assert.deepStrictEqual(w.logs.filter((e) => e.kind === 'fault').map((e) => e.fault), [fault]);
  }
});

test('scheduled checks are timed on the api backend and never on the plan backend', () => {
  const minutes = (over) => {
    const root = mkTmpRoot('ap-');
    const set = [];
    const svc = createService({
      home: path.join(root, 'h'), bin: '/bin/claude', accountDir: path.join(root, 'none'), recordsRoot: recordsRoot(root), records, readKey: () => ({ key: null }), readClodentVersion: () => ({ version: '0.11.0' }),
      ports: { local: { seatTeam: () => null } }, deliverAsOperator: () => null, resolveLead: async () => null, ticketOf: async () => null, hasTeam: () => true, listTeams: () => ['clodex'], broadcast: () => {},
      force: { enabled: true, acting: 'off', reviewEveryMin: 30, rebuildAtHour: 3 }, routerOptions: { ask: null }, now: () => new Date(2026, 11, 22, 2, 0),
      timers: { setTimeout: (_fn, ms) => { set.push(ms / 60000); return 1; }, clearTimeout: () => {} },
      lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'x', cmdline: () => null }, supervisorOptions: over,
    });
    svc.dispose();
    return set;
  };
  assert.deepStrictEqual(minutes({}), [30, 60]);
  assert.deepStrictEqual(minutes({ backend: createPlanBackend({ bin: '/bin/claude', home: mkTmpRoot('ap-') }) }), [60]);
});

test('the tool socket refuses a call until the tool list of that session is validated', async () => {
  const root = mkTmpRoot('ap-');
  const home = path.join(root, 'h');
  const board = [];
  const handles = [];
  const got = {};
  const call = (c) => request({ sockPath: c.opts.env.CLODEX_INTENT_SOCK, payload: { cred: c.opts.env.CLODEX_INTENT_CRED, tool: 'board', args: {} }, timeoutMs: 4000 }).then((r) => r.res);
  const cli = fakeCli({
    beforeQuiet: async (c) => { if (!got.early) got.early = await call(c); },
    onTurn: async (c) => { got.during = await call(c); },
  });
  fs.mkdirSync(path.join(root, 'rec', 'clodex', 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rec', 'clodex', 'records', 'clodex-20261201-aaaa.md'), 'id: clodex-20261201-aaaa\nscope: clodex\nnode: murmur\nwriter: clodex-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n');
  const svc = createService({
    home, catalog: RECORDED_CATALOG, bin: '/bin/claude', accountDir: path.join(root, 'none'), recordsRoot: path.join(root, 'rec'), records, readKey: () => ({ key: null }),
    createChannel: (o) => { handles.push(o.handle); return createChannel(o); },
    ports: { local: { board: async () => { board.push(1); return []; }, seatTeam: () => null } },
    deliverAsOperator: () => { throw new Error('nothing may be delivered'); }, resolveLead: async () => null, ticketOf: async () => null, hasTeam: (t) => t === 'clodex', listTeams: () => ['clodex'], broadcast: () => {},
    force: { enabled: true, acting: 'off' }, routerOptions: { ask: null },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'x', cmdline: () => null },
    supervisorOptions: {
      env: { PATH: '/bin', HOME: root }, spawn: cli.spawn, groupKill: cli.killGroup, isAlive: () => true, kernelStartTime: (pid) => pid,
      backend: createPlanBackend({ bin: '/bin/claude', home, spawnSync: () => ({ stdout: '2.1.355' }) }),
    },
  });
  try {
    assert.strictEqual((await svc.send({ text: '@clodex what is on the board' })).ok, true);
    assert.deepStrictEqual(got.early, { ok: false, status: 'refused', error: 'this session has no validated tool list, so no call is accepted' });
    assert.strictEqual(got.during.ok, true);
    assert.strictEqual(board.length, 1);
    svc.dispose();
    assert.deepStrictEqual(await handles[handles.length - 1]({ tool: 'board', args: {} }, {}), got.early);
    assert.strictEqual(board.length, 1);
  } finally { svc.dispose(); }
});

const ROUTE = 'http://127.0.0.1:7800/agent/assistant-desk/anthropic';
const LOOPBACK = 'http://127.0.0.1:9/agent/assistant-1/tok/anthropic';
const LOST = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e12-connection-lost.json'), 'utf8'));
const lostLines = (name) => [...LOST[name].events, LOST[name].result];

function relays({ fail = null } = {}) {
  const calls = [];
  const openRelay = async (upstream) => {
    calls.push(['open', upstream]);
    if (fail === 'throw') throw new Error('no port');
    if (fail === 'off') return null;
    return { url: LOOPBACK, release: () => calls.push(['release', upstream]) };
  };
  return { calls, openRelay };
}

test('the claude process gets the port of Clodex with wirescope behind it, and nothing else in its environment changes', async () => {
  const direct = fakeCli();
  await plan(direct, { over: { proxyBase: async () => null } }).desk.ensure();
  const bare = direct.children[0].opts.env;
  assert.deepStrictEqual(Object.keys(bare).filter((k) => /ANTHROPIC|KEY|TOKEN/.test(k)), []);
  const rows = [
    ['through the port', async () => 'http://127.0.0.1:7800', {}, { ANTHROPIC_BASE_URL: LOOPBACK }, [['open', ROUTE]], { via: 'wirescope', route: ROUTE }],
    ['port off, as for a seat', async () => 'http://127.0.0.1:7800', { fail: 'off' }, { ANTHROPIC_BASE_URL: ROUTE }, [['open', ROUTE]], { via: 'wirescope', route: ROUTE }],
    ['port failing, as for a seat', async () => 'http://127.0.0.1:7800', { fail: 'throw' }, { ANTHROPIC_BASE_URL: ROUTE }, [['open', ROUTE]], { via: 'wirescope', route: ROUTE }],
    ['proxy setting off or proxy down', async () => null, {}, {}, [], { via: 'direct' }],
    ['the check throws', async () => { throw new Error('probe down'); }, {}, {}, [], { via: 'direct' }],
  ];
  for (const [name, proxyBase, link, added, opened_, event] of rows) {
    const cli = fakeCli();
    const r = relays(link);
    const w = plan(cli, { over: { proxyBase, openRelay: r.openRelay } });
    await w.desk.ensure();
    assert.deepStrictEqual(cli.children[0].opts.env, { ...bare, CLAUDE_CONFIG_DIR: path.join(w.home, 'claude-home'), ...added }, name);
    assert.deepStrictEqual(r.calls, opened_, name);
    assert.deepStrictEqual(w.logs.filter((e) => e.kind === 'route'), [{ kind: 'route', proc: 'desk', ...event }], name);
    assert.ok(!JSON.stringify(w.logs).includes('/tok/'), `${name}: the port token is in no log line`);
    assert.ok(!('ANTHROPIC_BASE_URL' in w.versions[0][1]), name);
  }
});

test('the port entry is given up when the process exits, when its start is refused, and when no process is made', async () => {
  const over = (r) => ({ proxyBase: async () => 'http://127.0.0.1:7800', openRelay: r.openRelay });
  const all = [['open', ROUTE], ['release', ROUTE]];
  const ended = relays();
  const cli = fakeCli();
  const w = plan(cli, { over: over(ended) });
  await w.desk.ensure();
  assert.deepStrictEqual(ended.calls, [['open', ROUTE]]);
  await w.desk.stop();
  assert.deepStrictEqual(ended.calls, all);
  const unborn = relays();
  await assert.rejects(plan(fakeCli(), { over: { ...over(unborn), spawn: () => { throw new Error('spawn EBADF'); } } }).desk.ensure(), /EBADF/);
  assert.deepStrictEqual(unborn.calls, all);
  const late = relays();
  const gone = fakeCli();
  let box = null;
  box = plan(gone, { over: { ...over(late), openRelay: async (u) => { const l = await late.openRelay(u); box.sup.dispose(); return l; } } });
  await assert.rejects(box.desk.ensure(), (e) => e.code === 'disposed');
  assert.deepStrictEqual([late.calls, gone.children.length], [all, 0]);
});

test('with a route present, a key variable still refuses the start and any other key source still stops it', async () => {
  const over = (r) => ({ proxyBase: async () => 'http://127.0.0.1:7800', openRelay: r.openRelay });
  for (const [name, env, bad] of [['key', { ANTHROPIC_API_KEY: 'made-up' }, 'ANTHROPIC_API_KEY'], ['token', { ANTHROPIC_AUTH_TOKEN: 'made-up' }, 'ANTHROPIC_AUTH_TOKEN'], ['base', { ANTHROPIC_BASE_URL: 'http://elsewhere' }, 'ANTHROPIC_BASE_URL']]) {
    const cli = fakeCli();
    const r = relays();
    const home = path.join(mkTmpRoot('assistant-plan-key-'), 'h');
    const backend = createPlanBackend({
      bin: '/bin/claude', home, spawnSync: () => ({ stdout: '2.1.355' }), envOf: (o) => ({ PATH: '/bin', ...(o.channel.CLODEX_INTENT_CRED ? env : {}) }),
    });
    const w = plan(cli, { over: { ...over(r), backend } });
    await assert.rejects(w.desk.ensure(), (e) => e.code === 'needs' && e.needs === 'key-source' && e.message === `The Assistant refused to run, because the environment for the Claude CLI holds an API key variable (${bad}).`);
    assert.deepStrictEqual([name, cli.children.length, r.calls], [name, 0, [['open', ROUTE], ['release', ROUTE]]]);
  }
  for (const source of ['ANTHROPIC_API_KEY', 'apiKeyHelper', undefined]) {
    const cli = fakeCli({ quiet: QUIET.map((o) => (o.subtype === 'init' ? { ...o, apiKeySource: source } : o)) });
    const r = relays();
    const w = plan(cli, { over: over(r) });
    await assert.rejects(w.desk.ensure(), (e) => e.code === 'needs' && e.needs === 'key-source' && e.message.includes(`key source: ${source}`));
    assert.strictEqual(cli.children[0].opts.env.ANTHROPIC_BASE_URL, LOOPBACK);
    assert.deepStrictEqual(r.calls, [['open', ROUTE], ['release', ROUTE]]);
  }
});

test('each recorded shape of a lost connection is a network failure, and no recorded API fault is one', async () => {
  const faults = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e10-faults.json'), 'utf8'));
  const other502 = { ...LOST['behind-the-clodex-port'].result, result: 'API Error: 502 Bad Gateway' };
  const rows = [
    ...['refused', 'reset', 'mid-answer', 'behind-the-clodex-port'].map((n) => [n, lostLines(n), true]),
    ...['401', '429-plan', '429-plain', '529'].map((n) => [n, [...faults[n].events, faults[n].result], false]),
    ['a 502 from further on', [other502], false],
    ['an answer that quotes one', [{ ...ANSWER[ANSWER.length - 1], result: LOST['behind-the-clodex-port'].result.result, api_error_status: 502 }], false],
  ];
  for (const [name, lines, network] of rows) {
    const p = proc(fakeCli({ answers: [lines] }));
    await p.start();
    await p.setMessages([]);
    assert.strictEqual((await p.turn('hi', 'ctx')).network, network, name);
  }
});

test('a plan turn that loses the proxy is retried once on a new process with the same marker, and never when it may have acted', async () => {
  for (const shape of ['refused', 'behind-the-clodex-port']) {
    const bases = ['http://127.0.0.1:7800', null, null];
    const cli = fakeCli({ answers: [lostLines(shape), ANSWER] });
    const r = relays();
    const w = plan(cli, { over: { proxyBase: async () => bases.shift(), openRelay: r.openRelay } });
    await w.desk.setMessages(PAIR, { marker: 'feed' });
    const got = await w.desk.turn('hi', 'ctx', { retry: () => true });
    assert.deepStrictEqual([got.text, got.isError, got.network], ['done', false, false], shape);
    assert.deepStrictEqual(cli.children[1].lines[1], cli.children[0].lines[1], shape);
    assert.deepStrictEqual(w.logs.filter((e) => e.kind === 'route').slice(0, 3).map((e) => [e.via, e.retried]), [['wirescope', undefined], ['restart', true], ['direct', undefined]], shape);
    assert.deepStrictEqual(r.calls, [['open', ROUTE], ['release', ROUTE]], shape);
    assert.strictEqual(w.desk.status().proc, 'starting', `${shape}: the next process is on its way`);
    await until(() => w.desk.status().proc === 'idle');

    const acted = fakeCli({ answers: [lostLines(shape), ANSWER] });
    const x = plan(acted, { over: { proxyBase: async () => 'http://127.0.0.1:7800', openRelay: relays().openRelay } });
    await x.desk.setMessages([]);
    const lost = await x.desk.turn('hi', 'ctx', { retry: () => false });
    assert.deepStrictEqual([lost.isError, lost.text], [true, 'desk lost its connection to wirescope mid-turn; not retried, since the turn made a call that may have acted'], shape);
    assert.deepStrictEqual(acted.children.map((c) => c.lines.filter((l) => l.shouldQuery !== false).length), [1], shape);
  }
});

test('a plan turn whose route is lost ends in one error without waiting out the retries of the CLI, is no stop of the account, and the next message is answered', async () => {
  const links = [];
  const timers = [];
  const live = ['http://127.0.0.1:7800', null, 'http://127.0.0.1:7800'];
  let hang = true;
  const cli = fakeCli({ answers: [[], ANSWER], onTurn: () => (hang ? new Promise(() => {}) : undefined) });
  const w = plan(cli, {
    over: {
      proxyBase: async () => (live.length > 1 ? live.shift() : live[0]), routeLostMs: 700, interruptWaitMs: 800,
      setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: (t) => { if (timers.includes(t)) timers.splice(timers.indexOf(t), 1); },
      openRelay: async (upstream, link) => { links.push({ upstream, ...link }); return { url: LOOPBACK, release: () => {} }; },
    },
  });
  const fire = (ms) => { for (const t of timers.filter((x) => x.ms === ms)) { timers.splice(timers.indexOf(t), 1); t.fn(); } };
  await w.desk.setMessages([]);
  assert.deepStrictEqual(links.map((l) => [l.upstream, l.quota]), [[ROUTE, true]]);
  const failed = w.desk.turn('hi', 'ctx', { retry: () => true }).catch((e) => e);
  await until(() => cli.children[0].lines.some((l) => l.type === 'user' && l.shouldQuery !== false));
  links[0].onLost();
  fire(700);
  await until(() => timers.some((t) => t.ms === 800));
  fire(800);
  const err = await failed;
  assert.deepStrictEqual([err.code, err.message], ['route-lost', ROUTE_LOST_TEXT]);
  assert.deepStrictEqual(cli.kills, [[7000, 'SIGTERM']]);
  assert.deepStrictEqual(w.backend.health.state(), { failed: null, credits: null });
  hang = false;
  await w.desk.setMessages([]);
  assert.strictEqual((await w.desk.turn('again', 'ctx')).text, 'done');
  assert.deepStrictEqual(w.logs.filter((e) => e.kind === 'route').slice(0, 3).map((e) => [e.via, e.retried]), [['wirescope', undefined], ['restart', false], ['wirescope', undefined]]);
});
