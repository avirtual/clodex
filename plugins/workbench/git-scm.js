// git-scm.js — source-control operations for the SCM pane, scoped to a session's
// cwd. Everything runs via `git -C <cwd>` through execFile (never a shell),
// mirroring engine.js fetchFileDiff and git-worktree.js. No new dependency.
//
// The pane is a thin view over these; each function returns a plain
// { ok, ... } | { ok:false, error } object so the renderer can render or toast.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { safeGitArgsFor } = require('./git-safe');

async function git(cwd, args, { maxBuffer = 8 * 1024 * 1024, timeout = 20000, env } = {}) {
  let argv;
  try { argv = await safeGitArgsFor(cwd, args); } catch (e) { return { ok: false, code: null, stdout: '', stderr: e.message }; }
  return new Promise((resolve) => {
    execFile('git', argv, { maxBuffer, timeout, env }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err && err.code, stdout: stdout || '', stderr: stderr || (err && err.message) || '' });
    });
  });
}

async function isRepo(cwd) {
  if (!cwd) return false;
  const r = await git(cwd, ['rev-parse', '--is-inside-work-tree']);
  return r.ok && r.stdout.trim() === 'true';
}

// Parse `git status --porcelain=v1 -z --branch`. Returns the branch header +
// a flat file list with per-file staged/unstaged status codes. The -z form is
// NUL-delimited so paths with spaces/newlines are safe; renames come as two
// NUL fields (new\0old) after an R entry.
function parseStatus(z) {
  const parts = z.split('\0');
  let branch = null, upstream = null, ahead = 0, behind = 0;
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith('##')) {
      // ## branch...upstream [ahead N, behind M]
      const body = line.slice(2).trim();
      const m = body.match(/^(.+?)(?:\.\.\.(.+?))?(?:\s+\[(.+)\])?$/);
      if (m) {
        branch = m[1] === 'HEAD (no branch)' ? null : m[1];
        upstream = m[2] || null;
        if (m[3]) {
          const a = m[3].match(/ahead (\d+)/); if (a) ahead = Number(a[1]);
          const b = m[3].match(/behind (\d+)/); if (b) behind = Number(b[1]);
        }
      }
      continue;
    }
    // XY<space>path  (XY = two status chars: staged, unstaged)
    const x = line[0], y = line[1];
    let filePath = line.slice(3);
    if (x === 'R' || x === 'C') {
      // Rename/copy: the NEXT NUL field is the old path.
      const oldPath = parts[i + 1] || '';
      i += 1;
      files.push({ path: filePath, oldPath, x, y, staged: x !== ' ' && x !== '?', untracked: false });
      continue;
    }
    const untracked = x === '?' && y === '?';
    files.push({ path: filePath, x, y, untracked, staged: !untracked && x !== ' ' });
  }
  return { branch, upstream, ahead, behind, files };
}

async function status(cwd) {
  if (!(await isRepo(cwd))) return { ok: false, error: 'Not a git repository', isRepo: false };
  const r = await git(cwd, ['status', '--porcelain=v1', '-z', '--branch']);
  if (!r.ok) return { ok: false, error: (r.stderr || 'git status failed').trim(), isRepo: true };
  return { ok: true, isRepo: true, ...parseStatus(r.stdout) };
}

// Diff for one file. staged=true → the index-vs-HEAD diff (what a commit would
// capture); else the working-tree-vs-index diff. Untracked files have no diff —
// the caller shows the file contents instead.
async function fileDiff(cwd, filePath, { staged = false } = {}) {
  const args = ['diff', '--no-color'];
  if (staged) args.push('--cached');
  args.push('--', filePath);
  const r = await git(cwd, args);
  if (!r.ok) return { ok: false, error: (r.stderr || 'git diff failed').trim() };
  return { ok: true, diff: r.stdout };
}

function needsConfirm(kind, paths, confirmed, error) {
  const agreed = Array.isArray(confirmed) ? confirmed : [];
  return paths.every((p) => agreed.includes(p)) ? null : { ok: false, error, confirm: { kind, paths } };
}

function isNestedRepo(cwd, p) {
  const dir = path.resolve(cwd, p);
  if (`${path.resolve(cwd)}/`.startsWith(`${dir}/`)) return false;
  try { fs.lstatSync(path.join(dir, '.git')); return true; } catch { return false; }
}

