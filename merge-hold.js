'use strict';

const path = require('path');

const RECORD_VERSION = 1;
const STATES = ['claimed', 'verifying', 'unverified'];
const RELEASES = ['green', 'reverted', 'override', 'claim-dropped'];
const KEEP_RUNS = 6;
const KEEP_NAMES = 200;
const KEEP_NAME_CHARS = 300;
const OWNER_GRACE_MS = 2 * 60 * 1000;
const HOST_ID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const why = (e) => String((e && e.message) || e);

function holdsDir(repo) {
  return path.join(repo, 'clodex', 'merge-holds');
}

function isRecord(r) {
  return !!r && typeof r === 'object' && r.v === RECORD_VERSION && STATES.includes(r.state) && Array.isArray(r.merges);
}

function ensureHostId({ fs, file, mint, log }) {
  const id = mint();
  const kept = () => {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8').trim();
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      throw e;
    }
    return HOST_ID_RE.test(text) ? text : null;
  };
  const tmp = `${file}.${id}.tmp`;
  try {
    const found = kept();
    if (found) return found;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${id}\n`, { flag: 'wx' });
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      const other = kept();
      if (other) return other;
      fs.renameSync(tmp, file);
    }
    return kept() || id;
  } catch (e) {
    log.warn('merge-hold', `the host id ${file} could not be kept, so a merge hold this run leaves behind reads as another host's until its deadline — ${why(e)}`);
    return id;
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function keptNames(names) {
  return (names || []).filter((n) => n.length <= KEEP_NAME_CHARS).slice(0, KEEP_NAMES);
}

function postMergeVerdict(suite, bound) {
  const s = suite || {};
  const { expect, before, after, now, branchOk, dirty } = bound || {};
  const undecided = (code) => ({ verdict: 'undecided', code });
  const neverRan = !!s.held || (!s.ran && before == null && after == null);
  const at = neverRan ? [now] : [before, after, now];
  if (typeof expect !== 'string' || !expect || at.some((sha) => sha !== expect)) return undecided('head-moved');
  if (!neverRan && branchOk !== true) return undecided('head-moved');
  if (dirty !== false) return undecided('tree-dirty');
  if (s.held) return undecided(s.heldCode === 'restart' ? 'restart' : 'runner-undecided');
  if (s.timedOut) return undecided('timeout');
  if (s.totals && s.totals.tests === 0) return undecided('zero-tests');
  if (!s.ran) return undecided(Number.isInteger(s.code) ? 'no-totals' : 'error');
  if (!Number.isInteger(s.code)) return undecided('error');
  if (s.green || s.slowOnly) return { verdict: 'green', code: null };
  if (s.totals && s.totals.fail > 0) return { verdict: 'red', code: null };
  return undecided('red-unattributed');
}

const HOLD_CAUSE_WORDS = Object.freeze({
  timeout: 'run cut short',
  'no-totals': 'no result',
  error: 'no result',
  'zero-tests': 'no result, zero tests ran',
  'runner-undecided': 'no result from the runner',
  restart: 'a restart was waiting',
  crash: 'the app stopped before a result',
  'head-moved': 'the branch moved during the run',
  'tree-dirty': 'uncommitted changes in the checkout',
  'red-unattributed': 'red with no failing test named',
  'red-then-other': 'two reds with no failing test in common',
  'red-then-undecided': 'red, then no result',
  'red-reverify': 'red, and not a single merge to undo',
  'trunk-red': 'trunk already red',
  'pre-merge-unmeasured': 'pre-merge tree not measured',
  'revert-failed': 'red, and the revert failed',
  'revert-blocked': 'red, and another suite blocked the revert',
  unexpected: 'loop error',
});

const holdCauseWords = (code) => HOLD_CAUSE_WORDS[code] || String(code || '');

function heldRefs(root, { fs, host, hostId, isAlive, now }) {
  let common = null;
  for (let at = path.resolve(root); !common; at = path.dirname(at)) {
    const dot = path.join(at, '.git');
    try {
      if (fs.statSync(dot).isDirectory()) common = dot;
      else {
        const own = path.resolve(at, /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, 'utf8'))[1].trim());
        const link = path.join(own, 'commondir');
        common = fs.existsSync(link) ? path.resolve(own, fs.readFileSync(link, 'utf8').trim()) : own;
      }
    } catch {}
    if (path.dirname(at) === at) break;
  }
  if (!common) return [];
  const dir = path.join(common, 'clodex', 'merge-holds');
  const unread = (ref) => ({ ref, state: 'unreadable', cause: '', live: false, since: null, merges: [] });
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
  } catch (e) {
    return e && e.code === 'ENOENT' ? [] : [unread('every branch')];
  }
  const out = [];
  for (const name of names) {
    const row = unread(name.slice(0, -'.json'.length));
    try { row.ref = decodeURIComponent(row.ref).replace(/^refs\/heads\//, ''); } catch {}
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (r.v === 1 && ['claimed', 'verifying', 'unverified'].includes(r.state) && Array.isArray(r.merges)) {
        const o = r.owner || {};
        const away = !host || !hostId || o.host !== host || o.hostId !== hostId;
        row.live = r.state !== 'unverified' && now < o.deadline && (away || !Number.isInteger(o.pid) || o.pid <= 0 || isAlive(o.pid));
        row.cause = r.state === 'unverified' ? holdCauseWords((r.cause || {}).code) : row.live ? '' : away ? 'another host gave no result' : holdCauseWords('crash');
        row.state = row.live ? r.state : 'unverified';
        row.since = Number.isFinite(r.since) && Math.abs(r.since) <= 8.64e15 ? r.since : null;
        row.merges = r.merges.filter(Boolean);
      }
    } catch (e) {
      if (e && e.code === 'ENOENT') continue;
    }
    out.push(row);
  }
  return out;
}

