'use strict';

const fs = require('fs');
const readline = require('readline');
const { isDeepStrictEqual } = require('util');
const path = require('path');
const { CliError, EXIT } = require('./errors');
const out = require('./output');
const imp = require('./import');
const { validateEntry } = require('./contexts');
const enroll = require('./wire-enroll');
const D = require('./deploy');
const { checkPin, fingerprintOf } = require('./ssh-pin');
const sseGuard = require('./sse-guard');
const { parseDuration } = require('./args');
const R = require('./resources');
const { VERSION } = require('./help');

const NODE_IS_LOCAL = 'node is a LOCAL record (the contexts file), not a wire resource — node verbs run in clodexctl, not over the wire';

async function info({ client, printer, flags }) {
  const hello = await client.get('/api/peer/hello', 'info');
  if (flags.json) printer.json(hello);
  else printer.line(out.renderInfo(hello));
}

async function get({ client, ctx, printer, flags, args, io = {} }) {
  const target = R.parseTarget(args, 'get');
  if (target.resource === 'nodes') throw new CliError(EXIT.USAGE, NODE_IS_LOCAL);
  const label = R.ctxLabel(ctx, flags);
  if (flags.subresource != null) {
    return getSubresource({ client, ctx, printer, flags, label, target, io });
  }
  if (target.resource === 'sessions') {
    if (target.name) return getSession({ client, printer, flags, name: target.name, label });
    return getSessions({ client, printer, flags });
  }
  if (target.resource === 'workspaces') {
    if (target.name) throw new CliError(EXIT.USAGE, 'get workspaces takes no name (try: describe workspace <name>)');
    return getWorkspaces({ client, printer, flags, label });
  }
  if (target.resource === 'docs' && target.name) {
    return describeNodeResource({
      client, printer, label, plural: 'docs', singular: 'doc', name: target.name, flags,
    });
  }
  if (NODE_LISTS[target.resource]) {
    if (target.name) {
      throw new CliError(EXIT.USAGE,
        `get ${target.plural} takes no name (try: describe ${target.singular} ${target.name})`);
    }
    return getNodeResource({ client, printer, flags, label, plural: target.plural, singular: target.singular });
  }
  if (target.resource === 'catalogs') {
    if (target.name) throw new CliError(EXIT.USAGE, 'get catalogs takes no name');
    return getCatalogs({ client, printer, flags });
  }
  if (target.resource === 'offers') {
    if (target.name) throw new CliError(EXIT.USAGE, 'get offers takes no name');
    return getOffers({ client, printer, flags, label });
  }
  if (target.resource === 'testjobs') {
    if (target.name) throw new CliError(EXIT.USAGE, 'get testjobs takes no name');
    return getTestjobs({ client, printer, flags, label });
  }
  throw new CliError(EXIT.USAGE, `get ${target.plural} is not supported (try: describe ${target.singular} <name>)`);
}

const NODE_LISTS = {
  peers: { key: 'peers', plain: 'renderPeers', wide: 'renderPeersWide' },
  teams: { key: 'teams', plain: 'renderTeams', wide: 'renderTeams' },
  tickets: { key: 'tickets', plain: 'renderTickets', wide: 'renderTicketsWide' },
  sandboxes: { key: 'sandboxes', plain: 'renderSandboxes', wide: 'renderSandboxes' },
  agents: { key: 'agents', plain: 'renderAgents', wide: 'renderAgentsWide' },
  docs: { key: 'docs', plain: 'renderDocs', wide: 'renderDocs' },
  worktrees: { key: 'worktrees', plain: 'renderWorktrees', wide: 'renderWorktreesWide', nameKey: 'path' },
};

const TICKET_ID_RE = /^t\d+$/;
const TICKET_STATES = ['open', 'done', 'cancelled', 'all'];

