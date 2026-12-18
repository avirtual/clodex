'use strict';

const crypto = require('crypto');
const { callName } = require('./operator-assistant-channel.js');

const CLOSED_STATES = new Set(['superseded', 'answered', 'fulfilled', 'dropped', 'withdrawn']);

const isOpen = (state) => !CLOSED_STATES.has(state);

function utcMinute(now) {
  return new Date(now).toISOString().slice(0, 16) + 'Z';
}

function wrap(scope, body) {
  return `=== cards/${scope}.md\n${body.trimEnd()}\n`;
}

function noCardText(scope) {
  return wrap(scope, `# ${scope}: no card yet\n\nNo records have been written in this scope yet. Anything asked here is not recorded.`);
}

function cardSha(text) {
  const kept = text.split('\n').filter((l) => !l.startsWith('Derived by code from ')).join('\n');
  return crypto.createHash('sha256').update(kept).digest('hex');
}

function readScope(records, root, scope) {
  try {
    return records.loadScope(root, scope);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function clauseLine(row, clause) {
  const mark = row.state === 'live' ? '' : `(${row.state}) `;
  const [id, cid] = row.clause.split('#');
  return `- ${mark}${clause.text} [${id} ${cid}]`;
}

function sentence(text) {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function unsettledLine(issue) {
  if (issue.code === 'unresolved') return `- unresolved: ${issue.positions.map((p) => p.record).join(', ')}`;
  if (issue.code === 'pending') return `- pending: ${issue.record} names ${issue.missing.join(', ')}, not held`;
  if (issue.code === 'missing-clause') return `- missing-clause: ${issue.record} names ${issue.target}`;
  if (issue.code === 'cycle') return `- cycle: ${issue.records.join(', ')}`;
  return `- ${issue.code}: ${issue.resolver} on ${issue.clause}`;
}

function issueIds(issue) {
  if (issue.code === 'pending') return [issue.record];
  if (issue.code === 'missing-clause') return [issue.record, issue.target.split('#')[0]];
  if (issue.code === 'cycle') return issue.records;
  if (issue.code === 'unresolved') return [issue.clause.split('#')[0], ...issue.positions.map((p) => p.record)];
  return [issue.clause.split('#')[0], issue.resolver];
}

const BRIEF_MAX_BYTES = 12000;
const PLACEHOLDER_DUE = '2026-12-31T00:00:00Z';

function dueText(rec) {
  return rec.due === PLACEHOLDER_DUE ? 'no due date' : `due ${rec.due}`;
}

function build(scope, { records, root, now = Date.now(), topic = null, brief = false }) {
  const name = topic ? `${scope}/${topic}` : scope;
  const loaded = readScope(records, root, scope);
  if (!loaded || (!loaded.records.length && !loaded.rejected.length)) {
    const text = noCardText(name);
    return { text, sha: cardSha(text), counts: { records: 0, open: 0, closed: 0, closedRecords: 0, rejected: 0, issues: 0 } };
  }
  const all = new Map(loaded.records.map((e) => [e.record.id, e.record]));
  const mine = (id) => all.has(id) && (!topic || all.get(id).topics.includes(topic));
  const index = records.buildIndex(loaded.records.map((e) => e.record));
  const rows = index.rows.filter((r) => mine(r.record));
  const issues = index.issues.filter((i) => issueIds(i).some(mine));
  const held = new Map([...all].filter(([id]) => mine(id)));
  const clauseOf = (row) => held.get(row.record).clauses.find((c) => `${row.record}#${c.id}` === row.clause);
  const open = rows.filter((r) => isOpen(r.state));
  const closed = rows.filter((r) => !isOpen(r.state));
  const openRecords = new Set(open.map((r) => r.record));

  const byTopic = new Map();
  for (const row of open) {
    if (row.type !== 'statement') continue;
    for (const t of held.get(row.record).topics) {
      if (!byTopic.has(t)) byTopic.set(t, []);
      byTopic.get(t).push(clauseLine(row, clauseOf(row)));
    }
  }
  const owed = [];
  for (const rec of held.values()) {
    if (rec.kind !== 'commitment' && rec.kind !== 'question') continue;
    const first = open.find((r) => r.record === rec.id && r.type === 'statement');
    if (!first) continue;
    owed.push(`- ${rec.kind} ${rec.id}: ${sentence(clauseOf(first).text)} Owner ${rec.owner}, ${dueText(rec)}.`);
  }
  const terms = [];
  for (const rec of held.values()) {
    if (!openRecords.has(rec.id)) continue;
    for (const n of rec.names) terms.push(`- ${n.term} = ${n.means} [${rec.id}]`);
  }
  terms.sort();
  const unknown = open.filter((r) => r.type === 'unknown').map((r) => clauseLine(r, clauseOf(r)));
  const unsettled = [...new Set(issues.map(unsettledLine))];

  const sections = [
    `# ${name}\nDerived by code from ${held.size} records${now == null ? '' : ` at ${utcMinute(now)}`}. Not authoritative: a record wins over this card.`,
  ];
  const add = (title, lines) => { if (lines.length) sections.push(`## ${title}\n${lines.join('\n')}`); };
  const closedRecords = new Set(closed.map((r) => r.record)).size;
  const tally = `Closed and not listed: ${closed.length} clauses in ${closedRecords} records. Rejected files: ${loaded.rejected.length}.`;
  if (brief) {
    const perTopic = new Map();
    for (const rec of held.values()) {
      for (const t of rec.topics) {
        const n = perTopic.get(t) || { records: 0, open: 0 };
        n.records += 1;
        if (openRecords.has(rec.id)) n.open += 1;
        perTopic.set(t, n);
      }
    }
    add('Topics', [...perTopic].sort((a, b) => b[1].records - a[1].records || (a[0] < b[0] ? -1 : 1)).map(([t, n]) => `- ${t}: ${n.records} records, ${n.open} open`));
    const fixed = Buffer.byteLength(wrap(name, [...sections, '## Owed', ...unsettled, '## Not settled', tally].join('\n\n'))) + 128;
    let kept = owed;
    while (kept.length && Buffer.byteLength(kept.join('\n')) + fixed > BRIEF_MAX_BYTES) kept = kept.slice(0, -1);
    add('Owed', kept.length < owed.length ? [...kept, `- ${owed.length - kept.length} more open questions and commitments are not listed here; ${callName('records')} finds them.`] : kept);
    add('Not settled', unsettled);
  } else {
    for (const t of [...byTopic.keys()].sort()) sections.push(`## ${t}\n${byTopic.get(t).join('\n')}`);
    add('Owed', owed);
    add('Terms', terms);
    add('Unknown', unknown);
    add('Not settled', unsettled);
  }
  sections.push(tally);

  const text = wrap(name, sections.join('\n\n'));
  return {
    text,
    sha: cardSha(text),
    counts: { records: held.size, open: open.length, closed: closed.length, closedRecords, rejected: loaded.rejected.length, issues: issues.length },
  };
}

module.exports = { build, isOpen, readScope, utcMinute, CLOSED_STATES, BRIEF_MAX_BYTES };
