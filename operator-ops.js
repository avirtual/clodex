'use strict';

const path = require('path');
const nodeCrypto = require('crypto');
const { atomicWriteFileSync, lineBreakOwed } = require('./fs-util');

const FILE_NAME = 'operator-ops.jsonl';
const OP_RE = /^[A-Za-z0-9_-]{8,64}$/;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const TEXT_MAX = 16 * 1024;
const STATES = Object.freeze(['accepted', 'delivered', 'refused']);
const UNKNOWN_REASON = 'accepted before the node restarted; delivery not confirmed; it will never be sent';

function statusText(id, title) {
  return `Status update requested on ticket ${id} "${title}": where does it stand, and what is it waiting on?`;
}

function validRow(r) {
  return !!r && typeof r === 'object' && typeof r.client === 'string' && OP_RE.test(r.op)
    && typeof r.team === 'string' && typeof r.verb === 'string' && typeof r.hash === 'string'
    && STATES.includes(r.state) && Number.isFinite(r.time);
}

function createOperatorOps({ dir, fs, crypto = nodeCrypto, now = Date.now }) {
  const file = path.join(dir, FILE_NAME);
  const entries = new Map();
  let loaded = false;
  const keyOf = (client, op) => `${client}\n${op}`;
  const hashOf = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

  function fold(row) {
    const k = keyOf(row.client, row.op);
    const e = entries.get(k) || { accepted: null, outcome: null };
    if (row.state === 'accepted') { if (!e.accepted) e.accepted = row; } else if (!e.outcome) e.outcome = row;
    entries.set(k, e);
  }

  function load() {
    if (loaded) return;
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (!e || e.code !== 'ENOENT') throw new Error(`${FILE_NAME} is unreadable`);
    }
    const floor = now() - RETENTION_MS;
    const kept = [];
    let pruned = false;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let row = null;
      try { row = JSON.parse(line); } catch {}
      if (!validRow(row)) continue;
      if (row.time < floor) { pruned = true; continue; }
      kept.push(line);
      fold(row);
    }
    if (pruned) {
      atomicWriteFileSync(file, kept.length ? kept.join('\n') + '\n' : '');
      try { fs.chmodSync(file, 0o600); } catch {}
    }
    for (const e of entries.values()) {
      if (e.accepted && !e.outcome) e.outcome = { ...e.accepted, state: 'unknown', reason: UNKNOWN_REASON };
    }
    loaded = true;
  }

  function append(row) {
    const lead = lineBreakOwed(file, fs);
    const fd = fs.openSync(file, 'a', 0o600);
    try {
      fs.writeSync(fd, lead + JSON.stringify(row) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fold(row);
    return row;
  }

  function lookup(client, op) {
    load();
    return entries.get(keyOf(client, op)) || null;
  }

  function accept({ client, op, team, verb, subject, len, ticket = null }) {
    load();
    const row = { client, op, team, verb, hash: hashOf(subject), len, state: 'accepted', reason: null, time: now() };
    if (ticket) row.ticket = ticket;
    return append(row);
  }

  function finish(accepted, state, reason = null) {
    const row = { ...accepted, state, reason, time: now() };
    return append(row);
  }

  return { lookup, accept, finish, hashOf, file };
}

module.exports = { createOperatorOps, statusText, OP_RE, TEXT_MAX, RETENTION_MS, FILE_NAME };
