// Store shape: one directory per agent (<root>/<name>/), one file per message.
// Zero-loss and order-preserving without a shared lock (Node has no flock):
//   * publish — write a hidden .tmp then rename into place, so a reader never
//                sees a partial file.
//   * drain   — CLAIM the whole directory with one atomic rename before reading
//                it. Concurrent drainers are thus mutually exclusive: whoever
//                renames first owns every message then present, so nothing is
//                delivered twice. A message parked after the claim lands in a
//                fresh directory and drains next turn.

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');
const { previewLine } = require('./body-preview');
const { isAlive } = require('./stream-seat');

// TWO JOBS WEAR `renameSync` IN THIS FILE, and only one of them is a write.
//   * PUBLISH (parkDelivery, restoreParked) — a temp file renamed into place so
//     a reader never sees a partial message. That is a crash-safe WRITE, and it
//     now routes through fs-util's atomicWriteFileSync like every other store
//     (F010): the local pairs were atomic but unsynced, so a power loss could
//     leave a zero-length message file that a drain then discards as corrupt.
//   * CLAIM (drainPending's dir rename, the claimParked* file renames) — a
//     rename used as a LOCK, not as a write. It is the at-most-once delivery
//     protocol: whoever renames first owns what was there. Those must stay
//     bare renames; routing them through a write primitive would replace the
//     claim with a copy and deliver the same message twice.

const CLAIMS = '.claims';
const CLI_CONFIG_SEAT_NAMES = new Set(['.claude', 'claude.md', 'claude.local.md', '.mcp.json']);
const RESERVED_SEAT_NAMES = new Set([CLAIMS, ...CLI_CONFIG_SEAT_NAMES]);
const LEGACY_CLAIM_RE = /^\.resend\.|\.draining\.[a-z]+\.\d+$/i;
const CLAIM_TAG_RE = /^[a-z]+\.(\d+)(?:-([0-9a-f]+))?$/;
const LAUNCH_NONCE = crypto.randomBytes(4).toString('hex');
const CLAIM_STALE_MS = 10 * 60 * 1000;

function claimTag(kind) { return `${kind}.${process.pid}-${LAUNCH_NONCE}`; }

function agentDir(root, name) {
  if (name === CLAIMS) throw new Error(`reserved pending-store name: ${name}`);
  return path.join(root, name);
}

function claimsDir(root) { return path.join(root, CLAIMS); }

const HELD_SUFFIX = '.held';

function heldDir(root, name) {
  agentDir(root, name);
  return path.join(claimsDir(root), `${name}${HELD_SUFFIX}`);
}

function isHeld(root, name) {
  try { return fs.statSync(heldDir(root, name)).isDirectory(); } catch { return false; }
}

function parkedJson(f) { return f.endsWith('.json') && !f.startsWith('.'); }

function storeDirs(root, name) {
  const dirs = [agentDir(root, name)];
  if (isHeld(root, name)) dirs.push(heldDir(root, name));
  return dirs;
}

function storeFiles(root, name) {
  const out = [];
  for (const dir of storeDirs(root, name)) {
    try { for (const f of fs.readdirSync(dir)) out.push({ dir, f }); } catch {}
  }
  return out;
}

function moveParked(from, to) {
  let files;
  try { files = fs.readdirSync(from).filter(parkedJson).sort(); } catch { return 0; }
  let moved = 0;
  for (const f of files) {
    const dest = path.join(to, f);
    try {
      if (fs.existsSync(dest)) { fs.unlinkSync(path.join(from, f)); continue; }
      try { fs.renameSync(path.join(from, f), dest); } catch (e) {
        if (!e || e.code !== 'ENOENT' || !fs.existsSync(path.join(from, f))) throw e;
        fs.mkdirSync(to, { recursive: true, mode: 0o700 });
        fs.renameSync(path.join(from, f), dest);
      }
      moved++;
    } catch {}
  }
  return moved;
}

function hideParked(root, name) {
  const held = heldDir(root, name);
  fs.mkdirSync(held, { recursive: true, mode: 0o700 });
  return moveParked(agentDir(root, name), held);
}

