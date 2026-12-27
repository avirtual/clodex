'use strict';

const { HOST_NOTE_FROM } = require('./system-senders');

const MB = 1024 * 1024;
const GB = 1024 * MB;

const LIMITS = Object.freeze({
  PERIOD_MS: 5 * 60 * 1000,
  FIRST_SAMPLE_MS: 60 * 1000,
  GAP_PERIODS: 3,
  MIN_RSS: 256 * MB,
  MAX_SAMPLES: 72,
  MAX_TRACKED: 64,
  GROWTH_SHARE: 0.8,
  R1_LIMIT_SHARE: 0.1,
  R1_MIN_SAMPLES: 12,
  R1_FACTOR: 2,
  R2_SAMPLES: 24,
  R2_GAIN_SHARE: 0.02,
  R2_LIMIT_SHARE: 0.05,
  WARN_SAMPLES: 2,
  REARM_SAMPLES: 6,
  TOP: 3,
  TREND_MIN_BYTES: 128 * MB,
  NAME_MAX: 48,
  READ_TIMEOUT_MS: 5000,
  READ_MAX_BYTES: 1048576,
});

const SYSTEM_DAEMONS = Object.freeze(['fseventsd', 'mds', 'mds_stores', 'mdworker', 'WindowServer', 'kernel_task', 'logd']);
const OTHER_LABEL = "another user's process";
const PRESSURE_LEVELS = Object.freeze({ 1: 'normal', 2: 'warn', 4: 'critical' });
const TRIGGER_WORDS = Object.freeze({
  runaway: 'one process keeps growing',
  pressure: 'the system reports memory pressure',
  critical: 'the system reports critical memory pressure',
});
const READ_ENV = Object.freeze({ LC_ALL: 'C', TZ: 'UTC', PATH: '/bin:/usr/bin:/usr/sbin:/sbin' });

function safeName(raw) {
  const text = String(raw == null ? '' : raw);
  const base = text.slice(text.lastIndexOf('/') + 1).replace(/\p{Cc}/gu, '');
  return base.replace(/[^A-Za-z0-9._ -]/gu, '?').slice(0, LIMITS.NAME_MAX).trim() || 'unnamed';
}

function sizeText(bytes) {
  return bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;
}

function createState({ ownUid = null } = {}) {
  return { ownUid, procs: new Map(), lastAt: null, missed: 0, warns: 0, healthy: 0, early: false, escalated: false };
}

function isGap(from, to, periods) {
  return !(to > from && to - from <= periods * LIMITS.PERIOD_MS);
}

function growthOf(history) {
  let growing = 0;
  let climbed = 0;
  for (let i = 1; i < history.length; i++) {
    if (isGap(history[i - 1].at, history[i].at, LIMITS.GAP_PERIODS)) continue;
    const delta = history[i].rss - history[i - 1].rss;
    climbed += delta;
    if (delta > 0) growing += 1;
  }
  const net = history[history.length - 1].rss - history[0].rss;
  return { share: history.length > 1 ? growing / (history.length - 1) : 0, gain: Math.min(net, climbed) };
}

function runawayWindow(history, limitBytes) {
  const { rss } = history[history.length - 1];
  if (history.length >= LIMITS.R1_MIN_SAMPLES && rss >= limitBytes * LIMITS.R1_LIMIT_SHARE) {
    const { share, gain } = growthOf(history);
    if (share >= LIMITS.GROWTH_SHARE && gain >= history[0].rss * (LIMITS.R1_FACTOR - 1)) return history;
  }
  if (history.length < LIMITS.R2_SAMPLES || rss < limitBytes * LIMITS.R2_LIMIT_SHARE) return null;
  const recent = history.slice(-LIMITS.R2_SAMPLES);
  const { share, gain } = growthOf(recent);
  return share >= LIMITS.GROWTH_SHARE && gain >= limitBytes * LIMITS.R2_GAIN_SHARE ? recent : null;
}

