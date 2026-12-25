'use strict';

const LISTEN_WAIT_MS = 10000;

const LISTEN_FAILURES = Object.freeze({
  EADDRINUSE: 'port already in use',
  EACCES: 'permission denied',
  EADDRNOTAVAIL: 'address not available on this machine',
  ENOTFOUND: 'address not found',
  ERR_SOCKET_BAD_PORT: 'not a valid port',
});

function listenFailure(err) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]+$/.test(err.code) ? err.code : null;
  if (!code) return 'could not listen';
  return LISTEN_FAILURES[code] || `could not listen: ${code}`;
}

function peerWireAsked({ server, error, port }) {
  if (!server) {
    if (!error) return null;
    return { name: 'peer wire', port, settled: Promise.resolve({ listening: false, reason: 'its token could not be read' }) };
  }
  const settled = server.start().then(() => (server.running
    ? { listening: true, port: server.port, refusing: server.refusing }
    : { listening: false, reason: 'stopped before it was listening' }));
  return { name: 'peer wire', port: server.port, settled };
}

function webAsked({ port, webHost, error }) {
  return { name: 'web', port, settled: webHost ? webHost.listened : Promise.resolve({ listening: false, error }) };
}

function listenerRow({ name, port }, answer) {
  const row = { name, port: answer.port || port, listening: answer.listening === true };
  if (!row.listening) row.reason = answer.reason || listenFailure(answer.error);
  if (answer.refusing === true) row.refusing = true;
  return row;
}

function awaitListeners(asked, { ms = LISTEN_WAIT_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  return Promise.all(asked.filter(Boolean).map((one) => new Promise((resolve) => {
    const timer = setTimer(() => resolve(listenerRow(one, { listening: false, reason: 'timeout' })), ms);
    const settle = (answer) => { clearTimer(timer); resolve(listenerRow(one, answer)); };
    one.settled.then(settle, (error) => settle({ listening: false, error }));
  })));
}

function restoreRow(workspace, rows) {
  const list = (rows || []).filter(Boolean);
  const failed = list.filter((r) => r.failed).length;
  const asleep = list.filter((r) => r.archived || r.exited).length;
  return { workspace, restored: list.length - failed - asleep, failed };
}

function notRestoredRow(workspace, error) {
  return { workspace, restored: 0, failed: 0, error };
}

function buildStartupReport({ engine, signals, listeners, restore }) {
  const report = { engine: !!engine, signals: !!signals, listeners };
  const web = listeners.find((l) => l.name === 'web');
  if (web) {
    report.web = { listening: web.listening };
    if (web.reason) report.web.reason = web.reason;
    if (web.refusing) report.web.refusing = true;
  }
  report.restore = restore;
  report.complete = report.engine && report.signals && listeners.every((l) => l.listening && !l.refusing);
  return report;
}

function listenerText({ name, port, listening, reason, refusing }) {
  if (!listening) return `${name} not listening on ${port} (${reason})`;
  if (refusing) return `${name} on ${port} answers 503 (no token on a non-loopback address)`;
  return `${name} on ${port}`;
}

function listenersText(listeners) {
  return listeners.length ? listeners.map(listenerText).join(', ') : 'no listeners asked for';
}

function restoreText(restore) {
  if (!restore) return ['restore still running'];
  const sum = (key) => restore.reduce((n, r) => n + r[key], 0);
  const restored = sum('restored');
  const failed = sum('failed');
  const parts = [`${restored} session${restored === 1 ? '' : 's'} restored${failed ? ` (${failed} failed)` : ''}`];
  const skipped = restore.filter((r) => r.error);
  if (skipped.length) {
    const why = [...new Set(skipped.map((r) => r.error))].join(', ');
    parts.push(`${skipped.length} workspace${skipped.length === 1 ? '' : 's'} not restored (${why})`);
  }
  return parts;
}

function startupLine(report) {
  const parts = [];
  if (!report.engine) parts.push('engine not up');
  if (!report.signals) parts.push('signal handlers not installed');
  parts.push(listenersText(report.listeners), ...restoreText(report.restore));
  return `startup ${report.complete ? 'complete' : 'incomplete'} — ${parts.join(', ')}`;
}

module.exports = {
  LISTEN_WAIT_MS, listenFailure, peerWireAsked, webAsked, awaitListeners,
  restoreRow, notRestoredRow, buildStartupReport, startupLine, listenersText, restoreText,
};
