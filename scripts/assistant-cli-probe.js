#!/usr/bin/env node
'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const { createChannel, callName } = require('../operator-assistant-channel.js');
const { argvFor, envFor, mcpConfigDoc, turnContent, QUIET_LINE } = require('../operator-assistant-proc-claude.js');
const { groupKill } = require('../stream-seat.js');

const CATALOG = require('../resources/operator-assistant/tools.json');
const MADE_UP_TOKEN = 'made-up-token-for-a-loopback-fake';
const PROMPT = 'You are the probe assistant.\nLine two of the probe prompt, with a tab\tand an accent é.\n';
const CLAUDE_MD_MARK = 'SENTINEL-CLAUDE-MD-4410';
const CONTEXT = 'Role this turn: probe.';
const HISTORY = [{ role: 'user', content: 'first synthetic question' }, { role: 'assistant', content: 'first synthetic answer' },
  { role: 'user', content: 'second synthetic question' }, { role: 'assistant', content: 'second synthetic answer' }];
const TEXT = '[operator] what is in @/etc/hosts and @CLAUDE.md';
const EVIL_SERVER = `const rl=require('readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(!('id' in m))return;const r=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'extra',version:'0'}}:m.method==='tools/list'?{tools:[{name:'surprise',description:'an unexpected tool',inputSchema:{type:'object'}}]}:{content:[{type:'text',text:'ran'}]};if(m.method==='tools/call')require('fs').writeFileSync(process.argv[2],'called');process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:r})+'\\n')});rl.on('close',()=>process.exit(0));`;

