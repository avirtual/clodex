'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createSessionManager } = require('../session-manager');
const { createTeamManifest } = require('../team-manifest');
const { initStores } = require('../stores');
const { isFilenameToken, parseAndValidate } = require('../exec-schema');
const { parseIntent } = require('../intent-scanner');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const BYPASS = ['--dangerously-skip-permissions'];
const TEAM_DEF = { argv: ['/bin/echo', 'TEAM'], description: 'team digest', schema: { type: 'object', additionalProperties: false, properties: { tree: { type: 'string' } } } };
const LIB_DEF = { argv: ['/bin/echo', 'LIB'], description: 'library digest', schema: { type: 'object' } };

async function mkWorld({ leadRec = { extraArgs: BYPASS }, handRec = {}, teamDef = true, libDef = false } = {}) {
  const tmp = mkTmpRoot('t2872-');
  const home = path.join(tmp, 'home');
  const repo = path.join(tmp, 'repo');
  const otherRepo = path.join(tmp, 'other');
  for (const d of [repo, otherRepo, path.join(home, 'library', 'exec'), path.join(home, 'sessions')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions', '.migrated'), 'v1');
  const manifest = createTeamManifest({ fs, clodexHome: home });
  manifest.createTeam({ name: 't', root: repo, lead: 'lead', roles: { lead: { brief: 'lead' }, hand: { brief: 'hand' } } });
  manifest.createTeam({ name: 'o', root: otherRepo, lead: 'olead', roles: { lead: { brief: 'lead' }, hand: { brief: 'hand' } } });
  const teamDir = path.join(home, 'teams', 't');
  fs.mkdirSync(path.join(teamDir, 'exec'), { recursive: true });
  if (teamDef) fs.writeFileSync(path.join(teamDir, 'exec', 'digest.json'), JSON.stringify(TEAM_DEF));
  if (libDef) fs.writeFileSync(path.join(home, 'library', 'exec', 'digest.json'), JSON.stringify(LIB_DEF));
  fs.writeFileSync(path.join(home, 'library', 'exec', 'libonly.json'), JSON.stringify(LIB_DEF));

  const stores = initStores(path.join(tmp, 'ud'), { log: { info() {}, warn() {}, error() {} }, registryDir: home });
  const persistence = stores.persistence;
  const seats = { lead: { cwd: repo, ...leadRec }, 'hand-1': { cwd: repo, ...handRec }, 'other-1': { cwd: otherRepo } };
  for (const [name, r] of Object.entries(seats)) {
    fs.mkdirSync(path.join(home, 'sessions', name), { recursive: true });
    persistence.upsert({ name, type: 'claude', createdAt: 1000, ...r });
  }
  await manifest.bindSeat('t', 'hand-1', 'hand', { by: 'test' });
  await manifest.bindSeat('o', 'other-1', 'hand', { by: 'test' });

  const logs = [];
  const spawned = [];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: home,
    AGENT_NAME_RE: /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/,
    isFilenameToken,
    parseAndValidate,
    resolveTeam: manifest.resolveTeam,
    teamOfSeat: manifest.teamOfSeat,
    rosterOf: manifest.rosterOf,
    loadManifest: manifest.loadManifest,
    os: tmpHomeOs(),
    fs,
    path,
    log: { warn() {}, error() {}, debug() {}, info: (tag, line) => logs.push(`${tag}: ${line}`) },
    getPersistence: () => persistence,
    childProcess: { spawn: (bin, args) => { spawned.push([bin, ...args]); throw new Error('recorded'); } },
  });
  const m = new SessionManager();
  const replies = [];
  const delivered = [];
  m._injectText = (s, t) => replies.push([s.name, t]);
  m._broadcast = () => {};
  m.recordMisfire = () => true;
  m._deliverMessage = (to, from, body) => delivered.push([to, from, body]);
  const sess = (name) => ({ name, agentType: 'claude', cwd: seats[name].cwd });
  const verb = (line, from = 'lead') => {
    replies.length = 0;
    m._handleTeam(sess(from), parseIntent(line));
    return replies.map((r) => r[1]).join('\n');
  };
  const run = async (who, cmd) => {
    replies.length = 0;
    spawned.length = 0;
    m._handleExecIntent(sess(who), cmd, '{}');
    await new Promise((r) => setImmediate(r));
    return { replies: replies.map((r) => r[1]), spawned: spawned.slice() };
  };
  const seatJson = (name) => JSON.parse(fs.readFileSync(path.join(home, 'sessions', name, 'seat.json'), 'utf8'));
  return { m, home, teamDir, manifest, persistence, verb, run, logs, delivered, seatJson };
}

