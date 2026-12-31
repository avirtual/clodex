#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCOPE_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const ID_RE = /^(.+)-(\d{8})-([a-z0-9]{4})$/;
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const TOPIC_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const TARGET_RE = /^(all|c[1-9]\d*)$/;

const FIRST_KEYS = ['id', 'scope', 'node', 'writer', 'recorded_at'];
const REQUIRED_KEYS = ['kind', 'topics', 'taken_by'];
const OPTIONAL_KEYS = ['at', 'owner', 'due'];
const LIST_KEYS = ['supersedes', 'depends_on', 'name', 'source'];
const KNOWN_KEYS = new Set([...FIRST_KEYS, ...REQUIRED_KEYS, ...OPTIONAL_KEYS, ...LIST_KEYS]);
const AUTHORITY_KEYS = new Set(['by', 'attest', 'attested', 'attested_by', 'authority', 'derives_from', 'origin', 'rank', 'standing', 'verified', 'confirm', 'confirmed', 'confirmed_by', 'bound']);
const STATE_KEYS = new Set(['state', 'status', 'basis', 'by_records', 'superseded_by', 'closed_by', 'live']);

const KINDS = ['decision', 'rule', 'commitment', 'question', 'outcome', 'observation'];
const TAKEN_BY = ['principal', 'self'];
const HOWS = ['replaces', 'reverses', 'narrows', 'answers', 'fulfils', 'drops', 'withdraws'];
const CLAUSE_TYPES = ['statement', 'reason', 'rejected', 'unknown'];
const SOURCE_TYPES = ['log', 'inbox', 'ticket', 'file'];
const HOW_STATE = {
  replaces: 'superseded', reverses: 'superseded', narrows: 'superseded',
  answers: 'answered', fulfils: 'fulfilled', drops: 'dropped', withdraws: 'withdrawn',
};
const HOW_STATE_VALUES = new Set(Object.values(HOW_STATE));
const ISSUE_ORDER = ['pending', 'missing-clause', 'cycle', 'unresolved', 'resolver-states-no-outcome'];
const UNATTESTED = 'no host has vouched for any author';

function fail(code, line, message) {
  return { ok: false, code, line, message };
}

function parseRecord(text) {
  if (typeof text !== 'string') return fail('not-text', null, 'a record is UTF-8 text');
  const cr = text.indexOf('\r');
  if (cr >= 0) return fail('crlf', text.slice(0, cr).split('\n').length, 'lines end in LF only');
  if (!text.endsWith('\n')) return fail('no-trailing-newline', text.split('\n').length, 'the file ends with one newline');
  const lines = text.slice(0, -1).split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') return fail('trailing-blank', lines.length, 'the file ends with one newline, not a blank line');
  const header = {};
  const at = {};
  const list = { supersedes: [], depends_on: [], name: [], source: [] };
  const listAt = { supersedes: [], depends_on: [], name: [], source: [] };
  let i = 0;
  for (; i < lines.length; i += 1) {
    const ln = i + 1;
    const line = lines[i];
    if (line === '') break;
    const m = /^([a-z][a-z_]*): (.+)$/.exec(line);
    if (!m || m[2] !== m[2].trim()) return fail('bad-line', ln, 'a header line is `key: value`');
    const key = m[1];
    const value = m[2];
    if (AUTHORITY_KEYS.has(key)) return fail('authority-claim', ln, `\`${key}\` claims authority; a record file carries none, the host attests`);
    if (STATE_KEYS.has(key)) return fail('stored-state', ln, `\`${key}\` stores state; state is computed on every read`);
    if (!KNOWN_KEYS.has(key)) return fail('unknown-key', ln, `\`${key}\` is not a record key`);
    if (i < FIRST_KEYS.length && key !== FIRST_KEYS[i]) return fail('header-order', ln, `line ${ln} must be \`${FIRST_KEYS[i]}\``);
    if (LIST_KEYS.includes(key)) {
      list[key].push(value);
      listAt[key].push(ln);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(header, key)) return fail('duplicate-key', ln, `\`${key}\` appears twice`);
    header[key] = value;
    at[key] = ln;
  }
  if (i >= lines.length) return fail('no-clauses', null, 'the header is followed by one empty line and the clauses');
  for (const key of [...FIRST_KEYS, ...REQUIRED_KEYS]) {
    if (!Object.prototype.hasOwnProperty.call(header, key)) return fail('missing-key', null, `\`${key}\` is required`);
  }
  const supersedes = [];
  for (let k = 0; k < list.supersedes.length; k += 1) {
    const parts = list.supersedes[k].split(' ');
    if (parts.length !== 3 || parts.some((p) => !p)) return fail('bad-supersedes', listAt.supersedes[k], 'supersedes is `<id> <all|c<n>> <how>`');
    supersedes.push({ edge: `e${k + 1}`, id: parts[0], clause: parts[1], how: parts[2] });
  }
  const names = [];
  for (let k = 0; k < list.name.length; k += 1) {
    const v = list.name[k];
    const sep = v.indexOf(' = ');
    if (sep <= 0 || sep + 3 >= v.length) return fail('bad-name', listAt.name[k], 'name is `<term> = <meaning>`');
    names.push({ term: v.slice(0, sep), means: v.slice(sep + 3) });
  }
  const sources = [];
  for (let k = 0; k < list.source.length; k += 1) {
    const v = list.source[k];
    const sep = v.indexOf(' ');
    if (sep <= 0) return fail('bad-source', listAt.source[k], 'source is `<type> <ref>`');
    sources.push({ type: v.slice(0, sep), ref: v.slice(sep + 1) });
  }
  const clauses = [];
  const clauseAt = [];
  let prevWasClause = false;
  for (i += 1; i < lines.length; i += 1) {
    const ln = i + 1;
    const m = /^c([1-9]\d*) ([a-z][a-z_]*): (.+)$/.exec(lines[i]);
    if (!m || m[3] !== m[3].trim()) return fail('bad-line', ln, 'a clause line is `c<n> <type>: <text>`');
    const n = Number(m[1]);
    const type = m[2];
    if (AUTHORITY_KEYS.has(type)) return fail('authority-claim', ln, `\`${type}\` claims authority; a record file carries none, the host attests`);
    if (STATE_KEYS.has(type)) return fail('stored-state', ln, `\`${type}\` stores state; state is computed on every read`);
    if (type === 'quote') {
      const last = clauses[clauses.length - 1];
      if (!prevWasClause || !last || last.n !== n) return fail('quote-misplaced', ln, 'a quote follows its own clause line, once');
      last.quote = m[3];
      last.quoteAt = ln;
      prevWasClause = false;
      continue;
    }
    if (!CLAUSE_TYPES.includes(type)) return fail('bad-clause-type', ln, `clause type is one of ${CLAUSE_TYPES.join(', ')}`);
    if (n !== clauses.length + 1) return fail('clause-gap', ln, `expected c${clauses.length + 1}`);
    clauses.push({ n, type, text: m[3], quote: null, quoteAt: null });
    clauseAt.push(ln);
    prevWasClause = true;
  }
  if (!clauses.length) return fail('no-clauses', null, 'a record has one to eight clauses');
  const record = {
    id: header.id, scope: header.scope, node: header.node, writer: header.writer, recorded_at: header.recorded_at,
    kind: header.kind, topics: header.topics.split(' '), taken_by: header.taken_by,
    at: header.at || null, owner: header.owner || null, due: header.due || null,
    supersedes, depends_on: list.depends_on.slice(), names, sources,
    clauses: clauses.map((c) => ({ id: `c${c.n}`, type: c.type, text: c.text, quote: c.quote })),
  };
  const where = {
    ...at,
    supersedes: listAt.supersedes, depends_on: listAt.depends_on, name: listAt.name, source: listAt.source,
    clauses: clauseAt, quotes: clauses.map((c) => c.quoteAt),
  };
  return { ok: true, record, lines: where };
}