function ticketQuery(flags) {
  const parts = [];
  if (flags.team != null) parts.push(`team=${encodeURIComponent(String(flags.team))}`);
  const state = ticketState(flags);
  if (state != null) parts.push(`state=${encodeURIComponent(state)}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

function ticketState(flags) {
  if (flags.state == null) return flags.json ? null : 'open';
  const want = String(flags.state);
  if (!TICKET_STATES.includes(want)) {
    throw new CliError(EXIT.USAGE, `unknown ticket state: ${want} (${TICKET_STATES.join('|')})`);
  }
  return want;
}

function docsQuery(flags) {
  if (flags.query == null || String(flags.query).trim() === '') return '';
  const parts = [`q=${encodeURIComponent(String(flags.query))}`];
  if (flags.limit != null) parts.push(`limit=${parseIntOr(flags.limit, 'limit')}`);
  return `?${parts.join('&')}`;
}

function worktreeQuery(flags) {
  if (flags.repo == null || String(flags.repo) === '') {
    throw new CliError(EXIT.USAGE, 'get worktrees needs --repo DIR');
  }
  return `?repo=${encodeURIComponent(path.resolve(String(flags.repo)))}`;
}

function requireTicketId(id) {
  if (!TICKET_ID_RE.test(id)) throw new CliError(EXIT.USAGE, `not a ticket id: ${id} (ids look like t42)`);
  return id;
}

function ambiguousTicket(e, id) {
  const candidates = e && e.body && e.body.candidates;
  if (!Array.isArray(candidates) || !candidates.length) return e;
  return new CliError(EXIT.USAGE, `ticket ${id} exists in teams: ${candidates.join(', ')} — add --team`);
}

async function getNodeResource({ client, printer, flags, label, plural, singular }) {
  const spec = NODE_LISTS[plural];
  let query = '';
  if (plural === 'tickets') query = ticketQuery(flags);
  if (plural === 'worktrees') query = worktreeQuery(flags);
  if (plural === 'docs') query = docsQuery(flags);
  const searching = plural === 'docs' && query !== '';
  await R.requireResource(client, plural, 'list', label);
  const body = await client.get(`/api/${plural}${query}`, `get ${plural}`);
  const rows = body[searching ? 'hits' : spec.key] || [];
  if (flags.json) { printer.json(body); return; }
  if (flags.output === 'name') {
    const named = spec.nameKey ? rows.map((r) => ({ name: r && r[spec.nameKey] })) : rows;
    printer.line(out.renderNames(singular, named));
    return;
  }
  if (searching) { printer.line(out.renderDocHits(rows)); return; }
  printer.line(out[flags.output === 'wide' ? spec.wide : spec.plain](rows));
}

async function getSessions({ client, printer, flags }) {
  const body = await client.get('/api/sessions', 'get sessions');
  const all = body.sessions || [];
  const rows = filterWorkspace(all, flags);
  if (flags.json) { printer.json(rows === all ? body : { ...body, sessions: rows }); return; }
  if (flags.output === 'name') { printer.line(out.renderNames('session', rows)); return; }
  if (flags.output === 'wide') { printer.line(out.renderSessionsWide(rows)); return; }
  printer.line(out.renderSessions(rows));
}

function filterWorkspace(sessions, flags) {
  if (flags.workspace == null) return sessions;
  const want = String(flags.workspace);
  return sessions.filter((s) => s.workspace === want);
}

async function getSession({ client, printer, flags, name, label }) {
  await R.requireResource(client, 'sessions', 'get', label);
  const body = await client.get(`/api/sessions/${encodeURIComponent(name)}`, 'get session');
  const session = body.session || {};
  if (flags.json) { printer.json(body); return; }
  if (flags.output === 'name') { printer.line(out.renderNames('session', [session])); return; }
  if (flags.output === 'wide') { printer.line(out.renderSessionsWide([session])); return; }
  printer.line(out.renderSessions([session]));
}

const SESSION_SUBRESOURCES = ['skills', 'args', 'transcript', 'profile'];
const PROFILE_SUB = 'memory/profile';

function profilePath(name) {
  return `/api/sessions/${encodeURIComponent(name)}/${PROFILE_SUB}`;
}

function requireProfileSub(flags, verb) {
  const sub = String(flags.subresource);
  if (sub !== 'profile') throw new CliError(EXIT.USAGE, `${verb} session --subresource takes only profile (got ${sub})`);
}

function printProfile(printer, flags, body) {
  if (flags.json) printer.json(body);
  else printer.line(out.renderProfile(body));
}

async function getSubresource({ client, ctx, printer, flags, label, target, io }) {
  const sub = String(flags.subresource);
  if (target.resource !== 'sessions') {
    throw new CliError(EXIT.USAGE, `--subresource is only valid on get session (not ${target.plural})`);
  }
  if (!SESSION_SUBRESOURCES.includes(sub)) {
    throw new CliError(EXIT.USAGE, `unknown subresource: ${sub} (${SESSION_SUBRESOURCES.join('|')})`);
  }
  const name = requireName(target.name, `get session --subresource ${sub}`);
  if (sub === 'transcript') return logsSession({ client, ctx, printer, flags: { ...flags, follow: false }, args: [name], io });
  if (sub === 'profile') {
    await R.requireResource(client, 'sessions', 'get', label, PROFILE_SUB);
    printProfile(printer, flags, await client.get(profilePath(name), 'get session --subresource profile'));
    return;
  }
  await R.requireResource(client, 'sessions', 'get', label, sub);
  const body = await client.get(`/api/sessions/${encodeURIComponent(name)}/${sub}`, `get session --subresource ${sub}`);
  printer.json(body);
}

async function getWorkspaces({ client, printer, flags, label }) {
  await R.requireResource(client, 'workspaces', 'list', label);
  const body = await client.get('/api/workspaces', 'get workspaces');
  const workspaces = body.workspaces || [];
  if (flags.json) { printer.json(body); return; }
  if (flags.output === 'name') { printer.line(out.renderNames('workspace', workspaces)); return; }
  printer.line(out.renderWorkspaces(workspaces));
}

async function getCatalogs({ client, printer, flags }) {
  const body = await client.get('/api/catalogs', 'get catalogs');
  if (flags.json) { printer.json(body); return; }
  printer.line(out.renderDescribe(body.catalogs || {}));
}

async function getOffers({ client, printer, flags, label }) {
  await R.requireResource(client, 'offers', 'list', label);
  const body = await client.get('/api/offers', 'get offers');
  if (flags.json) { printer.json(body); return; }
  printer.line(out.renderOffers(body));
}

async function getTestjobs({ client, printer, flags, label }) {
  await R.requireResource(client, 'testjobs', 'list', label);
  const body = await client.get('/api/testjobs', 'get testjobs');
  if (flags.json) { printer.json(body); return; }
  printer.line(out.renderTestjobs(body));
}

async function describe({ client, ctx, printer, flags, args }) {
  const target = R.parseTarget(args, 'describe');
  if (target.resource === 'nodes') throw new CliError(EXIT.USAGE, NODE_IS_LOCAL);
  const label = R.ctxLabel(ctx, flags);
  if (target.resource === 'catalogs') {
    await R.requireResource(client, 'catalogs', 'get', label);
    const body = await client.get('/api/catalogs', 'describe catalogs');
    printer.line(out.renderDescribe(body.catalogs || {}));
    return;
  }
  if (target.resource === 'offers') throw new CliError(EXIT.USAGE, 'describe offers is not supported (try: get offers)');
  if (target.resource === 'testjobs') throw new CliError(EXIT.USAGE, 'describe testjobs is not supported (try: get testjobs)');
  if (target.resource === 'sessions') {
    const name = requireName(target.name, 'describe session');
    await R.requireResource(client, 'sessions', 'get', label, 'describe');
    const body = await client.get(`/api/sessions/${encodeURIComponent(name)}/describe`, 'describe session');
    if (flags.json) { printer.json(body); return; }
    printer.line(out.describeSession(body));
    return;
  }
  if (NODE_DESCRIBERS[target.resource]) {
    return describeNodeResource({ client, printer, label, plural: target.plural, singular: target.singular, name: target.name, flags });
  }
  if (NODE_LISTS[target.resource]) {
    throw new CliError(EXIT.USAGE,
      `describe ${target.singular} is not supported (try: get ${target.plural})`);
  }
  const name = target.name;
  if (!name) throw new CliError(EXIT.USAGE, 'describe workspace needs a name');
  await R.requireResource(client, 'workspaces', 'list', label);
  const body = await client.get('/api/workspaces', 'describe workspace');
  const ws = (body.workspaces || []).find((w) => w.name === name || w.id === name);
  if (!ws) throw new CliError(EXIT.NOTFOUND, `describe workspace failed: no workspace ${name}`);
  printer.line(out.renderDescribe(ws));
}

const NODE_DESCRIBERS = {
  peers: { key: 'peer', render: 'describePeer' },
  teams: { key: 'team', render: 'describeTeam' },
  tickets: { key: 'ticket', render: 'renderDescribe' },
  sandboxes: { key: 'sandbox', render: 'describeSandbox' },
  agents: { key: 'agent', render: 'describeAgent' },
  docs: { key: 'doc', render: 'describeDoc' },
};

async function describeNodeResource({ client, printer, label, plural, singular, name, flags }) {
  if (name == null || name === '') throw new CliError(EXIT.USAGE, `describe ${singular} needs a name`);
  const want = name;
  const spec = NODE_DESCRIBERS[plural];
  let query = '';
  if (plural === 'tickets') {
    requireTicketId(want);
    query = flags.team != null ? `?team=${encodeURIComponent(String(flags.team))}` : '';
  }
  if (plural === 'docs' && flags.section != null && String(flags.section) !== '') {
    query = `?section=${encodeURIComponent(String(flags.section))}`;
  }
  await R.requireResource(client, plural, 'get', label);
  let body;
  try {
    body = await client.get(`/api/${plural}/${encodeURIComponent(want)}${query}`, `describe ${singular}`);
  } catch (e) {
    throw plural === 'tickets' ? ambiguousTicket(e, want) : e;
  }
  if (flags.json) { printer.json(body); return; }
  printer.line(out[spec.render](body[spec.key] || {}));
}

async function apiResources({ client, ctx, printer, flags }) {
  const label = R.ctxLabel(ctx, flags);
  const doc = await R.fetchResources(client);
  if (!doc) await R.failUpgrade(client, 'resources', 'get', label);
  if (flags.json) { printer.json(doc); return; }
  printer.line(out.renderResources(doc.resources || []));
}

async function version({ client, printer, flags, dial = (fn) => fn(client) }) {
  if (!flags.json) printer.line(VERSION);
  let hello;
  try {
    hello = await dial((c) => c.get('/api/peer/hello', 'version'));
  } catch (e) {
    if (!(e instanceof CliError) || e.exitCode !== EXIT.CONNECT) throw e;
    const reason = e.message;
    if (flags.json) { printer.json({ client: VERSION, server: null, error: reason }); return; }
    printer.line(`node: unreachable (${reason})`);
    return;
  }
  const host = hello.host || '?';
  const ver = hello.version || '?';
  if (flags.json) { printer.json({ client: VERSION, server: { host, version: ver } }); return; }
  printer.line(`Server: ${host} ${ver}`);
}

const SINCE_FORMS = '--since takes a duration (30s|10m|2h|7d) or an ISO-8601 instant';

function resolveSince(value, now) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) throw new CliError(EXIT.USAGE, SINCE_FORMS);
  const ms = parseDuration(raw);
  if (ms != null) return new Date(now() - ms).toISOString();
  if (Number.isFinite(Date.parse(raw))) return raw;
  throw new CliError(EXIT.USAGE, `bad --since "${raw}" — ${SINCE_FORMS}`);
}

function filterAfter(messages, after) {
  if (!after) return messages;
  const floor = Date.parse(after);
  if (!Number.isFinite(floor)) return messages;
  return messages.filter((m) => {
    if (m.ts == null) return true;
    const t = Date.parse(m.ts);
    return !Number.isFinite(t) || t >= floor;
  });
}

async function logs(bundle) {
  if (bundle.args[0] === 'node') return logsNode({ ...bundle, args: bundle.args.slice(1) });
  if (bundle.args[0] === 'testjob') return logsTestjob({ ...bundle, args: bundle.args.slice(1) });
  return logsSession(bundle);
}

async function logsTestjob({ client, ctx, printer, flags, args }) {
  if (!args[0]) throw new CliError(EXIT.USAGE, 'logs testjob needs a job id');
  if (args.length > 1) throw new CliError(EXIT.USAGE, `logs testjob: unexpected argument "${args[1]}"`);
  if (flags.follow) throw new CliError(EXIT.USAGE, 'logs testjob does not follow');
  const tail = flags.tail ? parseIntOr(flags.tail, 'tail') : null;
  await R.requireResource(client, 'testjobs', 'get', R.ctxLabel(ctx, flags), 'output');
  const stream = flags.stderr ? 'stderr' : 'stdout';
  const body = await client.get(`/api/testjobs/${encodeURIComponent(args[0])}/output?stream=${stream}`, 'logs testjob');
  if (flags.json) { printer.json(body); return; }
  printer.line(out.renderTestjobOutput(body, { tail }));
}

async function logsSession({ client, ctx, printer, flags, args, io = {} }) {
  const name = requireName(args[0], 'logs');
  const after = flags.since == null ? null : resolveSince(flags.since, io.now || Date.now);
  await R.requireResource(client, 'sessions', 'get', R.ctxLabel(ctx, flags), 'transcript');
  const q = new URLSearchParams();
  if (flags.tail) q.set('limit', String(parseIntOr(flags.tail, 'tail')));
  if (after) q.set('after', after);
  const qs = q.toString();
  const body = await client.get(`${transcriptPath(name)}${qs ? `?${qs}` : ''}`, 'logs');
  const unfiltered = body.messages || [];
  const messages = filterAfter(unfiltered, after);
  if (flags.follow) return logsFollow({ client, printer, flags, name, initial: body, messages, unfiltered, io });
  if (flags.json) printer.json({ ...body, messages });
  else printer.line(out.renderTranscript(messages, { timestamps: !!flags.timestamps }));
}

const NODE_LOG_LINE_TS = /^(\S+)\s/;

function nodeLineAfter(line, floor) {
  const m = NODE_LOG_LINE_TS.exec(line);
  if (!m) return true;
  const t = Date.parse(m[1]);
  return !Number.isFinite(t) || t >= floor;
}

async function logsNode({ client, ctx, printer, flags, args, io = {} }) {
  if (args.length) throw new CliError(EXIT.USAGE, `logs node: unexpected argument "${args[0]}"`);
  if (flags.follow) throw new CliError(EXIT.USAGE, 'logs node does not follow');
  const after = flags.since == null ? null : resolveSince(flags.since, io.now || Date.now);
  await R.requireResource(client, 'node/logs', 'get', R.ctxLabel(ctx, flags));
  const limit = flags.tail ? parseIntOr(flags.tail, 'tail') : 100;
  const body = await client.get(`/api/node/logs?limit=${encodeURIComponent(Math.min(limit, 500))}`, 'logs node');
  let lines = body.lines || [];
  if (after) {
    const floor = Date.parse(after);
    if (Number.isFinite(floor)) lines = lines.filter((l) => nodeLineAfter(l, floor));
  }
  if (flags.json) { printer.json({ lines }); return; }
  for (const l of lines) printer.line(l);
}

const REANCHOR_AFTER_EMPTY_PAGES = 2;

async function logsFollow({ client, printer, flags, name, initial, messages, unfiltered, io }) {
  const stamps = { timestamps: !!flags.timestamps };
  if (flags.json) { for (const m of messages) printer.json(m); }
  else if (messages.length) printer.line(out.renderTranscript(messages, stamps));

  const anchor = unfiltered || messages;
  let lastSeq = lastSeqOf(anchor);
  let legacyCount = lastSeq < 0 ? anchor.length : 0;
  let emptyPages = 0;
  let refetching = false;           // coalesce overlapping activity frames
  let pending = false;

  const emit = (fresh) => {
    if (!fresh.length) return;
    if (flags.json) { for (const m of fresh) printer.json(m); }
    else printer.line(out.renderTranscript(fresh, stamps));
  };

  const reanchor = async () => {
    let tail;
    try { tail = await client.get(`${transcriptPath(name)}?limit=1`, 'logs -f (reanchor)'); }
    catch { return; }
    const seq = lastSeqOf(tail.messages);
    if (seq >= 0 && seq < lastSeq) lastSeq = seq;
    emptyPages = 0;
  };

  const refetch = async () => {
    if (refetching) { pending = true; return; }
    refetching = true;
    try {
      const after = await client.get(`${transcriptPath(name)}?since=${lastSeq + 1}&limit=500`, 'logs -f (refetch)');
      const page = after.messages || [];
      const seq = lastSeqOf(page);
      if (!page.length) {
        if (++emptyPages >= REANCHOR_AFTER_EMPTY_PAGES) await reanchor();
      } else if (seq < 0) {
        emit(page.slice(legacyCount));
        legacyCount = page.length;
      } else {
        emptyPages = 0;
        lastSeq = Math.max(lastSeq, seq);
        emit(page);
      }
    } catch {
    } finally {
      refetching = false;
      if (pending) { pending = false; refetch(); }
    }
  };

  return new Promise((resolve, reject) => {
    let done = false;
    const term = io.tty || null;
    let offSignal = null;
    const finish = (err) => {
      if (done) return;
      done = true;
      try { if (offSignal) offSignal(); } catch {}
      try { guard.close(); } catch {}
      if (err) reject(err); else resolve();
    };
    const onSig = () => finish(null);
    if (term && term.onSignal) offSignal = term.onSignal(onSig);
    else { process.on('SIGINT', onSig); process.on('SIGTERM', onSig); process.on('SIGHUP', onSig); offSignal = () => { process.off('SIGINT', onSig); process.off('SIGTERM', onSig); process.off('SIGHUP', onSig); }; }

    const seam = io.followGuard || {};
    const guard = sseGuard.openGuarded(client, '/api/events', 'logs -f (events)', {
      staleMs: sseGuard.STALE_MS,
      backoff: seam.backoff || sseGuard.BACKOFF,
      timers: seam.timers || { setTimeout, clearTimeout },
      // On (re)connect, silently advance the cursor so a reconnect
      // never re-prints old lines (no gap markers in v1).
      onOpen: async () => {
        const snap = await client.get(`${transcriptPath(name)}?since=${lastSeq + 1}&limit=500`, 'logs -f (resnapshot)');
        const seen = snap.messages || [];
        if (!seen.length) return;
        emptyPages = 0;
        const seq = lastSeqOf(seen);
        if (seq < 0) legacyCount = seen.length;
        else lastSeq = Math.max(lastSeq, seq);
      },
      onEvent: (event, data) => {
        if (event !== 'activity' || !data || data.name !== name) return;
        refetch();
      },
      onGiveUp: (err) => finish(err),
    });
  });
}

function lastSeqOf(msgs) {
  const list = msgs || [];
  const last = list.length ? list[list.length - 1] : null;
  return last && Number.isFinite(last.seq) ? last.seq : -1;
}

const QUERY_KINDS = new Set(['ctx', 'report', 'bust', 'files', 'filePeek', 'fileDiff']);
async function query({ client, ctx, printer, flags, args }) {
  const name = requireName(args[0], 'query');
  const kind = args[1];
  if (!QUERY_KINDS.has(kind)) {
    throw new CliError(EXIT.USAGE, `query kind must be one of: ${[...QUERY_KINDS].join(', ')}`);
  }
  const qargs = {};
  if (flags.path) qargs.path = String(flags.path);
  if (flags.detail) qargs.detail = true;
  await R.requireResource(client, 'sessions', 'post', R.ctxLabel(ctx, flags), 'query');
  const body = await client.post(`/api/sessions/${encodeURIComponent(name)}/query`, 'query', { kind, args: qargs });
  printer.json(body);
}

function parseEnvFlags(envFlag, body) {
  const raw = Array.isArray(envFlag) ? envFlag : (envFlag != null ? [envFlag] : []);
  if (!raw.length) return [];
  const env = {};
  for (const tok of raw) {
    const s = String(tok);
    const eq = s.indexOf('=');
    if (eq <= 0) throw new CliError(EXIT.USAGE, `--env must be KEY=VALUE, got "${s}"`);
    env[s.slice(0, eq)] = s.slice(eq + 1);
  }
  body.env = env;
  return Object.keys(env).sort();
}

// Loud old-box / sanitize warning: any key we sent that the ack did NOT echo back
// as applied is NOT live on the session. Printed to stderr-grade output so it
// can't be missed even when the human form reports a pid. `applied` is undefined
// on a box predating env support (the whole set is missing).
function warnEnvMismatch(printer, sentKeys, applied) {
  const got = new Set(Array.isArray(applied) ? applied : []);
  const missing = sentKeys.filter((k) => !got.has(k));
  if (!missing.length) return;
  if (applied === undefined) {
    printer.line(`WARNING: env NOT applied — this node predates env support (no envKeys in the ack). Sent but dropped: ${missing.join(', ')}. The session is running WITHOUT them.`);
  } else {
    printer.line(`WARNING: some env vars were NOT applied by the node (rejected/denied): ${missing.join(', ')}. The session is running WITHOUT them.`);
  }
}

const CREATABLE = ['session', 'node'];
const DELETABLE = ['session', 'node'];
const PATCHABLE = ['session', 'testjobs'];
const RESTARTABLE = ['session', 'node'];
const DEPLOYABLE = ['node'];
const USABLE = ['node'];

const NAMELESS_RESOURCES = new Set(['restart node', 'patch testjobs']);

function takeResourceWord(args, verb, supported, named = supported) {
  const word = args[0];
  if (!word) throw new CliError(EXIT.USAGE, `${verb} needs a resource (${named.join('|')})`);
  const entry = R.resolveResource(word);
  if (!entry) throw new CliError(EXIT.USAGE, R.didYouMean(verb, word, supported === PATCHABLE ? [...supported, 'node'] : supported));
  const singular = entry.singular;
  if (!supported.includes(singular)) {
    throw new CliError(EXIT.USAGE, `${verb} ${word} is not supported (${named.join('|')})`);
  }
  const rest = args.slice(1);
  const takes = NAMELESS_RESOURCES.has(`${verb} ${singular}`) ? 0 : 1;
  if (rest.length > takes) {
    throw new CliError(EXIT.USAGE, `${verb} ${singular}: unexpected argument "${rest[takes]}"`);
  }
  return { word: singular, rest };
}

const RESOURCE_VERBS = { create: CREATABLE, delete: DELETABLE, patch: PATCHABLE, restart: RESTARTABLE, deploy: DEPLOYABLE, undeploy: DEPLOYABLE, upgrade: DEPLOYABLE, use: USABLE };

function checkResourceWord(verb, args, { terminal = false } = {}) {
  const supported = RESOURCE_VERBS[verb];
  if (supported) takeResourceWord(args, verb, supported, terminal && supported === PATCHABLE ? [...supported, 'node'] : supported);
}

async function create(bundle) {
  const { word, rest } = takeResourceWord(bundle.args, 'create', CREATABLE);
  if (word === 'session') return createSession({ ...bundle, args: rest });
  throw new CliError(EXIT.USAGE, NODE_IS_LOCAL);
}

async function createSession({ client, printer, flags, args, io = {} }) {
  const name = requireName(args[0], 'create session');
  const body = { name };
  if (flags.cwd) body.cwd = String(flags.cwd);
  if (flags.type) body.type = String(flags.type);
  // Model is not a wire create field — it rides extraArgs, same as any raw CLI
  // flag. --arg is a repeatable raw passthrough (accumulated by the parser).
  const extra = [];
  if (flags.model) extra.push('--model', String(flags.model));
  if (Array.isArray(flags.arg)) extra.push(...flags.arg);
  else if (flags.arg) extra.push(String(flags.arg));
  if (extra.length) body.extraArgs = extra;
  if (flags.fork) body.fork = true;
  const sentEnvKeys = parseEnvFlags(flags.env, body); // sorted keys we asked to set
  const res = await client.post('/api/sessions', 'create session', body);
      // Human-only warning: --json stdout stays the raw wire payload (which carries envKeys itself).
  if (sentEnvKeys.length && !flags.json) warnEnvMismatch(printer, sentEnvKeys, res.envKeys);
      // A child that dies on execvp still returns a pid, then vanishes from the engine —
      // hence the delayed re-check; a read failure leaves `alive` null, not false.
  const type = res.type || flags.type || null;
  const alive = await createAlive(client, res.name || name, io.sleepFn);
  if (flags.json) { printer.json({ ...res, alive }); return; }
  if (alive === false) {
    printer.line(`spawned ${res.name || name} (${type || '?'})${res.pid ? ` pid=${res.pid}` : ''} — but it exited immediately (gone from the engine).`);
    if (type && type !== 'bash') {
      printer.line(`  likely the \`${type}\` CLI isn't installed on the node — a native OS-flavor deploy provisions the engine only. Check with \`clodexctl get sessions\`; re-run \`clodexctl deploy …\` to (re)install the agent CLIs.`);
    }
    return;
  }
  printer.line(`spawned ${res.name || name} (${type || '?'})${res.pid ? ` pid=${res.pid}` : ''}${res.warnings && res.warnings.length ? `\nwarnings: ${res.warnings.join('; ')}` : ''}`);
}

