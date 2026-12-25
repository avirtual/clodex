// Run: node --test
// The wiring half of the cost attribution: that the wire label actually reaches
// the persistence record BEFORE the deferred create() reads it back, and that
// closing a ticket writes COST.json into its task dir.
//
// Both are ordering/plumbing properties, not computations — team-cost.test.js
// covers the shapes. What can silently break here is the ORDER (a label written
// after create() labels nothing) and the close hook simply never firing, and
// neither is visible from inside team-cost.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSessionManager } = require('../session-manager');
const { resolveProxyAgentId } = require('../proxy-util');
const { mkTmpRoot } = require('./lib/tmp-roots');

// A persistence double that behaves like the real store on the two operations
// the labeling path uses: upsert spread-merges, get returns the merged entry.
function mkPersistence(seed = []) {
  const rows = seed.slice();
  return {
    rows,
    list: () => rows,
    get: (name) => rows.find((r) => r.name === name) || null,
    upsert(entry) {
      const i = rows.findIndex((r) => r.name === entry.name);
      if (i >= 0) rows[i] = { ...rows[i], ...entry };
      else rows.push({ ...entry });
    },
    remove(name) {
      const i = rows.findIndex((r) => r.name === name);
      if (i >= 0) rows.splice(i, 1);
    },
  };
}

function mkManager(overrides = {}) {
  const persistence = overrides.persistence || mkPersistence();
  const deps = {
    knownSkillNames: () => [],
    // A temp HOME and registry, never the operator's ~/.clodex: this test drives
    // the code that CREATES a task dir, so a real REGISTRY_DIR would scatter
    // fixture task dirs through the operator's own project artifacts.
    REGISTRY_DIR: overrides.registryDir,
    os: { ...os, homedir: () => overrides.home || os.homedir() },
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => persistence,
    notifyOS: () => {},
    fs,
    path,
    ensureDir: (d) => fs.mkdirSync(d, { recursive: true }),
    getUserDataPath: () => overrides.userData,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    spillToFile: () => '/tmp/spill-stub.txt',
    MSG_MAX_AGE: 1800,
    intentEnabled: require('../intent-catalog').intentEnabled,
    withoutPrivilegedIntentsFor: require('../intent-registry').withoutPrivilegedIntentsFor,
    fencedLines: require('../intent-scanner').fencedLines,
    bodyModeFor: require('../intent-registry').bodyModeFor,
    intentEnabledFor: require('../intent-registry').intentEnabledFor,
    intentEnabledForSeat: require('../intent-registry').intentEnabledForSeat,
    pluginRowFor: require('../intent-registry').pluginRowFor,
    validIntentNames: require('../intent-registry').validIntentNames,
    countPending: require('../pending-store').countPending,
    isDraftOpen: require('../proxy-util').isDraftOpen,
    drainPending: require('../pending-store').drainPending,
    hasActivePending: require('../pending-store').hasActivePending,
    termAvailableFor: require('../drawer-avail').termAvailableFor,
    gitWorktree: overrides.gitWorktree || {
      listWorktrees: async () => ({ ok: true, repo: '/proj', worktrees: [] }),
      commitsOnBranch: async () => ({ ok: true, count: 0 }),
    },
    ...(overrides.deps || {}),
  };
  const SessionManager = createSessionManager(deps);
  const m = new SessionManager();
  m._broadcast = () => {};
  m._sendToSession = () => {};
  m._injectText = () => {};
  return { m, persistence };
}

const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

test('a labelled record mints a ticket-keyed proxy agent id; an unlabelled one keeps its name', () => {
  const persistence = mkPersistence();
  persistence.upsert({ name: 'team-hand-7', ephemeral: true, wireLabel: 'team.t7.hand' });

  const entry = persistence.get('team-hand-7');
  const labelFrom = (entry && entry.wireLabel) || 'team-hand-7';
  const id = resolveProxyAgentId({ name: labelFrom, fork: false, existing: entry, taken: new Set(), rand: () => 'deadbeef' });
  assert.strictEqual(id, 'clodex-team.t7.hand-deadbeef');

  // A seat with no label falls back to its name — every non-team session.
  const plain = mkPersistence([{ name: 'solo' }]).get('solo');
  const plainLabel = (plain && plain.wireLabel) || 'solo';
  assert.strictEqual(
    resolveProxyAgentId({ name: plainLabel, fork: false, existing: plain, taken: new Set(), rand: () => 'deadbeef' }),
    'clodex-solo-deadbeef');
});