async function nestedRepos(cwd, list) {
  const opts = { maxBuffer: 64 * 1024 * 1024 };
  const tracked = await git(cwd, ['ls-files', '-s', '-z', '--', ...list], opts);
  const untracked = tracked.ok ? await git(cwd, ['ls-files', '-o', '--exclude-standard', '-z', '--', ...list], opts) : tracked;
  if (!untracked.ok) return { error: `nested repository lookup failed: ${untracked.stderr.trim()}` };
  const found = [
    ...tracked.stdout.split('\0').filter((e) => e.startsWith('160000 ')).map((e) => e.slice(e.indexOf('\t') + 1)),
    ...untracked.stdout.split('\0').filter((e) => e.endsWith('/')),
    ...list,
  ].map((p) => p.replace(/\/+$/, ''));
  return { nested: [...new Set(found)].filter((p) => p.includes('\ufffd') || isNestedRepo(cwd, p)) };
}

async function stage(cwd, paths, { confirmed } = {}) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (!list.length) return { ok: false, error: 'No paths' };
  const { nested, error } = await nestedRepos(cwd, list);
  if (error) return { ok: false, error };
  const ask = needsConfirm('stage-nested', nested, confirmed, `Not staged: nested repository ${nested.join(', ')} needs a confirmation`);
  if (ask) return ask;
  const r = await git(cwd, ['add', '--', ...list]);
  return r.ok ? { ok: true } : { ok: false, error: (r.stderr || 'git add failed').trim() };
}

async function unstage(cwd, paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (!list.length) return { ok: false, error: 'No paths' };
  // `git restore --staged` is the modern reset-index; falls back to reset for
  // older gits. Either way this only touches the index, never the work tree.
  let r = await git(cwd, ['restore', '--staged', '--', ...list]);
  if (!r.ok) r = await git(cwd, ['reset', '-q', 'HEAD', '--', ...list]);
  return r.ok ? { ok: true } : { ok: false, error: (r.stderr || 'git unstage failed').trim() };
}

// Discard working-tree changes for a file (destructive). Untracked files are
// removed; tracked files are restored to the index/HEAD. The caller MUST confirm
// with the user first — this is not undoable.
async function discard(cwd, filePath, { untracked = false } = {}) {
  if (!filePath) return { ok: false, error: 'No path' };
  if (untracked) {
    const r = await git(cwd, ['clean', '-f', '--', filePath]);
    return r.ok ? { ok: true } : { ok: false, error: (r.stderr || 'git clean failed').trim() };
  }
  let r = await git(cwd, ['restore', '--', filePath]);
  if (!r.ok) r = await git(cwd, ['checkout', '--', filePath]);
  return r.ok ? { ok: true } : { ok: false, error: (r.stderr || 'git restore failed').trim() };
}

// Commit the staged index with `message`. amend replaces the last commit.
// Refuses an empty message and (unless amend) an empty index.
async function commit(cwd, message, { amend = false } = {}) {
  const msg = String(message || '').trim();
  if (!msg && !amend) return { ok: false, error: 'Commit message is required' };
  const args = ['commit', '-m', msg || '(amend)'];
  if (amend) args.push('--amend');
  const r = await git(cwd, args);
  if (!r.ok) {
    const out = `${r.stdout}\n${r.stderr}`.trim();
    return { ok: false, error: out || 'git commit failed' };
  }
  return { ok: true, output: r.stdout.trim() };
}

async function branches(cwd) {
  const cur = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const list = await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  const remotes = await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']);
  return {
    ok: true,
    current: cur.ok ? cur.stdout.trim() : null,
    local: list.ok ? list.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [],
    remote: remotes.ok ? remotes.stdout.split('\n').map((s) => s.trim()).filter(Boolean).filter((r) => !r.endsWith('/HEAD')) : [],
  };
}

async function checkout(cwd, branch, { create = false } = {}) {
  const br = String(branch || '').trim();
  if (!br) return { ok: false, error: 'Branch name required' };
  const args = create ? ['checkout', '-b', br] : ['checkout', br];
  const r = await git(cwd, args);
  return r.ok ? { ok: true } : { ok: false, error: (r.stderr || 'git checkout failed').trim() };
}

const NETWORK_URL_RE = /^(?:ssh|git|git\+ssh|ssh\+git|https?|ftps?):\/\//;
const HELPER_URL_RE = /^([a-z0-9][a-z0-9+.-]*|)(?:::|:\/\/)/i;
const HELPER_NAME_RE = /^(?!(?:ext|fd)$)[a-z0-9][a-z0-9+.-]*$/i;

