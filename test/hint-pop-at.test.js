'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const http = require('node:http');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { createHintArm, proxyHintOf, HINT_ID, TTL_S } = require('../hint-arm');
const { compose, terms, createMemoryRetriever } = require('../hint-retrieve');
const { ProxyClient, createProxyPoller } = require('../wirescope-proxy');
const { createMemoryStore } = require('../memory-store');
const { createVoiceOriginArm, VOICE_ID, VOICE_TEXT, VOICE_TTL_S } = require('../voice-origin-arm');
const { buildSelectionHint, PEEK_ID, ATTACH_ID, PEEK_TTL_S, ATTACH_TTL_S } = require('../selection-hint');

const DRAFT = 'how does the wirescope tail hint registry expire a slot';
const ROUTE = 'clodex-a-deadbeef';

function mkStore() {
  const store = createMemoryStore(path.join(mkTmpRoot('clx-popat-'), 'library', 'memory'));
  store.remember('a', { text: 'The wirescope tail hint registry keeps one slot per route and expires it by ttl.', scope: '' });
  store.remember('a', { text: 'Release is one command: scripts/release.sh bumps, builds the dmg and tags.', scope: '' });
  store.remember('a', { text: 'Sessions are keyed by name globally, so two windows cannot share a name.', scope: '' });
  return store;
}

async function mkProxy(identity) {
  const posts = [];
  const deletes = [];
  const hung = [];
  let identityHits = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/_identity') {
        identityHits++;
        if (identity === 'hang') { hung.push(res); return; }
        if (identity === 'fail') { res.writeHead(500); res.end(); return; }
        const capabilities = identity === 'no-hints' ? { stats: true }
          : { stats: true, hints: identity === 'pop_at' ? { pop: true, pop_at: true } : { pop: true } };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ product: 'wirescope', version: 'v0', capabilities }));
        return;
      }
      if (url.pathname === '/_hints' && req.method === 'POST') {
        posts.push({ agent: url.searchParams.get('agent'), body: JSON.parse(body) });
      } else if (url.pathname === '/_hints' && req.method === 'DELETE') {
        deletes.push({ agent: url.searchParams.get('agent'), id: url.searchParams.get('id') });
      } else { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, removed: 1 }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const close = () => {
    for (const res of hung) { try { res.writeHead(500); res.end(); } catch {} }
    srv.closeAllConnections();
    return new Promise((r) => srv.close(r));
  };
  return { base, posts, deletes, identityHits: () => identityHits, close };
}

function mkPoller() {
  const ProxyPoller = createProxyPoller({
    log: { info() {}, warn() {}, error() {} },
    stripLevelOf: () => null,
    WIRE_TELEMETRY_LIVE: false,
    autoCompactOf: () => false,
    peerProxyView: () => null,
    getPersistence: () => ({ get: () => null }),
    getRemoteServer: () => null,
    getContextCommands: () => null,
  });
  return new ProxyPoller({ sessions: new Map() });
}

function mkWiredArm(poller, clearing = [], arming = [], debounceMs = 300) {
  const store = mkStore();
  return createHintArm({
    retriever: createMemoryRetriever({ listUnits: (agent) => store.list(agent) }),
    compose,
    terms,
    loadState: () => 'absent',
    armHints: (p) => { const r = ProxyClient.armHints(p.base, p.route, [proxyHintOf(p)]); arming.push(r); return r; },
    debounceMs,
    clearHints: ({ base, route, id }) => { const r = ProxyClient.clearHints(base, route, id); clearing.push(r); return r; },
    turnEndPops: (base) => poller.hintsPopAtTurnEnd(base),
  });
}

const oldShape = (text) => ({ id: HINT_ID, text, ttl_s: TTL_S, turn_start_only: true, once: true });

const CASES = [
  { identity: 'pop_at', warm: true, popAt: true },
  { identity: 'no-pop_at', warm: true, popAt: false },
  { identity: 'no-hints', warm: true, popAt: false },
  { identity: 'fail', warm: true, popAt: false },
  { identity: 'pop_at', warm: false, popAt: false },
];

