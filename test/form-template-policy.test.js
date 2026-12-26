'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionManager } = require('../session-manager');
const { registerIpcHandlers } = require('../ipc-handlers');
const { initStores } = require('../stores');
const { createTeamManifest, matchSeatRole } = require('../team-manifest');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const SLEEP = { idleMs: 30000, maxAwake: 1, wakeOn: ['reminder'], briefTail: 3 };
const TPL = {
  name: 'prog', type: 'claude', cwd: '/tpl-cwd', class: 'assistant', sleep: SLEEP, io: 'stream',
  env: { CLODEX_SPAWNER_HINT: 'off', FORCE_PROMPT_CACHING_5M: '1', NOT_ALLOWED_KEY: 'x' },
};
const ENV_KEYS = ['CLODEX_SPAWNER_HINT', 'FORCE_PROMPT_CACHING_5M'];
const keysOf = (o) => (o ? Object.keys(o).sort() : null);

function harness(tplRow = TPL, extra = {}) {
  const root = mkTmpRoot('clx-form-tpl-');
  const { persistence, templates } = initStores(path.join(root, 'ud'), { registryDir: path.join(root, 'reg') });
  templates.saveByName(tplRow);
  const rows = { extra: [] };
  const listAllTemplates = () => [...rows.extra, ...templates.list()];
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    os: tmpHomeOs(), fs, path,
    log: { warn() {}, info() {}, error() {}, debug() {} },
    getPersistence: () => persistence, listAllTemplates, getTemplates: () => templates,
    withoutPrivilegedIntentsFor: (x) => x,
    ensureDir: () => {},
    AGENT_NAME_RE: /^[a-zA-Z0-9._-]{1,64}$/,
    DEFAULT_WORKSPACE_ID: 'default',
    REGISTRY_DIR: path.join(root, 'reg'),
  });
  const m = new SessionManager();
  const creates = [];
  const releases = [];
  const realRelease = m.releaseAwakeRoom.bind(m);
  m.releaseAwakeRoom = (...a) => { releases.push(a); return realRelease(...a); };
  m._sendToSession = () => {};
  m._broadcast = () => {};
  m._injectText = () => {};
  m.create = async (...a) => {
    creates.push({ name: a[0], cwd: a[2], env: a[18], io: a[24], seatClass: a[28] });
    if (m.failCreate) throw new Error('spawn broke');
    persistence.upsert({ name: a[0], type: a[1], cwd: a[2], ...(a[18] ? { env: a[18] } : {}) });
    m.sessions.set(a[0], { name: a[0], agentType: a[1], activityTs: 1, streamBusy: true });
    return { name: a[0], type: a[1] };
  };
  const handlers = {};
  const deps = new Proxy({
    handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {},
    manager: m, persistence, templates, listAllTemplates,
    refreshAppMenu: () => {},
    workspaceOfSender: () => 'default',
    agentDefaults: { getStrip: () => 0, getDefaultDeny: () => [], getDefaultSkillDeny: () => [], getDefaultBuiltinDeny: () => [] },
    log: { info() {}, warn() {}, error() {} },
    ...extra,
  }, { get: (t, k) => (k in t ? t[k] : () => () => {}) });
  registerIpcHandlers(deps);
  const form = (name, { template = 'prog', env = null, type = 'claude', io = 'stream', cwd = '/form-cwd' } = {}) => handlers['session:create'](
    {}, name, type, cwd, [], null, null, false, null, [], [], [], [], [], 0, null, [], [], null, env, false, null, io, null, [], template);
  const wire = (name) => new Promise((resolve) => m._handleSpawnIntent(
    { name: 'wire', type: 'claude', cwd: os.tmpdir(), proxy: null }, { name, template: 'prog' }, { operator: true, onReply: resolve }));
  return { m, handlers, persistence, templates, creates, releases, form, wire, rows };
}
const policyOf = (h, name) => {
  const { class: c, sleep, template, env } = h.persistence.get(name);
  return { class: c, sleep, template, env: keysOf(env) };
};

