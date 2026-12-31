'use strict';

// team:addRole — the OPERATOR DOOR, driven through the real handler against the
// real team-manifest on a tmp ~/.clodex.
//
// Both halves matter and only the pair is meaningful, so neither is stubbed: the
// handler decides whether to substitute a stock def, and team-manifest decides
// what a def is allowed to do. Stubbing addRole would let this file assert the
// handler's intent while the manifest quietly refused it — which is the shape of
// bug team-hand-template-portable.test.js was widened to catch once already.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createTeamManifest, STOCK_ROLE_DEFS } = require('../team-manifest');
const { createTeamDelete } = require('../team-delete');
const { registerIpcHandlers } = require('../ipc-handlers');
const { createTicketsStore } = require('../tickets-store');
const { mkTmpRoot } = require('./lib/tmp-roots');

// A team on disk plus the handler map, wired to the REAL manifest module.
// `roles` is the team.json as authored; the returned `read()` re-reads the file
// so assertions see what was WRITTEN, not what the handler returned.
const DOOR_ACCOUNTS = [
  { label: 'default', configDir: '/home/u/.claude' },
  { label: 'work', configDir: '/home/u/.clodex/accounts/work' },
];

function mkDoor(roles, { accounts = DOOR_ACCOUNTS, log = { info() {}, error() {}, warn() {} }, templates = [], manager } = {}) {
  const home = mkTmpRoot('ipc-team-home-');
  const root = mkTmpRoot('ipc-team-root-');
  const dir = path.join(home, 'teams', 't');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'team.json');
  fs.writeFileSync(file, JSON.stringify({ root, lead: 'l', roles }, null, 2));

  const tm = createTeamManifest({ fs, clodexHome: home });
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log,
    loadManifest: tm.loadManifest,
    addRole: tm.addRole,
    setRole: tm.setRole,
    listAllTemplates: () => templates,
    manager,
    accounts: {
      list: () => accounts,
      configDirFor: (label) => (accounts.find((a) => a.label === label) || {}).configDir || null,
    },
  });
  return {
    addRole: (role, def) => handlers.get('team:addRole')(null, 't', role, def),
    setRole: (role, patch) => handlers.get('team:setRole')(null, 't', role, patch),
    read: () => JSON.parse(fs.readFileSync(file, 'utf-8')).roles,
    cleanup: () => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

const LEAD_ONLY = { lead: { prompt: 'clodex-team-lead' } };

test('team:addRole with an EMPTY def mints the stock def — the offer card cannot write an unbriefed hand', () => {
  const d = mkDoor({ ...LEAD_ONLY });
  try {
    // Exactly what the offer card's Enable button posts.
    const res = d.addRole('hand', {});
    assert.strictEqual(res.ok, true, `expected ok (got: ${res.error})`);
    const written = d.read().hand;
    assert.ok(written, 'the hand role was written');
    // The prompt is the whole point: an empty def writes a role that exists,
    // spawns, and boots with no brief at all.
    assert.strictEqual(written.prompt, STOCK_ROLE_DEFS.hand.prompt,
      'the stock prompt reached disk, not null');
    for (const [k, v] of Object.entries(STOCK_ROLE_DEFS.hand)) {
      assert.deepStrictEqual(written[k], v, `stock field ${k} survived the write`);
    }
  } finally { d.cleanup(); }
});

test('team:addRole with a NON-EMPTY def honours it verbatim — the substitution never blends', () => {
  const d = mkDoor({ ...LEAD_ONLY });
  try {
    const res = d.addRole('hand', { prompt: 'my-own-prompt', brief: 'mine' });
    assert.strictEqual(res.ok, true, `expected ok (got: ${res.error})`);
    const written = d.read().hand;
    assert.strictEqual(written.prompt, 'my-own-prompt', 'the caller\'s prompt was kept');
    assert.strictEqual(written.brief, 'mine');
    // A BLEND is the failure this asserts against: if the stock def were merged
    // under the caller's, the caller would silently inherit the stock template.
    assert.notStrictEqual(written.template, STOCK_ROLE_DEFS.hand.template,
      'no stock field leaked in beside the caller\'s');
  } finally { d.cleanup(); }
});

test('team:addRole on a RESERVED key still ignores its caller\'s def entirely', () => {
  // The security property, not a nicety: remove-then-re-add of a reviewer is
  // only safe because the re-mint writes Clodex's def and reads nothing of the
  // caller's. A def that survived here would be an authored reviewer — the
  // bypass the mint refusal exists to close.
  const d = mkDoor({ ...LEAD_ONLY });
  try {
    const res = d.addRole('reviewer', {
      prompt: 'attacker-prompt',
      brief: 'attacker brief',
      template: 'attacker-template',
    });
    assert.strictEqual(res.ok, true, `expected ok (got: ${res.error})`);
    const written = d.read().reviewer;
    assert.ok(written, 'the reviewer role was re-minted');
    assert.notStrictEqual(written.prompt, 'attacker-prompt', 'the caller\'s prompt did NOT land');
    assert.notStrictEqual(written.brief, 'attacker brief');
    assert.notStrictEqual(written.template, 'attacker-template');
    for (const [k, v] of Object.entries(STOCK_ROLE_DEFS.reviewer)) {
      assert.deepStrictEqual(written[k], v, `stock field ${k} is what reached disk`);
    }
  } finally { d.cleanup(); }
});

test('team:addRole leaves an EXISTING role alone — the stock def cannot rewrite or refuse a live team\'s hand', () => {
  // The seed-only property, and the reason the substitution is gated on ABSENCE
  // rather than on the def being empty alone. addRole is exact-match-or-throw, so
  // an empty re-add of a role authored empty is a NO-OP today; substituting the
  // stock def there would compare {prompt, brief, template} against all-nulls and
  // throw "already exists with a different definition" — the stock def refusing a
  // live team's role. A hand added through the Add Role form with blank fields is
  // exactly this shape on disk.
  const d = mkDoor({ ...LEAD_ONLY, hand: {} });
  try {
    const res = d.addRole('hand', {});
    assert.strictEqual(res.ok, true,
      `an empty re-add of an existing role must stay a no-op (got: ${res.error})`);
    // Nothing was written: the file still holds the team's own (empty) def, and
    // the stock prompt did NOT arrive behind the operator's back.
    assert.deepStrictEqual(d.read().hand, {}, 'the team\'s own definition is untouched');
  } finally { d.cleanup(); }
});

// --- t830: the GUI is a set-time door for `account` and must check it too -----
//
// The registry check shipped on the INTENT path only, which the popover never
// goes through, so this door saved a typo'd label silently and the first symptom
// arrived minutes later as a ticket spawn refusing on a label that had never
// existed. Driven through the real handler and the real manifest: a stub of
// either would let this assert an intent the other half declines.

test('t830: team:setRole refuses an unknown account label and writes nothing', () => {
  const d = mkDoor({ ...LEAD_ONLY, hand: { brief: 'the hand' } });
  try {
    const before = JSON.stringify(d.read());
    const res = d.setRole('hand', { account: 'wrok' });
    assert.strictEqual(res.ok, false, 'a label the registry does not know is refused HERE');
    assert.match(res.error, /no account "wrok" — accounts: default, work/,
      'and the reason names the accounts that do exist, since the operator typed this from memory');
    assert.strictEqual(JSON.stringify(d.read()), before, 'nothing landed');
  } finally { d.cleanup(); }
});

test('t830: team:setRole accepts a registered label, and a blank one clears', () => {
  const d = mkDoor({ ...LEAD_ONLY, hand: { brief: 'the hand' } });
  try {
    assert.strictEqual(d.setRole('hand', { account: 'work' }).ok, true);
    assert.strictEqual(d.read().hand.account, 'work', 'the good label reached disk');
    assert.strictEqual(d.setRole('hand', { account: '' }).ok, true,
      'blank is a CLEAR, not an unknown label — refusing it would make the pin one-way');
    assert.ok(!('account' in d.read().hand), 'and the key is gone');
  } finally { d.cleanup(); }
});

const REVIEWER_PICK_TEMPLATES = [
  { name: 'clodex-team-reviewer', systemPromptFile: 'clodex-team-reviewer' },
  { name: 'clodex-team-hand', systemPromptFile: 'clodex-team-hand' },
  { name: 'box-reviewer', systemPromptFile: 'clodex-team-reviewer-codex', team: 't' },
  { name: 'other-team-reviewer', systemPromptFile: 'clodex-team-reviewer', team: 'elsewhere' },
];
const REVIEWER_PICK_MANAGER = {
  _reviewerTemplateNames: () => REVIEWER_PICK_TEMPLATES
    .filter((t) => !t.team && t.systemPromptFile.startsWith('clodex-team-reviewer')).map((t) => t.name),
};

test('t1377: team:setRole refuses a reviewer template whose prompt is not a reviewer prompt', () => {
  const d = mkDoor({ ...LEAD_ONLY, reviewer: { prompt: 'clodex-team-reviewer' } },
    { templates: REVIEWER_PICK_TEMPLATES, manager: REVIEWER_PICK_MANAGER });
  try {
    const before = JSON.stringify(d.read());
    for (const stem of ['clodex-team-hand', 'other-team-reviewer', 'nope']) {
      const res = d.setRole('reviewer', { template: stem });
      assert.strictEqual(res.ok, false, `${stem}: expected a refusal, got ${JSON.stringify(res)}`);
      assert.match(res.error, /is not a reviewer template/);
      assert.match(res.error, /available: \[box-reviewer, clodex-team-reviewer\]/,
        'the list names the team\'s own reviewer templates first, then the library');
    }
    assert.strictEqual(JSON.stringify(d.read()), before, 'nothing landed');
  } finally { d.cleanup(); }
});

test('t1377: team:setRole lets the operator point the reviewer at a library or team reviewer template', () => {
  const d = mkDoor({ ...LEAD_ONLY, reviewer: { prompt: 'clodex-team-reviewer' } },
    { templates: REVIEWER_PICK_TEMPLATES, manager: REVIEWER_PICK_MANAGER });
  try {
    const lib = d.setRole('reviewer', { account: '', template: 'clodex-team-reviewer' });
    assert.strictEqual(lib.ok, true, lib.error);
    assert.strictEqual(d.read().reviewer.template, 'clodex-team-reviewer');
    const own = d.setRole('reviewer', { account: 'work', template: 'box-reviewer' });
    assert.strictEqual(own.ok, true, own.error);
    assert.strictEqual(d.read().reviewer.template, 'box-reviewer', 'a team-owned reviewer template is pickable');
    assert.strictEqual(d.read().reviewer.account, 'work');
    const lead = d.setRole('lead', { template: 'clodex-team-reviewer' });
    assert.strictEqual(lead.ok, false, 'the lead row gains nothing');
  } finally { d.cleanup(); }
});

test('t830: team:addRole refuses an unknown account label and mints no role', () => {
  const d = mkDoor({ ...LEAD_ONLY });
  try {
    const res = d.addRole('runner', { brief: 'b', account: 'wrok' });
    assert.strictEqual(res.ok, false, `expected a refusal, got: ${JSON.stringify(res)}`);
    assert.match(res.error, /no account "wrok"/);
    assert.ok(!d.read().runner, 'and the role does not exist');
  } finally { d.cleanup(); }
});

test('t1104: team:addRole with no account logs the role line with the literal "account none"', () => {
  const infos = [];
  const d = mkDoor({ ...LEAD_ONLY }, { log: { info: (scope, msg) => infos.push(msg), error() {}, warn() {} } });
  try {
    const res = d.addRole('runner', { brief: 'b' });
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.strictEqual(d.read().runner.account, undefined, 'ENTER: the written role carries no account');
    const lines = infos.filter((m) => m.startsWith('role "runner" added to team "t" ('));
    assert.strictEqual(lines.length, 1, JSON.stringify(infos));
    assert.ok(lines[0].includes('account none'), lines[0]);
  } finally { d.cleanup(); }
});

// --- t783: team:delete ------------------------------------------------------
//
// Driven through the registered handler against the REAL team-manifest and the
// REAL _teamInUse, for the reason at the top of this file: the gate and the
// removal are one decision, and stubbing either lets the handler assert an
// intent the other half quietly declines to honour.

function mkDeleteDoor({
  manifest = 'ok', sessions = [], tickets = [], persisted = [],
  sandboxed = false, removeResult = { ok: true }, sandboxManager, refreshThrows = false, files = {},
  withListTeams = false, seatFolderApart,
} = {}) {
  const home = mkTmpRoot('ipc-del-home-');
  const root = mkTmpRoot('ipc-del-root-');
  const dir = path.join(home, 'teams', 't');
  fs.mkdirSync(path.join(dir, 'prompts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'prompts', 'lead.md'), '# lead');
  fs.writeFileSync(path.join(dir, 'team.json'), manifest === 'ok'
    ? JSON.stringify({ root, lead: 'l', ...(sandboxed ? { sandboxed: true } : {}), roles: { lead: {}, hand: {} } }, null, 2)
    : manifest);
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), body);

  const tm = createTeamManifest({ fs, clodexHome: home });
  const tstore = createTicketsStore({ fs, path, clodexHome: home });
  if (tickets.length) tstore.save(root, tickets);

  // The real _teamInUse and _forgetTeam, lifted onto a bare object with the two
  // fields they read. Borrowing the methods rather than restating their logic is
  // what makes a gate that stops matching this handler show up HERE.
  const { createTicketMethods } = require('../team-tickets');
  const methods = createTicketMethods(
    { fs, os, path, log: { info() {}, error() {}, warn() {} },
      getPersistence: () => ({ list: () => persisted }), resolveTeam: tm.resolveTeam,
      ...(withListTeams ? { listTeams: tm.listTeams } : {}) },
    { ticketsStore: tstore, nameConflict: () => null, SPEC_CONFIRM_MS: 1000 },
  );
  const manager = {
    sessions: new Map(sessions.map((x) => [x.name, x])),
    _ticketWatch: new Map(),
    _teamInUse: methods._teamInUse,
    _ownRowFilter: methods._ownRowFilter,
    _forgetTeam: methods._forgetTeam,
    _teamsOfRoot: methods._teamsOfRoot,
  };

  const calls = [];
  const mgr = sandboxManager === undefined
    ? { remove: async (id) => { calls.push(id); return removeResult; } }
    : sandboxManager;
  const { deleteCheck, deleteGated } = createTeamDelete({
    loadManifest: tm.loadManifest, deleteTeam: tm.deleteTeam, getManager: () => manager,
    getSandboxManager: () => mgr, teamsDir: tm.teamsDir, ...(seatFolderApart ? { seatFolderApart } : {}),
  });
  const refreshed = [];
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {} },
    manager,
    loadManifest: tm.loadManifest,
    path,
    teamsDir: tm.teamsDir,
    teamDeleteCheck: deleteCheck,
    teamDeleteGated: deleteGated,
    ...(seatFolderApart ? { seatFolderApart } : {}),
    fs, promptLibrary: { raw: () => null }, templates: { list: () => [] },
    refreshAppMenu: () => { refreshed.push('app'); if (refreshThrows) throw new Error('menu boom'); },
    refreshTrayMenu: () => refreshed.push('tray'),
    agentLibrary: { save: (name) => [name] },
    skillLibrary: { save: (name) => [name] },
  });
  return {
    root, dir, home, tm, manager, refreshed, calls, sandboxManager: mgr, handlers, deleteCheck,
    check: () => handlers.get('team:deleteCheck')(null, 't'),
    del: () => handlers.get('team:delete')(null, 't'),
    exists: () => fs.existsSync(dir),
    cleanup: () => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('team:delete refuses a team with a LIVE seat, names it in blockedBy, and removes nothing', async () => {
  const d = mkDeleteDoor({ sessions: [{ name: 't-hand-1', agentType: 'claude' }] });
  try {
    const res = await d.del();
    assert.strictEqual(res.ok, false, 'refused');
    assert.match(res.error, /team "t" is in use/);
    assert.deepStrictEqual(res.blockedBy, { seats: ['t-hand-1'], tickets: [] });
    assert.ok(d.exists(), 'the directory is still there — a refusal that had already removed would make the message a lie');
    assert.deepStrictEqual(d.refreshed, [], 'and no menu refresh was claimed for a delete that did not happen');
  } finally { d.cleanup(); }
});

test('team:delete refuses a team with an OPEN ticket', async () => {
  const d = mkDeleteDoor({ tickets: [{ id: 't7', assignee: 'hand', state: 'open' }] });
  try {
    const res = await d.del();
    assert.strictEqual(res.ok, false);
    assert.deepStrictEqual(res.blockedBy, { seats: [], tickets: ['t7'] });
    assert.ok(d.exists(), 'nothing removed');
  } finally { d.cleanup(); }
});

test('team:delete succeeds on a clean team: the directory is GONE and both menus refresh', async () => {
  const d = mkDeleteDoor({
    // Present but non-blocking, so this proves the gate discriminates rather
    // than that the fixture happens to be empty.
    sessions: [{ name: 't-hand-9', agentType: 'claude', _dead: true }],
    tickets: [{ id: 't1', assignee: 'hand', state: 'done' }],
  });
  try {
    assert.ok(d.exists(), 'ENTER: the directory exists before the delete');
    const res = await d.del();
    assert.deepStrictEqual(res, { ok: true });
    assert.ok(!d.exists(), 'the team directory and its prompts are gone');
    assert.deepStrictEqual(d.refreshed, ['app', 'tray'], 'both menus were rebuilt');
  } finally { d.cleanup(); }
});

test('team:delete succeeds on a team whose manifest does not load', async () => {
  const d = mkDeleteDoor({ manifest: 'not json at all' });
  try {
    const chk = d.check();
    assert.strictEqual(chk.ok, true);
    assert.strictEqual(chk.loaded, false, 'the check reports the manifest, it does not throw');
    assert.strictEqual(chk.dir, d.dir, 'the page reads the directory from the check to word its confirm');
    assert.ok(chk.error, 'and carries the load error for the dialog to print');
    assert.deepStrictEqual(await d.del(), { ok: true });
    assert.ok(!d.exists(), 'the unloadable team is gone');
  } finally { d.cleanup(); }
});

test('team:deleteCheck reports the root, the saved count and what blocks — without deleting', () => {
  const d = mkDeleteDoor({
    sessions: [{ name: 't-hand-1', agentType: 'claude' }],
    tickets: [{ id: 't2', assignee: 'hand', state: 'verify' }, { id: 't3', state: 'cancelled' }],
    persisted: [{ name: 't-hand-4' }, { name: 't-hand-1' }, { name: 'stranger' }],
  });
  try {
    const chk = d.check();
    assert.strictEqual(chk.loaded, true);
    assert.strictEqual(chk.root, d.root, 'the root the confirm names as KEPT');
    assert.deepStrictEqual(chk.seats, ['t-hand-1']);
    assert.deepStrictEqual(chk.tickets, ['t2'], 'verify blocks, cancelled does not');
    assert.strictEqual(chk.saved, 1, 'the persisted-only seat; the live one is already in seats');
    assert.ok(d.exists(), 'the check is a read — it removed nothing');
  } finally { d.cleanup(); }
});

test('the seat work folder apart: the check says so, the preflight reads the team\'s copy, and the delete leaves both seat and loop folders', async () => {
  for (const apart of [false, true]) {
    const d = mkDeleteDoor({
      seatFolderApart: () => apart,
      tickets: [{ id: 't1', assignee: 'hand', state: 'done' }],
    });
    const seatFile = path.join(d.home, 'work', 'x-12345678', 'tasks', 't1', 'JOURNAL.md');
    try {
      fs.writeFileSync(path.join(d.dir, 'team.json'), JSON.stringify({ root: d.root, lead: 'l', roles: { lead: { prompt: 'lead' } } }));
      fs.mkdirSync(path.join(d.dir, 'prompts', 'system'));
      fs.writeFileSync(path.join(d.dir, 'prompts', 'system', 'lead.md'), 'under ~/.clodex/projects/x');
      fs.mkdirSync(path.dirname(seatFile), { recursive: true });
      fs.writeFileSync(seatFile, 'x');
      const projects = fs.readdirSync(path.join(d.home, 'projects'), { recursive: true });
      assert.ok(projects.some((p) => p.endsWith('tickets.json')), 'ENTER: the board is on disk');
      assert.strictEqual(d.check().seatFolderApart, apart ? true : undefined);
      const { findings } = await d.handlers.get('team:preflight')(null, 't');
      assert.deepStrictEqual(findings.map((f) => [f.level, f.ref]), apart ? [['note', 'lead'], ['warn', 'lead']] : [['note', 'lead']]);
      assert.deepStrictEqual(await d.del(), { ok: true });
      assert.ok(!d.exists());
      assert.deepStrictEqual(fs.readdirSync(path.join(d.home, 'projects'), { recursive: true }), projects);
      assert.strictEqual(fs.readFileSync(seatFile, 'utf8'), 'x');
    } finally { d.cleanup(); }
  }
});

test('team:delete forgets the deleted team\'s ticket watches', async () => {
  const d = mkDeleteDoor();
  try {
    d.manager._ticketWatch.set('t-hand-1', { root: d.root, role: 'hand' });
    d.manager._ticketWatch.set('other-1', { root: '/elsewhere', role: 'hand' });
    assert.strictEqual((await d.del()).ok, true);
    assert.deepStrictEqual([...d.manager._ticketWatch.keys()], ['other-1'],
      "the deleted team's watch is dropped and another team's is not");
  } finally { d.cleanup(); }
});

test('team:delete of an UNLOADABLE team forgets the watches on roots no team resolves any more', async () => {
  const d = mkDeleteDoor({ manifest: 'not json at all' });
  const liveRoot = mkTmpRoot('ipc-del-root-');
  const liveDir = path.join(path.dirname(d.dir), 'live');
  try {
    fs.mkdirSync(path.join(liveDir, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(liveDir, 'prompts', 'lead.md'), '# lead');
    fs.writeFileSync(path.join(liveDir, 'team.json'),
      JSON.stringify({ root: liveRoot, lead: 'l', roles: { lead: {}, hand: {} } }, null, 2));
    d.manager._ticketWatch.set('t-hand-1', { root: d.root, role: 'hand' });
    d.manager._ticketWatch.set('live-hand-1', { root: liveRoot, role: 'hand' });
    assert.strictEqual((await d.check()).loaded, false, 'ENTER: the manifest does not load, so the check carries no root');
    assert.strictEqual((await d.del()).ok, true);
    assert.deepStrictEqual([...d.manager._ticketWatch.keys()], ['live-hand-1'],
      "the dead team's watch is dropped and the live team's is not");
  } finally { d.cleanup(); fs.rmSync(liveRoot, { recursive: true, force: true }); }
});

test('t863: deleting a SANDBOXED team removes its box once, then the pointer dir', async () => {
  const d = mkDeleteDoor({ sandboxed: true });
  try {
    assert.ok(d.exists(), 'ENTER: the pointer dir exists before the delete');
    const res = await d.del();
    assert.deepStrictEqual(res, { ok: true, box: { id: 'team-t', removed: true, downError: undefined } });
    assert.deepStrictEqual(d.calls, ['team-t'], 'the box was removed exactly once, under its derived id');
    assert.ok(!d.exists(), 'and the pointer manifest is gone');
  } finally { d.cleanup(); }
});

test('t863: a box that cannot be removed BLOCKS the delete — the pointer survives', async () => {
  const d = mkDeleteDoor({ sandboxed: true, removeResult: { ok: false, error: 'docker unreachable' } });
  try {
    const res = await d.del();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.error, 'docker unreachable', 'the manager\'s reason reaches the operator verbatim');
    assert.ok(d.exists(), 'a box nobody could look at must not be orphaned by a deleted pointer');
    assert.deepStrictEqual(d.refreshed, [], 'and no menu refresh was claimed');
  } finally { d.cleanup(); }
});

test('t863: an ALREADY-GONE box does not block — the pointer is the leftover', async () => {
  const d = mkDeleteDoor({ sandboxed: true, removeResult: { ok: false, error: 'no such sandbox: team-t' } });
  try {
    const res = await d.del();
    assert.strictEqual(res.ok, true, `expected the delete to proceed (got: ${JSON.stringify(res)})`);
    assert.deepStrictEqual(d.calls, ['team-t']);
    assert.ok(!d.exists(), 'the pointer dir is gone');
  } finally { d.cleanup(); }
});

test('t863: deleting a sandboxed team whose manifest does not load still removes its box', async () => {
  const d = mkDeleteDoor({
    manifest: '{not json',
    files: { 'sandbox.json': JSON.stringify({ boxId: 'team-t' }) },
  });
  try {
    assert.ok(d.exists());
    const check = d.deleteCheck('t');
    assert.strictEqual(check.loaded, false);
    assert.strictEqual(check.boxId, 'team-t');
    const res = await d.del();
    assert.strictEqual(res.ok, true, res.error);
    assert.deepStrictEqual(d.calls, ['team-t']);
    assert.ok(!d.exists());
  } finally { d.cleanup(); }
});

test('an unloadable team whose pointer names a box that is not team-<name> removes no box', async () => {
  const d = mkDeleteDoor({
    manifest: '{not json',
    files: { 'sandbox.json': JSON.stringify({ boxId: 'sandbox' }) },
  });
  try {
    assert.ok(d.exists(), 'ENTER: the pointer dir exists');
    const check = d.deleteCheck('t');
    assert.strictEqual(check.loaded, false);
    assert.strictEqual(check.boxId, undefined);
    assert.strictEqual((await d.del()).ok, true);
    assert.deepStrictEqual(d.calls, []);
  } finally { d.cleanup(); }
});

test('deleteCheck never reads a sandbox pointer outside the teams dir for a name that is not a team name', () => {
  const d = mkDeleteDoor({ manifest: '{not json' });
  try {
    const home = path.dirname(path.dirname(d.dir));
    fs.mkdirSync(path.join(home, 'evil'), { recursive: true });
    fs.writeFileSync(path.join(home, 'evil', 'sandbox.json'), JSON.stringify({ boxId: 'victim' }));
    assert.strictEqual(fs.existsSync(path.join(home, 'teams', '..', 'evil', 'sandbox.json')), true, 'ENTER: the traversal target exists');
    const check = d.deleteCheck('../evil');
    assert.strictEqual(check.loaded, false);
    assert.strictEqual(check.boxId, undefined);
    assert.strictEqual(check.sandboxed, undefined);
  } finally { d.cleanup(); }
});

test('createTeamDelete refuses to build without a teamsDir, so the unloadable-team box probe cannot be dropped silently', () => {
  const { createTeamDelete: build } = require('../team-delete');
  const deps = { loadManifest() {}, deleteTeam() {}, getManager: () => ({}), getSandboxManager: () => null };
  for (const teamsDir of [undefined, null, '']) {
    assert.throws(() => build({ ...deps, teamsDir }), /teamsDir is required/);
  }
});

test('t863: an unloadable team with no sandbox pointer never touches the sandbox manager', async () => {
  const d = mkDeleteDoor({ manifest: '{not json' });
  try {
    assert.strictEqual(d.deleteCheck('t').sandboxed, undefined);
    assert.strictEqual((await d.del()).ok, true);
    assert.deepStrictEqual(d.calls, []);
    assert.ok(!d.exists());
  } finally { d.cleanup(); }
});

test('t863: a PLAIN team never touches the sandbox manager', async () => {
  const d = mkDeleteDoor();
  try {
    assert.strictEqual(typeof d.sandboxManager.remove, 'function',
      'ENTER: the recording fake IS installed, so an empty call list means "not called", not "not wired"');
    assert.deepStrictEqual(await d.del(), { ok: true });
    assert.deepStrictEqual(d.calls, [], 'no box removal for a team that has none');
    assert.ok(!d.exists());
  } finally { d.cleanup(); }
});

test('t863: sandboxes disabled on this host refuses a sandboxed delete and keeps everything', async () => {
  const d = mkDeleteDoor({ sandboxed: true, sandboxManager: null });
  try {
    const res = await d.del();
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /disabled/);
    assert.match(res.error, /team-t/, 'and names the box that would have been left behind');
    assert.ok(d.exists(), 'the pointer dir stays');
  } finally { d.cleanup(); }
});

