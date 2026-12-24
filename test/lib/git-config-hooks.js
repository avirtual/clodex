'use strict';

const { execFileSync } = require('node:child_process');

const EVENTS = ['pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'pre-push',
  'pre-receive', 'update', 'post-receive', 'post-update', 'reference-transaction', 'push-to-checkout', 'pre-auto-gc', 'post-rewrite', 'post-index-change'];

const hookBlock = (marks, name = (e) => `h-${e}`) => EVENTS.map((e) => `[hook "${name(e)}"]\n\tcommand = touch '${marks}/${e}'\n\tevent = ${e}\n`).join('');

function gitVersion(env) {
  try { return execFileSync('git', ['--version'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', env }).trim(); } catch { return null; }
}

function hookGitPath() {
  const tried = [];
  for (const PATH of [process.env.PATH, `/usr/bin:${process.env.PATH}`]) {
    const version = gitVersion({ ...process.env, PATH });
    const v = /(\d+)\.(\d+)/.exec(version || '');
    if (v && (+v[1] > 2 || (+v[1] === 2 && +v[2] >= 54))) return { PATH };
    tried.push(version || 'no git');
  }
  return { skip: `git 2.54 or newer is needed to run hooks from config; found ${[...new Set(tried)].join(', ')}` };
}

module.exports = { EVENTS, hookBlock, hookGitPath };