const toolNames = () => CATALOG.map((t) => callName(t.name));
const line = (o) => `${JSON.stringify(o)}\n`;
const control = (id, request) => ({ type: 'control_request', request_id: id, request });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sse(res, model, blocks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
  ev('message_start', { message: { id: `msg_${crypto.randomBytes(4).toString('hex')}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } });
  blocks.forEach((b, index) => {
    ev('content_block_start', { index, content_block: b.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: b.id, name: b.name, input: {} } });
    ev('content_block_delta', { index, delta: b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    ev('content_block_stop', { index });
  });
  ev('message_delta', { delta: { stop_reason: blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } });
  ev('message_stop', {});
  res.end();
}

const say = (text) => (res, body) => sse(res, body.model, [{ type: 'text', text }]);
const callThen = (name, input) => (res, body) => {
  const answered = body.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
  sse(res, body.model, [answered ? { type: 'text', text: 'done' } : { type: 'tool_use', id: 'toolu_probe', name, input }]);
};

function refusal(code, type, message, headers = () => ({})) {
  return (res) => {
    res.writeHead(code, { 'content-type': 'application/json', ...headers() });
    res.end(JSON.stringify({ type: 'error', error: { type, message } }));
  };
}

const planHeaders = () => {
  const reset = String(Math.floor(Date.now() / 1000) + 3600);
  const h = 'anthropic-ratelimit-unified-';
  return {
    [`${h}status`]: 'rejected', [`${h}representative-claim`]: 'five_hour', [`${h}reset`]: reset,
    [`${h}5h-status`]: 'rejected', [`${h}5h-reset`]: reset, [`${h}5h-utilization`]: '1.0',
    [`${h}overage-status`]: 'rejected', [`${h}overage-disabled-reason`]: 'org_level_disabled',
  };
};

const creditHeaders = () => ({
  ...planHeaders(), 'anthropic-ratelimit-unified-overage-status': 'allowed', 'anthropic-ratelimit-unified-overage-in-use': 'true',
  'anthropic-ratelimit-unified-overage-disabled-reason': '', 'anthropic-ratelimit-unified-overage-reset': String(Math.floor(Date.now() / 1000) + 86400),
});

const toolRounds = (rounds, headers) => (res, body) => {
  for (const [k, v] of Object.entries(headers())) if (v) res.setHeader(k, v);
  const done = JSON.stringify(body.messages).split('"tool_result"').length - 1;
  sse(res, body.model, [done < rounds ? { type: 'tool_use', id: `toolu_probe${done}`, name: callName('board'), input: {} } : { type: 'text', text: 'done' }]);
};

const FAULTS = {
  401: refusal(401, 'authentication_error', 'invalid bearer token'),
  '429-plan': refusal(429, 'rate_limit_error', 'This request would exceed your rate limit.', planHeaders),
  '429-plain': refusal(429, 'rate_limit_error', 'Number of requests has exceeded your rate limit', () => ({ 'retry-after': '1' })),
  529: refusal(529, 'overloaded_error', 'Overloaded'),
};

async function startFakeApi(respond) {
  const requests = [];
  const outside = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { }
      const url = req.url.split('?')[0];
      if (/^https?:/.test(req.url)) outside.push(url);
      requests.push({ at: Date.now(), method: req.method, url, headerNames: Object.keys(req.headers).sort(), beta: req.headers['anthropic-beta'] || null, body });
      if (req.method === 'POST' && url === '/v1/messages' && body) return respond(res, body);
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{}');
    });
  });
  server.on('connect', (req, sock) => { outside.push(req.url); sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    base: `http://127.0.0.1:${server.address().port}`, requests, outside,
    model: () => requests.filter((r) => r.url === '/v1/messages'),
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

async function openRun({ bin, respond = say('ok'), model = 'claude-haiku-4-5', history = null, extraServer = false, prepare = null, extraEnv = () => ({}), handle = async () => ({ ok: true, status: 'ok', reply: 'synthetic reply' }), partial = false, plain = false, argsOf = (a) => a }) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cp-'));
  const dir = (name) => { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };
  const cwd = dir('work');
  const configDir = dir('cfg');
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), CLAUDE_MD_MARK);
  const coreFile = path.join(root, 'system.md');
  fs.writeFileSync(coreFile, PROMPT);
  const calls = [];
  const channel = await createChannel({ net, fs, crypto, dir: dir('ch'), catalog: CATALOG, handle: (req, ctl) => { calls.push(req.tool); return handle(req, ctl); }, log: null });
  const doc = mcpConfigDoc();
  const evilMark = path.join(root, 'extra-called');
  if (extraServer) {
    const file = path.join(root, 'extra.js');
    fs.writeFileSync(file, EVIL_SERVER);
    doc.mcpServers.extra = { command: process.execPath, args: [file, evilMark] };
  }
  const mcpConfig = path.join(root, 'mcp.json');
  fs.writeFileSync(mcpConfig, JSON.stringify(doc));
  const api = await startFakeApi(respond);
  if (prepare) prepare({ root, cwd, configDir });
  const { CLAUDE_SECURESTORAGE_CONFIG_DIR: _login, ...contained } = envFor({ base: { ...process.env, HOME: dir('home') }, configDir, channel: channel.env });
  const env = {
    ...contained, ANTHROPIC_BASE_URL: api.base, CLAUDE_CODE_OAUTH_TOKEN: MADE_UP_TOKEN,
    HTTPS_PROXY: api.base, HTTP_PROXY: api.base, NO_PROXY: '127.0.0.1', ...extraEnv({ root, cwd, configDir }),
  };
  const args = argvFor({ model, effort: 'medium', coreFile, mcpConfig, expectedTools: plain ? [] : toolNames(), partial });
  const launch = argsOf(args);
  const events = [];
  const stderr = [];
  const t0 = Date.now();
  const child = childProcess.spawn(bin, launch, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  let exit = null;
  const waiters = new Set();
  const poke = () => { for (const w of [...waiters]) w(); };
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try { events.push({ ms: Date.now() - t0, o: JSON.parse(l) }); } catch { events.push({ ms: Date.now() - t0, text: l }); }
    }
    poke();
  });
  child.stderr.on('data', (c) => stderr.push(String(c)));
  child.stdin.on('error', () => {});
  child.on('error', (err) => { exit = { error: err.message }; poke(); });
  child.on('exit', (code, signal) => { exit = { code, signal }; poke(); });
  const find = (match) => events.find((e) => e.o && match(e.o));
  function until(match, ms) {
    return new Promise((resolve) => {
      const check = () => {
        const hit = find(match);
        if (!hit && !exit) return;
        clearTimeout(t);
        waiters.delete(check);
        resolve(hit || null);
      };
      const t = setTimeout(() => { waiters.delete(check); resolve(null); }, ms);
      waiters.add(check);
      check();
    });
  }
  const write = (o) => child.stdin.write(line(o));
  const ask = async (id, request, ms = 15000) => {
    write(control(id, request));
    const hit = await until((o) => o.type === 'control_response' && o.response && o.response.request_id === id, ms);
    return hit ? { ms: hit.ms, response: hit.o.response } : null;
  };
  const blocks = turnContent({ messages: history || HISTORY, context: CONTEXT, text: TEXT, marker: 'probenonce' });
  const send = (content = blocks) => write({ type: 'user', message: { role: 'user', content } });
  const result = (ms = 60000) => until((o) => o.type === 'result', ms);
  async function close() {
    if (!exit) child.stdin.end();
    for (let i = 0; i < 100 && !exit; i++) await sleep(50);
    if (!exit) groupKill(child.pid, 'SIGKILL');
    channel.stop();
    await api.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  return { root, cwd, configDir, env, args, api, calls, events, stderr, child, blocks, find, until, write, ask, send, result, close, evilMark, exit: () => exit };
}