test('deleting a team whose `sandbox up` box left a pointer removes that box, though team.json never said sandboxed', async () => {
  const d = mkDeleteDoor({ files: { 'sandbox.json': JSON.stringify({ boxId: 'team-t', token: 'x' }) } });
  try {
    const check = d.deleteCheck('t');
    assert.strictEqual(check.loaded, true, 'ENTER: the manifest loads');
    assert.strictEqual(check.sandboxed, true);
    assert.strictEqual(check.boxId, 'team-t');
    assert.strictEqual(check.raised, true);
    const res = await d.del();
    assert.deepStrictEqual(res, { ok: true, box: { id: 'team-t', removed: true, downError: undefined } });
    assert.deepStrictEqual(d.calls, ['team-t']);
    assert.ok(!d.exists());
  } finally { d.cleanup(); }
});

for (const boxId of ['sandbox', 'team-other']) {
  test(`a pointer naming a box that is not team-<name> (${boxId}) is not trusted: no box is removed`, async () => {
    const calls = [];
    const probed = [];
    const d = mkDeleteDoor({
      files: { 'sandbox.json': JSON.stringify({ boxId, token: 'x' }) },
      sandboxManager: {
        get: (id) => { probed.push(id); return null; },
        remove: async (id) => { calls.push(id); return { ok: true }; },
      },
    });
    try {
      assert.ok(d.exists(), 'ENTER: the pointer dir exists');
      const check = d.deleteCheck('t');
      assert.strictEqual(check.loaded, true);
      assert.strictEqual(check.sandboxed, false);
      assert.strictEqual(check.boxId, undefined);
      assert.deepStrictEqual(probed, ['team-t'], 'the manager probe still runs');
      assert.deepStrictEqual(await d.del(), { ok: true });
      assert.deepStrictEqual(calls, []);
    } finally { d.cleanup(); }
  });
}

