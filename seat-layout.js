const path = require('path');
const { seatDirFor, seatPathFor, legacySeatPathFor, runDirFor, SEAT_KINDS } = require('./clodex-paths');
const { isSeatMessageFileName } = require('./seat-message-names');
const { removeSeatTmp, seatTmpDir } = require('./credential-sandbox');

const MARKER = '.migrated';

const DEFERRED_KINDS = new Set([]);

const LEGACY_MARKER_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

const LEGACY_MARKER_KINDS = ['notices', 'promptcache', 'spill', 'monitors', 'run'];

function markerPathFor(root) {
  return path.join(root, 'sessions', MARKER);
}

function seatLayoutActive(root, fs = require('fs')) {
  try { return fs.existsSync(markerPathFor(root)); } catch { return false; }
}

function readMarker(root, fs) {
  let raw;
  try { raw = fs.readFileSync(markerPathFor(root), 'utf8'); } catch { return { kinds: {} }; }
  const text = String(raw).trim();
  if (LEGACY_MARKER_RE.test(text)) {
    const kinds = {};
    for (const kind of LEGACY_MARKER_KINDS) kinds[kind] = text;
    return { kinds };
  }
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === 'object' && obj.kinds && typeof obj.kinds === 'object') {
      const kinds = {};
      for (const [kind, at] of Object.entries(obj.kinds)) {
        if (typeof at === 'string' && at) kinds[kind] = at;
      }
      return { kinds };
    }
  } catch {}
  return { kinds: {} };
}

function writeMarker(root, record, fs) {
  try {
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(markerPathFor(root), `${JSON.stringify(record)}\n`);
  } catch {}
}

function pendingKinds(record) {
  return Object.keys(SEAT_KINDS).filter((kind) => !DEFERRED_KINDS.has(kind) && !record.kinds[kind]);
}

function isSymlink(fs, p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
}

