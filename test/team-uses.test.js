'use strict';
// team-uses.test.js — t702. The roles popover shows what each role USES and
// whether the team owns it. The list is the Gather plan re-read: same walk, same
// order, same verdict per piece, so the popover, `[agent:team gather dry]` and
// the applied report cannot disagree.
//
// `usesByRole` is the whole testable surface — the popover itself is DOM-bound
// and untested by design (its header says so). Two facts about it are worth more
// than the mapping table and are pinned separately: `bytes` (a whole library
// file) never reaches the result or the IPC reply, and the badges FLIP from
// library to team when Gather is applied, which is the only reason the list is
// derived from the plan rather than from the manifest.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { usesByRole, planGather } = require('../team-gather');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createEngine } = require('./lib/engine-isolation');
const { mkTmpRoot } = require('./lib/tmp-roots');

const silent = { info() {}, warn() {}, error() {} };
const entries = (m) => [...m.entries()];

// ── group 1: the mapping, pure ──────────────────────────────────────────────

// Every action/reason combination planGather can emit, across two roles, with
// `bytes` present on the copy item exactly as the leaf produces it.
const ALL_ACTIONS = [
  { kind: 'system', stem: 'own', role: 'hand', via: 'role.prompt', action: 'kept' },
  { kind: 'templates', stem: 'hs', role: 'hand', via: 'role.template', action: 'copy', bytes: 'LIBRARY FILE BODY' },
  { kind: 'append', stem: 'p:knowledge', role: 'hand', via: 'template.appendPromptFiles', action: 'skipped', reason: 'plugin ref' },
  { kind: 'append', stem: '../esc', role: 'hand', via: 'template.appendPromptFiles', action: 'skipped', reason: 'bad stem' },
  { kind: 'exec', stem: 'nowhere', role: 'hand', via: 'template.execCommands', action: 'missing' },
  { kind: 'system', stem: 'r', role: 'reviewer', via: 'role.prompt', action: 'copy', bytes: 'ANOTHER BODY' },
];

// The SHARED-STEM case. planGather emits one item per kind+stem across the whole
// team, so a second role naming a stem an earlier role already named contributes
// no item of its own — it is recorded as an `also` on the first one. Without the
// fan-out below, such a role maps to [] and the popover says "uses nothing" about
// a role that uses a whole template.
const SHARED_STEM = [
  {
    kind: 'templates', stem: 'hs', role: 'designer', via: 'role.template', action: 'copy', bytes: 'TPL',
    also: [{ role: 'archivist', via: 'role.template' }],
  },
  {
    kind: 'append', stem: 'proj', role: 'designer', via: 'template.appendPromptFiles', action: 'kept',
    also: [{ role: 'archivist', via: 'template.appendPromptFiles' }],
  },
];

test('t702 usesByRole: the whole map — five verdicts, discovery order, roles kept apart', () => {
  // ENTER: the input really carries every action AND both skip reasons, or the
  // table below asserts a mapping over cases that were never present.
  assert.deepStrictEqual(
    [...new Set(ALL_ACTIONS.map((i) => (i.action === 'skipped' ? `skipped/${i.reason}` : i.action)))].sort(),
    ['copy', 'kept', 'missing', 'skipped/bad stem', 'skipped/plugin ref'],
    'ENTER: all five action/reason combinations are in the fixture',
  );

  assert.deepStrictEqual(entries(usesByRole(ALL_ACTIONS)), [
    ['hand', [
      { kind: 'system', stem: 'own', via: 'role.prompt', where: 'team' },
      { kind: 'templates', stem: 'hs', via: 'role.template', where: 'library' },
      { kind: 'append', stem: 'p:knowledge', via: 'template.appendPromptFiles', where: 'plugin' },
      { kind: 'append', stem: '../esc', via: 'template.appendPromptFiles', where: 'missing' },
      { kind: 'exec', stem: 'nowhere', via: 'template.execCommands', where: 'missing' },
    ]],
    ['reviewer', [
      { kind: 'system', stem: 'r', via: 'role.prompt', where: 'library' },
    ]],
  ], 'kept→team, copy→library, plugin ref→plugin, bad stem→missing, missing→missing');
});