for (const c of CASES) {
  test(`memory-context POST: identity=${c.identity} cache=${c.warm ? 'warm' : 'cold'} -> pop_at ${c.popAt ? 'sent' : 'absent'}`, async () => {
    const proxy = await mkProxy(c.identity);
    try {
      const poller = mkPoller();
      if (c.warm) await poller._probe(proxy.base);
      const hitsBefore = proxy.identityHits();
      assert.strictEqual(hitsBefore, c.warm ? 1 : 0, 'ENTER: the warm-up probed exactly once');
      const arm = mkWiredArm(poller);
      await arm.onDraft('s', DRAFT, { agent: 'a', base: proxy.base, route: ROUTE }, { final: true });
      assert.strictEqual(proxy.posts.length, 1, 'ENTER: the arm posted');
      const [sent] = proxy.posts[0].body.hints;
      assert.ok(sent.text && sent.text.length, 'ENTER: a composed text rode');
      const expected = c.popAt ? { ...oldShape(sent.text), pop_at: 'turn_end' } : oldShape(sent.text);
      assert.deepStrictEqual(sent, expected);
      assert.strictEqual(proxy.posts[0].agent, ROUTE);
      assert.strictEqual(proxy.identityHits(), hitsBefore, 'an arm never asks /_identity itself');
    } finally { await proxy.close(); }
  });
}

test('memory-context POST: a stale cache entry is not trusted', async () => {
  const proxy = await mkProxy('pop_at');
  try {
    const poller = mkPoller();
    await poller._probe(proxy.base);
    assert.strictEqual(poller.hintsPopAtTurnEnd(proxy.base), true, 'ENTER: fresh entry advertises pop_at');
    poller.probeCache.get(proxy.base).ts -= 60_000;
    assert.strictEqual(poller.hintsPopAtTurnEnd(proxy.base), false);
  } finally { await proxy.close(); }
});

test('memory-context POST: Enter does not wait on a probe that is still in flight', async () => {
  const proxy = await mkProxy('hang');
  try {
    const poller = mkPoller();
    const probing = poller._probe(proxy.base);
    for (let i = 0; i < 50 && proxy.identityHits() === 0; i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(proxy.identityHits(), 1, 'ENTER: the poller probe is hanging at /_identity');
    const arm = mkWiredArm(poller);
    await arm.onDraft('s', DRAFT, { agent: 'a', base: proxy.base, route: ROUTE }, { final: true });
    assert.strictEqual(proxy.posts.length, 1, 'the post landed while the probe still hangs');
    assert.deepStrictEqual(proxy.posts[0].body.hints[0], oldShape(proxy.posts[0].body.hints[0].text));
    assert.strictEqual(proxy.identityHits(), 1);
    await proxy.close();
    await probing;
  } finally { await proxy.close(); }
});

test('memory-context POST: a throwing capability lookup posts the old shape', async () => {
  const posts = [];
  const store = mkStore();
  const arm = createHintArm({
    retriever: createMemoryRetriever({ listUnits: (agent) => store.list(agent) }),
    compose, terms, loadState: () => 'absent',
    armHints: (p) => { posts.push(p); return Promise.resolve({ status: 200 }); },
    clearHints: () => Promise.resolve({ status: 200 }),
    turnEndPops: () => { throw new Error('poller not built'); },
  });
  await arm.onDraft('s', DRAFT, { agent: 'a', base: 'http://b', route: ROUTE }, { final: true });
  assert.strictEqual(posts.length, 1, 'ENTER: the arm posted');
  assert.deepStrictEqual(posts[0], { base: 'http://b', route: ROUTE, ...oldShape(posts[0].text) });
});

test('onContextReset with a ctx: one DELETE for memory-context on the route', async () => {
  const proxy = await mkProxy('pop_at');
  try {
    const clearing = [];
    const arm = mkWiredArm(mkPoller(), clearing);
    arm.onContextReset('a', { agent: 'a', base: proxy.base, route: ROUTE });
    await Promise.all(clearing);
    assert.deepStrictEqual(proxy.deletes, [{ agent: ROUTE, id: HINT_ID }]);
  } finally { await proxy.close(); }
});

test('onContextReset: no ctx, or no base, issues no DELETE', () => {
  const clears = [];
  const arm = createHintArm({
    retriever: { retrieve: () => [] }, compose, terms, loadState: () => 'absent',
    armHints: () => Promise.resolve({ status: 200 }),
    clearHints: (p) => { clears.push(p); return Promise.resolve({ status: 200 }); },
  });
  arm.onContextReset('a');
  arm.onContextReset('a', { agent: 'a', base: null, route: ROUTE });
  assert.deepStrictEqual(clears, []);
});

test('onContextReset: a rejected or throwing DELETE does not throw', async () => {
  const logged = [];
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    for (const clearHints of [
      () => Promise.reject(new Error('ECONNREFUSED')),
      () => { throw new Error('sync boom'); },
    ]) {
      const arm = createHintArm({
        retriever: { retrieve: () => [] }, compose, terms, loadState: () => 'absent',
        armHints: () => Promise.resolve({ status: 200 }),
        clearHints,
        log: { debug: (tag, msg) => logged.push(msg) },
      });
      assert.doesNotThrow(() => arm.onContextReset('a', { agent: 'a', base: 'http://b', route: ROUTE }));
    }
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(unhandled, []);
    assert.deepStrictEqual(logged, [
      `reset clear threw for ${ROUTE}: sync boom`,
      `reset clear failed for ${ROUTE}: ECONNREFUSED`,
    ]);
  } finally { process.off('unhandledRejection', onUnhandled); }
});