function mergeMark(t, holds, root) {
  const own = holds.find((h) => h.merges.some((m) => m.ticket === t.id && m.teamRoot === root));
  if (t.mergeWaiting === 'trunk-held' && (!own || own.state === 'claimed')) {
    const { ref, ticket, team } = t.mergeWaitingHold || {};
    const on = ticket ? `${ticket}${team && t.team && team !== t.team ? ` of team ${team}` : ''}` : String(ref || 'a held branch').replace(/^refs\/heads\//, '');
    return { needsLead: false, text: `merge waiting on ${on}` };
  }
  if (own && own.state === 'verifying') return { needsLead: false, text: 'merge verifying' };
  if (t.mergeError !== 'unverified' && !(own && own.state === 'unverified')) return null;
  const cause = (own && own.cause) || holdCauseWords((t.mergeHold || {}).cause);
  return { needsLead: true, text: `merge unverified${cause ? `: ${cause}` : ''}` };
}

function flakeMark(t) {
  const { names, count } = t.flakyFirstRun || {};
  if (!Array.isArray(names) || !names.length) return '';
  return `flaky first run: ${names.slice(0, 3).join('; ')}${count > 3 ? ` +${count - 3} more` : ''}`;
}

function heldLines(holds, { root, team, rows, now, age }) {
  return holds.map((h) => {
    const own = h.merges.find((m) => m.team === team && m.teamRoot === root);
    const m = own || h.merges[0] || {};
    const waiting = rows.find((t) => t.mergeWaiting === 'trunk-held' && (t.mergeWaitingHold || {}).ref === `refs/heads/${h.ref}`);
    const id = (own && own.ticket) || (waiting && waiting.id) || (m.team ? null : '<id>');
    const unhold = `[agent:task unhold ${id}] <reason>`;
    if (h.state === 'unreadable') return `\n${h.ref} is held: its merge-hold record cannot be read, which counts as held — ${unhold}`;
    return `\n${h.ref} is held: ${m.ticket || 'no ticket'}${m.team ? ` of team ${m.team}` : ''}, ${h.state}${h.cause ? ` (${h.cause})` : ''}, since ${h.since === null ? 'an unrecorded time' : `${new Date(h.since).toISOString()} (${age(now - h.since)})`} — `
      + `${h.live ? 'that run ends the hold itself; if it is gone: ' : ''}${id ? `[agent:task verify ${id}] or ${unhold}` : `the lead of team ${m.team} ends the hold`}`;
  }).join('');
}

function createMergeHold({ fs, git, now, pid, host, hostId, instance, isAlive, log }) {
  async function keyFor(dir, target) {
    try {
      if (typeof target !== 'string' || !target) return { ok: false, error: 'no merge target given' };
      const common = await git.commonDir(dir);
      if (!common.ok) return { ok: false, error: common.error };
      const ref = `refs/heads/${target}`;
      return { ok: true, repo: common.dir, ref, file: path.join(holdsDir(common.dir), `${encodeURIComponent(ref)}.json`) };
    } catch (e) {
      return { ok: false, error: why(e) };
    }
  }

  function read(key) {
    let text;
    try {
      text = fs.readFileSync(key.file, 'utf8');
    } catch (e) {
      return e && e.code === 'ENOENT' ? null : { unreadable: true, error: why(e) };
    }
    let record;
    try { record = JSON.parse(text); } catch (e) { return { unreadable: true, error: why(e) }; }
    return isRecord(record) ? record : { unreadable: true, error: 'not a merge-hold record' };
  }

  function owner(ceilingMs) {
    if (!Number.isFinite(ceilingMs) || ceilingMs < 0) throw new Error(`a merge-hold owner needs the ceiling of its next step in ms, got ${ceilingMs}`);
    return { host, hostId, pid, instance, deadline: now() + ceilingMs + OWNER_GRACE_MS };
  }

  function here(o) {
    return !!host && !!hostId && o.host === host && o.hostId === hostId;
  }

  function ownerLive(record) {
    const o = record && record.owner;
    if (!o || !(now() < o.deadline)) return false;
    if (!here(o) || !Number.isInteger(o.pid) || o.pid <= 0) return true;
    if (!isAlive(o.pid)) return false;
    return o.pid !== pid || o.instance === instance;
  }

  function elsewhere(record) {
    const o = record && record.owner;
    return !!o && !here(o);
  }

  function mine(record) {
    const o = record && record.owner;
    return !!o && o.pid === pid && o.instance === instance && here(o);
  }

  function writeNew(file, text) {
    const fd = fs.openSync(file, 'wx');
    try {
      try {
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } catch (e) {
      try { fs.unlinkSync(file); } catch {}
      throw e;
    }
  }

  function syncDir(dir) {
    let fd;
    try {
      fd = fs.openSync(dir, 'r');
      fs.fsyncSync(fd);
    } catch {} finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    }
  }

  function failed(verb, key, e) {
    const error = why(e);
    log.warn('merge-hold', `${verb} ${key && key.ref} in ${key && key.repo} failed — ${error}`);
    return error;
  }

  function claim(key, merge, ceilingMs) {
    let text;
    try {
      text = JSON.stringify({
        v: RECORD_VERSION, repo: key.repo, ref: key.ref, state: 'claimed', since: now(), owner: owner(ceilingMs),
        merges: [{ ...merge }], runs: [], auto: { crash: 0 },
      });
      fs.mkdirSync(path.dirname(key.file), { recursive: true });
    } catch (e) {
      return { ok: false, held: null, error: failed('claim', key, e) };
    }
    for (const last of [false, true]) {
      try {
        writeNew(key.file, text);
        break;
      } catch (e) {
        const taken = !!e && e.code === 'EEXIST';
        const held = taken ? read(key) : null;
        if (held) return { ok: false, held };
        if (last || !taken) return { ok: false, held: null, error: failed('claim', key, e) };
      }
    }
    syncDir(path.dirname(key.file));
    return { ok: true };
  }

  function update(key, fn) {
    const record = read(key);
    if (!record) return { ok: false, record: null, error: 'the merge hold is gone' };
    if (record.unreadable) return { ok: false, record, error: record.error };
    let tmp = null;
    try {
      const out = fn(structuredClone(record));
      if (!out) return { ok: false, record, error: 'the update was declined' };
      const next = { ...out, v: RECORD_VERSION, repo: key.repo, ref: key.ref, runs: (out.runs || []).slice(-KEEP_RUNS) };
      if (next.state === 'unverified') delete next.owner;
      if (!isRecord(next)) throw new Error('the update did not return a merge-hold record');
      if (next.state !== 'unverified' && !(next.owner && Number.isFinite(next.owner.deadline))) throw new Error(`a ${next.state} merge hold needs an owner with a deadline`);
      const text = JSON.stringify(next);
      const name = path.join(path.dirname(key.file), `${pid}.${instance}.tmp`);
      writeNew(name, text);
      tmp = name;
      if (!fs.existsSync(key.file)) throw new Error('the merge hold is gone');
      fs.renameSync(tmp, key.file);
      tmp = null;
      syncDir(path.dirname(key.file));
      return { ok: true, record: next };
    } catch (e) {
      if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
      return { ok: false, record, error: failed('update', key, e) };
    }
  }

  function release(key, how) {
    const record = read(key);
    if (!record) return { ok: false, record: null, error: 'the merge hold is gone' };
    try {
      const said = typeof how === 'string' ? { how } : how;
      if (!said || !RELEASES.includes(said.how)) throw new Error(`unknown release ${said && said.how}`);
      if (typeof said.when === 'function' && !said.when(record)) return { ok: false, record, error: 'the release was declined' };
      const merges = record.unreadable ? [] : record.merges;
      const first = merges[0] || {};
      const run = record.unreadable ? null : [...(record.runs || [])].reverse().find((r) => r && r.tested && Array.isArray(r.failing));
      const result = said.result || (run ? { sha: run.tested, at: run.at, failing: run.failing } : null);
      const line = {
        at: now(), ref: key.ref, how: said.how, by: said.by || null, team: said.team || first.team || null,
        ticket: said.ticket || first.ticket || null, tip: said.tip || null, reason: said.reason || null,
        merges: merges.map((m) => m && m.sha).filter(Boolean),
        ...(result ? { result } : {}),
      };
      fs.appendFileSync(path.join(path.dirname(key.file), 'history.jsonl'), `${JSON.stringify(line)}\n`);
      fs.unlinkSync(key.file);
      return { ok: true, record };
    } catch (e) {
      return { ok: false, record, error: failed('release', key, e) };
    }
  }

  function recordResult(key, { merge, by, result }) {
    try {
      const line = {
        at: now(), ref: key.ref, how: 'pre-merge', by, team: merge.team, ticket: merge.ticket, tip: result.sha, reason: null, merges: [], result,
      };
      fs.appendFileSync(path.join(path.dirname(key.file), 'history.jsonl'), `${JSON.stringify(line)}\n`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: failed('recordResult', key, e) };
    }
  }

  function lastResult(key, sha, { unusable = false } = {}) {
    let text;
    try {
      text = fs.readFileSync(path.join(path.dirname(key.file), 'history.jsonl'), 'utf8');
    } catch (e) {
      if (!e || e.code !== 'ENOENT') failed('lastResult', key, e);
      return null;
    }
    for (const row of text.split('\n').reverse()) {
      let line = null;
      try { line = JSON.parse(row); } catch {}
      const r = line && line.ref === key.ref && line.result;
      if (!r || r.sha !== sha) continue;
      if (Array.isArray(r.failing)) return { at: r.at, ticket: line.ticket, failing: r.failing };
      if (unusable && r.why) return { at: r.at, ticket: line.ticket, failing: null, why: r.why };
    }
    return null;
  }

  function list(repo) {
    const dir = holdsDir(repo);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      if (e && e.code === 'ENOENT') return [];
      return [{ key: { repo, ref: null, file: dir }, record: { unreadable: true, error: why(e) } }];
    }
    const out = [];
    for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
      let ref = null;
      try { ref = decodeURIComponent(name.slice(0, -'.json'.length)); } catch {}
      const key = { repo, ref, file: path.join(dir, name) };
      const record = read(key);
      if (record) out.push({ key, record });
    }
    return out;
  }

  const held = (root, at) => heldRefs(root, { fs, host, hostId, isAlive, now: at });

  return { keyFor, read, claim, update, release, owner, ownerLive, elsewhere, mine, recordResult, lastResult, list, held, keptNames, postMergeVerdict };
}

module.exports = { createMergeHold, ensureHostId, postMergeVerdict, HOLD_CAUSE_WORDS, mergeMark, flakeMark, heldLines };
