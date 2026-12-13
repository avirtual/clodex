'use strict';

const MAX_FANOUT = 3;
const ADDRESS_RE = /^@(\S+)(?:\s+|$)/;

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
    if (!current) return { refuse: 'no-topic' };
    return { targets: [current], signal: 'previous', current };
  }
  if (tokens.length > maxFanout) return { refuse: 'too-many', detail: `at most ${maxFanout} topics per message` };
  const targets = [];
  for (const t of tokens) {
    const name = resolve(t);
    if (!name) return { refuse: 'unknown-topic', detail: t };
    if (!targets.includes(name)) targets.push(name);
  }
  const next = targets.length === 1 ? targets[0] : current;
  if (!words.trim()) return { targets: [], signal: 'address', current: targets.length === 1 ? targets[0] : current };
  return { targets, signal: 'address', current: next };
}

module.exports = { route, addresses, MAX_FANOUT };
