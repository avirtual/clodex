'use strict';
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const SUBCOMMAND_FLAGS = new Map([
  ['diff', ['--no-ext-diff', '--no-textconv', '--ignore-submodules=all']],
  ...['show', 'log'].map((c) => [c, ['--no-ext-diff', '--no-textconv']]),
  ['status', ['--ignore-submodules=all']],
  ...['fetch', 'pull', 'ls-remote'].map((c) => [c, ['--upload-pack=git-upload-pack']]),
  ['push', ['--receive-pack=git-receive-pack']],
]);
const VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const FILTER_KEY_RE = /^filter\.(.*)\.[^.]+$/s;
const MERGE_DRIVER_RE = /^merge\.(.*)\.driver$/s;
const HOOK_KEY_RE = /^hook\.(?:(.*)\.)?(?:command|event)$/s;
const INCLUDE_KEY_RE = /^include(?:if)?\..*path$/s;
const INCLUDE_IF_RE = /^includeif\..*\.path$/s;
const MERGE_OPTIONS_RE = /^branch\.(.*)\.mergeoptions$/s;
const NO_CHILD_GIT_AFTER_MERGE = ['maintenance.auto=false', 'pull.twohead=ort', 'merge.autoStash=false', 'pull.autoStash=false', 'rebase.autoStash=false'];
const MAX_CONDITIONAL_FILES = 64;
const OPERATOR_SCOPES = new Set(['system', 'global', 'unknown']);

const VERSION_ARGV = ['--version'];

function detectGitVersion(run = execFileSync) {
  try {
    const v = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(run('git', VERSION_ARGV, { encoding: 'utf8', timeout: 2000 })));
    return v ? v[0] : null;
  } catch { return null; }
}

function lazyFetchOpt(version) {
  const v = /^(\d+)\.(\d+)/.exec(version || '');
  return v && (+v[1] > 2 || (+v[1] === 2 && +v[2] >= 45)) ? ['--no-lazy-fetch'] : [];
}

let lazyOpt = null;
function lazyFetchPrefix(run) {
  if (lazyOpt) return lazyOpt;
  const version = detectGitVersion(run);
  const opt = lazyFetchOpt(version);
  if (version) lazyOpt = opt;
  return opt;
}

function safeGitArgs(args, { hooksPath = '/dev/null', sshCommand = 'ssh', askPass = '', credentialHelpers = [] } = {}) {
  const list = Array.isArray(args) ? args : [];
  const config = [...lazyFetchPrefix(), ...[
    'core.fsmonitor=', `core.hooksPath=${hooksPath}`, 'diff.external=', `core.sshCommand=${sshCommand}`, 'core.pager=cat',
    'log.showSignature=false', 'commit.gpgSign=false', 'tag.gpgSign=false', 'gpg.program=', 'gpg.ssh.program=',
    'credential.helper=', ...credentialHelpers.map(([key, value]) => `${key}=${value}`), `core.askPass=${askPass}`, 'fetch.all=false',
    'protocol.ext.allow=never', 'protocol.git.allow=never', 'gpg.x509.program=', 'gpg.openpgp.program=', 'merge.verifySignatures=false', 'pull.verifySignatures=false',
    'diff.ignoreSubmodules=all', 'status.submoduleSummary=false', 'submodule.recurse=false', 'fetch.recurseSubmodules=no', 'push.recurseSubmodules=no',
    `core.alternateRefsCommand=git --git-dir="$1" for-each-ref --format='%(objectname)' #`,
  ].flatMap((s) => ['-c', s])];
  let i = 0;
  while (i < list.length && String(list[i]).startsWith('-')) i += VALUE_OPTIONS.has(list[i]) ? 2 : 1;
  if (i >= list.length || !SUBCOMMAND_FLAGS.has(list[i])) return [...config, ...list];
  return [...config, ...list.slice(0, i + 1), ...SUBCOMMAND_FLAGS.get(list[i]), ...list.slice(i + 1)];
}

function driverOverrides(configNames) {
  const names = [];
  const blanks = [];
  const keys = String(configNames || '').split('\0').map((raw) => raw.trim());
  const included = keys.some((key) => INCLUDE_KEY_RE.test(key));
  if (included) blanks.push(...NO_CHILD_GIT_AFTER_MERGE);
  for (const key of keys) {
    let m;
    if ((m = FILTER_KEY_RE.exec(key))) blanks.push(`filter.${m[1]}.clean=`, `filter.${m[1]}.smudge=`, `filter.${m[1]}.process=`);
    else if ((m = MERGE_DRIVER_RE.exec(key))) blanks.push(`merge.${m[1]}.driver=`);
    else if ((m = HOOK_KEY_RE.exec(key))) blanks.push(`hook.${m[1] || ''}.enabled=false`);
    else if (included && (m = MERGE_OPTIONS_RE.exec(key))) blanks.push(`branch.${m[1]}.mergeoptions=`);
    if (m) names.push(m[1] || '');
  }
  if (names.some((n) => n.includes('='))) throw new Error('git driver, hook or branch name contains "="; refusing to run git here');
  if (names.some((n) => n.includes('\ufffd'))) throw new Error('git driver, hook or branch name is not valid UTF-8; refusing to run git here');
  return [...new Set(blanks)].flatMap((s) => ['-c', s]);
}

function lookup(cwd, argv, run, what) {
  return new Promise((resolve, reject) => {
    run('git', safeGitArgs(['-C', cwd, ...argv]), { timeout: 5000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      const out = String(stdout || '');
      if (!err || (err.code === 1 && !err.killed && !out)) return resolve(out);
      reject(new Error(`${what} failed: ${err.message}`));
    });
  });
}

