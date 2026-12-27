#!/usr/bin/env node
'use strict';

const nodeFs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const records = require('./clodex-records.js');
const { createConversation, renderEntry, MODEL, EFFORT, CORE_FILE } = require('../operator-assistant-chat.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { parseArgs, readKey, childEnvFor, checkClodent } = require('../operator-assistant-launch.js');
const headlessLock = require('../headless-lock.js');
const { groupKill } = require('../stream-seat.js');
const { createRouting, routerHandle, startRouter, processAsk, ROUTER_MODEL } = require('../operator-assistant-routing.js');
const { BOX_HOLD_STEP, NAME_RE: TEAM_RE } = require('../operator-assistant-events.js');
const { createTeamReads } = require('../ticket-activity.js');
const { createPlanBackend } = require('../operator-assistant-backend-plan.js');

const EXIT_WAIT_MS = 10000;
const KILL_WAIT_MS = 2000;
const EXIT_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
const TICKET_POLL_MS = 30 * 1000;
const NO_ROUTER = '--no-router';
const SUBMIT_RE = /^\/submit\s+(\S+)\s+([\s\S]+)$/;
const STOP_RE = /^\/stop\s+(\S+)$/;
const EVENT_RE = /^\/event\s+(\S+)\s+(t\d+)$/;
const BENCH_EVENTS = Object.freeze({
  escalated: { step: 'review: spawn' },
  'permission-hold': { seat: 'bench' },
  'permission-released': { seat: 'bench' },
  'box-hold': { kind: 'verify-hold', step: BOX_HOLD_STEP },
});
const SUBMIT_POLL_MS = 500;
const BOARD_NO_SEAT_OUTPUT = 'a bench board has no live seats, so no seat output is read';
const BOARD_NO_SEAT_FILES = 'a bench board has no live seats, so no seat files are read';
const BOARD_NO_INBOX = 'a bench board has no inbox';

function splitOption(argv, flag, what) {
  const i = argv.indexOf(flag);
  if (i < 0) return { argv, value: null };
  const value = argv[i + 1];
  if (value === undefined || value.startsWith('--')) return { error: `${flag} needs ${what}` };
  return { argv: [...argv.slice(0, i), ...argv.slice(i + 2)], value };
}

function splitTools(argv) {
  const tools = splitOption(argv, '--tools', 'a team name');
  if (tools.error) return tools;
  const board = splitOption(tools.argv, '--board', 'a board file');
  if (board.error) return board;
  if (tools.value !== null && board.value !== null) return { error: '--board and --tools cannot be used together' };
  return { argv: board.argv, team: tools.value, board: board.value };
}

function splitBackend(argv) {
  const b = splitOption(argv, '--backend', 'plan or api');
  if (b.error) return b;
  if (b.value !== null && b.value !== 'plan' && b.value !== 'api') return { error: '--backend takes plan or api' };
  return { argv: b.argv, plan: b.value === 'plan' };
}

function watchSignals(stop) {
  const cut = { name: null, code: () => (cut.name ? 128 + os.constants.signals[cut.name] : 0) };
  cut.hit = new Promise((resolve) => {
    const onSignal = (name) => {
      if (cut.name) return;
      cut.name = name;
      stop();
      resolve();
    };
    for (const name of EXIT_SIGNALS) process.on(name, onSignal);
    cut.off = () => { for (const name of EXIT_SIGNALS) process.removeListener(name, onSignal); };
  });
  return cut;
}

async function drain({ home, live, exited, waitMs }) {
  const file = path.join(home, 'proc.json');
  const left = () => {
    const pids = new Set(live);
    try {
      const { hostPid, ...rows } = JSON.parse(nodeFs.readFileSync(file, 'utf8'));
      if (hostPid === process.pid) for (const row of Object.values(rows)) if (row && row.pid > 0) pids.add(row.pid);
    } catch { }
    return [...pids];
  };
  const gone = async (ms) => {
    const deadline = Date.now() + ms;
    while (left().length && Date.now() < deadline) {
      await new Promise((r) => { const t = setTimeout(r, deadline - Date.now()); exited.push(() => { clearTimeout(t); r(); }); });
    }
    return !left().length;
  };
  if (await gone(waitMs)) return;
  for (const pid of left()) groupKill(pid, 'SIGKILL');
  await gone(KILL_WAIT_MS);
}

function planVersion(backend, env) {
  try { return backend.preflight({ env }); } catch (err) { return { needs: 'key-source', message: err.message }; }
}

function readBoard(file, fs) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return { error: `--board ${file}: ${err.code || err.message}` }; }
  let b;
  try { b = JSON.parse(text); } catch { return { error: `--board ${file}: not JSON` }; }
  if (!b || typeof b !== 'object' || typeof b.team !== 'string' || !TEAM_RE.test(b.team)) return { error: `--board ${file}: no team name` };
  if (!Array.isArray(b.tickets)) return { error: `--board ${file}: no tickets list` };
  return { board: b };
}

