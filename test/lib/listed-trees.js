'use strict';

const fs = require('node:fs');
const path = require('node:path');

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

function gitListingRowTrees(git, rows) {
  return async (cwd, args, ...rest) => {
    const r = await git(cwd, args, ...rest);
    if (!r.ok || args.join(' ') !== 'worktree list --porcelain') return r;
    const listed = new Set(r.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice('worktree '.length))));
    let stdout = r.stdout;
    for (const { worktree: wt } of rows(cwd)) {
      if (!wt || !wt.path || !wt.branch || listed.has(real(wt.path))) continue;
      listed.add(real(wt.path));
      stdout += `worktree ${wt.path}\nHEAD ${'0'.repeat(40)}\nbranch refs/heads/${wt.branch}\n\n`;
    }
    return { ...r, stdout };
  };
}

module.exports = { gitListingRowTrees };
