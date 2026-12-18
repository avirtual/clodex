'use strict';

const crypto = require('crypto');

const DETAIL_MAX = 4000;
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const SCREEN_REASON = 'a dialog on the seat screen: answer it in the seat terminal';
const CHOICE_REASON = 'the request offers no single-use allow and deny';

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  const out = JSON.stringify(v);
  return out === undefined ? 'null' : out;
}

function holdFingerprint(seat, incarnation, rec) {
  const r = rec || {};
  const body = canonicalJson({ seat, incarnation: incarnation == null ? null : incarnation, id: r.id, toolName: r.toolName == null ? null : r.toolName, input: r.input == null ? null : r.input });
  return crypto.createHash('sha256').update(body, 'utf8').digest('hex');
}

function capBytes(text, max) {
  if (Buffer.byteLength(text, 'utf8') <= max) return { text, truncated: false };
  let out = '';
  let n = 0;
  for (const ch of text) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (n + b > max) break;
    out += ch;
    n += b;
  }
  return { text: out, truncated: true };
}

function holdDetail(rec) {
  const r = rec || {};
  let raw;
  if (r.input != null) raw = typeof r.input === 'string' ? r.input : JSON.stringify(r.input, null, 2);
  else raw = String(r.preview || r.description || '');
  const { text, truncated } = capBytes(raw, DETAIL_MAX);
  return { detail: text, truncated };
}

function plainChoices(rec) {
  const choices = Array.isArray(rec && rec.choices) ? rec.choices : [];
  return choices.some((c) => c && c.kind === 'allow') && choices.some((c) => c && c.kind === 'deny');
}

function streamHoldRow(seat, incarnation, rec, refusal = null) {
  const { detail, truncated } = holdDetail(rec);
  const reason = refusal || (plainChoices(rec) ? null : CHOICE_REASON);
  return {
    seat,
    incarnation: incarnation == null ? null : incarnation,
    id: rec.id,
    tool: rec.toolName == null ? null : rec.toolName,
    title: rec.displayName == null ? null : rec.displayName,
    detail,
    truncated,
    choices: (Array.isArray(rec.choices) ? rec.choices : []).filter((c) => c && typeof c === 'object').map((c) => ({ id: c.id, label: c.label })),
    ts: Number.isFinite(rec.ts) ? rec.ts : null,
    fingerprint: holdFingerprint(seat, incarnation, rec),
    answerable: !reason,
    ...(reason ? { reason } : {}),
  };
}

function screenHoldRow(seat, incarnation, ts, reason) {
  return { seat, incarnation: incarnation == null ? null : incarnation, id: null, ts: Number.isFinite(ts) ? ts : null, answerable: false, reason };
}

module.exports = { canonicalJson, holdFingerprint, holdDetail, streamHoldRow, screenHoldRow, DETAIL_MAX, FINGERPRINT_RE, SCREEN_REASON, CHOICE_REASON };
