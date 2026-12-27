'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const { createWebHost } = require('../web-host');
const { createSessionManager } = require('../session-manager');
const { registerIpcHandlers } = require('../ipc-handlers');
const { speakable } = require('../speakable');
const { createEngine } = require('./lib/engine-isolation');
const { mk } = require('./lib/session-fixtures');
const { mkTmpRoot } = require('./lib/tmp-roots');

const REPLY = 'The violet heron landed on the north pier.';
const HEX32 = /^[0-9a-f]{32}$/;

function recordingLog() {
  const lines = [];
  const add = (...a) => { lines.push(a.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ')); };
  return { lines, info: add, warn: add, error: add, debug: add };
}

const ownerFile = (dir) => path.join(dir, 'speech-owner.json');

async function rig(t, dir = mkTmpRoot('clx-page-speech-')) {
  const log = recordingLog();
  const manager = mk({ log });
  for (const [name, workspaceId] of [['seatA', 'ws-a'], ['seatB', 'ws-a'], ['seatC', 'ws-b']]) {
    manager.sessions.set(name, { name, workspaceId, agentType: 'claude' });
  }
  const web = createWebHost({
    engine: { manager, stores: {} }, log, port: 0, host: '127.0.0.1', userDataPath: dir,
  });
  await web.listened;
  t.after(() => web.close());
  const tokens = [];
  const page = (workspaceId = 'ws-a') => {
    const ws = new EventEmitter();
    const frames = [];
    Object.assign(ws, {
      OPEN: 1, readyState: 1,
      send: (raw) => frames.push(JSON.parse(raw)),
      close: () => { ws.readyState = 2; },
    });
    web._wss.emit('connection', ws, { headers: {}, socket: { remoteAddress: '127.0.0.1' } });
    const frame = (f) => ws.emit('message', JSON.stringify(f));
    frame({ t: 'hello', workspaceId });
    const conn = [...web._workspaceConns.get(workspaceId)].pop();
    let seq = 0;
    const own = async (payload) => {
      const id = `q${++seq}`;
      frame({ t: 'invoke', id, channel: 'speech:own', args: [payload] });
      await new Promise((res) => { setImmediate(res); });
      const reply = frames.find((f) => f.t === 'reply' && f.id === id);
      assert.strictEqual(reply.ok, true, reply.error);
      if (reply.value.token) tokens.push(reply.value.token);
      return reply.value;
    };
    return {
      conn, frames, own,
      visible: (v) => frame({ t: 'visible', visible: v }),
      focus: (name) => frame({ t: 'send', channel: 'session:focused', args: [name] }),
      leave: () => { ws.readyState = 3; ws.emit('close'); },
      events: (channel) => frames.filter((f) => f.t === 'event' && f.channel === channel).map((f) => f.args),
    };
  };
  const ready = async (seat = 'seatA', workspaceId = 'ws-a') => {
    const p = page(workspaceId);
    p.token = (await p.own({ action: 'claim' })).token;
    p.visible(true);
    p.focus(seat);
    return p;
  };
  const unlogged = () => {
    assert.ok(log.lines.some((l) => l.includes('web host listening')), 'ENTER: the log is recorded');
    for (const secret of [REPLY, ...tokens]) assert.deepStrictEqual(log.lines.filter((l) => l.includes(secret)), []);
  };
  return { dir, web, manager, log, page, ready, unlogged, offer: (name = 'seatA') => web.speech.offer(name, REPLY) };
}

test('claim: a new token each time, the previous owner is told once that speech moved, its old token is dead', async (t) => {
  const r = await rig(t);
  const a = r.page();
  const b = r.page('ws-b');
  const first = await a.own({ action: 'claim' });
  assert.strictEqual(first.ok, true);
  assert.match(first.token, HEX32);
  const second = await b.own({ action: 'claim' });
  assert.match(second.token, HEX32);
  assert.notStrictEqual(second.token, first.token);
  assert.deepStrictEqual(a.events('speech-owner'), [[{ own: false, reason: 'moved' }]]);
  assert.deepStrictEqual(b.events('speech-owner'), []);
  assert.deepStrictEqual(await a.own({ action: 'resume', token: first.token }), { ok: false });
  const third = await b.own({ action: 'claim' });
  assert.notStrictEqual(third.token, second.token);
  assert.deepStrictEqual(b.events('speech-owner'), [], 'claiming again tells the claimer nothing');
  assert.strictEqual(a.events('speech-owner').length, 1, 'a page that is no longer an owner is not told again');
  r.unlogged();
});

test('resume: the current token makes a second connection an owner', async (t) => {
  const r = await rig(t);
  const { token } = await r.page().own({ action: 'claim' });
  const tab = r.page();
  tab.visible(true);
  tab.focus('seatA');
  assert.strictEqual(r.offer(), false, 'ENTER: not an owner before resuming');
  assert.deepStrictEqual(await tab.own({ action: 'resume', token }), { ok: true });
  assert.strictEqual(r.offer(), true);
  assert.strictEqual(tab.events('speak').length, 1);
  r.unlogged();
});

test('resume: anything but the current token is refused and adds no owner', async (t) => {
  const r = await rig(t);
  const tab = r.page();
  tab.visible(true);
  tab.focus('seatA');
  for (const token of [undefined, null, '', 'null']) {
    assert.deepStrictEqual(await tab.own({ action: 'resume', token }), { ok: false }, `no token minted yet: ${token}`);
  }
  const { token } = await r.page().own({ action: 'claim' });
  const wrong = (token[0] === '0' ? '1' : '0') + token.slice(1);
  for (const given of [wrong, 7, token.slice(1), `${token}0`, 'é'.repeat(32), 'é'.repeat(16), [token], null, undefined]) {
    assert.deepStrictEqual(await tab.own({ action: 'resume', token: given }), { ok: false }, `${given}`);
  }
  assert.strictEqual(r.offer(), false);
  assert.deepStrictEqual(tab.events('speak'), []);
  r.unlogged();
});

test('release: an owner clears the token and the other owners hear off; a non-owner changes nothing', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  const tab = r.page();
  await tab.own({ action: 'resume', token: a.token });
  const stranger = r.page();
  assert.deepStrictEqual(await stranger.own({ action: 'release' }), { ok: true });
  assert.deepStrictEqual(a.events('speech-owner'), []);
  assert.strictEqual(r.offer(), true, 'the owner still speaks after a stranger released');
  assert.deepStrictEqual(await tab.own({ action: 'resume', token: a.token }), { ok: true }, 'and the token still resumes');

  assert.deepStrictEqual(await a.own({ action: 'release' }), { ok: true });
  assert.deepStrictEqual(tab.events('speech-owner'), [[{ own: false, reason: 'off' }]]);
  assert.deepStrictEqual(a.events('speech-owner'), []);
  assert.deepStrictEqual(stranger.events('speech-owner'), []);
  assert.strictEqual(r.offer(), false);
  assert.deepStrictEqual(await tab.own({ action: 'resume', token: a.token }), { ok: false });
  r.unlogged();
});

test('a connection without terminal rights is refused every action and changes nothing', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  const own = r.web._handlers.get('speech:own');
  const b = r.page();
  b.conn.authed = false;
  for (const payload of [{ action: 'claim' }, { action: 'resume', token: a.token }, { action: 'release' }]) {
    assert.deepStrictEqual(own(b.conn.senderToken, payload), { ok: false }, payload.action);
  }
  assert.strictEqual(r.offer(), true, 'the owner is still the owner');
  assert.deepStrictEqual(a.events('speech-owner'), []);
  a.conn.authed = false;
  assert.deepStrictEqual(own(a.conn.senderToken, { action: 'release' }), { ok: false });
  assert.strictEqual(r.offer(), false, 'an owner that lost the right hears nothing');
  a.conn.authed = true;
  assert.strictEqual(r.offer(), true);
  r.unlogged();
});

