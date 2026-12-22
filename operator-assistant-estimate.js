'use strict';

const { basisOf } = require('./operator-assistant-ledger.js');

const BYTES_PER_TOKEN = 4;
const DEFAULT_COLD_USD = 0.38;
const DEFAULT_COLD_BYTES = 129000;
const DEFAULT_WARM_USD = 0.01;
const DEFAULT_COLD_LIMIT_MS = 5 * 60 * 1000;
const MIN_MEASURED = 3;
const RECENT = 20;

const round4 = (x) => Math.round(x * 1e4) / 1e4;

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function settledTurns(ledger) {
  return ledger.turns()
    .filter((t) => t.kind === 'turn' && basisOf(t) === 'api' && !t.error && !t.byHand && (Number(t.usd) || 0) > 0)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

const isCold = (t) => (t.cacheWrite || 0) > 0 && (t.cacheWrite || 0) >= (t.cacheRead || 0);

function createEstimate({ ledger, coldLimitMs = DEFAULT_COLD_LIMIT_MS }) {
  function estimate(thread, now = Date.now()) {
    const bytes = Number(thread && thread.bytes) || 0;
    const last = thread && thread.lastTurnAt ? new Date(thread.lastTurnAt).getTime() : null;
    const warm = last != null && new Date(now).getTime() - last < coldLimitMs && !!thread.loadedKey && thread.loadedKey === thread.seedKey;
    const turns = settledTurns(ledger);
    if (warm) {
      const ws = turns.filter((t) => !isCold(t)).slice(-RECENT);
      if (ws.length >= MIN_MEASURED) return { warm, bytes, usd: round4(median(ws.map((t) => Number(t.usd)))), basis: 'measured' };
      return { warm, bytes, usd: DEFAULT_WARM_USD, basis: 'default' };
    }
    const cs = turns.filter(isCold).slice(-RECENT);
    const tokens = bytes / BYTES_PER_TOKEN;
    if (cs.length >= MIN_MEASURED) {
      const rate = cs.reduce((n, t) => n + Number(t.usd), 0) / cs.reduce((n, t) => n + t.cacheWrite, 0);
      return { warm, bytes, usd: round4(tokens * rate), basis: 'measured' };
    }
    return { warm, bytes, usd: round4(tokens * (DEFAULT_COLD_USD / (DEFAULT_COLD_BYTES / BYTES_PER_TOKEN))), basis: 'default' };
  }
  return { estimate };
}

function estimateLine(est) {
  const usd = est.usd.toFixed(2);
  return est.warm ? `next: warm, about ${usd}` : `next: cold, loads ${Math.round(est.bytes / 1000)} KB, about ${usd}`;
}

module.exports = { createEstimate, estimateLine, BYTES_PER_TOKEN, DEFAULT_COLD_LIMIT_MS };
