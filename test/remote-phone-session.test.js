'use strict';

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
const mac = (id) => crypto.createHmac('sha256', TOKEN).update(id).digest('hex');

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

function headStatus(port, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, headers, agent: false }, (res) => {
      res.destroy();
      resolve(res.statusCode);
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
    assert.strictEqual(await headStatus(n.port, '/api/events', { cookie: pair(seeded) }), 200);
    assert.strictEqual(await headStatus(n.port, '/api/events'), 401);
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
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { sessions: [mac(idOf(seeded))] });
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

test('a ?token= hit that still carries the pre-upgrade token cookie expires it in a second Set-Cookie, and no header carries the token', async () => {
  await withNodes([{ clodexHome: mkTmpRoot('phone-') }], async ([n]) => {
    const upgraded = await req(n.port, `/?token=${TOKEN}`, { cookie: `clodex_remote_token=${TOKEN}` });
    assert.strictEqual(upgraded.status, 200);
    assert.match(upgraded.headers['set-cookie'][0], new RegExp(`^clodex_remote_session_${n.port}=[0-9a-f]{64};`));
    assert.strictEqual(upgraded.headers['set-cookie'][1], 'clodex_remote_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict');
    assert.strictEqual(upgraded.headers['set-cookie'].length, 2);
    assert.doesNotMatch(JSON.stringify(upgraded.headers), new RegExp(TOKEN));
    const https = await req(n.port, `/?token=${TOKEN}`, { cookie: `clodex_remote_token=${TOKEN}`, 'x-forwarded-proto': 'https' });
    assert.strictEqual(https.headers['set-cookie'][1], 'clodex_remote_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict; Secure');
    const clean = await req(n.port, `/?token=${TOKEN}`);
    assert.strictEqual(clean.headers['set-cookie'].length, 1, 'without the old cookie nothing is expired');
  });
});

test('a ?token= hit from a phone whose session is live issues nothing: no Set-Cookie and no new record', async () => {
  const home = mkTmpRoot('phone-');
  await withNodes([{ clodexHome: home }], async ([n]) => {
    const seeded = await req(n.port, `/?token=${TOKEN}`);
    const reload = await req(n.port, `/?token=${TOKEN}`, { cookie: pair(seeded) });
    assert.strictEqual(reload.status, 200);
    assert.strictEqual(reload.headers['set-cookie'], undefined);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, 'phone-sessions.json'), 'utf8')), { sessions: [mac(idOf(seeded))] });
  });
});

test('a home that cannot be written still signs the phone in: 200, the cookie works for this process, and warn names the file', async () => {
  const blocker = path.join(mkTmpRoot('phone-'), 'not-a-dir');
  fs.writeFileSync(blocker, 'x');
  const warned = [];
  await withNodes([{ clodexHome: blocker, warn: (m) => warned.push(String(m)) }], async ([n]) => {
    const seeded = await req(n.port, `/?token=${TOKEN}`);
    assert.strictEqual(seeded.status, 200);
    assert.strictEqual((await req(n.port, '/api/sessions', { cookie: pair(seeded) })).status, 200);
    assert.strictEqual(fs.readFileSync(blocker, 'utf8'), 'x');
    assert.strictEqual(warned.length, 1);
    assert.match(warned[0], /phone sessions: cannot write .*not-a-dir\/phone-sessions\.json \(EEXIST\)/);
  });
});

test('the session list is flushed before it replaces the file, and no temp file is left', async (t) => {
  const home = mkTmpRoot('phone-');
  const seen = [];
  const { fsyncSync, renameSync } = fs;
  await withNodes([{ clodexHome: home }], async ([n]) => {
    t.mock.method(fs, 'fsyncSync', (fd) => { seen.push('flush'); return fsyncSync(fd); });
    t.mock.method(fs, 'renameSync', (from, to) => { seen.push(`rename ${path.basename(to)}`); return renameSync(from, to); });
    assert.strictEqual((await req(n.port, `/?token=${TOKEN}`)).status, 200);
    t.mock.restoreAll();
  });
  const at = seen.indexOf('rename phone-sessions.json');
  assert.ok(at > 0, 'ENTER: the list was renamed into place');
  assert.strictEqual(seen[at - 1], 'flush');
  assert.deepStrictEqual(fs.readdirSync(home), ['phone-sessions.json']);
});

test('a list that cannot be read is never written over: sign-ins are kept in memory and warn once', { skip: process.getuid && process.getuid() === 0 }, async () => {
  const home = mkTmpRoot('phone-');
  const file = path.join(home, 'phone-sessions.json');
  const stored = '{"sessions":["0000000000000000000000000000000000000000000000000000000000000000"]}';
  fs.writeFileSync(file, stored);
  fs.chmodSync(file, 0);
  const warned = [];
  try {
    await withNodes([{ clodexHome: home, warn: (m) => warned.push(String(m)) }], async ([n]) => {
      const seeded = await req(n.port, `/?token=${TOKEN}`);
      assert.strictEqual(seeded.status, 200);
      assert.strictEqual((await req(n.port, '/api/sessions', { cookie: pair(seeded) })).status, 200);
    });
  } finally { fs.chmodSync(file, 0o600); }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), stored);
  assert.deepStrictEqual(warned, ['phone sessions: cannot read phone-sessions.json (EACCES); sessions are kept in memory until restart']);
});