test('any other action is refused, and so is a sender with no connection', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  for (const payload of [undefined, null, 'claim', {}, { action: 'steal' }, { action: ['claim'] }]) {
    assert.deepStrictEqual(await a.own(payload), { ok: false }, JSON.stringify(payload));
  }
  assert.deepStrictEqual(r.web._handlers.get('speech:own')({ sender: {} }, { action: 'claim', conn: a.conn }), { ok: false });
  assert.strictEqual(r.offer(), true);
});

test('without a web host the channel answers ok false', () => {
  const handlers = new Map();
  registerIpcHandlers({ handle: (ch, fn) => handlers.set(ch, fn), on: () => {}, log: recordingLog() });
  assert.deepStrictEqual(handlers.get('speech:own')({ sender: {} }, { action: 'claim' }), { ok: false });
});

test('offer: the owner page showing the seat gets each reply once, numbered from 1', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  assert.strictEqual(r.offer(), true);
  assert.deepStrictEqual(a.events('speak'), [[{ session: 'seatA', text: 'The violet heron landed on the north pier.', n: 1 }]]);
  assert.strictEqual(r.offer(), true);
  assert.deepStrictEqual(a.events('speak')[1], [{ session: 'seatA', text: 'The violet heron landed on the north pier.', n: 2 }]);
  assert.strictEqual(a.events('speak').length, 2);
  r.unlogged();
});