const TIME_KEY_RE = /^(at|[a-zA-Z]+At)$/;

function shiftTimes(v, by) {
  if (Array.isArray(v)) return v.map((x) => shiftTimes(x, by));
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = TIME_KEY_RE.test(k) && Number.isFinite(x) ? x + by : shiftTimes(x, by);
  return out;
}

function toNow(tickets, nowMs) {
  const ats = tickets.flatMap((t) => (Array.isArray(t.events) ? t.events : [])).map((e) => e && e.at).filter(Number.isFinite);
  return ats.length ? shiftTimes(tickets, nowMs - Math.max(...ats)) : tickets;
}

function boardSource(board, root, nowMs) {
  const rows = toNow(board.tickets.filter((t) => t && typeof t === 'object' && !Array.isArray(t)), nowMs);
  const seats = (Array.isArray(board.seats) ? board.seats : []).filter((s) => s && typeof s.name === 'string').map((s) => ({ ...s, team: board.team }));
  const manifest = { name: board.team, root, lead: typeof board.lead === 'string' ? board.lead : null, roles: {}, roster: seats.map((s) => ({ seat: s.name, role: typeof s.role === 'string' ? s.role : null })) };
  const ticketsStore = { read: (r) => (r === root ? rows : []), withArchive: (_r, list) => list };
  return { manifest, rows, ticketsStore, sessions: () => seats };
}

function boardEvents(manifest, rows) {
  const seen = [];
  let save = null;
  const { createTicketEvents } = require('../ticket-events.js');
  const events = createTicketEvents({ store: { onSave: (fn) => { save = fn; return () => {}; } }, teamsOfRoot: () => [manifest.name], now: () => 0 });
  events.on((ev) => seen.push(ev));
  save(manifest.root, rows);
  events.dispose();
  return seen.sort((a, b) => a.at - b.at);
}

function toolLines(e) {
  if (e.kind === 'act') return [{ text: `act ${e.verb || '?'} ${e.state}${e.gate ? ` (${e.gate})` : ''}${e.to ? ` to ${e.to.seat}` : ''}`, dim: true }];
  return (Array.isArray(e.tools) ? e.tools : []).map((t) => ({ text: `tool ${t.tool} · ${t.bytes} B · ${t.ok ? 'ok' : 'refused'}`, dim: true }));
}

const SCRIPT_LEAVES_OUT = Object.freeze(['teamOfSeat', 'transcriptPath', 'tailMessages', 'notifications', 'templateView', 'archivedSeats']);

function localPortDeps({ ticketsStore, loadManifest, fs, recordsRoot, hostInfo, sessions = () => [], teamsDir = null }) {
  return { ticketsStore, loadManifest, sessions, execFile: require('child_process').execFile, fs, path, recordsLib: records, recordsRoot, hostInfo, teamReads: createTeamReads({ ticketsStore, loadManifest, teamsDir, fs, path, execFile: require('child_process').execFile }) };
}

