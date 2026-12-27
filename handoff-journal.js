'use strict';

const KINDS = ['compact', 'clear', 'reload'];
const NAME_RE = /^(\d{13})-(\d{4})-(compact|clear|reload)\.json$/;
const KEEP = 40;
const COUNT_MAX = 9999;

function createHandoffJournal({ fs, path, now, spillDirFor }) {
  function folderFor(root, seat) {
    const dir = spillDirFor(root, seat);
    return dir ? path.join(dir, 'handoffs') : null;
  }

  function ownFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => NAME_RE.test(e.name))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  function lastName(dir) {
    const last = ownFiles(dir).pop();
    if (!last) return null;
    const [, ms, count, kind] = NAME_RE.exec(last.name);
    return { ms: Number(ms), count: Number(count), kind };
  }

  function nextStamp(dir, ms) {
    const last = lastName(dir);
    if (!last || last.ms < ms) return { ms, count: 1 };
    return last.count < COUNT_MAX ? { ms: last.ms, count: last.count + 1 } : { ms: last.ms + 1, count: 1 };
  }

  function readEntry(file) {
    let fd;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const parsed = JSON.parse(fs.readFileSync(fd, 'utf8'));
      return parsed && parsed.v === 1 && typeof parsed.body === 'string' ? parsed : null;
    } catch {
      return null;
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { fd = undefined; } }
    }
  }

  function prune(dir) {
    try {
      const files = ownFiles(dir).filter((e) => e.isFile());
      for (const e of files.slice(0, Math.max(0, files.length - KEEP))) {
        try { fs.unlinkSync(path.join(dir, e.name)); } catch {}
      }
    } catch {}
  }

  function write({ root, seat, team, role, born, kind, body }) {
    try {
      const dir = folderFor(root, seat);
      if (!dir || typeof body !== 'string') return null;
      const k = KINDS.includes(kind) ? kind : 'reload';
      const ms = now();
      const entry = { v: 1, at: new Date(ms).toISOString(), kind: k, seat, team, role, born, bytes: Buffer.byteLength(body, 'utf8'), body };
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stamp = nextStamp(dir, ms);
      const file = path.join(dir, `${String(stamp.ms).padStart(13, '0')}-${String(stamp.count).padStart(4, '0')}-${k}.json`);
      fs.writeFileSync(file, JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
      prune(dir);
      return file;
    } catch {
      return null;
    }
  }

  function newest({ root, seat, limit }) {
    const entries = [];
    let skipped = 0;
    const dir = folderFor(root, seat);
    let files = [];
    try { if (dir) files = ownFiles(dir).reverse(); } catch {}
    for (const e of files) {
      if (Number.isInteger(limit) && entries.length >= limit) break;
      const parsed = e.isFile() ? readEntry(path.join(dir, e.name)) : null;
      if (parsed) entries.push(parsed);
      else skipped += 1;
    }
    return { entries, skipped };
  }

  function latest({ root, seat }) {
    try {
      const last = lastName(folderFor(root, seat));
      return last && { at: new Date(last.ms).toISOString(), kind: last.kind };
    } catch {
      return null;
    }
  }

  return { write, newest, latest };
}

module.exports = { createHandoffJournal };
