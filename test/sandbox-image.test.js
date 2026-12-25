'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DOCKERFILE = fs.readFileSync(path.join(__dirname, '..', 'docker', 'web', 'Dockerfile'), 'utf8');

function instructions(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (cur === null && (/^\s*#/.test(line) || line.trim() === '')) continue;
    cur = cur === null ? line : cur + '\n' + line;
    if (/\\$/.test(line.trimEnd())) continue;
    out.push(cur);
    cur = null;
  }
  if (cur !== null) out.push(cur);
  return out;
}

test('the image bakes /home/clodex/.gitconfig trusting every repo in the box', () => {
  const writes = instructions(DOCKERFILE).filter((i) => i.includes('/home/clodex/.gitconfig'));
  assert.strictEqual(writes.length, 1, 'exactly one instruction should write /home/clodex/.gitconfig');
  const instr = writes[0];
  assert.match(instr, /^(RUN|COPY)\b/);
  assert.match(
    instr,
    /\[safe\](?:\\n|\n)(?:\\t|\t| +)directory = \*(?:\\n|\n|'|"|$)/,
    'the baked gitconfig needs a [safe] section whose next entry is exactly `directory = *`',
  );
});

test('the image bakes /etc/gitconfig so git trusts only mtime/size on the virtiofs binds', () => {
  const writes = instructions(DOCKERFILE).filter((i) => i.includes('/etc/gitconfig'));
  assert.strictEqual(writes.length, 1, 'exactly one instruction should write /etc/gitconfig');
  const instr = writes[0];
  assert.match(instr, /^(RUN|COPY)\b/);
  assert.match(
    instr,
    /\[core\](?:\\n|\n)(?:\\t|\t| +)checkStat = minimal(?:\\n|\n)(?:\\t|\t| +)trustctime = false(?:\\n|\n|'|"|$)[^\n]*> \/etc\/gitconfig/,
    'the baked /etc/gitconfig needs a [core] section with `checkStat = minimal` then `trustctime = false`',
  );
});

const BOX_DOCKERFILE = fs.readFileSync(path.join(__dirname, '..', 'docker', 'Dockerfile'), 'utf8');

for (const [name, text] of [['docker/web/Dockerfile', DOCKERFILE], ['docker/Dockerfile', BOX_DOCKERFILE]]) {
  test(`${name} exports the muse file credential backend and XDG data home`, () => {
    const envs = instructions(text).filter((i) => /^ENV\b/.test(i)).join('\n');
    assert.match(envs, /\bTBH_CREDENTIAL_BACKEND=file\b/);
    assert.match(envs, /\bXDG_DATA_HOME=\/home\/clodex\/\.local\/share\b/);
  });

  test(`${name} pre-creates the muse data dir so a fresh volume inherits clodex ownership`, () => {
    const mk = instructions(text).filter((i) => /^RUN mkdir -p [^\n]*\/home\/clodex\/\.config\/muse/.test(i));
    assert.strictEqual(mk.length, 1);
    assert.match(mk[0], /^RUN mkdir -p [^\n&]*\/home\/clodex\/\.local\/share(\s|$)/);
  });
}

test('the image creates the runner work root as clodex:clodex 0711 at the path CLODEX_SUITE_WORK defaults to, and compose mounts its volume there', () => {
  const compose = fs.readFileSync(path.join(__dirname, '..', 'docker', 'web', 'compose.yaml'), 'utf8');
  const work = require('../remote-wiring').suiteRunnerOptions({ CLODEX_SUITE_RUNNER: '1' }, '/h', { platform: 'linux' }).work;
  assert.strictEqual(work, '/var/lib/clodex-suite');
  const setUp = instructions(DOCKERFILE).filter((i) => /^RUN\b/.test(i) && i.includes('mkdir -p /var/lib/clodex-suite'));
  assert.strictEqual(setUp.length, 1);
  assert.match(setUp[0], / && chown clodex:clodex \/var\/lib\/clodex-suite \\\n && chmod 0711 \/var\/lib\/clodex-suite \\\n/);
  const mounts = [...compose.matchAll(/^ {6}- ([a-z-]+):(\/var\/lib\/clodex-suite)$/gm)].map((m) => [m[1], m[2]]);
  assert.deepStrictEqual(mounts, [['clodex-suite-work', '/var/lib/clodex-suite']]);
  assert.match(compose, /^volumes:\n(?: {2}[a-z-]+:\n)*? {2}clodex-suite-work:$/m);
});

test('docker/web/Dockerfile declares no VOLUME: each container without a mount there would leave an anonymous volume behind', () => {
  assert.ok(instructions(DOCKERFILE).some((i) => /^RUN\b/.test(i)), 'ENTER: the Dockerfile parses into instructions');
  assert.deepStrictEqual(instructions(DOCKERFILE).filter((i) => /^VOLUME\b/i.test(i)), []);
});

test('docker/web/Dockerfile pre-creates ~/.config and ~/.codex, the state-dir bind mount points', () => {
  const mk = instructions(DOCKERFILE).filter((i) => /^RUN mkdir -p /.test(i) && i.includes('/home/clodex/.config/muse'));
  assert.strictEqual(mk.length, 1);
  assert.match(mk[0], /^RUN mkdir -p [^\n&]* \/home\/clodex\/\.config\s/);
  assert.match(mk[0], /^RUN mkdir -p [^\n&]* \/home\/clodex\/\.codex\s/);
});

test('docker/web/Dockerfile links clodexctl onto PATH as root, before USER clodex', () => {
  const all = instructions(DOCKERFILE);
  const link = all.findIndex((i) => /^RUN ln -sf? \/app\/cli\/bin\/clodexctl\.js \/usr\/local\/bin\/clodexctl$/.test(i));
  const user = all.findIndex((i) => /^USER clodex\b/.test(i));
  assert.ok(link >= 0, 'a RUN ln links /app/cli/bin/clodexctl.js to /usr/local/bin/clodexctl');
  assert.ok(user >= 0, 'ENTER: the USER clodex instruction exists');
  assert.ok(link < user, 'the link runs as root, before USER clodex');
});

const ENTRYPOINT = fs.readFileSync(path.join(__dirname, '..', 'docker', 'web', 'entrypoint.sh'), 'utf8');

test('docker/web/Dockerfile installs docker/web/entrypoint.sh as the ENTRYPOINT and the context ships it', () => {
  const all = instructions(DOCKERFILE);
  assert.ok(all.includes('COPY docker/web/entrypoint.sh /usr/local/bin/clodex-entrypoint'));
  assert.ok(all.includes('ENTRYPOINT ["/usr/local/bin/clodex-entrypoint"]'));
  assert.ok(all.includes('USER clodex'));
  const apt = all.find((i) => /^RUN apt-get update && apt-get install\b/.test(i) && /\bsudo\b/.test(i));
  assert.match(apt, /\sutil-linux\s/, 'setpriv comes from util-linux, installed explicitly');
  assert.match(apt, /\sfindutils\s/, 'the entrypoint work-volume check runs find');
  const ignore = fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8').split('\n');
  assert.ok(ignore.indexOf('!docker/web/entrypoint.sh') > ignore.indexOf('docker'));
});

test('.dockerignore keeps ticket checkouts, dependencies and git history out of the build context', () => {
  const ignore = fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8').split('\n');
  for (const line of ['.clodex-wt', 'node_modules', '.git']) assert.ok(ignore.includes(line), line);
});

test('docker/web/Dockerfile evicts the base image node account and pins clodex to uid 1001', () => {
  const user = instructions(DOCKERFILE).find((i) => i.includes('useradd'));
  assert.match(user, /^RUN userdel -r node \\\n && useradd --uid 1001 --create-home --shell \/bin\/bash clodex \\/);
});

test('docker/web/Dockerfile ships no duplicate layer and no build cache', () => {
  const all = instructions(DOCKERFILE);
  const runs = all.filter((i) => /^RUN\b/.test(i));
  const useradd = all.findIndex((i) => /^RUN\b/.test(i) && i.includes('useradd'));
  const muse = all.findIndex((i) => /^RUN mkdir -p \/opt\/muse\b/.test(i));
  assert.ok(useradd >= 0 && muse >= 0, 'ENTER: the useradd RUN and the muse RUN exist');
  assert.ok(useradd < muse, 'the useradd RUN precedes the muse RUN');
  assert.match(all[muse], /chown -R clodex:clodex \/opt\/muse\b/);
  const museChowns = runs.filter((i) => i.includes('chown -R clodex:clodex /opt/muse'));
  assert.deepStrictEqual(museChowns, [all[muse]], 'only the muse RUN chowns /opt/muse');

  const runtime = all.findIndex((i) => /^FROM \S+ AS runtime$/.test(i));
  assert.ok(runtime >= 0, 'ENTER: the runtime stage');
  const npmRuns = all.slice(runtime).filter((i) => /^RUN\b/.test(i) && /\bnpm i -g\b|\bnpm ci\b/.test(i));
  assert.strictEqual(npmRuns.length, 2, 'ENTER: the npm i -g RUN and the npm ci RUN');
  for (const r of npmRuns) assert.ok(r.includes('npm cache clean --force'), `cache cleaned in the same RUN: ${r}`);
  const globalRun = npmRuns.find((i) => /\bnpm i -g\b/.test(i));
  assert.match(globalRun, /\bnpm i -g\b[^&]*\sclodent(\s|$)/, 'the runtime npm i -g RUN installs clodent');
  const ci = npmRuns.find((i) => /\bnpm ci\b/.test(i));
  assert.ok(ci.includes('rm -rf /root/.cache/node-gyp'));
  assert.ok(ci.includes('rm -rf node_modules/node-pty/prebuilds'));
  assert.ok(ci.includes('npm_config_build_from_source=true npm rebuild node-pty'),
    'node-pty 1.2.0-beta.19 ships linux prebuilds, so a plain npm rebuild compiles nothing and the rm -rf of prebuilds leaves no binary');
  assert.ok(ci.indexOf('npm_config_build_from_source=true npm rebuild node-pty') < ci.indexOf('rm -rf node_modules/node-pty/prebuilds'));
  const load = ci.indexOf(`node -e "require('node-pty')"`);
  assert.ok(load > ci.indexOf('rm -rf node_modules/node-pty/prebuilds'), 'the image build must prove node-pty loads once the prebuilds are gone');
  assert.ok(ci.includes('chown -R clodex:clodex node_modules'), 'npm ci runs as root; node_modules is re-owned in the same RUN');

  assert.ok(all.every((i) => !/chown -R clodex:clodex [^\n]*\/app\b/.test(i)), 'no recursive /app chown');
  const appChowns = all.filter((i) => /(^|\s)chown clodex:clodex \/app(\s|$)/m.test(i));
  assert.strictEqual(appChowns.length, 1, 'exactly one non-recursive /app chown');

  const workdir = all.indexOf('WORKDIR /app');
  assert.ok(workdir >= 0, 'ENTER: WORKDIR /app');
  const appCopies = all.slice(workdir).filter((i) => /^COPY\b/.test(i) && !/\s\/usr\/local\/(?:bin|libexec)\//.test(i));
  assert.strictEqual(appCopies.length, 3, 'ENTER: the three COPYs into /app');
  for (const c of appCopies) assert.match(c, /^COPY (?:--\S+ )*--chown=clodex:clodex\b/);
});

test('entrypoint: not root or no host ids → execs the command unchanged, before touching anything', () => {
  const lines = ENTRYPOINT.split('\n');
  const guard = lines.indexOf('if [ "$(id -u)" != 0 ] || [ -z "$CLODEX_HOST_UID" ] || [ -z "$CLODEX_HOST_GID" ]; then');
  assert.ok(guard >= 0);
  assert.strictEqual(lines[guard + 1].trim(), 'clodex_run_hooks');
  assert.strictEqual(lines[guard + 2].trim(), 'exec "$@"');
  assert.match(ENTRYPOINT, /case "\$CLODEX_HOST_UID\$CLODEX_HOST_GID" in\n {2}\*\[!0-9\]\*\) clodex_run_hooks; exec "\$@" ;;\nesac/);
  const firstMutation = Math.min(...['groupmod', 'sed -i', 'chown', 'setpriv'].map((w) => ENTRYPOINT.indexOf(w)));
  assert.ok(ENTRYPOINT.indexOf('exec "$@"') < firstMutation);
});

test('entrypoint: remaps clodex to the host gid and uid, idempotently', () => {
  assert.match(ENTRYPOINT, /if \[ "\$\(getent group clodex \| cut -d: -f3\)" != "\$CLODEX_HOST_GID" \]; then\n {2}groupmod -o -g "\$CLODEX_HOST_GID" clodex\nfi/);
  assert.match(ENTRYPOINT, /if \[ "\$\(id -u clodex\)" != "\$CLODEX_HOST_UID" \] \|\| \[ "\$\(id -g clodex\)" != "\$CLODEX_HOST_GID" \]; then\n {2}sed -i "s\/\^clodex:\\\(\[\^:\]\*\\\):\[0-9\]\*:\[0-9\]\*:\/clodex:\\1:\$CLODEX_HOST_UID:\$CLODEX_HOST_GID:\/" \/etc\/passwd\nfi/);
  assert.doesNotMatch(ENTRYPOINT, /usermod/);
});

test('entrypoint: chowns image-owned top-level paths non-recursively, and only the work volume recursively, after an owner check', () => {
  assert.match(ENTRYPOINT, /IMAGE_UID=\$\(stat -c %u \/app\)/);
  assert.match(ENTRYPOINT, /IMAGE_DEV=\$\(stat -c %d \/app\)/);
  assert.match(ENTRYPOINT, /\[ -e "\$p" \] \|\| continue\n {2}if \[ "\$\(stat -c %d "\$p"\)" != "\$IMAGE_DEV" \]; then\n {4}\[ "\$p" = \/home\/clodex\/work \] && \[ "\$CLODEX_WORK_VOLUME" = 1 \] \|\| continue\n {2}fi\n {2}owner=/);
  assert.match(ENTRYPOINT, /for p in \/data \/home\/clodex \/home\/clodex\/work \/home\/clodex\/\.\[!\.\]\* \/home\/clodex\/\*; do/);
  assert.match(ENTRYPOINT, /owner=\$\(stat -c %u "\$p"\)\n {2}if \[ "\$p" = \/home\/clodex\/work \] && \[ "\$CLODEX_WORK_VOLUME" = 1 \]; then\n {4}if \[ "\$CLODEX_HOST_UID" != "\$IMAGE_UID" \]; then\n {6}if \[ "\$owner" = "\$IMAGE_UID" \] \|\| \[ -n "\$\(find "\$p" -maxdepth 1 -uid "\$IMAGE_UID" -print -quit\)" \]; then\n {8}chown -R "\$CLODEX_HOST_UID:\$CLODEX_HOST_GID" "\$p" \|\| echo "clodex: work volume re-own incomplete on \$p \(continuing\)" >&2\n {6}fi\n {4}fi\n {2}elif \[ "\$owner" = "\$IMAGE_UID" \] && \[ "\$owner" != "\$CLODEX_HOST_UID" \]; then\n {4}chown -h "\$CLODEX_HOST_UID:\$CLODEX_HOST_GID" "\$p"\n {2}fi/);
  assert.strictEqual((ENTRYPOINT.match(/chown/g) || []).length, 2);
  assert.strictEqual((ENTRYPOINT.match(/chown -R/g) || []).length, 1);
  assert.strictEqual((ENTRYPOINT.match(/chown -h/g) || []).length, 1);
  assert.doesNotMatch(ENTRYPOINT, /\/app\b[^)]*chown/);
});

test('entrypoint: drops to the remapped user with setpriv as its last step', () => {
  const last = ENTRYPOINT.trimEnd().split('\n').pop();
  assert.strictEqual(last, 'exec setpriv --reuid="$CLODEX_HOST_UID" --regid="$CLODEX_HOST_GID" --init-groups "$@"');
  assert.doesNotMatch(ENTRYPOINT, /gosu|su-exec/);
});

const { execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { killPid } = require('./lib/kill-pid');

const HOOKS_PATH = path.join(__dirname, '..', 'docker', 'web', 'clodex-hooks.sh');
const HOOKS = fs.readFileSync(HOOKS_PATH, 'utf8');

test('entrypoint: every exec of the Clodex process is preceded by the hooks, on the non-root and the root path', () => {
  const lines = ENTRYPOINT.split('\n');
  const def = lines.indexOf('clodex_run_hooks() {');
  assert.ok(def >= 0 && lines[def + 2].trim() === '. /usr/local/bin/clodex-hooks.sh', 'the function sources the hooks file');
  const execs = lines.map((l, i) => [l.trim(), i]).filter(([l]) => /(^|; |\) )exec /.test(l));
  assert.deepStrictEqual(execs.map(([l]) => l), [
    'exec "$@"',
    '*[!0-9]*) clodex_run_hooks; exec "$@" ;;',
    'exec setpriv --reuid="$CLODEX_HOST_UID" --regid="$CLODEX_HOST_GID" --init-groups "$@"',
  ]);
  for (const [l, i] of execs) {
    const call = l.includes('clodex_run_hooks; exec') || lines[i - 1].trim() === 'clodex_run_hooks';
    assert.ok(call && i > def, `hooks run before: ${l}`);
  }
  assert.ok(lines.indexOf('clodex_run_hooks', lines.indexOf('done')) > lines.indexOf('done'), 'the root path runs them after the re-own loop');
});

test('docker/web/Dockerfile ships the hooks beside the entrypoint, the marker and bind dirs, and wget', () => {
  const all = instructions(DOCKERFILE);
  assert.ok(all.includes('COPY docker/web/clodex-hooks.sh /usr/local/bin/clodex-hooks.sh'));
  const mk = all.filter((i) => /^RUN\b/.test(i) && i.includes('mkdir -p /var/lib/clodex-setup /etc/clodex/bootstrap'));
  assert.strictEqual(mk.length, 1);
  const user = all.findIndex((i) => /^USER clodex\b/.test(i));
  assert.ok(all.indexOf(mk[0]) < user, 'the dirs are made as root');
  const apt = all.find((i) => /^RUN apt-get update && apt-get install\b/.test(i) && /\bsudo\b/.test(i));
  assert.match(apt, /\sfindutils\s/);
  assert.match(apt, /\swget\s/, 'the start watcher polls healthz with wget');
  assert.match(mk[0], /&& chown clodex:clodex \/var\/lib\/clodex-setup(\s|$)/, 'a non-root box writes its own setup markers');
  const ignore = fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8').split('\n');
  assert.ok(ignore.indexOf('!docker/web/clodex-hooks.sh') > ignore.indexOf('docker'));
});

test('entrypoint.sh and clodex-hooks.sh pass sh -n', () => {
  for (const f of [path.join(__dirname, '..', 'docker', 'web', 'entrypoint.sh'), HOOKS_PATH]) {
    execFileSync('sh', ['-n', f], { timeout: 30000, killSignal: 'SIGKILL' });
  }
});

const FAKE_SHA = 'feedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedfacefeedface';

function hooksSandbox(setupText, { sudoShell = null } = {}) {
  const root = mkTmpRoot('clx-hooks-');
  const dirs = { hooks: path.join(root, 'hooks'), marks: path.join(root, 'marks'), data: path.join(root, 'data'), bin: path.join(root, 'bin') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d);
  const stub = (name, body) => fs.writeFileSync(path.join(dirs.bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('setsid', 'exec perl -MPOSIX -e \'POSIX::setsid(); exec @ARGV or die\' "$@"');
  stub('setpriv', 'while [ $# -gt 0 ]; do case "$1" in --*) shift ;; *) break ;; esac; done\nexec "$@"');
  stub('sha256sum', `echo "${FAKE_SHA}  $1"`);
  stub('wget', 'exit 0');
  stub('sudo', `printf '%s\\n' "$*" >> "${path.join(root, 'sudo-calls')}"\n[ "$1" = -n ] && shift\nexec "$@"`);
  if (sudoShell) fs.writeFileSync(path.join(dirs.bin, 'sudo'), `#!${sudoShell}\n[ "$1" = -n ] && shift\n"$@"\n`, { mode: 0o755 });
  if (setupText != null) fs.writeFileSync(path.join(dirs.hooks, 'setup.sh'), setupText);
  const run = (extraEnv = {}, shell = 'sh') => execFileSync(shell, ['-c', '. "$0"; echo "FAILED=${CLODEX_SETUP_FAILED:-}"', HOOKS_PATH], {
    timeout: 30000, killSignal: 'SIGKILL',
    env: {
      PATH: `${dirs.bin}:${process.env.PATH}`,
      CLODEX_HOOKS_DIR: dirs.hooks, CLODEX_SETUP_MARKS: dirs.marks, CLODEX_HOOKS_DATA: dirs.data,
      CLODEX_SETUP_TIMEOUT: '30', OUT: path.join(root, 'ran'), ...extraEnv,
    },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const sudoCalls = () => { try { return fs.readFileSync(path.join(root, 'sudo-calls'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  return { root, dirs, run, sudoCalls, ranCount: () => { try { return fs.readFileSync(path.join(root, 'ran'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } } };
}

test('clodex-hooks.sh: a setup runs once, leaves the marker, and a second boot skips it', () => {
  const box = hooksSandbox('echo ran >> "$OUT"\n');
  try {
    assert.strictEqual(box.run().trim(), 'FAILED=');
    assert.strictEqual(box.ranCount(), 1);
    assert.ok(fs.existsSync(path.join(box.dirs.marks, FAKE_SHA)), 'the marker is named by the script sha');
    assert.deepStrictEqual(box.sudoCalls(), [`-n sh ${path.join(box.dirs.hooks, 'setup.sh')}`], 'a non-root box runs setup through sudo -n');
    const last = JSON.parse(fs.readFileSync(path.join(box.dirs.data, '.clodex-setup', 'last.json'), 'utf8'));
    assert.deepStrictEqual({ ...last, at: null }, { sha: FAKE_SHA, exit: 0, at: null, timedOut: false });
    box.run();
    assert.strictEqual(box.ranCount(), 1, 'the marker skips the second run');
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('clodex-hooks.sh: a failing setup writes failed with its exit and exports CLODEX_SETUP_FAILED=1', () => {
  const box = hooksSandbox('echo partial >> "$OUT"\nexit 3\n');
  try {
    assert.strictEqual(box.run().trim(), 'FAILED=1');
    const failed = JSON.parse(fs.readFileSync(path.join(box.dirs.data, '.clodex-setup', 'failed'), 'utf8'));
    assert.strictEqual(failed.exit, 3);
    assert.strictEqual(failed.timedOut, false);
    assert.ok(!fs.existsSync(path.join(box.dirs.marks, FAKE_SHA)), 'a failure leaves no marker, so the next boot retries');
    box.run();
    assert.strictEqual(box.ranCount(), 2);
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('clodex-hooks.sh: CLODEX_NO_HOOKS=1 runs nothing', () => {
  const box = hooksSandbox('echo ran >> "$OUT"\n');
  try {
    assert.strictEqual(box.run({ CLODEX_NO_HOOKS: '1' }).trim(), 'FAILED=');
    assert.strictEqual(box.ranCount(), 0);
    assert.ok(!fs.existsSync(path.join(box.dirs.data, '.clodex-setup')));
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('clodex-hooks.sh: every kill names its signal with -s, so dash reads the -- before a process group', () => {
  assert.ok(/kill -s TERM -- "-\$_ch_pid"/.test(HOOKS), 'ENTER: the group TERM is there');
  assert.ok(/kill -s KILL -- "-\$_ch_pid"/.test(HOOKS), 'ENTER: the group KILL is there');
  assert.deepStrictEqual(HOOKS.match(/kill -[A-Z0-9]+ --/g), null);
});

const DASH = ['/bin/dash', '/usr/bin/dash'].find((p) => fs.existsSync(p)) || null;

test('clodex-hooks.sh under dash: a setup past CLODEX_SETUP_TIMEOUT is killed and recorded as exit 124, timed out', { skip: DASH ? false : 'dash is not installed' }, () => {
  const box = hooksSandbox('sleep 30 &\necho $! > "$OUT.child"\nwait\n', { sudoShell: DASH });
  try {
    assert.strictEqual(box.run({ CLODEX_SETUP_TIMEOUT: '1' }, DASH).trim(), 'FAILED=1');
    const child = fs.readFileSync(path.join(box.root, 'ran.child'), 'utf8').trim();
    assert.match(child, /^\d+$/, 'ENTER: the setup forked a child into its process group');
    let stat = '';
    try { stat = execFileSync('ps', ['-o', 'stat=', '-p', child], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { stat = ''; }
    if (stat && !stat.startsWith('Z')) killPid(child, 'SIGKILL');
    assert.ok(stat === '' || stat.startsWith('Z'), `the group kill reached the setup's child (ps stat "${stat}")`);
    const last = JSON.parse(fs.readFileSync(path.join(box.dirs.data, '.clodex-setup', 'last.json'), 'utf8'));
    assert.deepStrictEqual({ exit: last.exit, timedOut: last.timedOut }, { exit: 124, timedOut: true });
    assert.ok(fs.existsSync(path.join(box.dirs.data, '.clodex-setup', 'failed')));
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('clodex-hooks.sh: CLODEX_NO_HOOKS=1 drops a previous failed record so status is not stuck degraded', () => {
  const box = hooksSandbox(null);
  try {
    fs.mkdirSync(path.join(box.dirs.data, '.clodex-setup'));
    fs.writeFileSync(path.join(box.dirs.data, '.clodex-setup', 'failed'), '{}\n');
    box.run({ CLODEX_NO_HOOKS: '1' });
    assert.ok(!fs.existsSync(path.join(box.dirs.data, '.clodex-setup', 'failed')));
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});
