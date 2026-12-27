'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { headlessSpec } = require('./scratch-host');

const ROOT = path.join(__dirname, '..');
const OVERALL_MS = 120000;
const NODE_START_MS = 60000;
const NODE_STOP_MS = 5000;
const WELCOME_BOUND_MS = 45000;
const SURFACE_BOUND_MS = 5000;
const DWELL_MS = 1200;
const INPUT_BOUND_MS = 5000;
const CREATE_BOUND_MS = 10000;
const PROMPT_BOUND_MS = 5000;
const TYPED_BOUND_MS = 5000;
const OUTPUT_BOUND_MS = 5000;
const DELETE_BOUND_MS = 10000;
const SHELL_GONE_BOUND_MS = 5000;
const ANSWER_BOUND_MS = 10000;
const PHONE_LOAD_BOUND_MS = 10000;
const PHONE_DOT_BOUND_MS = 5000;
const PHONE_LIST_BOUND_MS = 5000;
const TOP_MENUS = ['File', 'Edit', 'View', 'Window', 'Help'];

const SURFACES = [
  { name: 'New Session', channel: 'request-open-new-dialog', menu: ['File', 'New Session…'], root: '#dialog-overlay', close: '#btn-cancel' },
  { name: 'Sandbox', channel: 'request-open-sandbox-dialog', menu: ['Window', 'Manage Clodex Sandboxes…'], root: '#sandbox-overlay', close: '#btn-sandbox-close', dwellMs: 3300 },
  { name: 'Peers', channel: 'request-open-peers-dialog', menu: ['Window', 'Manage Peered Clodexes…'], root: '#peers-overlay', close: '#btn-peers-cancel' },
  { name: 'Discovery', channel: 'request-open-discovery', menu: ['File', 'Discover Sessions…'], root: '#discovery-overlay', close: '#discovery-close' },
  { name: 'Plugins', channel: 'request-open-plugins-dialog', menu: ['Plugins', 'Manage Plugins…'], root: '#plugins-overlay', close: '#btn-plugins-close' },
  { name: 'Create Team', channel: 'request-open-team-create', menu: ['Teams', 'Create Team…'], root: '.team-create-overlay', close: '.team-create-overlay [data-act="cancel"]' },
  { name: 'Test Box Activity', channel: 'request-open-test-activity', menu: ['Window', 'Test Box Activity…'], root: '#test-activity-overlay', close: '#test-activity-overlay .dialog-close', dwellMs: 3300 },
  { name: 'Preferences', channel: 'request-open-preferences', menu: ['File', 'Preferences…'], root: '#prefs-overlay', close: '#btn-prefs-cancel', dwellMs: 1800 },
  { name: 'Help', channel: 'request-open-help', menu: ['Help', 'Clodex Help'], root: '#help-overlay', close: '#help-close' },
  { name: 'Messages', channel: 'request-open-messages', menu: ['File', 'Messages…'], root: '.messages-overlay', close: '.messages-overlay [data-act="close"]' },
];

const SESSION_NAME = 'web-smoke';
const SESSION_ROW = `.session-item[data-name="${SESSION_NAME}"]`;
const LIST_NOTE = '#session-list .session-empty-note';
const SESSION_TERMINAL = `#terminal-container .terminal-wrapper.visible[data-name="${SESSION_NAME}"]`;
const SESSION_SHELL = '#!/bin/sh\nif [ "$1" = -ilc ]; then\n  printf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"\nelse\n  exec /bin/sh\nfi\n';
const TYPED_FILE = 'typed.txt';
const TYPED_COMMAND = `printf 'smoke-%s %s\\n' $((6*7)) $$ > "$PWD/${TYPED_FILE}"; printf 'shown-%s\\n' $((6*7))`;
const TYPED_PROOF = 'smoke-42';
const SHOWN_PROOF = 'shown-42';

const JOURNEY = [
  { name: 'fill in New Session', run: fillNewSession },
  { name: 'press Create', run: pressCreate },
  { name: 'type a command', run: typeCommand },
  { name: 'read its output', run: readOutput },
];

const JOURNEY_END = [
  { name: 'delete the session', run: deleteSession },
  { name: 'shell process gone', run: shellGone },
];

const SPEECH = [
  { name: 'open Preferences at Spoken replies', run: openSpeechPrefs },
  { name: 'tick the box and hear a reply', run: speakOneReply },
  { name: 'load the page again and hear its first reply', run: speakAfterReload },
];
const SPEECH_TICK = '#prefs-speak-replies';
const SPEECH_HINT = '#prefs-speak-hint';
const SPEECH_NONE = 'Speech is not available in this browser: it has no voice that runs on this device.';
const SPEECH_REPLY = 'The page smoke check speaks this line with the sound off.';
const VOICES_BOUND_MS = 5000;
const SPEECH_BOUND_MS = 10000;
const RESUME_BOUND_MS = 10000;
const RESUME_PAUSE_MS = 1500;

