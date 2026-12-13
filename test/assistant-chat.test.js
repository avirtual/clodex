'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Writable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createChat } = require('../plugins/operator-assistant/chat.js');
const { checkClodent, readKey } = require('../plugins/operator-assistant/launch.js');
const { main } = require('../scripts/assistant-chat.js');
const { localDay } = require('../plugins/operator-assistant/ledger.js');

const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const FIXTURE_ROOT = path.join(__dirname, 'fixtures', 'assistant-records');
const NOON = Date.parse('2026-12-14T12:00:00.000Z');
const KEY = 'sk-ant-test-SECRET-123';
const HEADER = '[Dispatch context from the host, for this turn only: it will not be in your history. Now: 2026-12-14 12:00Z.]\n';
const SEED_HEAD = '[host] Start of thread `avh`. The scope card follows. It is derived from records and is never authoritative.\n\n=== cards/avh.md\n# avh\n';
const KNOWN = 'Scopes with records: avh (7), cameras (1), owed (4).';
const CHILD_ENV = { PATH: process.env.PATH, HOME: '/home/op', TMPDIR: '/tmp', LANG: 'C', ANTHROPIC_API_KEY: KEY };

function setup({ fake = {}, root = FIXTURE_ROOT, ceilingUsd, procOptions } = {}) {
  const home = mkTmpRoot('assistant-chat-');
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify(fake));
  const clock = { t: NOON };
  const printed = [];
  const make = () => {
    const c = createChat({
      home, recordsRoot: root, records, bin: FAKE, childEnv: CHILD_ENV, secret: KEY,
      ceilingUsd, procOptions, now: () => new Date(clock.t), print: (text, opts) => printed.push(opts.dim ? `[dim] ${text}` : text),
    });
    opened.push({ chat: c, home });
    return {
      handle: (line) => bounded(c.handle(line), `handle ${JSON.stringify(line)}`),
      close: () => bounded(c.close(), 'close'),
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

async function noFakeLeft(home) {
  const pids = fakeLog(home).filter((l) => l.spawn).map((l) => l.pid);
  for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise((r) => setImmediate(r));
  return pids.filter(alive);
}

afterEach(async () => {
  const homes = opened.splice(0);
  await Promise.all(homes.map(({ chat }) => bounded(chat.close(), 'close after test')));
  for (const { home } of homes) assert.deepStrictEqual(await noFakeLeft(home), [], `fake clodent still running for ${home}`);
});

function fakeLog(home) {
  const file = path.join(home, 'clodent-home', 'fake-log.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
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
  assert.match(dim[0], /^\[dim\] avh · 0\.0190 USD · \d+\.\ds · all$/);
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
  assert.ok(first[0].content.includes('\nAttached: every record of avh (6 of 6).\n\n=== records/'));
  assert.ok(first[0].content.includes('\n=== records/avh-20261201-p7ma.md\nid: avh-20261201-p7ma\n'));
  assert.deepStrictEqual(first[1], { role: 'assistant', content: 'Card for avh received. Ready for dispatches.' });
  const second = seen[2].request.messages;
  assert.deepStrictEqual(second.slice(0, 2), first);
  assert.deepStrictEqual(second.slice(2), [
    { role: 'user', content: '[operator] @avh how is ride xp paid' },
    { role: 'assistant', content: 'The answer.\n\nclaims: 1 answered' },
  ]);
  assert.strictEqual(seen[1].turn_context, `${HEADER}\n`);
  const [spawned] = fakeLog(home).filter((l) => l.spawn);
  assert.strictEqual(spawned.cwd, fs.realpathSync(path.join(home, 'work')));
  const sid = spawned.spawn[spawned.spawn.indexOf('--session-id') + 1];
  assert.match(sid, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepStrictEqual(spawned.spawn, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--model', 'claude-sonnet-5-5', '--effort', 'medium', '--cache-ttl', '1h', '--budget', '3',
    '--disallowedTools', 'Read,Write,Edit,Bash,Grep,Glob,WebSearch,WebFetch',
    '--system-prompt-file', path.join(__dirname, '..', 'plugins', 'operator-assistant', 'core.md'), '--session-id', sid,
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
  assert.strictEqual(seen[2].turn_context, `${HEADER}\nThis message was sent to the topics cameras and avh. Answer the part that concerns cameras. The avh thread answers its own part; do not answer for it.\n`);
  assert.deepStrictEqual(printed.filter((l) => !l.startsWith('[dim]')), ['The answer.', '── avh ──', 'The answer.', '── cameras ──', 'The answer.']);
});

test('an unknown scope, four scopes or no topic send nothing', async () => {
  const { home, chat, printed } = setup();
  await chat.handle('what is open?');
  await chat.handle('@nope x');
  await chat.handle('@avh @cameras @owed @avh/ride-xp x');
  await chat.close();
  assert.deepStrictEqual(printed, [
    `No current topic. ${KNOWN} Start with @<scope>.`,
    `Unknown topic @nope. ${KNOWN} Nothing was sent.`,
    'Too many topics: at most 3 topics per message. Nothing was sent.',
  ]);
  assert.deepStrictEqual(fakeLog(home), []);
  assert.strictEqual(chat.current, null);
});

test('a topic slug is its own thread holding only its records', async () => {
  const { home, chat } = setup();
  await chat.handle('@owed/ladder what is owed');
  await chat.close();
  const [set] = inputs(home);
  const seedText = set.request.messages[0].content;
  assert.ok(seedText.startsWith('[host] Start of thread `owed/ladder`.'));
  assert.ok(seedText.includes('\nThis thread holds only the records of owed whose topics name ladder (3 of 4). The scope\'s other topics exist and are not loaded in this thread: runners (1).\n'));
  assert.ok(seedText.includes('=== records/owed-20261201-aaaa.md'));
  assert.ok(!seedText.includes('=== records/owed-20261204-dddd.md'));
  assert.ok(fs.existsSync(path.join(home, 'topics', 'owed~ladder.json')));
  assert.strictEqual(chat.current, 'owed/ladder');
});

const EEEE = 'id: owed-20261205-eeee\nscope: owed\nnode: murmur\nwriter: owed-lead\nrecorded_at: 2026-12-05T10:00:00Z\nkind: decision\ntopics: ladder\ntaken_by: self\n\nc1 statement: The ladder has five bands.\n';

function copiedOwed() {
  const root = mkTmpRoot('assistant-chat-records-');
  fs.cpSync(path.join(FIXTURE_ROOT, 'owed'), path.join(root, 'owed'), { recursive: true });
  return root;
}

test('a new record arrives as a host notice pair and the seed and earlier history stay byte for byte', async () => {
  const root = copiedOwed();
  const { home, chat } = setup({ root });
  await chat.handle('@owed one');
  await chat.handle('two');
  fs.writeFileSync(path.join(root, 'owed', 'records', 'owed-20261205-eeee.md'), EEEE);
  await chat.handle('three');
  await chat.handle('four');
  await chat.close();
  const sets = inputs(home).filter((m) => m.type === 'control_request').map((m) => m.request.messages);
  assert.strictEqual(sets[1].length, 4);
  assert.ok(!sets[1][0].content.includes('owed-20261205-eeee'));
  assert.strictEqual(sets[2].length, 8);
  assert.deepStrictEqual(sets[2].slice(0, 6), [...sets[1], { role: 'user', content: '[operator] two' }, { role: 'assistant', content: 'The answer.\n\nclaims: 1 answered' }]);
  const notice = sets[2][6].content;
  assert.ok(notice.startsWith(`[host notice] 1 record was written for owed after this thread's records were loaded. It follows, then the rebuilt card, which replaces the earlier one.\n\n=== records/owed-20261205-eeee.md\n${EEEE}\n=== cards/owed.md\n`));
  assert.ok(notice.endsWith('[end of host notice]'));
  assert.deepStrictEqual(sets[2][7], { role: 'assistant', content: 'Host notice received.' });
  assert.deepStrictEqual(sets[3].slice(0, 8), sets[2]);
  const users = inputs(home).filter((m) => m.type === 'user').map((m) => m.message.content);
  assert.deepStrictEqual(users, ['[operator] @owed one', '[operator] two', '[operator] three', '[operator] four']);
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'topics', 'owed.json'), 'utf8'));
  assert.strictEqual(saved.rebuilt.reason, 'first');
  assert.strictEqual(saved.meta.files['owed-20261205-eeee.md'].length, 16);
});

test('a record whose bytes changed rebuilds the seed', async () => {
  const root = copiedOwed();
  const { home, chat } = setup({ root });
  await chat.handle('@owed one');
  const file = path.join(root, 'owed', 'records', 'owed-20261201-aaaa.md');
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8')}\n`);
  fs.writeFileSync(path.join(root, 'owed', 'records', 'owed-20261205-eeee.md'), EEEE);
  await chat.handle('two');
  await chat.close();
  const sets = inputs(home).filter((m) => m.type === 'control_request').map((m) => m.request.messages);
  assert.ok(!sets[0][0].content.includes('owed-20261205-eeee'));
  assert.ok(sets[1][0].content.includes('=== records/owed-20261205-eeee.md'));
  assert.ok(!sets[1].some((m) => m.content.startsWith('[host notice] 1 record')));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'topics', 'owed.json'), 'utf8')).rebuilt.reason, 'records');
});

