'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { mkTmpRoot, mkTmpDirIn } = require('./lib/tmp-roots');
const { turns, until } = require('./lib/poll');
const {
  RECORD_FILE, SOCKET_FILE, controlFolders, socketPathProblem, clearLeftovers, openControl, askBackgroundNode, uptimeText,
} = require('../headless-control');
const { liveHolder } = require('../headless-lock');

const REFUSED = '{"ok":false,"error":"refused"}\n';
const LISTENERS = [{ name: 'web', port: 8080, listening: true }];

function fakeTimers() {
  const armed = new Map();
  let id = 0;
  return {
    setTimer: (fn, ms) => { armed.set(++id, { fn, ms }); return id; },
    clearTimer: (h) => { armed.delete(h); },
    waits: () => [...armed.values()].map((t) => t.ms),
    fire(ms) {
      const hit = [...armed].find(([, t]) => t.ms === ms);
      assert.ok(hit, `ENTER: a ${ms} ms timer is armed, have ${[...armed.values()].map((t) => t.ms)}`);
      armed.delete(hit[0]);
      hit[1].fn();
    },
  };
}

function roots() {
  const root = mkTmpRoot('ctl-');
  const given = { userDataPath: fs.realpathSync(mkTmpDirIn(root, 'd-')), home: fs.realpathSync(mkTmpDirIn(root, 'h-')) };
  return { root, given, folders: controlFolders(given.userDataPath, given.home) };
}

async function node(t) {
  const { folders, given } = roots();
  const timers = fakeTimers();
  const stops = [];
  const control = openControl({
    folders, version: '9.9.9', pid: 4242, startedAt: 1000, now: () => 61000,
    status: () => ({ listeners: LISTENERS, sessions: 2 }),
    stop: () => { stops.push('stop'); },
    setTimer: timers.setTimer, clearTimer: timers.clearTimer,
  });
  t.after(() => { talking.forEach((s) => s.destroy()); control.release(); });
  await control.opened;
  control.publish();
  const record = JSON.parse(fs.readFileSync(folders.record, 'utf8'));
  return { control, timers, stops, record, folders, given };
}

const talking = new Set();

function talk(socket, bytes) {
  const sock = net.connect(socket);
  const heard = { text: '', closed: false, sock };
  talking.add(sock);
  sock.setEncoding('utf8');
  sock.on('data', (d) => { heard.text += d; });
  sock.on('error', () => {});
  heard.done = new Promise((resolve) => { sock.on('close', () => { heard.closed = true; resolve(heard.text); }); });
  sock.on('connect', () => { if (bytes) sock.write(bytes); });
  return heard;
}

const line = (o) => `${JSON.stringify(o)}\n`;
const good = ({ record }, op = 'status') => ({ op, incarnation: record.incarnation, key: record.key });
const STATUS = ({ record }) => line({
  ok: true, incarnation: record.incarnation, pid: 4242, version: '9.9.9', startedAt: '1970-01-01T00:00:01.000Z', uptimeMs: 60000, listeners: LISTENERS, sessions: 2,
});

async function client(given, op, over = {}) {
  const out = [];
  const err = [];
  const code = await askBackgroundNode({ op, ...given, say: (l) => out.push(l), complain: (l) => err.push(l), holder: () => null, probe: () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); }, ...over });
  return { code, out, err };
}

test('the socket path limit counts bytes and the message carries both numbers', () => {
  const rows = [
    ['darwin', `/${'a'.repeat(102)}`, null],
    ['darwin', `/${'a'.repeat(103)}`, /is 104 bytes long and the limit is 103: /],
    ['darwin', `/${'é'.repeat(52)}`, /is 105 bytes long and the limit is 103: /],
    ['linux', `/${'a'.repeat(106)}`, null],
    ['linux', `/${'a'.repeat(107)}`, /is 108 bytes long and the limit is 107: /],
  ];
  for (const [platform, socket, want] of rows) {
    const got = socketPathProblem(socket, platform);
    if (want) assert.match(got, want);
    else assert.strictEqual(got, null);
  }
});

test('the socket is mode 0600 in the tick that creates it, with no umask set, and the umask is put back', async (t) => {
  const { folders } = roots();
  const before = process.umask(0);
  let mode;
  let after;
  let control;
  try {
    control = openControl({ folders, version: '1', status: () => ({}), stop: () => {} });
    mode = fs.lstatSync(folders.socket).mode & 0o777;
    after = process.umask();
  } finally { process.umask(before); }
  t.after(() => { talking.forEach((s) => s.destroy()); control.release(); });
  await control.opened;
  assert.deepStrictEqual({ mode, after }, { mode: 0o600, after: 0 });
});

