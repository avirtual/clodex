'use strict';

const osReal = require('os');
const { mk } = require('./session-fixtures');
const { mkTmpRoot, tmpHomeOs } = require('./tmp-roots');
const { parkDelivery, drainPending, hasActivePending } = require('../../pending-store');
const { isDraftOpen: isDraftOpenReal } = require('../../proxy-util');

const bashCreate = (m, name, intents, execCommands = []) => m.create(
  name, 'bash', osReal.tmpdir(), [], null, 'ws', null, false, null,
  [], [], [], [], [], null, [], execCommands, intents,
);

function mkOnDataProbe(overrides = {}) {
  let onDataCb = null;
  const fakePty = {
    spawn: () => ({ onData(cb) { onDataCb = cb; }, onExit() {}, kill() {}, pid: 777 }),
  };
  const PENDING_DIR = mkTmpRoot('clodex-pend-ondata-');
  const m = mk({
    getPersistence: () => ({
      list: () => [], get: () => null, upsert: () => {}, setSessionId: () => {}, remove: () => {},
    }),
    resolveProxyBase: () => null,
    lastTranscriptWrite: () => null,
    pty: fakePty,
    os: tmpHomeOs(),
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    InjectQueue: require('../../inject-queue').InjectQueue,
    INJECT_BOOT_MAXWAIT: 20_000,
    INJECT_QUIET_MS: 0, INJECT_QUIET_MAXWAIT: 0,
    LONG_TEXT_THRESHOLD: 100000, LONG_TEXT_DELAY: 0, SHORT_TEXT_DELAY: 0,
    PENDING_DIR, parkDelivery, drainPending, hasActivePending, isDraftOpen: isDraftOpenReal,
    bootDrainSettleMs: 0,
    ...overrides,
  });
  m._sendToSession = () => {};
  m._scanPtyOutput = () => {};
  return { m, PENDING_DIR, fireData: (d) => onDataCb(d), getSession: (n) => m.sessions.get(n) };
}

const NUDGE_UNREACHABLE_MS = 30_000;

function mkNudgeProbe(overrides = {}) {
  const logged = [];
  const p = mkOnDataProbe({
    bootNudgeMs: NUDGE_UNREACHABLE_MS,
    bootNudgeQuietMs: 60,
    log: { info: (t, m) => logged.push(`${t}: ${m}`), warn: () => {}, error: () => {}, debug: () => {} },
    ...overrides,
  });
  return { ...p, logged };
}

async function tickFor(t, ms) {
  for (let i = 0; i < ms; i++) {
    t.mock.timers.tick(1);
    await new Promise((r) => setImmediate(r));
  }
}

async function tickUntil(t, pred, maxMs = 2000) {
  for (let ms = 0; ms < maxMs && !pred(); ms++) await tickFor(t, 1);
  if (!pred()) throw new Error('tickUntil ran out of mocked time');
}

module.exports = { bashCreate, mkNudgeProbe, mkOnDataProbe, tickFor, tickUntil };