test('the reservation covers writing a large seed', async () => {
  const root = mkTmpRoot('assistant-chat-big-');
  fs.mkdirSync(path.join(root, 'big', 'records'), { recursive: true });
  const clauses = [1, 2, 3, 4, 5, 6, 7, 8].map((j) => `c${j} statement: ${'x'.repeat(290)}`).join('\n');
  for (let i = 0; i < 120; i++) {
    const id = `big-20261201-b${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}a`;
    fs.writeFileSync(path.join(root, 'big', 'records', `${id}.md`),
      `id: ${id}\nscope: big\nnode: murmur\nwriter: big-lead\nrecorded_at: 2026-12-01T10:00:00Z\nkind: observation\ntopics: size\ntaken_by: self\n\n${clauses}\n`);
  }
  const { home, chat } = setup({ root });
  await chat.handle('@big how big');
  await chat.close();
  assert.deepStrictEqual(costLines(home).map((l) => [l.kind, l.usd]), [['reserve', 1.265844], ['turn', 0.019038]]);
});

test('a refused init kills its child and the next turn starts one fresh child', async () => {
  const listeners = process.listenerCount('exit');
  const { home, chat, printed } = setup({ fake: { tools: ['Read'] } });
  await chat.handle('@avh one');
  await chat.handle('two');
  assert.deepStrictEqual(printed, ['avh: error: clodent init refused: tools ["Read"]', 'avh: error: clodent init refused: tools ["Read"]']);
  assert.strictEqual(fakeLog(home).filter((l) => l.spawn).length, 2);
  assert.deepStrictEqual(await noFakeLeft(home), []);
  assert.strictEqual(process.listenerCount('exit'), listeners);
});