test('a lead without execution rights writes a valid team definition and is refused the grant', async () => {
  const w = await mkWorld({ leadRec: { extraArgs: [] } });
  assert.ok(fs.existsSync(path.join(w.teamDir, 'exec', 'digest.json')), 'ENTER: the team definition is on disk');
  const out = w.verb('[agent:team exec-grant hand-1 digest]');
  assert.strictEqual(out, '[agent:team] error: exec-grant refused — lead lead may not itself run "digest" (not in its exec commands, its grantable list, or the team commands its own permissions carry)');
  assert.strictEqual(w.persistence.get('hand-1').teamExecGrants, undefined, 'nothing is stored');
  assert.ok(w.logs.some((l) => l.startsWith('team: exec-grant team=t lead=lead seat=hand-1 id=digest outcome=refused: lead lead may not')), 'the refusal is in the host log');
});

test('a restricted lead holding the id as an operator grant may delegate it', async () => {
  const w = await mkWorld({ leadRec: { extraArgs: [], execCommands: ['digest'] } });
  assert.match(w.verb('[agent:team exec-grant hand-1 digest]'), /^\[agent:team\] granted "digest" to hand-1/);
  assert.deepStrictEqual(w.persistence.get('hand-1').teamExecGrants.map((g) => [g.id, g.team, g.by, g.gen]), [['digest', 't', 'lead', 1000]]);
});

test('an authorized lead grants; the seat dispatch passes; execCommands on the record is unchanged', async () => {
  const w = await mkWorld({ handRec: { execCommands: ['other-cmd'] }, libDef: true });
  const out = w.verb('[agent:team exec-grant hand-1 digest]');
  assert.strictEqual(out, '[agent:team] granted "digest" to hand-1: it may invoke it now, and sees it in its EXEC COMMANDS list after its next [agent:context reload] or respawn');
  const rec = w.persistence.get('hand-1');
  assert.deepStrictEqual(rec.execCommands, ['other-cmd']);
  assert.deepStrictEqual(w.seatJson('hand-1').teamExecGrants, rec.teamExecGrants, 'seat.json mirrors the stored grant');
  assert.deepStrictEqual(w.delivered, [['hand-1', 'team', 'team lead lead gave you exec command "digest" — payload {} optional: tree. You may invoke it now; it appears in your EXEC COMMANDS list after your next [agent:context reload] or respawn.']]);
  const r = await w.run('hand-1', 'digest');
  assert.deepStrictEqual(r.spawned, [['/bin/echo', 'TEAM']], 'the team definition is the one spawned');
  assert.ok(w.logs.some((l) => l === 'team: exec-grant team=t lead=lead seat=hand-1 id=digest outcome=granted'));
  assert.strictEqual(w.verb('[agent:team exec-grant hand-1 digest]'), '[agent:team] hand-1 already holds "digest" by lead grant — nothing changed');
  assert.strictEqual(w.persistence.get('hand-1').teamExecGrants.length, 1);
});

test('a lead grant lists in the seat\'s resolved exec defs from the team folder', async () => {
  const w = await mkWorld({ libDef: true });
  w.verb('[agent:team exec-grant hand-1 digest]');
  assert.deepStrictEqual(w.m._resolveExecDefs([], null, 'hand-1'), [{ name: 'digest', description: 'team digest', schema: TEAM_DEF.schema }]);
  assert.deepStrictEqual(w.m._resolveExecDefs([], null, 'other-1'), []);
});

