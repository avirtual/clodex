'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g)$/;
const SHOTS_MAX_FILES = 64;
const SHOT_MAX_BYTES = 16 * 1024 * 1024;
const SHOTS_MAX_BYTES = 40 * 1024 * 1024;
const SHOT_CHUNK_BYTES = 512 * 1024;
const SHOTS_DIR_MAX = 1000;
const SHOTS_FETCH_MS = 5 * 60_000;
const RUNNER_REASONS = new Set(['name', 'not-regular', 'type', 'too-big', 'over-count', 'over-bytes']);
const SHA_RE = /^[0-9a-f]{64}$/;

function shotsDirError(dir) {
  if (typeof dir !== 'string' || !dir || dir.length > SHOTS_DIR_MAX || dir.includes('\0') || !path.isAbsolute(dir)) {
    return 'shots must be an absolute directory path';
  }
  return null;
}

function inside(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function confineShots(dir, roots, { realpath = fs.realpathSync, lstat = fs.lstatSync } = {}) {
  const bad = shotsDirError(dir);
  if (bad) return { why: bad };
  const out = path.resolve(dir);
  for (const root of roots) {
    if (typeof root !== 'string' || !root) continue;
    let rootReal;
    try { rootReal = realpath(root); } catch { continue; }
    const base = [root, rootReal].find((b) => inside(b, out));
    if (!base) continue;
    let probe = out;
    let st = null;
    while (!st) {
      try {
        st = lstat(probe);
      } catch (e) {
        if (e.code !== 'ENOENT' || probe === base) return { why: `directory ${out} could not be checked: ${e.code || e.message}` };
        probe = path.dirname(probe);
      }
    }
    let got;
    try { got = realpath(probe); } catch (e) { return { why: `directory ${out} could not be checked: ${e.code || e.message}` }; }
    if (got !== path.join(rootReal, path.relative(base, probe))) return { why: `directory ${out} has a symlink in its path at ${probe}` };
    if (!st.isDirectory()) return { why: `path ${probe} is not a directory` };
    return { dir: path.join(rootReal, path.relative(base, out)) };
  }
  return { why: `directory ${out} is outside the measured tree and the Clodex projects directory`, outside: true };
}

function publish(dir, name, buf) {
  const tmp = path.join(dir, `.${name}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.part`);
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
  const fd = fs.openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
  try {
    try { fs.writeFileSync(fd, buf); } finally { fs.closeSync(fd); }
    fs.linkSync(tmp, path.join(dir, name));
    return 'written';
  } catch (e) {
    if (e.code === 'EEXIST') return 'exists';
    throw e;
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

async function pull(read, i, row, halted) {
  const parts = [];
  let got = 0;
  while (got < row.bytes) {
    const why = halted();
    if (why) return why;
    const length = Math.min(SHOT_CHUNK_BYTES, row.bytes - got);
    let r;
    try { r = await read(i, got, length); } catch { return 'fetch'; }
    const b = r && r.body;
    if (!b || b.ok !== true || b.i !== i || b.offset !== got || b.total !== row.bytes || typeof b.data !== 'string') return 'fetch';
    if (b.data.length > Math.ceil(length / 3) * 4) return 'fetch';
    const chunk = Buffer.from(b.data, 'base64');
    if (chunk.length !== length) return 'fetch';
    parts.push(chunk);
    got += chunk.length;
  }
  return Buffer.concat(parts, got);
}

async function fetchShots({ shots, dir, read, roots, confine = confineShots, stop = () => false, budgetMs = SHOTS_FETCH_MS, now = Date.now }) {
  const until = now() + budgetMs;
  const halted = () => (stop() ? 'cancelled' : now() >= until ? 'deadline' : null);
  if (shots == null) return { why: 'the runner did not collect them (older version)' };
  if (typeof shots !== 'object') return { why: 'the runner sent no manifest' };
  if (shots.state === 'expired') return { why: 'expired on the runner' };
  if (shots.state !== 'ready' || !Array.isArray(shots.files)) return { why: `runner state ${JSON.stringify(String(shots.state)).slice(0, 40)}` };
  const reasons = [];
  let dropped = 0;
  const drop = (reason, n = 1) => {
    dropped += n;
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  for (const d of Array.isArray(shots.dropped) ? shots.dropped : []) drop(d && RUNNER_REASONS.has(d.reason) ? d.reason : 'other');
  const again = confine(dir, roots);
  if (again.why) return { why: again.why };
  try {
    fs.mkdirSync(again.dir, { recursive: true });
  } catch (e) {
    return { why: `directory could not be made: ${e.code || e.message}` };
  }
  const checked = confine(again.dir, roots);
  if (checked.why) return { why: checked.why };
  let written = 0;
  let bytes = 0;
  let exists = 0;
  let total = 0;
  const rows = shots.files;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (i >= SHOTS_MAX_FILES) { drop('over-count'); continue; }
    if (!row || typeof row.name !== 'string' || !SHOT_NAME_RE.test(row.name)) { drop('name'); continue; }
    if (!Number.isInteger(row.bytes) || row.bytes < 0 || typeof row.sha256 !== 'string' || !SHA_RE.test(row.sha256)) { drop('manifest'); continue; }
    if (row.bytes > SHOT_MAX_BYTES) { drop('too-big'); continue; }
    if (total + row.bytes > SHOTS_MAX_BYTES) { drop('over-bytes'); continue; }
    total += row.bytes;
    const buf = await pull(read, i, row, halted);
    if (typeof buf === 'string') {
      drop(buf, Math.min(rows.length, SHOTS_MAX_FILES) - i);
      if (rows.length > SHOTS_MAX_FILES) drop('over-count', rows.length - SHOTS_MAX_FILES);
      break;
    }
    if (buf.length !== row.bytes || crypto.createHash('sha256').update(buf).digest('hex') !== row.sha256) { drop('digest'); continue; }
    let res;
    try { res = publish(checked.dir, row.name, buf); } catch { drop('write'); continue; }
    if (res === 'exists') { exists += 1; continue; }
    written += 1;
    bytes += buf.length;
  }
  return { written, bytes, exists, dropped, reasons };
}

function sizeText(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function shotsLine(s) {
  if (!s || s.why) return `shots not returned: ${(s && s.why) || 'no answer'}`;
  return `shots ${s.written} file${s.written === 1 ? '' : 's'} ${sizeText(s.bytes)}`
    + `${s.dropped ? `, ${s.dropped} dropped (${s.reasons.join(', ')})` : ''}`
    + `${s.exists ? `, ${s.exists} exists` : ''}`;
}

module.exports = {
  SHOT_NAME_RE, SHOTS_MAX_FILES, SHOT_MAX_BYTES, SHOTS_MAX_BYTES, SHOT_CHUNK_BYTES, SHOTS_FETCH_MS,
  shotsDirError, confineShots, fetchShots, shotsLine,
};
