'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const card = require('./operator-assistant-card.js');
const retrieve = require('./operator-assistant-retrieve.js');
const { FEED_HEAD } = require('./operator-assistant-topics.js');
const { callName } = require('./operator-assistant-channel.js');

const { isOpen, readScope } = card;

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

function recordText(entry, metas = null) {
  return `=== records/${entry.record.id}.md, dated ${retrieve.recordDate(entry.record)}\n${metas ? retrieve.markedText(entry.text, metas.get(entry.record.id), metas) : entry.text.trimEnd()}\n${retrieve.recordedLine(entry.record)}\n`;
}

function ageWords(ms) {
  const min = Math.max(0, Math.floor(ms / 60000));
  if (min < 1) return 'less than a minute';
  if (min < 60) return plural(min, 'minute');
  const hours = Math.floor(min / 60);
  if (hours < 48) return plural(hours, 'hour');
  return plural(Math.floor(hours / 24), 'day');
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
    + `${out.length} ${older ? 'older ' : ''}${out.length === 1 ? 'record is' : 'records are'} not loaded and can be read with ${callName('records')}.\n`;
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
    const text = compose(now, [...note, sentence, ...set.map((e) => recordText(e))]);
    return { text, attached: set.map((e) => e.record.id), bytes: Buffer.byteLength(text), tier };
  };
  const whole = result('all', all, tierSentence('all', scope, all.length));
  if (whole.bytes <= maxBytes) return whole;
  const { rows } = records.buildIndex(all.map((e) => e.record));
  const sentenceOnly = (n) => Buffer.byteLength(compose(now, [...note, ''])) + n;
  const fit = fitRecords(all, rows, sentenceOnly, maxBytes, true);
  return fit.tier === 'none' ? result('none', [], tierSentence('none', scope, all.length)) : result('partial', fit.set, fit.sentence);
}

const HEAD_MAX_BYTES = 48000;
const HEAD_RECORD_BYTES = 24000;
const SENTENCE_ROOM = 1024;
const FEED_MAX_RECORDS = 8;
const FEED_MAX_BYTES = 16000;
const INDEX_HEAD = `=== Index of the records not loaded whole above, newest first: id, date, kind, topics, status. Metadata only: it says nothing of what a record decided; read the record whole with ${callName('records')} for that.\n`;
const RECORD_MARK_RE = /^=== records\/(\S+)\.md(?:, dated [^\n]*)?$/gm;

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

function scopeCatalog(records, root, scope) {
  const loaded = readScope(records, root, scope);
  const every = loaded ? loaded.records : [];
  const { rows } = records.buildIndex(every.map((e) => e.record));
  return { every, rows, metas: retrieve.catalog(every, rows) };
}

function dateRange(metas) {
  const days = metas.map((m) => m.date.slice(0, 10)).sort();
  return days[0] === days[days.length - 1] ? `on ${days[0]}` : `from ${days[0]} to ${days[days.length - 1]}`;
}

function headSentence({ scope, topic, total, whole, listed, slugCount, newest, gone = 0 }) {
  const slug = topic
    ? `This thread is about ${scope}/${topic}: its head starts from the ${plural(slugCount, 'record')} whose topics name ${topic}; the host-selected records and ${callName('records')} reach the whole scope ${scope}. `
    : '';
  const dated = ` The newest record here is from ${retrieve.minuteText(newest)}.`;
  if (whole === total) return `${slug}Loaded whole above: every record of ${scope} (${total} of ${total}). Records written later are named in the dispatch context; read them with ${callName('records')}.${dated}\n`;
  const held = whole ? `${whole} of the ${total} records of ${scope}, those with an open clause first, then the newest${gone ? `; ${plural(gone, 'record')} superseded in full ${gone === 1 ? 'is' : 'are'} never loaded whole and ${gone === 1 ? 'is' : 'are'} listed last in the index` : ''}` : `no record of ${scope}`;
  return `${slug}Loaded whole above: ${held}. Listed in the index by metadata only: ${listed}. Neither loaded nor listed: ${total - whole - listed}. `
    + `What you hold is a selection: anything not shown whole in this thread must be looked up with ${callName('records')} before you answer about it.${dated}\n`;
}