const CREATE_LIVENESS_DELAY_MS = 600;
async function createAlive(client, name, sleepFn) {
  const sleep = sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
  try {
    await sleep(CREATE_LIVENESS_DELAY_MS);
    const body = await client.get('/api/sessions', 'create session liveness');
    const list = body.sessions || [];
    return list.some((s) => s && s.name === name);
  } catch { return null; }
}

async function dm({ client, ctx, printer, flags, args }) {
  const name = requireName(args[0], 'dm');
  const text = args.slice(1).join(' ').trim();
  if (!text) throw new CliError(EXIT.USAGE, 'dm needs message text');
  if (flags.wait) throw new CliError(EXIT.USAGE, 'dm has no --wait — it is fire-and-forget; to wait for the reply use: clodexctl exec <name> <text…>');
  await R.requireResource(client, 'sessions', 'post', R.ctxLabel(ctx, flags), 'dm');
  const res = await client.post(`/api/sessions/${encodeURIComponent(name)}/dm`, 'dm', { text });
  if (flags.json) printer.json(res);
  else printer.line(`sent to ${name} (fire-and-forget)`);
}

async function sessionType(client, name) {
  const body = await client.get('/api/sessions', 'session lookup');
  const list = body.sessions || [];
  const found = list.find((s) => s && s.name === name);
  if (found) return { type: found.type || '', asleep: false };
  let seat = null;
  try {
    seat = (await client.get(`/api/sessions/${encodeURIComponent(name)}`, 'session lookup')).session || null;
  } catch (e) {
    if (!(e && e.exitCode === EXIT.NOTFOUND)) throw e;
  }
  if (!seat) {
    const names = list.map((s) => s && s.name).filter(Boolean);
    const hint = names.length ? ` — running: ${names.join(', ')}` : '';
    throw new CliError(EXIT.NOTFOUND, `no such session: ${name}${hint}`);
  }
  return { type: seat.type || '', asleep: seat.activity === 'asleep' };
}

    // --pty picks the PTY mode outright; else ROUTES on the authoritative type, `bash`
    // (PTY) vs everything else (dm-and-wait). Binary, not a claude/codex whitelist.