function trendOf(history) {
  if (!history || history.length < 2) return null;
  const first = history[0];
  const last = history[history.length - 1];
  const change = last.rss - first.rss;
  if (Math.abs(change) < LIMITS.TREND_MIN_BYTES) return 'steady';
  if (change < 0) return null;
  return `grew ${sizeText(change)} in the last ${((last.at - first.at) / 3600000).toFixed(1)} h`;
}

const identityOf = (p) => `${p.pid} ${p.start}`;

function topRows(sample, procs, runaways, ownUid) {
  const bySize = sample.procs.slice().sort((a, b) => b.rss - a.rss);
  const rows = bySize.slice(0, LIMITS.TOP);
  if (runaways.size && !rows.some((p) => runaways.has(identityOf(p)))) {
    rows[LIMITS.TOP - 1] = bySize.find((p) => runaways.has(identityOf(p)));
  }
  return rows.map((p) => {
    const name = safeName(p.name);
    const known = (ownUid !== null && p.uid === ownUid) || SYSTEM_DAEMONS.includes(name);
    const trend = trendOf(runaways.get(identityOf(p)) || procs.get(identityOf(p)));
    return { label: known ? name : OTHER_LABEL, rss: p.rss, ...(trend ? { trend } : {}) };
  });
}

function detect(state, sample) {
  if (!sample || sample.ok !== true || !Object.values(PRESSURE_LEVELS).includes(sample.pressure)) {
    return { state: { ...state, missed: state.missed + 1 }, notes: [] };
  }
  const { at, limitBytes, pressure } = sample;
  const eligible = sample.procs.filter((p) => p.rss >= LIMITS.MIN_RSS);
  if (eligible.length > LIMITS.MAX_TRACKED) eligible.sort((a, b) => b.rss - a.rss);
  const procs = new Map();
  const runaways = new Map();
  for (const p of eligible.slice(0, LIMITS.MAX_TRACKED)) {
    const id = identityOf(p);
    const history = [...(state.procs.get(id) || []).slice(1 - LIMITS.MAX_SAMPLES), { at, rss: p.rss }];
    procs.set(id, history);
    const grown = runawayWindow(history, limitBytes);
    if (grown) runaways.set(id, grown);
  }

  const warns = pressure === 'warn' ? state.warns + 1 : 0;
  const slept = state.lastAt !== null && isGap(state.lastAt, at, LIMITS.GAP_PERIODS + state.missed);
  const healthy = pressure === 'normal' && !runaways.size && !slept ? state.healthy + 1 : 0;
  const rearmed = healthy >= LIMITS.REARM_SAMPLES;
  let early = state.early && !rearmed;
  let escalated = state.escalated && !rearmed;

  let trigger = null;
  if (pressure === 'critical') {
    if (!escalated) trigger = 'critical';
    early = true;
    escalated = true;
  } else if (!early && (runaways.size || warns >= LIMITS.WARN_SAMPLES)) {
    trigger = runaways.size ? 'runaway' : 'pressure';
    early = true;
  }
  const notes = trigger ? [{
    trigger, at, limitBytes, pressure, swapUsedBytes: sample.swapUsedBytes,
    top: topRows(sample, procs, runaways, state.ownUid),
  }] : [];
  return { state: { ownUid: state.ownUid, procs, lastAt: at, missed: 0, warns, healthy, early, escalated }, notes };
}

const PS_LINE = /^\s*(\d+)\s+(-?\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*)$/;

function parseProcs(text) {
  const procs = [];
  for (const line of text.split('\n')) {
    const m = PS_LINE.exec(line);
    if (!m) continue;
    procs.push({ pid: Number(m[1]), start: m[4].replace(/\s+/g, ' '), uid: Number(m[2]), rss: Number(m[3]) * 1024, name: safeName(m[5].trimEnd()) });
  }
  return procs;
}

