#!/usr/bin/env node
'use strict';
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { run, realOf, cliPathOf } = require('./sandbox-verify/run.js');
const { describeAll, fingerprintOf } = require('./sandbox-verify/fingerprint.js');
const { harnessHash } = require('./sandbox-verify/hash.js');
const { recordOf, checkRecord, lineOf } = require('./sandbox-verify/record.js');
const REPO = path.resolve(__dirname, '..');
const RECORD = path.join(REPO, 'resources', 'sandbox-measurement.json');
const USAGE = 'usage: node scripts/sandbox-verify.js run --yes --out <dir>\n       node scripts/sandbox-verify.js describe\n       node scripts/sandbox-verify.js check [--record <file>]';
const WARNING = 'This starts the installed Claude CLI 9 times with --dangerously-skip-permissions against a local test server on 127.0.0.1, in scratch folders below the system temp folder. No model is called. Repeat with --yes.';
const no = (m) => { console.error(m); process.exit(2); };

function parse(argv) {
  if (argv[0] !== 'run') return null;
  const o = { yes: false, out: null };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--yes' && !o.yes) o.yes = true;
    else if (argv[i] === '--out' && !o.out && argv[i + 1] && !argv[i + 1].startsWith('--')) o.out = path.resolve(argv[++i]);
    else return null;
  }
  return o;
}
function outProblem(out) {
  const inside = path.relative(realOf(__dirname).toLowerCase(), realOf(out).toLowerCase());
  if (inside !== '..' && !inside.startsWith('../')) return '--out is inside scripts/, which the harness hash reads';
  try { return fs.readdirSync(out).length ? '--out is not an empty folder' : null; } catch (e) { return e.code === 'ENOENT' ? null : `--out cannot be used: ${e.code}`; }
}
function changedFiles() {
  return cp.execFileSync('/usr/bin/git', ['-C', REPO, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

function describe() {
  if (process.platform !== 'darwin') no('macOS only');
  try { process.stdout.write(JSON.stringify(describeAll(), null, 2) + '\n'); } catch (e) { console.error('aborted: ' + e.message); process.exitCode = 3; }
}
function readRecord(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? null : {}; }
  try { return JSON.parse(text) ?? {}; } catch { return {}; }
}
function installed() {
  const orNull = (f) => { try { return f(); } catch { return null; } };
  return {
    platform: process.platform, arch: process.arch,
    exeSha256: orNull(() => crypto.createHash('sha256').update(fs.readFileSync(cliPathOf())).digest('hex')),
    harnessHash: orNull(() => harnessHash()),
    fingerprint: orNull(() => fingerprintOf(describeAll())),
  };
}
function check(argv) {
  if (argv.length !== 1 && !(argv.length === 3 && argv[1] === '--record' && argv[2] && !argv[2].startsWith('--'))) no(USAGE);
  const record = readRecord(argv[2] || RECORD), verdict = checkRecord(record, installed());
  console.log(lineOf(record, verdict));
  process.exitCode = verdict.state === 'matches' ? 0 : 4;
}
function writeCandidate(out) {
  try {
    const record = recordOf(JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8')));
    fs.writeFileSync(path.join(out, 'record-candidate.json'), JSON.stringify(record, null, 2) + '\n');
  } catch (e) { console.error(e.message); return 3; }
  console.log('candidate record written: it becomes the tracked record only through a reviewed change');
  return 0;
}
function measure(argv) {
  const o = parse(argv);
  if (!o) no(USAGE);
  if (!o.yes) no(WARNING);
  if (!o.out) no(USAGE);
  if (process.platform !== 'darwin') no('macOS only');
  const problem = outProblem(o.out);
  if (problem) no(problem);
  let changed;
  try { changed = changedFiles(); } catch { no('git status failed: cannot tell whether tracked files changed'); }
  if (changed.length) no(`refused: ${changed.length} tracked files have local changes; what runs must be what was merged`);
  run({ out: o.out }).then((code) => process.exit(code === 0 ? writeCandidate(o.out) : code), (e) => { console.error('aborted: ' + e.message); process.exit(3); });
}

module.exports = { parse, outProblem, readRecord, writeCandidate };
if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === 'describe') describe();
  else if (argv[0] === 'check') check(argv);
  else measure(argv);
}
