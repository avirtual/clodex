'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { appendDurable, readDurable, createOplog } = require('./operator-assistant-oplog');
const { ticketTitle } = require('./tickets-store');

const ACT_VERBS = Object.freeze(['request_status', 'message_lead']);
const MODES = Object.freeze(['on', 'dry', 'off']);
const ALL_TEAMS = '*';
const OFF_REASON = 'acting is off';
const WHICH_TEAM = 'which team';
const READ_ONLY = 'read only';
const ONE_PER_TURN = 'one per turn';
const WAITING = 'waiting';
const ASKED_KEEP = 256;
const sameQuestion = (a, b) => {
  const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s?.!]+$/, '');
  return norm(a) !== '' && norm(a) === norm(b);
};
const peerTarget = (job, args) => {
  const m = job && job.mandate;
  if (args && args.peer !== undefined) return true;
  return !!m && !m.team && !(Array.isArray(m.teams) && m.teams.length) && Array.isArray(m.peers) && m.peers.length > 0;
};
const SECRET_REASON = 'the message contains a credential; not sent';
const OFF_WORDING = 'Prevents new Assistant actions and stops every running answer.';
const OUTCOME_STATES = new Set(['delivered', 'queued', 'refused', 'abandoned']);
const NOT_SENT_CODES = new Set(['unknown', 'gone', 'held', 'empty', 'not-replyable', 'not-dispatched']);

