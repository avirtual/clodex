'use strict';

const fs = require('fs');
const path = require('path');
const { DEFAULT_WORKSPACE_ID } = require('./catalogs');
const { countPending } = require('./pending-store');
const { movedAsideAt, isPlainObject } = require('./store-json');
const {
  ARCHIVED, EXITED, NO_TYPE, startFateOf, recordsIn, startableIn, workspacesToStart, sessionCount, DISCOVERED_WHEN,
} = require('./startable-workspaces');

function readList(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error(`${file} could not be read (${e.code || e.message})`);
  }
  let value;
  try { value = JSON.parse(text); } catch { throw new Error(`${file} could not be parsed`); }
  if (!Array.isArray(value)) throw new Error(`${file} does not hold a list`);
  return value.filter(Boolean);
}

const isSessionList = (v) => Array.isArray(v) && (!v.length || v.some(isPlainObject));

function restoredSessions(userDataPath) {
  const file = path.join(userDataPath, 'sessions.json');
  const records = readList(file);
  if (records) return { notes: [], records };
  const none = { notes: [], records: [] };
  const backup = `${file}.bak`;
  let backupAt;
  try {
    backupAt = fs.statSync(backup).mtime.getTime();
    if (!fs.readdirSync(userDataPath).some((name) => movedAsideAt(file, name) > backupAt)) return none;
  } catch (e) {
    if (e.code === 'ENOENT' && backupAt === undefined) return none;
    throw new Error(`sessions.json is missing and its folder or backup could not be checked (${e.code || 'no error code'})`);
  }
  let value = null;
  try { value = JSON.parse(fs.readFileSync(backup, 'utf8')); } catch {}
  if (!isSessionList(value)) {
    return { notes: ['session list: sessions.json is missing after damage and the backup cannot be used; nothing would be restored'], records: [] };
  }
  return {
    notes: [`session list: sessions.json is missing after damage; a start restores the backup written ${new Date(backupAt).toISOString()}`],
    records: value.filter(isPlainObject),
  };
}

function ruleLine({ ids, source }) {
  if (source === 'discovered') return `rule: ${DISCOVERED_WHEN}: default first, then every workspace with a session to start`;
  if (!ids.length) return 'rule: CLODEX_WORKSPACES is set but names no workspace: nothing starts';
  return `rule: CLODEX_WORKSPACES is set: exactly ${ids.join(', ')}`;
}

function startableLines({ value, records, workspaces, reminders, parkedFor, now, defaultId = DEFAULT_WORKSPACE_ID }) {
  const plan = workspacesToStart({ value, records, workspaces, defaultId });
  const lines = [ruleLine(plan)];
  for (const id of plan.ids) {
    const all = recordsIn(records, id, defaultId);
    const starting = startableIn(records, id, defaultId);
    const down = (fate) => all.filter((r) => startFateOf(r) === fate).length;
    const names = new Set(starting.map((r) => r.name));
    const parked = [...names].reduce((n, name) => n + parkedFor(name), 0);
    const due = reminders.filter((r) => names.has(r.agent) && typeof r.nextFireAt === 'number' && r.nextFireAt <= now).length;
    const record = workspaces.find((w) => w.id === id);
    lines.push(
      `workspace ${id}${record && record.name ? ` ${JSON.stringify(record.name)}` : ''}: ${sessionCount(starting.length)} to start`,
      ...starting.map((r) => `  ${r.name} (${r.type})`),
      `  staying down: ${down(ARCHIVED)} archived, ${down(EXITED)} exited, ${down(NO_TYPE)} with no type`,
      `  waiting for the sessions to start: ${parked} parked ${parked === 1 ? 'delivery' : 'deliveries'}, ${due} due reminder${due === 1 ? '' : 's'}`,
    );
  }
  const orphans = new Set(plan.skipped.map((s) => s.id));
  for (const id of new Set(records.map((r) => r.workspaceId || defaultId))) {
    if (plan.ids.includes(id)) continue;
    const why = orphans.has(id) ? 'it has no workspace record'
      : plan.source === 'configured' ? 'CLODEX_WORKSPACES does not name it' : 'none of them would start';
    lines.push(`workspace ${id} is not started: ${sessionCount(recordsIn(records, id, defaultId).length)} (${why})`);
  }
  return lines;
}

function printStartable({ value, userDataPath, home, now = Date.now(), say, complain }) {
  let lines;
  try {
    const sessions = restoredSessions(userDataPath);
    const pendingRoot = path.join(home, 'pending');
    lines = [...sessions.notes, ...startableLines({
      value,
      records: sessions.records,
      workspaces: readList(path.join(userDataPath, 'workspaces.json')) || [],
      reminders: readList(path.join(userDataPath, 'reminders.json')) || [],
      parkedFor: (name) => countPending(pendingRoot, name, { rehome: false }),
      now,
    })];
  } catch (e) {
    complain(`clodex: ${e.message}`);
    return 1;
  }
  [`data folder: ${userDataPath}`, ...lines].forEach((line) => say(line));
  return 0;
}

module.exports = { printStartable, startableLines };
