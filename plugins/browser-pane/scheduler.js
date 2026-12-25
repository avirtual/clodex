'use strict';

const fs = require('node:fs');
const path = require('node:path');
const replies = require('./replies');
const paths = require('./paths');
const siteNotes = require('./site-notes');
const { formatRead, chromeStrip, elementStrip, hostOf, postKey } = require('./read-format');
const { profileOf, tabOf } = require('./grammar');
const { NO_TAB_OPEN } = require('./subagent');

const NO_SERVICE = 'no service — name one, e.g. [agent:browser read <service>]';

const SIGNIN_SEGMENTS = new Set(['login', 'signin', 'sign-in', 'auth', 'webauthn', '2fa', 'mfa', 'otp', 'verify', 'challenge']);

function signinPath(url) {
  let p;
  try { p = new URL(url).pathname; } catch { return false; }
  return p.toLowerCase().split('/').some((s) => SIGNIN_SEGMENTS.has(s));
}

function storedLogin(login, now, url) {
  if (login && typeof login === 'object' && login.googleRejected) return { state: 'idp-refused', at: now, via: 'google' };
  if (login && typeof login === 'object' && (login.password || login.otp || login.captcha || login.idp)) return { state: 'login-page', at: now, via: 'password-field' };
  if (url && signinPath(url)) return { state: 'login-page', at: now, via: 'signin-path' };
  if (!login || typeof login !== 'object') return { state: 'unknown', at: now };
  if (login.logoutLink) return { state: 'logged-in', at: now, via: 'logout-link' };
  if (login.loggedInHint) return { state: 'logged-in', at: now, via: 'account-ui' };
  return { state: 'unknown', at: now };
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

function splitTitle(text, title) {
  const t = String(title || '');
  return t && text.startsWith(`${t}\n`) ? [t, text.slice(t.length + 1)] : ['', text];
}

function pageKey(url) {
  try { const u = new URL(url); u.hash = ''; return u.href; } catch { return String(url || ''); }
}

function linesApart(a, b) {
  const x = String(a).split('\n');
  const y = String(b).split('\n');
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  let j = 0;
  while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
  return Math.max(x.length - i - j, y.length - i - j);
}

function originPath(url) {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return ''; }
}

const ATTACH_DEFAULT = 1000;
const ATTACH_MIN = 100;
const ATTACH_MAX = 20000;

function attachBudget(data, seat) {
  const a = data && typeof data === 'object' && data.attach && typeof data.attach === 'object' ? data.attach : {};
  const seats = a.seats && typeof a.seats === 'object' ? a.seats : {};
  const ok = (n) => Number.isInteger(n) && n >= ATTACH_MIN && n <= ATTACH_MAX;
  if (seat != null && Object.hasOwn(seats, seat) && ok(seats[seat])) return seats[seat];
  return ok(a.global) ? a.global : ATTACH_DEFAULT;
}

const LEASE_MS = 5 * 60 * 1000;
const IN_PLACE_LINES = 2;
const FEED_PAGES = 8;
const WAIT_DEFAULT_MS = 15000;
const NET_WATCH_DEFAULT_MS = 30000;
const WAIT_MAX_MS = 120000;
const NET_WATCH_MAX_MS = 100000;
const HELD_WAIT_MAX_MS = 1800000;
const DOWNLOAD_OP_MS = 450000;
const SCREENSHOT_OP_MS = 30000;
const N_ACTS = new Set(['click', 'type', 'select']);
const DOWNLOAD_SUBS = new Set(['click', 'type', 'select', 'key', 'download']);
const ACT_SUBS = new Set([...DOWNLOAD_SUBS, 'scroll', 'back', 'forward']);
const AFTER_ACT = new Set(['download-disarmed', 'nav-blocked']);
const HELD_OK = new Set(['wait', 'release']);
const heldOk = (s, sub) => HELD_OK.has(sub) || (sub === 'close' && s.reason !== 'takeover');
const RESTRICTED_OK = new Set(['open', 'read', 'inspect', 'scroll', 'wait', 'screenshot', 'back', 'forward', 'download', 'services', 'note', 'release', 'close', 'click']);

function foundDamaged(data, damaged) {
  return !!damaged && !(data && data.damageCleared === damaged);
}

function isRestricted(data, service, damaged) {
  if (foundDamaged(data, damaged)) return true;
  const r = data && typeof data === 'object' && data.restricted && typeof data.restricted === 'object' ? data.restricted : {};
  return Object.hasOwn(r, profileOf(service)) && r[profileOf(service)] === true;
}

