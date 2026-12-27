'use strict';

// clodex-team.js: teams control plane over the exec intent
// (teams-design.md [internal design doc, not in this repo], docs/exec-tools.md). The retire envelope contract (target socket, from=requester,
// type=team-retire, byte-silent success; failures loud). Fake CLODEX_HOME;
// real unix sockets (peer/wire tests set the socket precedent).
//
// Ported from the pre-layout-flip scratchpad suite. The scratchpad's old #7
// check validated the operator-INSTALLED ~/.clodex/library/exec/
// clodex-team.json, which is not committed and so cannot be read hermetically.
// This suite pins the script↔schema contract against the REPO SEED that copy is
// installed FROM — resources/library/exec/clodex-team.json, which is committed,
// in-repo and therefore fully hermetic — validated through the real
// exec-schema.parseAndValidate. See the "exec-def schema" block at the end.
//
// It read a hand-copied fixture until t101. That copy did not follow t80's
// update to the seed, so for one release these tests pinned a schema that would
// have REJECTED action:"tickets" — the verb the 300 lines above exercise — and
// stayed green throughout. A test that validates a copy of the shipped artifact
// is testing the copy. Read the artifact.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const { parseAndValidate } = require("../exec-schema");
const { createTicketsStore } = require("../tickets-store");
const { createSessionManager } = require('../session-manager');
const { mkTmpRoot } = require('./lib/tmp-roots');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'clodex-team.js');
// The SHIPPED def, not a copy of it (t101).
const EXEC_DEF_PATH = path.join(__dirname, '..', 'resources', 'library', 'exec', 'clodex-team.json');
const EXEC_DEF = JSON.parse(fs.readFileSync(EXEC_DEF_PATH, 'utf-8'));

function mkHome() {
  return mkTmpRoot('cteam-');
}

function reg(home, name, cwd, socket) {
  const dir = path.join(home, 'run', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent.json'),
    JSON.stringify({ name, socket: socket || path.join(dir, 'agent.sock'), pid: process.pid, ...(cwd ? { cwd } : {}) }));
  return path.join(dir, 'agent.sock');
}

// A team is teams/<name>/team.json with an absolute `root` (the project dir).
function mkTeam(home, name, root, manifest) {
  const dir = path.join(home, 'teams', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({ root, ...manifest }));
}

function mkRoster(home, team, seats) {
  fs.writeFileSync(path.join(home, 'teams', team, 'roster.json'),
    JSON.stringify({ version: 1, seats: seats.map(([seat, role]) => ({ seat, role, gen: 1, since: 1, by: 'test' })) }));
}

function launch(home, payload, team = '', seat = (payload && payload.agent) || '') {
  return new Promise((resolve) => {
    const ch = cp.spawn(process.execPath, [SCRIPT], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLODEX_HOME: home, CLODEX_TEAM: team, CLODEX_TEAM_ROOT: '', CLODEX_SEAT: seat },
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let err = '';
    ch.stderr.on('data', (d) => { err += d.toString(); });
    ch.on('exit', (code) => resolve({ code, err: err.trim() }));
    ch.stdin.end(JSON.stringify(payload));
  });
}

test('roster: live is the roster rows that hold a run registration, wherever their cwd is', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, dev: {}, reviewer: {} } });
  mkRoster(home, 'proj', [['alead', 'lead'], ['helper', 'dev'], ['gone', 'reviewer']]);
  reg(home, 'alead', path.join(proj, 'sub'));
  reg(home, 'helper', path.join(home, 'elsewhere'));
  reg(home, 'squatter', proj);

  const r1 = await launch(home, { action: 'roster', agent: 'alead' }, 'proj');
  assert.strictEqual(r1.code, 0, `roster exits 0: ${r1.err}`);
  assert.match(r1.err, /team proj \(root /, `names the team: ${r1.err}`);
  assert.match(r1.err, /roles: lead\* dev reviewer \(\*=lead\)/, `roles annotated: ${r1.err}`);
  assert.match(r1.err, /live: alead,helper(\n|$)/, `ENTER: the bound seat outside the root is listed, the unbound one inside is not: ${r1.err}`);
  assert.ok(!r1.err.includes('squatter') && !r1.err.includes('gone'), r1.err);
});

test('roster: per-role template annotation (spawn-by-template)', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  // A team a lead reads to resolve role → template for [agent:spawn template:Y].
  // `template` is the ONLY annotation left: t292 cut `instantiate` from the role
  // schema, so a fixture seeding it here would pin a field loadManifest strips.
  //   lead     — no template → bare name (starred)
  //   worker   — has a template → tmpl=
  //   reviewer — no template → bare name
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: {
    lead: {},
    worker: { template: 'hand' },
    reviewer: {},
    runner: { template: 'haiku-run' },
  } });
  reg(home, 'alead', proj);
  const r = await launch(home, { action: 'roster', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.err, /roles: lead\* worker\(tmpl=hand\) reviewer runner\(tmpl=haiku-run\) \(\*=lead\)/, r.err);
});

test('t1222: roster names a role\'s effort from its team template, the reviewer\'s default stem included', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, worker: { template: 'hand' }, reviewer: {} } });
  const tdir = path.join(home, 'teams', 'proj', 'templates');
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, 'hand.json'), JSON.stringify({ type: 'claude', effort: 'high' }));
  fs.writeFileSync(path.join(tdir, 'clodex-team-reviewer.json'), JSON.stringify({ type: 'claude', effort: 'xhigh' }));
  reg(home, 'alead', proj);
  const r = await launch(home, { action: 'roster', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.err, /roles: lead\* worker\(tmpl=hand,effort=high\) reviewer\(effort=xhigh\) \(\*=lead\)/, r.err);
});

// The property the roster must hold, not just the string it happens to emit:
// this script parses team.json ITSELF instead of routing through loadManifest,
// so it is the one reader that can still SEE a field the schema cut. t292
// deleted five (instantiate, standing, tools, type, ephemeral) and doRoster
// kept rendering `instantiate` for a full release — the annotation silently
// vanished post-migration and no test noticed, because every fixture that
// could have caught it was asserting the annotation was THERE.
//
// A role carrying cut fields must therefore render bare. Seeding two of them
// makes this fail the day someone re-adds a bypassing read of either.
test('roster: a role carrying cut schema fields renders with NO annotation', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: {
    lead: {},
    reviewer: { instantiate: 'subagent', tools: ['Read', 'Grep'] },
  } });
  reg(home, 'alead', proj);
  const r = await launch(home, { action: 'roster', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  // ENTER: the fixture reached the roster line at all. Without this the absence
  // assertions below are equally true of a roster that printed no roles.
  assert.match(r.err, /roles: .*\breviewer\b/, `the seeded role reached the line: ${r.err}`);
  assert.doesNotMatch(r.err, /reviewer\(/, `no annotation on a role whose only fields are cut ones: ${r.err}`);
  assert.doesNotMatch(r.err, /subagent|Read|Grep/, `no cut field's VALUE leaks into the line: ${r.err}`);
});

test('roster: an empty CLODEX_TEAM is the no-team reply, exit 0, even beside a team whose root holds the seat', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  mkRoster(home, 'proj', [['alead', 'lead']]);
  reg(home, 'alead', proj);
  const r = await launch(home, { action: 'roster', agent: 'alead' }, '');
  assert.strictEqual(r.code, 0, r.err);
  assert.strictEqual(r.err, 'no team: this seat is on no roster — a lead binds it with [agent:team bind <seat> <role>]');
});

test('roster: a malformed roster.json is one line naming the file, non-zero exit', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  const file = path.join(home, 'teams', 'proj', 'roster.json');
  fs.writeFileSync(file, '{"seats": nope');
  reg(home, 'alead', proj);
  const r = await launch(home, { action: 'roster', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 1, r.err);
  assert.strictEqual(r.err.split('\n').length, 1, r.err);
  assert.ok(r.err.includes(file), r.err);
});

test('roster: a team with no roster.json lists no live seats', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', proj);
  const r = await launch(home, { action: 'roster', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.err, /roles: lead\* .*live: \(none\)/, r.err);
});

