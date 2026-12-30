'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { workRootFor } = require('./clodex-paths');
const { buildCredentialSandbox } = require('./credential-sandbox');
const { HOST_LOCK_FILE_NAMES } = require('./host-folder-lock');
const { isUnder, realish } = require('./seat-import');
const { HOST_NOTE_FROM } = require('./system-senders');

const WORK_ROOT_VAR = 'CLODEX_WORK_ROOT';
const REFUSED = 'WORK_ROOT_REFUSED';
const GLOB_RE = /[*?[]/;
const ELSEWHERE = `restart Clodex with ${WORK_ROOT_VAR} set to a folder elsewhere`;
const REASONS = Object.freeze({
  'not-absolute': ['is not an absolute path', `restart Clodex with ${WORK_ROOT_VAR} set to an absolute path`],
  'inside-data': ['lies inside the Clodex data folder', ELSEWHERE],
  'above-data': ['holds the Clodex data folder', ELSEWHERE],
  'user-data': ['overlaps the folder that holds the Clodex settings', ELSEWHERE],
  'home-or-root': ['is or holds the home folder, a temporary folder or the root of the disk', ELSEWHERE],
  'protected-path': ['overlaps a file or folder that agents may not write', ELSEWHERE],
  'other-instance': ['lies inside a folder that another Clodex uses', ELSEWHERE],
  link: ['is a link, or is reached through a link that leads nowhere', 'put a real folder in place of the link'],
  'not-directory': ['is not a folder', 'move the file at that path away, and Clodex makes the folder itself'],
  owner: ['belongs to another user', 'make the user who runs Clodex its owner'],
  mode: ['can be written by its group or by others', 'remove write access for group and others'],
  'parent-missing': ['is to be made in a folder that does not exist', 'create the folder above it, or move away the file that is in its place'],
  'not-created': ['could not be created', 'check that the user who runs Clodex can write in the folder above it and that the disk has space'],
  'not-read': ['could not be read', 'give the user who runs Clodex access to the folder above it'],
});

function fixedPart(p, heads = []) {
  const head = heads.filter((h) => p === h || p.startsWith(`${h}/`)).reduce((a, b) => (b.length > a.length ? b : a), '');
  const segments = p.slice(head.length).split('/');
  const glob = segments.findIndex((s) => GLOB_RE.test(s));
  return glob < 0 ? p : head + segments.slice(0, glob).join('/') || '/';
}

function leadsNowhere(p, fsImpl) {
  for (let cur = path.resolve(p); ; cur = path.dirname(cur)) {
    let found = null;
    try { found = fsImpl.lstatSync(cur); } catch {}
    if (found) {
      if (!found.isSymbolicLink()) return false;
      try { fsImpl.realpathSync(cur); return false; } catch { return true; }
    }
    if (cur === path.dirname(cur)) return false;
  }
}

function checkWorkRoot({
  root, dataDir, userDataPath, home = os.homedir(), tmpDirs = [os.tmpdir(), '/tmp'], protectedPaths = [], literalHeads = new Map(), fsImpl = fs, platform = process.platform,
}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, reason: 'not-absolute' };
  const caseInsensitive = platform === 'darwin' || platform === 'win32';
  const formsOf = (p) => [...new Set([p, path.resolve(p), realish(p, fsImpl)])];
  const candidate = formsOf(root);
  const under = (kids, parents) => kids.some((k) => parents.some((p) => isUnder(k, p, caseInsensitive)));
  const inside = (p) => under(candidate, formsOf(p));
  const above = (p) => under(formsOf(p), candidate);
  const refuse = (reason) => ({ ok: false, reason });

  if (leadsNowhere(root, fsImpl)) return refuse('link');
  if ([home, '/', ...tmpDirs].filter(Boolean).some(above)) return refuse('home-or-root');
  if (inside(dataDir)) return refuse('inside-data');
  if (above(dataDir)) return refuse('above-data');
  if (userDataPath && (inside(userDataPath) || above(userDataPath))) return refuse('user-data');
  const expand = (p) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);
  if (protectedPaths.map((p) => fixedPart(expand(p), literalHeads.get(p))).some((p) => inside(p) || above(p))) return refuse('protected-path');

  const homes = formsOf(home);
  const last = (dir) => dir === path.dirname(dir) || homes.some((h) => isUnder(h, dir, caseInsensitive));
  for (const form of candidate) {
    for (let dir = path.resolve(form); ; dir = path.dirname(dir)) {
      if (HOST_LOCK_FILE_NAMES.some((name) => fsImpl.existsSync(path.join(dir, name)))) return refuse('other-instance');
      if (last(dir)) break;
    }
  }
  return { ok: true };
}

