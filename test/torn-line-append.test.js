'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createOperatorOps } = require('../operator-ops.js');
const { createLedger } = require('../operator-assistant-ledger.js');
const { createEvents } = require('../operator-assistant-events.js');
const { createOplog, appendDurable } = require('../operator-assistant-oplog.js');
const { createRouting } = require('../operator-assistant-routing.js');

const NOW = Date.parse('2026-03-15T12:00:00Z');
const TORN = '{"half":"rec';

const WRITERS = [
  {
    name: 'operator log',
    file: 'operator-ops.jsonl',
    write: (home) => createOperatorOps({ dir: home, fs, now: () => NOW })
      .accept({ client: 'c1', op: 'op-00000001', team: 't', verb: 'status', subject: 's', len: 1 }),
    read: (home) => !!createOperatorOps({ dir: home, fs, now: () => NOW }).lookup('c1', 'op-00000001'),
  },
  {
    name: 'assistant ledger',
    file: '2026-03.jsonl',
    write: (home) => createLedger({ dir: home }).dispatch({ id: 'turn-new', now: NOW, topic: 'x' }),
    read: (home) => createLedger({ dir: home }).lines().some((l) => l.id === 'turn-new'),
  },
  {
    name: 'assistant events',
    file: 'queue.jsonl',
    write: (home) => createEvents({ dir: home, now: () => NOW })
      .add({ kind: 'done', team: 'alpha', ticket: 't1', index: 1, at: NOW }),
    read: (home) => createEvents({ dir: home, now: () => NOW })
      .add({ kind: 'done', team: 'alpha', ticket: 't1', index: 1, at: NOW }) === null,
  },
  {
    name: 'assistant oplog',
    file: '2026-03.jsonl',
    write: (home) => createOplog({ dir: home }).append({ kind: 'note', text: 'new' }, NOW),
    read: (home) => createOplog({ dir: home }).log().some((e) => e.text === 'new'),
  },
  {
    name: 'assistant oplog durable',
    file: '2026-03.jsonl',
    write: (home) => appendDurable(home, { kind: 'act', op: 'op-new', verb: 'status' }, NOW),
    read: (home) => createOplog({ dir: home }).log().some((e) => e.op === 'op-new'),
  },
  {
    name: 'assistant routing',
    file: path.join('log', 'routes.jsonl'),
    write: (home) => createRouting({ home, now: () => NOW }).record('turn-new', { member: 'm', how: 'router' }),
    read: (home) => createRouting({ home, now: () => NOW }).routes().some((r) => r.turn === 'turn-new'),
  },
];

function fixture(t, w, seed) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'torn-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, w.file);
  if (seed !== null) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, seed);
  }
  return { home, file };
}

const badLines = (text) => text.split('\n').filter((l) => {
  if (!l) return false;
  try { JSON.parse(l); return false; } catch { return true; }
});

for (const w of WRITERS) {
  test(`${w.name}: a record after half a line in ${w.file} survives`, (t) => {
    const { home, file } = fixture(t, w, TORN);
    w.write(home);
    assert.ok(w.read(home));
    assert.deepStrictEqual(badLines(fs.readFileSync(file, 'utf8')), [TORN]);
  });

  test(`${w.name}: no blank line in ${w.file} after a complete, empty or missing file`, (t) => {
    const fresh = fixture(t, w, null);
    w.write(fresh.home);
    const one = fs.readFileSync(fresh.file, 'utf8');
    assert.ok(w.read(fresh.home));
    assert.match(one, /^\{[^\n]*\}\n$/);
    for (const seed of ['', '{"old":1}\n']) {
      const { home, file } = fixture(t, w, seed);
      w.write(home);
      const after = fs.readFileSync(file, 'utf8');
      assert.ok(after.startsWith(seed));
      assert.match(after.slice(seed.length), /^\{[^\n]*\}\n$/);
    }
  });
}