test('retire: envelope lands on the target socket with the contract shape', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, dev: {} } });
  reg(home, 'alead', path.join(proj, 'sub'));
  const devSock = reg(home, 'adev', proj);

  const envelopes = [];
  const server = net.createServer((conn) => {
    const chunks = [];
    conn.on('data', (c) => chunks.push(c));
    conn.on('end', () => { try { envelopes.push(JSON.parse(Buffer.concat(chunks).toString())); } catch { /* torn */ } });
  });
  await new Promise((r) => server.listen(devSock, r));
  const r4 = await launch(home, { action: 'retire', agent: 'alead', target: 'adev' });
  // Wait for the envelope, not for 200ms. The sender is a separate process and
  // this socket's 'end' handler runs on our poll phase, so the delivery is not
  // ordered against the child's exit by anything the test controls. Unlike the
  // wire files, the count assertion below is positive, so a short wait can only
  // false-FAIL — the wait is bounded generously and asserted, which turns a
  // slow delivery into a flake that says so rather than a bare count mismatch.
  const delivered = await new Promise((resolve) => {
    const deadline = Date.now() + 10000;
    const tick = () => {
      if (envelopes.length) return resolve(true);
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, 2);
    };
    tick();
  });
  // Resolving on the FIRST envelope would close the server before a second
  // could arrive, making the "exactly one" below unfalsifiable. This drain is
  // the window in which a duplicate would be caught, so it keeps the full 200ms
  // the original sleep gave that check rather than a shorter one: the wait above
  // already returns as soon as the envelope lands, so this costs the common case
  // nothing and a weaker value would only narrow what the count can detect.
  await new Promise((r) => setTimeout(r, 200));
  server.close();
  assert.ok(delivered, 'envelope delivered within the timeout');

  assert.strictEqual(r4.code, 0, `retire code: ${r4.code}`);
  assert.strictEqual(r4.err, '', `retire success is byte-silent: "${r4.err}"`);
  assert.strictEqual(envelopes.length, 1, 'exactly one envelope delivered');
  assert.strictEqual(envelopes[0].from, 'alead');
  assert.strictEqual(envelopes[0].type, 'team-retire');
});

test('retire: failures are loud (unknown target, dead socket, missing target)', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', path.join(proj, 'sub'));
  reg(home, 'outsider', path.join(home, 'elsewhere')); // registered, socket never bound

  const r5 = await launch(home, { action: 'retire', agent: 'alead', target: 'nosuch' });
  assert.strictEqual(r5.code, 1);
  assert.match(r5.err, /no live registration/, r5.err);

  const r6 = await launch(home, { action: 'retire', agent: 'alead', target: 'outsider' });
  assert.strictEqual(r6.code, 1);
  assert.match(r6.err, /could not reach/, r6.err);

  const r7 = await launch(home, { action: 'retire', agent: 'alead' });
  assert.strictEqual(r7.code, 1);
  assert.match(r7.err, /needs "target"/, r7.err);
});

test('retire: a seat naming another seat as "agent" is refused and sends nothing', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, dev: {} } });
  reg(home, 'alead', proj);
  const devSock = reg(home, 'adev', proj);
  const envelopes = [];
  const server = net.createServer((conn) => {
    const chunks = [];
    conn.on('data', (c) => chunks.push(c));
    conn.on('end', () => { try { envelopes.push(JSON.parse(Buffer.concat(chunks).toString())); } catch {} });
  });
  await new Promise((r) => server.listen(devSock, r));
  try {
    const forged = await launch(home, { action: 'retire', agent: 'alead', target: 'adev' }, '', 'hand');
    assert.strictEqual(forged.code, 1, forged.err);
    assert.match(forged.err, /retire refused: "agent" must be your own seat \(hand\)/, forged.err);
    const unset = await launch(home, { action: 'retire', agent: 'alead', target: 'adev' }, '', '');
    assert.strictEqual(unset.code, 1, unset.err);
    assert.match(unset.err, /no CLODEX_SEAT/, unset.err);
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(envelopes, []);
  } finally { server.close(); }
});

test('bad payloads are loud (unknown action, missing agent)', async () => {
  const home = mkHome();
  const r8 = await launch(home, { action: 'nope', agent: 'alead' });
  assert.strictEqual(r8.code, 1);
  assert.match(r8.err, /unknown action/, r8.err);

  const r9 = await launch(home, { action: 'roster' });
  assert.strictEqual(r9.code, 1);
  assert.match(r9.err, /needs "agent"/, r9.err);
});

// ── The listing parity pin (t100) ───────────────────────────────────────────
// scripts/clodex-team.js doTickets DUPLICATES session-manager.js _taskList,
// for the same flat-copy reason TICKET_FILTERS and the digest grammar are
// duplicated. The comment in both files says "change both together", and the
// next person to touch one will not read the other — so this runs BOTH over the
// SAME ticket registry and demands the same answer.
//
// It compares CONTENT, not bytes, and that is deliberate rather than a
// weakening: the two tails name the query in their own caller's vocabulary
// (intent syntax there, payload syntax here) and the head differs likewise.
// Byte equality would therefore fail today, on correct code, which would make
// the pin worthless. What must never differ is WHICH tickets appear, in WHICH
// section, in what order, and the counts.
//
// WHAT THIS DOES NOT CLAIM. Parity is over the two RENDERINGS. It is not a
// claim that an agent sees either of them: the exec dispatcher delivers only
// the LAST stderr line, then slices it to 200 chars, so `{"action":"tickets"}`
// returns the tail and nothing more. True since t80, measured under t100's
// rework. The tests below therefore pin that the two functions agree — a real
// property, since the intent path renders in full — and deliberately not that
// the exec surface delivers a board.
//
// The last-line rule is pinned by the test named
//   _handleExecIntent: replyStderr:true → clean exit + stderr injects the tail back
// in test/session-manager.test.js. THE 200-CHAR SLICE IS PINNED BY NOTHING: that
// test's stderr is far under the limit and nothing in the suite feeds the
// dispatcher a line long enough to cut. Half this sentence is guarded and half
// is not, so it says which half.
//
// Cited by NAME, not by line — a line range here survived exactly one commit
// before it pointed at unrelated code (t105).

// Reduce a rendering to the facts both implementations must agree on: the
// ticket rows, the section header that separates them, and the tail's numbers.
// Everything vocabulary-specific is dropped ON PURPOSE — see above.
function listingFacts(text) {
  const facts = [];
  for (const line of text.split('\n')) {
    if (/^recently closed:$/.test(line)) { facts.push('SECTION'); continue; }
    // The state bracket carries the t174 parked marker (`[open parked]`), so it
    // is `[^\]]+` rather than `\w+`: with `\w+` a parked row matches NOTHING,
    // gets dropped from both renderings, and parity goes green over a board
    // neither side showed. Captured into the fact, or a marker on one side only
    // would reduce away.
    const row = line.match(/^(t\d+) \[([^\]]+)\](.*?) (\S+) (closed \d+[smhd] ago|\d+[smhd]) — (.*)$/);
    if (row) { facts.push(`${row[1]}|${row[2]}|${row[3].trim()}|${row[4]}|${row[5].startsWith('closed ') ? 'closed' : 'open-age'}|${row[6]}`); continue; }
    // The window is CAPTURED, not just matched past. Matching `\d+h` and
    // discarding it made a leaf at 20h and an intent at 24h reduce to identical
    // facts, so parity stayed green over two boards that were not the same.
    const tail = line.match(/\((?:\+(\d+) more done in the last (\d+h); )?(\d+) done, (\d+) cancelled/);
    if (tail) {
      facts.push(`TAIL|over=${tail[1] || 0}|window=${tail[2] || '-'}|done=${tail[3]}|cancelled=${tail[4]}`);
      continue;
    }
    if (/no open tickets/.test(line)) { facts.push('NO-OPEN'); continue; }
    // Lines dropped ON PURPOSE, because the two implementations are REQUIRED to
    // differ here: the head names the team in each caller's own phrasing, and
    // the stale notice has no counterpart on the intent path at all.
    // Heads: `team <name> tickets[ [filter]]:` (leaf) and
    // `tickets on <name>[ [filter]]:` (intent). Both named explicitly rather
    // than by a loose /tickets/ match, so a head that changes SHAPE surfaces as
    // OTHER instead of being swallowed by a pattern that was too generous.
    if (/^team \S+ tickets( \[\w+\])?:$/.test(line)) continue;
    if (/^tickets on \S+( \[\w+\])?:$/.test(line)) continue;
    // The no-open sentences and the zero-ticket ones are DIFFERENT branches:
    // `no open tickets` above is the board-has-closed-work case, while these
    // are "this team has no tickets at all". Named separately so an
    // implementation taking the wrong branch surfaces instead of matching a
    // pattern broad enough to cover both.
    if (/^team \S+: no \w+ tickets$/.test(line)) continue;   // leaf, no-open / none
    if (/^no \w+ tickets on \S+$/.test(line)) continue;      // intent, same
    if (/^team \S+: no tickets$/.test(line)) continue;       // leaf, empty registry
    if (/^no tickets on \S+$/.test(line)) continue;          // intent, same
    if (/^\(STALE HOST|^\(HOST /.test(line)) continue;
    // A blank line is NOT dropped silently: both implementations build one
    // string with no blank separators, so a blank means someone introduced a
    // separator on one side only. The sole exception is the trailing newline
    // every reply ends with, which split() yields as a final empty element.
    if (line === '') { facts.push('BLANK'); continue; }
    // Anything else is surfaced rather than swallowed. A reducer that silently
    // ignores what it does not recognize cannot see an EXTRA line in one
    // implementation — it would compare equal while the two rendered
    // differently, which is the exact drift these tests exist to catch.
    facts.push(`OTHER|${line}`);
  }
  return facts;
}

// The board is the PROJECT's now, so the fixture writes it where BOTH readers
// look: <home>/projects/<leaf>-<hash8>/tickets.json. Written through the store
// rather than by hand, so a fixture can never disagree with the path grammar the
// two implementations under parity both resolve through.
function mkTicketRegistry(home, projectRoot, tickets) {
  createTicketsStore({ clodexHome: home }).save(projectRoot, tickets);
}

// The intent-path rendering of the same registry, driven directly: _taskList
// reads nothing off `session`, so it needs no PTY and no team resolution — but it
// now reads the board off `team.root` under the manager's REGISTRY_DIR, so both
// have to be the fixture's.
function intentListing(home, projectRoot, teamName, filter) {
  const SM = createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] });
  let out = '';
  new SM()._taskList({ name: 'lead' }, { name: teamName, root: projectRoot, lead: 'lead' },
    { filter }, (s) => { out = s; });
  return out;
}

