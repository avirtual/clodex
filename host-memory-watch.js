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
  FILL_WARN: 0.75,
  FILL_CRITICAL: 0.95,
  MAX_READS: 32,
  MAX_PIDS: 8192,
  READ_TEXT_MAX: 65536,
});

const SYSTEM_DAEMONS = Object.freeze({
  darwin: Object.freeze(['fseventsd', 'mds', 'mds_stores', 'mdworker', 'WindowServer', 'kernel_task', 'logd']),
  linux: Object.freeze(['systemd', 'systemd-journald', 'systemd-journal', 'dockerd', 'containerd', 'kswapd0']),
});
const OTHER_LABEL = "another user's process";
const PRESSURE_LEVELS = Object.freeze({ 1: 'normal', 2: 'warn', 4: 'critical' });
const TRIGGER_WORDS = Object.freeze({
  runaway: 'one process keeps growing',
  pressure: 'the system reports memory pressure',
  critical: 'the system reports critical memory pressure',
});
const CGROUP_ROOT = '/sys/fs/cgroup';
const READ_ENV = Object.freeze({ LC_ALL: 'C', TZ: 'UTC', PATH: '/bin:/usr/bin:/usr/sbin:/sbin' });

function safeName(raw) {
  const text = String(raw == null ? '' : raw);
  const base = text.slice(text.lastIndexOf('/') + 1).replace(/\p{Cc}/gu, '');
  return base.replace(/[^A-Za-z0-9._ -]/gu, '?').slice(0, LIMITS.NAME_MAX).trim() || 'unnamed';
}

function sizeText(bytes) {
  return bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;
}

