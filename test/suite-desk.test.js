'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createSuiteDesk, SESSION_RE } = require('../suite-desk');

const SESSION = 'session-aaaa1111';
const OTHER = 'session-bbbb2222';

function fakeClock(start = 1000) {
  let t = start;
  const armed = new Set();
  return {
    now: () => t,
    timers: {
      setTimeout(fn, ms) { const h = { at: t + ms, fn }; armed.add(h); return h; },
      clearTimeout(h) { armed.delete(h); },
    },
    advance(ms) {
      t += ms;
      for (const h of [...armed]) if (h.at <= t) { armed.delete(h); h.fn(); }
    },
    armed: () => armed.size,
  };
}

function mkDesk(opts = {}) {
  const clock = fakeClock();
  const rung = [];
  const desk = createSuiteDesk({ now: clock.now, timers: clock.timers, notify: (o) => rung.push(o), ...opts });
  return { desk, clock, rung };
}

function settled(p) {
  let out = null;
  p.then((v) => { out = v; });
  return () => out;
}

const tick = () => new Promise((r) => setImmediate(r));

test('an origin that never claimed is not attached: a call answers 503 at once and queues nothing', async () => {
  const { desk, rung } = mkDesk();
  const r = await desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 5000);
  assert.deepStrictEqual(r, { status: 503, body: null, error: 'runner laptop is not attached' });
  assert.deepStrictEqual(rung, []);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 0, bytes: 0 });
});

test('attach, call, claim, reply: the caller gets the literal answer', async () => {
  const { desk, rung } = mkDesk();
  assert.deepStrictEqual(desk.claim('laptop', SESSION), { status: 200, calls: [] });
  assert.strictEqual(desk.attached('laptop'), true);
  const p = desk.conn('laptop').suiteAsk('POST', '/api/suite/jobs', { id: 'job1', treeHash: 'abc' }, 30000);
  assert.deepStrictEqual(rung, ['laptop']);
  const got = desk.claim('laptop', SESSION);
  assert.strictEqual(got.status, 200);
  assert.strictEqual(got.calls.length, 1);
  const [call] = got.calls;
  assert.match(call.id, /^[0-9a-f]{16}$/);
  assert.match(call.claim, /^[0-9a-f]{32}$/);
  assert.deepStrictEqual({ ...call, id: null, claim: null }, {
    id: null, claim: null, ttlMs: 30000, method: 'POST', path: '/api/suite/jobs',
    headers: {}, body: { id: 'job1', treeHash: 'abc' }, blob: null,
  });
  assert.deepStrictEqual(desk.reply(call.id, call.claim, { status: 200, body: { ok: true, id: 'job1', state: 'awaiting-pack', have: 0 } }), { status: 200 });
  assert.deepStrictEqual(await p, { status: 200, body: { ok: true, id: 'job1', state: 'awaiting-pack', have: 0 }, error: null });
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 0, bytes: 0 });
});

test('a timeout is floored at 20 s; expiry resolves status 0 and the late reply is 410', async () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  const p = desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 1000);
  const out = settled(p);
  const [call] = desk.claim('laptop', SESSION).calls;
  assert.strictEqual(call.ttlMs, 20000);
  clock.advance(19999);
  await tick();
  assert.strictEqual(out(), null, 'ENTER: still pending one ms before the floor');
  clock.advance(1);
  await tick();
  assert.deepStrictEqual(out(), { status: 0, body: null, error: 'runner did not answer in time' });
  assert.deepStrictEqual(desk.reply(call.id, call.claim, { status: 200, body: { ok: true } }), { status: 410, error: 'call expired' });
  assert.deepStrictEqual(desk.blob(call.id, call.claim), { status: 410, error: 'call expired' });
  assert.deepStrictEqual(desk.reply('0123456789abcdef', call.claim, { status: 200, body: {} }), { status: 404, error: 'unknown call' });
});

test('a second claim returns no calls once the first took them', () => {
  const { desk } = mkDesk();
  desk.claim('laptop', SESSION);
  desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 30000);
  const first = desk.claim('laptop', SESSION);
  assert.strictEqual(first.calls.length, 1, 'ENTER: the first claim returned the call');
  assert.strictEqual(first.calls[0].path, '/api/suite/info');
  assert.deepStrictEqual(desk.claim('laptop', SESSION), { status: 200, calls: [] });
});