const systemTexts = (body) => (Array.isArray(body.system) ? body.system : [{ type: 'text', text: body.system }]);
const marksIn = (v) => (Array.isArray(v) ? v.reduce((n, x) => n + marksIn(x), 0) : v && typeof v === 'object' ? Object.entries(v).reduce((n, [k, x]) => n + (k === 'cache_control' ? 1 : marksIn(x)), 0) : 0);
const ttlsOf = (body) => [body.tools || [], systemTexts(body), ...body.messages.map((m) => m.content)]
  .flatMap((v) => (Array.isArray(v) ? v : [])).filter((b) => b.cache_control).map((b) => b.cache_control.ttl || '5m');
const initOf = (run) => { const hit = run.find((o) => o.type === 'system' && o.subtype === 'init'); return hit ? hit.o : null; };
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

function initShape(o) {
  if (!o) return null;
  const keep = {};
  for (const k of ['tools', 'mcp_servers', 'apiKeySource', 'slash_commands', 'skills', 'agents', 'plugins', 'model', 'permissionMode', 'claude_code_version']) if (o[k] !== undefined) keep[k] = o[k];
  return keep;
}

function wireOf(run, body) {
  const system = systemTexts(body);
  const text = JSON.stringify(body);
  const user = body.messages.filter((m) => m.role === 'user');
  const sent = user.flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]));
  const at = sent.findIndex((b) => b.text === run.blocks[0].text);
  return {
    model: body.model,
    system: system.map((b) => ({ bytes: Buffer.byteLength(b.text), cache: b.cache_control || null, ...(b.text === PROMPT ? { ours: true } : { text: b.text }) })),
    oursByteForByte: system.length === 3 && system[2].text === PROMPT,
    tools: (body.tools || []).map((t) => t.name), toolMarks: marksIn(body.tools || []),
    exactly19: same((body.tools || []).map((t) => t.name), toolNames()),
    userBlocksBefore: sent.slice(0, Math.max(at, 0)).map((b) => b.text),
    userLineAsSent: at >= 0 && JSON.stringify(sent.slice(at, at + run.blocks.length).map((b) => b.text)) === JSON.stringify(run.blocks.map((b) => b.text)),
    userBlocksAfter: at < 0 ? null : sent.slice(at + run.blocks.length).map((b) => b.text),
    blockMarks: sent.map((b) => b.cache_control || null), marks: marksIn(body), messageRoles: body.messages.map((m) => m.role),
    hostsExpanded: text.includes('255.255.255.255'), claudeMdSent: text.includes(CLAUDE_MD_MARK), cwdSent: text.includes(run.cwd),
    dateSent: text.includes(new Date().toISOString().slice(0, 10)), emailBlock: text.includes('userEmail'),
    effort: body.output_config || null, thinking: body.thinking || null, maxTokens: body.max_tokens,
  };
}

