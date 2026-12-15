'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createTicketEvents } = require('../../ticket-events');
const { createEvents } = require('../../operator-assistant-events');
const { mkTmpRoot } = require('./tmp-roots');

function tapAssistant(store, team = 'team') {
  const dir = path.join(mkTmpRoot('assistant-tap-'), 'events');
  const tev = createTicketEvents({ store, teamsOfRoot: () => [team] });
  const q = createEvents({ dir });
  tev.on((e) => q.add(e));
  const lines = () => {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, 'queue.jsonl'), 'utf8'); } catch { return []; }
    return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };
  return {
    lines,
    kinds: (ticket) => lines().filter((l) => l.ticket === ticket).map((l) => l.kind),
    take: (at) => q.take('front', at),
    dispose: () => tev.dispose(),
  };
}

module.exports = { tapAssistant };
