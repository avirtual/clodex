'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const snapshotLib = require('./suite-snapshot');
const { customField, customName, cleanCustom, BOX_ARGS_FAILED } = require('./box-args');
const { dockerArchOf } = require('./suite-box');
const { shotsDirError, confineShots, fetchShots, shotsLine } = require('./suite-shots');
const { projectDirFor, defaultClodexHome } = require('./clodex-paths');

const POLL_WAIT_MS = 25000;
const POLL_SLACK_MS = 10000;
const RETRY_MS = 15000;
const COMMIT_TIMEOUT_MS = 120000;
const SLICE_BYTES = 256 * 1024;
const MAX_RESUMES = 8;
const DEFAULT_BUDGET_MS = 36 * 60 * 1000;
const DEFAULT_RUN_MS = 21 * 60 * 1000;
const BUILD_BUDGET_MS = 25 * 60 * 1000;
const SNAPSHOT_WAIT_MS = 2000;
const LOST_AFTER_MS = 150000;
const UNADVERTISED_MAX_TIMEOUT_MS = 36 * 60 * 1000;
const LANE_BUSY = 'lane busy';

function laneOpt(lane) {
  return lane && typeof lane.name === 'string' && Array.isArray(lane.argv) ? { name: lane.name, argv: [...lane.argv] } : null;
}

function laneOf(tr, name) {
  const lanes = tr && tr.lanes && typeof tr.lanes === 'object' ? tr.lanes : null;
  return lanes && typeof name === 'string' && Object.prototype.hasOwnProperty.call(lanes, name) ? lanes[name] : null;
}
const RUNNER_KEEP_MS = 24 * 60 * 60 * 1000;
const RECOVER_IDS_MAX = 20;
const RECOVERED_REASON = 'recovered after a host restart';
const IN_FLIGHT_REASON = 'host restarted while the job was in flight';
const HOST_HELD_REASON = 'a restart is waiting on this host, so no new suite run starts here';
const HOST_HELD_SKIP = 'host-hold';
const NOT_STARTED_STATES = new Set(['awaiting-pack', 'queued', 'build']);
const notStarted = (job) => NOT_STARTED_STATES.has(job.state) && !(job.state === 'build' && job.queueMs != null);
const OUTPUT_READ_MS = LOST_AFTER_MS;
const OUTPUT_UNREAD_NOTICE = "the runner's output could not be read; the verdict and counts are the runner's own record";
const CLAIM_TTL_MS = 60000;
const MOVE_CHECK_MS = 60000;
const MAX_MOVES = 2;
const MAX_REASKS = 2;
const SHOT_TRIES = 3;
const COMPARE_MAX_BYTES = 5 * 1024 ** 2;
const UNREACHABLE = new Set([0, 429, 502, 503, 504]);
const REFUSED = new Set([401, 403]);
const TIMED_OUT = /^timeout$|did not answer in time/;
const RETRY_TEXT = {
  'runner-restart': 'runner restarted',
  upload: 'upload failed',
  incomplete: 'runner could not complete the pack',
};

const KILLED_TAIL_LINES = 3;
const KILLED_LINE_MAX = 200;
const HUNG_RE = /^run-tests: TIMEOUT after .* in .+$/;
const flatLine = (l) => l.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, KILLED_LINE_MAX);
const LEDGER_FILES_MAX = 20;
const LEDGER_PATH_MAX = 300;

function ledgerPathBytes(s) {
  return Buffer.byteLength(JSON.stringify(s)) - 2;
}

function ledgerFiles(list) {
  const all = Array.isArray(list) ? list.map(String) : [];
  let cut = all.length > LEDGER_FILES_MAX;
  const files = all.slice(0, LEDGER_FILES_MAX).map((f) => {
    if (ledgerPathBytes(f) <= LEDGER_PATH_MAX) return f;
    cut = true;
    let out = '';
    for (const ch of f) {
      if (ledgerPathBytes(out + ch) > LEDGER_PATH_MAX) break;
      out += ch;
    }
    return out;
  });
  return cut ? { files, filesCut: true } : { files };
}

function killedTail(stdout, stderr) {
  const last = String(stdout || '').split('\n').map(flatLine).filter(Boolean).slice(-KILLED_TAIL_LINES);
  const hung = String(stderr || '').split('\n').filter((l) => HUNG_RE.test(l)).map(flatLine).pop();
  return `${last.length ? `; last output: ${last.join(' | ')}` : ''}${hung ? `; ${hung}` : ''}`;
}

const NO_SUMMARY_LAST_MAX = 160;

function noSummaryReason(res) {
  const lines = `${res.stdout}\n${res.stderr}`.split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines.length ? lines[lines.length - 1].slice(0, NO_SUMMARY_LAST_MAX) : '';
  return `no "TOTALS: <n> pass, <n> fail, <n> tests" line (exit ${res.status}); last: ${last}`;
}

const REPICKABLE = /^(?:runner unreachable|runner refused the (?:job|token)|runner has no box|no peer )/;
const RESTARTED = Symbol('runner-restart');
const RESTARTING_REFUSAL = 'runner refused the job: runner is restarting';
const ARCH_REFUSAL = 'runner refused the job for its architecture: ';

function restarted(r) {
  return !!(r && r.body && r.body.reason === 'runner-restart');
}

function lastTotals(text) {
  const re = /^TOTALS: (\d+) pass, (\d+) fail, (\d+) tests$/gm;
  let last = null;
  for (let m = re.exec(text); m; m = re.exec(text)) last = { pass: Number(m[1]), fail: Number(m[2]), tests: Number(m[3]) };
  return last;
}

function recordedTotals(rec) {
  if (!rec || (rec.outcome !== 'pass' && rec.outcome !== 'fail')) return null;
  const { pass, fail, tests } = rec;
  if (![pass, fail, tests].every((n) => Number.isInteger(n) && n >= 0) || pass + fail > tests) return null;
  return { outcome: rec.outcome, pass, fail, tests };
}

function boxDefOf(box) {
  if (!box || typeof box !== 'object' || typeof box.definitionHash !== 'string') return null;
  return { definitionHash: box.definitionHash, rev: box.rev, definition: box.definition };
}

