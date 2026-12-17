#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createOperatorClients } = require('../operator-clients');
const { createTeamManifest } = require('../team-manifest');

const USAGE = 'usage: operator-client.js --registry <dir> list | create <label> | grant <id> <team> <verb,verb> | ungrant <id> <team> | records <id> <scope,scope> | inbox <id> on|off | revoke <id>';

function csv(s) {
  return String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
}

function fmt(c) {
  const grants = c.grants.map((g) => `${g.team}=${g.verbs.join(',')}${g.gone ? '(team no longer exists)' : ''}`).join(' ') || '-';
  const records = c.records.join(',') || '-';
  return `${c.id}\t${c.revoked == null ? 'active' : 'revoked'}\t${JSON.stringify(c.label)}\tgrants: ${grants}\trecords: ${records}\tinbox: ${c.inbox ? 'on' : 'off'}`;
}

function run(argv, io = {}) {
  const out = io.out || ((s) => process.stdout.write(s + '\n'));
  const err = io.err || ((s) => process.stderr.write(s + '\n'));
  const args = argv.slice();
  const i = args.indexOf('--registry');
  if (i < 0 || !args[i + 1]) { err(USAGE); return 2; }
  const dir = path.resolve(args[i + 1]);
  args.splice(i, 2);
  const [verb, ...rest] = args;
  let st;
  try { st = fs.statSync(dir); } catch { st = null; }
  if (!st || !st.isDirectory()) { err(`registry dir not found: ${dir}`); return 1; }
  const { teamIdentity } = createTeamManifest({ fs, clodexHome: dir });
  const clients = createOperatorClients({ dir, fs, crypto, identityOf: teamIdentity });
  const fail = (r) => { err(r.error); return 1; };
  const need = (n) => rest.length === n || (err(USAGE), false);

  if (verb === 'list') {
    if (!need(0)) return 2;
    clients.list().forEach((c) => out(fmt(c)));
    return 0;
  }
  if (verb === 'create') {
    if (!need(1)) return 2;
    const r = clients.create({ label: rest[0] });
    if (!r.ok) return fail(r);
    out(`id: ${r.id}`);
    out(`token: ${r.token}`);
    err('this token is shown once and is not stored; keep it now');
    return 0;
  }
  if (verb === 'grant') {
    if (!need(3)) return 2;
    const [id, team, verbs] = rest;
    const cur = clients.list().find((c) => c.id === id);
    if (!cur) { err('no such client'); return 1; }
    const list = csv(verbs);
    if (!list.length) { err('verbs must not be empty'); return 1; }
    const grants = cur.grants.filter((g) => g.team !== team).map(({ team: t, verbs: v }) => ({ team: t, verbs: v })).concat([{ team, verbs: list, rebind: true }]);
    const r = clients.setGrants(id, grants);
    if (!r.ok) return fail(r);
    out(fmt(clients.list().find((c) => c.id === id) || r.client));
    return 0;
  }
  if (verb === 'ungrant') {
    if (!need(2)) return 2;
    const [id, team] = rest;
    const cur = clients.list().find((c) => c.id === id);
    if (!cur) { err('no such client'); return 1; }
    if (!cur.grants.some((g) => g.team === team)) { err(`no grant for team ${team}`); return 1; }
    const grants = cur.grants.filter((g) => g.team !== team).map(({ team: t, verbs: v }) => ({ team: t, verbs: v }));
    const r = clients.setGrants(id, grants);
    if (!r.ok) return fail(r);
    out(fmt(clients.list().find((c) => c.id === id) || r.client));
    return 0;
  }
  if (verb === 'records' || verb === 'inbox') {
    if (!need(2)) return 2;
    const [id, val] = rest;
    const cur = clients.list().find((c) => c.id === id);
    if (!cur) { err('no such client'); return 1; }
    let extra;
    if (verb === 'records') extra = { records: csv(val) };
    else if (val === 'on' || val === 'off') extra = { inbox: val === 'on' };
    else { err('inbox takes on or off'); return 2; }
    const r = clients.setGrants(id, cur.grants, extra);
    if (!r.ok) return fail(r);
    out(fmt(clients.list().find((c) => c.id === id) || r.client));
    return 0;
  }
  if (verb === 'revoke') {
    if (!need(1)) return 2;
    const r = clients.revoke(rest[0]);
    if (!r.ok) return fail(r);
    out(fmt(r.client));
    return 0;
  }
  err(USAGE);
  return 2;
}

if (require.main === module) process.exit(run(process.argv.slice(2)));

module.exports = { run };