function prepareWorkRoot({ uid = process.getuid ? process.getuid() : null, fsImpl = fs, ...check }) {
  const { root } = check;
  const refuse = (reason) => ({ ok: false, reason, root });
  const look = () => {
    try { return { st: fsImpl.lstatSync(root) }; } catch (e) { return { code: e.code }; }
  };
  const before = checkWorkRoot({ ...check, fsImpl });
  if (!before.ok) return refuse(before.reason);
  let found = look();
  if (found.code === 'ENOENT') {
    try { fsImpl.mkdirSync(root, { mode: 0o700 }); } catch (e) {
      if (e.code === 'ENOENT') return refuse('parent-missing');
      if (e.code !== 'EEXIST') return refuse('not-created');
    }
    found = look();
  }
  const { st, code } = found;
  if (!st) return refuse(code === 'ENOTDIR' ? 'parent-missing' : 'not-read');
  if (st.isSymbolicLink()) return refuse('link');
  if (!st.isDirectory()) return refuse('not-directory');
  if (uid !== null && st.uid !== uid) return refuse('owner');
  if (st.mode & 0o022) return refuse('mode');
  const after = checkWorkRoot({ ...check, fsImpl });
  return after.ok ? { ok: true, root } : refuse(after.reason);
}

function workRootRefusal({ root, usable, reason }) {
  if (usable) return null;
  const [words, remedy] = REASONS[reason];
  return `The seat work folder ${root} ${words}; ${remedy}.`;
}

function seatProtectedPaths({ dataDir, userDataPath, home, env }) {
  const { sandbox, literalHeads } = buildCredentialSandbox({
    registryDir: dataDir, list: [], home, userDataPath, codexHome: env.CODEX_HOME, clodentHomes: [env.CLODENT_HOME],
  });
  return { protectedPaths: [...sandbox.filesystem.denyRead, ...sandbox.filesystem.denyWrite], literalHeads };
}

function refusal(reason) {
  const line = `refusing to start: the work folder named by ${WORK_ROOT_VAR} ${REASONS[reason][0]}; name another folder, or unset ${WORK_ROOT_VAR} to use the default`;
  return Object.assign(new Error(line), { code: REFUSED, reason });
}

function isWorkRootRefusal(e) {
  return !!e && e.code === REFUSED;
}

function resolveWorkRoot({ env, dataDir, userDataPath, home, inBox, log, seatFolderSplit, addNote }) {
  const override = env[WORK_ROOT_VAR];
  delete env[WORK_ROOT_VAR];
  const restoreWorkRootEnv = () => { if (override !== undefined) env[WORK_ROOT_VAR] = override; };
  const { root, split, source, error } = workRootFor({ dataDir, override, inBox });
  if (error) throw refusal(error);
  const say = (level, line) => { if (log && typeof log[level] === 'function') log[level]('work-root', line); };
  const apart = () => split && seatFolderSplit() === true;
  const facts = () => ({ root, dataDir, userDataPath, home, ...seatProtectedPaths({ dataDir, userDataPath, home, env }) });

  let state = null;
  const settle = ({ ok, reason = null }) => {
    const was = state;
    state = Object.freeze({ root, split, source, usable: ok, reason });
    if (!ok && (!was || was.reason !== reason)) say('warn', `the ${source} work folder is not usable: ${reason}`);
    if (ok && was && !was.usable) say('info', `the ${source} work folder is usable now`);
  };
  const checked = source === 'box' ? { ok: true } : checkWorkRoot(facts());
  if (!checked.ok && source === 'override') throw refusal(checked.reason);
  settle(checked.ok && apart() ? prepareWorkRoot(facts()) : checked);
  say('info', `seat work folder layout: ${apart() ? 'apart' : 'one folder'} (source: ${source})`);

  const noted = new Set();
  const noteWorkRoot = () => {
    const { usable, reason } = state;
    if (!apart() || usable || noted.has(reason)) return;
    try {
      addNote({
        from: HOST_NOTE_FROM, author: 'host', kind: 'work-folder', ask: false, workspaceId: null,
        body: `Seats cannot be given tickets until the work folder is usable. ${workRootRefusal(state)}`,
      });
      noted.add(reason);
    } catch (e) { say('warn', `inbox note not written: ${(e && e.message) || e}`); }
  };
  const recheckWorkRoot = () => {
    if (apart()) {
      settle(prepareWorkRoot(facts()));
      noteWorkRoot();
    }
    return state;
  };
  return { getWorkRoot: () => state, recheckWorkRoot, noteWorkRoot, restoreWorkRootEnv };
}

module.exports = { checkWorkRoot, prepareWorkRoot, workRootRefusal, resolveWorkRoot, isWorkRootRefusal, WORK_ROOT_VAR };
