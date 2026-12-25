'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createService } = require('../operator-assistant-service.js');
const topics = require('../operator-assistant-topics.js');
const { needsText } = require('../renderer/lib/assistant-console');

const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const KEY = 'sk-ant-api03-FAKE-literal-key-9f8e7d';
const AT = new Date('2026-12-25T02:00:00.000Z');
const STAMP = '2026-12-25T02-00-00-000Z';
const SETTINGS = { v: 1, enabled: true, acting: 'on', phone: true, model: 'claude-sonnet-5-6', backend: 'api' };
const GOOD = `${JSON.stringify(SETTINGS)}\n`;
const CUT = GOOD.slice(0, -4);
const MOVED_REASON = `config.json could not be read and was moved to config.json.bad-${STAMP}; its settings are reset. Enable again to start with default settings`;
const UNREADABLE_REASON = 'config.json cannot be opened (EACCES); nothing is saved until it can be read';
const DISABLED = { ok: false, code: 'disabled', detail: 'the assistant is off; enable it first' };

function home(configBytes) {
  const root = mkTmpRoot('asvc-damaged-');
  const dir = path.join(root, 'h');
  fs.mkdirSync(path.join(dir, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'clodent-home', 'fake.json'), JSON.stringify({ tools: [], calls: [] }));
  if (configBytes !== null) fs.writeFileSync(path.join(dir, 'config.json'), configBytes);
  fs.mkdirSync(path.join(root, 'rec'), { recursive: true });
  fs.mkdirSync(path.join(root, 'acct'), { recursive: true });
  fs.writeFileSync(path.join(root, 'acct', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  return { root, dir };
}

function service(dir, { fsImpl = fs, warned = [], clock = { t: AT } } = {}) {
  const root = path.dirname(dir);
  return createService({
    home: dir, accountDir: path.join(root, 'acct'), bin: FAKE, recordsRoot: path.join(root, 'rec'), records,
    ports: { local: { board: async () => [], seatTeam: () => null } },
    deliverAsOperator: () => ({ ok: true }), resolveLead: async () => null, ticketOf: async () => null,
    now: () => clock.t, fs: fsImpl, log: { warn: (tag, text) => warned.push([tag, text]), info() {}, error() {} },
    readClodentVersion: () => '0.11.3', routerOptions: { ask: null },
    supervisorOptions: { env: { PATH: process.env.PATH } },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: () => 'utc:start-111', cmdline: () => null },
  });
}

const listing = (dir) => fs.readdirSync(dir).filter((n) => !['clodent-home', 'cost', 'log', 'events', 'chan', 'members', 'router', 'holds.json', 'service.lock', 'prompts'].includes(n)).sort();
const onDisk = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
const eaccesOn = (configFile, broken = () => true) => {
  const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  return { ...fs, readFileSync: (file, ...rest) => { if (broken() && file === configFile) throw eacces; return fs.readFileSync(file, ...rest); } };
};

test('a cut config is moved aside under a dated name with its bytes intact, the state names the reason, and enable is refused with it', async () => {
  const { dir } = home(CUT);
  const warned = [];
  const svc = service(dir, { warned });
  const bad = path.join(dir, `config.json.bad-${STAMP}`);
  assert.strictEqual(fs.readFileSync(bad, 'utf8'), CUT);
  assert.strictEqual(fs.existsSync(path.join(dir, 'config.json')), false);
  assert.deepStrictEqual(warned, [['assistant-service', MOVED_REASON]]);
  const refused = { ok: false, code: 'config', detail: MOVED_REASON };
  const before = listing(dir);
  assert.deepStrictEqual(svc.enable(), refused);
  assert.deepStrictEqual(listing(dir), before);
  assert.strictEqual(fs.readFileSync(bad, 'utf8'), CUT);
  const st = svc.state();
  assert.strictEqual(st.enabled, false);
  assert.strictEqual(st.configFault, MOVED_REASON);
  assert.strictEqual(st.proc, 'down');
  svc.dispose();
});

test('the moved fault survives a restart: a second service on the same home names the moved file and logs it, and a setConfig enable is refused with it', async () => {
  const { dir } = home(CUT);
  service(dir).dispose();
  const warned = [];
  const svc = service(dir, { warned });
  assert.deepStrictEqual(warned, [['assistant-service', MOVED_REASON]]);
  assert.strictEqual(svc.state().configFault, MOVED_REASON);
  assert.deepStrictEqual(await svc.setConfig({ enabled: true }), { ok: false, code: 'config', detail: MOVED_REASON });
  assert.deepStrictEqual(await svc.setConfig({ phone: true }), DISABLED);
  assert.deepStrictEqual(listing(dir), [`config.json.bad-${STAMP}`]);
  svc.dispose();
});

test('after the refusal, enabling again starts with default settings, writes config.json and clears the fault', async () => {
  const { dir } = home(CUT);
  const svc = service(dir);
  assert.strictEqual(svc.enable().ok, false);
  assert.deepStrictEqual(svc.enable(), { ok: true, readOnly: false, holder: null });
  assert.deepStrictEqual(onDisk(dir), { v: 1, enabled: true });
  assert.strictEqual(fs.readFileSync(path.join(dir, `config.json.bad-${STAMP}`), 'utf8'), CUT);
  const st = svc.state();
  assert.strictEqual(st.enabled, true);
  assert.strictEqual(st.configFault, null);
  svc.dispose();
});

test('a file put back damaged between two Enable clicks is moved again and refused with the new reason; only a third click starts', async () => {
  const { dir } = home(CUT);
  const warned = [];
  const clock = { t: AT };
  const svc = service(dir, { warned, clock });
  assert.deepStrictEqual(svc.enable(), { ok: false, code: 'config', detail: MOVED_REASON });
  clock.t = new Date('2026-12-25T02:05:00.000Z');
  const second = 'config.json.bad-2026-12-25T02-05-00-000Z';
  const secondReason = `config.json could not be read and was moved to ${second}; its settings are reset. Enable again to start with default settings`;
  fs.writeFileSync(path.join(dir, 'config.json'), CUT);
  assert.deepStrictEqual(svc.enable(), { ok: false, code: 'config', detail: secondReason });
  assert.deepStrictEqual(listing(dir), [`config.json.bad-${STAMP}`, second]);
  assert.strictEqual(fs.readFileSync(path.join(dir, `config.json.bad-${STAMP}`), 'utf8'), CUT);
  assert.strictEqual(fs.readFileSync(path.join(dir, second), 'utf8'), CUT);
  assert.deepStrictEqual(warned, [['assistant-service', MOVED_REASON], ['assistant-service', secondReason]]);
  assert.strictEqual(svc.state().configFault, secondReason);
  assert.deepStrictEqual(svc.enable(), { ok: true, readOnly: false, holder: null });
  assert.deepStrictEqual(onDisk(dir), { v: 1, enabled: true });
  assert.strictEqual(svc.state().configFault, null);
  svc.dispose();
});

test('a config that cannot be opened is left in place: no write happens, the state names the reason and logs it, and enable is refused with it', async () => {
  const { dir } = home(GOOD);
  const configFile = path.join(dir, 'config.json');
  const before = listing(dir);
  const warned = [];
  const svc = service(dir, { fsImpl: eaccesOn(configFile), warned });
  assert.deepStrictEqual(warned, [['assistant-service', UNREADABLE_REASON]]);
  const refused = { ok: false, code: 'config', detail: UNREADABLE_REASON };
  assert.deepStrictEqual(svc.enable(), refused);
  assert.deepStrictEqual(svc.enable(), refused);
  assert.deepStrictEqual(await svc.setConfig({ enabled: true }), refused);
  assert.deepStrictEqual(listing(dir), before);
  assert.strictEqual(fs.readFileSync(configFile, 'utf8'), GOOD);
  const st = svc.state();
  assert.strictEqual(st.enabled, false);
  assert.strictEqual(st.configFault, UNREADABLE_REASON);
  svc.dispose();
});

test('a config that cannot be opened and is then repaired enables on the same service with its settings read from the file', async () => {
  const { dir } = home(`${JSON.stringify({ ...SETTINGS, enabled: false })}\n`);
  const configFile = path.join(dir, 'config.json');
  let broken = true;
  const svc = service(dir, { fsImpl: eaccesOn(configFile, () => broken) });
  assert.strictEqual(svc.enable().ok, false);
  broken = false;
  assert.deepStrictEqual(svc.enable(), { ok: true, readOnly: false, holder: null });
  assert.deepStrictEqual(onDisk(dir), SETTINGS);
  const st = svc.state();
  assert.strictEqual(st.configFault, null);
  assert.strictEqual(st.enabled, true);
  assert.strictEqual(st.phone, true);
  assert.strictEqual(st.acting, 'on');
  svc.dispose();
});

test('a config that becomes unreadable after the start refuses the next write with the reason and writes nothing', async () => {
  const { dir } = home(`${JSON.stringify({ v: 1, enabled: false, acting: 'dry' })}\n`);
  const configFile = path.join(dir, 'config.json');
  let broken = false;
  const svc = service(dir, { fsImpl: eaccesOn(configFile, () => broken) });
  assert.strictEqual(svc.state().configFault, null);
  const before = listing(dir);
  const bytes = fs.readFileSync(configFile, 'utf8');
  broken = true;
  assert.deepStrictEqual(svc.enable(), { ok: false, code: 'config', detail: UNREADABLE_REASON });
  assert.deepStrictEqual(listing(dir), before);
  assert.strictEqual(fs.readFileSync(configFile, 'utf8'), bytes);
  const st = svc.state();
  assert.strictEqual(st.enabled, false);
  assert.strictEqual(st.configFault, UNREADABLE_REASON);
  svc.dispose();
});

test('a config cut while the service runs is moved aside and the next write keeps every setting from memory', async () => {
  const { dir } = home(GOOD);
  const svc = service(dir);
  assert.strictEqual(svc.state().enabled, true);
  fs.writeFileSync(path.join(dir, 'config.json'), CUT);
  assert.deepStrictEqual(await svc.setConfig({ phone: false }), { ok: true, problems: [] });
  assert.strictEqual(fs.readFileSync(path.join(dir, `config.json.bad-${STAMP}`), 'utf8'), CUT);
  assert.deepStrictEqual(onDisk(dir), { ...SETTINGS, phone: false });
  assert.strictEqual(svc.state().configFault, null);
  svc.dispose();
});

test('a good config behaves as today: off, its fields are read and nothing is written; enabling writes only the flag and keeps every other key', async () => {
  const { dir } = home(`${JSON.stringify({ ...SETTINGS, enabled: false })}\n`);
  const warned = [];
  const svc = service(dir, { warned });
  const st = svc.state();
  assert.strictEqual(st.enabled, false);
  assert.strictEqual(st.configFault, null);
  assert.strictEqual(st.phone, true);
  assert.strictEqual(st.acting, 'on');
  assert.deepStrictEqual(await svc.setConfig({ acting: 'dry' }), DISABLED);
  assert.deepStrictEqual(listing(dir), ['config.json']);
  assert.deepStrictEqual(onDisk(dir), { ...SETTINGS, enabled: false });
  assert.deepStrictEqual(warned, []);
  assert.deepStrictEqual(svc.enable(), { ok: true, readOnly: false, holder: null });
  assert.deepStrictEqual(onDisk(dir), SETTINGS);
  svc.dispose();
});

test('the panel shows the config fault where it shows why the Assistant is off', () => {
  assert.strictEqual(needsText({ enabled: false, configFault: MOVED_REASON }), `The Assistant is off: ${MOVED_REASON}`);
  assert.strictEqual(needsText({ enabled: false, configFault: null }), 'The Assistant is disabled.');
});

const CARD = { text: '=== cards/avh.md\n# avh\nbody one\n', sha: 'sha-one' };
const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const THREAD_STAMP = '2026-12-14T10-00-00-000Z';
const NOTICE = `[host notice] This thread's earlier messages could not be read; they are in avh.json.bad-${THREAD_STAMP} and the thread starts fresh.\n\n`;
const SEED_USER = '[host] Start of thread `avh`. The scope card follows. It is derived from records and is never authoritative.\n\n=== cards/avh.md\n# avh\nbody one\n';

function savedTopic(dir) {
  const messages = [...topics.seed('avh', CARD.text), { role: 'user', content: '[operator] question 1' }, { role: 'assistant', content: 'answer 1' }];
  const topic = { v: 1, scope: 'avh', lastTurnAt: new Date(NOW - 60000).toISOString(), lastPromptTokens: 100, cardSha: 'sha-one', rebuilt: null, messages };
  topics.save(topic, { dir });
  return fs.readFileSync(path.join(dir, 'avh.json'), 'utf8');
}

for (const [name, damage] of [
  ['cut short', (good) => good.slice(0, -7)],
  ['empty', () => ''],
  ['null', () => 'null\n'],
  ['an object without messages', () => '{}\n'],
  ['another scope\'s thread', (good) => good.replace('"scope":"avh"', '"scope":"other"')],
  ['messages that end with the user', (good) => JSON.stringify({ ...JSON.parse(good), messages: JSON.parse(good).messages.slice(0, 3) })],
]) {
  test(`a thread file that is ${name} is moved aside with its bytes, prepare succeeds, and the notice is the thread's first line`, () => {
    const dir = path.join(mkTmpRoot('topics-damaged-'), 'topics');
    fs.mkdirSync(dir);
    const bytes = damage(savedTopic(dir));
    fs.writeFileSync(path.join(dir, 'avh.json'), bytes);
    const topic = topics.load('avh', { dir, now: () => NOW });
    assert.deepStrictEqual(topic, { ...topics.fresh('avh'), movedTo: `avh.json.bad-${THREAD_STAMP}` });
    assert.deepStrictEqual(fs.readdirSync(dir), [`avh.json.bad-${THREAD_STAMP}`]);
    assert.strictEqual(fs.readFileSync(path.join(dir, `avh.json.bad-${THREAD_STAMP}`), 'utf8'), bytes);
    const prepared = topics.prepare(topic, { now: NOW, card: CARD, reseed: true });
    assert.strictEqual(prepared.messages[0].content, NOTICE + SEED_USER);
    assert.deepStrictEqual(prepared.messages.slice(1), [{ role: 'assistant', content: 'Card for avh received. Ready for dispatches.' }]);
    assert.deepStrictEqual(prepared.rebuilt, { at: new Date(NOW).toISOString(), reason: 'first', dropped: 0 });
    const committed = topics.commit(topic, { prepared, kept: '[operator] q', reply: 'a', usage: {}, now: NOW, cardSha: CARD.sha, dir });
    assert.strictEqual('movedTo' in committed, false);
    const again = topics.load('avh', { dir, now: () => NOW });
    assert.deepStrictEqual(again, committed);
    assert.strictEqual(topics.prepare(again, { now: NOW + 1000, card: CARD, reseed: true }).messages[0].content, NOTICE + SEED_USER);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['avh.json', `avh.json.bad-${THREAD_STAMP}`]);
  });
}

