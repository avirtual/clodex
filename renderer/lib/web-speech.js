'use strict';

const { isHumanPtyInput } = require('../../proxy-util');

const STORE_KEY = 'clodex-web-speech';
const DEFAULT_WPM = 210;
const HELD_MS = 2000;

const TEXT = {
  label: 'Speak replies on this device',
  hint: 'Spoken by this browser with a voice that runs on this device, when this page is in front and shows the session. Ticking it on another device moves speech there.',
  unavailable: 'Speech is not available in this browser: it has no voice that runs on this device.',
  blocked: 'The browser blocked speech. Click anywhere on this page once, and replies will be spoken.',
  switchedOff: 'Speech on this device was switched off. Tick "Speak replies on this device" in Preferences to turn it on again.',
  moved: 'Speech moved to another device.',
  claimFailed: 'Speech could not be switched on. The node did not answer or refused.',
};

const primaryTag = (lang) => String(lang || '').toLowerCase().split(/[-_]/)[0];

function chooseVoice(voices, { stored, host, lang }) {
  const local = voices.filter((v) => v && v.localService === true);
  const named = (name) => (name ? local.find((v) => v.name === name) : null);
  const spoken = (tag) => (tag ? local.find((v) => primaryTag(v.lang) === tag) : null);
  return named(stored) || named(host) || spoken(primaryTag(lang)) || spoken('en') || local[0] || null;
}

const utteranceRate = (wpm) => Math.min(2, Math.max(0.5, wpm / 200));

