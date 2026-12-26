'use strict';

const EXEC_STOP_CMD = 'stop';
const EXEC_STOP_GRACE_MS = 10 * 1000;
const EXEC_STOP_CONFIRM_MS = 10 * 1000;
const EXEC_STOP_REFUSAL = 'refused: the payload must be exactly {"seq":N}, N the run\'s number (a whole number from 1)';
const SUBMIT_MAY_HAVE_LANDED = /^(?:runner unreachable|client error)/;
const RUNNER_CANCEL_TEXT = { none: '', cancelled: '; runner job cancelled', unconfirmed: '; runner cancel not confirmed' };

function parseStopSeq(rawBody) {
  let payload;
  try { payload = JSON.parse(String(rawBody == null ? '' : rawBody).trim()); } catch { return null; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (Object.keys(payload).join() !== 'seq') return null;
  return Number.isSafeInteger(payload.seq) && payload.seq > 0 ? payload.seq : null;
}

const execRunOpen = (r) => !!r && (r.state === 'running' || r.state === 'stopping');

const execRunHeld = (owner, r) => r.state === 'running' || owner.live.has(r.seq);

function trimExecRuns(runs, cap) {
  while (runs.length > cap) {
    const i = runs.findIndex((r) => !execRunOpen(r));
    if (i < 0) return;
    runs.splice(i, 1);
  }
}

function stopRefusedBy(run, seq, live) {
  if (!run) return `no run #${seq} on this seat.`;
  if (run.state === 'stopping') return `run #${seq} is already stopping.`;
  if (run.state === 'lost') return `run #${seq} was lost at a host restart; there is nothing to stop.`;
  if (run.state !== 'running') return `run #${seq} already ended (${run.state}).`;
  if (!live) return `run #${seq}: its process already exited; the result follows when its output closes.`;
  return null;
}

function watchRunnerCancel(client) {
  let running = false;
  let submitted = false;
  let sent = false;
  let asked = false;
  let jobId = null;
  let cancels = 0;
  let verdict = null;
  const waiters = [];
  const decide = (v) => {
    if (verdict !== null) return;
    verdict = v;
    for (const fn of waiters.splice(0)) fn(v);
  };
  const run = async (opts) => {
    running = true;
    submitted = false;
    let out = null;
    const onSubmitted = (s) => {
      submitted = true;
      if (s.jobId !== jobId) verdict = null;
      jobId = s.jobId;
      opts.onSubmitted(s);
    };
    try {
      out = await client.run({ ...opts, onSubmitted });
      return out;
    } finally {
      running = false;
      if (asked && !sent) decide(submitted || !out || SUBMIT_MAY_HAVE_LANDED.test(out.unknown) ? 'unconfirmed' : 'none');
    }
  };
  const cancel = async (...args) => {
    sent = true;
    cancels += 1;
    const nth = cancels;
    let r = null;
    try {
      r = await client.cancel(...args);
      return r;
    } finally {
      if (nth === cancels) decide(r && r.ok === true ? 'cancelled' : 'unconfirmed');
    }
  };
  return {
    client: Object.create(client, { run: { value: run }, cancel: { value: cancel } }),
    ask() {
      asked = true;
      if (!running && !sent) decide('none');
    },
    verdict: () => verdict,
    whenKnown(fn) {
      if (verdict !== null) fn(verdict);
      else waiters.push(fn);
    },
  };
}

module.exports = { EXEC_STOP_CMD, EXEC_STOP_GRACE_MS, EXEC_STOP_CONFIRM_MS, EXEC_STOP_REFUSAL, RUNNER_CANCEL_TEXT, parseStopSeq, execRunOpen, execRunHeld, trimExecRuns, stopRefusedBy, watchRunnerCancel };
