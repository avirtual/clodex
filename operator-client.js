'use strict';

const http = require('http');
const https = require('https');
const path = require('path');
const nodeCrypto = require('crypto');
const { atomicWriteFileSync } = require('./fs-util');
const { dialOptions } = require('./peer-client');
const { makeSseDecoder } = require('./cli/src/sse-frame');
const { OP_RE } = require('./operator-ops');

const FILE_NAME = 'op-tokens.json';
const TOKEN_RE = /^opc_[0-9a-f]{64}$/;
const API = '/api/op/v1/';
const TIMEOUT_MS = 8000;
const LOOKUP_TRIES = 3;
const LOOKUP_GAP_MS = 1000;
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 60000;
const IDLE_MS = 90000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MALFORMED_STATUS = [400, 409, 413];
const REFUSED_CODES = ['unauthorized', 'denied'];

function scrub(text, token) {
  let s = String(text == null ? '' : text);
  if (token) s = s.split(token).join('[token]');
  return s.replace(/opc_[0-9a-fA-F]+/g, '[token]');
}

function scrubValue(value, token) {
  const raw = JSON.stringify(value);
  if (raw === undefined) return value;
  let s = token ? raw.split(token).join('[token]') : raw;
  s = s.replace(/opc_[0-9a-f]{64}/g, '[token]');
  return s === raw ? value : JSON.parse(s);
}

function validNode(node) {
  return typeof node === 'string' && node.length > 0 && node.length <= 256 && node !== '__proto__';
}

function routePath(route) {
  const segs = Array.isArray(route) ? route.map(String) : (typeof route === 'string' ? route.split('/') : null);
  if (!segs || !segs.length || segs.some((s) => !s || s === '.' || s === '..')) return null;
  if (segs[0] === 'events') return null;
  return API + segs.map(encodeURIComponent).join('/');
}

