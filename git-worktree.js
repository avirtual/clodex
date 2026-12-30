// git-worktree.js — opt-in per-session git worktrees. A session can spawn in a
// fresh `git worktree add`ed directory on its own branch, giving an agent an
// isolated working tree off the same repo without touching the operator's
// checkout. Creation happens at spawn (New Session dialog → session:create);
// removal is offered when the session is killed.
//
// All git runs via execFile (never a shell) with the repo as -C cwd, mirroring
// engine.js fetchFileDiff. No new dependency.

const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { execFile, execFileSync, spawn } = require('child_process');
const { safeGitArgs, safeGitArgsFor } = require('./git-safe');
const { isDeepStrictEqual } = require('util');
const { loopWork } = require('./loop-stall');
const { withoutHostCredentials } = require('./env-scopes');

const FETCH_TIMEOUT_MS = 60_000;
const REGISTRATION_TIMEOUT_MS = 30_000;

// `code` is the process exit status, and it is not redundant with `ok`: git's
// query commands answer NO by exiting nonzero, so a plain boolean cannot
// separate "git ran and said no" (1) from "git could not answer" (128, ENOENT).
// `isMerged` turns on exactly that distinction. Null when the process never ran
// (spawn failure carries a string errno, not a status).
async function git(cwd, args, { maxBuffer = 4 * 1024 * 1024, timeout, env, input, encoding, sink } = {}) {
  const opts = { maxBuffer };
  if (timeout) opts.timeout = timeout;
  if (env) opts.env = env;
  if (encoding) opts.encoding = encoding;
  let argv;
  try { argv = await safeGitArgsFor(cwd, args); } catch (e) { return { ok: false, code: null, stdout: '', stderr: e.message }; }
  if (sink) return gitToSink(argv, args, { timeout, env, input, sink });
  return new Promise((resolve) => {
    const child = execFile('git', argv, opts, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      const timedOut = !!(err && timeout && err.killed);
      const why = timedOut ? `git ${args[0]} timed out after ${timeout}ms` : '';
      resolve({ ok: !err, code, stdout: stdout || '', stderr: why || String(stderr || '') || (err && err.message) || '' });
    });
    if (input != null) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

const SINK_STDERR_CAP = 64 * 1024;

function gitToSink(argv, args, { timeout, env, input, sink }) {
  return new Promise((resolve) => {
    let stderr = '';
    let timedOut = false;
    let sinkError = null;
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    let child;
    try {
      child = spawn('git', argv, { ...(env ? { env } : {}), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      done({ ok: false, code: null, stdout: '', stderr: e.message });
      return;
    }
    const timer = timeout ? setTimeout(() => { timedOut = true; child.kill(); }, timeout) : null;
    child.stdout.on('data', (chunk) => {
      if (sinkError) return;
      try { sink(chunk); } catch (e) { sinkError = e; child.kill(); }
    });
    child.stderr.on('data', (chunk) => { if (stderr.length < SINK_STDERR_CAP) stderr += chunk.toString('utf8'); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      done({ ok: false, code: null, stdout: '', stderr: e.message });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const why = sinkError ? sinkError.message : timedOut ? `git ${args[0]} timed out after ${timeout}ms` : '';
      const ok = !why && code === 0;
      done({ ok, code: typeof code === 'number' ? code : null, stdout: '', stderr: why || stderr || (ok ? '' : `git ${args[0]} exited ${code}`) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input != null ? input : undefined);
  });
}

// Resolve the top-level working directory of the repo that `cwd` lives in, or
// null when `cwd` isn't inside a git work tree. `git worktree add` must be run
// from (or -C'd into) a repo, and the toplevel is the stable anchor for it.
async function repoToplevel(cwd) {
  if (!cwd) return null;
  const r = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (!r.ok) return null;
  const top = r.stdout.trim();
  return top || null;
}

async function commonDir(cwd) {
  if (!cwd) return { ok: false, error: 'no directory given' };
  const r = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!r.ok) return { ok: false, error: (r.stderr || 'git rev-parse failed').trim() };
  const dir = r.stdout.replace(/\r?\n$/, '');
  if (!path.isAbsolute(dir) || dir.includes('\n')) return { ok: false, error: `git named no single common directory: ${dir}` };
  try { return { ok: true, dir: fs.realpathSync(dir) }; } catch (e) { return { ok: false, error: e.message }; }
}

async function hasCommit(dir) {
  if (!dir) return false;
  const r = await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  return r.ok && r.stdout.trim().length > 0;
}

async function initRepo(dir) {
  if (!dir) return { ok: false, error: 'no directory given' };
  if (await repoToplevel(dir)) return { ok: false, error: 'already a git repo' };
  const init = await git(dir, ['init', '-q']);
  if (!init.ok) {
    return { ok: false, error: `${init.stdout || ''}${init.stderr || ''}`.trim() || `git init exited ${init.code}` };
  }
  const commit = await git(dir, [
    '-c', 'user.name=Clodex', '-c', 'user.email=clodex@localhost',
    'commit', '-q', '--allow-empty', '-m', 'Clodex: team root',
  ]);
  if (!commit.ok) {
    return { ok: false, error: `${commit.stdout || ''}${commit.stderr || ''}`.trim() || `git commit exited ${commit.code}` };
  }
  return { ok: true };
}

// A safe default sibling location for a new worktree: <repo>/../<repo>-<branch>.
// Branch slashes (feature/x) become dashes so the path stays a single segment.
function defaultWorktreePath(repoTop, branch) {
  const repoName = path.basename(repoTop);
  const safeBranch = String(branch).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'wt';
  return path.join(path.dirname(repoTop), `${repoName}-${safeBranch}`);
}

let hostGitVersion = null;

function relativePointersRefusal({ readVersion = null } = {}) {
  let text = null;
  if (readVersion) {
    try { text = readVersion(); } catch { text = null; }
  } else {
    if (!hostGitVersion) {
      const r = gitSync(os.tmpdir(), ['--version']);
      if (r.ok && /\d+\.\d+/.test(r.stdout)) hostGitVersion = r.stdout;
    }
    text = hostGitVersion;
  }
  const v = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text || ''));
  if (!v) return 'the git version could not be read; relative worktree pointers need git 2.48 or newer';
  if (+v[1] > 2 || (+v[1] === 2 && +v[2] >= 48)) return null;
  return `git ${v[0]} cannot read relative worktree pointers (its worktree prune would delete the tree); git 2.48 or newer is needed`;
}

function relativizeWorktreePointers(repoTop, treePath, { readVersion = null } = {}) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const refusal = relativePointersRefusal({ readVersion });
  if (refusal) return { ok: false, error: refusal };
  try {
    const top = real(String(repoTop));
    const tree = real(String(treePath));
    const dotGit = path.join(tree, '.git');
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    if (!m) return { ok: false, error: `${dotGit} holds no gitdir pointer` };
    const adminDir = real(path.resolve(tree, m[1]));
    const worktreesDir = path.join(top, '.git', 'worktrees');
    if (path.dirname(adminDir) !== worktreesDir) {
      return { ok: false, error: `${dotGit} does not point under ${worktreesDir}` };
    }
    const name = path.basename(adminDir);
    fs.writeFileSync(dotGit, `gitdir: ${path.relative(tree, adminDir)}\n`);
    fs.writeFileSync(path.join(adminDir, 'gitdir'), `${path.relative(adminDir, dotGit)}\n`);
    return { ok: true, name };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function realWithMissingTail(p) {
  const abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch {}
  const parent = path.dirname(abs);
  return parent === abs ? abs : path.join(realWithMissingTail(parent), path.basename(abs));
}

async function releaseGoneRegistration(repo, { dest, branch = null }) {
  const list = await git(repo, ['worktree', 'list', '--porcelain'], { timeout: REGISTRATION_TIMEOUT_MS });
  if (!list.ok) return;
  const want = realWithMissingTail(dest);
  const ref = branch ? `refs/heads/${branch}` : null;
  for (const e of parseWorktreeList(list.stdout).slice(1)) {
    if (!e.path || e.locked) continue;
    const atDest = realWithMissingTail(e.path) === want;
    if (!atDest && !(ref && e.branch === ref)) continue;
    if (atDest) { try { fs.rmdirSync(e.path); } catch {} }
    if (fs.existsSync(e.path)) continue;
    await git(repo, ['worktree', 'remove', e.path], { timeout: REGISTRATION_TIMEOUT_MS });
  }
}

// Create a worktree for `branch` off the repo containing `cwd`. If `branch`
// already exists it's checked out; otherwise a new branch is created (-b) from
// Returns { ok, path, branch, base, repo } or { ok:false, error }.
// `opts.base` is the ref the NEW branch forks from (default: the repo's default
// branch, else current HEAD); ignored when `branch` already exists (git checks
// out the existing branch as-is). `opts.targetPath` is optional; when omitted a
// sibling default is chosen and, if it already exists, disambiguated with a
// numeric suffix. (Legacy positional targetPath still accepted for callers that
// passed a string.)
async function createWorktree(cwd, branch, opts = null) {
  const { base = null, targetPath = null } = typeof opts === 'string' ? { targetPath: opts } : (opts || {});
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, error: `Not inside a git repository: ${cwd || '(none)'}` };
  const br = String(branch || '').trim();
  if (!br) return { ok: false, error: 'Branch name is required for a worktree' };
  if (!/^[A-Za-z0-9._][A-Za-z0-9._/-]{0,127}$/.test(br) || br.includes('..')) {
    return { ok: false, error: `Invalid branch name: ${br}` };
  }

  // Does the branch already exist locally? (verify quietly, no output.)
  const exists = (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${br}`])).ok;

  // Base ref for a NEW branch. Validate it resolves so a typo fails loud here
  // rather than as an opaque `git worktree add` error. A local branch, a remote
  // tracking ref (origin/main), a tag, or a SHA are all fine.
  let baseRef = null;
  let baseSha = null;
  let upstreamRef = null;
  if (!exists) {
    const wantBase = base && String(base).trim();
    baseRef = wantBase || (await defaultBranch(repo)) || 'HEAD';
    const sha = await git(repo, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
    baseSha = sha.ok ? (sha.stdout.trim() || null) : null;
    if (baseRef !== 'HEAD' && !baseSha) {
      return { ok: false, error: `Base ref not found: ${baseRef}` };
    }
    if (baseSha && baseRef !== 'HEAD') {
      const full = await git(repo, ['rev-parse', '--symbolic-full-name', baseRef]);
      const fullRef = full.ok ? full.stdout.trim() : '';
      if (fullRef.startsWith('refs/remotes/')) {
        const setup = await git(repo, ['config', '--get', 'branch.autoSetupMerge']);
        if (!(setup.ok && setup.stdout.trim().toLowerCase() === 'false')) upstreamRef = fullRef;
      }
    }
  }

  let dest = targetPath && String(targetPath).trim() ? path.resolve(String(targetPath).trim()) : defaultWorktreePath(repo, br);
  // Don't clobber an existing directory — pick the first free -2, -3, … suffix.
  if (fs.existsSync(dest)) {
    let n = 2;
    const base2 = dest;
    while (fs.existsSync(dest) && n < 100) { dest = `${base2}-${n}`; n += 1; }
    if (fs.existsSync(dest)) return { ok: false, error: `Worktree path already exists: ${base2}` };
  }

  await releaseGoneRegistration(repo, { dest, branch: br });

  // `git worktree add [-b <branch>] <path> [<commit-ish>]`. New branch → -b with
  // the base resolved once to a SHA; existing branch → add at that branch (it
  // must not already be checked out elsewhere).
  const args = exists
    ? ['worktree', 'add', dest, br]
    : ['worktree', 'add', '-b', br, dest, baseSha || baseRef];
  const r = await git(repo, args);
  if (!r.ok) return { ok: false, error: (r.stderr || 'git worktree add failed').trim() };
  if (upstreamRef) {
    const up = await git(repo, ['branch', `--set-upstream-to=${upstreamRef}`, br]);
    if (!up.ok) console.warn(`[git-worktree] ${br}: could not set upstream ${upstreamRef}: ${(up.stderr || '').trim()}`);
  }
  return { ok: true, path: dest, branch: br, base: exists ? null : baseRef, baseSha, repo };
}

// The repo's default branch. Prefers the remote HEAD (origin/HEAD → origin/main
// or origin/master), falling back to a local main/master, else the current
// branch. Returns a ref string or null. Best-effort, never throws.
function* defaultBranchSteps() {
  const sym = yield ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'];
  if (sym.ok && sym.stdout.trim()) return sym.stdout.trim();
  for (const b of ['main', 'master']) {
    if ((yield ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).ok) return b;
  }
  const cur = yield ['rev-parse', '--abbrev-ref', 'HEAD'];
  const name = cur.ok && cur.stdout.trim();
  return name && name !== 'HEAD' ? name : null;
}

async function defaultBranch(repo) {
  const it = defaultBranchSteps();
  let step = it.next();
  while (!step.done) step = it.next(await git(repo, step.value));
  return step.value;
}

function gitSync(cwd, args) {
  try {
    const stdout = loopWork.run('git (sync)', () => execFileSync('git', safeGitArgs(['-C', cwd, ...args]),
      { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }));
    return { ok: true, stdout: stdout || '' };
  } catch { return { ok: false, stdout: '' }; }
}

function defaultBranchSync(repo) {
  if (!repo || !fs.existsSync(repo)) return null;
  const it = defaultBranchSteps();
  let step = it.next();
  while (!step.done) step = it.next(gitSync(repo, step.value));
  return step.value;
}

function localTrunkName(ref) {
  return ref ? String(ref).replace(/^origin\//, '') : null;
}

function headTrunkTarget(ticket) {
  const b = ticket && ticket.worktree && ticket.worktree.baseBranch;
  return typeof b === 'string' && b ? b : null;
}

function stagingHolds(team, ticket, trunk) {
  return typeof ticket.staging === 'string' && !!team && ticket.staging === team.staging && !!trunk && trunk !== ticket.staging;
}

async function mergeTargetFor(team, ticket) {
  if (ticket && ticket.staging) return stagingHolds(team, ticket, await mergeTargetFor(team, null)) ? ticket.staging : null;
  if (team && team.trunk === '@head') return headTrunkTarget(ticket);
  if (team && team.trunk) return team.trunk;
  return localTrunkName(team && team.root ? await defaultBranch(team.root) : null);
}

function mergeTargetForSync(team, ticket) {
  if (ticket && ticket.staging) return stagingHolds(team, ticket, mergeTargetForSync(team, null)) ? ticket.staging : null;
  if (team && team.trunk === '@head') return headTrunkTarget(ticket);
  if (team && team.trunk) return team.trunk;
  return localTrunkName(team && team.root ? defaultBranchSync(team.root) : null);
}

async function localBranches(repo) {
  const r = await git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
  return r.ok ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : null;
}

// Is `branch` already contained in `base`? The one FACT that makes a ticket
// branch's worktree safe to delete: once it holds, every commit on the branch is
// reachable from the base, so the tree and the branch ref protect nothing.
//
// Three outcomes, never two. `--is-ancestor` reports its answer through the exit
// STATUS — 0 yes, 1 no — and reserves anything else for "I could not tell"
// (unknown ref, no repo, git missing). Collapsing that onto `ok` would read a
// broken repo as a merged branch and delete an unmerged tree, so the unknown
// case is returned as `{ ok: false }` and every caller must treat it as NOT
// merged. Never infer merged from a failed check.
//
// Both refs are verified first so a typo or a deleted branch lands in the
// unknown arm with a legible error rather than as a bare exit 128.
//
// `base` defaults to the MAIN checkout's current HEAD branch — deliberately the
// branch the operator is actually merging into, not `defaultBranch()`, whose
// origin/HEAD preference would answer about a ref this repo may never merge to.
async function isMerged(cwd, branch, base = null) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, error: 'not a git repository' };
  if (!branch) return { ok: false, error: 'no branch given' };
  let against = base && String(base).trim() ? String(base).trim() : null;
  if (!against) {
    const cur = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const name = cur.ok && cur.stdout.trim();
    if (!name || name === 'HEAD') return { ok: false, error: 'no base ref (main checkout is detached)' };
    against = name;
  }
  for (const ref of [branch, against]) {
    const v = await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!v.ok) return { ok: false, base: against, error: `ref does not resolve: ${ref}` };
  }
  const r = await git(repo, ['merge-base', '--is-ancestor', branch, against]);
  if (r.code === 0) return { ok: true, merged: true, base: against };
  if (r.code === 1) return { ok: true, merged: false, base: against };
  return { ok: false, base: against, error: (r.stderr || `merge-base exited ${r.code}`).trim() };
}

// A refusal comes back as `{ ok:false, error }` and the branch survives.
async function addBranchWorktree(cwd, dest, branch) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, error: `Not inside a git repository: ${cwd || '(none)'}` };
  const has = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (!has.ok) return { ok: false, error: `no local branch ${branch} in ${repo}` };
  await releaseGoneRegistration(repo, { dest: path.resolve(repo, String(dest)), branch: String(branch) });
  const r = await git(repo, ['worktree', 'add', String(dest), String(branch)]);
  if (!r.ok) return { ok: false, error: (r.stderr || 'git worktree add failed').trim() };
  return { ok: true, path: String(dest) };
}

async function deleteBranch(cwd, branch, { force = false } = {}) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, error: 'not a git repository' };
  if (!branch) return { ok: false, error: 'no branch given' };
  const flag = force === true ? '-D' : '-d';
  const r = await git(repo, ['branch', flag, branch]);
  if (!r.ok) return { ok: false, error: (r.stderr || `git branch ${flag} failed`).trim() };
  return { ok: true };
}

async function deleteBranchIfAt(cwd, branch, sha) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, error: 'not a git repository' };
  if (!branch) return { ok: false, error: 'no branch given' };
  if (!sha) return { ok: false, error: 'no expected sha given' };
  const wl = await listWorktrees(repo);
  if (!wl.ok) return { ok: false, error: wl.error };
  const holder = wl.worktrees.find((w) => w.branch === String(branch));
  if (holder) return { ok: false, error: `${branch} is checked out at ${holder.path}` };
  const r = await git(repo, ['update-ref', '-d', `refs/heads/${branch}`, String(sha)]);
  if (r.ok) {
    await git(repo, ['config', '--remove-section', `branch.${branch}`]);
    return { ok: true };
  }
  const now = await revParse(repo, `refs/heads/${branch}`);
  const error = (r.stderr || `git update-ref -d exited ${r.code}`).trim();
  return now && now !== String(sha) ? { ok: false, moved: true, error } : { ok: false, error };
}

// Repo metadata for the New Session dialog: whether `cwd` is in a git work tree,
// its default branch, and the candidate base refs to offer in the autocomplete
// (local branches ∪ remote tracking branches, default first, deduped). Never
// throws — a non-repo returns { isRepo:false }.
async function repoInfo(cwd) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { isRepo: false, repo: null, defaultBranch: null, branches: [] };
  const def = await defaultBranch(repo);
  const locals = (await git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']))
    .stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  const remotes = (await git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']))
    .stdout.split('\n').map((s) => s.trim()).filter(Boolean)
    .filter((r) => !r.endsWith('/HEAD'));
  const ordered = [];
  const seen = new Set();
  for (const b of [def, ...locals, ...remotes]) {
    if (b && !seen.has(b)) { seen.add(b); ordered.push(b); }
  }
  return { isRepo: true, repo, defaultBranch: def, branches: ordered };
}

// Does this worktree hold work that removing it would destroy? `--porcelain`
// covers modified, staged and UNTRACKED files; untracked matters most here,
// because a seat that wrote a report or a scratch design and never `git add`ed
// it is the exact case an operator would call "my work", and `git worktree
// remove --force` deletes it with everything else.
//
// UNKNOWN, not clean, when git can't answer: `{ ok: false }` must never be read
// as "nothing to lose" — the caller's fail-safe direction is to keep the tree.
// Committed work is deliberately NOT counted: it survives on the branch.
//
// The deliberate boundary: `--porcelain` honors .gitignore, so a seat whose only
// output went to an ignored path (node_modules, a build dir, a scratch file the
// repo excludes) reads CLEAN and its tree is force-removed. That is the intended
// trade — a repo declares ignored paths disposable, and counting them would make
// every seat in a repo with a build dir permanently undiscardable — but it means
// this answers "is there work git would track", not "is this directory empty".
async function isDirty(worktreePath) {
  const wt = worktreePath && path.resolve(String(worktreePath));
  if (!wt) return { ok: false, error: 'No worktree path given' };
  let linkedModules = false;
  try { linkedModules = fs.lstatSync(path.join(wt, 'node_modules')).isSymbolicLink(); } catch { linkedModules = false; }
  const status = ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=dirty'];
  const args = linkedModules ? [...status, '--', '.', ':(exclude)node_modules'] : status;
  const r = await git(wt, args, { timeout: 60000 });
  if (!r.ok) return { ok: false, error: (r.stderr || 'git status failed').trim() };
  return { ok: true, dirty: r.stdout.trim().length > 0 };
}

async function uncommittedIn(worktreePath) {
  const wt = worktreePath && path.resolve(String(worktreePath));
  if (!wt) return { ok: false, error: 'No worktree path given' };
  if (!await isWorktreeRoot(wt)) return { ok: false, error: `${wt} is not the root of a git work tree` };
  const r = await git(wt, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=normal', '--ignore-submodules=none'], { timeout: 60000 });
  if (!r.ok) return { ok: false, error: (r.stderr || 'git status failed').trim() };
  let linkedModules = false;
  try { linkedModules = fs.lstatSync(path.join(wt, 'node_modules')).isSymbolicLink(); } catch { linkedModules = false; }
  const out = { ok: true, staged: [], changed: [], untracked: [] };
  for (const row of r.stdout.split('\0')) {
    if (!row) continue;
    const name = row.slice(3);
    if (row.startsWith('??')) {
      if (!(linkedModules && name === 'node_modules')) out.untracked.push(name);
      continue;
    }
    if (row[0] !== ' ') out.staged.push(name);
    if (row[1] !== ' ') out.changed.push(name);
  }
  return out;
}

// Remove a worktree. --force covers a dirty tree / lingering handles (the PTY
// is already dead by the time this runs on kill). Best-effort: also prunes the
// admin entry. Refuses to remove the main working tree (guard: the path must be
// a registered LINKED worktree).
async function removeWorktree(worktreePath, opts) {
  const wt = worktreePath && path.resolve(String(worktreePath));
  if (!wt) return { ok: false, error: 'No worktree path given' };
  if (!fs.existsSync(wt)) {
    const repo = opts && opts.repo ? String(opts.repo) : null;
    if (repo) await git(repo, ['worktree', 'prune']);
    const gone = opts && opts.deleteBranch ? String(opts.deleteBranch) : null;
    if (!gone) return { ok: true, gone: true };
    const d = repo ? await deleteBranch(repo, gone) : { ok: false, error: 'no repo given to delete the branch in' };
    return d.ok ? { ok: true, gone: true, branchDeleted: gone } : { ok: true, gone: true, branchDeleted: null, branchError: d.error };
  }
  // Anchor git at the worktree itself so we can find its repo, then confirm it's
  // a linked worktree (not the primary checkout) before removing anything.
  const list = await git(wt, ['worktree', 'list', '--porcelain']);
  if (!list.ok) return { ok: false, error: 'Not a git worktree (or git unavailable)' };
  const entries = parseWorktreeList(list.stdout);
  // git prints canonical (realpath'd) paths, while `wt` may still contain a
  // symlinked prefix (e.g. macOS /tmp → /private/tmp). Compare via realpath so
  // the self-match — and thus the main-tree guard below — is reliable.
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const wtReal = real(wt);
  const self = entries.find((e) => e.path && real(e.path) === wtReal);
  if (!self) return { ok: false, error: 'Path is not a registered worktree' };
  if (self.bare || entries.indexOf(self) === 0) {
    return { ok: false, error: 'Refusing to remove the main working tree' };
  }
  const repo = entries[0] && entries[0].path;
  const r = await git(wt, ['worktree', 'remove', '--force', wt]);
  if (!r.ok) {
    await git(repo, ['worktree', 'prune']);
    return { ok: false, error: (r.stderr || 'git worktree remove failed').trim() };
  }
  const branch = opts && opts.deleteBranch ? String(opts.deleteBranch) : null;
  if (!branch) return { ok: true };
  const d = await deleteBranch(repo, branch);
  return d.ok ? { ok: true, branchDeleted: branch } : { ok: true, branchDeleted: null, branchError: d.error };
}

async function headSha(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const r = await git(dir, ['rev-parse', 'HEAD']);
  return r.ok ? (r.stdout.trim() || null) : null;
}

async function revParse(cwd, ref) {
  const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok ? (r.stdout.trim() || null) : null;
}

function revParseSync(cwd, ref) {
  if (!cwd || !ref) return null;
  const r = gitSync(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok ? (r.stdout.trim() || null) : null;
}

async function refState(cwd, ref) {
  const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (r.code === 0) return 'present';
  return r.code === 1 ? 'gone' : 'unknown';
}

function linkedTreeSync(root, dir) {
  if (!root || !dir || !fs.existsSync(dir)) return null;
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const top = gitSync(dir, ['rev-parse', '--show-toplevel']);
  const common = gitSync(dir, ['rev-parse', '--git-common-dir']);
  const rootTop = gitSync(root, ['rev-parse', '--show-toplevel']);
  const rootCommon = gitSync(root, ['rev-parse', '--git-common-dir']);
  if (!top.ok || !common.ok || !rootTop.ok || !rootCommon.ok) return null;
  const treePath = real(top.stdout.trim());
  if (!treePath || treePath === real(rootTop.stdout.trim())) return null;
  if (real(path.resolve(dir, common.stdout.trim())) !== real(path.resolve(root, rootCommon.stdout.trim()))) return null;
  const br = gitSync(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = br.ok ? br.stdout.trim() : '';
  return branch ? { path: treePath, branch } : null;
}

function mergeBaseSync(cwd, a, b) {
  if (!cwd || !a || !b) return null;
  const r = gitSync(cwd, ['merge-base', a, b]);
  const sha = r.ok ? r.stdout.trim().split('\n')[0] : '';
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
}

function currentBranchSync(cwd) {
  const r = gitSync(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.ok ? (r.stdout.trim() || null) : null;
}

function headShaSync(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  try {
    const out = execFileSync('git', safeGitArgs(['-C', dir, 'rev-parse', 'HEAD']),
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const sha = String(out || '').trim();
    return /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
  } catch { return null; }
}

function headLogSync(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  try {
    const out = execFileSync('git', safeGitArgs(['-C', dir, 'log', '-1', '--format=%h %s']),
      { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    const line = String(out || '').split('\n')[0].trim();
    const m = /^([0-9a-f]{7,40})(?: (.*))?$/.exec(line);
    if (!m) return null;
    return { sha: m[1], subject: (m[2] || '').trim() };
  } catch { return null; }
}

async function isWorktreeRoot(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  const r = await git(dir, ['rev-parse', '--show-toplevel']);
  if (!r.ok) return false;
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  return real(r.stdout.trim()) === real(dir);
}

async function checkoutDetached({ repoTop, dir, ref } = {}) {
  const where = repoTop && String(repoTop).trim();
  if (!where) return { ok: false, error: 'No repository given' };
  const repo = await repoToplevel(where);
  if (!repo) return { ok: false, error: `Not inside a git repository: ${where}` };
  const dest = dir && String(dir).trim() ? path.resolve(String(dir).trim()) : null;
  if (!dest) return { ok: false, error: 'No worktree path given' };
  const want = String(ref || '').trim();
  if (!want) return { ok: false, error: 'No ref given' };
  if (!/^[A-Za-z0-9._/-]{1,128}$/.test(want) || want.includes('..')) {
    return { ok: false, error: `Invalid ref: ${want}` };
  }

  const resolve = async () => {
    const r = await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${want}^{commit}`]);
    return r.ok ? (r.stdout.trim() || null) : null;
  };
  let sha = await resolve();
  if (!sha) {
    await git(repo, ['fetch', '--quiet'], { timeout: FETCH_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    sha = await resolve();
  }
  if (!sha) return { ok: false, error: `ref ${want} does not resolve in ${where}` };

  await releaseGoneRegistration(repo, { dest });
  if (await isWorktreeRoot(dest)) {
    const co = await git(dest, ['checkout', '--detach', sha]);
    if (!co.ok) return { ok: false, error: (co.stderr || 'git checkout --detach failed').trim() };
  } else {
    try { fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch {}
    const add = await git(repo, ['worktree', 'add', '--detach', dest, sha]);
    if (!add.ok) return { ok: false, error: (add.stderr || 'git worktree add failed').trim() };
  }
  return { ok: true, path: dest, ref: want, sha, repo };
}

// Parse `git worktree list --porcelain` into [{ path, branch, bare, head,
// detached, locked, prunable }]. The first block is always the main working tree.
function parseWorktreeList(out) {
  const blocks = String(out).split(/\n\n+/).filter(Boolean);
  return blocks.map((block) => {
    const rec = { path: null, branch: null, head: null, bare: false, detached: false, locked: false, prunable: false };
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) rec.path = line.slice('worktree '.length);
      else if (line.startsWith('branch ')) rec.branch = line.slice('branch '.length);
      else if (line.startsWith('HEAD ')) rec.head = line.slice('HEAD '.length);
      else if (line === 'bare') rec.bare = true;
      else if (line === 'detached') rec.detached = true;
      else if (line.startsWith('locked')) rec.locked = true;
      // A worktree whose DIRECTORY is gone stays registered until someone prunes,
      // and is otherwise indistinguishable from a live one in this output. A
      // caller deciding whether a recorded tree can still be used has no other
      // signal — an existence check on the path is a race and misses a dir that
      // exists but no longer holds the worktree.
      else if (line.startsWith('prunable')) rec.prunable = true;
    }
    return rec;
  });
}

// List the worktrees of the repo containing `cwd`, for the management pane.
// Returns { ok, repo, worktrees:[{ path, branch, head, isMain, detached,
// locked, prunable }] } — isMain flags the primary checkout (first entry),
// prunable that the directory is gone. branch is the short name (refs/heads/x →
// x). Never throws.
async function listWorktrees(cwd) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, error: 'Not inside a git repository', repo: null, worktrees: [] };
  const r = await git(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return { ok: false, error: (r.stderr || 'git worktree list failed').trim(), repo, worktrees: [] };
  const entries = parseWorktreeList(r.stdout);
  const worktrees = entries.map((e, i) => ({
    path: e.path,
    branch: e.branch ? e.branch.replace(/^refs\/heads\//, '') : null,
    head: e.head ? e.head.slice(0, 8) : null,
    isMain: i === 0,
    detached: e.detached,
    locked: e.locked,
    prunable: e.prunable,
  }));
  return { ok: true, repo, worktrees };
}

async function ticketTreeCheck({ root, row, others = [], run = git }) {
  const no = (reason) => ({ ok: false, reason });
  const treeOf = (t) => {
    const { path: dir, branch } = (t && t.worktree) || {};
    return { dir: typeof dir === 'string' && path.isAbsolute(dir) ? dir : null, branch: typeof branch === 'string' && branch ? branch : null };
  };
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const { dir, branch } = treeOf(row);
  if (!dir || !branch) return no('folder-not-recorded');
  const list = await run(root, ['worktree', 'list', '--porcelain']);
  if (!list || !list.ok) return no('folder-unread');
  const want = real(dir);
  const entries = parseWorktreeList(list.stdout);
  const at = entries.findIndex((e) => e.path && real(e.path) === want);
  if (at === -1) return no('folder-not-listed');
  if (entries[at].bare) return no('folder-bare');
  if (at === 0) return no('folder-is-primary');
  if (entries[at].prunable) return no('folder-prunable');
  if (entries[at].branch !== `refs/heads/${branch}`) return no('branch-mismatch');
  const taken = others.map(treeOf);
  if (taken.some((t) => t.dir && real(t.dir) === want)) return no('folder-shared');
  if (taken.some((t) => t.branch === branch)) return no('branch-shared');
  return { ok: true };
}

// Commits a ticket branch added on top of its base — the zero-commit waste
// counter reads this to find worktrees minted for tickets that closed having
// produced nothing.
//
// `base..branch` counts commits reachable from the branch and NOT from the
// base, so base-side movement while the ticket was open cannot inflate it; an
// explicit merge-base step would compute the same number for one more git call.
//
// count 0 with ok:true is the ANSWER, not a failure — the zero-commit case is
// exactly what the counter grades, so a caller must not read falsy as unknown.
// Unknown is `ok:false` / a null count.
//
// The base is never the raw `HEAD` ref, which is what makes this readable at
// all. `HEAD` is whatever branch the main checkout happens to sit on when the
// ticket closes, and it flips the answer BOTH ways: a branch already merged
// into HEAD counts 0 (the counter accuses the tickets that shipped), and a HEAD
// parked on an unrelated branch counts every commit on the ticket's side of the
// fork as work (the leak detector reports clean). So: the mint-time SHA when the
// record carries one, else the merge base against the repo's default branch,
// else unknown. `base` in the result names which was used.
//
// The merge-base path is only as stable as `defaultBranch()`, whose last resort
// IS the current branch of the main checkout — so a repo with no origin/HEAD and
// no main/master degrades to exactly the moving base described above. The
// recorded `base` is what makes that case auditable rather than silent.
async function commitsOnBranch(cwd, branch, base = null) {
  const repo = await repoToplevel(cwd);
  if (!repo || !branch) return { ok: false, count: null, error: 'no repo or branch' };
  let against = base && String(base).trim() ? String(base).trim() : null;
  if (against && !(await git(repo, ['rev-parse', '--verify', '--quiet', `${against}^{commit}`])).ok) {
    against = null;   // a mint-time SHA can be gone (rebased, gc'd) — fall through
  }
  if (!against) {
    const def = await defaultBranch(repo);
    if (!def) return { ok: false, count: null, error: 'no base and no default branch' };
    const mb = await git(repo, ['merge-base', def, branch]);
    if (!mb.ok || !mb.stdout.trim()) {
      return { ok: false, count: null, error: (mb.stderr || 'no merge base').trim() };
    }
    against = mb.stdout.trim();
  }
  const r = await git(repo, ['rev-list', '--count', `${against}..${branch}`]);
  if (!r.ok) return { ok: false, count: null, error: (r.stderr || 'rev-list failed').trim() };
  const n = parseInt(r.stdout.trim(), 10);
  if (!Number.isFinite(n)) return { ok: false, count: null, error: 'unparsable count' };
  return { ok: true, count: n, base: against };
}

const FIRST_FEW_BYTES = 8000;
const DIFF_TEXT_CAP = 256 * 1024 * 1024;
const RAW_DIFF_BUFFER = 256 * 1024 * 1024;
const BINARY_OMIT_BYTES = 256 * 1024;
const NULL_SHA_RE = /^0+$/;

function parseRawDiffZ(out) {
  const parts = String(out || '').split('\0');
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i].startsWith(':')) continue;
    const [srcMode, dstMode, srcSha, dstSha, status = ''] = parts[i].slice(1).split(' ');
    const src = parts[++i];
    const dst = /^[RC]/.test(status) ? parts[++i] : src;
    entries.push({ srcMode, dstMode, srcSha, dstSha, status: status.charAt(0), src, dst });
  }
  return entries;
}

async function blobsByContent(repo, shas) {
  const blobs = new Map();
  if (!shas.length) return { ok: true, blobs, error: null };
  let pending = Buffer.alloc(0);
  let cur = null;
  let left = 0;
  const sink = (chunk) => {
    let i = 0;
    while (i < chunk.length) {
      if (!cur) {
        const nl = chunk.indexOf(10, i);
        if (nl < 0) { pending = Buffer.concat([pending, chunk.subarray(i)]); return; }
        const line = Buffer.concat([pending, chunk.subarray(i, nl)]).toString('utf8');
        pending = Buffer.alloc(0);
        i = nl + 1;
        const [sha, type, size] = line.split(' ');
        if (type !== 'blob' || !/^\d+$/.test(size || '')) continue;
        cur = { size: Number(size), binary: false };
        blobs.set(sha, cur);
        left = cur.size + 1;
        continue;
      }
      const take = Math.min(left, chunk.length - i);
      const pos = cur.size + 1 - left;
      const checkTo = Math.min(FIRST_FEW_BYTES, cur.size);
      if (!cur.binary && pos < checkTo && chunk.subarray(i, i + Math.min(take, checkTo - pos)).includes(0)) cur.binary = true;
      i += take;
      left -= take;
      if (left === 0) cur = null;
    }
  };
  const r = await git(repo, ['cat-file', '--batch'], { input: `${shas.join('\n')}\n`, sink });
  if (!r.ok) return { ok: false, blobs: null, error: (r.stderr || 'git cat-file failed').trim() };
  const missing = shas.filter((s) => !blobs.has(s));
  if (missing.length) return { ok: false, blobs: null, error: `git cat-file returned no blob for ${missing.join(', ')}` };
  return { ok: true, blobs, error: null };
}

async function changedBlobs(repo, base, head) {
  const raw = await git(repo, ['diff', '--raw', '-z', '--no-abbrev', '--no-ext-diff', '--ignore-submodules=none', `${base}..${head}`], { maxBuffer: RAW_DIFF_BUFFER });
  if (!raw.ok) return { ok: false, error: (raw.stderr || 'git diff --raw failed').trim() };
  const entries = parseRawDiffZ(raw.stdout);
  const isBlob = (mode, sha) => mode !== '160000' && !NULL_SHA_RE.test(sha || '0');
  const shas = new Set();
  for (const e of entries) {
    if (isBlob(e.srcMode, e.srcSha)) shas.add(e.srcSha);
    if (isBlob(e.dstMode, e.dstSha)) shas.add(e.dstSha);
  }
  const b = await blobsByContent(repo, [...shas]);
  if (!b.ok) return { ok: false, error: b.error };
  const omitted = [];
  const kept = [];
  for (const e of entries) {
    const gone = NULL_SHA_RE.test(e.dstSha || '0');
    const sha = gone ? e.srcSha : e.dstSha;
    const blob = isBlob(gone ? e.srcMode : e.dstMode, sha) ? b.blobs.get(sha) : null;
    if (blob && blob.binary && blob.size >= BINARY_OMIT_BYTES) {
      omitted.push({ status: e.status, path: gone ? e.src : e.dst, from: e.src !== e.dst ? e.src : null, bytes: blob.size, blob: sha, entry: e });
    } else {
      const sizes = [e.srcSha, e.dstSha].map((s) => (b.blobs.get(s) || { size: 0 }).size);
      kept.push({ path: e.dst, bytes: Math.max(...sizes), entry: e });
    }
  }
  const keptPaths = new Set(kept.flatMap((k) => [k.entry.src, k.entry.dst]));
  const excluded = new Set();
  for (const o of omitted) {
    excluded.add(o.path);
    if (o.status === 'R') excluded.add(o.from);
  }
  for (const p of keptPaths) excluded.delete(p);
  return {
    ok: true,
    omitted: omitted.map(({ entry, ...o }) => o),
    excluded: [...excluded],
    largest: kept.sort((x, y) => y.bytes - x.bytes).slice(0, 5).map(({ path: p, bytes }) => ({ path: p, bytes })),
  };
}

// The diff a cold reviewer actually reads, as text.
//
// `--no-ext-diff` is the SAME failure through a different door, and is likewise
// not optional. An external driver — `GIT_EXTERNAL_DIFF`, or a `.gitattributes`
// `diff=<name>` on one path — replaces git's output with the driver's, so the
// diff arrives with no hunks and, for a per-path driver, no `diff --git` header
// for exactly the file the driver covers. A cold reviewer handed that reviews
// nothing while truthfully reporting it read the diff; a caller parsing the
// headers silently reads the covered file as absent. Neither is detectable
// downstream, which is why it is refused HERE rather than guarded at each
// caller. Measured (git 2.52.0): a per-path driver yields 1 header where 2 are
// due, and a global one yields 0.
//
// The flag is ancient and carries no version risk. `--default-prefix` is
// deliberately NOT added beside it: it needs git >= 2.41 and ERRORS on older
// git, turning every caller's result into `ok:false` — a hard failure traded
// for a parsing residual whose error direction is already safe.
//
// Both refs are verified before the diff so a gone base SHA (rebased, gc'd)
// lands as a legible error rather than git's bare exit 128.
async function diffText(cwd, base, head, { maxBuffer = DIFF_TEXT_CAP } = {}) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, text: null, error: 'not a git repository' };
  if (!base || !head) return { ok: false, text: null, error: 'no base or head given' };
  const resolved = {};
  for (const ref of [base, head]) {
    const v = await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!v.ok) return { ok: false, text: null, headSha: null, error: `ref does not resolve: ${ref}` };
    resolved[ref] = v.stdout.trim() || null;
  }
  const [from, to] = [resolved[base], resolved[head]];
  const changed = await changedBlobs(repo, from, to);
  if (!changed.ok) return { ok: false, text: null, headSha: null, error: changed.error };
  const pathspec = changed.excluded.length ? ['--', ...changed.excluded.map((p) => `:(exclude,literal)${p}`)] : [];
  const chunks = [];
  let bytes = 0;
  const sink = (chunk) => {
    bytes += chunk.length;
    if (bytes <= maxBuffer) chunks.push(chunk);
  };
  // These flags are QUOTED back to the lead by team-tickets.js's CHECK 4 failure
  // messages so they can re-run the command by hand. That copy went stale once;
  // sweep it when this argv changes.
  const r = await git(repo, ['diff', '--text', '--no-ext-diff', '--ignore-submodules=none', '--submodule=short', '-U20', `${from}..${to}`, ...pathspec], { sink });
  if (!r.ok) return { ok: false, text: null, headSha: null, error: (r.stderr || 'git diff failed').trim() };
  if (bytes > maxBuffer) {
    const largest = changed.largest.map((f) => `${f.path} (${f.bytes} bytes)`).join(', ') || 'none';
    return {
      ok: false, text: null, headSha: null,
      error: `the text diff is ${bytes} bytes, over the ${maxBuffer}-byte limit for one review diff; largest changed text files: ${largest}`,
    };
  }
  return { ok: true, text: Buffer.concat(chunks).toString('utf8'), headSha: resolved[head], omitted: changed.omitted, error: null };
}

async function diffNames(cwd, base, head, pathspec = []) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, names: null, error: 'not a git repository' };
  if (!base || !head) return { ok: false, names: null, error: 'no base or head given' };
  const args = ['diff', '--name-only', '--ignore-submodules=none', '--submodule=short', `${base}..${head}`];
  if (pathspec.length) args.push('--', ...pathspec);
  const r = await git(repo, args);
  if (!r.ok) return { ok: false, names: null, error: (r.stderr || 'git diff --name-only failed').trim() };
  return { ok: true, names: r.stdout.split('\n').map((s) => s.trim()).filter(Boolean), error: null };
}

async function mergeBase(cwd, a, b, { all = false } = {}) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, sha: null, error: 'not a git repository' };
  if (!a || !b) return { ok: false, sha: null, error: 'no refs given' };
  const r = await git(repo, all ? ['merge-base', '--all', a, b] : ['merge-base', a, b]);
  const shas = r.ok ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
  const sha = shas[0] || '';
  if (!r.ok || !sha) return { ok: false, sha: null, error: (r.stderr || 'git merge-base found no common ancestor').trim() };
  return all ? { ok: true, sha, shas, error: null } : { ok: true, sha, error: null };
}

async function fileAt(cwd, ref, relPath, { maxBuffer = 8 * 1024 * 1024 } = {}) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, text: null, error: 'not a git repository' };
  if (!ref || !relPath) return { ok: false, text: null, error: 'no ref or path given' };
  const r = await git(repo, ['show', `${ref}:${relPath}`], { maxBuffer });
  if (!r.ok) return { ok: false, text: null, error: (r.stderr || 'git show failed').trim() };
  return { ok: true, text: r.stdout, error: null };
}

// Which branch the checkout at `cwd` is actually ON, and its HEAD sha.
//
// NOT `defaultBranch()`, which answers what the repo's mainline is CALLED — a
// caller about to write to this checkout needs to know where the write would
// land, and those two disagree exactly when it matters (a checkout parked on a
// feature branch, or detached mid-rebase). A detached HEAD is `ok:false`, never
// a branch named "HEAD".
async function currentBranch(cwd) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, branch: null, head: null, error: 'not a git repository' };
  const r = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const name = r.ok ? r.stdout.trim() : '';
  if (!name || name === 'HEAD') {
    return { ok: false, branch: null, head: null, error: (r.stderr || 'the checkout is detached').trim() };
  }
  const h = await git(repo, ['rev-parse', 'HEAD']);
  return { ok: true, branch: name, head: h.ok ? h.stdout.trim() : null, repo };
}

const UNRELEASED_RE = /^## +\[?Unreleased\]?/;

function unreleasedBounds(lines) {
  const h = lines.findIndex((l) => UNRELEASED_RE.test(l));
  if (h < 0) return null;
  const n = lines.findIndex((l, i) => i > h && /^## /.test(l));
  return { h, n: n < 0 ? lines.length : n };
}

function headingsAdded(baseText, oursText) {
  const had = new Set(baseText.split('\n').filter((l) => /^## /.test(l)));
  return oursText.split('\n').filter((l) => /^## /.test(l) && !had.has(l));
}

function unreleasedInsertions(diffU0, baseText) {
  const bounds = unreleasedBounds(baseText.split('\n'));
  if (!bounds) return { ok: false, reason: 'the merge base has no `## Unreleased` section' };
  const added = [];
  for (const h of diffHunksU0(diffU0)) {
    if (h.removed.some((l) => l.trim())) return { ok: false, reason: `deleted or rewrote ${h.count} line(s) of CHANGELOG.md` };
    if (!h.added.length) continue;
    const after = h.count ? h.at - 1 : h.at;
    if (after < bounds.h + 1 || after > bounds.n) return { ok: false, reason: 'added lines outside the merge base\'s `## Unreleased` section' };
    for (const line of h.added) {
      if (/^## /.test(line)) return { ok: false, reason: 'added a `## ` heading' };
      added.push(line);
    }
  }
  return { ok: true, added: added.filter((l) => l.trim()) };
}

function diffHunksU0(diffU0) {
  const hunks = [];
  let cur = null;
  for (const l of diffU0.split('\n')) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(l);
    if (m) {
      cur = { at: Number(m[1]), count: m[2] === undefined ? 1 : Number(m[2]), removed: [], added: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur) continue;
    if (l.startsWith('-')) cur.removed.push(l.slice(1));
    else if (l.startsWith('+')) cur.added.push(l.slice(1));
  }
  return hunks;
}

function restoreDroppedBlanks(baseText, hunks) {
  const base = baseText.split('\n');
  const eof = baseText.endsWith('\n') ? base.length - 1 : base.length;
  const out = [];
  let pos = 0;
  for (const h of hunks) {
    const start = h.count ? h.at - 1 : h.at;
    out.push(...base.slice(pos, start));
    const end = start + h.count;
    const nextIsHeading = end >= eof || /^## /.test(base[end]);
    const blanksFirst = start > 0 && /^## /.test(base[start - 1]) && !nextIsHeading;
    out.push(...(blanksFirst ? [...h.removed, ...h.added] : [...h.added, ...h.removed]));
    pos = end;
  }
  out.push(...base.slice(pos));
  return out.join('\n');
}

function placeUnderUnreleased(oursText, added) {
  const lines = oursText.split('\n');
  const b = unreleasedBounds(lines);
  if (!b) return { ok: false, reason: 'master\'s CHANGELOG.md has no `## Unreleased` heading to move the lines under' };
  const existing = lines.slice(b.h + 1, b.n);
  const have = new Set(existing);
  const fresh = added.filter((l) => !have.has(l));
  if (!fresh.length) return { ok: true, text: oursText, count: 0 };
  let s = 0;
  let e = existing.length;
  while (s < e && !existing[s].trim()) s++;
  while (e > s && !existing[e - 1].trim()) e--;
  const out = [...lines.slice(0, b.h + 1), '', ...existing.slice(s, e), ...fresh, '', ...lines.slice(b.n)];
  return { ok: true, text: out.join('\n'), count: fresh.length };
}

async function showText(repo, spec) {
  const r = await git(repo, ['show', spec], { maxBuffer: 32 * 1024 * 1024 });
  return r.ok ? r.stdout : null;
}

async function blobInsertions(repo, baseBlob, theirsBlob, baseText) {
  const d = await git(repo, ['diff', '--no-color', '--no-ext-diff', '--text', '-U0', baseBlob, theirsBlob]);
  if (!d.ok) return { ok: false, reason: `could not diff the base against theirs: ${(d.stderr || '').trim() || `exit ${d.code}`}` };
  return unreleasedInsertions(d.stdout || '', baseText);
}

async function rehomeAfterCleanMerge(repo, headBefore, sha) {
  const touched = await git(repo, ['diff', '--name-only', headBefore, sha, '--', 'CHANGELOG.md']);
  if (!touched.ok || !(touched.stdout || '').trim()) return null;
  const mb = await git(repo, ['merge-base', headBefore, `${sha}^2`]);
  const base = mb.ok ? mb.stdout.trim() : '';
  if (!base) return null;
  const [baseText, oursText, mergedText] = await Promise.all(
    [base, headBefore, sha].map((ref) => showText(repo, `${ref}:CHANGELOG.md`)));
  if (baseText == null || oursText == null || mergedText == null) return null;
  if (!headingsAdded(baseText, oursText).length) return null;
  const ins = await blobInsertions(repo, `${base}:CHANGELOG.md`, `${sha}^2:CHANGELOG.md`, baseText);
  if (!ins.ok || !ins.added.length) return null;
  const released = (t) => {
    const L = t.split('\n');
    const b = unreleasedBounds(L);
    return b ? L.slice(b.n).join('\n') : t;
  };
  if (released(mergedText) === released(oursText)) return null;
  const placed = placeUnderUnreleased(oursText, ins.added);
  if (!placed.ok) return { sha, rehomeFailed: placed.reason };
  if (placed.text === mergedText) return null;
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), placed.text);
  const add = await git(repo, ['add', 'CHANGELOG.md']);
  const ci = add.ok ? await git(repo, ['commit', '--amend', '--no-edit']) : add;
  if (!ci.ok) {
    await git(repo, ['checkout', 'HEAD', '--', 'CHANGELOG.md']);
    return { sha, rehomeFailed: `amending the merge commit failed: ${(ci.stderr || ci.stdout || '').trim() || `exit ${ci.code}`}` };
  }
  const after = await git(repo, ['rev-parse', 'HEAD']);
  const newSha = after.ok ? after.stdout.trim() : null;
  if (!newSha) return { sha, rehomeFailed: 'HEAD could not be read after the amend' };
  return placed.count ? { sha: newSha, rehomed: { file: 'CHANGELOG.md', lines: placed.count } } : { sha: newSha };
}

async function commitResolvedMerge(repo, messageFile, headBefore, no, files = ['CHANGELOG.md']) {
  for (const file of files) {
    const add = file === 'CHANGELOG.md'
      ? await git(repo, ['add', 'CHANGELOG.md'])
      : await git(repo, ['add', '--', `:(literal)${file}`]);
    if (!add.ok) return no(`\`git add ${file}\` failed: ${(add.stderr || add.stdout || '').trim() || `exit ${add.code}`}`);
  }
  const ci = await git(repo, ['commit', '--no-edit', '-F', String(messageFile)]);
  if (!ci.ok) return no(`the merge commit failed: ${(ci.stderr || ci.stdout || '').trim() || `exit ${ci.code}`}`);
  const after = await git(repo, ['rev-parse', 'HEAD']);
  const sha = after.ok ? after.stdout.trim() : null;
  if (!sha || sha === headBefore) return no('HEAD did not move after the union commit');
  const second = await git(repo, ['rev-parse', `${sha}^2`]);
  if (!second.ok) return no('the union commit has no second parent, so it is not a merge commit');
  const mh = await git(repo, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
  if (mh.ok && mh.stdout.trim()) return no('MERGE_HEAD survived the union commit, so the merge is still in progress');
  return { ok: true, sha, moved: true, headBefore };
}

async function unionChangelogConflict(repo, messageFile, headBefore, unionPaths = [], regenPaths = []) {
  const conflicted = await git(repo, ['diff', '--name-only', '--diff-filter=U']);
  if (!conflicted.ok) return { ok: false, reason: `could not list the conflicted paths: ${(conflicted.stderr || '').trim() || `exit ${conflicted.code}`}` };
  const paths = (conflicted.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (paths.length === 0) return { ok: false, reason: 'the merge failed with no conflicted path, so there is no content conflict to resolve' };
  const no = (reason) => ({ ok: false, conflict: true, reason });
  const listed = new Set(Array.isArray(unionPaths) ? unionPaths : []);
  const regen = new Map((Array.isArray(regenPaths) ? regenPaths : []).filter((r) => r && typeof r.file === 'string').map((r) => [r.file, r]));
  if (!listed.size && !regen.size && (paths.length !== 1 || paths[0] !== 'CHANGELOG.md')) {
    return no(`the conflict is not CHANGELOG.md alone (conflicted: ${paths.join(', ')})`);
  }
  const outside = paths.filter((p) => p !== 'CHANGELOG.md' && !listed.has(p) && !regen.has(p));
  if (outside.length) {
    return no(`${outside.join(', ')} conflicted and ${outside.length === 1 ? 'is' : 'are'} neither CHANGELOG.md nor on the team's union-paths${regen.size ? ' or regen-paths' : ''} (conflicted: ${paths.join(', ')})`);
  }
  const resolved = [];
  const failed = [];
  const taken = [];
  let changelog = null;
  for (const file of paths) {
    if (file === 'CHANGELOG.md') {
      changelog = await changelogResolution(repo, no);
      if (!changelog.ok) return changelog;
      resolved.push({ file, text: changelog.text });
      continue;
    }
    if (regen.has(file)) {
      const r = await regenTakeSide(repo, file, regen.get(file));
      if (r.ok) { resolved.push({ file, text: null }); taken.push({ file, script: regen.get(file).script }); } else failed.push(r.reason);
      continue;
    }
    const r = await resolveListedConflict(repo, file);
    if (r.ok) resolved.push({ file, text: r.text });
    else failed.push(`${file}: ${r.reason}`);
  }
  if (failed.length) return no(failed.join('; '));
  for (const { file, text } of resolved) if (text != null) fs.writeFileSync(path.join(repo, file), text);
  const done = await commitResolvedMerge(repo, messageFile, headBefore, no, resolved.map((r) => r.file));
  if (!done.ok) return done;
  const unionedPaths = resolved.map((r) => r.file).filter((f) => f !== 'CHANGELOG.md' && !regen.has(f));
  return {
    ...done,
    ...(changelog && changelog.unioned ? { unioned: 'CHANGELOG.md' } : {}),
    ...(changelog && changelog.rehomed ? { rehomed: changelog.rehomed } : {}),
    ...(unionedPaths.length ? { unionedPaths } : {}),
    ...(taken.length ? { regen: taken } : {}),
  };
}

async function regenTakeSide(repo, file, entry) {
  const no = (reason) => ({ ok: false, reason: `${file}: ${reason}` });
  const staged = await git(repo, ['ls-files', '-u', '-z', '--', `:(literal)${file}`]);
  if (!staged.ok) return no(`could not read the stage modes: ${(staged.stderr || '').trim() || `exit ${staged.code}`}`);
  const stages = new Map((staged.stdout || '').split('\0').filter(Boolean).map((l) => { const [mode, , n] = l.split('\t')[0].split(' '); return [n, mode]; }));
  const missing = ['1', '2', '3'].filter((n) => !stages.has(n));
  if (missing.length) return no(`not a plain content conflict (stage ${missing.join(', ')} missing: a delete, rename or add on one side), so it is not rebuilt`);
  const modes = [...new Set(stages.values())];
  if (modes.length !== 1 || !['100644', '100755'].includes(modes[0])) return no(`not a plain content conflict (stage modes ${modes.join(', ')}), so it is not rebuilt`);
  const sides = await regenSidesGuard(repo, entry);
  if (!sides.ok) return no(sides.reason);
  const co = await git(repo, ['checkout', '--ours', '--', `:(literal)${file}`]);
  if (!co.ok) return no(`could not take the trunk side: ${(co.stderr || co.stdout || '').trim() || `exit ${co.code}`}`);
  return { ok: true };
}

async function regenSidesGuard(repo, entry) {
  const mb = await git(repo, ['merge-base', 'HEAD', 'MERGE_HEAD']);
  const base = mb.ok ? mb.stdout.trim() : '';
  if (!base) return { ok: false, reason: 'HEAD and MERGE_HEAD have no merge base, so the sides cannot be checked for generator changes' };
  for (const [side, label] of [['HEAD', 'the trunk side'], ['MERGE_HEAD', 'the branch side']]) {
    const r = await regenRangeGuard(repo, base, side, entry, label);
    if (!r.ok) return r;
  }
  return { ok: true };
}

async function regenRangeGuard(repo, from, to, entry, label) {
  const no = (reason) => ({ ok: false, reason });
  const named = [...(entry.gen || []), ...(entry.check || [])];
  const d = await git(repo, ['diff', '--name-only', from, to, '--', 'package.json', ...named.map((p) => `:(literal)${p}`)]);
  if (!d.ok) return no(`could not diff ${label} from ${from.slice(0, 12)}: ${(d.stderr || '').trim() || `exit ${d.code}`}`);
  const changed = (d.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const guarded = changed.filter((p) => p !== 'package.json');
  if (guarded.length) return no(`${label} changed ${guarded.join(', ')}, which the regen-paths setting names as the generator or freshness test of ${entry.file}, so it is not rebuilt`);
  if (changed.includes('package.json')) {
    const before = await scriptHooksAt(repo, from, entry.script);
    const after = await scriptHooksAt(repo, to, entry.script);
    if (!before.ok) return no(`package.json at ${from.slice(0, 12)}: ${before.reason}`);
    if (!after.ok) return no(`package.json on ${label}: ${after.reason}`);
    if (!isDeepStrictEqual(before.value, after.value)) return no(`${label} changed the "${entry.script}" script or its pre/post hooks in package.json, so ${entry.file} is not rebuilt`);
  }
  return { ok: true };
}

async function scriptHooksAt(repo, rev, name) {
  const s = await git(repo, ['show', `${rev}:package.json`]);
  if (!s.ok) return { ok: false, reason: (s.stderr || '').trim() || `exit ${s.code}` };
  try {
    const pkg = JSON.parse(s.stdout);
    const sc = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    return { ok: true, value: [sc[`pre${name}`], sc[name], sc[`post${name}`]] };
  } catch (e) {
    return { ok: false, reason: `does not parse as JSON (${e.message})` };
  }
}

const REGEN_TIMEOUT_MS = 120_000;

async function candidateState(dir) {
  const at = await git(dir, ['rev-parse', 'HEAD', 'HEAD^1', 'HEAD^2']);
  if (!at.ok) return { ok: false, reason: `could not read HEAD and its parents: ${(at.stderr || '').trim() || `exit ${at.code}`}` };
  const st = await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
  if (!st.ok) return { ok: false, reason: `could not read the status: ${(st.stderr || '').trim() || `exit ${st.code}`}` };
  const entries = [];
  const parts = (st.stdout || '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const xy = parts[i].slice(0, 2);
    const file = parts[i].slice(3);
    if (!(xy === '??' && (file === 'node_modules' || file === 'node_modules/'))) entries.push({ xy, file });
    if (parts[i][0] === 'R' || parts[i][0] === 'C') i++;
  }
  return { ok: true, heads: at.stdout.trim(), entries };
}

function runNpmScript(dir, script, { env, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('npm', ['run', script], { cwd: dir, env: env || withoutHostCredentials(process.env), stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    } catch (e) {
      resolve({ ok: false, reason: `npm run ${script} could not start: ${e.message}` });
      return;
    }
    let stderr = '';
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    const timer = setTimeout(() => {
      if (child.pid > 0) { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } }
      done({ ok: false, reason: `npm run ${script} passed its ${timeoutMs}ms time limit and was killed` });
    }, timeoutMs);
    child.stderr.on('data', (d) => { if (stderr.length < SINK_STDERR_CAP) stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); done({ ok: false, reason: `npm run ${script} could not start: ${e.message}` }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) done({ ok: false, reason: `npm run ${script} exited ${code == null ? signal : code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}` });
      else done({ ok: true });
    });
  });
}

async function regenerateCandidate({ dir, regen, regenPaths = [], link = null, env = null, timeoutMs = REGEN_TIMEOUT_MS }) {
  const no = (reason) => ({ ok: false, reason });
  const scripts = [...new Set(regen.map((r) => r.script))];
  const scriptOf = new Map([...regenPaths.filter((e) => scripts.includes(e.script)), ...regen].map((e) => [e.file, e.script]));
  const declared = [...scriptOf.keys()];
  for (const r of regen) {
    if (r.at === undefined) continue;
    const head = await git(dir, ['rev-parse', 'HEAD']);
    if (!head.ok) return no(`could not read HEAD: ${(head.stderr || '').trim() || `exit ${head.code}`}`);
    if (head.stdout.trim() === r.at) continue;
    const entry = regenPaths.find((e) => e.file === r.file) || r;
    const later = await regenRangeGuard(dir, r.at, 'HEAD', entry, 'a later tip');
    if (!later.ok) return { ...no(later.reason), later: true };
  }
  if (typeof link === 'function') {
    const w = link(dir);
    if (w) return no(`the candidate checkout has no dependencies and the loop never runs an install (${w})`);
  }
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch (e) { return no(`package.json in the candidate could not be read: ${e.message}`); }
  const any = (d) => !!d && typeof d === 'object' && Object.keys(d).length > 0;
  if ((any(pkg.dependencies) || any(pkg.devDependencies)) && !fs.existsSync(path.join(dir, 'node_modules'))) {
    return no('the candidate checkout has no node_modules and the loop never runs an install');
  }
  const sc = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const absent = scripts.filter((s) => typeof sc[s] !== 'string');
  if (absent.length) return no(`package.json in the candidate has no script ${absent.map((s) => `"${s}"`).join(', ')}`);
  const before = await candidateState(dir);
  if (!before.ok) return no(before.reason);
  if (before.entries.length) return no(`the candidate checkout is not clean before the rebuild: ${before.entries.map((e) => `${e.xy.trim() || '??'} ${e.file}`).join(', ')}`);
  for (const script of scripts) {
    const r = await runNpmScript(dir, script, { env, timeoutMs });
    if (!r.ok) return no(r.reason);
  }
  const after = await candidateState(dir);
  if (!after.ok) return no(after.reason);
  if (after.heads !== before.heads) return no('HEAD or its parents moved while the script ran');
  const stray = after.entries.filter((e) => !(declared.includes(e.file) && ['M ', ' M', 'MM'].includes(e.xy)));
  if (stray.length) return no(`the script changed more than the declared file(s): ${stray.map((e) => `${e.xy.trim() || '??'} ${e.file}`).join(', ')}`);
  const changed = new Set(after.entries.map((e) => e.file));
  const rebuilt = declared.filter((f) => changed.has(f) || regen.some((r) => r.file === f)).map((file) => ({ file, script: scriptOf.get(file) }));
  for (const { file } of rebuilt) {
    const add = await git(dir, ['add', '--', `:(literal)${file}`]);
    if (!add.ok) return no(`\`git add ${file}\` failed: ${(add.stderr || add.stdout || '').trim() || `exit ${add.code}`}`);
  }
  const ci = await git(dir, ['commit', '--amend', '--no-edit', '--allow-empty']);
  if (!ci.ok) return no(`the amend failed: ${(ci.stderr || ci.stdout || '').trim() || `exit ${ci.code}`}`);
  const at = await git(dir, ['rev-parse', 'HEAD', 'HEAD^{tree}', 'HEAD^1', 'HEAD^2']);
  if (!at.ok) return no(`could not read the amended commit: ${(at.stderr || '').trim() || `exit ${at.code}`}`);
  const [sha, tree, first, second] = at.stdout.trim().split('\n');
  const [, p1, p2] = before.heads.split('\n');
  if (first !== p1 || second !== p2) return no(`the amended commit's parents are ${first} and ${second}, not ${p1} and ${p2}`);
  return { ok: true, sha, tree, rebuilt };
}

async function changelogResolution(repo, no) {
  const stages = {};
  for (const n of [1, 2, 3]) {
    const s = await git(repo, ['rev-parse', '--verify', '--quiet', `:${n}:CHANGELOG.md`]);
    const blob = s.ok ? s.stdout.trim() : '';
    if (!blob) return no(`CHANGELOG.md has no stage-${n} blob, so this is an add/delete conflict rather than an adjacent insert`);
    stages[n] = blob;
  }
  const baseText = await showText(repo, stages[1]);
  const oursText = await showText(repo, stages[2]);
  if (baseText == null || oursText == null) return no('could not read the base or ours stage of CHANGELOG.md');
  if (headingsAdded(baseText, oursText).length) {
    return rehomeChangelogConflict(repo, stages, baseText, oursText, no);
  }
  const restored = {};
  for (const [n, side] of [[2, 'ours'], [3, 'theirs']]) {
    const d = await git(repo, ['diff', '--no-color', '--no-ext-diff', '--text', '-U0', stages[1], stages[n]]);
    if (!d.ok) return no(`could not diff the base against ${side}: ${(d.stderr || '').trim() || `exit ${d.code}`}`);
    const hunks = diffHunksU0(d.stdout || '');
    const removed = hunks.flatMap((h) => h.removed);
    const added = hunks.flatMap((h) => h.added);
    if (removed.some((l) => l.trim())) return no(`${side} deleted or rewrote ${removed.length} line(s) of CHANGELOG.md, which is not an insertion-only change`);
    if (!added.length) return no(`${side} added no line to CHANGELOG.md`);
    if (added.some((l) => /^## /.test(l))) {
      return no(`${side} inserted a \`## \` heading, so a union would file the other side's bullets under the wrong section`);
    }
    if (removed.length) restored[n] = restoreDroppedBlanks(baseText, hunks);
  }
  const tmp = [];
  try {
    for (const [n, label] of [[2, 'ours'], [1, 'base'], [3, 'theirs']]) {
      const show = await git(repo, ['show', `:${n}:CHANGELOG.md`]);
      if (!show.ok) return no(`could not read stage ${n} of CHANGELOG.md: ${(show.stderr || '').trim() || `exit ${show.code}`}`);
      const p = path.join(os.tmpdir(), `clodex-union-${label}-${process.pid}-${Date.now()}-${n}`);
      fs.writeFileSync(p, n in restored ? restored[n] : show.stdout);
      tmp.push(p);
    }
    const mf = await git(repo, ['merge-file', '-p', '--union', ...tmp]);
    if (!mf.ok) return no(`git merge-file --union exited ${mf.code}: ${(mf.stderr || '').trim()}`);
    if ((mf.stdout || '').split('\n').some((l) => /^(<{7} |={7}$|>{7} )/.test(l))) {
      return no('the union output still carries a conflict marker');
    }
    return { ok: true, text: mf.stdout, unioned: true };
  } finally {
    for (const p of tmp) { try { fs.unlinkSync(p); } catch {} }
  }
}

async function rehomeChangelogConflict(repo, stages, baseText, oursText, no) {
  const ins = await blobInsertions(repo, stages[1], stages[3], baseText);
  if (!ins.ok) {
    return no(`ours inserted a \`## \` heading (a release stamp) and theirs ${ins.reason}, so its CHANGELOG.md change is not only lines added inside the merge base's \`## Unreleased\` and cannot be moved under the current one`);
  }
  const placed = placeUnderUnreleased(oursText, ins.added);
  if (!placed.ok) return no(placed.reason);
  return { ok: true, text: placed.text, rehomed: placed.count ? { file: 'CHANGELOG.md', lines: placed.count } : null };
}

const isJsonObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function mergeJson3(base, ours, theirs, at = '$') {
  const no = (reason) => ({ ok: false, reason });
  if (isDeepStrictEqual(ours, theirs)) return { ok: true, value: ours };
  if (isDeepStrictEqual(base, ours)) return { ok: true, value: theirs };
  if (isDeepStrictEqual(base, theirs)) return { ok: true, value: ours };
  if (Array.isArray(base) && Array.isArray(ours) && Array.isArray(theirs)) {
    const keepsBase = (side) => side.length >= base.length && base.every((v, i) => isDeepStrictEqual(v, side[i]));
    if (!keepsBase(ours)) return no(`${at}: the trunk removed or changed an existing item, and the branch changed the array too`);
    if (!keepsBase(theirs)) return no(`${at}: the branch removed or changed an existing item, and the trunk changed the array too`);
    const trunkAdded = ours.slice(base.length);
    const value = [...ours];
    for (const v of theirs.slice(base.length)) if (!trunkAdded.some((a) => isDeepStrictEqual(a, v))) value.push(v);
    return { ok: true, value };
  }
  if (isJsonObject(base) && isJsonObject(ours) && isJsonObject(theirs)) {
    const value = {};
    const put = (k, v) => Object.defineProperty(value, k, { value: v, enumerable: true, writable: true, configurable: true });
    const keys = [...Object.keys(ours), ...Object.keys(theirs).filter((k) => !hasKey(ours, k))];
    for (const k of keys) {
      const where = `${at}.${k}`;
      const inBase = hasKey(base, k);
      const inOurs = hasKey(ours, k);
      const inTheirs = hasKey(theirs, k);
      if (inOurs && inTheirs) {
        const r = mergeJson3(inBase ? base[k] : undefined, ours[k], theirs[k], where);
        if (!r.ok) return r;
        put(k, r.value);
      } else if (!inBase) {
        put(k, inOurs ? ours[k] : theirs[k]);
      } else if (!isDeepStrictEqual(base[k], inOurs ? ours[k] : theirs[k])) {
        return no(`${where}: one side removed it and the other changed it`);
      }
    }
    return { ok: true, value };
  }
  return no(`${at}: changed differently on both sides`);
}

const JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

function scanJson(text) {
  let i = 0;
  const fail = (what) => { throw new Error(`${what} at offset ${i}`); };
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  const str = () => {
    const s = i++;
    for (;;) {
      const ch = text[i];
      if (ch === undefined) fail('unterminated string');
      if (ch === '"') { i++; break; }
      if (ch === '\\') { i += 2; continue; }
      if (ch < ' ') fail('control character in a string');
      i++;
    }
    return JSON.parse(text.slice(s, i));
  };
  const value = () => {
    ws();
    const start = i;
    const c = text[i];
    if (c === '[' || c === '{') {
      const isArray = c === '[';
      const close = isArray ? ']' : '}';
      const kids = [];
      const keys = new Set();
      i++;
      ws();
      if (text[i] === close) i++;
      else {
        for (;;) {
          ws();
          if (isArray) kids.push(value());
          else {
            if (text[i] !== '"') fail('expected a key');
            const keyStart = i;
            const key = str();
            if (keys.has(key)) fail(`duplicate key ${JSON.stringify(key)}`);
            keys.add(key);
            ws();
            if (text[i] !== ':') fail('expected a colon');
            i++;
            const v = value();
            kids.push({ key, start: keyStart, end: v.end, node: v });
          }
          ws();
          if (text[i] === ',') { i++; continue; }
          if (text[i] === close) { i++; break; }
          fail(`expected a comma or ${close}`);
        }
      }
      let v;
      if (isArray) v = kids.map((k) => k.value);
      else {
        v = {};
        for (const k of kids) Object.defineProperty(v, k.key, { value: k.node.value, enumerable: true, writable: true, configurable: true });
      }
      return { type: isArray ? 'array' : 'object', start, end: i, kids, value: v };
    }
    if (c === '"') { const v = str(); return { type: 'scalar', start, end: i, value: v }; }
    for (const lit of ['true', 'false', 'null']) {
      if (text.startsWith(lit, i)) { i += lit.length; return { type: 'scalar', start, end: i, value: JSON.parse(lit) }; }
    }
    JSON_NUMBER.lastIndex = i;
    const m = JSON_NUMBER.exec(text);
    if (!m || !m[0]) fail('expected a value');
    i += m[0].length;
    return { type: 'scalar', start, end: i, value: JSON.parse(m[0]) };
  };
  const root = value();
  ws();
  if (i !== text.length) fail('trailing text');
  return root;
}

function toEol(text, crlf) {
  const lf = text.replace(/\r\n/g, '\n');
  return crlf ? lf.replace(/\n/g, '\r\n') : lf;
}

function spliceEdit(t, r, extra, ctx) {
  const tk = t.kids;
  const rk = r.kids;
  if (!tk.length) {
    if (rk.length !== extra.length) return false;
    ctx.edits.push({ start: t.start + 1, end: t.end - 1, text: toEol(ctx.branch.slice(r.start + 1, r.end - 1), ctx.crlf) });
    return true;
  }
  let sep;
  if (tk.length >= 2) sep = ctx.trunk.slice(tk[tk.length - 2].end, tk[tk.length - 1].start);
  else {
    const k = rk.indexOf(extra[0]);
    if (k >= 1) sep = ctx.branch.slice(rk[k - 1].end, rk[k].start);
    else if (rk.length >= 2) sep = ctx.branch.slice(rk[0].end, rk[1].start);
    else sep = `,${ctx.trunk.slice(t.start + 1, tk[0].start)}`;
  }
  const at = tk[tk.length - 1].end;
  ctx.edits.push({ start: at, end: at, text: toEol(extra.map((n) => sep + ctx.branch.slice(n.start, n.end)).join(''), ctx.crlf) });
  return true;
}

const SPLICE_DECLINE = 'decline';
const SPLICE_CONFLICT = 'conflict';

function spliceWalk(b, t, r, ctx, keyPath = []) {
  if (isDeepStrictEqual(b.value, r.value) || isDeepStrictEqual(t.value, r.value)) return true;
  if (isDeepStrictEqual(b.value, t.value)) {
    ctx.edits.push({ start: t.start, end: t.end, text: toEol(ctx.branch.slice(r.start, r.end), ctx.crlf), keyPath });
    return true;
  }
  if (b.type !== t.type || b.type !== r.type || b.type === 'scalar') return SPLICE_CONFLICT;
  let extra;
  if (b.type === 'array') {
    const n = b.kids.length;
    const keepsBase = (side) => side.kids.length >= n && b.value.every((v, i) => isDeepStrictEqual(v, side.value[i]));
    if (!keepsBase(t) || !keepsBase(r)) return SPLICE_CONFLICT;
    const trunkAdded = t.kids.slice(n);
    extra = r.kids.slice(n).filter((v) => !trunkAdded.some((a) => isDeepStrictEqual(a.value, v.value)));
  } else {
    const byKey = (node) => new Map(node.kids.map((m) => [m.key, m]));
    const bk = byKey(b);
    const tk = byKey(t);
    const rk = byKey(r);
    for (const [key, bm] of bk) {
      const tm = tk.get(key);
      const rm = rk.get(key);
      if (tm && rm) {
        const kid = spliceWalk(bm.node, tm.node, rm.node, ctx, [...keyPath, key]);
        if (kid !== true) return kid;
      } else if (tm) {
        if (!isDeepStrictEqual(bm.node.value, tm.node.value)) return SPLICE_CONFLICT;
        return SPLICE_DECLINE;
      } else if (rm && !isDeepStrictEqual(bm.node.value, rm.node.value)) return SPLICE_CONFLICT;
    }
    extra = [];
    for (const rm of r.kids) {
      if (bk.has(rm.key)) continue;
      const tm = tk.get(rm.key);
      if (!tm) extra.push(rm);
      else if (!isDeepStrictEqual(tm.node.value, rm.node.value)) return SPLICE_CONFLICT;
    }
  }
  if (extra.length && !spliceEdit(t, r, extra, ctx)) return SPLICE_DECLINE;
  return true;
}

function spliceJson3(texts, parsed) {
  let nodes;
  try { nodes = [1, 2, 3].map((n) => scanJson(texts[n])); } catch { return null; }
  if (nodes.some((node, i) => !isDeepStrictEqual(node.value, parsed[i + 1]))) return null;
  const ctx = { trunk: texts[2], branch: texts[3], crlf: texts[2].includes('\r\n'), edits: [] };
  const walked = spliceWalk(nodes[0], nodes[1], nodes[2], ctx);
  if (walked === SPLICE_CONFLICT) return { conflict: true };
  if (walked !== true) return null;
  const edits = ctx.edits.sort((x, y) => x.start - y.start || x.end - y.end);
  let text = '';
  let pos = 0;
  for (const e of edits) {
    text += ctx.trunk.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return { text: text + ctx.trunk.slice(pos), edits, nodes, crlf: ctx.crlf };
}

function nodeAtKeyPath(node, keyPath) {
  let n = node;
  for (const key of keyPath) {
    if (!n || n.type !== 'object') return null;
    const m = n.kids.find((k) => k.key === key);
    n = m ? m.node : null;
  }
  return n;
}

function spliceKeepsTrunk(texts, splice) {
  const trunk = texts[2];
  const { text, edits, nodes, crlf } = splice;
  let pos = 0;
  let o = 0;
  for (const e of edits) {
    if (e.start < pos || e.end < e.start) return false;
    const kept = trunk.slice(pos, e.start);
    if (text.slice(o, o + kept.length) !== kept) return false;
    o += kept.length;
    if (text.slice(o, o + e.text.length) !== e.text) return false;
    if (e.keyPath) {
      const [b, t, r] = nodes.map((n) => nodeAtKeyPath(n, e.keyPath));
      if (!b || !t || !r || t.start !== e.start || t.end !== e.end) return false;
      if (!isDeepStrictEqual(t.value, b.value) || e.text !== toEol(texts[3].slice(r.start, r.end), crlf)) return false;
    } else if (/\S/.test(trunk.slice(e.start, e.end))) return false;
    o += e.text.length;
    pos = e.end;
  }
  return text.slice(o) === trunk.slice(pos);
}

function jsonLayout(text) {
  const m = /^\s*[[{][ \t]*\r?\n([ \t]+)\S/.exec(text);
  const indent = m ? m[1] : (text.trim().includes('\n') ? 2 : 0);
  const eol = /\r?\n$/.exec(text);
  return { indent, eol: eol ? eol[0] : '' };
}

const UNION_MARKER = 40;

function unionHunks(merged) {
  const open = '<'.repeat(UNION_MARKER);
  const sep = '='.repeat(UNION_MARKER);
  const close = '>'.repeat(UNION_MARKER);
  const base = '|'.repeat(UNION_MARKER);
  const out = [];
  let ours = null;
  let theirs = null;
  for (const line of merged.split('\n')) {
    if (line.startsWith(base)) return null;
    if (ours === null) {
      if (line.startsWith(open)) ours = [];
      else out.push(line);
    } else if (theirs === null) {
      if (line.replace(/\r$/, '') === sep) theirs = [];
      else ours.push(line);
    } else if (line.startsWith(close)) {
      const left = new Map();
      for (const l of ours) left.set(l, (left.get(l) || 0) + 1);
      out.push(...ours);
      for (const l of theirs) {
        if (left.get(l)) left.set(l, left.get(l) - 1);
        else out.push(l);
      }
      ours = null;
      theirs = null;
    } else {
      theirs.push(line);
    }
  }
  return ours === null ? out.join('\n') : null;
}

async function unionTextStages(repo, texts) {
  const markerLine = new RegExp(`^(<{${UNION_MARKER}}|={${UNION_MARKER}}$|>{${UNION_MARKER}}|\\|{${UNION_MARKER}})`, 'm');
  if (Object.values(texts).some((t) => markerLine.test(t))) return { ok: false, reason: 'a side already carries a line the union uses as its hunk marker' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-union-'));
  try {
    const files = [[2, 'ours'], [1, 'base'], [3, 'theirs']].map(([n, label]) => {
      const p = path.join(dir, label);
      fs.writeFileSync(p, texts[n]);
      return p;
    });
    const mf = await git(repo, ['-c', 'merge.conflictStyle=merge', 'merge-file', '-p', `--marker-size=${UNION_MARKER}`, ...files], { maxBuffer: 32 * 1024 * 1024 });
    if (mf.code == null || mf.code > 127) return { ok: false, reason: `git merge-file exited ${mf.code}: ${(mf.stderr || '').trim()}` };
    const text = unionHunks(mf.stdout || '');
    return text == null ? { ok: false, reason: 'git merge-file left a conflict hunk the union cannot read (unterminated, or with a base section)' } : { ok: true, text };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function jsSyntaxError(text, ext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-union-check-'));
  const file = path.join(dir, `check${ext}`);
  fs.writeFileSync(file, text);
  return new Promise((resolve) => {
    execFile(process.execPath, ['--check', file], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 }, (err, _stdout, stderr) => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (!err) { resolve(null); return; }
      const line = String(stderr || '').split('\n').map((l) => l.trim()).find((l) => /Error/.test(l));
      resolve(line || err.message || 'the syntax check failed');
    });
  });
}

async function resolveListedConflict(repo, file) {
  const no = (reason) => ({ ok: false, reason });
  const staged = await git(repo, ['ls-files', '-u', '-z', '--', `:(literal)${file}`]);
  if (!staged.ok) return no(`could not read the stage modes: ${(staged.stderr || '').trim() || `exit ${staged.code}`}`);
  const modes = (staged.stdout || '').split('\0').filter(Boolean).map((l) => l.split(' ')[0]);
  const odd = modes.find((m) => m !== '100644' && m !== '100755');
  if (odd) return no(`a stage has mode ${odd}, not a regular file, so it is not unioned`);
  const texts = {};
  for (const n of [1, 2, 3]) {
    const s = await git(repo, ['rev-parse', '--verify', '--quiet', `:${n}:${file}`]);
    const blob = s.ok ? s.stdout.trim() : '';
    if (!blob) return no(`no stage-${n} blob (an add/add or add/delete conflict), so there is no three-way merge to make`);
    texts[n] = await showText(repo, blob);
    if (texts[n] == null) return no(`could not read stage ${n}`);
  }
  const ext = path.extname(file).toLowerCase();
  let text;
  if (ext === '.json') {
    const parsed = {};
    for (const [n, side] of [[1, 'base'], [2, 'trunk'], [3, 'branch']]) {
      try { parsed[n] = JSON.parse(texts[n]); } catch (e) { return no(`the ${side} side does not parse as JSON (${e.message})`); }
    }
    const splice = spliceJson3(texts, parsed);
    if (splice && splice.conflict) {
      const merged = mergeJson3(parsed[1], parsed[2], parsed[3]);
      if (!merged.ok) return no(`not resolvable as a JSON merge: ${merged.reason}`);
    } else if (splice) {
      let out;
      try { out = JSON.parse(splice.text); } catch (e) { return no(`not resolvable: the splice of ${file} does not parse as JSON (${e.message})`); }
      const merged = mergeJson3(parsed[1], parsed[2], parsed[3]);
      if (!merged.ok) return no(`not resolvable: the splice of ${file} has no structural merge to match (${merged.reason})`);
      if (!isDeepStrictEqual(out, merged.value)) return no(`not resolvable: the splice of ${file} differs by value from the structural merge`);
      if (!spliceKeepsTrunk(texts, splice)) return no(`not resolvable: the splice of ${file} changed a trunk byte outside its insertion points and the nodes only the branch changed`);
      return finishListed(splice.text, ext);
    }
    for (const [n, side] of [[2, 'trunk'], [1, 'base'], [3, 'branch']]) {
      const { indent, eol } = jsonLayout(texts[n]);
      if (JSON.stringify(parsed[n], null, indent) + eol !== texts[n]) {
        return no(`not resolvable: ${file} would be rewritten by the merge (the ${side} side does not re-serialise byte for byte)`);
      }
    }
    const merged = mergeJson3(parsed[1], parsed[2], parsed[3]);
    if (!merged.ok) return no(`not resolvable as a JSON merge: ${merged.reason}`);
    const { indent, eol } = jsonLayout(texts[2]);
    text = JSON.stringify(merged.value, null, indent) + eol;
  } else {
    const u = await unionTextStages(repo, texts);
    if (!u.ok) return no(u.reason);
    text = u.text;
  }
  return finishListed(text, ext);
}

async function finishListed(text, ext) {
  const no = (reason) => ({ ok: false, reason });
  if (text.split('\n').some((l) => /^(<{7}|={7}$|>{7}|\|{7})/.test(l))) {
    return no('the union output still carries a conflict marker');
  }
  if (ext === '.json') {
    try { JSON.parse(text); } catch (e) { return no(`the union does not parse as JSON (${e.message})`); }
  }
  if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
    const err = await jsSyntaxError(text, ext);
    if (err) return no(`the union fails the syntax check: ${err}`);
  }
  return { ok: true, text };
}

// Merge `branch` into whatever the checkout at `cwd` has checked out, always
// with a merge commit, message read from `messageFile`.
//
// `--no-edit` as well as `-F`: without it a git configured with an editor
// blocks forever inside a spawned process nobody can type into.
//
// A FAILED merge leaves the index and the worktree mid-conflict, and this
// checkout is the one every other seat's branch is cut from — a wedged shared
// tree costs more than the merge was worth. So a failure aborts back to the
// pre-merge state and reports whether that abort itself succeeded; the conflict
// text is already captured in `error`, so nothing diagnostic is lost by
// restoring the tree.
//
// `aborted` and `wedged` are NOT complements, and the caller must report off
// `wedged`. `git merge --abort` also fails when there was never a merge to
// abort — an unresolvable ref, an unreadable message file — so `aborted:false`
// alone would announce "the checkout is left mid-merge and needs a human"
// about a tree git never touched, a false alarm in the one message whose whole
// job is to be trusted. `wedged` is evidence: MERGE_HEAD exists only while a
// merge is actually in progress.
//
// `sha` is the NEW HEAD and `moved` says whether HEAD actually changed. Both
// are needed because `--no-ff` on an already-merged branch prints "Already up
// to date", exits 0, and creates NO commit — reading `ok` alone would report a
// merge that never happened.
async function mergeNoFf(cwd, branch, messageFile, { unionPaths = [], regenPaths = [] } = {}) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, sha: null, moved: false, error: 'not a git repository' };
  if (!branch) return { ok: false, sha: null, moved: false, error: 'no branch given' };
  if (!messageFile) return { ok: false, sha: null, moved: false, error: 'no message file given' };
  const before = await git(repo, ['rev-parse', 'HEAD']);
  const headBefore = before.ok ? before.stdout.trim() : null;
  const r = await git(repo, ['merge', '--no-ff', '--no-edit', '-F', String(messageFile), branch]);
  if (!r.ok) {
    const output = `${r.stdout || ''}${r.stderr || ''}`.trim() || `git merge exited ${r.code}`;
    const union = await unionChangelogConflict(repo, messageFile, headBefore, unionPaths, regenPaths)
      .catch((e) => ({ ok: false, reason: e && e.message ? e.message : String(e) }));
    if (union.ok) return union;
    const ab = await git(repo, ['merge', '--abort']);
    // Asked of git, after the abort: a merge that never STARTED leaves no
    // MERGE_HEAD, and neither does one the abort successfully undid. Only a
    // genuinely half-applied merge does.
    const mh = await git(repo, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
    const wedged = mh.ok && !!mh.stdout.trim();
    const kinds = [unionPaths && unionPaths.length ? 'union-paths union' : '', regenPaths && regenPaths.length ? 'regen-paths rebuild' : ''].filter(Boolean);
    const label = kinds.length ? kinds.join(' and ') : 'CHANGELOG-only union';
    const base = union.conflict ? `${output}\n(${label} not applied: ${union.reason})` : output;
    return {
      ok: false, sha: null, moved: false, aborted: ab.ok, wedged, headBefore,
      error: wedged
        ? `${base}\n(and \`git merge --abort\` also failed: ${(ab.stderr || ab.stdout || '').trim() || `exit ${ab.code}`} — the checkout is left mid-merge)`
        : base,
    };
  }
  const after = await git(repo, ['rev-parse', 'HEAD']);
  const merged = after.ok ? after.stdout.trim() : null;
  const moved = !!(merged && headBefore && merged !== headBefore);
  const re = moved ? await rehomeAfterCleanMerge(repo, headBefore, merged).catch(() => null) : null;
  return {
    ok: true, sha: re ? re.sha : merged, headBefore, moved,
    output: `${r.stdout || ''}${r.stderr || ''}`.trim(),
    ...(re && re.rehomed ? { rehomed: re.rehomed } : {}),
    ...(re && re.rehomeFailed ? { rehomeFailed: re.rehomeFailed } : {}),
  };
}

const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const CANDIDATE_TIPS_MAX = 2;
const MERGE_NOTE_JOINS = {
  unioned: (a) => a,
  unionedPaths: (a, b) => [...new Set([...a, ...b])],
  rehomed: (a, b) => ({ ...a, lines: a.lines + b.lines }),
  rehomeFailed: (a, b) => `${a}; ${b}`,
  regen: (a, b) => [...a, ...b.filter((x) => !a.some((y) => y.file === x.file))],
};

async function mergeTipInCandidate({ repo, dir, onto, tip, message, unionPaths, regenPaths }) {
  const no = (step, error, conflicts = []) => ({ ok: false, step, conflicts, error });
  const msgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clodex-candidate-msg-'));
  let merged;
  try {
    const messageFile = path.join(msgDir, 'message');
    fs.writeFileSync(messageFile, String(message));
    merged = await mergeNoFf(dir, tip, messageFile, { unionPaths, regenPaths });
  } finally {
    fs.rmSync(msgDir, { recursive: true, force: true });
  }
  if (!merged.ok) {
    const check = await mergeCheck(repo, onto, tip, { unionPaths });
    return no('merge', merged.error, check.conflicted || []);
  }
  if (!merged.moved) return no('already-merged', `${tip} is already in ${onto}`);
  const at = await git(dir, ['rev-parse', 'HEAD', 'HEAD^{tree}', 'HEAD^1', 'HEAD^2']);
  const [sha, tree, first, second] = at.stdout.trim().split('\n');
  if (!at.ok || first !== onto || second !== tip) {
    return no('confirm', (at.stderr || '').trim() || `the candidate's parents are ${first} and ${second}, not ${onto} and ${tip}`);
  }
  return { ok: true, sha, tree, merged };
}

async function mergeInCandidate({ repo, dir, base, tips, unionPaths, regenPaths, regenRun }) {
  const co = await checkoutDetached({ repoTop: repo, dir, ref: base });
  if (!co.ok) return { ok: false, step: 'checkout', conflicts: [], error: co.error };
  const merges = [];
  const notes = {};
  let last = { sha: base };
  let regenTip = null;
  for (const { tip, message } of tips) {
    last = await mergeTipInCandidate({ repo, dir, onto: last.sha, tip, message, unionPaths, regenPaths });
    if (!last.ok) return { ...last, tip };
    const own = Object.fromEntries(Object.keys(MERGE_NOTE_JOINS).filter((k) => last.merged[k]).map((k) => [k, last.merged[k]]));
    if (own.regen) { regenTip = tip; own.regen = own.regen.map((r) => ({ ...r, at: last.sha })); }
    merges.push({ tip, sha: last.sha, ...own });
    for (const [k, note] of Object.entries(own)) notes[k] = notes[k] ? MERGE_NOTE_JOINS[k](notes[k], note) : note;
  }
  const { regen, ...kept } = notes;
  let regenerated = null;
  if (regen && regen.length) {
    const re = await regenerateCandidate({ dir, regen, regenPaths, ...(regenRun || {}) }).catch((e) => ({ ok: false, reason: e && e.message ? e.message : String(e) }));
    if (!re.ok) return { ok: false, step: 'merge', conflicts: regen.map((r) => r.file), error: `${regen.map((r) => r.file).join(', ')} conflicted and the regen-paths rebuild was not applied: ${re.reason}`, tip: re.later ? tips[tips.length - 1].tip : regenTip };
    last = { ...last, sha: re.sha, tree: re.tree };
    merges[merges.length - 1].sha = re.sha;
    const claimed = new Set();
    let lastRegen = null;
    for (const m of merges) {
      if (!m.regen) continue;
      m.regenerated = re.rebuilt.filter((r) => m.regen.some((own) => own.file === r.file));
      m.regenerated.forEach((r) => claimed.add(r.file));
      delete m.regen;
      lastRegen = m;
    }
    lastRegen.regenerated.push(...re.rebuilt.filter((r) => !claimed.has(r.file)));
    regenerated = re.rebuilt;
  }
  return { ok: true, sha: last.sha, tree: last.tree, base, tip: merges[merges.length - 1].tip, dir, ...kept, ...(regenerated ? { regenerated } : {}), merges };
}

async function buildMergeCandidate({ tips = null, tip, message, ...how } = {}) {
  if (tips) return buildCandidateOf(tips, how);
  const { merges, tip: at, ...built } = await buildCandidateOf([{ tip, message }], how);
  return built.ok ? { ...built, tip: at } : built;
}

async function buildCandidateOf(tips, { repoTop, base, dir = null, unionPaths = [], regenPaths = [], regenRun = null }) {
  const no = (step, error) => ({ ok: false, step, conflicts: [], error });
  if (!FULL_SHA_RE.test(String(base || ''))) return no('input', `the trunk sha must be a full commit id, got ${base}`);
  if (!Array.isArray(tips) || !tips.length || tips.length > CANDIDATE_TIPS_MAX) return no('input', `a candidate takes 1 to ${CANDIDATE_TIPS_MAX} branch tips, got ${Array.isArray(tips) ? tips.length : typeof tips}`);
  for (const { tip, message } of tips) {
    if (!FULL_SHA_RE.test(String(tip || ''))) return no('input', `the branch tip must be a full commit id, got ${tip}`);
    if (!String(message || '').trim()) return no('input', 'no merge message given');
  }
  const repo = await repoToplevel(repoTop);
  if (!repo) return no('input', `Not inside a git repository: ${repoTop || '(none)'}`);
  let dest;
  try {
    if (dir) {
      dest = path.resolve(String(dir));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.mkdirSync(dest);
    } else {
      dest = fs.mkdtempSync(path.join(path.dirname(repo), `${path.basename(repo)}-candidate-`));
    }
  } catch (e) {
    return no('scratch', e.message);
  }
  const built = await mergeInCandidate({ repo, dir: dest, base, tips, unionPaths, regenPaths, regenRun })
    .catch((e) => no('merge', e && e.message ? e.message : String(e)));
  if (!built.ok) await removeMergeCandidate({ repoTop: repo, dir: dest });
  return built;
}

async function removeMergeCandidate({ repoTop, dir } = {}) {
  const removed = await removeWorktree(dir, { repo: repoTop });
  if (removed.ok || !dir) return removed;
  try {
    if (!path.relative(fs.realpathSync(dir), fs.realpathSync(repoTop)).startsWith('..')) return removed;
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    return { ok: false, error: `${removed.error}; deleting the directory failed too: ${e.message}` };
  }
  await git(repoTop, ['worktree', 'prune']);
  return { ok: true };
}

const settledPath = (p) => {
  const at = path.resolve(String(p));
  try { return path.join(fs.realpathSync(path.dirname(at)), path.basename(at)); } catch { return at; }
};

async function candidateOwnerFile({ repoTop, dir } = {}) {
  const common = await commonDir(repoTop);
  if (!common.ok || !dir) return null;
  const name = crypto.createHash('sha1').update(settledPath(dir)).digest('hex');
  return path.join(common.dir, 'clodex', 'merge-candidates', `${name}.json`);
}

async function listMergeCandidates(root, { scratchDir = null } = {}) {
  const list = await listWorktrees(root);
  if (!list.ok) return { ok: false, error: list.error, dirs: [] };
  const tops = [...new Set([path.resolve(String(root)), ...list.worktrees.filter((w) => w.isMain).map((w) => w.path)])];
  const own = (name) => /^merge-candidate-t\d+(?:-t\d+)?$/.test(name);
  const spare = (dir) => !!scratchDir && dir === settledPath(path.join(scratchDir, path.basename(dir))) && own(path.basename(dir));
  const ours = (dir) => spare(dir) || tops.some((top) => {
    const leaf = path.basename(dir);
    if (dir === settledPath(path.join(top, '.clodex-wt', leaf))) return own(leaf);
    const name = path.basename(top);
    return dir === settledPath(path.join(path.dirname(top), leaf)) && leaf.startsWith(`${name}-`) && own(leaf.slice(name.length + 1));
  });
  return { ok: true, dirs: list.worktrees.filter((w) => !w.isMain && w.detached && !w.locked).map((w) => settledPath(w.path)).filter(ours) };
}

async function publishMergeCandidate({ repoTop, trunk, base, sha } = {}) {
  const no = (code, error, extra = {}) => ({ ok: false, code, error, ...extra });
  if (!trunk) return no('bad-input', 'no trunk branch given');
  if (!FULL_SHA_RE.test(String(base || '')) || !FULL_SHA_RE.test(String(sha || ''))) {
    return no('bad-input', `the trunk and candidate shas must be full commit ids, got ${base} and ${sha}`);
  }
  const repo = await repoToplevel(repoTop);
  if (!repo) return no('bad-input', `Not inside a git repository: ${repoTop || '(none)'}`);
  const on = await git(repo, ['symbolic-ref', '--quiet', 'HEAD']);
  const ref = on.ok ? on.stdout.trim() : '';
  if (ref !== `refs/heads/${trunk}`) {
    return no('not-on-trunk', `the checkout is on ${ref || 'a detached HEAD'}, not ${trunk}`);
  }
  const head = await headSha(repo);
  if (head !== base) return no('trunk-moved', `${trunk} is at ${head}, not ${base}`, { head });
  const st = await git(repo, ['status', '--porcelain', '--untracked-files=no', '--ignore-submodules=dirty']);
  if (!st.ok) return no('git-failed', (st.stderr || 'git status failed').trim());
  if (st.stdout.trim()) return no('dirty', `the checkout has uncommitted changes:\n${st.stdout.trimEnd()}`);
  const anc = await git(repo, ['merge-base', '--is-ancestor', base, sha]);
  if (!anc.ok && anc.code !== 1) return no('git-failed', (anc.stderr || 'git merge-base failed').trim());
  if (!anc.ok || sha === base) return no('not-descendant', `${sha} is not a descendant of ${base}`);
  const ff = await git(repo, ['merge', '--ff-only', sha]);
  if (!ff.ok) {
    const now = await revParse(repo, `refs/heads/${trunk}`);
    if (now && now !== base) return no('trunk-moved', `${trunk} moved from ${base} to ${now} during the publish`, { head: now });
    return no('ff-refused', `${ff.stdout || ''}${ff.stderr || ''}`.trim() || `git merge exited ${ff.code}`);
  }
  const after = await headSha(repo);
  if (after !== sha) return no('head-mismatch', `the fast-forward left ${trunk} at ${after}, not ${sha}`, { head: after });
  return { ok: true, sha, from: base, trunk };
}

async function mergeCheck(cwd, target, branch, { unionPaths = [] } = {}) {
  if (!target) return { ok: false, error: 'no merge target given' };
  if (!branch) return { ok: false, error: 'no branch given' };
  const r = await git(cwd, ['merge-tree', '--write-tree', '--name-only', target, branch]);
  const lines = (r.stdout || '').split('\n');
  const tree = (lines[0] || '').trim();
  if (r.code === 0 && tree) return { ok: true, clean: true, tree };
  if (r.code === 1 && tree) {
    const end = lines.indexOf('', 1);
    const conflicted = [...new Set(lines.slice(1, end === -1 ? undefined : end).map((s) => s.trim()).filter(Boolean))];
    if (conflicted.length === 1 && conflicted[0] === 'CHANGELOG.md') {
      return { ok: true, clean: true, changelogOnly: true, tree, conflicted };
    }
    const listed = new Set(Array.isArray(unionPaths) ? unionPaths : []);
    if (listed.size && conflicted.every((p) => p === 'CHANGELOG.md' || listed.has(p))) {
      return { ok: true, clean: true, unionOnly: true, tree, conflicted };
    }
    return { ok: true, clean: false, tree, conflicted };
  }
  return { ok: false, code: r.code, error: (r.stderr || r.stdout || '').trim() || `git merge-tree exited ${r.code}` };
}

const CONTENT_MODES = new Set(['100644', '100755']);
const MODE_KINDS = { 120000: 'symlink', 160000: 'submodule', '040000': 'directory against file' };
const CONFLICT_TYPE_RE = /^CONFLICT \((.+)\)$/;
const BINARY_PROBE_BYTES = 8000;

function parseMergeTreeZ(stdout) {
  const parts = String(stdout).split('\0');
  if (parts[parts.length - 1] !== '') return null;
  parts.pop();
  const tree = parts.shift();
  if (!FULL_SHA_RE.test(tree || '')) return null;
  const stages = new Map();
  for (;;) {
    if (!parts.length) return null;
    const rec = parts.shift();
    if (rec === '') break;
    const m = /^(\d{6}) ([0-9a-f]{40,64}) ([123])\t([^]+)$/.exec(rec);
    if (!m) return null;
    const [, mode, oid, stage, file] = m;
    if (!stages.has(file)) stages.set(file, new Map());
    if (stages.get(file).has(stage)) return null;
    stages.get(file).set(stage, { mode, oid });
  }
  const messages = [];
  while (parts.length) {
    const count = parts.shift();
    if (!/^\d+$/.test(count)) return null;
    const n = Number(count);
    if (parts.length < n + 2) return null;
    const paths = parts.splice(0, n);
    const type = parts.shift();
    const text = parts.shift();
    messages.push({ paths, type, text });
  }
  return { tree, stages, messages };
}

async function blobIsBinary(cwd, oid) {
  const r = await git(cwd, ['cat-file', 'blob', oid], { encoding: 'buffer' });
  if (!r.ok) return null;
  return Buffer.from(r.stdout).subarray(0, BINARY_PROBE_BYTES).includes(0);
}

async function classifyMergeConflict(cwd, target, tip) {
  if (!target) return { ok: false, error: 'no merge target given' };
  if (!tip) return { ok: false, error: 'no tip given' };
  const r = await git(cwd, ['merge-tree', '--write-tree', '-z', target, tip]);
  let bases = null;
  const stageOid = async (stage, file) => {
    if (!bases) bases = await mergeBase(cwd, target, tip, { all: true });
    if (!bases.ok) return { ok: false, error: bases.error };
    const commit = { 1: bases.shas.length === 1 ? bases.sha : null, 2: target, 3: tip }[stage];
    if (!commit) return { ok: false, error: `${bases.shas.length} merge bases` };
    const at = await git(cwd, ['rev-parse', '--verify', '-q', `${commit}:${file}`]);
    return { ok: true, oid: at.ok ? at.stdout.trim() : null };
  };
  return classifyMergeTreeOutput(r, (oid) => blobIsBinary(cwd, oid), stageOid);
}

async function classifyMergeTreeOutput(r, isBinary, stageOid = async () => ({ ok: false, error: 'no reader for the stages\' provenance' })) {
  const unparsed = (why) => ({ ok: true, ordinary: false, paths: [], kinds: { '(output)': `not parsed: ${why}` } });
  if (r.code === 0) return { ok: true, clean: true, ordinary: false, paths: [], kinds: {} };
  if (r.code !== 1) return { ok: false, code: r.code, error: (r.stderr || r.stdout || '').trim() || `git merge-tree exited ${r.code}` };
  const parsed = parseMergeTreeZ(r.stdout);
  if (!parsed) return unparsed('the merge-tree output is not the tree, stage records and messages this reader expects');
  const kinds = {};
  const said = new Map();
  const mark = (file, kind) => { if (!kinds[file]) kinds[file] = kind; };
  const paths = [...parsed.stages.keys()];
  for (const { paths: named, type } of parsed.messages) {
    if (type === 'Auto-merging' || type === 'CONFLICT (contents)') continue;
    const m = CONFLICT_TYPE_RE.exec(String(type));
    const kind = m ? m[1] : `not parsed: message type ${JSON.stringify(type)}`;
    if (!named.length) mark('(output)', kind);
    for (const p of named) if (!said.has(p)) said.set(p, kind);
  }
  for (const [file, byStage] of parsed.stages) {
    const missing = ['1', '2', '3'].filter((n) => !byStage.has(n));
    const modes = [...new Set([...byStage.values()].map((s) => s.mode))];
    const odd = modes.map((m) => MODE_KINDS[m]).find(Boolean);
    if (odd) mark(file, odd);
    if (said.has(file)) mark(file, said.get(file));
    if (missing.length) mark(file, missing.length === 1 && missing[0] === '1' ? 'add/add' : `delete on one side (stage ${missing.join(', ')} missing)`);
    if (modes.some((m) => !CONTENT_MODES.has(m))) mark(file, `mode ${modes.join(', ')}`);
    else if (modes.length !== 1) mark(file, `mode change (${modes.join(' vs ')})`);
    if (kinds[file]) continue;
    for (const { oid } of byStage.values()) {
      const binary = await isBinary(oid);
      if (binary === null) { mark(file, 'not parsed: a side could not be read'); break; }
      if (binary) { mark(file, 'binary'); break; }
    }
    if (kinds[file]) continue;
    for (const [stage, { oid }] of byStage) {
      const at = await stageOid(stage, file);
      if (!at.ok) { mark(file, `not parsed: ${at.error}`); break; }
      if (at.oid !== oid) { mark(file, 'rename'); break; }
    }
  }
  for (const [p, kind] of said) mark(p, kind);
  if (!paths.length) mark('(output)', 'merge-tree exited 1 without a conflicted stage');
  const ordinary = !Object.keys(kinds).length;
  return { ok: true, ordinary, tree: parsed.tree, paths, kinds };
}

// Undo a MERGE commit. `-m 1` is not optional and not a default: git refuses to
// revert a merge without a mainline, so omitting it turns the undo into an
// error at exactly the moment the tree is broken and the undo is the only way
// back. 1 is the first parent — the branch that was merged INTO.
async function revertCommit(cwd, sha) {
  const repo = await repoToplevel(cwd);
  if (!repo) return { ok: false, error: 'not a git repository' };
  if (!sha) return { ok: false, error: 'no commit given' };
  const r = await git(repo, ['revert', '--no-edit', '-m', '1', sha]);
  if (!r.ok) {
    const output = `${r.stdout || ''}${r.stderr || ''}`.trim() || `git revert exited ${r.code}`;
    // Same argument as mergeNoFf's abort: a half-applied revert leaves the
    // shared checkout conflicted, which is worse than the state it was undoing.
    const ab = await git(repo, ['revert', '--abort']);
    return { ok: false, aborted: ab.ok, error: output };
  }
  const after = await git(repo, ['rev-parse', 'HEAD']);
  return { ok: true, sha: after.ok ? after.stdout.trim() : null };
}

module.exports = {
  repoToplevel, commonDir, createWorktree, addBranchWorktree, removeWorktree, isDirty, uncommittedIn, defaultWorktreePath,
  defaultBranch, defaultBranchSync, mergeTargetFor, mergeTargetForSync, localBranches, repoInfo, listWorktrees, ticketTreeCheck, commitsOnBranch, isMerged, deleteBranch, deleteBranchIfAt,
  buildMergeCandidate, publishMergeCandidate, removeMergeCandidate, listMergeCandidates, candidateOwnerFile,
  diffText, diffNames, mergeBase, fileAt, currentBranch, mergeNoFf, mergeCheck, classifyMergeConflict, classifyMergeTreeOutput, revertCommit, initRepo, hasCommit,
  checkoutDetached, headSha, headShaSync, headLogSync, linkedTreeSync, mergeBaseSync, currentBranchSync, revParse, revParseSync, refState, relativizeWorktreePointers, relativePointersRefusal, git,
};