const HOUR = 60 * 60 * 1000;

// A board built to exercise every branch the two must agree on at once: an
// open ticket, closes inside and outside the 24h window, a cancellation of the
// same age as a recent done (so age cannot explain its exclusion), and more
// recent closes than the cap.
function parityBoard() {
  const now = Date.now();
  const rows = [
    // t295: RE-PINNED — `role` set and `assignee` a DIFFERENT seat name. Carried
    // by existing rows rather than new ones, so the counts the ENTER guards below
    // pin (cap overflow, done/cancelled totals) are unchanged. On a board where
    // every row leaves `role` undefined both renderers collapse to `assignee`,
    // and the parity pin cannot see them disagree about which of the two shows.
    // t339: RESPEC'D — carried on t1 for the same reason t295's re-pin is, and
    // marked on the OPEN row because that is where a divergence hides: without a
    // `respecs` array on some row, t1 renders identically whether or not both
    // implementations carry the suffix, and the parity pin goes green over the
    // drift. Two entries, so the count itself has to match and not merely its
    // presence.
    // t533: and `mergeError`, making t1 the ORDERING carrier for `row` — t531
    // put each mark on a row of its own, which pins presence but leaves the
    // suffix ORDER uncompared, since an implementation emitting them in the
    // other sequence still renders one mark per row identically. Two marks on
    // one row is what makes the sequence observable.
    { id: 't1', title: 'still going', assignee: 'team-hand-9', role: 'hand', state: 'open', openedAt: now - 40 * HOUR, closedAt: null,
      respecs: [{ at: now - 3 * HOUR, by: 'lead', title: 'first cut' }, { at: now - 2 * HOUR, by: 'lead', title: 'second cut' }],
      mergeError: 'clean-tree', done: 'report', staging: true },
    { id: 't2', title: 'old close', assignee: 'team-hand-9', role: 'hand', state: 'done', openedAt: now - 40 * HOUR, closedAt: now - 30 * HOUR },
    // Respec'd and cancelled: carried so the explicit-`cancelled` filter run
    // compares a marked row too (that path renders every shown ticket through
    // `row`). The `closedRow` carrier is t4 — a cancelled ticket never reaches
    // the recently-closed section, so this row cannot stand in for it.
    { id: 't3', title: 'dropped', assignee: 'hand', state: 'cancelled', openedAt: now - 40 * HOUR, closedAt: now - 2 * HOUR,
      respecs: [{ at: now - 5 * HOUR, by: 'lead', title: 'before it was dropped' }] },
    // t174: open AND assigned AND parked — the row that renders identically to
    // t1 unless both implementations carry the marker.
    // t531: and it carries `mergeWaiting` too, as the `row` carrier for that
    // mark. An open ticket holds the stamp only when it was reopened while a
    // merge was deferred — rare, but it is the shape `row` renders, and without
    // a carrier here the two implementations render t16 identically whether or
    // not both copy the mark.
    { id: 't16', title: 'held back', assignee: 'hand', state: 'open', parked: true, parkedBy: 'cap', parkedCap: '3/3', openedAt: now - 40 * HOUR, closedAt: null,
      mergeWaiting: 'suite-in-flight', promotion: true, verifyHold: { step: 'verify: box' }, boxHoldReason: 'no share' },
  ];
  const MIN = 60 * 1000;
  const hold = { step: 'verify: box', at: now - 4 * MIN };
  const marked = {
    4: { loopStep: 'verify', verifyHold: hold, boxRetry: { attempts: 1, nextAt: now - MIN, lastEndedAt: now - MIN, inFlight: false, notAdmitted: { reason: 'runner busy', at: now - MIN } } },
    5: { loopStep: 'verify', boxRetry: { attempts: 0, nextAt: now, lastEndedAt: now - 5 * MIN, inFlight: true, run: { state: 'running', since: now - 4 * MIN, runner: 'box-a' } } },
    6: { loopStep: 'verify', verifyHold: hold, boxHoldReason: 'runner unreachable', boxRetry: { attempts: 3, nextAt: now + HOUR, lastEndedAt: now - MIN, unconfirmed: { jobId: 'j1', peer: 'box-a' }, inFlight: false } },
    7: { events: [{ kind: 'escalated', at: now - 4 * MIN, step: 'review: spawn' }], done: 'report', staging: true, unreviewed: true },
    8: { loopStep: 'verify', verifyPhase: { phase: 'suite', since: now - 4 * MIN, run: 1 }, promotion: true },
    9: { loopStep: 'verify', verifyHold: hold, boxHoldReason: 'runner unreachable', boxRetry: { attempts: 2, nextAt: now + HOUR, lastEndedAt: now - MIN, inFlight: false } },
  };
  for (let i = 0; i < 12; i++) {
    rows.push({
      id: `t${i + 4}`, title: `recent ${i}`, assignee: 'hand', state: 'done',
      openedAt: now - 40 * HOUR, closedAt: now - (i + 1) * HOUR,
      // The `closedRow` carrier, and it must be a DONE row inside the window: a
      // cancelled ticket never reaches the "recently closed" section (only
      // `doneAll` is sliced into it), so marking t3 alone would leave closedRow
      // uncompared in the default view.
      ...(i === 0 ? { respecs: [{ at: now - 5 * HOUR, by: 'lead', title: 'before it shipped' }] } : {}),
      // t533: t4 carries `mergeWaiting` ON TOP of its respec, as the ordering
      // carrier for `closedRow`. t5 below stays deliberately single-marked, so
      // the presence property t531 pinned survives alongside the new sequence
      // pin — a fixture where every marked row carries two marks could not tell
      // a mark that renders only in company from one that renders at all.
      ...(i === 0 ? { mergeWaiting: 'suite-in-flight' } : {}),
      // t531: the `closedRow` carrier for the merge-waiting mark, and the shape
      // that actually occurs — the stamp lands on a ticket the loop already
      // wrote `done`, so the recently-closed block is where a lead reads it. A
      // DIFFERENT row from the respec carrier on purpose: sharing one row cannot
      // distinguish an implementation that renders both marks from one that
      // renders whichever it reaches first.
      ...(i === 1 ? { mergeWaiting: 'suite-in-flight' } : {}),
      // t533: the `closedRow` carrier for the merge-error mark, and the shape
      // that actually occurs — the merge runs after `task done`, so a failure
      // lands on a ticket already closed. Paired with `mergeWaiting` so the
      // waiting/error sequence is compared too: with t1 pinning respec→error
      // and t4 pinning respec→waiting, every adjacent pair of the three marks
      // is now ordered by some row.
      //
      // The PAIR is synthetic and the loop cannot produce it: _autoMergeTicket's
      // `finally` clears `mergeWaiting` on every non-defer exit, and
      // ticket-auto-merge-waiting.test.js pins that the two must not coexist. It is
      // carried anyway because ordering two marks needs them on one row, and
      // this fixture feeds renderers that never ask whether the state is
      // reachable — but it is not licence to treat the pair as reachable
      // elsewhere.
      ...(i === 2 ? { mergeWaiting: 'suite-in-flight', mergeError: 'suite-red' } : {}),
      ...(i === 3 ? { mergeWaiting: 'merging', mergeWaitingHome: { since: now - 180000, limitMin: 41 } } : {}),
      ...(i === 4 ? { mergeWaiting: 'queued', mergeWaitingHome: { since: now - 180000, limitMin: 41 } } : {}),
      ...(i === 5 ? { mergeWaiting: 'testing-candidate', mergeWaitingHome: { since: now - 180000, limitMin: 41 } } : {}),
      ...(i === 6 ? { mergeWaiting: 'testing-candidate', mergeCandidate: { batch: { tickets: ['t9', 't10'] } } } : {}),
      ...(i === 9 ? { mergeWaiting: 'testing-candidate', mergeRetry: { attempts: 2, of: 6, since: now, nextAt: now, code: 'runner-unreachable' } } : {}),
      ...marked[i],
    });
  }
  return rows;
}