test('deleting a team whose box the sandbox manager still knows removes it even with no pointer file', async () => {
  const calls = [];
  const d = mkDeleteDoor({ sandboxManager: {
    get: (id) => (id === 'team-t' ? { id } : null),
    remove: async (id) => { calls.push(id); return { ok: true }; },
  } });
  try {
    const check = d.deleteCheck('t');
    assert.strictEqual(check.loaded, true);
    assert.strictEqual(check.boxId, 'team-t');
    assert.strictEqual((await d.del()).ok, true);
    assert.deepStrictEqual(calls, ['team-t']);
  } finally { d.cleanup(); }
});

test('a loaded plain team with no pointer and no live box stays a plain delete', async () => {
  const calls = [];
  const d = mkDeleteDoor({ sandboxManager: {
    get: () => null,
    remove: async (id) => { calls.push(id); return { ok: true }; },
  } });
  try {
    const check = d.deleteCheck('t');
    assert.strictEqual(check.sandboxed, false);
    assert.strictEqual(check.boxId, undefined);
    assert.strictEqual(check.raised, undefined);
    assert.deepStrictEqual(await d.del(), { ok: true });
    assert.deepStrictEqual(calls, []);
  } finally { d.cleanup(); }
});

test('on a shared root the in-use gate counts only the team\'s own tickets', async () => {
  const d = mkDeleteDoor({
    withListTeams: true,
    tickets: [{ id: 't1', assignee: 'hand', state: 'open', team: 'other' }],
  });
  try {
    const otherDir = path.join(d.home, 'teams', 'other');
    fs.mkdirSync(path.join(otherDir, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(otherDir, 'prompts', 'lead.md'), '# lead');
    fs.writeFileSync(path.join(otherDir, 'team.json'), JSON.stringify({ root: d.root, lead: 'o', roles: { lead: {}, hand: {} } }));
    assert.deepStrictEqual(d.manager._teamInUse(d.tm.loadManifest('other')).tickets, ['t1'],
      'ENTER: the other team still sees its own open ticket');
    assert.deepStrictEqual(d.check().tickets, []);
    const res = await d.del();
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.ok(!d.exists());
  } finally { d.cleanup(); }
});

// --- t785: team:activity ----------------------------------------------------
//
// Through the registered handler against the REAL team-manifest, the REAL
// tickets store and the REAL teamActivity, for the reason at the top of this
// file: the channel's whole value is that the board and the live session map
// agree, and a stub of either lets one half assert a truth the other denies.

function mkActivityDoor({ manifest = 'ok', roles = null, tickets = [], archived = [], sessions = [] } = {}) {
  const home = mkTmpRoot('ipc-act-home-');
  const root = mkTmpRoot('ipc-act-root-');
  const dir = path.join(home, 'teams', 'shop');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'team.json'), manifest === 'ok'
    ? JSON.stringify({
      root,
      lead: 'shop-lead',
      roles: roles || { lead: {}, hand: { dispatch: 'worktree' }, reviewer: {} },
    }, null, 2)
    : manifest);

  const tm = createTeamManifest({ fs, clodexHome: home });
  const tstore = createTicketsStore({ fs, path, clodexHome: home });
  if (tickets.length) tstore.save(root, tickets);
  if (archived.length) tstore.appendArchive(root, archived);

  const { createTicketMethods } = require('../team-tickets');
  const methods = createTicketMethods(
    { fs, os, path, log: { info() {}, error() {}, warn() {} }, loadManifest: tm.loadManifest },
    { ticketsStore: tstore, nameConflict: () => null, SPEC_CONFIRM_MS: 1000 },
  );
  const manager = {
    sessions: new Map(sessions.map((x) => [x.name, x])),
    teamActivity: methods.teamActivity, _ticketStepReader: methods._ticketStepReader, _seatTicketStep: methods._seatTicketStep,
  };

  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {} },
    manager,
    loadManifest: tm.loadManifest,
  });
  return {
    root,
    activity: () => handlers.get('team:activity')(null, 'shop'),
    cleanup: () => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

// One board, shared by the whole-object row below and by the reduction that
// removes t3 from it, so both describe the SAME world.
const NOW = Date.now();
const WORKING = { code: 'working', text: 'working', since: null };
const A_BOARD = [
  { id: 't1', state: 'open', role: 'hand', assignee: 'shop-hand-1', title: 'one' },
  { id: 't2', state: 'done', role: 'hand', assignee: 'shop-hand-2', title: 'two',
    loopStep: 'verify' },
  { id: 't3', state: 'done', role: 'hand', title: 'three', closedOut: true,
    acceptedAt: NOW - 1000, closedAt: NOW - 1000,
    reviewRound: 1, reviewedAt: NOW - 500, verdict: 'ACCEPT' },
  { id: 't5', state: 'done', role: 'hand', title: 'five', closedOut: true, mergeError: 'merge',
    acceptedAt: NOW - 2000, closedAt: NOW - 30 * 60 * 60 * 1000 },
  { id: 't4', state: 'cancelled', role: 'hand', title: 'four', closedAt: NOW - 3000 },
];
const A_SESSIONS = [
  { name: 'shop-hand-1', agentType: 'claude' },
  { name: 'shop-hand-2', agentType: 'claude' },
  { name: 'shop-reviewer-2-r1', agentType: 'claude' },
  { name: 'shop-hand-9', agentType: 'claude', _dead: true },
  { name: 'shop-lead' },
];

test('team:activity reports every role\'s seats, open tickets and last landing, plus the reviewer rounds', () => {
  const d = mkActivityDoor({ tickets: A_BOARD, sessions: A_SESSIONS });
  try {
    const res = d.activity();
    // ENTER: both live hand seats are in, so the row below is a discrimination
    // between them and not an empty list that would pass any filter.
    assert.strictEqual(res.roles.hand.live.length, 2,
      'the two live hand seats — the dead one and the lead (no agentType) are out');
    assert.deepStrictEqual(res, {
      ok: true,
      team: 'shop',
      roles: {
        lead: { dispatch: 'standing', live: [], open: [], last: null },
        hand: {
          dispatch: 'worktree',
          live: [
            { seat: 'shop-hand-1', ticket: 't1', step: 'working', ticketStep: WORKING },
            { seat: 'shop-hand-2', ticket: 't2', step: 'verify', ticketStep: { code: 'suite-wait', text: 'checking: waiting for the suite', since: null } },
          ],
          open: [{ id: 't1', title: 'one', assignee: 'shop-hand-1', step: 'working' }],
          last: { id: 't3', title: 'three', at: NOW - 1000, outcome: 'accepted' },
        },
      },
      reviewer: {
        live: [],
        last: { ticket: 't3', round: 1, verdict: 'ACCEPT', at: NOW - 500 },
      },
      counts: { open: 1, verify: 1, done24h: 2 },
      tickets: {
        open: [
          { id: 't1', title: 'one', assignee: 'shop-hand-1', step: 'working', since: null, round: null, ticketStep: WORKING },
          { id: 't2', title: 'two', assignee: 'shop-hand-2', step: 'review', since: null, round: 1, ticketStep: { code: 'suite-wait', text: 'checking: waiting for the suite', since: null } },
        ],
        landed: [
          { id: 't3', title: 'three', at: NOW - 1000, outcome: 'accepted', rounds: 1 },
          { id: 't5', title: 'five', at: NOW - 2000, outcome: 'merge-failed', rounds: 0 },
          { id: 't4', title: 'four', at: NOW - 3000, outcome: 'cancelled', rounds: 0 },
        ],
      },
    });
  } finally { d.cleanup(); }
});

// The per-TICKET board, beside the per-ROLE sections above. A ticket pinned to no
// role reaches no `roles` bucket at all, so without this key the popover could
// only ever show the tickets that happened to name a defined role.
test('team:activity caps the landed list at five, newest first, whatever the board holds', () => {
  const board = [];
  for (let i = 1; i <= 7; i += 1) {
    board.push({ id: `t${i}`, state: 'done', role: 'hand', title: `t${i}`, closedOut: true,
      closedAt: NOW - i * 1000, reviewRound: i });
  }
  const d = mkActivityDoor({ tickets: board, sessions: [] });
  try {
    const landed = d.activity().tickets.landed;
    assert.deepStrictEqual(landed.map((t) => t.id), ['t1', 't2', 't3', 't4', 't5'],
      'the five newest closedAt, newest first — the cap belongs on the WIRE, not in the renderer, '
      + 'and an uncapped payload ships a whole archive for a list that shows five');
    assert.deepStrictEqual(landed[0], { id: 't1', title: 't1', at: NOW - 1000, outcome: 'accepted', rounds: 1 });
  } finally { d.cleanup(); }
});

test('team:activity counts a landing that sits only in the archive', () => {
  const d = mkActivityDoor({
    tickets: [{ id: 't1', state: 'open', role: 'hand', assignee: 'shop-hand-1', title: 'one' }],
    archived: [{ id: 't50', state: 'done', role: 'hand', title: 'fifty', closedOut: true, closedAt: NOW - 1000, reviewRound: 2 }],
    sessions: [],
  });
  try {
    const res = d.activity();
    assert.deepStrictEqual(res.tickets.landed, [{ id: 't50', title: 'fifty', at: NOW - 1000, outcome: 'accepted', rounds: 2 }]);
    assert.deepStrictEqual(res.roles.hand.last, { id: 't50', title: 'fifty', at: NOW - 1000, outcome: 'accepted' });
  } finally { d.cleanup(); }
});

test('team:activity reads a never-started ticket as backlog, and a parked or undelivered one by its own word', () => {
  const d = mkActivityDoor({
    tickets: [
      // No `role`, which is what `task add` writes: the key is stamped at
      // DISPATCH, and `ticketStarted` reads its presence as "already out". A
      // backlog row is therefore role-less, and this list — unlike `roles` —
      // carries it, which is the whole reason the section shows the board.
      { id: 't1', state: 'open', title: 'filed', startedAt: null },
      { id: 't2', state: 'open', role: 'hand', title: 'held', startedAt: null, parked: true },
      { id: 't3', state: 'open', role: 'hand', title: 'sent', startedAt: NOW - 60000, undeliveredAt: NOW },
      { id: 't4', state: 'open', role: 'hand', title: 'live', assignee: 'shop-hand-4', startedAt: NOW - 60000 },
    ],
    sessions: [],
  });
  try {
    const open = d.activity().tickets.open;
    assert.deepStrictEqual(open.map((t) => [t.id, t.step, t.since]), [
      ['t1', 'backlog', null],
      ['t2', 'parked', null],
      ['t3', 'undelivered', null],
      ['t4', 'working', NOW - 60000],
    ], 'a ticket nobody dispatched is BACKLOG, not "working since" nothing');
    assert.strictEqual(open[0].assignee, null, 'and it names no seat');
  } finally { d.cleanup(); }
});

test('team:activity names the verify phase of a done ticket: suite run, re-measure, reviewer spawn, review', () => {
  const vt = (id, over) => ({ id, state: 'done', role: 'hand', assignee: `shop-hand-${id}`, title: id, loopStep: 'verify', openedAt: Number(id.slice(1)), ...over });
  const d = mkActivityDoor({
    tickets: [
      vt('t1', { verifyPhase: { phase: 'suite', since: NOW - 130000, run: 1 } }),
      vt('t2', { verifyPhase: { phase: 'suite', since: NOW - 40000, run: 2 } }),
      vt('t3', { verifyPhase: { phase: 'reviewer', since: NOW - 1000 }, loopStep: 'review' }),
      vt('t4', {}),
      vt('t5', { loopStep: 'review', reviewRound: 1 }),
      vt('t6', { verifyPhase: { phase: 'suite', since: NOW - 130000, run: 1, home: { since: NOW - 5000, limitMin: 41 } } }),
    ],
    sessions: [],
  });
  try {
    const rows = d.activity().tickets.open;
    assert.deepStrictEqual(rows.map(({ ticketStep: s }) => [s.code, s.since]), [
      ['checking', NOW - 130000], ['checking', NOW - 40000], ['review', NOW - 1000], ['suite-wait', null], ['review', null], ['checking', NOW - 130000],
    ]);
    assert.deepStrictEqual(rows.map(({ ticketStep, ...row }) => row), [
      { id: 't1', title: 't1', assignee: 'shop-hand-t1', step: 'suite', since: NOW - 130000, round: 1, run: 1 },
      { id: 't2', title: 't2', assignee: 'shop-hand-t2', step: 'suite', since: NOW - 40000, round: 1, run: 2 },
      { id: 't3', title: 't3', assignee: 'shop-hand-t3', step: 'reviewer-spawn', since: NOW - 1000, round: 1 },
      { id: 't4', title: 't4', assignee: 'shop-hand-t4', step: 'review', since: null, round: 1 },
      { id: 't5', title: 't5', assignee: 'shop-hand-t5', step: 'review', since: null, round: 2 },
      { id: 't6', title: 't6', assignee: 'shop-hand-t6', step: 'suite', since: NOW - 130000, round: 1, run: 1, home: { since: NOW - 5000, limitMin: 41 } },
    ]);
  } finally { d.cleanup(); }
});

test('team:activity picks the LAST landing by timestamp, and names a failed merge as its outcome', () => {
  const withT3 = mkActivityDoor({ tickets: A_BOARD, sessions: [] });
  try {
    assert.strictEqual(withT3.activity().roles.hand.last.id, 't3',
      't3 is the newest acceptedAt, ahead of t5 and of cancelled t4');
  } finally { withT3.cleanup(); }

  const noT3 = mkActivityDoor({ tickets: A_BOARD.filter((t) => t.id !== 't3'), sessions: [] });
  try {
    assert.deepStrictEqual(noT3.activity().roles.hand.last,
      { id: 't5', title: 'five', at: NOW - 2000, outcome: 'merge-failed' },
      'with t3 gone the next-newest landing wins, and its mergeError is the outcome');
  } finally { noT3.cleanup(); }
});

test('team:activity on an empty board reports the roles with nothing in them', () => {
  const d = mkActivityDoor({ tickets: [], sessions: [] });
  try {
    assert.deepStrictEqual(d.activity(), {
      ok: true,
      team: 'shop',
      roles: {
        lead: { dispatch: 'standing', live: [], open: [], last: null },
        hand: { dispatch: 'worktree', live: [], open: [], last: null },
      },
      reviewer: { live: [], last: null },
      counts: { open: 0, verify: 0, done24h: 0 },
      tickets: { open: [], landed: [] },
    });
  } finally { d.cleanup(); }
});

test('team:activity never keys roles by "reviewer", and never by a role the manifest does not define', () => {
  const d = mkActivityDoor({
    tickets: [
      { id: 't1', state: 'open', role: 'reviewer', assignee: 'shop-reviewer-1', title: 'r' },
      { id: 't2', state: 'open', role: 'ghost', assignee: 'shop-ghost-1', title: 'g' },
    ],
    sessions: [{ name: 'shop-reviewer-1', agentType: 'claude' }],
  });
  try {
    const res = d.activity();
    assert.deepStrictEqual(Object.keys(res.roles), ['lead', 'hand'],
      'reviewer has its own top-level section — a roles key would make the popover render it twice');
    assert.deepStrictEqual(res.roles.hand.open, [], 'a ticket pinned to no defined role lands nowhere');
    assert.strictEqual(res.counts.open, 2, 'both are still open tickets, whatever they are pinned to');
  } finally { d.cleanup(); }
});

// The round a ticket is IN is one ahead of the field: the mint reads
// `reviewRound + 1` and the bump happens when the verdict lands. A row that read
// the field as stored would name a seat one round behind the one on the box —
// null forever on the first round, and the PREVIOUS round's seat after that.
test('team:activity reports a REWORK round as one ahead of the landed count, and finds that seat', () => {
  const d = mkActivityDoor({
    tickets: [{ id: 't7', state: 'done', role: 'hand', title: 'round two',
      loopStep: 'review', reviewRound: 1, reviewedAt: NOW - 900, verdict: 'REJECT' }],
    sessions: [
      { name: 'shop-reviewer-7-r2', agentType: 'claude' },
      { name: 'shop-reviewer-7-r1', agentType: 'claude', _dead: true },
    ],
  });
  try {
    const res = d.activity();
    assert.deepStrictEqual(res.reviewer.live, [{ ticket: 't7', round: 2, seat: 'shop-reviewer-7-r2' }],
      'one landed verdict means the round in flight is the second, and its seat is -r2');
    assert.deepStrictEqual(res.reviewer.last, { ticket: 't7', round: 1, verdict: 'REJECT', at: NOW - 900 },
      'the LAST round reads the field as stored — it was bumped when that verdict landed');
  } finally { d.cleanup(); }
});

test('team:activity names the last REVIEWED verdict, skipping a later unreviewed staging ACCEPT', () => {
  const d = mkActivityDoor({
    tickets: [
      { id: 't7', state: 'done', role: 'hand', title: 'reviewed', reviewRound: 1, reviewedAt: NOW - 900, verdict: 'ACCEPT' },
      { id: 't8', state: 'done', role: 'hand', title: 'unreviewed', staging: 'stage-1', unreviewed: true, reviewRound: 1, reviewedAt: NOW - 100, verdict: 'ACCEPT' },
    ],
  });
  try {
    assert.deepStrictEqual(d.activity().reviewer.last, { ticket: 't7', round: 1, verdict: 'ACCEPT', at: NOW - 900 });
  } finally { d.cleanup(); }
});

test('team:activity reports a HELD verify as no reviewer round, and a round with no live seat as null', () => {
  const d = mkActivityDoor({
    tickets: [
      { id: 't1', state: 'done', role: 'hand', title: 'held', loopStep: 'verify', reviewRound: 1, verifyHold: 'suite red' },
      { id: 't2', state: 'done', role: 'hand', title: 'cold', loopStep: 'verify', verifyPhase: { phase: 'reviewer', since: NOW - 1000 }, reviewRound: 3 },
    ],
    sessions: [],
  });
  try {
    const res = d.activity();
    assert.deepStrictEqual(res.reviewer.live, [{ ticket: 't2', round: 4, seat: null }],
      'a held ticket is at verify and is NOT going to produce a reviewer');
    assert.strictEqual(res.counts.verify, 2, 'both are still counted as sitting in verify');
  } finally { d.cleanup(); }
});

test('team:activity returns the loadManifest message when the team does not load', () => {
  const d = mkActivityDoor({ manifest: 'not json at all' });
  try {
    const res = d.activity();
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /team\.json is not valid JSON/);
  } finally { d.cleanup(); }
});