function iso(ms) {
  return ms == null ? null : new Date(ms).toISOString();
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createSuiteClient({
  getPeerManager, ledgerFile = null, compareFile = null, log = () => {}, now = Date.now, sleep = defaultSleep,
  randomUUID = () => crypto.randomUUID(), snapshot = snapshotLib, pollWaitMs = POLL_WAIT_MS, retryMs = RETRY_MS,
  snapshotSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()), getSuiteDesk = () => null,
  platform = process.platform, arch = process.arch, hostHeld = null,
}) {
  const bootAt = now();

  function held() {
    try { return !!(hostHeld && hostHeld()); } catch { return false; }
  }

  function withheld(ctx) {
    return ctx.kind !== 'post-merge' && !ctx.started && held();
  }

  function heldOut(what, extra = {}) {
    return { ...extra, unknown: `${what}: ${HOST_HELD_REASON}`, hostHeld: true };
  }

  function connFor(peer, wire = 'push') {
    if (wire === 'pull') {
      const desk = getSuiteDesk();
      return desk ? desk.conn(peer) : null;
    }
    const pm = getPeerManager();
    return pm ? pm.get(peer) : null;
  }

  function appendLedger(rec) {
    if (!ledgerFile) return;
    try {
      fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
      fs.appendFileSync(ledgerFile, `${JSON.stringify(rec)}\n`);
    } catch (e) {
      log(`suite-client: ledger write failed: ${e.message}`);
    }
  }

  async function once(peer, fn, wire = 'push') {
    const conn = connFor(peer, wire);
    if (!conn) return { status: 0, body: null, error: `no peer ${peer}` };
    return fn(conn);
  }

  async function reachable(peer, wire = 'push', want = null) {
    const q = want && want.definitionHash
      ? `?definitionHash=${encodeURIComponent(want.definitionHash)}${Number.isInteger(want.rev) ? `&rev=${want.rev}` : ''}` : '';
    const r = await once(peer, (c) => c.suiteAsk('GET', `/api/suite/info${q}`), wire);
    if (r.body && r.body.ok) return { ok: true, info: r.body };
    if (REFUSED.has(r.status)) return { ok: false, why: `runner refused the token (status ${r.status})` };
    const why = r.error || (r.body && r.body.error) || `status ${r.status}`;
    return { ok: false, why, ...(r.status === 0 && TIMED_OUT.test(why) ? { timedOut: true } : {}) };
  }

  async function cancel(peer, jobId, wire = 'push') {
    const r = await once(peer, (c) => c.suiteAsk('DELETE', `/api/suite/jobs/${encodeURIComponent(jobId)}`), wire);
    return r.body && r.body.ok ? { ok: true } : { ok: false, error: r.error || (r.body && r.body.error) || `status ${r.status}` };
  }

  async function shot(peer, jobId, { i, offset, length }, wire = 'push') {
    const q = `i=${i}&offset=${offset}&length=${length}`;
    for (let n = 1; ; n += 1) {
      const r = await once(peer, (c) => c.suiteAsk('GET', `/api/suite/jobs/${encodeURIComponent(jobId)}/shots?${q}`), wire);
      if (!UNREACHABLE.has(r.status) || n >= SHOT_TRIES) return r;
      await sleep(retryMs);
    }
  }

  const runs = new Map();
  const chosenAt = new Map();

  function claim(where) {
    const id = randomUUID();
    runs.set(id, { where, at: now() });
    chosenAt.set(where, now());
    return id;
  }

  function lastChosen(where) {
    return chosenAt.has(where) ? chosenAt.get(where) : null;
  }

  function sentTo(where, info) {
    const q = (info && info.queue) || {};
    const seen = new Set([...(Array.isArray(q.queued) ? q.queued : []), ...(q.running != null ? [q.running] : [])]);
    const counted = info && Number.isInteger(info.pending);
    let n = 0;
    for (const [id, e] of runs) {
      if (!e.ctx) {
        if (now() - e.at > CLAIM_TTL_MS) runs.delete(id);
        else if (e.where === where) n += 1;
        continue;
      }
      const c = e.ctx;
      if (!c.ended && c.moving != null && c.moving === where) { n += 1; continue; }
      if (c.ended || c.where !== where || c.started || (counted && c.submitted) || seen.has(c.jobId)) continue;
      n += 1;
    }
    return n;
  }

  function stopOn({ team, runner, why }) {
    let stopped = 0;
    let left = 0;
    for (const { ctx: c } of runs.values()) {
      if (!c || c.ended || c.team !== team || c.where !== runner || c.stopWhy) continue;
      if (c.kind === 'post-merge') { left += 1; continue; }
      if (c.kind !== 'hand') continue;
      c.stopWhy = why;
      stopped += 1;
      if (c.submitted && c.jobId) Promise.resolve().then(() => cancel(c.peer, c.jobId, c.wire)).catch(() => {});
    }
    for (const [key, me] of shadows) {
      const [t, , kind] = JSON.parse(key);
      if (t !== team || kind !== 'verify' || me.name !== runner || me.superseded || me.remote) continue;
      me.superseded = true;
      stopped += 1;
      if (me.jobId) Promise.resolve().then(() => cancel(me.peer, me.jobId, me.wire)).catch(() => {});
    }
    return { stopped, left };
  }

  async function run(opts) {
    const {
      peer, tree, kind = 'hand', scope = 'full', team = null, ticket = null, seat = null,
      files = [], flags = {}, setup = null, env = {}, timeoutMs = null, budgetMs = DEFAULT_BUDGET_MS,
      onProgress = () => {}, onJob = () => {}, onSubmitted = () => {}, onDetach = () => {}, onState = () => {}, shouldStop = () => false,
      queueBudgetMs = null, runBudgetMs = null, box = false, shares = [], buildBudgetMs = BUILD_BUDGET_MS,
    } = opts;
    const fenced = () => kind !== 'post-merge' && held();
    if (fenced()) return heldOut('not started', { res: null, record: null });
    const ctx = {
      id: opts.runId || randomUUID(), peer, box: box === true || boxDefOf(box) != null, boxDef: boxDefOf(box), wire: opts.wire === 'pull' ? 'pull' : 'push', where: opts.name || peer, route: opts.route || null, override: opts.override || null,
      tree: typeof tree === 'string' && tree ? path.resolve(tree) : null, kind, scope: opts.named > 0 ? 'files' : scope, named: Number.isInteger(opts.named) && opts.named > 0 ? opts.named : null, team, ticket, seat,
      namedFiles: Number.isInteger(opts.named) && opts.named > 0 ? ledgerFiles(files) : null,
      jobId: null, attempt: 0, treeHash: null, sha: null, dirty: null, queuedAt: null, startedAt: null, env: null, started: false, uploadMs: null, fetchMs: null,
      t0: now(), budgetMs, queueBudgetMs, runBudgetMs, buildBudgetMs, buildSince: null, timeoutMs, onSubmitted, onDetach, onState,
      shouldStop: () => ctx.stopWhy != null || shouldStop(), stopWhy: null,
      signal: opts.signal && typeof opts.signal.addEventListener === 'function' ? opts.signal : null,
      failFast: typeof opts.repick === 'function', submitted: false, exclusive: opts.exclusive === true, exclusiveFrom: opts.exclusiveFrom === 'call' ? 'call' : null, shadow: opts.shadow === true, shots: opts.shots === true, arch: dockerArchOf(opts.arch),
      shares: box && Array.isArray(shares) ? shares.map(({ share, version }) => ({ share, version })) : [],
      lostAfterMs: typeof opts.reroute === 'function' || laneOpt(opts.lane) ? LOST_AFTER_MS : Infinity, cap: null, attempts: [], abandoned: null, ended: false, unanswered: new Set(),
      lane: laneOpt(opts.lane),
      pick: opts.pick && typeof opts.pick === 'object' ? opts.pick : null,
      requeue: typeof opts.requeue === 'function' && kind !== 'post-merge' ? opts.requeue : null, moveAt: null, moved: [], fallback: null, moving: null,
    };
    const onMove = typeof opts.onMove === 'function' ? opts.onMove : () => {};
    const goTo = (next) => {
      ctx.peer = next.peer;
      ctx.wire = next.wire === 'pull' ? 'pull' : 'push';
      ctx.where = next.name || next.peer;
    };
    runs.set(ctx.id, { ctx });
    let repick = typeof opts.repick === 'function' ? opts.repick : null;
    let reroute = typeof opts.reroute === 'function' ? opts.reroute : null;
    const progress = (line) => {
      log(line);
      try { onProgress(line); } catch {}
    };
    const stopHeld = (cause, extra = {}) => ({ ...conclude(ctx, { ...extra, unknown: `${cause}; not resubmitted: ${HOST_HELD_REASON}` }), hostHeld: true });
    let snap = opts.snap || null;
    if (!ctx.tree && !snap) return conclude(ctx, { unknown: 'no tree to measure' });
    if (!snap) {
      try {
        snap = await snapshot.snapshotTree(ctx.tree);
      } catch (e) {
        return conclude(ctx, { unknown: `snapshot failed: ${e.message}` });
      }
    }
    ctx.treeHash = snap.treeHash;
    ctx.sha = snap.head;
    ctx.dirty = snap.headTree ? snap.treeHash !== snap.headTree : null;
    try {
      const used = new Set();
      let full = false;
      for (let attempt = 1; ; attempt += 1) {
        const job = { attempt, full, files, flags, setup, env, onJob, progress };
        let out;
        try {
          out = await attemptJob(ctx, snap, job);
        } catch (e) {
          if (ctx.jobId) await cancel(ctx.peer, ctx.jobId, ctx.wire);
          out = { unknown: e.refused ? 'runner refused the token' : `client error: ${e.message}`, thrown: true };
        }
        if (ctx.stopWhy) return conclude(ctx, { unknown: ctx.stopWhy });
        if (out.held) return { ...conclude(ctx, { unknown: `runner ${ctx.where}: job not started; withdrawn: ${HOST_HELD_REASON}` }), hostHeld: true };
        const back = ctx.fallback && !ctx.submitted && out.unknown && !out.lost && !ctx.shouldStop() ? ctx.fallback : null;
        if ((out.move || back) && fenced()) return stopHeld(out.move ? `runner ${ctx.where}: job cancelled for a move` : `runner ${ctx.where}: ${out.unknown}`);
        if (out.move || back) {
          const next = out.move || back;
          const from = { peer: ctx.peer, wire: ctx.wire, name: ctx.where };
          ctx.moved.push({ from: ctx.where, to: next.name || next.peer, at: iso(now()), ...(Array.isArray(next.considered) ? { considered: next.considered } : {}) });
          if (back) ctx.requeue = null;
          ctx.fallback = back ? null : from;
          repick = null;
          goTo(next);
          Object.assign(ctx, { jobId: null, submitted: false, env: null, failFast: true, moveAt: null, moving: null });
          used.clear();
          full = false;
          progress(back ? `runner ${from.name}: ${out.unknown}; resubmitting to ${ctx.where}` : `runner ${from.name}: job still queued; moved to ${ctx.where}, which is idle`);
          try { onMove({ peer: ctx.peer, wire: ctx.wire, name: ctx.where, from: from.name }); } catch {}
          if (ctx.shouldStop()) return conclude(ctx, { unknown: 'cancelled by the caller before submit' });
          continue;
        }
        if (repick && !ctx.submitted && REPICKABLE.test(out.unknown || '')) {
          if (ctx.shouldStop()) return conclude(ctx, { unknown: 'cancelled by the caller before submit' });
          if (fenced()) return stopHeld(`runner ${ctx.where}: ${out.unknown}`);
          const pick = repick;
          repick = null;
          ctx.failFast = false;
          const next = await Promise.resolve().then(() => pick(ctx.where, ctx.id)).catch(() => null);
          if (String(out.unknown).startsWith(ARCH_REFUSAL) && next && next.peer === ctx.peer) return conclude(ctx, out);
          if (next && next.peer) {
            progress(`runner ${ctx.where}: ${out.unknown}; submitting to ${next.name || next.peer}`);
            ctx.peer = next.peer;
            ctx.wire = next.wire === 'pull' ? 'pull' : 'push';
            ctx.where = next.name || next.peer;
            ctx.t0 = now();
            try { (opts.onRepick || (() => {}))({ peer: ctx.peer, wire: ctx.wire, name: ctx.where }); } catch {}
            continue;
          }
        }
        if (out.lost && reroute && fenced()) return stopHeld('runner unreachable', { lost: true });
        if (out.lost) {
          const pick = reroute;
          repick = null;
          reroute = null;
          const next = pick ? await Promise.resolve().then(() => pick(ctx.where, ctx.id)).catch(() => null) : null;
          if (!next || !next.peer || (next.name || next.peer) === ctx.where) return conclude(ctx, { unknown: 'runner unreachable', lost: true });
          const old = { runner: ctx.where, peer: ctx.peer, wire: ctx.wire, jobId: ctx.jobId };
          const row = { runner: old.runner, jobId: old.jobId, outcome: 'lost' };
          ctx.attempts.push(row);
          ctx.abandoned = { peer: old.peer, wire: old.wire, jobId: old.jobId, asking: false };
          ctx.cap = ctx.t0 + ctx.budgetMs;
          ctx.peer = next.peer;
          ctx.wire = next.wire === 'pull' ? 'pull' : 'push';
          ctx.where = next.name || next.peer;
          Object.assign(ctx, { jobId: null, t0: now(), started: false, startedAt: null, buildSince: null, submitted: false, env: null });
          used.clear();
          full = false;
          progress(`runner ${old.runner}: no answer for ${LOST_AFTER_MS}ms; resubmitting to ${ctx.where}`);
          try { (opts.onReroute || (() => {}))({ peer: ctx.peer, wire: ctx.wire, name: ctx.where, from: old.runner }); } catch {}
          const c = await Promise.resolve().then(() => cancel(old.peer, old.jobId, old.wire)).catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));
          log(`suite-client: cancel of lost job ${old.jobId} on ${old.runner}: ${c && c.ok ? 'confirmed' : `not confirmed (${(c && c.error) || 'no answer'})`}`);
          if (ctx.shouldStop()) return conclude(ctx, { unknown: 'cancelled by the caller before submit' });
          continue;
        }
        if (out.thrown) return conclude(ctx, { unknown: out.unknown });
        if (out.retry && !ctx.lane && !used.has(out.retry) && now() < deadlineOf(ctx)) {
          if (fenced()) return stopHeld(RETRY_TEXT[out.retry], { job: out.job });
          used.add(out.retry);
          if (out.retry === 'incomplete') full = true;
          progress(`runner ${peer}: ${RETRY_TEXT[out.retry]}, resubmitting`);
          continue;
        }
        return conclude(ctx, out.retry ? { unknown: RETRY_TEXT[out.retry], job: out.job } : out);
      }
    } finally {
      try { snapshot.releaseSnapshot(snap); } catch (e) { log(`suite-client: snapshot release failed: ${e.message}`); }
    }
  }

  async function ask(ctx, fn, progress, attempts = Infinity, lostAfterMs = Infinity, stoppable = false) {
    let since = null;
    for (let n = 1; ; n += 1) {
      if (stoppable && ctx.shouldStop()) return { status: 0, body: null, stopped: true };
      if (stoppable && withheld(ctx)) return { status: 0, body: null, held: true };
      const sent = since == null && lostAfterMs !== Infinity ? now() : null;
      const r = await once(ctx.peer, fn, ctx.wire);
      if (ctx.wire === 'pull' && r.status === 503 && r.body == null) { try { ctx.onDetach(); } catch {} }
      if (REFUSED.has(r.status)) throw Object.assign(new Error('runner refused the token'), { refused: true });
      if (!UNREACHABLE.has(r.status) || (r.body && (r.body.code === 'box-unavailable' || r.body.error === LANE_BUSY))) return r;
      if (since == null) since = sent != null ? sent : now();
      const left = deadlineOf(ctx) - now();
      if (left <= 0 || n >= attempts) return { ...r, unreachable: true };
      const toLost = since + lostAfterMs - now();
      if (toLost <= 0) return { ...r, unreachable: true, lost: true };
      progress(`waiting for runner ${ctx.peer}`);
      await nap(Math.min(retryMs, left, toLost), stoppable ? ctx.signal : null);
    }
  }

  function nap(ms, signal) {
    if (!signal) return sleep(ms);
    if (signal.aborted) return Promise.resolve();
    let off = () => {};
    const woke = new Promise((resolve) => {
      signal.addEventListener('abort', resolve, { once: true });
      off = () => signal.removeEventListener('abort', resolve);
    });
    return Promise.race([sleep(ms), woke]).finally(off);
  }

  function deadlineOf(ctx) {
    const d = ctx.buildSince != null ? ctx.buildSince + ctx.buildBudgetMs : runDeadline(ctx);
    return ctx.cap != null ? Math.min(d, ctx.cap) : d;
  }

  function runDeadline(ctx) {
    let d = ctx.t0 + ctx.budgetMs;
    if (!ctx.started && ctx.queueBudgetMs != null) d = Math.min(d, ctx.t0 + ctx.queueBudgetMs);
    if (ctx.started && ctx.runBudgetMs != null) d = Math.min(d, ctx.startedAt + ctx.runBudgetMs);
    return d;
  }

  function budgetText(ctx) {
    if (ctx.buildSince != null) return `the box build did not finish within the ${ctx.buildBudgetMs}ms build budget (cancelled)`;
    if (ctx.cap != null && ctx.cap < runDeadline(ctx)) return `no result within the ${ctx.budgetMs}ms budget (cancelled)`;
    if (!ctx.started && ctx.queueBudgetMs != null && ctx.queueBudgetMs < ctx.budgetMs) {
      return `the job did not start within the ${ctx.queueBudgetMs}ms queue budget (cancelled)`;
    }
    if (ctx.started && ctx.runBudgetMs != null && ctx.startedAt + ctx.runBudgetMs < ctx.t0 + ctx.budgetMs) {
      return `no result within the ${ctx.runBudgetMs}ms run budget (cancelled)`;
    }
    return `no result within the ${ctx.budgetMs}ms budget (cancelled)`;
  }

  async function attemptJob(ctx, snap, { attempt, full, files, flags, setup, env, onJob, progress }) {
    const jobId = attempt === 1 ? ctx.id : `${ctx.id}-${attempt}`;
    ctx.jobId = jobId;
    ctx.withdrawn = false;
    ctx.attempt = attempt;
    ctx.uploadMs = null;
    ctx.fetchMs = null;
    try { onJob({ jobId, attempt }); } catch {}
    const jobPath = `/api/suite/jobs/${encodeURIComponent(jobId)}`;
    const info = await ask(ctx, (c) => c.suiteAsk('GET', '/api/suite/info'), progress, ctx.failFast || ctx.lane ? 1 : Infinity, Infinity, true);
    if (info.stopped) return { unknown: 'cancelled by the caller before submit' };
    if (info.held) return { held: true };
    if (restarted(info)) return { retry: 'runner-restart' };
    if (ctx.lane && (info.unreachable || !info.body || !info.body.ok)) {
      return { unknown: `runner ${ctx.where} is not attached or not reachable (${info.error || (info.body && info.body.error) || `status ${info.status}`}); a lane run does not wait for it`, refused: true };
    }
    if (info.unreachable || !info.body || !info.body.ok) return { unknown: `runner unreachable: ${info.error || (info.body && info.body.error) || `status ${info.status}`}` };
    const laneMaxMs = info.body.lanes && Number.isFinite(info.body.lanes.maxMs) ? info.body.lanes.maxMs : null;
    if (ctx.lane && laneMaxMs == null) return { unknown: `runner ${ctx.where} does not run lanes (its info advertises no lanes)`, refused: true };
    if (ctx.lane && ctx.timeoutMs > laneMaxMs) {
      return { unknown: `lane ${ctx.lane.name} runs ${ctx.timeoutMs / 60000} min and runner ${ctx.where} allows at most ${laneMaxMs / 60000} min`, refused: true };
    }
    const limits = info.body.limits || {};
    if (!ctx.lane && ctx.timeoutMs != null) {
      const advertised = Number.isFinite(limits.maxTimeoutMs);
      const runMaxMs = advertised ? limits.maxTimeoutMs : UNADVERTISED_MAX_TIMEOUT_MS;
      if (ctx.timeoutMs > runMaxMs) {
        return { unknown: `runner ${ctx.where} stops a run without a lane at ${runMaxMs / 60000} min${advertised ? '' : ' (its info advertises no maximum, so it is an older runner)'} and the team's runner run: is ${ctx.timeoutMs / 60000} min; the job was not sent — lower run: or update the runner` };
      }
    }
    const boxInfo = info.body.box || null;
    if (ctx.box && !ctx.boxDef && (!boxInfo || boxInfo.state !== 'ready')) {
      ctx.env = null;
      return { unknown: `runner has no box: ${(boxInfo && boxInfo.why) || 'not configured'}` };
    }
    const lacking = missingShare(info.body, ctx.shares);
    if (lacking) {
      ctx.env = null;
      return { unknown: `runner has no share ${lacking.share}@${lacking.version}` };
    }
    ctx.env = ctx.boxDef ? null : ctx.box ? boxInfo.env || null : info.body.env || null;
    const body = {
      id: jobId, attempt, repoKey: snap.repoKey, kind: ctx.kind, scope: ctx.scope,
      team: ctx.team, ticket: ctx.ticket, seat: ctx.seat,
      snap: snap.snap, treeHash: snap.treeHash, indexTree: snap.indexTree, sha: snap.head,
      branch: snap.branch, trunk: snap.trunk, refs: snap.refs, candidates: snap.candidates,
      files, flags, env: takenEnv(env, info.body.jobEnv), setup, timeoutMs: ctx.timeoutMs, full,
      ...(ctx.box ? { isolation: 'container' } : {}),
      ...(ctx.boxDef ? { box: ctx.boxDef } : {}),
      ...(ctx.shares.length ? { shares: ctx.shares } : {}),
      ...(ctx.exclusive ? { exclusive: true } : {}),
      ...(ctx.shadow ? { shadow: true } : {}),
      ...(ctx.arch ? { arch: ctx.arch } : {}),
      ...(ctx.shots ? { shots: true } : {}),
      ...(ctx.lane ? { lane: { name: ctx.lane.name, argv: [...ctx.lane.argv] } } : {}),
    };
    ctx.queuedAt = now();
    if (ctx.shouldStop()) return { unknown: 'cancelled by the caller before submit' };
    if (withheld(ctx)) return { held: true };
    const post = (c) => {
      ctx.unanswered.add(jobId);
      return c.suiteAsk('POST', '/api/suite/jobs', body);
    };
    const sub = await ask(ctx, post, progress, ctx.failFast ? 1 : Infinity);
    if (!sub.unreachable && !restarted(sub)) ctx.unanswered.delete(jobId);
    if (sub.body && sub.body.error === LANE_BUSY) return { unknown: `this team already has a long run on ${ctx.where}`, refused: true };
    if (sub.unreachable) return { unknown: 'runner unreachable' };
    if (restarted(sub)) return { retry: 'runner-restart' };
    if (sub.body && sub.body.code === 'runner-restarting') return { unknown: RESTARTING_REFUSAL };
    if (sub.body && sub.body.code === 'arch-mismatch') return { unknown: `${ARCH_REFUSAL}${sub.body.error || 'arch-mismatch'}` };
    if (sub.body && sub.body.error === 'bad timeoutMs' && ctx.timeoutMs != null) {
      return { unknown: `runner refused the job: bad timeoutMs — the job asked for ${ctx.timeoutMs}ms, the runner's ceiling is lower and its info route does not report it` };
    }
    if (!sub.body || !sub.body.ok) return { unknown: `runner refused the job: ${(sub.body && sub.body.error) || sub.error || `status ${sub.status}`}` };
    ctx.submitted = true;
    ctx.failFast = false;
    ctx.fallback = null;
    ctx.moveAt = now() + MOVE_CHECK_MS;
    markResubmitted(ctx);
    try { ctx.onSubmitted({ jobId, attempt }); } catch {}
    if (ctx.stopWhy) {
      await cancel(ctx.peer, jobId, ctx.wire);
      return { unknown: ctx.stopWhy };
    }
    if (sub.body.state === 'awaiting-pack') {
      const sent = await upload(ctx, snap, jobPath, sub.body.have || [], limits, progress);
      if (sent) {
        if (!sent.lost) await cancel(ctx.peer, jobId, ctx.wire);
        return sent;
      }
    }
    return waitDone(ctx, jobId, progress);
  }

  async function upload(ctx, snap, jobPath, have, limits, progress) {
    if (withheld(ctx)) return { held: true };
    const pack = await snapshot.buildPack(snap, { have, maxBytes: limits.packMaxBytes || Infinity });
    try {
      if (pack.over) return { unknown: `pack of ${pack.bytes} bytes exceeds the runner's ${limits.packMaxBytes} byte limit` };
      return await sendPack(ctx, jobPath, pack, limits, progress);
    } finally {
      fs.rmSync(pack.file, { force: true });
    }
  }

  async function sendPack(ctx, jobPath, pack, limits, progress) {
    const chunkMax = limits.chunkMax || 4 * 1024 * 1024;
    const buf = Buffer.alloc(Math.min(chunkMax, Math.max(pack.bytes, 1)));
    const fd = fs.openSync(pack.file, 'r');
    const sentAt = now();
    try {
      let offset = 0;
      let resumes = 0;
      while (offset < pack.bytes) {
        if (withheld(ctx)) return { held: true };
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, pack.bytes - offset), offset);
        const chunk = Buffer.from(buf.subarray(0, n));
        const headers = { 'Content-Range': `bytes ${offset}-${offset + chunk.length - 1}/*` };
        const r = await ask(ctx, (c) => c.suitePut(`${jobPath}/pack`, chunk, headers), progress, Infinity, ctx.lostAfterMs);
        if (r.lost) return { lost: true };
        if (r.unreachable) return { unknown: 'runner unreachable' };
        if (r.body && r.body.ok) { offset = r.body.size; continue; }
        if (r.status === 409 && r.body && Number.isInteger(r.body.have) && r.body.have <= pack.bytes && resumes < MAX_RESUMES) {
          resumes += 1;
          offset = r.body.have;
          continue;
        }
        if (r.status === 404) return { retry: 'runner-restart' };
        return { retry: 'upload' };
      }
    } finally {
      fs.closeSync(fd);
    }
    const { bytes, sha256 } = pack;
    const done = await ask(ctx, (c) => c.suiteAsk('POST', `${jobPath}/commit`, { bytes, sha256 }, COMMIT_TIMEOUT_MS), progress, Infinity, ctx.lostAfterMs);
    if (done.lost) return { lost: true };
    if (done.unreachable) return { unknown: 'runner unreachable' };
    const acked = (done.body && done.body.ok) || (done.status === 409 && done.body && !done.body.incomplete && done.body.state && done.body.state !== 'awaiting-pack');
    if (acked) {
      ctx.uploadMs = now() - sentAt;
      return null;
    }
    if (done.status === 409 && done.body && done.body.incomplete) return { retry: 'incomplete' };
    if (done.status === 404) return { retry: 'runner-restart' };
    return { retry: 'upload' };
  }

  async function readOutput(ctx, jobId, stream, progress, readBy) {
    let text = '';
    let offset = 0;
    for (;;) {
      const q = `stream=${stream}&offset=${offset}&length=${SLICE_BYTES}`;
      const r = await ask(ctx, (c) => c.suiteAsk('GET', `/api/suite/jobs/${encodeURIComponent(jobId)}/output?${q}`), progress, Infinity, Math.max(0, Math.min(ctx.lostAfterMs, readBy - now())));
      if (restarted(r)) return RESTARTED;
      if (r.unreachable || !r.body || !r.body.ok) return null;
      text += r.body.text;
      offset = r.body.offset + Buffer.byteLength(r.body.text);
      if (offset >= r.body.total || !r.body.text) return text;
    }
  }

  async function budgetTail(ctx, jobId) {
    try {
      const stdout = await readOutput(ctx, jobId, 'stdout', () => {}, now() + OUTPUT_READ_MS);
      return typeof stdout === 'string' ? killedTail(stdout, '') : '';
    } catch {
      return '';
    }
  }

  function markStarted(ctx, job) {
    if (ctx.started) return;
    ctx.started = true;
    ctx.startedAt = job.state === 'done' && job.queueMs != null ? ctx.queuedAt + job.queueMs : now();
    writeStartRow(ctx);
  }

  function markResubmitted(ctx) {
    if (ctx.ledgerJobId != null && ctx.ledgerJobId !== ctx.jobId) writeStartRow(ctx);
  }

  function writeStartRow(ctx) {
    ctx.ledgerJobId = ctx.jobId;
    appendLedger({
      id: ctx.id, phase: 'start', where: ctx.where, runner: ctx.peer, wire: ctx.wire, jobId: ctx.jobId, attempt: ctx.attempt,
      kind: ctx.kind, scope: ctx.scope, ...(ctx.named ? { named: ctx.named } : {}), ...(ctx.namedFiles || {}), team: ctx.team, ticket: ctx.ticket, seat: ctx.seat,
      tree: ctx.tree, sha: ctx.sha, treeHash: ctx.treeHash, dirty: ctx.dirty, pid: null, route: ctx.route, override: ctx.override,
      queuedAt: iso(ctx.queuedAt), startedAt: iso(ctx.startedAt), env: ctx.env,
      ...(ctx.pick ? { pick: ctx.pick } : {}),
      ...(ctx.moved.length ? { moved: ctx.moved.map((m) => ({ ...m })) } : {}),
    });
  }

  async function discard(ctx, stale, peer, wire, waitingOn) {
    log(`suite-client: discarded a result for job ${stale.id} while waiting on ${waitingOn}`);
    const row = ctx.attempts.find((a) => a.jobId === stale.id);
    if (row && !ctx.ended && stale.state === 'done' && stale.reason == null) row.outcome = stale.exit && stale.exit.code === 0 ? 'late-pass' : 'late-fail';
    await cancel(peer, stale.id, wire);
  }

  function askAbandoned(ctx, waitingOn) {
    const a = ctx.abandoned;
    if (!a || a.asking) return;
    a.asking = true;
    Promise.resolve()
      .then(() => once(a.peer, (c) => c.suiteAsk('GET', `/api/suite/jobs?ids=${encodeURIComponent(a.jobId)}&wait=0`, null, POLL_SLACK_MS), a.wire))
      .then((r) => {
        a.asking = false;
        if (ctx.abandoned !== a || ctx.ended || !r || !r.body || !r.body.ok) return null;
        ctx.abandoned = null;
        const job = (Array.isArray(r.body.jobs) ? r.body.jobs : []).find((j) => j && j.id === a.jobId);
        return job && job.state !== 'gone' ? discard(ctx, job, a.peer, a.wire, waitingOn) : null;
      })
      .catch((e) => {
        a.asking = false;
        log(`suite-client: asking for abandoned job ${a.jobId} failed: ${e && e.message ? e.message : e}`);
      });
  }

  async function waitDone(ctx, jobId, progress) {
    let last = null;
    let reasks = 0;
    for (;;) {
      const left = deadlineOf(ctx) - now();
      if (left <= 0) {
        const text = budgetText(ctx);
        const tail = ctx.started && ctx.buildSince == null ? await budgetTail(ctx, jobId) : '';
        await cancel(ctx.peer, jobId, ctx.wire);
        return { unknown: `${text}${tail}`, outcome: 'timeout' };
      }
      const toMove = ctx.requeue && ctx.moveAt != null && !ctx.started && ctx.moved.length < MAX_MOVES ? ctx.moveAt - now() : Infinity;
      const wait = Math.min(pollWaitMs, left, toMove > 0 ? toMove : Infinity);
      askAbandoned(ctx, jobId);
      const r = await ask(ctx, (c) => c.suiteAsk('GET', `/api/suite/jobs?ids=${encodeURIComponent(jobId)}&wait=${wait}`, null, wait + POLL_SLACK_MS), progress, Infinity, ctx.lostAfterMs);
      if (ctx.stopWhy) return { unknown: ctx.stopWhy };
      if (ctx.withdrawn && (r.lost || r.unreachable || !r.body || !r.body.ok)) return { held: true };
      if (r.lost) return { lost: true };
      if (r.unreachable) {
        await cancel(ctx.peer, jobId, ctx.wire);
        return { unknown: 'runner unreachable' };
      }
      if (restarted(r)) {
        if (reasks >= MAX_REASKS) return { retry: 'runner-restart' };
        reasks += 1;
        continue;
      }
      if (!r.body || !r.body.ok) {
        await cancel(ctx.peer, jobId, ctx.wire);
        return { retry: 'runner-restart' };
      }
      const jobs = Array.isArray(r.body.jobs) ? r.body.jobs : [];
      for (const stale of jobs.filter((j) => j && j.id !== jobId)) await discard(ctx, stale, ctx.peer, ctx.wire, jobId);
      const job = jobs.find((j) => j && j.id === jobId);
      if (ctx.withdrawn && (!job || job.state === 'gone' || notStarted(job) || (job.state === 'done' && job.reason === 'cancelled'))) return { held: true };
      if (job && !ctx.withdrawn && notStarted(job) && withheld(ctx)) {
        const c = await Promise.resolve().then(() => cancel(ctx.peer, jobId, ctx.wire)).catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));
        if (c && c.ok) {
          ctx.withdrawn = true;
          continue;
        }
        log(`suite-client: job ${jobId} on ${ctx.where} was not withdrawn for the restart: the cancel was not confirmed (${(c && c.error) || 'no answer'})`);
      }
      if (!job || job.state === 'gone') return { retry: 'runner-restart' };
      if (job.treeHash !== ctx.treeHash) return { unknown: `runner answered for tree ${String(job.treeHash).slice(0, 8)}, not ${ctx.treeHash.slice(0, 8)}` };
      if (job.env) ctx.env = job.env;
      if (job.state === 'build' && ctx.buildSince == null) ctx.buildSince = now();
      if (job.state !== 'build' && ctx.buildSince != null) {
        ctx.buildSince = null;
        ctx.t0 = now();
      }
      if (job.state !== last) {
        last = job.state;
        try { ctx.onState(job.state); } catch {}
        progress(`runner ${ctx.peer}: job ${job.state}${job.position ? ` (#${job.position} in queue)` : ''}`);
      }
      if ((job.state === 'setup' || job.state === 'running') && !ctx.withdrawn) markStarted(ctx, job);
      if (job.state === 'queued') {
        const move = await moveCheck(ctx, jobId);
        if (move) return move;
      }
      if (job.state !== 'done') continue;
      if (job.reason === 'runner-restart') return { retry: 'runner-restart', job };
      if (job.queueMs != null) markStarted(ctx, job);
      const readAt = now();
      const readBy = readAt + OUTPUT_READ_MS;
      const stdout = await readOutput(ctx, jobId, 'stdout', progress, readBy);
      const stderr = stdout === RESTARTED || stdout == null ? stdout : await readOutput(ctx, jobId, 'stderr', progress, readBy);
      ctx.fetchMs = now() - readAt;
      if (stdout === RESTARTED || stderr === RESTARTED) {
        if (reasks >= MAX_REASKS) return { retry: 'runner-restart', job };
        reasks += 1;
        continue;
      }
      if (stdout == null || stderr == null) {
        const recorded = recordedTotals(job.record);
        if (!recorded) return { unknown: 'runner output unavailable', job };
        progress(`runner ${ctx.peer}: ${OUTPUT_UNREAD_NOTICE}`);
        return { job, stdout: '', stderr: '', output: 'unavailable', recorded, ...doneVerdict(ctx, job, '') };
      }
      return { job, stdout, stderr, ...doneVerdict(ctx, job, stderr) };
    }
  }

  function heading(ctx, where) {
    for (const e of runs.values()) {
      const c = e.ctx;
      if (!c) {
        if (e.where === where && now() - e.at <= CLAIM_TTL_MS) return true;
        continue;
      }
      if (c === ctx || c.ended) continue;
      if (c.moving === where || (c.where === where && !c.submitted)) return true;
    }
    return false;
  }

  async function moveCheck(ctx, jobId) {
    if (!ctx.requeue || ctx.moved.length >= MAX_MOVES || ctx.moveAt == null || now() < ctx.moveAt || now() >= deadlineOf(ctx) || held()) return null;
    ctx.moveAt = now() + MOVE_CHECK_MS;
    const ask = ctx.requeue;
    const next = await Promise.resolve().then(() => ask(ctx.where, ctx.id)).catch(() => null);
    if (!next || !next.peer || (next.name || next.peer) === ctx.where || ctx.shouldStop()) return null;
    if (heading(ctx, next.name || next.peer)) return null;
    ctx.moving = next.name || next.peer;
    const stay = () => { ctx.moving = null; return null; };
    const r = await once(ctx.peer, (c) => c.suiteAsk('GET', `/api/suite/jobs?ids=${encodeURIComponent(jobId)}&wait=0`, null, POLL_SLACK_MS), ctx.wire).catch(() => null);
    const jobs = r && r.body && r.body.ok && Array.isArray(r.body.jobs) ? r.body.jobs : [];
    const job = jobs.find((j) => j && j.id === jobId);
    if (!job || job.state !== 'queued' || ctx.shouldStop()) return stay();
    const c = await Promise.resolve().then(() => cancel(ctx.peer, jobId, ctx.wire)).catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));
    if (c && c.ok) return { move: next };
    log(`suite-client: job ${jobId} stays on ${ctx.where}: the cancel before a move to ${next.name || next.peer} was not confirmed (${(c && c.error) || 'no answer'})`);
    return stay();
  }

  function doneVerdict(ctx, job, stderr) {
    const built = ctx.boxDef && job.reason === 'box-failed' ? /^suite-runner: box build: (.+)$/m.exec(String(stderr)) : null;
    if (built) return { unknown: `box build on runner: ${built[1]}`, quoted: true };
    const ran = job.env && job.env.isolation != null ? String(job.env.isolation) : null;
    if ((ran === 'container') !== ctx.box) {
      return { unknown: `box mismatch: asked ${ctx.box ? 'container' : 'native'}, runner ran ${ran == null ? 'unstamped' : ran}` };
    }
    const stamped = job.env && job.env.box ? job.env.box : {};
    if (ctx.boxDef && stamped.definitionHash !== ctx.boxDef.definitionHash) {
      return { unknown: `box mismatch: asked box ${ctx.boxDef.definitionHash.slice(0, 12)}, runner ran image ${String(stamped.imageId || 'unstamped').replace(/^sha256:/, '').slice(0, 12)}` };
    }
    const said = job.env && job.env.arch != null ? String(job.env.arch) : null;
    if (ctx.arch && dockerArchOf(said) !== ctx.arch) {
      return { unknown: `arch mismatch: asked ${ctx.arch}, runner ran ${dockerArchOf(said) || said || 'unstamped'}` };
    }
    if (job.reason == null) return {};
    if (job.reason === 'box-args-failed') return { unknown: `${BOX_ARGS_FAILED} (${customName(cleanCustom(stamped.custom)) || 'unstamped'})` };
    if (job.reason === 'timeout') return { unknown: `the suite did not finish within ${ctx.timeoutMs || DEFAULT_RUN_MS}ms (killed)`, outcome: 'timeout' };
    if (job.reason === 'tree-mismatch') {
      const m = /\(([0-9a-f]{8})[0-9a-f]* != ([0-9a-f]{8})/.exec(stderr);
      return { unknown: `tree mismatch on runner${m ? ` (${m[1]} ≠ ${m[2]})` : ''}` };
    }
    return { unknown: `${job.reason} on runner` };
  }

  function conclude(ctx, given) {
    const out = ctx.stopWhy ? { unknown: ctx.stopWhy } : given;
    runs.delete(ctx.id);
    const job = out.job || null;
    const unread = out.output === 'unavailable' && out.recorded ? out.recorded : null;
    const res = out.stdout != null ? {
      status: job.exit ? job.exit.code : null, signal: job.exit ? job.exit.signal : null,
      stdout: out.stdout, stderr: out.stderr, treeHash: ctx.treeHash, jobId: ctx.jobId, attempt: ctx.attempt,
      reason: job.reason, truncated: !!(job.out && job.out.truncated),
      ...(unread ? { output: 'unavailable', notice: OUTPUT_UNREAD_NOTICE } : {}),
      ...(ctx.shots ? { shots: job.shots == null ? null : job.shots } : {}),
    } : null;
    const unknown = out.unknown ? `${out.unknown}${res && !out.quoted ? killedTail(res.stdout, res.stderr) : ''}` : null;
    const totals = res && !unknown ? unread || lastTotals(res.stdout) : null;
    const outcome = out.outcome || (unknown ? 'unknown' : unread ? unread.outcome : !totals ? 'no-summary' : res.status === 0 ? 'pass' : 'fail');
    const reason = unknown || (outcome === 'no-summary' && res ? noSummaryReason(res) : null);
    const endedAt = now();
    const record = {
      id: ctx.id, phase: 'end', where: ctx.where, runner: ctx.peer, wire: ctx.wire, jobId: ctx.jobId, attempt: ctx.attempt,
      kind: ctx.kind, scope: ctx.scope, ...(ctx.named ? { named: ctx.named } : {}), team: ctx.team, ticket: ctx.ticket, seat: ctx.seat,
      tree: ctx.tree, sha: ctx.sha, treeHash: ctx.treeHash, queuedAt: iso(ctx.queuedAt), route: ctx.route, override: ctx.override,
      outcome, reason, pass: totals ? totals.pass : null, fail: totals ? totals.fail : null, tests: totals ? totals.tests : null,
      ...(unread && !unknown ? { output: 'unavailable' } : {}),
      endedAt: iso(endedAt), durationMs: ctx.startedAt != null ? endedAt - ctx.startedAt : null,
      queueMs: job ? job.queueMs : null, setupMs: job ? job.setupMs : null, runMs: job ? job.runMs : null,
      uploadMs: ctx.uploadMs, fetchMs: ctx.fetchMs, packWaitMs: job && Number.isInteger(job.packWaitMs) ? job.packWaitMs : null,
      env: ctx.env,
      ...(ctx.exclusive && job ? { exclusive: EXCLUSIVE_ANSWERS.includes(job.exclusive) ? job.exclusive : 'unsupported' } : {}),
      ...(ctx.exclusive && job && job.exclusive === 'ignored' && Object.hasOwn(IGNORED_NOTES, job.exclusiveReason) ? { exclusiveReason: job.exclusiveReason } : {}),
      ...(ctx.exclusiveFrom ? { exclusiveRequested: ctx.exclusive, exclusiveFrom: ctx.exclusiveFrom } : {}),
      ...(ctx.lane ? { lane: ctx.lane.name } : {}),
      ...(ctx.pick ? { pick: ctx.pick } : {}),
      ...(ctx.moved.length ? { moved: ctx.moved.map((m) => ({ ...m })) } : {}),
    };
    ctx.ended = true;
    const attempts = ctx.attempts.length
      ? [...ctx.attempts.map((a) => ({ ...a })), { runner: ctx.where, jobId: ctx.jobId, outcome: out.lost ? 'lost' : outcome }] : null;
    if (attempts) record.attempts = attempts;
    appendLedger(record);
    return { res, unknown, record, ...(out.refused && unknown ? { refused: true } : {}), ...(unknown && ctx.unanswered.size ? { submitMayHaveLanded: true } : {}), ...(attempts ? { attempts, rerouted: { from: attempts[0].runner, to: ctx.where } } : {}) };
  }

  const shadows = new Map();

  function appendCompare(rec) {
    if (!compareFile) return;
    try {
      fs.mkdirSync(path.dirname(compareFile), { recursive: true });
      const line = `${JSON.stringify(rec)}\n`;
      let size = 0;
      try { size = fs.statSync(compareFile).size; } catch {}
      if (size > 0 && size + Buffer.byteLength(line) > COMPARE_MAX_BYTES) fs.renameSync(compareFile, `${compareFile}.1`);
      fs.appendFileSync(compareFile, line);
    } catch (e) {
      log(`suite-client: comparison write failed: ${e.message}`);
    }
  }

  function readCompare() {
    if (!compareFile) return '';
    return [`${compareFile}.1`, compareFile].map((p) => {
      try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
    }).join('\n');
  }

  async function shadow(opts) {
    if (held()) {
      shadowSkip({ team: opts.team, kind: opts.kind, ticket: opts.ticket, runner: opts.name || opts.peer, skipped: HOST_HELD_SKIP, wire: opts.wire });
      log(`suite-client: ${opts.kind} shadow run for ticket ${opts.ticket} skipped: ${HOST_HELD_REASON}`);
      return null;
    }
    const taking = Promise.resolve().then(() => snapshot.snapshotTree(path.resolve(opts.tree)));
    const LATE = {};
    const snap = await Promise.race([taking, snapshotSleep(SNAPSHOT_WAIT_MS).then(() => LATE)]);
    if (snap === LATE) {
      log(`suite-client: the shadow snapshot of ${opts.tree} took over ${SNAPSHOT_WAIT_MS}ms; ${opts.kind} shadow run for ticket ${opts.ticket} dropped`);
      taking.then((late) => {
        try { snapshot.releaseSnapshot(late); } catch (e) { log(`suite-client: snapshot release failed: ${e.message}`); }
      }, () => {});
      return null;
    }
    const key = JSON.stringify([opts.team, opts.ticket, opts.kind]);
    const me = { treeHash: snap.treeHash, peer: opts.peer, name: opts.name || opts.peer, wire: opts.wire === 'pull' ? 'pull' : 'push', jobId: null, superseded: false, cancelled: false, local: null, remote: null, settled: false, submitted: null, sawDetach: false, detached: false };
    const prev = shadows.get(key);
    if (prev && prev.treeHash !== me.treeHash) {
      prev.superseded = true;
      if (prev.jobId && !prev.remote) Promise.resolve().then(() => cancel(prev.peer, prev.jobId, prev.wire)).catch(() => {});
    }
    shadows.set(key, me);
    const settle = () => {
      if (!me.local || !me.remote || me.settled) return;
      me.settled = true;
      if (shadows.get(key) === me) shadows.delete(key);
      if (me.superseded) {
        log(`suite-client: discarded the shadow result of superseded job ${me.jobId}`);
        return;
      }
      if (me.remote.hostHeld) {
        shadowSkip({ team: opts.team, kind: opts.kind, ticket: opts.ticket, runner: me.name, skipped: HOST_HELD_SKIP, wire: me.wire });
        log(`suite-client: ${opts.kind} shadow run for ticket ${opts.ticket} dropped: ${HOST_HELD_REASON}`);
        return;
      }
      if (me.detached) {
        appendCompare({
          at: iso(now()), team: opts.team, kind: opts.kind, ticket: opts.ticket, wire: 'pull', runner: me.peer,
          skipped: 'detached', ...NO_AGREEMENT, midJob: true, jobId: me.submitted,
        });
        return;
      }
      const remote = remoteHalf(me.remote);
      const rec = me.remote.record || {};
      const e = rec.env || {};
      const notSent = remote.outcome === 'unknown' && NOT_SENT.test(remote.reason || '');
      const otherArch = remote.outcome === 'unknown' && ARCH_MISMATCH.test(remote.reason || '');
      appendCompare({
        at: iso(now()), team: opts.team, kind: opts.kind, ticket: opts.ticket, treeHash: snap.treeHash, sha: snap.head || null,
        envKey: e.envKey || null, wire: me.wire,
        localEnv: { os: platform, arch },
        remoteEnv: { os: e.platform || null, arch: e.arch || null, isolation: e.isolation || null, imageId: (e.box && e.box.imageId) || null, definitionHash: (e.box && e.box.definitionHash) || null, ...(e.box && Array.isArray(e.box.shares) ? { shares: e.box.shares } : {}), ...customField(e.box && e.box.custom) },
        local: me.local, remote,
        ...(notSent ? { skipped: 'not-sent', ...NO_AGREEMENT } : otherArch ? { skipped: 'arch-mismatch', ...NO_AGREEMENT } : agreement(me.local, remote)),
        ...(!notSent && !otherArch && namesUnknown(me.local, remote) ? { names: 'unknown' } : {}),
        ...(opts.pool ? { runner: me.name } : {}),
        ...(me.remote.attempts ? { attempts: me.remote.attempts } : {}),
      });
    };
    const moved = (next) => { me.peer = next.peer; me.wire = next.wire; me.name = next.name; };
    Promise.resolve()
      .then(() => run({ ...opts, snap, scope: 'full', shadow: true, shouldStop: () => me.cancelled, onJob: ({ jobId }) => { me.jobId = jobId; me.sawDetach = false; }, onSubmitted: ({ jobId }) => { me.submitted = jobId; }, onDetach: () => { me.sawDetach = true; }, onRepick: moved, onReroute: (next) => { moved(next); me.jobId = null; }, onMove: (next) => { moved(next); me.jobId = null; } }))
      .catch((e) => ({ unknown: `client error: ${e.message}`, res: null, record: null }))
      .then((out) => {
        me.remote = out;
        if (out.unknown && me.sawDetach) me.detached = true;
        settle();
      });
    return {
      treeHash: snap.treeHash,
      sha: snap.head || null,
      local(half) {
        me.local = half;
        settle();
      },
      cancel() {
        if (me.cancelled) return;
        me.cancelled = true;
        me.superseded = true;
        me.settled = true;
        if (shadows.get(key) === me) shadows.delete(key);
        if (me.jobId && !me.remote) Promise.resolve().then(() => cancel(me.peer, me.jobId, me.wire)).catch(() => {});
      },
    };
  }

  function shadowSkip({ team, kind, ticket, runner, skipped, wire = 'pull' }) {
    appendCompare({ at: iso(now()), team, kind, ticket, wire: wire === 'push' ? 'push' : 'pull', runner, skipped, ...NO_AGREEMENT });
  }

  function decided({ team, kind, ticket, wire = 'push', box = null, local = null, decidedBy, held = false, bypass = false, fallback = null, fallbackCode = null, runner = null }) {
    const rec = (box && box.record) || null;
    const e = (rec && rec.env) || {};
    appendCompare({
      at: iso(now()), team, kind, ticket, treeHash: rec ? rec.treeHash : null, sha: rec ? rec.sha : null,
      envKey: e.envKey || null, wire: wire === 'pull' ? 'pull' : 'push',
      localEnv: local ? { os: platform, arch } : null,
      remoteEnv: rec ? { os: e.platform || null, arch: e.arch || null, isolation: e.isolation || null, imageId: (e.box && e.box.imageId) || null, definitionHash: (e.box && e.box.definitionHash) || null, ...(e.box && Array.isArray(e.box.shares) ? { shares: e.box.shares } : {}), ...customField(e.box && e.box.custom) } : null,
      local, remote: box ? remoteHalf(box) : null, ...NO_AGREEMENT, decidedBy, ...(held ? { held: true } : {}), ...(bypass ? { bypass: true } : {}), fallback, ...(fallbackCode ? { fallbackCode } : {}), ...(runner ? { runner } : {}), ...(box && box.attempts ? { attempts: box.attempts } : {}),
    });
  }

  function tally({ team, envKey = null, definitionHash = null }) {
    const text = readCompare();
    const recs = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r && r.team === team && r.decidedBy == null && !r.held) recs.push(r);
      } catch {}
    }
    const ofDef = (r) => !!(r.remoteEnv && r.remoteEnv.definitionHash === definitionHash);
    const latest = [...recs].reverse().find((r) => (definitionHash ? ofDef(r) : r.envKey));
    const key = definitionHash ? (latest && latest.envKey) || null : envKey || (latest ? latest.envKey : null);
    const counted = definitionHash ? ofDef : (r) => !!key && r.envKey === key;
    const newest = [...recs].reverse().find(counted);
    const platforms = newest && newest.localEnv && newest.remoteEnv ? { local: newest.localEnv, remote: newest.remoteEnv } : null;
    const out = { envKey: key, agree: 0, disagree: 0, outcomeAgreed: 0, sameCounts: 0, skipped: 0, oneSided: [], platforms };
    if (!newest) return out;
    const counts = new Map();
    const bump = (side, name) => {
      const k = `${side}\0${name}`;
      const c = counts.get(k) || { side, name, count: 0 };
      c.count += 1;
      counts.set(k, c);
    };
    for (const r of recs) {
      if (!counted(r)) continue;
      if (r.skipped) { if (r.skipped !== 'arch-mismatch') out.skipped += 1; continue; }
      const measured = !!(r.local && r.remote && MEASURED.has(r.local.outcome) && MEASURED.has(r.remote.outcome));
      if (r.agree === true || (measured && r.names !== 'unknown' && !namesUnknown(r.local, r.remote) && halvesAgree(r.local, r.remote))) out.agree += 1; else out.disagree += 1;
      const split = 'outcomeAgree' in r ? r : agreement(r.local, r.remote);
      if (split.outcomeAgree === true) out.outcomeAgreed += 1;
      if (split.countsAgree === true) out.sameCounts += 1;
      if (!measured || r.names === 'unknown') continue;
      const mine = failingKeys(r.local.failing);
      const theirs = failingKeys(r.remote.failing);
      for (const n of mine) if (!theirs.has(n)) bump('local', n);
      for (const n of theirs) if (!mine.has(n)) bump('remote', n);
    }
    out.oneSided = [...counts.values()].sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.side < b.side ? -1 : 1));
    return out;
  }

  function decideTally({ team }) {
    const text = readCompare();
    const out = { box: 0, home: 0, held: 0, bypassed: 0, fallbacks: [], holds: [], runners: [] };
    const bump = (list, r) => {
      const reason = String(r.fallback || 'unknown');
      const seen = list.find((f) => f.reason === reason);
      if (seen) seen.count += 1; else list.push({ reason, count: 1 });
    };
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (!r || r.team !== team) continue;
      if (r.held) { out.held += 1; bump(out.holds, r); continue; }
      if (r.bypass) { out.bypassed += 1; continue; }
      if (r.decidedBy == null) continue;
      if (r.runner) {
        const name = String(r.runner);
        let row = out.runners.find((x) => x.runner === name);
        if (!row) { row = { runner: name, box: 0, home: 0 }; out.runners.push(row); }
        row[r.decidedBy === 'box' ? 'box' : 'home'] += 1;
      }
      if (r.decidedBy === 'box') { out.box += 1; continue; }
      out.home += 1;
      bump(out.fallbacks, r);
    }
    const order = (a, b) => b.count - a.count || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0);
    out.fallbacks.sort(order);
    out.holds.sort(order);
    return out;
  }

  function outboundRuns() {
    const out = [];
    for (const { ctx: c } of runs.values()) {
      if (!c || c.ended || c.withdrawn) continue;
      out.push({ id: c.id, team: c.team, ticket: c.ticket, kind: c.kind, runner: c.where });
    }
    return out;
  }

  async function recoverRuns(rows) {
    const { runner, wire } = rows[0];
    const ids = rows.map((row) => encodeURIComponent(row.jobId)).join(',');
    const r = await Promise.resolve()
      .then(() => once(runner, (c) => c.suiteAsk('GET', `/api/suite/jobs?ids=${ids}&wait=0`, null, LOST_AFTER_MS), wire))
      .catch((e) => ({ status: 0, body: null, error: e && e.message ? e.message : String(e) }));
    const written = [];
    for (const row of rows) written.push(await recoverRun(row, r));
    return written;
  }

  async function recoverRun(row, r) {
    let outcome = 'lost';
    let reason;
    let rec = null;
    if (!r || !r.body || !r.body.ok) {
      reason = `${IN_FLIGHT_REASON}; runner unreachable (${(r && (r.error || (r.body && r.body.error))) || `status ${r ? r.status : 0}`})`;
    } else {
      const job = (Array.isArray(r.body.jobs) ? r.body.jobs : []).find((j) => j && j.id === row.jobId);
      if (!job || job.state === 'gone') {
        reason = `${IN_FLIGHT_REASON}; the runner no longer has the job`;
      } else if (job.state === 'done') {
        rec = recordedTotals(job.record);
        outcome = rec ? rec.outcome : 'unknown';
        reason = rec ? RECOVERED_REASON : `${RECOVERED_REASON}; the runner recorded no usable totals (${job.reason || 'no summary'})`;
      } else {
        const c = await Promise.resolve().then(() => cancel(row.runner, row.jobId, row.wire))
          .catch((e) => ({ ok: false, error: e && e.message ? e.message : String(e) }));
        reason = c.ok ? `${IN_FLIGHT_REASON}; cancelled on the runner` : `${IN_FLIGHT_REASON}; the cancel on the runner failed (${c.error})`;
      }
    }
    const record = {
      id: row.id, phase: 'end', where: row.where, runner: row.runner, wire: row.wire, jobId: row.jobId, attempt: row.attempt,
      kind: row.kind, scope: row.scope, ...(row.named ? { named: row.named } : {}), team: row.team, ticket: row.ticket, seat: row.seat,
      tree: row.tree, sha: row.sha, treeHash: row.treeHash, queuedAt: row.queuedAt, route: row.route, override: row.override,
      outcome, reason, pass: rec ? rec.pass : null, fail: rec ? rec.fail : null, tests: rec ? rec.tests : null,
      endedAt: iso(now()), durationMs: null, env: row.env, ...(row.pick ? { pick: row.pick } : {}), ...(row.moved ? { moved: row.moved } : {}), recovered: true,
    };
    appendLedger(record);
    log(`suite-client: recovered run ${row.id} after a host restart: team ${row.team}, ticket ${row.ticket}, ${row.kind} on ${row.where}, job ${row.jobId}: ${outcome}`);
    return record;
  }

  let recovering = null;
  function recoverOpenRuns() {
    if (recovering) return recovering;
    recovering = (async () => {
      if (!ledgerFile) return [];
      const open = openRemoteRuns(ledgerTail(ledgerFile), { bootAt, since: now() - RUNNER_KEEP_MS }).filter((row) => !runs.has(row.id));
      const groups = new Map();
      for (const row of open) {
        const key = JSON.stringify([row.runner, row.wire]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
      const written = [];
      for (const group of groups.values()) {
        for (let i = 0; i < group.length; i += RECOVER_IDS_MAX) written.push(...await recoverRuns(group.slice(i, i + RECOVER_IDS_MAX)));
      }
      return written;
    })().finally(() => { recovering = null; });
    return recovering;
  }

  return { reachable, run, cancel, shot, shadow, shadowSkip, tally, decided, decideTally, claim, sentTo, lastChosen, stopOn, outboundRuns, recoverOpenRuns, held };
}

const MEASURED = new Set(['pass', 'fail']);
const NOT_SENT = /^(?:client error: |snapshot failed: |pack of \d+ bytes exceeds )/;
const ARCH_MISMATCH = /^arch mismatch: /;

const FAIL_SUMMARY_LINES = [
  /^\s*FAILED\s*\(/,
  /^\s*#\s*fail\s+\d+\s*$/i,
  /^\s*ℹ\s*fail\s+\d+\s*$/,
  /failing tests:\s*$/i,
  /^\s*not ok\b.*#\s*TODO\b/i,
];

const FAIL_LINE_SHAPES = [
  /^\s*✖ (.+?) \(\d+(?:\.\d+)?ms\)\s*$/,
  /^\s*not ok\s+\d+(?:\s+-)?\s+(.+)$/,
  /^\s*FAIL(?:ED)?:?\s+(.+)$/,
  /^\s*✗\s+(.+)$/,
];

function failingName(line) {
  if (FAIL_SUMMARY_LINES.some((re) => re.test(line))) return null;
  for (const re of FAIL_LINE_SHAPES) {
    const m = re.exec(line);
    if (!m) continue;
    return m[1].replace(/\s*\(\d+(?:\.\d+)?\s*m?s\)\s*$/, '').trim() || null;
  }
  return null;
}

function failingNames(text) {
  const names = [];
  for (const line of String(text).split('\n')) {
    const name = failingName(line);
    if (name && !names.includes(name)) names.push(name);
    if (names.length >= 200) break;
  }
  return names;
}

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const DELIMITED_DURATION_RE = /([,;]\s*)\d+(?:\.\d+)?\s?m?s(?=\s*[),;])/g;
const ROOT_PREFIX_RE = /(?:file:\/\/)?(?<![\w.~-])\/[^\s/:()'"`]+\/(?:[^\s/:()'"`]+\/)+?(?=(?:test|tests|__tests__|spec|src|lib|scripts)\/[^\s:()'"`]*\.\w+)/g;

function failingKey(name) {
  return String(name)
    .replace(ANSI_RE, '')
    .replace(DELIMITED_DURATION_RE, '$1<duration>')
    .replace(ROOT_PREFIX_RE, '')
    .trim();
}

function failingKeys(names) {
  const byKey = new Map();
  for (const raw of names || []) {
    const key = failingKey(raw);
    if (!byKey.has(key)) byKey.set(key, new Set());
    byKey.get(key).add(raw);
  }
  const keys = new Set();
  for (const [key, raws] of byKey) {
    if (raws.size === 1) keys.add(key);
    else for (const raw of raws) keys.add(String(raw));
  }
  return keys;
}

function namesUnknown(a, b) {
  return [a, b].some((h) => h.fail > 0 && !(h.failing || []).length);
}

function slowNames(text) {
  const names = [];
  for (const line of String(text).split('\n')) {
    const m = /^SLOW: \d+ms (.+?)\s*$/.exec(line);
    if (m && !names.includes(m[1])) names.push(m[1]);
    if (names.length >= 200) break;
  }
  return names;
}

function localHalf({ code = null, stdout = '', error = null, timedOut = false, durationMs = null } = {}) {
  const totals = error ? null : lastTotals(String(stdout || ''));
  const outcome = timedOut ? 'timeout' : error ? 'unknown' : !totals ? 'no-summary' : code === 0 ? 'pass' : 'fail';
  return {
    outcome, pass: totals ? totals.pass : null, fail: totals ? totals.fail : null, tests: totals ? totals.tests : null,
    failing: totals ? failingNames(stdout || '') : [], slow: totals ? slowNames(stdout || '') : [], durationMs,
  };
}

function remoteHalf(out) {
  const rec = (out && out.record) || {};
  const measured = out && !out.unknown && out.res && rec.tests != null;
  return {
    outcome: rec.outcome || 'unknown', reason: (out && out.unknown) || null,
    pass: rec.pass == null ? null : rec.pass, fail: rec.fail == null ? null : rec.fail, tests: rec.tests == null ? null : rec.tests,
    failing: measured ? failingNames(out.res.stdout || '') : [], slow: measured ? slowNames(out.res.stdout || '') : [],
    jobId: rec.jobId || null, queueMs: rec.queueMs == null ? null : rec.queueMs, runMs: rec.runMs == null ? null : rec.runMs,
    ...(rec.output ? { output: rec.output } : {}),
  };
}

const FALLBACK_CODES = Object.freeze({
  'runner-unreachable': Object.freeze({ reason: 'runner unreachable', class: 'transient', retry: true }),
  'runner-restart': Object.freeze({ reason: 'runner restart', class: 'transient', retry: true }),
  'no-box-definition': Object.freeze({ reason: 'no box definition', class: 'deterministic', retry: false }),
  'definition-mismatch': Object.freeze({ reason: 'definition mismatch', class: 'deterministic', retry: false }),
  'tree-mismatch': Object.freeze({ reason: 'tree mismatch', class: 'deterministic', retry: false }),
  'no-share': Object.freeze({ reason: 'no share', class: 'deterministic', retry: false }),
  'no-totals': Object.freeze({ reason: 'no totals', class: 'deterministic', retry: false }),
  'queue-budget': Object.freeze({ reason: 'queue budget', class: 'budget', retry: true }),
  'run-budget': Object.freeze({ reason: 'run budget', class: 'budget', retry: false }),
  'box-build-budget': Object.freeze({ reason: 'box build', class: 'budget', retry: false }),
  'box-build-failed': Object.freeze({ reason: 'box build', class: 'deterministic', retry: false }),
  'box-build-interrupted': Object.freeze({ reason: 'box build', class: 'transient', retry: true }),
  'box-args-failed': Object.freeze({ reason: 'box options', class: 'deterministic', retry: false }),
  'arch-mismatch': Object.freeze({ reason: 'no runner of the required architecture', class: 'deterministic', retry: false }),
  'outcome-unknown': Object.freeze({ reason: 'outcome unknown', class: 'unknown', retry: false }),
});

function fallbackOf(code) {
  const row = FALLBACK_CODES[code];
  return { fallback: row.reason, fallbackCode: code, fallbackClass: row.class };
}

const FALLBACK_OF = [
  [/^(?:runner unreachable|no peer |runner refused the token)/, 'runner-unreachable'],
  [/did not start within the \d+ms queue budget/, 'queue-budget'],
  [/^no result within the \d+ms (?:run )?budget|^the suite did not finish within/, 'run-budget'],
  [/^runner restarted$/, 'runner-restart'],
  [/^runner refused the job: runner is restarting$/, 'runner-restart'],
  [/^runner answered for tree |^tree mismatch on runner/, 'tree-mismatch'],
  [/^box mismatch: |^runner has no box: /, 'definition-mismatch'],
  [/^runner has no share /, 'no-share'],
  [/^no runner of the required architecture|^runner refused the job for its architecture: |^arch mismatch: /, 'arch-mismatch'],
  [/^the box build did not finish within |^box build on runner: the build did not finish within /, 'box-build-budget'],
  [/^box build on runner: the build was (?:cancelled$|stopped: )/, 'box-build-interrupted'],
  [/^box build on runner: /, 'box-build-failed'],
  [/^the runner owner's box options failed to start the box /, 'box-args-failed'],
];

function boxVerdict(out, boxDef, shares = []) {
  if (!out) return fallbackOf('outcome-unknown');
  const rec = out.record || {};
  if (out.unknown) {
    const hit = FALLBACK_OF.find(([re]) => re.test(String(out.unknown)));
    return fallbackOf(hit ? hit[1] : 'outcome-unknown');
  }
  if (rec.outcome === 'no-summary') return fallbackOf('no-totals');
  if (rec.outcome !== 'pass' && rec.outcome !== 'fail') return fallbackOf('outcome-unknown');
  if (rec.pass == null || rec.fail == null || rec.tests == null || !(rec.tests > 0)) return fallbackOf('no-totals');
  const e = rec.env || {};
  if (e.isolation !== 'container' || !e.box || !boxDef || typeof boxDef.definitionHash !== 'string' || e.box.definitionHash !== boxDef.definitionHash) {
    return fallbackOf('definition-mismatch');
  }
  if (!sharesMatch(e.box.shares, shares)) return fallbackOf('no-share');
  if (!out.res || !rec.treeHash || out.res.treeHash !== rec.treeHash) return fallbackOf('tree-mismatch');
  return { fallback: null };
}

function shareKeys(rows, nameKey) {
  return (Array.isArray(rows) ? rows : []).map((r) => `${r && r[nameKey]}@${r && r.version}`).sort();
}

function sharesMatch(stamped, asked) {
  const a = shareKeys(stamped, 'name');
  const b = shareKeys(asked, 'share');
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

function missingShare(info, asked) {
  const held = new Set(shareKeys(info && info.shares, 'name'));
  return (Array.isArray(asked) ? asked : []).find((s) => !held.has(`${s.share}@${s.version}`)) || null;
}

function runnerLoad(info, sent = 0) {
  const s = (info && info.slots) || {};
  const q = (info && info.queue) || {};
  const total = Number.isInteger(s.total) && s.total > 0 ? s.total : 1;
  const used = Number.isInteger(s.inUse) && s.inUse >= 0 ? s.inUse : q.running ? 1 : 0;
  const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0);
  const pending = count(info && info.pending) + count(sent);
  const inUse = Math.max(used, Math.min(total, used + pending));
  const queue = (Array.isArray(q.queued) ? q.queued.length : 0) + (used + pending - inUse);
  return { total, inUse, free: total - inUse, queue, pending };
}

function boxReadyFor(info, box) {
  const b = info && info.box;
  if (!b || b.state !== 'ready') return false;
  const want = boxDefOf(box);
  if (!want) return true;
  const stamped = b.env && b.env.box;
  return !!stamped && stamped.definitionHash === want.definitionHash;
}

const BOX_TIER = { building: 1, 'can-build': 2, probing: 2 };
const SKIP_WHY = { refused: 'refused', timeout: 'timeout' };

function boxTier(info, box) {
  if (boxReadyFor(info, box)) return 0;
  const want = boxDefOf(box);
  const b = info && info.box;
  if (!want || !b || b.definitionHash !== want.definitionHash) return null;
  return BOX_TIER[b.state] || null;
}

function staler(at, bestAt) {
  if (at === undefined || bestAt === undefined || at === bestAt) return 0;
  if (at === null) return -1;
  if (bestAt === null) return 1;
  return at < bestAt ? -1 : 1;
}

function loadBeats(load, best, at, bestAt) {
  const open = load.free > 0;
  if (open !== best.free > 0) return open;
  if (open && load.inUse !== best.inUse) return load.inUse < best.inUse;
  if (open && staler(at, bestAt) !== 0) return staler(at, bestAt) < 0;
  if (load.free !== best.free) return load.free > best.free;
  if (load.queue !== best.queue) return load.queue < best.queue;
  return staler(at, bestAt) < 0;
}

function exclusiveRank(info, load) {
  return (info.exclusive === 'honour' ? 0 : 2) + (load.inUse === 0 && load.queue === 0 ? 0 : 1);
}

const EXCLUSIVE_ANSWERS = ['honoured', 'ignored'];

const IGNORED_NOTES = {
  mode: '(did not run alone: the runner\'s owner set it to ignore exclusive requests, so other jobs could run beside it)',
  lane: '(did not run alone: a job on a long lane never runs alone, so other jobs could run beside it)',
};
const IGNORED_UNEXPLAINED = '(did not run alone: the runner did not say why, its ignore setting or a long lane, so other jobs could run beside it)';

function aloneNote(record) {
  const said = record && record.exclusive;
  if (said === 'ignored') return Object.hasOwn(IGNORED_NOTES, record.exclusiveReason) ? IGNORED_NOTES[record.exclusiveReason] : IGNORED_UNEXPLAINED;
  if (said === 'unsupported') return '(did not run alone: the runner is too old to know exclusive jobs, so other jobs could run beside it)';
  return null;
}

function outranks(a, best) {
  return a.rank < best.rank || (a.rank === best.rank && (a.tier < best.tier || (a.tier === best.tier && loadBeats(a.load, best.load, a.lastChosenAt, best.lastChosenAt))));
}

const EXCLUSIVE_SAYS = ['honour', 'ignore'];
const CONSIDERED_MAX = 8;
const WAIT_NOTE_MS = 60000;
const PROBE_SETTLE_MS = 2500;

function memberArch(info, boxed) {
  if (!info) return null;
  const b = info.box;
  if (boxed && b && BOX_TIER[b.state]) return dockerArchOf(b.arch);
  const env = boxed ? b && b.state === 'ready' && b.env : info.env;
  return env ? dockerArchOf(env.arch) : null;
}

function pickRunner(members, { box = false, shares = [], exclusive = false, arch = null } = {}) {
  let best = null;
  const boxed = box === true || boxDefOf(box) != null;
  const need = dockerArchOf(arch);
  const ranks = [];
  members.forEach((m, i) => {
    if (!m) return;
    const skip = (reason, state, why = null) => { ranks.push({ member: m.peer, skipped: reason, state, ...(why ? { why } : {}) }); };
    if (!m.live) return skip('not connected', 'not-live');
    if (!m.info) return skip(SKIP_WHY[m.why] || 'no answer', 'no-answer', SKIP_WHY[m.why] || 'error');
    const tier = boxed ? boxTier(m.info, box) : 0;
    if (tier == null) return skip('no box for this job', 'excluded', 'no-box');
    if (boxed && missingShare(m.info, shares)) return skip('no box for this job', 'excluded', 'share-missing');
    const has = need ? memberArch(m.info, boxed) : null;
    if (need && !has && boxed && m.info.box && m.info.box.state === 'probing') return skip(`architecture not known yet, the team requires ${need}`, 'excluded', 'arch-probing');
    if (need && !has) return skip(`architecture unknown, the team requires ${need}`, 'excluded', 'arch-unknown');
    if (need && has !== need) return skip(`box is ${has}, the team requires ${need}`, 'excluded', 'arch');
    const load = runnerLoad(m.info, m.sent);
    const rank = exclusive === true ? exclusiveRank(m.info, load) : 0;
    const unknown = boxed && m.info.box && m.info.box.state === 'probing';
    const said = EXCLUSIVE_SAYS.includes(m.info.exclusive) ? m.info.exclusive : null;
    const at = m.lastChosenAt === null || Number.isFinite(m.lastChosenAt) ? m.lastChosenAt : undefined;
    const recency = at === undefined ? {} : { lastChosenAt: at };
    ranks.push({ member: m.peer, load, tier, rank, exclusive: said, ...recency, ...(unknown ? { boxUnknown: true } : {}) });
    if (!best || outranks({ load, tier, rank, ...recency }, best)) best = { m, i, load, tier, rank, ...recency };
  });
  if (best) return { member: best.m, index: best.i, load: best.load, chosen: true, ranks };
  const archOut = (r) => r.why === 'arch' || r.why === 'arch-unknown';
  if (need && ranks.length && ranks.every(archOut)) return { member: null, index: -1, load: null, chosen: false, ranks, fallback: 'arch-mismatch', arch: need };
  if (need) {
    const parked = (r) => archOut(r) || r.why === 'arch-probing';
    const probing = ranks.some((r) => r.why === 'arch-probing');
    const index = members.findIndex((m) => m && !ranks.some((r) => r.member === m.peer && parked(r)));
    return { member: index >= 0 ? members[index] : null, index, load: null, chosen: false, ranks, arch: need, ...(probing ? { probing: true } : {}) };
  }
  return { member: members[0] || null, index: 0, load: null, chosen: false, ranks };
}

function pickRecord(pick) {
  const skipped = pick.ranks.filter((r) => r.skipped).map((r) => ({ member: r.member, reason: r.skipped }));
  const boxUnknown = pick.ranks.filter((r) => r.boxUnknown).map((r) => r.member);
  return { chosen: pick.chosen ? pick.member.peer : null, ...(skipped.length ? { skipped } : {}), ...(boxUnknown.length ? { boxUnknown } : {}) };
}

function consideredOf(pick, excluded = []) {
  const chosen = pick.chosen ? pick.member.peer : null;
  const ranked = pick.ranks.filter((r) => !r.skipped);
  const order = [...ranked.filter((r) => r.member === chosen), ...ranked.filter((r) => r.member !== chosen).sort((a, b) => (outranks(a, b) ? -1 : outranks(b, a) ? 1 : 0))];
  const state = (r) => (r.member === chosen ? 'chosen' : r.boxUnknown ? 'probing' : 'ranked-lower');
  return [
    ...order.map((r) => ({ member: r.member, state: state(r), load: r.load, tier: r.tier, rank: r.rank, exclusive: r.exclusive, ...(r.lastChosenAt != null ? { lastChosenAt: r.lastChosenAt } : {}) })),
    ...pick.ranks.filter((r) => r.skipped).map((r) => ({ member: r.member, state: r.state, ...(r.why ? { why: r.why } : {}) })),
    ...excluded.map((member) => ({ member, state: 'excluded', why: 'failed' })),
  ].slice(0, CONSIDERED_MAX);
}

const STATE_TEXT = { 'ranked-lower': 'ranked lower', 'no-answer': 'no answer', probing: 'box probing', 'not-live': 'not connected', excluded: 'excluded', chosen: 'chosen' };
const TIER_TEXT = { 1: 'building', 2: 'must build' };
const WAIT_EXPLAIN_MAX = 2;

function lowerWhy(r, best) {
  if (!best || !r.load || !best.load) return null;
  if (r.rank !== best.rank) return 'exclusive order';
  if (r.tier !== best.tier) return TIER_TEXT[r.tier] ? `box not ready (${TIER_TEXT[r.tier]})` : null;
  const l = r.load;
  const b = best.load;
  const open = l.free > 0;
  const full = `full ${l.inUse}/${l.total}, queue ${l.queue}`;
  if (open !== b.free > 0) return open ? null : full;
  if (open && l.inUse !== b.inUse) return `busier ${l.inUse}/${l.total}`;
  if (open && staler(r.lastChosenAt, best.lastChosenAt) > 0) return 'used more recently';
  if (open ? l.free < b.free : l.queue > b.queue) return open ? `fewer free ${l.inUse}/${l.total}` : full;
  return staler(r.lastChosenAt, best.lastChosenAt) > 0 ? 'used more recently' : 'equal load';
}

function stateClause(c) {
  return `${c.member} ${STATE_TEXT[c.state] || c.state}${c.why ? ` (${c.why})` : ''}`;
}

function waitNote(record) {
  const waited = record && Number.isInteger(record.queueMs) ? record.queueMs : null;
  if (waited == null || waited <= WAIT_NOTE_MS) return null;
  const lists = [record.pick && record.pick.considered, ...(Array.isArray(record.moved) ? record.moved.map((m) => m.considered) : [])].filter(Array.isArray);
  const last = lists.length ? lists[lists.length - 1].filter(Boolean) : [];
  const other = last.find((c) => c.member !== record.where);
  const best = last.find((c) => c.state === 'chosen');
  const lower = last.filter((c) => c.member !== record.where && c.state === 'ranked-lower');
  const parts = other && other.state !== 'ranked-lower' ? [stateClause(other)] : [];
  for (const c of lower.slice(0, WAIT_EXPLAIN_MAX)) {
    const why = lowerWhy(c, best);
    parts.push(why ? `${stateClause(c)}: ${why}` : stateClause(c));
  }
  if (lower.length > WAIT_EXPLAIN_MAX) parts.push(`+${lower.length - WAIT_EXPLAIN_MAX} more`);
  return `(waited ${spanText(waited)} on ${record.where}${parts.map((p) => `; ${p}`).join('')})`;
}

function spanText(ms) {
  return ms < 120000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60000)}m`;
}

function transferNote(record) {
  const long = (ms) => Number.isInteger(ms) && ms > WAIT_NOTE_MS;
  const parts = [
    record && long(record.uploadMs) ? `sending the tree took ${spanText(record.uploadMs)}` : null,
    record && long(record.fetchMs) ? `reading the result took ${spanText(record.fetchMs)}` : null,
  ].filter(Boolean);
  return parts.length ? `(${parts.join('; ')})` : null;
}

function ledgerTail(file, { fsImpl = fs, maxBytes = 512 * 1024 } = {}) {
  try {
    const size = fsImpl.statSync(file).size;
    const fd = fsImpl.openSync(file, 'r');
    try {
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      fsImpl.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8');
    } finally { fsImpl.closeSync(fd); }
  } catch { return ''; }
}

function openRemoteRuns(text, { bootAt, since }) {
  const open = new Map();
  for (const line of String(text).split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) continue;
    if (row.phase === 'end') { open.delete(row.id); continue; }
    if (row.phase !== 'start' || typeof row.runner !== 'string' || !row.runner) continue;
    if ((row.wire !== 'push' && row.wire !== 'pull') || typeof row.jobId !== 'string' || !row.jobId) continue;
    const at = Date.parse(row.startedAt || row.queuedAt);
    if (!Number.isFinite(at) || at >= bootAt || at < since) continue;
    open.set(row.id, row);
  }
  return [...open.values()];
}

