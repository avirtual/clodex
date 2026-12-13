'use strict';

const { isOpen } = require('./card.js');

const DEFAULT_MAX_BYTES = 32768;

function header(now) {
  const iso = new Date(now).toISOString();
  return `[Dispatch context from the host, for this turn only: it will not be in your history. Now: ${iso.slice(0, 10)} ${iso.slice(11, 16)}Z.]\n`;
}

function andList(xs) {
  return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

function fanOutNote(scope, siblings) {
  const others = andList(siblings);
  const tail = siblings.length === 1
    ? `The ${others} thread answers its own part; do not answer for it.`
    : `The ${others} threads answer their own parts; do not answer for them.`;
  return `This message was sent to the topics ${andList([scope, ...siblings])}. Answer the part that concerns ${scope}. ${tail}\n`;
}

function recordText(entry) {
  return `=== records/${entry.record.id}.md\n${entry.text.trimEnd()}\n`;
}

function tierSentence(tier, scope, total, attached) {
  if (tier === 'all') return `Attached: every record of ${scope} (${total} of ${total}).\n`;
  if (tier === 'open') {
    const settled = total - attached;
    return `Attached: every record of ${scope} that has a clause still open (${attached} of ${total}). `
      + `Settled records exist and are not loaded: ${settled} of ${total}, every clause in them closed; their absence does not mean a thing was never decided. `
      + 'A question about how a position came about needs them, so say that instead of guessing.\n';
  }
  return `No record of ${scope} is loaded for this dispatch: records exist and are not loaded, ${total} of ${total}, as they do not fit. `
    + 'An answer that rests on them must say they are not loaded here, never that nothing was decided.\n';
}

function compose(now, parts) {
  return `${header(now)}\n${parts.join('\n')}`;
}

function build(scope, { records, root, now = Date.now(), siblings = [], maxBytes = DEFAULT_MAX_BYTES }) {
  const note = siblings.length ? [fanOutNote(scope, siblings)] : [];
  let loaded = null;
  try {
    loaded = records.loadScope(root, scope);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  const all = loaded ? loaded.records : [];
  if (!all.length) {
    const text = `${header(now)}\n${[...note, 'No records were attached to this dispatch.\n'].join('\n')}`;
    return { text, attached: [], bytes: Buffer.byteLength(text), tier: 'all' };
  }
  const { rows } = records.buildIndex(all.map((e) => e.record));
  const openIds = new Set(rows.filter((r) => isOpen(r.state)).map((r) => r.record));
  const tiers = [
    ['all', all],
    ['open', all.filter((e) => openIds.has(e.record.id))],
    ['none', []],
  ];
  let pick = null;
  for (const [tier, set] of tiers) {
    const text = compose(now, [...note, tierSentence(tier, scope, all.length, set.length), ...set.map(recordText)]);
    pick = { text, attached: set.map((e) => e.record.id), bytes: Buffer.byteLength(text), tier };
    if (pick.bytes <= maxBytes) break;
  }
  return pick;
}

module.exports = { build, DEFAULT_MAX_BYTES };