async function scopedConfig(cwd, argv, run, what, { before = [], width = 2 } = {}) {
  const fields = (await lookup(cwd, [...before, 'config', '--null', '--show-scope', ...argv], run, what)).split('\0');
  const rows = [];
  for (let i = 0; i + width <= fields.length; i += width) rows.push(fields.slice(i, i + width));
  return rows;
}

async function readOperatorGitConfig(cwd, run = execFile) {
  const get = async (key) => {
    let pairs;
    try { pairs = await scopedConfig(cwd, ['--type=path', '--get-all', key], run, 'git config lookup'); } catch { return null; }
    const operator = pairs.filter(([scope]) => OPERATOR_SCOPES.has(scope));
    return operator.length ? operator[operator.length - 1][1].trim() || null : null;
  };
  const [hooks, sshCommand, askPass] = [await get('core.hooksPath'), await get('core.sshCommand'), await get('core.askPass')];
  let helpers = [];
  try { helpers = await scopedConfig(cwd, ['--get-regexp', '^credential\\..*helper$'], run, 'git credential lookup'); } catch {}
  const credentialHelpers = helpers.filter(([scope, entry]) => OPERATOR_SCOPES.has(scope) && entry.includes('\n'))
    .map(([, entry]) => [entry.slice(0, entry.indexOf('\n')), entry.slice(entry.indexOf('\n') + 1)])
    .filter(([key]) => !key.includes('='));
  return { hooksPath: hooks && path.isAbsolute(hooks) ? hooks : '/dev/null', sshCommand: sshCommand || 'ssh', askPass: askPass || '', credentialHelpers };
}

const operatorConfigs = new Map();
function operatorGitConfigFor(cwd) {
  if (!operatorConfigs.has(cwd)) operatorConfigs.set(cwd, readOperatorGitConfig(cwd));
  return operatorConfigs.get(cwd);
}

async function repoFilterNames(cwd, run = execFile) {
  const names = [];
  const files = [null];
  for (const file of files) {
    const source = file === null ? [] : ['--file', file, '--includes'];
    const pairs = await scopedConfig(cwd, [...source, '--name-only', '--get-regexp', '^(filter|merge|hook|include|includeif|branch)\\.'], run, 'git filter lookup');
    const found = pairs.filter(([scope]) => !OPERATOR_SCOPES.has(scope)).map(([, name]) => name);
    names.push(...found);
    if (!found.some((name) => INCLUDE_IF_RE.test(name))) continue;
    for (const next of await conditionalFiles(cwd, source, run)) if (!files.includes(next)) files.push(next);
    if (files.length > MAX_CONDITIONAL_FILES) throw new Error('too many conditional includes in the git config; refusing to run git here');
  }
  return names.join('\0');
}

async function conditionalFiles(cwd, source, run) {
  const gitDir = (await lookup(cwd, ['rev-parse', '--absolute-git-dir'], run, 'git dir lookup')).replace(/\n$/, '');
  const rows = await scopedConfig(cwd, [...source, '--show-origin', '--get-regexp', '^includeif\\.'], run, 'git include lookup',
    { before: [`--git-dir=${gitDir}`], width: 3 });
  return rows.filter(([scope, , entry]) => !OPERATOR_SCOPES.has(scope) && /^includeif\..*\.path\n/s.test(entry)).map(([, origin, entry]) => {
    const value = entry.slice(entry.indexOf('\n') + 1).replace(/^~(?=\/|$)/, () => process.env.HOME || '~');
    const from = origin.startsWith('file:') ? origin.slice(5, origin.lastIndexOf('/') + 1) : '';
    const file = path.isAbsolute(value) ? value : from + value;
    if (!path.isAbsolute(file) || /^~|^%\(/.test(value) || file.includes('\ufffd')) throw new Error('cannot resolve a conditional include in the git config; refusing to run git here');
    return file;
  });
}

const DRIVER_FREE_OPTIONS = new Map([
  ['rev-parse', /^(?:--verify|--quiet|-q|--short|--abbrev-ref|--symbolic-full-name|--end-of-options|--path-format=absolute|--show-toplevel|--git-common-dir|--git-path|--is-inside-work-tree)$/],
  ['merge-base', /^(?:--all|--is-ancestor)$/],
  ['for-each-ref', /^--format=(?:[^%]|%\(refname(?::short)?\))*$/],
  ['symbolic-ref', /^(?:--quiet|-q|--short)$/],
  ['rev-list', /^(?:--count|--merges|--parents|--first-parent|--max-parents=0|-n)$/],
  ['commit-tree', /^(?:-p|-m)$/],
  ['ls-tree', /^(?:-r|-l|-z)$/],
]);

const RUNNER_PREFIX = ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.splitIndex=false'];

function neverRunsDriver(args) {
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) return false;
  const [command, ...rest] = RUNNER_PREFIX.every((a, i) => args[i] === a) ? args.slice(RUNNER_PREFIX.length) : args;
  const allowed = DRIVER_FREE_OPTIONS.get(command);
  if (!allowed || !rest.every((a) => !a.startsWith('-') || allowed.test(a))) return false;
  return command !== 'symbolic-ref' || rest.filter((a) => !a.startsWith('-')).length === 1;
}

async function safeGitArgsFor(cwd, args, { run } = {}) {
  const [names, operator] = await Promise.all([neverRunsDriver(args) ? '' : repoFilterNames(cwd, run), operatorGitConfigFor(cwd)]);
  return [...driverOverrides(names), ...safeGitArgs(['-C', cwd, ...args], operator)];
}

module.exports = { safeGitArgs, lazyFetchPrefix, detectGitVersion, lazyFetchOpt, safeGitArgsFor, driverOverrides, filterOverrides: driverOverrides, readOperatorGitConfig, operatorGitConfigFor };