function ledgerPicks(file, { fsImpl = fs, maxBytes = 512 * 1024, limit = 20 } = {}) {
  const text = ledgerTail(file, { fsImpl, maxBytes });
  const jobs = new Map();
  for (const line of text.split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || typeof row !== 'object' || !row.id) continue;
    const prev = jobs.get(row.id);
    const listed = Array.isArray(row.files) ? row : prev && prev.files ? prev : null;
    if (!row.pick && !listed) continue;
    jobs.delete(row.id);
    jobs.set(row.id, {
      id: row.id, phase: row.phase, team: row.team, ticket: row.ticket, seat: row.seat, kind: row.kind, where: row.where,
      queuedAt: row.queuedAt, ...(row.startedAt ? { startedAt: row.startedAt } : {}), ...(row.endedAt ? { endedAt: row.endedAt, outcome: row.outcome } : {}),
      ...(Number.isInteger(row.queueMs) ? { queueMs: row.queueMs } : {}), ...(row.pick ? { pick: row.pick } : {}), ...(row.moved ? { moved: row.moved } : {}),
      ...(listed ? { files: listed.files, ...(listed.filesCut === true ? { filesCut: true } : {}) } : {}),
    });
  }
  return [...jobs.values()].slice(-limit);
}

function pickLine(id, pick) {
  const rows = pick.ranks.map((r) => (r.skipped ? `${r.member} skipped: ${r.skipped}`
    : `${r.member} slots ${r.load.inUse}/${r.load.total}, pending ${r.load.pending}, queue ${r.load.queue}, box tier ${r.tier}${r.boxUnknown ? ' (box state not known yet)' : ''}, exclusive rank ${r.rank}`));
  return `pool pick for job ${String(id || 'none').slice(0, 8)}: chosen ${pick.chosen ? pick.member.peer : 'none'}; ${rows.join('; ')}`;
}

