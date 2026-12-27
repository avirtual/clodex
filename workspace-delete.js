'use strict';

function worktreeClause(trees) {
  if (!trees) return '';
  return ` ${trees === 1 ? '1 of them is a ticket worktree' : `${trees} of them are ticket worktrees`}: one without uncommitted work is removed from disk; `
    + 'one with uncommitted work, or that cannot be inspected, is kept, its seat archived in the default workspace, and listed afterwards.';
}

function deleteWorkspaceDetail(running, saved, trees = 0) {
  return deleteWorkspaceSessions(running, saved) + worktreeClause(trees);
}

function deleteWorkspaceSessions(running, saved) {
  const s = (n) => (n === 1 ? '' : 's');
  if (running > 0 && saved > 0) {
    return `This will kill ${running} running session${s(running)} and delete ${saved} archived or saved session${s(saved)}, `
      + 'then remove the workspace. Transcripts stay on disk — recent ones can be re-adopted with Discover Sessions….';
  }
  if (saved > 0) {
    return `This workspace is not empty: it holds ${saved} archived or saved session${s(saved)}, which this deletes along with `
      + 'the workspace record. Transcripts stay on disk — recent ones can be re-adopted with Discover Sessions….';
  }
  if (running > 0) {
    return `This will kill ${running} running session${s(running)} and remove the workspace. `
      + 'Conversation transcripts on disk are preserved and can be resumed in a new workspace.';
  }
  return 'This removes the empty workspace record. No sessions will be affected.';
}

function keptWorktreesMessage(kept) {
  const list = kept.map((k) => `${k.name} (${k.path}${k.why ? `: ${k.why}` : ''})`).join(', ');
  return `${kept.length} worktree(s) were kept and their seats stay archived: ${list}`;
}

function workspaceCountSuffix(running, saved) {
  const total = running + saved;
  if (total === 0) return '';
  const s = total === 1 ? '' : 's';
  return saved > 0 && running > 0
    ? ` — ${total} session${s} (${running} running)`
    : ` — ${total} session${s}`;
}

module.exports = { deleteWorkspaceDetail, keptWorktreesMessage, workspaceCountSuffix };
