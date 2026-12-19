'use strict';

const { terms } = require('./hint-retrieve.js');
const { isOpen } = require('./operator-assistant-card.js');

const ID_BOOST = 20;
const TOPIC_BOOST = 1;
const OPEN_BOOST = 0.5;
const SUPERSEDED_PENALTY = 1;
const SEARCH_LINES = 20;
const RECORDS_MAX_BYTES = 24000;
const ID_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*-\d{8}-[a-z0-9]{4}$/;
const ID_NAMED_RE = /(?<![A-Za-z0-9._-])[A-Za-z0-9][A-Za-z0-9._-]*-\d{8}-[a-z0-9]{4}(?![A-Za-z0-9_-])/g;

function newestFirst(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function chainEnds(metas, id) {
  const ends = new Set();
  const seen = new Set([id]);
  const stack = [...metas.get(id).successors];
  while (stack.length) {
    const next = stack.pop();
    if (seen.has(next)) continue;
    seen.add(next);
    const m = metas.get(next);
    if (!m.successors.length) ends.add(next);
    else stack.push(...m.successors);
  }
  return [...ends].sort();
}

function catalog(entries, rows) {
  const byRecord = new Map();
  for (const r of rows) {
    if (!byRecord.has(r.record)) byRecord.set(r.record, []);
    byRecord.get(r.record).push(r);
  }
  const held = new Set(entries.map((e) => e.record.id));
  const metas = new Map();
  for (const e of entries) {
    const rec = e.record;
    const own = byRecord.get(rec.id) || [];
    const gone = own.filter((r) => r.state === 'superseded');
    const successors = [...new Set(gone.flatMap((r) => r.by_records))].filter((x) => held.has(x)).sort();
    const clauses = new Map();
    for (const r of gone) {
      const by = [...new Set(r.by_records)].filter((x) => held.has(x)).sort();
      if (by.length) clauses.set(String(r.clause).split('#').pop(), by);
    }
    const words = new Set(terms([...rec.topics, ...rec.clauses.map((c) => c.text), ...(rec.names || []).map((n) => `${n.term} ${n.means}`)].join(' ')));
    metas.set(rec.id, {
      id: rec.id, entry: e, date: rec.recorded_at, kind: rec.kind, topics: rec.topics,
      open: own.some((r) => isOpen(r.state)), successors, clauses, full: successors.length > 0 && own.every((r) => r.state === 'superseded'), words, ends: [],
    });
  }
  for (const m of metas.values()) {
    m.ends = m.successors.length ? chainEnds(metas, m.id) : [];
    m.by = byText(metas, m.successors);
  }
  return metas;
}

function byText(metas, ids) {
  return ids.map((id) => `${id} on ${metas.has(id) ? String(metas.get(id).date).slice(0, 10) : 'a date not held'}`).join(', ');
}

function status(m) {
  if (m.full) return `superseded by ${m.by}`;
  const base = m.open ? 'open' : 'closed';
  if (!m.successors.length) return base;
  return `${base}; clause ${[...m.clauses.keys()].join(', ')} superseded by ${m.by}`;
}

function markedText(text, m, metas) {
  const body = String(text).trimEnd();
  if (!m || !m.successors.length) return body;
  const lines = body.split('\n');
  const stop = lines.findIndex((l) => /^\s*clauses$/.test(l));
  const end = stop < 0 ? lines.length : stop;
  const keep = [];
  const moved = [];
  for (const line of lines.slice(0, end)) {
    const c = /^(\s*)(c\d+) [a-z]+: /.exec(line);
    const by = c && m.clauses.get(c[2]);
    if (by) moved.push(`${c[1]}superseded by ${byText(metas, by)}, not current:`, line);
    else keep.push(line);
  }
  return [...keep, ...moved, ...lines.slice(end)].join('\n');
}

function currentFirst(list, metaOf = (x) => x) {
  return [...list.filter((x) => !metaOf(x).full), ...list.filter((x) => metaOf(x).full)];
}

function minuteText(value) {
  const iso = new Date(value).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

function recordDate(rec) {
  return minuteText(rec.at || rec.recorded_at);
}

function recordedLine(rec) {
  return `recorded ${minuteText(rec.recorded_at || rec.at)}, not checked now`;
}

function newestRecorded(recs) {
  return recs.reduce((best, r) => (best === null || r.recorded_at > best ? r.recorded_at : best), null);
}

function metaLine(m) {
  return `${m.id} ${m.date.slice(0, 10)} ${m.kind} [${m.topics.join(', ')}] ${status(m)}`;
}

function slugIn(lower, slug) {
  return new RegExp(`(^|[^a-z0-9-])${slug}($|[^a-z0-9-])`).test(lower);
}

function rank(metas, text, { exclude = new Set(), within = null } = {}) {
  const q = [...new Set(terms(text))];
  const lower = String(text || '').toLowerCase();
  const all = [...metas.values()];
  const df = new Map();
  for (const m of all) for (const t of m.words) df.set(t, (df.get(t) || 0) + 1);
  const out = [];
  for (const m of within || all) {
    if (exclude.has(m.id)) continue;
    const hits = q.filter((t) => m.words.has(t));
    const named = lower.includes(m.id.toLowerCase());
    if (!hits.length && !named) continue;
    let score = hits.reduce((n, t) => n + Math.log(1 + all.length / df.get(t)), 0);
    if (named) score += ID_BOOST;
    if (m.topics.some((t) => slugIn(lower, t))) score += TOPIC_BOOST;
    if (m.open) score += OPEN_BOOST;
    if (m.successors.length) score -= SUPERSEDED_PENALTY;
    out.push({ meta: m, score, hits: hits.length, named });
  }
  return out.sort((a, b) => (b.score - a.score) || newestFirst(a.meta, b.meta));
}

function search(metas, { text, topic, since } = {}) {
  let pool = [...metas.values()];
  if (topic !== undefined) pool = pool.filter((m) => m.topics.includes(topic));
  if (since !== undefined) pool = pool.filter((m) => m.date.slice(0, 10) >= since);
  if (text === undefined) return { matches: currentFirst(pool.sort(newestFirst)), words: 0, most: 0 };
  const words = new Set(terms(text)).size;
  const ranked = rank(metas, text, { within: pool });
  const most = ranked.reduce((n, r) => Math.max(n, r.hits), 0);
  const matches = currentFirst(ranked.filter((r) => r.hits === most || r.named).map((r) => r.meta));
  return { matches, words, most };
}

function citedIds(text) {
  const out = new Set();
  for (const [, inside] of String(text || '').matchAll(/\[([^[\]\n]{1,400})\]/g)) {
    for (const token of inside.split(/[\s,;]+/)) {
      const id = token.replace(/#c\d+$/, '');
      if (ID_TOKEN_RE.test(id)) out.add(id);
    }
  }
  return [...out];
}

function namedIds(text) {
  return [...new Set(String(text || '').match(ID_NAMED_RE) || [])];
}

module.exports = { catalog, rank, search, status, markedText, currentFirst, byText, metaLine, minuteText, recordDate, recordedLine, newestRecorded, newestFirst, citedIds, namedIds, SEARCH_LINES, RECORDS_MAX_BYTES };