test('team:delete reports ok for a delete that landed even when the menu rebuild throws', async () => {
  const d = mkDeleteDoor({ sessions: [], refreshThrows: true });
  try {
    const res = await d.del();
    assert.ok(d.refreshed.includes('app'), 'ENTER: the throwing rebuild ran');
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.strictEqual(d.exists(), false);
  } finally { d.cleanup(); }
});

for (const [channel, expected] of [
  ['agents:save', { ok: true, agents: ['x'] }],
  ['skilllib:save', { ok: true, skills: ['x'] }],
]) {
  test(`${channel} reports ok for a save that landed even when the menu rebuild throws`, () => {
    const d = mkDeleteDoor({ refreshThrows: true });
    try {
      const res = d.handlers.get(channel)(null, 'x', 'body');
      assert.deepStrictEqual(d.refreshed, ['app'], 'ENTER: the throwing rebuild ran');
      assert.deepStrictEqual(res, expected);
    } finally { d.cleanup(); }
  });
}

test('team:delete refuses a team whose done ticket is still in the verify loop', async () => {
  const d = mkDeleteDoor({ tickets: [{ id: 't1', role: 'hand', assignee: 't-hand-t1', state: 'done', loopStep: 'verify',
    worktree: { branch: 'tl-1', path: path.join(os.tmpdir(), 'no-such-t1-wt') } }] });
  try {
    assert.ok(d.exists(), 'ENTER: the directory exists before the delete');
    const res = await d.del();
    assert.strictEqual(res.ok, false);
    assert.deepStrictEqual(res.blockedBy, { seats: [], tickets: ['t1'] });
    assert.ok(d.exists(), 'the team directory is still there');
  } finally { d.cleanup(); }
});