test('blob and reply with the wrong claim token are 409 and leave the call live', async () => {
  const { desk } = mkDesk();
  desk.claim('laptop', SESSION);
  const buf = Buffer.from('pack-bytes-0123');
  const p = desk.conn('laptop').suitePut('/api/suite/jobs/job1/pack', buf, { 'Content-Range': 'bytes 0-14/*' }, 30000);
  const [call] = desk.claim('laptop', SESSION).calls;
  assert.deepStrictEqual(call.headers, { 'content-range': 'bytes 0-14/*' });
  assert.deepStrictEqual(call.blob, { bytes: 15 });
  const wrong = 'f'.repeat(32);
  assert.deepStrictEqual(desk.blob(call.id, wrong), { status: 409, error: 'wrong claim token' });
  assert.deepStrictEqual(desk.reply(call.id, wrong, { status: 200, body: { ok: true } }), { status: 409, error: 'wrong claim token' });
  const got = desk.blob(call.id, call.claim);
  assert.strictEqual(got.status, 200);
  assert.ok(got.bytes.equals(buf));
  desk.reply(call.id, call.claim, { status: 200, body: { ok: true, size: 15 } });
  assert.deepStrictEqual(await p, { status: 200, body: { ok: true, size: 15 }, error: null });
});

test('the 33rd unsettled call for one origin is 429, claimed calls count, a reply frees a slot', async () => {
  const { desk } = mkDesk();
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  for (let i = 0; i < 32; i++) c.suiteAsk('GET', `/api/suite/jobs?ids=j${i}`, null, 30000);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 32, bytes: 0 });
  assert.deepStrictEqual(await c.suiteAsk('GET', '/api/suite/info', null, 30000), { status: 429, body: null, error: 'suite desk is full' });
  const { calls } = desk.claim('laptop', SESSION);
  assert.strictEqual(calls.length, 32);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 32, bytes: 0 });
  const afterClaim = settled(c.suiteAsk('GET', '/api/suite/info', null, 30000));
  await tick();
  assert.deepStrictEqual(afterClaim(), { status: 429, body: null, error: 'suite desk is full' });
  desk.reply(calls[0].id, calls[0].claim, { status: 200, body: { ok: true } });
  const more = settled(c.suiteAsk('GET', '/api/suite/info', null, 30000));
  await tick();
  assert.strictEqual(more(), null, 'queued, not refused');
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 32, bytes: 0 });
});

test('the total cap spans origins', async () => {
  const { desk } = mkDesk({ limits: { total: 3 } });
  desk.claim('a', SESSION);
  desk.claim('b', OTHER);
  desk.conn('a').suiteAsk('GET', '/api/suite/info', null, 30000);
  desk.conn('a').suiteAsk('GET', '/api/suite/info', null, 30000);
  desk.conn('b').suiteAsk('GET', '/api/suite/info', null, 30000);
  assert.deepStrictEqual(await desk.conn('b').suiteAsk('GET', '/api/suite/info', null, 30000), { status: 429, body: null, error: 'suite desk is full' });
});

test('retained blob bytes are capped per origin and read zero after reply and after expiry', async () => {
  const { desk, clock } = mkDesk({ limits: { blobBytes: 10 } });
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  const p1 = c.suitePut('/api/suite/jobs/j/pack', Buffer.alloc(6), {}, 30000);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 1, bytes: 6 });
  assert.deepStrictEqual(await c.suitePut('/api/suite/jobs/j/pack', Buffer.alloc(5), {}, 30000),
    { status: 429, body: null, error: 'suite desk holds too many bytes for this runner' });
  const [call] = desk.claim('laptop', SESSION).calls;
  desk.reply(call.id, call.claim, { status: 200, body: { ok: true, size: 6 } });
  await p1;
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 0, bytes: 0 });
  const p2 = settled(c.suitePut('/api/suite/jobs/j/pack', Buffer.alloc(10), {}, 30000));
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 1, bytes: 10 });
  clock.advance(30000);
  await tick();
  assert.strictEqual(p2().status, 0);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 0, bytes: 0 });
  assert.strictEqual(clock.armed(), 0);
});

test('oversize bodies are refused before queueing', async () => {
  const { desk } = mkDesk();
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  const big = await c.suiteAsk('POST', '/api/suite/jobs', { pad: 'x'.repeat(256 * 1024) }, 30000);
  assert.strictEqual(big.status, 413);
  const chunk = await c.suitePut('/api/suite/jobs/j/pack', Buffer.alloc(4 * 1024 * 1024 + 1), {}, 30000);
  assert.strictEqual(chunk.status, 413);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 0, bytes: 0 });
});

