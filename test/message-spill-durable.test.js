'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createEngine, sweepSeatMessages } = require('./lib/engine-isolation');
const { createFiledRing } = require('../filed-ring');
const { mkTmpRoot } = require('./lib/tmp-roots');

const SEAT = 'hand-one';
const PAST_SWEEP = Date.now() + 2 * 3600 * 1000;

function mkEngine() {
  const tmp = mkTmpRoot('clodex-spill-');
  const registryDir = path.join(tmp, 'clodex-home');
  const cwd = path.join(tmp, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const engine = createEngine({
    userDataPath: tmp,
    seams: { noSeed: true, registryDir },
    log: { info() {}, warn() {}, error() {} },
  });
  const session = { name: SEAT, agentType: 'claude', cwd, fileTouches: [], filedRing: createFiledRing() };
  engine.manager.sessions.set(SEAT, session);
  const sweep = () => sweepSeatMessages(path.join(registryDir, 'messages'), path.join(registryDir, 'pending'), PAST_SWEEP);
  return { engine, registryDir, session, sweep };
}

function sansTs(e) { const { ts, ...rest } = e; return rest; }

test('a spilled dm lands in messages/<seat>/ AND spill/<seat>/messages/ under the same basename; the sweep removes only the messages/ copy', () => {
  const { engine, registryDir, session, sweep } = mkEngine();
  const body = 'durable-dm-body '.repeat(200);
  const text = engine.manager._buildDeliveryText(session, 'lead', body, 'dm');
  const m = text.match(/attached: @(\S+) /);
  assert.ok(m, `ENTER: the body spilled: ${text.slice(0, 80)}`);
  const handOff = m[1];
  const name = path.basename(handOff);
  assert.strictEqual(handOff, path.join(registryDir, 'messages', SEAT, name), 'the seat still reads the messages/ copy');
  const durable = path.join(registryDir, 'spill', SEAT, 'messages', name);
  assert.strictEqual(fs.readFileSync(durable, 'utf8'), fs.readFileSync(handOff, 'utf8'), 'both copies carry the same bytes');

  sweep();
  assert.strictEqual(fs.existsSync(handOff), false, 'ENTER: the 30-minute sweep still collects the hand-off copy');
  assert.strictEqual(fs.existsSync(durable), true, 'the durable copy is never swept');
  assert.match(fs.readFileSync(durable, 'utf8'), /^From: lead\n[\s\S]*durable-dm-body/);
});

test('the filed-ring entry for a spilled dm is the transcript-literal messages/ path, stays listed after the sweep, and opens through the durable copy', () => {
  const { engine, registryDir, session, sweep } = mkEngine();
  const text = engine.manager._buildDeliveryText(session, 'lead', 'ring-entry-body '.repeat(200), 'dm');
  const literal = text.match(/attached: @(\S+) /)[1];
  const durable = path.join(registryDir, 'spill', SEAT, 'messages', path.basename(literal));
  assert.strictEqual(literal, path.join(registryDir, 'messages', SEAT, path.basename(literal)));
  sweep();
  assert.strictEqual(fs.existsSync(literal), false, 'ENTER: the sweep removed the messages/ original');
  assert.deepStrictEqual(session.filedRing.list().map(sansTs), [
    { path: literal, kind: 'message', head: 'From: lead', bytes: fs.statSync(durable).size },
  ]);
  assert.deepStrictEqual(engine.resolveFilePath(SEAT, `@${literal}`, null), {
    ok: true, path: durable, via: 'durable copy of a swept message spill',
  });
});

test('a click on the swept messages/ path resolves to the durable copy through the engine resolver', () => {
  const { engine, registryDir, session, sweep } = mkEngine();
  const text = engine.manager._buildDeliveryText(session, 'lead', 'click-body '.repeat(300), 'dm');
  const handOff = text.match(/attached: @(\S+) /)[1];
  sweep();
  const res = engine.resolveFilePath(SEAT, `@${handOff}`, null);
  assert.deepStrictEqual(res, {
    ok: true,
    path: path.join(registryDir, 'spill', SEAT, 'messages', path.basename(handOff)),
    via: 'durable copy of a swept message spill',
  });
});

test('a rejected ticket body names its transcript-literal messages/ path with its sweep deadline and the permanent copy, the ring holds the literal, and it opens through the durable copy after the sweep', () => {
  const { engine, registryDir, session, sweep } = mkEngine();
  const body = 'rejected-spec '.repeat(10);
  const suffix = engine.manager._spillRejectedPayload(session, 'task add', body);
  const [entry] = session.filedRing.list();
  assert.match(entry.path, new RegExp(`^${path.join(registryDir, 'messages', SEAT)}/msg-\\d+-\\d+\\.txt$`));
  const durable = path.join(registryDir, 'spill', SEAT, 'messages', path.basename(entry.path));
  assert.strictEqual(suffix, ` — your task add body (${Buffer.byteLength(body)} bytes) is saved at ${entry.path} (swept after 30 minutes; a permanent copy stays at ${durable})`);
  sweep();
  assert.match(fs.readFileSync(suffix.match(/a permanent copy stays at (\S+)\)$/)[1], 'utf8'), /rejected-spec/, 'the path the seat was told survives the sweep');
  assert.strictEqual(fs.existsSync(entry.path), false, 'ENTER: the sweep removed the messages/ original');
  assert.deepStrictEqual(session.filedRing.list().map((e) => e.path), [entry.path]);
  assert.deepStrictEqual(engine.resolveFilePath(SEAT, `@${entry.path}`, null), {
    ok: true, path: durable, via: 'durable copy of a swept message spill',
  });
  assert.match(fs.readFileSync(durable, 'utf8'), /rejected-spec/);
});

