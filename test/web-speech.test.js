'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { STORE_KEY, TEXT, utteranceRate, openWebSpeech } = require('../renderer/lib/web-speech');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const SRC = read('renderer/renderer.js');
const REPLY = 'The violet heron landed on the north pier.';
const SECOND = 'The copper lantern stayed lit until morning.';
const NOT_FRONT = 'spoke while it must not';

const local = (name, lang) => ({ name, lang, localService: true });
const remote = (name, lang) => ({ name, lang, localService: false });
const DANIEL = local('Daniel', 'en-GB');

const settle = () => new Promise((r) => setImmediate(r));

function memoryStore(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function rig(t, { voices = [DANIEL], store = memoryStore(), answer = {}, hostVoice = 'Nobody', language = 'en-US', noSynth = false, refuses = null, lazy = false } = {}) {
  const r = {
    store, voices, spoken: [], cancels: 0, asked: [], notices: [], changes: [], listAsks: [],
    active: 'seatA', thinking: new Set(), recording: false, clock: 1000, refuses,
  };
  const on = {};
  const listen = (key) => (type, fn) => { (on[`${key}:${type}`] = on[`${key}:${type}`] || []).push(fn); };
  r.fire = (key, arg) => { const fns = on[key]; assert.ok(fns, `ENTER: something listens to ${key}`); for (const fn of fns) fn(arg); };
  const page = { visibilityState: 'visible', focused: true, hasFocus: () => page.focused, addEventListener: listen('page') };
  r.page = page;
  const synth = {
    getVoices: () => { r.listAsks.push(!!on['synth:voiceschanged']); return lazy && r.listAsks.length === 1 ? [] : r.voices; },
    addEventListener: listen('synth'),
    cancel: () => { r.cancels += 1; },
    speak: (u) => {
      r.spoken.push(u);
      if (r.refuses === 'throws') throw new Error('refused');
      if (r.refuses) u.onerror({ error: r.refuses });
    },
  };
  const api = {
    speechOwn: async (payload) => {
      r.asked.push(payload);
      const a = answer[payload.action];
      if (a instanceof Error) throw a;
      if (typeof a === 'function') return a(payload);
      return a || (payload.action === 'claim' ? { ok: true, token: 'token-one' } : { ok: true });
    },
    onSpeak: (fn) => listen('api')('speak', fn),
    onSpeechOwner: (fn) => listen('api')('speech-owner', fn),
    getSettings: async () => ({ speakReplies: true, speakVoice: hostVoice, speakRate: 175 }),
  };
  const win = {
    document: page, api, localStorage: store, navigator: { language },
    addEventListener: listen('win'),
    ...(noSynth ? {} : { speechSynthesis: synth, SpeechSynthesisUtterance: function Utterance(text) { this.text = text; } }),
  };
  r.speech = openWebSpeech(win, {
    now: () => r.clock,
    activeSession: () => r.active,
    inTurn: (name) => r.thinking.has(name),
    isRecording: () => r.recording,
    notify: (text) => r.notices.push(text),
    onChange: (what) => r.changes.push(what),
  });
  r.say = (n, over = {}) => r.fire('api:speak', { session: 'seatA', text: REPLY, n, ...over });
  r.stored = () => (store.map.has(STORE_KEY) ? JSON.parse(store.map.get(STORE_KEY)) : null);
  t.after(() => {
    for (const u of r.spoken) {
      assert.strictEqual(u.voice && u.voice.localService, true, `the utterance has a voice that runs on this device, not ${JSON.stringify(u.voice)}`);
      for (const [key, value] of store.map) assert.ok(!value.includes(u.text) && !key.includes(u.text), 'the reply text is in no storage entry');
    }
    assert.deepStrictEqual([...store.map.keys()].filter((k) => k !== 'clodex-web-speech'), [], 'one storage key');
  });
  return r;
}

async function owner(t, opts) {
  const r = rig(t, opts);
  await r.speech.setTicked(true);
  assert.strictEqual(r.speech.state().ticked, true, 'ENTER: the page owns speech');
  r.asked.length = 0;
  return r;
}

const CHOICES = [
  ['the stored name while it is still local', { voices: [local('Uma', 'en-US'), local('Boris', 'ru-RU'), DANIEL], stored: 'Boris', language: 'en-US', hostVoice: 'Daniel' }, 'Boris'],
  ['the host name when the stored one is gone', { voices: [local('Uma', 'en-US'), DANIEL], stored: 'Boris', language: 'en-US', hostVoice: 'Daniel' }, 'Daniel'],
  ['the host name when the stored one is no longer local', { voices: [remote('Boris', 'ru-RU'), local('Uma', 'en-US'), DANIEL], stored: 'Boris', language: 'en-US', hostVoice: 'Daniel' }, 'Daniel'],
  ['the browser language when neither name is there', { voices: [local('Uma', 'en-US'), local('Ioana', 'ro_RO')], stored: 'Boris', language: 'ro-MD', hostVoice: 'Daniel' }, 'Ioana'],
  ['no other language that merely starts with the same letters', { voices: [local('Rosa', 'fil-PH'), local('Uma', 'en-US')], language: 'fi-FI' }, 'Uma'],
  ['English when no voice has the browser language', { voices: [local('Boris', 'ru-RU'), local('Uma', 'en-US')], language: 'ro-RO' }, 'Uma'],
  ['the first local voice when none is English', { voices: [remote('Cloud', 'en-US'), local('Boris', 'ru-RU'), local('Anna', 'de-DE')], language: 'ro-RO' }, 'Boris'],
];
for (const [name, { stored, ...opts }, want] of CHOICES) {
  test(`voice choice: ${name}`, async (t) => {
    const r = await owner(t, { ...opts, store: memoryStore(stored ? { [STORE_KEY]: JSON.stringify({ voice: stored }) } : {}) });
    r.say(1);
    assert.deepStrictEqual(r.spoken.map((u) => u.voice.name), [want]);
    assert.strictEqual(r.speech.state().voice, want);
  });
}

test('voice choice: a list of remote voices only makes no speak call and reads as unavailable', async (t) => {
  const r = await owner(t, { voices: [remote('Cloud', 'en-US'), { name: 'Unmarked', lang: 'en-US' }], hostVoice: 'Cloud' });
  r.say(1);
  assert.deepStrictEqual(r.spoken, []);
  const { available, voices, voice } = r.speech.state();
  assert.deepStrictEqual({ available, voices, voice }, { available: false, voices: [], voice: '' });
});

test('voice choice: an empty list that fills on voiceschanged is available afterwards', async (t) => {
  const r = await owner(t, { voices: [] });
  assert.strictEqual(r.speech.state().available, false);
  r.voices = [DANIEL];
  r.changes.length = 0;
  r.fire('synth:voiceschanged');
  assert.deepStrictEqual(r.changes, ['voices']);
  assert.strictEqual(r.speech.state().available, true);
  r.say(1);
  assert.strictEqual(r.spoken.length, 1);
});

test('voice choice: a browser without speechSynthesis is unavailable and stays quiet', async (t) => {
  const r = await owner(t, { noSynth: true });
  assert.strictEqual(r.speech.state().available, false);
  r.say(1);
  assert.deepStrictEqual(r.notices, []);
});

test('the rate is the words per minute over 200, inside 0.5 to 2, and 210 when nothing is stored', async (t) => {
  assert.deepStrictEqual([80, 150, 175, 210, 240, 500].map(utteranceRate), [0.5, 0.75, 0.875, 1.05, 1.2, 2]);
  const r = await owner(t);
  assert.strictEqual(r.speech.state().rate, 210);
  r.say(1);
  r.speech.setVoice({ rate: 240 });
  r.say(2);
  assert.deepStrictEqual(r.spoken.map((u) => u.rate), [1.05, 1.2]);
});

test('speak: with every condition true the reply is spoken once, with its own text', async (t) => {
  const r = await owner(t);
  r.say(1);
  assert.deepStrictEqual(r.spoken.map((u) => u.text), ['The violet heron landed on the north pier.']);
});

const DROPS = [
  ['this page does not own speech', (r) => r.fire('api:speech-owner', { own: false, reason: 'off' }), {}],
  ['the page is hidden', (r) => { r.page.visibilityState = 'hidden'; }, {}],
  ['the page is visible and not focused', (r) => { r.page.focused = false; }, {}],
  ['another session is the active one', (r) => { r.active = 'seatB'; }, {}],
  ['n is equal to the last one', (r) => { r.active = 'seatB'; r.say(5); r.active = 'seatA'; }, { n: 5 }],
  ['n is lower than the last one', (r) => { r.active = 'seatB'; r.say(5); r.active = 'seatA'; }, { n: 4 }],
  ['the session is in a turn', (r) => { r.thinking.add('seatA'); }, {}],
  ['a seat is recording', (r) => { r.recording = true; }, {}],
];
for (const [name, arrange, { n = 6 }] of DROPS) {
  test(`speak drops: ${name}`, async (t) => {
    const r = await owner(t);
    arrange(r);
    r.say(n, { text: NOT_FRONT });
    assert.deepStrictEqual(r.spoken, []);
    assert.deepStrictEqual(r.notices, []);
  });
}

test('a page that never ticked speaks nothing and asks the node for nothing', async (t) => {
  const r = rig(t);
  await settle();
  r.say(1);
  assert.deepStrictEqual([r.spoken, r.asked], [[], []]);
});

test('a reply sent just before its own turn end is spoken at that turn end', async (t) => {
  const r = await owner(t);
  r.thinking.add('seatA');
  r.say(1);
  assert.deepStrictEqual(r.spoken, [], 'ENTER: it waits for the turn end');
  r.thinking.clear();
  r.clock += 2000;
  r.speech.activity('seatA', 'idle', true);
  assert.deepStrictEqual(r.spoken.map((u) => u.text), [REPLY]);
});

const STALE = [
  ['no turn end within two seconds', (r) => { r.clock += 2001; r.speech.activity('seatA', 'idle', true); }],
  ['an idle that ends no turn', (r) => r.speech.activity('seatA', 'idle', false)],
  ['the turn end of another session', (r) => r.speech.activity('seatB', 'idle', true)],
  ['a new turn start before the turn end', (r) => { r.speech.activity('seatA', 'thinking', false); r.speech.activity('seatA', 'idle', true); }],
  ['the page losing the focus before the turn end', (r) => { r.page.focused = false; r.speech.activity('seatA', 'idle', true); }],
  ['typing before the turn end', (r) => { r.speech.typed('x'); r.speech.activity('seatA', 'idle', true); }],
];
for (const [name, after] of STALE) {
  test(`a reply that arrives inside a turn stays unspoken: ${name}`, async (t) => {
    const r = await owner(t);
    r.thinking.add('seatA');
    r.say(1, { text: NOT_FRONT });
    after(r);
    assert.deepStrictEqual(r.spoken, []);
  });
}

test('a new reply cancels the one before', async (t) => {
  const r = await owner(t);
  r.say(1);
  assert.strictEqual(r.cancels, 0);
  r.say(2, { text: SECOND });
  assert.strictEqual(r.cancels, 1);
  assert.deepStrictEqual(r.spoken.map((u) => u.text), [REPLY, SECOND]);
});

const wired = (name, r, extra = {}) => {
  const env = {
    webSpeech: r.speech, window: { api: { noteFocusedSession() {}, writeToSession() {} } },
    voiceCore: { refresh() {} }, activeSession: r.active, voiceRecordingSeat: null,
    voiceSinkFor: () => null, renderProxyBar() {}, ...extra,
  };
  return new Function(...Object.keys(env), `${fnSource(name)}\nreturn ${name};`)(...Object.values(env));
};
function fnSource(name) {
  const m = new RegExp(`\\n(async )?function ${name}\\(`).exec(SRC);
  assert.ok(m, `ENTER: ${name} is in renderer.js`);
  return SRC.slice(m.index + 1, SRC.indexOf('\n}\n', m.index + 1) + 2);
}

function activityHandler(r) {
  const m = /window\.api\.onSessionActivity\((\(name, state, turnEnd\) => \{[\s\S]*?\n\})\);/.exec(SRC);
  assert.ok(m, 'ENTER: the activity handler is found');
  const row = { dataset: {} };
  const env = {
    webSpeech: r.speech, sessions: new Map(), sessionList: { querySelector: () => row }, CSS: { escape: (s) => s },
    forwardSeatActivity() {}, applyThinkBadge() {}, sidebarMeta: new Map(), scheduleSidebarRelayout() {},
  };
  return { row, fire: new Function(...Object.keys(env), `return ${m[1]};`)(...Object.values(env)) };
}

const CANCELS = [
  ['terminal input to any session', (r) => {
    const src = /const writePty = (\(data\) => \{[\s\S]*?\n {2}\});/.exec(SRC);
    assert.ok(src, 'ENTER: writePty is found');
    const writePty = new Function('webSpeech', 'sessions', 'window', 'name', `return ${src[1]};`)(r.speech, new Map(), { api: { writeToSession() {} } }, 'seatB');
    writePty('l');
  }],
  ['a turn start of the spoken session', (r) => activityHandler(r).fire('seatA', 'thinking', false)],
  ['a session switch', (r) => { r.active = 'seatB'; wired('reportFocusedSession', r)(); }],
  ['a recording start', (r) => wired('setSeatRecording', r)('seatB', true)],
  ['the document becoming hidden', (r) => { r.page.visibilityState = 'hidden'; r.fire('page:visibilitychange'); }],
  ['the connection closing', (r) => r.fire('win:clodex-web-disconnected')],
  ['the tick going off', (r) => r.speech.setTicked(false)],
  ['speech moving to another device', (r) => r.fire('api:speech-owner', { own: false, reason: 'moved' })],
  ['another tab switching speech off', (r) => r.fire('api:speech-owner', { own: false, reason: 'off' })],
];
for (const [name, trigger] of CANCELS) {
  test(`cancel: ${name}`, async (t) => {
    const r = await owner(t);
    r.say(1);
    assert.deepStrictEqual([r.spoken.length, r.cancels], [1, 0], 'ENTER: it speaks');
    await trigger(r);
    assert.strictEqual(r.cancels, 1);
  });
}

test('what must not cancel: a terminal reply, a turn of another session, a recording end, the same session shown again', async (t) => {
  const r = await owner(t);
  r.say(1);
  r.speech.typed('\x1b[I');
  r.speech.typed('\x1b[<0;4;7M');
  activityHandler(r).fire('seatB', 'thinking', false);
  activityHandler(r).fire('seatA', 'idle', true);
  wired('setSeatRecording', r)('seatA', false);
  wired('reportFocusedSession', r)();
  r.fire('page:visibilitychange');
  assert.strictEqual(r.cancels, 0);
  r.speech.typed('\r');
  assert.strictEqual(r.cancels, 1);
});

test('every way this page sends input to a session passes the speech cancel first', () => {
  const lines = SRC.split('\n');
  const sends = lines.map((l, i) => [l, i]).filter(([l]) => /window\.api\.(?:writeToSession|seatSend)\(/.test(l));
  assert.deepStrictEqual(sends.map(([l, i]) => {
    if (/webSpeech\) webSpeech\.cancel\(\);/.test(l)) return 'same line';
    if (/^\s*if \(webSpeech\) webSpeech\.(?:cancel\(\)|typed\(data\));$/.test(lines[i - 1])) return 'line before';
    const open = lines.slice(0, i).findLastIndex((x) => x.includes('terminal.onData((data) => {'));
    if (i - open < 40 && lines[open + 1].trim() === 'if (webSpeech) webSpeech.typed(data);') return 'top of onData';
    return l.trim();
  }), ['line before', 'line before', 'top of onData', 'same line', 'window.api.writeToSession(activeSession, text);']);
  const drop = SRC.slice(SRC.indexOf("terminalContainer.addEventListener('drop'"), SRC.indexOf('window.api.writeToSession(activeSession, text);'));
  assert.match(drop, /if \(window\.__CLODEX_WEB__ \|\| !window\.require\) \{[\s\S]*?\n {4}return;\n {2}\}/, 'the last one is the desktop drop: the web page returned before it');
});

test('denial: two refused utterances show one notice, and neither is tried again', async (t) => {
  for (const refuses of ['not-allowed', 'throws']) {
    const r = await owner(t, { refuses });
    r.say(1);
    r.say(2, { text: SECOND });
    assert.deepStrictEqual(r.spoken.map((u) => u.text), [REPLY, SECOND]);
    assert.deepStrictEqual(r.notices, ['The browser blocked speech. Click anywhere on this page once, and replies will be spoken.']);
  }
});

test('an utterance cut by a cancel is no denial', async (t) => {
  const r = await owner(t, { refuses: 'interrupted' });
  r.say(1);
  assert.strictEqual(r.spoken.length, 1);
  assert.deepStrictEqual(r.notices, []);
});

test('ownership: the tick sends claim and stores the token, the untick sends release and removes it', async (t) => {
  const r = rig(t);
  r.speech.setVoice({ voice: 'Daniel', rate: 175 });
  assert.strictEqual(await r.speech.setTicked(true), true);
  assert.deepStrictEqual(r.asked, [{ action: 'claim' }]);
  assert.deepStrictEqual(r.stored(), { voice: 'Daniel', rate: 175, token: 'token-one' });
  await r.speech.setTicked(true);
  assert.strictEqual(r.asked.length, 1, 'a second save with the tick on claims nothing');
  await r.speech.setTicked(false);
  assert.deepStrictEqual(r.asked, [{ action: 'claim' }, { action: 'release' }]);
  assert.deepStrictEqual(r.stored(), { voice: 'Daniel', rate: 175 });
  assert.deepStrictEqual(r.notices, []);
});

test('ownership: a refused claim leaves the tick off, stores no token and says so', async (t) => {
  for (const claim of [{ ok: false }, new Error('socket closed')]) {
    const r = rig(t, { answer: { claim } });
    assert.strictEqual(await r.speech.setTicked(true), false);
    assert.deepStrictEqual([r.speech.state().ticked, r.stored(), r.notices.length], [false, null, 1]);
  }
});

const kept = () => memoryStore({ [STORE_KEY]: JSON.stringify({ token: 'token-one' }) });

test('ownership: a stored token is resumed at connect and again at the reconnect, which loads the page again', async (t) => {
  const store = kept();
  const first = rig(t, { store });
  assert.strictEqual(first.speech.state().ticked, true);
  await settle();
  assert.deepStrictEqual(first.asked, [{ action: 'resume', token: 'token-one' }]);
  first.say(1);
  assert.strictEqual(first.spoken.length, 1);
  first.fire('win:clodex-web-disconnected');
  first.say(2);
  assert.strictEqual(first.spoken.length, 1, 'nothing is spoken between the two connections');
  await first.speech.connected();
  assert.strictEqual(first.asked.length, 2);
  const again = rig(t, { store });
  await settle();
  assert.deepStrictEqual(again.asked, [{ action: 'resume', token: 'token-one' }]);
  assert.match(read('renderer/web/api-shim.js'), /if \(everWelcomed\) \{ location\.reload\(\); return; \}/);
});

test('ownership: a resumed page speaks its first reply though the browser starts to load its voices only when asked', async (t) => {
  const r = rig(t, { store: kept(), lazy: true });
  await settle();
  r.say(1);
  assert.deepStrictEqual(r.spoken.map((u) => [u.text, u.voice.name]), [['The violet heron landed on the north pier.', 'Daniel']]);
  assert.strictEqual(r.listAsks[0], true, 'the first ask comes after the voiceschanged listener');
});

test('ownership: a refused resume switches the tick off, removes the token and says so once', async (t) => {
  const store = kept();
  const r = rig(t, { store, answer: { resume: { ok: false } } });
  await settle();
  assert.deepStrictEqual([r.speech.state().ticked, r.stored()], [false, {}]);
  assert.deepStrictEqual(r.notices, ['Speech on this device was switched off. Tick "Speak replies on this device" in Preferences to turn it on again.']);
  await r.speech.connected();
  const again = rig(t, { store, answer: { resume: { ok: false } } });
  await settle();
  assert.deepStrictEqual([r.notices.length, r.asked.length, again.notices, again.asked], [1, 1, [], []]);
});

test('ownership: a resume cut by the connection keeps the token for the next one', async (t) => {
  let cut = true;
  const r = rig(t, { store: kept(), answer: { resume: () => {
    if (cut) throw new Error('socket closed');
    return { ok: true };
  } } });
  await settle();
  cut = false;
  assert.deepStrictEqual([r.stored(), r.notices, r.speech.state().ticked], [{ token: 'token-one' }, [], true]);
  r.say(1);
  assert.deepStrictEqual(r.spoken, []);
  await r.speech.setTicked(false);
  assert.deepStrictEqual(r.asked.map((a) => a.action), ['resume', 'resume', 'release'], 'the node drops the token only for a page that resumed it');
});

test('ownership: a resume refused after another tab stored a new token goes on with that one', async (t) => {
  const store = kept();
  const r = rig(t, { store, answer: { resume: ({ token }) => {
    if (token === 'token-one') { store.map.set(STORE_KEY, JSON.stringify({ token: 'token-two' })); return { ok: false }; }
    return { ok: true };
  } } });
  await settle();
  assert.deepStrictEqual(r.asked.map((a) => a.token), ['token-one', 'token-two']);
  assert.deepStrictEqual([r.stored(), r.notices, r.speech.state().ticked], [{ token: 'token-two' }, [], true]);
});

test('ownership: speech that moved says so and forgets the token, speech switched off by another tab is silent', async (t) => {
  for (const [reason, want] of [['moved', ['Speech moved to another device.']], ['off', []]]) {
    const r = await owner(t);
    r.fire('api:speech-owner', { own: false, reason });
    assert.deepStrictEqual([r.notices, r.speech.state().ticked, r.stored()], [want, false, {}], reason);
  }
});

test('ownership: a page that lost speech leaves the token another tab stored meanwhile', async (t) => {
  const r = await owner(t);
  r.store.map.set(STORE_KEY, JSON.stringify({ token: 'token-two' }));
  r.fire('api:speech-owner', { own: false, reason: 'moved' });
  assert.deepStrictEqual(r.stored(), { token: 'token-two' });
});

function dialog(r, { web = true } = {}) {
  const el = (extra) => ({ checked: false, value: '', textContent: 'desktop text', disabled: false, dataset: {}, style: {}, ...extra });
  const els = { prefsSpeakReplies: el(), prefsSpeakRate: el(), prefsSpeakLabel: el(), prefsSpeakHint: el(), prefsSpeakVoicesNote: el() };
  const options = [];
  els.prefsSpeakVoice = {
    dataset: {}, value: '',
    set innerHTML(html) {
      options.splice(0, options.length, ...[...html.matchAll(/<option value="([^"]*)"( selected)?>/g)].map((m) => m[1]));
      this.value = (/<option value="([^"]*)" selected>/.exec(html) || [])[1] || options[0] || '';
    },
  };
  const env = { webSpeech: web ? r.speech : null, WEB_SPEECH_TEXT: TEXT, esc: (s) => s, ...els };
  const fns = new Function(...Object.keys(env), `${['paintWebSpeech', 'saveWebSpeech', 'setSpeakSettings'].map(fnSource).join('\n')}\nreturn { paintWebSpeech, saveWebSpeech, setSpeakSettings };`)(...Object.values(env));
  return { ...els, ...fns, options };
}

const NODE_SETTINGS = { speakReplies: true, speakVoice: 'Zarvox', speakRate: 150, speakVoices: [{ name: 'Zarvox', locale: 'en_US' }] };

test('the web dialog shows the label, the hint, the local voices of this browser and its own rate, not the values of the node', async (t) => {
  const r = rig(t, { voices: [local('Uma', 'en-US'), remote('Cloud', 'en-US'), DANIEL] });
  r.speech.setVoice({ voice: 'Daniel', rate: 240 });
  const d = dialog(r);
  d.setSpeakSettings(NODE_SETTINGS);
  assert.strictEqual(d.prefsSpeakLabel.textContent, 'Speak replies on this device');
  assert.strictEqual(d.prefsSpeakHint.textContent, 'Spoken by this browser with a voice that runs on this device, when this page is in front and shows the session. Ticking it on another device moves speech there.');
  assert.deepStrictEqual(d.options, ['Uma', 'Daniel']);
  assert.deepStrictEqual([d.prefsSpeakReplies.checked, d.prefsSpeakReplies.disabled, d.prefsSpeakVoice.value, d.prefsSpeakRate.value, d.prefsSpeakVoicesNote.style.display],
    [false, false, 'Daniel', '240', 'none']);
});

test('the web dialog without a local voice disables the tick of a page that does not own speech, says why, and a save claims and releases nothing', async (t) => {
  const r = rig(t, { voices: [remote('Cloud', 'en-US')] });
  const d = dialog(r);
  d.setSpeakSettings(NODE_SETTINGS);
  assert.strictEqual(d.prefsSpeakHint.textContent, 'Speech is not available in this browser: it has no voice that runs on this device.');
  assert.deepStrictEqual([d.prefsSpeakReplies.checked, d.prefsSpeakReplies.disabled, d.options], [false, true, []]);
  d.prefsSpeakReplies.checked = true;
  await d.saveWebSpeech();
  assert.deepStrictEqual(r.asked, []);
});

test('the web dialog of an owner without a local voice keeps the tick checked and enabled, and says why', async (t) => {
  const d = dialog(await owner(t, { voices: [remote('Cloud', 'en-US')] }));
  d.setSpeakSettings(NODE_SETTINGS);
  assert.strictEqual(d.prefsSpeakHint.textContent, 'Speech is not available in this browser: it has no voice that runs on this device.');
  assert.deepStrictEqual([d.prefsSpeakReplies.checked, d.prefsSpeakReplies.disabled, d.options], [true, false, []]);
});

test('an owner without a local voice releases speech once by an untick and a save', async (t) => {
  const r = await owner(t, { voices: [remote('Cloud', 'en-US')] });
  const d = dialog(r);
  d.setSpeakSettings(NODE_SETTINGS);
  d.prefsSpeakReplies.checked = false;
  await d.saveWebSpeech();
  assert.deepStrictEqual(r.asked, [{ action: 'release' }]);
});

test('an owner without a local voice sends nothing by a save with the box still ticked', async (t) => {
  const r = await owner(t, { voices: [remote('Cloud', 'en-US')] });
  const d = dialog(r);
  d.setSpeakSettings(NODE_SETTINGS);
  await d.saveWebSpeech();
  assert.deepStrictEqual(r.asked, []);
  assert.strictEqual(r.speech.state().ticked, true);
});

test('an open web dialog without a local voice disables the tick when speech moves away, so a save cannot claim it back', async (t) => {
  const r = await owner(t, { voices: [remote('Cloud', 'en-US')] });
  const d = dialog(r);
  d.setSpeakSettings(NODE_SETTINGS);
  assert.strictEqual(d.prefsSpeakReplies.disabled, false, 'ENTER: the owner can untick');
  r.fire('api:speech-owner', { own: false, reason: 'moved' });
  d.paintWebSpeech(r.changes.at(-1));
  assert.deepStrictEqual([d.prefsSpeakReplies.checked, d.prefsSpeakReplies.disabled], [false, true]);
  d.prefsSpeakReplies.checked = true;
  await d.saveWebSpeech();
  assert.deepStrictEqual(r.asked, []);
});

test('the open web dialog follows late voices and a lost ownership without dropping the choice made in it', async (t) => {
  const r = await owner(t, { voices: [local('Uma', 'en-US'), DANIEL] });
  const d = dialog(r);
  d.paintWebSpeech();
  assert.deepStrictEqual([d.prefsSpeakVoice.value, d.prefsSpeakReplies.checked], ['Uma', true]);
  d.prefsSpeakVoice.value = 'Daniel';
  d.prefsSpeakRate.value = '150';
  r.voices = [local('Uma', 'en-US'), DANIEL, local('Anna', 'de-DE')];
  d.paintWebSpeech('voices');
  assert.deepStrictEqual([d.options, d.prefsSpeakVoice.value, d.prefsSpeakRate.value], [['Uma', 'Daniel', 'Anna'], 'Daniel', '150']);
  r.fire('api:speech-owner', { own: false, reason: 'moved' });
  d.paintWebSpeech(r.changes.at(-1));
  assert.deepStrictEqual([d.prefsSpeakReplies.checked, d.prefsSpeakVoice.value], [false, 'Daniel']);
  await d.saveWebSpeech();
  assert.deepStrictEqual(r.asked, [], 'a save after a takeover does not claim speech back');
  assert.deepStrictEqual(r.stored(), { voice: 'Daniel', rate: 150 });
});

async function savedBy(r, web) {
  const sent = [];
  const d = dialog(r, { web });
  if (web) d.setSpeakSettings(NODE_SETTINGS);
  else { d.prefsSpeakVoice.innerHTML = '<option value="Zarvox" selected>'; d.prefsSpeakRate.value = '150'; }
  d.prefsSpeakReplies.checked = true;
  const known = {
    ...d, webSpeech: web ? r.speech : null,
    window: { api: { setSettings: async (s) => { sent.push(s); }, setDefaultToolDeny: async () => {}, setDefaultSkillDeny: async () => {}, setDefaultBuiltinDeny: async () => {} } },
    collectChecked: () => [], readTerminalReports: () => 'off', refreshVoiceSubmitConfig: async () => {}, dmRoute: { refresh: async () => {} },
    collectToolChecklist: () => [], collectPrefsSkillDefaults: () => [], collectBuiltinChecklist: () => [],
    prefsClaudeCmd: { value: '' },
  };
  const scope = new Proxy(known, {
    has: (o, k) => k in o || /^(?:prefs[A-Z]|terminalWebgl|showThinking|transcriptPane)/.test(String(k)),
    get: (o, k) => (k === Symbol.unscopables ? undefined : k in o ? o[k] : /^prefs(?:ProxyEnabled|CompactOnResume|ContextHints|RemoteEnabled)$/.test(String(k)) ? { checked: false } : null),
    set: () => true,
  });
  await new Function('scope', `with (scope) { return (${fnSource('writePrefsSettings')})(); }`)(scope);
  assert.strictEqual(sent.length, 1, 'ENTER: the dialog saved');
  assert.ok('contextHints' in sent[0], 'ENTER: the other settings went out');
  return Object.fromEntries(Object.entries(sent[0]).filter(([k]) => k.startsWith('speak')));
}

test('a save from the web page sends the node none of the three speech settings and claims speech, a desktop save sends them as before', async (t) => {
  const r = rig(t);
  assert.deepStrictEqual(await savedBy(r, true), {});
  assert.deepStrictEqual(r.asked, [{ action: 'claim' }]);
  assert.deepStrictEqual(r.stored(), { voice: 'Daniel', rate: 210, token: 'token-one' });
  const desk = rig(t);
  assert.deepStrictEqual(await savedBy(desk, false), { speakReplies: true, speakVoice: 'Zarvox', speakRate: 150 });
  assert.deepStrictEqual(desk.asked, []);
});

test('the desktop dialog keeps its texts, and only a web page gets a browser speaker', () => {
  const html = read('renderer/index.html');
  assert.match(html, /<input type="checkbox" id="prefs-speak-replies">\s*<span id="prefs-speak-replies-label">Speak the final reply aloud<\/span>/);
  assert.match(html, /<p class="hint-text" id="prefs-speak-hint">Reads the agent&rsquo;s final answer aloud when it finishes a turn /);
  assert.match(html, /id="prefs-speak-voices-note"[^>]*>The voice list is what <code>say<\/code> reports/);
  assert.match(SRC, /^const webSpeech = window\.__CLODEX_WEB__ \? openWebSpeech\(window, \{$/m);
});

function renameRig({ active, others }) {
  const m = /window\.api\.renameSession\(sessionName, wanted\)\.then\((\(res\) => \{[\s\S]*?\n {4}\})\);/.exec(SRC);
  assert.ok(m, 'ENTER: the rename answer is found');
  const focused = [];
  const el = { style: {}, textContent: '', dataset: {}, classList: { toggle() {} }, remove() {} };
  const quiet = new Proxy(function f() {}, { get: (_o, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : quiet), apply: () => quiet });
  const scopeVars = {
    sessions: new Map(others.concat(active).map((n) => [n, { wrapperEl: el, terminal: null, stream: null }])),
    activeSession: active,
    window: { api: { noteFocusedSession: (n) => focused.push(n), setSidebarView: async () => {}, getProxySnapshot: null } },
    webSpeech: null, voiceCore: { refresh() {} }, emptyState: el, isSearchOpen: () => false, assistantConsole: null,
    requestAnimationFrame: () => {}, snap: {}, newNameEl: el, current: '', voiceRecordingSeat: null, voiceArmedSeat: null,
  };
  const scope = new Proxy(scopeVars, { has: (_o, k) => typeof k === 'string' && !(k in globalThis), get: (o, k) => (k === Symbol.unscopables ? undefined : k in o ? o[k] : quiet), set: (o, k, v) => { o[k] = v; return true; } });
  scopeVars.rebuildLiveRow = (name) => scopeVars.sessions.set(name, { wrapperEl: el, terminal: null, stream: null });
  const answer = (sessionName) => {
    scopeVars.sessionName = sessionName;
    return new Function('scope', `with (scope) { ${['reportFocusedSession', 'switchSession', 'removeSession'].map(fnSource).join('\n')}\nreturn ${m[1]}; }`)(scope);
  };
  return { focused, answer, active: () => scopeVars.activeSession };
}

test('a rename of the active seat reports the new name to the node once, as the last report', () => {
  const only = renameRig({ active: 'seatA', others: [] });
  only.answer('seatA')({ ok: true, name: 'seatNew' });
  assert.deepStrictEqual([only.focused, only.active()], [[null, 'seatNew'], 'seatNew']);
  const two = renameRig({ active: 'seatA', others: ['seatB'] });
  two.answer('seatA')({ ok: true, name: 'seatNew' });
  assert.deepStrictEqual([two.focused, two.active()], [['seatB', 'seatNew'], 'seatNew']);
});

test('a rename of another seat shows that seat, and reports the seat the page now shows', () => {
  const r = renameRig({ active: 'seatA', others: ['seatB'] });
  r.answer('seatB')({ ok: true, name: 'seatNew' });
  assert.deepStrictEqual([r.focused, r.active()], [['seatNew'], 'seatNew']);
});

test('the microphone popover offers no spoken-reply switch of the node on a web page', () => {
  assert.match(read('renderer/popovers/voice-popover.js'), /async function readSpeakSettings\(\) \{\n {2}if \(window\.__CLODEX_WEB__\) return null;/);
});
