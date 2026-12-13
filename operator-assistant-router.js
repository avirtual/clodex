'use strict';

const MAX_FANOUT = 3;
const ADDRESS_RE = /^@(\S+)(?:\s+|$)/;
const FRONT = 'front';

function addresses(text) {
  const tokens = [];
  let rest = text;
  let m;
  while ((m = ADDRESS_RE.exec(rest))) {
    tokens.push(m[1]);
    rest = rest.slice(m[0].length);
  }
  return { tokens, words: rest };
}

function route(text, { current, resolve, maxFanout = MAX_FANOUT }) {
  const trimmed = text.trim();
  if (!trimmed) return { refuse: 'empty' };
  const toFront = (signal) => ({ targets: [FRONT], signal, candidate: null, words: trimmed });
  const { tokens, words } = addresses(trimmed);
  if (!tokens.length) {
    if (!current) return toFront('no-topic');
    return { targets: [current], signal: 'previous', candidate: current };
  }
  if (tokens.length > maxFanout) return toFront('too-many');
  const targets = [];
  for (const t of tokens) {
    const name = t.toLowerCase() === FRONT ? FRONT : resolve(t);
    if (!name) return toFront('unknown');
    if (!targets.includes(name)) targets.push(name);
  }
  const candidate = targets.length === 1 ? targets[0] : current;
  if (!words.trim()) return { targets: [], signal: 'address', candidate };
  return { targets, signal: 'address', candidate, words };
}

module.exports = { route, addresses, MAX_FANOUT, FRONT };
