'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { mkTmpRoot } = require('./lib/tmp-roots');
const records = require('../scripts/clodex-records.js');
const { createService, PHONE_FILE, SUBMIT_MAX } = require('../operator-assistant-service.js');
const { paths } = require('../operator-assistant-chat.js');
const { createOplog, appendDurable } = require('../operator-assistant-oplog.js');
const { RemoteServer } = require('../remote');

const ROOT = path.join(__dirname, '..');
const FAKE = path.join(__dirname, 'fixtures', 'assistant-fake-clodent');
const PAGE = path.join(ROOT, 'renderer', 'remote.html');
const KEY = 'sk-ant-api03-FAKE-phone-key-4c5d6e';
const SENT = 'PRIVATE-SENTINEL';
const TOOLS = ['board', 'ticket', 'team', 'seats', 'seat_output', 'seat_files', 'inbox', 'records', 'host', 'activity', 'cost', 'releases', 'brief', 'notes', 'request_status', 'message_lead', 'holds', 'answer_permission', 'consult', 'hand_over', 'propose_assignment'].map((n) => `mcp__clodex__${n}`);
const RECORD = 'id: clodex-20261201-aaaa\nscope: clodex\nnode: murmur\nwriter: clodex-lead\nrecorded_at: 2026-12-01T12:00:00Z\nkind: decision\ntopics: core\ntaken_by: self\n\nc1 statement: Ship it on Friday.\n';
const LOCK_ID = { 111: 'utc:start-111' };
const ROUTES = ['GET /api/assistant/snapshot', 'POST /api/assistant/message', 'POST /api/assistant/stop'];
const SEEDED_AT = '2026-12-14T10:00:00.000Z';
const EXCLUDED_KINDS = ['job', 'left', 'throttled', 'route', 'review', 'refused', 'error', 'stop', 'handover', 'command', 'decline', 'board', 'lead-reply'];