async function exec({ client, ctx, printer, flags, args, io = {} }) {
  const name = requireName(args[0], 'exec');
  const text = args.slice(1).join(' ').trim();
  if (!text) throw new CliError(EXIT.USAGE, 'exec needs text — a prompt for an agent, or a command for a bash session');
  if (flags.pty) return execPty({ client, ctx, printer, flags, args, mode: 'pty' });
  const { type, asleep } = await sessionType(client, name);
  if (type === 'bash') {
    return execPty({ client, ctx, printer, flags, args, mode: 'pty' });
  }
  return dmWait({ client, ctx, printer, flags, name, text, mode: 'agent', io, asleep });
}

async function dmWait({ client, ctx, printer, flags, name, text, mode = null, io = {}, asleep = false }) {
  await R.requireResource(client, 'sessions', 'post', R.ctxLabel(ctx, flags), 'dm');
  const timeoutMs = (flags.timeout != null ? parseIntOr(flags.timeout, 'timeout') : 300) * 1000;
      // --timeout is a hard ceiling on the WHOLE verb (wait phase, then refetch at +grace):
      // a wedged fetch holds its socket open and keeps dmWait from returning, which blocks
      // the caller from reaping the transport child. io.refetchGraceMs is the test seam.
  const graceMs = io.refetchGraceMs != null ? io.refetchGraceMs : 8000;

  let stream = null;
  let settled = false;
  let hardTimer = null;
  let sinceSeq = null;
  let afterIso = null;
  let dmSent = false;
  const waitAc = new AbortController();
  const waitResult = await new Promise((resolve, reject) => {
    const finish = (fn, v) => { if (settled) return; settled = true; if (hardTimer) clearTimeout(hardTimer); fn(v); };
    // Arm the ceiling BEFORE opening the stream and INDEPENDENT of onOpen — if
    // the stream never reaches 200, or the snapshot/send await hangs, onOpen
    // never reaches a timer of its own, so the ceiling must live out here. On
    // fire: abort the in-flight wait-phase request and settle as a timeout.
    hardTimer = setTimeout(() => { try { waitAc.abort(); } catch {} finish(resolve, { timedOut: true }); }, timeoutMs);
    stream = client.openEventStream('/api/events', 'exec (events)', {
      onOpen: async () => {
        try {
          if (asleep) {
            afterIso = new Date((io.now || Date.now)()).toISOString();
          } else {
            const before = await client.get(`${transcriptPath(name)}?limit=500`, 'exec (snapshot)', { signal: waitAc.signal });
            sinceSeq = lastSeqOf(before.messages) + 1;
          }
          const sent = await client.post(`/api/sessions/${encodeURIComponent(name)}/dm`, 'exec (dm)', { text }, { signal: waitAc.signal });
          if (asleep && sent && typeof sent.ts === 'string' && Number.isFinite(Date.parse(sent.ts))) afterIso = sent.ts;
          dmSent = true;
        } catch (e) { finish(reject, e); } // a ceiling abort lands here too — finish is then a no-op (already settled)
      },
      onEvent: (event, data) => {
        if (!dmSent || event !== 'activity' || !data || data.name !== name || !data.turnEnd) return;
        finish(resolve, { timedOut: false });
      },
      onError: (e) => finish(reject, e),
    });
  }).catch((e) => { try { if (stream) stream.close(); } catch {} waitAc.abort(); throw e; });
  try { if (stream) stream.close(); } catch {}
  waitAc.abort();

      // Print from the first assistant entry on (drops our echoed user message). The whole
      // loop is bounded by grace because a wedged refetch would never return.
  const freshFrom = (msgs) => {
    const delta = msgs || [];
    const i = delta.findIndex((m) => m.role === 'assistant');
    return i === -1 ? [] : delta.slice(i);
  };
  const lastAssistantIsFinal = (delta) => {
    for (let i = delta.length - 1; i >= 0; i--) {
      if (delta[i].role === 'assistant') return !delta[i].interim;
    }
    return false;
  };
  const refetchAc = new AbortController();
  let graceExpired = false;
  const refetchDeadline = setTimeout(() => { graceExpired = true; try { refetchAc.abort(); } catch {} }, graceMs);
  let fresh = [];
  try {
    while (!graceExpired && (sinceSeq != null || afterIso != null)) {
      const cursor = afterIso != null ? `after=${encodeURIComponent(afterIso)}` : `since=${sinceSeq}`;
      let after;
      try {
        after = await client.get(`${transcriptPath(name)}?${cursor}&limit=500`, 'exec (refetch)', { signal: refetchAc.signal });
      } catch (e) {
        // Swallow ONLY our own ceiling abort (client rethrows AbortError
        // unwrapped) — a real transport error that merely RACED the deadline
        // still propagates with its honest exit code.
        if (graceExpired && e && e.name === 'AbortError') break;
        throw e;
      }
      const delta = freshFrom(after.messages);
      if (delta.length) fresh = delta;
      if (lastAssistantIsFinal(delta) || waitResult.timedOut) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally { clearTimeout(refetchDeadline); }

  if (flags.json) {
    printer.json({ ok: !waitResult.timedOut, name, ...(mode ? { mode } : {}), entries: fresh, timedOut: !!waitResult.timedOut });
  } else if (fresh.length) {
    printer.line(out.renderTranscript(fresh));
  }

  if (waitResult.timedOut) {
    throw new CliError(EXIT.SERVER, `exec: no end-of-turn within ${Math.round(timeoutMs / 1000)}s — the agent may still be working; check \`logs ${name}\``);
  }
  if (asleep && !fresh.length) {
    throw new CliError(EXIT.SERVER, `exec: ${name} ended its turn but no reply after the wake reached the transcript; check \`logs ${name}\``);
  }
}

    // The input subresource is a raw keystroke channel — nothing appends Enter server-side, hence the default '\r'.
async function input({ client, ctx, printer, flags, args }) {
  const name = requireName(args[0], 'input');
  const text = args.slice(1).join(' ');
  if (!text) throw new CliError(EXIT.USAGE, 'input needs text to send');
  const data = flags['no-enter'] ? text : text + '\r';
  await R.requireResource(client, 'sessions', 'post', R.ctxLabel(ctx, flags), 'control');
  const acq = await client.post(`/api/sessions/${encodeURIComponent(name)}/control`, 'input (acquire control)', { action: 'acquire', client: 'clodexctl' });
  const token = acq.token;
  try {
    const res = await client.post(`/api/sessions/${encodeURIComponent(name)}/input`, 'input', { token, data });
    if (flags.json) printer.json(res);
    else printer.line(`input sent to ${name}`);
  } finally {
    try { await client.post(`/api/sessions/${encodeURIComponent(name)}/control`, 'input (release control)', { action: 'release', token }); } catch {}
  }
}

    // Open the attach SSE BEFORE acquiring control: the stream registers us as an attacher and
    // holds the control token alive — the last stream closing auto-releases control.
async function execPty({ client, ctx, printer, flags, args, mode = null }) {
  const name = requireName(args[0], 'exec');
  const cmd = args.slice(1).join(' ');
  if (!cmd) throw new CliError(EXIT.USAGE, 'exec needs a command to run');
  await R.requireResource(client, 'sessions', 'get', R.ctxLabel(ctx, flags), 'attach');

  const quietMs = flags['quiet-ms'] != null ? parseIntOr(flags['quiet-ms'], 'quiet-ms') : 750;
  const timeoutMs = (flags.timeout != null ? parseIntOr(flags.timeout, 'timeout') : 30) * 1000;

  let chunks = [];            // decoded output Buffers, in arrival order
  let inputSent = false;      // quiet-gate arms only after the command lands
  let quietTimer = null;
  let hardTimer = null;
  let stream = null;
  let token = null;
  let settled = false;

  const clearTimers = () => { if (quietTimer) clearTimeout(quietTimer); quietTimer = null; };
  const ac = new AbortController();

  const outcome = await new Promise((resolve) => {
    const finish = (o) => { if (settled) return; settled = true; clearTimers(); resolve(o); };
    const armQuiet = () => {
      if (!inputSent) return;
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(() => finish({ ok: true }), quietMs);
    };

    hardTimer = setTimeout(() => { try { ac.abort(); } catch {} finish({ ok: false, timedOut: true }); }, timeoutMs);
    stream = client.openEventStream(`/api/sessions/${encodeURIComponent(name)}/attach`, 'exec (attach)', {
      onOpen: async () => {
        try {
          const acq = await client.post(`/api/sessions/${encodeURIComponent(name)}/control`, 'exec (acquire control)', { action: 'acquire', client: 'clodexctl' }, { signal: ac.signal });
          token = acq.token;
          await client.post(`/api/sessions/${encodeURIComponent(name)}/input`, 'exec (input)', { token, data: cmd + '\r' }, { signal: ac.signal });
          inputSent = true;
          armQuiet(); // in case output already arrived before the input resolved
        } catch (e) { finish({ ok: false, error: e }); }
      },
      onEvent: (event, data) => {
        if (event === 'replay') return;             // scrollback history, not our output
        if (event !== 'output' || !data || typeof data.b64 !== 'string') return;
        chunks.push(Buffer.from(data.b64, 'base64'));
        armQuiet();
      },
      onError: (e) => finish({ ok: false, error: e }),
    });
  });

  try { if (token) await client.post(`/api/sessions/${encodeURIComponent(name)}/control`, 'exec (release control)', { action: 'release', token }, { signal: ac.signal }); } catch {}
  clearTimeout(hardTimer);
  try { if (stream) stream.close(); } catch {}

  const raw = Buffer.concat(chunks).toString('utf8');
  const text = flags.raw ? raw : out.stripAnsi(raw);
  const timedOut = !!outcome.timedOut;

  if (flags.json) {
    printer.json({ ok: outcome.ok, name, ...(mode ? { mode } : {}), output: text, truncated: timedOut });
  } else if (text) {
    printer.line(text.replace(/\n$/, ''));
  }

  if (outcome.error) throw outcome.error;
  if (timedOut) {
    throw new CliError(EXIT.SERVER, `exec: no quiet within ${Math.round(timeoutMs / 1000)}s — printed partial output (exit reflects delivery, not the remote command's status)`);
  }
}

async function del(bundle) {
  const { word, rest } = takeResourceWord(bundle.args, 'delete', DELETABLE);
  if (word === 'session') return deleteSession({ ...bundle, args: rest });
  throw new CliError(EXIT.USAGE, NODE_IS_LOCAL);
}

async function deleteSession({ client, ctx, printer, flags, args, prompt = defaultPrompt }) {
  const name = requireName(args[0], 'delete session');
  if (flags.subresource != null) {
    requireProfileSub(flags, 'delete');
    await R.requireResource(client, 'sessions', 'delete', R.ctxLabel(ctx, flags), PROFILE_SUB);
    const res = await client.del(profilePath(name), 'delete session --subresource profile');
    if (flags.json) printer.json(res);
    else printer.line(res.existed ? `profile of ${name} deleted` : `${name} had no profile`);
    return;
  }
  if (!flags.force && flags.json) {
    throw new CliError(EXIT.USAGE, 'delete session needs --force in -o json|yaml/non-interactive mode (wire delete is a hard delete, no resume)');
  }
  await R.requireResource(client, 'sessions', 'delete', R.ctxLabel(ctx, flags));
  if (!flags.force) {
    const ok = await prompt(`delete "${name}"? This is a HARD DELETE on the engine — no resume. Type the name to confirm: `);
    if (String(ok).trim() !== name) throw new CliError(EXIT.USAGE, 'aborted — confirmation did not match');
  }
  const res = await client.del(`/api/sessions/${encodeURIComponent(name)}`, 'delete session');
  if (flags.json) printer.json(res);
  else {
    printer.line(`deleted ${res.name || name} (hard delete — not resumable)`);
    if (res.worktreeRemoved === false) printer.line(`worktree kept at ${res.path}: ${res.error}`);
  }
}

async function restart(bundle) {
  const { word, rest } = takeResourceWord(bundle.args, 'restart', RESTARTABLE);
  if (word === 'session') return restartSession({ ...bundle, args: rest });
  return restartNode(bundle);
}

async function restartSession({ client, ctx, printer, flags, args }) {
  const name = requireName(args[0], 'restart session');
  await R.requireResource(client, 'sessions', 'post', R.ctxLabel(ctx, flags), 'restart');
  const res = await client.post(`/api/sessions/${encodeURIComponent(name)}/restart`, 'restart session', { fresh: !!flags.fresh });
  if (flags.json) printer.json(res);
  else printer.line(`restarted ${name}${flags.fresh ? ' (fresh)' : ' (resume)'}`);
}

async function patch(bundle) {
  const { word, rest } = takeResourceWord(bundle.args, 'patch', PATCHABLE);
  if (word === 'session') return patchSession({ ...bundle, args: rest });
  if (word === 'testjobs') return patchTestjobs(bundle);
}

async function patchTestjobs({ client, ctx, printer, flags }) {
  const hasSlots = flags.slots != null;
  const hasExclusive = flags.exclusive != null;
  const hasBoxArgs = flags['box-arg'] != null || flags['no-box-args'] === true || flags['box-args-label'] != null;
  if (!hasSlots && !hasExclusive && !hasBoxArgs) throw new CliError(EXIT.USAGE, 'patch testjobs needs --slots N, --exclusive honour|ignore, or --box-arg / --no-box-args / --box-args-label');
  if ([hasSlots, hasExclusive, hasBoxArgs].filter(Boolean).length > 1) throw new CliError(EXIT.USAGE, 'patch testjobs takes --slots, --exclusive or the box options flags, one per call');
  if (hasExclusive) return patchTestjobsExclusive({ client, ctx, printer, flags });
  if (hasBoxArgs) return patchTestjobsBoxArgs({ client, ctx, printer, flags });
  if (flags.slots === true) throw new CliError(EXIT.USAGE, 'patch testjobs needs --slots N');
  const raw = String(flags.slots);
  if (!/^\d+$/.test(raw)) throw new CliError(EXIT.USAGE, `--slots must be a whole number, not "${raw}"`);
  await R.requireResource(client, 'testjobs/slots', 'post', R.ctxLabel(ctx, flags));
  const res = await client.post('/api/testjobs/slots', 'patch testjobs', { slots: Number(raw) });
  if (flags.json) return printer.json(res);
  printer.line(`test runner slots set to ${res.slots} — ${appliedText(res)}`);
}

function appliedText(res) {
  const running = res.running || 0;
  return res.applied === 'after-drain'
    ? `applies when ${running} running job${running === 1 ? '' : 's'} finish${running === 1 ? 'es' : ''}`
    : 'applied now';
}

async function patchTestjobsExclusive({ client, ctx, printer, flags }) {
  const want = flags.exclusive;
  if (want !== 'honour' && want !== 'ignore') throw new CliError(EXIT.USAGE, `--exclusive must be honour or ignore, not "${want === true ? '' : want}"`);
  await R.requireResource(client, 'testjobs/exclusive', 'post', R.ctxLabel(ctx, flags));
  const res = await client.post('/api/testjobs/exclusive', 'patch testjobs', { exclusive: want });
  if (flags.json) return printer.json(res);
  printer.line(`test runner exclusive requests set to ${res.exclusive} — ${appliedText(res)}`);
}

async function patchTestjobsBoxArgs({ client, ctx, printer, flags }) {
  const list = flags['box-arg'];
  if (list != null && flags['no-box-args'] === true) throw new CliError(EXIT.USAGE, 'patch testjobs takes --box-arg or --no-box-args, not both');
  const label = flags['box-args-label'];
  if (label === true) throw new CliError(EXIT.USAGE, 'patch testjobs needs --box-args-label NAME (an empty name clears it)');
  const body = {
    ...(list != null ? { boxArgs: list.map(String) } : flags['no-box-args'] === true ? { boxArgs: [] } : {}),
    ...(label != null ? { boxArgsLabel: String(label) } : {}),
  };
  await R.requireResource(client, 'testjobs/box-args', 'post', R.ctxLabel(ctx, flags));
  const res = await client.post('/api/testjobs/box-args', 'patch testjobs', body);
  if (flags.json) return printer.json(res);
  const c = res.custom;
  const what = c ? `${res.count} box option${res.count === 1 ? '' : 's'} (${c.label ? `${c.label}, ` : ''}fingerprint ${c.fingerprint})` : 'no box options';
  printer.line(`test runner set to ${what} — ${appliedText(res)}`);
}

async function patchProfile({ client, ctx, printer, flags, args, name }) {
  requireProfileSub(flags, 'patch');
  const file = flags.filename != null ? String(flags.filename) : null;
  if (!file) throw new CliError(EXIT.USAGE, 'patch session --subresource profile needs -f <file.yaml|file.json>');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) { throw new CliError(EXIT.USAGE, `cannot read ${file}: ${e.message}`); }
  await R.requireResource(client, 'sessions', 'patch', R.ctxLabel(ctx, flags), PROFILE_SUB);
  const url = `${profilePath(name)}?merge=${flags.replace ? 0 : 1}`;
  const verb = 'patch session --subresource profile';
  let res;
  if (/\.json$/i.test(file)) {
    let body;
    try { body = JSON.parse(text); } catch (e) { throw new CliError(EXIT.USAGE, `${file} is not JSON: ${e.message}`); }
    res = await client.patch(url, verb, body);
  } else {
    res = await client.patch(url, verb, null, { rawBody: text, contentType: 'text/yaml' });
  }
  printProfile(printer, flags, res);
}

async function patchSession({ client, ctx, printer, flags, args }) {
  const name = requireName(args[0], 'patch session');
  if (flags.subresource != null) return patchProfile({ client, ctx, printer, flags, args, name });
  const body = {};
  if (Array.isArray(flags.arg)) body.extraArgs = flags.arg;
  else if (flags.arg) body.extraArgs = [String(flags.arg)];
  if (flags.proxy != null) body.proxy = String(flags.proxy);
  if (flags.restart) body.restart = true;
  if (flags['idle-clear'] != null) {
    const v = String(flags['idle-clear']);
    body.idleClear = v === 'off' ? null : { afterMs: parseIntOr(v, 'idle-clear') };
  }
  if (Object.keys(body).length === 0) throw new CliError(EXIT.USAGE, 'patch session needs at least one of --arg / --proxy / --restart / --idle-clear');
  await R.requireResource(client, 'sessions', 'patch', R.ctxLabel(ctx, flags), 'args');
  const res = await client.patch(`/api/sessions/${encodeURIComponent(name)}/args`, 'patch session', body);
  if (flags.json) printer.json(res);
  else {
    printer.line(`args applied to ${name}${res.restarted ? ' (respawned)' : ''}`);
    if (res.asleep && flags.restart) printer.line('Saved. This seat is asleep; the change applies when it next wakes.');
  }
}

async function restartNode({ client, printer, flags, prompt = defaultPrompt }) {
  if (flags.wait && flags['cut-jobs']) throw new CliError(EXIT.USAGE, 'restart node takes --wait or --cut-jobs, not both');
  const body = {};
  if (flags.wait) body.wait = true;
  if (flags['cut-jobs']) body.cutJobs = true;
  if (!flags.force) {
    if (flags.json) throw new CliError(EXIT.USAGE, 'restart node needs --force in -o json|yaml/non-interactive mode');
    const ok = await prompt('restart the WHOLE engine? All sessions relaunch. [y/N]: ');
    if (!/^y(es)?$/i.test(String(ok).trim())) throw new CliError(EXIT.USAGE, 'aborted');
  }
  const res = await client.post('/api/restart', 'restart node', body);
  if (flags.json) printer.json(res);
  else if (res && res.waiting) printer.line(`engine restart armed — waits for ${res.jobs || 0} suite job${res.jobs === 1 ? '' : 's'} and for idle sessions`);
  else printer.line('engine restart requested');
}


function entryFromFlags(flags, readStdin) {
  const entry = {};
  if (flags.url) entry.url = String(flags.url);
  if (flags.ssh) entry.ssh = String(flags.ssh);
  if (flags.tunnel) entry.tunnel = Array.isArray(flags.tunnel) ? flags.tunnel : [String(flags.tunnel)];
  if (flags.ssm != null && flags['ssm-ecs'] != null) throw new CliError(EXIT.USAGE, '--ssm and --ssm-ecs are mutually exclusive — pick one');
  if (flags.ssm != null || flags['ssm-ecs'] != null) {
    entry.ssm = {
      ...(flags.ssm != null ? { target: String(flags.ssm) } : { ecs: String(flags['ssm-ecs']) }),
      ...(flags.region ? { region: String(flags.region) } : {}),
      ...(flags.profile ? { profile: String(flags.profile) } : {}),
    };
  }
  if (flags.kubectl != null) {
    entry.kubectl = {
      target: String(flags.kubectl),
      ...(flags.namespace ? { namespace: String(flags.namespace) } : {}),
      ...(flags['kube-context'] ? { context: String(flags['kube-context']) } : {}),
    };
  }
  if (flags['gcloud-iap'] != null) {
    entry.gcloud = {
      instance: String(flags['gcloud-iap']),
      ...(flags.zone ? { zone: String(flags.zone) } : {}),
      ...(flags.project ? { project: String(flags.project) } : {}),
    };
  }
  if (flags['az-bastion'] != null || flags['az-resource-group'] != null || flags['az-target'] != null) {
    entry.az = {
      ...(flags['az-bastion'] != null ? { bastion: String(flags['az-bastion']) } : {}),
      ...(flags['az-resource-group'] != null ? { resourceGroup: String(flags['az-resource-group']) } : {}),
      ...(flags['az-target'] != null ? { target: String(flags['az-target']) } : {}),
    };
  }
  if (flags.remotePort) entry.remotePort = parseIntOr(flags.remotePort, 'remote-port');
  const token = resolveCreateToken(flags, readStdin);
  if (token) entry.token = token;
  validateEntry(entry);
  return entry;
}

function resolveCreateToken(flags, readStdin) {
  if (flags['token-file'] != null) {
    if (flags.token != null) throw new CliError(EXIT.USAGE, 'create node: --token-file and --token conflict — pass the token one way');
    const file = String(flags['token-file']);
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) { throw new CliError(EXIT.USAGE, `--token-file unreadable at ${file}: ${e.message}`); }
    const tok = raw.trim();
    if (!tok) throw new CliError(EXIT.USAGE, `--token-file ${file} is empty`);
    if (/[\s\x00-\x1f]/.test(tok)) throw new CliError(EXIT.USAGE, `--token-file ${file}: token has whitespace/control chars — expected a single opaque token`);
    return tok;
  }
  if (flags.token === '-') {
    let raw;
    try { raw = (readStdin || (() => fs.readFileSync(0, 'utf8')))(); }
    catch (e) { throw new CliError(EXIT.USAGE, `--token - could not read stdin: ${e.message}`); }
    const tok = String(raw).trim();
    if (!tok) throw new CliError(EXIT.USAGE, '--token - read an empty token from stdin');
    if (/[\s\x00-\x1f]/.test(tok)) throw new CliError(EXIT.USAGE, '--token - read a token with whitespace/control chars from stdin — expected a single opaque token');
    return tok;
  }
  if (!flags.token) return null;
  const tok = String(flags.token);
  if (/[\s\x00-\x1f]/.test(tok)) throw new CliError(EXIT.USAGE, '--token has whitespace/control chars — expected a single opaque token');
  return tok;
}