// The test above models the lookup; it does NOT prove create() performs it, and
// on its own it passes against a tree where nothing was wired (it did, first
// run). The ordering contract lives in source: the label must be read from the
// record at the mint, and written to the record BEFORE the deferred create()
// that reads it. Both are one-line properties invisible to a unit test that
// cannot spawn a PTY, so they are pinned here the way create-mint-census.js
// pins its call sites — against the source.
test('create() mints from the record label, and both spawn paths seed it before create()', () => {
  // The contract now spans BOTH halves of the t380 split, and the two halves
  // are read separately rather than concatenated: create() and ALWAYS_PRESERVE
  // are core, the two spawn paths are ticket machinery. Concatenating would let
  // an anchor satisfy itself from the wrong file — including the seed-BEFORE-
  // create ordering in part 2, which is a position comparison and would then be
  // measuring an offset across a file boundary.
  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');
  const ticketSrc = fs.readFileSync(path.join(__dirname, '..', 'team-tickets.js'), 'utf8');

  // 1. The mint reads the label off the record rather than taking the raw name.
  assert.match(src, /const labelFrom = \(existingEntry && existingEntry\.wireLabel\) \|\| name;/,
    'create() must derive the proxy agent id from the record label');
  assert.match(src, /resolveProxyAgentId\(\{ name: labelFrom,/,
    'the minted id must come from labelFrom, not from name');

  // 2. Both team spawn paths seed wireLabel on the SYNCHRONOUS pre-create stub.
  // A seed placed after the deferred create() would label nothing at all.
  //
  // This is a SOURCE CENSUS, like create-mint-census.js: the regexes below are
  // deliberately literal and a reformat of those lines breaks them. That is the
  // point — the property is an ordering in the source that no runnable unit test
  // can observe without spawning a PTY. Re-anchor it on the moved code; do NOT
  // loosen the pattern until it passes, which retires the check silently.
  //
  // Two shapes, not one: t805 made the ticket seat's mint stamp its fields
  // UNCONDITIONALLY (`wireLabel: seatLabel || null`) while the reviewer's stays
  // conditional (`...(reviewLabel ? { wireLabel: reviewLabel } : {})`), so a
  // single pattern can no longer count both. Re-anchored on what each site now
  // writes, per the instruction above — not widened to `wireLabel:` bare, which
  // would also match this comment's neighbours and any future field.
  const seeds = (ticketSrc.match(/wireLabel: \w+ \}/g) || [])
    .concat(ticketSrc.match(/wireLabel: \w+ \|\| null,/g) || []);
  assert.strictEqual(seeds.length, 2,
    `expected exactly 2 wireLabel seeds (reviewer + ticket seat), found ${seeds.length}`);
  // ENTER: and none stayed behind in core, which would mean the move split a
  // spawn path in half rather than carrying it across.
  assert.strictEqual((src.match(/wireLabel: \w+( \}| \|\| null,)/g) || []).length, 0,
    'a wireLabel seed is still in session-manager.js — both spawn paths moved to team-tickets.js');

  for (const [label, seedRe, createRe] of [
    // t308 put `reviewTicket` on this same stub, between the two anchored lines.
    // Re-anchored THROUGH it rather than gap-matched: the property is that the
    // seed rides the reviewFor upsert specifically, and a `[\s\S]*?` bridge would
    // also accept a wireLabel seeded on some other nearby object.
    // t776 appended the loop's --add-dir argv to the reviewer's create() call,
    // re-anchored here on the new literal rather than gap-matched through it.
    ['reviewer', /reviewFor: session\.name,\n(?:\s*\/\/[^\n]*\n)*\s*\.\.\.\(reviewTicket \? \{ reviewTicket \} : \{\}\),\n\s*\.\.\.\(reviewLabel \?/, /name, type, cwd, \[\.\.\.shape\.extraArgs, \.\.\.addDirs\.flatMap\(\(d\) => \['--add-dir', d\]\)\], null, shape\.workspaceId,/],
    ['ticket seat', /name: seat\.name, ephemeral: true,\n\s*wireLabel: seatLabel \|\| null,\n\s*ticketId: ticket\.id,/, /seat\.name, shape\.type, seatCwd,/],
  ]) {
    const seedAt = ticketSrc.search(seedRe);
    const createAt = ticketSrc.search(createRe);
    // ENTER: both anchors were actually found. A -1 from either search would
    // make the ordering comparison below true for the wrong reason.
    assert.ok(seedAt > 0, `${label}: the wireLabel seed must be present`);
    assert.ok(createAt > 0, `${label}: the create() call must be present`);
    assert.ok(seedAt < createAt,
      `${label}: wireLabel must be seeded BEFORE create(), or the mint reads an unlabelled record`);
  }

  // 3. And it must survive an in-place restart. Seeded only at the mint, with
  // nothing to regrow it, a label dropped by kill()+create() sends the seat's
  // whole remaining spend to an unlabeled route while the ticket reads as free.
  // preserve-across-restart.test.js then covers the call sites by construction.
  assert.match(src, /const ALWAYS_PRESERVE = \[[^\]]*'wireLabel'/,
    'wireLabel must be in ALWAYS_PRESERVE, or every restart un-attributes the seat');

  // `ticketId` rides the identical contract and fails the identical way. Seeded
  // only at the mint stub above, dropped by a kill()+create(), nothing regrows
  // it — and _costSeatFor reads its ABSENCE as "this seat was not minted for
  // this ticket", so every restarted ticket seat would downgrade to
  // `seat-lifetime` and the exact rows would quietly become the minority.
  assert.match(src, /const ALWAYS_PRESERVE = \[[^\]]*'ticketId'/,
    'ticketId must be in ALWAYS_PRESERVE, or a restart makes every ticket seat read as standing');
});

// The taskDir shapes REAL tickets carry: relative and tilde-prefixed pointers
// dominate the live store, so the field arrives in whatever shape the writing
// agent used and is resolved, never trusted. A fixture passing an mkdtemp path
// (as this one first did) tests the shape that is LEAST like what tickets carry,
// and passes over a writer that mkdir -p's a literal `~` under the process cwd.
//
// The resolution target is derived the way the CODE derives it — same
// clodex-paths function, same injected registry root — rather than hardcoded: a
// literal here would pass while the code placed the artifact somewhere else
// entirely, which is the bug being fixed.
const { projectDirFor } = require('../clodex-paths');

// One temp HOME per test, so nothing touches the operator's ~/.clodex.
function mkHome() {
  const home = mkTmpRoot('clodex-home-');
  return { home, registryDir: path.join(home, '.clodex') };
}

const LEDGER = {
  version: 1,
  sessions: {
    's1': { cost: 3.5, requests: 40, turns: 9, refusals: 0, inputTokens: 500, outputTokens: 200, cacheReadTokens: 9500, cacheWriteTokens: 0 },
  },
};

for (const [shape, taskDirOf] of [
  ['tilde-prefixed', (proj, name, home) => path.join('~', path.relative(home, proj), 'tasks', name)],
  ['bare relative', (_proj, name) => `tasks/${name}`],
  ['a spec FILE, not a dir', (_proj, name) => `tasks/${name}/SPEC.md`],
]) {
  test(`closing a ticket writes COST.json into the RESOLVED task dir (${shape})`, async () => {
    const userData = mkTmpRoot('clodex-ud-');
    fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify(LEDGER));
    const repo = mkTmpRoot('clodex-repo-');
    const { home, registryDir } = mkHome();
    const taskName = `t293-fixture-${shape.replace(/[^a-z]+/gi, '-')}`;
    // Where the code must put it — under the projects root for this repo.
    const resolved = path.join(projectDirFor(registryDir, repo), 'tasks', taskName);

    const persistence = mkPersistence([{
      name: 'team-hand-7', sessionId: 's1', wireLabel: 'team.t7.hand',
      worktree: { path: '/tmp/wt-7', branch: 't7' },
    }]);
    const { m } = mkManager({
      persistence, userData, home, registryDir,
      gitWorktree: {
        listWorktrees: async () => ({ ok: true, repo, worktrees: [
          { path: repo, branch: 'master', isMain: true },
          { path: '/tmp/wt-7', branch: 't7' },
        ] }),
        commitsOnBranch: async () => ({ ok: true, count: 4, base: 'ba5e' }),
      },
    });
    // The seat is name-assigned here, so _ticketAssigneeSeat's role lookup is not
    // in play; the role case has its own test below.
    m._teamLiveSeatNames = () => ['team-hand-7'];

    m._writeTicketCost({ name: 'team', root: repo }, {
      id: 't7', role: 'hand', assignee: 'team-hand-7', state: 'done',
      taskDir: taskDirOf(projectDirFor(registryDir, repo), taskName, home),
      openedAt: 1000, closedAt: 61000,
      worktree: { path: '/tmp/wt-7', branch: 't7', baseSha: 'ba5e' },
    });
    await settle();

    const written = path.join(resolved, 'COST.json');
    // ENTER: the artifact landed at the RESOLVED path. Everything below reads
    // that file, so a write that went somewhere else (a literal `~` tree under
    // cwd — the actual bug) would fail here rather than silently.
    assert.ok(fs.existsSync(written), `COST.json must exist at ${written}`);
    const rec = JSON.parse(fs.readFileSync(written, 'utf8'));
    // Read end-to-end through the real ledger file rather than from a stub: a
    // broken read degrades to zeros, which a shape-only assertion accepts.
    assert.strictEqual(rec.ticket, 't7');
    assert.strictEqual(rec.wireLabel, 'team.t7.hand');
    assert.strictEqual(rec.usd, 3.5);
    assert.strictEqual(rec.wallMs, 60000);
    assert.deepStrictEqual(rec.tokens, {
      input: 500, output: 200, cacheRead: 9500, cacheWrite: 0, cachedFraction: 0.95,
    });
    assert.deepStrictEqual(rec.waste, {
      worktreeMinted: true, commits: 4, zeroCommit: false, commitsBase: 'ba5e',
      orphanedCheckouts: 0, unclaimedNonMain: 0, claimedByArchived: 0,
    });

    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
}

// A ticket assigned to a ROLE keeps `assignee: 'hand'`, and nothing is stored
// under a role name — only the worktree-seat path re-pins the assignee to a
// seat. The obvious resolution, scanning live seats for one holding the role,
// returns whichever seat the sessions map yields FIRST: on a team with three
// live hands (the normal case, not an edge) that is a coin flip, and the
// artifact stamped it `seatResolved: true`. A guessed seat is strictly worse
// than no seat — it publishes a foreign lifetime ledger, a foreign wireLabel,
// and through the record's own `worktree` a foreign BRANCH's commit count, none
// of which anything downstream can tell from a measurement.
//
// So the resolution is ordered and NARROW, and the mode is recorded:
//   'seat'        — assignee names a persistence record. Exact.
//   'role-closer' — assignee is a role and the closer holds that role.
//   'unknown'     — everything else. No guessed seat, null ledger.
const ROLE_LEDGER = {
  version: 1,
  sessions: {
    'sess-hand-1': { cost: 11, requests: 1, turns: 1, refusals: 0, inputTokens: 11, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
    'sess-hand-2': { cost: 22, requests: 2, turns: 2, refusals: 0, inputTokens: 22, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
    'sess-lead': { cost: 9999, requests: 9, turns: 9, refusals: 0, inputTokens: 99, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 0 },
  },
};

// Three live hands and a lead, which is what this repo's own team looks like.
const ROLE_SEATS = [
  { name: 'team-hand-1', sessionId: 'sess-hand-1', wireLabel: 'team.t99.hand' },
  { name: 'team-hand-2', sessionId: 'sess-hand-2', wireLabel: 'team.t50.hand' },
  { name: 'team-hand-3' },
  { name: 'team-lead', sessionId: 'sess-lead' },
];

function mkRoleRig(seats = ROLE_SEATS, gitWorktree = undefined) {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify(ROLE_LEDGER));
  const repo = mkTmpRoot('clodex-repo-');
  const { home, registryDir } = mkHome();
  const persistence = mkPersistence(seats);
  const { m } = mkManager({ persistence, userData, home, registryDir, gitWorktree });
  m._teamLiveSeatNames = () => seats.map((s) => s.name);
  return {
    m,
    team: { name: 'team', root: repo, lead: 'team-lead', roles: { lead: {}, hand: {} } },
    // What `_spawnTicketSeat` writes on its synchronous pre-create stub, and the
    // whole of what makes a seat this ticket's: `ephemeral` plus the id it was
    // minted for. A fixture seat without it is a STANDING seat, which is the
    // other half of the distinction and why this is opt-in per test rather than
    // baked into ROLE_SEATS — one record cannot have been minted for two ids.
    mint: (name, ticketId) => persistence.upsert({ name, ephemeral: true, ticketId }),
    persistence,
    read: (taskName) => JSON.parse(fs.readFileSync(
      path.join(projectDirFor(registryDir, repo), 'tasks', taskName, 'COST.json'), 'utf8')),
    cleanup: () => { for (const d of [userData, repo, home]) fs.rmSync(d, { recursive: true, force: true }); },
  };
}

// `sumSessions` sums a SEAT's whole history, which is the TICKET's cost only
// when the seat was minted for it and torn down with it. The corpus caught the
// other case: one row billed a standing seat's entire life to a single ticket —
// $594.98 across 28.7 wall minutes, which no tier can produce — and stamped it
// `attribution: 'seat'`, the value the taxonomy documents as EXACT. The least
// accurate row in the corpus was labelled the most confident.
//
// The distinction, not the new string: an assertion that `seat-lifetime` merely
// appears somewhere passes just as well on a change that labels EVERY row
// shared, which measures nothing. So both arms are pinned here, and the standing
// arm is billed TWICE — the identical usd under two different ticket ids is the
// direct evidence that the window being summed is the seat's life and not either
// ticket's.
test('a standing seat is not exact for either of two tickets; a minted one still is', async (t) => {
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());

  // ARM 1 — minted for THIS ticket. Still exact, still measured.
  rig.mint('team-hand-1', 't40');
  rig.m._writeTicketCost(rig.team, {
    id: 't40', role: 'hand', assignee: 'team-hand-1', state: 'done', closedBy: 'team-hand-1',
    taskDir: 'tasks/minted-seat', openedAt: 1, closedAt: 2,
  });
  await settle();
  const minted = rig.read('minted-seat');
  assert.deepStrictEqual(
    [minted.sessions.attribution, minted.sessions.seatResolved, minted.seat, minted.usd],
    ['seat', true, 'team-hand-1', 11],
    'a seat minted for this ticket and torn down with it is exactly what `seat` means');

  // ARM 2 — `team-hand-2` is never minted, so it is a standing seat. Two
  // tickets, one seat, one ledger.
  for (const [id, taskName] of [['t41', 'standing-first'], ['t42', 'standing-second']]) {
    rig.m._writeTicketCost(rig.team, {
      id, role: 'hand', assignee: 'team-hand-2', state: 'done', closedBy: 'team-hand-2',
      taskDir: `tasks/${taskName}`, openedAt: 1, closedAt: 2,
    });
    await settle();
  }
  const first = rig.read('standing-first');
  const second = rig.read('standing-second');
  for (const [rec, id] of [[first, 't41'], [second, 't42']]) {
    assert.strictEqual(rec.ticket, id);   // ENTER: the artifact landed at all
    assert.strictEqual(rec.sessions.attribution, 'seat-lifetime',
      `${id} summed a seat that outlives it — that is an upper bound, not this ticket's cost`);
    assert.notStrictEqual(rec.sessions.attribution, 'seat',
      `${id} must never claim the value consumers are told is exact`);
  }
  // And NOT unknown: the seat resolved and its ledger is real. Collapsing it into
  // the no-ledger bucket would hide one large number inside a pile of small
  // missing ones, which is the same two-numbers-as-one error the label fixes.
  assert.deepStrictEqual(
    [first.sessions.seatResolved, first.seat, first.usd],
    [true, 'team-hand-2', 22],
    'a standing seat is measured and named — only its window is wrong');

  // THE PROOF: the same dollars under both ids. A per-ticket number cannot be
  // equal across two tickets by construction; a lifetime sum must be.
  assert.strictEqual(first.usd, second.usd,
    'one ledger billed twice in full is exactly the pollution the label declares');
});

// The other resolution sums the same wrong window. `role-closer` is already the
// weaker inference, so a standing closer is weak AND polluted, and the label has
// to say the part that survives summing — not how the seat was found, but that
// the number is an upper bound. The trade is deliberate: this row loses the
// closer detail. Nothing in the corpus reads it (`role-closer` has zero rows),
// and a consumer that averaged it with the exact rows would be the failure.
test('a role ticket closed by a STANDING role-holder is an upper bound too', async (t) => {
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't43', role: 'hand', assignee: 'hand', state: 'done', closedBy: 'team-hand-2',
    taskDir: 'tasks/role-closer-standing', openedAt: 1, closedAt: 2,
  });
  await settle();
  const standing = rig.read('role-closer-standing');
  assert.deepStrictEqual(
    [standing.sessions.attribution, standing.seat, standing.usd],
    ['seat-lifetime', 'team-hand-2', 22],
    "a closer that outlives the ticket sums its own life, however it was found");

  // The CONTROL: minted for this ticket, the inference is unchanged. Without it
  // the assertion above passes on a tree that labels every role-closer row.
  rig.mint('team-hand-2', 't44');
  rig.m._writeTicketCost(rig.team, {
    id: 't44', role: 'hand', assignee: 'hand', state: 'done', closedBy: 'team-hand-2',
    taskDir: 'tasks/role-closer-minted', openedAt: 1, closedAt: 2,
  });
  await settle();
  assert.strictEqual(rig.read('role-closer-minted').sessions.attribution, 'role-closer',
    'a minted closer keeps the inference it earned');
});

