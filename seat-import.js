'use strict';

const path = require('path');
const crypto = require('crypto');

const { SEAT_KINDS, seatDirFor, seatPathFor, legacySeatPathFor, claudeProjectPlaceDir } = require('./clodex-paths');
const { ensureSeatLink, renameTargets, pathInUse } = require('./seat-layout');
const { isReservedSeatName, reservedSeatError } = require('./pending-store');
const { isReservedSenderName, reservedSenderError } = require('./system-senders');
const { isSeatMessageFileName } = require('./seat-message-names');

const SEAT_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const SESSION_ID_RE = /^[0-9a-f-]{36}$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const ID_RE = /^[0-9a-f]{16}$/;

const IMPORT_MAX_BYTES = 512 * 1024 * 1024;
const IMPORT_CHUNK_MAX = 4 * 1024 * 1024;
const STAGING_MAX_AGE_MS = 60 * 60 * 1000;

const TOP_LEVEL = new Set(['transcript.jsonl', 'seat', 'pending', 'loadlog.jsonl', 'reminders.json']);
const SINGLE_FILE = new Set(['transcript.jsonl', 'loadlog.jsonl', 'reminders.json']);
const IMPORTABLE_KINDS = Object.keys(SEAT_KINDS).filter((k) => k !== 'run');
const MESSAGES_PATH_SHOWN_MAX = 160;

function messagesRefusal(relPath) {
  const shown = String(relPath).replace(/[^A-Za-z0-9._/-]/g, '_').slice(0, MESSAGES_PATH_SHOWN_MAX);
  return `'${shown}' is not a delivered message file: seat/messages/ takes only msg-, img- and file- names, one level deep`;
}

function fail(error) {
  return { ok: false, error };
}

function isUnder(child, parent, caseInsensitive) {
  if (typeof parent !== 'string' || !parent) return false;
  const fold = (p) => (caseInsensitive ? p.toLowerCase() : p);
  const base = fold(path.resolve(parent));
  const kid = fold(child);
  if (kid === base) return true;
  return kid.startsWith(base.endsWith(path.sep) ? base : `${base}${path.sep}`);
}

function realish(p, fs) {
  const rest = [];
  let cur = path.resolve(p);
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest); } catch {}
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.unshift(path.basename(cur));
    cur = up;
  }
}