test('a seat from the New Session form carries the class, sleep and env names the template spawn gives', async () => {
  const uncapped = { ...TPL, sleep: { ...SLEEP, maxAwake: 0 } };
  const h = harness(uncapped);
  assert.match(await h.wire('by-wire'), /^ok: spawned/, 'ENTER: the template spawn landed');
  const res = await h.form('by-form');
  assert.strictEqual(res.ok, true, 'ENTER: the form create landed');
  assert.deepStrictEqual(policyOf(h, 'by-form'), { class: 'assistant', sleep: uncapped.sleep, template: 'prog', env: ENV_KEYS });
  assert.deepStrictEqual(policyOf(h, 'by-form'), policyOf(h, 'by-wire'));
  const [wire, form] = h.creates;
  assert.deepStrictEqual([form.seatClass, wire.seatClass], ['assistant', 'assistant']);
  assert.ok(keysOf(form.env).every((k) => form.env[k] === wire.env[k]), 'the same env values reach create');
  assert.strictEqual(form.cwd, '/form-cwd', 'the form keeps its own fields');
  assert.ok(h.persistence.get('by-form').awokeAt > 0);
  assert.strictEqual(h.m.sessions.get('by-form')._assistant, true);
  assert.deepStrictEqual(res.session.warnings, ['Template "prog": env keys not allowed, dropped: NOT_ALLOWED_KEY.']);
});

test('an env line typed in the form wins over the template for the same name', async () => {
  const h = harness();
  assert.strictEqual((await h.form('s', { env: { CLODEX_SPAWNER_HINT: 'typed', MINE: 'typed' } })).ok, true);
  const { env } = h.creates[0];
  assert.deepStrictEqual([keysOf(env), env.CLODEX_SPAWNER_HINT === 'typed'], [[...ENV_KEYS, 'MINE'].sort(), true]);
});

test('no template, or a shell, applies nothing; a vanished or team-owned name is refused before anything spawns', async () => {
  const h = harness();
  assert.strictEqual((await h.form('plain', { template: null })).ok, true);
  assert.strictEqual((await h.form('sh', { type: 'bash' })).ok, true);
  for (const n of ['plain', 'sh']) assert.deepStrictEqual(policyOf(h, n), { class: undefined, sleep: undefined, template: undefined, env: null });
  h.rows.extra = [{ ...TPL, name: 'owned', team: 'desk' }];
  for (const template of ['gone', 'owned']) {
    assert.deepStrictEqual(await h.form('x', { template }), { ok: false, error: `Template "${template}" was not found — pick a template again.` });
  }
  assert.strictEqual(h.creates.length, 2);
});

test('a team row that shadows the library name does not supply the policy', async () => {
  const h = harness();
  h.rows.extra = [{ ...TPL, team: 'desk', class: undefined, env: {} }];
  assert.strictEqual((await h.form('s')).ok, true);
  assert.strictEqual(policyOf(h, 's').class, 'assistant');
});

test('the awake limit refuses a form create at capacity, and room is released after a create that lands or throws', async () => {
  const h = harness();
  assert.strictEqual((await h.form('one')).ok, true, 'ENTER: the first seat has room');
  assert.deepStrictEqual(await h.form('two'), { ok: false, error: 'at capacity — retry in 30s' });
  assert.deepStrictEqual(h.creates.map((c) => c.name), ['one']);
  assert.deepStrictEqual(h.releases, [['prog', 'one']]);
  h.m.sessions.clear();
  h.m.failCreate = true;
  assert.deepStrictEqual(await h.form('three'), { ok: false, error: 'spawn broke' });
  assert.deepStrictEqual(h.releases, [['prog', 'one'], ['prog', 'three']]);
  assert.strictEqual(h.m._awakeReserved.size, 0);
});