// Both tests above stamp the mint by hand, so both pass against a tree where
// `_spawnTicketSeat` writes no `ticketId` at all — every real ticket would then
// resolve `seat-lifetime` and the exact case would exist only in fixtures. The
// two halves have to meet: the REAL mint writes the record, and the REAL
// resolver reads that record back.
//
// Driven through `_spawnTicketSeat` itself rather than asserted against its
// source. `mode: 'spawn'` is what makes that affordable — the tree acquisition
// and every git call sit behind the setImmediate that mode skips, while the
// stub this asserts on is written SYNCHRONOUSLY before it, for the reason the
// mint states: two dispatches in one lead turn must see each other's names.
test('the real mint writes what the real resolver reads back as exact', async (t) => {
  const rig = mkRoleRig([]);
  t.after(() => rig.cleanup());
  rig.m.create = async () => ({ ok: true });
  const ticket = {
    id: 't46', role: 'hand', assignee: 'team-hand-46', state: 'done',
    closedBy: 'team-hand-46', taskDir: 'tasks/mint-to-record',
    openedAt: 1, closedAt: 2,
  };
  rig.m._spawnTicketSeat(
    { name: 'team-lead' }, rig.team, ticket, 'hand',
    { name: 'team-hand-46', branch: 't46-x' }, 'spawn',
  );

  // ENTER: the mint wrote a record at all, and stamped it for THIS ticket.
  // Asserted here as well as through the artifact because the two failures read
  // identically downstream — a resolver that stopped checking and a mint that
  // stopped stamping both surface as one changed string.
  const minted = rig.persistence.get('team-hand-46');
  assert.ok(minted, 'the mint must write its stub synchronously, before any await');
  assert.deepStrictEqual([minted.ephemeral, minted.ticketId], [true, 't46'],
    'the stub carries the two facts that make this seat THIS ticket\'s');

  // What create() adds once the CLI is up. Without it the ledger is empty and
  // the row below would be a real but uninteresting zero.
  rig.persistence.upsert({ name: 'team-hand-46', sessionId: 'sess-hand-1' });

  rig.m._writeTicketCost(rig.team, ticket);
  await settle();
  const rec = rig.read('mint-to-record');
  assert.deepStrictEqual(
    [rec.sessions.attribution, rec.seat, rec.usd],
    ['seat', 'team-hand-46', 11],
    'a seat the loop minted for this ticket, read back by the resolver, is the exact case');
});

