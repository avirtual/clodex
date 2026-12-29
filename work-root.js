'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { workRootFor } = require('./clodex-paths');
const { buildCredentialSandbox } = require('./credential-sandbox');
const { HOST_LOCK_FILE_NAMES } = require('./host-folder-lock');
const { isUnder, realish } = require('./seat-import');

const WORK_ROOT_VAR = 'CLODEX_WORK_ROOT';
const REFUSED = 'WORK_ROOT_REFUSED';
const GLOB_RE = /[*?[]/;
const REASON_WORDS = Object.freeze({
  'not-absolute': 'is not an absolute path',
  'inside-data': 'lies inside the Clodex data folder',
  'above-data': 'holds the Clodex data folder',
  'user-data': 'overlaps the folder that holds the Clodex settings',
  'home-or-root': 'is or holds the home folder, a temporary folder or the root of the disk',
  'protected-path': 'overlaps a file or folder that agents may not write',
  'other-instance': 'lies inside a folder that another Clodex uses',
});

function fixedPart(p) {
  const segments = p.split('/');
  const glob = segments.findIndex((s) => GLOB_RE.test(s));
  return glob < 0 ? p : segments.slice(0, glob).join('/') || '/';
}

function checkWorkRoot({
  root, dataDir, userDataPath, home = os.homedir(), tmpDirs = [os.tmpdir(), '/tmp'], protectedPaths = [], fsImpl = fs, platform = process.platform,
}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, reason: 'not-absolute' };
  const caseInsensitive = platform === 'darwin' || platform === 'win32';
  const formsOf = (p) => [...new Set([p, path.resolve(p), realish(p, fsImpl)])];
  const candidate = formsOf(root);
  const under = (kids, parents) => kids.some((k) => parents.some((p) => isUnder(k, p, caseInsensitive)));
  const inside = (p) => under(candidate, formsOf(p));
  const above = (p) => under(formsOf(p), candidate);
  const refuse = (reason) => ({ ok: false, reason });

  if ([home, '/', ...tmpDirs].filter(Boolean).some(above)) return refuse('home-or-root');
  if (inside(dataDir)) return refuse('inside-data');
  if (above(dataDir)) return refuse('above-data');
  if (userDataPath && (inside(userDataPath) || above(userDataPath))) return refuse('user-data');
  const expand = (p) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);
  if (protectedPaths.map((p) => fixedPart(expand(p))).some((p) => inside(p) || above(p))) return refuse('protected-path');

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

function seatProtectedPaths({ dataDir, userDataPath, home, env }) {
  const { denyRead, denyWrite } = buildCredentialSandbox({
    registryDir: dataDir, list: [], home, userDataPath, codexHome: env.CODEX_HOME, clodentHomes: [env.CLODENT_HOME],
  }).sandbox.filesystem;
  return [...denyRead, ...denyWrite];
}

function refusal(reason) {
  const line = `refusing to start: the work folder named by ${WORK_ROOT_VAR} ${REASON_WORDS[reason]}; name another folder, or unset ${WORK_ROOT_VAR} to use the default`;
  return Object.assign(new Error(line), { code: REFUSED, reason });
}

function isWorkRootRefusal(e) {
  return !!e && e.code === REFUSED;
}

function resolveWorkRoot({ env, dataDir, userDataPath, home, inBox, log }) {
  const override = env[WORK_ROOT_VAR];
  delete env[WORK_ROOT_VAR];
  const restoreWorkRootEnv = () => { if (override !== undefined) env[WORK_ROOT_VAR] = override; };
  const { root, split, source, error } = workRootFor({ dataDir, override, inBox });
  const kept = (usable, reason) => ({ workRoot: Object.freeze({ root, split, source, usable, reason }), restoreWorkRootEnv });
  if (error) throw refusal(error);
  if (source === 'box') return kept(true, null);
  const checked = checkWorkRoot({ root, dataDir, userDataPath, home, protectedPaths: seatProtectedPaths({ dataDir, userDataPath, home, env }) });
  if (checked.ok) return kept(true, null);
  if (source === 'override') throw refusal(checked.reason);
  if (log && typeof log.warn === 'function') log.warn('work-root', `the default work folder is not usable: ${checked.reason}`);
  return kept(false, checked.reason);
}

module.exports = { checkWorkRoot, resolveWorkRoot, isWorkRootRefusal, WORK_ROOT_VAR };