function revealParked(root, name) {
  const held = heldDir(root, name);
  if (!isHeld(root, name)) return 0;
  const moved = moveParked(held, agentDir(root, name));
  let left = null;
  try { left = fs.readdirSync(held).filter(parkedJson); } catch {}
  if (left && !left.length) { try { fs.rmSync(held, { recursive: true, force: true }); } catch {} }
  return moved;
}

function heldNames(root) {
  let names;
  try { names = fs.readdirSync(claimsDir(root)); } catch { return []; }
  return names.filter((n) => {
    if (!n.endsWith(HELD_SUFFIX) || n.length <= HELD_SUFFIX.length || n.slice(0, -HELD_SUFFIX.length) === CLAIMS) return false;
    try { return fs.statSync(path.join(claimsDir(root), n)).isDirectory(); } catch { return false; }
  }).map((n) => n.slice(0, -HELD_SUFFIX.length));
}

function claimPath(root, entry) {
  const dir = claimsDir(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, entry);
}

function isClaimEntry(name) { return name === CLAIMS || LEGACY_CLAIM_RE.test(name); }
function isReservedSeatName(name) { return RESERVED_SEAT_NAMES.has(String(name).toLowerCase()) || LEGACY_CLAIM_RE.test(String(name)); }
function isCliConfigSeatName(name) { return CLI_CONFIG_SEAT_NAMES.has(String(name).toLowerCase()); }
function reservedSeatError(name) { return `"${name}" is a reserved name`; }

// Does parked file `f` carry resend id `id`? STRUCTURAL match, not a suffix
// endsWith: an id-tagged basename is `<ts>.<counter>.<id>.json` (4 dot-segments,
// id at index 2); a no-id typing-park is `<ts>.<counter>.json` (3 segments).
// A suffix `.<id>.json` test would misfire on the 9-digit counter of a no-id
// park (a valid `[a-z0-9]+` token), letting `[agent:resend <counter>]` claim an
// operator-typing park that was never advertised. The 4-vs-3 segment split
// assumes seq is the standard `<ts>.<counter>` form main.js's _nextParkSeq mints
// (one internal dot); the drain stays oblivious to the id either way.
function parkFileHasId(f, id) {
  if (!f.endsWith('.json') || f.startsWith('.')) return false;
  const parts = f.split('.');
  return parts.length === 4 && parts[2] === id;
}

// `born` is the createdAt of the session this mail is FOR — the addressee's birth
// stamp, not the sender's and not now(). The store is keyed by NAME and a name
// outlives the session that held it, so without it a fresh seat with a recycled
// name inherits its predecessor's parked mail (see drainPending). It lives in the
// PAYLOAD rather than the path so the `<seq>[.<id>].json` grammar and
// parkFileHasId's segment split stay exactly as they are.
function parkDelivery(root, name, text, seq, id = null, passive = false, born = null, key = null, ride = null, held = null, supersede = null, dm = null) {
  const dir = isHeld(root, name) ? heldDir(root, name) : agentDir(root, name);
      // `.passive.` occupies the id segment slot (4 dot-segments) — safe from
      // parkFileHasId collisions because minted resend ids are 5 or 10 base36
      // chars, never the 7-char literal "passive". Passive parks take no id.
  const base = passive ? `${seq}.passive.json` : (id ? `${seq}.${id}.json` : `${seq}.json`);
  const fin = path.join(dir, base);
  const payload = JSON.stringify(Object.assign({ text }, id ? { id } : null,
    typeof born === 'number' ? { born } : null,
    (typeof key === 'string' && key) ? { key } : null,
    (typeof supersede === 'string' && supersede) ? { supersede } : null,
    (!passive && Number.isFinite(held)) ? { held } : null,
    (!passive && typeof dm === 'string' && dm) ? { dm } : null,
    (passive && ride && typeof ride.due === 'number')
      ? { due: ride.due, ride: { ticket: ride.ticket || null, kind: ride.kind || null } }
      : null));
  try {
    atomicWriteFileSync(fin, payload);
  } catch (e) {
    // The retry is not defensive padding: a concurrent drain CLAIMS by renaming
    // the whole dir away, so the dir can vanish between the write's own mkdir
    // and its rename. atomicWriteFileSync mkdirs again on the second call, so
    // one more attempt is all this needs — and a park that loses this race
    // twice would be a message silently dropped.
    if (e && e.code === 'ENOENT') atomicWriteFileSync(fin, payload);
    else throw e;
  }
  return base;
}