function validTime(v) {
  const m = TIME_RE.exec(v);
  if (!m) return false;
  const d = new Date(v);
  return !Number.isNaN(d.getTime()) && d.toISOString().replace('.000Z', 'Z') === v;
}

function validateRecord(record, lines = {}) {
  const L = (key, k) => {
    const v = lines[key];
    if (Array.isArray(v)) return v[k] == null ? null : v[k];
    return v == null ? null : v;
  };
  const r = record;
  if (!SCOPE_RE.test(r.scope)) return fail('bad-scope', L('scope'), 'scope follows the session name rule');
  if (!validTime(r.recorded_at)) return fail('bad-time', L('recorded_at'), 'times are UTC, second precision, `Z`');
  const idm = ID_RE.exec(r.id);
  if (!idm) return fail('bad-id', L('id'), 'id is `<scope>-<yyyymmdd>-<4 of [a-z0-9]>`');
  if (idm[1] !== r.scope) return fail('id-scope-mismatch', L('id'), `id names scope \`${idm[1]}\`, the record says \`${r.scope}\``);
  if (idm[2] !== r.recorded_at.slice(0, 10).replace(/-/g, '')) return fail('id-date-mismatch', L('id'), 'the id date is the date of `recorded_at`');
  if (!KINDS.includes(r.kind)) return fail('bad-kind', L('kind'), `kind is one of ${KINDS.join(', ')}`);
  if (r.topics.length < 1 || r.topics.length > 4 || !r.topics.every((t) => TOPIC_RE.test(t))) return fail('bad-topics', L('topics'), 'topics are one to four slugs `[a-z0-9][a-z0-9-]{0,47}`');
  if (new Set(r.topics).size !== r.topics.length) return fail('bad-topics', L('topics'), 'a topic is named once');
  if (!TAKEN_BY.includes(r.taken_by)) return fail('bad-taken-by', L('taken_by'), 'taken_by is principal or self');
  if (r.at != null && !validTime(r.at)) return fail('bad-time', L('at'), 'times are UTC, second precision, `Z`');
  if (r.due != null && !validTime(r.due)) return fail('bad-time', L('due'), 'times are UTC, second precision, `Z`');
  if ((r.kind === 'commitment' || r.kind === 'question') && r.owner == null) return fail('missing-owner', null, `a ${r.kind} names its owner`);
  if ((r.kind === 'commitment' || r.kind === 'question') && r.due == null) return fail('missing-due', null, `a ${r.kind} names its due time`);
  const seen = new Map();
  for (let k = 0; k < r.supersedes.length; k += 1) {
    const e = r.supersedes[k];
    const ln = L('supersedes', k);
    if (!ID_RE.test(e.id)) return fail('bad-ref', ln, 'supersedes names a record id');
    if (e.id === r.id) return fail('self-edge', ln, 'a record does not supersede itself');
    if (!TARGET_RE.test(e.clause)) return fail('bad-target', ln, 'the target is `all` or `c<n>`');
    if (!HOWS.includes(e.how)) return fail('bad-how', ln, `how is one of ${HOWS.join(', ')}`);
    const prior = seen.get(e.id) || [];
    if (prior.includes('all') || prior.includes(e.clause) || (e.clause === 'all' && prior.length)) return fail('duplicate-edge', ln, `\`${e.id}\` is targeted twice`);
    seen.set(e.id, [...prior, e.clause]);
  }
  for (let k = 0; k < r.depends_on.length; k += 1) {
    const d = r.depends_on[k];
    if (!ID_RE.test(d)) return fail('bad-ref', L('depends_on', k), 'depends_on names a record id');
    if (d === r.id) return fail('self-edge', L('depends_on', k), 'a record does not depend on itself');
  }
  for (let k = 0; k < r.names.length; k += 1) {
    const nm = r.names[k];
    if ([...nm.term].length > 48) return fail('name-term-too-long', L('name', k), 'a term is at most 48 characters');
    if ([...nm.means].length > 160) return fail('name-meaning-too-long', L('name', k), 'a meaning is at most 160 characters');
  }
  for (let k = 0; k < r.sources.length; k += 1) {
    if (!SOURCE_TYPES.includes(r.sources[k].type)) return fail('bad-source', L('source', k), `a source type is one of ${SOURCE_TYPES.join(', ')}`);
  }
  if (r.clauses.length > 8) return fail('too-many-clauses', L('clauses', 8), 'a record has one to eight clauses');
  for (let k = 0; k < r.clauses.length; k += 1) {
    const c = r.clauses[k];
    if ([...c.text].length > 300) return fail('clause-too-long', L('clauses', k), 'a clause is at most 300 characters');
    if (c.quote == null) continue;
    if (r.taken_by !== 'principal') return fail('quote-not-principal', L('quotes', k), 'a quote is allowed only when taken_by is principal');
    if (c.quote.split(/\s+/).filter(Boolean).length > 25) return fail('quote-too-long', L('quotes', k), 'a quote is at most 25 words');
  }
  return { ok: true };
}