// The record's worktree fallback is gated on `attribution === 'seat'`, whose
// meaning this change narrowed — so the gate narrowed with it, and that is the
// intended direction. A standing seat's `worktree:` is whatever it happens to
// hold now; taking it would report `worktreeMinted: true` and a commit count
// from an unrelated branch under a ticket that never had a tree.
test('a standing seat lends no worktree to a ticket that had none', async (t) => {
  const seats = ROLE_SEATS.map((s) => (s.name === 'team-hand-1'
    ? { ...s, worktree: { path: '/tmp/wt-personal', branch: 'personal', baseSha: 'dead' } } : s));
  const rig = mkRoleRig(seats, {
    listWorktrees: async () => ({ ok: true, repo: '/proj', worktrees: [] }),
    commitsOnBranch: async () => ({ ok: true, count: 9, base: 'dead' }),
  });
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't45', role: 'hand', assignee: 'team-hand-1', state: 'done', closedBy: 'team-hand-1',
    taskDir: 'tasks/standing-tree', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('standing-tree');
  // ENTER: the seat DID resolve, so the absence below is about the gate and not
  // about a record that was never read.
  assert.deepStrictEqual([rec.sessions.attribution, rec.seat], ['seat-lifetime', 'team-hand-1']);
  assert.deepStrictEqual(
    [rec.waste.worktreeMinted, rec.waste.commits, rec.waste.commitsBase],
    [false, null, null],
    "a standing seat's own checkout is not this ticket's waste");
});

test('a role ticket does not bill whichever seat holds the role first', async (t) => {
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't20', role: 'hand', assignee: 'hand', state: 'done',
    taskDir: 'tasks/role-many-seats', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('role-many-seats');
  // ENTER: the artifact was written at all. Every assertion below is an
  // absence, and all of them are vacuously true of a file that never landed.
  assert.strictEqual(rec.ticket, 't20');
  assert.deepStrictEqual(
    [rec.sessions.attribution, rec.sessions.seatResolved, rec.seat, rec.wireLabel, rec.usd],
    ['unknown', false, null, null, null],
    'three live hands is a coin flip: name no seat and measure nothing');
});

test('the lead\'s lifetime ledger never lands on a ticket — under EITHER role', async (t) => {
  // The rejected fix was "prefer ticket.closedBy". `_taskCancel` is lead-only,
  // and the lead can also close a `task done` on behalf of a seat that no longer
  // can — so closedBy is frequently the lead, whose record is the largest ledger
  // in the system. Taking it verbatim swaps a hand's spend for the lead's whole
  // life. closedBy counts only when the closer HOLDS the ticket's role.
  //
  // Both assignee shapes, because the role-closer guard alone does NOT cover the
  // second: `matchSeatRole(team, team.lead)` returns 'lead' unconditionally, so a
  // ticket assigned to the `lead` ROLE and closed by the lead satisfies the guard
  // exactly and publishes the whole lifetime. The title used to claim this while
  // only exercising `assignee: 'hand'`.
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  for (const [id, assignee, taskName] of [
    ['t21', 'hand', 'role-closed-by-lead'],
    ['t26', 'lead', 'lead-role-closed-by-lead'],
  ]) {
    rig.m._writeTicketCost(rig.team, {
      id, role: assignee, assignee, state: 'done', closedBy: 'team-lead',
      taskDir: `tasks/${taskName}`, openedAt: 1, closedAt: 2,
    });
    await settle();
    const rec = rig.read(taskName);
    assert.strictEqual(rec.ticket, id);   // ENTER, as above
    assert.deepStrictEqual([rec.sessions.attribution, rec.seat, rec.usd], ['unknown', null, null],
      `assignee '${assignee}' closed by the lead must not resolve`);
    assert.notStrictEqual(rec.usd, 9999, "the lead's lifetime ledger is not this ticket's cost");
  }
});

test('a closer who is not the seat the ticket was DELIVERED to resolves to nothing', async (t) => {
  // Any role-holder may close any ticket of that role, so hand-3 closing hand-1's
  // ticket otherwise stamps hand-3's ledger `seatResolved: true`. `deliveredTo`
  // is used as a FALSIFIER only: present and disagreeing, it kills the
  // inference; absent, it says nothing either way. The field is a late addition
  // that most closed tickets predate, so treating its absence as evidence would
  // unknown-out the ones that carry the most history.
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't27', role: 'hand', assignee: 'hand', state: 'done', closedBy: 'team-hand-2',
    deliveredTo: { seat: 'team-hand-1', incarnation: 3, at: 5 },
    taskDir: 'tasks/closer-not-delivered', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('closer-not-delivered');
  assert.strictEqual(rec.ticket, 't27');   // ENTER, as above
  assert.deepStrictEqual([rec.sessions.attribution, rec.seat, rec.usd], ['unknown', null, null],
    'hand-2 closed a ticket delivered to hand-1 — that is not evidence of who spent');

  // Agreeing, it is the same inference as before: still role-closer, not better.
  rig.mint('team-hand-2', 't28');
  rig.m._writeTicketCost(rig.team, {
    id: 't28', role: 'hand', assignee: 'hand', state: 'done', closedBy: 'team-hand-2',
    deliveredTo: { seat: 'team-hand-2', incarnation: 1, at: 5 },
    taskDir: 'tasks/closer-is-delivered', openedAt: 1, closedAt: 2,
  });
  await settle();
  const agree = rig.read('closer-is-delivered');
  assert.deepStrictEqual([agree.sessions.attribution, agree.seat, agree.usd],
    ['role-closer', 'team-hand-2', 22], 'a corroborating deliveredTo must not block the inference');
});

// t295 made `assignee` a delivery-time PIN, which is exact evidence only while it
// names the seat that worked. A pinned seat that dies degrades the ticket back to
// its role, and a sibling holding that role may then close it — so the pin names
// one seat while another did the work. The seat branch has no `deliveredTo`
// falsifier, so this is the guard that keeps a dead seat's ledger off a
// sibling's ticket.
test('a pinned seat that did not close, and a sibling of its role that did, resolve to nothing', async (t) => {
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't29', role: 'hand', assignee: 'team-hand-1', state: 'done', closedBy: 'team-hand-2',
    taskDir: 'tasks/pin-inherited', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('pin-inherited');
  assert.strictEqual(rec.ticket, 't29');   // ENTER, as above
  assert.deepStrictEqual([rec.sessions.attribution, rec.seat, rec.usd], ['unknown', null, null],
    'hand-1 holds the pin but hand-2 closed it — billing the pin publishes a dead seat\'s ledger under another\'s work');
  assert.notStrictEqual(rec.usd, 11, "the pinned seat's ledger is not this ticket's cost");

  // The CONTROL: the pinned seat closing its OWN ticket is still exact. Without
  // it the assertion above is satisfied by a tree that resolves nothing at all.
  rig.mint('team-hand-1', 't30');
  rig.m._writeTicketCost(rig.team, {
    id: 't30', role: 'hand', assignee: 'team-hand-1', state: 'done', closedBy: 'team-hand-1',
    taskDir: 'tasks/pin-own', openedAt: 1, closedAt: 2,
  });
  await settle();
  const own = rig.read('pin-own');
  assert.deepStrictEqual([own.sessions.attribution, own.seat, own.usd], ['seat', 'team-hand-1', 11],
    'the seat that holds the pin and closed it is exactly attributable');
});

// The closer test above cannot see this one: closing on a seat's behalf is the
// LEAD's dominant habit, and a lead closer short-circuits it. Replay hands a
// degraded ticket to a sibling and stamps `deliveredTo` WITHOUT re-pinning, so
// the record can name a dead seat while another did the work — and the lead then
// closes it. Without the falsifier that publishes the dead seat's lifetime ledger
// and wireLabel with `seatResolved: true`.
test('a pin contradicted by deliveredTo resolves to nothing, even when the LEAD closes', async (t) => {
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't31', role: 'hand', assignee: 'team-hand-1', state: 'done', closedBy: 'team-lead',
    deliveredTo: { seat: 'team-hand-2', incarnation: 1, at: 5 },
    taskDir: 'tasks/pin-vs-delivered', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('pin-vs-delivered');
  assert.strictEqual(rec.ticket, 't31');   // ENTER, as above
  assert.deepStrictEqual([rec.sessions.attribution, rec.seat, rec.usd], ['unknown', null, null],
    'the spec went to hand-2 while the pin says hand-1 — the pin is not evidence of who spent');
  assert.notStrictEqual(rec.usd, 11, "the pinned seat's ledger is not this ticket's cost");

  // The CONTROL: a CORROBORATING deliveredTo must not block an exact pin, or the
  // falsifier would unknown-out every replayed ticket that was never inherited.
  rig.mint('team-hand-1', 't32');
  rig.m._writeTicketCost(rig.team, {
    id: 't32', role: 'hand', assignee: 'team-hand-1', state: 'done', closedBy: 'team-lead',
    deliveredTo: { seat: 'team-hand-1', incarnation: 1, at: 5 },
    taskDir: 'tasks/pin-agrees', openedAt: 1, closedAt: 2,
  });
  await settle();
  const agree = rig.read('pin-agrees');
  assert.deepStrictEqual([agree.sessions.attribution, agree.seat, agree.usd], ['seat', 'team-hand-1', 11],
    'an agreeing deliveredTo leaves the exact pin exact');
});

