'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionManager } = require('../session-manager');
const { registerIpcHandlers } = require('../ipc-handlers');
const { initStores } = require('../stores');
const { mkTmpRoot, tmpHomeOs } = require('./lib/tmp-roots');

const SLEEP = { idleMs: 30000, maxAwake: 1, wakeOn: ['reminder'], briefTail: 3 };
const TPL = {
  name: 'prog', type: 'claude', cwd: '/tpl-cwd', class: 'assistant', sleep: SLEEP, io: 'stream',
  env: { CLODEX_SPAWNER_HINT: 'off', FORCE_PROMPT_CACHING_5M: '1', NOT_ALLOWED_KEY: 'x' },
};
const ENV_KEYS = ['CLODEX_SPAWNER_HINT', 'FORCE_PROMPT_CACHING_5M'];
const keysOf = (o) => (o ? Object.keys(o).sort() : null);

function harness(tplRow = TPL) {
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
  }, { get: (t, k) => (k in t ? t[k] : () => () => {}) });
  registerIpcHandlers(deps);
  const form = (name, { template = 'prog', env = null, type = 'claude' } = {}) => handlers['session:create'](
    {}, name, type, '/form-cwd', [], null, null, false, null, [], [], [], [], [], 0, null, [], [], null, env, false, null, 'stream', null, [], template);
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

function runDoCreate({ picked, teamMode = null }) {
  const start = rendererSrc.indexOf('async function doCreate() {');
  const end = rendererSrc.indexOf('\nfunction submitDialog()', start);
  assert.ok(start >= 0 && end > start, 'ENTER: doCreate found');
  const sent = [];
  const api = new Proxy({}, { get: (_t, verb) => async (...a) => { sent.push([verb, a]); return { ok: true, session: {} }; } });
  const known = {
    window: { api }, inputTemplate: { value: picked },
    inputName: { value: 's', style: {} }, inputResume: { value: '' }, inputFork: { checked: false },
    inputStreamIo: null, inputWorktree: null, createInFlight: false,
    teamToggle: { checked: !!teamMode }, teamRow: { style: {} }, dialogTeamMode: teamMode, dialogTeamName: 'desk',
    teamNameInput: { value: 'desk' }, teamShareRootInput: null, teamShareNewInput: null, teamRoleSelect: null, teamRolePromptSelect: null,
    collectFormConfig: () => ({ type: 'claude', cwd: '/w', extraArgs: [], proxy: null, mcpServers: ['m'] }),
    collectDialogEnv: () => null, capsFor: () => ({}), isAgentType: () => true, usesTeamRoot: () => false,
    currentPlacement: () => 'host', refreshNameValidity: () => ({ ok: true }), applyCreateResult: () => true,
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
