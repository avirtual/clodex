'use strict';

const { QUOTA_WINDOW_LABEL, fmtQuotaAge } = require('../../proxy-util');
const { DEFAULT_LABEL } = require('./account-select');

const ROW_WINDOWS = ['5h', '7d', '7d_oi'];
const MAX_SEATS = 8;
const SEATS_GAP_MS = 5000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const listOf = (v) => (Array.isArray(v) ? v : []);
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const ownAge = (reading, w, nowS) => (finite(w.as_of) != null && w.as_of < reading.as_of ? { ageS: Math.max(0, nowS - w.as_of) } : {});

function windowsOf(reading, nowS) {
  if (!reading) return [{ window: '7d', unknown: true, reset: null }];
  const held = reading.windows && typeof reading.windows === 'object' ? reading.windows : {};
  const out = [];
  for (const key of ROW_WINDOWS) {
    const w = held[key];
    if (!w || typeof w !== 'object') continue;
    const reset = finite(w.reset);
    if (reset != null && nowS >= reset) out.push({ window: key, unknown: true, reset });
    else out.push({ window: key, unknown: false, usedPct: finite(w.used_pct), status: typeof w.status === 'string' ? w.status : null, reset, ...ownAge(reading, w, nowS) });
  }
  return out;
}

function withGroupWindows(reading, readings) {
  if (!reading) return reading;
  const asOfIn = (r, key) => {
    const w = r.windows && r.windows[key];
    return w && typeof w === 'object' ? finite(w.as_of) ?? finite(r.as_of) : null;
  };
  const windows = { ...reading.windows };
  for (const key of ROW_WINDOWS.filter((k) => k.startsWith('7d_'))) {
    let best = reading;
    for (const r of readings) {
      const asOf = asOfIn(r, key);
      if (asOf != null && !(asOfIn(best, key) >= asOf)) best = r;
    }
    if (best !== reading) windows[key] = { ...best.windows[key], as_of: asOfIn(best, key) };
  }
  return { ...reading, windows };
}

function subscriptionRows({ accounts, readings, seats, now = Date.now() } = {}) {
  const nowS = now / 1000;
  const read = listOf(readings && readings.accounts);
  const groups = (readings && readings.groups) || {};
  const rows = new Map();
  const rowFor = (label) => {
    const group = Object.hasOwn(groups, label) ? `group ${groups[label]}` : `label ${label}`;
    if (!rows.has(group)) rows.set(group, { labels: [], reading: null, readings: [], seats: [] });
    return rows.get(group);
  };
  for (const a of listOf(accounts)) {
    if (a && typeof a.label === 'string') rowFor(a.label).labels.push(a.label);
  }
  for (const r of read) {
    if (!r || typeof r.account !== 'string') continue;
    const row = rowFor(r.account);
    row.readings.push(r);
    if (!row.reading || (finite(r.as_of) || 0) > (finite(row.reading.as_of) || 0)) row.reading = r;
  }
  for (const s of listOf(seats)) {
    if (s && s.type === 'claude' && typeof s.name === 'string') rowFor(s.account || DEFAULT_LABEL).seats.push(s.name);
  }
  const shown = [...rows.values()].map((row) => {
    const names = row.seats.sort();
    const asOf = row.reading ? finite(row.reading.as_of) : null;
    return {
      labels: row.labels,
      windows: windowsOf(withGroupWindows(row.reading, row.readings), nowS),
      ageS: asOf == null ? null : Math.max(0, nowS - asOf),
      seats: names.slice(0, MAX_SEATS),
      moreSeats: Math.max(0, names.length - MAX_SEATS),
    };
  });
  if (!Array.isArray(seats)) return shown;
  return shown.filter((r) => r.labels.length || r.seats.length || r.windows.some((w) => !w.unknown));
}

function resetText(reset) {
  const d = new Date(reset * 1000);
  const two = (n) => String(n).padStart(2, '0');
  return `resets ${WEEKDAYS[d.getDay()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function subscriptionView(row, seatsKnown = true) {
  const meters = row.ageS == null ? [] : row.windows.map((w) => {
    const name = (QUOTA_WINDOW_LABEL[w.window] || { long: w.window }).long;
    if (w.unknown) return { name, pct: null, text: 'unknown: no reading since the reset' };
    const used = w.usedPct == null ? 'no percentage in the reading' : `${Math.round(w.usedPct)}% used`;
    const text = w.reset == null ? used : `${used} · ${resetText(w.reset)}`;
    return { name, pct: w.usedPct, text: w.ageS == null ? text : `${text} · read ${fmtQuotaAge(w.ageS)} ago` };
  });
  const more = row.moreSeats ? `, +${row.moreSeats} more` : '';
  return {
    labels: row.labels.length ? row.labels : ['not a registered account'],
    meters,
    read: row.ageS == null ? 'no reading yet' : `read ${fmtQuotaAge(row.ageS)} ago`,
    seats: !seatsKnown ? 'seats could not be read'
      : row.seats.length ? `seats in this workspace: ${row.seats.join(', ')}${more}` : 'no seats in this workspace',
  };
}

function buildSubscriptionRow(doc, view) {
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const row = el('div', 'prefs-sub-row');
  const head = el('div', 'prefs-sub-head');
  for (const label of view.labels) head.appendChild(el('code', 'prefs-sub-label', label));
  head.appendChild(el('span', 'hint-text prefs-sub-read', view.read));
  row.appendChild(head);
  for (const m of view.meters) {
    const line = el('div', 'prefs-sub-meter');
    line.appendChild(el('span', 'prefs-sub-window', m.name));
    if (m.pct != null) {
      const bar = el('progress', 'prefs-sub-bar');
      bar.max = 100;
      bar.value = Math.min(100, Math.max(0, m.pct));
      line.appendChild(bar);
    }
    line.appendChild(el('span', 'hint-text prefs-sub-text', m.text));
    row.appendChild(line);
  }
  row.appendChild(el('div', 'hint-text prefs-sub-seats', view.seats));
  return row;
}

function createSubscriptionList({ doc, el, getReadings, listSessions, isShown, now = Date.now }) {
  let seen = null;
  let drawn = null;
  let seatsAt = 0;
  let owed = false;
  let reading = false;

  function paint() {
    if (!el) return;
    const views = seen ? subscriptionRows({ ...seen, readings: getReadings(), now: now() }).map((r) => subscriptionView(r, Array.isArray(seen.seats))) : [];
    const key = JSON.stringify(views);
    if (key === drawn) return;
    drawn = key;
    el.textContent = '';
    for (const view of views) el.appendChild(buildSubscriptionRow(doc, view));
  }

  async function readSeats() {
    const from = seen;
    reading = true;
    owed = false;
    seatsAt = now();
    try {
      const seats = await listSessions();
      if (!Array.isArray(seats)) throw new TypeError('the seat list is not a list');
      if (seen === from) seen = { ...from, seats };
    } catch {
      owed = true;
    } finally {
      reading = false;
    }
    paint();
  }

  return {
    load(accounts, seats) {
      seen = accounts ? { accounts, seats } : null;
      seatsAt = now();
      owed = !Array.isArray(seats);
      paint();
    },
    onQuota() {
      if (!seen || !isShown()) return;
      owed = true;
      paint();
    },
    tick() {
      if (!seen || !isShown()) return null;
      paint();
      return owed && !reading && now() - seatsAt >= SEATS_GAP_MS ? readSeats() : null;
    },
  };
}

module.exports = { subscriptionRows, subscriptionView, buildSubscriptionRow, createSubscriptionList };
