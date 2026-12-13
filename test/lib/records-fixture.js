'use strict';

const fs = require('node:fs');
const path = require('node:path');

const K3FQ = [
  'id: avh-20261212-k3fq',
  'scope: avh',
  'node: murmur',
  'writer: avh-lead',
  'recorded_at: 2026-12-12T17:59:16Z',
  'kind: decision',
  'topics: ride-xp',
  'taken_by: principal',
  'at: 2026-12-12T17:57:01Z',
  'supersedes: avh-20261201-p7ma all replaces',
  'supersedes: avh-20261209-h4tn c4 reverses',
  'depends_on: avh-20261209-h4tn',
  'name: ride xp = experience a horse earns while it is ridden',
  '',
  'c1 statement: A horse earns ride XP for at most 2 hours of riding a day.',
  'c1 quote: a horse earns ride xp for at most 2 hours of riding a day',
  'c2 statement: The pay formula is kept as it is.',
  'c3 unknown: Whether the 2 hours are moving time or time in the world.',
];

const P7MA = [
  'id: avh-20261201-p7ma',
  'scope: avh',
  'node: murmur',
  'writer: avh-lead',
  'recorded_at: 2026-12-01T10:00:00Z',
  'kind: decision',
  'topics: ride-xp',
  'taken_by: self',
  '',
  'c1 statement: A horse earns ride XP for every hour ridden.',
];

const H4TN = [
  'id: avh-20261209-h4tn',
  'scope: avh',
  'node: murmur',
  'writer: avh-lead',
  'recorded_at: 2026-12-09T12:00:00Z',
  'kind: decision',
  'topics: ride-xp',
  'taken_by: principal',
  '',
  'c1 statement: Ride XP is paid by the hour.',
  'c1 quote: pay ride xp by the hour',
  'c2 reason: Players asked for a simple rule.',
  'c3 statement: The pay formula is kept as it is.',
  'c4 rejected: A daily cap on ride XP.',
];

const text = (lines) => `${lines.join('\n')}\n`;

const FIXTURE = {
  'avh-20261212-k3fq': text(K3FQ),
  'avh-20261201-p7ma': text(P7MA),
  'avh-20261209-h4tn': text(H4TN),
};

function writeScope(root, scope, files) {
  const dir = path.join(root, scope, 'records');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${name}.md`), body);
  return dir;
}

module.exports = { K3FQ, P7MA, H4TN, FIXTURE, text, writeScope };
