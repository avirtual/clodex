'use strict';

const fs = require('fs');
const path = require('path');
const { lineBreakOwed } = require('./fs-util');

const ID_RE = /^e-(\d{8})-(\d{4,})$/;
const LOG_LIMIT = 50;

function createOplog({ dir }) {
  let day = null;
  let seq = 0;
  let lastFile = null;
  let lastSize = -1;

  function sizeOf(name) {
    try { return fs.statSync(path.join(dir, name)).size; } catch { return -1; }
  }

  function files() {
    try {
      return fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
      return [];
    }
  }

  function lines(names = files()) {
    const out = [];
    for (const name of names) {
      let raw = '';
      try { raw = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
      for (const l of raw.split('\n')) {
        if (!l.trim()) continue;
        try { out.push(JSON.parse(l)); } catch { }
      }
    }
    return out;
  }

  function nextId(at) {
    const d = at.slice(0, 10).replace(/-/g, '');
    const name = `${at.slice(0, 7)}.jsonl`;
    if (d !== day || name !== lastFile || sizeOf(name) !== lastSize) {
      day = d;
      seq = 0;
      for (const l of lines([name])) {
        const m = ID_RE.exec(l && l.id);
        if (m && m[1] === d) seq = Math.max(seq, Number(m[2]));
      }
    }
    seq += 1;
    return `e-${d}-${String(seq).padStart(4, '0')}`;
  }

  function write(at, line) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = `${at.slice(0, 7)}.jsonl`;
    const file = path.join(dir, name);
    fs.appendFileSync(file, `${lineBreakOwed(file)}${JSON.stringify(line)}\n`, { mode: 0o600 });
    lastFile = name;
    lastSize = sizeOf(name);
    return line;
  }

  function append(entry, now) {
    const at = new Date(now).toISOString();
    return write(at, { id: nextId(at), at, ...entry });
  }

  function patch(id, fields, now) {
    const at = new Date(now).toISOString();
    const { id: _id, kind: _kind, ...kept } = fields || {};
    return write(at, { patch: id, at, ...kept });
  }

  function log({ before = null, limit = LOG_LIMIT, outcomes = false } = {}) {
    const order = [];
    const byId = new Map();
    const claims = new Map();
    for (const l of lines()) {
      if (!l || typeof l !== 'object') continue;
      if (typeof l.patch === 'string') {
        const e = byId.get(l.patch);
        if (!e) continue;
        const { patch: _p, at: _at, id: _id, kind: _kind, ...fields } = l;
        Object.assign(e, fields);
      } else if (typeof l.id === 'string' && !byId.has(l.id)) {
        const e = { ...l };
        byId.set(l.id, e);
        order.push(e);
      } else if (l.id === undefined && DURABLE_KINDS.includes(l.kind)) {
        const outcome = typeof l.op === 'string' && l.verb === undefined;
        if (outcome && outcomes && claims.has(l.op)) {
          const { at: _at, kind: _kind, op: _op, ...fields } = l;
          Object.assign(claims.get(l.op), fields);
        } else if (!outcome) {
          const e = { ...l };
          order.push(e);
          if (outcomes && e.kind === 'act' && typeof e.op === 'string' && e.state === 'pending') claims.set(e.op, e);
        }
      }
    }
    for (const c of claims.values()) if (c.state === 'pending') c.state = 'unknown';
    let end = order.length;
    if (before !== null) {
      const i = order.findIndex((e) => e.id === before);
      end = i < 0 ? 0 : i;
    }
    return order.slice(Math.max(0, end - limit), end);
  }

  return { append, patch, log };
}

module.exports = { createOplog, LOG_LIMIT };

const DURABLE_KINDS = Object.freeze(['act', 'held']);

function appendDurable(dir, entry, now, fsImpl = fs) {
  if (!entry || !DURABLE_KINDS.includes(entry.kind)) throw new Error(`appendDurable: kind must be one of ${DURABLE_KINDS.join(', ')}`);
  const at = new Date(now).toISOString();
  const line = { at, ...entry };
  fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${at.slice(0, 7)}.jsonl`);
  const lead = lineBreakOwed(file, fsImpl);
  const fd = fsImpl.openSync(file, 'a', 0o600);
  try {
    fsImpl.writeSync(fd, `${lead}${JSON.stringify(line)}\n`);
    fsImpl.fsyncSync(fd);
  } finally {
    fsImpl.closeSync(fd);
  }
  return line;
}

function readDurable(dir, fsImpl = fs, fromMonth = '') {
  let names;
  try { names = fsImpl.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names.filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n) && n.slice(0, 7) >= fromMonth).sort()) {
    let text;
    try { text = fsImpl.readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
    for (const raw of text.split('\n')) {
      if (!raw) continue;
      let e;
      try { e = JSON.parse(raw); } catch { continue; }
      if (e && DURABLE_KINDS.includes(e.kind)) out.push(e);
    }
  }
  return out;
}

module.exports.appendDurable = appendDurable;
module.exports.readDurable = readDurable;
module.exports.DURABLE_KINDS = DURABLE_KINDS;