function poolNote(record) {
  const skipped = record && Array.isArray(record.skipped) ? record.skipped : [];
  if (!skipped.length) return null;
  const named = skipped.slice(0, 2).map((s) => `${s.member}: ${s.reason}`).join(', ');
  return `(pool: skipped ${named}${skipped.length > 2 ? ` +${skipped.length - 2}` : ''})`;
}

function halvesAgree(a, b) {
  if (a.outcome === 'unknown' || b.outcome === 'unknown') return false;
  if (a.outcome !== b.outcome || a.pass !== b.pass || a.fail !== b.fail || a.tests !== b.tests) return false;
  if (namesUnknown(a, b)) return true;
  return sameNames(a.failing, b.failing);
}

function sameNames(a, b) {
  const x = failingKeys(a);
  const y = failingKeys(b);
  return x.size === y.size && [...x].every((n) => y.has(n));
}

const NO_AGREEMENT = { agree: null, outcomeAgree: null, countsAgree: null, failingAgree: null };

function agreement(a, b) {
  const half = (h) => (h && typeof h === 'object' ? h : {});
  const x = half(a);
  const y = half(b);
  const outcomeKnown = (h) => MEASURED.has(h.outcome);
  const totals = (h) => h.pass != null && h.fail != null && h.tests != null;
  const namesKnown = (h) => outcomeKnown(h) && !(h.fail > 0 && !(h.failing || []).length);
  return {
    agree: halvesAgree(x, y),
    outcomeAgree: outcomeKnown(x) && outcomeKnown(y) ? x.outcome === y.outcome : null,
    countsAgree: totals(x) && totals(y) ? x.pass === y.pass && x.fail === y.fail && x.tests === y.tests : null,
    failingAgree: namesKnown(x) && namesKnown(y) ? sameNames(x.failing, y.failing) : null,
  };
}

