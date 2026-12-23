#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const gitWorktree = require('../git-worktree');
const { createMergeHold } = require('../merge-hold');
const { defaultClodexHome } = require('../clodex-paths');

const USAGE = 'usage: scripts/merge-hold-check.js [--ref <branch>] [--json]';
const EXIT = Object.freeze({ clear: 0, held: 1, error: 2 });

const oneLine = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const isoTime = (ms) => {
  const d = new Date(typeof ms === 'number' ? ms : NaN);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function parseArgs(argv) {
  const out = { ref: null, json: false, error: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') out.json = true;
    else if (argv[i] === '--ref' && argv[i + 1] && !argv[i + 1].startsWith('-')) out.ref = argv[++i].replace(/^refs\/heads\//, '');
    else return { ...out, json: argv.includes('--json'), error: USAGE };
  }
  return out;
}

function readHostId() {
  try { return fs.readFileSync(path.join(defaultClodexHome(), 'host-id'), 'utf8').trim() || null; } catch { return null; }
}

async function currentBranch(cwd) {
  const r = await gitWorktree.git(cwd, ['branch', '--show-current']);
  if (!r.ok) return { error: oneLine(r.stderr) || 'git could not name the current branch' };
  const name = r.stdout.trim();
  return name ? { name } : { error: 'HEAD is detached, so there is no current branch; name one with --ref <branch>' };
}

async function branchError(cwd, name) {
  const r = await gitWorktree.git(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]);
  if (r.ok) return null;
  return r.code === 1 ? 'there is no branch of that name in this repository' : oneLine(r.stderr) || 'git could not look the branch up';
}

async function check({ cwd, ref }) {
  const branch = ref ? { name: ref } : await currentBranch(cwd);
  if (branch.error) return { status: 'error', branch: null, error: branch.error };
  const hold = createMergeHold({ fs, git: gitWorktree, host: os.hostname(), hostId: readHostId() });
  const key = await hold.keyFor(cwd, branch.name);
  if (!key.ok) return { status: 'error', branch: branch.name, error: oneLine(key.error) };
  const record = hold.read(key);
  if (!record) {
    const error = await branchError(cwd, branch.name);
    return error ? { status: 'error', branch: branch.name, error } : { status: 'clear', branch: branch.name };
  }
  if (record.unreadable) return { status: 'held', branch: branch.name, state: 'unreadable', error: oneLine(record.error), file: key.file };
  const m = record.merges[0] || {};
  const o = record.owner;
  return {
    status: 'held', branch: branch.name, state: record.state, cause: (record.cause && record.cause.code) || null,
    ticket: m.ticket || null, team: m.team || null, sha: m.sha || null, since: isoTime(record.since),
    owner: o ? { host: o.host || null, pid: o.pid || null, deadline: isoTime(o.deadline), elsewhere: hold.elsewhere(record) } : null,
    file: key.file,
  };
}

function textOf(r) {
  if (r.status === 'clear') return 'clear';
  if (r.status === 'error') return `the merge hold${r.branch ? ` of ${r.branch}` : ''} could not be checked: ${r.error}`;
  if (r.state === 'unreadable') {
    return [
      `${r.branch} is under a merge hold: its record is unreadable (${r.error}), which counts as held`,
      `Record: ${r.file}`,
      `Way out: check ${r.branch}, then [agent:task unhold <id>] <reason> from the lead of any ticket bound for it; the record names no merge, so task verify cannot end this one.`,
    ].join('\n');
  }
  const id = oneLine(r.ticket) || '<id>';
  const away = !!(r.owner && r.owner.elsewhere);
  const until = (r.owner && r.owner.deadline) || 'an unrecorded time';
  const lines = [
    `${r.branch} is under a merge hold: ${r.sha ? `merge ${oneLine(r.sha).slice(0, 12)}` : 'a merge with no sha recorded yet'} (${oneLine(r.ticket) || 'no ticket'}, team ${oneLine(r.team) || 'unknown'}) is ${r.state} since ${r.since || 'an unrecorded time'}, cause: ${oneLine(r.cause) || 'no result yet'}`,
  ];
  if (away) lines.push(`Owner: Clodex process ${oneLine(r.owner.pid) || 'unknown'} on ${oneLine(r.owner.host) || 'an unnamed host'}, which is another machine or another Clodex home, until ${until}`);
  if (r.state !== 'unverified') lines.push(`That run ends the hold itself on a green result or a revert; its limit is ${until}. The two ways out below are for a run that is gone.`);
  lines.push(`Ways out: [agent:task verify ${id}] runs the suite on ${r.branch} as it stands, and a green run ends the hold${away ? ' (only from the Clodex that owns it)' : ''};`);
  lines.push(`  or [agent:task unhold ${id}] <reason> ends it without a run${away ? ` (from here only after ${until})` : ''}.`);
  return lines.join('\n');
}

async function main(argv, cwd = process.cwd()) {
  const args = parseArgs(argv);
  let result;
  try {
    result = args.error ? { status: 'error', branch: null, error: args.error } : await check({ cwd, ref: args.ref });
  } catch (e) {
    result = { status: 'error', branch: args.ref, error: oneLine(e && e.message) || 'unknown error' };
  }
  process.stdout.write(`${args.json ? JSON.stringify(result) : textOf(result)}\n`);
  process.exitCode = EXIT[result.status];
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { main };
