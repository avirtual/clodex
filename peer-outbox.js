// Per-origin DM outbox for peer federation (box side).
//
// Why this exists: the peer wire is one-directional. A consumer (laptop) reaches
// the box over its tunnel; the box can NEVER dial back. So a box→consumer DM
// can't be pushed — it's written HERE, into a per-origin mailbox, and the
// consumer CLAIMS it on its hello cadence (worst-case one hello interval of
// latency, fine for agent traffic the cost gate already holds for minutes).
//
// Store shape mirrors pending-store's zero-loss discipline, one dir per ORIGIN
// (the consumer's self-reported label) instead of per agent, one file per
// message (<seq>.json):
//   * enqueue — write a hidden .tmp then rename into place, so a claimer never
//               sees a partial file (atomic write-then-rename per message).
//   * claim   — at most once: the atomic rename of the origin dir IS the claim,
//               so a connection dropped before the response is flushed loses the
//               batch. Enqueue-after-claim lands in a fresh dir for the next
//               claim.
//
// Pure fs helpers, so federation is unit-testable without a
// live tunnel. `origin` is the consumer's label; it's validated to the session
// name charset before it ever touches the path (and '.'/'..' rejected) so a wire
// value can't traverse out of the outbox root.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isQualifiedSender, isRelayEnvelope } = require('./relay-protocol');
const { SYSTEM_SENDERS } = require('./system-senders');

const ORIGIN_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;

// A wire-supplied origin is safe as a single path segment only if it matches the
// name charset AND isn't a dot-entry (`.`/`..` pass the charset but would escape
// the root). Everything downstream trusts this gate.
function validOrigin(origin) {
  return typeof origin === 'string' && ORIGIN_RE.test(origin) && origin !== '.' && origin !== '..';
}

const OUTBOX_KEY_FILE = 'outbox-key';
const OUTBOX_KEY_BYTES = 32;
const outboxKeys = new Map();

function validMailbox(origin) {
  return validOrigin(origin) && origin !== OUTBOX_KEY_FILE;
}

function outboxKeyPath(root) { return path.join(root, OUTBOX_KEY_FILE); }

