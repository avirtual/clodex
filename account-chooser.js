'use strict';

const { groupLabelsByOrg } = require('./quota-groups');

const READING_MAX_AGE_S = 6 * 3600;
const MARGIN = 0.95;
const RESERVE_PER_SEAT = 0.005;
const FAMILIES = Object.freeze(['fable', 'opus', 'sonnet', 'haiku']);
const FAMILY_WINDOW = Object.freeze({ fable: '7d_oi' });
const CODES = Object.freeze([
  'no-pool', 'none-eligible', 'only', 'only-eligible', 'family-spent', 'earliest-reset', 'pool-order',
  'has-room',
  'refused', 'rejected', 'over-margin',
  'no-reading', 'no-org', 'stale', 'reset-passed', 'no-week-meter', 'no-family-meter', 'family-stale',
]);

function familyOf(modelId) {
  const words = String(modelId == null ? '' : modelId).toLowerCase().split(/[^a-z0-9]+/);
  return words.find((w) => FAMILIES.includes(w)) || null;
}

const familyWindowOf = (family) => (family && Object.hasOwn(FAMILY_WINDOW, family) ? FAMILY_WINDOW[family] : null);
const windowOf = (reading, name) => (reading.windows && Object.hasOwn(reading.windows, name) && reading.windows[name]) || null;
const isRejected = (w) => w.status === 'rejected';
const isMeter = (w) => !!w && (isRejected(w) || (Number.isFinite(w.utilization) && Number.isFinite(w.reset)));
const isWeekly = (name) => name === '7d' || name.startsWith('7d_');
const isFresh = (reading, w, now) => now - (Number.isFinite(w.as_of) ? w.as_of : reading.as_of) <= READING_MAX_AGE_S;

function newestWindow(readings, name, now) {
  let best = null;
  for (const r of readings) {
    const w = windowOf(r, name);
    if (!w || (Number.isFinite(w.reset) && now >= w.reset)) continue;
    const asOf = Number.isFinite(w.as_of) ? w.as_of : r.as_of;
    if (!best || asOf > best.as_of) best = { ...w, as_of: asOf };
  }
  return best;
}

function withFamilyWindows(reading, readings, now) {
  const windows = { ...reading.windows };
  for (const name of Object.values(FAMILY_WINDOW)) {
    const w = newestWindow(readings, name, now);
    if (w) windows[name] = w;
  }
  return { ...reading, windows };
}

function isSpent(w, seats) {
  return isRejected(w) || w.utilization + RESERVE_PER_SEAT * seats >= MARGIN;
}

const countsShort = (w) => !!w && (isRejected(w) || w.utilization >= 1);

function isRefusedWhole(reading, familyWindow) {
  if (reading.status !== 'rejected') return false;
  return !Object.values(FAMILY_WINDOW).some((name) => {
    const w = name === familyWindow ? null : windowOf(reading, name);
    return !!w && !w.held && isRejected(w);
  });
}

function unknownWhy(reading, familyWindow, now) {
  if (!reading.org_id) return 'no-org';
  if (!(now - reading.as_of <= READING_MAX_AGE_S)) return 'stale';
  for (const [name, w] of Object.entries(reading.windows || {})) {
    if (!w || !Number.isFinite(w.reset) || now < w.reset) continue;
    if (isWeekly(name) || (name === '5h' && countsShort(w))) return 'reset-passed';
  }
  if (!isMeter(windowOf(reading, '7d'))) return 'no-week-meter';
  if (familyWindow && !isMeter(windowOf(reading, familyWindow))) return 'no-family-meter';
  if (familyWindow && !isFresh(reading, windowOf(reading, familyWindow), now)) return 'family-stale';
  return null;
}

function applyingWindows(reading, familyWindow) {
  const names = familyWindow ? ['7d', familyWindow] : ['7d'];
  if (countsShort(windowOf(reading, '5h'))) names.push('5h');
  return names.map((name) => [name, windowOf(reading, name)]);
}

function isRefusedSince(r, reading, familyWindow) {
  return r.last_429 > reading.as_of || (r.last_429 > 0 && isRefusedWhole(reading, familyWindow));
}

function isUsable(reading, view, familyWindow, now) {
  return !isRefusedSince(reading, reading, familyWindow) && !isRefusedWhole(reading, familyWindow)
    && !unknownWhy(view, familyWindow, now);
}