async function helperTarget(cwd, name, url) {
  if (!HELPER_NAME_RE.test(name)) return { error: `Push refused: ${url} uses the transport "${name}", which runs a command or descriptor the repository names` };
  const key = `alias.remote-${name}`.toLowerCase();
  const aliases = await git(cwd, ['config', '--null', '--name-only', '--get-regexp', '^alias\\.remote-']);
  if (!aliases.ok && aliases.code !== 1) return { error: `Push refused: git alias lookup failed: ${aliases.stderr.trim()}` };
  if (aliases.stdout.split('\0').some((k) => [key, `${key}.command`].includes(k.toLowerCase()))) {
    return { error: `Push refused: a git alias named remote-${name} could run in place of git-remote-${name}` };
  }
  return { helper: `git-remote-${name} ${url}` };
}

function classifyPushUrl(url) {
  if (NETWORK_URL_RE.test(url)) return { kind: 'network' };
  if (url.startsWith('file://')) {
    const rest = url.slice('file://'.length).replace(/(?:%[0-9a-f]{2})+/gi, (m) => Buffer.from(m.replace(/%/g, ''), 'hex').toString());
    return { kind: 'local', path: rest.includes('/') ? rest.slice(rest.indexOf('/')) : url };
  }
  const helper = HELPER_URL_RE.exec(url);
  if (helper) return { kind: 'helper', name: helper[1] };
  const colon = url.indexOf(':');
  const slash = url.indexOf('/');
  return colon === -1 || (slash !== -1 && slash < colon) ? { kind: 'local', path: url } : { kind: 'network' };
}

async function receivingRepo(cwd, target) {
  for (const suffix of ['/.git', '', '.git/.git', '.git']) {
    const at = target + suffix;
    try {
      if (!fs.statSync(at).isFile() && !(await git(cwd, ['rev-parse', '--resolve-git-dir', at])).ok) continue;
      return fs.realpathSync.native(suffix.endsWith('/.git') ? at.slice(0, -'/.git'.length) : at);
    } catch {}
  }
  return null;
}

const line = (r) => (r.ok ? r.stdout.replace(/\n$/, '') : '');

async function localTarget(cwd, p) {
  if (p.startsWith('~')) {
    p = line(await git(cwd, ['-c', `clodex.path=${p}`, 'config', '--type=path', '--get', 'clodex.path']));
    if (!p) return null;
  }
  if (path.isAbsolute(p)) return receivingRepo(cwd, p);
  return receivingRepo(cwd, `${line(await git(cwd, ['rev-parse', '--show-toplevel'])) || cwd}/${p}`);
}

async function pushRemoteName(cwd) {
  const branch = line(await git(cwd, ['symbolic-ref', '-q', 'HEAD']));
  if (branch) {
    const r = await git(cwd, ['for-each-ref', '--format=%(push:remotename)', branch]);
    if (!r.ok || line(r)) return { name: line(r) };
  }
  const pushDefault = await git(cwd, ['config', '--get', 'remote.pushDefault']);
  if (pushDefault.code !== 1) return { name: line(pushDefault) };
  const names = line(await git(cwd, ['remote'])).split('\n').filter(Boolean);
  return { name: names.length === 1 ? names[0] : 'origin', byDefault: true };
}

async function pushUrls(cwd, name) {
  const r = await git(cwd, ['remote', 'show', '-n', '--', name], { env: { ...process.env, LC_ALL: 'C' } });
  const lines = r.stdout.split('\n');
  const prefix = '  Push  URL: ';
  const start = lines.findIndex((l) => l.startsWith(prefix));
  const end = lines.findLastIndex((l) => l.startsWith('  HEAD branch'));
  const urls = lines.slice(start, end);
  if (!r.ok || start === -1 || end <= start || !urls.every((l) => l.startsWith(prefix))) return null;
  return urls.map((l) => l.slice(prefix.length));
}

async function newlineInUrls(cwd, name) {
  const r = await git(cwd, ['config', '--null', '--get-regexp', '^remote\\..*\\.(push)?url$']);
  if (!r.ok && r.code !== 1) return `git config lookup failed: ${r.stderr.trim()}`;
  const keys = [`remote.${name}.url`, `remote.${name}.pushurl`];
  return configEntries(r).some(([key, value]) => keys.includes(key) && value.includes('\n')) ? `a url of remote ${name} contains a line break` : null;
}

