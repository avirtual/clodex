'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { makePlan } = require('./plan.js');
const { SEAT } = require('./rig.js');
const fx = require('./fixture.js');
const { REPO, CLEARED_ENV, sha, copyHelpers, rigFor, writeSettings, launchOf } = require('./launch.js');
const PORT = 60999;

const inRegex = (p) => p.replace(/[.+^${}()|[\]\\*?]/g, '\\$&');

function replacements({ roots, rig, port }) {
  const above = [];
  for (let d = path.dirname(roots.tmp); d !== path.dirname(d); d = path.dirname(d)) above.unshift(`(literal "${d}")`);
  const paths = [
    [rig.cliHome, '{SCRATCH-HOME}'], [roots.S, '{SCRATCH}'], [roots.ctl, '{CONTROL}'], [roots.out, '{OUT}'],
    [roots.realHome, '{REAL-HOME}'], [roots.cli, '{CLI}'], [process.execPath, '{NODE}'], [roots.tmp, '{TMP}'], [REPO, '{REPO}'],
  ];
  const uid = process.getuid();
  const all = [
    [above.join(' '), '(literal "{ABOVE-TMP}")'], ...paths, ...paths.map(([p, name]) => [inRegex(p), name]),
    [roots.net, '{NET}'], [SEAT, '{SEAT}'], [String(port), '{PORT}'], [String(rig.createdAt), '{CREATED}'],
    [`clodex-${uid}-${sha(rig.D).slice(0, 8)}`, '{SEAT-TMP}'], [`"${uid}" "$CLAUDE_ENV_FILE"`, '"{UID}" "$CLAUDE_ENV_FILE"'],
  ];
  return new Map(all.filter(([value]) => value).sort((a, b) => b[0].length - a[0].length));
}

function normalize(launch, place) {
  const by = replacements(place);
  const one = (value) => (/^[/(]/.test(value) ? '' : '(?<![\\w-])') + inRegex(value) + '(?![\\w-])';
  const any = new RegExp([...by.keys()].map(one).join('|'), 'g');
  const text = (v) => v.replace(any, (m) => by.get(m));
  const out = JSON.parse(JSON.stringify(launch), (k, v) => (typeof v === 'string' ? text(v) : v));
  if (launch.scripts) out.scripts = Object.fromEntries(Object.entries(launch.scripts).map(([file, body]) => [text(file), sha(text(body))]).sort(([a], [b]) => (a < b ? -1 : 1)));
  return out;
}

function describeEntry({ tpl, n, port, roots, env }) {
  const rig = rigFor({ S: roots.S, n, tpl });
  writeSettings({ rig, ctl: roots.ctl, n });
  return normalize(launchOf({ tpl, rig, n, port, roots, env }), { roots, rig, port });
}

function describeAll() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cv-bind-'));
  const roots = { tmp: root, S: root + '/cv-0', ctl: root + '/cv-ctl-0', out: root + '/cv-out-0', realHome: root + '/cv-user', net: 'cv-net-0', cli: root + '/cv-cli' };
  const held = CLEARED_ENV.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]);
  try {
    for (const [k] of held) delete process.env[k];
    for (const d of [roots.S, roots.ctl]) fs.mkdirSync(d, { mode: 0o700 });
    copyHelpers(roots.ctl);
    const env = Object.fromEntries(fx.INHERITED.map((k) => [k, 'x']));
    return makePlan().map((tpl, i) => describeEntry({ tpl, n: i + 1, port: PORT, roots, env }));
  } finally {
    for (const [k, v] of held) process.env[k] = v;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const fingerprintOf = (descriptions) => sha(JSON.stringify(descriptions));

function startProblem({ described, launched, headSha, startSha }) {
  if (!headSha || startSha !== headSha) return 'refused: the executable changed during the run';
  if (!described || fingerprintOf([described]) !== fingerprintOf([launched])) return 'refused: what would be launched is not what the fingerprint describes';
  return null;
}

module.exports = { normalize, describeEntry, describeAll, fingerprintOf, startProblem };
