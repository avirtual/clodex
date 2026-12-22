'use strict';

const nodeFs = require('fs');
const nodePath = require('path');
const nodeCrypto = require('crypto');

const { COLD_AFTER_MS } = require('./operator-assistant-topics.js');

const MAX_MEMBERS = 4;
const MEMBERS_DIR = 'members';
const PROMPT_FILE = 'system.md';
const THREAD_RE = /^(?!\.+(?:\/|$))[a-zA-Z0-9._-]{1,64}(?:\/[a-z0-9][a-z0-9-]{0,63})?$/;
const BY = Object.freeze(['operator', 'host']);

function coded(message, code) {
  return Object.assign(new Error(message), { code });
}

function encode(thread) {
  if (typeof thread !== 'string' || !THREAD_RE.test(thread)) throw new Error(`bad member: ${thread}`);
  return thread.replace('/', '~');
}

function memberKey(thread) {
  encode(thread);
  return `@${thread}`;
}

function routeOf(thread) {
  return `assistant-${encode(thread).replace('~', '.')}`;
}

function promptSha(crypto, text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function createPool({
  supervisor, home, fs = nodeFs, path = nodePath, crypto = nodeCrypto, now = () => Date.now(),
  maxMembers = MAX_MEMBERS, coldAfterMs = COLD_AFTER_MS,
}) {
  const rows = new Map();
  const working = new Set();
  const holding = new Set();
  const waiters = [];
  let lastWoken = null;
  let rebuildBefore = null;
  let generation = 0;

  const dirOf = (thread) => path.join(home, MEMBERS_DIR, encode(thread));
  const fileOf = (thread) => path.join(dirOf(thread), PROMPT_FILE);
  const clock = () => { const t = now(); return typeof t === 'number' ? t : t.getTime(); };

  function rowOf(thread) {
    if (!rows.has(thread)) rows.set(thread, { thread, lastTurnAt: null, lastWokenBy: null, promptSha: null, promptAt: null, used: 0 });
    return rows.get(thread);
  }

  function handleOf(thread) {
    return supervisor.member(memberKey(thread), {
      coreFile: fileOf(thread), workDir: path.join(dirOf(thread), 'work'), route: routeOf(thread), idleMs: coldAfterMs,
    });
  }

  function existing(thread) {
    return supervisor.handle(memberKey(thread));
  }

  function isUp(h) {
    return !!h && h.status().proc !== 'down';
  }

  function occupied(except) {
    return [...rows.keys()].filter((t) => t !== except && (holding.has(t) || isUp(existing(t))));
  }

  function evictable(except) {
    return occupied(except).filter((t) => !working.has(t)).sort((a, b) => rowOf(a).used - rowOf(b).used);
  }

  function wait(by) {
    return new Promise((resolve) => {
      const w = { by, resolve };
      const at = by === 'operator' ? waiters.findIndex((x) => x.by !== 'operator') : -1;
      if (at < 0) waiters.push(w);
      else waiters.splice(at, 0, w);
    });
  }

  function drain() {
    const w = waiters.shift();
    if (w) w.resolve();
  }

  async function room(thread, by) {
    for (;;) {
      if (occupied(thread).length < maxMembers) { holding.add(thread); return; }
      const victim = evictable(thread)[0];
      if (victim) {
        const h = existing(victim);
        if (h && await h.stop()) continue;
      }
      await wait(by);
    }
  }

  function writePrompt(thread, text) {
    const dir = dirOf(thread);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = fileOf(thread);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  }

  async function wake(thread, { by = 'operator', prompt, builtAt = null, model = null }) {
    if (!BY.includes(by)) throw new Error(`by must be one of ${BY.join(', ')}`);
    if (typeof prompt !== 'string' || !prompt) throw new Error('wake needs the member prompt');
    if (working.has(thread)) throw coded(`${thread} is busy`, 'busy');
    const row = rowOf(thread);
    working.add(thread);
    row.generation = generation;
    try {
      const sha = promptSha(crypto, prompt);
      const h = handleOf(thread);
      const switched = !!model && typeof h.useModel === 'function' && h.model() !== model;
      if (isUp(h) && (row.promptSha !== sha || switched)) await h.stop();
      if (switched) h.useModel(model);
      if (!isUp(h)) {
        await room(thread, by);
        writePrompt(thread, prompt);
        row.promptSha = sha;
        row.promptAt = Number.isFinite(builtAt) ? builtAt : clock();
      } else {
        holding.add(thread);
        if (Number.isFinite(builtAt)) row.promptAt = Math.max(row.promptAt ?? 0, builtAt);
      }
      row.lastWokenBy = by;
      lastWoken = thread;
      row.used = clock();
      return h;
    } catch (e) {
      working.delete(thread);
      holding.delete(thread);
      drain();
      throw e;
    }
  }

  function release(thread, { turned = true } = {}) {
    if (!working.delete(thread)) return;
    holding.delete(thread);
    const row = rowOf(thread);
    row.used = clock();
    if (turned) row.lastTurnAt = new Date(row.used).toISOString();
    const stale = row.generation !== generation ? existing(thread) : null;
    drain();
    return stale ? stale.stop() : undefined;
  }

  function list() {
    return [...rows.values()].sort((a, b) => (a.thread < b.thread ? -1 : 1)).map((r) => {
      const h = existing(r.thread);
      const st = h ? h.status() : { proc: 'down', pid: null };
      const state = working.has(r.thread) ? 'working' : st.proc === 'down' ? 'cold' : 'warm';
      return { member: r.thread, state, lastTurnAt: r.lastTurnAt, lastWokenBy: r.lastWokenBy, pid: st.pid || null, promptSha: r.promptSha };
    });
  }

  async function stopAll() {
    generation += 1;
    const up = [...rows.keys()].map(existing).filter(Boolean);
    return Promise.all(up.map((h) => h.stop()));
  }

  function invalidate(member) {
    for (const r of rows.values()) if (r.thread === member || r.thread.startsWith(`${member}/`)) r.promptSha = null;
  }

  function markRebuild(at) {
    if (Number.isFinite(at)) rebuildBefore = Math.max(rebuildBefore ?? at, at);
  }

  return {
    wake, release, stopAll, invalidate, markRebuild, rebuildBefore: () => rebuildBefore, rows: list, queued: () => waiters.length, lastWoken: () => lastWoken,
    promptSha: (thread) => (rows.has(thread) ? rows.get(thread).promptSha : null),
    promptAt: (thread) => (rows.has(thread) ? rows.get(thread).promptAt : null),
  };
}

module.exports = { createPool, encode, memberKey, routeOf, MAX_MEMBERS, MEMBERS_DIR, PROMPT_FILE };