const HAND_QUEUE_MS = 15 * 60 * 1000;
const HAND_RUN_MS = 21 * 60 * 1000;
const HAND_SETUP_MS = 15 * 60 * 1000;
const HAND_KILL_MS = 2 * 60 * 1000;
const handSlackMs = (tr) => Math.max((tr && tr.setup && tr.setup.timeoutMs) || 0, HAND_SETUP_MS) + HAND_KILL_MS;
const handExecSlackMs = (tr) => handSlackMs(tr) + HAND_KILL_MS;
const FLAG_KEYS = ['CLODEX_TEST_LOCK', 'CLODEX_TEST_SLOW_ADVISORY'];
const MERGE_ENV_KEYS = ['CLODEX_MERGE_SHA', 'CLODEX_MERGE_BASE'];
const JOB_ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
const JOB_ENV_BASE_KEYS = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'ELECTRON_RUN_AS_NODE', 'GIT_CEILING_DIRECTORIES'];
const PHASE_ENV_KEYS = { hand: 'handEnv', verify: 'verifyEnv', 'post-merge': 'mergeEnv' };

function jobEnvRefusal(k, v) {
  if (!JOB_ENV_NAME_RE.test(k) || JOB_ENV_BASE_KEYS.includes(k) || k.startsWith('CLODEX_')) return `env key not allowed: ${k}`;
  if (typeof v !== 'string' || v.length > 1000 || v.includes('\0')) return `bad env value: ${k}`;
  return null;
}