test('team:activity shows a reviewer row and a review hand line only while the step reads in review', () => {
  const cases = [
    { over: { loopStep: 'verify' }, code: 'suite-wait', hand: 'verify', reviewing: false },
    { over: { loopStep: 'verify', verifyPhase: { phase: 'suite', since: NOW - 1000, run: 1 } }, code: 'checking', hand: 'verify', reviewing: false },
    { over: { loopStep: 'verify', suiteAfterAccept: true }, code: 'review', hand: 'verify', reviewing: false },
    { over: { loopStep: 'verify', verifyPhase: { phase: 'reviewer', since: NOW - 1000 } }, code: 'review', hand: 'review', reviewing: true },
    { over: { loopStep: 'review' }, code: 'review', hand: 'review', reviewing: true },
  ];
  for (const { over, code, hand, reviewing } of cases) {
    const d = mkActivityDoor({
      tickets: [{ id: 't1', state: 'done', role: 'hand', assignee: 'shop-hand-1', title: 'one', openedAt: 1, ...over }],
      sessions: [{ name: 'shop-hand-1', agentType: 'claude' }],
    });
    try {
      const a = d.activity();
      const [{ ticketStep }] = a.roles.hand.live;
      assert.strictEqual(ticketStep.code, code, 'ENTER: the case is at the step it names');
      assert.deepStrictEqual(a.roles.hand.live, [{ seat: 'shop-hand-1', ticket: 't1', step: hand, ticketStep }]);
      assert.deepStrictEqual(a.reviewer, { live: reviewing ? [{ ticket: 't1', round: 1, seat: null }] : [], last: null });
    } finally { d.cleanup(); }
  }
});