function world({ phone = true, calls = [], config = {} } = {}) {
  const root = mkTmpRoot('aphone-');
  const home = path.join(root, 'h');
  const accountDir = path.join(root, 'acct');
  const recordsRoot = path.join(root, 'rec');
  fs.mkdirSync(path.join(recordsRoot, 'clodex', 'records'), { recursive: true });
  fs.writeFileSync(path.join(recordsRoot, 'clodex', 'records', 'clodex-20261201-aaaa.md'), RECORD);
  fs.mkdirSync(accountDir, { recursive: true });
  fs.writeFileSync(path.join(accountDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: KEY } }));
  fs.mkdirSync(path.join(home, 'clodent-home'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 1, enabled: true, acting: 'dry', phone, ...config }));
  fs.writeFileSync(path.join(home, 'clodent-home', 'fake.json'), JSON.stringify({ tools: TOOLS, calls }));
  const broadcasts = [];
  const changes = [];
  const sinks = [];
  const waiters = [];
  const wake = () => { for (const f of waiters.splice(0)) f(); };
  const deps = (over = {}) => ({
    home, accountDir, bin: FAKE, recordsRoot, records,
    ports: { local: { board: async () => [], seatTeam: () => null } },
    deliverAsOperator: () => ({ ok: true, status: 'delivered' }),
    resolveLead: async () => 'clodex-lead',
    ticketOf: async () => null,
    hasTeam: (t) => t === 'clodex',
    broadcast: (e) => broadcasts.push(e),
    phoneChanged: (rev) => { changes.push(rev); for (const s of sinks) s(rev); wake(); },
    routerOptions: { ask: null },
    supervisorOptions: { env: { PATH: process.env.PATH } },
    lockOptions: { platform: 'darwin', ownPid: 111, probe: () => {}, identity: (pid) => LOCK_ID[pid] || null, cmdline: () => null },
    ...over,
  });
  const until = async (pred) => { while (!pred()) await new Promise((r) => waiters.push(r)); };
  const userTurns = () => {
    try {
      return fs.readFileSync(path.join(home, 'clodent-home', 'fake-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.in && l.in.type === 'user').length;
    } catch { return 0; }
  };
  return { root, home, deps, broadcasts, changes, sinks, until, wake, userTurns };
}

async function serve(svc, extra = {}) {
  const server = new RemoteServer({
    port: 0, host: '127.0.0.1', pagePath: PAGE,
    getSessions: () => [], getTranscript: () => ({ ok: true, messages: [] }), send: () => ({ ok: true }),
    getAssistant: () => svc,
    ...extra,
  });
  await server.start();
  return server;
}

function req(server, method, p, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const h = body == null ? { ...headers } : { 'content-type': 'application/json', ...headers };
    const r = http.request({ host: '127.0.0.1', port: server.port, path: p, method, headers: h }, (res) => {
      let raw = '';
      res.on('data', (d) => { raw += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch { json = null; }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    r.on('error', reject);
    r.end(body == null ? undefined : JSON.stringify(body));
  });
}

function stream(server, wake) {
  const s = { raw: '', req: null };
  return new Promise((resolve, reject) => {
    s.req = http.request({ host: '127.0.0.1', port: server.port, path: '/api/events' }, (res) => {
      res.on('data', (d) => {
        const first = !s.raw;
        s.raw += d;
        if (first) resolve(s);
        wake();
      });
    });
    s.req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    s.req.end();
  });
}

const frames = (raw) => raw.split('\n\n').filter((f) => f && !f.startsWith(':'));

function seed(home) {
  const dir = paths(home).log;
  const log = createOplog({ dir });
  const at = Date.parse(SEEDED_AT);
  for (const kind of EXCLUDED_KINDS) log.append({ kind, thread: 'clodex', text: SENT, detail: SENT, why: SENT, decision: SENT }, at);
  appendDurable(dir, { kind: 'act', op: 'op-seed', verb: 'message_lead', state: 'pending', to: { team: 'clodex', seat: SENT }, payload: SENT }, at);
  appendDurable(dir, { kind: 'held', team: 'clodex', question: SENT, recommend: SENT }, at);
  const op = log.append({ kind: 'operator', surface: SENT, text: '@clodex seeded question', target: [SENT], signal: SENT }, at);
  const answer = log.append({ kind: 'answer', thread: 'clodex', replyTo: op.id, job: 'operator', role: SENT, text: 'Seeded answer.', claim: SENT, usd: SENT, cost: SENT, holder: SENT, error: SENT, mandate: { team: SENT }, tools: [{ tool: 'ticket', args: { id: SENT }, ok: true, bytes: 1 }] }, at);
  const note = log.append({ kind: 'note', thread: 'clodex', replyTo: op.id, text: 'Seeded note.', current: SENT, followUp: SENT }, at);
  const stopped = log.append({ kind: 'aborted', thread: 'clodex', replyTo: op.id, job: 'operator', role: SENT, text: SENT, detail: SENT, tools: [{ tool: 'ticket', args: { id: SENT }, ok: true, bytes: 1 }] }, at);
  return { op, answer, note, stopped };
}

test('over a socket: with the phone setting off both routes are 404; on, a POST runs the turn, the snapshot shows the message then the answer, and the desktop log has surface web', async () => {
  const w = world({ phone: false });
  const svc = createService(w.deps());
  const server = await serve(svc);
  try {
    assert.strictEqual(svc.state().phone, false);
    assert.strictEqual((await req(server, 'GET', '/api/assistant/snapshot')).status, 404);
    assert.strictEqual((await req(server, 'POST', '/api/assistant/message', { id: 'req-00000001', text: '@clodex hi' })).status, 404);
    assert.strictEqual((await req(server, 'POST', '/api/assistant/stop', { id: 'req-00000001' })).status, 404);
    assert.deepStrictEqual(w.changes, []);
    assert.deepStrictEqual(await svc.setConfig({ phone: 'yes' }), { ok: false, problems: ['phone must be true or false'] });
    assert.deepStrictEqual(await svc.setConfig({ phone: true }), { ok: true, problems: [] });
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(w.home, 'config.json'), 'utf8')).phone, true);
    assert.strictEqual(svc.state().phone, true);
    const post = await req(server, 'POST', '/api/assistant/message', { id: 'req-00000001', text: '@clodex what is open?', seenRev: 7000 });
    assert.deepStrictEqual(post.json, { ok: true, requestId: 'req-00000001', status: 'accepted' });
    assert.strictEqual(post.status, 200);
    const during = await req(server, 'GET', '/api/assistant/snapshot');
    assert.strictEqual(during.status, 200);
    assert.deepStrictEqual(during.json.busy, ['req-00000001']);
    await w.until(() => svc.phoneSnapshot().busy.length === 0);
    const after = await req(server, 'GET', '/api/assistant/snapshot');
    assert.deepStrictEqual(after.json.entries.map((e) => [e.role, e.text, e.requestId]), [['operator', '@clodex what is open?', 'req-00000001'], ['assistant', 'The answer.', 'req-00000001']]);
    assert.deepStrictEqual([after.json.ok, after.json.available, after.json.readOnly, after.json.acting, after.json.busy], [true, true, false, 'dry', []]);
    const desk = svc.log({}).entries;
    const op = desk.find((e) => e.kind === 'operator');
    assert.deepStrictEqual([op.surface, op.requestId, op.text], ['web', 'req-00000001', '@clodex what is open?']);
    assert.strictEqual(desk.find((e) => e.kind === 'answer').replyTo, op.id);
    assert.deepStrictEqual(fs.readFileSync(path.join(w.home, PHONE_FILE), 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.id, r.surface, r.seenRev]; }), [['req-00000001', 'web', 7000]]);
    assert.ok(w.changes.length >= 3, 'ENTER: the setting, the busy change and the rows each raised a change');
    for (let i = 1; i < w.changes.length; i += 1) assert.ok(w.changes[i] > w.changes[i - 1], `rev increases: ${w.changes.join(',')}`);
  } finally {
    server.stop();
    svc.dispose();
  }
});

