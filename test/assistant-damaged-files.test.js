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

const AT = new Date('2026-12-25T02:00:00.000Z');
const STAMP = '2026-12-25T02-00-00-000Z';
const GOOD = `${JSON.stringify({ v: 1, enabled: true, acting: 'on', phone: true, model: 'claude-sonnet-5-6', backend: 'api' })}\n`;
const CUT = GOOD.slice(0, -4);
const MOVED_REASON = `config.json could not be read and was moved to config.json.bad-${STAMP}; its settings are reset`;
const UNREADABLE_REASON = 'config.json cannot be opened (EACCES); nothing is saved until it can be read';

function home(configBytes) {
  const root = mkTmpRoot('asvc-damaged-');
  const dir = path.join(root, 'h');
  fs.mkdirSync(dir, { recursive: true });
  if (configBytes !== null) fs.writeFileSync(path.join(dir, 'config.json'), configBytes);
  fs.mkdirSync(path.join(root, 'rec'), { recursive: true });
  return { root, dir };
}

function service(dir, { fsImpl = fs, warned = [] } = {}) {
  return createService({
    home: dir, accountDir: path.join(path.dirname(dir), 'acct'), bin: 'no-clodent', recordsRoot: path.join(path.dirname(dir), 'rec'), records,
    deliverAsOperator: () => ({ ok: true }), resolveLead: async () => null, ticketOf: async () => null,
    now: () => AT, fs: fsImpl, log: { warn: (tag, text) => warned.push([tag, text]), info() {}, error() {} },
  });
}

const listing = (dir) => fs.readdirSync(dir).sort();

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
  assert.deepStrictEqual(await svc.setConfig({ enabled: true }), refused);
  assert.deepStrictEqual(listing(dir), before);
  assert.strictEqual(fs.readFileSync(bad, 'utf8'), CUT);
  const st = svc.state();
  assert.strictEqual(st.enabled, false);
  assert.strictEqual(st.configFault, MOVED_REASON);
  assert.strictEqual(st.proc, 'down');
  svc.dispose();
});

test('a config that cannot be opened is left in place: no write happens, the state names the reason, and enable is refused with it', async () => {
  const { dir } = home(GOOD);
  const configFile = path.join(dir, 'config.json');
  const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  const fsImpl = { ...fs, readFileSync: (file, ...rest) => { if (file === configFile) throw eacces; return fs.readFileSync(file, ...rest); } };
  const before = listing(dir);
  const svc = service(dir, { fsImpl });
  const refused = { ok: false, code: 'config', detail: UNREADABLE_REASON };
  assert.deepStrictEqual(svc.enable(), refused);
  assert.deepStrictEqual(await svc.setConfig({ enabled: true }), refused);
  assert.deepStrictEqual(listing(dir), before);
  assert.strictEqual(fs.readFileSync(configFile, 'utf8'), GOOD);
  const st = svc.state();
  assert.strictEqual(st.enabled, false);
  assert.strictEqual(st.configFault, UNREADABLE_REASON);
  svc.dispose();
});

test('a config that becomes unreadable after the start refuses the next write with the reason and writes nothing', async () => {
  const { dir } = home(`${JSON.stringify({ v: 1, enabled: false, acting: 'dry' })}\n`);
  const configFile = path.join(dir, 'config.json');
  const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  let broken = false;
  const fsImpl = { ...fs, readFileSync: (file, ...rest) => { if (broken && file === configFile) throw eacces; return fs.readFileSync(file, ...rest); } };
  const svc = service(dir, { fsImpl });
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

test('a good config that is off loads as today: its fields are read, no fault is named, nothing is moved or written', async () => {
  const bytes = `${JSON.stringify({ v: 1, enabled: false, acting: 'dry', phone: true })}\n`;
  const { dir } = home(bytes);
  const warned = [];
  const svc = service(dir, { warned });
  const st = svc.state();
  assert.strictEqual(st.enabled, false);
  assert.strictEqual(st.configFault, null);
  assert.strictEqual(st.phone, true);
  assert.strictEqual(st.acting, 'dry');
  assert.deepStrictEqual(await svc.setConfig({ acting: 'on' }), { ok: false, code: 'disabled', detail: 'the assistant is off; enable it first' });
  assert.deepStrictEqual(listing(dir), ['config.json']);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), bytes);
  assert.deepStrictEqual(warned, []);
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
});
