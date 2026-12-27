'use strict';

// team-manifest: project/team resolution (teams-design.md [internal design doc, not in this repo]). Pure-leaf
// contract: teams live under ~/.clodex/teams/<name>/team.json (Bogdan ruling
// 2026-07-19 — zero clodex droppings in project repos); resolution is by the
// manifest's REQUIRED absolute `root` field containing a cwd, deepest wins.
// Real fs on tmpdirs (injected CLODEX_HOME) — the module takes fs injected,
// but its behavior is fs semantics, so test the real thing.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mkTmpRoot } = require('./lib/tmp-roots');

const {
  createTeamManifest, matchSeatRole, formatTeamBlock, formatRoster,
  formatCompositionDelta, defaultLeadSeat, SEAT_NAME_MAX, STOCK_ROLE_DEFS, CUT_ROLE_FIELDS,
  HONORED_CUT_FIELDS, MANIFEST_VERSION, ROSTER_DEFINITIONS_LINE,
} = require('../team-manifest');

// A fresh fake ~/.clodex per helper call, so tests don't cross-contaminate.
function mkHome() {
  const home = mkTmpRoot('team-home-');
  fs.mkdirSync(path.join(home, 'teams'), { recursive: true });
  return home;
}

// Write teams/<name>/team.json. `manifest` may be an object or a raw string
// (to test non-JSON / bad shapes); undefined writes no file (missing manifest).
function mkTeam(home, name, manifest) {
  const dir = path.join(home, 'teams', name);
  fs.mkdirSync(dir, { recursive: true });
  if (manifest !== undefined) {
    const body = typeof manifest === 'string' ? manifest : JSON.stringify(manifest);
    fs.writeFileSync(path.join(dir, 'team.json'), body);
  }
  return dir;
}

function validManifest(root) {
  return {
    root,
    lead: 'lead',
    roles: {
      lead: { template: 'fable-lead' },
      reviewer: { template: 'sonnet-review' },
      runner: { template: 'haiku-runner' },
    },
  };
}

test('resolveTeam finds the team whose root contains a nested cwd', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });

  const deep = path.join(root, 'src', 'lib', 'deep');
  const team = tm.resolveTeam(deep);
  assert.strictEqual(team.name, 'shop');
  assert.strictEqual(team.root, path.resolve(root));
  assert.strictEqual(team.lead, 'lead');
  assert.strictEqual(tm.resolveTeam(root).name, 'shop');
});

test('resolveTeam returns null when no team root contains the cwd', () => {
  const home = mkHome();
  mkTeam(home, 'shop', validManifest('/some/project'));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.strictEqual(tm.resolveTeam('/elsewhere/entirely'), null);
  assert.strictEqual(tm.resolveTeam(null), null);
});

test('resolveTeam picks the deepest root on nesting', () => {
  const home = mkHome();
  const outer = mkTmpRoot('outer-');
  const inner = path.join(outer, 'packages', 'app');
  mkTeam(home, 'monorepo', validManifest(outer));
  mkTeam(home, 'app', validManifest(inner));
  const tm = createTeamManifest({ fs, clodexHome: home });
  // a cwd inside the inner root belongs to the deeper team, not the enclosing one
  assert.strictEqual(tm.resolveTeam(path.join(inner, 'src')).name, 'app');
  // a cwd only inside the outer root belongs to the outer team
  assert.strictEqual(tm.resolveTeam(path.join(outer, 'docs')).name, 'monorepo');
});

test('resolveTeam skips an invalid manifest instead of throwing', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'broken', 'not json {');           // invalid — must be skipped
  mkTeam(home, 'good', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.strictEqual(tm.resolveTeam(root).name, 'good');
});

test('findProjectRoot returns the plain root string (core-compatible)', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });
  const found = tm.findProjectRoot(path.join(root, 'src'));
  assert.strictEqual(typeof found, 'string');
  assert.strictEqual(found, path.resolve(root));
  // two resolutions of the same team compare equal by === (the retire check)
  assert.strictEqual(tm.findProjectRoot(root), tm.findProjectRoot(path.join(root, 'a', 'b')));
  assert.strictEqual(tm.findProjectRoot('/nowhere'), null);
});

test('listTeams lists team dirs, excludes dotfiles, empty when none', () => {
  const home = mkHome();
  mkTeam(home, 'a', validManifest('/p/a'));
  mkTeam(home, 'b', validManifest('/p/b'));
  fs.mkdirSync(path.join(home, 'teams', '.hidden'), { recursive: true });
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.deepStrictEqual(tm.listTeams(), ['a', 'b']);

  const empty = createTeamManifest({ fs, clodexHome: mkHome() });
  assert.deepStrictEqual(empty.listTeams(), []);
});

test('loadManifest applies defaults and returns name/root', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });
  const m = tm.loadManifest('shop');
  assert.strictEqual(m.name, 'shop');
  assert.strictEqual(m.root, path.resolve(root));
  assert.strictEqual(m.lead, 'lead');
  assert.strictEqual(m.roles.lead.template, 'fable-lead');
  assert.strictEqual(m.roles.reviewer.template, 'sonnet-review');
  assert.strictEqual(m.roles.lead.prompt, null, 'prompt defaults to null when absent');
  assert.strictEqual(m.version, 1, 'a file with no version IS a version-1 file');
});

test('loadManifest carries an optional role prompt through the shape', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    root, lead: 'lead',
    roles: {
      lead: { template: 'fable-lead', prompt: 'clodex-team-lead' },
      dev: { template: null }, // no prompt → null
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const m = tm.loadManifest('shop');
  assert.strictEqual(m.roles.lead.prompt, 'clodex-team-lead');
  assert.strictEqual(m.roles.dev.prompt, null);
});

// team.json is agent-writable and version-1 files exist on disk carrying the five
// cut keys. A load that THREW on one would not read as "this role has a stale
// field" — every caller resolves teams inside a best-effort catch, so it reads as
// "this cwd is on no team" at every call site, and the whole team layer vanishes
// over a key nothing consumes. Warn and drop.
test('loadManifest: a version-1 file carrying the cut keys loads clean, dropping them', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    root, lead: 'lead', watchdogMs: 600000,
    roles: {
      lead: { template: 'fable-lead' },
      // Every cut field at once, including the `instantiate: subagent` that used
      // to be REQUIRED to be `session` on the lead role and would have thrown.
      reviewer: {
        template: 'sonnet-review', instantiate: 'subagent',
        tools: ['Read', 'Grep', 'Glob'], type: 'claude',
        standing: 'prompts/rev.md', ephemeral: true,
      },
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const warned = [];
  const realWarn = console.warn;
  console.warn = (msg) => warned.push(String(msg));
  let m;
  try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }

  // WHOLE object: a partial probe would read right past a key that survived the
  // cut in the returned shape while the schema claims it is gone.
  assert.deepStrictEqual(m.roles.reviewer, {
    template: 'sonnet-review', prompt: null, brief: null, dispatch: 'standing', cwd: null, account: null, idleClear: null,
  }, 'the cut keys are absent from the normalized def, not carried as null');
  assert.strictEqual(m.version, 1, 'no version field → version 1');
  assert.strictEqual(m.watchdogMs, 600000, 'watchdogMs override still carried');
  assert.strictEqual(warned.length, 1, 'ENTER: exactly one warning line was emitted');
  for (const k of ['instantiate', 'tools', 'type', 'standing', 'ephemeral']) {
    assert.match(warned[0], new RegExp(`reviewer\\.${k}`), `the warning names reviewer.${k}`);
  }
});

// The warn's two bounds, and `version`'s reason to exist. loadManifest has no
// cache and resolveTeam loads EVERY team on EVERY call — _sweepTickets runs it
// every 60s per live seat — so an ungated warn is a console line several times a
// minute, forever, for one legacy file. Bounded twice: deduped per (file, keys),
// and gated on version, which is what lets a rewrite clear it for good.
test('loadManifest: the drop warning is emitted once per key set, and a current-version file is silent', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    root, lead: 'lead',
    roles: { lead: {}, runner: { brief: 'r', tools: ['Read'] } },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const warned = [];
  const realWarn = console.warn;
  console.warn = (msg) => warned.push(String(msg));
  try {
    for (let i = 0; i < 5; i++) tm.loadManifest('shop');
  } finally { console.warn = realWarn; }
  assert.strictEqual(warned.length, 1, 'five loads of the same stale file warn ONCE, not five times');
  assert.match(warned[0], /runner\.tools/, 'ENTER: the warning is the one about the stale key under test');

  // A file that DECLARES the current version is silent even carrying an unknown
  // key: that is a hand-added key on today's schema (the legibility gate's job),
  // not the migration this warning exists for.
  const home2 = mkHome();
  const root2 = mkTmpRoot('proj-');
  mkTeam(home2, 'shop', {
    version: 3, root: root2, lead: 'lead',
    roles: { lead: {}, runner: { brief: 'r', invented: 'x' } },
  });
  const tm2 = createTeamManifest({ fs, clodexHome: home2 });
  const warned2 = [];
  console.warn = (msg) => warned2.push(String(msg));
  let m2;
  try { m2 = tm2.loadManifest('shop'); } finally { console.warn = realWarn; }
  assert.deepStrictEqual(warned2, [], 'a current-version file does not warn');
  assert.ok(!('invented' in m2.roles.runner), 'ENTER: the unknown key was still DROPPED — silence is not acceptance');
});

// A RETIRED field is not an unknown one, and the difference is the version gate.
// `tools: [...]` on a role reads as a capability restriction and enforces
// nothing — the reviewer's real cap is REVIEWER_TOOL_CAP in session-manager —
// and under the gate above a file stamped with the current version dropped it in
// total silence. That is the trap at its worst: the stamp makes the file look
// current while it still carries a field that reads as policy. So the cut-field
// warn is deliberately NOT version-gated.
test('loadManifest: a retired role field warns even on a CURRENT-version file, and says it is ignored', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    version: MANIFEST_VERSION, root, lead: 'lead',
    roles: { lead: {}, reviewer: { prompt: 'rev', tools: ['Read', 'Grep', 'Glob'] } },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const warned = [];
  const realWarn = console.warn;
  console.warn = (msg) => warned.push(String(msg));
  let m;
  try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }

  assert.strictEqual(warned.length, 1, 'ENTER: the current-version file with a retired key DID warn');
  assert.match(warned[0], /reviewer\.tools/, 'the warning names the role and the field');
  assert.match(warned[0], /IGNORED/, 'it says the field is ignored, not merely that it was dropped');
  assert.match(warned[0], /enforces or configures nothing/, 'it says the field does nothing — the reason it misleads');
  assert.ok(warned[0].includes(path.join(home, 'teams', 'shop', 'team.json')), 'it names the file to edit');

  // Additive: the drop itself is unchanged. A warning that also started
  // preserving the field would hand a live restriction to code that ignores it.
  assert.deepStrictEqual(m.roles.reviewer, {
    template: null, prompt: 'rev', brief: null, dispatch: 'standing', cwd: null, account: null, idleClear: null,
  }, 'the retired key is still dropped — the warning changed nothing about behaviour');
});

// Every member, not just `tools`: the next inert field is the next wasted round,
// and iterating the exported constant means a field added to it cannot ship
// silent. The VALUE is the honored one (`true`) rather than a placeholder — a
// value chosen so the compatibility branch cannot fire is how the first cut of
// this test pinned a message that was false for `worktree`.
test('loadManifest: every CUT_ROLE_FIELDS member warns on a current-version file, truthfully', () => {
  for (const field of CUT_ROLE_FIELDS) {
    const home = mkHome();
    const root = mkTmpRoot('proj-');
    mkTeam(home, 'shop', {
      version: MANIFEST_VERSION, root, lead: 'lead',
      roles: { lead: {}, runner: { brief: 'r', [field]: true } },
    });
    const tm = createTeamManifest({ fs, clodexHome: home });
    const warned = [];
    const realWarn = console.warn;
    console.warn = (msg) => warned.push(String(msg));
    let m;
    try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }

    assert.strictEqual(warned.length, 1, `ENTER: a current-version file carrying "${field}" warned`);
    assert.match(warned[0], new RegExp(`runner\\.${field}`), `the warning names runner.${field}`);
    assert.ok(!(field in m.roles.runner), `"${field}" is still dropped from the normalized def`);

    // The partition, asserted from the constant rather than by naming the key:
    // a field promoted into HONORED_CUT_FIELDS later must not keep the
    // "enforces nothing" line just because this loop hardcoded the old split.
    // Keyed off the MEASURED effect, the same question the code asks — not off
    // membership, which only gates whether the question is worth asking. The
    // baseline is what the role normalizes to carrying no cut key at all, so
    // "took effect" means exactly "the def came out different".
    // Key ORDER matters here, not just membership: this is a stringify compare,
    // and normalizeRoleDef returns a fixed-key-order literal (`idleClear` last).
    const changed = JSON.stringify(m.roles.runner)
      !== JSON.stringify({ template: null, prompt: null, brief: 'r', dispatch: 'standing', cwd: null, account: null, idleClear: null });
    assert.strictEqual(changed, HONORED_CUT_FIELDS.has(field),
      `ENTER: seeded as \`true\` on a plain role, "${field}" ${HONORED_CUT_FIELDS.has(field) ? 'DID' : 'did not'} change the normalized def`);
    if (changed) {
      assert.doesNotMatch(warned[0], /enforces or configures nothing/,
        `"${field}" took effect here — the warning must not claim it does nothing`);
      assert.match(warned[0], /STILL READ/, `the "${field}" warning says it still takes effect`);
    } else {
      assert.match(warned[0], /IGNORED/, `the "${field}" warning says the field is ignored`);
    }
  }
});

// The trap this ticket's first cut walked into. `worktree: true` is the ONE cut
// key still resolved onto `dispatch`, so a warning telling a reader it changes
// nothing gets the key deleted and every worktree role silently becomes
// standing — hands landing in the shared checkout weeks later. Both versions are
// covered because v2 is the live migration population: those files carry
// `worktree: true` and used to receive the milder line.
for (const version of [MANIFEST_VERSION, 2]) {
  test(`loadManifest: \`worktree: true\` is warned as STILL READ, never as inert (version ${version})`, () => {
    const home = mkHome();
    const root = mkTmpRoot('proj-');
    mkTeam(home, 'shop', {
      version, root, lead: 'lead',
      roles: { lead: {}, hand: { brief: 'h', worktree: true } },
    });
    const tm = createTeamManifest({ fs, clodexHome: home });
    const warned = [];
    const realWarn = console.warn;
    console.warn = (msg) => warned.push(String(msg));
    let m;
    try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }

    // The compatibility branch really fired — without this the assertion below
    // would pass over a fixture where `worktree` was inert after all, which is
    // exactly how the false message shipped green the first time.
    assert.strictEqual(m.roles.hand.dispatch, 'worktree',
      'ENTER: the key under test IS honored — it resolved onto dispatch');
    assert.strictEqual(warned.length, 1, 'exactly one line was emitted');
    assert.match(warned[0], /hand\.worktree/, 'the warning names the role and the field');
    assert.doesNotMatch(warned[0], /enforces or configures nothing/,
      'the inert-field wording must never be emitted for a key that is still read');
    assert.match(warned[0], /STILL READ/, 'it says the key still takes effect');
    assert.match(warned[0], /CHANGES BEHAVIOUR/, 'it warns that deleting the key is not safe');
    assert.match(warned[0], /dispatch: "worktree"/, 'it names the replacement to write instead');
  });
}