test('t702 usesByRole: `bytes` is never carried into the result', () => {
  // The popover must not receive library FILE CONTENTS. deepStrictEqual above
  // would already catch an extra key, but this states the property by name and
  // over every entry, so it survives a future widening of the table.
  const withBytes = ALL_ACTIONS.filter((i) => 'bytes' in i);
  assert.strictEqual(withBytes.length, 2, 'ENTER: two fixture items carry bytes');

  for (const [role, list] of usesByRole(ALL_ACTIONS)) {
    for (const u of list) {
      assert.deepStrictEqual(Object.keys(u).sort(), ['kind', 'stem', 'via', 'where'],
        `${role}/${u.stem}: exactly the four display fields, no bytes`);
    }
  }
});

test('t702 usesByRole: a role that references nothing is PRESENT with an empty list', () => {
  // Absent and empty are different states to a renderer: absent falls through to
  // whatever a missing key renders as, empty says "uses nothing" in words. A role
  // with no refs contributes no plan items at all, so the role KEYS are a second
  // argument — the plan cannot name a role it never walked.
  const items = [{ kind: 'system', stem: 'h', role: 'hand', via: 'role.prompt', action: 'kept' }];
  assert.deepStrictEqual(items.filter((i) => i.role === 'lead'), [],
    'ENTER: the plan carries no item for `lead` — it references nothing');

  assert.deepStrictEqual(entries(usesByRole(items, ['lead', 'hand'])), [
    ['lead', []],
    ['hand', [{ kind: 'system', stem: 'h', via: 'role.prompt', where: 'team' }]],
  ], 'lead is present-and-empty, in manifest order, ahead of the roles the plan named');

  assert.deepStrictEqual(entries(usesByRole([], ['lead'])), [['lead', []]],
    'and a whole team that references nothing still yields one entry per role');
});

test('t702 usesByRole: a role SHARING a stem gets its own rows, not an empty list', () => {
  // ENTER: the plan really does carry no item whose own `role` is the archivist —
  // its pieces exist only as `also` entries. Without this the subject below would
  // pass against a plan that simply listed the archivist twice.
  assert.deepStrictEqual(SHARED_STEM.filter((i) => i.role === 'archivist'), [],
    'ENTER: the archivist owns no plan item of its own');

  assert.deepStrictEqual(entries(usesByRole(SHARED_STEM, ['designer', 'archivist'])), [
    ['designer', [
      { kind: 'templates', stem: 'hs', via: 'role.template', where: 'library' },
      { kind: 'append', stem: 'proj', via: 'template.appendPromptFiles', where: 'team' },
    ]],
    ['archivist', [
      { kind: 'templates', stem: 'hs', via: 'role.template', where: 'library' },
      { kind: 'append', stem: 'proj', via: 'template.appendPromptFiles', where: 'team' },
    ]],
  ], 'both roles show the shared pieces, each with the via IT used and the one shared verdict');
});

test('t702 planGather: a role re-mentioning a stem is recorded ONCE, and its own re-mention is silent', () => {
  // Where the de-duplication actually lives. Two facts in one subject because
  // they are the same rule: `also` is per-ROLE, so a role that names one stem
  // twice (prompt and template both pointing at it) must not appear twice in its
  // own uses list, and the ORIGINATING role is never added to its own `also`.
  const team = {
    name: 't',
    dir: '/teams/t',
    roles: { designer: { prompt: 'h', template: 'hs' }, archivist: { template: 'hs' } },
  };
  const sources = {
    libraryPath: () => '/lib',
    readLibrary: () => 'BODY',
    teamHas: () => false,
    // The template names the SAME system stem the designer already named, which
    // is the t701 dedupe case, plus one of its own.
    readTemplateForWalk: () => ({ systemPromptFile: 'h', appendPromptFiles: ['proj'] }),
  };

  const { items } = planGather(team, sources);
  const shared = items.find((i) => i.kind === 'templates' && i.stem === 'hs');
  assert.ok(shared, 'ENTER: the shared template is in the plan');

  assert.deepStrictEqual(shared.also, [{ role: 'archivist', via: 'role.template' }],
    'the archivist is recorded once on the designer\'s item — never the designer itself');
  // The designer names `h` TWICE — as its prompt and again through its template.
  // The second is silent (no designer entry); the archivist's reach through the
  // shared template is a different role and IS recorded, which is why this list
  // has exactly one entry rather than none or two.
  const own = items.find((i) => i.kind === 'system' && i.stem === 'h');
  assert.deepStrictEqual(own.also, [{ role: 'archivist', via: 'template.systemPromptFile' }],
    'a same-role re-mention adds nothing; the other role\'s reach through the template does');

  assert.deepStrictEqual(usesByRole(items, Object.keys(team.roles)).get('designer').map((u) => `${u.kind}/${u.stem}`),
    ['system/h', 'templates/hs', 'append/proj'],
    'so the designer lists each piece exactly once');
});