function readRecord(text) {
  const p = parseRecord(text);
  if (!p.ok) return p;
  const v = validateRecord(p.record, p.lines);
  return v.ok ? { ok: true, record: p.record } : v;
}

function defaultRoot(env = process.env) {
  return path.join(env.CLODEX_HOME || path.join(os.homedir(), '.clodex'), 'memory');
}

function decodeUtf8(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

function loadScope(root, scope) {
  const dir = path.join(root, scope, 'records');
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  const records = [];
  const rejected = [];
  for (const name of names) {
    const file = path.join(scope, 'records', name);
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    const text = decodeUtf8(fs.readFileSync(full));
    if (text == null) { rejected.push({ file, code: 'not-utf8', line: null, message: 'a record is UTF-8 text' }); continue; }
    const r = readRecord(text);
    if (!r.ok) { rejected.push({ file, code: r.code, line: r.line, message: r.message }); continue; }
    if (`${r.record.id}.md` !== name) { rejected.push({ file, code: 'filename-mismatch', line: 1, message: `the file of \`${r.record.id}\` is \`${r.record.id}.md\`` }); continue; }
    if (r.record.scope !== scope) { rejected.push({ file, code: 'scope-mismatch', line: 2, message: `the record says scope \`${r.record.scope}\`, it lies under \`${scope}\`` }); continue; }
    records.push({ record: r.record, file, text });
  }
  return { records, rejected };
}

const uniqSorted = (xs) => [...new Set(xs)].sort();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function buildIndex(records) {
  const recs = [...records].sort((a, b) => cmp(a.id, b.id));
  const held = new Map(recs.map((r) => [r.id, r]));
  const issues = [];
  const pending = new Set();
  for (const r of recs) {
    const missing = uniqSorted([...r.supersedes.map((e) => e.id), ...r.depends_on].filter((id) => !held.has(id)));
    if (missing.length) { pending.add(r.id); issues.push({ code: 'pending', record: r.id, missing }); }
  }
  const onto = new Map();
  const allOnto = new Map(recs.map((r) => [r.id, new Set()]));
  for (const r of recs) {
    if (pending.has(r.id)) continue;
    for (const e of r.supersedes) {
      const target = held.get(e.id);
      let ids;
      if (e.clause === 'all') {
        allOnto.get(r.id).add(e.id);
        ids = target.clauses.map((c) => c.id);
      } else if (target.clauses.some((c) => c.id === e.clause)) {
        ids = [e.clause];
      } else {
        issues.push({ code: 'missing-clause', record: r.id, edge: e.edge, target: `${e.id}#${e.clause}` });
        continue;
      }
      for (const cid of ids) {
        const key = `${e.id}#${cid}`;
        if (!onto.has(key)) onto.set(key, []);
        onto.get(key).push({ from: r.id, edge: e.edge, how: e.how });
      }
    }
  }
  const reach = (from) => {
    const seen = new Set();
    const stack = [...allOnto.get(from)];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id) || !allOnto.has(id)) continue;
      seen.add(id);
      stack.push(...allOnto.get(id));
    }
    return seen;
  };
  const reaches = new Map(recs.map((r) => [r.id, reach(r.id)]));
  const inCycle = new Map();
  for (const r of recs) {
    if (inCycle.has(r.id) || !reaches.get(r.id).has(r.id)) continue;
    const loop = recs.map((x) => x.id).filter((id) => reaches.get(r.id).has(id) && reaches.get(id).has(r.id));
    issues.push({ code: 'cycle', records: loop });
    for (const id of loop) inCycle.set(id, loop.filter((x) => x !== id));
  }
  const rows = [];
  const forks = [];
  for (const r of recs) {
    for (const c of r.clauses) {
      const key = `${r.id}#${c.id}`;
      const row = { clause: key, record: r.id, type: c.type, quoted: c.quote != null, state: 'live', by_records: [] };
      rows.push(row);
      if (pending.has(r.id)) { row.state = 'pending'; continue; }
      if (inCycle.has(r.id)) { row.state = 'unresolved'; row.by_records = uniqSorted(inCycle.get(r.id)); continue; }
      const es = onto.get(key) || [];
      const active = es.filter((e) => !es.some((z) => z.from !== e.from && allOnto.get(z.from).has(e.from)));
      if (!active.length) continue;
      const hows = uniqSorted(active.map((e) => e.how));
      row.by_records = uniqSorted(active.map((e) => e.from));
      if (hows.length === 1) { row.state = HOW_STATE[hows[0]]; continue; }
      row.state = 'unresolved';
      const positions = uniqSorted(active.map((e) => `${e.from} ${e.how}`)).map((s) => {
        const [record, how] = s.split(' ');
        return { record, how };
      });
      issues.push({ code: 'unresolved', clause: key, positions });
      forks.push(row.by_records);
      for (const z of recs) {
        if (row.by_records.includes(z.id) || es.some((e) => e.from === z.id)) continue;
        if (pending.has(z.id)) continue;
        if (row.by_records.every((f) => allOnto.get(z.id).has(f))) issues.push({ code: 'resolver-states-no-outcome', clause: key, resolver: z.id });
      }
    }
  }
  for (const forkers of forks) {
    for (const row of rows) {
      if (forkers.includes(row.record) && row.type === 'statement' && row.state === 'live') row.state = 'unresolved';
    }
  }
  issues.sort((a, b) => (ISSUE_ORDER.indexOf(a.code) - ISSUE_ORDER.indexOf(b.code)) || cmp(JSON.stringify(a), JSON.stringify(b)));
  return { rows, issues };
}