function nodeKind(e) {
  const family = entryKind(e);
  if (family === 'ssm') return e.ssm && e.ssm.ecs ? 'ssm-ecs' : 'ssm';
  if (family === 'gcloud') return 'gcloud-iap';
  if (family === 'az') return 'az-bastion';
  return family;
}

const TRANSPORT_FIELDS = ['url', 'ssh', 'tunnel', 'ssm', 'kubectl', 'gcloud', 'az', 'remotePort', 'deploy'];

const KIND_FIELDS = Object.freeze({
  ssm: ['target', 'ecs', 'region', 'profile'],
  kubectl: ['target', 'namespace', 'context'],
  gcloud: ['instance', 'zone', 'project'],
  az: ['bastion', 'resourceGroup', 'target'],
  deploy: ['flavor', 'release', 'namespace', 'kubeContext', 'container', 'dockerHost', 'host', 'stack', 'target', 'region', 'profile'],
});

function projectKind(kind, v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = {};
  for (const f of KIND_FIELDS[kind]) {
    const x = v[f];
    if (x == null) continue;
    const t = typeof x;
    if (t === 'string' || t === 'number' || t === 'boolean') o[f] = x;
  }
  return o;
}

function transportOf(e) {
  const t = {};
  for (const k of TRANSPORT_FIELDS) {
    if (e[k] == null) continue;
    if (KIND_FIELDS[k]) {
      const projected = projectKind(k, e[k]);
      if (projected) t[k] = projected;
      continue;
    }
    if (k === 'tunnel') {
      if (Array.isArray(e[k])) t[k] = e[k].map((a) => String(a));
      continue;
    }
    t[k] = e[k];
  }
  return t;
}