test('t702 usesByRole GUARD: junk in, empty map out — never a throw', () => {
  // GUARD PIN: the popover calls this with `res.items` from an IPC reply it did
  // not validate. A throw here empties the whole roles list, so every non-array
  // and every non-object item must be skipped rather than mapped.
  for (const junk of [null, undefined, 'items', 42, {}]) {
    assert.deepStrictEqual(entries(usesByRole(junk)), [], `${JSON.stringify(junk)} → empty map`);
  }
  assert.deepStrictEqual(entries(usesByRole([null, 'x', { kind: 'system' }, { role: '', kind: 'system' }])), [],
    'an item with no usable role is dropped, not filed under ""');
});

// ── group 2: a real plan → uses, and the flip on gather ─────────────────────

// A real temp ~/.clodex: the team owns one exec def, the library has the rest,
// one exec def exists nowhere, and one append stem is a plugin ref. Every `where`
// the badge can show is reachable from this one fixture.
const T702_LIBRARY = {
  'prompts/system/h.md': '# hand prompt\n',
  'prompts/append/proj.md': '# project knowledge\n',
  'templates/hs.json': '{\n  "name": "hs",\n  "type": "claude",\n'
    + '  "appendPromptFiles": ["proj", "p:knowledge"],\n'
    + '  "execCommands": ["lib-run", "own-run", "nowhere"]\n}',
  'exec/lib-run.json': '{"argv":["/bin/true"]}',
};

// `archivist` SHARES the hand's template and names no prompt: it owns no plan
// item of its own, so it is the role that rendered "uses nothing" before the
// `also` fan-out existed. It is in the real fixture, not only the pure one,
// because the bug was in planGather's walk rather than in the mapping.
const T702_ROLES = {
  lead: { brief: 'the lead' },
  hand: { prompt: 'h', template: 'hs' },
  archivist: { template: 'hs' },
};

