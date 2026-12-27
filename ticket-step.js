'use strict';

const STEP_RESUMES = Object.freeze(['done', 'retry', 'reject', 'respec', 'start', 'assign', 'takeover', 'home-bypass', 'verify-release', 'merge-hold-release', 'verdict', 'merged', 'accept']);

const RETRY_WORDS = Object.freeze({
  'runner-restart': 'runner restarting', 'runner-unreachable': 'runner unreachable', 'box-build-interrupted': 'box build interrupted', 'queue-budget': 'runner busy',
});

function mergeRetryText(r) {
  return `${RETRY_WORDS[r.code] || 'no result from the runner'}, retry ${r.attempts + 1} of ${r.of}`;
}

function stepAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function stepText(step, now) {
  return step.since === null ? step.text : step.text.replace(/\([^()]*\)$/, `(${stepAge(now - step.since)})`);
}

function stepHold(t, holds, root, mark) {
  const own = holds.find((h) => h.merges.some((m) => m.ticket === t.id && m.teamRoot === root));
  if (!own && !mark) return null;
  return { state: own ? own.state : null, ref: own ? own.ref : null, since: own ? own.since : null, text: mark ? mark.text : null };
}

function readSuiteLock(root, { fs, isAlive }) {
  const dir = `${root}/.test-digest.lock`;
  let holder = null;
  try {
    const pid = Number(fs.readFileSync(`${dir}/pid`, 'utf8').trim());
    if (pid > 0 && isAlive(pid)) holder = { pid, since: fs.statSync(`${dir}/pid`).mtimeMs };
  } catch {}
  let queue = [];
  let merge = null;
  try {
    const places = fs.readdirSync(`${dir}.queue`)
      .map((name) => /^([01])-(\d{9,})-(\d+)$/.exec(name)).filter(Boolean)
      .map(([name, rank, seq, pid]) => ({ name, rank: Number(rank), seq: Number(seq), pid: Number(pid) }))
      .sort((a, b) => a.rank - b.rank || a.seq - b.seq || a.pid - b.pid)
      .filter((p) => isAlive(p.pid));
    queue = places.map((p) => p.pid);
    const first = places.find((p) => p.rank === 0 && !(holder && holder.pid === p.pid));
    if (first) merge = { pid: first.pid, since: fs.statSync(`${dir}.queue/${first.name}/pid`).mtimeMs };
  } catch (e) {
    if (!e || e.code !== 'ENOENT') queue = null;
  }
  return { holder, queue, merge };
}

function suiteStep(t, vp, lock, step) {
  const { holder, queue } = lock || { holder: null, queue: [] };
  const pid = t.runnerPid;
  const run = t.boxRetry && t.boxRetry.run;
  if (!pid && run && run.state === 'queued') return step('suite-wait', 'checking: waiting for the suite', run.since);
  if (!pid) return step('checking', 'checking: suite running', vp.since);
  if (holder && holder.pid === pid) return step('checking', 'checking: suite running', Math.max(holder.since, vp.since || 0));
  const at = queue ? queue.indexOf(pid) : -1;
  if (at === -1 && (!holder || t.staging)) return step('checking', 'checking: suite running', vp.since);
  const ahead = at === -1 ? 0 : at + (holder ? 1 : 0);
  return step('suite-wait', `checking: waiting for the suite${ahead ? `, ${ahead} run${ahead === 1 ? '' : 's'} ahead` : ''}`, vp.since);
}

function queuedSince(t) {
  const retry = (Array.isArray(t.events) ? t.events : []).filter((e) => e && e.kind === 'retry').pop();
  return Math.max(...[t.reviewedAt, retry && retry.at].filter(Number.isFinite));
}