test('the notice survives a first turn that never commits: a later load still names the newest moved file', () => {
  const dir = path.join(mkTmpRoot('topics-damaged-'), 'topics');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'avh.json'), savedTopic(dir).slice(0, -7));
  fs.writeFileSync(path.join(dir, 'avh.json.bad-2026-12-01T00-00-00-000Z'), 'older');
  fs.writeFileSync(path.join(dir, 'avh~x.json.bad-2026-12-31T00-00-00-000Z'), 'another thread');
  topics.load('avh', { dir, now: () => NOW });
  const topic = topics.load('avh', { dir, now: () => NOW + 1000 });
  assert.deepStrictEqual(topic, { ...topics.fresh('avh'), movedTo: `avh.json.bad-${THREAD_STAMP}` });
  const prepared = topics.prepare(topic, { now: NOW, card: CARD, reseed: true });
  assert.strictEqual(prepared.messages[0].content, NOTICE + SEED_USER);
  assert.deepStrictEqual(topics.load('avh/x', { dir }), { ...topics.fresh('avh/x'), movedTo: 'avh~x.json.bad-2026-12-31T00-00-00-000Z' });
});

test('a good thread file loads as today: equal to what was saved, nothing moved, no notice', () => {
  const dir = path.join(mkTmpRoot('topics-good-'), 'topics');
  fs.mkdirSync(dir);
  const bytes = savedTopic(dir);
  const topic = topics.load('avh', { dir, now: () => NOW });
  assert.deepStrictEqual(topic, JSON.parse(bytes));
  assert.deepStrictEqual(fs.readdirSync(dir), ['avh.json']);
  const prepared = topics.prepare(topic, { now: NOW, card: CARD, reseed: true });
  assert.strictEqual(prepared.rebuilt, null);
  assert.strictEqual(prepared.messages[0].content, SEED_USER);
  assert.deepStrictEqual(topics.load('new', { dir }), topics.fresh('new'));
});