function parseSysctl(text) {
  const level = PRESSURE_LEVELS[text.split('\n')[0].trim()] || null;
  const m = /\bused = (\d+(?:\.\d+)?)([KMGT])\b/.exec(text);
  const unit = m && 1024 ** ('KMGT'.indexOf(m[2]) + 1);
  return { pressure: level, swapUsedBytes: m ? Math.round(Number(m[1]) * unit) : null };
}

function createMemoryReader({ execFile, os, now = Date.now }) {
  if (os.platform() !== 'darwin') return null;
  const run = (cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: LIMITS.READ_TIMEOUT_MS, maxBuffer: LIMITS.READ_MAX_BYTES, env: READ_ENV }, (err, stdout) => {
      if (err) reject(err); else resolve(String(stdout));
    });
  });
  return async function read() {
    try {
      const [system, table] = await Promise.all([
        run('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage']),
        run('ps', ['-axo', 'pid=,uid=,rss=,lstart=,comm=']),
      ]);
      const procs = parseProcs(table);
      if (!procs.length) return { ok: false };
      return { at: now(), ok: true, limitBytes: os.totalmem(), ...parseSysctl(system), procs };
    } catch { return { ok: false }; }
  };
}

function noteBody(note, nodeName) {
  const when = new Date(note.at).toISOString().slice(0, 16).replace('T', ' ');
  return [
    `Memory warning on ${nodeName}, ${when} UTC: ${TRIGGER_WORDS[note.trigger]}.`,
    `Physical memory: ${sizeText(note.limitBytes)}. Swap in use: ${note.swapUsedBytes === null ? 'unknown' : sizeText(note.swapUsedBytes)}. Pressure level: ${note.pressure}.`,
    'Processes by resident size:',
    ...note.top.map((r) => `- ${r.label}: ${sizeText(r.rss)}${r.trend ? `, ${r.trend}` : ''}`),
    'Resident size counts shared memory, and the largest process is not necessarily the cause.',
    'Clodex took no action.',
  ].join('\n');
}

function ownUidOf(os) {
  try { return os.userInfo().uid; } catch { return null; }
}

function createHostMemoryWatch({ addNote, notifyOS, enabled, log, nodeName, execFile, os, setTimer, clearTimer }) {
  const read = createMemoryReader({ execFile, os });
  let state = createState({ ownUid: ownUidOf(os) });
  let timer = null;
  let running = false;
  let reading = false;

  function publish(note) {
    const words = TRIGGER_WORDS[note.trigger];
    addNote({ from: HOST_NOTE_FROM, author: 'host', kind: 'memory', ask: false, body: noteBody(note, nodeName()) });
    log.warn('memory', `${words}; largest processes ${note.top.map((r) => sizeText(r.rss)).join(', ')}`);
    try { notifyOS({ title: 'Clodex', body: `Memory warning: ${words}. Details are in Requests.`, silent: false }); } catch (e) {
      log.warn('memory', `OS notification failed: ${(e && e.message) || e}`);
    }
  }

  async function sampleOnce() {
    if (reading || !enabled()) return;
    reading = true;
    try {
      const sample = await read();
      if (!running || !enabled()) return;
      const next = detect(state, sample);
      const { early, escalated } = state;
      state = { ...next.state, early, escalated };
      for (const note of next.notes) publish(note);
      state = next.state;
    } finally { reading = false; }
  }

  function arm(ms) {
    timer = setTimer(() => {
      arm(LIMITS.PERIOD_MS);
      sampleOnce().catch((e) => log.warn('memory', `memory sample failed: ${(e && e.message) || e}`));
    }, ms);
    if (timer && timer.unref) timer.unref();
  }

  function start() {
    if (running) return;
    if (!read) { log.info('memory', `memory watch: not available on ${os.platform()}`); return; }
    running = true;
    arm(LIMITS.FIRST_SAMPLE_MS);
  }

  function stop() {
    running = false;
    if (timer) clearTimer(timer);
    timer = null;
  }

  return { start, stop };
}

module.exports = { createHostMemoryWatch, createMemoryReader, createState, detect, noteBody, LIMITS, SYSTEM_DAEMONS };