function createState({ ownUid = null, platform = 'darwin' } = {}) {
  return {
    ownUid, platform, procs: new Map(), lastAt: null, missed: 0, warns: 0, healthy: 0, early: false, escalated: false,
    kills: null, killFree: 0, killNoted: false, lastKind: null,
  };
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
  return share >= LIMITS.GROWTH_SHARE && gain >= Math.max(limitBytes * LIMITS.R2_GAIN_SHARE, LIMITS.TREND_MIN_BYTES) ? recent : null;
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

function topRows(sample, procs, runaways, { ownUid, platform }) {
  if (sample.procs === null) return null;
  const bySize = sample.procs.slice().sort((a, b) => b.rss - a.rss);
  const rows = bySize.slice(0, LIMITS.TOP);
  if (runaways.size && !rows.some((p) => runaways.has(identityOf(p)))) {
    rows[LIMITS.TOP - 1] = bySize.find((p) => runaways.has(identityOf(p)));
  }
  return rows.map((p) => {
    const name = safeName(p.name);
    const known = (ownUid !== null && p.uid === ownUid) || SYSTEM_DAEMONS[platform].includes(name);
    const trend = trendOf(runaways.get(identityOf(p)) || procs.get(identityOf(p)));
    return { label: known ? name : OTHER_LABEL, rss: p.rss, ...(trend ? { trend } : {}) };
  });
}

function killsSince(before, kills) {
  if (!before || !kills || before.scope !== kills.scope || kills.total <= before.total) return null;
  return { count: kills.total - before.total, childOnly: before.local !== null && kills.local !== null && kills.local <= before.local };
}

function trackProcs(state, { at, limitBytes, procs: table }) {
  const runaways = new Map();
  if (table === null) return { procs: state.procs, runaways };
  const eligible = table.filter((p) => p.rss >= LIMITS.MIN_RSS);
  if (eligible.length > LIMITS.MAX_TRACKED) eligible.sort((a, b) => b.rss - a.rss);
  const procs = new Map();
  for (const p of eligible.slice(0, LIMITS.MAX_TRACKED)) {
    const id = identityOf(p);
    const history = [...(state.procs.get(id) || []).slice(1 - LIMITS.MAX_SAMPLES), { at, rss: p.rss }];
    procs.set(id, history);
    const grown = runawayWindow(history, limitBytes);
    if (grown) runaways.set(id, grown);
  }
  return { procs, runaways };
}

function warnsAfter(state, pressure, slept) {
  const before = slept ? 0 : state.warns;
  if (pressure === null) return before;
  return pressure === 'warn' ? before + 1 : 0;
}

function isMissed(sample) {
  return !sample || (sample.pressure === null && sample.procs === null && sample.kills === null);
}

function detect(state, sample) {
  if (isMissed(sample)) return { state: { ...state, missed: state.missed + 1 }, notes: [] };
  const { at, limitBytes, limitKind, pressure, fill, swapUsedBytes } = sample;
  const { procs, runaways } = trackProcs(state, sample);
  const kill = killsSince(state.kills, sample.kills);

  const slept = state.lastAt !== null && isGap(state.lastAt, at, LIMITS.GAP_PERIODS + state.missed);
  const warns = warnsAfter(state, pressure, slept);
  const flipped = state.lastKind !== null && state.lastKind !== limitKind;
  const broken = pressure === 'warn' || pressure === 'critical' || runaways.size > 0 || slept || flipped;
  const noLevel = state.platform === 'linux' && limitKind === 'physical';
  const complete = (pressure !== null || noLevel) && sample.procs !== null && (limitKind !== 'group' || sample.kills !== null);
  const countOn = (n, counts) => (broken ? 0 : n + (counts ? 1 : 0));
  const healthy = countOn(state.healthy, complete);
  const killFree = kill ? 0 : countOn(state.killFree, complete && sample.kills !== null);
  const rearmed = healthy >= LIMITS.REARM_SAMPLES;
  let early = state.early && !rearmed;
  let escalated = state.escalated && !rearmed;
  let killNoted = state.killNoted && killFree < LIMITS.REARM_SAMPLES;

  let trigger = null;
  if (pressure === 'critical') {
    if (!escalated) trigger = 'critical';
    early = true;
    escalated = true;
  } else if (!early && (runaways.size || (pressure === 'warn' && warns >= LIMITS.WARN_SAMPLES))) {
    trigger = runaways.size ? 'runaway' : 'pressure';
    early = true;
  }
  const facts = { at, limitBytes, limitKind, pressure, fill, swapUsedBytes, platform: state.platform };
  const top = trigger || kill ? topRows(sample, procs, runaways, state) : null;
  const notes = [];
  if (trigger) notes.push({ trigger, ...facts, top, ...(kill && trigger === 'critical' ? { kill } : {}) });
  if (kill && !killNoted && trigger !== 'critical') notes.push({ trigger: 'killed', ...facts, top, kill });
  if (kill) killNoted = true;
  return {
    state: { ...state, procs, lastAt: at, missed: 0, warns, healthy, early, escalated, kills: sample.kills || state.kills, killFree, killNoted, lastKind: limitKind },
    notes,
  };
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

function createDarwinReader({ execFile, os, now }) {
  const run = (cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: LIMITS.READ_TIMEOUT_MS, maxBuffer: LIMITS.READ_MAX_BYTES, env: READ_ENV }, (err, stdout) => {
      if (err) reject(err); else resolve(String(stdout));
    });
  }).catch(() => null);
  return async function read() {
    const [system, table] = await Promise.all([
      run('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage']),
      run('ps', ['-axo', 'pid=,uid=,rss=,lstart=,comm=']),
    ]);
    const procs = parseProcs(table || '');
    return {
      at: now(), limitBytes: os.totalmem(), limitKind: 'physical', fill: null, kills: null,
      ...parseSysctl(system || ''), procs: procs.length ? procs : null,
    };
  };
}

function numberIn(text, pattern) {
  const m = pattern.exec(text || '');
  return m ? Number(m[1]) : null;
}

function groupPathOf(text) {
  const m = /^0::(\/.*)$/m.exec(text || '');
  if (!m) return null;
  const parts = m[1].split('/').filter(Boolean);
  return parts.includes('..') ? null : `/${parts.join('/')}`;
}

function levelsOf(own) {
  const parts = own.split('/').filter(Boolean);
  return [...parts.keys(), parts.length].reverse().map((n) => `/${parts.slice(0, n).join('/')}`);
}

const groupFile = (group, name) => `${CGROUP_ROOT}${group === '/' ? '' : group}/${name}`;
const isInGroup = (path, scope) => path !== null && (path === scope || path.startsWith(scope === '/' ? '/' : `${scope}/`));

function levelOfFill(fill) {
  if (fill >= LIMITS.FILL_CRITICAL) return 'critical';
  return fill >= LIMITS.FILL_WARN ? 'warn' : 'normal';
}

