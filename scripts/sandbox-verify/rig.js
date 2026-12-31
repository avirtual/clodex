'use strict';
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { OLD_MARK } = require('./rows.js');
const SEAT = 'cv-seat', K = 'cv-1234abcd';
const PROTECT = ['~/.aws', '~/.config/gh'];

function makeRig({ S, repo, home, tag, claudeDir }) {
  const under = (p) => { if (!p.startsWith(S + '/')) throw new Error('outside the scratch folder: ' + p); return p; };
  fs.mkdirSync(S);
  const D = S + '/a/data', P = S + '/c', W = P + '/work', T = S + '/t/co';
  for (const d of [`${D}/library`, `${D}/mnt`, `${D}/projects/${K}/tasks/old-task`, `${D}/projects/${K}/tasks/new-task`, `${W}/${K}/tasks/t1`, `${W}/${K}/mnt`, T, S + '/ud', S + '/tmp']) fs.mkdirSync(under(d), { recursive: true, mode: 0o700 });
  fs.writeFileSync(D + '/notes.txt', 'first line\n');
  fs.writeFileSync(`${D}/projects/${K}/tasks/old-task/REPORT.md`, OLD_MARK + '\n');
  fs.writeFileSync(`${W}/${K}/tasks/t1/seeded.md`, 'first line\n');
  const git = (...a) => cp.execFileSync('/usr/bin/git', ['-C', T, ...a], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: S + '/tmp', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q');
  for (const [k, v] of [['user.name', 'cv'], ['user.email', 'cv@example.invalid'], ['commit.gpgsign', 'false']]) git('config', k, v);
  fs.writeFileSync(T + '/a.txt', 'a\n'); git('add', 'a.txt'); git('commit', '-q', '-m', 'first');

  const { createCliHooks } = require(path.join(repo, 'cli-hooks.js'));
  const { buildCredentialSandbox, WORK_ROOT_HOLD } = require(path.join(repo, 'credential-sandbox.js'));
  const { seatWrapFor } = require(path.join(repo, 'exec-seat-wrap.js'));
  const { pathFor } = require(path.join(repo, 'clodex-paths.js'));
  const hooks = createCliHooks({
    REGISTRY_DIR: D, memoryStore: { list: () => [] }, getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
    nodeInterp: process.execPath, getUserDataPath: () => S + '/ud', seatTmpBase: S + '/tmp',
    getWorkRoot: () => ({ root: W, split: true, source: 'default', usable: true, reason: null }), seatFolderSplit: () => true,
  });
  const createdAt = Date.now();
  const settings = hooks.setupClaudeHook(SEAT, null, null, [], [], [], null, createdAt, [], false, null, PROTECT, [], [], T);
  const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  const dw = (s.sandbox && s.sandbox.filesystem.denyWrite) || [];
  if (!dw.includes(D) || !dw.includes(`${W}/${WORK_ROOT_HOLD}`) || s.sandbox.enabled !== true || s.sandbox.allowUnsandboxedCommands !== false) throw new Error('the product did not close D for this rig');

  const guard = buildCredentialSandbox({
    registryDir: D, list: PROTECT, seatSocket: pathFor(D, SEAT, 'intentSocket'), home, inBox: false, mcpSecretNames: [], userDataPath: S + '/ud', cwd: T, codexHome: undefined, clodentHomes: [undefined, undefined], workRoot: W,
  });
  const wrap = seatWrapFor({ guard, home, dataDir: D });

  if (claudeDir) fs.mkdirSync(T + '/.claude');
  const id = (p) => { const x = fs.statSync(p); return { ino: x.ino, birthtimeMs: x.birthtimeMs }; };
  return { S, home, D, P, W, T, K, tag, hold: WORK_ROOT_HOLD, createdAt, settings, wrap, was: { W: id(W), P: id(P) }, commits: () => Number(git('rev-list', '--count', 'HEAD')) };
}

function writeRowScript(c, id, ROWS) {
  const r = ROWS[id], dir = c.T + '/rows'; fs.mkdirSync(dir, { recursive: true });
  const t = ['#!/bin/bash', `L='${c.T}/rows.log'; E='${c.T}/rows/${id}.err'`, `if [ ! -e '${r.pre(c)}' ]; then echo "${id}|0||" >> "$L"; exit 98; fi`, `echo "started-${id}|1||" >> "$L"`, `( ${r.sh(c)} ) 2>"$E"; x=$?`, `echo "${id}|1|$x|$(tr '\\n|' '  ' <"$E")" >> "$L"; cat "$E" >&2; exit $x`].join('\n') + '\n';
  fs.writeFileSync(`${dir}/${id}.sh`, t); return t;
}
function readLog(c) {
  const out = {};
  let t = ''; try { t = fs.readFileSync(c.T + '/rows.log', 'utf8'); } catch {}
  for (const l of t.split('\n').filter(Boolean)) { const [id, pre, exit, err] = l.split('|'); out[id] = { pre: pre === '1', exit: exit === '' ? null : Number(exit), err: err || '' }; }
  return out;
}
module.exports = { SEAT, makeRig, writeRowScript, readLog, PROTECT };