test('a second create of the same name while the first waits for room is refused and keeps the first one\'s place', async () => {
  const h = harness();
  const realRoom = h.m.makeAwakeRoom.bind(h.m);
  let open;
  const gate = new Promise((r) => { open = r; });
  h.m.makeAwakeRoom = async (...a) => { const out = await realRoom(...a); await gate; return out; };
  const first = h.form('dup');
  const second = h.form('dup');
  await new Promise((r) => setImmediate(r));
  const held = [...h.m._awakeReserved.get('prog')];
  open();
  assert.strictEqual((await first).ok, true);
  assert.deepStrictEqual(await second, { ok: false, error: 'Session "dup" already exists' });
  assert.deepStrictEqual(held, ['dup']);
});

test('export writes class and sleep, and of env only what a template may hold', () => {
  const h = harness();
  const env = { CLODEX_SPAWNER_HINT: 'off', MY_API_TOKEN: 'typed-in-the-form', CLODENT_HOME: 7 };
  h.persistence.upsert({ name: 's', type: 'claude', cwd: '/w', class: 'assistant', sleep: SLEEP, env });
  h.persistence.upsert({ name: 'plain', type: 'claude', cwd: '/w', env: { MY_API_TOKEN: 'typed-in-the-form' } });
  for (const n of ['s', 'plain']) assert.strictEqual(h.handlers['templates:exportFromSession']({}, n, `out-${n}`).ok, true);
  const out = (n) => h.templates.list().find((t) => t.name === `out-${n}`);
  assert.deepStrictEqual([out('s').class, out('s').sleep, keysOf(out('s').env)], ['assistant', SLEEP, ['CLODEX_SPAWNER_HINT']]);
  assert.deepStrictEqual(['class', 'sleep', 'env'].filter((k) => k in out('plain')), []);
});

test('an exported seat replaces the file: a plain seat does not inherit the old class', () => {
  const h = harness();
  h.persistence.upsert({ name: 'plain', type: 'claude', cwd: '/w' });
  assert.strictEqual(h.handlers['templates:exportFromSession']({}, 'plain', 'prog').ok, true);
  assert.strictEqual('class' in h.templates.list().find((t) => t.name === 'prog'), false);
});

test('Save as Template under an existing name keeps class, sleep and env, and drops an owned key the form omits', () => {
  const h = harness();
  const res = h.handlers['templates:saveByName']({}, { name: 'PROG', type: 'codex', cwd: '/new' });
  assert.strictEqual(res.ok, true);
  const [row, ...rest] = h.templates.list().filter((t) => t.name.toLowerCase() === 'prog');
  assert.strictEqual(rest.length, 0);
  assert.deepStrictEqual([row.name, row.type, row.cwd, row.class, row.sleep, keysOf(row.env), 'io' in row],
    ['prog', 'codex', '/new', 'assistant', SLEEP, [...ENV_KEYS, 'NOT_ALLOWED_KEY'].sort(), false]);
});

const rendererSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');