test('the projected entry is exactly id, at, role, member, text, automation, requestId and stopped', () => {
  const w = world();
  const s = seed(w.home);
  const svc = createService(w.deps());
  try {
    const snap = svc.phoneSnapshot();
    assert.deepStrictEqual(snap.entries.map((e) => e.id), [s.op.id, s.answer.id, s.note.id, s.stopped.id]);
    assert.deepStrictEqual(snap.entries[1], { id: s.answer.id, at: SEEDED_AT, role: 'assistant', member: 'clodex', text: 'Seeded answer.', automation: false, requestId: null, stopped: false });
    assert.deepStrictEqual(snap.entries[0], { id: s.op.id, at: SEEDED_AT, role: 'operator', member: null, text: '@clodex seeded question', requestId: null, automation: false, stopped: false });
    assert.deepStrictEqual(snap.entries[3], { id: s.stopped.id, at: SEEDED_AT, role: 'assistant', member: 'clodex', text: 'Stopped.', automation: false, requestId: null, stopped: true });
    assert.strictEqual(snap.entries[2].automation, true);
    assert.deepStrictEqual(Object.keys(snap), ['available', 'readOnly', 'acting', 'rev', 'busy', 'entries']);
    assert.strictEqual(snap.rev, 4000);
    assert.deepStrictEqual(svc.phoneSnapshot({ after: 2000 }).entries.map((e) => e.id), [s.note.id, s.stopped.id]);
    assert.deepStrictEqual(svc.phoneSnapshot({ after: 4000 }).entries, []);
    assert.deepStrictEqual(svc.phoneSnapshot({ after: 99000 }).entries.map((e) => e.id), [s.op.id, s.answer.id, s.note.id, s.stopped.id]);
  } finally {
    svc.dispose();
  }
});