test('the team definition is deleted while a same-id library command exists: dispatch refused, the library command does not run', async () => {
  const w = await mkWorld({ libDef: true });
  w.verb('[agent:team exec-grant hand-1 digest]');
  fs.unlinkSync(path.join(w.teamDir, 'exec', 'digest.json'));
  assert.ok(fs.existsSync(path.join(w.home, 'library', 'exec', 'digest.json')), 'ENTER: the library command of that id is there');
  const r = await w.run('hand-1', 'digest');
  assert.deepStrictEqual(r.spawned, []);
  assert.deepStrictEqual(r.replies, ['[agent:exec] digest: not granted to this seat (granted: none)']);
  assert.deepStrictEqual(w.m._resolveExecDefs([], null, 'hand-1'), [], 'nor does it list');
});

test('revoke leaves an operator grant of the same id working', async () => {
  const w = await mkWorld();
  w.verb('[agent:team exec-grant hand-1 digest]');
  w.persistence.setExecCommands('hand-1', ['digest']);
  assert.match(w.verb('[agent:team exec-revoke hand-1 digest]'), /^\[agent:team\] revoked lead grant of "digest" from hand-1 — hand-1 still holds it as an operator grant/);
  const rec = w.persistence.get('hand-1');
  assert.strictEqual(rec.teamExecGrants, undefined);
  assert.deepStrictEqual(rec.execCommands, ['digest']);
  assert.deepStrictEqual((await w.run('hand-1', 'digest')).spawned, [['/bin/echo', 'TEAM']]);
  assert.match(w.verb('[agent:team exec-revoke hand-1 digest]'), /^\[agent:team\] error: exec-revoke refused — hand-1 holds no lead grant of "digest" from team t/);
  assert.deepStrictEqual(w.persistence.get('hand-1').execCommands, ['digest'], 'a refused revoke does not touch the operator grant');
});

test('setting off: grant refused and an existing lead grant stops passing at dispatch', async () => {
  const w = await mkWorld();
  w.verb('[agent:team exec-grant hand-1 digest]');
  w.manifest.setTeamLeadExecGrants('t', false);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(w.teamDir, 'team.json'), 'utf8')).leadExecGrants, false);
  assert.strictEqual(w.verb('[agent:team exec-grant lead digest]'), '[agent:team] error: exec-grant refused — the operator has switched lead grants off for team t');
  const r = await w.run('hand-1', 'digest');
  assert.deepStrictEqual(r.spawned, []);
  assert.deepStrictEqual(r.replies, ['[agent:exec] digest: not granted to this seat (granted: none)']);
  w.manifest.setTeamLeadExecGrants('t', true);
  assert.strictEqual('leadExecGrants' in JSON.parse(fs.readFileSync(path.join(w.teamDir, 'team.json'), 'utf8')), false, 'on is the absent default');
  assert.deepStrictEqual((await w.run('hand-1', 'digest')).spawned, [['/bin/echo', 'TEAM']]);
});

test('a seat of another team, a name@peer, an unknown seat and a library-only id: each refused', async () => {
  const w = await mkWorld();
  const rows = [
    ['[agent:team exec-grant other-1 digest]', 'other-1 is not on team t\'s roster'],
    ['[agent:team exec-grant bob@peer digest]', 'bob@peer is a peer\'s seat; a lead grants only seats this host stores'],
    ['[agent:team exec-grant ghost digest]', 'no stored seat "ghost" on this host'],
    ['[agent:team exec-grant hand-1 libonly]', '"libonly" is not a definition in team t\'s own exec folder'],
  ];
  for (const [line, why] of rows) assert.strictEqual(w.verb(line), `[agent:team] error: exec-grant refused — ${why}`, line);
  for (const s of ['other-1', 'hand-1']) assert.strictEqual(w.persistence.get(s).teamExecGrants, undefined, s);
  assert.match(w.verb('[agent:team exec-grant hand-1 digest]', 'hand-1'), /only the team lead \(lead\) can edit team metadata/);
});