test('offer: text is cut at 700 characters', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  r.web.speech.offer('seatA', 'x'.repeat(900));
  assert.strictEqual(a.events('speak')[0][0].text.length, 700);
});

const SILENT = [
  ['the owner never reported visibility', async (r) => { const p = r.page(); await p.own({ action: 'claim' }); p.focus('seatA'); return p; }],
  ['its last report was not visible', async (r) => { const p = await r.ready(); p.visible(false); return p; }],
  ['its visibility report carries no value', async (r) => { const p = await r.ready(); p.visible(undefined); return p; }],
  ['it shows another seat', async (r) => r.ready('seatB')],
  ['it shows no seat', async (r) => { const p = await r.ready(); p.focus(null); return p; }],
  ['it never reported a seat', async (r) => { const p = r.page(); await p.own({ action: 'claim' }); p.visible(true); return p; }],
  ['it is on another workspace', async (r) => r.ready('seatA', 'ws-b')],
  ['nobody owns speech', async (r) => { const p = r.page(); p.visible(true); p.focus('seatA'); return p; }],
  ['the seat is gone', async (r) => { const p = await r.ready(); r.manager.sessions.delete('seatA'); return p; }],
  ['its socket is closing', async (r) => { const p = await r.ready(); p.conn.ws.close(); return p; }],
];

for (const [why, arrange] of SILENT) {
  test(`offer: false and nothing sent when ${why}`, async (t) => {
    const r = await rig(t);
    const p = await arrange(r);
    assert.strictEqual(r.offer(), false);
    assert.deepStrictEqual(p.events('speak'), []);
    r.unlogged();
  });
}

test('offer: enabled on A, B in use on the seat: a turn that ends is silent on both and is not sent later', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  a.visible(false);
  const b = r.page();
  b.visible(true);
  b.focus('seatA');
  assert.strictEqual(r.offer(), false);
  assert.deepStrictEqual(b.events('speak'), []);
  a.visible(true);
  assert.deepStrictEqual(a.events('speak'), [], 'the missed reply is not queued');
  assert.strictEqual(r.offer(), true);
  assert.deepStrictEqual(a.events('speak').map(([ev]) => ev.n), [1]);
  assert.deepStrictEqual(b.events('speak'), []);
  r.unlogged();
});