test('the record: whole content, mode 0600, a key of its own', async (t) => {
  const n = await node(t);
  const { incarnation, key, ...rest } = n.record;
  assert.deepStrictEqual(rest, {
    v: 1, mode: 'background', pid: 4242, version: '9.9.9', startedAt: '1970-01-01T00:00:01.000Z',
    data: n.folders.data, home: n.folders.home, socket: n.folders.socket,
  });
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.match(incarnation, /^[0-9a-f-]{36}$/);
  assert.strictEqual(fs.statSync(n.folders.record).mode & 0o777, 0o600);
  assert.deepStrictEqual(fs.readdirSync(n.folders.data).sort(), [RECORD_FILE, SOCKET_FILE].sort());
  const other = await node(t);
  assert.notStrictEqual(other.record.key, key);
  assert.notStrictEqual(other.record.incarnation, incarnation);
});

test('anything but a whole request with the right incarnation and key gets the same refusal and a close; the node still answers', async (t) => {
  const n = await node(t);
  const ok = good(n);
  const bad = {
    'not JSON': 'status\n',
    'null': 'null\n',
    'unknown op': line({ ...ok, op: 'restart' }),
    'an inherited name as op': line({ ...ok, op: 'constructor' }),
    'no op': line({ incarnation: ok.incarnation, key: ok.key }),
    'wrong incarnation': line({ ...ok, op: 'stop', incarnation: '0'.repeat(36) }),
    'wrong key': line({ ...ok, op: 'stop', key: '0'.repeat(64) }),
    'short key': line({ ...ok, op: 'stop', key: ok.key.slice(1) }),
    'key as a list': line({ ...ok, op: 'stop', key: [ok.key] }),
    'no key': line({ op: 'stop', incarnation: ok.incarnation }),
    'two lines': line(ok) + line(ok),
    'oversize': line({ ...ok, pad: 'x'.repeat(4096) }),
    'oversize with no line end': 'x'.repeat(4097),
  };
  for (const [what, bytes] of Object.entries(bad)) assert.strictEqual(await talk(n.folders.socket, bytes).done, REFUSED, what);
  assert.deepStrictEqual(n.stops, []);
  assert.strictEqual(await talk(n.folders.socket, line(ok)).done, STATUS(n));
  assert.deepStrictEqual(n.timers.waits(), []);
});

test('a silent client is refused after 2 s and dropped; the node still answers', async (t) => {
  const n = await node(t);
  const silent = talk(n.folders.socket, '{"op":');
  assert.strictEqual(await until(() => n.timers.waits().length === 1), true, 'ENTER: the connection is being waited for');
  assert.strictEqual(await talk(n.folders.socket, line(good(n))).done, STATUS(n));
  assert.strictEqual(silent.closed, false);
  n.timers.fire(2000);
  assert.strictEqual(await silent.done, REFUSED);
  assert.strictEqual(await talk(n.folders.socket, line(good(n))).done, STATUS(n));
});

test('open connections are bounded: the ninth is closed without an answer, and a freed place is used again', async (t) => {
  const n = await node(t);
  const held = Array.from({ length: 8 }, () => talk(n.folders.socket));
  assert.strictEqual(await until(() => n.timers.waits().length === 8), true, 'ENTER: eight connections are open');
  assert.strictEqual(await talk(n.folders.socket, line(good(n))).done, '');
  held.forEach((h) => h.sock.destroy());
  await until(() => n.timers.waits().length === 0);
  assert.strictEqual(await talk(n.folders.socket, line(good(n))).done, STATUS(n));
});

test('stop is answered first, runs once, and its connection is left open', async (t) => {
  const n = await node(t);
  const asked = talk(n.folders.socket, line(good(n, 'stop')));
  assert.strictEqual(await until(() => n.stops.length === 1), true);
  await until(() => asked.text !== '');
  await turns(5);
  assert.deepStrictEqual({ text: asked.text, closed: asked.closed, stops: n.stops, waits: n.timers.waits() }, {
    text: line({ ok: true, incarnation: n.record.incarnation, state: 'stopping' }), closed: false, stops: ['stop'], waits: [],
  });
  asked.sock.destroy();
});

