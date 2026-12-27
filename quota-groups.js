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

function withoutIds(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const { org_id: _org, workspace_id: _workspace, ...rest } = snapshot;
  return rest;
}

function pageQuotaPayload(readings, latest) {
  const rows = (Array.isArray(readings) ? readings : []).filter((r) => r && typeof r.account === 'string');
  const groups = groupLabelsByOrg(rows);
  const taken = new Set(rows.map((r) => r.account));
  let n = 0;
  const nameFor = (r) => {
    if (r.account !== r.org_id) return r.account;
    do { n += 1; } while (taken.has(`unlabelled ${n}`));
    return `unlabelled ${n}`;
  };
  const accounts = [];
  const named = [];
  for (const r of rows) {
    const account = nameFor(r);
    accounts.push({ ...withoutIds(r), account });
    named.push([account, groups[r.account]]);
  }
  return { accounts, latest: withoutIds(latest), groups: Object.fromEntries(named) };
}

module.exports = { groupLabelsByOrg, pageQuotaPayload };