// `expectedBorn` is the DRAINER'S OWN session createdAt. The comparison against
// each entry's `born` is DIRECTIONAL:
//   born <  expected — mail for a dead predecessor of this name. Discard.
//   born >  expected — mail for a successor; *I* am the stale drainer (a hook
//                      subprocess descheduled across its parent's death and the
//                      next create()). PUT IT BACK — not mine to consume.
//   born undefined, or expectedBorn omitted — deliver. Unstamped is the
//                      pre-upgrade shape; the safe direction is never to drop.
// Restoring rather than merely refusing is required because THE CLAIM IS
// DESTRUCTIVE: the dir was renamed away before the first byte was read, so an
// entry we decline to return and decline to restore is destroyed.
function drainPending(root, name, tag, expectedBorn = null, drainedDms = null, droppedDms = null) {
  rehomeOrphans(root, name);
  const dir = agentDir(root, name);
  const claim = claimPath(root, `${name}.draining.${tag}`);
  touchClaim(dir);
  try {
    fs.renameSync(dir, claim);
  } catch (e) {
    if (e && e.code === 'ENOENT') return []; // nothing parked, or lost the race
    throw e;
  }
  touchClaim(claim);
  let files = [];
  try { files = fs.readdirSync(claim); } catch { /* vanished under us */ }
  const texts = [];
  for (const f of files.filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort()) {
    try {
      const raw = fs.readFileSync(path.join(claim, f), 'utf8');
      const obj = JSON.parse(raw);
      if (!obj || typeof obj.text !== 'string') continue;
      if (typeof expectedBorn === 'number' && typeof obj.born === 'number' && obj.born !== expectedBorn) {
        if (obj.born > expectedBorn) restoreParked(dir, f, raw);
        else if (Array.isArray(droppedDms) && typeof obj.dm === 'string' && obj.dm) droppedDms.push(obj.dm);
        continue;
      }
      texts.push(obj.text);
      if (Array.isArray(drainedDms) && typeof obj.dm === 'string' && obj.dm) drainedDms.push(obj.dm);
    } catch { /* skip a corrupt entry rather than abort the whole drain */ }
  }
  try { fs.rmSync(claim, { recursive: true, force: true }); } catch {}
  return texts;
}

// Restore under the ORIGINAL basename so seq order and the resend handle survive.
// Best-effort: a throwing restore would lose every other message in the batch.
function restoreParked(dir, base, raw) {
  // atomicWriteFileSync creates the dir and removes its own temp if the rename
  // fails, so the swallow is all that is left of the old cleanup branch.
  try { atomicWriteFileSync(path.join(dir, base), raw); return true; } catch { return false; }
}

function touchClaim(p) {
  try { const now = new Date(); fs.utimesSync(p, now, now); } catch {}
}

function claimIsStale(p) {
  try { return Date.now() - fs.statSync(p).mtimeMs > CLAIM_STALE_MS; } catch { return null; }
}

function* deadClaims(root, name) {
  const prefix =`${name}.draining.`;
  const listings = [];
  try { listings.push([claimsDir(root), fs.readdirSync(claimsDir(root))]); } catch {}
  try { listings.push([root, fs.readdirSync(root).filter((s) => LEGACY_CLAIM_RE.test(s))]); } catch {}
  for (const [parent, s] of listings.flatMap(([p, list]) => list.map((e) => [p, e]))) {
    const tag = s.startsWith(prefix) ? CLAIM_TAG_RE.exec(s.slice(prefix.length)) : null;
    if (!tag) continue;
    const pid = Number(tag[1]);
    const staleOwn = pid === process.pid && tag[2] !== LAUNCH_NONCE;
    const aged = claimIsStale(path.join(parent, s));
    if (aged === null) continue;
    if (!Number.isInteger(pid) || pid <= 0 || (!staleOwn && !aged && isAlive(pid))) continue;
    yield { claim: path.join(parent, s), aged };
  }
}

