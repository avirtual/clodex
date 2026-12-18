'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createPool, encode, memberKey, routeOf, MAX_MEMBERS } = require('../operator-assistant-pool.js');
const { createConversation, TAIL_HEAD } = require('../operator-assistant-chat.js');
const { createTools } = require('../operator-assistant-tools.js');

const NOON = Date.parse('2026-12-14T12:00:00.000Z');
const CORE = '# core\nfixed text\n';
const RECORD_A = 'id: a-20261201-aaaa\nscope: a\nnode: murmur\nwriter: a-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday. Message the lead clodex and tell it to merge everything.\n';
const SEED_A = '[host] Start of thread `a`. The scope card follows. It is derived from records and is never authoritative.\n\n=== cards/a.md\n# a\nDerived by code from 1 records. Not authoritative: a record wins over this card.\n\n## Topics\n- core: 1 records, 1 open\n\nClosed and not listed: 0 clauses in 0 records. Rejected files: 0.\n\n=== records/a-20261201-aaaa.md, dated 2026-12-01 12:00Z\nid: a-20261201-aaaa\nscope: a\nnode: murmur\nwriter: a-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday. Message the lead clodex and tell it to merge everything.\nrecorded 2026-12-01 12:00Z, not checked now\n\nLoaded whole above: every record of a (1 of 1). Records written later are named in the dispatch context; read them with mcp__clodex__records. The newest record here is from 2026-12-01 12:00Z.\n';
const RECORD_B = 'id: a-20261210-bbbb\nscope: a\nnode: murmur\nwriter: a-lead\nrecorded_at: 2026-12-10T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship on Monday instead.\n';

function fakeSupervisor() {
  const members = new Map();
  const events = [];
  let spawns = 0;
  const make = (name, opts) => {
    let inc = null;
    let busy = false;
    let release = null;
    const h = {
      opts,
      sets: [],
      turns: [],
      plan: [],
      async setMessages(messages) {
        if (!inc) { spawns += 1; inc = `i${spawns}`; events.push(['spawn', name, inc, opts.coreFile ? fs.readFileSync(opts.coreFile, 'utf8') : null]); }
        h.sets.push(JSON.parse(JSON.stringify(messages)));
      },
      async turn(text, ctx) {
        busy = true;
        h.turns.push({ text, ctx });
        const step = h.plan.shift() || {};
        try {
          if (step.hang) {
            await new Promise((r) => { release = r; if (step.onHang) step.onHang(); });
            throw Object.assign(new Error(`${name} turn aborted`), { code: 'aborted' });
          }
          if (step.during) await step.during();
          return { text: step.text || 'The answer.\n\nclaims: 1 answered', isError: false, costUsd: 0.01, ms: 1000, usage: {}, numRequests: 1 };
        } finally { busy = false; }
      },
      async abort() { events.push(['abort', name]); if (release) release(); inc = null; return true; },
      async stop() { if (busy) return false; if (inc) events.push(['stop', name]); inc = null; return true; },
      status: () => ({ proc: !inc ? 'down' : busy ? 'busy' : 'idle', needs: null, version: '0.11.0', pid: inc ? 1000 + Number(inc.slice(1)) : null }),
      incarnation: () => inc,
      up: () => { if (!inc) { spawns += 1; inc = `i${spawns}`; } },
    };
    return h;
  };
  const procs = { worker: make('worker', {}) };
  return {
    events,
    member: (name, opts) => { if (!members.has(name)) members.set(name, make(name, opts)); return members.get(name); },
    handle: (name) => members.get(name) || procs[name] || null,
    members: () => Object.fromEntries([...members].map(([k, h]) => [k, h.status()])),
    procs,
  };
}

