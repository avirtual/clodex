'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { SPEECH, SPEECH_NONE, speechWatch, JOURNEY, JOURNEY_END, SESSION_SHELL, TYPED_FILE, TYPED_COMMAND, TYPED_PROOF, SHOWN_PROOF, pageLine, missedTarget } = require('../scripts/web-smoke.js');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'web-smoke.js'), 'utf8');
const sh = (cwd, args, opts = {}) => execFileSync('/bin/sh', args, { cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', ...opts });

test('the journey has the steps written here, in this order', () => {
  assert.deepStrictEqual(JOURNEY.map((s) => s.name), [
    'fill in New Session', 'press Create', 'type a command', 'read its output',
  ]);
  assert.deepStrictEqual(JOURNEY_END.map((s) => s.name), ['delete the session', 'shell process gone']);
  assert.deepStrictEqual(SRC.match(/^.*(?:const trip =|runSteps\(').*$/gm).map((l) => l.trim()), [
    'const trip = { inPage, waitVisible, press, send, reload, work };',
    "if (!failures.length) await runSteps('journey', JOURNEY, trip);",
    "if (!failures.length) await runSteps('speech', SPEECH, trip);",
    "await runSteps('phone', PHONE, { load: phone.load, inPage: phone.inPage });",
    "if (!failures.length) await runSteps('journey', JOURNEY_END, trip);",
  ], 'the phone page is read while the shell session lives, and both journey halves share the pid');
  for (const s of [...JOURNEY, ...JOURNEY_END]) assert.strictEqual(typeof s.run, 'function', s.name);
});

test('the speech check silences every utterance before the browser gets it, and keeps the page socket', () => {
  const given = [];
  class SpeechSynthesis { speak(u) { given.push(u.volume); } }
  class WebSocket { constructor(url) { this.url = url; } }
  const win = { SpeechSynthesis, WebSocket };
  speechWatch(win);
  const utterance = { text: 'line', volume: 1, voice: { name: 'Daniel', localService: true }, addEventListener() {} };
  new win.SpeechSynthesis().speak(utterance);
  assert.deepStrictEqual(given, [0]);
  assert.deepStrictEqual(win.__webSmoke.spoken, [{ text: 'line', volume: 0, voice: 'Daniel', local: true }]);
  const socket = new win.WebSocket('ws://x/');
  assert.ok(win.__webSmoke.socket === socket && socket.url === 'ws://x/');
  const at = ["send('Page.addScriptToEvaluateOnNewDocument', { source: `(${speechWatch})(window)` });", 'await load(WELCOME_BOUND_MS);'].map((s) => SRC.indexOf(s));
  assert.ok(at[0] > 0 && at[0] < at[1], 'it is in place before the page loads');
});

test('the speech check learns from the page socket that speech was resumed, and keeps no token', () => {
  const sent = [];
  const listeners = [];
  class WebSocket { send(data) { sent.push(data); } addEventListener(type, fn) { listeners.push([type, fn]); } }
  const win = { WebSocket };
  speechWatch(win);
  const socket = new win.WebSocket('ws://x/');
  const frames = [
    { t: 'invoke', id: 3, channel: 'speech:own', args: [{ action: 'claim' }] },
    { t: 'invoke', id: 4, channel: 'speech:own', args: [{ action: 'resume', token: 'made-up' }] },
  ].map((f) => JSON.stringify(f));
  for (const f of frames) socket.send(f);
  assert.deepStrictEqual(sent, frames);
  assert.deepStrictEqual(listeners.map(([type]) => type), ['message']);
  const reply = (id, ok) => listeners[0][1]({ data: JSON.stringify({ t: 'reply', id, ok: true, value: { ok } }) });
  reply(3, true);
  assert.strictEqual(win.__webSmoke.resumed, null);
  reply(4, false);
  assert.strictEqual(win.__webSmoke.resumed, false);
  reply(4, true);
  assert.deepStrictEqual({ ...win.__webSmoke, socket: null }, { socket: null, resumed: true, spoken: [], events: [] });
});

test('the speech check after the page loaded again neither opens Preferences nor reads the voice list', () => {
  const parts = ['async function speakAfterReload(', 'async function deliverReply(', 'function speechHeard('].map((head) => {
    const at = SRC.indexOf(`\n${head}`);
    assert.ok(at > 0, `ENTER: ${head} is found`);
    return SRC.slice(at, SRC.indexOf('\n}\n', at));
  });
  assert.doesNotMatch(parts.join('\n'), /getVoices|readSpeech|speechState|pickMenu|SPEECH_TICK/);
});

test('the speech check reads the text the page shows without an on-device voice', () => {
  assert.strictEqual(SPEECH_NONE, 'Speech is not available in this browser: it has no voice that runs on this device.');
  assert.strictEqual(SPEECH_NONE, require('../renderer/lib/web-speech').TEXT.unavailable);
  assert.deepStrictEqual(SPEECH.map((s) => s.name), ['open Preferences at Spoken replies', 'tick the box and hear a reply', 'load the page again and hear its first reply']);
});

test('the delete step presses nothing while the note of the empty list still holds the row down', async () => {
  const trip = (note) => {
    const pressed = [];
    return {
      pressed,
      press: async (sel, text = null, button = 'left') => { pressed.push([sel, text, button]); },
      inPage: async (fn, sel) => {
        if (fn.name !== 'textOf') return false;
        assert.strictEqual(sel, '#session-list .session-empty-note');
        if (note !== null) mock.timers.tick(6000);
        return note;
      },
    };
  };
  const settled = trip(null);
  await JOURNEY_END[0].run(settled);
  assert.deepStrictEqual(settled.pressed, [
    ['.session-item[data-name="web-smoke"]', null, 'right'],
    ['.clx-menu .clx-menu-item', 'Delete Session…', 'left'],
    ['.clx-modal .clx-modal-btns button', 'Delete', 'left'],
  ]);
  mock.timers.enable({ apis: ['Date'] });
  try {
    const early = trip('No sessions yet.');
    await assert.rejects(JOURNEY_END[0].run(early), { message: 'the session list still reads "No sessions yet." above the row after 5000ms' });
    assert.deepStrictEqual(early.pressed, []);
  } finally { mock.timers.reset(); }
  const page = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  assert.ok(page.includes("note.className = 'session-empty-note';"), 'the page still draws the note under this class');
});

test('a press without a target names the menus, the focus and the phone window', () => {
  assert.strictEqual(pageLine({ menus: [], focus: true, visibility: 'visible' }, 'open'),
    '.clx-menu: none; document.hasFocus()=true; visibilityState=visible; phone window: open');
  assert.strictEqual(pageLine({ menus: [['Rename…', 'Delete Session…']], focus: false, visibility: 'hidden' }, 'closed'),
    '.clx-menu: open with [["Rename…","Delete Session…"]]; document.hasFocus()=false; visibilityState=hidden; phone window: closed');
  assert.ok(SRC.includes('if (!at.ok) throw new Error(await missedTarget(inPage, phoneNow(), text || sel, at.why));'));
});

test('a press without a target keeps the target and the reason when the page state cannot be read', async () => {
  const state = { menus: [], focus: true, visibility: 'visible' };
  assert.strictEqual(await missedTarget(async () => state, 'open', 'Delete', 'not on the page'),
    'Delete cannot be pressed after 5000ms: not on the page; .clx-menu: none; document.hasFocus()=true; visibilityState=visible; phone window: open');
  assert.strictEqual(await missedTarget(async () => { throw new Error('the page does not answer'); }, 'open', 'Delete', 'disabled'),
    'Delete cannot be pressed after 5000ms: disabled; the page does not answer');
});

test('the create step fails when the row appears beside the note of the empty list', async () => {
  const trip = (note) => ({
    press: async () => {},
    waitVisible: async () => true,
    inPage: async (fn) => ({ fieldValue: 'bash', rootVisible: true, textOf: note })[fn.name],
  });
  await JOURNEY[1].run(trip(null));
  await assert.rejects(JOURNEY[1].run(trip('No sessions yet.')),
    { message: 'the session list still reads "No sessions yet." beside the new row' });
});

test('the last step fails when no shell pid reached it', async () => {
  await assert.rejects(JOURNEY_END[1].run({}), { message: 'no shell pid was read' });
});

test('the session shell answers the login-shell probe and otherwise becomes /bin/sh', () => {
  const dir = mkTmpRoot('web-journey-');
  const file = path.join(dir, 'session-shell');
  fs.writeFileSync(file, SESSION_SHELL);
  const probe = 'printf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"';
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'headless-main.js'), 'utf8').includes(`-ilc '${probe}'`), 'ENTER: the probe is the one headless-main.js runs');
  assert.strictEqual(sh(dir, [file, '-ilc', probe]), '__CLODEX_PATH__/usr/bin:/bin__CLODEX_PATH__');
  assert.strictEqual(sh(dir, [file], { input: 'echo "ran $((1+1))"\n' }), 'ran 2\n');
  assert.deepStrictEqual(SESSION_SHELL.match(/exec .*/g), ['exec /bin/sh']);
});

test('the typed command holds neither proof, and a shell that runs it gives both', () => {
  assert.deepStrictEqual([TYPED_PROOF, SHOWN_PROOF, TYPED_FILE], ['smoke-42', 'shown-42', 'typed.txt']);
  assert.ok(TYPED_COMMAND.includes('$((6*7))'), 'ENTER: the command computes');
  assert.ok(!TYPED_COMMAND.includes('smoke-42') && !TYPED_COMMAND.includes('shown-42') && !TYPED_COMMAND.includes('42'));
  const dir = mkTmpRoot('web-journey-');
  assert.strictEqual(sh(dir, [], { input: `${TYPED_COMMAND}\n` }), 'shown-42\n');
  assert.match(fs.readFileSync(path.join(dir, 'typed.txt'), 'utf8'), /^smoke-42 [1-9]\d*\n$/);
});

test('the script drives the page, it calls no session api', () => {
  assert.ok(SRC.includes("send('Input.insertText'") && SRC.includes("send('Input.dispatchKeyEvent'"), 'ENTER: the script sends keys');
  assert.doesNotMatch(SRC, /writeToSession|createSession|killSession|seatSend|window\.api/);
});

test('the only session type the script creates is a plain shell', () => {
  assert.deepStrictEqual(SRC.match(/\['#input-type', [^\]]*\]/g), ["['#input-type', 'bash']"]);
  const check = SRC.indexOf("if (type !== 'bash') throw new Error(");
  assert.ok(check > 0 && check < SRC.indexOf("await press('#btn-create')"), 'the type is read back before Create');
});