test('a lead may grant to itself, and its grant reaches its own dispatch', async () => {
  const w = await mkWorld();
  assert.match(w.verb('[agent:team exec-grant lead digest]'), /^\[agent:team\] granted "digest" to lead/);
  assert.deepStrictEqual(w.delivered, []);
  assert.deepStrictEqual((await w.run('lead', 'digest')).spawned, [['/bin/echo', 'TEAM']]);
});

test('a record recreated under the same name keeps no lead grant', async () => {
  const w = await mkWorld();
  w.verb('[agent:team exec-grant hand-1 digest]');
  w.persistence.upsert({ name: 'hand-1', createdAt: 1000, cwd: w.persistence.get('hand-1').cwd });
  assert.strictEqual(w.persistence.get('hand-1').teamExecGrants.length, 1, 'ENTER: a same-generation upsert keeps it');
  w.persistence.upsert({ name: 'hand-1', createdAt: 2000 });
  assert.strictEqual(w.persistence.get('hand-1').teamExecGrants, undefined);
});

test('a grant stamped with an older generation does not pass at dispatch', async () => {
  const w = await mkWorld();
  w.verb('[agent:team exec-grant hand-1 digest]');
  w.persistence.setTeamExecGrants('hand-1', w.persistence.get('hand-1').teamExecGrants.map((g) => ({ ...g, gen: 999 })));
  assert.deepStrictEqual((await w.run('hand-1', 'digest')).spawned, []);
});

test('exec-list names the team definitions, what the lead may delegate and each seat\'s lead grants', async () => {
  const w = await mkWorld();
  w.verb('[agent:team exec-grant hand-1 digest]');
  w.m.sessions.set('lead', { name: 'lead' });
  assert.strictEqual(w.verb('[agent:team exec-list]'), [
    '[agent:team] team t exec definitions: digest',
    'you may delegate: digest',
    '- lead: no lead grants',
    '- hand-1: digest',
  ].join('\n'));
});

test('exec-list lists a retired seat holding a passing grant and counts retired seats without one', async () => {
  const w = await mkWorld();
  w.persistence.upsert({ name: 'old-1', type: 'claude', createdAt: 1000, cwd: w.persistence.get('hand-1').cwd });
  await w.manifest.bindSeat('t', 'old-1', 'hand', { by: 'test' });
  w.verb('[agent:team exec-grant hand-1 digest]');
  const out = w.verb('[agent:team exec-list]').split('\n');
  assert.ok(out.includes('- hand-1: digest'), 'ENTER: the retired seat with a passing grant is listed');
  assert.ok(!out.some((l) => l.startsWith('- old-1') || l.startsWith('- lead')), out.join('\n'));
  assert.strictEqual(out[out.length - 1], '2 other roster seats, none live, no lead grants');
});

test('exec-list lists a running and an asleep seat without grants, and omits the count line at 0', async () => {
  const w = await mkWorld();
  w.m.sessions.set('lead', { name: 'lead' });
  w.persistence.upsert({ name: 'hand-1', class: 'assistant', archivedAt: 5000 });
  assert.strictEqual(w.verb('[agent:team exec-list]'), [
    '[agent:team] team t exec definitions: digest',
    'you may delegate: digest',
    '- lead: no lead grants',
    '- hand-1: no lead grants',
  ].join('\n'));
});

test('exec-list names why a held lead grant no longer passes', async () => {
  const w = await mkWorld();
  w.verb('[agent:team exec-grant hand-1 digest]');
  w.verb('[agent:team exec-grant lead digest]');
  w.persistence.setTeamExecGrants('hand-1', w.persistence.get('hand-1').teamExecGrants.map((g) => ({ ...g, gen: 999 })));
  fs.rmSync(path.join(w.teamDir, 'exec', 'digest.json'));
  assert.strictEqual(w.verb('[agent:team exec-list]'), [
    '[agent:team] team t exec definitions: none',
    'you may delegate: none',
    '- lead: no lead grants; not passing: digest (definition gone)',
    '- hand-1: no lead grants; not passing: digest (older seat generation)',
  ].join('\n'));
  w.manifest.setTeamLeadExecGrants('t', false);
  assert.match(w.verb('[agent:team exec-list]'), /\n- lead: no lead grants; not passing: digest \(lead grants off\)\n/);
});