test('the other hint ids keep their objects', () => {
  const calls = [];
  const voice = createVoiceOriginArm({ armHints: (p) => { calls.push(p); return Promise.resolve({ status: 200 }); } });
  assert.strictEqual(voice.arm({ agent: 'a', base: 'http://b', route: ROUTE }), true);
  assert.deepStrictEqual(calls, [{
    base: 'http://b', route: ROUTE, id: VOICE_ID, text: VOICE_TEXT, ttl_s: VOICE_TTL_S, turn_start_only: true, once: true,
  }]);
  const peek = buildSelectionHint({ text: 'hello', tab: 'term' });
  assert.deepStrictEqual(peek, {
    bytes: 5, truncated: false, id: PEEK_ID, text: peek.text, ttl_s: PEEK_TTL_S, once: true, turn_start_only: true,
  });
  const attach = buildSelectionHint({ text: 'hello', tab: 'term', attach: true });
  assert.deepStrictEqual(attach, {
    bytes: 5, truncated: false, id: ATTACH_ID, text: attach.text, ttl_s: ATTACH_TTL_S, once: false, turn_start_only: true,
  });
});

test('onContextReset with a ctx: Enter on the same pre-armed draft re-posts after the DELETE', async () => {
  const proxy = await mkProxy('pop_at');
  try {
    const clearing = [];
    const arming = [];
    const arm = mkWiredArm(mkPoller(), clearing, arming, 0);
    const ctx = { agent: 'a', base: proxy.base, route: ROUTE };
    arm.onDraft('a', DRAFT, ctx);
    for (let i = 0; i < 50 && !arming.length; i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(arming.length, 1, 'ENTER: the typing pause pre-armed');
    await Promise.all(arming);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.strictEqual(proxy.posts.length, 1, 'ENTER: the pre-arm landed');
    arm.onContextReset('a', ctx);
    await Promise.all(clearing);
    await arm.onDraft('a', DRAFT, ctx, { final: true });
    assert.strictEqual(proxy.posts.length, 2, 'Enter re-posted the hint the clear deleted');
    assert.deepStrictEqual(proxy.deletes, [{ agent: ROUTE, id: HINT_ID }]);
  } finally { await proxy.close(); }
});