function mkHome(prefix) {
  const tmp = mkTmpRoot(prefix);
  const home = path.join(tmp, 'clodex-home');
  const repo = path.join(tmp, 'repo');
  const userData = path.join(tmp, 'userdata');
  const dir = path.join(home, 'teams', 't');
  for (const d of [repo, userData, dir]) fs.mkdirSync(d, { recursive: true });
  for (const [rel, body] of Object.entries(T702_LIBRARY)) {
    const p = path.join(home, 'library', rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  // The one piece the team ALREADY owns, so `team` is reachable before any
  // gather runs — otherwise the pre-gather table could not distinguish "owned"
  // from "not yet gathered" at all.
  fs.mkdirSync(path.join(dir, 'exec'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'exec', 'own-run.json'), '{"argv":["/bin/true"]}');
  fs.writeFileSync(path.join(dir, 'team.json'),
    JSON.stringify({ root: repo, lead: 't-lead', roles: T702_ROLES }, null, 2));
  return { tmp, home, dir, eng: createEngine({ userDataPath: userData, seams: { registryDir: home }, log: silent }) };
}

// Each row's `where` is a LITERAL, not derived from the item it describes: the
// table's job is to state five different verdicts over one walk, and a computed
// column would assert only that the code agrees with itself.
const BEFORE_GATHER = [
  ['hand', 'system', 'h', 'library'],
  ['hand', 'templates', 'hs', 'library'],
  ['hand', 'append', 'proj', 'library'],
  ['hand', 'append', 'p:knowledge', 'plugin'],
  ['hand', 'exec', 'lib-run', 'library'],
  ['hand', 'exec', 'own-run', 'team'],
  ['hand', 'exec', 'nowhere', 'missing'],
  // The archivist's rows come entirely from `also` fan-out — same stems, same
  // verdicts, and every one of them inherited through the template it shares.
  ['archivist', 'templates', 'hs', 'library'],
  ['archivist', 'append', 'proj', 'library'],
  ['archivist', 'append', 'p:knowledge', 'plugin'],
  ['archivist', 'exec', 'lib-run', 'library'],
  ['archivist', 'exec', 'own-run', 'team'],
  ['archivist', 'exec', 'nowhere', 'missing'],
];

const flat = (m) => [...m.entries()].flatMap(([role, list]) => list.map((u) => [role, u.kind, u.stem, u.where]));

test('t702 real plan: every badge a role can show, over one real team', () => {
  const { eng } = mkHome('clx-t702-plan-');

  const rows = flat(usesByRole(eng.gatherTeam('t', { dry: true }).items, Object.keys(T702_ROLES)));

  assert.deepStrictEqual(rows, BEFORE_GATHER, 'the plan, rendered: four verdicts in discovery order');
  // ENTER for the flip below, stated here where the table is: the pre-gather
  // list really does contain library rows. Without them "everything says team
  // afterwards" would be true of a fixture that said team all along.
  assert.ok(rows.some(([, , , w]) => w === 'library'), 'ENTER: at least one piece is borrowed before the gather');
});

test('gather keeps a team template that exists but cannot be read', { skip: typeof process.getuid === 'function' && process.getuid() === 0 && 'root reads a 000 file' }, () => {
  const { eng, dir } = mkHome('clx-gather-000-');
  const file = path.join(dir, 'templates', 'hs.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = '{"type":"claude","protectCredentials":true}';
  fs.writeFileSync(file, bytes);
  fs.chmodSync(file, 0o000);
  try {
    assert.throws(() => fs.readFileSync(file), /EACCES|EPERM/, 'ENTER: the file is unreadable');
    const applied = eng.gatherTeam('t', {});
    assert.deepStrictEqual(applied.items.filter((i) => i.kind === 'templates').map((i) => i.action), ['kept']);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0);
    fs.chmodSync(file, 0o600);
    assert.strictEqual(fs.readFileSync(file, 'utf-8'), bytes);
  } finally {
    fs.chmodSync(file, 0o600);
  }
});

const OWN_PIECES = [
  { kind: 'system', stem: 'h', rel: 'prompts/system/h.md' },
  { kind: 'append', stem: 'proj', rel: 'prompts/append/proj.md' },
  { kind: 'templates', stem: 'hs', rel: 'templates/hs.json' },
  { kind: 'exec', stem: 'lib-run', rel: 'exec/lib-run.json' },
];
const actionsOf = (items) => items.map((i) => [i.kind, i.stem, i.action]);

for (const { kind, stem, rel } of OWN_PIECES) {
  test(`gather keeps a team ${kind} file that exists but cannot be read`, { skip: typeof process.getuid === 'function' && process.getuid() === 0 && 'root reads a 000 file' }, () => {
    const { eng, dir } = mkHome('clx-gather-kind-000-');
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'team bytes');
    fs.chmodSync(file, 0o000);
    try {
      assert.throws(() => fs.readFileSync(file), /EACCES|EPERM/, 'ENTER: the file is unreadable');
      assert.deepStrictEqual(actionsOf(eng.gatherTeam('t', {}).items.filter((i) => i.kind === kind && i.stem === stem)), [[kind, stem, 'kept']]);
      assert.strictEqual(fs.statSync(file).mode & 0o777, 0);
    } finally {
      fs.chmodSync(file, 0o600);
    }
    assert.strictEqual(fs.readFileSync(file, 'utf-8'), 'team bytes');
  });

  test(`gather keeps a team ${kind} link whose target is missing`, () => {
    const { eng, dir, tmp } = mkHome('clx-gather-kind-link-');
    const file = path.join(dir, rel);
    const target = path.join(tmp, 'not-mounted', 'piece');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.symlinkSync(target, file);
    assert.strictEqual(fs.existsSync(file), false, 'ENTER: the link leads nowhere');
    assert.deepStrictEqual(actionsOf(eng.gatherTeam('t', {}).items.filter((i) => i.kind === kind && i.stem === stem)), [[kind, stem, 'kept']]);
    assert.strictEqual(fs.readlinkSync(file), target);
  });
}

test('gather follows no library reference for a team template that does not read', () => {
  const { eng, dir, tmp } = mkHome('clx-gather-walk-');
  assert.deepStrictEqual(eng.gatherTeam('t', { dry: true }).items.length, 7, 'ENTER: the library template leads to five more pieces');
  fs.mkdirSync(path.join(dir, 'templates'), { recursive: true });
  fs.symlinkSync(path.join(tmp, 'not-mounted', 'hs.json'), path.join(dir, 'templates', 'hs.json'));
  const applied = eng.gatherTeam('t', {});
  assert.deepStrictEqual(actionsOf(applied.items), [['system', 'h', 'copied'], ['templates', 'hs', 'kept']]);
  assert.deepStrictEqual([fs.existsSync(path.join(dir, 'prompts', 'append')), fs.readdirSync(path.join(dir, 'exec'))], [false, ['own-run.json']]);
});

test('t702 the flip: applying Gather turns every `library` row into `team`, and nothing else moves', () => {
  const { eng } = mkHome('clx-t702-flip-');
  const before = flat(usesByRole(eng.gatherTeam('t', { dry: true }).items, Object.keys(T702_ROLES)));
  assert.deepStrictEqual(before, BEFORE_GATHER, 'ENTER: the pre-gather table, with its library rows');

  const applied = eng.gatherTeam('t', {});
  assert.strictEqual(applied.failed.length, 0, `ENTER: the gather really wrote: ${JSON.stringify(applied.failed)}`);

  const after = flat(usesByRole(eng.gatherTeam('t', { dry: true }).items, Object.keys(T702_ROLES)));

  assert.deepStrictEqual(after, BEFORE_GATHER.map(([r, k, s, w]) => [r, k, s, w === 'library' ? 'team' : w]),
    'library → team; the plugin ref, the already-owned piece and the missing one are unchanged');
  assert.deepStrictEqual(after.map(([r, k, s]) => [r, k, s]), before.map(([r, k, s]) => [r, k, s]),
    'and the same pieces in the same order — the gather changed ownership, not the walk');
});

test('t702 real plan: the role that SHARES a template shows it, and does not say "uses nothing"', () => {
  // The regression this rework fixes, stated over a real gather rather than a
  // hand-built plan: the archivist names only a template the hand already named,
  // so before the `also` fan-out it contributed zero items and rendered as a role
  // that uses nothing while it uses a whole template.
  const { eng } = mkHome('clx-t702-shared-');
  const items = eng.gatherTeam('t', { dry: true }).items;
  assert.deepStrictEqual(items.filter((i) => i.role === 'archivist'), [],
    'ENTER: the plan still carries no item OWNED by the archivist — the walk is unchanged');

  const rows = usesByRole(items, Object.keys(T702_ROLES)).get('archivist');

  assert.ok(rows.length, 'the archivist is not empty — this is the "uses nothing" falsehood, fixed');
  assert.deepStrictEqual(rows.map((u) => `${u.kind}/${u.stem}`),
    ['templates/hs', 'append/proj', 'append/p:knowledge', 'exec/lib-run', 'exec/own-run', 'exec/nowhere'],
    'it shows the template it names plus every piece that template brings in');
  assert.deepStrictEqual(rows.filter((u) => u.via === 'role.template').map((u) => u.stem), ['hs'],
    'exactly one piece is named by the role itself; the rest are ↳ template-inherited');
});

test('t702 the lead references nothing, and says so rather than vanishing', () => {
  const { eng } = mkHome('clx-t702-lead-');
  const plan = eng.gatherTeam('t', { dry: true });
  assert.deepStrictEqual(plan.items.filter((i) => i.role === 'lead'), [],
    'ENTER: this team\'s lead names no prompt and no template, so the plan skips it');

  assert.deepStrictEqual(usesByRole(plan.items, Object.keys(T702_ROLES)).get('lead'), [],
    'the popover gets an empty list to render as "uses nothing"');
});

// ── group 3: the IPC edge strips bytes, the leaf keeps them ─────────────────

function mkGatherDoor(gatherTeam) {
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: silent,
    gatherTeam,
  });
  return (name, opts) => handlers.get('team:gather')(null, name, opts);
}