function head(scope, { records, root, topic = null, notes = '' }) {
  const key = recordsKey(root, scope, `${topic || ''}\0head`);
  const cardText = card.build(scope, { records, root, now: null, topic, brief: true }).text;
  const lead = `${notes}${cardText}\n`;
  const { every, rows, metas } = scopeCatalog(records, root, scope);
  const result = (tier, body, whole, listed) => {
    const text = `${lead}${body}`;
    return { text, key, tier, whole, listed, bytes: Buffer.byteLength(text), cardBytes: Buffer.byteLength(cardText) };
  };
  if (!every.length) return result('all', 'No records were attached to this dispatch.\n', [], []);
  const inSlug = (e) => !topic || e.record.topics.includes(topic);
  const mine = every.filter(inSlug);
  const order = [...fillOrder(mine, rows), ...fillOrder(every.filter((e) => !inSlug(e)), rows)].map((o) => o.e.record.id);
  const size = (id) => Buffer.byteLength(recordText(metas.get(id).entry, metas)) + 1;
  const picked = new Set();
  let used = 0;
  for (const id of order) {
    if (picked.has(id)) continue;
    const m = metas.get(id);
    const group = [...(m.full ? [] : [id]), ...m.ends.filter((x) => !picked.has(x))];
    if (!group.length) continue;
    const cost = group.reduce((n, x) => n + size(x), 0);
    if (used + cost > HEAD_RECORD_BYTES) continue;
    for (const x of group) picked.add(x);
    used += cost;
  }
  const wholeText = [...picked].map((id) => recordText(metas.get(id).entry, metas)).join('\n');
  const slugFirst = (m) => (inSlug(m.entry) ? 0 : 1);
  const left = [...metas.values()].filter((m) => !picked.has(m.id)).sort((a, b) => (Number(a.full) - Number(b.full)) || (slugFirst(a) - slugFirst(b)) || retrieve.newestFirst(a, b));
  let room = HEAD_MAX_BYTES - SENTENCE_ROOM - Buffer.byteLength(lead) - Buffer.byteLength(wholeText) - Buffer.byteLength(INDEX_HEAD) - 2;
  const lines = [];
  for (const m of left) {
    const line = `${retrieve.metaLine(m)}\n`;
    if (Buffer.byteLength(line) > room) break;
    lines.push(line);
    room -= Buffer.byteLength(line);
  }
  const unlisted = left.slice(lines.length);
  const tailLine = unlisted.length ? `${plural(unlisted.length, 'record')} ${unlisted.length === 1 ? 'is' : 'are'} not listed, recorded ${dateRange(unlisted)}.\n` : '';
  const index = left.length ? `${INDEX_HEAD}${lines.join('')}${tailLine}` : '';
  const tier = picked.size === every.length ? 'all' : picked.size ? 'partial' : 'none';
  const sentence = headSentence({ scope, topic, total: every.length, whole: picked.size, listed: lines.length, slugCount: mine.length, newest: retrieve.newestRecorded(every.map((e) => e.record)), gone: [...metas.values()].filter((m) => m.full).length });
  const body = [wholeText, index, sentence].filter(Boolean).join('\n');
  return result(tier, body, [...picked], left.slice(0, lines.length).map((m) => m.id));
}

function wholeIn(messages) {
  const ids = new Set();
  for (const m of messages || []) for (const [, id] of String(m.content).matchAll(RECORD_MARK_RE)) ids.add(id);
  return ids;
}

