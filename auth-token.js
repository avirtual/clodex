// auth-token.js — the single operator-token predicate shared by both HTTP hosts
// (web-host.js and remote.js). One place decides "does this request carry the
// configured secret", so the two wires can't drift apart.
// Pure leaf: no electron, no I/O, no host state — just a token string in and
// a { check, fromReq } pair out. NEW module — deliberately NOT in the leak-scanner
// lists; it isn't a coordinator extraction, it's a fresh shared primitive.
'use strict';

const crypto = require('crypto');

// Build a gate for one configured token (or null/empty = "no token configured").
//   check(provided)  → does `provided` match the configured secret?
//     - no token configured → true.
//     - token configured → a constant-time compare over equal-length buffers.
//       A length mismatch short-circuits to false WITHOUT a timingSafeEqual call
//       (it throws on unequal lengths), so the length is the only thing a timing
//       side-channel could learn — never a prefix of the secret.
//   fromReq(req)     → pull a candidate token off a Node http request, in
//     precedence order: `?token=` query, then `Authorization: Bearer`. A cookie
//     is never a token source: remote.js keeps its own session cookie.
//   configured       → whether a token is set, so a caller can branch on
//     presence without re-deriving it.
function makeTokenGate(token) {
  const configured = !!(token && String(token).length);
  const secret = configured ? Buffer.from(String(token), 'utf8') : null;

  function check(provided) {
    if (!configured) return true;
    if (provided == null) return false;
    const p = Buffer.from(String(provided), 'utf8');
    if (p.length !== secret.length) return false;   // no equal-length buffer → no compare
    return crypto.timingSafeEqual(p, secret);
  }

  function fromReq(req) {
    try {
      const u = new URL(req.url, 'http://localhost');
      const q = u.searchParams.get('token');
      if (q) return q;
    } catch { /* malformed url — fall through to header */ }
    const auth = (req.headers && req.headers['authorization']) || '';
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (m) return m[1];
    return null;
  }

  return { check, fromReq, configured };
}

function isLoopbackHost(h) {
  const host = String(h || '').toLowerCase();
  return host === '127.0.0.1' || host === '::1' || host === 'localhost' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

const LOOPBACK_HOST_RE = /^(?:localhost|\[::1\]|127\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::\d{1,5})?$/;
const IP_LITERAL_HOST_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;

function originRefusal(req, { ipHost = false } = {}) {
  const headers = (req && req.headers) || {};
  const host = String(headers.host || '').toLowerCase();
  if (!LOOPBACK_HOST_RE.test(host) && !(ipHost && IP_LITERAL_HOST_RE.test(host))) return 'Host';
  return originMismatch(req);
}

function originMismatch(req) {
  const headers = (req && req.headers) || {};
  const host = String(headers.host || '').toLowerCase();
  const origin = headers.origin;
  if (origin == null) return null;
  let u;
  try { u = new URL(String(origin)); } catch { return 'Origin'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Origin';
  const defaultPort = u.protocol === 'https:' ? ':443' : ':80';
  const want = host.endsWith(defaultPort) ? host.slice(0, -defaultPort.length) : host;
  return u.host === want ? null : 'Origin';
}

function originAllowed(req, opts) {
  return originRefusal(req, opts) === null;
}

module.exports = { makeTokenGate, isLoopbackHost, originAllowed, originRefusal, originMismatch };