const PHONE_SIZE = { width: 390, height: 844 };
const PHONE_TITLE = 'Clodex';
const PHONE_EMPTY_LIST = 'No agent sessions running';

const PHONE = [
  { name: 'load the page and read its title', run: readPhoneTitle },
  { name: 'the connection dot turns on', run: phoneConnected },
  { name: 'the session list is empty', run: phoneListEmpty },
];

const WEB_EXCLUSIONS = {
  'Operator Clients': 'not offered: the web menu bar has no entry for it, only the desktop menu does',
  'Assistant Settings': 'not offered: a headless node runs no Assistant (enableOpAssistant is off), so the page keeps the Assistant entry hidden',
  'Assistant Settings from Preferences': 'not offered: a headless node runs no Assistant, so Preferences keeps its Assistant row hidden',
};

const ALLOWED_CONSOLE_ERRORS = [];
const PHONE_ALLOWED_ERRORS = [
  {
    pattern: /^Failed to load resource: [^\n]* 404 [^\n]*\nhttp:\/\/127\.0\.0\.1:\d+\/api\/assistant\/snapshot$/,
    reason: 'expected: renderer/remote.html loadAssistant asks for the Assistant on every connect, and a node whose Assistant is not on for the phone answers 404 by design, which the browser logs as an error',
  },
];

function outsideFolder(base, folders) {
  const root = fs.realpathSync(base);
  return Object.entries(folders).filter(([, dir]) => {
    try { return !fs.realpathSync(dir).startsWith(root + path.sep); } catch { return true; }
  }).map(([name]) => name);
}

function nodeExtras({ webPort, proxyPort, wirePort, bin, shell, suiteWork }) {
  return {
    CLODEX_WEB_PORT: String(webPort),
    CLODEX_WEB_HOST: '127.0.0.1',
    CLODEX_REMOTE_ENABLE: '1',
    CLODEX_REMOTE_PORT: String(wirePort),
    CLODEX_REMOTE_HOST: '127.0.0.1',
    CLODEX_WIRESCOPE: 'off',
    CLODEX_WIRESCOPE_PORT: String(proxyPort),
    CLODEX_SUITE_RUNNER: '1',
    CLODEX_SUITE_WORK: suiteWork,
    SHELL: shell,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
  };
}

const frames = (trace) => ((trace && trace.callFrames) || []).slice(0, 12)
  .map((f) => `  at ${f.functionName || '<anonymous>'} (${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1})`).join('\n');
const shown = (o) => String((o && (o.description || o.value)) ?? (o && o.type));

function pageFailure(method, params, allowed = ALLOWED_CONSOLE_ERRORS) {
  if (method === 'Runtime.exceptionThrown') {
    const d = params.exceptionDetails;
    const what = /in promise/.test(d.text) ? 'unhandled rejection' : 'uncaught exception';
    const at = `  at ${d.url || '<page>'}:${d.lineNumber + 1}:${d.columnNumber + 1}`;
    return { what, detail: `  ${d.exception ? shown(d.exception) : d.text}\n${frames(d.stackTrace) || at}` };
  }
  if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
    const text = params.args.map(shown).join(' ');
    if (allowed.some((a) => a.pattern.test(text))) return null;
    return { what: 'console.error', detail: `  ${text}\n${frames(params.stackTrace)}` };
  }
  if (method === 'Log.entryAdded' && params.entry.level === 'error') {
    const { source, text, url } = params.entry;
    if (allowed.some((a) => a.pattern.test(`${text}\n${url || ''}`))) return null;
    return { what: source === 'network' ? 'resource failed to load' : `browser error (${source})`, detail: `  ${text}${url ? `\n  ${url}` : ''}` };
  }
  return null;
}

function noVerdictLine(how) {
  return how === 0 || how === 1 ? null : `FAIL the window ended without a verdict (${how})`;
}