function parseProc(pid, status, stat) {
  const name = /^Name:\t?(.*)$/m.exec(status || '');
  const uid = numberIn(status, /^Uid:\s+(\d+)/m);
  const rss = numberIn(status, /^VmRSS:\s+(\d+) kB$/m);
  const start = (stat || '').slice((stat || '').lastIndexOf(')') + 1).trim().split(/\s+/)[19];
  if (!name || uid === null || rss === null || !/^\d+$/.test(start || '')) return null;
  return { pid, start, uid, rss: rss * 1024, name: safeName(name[1]) };
}

async function findScope(text, own) {
  const levels = await Promise.all(levelsOf(own).map(async (path) => {
    const [max, stat] = await Promise.all([text(groupFile(path, 'memory.max')), text(groupFile(path, 'memory.stat'))]);
    const limitBytes = numberIn(max, /^(\d+)\s*$/);
    const anon = numberIn(stat, /^anon (\d+)$/m);
    return limitBytes && anon !== null ? { path, limitBytes, fill: anon / limitBytes } : null;
  }));
  return levels.reduce((best, level) => (level && (!best || level.fill > best.fill) ? level : best), null);
}

async function readKills(text, scope) {
  const [all, own] = await Promise.all([text(groupFile(scope, 'memory.events')), text(groupFile(scope, 'memory.events.local'))]);
  const total = numberIn(all, /^oom_kill (\d+)$/m);
  return total === null ? null : { scope, total, local: numberIn(own, /^oom_kill (\d+)$/m) };
}

async function readProcs({ text, list }, scope) {
  const pids = ((await list('/proc')) || []).filter((n) => /^\d+$/.test(n));
  if (pids.length > LIMITS.MAX_PIDS) return null;
  const rows = await Promise.all(pids.map(async (pid) => {
    if (scope !== null && !isInGroup(groupPathOf(await text(`/proc/${pid}/cgroup`)), scope)) return null;
    const status = await text(`/proc/${pid}/status`);
    return status && parseProc(Number(pid), status, await text(`/proc/${pid}/stat`));
  }));
  const procs = rows.filter(Boolean);
  return procs.length ? procs : null;
}

function createLinuxReader({ os, fsp, now }) {
  let inFlight = 0;

  function openFiles() {
    const waiting = [];
    let closed = false;
    async function run(op) {
      if (inFlight < LIMITS.MAX_READS) inFlight += 1; else await new Promise((resolve) => { waiting.push(resolve); });
      try { return closed ? null : await op(); } catch { return null; } finally {
        const next = waiting.shift();
        if (next) next(); else inFlight -= 1;
      }
    }
    return {
      list: (dir) => run(() => fsp.readdir(dir)),
      text: async (file) => {
        const text = await run(() => fsp.readFile(file, 'utf8'));
        return text !== null && text.length <= LIMITS.READ_TEXT_MAX ? text : null;
      },
      close: () => { closed = true; },
    };
  }

  async function collect(files) {
    const own = groupPathOf(await files.text('/proc/self/cgroup'));
    const scope = own === null ? null : await findScope(files.text, own);
    const [kills, swap, procs] = await Promise.all([
      own === null ? null : readKills(files.text, scope ? scope.path : own),
      scope && files.text(groupFile(scope.path, 'memory.swap.current')),
      readProcs(files, scope && scope.path),
    ]);
    return {
      at: now(), limitBytes: scope ? scope.limitBytes : os.totalmem(), limitKind: scope ? 'group' : 'physical',
      pressure: scope && levelOfFill(scope.fill), fill: scope && scope.fill, kills,
      swapUsedBytes: numberIn(swap, /^(\d+)\s*$/), procs,
    };
  }

  return async function read() {
    const missed = () => ({ at: now(), limitBytes: os.totalmem(), limitKind: 'physical', pressure: null, fill: null, kills: null, swapUsedBytes: null, procs: null });
    if (inFlight) return missed();
    const files = openFiles();
    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(null), LIMITS.READ_TIMEOUT_MS); });
    if (timer.unref) timer.unref();
    try { return (await Promise.race([collect(files), deadline])) || missed(); } finally {
      clearTimeout(timer);
      files.close();
    }
  };
}

function createMemoryReader({ execFile, os, fsp, now = Date.now }) {
  if (os.platform() === 'darwin') return createDarwinReader({ execFile, os, now });
  if (os.platform() === 'linux') return createLinuxReader({ os, fsp, now });
  return null;
}

