'use strict';

function groupLabelsByOrg(readings) {
  const byOrg = new Map();
  const out = [];
  let next = 1;
  for (const r of Array.isArray(readings) ? readings : []) {
    if (!r || typeof r.account !== 'string') continue;
    const org = typeof r.org_id === 'string' ? r.org_id : '';
    let group = org ? byOrg.get(org) : undefined;
    if (group === undefined) {
      group = next++;
      if (org) byOrg.set(org, group);
    }
    out.push([r.account, group]);
  }
  return Object.fromEntries(out);
}

const withoutHeld = (window) => {
  if (!window) return window;
  const { held: _held, ...rest } = window;
  return rest;
};

function withoutIds(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const { org_id: _org, workspace_id: _workspace, ...rest } = snapshot;
  if (rest.windows) rest.windows = Object.fromEntries(Object.entries(rest.windows).map(([k, w]) => [k, withoutHeld(w)]));
  if (rest.primary) rest.primary = withoutHeld(rest.primary);
  return rest;
}

function unlabelledNames(readings) {
  const rows = (Array.isArray(readings) ? readings : []).filter((r) => r && typeof r.account === 'string');
  const taken = new Set(rows.map((r) => r.account));
  const names = new Map();
  let n = 0;
  for (const r of rows) {
    if (r.account !== r.org_id) continue;
    do { n += 1; } while (taken.has(`unlabelled ${n}`));
    names.set(r.account, `unlabelled ${n}`);
  }
  return names;
}

function pageQuotaPayload(readings, latest) {
  const rows = (Array.isArray(readings) ? readings : []).filter((r) => r && typeof r.account === 'string');
  const groups = groupLabelsByOrg(rows);
  const names = unlabelledNames(rows);
  const accounts = [];
  const named = [];
  for (const r of rows) {
    const account = names.get(r.account) || r.account;
    accounts.push({ ...withoutIds(r), account });
    named.push([account, groups[r.account]]);
  }
  return { accounts, latest: withoutIds(latest), groups: Object.fromEntries(named) };
}

module.exports = { groupLabelsByOrg, unlabelledNames, pageQuotaPayload };