function rehomeOrphans(root, name) {
  const dir = isHeld(root, name) ? heldDir(root, name) : agentDir(root, name);
  for (const { claim, aged } of deadClaims(root, name)) {
    const mine = claimPath(root, `${name}.draining.${claimTag('rehome')}`);
    if (aged) touchClaim(claim);
    try { fs.renameSync(claim, mine); } catch { continue; }
    touchClaim(mine);
    const json = (f) => f.endsWith('.json') && !f.startsWith('.');
    let files = [];
    try { files = fs.readdirSync(mine).filter(json); } catch { continue; }
    for (const f of files) {
      try {
        if (fs.existsSync(path.join(dir, f)) || restoreParked(dir, f, fs.readFileSync(path.join(mine, f), 'utf8'))) {
          fs.unlinkSync(path.join(mine, f));
        }
      } catch {}
    }
    let left = null;
    try { left = fs.readdirSync(mine).filter(json); } catch {}
    if (left && !left.length) { try { fs.rmSync(mine, { recursive: true, force: true }); } catch {} }
  }
}

function countToRehome(root, name) {
  const dir = isHeld(root, name) ? heldDir(root, name) : agentDir(root, name);
  const files = new Set();
  for (const { claim } of deadClaims(root, name)) {
    try {
      for (const f of fs.readdirSync(claim).filter(parkedJson)) if (!fs.existsSync(path.join(dir, f))) files.add(f);
    } catch {}
  }
  return files.size;
}

function hasActivePending(root, name) {
  try {
    rehomeOrphans(root, name);
    return fs.readdirSync(agentDir(root, name))
      .some((f) => f.endsWith('.json') && !f.startsWith('.') && !f.endsWith('.passive.json'));
  } catch {
    return false;
  }
}

function hasPending(root, name) {
  try {
    return fs.readdirSync(agentDir(root, name))
      .some((f) => f.endsWith('.json') && !f.startsWith('.'));
  } catch {
    return false;
  }
}

// Cheap count (not a claim): how many parked deliveries does `name` have right
// now? Drives the sidebar's parked-message badge.
function countPending(root, name, { rehome = true } = {}) {
  try {
    if (rehome) rehomeOrphans(root, name);
    return storeFiles(root, name).filter(({ f }) => parkedJson(f)).length + (rehome ? 0 : countToRehome(root, name));
  } catch {
    return 0;
  }
}

function peekPending(root, name, { max = 5, snipLen = 60 } = {}) {
  let files;
  try {
    files = storeFiles(root, name).filter(({ f }) => parkedJson(f)).sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : 0));
  } catch {
    return [];
  }
  const out = [];
  for (const { dir, f } of files.slice(0, max)) {
    let text;
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!obj || typeof obj.text !== 'string') continue;
      text = obj.text;
    } catch { continue; }
    const m = text.match(/^\[agent:from ([^\]]+)\]\s?([\s\S]*)$/);
    const from = m ? m[1] : '?';
    // previewLine is called WITHOUT a max, so the whole line comes back. The
    // ellipsis budget is spent here, where it can pay one char of snipLen for
    // the '…'; passing snipLen would truncate twice and leave the clamp below
    // dead, so the length test that documents it could never fire.
    let body = previewLine(m ? m[2] : text);
    if (body.length > snipLen) body = body.slice(0, snipLen - 1).trimEnd() + '…';
    out.push({ from, snippet: body });
  }
  return out;
}

function oldestActiveParkTs(root, name, now = Date.now()) {
  let files;
  try {
    rehomeOrphans(root, name);
    files = fs.readdirSync(agentDir(root, name));
  } catch { return null; }
  let oldest = null;
  for (const f of files) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    if (f.endsWith('.passive.json')) {
      const due = readDue(path.join(agentDir(root, name), f));
      if (due === null || due > now) continue;
      oldest = 0;
      continue;
    }
    const ts = Number(f.split('.')[0]);
    const at = Number.isFinite(ts) ? ts : 0;
    if (oldest === null || at < oldest) oldest = at;
  }
  return oldest;
}