test('wire content: no excluded entry kind and no excluded field reaches a snapshot body, a stop response or an SSE frame, while the desktop log and push carry them', async () => {
  const w = world({ calls: [[{ tool: 'ticket', args: { id: SENT } }], [{ tool: 'board', args: {} }]], config: { memo: SENT } });
  seed(w.home);
  let reached = false;
  let open = null;
  const held = new Promise((r) => { open = r; });
  const board = async () => { reached = true; w.wake(); await held; return []; };
  const svc = createService(w.deps({ ports: { local: { board, seatTeam: () => null } }, supervisorOptions: { env: { PATH: process.env.PATH }, interruptWaitMs: 0 } }));
  const server = await serve(svc);
  let events = null;
  try {
    const desk = svc.log({ limit: 200 }).entries;
    for (const k of [...EXCLUDED_KINDS, 'act', 'held', 'operator', 'answer', 'note', 'aborted']) {
      assert.ok(desk.some((e) => e.kind === k && JSON.stringify(e).includes(SENT)), `ENTER: the seeded ${k} row is in the desktop log with the sentinel`);
    }
    events = await stream(server, w.wake);
    w.sinks.push((rev) => server.notifyAssistant(rev));
    const post = await req(server, 'POST', '/api/assistant/message', { id: 'wire-00000001', text: '@clodex read the ticket' });
    assert.strictEqual(post.status, 200);
    await w.until(() => svc.phoneSnapshot().busy.length === 0);
    assert.ok(w.broadcasts.some((e) => e.kind === 'answer' && JSON.stringify(e).includes(SENT)), 'ENTER: the desktop push carried the sentinel in the answer');
    assert.strictEqual((await req(server, 'POST', '/api/assistant/message', { id: 'wire-00000002', text: '@clodex hold on' })).status, 200);
    await w.until(() => reached);
    const stop = await req(server, 'POST', '/api/assistant/stop', { id: 'wire-00000002' });
    assert.deepStrictEqual([stop.status, stop.json], [200, { ok: true, requestId: 'wire-00000002', status: 'stopped' }]);
    await w.until(() => svc.phoneSnapshot().busy.length === 0);
    const done = await req(server, 'POST', '/api/assistant/stop', { id: 'wire-00000001' });
    assert.deepStrictEqual([done.status, done.json], [200, { ok: true, requestId: 'wire-00000001', status: 'finished' }]);
    const bad = await req(server, 'POST', '/api/assistant/stop', { id: 'short' });
    assert.deepStrictEqual([bad.status, bad.json.code], [400, 'invalid']);
    assert.ok(desk.length && svc.log({ limit: 200 }).entries.some((e) => e.kind === 'stop' && e.requestId === 'wire-00000002' && e.surface === 'web'), 'ENTER: the stop is in the desktop log');
    const snap = await req(server, 'GET', '/api/assistant/snapshot');
    assert.deepStrictEqual(snap.json.entries.map((e) => [e.text, e.stopped]), [
      ['@clodex seeded question', false], ['Seeded answer.', false], ['Seeded note.', false], ['Stopped.', true],
      ['@clodex read the ticket', false], ['The answer.', false], ['@clodex hold on', false], ['Stopped.', true],
    ]);
    await w.until(() => frames(events.raw).some((f) => f === `event: assistant\ndata: {"rev":${snap.json.rev}}`));
    for (const raw of [snap.raw, stop.raw, done.raw, bad.raw, (await req(server, 'GET', '/api/assistant/snapshot?after=0')).raw, events.raw]) assert.ok(!raw.includes(SENT), raw);
    const got = frames(events.raw);
    assert.ok(got.length >= 3, 'ENTER: frames arrived');
    for (const f of got) assert.match(f, /^event: assistant\ndata: \{"rev":\d+\}$/);
  } finally {
    open();
    if (events) events.req.destroy();
    server.stop();
    svc.dispose();
  }
});

test('the phone revision never goes backwards when the service is rebuilt on the same home, and after the old revision returns every row added since', async () => {
  const w = world();
  seed(w.home);
  let svc = createService(w.deps());
  let old;
  try {
    assert.strictEqual(svc.phoneSnapshot().rev, 4000);
    await svc.setConfig({ acting: 'on' });
    await svc.setConfig({ acting: 'dry' });
    old = svc.phoneSnapshot().rev;
    assert.ok(old > 4000, `ENTER: state changes raised the revision past the row count: ${old}`);
  } finally {
    svc.dispose();
  }
  svc = createService(w.deps());
  let mid;
  try {
    const snap = svc.phoneSnapshot();
    mid = snap.rev;
    assert.ok(mid >= old, `rev after a restart ${mid} is not below ${old}`);
    assert.deepStrictEqual(svc.phoneSnapshot({ after: old }).entries, []);
  } finally {
    svc.dispose();
  }
  const added = createOplog({ dir: paths(w.home).log }).append({ kind: 'note', thread: 'clodex', text: 'Added while down.' }, Date.parse(SEEDED_AT));
  svc = createService(w.deps());
  try {
    const snap = svc.phoneSnapshot();
    assert.ok(snap.rev >= mid, `rev after the second restart ${snap.rev} is not below ${mid}`);
    assert.deepStrictEqual(svc.phoneSnapshot({ after: old }).entries.map((e) => [e.id, e.text]), [[added.id, 'Added while down.']]);
    assert.deepStrictEqual(svc.phoneSnapshot({ after: mid }).entries.map((e) => e.id), [added.id]);
  } finally {
    svc.dispose();
  }
});

