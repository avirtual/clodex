'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { enqueueOutbox, claimOutbox, listOutboxOrigins } = require('../peer-outbox');
const { RemoteServer } = require('../remote');
const { PeerConnection } = require('../peer-client');

const READER_LIMIT = 1024 * 1024;
const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');

function mailbox(count, size) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-parts-'));
  for (let i = 0; i < count; i++) {
    const body = `${String(i).padStart(3, '0')}:${'é'.repeat(size / 2)}`;
    assert.ok(enqueueOutbox(root, 'desk', { from: 'a', to: 'b', body, ts: i }, String(i).padStart(6, '0')).ok);
  }
  return root;
}

async function served(root, fn) {
  const server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    deliverDm: () => ({ ok: true }),
    claimDms: (origin) => claimOutbox(root, origin),
    listDmOrigins: () => listOutboxOrigins(root),
  });
  await server.start();
  try { return await fn(server); } finally {
    server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function rawClaim(server) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify({ origin: 'desk' });
    const req = http.request({
      host: '127.0.0.1', port: server.port, path: '/api/dm/claim', method: 'POST', agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ bytes: buf.length, body: JSON.parse(buf.toString('utf8')) });
      });
    });
    req.on('error', reject);
    req.end(raw);
  });
}

const indexes = (messages) => messages.map((m) => Number(m.body.slice(0, 3)));

test('a 20 x 60 KB backlog reaches a peer whole, in order, once, over several claims', async () => {
  const root = mailbox(20, 60 * 1024);
  await served(root, async (server) => {
    const parts = [];
    let settle;
    const finished = new Promise((resolve) => { settle = resolve; });
    const conn = new PeerConnection({
      id: 'p', label: 'p', url: `http://127.0.0.1:${server.port}`, selfLabel: 'desk',
      emit: (channel, id, payload) => {
        if (channel !== 'peer-dms') return settle();
        parts.push(payload);
        if (parts.flat().length >= 20) settle();
      },
    });
    try {
      conn._claimAndEmit();
      await finished;
    } finally { conn.stop(); }
    assert.ok(parts.length > 1, `ENTER: expected several claims, got ${parts.length}`);
    assert.deepStrictEqual(indexes(parts.flat()), [...Array(20).keys()]);
    assert.deepStrictEqual(listOutboxOrigins(root), []);
  });
});

test('each answer is under the reader limit on the wire and only the last one says nothing is waiting', async () => {
  const root = mailbox(20, 60 * 1024);
  await served(root, async (server) => {
    const answers = [];
    do {
      answers.push(await rawClaim(server));
    } while (answers[answers.length - 1].body.more === true && answers.length < 20);
    assert.ok(answers.length > 1, `ENTER: expected several claims, got ${answers.length}`);
    for (const a of answers) assert.ok(a.bytes < READER_LIMIT, `answer of ${a.bytes} bytes`);
    assert.deepStrictEqual(answers.flatMap((a) => indexes(a.body.messages)), [...Array(20).keys()]);
    assert.strictEqual('more' in answers[answers.length - 1].body, false);
  });
});

test('a small mailbox goes in one claim', async () => {
  const root = mailbox(3, 100);
  await served(root, async (server) => {
    const { body } = await rawClaim(server);
    assert.deepStrictEqual(indexes(body.messages), [0, 1, 2]);
    assert.strictEqual('more' in body, false);
  });
});

test('a message larger than a part is handed over alone', () => {
  const root = mailbox(2, 700 * 1024);
  try {
    assert.deepStrictEqual(indexes(claimOutbox(root, 'desk')), [0]);
    assert.deepStrictEqual(indexes(claimOutbox(root, 'desk')), [1]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
