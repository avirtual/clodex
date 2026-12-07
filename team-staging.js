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

const CHECK_OUTCOMES = new Set(['green', 'red', 'could-not-run']);
const SHA_RE = /^[0-9a-f]{40,64}$/;

function checkRecord(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  if (typeof o.branch !== 'string' || !o.branch || typeof o.sha !== 'string' || !SHA_RE.test(o.sha)) return null;
  if (!CHECK_OUTCOMES.has(o.outcome) || typeof o.summary !== 'string' || typeof o.at !== 'string' || !Number.isFinite(Date.parse(o.at))) return null;
  return { branch: o.branch, sha: o.sha, outcome: o.outcome, summary: o.summary, at: o.at };
}

function mergedTips(revListParents) {
  const tips = new Set();
  for (const line of String(revListParents || '').split('\n')) {
    const shas = line.trim().split(/\s+/).filter(Boolean);
    for (const p of shas.slice(2)) tips.add(p);
  }
  return tips;
}

function unreviewedMerges(tickets, { team, branch, tips }) {
  return (Array.isArray(tickets) ? tickets : [])
    .filter((t) => t && t.state === 'done' && t.unreviewed === true && t.staging === branch && (!t.team || t.team === team))
    .filter((t) => (Array.isArray(t.rounds) ? t.rounds : []).some((r) => r && typeof r.headSha === 'string' && tips.has(r.headSha)))
    .map((t) => t.id);
}

function lastCheckLine(rec, { behind, age }) {
  if (!rec) return 'last full check: never run';
  const where = behind == null ? 'on a commit no longer in the branch'
    : behind === 0 ? 'the current tip' : `${behind} commit${behind === 1 ? '' : 's'} ago`;
  return `last full check: ${rec.outcome} at ${rec.sha.slice(0, 12)}, ${where}, ${age} ago`;
}

function promoteBranch(tip) {
  return `promote-${String(tip).slice(0, 12)}`;
}

function promotionTitle({ staging, trunk, count, ids }) {
  return `Promote ${staging} into ${trunk}: ${count} commit${count === 1 ? '' : 's'}, ${ids.length} unreviewed merge${ids.length === 1 ? '' : 's'} (${ids.length ? ids.join(', ') : 'none'})`;
}

function promotionReport({ staging, tip, base }) {
  return `Promotion of ${staging} at ${String(tip).slice(0, 12)}; range ${String(base).slice(0, 12)}..${String(tip).slice(0, 12)}.`;
}

function promotionSpec({ title, staging, trunk, tip, base, taskDir }) {
  return [
    title,
    '',
    `The tip ${tip} of the staging branch ${staging}, frozen on its own branch, merges into ${trunk} as one change.`,
    `Review the whole range ${base}..${tip}: the staging tickets in it merged with only their own tests and no review.`,
    '',
    `${taskDir}/`,
  ].join('\n');
}

function promotionStopText({ id, what, evidence, trunk, staging }) {
  return [
    `[promotion ${id} STOPPED] ${what}`,
    '',
    String(evidence || '').trim(),
    '',
    `Nothing reached ${trunk}. Fix on ${staging} with staging tickets, then [agent:team staging promote] again.`,
  ].join('\n');
}

function openPromotion(tickets, team) {
  return (Array.isArray(tickets) ? tickets : [])
    .find((t) => t && t.promotion && (!t.team || t.team === team) && t.state !== 'cancelled' && !t.acceptedAt) || null;
}

module.exports = {
  stagingLeaf, stagingSite, stagingCheckout, retireStagingCheckout, checkRecord, mergedTips, unreviewedMerges, lastCheckLine,
  promoteBranch, promotionTitle, promotionReport, promotionSpec, promotionStopText, openPromotion,
};
