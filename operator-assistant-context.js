'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isOpen, readScope } = require('./operator-assistant-card.js');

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
  const loaded = readScope(records, root, scope);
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

const SEED_MAX_BYTES = 160000;

function recordsKey(root, scope, extra) {
  const hash = crypto.createHash('sha256').update(`${extra}\n`);
  const dir = path.join(root, scope, 'records');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  for (const name of names) {
    const bytes = fs.readFileSync(path.join(dir, name));
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest('hex');
}

function otherTopicsSentence(scope, topic, loaded, rest) {
  const counts = new Map();
  for (const e of rest) for (const t of e.record.topics) counts.set(t, (counts.get(t) || 0) + 1);
  const list = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([t, n]) => `${t} (${n})`);
  const tail = list.length ? ` The scope's other topics exist and are not loaded in this thread: ${list.join(', ')}.` : '';
  return `This thread holds only the records of ${scope} whose topics name ${topic} (${loaded} of ${loaded + rest.length}).${tail}\n`;
}

function seedRecords(scope, { records, root, topic = null, maxBytes = SEED_MAX_BYTES, loadAll = false }) {
  const name = topic ? `${scope}/${topic}` : scope;
  const key = recordsKey(root, scope, `${topic || ''}\0${maxBytes}${loadAll ? '\0all' : ''}`);
  const loaded = readScope(records, root, scope);
  const every = loaded ? loaded.records : [];
  const all = topic ? every.filter((e) => e.record.topics.includes(topic)) : every;
  const prefix = topic ? [otherTopicsSentence(scope, topic, all.length, every.filter((e) => !e.record.topics.includes(topic)))] : [];
  if (!all.length) {
    const sentence = 'No records were attached to this dispatch.\n';
    const text = prefix.join('\n');
    return { text, sentence, attached: [], bytes: Buffer.byteLength(text), tier: 'all', key };
  }
  const { rows } = records.buildIndex(every.map((e) => e.record));
  const openIds = new Set(rows.filter((r) => isOpen(r.state)).map((r) => r.record));
  const tiers = [
    ['all', all],
    ['open', all.filter((e) => openIds.has(e.record.id))],
    ['none', []],
  ];
  let pick = null;
  for (const [tier, set] of tiers) {
    const sentence = tierSentence(tier, name, all.length, set.length);
    const text = [...prefix, ...set.map(recordText)].join('\n');
    pick = { text, sentence, attached: set.map((e) => e.record.id), bytes: Buffer.byteLength(text), tier, key };
    if (loadAll || pick.bytes <= maxBytes) break;
  }
  return pick;
}

function recordFiles(root, scope) {
  const dir = path.join(root, scope, 'records');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  const files = {};
  for (const name of names) files[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex').slice(0, 16);
  return files;
}

function recordsText(scope, { records, root, topic = null, ids }) {
  const want = new Set(ids);
  const loaded = readScope(records, root, scope);
  const picked = (loaded ? loaded.records : []).filter((e) => want.has(e.record.id) && (!topic || e.record.topics.includes(topic)));
  const text = picked.map(recordText).join('\n');
  return { text, ids: picked.map((e) => e.record.id), bytes: Buffer.byteLength(text) };
}

function turnContext(scope, { now = Date.now(), siblings = [], records = null }) {
  const note = siblings.length ? [fanOutNote(scope, siblings)] : [];
  const fresh = records ? [`Records written since this thread was loaded:\n\n${records}`] : [];
  return compose(now, [...note, ...fresh]);
}

module.exports = { build, seedRecords, turnContext, recordsKey, recordFiles, recordsText, DEFAULT_MAX_BYTES, SEED_MAX_BYTES };