test('listing parity: the two implementations RENDER the same board (t100 — not what an exec caller receives)', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  reg(home, 'alead', proj);
  const rows = parityBoard();
  mkTicketRegistry(home, proj, rows);

  const r = await launch(home, { action: 'tickets', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, `tickets exits 0: ${r.err}`);
  const theirs = listingFacts(r.err);
  const mine = listingFacts(intentListing(home, proj, "proj", null));

  // ENTER: the fixture must actually reach the interesting branches, or this
  // test would pass on two implementations that both render nothing.
  assert.ok(mine.includes('SECTION'), 'ENTER: the default view has a recent section');
  assert.ok(mine.some((f) => /^TAIL\|over=2\|window=\d+h\|done=13\|cancelled=1$/.test(f)),
    `ENTER: cap overflow and both counts are live in the fixture: ${mine.join(' / ')}`);
  assert.strictEqual(mine.filter((f) => /\|closed\|/.test(f)).length, 10, 'ENTER: the cap is in play');
  assert.ok(mine.some((f) => /^t16\|open parked\|/.test(f)),
    `ENTER: a parked row reaches the reduced facts: ${mine.join(' / ')}`);
  // t339: the suffix rides the TITLE, which `listingFacts` captures as row[7] —
  // so it can only be compared if a respec'd row survives the reduction. Both
  // the open and the closed carrier are checked: the open row proves `row`
  // carries the mark, the done row inside the recent window (t4) proves
  // `closedRow` does.
  assert.ok(mine.some((f) => /^t1\|.*respec'd ×2/.test(f)),
    `ENTER: a respec'd OPEN row reaches the reduced facts: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t4\|.*closed\|.*respec'd ×1/.test(f)),
    `ENTER: a respec'd CLOSED row reaches the reduced facts: ${mine.join(' / ')}`);
  // t531: same reasoning as the respec guards for the merge-waiting mark, which
  // also rides the title and so is only comparable if a stamped row survives the
  // reduction. Both shapes again: t16 proves `row` carries it, t5 (the second
  // recent close) proves `closedRow` does.
  assert.ok(mine.some((f) => /^t16\|.*merge waiting: suite-in-flight/.test(f)),
    `ENTER: a merge-waiting OPEN row reaches the reduced facts: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t5\|.*closed\|.*merge waiting: suite-in-flight/.test(f)),
    `ENTER: a merge-waiting CLOSED row reaches the reduced facts: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t7\|.*closed\|.*\(merge waiting: merging, suite at home \(3m of 41 min\)\)$/.test(f)),
    `ENTER: a home post-merge suite reaches the reduced facts: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t8\|.*closed\|.*\(merge waiting: queued\)$/.test(f)),
    `ENTER: a queued row with a leftover home mark reaches the reduced facts: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t9\|.*closed\|.*\(accepted: testing its merge, suite at home \(3m of 41 min\)\)$/.test(f)),
    `ENTER: a candidate suite at home reaches the reduced facts: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t10\|.*closed\|.*\(accepted: tested together with t9\)$/.test(f)),
    `ENTER: a ticket tested in another one's run reaches the reduced facts: ${mine.join(' / ')}`);
  // t533: the merge-error mark, on both shapes — t1 for `row`, t6 for
  // `closedRow`, which is the shape a failed merge actually lands on.
  assert.ok(mine.some((f) => /^t1\|.*MERGE FAILED: clean-tree/.test(f)),
    `ENTER: a merge-error OPEN row reaches the reduced facts: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t6\|.*closed\|.*MERGE FAILED: suite-red/.test(f)),
    `ENTER: a merge-error CLOSED row reaches the reduced facts: ${mine.join(' / ')}`);
  // t533 item 2: and the ORDERING guards — every adjacent pair of the three
  // suffixes reaches the facts on ONE row, in sequence. Without these the
  // deepStrictEqual below compares two boards that agree on which marks appear
  // and cannot see them disagree about the order, since t531's fixture never
  // put two marks on the same row.
  assert.ok(mine.some((f) => /^t1\|.*respec'd ×2\) !! MERGE FAILED: clean-tree/.test(f)),
    `ENTER: respec then merge-error, adjacent on ONE row: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t4\|.*respec'd ×1\) \(merge waiting: suite-in-flight\)/.test(f)),
    `ENTER: respec then merge-waiting, adjacent on ONE row: ${mine.join(' / ')}`);
  assert.ok(mine.some((f) => /^t6\|.*\(merge waiting: suite-in-flight\) !! MERGE FAILED: suite-red/.test(f)),
    `ENTER: merge-waiting then merge-error, adjacent on ONE row: ${mine.join(' / ')}`);

  const enter = (fact) => assert.ok(mine.includes(fact), `ENTER: ${fact} is not in: ${mine.join(' / ')}`);
  enter('t11|done|[report] [staging] [unreviewed]|hand|closed|recent 7 !! STOPPED: needs the lead (review: spawn) (4m)');
  enter('t12|done|[promotion] in verify: suite run 1 (4m)|hand|closed|recent 8');
  enter('t13|done|held: box — runner unreachable (auto retry 3/6)|hand|closed|recent 9 (accepted: runner unreachable, retry 3 of 6)');
  enter('t10|done|held: box — runner unreachable (auto retry 4/6, waiting: box job j1 not confirmed cancelled)|hand|closed|recent 6 (accepted: tested together with t9)');
  enter('t8|done|, due, not admitted: runner busy|hand|closed|recent 4 (merge waiting: queued)');
  enter('t9|done|in verify: review round 1 (auto retry 1/6 running on box-a for 4m)|hand|closed|recent 5 (accepted: testing its merge, suite at home (3m of 41 min))');
  enter('t1|open|[report] [staging]|hand|open-age|still going (respec\'d ×2) !! MERGE FAILED: clean-tree');
  enter('t16|open parked|[promotion] held: box — no share|hand|open-age|held back (parked: cap 3/3) (merge waiting: suite-in-flight)');

  assert.deepStrictEqual(theirs, mine,
    'the two listing implementations drifted — the exec pull and [agent:task list] now disagree about the board');
});

test('listing parity: the STOPPED mark follows the same ticket-step rules in both implementations', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  reg(home, 'alead', proj);
  const now = Date.now();
  const at = now - 4 * 60 * 1000;
  const d = (id, over) => ({ id, state: 'done', role: 'hand', title: id, openedAt: now - HOUR, closedAt: now - HOUR, ...over });
  const escalated = { kind: 'escalated', at, step: 'review: spawn' };
  mkTicketRegistry(home, proj, [
    d('t1', { events: [escalated, { kind: 'retry', at: at + 1 }] }),
    d('t2', { events: [escalated], verifyPhase: { phase: 'suite', since: at + 1 } }),
    d('t3', { events: [escalated], closedOut: true }),
    d('t4', { mergedAt: at }),
    d('t5', { events: [escalated], mergeError: 'unverified' }),
    d('t6', { verifyHold: {} }),
    d('t7', { events: [{ kind: 'escalated', at }] }),
  ]);

  const r = await launch(home, { action: 'tickets', agent: 'alead', filter: 'done' }, 'proj');
  assert.strictEqual(r.code, 0, `tickets exits 0: ${r.err}`);
  const mine = listingFacts(intentListing(home, proj, 'proj', 'done'));
  assert.deepStrictEqual(mine.filter((f) => f.includes('STOPPED')).map((f) => f.split('|').pop()), [
    't4 !! STOPPED: merged, close-out needs the lead (4m)',
    't6 !! STOPPED: needs the lead (verify)',
    't7 !! STOPPED: needs the lead (the loop) (4m)',
  ], `ENTER: ${mine.join(' / ')}`);
  assert.deepStrictEqual(listingFacts(r.err), mine);
});