const LISTS = ['items', 'copied', 'kept', 'skipped', 'missing', 'failed'];

test('t702 ipc: no item in any of the six lists carries `bytes`, dry or applied', () => {
  const { eng } = mkHome('clx-t702-ipc-');
  const door = mkGatherDoor(eng.gatherTeam);

  for (const [label, opts] of [['dry', { dry: true }], ['applied', {}]]) {
    const res = door('t', opts);
    assert.strictEqual(res.ok, true, `${label}: ok (got ${res.error})`);
    // ENTER: there IS something to strip on this path. A reply whose lists were
    // all empty would satisfy every assertion below while stripping nothing.
    const seen = LISTS.flatMap((k) => (Array.isArray(res[k]) ? res[k] : []));
    assert.ok(seen.length, `ENTER (${label}): the reply carries items at all`);

    for (const k of LISTS) {
      for (const i of (Array.isArray(res[k]) ? res[k] : [])) {
        assert.ok(!('bytes' in i), `${label}: ${k}/${i.kind}/${i.stem} reached the renderer with bytes`);
      }
    }
  }
});

test('t702 ipc GUARD: the leaf still carries `bytes` — the strip is at the edge, not in gatherTeam', () => {
  // GUARD PIN: applyGather WRITES item.bytes. Had the strip been pushed down into
  // team-gather.js or engine.js instead, this file's other subject would still be
  // green and every gather would silently copy empty files. The direct call is
  // the intent path (`[agent:team gather]`), which must be unaffected.
  const { eng } = mkHome('clx-t702-leaf-');
  const plan = eng.gatherTeam('t', { dry: true });
  const copies = plan.items.filter((i) => i.action === 'copy');
  assert.ok(copies.length, 'ENTER: this fixture has pieces to copy');

  for (const i of copies) {
    assert.ok('bytes' in i && i.bytes != null && i.bytes.length,
      `${i.kind}/${i.stem}: the leaf keeps the file contents applyGather writes`);
  }
});

