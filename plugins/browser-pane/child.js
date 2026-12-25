'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const driver = require('./driver');
const scripts = require('./page-scripts');
const lock = require('./lock');
const { TEXT, downloadReason, downloadNotStarted, DOWNLOAD_ARM_MS, DOWNLOAD_MAX_BYTES } = require('./replies');
const paths = require('./paths');
const urlpolicy = require('./urlpolicy');
const keys = require('./keys');
const { changedRegion, CHANGE_MAX, hostOf } = require('./read-format');
const { NAME_RE, profileOf, tabOf } = require('./grammar');
const act = (wc, fn, opts = {}) => driver.act(wc, fn, { worldId: scripts.ISOLATED_WORLD, ...opts });
const waitIdle = (wc, opts = {}) => driver.waitIdle(wc, { worldId: scripts.ISOLATED_WORLD, ...opts });

const BAR_HEIGHT = 40;
const MAX_WINDOWS = 8;
const PIN_DEBOUNCE_MS = 2000;
const QUIT_CAP_MS = 2000;
const OPEN_IDLE_MS = 15000;
const LOAD_TIMEOUT_MS = 25000;
const ACT_IDLE_MS = 15000;
const DOWNLOAD_START_MS = 30000;
const DOWNLOAD_DONE_MS = 300000;
const CLICK_DOWNLOAD_MS = 5000;
const NAV_REPORT_MS = 10000;
const SNAP_MS = 2000;
const LATE_CHANGE_MS = 3000;
const LATE_STEP_MS = 500;
const BASELINE_GAP_MS = 300;
const ORIGINS_MAX = 8;
const NUMBERS_SCHEMA = 1;
const NUMBERS_SAVE_MS = 1000;
const PARENT_POLL_MS = 5000;
const SLUG_MAX = 120;
const GEN_OPS = new Set(['click', 'type', 'select', 'download', 'inspect']);
const HMS = /\b\d{1,2}\s?:\s?\d{2}\s?:\s?\d{2}\b/g;
const CLASS_NOISE = /focus|hover|ripple/i;
const LOADING_INFLIGHT_MS = 300;
const CLICKISH = ['click', 'mousedown', 'pointerdown', 'mouseup'];
const FLASH_MS = 4000;
const BAR_MSG_MS = 5000;
const DENY_DEDUPE_MS = 1000;
const SHOT_WIDTH = 1280;
const SHOT_QUALITY = 80;
const CODES = new Set(['NOT_OPEN', 'NO_ELEMENT', 'HELD', 'OPERATOR_BUSY', 'PASSWORD_FIELD', 'NOT_SELECT', 'NO_OPTION',
  'NOT_EDITABLE', 'BAD_URL', 'NAV_FAILED', 'TOO_MANY_WINDOWS', 'CLOSED', 'TIMEOUT', 'INTERNAL', 'DOWNLOAD_TIMEOUT', 'DOWNLOAD_FAILED', 'AMBIGUOUS', 'DENIED', 'CONSEQUENTIAL', 'COVERED', 'RESTARTED', 'NO_HISTORY', 'RESTRICTED']);
const SERVICE_OPS = new Set(['open', 'read', 'click', 'type', 'key', 'scroll', 'nav', 'select', 'idle', 'hold', 'handback', 'show', 'download', 'screenshot', 'forget', 'close', 'inspect', 'policy', 'bar']);

function codedError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

const CHALLENGE_RE = /^https:\/\/challenges\.cloudflare\.com\/cdn-cgi\/challenge-platform\//;
const CHALLENGE_TITLE_RE = /^just a moment|checking your browser|verify you are human|attention required/i;

function framesOf(wc) {
  try {
    return wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame).map((f) => f.url).filter((u) => u && u !== 'about:blank');
  } catch {
    return [];
  }
}

function challenged(login, frames, title) {
  if (login && !login.captcha && CHALLENGE_TITLE_RE.test(String(title || '')) && frames.some((u) => CHALLENGE_RE.test(u))) login.captcha = true;
  return login;
}

function signinOf(login) {
  if (!login) return null;
  if (login.idp === 'google' || login.googleRejected) return 'idp';
  if (login.password) return 'login';
  if (login.otp) return 'otp';
  if (login.captcha) return 'captcha';
  if (login.idp) return 'idp';
  return null;
}

function argValue(argv, key) {
  const pre = `--${key}=`;
  const hit = (argv || []).find((a) => typeof a === 'string' && a.startsWith(pre));
  return hit ? hit.slice(pre.length) : null;
}

function allowedNav(url) {
  if (url === 'about:blank') return true;
  try {
    const p = new URL(url).protocol;
    return p === 'http:' || p === 'https:';
  } catch { return false; }
}

function checkOpenUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw codedError('BAD_URL', `not a URL: ${url}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw codedError('BAD_URL', `only http: and https: URLs can be opened, not ${u.protocol}`);
  if (u.username || u.password) throw codedError('BAD_URL', 'a URL with user:pass@ is refused');
  return url;
}

function magicOf(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(5);
    const n = fs.readSync(fd, buf, 0, 5, 0);
    const head = buf.slice(0, n).toString('latin1');
    if (head === '%PDF-') return 'pdf';
    if (/^(<!doc|<html)/i.test(head)) return 'html';
    return null;
  } catch {
    return null;
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch {}
  }
}

function sameUrl(a, b) {
  try { return new URL(a).href === new URL(b).href; } catch { return a === b; }
}

function keepOrFold(out, w, isReserved) {
  if (w.nameHint || w.abandoned) return out;
  const dup = paths.sameFileIn(out.file, isReserved);
  if (!dup) return out;
  try { fs.unlinkSync(out.file); } catch {}
  return { ...out, file: dup, magic: magicOf(dup), same: true };
}

async function settleDownload(w, deadline) {
  const within = (p) => {
    let t;
    return Promise.race([p, new Promise((r) => { t = setTimeout(() => r(undefined), Math.max(0, deadline - Date.now())); })])
      .finally(() => clearTimeout(t));
  };
  const item = await within(w.started);
  if (!item) return null;
  const head = { file: item.getSavePath(), mime: item.getMimeType(), url: (item.getURLChain() || [])[0] || '' };
  try {
    const out = await within(w.done);
    if (!out) {
      w.abandoned = true;
      return { ...head, bytes: null };
    }
    return { file: out.file, bytes: out.bytes, mime: out.mime, url: out.url || head.url, ...(out.same ? { same: true } : {}), ...(out.fromServer ? { fromServer: true } : {}) };
  } catch (e) {
    return { ...head, bytes: null, failed: String((e && e.message) || e).replace(/^DOWNLOAD_FAILED: /, '') };
  }
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

function blankNumbers(origin) {
  return { origin, numbers: new Map(), byN: new Map(), nextN: 1, volatile: new Set(), lastRead: null, listed: new Set(), restoredAt: null };
}

function originSlug(origin) {
  return String(origin).toLowerCase().replace(/[^a-z0-9.-]/g, '_').slice(0, SLUG_MAX);
}

function numbersFile(dir, origin) {
  return path.join(dir, originSlug(origin) + '.json');
}

const persistable = (dir, origin) => !!dir && !!origin && origin !== 'null';

function loadNumbers(dir, origin, now = Date.now()) {
  if (!persistable(dir, origin)) return null;
  const file = numbersFile(dir, origin);
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!j || j.v !== NUMBERS_SCHEMA || j.origin !== origin || !j.numbers || typeof j.numbers !== 'object' || !Number.isInteger(j.nextN)) return null;
  const e = blankNumbers(origin);
  for (const [k, n] of Object.entries(j.numbers)) {
    if (!Number.isInteger(n) || n < 1) continue;
    e.numbers.set(k, n);
    e.byN.set(n, k);
  }
  e.nextN = Math.max(1, j.nextN, ...[...e.byN.keys()].map((n) => n + 1));
  for (const v of Array.isArray(j.volatile) ? j.volatile : []) e.volatile.add(String(v));
  for (const n of Array.isArray(j.listed) ? j.listed : []) if (Number.isInteger(n)) e.listed.add(n);
  let mtime = '';
  try { mtime = fs.statSync(file).mtime.toISOString(); } catch {}
  e.restoredAt = typeof j.savedAt === 'string' ? j.savedAt : mtime;
  try { fs.utimesSync(file, now / 1000, now / 1000); } catch {}
  return e;
}

function notOpenError(name, opened, numbersDir, known = []) {
  let saved = [];
  try { saved = fs.readdirSync(numbersDir).filter((f) => !f.startsWith('.')); } catch {}
  if (opened.has(name) || saved.includes(profileOf(name)) || known.includes(profileOf(name))) return codedError('NOT_OPEN', `${name} is not open — [agent:browser open ${name}] <url>`);
  return codedError('NOT_OPEN', TEXT.notService(name, [...new Set([...opened, ...saved, ...known])].sort()));
}

function pruneNumbers(dir, max = ORIGINS_MAX) {
  let names;
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return; }
  const files = names.map((f) => {
    const file = path.join(dir, f);
    try { return { file, at: fs.statSync(file).mtimeMs }; } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.at - a.at);
  for (const { file } of files.slice(max)) { try { fs.unlinkSync(file); } catch {} }
}

function saveNumbers(dir, e, now = Date.now()) {
  if (!e || !persistable(dir, e.origin)) return false;
  const file = numbersFile(dir, e.origin);
  const body = {
    v: NUMBERS_SCHEMA, origin: e.origin, numbers: Object.fromEntries(e.numbers), nextN: e.nextN, volatile: [...e.volatile], listed: [...e.listed], savedAt: new Date(now).toISOString(),
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body));
    fs.renameSync(tmp, file);
    fs.utimesSync(file, now / 1000, now / 1000);
  } catch { return false; }
  pruneNumbers(dir);
  return true;
}

function flushNumbers(svc, now = Date.now()) {
  if (!svc.dirty) return;
  for (const e of svc.dirty) saveNumbers(svc.numDir, e, now);
  svc.dirty.clear();
}

function forgetNumbers(svc, dir) {
  if (svc) {
    if (svc.saveTimer) clearTimeout(svc.saveTimer);
    svc.saveTimer = null;
    if (svc.dirty) svc.dirty.clear();
    if (svc.origins) svc.origins.clear();
    svc.num = null;
    svc.numDir = null;
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}

function genRefusal(service, op, args, gen) {
  if (!GEN_OPS.has(op) || !args || args.n == null || args.byText != null || args.gen === undefined) return null;
  return Number(args.gen) === gen ? null : codedError('RESTARTED', TEXT.restarted(service));
}

function numState(svc, url) {
  const origin = originOf(url);
  let e = svc.origins.get(origin);
  if (e) svc.origins.delete(origin);
  else e = loadNumbers(svc.numDir, origin) || blankNumbers(origin);
  svc.origins.set(origin, e);
  while (svc.origins.size > ORIGINS_MAX) svc.origins.delete(svc.origins.keys().next().value);
  svc.num = e;
  return { known: Object.fromEntries(e.numbers), next: e.nextN, volatile: [...e.volatile] };
}

function mergeNumbers(svc, out) {
  const e = svc.num;
  if (!e || !out || !out.assigned) return;
  for (const [k, n] of Object.entries(out.assigned)) { e.numbers.set(k, Number(n)); e.byN.set(Number(n), k); }
  if (Number(out.next) > e.nextN) e.nextN = Number(out.next);
  if (!svc.numDir) return;
  if (!svc.dirty) svc.dirty = new Set();
  svc.dirty.add(e);
  if (svc.scheduleSave) svc.scheduleSave();
}

function numberRefusal(service, n, stored, verdict) {
  if (stored == null) return codedError('NO_ELEMENT', TEXT.unknownN(service, n));
  if (verdict === 'ok') return null;
  const p = keys.parseStored(stored);
  const label = p.label.length > 60 ? p.label.slice(0, 59) + '…' : p.label;
  if (verdict === 'ambiguous') return codedError('AMBIGUOUS', TEXT.ambiguousN(service, n, label, p.context));
  if (verdict && verdict.verdict === 'retired') return codedError('NO_ELEMENT', TEXT.retiredN(service, n, verdict.now));
  return codedError('NO_ELEMENT', TEXT.noElement(service, n));
}

function navOf({ docBefore, docAfter, hrefBefore, hrefAfter, titleBefore, titleAfter, download = false }) {
  const moved = !sameUrl(hrefBefore, hrefAfter);
  if (docAfter === docBefore && moved && titleAfter != null && titleAfter !== titleBefore) return { navigated: true, inPage: true, titleChanged: true };
  if (docAfter === docBefore) return moved ? { navigated: true, inPage: true } : { navigated: false };
  if (download && !moved) return { navigated: false };
  return { navigated: true };
}

const digitMask = (l) => l.replace(/\d/g, '#');

function tickersOf(a, b) {
  const out = new Set();
  if (a == null || b == null) return out;
  const x = String(a).split('\n');
  const y = String(b).split('\n');
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  let j = 0;
  while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
  for (const l of [...x.slice(i, x.length - j), ...y.slice(i, y.length - j)]) out.add(digitMask(l));
  return out;
}

const normOf = (tickers) => (l) => (tickers.has(digitMask(l)) ? `\u0001${digitMask(l)}` : l.replace(HMS, '#:##:##'));

function targetDiff(before, after) {
  if (!before || !after) return null;
  const parts = [];
  let strong = false;
  for (const [where, b, a] of [['', before.el, after.el], ['tile ', before.tile, after.tile], ['panel ', before.panel, after.panel]]) {
    if (!b || !a) continue;
    for (const k of [...new Set([...Object.keys(b), ...Object.keys(a)])]) {
      if (b[k] === a[k]) continue;
      if (k === 'class') {
        const bs = new Set(String(b[k] || '').split(/\s+/).filter(Boolean));
        const as = new Set(String(a[k] || '').split(/\s+/).filter(Boolean));
        const d = [...[...as].filter((c) => !bs.has(c)).map((c) => `+${c}`), ...[...bs].filter((c) => !as.has(c)).map((c) => `-${c}`)]
          .filter((c) => !CLASS_NOISE.test(c));
        if (d.length) parts.push(`${where}class ${d.join(' ')}`);
        continue;
      }
      strong = true;
      const q = (v) => (v == null ? 'none' : JSON.stringify(String(v).length > 60 ? `${String(v).slice(0, 59)}…` : String(v)));
      parts.push(`${where}${k} ${q(b[k])} → ${q(a[k])}`);
    }
  }
  return parts.length ? { text: parts.join(', '), strong } : null;
}

async function settleChange({
  before, tickers = new Set(), snap, target = null, targetBefore = null, sleepFn = driver.sleep, now = Date.now, lateMs = LATE_CHANGE_MS, stepMs = LATE_STEP_MS,
}) {
  const norm = normOf(tickers);
  const t0 = now();
  let changed = null;
  let tgt = null;
  for (;;) {
    const after = await snap();
    if (after != null) changed = changedRegion(before, after, CHANGE_MAX, norm);
    if (target && targetBefore) tgt = targetDiff(targetBefore, await target());
    if (changed || (tgt && tgt.strong) || now() - t0 >= lateMs) break;
    await sleepFn(stepMs);
  }
  return { changed, target: tgt ? tgt.text : null };
}

const RETIRED_PREFIX = 60;

function numberVerdict(verdict, stored, pageKeys) {
  if (verdict === 'ok' || verdict === 'ambiguous') return verdict;
  if (!pageKeys) return 'gone';
  const p = keys.parseStored(stored);
  const entries = Object.entries(pageKeys);
  if (entries.some(([, k]) => keys.parseStored(k).base === p.base)) return 'ambiguous';
  const head = p.label.slice(0, RETIRED_PREFIX);
  const now = head ? entries.find(([, k]) => { const q = keys.parseStored(k); return q.kind === p.kind && q.label.slice(0, RETIRED_PREFIX) === head; }) : null;
  return now ? { verdict: 'retired', now: Number(now[0]) } : 'gone';
}

function inspectKind(r, listeners) {
  if (!r || r.kind !== 'clickable' || r.marked || r.cursor === 'pointer' || !listeners) return r && r.kind;
  if ((listeners.types || []).some((t) => CLICKISH.includes(t)) || listeners.ancestorAt) return r.kind;
  return 'element';
}

function retiredOf(prevKeys, curKeys, sameDoc) {
  if (!prevKeys || !curKeys) return [];
  const cur = new Set(Object.values(curKeys));
  const bases = new Set([...cur].map((k) => keys.parseStored(k).base));
  return Object.entries(prevKeys)
    .filter(([, k]) => !cur.has(k) && (sameDoc || bases.has(keys.parseStored(k).base)))
    .map(([n]) => Number(n)).sort((a, b) => a - b);
}

const SIGNIN_REASONS = new Set(['login', 'otp', 'captcha', 'idp']);

function signinHold(svc) {
  return !!svc && !!svc.lock && svc.lock.state === 'held' && SIGNIN_REASONS.has(svc.lock.reason);
}

const SCROLL_DIRS = new Set(['down', 'up', 'top', 'bottom']);
const SCROLL_OVERLAP_PX = 40;

function scrollCode(dir, pages, inner) {
  if (inner) {
    const sign = dir === 'up' ? '-' : '';
    const move = dir === 'top' ? "el.scrollTo({ top: 0, behavior: 'instant' })"
      : dir === 'bottom' ? "el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })"
        : `el.scrollBy({ top: ${sign}(el.clientHeight - ${SCROLL_OVERLAP_PX}) * ${pages}, behavior: 'instant' })`;
    return `(() => { const el = document.querySelector('[data-cxb-scroller]'); if (!el) return ${scrollCode(dir, pages)}; return ${move}; })()`;
  }
  if (dir === 'top') return "window.scrollTo({ top: 0, behavior: 'instant' })";
  if (dir === 'bottom') return "window.scrollTo({ top: (document.scrollingElement || document.documentElement).scrollHeight, behavior: 'instant' })";
  const sign = dir === 'up' ? '-' : '';
  return `window.scrollBy({ top: ${sign}(window.innerHeight - ${SCROLL_OVERLAP_PX}) * ${pages}, behavior: 'instant' })`;
}

function lateMsFor(op) {
  return op === 'click' || op === 'select' ? LATE_CHANGE_MS : 0;
}

function coveredRefusal(n, el) {
  return el && el.covered ? codedError('COVERED', TEXT.covered(n, el)) : null;
}

function consequentialRefusal(n, el, confirm, redo) {
  if (!el || !el.consequential || confirm) return null;
  return codedError('CONSEQUENTIAL', TEXT.consequential(n, el.label, el.consequential, redo, el.kind));
}

const withoutHash = (url) => String(url || '').split('#')[0];

function restrictedAct(svc, args) {
  return svc.restricted || (!!args && args.restricted === true);
}

function linkOf(service, n, el, pageUrl) {
  let scheme = '';
  try { scheme = el && el.tag === 'a' && el.href ? new URL(String(el.href)).protocol : ''; } catch {}
  if (scheme !== 'http:' && scheme !== 'https:') throw codedError('RESTRICTED', TEXT.restrictedClick(service, n, el));
  if (pageUrl && String(el.href).includes('#') && withoutHash(el.href) === withoutHash(pageUrl)) throw codedError('RESTRICTED', TEXT.restrictedSamePage(service, n, el));
  if (el.consequential) throw codedError('RESTRICTED', TEXT.restricted(service, `click on [${n}] ${el.label ? JSON.stringify(String(el.label)) : 'link'}, which looks consequential (${el.consequential}),`));
  return String(el.href);
}

async function followLink(svc, frame, args, io) {
  if (frame.op !== 'click') throw codedError('RESTRICTED', TEXT.restricted(svc.name, frame.op));
  if (args.dir != null) throw codedError('RESTRICTED', TEXT.restricted(svc.name, 'click --to'));
  const byText = args.byText != null ? String(args.byText) : null;
  const what = byText != null ? `follow --text=${JSON.stringify(byText)}` : `follow [${Number(args.n)}]`;
  return io.mutating(svc, frame, what, async () => {
    let n = Number(args.n);
    let fresh = false;
    if (byText != null) ({ n, fresh } = await io.textTarget(svc, byText));
    const el = await io.resolve(svc, n);
    const url = checkOpenUrl(linkOf(svc.name, n, el, io.pageUrl(svc)));
    const hit = io.policyDenies(svc, url, 'agent');
    if (hit) throw io.deniedError(svc, url, hit, 'click');
    io.describe(svc, `follow [${n}]${el.label ? ' ' + JSON.stringify(el.label) : ''}`);
    const out = await io.load(svc, url);
    return { ...out, followed: n, ...(fresh ? { fresh: true } : {}) };
  });
}

function liveTarget(n, el, probe, service) {
  if (probe == null) throw codedError('NO_ELEMENT', TEXT.noElement(service, n));
  if (probe.off) throw codedError('NO_ELEMENT', TEXT.scrolledOut(service, n, el.label, el.kind));
  if (probe.covered) throw coveredRefusal(n, { ...el, ...probe });
  return { ...el, x: probe.x, y: probe.y };
}

function passwordRefusal(service, n, el, login) {
  const signedIn = !!login && (login.passwordChange === true || (login.password === false && !!el.password && !el.otp));
  if (signedIn) return codedError('PASSWORD_FIELD', TEXT.passwordFieldSignedIn(service, n));
  const e = codedError('PASSWORD_FIELD', TEXT.passwordField(service, n));
  e.handoff = { password: !!el.password, otp: !!el.otp };
  return e;
}

async function enterRefusal(isolated, n, args) {
  if (args.confirm) return null;
  const key = args.key === 'Space' || scripts.ARROW_KEYS.includes(args.key) ? args.key : 'Enter';
  const sub = await isolated(scripts.SUBMIT_TARGET(n, key));
  if (!sub) return codedError('INTERNAL', TEXT.submitUnknown(key));
  if (!sub.consequential) return null;
  return codedError('CONSEQUENTIAL', TEXT.consequentialSubmit(n == null ? sub.from : n, sub, key));
}

function rowChanged(lastRead, n, row) {
  const before = lastRead && lastRead.rows ? lastRead.rows[n] : null;
  return before != null && row != null && before !== row;
}

function changedOf(prevSigs, curSigs) {
  if (!prevSigs || !curSigs) return [];
  return Object.keys(curSigs).filter((n) => prevSigs[n] != null && prevSigs[n] !== curSigs[n])
    .map(Number).sort((a, b) => a - b);
}

function wireHost({ stdin, stdout, shutdown }) {
  let broken = false;
  stdout.on('error', () => {
    if (broken) return;
    broken = true;
    shutdown();
  });
  stdin.on('end', () => shutdown());
  stdin.on('close', () => shutdown());
  return (frame) => {
    if (broken) return;
    try { stdout.write(JSON.stringify({ cxb: 1, ...frame }) + '\n'); } catch { broken = true; }
  };
}

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };

function createDownloadRouter({ profile, ses, services, downloadsRoot, policyDenies, deniedError, send, render, actorOf = () => null, clock = realClock }) {
  const waiters = [];
  const reserved = new Set();
  const acts = new Map();
  const r = { waiters };
  const drop = (w) => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); };
  r.expect = ({ url = null, dir, nameHint = null, wc = null, watch = false, popups = null }) => {
    const actor = actorOf(wc) || {};
    const w = { url, dir, nameHint, wc, watch, popups, item: null, service: actor.service || null, seat: actor.seat || null };
    w.started = new Promise((res) => { w.onStart = res; });
    w.done = new Promise((res, rej) => { w.resolve = res; w.reject = rej; });
    w.done.catch(() => {});
    w.cancel = () => drop(w);
    waiters.push(w);
    return w;
  };
  const disarm = (w, reason) => {
    drop(w);
    clock.clearTimeout(w.armTimer);
    send({ event: 'download-disarmed', service: w.service, seat: w.seat, reason });
  };
  r.arm = (w, clickedAt) => {
    if (!waiters.includes(w)) return false;
    Object.assign(w, { abandoned: true, watch: true, armed: true });
    w.armTimer = clock.setTimeout(() => { if (waiters.includes(w)) disarm(w, 'expired'); }, Math.max(0, clickedAt + DOWNLOAD_ARM_MS - clock.now()));
    return true;
  };
  const armedOn = (service) => waiters.filter((x) => x.armed && x.service === service);
  r.acting = (service, seat) => {
    for (const w of armedOn(service)) disarm(w, w.seat === seat ? 'next' : 'other');
    const a = { seat, end: null, told: false };
    acts.set(service, a);
    return () => { a.end = clock.now(); };
  };
  r.navBlocked = (service, url, reason) => {
    const a = acts.get(service);
    if (!a || !a.seat || a.told) return;
    if (a.end != null && clock.now() - a.end > NAV_REPORT_MS && !armedOn(service).length) return;
    a.told = true;
    let scheme = 'unknown';
    let host = '';
    try { const u = new URL(url); scheme = u.protocol.replace(/:$/, ''); host = u.host; } catch {}
    send({ event: 'nav-blocked', service, seat: a.seat, scheme, host, reason });
  };
  ses.on('will-download', (_e, item, from) => {
    const chain = item.getURLChain();
    const url = (chain && chain[0]) || '';
    let w = waiters.find((x) => x.url && chain.some((u) => sameUrl(u, x.url)));
    if (!w) w = waiters.find((x) => !x.url && x.wc && (x.wc === from || (x.popups && x.popups.has(from))));
    if (w) { drop(w); clock.clearTimeout(w.armTimer); }
    const owner = services.get(profile) || [...services.values()].find((s) => profileOf(s.name) === profile);
    const service = (w && w.service) || (owner ? owner.name : profile);
    const lost = (reason, name, facts = {}) => send({ event: 'download-lost', service, seat: w ? w.seat : null, name: name || hostOf(url), reason, ...facts });
    const hit = owner ? (chain || []).reduce((h, u) => h || policyDenies(owner, u, w ? 'agent' : 'page'), null) : null;
    if (hit) {
      item.cancel();
      if (w) w.reject(deniedError(owner, url, hit, 'download'));
      if (!w || w.watch) lost('policy', item.getFilename());
      return;
    }
    const mime = item.getMimeType();
    const dir = w ? w.dir : path.join(downloadsRoot, profile);
    const t0 = Date.now();
    let file;
    try {
      fs.mkdirSync(dir, { recursive: true });
      file = paths.uniquePath(dir, paths.sanitizeName((w && w.nameHint) || item.getFilename(), mime), (p) => reserved.has(p));
    } catch (e) {
      item.cancel();
      if (w) w.reject(codedError('DOWNLOAD_FAILED', `DOWNLOAD_FAILED: cannot write to ${dir} (${e.code || e.message})`));
      if (!w || w.watch) lost('unwritable', item.getFilename());
      return;
    }
    item.setSavePath(file);
    reserved.add(file);
    let why = null;
    let timer = null;
    const fail = (reason, facts = {}) => {
      clock.clearTimeout(timer);
      reserved.delete(file);
      try { fs.unlinkSync(file); } catch {}
      if (w) w.reject(codedError('DOWNLOAD_FAILED', `DOWNLOAD_FAILED: ${downloadReason(reason, facts)}`));
      if (!w || w.abandoned) lost(reason, (reason === 'too-large' && item.getFilename()) || path.basename(file), facts);
    };
    const stopWith = (reason, facts) => {
      if (why) return;
      why = reason;
      fail(reason, facts);
      item.cancel();
    };
    const lastUrl = (chain && chain[chain.length - 1]) || url;
    const tooLarge = (bytes, declared) => stopWith('too-large', { bytes, declared, origin: originOf(lastUrl) });
    item.once('done', (_ev, state) => {
      if (why) {
        try { fs.unlinkSync(file); } catch {}
        return;
      }
      clock.clearTimeout(timer);
      reserved.delete(file);
      if (state !== 'completed') {
        why = state;
        fail(state);
        return;
      }
      let bytes = 0;
      try { bytes = fs.statSync(file).size; } catch {}
      const out = { file, bytes, mime, magic: magicOf(file), ms: Date.now() - t0, url, ...(w && w.nameHint ? {} : { fromServer: true }) };
      if (w) {
        const got = keepOrFold(out, w, (p) => reserved.has(p));
        w.resolve(got);
        if (w.abandoned) send({ event: 'download-late', service, seat: w.seat, file: got.file, bytes: got.bytes, mime: got.mime, ...(got.fromServer ? { fromServer: true } : {}) });
        return;
      }
      const svc = services.get(owner ? owner.name : profile);
      send({ event: 'operator-download', service: svc ? svc.name : profile, file, bytes, mime });
      if (svc) {
        svc.flash = { text: `Downloaded ${path.basename(file)} → ${dir}`, until: Date.now() + FLASH_MS };
        render(svc);
        setTimeout(() => render(svc), FLASH_MS + 50);
      }
    });
    if (w) w.onStart(item);
    const total = item.getTotalBytes();
    if (total > DOWNLOAD_MAX_BYTES) { tooLarge(total, true); return; }
    timer = clock.setTimeout(() => stopWith('timeout'), DOWNLOAD_DONE_MS);
    item.on('updated', () => {
      const got = item.getReceivedBytes();
      if (got > DOWNLOAD_MAX_BYTES) tooLarge(got, total > 0);
    });
  });
  return r;
}

function serialQueue() {
  const chains = new Map();
  return function serial(name, fn) {
    const prev = chains.get(name) || Promise.resolve();
    const next = prev.then(fn, fn);
    chains.set(name, next.catch(() => {}));
    return next;
  };
}

function run(electron, ctx) {
  console.log = console.error;
  const argv = (ctx && ctx.argv) || process.argv;
  const data = argValue(argv, 'cxb-data');
  const proto = Number(argValue(argv, 'cxb-proto') || 1);
  const downloadsRoot = argValue(argv, 'cxb-downloads') || path.join(path.dirname(data || '.'), 'downloads');
  if (!data || !path.isAbsolute(data)) {
    process.stderr.write('browser child: --cxb-data=<absolute dir> is required\n');
    process.exit(2);
    return;
  }
  const { app, BrowserWindow, WebContentsView, session, Menu, powerSaveBlocker, nativeImage } = electron;
  fs.mkdirSync(data, { recursive: true });
  app.setPath('userData', data);
  app.setPath('sessionData', data);
  app.on('window-all-closed', () => {});

  const t0 = Date.now();
  const gen = Number((ctx && ctx.gen) || t0);
  const quietMs = Number((ctx && ctx.quietMs) || 3000);
  const gateMaxMs = Number((ctx && ctx.gateMaxMs) || 60000);
  const services = new Map();
  const opened = new Set();
  const shut = new Map();
  let known = [];
  const serial = serialQueue();
  const partitions = new Set();
  const routers = new Map();
  let blockerId = null;
  let shuttingDown = false;

  const send = wireHost({ stdin: process.stdin, stdout: process.stdout, shutdown: () => shutdown() });

  const dockSync = () => {
    if (!app.dock) return;
    if ([...services.values()].some((s) => !s.win.isDestroyed() && s.win.isVisible())) Promise.resolve(app.dock.show()).catch(() => {});
    else app.dock.hide();
  };

  const busyTotal = () => [...services.values()].reduce((n, s) => n + s.busy + s.reading, 0);
  const blockerSync = () => {
    const busy = busyTotal() > 0;
    if (busy && blockerId == null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
    else if (!busy && blockerId != null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
  };

  const realEntry = (h, dir) => {
    if (!h) return null;
    const step = dir === 'back' ? -1 : 1;
    for (let i = h.getActiveIndex() + step; i >= 0 && i < h.length(); i += step) {
      const e = h.getEntryAtIndex(i);
      if (!e) return null;
      if (e.url && e.url !== 'about:blank') return { index: i, url: e.url };
    }
    return null;
  };

  const escapeEntry = (h, url) => {
    const host = hostOf(url);
    let near = null;
    for (let i = h.getActiveIndex() - 1; i >= 0; i--) {
      const e = h.getEntryAtIndex(i);
      if (!e) break;
      if (!e.url || e.url === 'about:blank') continue;
      if (hostOf(e.url) !== host) return e.url;
      if (near == null) near = e.url;
    }
    return near;
  };

  const render = (svc) => {
    if (svc.win.isDestroyed()) return;
    const vm = lock.barView(svc.lock, { service: svc.name, url: svc.wc.isDestroyed() ? '' : svc.wc.getURL() });
    if (svc.flash && Date.now() < svc.flash.until) vm.text = svc.flash.text;
    vm.editable = svc.lock.state === 'idle' || svc.lock.state === 'held';
    vm.canBack = !svc.wc.isDestroyed() && realEntry(svc.wc.navigationHistory, 'back') != null;
    if (svc.barMsg && Date.now() < svc.barMsg.until) vm.msg = svc.barMsg.text;
    svc.win.webContents.executeJavaScript(`window.cxbRender && window.cxbRender(${JSON.stringify(vm)})`).catch(() => {});
  };

  const policyDenies = (svc, url, by) => {
    const hit = svc.policy ? svc.policy(url) : null;
    if (!hit) return null;
    const now = Date.now();
    const seen = svc.lastDenied && svc.lastDenied.url === url && now - svc.lastDenied.at < DENY_DEDUPE_MS;
    svc.lastDenied = { url, at: now };
    if (!seen) send({ event: 'denied', service: svc.name, url, pattern: hit.pattern, list: hit.list, by });
    return hit;
  };

  const operatorNav = (svc, inPage) => {
    const info = pageInfo(svc);
    if (!info.url || info.url === 'about:blank' || signinHold(svc)) return;
    send({ event: 'operator-nav', service: svc.name, ...info, ...(inPage ? { inPage: true } : {}) });
  };

  const deniedError = (svc, url, hit, verb) => codedError('DENIED', TEXT.denied(url, hit.pattern, hit.list === 'service' ? svc.name : null, verb));

  const barSay = (svc, text) => {
    svc.barMsg = { text, until: Date.now() + BAR_MSG_MS };
    render(svc);
    setTimeout(() => render(svc), BAR_MSG_MS + 50);
  };

  const pageInfo = (svc) => (svc.wc.isDestroyed() ? { url: '', title: '', gen } : { url: svc.wc.getURL(), title: svc.wc.getTitle(), gen });

  const dispatch = (svc, ev, extra = {}) => {
    const prev = svc.lock;
    svc.lock = lock.reduce(prev, ev);
    render(svc);
    if (prev.state === svc.lock.state && prev.reason === svc.lock.reason) return false;
    send({ event: 'state', service: svc.name, state: svc.lock.state, reason: svc.lock.reason, visible: !svc.win.isDestroyed() && svc.win.isVisible(), ...pageInfo(svc), openedBy: svc.openedBy, ...extra });
    return true;
  };

  const ensureCdp = (svc) => {
    if (svc.wc.debugger.isAttached()) return;
    driver.attachCdp(svc.wc);
    svc.wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  };

  const watchCookies = (name, ses) => {
    if (partitions.has(name)) return;
    partitions.add(name);
    let timer = null;
    ses.cookies.on('changed', (_e, cookie, _cause, removed) => {
      if (removed || !cookie || !cookie.session) return;
      clearTimeout(timer);
      timer = setTimeout(() => { driver.pinSessionCookies(ses).catch(() => {}); }, PIN_DEBOUNCE_MS);
    });
  };

  const actorOf = (wc) => {
    const svc = wc ? [...services.values()].find((s) => s.wc === wc) : null;
    return svc ? { service: svc.name, seat: svc.actor || null } : null;
  };

  function routerFor(profile, ses) {
    if (routers.has(profile)) return routers.get(profile);
    const r = createDownloadRouter({ profile, ses, services, downloadsRoot, policyDenies, deniedError, send, render, actorOf });
    routers.set(profile, r);
    return r;
  }

  function openService(name) {
    const have = services.get(name);
    if (have && !have.win.isDestroyed()) return have;
    if (services.size >= MAX_WINDOWS) {
      throw codedError('TOO_MANY_WINDOWS', `at most ${MAX_WINDOWS} service windows can be open — the operator can close one`);
    }
    opened.add(name);
    shut.delete(name);
    const profile = profileOf(name);
    const ses = session.fromPartition('persist:' + profile);
    ses.setUserAgent(ses.getUserAgent().replace(/ (Clodex|Electron)\/\S+/g, ''));
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    watchCookies(profile, ses);
    routerFor(profile, ses);
    const slot = services.size;
    const win = new BrowserWindow({
      width: 1280, height: 940, x: 80 + slot * 28, y: 60 + slot * 28, show: false,
      title: `${name} — Clodex Browser`,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('console-message', (...a) => {
      const first = a[0];
      const msg = first && typeof first.message === 'string' ? first.message : a[2];
      const svc = services.get(name);
      if (!svc || svc.win !== win) return;
      if (msg === 'cxb:takeover') takeover(svc);
      else if (msg === 'cxb:handback') handback(svc).catch(() => {});
      else if (msg === 'cxb:back' || msg === 'cxb:reload') barNav(svc, msg.slice(4)).catch(() => {});
      else if (typeof msg === 'string' && msg.startsWith('cxb:go ')) barNav(svc, 'go', msg.slice(7)).catch(() => {});
    });
    win.webContents.on('before-input-event', () => {
      const svc = services.get(name);
      if (svc && svc.win === win) svc.lastInput = Date.now();
    });
    win.loadFile(path.join(__dirname, 'bar.html')).catch(() => {});
    const view = new WebContentsView({
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.contentView.addChildView(view);
    const layout = () => {
      if (win.isDestroyed()) return;
      const b = win.getContentBounds();
      view.setBounds({ x: 0, y: BAR_HEIGHT, width: b.width, height: Math.max(0, b.height - BAR_HEIGHT) });
    };
    layout();
    win.on('resize', layout);
    win.on('show', dockSync);
    win.on('hide', dockSync);
    const visibility = () => { if (!win.isDestroyed()) send({ event: 'visibility', service: name, visible: win.isVisible() }); };
    win.on('show', visibility);
    win.on('hide', visibility);
    const wc = view.webContents;
    const svc = {
      name, win, view, wc, ses, doc: 0, busy: 0, reading: 0, lock: lock.reduce(lock.initial(), { type: 'open' }),
      lastInput: 0, popup: false, popupUrl: null, downloading: false, pendingNav: false, flash: null, watch: null, navAt: Date.now(),
      policy: null, barMsg: null, lastDenied: null, blockedNav: null, openedBy: null, popupWcs: new Set(),
      origins: new Map(), num: null, agentNav: false, opNav: false, lastHref: '', numDir: path.join(data, 'numbers', profile), dirty: new Set(), saveTimer: null,
      blank: wc.loadURL('about:blank').catch(() => {}),
    };
    svc.scheduleSave = () => {
      if (svc.saveTimer) return;
      svc.saveTimer = setTimeout(() => { svc.saveTimer = null; flushNumbers(svc); }, NUMBERS_SAVE_MS);
    };
    driver.installFilters(wc, { driving: () => svc.lock.state === 'driving', onOperator: () => { svc.lastInput = Date.now(); } });
    wc.on('did-start-navigation', (e, ...a) => {
      const main = e && e.isMainFrame != null ? e.isMainFrame : a[2];
      const same = e && e.isSameDocument != null ? e.isSameDocument : a[1];
      if (main && !same) { svc.pendingNav = true; if (svc.busy > 0) svc.agentNav = true; }
    });
    wc.on('did-navigate', () => {
      const agent = svc.busy > 0 || svc.agentNav;
      svc.pendingNav = false;
      svc.agentNav = false;
      if (svc.watch) svc.watch.reset();
      svc.doc += 1;
      svc.navAt = Date.now();
      svc.lastHref = wc.getURL();
      dispatch(svc, { type: 'navigate' });
      if (!agent) svc.opNav = true;
    });
    const failed = (_e, _code, _desc, _url, isMainFrame) => { if (isMainFrame) { svc.pendingNav = false; svc.agentNav = false; } };
    wc.on('did-fail-load', failed);
    wc.on('did-fail-provisional-load', failed);
    wc.on('did-stop-loading', () => {
      svc.pendingNav = false;
      svc.agentNav = false;
      if (!svc.opNav) return;
      svc.opNav = false;
      operatorNav(svc, false);
    });
    wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
      render(svc);
      if (isMainFrame === false || wc.isDestroyed()) return;
      const href = wc.getURL();
      if (href === svc.lastHref) return;
      svc.lastHref = href;
      if (svc.busy === 0) operatorNav(svc, true);
    });
    const refused = (url, reason) => routerFor(profile, ses).navBlocked(name, url, reason);
    const block = (e, url) => {
      const target = (e && e.url) || url;
      if (!allowedNav(target)) { e.preventDefault(); refused(target, 'scheme'); return; }
      const hit = policyDenies(svc, target, 'page');
      if (hit) { svc.blockedNav = { url: target, hit }; e.preventDefault(); refused(target, 'policy'); }
    };
    const popupOpts = { webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } };
    const guardPopup = (pwc) => {
      svc.popupWcs.add(pwc);
      pwc.once('destroyed', () => svc.popupWcs.delete(pwc));
      for (const ev of ['will-navigate', 'will-frame-navigate', 'will-redirect']) pwc.on(ev, block);
      pwc.setWindowOpenHandler(({ url }) => (policyDenies(svc, url, 'page') ? { action: 'deny' } : { action: 'allow', overrideBrowserWindowOptions: popupOpts }));
      pwc.on('did-create-window', (w) => guardPopup(w.webContents));
    };
    wc.on('will-navigate', block);
    wc.on('will-frame-navigate', block);
    wc.on('will-redirect', block);
    wc.on('did-create-window', (w) => guardPopup(w.webContents));
    wc.setWindowOpenHandler(({ url }) => {
      if (policyDenies(svc, url, 'page')) { refused(url, 'policy'); return { action: 'deny' }; }
      if (svc.lock.state === 'driving') {
        if (svc.downloading) { if (allowedNav(url)) svc.popupUrl = url; return { action: 'deny' }; }
        if (allowedNav(url)) { svc.popup = true; svc.popupUrl = url; wc.loadURL(url).catch(() => {}); } else refused(url, 'scheme');
        return { action: 'deny' };
      }
      return { action: 'allow', overrideBrowserWindowOptions: popupOpts };
    });
    win.webContents.on('did-finish-load', () => render(svc));
    try { ensureCdp(svc); } catch {}
    win.on('closed', () => {
      if (services.get(name) === svc) services.delete(name);
      if (svc.saveTimer) clearTimeout(svc.saveTimer);
      svc.saveTimer = null;
      flushNumbers(svc);
      if (svc.watch) { try { svc.watch.detach(); } catch {} }
      svc.lock = lock.initial();
      send({ event: 'window-closed', service: name });
      dockSync();
      blockerSync();
    });
    services.set(name, svc);
    dockSync();
    send({ event: 'state', service: name, state: 'idle', reason: null, url: '', title: '' });
    return svc;
  }

  const inIsolated = (wc, code) => driver.withTimeout(
    wc.executeJavaScriptInIsolatedWorld(scripts.ISOLATED_WORLD, [{ code }]).catch(() => null),
    driver.SCRIPT_TIMEOUT_MS, null);
  const livePoint = async (svc, n, el) => liveTarget(n, el, await inIsolated(svc.wc, scripts.LIVE_POINT(n)), svc.name);
  const inMain = (wc, code) => driver.withTimeout(wc.executeJavaScript(code).catch(() => null), driver.SCRIPT_TIMEOUT_MS, null);

  const snapText = (wc) => driver.withTimeout(wc.executeJavaScript(scripts.PAGE_TEXT).catch(() => null), SNAP_MS, null);

  const probe = async (svc) => (await inIsolated(svc.wc, scripts.LOGIN_PROBE)) || {};

  const need = (name) => {
    const svc = services.get(name);
    if (!svc || svc.win.isDestroyed() || svc.wc.isDestroyed()) throw notOpenError(name, opened, path.join(data, 'numbers'), known);
    return svc;
  };

  const heldError = (svc) => codedError('HELD', TEXT.held(svc.name, svc.lock.reason));
  const closedError = (name) => codedError('CLOSED', shut.has(name) ? `the ${name} window was closed by close ${shut.get(name)} — open it again` : `the operator closed the ${name} window — open it again`);

  const numOf = (svc) => numState(svc, svc.wc.getURL());

  async function stampPage(svc) {
    const out = await inIsolated(svc.wc, scripts.READ_INTERACTIVE(false, numOf(svc)));
    mergeNumbers(svc, out);
    return out;
  }

  async function checkNumber(svc, n) {
    const state = numOf(svc);
    const stored = svc.num.byN.get(Number(n));
    const missing = numberRefusal(svc.name, n, stored, 'ok');
    if (missing) throw missing;
    let verdict = await inIsolated(svc.wc, scripts.CHECK(n, stored, state));
    let page = null;
    if (verdict == null) {
      page = await stampPage(svc);
      verdict = await inIsolated(svc.wc, scripts.CHECK(n, stored, numOf(svc)));
    }
    const refused = numberRefusal(svc.name, n, stored, numberVerdict(verdict, stored, page && page.keys));
    if (refused) throw refused;
  }

  async function resolve(svc, n) {
    await checkNumber(svc, n);
    const el = await inIsolated(svc.wc, scripts.FIND(n));
    if (!el) throw codedError('NO_ELEMENT', TEXT.noElement(svc.name, n));
    return el;
  }

  async function mutating(svc, frame, what, body) {
    const seat = frame.seat || null;
    if (svc.lock.state === 'held') throw heldError(svc);
    svc.actor = seat;
    const acted = routerFor(profileOf(svc.name), svc.ses).acting(svc.name, seat);
    svc.busy += 1;
    blockerSync();
    svc.popup = false;
    svc.popupUrl = null;
    try {
      dispatch(svc, { type: 'gate', seat, what }, { seat });
      const gate = await driver.quietGate({
        lastInputAt: () => svc.lastInput, quietMs, maxMs: gateMaxMs, shouldStop: () => svc.lock.state !== 'gating',
      });
      if (svc.win.isDestroyed() || svc.wc.isDestroyed()) throw closedError(svc.name);
      if (svc.lock.state === 'held') throw heldError(svc);
      if (gate !== 'quiet') {
        dispatch(svc, { type: 'busy' }, { seat });
        throw codedError('OPERATOR_BUSY', TEXT.operatorBusy(svc.name));
      }
      dispatch(svc, { type: 'quiet' }, { seat });
      let out;
      const docAt = svc.doc;
      try {
        out = await body();
      } catch (e) {
        if (!svc.wc.isDestroyed()) {
          if (e && e.handoff) dispatch(svc, { type: 'done', signin: 'login', force: true }, { seat, login: e.handoff });
          else dispatch(svc, { type: 'done' }, { seat });
        }
        throw e;
      }
      if (svc.win.isDestroyed() || svc.wc.isDestroyed()) throw closedError(svc.name);
      if (out && out.idle && !out.idle.ok && svc.wc.isLoading() && !svc.pendingNav && (frame.op === 'open' || svc.doc !== docAt)) {
        svc.wc.stop();
        out.idle.stopped = true;
      }
      const login = challenged(await probe(svc), framesOf(svc.wc), svc.wc.getTitle());
      const takeover = svc.lock.takeover;
      dispatch(svc, { type: 'done', signin: signinOf(login) }, { seat, login });
      const result = { ...out, ...pageInfo(svc), doc: svc.doc, login, takeover };
      if (svc.popup) result.popup = true;
      if (svc.popup && svc.popupUrl) result.popupUrl = svc.popupUrl;
      if (!takeover && svc.lock.state === 'held') result.held = { reason: svc.lock.reason, login, url: result.url };
      return result;
    } finally {
      acted();
      svc.busy -= 1;
      blockerSync();
    }
  }

  const idleOf = (idle) => ({ ok: !!idle.ok, ms: idle.ms, inflight: idle.inflight || [], ...(idle.ticker ? { ticker: idle.ticker } : {}), ...(Array.isArray(idle.churn) && idle.churn.length ? { churn: idle.churn } : {}), ...(idle.polls ? { polls: idle.polls } : {}), ...(idle.held ? { held: idle.held } : {}), ...(idle.ignored ? { ignored: idle.ignored } : {}) });
  const actOpts = (svc) => ({ timeoutMs: ACT_IDLE_MS, shouldStop: () => svc.lock.takeover });

  async function loadIn(svc, url) {
    let status = null;
    const onNav = (_e, _url, code) => { status = code; };
    svc.wc.on('did-navigate', onNav);
    try {
      ensureCdp(svc);
      if (!svc.watch) svc.watch = await driver.armIdle(svc.wc, { worldId: scripts.ISOLATED_WORLD }).catch(() => null);
      let navErr = null;
      svc.blockedNav = null;
      const load = () => driver.withTimeout(svc.wc.loadURL(url).catch((e) => { navErr = e; }), LOAD_TIMEOUT_MS);
      const { idle } = await act(svc.wc, load, { timeoutMs: OPEN_IDLE_MS, shouldStop: () => svc.lock.takeover });
      if (svc.wc.isDestroyed()) throw closedError(svc.name);
      const blocked = svc.blockedNav;
      if (navErr && blocked) throw deniedError(svc, blocked.url, blocked.hit, 'open');
      if (navErr && status == null) throw codedError('NAV_FAILED', `NAV_FAILED: ${navErr.code || navErr.message} for ${url}`);
      return { status, idle: idleOf(idle) };
    } finally {
      if (!svc.wc.isDestroyed()) svc.wc.removeListener('did-navigate', onNav);
    }
  }

  async function opOpen(name, frame, args) {
    const url = checkOpenUrl(String(args.url || ''));
    const policy = urlpolicy.compilePolicy(args.policy);
    const have = services.get(name);
    if (have) have.policy = policy;
    const hit = policyDenies(have || { name, policy }, url, 'agent');
    if (hit) throw deniedError({ name }, url, hit, 'open');
    const created = !(have && !have.win.isDestroyed());
    const svc = openService(name);
    if (created) svc.openedBy = frame.seat || null;
    svc.policy = policy;
    svc.restricted = args.restricted === true;
    await svc.blank;
    const out = await mutating(svc, frame, `open ${url.slice(0, 80)}`, () => loadIn(svc, url));
    if (args.show && !svc.win.isDestroyed()) svc.win.showInactive();
    return created ? { ...out, shown: !!args.show } : out;
  }

  async function opOperatorOpen(name, args) {
    const url = checkOpenUrl(String(args.url || ''));
    const policy = urlpolicy.compilePolicy(args.policy);
    const have = services.get(name);
    if (have) have.policy = policy;
    const hit = policyDenies(have || { name, policy }, url, 'operator');
    if (hit) throw deniedError({ name }, url, hit, 'open');
    const svc = openService(name);
    svc.policy = policy;
    svc.restricted = args.restricted === true;
    await svc.blank;
    if (svc.lock.state !== 'held' || svc.lock.reason !== 'takeover') takeover(svc);
    if (svc.lock.state !== 'held') throw codedError('OPERATOR_BUSY', TEXT.operatorBusy(name));
    ensureCdp(svc);
    if (!svc.watch) svc.watch = await driver.armIdle(svc.wc, { worldId: scripts.ISOLATED_WORLD }).catch(() => null);
    let navErr = null;
    await driver.withTimeout(svc.wc.loadURL(url).catch((e) => { navErr = e; }), LOAD_TIMEOUT_MS);
    if (svc.wc.isDestroyed()) throw closedError(name);
    if (navErr && svc.wc.getURL() === 'about:blank') throw codedError('NAV_FAILED', `NAV_FAILED: ${navErr.code || navErr.message} for ${url}`);
    svc.win.show();
    svc.win.focus();
    app.focus({ steal: true });
    return { ...pageInfo(svc), doc: svc.doc, state: svc.lock.state, reason: svc.lock.reason };
  }

  const followIo = {
    mutating, textTarget, resolve, policyDenies, deniedError, load: loadIn,
    describe: (svc, what) => dispatch(svc, { type: 'describe', what }),
    pageUrl: (svc) => svc.wc.getURL(),
  };

  async function opAct(name, frame, args) {
    const svc = need(name);
    if (restrictedAct(svc, args)) return followLink(svc, frame, args, followIo);
    const op = frame.op;
    const byText = op === 'click' && args.byText != null ? String(args.byText) : null;
    let n = Number(args.n);
    const dir = args.dir == null ? path.join(downloadsRoot, profileOf(svc.name)) : String(args.dir);
    if (!path.isAbsolute(dir)) throw codedError('INTERNAL', 'click needs an absolute dir');
    const what = op === 'key' ? `press ${args.key}` : byText != null ? `click --text=${JSON.stringify(byText)}` : `${op} [${n}]`;
    return mutating(svc, frame, what, async () => {
      ensureCdp(svc);
      const wc = svc.wc;
      await driver.emulateFocus(wc);
      const docBefore = svc.doc;
      const hrefBefore = wc.getURL();
      const titleBefore = wc.getTitle();
      const nav = (download = false) => navOf({ docBefore, docAfter: svc.doc, hrefBefore, hrefAfter: wc.isDestroyed() ? hrefBefore : wc.getURL(), titleBefore, titleAfter: wc.isDestroyed() ? titleBefore : wc.getTitle(), download });
      if (op === 'key') {
        if (!driver.KEYS[args.key]) throw codedError('INTERNAL', `unknown key ${args.key}`);
        const refusedKey = args.key === 'Enter' || args.key === 'Space' || scripts.ARROW_KEYS.includes(args.key) ? await enterRefusal((code) => inIsolated(wc, code), null, args) : null;
        if (refusedKey) throw refusedKey;
        const pre = await preAct(svc, null);
        const { idle } = await act(wc, () => driver.pressKey(wc, args.key), actOpts(svc));
        const out = await withChange(svc, pre, { ...nav(), idle: idleOf(idle) }, lateMsFor(op));
        if (out.changed === '' && !wc.isDestroyed()) {
          const value = await inIsolated(wc, scripts.VALUE_ACTIVE);
          if (typeof value === 'string') out.value = value;
          else if (value && value.kind === 'choice' && typeof value.label === 'string') {
            out.choice = value.label;
            if (value.select) out.choiceKind = 'select';
          }
        }
        return out;
      }
      let fresh = false;
      let byName = false;
      let clickOnly = false;
      if (byText != null) ({ n, fresh, byName, clickOnly } = await textTarget(svc, byText));
      const el = await resolve(svc, n);
      const coveredErr = coveredRefusal(n, el);
      if (coveredErr) throw coveredErr;
      const refused = consequentialRefusal(n, el, !!args.confirm);
      if (refused) throw refused;
      const refusedEnter = op === 'type' && args.enter ? await enterRefusal((code) => inIsolated(wc, code), n, args) : null;
      if (refusedEnter) throw refusedEnter;
      dispatch(svc, { type: 'describe', what: `${op} [${n}]${el.label ? ' ' + JSON.stringify(el.label) : ''}` });
      const pre = await preAct(svc, op === 'click' ? n : null);
      const live = op === 'click' || op === 'type' ? await livePoint(svc, n, el) : el;
      if (op === 'click') {
        const out = await clickWatched(svc, n, live, nav, dir, args.dir != null);
        if (fresh) out.fresh = true;
        if (byName) out.byName = true;
        if (clickOnly) out.clickOnly = true;
        if (rowChanged(svc.num && svc.num.lastRead, n, el.row)) out.textChanged = true;
        const done = await withChange(svc, pre, out, lateMsFor(op));
        if ((done.changed === '' || done.watched) && !wc.isDestroyed()) {
          const value = await inIsolated(wc, scripts.VALUE_CHOICE(n));
          if (value && value.kind === 'choice' && typeof value.label === 'string') {
            done.choice = value.label;
            if (value.select) done.choiceKind = 'select';
          }
          if (done.watched) { const under = await inIsolated(wc, scripts.UNDER_POINT(n)); if (typeof under === 'string' && under) done.under = under; }
        }
        if (done.changed === 'text removed' && svc.num && svc.num.lastRead && !wc.isDestroyed()) {
          const g0 = new Set(svc.num.lastRead.gone);
          const g = await inIsolated(wc, scripts.GONE(Object.keys(svc.num.lastRead.keys).map(Number).filter((n) => !g0.has(n))));
          if (g && g.total) done.removed = g;
          if (g && g.gone) svc.num.lastRead.gone.push(...g.gone);
        }
        return done;
      }
      if (op === 'type') {
        if (el.password || el.otp) throw passwordRefusal(svc.name, n, el, await probe(svc));
        if (!el.editable) throw codedError('NOT_EDITABLE', TEXT.notEditable(n, el.kind));
        const text = String(args.text || '');
        const { idle } = await act(wc, async () => {
          driver.click(wc, live);
          await inIsolated(wc, scripts.CLEAR(n));
          await driver.typeText(wc, text);
          if (args.enter) driver.pressKey(wc, 'Enter');
        }, actOpts(svc));
        const out = await withChange(svc, pre, { kind: el.kind, label: el.label, ...nav(), idle: idleOf(idle) }, lateMsFor(op));
        if (out.changed === '' && !wc.isDestroyed()) {
          const value = await inIsolated(wc, scripts.VALUE(n));
          if (typeof value === 'string') out.value = value;
        }
        return out;
      }
      let picked = null;
      const { idle } = await act(wc, async () => {
        picked = await inIsolated(wc, scripts.SELECT(n, String(args.option || '')));
      }, actOpts(svc));
      if (!picked) throw codedError('NO_ELEMENT', TEXT.noElement(svc.name, n));
      if (picked.err === 'NOT_SELECT') throw codedError('NOT_SELECT', TEXT.notSelect(n));
      if (picked.err === 'NO_OPTION') {
        const list = picked.options.slice(0, 20).map((o) => JSON.stringify(o)).join(', ')
          + (picked.options.length > 20 ? `, …(+${picked.options.length - 20} more)` : '');
        throw codedError('NO_OPTION', picked.ambiguous
          ? `${JSON.stringify(String(args.option))} matches ${picked.options.length} options of [${n}]: ${list} — use the exact text`
          : `no option ${JSON.stringify(String(args.option))} in [${n}] — options: ${list}`);
      }
      return withChange(svc, pre, {
        kind: el.kind, label: el.label, value: picked.value, text: picked.text, ...nav(), idle: idleOf(idle),
      }, lateMsFor(op));
    });
  }

  async function opScroll(name, frame, args) {
    const svc = need(name);
    const dir = SCROLL_DIRS.has(args.dir) ? args.dir : 'down';
    const pages = Math.max(1, Math.min(20, Number(args.pages) || 1));
    return mutating(svc, frame, `scroll ${dir}`, async () => {
      ensureCdp(svc);
      const wc = svc.wc;
      const docBefore = svc.doc;
      const hrefBefore = wc.getURL();
      const titleBefore = wc.getTitle();
      const measure = async () => (wc.isDestroyed() ? null : inMain(wc, scripts.SCROLL_INFO));
      const doc = (await measure()) || { y: 0, height: 0, vh: 0, items: 0 };
      const forward = dir === 'down' || dir === 'bottom';
      const docStuck = doc.height <= doc.vh + 2 || (forward ? doc.y + doc.vh >= doc.height - 2 : doc.y <= 0);
      const scroller = docStuck && !wc.isDestroyed() ? await inMain(wc, scripts.MAIN_SCROLLER(dir)) : null;
      const inner = !!scroller;
      const measureInner = async () => { const d = await measure(); const sc = d && await inMain(wc, scripts.SCROLLER_INFO); return d && sc ? { ...sc, items: d.items } : null; };
      const before = inner ? { ...scroller, items: doc.items } : doc;
      const pre = await preAct(svc, null);
      const { idle } = await act(wc, async () => {
        await inMain(wc, scrollCode(dir, pages, inner));
        await driver.sleep(0);
      }, actOpts(svc));
      const after = (await (inner ? measureInner() : measure())) || before;
      const out = {
        dir, pages,
        before: { y: before.y, height: before.height, items: before.items },
        after: { y: after.y, height: after.height, items: after.items },
        vh: after.vh,
        ...(inner ? { scroller: scroller.label } : {}),
        ...navOf({ docBefore, docAfter: svc.doc, hrefBefore, hrefAfter: wc.isDestroyed() ? hrefBefore : wc.getURL(), titleBefore, titleAfter: wc.isDestroyed() ? titleBefore : wc.getTitle(), download: false }),
        idle: idleOf(idle),
      };
      return withChange(svc, pre, out, 0);
    });
  }

  async function opNav(name, frame, args) {
    const svc = need(name);
    const dir = args.dir === 'forward' ? 'forward' : 'back';
    const wc = svc.wc;
    return mutating(svc, frame, dir, async () => {
      ensureCdp(svc);
      const docBefore = svc.doc;
      const hrefBefore = wc.getURL();
      const titleBefore = wc.getTitle();
      const h = wc.navigationHistory;
      const noHistory = () => codedError('NO_HISTORY', `NO_HISTORY: nothing to go ${dir} to on ${name}`);
      if (!realEntry(h, dir)) throw noHistory();
      const pre = await preAct(svc, null);
      const entry = realEntry(h, dir);
      if (!entry) throw noHistory();
      const target = entry.url;
      const hit = policyDenies(svc, target, 'agent');
      if (hit) throw deniedError(svc, target, hit, dir);
      const { idle } = await act(wc, () => h.goToIndex(entry.index), { timeoutMs: OPEN_IDLE_MS, shouldStop: () => svc.lock.takeover });
      if (wc.isDestroyed()) throw closedError(name);
      const moved = navOf({ docBefore, docAfter: svc.doc, hrefBefore, hrefAfter: wc.getURL(), titleBefore, titleAfter: wc.getTitle(), download: false });
      return withChange(svc, pre, {
        dir,
        ...moved,
        ...(moved.navigated ? {} : { stuck: true, escape: escapeEntry(h, wc.getURL()) }),
        url: wc.getURL(),
        title: wc.getTitle(),
        idle: idleOf(idle),
        canBack: realEntry(h, 'back') != null,
        canForward: realEntry(h, 'forward') != null,
      }, 0);
    });
  }

  const targetOf = (svc, n) => driver.withTimeout(
    svc.wc.executeJavaScriptInIsolatedWorld(scripts.ISOLATED_WORLD, [{ code: scripts.TARGET_STATE(n) }]).catch(() => null), SNAP_MS, null);

  async function preAct(svc, n) {
    const first = await snapText(svc.wc);
    await driver.sleep(BASELINE_GAP_MS);
    const before = await snapText(svc.wc);
    const target = n != null && !svc.wc.isDestroyed() ? await targetOf(svc, n) : null;
    return { before, tickers: tickersOf(first, before), n, target };
  }

  async function withChange(svc, pre, out, lateMs) {
    if (pre.before == null || (out.navigated && !out.inPage) || out.download || svc.popup || svc.popupUrl || svc.wc.isDestroyed()) return out;
    const r = await settleChange({
      before: pre.before,
      tickers: pre.tickers,
      snap: () => (svc.wc.isDestroyed() ? null : snapText(svc.wc)),
      target: pre.target ? () => (svc.wc.isDestroyed() ? null : targetOf(svc, pre.n)) : null,
      targetBefore: pre.target,
      lateMs,
    });
    if (r.changed != null) out.changed = r.changed;
    if (r.target) out.target = r.target;
    if (pre.target && !r.changed && !r.target) out.watched = lateMs;
    return out;
  }

  async function textTarget(svc, text, verb = 'click') {
    let found = await inIsolated(svc.wc, scripts.FIND_TEXT(text, numOf(svc)));
    if (found && found.unstamped) {
      await stampPage(svc);
      found = await inIsolated(svc.wc, scripts.FIND_TEXT(text, numOf(svc)));
    }
    mergeNumbers(svc, found);
    if (!found || !found.count) throw codedError('NO_ELEMENT', TEXT.noText(svc.name, text));
    if (found.count > 1) throw codedError('AMBIGUOUS', TEXT.manyText(svc.name, text, found.count, found.hits, verb));
    if (found.hits[0].loose) throw codedError('NO_ELEMENT', TEXT.looseText(svc.name, text, found.hits[0]));
    if (found.hits[0].n == null) throw codedError('AMBIGUOUS', TEXT.twinText(svc.name, text));
    return { n: found.hits[0].n, fresh: !!found.hits[0].fresh, byName: !!found.byName, clickOnly: !!found.clickOnly };
  }

  async function clickWatched(svc, n, el, nav, dir, armable) {
    const wc = svc.wc;
    const router = routerFor(profileOf(svc.name), svc.ses);
    const w = router.expect({ dir, wc, watch: true, popups: svc.popupWcs });
    const clickedAt = Date.now();
    let began = false;
    let pdf = false;
    let acting = true;
    w.started.then(() => { began = true; });
    const watchPdf = (async () => {
      while (acting && !pdf) {
        await driver.sleep(250);
        if (acting && svc.popupUrl && !wc.isDestroyed()) pdf = await inMain(wc, scripts.CONTENT_TYPE) === 'application/pdf';
      }
    })();
    try {
      const { idle } = await act(wc, () => driver.click(wc, el), { ...actOpts(svc), shouldStop: () => svc.lock.takeover || began || pdf })
        .finally(() => { acting = false; });
      await watchPdf;
      const out = { n, kind: el.kind, label: el.label, idle: idleOf(idle) };
      const deadline = Date.now() + CLICK_DOWNLOAD_MS;
      if (began) out.download = await settleDownload(w, deadline);
      else if (svc.popupUrl && await inMain(wc, scripts.CONTENT_TYPE) === 'application/pdf') {
        w.cancel();
        const pw = routerFor(profileOf(svc.name), svc.ses).expect({ url: wc.getURL(), dir, watch: true });
        wc.downloadURL(wc.getURL());
        out.download = await settleDownload(pw, deadline);
        if (out.download) out.download.url = svc.popupUrl;
        pw.cancel();
        if (wc.navigationHistory && wc.navigationHistory.canGoBack()) {
          await act(wc, () => wc.navigationHistory.goBack(), { timeoutMs: CLICK_DOWNLOAD_MS });
        }
      }
      if (!out.download) delete out.download;
      if (armable && !out.download && router.arm(w, clickedAt)) out.armed = true;
      return Object.assign(out, nav(!!out.download));
    } finally {
      w.abandoned = true;
      if (!w.armed) w.cancel();
    }
  }

  function downloadUrlOf(svc, raw) {
    let u;
    try { u = new URL(String(raw), svc.wc.getURL() || undefined); } catch { throw codedError('BAD_URL', `not a URL: ${raw}`); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw codedError('BAD_URL', `only http: and https: URLs can be downloaded, not ${u.protocol}`);
    if (u.username || u.password) throw codedError('BAD_URL', 'a URL with user:pass@ is refused');
    return u.href;
  }

  async function landed(w, startMs) {
    let t;
    const started = await Promise.race([w.started.then(() => true), w.done.then(() => true, () => true),
      new Promise((r) => { t = setTimeout(() => r(false), startMs); })]);
    clearTimeout(t);
    if (!started) {
      w.cancel();
      throw codedError('DOWNLOAD_FAILED', 'DOWNLOAD_FAILED: the download did not start within 30s');
    }
    return w.done;
  }

  async function viaUrl(svc, url, dir, nameHint) {
    const hit = policyDenies(svc, url, 'agent');
    if (hit) throw deniedError(svc, url, hit, 'download');
    const w = routerFor(profileOf(svc.name), svc.ses).expect({ url, dir, nameHint, wc: svc.wc });
    svc.wc.downloadURL(url);
    return landed(w, DOWNLOAD_START_MS);
  }

  async function viaClick(svc, n, el, dir, nameHint) {
    const wc = svc.wc;
    const router = routerFor(profileOf(svc.name), svc.ses);
    const w = router.expect({ dir, nameHint, wc, popups: svc.popupWcs });
    const t0 = Date.now();
    svc.popupUrl = null;
    try {
      await act(wc, () => driver.click(wc, el), actOpts(svc));
      for (;;) {
        const got = await Promise.race([w.started.then(() => true), w.done.then(() => true), driver.sleep(250).then(() => false)]);
        if (got) return await w.done;
        if (svc.popupUrl || Date.now() - t0 >= DOWNLOAD_START_MS) break;
        if (await inMain(wc, scripts.CONTENT_TYPE) === 'application/pdf') break;
      }
      const isPdf = await inMain(wc, scripts.CONTENT_TYPE) === 'application/pdf';
      if (isPdf || svc.popupUrl) {
        w.cancel();
        if (!isPdf) return await viaUrl(svc, svc.popupUrl, dir, nameHint);
        const out = await viaUrl(svc, wc.getURL(), dir, nameHint);
        if (wc.navigationHistory && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        return out;
      }
      if (!router.arm(w, t0)) return await w.done;
      throw codedError('DOWNLOAD_TIMEOUT', downloadNotStarted(n, svc.name));
    } finally {
      if (!w.armed) w.cancel();
    }
  }

  async function opDownload(name, frame, args) {
    const svc = need(name);
    const dir = String(args.dir || '');
    if (!path.isAbsolute(dir)) throw codedError('INTERNAL', 'download needs an absolute dir');
    const n = args.n == null ? null : Number(args.n);
    const what = n != null ? `download [${n}]` : 'download';
    const t0 = Date.now();
    return mutating(svc, frame, what, async () => {
      ensureCdp(svc);
      await driver.emulateFocus(svc.wc);
      svc.downloading = true;
      try {
        let out;
        if (n != null) {
          const el = await resolve(svc, n);
          if (restrictedAct(svc, args) && !paths.directHref(el.href, svc.wc.getURL())) throw codedError('RESTRICTED', TEXT.restricted(svc.name, `download ${n} (it needs a click on the page)`));
          const coveredErr = paths.directHref(el.href, svc.wc.getURL()) ? null : coveredRefusal(n, el);
          if (coveredErr) throw coveredErr;
          const refused = consequentialRefusal(n, el, false, `download it with click ${n} --to=<dir> --confirm`);
          if (refused) throw refused;
          dispatch(svc, { type: 'describe', what: `download [${n}]${el.label ? ' ' + JSON.stringify(el.label) : ''}` });
          const hint = args.as || el.download || null;
          if (paths.directHref(el.href, svc.wc.getURL())) out = await viaUrl(svc, downloadUrlOf(svc, el.href), dir, hint);
          else out = await viaClick(svc, n, el, dir, hint);
        } else {
          const url = downloadUrlOf(svc, args.url || svc.wc.getURL());
          out = await viaUrl(svc, url, dir, args.as || null);
        }
        return { ...out, ms: Date.now() - t0 };
      } finally {
        svc.downloading = false;
      }
    });
  }

  async function opScreenshot(name, args) {
    const svc = need(name);
    const wc = svc.wc;
    let drawn = null;
    if (args && args.numbers) {
      await stampPage(svc);
      drawn = Number(await inIsolated(wc, scripts.OVERLAY)) || 0;
    }
    try {
      return { ...(await capture(svc)), ...(drawn == null ? {} : { numbers: drawn }) };
    } finally {
      if (drawn != null && !wc.isDestroyed()) await inIsolated(wc, scripts.OVERLAY_OFF);
    }
  }

  async function capture(svc) {
    const name = svc.name;
    const wc = svc.wc;
    let img = await wc.capturePage();
    const empty = !img || img.isEmpty();
    if (empty) {
      process.stderr.write(`screenshot ${name}: capturePage was empty, using CDP\n`);
      ensureCdp(svc);
      const shot = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'jpeg', quality: SHOT_QUALITY });
      img = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
    }
    if (img.isEmpty()) throw codedError('INTERNAL', `the ${name} window gave an empty screenshot`);
    if (img.getSize().width > SHOT_WIDTH) img = img.resize({ width: SHOT_WIDTH, quality: 'good' });
    const { width, height } = img.getSize();
    return { jpeg: img.toJPEG(SHOT_QUALITY).toString('base64'), width, height, fallback: empty };
  }

  const windowsOf = (profile) => {
    const all = [...services.values()].filter((s) => profileOf(s.name) === profile && !s.win.isDestroyed());
    return [...all.filter((s) => s.name === profile), ...all.filter((s) => s.name !== profile)];
  };

  async function opClose(name) {
    const tabs = tabOf(name) || !windowsOf(name).length ? [need(name)] : windowsOf(name);
    for (const svc of tabs) {
      if (svc.win.isDestroyed()) continue;
      shut.set(svc.name, name);
      const closed = new Promise((resolve) => svc.win.once('closed', resolve));
      svc.win.hide();
      svc.win.close();
      await closed;
      const owned = new Set([...services.values()].map((s) => s.win));
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed() && !owned.has(w) && w.getTitle() === `${svc.name} — Clodex Browser`) w.destroy();
      }
    }
    const also = tabs.map((s) => s.name).filter((n) => n !== name);
    return { closed: name, also, windows: services.size, electron: BrowserWindow.getAllWindows().length };
  }

  async function opForget(profile) {
    for (const svc of windowsOf(profile)) {
      svc.win.destroy();
      forgetNumbers(svc, null);
    }
    forgetNumbers(null, path.join(data, 'numbers', profile));
    const ses = session.fromPartition('persist:' + profile);
    await ses.clearStorageData();
    await ses.clearCache();
    await ses.clearAuthCache().catch(() => {});
    return { forgotten: profile };
  }

  async function listenersOf(svc, n) {
    ensureCdp(svc);
    const dbg = svc.wc.debugger;
    const group = 'cx-inspect';
    const typesAt = async (k) => {
      const expression = `(() => { let e = document.querySelector('[data-cx="${Number(n) | 0}"]');
        for (let i = 0; i < ${k} && e; i++) e = e.parentElement || (e.parentNode && e.parentNode.host) || null; return e; })()`;
      const { result } = await dbg.sendCommand('Runtime.evaluate', { expression, objectGroup: group });
      if (!result || !result.objectId) return null;
      const { listeners } = await dbg.sendCommand('DOMDebugger.getEventListeners', { objectId: result.objectId, depth: 0 });
      return [...new Set((listeners || []).map((l) => l.type))];
    };
    try {
      const types = await typesAt(0);
      if (!types) return null;
      const out = { types };
      if (!types.some((t) => CLICKISH.includes(t))) {
        for (let k = 1; k <= 4; k++) {
          const up = await typesAt(k);
          if (!up) break;
          const hit = CLICKISH.find((t) => up.includes(t));
          if (hit) { out.ancestorAt = k; out.ancestorType = hit; break; }
        }
      }
      return out;
    } finally {
      await dbg.sendCommand('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => {});
    }
  }

  async function opInspect(name, frame, args) {
    const svc = need(name);
    if (svc.lock.state === 'held') throw heldError(svc);
    svc.reading += 1;
    blockerSync();
    try {
      const { n, fresh, byName } = args.byText != null ? await textTarget(svc, String(args.byText), 'inspect') : { n: Number(args.n), fresh: false, byName: false };
      await checkNumber(svc, n);
      const r = await inIsolated(svc.wc, scripts.INSPECT(n));
      if (!r) throw codedError('NO_ELEMENT', TEXT.noElement(svc.name, n));
      const listeners = await driver.withTimeout(listenersOf(svc, n).catch(() => null), driver.SCRIPT_TIMEOUT_MS, null);
      if (listeners && listeners.ancestorAt) listeners.ancestor = (r.nearAncestors || [])[listeners.ancestorAt - 1] || '?';
      const { marked, nearAncestors, ...shown } = r;
      return { n, ...shown, kind: inspectKind(r, listeners), listeners, ...(fresh ? { fresh: true } : {}), ...(byName ? { byName: true } : {}) };
    } finally {
      svc.reading -= 1;
      blockerSync();
    }
  }

  async function opRead(name, frame, args) {
    const svc = need(name);
    if (svc.lock.state === 'held') throw heldError(svc);
    svc.reading += 1;
    blockerSync();
    try {
      const r = await readPage(name, svc, args);
      const reason = signinOf(r.login);
      if (reason && svc.lock.state === 'idle' && dispatch(svc, { type: 'signin', reason }, { seat: frame.seat || null, login: r.login })) {
        r.held = { reason, login: r.login, url: r.url };
      }
      return r;
    } finally {
      svc.reading -= 1;
      blockerSync();
    }
  }

  async function opIdle(name, args) {
    const svc = need(name);
    const ms = Math.max(1, Number(args.ms) || 15000);
    if (args.net != null) {
      if (svc.lock.state === 'held') throw heldError(svc);
      const held = () => [...services.values()].some((x) => profileOf(x.name) === profileOf(svc.name) && x.lock && x.lock.state === 'held');
      return driver.watchNet(svc.wc, { ms, match: String(args.net), shouldStop: held });
    }
    if (args.forText) {
      const t = Date.now();
      const want = JSON.stringify(String(args.forText));
      for (;;) {
        const has = await inMain(svc.wc, `!!(document.body && document.body.innerText.includes(${want}))`);
        if (has) return { ok: true, found: true, ms: Date.now() - t };
        if (Date.now() - t >= ms) return { ok: false, found: false, ms: Date.now() - t };
        await driver.sleep(250);
      }
    }
    const r = await waitIdle(svc.wc, { timeoutMs: ms });
    return idleOf(r);
  }

  async function barNav(svc, kind, text) {
    svc.lastInput = Date.now();
    const free = () => svc.lock.state === 'idle' || svc.lock.state === 'held';
    if (!free()) return barSay(svc, 'agent driving');
    const wc = svc.wc;
    let url;
    let back = null;
    if (kind === 'go') {
      try { url = checkOpenUrl(urlpolicy.typedUrl(text)); } catch (e) { return barSay(svc, e.message); }
    } else if (kind === 'back') {
      back = realEntry(wc.navigationHistory, 'back');
      if (!back) return undefined;
      url = back.url;
    } else url = wc.getURL();
    const hit = url ? policyDenies(svc, url, 'operator') : null;
    if (hit) return barSay(svc, TEXT.deniedBar(hit.pattern, hit.list === 'service' ? svc.name : null));
    return serial(svc.name, async () => {
      if (wc.isDestroyed() || !free()) return;
      ensureCdp(svc);
      const docAt = svc.doc;
      const go = kind === 'go' ? () => driver.withTimeout(wc.loadURL(url).catch(() => {}), LOAD_TIMEOUT_MS)
        : kind === 'back' ? () => wc.navigationHistory.goToIndex(back.index) : () => wc.reload();
      const { idle } = await act(wc, go, { timeoutMs: OPEN_IDLE_MS });
      if (wc.isDestroyed()) return;
      if (!idle.ok && wc.isLoading() && !svc.pendingNav && (kind === 'go' || svc.doc !== docAt)) wc.stop();
    });
  }

  function takeover(svc) {
    dispatch(svc, { type: 'takeover' });
    return { state: svc.lock.state };
  }

  async function handback(svc) {
    if (svc.lock.state !== 'held') return { state: svc.lock.state, ...pageInfo(svc) };
    await driver.pinSessionCookies(svc.ses).catch(() => 0);
    const login = svc.wc.isDestroyed() ? {} : await probe(svc);
    if (svc.lock.state === 'held') dispatch(svc, { type: 'handback' }, { handback: true, login });
    return { state: svc.lock.state, ...pageInfo(svc) };
  }

  function operatorOp(op, name) {
    const svc = need(name);
    if (op === 'hold') return takeover(svc);
    if (op === 'handback') return handback(svc);
    svc.win.show();
    svc.win.focus();
    app.focus({ steal: true });
    return {};
  }

  async function readPage(name, svc, args) {
    const wc = svc.wc;
    const main = args.scope === 'main';
    const contentType = await inMain(wc, scripts.CONTENT_TYPE);
    const base = { url: wc.getURL(), title: wc.getTitle(), doc: svc.doc, contentType, gen };
    if (contentType === 'application/pdf') return base;
    let got = await inMain(wc, scripts.READ_TEXT(main));
    if (got == null) got = await inMain(wc, scripts.READ_TEXT(main));
    const text = got == null ? null : typeof got === 'string' ? got : String(got.text || '');
    const busy = got && got.busy && got.busy.count > 0 ? { count: got.busy.count, text: String(got.busy.text || '') } : null;
    const outline = got && got.outline && typeof got.outline === 'object' ? got.outline : null;
    const wall = got && got.wall && typeof got.wall === 'object' ? got.wall : null;
    const state = numOf(svc);
    const ent = svc.num;
    const first = !ent.lastRead;
    const firstHost = first && [...svc.origins.values()].some((e) => e.lastRead) ? hostOf(wc.getURL()) : null;
    state.listed = [...ent.listed];
    let el = await inIsolated(wc, scripts.READ_INTERACTIVE(main, state));
    if (el == null) el = await inIsolated(wc, scripts.READ_INTERACTIVE(main, state));
    const prev = ent.lastRead;
    if (el && prev) {
      const learned = keys.learnVolatile(prev.descs, el.descs, prev.url, el.url, state.volatile);
      if (learned.length) {
        for (const name of learned) ent.volatile.add(name);
        const again = await inIsolated(wc, scripts.READ_INTERACTIVE(main, { ...state, volatile: [...ent.volatile] }));
        if (again) el = again;
      }
    }
    mergeNumbers(svc, el);
    const posts = el && Number(el.posts) > 0 ? Number(el.posts) : 0;
    const cloaked = el && Number(el.cloaked) > 0 ? Number(el.cloaked) : 0;
    let feed = posts ? { count: posts, cloaked } : null;
    if (args.compact && el) {
      const f = await inIsolated(wc, scripts.FEED(main, el.cats || {}));
      feed = f && Array.isArray(f.posts) ? { count: f.posts.length, cloaked, posts: f.posts, numbers: f.numbers || [], folded: f.folded || {} } : { count: posts, cloaked, failed: true };
    }
    const numbers = el ? {
      fresh: (el.fresh || []).slice().sort((a, b) => a - b),
      retired: retiredOf(prev && prev.keys, el.keys, !!prev && keys.sameDoc(prev.url, el.url, [...ent.volatile])),
      changed: changedOf(prev && prev.sigs, el.sigs),
      chrome: el.chrome || [],
      covered: el.covered || [],
      dialog: el.dialog || [],
      cats: el.cats || {},
      adKeys: el.adKeys || {},
      keys: el.keys || {},
      ...(el.bare && Object.keys(el.bare).length ? { bare: el.bare } : {}),
      ...(first && ent.restoredAt != null ? { restored: ent.restoredAt } : first ? { first: firstHost || true } : {}),
    } : {};
    if (el) {
      for (const n of el.fresh || []) ent.listed.add(Number(n));
      ent.lastRead = { url: el.url, descs: el.descs || [], keys: el.keys || {}, sigs: el.sigs || {}, gone: [], rows: el.rows || {} };
    }
    if (text == null && el == null) throw codedError('TIMEOUT', `the ${name} page did not answer the read (document replaced?) — read again`);
    const allFrames = framesOf(wc); const inlined = new Set(got && Array.isArray(got.inlined) ? got.inlined : []); const hidden = new Set(got && Array.isArray(got.hidden) ? got.hidden : []); const frames = allFrames.filter((u) => !inlined.has(u) && !hidden.has(u));
    const nestedN = got && Array.isArray(got.nested) ? Math.min(20, got.nested.reduce((a, b) => a + (Number.isInteger(b) && b > 0 ? b : 0), 0)) : 0;
    const unreadN = got && Array.isArray(got.unreadable) ? Math.min(20, got.unreadable.reduce((a, b) => a + (Number.isInteger(b) && b > 0 ? b : 0), 0)) : 0;
    frames.push(...Array(nestedN).fill('nested'), ...Array(unreadN).fill('nested (unreadable)'));
    const login = challenged(await probe(svc), allFrames, wc.getTitle());
    const elements = el && Array.isArray(el.lines) ? el.lines : [];
    return {
      ...base,
      text: text || '',
      elements,
      counts: { elements: elements.length, textChars: (text || '').length },
      truncated: !!(el && el.truncated) || (text || '').length >= scripts.TEXT_MAX,
      ...numbers,
      frames,
      login,
      loading: loadingOf(svc),
      ...(busy ? { busy } : {}),
      ...(outline ? { outline } : {}),
      ...(wall ? { wall } : {}),
      ...(feed ? { feed } : {}),
    };
  }

  function loadingOf(svc) {
    const w = svc.watch;
    const inflight = w ? w.size(LOADING_INFLIGHT_MS) : 0;
    const since = Math.max(svc.navAt || 0, w ? w.lastNet() : 0);
    return { active: svc.wc.isLoading() || inflight > 0, inflight, background: w && w.background ? w.background() : 0, ms: Date.now() - since };
  }

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const svc of services.values()) {
      if (svc.saveTimer) clearTimeout(svc.saveTimer);
      svc.saveTimer = null;
      flushNumbers(svc);
    }
    setTimeout(() => app.exit(0), QUIT_CAP_MS);
    if (!app.isReady()) { app.exit(0); return; }
    const pins = [...partitions].map((p) => driver.pinSessionCookies(session.fromPartition('persist:' + p)).catch(() => 0));
    Promise.all(pins).finally(() => app.exit(0));
  }

  async function handle(frame) {
    const { id, op } = frame;
    const args = (frame.args && typeof frame.args === 'object') ? frame.args : {};
    if (Array.isArray(args.known)) known = args.known.map(String).filter((n) => NAME_RE.test(n));
    try {
      if (op === 'shutdown') {
        send({ id, ok: true, result: {} });
        shutdown();
        return;
      }
      await app.whenReady();
      let result;
      if (op === 'ping') result = { uptimeMs: Date.now() - t0, pid: process.pid };
      else if (SERVICE_OPS.has(op)) {
        const name = String(frame.service || '');
        if (!NAME_RE.test(name)) throw codedError('INTERNAL', `bad service name: ${name}`);
        const stale = genRefusal(name, op, args, gen);
        if (stale) throw stale;
        if (op === 'policy') {
          const svc = services.get(name);
          if (svc) {
            svc.policy = urlpolicy.compilePolicy(args.policy);
            svc.restricted = args.restricted === true;
          }
          result = { open: !!svc };
        } else if (op === 'bar') {
          const svc = services.get(name);
          if (svc && !svc.win.isDestroyed()) barSay(svc, String(args.text || '').slice(0, 200));
          result = { open: !!svc };
        } else if (op === 'hold' || op === 'handback' || op === 'show') result = await operatorOp(op, name);
        else if (op === 'forget') result = await serial(name, () => opForget(name));
        else if (op === 'close') result = await serial(name, () => opClose(name));
        else {
          result = await serial(name, () => {
            if (op === 'open') return args.operator ? opOperatorOpen(name, args) : opOpen(name, frame, args);
            if (op === 'read') return opRead(name, frame, args);
            if (op === 'inspect') return opInspect(name, frame, args);
            if (op === 'idle') return opIdle(name, args);
            if (op === 'download') return opDownload(name, frame, args);
            if (op === 'screenshot') return opScreenshot(name, args);
            if (op === 'scroll') return opScroll(name, frame, args);
            if (op === 'nav') return opNav(name, frame, args);
            return opAct(name, frame, args);
          });
        }
      } else {
        throw codedError('INTERNAL', `unknown op ${op}`);
      }
      send({ id, ok: true, result });
    } catch (e) {
      const code = e && CODES.has(e.code) ? e.code : 'INTERNAL';
      send({ id, ok: false, code, error: String((e && e.message) || e) });
    }
  }

  const parentPid = process.ppid;
  setInterval(() => { if (process.ppid !== parentPid) shutdown(); }, PARENT_POLL_MS).unref();
  process.on('SIGTERM', () => shutdown());
  process.on('SIGHUP', () => shutdown());

  app.on('before-quit', (e) => {
    if (shuttingDown) return;
    e.preventDefault();
    shutdown();
  });

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let frame = null;
    try { frame = JSON.parse(line); } catch { return; }
    if (!frame || frame.cxb !== 1 || frame.id == null) return;
    handle(frame);
  });
  rl.on('close', () => shutdown());

  app.whenReady().then(() => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    dockSync();
    send({ event: 'ready', proto, electron: process.versions.electron, pid: process.pid });
  });
}

module.exports = {
  run, createDownloadRouter, serialQueue, keepOrFold, linkOf, followLink, restrictedAct, settleDownload, scrollCode, checkOpenUrl, wireHost, numberVerdict, inspectKind, retiredOf,
  signinOf, framesOf, challenged, numState, mergeNumbers, numberRefusal, notOpenError, loadNumbers, saveNumbers, pruneNumbers, flushNumbers, forgetNumbers, numbersFile, originSlug, genRefusal, NUMBERS_SCHEMA, changedOf, rowChanged, coveredRefusal, liveTarget, consequentialRefusal, passwordRefusal, enterRefusal, signinHold, lateMsFor, navOf, tickersOf, targetDiff, settleChange, LATE_CHANGE_MS, ORIGINS_MAX,
};
