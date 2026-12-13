'use strict';

const fs = require('fs');
const path = require('path');

const MIN_RESERVE = 0.10;
const RECENT = 50;

const pad = (n) => String(n).padStart(2, '0');
const round6 = (x) => Math.round(x * 1e6) / 1e6;

function localDay(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function appendLine(dir, file, obj) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.appendFileSync(path.join(dir, file), `${JSON.stringify(obj)}\n`, { mode: 0o600 });
}

function createLedger({ dir }) {
  function lines() {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    const out = [];
    for (const name of names) {
      for (const raw of fs.readFileSync(path.join(dir, name), 'utf8').split('\n')) {
        if (!raw.trim()) continue;
        try { out.push(JSON.parse(raw)); } catch { }
      }
    }
    return out;
  }

  function turns() {
    const byId = new Map();
    for (const l of lines()) {
      if (!l || typeof l.id !== 'string') continue;
      const prev = byId.get(l.id);
      if (l.kind === 'turn' || !prev) byId.set(l.id, l);
    }
    return [...byId.values()];
  }

  function append(line) {
    appendLine(dir, `${line.day.slice(0, 7)}.jsonl`, line);
    return line;
  }

  function reserve({ id, now, topic, usd }) {
    return append({ at: new Date(now).toISOString(), day: localDay(now), id, kind: 'reserve', topic, usd });
  }

  function settle({ id, now, day, topic, model, result, error = null }) {
    const u = (result && result.usage) || {};
    return append({
      at: new Date(now).toISOString(), day, id, kind: 'turn', topic, model,
      usd: result ? result.costUsd : 0,
      in: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, out: u.output_tokens || 0,
      requests: result ? result.numRequests : 0, error,
    });
  }

  function day(dayKey) {
    const ts = turns().filter((t) => t.day === dayKey);
    return { usd: round6(ts.reduce((n, t) => n + (Number(t.usd) || 0), 0)), turns: ts.length, reserved: ts.filter((t) => t.kind === 'reserve').length };
  }

  function total() {
    return round6(turns().reduce((n, t) => n + (Number(t.usd) || 0), 0));
  }

  function recentMax(n = RECENT) {
    const settled = turns().filter((t) => t.kind === 'turn').slice(-n);
    return settled.reduce((m, t) => Math.max(m, Number(t.usd) || 0), 0);
  }

  function ceiling(now, ceilingUsd, floorUsd = 0) {
    const d = localDay(now);
    const { usd } = day(d);
    const reserveUsd = round6(Math.max(MIN_RESERVE, 2 * recentMax(), floorUsd));
    return { day: d, usd, ceilingUsd, reserve: reserveUsd, allowed: usd + reserveUsd <= ceilingUsd };
  }

  return { reserve, settle, day, total, recentMax, ceiling, lines };
}

module.exports = { createLedger, localDay, MIN_RESERVE };
