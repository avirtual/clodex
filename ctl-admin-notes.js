'use strict';

const nodeCrypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeAllSync, fsyncDir } = require('./fs-util');
const { releaseOf, stackOf } = require('./cli/src/deploy');
const { deployLocator, recordFlavor } = require('./scripts/clodex-ctl-admin');
const { HOST_NOTE_FROM } = require('./system-senders');

const MINUTE = 60 * 1000;
const LIMITS = Object.freeze({
  NO_RECORD_MS: 10 * MINUTE,
  RUNNING_MS: 50 * MINUTE,
  WATCHED_PASSES: 100,
  PERIOD_MS: 30 * 1000,
  MAX_ROWS: 50,
});
const NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;
const RESERVED_CTX = new Set(['__proto__', 'constructor', 'prototype']);
const VERBS = new Set(['deploy', 'upgrade']);
const RECORD_FILE_RE = /^([1-9]\d*)\.json$/;
const ROW_KEYS = ['id', 'seat', 'ctx', 'verb', 'startedAt', 'salt', 'destKey', 'launcherEnded'];
const REQUIRED = ['rowsFile', 'runsDir', 'loadContexts', 'notifications', 'notifyOS', 'log'];
const TAG = 'ctl-admin';
const CLOUD = {
  helm: { identityOf: releaseOf, filledByRun: 'kubeContext', deployment: 'helm release' },
  fargate: { identityOf: stackOf, filledByRun: 'region', deployment: 'stack' },
};

const isName = (v) => typeof v === 'string' && NAME_RE.test(v);
const isCtx = (v) => isName(v) && !RESERVED_CTX.has(v) && !v.startsWith('-');
const hasCloudKeys = (r) => Object.hasOwn(r, 'flavor') || Object.hasOwn(r, 'hadToken');
const isRow = (r) => !!r && typeof r === 'object' && ROW_KEYS.every((k) => Object.hasOwn(r, k)) && Number.isFinite(r.startedAt)
  && isName(r.seat) && isCtx(r.ctx)
  && (!hasCloudKeys(r) || (Object.hasOwn(CLOUD, r.flavor) && typeof r.hadToken === 'boolean'));
const hashOf = (parts) => nodeCrypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

function destKeyOf(salt, entry) {
  const port = String(Number(entry.remotePort || 7900));
  return hashOf([salt, entry.ssh, port]);
}

function cloudFlavorOf(entry) {
  const flavor = entry && typeof entry === 'object' ? recordFlavor(entry) : null;
  return Object.hasOwn(CLOUD, flavor) ? flavor : null;
}

function cloudKeysOf(salt, flavor, ctx, entry) {
  const { identityOf, filledByRun } = CLOUD[flavor];
  const identity = identityOf(entry, ctx);
  if (!identity) return [];
  return [identity, { ...identity, [filledByRun]: null }].map((id) => hashOf([salt, flavor, id]));
}

function isSameTarget(row, entry) {
  if (row.flavor) return cloudFlavorOf(entry) === row.flavor && cloudKeysOf(row.salt, row.flavor, row.ctx, entry).includes(row.destKey);
  return !!entry && typeof entry.ssh === 'string' && destKeyOf(row.salt, entry) === row.destKey;
}

function isSshEntry(ctx, entry) {
  if (!entry || typeof entry !== 'object') return false;
  try { return deployLocator(ctx, entry).flags[0] === '--ssh'; } catch { return false; }
}

function noteBody(n, { seat, ctx, flavor }) {
  if (flavor) {
    return `At the end of admin run ${n}, requested by seat ${seat}, the node did not accept what the saved context "${ctx}" held, which is either no wire token or one the node refused. `
      + `The run may have failed or changed nothing; its result says how it ended. `
      + `Check that "${ctx}" still names the ${CLOUD[flavor].deployment} you intend. `
      + `If it does, read the node's wire token into it from your terminal: clodexctl patch node --read-wire-token -- ${ctx}`;
  }
  return `At the end of admin run ${n}, requested by seat ${seat}, the saved context "${ctx}" held no wire token, so access with a token was not confirmed. `
    + `The run may have failed; its result says how it ended. `
    + `Check that "${ctx}" still names the SSH destination you intend. `
    + `If it does, enroll it from your terminal: clodexctl patch node --read-wire-token -- ${ctx}`;
}

