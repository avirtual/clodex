'use strict';

const KINDS = ['compact', 'clear', 'reload'];
const NAME_RE = /^\d{13}-\d{4}-(?:compact|clear|reload)\.json$/;
const KEEP = 40;

let seq = 0;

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
      seq = (seq + 1) % 10000;
      const file = path.join(dir, `${String(ms).padStart(13, '0')}-${String(seq).padStart(4, '0')}-${k}.json`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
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
      let parsed = null;
      try { if (e.isFile()) parsed = JSON.parse(fs.readFileSync(path.join(dir, e.name), 'utf8')); } catch {}
      if (parsed && parsed.v === 1) entries.push(parsed);
      else skipped += 1;
    }
    return { entries: Number.isInteger(limit) ? entries.slice(0, Math.max(0, limit)) : entries, skipped };
  }

  return { write, newest };
}

module.exports = { createHandoffJournal };
