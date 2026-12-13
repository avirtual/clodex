#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { recordsOf, humanRowsOf } = require('../transcript-records.js');
const { loadScope, defaultRoot, HOWS } = require('./clodex-records.js');

const HOOK_CONTEXT_RE = /<hook-context event="[^"]*">[\s\S]*?<\/hook-context>/g;
const PASTE_RE = /<pasted_content id="([A-Za-z0-9]+)">([\s\S]*?)<\/pasted_content(?: id="\1")?>/g;
const RECORDS_EXEC_RE = /\[agent:exec(?:\] | )clodex-records\b/;
const CLASSES = ['ruling', 'decision', 'commitment', 'closure', 'correction'];
const HUMAN_SHAPES = new Set(['typed', 'from-user']);
const USAGE = [
  'usage: records-trial.js rows <seat> --since <iso> --until <iso> [--transcript <file>]... [--home <dir>] [--claude-projects <dir>]',
  '       records-trial.js reconcile <scope> --rows <file> --list <file> [--root <dir>] [--json]',
  '       records-trial.js stats <scope> [--root <dir>] [--json]',
  '',
].join('\n');

function normalForm(text) {
  return String(text == null ? '' : text).replace(HOOK_CONTEXT_RE, ' ').replace(PASTE_RE, (_, id, body) => body).replace(/\s+/g, ' ').trim();
}

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function showsRecords(text) {
  return RECORDS_EXEC_RE.test(String(text || ''));
}

function rowsOfTranscript(text, conversation) {
  const human = humanRowsOf(text).map((r) => ({ id: r.id, ts: r.ts, conversation: r.conversation || conversation, shape: r.shape, client: r.client, text: r.text }));
  const prose = recordsOf(text, Infinity).records
    .filter((r) => r.kind === 'assistant' && !r.apiError)
    .map((r) => ({ id: r.id, ts: r.ts, conversation, shape: 'prose', client: null, text: r.text }));
  return [...human, ...prose];
}

function trialRows(transcripts, since, until, tally = {}) {
  const out = [];
  const seen = new Set();
  tally.dropped = 0;
  for (const t of transcripts) {
    for (const r of rowsOfTranscript(t.text, t.conversation)) {
      if (!Number.isFinite(r.ts) || r.ts < since || r.ts >= until) continue;
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      if (showsRecords(r.text)) { tally.dropped += 1; continue; }
      out.push(r);
    }
  }
  return out.map((r, i) => [r, i]).sort((a, b) => (a[0].ts - b[0].ts) || (a[1] - b[1])).map(([r]) => ({ ...r, ts: iso(r.ts) }));
}

function seatTranscripts(seat, home, projects) {
  const seatFile = path.join(home, 'sessions', seat, 'seat.json');
  const entry = JSON.parse(fs.readFileSync(seatFile, 'utf8'));
  const ids = [...new Set([...(Array.isArray(entry.sessionIds) ? entry.sessionIds : []), entry.sessionId].filter((s) => typeof s === 'string' && s))];
  const cwd = String(entry.cwd || '');
  const dirs = [...new Set([cwd.replace(/[/.]/g, '-'), cwd.replace(/[^A-Za-z0-9]/g, '-')])].map((slug) => path.join(projects, slug));
  const files = [];
  const missing = [];
  for (const sid of ids) {
    const tried = dirs.map((d) => path.join(d, `${sid}.jsonl`));
    const hit = tried.find((f) => fs.existsSync(f));
    if (hit) files.push(hit);
    else missing.push({ sid, tried });
  }
  return { files, missing };
}

