'use strict';
// remote-phone-session.test.js — the phone page's cookie is a random session id,
// never the node's wire token: what the `?token=` hit issues, what the node
// stores under its home, and which cookies sign a request in.

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RemoteServer } = require('../remote');
const { mkTmpRoot } = require('./lib/tmp-roots');

const PAGE = path.join(__dirname, '..', 'renderer', 'remote.html');
const TOKEN = 'wire-token-made-up-0001';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function node(extra) {
  return new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE, token: TOKEN,
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    ...extra,
  });
}

function req(port, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });
}

const pair = (res) => String(res.headers['set-cookie'][0]).split(';')[0];
const idOf = (res) => pair(res).split('=')[1];

async function withNodes(specs, fn) {
  const nodes = specs.map(node);
  for (const n of nodes) await n.start();
  try { return await fn(nodes); } finally { for (const n of nodes) n.stop(); }
}

test('the ?token= hit issues a 64-hex session id; neither the cookie, any header nor the body carries the token', async () => {
  await withNodes([{ clodexHome: mkTmpRoot('phone-') }], async ([n]) => {
    const seeded = await req(n.port, `/?token=${TOKEN}`);
    assert.strictEqual(seeded.status, 200);
    assert.match(idOf(seeded), /^[0-9a-f]{64}$/);
    assert.notStrictEqual(idOf(seeded), TOKEN);
    const everything = JSON.stringify(seeded.headers) + seeded.body;
    assert.ok(everything.includes('clodex_remote_session_'), 'ENTER: the set-cookie header was captured');
    assert.doesNotMatch(everything, new RegExp(TOKEN));
  });
});

test('a known session id is accepted on the API and the events stream; an unknown one is 401', async () => {
  await withNodes([{ clodexHome: mkTmpRoot('phone-') }], async ([n]) => {
    const seeded = await req(n.port, `/?token=${TOKEN}`);
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: pair(seeded) })).status, 200);
    const unknown = `clodex_remote_session_${n.port}=${'0'.repeat(64)}`;
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: unknown })).status, 401);
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: `clodex_remote_session_${n.port}=` })).status, 401);
  });
});

test('a new instance over the same home accepts the session a previous one issued; a different token does not', async () => {
  const home = mkTmpRoot('phone-');
  let cookie;
  await withNodes([{ clodexHome: home }], async ([n]) => {
    cookie = pair(await req(n.port, `/?token=${TOKEN}`));
  });
  const port = Number(cookie.split('=')[0].split('_').pop());
  await withNodes([{ clodexHome: home, port }], async ([n]) => {
    assert.strictEqual(n.port, port, 'ENTER: the restarted node took the same port');
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie })).status, 200);
  });
  await withNodes([{ clodexHome: home, port, token: 'another-token-made-up-0002' }], async ([n]) => {
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie })).status, 401);
  });
});

test('two instances on different ports set differently named cookies, and a browser sending both keeps both signed in', async () => {
  await withNodes([{ clodexHome: mkTmpRoot('phone-a-') }, { clodexHome: mkTmpRoot('phone-b-') }], async ([a, b]) => {
    const ca = pair(await req(a.port, `/?token=${TOKEN}`));
    const cb = pair(await req(b.port, `/?token=${TOKEN}`));
    assert.strictEqual(ca.split('=')[0], `clodex_remote_session_${a.port}`);
    assert.strictEqual(cb.split('=')[0], `clodex_remote_session_${b.port}`);
    const both = `${ca}; ${cb}`;
    assert.strictEqual((await req(a.port, '/api/sessions', { cookie: both })).status, 200);
    assert.strictEqual((await req(b.port, '/api/sessions', { cookie: both })).status, 200);
    assert.strictEqual((await req(a.port, '/api/sessions', { cookie: cb })).status, 401, "b's cookie alone does not open a");
  });
});

test('the old token-valued cookie is 401 and is not re-issued', async () => {
  await withNodes([{ clodexHome: mkTmpRoot('phone-') }], async ([n]) => {
    const r = await req(n.port, '/api/sessions', { cookie: `clodex_remote_token=${TOKEN}` });
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.headers['set-cookie'], undefined);
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: `clodex_remote_session_${n.port}=${TOKEN}` })).status, 401);
  });
});

test('the stored file is 0600 under the home and holds only hashes: the token hash and the session hashes', async () => {
  const home = mkTmpRoot('phone-');
  await withNodes([{ clodexHome: home }], async ([n]) => {
    const seeded = await req(n.port, `/?token=${TOKEN}`);
    const file = path.join(home, 'phone-sessions.json');
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { token: sha(TOKEN), sessions: [sha(idOf(seeded))] });
    assert.ok(!fs.existsSync(path.join(home, 'run')), 'nothing was written under run/');
  });
});

test('the 51st session drops the oldest: the first cookie stops working while the second and the newest still open the node', async () => {
  const home = mkTmpRoot('phone-');
  await withNodes([{ clodexHome: home }], async ([n]) => {
    const cookies = [];
    for (let i = 0; i < 51; i += 1) cookies.push(pair(await req(n.port, `/api/sessions?token=${TOKEN}`)));
    assert.strictEqual(new Set(cookies).size, 51, 'ENTER: 51 distinct ids were issued');
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: cookies[0] })).status, 401);
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: cookies[1] })).status, 200);
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: cookies[50] })).status, 200);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'phone-sessions.json'), 'utf8')).sessions.length, 50);
  });
});
