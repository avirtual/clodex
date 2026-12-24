'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Writable } = require('node:stream');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { main } = require('../scripts/assistant-chat.js');
const { scratchNodeEnv } = require('./lib/node-env');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'assistant-chat.js');
const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-claude');
const BOUND_MS = 20000;
const POLL_MS = 20;

const spawned = [];
afterEach(() => { for (const c of spawned.splice(0)) c.kill('SIGKILL'); });

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

async function until(cond, what) {
  const end = Date.now() + BOUND_MS;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${what}: never held`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

function world(fake = {}) {
  const root = mkTmpRoot('acp-');
  const home = path.join(root, 'h');
  const clodexHome = path.join(root, 'c');
  const teamRoot = path.join(root, 'proj');
  fs.mkdirSync(path.join(clodexHome, 'teams', 'clodex'), { recursive: true });
  fs.mkdirSync(teamRoot);
  fs.writeFileSync(path.join(clodexHome, 'teams', 'clodex', 'team.json'), JSON.stringify({ root: teamRoot, lead: 'clodex-lead', roles: { lead: { template: 'fable-lead' } } }));
  fs.mkdirSync(path.join(root, 'rec', 'clodex', 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rec', 'clodex', 'records', 'clodex-20261201-aaaa.md'), 'id: clodex-20261201-aaaa\nscope: clodex\nnode: murmur\nwriter: clodex-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n');
  fs.mkdirSync(path.join(home, 'claude-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'claude-home', 'fake.json'), JSON.stringify(fake));
  const env = { PATH: process.env.PATH, HOME: root, CLODEX_HOME: clodexHome, CLODEX_ASSISTANT_CLAUDE: FAKE };
  const args = ['--home', home, '--records', path.join(root, 'rec'), '--tools', 'clodex', '--backend', 'plan'];
  const log = () => { try { return fs.readFileSync(path.join(home, 'claude-home', 'fake-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  return { root, home, env, args, log };
}

async function run(w, lines, args = w.args, opts = {}) {
  let out = '';
  let err = '';
  const to = (add) => new Writable({ write(c, _e, cb) { add(c.toString()); cb(); } });
  const code = await main(args, {
    input: Readable.from(lines.map((l) => `${l}\n`)), output: to((t) => { out += t; }), errput: to((t) => { err += t; }), env: w.env,
    pollTimers: { setInterval: () => ({}), clearInterval: () => {} },
    ...opts,
  });
  w.leftAtExit = left(w.home);
  await until(() => !w.log().some((l) => l.spawn && alive(l.pid)), 'every fake claude is gone');
  return { code, out, err };
}

const left = (home) => ['service.lock', 'proc.json'].filter((f) => fs.existsSync(path.join(home, f)));

test('on the plan backend an act is refused with acting off, a read passes, and /review is refused', async () => {
  const w = world({ calls: [{ tool: 'message_lead', args: { team: 'clodex', text: 'is it green?' } }, { tool: 'board', args: {} }] });
  fs.writeFileSync(path.join(w.home, 'config.json'), JSON.stringify({ enabled: false, acting: 'on', reviewEveryMin: 30 }));
  const { code, out, err } = await run(w, ['/review', '@clodex message the lead', '/quit']);
  assert.deepStrictEqual([code, err], [0, ''], out);
  const calls = w.log().filter((l) => l.call);
  assert.deepStrictEqual(calls.map((c) => [c.call.tool, c.reply.ok]), [['message_lead', false], ['board', true]]);
  assert.match(calls[0].reply.error, /acting is off/);
  assert.ok(!out.includes('would deliver to'), out);
  assert.ok(out.includes('Assistant (claude 2.1.355 on the plan) with tools for team clodex, acting off.'), out);
  assert.ok(out.includes('refused: reviews do not run on the plan backend'), out);
  assert.ok(out.includes('The answer.'), out);
  assert.deepStrictEqual(left(w.home), []);
});

test('the plan backend is refused without --home or --tools, with --board, and for any other backend name', async () => {
  const w = world();
  const need = "assistant-chat: --backend plan needs --tools <team> and --home: it does not run in the app's own home\n";
  for (const args of [['--backend', 'plan', '--tools', 'clodex'], ['--backend', 'plan', '--home', w.home], ['--backend', 'plan', '--home', w.home, '--board', '/b.json']]) {
    assert.deepStrictEqual(await run(w, [], args), { code: 1, out: '', err: need });
  }
  assert.deepStrictEqual(await run(w, [], ['--backend', 'other']), { code: 1, out: '', err: 'assistant-chat: --backend takes plan or api\n' });
  assert.deepStrictEqual(w.log(), []);
});

test('a tool list or key source the host does not allow stops the script with exit 1, one start and no turn', async () => {
  const cases = [
    [{ extraTools: ['mcp__extra__surprise'] }, 'stopped: The Assistant refused to run, because the Claude CLI started with a tool setup it does not allow (unexpected tools: mcp__extra__surprise).'],
    [{ apiKeySource: 'ANTHROPIC_API_KEY' }, 'stopped: The Assistant refused to run, because the Claude CLI would not use your Claude plan (key source: ANTHROPIC_API_KEY).'],
  ];
  for (const [fake, said] of cases) {
    const w = world(fake);
    const { code, out, err } = await run(w, ['@clodex what is on the board']);
    assert.deepStrictEqual([code, err], [1, `assistant-chat: ${said}\n`], out);
    assert.deepStrictEqual([w.log().filter((l) => l.spawn).length, w.log().filter((l) => l.in && l.in.shouldQuery !== false).length], [1, 0]);
    assert.deepStrictEqual(left(w.home), []);
  }
});

test('without --backend plan the script stays on the API account in a home whose config chose the plan', async () => {
  const w = world();
  fs.writeFileSync(path.join(w.home, 'config.json'), JSON.stringify({ v: 1, enabled: true, backend: 'plan' }));
  const acct = path.join(w.root, 'acct');
  fs.mkdirSync(acct);
  fs.writeFileSync(path.join(acct, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'made-up' } }));
  fs.mkdirSync(path.join(w.home, 'clodent-home'));
  fs.writeFileSync(path.join(w.home, 'clodent-home', 'fake.json'), JSON.stringify({ tools: require('../resources/operator-assistant/tools.json').map((r) => `mcp__clodex__${r.name}`) }));
  const { code, out } = await run(w, ['@clodex what is on the board'], [...w.args.slice(0, -2), '--account-dir', acct, '--clodent', path.join(__dirname, 'fixtures', 'assistant-fake-clodent'), '--no-router']);
  assert.strictEqual(code, 0, out);
  assert.ok(out.includes('The answer.'), out);
  assert.deepStrictEqual(w.log(), []);
});

async function signalled(fake, signal, ready) {
  const w = world(fake);
  const child = childProcess.spawn(process.execPath, [SCRIPT, ...w.args], { env: scratchNodeEnv(w.env), stdio: ['pipe', 'pipe', 'pipe'] });
  spawned.push(child);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const closed = new Promise((r) => { child.once('exit', (code, sig) => r([code, sig])); });
  await ready(w, child);
  await until(() => left(w.home).length === 2, 'the lock and the process file');
  child.kill(signal);
  assert.deepStrictEqual([await closed, left(w.home)], [[{ SIGTERM: 143, SIGHUP: 129 }[signal], null], []], out);
  await until(() => !w.log().some((l) => l.spawn && alive(l.pid)), 'every fake claude is gone');
  return w;
}

const interrupts = (w) => w.log().filter((l) => l.in && l.in.type === 'control_request').length;
const quietLines = (w) => w.log().filter((l) => l.in && l.in.shouldQuery === false).length;
const asked = (w) => w.log().filter((l) => l.in && l.in.type === 'user' && l.in.shouldQuery !== false).length;

test('a SIGTERM after the second turn, input still open, removes the lock and the process file and ends the standby', async () => {
  await signalled({}, 'SIGTERM', async (w, child) => {
    child.stdin.write('@clodex one\n');
    await until(() => quietLines(w) === 2, 'the standby after turn one');
    child.stdin.write('@clodex two\n');
    await until(() => quietLines(w) === 3, 'the standby after turn two');
  });
});

test('a SIGHUP during a turn interrupts it and cleans up the same way, although the signal comes again meanwhile', async () => {
  const ended = await signalled({ hang: true, signalAgain: 'SIGHUP' }, 'SIGHUP', async (w, child) => {
    child.stdin.write('@clodex one\n');
    await until(() => asked(w) === 1, 'the turn reached the CLI');
  });
  assert.strictEqual(interrupts(ended), 1);
});

test('a SIGTERM while the standby is still starting waits for it to end, although the signal comes again meanwhile', async () => {
  await signalled({ standbyHangs: true, onTerm: 'again' }, 'SIGTERM', async (w, child) => {
    child.stdin.write('@clodex one\n');
    await until(() => quietLines(w) === 2, 'the standby after turn one');
  });
});

test('a CLI that ignores SIGTERM is killed at the end of the exit wait', async () => {
  const w = world({ onTerm: 'ignore' });
  async function* typed() {
    yield '@clodex one\n';
    await until(() => quietLines(w) === 2, 'the standby after turn one');
    yield '/quit\n';
  }
  const { code, out, err } = await run(w, [], w.args, { input: Readable.from(typed()), exitWaitMs: 300 });
  assert.deepStrictEqual([code, err, w.leftAtExit], [0, '', []], out);
  assert.ok(out.includes('The answer.'), out);
});