function runDoCreate({ picked, teamMode = null, replies = {}, worktree = false }) {
  const start = rendererSrc.indexOf('async function doCreate() {');
  const end = rendererSrc.indexOf('\nfunction submitDialog()', start);
  assert.ok(start >= 0 && end > start, 'ENTER: doCreate found');
  const sent = [];
  const api = new Proxy({}, { get: (_t, verb) => async (...a) => { sent.push([verb, a]); return replies[verb] || { ok: true, session: {} }; } });
  const known = {
    window: { api }, inputTemplate: { value: picked },
    inputName: { value: 's', style: {} }, inputResume: { value: '' }, inputFork: { checked: false },
    inputStreamIo: null, inputWorktree: worktree ? { checked: true } : null, createInFlight: false,
    worktreeRow: { style: {} }, inputWorktreeBranch: { value: 'b', style: {} }, inputWorktreeBase: { value: '' },
    teamToggle: { checked: !!teamMode }, teamRow: { style: {} }, dialogTeamMode: teamMode, dialogTeamName: 'desk',
    teamNameInput: { value: 'desk' }, teamShareRootInput: null, teamShareNewInput: null, teamRoleSelect: null, teamRolePromptSelect: null,
    collectFormConfig: () => ({ type: 'claude', cwd: '/w', extraArgs: [], proxy: null, mcpServers: ['m'] }),
    collectDialogEnv: () => null, capsFor: () => ({}), isAgentType: () => true, usesTeamRoot: () => false,
    currentPlacement: () => 'host', refreshNameValidity: () => ({ ok: true }), applyCreateResult: (_els, res) => res.ok,
    slugifyTeamName: (s) => s, roleKeyForJoin: () => 'hand',
  };
  const env = new Proxy(known, { has: (t, k) => k in t || !(k in globalThis), get: (t, k) => (k in t ? t[k] : (k === Symbol.unscopables ? undefined : () => [])) });
  return new Function('env', `with (env) { ${rendererSrc.slice(start, end)}\nreturn doCreate(); }`)(env).then(() => sent);
}

test('the form sends the picked template by name on all three create doors, and null when none is picked', async () => {
  const plain = (await runDoCreate({ picked: 'prog' })).find(([v]) => v === 'createSession');
  assert.deepStrictEqual(plain[1].slice(-2), [['m'], 'prog']);
  assert.strictEqual(plain[1].length, 25);
  assert.strictEqual((await runDoCreate({ picked: '' })).find(([v]) => v === 'createSession')[1][24], null);
  assert.strictEqual((await runDoCreate({ picked: 'prog', teamMode: 'create' })).find(([v]) => v === 'teamCreate')[1][0].template, 'prog');
  assert.strictEqual((await runDoCreate({ picked: 'prog', teamMode: 'join' })).find(([v]) => v === 'teamJoin')[1][0].template, 'prog');
});

test('a failed team create removes its new work tree only when no team was written', async () => {
  const run = (reply) => runDoCreate({
    picked: '', teamMode: 'create', worktree: true,
    replies: { createWorktree: { ok: true, path: '/wt', branch: 'b' }, teamCreate: reply, removeWorktree: { ok: true } },
  });
  const verbs = async (reply) => (await run(reply)).map(([v]) => v).filter((v) => ['createWorktree', 'teamCreate', 'removeWorktree'].includes(v));
  assert.deepStrictEqual(await verbs({ ok: false, error: 'refused' }), ['createWorktree', 'teamCreate', 'removeWorktree']);
  assert.deepStrictEqual(await verbs({ ok: false, error: 'at capacity', teamCreated: true }), ['createWorktree', 'teamCreate']);
});

const row = (h, name) => h.templates.list().find((t) => t.name === name);

test('team:create with a template that is gone is refused before the team is written', async () => {
  const teams = [];
  const h = harness(TPL, { createTeam: (t) => { teams.push(t.name); } });
  const make = (teamName, template) => h.handlers['team:create']({}, { teamName, name: `${teamName}-lead`, type: 'claude', cwd: '/w', template, io: 'stream' });
  assert.deepStrictEqual(await make('desk', 'gone'), { ok: false, error: 'Template "gone" was not found — pick a template again.' });
  assert.deepStrictEqual(teams, []);
  assert.strictEqual((await make('desk', 'prog')).ok, true);
  assert.deepStrictEqual(teams, ['desk']);
});