test('offer: of two owner tabs only the one that reported itself visible last gets the reply', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  const tab = r.page();
  await tab.own({ action: 'resume', token: a.token });
  tab.focus('seatA');
  tab.visible(true);
  assert.strictEqual(r.offer(), true);
  assert.deepStrictEqual([a.events('speak').length, tab.events('speak').length], [0, 1]);
  a.visible(true);
  assert.strictEqual(r.offer(), true);
  assert.deepStrictEqual([a.events('speak').length, tab.events('speak').length], [1, 1]);
  r.unlogged();
});

test('a focus report stamps only its own connection and still moves the host-wide record', async (t) => {
  const r = await rig(t);
  const a = await r.ready('seatA');
  const b = r.page();
  b.focus('seatB');
  assert.deepStrictEqual([a.conn.focusedSession, b.conn.focusedSession], ['seatA', 'seatB']);
  assert.strictEqual(r.manager._focusedSession, 'seatB');
  assert.strictEqual(r.offer(), true);
});

test('a disconnect transfers nothing, and the same browser resumes with its token', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  const b = r.page();
  b.visible(true);
  b.focus('seatA');
  a.conn.ws.readyState = 1;
  a.conn.ws.emit('close');
  assert.strictEqual(r.offer(), false, 'the detached connection left the owner set');
  a.leave();
  assert.deepStrictEqual([a.events('speak'), b.events('speak'), b.events('speech-owner')], [[], [], []]);
  const back = r.page();
  assert.deepStrictEqual(await back.own({ action: 'resume', token: a.token }), { ok: true });
  back.visible(true);
  back.focus('seatA');
  assert.strictEqual(r.offer(), true);
  assert.deepStrictEqual([back.events('speak').length, b.events('speak').length], [1, 0]);
  r.unlogged();
});

test('close empties the owners and leaves the owner file', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  r.web.close();
  assert.deepStrictEqual(r.web._handlers.get('speech:own')(a.conn.senderToken, { action: 'claim' }), { ok: false }, 'a frame that arrives after close claims nothing');
  a.conn.ws.readyState = 1;
  assert.strictEqual(r.offer(), false, 'the owner set is empty');
  assert.strictEqual(fs.existsSync(ownerFile(r.dir)), true);
  r.unlogged();
});

function speakingManager({ settings = { speakReplies: false }, page = true } = {}) {
  const offered = [];
  const local = [];
  const log = recordingLog();
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    INJECT_SPEAKING_STALE_MS: 3000,
    log,
    getUiSettings: () => ({ get: () => settings }),
    speaker: {
      speak: (text) => { local.push(text); return true; },
      stop: () => false, interruptForRecorder: () => false, isSpeaking: () => false, stopFor: () => false,
    },
    pageSpeech: () => (page ? { offer: (...a) => { offered.push(a); return true; } } : null),
  });
  const m = new SessionManager();
  m._broadcast = () => {};
  m.sessions = new Map([
    ['seatA', { name: 'seatA', agentType: 'claude', workspaceId: 'ws1' }],
    ['shell', { name: 'shell', agentType: null, workspaceId: 'ws1' }],
  ]);
  return { m, offered, local, log };
}

const LONG = `Look at \`x\` first.\n\n${'A sentence about the pier. '.repeat(60)}`;
const TURNS = [
  { why: 'speakReplies is off', offers: [['seatA', 'The violet heron landed on the north pier.']] },
  { why: 'speakReplies is on', settings: { speakReplies: true }, offers: [['seatA', 'The violet heron landed on the north pier.']] },
  { why: 'another seat holds the microphone', arrange: (m) => m._setMicTarget('other'), offers: [['seatA', 'The violet heron landed on the north pier.']] },
  { why: 'a recording is recent', arrange: (m) => m.noteVoiceRecording('seatA'), offers: [] },
  { why: 'the text is unspeakable', text: '```\ncode only\n```', offers: [] },
  { why: 'the turn is not over', turnEnd: false, offers: [] },
  { why: 'the text is empty', text: '', offers: [] },
  { why: 'the seat is a shell', seat: 'shell', offers: [] },
];