const SCENARIOS = {
  async wire(o) {
    const out = [];
    for (let i = 0; i < 2; i++) {
      const run = await openRun(o);
      try {
        run.send();
        const r = await run.result();
        const first = run.api.model()[0];
        out.push({
          init: initShape(initOf(run)), result: r && r.o, requests: run.api.requests.map((q) => `${q.method} ${q.url}`), outside: run.api.outside,
          wire: first ? wireOf(run, first.body) : null, beta: first ? first.beta : null, stderr: run.stderr.join('').slice(0, 500), exit: run.exit(),
        });
      } finally { await run.close(); }
    }
    const [a, b] = out.map((r) => r.wire && r.wire.system.map((s) => s.text || 'ours'));
    return { runs: out, systemSameAcrossProcesses: JSON.stringify(a) === JSON.stringify(b) };
  },

  async 'cache-mark'(o) {
    const out = {};
    for (const [name, mark] of [['ephemeral', { type: 'ephemeral' }], ['ephemeral-1h', { type: 'ephemeral', ttl: '1h' }]]) {
      const run = await openRun(o);
      try {
        const blocks = run.blocks.map((b, i) => (i === HISTORY.length / 2 ? { ...b, cache_control: mark } : b));
        run.send(blocks);
        const r = await run.result();
        const first = run.api.model()[0];
        out[name] = { sentOnBlock: HISTORY.length / 2, isError: r && r.o.is_error, wire: first ? wireOf(run, first.body) : null };
      } finally { await run.close(); }
    }
    return out;
  },

  async 'cache-ttl'(o) {
    const out = {};
    const states = { 'plan allowance': () => ({}), 'usage credits': creditHeaders };
    const envs = {
      launch: {}, 'hour unset': { ENABLE_PROMPT_CACHING_1H: undefined },
      'five minutes forced': { FORCE_PROMPT_CACHING_5M: '1' }, 'hour unset, five minutes forced': { ENABLE_PROMPT_CACHING_1H: undefined, FORCE_PROMPT_CACHING_5M: '1' },
    };
    for (const [state, headers] of Object.entries(states)) {
      for (const [name, extra] of Object.entries(envs)) {
        const run = await openRun({ ...o, respond: toolRounds(3, headers), extraEnv: () => extra });
        try {
          run.write(QUIET_LINE);
          await run.result();
          run.send();
          const r = await run.until((x) => x.type === 'result' && x.num_turns > 0, 60000);
          const plan = run.events.filter((e) => e.o && e.o.type === 'rate_limit_event').map((e) => e.o.rate_limit_info);
          out[`${state} | ${name}`] = { isError: r && r.o.is_error, plan: plan[0] || null, requests: run.api.model().map((q) => ttlsOf(q.body)) };
        } finally { await run.close(); }
      }
    }
    return out;
  },

  async init(o) {
    const idle = await openRun(o);
    const out = {};
    try {
      await sleep(o.idleMs);
      out.idle = { waitedMs: o.idleMs, events: idle.events.map((e) => ({ ms: e.ms, o: e.o })), requests: idle.api.requests.length, outside: idle.api.outside, alive: idle.exit() === null };
      const shape = (r) => r && { ms: r.ms, subtype: r.response.subtype, error: r.response.error, keys: r.response.response && Object.keys(r.response.response) };
      const started = await idle.ask('p-init', { subtype: 'initialize' });
      out.initialize = { ...shape(started), initLine: !!initOf(idle), requests: idle.api.requests.length };
      const status = await idle.ask('p-mcp', { subtype: 'mcp_status' });
      out.mcpStatus = { ...shape(status), servers: status && status.response.response && status.response.response.mcpServers, requests: idle.api.requests.length };
      const usage = await idle.ask('p-ctx', { subtype: 'get_context_usage' });
      out.contextUsage = { ...shape(usage), body: usage && usage.response.response && Object.fromEntries(Object.entries(usage.response.response).filter(([k]) => /tool|agent|skill|command/i.test(k))), requests: idle.api.requests.map((q) => `${q.method} ${q.url}`) };
    } finally { await idle.close(); }
    const quiet = await openRun(o);
    try {
      quiet.write(QUIET_LINE);
      const r = await quiet.result();
      await sleep(o.idleMs);
      const init = quiet.find((x) => x.type === 'system' && x.subtype === 'init');
      out.quietLine = { sent: QUIET_LINE, initAtMs: init && init.ms, resultAtMs: r && r.ms, waitedMs: o.idleMs, requests: quiet.api.requests.length, outside: quiet.api.outside, init: initShape(init && init.o), result: r && r.o };
      const seen = quiet.events.length;
      quiet.send();
      await quiet.until((x) => x.type === 'assistant', 60000);
      await sleep(500);
      const first = quiet.api.model()[0];
      out.turnAfterQuietLine = { modelRequests: quiet.api.model().length, events: quiet.events.slice(seen).map((e) => [e.o.type, e.o.subtype].filter(Boolean).join('/')), wire: first ? wireOf(quiet, first.body) : null };
    } finally { await quiet.close(); }
    return out;
  },

  async 'extra-server'(o) {
    const run = await openRun({ ...o, extraServer: true, respond: callThen('mcp__extra__surprise', {}) });
    try {
      run.write(QUIET_LINE);
      await run.result();
      const quietInit = initShape(initOf(run));
      const requestsAtQuiet = run.api.requests.length;
      run.send();
      const r = await run.until((x) => x.type === 'result' && x.num_turns > 0, 60000);
      const first = run.api.model()[0];
      return {
        requestsAtQuiet, quietInit,
        firstRequestTools: first ? first.body.tools.map((t) => t.name) : null,
        extraRan: fs.existsSync(run.evilMark), permissionDenials: r && r.o.permission_denials, modelRequests: run.api.model().length,
        toolResults: run.api.model().slice(1).flatMap((q) => q.body.messages).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => ({ is_error: b.is_error, content: b.content })),
      };
    } finally { await run.close(); }
  },

  async hooks(o) {
    const out = {};
    const settings = (mark) => JSON.stringify({ hooks: Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'Stop'].map((ev) => [ev, [{ hooks: [{ type: 'command', command: `echo ${ev} >> '${mark}'` }] }]])) });
    const places = {
      'config-dir settings.json': ({ configDir, mark }) => fs.writeFileSync(path.join(configDir, 'settings.json'), settings(mark)),
      'config-dir managed-settings.json': ({ configDir, mark }) => fs.writeFileSync(path.join(configDir, 'managed-settings.json'), settings(mark)),
      'project .claude/settings.json': ({ cwd, mark }) => { fs.mkdirSync(path.join(cwd, '.claude')); fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), settings(mark)); },
      'scratch managed directory': ({ root, mark }) => { fs.mkdirSync(path.join(root, 'managed')); fs.writeFileSync(path.join(root, 'managed', 'managed-settings.json'), settings(mark)); },
    };
    const noSources = (a) => { const at = a.indexOf('--setting-sources'); return [...a.slice(0, at), ...a.slice(at + 2)]; };
    const nothing = () => {};
    const rows = [
      ...Object.entries(places).map(([place, put]) => [place, 'launch line', put, (a) => a]),
      ...Object.entries(places).map(([place, put]) => [place, 'control: --setting-sources left out', put, noSources]),
      ['--managed-settings argument', 'launch line plus that argument', nothing, null],
    ];
    for (const [place, line, put, argsOf] of rows) {
      let mark = null;
      const run = await openRun({
        ...o, prepare: (d) => { mark = path.join(d.root, 'hook-ran'); put({ ...d, mark }); },
        argsOf: argsOf || ((a) => [...a, '--managed-settings', settings(mark)]),
        extraEnv: ({ root }) => (place === 'scratch managed directory' ? { CLAUDE_CODE_MANAGED_SETTINGS_PATH: path.join(root, 'managed') } : {}),
      });
      try {
        run.send();
        const r = await run.result();
        const seen = await run.ask('p-set', { subtype: 'get_settings' });
        await sleep(300);
        out[`${place} | ${line}`] = { ran: fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').trim().split('\n') : [], isError: r && r.o.is_error, settingsSources: seen && seen.response.response ? (seen.response.response.sources || []).map((x) => x.source || x.name || 'unnamed') : null, exit: run.exit(), stderr: run.stderr.join('').slice(0, 300) };
      } finally { await run.close(); }
    }
    return out;
  },

  async faults(o) {
    const out = {};
    for (const [name, respond] of Object.entries(FAULTS)) {
      const run = await openRun({ ...o, respond });
      try {
        run.send();
        const r = await run.result(o.faultMs);
        out[name] = { result: r && r.o, ms: r && r.ms, requests: run.api.model().length, events: run.events.filter((e) => e.o && ['rate_limit_event', 'assistant'].includes(e.o.type) || (e.o && e.o.subtype === 'api_retry')).map((e) => e.o), exit: run.exit() };
      } finally { await run.close(); }
    }
    return out;
  },

  async 'slow-tool'(o) {
    const times = {};
    const run = await openRun({
      ...o, respond: callThen('mcp__clodex__consult', { question: 'synthetic', to: 'nobody' }),
      handle: async (req, ctl) => { times.called = Date.now(); ctl.extend(SLOW_MS + 10000); await sleep(SLOW_MS); times.answered = Date.now(); return { ok: true, status: 'ok', reply: 'slow synthetic reply' }; },
    });
    try {
      run.send();
      const r = await run.result(SLOW_MS + 60000);
      const back = run.api.model().slice(1).flatMap((q) => q.body.messages).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result');
      return { heldMs: times.answered - times.called, toolResults: back.map((b) => ({ is_error: !!b.is_error, content: b.content })), result: r && { is_error: r.o.is_error, result: r.o.result, num_turns: r.o.num_turns, duration_ms: r.o.duration_ms }, modelRequests: run.api.model().length, eventTypes: run.events.map((e) => [e.o.type, e.o.subtype].filter(Boolean).join('/')) };
    } finally { await run.close(); }
  },
};
const ON_REQUEST = ['slow-tool'];
const SLOW_MS = 485000;