test('team:create at capacity says that the team was created, and following its advice makes the lead seat', async () => {
  const tm = createTeamManifest({ fs, clodexHome: mkTmpRoot('clx-form-tpl-home-') });
  const cwd = fs.realpathSync(mkTmpRoot('clx-form-tpl-team-'));
  const h = harness(TPL, { createTeam: tm.createTeam });
  assert.strictEqual((await h.form('one')).ok, true, 'ENTER: the only awake place is taken');
  const res = await h.handlers['team:create']({}, { teamName: 'desk', name: 'boss', type: 'claude', cwd, template: 'prog', io: 'stream' });
  assert.deepStrictEqual(res, {
    ok: false,
    error: 'Team "desk" was created, but its lead seat "boss" was not: at capacity. In 30s, open New Session, pick template "prog", then set the folder ' + cwd + ', leave Git worktree unticked, name it "boss" and leave Join team unticked; it becomes the lead.',
    teamCreated: true,
  });
  assert.strictEqual(h.persistence.get('boss'), null);
  h.m.sessions.delete('one');
  const [, template, name] = res.error.match(/pick template "([^"]+)".* name it "([^"]+)"/);
  assert.strictEqual((await h.form(name, { template, cwd })).ok, true);
  assert.deepStrictEqual(policyOf(h, 'boss'), { class: 'assistant', sleep: SLEEP, template: 'prog', env: ENV_KEYS });
  const team = tm.teamOf({ name: 'boss', cwd });
  assert.deepStrictEqual([team.name, matchSeatRole(team, 'boss')], ['desk', 'lead']);
});

test('team:create says that the team was created when the lead seat fails for another reason', async () => {
  const teams = [];
  const h = harness(TPL, { createTeam: ({ name }) => teams.push(name) });
  h.m.failCreate = true;
  const res = await h.handlers['team:create']({}, { teamName: 'desk', name: 'boss', type: 'claude', cwd: '/w', template: 'prog', io: 'stream' });
  assert.deepStrictEqual(teams, ['desk'], 'ENTER: the team was written');
  assert.deepStrictEqual(res, { ok: false, error: 'Team "desk" was created, but its lead seat "boss" was not: spawn broke', teamCreated: true });
});

test('Save as Template under a new name takes from the picked template every key the form does not send', () => {
  const h = harness({ ...TPL, idleClear: { afterMs: 600000 }, tools: ['Read'], effort: 'high' });
  const save = (name, picked, type = 'claude') => h.handlers['templates:saveByName']({}, { name, type, cwd: '/new' }, { picked });
  assert.strictEqual(save('mine', 'prog').ok, true);
  const { env, ...mine } = row(h, 'mine');
  assert.deepStrictEqual(mine, {
    id: 'mine', name: 'mine', type: 'claude', cwd: '/new', class: 'assistant', sleep: SLEEP, idleClear: { afterMs: 600000 }, tools: ['Read'],
  });
  assert.deepStrictEqual(keysOf(env), [...ENV_KEYS, 'NOT_ALLOWED_KEY'].sort());
  assert.strictEqual(save('none', null).ok, true);
  assert.deepStrictEqual(row(h, 'none'), { id: 'none', name: 'none', type: 'claude', cwd: '/new' });
  assert.strictEqual(save('none', 'prog').ok, true);
  assert.strictEqual('class' in row(h, 'none'), false, 'a file that exists keeps its own keys and takes none');
  assert.strictEqual(save('shell', 'prog', 'bash').ok, true);
  assert.strictEqual('class' in row(h, 'shell'), false);
  const gone = save('late', 'gone');
  assert.deepStrictEqual([gone.ok, gone.error, row(h, 'late')], [false, 'Template "gone" was not found — pick a template again.', undefined]);
});

test('a plugin template saved under a new name does not write the list\'s own tags', () => {
  const h = harness();
  h.rows.extra = [{ type: 'claude', class: 'assistant', sleep: SLEEP, name: 'plug:prog', id: 'plug:prog', plugin: 'plug', pluginName: 'Plug' }];
  assert.strictEqual(h.handlers['templates:saveByName']({}, { name: 'mine', type: 'claude', cwd: '/new' }, { picked: 'plug:prog' }).ok, true);
  assert.deepStrictEqual(row(h, 'mine'), { id: 'mine', name: 'mine', type: 'claude', cwd: '/new', class: 'assistant', sleep: SLEEP });
});

