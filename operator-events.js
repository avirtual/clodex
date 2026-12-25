'use strict';

const { kindOf } = require('./operator-assistant-events');

const RING_SIZE = 500;
const NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const TICKET_RE = /^t\d+$/;
const ATTENTION_RE = /^[a-z][a-z-]{0,31}$/;
const CURSOR_RE = /^([0-9a-f]{16})\.(\d{1,15})$/;
const SEAT_ATTENTION = 'seat-attention';
const HOLD = 'hold';
const HOLD_RESOLVED = 'hold_resolved';
const HOLD_KINDS = Object.freeze([HOLD, HOLD_RESOLVED]);
const HOLD_OUTCOMES = Object.freeze(['allowed', 'denied', 'gone']);
const HOLD_BY = Object.freeze(['lead', 'desktop', 'operator', 'exit']);
const HOLD_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const INCARNATION_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const { FINGERPRINT_RE } = require('./permission-holds');

function createOperatorEvents({ crypto, now = Date.now, ringSize = RING_SIZE, bootId = null } = {}) {
  const boot = bootId || crypto.randomBytes(8).toString('hex');
  const ring = [];
  const listeners = new Set();
  let seq = 0;

  const cursorOf = (n) => `${boot}.${n}`;

  function push(fields) {
    seq += 1;
    const ev = { cursor: cursorOf(seq), seq, ...fields };
    ring.push(ev);
    if (ring.length > ringSize) ring.splice(0, ring.length - ringSize);
    for (const fn of [...listeners]) {
      try { fn(ev); } catch {}
    }
    return ev;
  }

  function pushTicket(ev) {
    const kind = kindOf(ev);
    if (!kind || typeof ev.team !== 'string' || !NAME_RE.test(ev.team) || typeof ev.ticket !== 'string' || !TICKET_RE.test(ev.ticket)) return null;
    return push({
      kind,
      team: ev.team,
      ticket: ev.ticket,
      at: Number.isFinite(ev.at) ? ev.at : now(),
      ...(kind === 'review-verdict' ? { verdict: ev.verdict } : {}),
      ...(Number.isInteger(ev.round) && (kind === 'ticket-done' || kind === 'review-verdict') ? { round: ev.round } : {}),
    });
  }

  function pushAttention(seat, team, attn) {
    if (typeof seat !== 'string' || !NAME_RE.test(seat) || typeof team !== 'string' || !NAME_RE.test(team)) return null;
    const attention = attn && ATTENTION_RE.test(String(attn.kind)) ? attn.kind : null;
    if (attn && !attention) return null;
    return push({ kind: SEAT_ATTENTION, team, seat, attention, at: now() });
  }

  function pushHold(team, ev) {
    const e = ev || {};
    if (!HOLD_KINDS.includes(e.kind) || typeof team !== 'string' || !NAME_RE.test(team) || typeof e.seat !== 'string' || !NAME_RE.test(e.seat)) return null;
    if (typeof e.id !== 'string' || !HOLD_ID_RE.test(e.id) || typeof e.fingerprint !== 'string' || !FINGERPRINT_RE.test(e.fingerprint)) return null;
    const incarnation = typeof e.incarnation === 'string' && INCARNATION_RE.test(e.incarnation) ? e.incarnation : null;
    const base = { kind: e.kind, team, seat: e.seat, incarnation, id: e.id, fingerprint: e.fingerprint };
    if (e.kind === HOLD) return push({ ...base, at: now() });
    return push({
      ...base,
      outcome: HOLD_OUTCOMES.includes(e.outcome) ? e.outcome : 'gone',
      by: HOLD_BY.includes(e.by) ? e.by : null,
      at: now(),
    });
  }

  function parseCursor(raw) {
    const m = CURSOR_RE.exec(String(raw));
    return m ? { boot: m[1], seq: Number(m[2]) } : null;
  }

  function since(raw) {
    if (raw == null) return { gap: false, events: [] };
    const c = parseCursor(raw);
    if (!c || c.boot !== boot || c.seq > seq) return { gap: true, events: [] };
    const first = ring.length ? ring[0].seq : seq + 1;
    if (c.seq < first - 1) return { gap: true, events: [] };
    return { gap: false, events: ring.filter((e) => e.seq > c.seq) };
  }

  function on(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  return { pushTicket, pushAttention, pushHold, since, on, parseCursor, cursor: () => cursorOf(seq), bootId: boot };
}

module.exports = { createOperatorEvents, RING_SIZE, SEAT_ATTENTION, HOLD, HOLD_RESOLVED, CURSOR_RE, INCARNATION_RE };