// The duplicated constants, compared at source. The behavioural parity tests
// cannot see a window divergence: parityBoard's closes sit at 1-12h and 30h, so
// ANY leaf window in roughly [13h, 29h] renders byte-identically. The cap is
// different — F1 caught a cap divergence, because the fixture straddles it.
// This is the scrape-and-compare idiom already used for the digest grammar and
// for TICKET_FILTERS. The duplicated `respecMark` helpers are guarded only
// behaviourally, by the parity pin above; if the copied fragments grow again,
// this idiom is the cheaper guard to extend rather than a new mechanism.
test('listing parity: the duplicated window and cap constants agree at source', () => {
  const scrape = (file, name) => {
    const src = fs.readFileSync(file, 'utf-8');
    const m = src.match(new RegExp(`const ${name} = ([^;]+);`));
    assert.ok(m, `ENTER: found ${name} in ${path.basename(file)}`);
    return Function(`return (${m[1]})`)();
  };
  // team-tickets.js, not session-manager.js: the board constants moved there
  // with _taskList in the t380 split. The ENTER assertion inside scrape() is
  // what makes a repoint like this fail loudly instead of silently comparing
  // the script against nothing.
  const CORE = path.join(__dirname, '..', 'team-tickets.js');
  for (const name of ['RECENT_DONE_MS', 'RECENT_DONE_CAP']) {
    const core = scrape(CORE, name);
    assert.ok(core > 0, `ENTER: ${name} scraped to a real value (${core})`);
    assert.strictEqual(scrape(SCRIPT, name), core,
      `${name} drifted between the two implementations — they would render different boards from the same registry`);
  }
});