test('a stop whose client is gone before the answer is not carried out', async (t) => {
  const n = await node(t);
  const gone = net.connect(n.folders.socket);
  await new Promise((resolve) => { gone.on('connect', () => gone.write(line(good(n, 'stop')), () => { gone.destroy(); })); gone.on('close', resolve); });
  assert.strictEqual(await talk(n.folders.socket, line(good(n))).done, STATUS(n));
  await turns(10);
  assert.deepStrictEqual(n.stops, []);
});

test('release removes the socket and the own record, never a record of another incarnation', async (t) => {
  const n = await node(t);
  n.control.release();
  assert.deepStrictEqual(fs.readdirSync(n.folders.data), []);
  const m = await node(t);
  const other = line({ ...m.record, incarnation: 'another' });
  fs.writeFileSync(m.folders.record, other);
  m.control.release();
  assert.deepStrictEqual(fs.readdirSync(m.folders.data), [RECORD_FILE]);
  assert.strictEqual(fs.readFileSync(m.folders.record, 'utf8'), other);
});

test('leftovers: a record and a socket are removed, anything else at the socket path is refused and kept', async (t) => {
  const { folders } = roots();
  clearLeftovers(folders);
  fs.writeFileSync(folders.record, '{}');
  const srv = net.createServer().listen(folders.socket);
  t.after(() => srv.close());
  assert.strictEqual(fs.lstatSync(folders.socket).isSocket(), true, 'ENTER: a socket file is there');
  clearLeftovers(folders);
  assert.deepStrictEqual(fs.readdirSync(folders.data), []);
  fs.writeFileSync(folders.socket, 'mine');
  assert.throws(() => clearLeftovers(folders), { message: `${folders.socket} is not a socket and was left as it is` });
  assert.strictEqual(fs.readFileSync(folders.socket, 'utf8'), 'mine');
});

test('a socket that cannot be opened rejects, and the umask is put back', async () => {
  const { folders } = roots();
  const umask = process.umask();
  const control = openControl({ folders: { ...folders, socket: path.join(folders.data, 'gone', 's') }, version: '1', status: () => ({}), stop: () => {} });
  await assert.rejects(control.opened, { code: 'EACCES' });
  assert.strictEqual(process.umask(), umask);
  control.release();
});

test('--status prints what the node answers', async (t) => {
  const n = await node(t);
  assert.deepStrictEqual(await client(n.given, 'status'), {
    code: 0, err: [], out: [
      'Clodex node running in the background, pid 4242', 'version 9.9.9, started 1970-01-01T00:00:01.000Z, up 1 min',
      `data folder: ${n.given.userDataPath}`, 'listening: web on 8080', '2 sessions',
    ],
  });
  assert.deepStrictEqual([0, 59999, 60000, 3600000, 90061000].map(uptimeText), ['0 s', '59 s', '1 min', '1 h 0 min', '1 d 1 h 1 min']);
});

test('--status and --stop without a record say so, and name a foreground node only when one is known to hold the folder', async () => {
  for (const op of ['status', 'stop']) {
    const { given, folders } = roots();
    const asked = [];
    const holder = (o) => { asked.push(o); return 77; };
    assert.deepStrictEqual(await client(given, op), { code: 1, out: [], err: ['no background node for this data folder'] });
    assert.deepStrictEqual(await client(given, op, { holder }), {
      code: 1, out: [], err: ['no background node for this data folder', 'the node on this folder (pid 77) was not started with --background: stop it from its own terminal or service'],
    });
    assert.deepStrictEqual(asked, [{ file: path.join(folders.data, 'headless.pid') }]);
    fs.writeFileSync(folders.socket, '');
    assert.deepStrictEqual((await client(given, op, { holder })).err, ['no background node for this data folder'], 'a node that is still starting in the background');
  }
});

test('the holder of the pid file is named only when its identity matches', () => {
  const holds = (content, identity) => liveHolder({ file: '/x', platform: 'darwin', fs: { readFileSync: () => content }, identity: () => identity });
  const rows = [
    ['796\nutc:A', 'utc:A', 796],
    ['796\nutc:A', 'utc:B', null],
    ['796\nutc:A', null, null],
    ['796', 'utc:A', null],
    ['', null, null],
  ];
  for (const [content, identity, want] of rows) assert.strictEqual(holds(content, identity), want, JSON.stringify([content, identity]));
  assert.strictEqual(liveHolder({ file: '/no/such/file', identity: () => 'utc:A' }), null);
});