test('team:activity puts a seat on its open ticket over an older one still past done', () => {
  for (const loopStep of ['review', 'verify']) {
    const d = mkActivityDoor({
      tickets: [
        { id: 't1', state: 'done', role: 'hand', assignee: 'shop-hand-1', title: 'one', openedAt: 1, loopStep },
        { id: 't2', state: 'open', role: 'hand', assignee: 'shop-hand-1', title: 'two', openedAt: 2 },
      ],
      sessions: [{ name: 'shop-hand-1', agentType: 'claude' }],
    });
    try {
      assert.deepStrictEqual(d.activity().roles.hand.live, [{ seat: 'shop-hand-1', ticket: 't2', step: 'working', ticketStep: WORKING }]);
    } finally { d.cleanup(); }
  }
});

test('team:activity names a HELD verify as held, not as in review', () => {
  const d = mkActivityDoor({
    tickets: [{ id: 't1', state: 'done', role: 'hand', assignee: 'shop-hand-1', title: 'held', loopStep: 'verify',
      reviewRound: 1, verifyHold: { step: 'verify: suite', recovery: 'hand' }, openedAt: 1 }],
    sessions: [{ name: 'shop-hand-1', agentType: 'claude' }],
  });
  try {
    const a = d.activity();
    const ticketStep = { code: 'stopped', text: 'stopped: needs the lead (verify: suite)', since: null };
    assert.deepStrictEqual(a.tickets.open, [{ id: 't1', title: 'held', assignee: 'shop-hand-1', step: 'held', since: null, round: null, ticketStep }]);
    assert.deepStrictEqual(a.roles.hand.live, [{ seat: 'shop-hand-1', ticket: 't1', step: 'held', ticketStep }]);
  } finally { d.cleanup(); }
});

