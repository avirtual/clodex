'use strict';

const SCOPE_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 200;
const retrieve = require('./operator-assistant-retrieve.js');

function meta(e) {
  const r = e.record;
  return {
    id: r.id, kind: r.kind, topics: r.topics.slice(), taken_by: r.taken_by,
    writer: r.writer, recorded_at: r.recorded_at, at: r.at || null,
  };
}

function createOperatorRecords({ fs, path, recordsLib, root }) {
  function load(scope) {
    if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) return null;
    if (!fs.existsSync(path.join(root, scope, 'records'))) return null;
    try { return recordsLib.loadScope(root, scope); } catch { return null; }
  }

  function list(scope, { q = null, limit = LIMIT_DEFAULT, match = null } = {}) {
    const loaded = load(scope);
    if (!loaded) return null;
    const n = Number.isFinite(limit) ? Math.max(1, Math.min(LIMIT_MAX, Math.floor(limit))) : LIMIT_DEFAULT;
    if (match === 'most') {
      const metas = retrieve.catalog(loaded.records, recordsLib.buildIndex(loaded.records.map((e) => e.record)).rows);
      const ranked = retrieve.rank(metas, String(q || '')).filter((r) => r.hits > 0).sort((a, b) => b.hits - a.hits);
      return { total: ranked.length, records: ranked.slice(0, n).map((r) => ({ ...meta(r.meta.entry), hits: r.hits, status: retrieve.status(r.meta) })) };
    }
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = loaded.records
      .filter((e) => { const t = e.text.toLowerCase(); return words.every((w) => t.includes(w)); })
      .sort((a, b) => (a.record.recorded_at < b.record.recorded_at ? 1 : a.record.recorded_at > b.record.recorded_at ? -1 : 0));
    return { total: hits.length, records: hits.slice(0, n).map(meta) };
  }

  function get(scope, id) {
    const loaded = load(scope);
    if (!loaded || typeof id !== 'string') return null;
    const e = loaded.records.find((x) => x.record.id === id);
    return e ? { ...meta(e), text: e.text } : null;
  }

  function scopes() {
    let names;
    try { names = fs.readdirSync(root); } catch { return []; }
    return names.filter((s) => SCOPE_RE.test(s) && fs.existsSync(path.join(root, s, 'records'))).sort();
  }

  return { list, get, scopes };
}

module.exports = { createOperatorRecords, LIMIT_DEFAULT, LIMIT_MAX };
