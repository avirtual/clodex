'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function git(cwd, args, input) {
  return execFileSync('git', ['-C', cwd, ...args], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', input }).trim();
}

function commitOnBranch(dir, branch, file, body) {
  if (fs.readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8').trim() === `ref: refs/heads/${branch}`) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
    git(dir, ['add', file]);
    git(dir, ['commit', '-q', '-m', `work on ${file}`]);
    return git(dir, ['rev-parse', 'HEAD']);
  }
  const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  return git(dir, ['fast-import', '--quiet'], [
    `commit refs/heads/${branch}\n`,
    'mark :1\n',
    `committer T <t@t.t> ${Math.floor(Date.now() / 1000)} +0000\n`,
    data(`work on ${file}\n`),
    `from refs/heads/${branch}^0\n`,
    `M 100644 inline ${file}\n`,
    data(body),
    'get-mark :1\n',
    'done\n',
  ].join(''));
}

module.exports = { commitOnBranch };