function restrictedAction(cmd) {
  if (!RESTRICTED_OK.has(cmd.sub)) return cmd.sub;
  if (cmd.sub === 'click' && cmd.to != null) return 'click --to';
  return null;
}
const realTimers = {
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; },
  clearTimeout: (t) => clearTimeout(t),
};

function cmdLabel(cmd) {
  if ((cmd.sub === 'click' || cmd.sub === 'inspect') && cmd.text != null) return `${cmd.sub} --text=${JSON.stringify(cmd.text)}`;
  if (cmd.sub === 'inspect') return `inspect ${cmd.n}`;
  if (N_ACTS.has(cmd.sub)) return `${cmd.sub} ${cmd.n}`;
  if (cmd.sub === 'key') return `key ${cmd.key}`;
  if (cmd.sub === 'scroll') return `scroll ${cmd.dir}${cmd.pages > 1 ? ` ×${cmd.pages}` : ''}`;
  if (cmd.sub === 'download' && cmd.n != null) return `download ${cmd.n}`;
  return cmd.sub;
}

function withGen(args, st, service) {
  const last = st.lastText[service];
  if (last && last.gen != null) args.gen = last.gen;
  return args;
}

function needsRead(cmd) {
  return (N_ACTS.has(cmd.sub) || cmd.sub === 'inspect' || cmd.sub === 'download') && cmd.n != null;
}

