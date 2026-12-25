'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { lineBreakOwed } = require('./fs-util');

const pad = (n) => String(n).padStart(2, '0');
const round6 = (x) => Math.round(x * 1e6) / 1e6;
const sum = (xs) => xs.reduce((n, x) => n + x, 0);

const RESERVE_FLOOR_USD = 0.10;
const RESERVE_RECENT_TURNS = 50;
const UNTAGGED = 'untagged';
const COMPARE_BY = ['rev', 'role', 'kind'];
const BASES = Object.freeze(['api', 'plan', 'plan-credits']);
const basisOf = (row) => row.basis || 'api';

function localDay(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function appendLine(dir, file, obj) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, file);
  fs.appendFileSync(target, `${lineBreakOwed(target)}${JSON.stringify(obj)}\n`, { mode: 0o600 });
}

function rev({ core, catalogRev = '', config = {} }) {
  const keys = { model: config.model ?? null, effort: config.effort ?? null, seedMaxBytes: config.seedMaxBytes ?? null, permit: config.permit ?? null };
  if (typeof config.label === 'string' && config.label) keys.label = config.label;
  return crypto.createHash('sha256')
    .update(core).update('\0').update(String(catalogRev)).update('\0').update(JSON.stringify(keys))
    .digest('hex').slice(0, 8);
}

function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function p90(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.ceil(0.9 * s.length) - 1];
}

const toolCount = (tools) => (Array.isArray(tools) ? tools.length : Number(tools) || 0);

function normTag(tag, requests) {
  if (!tag) return undefined;
  return { rev: tag.rev, role: tag.role, kind: tag.kind, tools: toolCount(tag.tools), requests: tag.requests ?? requests };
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

  function reservation(estimateUsd = 0, basis = 'api') {
    const settled = turns().filter((t) => t.kind === 'turn' && basisOf(t) === basis).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const recent = settled.slice(-RESERVE_RECENT_TURNS).map((t) => Number(t.usd) || 0);
    return round6(Math.max(RESERVE_FLOOR_USD, 2 * Math.max(0, ...recent), 1.5 * (Number(estimateUsd) || 0)));
  }

  function dispatch({ id, now, topic, marker = null, estimateUsd = 0, basis = 'api' }) {
    const reservedUsd = reservation(estimateUsd, basis);
    return append({ at: new Date(now).toISOString(), day: localDay(now), id, kind: 'dispatch', topic, basis, ...(marker ? { marker } : {}), reservedUsd });
  }

  function settle({ id, now, day, topic, marker = null, model, result, error = null, tag = null, costUnknown = false, reservedUsd = 0, basis = 'api' }) {
    const u = (result && result.usage) || {};
    const requests = result ? result.numRequests : 0;
    const t = normTag(tag, requests);
    return append({
      at: new Date(now).toISOString(), day, id, kind: 'turn', topic, basis, ...(marker ? { marker } : {}), model,
      ...(costUnknown ? { usd: null, cost: 'unknown', reservedUsd } : { usd: result ? result.costUsd : 0 }),
      in: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, out: u.output_tokens || 0,
      requests, error, ...(t ? { tag: t } : {}),
    });
  }

  function settleByHand(id, usd, now = Date.now()) {
    const open = turns().find((t) => t.id === id && (t.kind === 'dispatch' || (t.kind === 'turn' && t.cost === 'unknown')));
    if (!open) return null;
    return append({ at: new Date(now).toISOString(), day: open.day, id, kind: 'turn', topic: open.topic, basis: basisOf(open), usd: round6(Number(usd) || 0), byHand: true });
  }

  function unsettledOf(ts) {
    const open = ts.filter((t) => t.kind === 'dispatch' || t.cost === 'unknown');
    return { unsettled: open.length, unsettledUsd: round6(sum(open.map((t) => Number(t.reservedUsd) || 0))) };
  }

  function perBasis(all) {
    return Object.fromEntries(BASES.map((basis) => {
      const ts = all.filter((t) => basisOf(t) === basis);
      return [basis, { usd: round6(sum(ts.map((t) => Number(t.usd) || 0))), turns: ts.length, ...unsettledOf(ts) }];
    }));
  }

  const day = (dayKey) => perBasis(turns().filter((t) => t.day === dayKey));
  const month = (monthKey) => perBasis(turns().filter((t) => String(t.day).startsWith(`${monthKey}-`)));
  const total = () => perBasis(turns());

  function compare({ by, days = null, now = Date.now() }) {
    if (!COMPARE_BY.includes(by)) throw new Error(`compare: by must be one of ${COMPARE_BY.join(', ')}`);
    let from = null;
    if (days != null) {
      const d = new Date(now);
      d.setDate(d.getDate() - (days - 1));
      from = localDay(d);
    }
    const groups = new Map();
    for (const t of turns()) {
      if (t.kind !== 'turn' || (from && t.day < from)) continue;
      const key = (t.tag && t.tag[by]) || UNTAGGED;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    const out = {};
    for (const key of [...groups.keys()].sort()) {
      out[key] = {};
      for (const basis of BASES) {
        const ts = groups.get(key).filter((t) => basisOf(t) === basis);
        if (!ts.length) continue;
        const usd = ts.map((t) => Number(t.usd) || 0);
        out[key][basis] = {
          turns: ts.length,
          usd: round6(sum(usd)),
          medianUsd: round6(median(usd)),
          p90Usd: round6(p90(usd)),
          medianTools: median(ts.map((t) => (t.tag ? toolCount(t.tag.tools) : 0))),
          medianRequests: median(ts.map((t) => Number(t.tag ? t.tag.requests : t.requests) || 0)),
        };
      }
    }
    return out;
  }

  return { dispatch, settle, settleByHand, reservation, day, month, total, compare, turns, lines };
}

module.exports = { createLedger, localDay, rev, basisOf, BASES, RESERVE_FLOOR_USD, UNTAGGED };