test('a role ticket inherits no worktree from a seat that is working another ticket', async (t) => {
  // The worktree is gated INDEPENDENTLY of the ledger: it comes from the
  // persistence record, so a guessed seat mid-way through some other ticket
  // reports worktreeMinted:true and a commit count taken on that other branch.
  // A role ticket that never had a tree must read exactly as it did before this
  // change — not minted.
  const seats = ROLE_SEATS.map((s) => (s.name === 'team-hand-1'
    ? { ...s, worktree: { path: '/tmp/wt-t99', branch: 't99', baseSha: 'ba5e' } } : s));
  const rig = mkRoleRig(seats, {
    listWorktrees: async () => ({ ok: true, repo: '/proj', worktrees: [] }),
    commitsOnBranch: async () => ({ ok: true, count: 7, base: 'ba5e' }),
  });
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't22', role: 'hand', assignee: 'hand', state: 'done',
    taskDir: 'tasks/role-foreign-tree', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('role-foreign-tree');
  assert.strictEqual(rec.ticket, 't22');   // ENTER, as above
  assert.deepStrictEqual(
    [rec.waste.worktreeMinted, rec.waste.commits, rec.waste.zeroCommit, rec.waste.commitsBase],
    [false, null, null, null],
    "another ticket's checkout is not this ticket's waste");
});