test('a claim batch stops once bodies pass the batch limit, always holding one call', () => {
  const { desk } = mkDesk({ limits: { batchBytes: 30 } });
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  for (const n of [1, 2, 3]) c.suiteAsk('POST', '/api/suite/jobs', { id: `job-number-${n}` }, 30000);
  assert.deepStrictEqual(desk.claim('laptop', SESSION).calls.map((x) => x.body.id), ['job-number-1']);
  assert.deepStrictEqual(desk.claim('laptop', SESSION).calls.map((x) => x.body.id), ['job-number-2']);
});

test('a malformed reply settles the call as 502 and is refused', async () => {
  const { desk } = mkDesk();
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  for (const bad of [{ status: 99, body: {} }, { status: 200.5, body: {} }, { status: 600, body: {} }, { status: 200, body: [] }, { status: 200, body: null }]) {
    const p = c.suiteAsk('GET', '/api/suite/info', null, 30000);
    const [call] = desk.claim('laptop', SESSION).calls;
    assert.deepStrictEqual(desk.reply(call.id, call.claim, bad), { status: 400, error: 'bad reply' });
    assert.deepStrictEqual(await p, { status: 502, body: null, error: 'runner sent a malformed reply' });
  }
});

test('L2: a claim from another session while one is attached is 409', () => {
  const { desk, clock } = mkDesk();
  assert.strictEqual(desk.claim('laptop', SESSION).status, 200);
  clock.advance(44999);
  assert.deepStrictEqual(desk.claim('laptop', OTHER), { status: 409, error: 'another runner session is attached for this origin' });
  assert.strictEqual(desk.claim('laptop', SESSION).status, 200, 'the attached session keeps claiming');
  assert.deepStrictEqual(desk.claim('laptop', 'short'), { status: 400, error: 'bad session' });
  assert.ok(SESSION_RE.test(SESSION) && SESSION_RE.test(OTHER));
});

test('L2: a session replacing a lapsed one fails the old pending calls as runner-restart once its claimed call has expired', async () => {
  const { desk, clock } = mkDesk({ presenceMs: 10000 });
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  const claimedP = c.suitePut('/api/suite/jobs/j/pack', Buffer.alloc(8), {}, 20000);
  const [old] = desk.claim('laptop', SESSION).calls;
  const pendingP = c.suiteAsk('GET', '/api/suite/jobs?ids=j&wait=25000', null, 60000);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 2, bytes: 8 });
  clock.advance(19999);
  assert.strictEqual(desk.attached('laptop'), true, 'ENTER: the unexpired claimed call holds the lapsed session');
  assert.strictEqual(desk.claim('laptop', OTHER).status, 409);
  clock.advance(1);
  assert.strictEqual(desk.attached('laptop'), false);
  assert.deepStrictEqual(desk.claim('laptop', OTHER), { status: 200, calls: [] });
  const restart = { status: 404, body: { ok: false, error: 'runner session replaced', reason: 'runner-restart' }, error: null };
  assert.deepStrictEqual(await claimedP, { status: 0, body: null, error: 'runner did not answer in time' });
  assert.deepStrictEqual(await pendingP, restart);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 0, bytes: 0 });
  assert.deepStrictEqual(desk.reply(old.id, old.claim, { status: 200, body: { ok: true } }), { status: 410, error: 'call expired' });
});

test('origins lists claimers with their attachment; close settles everything', async () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  const p = desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 30000);
  assert.deepStrictEqual(desk.origins(), [{ origin: 'laptop', attached: true, lastClaim: 1000, lastSeen: 1000 }]);
  desk.close();
  assert.deepStrictEqual(await p, { status: 0, body: null, error: 'suite desk closed' });
  assert.strictEqual(clock.armed(), 0);
  assert.deepStrictEqual(desk.origins(), []);
});

test('a claim token with the right character count but other bytes is 409, not a throw, and the call stays live', async () => {
  const { desk } = mkDesk();
  desk.claim('laptop', SESSION);
  const p = desk.conn('laptop').suitePut('/api/suite/jobs/j/pack', Buffer.from('abc'), {}, 30000);
  const [call] = desk.claim('laptop', SESSION).calls;
  const forged = 'é' + '0'.repeat(31);
  assert.strictEqual(forged.length, call.claim.length, 'ENTER: same string length, different byte length');
  assert.deepStrictEqual(desk.reply(call.id, forged, { status: 200, body: { ok: true } }), { status: 409, error: 'wrong claim token' });
  assert.deepStrictEqual(desk.blob(call.id, forged), { status: 409, error: 'wrong claim token' });
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 1, bytes: 3 });
  desk.reply(call.id, call.claim, { status: 200, body: { ok: true, size: 3 } });
  assert.deepStrictEqual(await p, { status: 200, body: { ok: true, size: 3 }, error: null });
});

