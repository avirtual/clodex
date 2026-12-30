'use strict';
const crypto = require('node:crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RECORD_FILE } = require('./headless-control');

const ENV_GROUPS = [
  { dir: '~/.aws', names: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'] },
  { dir: '~/.config/gh', names: ['GITHUB_TOKEN', 'GH_TOKEN'] },
];

const HOME_WRITE_DENY = [
  '~/.claude', '~/.claude.json',
  '~/.zshrc', '~/.zprofile', '~/.zshenv', '~/.zlogin', '~/.zlogout', '~/.bashrc', '~/.bash_profile', '~/.bash_login', '~/.profile',
  '~/.gitconfig', '~/.config/git', '~/.config/fish', '~/.codex', '~/.clodent',
  '~/Library/LaunchAgents',
  '~/.ssh',
];

const APP_BUNDLE = '/Applications/Clodex.app';
const DATA_WRITE_OPEN = new Set(['projects']);
const WORK_ROOT_HOLD = '.lock';
const GLOB_RE = /[*?[]/;
const DM_STORE_FILES = ['dm-store.sqlite', 'dm-store.sqlite-wal', 'dm-store.sqlite-shm', 'dm-store.sqlite-journal'];
const USER_DATA_READ_DENY = ['remote.env', 'ui-settings.json*', 'env-scopes.json*', 'sessions.json*', 'wire-hold-entries.json', 'env-override.env',
  '.ui-settings.json*', '.env-scopes.json*', '.sessions.json*', '.wire-hold-entries.json.tmp.*', 'remote.env.tmp', RECORD_FILE, `.${RECORD_FILE}.tmp.*`, ...DM_STORE_FILES];
const T0_FILE_GLOBS = [['sessions', '*', 'seat.json'], ['sessions', '*', '.seat.json.tmp.*'], ['sessions', '*', 'client-token'], ['accounts', '*', '.credentials.json'], ['accounts', '*', 'settings.json'], ['accounts', '*', 'settings.json.tmp'], ['monitors', '*', '*.cred'], ['sessions', '*', 'monitors', '*.cred'], ['teams', '*', '.sandbox.json.tmp.*'], ['assistant', 'op-tokens.json'], ['assistant', '.op-tokens.json.tmp.*']];
const CWD_AGENT_DIRS = ['.codex', '.claude'];
const GIT_DIR_WRITE_DENY = [['config', false], ['config.worktree', false], ['commondir', false], ['hooks', true], [path.join('info', 'attributes'), false]];

function nodeSecretDirs(home) {
  return [path.join(home, '.config', 'clodex', 'tokens'), path.join(home, '.config', 'systemd', 'user', 'clodex.service.d'), '/run/clodex-tokens'];
}

function normalizeList(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== 'string') continue;
    let p = raw.trim();
    while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    if (!p.startsWith('/') && !p.startsWith('~/')) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

function expandHome(p, home) {
  if (p === '~') return home;
  return p.startsWith('~/') ? path.join(home, p.slice(2)) : p;
}

function defaultLoginFiles(home) {
  return [path.join(home, '.claude', '.credentials.json'), path.join(home, '.claude.json'), path.join(home, '.clodent', 'settings.json')];
}

function t0ReadPaths(registryDir, home) {
  const out = [
    path.join(registryDir, 'cli', 'contexts.json'),
    path.join(registryDir, 'teams', '*', 'sandbox.json'),
    path.join(registryDir, 'boxes'),
  ];
  const ctlContexts = path.join(home, '.clodex', 'cli', 'contexts.json');
  if (!out.includes(ctlContexts)) out.push(ctlContexts);
  out.push(path.join(registryDir, 'run', '*', 'mcp.json'));
  out.push(path.join(registryDir, 'sessions', '*', 'run', 'mcp.json'));
  out.push(path.join(registryDir, 'peer-outbox', 'outbox-key'));
  out.push(path.join(registryDir, 'run', '.agent-sock.cred'));
  out.push(...T0_FILE_GLOBS.map((rel) => path.join(registryDir, ...rel)));
  out.push(...defaultLoginFiles(home));
  out.push(...nodeSecretDirs(home));
  return out;
}

function userDataReadDeny(userDataPath) {
  if (!userDataPath) return [];
  return [...USER_DATA_READ_DENY, path.join('sandbox*', 'auth.env'), path.join('sandbox*', 'auth.env.tmp'), path.join('sandbox*', 'box.env'), path.join('sandbox*', 'tokens', '*')].map((f) => path.join(userDataPath, f));
}

function nodeSecretReadDeny({ registryDir, userDataPath = null, home = os.homedir(), fsImpl = fs }) {
  const bases = (p) => (p ? [...new Set([p, realPathOr(p, fsImpl)])] : []);
  const out = [];
  for (const reg of bases(registryDir)) for (const h of bases(home)) out.push(...t0ReadPaths(reg, h));
  for (const ud of bases(userDataPath)) out.push(...userDataReadDeny(ud), path.join(ud, 'tokens'));
  return [...new Set(out)];
}

function globRegExp(glob) {
  let re = '';
  for (const ch of glob) {
    if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}(?:/|$)`, 'i');
}

function deniedRead(p, globs) {
  return typeof p === 'string' && globs.some((g) => globRegExp(g).test(p));
}

function closesDataFolder({ workRoot, inBox, platform = process.platform }) {
  return platform === 'darwin' && !inBox && !!workRoot;
}

function dataWriteDeny(registryDir, fsImpl, workRoot) {
  let entries;
  try { entries = fsImpl.readdirSync(registryDir, { withFileTypes: true }); } catch { return []; }
  const work = workRoot && realPathOr(workRoot, fsImpl);
  const holdsWork = (name) => `${work}${path.sep}`.startsWith(`${realPathOr(path.join(registryDir, name), fsImpl)}${path.sep}`);
  return entries
    .filter((e) => !DATA_WRITE_OPEN.has(e.name) || (work && !holdsWork(e.name)))
    .map((e) => ({ p: path.join(registryDir, e.name), dir: e.isSymbolicLink() ? undefined : e.isDirectory() }))
    .sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
}

function realSocketPath(p, fsImpl) {
  try { return path.join(fsImpl.realpathSync(path.dirname(p)), path.basename(p)); } catch { return p; }
}

function realPathOr(p, fsImpl) {
  try { return fsImpl.realpathSync(p); } catch { return p; }
}

function linkTargets(link, fsImpl) {
  const out = [];
  let at = link;
  while (out.length < 40) {
    let next;
    try { next = fsImpl.readlinkSync(at); } catch { break; }
    const to = path.resolve(realPathOr(path.dirname(at), fsImpl), next);
    at = path.join(realPathOr(path.dirname(to), fsImpl), path.basename(to));
    if (out.includes(at)) break;
    out.push(at);
  }
  return out.length ? [...out, realPathOr(link, fsImpl)] : out;
}

function pluginWriteDeny(registryDir, fsImpl) {
  const root = path.join(registryDir, 'plugins');
  let entries = [];
  try { entries = fsImpl.readdirSync(root, { withFileTypes: true }); } catch {}
  const links = entries.filter((e) => e.isSymbolicLink()).map((e) => path.join(root, e.name)).sort();
  return [root, ...[root, ...links].flatMap((p) => linkTargets(p, fsImpl))];
}

function readGitPointer(file, fsImpl) {
  try { return String(fsImpl.readFileSync(file, 'utf8')).replace(/[\r\n]+$/, ''); } catch { return null; }
}

function lstatOr(p, fsImpl) {
  try { return fsImpl.lstatSync(p); } catch { return null; }
}

function findDotGit(realCwd, fsImpl) {
  for (let dir = realCwd; ; dir = path.dirname(dir)) {
    const p = path.join(dir, '.git');
    const lst = lstatOr(p, fsImpl);
    if (lst) return { dotGit: p, lst };
    if (path.dirname(dir) === dir) return { dotGit: path.join(realCwd, '.git'), lst: null };
  }
}

function repoGitDirs(realCwd, fsImpl) {
  const { dotGit, lst } = findDotGit(realCwd, fsImpl);
  let gitDir = realPathOr(dotGit, fsImpl);
  let st = null;
  try { st = fsImpl.statSync(dotGit); } catch {}
  if (st && st.isFile()) {
    const m = /^gitdir: (.+)$/.exec(readGitPointer(dotGit, fsImpl) || '');
    if (m) gitDir = realPathOr(path.resolve(path.dirname(dotGit), m[1]), fsImpl);
  }
  const common = readGitPointer(path.join(gitDir, 'commondir'), fsImpl);
  const commonDir = common ? realPathOr(path.resolve(gitDir, common), fsImpl) : gitDir;
  const pointer = lst && lst.isDirectory() ? [] : [{ p: dotGit, dir: false }];
  return [...pointer, ...[...new Set([gitDir, commonDir])]
    .flatMap((dir) => GIT_DIR_WRITE_DENY.map(([rel, isDir]) => ({ p: path.join(dir, rel), dir: isDir }))),
  { p: path.join(commonDir, 'clodex'), dir: true }];
}

function ruleAnchor(p) {
  return p.startsWith('~/') ? p : `/${p}`;
}

function rulesFor(tool, p, dir) {
  const anchor = ruleAnchor(p);
  if (GLOB_RE.test(p) || dir === false) return [`${tool}(${anchor})`];
  if (dir === true) return [`${tool}(${anchor}/**)`];
  return [`${tool}(${anchor})`, `${tool}(${anchor}/**)`];
}

const SEAT_NAME_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;

function seatTmpDir({ root, name, uid = process.getuid ? process.getuid() : null, base = '/tmp', fsImpl = fs }) {
  if (uid === null || typeof name !== 'string' || !SEAT_NAME_RE.test(name)) return null;
  const tag = crypto.createHash('sha256').update(root).digest('hex').slice(0, 8);
  return path.join(realPathOr(base, fsImpl), `clodex-${uid}-${tag}`, name);
}

function removeSeatTmp({ root, name, uid = process.getuid ? process.getuid() : null, base = '/tmp', fsImpl = fs }) {
  const dir = seatTmpDir({ root, name, uid, base, fsImpl });
  if (!dir) return null;
  const parent = lstatOr(path.dirname(dir), fsImpl);
  if (!parent || !parent.isDirectory() || parent.uid !== uid || !lstatOr(dir, fsImpl)) return null;
  fsImpl.rmSync(dir, { recursive: true, force: true });
  return dir;
}

function literalHeads({ real, made, written, home, roots, cwds, fsImpl }) {
  const out = new Map();
  const add = (p, head) => out.set(p, [...new Set([...(out.get(p) || []), head])]);
  const spellings = (dirs) => dirs.filter(Boolean).flatMap((d) => [path.resolve(d), realPathOr(d, fsImpl)]);
  const longest = (p, bases) => bases.filter((b) => p === b || p.startsWith(`${b}${path.sep}`)).reduce((a, b) => (b.length > a.length ? b : a), '');
  const hostRoots = spellings(roots);
  const allRoots = [...hostRoots, ...spellings(cwds)];
  for (const p of real) add(p, expandHome(p, home));
  for (const p of made) add(p, longest(p, hostRoots));
  for (const p of written) {
    const full = expandHome(p, home);
    add(p, p === full ? '' : path.join(home));
    add(p, longest(full, allRoots));
  }
  return out;
}

function buildCredentialSandbox({ registryDir, list, seatSocket = null, home = os.homedir(), inBox = false, fsImpl = fs, mcpSecretNames = [], userDataPath = null, cwd = null, codexHome = null, clodentHomes = [], workRoot = null, platform = process.platform }) {
  const listed = normalizeList(list);
  const t0 = t0ReadPaths(registryDir, home);
  const userDataFiles = userDataReadDeny(userDataPath);
  const userDataTokens = userDataPath ? path.join(userDataPath, 'tokens') : null;
  const userDataWrite = userDataPath && registryDir !== userDataPath && !registryDir.startsWith(userDataPath + path.sep) ? [userDataPath] : [];
  const userDataFileWrite = userDataPath && !userDataWrite.length ? ['env-override.env', 'remote.env', 'env-scopes.json*', '.env-scopes.json*', 'sessions.json*', '.sessions.json*', 'ui-settings.json*', '.ui-settings.json*', ...DM_STORE_FILES]
    .map((f) => path.join(userDataPath, f)) : [];
  const clodentDirs = normalizeList(clodentHomes);
  const clodentKeyFiles = clodentDirs.map((d) => path.join(d, 'settings.json'));
  const denyRead = [...new Set([...t0, ...listed.filter((p) => !t0.includes(p)), ...userDataFiles, ...(userDataTokens ? [userDataTokens] : []), ...clodentKeyFiles])];
  const apartRoot = closesDataFolder({ workRoot, inBox, platform }) ? workRoot : null;
  const dataEntries = dataWriteDeny(registryDir, fsImpl, apartRoot);
  const wholeData = apartRoot ? [registryDir] : [];
  const workHold = apartRoot ? [path.join(apartRoot, WORK_ROOT_HOLD)] : [];
  const pluginPaths = pluginWriteDeny(registryDir, fsImpl);
  const clientGrants = path.join(registryDir, 'operator-clients.json');
  const realCwd = typeof cwd === 'string' && path.isAbsolute(cwd) ? realPathOr(cwd, fsImpl) : null;
  const repoGit = realCwd ? repoGitDirs(realCwd, fsImpl) : [];
  const cwdAgentDirs = realCwd ? CWD_AGENT_DIRS.map((d) => path.join(realCwd, d)) : [];
  const denyWrite = [...new Set([...HOME_WRITE_DENY, ...normalizeList([codexHome]), ...clodentDirs, ...listed, ...wholeData, ...workHold, ...dataEntries.map((e) => e.p), ...pluginPaths, clientGrants, APP_BUNDLE, ...userDataWrite, ...userDataFileWrite, ...repoGit.map((e) => e.p), ...cwdAgentDirs])];

  const kindOf = new Map(dataEntries.map((e) => [e.p, e.dir]));
  for (const p of wholeData) kindOf.set(p, true);
  for (const p of workHold) kindOf.set(p, false);
  kindOf.set(t0[0], false);
  kindOf.set(t0[2], true);
  kindOf.set(path.join(registryDir, 'peer-outbox', 'outbox-key'), false);
  kindOf.set(path.join(registryDir, 'run', '.agent-sock.cred'), false);
  kindOf.set(path.join(home, '.clodex', 'cli', 'contexts.json'), false);
  kindOf.set(clientGrants, false);
  kindOf.set(APP_BUNDLE, true);
  for (const p of userDataFiles) kindOf.set(p, false);
  if (userDataTokens) kindOf.set(userDataTokens, true);
  for (const p of nodeSecretDirs(home)) kindOf.set(p, true);
  for (const p of userDataWrite) kindOf.set(p, true);
  for (const p of userDataFileWrite) kindOf.set(p, false);
  for (const rel of T0_FILE_GLOBS) kindOf.set(path.join(registryDir, ...rel), false);
  for (const p of [...defaultLoginFiles(home), ...clodentKeyFiles]) kindOf.set(p, false);
  for (const e of repoGit) kindOf.set(e.p, e.dir);

  const deny = [];
  for (const p of denyRead) {
    for (const tool of ['Read', 'Edit']) deny.push(...rulesFor(tool, p, kindOf.get(p)));
  }
  for (const p of denyWrite) deny.push(...rulesFor('Edit', p, kindOf.get(p)));

  const listedHome = new Set(listed.map((p) => expandHome(p, home)));
  const envNames = ENV_GROUPS
    .filter((g) => listedHome.has(expandHome(g.dir, home)))
    .flatMap((g) => g.names)
    .concat((Array.isArray(mcpSecretNames) ? mcpSecretNames : []).filter((n) => typeof n === 'string' && n))
    .filter((n, i, all) => all.indexOf(n) === i);

  const out = { deny: [...new Set(deny)], ask: [], sandbox: null };
  if (inBox) return out;
  const credentials = { files: denyRead.map((p) => ({ path: p, mode: 'deny' })) };
  if (envNames.length) credentials.envVars = envNames.map((name) => ({ name, mode: 'deny' }));
  out.sandbox = {
    enabled: true,
    allowUnsandboxedCommands: false,
    filesystem: { allowWrite: ['/'], denyRead, denyWrite },
    credentials,
  };
  if (seatSocket) out.sandbox.network = { allowUnixSockets: [realSocketPath(seatSocket, fsImpl)] };
  out.literalHeads = literalHeads({
    real: [...normalizeList([codexHome]), ...clodentDirs, ...clodentKeyFiles, ...wholeData, ...workHold, ...dataEntries.map((e) => e.p), ...pluginPaths, APP_BUNDLE, ...repoGit.map((e) => e.p), ...cwdAgentDirs],
    made: [...t0, ...userDataFiles, ...(userDataTokens ? [userDataTokens] : []), clientGrants, ...userDataWrite, ...userDataFileWrite],
    written: [...HOME_WRITE_DENY, ...listed],
    home, roots: [registryDir, userDataPath, home], cwds: realCwd ? [cwd, realCwd] : [], fsImpl,
  });
  return out;
}

module.exports = { buildCredentialSandbox, closesDataFolder, nodeSecretReadDeny, deniedRead, seatTmpDir, removeSeatTmp, HOME_WRITE_DENY, APP_BUNDLE, DATA_WRITE_OPEN, WORK_ROOT_HOLD };