function canonicalPath(p, fs) {
  const rest = [];
  let cur = path.resolve(p);
  for (let links = 0; ;) {
    try { return path.join(fs.realpathSync(cur), ...rest); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    let to = null;
    try { to = fs.readlinkSync(cur); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'EINVAL') throw e; }
    if (to !== null) {
      links += 1;
      if (links > 40) throw Object.assign(new Error('too many links'), { code: 'ELOOP' });
      cur = path.resolve(fs.realpathSync(path.dirname(cur)), to);
    } else {
      const up = path.dirname(cur);
      if (up === cur) return path.join(cur, ...rest);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

function cwdInData(cwd, dataDir, { fs, platform = process.platform }) {
  try {
    return isUnder(canonicalPath(cwd, fs), canonicalPath(dataDir, fs), platform === 'darwin') ? 'cwd-in-data' : null;
  } catch { return 'cwd-unreadable'; }
}

function createSeatImport({
  root, claudeProjects, reminders,
  fs = require('fs'), now = Date.now, log = null, maxBytes = IMPORT_MAX_BYTES,
  refuseUnder = [], hostLabel = 'this box',
  caseInsensitive = process.platform === 'darwin' || process.platform === 'win32',
} = {}) {
  if (!root) throw new Error('seat-import: root is required');
  if (!claudeProjects) throw new Error('seat-import: claudeProjects is required');

  const importRoot = path.join(root, 'import');

  function stagingDir(id) {
    return path.join(importRoot, id);
  }

  function filesDir(id) {
    return path.join(stagingDir(id), 'files');
  }

  function manifestPath(id) {
    return path.join(stagingDir(id), 'manifest.json');
  }

  function failedPath(id) {
    return path.join(stagingDir(id), 'failed');
  }

  function activityPath(id) {
    return path.join(stagingDir(id), 'activity');
  }

  function lastActivity(id) {
    try {
      const t = Number(fs.readFileSync(activityPath(id), 'utf8'));
      return Number.isFinite(t) ? t : null;
    } catch { return null; }
  }

  function exists(p) {
    try { fs.lstatSync(p); return true; } catch { return false; }
  }

  function sizeOf(p) {
    try { return fs.statSync(p).size; } catch { return 0; }
  }

  function readManifest(id) {
    try {
      const obj = JSON.parse(fs.readFileSync(manifestPath(id), 'utf8'));
      if (obj && typeof obj === 'object' && typeof obj.name === 'string') return obj;
    } catch {}
    return null;
  }

  function listStagings() {
    try { return fs.readdirSync(importRoot); } catch { return []; }
  }

  function failureReason(id) {
    try { return fs.readFileSync(failedPath(id), 'utf8').trim() || 'staging failed'; } catch { return null; }
  }

  function markFailed(id, reason) {
    try { fs.writeFileSync(failedPath(id), `${reason}\n`); } catch {}
  }

  function rmStaging(id) {
    try { fs.rmSync(stagingDir(id), { recursive: true, force: true }); } catch {}
  }

  function stagedBytes(id) {
    let total = 0;
    const stack = [filesDir(id)];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(p);
        else total += sizeOf(p);
      }
    }
    return total;
  }

  function nameCollision(name) {
    for (const target of renameTargets(root, name)) {
      if (pathInUse(fs, target)) return target;
    }
    const pending = path.join(root, 'pending', name);
    if (pathInUse(fs, pending)) return pending;
    return null;
  }

  function checkRelPath(relPath) {
    if (typeof relPath !== 'string' || !relPath) return 'relPath is required';
    if (relPath.includes('\0')) return 'relPath contains a NUL byte';
    const segs = relPath.split('/');
    for (const seg of segs) {
      if (!seg) return `empty path segment in '${relPath}'`;
      if (seg === '.' || seg === '..') return `path segment '${seg}' is refused`;
      if (!SEGMENT_RE.test(seg)) return `path segment '${seg}' is refused`;
    }
    const head = segs[0];
    if (!TOP_LEVEL.has(head)) return `unknown top-level entry '${head}'`;
    if (SINGLE_FILE.has(head)) {
      if (segs.length !== 1) return `'${head}' is a file, not a directory`;
      return null;
    }
    if (head === 'seat') {
      if (segs.length < 3) return "a staged path under 'seat/' needs a kind and a file";
      const kind = segs[1];
      if (kind === 'run') return "seat kind 'run' is not imported";
      if (!Object.prototype.hasOwnProperty.call(SEAT_KINDS, kind)) return `unknown seat kind '${kind}'`;
      if (kind === 'messages' && (segs.length !== 3 || !isSeatMessageFileName(segs[2]))) return messagesRefusal(relPath);
      return null;
    }
    if (segs.length < 2) return "'pending' is a directory, not a file";
    return null;
  }

  function stagedMessagesRefusal(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    const stray = entries.find((e) => !e.isFile() || !isSeatMessageFileName(e.name));
    return stray ? messagesRefusal(`seat/messages/${stray.name}`) : null;
  }

  function stagedSeatKinds(id) {
    const dir = path.join(filesDir(id), 'seat');
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    return entries.filter((e) => e.isDirectory() && IMPORTABLE_KINDS.includes(e.name)).map((e) => e.name);
  }

  function sha256(p) {
    return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }

  function cwdRefusal(cwd) {
    const parent = path.dirname(cwd);
    let parentStat = null;
    try { parentStat = fs.statSync(parent); } catch { parentStat = null; }
    if (!parentStat || !parentStat.isDirectory()) {
      return `far folder's parent does not exist: ${parent} — on ${hostLabel} the project lives somewhere else`;
    }
    let own = null;
    try { own = fs.statSync(cwd); } catch { own = null; }
    if (own && !own.isDirectory()) return `far path is a file, not a folder: ${cwd}`;
    const realCwd = realish(cwd, fs);
    for (const under of (Array.isArray(refuseUnder) ? refuseUnder : [])) {
      if (isUnder(cwd, under, caseInsensitive)) return `far path is inside Clodex's own data: ${cwd}`;
      if (typeof under === 'string' && under && isUnder(realCwd, realish(under, fs), caseInsensitive)) return `far path is inside Clodex's own data: ${cwd}`;
    }
    return null;
  }

  function begin({ name, record } = {}) {
    if (typeof name !== 'string' || !SEAT_NAME_RE.test(name)) return fail(`invalid seat name '${name}'`);
    if (isReservedSeatName(name)) return fail(reservedSeatError(name));
    if (isReservedSenderName(name)) return fail(reservedSenderError(name));
    if (!record || typeof record !== 'object' || Array.isArray(record)) return fail('record must be an object');
    if (record.type !== 'claude' && record.type !== 'codex') return fail(`unsupported seat type '${record.type}'`);
    if (record.type === 'codex') return fail('codex seats cannot be moved yet');
    if (typeof record.sessionId !== 'string' || !SESSION_ID_RE.test(record.sessionId)) {
      return fail('record.sessionId is required and must be a session uuid');
    }
    if (typeof record.cwd !== 'string' || !path.isAbsolute(record.cwd)) return fail('record.cwd must be an absolute path');
    if (record.cwd !== path.resolve(record.cwd)) return fail(`record.cwd must be resolved, not '${record.cwd}'`);
    const badCwd = cwdRefusal(record.cwd);
    if (badCwd) return fail(badCwd);

    sweep();
    for (const other of listStagings()) {
      if (failureReason(other)) {
        rmStaging(other);
        continue;
      }
      const m = readManifest(other);
      if (m && m.name === name) return fail(`import of ${name} already in progress`);
    }

    const collision = nameCollision(name);
    if (collision) return fail(`${name} is already in use on this box: ${collision}`);

    const id = crypto.randomBytes(8).toString('hex');
    try {
      fs.mkdirSync(filesDir(id), { recursive: true, mode: 0o700 });
      fs.writeFileSync(manifestPath(id), `${JSON.stringify({ name, record, startedAt: now() })}\n`, { mode: 0o600 });
    } catch (e) {
      rmStaging(id);
      return fail(`cannot create staging: ${e.message}`);
    }
    if (log) log.info('seat-import', `staging ${id} opened for ${name}`);
    return { ok: true, id, dropped: [], maxBytes };
  }

  function putFile({ id, relPath, bytes, offset = 0 } = {}) {
    if (typeof id !== 'string' || !ID_RE.test(id) || !readManifest(id)) return fail(`unknown staging '${id}'`);
    const failed = failureReason(id);
    if (failed) return fail(`staging is failed: ${failed}`);
    const bad = checkRelPath(relPath);
    if (bad && typeof relPath === 'string' && relPath.startsWith('seat/messages/')) {
      const reason = messagesRefusal(relPath);
      markFailed(id, reason);
      return fail(reason);
    }
    if (bad) return fail(bad);
    if (!Buffer.isBuffer(bytes)) return fail('bytes must be a Buffer');
    if (!Number.isInteger(offset) || offset < 0) return fail('offset must be a non-negative integer');

    const target = path.join(filesDir(id), ...relPath.split('/'));
    const current = exists(target) ? sizeOf(target) : 0;
    if (offset !== current) return fail('out-of-order chunk');

    if (stagedBytes(id) + bytes.length > maxBytes) {
      const reason = `import exceeds the ${maxBytes} byte cap`;
      markFailed(id, reason);
      return fail(reason);
    }

    try {
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      if (offset === 0) fs.writeFileSync(target, bytes);
      else fs.appendFileSync(target, bytes);
    } catch (e) {
      return fail(`cannot stage ${relPath}: ${e.message}`);
    }
    try { fs.writeFileSync(activityPath(id), String(now())); } catch {}
    return { ok: true, size: sizeOf(target) };
  }

  function abort({ id } = {}) {
    if (typeof id !== 'string' || !ID_RE.test(id) || !readManifest(id)) return fail(`unknown staging '${id}'`);
    rmStaging(id);
    return { ok: true };
  }

  function sweep() {
    const removed = [];
    const cutoff = now() - STAGING_MAX_AGE_MS;
    for (const id of listStagings()) {
      const m = readManifest(id);
      let startedAt = m && typeof m.startedAt === 'number' ? m.startedAt : null;
      if (startedAt === null) {
        let st;
        try { st = fs.statSync(stagingDir(id)); } catch { continue; }
        startedAt = st.mtimeMs;
      }
      const touched = lastActivity(id);
      if (touched !== null && touched > startedAt) startedAt = touched;
      if (startedAt < cutoff) {
        rmStaging(id);
        removed.push(id);
      }
    }
    if (removed.length && log) log.info('seat-import', `swept ${removed.length} stale staging(s)`);
    return removed;
  }

  function removeLanded(p, { linkOnly = false } = {}) {
    if (!p) return null;
    try {
      if (linkOnly && !fs.lstatSync(p).isSymbolicLink()) return null;
    } catch { return null; }
    try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
    return exists(p) ? p : null;
  }

  function rollbackInstall(name, installed) {
    const left = { transcript: null, seatDir: null, pending: null, loadlog: null, reminders: installed.reminders };
    left.loadlog = removeLanded(installed.loadlog);
    left.pending = removeLanded(installed.pending);
    for (const kind of IMPORTABLE_KINDS) removeLanded(legacySeatPathFor(root, name, kind), { linkOnly: true });
    left.seatDir = removeLanded(seatDirFor(root, name));
    if (installed.transcript && installed.transcript !== 'identical') left.transcript = removeLanded(installed.transcript);
    const landed = left.transcript || left.seatDir || left.pending || left.loadlog || left.reminders;
    return landed ? left : null;
  }

  function commit({ id } = {}) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return fail(`unknown staging '${id}'`);
    const manifest = readManifest(id);
    if (!manifest) return fail(`unknown staging '${id}'`);
    const failed = failureReason(id);
    if (failed) return fail(`staging is failed: ${failed}`);

    const { name, record } = manifest;
    if (typeof name !== 'string' || !SEAT_NAME_RE.test(name)) return fail(`invalid seat name '${name}'`);
    if (isReservedSeatName(name)) return fail(reservedSeatError(name));
    if (isReservedSenderName(name)) return fail(reservedSenderError(name));
    if (!record || typeof record !== 'object') return fail('staging manifest has no record');

    const collision = nameCollision(name);
    if (collision) return fail(`${name} is already in use on this box: ${collision}`);

    const staged = filesDir(id);
    const stagedTranscript = path.join(staged, 'transcript.jsonl');
    if (!exists(stagedTranscript)) return fail('no transcript.jsonl was staged');

    const projectDir = claudeProjectPlaceDir(claudeProjects, record.cwd, fs);
    const transcriptTarget = path.join(projectDir, `${record.sessionId}.jsonl`);
    let transcriptIdentical = false;
    if (exists(transcriptTarget)) {
      let same = false;
      try {
        same = sizeOf(transcriptTarget) === sizeOf(stagedTranscript)
          && sha256(transcriptTarget) === sha256(stagedTranscript);
      } catch { same = false; }
      if (!same) return fail(`a different transcript already exists at ${transcriptTarget}`);
      transcriptIdentical = true;
    }

    const strayMessage = stagedMessagesRefusal(path.join(staged, 'seat', 'messages'));
    if (strayMessage) {
      markFailed(id, strayMessage);
      return fail(strayMessage);
    }

    const stagedPending = path.join(staged, 'pending');
    const stagedLoadlog = path.join(staged, 'loadlog.jsonl');
    const stagedReminders = path.join(staged, 'reminders.json');
    const loadlogTarget = path.join(root, 'library', 'memory-loadlog', `${name}.jsonl`);
    if (exists(stagedLoadlog) && exists(loadlogTarget)) {
      return fail(`a load log already exists at ${loadlogTarget}`);
    }

    let reminderRows = null;
    if (exists(stagedReminders)) {
      try {
        reminderRows = JSON.parse(fs.readFileSync(stagedReminders, 'utf8'));
      } catch (e) {
        return fail(`staged reminders.json is malformed: ${e.message}`);
      }
      if (!Array.isArray(reminderRows) || reminderRows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
        return fail('staged reminders.json must be an array of rows');
      }
      if (reminderRows.length && !reminders) return fail('no reminders store was provided');
    }

    const kinds = stagedSeatKinds(id);

    const installed = { transcript: null, seatDir: null, pending: null, loadlog: null, reminders: 0 };
    const dropped = [];

    try {
      if (transcriptIdentical) {
        installed.transcript = 'identical';
      } else {
        fs.mkdirSync(projectDir, { recursive: true, mode: 0o700 });
        const tmpTarget = `${transcriptTarget}.import-${id}`;
        try {
          fs.copyFileSync(stagedTranscript, tmpTarget);
          fs.renameSync(tmpTarget, transcriptTarget);
        } catch (e) {
          try { fs.rmSync(tmpTarget, { force: true }); } catch {}
          throw e;
        }
        installed.transcript = transcriptTarget;
      }

      const seatDir = seatDirFor(root, name);
      fs.mkdirSync(seatDir, { recursive: true, mode: 0o700 });
      for (const kind of kinds) fs.renameSync(path.join(staged, 'seat', kind), seatPathFor(root, name, kind));
      for (const kind of IMPORTABLE_KINDS) ensureSeatLink({ root, name, kind, fs });
      installed.seatDir = seatDir;

      if (exists(stagedPending)) {
        const pendingTarget = path.join(root, 'pending', name);
        fs.mkdirSync(path.dirname(pendingTarget), { recursive: true, mode: 0o700 });
        fs.renameSync(stagedPending, pendingTarget);
        installed.pending = pendingTarget;
      }

      if (exists(stagedLoadlog)) {
        fs.mkdirSync(path.dirname(loadlogTarget), { recursive: true, mode: 0o700 });
        fs.renameSync(stagedLoadlog, loadlogTarget);
        installed.loadlog = loadlogTarget;
      }

      if (reminderRows) {
        let ticketBound = 0;
        let refused = 0;
        for (const row of reminderRows) {
          try {
            reminders.add({
              agent: name,
              kind: row.kind,
              spec: row.spec,
              body: typeof row.body === 'string' ? row.body : '',
              nextFireAt: typeof row.nextFireAt === 'number' ? row.nextFireAt : null,
              ticket: null,
            });
          } catch (e) {
            refused += 1;
            if (log) log.info('seat-import', `reminder row refused for ${name}: ${e && e.message}`);
            continue;
          }
          if (row.ticket) ticketBound += 1;
          installed.reminders += 1;
        }
        if (ticketBound) dropped.push(`reminders.ticket-bound:${ticketBound}`);
        if (refused) dropped.push(`reminders.refused:${refused}`);
      }
    } catch (e) {
      const left = rollbackInstall(name, installed);
      rmStaging(id);
      const out = { ok: false, error: `install failed: ${e.message}` };
      if (left) out.installed = left;
      return out;
    }

    if (record.env && record.env.CLAUDE_CONFIG_DIR) dropped.push('account');

    rmStaging(id);
    if (log) log.info('seat-import', `installed ${name} from staging ${id}`);
    return { ok: true, name, record, installed, dropped };
  }

  return { begin, putFile, abort, sweep, commit, maxBytes };
}

module.exports = {
  createSeatImport, IMPORT_MAX_BYTES, IMPORT_CHUNK_MAX,
  SEGMENT_RE, SESSION_ID_RE, isUnder, realish, canonicalPath, cwdInData,
};