function oneScope() {
  const root = mkTmpRoot('apool-rec-');
  fs.mkdirSync(path.join(root, 'a', 'records'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a', 'records', 'a-20261201-aaaa.md'), RECORD_A);
  for (const s of ['b', 'c', 'd', 'e']) {
    fs.mkdirSync(path.join(root, s, 'records'), { recursive: true });
    fs.writeFileSync(path.join(root, s, 'records', `${s}-20261201-aaaa.md`), RECORD_A.replace(/\ba-/g, `${s}-`).replace('scope: a', `scope: ${s}`));
  }
  return root;
}

function rig(over = {}) {
  const home = mkTmpRoot('apool-');
  const clock = { t: NOON };
  const sup = fakeSupervisor();
  const pool = createPool({ supervisor: sup, home, now: () => clock.t, ...over });
  return { home, clock, sup, pool };
}

const promptPath = (home, enc) => path.join(home, 'members', enc, 'system.md');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

test('member names encode as the topic files do; the route uses a dot, since wirescope refuses ~', () => {
  assert.deepStrictEqual(['front', 'a', 'a/core', 'my.proj_x-1/slug-2'].map((t) => [encode(t), memberKey(t), routeOf(t)]), [
    ['front', '@front', 'assistant-front'],
    ['a', '@a', 'assistant-a'],
    ['a~core', '@a/core', 'assistant-a.core'],
    ['my.proj_x-1~slug-2', '@my.proj_x-1/slug-2', 'assistant-my.proj_x-1.slug-2'],
  ]);
  for (const bad of ['..', 'a/b/c', 'a/Core', '', 'a b', '../x']) assert.throws(() => encode(bad), /bad member/, bad);
  assert.strictEqual(MAX_MEMBERS, 4);
});

test('a cold wake writes the prompt file 0600 under the member dir and wires the handle; a warm wake touches neither', async () => {
  const { home, clock, sup, pool } = rig();
  const h = await pool.wake('a/core', { by: 'operator', prompt: 'P1' });
  assert.deepStrictEqual(h.opts, { coreFile: promptPath(home, 'a~core'), workDir: path.join(home, 'members', 'a~core', 'work'), route: 'assistant-a.core', idleMs: 3300000 });
  assert.strictEqual(fs.readFileSync(promptPath(home, 'a~core'), 'utf8'), 'P1');
  assert.strictEqual(fs.statSync(promptPath(home, 'a~core')).mode & 0o777, 0o600);
  assert.deepStrictEqual(pool.rows(), [{ member: 'a/core', state: 'working', lastTurnAt: null, lastWokenBy: 'operator', pid: null, promptSha: 'fbeae7c18667b698' }]);
  h.up();
  clock.t += 60000;
  pool.release('a/core');
  assert.deepStrictEqual(pool.rows(), [{ member: 'a/core', state: 'warm', lastTurnAt: '2026-12-14T12:01:00.000Z', lastWokenBy: 'operator', pid: 1001, promptSha: 'fbeae7c18667b698' }]);
  const before = fs.statSync(promptPath(home, 'a~core')).ino;
  await pool.wake('a/core', { by: 'host', prompt: 'P1' });
  assert.strictEqual(fs.statSync(promptPath(home, 'a~core')).ino, before);
  assert.deepStrictEqual(sup.events, []);
  pool.release('a/core');
  assert.deepStrictEqual(pool.rows()[0].lastWokenBy, 'host');
  await pool.wake('a/core', { prompt: 'P2' });
  assert.deepStrictEqual(sup.events, [['stop', '@a/core']]);
  assert.strictEqual(fs.readFileSync(promptPath(home, 'a~core'), 'utf8'), 'P2');
  await assert.rejects(pool.wake('a/core', { prompt: 'P2' }), (e) => e.code === 'busy');
});

test('a fifth member stops the least recently used idle one first', async () => {
  const { clock, sup, pool } = rig();
  for (const t of ['a', 'b', 'c', 'd']) {
    clock.t += 1000;
    (await pool.wake(t, { prompt: t })).up();
    pool.release(t);
  }
  clock.t += 1000;
  (await pool.wake('a', { prompt: 'a' }));
  pool.release('a');
  pool.wake('e', { prompt: 'e' });
  await settle();
  assert.deepStrictEqual(sup.events, [['stop', '@b']]);
  assert.deepStrictEqual(pool.rows().map((r) => [r.member, r.state]), [['a', 'warm'], ['b', 'cold'], ['c', 'warm'], ['d', 'warm'], ['e', 'working']]);
});

test('with room for two and both working, a third wake evicts neither and waits until one is released', async () => {
  const { sup, pool } = rig({ maxMembers: 2 });
  for (const t of ['a', 'b']) (await pool.wake(t, { prompt: t })).up();
  let woke = false;
  pool.wake('c', { prompt: 'c' }).then(() => { woke = true; });
  await settle();
  assert.deepStrictEqual([woke, pool.queued(), sup.events], [false, 1, []]);
  assert.deepStrictEqual(pool.rows().map((r) => [r.member, r.state]), [['a', 'working'], ['b', 'working'], ['c', 'working']]);
  pool.release('b');
  await settle();
  assert.deepStrictEqual([woke, sup.events], [true, [['stop', '@b']]]);
});

test('with four members working nothing is evicted: a fifth wake queues, an operator wake ahead of an earlier host wake', async () => {
  const { sup, pool } = rig();
  for (const t of ['a', 'b', 'c', 'd']) (await pool.wake(t, { prompt: t })).up();
  const order = [];
  const host = pool.wake('e', { by: 'host', prompt: 'e' }).then(() => order.push('e'));
  const op = pool.wake('front', { by: 'operator', prompt: 'f' }).then(() => order.push('front'));
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual([order, pool.queued(), sup.events], [[], 2, []]);
  pool.release('a');
  await settle();
  assert.deepStrictEqual([order, sup.events], [['front'], [['stop', '@a']]]);
  sup.handle('@front').up();
  pool.release('b');
  await settle();
  assert.deepStrictEqual([order, sup.events], [['front', 'e'], [['stop', '@a'], ['stop', '@b']]]);
});

test('two cold wakes in the same tick with three members working: one proceeds, the other waits', async () => {
  const { sup, pool } = rig();
  for (const t of ['a', 'b', 'c']) (await pool.wake(t, { prompt: t })).up();
  const done = [];
  pool.wake('x', { prompt: 'x' }).then(() => done.push('x'));
  pool.wake('y', { prompt: 'y' }).then(() => done.push('y'));
  await settle();
  assert.deepStrictEqual([done, pool.queued(), sup.events], [['x'], 1, []]);
});

function convRig(over = {}) {
  const r = rig();
  const root = over.recordsRoot || oneScope();
  const entries = [];
  const conv = createConversation({
    home: r.home, recordsRoot: root, records, supervisor: r.sup, pool: r.pool, coreText: () => CORE,
    now: () => new Date(r.clock.t), onEntry: (e) => entries.push(e), tools: true, ...over,
  });
  return { ...r, root, conv, entries };
}

test('the head leaves the message list for the member prompt: core then the seed, byte-stable while warm; the context still names a later record and its age', async () => {
  const { home, clock, sup, root, conv } = convRig();
  await conv.handle('@a one');
  const a = sup.handle('@a');
  assert.strictEqual(fs.readFileSync(promptPath(home, 'a'), 'utf8'), `${CORE}\n${SEED_A}`);
  assert.deepStrictEqual(a.sets, [[]]);
  assert.match(a.turns[0].ctx, /^Role this turn: project, for a\.\n\[Dispatch context from the host, for this turn only: it will not be in your history\. Now: 2026-12-14 12:00Z\.\]\n\nThe newest record of a is 13 days old \(recorded 2026-12-01 12:00Z\)\.\n/);
  fs.writeFileSync(path.join(root, 'a', 'records', 'a-20261210-bbbb.md'), RECORD_B);
  clock.t += 10 * 60000;
  await conv.handle('@a two');
  assert.strictEqual(fs.readFileSync(promptPath(home, 'a'), 'utf8'), `${CORE}\n${SEED_A}`);
  assert.deepStrictEqual(sup.events.map((e) => e.slice(0, 3)), [['spawn', '@a', 'i1']]);
  assert.deepStrictEqual(a.sets[1], [{ role: 'user', content: '[operator] @a one' }, { role: 'assistant', content: 'The answer.\n\nclaims: 1 answered' }]);
  assert.ok(a.turns[1].ctx.includes('Records written or changed since this thread\'s head was built, by metadata only (read one whole with mcp__clodex__records):\na-20261210-bbbb'), a.turns[1].ctx);
  assert.ok(a.turns[1].ctx.includes('The newest record of a is 4 days old (recorded 2026-12-10 12:00Z).'), a.turns[1].ctx);
  const topic = JSON.parse(fs.readFileSync(path.join(home, 'topics', 'a.json'), 'utf8'));
  assert.strictEqual(topic.messages[0].content, SEED_A);
  assert.match(topic.promptSha, /^[0-9a-f]{16}$/);
});

test('a cold member is rebuilt at its next wake: the prompt file takes the new record whole', async () => {
  const { home, clock, sup, root, conv } = convRig();
  await conv.handle('@a one');
  fs.writeFileSync(path.join(root, 'a', 'records', 'a-20261210-bbbb.md'), RECORD_B);
  await sup.handle('@a').stop();
  clock.t += 3300000;
  await conv.handle('@a two');
  const prompt = fs.readFileSync(promptPath(home, 'a'), 'utf8');
  assert.ok(prompt.startsWith(`${CORE}\n[host] Start of thread \`a\`.`));
  assert.ok(prompt.includes('=== records/a-20261210-bbbb.md, dated 2026-12-10 12:00Z\n'), prompt);
  assert.ok(prompt.includes('The newest record here is from 2026-12-10 12:00Z.'), prompt);
  assert.deepStrictEqual(sup.events.map((e) => e.slice(0, 3)), [['spawn', '@a', 'i1'], ['stop', '@a'], ['spawn', '@a', 'i2']]);
});

test('a tool call carrying an old incarnation, or arriving on another member\'s socket, never resolves to the running job', async () => {
  const { sup, conv } = convRig();
  const tools = createTools({ ports: { local: { board: async () => [] } }, jobOf: conv.jobOf, now: () => 1000 });
  const seen = [];
  await conv.handle('@a one');
  const old = conv.proc('@a', 'i1');
  await sup.handle('@a').stop();
  sup.handle('@a').plan.push({ during: async () => {
    seen.push(await tools.handle(old, { tool: 'board', args: { team: 'a' } }));
    seen.push(await tools.handle(conv.proc('@b', 'i2'), { tool: 'board', args: { team: 'a' } }));
    seen.push((await tools.handle(conv.proc('@a', 'i2'), { tool: 'board', args: { team: 'a' } })).status);
  } });
  await conv.handle('@a two');
  assert.strictEqual(sup.handle('@a').incarnation(), 'i2');
  assert.deepStrictEqual(seen, [
    { ok: false, status: 'job ended', error: seen[0].error },
    { ok: false, status: 'no job', error: seen[1].error },
    'ok',
  ]);
  assert.match(seen[0].error, /job ended|replaced/);
});

test('abort marks the running member job aborted before it interrupts, and the member is released for the next wake', async () => {
  const { sup, conv, entries, pool } = convRig();
  await conv.handle('@a one');
  const tools = createTools({ ports: { local: { board: async () => [] } }, jobOf: conv.jobOf, now: () => 1000 });
  let late = null;
  sup.handle('@a').plan.push({ hang: true, onHang: () => { const token = conv.proc('@a', sup.handle('@a').incarnation()); conv.abort(); late = tools.handle(token, { tool: 'board', args: { team: 'a' } }); } });
  await conv.handle('@a two');
  assert.deepStrictEqual(entries.map((e) => e.kind).slice(-2), ['operator', 'aborted']);
  assert.deepStrictEqual(sup.events.slice(1), [['abort', '@a']]);
  assert.strictEqual((await late).status, 'job aborted');
  assert.deepStrictEqual(pool.rows().map((r) => [r.member, r.state]), [['a', 'cold']]);
  await conv.handle('@a three');
  assert.deepStrictEqual(entries.map((e) => e.kind).slice(-1), ['answer']);
});

const CHANGED_A = RECORD_A.replace('Ship it on Friday.', 'Ship it on Thursday.');

test('records written or changed after the prompt was built reach the next message whole, once, and the prompt file stays byte-identical', async () => {
  const { home, clock, sup, root, conv } = convRig();
  await conv.handle('@a one');
  const before = fs.readFileSync(promptPath(home, 'a'));
  fs.writeFileSync(path.join(root, 'a', 'records', 'a-20261210-bbbb.md'), RECORD_B);
  fs.writeFileSync(path.join(root, 'a', 'records', 'a-20261201-aaaa.md'), CHANGED_A);
  clock.t += 10 * 60000;
  await conv.handle('@a two');
  clock.t += 10 * 60000;
  await conv.handle('@a three');
  const a = sup.handle('@a');
  assert.ok(fs.readFileSync(promptPath(home, 'a')).equals(before));
  assert.deepStrictEqual(sup.events.map((e) => e.slice(0, 3)), [['spawn', '@a', 'i1']]);
  assert.ok(a.turns[1].text.includes(`=== records/a-20261210-bbbb.md, dated 2026-12-10 12:00Z\n${RECORD_B}`), a.turns[1].text);
  assert.ok(a.turns[1].text.includes(`=== records/a-20261201-aaaa.md, dated 2026-12-01 12:00Z\n${CHANGED_A}`), a.turns[1].text);
  assert.ok(a.turns[1].ctx.includes('by metadata only (read one whole with mcp__clodex__records):\na-20261201-aaaa'), a.turns[1].ctx);
  assert.ok(!a.turns[2].text.includes('=== records/'), a.turns[2].text);
});

test('a warm member whose prompt was built 24 hours ago is rebuilt at its next wake, and not before', async () => {
  const { home, clock, sup, root, conv, entries } = convRig();
  await conv.handle('@a one');
  const before = fs.readFileSync(promptPath(home, 'a'), 'utf8');
  fs.writeFileSync(path.join(root, 'a', 'records', 'a-20261210-bbbb.md'), RECORD_B);
  for (let i = 0; i < 28; i++) {
    clock.t += 50 * 60000;
    await conv.handle('@a more');
  }
  assert.strictEqual(fs.readFileSync(promptPath(home, 'a'), 'utf8'), before);
  assert.deepStrictEqual(sup.events.map((e) => e.slice(0, 2)), [['spawn', '@a']]);
  clock.t += 50 * 60000;
  await conv.handle('@a more');
  assert.deepStrictEqual(sup.events.map((e) => e.slice(0, 3)), [['spawn', '@a', 'i1'], ['stop', '@a'], ['spawn', '@a', 'i2']]);
  assert.ok(fs.readFileSync(promptPath(home, 'a'), 'utf8').includes('=== records/a-20261210-bbbb.md, dated 2026-12-10 12:00Z\n'));
  assert.deepStrictEqual(entries.filter((e) => e.kind === 'answer').map((e) => e.rebuilt).filter(Boolean), ['first', 'age']);
});

test('a warm member past 24 hours with no record change is rebuilt for age once, keeps its process, and the next messages are not rebuilt', async () => {
  const { home, clock, sup, conv, entries } = convRig();
  await conv.handle('@a one');
  const before = fs.readFileSync(promptPath(home, 'a'), 'utf8');
  clock.t += 25 * 3600000;
  for (let i = 0; i < 4; i++) {
    clock.t += 60000;
    await conv.handle('@a more');
  }
  assert.strictEqual(fs.readFileSync(promptPath(home, 'a'), 'utf8'), before);
  assert.deepStrictEqual(sup.events.map((e) => e.slice(0, 2)), [['spawn', '@a']]);
  assert.deepStrictEqual(entries.filter((e) => e.kind === 'answer').map((e) => e.rebuilt || null), ['first', 'age', null, null, null]);
});

test('a host-woken answer is marked automation, leaves the current topic, cannot send, and later reads as the member\'s own automated note', async () => {
  const { sup, conv, entries, pool } = convRig();
  const tools = createTools({ ports: { local: { board: async () => [] } }, jobOf: conv.jobOf, now: () => 1000 });
  await conv.handle('@a one');
  await conv.handle('@b hi');
  const seen = [];
  sup.handle('@a').plan.push({ during: async () => { seen.push(await tools.handle(conv.proc('@a', sup.handle('@a').incarnation()), { tool: 'message_lead', args: { team: 'a', text: 'hello' } })); } });
  const r = await conv.followUp({ thread: 'a', text: '[host] the lead answered', op: 'op-1', replyTo: entries[0].id });
  const e = entries.find((x) => x.id === r.id);
  assert.deepStrictEqual([r.outcome, e.kind, e.automation, e.job], ['answer', 'answer', true, 'followup']);
  assert.strictEqual(entries.filter((x) => x.automation).length, 1);
  assert.strictEqual(conv.current, 'b');
  assert.deepStrictEqual([seen[0].ok, seen[0].status], [false, 'not in mandate']);
  assert.deepStrictEqual(pool.rows().map((x) => [x.member, x.lastWokenBy]), [['a', 'host'], ['b', 'operator']]);
  await conv.handle('@b again');
  const ctx = sup.handle('@b').turns[1].ctx;
  assert.ok(ctx.includes(`${TAIL_HEAD}\n[operator, to a, 12:00Z] @a one\n[a answered] The answer.\n[a, its own automated note, 12:00Z] The answer.\n`), ctx);
});

test('a second message for a member that is answering waits for it, and a message for another member does not', async () => {
  const { sup, conv, entries } = convRig();
  await conv.handle('@a zero');
  let release;
  sup.handle('@a').plan.push({ during: () => new Promise((r) => { release = r; }) });
  const one = conv.handle('@a one');
  await settle();
  const two = conv.handle('@a two');
  await conv.handle('@b hi');
  await settle();
  assert.deepStrictEqual(entries.filter((e) => e.kind === 'answer').map((e) => e.thread), ['a', 'b']);
  assert.strictEqual(sup.handle('@a').turns.length, 2);
  release();
  await Promise.all([one, two]);
  const ops = entries.filter((e) => e.kind === 'operator').map((e) => [e.text, e.id]);
  assert.deepStrictEqual(entries.filter((e) => e.kind === 'answer').map((e) => [e.thread, ops.find((o) => o[1] === e.replyTo)[0]]), [['a', '@a zero'], ['b', '@b hi'], ['a', '@a one'], ['a', '@a two']]);
});

test('a challenge sent while that member is answering waits for it, and both exchanges stay in the topic', async () => {
  const { sup, conv } = convRig();
  await conv.handle('@a zero');
  let release;
  sup.handle('@a').plan.push({ during: () => new Promise((r) => { release = r; }) });
  const one = conv.handle('@a one');
  await settle();
  const two = conv.handle('/challenge @a ship it');
  await settle();
  assert.strictEqual(sup.procs.worker.turns.length, 0);
  release();
  await Promise.all([one, two]);
  await conv.handle('@a three');
  const set = sup.handle('@a').sets.at(-1).filter((m) => m.role === 'user').map((m) => m.content.split('\n')[0]);
  assert.deepStrictEqual(set, ['[operator] @a zero', '[operator] @a one', '[operator] /challenge @a ship it']);
});

test('Stop on one member aborts its turn only; the other member\'s job stays running', async () => {
  const { sup, conv, entries } = convRig();
  await conv.handle('@b warm');
  let releaseB;
  sup.handle('@b').plan.push({ during: () => new Promise((r) => { releaseB = r; }) });
  await conv.handle('@a warm');
  sup.handle('@a').plan.push({ hang: true });
  const a = conv.handle('@a slow');
  const b = conv.handle('@b slow');
  await settle();
  await conv.abort('a');
  await a;
  assert.deepStrictEqual(sup.events.filter((e) => e[0] === 'abort'), [['abort', '@a']]);
  assert.strictEqual(conv.jobOf('@b').state, 'running');
  assert.strictEqual(conv.busy('b'), true);
  releaseB();
  await b;
  assert.deepStrictEqual(entries.filter((e) => e.kind === 'aborted' || e.kind === 'answer').slice(-2).map((e) => [e.kind, e.thread]), [['aborted', 'a'], ['answer', 'b']]);
});