for (const { why, settings, arrange, seat = 'seatA', text = REPLY, turnEnd = true, offers } of TURNS) {
  test(`_maybeSpeak with a web host, ${why}: ${offers.length ? 'offers the reply' : 'offers nothing'}, the node speaker is silent`, () => {
    const { m, offered, local, log } = speakingManager({ settings });
    if (arrange) arrange(m);
    m._maybeSpeak(seat, text, turnEnd);
    assert.deepStrictEqual(offered, offers);
    assert.deepStrictEqual(local, []);
    assert.deepStrictEqual(log.lines.filter((l) => l.includes(REPLY)), []);
  });
}

test('_maybeSpeak offers exactly what speakable makes of the reply', () => {
  const { m, offered, local } = speakingManager();
  m._maybeSpeak('seatA', LONG, true);
  assert.notStrictEqual(speakable(LONG), LONG, 'ENTER: speakable changes this text');
  assert.deepStrictEqual(offered, [['seatA', speakable(LONG)]]);
  assert.deepStrictEqual(local, []);
});

test('_maybeSpeak with no web host behind the getter speaks locally as before', () => {
  const { m, offered, local } = speakingManager({ settings: { speakReplies: true }, page: false });
  m.noteFocusedSession('seatA');
  m._maybeSpeak('seatA', REPLY, true);
  assert.deepStrictEqual(local, [REPLY]);
  assert.deepStrictEqual(offered, []);
});

test('a turn that ends reaches the owner page through the real manager and host', async (t) => {
  const r = await rig(t);
  const a = await r.ready();
  const SessionManager = createSessionManager({
    knownSkillNames: () => [], INJECT_SPEAKING_STALE_MS: 3000, log: r.log, pageSpeech: () => r.web.speech,
  });
  const m = new SessionManager();
  m.sessions = r.manager.sessions;
  m._maybeSpeak('seatA', REPLY, true);
  m._maybeSpeak('seatB', REPLY, true);
  assert.deepStrictEqual(a.events('speak'), [[{ session: 'seatA', text: 'The violet heron landed on the north pier.', n: 1 }]]);
  r.unlogged();
});

test('seams.pageSpeech reaches the manager and is read per turn', () => {
  const tmp = mkTmpRoot('clx-page-speech-eng-');
  const offered = [];
  let host = null;
  const eng = createEngine({
    userDataPath: tmp, log: recordingLog(),
    seams: { noSeed: true, registryDir: path.join(tmp, 'h'), pageSpeech: () => host },
  });
  try {
    eng.manager.sessions.set('seatA', { name: 'seatA', agentType: 'claude', workspaceId: 'ws1' });
    eng.manager._maybeSpeak('seatA', REPLY, true);
    host = { offer: (...a) => offered.push(a) };
    eng.manager._maybeSpeak('seatA', REPLY, true);
    assert.deepStrictEqual(offered, [['seatA', REPLY]]);
  } finally {
    eng.manager.sessions.delete('seatA');
    eng.shutdown();
  }
});

test('headless-main supplies the seam only while the web host is listening; the desktop supplies none', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const seam = /pageSpeech:\s*(\(\)\s*=>.*),\n/.exec(src('headless-main.js'))[1];
  const dep = (webHost) => new Function('webHost', `return ${seam};`)(webHost)();
  const speech = {};
  assert.strictEqual(dep({ info: { port: 1 }, speech }), speech);
  assert.strictEqual(dep({ info: null, speech }), null);
  assert.strictEqual(dep(null), null);
  assert.doesNotMatch(src('main.js'), /pageSpeech/);
});