test('a clodent that never sends init is stopped after the init bound', async () => {
  const { home, chat, printed } = setup({ fake: { silent: true }, procOptions: { initTimeoutMs: 50 } });
  await chat.handle('@avh one');
  assert.deepStrictEqual(printed, ['avh: error: clodent sent no init within 0.05 s']);
  assert.deepStrictEqual(await noFakeLeft(home), []);
});

test('a refused turn leaves the current topic, and commands reach the operator log', async () => {
  const spent = { at: '2026-12-14T08:00:00.000Z', day: '2026-12-14', id: 't-old', kind: 'turn', topic: 'avh', usd: 0.04 };
  const { home, chat } = setup({ ceilingUsd: 0.12 });
  fs.mkdirSync(path.join(home, 'cost'), { recursive: true });
  fs.writeFileSync(path.join(home, 'cost', '2026-12.jsonl'), `${JSON.stringify(spent)}\n`);
  await chat.handle('@avh q');
  await chat.handle('/cost');
  await chat.close();
  assert.strictEqual(chat.current, null);
  const log = fs.readFileSync(path.join(home, 'log', '2026-12.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(log.map((l) => [l.kind, l.name || l.code || null]), [['operator', null], ['refused', 'day-ceiling'], ['command', 'cost']]);
});

test('a reservation is written before the turn and settled by the real cost', async () => {
  const { home, chat } = setup();
  await chat.handle('@avh how is ride xp paid');
  await chat.close();
  const lines = costLines(home);
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0].id, lines[1].id);
  const strip = ({ id, at, ...rest }) => rest;
  assert.deepStrictEqual(lines.map(strip), [
    { day: '2026-12-14', kind: 'reserve', topic: 'avh', usd: 0.1 },
    { day: '2026-12-14', kind: 'turn', topic: 'avh', model: 'claude-sonnet-5-5', usd: 0.019038, in: 1630, cacheRead: 5210, cacheWrite: 581, out: 402, requests: 1, error: null },
  ]);
});