function takenEnv(env, offered) {
  const taken = Array.isArray(offered) ? offered : [];
  return Object.fromEntries(Object.entries(env).filter(([k]) => !MERGE_ENV_KEYS.includes(k) || taken.includes(k)));
}

function mergeRunEnv(tested) {
  const shas = [tested && tested.sha, tested && tested.base];
  return shas.every((s) => /^[0-9a-f]{40}$/.test(String(s))) ? Object.fromEntries(MERGE_ENV_KEYS.map((k, i) => [k, shas[i]])) : {};
}

function phaseEnv(tr, kind) {
  const own = tr && PHASE_ENV_KEYS[kind] ? tr[PHASE_ENV_KEYS[kind]] : null;
  return { ...((tr && tr.env) || {}), ...(own || {}) };
}

function localPhaseEnv(tr, kind) {
  return Object.fromEntries(Object.entries(phaseEnv(tr, kind)).filter(([k, v]) => !jobEnvRefusal(k, v)));
}

const ENV_DROPPED_MAX = 20;
const ENV_DROPPED_NAME_MAX = 64;

function envDropWhy(k, v) {
  if (!jobEnvRefusal(k, v)) return null;
  if (JOB_ENV_BASE_KEYS.includes(k) || k.startsWith('CLODEX_')) return 'reserved';
  return JOB_ENV_NAME_RE.test(k) ? 'bad value' : 'bad name';
}