function mergeStep(t, hold, lock, step) {
  const state = hold ? hold.state : null;
  const cause = /^merge unverified: (.+)$/s.exec((hold && hold.text) || '');
  const unverified = step('merge-unverified', `merge not verified${cause ? `: ${cause[1]}` : ''}`, (hold && hold.since) || (t.mergeHold || {}).since);
  if (state === 'unverified') return unverified;
  if (t.mergeWaiting === 'trunk-held' && (state === null || state === 'claimed')) {
    const { ref, ticket, team } = t.mergeWaitingHold || {};
    const other = ticket && team && t.team && team !== t.team ? ` of team ${team}` : '';
    const on = ticket ? `${ticket}${other}'s ${(t.mergeWaitingHold || {}).live ? 'merge, which is being verified' : 'unverified merge'}` : `an unverified merge on ${String(ref || 'the trunk').replace(/^refs\/heads\//, '')}`;
    return step('merge-held', `accepted: waiting on ${on}`, (t.mergeWaitingHold || {}).since);
  }
  const r = t.mergeRetry;
  const again = r ? mergeRetryText(r) : null;
  if (state === 'verifying' || t.mergeWaiting === 'merging') {
    if (again) return step('merge-verifying', `merged: ${again}`, r.since);
    return step('merge-verifying', `merged: verifying on ${(hold && hold.ref) || 'the trunk'}`, t.mergeWaiting === 'merging' ? t.lastActivityAt : hold.since);
  }
  if (state === 'claimed') return step('merging', 'accepted: merging', hold.since);
  if (t.mergeWaiting === 'testing-candidate' && again) return step('merge-testing', `accepted: ${again}`, r.since);
  if (t.mergeWaiting === 'testing-candidate' && lock && lock.merge) return step('merge-testing', 'accepted: waiting for the suite lock', lock.merge.since);
  const [withId] = ((t.mergeCandidate || {}).batch || {}).tickets || [];
  if (t.mergeWaiting === 'testing-candidate' && withId && withId !== t.id) return step('merge-testing', `accepted: tested together with ${withId}`, t.lastActivityAt);
  if (t.mergeWaiting === 'testing-candidate') return step('merge-testing', 'accepted: testing its merge', t.lastActivityAt);
  const ahead = t.mergeWaiting === 'queued' && t.mergeWaitingHold;
  if (ahead && ahead.ticket) return step('merge-queued', `accepted: waiting on ${ahead.ticket}${ahead.team && t.team && ahead.team !== t.team ? ` of team ${ahead.team}` : ''}'s merge`, queuedSince(t));
  if (t.mergeWaiting) return step('merge-queued', t.mergeWaiting === 'suite-in-flight' ? 'accepted: waiting for the suite lock' : 'accepted: merge queued', queuedSince(t));
  return t.mergeError === 'unverified' ? unverified : null;
}

function lastEscalation(t) {
  const last = (Array.isArray(t.events) ? t.events : []).filter((e) => e && (e.kind === 'escalated' || STEP_RESUMES.includes(e.kind))).pop();
  return last && last.kind === 'escalated' ? last : null;
}

function stoppedAt(t) {
  const last = lastEscalation(t);
  const at = last ? last.at : null;
  if (t.verifyHold) return t.boxRetry ? null : { step: t.verifyHold.step || 'verify', at: t.verifyHold.at || at };
  if (t.mergeError) return { step: `merge: ${t.mergeError}`, at };
  if (!last) return null;
  return t.verifyPhase && t.verifyPhase.since > at ? null : { step: last.step || 'the loop', at };
}

function ticketStep(t, hold, lock, now) {
  const step = (code, text, since = null) => {
    const at = Number.isFinite(since) && since > 0 ? since : null;
    return { code, text: at === null ? text : `${text} (${stepAge(now - at)})`, since: at };
  };
  const stopped = (stop) => step('stopped', `stopped: needs the lead (${stop.step})`, stop.at);
  if (!t || (t.state !== 'open' && t.state !== 'done')) return null;
  if (t.state === 'open') {
    const unstarted = 'startedAt' in t && t.startedAt == null && !t.role && !(t.worktree && t.worktree.path);
    if (!t.assignee || t.parked || t.undeliveredAt || unstarted) return null;
    const last = lastEscalation(t);
    if (last) return stopped({ step: last.step || 'the loop', at: last.at });
    const round = Number(t.reworkRound) || 0;
    return round ? step('rework', `rework, round ${round}`) : step('working', 'working');
  }
  if (t.closedOut) return step('done', 'done');
  const merge = mergeStep(t, hold, lock, step);
  if (merge) return merge;
  const stop = stoppedAt(t);
  if (stop) return stopped(stop);
  if (!t.loopStep && Number.isFinite(t.mergedAt) && t.mergedAt > (Number(t.closedAt) || 0)) return step('stopped', 'stopped: merged, close-out needs the lead', t.mergedAt);
  const vp = t.verifyPhase && typeof t.verifyPhase === 'object' ? t.verifyPhase : null;
  if (t.loopStep === 'verify' || t.loopStep === 'review') {
    if (vp && vp.phase === 'suite') return suiteStep(t, vp, lock, step);
    if (t.loopStep === 'review' || vp) return step('review', `in review, round ${(Number(t.reviewRound) || 0) + 1}${t.suiteAfterAccept ? ', suite after ACCEPT' : ''}`, (vp && vp.since) || t.lastActivityAt);
    if (t.suiteAfterAccept) return step('review', 'checking: its review comes next', t.lastActivityAt);
    return step('suite-wait', 'checking: waiting for the suite', t.lastActivityAt);
  }
  return step('done', 'done');
}

module.exports = { ticketStep, stepText, stepHold, readSuiteLock, mergeRetryText };
