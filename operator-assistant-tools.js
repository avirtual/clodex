'use strict';

const CATALOG = require('./resources/operator-assistant/tools.json');
const { ticketTitle } = require('./tickets-store');
const { ACT_VERBS } = require('./operator-assistant-acts');

const TEXT_CAP = 12 * 1024;
const FIELD_CAP = 6 * 1024;
const NARROW_LINE = '[cut at 12 KB: narrow the call with state, id, limit, after, path or text for the rest]';
const FIELD_CUT_LINE = '[cut at 6 KB]';
const ALL_TEAMS = '*';
const DEFAULT_LIMIT = 20;
const EXTEND_MS = { seat_output: 30 * 1000, seat_files: 60 * 1000, records: 60 * 1000 };
const TEAM_ARG_VERBS = new Set(['board', 'ticket', 'team', 'seats', 'inbox']);
const SEAT_ARG_VERBS = new Set(['seat_output', 'seat_files']);

function cutBytes(text, cap, line) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= cap) return text;
  const tail = `\n${line}`;
  let end = cap - Buffer.byteLength(tail);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8') + tail;
}

function typeOk(type, v) {
  if (type === 'string') return typeof v === 'string';
  if (type === 'boolean') return typeof v === 'boolean';
  if (type === 'integer') return Number.isInteger(v);
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
  return false;
}

function validate(schema, args) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) return { error: 'args must be an object' };
  const props = schema.properties || {};
  for (const k of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(props, k)) return { error: `unknown key: ${k}` };
  }
  for (const k of schema.required || []) {
    if (args[k] === undefined) return { error: `missing key: ${k}` };
  }
  for (const [k, p] of Object.entries(props)) {
    const v = args[k];
    if (v === undefined) continue;
    if (!typeOk(p.type, v)) return { error: `${k} must be ${p.type}` };
    if (p.enum && !p.enum.includes(v)) return { error: `${k} must be one of ${p.enum.join(', ')}` };
    if (typeof p.minimum === 'number' && v < p.minimum) return { error: `${k} must be at least ${p.minimum}` };
    if (typeof p.maximum === 'number' && v > p.maximum) return { error: `${k} must be at most ${p.maximum}` };
  }
  return { args: { ...args } };
}

function mandateOf(job) {
  const m = job && job.mandate;
  if (!m || typeof m !== 'object' || typeof m.team !== 'string' || !m.team || !Array.isArray(m.verbs)) return null;
  return Object.freeze({ node: typeof m.node === 'string' ? m.node : '', team: m.team, verbs: Object.freeze(m.verbs.map(String)) });
}

function scalars(obj, skip) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (skip.includes(k) || v === undefined || (v !== null && typeof v === 'object')) continue;
    out[k] = v;
  }
  return out;
}

function boardLine(t) {
  return [t.id, t.state || '?', t.assignee ? `@${t.assignee}` : '', ticketTitle(t.spec || '')].filter(Boolean).join(' ');
}

function noteLine(n) {
  if (typeof n === 'string') return n;
  const head = [n && n.id, n && n.from, n && n.time].filter((v) => typeof v === 'string' && v).join(' ');
  return `${head}: ${String((n && n.text) || '').replace(/\n/g, '\n  ')}`;
}

const FORMAT = {
  board(rows, args) {
    const list = (Array.isArray(rows) ? rows : []).filter((t) => t && (!args.state || t.state === args.state));
    return [`board ${args.team}: ${list.length} ticket${list.length === 1 ? '' : 's'}${args.state ? ` (${args.state})` : ''}`, ...list.map(boardLine)].join('\n');
  },
  ticket(t, args) {
    if (!t) return null;
    const lines = [`ticket ${args.id} on team ${args.team}`, `fields: ${JSON.stringify(scalars(t, ['spec', 'report']))}`, 'events:'];
    for (const ev of Array.isArray(t.events) ? t.events : []) lines.push(`  ${JSON.stringify(ev)}`);
    lines.push('spec:', cutBytes(String(t.spec || ''), FIELD_CAP, FIELD_CUT_LINE));
    lines.push('report:', typeof t.report === 'string' && t.report ? cutBytes(t.report, FIELD_CAP, FIELD_CUT_LINE) : '(none stored)');
    return lines.join('\n');
  },
  team(manifest, args) {
    if (!manifest) return null;
    return `team ${args.team}: ${JSON.stringify(manifest)}`;
  },
  seats(rows, args) {
    const list = Array.isArray(rows) ? rows : [];
    return [`seats of ${args.team}: ${list.length}`, ...list.map((s) => [s.name, s.role, s.state, s.activity, s.attention, s.ticket].map((v) => (v == null || v === '' ? '-' : String(v))).join(' '))].join('\n');
  },
  seat_output(rows, args) {
    const list = Array.isArray(rows) ? rows : [];
    return [`output of ${args.seat}: ${list.length} row${list.length === 1 ? '' : 's'}`, ...list.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))].join('\n');
  },
  seat_files(out) {
    return typeof out === 'string' ? out : JSON.stringify(out);
  },
  inbox(rows) {
    const list = Array.isArray(rows) ? rows : [];
    return [`inbox: ${list.length} note${list.length === 1 ? '' : 's'}`, ...list.map(noteLine)].join('\n');
  },
  records(out) {
    return typeof out === 'string' ? out : JSON.stringify(out);
  },
};

