'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Writable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createConversation, renderEntry, maskSecrets, MODEL, EFFORT, CORE_FILE } = require('../operator-assistant-chat.js');
const { createSupervisor } = require('../operator-assistant-supervisor.js');
const { checkClodent, readKey } = require('../operator-assistant-launch.js');
const { main } = require('../scripts/assistant-chat.js');
const { localDay } = require('../operator-assistant-ledger.js');
const { FEED_HEAD } = require('../operator-assistant-topics.js');
const { scratchNodeEnv } = require('./lib/node-env');

const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const FIXTURE_ROOT = path.join(__dirname, 'fixtures', 'assistant-records');
const NOON = Date.parse('2026-12-14T12:00:00.000Z');
const KEY = 'sk-ant-test-SECRET-123';
const ROLE = 'Role this turn: project, for avh.\n';
const OWED = 'Role this turn: project, for owed.\n';
const HEADER = '[Dispatch context from the host, for this turn only: it will not be in your history. Now: 2026-12-14 12:00Z.]\n';
const SEED_HEAD = '[host] Start of thread `avh`. The scope card follows. It is derived from records and is never authoritative.\n\n=== cards/avh.md\n# avh\n';
const CHILD_ENV = { PATH: process.env.PATH, HOME: '/home/op', TMPDIR: '/tmp', LANG: 'C' };

function setup({ fake = {}, root = FIXTURE_ROOT, procOptions } = {}) {
  const home = mkTmpRoot('assistant-chat-');
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify(fake));
  const accountDir = mkTmpRoot('assistant-chat-acct-');
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  const clock = { t: NOON };
  const printed = [];
  const exits = new Set();
  const waiters = [];
  const allExited = async () => {
    while (fakeLog(home).some((l) => l.spawn && !exits.has(l.pid))) await new Promise((r) => waiters.push(r));
  };
  const make = () => {
    const sup = createSupervisor({
      home, accountDir, bin: FAKE, model: MODEL, effort: EFFORT, coreFile: CORE_FILE, env: CHILD_ENV, now: () => new Date(clock.t), procOptions,
      log: (e) => { if (e.kind === 'exit') { exits.add(e.pid); waiters.splice(0).forEach((r) => r()); } },
    });
    const c = createConversation({
      home, recordsRoot: root, records, supervisor: sup, secret: KEY, now: () => new Date(clock.t),
      onEntry: (e) => { for (const l of renderEntry(e)) printed.push(l.dim ? `[dim] ${l.text}` : l.text); },
    });
    const close = async () => {
      await c.close();
      sup.dispose();
      await allExited();
    };
    opened.push({ close, home });
    return {
      handle: (line) => bounded(c.handle(line), `handle ${JSON.stringify(line)}`),
      close: () => bounded(close(), 'close'),
      exited: () => bounded(allExited(), 'every child exits'),
      get current() { return c.current; },
    };
  };
  return { home, clock, printed, chat: make(), make };
}

const BOUND_MS = 20000;
const opened = [];