test('the same request id posted twice runs one turn, and still one after the service is rebuilt on the same home', async () => {
  const w = world();
  let svc = createService(w.deps());
  try {
    assert.deepStrictEqual(svc.submit({ requestId: 'twice-0001', text: '@clodex once', surface: 'web' }), { ok: true, requestId: 'twice-0001', status: 'accepted' });
    assert.deepStrictEqual(svc.submit({ requestId: 'twice-0001', text: '@clodex once', surface: 'web' }), { ok: true, requestId: 'twice-0001', status: 'known' });
    await w.until(() => svc.phoneSnapshot().busy.length === 0);
    assert.strictEqual(w.userTurns(), 1, 'ENTER: the first post ran its turn');
  } finally {
    svc.dispose();
  }
  svc = createService(w.deps());
  try {
    assert.deepStrictEqual(svc.submit({ requestId: 'twice-0001', text: '@clodex once', surface: 'web' }), { ok: true, requestId: 'twice-0001', status: 'known' });
    assert.deepStrictEqual(svc.phoneSnapshot().busy, []);
    assert.strictEqual(svc.log({}).entries.filter((e) => e.kind === 'operator').length, 1);
    assert.strictEqual(w.userTurns(), 1);
  } finally {
    svc.dispose();
  }
});

test('the seen ids keep the newest 500: an id pushed out runs again, a kept one is known', async () => {
  const w = world();
  const ids = Array.from({ length: 600 }, (_, i) => `seed-${String(i).padStart(4, '0')}`);
  fs.writeFileSync(path.join(w.home, PHONE_FILE), ids.map((id) => `${JSON.stringify({ id, at: SEEDED_AT, surface: 'web', seenRev: null })}\n`).join(''));
  const svc = createService(w.deps());
  try {
    assert.strictEqual(svc.submit({ requestId: 'seed-0100', text: '@clodex kept' }).status, 'known');
    assert.strictEqual(svc.submit({ requestId: 'seed-0099', text: '@clodex dropped' }).status, 'accepted');
    await w.until(() => svc.phoneSnapshot().busy.length === 0);
    const kept = fs.readFileSync(path.join(w.home, PHONE_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id);
    assert.deepStrictEqual(kept, [...ids.slice(101), 'seed-0099']);
  } finally {
    svc.dispose();
  }
});

test('an invalid id, an oversized text and an oversized body are refused with no turn started', async () => {
  const w = world();
  const svc = createService(w.deps());
  const server = await serve(svc);
  try {
    for (const id of ['short', 'has space-0001', 'x'.repeat(65), 'dots.are.no.good', 42]) {
      assert.deepStrictEqual(svc.submit({ requestId: id, text: '@clodex hi' }), { ok: false, code: 'invalid', detail: 'the request id must be 8 to 64 characters of A-Z, a-z, 0-9, _ and -' });
    }
    assert.strictEqual(svc.submit({ requestId: 'x'.repeat(64), text: '' }).code, 'empty');
    assert.deepStrictEqual(svc.submit({ requestId: 'big-00000001', text: 'a'.repeat(SUBMIT_MAX + 1) }), { ok: false, code: 'too-large', detail: 'a message is at most 65536 characters' });
    assert.deepStrictEqual(svc.submit({ requestId: 'big-00000001', text: '@clodex hi', surface: 'Web' }).code, 'invalid');
    const badId = await req(server, 'POST', '/api/assistant/message', { id: 'short', text: '@clodex hi' });
    assert.deepStrictEqual([badId.status, badId.json.code], [400, 'invalid']);
    const bigText = await req(server, 'POST', '/api/assistant/message', { id: 'big-00000002', text: 'a'.repeat(65537) });
    assert.deepStrictEqual([bigText.status, bigText.json.code], [413, 'too-large']);
    const notJson = await req(server, 'POST', '/api/assistant/message', null, { 'content-type': 'text/plain' });
    assert.strictEqual(notJson.status, 415);
    const fake = Object.assign(new EventEmitter(), { headers: { 'content-type': 'application/json' }, method: 'POST', destroy() {} });
    let status = null;
    const orig = server._json;
    server._json = (res, code) => { status = code; };
    try {
      server._handleAssistant(fake, {}, '/api/assistant/message', new URL('http://x/api/assistant/message'));
      fake.emit('data', Buffer.alloc(262145, 0x20));
      fake.emit('end');
    } finally {
      server._json = orig;
    }
    assert.strictEqual(status, 413);
    assert.strictEqual(svc.log({}).entries.filter((e) => e.kind === 'operator').length, 0);
    assert.deepStrictEqual(svc.phoneSnapshot().busy, []);
    assert.strictEqual(fs.existsSync(path.join(w.home, PHONE_FILE)), false);
    assert.strictEqual(w.userTurns(), 0);
  } finally {
    server.stop();
    svc.dispose();
  }
});

test('the /api/assistant/ routes the server answers are exactly snapshot, message and stop; a suite-scoped token gets 403 on each', async () => {
  const literals = [...fs.readFileSync(path.join(ROOT, 'remote.js'), 'utf8').matchAll(/'(\/api\/assistant\/[^']*)'/g)].map((m) => m[1]);
  assert.deepStrictEqual([...new Set(literals)].sort(), ['/api/assistant/', '/api/assistant/message', '/api/assistant/snapshot', '/api/assistant/stop']);
  const w = world();
  const svc = createService(w.deps());
  const server = await serve(svc, { token: 'operator-token-0001', suiteToken: 'suite-token-0001' });
  const op = { authorization: 'Bearer operator-token-0001' };
  const suite = { authorization: 'Bearer suite-token-0001' };
  try {
    const names = ['snapshot', 'message', 'state', 'log', 'activity', 'setConfig', 'abort', 'clearUnknown', 'members', 'membersApply', 'membersDismiss', 'compare', 'review', 'send', 'stop', 'stopRequest'];
    const answered = [];
    for (const name of names) {
      for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
        const r = await req(server, method, `/api/assistant/${name}`, method === 'POST' ? {} : null, op);
        if (r.status !== 404) answered.push(`${method} /api/assistant/${name}`);
      }
    }
    assert.deepStrictEqual(answered, ROUTES);
    assert.strictEqual((await req(server, 'GET', '/api/assistant/snapshot', null, {})).status, 401);
    for (const route of ROUTES) {
      const [method, p] = route.split(' ');
      const r = await req(server, method, p, method === 'POST' ? { id: 'suite-00000001', text: '@clodex hi' } : null, suite);
      assert.deepStrictEqual([route, r.status], [route, 403]);
    }
    assert.strictEqual(svc.log({}).entries.filter((e) => e.kind === 'operator').length, 0);
  } finally {
    server.stop();
    svc.dispose();
  }
});