async function runTools({ team: toolsTeam, boardFile, o, env, input, output, print, fail, tty, version, noRouter, pollTimers, openStore, backend = null, exitWaitMs }) {
  const fs = require('fs');
  const { createService } = require('../operator-assistant-service.js');
  const { createTeamManifest } = require('../team-manifest.js');
  const { createLocalPorts, NO_SOURCE, unavailable } = require('../operator-assistant-ports.js');
  const { createTicketEvents } = require('../ticket-events.js');
  const checkoutHost = { name: 'Clodex', version: require('../package.json').version, startedAt: Date.now(), node: os.hostname(), packaged: false, note: 'this checkout, not a running app' };
  let team;
  let manifest;
  let local;
  let seed = [];
  let ticketEvents = null;
  let poller = null;
  if (boardFile !== null) {
    const read = readBoard(boardFile, fs);
    if (read.error) return fail(read.error);
    const src = boardSource(read.board, path.resolve(__dirname, '..'), Date.now());
    team = read.board.team;
    manifest = src.manifest;
    const loadManifest = (name) => (name === team ? manifest : null);
    local = {
      ...createLocalPorts(localPortDeps({ ticketsStore: src.ticketsStore, loadManifest, fs, recordsRoot: o.records, hostInfo: () => checkoutHost, sessions: src.sessions })),
      seatOutput: async () => unavailable(BOARD_NO_SEAT_OUTPUT), seatFiles: async () => unavailable(BOARD_NO_SEAT_FILES), inbox: async () => unavailable(BOARD_NO_INBOX),
    };
    seed = boardEvents(manifest, src.rows);
  } else {
    team = toolsTeam;
    const base = env.CLODEX_HOME || path.join(os.homedir(), '.clodex');
    try { manifest = createTeamManifest({ fs, clodexHome: base }).loadManifest(team); } catch (err) { return fail(`--tools ${team}: ${err.message}`); }
    const ticketsStore = openStore({ fs, path, clodexHome: base, warn: () => {} });
    const loadManifest = (name) => (name === team ? manifest : null);
    local = {
      ...createLocalPorts(localPortDeps({ ticketsStore, loadManifest, fs, recordsRoot: o.records, hostInfo: () => checkoutHost })),
      seats: async () => NO_SOURCE, seatOutput: async () => NO_SOURCE, seatFiles: async () => NO_SOURCE, inbox: async () => NO_SOURCE, seatTeam: () => null,
    };
    const saved = new Set();
    ticketEvents = createTicketEvents({ store: { onSave: (fn) => { saved.add(fn); return () => saved.delete(fn); } }, teamsOfRoot: (root) => (root === manifest.root ? [team] : []) });
    const pollBoard = () => {
      const rows = ticketsStore.read(manifest.root);
      for (const fn of [...saved]) fn(manifest.root, rows);
    };
    pollBoard();
    poller = pollTimers.setInterval(pollBoard, TICKET_POLL_MS);
    if (poller && typeof poller.unref === 'function') poller.unref();
  }
  const stopLive = () => {
    if (poller !== null) pollTimers.clearInterval(poller);
    if (ticketEvents) ticketEvents.dispose();
  };
  const live = new Set();
  const exited = [];
  const halt = { why: null, now: () => {} };
  const bench = new Set();
  const benchEvent = (name, ticket) => {
    if (!Object.prototype.hasOwnProperty.call(BENCH_EVENTS, name)) return `event: one of ${Object.keys(BENCH_EVENTS).join(', ')}`;
    const ev = { root: manifest.root, team, ticket, kind: name, by: 'bench', at: Date.now(), ...BENCH_EVENTS[name] };
    for (const fn of [...bench]) fn(ev);
    return `event: ${ev.kind} queued for ${team} ${ticket}`;
  };
  const service = createService({
    home: o.home, accountDir: o.accountDir, bin: o.clodent, recordsRoot: o.records, records,
    ...(backend ? { readKey: () => ({ key: null }) } : {}),
    ports: { local },
    deliverAsOperator: (seat, text, { ref } = {}) => { print(`would deliver to ${seat} (ref ${ref}): ${text}`, { dim: true }); return { ok: true, status: 'delivered' }; },
    resolveLead: async (t) => (t === team ? manifest.lead || null : null),
    ticketOf: (q) => local.ticket(q),
    hasTeam: (t) => t === team,
    listTeams: () => [team],
    onTicketEvent: (fn) => { bench.add(fn); const off = ticketEvents ? ticketEvents.on(fn) : () => {}; return () => { bench.delete(fn); off(); }; },
    broadcast: (e) => { for (const l of [...renderEntry(e), ...toolLines(e)]) print(l.text, l); },
    force: backend ? { enabled: true, acting: 'off', phone: false, reviewEveryMin: 0, backend: 'plan' } : { enabled: true, acting: 'dry', phone: true, backend: 'api' },
    routerOptions: noRouter ? { ask: null } : {},
    surface: 'terminal',
    supervisorOptions: {
      env, ...(backend ? { backend } : {}),
      log: (e) => {
        if (backend && ['refused', 'fault', 'standby-failed'].includes(e.kind)) print(`${e.kind} ${e.fault || ''} ${e.message || e.raw || ''}`, { dim: true });
        if (backend && e.kind === 'refused') { halt.why = e.message; halt.now(); }
        if (e.kind === 'spawn') live.add(e.pid);
        if (e.kind === 'exit') { live.delete(e.pid); exited.splice(0).forEach((r) => r()); }
      },
    },
  });
  const st = service.state();
  if (st.readOnly) {
    stopLive();
    service.dispose();
    return fail(`another assistant holds ${path.join(o.home, 'service.lock')} (pid ${st.holder && st.holder.pid}); stop it first`);
  }
  print(`Assistant (${backend ? `claude ${version} on the plan` : `clodent ${version}`}) with tools for team ${team}, acting ${backend ? 'off' : 'dry'}. Just type; /help lists the commands.${st.current ? ` Current topic: ${st.current}.` : ''}`, { dim: true });
  if (boardFile !== null) {
    for (const ev of seed) for (const fn of [...bench]) fn(ev);
    print(`board ${boardFile}: team ${team}, ${seed.length} ticket events offered to the queue`, { dim: true });
  }
  const rl = readline.createInterface({ input, output, terminal: tty, prompt: '> ' });
  if (tty) rl.prompt();
  halt.now = () => rl.close();
  const cut = watchSignals(() => rl.close());
  const sent = [];
  try {
    for await (const line of rl) {
      if (line.trim() === '/quit') break;
      const submitted = SUBMIT_RE.exec(line.trim());
      const stopping = STOP_RE.exec(line.trim());
      const benched = EVENT_RE.exec(line.trim());
      if (benched) {
        print(benchEvent(benched[1], benched[2]), { dim: true });
      } else if (stopping) {
        sent.push(service.stopRequest({ requestId: stopping[1], surface: 'terminal' }).then((r) => {
          print(r.ok ? `stop ${r.requestId}: ${r.status}` : `refused: ${r.code}${r.detail ? ` (${r.detail})` : ''}`, { dim: true });
        }));
      } else if (submitted) {
        const r = service.submit({ requestId: submitted[1], text: submitted[2], surface: 'web' });
        print(r.ok ? `submit ${r.requestId}: ${r.status}` : `refused: ${r.code}${r.detail ? ` (${r.detail})` : ''}`, { dim: true });
      } else if (backend && line.trim() === '/review') {
        print('refused: reviews do not run on the plan backend', { dim: true });
      } else if (line.trim() === '/review') {
        sent.push(service.review().then((r) => {
          if (!r.ok) print(`refused: ${r.code}${r.detail ? ` (${r.detail})` : ''}`);
          else if (!r.reviewed.length) print('review: no member has queued events', { dim: true });
          else for (const x of r.reviewed) print(`review: ${x.member} ${x.outcome}`, { dim: true });
        }));
      } else if (line.trim()) {
        sent.push(service.send({ text: line }).then((r) => { if (!r.ok) print(`refused: ${r.code}${r.detail ? ` (${r.detail})` : ''}`); }));
      }
      if (tty) rl.prompt();
    }
    await Promise.race([Promise.all(sent), cut.hit]);
    while (!cut.name && (service.phoneSnapshot().busy || []).length) await new Promise((r) => setTimeout(r, SUBMIT_POLL_MS));
  } finally {
    rl.close();
    stopLive();
    await service.abort();
    service.dispose();
    await drain({ home: o.home, live, exited, waitMs: exitWaitMs });
    cut.off();
  }
  return halt.why ? fail(`stopped: ${halt.why}`) : cut.code();
}