test("a ticket's own worktree wins over the record's, even for an exact seat", async (t) => {
  // The `attribution === 'seat'` gate now admits only a seat MINTED for this
  // ticket, which closes the standing-seat half of this hazard outright (its own
  // test does that one). What survives, and what this pins, is that even there
  // the ticket's tree is preferred: `worktree` is in ALWAYS_PRESERVE, so a
  // restart carries the record's pointer forward and it can be stale while the
  // ticket's is right by construction. Taking the record's would report a commit
  // count from the wrong branch under a `seat`-labelled, exactly-billed row —
  // the most trusted rows carrying the wrong waste number.
  const seats = ROLE_SEATS.map((s) => (s.name === 'team-hand-1'
    ? { ...s, worktree: { path: '/tmp/wt-personal', branch: 'personal', baseSha: 'dead' } } : s));
  const rig = mkRoleRig(seats, {
    listWorktrees: async () => ({ ok: true, repo: '/proj', worktrees: [] }),
    commitsOnBranch: async (_cwd, branch, base) => ({ ok: true, count: branch === 't29' ? 3 : 99, base: base || 'none' }),
  });
  t.after(() => rig.cleanup());
  rig.mint('team-hand-1', 't29');
  rig.m._writeTicketCost(rig.team, {
    id: 't29', role: 'hand', assignee: 'team-hand-1', state: 'done',
    worktree: { path: '/tmp/wt-t29', branch: 't29', baseSha: 'ba5e' },
    taskDir: 'tasks/ticket-tree-wins', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('ticket-tree-wins');
  // ENTER: the seat DID resolve exactly — otherwise the worktree precedence
  // below is never reached and the assertion passes for the wrong reason.
  assert.deepStrictEqual([rec.sessions.attribution, rec.seat], ['seat', 'team-hand-1']);
  assert.deepStrictEqual([rec.waste.worktreeMinted, rec.waste.commits, rec.waste.commitsBase],
    [true, 3, 'ba5e'], "the ticket's own branch is what its waste is measured on");
});

test('an exact-pinned seat whose record is gone keeps its NAME, with a null ledger', async (t) => {
  // A seat archived or deleted after the ticket closed leaves no persistence
  // entry. The ledger is genuinely unknown, but the NAME is still the only join
  // key back to that seat's other artifacts — dropping it makes the row
  // unlinkable as well as unmeasured, which is a second loss for no gain.
  // `attribution: 'unknown'` + `seatResolved: false` already carry the no-ledger
  // fact, so the name costs nothing.
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.m._writeTicketCost(rig.team, {
    id: 't30', role: 'hand', assignee: 'team-hand-gone', state: 'done',
    taskDir: 'tasks/pinned-seat-gone', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('pinned-seat-gone');
  assert.strictEqual(rec.ticket, 't30');   // ENTER, as above
  assert.deepStrictEqual(
    [rec.seat, rec.sessions.attribution, rec.sessions.seatResolved, rec.usd, rec.tokens.input],
    ['team-hand-gone', 'unknown', false, null, null],
    'the name survives; only the measurement is missing');
});

test('a role ticket closed by a seat holding that role bills THAT seat', async (t) => {
  // The one case where closedBy is evidence: the closer holds the ticket's role,
  // so it is a hand reporting its own work. `team-hand-1` is live first, so a
  // first-live-seat scan would answer 11 here.
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.mint('team-hand-2', 't23');
  rig.m._writeTicketCost(rig.team, {
    id: 't23', role: 'hand', assignee: 'hand', state: 'done', closedBy: 'team-hand-2',
    taskDir: 'tasks/role-closer', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('role-closer');
  assert.deepStrictEqual(
    [rec.sessions.attribution, rec.sessions.seatResolved, rec.seat, rec.wireLabel, rec.usd],
    ['role-closer', true, 'team-hand-2', 'team.t50.hand', 22]);
});

test('a seat-pinned ticket is billed exactly, and an unstaffed role measures nothing', async (t) => {
  // The exact case — the worktree flow re-pinned `assignee` to a seat name.
  // Also the control for the tests above: they assert absences, and a resolver
  // that resolved NOTHING would satisfy all of them.
  const rig = mkRoleRig();
  t.after(() => rig.cleanup());
  rig.mint('team-hand-1', 't24');
  rig.m._writeTicketCost(rig.team, {
    id: 't24', role: 'hand', assignee: 'team-hand-1', state: 'done', closedBy: 'team-lead',
    taskDir: 'tasks/seat-pinned', openedAt: 1, closedAt: 2,
  });
  await settle();
  const rec = rig.read('seat-pinned');
  assert.deepStrictEqual(
    [rec.sessions.attribution, rec.sessions.seatResolved, rec.seat, rec.usd],
    ['seat', true, 'team-hand-1', 11],
    'a pinned seat is exact, and closedBy does not override it');

  // Nobody live in the role and no closer: unknown, not zero.
  const bare = mkRoleRig([]);
  t.after(() => bare.cleanup());
  bare.m._writeTicketCost(bare.team, {
    id: 't25', role: 'hand', assignee: 'hand', state: 'done',
    taskDir: 'tasks/role-unstaffed', openedAt: 1, closedAt: 2,
  });
  await settle();
  const miss = bare.read('role-unstaffed');
  assert.strictEqual(miss.sessions.seatResolved, false);
  assert.strictEqual(miss.usd, null, 'a seat that could not be found spent an UNKNOWN amount');
  assert.strictEqual(miss.tokens.input, null);

});

test('a taskDir that escapes the projects root writes nothing at all', async () => {
  const userData = mkTmpRoot('clodex-ud-');
  const repo = mkTmpRoot('clodex-repo-');
  const escapeTarget = mkTmpRoot('clodex-outside-');
  const { home, registryDir } = mkHome();
  const { m } = mkManager({ persistence: mkPersistence(), userData, home, registryDir });
  m._teamLiveSeatNames = () => [];
  // taskDir is agent-written spec text and this is the first path derived from
  // it that Clodex WRITES to; a `..` walk must produce no file anywhere.
  m._writeTicketCost({ name: 'team', root: repo }, {
    id: 't12', assignee: 'x', state: 'done',
    taskDir: path.join('tasks', path.relative(path.join(projectDirFor(registryDir, repo), 'tasks'), escapeTarget)),
  });
  await settle();
  assert.deepStrictEqual(fs.readdirSync(escapeTarget), [], 'nothing may be written outside the projects root');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(escapeTarget, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

test('a ticket with no taskDir writes under tasks/<id>, and a broken ledger still records waste', async () => {
  const userData = mkTmpRoot('clodex-ud-');
  const repo = mkTmpRoot('clodex-repo-');
  const { home, registryDir } = mkHome();
  const projDir = projectDirFor(registryDir, repo);
  // No wire-totals.json at all: the read fails and the rollup must degrade to
  // its waste half rather than skipping the artifact. The zero-commit case is
  // exactly the one the counter grades, so losing it here would hide it.
  const persistence = mkPersistence([{ name: 's', sessionId: 'gone', worktree: { path: '/tmp/wt-9', branch: 't9' } }]);
  const { m } = mkManager({
    persistence, userData, home, registryDir,
    gitWorktree: {
      listWorktrees: async () => ({ ok: false, worktrees: [] }),
      commitsOnBranch: async () => ({ ok: true, count: 0, base: 'ba5e' }),
    },
  });
  m._teamLiveSeatNames = () => ['s'];

  m._writeTicketCost({ name: 'team', root: repo }, { id: 't8', assignee: 's', state: 'done' });
  await settle();
  assert.ok(fs.existsSync(path.join(projDir, 'tasks', 't8', 'COST.json')), 'no taskDir ⇒ the tasks/<id> fallback');

  m._writeTicketCost({ name: 'team', root: repo }, {
    id: 't9', role: 'hand', assignee: 's', state: 'done', taskDir: 'tasks/broken-ledger',
    openedAt: 1, closedAt: 2, worktree: { path: '/tmp/wt-9', branch: 't9' },
  });
  await settle();
  const rec = JSON.parse(fs.readFileSync(path.join(projDir, 'tasks', 'broken-ledger', 'COST.json'), 'utf8'));
  assert.strictEqual(rec.usd, 0, 'the seat DID resolve — an empty ledger for a known seat is a real zero');
  assert.strictEqual(rec.tokens.cachedFraction, null, 'no ledger is "no data", never a cached fraction of 0');
  assert.strictEqual(rec.waste.zeroCommit, true, 'the t290 case must survive a missing ledger');
  assert.strictEqual(rec.waste.orphanedCheckouts, null, 'a failed sweep is unknown, not zero');
  assert.strictEqual(rec.waste.unclaimedNonMain, null, 'and the slot is present, so the schema does not vary');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

// t805 rider: a seat NAME re-minted over a surviving record must not inherit the
// PREVIOUS ticket's identity from it.
//
// `upsert` spread-merges (stores.js), and the persistence double above mirrors
// that exactly — so a record CAN survive its seat, under archive, under a retire
// that did not discard, or across any restart that did not remove it, and the
// ticket loop reuses seat names freely. A field the mint leaves to a conditional
// takes the stale value, and `_costSeatFor` reads `ticketId === ticket.id` as its
// whole definition of "minted for this ticket".
//
// HONEST SCOPE, because this pin cannot go red against the pre-t805 mint and
// should not be read as though it had: `ticketId` and `ephemeral` were already
// written unconditionally there, and the one conditional field, `wireLabel`, is
// null only when the team name, the ticket id AND the role all sanitize to empty
// (team-cost wireLabelFor) — not reachable through ROLE_RE and a real ticket id.
// So this is a REGRESSION guard on a shape, not the proof of a fixed defect. The
// pin that does bite on the mint's shape is the source census above, which reds
// on the conditional spread.
//
// Driven through the REAL _spawnTicketSeat rather than a rebuilt object literal:
// the mint is synchronous and lands before the spawn machinery beyond it fails on
// stub deps, so a mint that stopped writing these fields entirely fails here.
test('a re-minted seat name reads the NEW ticket, never the record it merged over', async () => {
  const persistence = mkPersistence([{
    // The survivor: minted for t1, still carrying t1's identity and label.
    name: 'team-hand-1', ephemeral: true, ticketId: 't1',
    wireLabel: 'team.t1.hand', sessionId: 'old-session',
  }]);
  const { m } = mkManager({ persistence });

  // ENTER: the stale record really is there and really does name t1, or the
  // assertions below hold over a record the mint simply created fresh.
  assert.strictEqual(persistence.get('team-hand-1').ticketId, 't1');

  try {
    m._spawnTicketSeat(
      'lead', { name: 'team', root: '/tmp/nope', roles: { hand: {} } },
      { id: 't2', role: 'hand', assignee: 'hand' }, 'hand', { name: 'team-hand-1' },
    );
  } catch { /* the spawn beyond the mint needs a PTY; the mint already landed */ }

  const rec = persistence.get('team-hand-1');
  assert.strictEqual(rec.ticketId, 't2',
    'the mint must OVERWRITE ticketId — inheriting t1 bills t2\'s work to t1 as an exact figure');
  assert.strictEqual(rec.ephemeral, true,
    'and re-assert ephemeral, which decides whether the seat is torn down with its ticket');
  assert.strictEqual(rec.wireLabel, 'team.t2.hand',
    'and re-label the wire, or the proxy keeps billing t2\'s requests to t1\'s route');
});

// ── the team ledger: cost.jsonl, written by the same call sites ─────────────
//
// team-cost.test.js pins the ROW SHAPES and the rollup; nothing there can tell
// whether a row is ever written. What breaks here is the plumbing: an append
// that never fires, one that fires into the wrong directory, and — for a
// standing seat — one that fires AFTER the record it reads has been dropped.

function mkLedgerManager(overrides = {}) {
  const teamsDir = overrides.teamsDir;
  const team = { name: 'team', root: overrides.repo || '/proj', roles: { hand: {}, lead: {} }, lead: 'team-lead' };
  const { m, persistence } = mkManager({
    ...overrides,
    deps: {
      teamsDir,
      resolveTeam: () => team,
      ...(overrides.deps || {}),
    },
  });
  return { m, persistence, team, teamsDir };
}

const readLedger = (teamsDir) => {
  const file = path.join(teamsDir, 'team', 'cost.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
};

test('closing a ticket appends a ticket row to the TEAM ledger beside COST.json', async () => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify(LEDGER));
  const repo = mkTmpRoot('clodex-repo-');
  const { home, registryDir } = mkHome();
  const teamsDir = mkTmpRoot('clodex-teams-');
  const taskName = 't7-ledger';

  const persistence = mkPersistence([{
    name: 'team-hand-7', sessionId: 's1', wireLabel: 'team.t7.hand',
    ephemeral: true, ticketId: 't7',
  }]);
  const { m } = mkLedgerManager({ persistence, userData, home, registryDir, repo, teamsDir });
  m._teamLiveSeatNames = () => ['team-hand-7'];

  m._writeTicketCost({ name: 'team', root: repo }, {
    id: 't7', role: 'hand', assignee: 'team-hand-7', state: 'done',
    taskDir: `tasks/${taskName}`, openedAt: 1000, closedAt: 61000,
  });
  await settle();

  const rows = readLedger(teamsDir);
  assert.strictEqual(rows.length, 1, `exactly one row per close\n--- got ---\n${JSON.stringify(rows)}`);
  assert.deepStrictEqual(
    [rows[0].kind, rows[0].ticket, rows[0].role, rows[0].seat, rows[0].attribution, rows[0].usd],
    ['ticket', 't7', 'hand', 'team-hand-7', 'seat', 3.5],
    'the row carries t478\'s attribution VERBATIM — a rollup decides what to sum from it');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(teamsDir, { recursive: true, force: true });
});

test('a standing seat books its spend at a boundary, and books the DELTA next time', () => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify({
    version: 1,
    sessions: { 's1': { cost: 4, requests: 10, turns: 2, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  }));
  const teamsDir = mkTmpRoot('clodex-teams-');

  // No ticketId and no reviewFor: a standing seat, which is the whole condition.
  const persistence = mkPersistence([{ name: 'team-lead', sessionId: 's1', sessionIds: ['s1'] }]);
  const { m } = mkLedgerManager({ persistence, userData, teamsDir });

  const first = m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: 's1' }, 'clear');
  assert.strictEqual(first.ok, true, `the first boundary must book: ${first.error}`);
  const rows = readLedger(teamsDir);
  assert.deepStrictEqual([rows.length, rows[0].kind, rows[0].seat, rows[0].boundary, rows[0].usd, rows[0].from, rows[0].to],
    [1, 'seat', 'team-lead', 'clear', 4, 0, 4]);

  // The SECOND boundary with nothing spent in between books nothing at all —
  // otherwise every exit, clear and compact of an idle seat writes a $0 row.
  const second = m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: 's1' }, 'exit');
  assert.strictEqual(second.ok, false);
  assert.strictEqual(readLedger(teamsDir).length, 1, 'no second row for a seat that spent nothing');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(teamsDir, { recursive: true, force: true });
});

test('an unreadable seat cursor books nothing rather than the whole lifetime again', () => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify({
    version: 1,
    sessions: { 's1': { cost: 4, requests: 10, turns: 2, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  }));
  const teamsDir = mkTmpRoot('clodex-teams-');
  const persistence = mkPersistence([{ name: 'team-lead', sessionId: 's1', sessionIds: ['s1'] }]);
  const { m } = mkLedgerManager({ persistence, userData, teamsDir });

  const first = m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: 's1' }, 'clear');
  assert.strictEqual(first.ok, true, `ENTER: the first boundary books: ${first.error}`);
  assert.strictEqual(readLedger(teamsDir).length, 1, 'ENTER: one row');
  const cursorFile = path.join(teamsDir, 'team', 'cost-cursor.json');
  assert.ok(fs.existsSync(cursorFile), 'ENTER: the cursor file the stamp wrote');
  fs.writeFileSync(cursorFile, 'not json');

  const second = m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: 's1' }, 'exit');
  assert.strictEqual(second.ok, false, 'an unreadable cursor refuses the stamp');
  assert.strictEqual(readLedger(teamsDir).length, 1, 'the lifetime is not booked a second time');
  assert.strictEqual(fs.readFileSync(cursorFile, 'utf8'), 'not json', 'the cursor file is not rewritten over the other seats');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(teamsDir, { recursive: true, force: true });
});

test('a failed cursor write returns ok:false', () => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify({
    version: 1,
    sessions: { 's1': { cost: 4, requests: 10, turns: 2, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  }));
  const teamsDir = mkTmpRoot('clodex-teams-');
  const persistence = mkPersistence([{ name: 'team-lead', sessionId: 's1', sessionIds: ['s1'] }]);
  const { m } = mkLedgerManager({ persistence, userData, teamsDir });
  m._writeSeatCursor = () => false;

  const r = m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: 's1' }, 'clear');
  assert.strictEqual(readLedger(teamsDir).length, 1, 'ENTER: the row was appended');
  assert.strictEqual(r.ok, false, 'a stamp whose cursor did not land reports failure');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(teamsDir, { recursive: true, force: true });
});