function issueRecords(issue) {
  if (issue.code === 'pending') return [issue.record];
  if (issue.code === 'missing-clause') return [issue.record, issue.target.split('#')[0]];
  if (issue.code === 'cycle') return issue.records;
  if (issue.code === 'unresolved') return [issue.clause.split('#')[0], ...issue.positions.map((p) => p.record)];
  return [issue.clause.split('#')[0], issue.resolver];
}

function clauseOf(held, key) {
  const [id, cid] = key.split('#');
  const r = held.get(id);
  return r && r.clauses.find((c) => c.id === cid);
}

function statementLines(held, id, indent) {
  const r = held.get(id);
  const st = r.clauses.filter((c) => c.type === 'statement');
  if (!st.length) return [`${indent}(states nothing)`];
  return st.map((c) => `${indent}${c.id} ${c.text}`);
}

function conflictLines(held, issues) {
  const out = [];
  for (const is of issues) {
    if (is.code === 'pending') {
      out.push(`  pending ${is.record}: names ${is.missing.join(', ')}, not held; its clauses and edges wait`);
    } else if (is.code === 'missing-clause') {
      out.push(`  missing-clause ${is.record} ${is.edge}: ${is.target} does not exist; the edge is not applied`);
    } else if (is.code === 'cycle') {
      const ids = is.records;
      out.push(ids.length === 2
        ? `  cycle ${ids[0]} and ${ids[1]} each supersede the other`
        : `  cycle ${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]} supersede each other in a loop`);
      for (const id of is.records) { out.push(`    ${id}:`); out.push(...statementLines(held, id, '      ')); }
    } else if (is.code === 'unresolved') {
      const c = clauseOf(held, is.clause);
      out.push(`  unresolved ${is.clause} ${c.type}: ${c.text}`);
      for (const p of is.positions) { out.push(`    ${p.record} ${p.how}:`); out.push(...statementLines(held, p.record, '      ')); }
    } else {
      out.push(`  resolver-states-no-outcome ${is.resolver} supersedes the records in conflict over ${is.clause} and states no outcome for it`);
    }
  }
  return out;
}

function unattestedLine(n) {
  return `all ${n} records are unattested: ${UNATTESTED}`;
}

function closedPhrase(row) {
  return `${row.state} by ${row.by_records.join(', ')}`;
}

function edgeHows(held, row) {
  const [id, cid] = row.clause.split('#');
  const hows = [];
  for (const from of row.by_records) {
    for (const e of held.get(from).supersedes) {
      if (e.id === id && (e.clause === 'all' || e.clause === cid)) hows.push(e.how);
    }
  }
  return uniqSorted(hows).join(', ');
}