// The script cannot require clodex-paths: bin-materialize.js flat-copies it by
// basename into <REGISTRY_DIR>/bin/, where `../clodex-paths` does not exist, and
// in the packaged app the source is inside app.asar. So projectDirFor is
// re-derived there, and this is the enforcement that re-derivation otherwise
// lacks — nothing else checks that the copy still agrees with its original.
//
// Same reasoning as test/tickets-viewer-path-parity.test.js, and the same reason
// it matters more than the constants above: a diverged hash does not error, it
// reads a directory nobody wrote and prints an EMPTY board. A silently empty
// ticket listing is the failure mode this pins.
//
// Scraped and evaluated rather than required, because requiring the script runs
// main(). The function is self-contained (path + crypto), so it evaluates
// standalone once those are handed to it.
test('projectDirFor parity: the script re-derivation agrees with core clodex-paths', () => {
  const core = require('../clodex-paths').projectDirFor;
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const m = src.match(/function projectDirFor\(root, projectPath\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'ENTER: found projectDirFor in the script — a rename must not silently skip this test');
  const scripted = Function('path', 'crypto', `${m[0]}; return projectDirFor;`)(path, require('crypto'));

  const home = path.join(os.tmpdir(), 'parity-home');
  for (const r of ['/Users/x/projects/wb-wrap-ui', '/tmp/a b/proj with spaces', '/tmp/../tmp/proj', 'rel/proj']) {
    assert.strictEqual(scripted(home, r), core(home, r), `diverged on ${r}`);
  }

  // THE case a realpath "fix" on either side would break, and the only one where
  // resolve() and realpath() disagree. Asserting parity alone is not enough: both
  // copies drifting the same way would still be equal, so pin that neither
  // follows the link.
  const tmp = fs.realpathSync(mkTmpRoot('ct-parity-'));
  const real = path.join(tmp, 'real-project');
  const link = path.join(tmp, 'link-to-project');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  assert.strictEqual(scripted(home, link), core(home, link), 'diverged on a symlinked root');
  assert.notStrictEqual(scripted(home, link), core(home, real),
    'a symlinked root must hash as itself, not as its target — otherwise realpath crept in');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('listing parity: holds on each explicit filter too', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', proj);
  mkTicketRegistry(home, proj, parityBoard());

  for (const filter of ['done', 'cancelled', 'all']) {
    const r = await launch(home, { action: 'tickets', agent: 'alead', filter }, 'proj');
    assert.strictEqual(r.code, 0, `${filter}: exits 0: ${r.err}`);
    const mine = listingFacts(intentListing(home, proj, "proj", filter));
    assert.ok(mine.length, `ENTER: ${filter} renders something`);
    // The chosen-slice rule is half of what parity means here: neither side may
    // grow a recent section or a count tail on an explicit filter.
    assert.ok(!mine.includes('SECTION'), `${filter}: no section on the intent path`);
    assert.ok(!mine.some((f) => f.startsWith('TAIL')), `${filter}: no count tail on the intent path`);
    assert.deepStrictEqual(listingFacts(r.err), mine, `${filter}: the two implementations disagree`);
  }
});

// The exec dispatcher delivers only the LAST stderr line, so whatever ends this
// string is the whole reply. Appending the stale notice after the tail meant a
// stale host cost the caller the counts — the one thing the listing still
// delivers over exec. Ordering is therefore a delivery property, not cosmetics.
test('tickets: the stale-host notice does not displace the tail as the delivered line', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', proj);
  const now = Date.now();
  mkTicketRegistry(home, proj, [
    { id: 't1', title: 'open one', assignee: 'hand', state: 'open', openedAt: now - 40 * HOUR, closedAt: null },
    { id: 't2', title: 'shipped', assignee: 'hand', state: 'done', openedAt: now - 40 * HOUR, closedAt: now - HOUR },
  ]);
  // A stamp whose digest cannot match the tree it names — the proven-stale path.
  fs.mkdirSync(path.join(home, 'run'), { recursive: true });
  fs.writeFileSync(path.join(home, 'run', '.host.json'), JSON.stringify({
    pid: 999, bootedAt: now - 7_200_000,
    dir: path.join(__dirname, '..'), digest: 'stale-digest-from-boot',
  }));

  const r = await launch(home, { action: 'tickets', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.err, /STALE HOST/, 'ENTER: the fixture really is on the stale path');

  // Reproduce the dispatcher's discipline exactly.
  const delivered = (r.err.trim().split('\n').pop() || '').slice(0, 200);
  assert.match(delivered, /1 done, 0 cancelled/,
    'the counts survive as the delivered line — they are all an exec caller gets');
  assert.ok(!/STALE HOST/.test(delivered),
    'and the notice is the line that yields, since one line cannot carry both');
});

test('listing parity: holds on a board with nothing open', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', proj);
  // The no-open branch is a SEPARATE reply path in both files — the one place
  // the two could most easily drift, since each writes its own sentence there.
  const now = Date.now();
  mkTicketRegistry(home, proj, [
    { id: 't1', title: 'shipped', assignee: 'hand', state: 'done', openedAt: now - 40 * HOUR, closedAt: now - HOUR },
    { id: 't2', title: 'dropped', assignee: 'hand', state: 'cancelled', openedAt: now - 40 * HOUR, closedAt: now - HOUR },
  ]);
  const mine = listingFacts(intentListing(home, proj, "proj", null));
  assert.ok(mine.includes('NO-OPEN'), 'ENTER: the no-open branch is the one under test');
  assert.ok(mine.includes('SECTION'), 'ENTER: and it still carries the recent section');
  const r = await launch(home, { action: 'tickets', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  assert.deepStrictEqual(listingFacts(r.err), mine, 'the no-open reply paths drifted');
});

test('tickets: a row only in the archive is listed, and a crashed half-restore still is', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', proj);
  const now = Date.now();
  mkTicketRegistry(home, proj, [{ id: 't1', title: 'live one', assignee: 'hand', state: 'open', openedAt: now }]);
  const store = createTicketsStore({ clodexHome: home });
  store.appendArchive(proj, [
    { id: 't50', title: 'archived fifty', assignee: 'hand', state: 'done', openedAt: now - 40 * HOUR, closedAt: now - HOUR },
    { id: 't51', title: 'half restored', assignee: 'hand', state: 'done', openedAt: now - 40 * HOUR, closedAt: now - HOUR },
  ]);
  store.appendRestore(proj, 't51');
  const r = await launch(home, { action: 'tickets', agent: 'alead', filter: 'all' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(r.err.includes('live one'), `ENTER: the board row is listed:\n${r.err}`);
  assert.ok(r.err.includes('archived fifty'), `the archived row is listed:\n${r.err}`);
  assert.ok(r.err.includes('half restored'), `the half-restored row is listed:\n${r.err}`);
});

test('tickets: an archive that exists but cannot be read fails the command', { skip: process.getuid && process.getuid() === 0 }, async (t) => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', proj);
  mkTicketRegistry(home, proj, [{ id: 't1', title: 'live one', assignee: 'hand', state: 'open', openedAt: Date.now() }]);
  const store = createTicketsStore({ clodexHome: home });
  store.appendArchive(proj, [{ id: 't50', title: 'archived fifty', state: 'done' }]);
  fs.chmodSync(store.archivePath(proj), 0o000);
  t.after(() => fs.chmodSync(store.archivePath(proj), 0o600));
  const r = await launch(home, { action: 'tickets', agent: 'alead', filter: 'all' }, 'proj');
  assert.strictEqual(r.code, 1, r.err);
  assert.match(r.err, /could not read tickets-archive\.jsonl \(EACCES\)/);
});

// The exec-def gates payloads BEFORE they reach the script; pin that the
// SHIPPED schema accepts exactly what clodex-team.js handles and rejects the
// rest, via the real exec-schema validator.
//
// This block reads resources/library/exec/clodex-team.json, so the schema under
// test is the one that will actually gate a live payload. Do not reintroduce a
// fixture copy here: the copy is what silently went stale (t101).

// ENTER CHECK. Every assertion below is only worth its salt if EXEC_DEF is the
// shipped def rather than a copy of it, so this pins PATH IDENTITY: the file
// read at module scope must be the seed root stores.js seedLibraryDefaults
// copies into the operator's library, addressed the same way — by relative path
// from the repo.
//
// Identity is the only property no copy can satisfy. Every content property
// can: a fresh `cp` carries the ${CLODEX_BIN} placeholder verbatim, and any
// value-level assertion is satisfied by a copy that is correct today and stale
// tomorrow — which is precisely the failure t101 exists to close. An earlier
// version of this test asserted the placeholder and the absence of ONE exact
// filename; a copy at clodex-team.exec.v2.json satisfies both.
test('exec-def source: the schema tests read the SHIPPED def itself, not a copy of it', () => {
  const rel = path.relative(path.join(__dirname, '..'), EXEC_DEF_PATH);
  assert.strictEqual(rel, path.join('resources', 'library', 'exec', 'clodex-team.json'),
    'the def under test IS the seeded artifact — no copy, anywhere, under any name, can satisfy this');
});

test('exec-def schema accepts valid payloads via real parseAndValidate', () => {
  for (const payload of [
    { action: 'roster', agent: 'clodex' },
    { action: 'retire', agent: 'clodex', target: 'clodex-hand' },
    { action: 'roster', agent: 'ghost', cwd: '/some/project' }, // payload-cwd fallback
    // t101: `tickets` and `filter` are what the stale copy could not accept.
    // The rest of this file spends 300 lines exercising the verb the schema
    // under test would have rejected.
    { action: 'tickets', agent: 'clodex' },
    { action: 'cost', agent: 'clodex' },
    { action: 'cost', agent: 'clodex', target: 't803' },
  ]) {
    const r = parseAndValidate(EXEC_DEF, JSON.stringify(payload));
    assert.strictEqual(r.ok, true, `should accept ${JSON.stringify(payload)}: ${r.error}`);
    assert.strictEqual(r.value.action, payload.action);
  }
});

// The seed's enums are the schema's half of a contract whose other half lives
// in the script. Both halves are SCRAPED from the script rather than written as
// literals here, so adding a verb or a filter in one place and forgetting the
// other fails at this test instead of at an agent's payload.
//
// Each is pinned by set equality, not by sampling. "Accepts every X and no
// other" is a claim in BOTH directions, and a loop of hand-picked negatives
// only ever tests the values someone thought of: widen the seed with `blocked`
// and a negative list of `rejected`/`OPEN`/`''` stays green while the gate
// admits a payload the script dies on. deepStrictEqual over sorted sets makes
// the title true; the negative loops below it survive as intent documentation
// of WHICH wrong values were expected and why.
const scrapeList = (src, name) => {
  const decl = src.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`));
  assert.ok(decl, `ENTER: found ${name} in the script`);
  return decl[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
};
const enumOf = (prop) => {
  const spec = EXEC_DEF.schema.properties[prop];
  assert.ok(spec && Array.isArray(spec.enum), `ENTER: the seed constrains "${prop}" by enum`);
  return spec.enum;
};

test('exec-def schema accepts every filter the script implements, and no other', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const filters = scrapeList(src, 'TICKET_FILTERS');
  assert.deepStrictEqual(filters, ['open', 'done', 'cancelled', 'all'], 'ENTER: the four real filters');

  // The both-directions pin. Sorted, because agreement is about the SET; the
  // order a literal happens to be written in is not part of the contract.
  assert.deepStrictEqual(enumOf('filter').slice().sort(), filters.slice().sort(),
    'the seed\'s filter enum and the script\'s TICKET_FILTERS disagree — one side would accept or refuse a filter the other does not');

  for (const filter of filters) {
    const r = parseAndValidate(EXEC_DEF, JSON.stringify({ action: 'tickets', agent: 'clodex', filter }));
    assert.strictEqual(r.ok, true, `should accept filter "${filter}": ${r.error}`);
    assert.strictEqual(r.value.filter, filter);
  }
  // `rejected` is the likeliest typo (reject is a verb) and is deliberately not
  // a state — the script bounces it, and so must the gate in front of it.
  for (const filter of ['rejected', 'OPEN', '']) {
    const r = parseAndValidate(EXEC_DEF, JSON.stringify({ action: 'tickets', agent: 'clodex', filter }));
    assert.strictEqual(r.ok, false, `should reject filter "${filter}"`);
  }
});

// The ACTION half, which the first pass left as a hardcoded list while deriving
// the filter half — the same asymmetry one level up: add a verb to the script's
// dispatch, forget the seed, and nothing failed. The script has no ACTIONS
// constant, so the verbs are scraped from the dispatch chain itself, which is
// the thing that actually decides what is handled.
test('exec-def schema accepts every action the script dispatches, and no other', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const actions = [...src.matchAll(/if \(action === '(\w+)'\) return do\w+\(payload\);/g)].map((m) => m[1]);
  assert.deepStrictEqual(actions.slice().sort(), ['cost', 'retire', 'roster', 'tickets'],
    'ENTER: scraped the four dispatched verbs from the main() chain');

  assert.deepStrictEqual(enumOf('action').slice().sort(), actions.slice().sort(),
    'the seed\'s action enum and the script\'s dispatch disagree — a verb is gated out, or gated in with nothing behind it');
});

test('exec-def schema rejects payloads the script would refuse', () => {
  for (const [payload, why] of [
    [{ action: 'destroy', agent: 'a' }, 'action not in enum'],
    [{ agent: 'a' }, 'missing required action'],
    [{ action: 'roster' }, 'missing required agent'],
    [{ action: 'roster', agent: 'a', bogus: 1 }, 'additionalProperties'],
  ]) {
    const r = parseAndValidate(EXEC_DEF, JSON.stringify(payload));
    assert.strictEqual(r.ok, false, `should reject (${why}): ${JSON.stringify(payload)}`);
  }
});

// ── cost: the team ledger, read back through the real script ────────────────
//
// The rollup is a COPY of team-cost.js's, for the flat-copy reason projectDirFor
// states at the top of the script, so both halves are pinned: that the script
// prints what the ledger says, and that its copy of the arithmetic still agrees
// with core's. A drifted copy here does not throw — it prints a wrong total,
// which reads as authoritative.
const coreCost = require('../team-cost');

const COST_LEDGER = [
  { kind: 'ticket', ticket: 't803', team: 'proj', role: 'hand', seat: 'h1', attribution: 'seat', usd: 21.64, requests: 218, at: Date.parse('2026-07-01T00:00:00Z') },
  { kind: 'review', ticket: 't803', team: 'proj', round: 1, seat: 'r1', verdict: 'ACCEPT', usd: 3.10, at: Date.parse('2026-07-02T00:00:00Z') },
  { kind: 'ticket', ticket: 't900', team: 'proj', role: 'hand', seat: 'h2', attribution: 'seat-lifetime', usd: 594.98, at: Date.parse('2026-07-03T00:00:00Z') },
  { kind: 'seat', seat: 'lead', team: 'proj', role: 'lead', usd: 27, tokens: 5, at: Date.parse('2026-07-04T00:00:00Z') },
];

function mkLedger(home, team, rows, extraLines = []) {
  const dir = path.join(home, 'teams', team);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cost.jsonl'),
    `${[...rows.map((r) => JSON.stringify(r)), ...extraLines].join('\n')}\n`);
}

test('cost: one line for the team, excluding what it could not attribute', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  reg(home, 'alead', proj);
  mkLedger(home, 'proj', COST_LEDGER, ['this line is not JSON']);

  const r = await launch(home, { action: 'cost', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, `cost exits 0: ${r.err}`);
  // $21.64 + $3.10 + $27 — and NOT the $594.98 seat-lifetime row, which is the
  // number t478 stopped publishing as this ticket's.
  assert.match(r.err, /team proj: \$51\.74 since 2026-07-01/, `the total and its window: ${r.err}`);
  assert.match(r.err, /tickets \$21\.64 \(2\)/, `both ticket rows are COUNTED: ${r.err}`);
  assert.match(r.err, /reviews \$3\.10 \(1\)/, r.err);
  assert.match(r.err, /standing \$27\.00 \(1\)/, r.err);
  assert.match(r.err, /1 ticket unattributed/, `the excluded row is REPORTED, never silently dropped: ${r.err}`);
  assert.match(r.err, /1 malformed line/, `and so is a line nobody could parse: ${r.err}`);
  // ENTER: said outright, because the assertions above would all hold over a
  // line that ALSO carried the lifetime figure somewhere in it.
  assert.ok(!r.err.includes('594'), `the lifetime figure must not appear at all: ${r.err}`);
});

test('cost target: one ticket, its hand and each review round', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  reg(home, 'alead', proj);
  mkLedger(home, 'proj', COST_LEDGER);

  const hit = await launch(home, { action: 'cost', agent: 'alead', target: 't803' }, 'proj');
  assert.strictEqual(hit.code, 0, hit.err);
  assert.strictEqual(hit.err, 't803: $21.64 hand (218 req) + $3.10 review r1 = $24.74');

  // A ticket the ledger could not attribute reports UNKNOWN rather than a total
  // it cannot stand behind.
  const lifetime = await launch(home, { action: 'cost', agent: 'alead', target: 't900' }, 'proj');
  assert.match(lifetime.err, /t900: hand unattributed \(seat-lifetime\) = unknown/, lifetime.err);
  assert.ok(!lifetime.err.includes('594'), `not even as a parenthetical: ${lifetime.err}`);

  // And one with no rows at all says so, rather than answering $0.00.
  const missing = await launch(home, { action: 'cost', agent: 'alead', target: 't555' }, 'proj');
  assert.strictEqual(missing.code, 0, missing.err);
  assert.match(missing.err, /t555: nothing booked/, missing.err);
});

test('cost: rows with requests on a model with no known price make the figures "at least"', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  reg(home, 'alead', proj);
  mkLedger(home, 'proj', [
    ...COST_LEDGER,
    { kind: 'ticket', ticket: 't910', team: 'proj', role: 'hand', seat: 'h4', attribution: 'seat', usd: 2, requests: 3, unpriced: 1, at: Date.parse('2026-07-05T00:00:00Z') },
    { kind: 'review', ticket: 't910', team: 'proj', round: 1, seat: 'r4', verdict: 'ACCEPT', usd: 0, unpriced: 2, at: Date.parse('2026-07-06T00:00:00Z') },
  ]);

  const r = await launch(home, { action: 'cost', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.err, /team proj: at least \$53\.74 since 2026-07-01/, `the total is a floor: ${r.err}`);
  assert.match(r.err, /3 requests on a model with no known price/, `and the count is shown: ${r.err}`);

  const hit = await launch(home, { action: 'cost', agent: 'alead', target: 't910' }, 'proj');
  assert.strictEqual(hit.err, 't910: $2.00 hand (3 req) + $0.00 review r1 = at least $2.00 (at least: 3 requests on a model with no known price)');

  const priced = await launch(home, { action: 'cost', agent: 'alead', target: 't803' }, 'proj');
  assert.strictEqual(priced.err, 't803: $21.64 hand (218 req) + $3.10 review r1 = $24.74');
});

test('cost: a team that has spent nothing yet is not an error, and not $0', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {} } });
  reg(home, 'alead', proj);

  const r = await launch(home, { action: 'cost', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, `a missing ledger is a normal state for a new team: ${r.err}`);
  assert.match(r.err, /nothing in .*cost\.jsonl yet/, r.err);
  assert.ok(!/\$/.test(r.err), `and it must not print a figure it does not have: ${r.err}`);
});

test('the script\'s copy of the rollup still agrees with core team-cost', () => {
  // The parity half. Both are fed the SAME rows and must publish the same money;
  // the script's copy is reached by scraping and evaluating its two functions,
  // which is the only way to compare them without requiring a file that may only
  // require node builtins.
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const round6 = /function round6\([\s\S]*?\n\}/.exec(src);
  const finite = /function finite\([\s\S]*?\n\}/.exec(src);
  const rollup = /function rollupTeam\(rows\) \{[\s\S]*?\n\}\n/.exec(src);
  // ENTER: all three were found. A null here would make the comparison below a
  // comparison against a function this test wrote itself.
  assert.ok(round6 && finite && rollup, 'the script must still carry its rollup copy');

  // eslint-disable-next-line no-new-func
  const scriptRollup = new Function(`${round6[0]}\n${finite[0]}\n${rollup[0]}\nreturn rollupTeam;`)();
  const rows = [
    ...COST_LEDGER,
    { kind: 'ticket', ticket: 't950', team: 'proj', role: 'hand', seat: 'h3', attribution: 'seat', usd: 8, at: Date.parse('2026-07-06T00:00:00Z') },
    { kind: 'ticket', ticket: 't950', team: 'proj', role: 'hand', seat: 'h3', attribution: 'seat', usd: 5, at: Date.parse('2026-07-05T00:00:00Z') },
  ];
  const mine = scriptRollup(rows);
  const theirs = coreCost.rollupTeam(rows);

  assert.ok(theirs.usd.total > 0 && theirs.counts.unattributed === 1,
    'ENTER: the fixture prices something AND excludes something, or agreement is trivial');
  assert.strictEqual(theirs.byTicket.get('t950').hand, 8, 'the newest rework close is the one kept');
  assert.deepStrictEqual(mine.usd, theirs.usd, 'the script publishes different money than core');
  assert.deepStrictEqual(mine.counts, theirs.counts);
  assert.strictEqual(mine.since, theirs.since);
  assert.deepStrictEqual([...mine.byTicket.entries()].sort(), [...theirs.byTicket.entries()].sort());
});

test('the extracted _taskListText returns exactly what [agent:task list] replies', () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  const rows = parityBoard();
  mkTicketRegistry(home, proj, rows);
  const team = { name: 'proj', root: proj, lead: 'lead' };
  const SM = createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] });
  const m = new SM();

  for (const filter of ['open', 'done', 'cancelled', 'all']) {
    let reply = '';
    m._taskList({ name: 'lead' }, team, { filter }, (s) => { reply = s; });
    assert.ok(reply.length > 0, `ENTER: the ${filter} reply is not empty`);
    assert.strictEqual(m._taskListText(team, filter, Date.now()), reply,
      `the pure assembly and the intent reply disagree on the ${filter} board`);
  }
});

test('t1355: _taskListText names the verify phase of a done ticket the loop still holds', () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  const now = 10_000_000;
  const d = (id, over) => ({ id, state: 'done', role: 'hand', title: id, openedAt: now - 60000, closedAt: now - 1000 - Number(id.slice(1)), loopStep: 'verify', ...over });
  mkTicketRegistry(home, proj, [
    d('t1', { verifyPhase: { phase: 'suite', since: now - 130000, run: 1 } }),
    d('t2', { verifyPhase: { phase: 'suite', since: now - 40000, run: 2 } }),
    d('t3', { loopStep: 'review', verifyPhase: { phase: 'reviewer', since: now - 1000 } }),
    d('t4', { loopStep: 'review', reviewRound: 1 }),
    d('t5', { loopStep: undefined }),
    d('t7', { verifyPhase: { phase: 'suite', since: now - 1900000, run: 2, home: { since: now - 100000, limitMin: 41 } } }),
    d('t8', { loopStep: undefined, mergeWaiting: 'merging', mergeWaitingHome: { since: now - 180000, limitMin: 41 } }),
    d('t9', { loopStep: undefined, mergeWaiting: 'queued', mergeWaitingHome: { since: now - 180000, limitMin: 41 } }),
    { id: 't6', state: 'open', role: 'hand', title: 't6', openedAt: now - 60000 },
  ]);
  const team = { name: 'proj', root: proj, lead: 'lead' };
  const m = new (createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] }))();
  const lines = m._taskListText(team, 'open', now).split('\n');
  const row = (id) => lines.find((l) => l.startsWith(`${id} [done]`));
  assert.strictEqual(row('t1'), 't1 [done] in verify: suite run 1 (2m) hand closed 1s ago — t1');
  assert.strictEqual(row('t2'), 't2 [done] in verify: re-measuring (40s) hand closed 1s ago — t2');
  assert.strictEqual(row('t3'), 't3 [done] in verify: spawning reviewer hand closed 1s ago — t3');
  assert.strictEqual(row('t4'), 't4 [done] in verify: review round 2 hand closed 1s ago — t4');
  assert.strictEqual(row('t5'), 't5 [done] hand closed 1s ago — t5');
  assert.strictEqual(row('t7'), 't7 [done] in verify: re-measuring (32m), suite at home (2m of 41 min) hand closed 1s ago — t7');
  assert.strictEqual(row('t8'), 't8 [done] hand closed 1s ago — t8 (merge waiting: merging, suite at home (3m of 41 min))');
  assert.strictEqual(row('t9'), 't9 [done] hand closed 1s ago — t9 (merge waiting: queued)');
});

test('_taskListText marks a done row that is stopped and needs the lead, once', () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  const now = 10_000_000;
  const d = (id, over) => ({ id, state: 'done', role: 'hand', title: id, openedAt: now - 60000, closedAt: now - 1000, ...over });
  const escalated = { kind: 'escalated', at: now - 240000, step: 'review: spawn' };
  mkTicketRegistry(home, proj, [
    d('t1', { events: [escalated] }),
    d('t2', { events: [escalated], mergeError: 'merge' }),
  ]);
  const team = { name: 'proj', root: proj, lead: 'lead' };
  const m = new (createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] }))();
  for (const filter of ['open', 'done']) {
    const lines = m._taskListText(team, filter, now).split('\n');
    const row = (id) => lines.find((l) => l.startsWith(`${id} [done]`));
    assert.ok(row('t1').endsWith(' — t1 !! STOPPED: needs the lead (review: spawn) (4m)'), row('t1'));
    assert.ok(row('t2').endsWith(' — t2 !! MERGE FAILED: merge'), row('t2'));
  }
});

test('t2382: _taskListText names the stamped reason of a box hold on both row shapes, and leaves another hold as it was', () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  const now = 10_000_000;
  const d = (id, verifyHold, over = {}) => ({ id, state: 'done', role: 'hand', title: id, openedAt: now - 60000, closedAt: now - 1000, loopStep: 'verify', verifyHold, ...over });
  mkTicketRegistry(home, proj, [
    d('t1', { step: 'verify: box', at: 1, evidence: 'runner unreachable: misleading text', recovery: 'box', code: 'no-share', class: 'deterministic' }, { boxHoldReason: 'no share' }),
    d('t2', { step: 'verify: diff', at: 1, evidence: 'e', recovery: 'infra' }),
  ]);
  const team = { name: 'proj', root: proj, lead: 'lead' };
  const m = new (createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] }))();
  const row = (filter, id) => m._taskListText(team, filter, now).split('\n').find((l) => l.startsWith(`${id} [done]`));
  assert.strictEqual(row('open', 't1'), 't1 [done] held: box — no share hand closed 1s ago — t1 !! STOPPED: needs the lead (verify: box) (3h)');
  assert.strictEqual(row('open', 't2'), 't2 [done] hand closed 1s ago — t2 !! STOPPED: needs the lead (verify: diff) (3h)');
  assert.strictEqual(row('done', 't1'), 't1 [done] held: box — no share hand 1m — t1 !! STOPPED: needs the lead (verify: box) (3h)');
  assert.strictEqual(row('done', 't2'), 't2 [done] hand 1m — t2 !! STOPPED: needs the lead (verify: diff) (3h)');
});

test('t2383: _taskListText appends the next automatic retry to a box hold that has one', () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  const now = 10_000_000;
  const hold = { step: 'verify: box', at: 1, evidence: 'gone', recovery: 'box', code: 'runner-unreachable', class: 'transient' };
  const d = (id, over = {}) => ({ id, state: 'done', role: 'hand', title: id, openedAt: now - 60000, closedAt: now - 1000, loopStep: 'verify', verifyHold: hold, boxHoldReason: 'runner unreachable', ...over });
  mkTicketRegistry(home, proj, [
    d('t1', { boxRetry: { attempts: 2, nextAt: now + 1, lastEndedAt: now - 1, inFlight: false } }),
    d('t2'),
  ]);
  const team = { name: 'proj', root: proj, lead: 'lead' };
  const m = new (createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] }))();
  const row = (filter, id) => m._taskListText(team, filter, now).split('\n').find((l) => l.startsWith(`${id} [done]`));
  assert.strictEqual(row('open', 't1'), 't1 [done] held: box — runner unreachable (auto retry 3/6) hand closed 1s ago — t1');
  assert.strictEqual(row('open', 't2'), 't2 [done] held: box — runner unreachable hand closed 1s ago — t2 !! STOPPED: needs the lead (verify: box) (3h)');
  assert.strictEqual(row('done', 't1'), 't1 [done] held: box — runner unreachable (auto retry 3/6) hand 1m — t1');
});

test('_taskListText answers the empty board with the same sentence the reply does', () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  mkTicketRegistry(home, proj, []);
  const team = { name: 'proj', root: proj, lead: 'lead' };
  const m = new (createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] }))();

  let reply = '';
  m._taskList({ name: 'lead' }, team, { filter: 'open' }, (s) => { reply = s; });
  assert.strictEqual(reply, 'no tickets on proj');
  assert.strictEqual(m._taskListText(team, 'open', Date.now()), reply);
});

test('tickets: on a shared root CLODEX_TEAM picks the caller\'s rows and the last line counts the other team\'s, as the intent list does', async () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  mkTeam(home, 'mods', proj, { lead: 'mlead', roles: { lead: {}, hand: {} } });
  reg(home, 'alead', proj);
  const now = Date.now();
  const r0 = (id, team) => ({ id, title: `${id} title`, assignee: 'hand', state: 'open', openedAt: now, team });
  mkTicketRegistry(home, proj, [r0('t1', 'proj'), r0('t2', 'mods'), r0('t3', 'proj')]);
  const r = await launch(home, { action: 'tickets', agent: 'alead' }, 'proj');
  assert.strictEqual(r.code, 0, r.err);
  const lines = r.err.split('\n');
  assert.deepStrictEqual(lines.filter((l) => /^t\d+ /.test(l)).map((l) => l.split(' ')[0]), ['t1', 't3']);
  assert.strictEqual(lines[lines.length - 1], '(+1 rows of team mods)');
  const SM = createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] });
  let out = '';
  new SM()._taskList({ name: 'lead' }, { name: 'proj', root: proj, lead: 'lead' }, {}, (s) => { out = s; });
  assert.deepStrictEqual(listingFacts(r.err), listingFacts(out));
});

test('a stopped row in review shows the STOPPED mark and no verify mark', () => {
  const home = mkHome();
  const proj = path.join(home, 'proj');
  mkTeam(home, 'proj', proj, { lead: 'lead', roles: { lead: {}, hand: {} } });
  const now = 10_000_000;
  const d = (id, over) => ({ id, state: 'done', role: 'hand', title: id, openedAt: now - 600000, closedAt: now - 1000 - Number(id.slice(1)), loopStep: 'review', ...over });
  mkTicketRegistry(home, proj, [
    d('t1', { verdict: 'REWORK', reviewedAt: now - 240000, events: [{ kind: 'verdict', at: now - 240000 }, { kind: 'escalated', by: 'ticket-loop', step: 'rework not sent', at: now - 240000 }] }),
    d('t2', {}),
  ]);
  const team = { name: 'proj', root: proj, lead: 'lead' };
  const m = new (createSessionManager({ fs, path, REGISTRY_DIR: home, knownSkillNames: () => [] }))();
  const lines = m._taskListText(team, 'open', now).split('\n');
  const row = (id) => lines.find((l) => l.startsWith(`${id} [done]`));
  assert.match(row('t1'), / !! STOPPED: needs the lead \(rework not sent\)/);
  assert.doesNotMatch(row('t1'), /in verify/);
  assert.match(row('t2'), / in verify: review round 1 /);
});