function judge(group, own, kin, familyWindow, seats, now) {
  const readingOf = (name) => own.find((r) => r.account === name);
  const readings = group.map(readingOf).filter(Boolean);
  const viewOf = (reading) => withFamilyWindows(reading, kin, now);
  const label = group.find((name) => readingOf(name) && isUsable(readingOf(name), viewOf(readingOf(name)), familyWindow, now)) || group[0];
  const verdict = (state, why, windows = []) => ({ label, state, why, windows });
  const standing = readingOf(label);
  if (!standing) return { row: verdict('unknown', 'no-reading') };
  const newest = readings.reduce((best, r) => (r.as_of > best.as_of ? r : best), standing);
  if (isRefusedSince(standing, standing, familyWindow) || readings.some((r) => isRefusedSince(r, newest, familyWindow))) {
    return { row: verdict('out', 'refused') };
  }
  const view = viewOf(newest);
  const unknown = unknownWhy(viewOf(standing), familyWindow, now) || unknownWhy(view, familyWindow, now);
  if (unknown) return { row: verdict('unknown', unknown) };
  const applying = applyingWindows(view, familyWindow);
  const windows = applying.map(([window, w]) => ({
    window, utilization: w.utilization, rejected: isRejected(w), reset: w.reset,
  }));
  const rejected = isRefusedWhole(newest, familyWindow) || applying.some(([, w]) => isRejected(w));
  const why = rejected ? 'rejected'
    : applying.some(([name, w]) => name === '5h' || isSpent(w, seats)) ? 'over-margin' : null;
  if (why) return { row: verdict('out', why, windows) };
  const familyRoom = Object.values(FAMILY_WINDOW).some((name) => {
    const w = windowOf(view, name);
    return isMeter(w) && isFresh(view, w, now) && !isSpent(w, seats);
  });
  return { row: verdict('eligible', 'has-room', windows), familyRoom, reset: windowOf(view, '7d').reset };
}

function isRejectedReading(reading, family) {
  const familyWindow = familyWindowOf(family);
  return isRefusedWhole(reading, familyWindow)
    || applyingWindows(reading, familyWindow).some(([, w]) => !!w && !w.held && isRejected(w));
}

function chooseAccount({ pool, readings, family = null, outstanding = {}, now }) {
  const labels = [...new Set((Array.isArray(pool) ? pool : []).filter((l) => typeof l === 'string' && l))];
  if (!labels.length) return { pick: null, reason: 'no-pool', candidates: [] };
  const all = (Array.isArray(readings) ? readings : []).filter((r) => r && typeof r.account === 'string');
  const own = all.filter((r) => labels.includes(r.account));
  const groupOf = groupLabelsByOrg(own);
  const subscriptionOf = groupLabelsByOrg(all);
  const kinOf = (group) => {
    const wanted = new Set(group.filter((l) => Object.hasOwn(subscriptionOf, l)).map((l) => subscriptionOf[l]));
    return all.filter((r) => wanted.has(subscriptionOf[r.account]));
  };
  const members = new Map();
  for (const label of labels) {
    const key = Object.hasOwn(groupOf, label) ? groupOf[label] : label;
    if (!members.has(key)) members.set(key, []);
    members.get(key).push(label);
  }
  const seatsOf = (label) => {
    const n = outstanding && Object.hasOwn(outstanding, label) ? outstanding[label] : 0;
    return n > 0 ? n : 0;
  };
  const familyWindow = familyWindowOf(family);
  const judged = [...members.values()].map((group) => judge(
    group,
    own,
    kinOf(group),
    familyWindow,
    group.reduce((sum, label) => sum + seatsOf(label), 0),
    now,
  ));
  const candidates = judged.map((j) => j.row);
  const eligible = judged.filter((j) => j.row.state === 'eligible');
  if (!eligible.length) return { pick: null, reason: 'none-eligible', candidates };
  const familyRank = (j) => (!familyWindow && j.familyRoom ? 1 : 0);
  const [best, next] = eligible.sort((a, b) => familyRank(a) - familyRank(b) || a.reset - b.reset);
  const reason = !next ? (judged.length === 1 ? 'only' : 'only-eligible')
    : familyRank(best) !== familyRank(next) ? 'family-spent'
      : best.reset !== next.reset ? 'earliest-reset' : 'pool-order';
  return { pick: best.row.label, reason, candidates };
}

module.exports = {
  chooseAccount, familyOf, familyWindowOf, isFresh, isRejectedReading, newestWindow, CODES, FAMILY_WINDOW, READING_MAX_AGE_S, MARGIN, RESERVE_PER_SEAT,
};