function readKeyFile(p) {
  try {
    const key = fs.readFileSync(p);
    return key.length === OUTBOX_KEY_BYTES ? key : null;
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}

function outboxKey(root) {
  const p = outboxKeyPath(root);
  const cached = outboxKeys.get(p);
  if (cached) return cached;
  let key = readKeyFile(p);
  if (!key) {
    fs.mkdirSync(root, { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, crypto.randomBytes(OUTBOX_KEY_BYTES), { mode: 0o600 });
    try {
      fs.linkSync(tmp, p);
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      if (!readKeyFile(p)) fs.renameSync(tmp, p);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
    key = readKeyFile(p);
    if (!key) throw new Error(`outbox key at ${p} is unreadable`);
  }
  outboxKeys.set(p, key);
  return key;
}

function forgetOutboxKey(root) { outboxKeys.delete(outboxKeyPath(root)); }

function outboxSig(root, canonical) {
  return crypto.createHmac('sha256', outboxKey(root)).update(canonical).digest('hex');
}

function outboxSigOk(root, obj) {
  if (!obj || typeof obj !== 'object' || typeof obj.sig !== 'string') return false;
  const { sig, ...record } = obj;
  const want = Buffer.from(outboxSig(root, JSON.stringify(record)), 'hex');
  const got = Buffer.from(sig, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const CLAIM_REF_RE = /^[A-Za-z0-9._-]{1,48}$/;

function claimedSenderFault(from, seat = false) {
  if (typeof from !== 'string' || !ORIGIN_RE.test(from)) return 'bad sender name';
  if (SYSTEM_SENDERS.has(from) && seat !== true) return 'system sender name';
  return null;
}

function claimedRecordFault(m) {
  if (!m || typeof m !== 'object') return 'not an object';
  if (typeof m.to !== 'string' || !ORIGIN_RE.test(m.to)) return 'bad recipient name';
  if (typeof m.body !== 'string') return 'bad body';
  if (m.ref != null && (typeof m.ref !== 'string' || !CLAIM_REF_RE.test(m.ref))) return 'bad ref';
  if (isRelayEnvelope(m)) return isQualifiedSender(m.from) ? null : 'bad relay sender';
  return claimedSenderFault(m.from, m.seat);
}

const CLAIM_PART_MAX_BYTES = 512 * 1024;
const CLAIM_ENVELOPE_BYTES = 64;

function originDir(root, origin) { return path.join(root, origin); }

function isClaimEntry(name) { return /\.claiming\./.test(name); }

// Publish one message to `origin`'s mailbox. `seq` is a lexically-sortable,
// monotonic string (arrival order); filenames sort by it, so a claim reads in
// order. Returns { ok:true, file } or { ok:false, error }. Retries
// once into a fresh dir if the mailbox was claimed away mid-publish (delivered on
// the next claim, not lost).
function enqueueOutbox(root, origin, msg, seq) {
  if (!validMailbox(origin)) return { ok: false, error: 'bad origin' };
  const dir = originDir(root, origin);
  const base = `${seq}.json`;
  const tmp = path.join(dir, `.${base}.tmp`);
  const fin = path.join(dir, base);
  const fields = {
    from: String(msg && msg.from != null ? msg.from : ''),
    to: String(msg && msg.to != null ? msg.to : ''),
    body: String(msg && msg.body != null ? msg.body : ''),
    urgent: !!(msg && msg.urgent),
    ts: Number.isFinite(msg && msg.ts) ? msg.ts : Date.now(),
    // Hub-relay envelope fields — carried through ONLY when present, so a plain
    // direct-DM outbox record stays byte-identical. Their ABSENCE is what marks a
    // record as a direct DM (isRelayEnvelope keys on finalTarget), so dropping
    // them here silently demotes a relay DM to a direct one — the claiming hub
    // then can't tell it should relay and delivers it to a nonexistent local
    // agent. Preserve them or spoke↔spoke relay never routes.
    ...(msg && typeof msg.finalTarget === 'string' && msg.finalTarget ? { finalTarget: msg.finalTarget } : {}),
    ...(msg && Number.isInteger(msg.hops) ? { hops: msg.hops } : {}),
    ...(msg && Number.isInteger(msg.rv) ? { rv: msg.rv } : {}),
    ...(msg && typeof msg.ref === 'string' && msg.ref ? { ref: msg.ref } : {}),
    ...(msg && msg.task && typeof msg.task === 'object' ? { task: msg.task } : {}),
    ...(msg && msg.seat === true ? { seat: true } : {}),
    ...(msg && typeof msg.dmId === 'string' && msg.dmId ? { dmId: msg.dmId } : {}),
  };
  const fault = claimedRecordFault(fields);
  if (fault) return { ok: false, error: fault };
  const record = JSON.stringify(fields);
  const payload = `${record.slice(0, -1)},"sig":${JSON.stringify(outboxSig(root, record))}}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, payload);
  try {
    fs.renameSync(tmp, fin);
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmp, payload);
      fs.renameSync(tmp, fin);
    } else {
      throw e;
    }
  }
  return { ok: true, file: base };
}

// Atomically claim and read the messages queued for `origin`, in arrival order.
// [] when empty, the origin is bad, or another claimer won the race. At most once
// and possibly zero: a returned message's file is already gone, so a crash or
// dropped connection before the caller flushes the response loses the batch.
function claimOutbox(root, origin, onSkip = null) {
  const skip = (file, reason) => { if (typeof onSkip === 'function') { try { onSkip(file, reason); } catch {} } };
  if (!validMailbox(origin)) return [];
  const dir = originDir(root, origin);
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw e;
  }
  const take = (file) => {
    try {
      fs.unlinkSync(path.join(dir, file));
      return true;
    } catch (e) {
      if (e && e.code !== 'ENOENT') skip(file, 'unremovable');
      return false;
    }
  };
  const drop = (file, reason) => { if (take(file)) skip(file, reason); };
  const out = [];
  let bytes = CLAIM_ENVELOPE_BYTES;
  for (const f of files.filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort()) {
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const fault = outboxSigOk(root, obj) ? claimedRecordFault(obj) : 'missing or bad signature';
      if (fault) { drop(f, fault); continue; }
      const entry = {
        from: obj.from || '', to: obj.to, body: obj.body || '', urgent: !!obj.urgent, ts: obj.ts || 0,
        // Carry the relay envelope fields back out (see enqueueOutbox) — only
        // when present, so a direct DM's readback is unchanged and
        // isRelayEnvelope still discriminates on finalTarget's presence.
        ...(typeof obj.finalTarget === 'string' && obj.finalTarget ? { finalTarget: obj.finalTarget } : {}),
        ...(Number.isInteger(obj.hops) ? { hops: obj.hops } : {}),
        ...(Number.isInteger(obj.rv) ? { rv: obj.rv } : {}),
        ...(typeof obj.ref === 'string' && obj.ref ? { ref: obj.ref } : {}),
        ...(obj.task && typeof obj.task === 'object' ? { task: obj.task } : {}),
        ...(obj.seat === true ? { seat: true } : {}),
        ...(typeof obj.dmId === 'string' && obj.dmId ? { dmId: obj.dmId } : {}),
      };
      const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (out.length && bytes + size > CLAIM_PART_MAX_BYTES) break;
      if (!take(f)) continue;
      bytes += size;
      out.push(entry);
    } catch (e) {
      if (!e || e.code !== 'ENOENT') drop(f, 'unreadable');
    }
  }
  try { fs.rmdirSync(dir); } catch {}
  return out;
}

// Does `origin` have at least one queued message right now? Cheap peek, not a
// claim.
function outboxHasOrigin(root, origin) {
  if (!validMailbox(origin)) return false;
  try {
    return fs.readdirSync(originDir(root, origin))
      .some((f) => f.endsWith('.json') && !f.startsWith('.'));
  } catch {
    return false;
  }
}

function originMarker(root, origin) { return path.join(root, `${origin}@origin`); }

function markOutboxOrigin(root, origin) {
  if (!validOrigin(origin)) return false;
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(originMarker(root, origin), '');
    return true;
  } catch {
    return false;
  }
}

function outboxKnowsOrigin(root, origin) {
  if (!validOrigin(origin)) return false;
  try {
    if (fs.existsSync(originMarker(root, origin))) return true;
  } catch {}
  return outboxHasOrigin(root, origin);
}

// Origins with a non-empty mailbox right now — the set the hello payload
// advertises as `dmOrigins` (so a consumer only bothers to claim when there's
// something waiting). Skips transient claim dirs and empty/leftover dirs.
function listOutboxOrigins(root) {
  let names;
  try { names = fs.readdirSync(root); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (isClaimEntry(name) || !validMailbox(name)) continue;
    if (outboxHasOrigin(root, name)) out.push(name);
  }
  return out;
}

module.exports = {
  enqueueOutbox, claimOutbox, outboxHasOrigin, listOutboxOrigins,
  markOutboxOrigin, outboxKnowsOrigin,
  validOrigin, ORIGIN_RE,
  claimedRecordFault, claimedSenderFault, CLAIM_REF_RE,
  OUTBOX_KEY_FILE, outboxKeyPath, forgetOutboxKey,
};