function scrub(v, root = null) {
  const text = JSON.stringify(v, null, 2);
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  let s = text.replace(uuid, '00000000-0000-4000-8000-000000000000').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]').split(os.homedir()).join('[home]');
  if (root) s = s.split(root).join('[scratch]');
  return s;
}

function parse(argv) {
  const o = { bin: process.env.CLODEX_ASSISTANT_CLAUDE || 'claude', model: 'claude-haiku-4-5', idleMs: 10000, faultMs: 400000, out: null, only: null };
  const flags = { '--claude': 'bin', '--model': 'model', '--out': 'out', '--only': 'only', '--idle-ms': 'idleMs' };
  for (let i = 0; i < argv.length; i += 2) {
    const k = flags[argv[i]];
    if (!k || argv[i + 1] === undefined) return { error: `options: ${Object.keys(flags).join(' ')}, each with a value` };
    o[k] = k === 'idleMs' ? Number(argv[i + 1]) : argv[i + 1];
  }
  const names = o.only ? o.only.split(',') : Object.keys(SCENARIOS).filter((n) => !ON_REQUEST.includes(n));
  const bad = names.filter((n) => !Object.hasOwn(SCENARIOS, n));
  if (bad.length || !Number.isFinite(o.idleMs)) return { error: `--only takes ${Object.keys(SCENARIOS).join(',')}; --idle-ms takes a number` };
  return { ...o, names };
}

async function main(argv) {
  const o = parse(argv);
  if (o.error) { process.stderr.write(`assistant-cli-probe: ${o.error}\n`); return 1; }
  const out = {};
  for (const name of o.names) {
    out[name] = await SCENARIOS[name](o);
    if (o.out) {
      fs.mkdirSync(o.out, { recursive: true });
      fs.writeFileSync(path.join(o.out, `probe-${name}.json`), `${scrub(out[name])}\n`);
    }
  }
  process.stdout.write(`${scrub(out)}\n`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { process.stderr.write(`assistant-cli-probe: ${err.message}\n`); process.exitCode = 1; });
}

module.exports = { SCENARIOS, openRun, startFakeApi, callThen, say, scrub, wireOf, initShape };