test('the remote server emits no assistant frame while the phone setting is off, and none for a service that is absent', async () => {
  const w = world({ phone: false });
  const svc = createService(w.deps());
  const server = await serve(svc);
  const bare = await serve(null);
  let a = null;
  let b = null;
  try {
    a = await stream(server, w.wake);
    b = await stream(bare, w.wake);
    server.notifyAssistant(5);
    bare.notifyAssistant(5);
    server.notifySessions();
    bare.notifySessions();
    await w.until(() => frames(a.raw).length >= 1 && frames(b.raw).length >= 1);
    assert.deepStrictEqual(frames(a.raw), ['event: sessions\ndata: {}']);
    assert.deepStrictEqual(frames(b.raw), ['event: sessions\ndata: {}']);
    assert.strictEqual((await req(bare, 'GET', '/api/assistant/snapshot')).status, 404);
  } finally {
    if (a) a.req.destroy();
    if (b) b.req.destroy();
    server.stop();
    bare.stop();
    svc.dispose();
  }
});

function pageRetryHarness({ post, snaps = [] }) {
  const html = fs.readFileSync(PAGE, 'utf8');
  const start = html.indexOf('  async function loadAssistant() {');
  const end = html.indexOf('  function renderAssistant() {');
  assert.ok(start > 0 && end > start, 'ENTER: the page still has loadAssistant .. retryPending before renderAssistant');
  const calls = { posts: 0, timers: [] };
  let halted = false;
  const sandbox = {
    calls,
    halt: () => { halted = true; },
    fetch: (url, opts) => {
      if (halted) return new Promise(() => {});
      if (opts && opts.method === 'POST') {
        if (++calls.posts >= 5) halted = true;
        return Promise.resolve({ status: post.status, json: async () => post.body });
      }
      const snap = snaps.length ? snaps.shift() : { ok: true, available: false, readOnly: true, acting: false, rev: 1, busy: [], entries: [] };
      return Promise.resolve({ status: 200, json: async () => snap });
    },
    setTimeout: (fn, ms) => { calls.timers.push({ fn, ms }); return calls.timers.length; },
    alert: () => {},
  };
  const src = `
    let open = null, assistantOn = false, assistantOpen = false, aSnap = null;
    let aFetching = false, aAgain = false, aFetchSeq = 0;
    let aRetryTimer = null, aRetryMs = 2000;
    let aPending = [{ id: 'pretry0001', text: 'hello', state: 'retry' }];
    const aMine = new Set(), aStopping = new Set();
    const input = { value: '', style: {} };
    function savePending() {}
    function renderList() {}
    function closeSession() {}
    function scrollDown() {}
    function renderAssistant() {}
    ${html.slice(start, end)}
    this.page = { loadAssistant, pending: () => aPending, snap: () => aSnap };
  `;
  require('node:vm').runInNewContext(src, sandbox);
  return { page: sandbox.page, calls, halt: sandbox.halt };
}