test('suitePut with no timeout gets the push wire default of 120 s', () => {
  const { desk } = mkDesk();
  desk.claim('laptop', SESSION);
  desk.conn('laptop').suitePut('/api/suite/jobs/j/pack', Buffer.from('a'), {});
  assert.strictEqual(desk.claim('laptop', SESSION).calls[0].ttlMs, 120000);
});

test('origins are capped: a new one evicts the oldest idle detached origin, else 429', () => {
  const { desk, clock } = mkDesk({ limits: { origins: 2 }, presenceMs: 1000 });
  desk.claim('a', SESSION);
  clock.advance(10);
  desk.claim('b', SESSION);
  desk.conn('b').suiteAsk('GET', '/api/suite/info', null, 60000);
  assert.deepStrictEqual(desk.claim('c', SESSION), { status: 429, error: 'suite desk tracks too many runners' });
  clock.advance(1000);
  assert.strictEqual(desk.claim('c', SESSION).status, 200);
  assert.deepStrictEqual(desk.origins().map((o) => o.origin).sort(), ['b', 'c']);
  assert.deepStrictEqual(desk.claim('d', SESSION), { status: 429, error: 'suite desk tracks too many runners' });
});

test('an expired call logs one line naming origin, method, redacted path, state and age', () => {
  const seen = [];
  for (const [label, path, timeout, take, wait] of [
    ['claimed poll', '/api/suite/jobs?ids=a,b&wait=25000', 35000, true, 35000],
    ['pending info', '/api/suite/info', 5000, false, 20000],
  ]) {
    const logs = [];
    const { desk, clock } = mkDesk({ log: (m) => logs.push(m) });
    desk.claim('laptop', SESSION);
    desk.conn('laptop').suiteAsk('GET', path, null, timeout);
    if (take) assert.strictEqual(desk.claim('laptop', SESSION).calls.length, 1);
    clock.advance(wait);
    seen.push([label, logs]);
  }
  assert.deepStrictEqual(seen, [
    ['claimed poll', ['runner laptop attached', 'call expired unanswered: laptop GET /api/suite/jobs?ids[2]&wait (claimed, 35000 ms)']],
    ['pending info', ['runner laptop attached', 'call expired unanswered: laptop GET /api/suite/info (pending, 20000 ms)']],
  ]);
});

test('t3408: a runner that attaches logs one line at its first claim and one after a silence, with its name and the seconds', () => {
  const logs = [];
  const { desk, clock } = mkDesk({ log: (m) => logs.push(m) });
  desk.claim('laptop', SESSION);
  clock.advance(20000);
  desk.claim('laptop', SESSION);
  clock.advance(44000);
  desk.claim('laptop', SESSION);
  assert.deepStrictEqual(logs, ['runner laptop attached']);
  clock.advance(95000);
  assert.strictEqual(desk.attached('laptop'), false, 'ENTER: the silence is longer than the attach window');
  desk.claim('laptop', SESSION);
  desk.claim('laptop', SESSION);
  desk.claim('desktop', OTHER);
  assert.deepStrictEqual(logs, ['runner laptop attached', 'runner laptop attached again after 95 s of silence', 'runner desktop attached']);
});

test('ten expiries inside 5 s log one line, and the next line carries the suppressed count', () => {
  const logs = [];
  const { desk, clock } = mkDesk({ log: (m) => logs.push(m) });
  desk.claim('laptop', SESSION);
  for (let i = 0; i < 10; i++) desk.conn('laptop').suiteAsk('GET', '/api/suite/info');
  clock.advance(20000);
  assert.deepStrictEqual(logs, ['runner laptop attached', 'call expired unanswered: laptop GET /api/suite/info (pending, 20000 ms)']);
  desk.conn('laptop').suiteAsk('GET', '/api/suite/info');
  clock.advance(20000);
  assert.deepStrictEqual(logs, [
    'runner laptop attached',
    'call expired unanswered: laptop GET /api/suite/info (pending, 20000 ms)',
    'call expired unanswered: laptop GET /api/suite/info (pending, 20000 ms) +9',
  ]);
});

test('a replaced runner session logs one line with the number of calls it settled', () => {
  const logs = [];
  const { desk, clock } = mkDesk({ log: (m) => logs.push(m) });
  desk.claim('laptop', SESSION);
  desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 60000);
  desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 60000);
  clock.advance(46000);
  assert.strictEqual(desk.claim('laptop', OTHER).status, 200);
  assert.deepStrictEqual(logs, ['runner laptop attached', 'runner session for laptop replaced; settled 2 call(s)', 'runner laptop attached again after 46 s of silence']);
});

