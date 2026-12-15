'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createTicketEvents } = require('../../ticket-events');
const { createEvents } = require('../../operator-assistant-events');
const { mkTmpRoot } = require('./tmp-roots');

function tapAssistant(store, root, team = 'team') {
  const dir = path.join(mkTmpRoot('assistant-tap-'), 'events');
  const saves = new Set();
  const tev = createTicketEvents({ store: { onSave: (fn) => { saves.add(fn); return () => saves.delete(fn); } }, teamsOfRoot: () => [team] });
  const q = createEvents({ dir });
  tev.on((e) => q.add(e));
  const sync = () => { const tickets = store.load(root); for (const fn of saves) fn(root, tickets); };
  sync();
  const lines = () => {
    sync();
    let text = '';
    try { text = fs.readFileSync(path.join(dir, 'queue.jsonl'), 'utf8'); } catch { return []; }
    return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };
  return {
    lines,
    kinds: (ticket) => lines().filter((l) => l.ticket === ticket).map((l) => l.kind),
    take: (at) => { sync(); return q.take('front', at); },
    dispose: () => tev.dispose(),
  };
}

module.exports = { tapAssistant };