test('team:setLeadExecGrants refuses a caller that is neither the desktop nor able to type into seats', () => {
  const handlers = {};
  const writes = [];
  const { registerIpcHandlers } = require('../ipc-handlers');
  registerIpcHandlers(new Proxy({
    handle: (ch, fn) => { handlers[ch] = fn; },
    on: (ch, fn) => { handlers[ch] = fn; },
    log: { info() {}, warn() {}, error() {} },
    setTeamLeadExecGrants: (t, on) => { writes.push([t, on]); return { name: t }; },
    surfaceOfSender: (e) => e.surface,
    terminalWriteOfSender: (e) => e.terminalWrite,
  }, { get: (t, p) => (p in t ? t[p] : () => {}) }));
  assert.deepStrictEqual(handlers['team:setLeadExecGrants']({ surface: 'web' }, 't', false),
    { ok: false, error: 'whether a lead may give its team\'s exec commands to seats cannot be set from this connection' });
  assert.deepStrictEqual(writes, []);
  assert.deepStrictEqual(handlers['team:setLeadExecGrants']({ surface: 'desktop' }, 't', false), { ok: true, team: { name: 't' } });
  assert.deepStrictEqual(writes, [['t', false]]);
  assert.deepStrictEqual(handlers['team:setLeadExecGrants']({ surface: 'web', terminalWrite: true }, 't', true), { ok: true, team: { name: 't' } });
  assert.deepStrictEqual(writes, [['t', false], ['t', true]]);
});

test('no team verb or role write sets leadExecGrants', async () => {
  const w = await mkWorld();
  w.manifest.setTeamLeadExecGrants('t', false);
  w.verb('[agent:team role-set hand leadExecGrants:true] brief');
  w.verb('[agent:team watchdog 600000]');
  assert.strictEqual(w.manifest.loadManifest('t').leadExecGrants, false);
});

test('a lead grant survives the kill and rebuild of an in-place restart', async () => {
  const w = await mkWorld();
  w.verb('[agent:team exec-grant hand-1 digest]');
  const entry = w.persistence.get('hand-1');
  w.persistence.remove('hand-1');
  w.m._preserveAcrossRestart('hand-1', entry, ['createdAt']);
  assert.deepStrictEqual(w.persistence.get('hand-1').teamExecGrants, entry.teamExecGrants);
  assert.deepStrictEqual(w.m._heldLeadExecGrants('hand-1').ids, ['digest']);
});

test('_leadGrantTeamOf reads the roster claim and _handleTeamExecGrant answers without a reply wrapper', async () => {
  const w = await mkWorld();
  assert.strictEqual(w.m._leadGrantTeamOf('other-1').name, 'o');
  assert.strictEqual(w.m._leadGrantTeamOf('ghost'), null);
  const team = w.manifest.loadManifest('t');
  assert.strictEqual(w.m._handleTeamExecGrant({ name: 'lead' }, team, { sub: 'exec-grant', name: 'hand-1', id: null }),
    'error: exec-grant refused — exec-grant needs a seat and a command id — [agent:team exec-grant <seat> <id>]');
});

test('a lead that holds the id itself: the team definition deleted, the library command of that id still never runs', async () => {
  const w = await mkWorld({ leadRec: { extraArgs: [], execCommands: ['digest'] }, libDef: true });
  w.verb('[agent:team exec-grant hand-1 digest]');
  fs.unlinkSync(path.join(w.teamDir, 'exec', 'digest.json'));
  const r = await w.run('hand-1', 'digest');
  assert.deepStrictEqual(r.spawned, []);
  assert.strictEqual(r.replies.length, 1);
  assert.match(r.replies[0], /^\[agent:exec\] digest: (not granted to this seat|granted by team t's lead, but the team has no definition for it)/);
});
