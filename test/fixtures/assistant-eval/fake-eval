#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const RECORDS = path.join(__dirname, '..', 'assistant-records');
const [cmd, id, out] = process.argv.slice(2);
if (cmd !== 'mount' || !id || !out) process.exit(2);
const item = fs.readFileSync(path.join(__dirname, 'CORPUS.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((x) => x.id === id);
if (!item || !item.snapshot) process.exit(1);
for (const scope of item.mount) {
  const from = path.join(RECORDS, scope, 'records');
  const to = path.join(out, scope, 'records');
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    const at = /^recorded_at: (.+)$/m.exec(fs.readFileSync(path.join(from, f), 'utf8'))[1];
    if (at <= item.snapshot) fs.copyFileSync(path.join(from, f), path.join(to, f));
  }
}