function createWebSpeech({
  synth, Utterance, storage, now = Date.now, lang, page, own: askHost,
  activeSession, inTurn, isRecording, notify, onChange = () => {},
}) {
  let owns = false;
  let ticked = false;
  let token = null;
  let hostVoice = null;
  let lastN = 0;
  let current = null;
  let held = null;
  let blockedShown = false;
  let calls = Promise.resolve();

  function read() {
    let rec = null;
    try { rec = JSON.parse(storage.getItem(STORE_KEY)); } catch {}
    const o = rec && typeof rec === 'object' ? rec : {};
    return {
      ...(typeof o.token === 'string' && o.token ? { token: o.token } : {}),
      ...(typeof o.voice === 'string' && o.voice ? { voice: o.voice } : {}),
      ...(Number.isFinite(o.rate) ? { rate: o.rate } : {}),
    };
  }
  function write(rec) {
    try { storage.setItem(STORE_KEY, JSON.stringify(rec)); } catch {}
  }
  function dropToken(dead) {
    token = null;
    const { token: stored, ...rest } = read();
    if (stored && stored === dead) write(rest);
  }

  function voices() {
    if (!synth || !Utterance) return [];
    let all = [];
    try { all = Array.from(synth.getVoices() || []); } catch {}
    return all.filter((v) => v && v.localService === true);
  }
  const voice = () => chooseVoice(voices(), { stored: read().voice, host: hostVoice, lang });
  const wpm = () => read().rate || DEFAULT_WPM;

  function cancel() {
    held = null;
    if (!current) return;
    current = null;
    try { synth.cancel(); } catch {}
  }

  function blocked() {
    if (blockedShown) return;
    blockedShown = true;
    notify(TEXT.blocked);
  }

  function say(session, text) {
    const chosen = voice();
    if (!chosen) return;
    cancel();
    try {
      const u = new Utterance(text);
      u.voice = chosen;
      u.lang = chosen.lang;
      u.rate = utteranceRate(wpm());
      const mine = { session, u };
      u.onend = () => { if (current === mine) current = null; };
      u.onerror = (e) => {
        if (current === mine) current = null;
        if (e && e.error === 'not-allowed') blocked();
      };
      current = mine;
      synth.speak(u);
    } catch {
      current = null;
      blocked();
    }
  }

  const mayspeak = (session) => owns
    && page.visibilityState === 'visible'
    && page.hasFocus()
    && session === activeSession()
    && !isRecording();

  function speak(ev) {
    const { session, text, n } = ev || {};
    if (typeof text !== 'string' || !text || !(n > lastN)) return;
    lastN = n;
    if (!mayspeak(session)) return;
    if (inTurn(session)) { held = { session, text, at: now() }; return; }
    say(session, text);
  }

  function activity(session, state, turnEnd) {
    if (state === 'thinking') {
      if (current && current.session === session) cancel();
      if (held && held.session === session) held = null;
      return;
    }
    if (!turnEnd || !held || held.session !== session) return;
    const { text, at } = held;
    held = null;
    if (now() - at <= HELD_MS && mayspeak(session)) say(session, text);
  }

  function shown(session) {
    if ((current && current.session !== session) || (held && held.session !== session)) cancel();
  }

  const ask = (action, extra) => askHost({ action, ...extra });
  const queue = (fn) => {
    const run = calls.then(fn);
    calls = run.catch(() => {});
    return run;
  };

  function off() {
    cancel();
    owns = false;
    ticked = false;
    dropToken(token);
    onChange('tick');
  }

  function connected() {
    token = read().token || null;
    if (!token) return Promise.resolve();
    ticked = true;
    return queue(async () => {
      while (token) {
        const sent = token;
        let res;
        try { res = await ask('resume', { token: sent }); } catch { return; }
        if (token !== sent) return;
        if (res && res.ok === true) { owns = true; return; }
        const stored = read().token;
        if (stored && stored !== sent) { token = stored; continue; }
        off();
        notify(TEXT.switchedOff);
      }
    });
  }

  function disconnected() {
    owns = false;
    cancel();
  }

  function ownerEvent(ev) {
    if (!ev || ev.own !== false) return;
    off();
    if (ev.reason === 'moved') notify(TEXT.moved);
  }

  function setTicked(want) {
    if (want === ticked) return Promise.resolve(true);
    if (!want) {
      cancel();
      return queue(async () => {
        const sent = token;
        const owned = owns;
        off();
        try {
          if (!owned && sent) await ask('resume', { token: sent });
          await ask('release');
        } catch {}
        return true;
      });
    }
    return queue(async () => {
      let res = null;
      try { res = await ask('claim'); } catch {}
      if (!res || res.ok !== true || typeof res.token !== 'string') {
        notify(TEXT.claimFailed);
        return false;
      }
      token = res.token;
      owns = true;
      ticked = true;
      write({ ...read(), token });
      onChange('tick');
      return true;
    });
  }

  function setVoice({ voice: name, rate }) {
    const rec = read();
    if (name) rec.voice = name;
    if (Number.isFinite(rate) && rate > 0) rec.rate = rate;
    write(rec);
  }

  function state() {
    const chosen = voice();
    return {
      available: !!chosen,
      ticked,
      voices: [...new Set(voices().map((v) => v.name))],
      voice: chosen ? chosen.name : '',
      rate: wpm(),
    };
  }

  return {
    speak, cancel, activity, shown, connected, disconnected, ownerEvent, setTicked, setVoice, state,
    typed: (data) => { if (isHumanPtyInput(data)) cancel(); },
    setHostVoice: (name) => { hostVoice = typeof name === 'string' ? name : null; },
  };
}

function openWebSpeech(win, deps) {
  const { document: doc, api } = win;
  const synth = win.speechSynthesis || null;
  let storage = null;
  try { storage = win.localStorage; } catch {}
  const speech = createWebSpeech({
    synth,
    Utterance: win.SpeechSynthesisUtterance || null,
    storage,
    lang: win.navigator && win.navigator.language,
    page: doc,
    own: (payload) => api.speechOwn(payload),
    ...deps,
  });
  api.onSpeak((ev) => speech.speak(ev));
  api.onSpeechOwner((ev) => speech.ownerEvent(ev));
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState !== 'visible') speech.cancel(); });
  win.addEventListener('clodex-web-disconnected', () => speech.disconnected());
  if (synth && typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', () => deps.onChange('voices'));
  else if (synth) synth.onvoiceschanged = () => deps.onChange('voices');
  try { if (synth) synth.getVoices(); } catch {}
  Promise.resolve(api.getSettings()).then((s) => speech.setHostVoice(s && s.speakVoice)).catch(() => {});
  speech.connected();
  return speech;
}

module.exports = { STORE_KEY, TEXT, chooseVoice, utteranceRate, createWebSpeech, openWebSpeech };
