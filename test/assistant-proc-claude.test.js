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
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { createService } = require('../operator-assistant-service.js');
const { createPlanBackend } = require('../operator-assistant-backend-plan.js');
const { createProc, argvFor, turnContent, initMisses, QUIET_LINE, LOGIN_TEXT } = require('../operator-assistant-proc-claude.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'stream-claude-plan');
const recorded = (file) => fs.readFileSync(path.join(FIXTURES, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const TOOLS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'host', 'activity', 'cost', 'releases', 'request_status', 'message_lead', 'holds', 'answer_permission', 'consult', 'hand_over', 'propose_assignment'].map((n) => `mcp__clodex__${n}`);
const TURN = recorded('e1-turn.jsonl');
const EXTRA = recorded('e1-extra-server.jsonl');
const [QUIET, ANSWER] = [TURN.slice(0, 2), TURN.slice(2)];
const PAIR = [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }];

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
    { type: 'text', text: '<<nonce exchange 1: message>>\nq1\n<<nonce exchange 1: your answer>>\na1\n<<nonce end of exchange 1>>' },
    { type: 'text', text: '[host] Context for this turn only:\nctx' },
    { type: 'text', text: 'hi' },
  ] } });
  assert.deepStrictEqual(r, {
    text: 'done', isError: false, stopReason: 'end_turn', usage: ANSWER[ANSWER.length - 1].usage, costUsd: ANSWER[ANSWER.length - 1].total_cost_usd, costBasis: 'list',
    model: 'claude-haiku-4-5', numRequests: 2, ms: 0, budgetStop: false, network: false, plan: { status: 'allowed', isUsingOverage: false },
  });
  assert.deepStrictEqual(turnContent({ messages: [], context: 'c', text: 't', nonce: 'n' }).map((b) => b.text), ['[host] Context for this turn only:\nc', 't']);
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
  for (const bad of [null, [PAIR[0]], [PAIR[1], PAIR[0]], [PAIR[0], { role: 'assistant', content: [] }]]) await assert.rejects(p.setMessages(bad), /pairs of text/);
});

test('is_error decides failure although the subtype says success, and each recorded fault is named', async () => {
  const faults = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'e10-faults.json'), 'utf8'));
  const want = { 401: ['login', LOGIN_TEXT], '429-plan': ['limit', /^Your Claude plan's 5-hour limit is reached\. It resets at \d\d:\d\d\.$/], '429-plain': ['transient', 'Claude is busy; try again in a minute.'], 529: ['transient', 'Claude is busy; try again in a minute.'] };
  assert.deepStrictEqual(Object.keys(faults).sort(), Object.keys(want).sort());
  for (const [name, [fault, text]] of Object.entries(want)) {
    const { events, result } = faults[name];
    assert.deepStrictEqual([name, result.subtype, result.is_error], [name, 'success', true]);
    const p = proc(fakeCli({ answers: [[...events, result]] }));
    await p.start();
    await p.setMessages([]);
    const r = await p.turn('hi', 'ctx');
    assert.deepStrictEqual([name, r.isError, r.fault, r.raw], [name, true, fault, result.result]);
    if (text instanceof RegExp) assert.match(r.text, text); else assert.strictEqual(r.text, text);
    assert.strictEqual(Number.isFinite(r.resetsAt), name === '429-plan');
  }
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
  assert.deepStrictEqual([r.isError, r.costUsd, r.text, r.fault], [true, 0.002, '', undefined]);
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
    DISABLE_AUTOUPDATER: '1', ENABLE_TOOL_SEARCH: 'false', MCP_TOOL_TIMEOUT: '510000', MCP_TIMEOUT: '30000',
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

test('the tool socket refuses a call until the tool list of that session is validated', async () => {
  const root = mkTmpRoot('ap-');
  const home = path.join(root, 'h');
  const board = [];
  const got = {};
  const call = (c) => request({ sockPath: c.opts.env.CLODEX_INTENT_SOCK, payload: { cred: c.opts.env.CLODEX_INTENT_CRED, tool: 'board', args: {} }, timeoutMs: 4000 }).then((r) => r.res);
  const cli = fakeCli({
    beforeQuiet: async (c) => { if (!got.early) got.early = await call(c); },
    onTurn: async (c) => { got.during = await call(c); },
  });
  fs.mkdirSync(path.join(root, 'rec', 'clodex', 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rec', 'clodex', 'records', 'clodex-20261201-aaaa.md'), 'id: clodex-20261201-aaaa\nscope: clodex\nnode: murmur\nwriter: clodex-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n');
  const svc = createService({
    home, bin: '/bin/claude', accountDir: path.join(root, 'none'), recordsRoot: path.join(root, 'rec'), records, readKey: () => ({ key: null }),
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
  } finally { svc.dispose(); }
});
