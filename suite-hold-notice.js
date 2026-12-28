'use strict';

const fs = require('fs');
const path = require('path');
const { createStoreJson } = require('./store-json');

const NOTICE_KEEP_MS = 24 * 60 * 60 * 1000;
const SEAT_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const ENDED_TEXT = {
  restarted: 'the restart that was waiting on this host has happened',
  dropped: 'the restart that was waiting on this host was dropped, so the host did not restart',
  cancelled: 'the restart that was waiting on this host was cancelled, so the host did not restart',
  'requester-gone': 'the restart that was waiting on this host ended without restarting: its requester is gone',
  'relaunch-failed': 'the restart that was waiting on this host did not relaunch, so the host did not restart',
};

function suiteHoldNoticeText(ended) {
  const what = ENDED_TEXT[ended] || `the restart wait on this host ended (${String(ended).slice(0, 40)})`;
  return `clodex-run-tests: ${what}. Your run refused while it waited was never measured; run clodex-run-tests again now.`;
}

function validRow(r) {
  return !!r && typeof r === 'object' && typeof r.seat === 'string' && SEAT_RE.test(r.seat)
    && Number.isFinite(r.at) && (r.ended == null || typeof r.ended === 'string');
}

function createSuiteHoldNotice({ file, now = () => Date.now(), log = null, fsImpl = fs, keepMs = NOTICE_KEEP_MS }) {
  function warn(msg) { if (log) { try { log.warn('restart', msg); } catch {} } }

  const say = (line) => warn(line.split(path.dirname(file) + path.sep).join(''));
  const { readStoreJson } = createStoreJson({ fs: fsImpl, log: { warn: say, error: say } });
  let unread = false;

  function read() {
    if (unread) return [];
    try {
      const r = readStoreJson(file, (j) => !!j && Array.isArray(j.seats));
      unread = r.state === 'unreadable';
      return r.state === 'ok' ? r.value.seats.filter(validRow) : [];
    } catch { return []; }
  }

  function write(rows) {
    if (unread) return false;
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      const fd = fsImpl.openSync(tmp, 'w', 0o600);
      try {
        fsImpl.writeFileSync(fd, `${JSON.stringify({ seats: rows })}\n`);
        fsImpl.fsyncSync(fd);
      } finally { fsImpl.closeSync(fd); }
      fsImpl.renameSync(tmp, file);
      return true;
    } catch (e) {
      try { fsImpl.unlinkSync(tmp); } catch {}
      warn(`suite hold notices not written: ${e.code || e.message}`);
      return false;
    }
  }

  function refused(seat, team = null) {
    if (typeof seat !== 'string' || !SEAT_RE.test(seat)) return false;
    const rows = read();
    if (rows.some((r) => r.seat === seat && r.ended == null)) return false;
    rows.push({ seat, team: typeof team === 'string' ? team : null, at: now(), ended: null });
    return write(rows);
  }

  function ended(reason) {
    const rows = read();
    let n = 0;
    for (const r of rows) {
      if (r.ended != null) continue;
      r.ended = String(reason);
      n += 1;
    }
    if (n) write(rows);
    return n;
  }

  function flush(deliver) {
    const rows = read();
    if (!rows.length) return 0;
    const keep = [];
    let told = 0;
    for (const r of rows) {
      if (r.ended == null) { keep.push(r); continue; }
      if (now() - r.at > keepMs) { warn(`suite hold notice for ${r.seat} dropped undelivered after ${Math.round(keepMs / 3600000)}h`); continue; }
      let ok = false;
      try { ok = !!deliver(r.seat, suiteHoldNoticeText(r.ended), r); } catch (e) { warn(`suite hold notice for ${r.seat} failed: ${e.message}`); }
      if (ok) told += 1; else keep.push(r);
    }
    if (keep.length !== rows.length) write(keep);
    return told;
  }

  return { refused, ended, boot: () => ended('restarted'), flush, pending: read };
}

module.exports = { createSuiteHoldNotice, suiteHoldNoticeText, NOTICE_KEEP_MS };