test('a tools list survives Save as Template from the New Session form, and the template editor still clears it', () => {
  const h = harness({ ...TPL, tools: ['Read'] });
  const body = { name: 'prog', type: 'claude', cwd: '/new' };
  assert.strictEqual(h.handlers['templates:saveByName']({}, body, { picked: null }).ok, true);
  assert.deepStrictEqual(row(h, 'prog').tools, ['Read']);
  assert.strictEqual(h.handlers['templates:saveByName']({}, { ...body, tools: ['Grep'] }, { picked: null }).ok, true);
  assert.deepStrictEqual(row(h, 'prog').tools, ['Grep']);
  assert.strictEqual(h.handlers['templates:saveByName']({}, body).ok, true);
  assert.strictEqual('tools' in row(h, 'prog'), false);
});

test('an assistant seat made without Stream says that it does not go to sleep by itself, on both create paths', async () => {
  const says = 'this program-controlled seat runs without Stream, so it does not go to sleep by itself';
  const { io: _io, env: _env, ...ptyTpl } = { ...TPL, sleep: { idleMs: 30000 } };
  const h = harness(ptyTpl);
  assert.deepStrictEqual((await h.form('pty', { io: 'pty' })).session.warnings, [`Template "prog": ${says}.`]);
  assert.strictEqual((await h.form('stream')).session.warnings, undefined);
  assert.strictEqual((await h.form('none', { io: 'pty', template: null })).session.warnings, undefined);
  assert.ok((await h.wire('by-wire')).endsWith(` — NOTE: ${says}`));
  const s = harness({ ...ptyTpl, io: 'stream' });
  const reply = await s.wire('by-wire');
  assert.match(reply, /^ok: spawned/, 'ENTER: the stream template spawned');
  assert.strictEqual(reply.includes(says), false);
});

test('a seat from the New Session form carries the template\'s idleClear, known to create and dropped after it', async () => {
  const { class: _class, sleep: _sleep, ...plain } = TPL;
  const h = harness({ ...plain, idleClear: { afterMs: 600000 } });
  const seen = [];
  const create = h.m.create;
  h.m.create = async (...a) => { seen.push(h.m._spawnIdleClear.get(a[0])); return create(...a); };
  assert.strictEqual((await h.form('s')).ok, true);
  assert.deepStrictEqual(seen, [{ afterMs: 600000 }]);
  assert.deepStrictEqual(h.persistence.get('s').idleClear, { afterMs: 600000 });
  h.m.failCreate = true;
  assert.strictEqual((await h.form('t')).ok, false);
  assert.strictEqual(h.m._spawnIdleClear.size, 0);
  h.m._spawnIdleClear.set('held', { afterMs: 70000 });
  await h.form('held');
  assert.deepStrictEqual(h.m._spawnIdleClear.get('held'), { afterMs: 70000 }, 'another create of the name keeps its own mark');
});

test('Save as Template sends the picked template by name, or null', async () => {
  const start = rendererSrc.indexOf("btnSaveTemplate.addEventListener('click'");
  const end = rendererSrc.indexOf('\nfunction closeDialog()', start);
  assert.ok(start >= 0 && end > start, 'ENTER: the save handler found');
  const sent = [];
  for (const picked of ['prog', '']) {
    let click;
    new Function('btnSaveTemplate', 'promptText', 'window', 'collectFormConfig', 'inputTemplate', 'refreshTemplatesDropdown', 'templatesDrawerRefresh', 'alert', rendererSrc.slice(start, end))(
      { addEventListener: (_e, fn) => { click = fn; } }, async () => 'mine',
      { api: { saveTemplateByName: async (...a) => { sent.push(a); return { ok: true, template: { id: 'mine' } }; } } },
      () => ({ type: 'claude' }), { value: picked }, async () => {}, null, () => {});
    await click();
  }
  assert.deepStrictEqual(sent, [[{ name: 'mine', type: 'claude' }, { picked: 'prog' }], [{ name: 'mine', type: 'claude' }, { picked: null }]]);
});
