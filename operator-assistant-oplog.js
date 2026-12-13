'use strict';

const fs = require('fs');
const path = require('path');

function createOplog({ dir }) {
  function append(entry, now) {
    const at = new Date(now).toISOString();
    const line = { at, ...entry };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(dir, `${at.slice(0, 7)}.jsonl`), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    return line;
  }
  return { append };
}

module.exports = { createOplog };

const DURABLE_KINDS = Object.freeze(['act', 'held']);

function appendDurable(dir, entry, now, fsImpl = fs) {
  if (!entry || !DURABLE_KINDS.includes(entry.kind)) throw new Error(`appendDurable: kind must be one of ${DURABLE_KINDS.join(', ')}`);
  const at = new Date(now).toISOString();
  const line = { at, ...entry };
  fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fd = fsImpl.openSync(path.join(dir, `${at.slice(0, 7)}.jsonl`), 'a', 0o600);
  try {
    fsImpl.writeSync(fd, `${JSON.stringify(line)}\n`);
    fsImpl.fsyncSync(fd);
  } finally {
    fsImpl.closeSync(fd);
  }
  return line;
}

function readDurable(dir, fsImpl = fs) {
  let names;
  try { names = fsImpl.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names.filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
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