function readJsonLines(text, what) {
  const out = [];
  String(text).split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let v;
    try { v = JSON.parse(line); } catch { throw new Error(`${what} line ${i + 1}: not JSON`); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} line ${i + 1}: not a JSON object`);
    out.push(v);
  });
  return out;
}

function checkList(items) {
  const ns = new Set();
  items.forEach((it, i) => {
    if (!Number.isInteger(it.n) || it.n < 1 || ns.has(it.n)) throw new Error(`list line ${i + 1}: n is a unique positive integer`);
    ns.add(it.n);
    if (!CLASSES.includes(it.class)) throw new Error(`list line ${i + 1}: class is one of ${CLASSES.join(', ')}`);
    if (typeof it.row !== 'string' || !it.row) throw new Error(`list line ${i + 1}: row is a row id`);
  });
  items.forEach((it, i) => {
    if (it.corrects != null && !ns.has(it.corrects)) throw new Error(`list line ${i + 1}: corrects names no n in the list`);
  });
  return items;
}

function quotesOf(record) {
  return record.clauses.filter((c) => c.quote != null).map((c) => ({ clause: `${record.id}#${c.id}`, quote: normalForm(c.quote) })).filter((q) => q.quote);
}

function minutesBetween(fromIso, toIso) {
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 6000) / 10 : null;
}

function reconcile(records, rows, items) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const quoted = records.map((r) => ({ record: r, quotes: quotesOf(r) }));
  const matchOf = new Map();
  const missingRows = [];
  for (const it of items) {
    const row = byId.get(it.row);
    if (!row) missingRows.push(it.n);
    const nf = row ? normalForm(row.text) : '';
    matchOf.set(it.n, row ? quoted.filter((q) => q.quotes.some((x) => nf.includes(x.quote))).map((q) => q.record.id) : []);
  }
  const matched = items.filter((it) => matchOf.get(it.n).length).map((it) => ({ n: it.n, class: it.class, row: it.row, records: matchOf.get(it.n) }));
  const omitted = items.filter((it) => !matchOf.get(it.n).length);
  const omissions = Object.fromEntries(CLASSES.map((c) => [c, {
    items: items.filter((it) => it.class === c).length,
    omitted: omitted.filter((it) => it.class === c).map((it) => ({ n: it.n, row: it.row, text: it.text })),
  }]));
  const used = new Set(matched.flatMap((m) => m.records));
  const unmatchedRecords = records.map((r) => r.id).filter((id) => !used.has(id));
  const held = new Map(records.map((r) => [r.id, r]));
  const corrections = items.filter((it) => it.class === 'correction').map((it) => {
    const row = byId.get(it.row);
    const target = it.corrects == null ? null : matchOf.get(it.corrects) || [];
    return {
      n: it.n, row: it.row,
      records: matchOf.get(it.n).map((id) => {
        const r = held.get(id);
        return {
          id,
          edge: r.supersedes.length > 0,
          onto: target && target.length ? r.supersedes.some((e) => target.includes(e.id)) : null,
          minutes: row ? minutesBetween(row.ts, r.recorded_at) : null,
        };
      }),
    };
  });
  const human = rows.filter((r) => HUMAN_SHAPES.has(r.shape)).map((r) => ({ conversation: r.conversation, nf: normalForm(r.text) }));
  const quotes = quoted.flatMap((q) => q.quotes).map((x) => ({ clause: x.clause, found: human.filter((h) => h.nf.includes(x.quote)).length }));
  const seen = new Map();
  for (const h of human) {
    const k = `${h.conversation}\u0000${h.nf}`;
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  const repeated = human.filter((h) => seen.get(`${h.conversation}\u0000${h.nf}`) > 1).length;
  return {
    items: items.length, matched, omissions, missingRows, unmatchedRecords, corrections, quotes,
    quoteFound: { zero: quotes.filter((q) => q.found === 0).length, one: quotes.filter((q) => q.found === 1).length, more: quotes.filter((q) => q.found > 1).length },
    repeated: { human: human.length, repeated },
  };
}

function snippet(text) {
  const t = normalForm(text);
  return t.length > 120 ? `${t.slice(0, 120)}…` : t;
}

function share(k, n) {
  return n ? `${k} of ${n} (${Math.round((k / n) * 1000) / 10}%)` : `${k} of ${n}`;
}

