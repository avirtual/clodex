'use strict';
// ipc-export.js — pure text-building for the IPC log's Export button: one
// grep-friendly line per message (ISO timestamp, badges, body with newlines
// flattened), plus the download filename. Leaf: no DOM; ipc-log.js
// keeps the capped line buffer and does the Blob/anchor download.
// NEW module — deliberately NOT in the leak-scanner's RENDERER_SCANNED_MODULES
// (that guard is for move-only extractions).

// Bound the retained buffer so a long-lived window can't grow without limit;
// at ~200 bytes/line this caps around 1MB.
const MAX_EXPORT_LINES = 5000;

const SHORT_SESSION_LEN = 8;

function shortSessionId(sid) {
  if (sid == null) return null;
  const s = String(sid);
  if (!s) return null;
  return s.length > SHORT_SESSION_LEN ? s.slice(0, SHORT_SESSION_LEN) : s;
}

function ipcRowParts(msg) {
  const m = msg || {};
  if (m.type === 'keepwarm') {
    const short = shortSessionId(m.session);
    const name = m.from != null && m.from !== '' ? String(m.from) : (short || '?');
    return { name, session: short && short !== name ? short : null, to: null };
  }
  return {
    name: m.from != null ? String(m.from) : '?',
    session: null,
    to: m.to != null ? String(m.to) : '?',
  };
}

const STATE_KINDS = new Set(['parked', 'passive', 'delivered']);

function ipcStateKind(msg) {
  const kind = msg && msg.kind;
  return STATE_KINDS.has(kind) ? kind : null;
}

const DM_MOVED_LINE = 'Direct messages are now under File ▸ Messages';
const DM_MOVED_EXPORT_HEAD = `# ${DM_MOVED_LINE}; this log does not list them`;

function ipcDmHidden(msg, dmInStore) {
  if (dmInStore !== true || !msg) return false;
  if (msg.type === 'dm') return msg.unstored !== true;
  return msg.type === 'spill' && msg.verb === 'dm';
}

function exportHeadLines({ dropped = 0, lines = 0, dmMoved = false } = {}) {
  const head = dropped > 0 ? [`# ${dropped} older message(s) dropped (buffer keeps the last ${MAX_EXPORT_LINES})`] : [];
  if (lines > 0 && dmMoved === true) head.push(DM_MOVED_EXPORT_HEAD);
  return head;
}

function formatIpcLine(msg, date) {
  const ts = (date instanceof Date ? date : new Date()).toISOString();
  const { name, session, to } = ipcRowParts(msg);
  const kind = ipcStateKind(msg);
  const body = (kind ? `[${kind}] ` : '') + (msg && msg.body != null ? String(msg.body) : '');
  // One line per message keeps the file greppable; embedded newlines become
  // literal \n so nothing is lost.
  const head = to === null ? `${name}${session ? ` (${session})` : ''}` : `${name} -> ${to}`;
  return `${ts} ${head} ${body.replace(/\r\n|\r|\n/g, '\\n')}`;
}

// Joined file content; '' for an empty log (caller skips the download).
function buildExportText(lines) {
  const list = (lines || []).filter(Boolean);
  if (!list.length) return '';
  return list.join('\n') + '\n';
}

// Local-time stamp so the filename matches what the operator's clock said.
function exportFilename(date) {
  const d = date instanceof Date ? date : new Date();
  const p = (n, w) => String(n).padStart(w || 2, '0');
  return `clodex-ipc-log-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.txt`;
}

module.exports = { MAX_EXPORT_LINES, DM_MOVED_LINE, DM_MOVED_EXPORT_HEAD, shortSessionId, ipcRowParts, ipcStateKind, ipcDmHidden, exportHeadLines, formatIpcLine, buildExportText, exportFilename };