function blockOf(claim) {
  if (!claim || claim.state === 'abandoned') return null;
  if (claim.state === 'refused') return NOT_SENT_CODES.has(claim.code) ? null : 'unknown';
  if (claim.state === 'unknown') return 'unknown';
  return 'duplicate';
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function modeFrom(acting, stopPresent) {
  if (stopPresent) return 'off';
  return MODES.includes(acting) ? acting : 'off';
}

function fileMode({ acting, stopFile, fsImpl = fs }) {
  return () => modeFrom(typeof acting === 'function' ? acting() : acting, !!stopFile && fsImpl.existsSync(stopFile));
}

function statusTemplate(id, title) {
  return `Status update requested on ticket ${id} "${title}": where does it stand, and what is it waiting on?`;
}

function ticketVersion(t) {
  return `${t.state || '?'}#${Array.isArray(t.events) ? t.events.length : 0}`;
}

function operationId(verb, parts) {
  return sha(JSON.stringify([verb, ...parts])).slice(0, 32);
}

function createActs({
  dir,
  deliverAsOperator,
  resolveLead,
  ticketOf,
  mode,
  writeMode = null,
  now = Date.now,
  append = (entry, at) => appendDurable(dir, entry, at),
  read = () => readDurable(dir),
  note = (entry, at) => createOplog({ dir }).append(entry, at),
  mintRef = () => `as-${crypto.randomBytes(8).toString('hex')}`,
  log = null,
  secretIn = null,
  watch = null,
  sourceOf = null,
  revalidate = null,
  ticketTeam = null,
  onSent = null,
  waitingFor = null,
}) {
  const claims = new Map();
  const asked = new Set();
  const askedThisTurn = (verb, key) => verb === 'message_lead' && asked.has(key);
  const markAsked = (verb, key) => {
    if (verb !== 'message_lead') return;
    asked.add(key);
    if (asked.size > ASKED_KEEP) asked.delete(asked.values().next().value);
  };
  const onePerTurn = () => refuse(ONE_PER_TURN, 'this turn already sent a question to a lead; only one is sent per turn');
  function stillWaiting(verb, r) {
    if (verb !== 'message_lead' || typeof waitingFor !== 'function') return null;
    let p = null;
    try { p = waitingFor(r.to.seat); } catch { p = null; }
    if (!p || !sameQuestion(p.question, r.payload)) return null;
    const at = Number.isFinite(p.sentAt) ? new Date(p.sentAt).toISOString() : null;
    return refuse(WAITING, `${r.to.seat} on team ${r.to.team} has not yet answered the same question${at ? `, asked at ${at}` : ''}${p.ref ? ` (ref ${p.ref})` : ''}; not sent again`);
  }
  for (const e of read()) {
    if (e.kind !== 'act' || typeof e.op !== 'string' || e.gate !== undefined) continue;
    if (e.state === 'pending') claims.set(e.op, { ...e, state: 'unknown' });
    else if (OUTCOME_STATES.has(e.state) && claims.has(e.op)) {
      const { at, kind, op, ...patch } = e;
      claims.set(op, { ...claims.get(op), ...patch });
    }
  }

  let tail = Promise.resolve();
  function serial(fn) {
    const p = tail.then(fn);
    tail = p.catch(() => {});
    return p;
  }

  const refuse = (status, error) => ({ ok: false, status, error });
  const alive = (job, generation, incarnation) => !!job && job.state === 'running' && job.generation === generation && (incarnation === undefined || job.incarnation === incarnation);

  function mandateOf(job) {
    const m = job && job.mandate;
    if (!m || typeof m.team !== 'string' || (!m.team && !Array.isArray(m.teams)) || !Array.isArray(m.verbs)) return null;
    return { node: typeof m.node === 'string' ? m.node : '', team: m.team, verbs: m.verbs.map(String) };
  }

  function precheck(job, generation, verb, incarnation, to = null) {
    if (!alive(job, generation, incarnation)) return { refusal: refuse('job ended', 'this job has ended or is from an older generation') };
    const mandate = mandateOf(job);
    if (!mandate) return { refusal: refuse('no mandate', 'this job has no mandate') };
    if (!ACT_VERBS.includes(verb)) return { refusal: refuse('unknown tool', `no act named ${verb}`) };
    if (!mandate.verbs.includes(verb)) return { refusal: refuse('not in mandate', `${verb} is not in this job's mandate`) };
    if (mandate.node !== '') return { refusal: refuse('not this node', `this job is bound to node ${mandate.node}, which has no binding here`) };
    if (mode() === 'off') return { refusal: refuse(OFF_REASON, OFF_REASON) };
    if (to && revalidate && !revalidate(job, to)) return { refusal: refuse('not your team', `not your team: team ${to.team} is no longer assigned to this member`) };
    return { mandate };
  }

  async function resolve(job, mandate, verb, args) {
    if (mandate.team === ALL_TEAMS && verb === 'request_status') return { refusal: refuse('invalid', 'request_status needs a job bound to one team') };
    if (mandate.team === ALL_TEAMS || !mandate.team) return { refusal: refuse(WHICH_TEAM, 'this job reads several teams and nothing names the one to send to; ask the operator which team') };
    const team = verb === 'message_lead' ? args.team : mandate.team;
    if (typeof team !== 'string' || !team) return { refusal: refuse('invalid', 'missing key: team') };
    if (mandate.team !== ALL_TEAMS && team !== mandate.team) return { refusal: refuse('not your team', `not your team: this job is bound to team ${mandate.team}`) };
    const seat = await resolveLead(team);
    if (typeof seat !== 'string' || !seat) return { refusal: refuse('no lead', `team ${team} has no running lead`) };
    const source = sourceOf ? sourceOf(team) : null;
    if (sourceOf && !source) return { refusal: refuse('not your team', `not your team: team ${team} is not a live source`) };
    const to = { node: mandate.node, team, seat, ...(source ? { source } : {}) };
    const dest = source ? [source, to.seat] : [to.node, to.team, to.seat];
    if (verb === 'request_status') {
      const t = await ticketOf({ team, id: args.ticket });
      if (!t) return { refusal: refuse('not found', `request_status: no ticket ${args.ticket} on team ${team}`) };
      if (ticketTeam && ticketTeam(t, team) !== team) return { refusal: refuse('not your team', `not your team: ticket ${args.ticket} belongs to another team`) };
      const version = ticketVersion(t);
      return { to, payload: statusTemplate(args.ticket, ticketTitle(t.spec || '')), op: operationId(verb, [...dest, args.ticket, version]), subject: { ticket: args.ticket, version } };
    }
    const text = String(args.text == null ? '' : args.text);
    if (!text.trim()) return { refusal: refuse('invalid', 'text must not be empty') };
    return { to, payload: text, op: operationId(verb, [...dest, String(job.id || ''), sha(text)]), subject: null };
  }

  function entryOf(job, mandate, verb, r, state, disposition, ref) {
    const e = { kind: 'act', state, op: r.op, verb, job: job.id == null ? null : job.id, mandate, trigger: job.trigger == null ? null : job.trigger, to: r.to, payload: r.payload, disposition };
    if (r.subject) e.subject = r.subject;
    if (ref) e.ref = ref;
    return e;
  }

  function gateRefusal(job, verb, refusal, extra = {}) {
    const e = { kind: 'act', state: 'refused', gate: refusal.status, reason: refusal.error, verb: String(verb), job: job && job.id != null ? job.id : null, trigger: job && job.trigger != null ? job.trigger : null, ...extra };
    try {
      note(e, now());
    } catch (err) {
      if (log) log.warn('assistant-acts', `gate refusal not logged: ${(err && err.message) || err}`);
    }
    return extra.blocked ? { ...refusal, blocked: extra.blocked } : refusal;
  }

  function blockedRefusal(kind, prior) {
    const blocked = { state: prior.state, at: prior.at || null, ref: prior.ref || null };
    if (prior.code !== undefined) blocked.code = prior.code;
    const error = kind === 'unknown'
      ? `an earlier send at ${blocked.at} (ref ${blocked.ref}) has an unknown outcome (${prior.state === 'refused' ? `refused: ${prior.code}` : prior.state}); not sent, do not retry`
      : `already asked at ${blocked.at} (ref ${blocked.ref}, ${prior.state}); not sent again`;
    return { refusal: refuse(kind, error), blocked };
  }

  async function run({ job, generation, incarnation, verb, args = {} }) {
    const turnKey = JSON.stringify([String((job && (job.seedOf || job.thread)) || ''), generation, incarnation === undefined ? null : incarnation]);
    const first = precheck(job, generation, verb, incarnation);
    if (first.refusal) return gateRefusal(job, verb, first.refusal);
    if (peerTarget(job, args)) return gateRefusal(job, verb, refuse(READ_ONLY, 'teams on another Clodex are read only; nothing was sent'));
    let r;
    try {
      r = await resolve(job, first.mandate, verb, args);
    } catch (e) {
      return gateRefusal(job, verb, refuse('error', `${verb} failed: ${(e && e.message) || e}`));
    }
    if (r.refusal) return gateRefusal(job, verb, r.refusal);
    if (secretIn && secretIn(r.payload)) return gateRefusal(job, verb, refuse('secret', SECRET_REASON), { to: r.to });

    return serial(() => {
      const last = precheck(job, generation, verb, incarnation, r.to);
      if (last.refusal) return gateRefusal(job, verb, last.refusal, { to: r.to });
      const mandate = last.mandate;
      const position = mode();
      if (position === 'off') return gateRefusal(job, verb, refuse(OFF_REASON, OFF_REASON), { to: r.to });
      if (position === 'dry') {
        if (askedThisTurn(verb, turnKey)) return gateRefusal(job, verb, onePerTurn(), { to: r.to });
        try {
          append(entryOf(job, mandate, verb, r, 'would', 'dry'), now());
        } catch {
          return gateRefusal(job, verb, refuse('log unavailable', 'log unavailable: nothing was sent'), { to: r.to });
        }
        markAsked(verb, turnKey);
        sentTo(job, r.to, false);
        return { ok: true, status: 'would', reply: `acting is set to dry run, so nothing was sent; it would have gone to ${r.to.seat} on team ${r.to.team}` };
      }
      const prior = claims.get(r.op);
      const kind = blockOf(prior);
      if (kind) {
        const b = blockedRefusal(kind, prior);
        return gateRefusal(job, verb, b.refusal, { to: r.to, blocked: b.blocked });
      }
      const waiting = stillWaiting(verb, r);
      if (waiting) return gateRefusal(job, verb, waiting, { to: r.to });
      if (askedThisTurn(verb, turnKey)) return gateRefusal(job, verb, onePerTurn(), { to: r.to });
      const ref = mintRef();
      const claim = entryOf(job, mandate, verb, r, 'pending', 'on', ref);
      const claimedAt = now();
      try {
        append(claim, claimedAt);
      } catch {
        return gateRefusal(job, verb, refuse('log unavailable', 'log unavailable: nothing was sent'), { to: r.to });
      }
      claims.set(r.op, { at: new Date(claimedAt).toISOString(), ...claim, state: 'pending' });
      const after = precheck(job, generation, verb, incarnation, r.to);
      if (after.refusal) {
        const dropped = { state: 'refused', code: 'not-dispatched' };
        claims.set(r.op, { ...claims.get(r.op), ...dropped });
        try {
          append({ kind: 'act', op: r.op, ...dropped }, now());
        } catch (e) {
          if (log) log.warn('assistant-acts', `outcome patch for ${r.op} not written: ${(e && e.message) || e}`);
        }
        return refuse(after.refusal.status, `${after.refusal.error}: claimed, not dispatched; nothing was sent`);
      }
      let res;
      let registered = false;
      let early = null;
      const onWrite = (disposition) => {
        if (disposition !== 'injected' && disposition !== 'parked') return;
        if (!registered) { if (early !== 'injected') early = disposition; return; }
        try {
          if (disposition === 'injected') watch.written(r.op);
          else watch.parked(r.op);
        } catch (e) { if (log) log.warn('assistant-acts', `reply watch for ${r.op}: ${(e && e.message) || e}`); }
      };
      try {
        res = deliverAsOperator(r.to.seat, r.payload, watch ? { ref, onWrite } : { ref });
      } catch {
        res = { ok: false, code: 'delivery' };
      }
      const outcome = res && res.ok ? { state: res.status === 'delivered' ? 'delivered' : 'queued' } : { state: 'refused', code: (res && res.code) || 'delivery' };
      claims.set(r.op, { ...claims.get(r.op), ...outcome });
      try {
        append({ kind: 'act', op: r.op, ...outcome }, now());
      } catch (e) {
        if (log) log.warn('assistant-acts', `outcome patch for ${r.op} not written: ${(e && e.message) || e}`);
      }
      if (outcome.state === 'refused') return refuse(`refused (${outcome.code})`, `${verb} to ${r.to.seat} was refused: ${outcome.code}; do not retry`);
      markAsked(verb, turnKey);
      const sent = outcome.state === 'queued'
        ? { ok: true, status: 'queued', reply: `queued for ${r.to.seat} on team ${r.to.team} (ref ${ref}); it will be delivered when the seat is ready; do not retry` }
        : { ok: true, status: 'delivered', reply: `delivered to ${r.to.seat} on team ${r.to.team} (ref ${ref}); do not retry` };
      sentTo(job, r.to, true);
      if (!watch) return sent;
      try {
        watch.sent({ op: r.op, ref, verb, to: r.to, payload: r.payload, job, written: early === 'injected' || outcome.state === 'delivered', parked: early === 'parked' });
      } catch (e) {
        if (log) log.warn('assistant-acts', `reply watch for ${r.op} not registered: ${(e && e.message) || e}`);
        return sent;
      }
      registered = true;
      return { ...sent, op: r.op };
    });
  }

  function sentTo(job, to, sent) {
    if (!onSent) return;
    try { onSent(job, to, sent); } catch (e) { if (log) log.warn('assistant-acts', `send anchor not kept: ${(e && e.message) || e}`); }
  }

  function dropSource(source, { by } = {}) {
    return serial(() => {
      const dropped = [];
      for (const [op, c] of claims) {
        if (!c.to || c.to.source !== source || !['pending', 'unknown'].includes(c.state)) continue;
        const patch = { state: 'abandoned', by };
        append({ kind: 'act', op, ...patch }, now());
        claims.set(op, { ...c, ...patch });
        dropped.push(op);
      }
      return dropped;
    });
  }

  function setMode(next) {
    if (!MODES.includes(next)) return Promise.reject(new Error(`mode must be one of ${MODES.join(', ')}`));
    return serial(() => { if (writeMode) writeMode(next); return next; });
  }

  function listClaims() {
    return [...claims.values()].map((c) => ({ ...c }));
  }

  function clearUnknown(op, { by } = {}) {
    return serial(() => {
      if (typeof by !== 'string' || !by) return { ok: false, error: 'by is required' };
      const c = claims.get(op);
      if (blockOf(c) !== 'unknown') return { ok: false, error: `no unknown claim ${op}` };
      const patch = { state: 'abandoned', by };
      append({ kind: 'act', op, ...patch }, now());
      claims.set(op, { ...c, ...patch });
      return { ok: true };
    });
  }

  return { run, setMode, clearUnknown, dropSource, claims: listClaims, mode: () => mode() };
}

module.exports = { createActs, fileMode, modeFrom, statusTemplate, ticketVersion, operationId, ACT_VERBS, MODES, OFF_REASON, OFF_WORDING, WHICH_TEAM, READ_ONLY, ONE_PER_TURN, WAITING };