async function main(rawArgv, { input = process.stdin, output = process.stdout, errput = process.stderr, env = process.env, pollTimers = { setInterval, clearInterval }, exitWaitMs = EXIT_WAIT_MS, openStore = (deps) => require('../tickets-store.js').createTicketsStore(deps) } = {}) {
  const fail = (line) => { errput.write(`assistant-chat: ${line}\n`); return 1; };
  const chosen = splitBackend(rawArgv);
  if (chosen.error) return fail(chosen.error);
  const split = splitTools(chosen.argv);
  if (split.error) return fail(split.error);
  if (chosen.plan && (split.team === null || !split.argv.includes('--home'))) return fail('--backend plan needs --tools <team> and --home: it does not run in the app\'s own home');
  if (split.board !== null && !split.argv.includes('--home')) return fail('--board needs --home: a bench board must not queue events in the app\'s own home');
  const noRouter = split.argv.includes(NO_ROUTER);
  const argv = split.argv.filter((a) => a !== NO_ROUTER);
  const args = parseArgs(argv, env);
  if (args.error) return fail(args.error);
  const o = args.options;
  const tty = !!output.isTTY;
  const print = (text, { dim } = {}) => output.write(dim && tty ? `\x1b[2m${text}\x1b[0m\n` : `${text}\n`);
  if (chosen.plan) {
    const bin = env.CLODEX_ASSISTANT_CLAUDE || 'claude';
    const backend = createPlanBackend({ bin, home: o.home });
    const pre = planVersion(backend, env);
    if (pre.needs) return fail(pre.message);
    return runTools({ team: split.team, boardFile: null, o: { ...o, clodent: bin }, env, input, output, print, fail, tty, version: pre.version, noRouter: true, pollTimers, openStore, backend, exitWaitMs });
  }
  const k = readKey(o.accountDir);
  if (k.error) return fail(k.error);
  const clodentHome = path.join(o.home, 'clodent-home');
  const { ANTHROPIC_API_KEY: _key, ...plainEnv } = childEnvFor(k.key, env);
  const v = checkClodent(o.clodent, { ...plainEnv, CLODENT_HOME: clodentHome });
  if (v.error) return fail(v.error);
  if (split.team !== null || split.board !== null) return runTools({ team: split.team, boardFile: split.board, o, env, input, output, print, fail, tty, version: v.version, noRouter, pollTimers, openStore, exitWaitMs });
  const lockArgs = { file: path.join(o.home, 'service.lock'), cmdline: () => null };
  require('fs').mkdirSync(o.home, { recursive: true, mode: 0o700 });
  const held = headlessLock.acquireLock(lockArgs);
  if (held.action !== 'take') return fail(`another assistant holds ${lockArgs.file} (pid ${held.pid}); stop it first`);
  const live = new Set();
  const exited = [];
  const supervisor = createSupervisor({
    home: o.home, accountDir: o.accountDir, bin: o.clodent, model: MODEL, effort: EFFORT, coreFile: CORE_FILE, env,
    log: (e) => {
      if (e.kind === 'spawn') live.add(e.pid);
      if (e.kind === 'exit') { live.delete(e.pid); exited.splice(0).forEach((r) => r()); }
    },
  });
  const routing = createRouting({
    home: o.home, ask: noRouter ? null : processAsk(() => routerHandle(supervisor, { home: o.home, model: ROUTER_MODEL })),
  });
  if (!noRouter) startRouter(supervisor, { home: o.home, model: ROUTER_MODEL });
  const chat = createConversation({
    home: o.home, recordsRoot: o.records, records, supervisor, secret: k.key, routing,
    onEntry: (e) => { for (const l of renderEntry(e)) print(l.text, l); },
  });
  print(`Assistant (clodent ${v.version}). Just type; /help lists the commands.${chat.current ? ` Current topic: ${chat.current}.` : ''}`, { dim: true });
  const rl = readline.createInterface({ input, output, terminal: tty, prompt: '> ' });
  if (tty) rl.prompt();
  const cut = watchSignals(() => rl.close());
  try {
    const sent = [];
    for await (const line of rl) {
      if (line.trim() === '/quit') { await chat.handle(line); break; }
      sent.push(chat.handle(line));
      if (tty) rl.prompt();
    }
    await Promise.race([Promise.all(sent), cut.hit]);
  } finally {
    rl.close();
    await chat.close();
    const pid = supervisor.status().desk.pid;
    if (pid) live.add(pid);
    supervisor.dispose();
    headlessLock.releaseLock(lockArgs);
    await drain({ home: o.home, live, exited, waitMs: exitWaitMs });
    cut.off();
  }
  return cut.code();
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    process.stderr.write(`assistant-chat: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, localPortDeps, watchSignals, drain, SCRIPT_LEAVES_OUT };