function formatCheck({ records, rejected }, index, topic) {
  const held = new Map(records.map((x) => [x.record.id, x.record]));
  const inTopic = (id) => !topic || held.get(id).topics.includes(topic);
  const out = [unattestedLine(records.length)];
  if (rejected.length) {
    out.push('rejected');
    for (const r of rejected) out.push(`  ${r.file} ${r.code}${r.line == null ? '' : ` line ${r.line}`}: ${r.message}`);
  }
  const topics = uniqSorted(records.flatMap((x) => x.record.topics)).filter((t) => !topic || t === topic);
  for (const t of topics) {
    const rows = index.rows.filter((row) => held.get(row.record).topics.includes(t));
    out.push(`topic ${t}`);
    const live = rows.filter((row) => row.state === 'live');
    const closed = rows.filter((row) => HOW_STATE_VALUES.has(row.state));
    out.push(live.length ? '  live' : '  live: none');
    for (const row of live) {
      const r = held.get(row.record);
      const c = clauseOf(held, row.clause);
      out.push(`    ${c.type}: ${c.text} [${row.clause} ${r.writer} ${r.recorded_at.slice(0, 10)}] ${row.quoted ? 'quoted' : "writer's reading"}`);
    }
    out.push(closed.length ? '  closed' : '  closed: none');
    for (const row of closed) {
      const c = clauseOf(held, row.clause);
      out.push(`    ${row.clause} ${c.type}: ${c.text} ${closedPhrase(row)} (${edgeHows(held, row)})`);
    }
  }
  const issues = index.issues.filter((is) => issueRecords(is).some((id) => held.has(id) && inTopic(id)));
  out.push(issues.length ? 'conflicts' : 'conflicts: none');
  out.push(...conflictLines(held, issues));
  return `${out.join('\n')}\n`;
}

function formatShow(entry, { records }, index) {
  const held = new Map(records.map((x) => [x.record.id, x.record]));
  const r = entry.record;
  const out = [`record ${r.id} (${entry.file})`, `unattested: ${UNATTESTED}`, 'file'];
  for (const line of entry.text.slice(0, -1).split('\n')) out.push(line ? `  ${line}` : '');
  out.push('clauses');
  for (const row of index.rows.filter((x) => x.record === r.id)) {
    const cid = row.clause.split('#')[1];
    const quoted = row.quoted ? 'quoted' : "writer's reading";
    const by = row.by_records.length ? ` by ${row.by_records.join(', ')}` : '';
    out.push(`  ${cid} ${row.type} ${row.state}${by}, ${quoted}`);
  }
  out.push('sources');
  const src = [];
  for (const c of r.clauses) if (c.quote != null) src.push(`  ${c.id} quote: ${c.quote}`);
  for (const s of r.sources) src.push(`  source: ${s.type} ${s.ref}`);
  if (!src.length) src.push('  none');
  out.push(...src);
  out.push('history');
  out.push(r.supersedes.length ? '  closes' : '  closes: none');
  for (const e of r.supersedes) {
    out.push(`    ${e.edge} ${e.how} ${e.id} ${e.clause}`);
    const target = held.get(e.id);
    if (!target) { out.push('      not held'); continue; }
    const cs = e.clause === 'all' ? target.clauses : target.clauses.filter((c) => c.id === e.clause);
    if (!cs.length) out.push(`      ${e.clause} does not exist`);
    for (const c of cs) out.push(`      ${c.id} ${c.type}: ${c.text}`);
  }
  const claims = [];
  for (const c of r.clauses) {
    const row = index.rows.find((x) => x.clause === `${r.id}#${c.id}`);
    for (const other of records.map((x) => x.record).sort((a, b) => cmp(a.id, b.id))) {
      for (const e of other.supersedes) {
        if (e.id !== r.id || (e.clause !== 'all' && e.clause !== c.id)) continue;
        const effect = row.by_records.includes(other.id) ? (row.state === 'unresolved' ? 'in conflict' : 'closes it') : 'claims it, not applied';
        claims.push(`    ${c.id} ${other.id} ${e.edge} ${e.how}: ${effect}`);
      }
    }
  }
  out.push(claims.length ? '  closed by' : '  closed by: none');
  out.push(...claims);
  out.push(r.depends_on.length ? `  depends on: ${r.depends_on.join(', ')}` : '  depends on: none');
  const dependents = records.map((x) => x.record).filter((o) => o.depends_on.includes(r.id)).map((o) => o.id).sort();
  out.push(dependents.length ? `  depended on by: ${dependents.join(', ')}` : '  depended on by: none');
  const issues = index.issues.filter((is) => issueRecords(is).includes(r.id));
  out.push(issues.length ? 'conflicts' : 'conflicts: none');
  out.push(...conflictLines(held, issues));
  return `${out.join('\n')}\n`;
}

const ONE_LINE_RE = /^[^\x00-\x1f\x7f\s](?:[^\x00-\x1f\x7f]*[^\x00-\x1f\x7f\s])?$/;
const WORD_RE = /^[^\x00-\x1f\x7f\s]+$/;
const MAX_VALUE = 2000;
const ACTION_KEYS = {
  add: ['action', 'kind', 'topics', 'taken_by', 'at', 'owner', 'due', 'supersedes', 'depends_on', 'names', 'sources', 'clauses'],
  check: ['action', 'topic'],
  show: ['action', 'id'],
  help: ['action'],
};
const ACTION_REQUIRED = { add: ['kind', 'topics', 'taken_by', 'clauses'], check: [], show: ['id'], help: [] };
const MINT_TRIES = 16;
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

function isPlain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkObject(v, at, keys, required) {
  if (!isPlain(v)) return `${at}: expected object`;
  for (const k of Object.keys(v)) if (!keys.includes(k)) return `${at}.${k}: not allowed`;
  for (const k of required) if (!Object.prototype.hasOwnProperty.call(v, k)) return `${at}.${k}: required`;
  return null;
}

