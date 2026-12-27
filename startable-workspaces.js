'use strict';

const START = 'start';
const ARCHIVED = 'archived';
const EXITED = 'exited';
const NO_TYPE = 'no type';
const DISCOVERED_WHEN = 'CLODEX_WORKSPACES is unset or empty';

function startFateOf(record) {
  if (record.archivedAt) return ARCHIVED;
  if (record.exitedAt) return EXITED;
  if (!record.type) return NO_TYPE;
  return START;
}

function recordsIn(records, id, defaultId) {
  return (records || []).filter((r) => r && (r.workspaceId || defaultId) === id);
}

function startableIn(records, id, defaultId) {
  return recordsIn(records, id, defaultId).filter((r) => startFateOf(r) === START);
}

function workspacesToStart({ value, records, workspaces, defaultId }) {
  if (value !== undefined && value !== '') {
    const ids = [...new Set(value.split(',').map((s) => s.trim()).filter(Boolean))];
    return { ids, source: 'configured', skipped: [] };
  }
  const recorded = [...new Set((workspaces || []).filter((w) => w && w.id).map((w) => w.id))];
  const known = new Set([defaultId, ...recorded]);
  const used = new Set((records || []).filter(Boolean).map((r) => r.workspaceId || defaultId));
  return {
    ids: [defaultId, ...recorded.filter((id) => id !== defaultId && startableIn(records, id, defaultId).length)],
    source: 'discovered',
    skipped: [...used].filter((id) => !known.has(id)).map((id) => ({ id, sessions: recordsIn(records, id, defaultId).length })),
  };
}

function sessionCount(n) {
  return `${n} session${n === 1 ? '' : 's'}`;
}

module.exports = {
  START, ARCHIVED, EXITED, NO_TYPE, startFateOf, recordsIn, startableIn, workspacesToStart, sessionCount, DISCOVERED_WHEN,
};
