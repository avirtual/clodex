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
  const { tokens, words } = addresses(trimmed);
  if (!tokens.length) {
    if (!current) return { refuse: 'no-thread' };
    return { targets: [current], signal: 'previous', candidate: current };
  }
  if (tokens.length > maxFanout) return { refuse: 'too-many', detail: `at most ${maxFanout} topics per message` };
  const targets = [];
  for (const t of tokens) {
    const name = t.toLowerCase() === FRONT ? FRONT : resolve(t);
    if (!name) return { refuse: 'unknown-thread', detail: t };
    if (!targets.includes(name)) targets.push(name);
  }
  const candidate = targets.length === 1 ? targets[0] : current;
  if (!words.trim()) return { targets: [], signal: 'address', candidate };
  return { targets, signal: 'address', candidate, words };
}

module.exports = { route, addresses, MAX_FANOUT, FRONT };
