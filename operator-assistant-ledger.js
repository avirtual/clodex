'use strict';

const fs = require('fs');
const path = require('path');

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

  function dispatch({ id, now, topic }) {
    return append({ at: new Date(now).toISOString(), day: localDay(now), id, kind: 'dispatch', topic });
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
    return { usd: round6(ts.reduce((n, t) => n + (Number(t.usd) || 0), 0)), turns: ts.length, unsettled: ts.filter((t) => t.kind === 'dispatch').length };
  }

  function total() {
    const ts = turns();
    return { usd: round6(ts.reduce((n, t) => n + (Number(t.usd) || 0), 0)), unsettled: ts.filter((t) => t.kind === 'dispatch').length };
  }

  return { dispatch, settle, day, total, lines };
}

module.exports = { createLedger, localDay };
