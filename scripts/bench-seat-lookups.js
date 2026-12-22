#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { initStores } = require('../stores');
const { createTeamManifest } = require('../team-manifest');

const RUNS = 5;
const TEAMS = 7;
const PAD = 'x'.repeat(2000);

function build(tmp, n) {
  const userData = path.join(tmp, 'ud');
  const home = path.join(tmp, 'home');
  const rootOf = (i) => path.join(tmp, `proj-${i}`);
  fs.mkdirSync(userData, { recursive: true });
  const records = Array.from({ length: n }, (_, i) => ({
    name: `seat-${i}`, type: 'claude', cwd: rootOf(0), workspaceId: 'default', createdAt: i + 1,
    sessionId: `id-${i}`, extraArgs: ['--model', 'm'], systemPrompt: PAD, intents: ['dm', 'who'],
  }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), JSON.stringify(records, null, 2));
  for (let t = 0; t < TEAMS; t++) {
    const dir = path.join(home, 'teams', `team-${t}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(rootOf(t), { recursive: true });
    fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({
      version: 3, lead: `lead-${t}`, root: rootOf(t), roles: { lead: { brief: 'l' }, hand: { brief: 'h' } },
    }));
    const seats = t ? [] : records.slice(0, Math.floor(n * 0.85)).map((r) => ({
      seat: r.name, role: 'hand', gen: r.createdAt, since: 1, by: 'bench',
    }));
    fs.writeFileSync(path.join(dir, 'roster.json'), JSON.stringify({ version: 1, seats }));
  }
  return { userData, home };
}

async function median(fn) {
  const ms = [];
  for (let i = 0; i < RUNS; i++) {
    const at = process.hrtime.bigint();
    await fn();
    ms.push(Number(process.hrtime.bigint() - at) / 1e6);
  }
  return ms.sort((a, b) => a - b)[Math.floor(RUNS / 2)];
}

async function main() {
  const n = Number(process.argv[2]) || 600;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-bench-seats-'));
  try {
    const { userData, home } = build(tmp, n);
    const none = path.join(tmp, 'none');
    const { persistence } = initStores(userData, {
      registryDir: home, resourcesDir: none, skillsResourcesDir: none, envDefaultsFile: `${none}.json`,
    });
    persistence.list();
    const file = path.join(userData, 'sessions.json');
    const live = () => false;
    const scan = createTeamManifest({ fs, clodexHome: home });
    scan.setSeatLookup({ record: (s) => persistence.list().find((e) => e.name === s) || null, live });
    const mapped = createTeamManifest({ fs, clodexHome: home });
    mapped.setSeatLookup({ record: (s) => persistence.records()(s), batch: () => persistence.records(), live });
    const names = (teams) => teams.map((t) => (t ? t.name : null)).join();
    if (names(persistence.list().map((r) => scan.teamOf(r))) !== names(mapped.teamsOf(persistence.list()))) throw new Error('the two lookups disagree');

    const rows = [
      ['sidebar:meta teams', () => persistence.list().map((r) => scan.teamOf(r)), () => mapped.teamsOf(persistence.list())],
      ['watchdog roster prune', () => scan.pruneStaleRows(), () => mapped.pruneStaleRows()],
      ['persistence.get x records', () => { for (let i = 0; i < n; i++) persistence.list().find((e) => e.name === `seat-${i}`); }, () => { for (let i = 0; i < n; i++) persistence.get(`seat-${i}`); }],
    ];
    console.log(`${n} records, ${(fs.statSync(file).size / 1e6).toFixed(1)} MB, ${TEAMS} teams, median of ${RUNS}, load ${os.loadavg()[0].toFixed(1)}`);
    for (const [label, before, after] of rows) {
      console.log(`${label}: ${(await median(before)).toFixed(1)} ms -> ${(await median(after)).toFixed(1)} ms`);
    }
    const stat = await median(() => { for (let i = 0; i < 1000; i++) fs.statSync(file, { bigint: true }); });
    console.log(`one stat of the sessions file: ${stat.toFixed(1)} us`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
