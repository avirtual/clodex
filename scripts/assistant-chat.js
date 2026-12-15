#!/usr/bin/env node
'use strict';

const path = require('path');
const readline = require('readline');

const records = require('./clodex-records.js');
const { createConversation, renderEntry, MODEL, EFFORT, CORE_FILE } = require('../operator-assistant-chat.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { parseArgs, readKey, childEnvFor, checkClodent } = require('../operator-assistant-launch.js');
const headlessLock = require('../headless-lock.js');
const { createRouting, routerHandle, startRouter, processAsk, ROUTER_MODEL } = require('../operator-assistant-routing.js');
const { BOX_HOLD_STEP } = require('../operator-assistant-events.js');

const EXIT_WAIT_MS = 10000;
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

function splitTools(argv) {
  const i = argv.indexOf('--tools');
  if (i < 0) return { argv, team: null };
  const team = argv[i + 1];
  if (team === undefined || team.startsWith('--')) return { error: '--tools needs a team name' };
  return { argv: [...argv.slice(0, i), ...argv.slice(i + 2)], team };
}

function toolLines(e) {
  if (e.kind === 'act') return [{ text: `act ${e.verb || '?'} ${e.state}${e.gate ? ` (${e.gate})` : ''}${e.to ? ` to ${e.to.seat}` : ''}`, dim: true }];
  return (Array.isArray(e.tools) ? e.tools : []).map((t) => ({ text: `tool ${t.tool} · ${t.bytes} B · ${t.ok ? 'ok' : 'refused'}`, dim: true }));
}

const SCRIPT_LEAVES_OUT = Object.freeze(['teamOfSeat', 'transcriptPath', 'tailMessages', 'notifications']);

function localPortDeps({ ticketsStore, loadManifest, fs, recordsRoot, hostInfo }) {
  return { ticketsStore, loadManifest, sessions: () => [], execFile: require('child_process').execFile, fs, path, recordsLib: records, recordsRoot, hostInfo };
}

async function runTools({ team, o, env, input, output, print, fail, tty, version, noRouter, pollTimers }) {
  const fs = require('fs');
  const os = require('os');
  const { createService } = require('../operator-assistant-service.js');
  const { createTeamManifest } = require('../team-manifest.js');
  const { createTicketsStore } = require('../tickets-store.js');
  const { createLocalPorts, NO_SOURCE } = require('../operator-assistant-ports.js');
  const { createTicketEvents } = require('../ticket-events.js');
  const base = env.CLODEX_HOME || path.join(os.homedir(), '.clodex');
  let manifest;
  try { manifest = createTeamManifest({ fs, clodexHome: base }).loadManifest(team); } catch (err) { return fail(`--tools ${team}: ${err.message}`); }
  const ticketsStore = createTicketsStore({ fs, path, clodexHome: base, warn: () => {} });
  const loadManifest = (name) => (name === team ? manifest : null);
  const checkoutHost = { name: 'Clodex', version: require('../package.json').version, startedAt: Date.now(), node: os.hostname(), packaged: false, note: 'this checkout, not a running app' };
  const local = {
    ...createLocalPorts(localPortDeps({ ticketsStore, loadManifest, fs, recordsRoot: o.records, hostInfo: () => checkoutHost })),
    seats: async () => NO_SOURCE, seatOutput: async () => NO_SOURCE, seatFiles: async () => NO_SOURCE, inbox: async () => NO_SOURCE, seatTeam: () => null,
  };
  const saved = new Set();
  const ticketEvents = createTicketEvents({ store: { onSave: (fn) => { saved.add(fn); return () => saved.delete(fn); } }, teamsOfRoot: (root) => (root === manifest.root ? [team] : []) });
  const pollBoard = () => {
    const rows = ticketsStore.read(manifest.root);
    for (const fn of [...saved]) fn(manifest.root, rows);
  };
  pollBoard();
  const poller = pollTimers.setInterval(pollBoard, TICKET_POLL_MS);
  if (poller && typeof poller.unref === 'function') poller.unref();
  const live = new Set();
  const exited = [];
  const bench = new Set();
  const benchEvent = (name, ticket) => {
    if (!Object.prototype.hasOwnProperty.call(BENCH_EVENTS, name)) return `event: one of ${Object.keys(BENCH_EVENTS).join(', ')}`;
    const ev = { root: manifest.root, team, ticket, kind: name, by: 'bench', at: Date.now(), ...BENCH_EVENTS[name] };
    for (const fn of [...bench]) fn(ev);
    return `event: ${ev.kind} queued for ${team} ${ticket}`;
  };
  const service = createService({
    home: o.home, accountDir: o.accountDir, bin: o.clodent, recordsRoot: o.records, records,
    ports: { local },
    deliverAsOperator: (seat, text, { ref } = {}) => { print(`would deliver to ${seat} (ref ${ref}): ${text}`, { dim: true }); return { ok: true, status: 'delivered' }; },
    resolveLead: async (t) => (t === team ? manifest.lead || null : null),
    ticketOf: (q) => local.ticket(q),
    hasTeam: (t) => t === team,
    listTeams: () => [team],
    onTicketEvent: (fn) => { bench.add(fn); const off = ticketEvents.on(fn); return () => { bench.delete(fn); off(); }; },
    broadcast: (e) => { for (const l of [...renderEntry(e), ...toolLines(e)]) print(l.text, l); },
    force: { enabled: true, acting: 'dry', phone: true },
    routerOptions: noRouter ? { ask: null } : {},
    surface: 'terminal',
    supervisorOptions: {
      env,
      log: (e) => {
        if (e.kind === 'spawn') live.add(e.pid);
        if (e.kind === 'exit') { live.delete(e.pid); exited.splice(0).forEach((r) => r()); }
      },
    },
  });
  const st = service.state();
  if (st.readOnly) {
    pollTimers.clearInterval(poller);
    ticketEvents.dispose();
    service.dispose();
    return fail(`another assistant holds ${path.join(o.home, 'service.lock')} (pid ${st.holder && st.holder.pid}); stop it first`);
  }
  print(`Assistant (clodent ${version}) with tools for team ${team}, acting dry. Just type; /help lists the commands.${st.current ? ` Current topic: ${st.current}.` : ''}`, { dim: true });
  const rl = readline.createInterface({ input, output, terminal: tty, prompt: '> ' });
  if (tty) rl.prompt();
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
    await Promise.all(sent);
    while ((service.phoneSnapshot().busy || []).length) await new Promise((r) => setTimeout(r, SUBMIT_POLL_MS));
  } finally {
    rl.close();
    pollTimers.clearInterval(poller);
    ticketEvents.dispose();
    await service.abort();
    service.dispose();
    const deadline = Date.now() + EXIT_WAIT_MS;
    while (live.size && Date.now() < deadline) {
      await new Promise((r) => { exited.push(r); const t = setTimeout(r, deadline - Date.now()); t.unref(); });
    }
  }
  return 0;
}