const OK = { status: 200, body: { ok: true } };

test('presence: replies with valid tokens keep a runner attached with no claim after t=0', async () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  const a = c.suiteAsk('GET', '/api/suite/info', null, 120000);
  const b = c.suiteAsk('GET', '/api/suite/info', null, 120000);
  const [ca, cb] = desk.claim('laptop', SESSION).calls;
  clock.advance(30000);
  assert.deepStrictEqual(desk.reply(ca.id, ca.claim, OK), { status: 200 });
  clock.advance(30000);
  assert.deepStrictEqual(desk.reply(cb.id, cb.claim, OK), { status: 200 });
  await Promise.all([a, b]);
  clock.advance(10000);
  assert.strictEqual(desk.attached('laptop'), true);
  const late = settled(c.suiteAsk('GET', '/api/suite/info', null, 30000));
  await tick();
  assert.strictEqual(late(), null);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 1, bytes: 0 });
});

test('presence: a claim alone lasts until 44 999 ms; at 45 000 ms the runner is detached', () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  clock.advance(44999);
  assert.strictEqual(desk.attached('laptop'), true);
  clock.advance(1);
  assert.strictEqual(desk.attached('laptop'), false);
});

test('presence: a reply with a wrong claim token refreshes nothing', () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 41000);
  const [call] = desk.claim('laptop', SESSION).calls;
  clock.advance(40000);
  assert.deepStrictEqual(desk.reply(call.id, 'f'.repeat(32), OK), { status: 409, error: 'wrong claim token' });
  clock.advance(6000);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 0, bytes: 0 });
  assert.strictEqual(desk.attached('laptop'), false);
});

test('presence: an unexpired claimed call keeps the runner attached until it expires', async () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  const p = desk.conn('laptop').suiteAsk('GET', '/api/suite/jobs?ids=j&wait=25000', null, 90000);
  assert.strictEqual(desk.claim('laptop', SESSION).calls.length, 1);
  clock.advance(60000);
  assert.strictEqual(desk.attached('laptop'), true);
  clock.advance(30000);
  assert.deepStrictEqual(await p, { status: 0, body: null, error: 'runner did not answer in time' });
  assert.strictEqual(desk.attached('laptop'), false);
});

test('presence: pending calls alone do not keep a runner attached', () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 120000);
  clock.advance(46000);
  assert.deepStrictEqual(desk.retained('laptop'), { unsettled: 1, bytes: 0 });
  assert.strictEqual(desk.attached('laptop'), false);
});

test('presence: a new session is 409 while the old one replied 10 s ago, and takes over 46 s after its last reply', async () => {
  const logs = [];
  const { desk, clock } = mkDesk({ log: (m) => logs.push(m) });
  desk.claim('laptop', SESSION);
  const c = desk.conn('laptop');
  c.suiteAsk('GET', '/api/suite/info', null, 120000);
  const [held] = desk.claim('laptop', SESSION).calls;
  const p1 = c.suiteAsk('GET', '/api/suite/info', null, 120000);
  const p2 = c.suiteAsk('GET', '/api/suite/info', null, 120000);
  clock.advance(40000);
  assert.deepStrictEqual(desk.reply(held.id, held.claim, OK), { status: 200 });
  clock.advance(10000);
  assert.deepStrictEqual(desk.claim('laptop', OTHER), { status: 409, error: 'another runner session is attached for this origin' });
  clock.advance(36000);
  assert.deepStrictEqual(desk.claim('laptop', OTHER), { status: 200, calls: [] });
  const restart = { status: 404, body: { ok: false, error: 'runner session replaced', reason: 'runner-restart' }, error: null };
  assert.deepStrictEqual([await p1, await p2], [restart, restart]);
  assert.deepStrictEqual(logs, ['runner laptop attached', 'runner session for laptop replaced; settled 2 call(s)', 'runner laptop attached again after 46 s of silence']);
});

test('presence: the listing row carries lastClaim and lastSeen separately', () => {
  const { desk, clock } = mkDesk();
  desk.claim('laptop', SESSION);
  desk.conn('laptop').suiteAsk('GET', '/api/suite/info', null, 60000);
  const [call] = desk.claim('laptop', SESSION).calls;
  clock.advance(30000);
  desk.reply(call.id, call.claim, OK);
  assert.deepStrictEqual(desk.origins(), [{ origin: 'laptop', attached: true, lastClaim: 1000, lastSeen: 31000 }]);
});