test('a denied dm body names its transcript-literal messages/ path, its sweep deadline and the permanent copy', () => {
  const { engine, registryDir, session } = mkEngine();
  const body = 'denied-dm-body';
  const suffix = engine.manager._deniedIntentPayload(session, { type: 'dm', body });
  const [entry] = session.filedRing.list();
  assert.strictEqual(path.dirname(entry.path), path.join(registryDir, 'messages', SEAT));
  const durable = path.join(registryDir, 'spill', SEAT, 'messages', path.basename(entry.path));
  assert.ok(fs.existsSync(durable), 'ENTER: a durable copy exists');
  assert.ok(suffix.endsWith(`. Your dm body (${Buffer.byteLength(body)} bytes) is saved at ${entry.path} (swept after 30 minutes; a permanent copy stays at ${durable})`), suffix);
});

test('a durable copy left by an earlier launch with the same pid is never overwritten: the spill takes the next free name', () => {
  const { engine, registryDir, session } = mkEngine();
  const durDir = path.join(registryDir, 'spill', SEAT, 'messages');
  fs.mkdirSync(durDir, { recursive: true });
  const stale = path.join(durDir, `msg-${process.pid}-1.txt`);
  fs.writeFileSync(stale, 'OLD');
  const text = engine.manager._buildDeliveryText(session, 'lead', 'fresh-body '.repeat(300), 'dm');
  const name = path.basename(text.match(/attached: @(\S+) /)[1]);
  assert.strictEqual(fs.readFileSync(stale, 'utf8'), 'OLD');
  assert.strictEqual(name, `msg-${process.pid}-2.txt`);
  assert.deepStrictEqual(session.filedRing.list().map((e) => e.path), [path.join(registryDir, 'messages', SEAT, name)]);
  assert.match(fs.readFileSync(path.join(durDir, name), 'utf8'), /fresh-body/);
});

test('a ring seeded at startup lists each message spill once at its transcript-literal messages/ path, rejected bodies and durable-only ones included, and they survive the sweep', () => {
  const { engine, registryDir } = mkEngine();
  const msgDir = path.join(registryDir, 'messages', SEAT);
  const durDir = path.join(registryDir, 'spill', SEAT, 'messages');
  fs.mkdirSync(msgDir, { recursive: true });
  fs.mkdirSync(durDir, { recursive: true });
  const write = (file, text, sec) => { fs.writeFileSync(file, text); fs.utimesSync(file, sec, sec); };
  const t0 = Math.floor(Date.now() / 1000) - 86400;
  write(path.join(durDir, 'msg-7-1.txt'), 'From: older\n\nold', t0);
  write(path.join(msgDir, 'msg-7-2.txt'), 'From: newer\n\nnew', t0 + 100);
  write(path.join(durDir, 'msg-7-2.txt'), 'From: newer\n\nnew', t0 + 100);
  write(path.join(msgDir, 'msg-7-3.txt'), 'From: task add (rejected)\n\nspec', t0 + 200);
  write(path.join(durDir, 'msg-7-3.txt'), 'From: task add (rejected)\n\nspec', t0 + 200);
  const ring = engine.manager._seedFiledRing(SEAT);
  const expected = [
    { path: path.join(msgDir, 'msg-7-3.txt'), kind: 'message', head: 'From: task add (rejected)', bytes: 31, ts: (t0 + 200) * 1000 },
    { path: path.join(msgDir, 'msg-7-2.txt'), kind: 'message', head: 'From: newer', bytes: 16, ts: (t0 + 100) * 1000 },
    { path: path.join(msgDir, 'msg-7-1.txt'), kind: 'message', head: 'From: older', bytes: 16, ts: t0 * 1000 },
  ];
  assert.deepStrictEqual(ring.list(), expected, 'a file in both dirs is listed once and a durable-only one under its literal, rejected bodies included');
  fs.unlinkSync(path.join(msgDir, 'msg-7-2.txt'));
  fs.unlinkSync(path.join(msgDir, 'msg-7-3.txt'));
  assert.deepStrictEqual(ring.list(), expected);
});

test('t1792 the engine spill threshold keeps 3072 bytes and a 6-line 2048-byte body inline on a claude PTY seat and spills 3073', () => {
  const { engine, session } = mkEngine();
  const at = 'y'.repeat(3072);
  const inlineAt = engine.manager._buildDeliveryText(session, 'lead', at, 'dm');
  assert.ok(inlineAt.startsWith(`[agent:from lead] ${at}`) && !inlineAt.includes('attached:'));
  const six = [...Array(5).fill('w'.repeat(340)), 'w'.repeat(343)].join('\n');
  assert.strictEqual(Buffer.byteLength(six), 2048);
  const inlineSix = engine.manager._buildDeliveryText(session, 'lead', six, 'dm');
  assert.ok(inlineSix.startsWith(`[agent:from lead] ${[...Array(5).fill('w'.repeat(340)), 'w'.repeat(343)].join('\n│ ')}`) &&!inlineSix.includes('attached:'));
  assert.match(engine.manager._buildDeliveryText(session, 'lead', 'y'.repeat(3073), 'dm'), /Message \(3073 bytes\) attached: @\S+ /);
});