function checkString(v, at, re = ONE_LINE_RE) {
  if (typeof v !== 'string') return `${at}: expected string`;
  if (v.length > MAX_VALUE) return `${at}: exceeds maxLength ${MAX_VALUE}`;
  if (!re.test(v)) return re === WORD_RE ? `${at}: one word, no spaces or control characters` : `${at}: one line, no control characters, no leading or trailing space`;
  return null;
}

function checkList(v, at, max, each) {
  if (!Array.isArray(v)) return `${at}: expected array`;
  if (v.length > max) return `${at}: exceeds maxItems ${max}`;
  for (let i = 0; i < v.length; i += 1) {
    const e = each(v[i], `${at}[${i}]`);
    if (e) return e;
  }
  return null;
}

function checkPayload(p, action) {
  const top = checkObject(p, 'payload', ACTION_KEYS[action], ACTION_REQUIRED[action]);
  if (top) return top;
  if (action === 'check') return p.topic == null ? null : checkString(p.topic, 'payload.topic', WORD_RE);
  if (action === 'show') return checkString(p.id, 'payload.id', WORD_RE);
  if (action !== 'add') return null;
  const word = (v, at) => checkString(v, at, WORD_RE);
  const line = (v, at) => checkString(v, at);
  const checks = [
    () => word(p.kind, 'payload.kind'),
    () => word(p.taken_by, 'payload.taken_by'),
    () => checkList(p.topics, 'payload.topics', 4, word),
    () => ['at', 'owner', 'due'].map((k) => (p[k] == null ? null : line(p[k], `payload.${k}`))).find(Boolean),
    () => p.supersedes == null ? null : checkList(p.supersedes, 'payload.supersedes', 16, (e, at) => checkObject(e, at, ['id', 'clause', 'how'], ['id', 'clause', 'how'])
      || word(e.id, `${at}.id`) || word(e.clause, `${at}.clause`) || word(e.how, `${at}.how`)),
    () => p.depends_on == null ? null : checkList(p.depends_on, 'payload.depends_on', 16, word),
    () => p.names == null ? null : checkList(p.names, 'payload.names', 16, (e, at) => checkObject(e, at, ['term', 'means'], ['term', 'means'])
      || line(e.term, `${at}.term`) || line(e.means, `${at}.means`) || (e.term.includes('=') ? `${at}.term: may not contain =` : null)),
    () => p.sources == null ? null : checkList(p.sources, 'payload.sources', 16, (e, at) => checkObject(e, at, ['type', 'ref'], ['type', 'ref'])
      || word(e.type, `${at}.type`) || line(e.ref, `${at}.ref`)),
    () => checkList(p.clauses, 'payload.clauses', 8, (c, at) => checkObject(c, at, ['type', 'text', 'quote'], ['type', 'text'])
      || word(c.type, `${at}.type`) || line(c.text, `${at}.text`) || (c.quote == null ? null : line(c.quote, `${at}.quote`))),
  ];
  for (const check of checks) {
    const e = check();
    if (e) return e;
  }
  return null;
}

function composeRecord(head, p) {
  const lines = [
    `id: ${head.id}`, `scope: ${head.scope}`, `node: ${head.node}`, `writer: ${head.writer}`, `recorded_at: ${head.recorded_at}`,
    `kind: ${p.kind}`, `topics: ${p.topics.join(' ')}`, `taken_by: ${p.taken_by}`,
  ];
  for (const k of ['at', 'owner', 'due']) if (p[k] != null) lines.push(`${k}: ${p[k]}`);
  for (const e of p.supersedes || []) lines.push(`supersedes: ${e.id} ${e.clause} ${e.how}`);
  for (const d of p.depends_on || []) lines.push(`depends_on: ${d}`);
  for (const n of p.names || []) lines.push(`name: ${n.term} = ${n.means}`);
  for (const s of p.sources || []) lines.push(`source: ${s.type} ${s.ref}`);
  lines.push('');
  p.clauses.forEach((c, i) => {
    lines.push(`c${i + 1} ${c.type}: ${c.text}`);
    if (c.quote != null) lines.push(`c${i + 1} quote: ${c.quote}`);
  });
  return `${lines.join('\n')}\n`;
}

function randomSuffix() {
  return [...crypto.randomBytes(4)].map((b) => ID_CHARS[b % ID_CHARS.length]).join('');
}

