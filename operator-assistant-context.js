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

function tierSentence(tier, scope, total) {
  if (tier === 'all') return `Attached: every record of ${scope} (${total} of ${total}).\n`;
  return `No record of ${scope} is loaded for this dispatch: records exist and are not loaded, ${total} of ${total}, as they do not fit. `
    + 'An answer that rests on them must say they are not loaded here, never that nothing was decided.\n';
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function fillOrder(all, rows) {
  const states = new Map();
  for (const r of rows) states.set(r.record, [...(states.get(r.record) || []), r.state]);
  const rank = (e) => {
    const s = states.get(e.record.id) || [];
    if (s.some(isOpen)) return 0;
    return s.length && s.every((x) => x === 'superseded') ? 2 : 1;
  };
  const at = (e) => e.record.recorded_at;
  return all
    .map((e) => ({ e, rank: rank(e), size: Buffer.byteLength(recordText(e)) }))
    .sort((a, b) => a.rank - b.rank || (at(a.e) === at(b.e) ? (a.e.record.id < b.e.record.id ? 1 : -1) : (at(a.e) < at(b.e) ? 1 : -1)));
}

function fill(order, room, lead) {
  const picked = new Set();
  let used = 0;
  for (const o of order) {
    const cost = o.size + (picked.size || lead ? 1 : 0);
    if (used + cost <= room) {
      picked.add(o.e);
      used += cost;
    }
  }
  return picked;
}

function partialSentence(order, picked) {
  const open = order.filter((o) => o.rank === 0);
  const openIn = open.filter((o) => picked.has(o.e)).length;
  const rest = order.filter((o) => o.rank === 1);
  const restIn = rest.filter((o) => picked.has(o.e));
  const gone = order.filter((o) => o.rank === 2);
  const goneIn = gone.filter((o) => picked.has(o.e)).length;
  const out = order.filter((o) => !picked.has(o.e));
  const parts = [];
  if (open.length) parts.push(openIn === open.length ? 'every record with an open clause' : `${openIn} of ${plural(open.length, 'record')} with an open clause`);
  if (restIn.length) {
    const oldest = restIn.map((o) => o.e.record.recorded_at).sort()[0];
    const gap = rest.filter((o) => !picked.has(o.e) && o.e.record.recorded_at > oldest).length;
    const except = gap ? ` except ${plural(gap, 'newer record')} that ${gap === 1 ? 'does' : 'do'} not fit whole` : '';
    parts.push(`the newest ${open.length ? 'of the rest ' : ''}back to ${oldest.slice(0, 10)}${except}`);
  } else if (rest.length) {
    parts.push('none of the rest');
  }
  if (gone.length) {
    const which = goneIn === gone.length ? 'every record' : `${goneIn ? goneIn : 'none'} of the ${plural(gone.length, 'record')}`;
    parts.push(`${which} superseded in full`);
  }
  const attached = order.filter((o) => picked.has(o.e)).map((o) => o.e.record.recorded_at).sort()[0];
  const older = out.every((o) => o.e.record.recorded_at < attached);
  return `Attached: ${picked.size} of ${plural(order.length, 'record')}, ${andList(parts)}; `
    + `${out.length} ${older ? 'older ' : ''}${out.length === 1 ? 'record is' : 'records are'} not loaded and can be read with the records tool.\n`;
}

function fitRecords(all, rows, measure, maxBytes, lead) {
  const order = fillOrder(all, rows);
  let reserve = 0;
  for (;;) {
    const picked = fill(order, maxBytes - measure(reserve), lead);
    if (!picked.size) return { tier: 'none', set: [] };
    const sentence = partialSentence(order, picked);
    const set = all.filter((e) => picked.has(e));
    const over = measure(Buffer.byteLength(sentence)) + order.filter((o) => picked.has(o.e)).reduce((n, o) => n + o.size + 1, lead ? 0 : -1) - maxBytes;
    if (over <= 0) return { tier: 'partial', set, sentence };
    reserve = Math.max(reserve + 1, Buffer.byteLength(sentence));
  }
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
  const result = (tier, set, sentence) => {
    const text = compose(now, [...note, sentence, ...set.map(recordText)]);
    return { text, attached: set.map((e) => e.record.id), bytes: Buffer.byteLength(text), tier };
  };
  const whole = result('all', all, tierSentence('all', scope, all.length));
  if (whole.bytes <= maxBytes) return whole;
  const { rows } = records.buildIndex(all.map((e) => e.record));
  const sentenceOnly = (n) => Buffer.byteLength(compose(now, [...note, ''])) + n;
  const fit = fitRecords(all, rows, sentenceOnly, maxBytes, true);
  return fit.tier === 'none' ? result('none', [], tierSentence('none', scope, all.length)) : result('partial', fit.set, fit.sentence);
}

const SEED_MAX_BYTES = 600000;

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
  const result = (tier, set, sentence) => {
    const text = [...prefix, ...set.map(recordText)].join('\n');
    return { text, sentence, attached: set.map((e) => e.record.id), bytes: Buffer.byteLength(text), tier, key };
  };
  const whole = result('all', all, tierSentence('all', name, all.length));
  if (loadAll || whole.bytes <= maxBytes) return whole;
  const { rows } = records.buildIndex(every.map((e) => e.record));
  const prefixBytes = Buffer.byteLength(prefix.join('\n'));
  const fit = fitRecords(all, rows, () => prefixBytes, maxBytes, prefix.length > 0);
  return fit.tier === 'none' ? result('none', [], tierSentence('none', name, all.length)) : result('partial', fit.set, fit.sentence);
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
