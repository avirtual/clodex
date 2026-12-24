'use strict';

const STEP_RESUMES = Object.freeze(['done', 'retry', 'reject', 'respec', 'start', 'assign', 'takeover', 'home-bypass', 'verify-release', 'merge-hold-release', 'verdict', 'merged', 'accept']);

const RETRY_WORDS = Object.freeze({
  'runner-restart': 'runner restarting', 'runner-unreachable': 'runner unreachable', 'box-build-interrupted': 'box build interrupted', 'queue-budget': 'runner busy',
});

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
  try {
    queue = fs.readdirSync(`${dir}.queue`)
      .map((name) => /^([01])-(\d{9,})-(\d+)$/.exec(name)).filter(Boolean)
      .map(([, rank, seq, pid]) => ({ rank: Number(rank), seq: Number(seq), pid: Number(pid) }))
      .sort((a, b) => a.rank - b.rank || a.seq - b.seq || a.pid - b.pid)
      .map((p) => p.pid).filter((pid) => isAlive(pid));
  } catch (e) {
    if (!e || e.code !== 'ENOENT') queue = null;
  }
  return { holder, queue };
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

function mergeStep(t, hold, step) {
  const state = hold ? hold.state : null;
  const cause = /^merge unverified: (.+)$/s.exec((hold && hold.text) || '');
  const unverified = step('merge-unverified', `merge not verified${cause ? `: ${cause[1]}` : ''}`);
  if (state === 'unverified') return unverified;
  if (t.mergeWaiting === 'trunk-held' && (state === null || state === 'claimed')) {
    const { ref, ticket, team } = t.mergeWaitingHold || {};
    const other = ticket && team && t.team && team !== t.team ? ` of team ${team}` : '';
    const on = ticket ? `${ticket}${other}'s ${(t.mergeWaitingHold || {}).live ? 'merge, which is being verified' : 'unverified merge'}` : `an unverified merge on ${String(ref || 'the trunk').replace(/^refs\/heads\//, '')}`;
    return step('merge-held', `accepted: waiting on ${on}`, t.lastActivityAt);
  }
  const r = t.mergeRetry;
  const again = r ? `${RETRY_WORDS[r.code] || 'no result from the runner'}, retry ${r.attempts + 1} of ${r.of}` : null;
  if (state === 'verifying' || t.mergeWaiting === 'merging') {
    if (again) return step('merge-verifying', `merged: ${again}`, r.since);
    return step('merge-verifying', `merged: verifying on ${(hold && hold.ref) || 'the trunk'}`, t.mergeWaiting === 'merging' ? t.lastActivityAt : hold.since);
  }
  if (state === 'claimed') return step('merging', 'accepted: merging');
  if (t.mergeWaiting === 'testing-candidate' && again) return step('merge-testing', `accepted: ${again}`, r.since);
  const [withId] = ((t.mergeCandidate || {}).batch || {}).tickets || [];
  if (t.mergeWaiting === 'testing-candidate' && withId && withId !== t.id) return step('merge-testing', `accepted: tested together with ${withId}`, t.lastActivityAt);
  if (t.mergeWaiting === 'testing-candidate') return step('merge-testing', 'accepted: testing its merge', t.lastActivityAt);
  const ahead = t.mergeWaiting === 'queued' && t.mergeWaitingHold;
  if (ahead && ahead.ticket) return step('merge-queued', `accepted: waiting on ${ahead.ticket}${ahead.team && t.team && ahead.team !== t.team ? ` of team ${ahead.team}` : ''}'s merge`);
  if (t.mergeWaiting) return step('merge-queued', 'accepted: merge queued');
  return t.mergeError === 'unverified' ? unverified : null;
}

function lastEscalation(t) {
  const last = (Array.isArray(t.events) ? t.events : []).filter((e) => e && (e.kind === 'escalated' || STEP_RESUMES.includes(e.kind))).pop();
  return last && last.kind === 'escalated' ? last : null;
}

function stoppedAt(t) {
  if (t.verifyHold) return t.boxRetry ? null : t.verifyHold.step || 'verify';
  if (t.mergeError) return `merge: ${t.mergeError}`;
  const last = lastEscalation(t);
  if (!last) return null;
  return t.verifyPhase && t.verifyPhase.since > last.at ? null : last.step || 'the loop';
}

function ticketStep(t, hold, lock, now) {
  const step = (code, text, since = null) => {
    const at = Number.isFinite(since) && since > 0 ? since : null;
    return { code, text: at === null ? text : `${text} (${stepAge(now - at)})`, since: at };
  };
  const stopped = (at) => step('stopped', `stopped: needs the lead (${at})`);
  if (!t || (t.state !== 'open' && t.state !== 'done')) return null;
  if (t.state === 'open') {
    const unstarted = 'startedAt' in t && t.startedAt == null && !t.role && !(t.worktree && t.worktree.path);
    if (!t.assignee || t.parked || t.undeliveredAt || unstarted) return null;
    const last = lastEscalation(t);
    if (last) return stopped(last.step || 'the loop');
    const round = Number(t.reworkRound) || 0;
    return round ? step('rework', `rework, round ${round}`) : step('working', 'working');
  }
  if (t.closedOut) return step('done', 'done');
  const merge = mergeStep(t, hold, step);
  if (merge) return merge;
  const stop = stoppedAt(t);
  if (stop) return stopped(stop);
  const vp = t.verifyPhase && typeof t.verifyPhase === 'object' ? t.verifyPhase : null;
  if (t.loopStep === 'verify' || t.loopStep === 'review') {
    if (vp && vp.phase === 'suite') return suiteStep(t, vp, lock, step);
    if (t.loopStep === 'review' || vp) return step('review', `in review, round ${(Number(t.reviewRound) || 0) + 1}${t.suiteAfterAccept ? ', suite after ACCEPT' : ''}`, (vp && vp.since) || t.lastActivityAt);
    if (t.suiteAfterAccept) return step('review', 'checking: its review comes next', t.lastActivityAt);
    return step('suite-wait', 'checking: waiting for the suite', t.lastActivityAt);
  }
  return step('done', 'done');
}

module.exports = { ticketStep, stepText, stepHold, readSuiteLock };