const PORT_CALL = {
  board: (p, a) => p.board({ team: a.team }),
  ticket: (p, a) => p.ticket({ team: a.team, id: a.id }),
  team: (p, a) => p.team({ team: a.team }),
  seats: (p, a) => p.seats({ team: a.team }),
  seat_output: (p, a) => p.seatOutput({ seat: a.seat, limit: a.limit || DEFAULT_LIMIT, after: a.after }),
  seat_files: (p, a) => p.seatFiles({ seat: a.seat, kind: a.kind, path: a.path }),
  inbox: (p, a) => p.inbox({ team: a.team, unread: a.unread === true, limit: a.limit || DEFAULT_LIMIT }),
  records: (p, a) => p.records({ scope: a.scope, id: a.id, text: a.text }),
};

const PORT_NAME = { seat_output: 'seatOutput', seat_files: 'seatFiles' };

function createTools({ ports, jobOf, acts = null, consult = null, log, now = Date.now, catalog = CATALOG }) {
  const rows = new Map(catalog.filter((r) => PORT_CALL[r.name] || ACT_VERBS.includes(r.name) || r.name === 'consult').map((r) => [r.name, r]));

  const refuse = (status, error) => ({ ok: false, status, error });

  async function handle(proc, request, ctl) {
    const job = jobOf(proc);
    if (!job) return refuse('no job', 'no job runs on this process');
    if (job.state === 'aborted') return refuse('job aborted', 'this job was aborted');
    if (job.state !== 'running') return refuse('job ended', 'this job has ended');
    if (!proc || proc.generation !== job.generation) return refuse('stale generation', 'this call is from an older generation of the job');
    const mandate = mandateOf(job);
    if (!mandate) return refuse('no mandate', 'this job has no mandate');
    const tool = request && request.tool;
    const given = request && request.args;
    const started = now();
    const record = (ok, bytes) => {
      if (!Array.isArray(job.calls)) job.calls = [];
      job.calls.push({ tool: String(tool), args: given && typeof given === 'object' ? JSON.parse(JSON.stringify(given)) : {}, at: started, ms: now() - started, bytes, ok });
    };
    const refuseCall = (status, error) => { record(false, 0); return refuse(status, error); };

    const row = rows.get(tool);
    if (!row) return refuseCall('unknown tool', `no tool named ${tool}`);
    if (!mandate.verbs.includes(tool)) return refuseCall('not in mandate', `${tool} is not in this job's mandate`);
    const checked = validate(row.inputSchema, given);
    if (checked.error) return refuseCall('invalid', checked.error);
    const args = checked.args;
    if (mandate.node !== '') return refuseCall('not this node', `this job is bound to node ${mandate.node}, which has no binding here`);

    if (tool === 'consult') {
      if (typeof consult !== 'function') return refuseCall('unavailable', 'consult has no binding');
      let out;
      try {
        out = await consult({ job, proc, args });
      } catch (e) {
        if (log) log.warn('assistant-tools', `consult: ${(e && e.message) || e}`);
        return refuseCall('error', `consult failed: ${(e && e.message) || e}`);
      }
      if (!out || !out.ok) { record(false, 0); return out && out.status ? out : refuse('error', 'consult failed'); }
      const reply = cutBytes(String(out.reply || ''), TEXT_CAP, NARROW_LINE);
      record(true, Buffer.byteLength(reply));
      return { ok: true, status: 'ok', reply };
    }

    if (ACT_VERBS.includes(tool)) {
      if (!acts || typeof acts.run !== 'function') return refuseCall('unavailable', `${tool} has no act gate`);
      let out;
      try {
        out = await acts.run({ job, generation: proc.generation, verb: tool, args });
      } catch (e) {
        if (log) log.warn('assistant-tools', `${tool}: ${(e && e.message) || e}`);
        return refuseCall('error', `${tool} failed: ${(e && e.message) || e}`);
      }
      if (!out || !out.ok) { record(false, 0); return out && out.status ? out : refuse('error', `${tool} failed`); }
      record(true, Buffer.byteLength(String(out.reply || '')));
      return out;
    }

    const bound = mandate.team !== ALL_TEAMS;
    const local = ports && ports.local;
    if (TEAM_ARG_VERBS.has(tool)) {
      if (args.team === undefined && bound) args.team = mandate.team;
      if (bound && args.team !== mandate.team) return refuseCall('not your team', `not your team: this job is bound to team ${mandate.team}`);
      if (args.team === undefined && tool !== 'inbox') return refuseCall('invalid', 'missing key: team');
    } else if (tool === 'records') {
      if (bound && args.scope !== mandate.team) return refuseCall('not your team', `not your team: this job is bound to team ${mandate.team}`);
    } else if (SEAT_ARG_VERBS.has(tool) && bound) {
      const seatTeam = local && typeof local.seatTeam === 'function' ? local.seatTeam(args.seat) : null;
      if (seatTeam !== mandate.team) return refuseCall('not your team', `not your team: this job is bound to team ${mandate.team}`);
    }

    const portName = PORT_NAME[tool] || tool;
    if (!local || typeof local[portName] !== 'function') return refuseCall('unavailable', `${tool} has no local binding`);
    if (EXTEND_MS[tool] && ctl && typeof ctl.extend === 'function') ctl.extend(EXTEND_MS[tool]);
    let text;
    try {
      const out = await PORT_CALL[tool](local, args);
      text = out === null ? null : FORMAT[tool](out, args);
    } catch (e) {
      if (log) log.warn('assistant-tools', `${tool}: ${(e && e.message) || e}`);
      return refuseCall('error', `${tool} failed: ${(e && e.message) || e}`);
    }
    if (text === null) return refuseCall('not found', `${tool}: nothing found for ${JSON.stringify(args)}`);
    const reply = cutBytes(String(text), TEXT_CAP, NARROW_LINE);
    record(true, Buffer.byteLength(reply));
    return { ok: true, status: 'ok', reply };
  }

  return { handle };
}

module.exports = { createTools, validate, cutBytes, CATALOG, TEXT_CAP, NARROW_LINE, ALL_TEAMS, EXTEND_MS };