function queryString(query) {
  if (query == null) return '';
  if (typeof query !== 'object' || Array.isArray(query)) return null;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (/token/i.test(k)) return null;
    if (v != null) qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

const fail = (code, error, extra = {}) => ({ ok: false, code, error, ...extra });
const bareUrl = (url) => String(url == null ? '' : url).replace(/\/+$/, '');
const authOf = (token) => (token ? { Authorization: `Bearer ${token}` } : {});
const LINK_GONE = 'the connection to that machine was removed or changed; nothing was sent';
const NO_ADDRESS = 'that machine has no address right now; nothing was sent';

function createOperatorClient({ home, fs, request = null, now = Date.now, timers = null, sleepFn = null, timeoutMs = TIMEOUT_MS, idleMs = IDLE_MS, destOf = null, connection = null } = {}) {
  const file = path.join(home, FILE_NAME);
  const fingerprint = (node) => {
    if (typeof destOf !== 'function') return null;
    let d = null;
    try { d = destOf(node); } catch { d = null; }
    return typeof d === 'string' && d ? nodeCrypto.createHash('sha256').update(d).digest('hex') : '';
  };
  const t = timers || { setTimeout, clearTimeout };
  const sleep = sleepFn || ((ms) => new Promise((resolve) => t.setTimeout(resolve, ms)));
  const send = request || ((opts, onRes) => {
    const { secure, ...rest } = opts;
    return (secure ? https : http).request(rest, onRes);
  });

  function read() {
    let st;
    try { st = fs.statSync(file); } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, nodes: {} };
      return { ok: false, error: 'token file unreadable' };
    }
    if (!st.isFile()) return { ok: false, error: 'token file unreadable' };
    if ((st.mode & 0o077) !== 0) return { ok: false, error: 'token file is open to other users; it must be mode 0600' };
    let doc;
    try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { ok: false, error: 'token file unparseable' }; }
    if (!doc || doc.v !== 1 || !doc.nodes || typeof doc.nodes !== 'object' || Array.isArray(doc.nodes)) return { ok: false, error: 'token file unparseable' };
    return { ok: true, nodes: doc.nodes };
  }

  function write(nodes, token) {
    try {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      if ((fs.statSync(home).mode & 0o077) !== 0) fs.chmodSync(home, 0o700);
      atomicWriteFileSync(file, JSON.stringify({ v: 1, nodes }, null, 2) + '\n');
      fs.chmodSync(file, 0o600);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: scrub(e && e.message, token) };
    }
  }

  function tokenOf(node) {
    if (!validNode(node)) return null;
    const r = read();
    if (!r.ok || !Object.prototype.hasOwnProperty.call(r.nodes, node)) return null;
    const row = r.nodes[node];
    if (!row || typeof row.token !== 'string' || !TOKEN_RE.test(row.token)) return null;
    const fp = fingerprint(node);
    if (fp !== null && (!fp || row.dest !== fp)) return null;
    return row.token;
  }

  function stored(node) {
    if (!validNode(node)) return false;
    const r = read();
    return !r.ok || Object.prototype.hasOwnProperty.call(r.nodes, node);
  }

  function connectionOf(node) {
    if (typeof connection !== 'function' || !validNode(node)) return null;
    try { return connection(node) || null; } catch { return null; }
  }

  const addressed = (c) => typeof c.url === 'string' && !!c.url;

  function linkOf(node) {
    const c = connectionOf(node);
    return c && addressed(c) ? c : null;
  }

  function unaddressed(node) {
    const c = connectionOf(node);
    return !!c && !addressed(c);
  }

  function peerCredential(node) {
    const pin = linkOf(node);
    const url = pin ? pin.url : null;
    return () => {
      const c = linkOf(node);
      if (!pin || c !== pin || c.url !== url) return null;
      return { base: bareUrl(url), token: typeof c._token === 'string' && c._token ? c._token : null };
    };
  }

  const probes = new WeakMap();
  const versionOf = (c) => (c.hello && typeof c.hello.version === 'string' ? c.hello.version : null);

  function probe(node) {
    const c = linkOf(node);
    if (stored(node)) return Promise.resolve({ state: 'none' });
    if (!c) return Promise.resolve({ state: unaddressed(node) ? 'unreachable' : 'none' });
    const hit = probes.get(c);
    const same = !!hit && hit.url === c.url && hit.version === versionOf(c);
    if (same && !hit.again) return hit.run;
    const entry = { url: c.url, version: versionOf(c), state: same ? hit.state : null, again: false, run: null };
    entry.run = forNode(node, c.url).hello().then((r) => {
      if (r && r.ok) return { state: r.value && r.value.unscoped === true ? 'unscoped' : 'old', value: r.value };
      const code = r && typeof r.code === 'string' ? r.code : 'error';
      if (REFUSED_CODES.includes(code)) return { state: 'refused' };
      return { state: code === 'not found' ? 'old' : 'unreachable' };
    }, () => ({ state: 'unreachable' })).then((out) => {
      entry.state = out.state;
      entry.again = out.state === 'refused';
      if (out.state === 'unreachable' && probes.get(c) === entry) probes.delete(c);
      return out;
    });
    probes.set(c, entry);
    return entry.run;
  }

  function probed(node) {
    const c = linkOf(node);
    if (!c || stored(node)) return null;
    const hit = probes.get(c);
    return hit && hit.url === c.url && hit.version === versionOf(c) ? hit.state : null;
  }

  function dropActing(node, c) {
    const hit = c && !stored(node) ? probes.get(c) : null;
    if (hit && hit.state === 'unscoped') probes.delete(c);
  }

  function setToken(node, token) {
    if (!validNode(node)) return { ok: false, error: 'bad node id' };
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return { ok: false, error: 'not a client token (opc_ and 64 hex digits)' };
    const fp = fingerprint(node);
    if (fp === '') return { ok: false, error: 'that machine has no destination here' };
    const r = read();
    if (!r.ok) return { ok: false, error: r.error };
    const nodes = { ...r.nodes, [node]: { token, added: now(), ...(fp ? { dest: fp } : {}) } };
    return write(nodes, token);
  }

  function clearToken(node) {
    if (!validNode(node)) return { ok: false, error: 'bad node id' };
    const r = read();
    if (!r.ok) return { ok: false, error: r.error };
    if (!Object.prototype.hasOwnProperty.call(r.nodes, node)) return { ok: true, cleared: false };
    const nodes = { ...r.nodes };
    delete nodes[node];
    const out = write(nodes, null);
    return out.ok ? { ok: true, cleared: true } : out;
  }

  function exchange(token, base, method, p, payload) {
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      let connected = false;
      let req = null;
      const finish = (out) => {
        if (settled) return;
        settled = true;
        if (timer != null) t.clearTimeout(timer);
        resolve(out);
      };
      const lost = (e) => finish({ status: 0, error: (e && e.message) || 'request failed', connected });
      let d;
      try { d = dialOptions(base, p); } catch { return finish({ status: 0, error: 'bad node url', badUrl: true }); }
      const body = payload == null ? null : Buffer.from(JSON.stringify(payload), 'utf8');
      const headers = { Accept: 'application/json', ...authOf(token) };
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = body.length;
      }
      try {
        req = send({ secure: d.secure, hostname: d.hostname, port: d.port, path: d.path, method, headers, agent: false }, (res) => {
          const chunks = [];
          let total = 0;
          res.on('data', (c) => {
            if (settled) return;
            total += c.length;
            if (total > MAX_BODY_BYTES) {
              finish({ status: res.statusCode, json: null, error: 'response too large', tooLarge: true, connected: true });
              try { req.destroy(); } catch {}
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
            finish({ status: res.statusCode, json, connected: true });
          });
          res.on('error', lost);
          res.on('close', () => { if (!res.complete) lost(new Error('response cut short')); });
        });
      } catch (e) {
        return lost(e);
      }
      req.on('socket', (s) => {
        if (s && s.connecting === false) connected = true;
        else if (s) s.once('connect', () => { connected = true; });
      });
      req.on('error', lost);
      timer = t.setTimeout(() => {
        timer = null;
        lost(new Error('timed out'));
        try { req.destroy(); } catch {}
      }, timeoutMs);
      if (body) req.write(body);
      req.end();
    });
  }

  function reply(x, token) {
    if (x.badUrl) return fail('malformed', 'bad node url');
    if (x.status === 0) return fail('unreachable', scrub(x.error, token));
    if (x.tooLarge) return fail('too large', 'the answer was too large', { status: x.status });
    const j = x.json && typeof x.json === 'object' && !Array.isArray(x.json) ? x.json : null;
    const error = scrub(x.error || (j && j.error) || `status ${x.status}`, token);
    if (x.status === 200 && j && j.ok !== false) {
      const { ok, ...value } = j;
      return { ok: true, value: scrubValue(value, token) };
    }
    if (x.status === 200) return fail(j ? 'error' : 'malformed', j ? error : 'the node answered something that is not a JSON object', { status: 200 });
    if (x.status === 401) return fail('unauthorized', 'the node does not accept this token (revoked or unknown)', { status: 401 });
    if (x.status === 403) {
      const out = fail('denied', error, { status: 403 });
      for (const k of ['team', 'scope', 'verb']) if (j && typeof j[k] === 'string') out[k] = scrub(j[k], token);
      return out;
    }
    if (x.status === 404) return fail('not found', error, { status: 404 });
    if (MALFORMED_STATUS.includes(x.status)) return fail('malformed', error, { status: x.status });
    return fail('error', error, { status: x.status });
  }

  function forNode(node, baseUrl, { token: given = null } = {}) {
    const fixed = bareUrl(baseUrl);
    const wired = typeof connection === 'function';
    const viaPeer = given == null && wired && !stored(node);
    const cred = viaPeer ? peerCredential(node) : null;
    const link = viaPeer ? linkOf(node) : null;
    const answer = (x, token) => {
      const r = reply(x, token);
      if (REFUSED_CODES.includes(r.code)) dropActing(node, link);
      return r;
    };
    const resolve = () => {
      if (cred) {
        const c = cred();
        if (c) return { ok: true, token: c.token, base: c.base };
        return !link && unaddressed(node) ? fail('unreachable', NO_ADDRESS) : fail('gone', LINK_GONE);
      }
      const c = wired ? linkOf(node) : null;
      if (wired && !c) return fail('unreachable', NO_ADDRESS);
      if (c && bareUrl(c.url) !== fixed) return fail('gone', LINK_GONE);
      const token = given == null ? tokenOf(node) : (typeof given === 'string' && TOKEN_RE.test(given) ? given : null);
      if (!token) return fail('no token', 'no client token is stored for this node');
      return !fixed ? fail('unreachable', NO_ADDRESS) : { ok: true, token, base: fixed };
    };
    const withToken = (fn) => {
      const c = resolve();
      if (!c.ok) return Promise.resolve(c);
      return Promise.resolve().then(() => fn(c.token, c.base)).catch((e) => fail('error', scrub(e && e.message, c.token)));
    };

    const get = (route, query) => withToken(async (token, base) => {
      const p = routePath(route);
      const q = queryString(query);
      if (p == null || q == null) return fail('malformed', 'bad route or query');
      return answer(await exchange(token, base, 'GET', p + q, null), token);
    });

    const lookup = (op) => {
      const c = resolve();
      if (!c.ok) return Promise.resolve(c);
      return exchange(c.token, c.base, 'GET', `${API}ops/${op}`, null).then((x) => answer(x, c.token));
    };

    const outcome = (op) => withToken(async () => {
      if (typeof op !== 'string' || !OP_RE.test(op)) return fail('malformed', 'bad operation id');
      return lookup(op);
    });

    const act = (team, args) => withToken(async (token, base) => {
      const a = args && typeof args === 'object' ? args : {};
      const op = a.op == null ? nodeCrypto.randomBytes(16).toString('hex') : a.op;
      if (typeof op !== 'string' || !OP_RE.test(op)) return fail('malformed', 'bad operation id');
      if (typeof team !== 'string' || !team) return fail('malformed', 'bad team name');
      const body = { op, verb: a.verb };
      if (a.text !== undefined) body.text = a.text;
      if (a.ticket !== undefined) body.ticket = a.ticket;
      for (const k of ['team', 'seat', 'id', 'fingerprint', 'answer']) if (a.verb === 'answer_permission' && a[k] !== undefined) body[k] = a[k];
      const x = await exchange(token, base, 'POST', `${API}teams/${encodeURIComponent(team)}/acts`, body);
      if (x.tooLarge) return { ...reply(x, token), op, sent: 'unknown' };
      if (x.status !== 0 || x.badUrl) return { ...answer(x, token), op };
      if (!x.connected) return { ...reply(x, token), op, sent: 'no' };
      for (let i = 0; i < LOOKUP_TRIES; i++) {
        if (i) await sleep(LOOKUP_GAP_MS);
        const r = await lookup(op);
        if (r.ok) return r;
        if (r.code === 'gone') break;
        if (r.code === 'unauthorized' || r.code === 'no token') return { ...r, op, sent: 'unknown' };
      }
      return fail('unreachable', 'the reply was lost and the outcome could not be read', { op, sent: 'unknown' });
    });

    const events = ({ after = null, onEvent, onGap, onClose, onOpen } = {}) => {
      let cursor = typeof after === 'string' && after ? after : null;
      let lastSeen = null;
      let stopped = false;
      let req = null;
      let timer = null;
      let delay = BACKOFF_MIN_MS;
      const call = (fn, ...a) => { if (typeof fn === 'function') { try { fn(...a); } catch {} } };
      const disarm = () => {
        if (timer != null) t.clearTimeout(timer);
        timer = null;
      };
      const stop = (reason) => {
        if (stopped) return;
        stopped = true;
        disarm();
        const r = req;
        req = null;
        if (r) { try { r.destroy(); } catch {} }
        call(onClose, reason);
      };
      const retry = () => {
        if (stopped) return;
        disarm();
        req = null;
        const wait = delay;
        delay = Math.min(delay * 2, BACKOFF_MAX_MS);
        Promise.resolve().then(() => sleep(wait)).then(() => { if (!stopped) open(); }, () => { if (!stopped) open(); });
      };
      const frame = (name, data) => {
        if (stopped || !data || typeof data !== 'object') return;
        lastSeen = now();
        if (name === 'ping') {
          if (cursor === null && typeof data.cursor === 'string') cursor = data.cursor;
          return;
        }
        delay = BACKOFF_MIN_MS;
        if (typeof data.cursor === 'string') cursor = data.cursor;
        if (name === 'gap') return call(onGap, cursor);
        call(onEvent, name, data);
      };
      const open = () => {
        const c = resolve();
        if (!c.ok) return stop(c.code);
        const token = c.token;
        let d;
        try { d = dialOptions(c.base, `${API}events${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`); } catch { return stop('malformed'); }
        let ended = false;
        let r = null;
        const end = (fn) => {
          if (ended) return;
          ended = true;
          if (r) { try { r.destroy(); } catch {} }
          fn();
        };
        const lost = () => end(retry);
        const arm = (ms) => {
          disarm();
          timer = t.setTimeout(() => { timer = null; lost(); }, ms);
        };
        try {
          r = send({ secure: d.secure, hostname: d.hostname, port: d.port, path: d.path, method: 'GET', headers: { Accept: 'text/event-stream', ...authOf(token) }, agent: false }, (res) => {
            if (ended || stopped) { res.resume(); return; }
            if (res.statusCode === 401 || res.statusCode === 403) dropActing(node, link);
            if (res.statusCode === 401) { res.resume(); return end(() => stop('unauthorized')); }
            if (res.statusCode === 400) { res.resume(); return end(() => stop('malformed')); }
            if (res.statusCode !== 200) { res.resume(); return lost(); }
            call(onOpen);
            arm(idleMs);
            res.setEncoding('utf8');
            const dec = makeSseDecoder({ dropUnparsableData: true, onEvent: frame, onOverflow: lost });
            res.on('data', (c) => {
              if (ended || stopped) return;
              arm(idleMs);
              dec.push(c);
            });
            res.on('end', lost);
            res.on('close', lost);
            res.on('error', lost);
          });
        } catch {
          return retry();
        }
        req = r;
        r.on('error', lost);
        arm(timeoutMs);
        r.end();
      };
      Promise.resolve().then(() => { if (!stopped) open(); });
      return { close: () => stop('closed'), cursor: () => cursor, lastSeen: () => lastSeen };
    };

    return { hello: () => get('hello'), get, act, outcome, events };
  }

  return { setToken, clearToken, has: (node) => !!tokenOf(node), stored, probe, probed, forNode };
}

module.exports = { createOperatorClient, FILE_NAME, TOKEN_RE, scrub };