function cutBytes(s, max) {
  if (Buffer.byteLength(s) <= max) return s;
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out;
}

function localPhaseDropped(tr, kind) {
  const all = Object.entries(phaseEnv(tr, kind)).map(([k, v]) => ({ name: k, why: envDropWhy(k, v) })).filter((d) => d.why);
  if (!all.length) return null;
  let cut = all.length > ENV_DROPPED_MAX;
  const dropped = all.slice(0, ENV_DROPPED_MAX).map((d) => {
    const name = cutBytes(d.name, ENV_DROPPED_NAME_MAX);
    if (name !== d.name) cut = true;
    return { name, why: d.why };
  });
  return cut ? { dropped, cut: true } : { dropped };
}

function envDroppedLine(d) {
  if (!d || !Array.isArray(d.dropped) || !d.dropped.length) return null;
  return `team env not applied here: ${d.dropped.map((x) => `${x.name} (${x.why})`).join(', ')}${d.cut ? ', …' : ''}`;
}

function envDroppedRow(d) {
  if (!d || !Array.isArray(d.dropped) || !d.dropped.length) return {};
  return { envDropped: d.dropped, ...(d.cut ? { envDroppedCut: true } : {}) };
}

function route({ team = null, kind = 'hand', scope = 'full', local = false } = {}) {
  const tr = team && team.testRunner;
  if (!tr || !tr.peer) return { where: 'local', why: 'no test runner' };
  if (kind !== 'hand') return { where: 'local', why: `${kind} runs are not routed` };
  const hands = tr.hands || 'off';
  if (hands !== 'full' && hands !== 'all') return { where: 'local', why: `hands:${hands}` };
  if (hands === 'full' && scope !== 'full') return { where: 'local', why: 'hands:full leaves own scope local' };
  if (local === true) return { where: 'local', why: 'local:true in the call', override: 'call' };
  return { where: 'remote', peer: tr.peer, wire: tr.wire === 'pull' ? 'pull' : 'push', why: `hands:${hands}` };
}

function safeFile(f) {
  return typeof f === 'string' && f.length > 0 && f.length <= 1000 && !f.startsWith('-') && !f.startsWith('/')
    && !f.includes('\0') && !f.split(/[\\/]/).includes('..');
}