// ── group 4: what this ticket must NOT have widened ─────────────────────────

test('t702 preflight is untouched: LEVELS and KINDS are the arrays ~20 whole-array pins expect', () => {
  // The uses list is ONE mechanism, and preflight is not it: a finding still
  // means "something is owed", so a borrowed piece must stay silent there even
  // though it now shows a `library` badge two lines above. Source-shape, because
  // the tables are module constants with no runtime accessor.
  const src = fs.readFileSync(path.join(__dirname, '..', 'team-preflight.js'), 'utf8');
  assert.ok(/const LEVELS = \['warn', 'note'\];/.test(src), 'LEVELS is unchanged');
  assert.ok(/const KINDS = \['prompt', 'append', 'template', 'exec', 'verify', 'mcp', 'sandbox'\];/.test(src), 'KINDS has only the sandbox kind added');
});

// ── group 5: the renderer's copy ────────────────────────────────────────────

test('t702 parity: the renderer copy of usesByRole is byte-identical to the main-process one', () => {
  // The renderer CANNOT require team-gather.js: it requires `path`, and
  // build/build-web.js aliases only os/crypto/child_process, so the cross-boundary
  // require fails the browser bundle with `Could not resolve "path"` (verified by
  // building it). The function is therefore duplicated, and duplication with no
  // pin is drift with extra steps — this is the pin.
  const ROOT = path.join(__dirname, '..');
  const grab = (file) => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const at = src.indexOf('function usesByRole');
    assert.ok(at > 0, `${file} defines usesByRole`);
    const end = src.indexOf('\n}\n', at);
    assert.ok(end > at, `${file}: usesByRole has a closing brace at column 0`);
    return src.slice(at, end + 2);
  };
  const constants = (file) => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    return [/const WHERE_BY_ACTION = .*;/, /const WHERE_BY_REASON = .*;/].map((re) => {
      const m = src.match(re);
      assert.ok(m, `${file} declares ${re}`);
      return m[0];
    });
  };

  assert.strictEqual(grab('renderer/lib/team-roles.js'), grab('team-gather.js'),
    'the two usesByRole bodies must be byte-identical — edit them together');
  assert.deepStrictEqual(constants('renderer/lib/team-roles.js'), constants('team-gather.js'),
    'and so must the two lookup tables the body reads');
});