// The other half of the same sentence, and the round-2 defect pointing the other
// way. `worktree` is honored ONLY as an exact `true`, on a non-reserved role,
// with no explicit `dispatch` — so these three occurrences are inert, and the
// STILL READ line would be false for each. Its remedy is the harm: told to
// "write dispatch: \"worktree\" instead", the owner of a `worktree: false` role
// converts a standing role into one that mints branches nobody asked for, and
// the owner of a reserved role hand-authors a value assertDispatchAllowed
// refuses at every write path.
for (const [label, roleName, def, why] of [
  ['a false value', 'helper', { worktree: false }, 'only an exact `true` is read'],
  ['a reserved role', 'lead', { worktree: true }, 'lead/reviewer never honored the legacy key'],
  ['an explicit dispatch', 'hand', { worktree: true, dispatch: 'standing' }, 'an explicit dispatch wins'],
]) {
  test(`loadManifest: an INERT \`worktree\` (${label}) gets the ignored line, never the still-read one`, () => {
    const home = mkHome();
    const root = mkTmpRoot('proj-');
    mkTeam(home, 'shop', {
      version: MANIFEST_VERSION, root, lead: 'lead',
      roles: { lead: {}, ...{ [roleName]: def } },
    });
    const tm = createTeamManifest({ fs, clodexHome: home });
    const warned = [];
    const realWarn = console.warn;
    console.warn = (msg) => warned.push(String(msg));
    let m;
    try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }

    // The occurrence really IS inert — without this the wording assertions could
    // pass over a fixture where the branch fired after all.
    assert.strictEqual(m.roles[roleName].dispatch, 'standing',
      `ENTER: the key did not take effect here (${why})`);
    assert.strictEqual(warned.length, 1, 'exactly one line was emitted');
    assert.match(warned[0], new RegExp(`${roleName}\\.worktree`), 'the warning names the role and the field');
    assert.doesNotMatch(warned[0], /CHANGES BEHAVIOUR/,
      'an inert occurrence must not be described as one whose deletion changes behaviour');
    assert.doesNotMatch(warned[0], /write `dispatch/,
      'and must not carry a remedy that would CHANGE the role');
    assert.match(warned[0], /IGNORED/, 'it gets the inert line, which is true of it');
  });
}

// A v1 file with one retired and one never-modeled key emits TWO lines, not one:
// the populations carry contradictory messages and a refactor that merges them
// would have to make one of the two texts false.
test('loadManifest: retired and unknown keys on one file warn separately', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    root, lead: 'lead',
    roles: { lead: {}, runner: { brief: 'r', tools: ['Read'], invented: 'x' } },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const warned = [];
  const realWarn = console.warn;
  console.warn = (msg) => warned.push(String(msg));
  let m;
  try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }

  assert.strictEqual(warned.length, 2, 'ENTER: two lines, one per population');
  assert.ok(warned.some((w) => /runner\.tools/.test(w) && /IGNORED/.test(w)), 'the retired key got the retired line');
  assert.ok(warned.some((w) => /runner\.invented/.test(w) && /no longer models/.test(w)), 'the unknown key got the unknown line');
  assert.ok(!('tools' in m.roles.runner) && !('invented' in m.roles.runner), 'both keys still dropped');
});

// Same bound as the unknown-key warn: loadManifest has no cache and resolveTeam
// loads every team on every call, so an ungated line is console spam forever.
// The two warns are deduped under NAMESPACED keys — sharing a key would let a
// file whose unknown and retired sets stringify alike silence one of them.
test('loadManifest: the retired-field warning is emitted once per file, and a clean manifest is silent', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    version: MANIFEST_VERSION, root, lead: 'lead',
    roles: { lead: {}, runner: { brief: 'r', tools: ['Read'] } },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const warned = [];
  const realWarn = console.warn;
  console.warn = (msg) => warned.push(String(msg));
  try {
    for (let i = 0; i < 5; i++) tm.loadManifest('shop');
  } finally { console.warn = realWarn; }
  assert.strictEqual(warned.length, 1, 'five loads of the same file warn ONCE, not five times');
  assert.match(warned[0], /runner\.tools/, 'ENTER: the one line is the retired-field warning under test');

  // A manifest carrying no retired field says nothing — the warn must not
  // become background noise every team pays on every resolve.
  const home2 = mkHome();
  const root2 = mkTmpRoot('proj-');
  mkTeam(home2, 'shop', {
    version: MANIFEST_VERSION, root: root2, lead: 'lead',
    roles: { lead: {}, runner: { brief: 'r', dispatch: 'worktree' } },
  });
  const tm2 = createTeamManifest({ fs, clodexHome: home2 });
  const warned2 = [];
  console.warn = (msg) => warned2.push(String(msg));
  let m2;
  try { m2 = tm2.loadManifest('shop'); } finally { console.warn = realWarn; }
  assert.deepStrictEqual(warned2, [], 'a clean current-version manifest is silent');
  assert.strictEqual(m2.roles.runner.dispatch, 'worktree', 'ENTER: the clean file really did load its role');
});

// `version`'s consumer, end to end: a legacy file warns until a mutator rewrites
// it clean, then goes quiet permanently. Without the migration the drop is merely
// suppressed; with it the system heals, which is the whole argument for the field
// existing at all under a rule that forbids declarations nothing reads.
//
// THE REAL SHAPE, not a convenient one. The v1 stock scaffold put the cut keys on
// `reviewer` — this fixture is the operator's own live team.json — and every
// mutator refuses the reserved roles. A migration that only cleans the role being
// edited can therefore never fire on the one file that motivated the warning:
// `reviewer` stays stale forever, `clean` stays false forever, and the mechanism
// is inert while claiming to be self-healing.
test('a mutator migrates EVERY role off the cut fields, including reserved ones, and stamps', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const file = path.join(home, 'teams', 'shop', 'team.json');
  mkTeam(home, 'shop', {
    root, lead: 'clodex',
    roles: {
      lead: { prompt: 'clodex-team-lead' },
      hand: { template: 'clodex-hand-seat', prompt: 'clodex-team-hand', ephemeral: true, worktree: true },
      // Reserved AND stale: unreachable by addRole, setRole, removeRole and
      // renameRole alike. If this role does not heal, nothing does.
      reviewer: { instantiate: 'subagent', prompt: 'clodex-team-reviewer', tools: ['Read', 'Grep', 'Glob'] },
      designer: { instantiate: 'session', ephemeral: true, template: 'fable-design' },
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    assert.strictEqual(tm.loadManifest('shop').version, 1, 'ENTER: starts as a version-1 file');
    const before = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.ok('tools' in before.roles.reviewer && 'instantiate' in before.roles.reviewer,
      'ENTER: the reserved role genuinely carries the cut keys on disk to begin with');
    // A mutation on an UNRELATED, non-reserved role: the migration must not
    // require touching the stale role, because the stale role cannot be touched.
    tm.setRole('shop', 'designer', { brief: 'designs things' });
  } finally { console.warn = realWarn; }

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.deepStrictEqual(onDisk.roles.reviewer, { prompt: 'clodex-team-reviewer' },
    'the RESERVED role healed: the cut keys left the file even though no mutator may address it');
  assert.deepStrictEqual(onDisk.roles.hand,
    { template: 'clodex-hand-seat', prompt: 'clodex-team-hand', dispatch: 'worktree' },
    'ephemeral is gone from hand; the worktree opt-in survived as the dispatch enum');
  assert.deepStrictEqual(onDisk.roles.designer,
    { template: 'fable-design', brief: 'designs things' },
    'the edited role took the patch and lost its cut keys');
  assert.strictEqual(onDisk.version, 3, 'and the file now declares the schema it was rewritten against');

  const warned = [];
  console.warn = (msg) => warned.push(String(msg));
  try { tm.loadManifest('shop'); } finally { console.warn = realWarn; }
  assert.deepStrictEqual(warned, [], 'the healed file is silent forever, not merely deduped for this process');
});

// The migration is NAMED, not derived. A hand-authored key outside the cut set is
// data we do not model but were never asked to delete — deriving the strip as
// "anything not in ROLE_KEYS" would turn a migration into data loss, and would
// also stamp a file that still carries something a reader drops.
test('the migration strips only the NAMED cut fields, leaving hand-authored keys and the stamp off', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const file = path.join(home, 'teams', 'shop', 'team.json');
  mkTeam(home, 'shop', {
    root, lead: 'lead',
    roles: { lead: {}, runner: { brief: 'r' }, other: { brief: 'o', tools: ['Read'], customField: 'keepme' } },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const realWarn = console.warn;
  console.warn = () => {};
  try { tm.setRole('shop', 'runner', { brief: 'r2' }); } finally { console.warn = realWarn; }

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.strictEqual(onDisk.roles.runner.brief, 'r2', 'ENTER: the edit landed');
  assert.deepStrictEqual(onDisk.roles.other, { brief: 'o', customField: 'keepme' },
    'the cut key went; the unmodeled hand-authored one stayed');
  assert.ok(!('version' in onDisk),
    'and the file does not claim to be migrated while it still carries a key every reader drops');
});

// The lead role specifically: `instantiate: subagent` on it was a hard throw.
test('loadManifest: a version-1 lead role with instantiate: subagent no longer throws', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', { root, lead: 'lead', roles: { lead: { instantiate: 'subagent' } } });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const realWarn = console.warn;
  console.warn = () => {};
  let m;
  try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }
  assert.strictEqual(m.name, 'shop', 'the team still resolves — a stale key must not take the team layer down');
  assert.ok(!('instantiate' in m.roles.lead), 'the key is dropped, not honored');
});

// Whole-object, not a field probe: normalizeRoleDef builds the def every
// downstream consumer reads, so a field that silently stops being emitted (or
// arrives undefined rather than false) reads as "not opted in" at every call
// site — indistinguishable from a real opt-out.
test('loadManifest: role dispatch normalizes to the enum, default standing', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    root, lead: 'lead',
    roles: {
      lead: {},
      hand: { dispatch: 'worktree' },
      helper: {},
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const m = tm.loadManifest('shop');
  assert.deepStrictEqual(m.roles.hand, {
    template: null, prompt: null, brief: null, dispatch: 'worktree', cwd: null, account: null, idleClear: null,
  }, 'opted-in role def in full');
  assert.deepStrictEqual(m.roles.helper, {
    template: null, prompt: null, brief: null, dispatch: 'standing', cwd: null, account: null, idleClear: null,
  }, 'absent dispatch is the STANDING string, not undefined — undefined reads as neither value at a consumer that compares');
  // An off-enum value is a loud manifest error, not a truthy opt-in:
  // `dispatch: "no"` must never enable the thing it plainly denies, and
  // `dispatch: true` must not be laundered by the boolean this replaced.
  for (const bad of ['no', true, 'Worktree']) {
    const h = mkHome();
    mkTeam(h, 'shop', { root, lead: 'lead', roles: { lead: {}, hand: { dispatch: bad } } });
    assert.throws(() => createTeamManifest({ fs, clodexHome: h }).loadManifest('shop'),
      /dispatch must be one of standing, spawn, worktree/, `dispatch: ${JSON.stringify(bad)} must throw`);
  }
});

// The regression that shipped and had to be caught against real data: migration
// runs on mutator WRITES, so a v2 team.json nobody edits is read by loadManifest
// exactly as it sits. If the READER does not understand the legacy key, every
// role that opted into a worktree dispatches to a standing seat instead — with
// no warning, because `standing` is a legitimate value. NO MUTATOR IS CALLED IN
// THIS TEST; that absence is the whole point.
test('loadManifest: an UNMIGRATED v2 `worktree: true` dispatches to a worktree without any write', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const file = path.join(home, 'teams', 'shop', 'team.json');
  mkTeam(home, 'shop', {
    version: 2,
    root, lead: 'lead',
    roles: {
      lead: { prompt: 'clodex-team-lead' },
      hand: { template: 'clodex-hand-seat', worktree: true },
      helper: { worktree: false },
      quiet: {},
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const realWarn = console.warn;
  console.warn = () => {};
  let m;
  try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }

  assert.strictEqual(m.roles.hand.dispatch, 'worktree',
    'an unmigrated opt-in must still dispatch to a worktree — otherwise merging this schema '
    + 'silently stops every live hand role getting a tree, which is the data loss the '
    + 'cut-outright option was rejected for');
  // The negatives keep this from being "always worktree": a role that opted OUT,
  // and one that never carried the key, must both read as standing.
  assert.strictEqual(m.roles.helper.dispatch, 'standing', '`worktree: false` reads as standing');
  assert.strictEqual(m.roles.quiet.dispatch, 'standing', 'a role without the key reads as standing');
  // A reserved role's stale opt-in is NOT honored, matching migrateRoles: it was
  // already inert at dispatch, so reading it now would invent an opt-in.
  assert.strictEqual(m.roles.lead.dispatch, 'standing', 'a reserved role never reads as a worktree role');

  // ENTER, asserted AFTER the load so it also proves the read did not rewrite:
  // the file must still be the untouched v2 fixture. A loadManifest that quietly
  // migrated on disk would make every assertion above true for the wrong reason.
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.strictEqual(onDisk.version, 2, 'ENTER: the file is still a v2 file — no write happened');
  assert.strictEqual(onDisk.roles.hand.worktree, true,
    'ENTER: the legacy key is still on disk and was READ, not migrated');
  assert.ok(!('dispatch' in onDisk.roles.hand), 'ENTER: nothing wrote the new key to the file');
});

// An explicit `dispatch` is the authority when both keys are present: the legacy
// read is a fallback for files that predate the enum, never an override of one.
test('loadManifest: an explicit dispatch wins over a stale `worktree` boolean', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', {
    version: 2, root, lead: 'lead',
    roles: {
      lead: {},
      // The contradiction a half-finished hand-edit leaves behind.
      hand: { worktree: true, dispatch: 'standing' },
      other: { worktree: false, dispatch: 'worktree' },
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const realWarn = console.warn;
  console.warn = () => {};
  let m;
  try { m = tm.loadManifest('shop'); } finally { console.warn = realWarn; }
  assert.strictEqual(m.roles.hand.dispatch, 'standing', 'the enum wins, not the legacy boolean');
  assert.strictEqual(m.roles.other.dispatch, 'worktree', 'and in the other direction too');
});

// The regression the version-3 migration exists to prevent. `worktree` is in
// CUT_ROLE_FIELDS, so the migration DELETES it; if that delete runs before the
// carry-over, every role that opted into a worktree silently becomes standing —
// no throw, no warning, and the only symptom is hands landing in the shared
// checkout weeks later.
test('v2 → v3: a role\'s `worktree: true` carries over to dispatch BEFORE the cut delete', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const file = path.join(home, 'teams', 'shop', 'team.json');
  mkTeam(home, 'shop', {
    version: 2,
    root, lead: 'lead',
    roles: {
      lead: { prompt: 'clodex-team-lead' },
      hand: { template: 'clodex-hand-seat', worktree: true },
      helper: { worktree: false },
      quiet: {},
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const before = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.strictEqual(before.roles.hand.worktree, true,
    'ENTER: the fixture is a v2 file whose hand role genuinely opted in on disk — without that key this test migrates nothing and every assertion below is vacuous');

  // Stubbed like every other v2-fixture test here: the load emits a real drop
  // line for the legacy keys, which is noise in the run output, not a finding.
  const realWarn = console.warn;
  console.warn = () => {};
  try { tm.setRole('shop', 'quiet', { brief: 'unrelated edit' }); } finally { console.warn = realWarn; }

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.deepStrictEqual(onDisk.roles.hand, { template: 'clodex-hand-seat', dispatch: 'worktree' },
    'the opt-in became the enum and the old key left the file');
  assert.deepStrictEqual(onDisk.roles.helper, {},
    '`worktree: false` migrates to ABSENT, not to an explicit "standing" — absent already reads as standing');
  assert.deepStrictEqual(onDisk.roles.quiet, { brief: 'unrelated edit' },
    'a role that never carried the key gains nothing');
  assert.strictEqual(onDisk.version, 3, 'the file declares the schema it was rewritten against');

  // The behavioural half: it is not enough that the KEY moved — the migrated
  // role must still resolve as a worktree role at the dispatch gate.
  const m = tm.loadManifest('shop');
  assert.strictEqual(m.roles.hand.dispatch, 'worktree',
    'the migrated hand role still dispatches to a worktree — this is the assertion the delete-before-carry bug fails');
  assert.strictEqual(m.roles.helper.dispatch, 'standing', 'the opted-out role reads as standing');
});

// Reserved roles were excluded at DISPATCH before this ticket, so `worktree: true`
// on lead/reviewer was already a claim that did nothing. Carrying it into a schema
// whose front door refuses to write it would migrate a lie into a stricter world.
test('v2 → v3: a reserved role\'s `worktree: true` is dropped, not carried', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const file = path.join(home, 'teams', 'shop', 'team.json');
  mkTeam(home, 'shop', {
    version: 2,
    root, lead: 'lead',
    roles: {
      lead: { worktree: true },
      reviewer: { worktree: true, prompt: 'clodex-team-reviewer' },
      hand: {},
    },
  });
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).roles.lead.worktree, true,
    'ENTER: the reserved role genuinely carries the opt-in on disk to begin with');

  tm.setRole('shop', 'hand', { brief: 'x' });

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.deepStrictEqual(onDisk.roles.lead, {}, 'lead lost the key without gaining a dispatch value');
  assert.deepStrictEqual(onDisk.roles.reviewer, { prompt: 'clodex-team-reviewer' },
    'reviewer likewise — its other fields are untouched');
  assert.strictEqual(tm.loadManifest('shop').roles.lead.dispatch, 'standing',
    'the reserved role reads as standing, which is what it already behaved as');
});

// The front door must refuse what the resolver already refuses, or team.json
// grows values that read as policy and do nothing.
test('addRole/setRole/createTeam refuse a worktree dispatch on a reserved role', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'lead' });

  assert.throws(() => tm.addRole('shop', 'reviewer', { dispatch: 'worktree', prompt: 'clodex-team-reviewer' }),
    /operator-owned|standing/, 'reviewer cannot be defined as a worktree role');
  assert.throws(() => tm.setRole('shop', 'lead', { dispatch: 'worktree' }),
    /operator-owned/, 'setRole bounces every reserved-role edit already');

  const home2 = mkHome();
  const root2 = mkTmpRoot('proj2-');
  assert.throws(() => createTeamManifest({ fs, clodexHome: home2 }).createTeam({
    name: 'shop2', root: root2, lead: 'lead', roles: { lead: { dispatch: 'worktree' } },
  }), /cannot dispatch to a worktree/, 'a brand-new file cannot be BORN naming lead a worktree role');

  // An ordinary role is the control: the refusal is about the reserved key, not
  // about the value, and a blanket refusal would pass every assertion above.
  const m = tm.addRole('shop', 'runner', { dispatch: 'worktree' });
  assert.strictEqual(m.roles.runner.dispatch, 'worktree', 'an ordinary role takes the value');
});

// t423 D3: the same refusal, stated as an INVERSION. `spawn` is the value the
// old `=== 'worktree'` check would have admitted — a one-shot ticket seat for
// lead or reviewer is inert-but-believed, which is the `type`/`tools` failure
// shape. The fourth-value case is the point of the inversion and is asserted
// with a value the enum does not know: the guard must refuse it BEFORE the enum
// gets a chance to, or a future widening of ROLE_DISPATCH_VALUES silently opens
// reserved roles to whatever was added.
test('a reserved role refuses a `spawn` dispatch too, and refuses by inversion', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'lead' });

  assert.throws(() => tm.addRole('shop', 'reviewer', { dispatch: 'spawn', prompt: 'clodex-team-reviewer' }),
    /operator-owned|standing/, 'reviewer cannot be defined as a spawn role');

  const home2 = mkHome();
  const root2 = mkTmpRoot('proj2-');
  assert.throws(() => createTeamManifest({ fs, clodexHome: home2 }).createTeam({
    name: 'shop2', root: root2, lead: 'lead', roles: { lead: { dispatch: 'spawn' } },
  }), /one-shot spawn seat|cannot dispatch/, 'a brand-new file cannot be BORN naming lead a spawn role');

  // The inversion itself: a value NO enum member matches must be refused by
  // assertDispatchAllowed on its own terms. createTeam's pickRoleKeys keeps
  // `dispatch`, and assertDispatchAllowed runs before any enum validation on
  // this path — so reaching the enum error instead would mean the guard let it by.
  const home3 = mkHome();
  const root3 = mkTmpRoot('proj3-');
  assert.throws(() => createTeamManifest({ fs, clodexHome: home3 }).createTeam({
    name: 'shop3', root: root3, lead: 'lead', roles: { lead: { dispatch: 'some-future-value' } },
  }), /one-shot spawn seat|cannot dispatch/,
  'an unknown value on a reserved role is refused by the guard, not merely by the enum');

  // Controls, both directions: an ordinary role takes `spawn`, and a reserved
  // role still takes an EXPLICIT `standing` — a guard that refused everything
  // would satisfy all three throws above.
  assert.strictEqual(tm.addRole('shop', 'runner', { dispatch: 'spawn' }).roles.runner.dispatch, 'spawn',
    'an ordinary role takes spawn');
  const home4 = mkHome();
  const root4 = mkTmpRoot('proj4-');
  const born = createTeamManifest({ fs, clodexHome: home4 }).createTeam({
    name: 'shop4', root: root4, lead: 'lead', roles: { lead: { dispatch: 'standing' } },
  });
  assert.strictEqual(born.roles.lead.dispatch, 'standing',
    'an explicit standing on a reserved role is still allowed — the refusal is about non-standing values');
});

// The legacy key is readable on the LOAD path but must never enter through a
// WRITE. pickRoleKeys drops it and emits no `dispatch`, so without this throw the
// call stores a STANDING role and answers {ok:true} — the caller's opt-in
// discarded with no error anywhere, which is the exact failure shape this ticket
// exists to end.
test('addRole refuses the legacy `worktree` key rather than silently dropping it', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'lead' });

  assert.throws(() => tm.addRole('shop', 'runner', { worktree: true }),
    /"worktree" was replaced by "dispatch"/,
    'the refusal names the replacement — a bare "unknown field" would leave the caller guessing');
  // `worktree: false` is refused too: it is equally a caller believing in a key
  // that no longer exists, and accepting it would teach that the key still works.
  assert.throws(() => tm.addRole('shop', 'runner2', { worktree: false }),
    /"worktree" was replaced by "dispatch"/);
  // Nothing was written by either refusal.
  const raw = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.ok(!raw.roles.runner && !raw.roles.runner2, 'the refused roles did not land on disk');

  // The control: the same intent spelled the new way succeeds, so the throw is
  // about the dead key and not about worktree dispatch in general.
  assert.strictEqual(tm.addRole('shop', 'runner', { dispatch: 'worktree' }).roles.runner.dispatch, 'worktree');
});

test('setRole refuses an off-enum dispatch, naming the field', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'lead' });
  tm.addRole('shop', 'runner', {});
  assert.throws(() => tm.setRole('shop', 'runner', { dispatch: 'sometimes' }),
    /dispatch must be one of standing, spawn, worktree/);
  // And the legitimate values land, both directions — a refusal that also
  // refused the good values would satisfy the throw above.
  assert.strictEqual(tm.setRole('shop', 'runner', { dispatch: 'worktree' }).roles.runner.dispatch, 'worktree');
  assert.strictEqual(tm.setRole('shop', 'runner', { dispatch: 'standing' }).roles.runner.dispatch, 'standing');
});

test('loadManifest rejects bad shapes with pointed errors', () => {
  const home = mkHome();
  const tm = createTeamManifest({ fs, clodexHome: home });
  let i = 0;
  for (const [manifest, rx] of [
    ['not json {', /not valid JSON/],
    [[], /must be an object/],
    [{ lead: 'lead', roles: {} }, /"root" must be an absolute path/],       // missing root
    [{ root: 'relative/path', lead: 'lead', roles: {} }, /"root" must be an absolute path/],
    [{ root: '/p', roles: {} }, /"lead" must be a seat name/],
    [{ root: '/p', lead: 'x y', roles: {} }, /"lead" must be a seat name/],
    [{ root: '/p', lead: 'lead', roles: [] }, /"roles" must be an object/],
    [{ root: '/p', lead: 'lead', roles: { dev: {} } }, /roles must include a "lead" role/],
    [{ root: '/p', lead: 'lead', roles: { lead: {}, 'bad name': {} } }, /role name "bad name"/],
    [{ root: '/p', lead: 'lead', roles: { lead: { template: 42 } } }, /template must be a string/],
    [{ root: '/p', lead: 'lead', roles: { lead: { prompt: 42 } } }, /prompt must be a string/],
    [{ root: '/p', lead: 'lead', roles: { lead: { brief: 42 } } }, /brief must be a string/],
    [{ root: '/p', lead: 'lead', roles: { lead: { dispatch: 'yes' } } }, /dispatch must be one of standing, spawn, worktree/],
    // NOTE: the five cut fields are NOT here. A bad value on a key the schema no
    // longer models is dropped with a warning, not thrown — see the version-1
    // compatibility tests above. Adding a throw back here would take the team
    // layer down on exactly the old files that motivated the drop.
    //
    // NOTE: watchdogMs no longer THROWS on a bad value — it's CLAMPED at consume
    // (T29 C3): a hand-written bad value must never break a team's resolution.
    // See the dedicated clamp test below.
  ]) {
    const name = `bad-${i++}`;
    mkTeam(home, name, manifest);
    assert.throws(() => tm.loadManifest(name), rx, JSON.stringify(manifest));
  }
});

test('loadManifest on a missing manifest names the path', () => {
  const home = mkHome();
  mkTeam(home, 'empty', undefined); // dir exists, no team.json
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.throws(() => tm.loadManifest('empty'), /no team manifest at .*team\.json/);
});

test('cwdInProject: membership is root-or-under, not prefix-string', () => {
  const tm = createTeamManifest({ fs, clodexHome: mkHome() });
  assert.ok(tm.cwdInProject('/a/b', '/a/b'));
  assert.ok(tm.cwdInProject('/a/b/c/d', '/a/b'));
  assert.ok(!tm.cwdInProject('/a/bb', '/a/b')); // prefix trap
  assert.ok(!tm.cwdInProject('/a', '/a/b'));
  assert.ok(!tm.cwdInProject(null, '/a/b'));
  assert.ok(!tm.cwdInProject('/a/b', null));
});

// --- worktree membership -----------------------------------------------------
// A team is a REPOSITORY, not a path. git's default worktree location is a
// SIBLING of the repo (`<repo>/../<repo>-<branch>`), so pure path containment
// excluded every worktree — a seat working in one fell off its team, and the
// lead saw "no live seat yet", a timing message for a membership fault.
// Real git is required (not a fixture) because the thing under test is the exact
// on-disk shape git writes: a `.git` FILE holding `gitdir: <main>/.git/worktrees/<id>`.

const { execFileSync } = require('child_process');

function mkRepoWithWorktree() {
  const base = mkTmpRoot('wt-team-');
  // Real paths: macOS /tmp is a symlink to /private/tmp, and git writes the
  // RESOLVED path into the .git file. Comparing against the unresolved one would
  // fail for a reason that has nothing to do with membership.
  const root = fs.realpathSync(base);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (...args) => execFileSync('git', ['-C', repo, ...args], {
    timeout: 30000, killSignal: 'SIGKILL',
    stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  });
  g('init', '-q');
  g('commit', '-q', '--allow-empty', '-m', 'init');
  g('worktree', 'add', '-q', path.join(root, 'wt-a'), '-b', 'feat-a');
  return { root, repo, worktree: path.join(root, 'wt-a') };
}

test('cwdInProject: a git worktree of the repo is ON the team, and a foreign repo is not', () => {
  const { root, repo, worktree } = mkRepoWithWorktree();
  const tm = createTeamManifest({ fs, clodexHome: mkHome() });

  // ENTER: the fixture must have produced git's linked-worktree shape (a .git
  // FILE, not a dir). If git ever changed this, every assertion below would still
  // pass for the wrong reason — the walk would find nothing and fall through.
  assert.ok(fs.lstatSync(path.join(worktree, '.git')).isFile(),
    'ENTER: linked worktree must carry a .git FILE — the fixture built the wrong shape');

  assert.ok(tm.cwdInProject(worktree, repo), 'a worktree of the repo is on the team');
  const deep = path.join(worktree, 'deep', 'er');
  fs.mkdirSync(deep, { recursive: true });
  assert.ok(tm.cwdInProject(deep, repo), 'a SUBDIR of a worktree resolves too');

  // The negatives are what keep this from being "return true": the worktree's own
  // parent holds both trees, and an unrelated repo must not join by proximity.
  assert.ok(!tm.cwdInProject(root, repo), 'the shared parent is not a member');
  assert.ok(!tm.cwdInProject(worktree, path.join(root, 'other-repo')),
    'a worktree does not join a DIFFERENT repo that merely sits nearby');

  fs.rmSync(root, { recursive: true, force: true });
});

test('cwdInProject: a worktree resolves onto a team whose root is spelled through a symlink', () => {
  const { root } = mkRepoWithWorktree();
  const linkRoot = mkTmpRoot('cwdlink-');
  const alias = path.join(linkRoot, 'alias');
  fs.symlinkSync(root, alias);
  const tm = createTeamManifest({ fs, clodexHome: mkHome() });
  const gitFile = path.join(alias, 'wt-a', '.git');
  assert.ok(fs.lstatSync(gitFile).isFile(), 'ENTER: the worktree carries a .git FILE');
  const gitdir = /^\s*gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(gitFile, 'utf-8'))[1];
  assert.ok(!gitdir.startsWith(alias), 'ENTER: git wrote the resolved path, not the alias');
  assert.ok(tm.cwdInProject(path.join(alias, 'wt-a'), path.join(alias, 'repo')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('cwdInProject: a plain directory containing a .git FILE does not smuggle membership', () => {
  const tm = createTeamManifest({ fs, clodexHome: mkHome() });
  const root = fs.realpathSync(mkTmpRoot('wt-fake-'));
  const repo = path.join(root, 'repo');
  const impostor = path.join(root, 'impostor');
  fs.mkdirSync(repo); fs.mkdirSync(impostor);
  // A `.git` file whose gitdir is NOT under .git/worktrees/ — a submodule points
  // this way. It must not resolve to a main checkout.
  fs.writeFileSync(path.join(impostor, '.git'), `gitdir: ${path.join(repo, '.git', 'modules', 'x')}\n`);
  assert.ok(!tm.cwdInProject(impostor, repo), 'a submodule-shaped .git file is not a worktree');
  fs.writeFileSync(path.join(impostor, '.git'), 'not a gitdir line at all\n');
  assert.ok(!tm.cwdInProject(impostor, repo), 'an unparseable .git file resolves to nothing');
  fs.rmSync(root, { recursive: true, force: true });
});

// --- spawn-time team context (matchSeatRole + formatTeamBlock) --------------
// The pure pieces behind session-manager's spawn-time injection, ROLE-KEYED
// schema: bind a seat to its role (the lead SEAT → `lead` role; other seats via
// the `<team>-<role>` convention with `-N` collision stripping), and render the
// per-seat-invariant identity block (roster listing moved OUT to a data message).

const teamFixture = () => ({
  name: 'shop', root: '/Users/me/shop', lead: 'boss',
  roles: {
    lead: { template: 'fable-lead', prompt: null, brief: null, dispatch: 'standing' },
    hand: { template: null, prompt: null, brief: null, dispatch: 'standing' },
    reviewer: { template: 'sonnet-review', prompt: null, brief: null, dispatch: 'standing' },
  },
});

test('matchSeatRole: lead seat, <team>-<role> convention, -N suffix, non-member', () => {
  const team = teamFixture();
  assert.strictEqual(matchSeatRole(team, 'boss'), 'lead');          // lead SEAT → lead role
  assert.strictEqual(matchSeatRole(team, 'shop-hand'), 'hand');     // <team>-<role>
  assert.strictEqual(matchSeatRole(team, 'shop-hand-2'), 'hand');   // -N collision suffix stripped
  assert.strictEqual(matchSeatRole(team, 'shop-reviewer'), 'reviewer');
  assert.strictEqual(matchSeatRole(team, 'hand'), null);            // bare role name is NOT a member
  assert.strictEqual(matchSeatRole(team, 'shop-nobody'), null);     // derived key names no role
  assert.strictEqual(matchSeatRole(team, 'random-seat'), null);     // no prefix, not the lead
  assert.strictEqual(matchSeatRole(null, 'boss'), null);
  assert.strictEqual(matchSeatRole(team, ''), null);
});

// F008. The test above ENUMERATES seat-name forms, and the enumeration reads as
// coverage — but `<team>-<role>N` (no hyphen) is not in it, and that was the
// form that resolved to nothing while looking perfectly conventional. What the
// suffix rule structurally EXCLUDES is the question; these are the exclusions.
test('matchSeatRole: a numeric suffix strips with or without a separator, and an exact role name wins (F008)', () => {
  const team = teamFixture();
  assert.strictEqual(matchSeatRole(team, 'shop-hand2'), 'hand');    // the form that used to vanish
  assert.strictEqual(matchSeatRole(team, 'shop-hand12'), 'hand');
  assert.strictEqual(matchSeatRole(team, 'shop-hand_4'), 'hand');
  assert.strictEqual(matchSeatRole(team, 'shop-hand-3'), 'hand');   // the form that already worked, unbroken

  // A NON-numeric tail names a different thing. Resolution must not guess: the
  // `-wire` scheme was proposed as the workaround for this very bug and has the
  // identical defect, which is worth pinning so it stays a null and not a
  // surprise `hand`.
  assert.strictEqual(matchSeatRole(team, 'shop-hand-wire'), null);
  assert.strictEqual(matchSeatRole(team, 'shop-2'), null);          // digits only: no key left

  // `-rN` is the one LETTERED tail that strips, and only ahead of the numeric
  // one: a ticket's reviewer is `<team>-reviewer-<ticket>-r<round>`, so both
  // tails must go or the key keeps the ticket number and resolves to nothing.
  // A role-less reviewer drops off the roster, loses its role prompt and slips
  // past the fail-CLOSED _roleInUse guard.
  assert.strictEqual(matchSeatRole(team, 'shop-reviewer-337-r1'), 'reviewer');
  assert.strictEqual(matchSeatRole(team, 'shop-reviewer-337-r12'), 'reviewer');
  assert.strictEqual(matchSeatRole(team, 'shop-hand-337-r2'), 'hand');
  // Still only DIGITS after the `r`, and still not a general escape.
  assert.strictEqual(matchSeatRole(team, 'shop-reviewer-337-rx'), null);
  assert.strictEqual(matchSeatRole(team, 'shop-r1'), null);         // the round alone is no key

  // A role may legitimately end in a digit. Stripping first would resolve its
  // own seat to a DIFFERENT role, which is worse than not resolving at all.
  const digitRole = teamFixture();
  digitRole.roles.hand2 = { template: null, prompt: null, brief: null, dispatch: 'standing' };
  assert.strictEqual(matchSeatRole(digitRole, 'shop-hand2'), 'hand2');
  assert.strictEqual(matchSeatRole(digitRole, 'shop-hand2-2'), 'hand2');
  assert.strictEqual(matchSeatRole(digitRole, 'shop-hand3'), 'hand');

  // Roles come from JSON.parse, so the roles object carries Object's prototype:
  // a membership test that walks it would hand back a role that is a function.
  assert.strictEqual(matchSeatRole(team, 'shop-toString'), null);
  assert.strictEqual(matchSeatRole(team, 'shop-constructor'), null);
});

test('formatTeamBlock: shrunk identity block with role match (lead seat)', () => {
  const block = formatTeamBlock(teamFixture(), 'boss');
  assert.match(block, /^# Team$/m);
  assert.match(block, /^You are on team shop \(root \/Users\/me\/shop\)\. Your role: lead\.$/m);
  // The roster listing moved OUT — no "Roles:" line in the invariant block.
  assert.ok(!/Roles:/.test(block), 'roster listing no longer in the system-prompt block');
  // And so did the seat name, in BOTH the places it used to appear: this block
  // must be per-role constant, being the tail of the append channel for ticket
  // seats and, for the lead, the text preceding the role prompt — so a per-seat
  // token there is unshareable either way. Asserted as an absence of the name
  // itself, not of one phrasing, so a reworded line that reintroduces it still
  // fails.
  assert.ok(!block.includes('boss'), 'the seat name is not in the cache-stable block');
  // The block DOES carry an invocation, and carrying it is the point: a codex
  // seat's boot roster is a dm, so a context reset discards it while this block
  // survives in the cached model_instructions_file. What the block must not
  // carry is the SEAT NAME, so the payload here is the name-free placeholder
  // form; the concrete named one is the hook roster's, pinned separately.
  assert.ok(block.includes('[agent:exec clodex-team] {"action":"roster","agent":"<your name>"}'),
    'the block carries the name-free roster invocation, so it survives a reset with the block');
});

test('formatTeamBlock: role match via the <team>-<role> naming convention', () => {
  const block = formatTeamBlock(teamFixture(), 'shop-hand');
  assert.match(block, /You are on team shop/);
  assert.match(block, /Your role: hand\./);
  assert.ok(!block.includes('shop-hand'), 'the resolving seat name never reaches the output');
});

test('formatTeamBlock: a seat that matches no role reports the none-case', () => {
  const block = formatTeamBlock(teamFixture(), 'wanderer');
  assert.match(block, /Your role: none — not a manifest role/);
});

// THE property, stated as bytes rather than as an absence of one substring:
// two seats of the same role must produce an IDENTICAL block. What that is
// worth, measured: for seats whose role prompt rides --system-prompt-file (all
// ticket seats) the block is the TAIL of the append channel, so the ~180 bytes
// of the block itself are the whole saving and nothing trails it to strand.
// Where that append is NOT skipped, the concatenation strands the whole role
// prompt behind a varying token instead.
// strictEqual on the whole string, not a regex: a regex can only forbid the
// forms someone thought to forbid.
test('formatTeamBlock: same-role seats render BYTE-IDENTICAL blocks', () => {
  const t = teamFixture();
  // Convention-named siblings, the shape the spawn loop actually produces.
  assert.strictEqual(formatTeamBlock(t, 'shop-hand-503'), formatTeamBlock(t, 'shop-hand-504'));
  // And the bare role name resolves to the same role, so it must match too.
  assert.strictEqual(formatTeamBlock(t, 'shop-hand'), formatTeamBlock(t, 'shop-hand-504'));
  // The literal that distinguishes this case from the ones above: proving the
  // blocks are equal is worthless if they are equal by being empty or by having
  // lost the role, so pin the exact bytes once.
  assert.strictEqual(formatTeamBlock(t, 'shop-hand-503'),
    '# Team\n'
    + 'You are on team shop (root /Users/me/shop). Your role: hand.\n'
    + 'Team composition arrives in your context. Ground truth on demand: '
    + '[agent:exec clodex-team] {"action":"roster","agent":"<your name>"}');
  // DIFFERENT roles must still differ — an implementation that returned one
  // constant for everything would satisfy every assertion above.
  assert.notStrictEqual(formatTeamBlock(t, 'shop-hand'), formatTeamBlock(t, 'shop-reviewer'));
});

// The exact caller expression session-manager uses at the spawn callsite:
// resolveTeam(cwd) → a block when the cwd is inside a team root, '' when not.
test('spawn-callsite: block present when cwd-in-team, absent when not', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });

  const block = (cwd, name) => {
    const team = tm.resolveTeam(cwd);
    return team ? formatTeamBlock(team, name) : '';
  };
  // cwd inside the team root → a real block naming the team + resolved role.
  const inside = block(path.join(root, 'src'), 'shop-reviewer');
  assert.match(inside, /# Team/);
  assert.match(inside, /on team shop/);
  assert.match(inside, /Your role: reviewer/);
  // cwd on no team → empty string (the concat at the callsite becomes a no-op).
  assert.strictEqual(block('/elsewhere/entirely', 'shop-reviewer'), '');
});

// --- spawn-callsite: role prompt appended after the team block --------------
// Models session-manager's assembly EXACTLY: resolveTeam → formatTeamBlock,
// then when the matched role names a `prompt` library entry, read
// ~/.clodex/library/prompts/system/<name>.md (REGISTRY_DIR) best-effort and
// append it AFTER the block. Order is team block ("who you're with") then role
// prompt ("how you operate"); a missing/unreadable prompt file is skipped
// silently and the block still stands.
test('spawn-callsite: role prompt rides after the team block, best-effort', () => {
  const home = mkHome();
  const registryDir = mkTmpRoot('reg-');
  const root = mkTmpRoot('proj-');
  // A team whose reviewer role names a prompt, plus a dev role that names none.
  mkTeam(home, 'shop', {
    root, lead: 'lead',
    roles: {
      lead: { template: 'fable-lead' },
      dev: { template: null }, // no prompt
      reviewer: { template: 'sonnet-review', prompt: 'clodex-team-reviewer' },
      ghost: { prompt: 'no-such-prompt' }, // names a prompt whose file is absent
    },
  });
  // Seed just the reviewer prompt into the fake library.
  const sysDir = path.join(registryDir, 'library', 'prompts', 'system');
  fs.mkdirSync(sysDir, { recursive: true });
  fs.writeFileSync(path.join(sysDir, 'clodex-team-reviewer.md'), 'REVIEWER STANDING PROMPT');
  const tm = createTeamManifest({ fs, clodexHome: home });

  // The exact assembly session-manager runs at the spawn callsite.
  const assemble = (cwd, name) => {
    const team = tm.resolveTeam(cwd);
    if (!team) return '';
    let teamBlock = formatTeamBlock(team, name);
    const role = matchSeatRole(team, name);
    const def = role ? team.roles[role] : null;
    if (def && def.prompt) {
      try {
        const promptFile = path.join(registryDir, 'library', 'prompts', 'system', `${def.prompt}.md`);
        const rolePrompt = fs.readFileSync(promptFile, 'utf-8');
        if (rolePrompt) teamBlock = `${teamBlock}\n\n${rolePrompt}`;
      } catch { /* skip — block still stands */ }
    }
    return teamBlock;
  };

  // (a) role WITH a prompt → block first, then the prompt content after it.
  const withPrompt = assemble(path.join(root, 'src'), 'shop-reviewer');
  assert.match(withPrompt, /# Team/);
  assert.match(withPrompt, /Your role: reviewer/);
  assert.match(withPrompt, /REVIEWER STANDING PROMPT$/);
  assert.ok(withPrompt.indexOf('# Team') < withPrompt.indexOf('REVIEWER STANDING PROMPT'),
    'team block precedes the role prompt');

  // (b) role WITHOUT a prompt → team block only, no prompt content appended.
  const noPrompt = assemble(path.join(root, 'src'), 'shop-dev');
  assert.match(noPrompt, /Your role: dev/);
  assert.ok(!noPrompt.includes('REVIEWER STANDING PROMPT'));
  assert.strictEqual(noPrompt, formatTeamBlock(tm.resolveTeam(root), 'shop-dev'),
    'no-prompt role assembles to exactly the team block');

  // (c) role names a prompt whose FILE is missing → block still present, no throw.
  const missing = assemble(path.join(root, 'src'), 'shop-ghost');
  assert.match(missing, /# Team/);
  assert.match(missing, /Your role: ghost/);

  // (d) off-manifest seat → unchanged: team block only, no prompt read at all.
  const offManifest = assemble(path.join(root, 'src'), 'wanderer');
  assert.match(offManifest, /Your role: none — not a manifest role/);
  assert.ok(!offManifest.includes('REVIEWER STANDING PROMPT'));
});

// --- createTeam: the front door's write path -------------------------------
test('createTeam writes the default manifest and adopts the lead seat', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  const team = tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  // Returned manifest: lead SEAT adopted, default lead + hand + reviewer roles
  // present (T26 scaffold — a fresh team is briefed out of the box).
  assert.strictEqual(team.name, 'shop');
  assert.strictEqual(team.root, path.resolve(root));
  assert.strictEqual(team.lead, 'clodex');
  assert.strictEqual(team.roles.lead.prompt, 'clodex-team-lead');
  assert.ok(team.roles.lead.brief, 'lead gets a stock brief');
  assert.strictEqual(team.roles.hand.prompt, 'clodex-team-hand');
  assert.strictEqual(team.roles.reviewer.prompt, 'clodex-team-reviewer');
  // The reviewer's read-only cap is REVIEWER_TOOL_CAP in session-manager, a code
  // constant on the one spawn path that can enforce it. A scaffolded `tools:`
  // here restated it as data the manifest looked authoritative over and wasn't.
  assert.ok(!('tools' in team.roles.reviewer), 'the cap is code, not a scaffolded field');
  assert.strictEqual(team.version, 3, 'a freshly written manifest carries the current version');
  // The lead SEAT binds to the lead role; <team>-<role> seats bind hand/reviewer.
  assert.strictEqual(matchSeatRole(team, 'clodex'), 'lead');
  assert.strictEqual(matchSeatRole(team, 'shop-hand'), 'hand');
  assert.strictEqual(matchSeatRole(team, 'shop-reviewer'), 'reviewer');
  // On-disk it's valid JSON and re-loads identically (atomic write left no tmp).
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.strictEqual(onDisk.lead, 'clodex');
  assert.deepStrictEqual(
    fs.readdirSync(path.join(home, 'teams', 'shop')).filter((f) => f.startsWith('.')),
    [], 'no leftover .tmp file after the atomic rename',
  );
});

test('createTeam honors caller-supplied roles over the default scaffold', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  // A caller passing its own non-empty roles map wins — the scaffold defaults
  // (hand + reviewer tools) must NOT be merged in.
  const team = tm.createTeam({
    name: 'shop', root, lead: 'clodex',
    roles: { lead: { prompt: 'my-lead' }, runner: { prompt: 'my-runner' } },
  });
  assert.strictEqual(team.roles.lead.prompt, 'my-lead');
  assert.strictEqual(team.roles.runner.prompt, 'my-runner');
  assert.ok(!('hand' in team.roles), 'scaffold hand not injected when caller supplies roles');
  assert.ok(!('reviewer' in team.roles), 'scaffold reviewer not injected when caller supplies roles');
  // An empty roles map falls back to the default scaffold (not honored as "no roles").
  const root2 = mkTmpRoot('proj-');
  const team2 = tm.createTeam({ name: 'shop2', root: root2, lead: 'clodex2', roles: {} });
  assert.strictEqual(team2.roles.hand.prompt, 'clodex-team-hand', 'empty roles → default scaffold');
});

test('createTeam refuses a duplicate name, a duplicate exact root, and a bad name', () => {
  const home = mkHome();
  const rootA = mkTmpRoot('proj-');
  const rootB = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root: rootA, lead: 'clodex' });
  // (1) duplicate team name.
  assert.throws(() => tm.createTeam({ name: 'shop', root: rootB, lead: 'x' }), /already exists/);
  // (2) duplicate EXACT root (a different name, same root) — nesting would be OK.
  assert.throws(() => tm.createTeam({ name: 'other', root: rootA, lead: 'x' }), /already owns root/);
  // A nested (deeper) root is fine — resolveTeam's deepest-root rule disambiguates.
  assert.doesNotThrow(() => tm.createTeam({ name: 'nested', root: path.join(rootA, 'sub'), lead: 'x' }));
  // (3) team name off the session charset.
  assert.throws(() => tm.createTeam({ name: 'bad name', root: rootB, lead: 'x' }), /must match/);
});

test('the stock lead def names the shipped lead template, and createTeam records it', () => {
  // The spawn path falls back to DEFAULT_LEAD_TEMPLATE when the role has no
  // template, so the constant alone gives a working lead. Recording it is what
  // makes the roster and team.json SHOW the shape, the way `hand` already does.
  assert.strictEqual(STOCK_ROLE_DEFS.lead.template, 'clodex-team-lead');
  const tplFile = path.join(__dirname, '..', 'resources', 'library', 'templates',
    `${STOCK_ROLE_DEFS.lead.template}.json`);
  assert.ok(fs.existsSync(tplFile), 'a stock def naming a template that does not ship is a role pointing at nothing');
  // Fixed key order: addRole's no-op check compares JSON.stringify of two
  // normalized defs, so a reordering here would break equality.
  assert.deepStrictEqual(Object.keys(STOCK_ROLE_DEFS.lead), ['prompt', 'brief', 'template']);
  assert.deepStrictEqual(Object.keys(STOCK_ROLE_DEFS.hand), ['prompt', 'brief', 'template', 'dispatch'],
    't865: the hand is dispatched per ticket into its own worktree on EVERY team');

  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'shop-lead' });
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.strictEqual(onDisk.roles.lead.template, 'clodex-team-lead',
    'a team created from now on carries the lead template on disk');
  assert.strictEqual(tm.loadManifest('shop').roles.lead.template, 'clodex-team-lead',
    'and it survives the load-time normalization');
});

// --- addRole: the join path (no-op-if-equal / refuse-if-differs) ------------
test('addRole appends a new role, no-ops on an identical def, refuses a divergent one', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });

  // First hand joins → the `hand` role is appended from the stock def.
  let team = tm.addRole('shop', 'hand', { ...STOCK_ROLE_DEFS.hand });
  assert.ok(team.roles.hand, 'hand role added');
  assert.strictEqual(team.roles.hand.prompt, 'clodex-team-hand');
  assert.strictEqual(matchSeatRole(team, 'shop-hand'), 'hand');

  // Second hand joins with the SAME def → no-op, no throw, role unchanged.
  assert.doesNotThrow(() => { team = tm.addRole('shop', 'hand', { ...STOCK_ROLE_DEFS.hand }); });
  assert.strictEqual(team.roles.hand.prompt, 'clodex-team-hand');

  // A join that would REDEFINE an existing role is refused — joins never mutate.
  assert.throws(
    () => tm.addRole('shop', 'hand', { prompt: 'something-else' }),
    /already exists on team "shop" with a different definition/,
  );

  // A bad def field still throws through the shared schema, naming the file.
  assert.throws(() => tm.addRole('shop', 'runner', { brief: 42 }), /brief must be a string/);
  // Adding to a missing team throws.
  assert.throws(() => tm.addRole('nope', 'hand', {}), /no team manifest/);
});

// --- addRole guards: C1 (MF1) never mints an operator-owned key; C4 (MF2) ----
// pins template to a bare NAME. The join path re-rides the stock reviewer def
// (no-op-if-equal), but an absent reserved key must never be CREATED by a
// lead-supplied def — the spec's C1 attack via a hand-deleted key.
test('addRole refuses to MINT lead/reviewer when the key is absent (C1), no-ops a matching stock re-join', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  const file = path.join(home, 'teams', 'shop', 'team.json');

  // A re-join of the stock reviewer def that's ALREADY on disk is a no-op (the
  // existing-and-equal branch), NOT a mint — must not be blocked by the C1 guard.
  // The `tools` here is a version-1 caller (an older clodex-team, a stale script)
  // re-riding the stock def: it must still resolve to the no-op, since the cut key
  // normalizes away on both sides rather than making the defs differ.
  const stockReviewer = { ...STOCK_ROLE_DEFS.reviewer, tools: ['Read', 'Grep', 'Glob'] };
  assert.doesNotThrow(() => tm.addRole('shop', 'reviewer', stockReviewer));

  // Hand-delete the reviewer key (team.json is agent-writable; loadManifest only
  // REQUIRES `lead`), then a lead-authored role-add tries to forge it → REFUSED.
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  delete raw.roles.reviewer;
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  assert.throws(
    () => tm.addRole('shop', 'reviewer', { prompt: 'rubber-stamp' }),
    /operator-owned topology/,
    'minting an absent reviewer key is the C1 attack — refused',
  );
  // Symmetric guard on lead (a hand-deleted lead already fails loadManifest, but
  // the mint refusal is symmetric). Re-load a manifest missing lead is invalid,
  // so re-add lead to a fresh team and prove the mint refusal fires the same way.
  const raw2 = JSON.parse(fs.readFileSync(file, 'utf-8'));
  raw2.roles.reviewer = stockReviewer; // restore so loadManifest is valid again
  delete raw2.roles.lead;              // ...but now lead is gone
  fs.writeFileSync(file, JSON.stringify(raw2, null, 2));
  // loadManifest itself now throws (required lead) — addRole surfaces that first.
  assert.throws(() => tm.addRole('shop', 'lead', { prompt: 'x' }), /roles must include a "lead" role|operator-owned topology/);
});

test('addRole (C4/MF2) rejects a template that is not a bare library-template NAME', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  // A path-shaped template (what the \S+ scanner token would let through) is refused.
  assert.throws(() => tm.addRole('shop', 'runner', { template: '/tmp/evil.json' }), /template must be a library-template name/);
  assert.throws(() => tm.addRole('shop', 'runner', { template: 'bad name!' }), /template must be a library-template name/);
  // A bare NAME is accepted.
  const team = tm.addRole('shop', 'runner', { template: 'fable-lead', brief: 'r' });
  assert.strictEqual(team.roles.runner.template, 'fable-lead');
});

// F008's successor. `tools` was enforced on ONE role and inert everywhere else,
// and the apparatus that managed that lie (the empty-array guard, the addRole
// refusal) existed only because the field did. The field is gone: a hand-authored
// `tools` is now dropped like any other unmodeled key, and the reviewer's cap is
// code. What must NOT come back is a stored allowlist that reads as a restriction
// and enforces nothing.
test('a hand-authored role `tools` is dropped, never stored as a restriction', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });

  // addRole no longer bounces it — the def normalizes without the key at all.
  const team = tm.addRole('shop', 'runner', { brief: 'a runner', tools: ['Read'] });
  assert.deepStrictEqual(team.roles.runner, {
    template: null, prompt: null, brief: 'a runner', dispatch: 'standing', cwd: null, account: null, idleClear: null,
  }, 'the normalized def carries no tools key in any form');

  // ON DISK, which is the claim in this test's title and the only one that
  // matters: normalizing on the way OUT would leave `"tools": ["Read"]` in
  // team.json, dropped by every reader and believed by every author. Asserting
  // the return alone reads right past that — the refusal this replaced existed
  // precisely to keep the bytes off the file.
  const file = path.join(home, 'teams', 'shop', 'team.json');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.ok(onDisk.roles && onDisk.roles.runner, 'ENTER: the role reached the file');
  assert.deepStrictEqual(onDisk.roles.runner, { brief: 'a runner' },
    'the WHOLE stored def: only the schema keys the caller supplied, with no tools in any form');

  // The reviewer likewise declares none: its cap is REVIEWER_TOOL_CAP in code.
  assert.ok(!('tools' in team.roles.reviewer), 'the reviewer cap is not a manifest field');
  assert.ok(!('tools' in onDisk.roles.reviewer), 'nor does the scaffold write one');
});

// createTeam is the other verbatim write: a caller-supplied roles map went to
// disk unfiltered, so a team could be BORN carrying the fields addRole refuses.
test('createTeam picks caller roles down to the schema before writing', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({
    name: 'shop',
    root,
    lead: 'clodex',
    roles: {
      lead: { prompt: 'clodex-team-lead', instantiate: 'session' },
      runner: { brief: 'r', tools: ['Read'], type: 'codex', standing: 's', invented: 1 },
    },
  });
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.ok(onDisk.roles && onDisk.roles.runner, 'ENTER: the caller roles reached the file');
  assert.deepStrictEqual(onDisk.roles.lead, { prompt: 'clodex-team-lead' });
  assert.deepStrictEqual(onDisk.roles.runner, { brief: 'r' });
});

// --- setRole / removeRole / renameRole: T29 Layer A metadata mutators -------
// Pure JSON edits with the C1/C4/C6 guards. C5 (seat fail-close) is Slice 2.
test('setRole edits the editable fields, ignores everything else, preserves unmodeled raw', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.addRole('shop', 'runner', { prompt: 'old-runner', brief: 'old brief' });
  // Hand-author a field the module doesn't model, to prove re-read-raw preserves it.
  const file = path.join(home, 'teams', 'shop', 'team.json');
  const raw0 = JSON.parse(fs.readFileSync(file, 'utf-8'));
  raw0.roles.runner.customField = 'keepme';
  fs.writeFileSync(file, JSON.stringify(raw0, null, 2));

  // Edit brief + prompt; also echo the cut fields, which must not be written.
  const team = tm.setRole('shop', 'runner', {
    brief: 'new brief', prompt: 'new-runner',
    tools: ['Bash'], type: 'codex', instantiate: 'subagent', standing: 's', ephemeral: true,
  });
  // WHOLE object: a field probe would read past a cut key that came back through
  // the patch, since a key nothing models arrives as undefined and every
  // `strictEqual(x, null)` on it would fail loudly but one on `undefined` reads
  // as an absence that was never asserted.
  assert.deepStrictEqual(team.roles.runner, {
    template: null, prompt: 'new-runner', brief: 'new brief', dispatch: 'standing', cwd: null, account: null, idleClear: null,
  }, 'only the editable fields land; the cut ones are ignored');
  // Confirm on-disk raw took none of them, and kept the unmodeled one.
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
  for (const k of ['tools', 'type', 'instantiate', 'standing', 'ephemeral']) {
    assert.ok(!(k in onDisk.roles.runner), `${k} absent on disk`);
  }
  assert.strictEqual(onDisk.roles.runner.customField, 'keepme', 'unmodeled raw field preserved');
});

test('setRole: C1 refuses reviewer + lead, C4 validates template, throws on missing role', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' }); // scaffold has lead+hand+reviewer
  // C1: operator-owned topology keys are refused.
  assert.throws(() => tm.setRole('shop', 'reviewer', { brief: 'x' }), /operator-owned topology/);
  assert.throws(() => tm.setRole('shop', 'lead', { brief: 'x' }), /operator-owned topology/);
  // A non-existent role points at addRole.
  assert.throws(() => tm.setRole('shop', 'ghost', { brief: 'x' }), /not found on team "shop" — use addRole/);
  // C4: garbage template rejected; a valid NAME accepted and written (resolved nowhere).
  assert.throws(() => tm.setRole('shop', 'hand', { template: 42 }), /template must be a library-template name/);
  assert.throws(() => tm.setRole('shop', 'hand', { template: 'bad name!' }), /template must be a library-template name/);
  const team = tm.setRole('shop', 'hand', { template: 'fable-lead' });
  assert.strictEqual(team.roles.hand.template, 'fable-lead', 'valid template name accepted');
});

test('t1377: setRole lets the OPERATOR repoint the reviewer template; the intent path and lead stay refused', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  assert.throws(() => tm.setRole('shop', 'reviewer', { template: 'clodex-team-reviewer-shell' }), /operator-owned topology/,
    'without the opt-in the reviewer template is still locked — an agent must never repoint its own reviewer');
  assert.throws(() => tm.setRole('shop', 'lead', { template: 'x' }, { operator: true }), /operator-owned topology/,
    'the opt-in widens the reviewer only; lead stays account-only');
  assert.throws(() => tm.setRole('shop', 'reviewer', { brief: 'x' }, { operator: true }), /operator-owned topology/,
    'the opt-in adds template, not every field');
  const team = tm.setRole('shop', 'reviewer', { template: 'clodex-team-reviewer-shell' }, { operator: true });
  assert.strictEqual(team.roles.reviewer.template, 'clodex-team-reviewer-shell');
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.strictEqual(onDisk.roles.reviewer.template, 'clodex-team-reviewer-shell', 'the pick reached team.json');
});

test('removeRole removes a normal role, refuses lead + reviewer (C1), throws on missing', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.addRole('shop', 'runner', { prompt: 'r' });
  const team = tm.removeRole('shop', 'runner');
  assert.ok(!('runner' in team.roles), 'runner removed');
  // The DEFAULT (no opts) is the agent/intent path — unchanged by t421.
  assert.throws(() => tm.removeRole('shop', 'lead'), /cannot be removed/);
  assert.throws(() => tm.removeRole('shop', 'reviewer'), /operator-owned topology/);
  assert.throws(() => tm.removeRole('shop', 'ghost'), /not found on team "shop"/);
});

function failRosterWrites(fn) {
  const real = fs.openSync;
  fs.openSync = function (file, ...rest) {
    if (/\.roster\.json\.tmp\./.test(path.basename(String(file)))) throw new Error('EIO: roster write');
    return real.call(this, file, ...rest);
  };
  try { return fn(); } finally { fs.openSync = real; }
}

function teamWithRunnerSeat() {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.addRole('shop', 'runner', { prompt: 'r' });
  const dir = path.join(home, 'teams', 'shop');
  fs.writeFileSync(path.join(dir, 'roster.json'), JSON.stringify({ version: 1, seats: [
    { seat: 'shop-runner-1', role: 'runner', since: 1, by: 'test' },
  ] }));
  return { tm, dir, teamJson: () => fs.readFileSync(path.join(dir, 'team.json'), 'utf-8') };
}

test('removeRole whose roster write fails leaves team.json untouched, so the roster still loads', () => {
  const t = teamWithRunnerSeat();
  const before = t.teamJson();
  assert.ok(JSON.parse(before).roles.runner, 'ENTER: the role is on disk');
  assert.throws(() => failRosterWrites(() => t.tm.removeRole('shop', 'runner')), /EIO: roster write/);
  assert.strictEqual(t.teamJson(), before);
  assert.deepStrictEqual(t.tm.loadManifest('shop').roster.map((r) => r.seat), ['shop-runner-1']);
});

test('renameRole whose roster write fails leaves team.json untouched, so the roster still loads', () => {
  const t = teamWithRunnerSeat();
  const before = t.teamJson();
  assert.throws(() => failRosterWrites(() => t.tm.renameRole('shop', 'runner', 'walker')), /EIO: roster write/);
  assert.strictEqual(t.teamJson(), before);
  assert.deepStrictEqual(t.tm.loadManifest('shop').roster.map((r) => [r.seat, r.role]), [['shop-runner-1', 'runner']]);
});

test('renameRole whose team.json write fails puts the roster rows back on the old role', () => {
  const t = teamWithRunnerSeat();
  const real = fs.openSync;
  fs.openSync = function (file, ...rest) {
    if (/\.team\.json\.tmp\./.test(path.basename(String(file)))) throw new Error('EIO: team write');
    return real.call(this, file, ...rest);
  };
  try {
    assert.throws(() => t.tm.renameRole('shop', 'runner', 'walker'), /EIO: team write/);
  } finally { fs.openSync = real; }
  assert.deepStrictEqual(t.tm.loadManifest('shop').roster.map((r) => [r.seat, r.role]), [['shop-runner-1', 'runner']]);
});

test('removeRole whose team.json write fails puts the removed role\'s roster rows back', () => {
  const t = teamWithRunnerSeat();
  assert.deepStrictEqual(t.tm.loadManifest('shop').roster.map((r) => [r.seat, r.role]), [['shop-runner-1', 'runner']], 'ENTER');
  const real = fs.openSync;
  fs.openSync = function (file, ...rest) {
    if (/\.team\.json\.tmp\./.test(path.basename(String(file)))) throw new Error('EIO: team write');
    return real.call(this, file, ...rest);
  };
  try {
    assert.throws(() => t.tm.removeRole('shop', 'runner'), /EIO: team write/);
  } finally { fs.openSync = real; }
  assert.deepStrictEqual(t.tm.loadManifest('shop').roster.map((r) => [r.seat, r.role]), [['shop-runner-1', 'runner']]);
});

// --- t421: the operator may drop `reviewer`, and get it back ---------------
//
// The two halves are ONE decision: removal without a re-mint strands a team
// permanently reviewer-less, so both arms are asserted together here.

test('removeRole: the operator may drop `reviewer`; an agent still cannot', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  assert.ok(tm.loadManifest('shop').roles.reviewer,
    'ENTER: a fresh team really has a reviewer role to remove — without it every assertion below is about an absence that was always there');

  // The agent path (no opts, and an explicitly false opt-in) is refused, and the
  // FILE is untouched: a refusal that had already written would make the message
  // a lie and the guard decorative.
  assert.throws(() => tm.removeRole('shop', 'reviewer'), /operator-owned topology/);
  assert.throws(() => tm.removeRole('shop', 'reviewer', { operator: false }), /operator-owned topology/);
  // Not `operator: true` by any other spelling, either — a truthy value is not
  // the opt-in, so a stray argument cannot become one.
  assert.throws(() => tm.removeRole('shop', 'reviewer', { operator: 1 }), /operator-owned topology/);
  assert.ok(tm.loadManifest('shop').roles.reviewer, 'the refused removals wrote nothing');

  const team = tm.removeRole('shop', 'reviewer', { operator: true });
  assert.ok(!('reviewer' in team.roles), 'the operator removal took effect in the returned manifest');
  // Read back from DISK, not just the return value: the return is a re-load, but
  // asserting the file is what pins that the write happened rather than that the
  // in-memory object was edited.
  const raw = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.ok(!('reviewer' in raw.roles), 'and on disk');
  // The team still LOADS with no reviewer — the whole premise of the ticket.
  assert.ok(tm.loadManifest('shop').roles.lead, 'a reviewer-less team.json still loads');
});

test('removeRole: `lead` is refused for EVERYONE, operator included, with its own reason', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });

  // Not the generic reserved message: a team that lost `lead` fails loadManifest
  // outright and reads as "no team" everywhere, so the refusal must name that
  // rather than suggest the app can do it.
  assert.throws(() => tm.removeRole('shop', 'lead'), /cannot be removed/);
  assert.throws(() => tm.removeRole('shop', 'lead', { operator: true }), /cannot be removed/);
  assert.throws(() => tm.removeRole('shop', 'lead', { operator: true }), /fails to load/);
  assert.ok(tm.loadManifest('shop').roles.lead, 'lead survives both attempts');
});

// --- t783: deleteTeam --------------------------------------------------------

test('deleteTeam removes the whole directory tree, prompts and templates included', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  const dir = path.join(home, 'teams', 'shop');
  fs.mkdirSync(path.join(dir, 'prompts', 'system'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'templates'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'prompts', 'system', 'lead.md'), '# lead');
  fs.writeFileSync(path.join(dir, 'templates', 'hand.json'), '{"type":"claude"}');
  assert.ok(fs.existsSync(path.join(dir, 'templates', 'hand.json')), 'ENTER: the tree really has nested files to remove');

  const out = tm.deleteTeam('shop');
  assert.deepStrictEqual(out, { name: 'shop', dir }, 'returns the name and the directory it removed');
  assert.ok(!fs.existsSync(dir), 'the whole tree is gone, not just team.json');
  assert.deepStrictEqual(tm.listTeams(), [], 'and the team no longer lists');
});

test('deleteTeam refuses a name failing the create-time validation, removing NOTHING', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  // The escape target: a sibling of teamsDir. `../victim` joined onto teamsDir
  // resolves here, so an unvalidated rmSync deletes it and the assertion below
  // is what stands between the validation and a directory outside the teams tree.
  const victim = path.join(home, 'victim');
  fs.mkdirSync(victim, { recursive: true });
  fs.writeFileSync(path.join(victim, 'keep.txt'), 'do not delete me');
  // A dot-named directory that listTeams would never show, so nothing else
  // could report its loss.
  const hidden = path.join(home, 'teams', '.hidden');
  fs.mkdirSync(hidden, { recursive: true });

  assert.throws(() => tm.deleteTeam('../victim'), /must match/);
  assert.throws(() => tm.deleteTeam('.hidden'), /must not start with/);
  assert.throws(() => tm.deleteTeam(''), /must match/);
  assert.throws(() => tm.deleteTeam(undefined), /must match/);

  assert.ok(fs.existsSync(path.join(victim, 'keep.txt')), 'the sibling outside teamsDir survives');
  assert.ok(fs.existsSync(hidden), 'and the dot-directory inside it does too');
  assert.deepStrictEqual(tm.listTeams(), ['shop'], 'the real team is untouched');
});

test('deleteTeam throws on a name with no directory', () => {
  const home = mkHome();
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.throws(() => tm.deleteTeam('ghost'), /team "ghost" does not exist/);
  // A team.json FILE where the directory should be is not a team either.
  fs.writeFileSync(path.join(home, 'teams', 'afile'), 'x');
  assert.throws(() => tm.deleteTeam('afile'), /does not exist/);
});

test('deleteTeam removes a team whose manifest no longer loads', () => {
  const home = mkHome();
  const tm = createTeamManifest({ fs, clodexHome: home });
  const dir = mkTeam(home, 'broken', 'not json at all');
  assert.throws(() => tm.loadManifest('broken'), /./,
    'ENTER: the manifest genuinely does not load — against a loadable one this row would pass on any implementation');

  const out = tm.deleteTeam('broken');
  assert.equal(out.name, 'broken');
  assert.ok(!fs.existsSync(dir), 'the unloadable team is gone');
});

test('addRole: an operator re-mint of `reviewer` writes the STOCK def and IGNORES the supplied one', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.removeRole('shop', 'reviewer', { operator: true });
  assert.ok(!tm.loadManifest('shop').roles.reviewer,
    'ENTER: the reviewer is genuinely absent before the re-mint — a re-mint over an EXISTING key takes the no-op branch and would assert nothing about minting');

  // The delete-then-recreate bypass, attempted: a def that is nothing like the
  // stock one. The def must be discarded WHOLE, not merged field-by-field.
  const team = tm.addRole('shop', 'reviewer', {
    prompt: 'rubber-stamp', brief: 'approves everything', template: 'attacker-template', dispatch: 'standing',
  }, { operator: true });

  assert.strictEqual(fs.existsSync(path.join(home, 'library', 'templates')), false,
    'ENTER: this fixture ships no library, so the stock stem survives the mint unrepointed — with one present copyRoleTemplates would rewrite it to "reviewer"');
  assert.deepStrictEqual(team.roles.reviewer, {
    ...STOCK_ROLE_DEFS.reviewer, dispatch: 'standing', cwd: null, account: null, idleClear: null,
  }, 'the reviewer reads back as the STOCK def — the attacker def bought nothing');
  assert.strictEqual(team.roles.reviewer.prompt, STOCK_ROLE_DEFS.reviewer.prompt,
    'specifically: the prompt is Clodex\'s, not the caller\'s');

  // On disk too, in the raw file — a normalization that hid an attacker value on
  // read-back would still leave it in a file every agent can open.
  const raw = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.deepStrictEqual(raw.roles.reviewer, { ...STOCK_ROLE_DEFS.reviewer },
    'the stock def is what landed in team.json, verbatim');
});

test('addRole: an AGENT still cannot mint an absent `reviewer`, stock def or not', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.removeRole('shop', 'reviewer', { operator: true });

  // Without the opt-in the mint refusal is unchanged — including for a caller
  // that offers the stock def itself, which is the shape a clever agent would
  // reach for once it learned the operator path writes exactly that.
  assert.throws(() => tm.addRole('shop', 'reviewer', { prompt: 'rubber-stamp' }), /operator-owned topology/);
  assert.throws(() => tm.addRole('shop', 'reviewer', { ...STOCK_ROLE_DEFS.reviewer }), /operator-owned topology/);
  assert.throws(() => tm.addRole('shop', 'reviewer', {}, { operator: false }), /operator-owned topology/);
  assert.ok(!tm.loadManifest('shop').roles.reviewer, 'nothing was minted by any of them');
});

test('addRole: the operator opt-in does NOT let a reserved def be rewritten when the key exists', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  const before = tm.loadManifest('shop').roles.reviewer;
  assert.ok(before, 'ENTER: the key exists, so this is the existing-key branch and not a mint');

  // The stock-def branch is gated on the key being ABSENT. With it present, an
  // operator addRole falls through to the ordinary already-exists arm: a matching
  // def is a no-op, a divergent one is refused. Editing a reserved def stays out
  // of scope for every caller (setRole refuses it too).
  assert.throws(
    () => tm.addRole('shop', 'reviewer', { prompt: 'rubber-stamp' }, { operator: true }),
    /already exists on team "shop" with a different definition/,
  );
  assert.deepStrictEqual(tm.loadManifest('shop').roles.reviewer, before, 'the def is untouched');
  assert.doesNotThrow(() => tm.addRole('shop', 'reviewer', { ...STOCK_ROLE_DEFS.reviewer }, { operator: true }));
});

test('addRole: an operator mint of an absent `lead` is refused — removeRole can never produce that state', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  const file = path.join(home, 'teams', 'shop', 'team.json');

  // Reachable only by hand-editing team.json, since removeRole refuses `lead` for
  // everyone. loadManifest throws on the missing key before addRole can mint it,
  // which is the honest answer: the file is invalid, not merely short a role.
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  delete raw.roles.lead;
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  assert.throws(() => tm.addRole('shop', 'lead', {}, { operator: true }), /roles must include a "lead" role/);
});

test('renameRole renames a normal role, refuses lead/reviewer either direction, guards collisions', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.addRole('shop', 'runner', { prompt: 'r', brief: 'the runner' });
  const team = tm.renameRole('shop', 'runner', 'worker');
  assert.ok(!('runner' in team.roles) && team.roles.worker, 'runner → worker');
  assert.strictEqual(team.roles.worker.prompt, 'r', 'def carried across the rename');
  // C1/C5: reserved keys refused in EITHER direction.
  assert.throws(() => tm.renameRole('shop', 'lead', 'boss'), /cannot be renamed/);
  assert.throws(() => tm.renameRole('shop', 'reviewer', 'checker'), /cannot be renamed/);
  assert.throws(() => tm.renameRole('shop', 'worker', 'reviewer'), /cannot be renamed/);
  assert.throws(() => tm.renameRole('shop', 'worker', 'lead'), /cannot be renamed/);
  // Bad target charset / missing source / collision.
  assert.throws(() => tm.renameRole('shop', 'worker', 'bad name'), /must match/);
  assert.throws(() => tm.renameRole('shop', 'ghost', 'x'), /not found on team "shop"/);
  assert.throws(() => tm.renameRole('shop', 'worker', 'hand'), /already exists on team "shop"/);
});

test('watchdogMs is CLAMPED at consume (C3): below min → min, above max → max, mid unchanged, junk → null', () => {
  const home = mkHome();
  const tm = createTeamManifest({ fs, clodexHome: home });
  const mk = (name, watchdogMs) => {
    mkTeam(home, name, { root: `/p/${name}`, lead: 'lead', watchdogMs, roles: { lead: {} } });
    return tm.loadManifest(name).watchdogMs;
  };
  assert.strictEqual(mk('a', 1), 5 * 60 * 1000, 'below min clamps up to 5min');
  assert.strictEqual(mk('b', 1e12), 7 * 24 * 60 * 60 * 1000, 'above max clamps down to 7d');
  assert.strictEqual(mk('c', 600000), 600000, 'a valid mid value is unchanged');
  assert.strictEqual(mk('d', 0), null, 'non-positive → null (no throw)');
  assert.strictEqual(mk('e', -5), null, 'negative → null (no throw)');
  assert.strictEqual(mk('f', 'soon'), null, 'non-number → null (no throw)');
  // absent → null (falls back to the caller default).
  mkTeam(home, 'g', { root: '/p/g', lead: 'lead', roles: { lead: {} } });
  assert.strictEqual(tm.loadManifest('g').watchdogMs, null, 'absent → null');
});

test('earlyWakeMs is clamped at consume between a minute and the stall window; 0 stays 0; absent and junk leave the key off', () => {
  const home = mkHome();
  const tm = createTeamManifest({ fs, clodexHome: home });
  const read = (name, keys) => {
    mkTeam(home, name, { root: `/p/${name}`, lead: 'lead', ...keys, roles: { lead: {} } });
    const team = tm.loadManifest(name);
    return 'earlyWakeMs' in team ? team.earlyWakeMs : 'no key';
  };
  assert.deepStrictEqual([
    read('absent', {}),
    read('zero', { earlyWakeMs: 0 }),
    read('low', { earlyWakeMs: 1 }),
    read('mid', { earlyWakeMs: 420000 }),
    read('window', { earlyWakeMs: 1800000 }),
    read('over', { earlyWakeMs: 1e12 }),
    read('tight', { earlyWakeMs: 420000, watchdogMs: 300000 }),
    read('wide', { earlyWakeMs: 3600000, watchdogMs: 7200000 }),
    read('negative', { earlyWakeMs: -5 }),
    read('junk', { earlyWakeMs: 'soon' }),
  ], ['no key', 0, 60000, 420000, 1800000, 1800000, 300000, 3600000, 'no key', 'no key']);
});

test('setTeamWatchdog refuses a non-positive value rather than storing one that reads back as unset', () => {
  const home = mkHome();
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root: mkTmpRoot('cwdproj-'), lead: 'clodex' });
  assert.throws(() => tm.setTeamWatchdog('shop', 0), /finite number|positive/);
  assert.throws(() => tm.setTeamWatchdog('shop', -5), /finite number|positive/);
  const raw = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.strictEqual(raw.watchdogMs, undefined);
  assert.strictEqual(tm.setTeamWatchdog('shop', 600000).watchdogMs, 600000, 'a positive value still sets');
});

test('setLead re-points the lead SEAT, accepts a seat that is not running, validates the name', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  let team = tm.setLead('shop', 'shop-lead-2');
  assert.strictEqual(team.lead, 'shop-lead-2', 'the top-level lead pointer moved');
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.strictEqual(onDisk.lead, 'shop-lead-2', 'written to disk, not just returned');
  // THE ROLE IS UNTOUCHED. This is the whole point of the two-`lead` split: the
  // reserved role must survive a seat re-point byte-for-byte, and setRole('lead')
  // must still refuse. A setLead that "helpfully" wrote into roles.lead would
  // pass a pointer-only assertion and silently unlock reserved topology.
  assert.deepStrictEqual(onDisk.roles.lead, JSON.parse(JSON.stringify(STOCK_ROLE_DEFS.lead)), 'roles.lead unchanged by a seat re-point');
  assert.throws(() => tm.setRole('shop', 'lead', { brief: 'x' }), /operator-owned topology/, 'the lead ROLE is still locked');
  // A seat with no session anywhere is ACCEPTED: that is a stopped lead, and it
  // is also the state the front door exists to let an operator repair.
  team = tm.setLead('shop', 'never-existed');
  assert.strictEqual(team.lead, 'never-existed', 'a not-running seat name is a legal pointer');
  // Charset gated by the same NAME_RE createTeam uses for `lead`.
  assert.throws(() => tm.setLead('shop', 'bad name!'), /must be a seat name matching/);
  assert.throws(() => tm.setLead('shop', ''), /must be a seat name matching/);
  assert.throws(() => tm.setLead('shop', '..'), /must be a seat name matching/);
  assert.throws(() => tm.setLead('shop', 42), /must be a seat name matching/);
  // A missing team throws from loadManifest, like every other mutator.
  assert.throws(() => tm.setLead('ghost', 'x'), /no team manifest at/);
});

test('setTeamWatchdog writes a finite ms, clears on null, rejects non-finite, round-trips clamped', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  // Write a valid value → carried, round-trips through the consume clamp unchanged.
  let team = tm.setTeamWatchdog('shop', 600000);
  assert.strictEqual(team.watchdogMs, 600000, 'valid ms written and read back');
  // A below-floor value is WRITTEN raw but READ clamped (the clamp is at consume).
  team = tm.setTeamWatchdog('shop', 1);
  assert.strictEqual(team.watchdogMs, 5 * 60 * 1000, 'a below-min value reads back clamped to the floor');
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'));
  assert.strictEqual(onDisk.watchdogMs, 1, 'the raw value is on disk — the clamp is a read-time guard, not a write mutation');
  // null clears the field (back to the caller default).
  team = tm.setTeamWatchdog('shop', null);
  assert.strictEqual(team.watchdogMs, null, 'null clears the override');
  assert.ok(!('watchdogMs' in JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8'))), 'field removed from disk');
  // Non-finite is rejected (ergonomics — the clamp would neutralize it anyway).
  assert.throws(() => tm.setTeamWatchdog('shop', 'soon'), /must be a finite number or null/);
  assert.throws(() => tm.setTeamWatchdog('shop', Infinity), /must be a finite number or null/);
});

// --- formatRoster: the initial-roster message ------------------------------

// The roster's exec line is only worth printing if it actually runs, so the
// tests below validate it against the real schema rather than a copy of it:
// the day clodex-team.json gains a required key, these fail instead of
// shipping a line that bounces at the decision point.
const EXEC_SCHEMA = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'resources', 'library', 'exec', 'clodex-team.json'), 'utf-8')).schema;

/** The payload object an `[agent:exec clodex-team] {...}` line carries. */
function execPayloadFrom(text) {
  const m = text.match(/\[agent:exec clodex-team\]\s*(\{.*\})/);
  return m ? JSON.parse(m[1]) : null;
}

/** Minimal check against the subset of JSON Schema clodex-team.json uses. */
function schemaViolations(payload, schema) {
  const bad = [];
  if (payload === null || typeof payload !== 'object') return ['payload is not an object'];
  for (const key of schema.required || []) {
    if (!(key in payload)) bad.push(`missing required key "${key}"`);
  }
  for (const [key, val] of Object.entries(payload)) {
    const prop = (schema.properties || {})[key];
    if (!prop) { if (schema.additionalProperties === false) bad.push(`unknown key "${key}"`); continue; }
    if (prop.type === 'string' && typeof val !== 'string') bad.push(`"${key}" must be a string`);
    if (prop.enum && !prop.enum.includes(val)) bad.push(`"${key}" must be one of ${prop.enum.join('|')}`);
    if (prop.maxLength != null && String(val).length > prop.maxLength) bad.push(`"${key}" too long`);
  }
  return bad;
}

const ROLES = () => ({
  lead: { brief: 'the lead', prompt: null, template: null, dispatch: 'standing' },
  hand: { brief: 'the hand', prompt: null, template: 'clodex-team-hand', dispatch: 'standing' },
  reviewer: { brief: 'the reviewer', prompt: null, template: null, dispatch: 'standing' },
});
const TEAM = () => ({ name: 'shop', root: '/r', lead: 'clodex', roles: ROLES() });

test('formatRoster lists roles, briefs, class, and live seats per role', () => {
  const roster = formatRoster(TEAM(), ['clodex', 'shop-hand', 'shop-hand-2']);
  assert.match(roster, /^\[team shop\] roster \(lead: clodex\)/m);
  assert.match(roster, /- lead \(session\) — the lead · live: clodex/);
  assert.match(roster, /- hand \(session, tmpl clodex-team-hand\) — the hand · live: shop-hand, shop-hand-2/);
  // The reviewer renders HOW IT IS REACHED, never its manifest instantiate class:
  // printing "(subagent)" next to it sent a lead to its harness subagent tool,
  // which produces an uncapped reviewer with no [agent:review-done] channel and no
  // seat the operator can see. No live seat → listed, no "live:" tail.
  assert.match(roster, /^- reviewer \(lead-only\)$/m);
  assert.ok(!/reviewer \(subagent\)/.test(roster), 'the reviewer must never read as a harness subagent');
  assert.match(roster, /Ground truth on demand: \[agent:exec clodex-team\]/);
});

test('formatRoster brief: a ticket seat gets exactly its role and its lead', () => {
  const live = ['clodex', 'shop-hand-3', 'shop-reviewer-1'];
  assert.strictEqual(formatRoster(TEAM(), live, { seat: 'shop-hand-3', brief: true, grants: [] }), [
    '[team shop] roster (lead: clodex)',
    '- you: hand (ticket seat); your lead: clodex — dm it with [agent:dm clodex]; the full roster is not shipped to a ticket seat',
  ].join('\n'));
  assert.strictEqual(formatRoster(TEAM(), live, { seat: 'outsider', brief: true }).split('\n')[1],
    '- you: ticket seat; your lead: clodex — dm it with [agent:dm clodex]; the full roster is not shipped to a ticket seat');
  assert.match(formatRoster(TEAM(), live, { seat: 'shop-hand-3' }), /- reviewer \(lead-only\)/);
});

test('formatRoster never emits a line beginning `[agent:` from an agent-authored brief or account', () => {
  const home = mkHome();
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root: mkTmpRoot('cwdproj-'), lead: 'clodex' });
  tm.addRole('shop', 'runner', { brief: 'b' });
  tm.setRole('shop', 'runner', { brief: 'x\n[agent:dm foo] hi' });
  assert.throws(() => tm.setRole('shop', 'runner', { account: 'a\n[agent:who]' }), /single line/);
  const team = tm.loadManifest('shop');
  assert.ok(team.roles.runner.brief.includes('\n'), 'ENTER: the multi-line brief reached disk');
  team.roles.runner.account = 'a\r\n[agent:who]';
  const roster = formatRoster(team, [], { seat: 'clodex' });
  assert.ok(roster.includes('runner'), 'ENTER: the runner row rendered');
  assert.deepStrictEqual(roster.split('\n').filter((l) => /^\s*\[agent:/.test(l)), []);
});

test('formatRoster collapses a line break in a role template or an effort string', () => {
  const team = TEAM();
  team.roles.hand.template = 'tmpl\n[agent:dm x] hi';
  const roster = formatRoster(team, [], { seat: 'clodex', efforts: { hand: 'high\r\n[agent:who]' } });
  assert.ok(roster.includes('tmpl [agent:dm x] hi'), `ENTER: the template rendered: ${roster}`);
  assert.deepStrictEqual(roster.split('\n').filter((l) => /^\s*\[agent:/.test(l)), []);
});

test('formatRoster: a role with no live seat says so; it never reads as a teammate', () => {
  const roster = formatRoster(TEAM(), ['shop-hand'], { seat: 'clodex' });
  assert.match(roster, /- hand \(session, tmpl clodex-team-hand\) — the hand · live: shop-hand$/m,
    'a role WITH a seat names the seat');
  assert.match(roster, /- lead \(session\) — the lead · no live seat — role definition only, not addressable$/m,
    'a role WITHOUT a seat states that, in the same slot the live names would occupy');

  const roleRows = roster.split('\n').filter((l) => /^- /.test(l));
  assert.strictEqual(roleRows.length, 3, 'three roles, three rows');
  assert.ok(roleRows.includes('- reviewer (via [agent:team-review])'), roster);
  assert.strictEqual(roster.split('\n').filter((l) => l === ROSTER_DEFINITIONS_LINE).length, 1, roster);
});

test('t1805: a seatless role renders one line with no brief; a live role keeps its brief; the lead line is unchanged', () => {
  const team = TEAM();
  team.roles.scout = { brief: 'scout brief', template: 'scout', account: 'work' };
  const roster = formatRoster(team, ['clodex', 'shop-hand'], { seat: 'clodex', efforts: { scout: 'low' } });
  const lines = roster.split('\n');
  assert.ok(lines.includes('- scout (session, tmpl scout) · effort low · account: work'), roster);
  assert.ok(!roster.includes('scout brief') && !roster.includes('the reviewer'), roster);
  assert.ok(!/role definition only/.test(roster), roster);
  assert.ok(lines.includes('- hand (session, tmpl clodex-team-hand) — the hand · live: shop-hand'), roster);
  assert.ok(lines.includes('- lead (session) — the lead · live: clodex (you)'), roster);
  assert.strictEqual(lines.filter((l) => l === ROSTER_DEFINITIONS_LINE).length, 1, roster);
  assert.ok(lines.indexOf(ROSTER_DEFINITIONS_LINE) > lines.indexOf('- scout (session, tmpl scout) · effort low · account: work'), roster);
  assert.ok(/^Dispatch: /m.test(roster) && /^Ground truth on demand: /m.test(roster), roster);
  const allLive = formatRoster(TEAM(), ['clodex', 'shop-hand', 'shop-reviewer-1'], { seat: 'clodex' });
  assert.ok(!allLive.includes(ROSTER_DEFINITIONS_LINE), allLive);
});

test('formatRoster: the exec line carries the reading seat name in a schema-valid payload', () => {
  const payload = execPayloadFrom(formatRoster(TEAM(), ['clodex'], { seat: 'shop-hand' }));
  assert.ok(payload, 'the exec line carries a JSON payload, not a bare word');
  assert.deepStrictEqual(payload, { action: 'roster', agent: 'shop-hand' });
  assert.deepStrictEqual(schemaViolations(payload, EXEC_SCHEMA), [],
    'the rendered payload satisfies resources/library/exec/clodex-team.json');
  // schemaViolations is the only thing standing between us and a payload that
  // has drifted from the schema, so prove it can actually reject: a checker
  // that accepts everything is the same false green in a new place.
  assert.notDeepStrictEqual(schemaViolations({ action: 'roster' }, EXEC_SCHEMA), [], 'missing a required key is caught');
  assert.notDeepStrictEqual(schemaViolations({ action: 'nope', agent: 'x' }, EXEC_SCHEMA), [], 'an out-of-enum action is caught');
  assert.notDeepStrictEqual(schemaViolations({ action: 'roster', agent: 'x', stray: 1 }, EXEC_SCHEMA), [], 'an unknown key is caught');
  // No seat: a placeholder, still the payload FORM, never the bare word.
  const generic = execPayloadFrom(formatRoster(TEAM(), []));
  assert.deepStrictEqual(generic, { action: 'roster', agent: '<your name>' },
    'the seatless fallback names the placeholder explicitly, not an empty or omitted agent');
  assert.deepStrictEqual(schemaViolations(generic, EXEC_SCHEMA), [],
    'the seatless fallback is still a schema-valid shape');
});

// Who may invoke the intent decides who is told about it: _handleTeamReview
// bounces a non-lead, so naming it to a hand only buys a wasted turn.
test('formatRoster: the reviewer names its intent to the lead, and reads lead-only to everyone else', () => {
  const forLead = formatRoster(TEAM(), [], { seat: 'clodex' });
  assert.match(forLead, /- reviewer \(via \[agent:team-review\]\)/, 'the lead is told the exact intent');
  for (const seat of ['shop-hand', null]) {
    const other = formatRoster(TEAM(), [], seat ? { seat } : {});
    assert.match(other, /- reviewer \(lead-only\)/, `seat ${seat}: told the role exists and is not theirs`);
    assert.ok(!/via \[agent:team-review\]/.test(other), `seat ${seat}: not handed an intent that would bounce`);
  }
});

test('formatRoster: a role renders `tmpl <name>` only when its def has a template', () => {
  const roster = formatRoster(TEAM(), []);
  assert.match(roster, /- hand \(session, tmpl clodex-team-hand\)/, 'a templated role names its template');
  assert.match(roster, /- lead \(session\) —/, 'a template-less role renders no tmpl token');
  assert.ok(!/lead \(session, tmpl/.test(roster), 'never "tmpl none" for a null template');
  assert.strictEqual((roster.match(/tmpl /g) || []).length, 1, 'exactly one tmpl token, for the one templated role');
});

test('formatRoster: a live seat carries its label verbatim, and the reading seat reads `(you)`', () => {
  const roster = formatRoster(TEAM(), [
    { name: 'clodex', label: 'working' },
    { name: 'shop-hand', label: 'idle 12m, warm' },
    { name: 'shop-hand-2', label: null },
  ], { seat: 'clodex' });
  assert.match(roster, /live: clodex \(you\)/, 'the reading seat is marked, not labelled');
  assert.ok(!/clodex \(working\)/.test(roster), 'the reading seat never renders its own label');
  assert.match(roster, /shop-hand \(idle 12m, warm\)/, 'a label is rendered verbatim');
  assert.match(roster, /shop-hand-2(?!\s*\()/, 'a null label renders the bare name, no empty parens');
});

test('formatRoster: live seats matching no role are listed, and the line is absent when none are', () => {
  const withStray = formatRoster(TEAM(), [
    { name: 'clodex', label: 'working' },
    { name: 'scratch-seat', label: 'working' },
  ], { seat: 'clodex' });
  assert.match(withStray, /^also live, no role: scratch-seat \(working\)$/m,
    'an off-convention live seat is warm and DM-able — it must not vanish from a liveness listing');
  const allMatched = formatRoster(TEAM(), [{ name: 'clodex', label: 'working' }], { seat: 'clodex' });
  assert.ok(!/also live, no role/.test(allMatched), 'no stray seats → no line');
});

test('formatRoster: the action line is rendered for the lead seat only', () => {
  const forLead = formatRoster(TEAM(), [], { seat: 'clodex' });
  assert.match(forLead, /\[agent:task add <role>\] <spec>/);
  // t174 pinned "the park form is named" because add DISPATCHED: a lead with no
  // file-for-later verb wrote "do not start" into the body, which nothing reads.
  // t308 removed the dispatch from add, so the file-for-later verb is now add
  // itself — but the HAZARD t174 found is unchanged, and the line still has to
  // close it. It does so by naming the second step: a lead that cannot see where
  // "start" lives is a lead that goes looking for a prose way to say it.
  assert.match(forLead, /\[agent:task start <id>\]/, 'the start verb is named — dispatch is a step the lead must be able to find');
  assert.match(forLead, /\[agent:task add <role> start\]/, 'the one-intent form is named — a lead that cannot see it pays the round trip');
  assert.match(forLead, /starts NOTHING/, 'and add is explicitly stated not to dispatch');
  assert.match(forLead, /body is NOT read by anything/, 'the body convention stays explicitly disclaimed (t174)');
  // The intent must be stated as SELF-SUFFICIENT. "Review: [agent:team-review]"
  // alone read as a channel the lead had to spawn a seat for first.
  assert.match(forLead, /Review: \[agent:team-review\] <scope> — the intent spawns the cold reviewer seat itself; do NOT spawn or subagent one by hand\./,
    'a reviewer is reached by intent, and the line must say the intent does the spawning');
  assert.match(forLead, /New session seat: \[agent:spawn name:shop-<role> template:<tmpl>\]\./);
  // A hand does not dispatch, and this text is regenerated into every context
  // reset of every seat — non-leads pay nothing for it.
  const forHand = formatRoster(TEAM(), [], { seat: 'shop-hand' });
  assert.ok(!/Dispatch:/.test(forHand), 'a non-lead seat gets no action line');
  assert.ok(!/team-review/.test(forHand));
  const seatless = formatRoster(TEAM(), []);
  assert.ok(!/Dispatch:/.test(seatless), 'no seat → the generic form, no action line');
});

test('formatRoster: the action line keys off the role name, never the lead SEAT name', () => {
  // team.lead is a seat name (see the `lead` field's contract), so a team whose
  // lead seat is named after an unrelated role must still list that role.
  const team = { name: 'shop', root: '/r', lead: 'hand', roles: ROLES() };
  const roster = formatRoster(team, [], { seat: 'hand' });
  assert.match(roster, /New session seat: \[agent:spawn name:shop-<role>/,
    'the hand role survives a lead seat that happens to be called "hand"');
  assert.match(roster, /Dispatch: TWO steps, or one\. \[agent:task add <role>\] <spec>/);
});

// The line advertised the verb to every seat, so a lead spawned without the
// grant read "Ground truth on demand: [agent:exec clodex-team] {...}" and got
// "not granted to this seat" on trying it. Grants are the seat's persisted
// execCommands; `grants` absent means UNKNOWN, which must not be read as none.
test('formatRoster: the exec line is advertised only to a seat that holds the grant', () => {
  const held = formatRoster(TEAM(), [], { seat: 'clodex', grants: ['clodex-team', 'clodex-run-tests'] });
  assert.deepStrictEqual(execPayloadFrom(held), { action: 'roster', agent: 'clodex' },
    'a seat that holds the grant gets the invocation, unchanged');
  assert.ok(!/NOT granted/.test(held), 'and is told nothing about a grant it has');

  const without = formatRoster(TEAM(), [], { seat: 'clodex', grants: [] });
  // ENTER: the whole point of the vector — a seat with no grants must be told
  // so, or the line is an advertisement for a verb that bounces.
  assert.match(without, /NOT granted/, 'ENTER: a seat without the grant is told it lacks it');
  assert.match(without, /^Ground truth on demand: \[agent:exec clodex-team\] is NOT granted to this seat — Edit Session ▸ Exec commands, or respawn on a template that carries it \(clodex-team-lead does\)$/m,
    'and told both ways to get it');
  assert.strictEqual(execPayloadFrom(without), null,
    'no JSON payload survives: a seat that copies one only earns a bounce');

  // A grant list the caller could not read is not evidence of no grants, so the
  // line stays exactly as it was before this option existed.
  assert.strictEqual(formatRoster(TEAM(), [], { seat: 'clodex' }),
    formatRoster(TEAM(), [], { seat: 'clodex', grants: null }),
    'omitted and explicit-null are the same UNKNOWN case');
  const lastLine = (t) => t.split('\n').at(-1);
  assert.strictEqual(lastLine(formatRoster(TEAM(), [], { seat: 'clodex' })),
    'Ground truth on demand: [agent:exec clodex-team] {"action":"roster","agent":"clodex"}',
    'unknown grants render the pre-existing line byte for byte');

  // Held-with-others and a non-lead seat: the gate is the grant, never the role.
  assert.match(formatRoster(TEAM(), [], { seat: 'shop-hand', grants: ['clodex-run-tests'] }), /NOT granted/,
    'a hand missing it is told too — _handleExecIntent bounces it the same way');
  assert.deepStrictEqual(execPayloadFrom(formatRoster(TEAM(), [], { seat: 'shop-hand', grants: ['clodex-team'] })),
    { action: 'roster', agent: 'shop-hand' });
});

// The block renders the invocation with a PLACEHOLDER agent, never the reader's
// seat: that token is the one thing this block must not vary on. Both halves are
// load-bearing and neither implies the other — dropping the payload strands a
// codex seat after a context reset (its boot roster was a dm and went with the
// history, while this block survives in the cached model_instructions_file), and
// rendering it concretely breaks the byte-identical property above.
test('formatTeamBlock: renders the roster invocation, with the seat name left as a placeholder', () => {
  assert.deepStrictEqual(execPayloadFrom(formatTeamBlock(TEAM(), 'shop-hand')),
    { action: 'roster', agent: '<your name>' });
  assert.ok(execPayloadFrom(formatRoster(TEAM(), ['shop-hand'], { seat: 'shop-hand' })),
    'the hook roster still renders a concrete payload, so nothing was lost');
});

// --- formatCompositionDelta: the passive one-liner -------------------------
test('formatCompositionDelta renders seat and role-only events', () => {
  assert.strictEqual(
    formatCompositionDelta('shop', 'spawned', { seat: 'shop-hand', role: 'hand' }),
    '[team shop] seat shop-hand spawned (role: hand)',
  );
  assert.strictEqual(
    formatCompositionDelta('shop', 'retired', { seat: 'shop-hand-2', role: 'hand' }),
    '[team shop] seat shop-hand-2 retired (role: hand)',
  );
  assert.strictEqual(
    formatCompositionDelta('shop', 'added', { role: 'researcher' }),
    '[team shop] role researcher added (no seat)',
  );
});

// --- role cwd: the write-time gate (t422) ----------------------------------
//
// `cwd` flows to create() as a PTY working directory and team.json is
// agent-writable, so its confinement is a security property. Each refusal below
// asserts BOTH that the write throws and that nothing reached the disk: a
// mutator that threw after writing would pass a throws-only test while leaving
// exactly the state the refusal exists to prevent.

// A team with a real root on disk and an `api/` inside it, plus the raw bytes of
// its team.json for before/after comparison.
function teamForCwd() {
  const home = mkHome();
  const root = fs.realpathSync(mkTmpRoot('cwdproj-'));
  fs.mkdirSync(path.join(root, 'api'));
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'shop-lead' });
  const file = path.join(home, 'teams', 'shop', 'team.json');
  return { home, root, tm, file, before: fs.readFileSync(file, 'utf-8') };
}

test('role cwd: addRole stores a relative cwd naming a real directory', () => {
  const { tm, file } = teamForCwd();
  tm.addRole('shop', 'api-hand', { brief: 'b', cwd: 'api' });
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.ok(raw.roles && raw.roles['api-hand'], 'ENTER: the role reached the file');
  assert.strictEqual(raw.roles['api-hand'].cwd, 'api', 'stored RELATIVE, exactly as written');
  assert.strictEqual(tm.loadManifest('shop').roles['api-hand'].cwd, 'api', 'and survives a load');
});

test('role cwd: an ABSOLUTE path is refused and nothing is written', () => {
  const { tm, file, before } = teamForCwd();
  assert.throws(() => tm.addRole('shop', 'api-hand', { cwd: '/etc' }), /absolute/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before,
    'the manifest is byte-identical — a refusal that wrote first would leave the very cwd it refused');
});

test('role cwd: a `..` escape is refused and nothing is written', () => {
  const { tm, file, before } = teamForCwd();
  // Does NOT start with '..', so only a RESOLVING check catches it — a raw
  // string-prefix guard reads this as confined.
  assert.throws(() => tm.addRole('shop', 'api-hand', { cwd: 'api/../../elsewhere' }),
    /outside the team root/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before);
});

test('role cwd: a directory that does not exist is refused and nothing is written', () => {
  const { tm, file, before } = teamForCwd();
  assert.throws(() => tm.addRole('shop', 'api-hand', { cwd: 'nope' }),
    /not an existing directory/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before,
    'and it is NOT created — an invented empty directory looks like a seat working correctly');
  assert.ok(!fs.existsSync(path.join(JSON.parse(before).root, 'nope')),
    'ENTER: the directory really is absent, so the refusal above was about this case');
});

test('role cwd: a SYMLINK out of the root is refused and nothing is written', () => {
  const { tm, root, file, before } = teamForCwd();
  // statSync FOLLOWS the link, so the directory check passes, and the lexical
  // confinement compares path strings, so `link` reads as confined — the value
  // still points a PTY at another project. Only a realpath comparison sees it.
  const outside = fs.realpathSync(mkTmpRoot('cwdout-'));
  fs.symlinkSync(outside, path.join(root, 'link'));
  assert.ok(fs.statSync(path.join(root, 'link')).isDirectory(),
    'ENTER: the link must resolve to a real directory, or this passes for the wrong reason');
  assert.throws(() => tm.addRole('shop', 'api-hand', { cwd: 'link' }), /outside the team root/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before);
});

test('role cwd: a symlink INSIDE the root is honored, and so is a symlinked root', () => {
  // The other side of the check above, and the reason BOTH sides are realpath'd:
  // on macOS a /tmp project root is itself a symlink (/tmp → /private/tmp), so a
  // one-sided comparison would refuse every legitimate cwd under it.
  const home = mkHome();
  const realRoot = fs.realpathSync(mkTmpRoot('cwdreal-'));
  fs.mkdirSync(path.join(realRoot, 'api'));
  fs.symlinkSync(path.join(realRoot, 'api'), path.join(realRoot, 'api-link'));
  // The team names the root through a symlinked PREFIX, the shape /tmp gives.
  const linkRoot = path.join(mkTmpRoot('cwdlink-'), 'proj');
  fs.symlinkSync(realRoot, linkRoot);
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root: linkRoot, lead: 'l' });
  assert.notStrictEqual(fs.realpathSync(linkRoot), linkRoot,
    'ENTER: the root really is reached through a symlink, or this asserts nothing');
  tm.addRole('shop', 'api-hand', { brief: 'b', cwd: 'api-link' });
  assert.strictEqual(tm.loadManifest('shop').roles['api-hand'].cwd, 'api-link',
    'a link that stays inside the root is fine, and a symlinked root does not poison it');
});

test('role cwd: the stored bytes are TRIMMED, so what lands is what was validated', () => {
  const { tm, file } = teamForCwd();
  tm.addRole('shop', 'api-hand', { brief: 'b', cwd: '  api  ' });
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.ok(raw.roles && raw.roles['api-hand'], 'ENTER: the role reached the file');
  assert.strictEqual(raw.roles['api-hand'].cwd, 'api', 'addRole stores the trimmed form');
  tm.setRole('shop', 'api-hand', { cwd: '\tapi ' });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).roles['api-hand'].cwd, 'api',
    'and so does setRole, which does not go through pickRoleKeys');
});

test('role cwd: a FILE is not a directory and is refused', () => {
  const { tm, root, file, before } = teamForCwd();
  fs.writeFileSync(path.join(root, 'README.md'), 'x');
  assert.throws(() => tm.addRole('shop', 'api-hand', { cwd: 'README.md' }),
    /not an existing directory/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before);
});

test('role cwd: the LEAD role refuses one, and the reason names the fix (D3)', () => {
  // resolveSeatShape is never called with roleKey 'lead' — the lead's seat is
  // operator-created and standing — so a cwd there would be inert-but-believed
  // on exactly one role. That is the shape `type` and `tools` were cut for.
  const { home, root } = teamForCwd();
  const tm2 = createTeamManifest({ fs, clodexHome: home });
  assert.throws(
    () => tm2.createTeam({
      name: 'shop2', root: mkTmpRoot('cwdproj2-'),
      lead: 'l', roles: { lead: { cwd: 'api' } },
    }),
    /lead[\s\S]*not spawned by the team/,
    'the message must say WHY, because the operator CAN set that directory — just not here',
  );
  assert.ok(root, 'ENTER: the fixture built a real root');
});

test('role cwd: createTeam refuses an escaping cwd on a seeded role, and writes no team', () => {
  const home = mkHome();
  const root = fs.realpathSync(mkTmpRoot('cwdproj3-'));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.throws(
    () => tm.createTeam({ name: 'shop3', root, lead: 'l', roles: { hand: { cwd: '../outside' } } }),
    /outside the team root/,
  );
  assert.ok(!fs.existsSync(path.join(home, 'teams', 'shop3', 'team.json')),
    'a brand-new file must not be born carrying a cwd every other door refuses');
});

test('role cwd: setRole validates the patch, and a refusal leaves the stored value alone', () => {
  const { tm, file } = teamForCwd();
  tm.addRole('shop', 'api-hand', { cwd: 'api' });
  const before = fs.readFileSync(file, 'utf-8');
  assert.throws(() => tm.setRole('shop', 'api-hand', { cwd: '/etc' }), /absolute/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before);
  assert.strictEqual(tm.loadManifest('shop').roles['api-hand'].cwd, 'api',
    'ENTER: the previously-stored cwd is still there — a partial write would have cleared it');
});

test('role cwd: an UNCHANGED cwd is not re-validated, so a stale one cannot block an unrelated edit', () => {
  // The popover's save patch always carries `cwd`, so gating on presence made
  // editing the BRIEF re-validate a path nobody touched — and once that
  // directory is deleted the operator cannot fix the brief without also
  // clearing a cwd they never meant to change. Dropping the key from the patch
  // would have preserved the same value, so re-sending it is not a new grant.
  const { tm, root, file } = teamForCwd();
  tm.addRole('shop', 'api-hand', { brief: 'old', cwd: 'api' });
  fs.rmSync(path.join(root, 'api'), { recursive: true });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).roles['api-hand'].cwd, 'api',
    'ENTER: a cwd is stored whose directory is now gone — the state the gate used to refuse');
  tm.setRole('shop', 'api-hand', { brief: 'new', cwd: 'api' });
  const m = tm.loadManifest('shop');
  assert.strictEqual(m.roles['api-hand'].brief, 'new', 'the unrelated field saved');
  assert.strictEqual(m.roles['api-hand'].cwd, 'api', 'and the stale cwd rode through untouched');
});

test('role cwd: a CHANGED cwd is still refused even when the stored one is already stale', () => {
  // The narrowing above must not become "once a role has a cwd, any cwd goes":
  // the exemption is keyed on the value being IDENTICAL to what is on disk.
  const { tm, root, file } = teamForCwd();
  tm.addRole('shop', 'api-hand', { cwd: 'api' });
  fs.rmSync(path.join(root, 'api'), { recursive: true });
  const before = fs.readFileSync(file, 'utf-8');
  assert.throws(() => tm.setRole('shop', 'api-hand', { cwd: '/etc' }), /absolute/);
  assert.throws(() => tm.setRole('shop', 'api-hand', { cwd: '../outside' }), /outside the team root/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before,
    'ENTER: both refusals left the file byte-identical');
  // Whitespace around an identical value is still identical (the stored form is
  // trimmed), but a DIFFERENT relative path is a fresh grant and gets the gate.
  tm.setRole('shop', 'api-hand', { cwd: ' api ' });
  assert.strictEqual(tm.loadManifest('shop').roles['api-hand'].cwd, 'api');
  assert.throws(() => tm.setRole('shop', 'api-hand', { cwd: 'other' }),
    /not an existing directory/, 'a new relative path is validated as usual');
});

test('role cwd: setRole with a BLANK cwd clears the key rather than storing an empty string', () => {
  // path.resolve(root, '') IS root, so '' on disk would be a value meaning
  // exactly what its absence means. The popover's cleared text input sends ''.
  const { tm, file } = teamForCwd();
  tm.addRole('shop', 'api-hand', { cwd: 'api' });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).roles['api-hand'].cwd, 'api',
    'ENTER: there was a cwd to clear');
  tm.setRole('shop', 'api-hand', { cwd: '  ' });
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.ok(!('cwd' in raw.roles['api-hand']), 'the key is GONE, not empty-stringed');
  assert.strictEqual(tm.loadManifest('shop').roles['api-hand'].cwd, null);
});

test('role cwd: a non-string is refused by the schema', () => {
  const { tm } = teamForCwd();
  assert.throws(() => tm.addRole('shop', 'api-hand', { cwd: 42 }), /cwd must be a string/);
});

test('role cwd: a hand-edited bad cwd LOADS rather than breaking the whole team', () => {
  // loadManifest runs inside every caller's best-effort catch, so a throw here
  // would make a team with one bad role read as NO TEAM everywhere at once —
  // no roster, no ticket resolution, no surface left to fix it from. The bad
  // value is neutralized at SPAWN instead (resolve-seat-shape.test.js).
  const home = mkHome();
  const root = fs.realpathSync(mkTmpRoot('cwdproj4-'));
  mkTeam(home, 'shop', { root, lead: 'l', roles: { lead: {}, hand: { cwd: '/etc' } } });
  const tm = createTeamManifest({ fs, clodexHome: home });
  const m = tm.loadManifest('shop');
  assert.strictEqual(m.roles.hand.cwd, '/etc', 'carried through the load as written');
  assert.strictEqual(tm.resolveTeam(root).name, 'shop',
    'ENTER: the team still resolves — this is the property the load-path leniency buys');
});

// t751. The `<team>-lead` default is minted by two front doors that never meet —
// team:createBare (ipc-handlers) and _handleTeamCreate (team-tickets) — and
// createTeam refuses neither: it sees only the finished seat name, so an
// overflowing default surfaces as a refusal of a `lead` field the caller never
// supplied. Both boundaries are pinned as literals rather than computed from
// SEAT_NAME_MAX, so a change to the limit fails here instead of agreeing with
// itself.
test('t751 defaultLeadSeat: <name>-lead by default, an explicit lead verbatim', () => {
  assert.strictEqual(defaultLeadSeat('shop', null), 'shop-lead');
  assert.strictEqual(defaultLeadSeat('shop', undefined), 'shop-lead');
  assert.strictEqual(defaultLeadSeat('shop', 'boss'), 'boss');
  // An over-long EXPLICIT lead passes through to the writer, whose refusal names
  // the field the caller actually supplied.
  assert.strictEqual(defaultLeadSeat('shop', 'b'.repeat(65)), 'b'.repeat(65));
});

test('t751 defaultLeadSeat: the 64-char seat limit binds on the MINTED default, both sides', () => {
  assert.strictEqual(SEAT_NAME_MAX, 64, 'the limit the session-name grammar sets');
  // 59 + '-lead' = exactly 64: the last team name that can mint its own lead.
  assert.strictEqual(defaultLeadSeat('a'.repeat(59), null), `${'a'.repeat(59)}-lead`);
  assert.throws(() => defaultLeadSeat('a'.repeat(60), null), /is too long/,
    'one character more and the seat name is 65');
});

test('t857 createTeam/loadManifest: `sandboxed: true` is written and carried; without it the key is absent', () => {
  const home = mkHome();
  const boxedRoot = mkTmpRoot('boxed-');
  const plainRoot = mkTmpRoot('plain-');
  const tm = createTeamManifest({ fs, clodexHome: home });

  const boxed = tm.createTeam({ name: 'boxed', root: boxedRoot, lead: 'boxed-lead', sandboxed: true });
  assert.strictEqual(boxed.sandboxed, true, 'the create result carries the flag');
  const boxedDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'boxed', 'team.json'), 'utf-8'));
  assert.strictEqual(boxedDisk.sandboxed, true, 'and it reached team.json');
  assert.strictEqual(tm.loadManifest('boxed').sandboxed, true, 'and survives a fresh load');

  const plain = tm.createTeam({ name: 'plain', root: plainRoot, lead: 'plain-lead' });
  assert.strictEqual(plain.sandboxed, false, 'an unflagged create loads as not sandboxed');
  const plainDisk = JSON.parse(fs.readFileSync(path.join(home, 'teams', 'plain', 'team.json'), 'utf-8'));
  assert.ok(!('sandboxed' in plainDisk), 'the key is ABSENT from an unflagged manifest, not written false');
  assert.strictEqual(tm.loadManifest('plain').sandboxed, false, 'and loads as a literal false, never undefined');
});

test('t857 resolveTeam: a sandboxed team never owns a desktop cwd, a plain one at the same depth still does', () => {
  const home = mkHome();
  const boxedRoot = mkTmpRoot('boxed-');
  const plainRoot = mkTmpRoot('plain-');
  mkTeam(home, 'boxed', { ...validManifest(boxedRoot), sandboxed: true });
  mkTeam(home, 'plain', validManifest(plainRoot));
  const tm = createTeamManifest({ fs, clodexHome: home });

  assert.strictEqual(tm.loadManifest('boxed').sandboxed, true,
    'ENTER: both manifests load, so a null below is the skip and not a broken fixture');
  assert.strictEqual(tm.loadManifest('plain').sandboxed, false);

  assert.strictEqual(tm.resolveTeam(path.join(boxedRoot, 'src', 'deep')), null,
    'a seat sitting inside the sandboxed root belongs to no desktop team');
  assert.strictEqual(tm.resolveTeam(boxedRoot), null, 'the root itself resolves to nothing too');
  assert.strictEqual(tm.resolveTeam(path.join(plainRoot, 'src', 'deep')).name, 'plain',
    'the same cwd shape one root over still resolves');
  assert.strictEqual(tm.findProjectRoot(path.join(boxedRoot, 'src')), null,
    'and the resolution every caller goes through agrees');
});

function stashOnDisk(home) {
  return JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf-8')).removedRoleAccounts;
}

test('t1092: removing reviewer with an account and re-adding it carries the account onto the stock mint', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.setRole('shop', 'reviewer', { account: 'work' });
  assert.strictEqual(tm.loadManifest('shop').roles.reviewer.account, 'work', 'ENTER: the reviewer carries an account before removal');

  tm.removeRole('shop', 'reviewer', { operator: true });
  assert.deepStrictEqual(stashOnDisk(home), { reviewer: 'work' }, 'the removal stashed the label');

  const team = tm.addRole('shop', 'reviewer', {}, { operator: true });
  const stock = tm.loadManifest('shop');
  assert.deepStrictEqual(team.roles.reviewer, {
    template: STOCK_ROLE_DEFS.reviewer.template || null, prompt: STOCK_ROLE_DEFS.reviewer.prompt,
    brief: STOCK_ROLE_DEFS.reviewer.brief || null, dispatch: 'standing', cwd: null, account: 'work', idleClear: null,
  });
  assert.deepStrictEqual(stock.roles.reviewer, team.roles.reviewer, 'and the same on disk');
  assert.strictEqual(team.accountCarried, 'work');
  assert.strictEqual(stashOnDisk(home), undefined, 'the re-add consumed the stash');
});

test('t1092: removing a reviewer with no account and re-adding it leaves account null and no stash', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.removeRole('shop', 'reviewer', { operator: true });
  assert.strictEqual(stashOnDisk(home), undefined, 'nothing to stash');
  const team = tm.addRole('shop', 'reviewer', {}, { operator: true });
  assert.deepStrictEqual(team.roles.reviewer, {
    template: STOCK_ROLE_DEFS.reviewer.template || null, prompt: STOCK_ROLE_DEFS.reviewer.prompt,
    brief: STOCK_ROLE_DEFS.reviewer.brief || null, dispatch: 'standing', cwd: null, account: null, idleClear: null,
  });
  assert.strictEqual(team.accountCarried, null);
  assert.strictEqual(stashOnDisk(home), undefined);
});

test('t1092: an ordinary role removed with an account gets it back unless the re-add def carries its own', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.addRole('shop', 'runner', { brief: 'r', account: 'work' });
  tm.removeRole('shop', 'runner');
  assert.deepStrictEqual(stashOnDisk(home), { runner: 'work' });

  const back = tm.addRole('shop', 'runner', { brief: 'r' });
  assert.deepStrictEqual(back.roles.runner, {
    template: null, prompt: null, brief: 'r', dispatch: 'standing', cwd: null, account: 'work', idleClear: null,
  });
  assert.strictEqual(back.accountCarried, 'work');
  assert.strictEqual(stashOnDisk(home), undefined);

  tm.removeRole('shop', 'runner');
  assert.deepStrictEqual(stashOnDisk(home), { runner: 'work' });
  const own = tm.addRole('shop', 'runner', { brief: 'r', account: 'other' });
  assert.deepStrictEqual(own.roles.runner, {
    template: null, prompt: null, brief: 'r', dispatch: 'standing', cwd: null, account: 'other', idleClear: null,
  });
  assert.strictEqual(own.accountCarried, null);
  assert.strictEqual(stashOnDisk(home), undefined, 'the stash entry is deleted even when the def brought its own account');
});

test('t1092: a stale stash key for a role never re-added survives loadManifest round-trips without a warning', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  const tm = createTeamManifest({ fs, clodexHome: home });
  tm.createTeam({ name: 'shop', root, lead: 'clodex' });
  tm.addRole('shop', 'runner', { brief: 'r', account: 'work' });
  tm.removeRole('shop', 'runner');
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    const team = tm.loadManifest('shop');
    assert.deepStrictEqual(team.droppedFields, []);
    tm.setRole('shop', 'hand', { brief: 'still here' });
    assert.deepStrictEqual(stashOnDisk(home), { runner: 'work' }, 'another mutator write leaves the stash intact');
    tm.loadManifest('shop');
  } finally {
    console.warn = origWarn;
  }
  assert.deepStrictEqual(warns, []);
});

const TRUNK_ROWS = [
  ['main', 'main'],
  ['release/2.x', 'release/2.x'],
  ['  master  ', 'master'],
  ['@head', '@head'],
  ['@other', null],
  ['feat@head', null],
  ['', null],
  ['   ', null],
  [undefined, null],
  [42, null],
  ['../../etc', null],
  ['main..evil', null],
  ['-rf', null],
  ['has space', null],
  ['semi;colon', null],
  ['a'.repeat(121), null],
];

for (const [raw, want] of TRUNK_ROWS) {
  test(`trunk ${JSON.stringify(raw)} loads as ${JSON.stringify(want)}`, () => {
    const home = mkHome();
    const root = mkTmpRoot('proj-');
    mkTeam(home, 'shop', { ...validManifest(root), ...(raw === undefined ? {} : { trunk: raw }) });
    const tm = createTeamManifest({ fs, clodexHome: home });
    assert.strictEqual(tm.loadManifest('shop').trunk, want);
  });
}

test('setTeamTrunk writes a valid branch, clears on null, and refuses a traversal-shaped one', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.strictEqual(tm.setTeamTrunk('shop', 'main').trunk, 'main');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf8')).trunk, 'main');
  assert.throws(() => tm.setTeamTrunk('shop', '../x'), /trunk must be a branch name/);
  assert.strictEqual(tm.loadManifest('shop').trunk, 'main', 'a refused write leaves the stored value');
  assert.strictEqual(tm.setTeamTrunk('shop', null).trunk, null);
  assert.ok(!('trunk' in JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf8'))));
});

test('setTeamTrunk round-trips @head and refuses @other with the branch-name message', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.strictEqual(tm.setTeamTrunk('shop', '@head').trunk, '@head');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf8')).trunk, '@head');
  assert.strictEqual(tm.loadManifest('shop').trunk, '@head');
  assert.throws(() => tm.setTeamTrunk('shop', '@other'), /trunk must be a branch name matching/);
  assert.strictEqual(tm.loadManifest('shop').trunk, '@head', 'a refused write leaves the stored value');
});

for (const [raw, want] of [['in-root', 'in-root'], ['sibling', 'sibling'], ['elsewhere', undefined], [true, undefined]]) {
  test(`worktrees ${JSON.stringify(raw)} loads as ${JSON.stringify(want)}`, () => {
    const home = mkHome();
    const root = mkTmpRoot('proj-');
    mkTeam(home, 'shop', { ...validManifest(root), worktrees: raw });
    const team = createTeamManifest({ fs, clodexHome: home }).loadManifest('shop');
    assert.strictEqual(team.worktrees, want);
    assert.strictEqual('worktrees' in team, want !== undefined);
  });
}

test('setTeamWorktrees writes in-root and sibling and refuses anything else', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.strictEqual(tm.setTeamWorktrees('shop', 'in-root').worktrees, 'in-root');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf8')).worktrees, 'in-root');
  assert.throws(() => tm.setTeamWorktrees('shop', 'elsewhere'), /worktrees must be one of sibling \| in-root/);
  assert.strictEqual(tm.loadManifest('shop').worktrees, 'in-root', 'a refused write leaves the stored value');
  assert.strictEqual(tm.setTeamWorktrees('shop', 'sibling').worktrees, 'sibling');
});

for (const [raw, want] of [[3, 3], [null, null], [0, undefined], [-2, undefined], [2.5, undefined], ['3', undefined]]) {
  test(`maxHands ${JSON.stringify(raw)} loads as ${JSON.stringify(want)}`, () => {
    const home = mkHome();
    const root = mkTmpRoot('proj-');
    mkTeam(home, 'shop', { ...validManifest(root), maxHands: raw });
    const team = createTeamManifest({ fs, clodexHome: home }).loadManifest('shop');
    assert.strictEqual(team.maxHands, want);
    assert.strictEqual('maxHands' in team, want !== undefined);
  });
}

test('setTeamMaxHands round-trips a positive integer and null, and refuses anything else', () => {
  const home = mkHome();
  const root = mkTmpRoot('proj-');
  mkTeam(home, 'shop', validManifest(root));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.strictEqual('maxHands' in tm.loadManifest('shop'), false, 'ENTER: unset before the write');
  assert.strictEqual(tm.setTeamMaxHands('shop', 3).maxHands, 3);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf8')).maxHands, 3);
  for (const bad of [0, -1, 1.5, 'x']) {
    assert.throws(() => tm.setTeamMaxHands('shop', bad), /maxHands must be a positive integer, or null for off/);
  }
  assert.strictEqual(tm.loadManifest('shop').maxHands, 3, 'a refused write leaves the stored value');
  assert.strictEqual(tm.setTeamMaxHands('shop', null).maxHands, null);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'teams', 'shop', 'team.json'), 'utf8')).maxHands, null);
});

test('role cwd: a child directory named ..cache is inside the root and is stored', () => {
  const { tm, root, file } = teamForCwd();
  fs.mkdirSync(path.join(root, '..cache'));
  tm.addRole('shop', 'api-hand', { brief: 'b', cwd: '..cache' });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).roles['api-hand'].cwd, '..cache');
});

test('loadManifest carries the roster rows: [] with no roster.json, the normalised rows with one', () => {
  const home = mkHome();
  mkTeam(home, 'shop', validManifest('/p/shop'));
  const tm = createTeamManifest({ fs, clodexHome: home });
  assert.deepStrictEqual(tm.loadManifest('shop').roster, []);
  fs.writeFileSync(path.join(home, 'teams', 'shop', 'roster.json'), JSON.stringify({ version: 1, seats: [
    { seat: 'shop-runner-2', role: 'runner', since: 5, by: 'ticket-loop', ticket: 't9', extra: 'dropped' },
  ] }));
  assert.deepStrictEqual(tm.loadManifest('shop').roster, [
    { seat: 'shop-runner-2', role: 'runner', gen: null, since: 5, by: 'ticket-loop', ticket: 't9' },
  ]);
});