async function main(rawArgv, { input = process.stdin, output = process.stdout, errput = process.stderr, env = process.env, pollTimers = { setInterval, clearInterval } } = {}) {
  const fail = (line) => { errput.write(`assistant-chat: ${line}\n`); return 1; };
  const split = splitTools(rawArgv);
  if (split.error) return fail(split.error);
  const noRouter = split.argv.includes(NO_ROUTER);
  const argv = split.argv.filter((a) => a !== NO_ROUTER);
  const args = parseArgs(argv, env);
  if (args.error) return fail(args.error);
  const o = args.options;
  const k = readKey(o.accountDir);
  if (k.error) return fail(k.error);
  const clodentHome = path.join(o.home, 'clodent-home');
  const { ANTHROPIC_API_KEY: _key, ...plainEnv } = childEnvFor(k.key, env);
  const v = checkClodent(o.clodent, { ...plainEnv, CLODENT_HOME: clodentHome });
  if (v.error) return fail(v.error);
  const tty = !!output.isTTY;
  const print = (text, { dim } = {}) => output.write(dim && tty ? `\x1b[2m${text}\x1b[0m\n` : `${text}\n`);
  if (split.team) return runTools({ team: split.team, o, env, input, output, print, fail, tty, version: v.version, noRouter, pollTimers });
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
  try {
    const sent = [];
    for await (const line of rl) {
      if (line.trim() === '/quit') { await chat.handle(line); break; }
      sent.push(chat.handle(line));
      if (tty) rl.prompt();
    }
    await Promise.all(sent);
  } finally {
    rl.close();
    await chat.close();
    const pid = supervisor.status().desk.pid;
    if (pid) live.add(pid);
    supervisor.dispose();
    headlessLock.releaseLock(lockArgs);
    const deadline = Date.now() + EXIT_WAIT_MS;
    while (live.size && Date.now() < deadline) {
      await new Promise((r) => { exited.push(r); const t = setTimeout(r, deadline - Date.now()); t.unref(); });
    }
  }
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    process.stderr.write(`assistant-chat: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, localPortDeps, SCRIPT_LEAVES_OUT };