test('restart: a new host on the same folder resumes the claimed token and no other', async (t) => {
  const r = await rig(t);
  const { token } = await r.page().own({ action: 'claim' });
  r.web.close();
  const next = await rig(t, r.dir);
  assert.deepStrictEqual(await next.page().own({ action: 'resume', token: 'f'.repeat(32) }), { ok: false });
  assert.deepStrictEqual(await next.page().own({ action: 'resume', token }), { ok: true });
});

test('the owner file holds only the hash, mode 0600', async (t) => {
  const r = await rig(t);
  const { token } = await r.page().own({ action: 'claim' });
  const text = fs.readFileSync(ownerFile(r.dir), 'utf8');
  const saved = JSON.parse(text);
  assert.deepStrictEqual(Object.keys(saved), ['sha256']);
  assert.match(saved.sha256, /^[0-9a-f]{64}$/);
  assert.strictEqual(fs.statSync(ownerFile(r.dir)).mode & 0o777, 0o600);
  assert.strictEqual(text.includes(token), false);
  assert.deepStrictEqual(fs.readdirSync(r.dir).filter((f) => f.startsWith('speech-owner')), ['speech-owner.json']);
});

test('release removes the owner file; a new host refuses the old token', async (t) => {
  const r = await rig(t);
  const a = r.page();
  const { token } = await a.own({ action: 'claim' });
  assert.strictEqual(fs.existsSync(ownerFile(r.dir)), true, 'ENTER: the claim wrote the file');
  await a.own({ action: 'release' });
  assert.strictEqual(fs.existsSync(ownerFile(r.dir)), false);
  const next = await rig(t, r.dir);
  assert.deepStrictEqual(await next.page().own({ action: 'resume', token }), { ok: false });
});

for (const [label, text, fragment] of [
  ['not JSON', 'violet-heron{', 'violet-heron'],
  ['a number for the hash', '{ "sha256": 5, "note": "amber-otter" }', 'amber-otter'],
  ['a 63-character hash', '{ "sha256": "abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabc" }',
    'abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabc'],
]) {
  test(`a malformed owner file (${label}): no owner, file untouched, one log line without its text`, async (t) => {
    const dir = mkTmpRoot('clx-page-speech-');
    fs.writeFileSync(ownerFile(dir), text);
    const r = await rig(t, dir);
    assert.deepStrictEqual(await r.page().own({ action: 'resume', token: 'a'.repeat(32) }), { ok: false });
    assert.strictEqual(fs.readFileSync(ownerFile(dir), 'utf8'), text);
    const said = r.log.lines.filter((l) => l.includes('speech-owner'));
    assert.strictEqual(said.length, 1);
    assert.strictEqual(said[0].includes(fragment), false);
  });
}

test('a failed write of a new claim leaves no owner on disk for a restart', async (t) => {
  const r = await rig(t);
  const first = await r.page().own({ action: 'claim' });
  assert.strictEqual(fs.existsSync(ownerFile(r.dir)), true, 'ENTER: the first claim wrote the file');
  const broken = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); });
  const second = await r.page().own({ action: 'claim' });
  assert.strictEqual(second.ok, true);
  broken.mock.restore();
  const next = await rig(t, r.dir);
  assert.deepStrictEqual(await next.page().own({ action: 'resume', token: first.token }), { ok: false });
  assert.deepStrictEqual(await next.page().own({ action: 'resume', token: second.token }), { ok: false });
});

test('a failed write keeps the claim in memory and logs one line with no secret', async (t) => {
  const r = await rig(t);
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EROFS'), { code: 'EROFS' }); });
  const got = await r.page().own({ action: 'claim' });
  assert.strictEqual(got.ok, true);
  assert.deepStrictEqual(await r.page().own({ action: 'resume', token: got.token }), { ok: true });
  assert.deepStrictEqual(r.log.lines.filter((l) => l.includes('speech-owner')), ['web speech-owner.json could not be written: EROFS']);
  assert.deepStrictEqual(fs.readdirSync(r.dir).filter((f) => f.startsWith('speech-owner')), []);
  r.unlogged();
});