async function pushPlan(cwd) {
  const { name, byDefault } = await pushRemoteName(cwd);
  if (!name) return { error: 'Push refused: git did not say which remote this branch pushes to' };
  if (name.includes('\n')) return { error: 'Push refused: the name of the remote contains a line break' };
  const { groups, error: groupError } = await remoteGroups(cwd);
  if (groupError) return { error: `Push refused: ${groupError}` };
  if (groups.has(name.toLowerCase())) return { error: `Push refused: a remotes.${name} group has the same name as remote ${name}` };
  const broken = await newlineInUrls(cwd, name);
  if (broken) return { error: `Push refused: ${broken}` };
  const vcs = await git(cwd, ['config', '--get', `remote.${name}.vcs`]);
  if (!vcs.ok && vcs.code !== 1) return { error: `Push refused: git config lookup failed: ${vcs.stderr.trim()}` };
  const urls = await pushUrls(cwd, name);
  if (!urls) return { error: `Push refused: git did not say where remote ${name} pushes to` };
  if (byDefault && urls.length === 1 && urls[0] === name) return { error: 'No configured push destination.' };
  const local = [];
  const helpers = [];
  for (const url of urls) {
    const target = vcs.ok ? { kind: 'helper', name: line(vcs) } : classifyPushUrl(url);
    if (target.kind === 'helper') {
      const { helper, error } = await helperTarget(cwd, target.name, url);
      if (error) return { error };
      helpers.push(helper);
    }
    if (target.kind !== 'local') continue;
    const repo = await localTarget(cwd, target.path);
    if (!repo) return { error: `Push refused: ${url} is a local path with no git repository there` };
    local.push(repo);
  }
  const networkOnly = !local.length && !helpers.length;
  return { local: [...new Set(local)], helpers, args: [...(networkOnly ? ['-c', 'protocol.file.allow=never'] : []), 'push', '--', name] };
}

// push / pull / fetch. These are network ops — longer timeout, and their combined
// stdout+stderr is returned as `output` so the pane can surface progress/errors.
async function remoteOp(cwd, op, { confirmed } = {}) {
  if (op !== 'push' && op !== 'pull') return fetchEachRemote(cwd);
  let args = ['pull', '--ff-only'];
  if (op === 'push') {
    const plan = await pushPlan(cwd);
    if (plan.error) return { ok: false, error: plan.error };
    const ask = needsConfirm('push-local', plan.local, confirmed, `Not pushed: the local repository ${plan.local.join(', ')} needs a confirmation`)
      || needsConfirm('push-helper', plan.helpers, confirmed, `Not pushed: the helper program in ${plan.helpers.join(', ')} needs a confirmation`);
    if (ask) return ask;
    args = plan.args;
  }
  const r = await git(cwd, args, { timeout: 120000 });
  const output = `${r.stdout}\n${r.stderr}`.trim();
  return r.ok ? { ok: true, output } : { ok: false, error: output || `git ${op} failed` };
}

function configEntries(r) {
  if (!r.ok) return [];
  return r.stdout.split('\0').filter(Boolean).map((e) => (e.includes('\n') ? [e.slice(0, e.indexOf('\n')), e.slice(e.indexOf('\n') + 1)] : [e, '']));
}

async function remoteGroups(cwd) {
  const r = await git(cwd, ['config', '--null', '--name-only', '--get-regexp', '^remotes\\.']);
  if (!r.ok && !(r.code === 1 && !r.stdout)) return { error: `git remote-group lookup failed: ${String(r.stderr).trim()}` };
  return { groups: new Set(r.stdout.split('\0').filter(Boolean).map((key) => key.slice('remotes.'.length).toLowerCase())) };
}

async function fetchEachRemote(cwd) {
  const list = await git(cwd, ['remote']);
  if (!list.ok) return { ok: false, error: (list.stderr || 'git remote failed').trim() };
  const skipped = new Set(configEntries(await git(cwd, ['config', '--null', '--type=bool', '--get-regexp', '^remote\\..*\\.skipfetchall$']))
    .filter(([, value]) => value === 'true').map(([key]) => key.slice('remote.'.length, -'.skipfetchall'.length)));
  const names = list.stdout.split('\n').map((s) => s.trim()).filter((n) => n && !n.startsWith('-') && !skipped.has(n));
  const outputs = [];
  let failed = false;
  for (const name of names) {
    const { groups, error } = await remoteGroups(cwd);
    if (error) return { ok: false, error: [...outputs, error].filter(Boolean).join('\n') };
    if (groups.has(name.toLowerCase())) {
      outputs.push(`skipped remote ${name}: a remotes.${name} group of the same name would be fetched instead`);
      continue;
    }
    const r = await git(cwd, ['fetch', name], { timeout: 120000 });
    outputs.push(`${r.stdout}\n${r.stderr}`.trim());
    if (!r.ok) failed = true;
  }
  const output = outputs.filter(Boolean).join('\n');
  return failed ? { ok: false, error: output || 'git fetch failed' } : { ok: true, output };
}

module.exports = {
  isRepo, status, fileDiff, stage, unstage, discard, commit,
  branches, checkout, remoteOp, parseStatus, pushPlan, pushUrls,
};
