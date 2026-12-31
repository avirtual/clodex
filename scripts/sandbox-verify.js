#!/usr/bin/env node
'use strict';
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { run, realOf } = require('./sandbox-verify/run.js');
const { describeAll } = require('./sandbox-verify/fingerprint.js');
const REPO = path.resolve(__dirname, '..');
const USAGE = 'usage: node scripts/sandbox-verify.js run --yes --out <dir>\n       node scripts/sandbox-verify.js describe';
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
  run({ out: o.out }).then((code) => process.exit(code), (e) => { console.error('aborted: ' + e.message); process.exit(3); });
}

module.exports = { parse, outProblem };
if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === 'describe') describe(); else measure(argv);
}