function utcSeconds(d) {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function refuseEdges(r, held) {
  const missing = uniqSorted([...r.supersedes.map((e) => e.id), ...r.depends_on].filter((id) => !held.has(id)));
  if (missing.length) return fail('not-held', null, `${missing.join(', ')} not held in scope ${r.scope}`);
  for (const e of r.supersedes) {
    if (e.clause !== 'all' && !held.get(e.id).clauses.some((c) => c.id === e.clause)) return fail('missing-clause', null, `${e.id}#${e.clause} does not exist`);
  }
  const index = buildIndex([...held.values()]);
  const coveredAll = new Set(r.supersedes.filter((e) => e.clause === 'all').map((e) => e.id));
  for (const e of r.supersedes) {
    const target = held.get(e.id);
    const cids = e.clause === 'all' ? target.clauses.map((c) => c.id) : [e.clause];
    for (const cid of cids) {
      const key = `${e.id}#${cid}`;
      const row = index.rows.find((x) => x.clause === key);
      if (!row || row.state === 'live' || row.state === 'pending') continue;
      const need = row.by_records.filter((id) => !coveredAll.has(id));
      if (need.length) return fail('already-targeted', null, `${key} is already targeted by ${need.join(', ')}; supersede ${need.map((id) => `${id} all`).join(', ')} as well`);
    }
  }
  return null;
}

function addRecord(payload, { root, scope, writer, node, now = () => new Date(), rand = randomSuffix }) {
  const bad = checkPayload(payload, 'add');
  if (bad) return fail('schema', null, bad);
  if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) return fail('no-scope', null, `\`${scope || ''}\` is not a scope name`);
  if (typeof writer !== 'string' || !WORD_RE.test(writer)) return fail('no-writer', null, 'the writer is unknown: the host did not name the seat');
  if (typeof node !== 'string' || !WORD_RE.test(node)) return fail('no-node', null, 'the node name is unknown');
  const recorded_at = utcSeconds(now());
  const day = recorded_at.slice(0, 10).replace(/-/g, '');
  const dir = path.join(root, scope, 'records');
  const loaded = fs.existsSync(dir) ? loadScope(root, scope) : { records: [], rejected: [] };
  const held = new Map(loaded.records.map((x) => [x.record.id, x.record]));
  const named = new Set(loaded.records.flatMap((x) => [...x.record.supersedes.map((e) => e.id), ...x.record.depends_on]));
  const taken = new Set(loaded.rejected.map((x) => path.basename(x.file, '.md')));
  for (let k = 0; k < MINT_TRIES; k += 1) {
    const id = `${scope}-${day}-${rand()}`;
    if (held.has(id) || named.has(id) || taken.has(id)) continue;
    const text = composeRecord({ id, scope, node, writer, recorded_at }, payload);
    const r = readRecord(text);
    if (!r.ok) return r;
    const refused = refuseEdges(r.record, held);
    if (refused) return refused;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.md`);
    try {
      fs.writeFileSync(file, text, { flag: 'wx' });
    } catch (e) {
      if (e && e.code === 'EEXIST') continue;
      throw e;
    }
    return { ok: true, id, file };
  }
  return fail('no-id', null, `no free id in ${MINT_TRIES} tries`);
}

function refusalLine(r) {
  return `refused ${r.code}${r.line == null ? '' : ` line ${r.line}`}: ${r.message}`;
}

function isAddressShaped(label) {
  const parts = label.replace(/\.$/, '').split('.');
  return label.includes('.') && parts.every((part) => /^\d+$/.test(part));
}

function nodeName(env) {
  const handed = env.CLODEX_NODE_LABEL;
  const label = typeof handed === 'string' && SCOPE_RE.test(handed)
    ? handed
    : (typeof env.CLODEX_LABEL === 'string' ? env.CLODEX_LABEL.trim() : '') || os.hostname().replace(/\.local$/, '');
  return isAddressShaped(label) ? 'unnamed' : label;
}

const EXEC_HELP = [
  'clodex-records: project records of your scope (your team, or your seat with no team)',
  '{"action":"add","kind":…,"topics":[…],"taken_by":"principal|self","clauses":[{"type":…,"text":…,"quote":…}]} optional: at, owner, due, supersedes [{"id","clause":"all|c<n>","how"}], depends_on [id], names [{"term","means"}], sources [{"type","ref"}]',
  `kind: ${KINDS.join('|')}. topics: 1-4 slugs. taken_by: principal when the operator said it, else self; only principal clauses may carry quote, the operator's words, at most 25.`,
  `clauses: 1-8, type ${CLAUSE_TYPES.join('|')}, text one line of at most 300 characters. A commitment or question needs owner and due (UTC, 2026-12-31T00:00:00Z).`,
  `supersedes.how: ${HOWS.join('|')}. A clause another record already closed is refused until you also supersede that record with clause all.`,
  'Replies `recorded <id>`. The payload may span lines.',
  '{"action":"check"} optional: topic. Live and closed clauses and conflicts of your scope.',
  '{"action":"show","id":"<id>"}',
  'writer, scope and node are set by the host and refused in the payload; see docs/records.md',
].join('\n');

function firstLine(s) {
  return String(s).split('\n')[0].replace(/^clodex-records: /, '');
}

function runExec(input, { env = process.env, now, rand } = {}) {
  const reply = (code, msg) => ({ code, stdout: '', stderr: msg.endsWith('\n') ? msg : `${msg}\n` });
  let payload;
  try {
    payload = JSON.parse(input);
  } catch (e) {
    return reply(1, `refused schema: payload is not JSON (${e.message})`);
  }
  const action = isPlain(payload) ? payload.action : undefined;
  if (!Object.prototype.hasOwnProperty.call(ACTION_KEYS, action)) return reply(1, `refused schema: payload.action: not one of ${Object.keys(ACTION_KEYS).join('|')}`);
  const bad = checkPayload(payload, action);
  if (bad) return reply(1, `refused schema: ${bad}`);
  if (action === 'help') return reply(0, EXEC_HELP);
  const root = defaultRoot(env);
  const scope = env.CLODEX_TEAM || env.CLODEX_SEAT || '';
  if (action === 'add') {
    const r = addRecord(payload, { root, scope, writer: env.CLODEX_SEAT || '', node: nodeName(env), now, rand });
    return r.ok ? reply(0, `recorded ${r.id}`) : reply(1, refusalLine(r));
  }
  if (action === 'check' && SCOPE_RE.test(scope) && !fs.existsSync(path.join(root, scope, 'records'))) return reply(0, `${unattestedLine(0)}\nconflicts: none`);
  const argv = action === 'check'
    ? ['check', scope, ...(payload.topic ? ['--topic', payload.topic] : []), '--root', root]
    : ['show', scope, payload.id, '--root', root];
  const res = runCli(argv, { env });
  if (res.code === 2 || (action === 'show' && res.code !== 0)) return reply(1, firstLine(res.stderr));
  return reply(0, res.stdout);
}

const USAGE = 'usage: clodex-records.js check <scope> [--topic <t>] [--root <dir>] [--json]\n       clodex-records.js show <id> | <scope> [<id>] [--root <dir>] [--json]\n       clodex-records.js add <scope> --file <payload.json> [--root <dir>]\n';

function parseArgs(argv) {
  const opts = { positional: [], topic: null, root: null, file: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--topic' || a === '--root' || a === '--file') {
      if (i + 1 >= argv.length) return { error: `${a} needs a value` };
      opts[a.slice(2)] = argv[i += 1];
    } else if (a.startsWith('--')) return { error: `unknown flag ${a}` };
    else opts.positional.push(a);
  }
  return opts;
}