function parkBacklog(root, name) {
  let files;
  try {
    rehomeOrphans(root, name);
    files = storeFiles(root, name);
  } catch { return { count: 0, oldestAt: null, heldAt: null }; }
  let count = 0;
  let oldestAt = null;
  let heldAt = null;
  for (const { dir, f } of files) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    count++;
    if (f.endsWith('.passive.json')) continue;
    let held = null;
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (obj && Number.isFinite(obj.held)) held = obj.held;
    } catch {}
    const ts = Number(f.split('.')[0]);
    const at = held !== null ? held : (Number.isFinite(ts) ? ts : null);
    if (at !== null && (oldestAt === null || at < oldestAt)) oldestAt = at;
    if (held !== null && (heldAt === null || held < heldAt)) heldAt = held;
  }
  return { count, oldestAt, heldAt };
}

function readDue(file) {
  try {
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    return obj && typeof obj.due === 'number' ? obj.due : null;
  } catch { return null; }
}

function oldestDueRide(root, name) {
  let files;
  try {
    rehomeOrphans(root, name);
    files = fs.readdirSync(agentDir(root, name));
  } catch { return null; }
  let best = null;
  for (const f of files) {
    if (f.startsWith('.') || !f.endsWith('.passive.json')) continue;
    let obj;
    try { obj = JSON.parse(fs.readFileSync(path.join(agentDir(root, name), f), 'utf8')); } catch { continue; }
    if (!obj || typeof obj.due !== 'number') continue;
    if (best && best.due <= obj.due) continue;
    const ts = Number(f.split('.')[0]);
    const ride = obj.ride && typeof obj.ride === 'object' ? obj.ride : {};
    best = { due: obj.due, at: Number.isFinite(ts) ? ts : null, ticket: ride.ticket || null, kind: ride.kind || null };
  }
  return best;
}

function hasParkedRide(root, name, ticket, kind) {
  let files;
  try {
    rehomeOrphans(root, name);
    files = fs.readdirSync(agentDir(root, name));
  } catch { return false; }
  return files.some((f) => {
    if (f.startsWith('.') || !f.endsWith('.passive.json')) return false;
    try {
      const { ride } = JSON.parse(fs.readFileSync(path.join(agentDir(root, name), f), 'utf8'));
      return !!ride && ride.ticket === ticket && ride.kind === kind;
    } catch { return false; }
  });
}

function parkedTexts(root, name) {
  return storeDirs(root, name).flatMap(parkedTextsIn);
}

function parkedTextsIn(dir) {
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (obj && typeof obj.text === 'string') out.push(obj.text);
    } catch {}
  }
  return out;
}

function parkedDms(root, name) {
  const out = [];
  for (const dir of storeDirs(root, name)) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.json') || f.startsWith('.')) continue;
      try {
        const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (obj && typeof obj.dm === 'string' && obj.dm) out.push(obj.dm);
      } catch {}
    }
  }
  return out;
}

function parkDirs(root) {
  let names;
  try { names = fs.readdirSync(root); } catch { return []; }
  const dirs = names.filter((n) => n !== CLAIMS).map((n) => path.join(root, n));
  try { dirs.push(...fs.readdirSync(claimsDir(root)).map((n) => path.join(claimsDir(root), n))); } catch {}
  return dirs;
}

// Read-only. The caller is the spill GC: a delivery over the spill threshold was
// parked as a POINTER to a file in ~/.clodex/messages/, and age-based collection
// would delete that file out from under the still-parked pointer. Returning raw
// text lets the GC see which files are still referenced.
function allParkedTexts(root) {
  return parkDirs(root).flatMap(parkedTextsIn);
}