test('a record of another folder, and a file that is no record, are refused by both commands and left alone', async (t) => {
  const n = await node(t);
  const other = roots();
  for (const op of ['status', 'stop']) {
    fs.copyFileSync(n.folders.record, other.folders.record);
    assert.deepStrictEqual(await client(other.given, op), {
      code: 1, out: [], err: [`the record in this data folder is of another folder (data folder ${n.folders.data}, Clodex home ${n.folders.home}): nothing was changed`],
    });
    assert.strictEqual((await client({ ...n.given, home: other.given.home }, op)).code, 1, 'the same data folder with another home');
    fs.writeFileSync(other.folders.record, '{"v":1}');
    assert.deepStrictEqual((await client(other.given, op)).err, ['the record of the background node cannot be read (not a record): nothing was changed']);
    assert.strictEqual(fs.readFileSync(other.folders.record, 'utf8'), '{"v":1}');
    for (const pid of [0, -1]) {
      fs.writeFileSync(other.folders.record, line({ ...n.record, data: other.folders.data, home: other.folders.home, socket: other.folders.socket, pid }));
      assert.deepStrictEqual((await client(other.given, op)).err, ['the record of the background node cannot be read (not a record): nothing was changed'], `pid ${pid}`);
    }
  }
  assert.deepStrictEqual(n.stops, []);
});

test('a data folder given through a symbolic link is the same folder', async (t) => {
  const n = await node(t);
  const link = path.join(path.dirname(n.folders.data), 'link');
  fs.symlinkSync(n.folders.data, link);
  assert.strictEqual((await client({ ...n.given, userDataPath: link }, 'status')).code, 0);
});

test('a record nothing answers for is stale: both commands name its pid and change nothing', async (t) => {
  const n = await node(t);
  const record = fs.readFileSync(n.folders.record, 'utf8');
  n.control.release();
  fs.writeFileSync(n.folders.record, record);
  for (const op of ['status', 'stop']) {
    assert.deepStrictEqual(await client(n.given, op), {
      code: 1, out: [], err: ['stale: the node this folder records (pid 4242) is not answering, nothing listens on its socket; nothing was changed'],
    });
    assert.strictEqual(fs.readFileSync(n.folders.record, 'utf8'), record);
  }
});

test('a key the node does not accept is a refusal, not a stop', async (t) => {
  const n = await node(t);
  fs.writeFileSync(n.folders.record, line({ ...n.record, key: 'f'.repeat(64) }));
  for (const op of ['status', 'stop']) {
    assert.deepStrictEqual(await client(n.given, op), {
      code: 1, out: [], err: ['refused: the node on this folder does not accept the record found here; nothing was changed'],
    });
  }
  assert.deepStrictEqual(n.stops, []);
});

async function puppet(t) {
  const { given, folders } = roots();
  const record = { v: 1, mode: 'background', incarnation: 'i', pid: 4242, version: '1', startedAt: 'x', data: folders.data, home: folders.home, socket: folders.socket, key: 'k' };
  const p = { given, folders, record, act: () => {} };
  const srv = net.createServer((sock) => { sock.on('error', () => {}); p.act(sock); });
  await new Promise((resolve) => { srv.listen(folders.socket, resolve); });
  t.after(() => srv.close());
  p.write = (over = {}) => fs.writeFileSync(folders.record, line({ ...record, ...over }));
  p.write();
  return p;
}

test('a socket that accepts and gives no answer, another answer, or a close is not answering', async (t) => {
  const p = await puppet(t);
  const want = { code: 1, out: [], err: ['not answering: the node (pid 4242) gave no answer; this command changed nothing'] };
  for (const op of ['status', 'stop']) {
    p.act = (sock) => sock.destroy();
    assert.deepStrictEqual(await client(p.given, op), want, 'close');
    p.act = (sock) => sock.write(line({ ok: true, incarnation: 'another' }));
    assert.deepStrictEqual(await client(p.given, op), want, 'another incarnation');
    p.act = (sock) => sock.write('what\n');
    assert.deepStrictEqual(await client(p.given, op), want, 'no JSON');
    const timers = fakeTimers();
    let accepted = false;
    p.act = () => { accepted = true; };
    const waiting = client(p.given, op, timers);
    await until(() => accepted);
    timers.fire(5000);
    assert.deepStrictEqual(await waiting, want, 'silence');
  }
});