test('t702 parity GUARD: the renderer never requires team-gather across the bundle boundary', () => {
  // GUARD PIN: the byte-identity subject above stays green if someone "fixes" the
  // duplication with a require and leaves the dead copy behind — and the failure
  // would appear only in `npm run build:web`, which no unit test runs.
  for (const file of ['renderer/lib/team-roles.js', 'renderer/popovers/team-roles-popover.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.ok(!/require\(['"][./]*\.\.\/team-gather['"]\)/.test(src),
      `${file} must not require team-gather — it is unbundlable for the browser`);
  }
});

test('t702 wiring: the popover loads the uses map on every refresh and renders a badge per piece', () => {
  // The popover is DOM-bound and has no unit tests (its header says so), so the
  // wire is pinned by shape. Three facts, each of which failing would leave the
  // pure helper perfectly correct and the feature invisible: the dry gather is
  // called, its result reaches usesByRole with the MANIFEST's role keys, and the
  // load happens inside refresh (which a Gather apply calls — that is the flip).
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'popovers', 'team-roles-popover.js'), 'utf8');

  assert.ok(/teamGather\(name, \{ dry: true \}\)/.test(src), 'loadUses asks for a DRY plan — it must not write');
  assert.ok(/uses = usesByRole\(res\.items, roleKeys\)/.test(src), 'the reply feeds usesByRole');

  const refresh = src.slice(src.indexOf('async function refresh'));
  const body = refresh.slice(0, refresh.indexOf('\n  }\n'));
  assert.ok(/loadUses\(r\.team\.name, Object\.keys\(\(r\.team && r\.team\.roles\) \|\| \{\}\)\)/.test(body),
    'refresh loads the uses map with the manifest role keys, so a Gather apply flips the badges');
  // The CALL, not the bare word: `renderRows` is named in a comment further up
  // this same body, and matching that instead made the ordering unassertable.
  assert.ok(body.indexOf('loadUses(r.team') < body.indexOf('apply()')
    && body.indexOf('apply()') < body.indexOf('renderRows(res.team)'),
    'and it loads BEFORE renderRows, or the rows paint the previous team\'s badges');

  assert.ok(/team-role-badge team-role-where \$\{u\.where\}/.test(src), 'each piece gets a where-badge');
  // The plan's kind is `templates` (it names a library DIRECTORY); the label set
  // the operator reads is singular throughout, so the row would otherwise be the
  // one plural among system/append/exec.
  assert.ok(/u\.kind === 'templates' \? 'template' : u\.kind/.test(src),
    'the templates row is labelled `template`, singular like the other three');
  assert.ok(/textContent = 'uses nothing'/.test(src), 'and an empty list says so in words');
});

test('t702 wiring GUARD: a FAILED plan renders no uses block, rather than "uses nothing" everywhere', () => {
  // GUARD PIN, and the one place the wire can state a falsehood. An empty Map
  // reads exactly like a team whose roles reference nothing, so a failed gather
  // would put "uses nothing" under every role — a positive claim about a team
  // whose pieces were never looked at. Null is what distinguishes the two, and
  // the render must branch on it.
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'popovers', 'team-roles-popover.js'), 'utf8');
  const fn = src.slice(src.indexOf('async function loadUses'));
  const body = fn.slice(0, fn.indexOf('\n  }\n'));

  assert.ok(/uses = null;/.test(body), 'a failed plan stores null, not an empty Map');
  assert.ok(/setStatus\(/.test(body), 'and says so ONCE through setStatus');
  assert.ok(/if \(uses\) \{/.test(src), 'renderRows skips the whole block when the plan did not load');
});