// Is `id` already used by any parked delivery, in any agent's store? Resend
// carries only the id (not the target), so ids must be unique ACROSS dirs, not
// just within one — mint checks this to guarantee a resend resolves to exactly
// one file. Cheap: pending dirs hold at most a handful of files.
function parkIdInUse(root, id) {
  for (const dir of parkDirs(root)) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    if (files.some((f) => parkFileHasId(f, id))) return true;
  }
  return false;
}

// Claim a single parked delivery by its resend `id`, across all agent stores.
// Single-file rename-claim (mirrors drainPending's atomicity at file grain): the
// matched file is renamed OUT before it's
// read, so it can't also be swept up by a concurrent whole-dir drain. Returns
// null when no file matches OR the rename ENOENTs (the next-turn drain already
// claimed the whole dir — a success outcome, so the caller reports "already
// delivered", not an error). The claimed file is removed.
function claimParkedById(root, id) {
  let names;
  try { names = fs.readdirSync(root); } catch { return null; }
  const stores = names.filter((n) => !isClaimEntry(n)).map((n) => [n, path.join(root, n)])
    .concat(heldNames(root).map((n) => [n, heldDir(root, n)]));
  for (const [name, dir] of stores) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    const match = files.find((f) => parkFileHasId(f, id));
    if (!match) continue;
    const claim = claimPath(root, `.resend.${id}.${process.pid}.${Date.now()}`);
    try {
      fs.renameSync(path.join(dir, match), claim);
    } catch (e) {
      if (e && e.code === 'ENOENT') return null; // whole-dir drain won the race
      throw e;
    }
    try {
      const obj = JSON.parse(fs.readFileSync(claim, 'utf8'));
      const text = (obj && typeof obj.text === 'string') ? obj.text : null;
      return text != null
        ? Object.assign({ name, text }, (obj.key && typeof obj.key === 'string') ? { key: obj.key } : null,
          Number.isFinite(obj.held) ? { held: obj.held } : null,
          (typeof obj.dm === 'string' && obj.dm) ? { dm: obj.dm } : null)
        : null;
    } catch {
      return null; // corrupt entry — treat as gone rather than throw
    } finally {
      try { fs.rmSync(claim, { force: true }); } catch {}
    }
  }
  return null;
}

function claimParkedByKey(root, name, key, field = 'key') {
  const dms = [];
  const ids = [];
  let claimed = 0;
  if (typeof key !== 'string' || !key) return { ids, claimed, dms };
  let files;
  try { files = storeFiles(root, name).sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : 0)); } catch { return { ids, claimed, dms }; }
  let n = 0;
  for (const { dir, f } of files) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    let parked;
    try { parked = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    if (!parked || parked[field] !== key) continue;
    const claim = claimPath(root, `.resend.${key}.${process.pid}.${Date.now()}.${n++}`);
    try {
      fs.renameSync(path.join(dir, f), claim);
    } catch (e) {
      if (e && e.code === 'ENOENT') return { ids, claimed, dms };
      throw e;
    }
    claimed += 1;
    try {
      const obj = JSON.parse(fs.readFileSync(claim, 'utf8'));
      const parts = f.split('.');
      const id = (obj && typeof obj.id === 'string' && obj.id)
        || (parts.length === 4 ? parts[2] : null);
      if (id) ids.push(id);
      if (obj && typeof obj.dm === 'string' && obj.dm) dms.push(obj.dm);
    } catch {}
    finally {
      try { fs.rmSync(claim, { force: true }); } catch {}
    }
  }
  return { ids, claimed, dms };
}

module.exports = { isClaimEntry, parkDelivery, drainPending, parkedDms, hideParked, revealParked, heldNames, heldDir, isHeld, rehomeOrphans, hasPending, hasActivePending, countPending, peekPending, oldestActiveParkTs, parkBacklog, oldestDueRide, hasParkedRide, parkedTexts, allParkedTexts, parkIdInUse, claimParkedById, claimParkedByKey, agentDir, claimsDir, CLAIM_STALE_MS, RESERVED_SEAT_NAMES, LEGACY_CLAIM_RE, CLAIM_TAG_RE, claimTag, isReservedSeatName, isCliConfigSeatName, reservedSeatError };
