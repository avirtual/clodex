'use strict';

const fs = require('node:fs');
const path = require('node:path');

function stagingLeaf(branch) {
  return `staging-${String(branch).replace(/[^A-Za-z0-9._-]/g, '-')}`;
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

async function stagingSite({ gitWorktree, root, branch, targetPath }) {
  const cur = await gitWorktree.currentBranch(root).catch(() => ({ ok: false }));
  if (cur.ok && cur.branch === branch) return { ok: true, where: 'root', dir: root };
  const list = await gitWorktree.listWorktrees(root);
  if (!list.ok) return { ok: false, path: targetPath, error: list.error };
  const want = real(targetPath);
  const at = list.worktrees.find((w) => w.path && !w.prunable && real(w.path) === want);
  if (!at) return { ok: true, where: 'none', dir: targetPath, blocked: fs.existsSync(targetPath) };
  if (at.branch !== branch) {
    return { ok: false, path: targetPath, error: `${targetPath} is a worktree of ${at.branch || 'a detached HEAD'}, not of ${branch}` };
  }
  return { ok: true, where: 'worktree', dir: targetPath };
}

async function stagingCheckout({ gitWorktree, root, branch, targetPath }) {
  const site = await stagingSite({ gitWorktree, root, branch, targetPath });
  if (!site.ok || site.where !== 'none') return { ...site, created: false };
  const r = await gitWorktree.addBranchWorktree(root, targetPath, branch).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) return { ok: false, path: targetPath, error: r.error };
  return { ok: true, where: 'worktree', dir: targetPath, created: true };
}

async function retireStagingCheckout({ gitWorktree, root, branch, targetPath }) {
  const site = await stagingSite({ gitWorktree, root, branch, targetPath });
  if (!site.ok) return { removed: false, path: targetPath, why: site.error };
  if (site.where !== 'worktree') return { removed: false, path: null };
  const dirty = await gitWorktree.isDirty(targetPath).catch((e) => ({ ok: false, error: e.message }));
  if (!dirty.ok) return { removed: false, path: targetPath, why: `git could not read its state: ${dirty.error}` };
  if (dirty.dirty) return { removed: false, path: targetPath, why: 'it has uncommitted changes' };
  const head = await gitWorktree.revParse(targetPath, 'HEAD').catch(() => null);
  const tip = await gitWorktree.revParse(root, `refs/heads/${branch}`).catch(() => null);
  if (!head || head !== tip) return { removed: false, path: targetPath, why: `its HEAD ${String(head || 'unknown').slice(0, 12)} is not the tip of ${branch}` };
  const rm = await gitWorktree.removeWorktree(targetPath, { repo: root }).catch((e) => ({ ok: false, error: e.message }));
  if (!rm.ok) return { removed: false, path: targetPath, why: rm.error };
  return { removed: true, path: targetPath };
}

module.exports = { stagingLeaf, stagingSite, stagingCheckout, retireStagingCheckout };