function nodeRow(name, entry, current) {
  const e = entry || {};
  const token = e.token;
  const transport = transportOf(e);
  return {
    name,
    current: name === current,
    kind: nodeKind(e),
    locator: entryTarget(e),
    remotePort: e.remotePort || null,
    tokenSet: !!token,
    transport,
  };
}

function nodeRows(store) {
  return Object.keys(store.contexts).map((n) => nodeRow(n, store.contexts[n], store.current));
}

const NODE_EMPTY = '(no nodes — add one with `clodexctl create node <name> --url …`)';

const NODE_DIAL_CONCURRENCY = 4;

async function dialAll(names, dialHello) {
  const results = new Array(names.length);
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const i = next++;
      results[i] = await dialHello(names[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(NODE_DIAL_CONCURRENCY, names.length) }, worker));
  return results;
}

async function nodeList({ store, printer, flags, args, dialHello }) {
  const target = R.parseTarget(args, 'get');
  if (target.name && flags.current) {
    throw new CliError(EXIT.USAGE, `get node ${target.name} --current: --current prints the current node and takes no name (try: get nodes --current, or describe node ${target.name})`);
  }
  if (flags.current && flags.versions) {
    throw new CliError(EXIT.USAGE, 'get nodes --current --versions: --current prints a name alone (drop --versions)');
  }
  if (flags.current && flags.ctx && !Object.hasOwn(store.contexts, flags.ctx)) throw new CliError(EXIT.USAGE, `no such node: ${flags.ctx}`);
  if (flags.current) return nodeCurrent({ store: flags.ctx ? { current: flags.ctx } : store, printer });
  if (target.name) {
    throw new CliError(EXIT.USAGE, `get nodes takes no name (try: describe node ${target.name})`);
  }
  if (flags.versions && flags.output === 'name') {
    throw new CliError(EXIT.USAGE, 'get nodes --versions -o name: name output has one column (drop --versions, or use -o json)');
  }
  const one = flags.ctx && args[0] === 'node' ? flags.ctx : null;
  if (one && !Object.hasOwn(store.contexts, one)) throw new CliError(EXIT.USAGE, `no such node: ${one}`);
  const rows = one ? [nodeRow(one, store.contexts[one], store.current)] : nodeRows(store);
  if (flags.versions) {
    const dialed = await dialAll(rows.map((r) => r.name), dialHello);
    rows.forEach((r, i) => {
      const d = dialed[i];
      r.version = d.hello ? String(d.hello.version || '?') : null;
      r.versionError = d.hello ? null : d.error;
    });
  }
  const vcol = (r) => (flags.versions ? [r.version == null ? '(unreachable)' : r.version] : []);
  const vhead = flags.versions ? ['VERSION'] : [];
  if (flags.json) { printer.json({ current: store.current, nodes: rows }); return; }
  if (flags.output === 'name') { printer.line(out.renderNames('node', rows)); return; }
  if (rows.length === 0) { printer.line(NODE_EMPTY); return; }
  if (flags.output === 'wide') {
    printer.line(out.table(['', 'NAME', 'KIND', 'LOCATOR', 'REMOTE-PORT', 'TOKEN', ...vhead],
      rows.map((r) => [r.current ? '*' : '', r.name, r.kind, r.locator, r.remotePort || '', r.tokenSet ? '(set)' : '(none)', ...vcol(r)])));
    return;
  }
  printer.line(out.table(['', 'NAME', 'KIND', 'LOCATOR', ...vhead],
    rows.map((r) => [r.current ? '*' : '', r.name, r.kind, r.locator, ...vcol(r)])));
}