function openScope(root, scope) {
  if (!SCOPE_RE.test(scope)) return { error: `\`${scope}\` is not a scope name` };
  const dir = path.join(root, scope, 'records');
  if (!fs.existsSync(dir)) return { error: `no records directory at ${dir}` };
  const loaded = loadScope(root, scope);
  return { loaded, index: buildIndex(loaded.records.map((x) => x.record)) };
}

function runCli(argv, { env = process.env, now, rand } = {}) {
  const [cmd, ...rest] = argv;
  const o = parseArgs(rest);
  const err = (msg) => ({ code: 2, stdout: '', stderr: `clodex-records: ${msg}\n${USAGE}` });
  if (o.error) return err(o.error);
  const root = o.root || defaultRoot(env);
  if (cmd === 'check') {
    if (o.positional.length !== 1) return err('check takes one scope');
    const s = openScope(root, o.positional[0]);
    if (s.error) return err(s.error);
    const code = s.loaded.rejected.length ? 1 : 0;
    if (o.json) {
      const body = { unattested: s.loaded.records.length, rejected: s.loaded.rejected, rows: s.index.rows, issues: s.index.issues };
      return { code, stdout: `${JSON.stringify(body, null, 2)}\n`, stderr: '' };
    }
    return { code, stdout: formatCheck(s.loaded, s.index, o.topic), stderr: '' };
  }
  if (cmd === 'show') {
    const pos = o.positional;
    if (pos.length < 1 || pos.length > 2) return err('show takes an id, or a scope and an optional id');
    let scope;
    let id = null;
    if (pos.length === 2) [scope, id] = pos;
    else if (ID_RE.test(pos[0])) { id = pos[0]; scope = ID_RE.exec(id)[1]; } else scope = pos[0];
    const s = openScope(root, scope);
    if (s.error) return err(s.error);
    const wanted = id ? s.loaded.records.filter((x) => x.record.id === id) : s.loaded.records;
    if (id && !wanted.length) {
      const rej = s.loaded.rejected.find((x) => path.basename(x.file) === `${id}.md`);
      if (rej) return { code: 1, stdout: '', stderr: `clodex-records: rejected ${rej.file} ${rej.code}${rej.line == null ? '' : ` line ${rej.line}`}: ${rej.message}\n` };
      return { code: 1, stdout: '', stderr: `clodex-records: no record ${id} in scope ${scope}\n` };
    }
    if (o.json) {
      const body = wanted.map((x) => ({ record: x.record, file: x.file, rows: s.index.rows.filter((row) => row.record === x.record.id), issues: s.index.issues.filter((is) => issueRecords(is).includes(x.record.id)) }));
      return { code: 0, stdout: `${JSON.stringify(id ? body[0] : body, null, 2)}\n`, stderr: '' };
    }
    return { code: 0, stdout: wanted.map((x) => formatShow(x, s.loaded, s.index)).join('\n'), stderr: '' };
  }
  if (cmd === 'add') {
    if (o.positional.length !== 1 || !o.file) return err('add takes one scope and --file <payload.json>');
    let payload;
    try {
      payload = JSON.parse(fs.readFileSync(o.file, 'utf8'));
    } catch (e) {
      return err(`cannot read ${o.file}: ${e.message}`);
    }
    if (isPlain(payload) && payload.action !== undefined && payload.action !== 'add') return { code: 1, stdout: '', stderr: 'clodex-records: refused schema: payload.action: must be add\n' };
    const r = addRecord(payload, { root, scope: o.positional[0], writer: 'cli', node: nodeName(env), now, rand });
    if (!r.ok) return { code: 1, stdout: '', stderr: `clodex-records: ${refusalLine(r)}\n` };
    return { code: 0, stdout: `recorded ${r.id}\n`, stderr: '' };
  }
  return err(cmd ? `unknown command ${cmd}` : 'no command');
}

module.exports = { parseRecord, validateRecord, readRecord, loadScope, buildIndex, formatCheck, formatShow, runCli, runExec, addRecord, composeRecord, defaultRoot, HOWS, KINDS, CLAUSE_TYPES };
if (require.main !== module) return;

let res;
if (process.argv.length > 2) res = runCli(process.argv.slice(2));
else if (process.stdin.isTTY) res = { code: 2, stdout: '', stderr: USAGE };
else res = runExec(fs.readFileSync(0, 'utf8'));
process.stdout.write(res.stdout);
process.stderr.write(res.stderr);
process.exitCode = res.code;