function createRecordLookup(runsDir) {
  let numbers = null;
  const parsed = new Map();

  function list() {
    if (numbers) return;
    try {
      numbers = fs.readdirSync(runsDir, { withFileTypes: true })
        .filter((d) => !d.isDirectory() && RECORD_FILE_RE.test(d.name))
        .map((d) => RECORD_FILE_RE.exec(d.name)[1])
        .sort((a, b) => b - a);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      numbers = [];
    }
  }

  function read(n) {
    if (!parsed.has(n)) {
      let out;
      try { out = { record: JSON.parse(fs.readFileSync(path.join(runsDir, `${n}.json`), 'utf8')) }; } catch { out = null; }
      parsed.set(n, out);
    }
    return parsed.get(n);
  }

  return function find(row) {
    try { list(); } catch { return { known: false }; }
    let known = true;
    for (const n of numbers) {
      const file = read(n);
      if (!file) { known = false; continue; }
      const { record } = file;
      if (record && record.hostRun === row.id && record.ctx === row.ctx) return { known: true, n, record };
    }
    return { known };
  };
}

function createCtlAdminNotes(deps) {
  for (const name of REQUIRED) {
    if (!deps || !deps[name]) throw new Error(`ctl-admin-notes: missing dep ${name}`);
  }
  const {
    rowsFile, runsDir, loadContexts, notifications, notifyOS, log,
    now = Date.now,
    randomUUID = nodeCrypto.randomUUID,
    randomBytes = nodeCrypto.randomBytes,
    setTimeout: setTimer = setTimeout,
    clearTimeout: clearTimer = clearTimeout,
  } = deps;

  const watched = new Map();
  const ended = new Set();
  let badRowsLogged = false;
  let timer = null;
  let stopped = false;
  let passing = false;

  function badRows() {
    if (!badRowsLogged) log.warn(TAG, 'rows-unreadable');
    badRowsLogged = true;
  }

  function readRows() {
    let text;
    try { text = fs.readFileSync(rowsFile, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return [];
      badRows();
      throw e;
    }
    let rows = null;
    try { rows = JSON.parse(text); } catch {}
    if (!Array.isArray(rows)) { badRows(); return []; }
    badRowsLogged = false;
    return rows.filter(isRow);
  }

  function writeRows(rows) {
    const dir = path.dirname(rowsFile);
    const tmp = path.join(dir, `.${path.basename(rowsFile)}.tmp.${process.pid}.${Date.now()}`);
    let fd;
    try {
      fd = fs.openSync(tmp, 'w', 0o600);
      writeAllSync(fd, `${JSON.stringify(rows, null, 2)}\n`, 'the rows file');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tmp, rowsFile);
    } catch (e) {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
      try { fs.unlinkSync(tmp); } catch {}
      throw e;
    }
    fsyncDir(dir);
  }

  function rowLeft() {
    try { return readRows().length > 0; } catch { return true; }
  }

  function disarm() {
    if (timer) clearTimer(timer);
    timer = null;
  }

  function arm() {
    if (timer || stopped || !rowLeft()) return;
    timer = setTimer(() => {
      timer = null;
      pass({ timer: true });
      arm();
    }, LIMITS.PERIOD_MS);
    if (timer && timer.unref) timer.unref();
  }

  function removeRow(id) {
    try {
      const rows = readRows();
      const rest = rows.filter((r) => r.id !== id);
      if (rest.length !== rows.length) writeRows(rest);
      ended.delete(id);
      watched.delete(id);
      if (!rest.length) disarm();
    } catch {
      if (!ended.has(id)) log.warn(TAG, 'rows-unwritable');
      ended.add(id);
    }
  }

  function close(row, word, n = null) {
    removeRow(row.id);
    log.info(TAG, `run${n === null ? '' : ` ${n}`} on "${row.ctx}" by seat ${row.seat}: ${word}`);
  }

  function contextsNow() {
    try {
      const store = loadContexts();
      return !store || store.unreadable ? null : store.contexts;
    } catch { return null; }
  }

  function writeNote(row, n) {
    let note;
    try {
      note = notifications.add({
        from: HOST_NOTE_FROM, author: 'host', kind: 'enrollment', workspaceId: null,
        sourceId: `ctl-run:${row.id}`, body: noteBody(n, row),
      });
    } catch { return; }
    if (note && note.dup) { close(row, 'dup', n); return; }
    close(row, 'noted', n);
    try {
      notifyOS({ title: 'Clodex', body: `Admin run on "${row.ctx}" could not confirm authenticated access. Details are in Requests.`, silent: false });
    } catch { log.warn(TAG, 'notify-failed'); }
  }

  function check(row, n) {
    const contexts = contextsNow();
    if (!contexts) return;
    if (!Object.hasOwn(contexts, row.ctx)) { close(row, 'removed', n); return; }
    const entry = contexts[row.ctx];
    if (!isSameTarget(row, entry)) { close(row, 'moved', n); return; }
    if (entry.token && !row.hadToken) { close(row, 'enrolled', n); return; }
    writeNote(row, n);
  }

  function decide(row, find) {
    const { known, n, record } = find(row);
    const age = now() - row.startedAt;
    const watchedOut = (watched.get(row.id) || 0) >= LIMITS.WATCHED_PASSES;
    if (!record) {
      if (known) { if (row.launcherEnded || age >= LIMITS.NO_RECORD_MS) close(row, 'no-record'); return; }
      if (age >= LIMITS.RUNNING_MS && watchedOut) close(row, 'undetermined');
      return;
    }
    if (record.outcome !== 'running') {
      if (record.enrollmentAt) check(row, n);
      else close(row, 'no-event', n);
      return;
    }
    if (age < LIMITS.RUNNING_MS) return;
    if (record.enrollmentAt) check(row, n);
    else if (watchedOut) close(row, 'expired', n);
  }

  function pass({ timer: byTimer = false } = {}) {
    if (passing) return;
    passing = true;
    try {
      const rows = readRows();
      const find = createRecordLookup(runsDir);
      for (const row of rows) {
        if (ended.has(row.id)) { removeRow(row.id); continue; }
        if (byTimer) watched.set(row.id, (watched.get(row.id) || 0) + 1);
        try { decide(row, find); } catch { log.warn(TAG, 'row-failed'); }
      }
      if (!rows.length) disarm();
    } catch {} finally { passing = false; }
  }

  function open(run) {
    try {
      const { seat, ctx, verb } = run;
      if (!VERBS.has(verb) || !isName(seat) || !isCtx(ctx)) return null;
      const contexts = contextsNow();
      if (!contexts) { log.warn(TAG, 'contexts-unreadable'); return null; }
      if (!Object.hasOwn(contexts, ctx)) return null;
      const entry = contexts[ctx];
      const flavor = cloudFlavorOf(entry);
      if (!flavor && !isSshEntry(ctx, entry)) return null;
      const rows = readRows();
      if (rows.length >= LIMITS.MAX_ROWS) { log.warn(TAG, 'rows-full'); return null; }
      const id = randomUUID();
      const salt = randomBytes(16).toString('hex');
      const destKey = flavor ? cloudKeysOf(salt, flavor, ctx, entry)[0] : destKeyOf(salt, entry);
      if (!destKey) return null;
      const cloud = flavor ? { flavor, hadToken: !!entry.token } : {};
      writeRows([...rows, { id, seat, ctx, verb, startedAt: now(), salt, destKey, launcherEnded: false, ...cloud }]);
      arm();
      return id;
    } catch {
      log.warn(TAG, 'open-failed');
      return null;
    }
  }

  function launcherEnded(id) {
    try {
      const rows = readRows();
      if (!rows.some((r) => r.id === id && !r.launcherEnded)) return;
      writeRows(rows.map((r) => (r.id === id ? { ...r, launcherEnded: true } : r)));
    } catch { log.warn(TAG, 'rows-unwritable'); }
  }

  function start() {
    stopped = false;
    pass();
    arm();
  }

  function stop() {
    stopped = true;
    disarm();
  }

  return { open, launcherEnded, spawnFailed: removeRow, pass, start, stop };
}

module.exports = { createCtlAdminNotes, LIMITS };
