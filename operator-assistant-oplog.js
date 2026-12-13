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
