'use strict';

const SCRIPT_TIMEOUT_MS = 8000;
const SKIP_TYPES = ['WebSocket', 'EventSource', 'Ping'];
const LIFECYCLE_MAX = 64;
const DONE_MAX = 64;
const POLL_MIN_MS = 100;
const STREAM_MS = 8000;
const SKIP_SCHEMES = /^(blob|data):/i;
const CHAIN_HELD_MS = 1000;
const CHAIN_GAP_MS = 250;
const CHAIN_RUN = 2;
const OPEN_MAX = 256;
const NET_WATCH_MS = 30000;
const NET_WATCH_MAX_MS = 100000;
const NET_ROWS_MAX = 200;
const NET_STEP_MS = 250;

const pathOf = (u) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return String(u).split(/[?#]/)[0]; } };
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
const keyOf = (v) => v.method + ' ' + pathOf(v.url);

const learnt = new WeakMap();
function learnOf(wc) {
  let s = learnt.get(wc);
  if (s) return s;
  const open = new Map();
  const last = new Map();
  const bg = new Set();
  s = {
    open, last, bg,
    sent(id, v) {
      if (open.has(id)) return;
      open.set(id, v);
      if (open.size > OPEN_MAX) open.delete(open.keys().next().value);
      const k = keyOf(v);
      const p = last.get(k);
      if (!p) return;
      if (!(p.held >= CHAIN_HELD_MS && v.at - p.end <= CHAIN_GAP_MS)) p.run = 0;
      else if (!p.credited) { p.credited = true; p.run += 1; }
      if (p.run >= CHAIN_RUN) bg.add(k);
    },
    ended(id, at) {
      const v = open.get(id);
      if (!v) return;
      open.delete(id);
      const k = keyOf(v);
      const p = last.get(k) || { run: 0 };
      p.end = at;
      p.held = at - v.at;
      p.credited = false;
      last.set(k, p);
    },
    reset() { open.clear(); last.clear(); bg.clear(); },
  };
  learnt.set(wc, s);
  return s;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const withTimeout = (p, ms, v = null) => {
  let t;
  return Promise.race([
    Promise.resolve(p).finally(() => clearTimeout(t)),
    new Promise((r) => { t = setTimeout(() => r(v), ms); }),
  ]);
};

function attachCdp(wc) {
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  return wc.debugger;
}

async function emulateFocus(wc) {
  const dbg = attachCdp(wc);
  await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
}

async function armIdle(wc, { network = true, now = Date.now, sleepFn = sleep, worldId, seed = false, tap = null } = {}) {
  const dbg = attachCdp(wc);
  await dbg.sendCommand('Page.enable');
  await dbg.sendCommand('Page.setLifecycleEventsEnabled', { enabled: true });
  if (network) await dbg.sendCommand('Network.enable');
  const fired = { lifecycle: [], didStopLoading: false, inPage: false, requests: 0 };
  const shared = learnOf(wc);
  const learn = tap ? { bg: shared.bg, sent() {}, ended() {}, reset() {} } : shared;
  const isBg = (k) => learn.bg.has(k);
  const inflight = new Map(seed ? [...shared.open].map(([id, v]) => [id, { ...v }]) : []);
  if (tap) for (const [id, v] of inflight) tap('open', id, v);
  const done = [];
  let lastNet = now();
  const onMsg = (_e, method, params) => {
    if (method === 'Page.lifecycleEvent') {
      fired.lifecycle.push(params.name);
      if (fired.lifecycle.length > LIFECYCLE_MAX) fired.lifecycle.shift();
    }
    else if (method === 'Network.requestWillBeSent' && !SKIP_TYPES.includes(params.type) && !SKIP_SCHEMES.test(String((params.request || {}).url || ''))) {
      const v = { url: params.request.url, method: params.request.method, at: now() };
      learn.sent(params.requestId, { ...v });
      inflight.set(params.requestId, v);
      if (tap) tap('sent', params.requestId, v);
      fired.requests++;
      if (!isBg(keyOf(v))) lastNet = now();
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      learn.ended(params.requestId, now());
      const v = inflight.get(params.requestId);
      if (v) { done.push({ path: pathOf(v.url), method: v.method, at: now(), ms: now() - v.at }); if (done.length > DONE_MAX) done.shift(); }
      if (v && tap) tap('ended', params.requestId, v, now());
      if (inflight.delete(params.requestId) && !isBg(keyOf(v))) lastNet = now();
    }
  };
  const onStop = () => { fired.didStopLoading = true; };
  const onInPage = () => { fired.inPage = true; };
  const onNav = () => learn.reset();
  dbg.on('message', onMsg);
  wc.on('did-stop-loading', onStop);
  wc.on('did-navigate-in-page', onInPage);
  wc.on('did-navigate', onNav);
  const detach = () => {
    dbg.removeListener('message', onMsg);
    wc.removeListener('did-stop-loading', onStop);
    wc.removeListener('did-navigate-in-page', onInPage);
    wc.removeListener('did-navigate', onNav);
  };
  const active = () => {
    const cut = now() - STREAM_MS;
    const aged = new Set();
    for (const m of [shared.open, inflight]) for (const v of m.values()) if (v.at <= cut) aged.add(keyOf(v));
    return [...inflight.values()].filter((v) => v.at > cut && !isBg(keyOf(v)) && !aged.has(keyOf(v)));
  };
  const fg = () => done.filter((d) => !isBg(d.method + ' ' + d.path));
  const ignoredOf = (ticking) => {
    const reqs = [...inflight.values()].filter((v) => isBg(keyOf(v)));
    const hosts = [...new Set(reqs.map((v) => hostOf(v.url)).filter(Boolean))];
    return reqs.length || ticking ? { requests: reqs.length, hosts, ticking } : null;
  };
  const wait = async ({ quietMs = 500, graceMs = 0, timeoutMs = 15000, shouldStop = null } = {}) => {
    const t0 = now();
    let lastChurn = [];
    let lastPolls = null;
    const polling = () => { const cut = now() - quietMs * 4; const recent = fg().filter((d) => d.at > cut && d.ms < 2000); const by = new Map(); for (const d of recent) { const k = d.method + ' ' + d.path; by.set(k, (by.get(k) || 0) + 1); } const tops = [...by.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, 3); if (!tops.length) return null; const keys = new Set(tops.map(([k]) => k)); const ts = recent.filter((d) => d.method + ' ' + d.path === tops[0][0]).map((d) => d.at).sort((a, b) => a - b); const everyMs = Math.round((ts[ts.length - 1] - ts[0]) / (ts.length - 1)); if (everyMs < POLL_MIN_MS) return null; const other = recent.filter((d) => !keys.has(d.method + ' ' + d.path)); if (other.length > tops.length) return null; return { paths: tops.map(([k]) => k.slice(k.indexOf(' ') + 1)), keys: [...keys], everyMs }; };
    const pub = (p) => p ? { paths: p.paths, everyMs: p.everyMs } : null;
    const held = () => { const cut = now() - 2000; const recent = fg().filter((d) => d.at > cut); if (!recent.length) return null; const by = new Map(); for (const d of recent) { const k = d.method + ' ' + d.path; by.set(k, (by.get(k) || 0) + 1); } return { n: recent.length, ...(recent.length === DONE_MAX ? { full: true } : {}), ...(by.size > 3 ? { more: by.size - 3 } : {}), top: [...by.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, 3).map(([k, n]) => ({ method: k.slice(0, k.indexOf(' ')), path: k.slice(k.indexOf(' ') + 1), n })) }; };
    const onlyPolls = (p) => active().length === 0 || (!!p && active().every((v) => p.keys.includes(v.method + ' ' + pathOf(v.url))));
    if (graceMs) await sleep(graceMs);
    try {
      for (;;) {
        if (wc.isDestroyed()) return { ok: false, reason: 'destroyed', ms: now() - t0, fired, inflight: [] };
        if (shouldStop && shouldStop()) return { ok: true, stopped: true, ms: now() - t0, fired };
        if (now() - t0 > timeoutMs) {
          const h = held();
          return { ok: false, reason: 'timeout', ms: now() - t0, fired, inflight: active().slice(0, 5).map((v) => v.url), ...(lastChurn.length ? { churn: lastChurn } : {}), ...(lastPolls ? { polls: pub(lastPolls) } : {}), ...(h ? { held: h } : {}) };
        }
        const polls = polling();
        if (polls) lastPolls = polls;
        if (!wc.isLoading() && onlyPolls(polls)) {
          const code = `new Promise(fin => {
            const seen = globalThis.__clodexChurn || (globalThis.__clodexChurn = new WeakSet()); const known = new Map(); let foreign = false; const inKnown = k => { for (let e = k; e; e = e.parentElement) if (seen.has(e)) return true; return false; };
            let last = performance.now(); const hits = new Map(); const label = k => k.tagName.toLowerCase() + (k.id ? '#' + k.id : '') + (k.classList && k.classList[0] ? '.' + k.classList[0] : '');
            const res = v => { if (v.churn || v.ticker) { const anc = new Set(); for (const k of hits.keys()) for (let e = k.parentElement; e; e = e.parentElement) anc.add(e); for (const [k, n] of hits) if (n >= 3 && !anc.has(k) && k !== document.body && k !== document.documentElement) seen.add(k); } if (known.size && !foreign) v.ticking = known.size; fin(v); };
            const mo = new MutationObserver(ms => { for (const m of ms) { const k = m.target.nodeType === 1 ? m.target : m.target.parentElement; if (!foreign && k && inKnown(k)) { known.set(k, (known.get(k) || 0) + 1); continue; } if (!foreign && m.type === 'childList') { foreign = true; for (const [e, n] of known) hits.set(e, (hits.get(e) || 0) + n); } last = performance.now(); if (k) hits.set(k, (hits.get(k) || 0) + 1); } });
            mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
            const t0 = performance.now(); const tick = () => { const q = performance.now() - last; if (q >= ${quietMs}) { mo.disconnect(); res({ state: document.readyState }); return; } if (performance.now() - t0 >= ${quietMs} * 4 && hits.size > 0 && hits.size <= 8 && [...hits.values()].every(n => n >= 3)) { mo.disconnect(); const k = [...hits.entries()].sort((a, b) => b[1] - a[1])[0][0]; res({ state: document.readyState, ticker: label(k) }); return; } if (performance.now() - t0 >= ${quietMs} * 4 + 2000) { mo.disconnect(); res({ state: document.readyState, churn: [...hits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => label(k)) }); return; } setTimeout(tick, 100); }; setTimeout(tick, 100); })`;
          const q = await withTimeout((worldId == null ? wc.executeJavaScript(code) : wc.executeJavaScriptInIsolatedWorld(worldId, [{ code }])).catch(() => null), quietMs * 4 + 3000);
          const state = q && typeof q === 'object' ? q.state : q; const ticker = q && typeof q === 'object' && q.ticker ? String(q.ticker).replace(/[^\w#.:-]/g, '').slice(0, 60) : '';
          const churn = q && typeof q === 'object' && Array.isArray(q.churn) ? q.churn.map(x => String(x).replace(/[^\w#.:-]/g, '').slice(0, 40)).filter(Boolean).slice(0, 3) : [];
          if (churn.length) lastChurn = churn;
          if (state === 'complete' && !churn.length && !wc.isLoading() && onlyPolls(polls) && (polls ? !fg().some((d) => !polls.keys.includes(d.method + ' ' + d.path) && d.at > now() - quietMs) : now() - lastNet >= quietMs)) {
            const ignored = ignoredOf(q && typeof q === 'object' ? Math.max(0, Math.floor(Number(q.ticking)) || 0) : 0);
            return { ok: true, ms: now() - t0, fired, ...(ticker ? { ticker } : {}), ...(pub(polls) ? { polls: pub(polls) } : {}), ...(ignored ? { ignored } : {}) };
          }
        }
        await sleepFn(100);
      }
    } finally {
      detach();
    }
  };
  const size = (minAgeMs = 0) => {
    const cut = now() - minAgeMs;
    return active().filter((v) => v.at <= cut).length;
  };
  const background = () => inflight.size - active().length;
  return { wait, fired, detach, size, background, reset: () => { inflight.clear(); done.length = 0; }, lastNet: () => lastNet };
}

async function waitIdle(wc, opts = {}) {
  return (await armIdle(wc, { ...opts, seed: true })).wait(opts);
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const spread = (xs) => xs.length ? { min: Math.min(...xs), median: median(xs), max: Math.max(...xs) } : null;

function netSummary(rows) {
  const by = new Map();
  for (const r of rows) { if (!by.has(r.key)) by.set(r.key, []); by.get(r.key).push(r); }
  return [...by].map(([key, rs]) => {
    const held = rs.filter((r) => r.end != null).map((r) => r.end - r.start);
    const gaps = [];
    for (let i = 0; i + 1 < rs.length; i++) if (rs[i].end != null) gaps.push(rs[i + 1].start - rs[i].end);
    const ev = [];
    for (const r of rs) ev.push([r.start, 1], [r.end == null ? Infinity : r.end, -1]);
    ev.sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
    let cur = 0;
    let most = 0;
    for (const [, d] of ev) { cur += d; most = Math.max(most, cur); }
    return { key, n: rs.length, held: spread(held), gap: spread(gaps), most };
  });
}

async function watchNet(wc, { ms = NET_WATCH_MS, match = '', now = Date.now, sleepFn = sleep, shouldStop = null } = {}) {
  const span = Math.min(NET_WATCH_MAX_MS, Math.max(1, Number(ms) || NET_WATCH_MS));
  const want = String(match);
  const rows = new Map();
  const ids = new Set();
  let more = 0;
  let cut = null;
  const stopped = () => {
    if (cut == null && shouldStop && shouldStop()) cut = now();
    return cut != null;
  };
  const add = (id, v, before) => {
    if (ids.has(id)) return;
    ids.add(id);
    if (!pathOf(v.url).includes(want)) return;
    if (rows.size >= NET_ROWS_MAX) { more++; return; }
    rows.set(id, { key: keyOf(v), method: v.method, path: pathOf(v.url), start: v.at, end: null, before });
  };
  const tap = (kind, id, v, at) => {
    if (stopped()) return;
    if (kind !== 'ended') return add(id, v, kind === 'open');
    const r = rows.get(id);
    if (r && r.end == null) r.end = at;
  };
  const t0 = now();
  const w = await armIdle(wc, { now, sleepFn, seed: true, tap });
  try {
    while (!stopped() && now() - t0 < span && !wc.isDestroyed()) await sleepFn(Math.min(NET_STEP_MS, span - (now() - t0)));
  } finally {
    w.detach();
  }
  const t1 = cut == null ? now() : cut;
  const list = [...rows.values()].sort((a, b) => a.start - b.start);
  return {
    ms: t1 - t0, seen: ids.size, more,
    rows: list.map((r) => ({ method: r.method, path: r.path, start: r.start - t0, end: r.end == null ? null : r.end - t0, ...(r.before ? { before: true } : {}) })),
    keys: netSummary(list),
    ...(cut == null ? {} : { held: true }),
  };
}

let synth = false;

function S(wc, ev) {
  synth = true;
  try { wc.sendInputEvent(ev); } finally { synth = false; }
}

const KEYS = {
  Enter: { code: 'Return', char: '\r' },
  Tab: { code: 'Tab' },
  Escape: { code: 'Escape' },
  Backspace: { code: 'Backspace' },
  Delete: { code: 'Delete' },
  ArrowUp: { code: 'Up' },
  ArrowDown: { code: 'Down' },
  ArrowLeft: { code: 'Left' },
  ArrowRight: { code: 'Right' },
  PageUp: { code: 'PageUp' },
  PageDown: { code: 'PageDown' },
  Home: { code: 'Home' },
  End: { code: 'End' },
  Space: { code: 'Space', char: ' ' },
};

function installFilters(wc, { driving, onOperator }) {
  wc.on('before-input-event', (e, i) => {
    if (synth) return;
    if (driving()) { e.preventDefault(); return; }
    if (i && (i.type === 'keyDown' || i.type === 'rawKeyDown')) onOperator();
  });
  wc.on('before-mouse-event', (e, m) => {
    if (synth) return;
    if (driving()) { e.preventDefault(); return; }
    if (m && (m.type === 'mouseDown' || m.type === 'mouseWheel')) onOperator();
  });
}

async function quietGate({ lastInputAt, quietMs = 3000, maxMs = 60000, shouldStop = null, now = Date.now, sleepFn = sleep, stepMs = 100 }) {
  const t0 = now();
  for (;;) {
    if (shouldStop && shouldStop()) return 'stopped';
    if (now() - lastInputAt() >= quietMs) return 'quiet';
    if (now() - t0 >= maxMs) return 'busy';
    await sleepFn(stepMs);
  }
}

function click(wc, pt) {
  const z = wc.getZoomFactor() || 1;
  const x = Math.round(pt.x * z);
  const y = Math.round(pt.y * z);
  S(wc, { type: 'mouseMove', x, y });
  S(wc, { type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  S(wc, { type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
}

async function typeText(wc, text) {
  for (const ch of String(text)) {
    if (ch.codePointAt(0) > 0xffff) { await wc.insertText(ch); continue; }
    S(wc, { type: 'keyDown', keyCode: ch });
    S(wc, { type: 'char', keyCode: ch });
    S(wc, { type: 'keyUp', keyCode: ch });
  }
}

function pressKey(wc, name) {
  const k = KEYS[name];
  if (!k) throw new Error(`unknown key ${name}`);
  S(wc, { type: 'keyDown', keyCode: k.code });
  if (k.char) S(wc, { type: 'char', keyCode: k.char });
  S(wc, { type: 'keyUp', keyCode: k.code });
}

async function act(wc, fn, opts = {}) {
  const idle = await armIdle(wc, opts);
  let r;
  try {
    r = await fn();
  } catch (e) {
    idle.detach();
    throw e;
  }
  return { r, idle: await idle.wait(opts) };
}

async function pinSessionCookies(ses, days = 30) {
  const all = await ses.cookies.get({});
  let n = 0;
  for (const c of all.filter((x) => x.session)) {
    const host = String(c.domain || '').replace(/^\./, '');
    const hostPrefixed = c.name.startsWith('__Host-');
    const url = (c.secure ? 'https://' : 'http://') + host + (hostPrefixed ? '/' : c.path || '/');
    try {
      await ses.cookies.set({
        url,
        name: c.name,
        value: c.value,
        domain: c.hostOnly || hostPrefixed ? undefined : c.domain,
        path: hostPrefixed ? '/' : c.path,
        secure: hostPrefixed ? true : c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expirationDate: Date.now() / 1000 + days * 86400,
      });
      n++;
    } catch {}
  }
  await ses.cookies.flushStore();
  return n;
}

module.exports = {
  withTimeout, attachCdp, emulateFocus, armIdle, waitIdle, watchNet, learnOf, NET_WATCH_MS, NET_WATCH_MAX_MS, NET_ROWS_MAX, act, pinSessionCookies, sleep, SCRIPT_TIMEOUT_MS, LIFECYCLE_MAX, STREAM_MS,
  S, installFilters, quietGate, click, typeText, pressKey, KEYS,
};
