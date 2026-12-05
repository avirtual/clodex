'use strict';

// skill-roster.js — classify the CLI's `skill_listing` transcript attachments.
//
// `isInitial: true` states the session's roster; `isInitial: false` states a
// DIRECTORY-SCOPED set, loaded only while the seat works under that directory.
// Merging them, or letting the later win, offers skills that never load and
// hides ones that did.

const fs = require('fs');
const { RECORD_CAP_BYTES, CHUNK_BYTES, readAt, recordsIn, openSnapshot, replacedSince, fingerprintBefore, appendedSince } = require('./transcript-read');

const LISTING_TYPE = 'skill_listing';

// The scope directory lives ONLY in the human-facing prose — no structural
// field carries it — so it is a label here and never a classifier: if this
// sentence drifts the dir goes null and the row is still marked out-of-scope.
const FROM_RE = /\(from\s.*?applies when working on files under\s+([^)]+)\)\s*$/;

function emptyRoster() {
  return { roster: [], outOfScope: [], sawRoster: false };
}

// A plugin skill's name contains ':', so a bullet's name cannot be read by
// cutting at the first colon — match against the listing's own names array.
function dirsFor(content, names) {
  const out = new Map();
  for (const line of String(content || '').split('\n')) {
    if (line.slice(0, 2) !== '- ') continue;
    const m = FROM_RE.exec(line);
    if (!m) continue;
    const rest = line.slice(2);
    // Longest first: one name can be a colon-prefix of another (`read` vs
    // `read:extended`), and shortest-first lets the prefix steal the bullet.
    for (const n of [...names].sort((a, b) => b.length - a.length)) {
      if (rest.startsWith(`${n}:`)) { out.set(n, m[1].trim()); break; }
    }
  }
  return out;
}

function rosterFold(from) {
  return from ? { roster: from.roster, byDir: new Map(from.byDir) } : { roster: null, byDir: new Map() };
}

function foldListing(fold, line) {
  if (typeof line !== 'string' || line.indexOf(LISTING_TYPE) === -1) return;
  let obj;
  try { obj = JSON.parse(line); } catch { return; }
  const att = obj && obj.type === 'attachment' ? obj.attachment : null;
  if (!att || att.type !== LISTING_TYPE || !Array.isArray(att.names)) return;
  const names = att.names.filter((n) => typeof n === 'string' && n);
  // Absent `isInitial` counts as roster: an unmarked listing from some other
  // CLI build renders as it always did, instead of greying the whole popover.
  if (att.isInitial !== false) { fold.roster = names; return; }
  const dirs = dirsFor(att.content, names);
  const groups = new Map();
  for (const n of names) {
    const d = dirs.get(n) || '';
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d).push(n);
  }
  // Keyed by dir: re-entering a directory RESTATES its set, a different one
  // adds. A flat union would keep names a dir has since dropped.
  for (const [d, ns] of groups) fold.byDir.set(d, ns);
}

function classifySkillRoster(input, opts) {
  const lines = input && typeof input === 'object' && typeof input[Symbol.iterator] === 'function' ? input : String(input || '').split('\n');
  const fold = rosterFold();
  for (const line of lines) foldListing(fold, line);
  return finishRoster(fold, opts);
}

function finishRoster({ roster, byDir }, opts) {
  const always = new Set((opts && opts.alwaysInScope) || []);
  const rosterNames = [...new Set(roster || [])];
  const inRoster = new Set(rosterNames);
  const seen = new Map();
  for (const d of [...byDir.keys()].sort()) {
    for (const n of byDir.get(d)) {
      if (inRoster.has(n) || always.has(n) || seen.has(n)) continue;
      seen.set(n, d || null);
    }
  }
  const outOfScope = [...seen.entries()]
    .map(([name, dir]) => ({ name, dir }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { roster: rosterNames, outOfScope, sawRoster: roster !== null };
}

function listedRosterNames(input) {
  const lines = Array.isArray(input) ? input : String(input || '').split('\n');
  const out = new Set();
  for (const line of lines) {
    if (typeof line !== 'string' || line.indexOf(LISTING_TYPE) === -1) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const att = obj && obj.type === 'attachment' ? obj.attachment : null;
    if (!att || att.type !== LISTING_TYPE || !Array.isArray(att.names)) continue;
    if (att.isInitial === false) continue;
    for (const n of att.names) if (typeof n === 'string' && n) out.add(n);
  }
  return [...out].sort();
}

const ROSTER_CACHE_MAX = 64;
const rosterCache = new Map();

function readSkillRoster(file, { files = fs, cap = RECORD_CAP_BYTES, chunk = CHUNK_BYTES, alwaysInScope, cache = rosterCache } = {}) {
  const snap = openSnapshot(files, file);
  if (!snap.ok) return { ...emptyRoster(), reason: snap.reason };
  try {
    const prev = cache.get(file);
    if (prev && prev.ino === snap.ino && prev.size === snap.size && prev.mtimeMs === snap.mtimeMs) {
      return { ...finishRoster(prev.hit.fold, { alwaysInScope }), skipped: prev.hit.skipped };
    }
    const resume = appendedSince(files, snap, prev) ? prev : null;
    const fold = rosterFold(resume && resume.fold);
    let skipped = resume ? resume.skipped : 0;
    let lastAt = -1;
    let lastSkipped = false;
    let prior = null;
    for (const r of recordsIn({ files, fd: snap.fd, start: resume ? resume.offset : 0, end: snap.size, cap, chunk })) {
      if (r.kind === 'truncated') return { ...emptyRoster(), reason: 'truncated' };
      lastAt = r.offset;
      lastSkipped = r.kind === 'skipped';
      prior = null;
      if (lastSkipped) { skipped++; continue; }
      if (r.text.indexOf(LISTING_TYPE) !== -1) prior = rosterFold(fold);
      foldListing(fold, r.text);
    }
    if (replacedSince(files, file, snap)) return { ...emptyRoster(), reason: 'replaced' };
    const open = lastAt >= 0 && readAt(files, snap.fd, snap.size - 1, 1)[0] !== 10;
    const offset = open ? lastAt : snap.size;
    cache.delete(file);
    cache.set(file, {
      ino: snap.ino, size: snap.size, mtimeMs: snap.mtimeMs, offset, print: fingerprintBefore(files, snap.fd, offset),
      fold: open ? prior || rosterFold(fold) : fold, skipped: open && lastSkipped ? skipped - 1 : skipped, hit: { fold, skipped },
    });
    while (cache.size > ROSTER_CACHE_MAX) cache.delete(cache.keys().next().value);
    return { ...finishRoster(fold, { alwaysInScope }), skipped };
  } catch {
    return { ...emptyRoster(), reason: 'unreadable' };
  } finally {
    try { files.closeSync(snap.fd); } catch {}
  }
}

module.exports = { classifySkillRoster, emptyRoster, listedRosterNames, readSkillRoster };