function bounded(promise, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no reply within ${BOUND_MS} ms`)), BOUND_MS);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function fakeLeft(home) {
  return fakeLog(home).filter((l) => l.spawn).map((l) => l.pid).filter(alive);
}

afterEach(async () => {
  const homes = opened.splice(0);
  await Promise.all(homes.map(({ close }) => bounded(close(), 'close after test')));
  for (const { home } of homes) assert.deepStrictEqual(fakeLeft(home), [], `fake clodent still running for ${home}`);
});

function fakeLog(home) {
  const file = path.join(home, 'clodent-home', 'fake-log.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const inputs = (home) => fakeLog(home).filter((l) => l.in).map((l) => l.in);
const costLines = (home) => fs.readFileSync(path.join(home, 'cost', '2026-12.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('@scope switches the topic and the next message goes to the same topic', async () => {
  const { home, chat, printed } = setup();
  await chat.handle('@avh how is ride xp paid');
  await chat.handle('and the cap?');
  await chat.close();
  assert.strictEqual(chat.current, 'avh');
  const users = inputs(home).filter((m) => m.type === 'user').map((m) => m.message.content);
  assert.deepStrictEqual(users, ['[operator] @avh how is ride xp paid', '[operator] and the cap?']);
  assert.deepStrictEqual(printed.filter((l) => !l.startsWith('[dim]')), ['The answer.', 'The answer.']);
  const dim = printed.filter((l) => l.startsWith('[dim]'));
  assert.strictEqual(dim.length, 2);
  assert.match(dim[0], /^\[dim\] avh · 0\.0190 USD · \d+\.\ds · partial$/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')), { v: 1, current: 'avh' });
});

test('set_messages precedes every turn and carries the prepared history; the context rides as turn_context only', async () => {
  const { home, chat } = setup();
  await chat.handle('@avh how is ride xp paid');
  await chat.handle('and the cap?');
  await chat.close();
  const seen = inputs(home);
  assert.deepStrictEqual(seen.map((m) => (m.type === 'control_request' ? m.request.subtype : m.type)), ['set_messages', 'user', 'set_messages', 'user']);
  const first = seen[0].request.messages;
  assert.strictEqual(first.length, 2);
  assert.ok(first[0].content.startsWith(SEED_HEAD));
  assert.ok(first[0].content.endsWith('\nLoaded whole above: 5 of the 6 records of avh, those with an open clause first, then the newest; 1 record superseded in full is never loaded whole and is listed last in the index. Listed in the index by metadata only: 1. Neither loaded nor listed: 0. What you hold is a selection: anything not shown whole in this thread must be looked up with mcp__clodex__records before you answer about it. The newest record here is from 2026-12-13 08:30Z.\n'));
  assert.ok(!first[0].content.includes('\n=== records/avh-20261201-p7ma.md') && first[0].content.includes('\navh-20261201-p7ma 2026-12-01 '), first[0].content);
  assert.deepStrictEqual(first[1], { role: 'assistant', content: 'Card for avh received. Ready for dispatches.' });
  const second = seen[2].request.messages;
  assert.deepStrictEqual(second.slice(0, 2), first);
  assert.deepStrictEqual(second.slice(2), [
    { role: 'user', content: '[operator] @avh how is ride xp paid' },
    { role: 'assistant', content: 'The answer.\n\nclaims: 1 answered' },
  ]);
  assert.strictEqual(seen[1].turn_context, `${ROLE}${HEADER}\nThe newest record of avh is 27 hours old (recorded 2026-12-13 08:30Z).\n`);
  const [spawned] = fakeLog(home).filter((l) => l.spawn);
  assert.strictEqual(spawned.cwd, fs.realpathSync(path.join(home, 'work')));
  const sid = spawned.spawn[spawned.spawn.indexOf('--session-id') + 1];
  assert.match(sid, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepStrictEqual(spawned.spawn, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--model', 'claude-sonnet-5-6', '--effort', 'medium', '--cache-ttl', '1h', '--budget', '50',
    '--disallowedTools', 'Read,Write,Edit,Bash,Grep,Glob,WebSearch,WebFetch',
    '--system-prompt-file', path.join(__dirname, '..', 'resources', 'operator-assistant', 'core.md'), '--session-id', sid,
    '--settings', path.join(home, 'replay-settings.json')]);
  const saved = fs.readFileSync(path.join(home, 'topics', 'avh.json'), 'utf8');
  assert.ok(saved.includes('[operator] and the cap?'));
  assert.ok(!saved.includes('[Dispatch context from the host'));
  assert.strictEqual(JSON.parse(saved).messages.length, 6);
});

test('a two-scope message asks each scope once and leaves the current topic', async () => {
  const { home, chat, printed } = setup();
  await chat.handle('@owed hello');
  await chat.handle('@avh @cameras both of you?');
  await chat.close();
  assert.strictEqual(chat.current, 'owed');
  const seen = inputs(home).filter((m) => m.type === 'user');
  assert.deepStrictEqual(seen.map((m) => m.message.content), ['[operator] @owed hello', '[operator] @avh @cameras both of you?', '[operator] @avh @cameras both of you?']);
  assert.strictEqual(seen[2].turn_context, `Role this turn: project, for cameras.\n${HEADER}\nThe newest record of cameras is 9 days old (recorded 2026-12-05 12:00Z).\n\nThis message was sent to the topics cameras and avh. Answer the part that concerns cameras. The avh thread answers its own part; do not answer for it.\n\n=== Earlier in this conversation, in other threads. Not your records. Use it only to resolve what the operator refers to.\n[operator, to owed, 12:00Z] @owed hello\n[owed answered] The answer.\n`);
  assert.deepStrictEqual(printed.filter((l) => !l.startsWith('[dim]')), ['The answer.', '── avh ──', 'The answer.', '── cameras ──', 'The answer.']);
});

test('no topic, an unknown scope or four scopes each reach front through the fake clodent, words intact', async () => {
  const { home, chat, printed } = setup();
  await chat.handle('what is open?');
  await chat.handle('@nope x');
  await chat.handle('@avh @cameras @owed @avh/ride-xp x');
  await chat.close();
  const seen = inputs(home).filter((m) => m.type === 'user');
  assert.deepStrictEqual(seen.map((m) => m.message.content), ['[operator] what is open?', '[operator] @nope x', '[operator] @avh @cameras @owed @avh/ride-xp x']);
  for (const m of seen) assert.ok(m.turn_context.startsWith('Role this turn: front, for all teams.\n'));
  assert.ok(seen[0].turn_context.includes('\nProjects with records (3):\n- avh: 7 records, newest recorded 2026-12-13 08:30Z; no team\n'));
  assert.deepStrictEqual(printed.filter((l) => !l.startsWith('[dim]')), ['The answer.', 'The answer.', 'The answer.']);
  assert.strictEqual(printed.filter((l) => l.startsWith('[dim] front · ')).length, 3);
  assert.strictEqual(chat.current, null);
});

test('no source path returns the old refusal strings', () => {
  const files = ['operator-assistant-chat.js', 'operator-assistant-router.js', 'operator-assistant-service.js', 'scripts/assistant-chat.js', 'resources/operator-assistant/core.md'];
  const src = files.map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  assert.ok(src.includes('Just type. I will work out which project you mean.'), 'ENTER: the sources were read');
  for (const old of ['Start with @', 'Nothing was sent', 'Unknown topic @', 'Too many topics', 'about ten projects', 'Stay in your scope']) assert.ok(!src.includes(old), old);
});

test('a topic slug is its own thread whose head starts from its records', async () => {
  const { home, chat } = setup();
  await chat.handle('@owed/ladder what is owed');
  await chat.close();
  const [set] = inputs(home);
  const seedText = set.request.messages[0].content;
  assert.ok(seedText.startsWith('[host] Start of thread `owed/ladder`.'));
  assert.ok(seedText.includes('\nThis thread is about owed/ladder: its head starts from the 3 records whose topics name ladder; the host-selected records and mcp__clodex__records reach the whole scope owed. '));
  assert.ok(seedText.includes('=== records/owed-20261201-aaaa.md'), 'ENTER: the slug record is whole');
  assert.ok(seedText.indexOf('=== records/owed-20261201-aaaa.md') < seedText.indexOf('=== records/owed-20261204-dddd.md'));
  assert.ok(fs.existsSync(path.join(home, 'topics', 'owed~ladder.json')));
  assert.strictEqual(chat.current, 'owed/ladder');
});

const EEEE = 'id: owed-20261205-eeee\nscope: owed\nnode: murmur\nwriter: owed-lead\nrecorded_at: 2026-12-05T10:00:00Z\nkind: decision\ntopics: ladder\ntaken_by: self\n\nc1 statement: The ladder has five bands.\n';

function copiedOwed() {
  const root = mkTmpRoot('assistant-chat-records-');
  fs.cpSync(path.join(FIXTURE_ROOT, 'owed'), path.join(root, 'owed'), { recursive: true });
  return root;
}

const EEEE_LINE = 'owed-20261205-eeee 2026-12-05 decision [ladder] open';
const FRESH_HEAD = 'Records written or changed since this thread\'s head was built, by metadata only (read one whole with mcp__clodex__records):\n';

test('a new record is named by metadata in every turn_context, stays out of the saved topic file, and the seed and history stay byte for byte', async () => {
  const root = copiedOwed();
  const { home, chat } = setup({ root });
  await chat.handle('@owed one');
  await chat.handle('two');
  fs.writeFileSync(path.join(root, 'owed', 'records', 'owed-20261205-eeee.md'), EEEE);
  await chat.handle('three');
  await chat.handle('four');
  await chat.close();
  const sets = inputs(home).filter((m) => m.type === 'control_request').map((m) => m.request.messages);
  assert.ok(!sets[1][0].content.includes('owed-20261205-eeee'));
  assert.deepStrictEqual(sets[2], [...sets[1], { role: 'user', content: '[operator] two' }, { role: 'assistant', content: 'The answer.\n\nclaims: 1 answered' }]);
  const users = inputs(home).filter((m) => m.type === 'user');
  assert.deepStrictEqual(users.map((m) => m.message.content), ['[operator] @owed one', '[operator] two', '[operator] three', '[operator] four']);
  assert.strictEqual(users[1].turn_context, `${OWED}${HEADER}\nThe newest record of owed is 10 days old (recorded 2026-12-04 10:00Z).\n`);
  assert.strictEqual(users[2].turn_context, `${OWED}${HEADER}\nThe newest record of owed is 9 days old (recorded 2026-12-05 10:00Z).\n\n${FRESH_HEAD}${EEEE_LINE}\n`);
  assert.strictEqual(users[3].turn_context, `${OWED}${HEADER}\nThe newest record of owed is 9 days old (recorded 2026-12-05 10:00Z).\n\n${FRESH_HEAD}${EEEE_LINE}\n`);
  const raw = fs.readFileSync(path.join(home, 'topics', 'owed.json'), 'utf8');
  assert.ok(raw.includes('[operator] four'));
  assert.ok(!raw.includes('The ladder has five bands.'));
  const saved = JSON.parse(raw);
  assert.strictEqual(saved.rebuilt.reason, 'first');
  assert.deepStrictEqual(Object.keys(saved.meta), ['files', 'tier']);
});

test('a changed record is named again, and a cold rebuild takes the new records into the seed', async () => {
  const root = copiedOwed();
  const { home, chat, clock } = setup({ root });
  await chat.handle('@owed one');
  const file = path.join(root, 'owed', 'records', 'owed-20261201-aaaa.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Ship the ladder table.', 'Ship the ladder table soon.'));
  fs.writeFileSync(path.join(root, 'owed', 'records', 'owed-20261205-eeee.md'), EEEE);
  await chat.handle('two');
  clock.t = NOON + 3300000;
  await chat.handle('@owed three');
  await chat.close();
  const users = inputs(home).filter((m) => m.type === 'user');
  assert.strictEqual(users[1].turn_context, `${OWED}${HEADER}\nThe newest record of owed is 9 days old (recorded 2026-12-05 10:00Z).\n\n${FRESH_HEAD}owed-20261201-aaaa 2026-12-01 commitment [ladder] open\n${EEEE_LINE}\n`);
  assert.strictEqual(users[2].turn_context, `${OWED}${HEADER.replace('12:00Z', '12:55Z')}\nThe newest record of owed is 9 days old (recorded 2026-12-05 10:00Z).\n`);
  const sets = inputs(home).filter((m) => m.type === 'control_request').map((m) => m.request.messages);
  assert.ok(!sets[1][0].content.includes('=== records/owed-20261205-eeee.md'));
  assert.ok(sets[2][0].content.includes('=== records/owed-20261205-eeee.md'));
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'topics', 'owed.json'), 'utf8'));
  assert.strictEqual(saved.rebuilt.reason, 'cold');
  assert.strictEqual(Object.keys(saved.meta.files).length, 5);
});

test('a refused init kills its child and the next turn starts one fresh child', async () => {
  const listeners = process.listenerCount('exit');
  const { home, chat, printed } = setup({ fake: { tools: ['Read'] } });
  await chat.handle('@avh one');
  await chat.handle('@avh two');
  assert.deepStrictEqual(printed, ['avh: error: clodent init refused: tools ["Read"]', 'avh: error: clodent init refused: tools ["Read"]']);
  assert.strictEqual(fakeLog(home).filter((l) => l.spawn).length, 2);
  await chat.exited();
  assert.deepStrictEqual(fakeLeft(home), []);
  assert.strictEqual(process.listenerCount('exit'), listeners);
});

test('a clodent that never sends init is stopped after the init bound', async () => {
  const { home, chat, printed } = setup({ fake: { silent: true }, procOptions: { initTimeoutMs: 50 } });
  await chat.handle('@avh one');
  assert.deepStrictEqual(printed, ['avh: error: clodent sent no init within 0.05 s']);
  await chat.exited();
  assert.deepStrictEqual(fakeLeft(home), []);
});

test('a silent clodent that logged its pid is gone after the init bound', async () => {
  const { home, chat, printed } = setup({ fake: { silent: true }, procOptions: { initTimeoutMs: 500 } });
  await chat.handle('@avh one');
  assert.deepStrictEqual(printed, ['avh: error: clodent sent no init within 0.5 s']);
  const pids = fakeLog(home).filter((l) => l.spawn).map((l) => l.pid);
  assert.strictEqual(pids.length, 1);
  await chat.exited();
  assert.deepStrictEqual(pids.filter(alive), []);
});

test('commands reach the operator log', async () => {
  const { home, chat } = setup();
  await chat.handle('/cost');
  await chat.handle('@avh q');
  await chat.close();
  const log = fs.readFileSync(path.join(home, 'log', '2026-12.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(log.map((l) => [l.kind, l.name || null]), [['command', 'cost'], ['operator', null], ['answer', null]]);
});

test('a dispatch line is written before the turn and settled by the real cost', async () => {
  const { home, chat } = setup();
  await chat.handle('@avh how is ride xp paid');
  await chat.close();
  const lines = costLines(home);
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0].id, lines[1].id);
  const strip = ({ id, at, ...rest }) => rest;
  assert.deepStrictEqual(lines.map(strip), [
    { day: '2026-12-14', kind: 'dispatch', topic: 'avh', basis: 'api', reservedUsd: 0.1 },
    { day: '2026-12-14', kind: 'turn', topic: 'avh', basis: 'api', model: 'claude-sonnet-5-5', usd: 0.019038, in: 1630, cacheRead: 5210, cacheWrite: 581, out: 402, requests: 1, error: null, tag: { role: 'project', kind: 'operator', tools: 0, requests: 1 } },
  ]);
});

test('a dispatch left by a crash shows as unsettled', async () => {
  const { home, chat, printed, make } = setup({ fake: { crashOnTurn: 1 } });
  await chat.handle('@avh how is ride xp paid');
  await chat.handle('/cost');
  await chat.close();
  assert.deepStrictEqual(costLines(home).map((l) => [l.kind, l.cost || null]), [['dispatch', null], ['turn', 'unknown']]);
  const COST = 'Today 0.0000 USD (1 turn, 1 unsettled). All time 0.0000 USD (1 unsettled). Spend is tracked, not limited.';
  assert.deepStrictEqual(printed, ['avh: error: exited 3', COST]);
  const restarted = make();
  printed.length = 0;
  await restarted.handle('/cost');
  assert.deepStrictEqual(printed, [COST]);
});

test('spend is not limited: a day past any old ceiling still answers', async () => {
  const spent = { at: '2026-12-14T08:00:00.000Z', day: '2026-12-14', id: 't-old', kind: 'turn', topic: 'avh', usd: 40 };
  const { home, chat, printed } = setup();
  fs.mkdirSync(path.join(home, 'cost'), { recursive: true });
  fs.writeFileSync(path.join(home, 'cost', '2026-12.jsonl'), `${JSON.stringify(spent)}\n`);
  await chat.handle('@avh q');
  await chat.handle('/cost');
  await chat.close();
  assert.deepStrictEqual(printed.filter((l) => !l.startsWith('[dim]')), ['The answer.', 'Today 40.0190 USD (2 turns). All time 40.0190 USD. Spend is tracked, not limited.']);
});

test('a new local day restarts the process once', async () => {
  const { home, chat, clock } = setup();
  await chat.handle('@avh one');
  await chat.handle('two');
  clock.t = NOON + 24 * 3600 * 1000;
  await chat.handle('three');
  await chat.handle('four');
  await chat.close();
  assert.strictEqual(fakeLog(home).filter((l) => l.spawn).length, 2);
});

test('a clodent older than 0.11.3 is refused with the version found', () => {
  const dir = mkTmpRoot('assistant-chat-version-');
  fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ version: '0.11.2' }));
  assert.deepStrictEqual(checkClodent(FAKE, { PATH: process.env.PATH, CLODENT_HOME: dir }), { error: `clodent 0.11.2 at ${FAKE} is too old: the assistant needs 0.11.3 or newer.` });
  fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ version: '0.11.3' }));
  assert.deepStrictEqual(checkClodent(FAKE, { PATH: process.env.PATH, CLODENT_HOME: dir }), { version: '0.11.3' });
});

function sink() {
  const chunks = [];
  const w = new Writable({ write(c, _e, cb) { chunks.push(c.toString()); cb(); } });
  w.text = () => chunks.join('');
  return w;
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test('the key reaches the child and no written file or printed line', async () => {
  const base = mkTmpRoot('assistant-chat-main-');
  const home = path.join(base, 'home');
  const acct = path.join(base, 'acct');
  fs.mkdirSync(acct);
  fs.writeFileSync(path.join(acct, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  const output = sink();
  const errput = sink();
  const code = await bounded(main(['--home', home, '--account-dir', acct, '--clodent', FAKE, '--records', FIXTURE_ROOT], {
    input: Readable.from(['@avh how is ride xp paid\n', '/cost\n', '/quit\n']), output, errput, env: { PATH: process.env.PATH, HOME: '/home/op', TMPDIR: '/tmp', LANG: 'C' },
  }), 'main');
  assert.strictEqual(code, 0);
  assert.deepStrictEqual(fakeLeft(home), []);
  assert.strictEqual(errput.text(), '');
  const spawned = fakeLog(home).find((l) => l.spawn);
  assert.strictEqual(spawned.keyPresent, true);
  assert.deepStrictEqual(spawned.envKeys, ['ANTHROPIC_API_KEY', 'CLODENT_HOME', 'HOME', 'LANG', 'PATH', 'TMPDIR']);
  const files = walk(home).map((f) => path.relative(home, f)).sort();
  assert.deepStrictEqual(files, ['clodent-home/fake-log.jsonl', `cost/${localDay(new Date()).slice(0, 7)}.jsonl`, `log/${new Date().toISOString().slice(0, 7)}.jsonl`, 'log/routes.jsonl', 'replay-settings.json', 'state.json', 'topics/avh.json'].sort());
  for (const f of files) assert.ok(!fs.readFileSync(path.join(home, f), 'utf8').includes(KEY), f);
  assert.ok(output.text().includes('The answer.'));
  assert.ok(!output.text().includes(KEY));
});

function filesHolding(home, needle) {
  return walk(home).map((f) => path.relative(home, f)).filter((f) => !f.startsWith(`clodent-home${path.sep}`))
    .filter((f) => fs.readFileSync(path.join(home, f), 'utf8').includes(needle)).sort();
}

test('a key in the model reply or the operator line is redacted from every file and from the next set_messages', async () => {
  const { home, chat } = setup({ fake: { replies: [`The key is ${KEY}.\n\nclaims: 1 answered`] } });
  await chat.handle(`@avh is ${KEY} the key`);
  assert.deepStrictEqual(filesHolding(home, KEY), []);
  await chat.handle('and the cap?');
  await chat.close();
  assert.deepStrictEqual(filesHolding(home, KEY), []);
  assert.deepStrictEqual(filesHolding(home, 'The key is [key].'), [`log${path.sep}2026-12.jsonl`, `topics${path.sep}avh.json`]);
  const second = inputs(home)[2].request.messages;
  assert.deepStrictEqual(second.slice(2), [
    { role: 'user', content: '[operator] @avh is [key] the key' },
    { role: 'assistant', content: 'The key is [key].\n\nclaims: 1 answered' },
  ]);
});

test('a key already in a topic file is redacted before set_messages and before the next commit', async () => {
  const { home, chat, make } = setup();
  await chat.handle('@avh how is ride xp paid');
  await chat.close();
  const file = path.join(home, 'topics', 'avh.json');
  const topic = JSON.parse(fs.readFileSync(file, 'utf8'));
  topic.messages[topic.messages.length - 1].content = `The key is ${KEY}.`;
  fs.writeFileSync(file, JSON.stringify(topic));
  const again = make();
  await again.handle('and the cap?');
  await again.close();
  const sent = inputs(home).filter((m) => m.type === 'control_request').pop().request.messages;
  assert.deepStrictEqual(sent[sent.length - 1], { role: 'assistant', content: 'The key is [key].' });
  assert.deepStrictEqual(filesHolding(home, KEY), []);
});

test('a settings file that is not JSON is refused without quoting it', () => {
  const acct = mkTmpRoot('assistant-chat-acct-');
  fs.writeFileSync(path.join(acct, 'settings.json'), `{"env":{"ANTHROPIC_API_KEY":"${KEY}"`);
  assert.deepStrictEqual(readKey(acct), { error: `${path.join(acct, 'settings.json')} is not valid JSON` });
});

test('the fake clodent run bare exits at once and writes nothing', () => {
  const dir = mkTmpRoot('assistant-chat-bare-');
  const r = spawnSync(process.execPath, [FAKE], { cwd: dir, env: scratchNodeEnv({ PATH: process.env.PATH }), input: '', timeout: 20000, killSignal: 'SIGKILL' });
  assert.strictEqual(r.status, 0);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

const BIG_TURN = { usage: { input_tokens: 124, cache_read_input_tokens: 131502, cache_creation_input_tokens: 121526, output_tokens: 596 }, requests: 2 };
const REPLY = { role: 'assistant', content: 'The answer.\n\nclaims: 1 answered' };

test('each turn sends the previous request whole as its prefix, seed first, and a new record rides after it', async () => {
  const root = copiedOwed();
  const { home, chat, clock } = setup({ root, fake: BIG_TURN });
  for (const [i, line] of ['@owed one', 'two', 'three', 'four', 'five'].entries()) {
    clock.t = NOON + i * 60000;
    if (line === 'five') fs.writeFileSync(path.join(root, 'owed', 'records', 'owed-20261205-eeee.md'), EEEE);
    await chat.handle(line);
  }
  await chat.close();
  const sets = inputs(home).filter((m) => m.type === 'control_request').map((m) => m.request.messages);
  const users = inputs(home).filter((m) => m.type === 'user');
  assert.strictEqual(sets.length, 5);
  assert.ok(sets[0][0].content.includes('\nDerived by code from 4 records. Not authoritative: a record wins over this card.\n'));
  for (let k = 1; k < sets.length; k++) {
    assert.strictEqual(sets[k][0].content, sets[0][0].content, `seed of turn ${k + 1}`);
    assert.deepStrictEqual(sets[k], [...sets[k - 1], { role: 'user', content: users[k - 1].message.content }, REPLY], `turn ${k + 1}`);
  }
  assert.ok(!sets[4][0].content.includes('owed-20261205-eeee'));
  assert.strictEqual(users[4].turn_context, `${OWED}${HEADER.replace('12:00Z', '12:04Z')}\nThe newest record of owed is 9 days old (recorded 2026-12-05 10:00Z).\n\n${FRESH_HEAD}${EEEE_LINE}\n`);
  assert.strictEqual(users[4].message.content, `[operator] five\n\n${FEED_HEAD}\n=== records/owed-20261205-eeee.md, dated 2026-12-05 10:00Z\n${EEEE}recorded 2026-12-05 10:00Z, not checked now\n`);
});

test('a cold rebuild with no record change sends the seed byte for byte as before', async () => {
  const { home, chat, clock } = setup({ root: copiedOwed() });
  await chat.handle('@owed one');
  clock.t = NOON + 3300000;
  await chat.handle('@owed two');
  await chat.close();
  const sets = inputs(home).filter((m) => m.type === 'control_request').map((m) => m.request.messages);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'topics', 'owed.json'), 'utf8')).rebuilt.reason, 'cold');
  assert.strictEqual(sets[1][0].content, sets[0][0].content);
  assert.deepStrictEqual(sets[1][1], sets[0][1]);
});

test('a client token in the model reply is masked in the log and the thread file', async () => {
  const OPC = `opc_${'ab12'.repeat(16)}`;
  const { home, chat } = setup({ fake: { replies: [`The token is ${OPC}.\n\nclaims: 1 answered`] } });
  await chat.handle('@avh which token is it');
  await chat.close();
  assert.deepStrictEqual(filesHolding(home, OPC), []);
  assert.deepStrictEqual(filesHolding(home, 'The token is [token].'), [`log${path.sep}2026-12.jsonl`, `topics${path.sep}avh.json`]);
});

test('maskSecrets masks a token exactly as operator-clients mints it, every key given, and nothing else', () => {
  const { createOperatorClients } = require('../operator-clients.js');
  const crypto = require('node:crypto');
  const dir = mkTmpRoot('assistant-chat-opc-');
  const made = createOperatorClients({ dir, fs, crypto, now: () => 1000 }).create({ label: 'phone' });
  assert.strictEqual(made.ok, true, 'ENTER: a token was minted');
  assert.strictEqual(maskSecrets(`use ${made.token} now`, []), 'use [token] now');
  assert.strictEqual(maskSecrets(`old ${KEY} new sk-ant-NEW-456 ${made.token}`, [KEY, 'sk-ant-NEW-456']), 'old [key] new [key] [token]');
  assert.strictEqual(maskSecrets('k sk-ant-NEW-456-tail', ['sk-ant-NEW-456', 'sk-ant-NEW-456-tail']), 'k [key]');
  assert.strictEqual(maskSecrets('opc_short and plain text', null), 'opc_short and plain text');
});