function feed(scope, { records, root, text, messages = [], fresh = [], stale = [], attachFresh = false }) {
  const { metas } = scopeCatalog(records, root, scope);
  const changed = new Set(stale);
  const later = new Set(fresh);
  const whole = new Set([...wholeIn(messages)].filter((id) => metas.has(id) && !changed.has(id)));
  const notes = [];
  const forced = [];
  for (const id of whole) {
    const m = metas.get(id);
    if (!m.ends.some((end) => later.has(end) || !whole.has(end))) continue;
    notes.push(`${id}, shown above, has been superseded by ${retrieve.byText(metas, m.ends)}.`);
    for (const end of m.ends) if (!whole.has(end) && !forced.some((f) => f.end === end)) forced.push({ old: id, end });
  }
  const picked = [];
  const lines = [];
  let used = 0;
  const size = (id) => Buffer.byteLength(recordText(metas.get(id).entry, metas)) + 1;
  const take = (ids) => {
    const cost = ids.reduce((n, x) => n + size(x), 0);
    if (picked.length + ids.length > FEED_MAX_RECORDS || used + cost > FEED_MAX_BYTES) return false;
    picked.push(...ids);
    used += cost;
    return true;
  };
  const readLine = (old, ends) => `${old} is superseded by ${retrieve.byText(metas, ends)}; read ${ends.join(', ')} before answering.`;
  for (const f of forced) if (!picked.includes(f.end) && !take([f.end])) lines.push(readLine(f.old, [f.end]));
  if (attachFresh) {
    const sent = wholeIn(messages.slice(2));
    for (const id of fresh) if (metas.has(id) && !metas.get(id).full && !sent.has(id) && !picked.includes(id)) take([id]);
  }
  for (const r of retrieve.rank(metas, text, { exclude: whole })) {
    if (picked.length >= FEED_MAX_RECORDS) break;
    const m = r.meta;
    if (picked.includes(m.id)) continue;
    const group = [...(m.full ? [] : [m.id]), ...m.ends.filter((x) => !whole.has(x) && !picked.includes(x))];
    if (!group.length) continue;
    if (!take(group) && (m.full || group.length > 1)) lines.push(readLine(m.id, m.ends));
  }
  const shown = picked.map((id) => recordText(metas.get(id).entry, metas)).join('\n');
  const tail = lines.length ? `${shown ? '\n' : ''}${lines.join('\n')}\n` : '';
  const block = shown || tail ? `\n\n${FEED_HEAD}\n${shown}${tail}` : '';
  const freshLines = fresh.filter((id) => metas.has(id)).map((id) => retrieve.metaLine(metas.get(id)));
  const newest = retrieve.newestRecorded([...metas.values()].map((m) => m.entry.record));
  return { block, ids: picked, notes, whole, fresh: freshLines, newest };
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

function ageLine(scope, newest, now) {
  if (!newest) return [];
  const age = ageWords(new Date(now).getTime() - Date.parse(newest));
  return [`The newest record of ${scope.split('/')[0]} is ${age} old (recorded ${retrieve.minuteText(newest)}).\n`];
}

function noteLine(lastNote, now) {
  if (!lastNote) return [];
  const ms = new Date(now).getTime() - Date.parse(lastNote.at);
  const age = ms < 0 ? 'dated ahead of this clock' : `${ageWords(ms)} old`;
  return [`The last handoff note of ${lastNote.lead}, the lead of team ${lastNote.team}, is ${age}; ${callName('brief')} reads it.\n`];
}

function turnContext(scope, { now = Date.now(), siblings = [], fresh = [], superseded = [], newest = null, lastNote = null }) {
  const note = [...ageLine(scope, newest, now), ...noteLine(lastNote, now), ...(siblings.length ? [fanOutNote(scope, siblings)] : [])];
  const gone = superseded.length ? [`${superseded.join('\n')}\n`] : [];
  const listed = fresh.length ? [`Records written or changed since this thread's head was built, by metadata only (read one whole with ${callName('records')}):\n${fresh.join('\n')}\n`] : [];
  return compose(now, [...note, ...gone, ...listed]);
}

module.exports = {
  build, head, feed, wholeIn, turnContext, recordsKey, recordFiles,
  DEFAULT_MAX_BYTES, HEAD_MAX_BYTES, HEAD_RECORD_BYTES, FEED_MAX_RECORDS, FEED_MAX_BYTES,
};