function exists(fs, p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

function isRealDir(fs, p) {
  try { return fs.lstatSync(p).isDirectory(); } catch { return false; }
}

function dropEntry(fs, p) {
  if (isSymlink(fs, p)) fs.unlinkSync(p);
  else if (exists(fs, p)) fs.rmSync(p, { recursive: true, force: true });
}

function dropRunSpellings(root, name, fs) {
  dropEntry(fs, runDirFor(root, name));
  dropEntry(fs, seatPathFor(root, name, 'run'));
}

function ensureRunDir(root, name, fs) {
  const real = runDirFor(root, name);
  const link = seatPathFor(root, name, 'run');
  if (isSymlink(fs, real)) {
    fs.unlinkSync(real);
    dropEntry(fs, link);
  }
  fs.mkdirSync(seatDirFor(root, name), { recursive: true, mode: 0o700 });
  fs.mkdirSync(real, { recursive: true, mode: 0o700 });
  if (isSymlink(fs, link)) {
    if (fs.readlinkSync(link) === real) return true;
    fs.unlinkSync(link);
  } else {
    dropEntry(fs, link);
  }
  fs.symlinkSync(real, link);
  return true;
}

const SEAT_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;

function checkName(name) {
  if (typeof name !== 'string' || !SEAT_NAME_RE.test(name)) {
    throw new Error(`seat-layout: refusing seat name '${name}'`);
  }
}

function renameSeat({ root, oldName, newName, fs = require('fs') } = {}) {
  checkName(oldName);
  checkName(newName);
  const from = seatDirFor(root, oldName);
  const to = seatDirFor(root, newName);
  if (exists(fs, to)) throw new Error(`seat-layout: ${to} already exists`);
  if (exists(fs, from)) fs.renameSync(from, to);
  try { dropEntry(fs, seatPathFor(root, newName, 'run')); } catch {}

  const moved = [];
  const relinked = [];
  const failed = [];
  for (const kind of Object.keys(SEAT_KINDS)) {
    try {
      const oldLegacy = legacySeatPathFor(root, oldName, kind);
      const newLegacy = legacySeatPathFor(root, newName, kind);
      if (isSymlink(fs, oldLegacy)) fs.unlinkSync(oldLegacy);
      else if (exists(fs, oldLegacy)) {
        if (kind === 'run') fs.rmSync(oldLegacy, { recursive: true, force: true });
        else if (exists(fs, newLegacy)) {
          throw new Error(`${newLegacy} already exists — ${kind} stays at `
            + `${seatPathFor(root, newName, kind)} and the legacy spelling points elsewhere`);
        } else {
          fs.renameSync(oldLegacy, newLegacy);
          moved.push(kind);
        }
      }
      if (kind === 'run') continue;
      const seatKind = seatPathFor(root, newName, kind);
      if (isRealDir(fs, seatKind) && !exists(fs, newLegacy)) {
        fs.mkdirSync(path.dirname(newLegacy), { recursive: true, mode: 0o700 });
        fs.symlinkSync(seatKind, newLegacy);
        relinked.push(kind);
      }
    } catch (e) {
      failed.push({ kind, error: (e && e.message) || String(e) });
    }
  }
  return { moved, relinked, failed };
}

function removeSeat({ root, name, fs = require('fs') } = {}) {
  checkName(name);
  const removed = [];
  const failed = [];
  const drop = (p) => {
    try {
      if (isSymlink(fs, p)) fs.unlinkSync(p);
      else if (exists(fs, p)) fs.rmSync(p, { recursive: true, force: true });
      else return;
      removed.push(p);
    } catch (e) {
      failed.push({ path: p, error: (e && e.message) || String(e) });
    }
  };
  drop(seatDirFor(root, name));
  for (const kind of Object.keys(SEAT_KINDS)) drop(legacySeatPathFor(root, name, kind));
  try {
    const tmp = removeSeatTmp({ root, name, fsImpl: fs });
    if (tmp) removed.push(tmp);
  } catch (e) {
    failed.push({ path: 'seat temp folder', error: (e && e.message) || String(e) });
  }
  return { removed, failed };
}

function sweepSeatTmp({ root, names, fs = require('fs'), uid = process.getuid ? process.getuid() : null, base, failed = [] }) {
  if (!names.length) return [];
  const probe = seatTmpDir({ root, name: 'x', uid, base, fsImpl: fs });
  if (!probe) return [];
  const keep = new Set(names);
  let entries = [];
  try { entries = fs.readdirSync(path.dirname(probe), { withFileTypes: true }); } catch (e) {
    if (e.code !== 'ENOENT') failed.push(`${path.dirname(probe)} (${e.message})`);
    return [];
  }
  const removed = [];
  for (const e of entries) {
    if (!e.isDirectory() || keep.has(e.name)) continue;
    try {
      const dir = removeSeatTmp({ root, name: e.name, uid, base, fsImpl: fs });
      if (dir) removed.push(dir);
    } catch (err) {
      failed.push(`${path.join(path.dirname(probe), e.name)} (${err.message})`);
    }
  }
  return removed;
}

function migrateSeatLayout({ root, names = [], fs = require('fs'), log = null, seatTmpBase } = {}) {
  const failed = [];
  const swept = sweepSeatTmp({ root, names, fs, base: seatTmpBase, failed });
  if (log && swept.length) log.info('seat-layout', `removed leftover seat temp folders: ${swept.join(', ')}`);
  if (log && failed.length) log.info('seat-layout', `seat temp folders not removed: ${failed.join(', ')}`);
  const record = readMarker(root, fs);
  const kinds = pendingKinds(record);
  if (!kinds.length) return { migrated: 0, skipped: true };

  const seats = [];
  for (const name of names) {
    try {
      fs.mkdirSync(seatDirFor(root, name), { recursive: true, mode: 0o700 });
      seats.push(name);
    } catch (e) {
      if (log) log.info('seat-layout', `seat '${name}' has no home dir (${e && e.message})`);
    }
  }

  let migrated = 0;
  for (const kind of kinds) {
    for (const name of seats) {
      try {
        const old = legacySeatPathFor(root, name, kind);
        const neu = seatPathFor(root, name, kind);
        if (kind === 'run') {
          dropRunSpellings(root, name, fs);
          continue;
        }
        if (isSymlink(fs, old)) continue;
        if (!exists(fs, old)) continue;
        fs.renameSync(old, neu);
        fs.symlinkSync(neu, old);
        migrated++;
      } catch (e) {
        if (log) log.info('seat-layout', `seat '${name}' kind '${kind}' not migrated (${e && e.message})`);
      }
    }
    record.kinds[kind] = new Date().toISOString();
  }

  writeMarker(root, record, fs);
  if (log) log.info('seat-layout', `seat layout: linked ${migrated} dir(s) for ${names.length} known session(s)`);
  return { migrated, skipped: false };
}

function ensureSeatLink({ root, name, kind, fs = require('fs'), log = null } = {}) {
  if (!seatLayoutActive(root, fs) || DEFERRED_KINDS.has(kind)) return false;
  const neu = seatPathFor(root, name, kind);
  const old = legacySeatPathFor(root, name, kind);
  try {
    if (kind === 'run') return ensureRunDir(root, name, fs);
    if (exists(fs, old) && !isSymlink(fs, old)) return false;
    fs.mkdirSync(seatDirFor(root, name), { recursive: true, mode: 0o700 });
    fs.mkdirSync(neu, { recursive: true, mode: 0o700 });
    if (exists(fs, old)) {
      const was = fs.readlinkSync(old);
      if (path.resolve(path.dirname(old), was) === path.resolve(neu)) return true;
      fs.unlinkSync(old);
      fs.symlinkSync(neu, old);
      if (log) log.info('seat-layout', `seat-layout: repointed ${kind} link for ${name} (was ${was})`);
      return true;
    }
    fs.mkdirSync(path.dirname(old), { recursive: true, mode: 0o700 });
    fs.symlinkSync(neu, old);
    return true;
  } catch {
    return false;
  }
}

function shownEntryName(name) {
  return String(name).replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
}

function seatMessagesDirRefusal({ root, name, fs = require('fs'), uid = typeof process.getuid === 'function' ? process.getuid() : null } = {}) {
  const dir = seatPathFor(root, name, 'messages');
  let st;
  try { st = fs.lstatSync(dir); } catch (e) { return { reason: `cannot stat ${dir} (${e.code || e.message})` }; }
  if (st.isSymbolicLink()) return { reason: `${dir} is a symlink` };
  if (!st.isDirectory()) return { reason: `${dir} is not a directory` };
  let repaired = false;
  if (uid !== null && uid !== undefined) {
    if (st.uid !== uid) return { reason: `${dir} is owned by uid ${st.uid}, not ${uid}` };
    if ((st.mode & 0o777) !== 0o700) {
      try { fs.chmodSync(dir, 0o700); } catch (e) { return { reason: `cannot set ${dir} to mode 0700 (${e.code || e.message})` }; }
      repaired = true;
    }
  }
  let real, base;
  try {
    real = fs.realpathSync(dir);
    base = path.join(fs.realpathSync(path.dirname(seatDirFor(root, name))), name);
  } catch (e) { return { reason: `cannot resolve ${dir} (${e.code || e.message})` }; }
  const rel = path.relative(base, real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { reason: `${dir} resolves to ${real}, outside ${base}` };
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return { reason: `cannot list ${dir} (${e.code || e.message})` }; }
  const stray = entries.find((e) => !e.isFile() || !isSeatMessageFileName(e.name));
  if (stray) return { reason: `${dir} holds '${shownEntryName(stray.name)}', which is not a delivered message file` };
  return { reason: null, repaired };
}

function renameTargets(root, newName) {
  const out = [seatDirFor(root, newName)];
  for (const kind of Object.keys(SEAT_KINDS)) {
    if (kind === 'run') continue;
    out.push(legacySeatPathFor(root, newName, kind));
  }
  return out;
}

function pathInUse(fs, p) {
  return exists(fs, p);
}

module.exports = {
  migrateSeatLayout, sweepSeatTmp, ensureSeatLink, seatLayoutActive, readMarker,
  renameSeat, removeSeat, renameTargets, pathInUse, seatMessagesDirRefusal,
  MARKER, DEFERRED_KINDS, LEGACY_MARKER_KINDS,
};