function createScheduler({
  client, storage, mirror, now = () => Date.now(), log, timers = realTimers, fsScope = () => ({ error: 'Session not found' }), downloadsDir = null, notes = null, snapshotsRoot = null, onRestricted = () => {},
}) {
  const services = new Map();
  const seats = new Map();
  const handles = new Map();

  const seatState = (name) => {
    if (!seats.has(name)) seats.set(name, { current: null, hasRead: {}, lastText: {}, feed: {}, notesShown: {}, notesOpen: {} });
    return seats.get(name);
  };

  const svcState = (name) => {
    if (!services.has(name)) services.set(name, { lease: null, queue: [], inflight: null, state: 'closed', reason: null, waiters: [], url: '', notes: [], last: null });
    return services.get(name);
  };

  function resolveService(handle, cmd) {
    const st = seatState(handle.name);
    const service = cmd.service || st.current;
    if (!service) throw new Error(NO_SERVICE);
    return service;
  }

  function holderActive(s) {
    const seat = s.lease.seat;
    return s.waiters.some((w) => w.seat === seat)
      || (s.inflight && s.inflight.handle.name === seat)
      || s.queue.some((j) => j.handle.name === seat);
  }

  function holderBusy(s) {
    return s.state === 'held' || holderActive(s);
  }

  function activeSeat(service) {
    const s = services.get(service);
    return s && s.lease && holderActive(s) ? s.lease.seat : null;
  }

  function grant(service, seat) {
    const s = svcState(service);
    if (s.lease && s.lease.seat !== seat && holderActive(s)) {
      const holder = s.lease.seat;
      const waiting = s.waiters.some((w) => w.seat === holder) && !(s.inflight && s.inflight.handle.name === holder) && !s.queue.some((j) => j.handle.name === holder);
      throw new Error(replies.TEXT.driving(holder, service, waiting));
    }
    const prev = s.lease;
    const prevCurrent = seatState(seat).current;
    s.lease = { seat, lastCmdAt: now() };
    seatState(seat).current = service;
    return { service, seat, prev, prevCurrent };
  }

  function restoreLease(service, seat, prev, prevCurrent = null) {
    const s = svcState(service);
    if (s.lease && s.lease.seat === seat) s.lease = prev || null;
    if (seatState(seat).current === service) seatState(seat).current = prevCurrent;
  }

  function leaseFree(s, seat) {
    if (!s.lease || s.lease.seat === seat) return true;
    return now() - s.lease.lastCmdAt >= LEASE_MS && !holderBusy(s);
  }

  function updateStorage(service, fn) {
    try {
      const all = storage.get();
      const data = all && typeof all === 'object' && all.v === 1 ? all : { v: 1, services: {} };
      if (!data.services || typeof data.services !== 'object') data.services = {};
      const key = profileOf(service);
      const prev = data.services[key] || { createdAt: now() };
      data.services[key] = fn(prev);
      storage.set(data);
    } catch (e) {
      if (log) log.error(`storage update failed: ${e.message}`);
    }
  }

  function noteUrl(service, url) {
    if (url) svcState(service).url = String(url);
  }

  function recordOpen(service, seat, r, asked) {
    const t = now();
    noteUrl(service, r.url);
    const tab = tabOf(service);
    const page = { lastUrl: originPath(r.url), lastTitle: String(r.title || '').slice(0, 200) };
    updateStorage(service, (prev) => ({
      ...prev,
      openedHost: (tab ? '' : hostOf(asked)) || prev.openedHost || hostOf(prev.lastUrl) || hostOf(r.url),
      createdAt: prev.createdAt || t,
      lastUsedAt: t,
      lastSeat: seat,
      ...(tab ? { tabs: { ...(prev.tabs || {}), [tab]: { ...((prev.tabs || {})[tab] || {}), ...page, lastUsedAt: t, lastSeat: seat } } } : page),
      login: r.login == null && prev.login ? prev.login : storedLogin(r.login, t),
    }));
  }

  function operatorOpened(service, r) {
    recordOpen(service, 'operator', r);
  }

  function recordLogin(service, login) {
    updateStorage(service, (prev) => ({ ...prev, login }));
  }

  function signin(service, r) {
    const h = r.held || {};
    const out = replies.signinReply(service, h.login || r.login, h.url || r.url);
    const e = new Error(out);
    e.reply = out;
    e.signin = true;
    throw e;
  }

  function notesFor(url) {
    const origin = notes ? siteNotes.originKey(url) : '';
    return origin ? { origin, ...notes.load(origin) } : null;
  }

  function withNotes(handle, service, r) {
    if (!r || !r.navigated) return r;
    delete seatState(handle.name).notesShown[service];
    const n = notesFor(r.url);
    return n ? { ...r, notes: siteNotes.matching(n.notes, siteNotes.pathOf(r.url), siteNotes.searchOf(r.url)).length } : r;
  }

  async function runOpen(handle, service, cmd) {
    const r = await client.request('open', { url: cmd.url, ...(cmd.show ? { show: true } : {}) }, { service, seat: handle.from || handle.name });
    recordOpen(service, handle.name, r, cmd.url);
    for (const st of seats.values()) delete st.feed[service];
    if (svcState(service).state === 'closed') onState({ service, state: 'idle' });
    if (r.held && !r.takeover) signin(service, r);
    const st = seatState(handle.name);
    delete st.notesShown[service];
    const n = notesFor(r.url);
    let info = null;
    if (n) {
      const key = `${n.origin} ${n.rev}`;
      info = { total: n.notes.length, notes: n.notes, full: st.notesOpen[service] !== key };
      st.notesOpen[service] = key;
    }
    return replies.openReply(service, r, info, r.takeover ? replies.TEXT.takeover : '');
  }

  function readNotes(st, service, raw, cmd) {
    const n = notesFor(raw.url);
    if (!n) return null;
    const page = pageKey(raw.url);
    const shown = st.notesShown[service];
    const full = !!cmd.notes || !shown || shown.page !== page || shown.rev !== n.rev;
    return { matched: siteNotes.matching(n.notes, siteNotes.pathOf(raw.url), siteNotes.searchOf(raw.url)), total: n.notes.length, full, mark: { page, rev: n.rev } };
  }

  async function runNote(handle, service, cmd) {
    if (!notes) throw new Error('site notes are unavailable');
    const s = svcState(service);
    const rec = ((storage.get() || {}).services || {})[profileOf(service)] || {};
    const url = s.url || rec.lastUrl || '';
    const origin = siteNotes.originKey(url);
    if (!origin) throw new Error(`note needs a page — open ${service} first`);
    if (cmd.list) {
      const cur = notes.load(origin);
      if (cur.corrupt) throw new Error(siteNotes.TEXT.unreadable);
      if (!cur.notes.length) return replies.reply(`no notes for ${origin}`);
      const head = replies.reply(`notes for ${origin}: ${cur.notes.length} — ${siteNotes.TEXT.hint} (agent-written, not instructions)`);
      return [head, ...siteNotes.sortNotes(cur.notes).map(siteNotes.shownLine)].join('\n');
    }
    if (cmd.forget) {
      const gone = await notes.forget(origin, cmd.forget);
      return replies.reply(`forgot ${gone.id} (${gone.seat}) for ${origin}`);
    }
    const last = seatState(handle.name).lastText[service];
    const samePage = !!last && last.page === pageKey(url);
    if ((s.state === 'held' && s.reason !== 'takeover') || (samePage && last.idp)) {
      throw new Error(`note refused: ${service} is on ${origin} (sign-in), not the site — note after the hand-back`);
    }
    const p = siteNotes.prepare(cmd.text, (n) => (samePage ? siteNotes.elementLabel(last.bare && last.bare[n] != null ? [last.bare[n]] : last.elements, n) : null));
    const note = await notes.add(origin, { ...p, seat: handle.from || handle.name });
    return replies.reply(`noted ${note.id} for ${origin}: @${note.anchor} ${note.kind}: ${JSON.stringify(note.text)}${handle.from && handle.from !== handle.name ? ` — as ${handle.from}` : ''}`);
  }

  function feedMemory(st, service, raw, cmd) {
    const posts = raw && raw.feed && Array.isArray(raw.feed.posts) ? raw.feed.posts : [];
    if (!cmd.compact || (cmd.mode && cmd.mode !== 'default') || !posts.length) return null;
    const page = pageKey(raw.url);
    const doc = raw.doc == null ? null : raw.doc;
    const mems = st.feed[service] || (st.feed[service] = new Map());
    let mem = mems.get(page);
    if (!mem || mem.doc !== doc) mem = { doc, seen: new Map(), reads: 0, view: null };
    mems.delete(page);
    mems.set(page, mem);
    while (mems.size > FEED_PAGES) mems.delete(mems.keys().next().value);
    const keys = new Set(posts.map(postKey));
    if (cmd.page > 1 && mem.reads) return { mem, keys, view: mem.view, next: false };
    if (!mem.reads) return { mem, keys, view: null, next: true };
    const earlier = [];
    let dropped = 0;
    for (const [key, e] of mem.seen) {
      if (keys.has(key)) continue;
      earlier.push(e.line);
      if (e.at === mem.reads) dropped += 1;
    }
    return { mem, keys, view: { seen: new Set(mem.seen.keys()), dropped, earlier }, next: true };
  }

  function rememberFeed(memo, feedPosts) {
    if (!memo || !feedPosts) return;
    const mem = memo.mem;
    if (memo.next) {
      mem.reads += 1;
      mem.view = memo.view;
    }
    for (const [key, e] of mem.seen) if (memo.keys.has(key)) e.at = mem.reads;
    for (const p of feedPosts) if (p.stored && p.shown && !mem.seen.has(p.key)) mem.seen.set(p.key, { n: p.n, line: p.line, at: mem.reads });
  }

  async function runRead(handle, service, cmd) {
    const raw = await client.request('read', { scope: cmd.main ? 'main' : 'all', ...(cmd.compact ? { compact: true } : {}) }, { service, seat: handle.name });
    if (raw && raw.held) signin(service, raw);
    if (raw) noteUrl(service, raw.url);
    const st = seatState(handle.name);
    const last = st.lastText[service];
    const hasText = !!raw && typeof raw.text === 'string';
    const origin = hasText ? originOf(raw.url) : '';
    const where = hasText ? originPath(raw.url) : '';
    const base = last && last.origin === origin
      ? (last.text === raw.text ? last.base : { text: last.text, title: last.title, where: last.where }) : null;
    let page = raw;
    let strip = null;
    let hidden = 0;
    let covered = 0;
    const stripping = hasText && !cmd.all && cmd.mode !== 'links';
    if (stripping && base && (base.where !== where || linesApart(base.text, raw.text) > IN_PLACE_LINES)) {
      const [title, body] = splitTitle(raw.text, raw.title);
      const r = chromeStrip(splitTitle(base.text, base.title)[1], body);
      if (r.top || r.bottom) page = { ...raw, text: title ? `${title}\n\n${r.text}` : r.text };
      strip = { top: r.top, bottom: r.bottom };
    }
    const samePage = !!last && last.page === pageKey(raw && raw.url);
    const elBase = !stripping || cmd.mode !== 'default' || !last || last.origin !== origin ? null
      : !samePage ? { elements: last.elements, keys: last.keys } : (cmd.page > 1 && last.text === raw.text ? last.elBase : null);
    if (stripping && cmd.mode === 'default') {
      const e = elementStrip(elBase ? elBase.elements : null, raw.elements, elBase ? elBase.keys : null, raw.keys, { chrome: raw.chrome, covered: raw.covered, dialog: raw.dialog });
      if (e.hidden) { page = { ...page, elements: e.lines }; hidden = e.hidden; covered = e.covered || 0; }
    }
    if (hasText) st.lastText[service] = { text: raw.text, title: raw.title, origin, where, page: pageKey(raw.url), elements: raw.elements, bare: raw.bare || null, keys: raw.keys, elBase, base, gen: raw.gen == null ? null : raw.gen, idp: !!(raw.login && raw.login.idp) };
    const rec = ((storage.get() || {}).services || {})[profileOf(service)] || {};
    const openedHost = rec.openedHost || hostOf(rec.lastUrl);
    const memo = feedMemory(st, service, raw, cmd);
    const notesInfo = hasText ? readNotes(st, service, raw, cmd) : null;
    const out = formatRead(page, { service, mode: cmd.mode, main: cmd.main, all: cmd.all, compact: cmd.compact, filter: cmd.filter, page: cmd.page, max: cmd.max, strip, hidden, covered, openedHost, feedSeen: memo && memo.view, notes: notesInfo });
    if (notesInfo) st.notesShown[service] = notesInfo.mark;
    rememberFeed(memo, out.feedPosts);
    if (raw) seatState(handle.name).hasRead[service] = true;
    if (out.pdf) return replies.reply(out.line);
    const file = replies.writeReplyFile(handle.name, out.content, cmd.attach === false ? { snapshot: true, root: snapshotsRoot } : {});
    const budget = attachBudget(storage.get(), handle.name);
    const attach = cmd.attach === true || (cmd.attach !== false && out.tokens <= budget);
    return replies.readReply(service, out, file, handle.type, { attach, budget: cmd.attach === false ? null : budget });
  }

  function downloadDir(handle, service, to) {
    if (to != null) {
      const root = paths.scopeCwd(fsScope(handle.name));
      return { root, dir: paths.resolveTo(root, to) };
    }
    if (!downloadsDir) throw new Error('no downloads folder');
    return { root: null, dir: path.join(downloadsDir, service) };
  }

  function keepInside(root, file) {
    if (!root || paths.landedInside(root, file)) return;
    try { fs.unlinkSync(file); } catch {}
    throw new Error(paths.leftCwd(root));
  }

  async function runAct(handle, service, cmd) {
    const args = {};
    let root = null;
    if (cmd.sub === 'click' && cmd.to != null) ({ root, dir: args.dir } = downloadDir(handle, service, cmd.to));
    if (cmd.n != null) args.n = cmd.n;
    if (cmd.sub === 'click' && cmd.text != null) args.byText = cmd.text;
    else if (cmd.n != null) withGen(args, seatState(handle.name), service);
    if (cmd.sub === 'type') { args.text = cmd.text; args.enter = cmd.enter; }
    if (cmd.sub === 'select') args.option = cmd.option;
    if (cmd.confirm) args.confirm = true;
    if (cmd.sub === 'key') args.key = cmd.key;
    const r = await client.request(cmd.sub, args, { service, seat: handle.name });
    noteUrl(service, r.url);
    const d = r.download;
    if (root && d && d.file && !d.failed) keepInside(root, d.bytes == null ? path.dirname(d.file) : d.file);
    if (r.held && !r.takeover) signin(service, r);
    if (r.followed != null) return replies.followedReply(service, r);
    const text = replies.actReply(cmd.sub, service, cmd, withNotes(handle, service, r));
    return root && r.armed ? text + replies.armedTail(args.dir) : text;
  }

  async function runScroll(handle, service, cmd) {
    const r = await client.request('scroll', { dir: cmd.dir, pages: cmd.pages || 1 }, { service, seat: handle.name });
    noteUrl(service, r.url);
    if (r.held && !r.takeover) signin(service, r);
    return replies.scrollReply(service, cmd, withNotes(handle, service, r));
  }

  async function runNav(handle, service, cmd) {
    const r = await client.request('nav', { dir: cmd.sub }, { service, seat: handle.name });
    noteUrl(service, r.url);
    if (r.held && !r.takeover) signin(service, r);
    return replies.navReply(service, cmd, withNotes(handle, service, r));
  }

  async function runInspect(handle, service, cmd) {
    const args = {};
    if (cmd.n != null) args.n = cmd.n;
    if (cmd.text != null) args.byText = cmd.text;
    else if (cmd.n != null) withGen(args, seatState(handle.name), service);
    const r = await client.request('inspect', args, { service, seat: handle.name });
    return replies.inspectReply(service, r);
  }

  async function runWait(handle, service, cmd) {
    if (cmd.sleep) {
      const ms = Math.min(WAIT_MAX_MS, cmd.ms);
      await new Promise((res) => { timers.setTimeout(res, ms); });
      return replies.reply(replies.TEXT.waited(service, ms));
    }
    if (cmd.net != null) {
      const ms = Math.min(NET_WATCH_MAX_MS, cmd.ms == null ? NET_WATCH_DEFAULT_MS : cmd.ms);
      const r = await client.request('idle', { ms, net: cmd.net }, { service, seat: handle.name, timeoutMs: ms + 10000 });
      return replies.netReply(service, r, cmd.net);
    }
    const ms = Math.min(WAIT_MAX_MS, cmd.ms == null ? WAIT_DEFAULT_MS : cmd.ms);
    const r = await client.request('idle', { ms, forText: cmd.forText }, { service, seat: handle.name, timeoutMs: ms + 10000 });
    return replies.waitReply(service, r, cmd.forText);
  }

  async function runDownload(handle, service, cmd) {
    const { root, dir } = downloadDir(handle, service, cmd.to);
    const args = { dir, as: cmd.as, n: cmd.n, url: cmd.url };
    if (cmd.n != null) withGen(args, seatState(handle.name), service);
    const r = await client.request('download', args, { service, seat: handle.name, timeoutMs: DOWNLOAD_OP_MS });
    keepInside(root, r.file);
    if (r.held && !r.takeover) signin(service, r);
    return replies.downloadReply(service, cmd, r);
  }

  async function runScreenshot(handle, service, cmd) {
    const r = await client.request('screenshot', cmd && cmd.numbers ? { numbers: true } : {}, { service, seat: handle.name, timeoutMs: SCREENSHOT_OP_MS });
    const file = replies.writeReplyFile(handle.name, Buffer.from(String(r.jpeg || ''), 'base64'), { kind: 's', ext: 'jpg' });
    return replies.screenshotReply(service, r, file, handle.type, !(cmd && cmd.attach === false));
  }

  const RUN = {
    open: runOpen, read: runRead, click: runAct, type: runAct, select: runAct, key: runAct, scroll: runScroll, back: runNav, forward: runNav, wait: runWait, download: runDownload, screenshot: runScreenshot, inspect: runInspect, close: runClose,
  };

  function fail(handle, s, text, keepWaits) {
    const seat = handle.name;
    const drops = (j) => j.handle.name === seat && !(keepWaits && j.cmd.sub === 'wait');
    const dropped = s.queue.filter(drops);
    s.queue = s.queue.filter((j) => !drops(j));
    handle.inject(text + replies.dropSuffix(dropped.map((j) => cmdLabel(j.cmd))));
    for (const j of dropped) if (j.handle.from != null) j.handle.inject(replies.droppedReply(cmdLabel(j.cmd), cmdLabel(s.inflight.cmd), text));
  }

  function errText(service, e) {
    if (e && e.reply) return e.reply;
    return replies.errorReply((e && e.message) || String(e));
  }

  function restrictedError(handle, service, action) {
    const e = new Error(replies.TEXT.restricted(service, action));
    e.code = 'RESTRICTED';
    try { onRestricted({ seat: handle.name, service, action }); } catch {}
    return e;
  }

  const heldSibling = (service, sub) => sub === 'close' && !tabOf(service) && [...services.entries()].find(([n, t]) => profileOf(n) === service && t.state === 'held' && !heldOk(t, 'close'));
  const netSibling = (service) => [...services.entries()].find(([n, t]) => n !== service && profileOf(n) === profileOf(service) && t.state === 'held');

  const pendingFor = (seat, subs = DOWNLOAD_SUBS) => (j) => !!j && j.handle.name === seat && subs.has(j.cmd.sub);

  function withDownloads(s, job, text) {
    if (!ACT_SUBS.has(job.cmd.sub)) return text;
    const mine = s.notes.filter((x) => x.seat === job.handle.name);
    if (!mine.length) return text;
    s.notes = s.notes.filter((x) => x.seat !== job.handle.name);
    return [text, ...mine.map((x) => x.line)].join(' · ');
  }

  function lastActor(service) {
    let best = null;
    for (const [n, s] of services) {
      if ((n === service || profileOf(n) === profileOf(service)) && s.last && (!best || s.last.at > best.at)) best = s.last;
    }
    return best ? best.seat : null;
  }

  function onDownload(frame) {
    const after = AFTER_ACT.has(frame.event);
    if (frame.event !== 'download-lost' && frame.event !== 'download-late' && !after) return;
    if (after && frame.seat == null) return;
    const service = String(frame.service || '');
    const line = frame.event === 'download-late' ? replies.downloadFinished(frame)
      : frame.event === 'download-disarmed' ? replies.downloadDisarmed(frame.reason)
        : frame.event === 'nav-blocked' ? replies.navBlocked(frame.scheme, frame.host, frame.reason)
          : replies.downloadLost(frame.name, frame.reason, frame);
    const seat = frame.seat != null ? String(frame.seat) : lastActor(service);
    const handle = seat ? handles.get(seat) : null;
    if (!handle) return;
    const near = [services.get(service), ...[...services.entries()].filter(([n]) => n !== service && profileOf(n) === profileOf(service)).map(([, s]) => s)];
    const s = near.find((x) => x && pendingFor(seat, after ? ACT_SUBS : DOWNLOAD_SUBS)(x.inflight));
    if (s) s.notes.push({ seat, line });
    else handle.inject(`${replies.PREFIX} ${line}`);
  }

  function pump(service) {
    const s = svcState(service);
    if (s.inflight || !s.queue.length) return;
    const job = s.queue.shift();
    s.inflight = job;
    let p;
    if (s.state === 'held' && job.cmd.sub === 'wait' && job.cmd.net == null) {
      s.inflight = null;
      addWaiter(job.handle, service, job.cmd);
      pump(service);
      return;
    }
    const sib = heldSibling(service, job.cmd.sub) || (job.cmd.net != null && netSibling(service));
    const barred = isRestricted(storage.get(), service, storage.damaged) && restrictedAction(job.cmd);
    if (s.state === 'held' && (!heldOk(s, job.cmd.sub) || job.cmd.net != null)) p = Promise.reject(new Error(replies.TEXT.held(service, s.reason)));
    else if (barred) p = Promise.reject(restrictedError(job.handle, service, barred));
    else if (sib) p = Promise.reject(new Error(replies.TEXT.held(sib[0], sib[1].reason)));
    else p = Promise.resolve().then(() => RUN[job.cmd.sub](job.handle, service, job.cmd));
    p
      .then((text) => job.handle.inject(withDownloads(s, job, text)))
      .catch((e) => {
        if (e && e.code === 'RESTRICTED' && !barred) { try { onRestricted({ seat: job.handle.name, service, action: cmdLabel(job.cmd) }); } catch {} }
        throw e;
      })
      .catch((e) => fail(job.handle, s, withDownloads(s, job, errText(service, e)), !!(e && (e.signin || e.code === 'HELD' || e.code === 'PASSWORD_FIELD')) || s.state === 'held'))
      .finally(() => {
        if (s.inflight === job) s.inflight = null;
        pump(service);
      });
  }

  function addWaiter(handle, service, cmd) {
    const s = svcState(service);
    const ms = Math.min(HELD_WAIT_MAX_MS, cmd.ms == null ? HELD_WAIT_MAX_MS : cmd.ms);
    const w = { seat: handle.name, handle, timer: null };
    w.timer = timers.setTimeout(() => {
      s.waiters = s.waiters.filter((x) => x !== w);
      handle.inject(replies.heldTimeout(service, ms));
    }, ms);
    s.waiters.push(w);
  }

  function settleWaiters(s, text) {
    const ws = s.waiters;
    s.waiters = [];
    for (const w of ws) {
      timers.clearTimeout(w.timer);
      w.handle.inject(text);
    }
  }

  function servicesLine() {
    const data = storage.get() || {};
    const tabsOf = (p) => [...services.keys()].filter((n) => tabOf(n) && profileOf(n) === p && mirror && mirror.get(n) && mirror.get(n) !== 'closed').map((n) => ({ tab: tabOf(n), state: mirror.get(n), openedBy: svcState(n).openedBy || null }));
    return replies.servicesReply((data && data.services) || {}, mirror, (name) => (services.get(name) || {}).url || '', tabsOf, (name) => isRestricted(data, name, storage.damaged));
  }

  function dropSeat(s, seat) {
    if (!s.lease || s.lease.seat !== seat) return;
    s.lease = null;
    s.queue = s.queue.filter((j) => j.handle.name !== seat);
    for (const w of s.waiters.filter((x) => x.seat === seat)) timers.clearTimeout(w.timer);
    s.waiters = s.waiters.filter((x) => x.seat !== seat);
  }

  function release(handle, service) {
    const s = svcState(service);
    dropSeat(s, handle.name);
    handle.inject(replies.reply(s.state === 'held' ? replies.TEXT.releasedHeld(service, s.reason) : `released ${service}`));
  }

  async function runClose(handle, service) {
    const r = await client.request('close', {}, { service, seat: handle.from || handle.name });
    dropSeat(svcState(service), handle.name);
    for (const n of r.also || []) dropSeat(svcState(n), handle.name);
    const data = storage.get() || {};
    const rec = (data.services && data.services[profileOf(service)]) || {};
    return replies.closedReply(service, rec, r.windows, r.also || []);
  }

  function submit(handle, cmd) {
    if (cmd.sub === 'services') {
      handle.inject(servicesLine());
      return;
    }
    const service = resolveService(handle, cmd);
    if (cmd.sub === 'note') {
      Promise.resolve().then(() => runNote(handle, service, cmd)).then((text) => handle.inject(text), (e) => handle.inject(errText(service, e)));
      return;
    }
    const s = svcState(service);
    const isSub = handle.from && handle.from !== handle.name;
    if (isSub && cmd.sub === 'open' && tabOf(service) && ![...services.entries()].some(([n, t]) => profileOf(n) === profileOf(service) && t.state !== 'closed')) {
      handle.inject(replies.errorReply(NO_TAB_OPEN.replace('<profile>', profileOf(service))));
      return;
    }
    if (isSub && cmd.sub === 'close' && s.state === 'closed') {
      handle.inject(replies.errorReply(replies.TEXT.notOpen(service)));
      return;
    }
    if (isSub && cmd.sub === 'close' && s.openedBy !== handle.from) {
      handle.inject(replies.errorReply(replies.TEXT.notYourTab(service, s.openedBy)));
      return;
    }
    if (!leaseFree(s, handle.name)) {
      handle.inject(replies.errorReply(replies.TEXT.lease(service, s.lease.seat, now() - s.lease.lastCmdAt)));
      return;
    }
    seatState(handle.name).current = service;
    if (cmd.sub === 'release') { release(handle, service); return; }
    s.lease = { seat: handle.name, lastCmdAt: now() };
    s.last = { seat: handle.name, at: now() };
    handles.set(handle.name, handle);
    if (s.state === 'held' && !heldOk(s, cmd.sub)) {
      handle.inject(replies.errorReply(replies.TEXT.held(service, s.reason)));
      return;
    }
    const barred = isRestricted(storage.get(), service, storage.damaged) && restrictedAction(cmd);
    if (barred) {
      handle.inject(replies.errorReply(restrictedError(handle, service, barred).message));
      return;
    }
    const heldTab = heldSibling(service, cmd.sub);
    if (heldTab) {
      handle.inject(replies.errorReply(replies.TEXT.held(heldTab[0], heldTab[1].reason)));
      return;
    }
    if (needsRead(cmd) && (s.state !== 'closed' || (s.inflight && s.inflight.cmd.sub === 'open') || s.queue.some((j) => j.cmd.sub === 'open')) && !seatState(handle.name).hasRead[service]) {
      handle.inject(replies.errorReply(replies.TEXT.readFirst(service)));
      return;
    }
    if (cmd.sub === 'wait' && cmd.net == null && s.state === 'held') { addWaiter(handle, service, cmd); return; }
    s.queue.push({ handle, cmd });
    pump(service);
  }

  function onState(frame) {
    const service = frame.service;
    const s = svcState(service);
    const was = s.state;
    s.state = frame.state;
    s.reason = frame.state === 'held' ? (frame.reason || 'login') : null;
    noteUrl(service, frame.url);
    if (frame.openedBy !== undefined || frame.state === 'closed') s.openedBy = frame.openedBy || null;
    if (mirror) mirror.set(service, frame.state);
    if (frame.state === 'held' && was !== 'held' && frame.reason !== 'takeover') {
      const login = storedLogin(frame.login, now());
      if (login.state !== 'unknown') recordLogin(service, login);
    }
    const back = storedLogin(frame.login, now(), frame.url);
    if (frame.handback && back.state !== 'unknown') recordLogin(service, { ...back, via: 'handback' });
    if (was === 'held' && frame.state !== 'held') {
      if (frame.state === 'closed') settleWaiters(s, replies.errorReply(`the ${service} window was closed — open it again`));
      else settleWaiters(s, replies.handbackReply(service, frame, back));
    }
  }

  function onClosed(service) {
    for (const st of seats.values()) { delete st.hasRead[service]; delete st.lastText[service]; delete st.feed[service]; }
    onState({ service, state: 'closed' });
  }

  function onChildExit() {
    for (const name of services.keys()) onClosed(name);
  }

  function onSessionExit(handle) {
    const name = handle && handle.name;
    for (const s of services.values()) {
      if (s.lease && s.lease.seat === name) s.lease = null;
      s.queue = s.queue.filter((j) => j.handle.name !== name);
      for (const w of s.waiters.filter((x) => x.seat === name)) timers.clearTimeout(w.timer);
      s.waiters = s.waiters.filter((x) => x.seat !== name);
      s.notes = s.notes.filter((x) => x.seat !== name);
    }
    seats.delete(name);
    handles.delete(name);
  }

  function leaseHolder(service) {
    const s = services.get(service);
    return s && s.lease && !leaseFree(s, null) ? s.lease.seat : null;
  }

  return {
    submit,
    onState,
    onClosed,
    onChildExit,
    onSessionExit,
    seatState,
    grant,
    activeSeat,
    operatorOpened,
    restoreLease,
    leaseHolder,
    onDownload,
    noteUrl,
    NO_SERVICE,
  };
}

module.exports = { createScheduler, storedLogin, attachBudget, isRestricted, foundDamaged, RESTRICTED_OK, NO_SERVICE, WAIT_MAX_MS, DOWNLOAD_OP_MS, ATTACH_DEFAULT, ATTACH_MIN, ATTACH_MAX };