async function flush(rounds) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

test('the phone page retries a refused POST only on its backed-off timer, not on every snapshot that answers 200', async () => {
  const { page, calls, halt } = pageRetryHarness({ post: { status: 409, body: { ok: false, error: 'read-only' } } });
  await page.loadAssistant();
  await flush(50);
  const posts = calls.posts;
  halt();
  assert.strictEqual(posts, 1, 'one POST when the view turns on; a 409 followed by a 200 snapshot must not POST again at once');
  assert.deepStrictEqual(calls.timers.map((t) => t.ms), [2000]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(page.pending().map((p) => [p.id, p.state]))), [['pretry0001', 'retry']]);
});

test('the phone page takes a snapshot whose revision is lower than the one it holds as a full reload', async () => {
  const row = (id, text) => ({ id, at: SEEDED_AT, role: 'assistant', member: 'clodex', text, automation: false, requestId: null, stopped: false });
  const before = { ok: true, available: true, readOnly: false, acting: 'dry', rev: 5003, busy: [], entries: [row('e-1', 'Before the restart.')] };
  const snaps = [
    before,
    before,
    { ok: true, available: true, readOnly: false, acting: 'dry', rev: 4001, busy: [], entries: [row('e-2', 'After the restart.')] },
  ];
  const { page, halt } = pageRetryHarness({ post: { status: 200, body: { ok: true, status: 'known' } }, snaps });
  await page.loadAssistant();
  await flush(20);
  assert.strictEqual(page.snap().rev, 5003, 'ENTER: the page holds the higher revision first');
  await page.loadAssistant();
  await flush(20);
  halt();
  assert.deepStrictEqual(JSON.parse(JSON.stringify([page.snap().rev, page.snap().entries.map((e) => e.text)])), [4001, ['After the restart.']]);
});

test('a second Clodex reading the same home read-only never writes the phone revision', async () => {
  const w = world();
  seed(w.home);
  const holder = createService(w.deps());
  const reader = createService(w.deps({ lockOptions: { platform: 'darwin', ownPid: 222, probe: () => {}, identity: (pid) => LOCK_ID[pid] || null, cmdline: () => null } }));
  const file = path.join(w.home, 'phone-rev.json');
  try {
    holder.phoneSnapshot();
    await holder.setConfig({ acting: 'on' });
    holder.phoneSnapshot();
    const held = fs.readFileSync(file, 'utf8');
    const snap = reader.phoneSnapshot();
    assert.strictEqual(snap.readOnly, true, 'ENTER: the second service is read-only');
    reader.phoneSnapshot();
    assert.strictEqual(fs.readFileSync(file, 'utf8'), held);
  } finally {
    reader.dispose();
    holder.dispose();
  }
});