test('a reservation left by a crash keeps counting at the reserved amount', async () => {
  const { home, chat, printed, make } = setup({ fake: { crashOnTurn: 1 } });
  await chat.handle('@avh how is ride xp paid');
  await chat.handle('/cost');
  await chat.close();
  assert.deepStrictEqual(costLines(home).map((l) => l.kind), ['reserve']);
  assert.deepStrictEqual(printed, ['avh: error: exited 3', 'Today 0.1000 USD of the 3.00 USD ceiling (1 turn, 1 unsettled reservation counted). All time 0.1000 USD.']);
  const restarted = make();
  printed.length = 0;
  await restarted.handle('/cost');
  assert.deepStrictEqual(printed, ['Today 0.1000 USD of the 3.00 USD ceiling (1 turn, 1 unsettled reservation counted). All time 0.1000 USD.']);
});

test('the day ceiling refuses a turn with the figures and starts no process', async () => {
  const spent = { at: '2026-12-14T08:00:00.000Z', day: '2026-12-14', id: 't-old', kind: 'turn', topic: 'avh', usd: 0.04 };
  const allowed = setup({ ceilingUsd: 0.14 });
  fs.mkdirSync(path.join(allowed.home, 'cost'), { recursive: true });
  fs.writeFileSync(path.join(allowed.home, 'cost', '2026-12.jsonl'), `${JSON.stringify(spent)}\n`);
  await allowed.chat.handle('@avh q');
  await allowed.chat.close();
  assert.deepStrictEqual(allowed.printed.filter((l) => !l.startsWith('[dim]')), ['The answer.']);

  const refused = setup({ ceilingUsd: 0.12 });
  fs.mkdirSync(path.join(refused.home, 'cost'), { recursive: true });
  fs.writeFileSync(path.join(refused.home, 'cost', '2026-12.jsonl'), `${JSON.stringify(spent)}\n`);
  await refused.chat.handle('@avh q');
  await refused.chat.close();
  assert.deepStrictEqual(refused.printed, ['refused: today 0.0400 USD + reserve 0.1000 USD would pass the 0.12 USD day ceiling. Raise it with --ceiling or wait for tomorrow.']);
  assert.deepStrictEqual(fakeLog(refused.home), []);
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

test('a clodent older than 0.11.0 is refused with the version found', () => {
  const dir = mkTmpRoot('assistant-chat-version-');
  fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ version: '0.10.2' }));
  assert.deepStrictEqual(checkClodent(FAKE, { PATH: process.env.PATH, CLODENT_HOME: dir }), { error: `clodent 0.10.2 at ${FAKE} is too old: the assistant needs 0.11.0 or newer.` });
  fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ version: '0.11.0' }));
  assert.deepStrictEqual(checkClodent(FAKE, { PATH: process.env.PATH, CLODENT_HOME: dir }), { version: '0.11.0' });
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
  assert.deepStrictEqual(await noFakeLeft(home), []);
  assert.strictEqual(errput.text(), '');
  const spawned = fakeLog(home).find((l) => l.spawn);
  assert.strictEqual(spawned.keyPresent, true);
  assert.deepStrictEqual(spawned.envKeys, ['ANTHROPIC_API_KEY', 'CLODENT_HOME', 'HOME', 'LANG', 'PATH', 'TMPDIR']);
  const files = walk(home).map((f) => path.relative(home, f)).sort();
  assert.deepStrictEqual(files, ['clodent-home/fake-log.jsonl', `cost/${localDay(new Date()).slice(0, 7)}.jsonl`, `log/${new Date().toISOString().slice(0, 7)}.jsonl`, 'replay-settings.json', 'state.json', 'topics/avh.json'].sort());
  for (const f of files) assert.ok(!fs.readFileSync(path.join(home, f), 'utf8').includes(KEY), f);
  assert.ok(output.text().includes('The answer.'));
  assert.ok(!output.text().includes(KEY));
});

test('a settings file that is not JSON is refused without quoting it', () => {
  const acct = mkTmpRoot('assistant-chat-acct-');
  fs.writeFileSync(path.join(acct, 'settings.json'), `{"env":{"ANTHROPIC_API_KEY":"${KEY}"`);
  assert.deepStrictEqual(readKey(acct), { error: `${path.join(acct, 'settings.json')} is not valid JSON` });
});

test('the fake clodent run bare exits at once and writes nothing', () => {
  const dir = mkTmpRoot('assistant-chat-bare-');
  const r = spawnSync(process.execPath, [FAKE], { cwd: dir, env: { PATH: process.env.PATH }, input: '', timeout: 20000 });
  assert.strictEqual(r.status, 0);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});