const WARN_WIRE = JSON.stringify({
  version: 1,
  sessions: { 's1': { cost: 4, requests: 10, turns: 2, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } },
});
const mkWarnLedger = () => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), WARN_WIRE);
  const teamsDir = mkTmpRoot('clodex-teams-');
  const persistence = mkPersistence([{ name: 'team-lead', sessionId: 's1', sessionIds: ['s1'] }]);
  const warns = [];
  const log = { info: () => {}, warn: (...a) => warns.push(a), error: () => {}, debug: () => {} };
  const { m } = mkLedgerManager({ persistence, userData, teamsDir, deps: { log } });
  const cleanup = () => {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(teamsDir, { recursive: true, force: true });
  };
  return { m, warns, teamsDir, cleanup };
};

test('an unreadable seat cursor is logged as a warn naming the seat', () => {
  const { m, warns, teamsDir, cleanup } = mkWarnLedger();
  fs.mkdirSync(path.join(teamsDir, 'team'), { recursive: true });
  fs.writeFileSync(path.join(teamsDir, 'team', 'cost-cursor.json'), 'not json');

  const r = m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: 's1' }, 'clear');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(warns.length, 1, `one warn\n${JSON.stringify(warns)}`);
  assert.strictEqual(warns[0][0], 'cost');
  assert.match(warns[0][1], /team-lead/);
  assert.match(warns[0][1], /unreadable/);
  cleanup();
});

test('a failed seat-cursor write is logged as a warn naming the seat', () => {
  const { m, warns, teamsDir, cleanup } = mkWarnLedger();
  m._writeSeatCursor = () => false;

  const r = m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: 's1' }, 'clear');
  assert.strictEqual(readLedger(teamsDir).length, 1, 'ENTER: the row was appended before the write failed');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(warns.length, 1, `one warn\n${JSON.stringify(warns)}`);
  assert.strictEqual(warns[0][0], 'cost');
  assert.match(warns[0][1], /team-lead/);
  assert.match(warns[0][1], /could not be written/);
  cleanup();
});

const wireRow = (cost) => ({ cost, requests: cost, turns: 1, inputTokens: cost * 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
const mkCursorLedger = ({ wire, record, cursor }) => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify({ version: 1, sessions: wire }));
  const teamsDir = mkTmpRoot('clodex-teams-');
  const cursorFile = path.join(teamsDir, 'team', 'cost-cursor.json');
  if (cursor) {
    fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
    fs.writeFileSync(cursorFile, JSON.stringify({ 'team-lead': cursor }));
  }
  const persistence = mkPersistence([{ name: 'team-lead', ...record }]);
  const warns = [];
  const log = { info: () => {}, warn: (...a) => warns.push(a), error: () => {}, debug: () => {} };
  const { m } = mkLedgerManager({ persistence, userData, teamsDir, deps: { log } });
  const stamp = () => m._stampSeatCost({ name: 'team-lead', cwd: '/proj', sessionId: record.sessionId }, 'clear');
  const readCursor = () => JSON.parse(fs.readFileSync(cursorFile, 'utf8'))['team-lead'];
  const cleanup = () => {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(teamsDir, { recursive: true, force: true });
  };
  return { stamp, readCursor, warns, teamsDir, cleanup };
};
const cur = (cost) => ({ usd: cost, tokens: cost * 10, requests: cost, turns: 1, unpriced: 0 });

test('a continuing standing seat books per session and writes the per-session cursor', () => {
  const h = mkCursorLedger({
    wire: { a: wireRow(30), b: wireRow(5) },
    record: { sessionId: 'b', sessionIds: ['a', 'b'], createdAt: 7 },
    cursor: { createdAt: 7, sessions: { a: cur(25) }, at: 1 },
  });
  const r = h.stamp();
  assert.strictEqual(r.ok, true, r.error);
  const rows = readLedger(h.teamsDir);
  assert.deepStrictEqual(rows.map((x) => x.usd), [10]);
  assert.deepStrictEqual(h.readCursor(), { createdAt: 7, sessions: { a: cur(30), b: cur(5) }, at: rows[0].at });
  h.cleanup();
});

test('a seat re-spawned under the same name books its whole new spend', () => {
  const h = mkCursorLedger({
    wire: { b: wireRow(30) },
    record: { sessionId: 'b', sessionIds: ['b'], createdAt: 2 },
    cursor: { createdAt: 1, sessions: { a: cur(40) }, at: 1 },
  });
  assert.strictEqual(h.stamp().ok, true);
  assert.deepStrictEqual(readLedger(h.teamsDir).map((x) => x.usd), [30]);
  assert.deepStrictEqual(Object.keys(h.readCursor().sessions), ['b']);
  h.cleanup();
});

test('a stamp drops cursor ids that aged out of wire-totals', () => {
  const sessions = {};
  for (let i = 0; i < 600; i++) sessions[`old${i}`] = cur(1);
  const h = mkCursorLedger({
    wire: { c: wireRow(10) },
    record: { sessionId: 'c', sessionIds: ['old0', 'old1', 'c'], createdAt: 1 },
    cursor: { createdAt: 1, sessions, at: 1 },
  });
  assert.strictEqual(h.stamp().ok, true);
  assert.deepStrictEqual(readLedger(h.teamsDir).map((x) => x.usd), [10]);
  assert.deepStrictEqual(Object.keys(h.readCursor().sessions), ['c']);
  h.cleanup();
});

test('a legacy cursor below the lifetime books the difference once, then migrates', () => {
  const h = mkCursorLedger({
    wire: { a: wireRow(30), b: wireRow(20) },
    record: { sessionId: 'b', sessionIds: ['a', 'b'], createdAt: 4 },
    cursor: { usd: 40, tokens: 400, requests: 40, turns: 2, at: 1 },
  });
  assert.strictEqual(h.stamp().ok, true);
  const rows = readLedger(h.teamsDir);
  assert.deepStrictEqual(rows.map((x) => x.usd), [10]);
  assert.deepStrictEqual(h.readCursor(), { createdAt: 4, sessions: { a: cur(30), b: cur(20) }, at: rows[0].at });
  assert.strictEqual(h.stamp().error, 'nothing new since the last stamp');
  assert.strictEqual(readLedger(h.teamsDir).length, 1);
  assert.strictEqual(h.warns.length, 0);
  h.cleanup();
});