function nodeCurrent({ store, printer }) {
  if (!store.current) throw new CliError(EXIT.NOTFOUND, 'no current node (clodexctl use node <name>)');
  printer.line(store.current);
}

function nodeName(store, args, verb, flags = {}) {
  const target = R.parseTarget(args, verb);
  const name = target.name || flags.ctx || store.current;
  if (!name) throw new CliError(EXIT.USAGE, `${verb} node needs a name (or set a current node)`);
  return name;
}

function helloLines({ hello, error }) {
  if (!hello) return [`version     (unreachable: ${error})`];
  return [`version     ${hello.version || '?'}`, `host        ${hello.host || '?'}`];
}

async function nodeDescribe({ store, printer, flags, args, dialHello }) {
  const name = nodeName(store, args, 'describe', flags);
  const e = Object.hasOwn(store.contexts, name) ? store.contexts[name] : null;
  if (!e) throw new CliError(EXIT.USAGE, `no such node: ${name}`);
  const r = nodeRow(name, e, store.current);
  printer.line([
    `name        ${name}${r.current ? ' (current)' : ''}`,
    `kind        ${r.kind}`,
    `locator     ${r.locator}`,
    r.remotePort ? `remotePort  ${r.remotePort}` : null,
    `token       ${r.tokenSet ? '(set)' : '(none)'}`,
    e.sshPin !== undefined ? `sshPin      ${checkPin(e.sshPin).ok ? `${e.sshPin.keyType} SHA256:${fingerprintOf(e.sshPin.blob)}` : '(not valid)'}` : null,
  ].filter(Boolean).join('\n'));
  printer.line(helloLines(await dialHello(name)).join('\n'));
}

function nodeCreate(bundle) {
  const { store, saveStore, printer, flags, readStdin } = bundle;
  const { rest: args } = takeResourceWord(bundle.args, 'create', CREATABLE);
  if (flags.import) {
    if (args.length) throw new CliError(EXIT.USAGE, `create node --import takes no name ("${args[0]}" is extra)`);
    return nodeImport(bundle);
  }
  const name = requireName(args[0], 'create node', 'node');
  store.contexts[name] = entryFromFlags(flags, readStdin);
  if (!store.current) store.current = name;
  saveStore(store);
  if (flags.json) { printer.json({ name, created: true, current: store.current }); return; }
  printer.line(`node "${name}" created${store.current === name ? ' (current)' : ''}`);
}

async function nodeDelete({ store, saveStore, printer, flags, args: raw, prompt = defaultPrompt }) {
  const { rest: args } = takeResourceWord(raw, 'delete', DELETABLE);
  const name = requireName(args[0], 'delete node', 'node');
  if (!Object.hasOwn(store.contexts, name)) throw new CliError(EXIT.USAGE, `no such node: ${name}`);
  if (!flags.force && flags.json) {
    throw new CliError(EXIT.USAGE, 'delete node needs --force in -o json|yaml/non-interactive mode (there is no prompt to answer)');
  }
  if (!flags.force) {
    const ok = await prompt(`delete node "${name}"? Type the name to confirm: `);
    if (String(ok).trim() !== name) throw new CliError(EXIT.USAGE, 'aborted — confirmation did not match');
  }
  delete store.contexts[name];
  if (store.current === name) store.current = null;
  saveStore(store);
  if (flags.json) printer.json({ name, deleted: true, current: store.current });
  else printer.line(`node "${name}" deleted`);
}

const NODE_PATCH_FLAGS = new Set(['_', 'json', 'output', 'read-wire-token']);
const NOT_SSH_KINDS = ['url', 'tunnel', 'ssm', 'kubectl', 'gcloud', 'az'];
const WIRE_CHECK_FAILURES = new Map([
  ['anonymous-accepted', 'the node answered a call without a token, so its wire has no gate; the token was not saved and the context is unchanged'],
  ['token-refused', 'the node refused the token read from its file (the running node uses another one); the context is unchanged'],
]);

const WIRE_CHECKED_LINE = 'checked both ways: a call without a token is refused, a call with it is answered';

function saveTokenFields({ reloadStore, saveStore, name, entry, fields }) {
  const fresh = reloadStore();
  if (!Object.hasOwn(fresh.contexts, name) || !isDeepStrictEqual(fresh.contexts[name], entry)) {
    throw new CliError(EXIT.SERVER, 'the contexts file holds another entry for this node than when this run started; the token was not saved');
  }
  fresh.contexts[name] = { ...entry, ...fields };
  saveStore(fresh);
}

function cloudTokenSource(name, entry) {
  if (!entry || typeof entry !== 'object' || entry.ssh !== undefined) return null;
  const inferred = D.inferDeployFromTransport(name, entry);
  const dep = inferred || entry.deploy;
  if (!dep) return null;
  const own = dep.flavor === 'helm' ? 'kubectl' : 'ssm';
  if (NOT_SSH_KINDS.some((k) => (k === own) !== (entry[k] != null))) return null;
  if (dep.flavor === 'helm') {
    const release = String(dep.release || name);
    const namespace = String(dep.namespace || D.DEFAULT_HELM_NAMESPACE);
    const kubeContext = dep.kubeContext ? String(dep.kubeContext) : null;
    const rejected = [
      !D.HELM_RELEASE_RE.test(release) && `no release "${release}"`,
      !D.K8S_NS_RE.test(namespace) && `no namespace "${namespace}"`,
    ].filter(Boolean);
    if (rejected.length) throw new CliError(EXIT.USAGE, `helm accepts ${rejected.join(' and ')}; nothing was run`);
    return {
      flavor: 'helm', where: `the secret of helm release "${release}"`, line: inferred && D.inferredFlavorLine(name, inferred),
      read: (execFn) => D.readReleaseToken({ name: release, namespace, kubeContext }, execFn),
    };
  }
  const stack = String(dep.stack || name);
  if (dep.flavor === 'fargate' && entry.ssm.ecs && D.FARGATE_STACK_RE.test(stack)) {
    const region = dep.region ? String(dep.region) : null;
    const profile = dep.profile ? String(dep.profile) : null;
    return {
      flavor: 'fargate', where: `the secret of stack "${stack}"`, line: null,
      read: (execFn) => D.readStackToken({ stackName: stack, region, profile }, execFn),
    };
  }
  return null;
}