test("team:activity's role last-landing and the landed list agree on the newest", () => {
  const d = mkActivityDoor({
    tickets: [
      { id: 't1', state: 'done', role: 'hand', title: 'one', closedOut: true, acceptedAt: NOW - 100, closedAt: NOW - 300 },
      { id: 't2', state: 'done', role: 'hand', title: 'two', closedOut: true, acceptedAt: NOW - 200, closedAt: NOW - 200 },
    ],
    sessions: [],
  });
  try {
    const a = d.activity();
    assert.strictEqual(a.roles.hand.last.id, 't1');
    assert.strictEqual(a.tickets.landed[0].id, 't1');
  } finally { d.cleanup(); }
});

const MADE_VERDICT = { state: 'matches', reasons: [], line: 'sandbox measurement: matches (Claude CLI 9.8.7, measured 2031-02-03)' };
const MISSING_APPEND = {
  level: 'note', kind: 'append', role: 'hand', ref: 'made-append', resolvedFrom: null,
  message: 'role "hand": template "made-seat" composes append prompt "made-append", which is not installed under library/prompts/append — write it, or drop it from the template',
};
const SANDBOX_NOTE = {
  level: 'note', kind: 'sandbox', state: 'matches', role: 'hand', ref: 'made-seat',
  message: 'role "hand": sandbox measurement: matches (Claude CLI 9.8.7, measured 2031-02-03). The installed Claude CLI is the one this role\'s file sandbox was measured with.',
};
function preflightDoor(template, sandboxVerdict) {
  const root = mkTmpRoot('ipc-preflight-');
  const handlers = new Map();
  registerIpcHandlers({
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => handlers.set(ch, fn),
    log: { info() {}, error() {}, warn() {} },
    fs, path,
    loadManifest: () => ({ name: 'made-team', root, dir: root, roles: { hand: { template: 'made-seat' }, helper: { template: 'made-seat-2' } } }),
    templates: { list: () => [{ name: 'made-seat', appendPromptFiles: ['made-append'], ...template }, { name: 'made-seat-2', ...template, type: 'codex' }] },
    promptLibrary: { raw: () => null },
    seatFolderApart: () => false,
    ...(sandboxVerdict ? { sandboxVerdict } : {}),
  });
  return handlers.get('team:preflight')(null, 'made-team');
}

for (const [name, template, verdictOf, calls, findings] of [
  ['a team without a protected Claude role never asks for the installed CLI', {}, () => MADE_VERDICT, 0, [MISSING_APPEND]],
  ['a team with one asks once and gets the note', { protectCredentials: [] }, () => MADE_VERDICT, 1, [SANDBOX_NOTE, MISSING_APPEND]],
  ['a verdict that throws leaves the other findings', { protectCredentials: [] }, () => { throw new Error('made-up'); }, 1, [MISSING_APPEND]],
  ['a verdict that rejects leaves the other findings', { protectCredentials: [] }, () => Promise.reject(new Error('made-up')), 1, [MISSING_APPEND]],
]) {
  test(`team:preflight: ${name}`, async () => {
    let asked = 0;
    const res = await preflightDoor(template, () => { asked += 1; return verdictOf(); });
    assert.deepStrictEqual(res, { ok: true, findings });
    assert.strictEqual(asked, calls);
  });
}

test('team:preflight: a host without the verdict returns the other findings', async () => {
  assert.deepStrictEqual(await preflightDoor({ protectCredentials: [] }, null), { ok: true, findings: [MISSING_APPEND] });
});