test('a legacy cursor above the lifetime books nothing, warns, and migrates the cursor', () => {
  const h = mkCursorLedger({
    wire: { a: wireRow(30) },
    record: { sessionId: 'a', sessionIds: ['a'], createdAt: 4 },
    cursor: { usd: 40, tokens: 400, requests: 40, turns: 2, at: 1 },
  });
  const r = h.stamp();
  assert.strictEqual(r.error, 'nothing new since the last stamp');
  assert.strictEqual(readLedger(h.teamsDir).length, 0);
  const c = h.readCursor();
  assert.deepStrictEqual([c.createdAt, c.sessions], [4, { a: cur(30) }]);
  assert.strictEqual(h.warns.length, 1);
  assert.ok(h.warns[0][1].includes('legacy seat-cost cursor ($40) is above the seat\'s lifetime ($30)'), h.warns[0][1]);
  h.cleanup();
});

test('a TICKET seat and a REVIEWER are skipped — their spend is already booked once', () => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify({
    version: 1, sessions: { 's1': { cost: 9, requests: 1, turns: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  }));
  const teamsDir = mkTmpRoot('clodex-teams-');
  const persistence = mkPersistence([
    { name: 'team-hand-7', sessionId: 's1', sessionIds: ['s1'], ephemeral: true, ticketId: 't7' },
    { name: 'team-reviewer-1', sessionId: 's1', sessionIds: ['s1'], ephemeral: true, reviewFor: 'team-hand-7' },
  ]);
  const { m } = mkLedgerManager({ persistence, userData, teamsDir });

  // ENTER: the same ledger really is reachable for both, so a skip below is the
  // predicate refusing, not an empty ledger producing nothing either way.
  assert.strictEqual(m._seatLedger('team-hand-7', persistence.get('team-hand-7')).ledger.usd, 9);

  for (const seat of ['team-hand-7', 'team-reviewer-1']) {
    const r = m._stampSeatCost({ name: seat, cwd: '/proj', sessionId: 's1' }, 'exit');
    assert.strictEqual(r.ok, false, `${seat} must not book a seat row — its close already booked one`);
    assert.match(r.error, /standing/);
  }
  assert.strictEqual(readLedger(teamsDir).length, 0, 'and nothing reached the ledger');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(teamsDir, { recursive: true, force: true });
});

// The three boundaries are ordering properties in session-manager.js that no
// unit test can observe without a PTY, so they are pinned against the SOURCE,
// exactly as the wireLabel seeds above are. The ordering half is the one that
// actually breaks: two of the three sites drop the persistence record on the
// very next lines, and the ledger is summed FROM that record.
test('all three standing-seat boundaries are hooked, and stamp BEFORE the record is dropped', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'session-manager.js'), 'utf8');

  const boundaries = (src.match(/this\._stampSeatCost\(\w+, '(\w+)'\)/g) || [])
    .map((s) => /'(\w+)'/.exec(s)[1]).sort();
  assert.deepStrictEqual(boundaries, ['clear', 'compact', 'exit', 'kill'],
    'the four call sites: pty exit, an explicit kill, a /clear rotation and a compact');

  // ENTER: the drops this ordering is about are really in the file, or the
  // matches below would be vacuous.
  const drops = [...src.matchAll(/getPersistence\(\)\.remove\(name\);/g)].map((mm) => mm.index);
  assert.ok(drops.length >= 2, 'both record drops must be present');

  // Each stamp is anchored to ITS OWN drop, contiguously — not "some drop appears
  // later in the file", which is what an earlier version of this assertion said
  // and which stayed GREEN with the exit stamp moved past its drop: three drops
  // live in this file, so any one of them satisfied a search for the next.
  for (const [label, adjacentRe] of [
    ['exit', /this\._stampSeatCost\(session, 'exit'\); \} catch \{\}\n\s*if \(dropRecord\) \{\n\s*getPersistence\(\)\.remove\(name\);/],
    ['kill', /this\._stampSeatCost\(s, 'kill'\); \} catch \{\}\n\s*if \(!respawn\) getPersistence\(\)\.remove\(name\);/],
  ]) {
    assert.match(src, adjacentRe,
      `${label}: the stamp must sit immediately BEFORE its own record drop — after it, entrySessionIds finds nothing and every standing seat books $0`);
  }

  // The /clear stamp must precede the ASSIGNMENT that moves the id, not merely
  // the drop: the overlay carrying the turn that just ended is keyed on the id
  // the session still holds.
  const clearAt = src.search(/this\._stampSeatCost\(session, 'clear'\)/);
  const assignAt = src.search(/session\.sessionId = sessionId;/);
  assert.ok(clearAt > 0 && assignAt > 0, 'ENTER: both anchors found');
  assert.ok(clearAt < assignAt, 'the clear stamp must run before the session id is reassigned');
});

// t805 r1 must-fix: the REAL retirement lifecycle, in the order the app runs it.
//
// `kill()` drops the persistence record synchronously and the pty dies later, so
// the exit stamp arrives at a seat with no record — and an ABSENT record used to
// satisfy `standingSeat`, which asks only that a seat is neither ticket-minted
// nor a reviewer. Both facts are true of `null`. Every reviewer and every ticket
// seat therefore booked a SECOND row, from a null cursor (so: its whole session
// again) on top of the `review`/`ticket` row its close had just written, and
// cost-cursor.json grew an entry per one-shot name that never comes back.
//
// Driven through the real `_writeReviewCost` → `_stampSeatCost(kill)` →
// `_stampSeatCost(exit)` sequence rather than by calling the guard directly: the
// defect is entirely in WHEN the second call happens relative to the record
// drop, which a direct call cannot stage.
test('a retired reviewer books its round ONCE, even though the exit outlives its record', () => {
  const userData = mkTmpRoot('clodex-ud-');
  fs.writeFileSync(path.join(userData, 'wire-totals.json'), JSON.stringify({
    version: 1,
    sessions: { 'rev-1': { cost: 6, requests: 12, turns: 3, inputTokens: 40, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  }));
  const teamsDir = mkTmpRoot('clodex-teams-');
  const registryDir = mkTmpRoot('clodex-reg-');
  const repo = mkTmpRoot('clodex-repo-');

  const rec = {
    name: 'team-reviewer-1', sessionId: 'rev-1', sessionIds: ['rev-1'],
    ephemeral: true, reviewFor: 'team-hand-9', wireLabel: 'team.t9.review-r1',
  };
  const persistence = mkPersistence([rec]);
  const { m } = mkLedgerManager({ persistence, userData, teamsDir, registryDir, repo });
  const team = { name: 'team', root: repo, roles: { hand: {}, lead: {} }, lead: 'team-lead' };
  const ticket = { id: 't9', role: 'hand', taskDir: 'tasks/t9-review-once', reviewRound: 1 };

  // 1. The review closes and books its round — the row that must stay alone.
  const wrote = m._writeReviewCost('team-reviewer-1', team, ticket, rec, 1, 'ACCEPT', 0);
  assert.strictEqual(wrote.ok, true, `the review row must be written: ${wrote.error}`);
  assert.strictEqual(readLedger(teamsDir).filter((r) => r.kind === 'review').length, 1);

  // 2. The seat is retired: the record goes FIRST, exactly as kill() does it.
  const session = { name: 'team-reviewer-1', cwd: repo, sessionId: 'rev-1' };
  m._stampSeatCost(session, 'kill');
  persistence.remove('team-reviewer-1');
  // ENTER: the record really is gone, or the exit below is not the case at all.
  assert.strictEqual(persistence.get('team-reviewer-1'), null);

  // 3. The pty dies afterwards and the exit stamp fires against nothing.
  const exit = m._stampSeatCost(session, 'exit');
  assert.strictEqual(exit.ok, false, 'a seat with no record must not book anything');
  assert.strictEqual(exit.error, 'no record');

  const rows = readLedger(teamsDir);
  assert.deepStrictEqual(rows.map((r) => r.kind), ['review'],
    `exactly one row for this seat — a seat row here double-counts the round\n--- got ---\n${JSON.stringify(rows)}`);
  assert.ok(!fs.existsSync(path.join(teamsDir, 'team', 'cost-cursor.json')),
    'and no cursor entry for a one-shot name that will never return to use it');

  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(teamsDir, { recursive: true, force: true });
  fs.rmSync(registryDir, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
});
