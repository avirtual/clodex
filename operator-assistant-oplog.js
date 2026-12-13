'use strict';

const fs = require('fs');
const path = require('path');

const ID_RE = /^e-(\d{8})-(\d{4,})$/;
const LOG_LIMIT = 50;

function createOplog({ dir }) {
  let day = null;
  let seq = 0;

  function files() {
    try {
      return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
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
    if (d !== day) {
      day = d;
      seq = 0;
      for (const l of lines([`${at.slice(0, 7)}.jsonl`])) {
        const m = ID_RE.exec(l && l.id);
        if (m && m[1] === d) seq = Math.max(seq, Number(m[2]));
      }
    }
    seq += 1;
    return `e-${d}-${String(seq).padStart(4, '0')}`;
  }

  function write(at, line) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(dir, `${at.slice(0, 7)}.jsonl`), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    return line;
  }

  function append(entry, now) {
    const at = new Date(now).toISOString();
    return write(at, { id: nextId(at), at, ...entry });
  }

  function patch(id, fields, now) {
    const at = new Date(now).toISOString();
    return write(at, { patch: id, at, ...fields });
  }

  function log({ before = null, limit = LOG_LIMIT } = {}) {
    const order = [];
    const byId = new Map();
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
      }
    }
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