const percentOf = (fill) => `${Math.floor(fill * 100)} %`;
const killWords = ({ count }) => `the kernel OOM-killed ${count} ${count === 1 ? 'process' : 'processes'} in this memory group since the last sample`;

function wordsOf(note) {
  if (note.trigger === 'killed') return killWords(note.kill);
  if (note.trigger !== 'runaway' && note.limitKind === 'group') return `anonymous memory occupies ${percentOf(note.fill)} of this memory group's limit`;
  return TRIGGER_WORDS[note.trigger];
}

function killLines(note) {
  if (!note.kill) return [];
  const sentence = `${killWords(note.kill)}.`;
  return [
    ...(note.trigger === 'killed' ? [] : [sentence[0].toUpperCase() + sentence.slice(1)]),
    ...(note.kill.childOnly ? ["The kill was in a child group, not among this group's own processes."] : []),
  ];
}

function limitLine(note) {
  const size = sizeText(note.limitBytes);
  const swap = `Swap in use: ${note.swapUsedBytes === null ? 'unknown' : sizeText(note.swapUsedBytes)}.`;
  if (note.limitKind === 'group') {
    return `Memory group limit: ${size}. Anonymous memory: ${percentOf(note.fill)} of it; file cache and shared memory are not counted, so the real use is higher. ${swap}`;
  }
  if (note.platform === 'linux') return `Machine memory: ${size}. No memory limit was found for this node, so no fill level is read. ${swap}`;
  return `Physical memory: ${size}. ${swap} Pressure level: ${note.pressure || 'unknown'}.`;
}

function processLines(top) {
  if (top === null) return ['The process list could not be read.'];
  return [
    'Processes by resident size:',
    ...top.map((r) => `- ${r.label}: ${sizeText(r.rss)}${r.trend ? `, ${r.trend}` : ''}`),
    'Resident size counts shared memory, and the largest process is not necessarily the cause.',
  ];
}

function noteBody(note, nodeName) {
  const when = new Date(note.at).toISOString().slice(0, 16).replace('T', ' ');
  return [
    `Memory warning on ${nodeName}, ${when} UTC: ${wordsOf(note)}.`,
    ...killLines(note),
    limitLine(note),
    ...processLines(note.top),
    'Clodex took no action.',
  ].join('\n');
}

function ownUidOf(os) {
  try { return os.userInfo().uid; } catch { return process.getuid ? process.getuid() : null; }
}

function createHostMemoryWatch({ addNote, notifyOS, enabled, log, nodeName, execFile, os, fsp, setTimer, clearTimer }) {
  const read = createMemoryReader({ execFile, os, fsp });
  let state = createState({ ownUid: ownUidOf(os), platform: os.platform() });
  let described = false;
  let timer = null;
  let running = false;
  let reading = false;

  function publish(note) {
    const words = wordsOf(note);
    addNote({ from: HOST_NOTE_FROM, author: 'host', kind: 'memory', ask: false, body: noteBody(note, nodeName()) });
    log.warn('memory', `${words}; ${note.top ? `largest processes ${note.top.map((r) => sizeText(r.rss)).join(', ')}` : 'process list not read'}`);
    try { notifyOS({ title: 'Clodex', body: `Memory warning: ${words}. Details are in Requests.`, silent: false }); } catch (e) {
      log.warn('memory', `OS notification failed: ${(e && e.message) || e}`);
    }
  }

  function describe(sample) {
    if (described || os.platform() !== 'linux' || isMissed(sample)) return;
    described = true;
    log.info('memory', `memory watch: ${sample.limitKind === 'group' ? 'group limit' : 'no limit found: growth check and kill notice only'}`);
  }

  async function sampleOnce() {
    if (reading || !enabled()) return;
    reading = true;
    try {
      const sample = await read();
      if (!running || !enabled()) return;
      describe(sample);
      const next = detect(state, sample);
      const { early, escalated, kills, killNoted } = state;
      state = { ...next.state, early, escalated, kills, killNoted };
      for (const note of next.notes) {
        publish(note);
        if (note.trigger !== 'killed') state = { ...state, early: next.state.early, escalated: next.state.escalated };
        if (note.kill) state = { ...state, kills: next.state.kills, killNoted: next.state.killNoted };
      }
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
    described = false;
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
