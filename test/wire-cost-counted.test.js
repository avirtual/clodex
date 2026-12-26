'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { WireProxy } = require('../wire/proxy');
const { HoldKeeper } = require('../wire/hold');
const { WarmthStore } = require('../wire/warmth');
const { WireTelemetry } = require('../wire-telemetry');
const { createSessionManager } = require('../session-manager');
const { mkTmpRoot } = require('./lib/tmp-roots');

const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

const START = {
  type: 'message_start',
  message: {
    id: 'msg_cost', model: 'claude-opus-4-8',
    usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 2000, cache_creation_input_tokens: 400 },
  },
};
const delta = (text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const FINAL = { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 500 } };

const body = (sid, stream = true) => JSON.stringify({
  model: 'claude-opus-4-8', stream,
  system: [
    { type: 'text', text: 'x-anthropic-billing-header: cc_surface=cli cc_is_subagent=false cc_version=a1b2c3.1.0.53' },
    { type: 'text', text: 'You are Claude Code, an agentic coding tool.' },
  ],
  tools: [{ name: 'Bash' }],
  metadata: { user_id: JSON.stringify({ session_id: sid }) },
  messages: [{ role: 'user', content: 'hi' }],
});

function recorder() {
  const writes = [];
  const telemetry = new WireTelemetry({ persist: { read: () => null, write: (o) => writes.push(o) } });
  const row = (sid) => {
    telemetry._save();
    const saved = writes.at(-1).sessions[sid];
    assert.ok(saved, `${sid} must be in the saved totals`);
    const { ts, ...rest } = saved;
    return rest;
  };
  return { telemetry, row };
}

async function rig(t, reply, opts = {}) {
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => reply(res));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => upstream.close());
  const proxy = new WireProxy({ upstreams: { anthropic: `http://127.0.0.1:${upstream.address().port}` }, ...opts });
  await proxy.listen();
  t.after(() => proxy.close());
  const { telemetry, row } = recorder();
  proxy.on('turn.completed', (turn) => telemetry.noteTurn(turn));
  proxy.on('ping.billed', (p) => telemetry.notePing(p));
  const send = async (agent, sid, stream) => {
    const done = new Promise((resolve) => proxy.once('turn.completed', resolve));
    const req = http.request({ host: '127.0.0.1', port: proxy.port, method: 'POST', path: `/agent/${agent}/v1/messages` }, (res) => {
      res.on('error', () => {});
      res.resume();
    });
    req.on('error', () => {});
    req.end(body(sid, stream));
    await done;
  };
  return { proxy, send, row };
}

const streamed = (events) => (res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(sse(events));
};

const ORDINARY_ROW = {
  cost: 0.021, requests: 1, turns: 1, refusals: 0,
  inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 400,
  unpricedRequests: 0,
};

test('an ordinary streamed reply saves the same row as before', async (t) => {
  const { send, row } = await rig(t, streamed([START, delta('a'), delta('b'), FINAL, { type: 'message_stop' }]));
  await send('alice', 'sid-a', true);
  assert.deepStrictEqual(row('sid-a'), ORDINARY_ROW);
});

test('the usage block of a reply that is not streamed is counted', async (t) => {
  const { send, row } = await rig(t, (res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      model: 'claude-opus-4-8', stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 400 },
    }));
  });
  await send('alice', 'sid-a', false);
  assert.deepStrictEqual(row('sid-a'), { ...ORDINARY_ROW, turns: 0 });
});

test('a 200 reply that is not streamed and has no usage is marked partial', async (t) => {
  const { send, row } = await rig(t, (res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"model":"claude-opus-4-8"}');
  });
  await send('alice', 'sid-a', false);
  assert.strictEqual(row('sid-a').partialRequests, 1);
});

test('a stream cut after two deltas keeps the output tokens seen so far and is marked partial', async (t) => {
  const { send, row } = await rig(t, (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(sse([START, delta('a'), delta('b')]), () => res.destroy());
  });
  await send('alice', 'sid-a', true);
  assert.deepStrictEqual(row('sid-a'), {
    ...ORDINARY_ROW, cost: 0.008525, turns: 0, outputTokens: 1, partialRequests: 1,
  });
});

test('a keep-warm ping is booked to the seat that sent it', async (t) => {
  const warmth = new WarmthStore();
  const hold = new HoldKeeper({
    warmth,
    request: async () => ({
      status: 200, headers: {},
      body: Buffer.from(JSON.stringify({
        model: 'claude-opus-4-8',
        usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 100000, cache_creation_input_tokens: 0 },
      })),
    }),
  });
  const { send, row } = await rig(t, streamed([START, FINAL, { type: 'message_stop' }]), { hold });
  await send('alice', 'sid-a', true);
  await send('bob', 'sid-b', true);
  const res = await hold.ping('sid-b', { force: true });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(row('sid-a'), ORDINARY_ROW);
  assert.deepStrictEqual(row('sid-b'), {
    ...ORDINARY_ROW, cost: 0.071035, requests: 2,
    inputTokens: 1002, outputTokens: 501, cacheReadTokens: 102000,
  });
});

test('a ping for a restored hold with no turn yet is still saved', () => {
  const { telemetry, row } = recorder();
  telemetry.notePing({ sessionId: 'sid-r', sessionTotals: { requests: 1, est_usd: 0.05, turns: 0 } });
  assert.strictEqual(row('sid-r').cost, 0.05);
});

test('session-manager hands a billed ping to the wire telemetry', async () => {
  const root = mkTmpRoot('clodex-ping-seam-');
  const appends = [];
  const trackedFs = {
    ...fs,
    appendFile: (file, data, cb) => {
      appends.push(new Promise((resolve) => fs.appendFile(file, data, (e) => { cb(e); resolve(); })));
    },
  };
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR: root,
    fs: trackedFs,
    path,
    getUserDataPath: () => root,
    getRemoteServer: () => null,
    getUiSettings: () => ({ get: () => ({}) }),
    getPersistence: () => ({ list: () => [], get: () => null }),
    notifyOS: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  });
  const m = new SessionManager();
  m._broadcast = () => {};
  const wire = await m._ensureWire();
  try {
    const seen = [];
    m._wireTelemetry.notePing = (p) => seen.push(p);
    wire.emit('ping.billed', { sessionId: 'sid-a' });
    assert.deepStrictEqual(seen, [{ sessionId: 'sid-a' }]);
  } finally {
    await wire.close();
    if (m._holdKeeper) m._holdKeeper.stop();
    if (m._quotaStore) m._quotaStore.close();
    if (wire.warmth) wire.warmth.close();
    assert.ok(appends.length > 0, 'ENTER: the shadow log appends into root were tracked');
    await Promise.all(appends);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
