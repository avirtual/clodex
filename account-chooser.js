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
  'no-reading', 'no-org', 'stale', 'reset-passed', 'no-week-meter', 'no-family-meter',
]);

function familyOf(modelId) {
  const words = String(modelId == null ? '' : modelId).toLowerCase().split(/[^a-z0-9]+/);
  return words.find((w) => FAMILIES.includes(w)) || null;
}

const windowOf = (reading, name) => (reading.windows && Object.hasOwn(reading.windows, name) && reading.windows[name]) || null;
const isRejected = (w) => w.status === 'rejected';
const isMeter = (w) => !!w && (isRejected(w) || (Number.isFinite(w.utilization) && Number.isFinite(w.reset)));
const isWeekly = (name) => name === '7d' || name.startsWith('7d_');

function isSpent(w, seats) {
  return isRejected(w) || w.utilization + RESERVE_PER_SEAT * seats >= MARGIN;
}

function unknownWhy(reading, familyWindow, now) {
  if (!reading.org_id) return 'no-org';
  if (!(now - reading.as_of <= READING_MAX_AGE_S)) return 'stale';
  for (const [name, w] of Object.entries(reading.windows || {})) {
    if (isWeekly(name) && w && Number.isFinite(w.reset) && now >= w.reset) return 'reset-passed';
  }
  if (!isMeter(windowOf(reading, '7d'))) return 'no-week-meter';
  if (familyWindow && !isMeter(windowOf(reading, familyWindow))) return 'no-family-meter';
  return null;
}

function applyingWindows(reading, familyWindow) {
  const names = familyWindow ? ['7d', familyWindow] : ['7d'];
  const short = windowOf(reading, '5h');
  if (short && (isRejected(short) || short.utilization >= 1)) names.push('5h');
  return names.map((name) => [name, windowOf(reading, name)]);
}

function judge(label, readings, familyWindow, seats, now) {
  const verdict = (state, why, windows = []) => ({ label, state, why, windows });
  const own = readings.find((r) => r.account === label);
  if (!own) return { row: verdict('unknown', 'no-reading') };
  const newest = readings.reduce((best, r) => (r.as_of > best.as_of ? r : best), own);
  if (own.last_429 > own.as_of || readings.some((r) => r.last_429 > newest.as_of)) {
    return { row: verdict('out', 'refused') };
  }
  const unknown = unknownWhy(own, familyWindow, now) || unknownWhy(newest, familyWindow, now);
  if (unknown) return { row: verdict('unknown', unknown) };
  const applying = applyingWindows(newest, familyWindow);
  const windows = applying.map(([window, w]) => ({
    window, utilization: w.utilization, rejected: isRejected(w), reset: w.reset,
  }));
  const why = applying.some(([, w]) => isRejected(w)) ? 'rejected'
    : applying.some(([name, w]) => name === '5h' || isSpent(w, seats)) ? 'over-margin' : null;
  if (why) return { row: verdict('out', why, windows) };
  const familyRoom = Object.values(FAMILY_WINDOW).some((name) => {
    const w = windowOf(newest, name);
    return isMeter(w) && !isSpent(w, seats);
  });
  return { row: verdict('eligible', 'has-room', windows), familyRoom, reset: windowOf(newest, '7d').reset };
}

function chooseAccount({ pool, readings, family = null, outstanding = {}, now }) {
  const labels = [...new Set((Array.isArray(pool) ? pool : []).filter((l) => typeof l === 'string' && l))];
  if (!labels.length) return { pick: null, reason: 'no-pool', candidates: [] };
  const own = (Array.isArray(readings) ? readings : []).filter((r) => r && labels.includes(r.account));
  const groupOf = groupLabelsByOrg(own);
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
  const familyWindow = family && Object.hasOwn(FAMILY_WINDOW, family) ? FAMILY_WINDOW[family] : null;
  const judged = [...members.values()].map((group) => judge(
    group[0],
    group.map((label) => own.find((r) => r.account === label)).filter(Boolean),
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
  chooseAccount, familyOf, CODES, FAMILY_WINDOW, READING_MAX_AGE_S, MARGIN, RESERVE_PER_SEAT,
};