function requestError(msg) {
  if (!msg || typeof msg !== 'object' || msg.op !== 'suite') return 'not a suite request';
  if (msg.scope !== 'full' && msg.scope !== 'own') return `bad scope ${JSON.stringify(msg.scope)}`;
  if (msg.files != null && !Array.isArray(msg.files)) return 'files must be a list';
  const bad = (msg.files || []).find((f) => !safeFile(f));
  if (bad !== undefined) return `bad file entry ${JSON.stringify(bad)}`;
  const flags = msg.flags == null ? {} : msg.flags;
  if (typeof flags !== 'object' || Array.isArray(flags)) return 'flags must be an object';
  for (const [k, v] of Object.entries(flags)) if (!FLAG_KEYS.includes(k) || typeof v !== 'string') return `flag not allowed: ${k}`;
  if (msg.local != null && typeof msg.local !== 'boolean') return 'local must be a boolean';
  if (Object.prototype.hasOwnProperty.call(msg, 'alone') && typeof msg.alone !== 'boolean') return 'alone must be true or false';
  if (msg.named != null && (msg.named !== true || msg.scope !== 'own' || !(msg.files || []).length)) return 'named must be true, with scope own and files';
  if (msg.shots != null && shotsDirError(msg.shots)) return shotsDirError(msg.shots);
  if (msg.shots != null && !(msg.files || []).length) return 'shots needs files';
  if (msg.lane != null && (typeof msg.lane !== 'string' || !msg.lane || msg.lane.length > 64)) return 'lane must be a lane name';
  if (msg.lane != null && ((msg.files || []).length || msg.shots != null || msg.named != null || msg.local === true)) return 'lane excludes files, scope, shots and local';
  return null;
}

function createChannelHost({
  client, team, seat = null, ticket = null, listWorktrees, resolvePeer, send, pool = null, box: boxOf = () => false,
  notifyLead = () => {}, onHostHeld = () => {}, log = () => {}, snapshot = snapshotLib, realpath = fs.realpathSync,
  queueBudgetMs = HAND_QUEUE_MS, runMs = HAND_RUN_MS, home = defaultClodexHome(), seatWorkRoot = () => null,
}) {
  let asked = false;
  let finished = false;
  let wantCancel = false;
  const stopper = new AbortController();
  let cancelSent = false;
  let inflight = null;
  const cancelled = new Set();
  const say = (m) => {
    try { send(m); } catch (e) { log(`suite channel: reply to ${seat} failed: ${e.message}`); }
  };
  const fireCancel = () => {
    if (!wantCancel || finished || !inflight || !inflight.jobId || cancelled.has(inflight.jobId)) return;
    cancelled.add(inflight.jobId);
    cancelSent = true;
    Promise.resolve(client.cancel(inflight.peer, inflight.jobId, inflight.wire)).catch(() => {});
  };
  const real = (p) => {
    try { return realpath(p); } catch { return null; }
  };

  async function measured(measure) {
    if (typeof measure !== 'string' || !measure) return null;
    const want = real(measure);
    if (!want) return null;
    const listed = await listWorktrees(team.root);
    const trees = listed && listed.ok && Array.isArray(listed.worktrees) ? listed.worktrees : [];
    return trees.some((w) => w && real(w.path) === want) ? want : null;
  }

  function inSeatWork(dir) {
    const work = seatWorkRoot();
    return Boolean(work) && !confineShots(dir, [work], { realpath }).outside;
  }

  async function treeNote(tree, treeHash) {
    let again = null;
    try {
      again = await snapshot.snapshotTree(tree);
      return again.treeHash !== treeHash ? `(tree changed during the run; the suite measured ${String(treeHash).slice(0, 8)})` : null;
    } catch (e) {
      log(`suite channel: tree re-check failed: ${e.message}`);
      return null;
    } finally {
      try { snapshot.releaseSnapshot(again); } catch {}
    }
  }

  async function handle(msg) {
    const bad = requestError(msg);
    if (bad) return say({ run: 'refused', why: bad });
    if (!team) return say({ run: 'local', why: 'no team' });
    const tree = await measured(msg.measure);
    if (!tree) return say({ run: 'refused', why: `not a worktree of team ${team.name}: ${String(msg.measure).slice(0, 300)}` });
    const shotRoots = [tree, path.dirname(projectDirFor(home, tree))];
    const shotsAt = msg.shots != null ? confineShots(msg.shots, shotRoots, { realpath }) : null;
    const shotsInWork = Boolean(shotsAt && shotsAt.outside) && inSeatWork(msg.shots);
    if (shotsAt && shotsAt.why && !shotsInWork) return say({ run: 'refused', why: `shots ${shotsAt.why}`.slice(0, 300) });
    const lane = msg.lane != null ? laneOf(team.testRunner, msg.lane) : null;
    if (msg.lane != null && !(team.testRunner && team.testRunner.peer)) return say({ run: 'refused', why: `a lane runs on the team's test runner and team ${team.name} has none` });
    if (msg.lane != null && !lane) {
      const names = Object.keys(team.testRunner.lanes || {});
      return say({ run: 'refused', why: `unknown lane ${JSON.stringify(msg.lane)} — team ${team.name} defines ${names.length ? names.join(', ') : 'no lanes'}`.slice(0, 300) });
    }
    const d = lane ? { where: 'remote', peer: team.testRunner.peer, why: `lane ${msg.lane}` } : route({ team, ticket, kind: 'hand', scope: msg.scope, local: msg.local === true });
    if (d.where === 'local') {
      if (d.override) notifyLead(`${seat}: clodex-run-tests ran here on request ({"local": true}); team ${team.name} routes hand runs to ${team.testRunner.peer}`);
      const env = localPhaseEnv(team.testRunner, 'hand');
      return say({ run: 'local', why: d.why, override: d.override || null, ...(Object.keys(env).length ? { env } : {}), ...envDroppedRow(localPhaseDropped(team.testRunner, 'hand')) });
    }
    if (!client) return say({ run: 'remote', runner: d.peer, unknown: 'no suite client on this node' });
    if (typeof client.held === 'function' && client.held()) {
      try { onHostHeld(); } catch (e) { log(`suite channel: the restart notice for ${seat} was not recorded: ${e.message}`); }
      return say({ run: 'held' });
    }
    let box;
    try { box = boxOf() || false; } catch (e) { return say({ run: 'remote', runner: d.peer, unknown: `the team's box could not be read: ${e.message}` }); }
    const refuseShots = () => say({ run: 'refused', why: `shots directory is below the seat work root; pictures of a run on the team's runner go below the ticket's tree${seatWorkRoot() ? '' : ' or below the data folder\'s `projects`'}: ${msg.shots}`.slice(0, 300) });
    if (shotsInWork && !team.testRunner.arch) return refuseShots();
    const picked = pool ? await Promise.resolve().then(() => pool(box)).catch(() => null) : null;
    if (lane && picked && picked.fallback === 'arch-mismatch') return say({ run: 'refused', why: `${FALLBACK_CODES['arch-mismatch'].reason} ${picked.arch}; a lane never runs here` });
    if (picked && picked.fallback === 'arch-mismatch') {
      const env = localPhaseEnv(team.testRunner, 'hand');
      const why = FALLBACK_CODES['arch-mismatch'].reason;
      const note = [`(ran here: ${why} ${picked.arch})`, poolNote(picked.pick)].filter(Boolean).join(' ');
      return say({ run: 'local', why, note, ...(Object.keys(env).length ? { env } : {}), ...envDroppedRow(localPhaseDropped(team.testRunner, 'hand')) });
    }
    if (shotsInWork) return refuseShots();
    if (picked && Array.isArray(picked.probing)) return say({ run: 'remote', runner: d.peer, unknown: `box architecture of ${picked.probing.join(', ')} not known yet: its box probe is still running`, ...(poolNote(picked.pick) ? { note: poolNote(picked.pick) } : {}) });
    const name = (picked && picked.chosen) || d.peer;
    const via = resolvePeer(name);
    if (!via || !via.peer) return say({ run: 'remote', runner: name, unknown: `runner ${name} is not a known peer` });
    if (wantCancel) return say({ run: 'remote', runner: name, unknown: 'cancelled by the caller' });
    const wire = via.wire === 'pull' ? 'pull' : 'push';
    inflight = { peer: via.peer, wire, name, jobId: null };
    const moved = (next) => { inflight.peer = next.peer; inflight.wire = next.wire === 'pull' ? 'pull' : 'push'; inflight.name = next.name || next.peer; inflight.jobId = null; };
    const tr = team.testRunner;
    const runFor = lane ? lane.runMs : runMs;
    const asked = typeof msg.alone === 'boolean' ? msg.alone : null;
    const alone = asked === null ? tr.exclusive === true : asked;
    const askedNote = asked === null || asked === (tr.exclusive === true) ? null
      : asked ? '(alone requested for this run)' : '(alone not requested for this run; team default is alone)';
    const out = await client.run({
      peer: via.peer, wire, name, tree, kind: 'hand', scope: msg.scope, ...(msg.named === true ? { named: msg.files.length } : {}), team: team.name, ticket, seat,
      files: msg.files || [], flags: msg.flags || {}, setup: tr.setup || null, env: lane ? { ...phaseEnv(tr, 'hand'), ...(lane.env || {}) } : phaseEnv(tr, 'hand'),
      queueBudgetMs, runBudgetMs: runFor + handSlackMs(tr), timeoutMs: runFor, budgetMs: queueBudgetMs + runFor + handSlackMs(tr), route: d.why,
      ...(lane ? { lane: { name: msg.lane, argv: [...lane.argv] } } : {}),
      ...(box ? { box, ...(tr.shares ? { shares: tr.shares } : {}) } : {}),
      ...(alone ? { exclusive: true } : {}),
      ...(asked !== null ? { exclusiveFrom: 'call' } : {}),
      ...(tr.arch ? { arch: tr.arch } : {}),
      ...(shotsAt ? { shots: true } : {}),
      shouldStop: () => wantCancel, signal: stopper.signal,
      onSubmitted: ({ jobId }) => { inflight.jobId = jobId; fireCancel(); },
      onProgress: (line) => say({ progress: line }),
      ...(picked && picked.repick && !lane ? { repick: picked.repick, onRepick: moved } : {}),
      ...(picked && picked.reroute && !lane ? { reroute: picked.reroute, onReroute: moved } : {}),
      ...(picked && picked.requeue && !lane ? { requeue: picked.requeue, onMove: moved } : {}),
      ...(picked && picked.runId ? { runId: picked.runId } : {}),
      ...(picked && picked.pick ? { pick: picked.pick } : {}),
    });
    finished = true;
    if (out.hostHeld) {
      try { onHostHeld(); } catch (e) { log(`suite channel: the restart notice for ${seat} was not recorded: ${e.message}`); }
      return say({ run: 'held', runner: inflight.name, why: out.unknown });
    }
    if (lane && out.refused) return say({ run: 'refused', why: String(out.unknown).slice(0, 300) });
    const laneTag = lane ? { lane: msg.lane, sha: (out.record && out.record.sha) || null } : {};
    const pooled = [poolNote(picked && picked.pick), waitNote(out.record), transferNote(out.record)].filter(Boolean).join(' ') || null;
    if (out.unknown || !out.res) return say({ run: 'remote', runner: inflight.name, unknown: out.unknown || 'no result', ...laneTag, ...(pooled || askedNote ? { note: [askedNote, pooled].filter(Boolean).join(' ') } : {}) });
    const r = out.res;
    const note = await treeNote(tree, r.treeHash);
    const ran = (out.record && out.record.env) || {};
    const recorded = r.output === 'unavailable' ? recordedTotals(out.record) : null;
    let shots = null;
    if (shotsAt) {
      const at = { peer: inflight.peer, wire: inflight.wire };
      const got = await fetchShots({
        shots: r.shots, dir: shotsAt.dir, roots: shotRoots,
        read: (i, offset, length) => client.shot(at.peer, r.jobId, { i, offset, length }, at.wire),
        stop: () => wantCancel,
      }).catch((e) => ({ why: `fetch failed: ${e.message}` }));
      shots = shotsLine(got);
    }
    return say({
      ...(box ? { box: { isolation: ran.isolation || null, imageId: (ran.box && ran.box.imageId) || null } } : {}),
      run: 'remote', runner: inflight.name, ...(out.record && out.record.id ? { runId: out.record.id } : {}), status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr,
      error: null, unknown: null, treeHash: r.treeHash, note: [note, askedNote, aloneNote(out.record), pooled, recorded ? null : r.notice].filter(Boolean).join(' ') || note, ...(out.rerouted ? { rerouted: out.rerouted } : {}),
      ...(r.output ? { output: r.output } : {}),
      ...(recorded ? { recorded } : {}),
      ...(out.record && out.record.moved ? { moved: out.record.moved } : {}),
      ...(shots ? { shots } : {}),
      ...laneTag,
    });
  }

  return {
    onMessage(msg) {
      if (asked) return;
      asked = true;
      handle(msg).catch((e) => {
        finished = true;
        say({ run: 'remote', unknown: `host error: ${e.message}` });
      });
    },
    cancel() {
      wantCancel = true;
      stopper.abort();
      fireCancel();
      return cancelSent;
    },
  };
}

module.exports = { createSuiteClient, createChannelHost, laneOf, LANE_BUSY, OUTPUT_UNREAD_NOTICE, OUTPUT_READ_MS, route, jobEnvRefusal, MERGE_ENV_KEYS, mergeRunEnv, phaseEnv, localPhaseEnv, localPhaseDropped, envDroppedLine, envDroppedRow, ENV_DROPPED_MAX, ENV_DROPPED_NAME_MAX, PHASE_ENV_KEYS, lastTotals, recordedTotals, localHalf, failingNames, failingKey, agreement, boxVerdict, fallbackOf, FALLBACK_CODES, pickRunner, missingShare, memberArch, PROBE_SETTLE_MS, runnerLoad, pickRecord, consideredOf, waitNote, transferNote, ledgerPicks, ledgerFiles, LEDGER_FILES_MAX, LEDGER_PATH_MAX, CONSIDERED_MAX, pickLine, poolNote, aloneNote, HAND_QUEUE_MS, HAND_RUN_MS, handSlackMs, handExecSlackMs, HUNG_RE, BUILD_BUDGET_MS, LOST_AFTER_MS, RECOVER_IDS_MAX };