function formatReconcile(rep) {
  const out = [];
  out.push(`matched: ${share(rep.matched.length, rep.items)} items`);
  for (const m of rep.matched) out.push(`  #${m.n} ${m.class} ${m.row} -> ${m.records.join(' ')}`);
  const omittedAll = CLASSES.reduce((s, c) => s + rep.omissions[c].omitted.length, 0);
  out.push(`omissions: ${share(omittedAll, rep.items)} items`);
  for (const c of CLASSES) {
    const o = rep.omissions[c];
    out.push(`  ${c}: ${share(o.omitted.length, o.items)}`);
    for (const it of o.omitted) out.push(`    #${it.n} ${it.row}: ${snippet(it.text)}`);
  }
  if (rep.missingRows.length) out.push(`items whose row is not in the rows file: ${rep.missingRows.map((n) => `#${n}`).join(' ')}`);
  out.push(rep.unmatchedRecords.length ? `records with no item: ${rep.unmatchedRecords.length}` : 'records with no item: none');
  for (const id of rep.unmatchedRecords) out.push(`  ${id}`);
  out.push(`corrections: ${rep.corrections.length}`);
  for (const c of rep.corrections) {
    if (!c.records.length) { out.push(`  #${c.n} ${c.row}: no record`); continue; }
    for (const r of c.records) {
      const onto = r.onto == null ? 'unknown' : r.onto ? 'yes' : 'no';
      out.push(`  #${c.n} ${c.row}: ${r.id} supersedes ${r.edge ? 'yes' : 'no'}, onto the corrected ${onto}, ${r.minutes == null ? 'time unknown' : `${r.minutes} min`}`);
    }
  }
  const f = rep.quoteFound;
  out.push(`clause quotes: ${rep.quotes.length}; in 0 human-shaped rows: ${f.zero}, in 1: ${f.one}, in more: ${f.more}`);
  for (const q of rep.quotes) out.push(`  ${q.clause} ${q.found}`);
  out.push(`repeated human-shaped rows: ${share(rep.repeated.repeated, rep.repeated.human)}`);
  return `${out.join('\n')}\n`;
}

function countBy(xs, key) {
  const m = {};
  for (const x of xs) { const k = key(x); m[k] = (m[k] || 0) + 1; }
  return Object.fromEntries(Object.keys(m).sort().map((k) => [k, m[k]]));
}

function stats(records, rejected) {
  const held = new Map(records.map((r) => [r.id, r]));
  const clauses = records.flatMap((r) => r.clauses);
  const edges = records.flatMap((r) => r.supersedes);
  let quotedTarget = 0;
  let notHeld = 0;
  for (const e of edges) {
    const t = held.get(e.id);
    if (!t) { notHeld += 1; continue; }
    const hit = e.clause === 'all' ? t.clauses.some((c) => c.quote != null) : t.clauses.some((c) => c.id === e.clause && c.quote != null);
    if (hit) quotedTarget += 1;
  }
  const byHow = countBy(edges, (e) => e.how);
  return {
    records: records.length, rejected: rejected.length,
    perDay: countBy(records, (r) => r.recorded_at.slice(0, 10)),
    perKind: countBy(records, (r) => r.kind),
    perTakenBy: countBy(records, (r) => r.taken_by),
    clauses: { quoted: clauses.filter((c) => c.quote != null).length, unquoted: clauses.filter((c) => c.quote == null).length },
    edges: { total: edges.length, byHow: Object.fromEntries(HOWS.filter((h) => byHow[h]).map((h) => [h, byHow[h]])), quotedTarget, targetNotHeld: notHeld },
  };
}

function formatStats(s) {
  const pairs = (o) => (Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ') : 'none');
  return [
    `records: ${s.records} (rejected files: ${s.rejected})`,
    `per day: ${pairs(s.perDay)}`,
    `per kind: ${pairs(s.perKind)}`,
    `per taken_by: ${pairs(s.perTakenBy)}`,
    `clauses: ${s.clauses.quoted} with a quote, ${s.clauses.unquoted} without`,
    `edges: ${s.edges.total}; by how: ${pairs(s.edges.byHow)}`,
    `edges whose target clause has a quote: ${s.edges.quotedTarget} (target not held: ${s.edges.targetNotHeld})`,
    '',
  ].join('\n');
}

function parseArgs(argv) {
  const pos = [];
  const opts = { transcript: [] };
  const VALUED = new Set(['--since', '--until', '--rows', '--list', '--root', '--home', '--claude-projects', '--transcript']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') { opts.json = true; continue; }
    if (VALUED.has(a)) {
      const v = argv[i + 1];
      if (v == null) return { error: `${a} needs a value` };
      i += 1;
      if (a === '--transcript') opts.transcript.push(v);
      else opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
      continue;
    }
    if (a.startsWith('--')) return { error: `unknown flag ${a}` };
    pos.push(a);
  }
  return { pos, opts };
}

function loadRecords(root, scope) {
  const { records, rejected } = loadScope(root, scope);
  return { records: records.map((r) => r.record), rejected };
}

function runCli(argv, { env = process.env } = {}) {
  const ok = (stdout) => ({ stdout, stderr: '', code: 0 });
  const usage = (msg) => ({ stdout: '', stderr: `${msg}\n${USAGE}`, code: 2 });
  const parsed = parseArgs(argv);
  if (parsed.error) return usage(parsed.error);
  const { pos, opts } = parsed;
  const [verb, subject] = pos;
  if (!verb || !subject || pos.length > 2) return usage('a verb and one subject');
  const root = opts.root || defaultRoot(env);
  try {
    if (verb === 'rows') {
      const since = Date.parse(opts.since);
      const until = Date.parse(opts.until);
      if (!Number.isFinite(since) || !Number.isFinite(until)) return usage('rows needs --since and --until as ISO times');
      const home = opts.home || env.CLODEX_HOME || path.join(os.homedir(), '.clodex');
      const projects = opts.claudeProjects || path.join(os.homedir(), '.claude', 'projects');
      const found = opts.transcript.length ? { files: opts.transcript, missing: [] } : seatTranscripts(subject, home, projects);
      const warn = found.missing.map((m) => `records-trial: no transcript for session ${m.sid} (tried ${m.tried.join(', ')})\n`).join('');
      if (!found.files.length) return { stdout: '', stderr: `${warn}records-trial: no transcript found for ${subject}\n`, code: 1 };
      const transcripts = found.files.map((f) => ({ conversation: path.basename(f, '.jsonl'), text: fs.readFileSync(f, 'utf8') }));
      const tally = {};
      const rows = trialRows(transcripts, since, until, tally);
      const dropped = tally.dropped ? `records-trial: dropped ${tally.dropped} rows that show the records command or its reply\n` : '';
      return { stdout: rows.map((r) => `${JSON.stringify(r)}\n`).join(''), stderr: `${warn}${dropped}`, code: 0 };
    }
    if (verb === 'reconcile') {
      if (!opts.rows || !opts.list) return usage('reconcile needs --rows and --list');
      const rows = readJsonLines(fs.readFileSync(opts.rows, 'utf8'), 'rows');
      const items = checkList(readJsonLines(fs.readFileSync(opts.list, 'utf8'), 'list'));
      const { records } = loadRecords(root, subject);
      const rep = reconcile(records, rows, items);
      return ok(opts.json ? `${JSON.stringify(rep)}\n` : formatReconcile(rep));
    }
    if (verb === 'stats') {
      const { records, rejected } = loadRecords(root, subject);
      const s = stats(records, rejected);
      return ok(opts.json ? `${JSON.stringify(s)}\n` : formatStats(s));
    }
  } catch (e) {
    return { stdout: '', stderr: `records-trial: ${e.message}\n`, code: 1 };
  }
  return usage(`unknown verb ${verb}`);
}

module.exports = { normalForm, trialRows, reconcile, formatReconcile, stats, formatStats, runCli };
if (require.main !== module) return;

const res = runCli(process.argv.slice(2));
process.stdout.write(res.stdout);
process.stderr.write(res.stderr);
process.exitCode = res.code;