const windowed = process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;
if (require.main !== module && !windowed) {
  module.exports = {
    SURFACES, WEB_EXCLUSIONS, ALLOWED_CONSOLE_ERRORS, outsideFolder, nodeExtras, pageFailure, noVerdictLine,
    PHONE, PHONE_SIZE, PHONE_TITLE, PHONE_EMPTY_LIST, PHONE_ALLOWED_ERRORS, within, pageLine, missedTarget,
    SPEECH, SPEECH_NONE, speechWatch,
    JOURNEY, JOURNEY_END, SESSION_SHELL, TYPED_FILE, TYPED_COMMAND, TYPED_PROOF, SHOWN_PROOF,
  };
  return;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (windowed) runWindow();
else runCheck();

function pageState() {
  const banner = document.querySelector('.clx-banner');
  return {
    menus: [...document.querySelectorAll('#clx-menubar .clx-top')].map((e) => e.textContent),
    sidebar: !!document.querySelector('#session-list .session-empty-note, #session-list .session-item'),
    banner: banner && banner.style.display !== 'none' ? banner.textContent : null,
  };
}

async function pickMenu(top, label, boundMs) {
  const bar = [...document.querySelectorAll('#clx-menubar .clx-top')].find((e) => e.textContent === top);
  if (!bar) return `the menu bar has no ${top} menu`;
  bar.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  const until = Date.now() + boundMs;
  while (Date.now() < until) {
    const row = [...document.querySelectorAll('.clx-mb-drop .clx-mb-item:not([data-disabled])')]
      .find((e) => e.querySelector('.clx-mb-label').textContent === label);
    if (row) {
      row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      return null;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return `the ${top} menu has no "${label}" entry`;
}

function rootVisible(sel) {
  const el = document.querySelector(sel);
  return !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
}

function clickClose(sel) {
  const b = document.querySelector(sel);
  if (b) b.click();
  return !!b;
}

function pointOf(sel, text) {
  const el = [...document.querySelectorAll(sel)].find((e) => text === null || e.textContent.trim() === text);
  if (!el) return { why: 'not on the page' };
  if (el.disabled) return { why: 'disabled' };
  const box = el.getBoundingClientRect();
  const x = Math.round(box.left + box.width / 2);
  const y = Math.round(box.top + box.height / 2);
  const hit = document.elementFromPoint(x, y);
  if (!hit) return { why: `outside the window at ${x},${y}` };
  if (!el.contains(hit)) return { why: `covered by ${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}` };
  return { ok: true, x, y };
}

function menuState() {
  return {
    menus: [...document.querySelectorAll('.clx-menu')].map((m) => [...m.querySelectorAll('.clx-menu-item')].map((e) => e.textContent.trim())),
    focus: document.hasFocus(),
    visibility: document.visibilityState,
  };
}

function pageLine({ menus, focus, visibility }, phone) {
  const open = menus.length ? `open with ${JSON.stringify(menus)}` : 'none';
  return `.clx-menu: ${open}; document.hasFocus()=${focus}; visibilityState=${visibility}; phone window: ${phone}`;
}

async function missedTarget(inPage, phone, target, why) {
  const state = await inPage(menuState).then((s) => pageLine(s, phone), (e) => e.message);
  return `${target} cannot be pressed after ${SURFACE_BOUND_MS}ms: ${why}; ${state}`;
}

function setFields(values) {
  for (const [sel, value] of values) {
    const el = document.querySelector(sel);
    if (!el || el.offsetParent === null) return `${sel} is not shown`;
    el.value = value;
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
    if (el.value !== value) return `${sel} does not take ${value}`;
  }
  return null;
}

function fieldValue(sel) {
  return document.querySelector(sel).value;
}

function textOf(sel) {
  const el = document.querySelector(sel);
  return el && el.textContent;
}

function hasClass(sel, name) {
  const el = document.querySelector(sel);
  return !!el && el.classList.contains(name);
}

function renderedRows(sel) {
  return [...document.querySelectorAll(`${sel} .xterm-rows > div`)]
    .map((e) => e.textContent.replace(/\u00a0/g, ' ').trimEnd()).filter(Boolean);
}

function holdsFocus(sel) {
  const el = document.querySelector(sel);
  return !!el && el.contains(document.activeElement);
}

async function within(boundMs, late, ...waits) {
  let timer;
  const limit = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${late} after ${boundMs}ms`)), boundMs); });
  try { return await Promise.race([...waits, limit]); } finally { clearTimeout(timer); }
}

async function until(boundMs, probe) {
  const end = Date.now() + boundMs;
  for (;;) {
    const seen = await probe();
    if (seen.ok || Date.now() >= end) return seen;
    await sleep(50);
  }
}

function processLives(pid) {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

async function fillNewSession({ inPage, waitVisible, work }) {
  const refused = await inPage(pickMenu, 'File', 'New Session…', SURFACE_BOUND_MS);
  if (refused) throw new Error(refused);
  if (!await waitVisible('#dialog-overlay', true)) throw new Error(`the dialog is not visible after ${SURFACE_BOUND_MS}ms`);
  const bad = await inPage(setFields, [['#input-type', 'bash'], ['#input-cwd', work], ['#input-name', SESSION_NAME]]);
  if (bad) throw new Error(bad);
}

async function pressCreate({ inPage, press, waitVisible }) {
  const type = await inPage(fieldValue, '#input-type');
  if (type !== 'bash') throw new Error(`refusing to create a ${type} session`);
  await press('#btn-create');
  let rowSeen = false;
  const seen = await until(CREATE_BOUND_MS, async () => {
    const row = await inPage(rootVisible, SESSION_ROW);
    if (row && !rowSeen) {
      rowSeen = true;
      const note = await inPage(textOf, LIST_NOTE);
      if (note !== null) throw new Error(`the session list still reads "${note}" beside the new row`);
    }
    const terminal = await inPage(rootVisible, SESSION_TERMINAL);
    return { ok: row && terminal, row, terminal };
  });
  if (!seen.ok) throw new Error(`after ${CREATE_BOUND_MS}ms: row=${seen.row} terminal=${seen.terminal}`);
  if (!await waitVisible('#dialog-overlay', false)) throw new Error(`the dialog is still open after ${SURFACE_BOUND_MS}ms`);
}

async function typeCommand(trip) {
  const { inPage, press, send, work } = trip;
  const prompt = await until(PROMPT_BOUND_MS, async () => ({ ok: (await inPage(renderedRows, SESSION_TERMINAL)).length > 0 }));
  if (!prompt.ok) throw new Error(`the terminal shows no prompt after ${PROMPT_BOUND_MS}ms`);
  await press(`${SESSION_TERMINAL} .xterm-screen`);
  if (!await inPage(holdsFocus, SESSION_TERMINAL)) throw new Error('a click on the terminal does not focus it');
  await send('Input.insertText', { text: TYPED_COMMAND });
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...enter });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  const file = path.join(work, TYPED_FILE);
  const seen = await until(TYPED_BOUND_MS, () => {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    return { ok: !!text && text.endsWith('\n'), text };
  });
  if (!seen.ok) {
    const rows = await inPage(renderedRows, SESSION_TERMINAL);
    throw new Error(`${TYPED_FILE} is ${seen.text === null ? 'not there' : 'not complete'} after ${TYPED_BOUND_MS}ms; the terminal shows ${JSON.stringify(rows.slice(-4))}`);
  }
  const [proof, pid] = seen.text.trim().split(' ');
  if (proof !== TYPED_PROOF) throw new Error(`${TYPED_FILE} holds "${proof}", not "${TYPED_PROOF}"`);
  if (!/^[1-9]\d*$/.test(pid) || !processLives(Number(pid))) throw new Error(`no live shell process ${pid}`);
  trip.pid = Number(pid);
}

async function readOutput({ inPage }) {
  const seen = await until(OUTPUT_BOUND_MS, async () => {
    const rows = await inPage(renderedRows, SESSION_TERMINAL);
    return { ok: rows.includes(SHOWN_PROOF), rows };
  });
  if (!seen.ok) throw new Error(`no row reads "${SHOWN_PROOF}" after ${OUTPUT_BOUND_MS}ms; the terminal shows ${JSON.stringify(seen.rows.slice(-4))}`);
}

function speechWatch(win) {
  const seen = { socket: null, resumed: null, spoken: [], events: [] };
  win.__webSmoke = seen;
  const Socket = win.WebSocket;
  win.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args);
      seen.socket = this;
    }

    send(data) {
      const frame = typeof data === 'string' && data.includes('"speech:own"') ? JSON.parse(data) : null;
      if (frame && frame.channel === 'speech:own' && frame.args[0].action === 'resume') {
        this.addEventListener('message', (e) => {
          const reply = JSON.parse(e.data);
          if (reply.t === 'reply' && reply.id === frame.id) seen.resumed = reply.ok === true && reply.value.ok === true;
        });
      }
      return super.send(data);
    }
  };
  const proto = win.SpeechSynthesis && win.SpeechSynthesis.prototype;
  if (!proto) return;
  const speak = proto.speak;
  proto.speak = function silentSpeak(u) {
    u.volume = 0;
    seen.spoken.push({ text: u.text, volume: u.volume, voice: u.voice && u.voice.name, local: u.voice ? u.voice.localService : null });
    for (const type of ['start', 'end', 'error']) u.addEventListener(type, (e) => seen.events.push(e.error ? `${type} ${e.error}` : type));
    return speak.call(this, u);
  };
}

function speechHeard() {
  const { resumed, spoken, events } = window.__webSmoke;
  return { resumed, spoken, events };
}

function speechState(tick, hint, voice) {
  const all = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
  const tickEl = document.querySelector(tick);
  return {
    local: all.filter((v) => v.localService === true).length,
    total: all.length,
    checked: tickEl.checked,
    disabled: tickEl.disabled,
    hint: document.querySelector(hint).textContent,
    listed: document.querySelector(voice).options.length,
  };
}

function scrollToControl(sel) {
  const el = document.querySelector(sel);
  const group = el.closest('details');
  if (group) group.open = true;
  el.scrollIntoView({ block: 'center' });
}

function deliverEvent(channel, args) {
  window.__webSmoke.socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'event', channel, args }) }));
}

const readSpeech = (inPage) => inPage(speechState, SPEECH_TICK, SPEECH_HINT, '#prefs-speak-voice');

async function openSpeechPrefs(trip) {
  const { inPage, waitVisible } = trip;
  const refused = await inPage(pickMenu, 'File', 'Preferences…', SURFACE_BOUND_MS);
  if (refused) throw new Error(refused);
  if (!await waitVisible('#prefs-overlay', true)) throw new Error(`Preferences is not visible after ${SURFACE_BOUND_MS}ms`);
  await inPage(scrollToControl, SPEECH_TICK);
  const seen = await until(VOICES_BOUND_MS, async () => {
    const s = await readSpeech(inPage);
    return { ok: s.local > 0 && !s.disabled, ...s };
  });
  if (seen.local > 0 && seen.disabled) throw new Error(`the browser has ${seen.local} on-device voices, but the tick is disabled: ${seen.hint}`);
  if (seen.local > 0 && !(seen.listed > 0)) throw new Error('the voice list of the dialog is empty');
  trip.canSpeak = seen.local > 0;
  console.log(`info speech: ${seen.total} voices, ${seen.local} of them on this device`);
}

async function speakOneReply(trip) {
  const { inPage, press, waitVisible, canSpeak } = trip;
  if (!canSpeak) {
    const s = await readSpeech(inPage);
    if (!s.disabled || s.hint !== SPEECH_NONE) throw new Error(`without an on-device voice the tick is disabled=${s.disabled} and the hint reads ${JSON.stringify(s.hint)}`);
    await inPage(clickClose, '#btn-prefs-cancel');
    if (!await waitVisible('#prefs-overlay', false)) throw new Error('Preferences did not close');
    console.log('info speech: this browser has no on-device voice, so the "not available" state was checked');
    return;
  }
  await press(SPEECH_TICK);
  await inPage(scrollToControl, '#btn-prefs-save');
  await press('#btn-prefs-save');
  if (!await waitVisible('#prefs-overlay', false)) throw new Error(`Preferences is still open after ${SURFACE_BOUND_MS}ms`);
  const seen = await deliverReply(trip);
  if (seen.events[0] !== 'start' && seen.events[0] !== 'end') throw new Error(`no start or end event after ${SPEECH_BOUND_MS}ms: ${JSON.stringify(seen.events)}`);
  console.log(`info speech: a real utterance ran with the on-device voice "${seen.spoken[0].voice}", volume 0, first event ${seen.events[0]}; the speak event came from this script, because the node runs no agent`);
}

async function speakAfterReload(trip) {
  const { inPage, reload, canSpeak } = trip;
  if (!canSpeak) {
    console.log('info speech: this browser has no on-device voice, so the page was not loaded again');
    return;
  }
  await reload(WELCOME_BOUND_MS);
  const back = await until(RESUME_BOUND_MS, async () => {
    const { resumed } = await inPage(speechHeard);
    const terminal = await inPage(rootVisible, SESSION_TERMINAL);
    return { ok: resumed === true && terminal, resumed, terminal };
  });
  if (!back.ok) throw new Error(`${RESUME_BOUND_MS}ms after the page loaded again: speech resumed=${back.resumed} terminal=${back.terminal}`);
  await sleep(RESUME_PAUSE_MS);
  const seen = await deliverReply(trip);
  if (seen.events[0] !== 'start') throw new Error(`the first reply after the page loaded again did not start in ${SPEECH_BOUND_MS}ms: ${JSON.stringify(seen.events)}`);
  console.log(`info speech: the first reply after the page loaded again started with the on-device voice "${seen.spoken[0].voice}", volume 0`);
}

async function deliverReply({ inPage, send }) {
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const front = await inPage(menuState);
  if (!front.focus || front.visibility !== 'visible') throw new Error(`the page is not in front: focus=${front.focus} visibility=${front.visibility}`);
  await inPage(deliverEvent, 'speak', [{ session: SESSION_NAME, text: SPEECH_REPLY, n: 1 }]);
  const seen = await until(SPEECH_BOUND_MS, async () => {
    const s = await inPage(speechHeard);
    return { ok: s.events.length > 0, ...s };
  });
  await send('Emulation.setFocusEmulationEnabled', { enabled: false });
  const call = JSON.stringify(seen.spoken);
  if (seen.spoken.length !== 1 || seen.spoken[0].text !== SPEECH_REPLY) throw new Error(`speechSynthesis.speak was not called once with the reply: ${call}`);
  if (seen.spoken[0].local !== true || seen.spoken[0].volume !== 0) throw new Error(`the utterance has no on-device voice or is not silent: ${call}`);
  return seen;
}

async function deleteSession({ inPage, press }) {
  const list = await until(SURFACE_BOUND_MS, async () => {
    const note = await inPage(textOf, LIST_NOTE);
    return { ok: note === null, note };
  });
  if (!list.ok) throw new Error(`the session list still reads ${JSON.stringify(list.note)} above the row after ${SURFACE_BOUND_MS}ms`);
  await press(SESSION_ROW, null, 'right');
  await press('.clx-menu .clx-menu-item', 'Delete Session…');
  await press('.clx-modal .clx-modal-btns button', 'Delete');
  const seen = await until(DELETE_BOUND_MS, async () => ({ ok: !await inPage(rootVisible, SESSION_ROW) }));
  if (!seen.ok) throw new Error(`the row is still there after ${DELETE_BOUND_MS}ms`);
}

async function shellGone({ pid }) {
  if (!(pid > 0)) throw new Error('no shell pid was read');
  const seen = await until(SHELL_GONE_BOUND_MS, () => ({ ok: !processLives(pid) }));
  if (!seen.ok) throw new Error(`process ${pid} still lives ${SHELL_GONE_BOUND_MS}ms after the delete`);
}

async function readPhoneTitle({ load, inPage }) {
  await load(PHONE_LOAD_BOUND_MS);
  const title = await inPage(textOf, '#title');
  if (title !== PHONE_TITLE) throw new Error(`#title reads ${JSON.stringify(title)}, not "${PHONE_TITLE}"`);
}

async function phoneConnected({ inPage }) {
  const seen = await until(PHONE_DOT_BOUND_MS, async () => ({ ok: await inPage(hasClass, '#conn-dot', 'on') }));
  if (!seen.ok) throw new Error(`#conn-dot is not on after ${PHONE_DOT_BOUND_MS}ms`);
}

async function phoneListEmpty({ inPage }) {
  const seen = await until(PHONE_LIST_BOUND_MS, async () => {
    const text = await inPage(textOf, '#list');
    return { ok: text === PHONE_EMPTY_LIST, text };
  });
  if (!seen.ok) throw new Error(`#list reads ${JSON.stringify(seen.text)}, not "${PHONE_EMPTY_LIST}", after ${PHONE_LIST_BOUND_MS}ms`);
}

function runWindow() {
  const { app, BrowserWindow } = require('electron');
  const [port, wirePort, profile, work] = process.argv.slice(-4);
  const failures = [];
  let openSurface = null;
  let done = false;
  let phoneWindow = null;
  const phoneNow = () => (!phoneWindow ? 'not opened' : phoneWindow.isDestroyed() ? 'closed' : 'open');
  const fail = (what, detail) => {
    if (openSurface) what = `${what} (while ${openSurface} open)`;
    failures.push(what);
    console.error(`FAIL ${what}${detail ? `\n${detail}` : ''}`);
  };

  app.disableHardwareAcceleration();
  app.setPath('userData', profile);
  app.on('before-quit', () => {
    if (done) return;
    done = true;
    console.error('info the window was told to quit before it had a verdict');
    app.exit(1);
  });

  async function openPage(url, size, allowed, where = '') {
    const win = new BrowserWindow({
      ...size, show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    const wc = win.webContents;
    const lost = new Promise((_resolve, reject) => {
      wc.on('render-process-gone', (_e, d) => reject(new Error(`render process gone: reason=${d.reason} exitCode=${d.exitCode}`)));
    });
    lost.catch(() => {});
    const evaluate = (fn, ...args) => Promise.race([wc.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`), lost]);
    const inPage = (fn, ...args) => within(ANSWER_BOUND_MS, 'the page does not answer', evaluate(fn, ...args));
    const waitVisible = async (sel, want) => {
      const until = Date.now() + SURFACE_BOUND_MS;
      while (Date.now() < until) {
        if (await inPage(rootVisible, sel) === want) return true;
        await sleep(50);
      }
      return false;
    };
    const send = (method, params) => within(INPUT_BOUND_MS, `${method} not taken`, wc.debugger.sendCommand(method, params), lost);
    const press = async (sel, text = null, button = 'left') => {
      const at = await until(SURFACE_BOUND_MS, () => inPage(pointOf, sel, text));
      if (!at.ok) throw new Error(await missedTarget(inPage, phoneNow(), text || sel, at.why));
      const spot = { x: at.x, y: at.y, button, clickCount: 1 };
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...spot });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...spot });
    };
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    await win.loadURL('about:blank');
    wc.debugger.attach('1.3');
    wc.debugger.on('detach', (_e, reason) => { if (!done) fail(`error listeners lost${where}`, `  ${reason}`); });
    wc.debugger.on('message', (_e, method, params) => {
      const f = pageFailure(method, params, allowed);
      if (f) fail(`${f.what}${where}`, f.detail);
    });
    await wc.debugger.sendCommand('Runtime.enable');
    await wc.debugger.sendCommand('Log.enable');
    let loads = 0;
    let wanted = 1;
    wc.on('did-navigate', () => { loads += 1; if (loads > wanted) fail(`the page loaded again during the check${where}`); });
    const load = (boundMs) => within(boundMs, 'the page did not load', win.loadURL(url), lost);
    const reload = (boundMs) => {
      wanted += 1;
      const loaded = new Promise((resolve) => { wc.once('did-finish-load', resolve); });
      wc.reload();
      return within(boundMs, 'the page did not load again', loaded, lost);
    };
    return { win, load, reload, evaluate, inPage, waitVisible, send, press };
  }

  async function run() {
    const { load, reload, evaluate, inPage, waitVisible, send, press } = await openPage(`http://127.0.0.1:${port}/`, { width: 1400, height: 900 }, ALLOWED_CONSOLE_ERRORS);
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${speechWatch})(window)` });
    await load(WELCOME_BOUND_MS);
    console.log('ok   the web page loaded');

    const deadline = Date.now() + WELCOME_BOUND_MS;
    let state = { menus: [], sidebar: false, banner: null };
    const past = () => state.menus.length > 0 && state.sidebar && !state.banner;
    while (Date.now() < deadline && !failures.length) {
      state = await evaluate(pageState);
      if (past()) break;
      await sleep(100);
    }
    if (!failures.length && !past()) {
      fail('the page did not get past its first screen', `  after ${WELCOME_BOUND_MS}ms: menus=[${state.menus.join(', ')}] sidebar=${state.sidebar} banner=${state.banner || 'none'}`);
    }
    if (!failures.length) {
      const missing = TOP_MENUS.filter((m) => !state.menus.includes(m));
      if (missing.length) fail('menu bar', `  missing ${missing.join(', ')}; it shows ${state.menus.join(', ')}`);
      else console.log(`ok   welcome received, sidebar drawn, menu bar: ${state.menus.join(', ')}`);
    }
    if (!failures.length) await openSurfaces(inPage, waitVisible);
    const trip = { inPage, waitVisible, press, send, reload, work };
    if (!failures.length) await runSteps('journey', JOURNEY, trip);
    if (!failures.length) await runSteps('speech', SPEECH, trip);
    if (!failures.length) {
      const phone = await openPage(`http://127.0.0.1:${wirePort}/`, PHONE_SIZE, PHONE_ALLOWED_ERRORS, ' on the phone page');
      phoneWindow = phone.win;
      await runSteps('phone', PHONE, { load: phone.load, inPage: phone.inPage });
    }
    if (!failures.length) await runSteps('journey', JOURNEY_END, trip);

    await sleep(500);
    if (!failures.length) {
      const end = await inPage(pageState);
      if (end.banner) fail('connection banner', `  ${end.banner}`);
    }
  }

  async function openSurfaces(inPage, waitVisible) {
    for (const s of SURFACES) {
      const before = failures.length;
      const dwell = s.dwellMs || DWELL_MS;
      openSurface = s.name;
      const refused = await inPage(pickMenu, s.menu[0], s.menu[1], SURFACE_BOUND_MS);
      if (refused || !await waitVisible(s.root, true)) {
        openSurface = null;
        fail(`${s.name} did not open`, `  ${refused || `${s.root} not visible after ${SURFACE_BOUND_MS}ms`}`);
        continue;
      }
      await sleep(dwell);
      const clicked = await inPage(clickClose, s.close);
      if (!clicked || !await waitVisible(s.root, false)) {
        openSurface = null;
        fail(clicked ? `${s.name} did not close` : `${s.name} close button missing`, `  ${s.root} still visible, close control ${s.close}`);
        return;
      }
      await sleep(100);
      openSurface = null;
      if (failures.length === before) console.log(`ok   ${s.name} opened, ran ${dwell}ms, closed`);
    }
  }

  async function runSteps(group, steps, trip) {
    for (const step of steps) {
      const before = failures.length;
      let seen = null;
      try { await step.run(trip); } catch (e) { seen = e.message; }
      if (!seen && failures.length > before) seen = 'the page raised an error';
      if (seen) { fail(`${group}: ${step.name}: ${seen}`); return; }
      console.log(`ok   ${group}: ${step.name}`);
    }
  }

  app.whenReady().then(run)
    .catch((e) => fail(e.message, e.stack))
    .then(() => {
      if (done) return;
      done = true;
      if (failures.length) console.error(`\nweb-smoke: ${failures.length} failure(s): ${failures.join(', ')}`);
      app.exit(failures.length ? 1 : 0);
    });
}

async function freePorts(n) {
  const servers = [];
  try {
    for (let i = 0; i < n; i += 1) {
      const srv = net.createServer();
      servers.push(srv);
      await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
    }
    return servers.map((s) => s.address().port);
  } finally {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  }
}

function startChild(kids, name, command, args, opts) {
  if (kids.ending) throw new Error(`${name} not started: the check is ending`);
  const proc = spawn(command, args, opts);
  const kid = { name, proc, over: false };
  kid.exited = new Promise((resolve) => {
    proc.on('error', (e) => { kid.over = true; resolve(e.message); });
    proc.on('exit', (code, signal) => { kid.over = true; resolve(signal || code); });
  });
  kids.list.push(kid);
  return kid;
}

async function endChild(kid) {
  if (kid.over) return;
  kid.proc.kill('SIGTERM');
  if (await Promise.race([kid.exited.then(() => true), sleep(NODE_STOP_MS)])) return;
  console.error(`info the ${kid.name} did not stop in ${NODE_STOP_MS}ms, killing it`);
  kid.proc.kill('SIGKILL');
  await Promise.race([kid.exited, sleep(NODE_STOP_MS)]);
}

async function startNode(kids, base) {
  const make = (name) => { const d = path.join(base, name); fs.mkdirSync(d); return d; };
  const F = { home: make('home'), data: make('data') };
  const bin = make('bin');
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\necho "Cannot connect to the Docker daemon: hidden from the web smoke" >&2\nexit 1\n', { mode: 0o755 });
  const shell = path.join(base, 'session-shell');
  fs.writeFileSync(shell, SESSION_SHELL, { mode: 0o755 });
  const [webPort, proxyPort, wirePort] = await freePorts(3);
  const suiteWork = make('suite-work');
  const spec = headlessSpec(base, { ...F, extra: nodeExtras({ webPort, proxyPort, wirePort, bin, shell, suiteWork }) });
  const outside = outsideFolder(base, { CLODEX_HOME: spec.env.CLODEX_HOME, CLODEX_DATA_DIR: spec.env.CLODEX_DATA_DIR, CLODEX_SUITE_WORK: spec.env.CLODEX_SUITE_WORK });
  if (outside.length) throw new Error(`refusing to start the node: ${outside.join(' and ')} not below the temp folder of this run`);

  const node = startChild(kids, 'node', spec.command, spec.args, { env: spec.env, stdio: ['ignore', 'pipe', 'pipe'] });
  node.output = '';
  const up = new Promise((resolve, reject) => {
    const take = (d) => {
      node.output += d;
      const m = node.output.match(/startup (complete|incomplete) — .*\n/);
      if (m) (m[1] === 'complete' ? resolve : reject)(m[1] === 'complete' ? m[0].trim() : new Error(`the node reports ${m[0].trim()}`));
    };
    node.proc.stdout.on('data', take);
    node.proc.stderr.on('data', take);
    node.exited.then((how) => reject(new Error(`the node ended before it was up (${how})`)));
    setTimeout(() => reject(new Error(`the node was not up after ${NODE_START_MS}ms`)), NODE_START_MS).unref();
  });
  console.log(`ok   node: ${await up}`);
  return { node, webPort, wirePort };
}

async function check(kids, base, electron) {
  const { node, webPort, wirePort } = await startNode(kids, base);
  const env = Object.fromEntries(['HOME', 'PATH', 'TMPDIR', 'DISPLAY'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  const profile = path.join(base, 'profile');
  const work = path.join(base, 'work');
  fs.mkdirSync(work);
  const page = startChild(kids, 'window', electron, [__filename, String(webPort), String(wirePort), profile, work], { env, stdio: 'inherit' });
  const how = await Promise.race([
    page.exited,
    node.exited.then((h) => { throw new Error(`the node ended during the check (${h})`); }),
  ]);
  const lost = noVerdictLine(how);
  if (lost && !kids.ending) console.error(lost);
  return how === 0;
}

async function runCheck() {
  const startedAt = Date.now();
  let electron;
  try {
    electron = require(path.join(ROOT, 'node_modules', 'electron'));
  } catch (e) {
    console.error(`web-smoke: cannot resolve the Electron binary (${e.message})`);
    console.error('web-smoke: run `npm install` first. This is a FAILURE, not a skip.');
    process.exit(1);
  }
  const kids = { list: [], ending: false };
  let stop;
  const stopped = new Promise((_resolve, reject) => { stop = (why) => reject(new Error(why)); });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop(`stopped by ${sig}`));
  const limit = setTimeout(() => stop(`no verdict after ${OVERALL_MS}ms`), OVERALL_MS);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-web-smoke-')));
  let ok = false;
  try {
    ok = await Promise.race([check(kids, base, electron), stopped]);
  } catch (e) {
    console.error(`FAIL ${e.message}`);
  }
  clearTimeout(limit);
  kids.ending = true;
  for (const kid of [...kids.list].reverse()) await endChild(kid);
  const node = kids.list.find((k) => k.name === 'node');
  if (!ok && node) console.error(`node log, last lines:\n${node.output.split(base).join('<temp>').trimEnd().split('\n').slice(-20).join('\n')}`);
  try {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (e) {
    ok = false;
    console.error(`FAIL temp folder not removed: ${e.message}`);
  }
  const took = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  if (ok) console.log(`\nweb-smoke: all green in ${took}`);
  else console.error(`\nweb-smoke: failed after ${took}`);
  process.exit(ok ? 0 : 1);
}