async function readCloudToken({ name, entry, source, reloadStore, saveStore, printer, flags, spawnFn, execFn }) {
  const { flavor, where } = source;
  if (source.line && !flags.json) printer.line(source.line);
  let token;
  try {
    token = await source.read(execFn);
  } catch (e) {
    throw new CliError(e instanceof CliError ? e.exitCode : EXIT.SERVER, `the wire token could not be read from ${where} (${e.message}); the context is unchanged`);
  }
  if (token === null) {
    throw new CliError(EXIT.SERVER, `the wire token in ${where} is missing, is empty, or holds whitespace or control characters; the context is unchanged`);
  }
  const checked = await enroll.bothWayCheck({ probe: (sent) => D.helmVerifyHello(entry, sent, { spawnFn, execFn }), token });
  if (!checked.ok) {
    throw new CliError(EXIT.SERVER, checked.reason === 'token-refused'
      ? `the node refused the token read from ${where}; the context is unchanged`
      : WIRE_CHECK_FAILURES.get(checked.reason) || `the check of the node did not finish (${checked.reason}); the context is unchanged`);
  }
  saveTokenFields({ reloadStore, saveStore, name, entry, fields: { token } });
  if (flags.json) {
    printer.json({ name, token: 'saved', flavor });
    return;
  }
  printer.line(`node "${name}": wire token read from ${where} and saved`);
  printer.line(WIRE_CHECKED_LINE);
}

async function nodePatch({ store, saveStore, reloadStore, printer, flags, args: raw, ssh, execFn }) {
  const { rest: args } = takeResourceWord(raw, 'patch', ['node']);
  if (flags['read-wire-token'] !== true || Object.keys(flags).some((f) => !NODE_PATCH_FLAGS.has(f))) {
    throw new CliError(EXIT.USAGE, 'patch node takes --read-wire-token');
  }
  const name = requireName(args[0], 'patch node', 'node');
  if (!Object.hasOwn(store.contexts, name)) throw new CliError(EXIT.USAGE, `no such node: ${name}`);
  const entry = store.contexts[name];
  const source = cloudTokenSource(name, entry);
  if (source) {
    validateEntry(entry);
    return readCloudToken({ name, entry, source, reloadStore, saveStore, printer, flags, spawnFn: ssh.spawnFn, execFn });
  }
  if (!entry || entry.ssh == null || NOT_SSH_KINDS.some((k) => entry[k] != null)) {
    throw new CliError(EXIT.USAGE, 'patch node --read-wire-token works on an ssh, helm or fargate context');
  }
  validateEntry(entry);

  const kept = entry.sshPin !== undefined;
  const host = kept
    ? { sshPin: entry.sshPin, fingerprint: fingerprintOf(entry.sshPin.blob), firstContact: null }
    : await enroll.capturePin({ dest: entry.ssh, sshArgs: [], run: ssh.run, readFile: ssh.readFile });
  if (host.ok === false) {
    throw new CliError(EXIT.CONNECT, `the ssh host key of this context could not be pinned (${host.reason}); nothing was read and the context is unchanged`);
  }
  const { sshPin, fingerprint, firstContact } = host;
  if (!flags.json) {
    printer.line(kept
      ? `using the ssh host key pin this context holds: ${sshPin.keyType} SHA256:${fingerprint}`
      : enroll.hostKeyLine(host));
  }

  const ctx = { ...entry, sshPin };
  const { run: sshRunFn, runBytes: runFn, spawnFn, open, pinDir } = ssh;
  const read = await enroll.readBackToken(ctx, { sshRunFn, runFn, pinDir });
  if (read.reason === 'ssh-failed') {
    throw new CliError(EXIT.CONNECT, 'the pinned ssh call that reads the node\'s wire token failed (ssh-failed). Possible causes: the login was refused, the host is down, the network is down, or the host key is not the pinned one; the context is unchanged');
  }
  if (!read.ok) {
    throw new CliError(EXIT.SERVER, `the node's wire token could not be read from ${enroll.TOKEN_FILE_TEXT} on that host (${read.reason}): the file is missing, is not a 48-character token the installer made, or the login shell printed other text; the context is unchanged`);
  }
  const { token } = read;
  const checked = await enroll.bothWayCheck({ probe: enroll.helloProbe(ctx, { spawnFn, sshRunFn, pinDir, open }), token });
  if (!checked.ok) {
    throw new CliError(EXIT.SERVER, WIRE_CHECK_FAILURES.get(checked.reason)
      || `the check of the node did not finish (${checked.reason}); the context is unchanged`);
  }

  saveTokenFields({ reloadStore, saveStore, name, entry, fields: { sshPin, token } });
  const pin = kept ? 'kept' : 'enrolled';
  if (flags.json) {
    printer.json({ name, token: 'saved', pin, keyType: sshPin.keyType, fingerprint, firstContact });
    return;
  }
  printer.line(`node "${name}": wire token read and saved; ssh host key pin ${pin}`);
  printer.line(WIRE_CHECKED_LINE);
}

function nodeUse({ store, saveStore, printer, flags = {}, args: raw }) {
  const { rest: args } = takeResourceWord(raw, 'use', USABLE);
  const name = requireName(args[0], 'use node', 'node');
  if (!Object.hasOwn(store.contexts, name)) throw new CliError(EXIT.USAGE, `no such node: ${name}`);
  store.current = name;
  saveStore(store);
  if (flags.json) { printer.json({ current: name }); return; }
  printer.line(`current node: ${name}`);
}

function nodeImport({ store, saveStore, printer, flags, env }) {
  const meta = imp.resolveDataDir({ dataDirFlag: flags['data-dir'], env });
  const candidates = imp.collectCandidates(meta.dir, { env });
  const { store: nextStore, results } = imp.applyImport(store, candidates, { force: !!flags.force });
  const dryRun = !!flags['dry-run'];
  if (!dryRun) {
    if (results.some(imp.wrote)) saveStore(nextStore);
  }
  if (flags.json) {
    printer.json({
      dataDir: meta.dir, source: meta.source, note: meta.note || null, dryRun,
      results: results.map((r) => ({ name: r.name, result: r.result, tokenState: r.tokenState, reason: r.reason || null })),
    });
  } else {
    printer.line(imp.renderReport(results, { dir: meta.dir, source: meta.source, note: meta.note, dryRun }));
  }
}


function entryKind(e) {
  if (e.url) return 'url';
  if (e.ssh) return 'ssh';
  if (e.tunnel) return 'tunnel';
  if (e.ssm) return 'ssm';
  if (e.kubectl) return 'kubectl';
  if (e.gcloud) return 'gcloud';
  if (e.az) return 'az';
  return '?';
}

function entryTarget(e) {
  if (e.url) return e.url;
  if (e.ssh) return e.ssh;
  if (e.tunnel) return e.tunnel.join(' ');
  if (e.ssm) {
    if (e.ssm.ecs) return `ecs ${e.ssm.ecs} (resolved at connect)`;
    return `${e.ssm.target}${e.ssm.region ? ` (${e.ssm.region})` : ''}`;
  }
  if (e.kubectl) return `${e.kubectl.target}${e.kubectl.namespace ? ` -n ${e.kubectl.namespace}` : ''}`;
  if (e.gcloud) return `${e.gcloud.instance}${e.gcloud.zone ? ` (${e.gcloud.zone})` : ''}`;
  if (e.az) {
    const vm = String(e.az.target || '').split('/').pop();
    return `${e.az.bastion} → ${vm}`;
  }
  return '';
}

function transcriptPath(name) {
  return `/api/sessions/${encodeURIComponent(name)}/transcript`;
}

const NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const RESERVED_NODE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
function requireName(v, verb, noun = 'session') {
  if (v == null || v === '') throw new CliError(EXIT.USAGE, `${verb} needs a ${noun} name`);
  if (!NAME_RE.test(v)) throw new CliError(EXIT.USAGE, `bad ${noun} name "${v}" — allowed [a-zA-Z0-9._-], 1-64 chars`);
  if (noun === 'node' && RESERVED_NODE_NAMES.has(v)) throw new CliError(EXIT.USAGE, `bad node name "${v}" — reserved`);
  return v;
}

function parseIntOr(v, label) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) throw new CliError(EXIT.USAGE, `--${label} must be a positive integer`);
  return n;
}

function defaultPrompt(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(question, (answer) => { rl.close(); resolve(answer); });
  });
}

module.exports = {
  info, get, describe, apiResources, version, filterWorkspace,
  logs, query,
  create, createSession, dm, input, exec, execPty, sessionType,
  delete: del, deleteSession, restart, restartSession, restartNode, patch, patchSession,
  nodeList, nodeCurrent, nodeDescribe, helloLines, nodeCreate, nodeDelete, nodePatch, nodeUse,
  entryKind, entryTarget,
  requireName, parseIntOr, QUERY_KINDS, SESSION_SUBRESOURCES, takeResourceWord, checkResourceWord, RESOURCE_VERBS, DEPLOYABLE,
  KIND_FIELDS,
};
