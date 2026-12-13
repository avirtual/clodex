'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { appendDurable, readDurable } = require('./operator-assistant-oplog');
const { ticketTitle } = require('./tickets-store');

const ACT_VERBS = Object.freeze(['request_status', 'message_lead']);
const MODES = Object.freeze(['on', 'dry', 'off']);
const ALL_TEAMS = '*';
const OFF_REASON = 'acting is off';
const OFF_WORDING = 'Prevents new Assistant actions; work already accepted may complete.';
const OUTCOME_STATES = new Set(['delivered', 'queued', 'refused']);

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
  mintRef = () => `as-${crypto.randomBytes(8).toString('hex')}`,
  log = null,
}) {
  const claims = new Map();
  for (const e of read()) {
    if (e.kind !== 'act' || typeof e.op !== 'string') continue;
    if (e.state === 'pending') claims.set(e.op, { ...e, state: 'unknown' });
    else if (OUTCOME_STATES.has(e.state) && claims.has(e.op)) claims.set(e.op, { ...claims.get(e.op), state: e.state, code: e.code });
  }

  let tail = Promise.resolve();
  function serial(fn) {
    const p = tail.then(fn);
    tail = p.catch(() => {});
    return p;
  }

  const refuse = (status, error) => ({ ok: false, status, error });
  const alive = (job, generation) => !!job && job.state === 'running' && job.generation === generation;

  function mandateOf(job) {
    const m = job && job.mandate;
    if (!m || typeof m.team !== 'string' || !m.team || !Array.isArray(m.verbs)) return null;
    return { node: typeof m.node === 'string' ? m.node : '', team: m.team, verbs: m.verbs.map(String) };
  }

  function precheck(job, generation, verb) {
    if (!alive(job, generation)) return { refusal: refuse('job ended', 'this job has ended or is from an older generation') };
    const mandate = mandateOf(job);
    if (!mandate) return { refusal: refuse('no mandate', 'this job has no mandate') };
    if (!ACT_VERBS.includes(verb)) return { refusal: refuse('unknown tool', `no act named ${verb}`) };
    if (!mandate.verbs.includes(verb)) return { refusal: refuse('not in mandate', `${verb} is not in this job's mandate`) };
    if (mandate.node !== '') return { refusal: refuse('not this node', `this job is bound to node ${mandate.node}, which has no binding here`) };
    if (mode() === 'off') return { refusal: refuse(OFF_REASON, OFF_REASON) };
    return { mandate };
  }

  async function resolve(job, mandate, verb, args) {
    if (mandate.team === ALL_TEAMS && verb === 'request_status') return { refusal: refuse('invalid', 'request_status needs a job bound to one team') };
    const team = verb === 'message_lead' ? args.team : mandate.team;
    if (typeof team !== 'string' || !team) return { refusal: refuse('invalid', 'missing key: team') };
    if (mandate.team !== ALL_TEAMS && team !== mandate.team) return { refusal: refuse('not your team', `not your team: this job is bound to team ${mandate.team}`) };
    const seat = await resolveLead(team);
    if (typeof seat !== 'string' || !seat) return { refusal: refuse('no lead', `team ${team} has no running lead`) };
    const to = { node: mandate.node, team, seat };
    if (verb === 'request_status') {
      const t = await ticketOf({ team, id: args.ticket });
      if (!t) return { refusal: refuse('not found', `request_status: no ticket ${args.ticket} on team ${team}`) };
      const version = ticketVersion(t);
      return { to, payload: statusTemplate(args.ticket, ticketTitle(t.spec || '')), op: operationId(verb, [to.node, to.team, to.seat, args.ticket, version]), subject: { ticket: args.ticket, version } };
    }
    const text = String(args.text == null ? '' : args.text);
    if (!text.trim()) return { refusal: refuse('invalid', 'text must not be empty') };
    return { to, payload: text, op: operationId(verb, [to.node, to.team, to.seat, String(job.id || ''), sha(text)]), subject: null };
  }

  function entryOf(job, mandate, verb, r, state, disposition, ref) {
    const e = { kind: 'act', state, op: r.op, verb, job: job.id == null ? null : job.id, mandate, trigger: job.trigger == null ? null : job.trigger, to: r.to, payload: r.payload, disposition };
    if (r.subject) e.subject = r.subject;
    if (ref) e.ref = ref;
    return e;
  }

  async function run({ job, generation, verb, args = {} }) {
    const first = precheck(job, generation, verb);
    if (first.refusal) return first.refusal;
    let r;
    try {
      r = await resolve(job, first.mandate, verb, args);
    } catch (e) {
      return refuse('error', `${verb} failed: ${(e && e.message) || e}`);
    }
    if (r.refusal) return r.refusal;

    return serial(() => {
      const last = precheck(job, generation, verb);
      if (last.refusal) return last.refusal;
      const mandate = last.mandate;
      const position = mode();
      if (position === 'off') return refuse(OFF_REASON, OFF_REASON);
      if (position === 'dry') {
        try {
          append(entryOf(job, mandate, verb, r, 'would', 'dry'), now());
        } catch {
          return refuse('log unavailable', 'log unavailable: nothing was sent');
        }
        return { ok: true, status: 'would', reply: `dry run: would have sent to ${r.to.seat} on team ${r.to.team}; nothing was sent` };
      }
      const prior = claims.get(r.op);
      if (prior) {
        if (prior.state === 'unknown') return refuse('unknown', 'an equal operation was claimed before a restart and its outcome is unknown; not sent, do not retry');
        return refuse('duplicate', `duplicate: this operation was already claimed (${prior.state}); not sent again`);
      }
      const ref = mintRef();
      const claim = entryOf(job, mandate, verb, r, 'pending', 'on', ref);
      try {
        append(claim, now());
      } catch {
        return refuse('log unavailable', 'log unavailable: nothing was sent');
      }
      claims.set(r.op, { ...claim, state: 'pending' });
      let res;
      try {
        res = deliverAsOperator(r.to.seat, r.payload, { ref });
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
      if (outcome.state === 'queued') return { ok: true, status: 'queued', reply: `queued for ${r.to.seat} on team ${r.to.team} (ref ${ref}); it will be delivered when the seat is ready; do not retry` };
      return { ok: true, status: 'delivered', reply: `delivered to ${r.to.seat} on team ${r.to.team} (ref ${ref}); do not retry` };
    });
  }

  function setMode(next) {
    if (!MODES.includes(next)) return Promise.reject(new Error(`mode must be one of ${MODES.join(', ')}`));
    return serial(() => { if (writeMode) writeMode(next); return next; });
  }

  function listClaims() {
    return [...claims.values()].map((c) => ({ ...c }));
  }

  return { run, setMode, claims: listClaims, mode: () => mode() };
}

module.exports = { createActs, fileMode, modeFrom, statusTemplate, ticketVersion, operationId, ACT_VERBS, MODES, OFF_REASON, OFF_WORDING };