test('operator-rendered text never names a tool identifier: the card, a hold block, a gate refusal row, the failure sentences and a phone snapshot', async () => {
  const card = require('../operator-assistant-card.js');
  const { createHolds, createPermits } = require('../operator-assistant-holds.js');
  const { createActs } = require('../operator-assistant-acts.js');
  const { REFUSED_TEXT } = require('../operator-assistant-proc.js');
  const { rowOf } = require('../renderer/lib/assistant-console.js');
  const { callName } = require('../operator-assistant-channel.js');
  const texts = [];
  const recRoot = mkTmpRoot('aphone-card-');
  fs.mkdirSync(path.join(recRoot, 'owe', 'records'), { recursive: true });
  for (let i = 0; i < 200; i += 1) {
    const id = `owe-20261201-${String(i).padStart(4, '0').replace(/\d/g, (d) => 'abcdefghij'[d])}`;
    fs.writeFileSync(path.join(recRoot, 'owe', 'records', `${id}.md`), `id: ${id}\nscope: owe\nnode: murmur\nwriter: owe-lead\nrecorded_at: 2026-12-01T10:00:00Z\nkind: question\ntopics: ladder\ntaken_by: self\nowner: owe-lead\ndue: 2026-12-31T00:00:00Z\n\nc1 statement: Which rung ${i} of the ladder pays the most for each lap on the long track.\n`);
  }
  const brief = card.build('owe', { records, root: recRoot, now: null, brief: true }).text;
  assert.ok(/more open questions and commitments are not listed here; /.test(brief), 'ENTER: the brief card carries its overflow row');
  texts.push(brief, card.build('owe', { records, root: recRoot, now: null }).text);

  const dir = mkTmpRoot('aphone-holds-');
  const holds = createHolds({ dir, now: () => Date.parse(SEEDED_AT) });
  const notes = [];
  const acts = createActs({
    dir, mode: () => 'on', now: () => Date.parse(SEEDED_AT), mintRef: () => 'ref', resolveLead: async () => null, ticketOf: async () => null,
    deliverAsOperator: () => { throw new Error('a lead was messaged'); }, append: (x, at) => ({ at, ...x }), read: () => [], note: (x) => notes.push(x),
    answerPermission: () => ({ ok: true }), permits: createPermits({ store: () => holds, memberOf: (job) => job.seedOf, owns: () => true }), peerLink: null,
  });
  holds.sync({ key: 'n0123456789abcdef:1:alpha@7', node: null, peer: null, team: 'alpha', member: 'mm' }, [{ seat: 'alpha-hand', incarnation: 'i1', id: 'r1', tool: 'Bash', title: 'Run a command', detail: '{"command":"make"}', truncated: false, choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }], ts: 1, fingerprint: 'a'.repeat(64), answerable: true }]);
  const job = { id: 'j1', kind: 'operator', state: 'running', generation: 1, seedOf: 'mm', thread: 'mm', desk: true, sentence: 'allow #1', replyTo: 'e-20261218-0003', mandate: { node: '', team: 'alpha', teams: ['alpha'], verbs: ['answer_permission'] } };
  const result = await acts.run({ job, generation: 1, verb: 'answer_permission', args: { handle: 1, answer: 'allow' } });
  assert.deepStrictEqual([result.status, result.error.includes(callName('holds'))], ['not shown', true]);
  const gate = notes.find((x) => x.state === 'refused' && x.gate === 'not shown');
  assert.ok(gate, 'ENTER: the refusal was noted for the operator');
  texts.push(JSON.stringify(gate), JSON.stringify(rowOf({ id: 'e-1', at: SEEDED_AT, ...gate })));
  const block = holds.block(1);
  assert.ok(block, 'ENTER: the hold block was built');
  texts.push(JSON.stringify(block));

  const { TIMED_OUT_TEXT } = require('../operator-assistant-chat.js');
  texts.push(REFUSED_TEXT, TIMED_OUT_TEXT);

  const w = world();
  const log = createOplog({ dir: paths(w.home).log });
  log.append({ kind: 'hold', thread: 'clodex', ...block }, Date.parse(SEEDED_AT));
  log.append({ kind: 'answer', thread: 'clodex', job: 'operator', text: REFUSED_TEXT }, Date.parse(SEEDED_AT));
  const svc = createService(w.deps());
  try {
    const snap = svc.phoneSnapshot();
    assert.ok(snap.entries.some((e) => e.hold && e.hold.handle === 1), 'ENTER: the hold row reached the phone');
    texts.push(JSON.stringify(snap));
  } finally {
    svc.dispose();
  }
  for (const t of texts) assert.ok(!t.includes('mcp__'), `operator text names a tool identifier: ${t.slice(0, 200)}`);
});

test('the phone payload has neither the switch for own questions nor their counts, and the remote server reads no other face of the service', () => {
  const w = world({ config: { acting: 'on', asking: 'on', askingTeams: ['clodex'] } });
  const svc = createService(w.deps({ listTeams: () => ['clodex'] }));
  try {
    assert.ok(svc.state().asking.sending && 'questions' in svc.state(), 'ENTER: both are in the desktop state');
    const snap = svc.phoneSnapshot();
    assert.deepStrictEqual(Object.keys(snap).sort(), ['acting', 'available', 'busy', 'entries', 'readOnly', 'rev']);
    assert.ok(!/asking|questions/.test(JSON.stringify(snap)));
    const plain = createService(world({ config: { acting: 'on' } }).deps({ listTeams: () => ['clodex'] }));
    try { assert.deepStrictEqual(snap, plain.phoneSnapshot(), 'the same as on a host without the switch'); } finally { plain.dispose(); }
  } finally {
    svc.dispose();
  }
  const calls = new Set([...fs.readFileSync(path.join(ROOT, 'remote.js'), 'utf8').matchAll(/\bsvc\.(\w+)/g)].map((m) => m[1]));
  assert.deepStrictEqual([...calls].sort(), ['phoneOn', 'phoneSnapshot', 'stopRequest', 'submit', 'waitingInbox']);
});