test('--stop: exit 0 only when the connection closed after the answer and the record is gone or of another incarnation', async (t) => {
  const p = await puppet(t);
  const stopped = { code: 0, out: ['Clodex node stopped, pid 4242'], err: [] };
  const rows = [
    ['record gone', () => fs.unlinkSync(p.folders.record), stopped],
    ['a new node', () => p.write({ incarnation: 'next' }), stopped],
    ['record kept', () => {}, { code: 1, out: [], err: ['not confirmed: the node (pid 4242) closed the connection and its record is still there'] }],
    ['record unreadable', () => fs.writeFileSync(p.folders.record, '{'), { code: 1, out: [], err: ['not confirmed: the node (pid 4242) closed the connection and its record is still there'] }],
  ];
  for (const [what, end, want] of rows) {
    p.write();
    let ended = false;
    p.act = (sock) => sock.write(line({ ok: true, incarnation: 'i', state: 'stopping' }), () => {
      turns(5).then(() => { end(); ended = true; sock.destroy(); });
    });
    const got = await client(p.given, 'stop');
    assert.strictEqual(ended, true, `${what}: the command waited for the end`);
    assert.deepStrictEqual(got, want, what);
  }
});

async function stoppedPuppet(t) {
  const p = await puppet(t);
  p.act = (sock) => sock.write(line({ ok: true, incarnation: 'i', state: 'stopping' }), () => {
    turns(5).then(() => { fs.unlinkSync(p.folders.record); sock.destroy(); });
  });
  return p;
}

for (const via of ['holder', 'probe']) {
  test(`--stop: the record gone and the connection closed, exit 0 only when the ${via} says the process has ended`, async (t) => {
    const p = await stoppedPuppet(t);
    const timers = fakeTimers();
    let aliveFor = via === 'holder' ? 4 : 3;
    let asked = 0;
    const alive = () => { asked += 1; return aliveFor-- > 0; };
    const over = via === 'holder'
      ? { holder: () => (alive() ? 4242 : null) }
      : { probe: () => { if (!alive()) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); } };
    let done = false;
    const waiting = client(p.given, 'stop', { ...timers, ...over }).then((got) => { done = true; return got; });
    const before = via === 'holder' ? 1 : 0;
    for (let poll = 1; poll <= 3; poll++) {
      assert.strictEqual(await until(() => timers.waits().includes(50)), true, `ENTER: poll ${poll}`);
      assert.deepStrictEqual({ asked: asked - before, done, waits: timers.waits() }, { asked: poll, done: false, waits: [30000, 50] });
      timers.fire(50);
    }
    assert.deepStrictEqual(await waiting, { code: 0, out: ['Clodex node stopped, pid 4242'], err: [] });
    assert.deepStrictEqual({ asked: asked - before, waits: timers.waits() }, { asked: 4, waits: [] });
  });
}

test('--stop: a process that never ends after its record is gone is still stopping, exit 3, on the one deadline', async (t) => {
  const p = await stoppedPuppet(t);
  const timers = fakeTimers();
  const waiting = client(p.given, 'stop', { ...timers, holder: () => 4242 });
  assert.strictEqual(await until(() => timers.waits().includes(50)), true, 'ENTER: it polls');
  assert.deepStrictEqual(timers.waits(), [30000, 50]);
  timers.fire(30000);
  assert.deepStrictEqual(await waiting, { code: 3, out: [], err: ['still stopping: the node (pid 4242) has not ended within 30 s'] });
  assert.deepStrictEqual(timers.waits(), []);
});

test('--stop: the pid file is read before the stop, so the holder is asked about this node after the file is gone', async (t) => {
  const p = await stoppedPuppet(t);
  const file = path.join(p.folders.data, 'headless.pid');
  fs.writeFileSync(file, '4242\nutc:A');
  p.act = ((act) => (sock) => { fs.unlinkSync(file); act(sock); })(p.act);
  const read = [];
  const holder = (o) => { read.push(o.fs.readFileSync(o.file)); return read.length < 2 ? 4242 : null; };
  assert.strictEqual((await client(p.given, 'stop', { holder })).code, 0);
  assert.strictEqual(fs.existsSync(file), false, 'ENTER: the pid file is gone');
  assert.deepStrictEqual(read, ['4242\nutc:A', '4242\nutc:A']);
});

test('--stop: exit 3 with the pid when the wait runs out', async (t) => {
  const n = await node(t);
  const timers = fakeTimers();
  const waiting = client(n.given, 'stop', timers);
  assert.strictEqual(await until(() => timers.waits().includes(30000)), true, 'ENTER: the node said it is stopping');
  assert.deepStrictEqual(timers.waits(), [30000]);
  timers.fire(30000);
  assert.deepStrictEqual(await waiting, { code: 3, out: [], err: ['still stopping: the node (pid 4242) has not ended within 30 s'] });
  assert.strictEqual(fs.existsSync(n.folders.record), true);
});
