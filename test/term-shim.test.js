'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const {
  buildZshShim, buildBashShim, buildTermShim, bashSupport, unsupportedShellReason,
  isZsh, isBash, BASH_MIN, FORWARDED,
} = require('../term-shim');

function fakeFs() {
  const files = new Map();
  const dirs = [];
  return {
    files,
    dirs,
    mkdirSync: (d, o) => { dirs.push({ d, o }); },
    writeFileSync: (f, body, o) => { files.set(f, { body, o }); },
  };
}

test('a zsh shell gets a shim dir and the ZDOTDIR redirect', () => {
  const fs = fakeFs();
  const r = buildZshShim({ dir: '/run/seat/zsh', shell: '/bin/zsh', env: {}, fs });
  // The WHOLE object: `args` is the half a bash-shaped refactor is most likely
  // to drop, and a shim that forgets to say `-l` silently downgrades every zsh
  // terminal to a non-login shell.
  assert.deepStrictEqual(r, {
    env: { ZDOTDIR: '/run/seat/zsh', __CLODEX_REAL_ZDOTDIR: '' },
    args: ['-l'],
  });
});

// A non-zsh shell must degrade to an ORDINARY terminal, not a broken one.
test('a non-zsh shell gets no shim and no env changes', () => {
  const fs = fakeFs();
  assert.strictEqual(buildZshShim({ dir: '/x', shell: '/bin/bash', env: {}, fs }), null);
  assert.strictEqual(fs.files.size, 0, 'nothing was written for a shell we do not shim');
});

test('isZsh matches only a zsh binary', () => {
  assert.ok(isZsh('/bin/zsh'));
  assert.ok(isZsh('/opt/homebrew/bin/zsh'));
  assert.ok(!isZsh('/bin/bash'));
  assert.ok(!isZsh('/usr/local/bin/zshfoo'));
  assert.ok(!isZsh(''));
});

// The startup files zsh reads from ZDOTDIR are not just .zshrc; a shim dir
// holding only .zshrc makes a LOGIN shell skip the operator's .zprofile, which
// silently drops any PATH set there.
test('every zsh startup file is forwarded, not just .zshrc', () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  for (const f of FORWARDED) {
    const rec = fs.files.get(path.join('/s', f));
    assert.ok(rec, `ENTER: ${f} was generated`);
    assert.match(rec.body, new RegExp(`"\\$\\{__CLODEX_REAL_ZDOTDIR:-\\$HOME\\}/${f.replace('.', '\\.')}"`),
      `${f} names the operator's own`);
    assert.match(rec.body, /&& source "/, `${f} sources it`);
  }
  assert.ok(fs.files.get('/s/.zshrc'), 'ENTER: .zshrc was generated');
});

test("the operator's own rc is sourced BEFORE the hooks are added", () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  const body = fs.files.get('/s/.zshrc').body;
  const src = body.indexOf('source "$__clodex_rc"');
  const hook = body.indexOf('__clodex_precmd');
  assert.ok(src > -1 && hook > -1, 'ENTER: both the source and the hooks are present');
  assert.ok(src < hook, 'sourcing first is what lets both their hooks and ours survive');
});

// A plugin manager that re-derives paths from ZDOTDIR would look for the
// operator's plugins inside the generated directory.
test('the real ZDOTDIR is restored before the operator rc is sourced', () => {
  const fs = fakeFs();
  const r = buildZshShim({ dir: '/s', shell: '/bin/zsh', env: { ZDOTDIR: '/home/me/zsh' }, fs });
  assert.strictEqual(r.env.__CLODEX_REAL_ZDOTDIR, '/home/me/zsh');
  const body = fs.files.get('/s/.zshrc').body;
  const restore = body.indexOf('export ZDOTDIR="$__CLODEX_REAL_ZDOTDIR"');
  const src = body.indexOf('source "$__clodex_rc"');
  assert.ok(restore > -1 && src > -1, 'ENTER: both the restore and the source are present');
  assert.ok(restore < src, 'restored first');
});

test('a custom ZDOTDIR is where the forwarded files point, read at runtime', () => {
  const fs = fakeFs();
  const r = buildZshShim({ dir: '/s', shell: '/bin/zsh', env: { ZDOTDIR: '/custom' }, fs });
  assert.strictEqual(r.env.__CLODEX_REAL_ZDOTDIR, '/custom');
  assert.match(fs.files.get('/s/.zprofile').body, /source "\$\{__CLODEX_REAL_ZDOTDIR:-\$HOME\}\/\.zprofile"/);
  assert.ok(!fs.files.get('/s/.zprofile').body.includes('/custom'), 'not baked at generation time');
});

function whichZsh() {
  for (const p of ['/bin/zsh', '/usr/bin/zsh', '/opt/homebrew/bin/zsh', '/usr/local/bin/zsh']) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

for (const [label, line] of [
  ['an unconditional export', (xdg) => `export ZDOTDIR="${xdg}"\n`],
  ['a ${ZDOTDIR:-…} default', (xdg) => `export ZDOTDIR="\${ZDOTDIR:-${xdg}}"\n`],
]) {
test(`a .zshenv that sets ZDOTDIR (XDG layout, ${label}) still gets the hook rc and the operator rc`, { skip: !whichZsh() && 'zsh absent' }, () => {
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const { spawnSync } = require('child_process');
  const zsh = whichZsh();
  const root = mkTmpRoot('zshim-');
  try {
    const home = path.join(root, 'home');
    const xdg = path.join(home, '.config', 'zsh');
    const shimDir = path.join(root, 'shim');
    const marker = path.join(root, 'operator-rc-ran');
    fs.mkdirSync(xdg, { recursive: true });
    fs.writeFileSync(path.join(home, '.zshenv'), line(xdg));
    fs.writeFileSync(path.join(xdg, '.zshrc'), `print -r -- "$ZDOTDIR" > "${marker}"\n`);
    const r = buildZshShim({ dir: shimDir, shell: zsh, env: {} });
    assert.ok(r, 'ENTER: shim built');
    const env = { PATH: process.env.PATH, HOME: home, TERM: 'dumb', ...r.env };
    const out = spawnSync(zsh, ['-l', '-i', '-c', 'typeset -f __clodex_precmd >/dev/null && echo HOOKED || echo NOT_HOOKED'],
      { env, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
    assert.match(out.stdout, /HOOKED/, `stdout: ${out.stdout} stderr: ${out.stderr}`);
    assert.doesNotMatch(out.stdout, /NOT_HOOKED/);
    assert.strictEqual(fs.readFileSync(marker, 'utf8').trim(), xdg, 'operator rc ran with its own ZDOTDIR');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
}

// Measured against a real PTY: `${(q)1}` ESCAPES the line, so `echo hello`
// is reported as `echo\ hello` and every command is subtly wrong.
test('the preexec hook does not quote-escape the command line', () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  const body = fs.files.get('/s/.zshrc').body;
  assert.ok(!body.includes('${(q)1}'), 'zsh q-quoting would corrupt every reported command');
  assert.match(body, /printf '%s' "\$1"/, 'the raw line is passed as one argument');
});

// precmd hooks run in array order. A rc that sets its own (OSC 7 cwd reporting
// is near-universal) would otherwise write its bytes INTO the output attributed
// to the command that just finished — measured against a real PTY.
test('the precmd hook is PREPENDED so nothing can write into the capture first', () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  const body = fs.files.get('/s/.zshrc').body;
  assert.match(body, /precmd_functions=\(__clodex_precmd \$precmd_functions\)/,
    'prepended, not appended');
  assert.ok(!/add-zsh-hook precmd/.test(body), 'add-zsh-hook APPENDS and would lose the race');
});

test('re-sourcing the rc does not stack duplicate precmd hooks', () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  assert.match(fs.files.get('/s/.zshrc').body, /precmd_functions\[\(r\)__clodex_precmd\]/,
    'guarded on already being registered');
});

test('the exit status is captured on the first line of precmd', () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  const body = fs.files.get('/s/.zshrc').body;
  const m = body.match(/__clodex_precmd\(\)\s*\{\s*\n\s*([^\n]+)/);
  assert.ok(m, 'ENTER: the precmd body was found');
  assert.match(m[1], /local s=\$\?/, 'anything before this destroys the status being reported');
});

test('the hooks only run in an interactive shell', () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  assert.match(fs.files.get('/s/.zshrc').body, /\[\[ -o interactive \]\]/);
});

// The shim is a convenience; an unwritable dir must cost the operator a
// reporting feature, never their terminal.
test('a write failure degrades to no shim rather than throwing', () => {
  const fs = fakeFs();
  fs.writeFileSync = () => { throw new Error('EACCES'); };
  assert.strictEqual(buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs }), null);
});

test('the shim dir is created 0700 and its files 0600', () => {
  const fs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  assert.strictEqual(fs.dirs[0].o.mode, 0o700, 'the dir is private');
  for (const [, rec] of fs.files) assert.strictEqual(rec.o.mode, 0o600, 'files are private');
});

// --- bash ----------------------------------------------------------------
//
// Everything below asserts GENERATED BYTES, which is all a fake fs can see. The
// question a fake cannot answer — does a real bash do what these bytes intend —
// is answered in test/term-marks-bash.test.js against a real shell. Both are
// needed: this file catches a wrong string cheaply, that one catches a string
// that is right about bash we imagined.

// bash 5.3, i.e. supported. Injected so no test here needs a real bash on the
// machine; the version GATE is the thing being pinned, and probing for real
// would make these tests pass or fail on what happens to be installed.
const v53 = () => [5, 3];
const bash = (over = {}) => {
  const fs = over.fs || fakeFs();
  const r = buildBashShim({ dir: '/s', shell: '/bin/bash', fs, probeVersion: over.probeVersion || v53 });
  return { fs, r, body: (fs.files.get('/s/bashrc') || {}).body || '' };
};

test('a bash shell gets an rc FILE and a non-login argv', () => {
  const { r } = bash();
  assert.deepStrictEqual(r, { env: {}, args: ['--rcfile', '/s/bashrc', '-i'] });
});

// The two mechanisms are mutually exclusive: with -l, bash reads
// ~/.bash_profile and never opens the file we just generated. Asserted as its
// own absence because the deepStrictEqual above would still pass if someone
// "helpfully" restored -l alongside --rcfile in a later refactor of the shape.
test('the bash argv must NOT contain -l — a login bash ignores --rcfile', () => {
  const { r } = bash();
  assert.ok(r.args.includes('--rcfile'), 'ENTER: this really is the --rcfile mechanism');
  assert.ok(!r.args.includes('-l'), 'a login bash would never read the generated file');
  assert.ok(!r.args.includes('--login'), 'the long spelling is the same mistake');
});

test('isBash matches only a bash binary', () => {
  assert.ok(isBash('/bin/bash'));
  assert.ok(isBash('/opt/homebrew/bin/bash'));
  assert.ok(!isBash('/bin/zsh'));
  assert.ok(!isBash('/usr/local/bin/bashfoo'));
  assert.ok(!isBash(''));
});

test('the dispatcher routes by shell and refuses what it cannot shim', () => {
  const fs = fakeFs();
  const z = buildTermShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  assert.ok(z && z.env.ZDOTDIR === '/s', 'zsh took the ZDOTDIR path');
  const b = buildTermShim({ dir: '/s', shell: '/bin/bash', fs, probeVersion: v53 });
  assert.deepStrictEqual(b.args, ['--rcfile', '/s/bashrc', '-i'], 'bash took the rcfile path');
  assert.strictEqual(buildTermShim({ dir: '/s', shell: '/usr/bin/fish', fs }), null,
    'an unsupported shell degrades to an ordinary terminal');
  assert.strictEqual(buildTermShim({ dir: '/s', shell: '', fs }), null);
});

// PS0 arrived in bash 4.4 and there is no preexec without it. An older bash
// would emit D marks with no C before them, so term-marks never starts
// capturing and an agent's exec waits for an ending that cannot come — silence
// is the one outcome worse than refusing. macOS ships 3.2 as /bin/bash, so this
// is the common case here, not a defensive corner.
test('a bash older than PS0 gets no shim at all', () => {
  const { r, fs } = bash({ probeVersion: () => [3, 2] });
  assert.strictEqual(r, null);
  assert.strictEqual(fs.files.size, 0, 'nothing was written for a shell that cannot use it');
});

test('the version floor is exactly 4.4, checked on both sides', () => {
  assert.deepStrictEqual(BASH_MIN, [4, 4], 'ENTER: the floor under test');
  assert.strictEqual(bashSupport({ shell: '/bin/bash', probeVersion: () => [4, 3] }).ok, false);
  // The positive control. Without it every assertion above is true of a build
  // that refuses every bash there is.
  assert.strictEqual(bashSupport({ shell: '/bin/bash', probeVersion: () => [4, 4] }).ok, true);
  assert.strictEqual(bashSupport({ shell: '/bin/bash', probeVersion: () => [5, 3] }).ok, true);
  assert.strictEqual(bashSupport({ shell: '/bin/bash', probeVersion: () => [3, 2] }).ok, false);
  // A major bump must not read as older than a 4.x minor.
  assert.strictEqual(bashSupport({ shell: '/bin/bash', probeVersion: () => [5, 0] }).ok, true);
});

// A probe that cannot answer is not evidence of support. It reports the version
// as null so the diagnosis can say so, rather than guessing either way.
test('an unreadable bash version degrades to no shim', () => {
  assert.deepStrictEqual(bashSupport({ shell: '/bin/bash', probeVersion: () => null }),
    { ok: false, version: null });
  assert.strictEqual(bash({ probeVersion: () => null }).r, null);
});

// Dropping -l took the login startup away; the generated rc puts it back. Order
// matters: a real login bash reads /etc/profile before anything in $HOME, and
// on Linux that is where the distro PATH comes from.
test('the rc reconstructs login startup, /etc/profile FIRST', () => {
  const { body } = bash();
  const etc = body.indexOf('/etc/profile');
  const home = body.indexOf('$HOME/.bash_profile');
  assert.ok(etc > -1 && home > -1, 'ENTER: both halves of the reconstruction are present');
  assert.ok(etc < home, 'the system profile is read before the user one, as a login shell does');
  // The GUARD, not just the mention. An ordering assertion reads the same
  // whether the source runs or sits behind a condition that never fires, and
  // the string stays put either way — mutation-checked.
  assert.match(body, /if \[\[ -r \/etc\/profile \]\]; then\n\s*source \/etc\/profile\n/,
    'sourced when readable, rather than merely named');
});

// bash stops at the FIRST of these that exists. Sourcing all three would run
// startup the operator's own login shell never runs.
test('the profile loop takes the first that exists and stops', () => {
  const { body } = bash();
  const loop = body.match(/for __clodex_profile in ([^\n]*)/);
  assert.ok(loop, 'ENTER: the profile loop was found');
  assert.match(loop[1], /\.bash_profile.*\.bash_login.*\.profile/, 'in bash\'s documented order');
  assert.match(body, /\n\s*break\n/, 'first-one-that-exists only');
});

// --rcfile REPLACES ~/.bashrc, and a login bash would not have read it either.
// The tab spawned -l before this feature, so profile-only IS the behaviour
// being matched; adding .bashrc would be a behaviour change dressed as a
// convenience. It arrives transitively when their profile sources it.
test('the rc never sources ~/.bashrc directly', () => {
  const { body } = bash();
  assert.ok(!/\$HOME\/\.bashrc/.test(body), 'sourcing it would change what the tab does today');
});

// The whole reason bash looked unshimmable. PS0 is a real preexec — expanded
// once per accepted line — so no trap is needed, and the operator's own DEBUG
// trap survives because we never touch it.
test('no DEBUG trap is installed anywhere in the generated rc', () => {
  const { body } = bash();
  assert.ok(/PS0=/.test(body), 'ENTER: the PS0 preexec is what replaced it');
  assert.ok(!/\bDEBUG\b/.test(body), 'the DEBUG trap fires per simple command and is not used');
  assert.ok(!/\btrap\b/.test(body), 'no trap of any kind — an operator trap must survive untouched');
});

// Measured against a real PTY: `\[ \]` is a READLINE hint, stripped only from
// PS1 because readline has to measure that prompt. bash expands it in PS0 and
// prints literal SOH/STX, which landed at the head of every captured command's
// output. A fake fs cannot see that, so the bytes are pinned here.
test('neither PS0 branch wraps its escape in \\[ \\]', () => {
  const { body } = bash();
  const ps0 = body.split('\n').filter((l) => /^\s*PS0=/.test(l));
  assert.strictEqual(ps0.length, 2, 'ENTER: both the dynamic and static PS0 branches are present');
  for (const line of ps0) {
    assert.ok(!line.includes('\\['), `PS0 must not carry a readline hint: ${line.trim()}`);
  }
});

test('the PS0 branch falls back to a static mark when promptvars is off', () => {
  const { body } = bash();
  // With promptvars off bash does not expand a prompt at all, so a PS0 holding
  // a command substitution is PRINTED — the mangled prompt this feature must
  // never cause. The static form needs no expansion and still frames the
  // command; it just cannot say what the command was.
  assert.match(body, /if shopt -q promptvars; then/, 'ENTER: the branch exists');
  assert.match(body, /PS0='\$\(__clodex_preexec\)'/, 'dynamic form when prompts expand');
  assert.match(body, /PS0='\\e\]133;C;'"\$\{__clodex_k:-\}"'\\a'/, 'static form when they do not');
});

// bash 5.1+ allows an ARRAY here. Assigning a STRING onto an existing array
// replaces element 0 and leaves the rest, so the string form composes with
// both — while the array form silently drops the operator's command on 4.4–5.0,
// where PROMPT_COMMAND is scalar and only [0] is honoured.
test('PROMPT_COMMAND is installed in the STRING form, prepended', () => {
  const { body } = bash();
  assert.match(body, /PROMPT_COMMAND="__clodex_precmd\$\{PROMPT_COMMAND:\+; \$PROMPT_COMMAND\}"/,
    'prepended, and composing with whatever they already had');
  assert.ok(!/PROMPT_COMMAND=\(/.test(body), 'the array form loses their command on bash 4.4-5.0');
});

// Same property the zsh precmd test pins, same reason: anything running before
// this line destroys the status being reported.
test('the bash exit status is captured on the first line of precmd', () => {
  const { body } = bash();
  const m = body.match(/__clodex_precmd\(\)\s*\{\s*\n\s*([^\n]+)/);
  assert.ok(m, 'ENTER: the precmd body was found');
  assert.match(m[1], /local s=\$\?/, 'anything before this destroys the status being reported');
});

// There is no $BASH_COMMAND at PS0 time, so the line comes from `history`, and a
// line that was never added makes a naive read report the PREVIOUS one —
// measured, `echo first` was reported twice.
test('the reported command is guarded on the history number changing', () => {
  const { body } = bash();
  assert.match(body, /__clodex_hist=\$\{h%%\[\[:space:\]\]\*\}/, 'precmd remembers the number');
  assert.match(body, /\$n != "\$__clodex_hist"/,
    'preexec reports the text when the entry is genuinely new');
});

// The number alone is NOT the rule, and treating it as one is what shipped in
// v5.1.x: ubuntu's stock ~/.bashrc sets HISTCONTROL=ignoreboth, so every REPEATED
// command arrived unnamed. Measured in ghcr.io/avirtual/clodex:5.1.1 — a second
// `pwd` reported an empty payload, and clearing HISTCONTROL in that same shell
// reported it correctly.
//
// Under ignoredups/erasedups the entry was suppressed BECAUSE it equals the last
// one, so the last one IS the command and naming it is right. Under ignorespace
// the last entry is some earlier, unrelated command. The two are
// indistinguishable here, so the combined `ignoreboth` must stay silent.
test('an unchanged history number still names the command, except where the last entry may not be it', () => {
  const { body } = bash();
  const m = body.match(/^\s*if \[\[ -n \$n[^\n]*$/m);
  assert.ok(m, 'ENTER: the preexec guard line was found');
  const guard = m[0];
  assert.match(guard, /\$hc != \*:ignorespace:\*/,
    'a space-hidden command must not borrow the previous entry as its name');
  assert.match(guard, /\$hc != \*:ignoreboth:\*/,
    'ignoreboth is ignorespace too, so it cannot be told from a dup');
  assert.ok(!/\$hc != \*:ignoredups:\*/.test(guard),
    'ignoredups is the case this fix EXISTS to name — excluding it would restore the defect');
  // THE SHAPE OF THE GUARD, not just its tokens. `||` -> `&&` restores the
  // original defect exactly, and the grouping parens are what keep the
  // suppression tests subordinate to the number test — without them the
  // exclusions apply to a genuinely NEW entry too and every space-free command
  // on an ignorespace shell goes unnamed. Neither mutant changes a token, so
  // both slip past the assertions above; the real-bash tests that would catch
  // them SKIP on a stock macOS box (bash 3.2), which is most of this team's
  // machines.
  assert.match(guard, /\$n != "\$__clodex_hist" \|\| \(/,
    'the suppression exclusions are an ALTERNATIVE to a new number, and are grouped');
});

// HISTIGNORE IS NOT A HISTCONTROL TOKEN — it is a third, independent reason bash
// declines to add a line, and `hc` cannot see it. Measured on bash 5.3 with
// HISTCONTROL unset: `HISTIGNORE='ls*'` took the history number 2 -> 3 across
// `pwd`, a skipped `ls -la`, and `echo hi`.
//
// It must fall back to unnamed for a reason the other two do not share: its
// patterns match the command's TEXT, which is precisely what is unavailable at
// PS0, so there is no way to ask whether THIS command was the skipped one. A
// borrowed name here is worse than silence — foreignRecord compares the reported
// text, so the agent is told its command may never have run while the firehose
// publishes its output under the previous command's name.
test('any HISTIGNORE at all falls back to an unnamed command', () => {
  const { body } = bash();
  const m = body.match(/^\s*if \[\[ -n \$n[^\n]*$/m);
  assert.ok(m, 'ENTER: the preexec guard line was found');
  assert.match(m[0], /-z \$\{HISTIGNORE:-\}/,
    'its patterns match text we do not have, so no HISTIGNORE shell can be named safely');
});

// Not conservatism: ignorespace and `set +o history` are how an operator hides a
// command carrying a secret, so a stale label on THAT output is the one wrong
// answer worth paying an unnamed command to avoid. Measured against a real bash
// in the 5.1.1 image: with this clause deleted, an unrelated `date` sitting in
// ~/.bash_history was reported as the command for two different `echo`s.
test('a shell with history switched off names nothing at all', () => {
  const { body } = bash();
  assert.match(body, /\[\[ -n \$n && -o history \]\]/,
    'without this the last entry in the history FILE is reported as every command');
});

// The token match is anchored on both sides. HISTCONTROL is colon-separated and
// a bare substring test would read `ignoredups` as containing... nothing, but
// would read a hypothetical `noignorespace` as ignorespace and go silent on a
// shell that had no such setting.
test('the HISTCONTROL tokens are matched colon-delimited, not as substrings', () => {
  const { body } = bash();
  assert.match(body, /hc=":\$\{HISTCONTROL:-\}:"/,
    'the wrapping colons are what make the first and last tokens matchable');
});

// An operator profile running `set -u` makes a bare expansion of an unset
// variable FATAL, and both of these are unset by default. Inside the function
// that aborts __clodex_preexec before its printf, so no C mark is emitted at all
// and every exec ends timeout -> lost — the feature fails silently rather than
// refusing. PS0's own expansion is on the same footing: the assignment runs at
// rc time, where an abort takes the PROMPT_COMMAND prepend down with it.
test('every expansion in the hook survives an operator set -u', () => {
  const { body } = bash();
  assert.ok(!/\$\{HISTCONTROL\}/.test(body), 'HISTCONTROL is unset on plenty of shells');
  assert.ok(!/\$\{HISTIGNORE\}/.test(body), 'and so is HISTIGNORE');
  const ps0 = body.match(/^\s*PS0=.*$/gm) || [];
  assert.strictEqual(ps0.length, 2, 'ENTER: both PS0 branches were found');
  for (const line of ps0) {
    assert.match(line, /"\\?\$\{PS0:-\}"/, `PS0 is unset by default: ${line}`);
  }
});

test('the bash hooks only run in an interactive shell, and only once', () => {
  const { body } = bash();
  assert.match(body, /\$- == \*i\*/, 'non-interactive bash gets nothing');
  assert.match(body, /-z \$\{__clodex_installed:-\}/,
    're-sourcing the rc must not stack duplicate marks per prompt');
});

// The command rides base64 so its contents cannot end the mark's own framing,
// and it is passed as ONE quoted argument so nothing splits or globs it.
test('the command line is base64d and never re-expanded', () => {
  const { body } = bash();
  assert.match(body, /builtin printf '%s' "\$line" \| base64/, 'one quoted argument, then base64');
  assert.match(body, /tr -d '\\n'/, 'a wrapped base64 would break the mark');
});

test('a bash write failure degrades to no shim rather than throwing', () => {
  const fs = fakeFs();
  fs.writeFileSync = () => { throw new Error('EACCES'); };
  assert.strictEqual(buildBashShim({ dir: '/s', shell: '/bin/bash', fs, probeVersion: v53 }), null);
});

test('the bash rc is written 0600 into a 0700 dir', () => {
  const { fs } = bash();
  assert.strictEqual(fs.dirs[0].o.mode, 0o700, 'the dir is private');
  assert.strictEqual(fs.files.get('/s/bashrc').o.mode, 0o600, 'the rc is private');
});

// --- the operator-facing diagnosis ---------------------------------------
//
// This is what an agent's refusal message quotes when a command cannot be
// reported on, and it is one of the few places the product speaks to the
// operator about their own machine. It lives beside the builder because the
// supported set and the version floor are the SAME facts the builder enforces:
// a second copy is how a shell we do support starts being told it does not.

test('a supported shell has no complaint to make', () => {
  assert.strictEqual(unsupportedShellReason({ shell: '/bin/zsh' }), null);
  assert.strictEqual(
    unsupportedShellReason({ shell: '/bin/bash', probeVersion: v53 }), null,
    'a new enough bash is supported, so the refusal must look elsewhere for a cause',
  );
});

// The message an operator on stock macOS gets. It must name a version and a
// fix, because "unsupported shell" would send them to install zsh when a newer
// bash — possibly already installed — is what they need.
test('a too-old bash is told its version and the floor', () => {
  const msg = unsupportedShellReason({ shell: '/bin/bash', probeVersion: () => [3, 2] });
  assert.ok(msg, 'ENTER: an old bash really is refused');
  assert.match(msg, /bash 3\.2/, 'the version they HAVE');
  assert.match(msg, /4\.4/, 'the version they need');
  assert.ok(!/only zsh/.test(msg), 'bash is supported now — this message must not say otherwise');
});

// Measured against a real operator's reading of the version-only wording: "i
// cant understand why we are so dependent on the latest and greatest bash".
// Two numbers with no dates read as a bleeding-edge demand, and the truth is
// the reverse — the floor is a decade old and macOS is the frozen one, so the
// newest Mac fails identically to a five-year-old one. Without the years the
// message accuses the operator's machine of being behind.
test('the floor is dated, so it cannot read as a bleeding-edge demand', () => {
  const msg = unsupportedShellReason({ shell: '/bin/bash', probeVersion: () => [3, 2] });
  assert.ok(msg, 'ENTER: an old bash really is refused');
  assert.match(msg, /2016/, 'the year the required bash shipped — a decade-old floor, not a new one');
  assert.match(msg, /2007/, 'the year macOS froze — the stall is Apple\'s, not the operator\'s');
  assert.match(msg, /nothing needs updating/i,
    'the operator must not go looking for an update that does not exist');
});

// zsh is on every Mac since Catalina and fixes this with no install at all.
// The pre-t231 text pointed only at Homebrew, so an operator with an unused
// zsh 5.9 was sent to download a package they did not need.
test('the zero-install fix is named, and named before the one that downloads', () => {
  const msg = unsupportedShellReason({ shell: '/bin/bash', probeVersion: () => [3, 2] });
  assert.ok(msg, 'ENTER: an old bash really is refused');
  // LOAD-BEARING, not a duplicate of the ordering check below: indexOf returns
  // -1 for an absent needle, so a string that named Homebrew and dropped zsh
  // entirely would satisfy `-1 < 12` and pass vacuously.
  assert.match(msg, /zsh/, 'zsh is offered at all — it was missing entirely before t231');
  assert.ok(msg.indexOf('zsh') < msg.indexOf('Homebrew'),
    'zsh needs no install, so it must come first — behind Homebrew it reads as the fallback');
});

// The advice above is only actionable with the restart: SHELL is read from the
// app process, so chsh + a new tab reproduces this same refusal. A message that
// sent the operator to reopen the tab would be a second wrong instruction.
test('the zsh advice says restart Clodex, since a new tab would not pick up $SHELL', () => {
  const msg = unsupportedShellReason({ shell: '/bin/bash', probeVersion: () => [3, 2] });
  assert.ok(msg, 'ENTER: an old bash really is refused');
  assert.match(msg, /restart Clodex/, 'the step without which changing $SHELL appears to do nothing');
  assert.ok(!/reopen the (terminal )?tab/.test(msg),
    'reopening the tab does NOT re-read $SHELL — advising it sends the operator down a dead end');
});

test('a bash whose version cannot be read says so rather than guessing', () => {
  const msg = unsupportedShellReason({ shell: '/bin/bash', probeVersion: () => null });
  assert.match(msg, /could not be read/);
});

test('an unshimmable shell is named, and told which shells do work', () => {
  const msg = unsupportedShellReason({ shell: '/usr/bin/fish' });
  assert.match(msg, /fish/, 'the shell they are actually running');
  assert.match(msg, /zsh and bash/, 'both supported shells, not just zsh');
});

// The reason above only reaches an operator if engine.js asks for it, and that
// call site is not reachable from a test: engine requires node-pty directly
// rather than through a seam, so there is no way to stand up a shell whose
// refusal would quote the message. Pinned at the SOURCE instead — a weaker
// statement than a behavioural test, and here because the alternative measured
// nothing at all (a mutant that made engine stop consulting it survived a green
// suite).
test('engine asks term-shim for the shell reason rather than deciding itself', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  assert.match(src, /function termShimDiagnosis\(\)/, 'ENTER: the diagnosis still lives in engine');
  assert.match(src, /unsupportedShellReason\(\{ shell: process\.env\.SHELL \}\)/,
    'the supported set and the bash floor are term-shim\'s facts, not a second copy');
  // The positive control for the pin: the facts must NOT have been copied back.
  assert.ok(!/only zsh/.test(src), 'a stale claim about zsh would mean the copy came back');
});

// The standing rule this whole file is shaped by. A generated file lives under
// Clodex's own dir; nothing under the operator's home is ever written.
test('nothing outside the shim dir is written, for either shell', () => {
  const fs = fakeFs();
  buildTermShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs });
  buildTermShim({ dir: '/s', shell: '/bin/bash', fs, probeVersion: v53 });
  assert.ok(fs.files.size > 0, 'ENTER: files really were generated');
  for (const [p] of fs.files) {
    assert.ok(p.startsWith('/s/'), `wrote outside the shim dir: ${p}`);
  }
});

const {
  REMOTE_INSTALL_LINE, REMOTE_MARK_TAG, REMOTE_HELLO_B64, REMOTE_LINE_MAX, ZSH_BODY, BASH_BODY,
} = require('../term-shim');
const { execFileSync } = require('child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { bashVersion, olderThan44 } = require('./lib/shell-version');

const { vetTermCommand } = require('../drawer-avail');
const TK = '0123456789abcdef';
const KEYED = require('../term-shim').remoteInstallLineFor(TK);
const FT = `${REMOTE_MARK_TAG};k=${TK}`;

test('the install line is ONE line and carries no byte vetCommand would reject', () => {
  assert.ok(!/[\r\n]/.test(REMOTE_INSTALL_LINE), 'no newline: it is typed as one line');
  assert.strictEqual(vetTermCommand(REMOTE_INSTALL_LINE).ok, true,
    'the shipping vetter, not a hand copy of its character class, judges the bytes');
});

test('the install line fits the terminal line the far tty will accept', () => {
  const typed = Buffer.byteLength(' ' + KEYED);
  assert.ok(typed <= REMOTE_LINE_MAX,
    `the line plus its sacrificial space is ${typed} bytes, over the ${REMOTE_LINE_MAX} a canonical-mode tty accepts`);
});

test('every mark the install line emits carries the nest tag', () => {
  const marks = REMOTE_INSTALL_LINE.match(/\\033\]133;.*?\\007|\\e\]133;.*?\\a/g) || [];
  assert.ok(marks.length >= 2, `ENTER: the line emits marks (found ${marks.length})`);
  for (const m of marks) {
    assert.ok(m.includes(REMOTE_MARK_TAG), `untagged mark would be read as the OUTER shell's: ${m}`);
  }
});

test('printf formats use octal escapes, never bash-only \\e and \\a', () => {
  const withoutPs0 = REMOTE_INSTALL_LINE.replace(/PS0="[^"]*"/g, '');
  assert.ok(!/\\e/.test(withoutPs0), 'dash prints \\e literally');
  assert.ok(!/\\a/.test(withoutPs0), 'dash prints \\a literally');
  assert.match(REMOTE_INSTALL_LINE, /\\033/, 'octal ESC');
  assert.match(REMOTE_INSTALL_LINE, /\\007/, 'octal BEL');
});

test('no history-expandable ! outside single quotes', () => {
  const outside = REMOTE_INSTALL_LINE.replace(/'[^']*'/g, '');
  assert.ok(!outside.includes('!'),
    'interactive bash and zsh history-expand ! even inside double quotes');
});

test('the shell-specific bodies are inside single-quoted evals a POSIX sh never parses', () => {
  for (const [name, body] of [['zsh', ZSH_BODY], ['bash', BASH_BODY]]) {
    assert.ok(!body.includes("'"), `${name} body carries no single quote, so eval '...' can hold it`);
    assert.ok(REMOTE_INSTALL_LINE.includes(`eval '${body}'`), `${name} body is reached through eval`);
  }
  assert.match(BASH_BODY, /preexec_functions|PS0|PROMPT_COMMAND/, 'ENTER: the bash body is the shell-specific part');
  assert.match(ZSH_BODY, /preexec_functions\+=/, 'a bare array assignment is a dash parse error at the top level');
});

test('a second install is a no-op: each body is guarded', () => {
  for (const [name, body] of [['zsh', ZSH_BODY], ['bash', BASH_BODY]]) {
    assert.match(body, /if \[ -z "\$\{_cxo:-\}" \]/, `${name} body is idempotent`);
    assert.match(body, /_cxo=1/, `${name} body arms the guard`);
  }
});

test('the exit code is the answer: 2 when neither branch matched, 3 for an old bash', () => {
  assert.match(REMOTE_INSTALL_LINE, /_cxr=2;/, 'the default is unsupported');
  assert.match(BASH_BODY, /else _cxr=3; fi$/, 'a bash below the floor answers 3');
  assert.match(REMOTE_INSTALL_LINE, /_cxp D "\$_cxr"$/, 'the line ends by reporting that code');
});

test('the bash floor in the install line is read from BASH_MIN, not hand-copied', () => {
  const floor = BASH_MIN[0] * 100 + BASH_MIN[1];
  assert.match(BASH_BODY, new RegExp(`>=${floor}\\)`),
    'two copies of the floor is how a supported shell starts being told it is unsupported');
});

test('the hello payload is the base64 the far C mark carries', () => {
  assert.strictEqual(Buffer.from(REMOTE_HELLO_B64, 'base64').toString('utf8'), 'clodex marks');
  assert.ok(REMOTE_INSTALL_LINE.includes(`_cxp C ${REMOTE_HELLO_B64};`), 'the line opens with its own tagged C');
});

const SHELLS = [
  ['bash', ['/opt/homebrew/bin/bash', '/usr/local/bin/bash']],
  ['zsh', ['/bin/zsh', '/usr/bin/zsh']],
  ['dash', ['/bin/dash', '/usr/bin/dash']],
  ['sh', ['/bin/sh']],
];

function findShell(candidates) {
  for (const p of candidates) {
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}

for (const [name, candidates] of SHELLS) {
  const bin = findShell(candidates);
  test(`${name} parses the whole install line`, { skip: bin ? false : `no ${name} on this machine` }, () => {
    const root = mkTmpRoot('clodex-install-line-');
    const file = path.join(root, 'line.sh');
    fs.writeFileSync(file, KEYED);
    execFileSync(bin, ['-n', file], { timeout: 10000, killSignal: 'SIGKILL' });
  });
}

const BIN_BASH = bashVersion('/bin/bash');
const POSIX_ANSWERS = [
  ['dash', ['/bin/dash', '/usr/bin/dash'], '2', false],
  ['ksh', ['/bin/ksh', '/usr/bin/ksh'], '2', false],
  ['bash32', ['/bin/bash'], '3',
    olderThan44(BIN_BASH) ? false : `/bin/bash here is ${BIN_BASH ? `bash ${BIN_BASH.join('.')}` : 'not bash'}, not a bash older than 4.4`],
];

for (const [name, candidates, want, shellSkip] of POSIX_ANSWERS) {
  const bin = findShell(candidates);
  test(`a far ${name} answers D;${want};${REMOTE_MARK_TAG} and installs no hooks`, { skip: bin ? shellSkip : `no ${name} on this machine` }, () => {
    const out = execFileSync(bin, ['-c', KEYED], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
    const marks = [...out.matchAll(/\x1b\]133;([^\x07]*)\x07/g)].map((m) => m[1]);
    assert.deepStrictEqual(marks, [
      `C;${REMOTE_HELLO_B64};${FT}`,
      `D;${want};${FT}`,
    ]);
  });
}

let ptyMod = null;
try { ptyMod = require('node-pty'); } catch {}

const { reapPty } = require('./lib/pty-reap');

function runInShell(bin, args, lines, ms = 9000) {
  return new Promise((resolve) => {
    const proc = ptyMod.spawn(bin, args, {
      name: 'xterm-256color',
      cols: 200,
      rows: 24,
      env: { ...process.env, PS1: 'cx> ', HISTFILE: path.join(mkTmpRoot('clodex-far-hist-'), 'h') },
    });
    let raw = '';
    proc.onData((d) => { raw += d; });
    const marks = () => [...raw.matchAll(/\x1b\]133;([^\x07]*)\x07/g)].map((m) => m[1]);
    let i = 0;
    let fallback = null;
    const step = () => {
      if (i < lines.length) {
        proc.write(lines[i] + '\r');
        i += 1;
        setTimeout(step, 900);
        return;
      }
      setTimeout(async () => {
        clearTimeout(fallback);
        const out = marks();
        try { await reapPty(proc); } catch {}
        resolve({ marks: out, raw });
      }, 900);
    };
    setTimeout(step, 900);
    fallback = setTimeout(async () => { try { await reapPty(proc); } catch {} resolve({ marks: marks(), raw }); }, ms);
  });
}

const FAR_BASH = findShell(['/opt/homebrew/bin/bash', '/usr/local/bin/bash']);
const FAR_ZSH = findShell(['/bin/zsh', '/usr/bin/zsh']);
const FAR_DASH = findShell(['/bin/dash', '/usr/bin/dash']);

const realOpts = (bin, why) => ({ skip: !ptyMod ? 'node-pty unavailable' : bin ? false : why, timeout: 60000 });

test('a real far bash installs the hooks: the next command reports a tagged C and D;0',
  realOpts(FAR_BASH, 'no bash 4.4+ on this machine'), async () => {
    const { marks, raw } = await runInShell(FAR_BASH, ['--norc', '--noprofile', '-i'],
      [' ' + KEYED, 'true']);
    assert.ok(marks.includes(`D;0;${FT}`),
      `the install answered 0 (supported)\n--- marks ---\n${marks.join('\n')}\n--- raw ---\n${raw}`);
    assert.ok(marks.includes(`A;;${FT}`), 'the far precmd emits a tagged A — the success signal');
    const cIdx = marks.findIndex((m) => m === `C;${Buffer.from('true').toString('base64')};${FT}`);
    assert.ok(cIdx !== -1, `the far preexec named the command it ran\n--- marks ---\n${marks.join('\n')}`);
    assert.strictEqual(marks[cIdx + 1], `D;0;${FT}`, '`true` reported exit 0, tagged');
  });

test('a real far zsh installs the hooks: the next command reports a tagged C and D;0',
  realOpts(FAR_ZSH, 'no zsh on this machine'), async () => {
    const { marks, raw } = await runInShell(FAR_ZSH, ['-f', '-i'],
      [' ' + KEYED, 'true']);
    assert.ok(marks.includes(`D;0;${FT}`),
      `the install answered 0 (supported)\n--- marks ---\n${marks.join('\n')}\n--- raw ---\n${raw}`);
    const cIdx = marks.findIndex((m) => m === `C;${Buffer.from('true').toString('base64')};${FT}`);
    assert.ok(cIdx !== -1, `the far preexec named the command it ran\n--- marks ---\n${marks.join('\n')}`);
    assert.strictEqual(marks[cIdx + 1], `D;0;${FT}`, '`true` reported exit 0, tagged');
  });

test('a real far dash answers D;2 and installs nothing',
  realOpts(FAR_DASH, 'no dash on this machine'), async () => {
    const { marks, raw } = await runInShell(FAR_DASH, ['-i'], [' ' + KEYED, 'true']);
    assert.deepStrictEqual(marks, [
      `C;${REMOTE_HELLO_B64};${FT}`,
      `D;2;${FT}`,
    ], `a POSIX sh reaches the final printf and says "unsupported"\n--- raw ---\n${raw}`);
  });

test('installing twice then running one command emits exactly ONE tagged C for it',
  realOpts(FAR_BASH, 'no bash 4.4+ on this machine'), async () => {
    const { marks, raw } = await runInShell(FAR_BASH, ['--norc', '--noprofile', '-i'],
      [' ' + KEYED, ' ' + KEYED, 'true']);
    const want = `C;${Buffer.from('true').toString('base64')};${FT}`;
    const n = marks.filter((m) => m === want).length;
    assert.strictEqual(n, 1,
      `a re-install stacked the hooks and double-marked the command\n--- marks ---\n${marks.join('\n')}\n--- raw ---\n${raw}`);
  });

test('a re-installed zsh also emits exactly ONE tagged C: preexec_functions+= is the stacking risk',
  realOpts(FAR_ZSH, 'no zsh on this machine'), async () => {
    const { marks, raw } = await runInShell(FAR_ZSH, ['-f', '-i'],
      [' ' + KEYED, ' ' + KEYED, 'true']);
    const want = `C;${Buffer.from('true').toString('base64')};${FT}`;
    const n = marks.filter((m) => m === want).length;
    assert.strictEqual(n, 1,
      `a re-install stacked the hooks and double-marked the command\n--- marks ---\n${marks.join('\n')}\n--- raw ---\n${raw}`);
  });

test('nonce: the operator\'s zsh startup files never see the nonce env, and the hooks still carry it', { skip: !whichZsh() && 'zsh absent' }, () => {
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const { spawnSync } = require('child_process');
  const { MARK_NONCE_ENV } = require('../term-shim');
  const zsh = whichZsh();
  const root = mkTmpRoot('zshim-nonce-');
  try {
    const home = path.join(root, 'home');
    const seen = path.join(root, 'seen');
    fs.mkdirSync(home, { recursive: true });
    for (const f of ['.zshenv', '.zprofile', '.zshrc']) {
      fs.writeFileSync(path.join(home, f), `print -r -- "${f}=\${${MARK_NONCE_ENV}-unset}" >> "${seen}"\n`);
    }
    const r = buildZshShim({ dir: path.join(root, 'shim'), shell: zsh, env: {} });
    assert.ok(r, 'ENTER: shim built');
    const env = { PATH: process.env.PATH, HOME: home, TERM: 'dumb', ...r.env, [MARK_NONCE_ENV]: 'feedface' };
    const out = spawnSync(zsh, ['-l', '-i', '-c', 'print -r -- "K=$__clodex_k"'], { env, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
    assert.match(out.stdout, /K=;k=feedface/, `stdout: ${out.stdout} stderr: ${out.stderr}`);
    assert.deepStrictEqual(fs.readFileSync(seen, 'utf8').trim().split('\n'),
      ['.zshenv=unset', '.zprofile=unset', '.zshrc=unset']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('nonce: the operator\'s bash profile never sees the nonce env, and the hooks still carry it', { skip: !bashSupport({ shell: 'bash' }).ok && 'bash 4.4+ absent' }, () => {
  const { mkTmpRoot } = require('./lib/tmp-roots');
  const { spawnSync } = require('child_process');
  const { MARK_NONCE_ENV } = require('../term-shim');
  const root = mkTmpRoot('bshim-nonce-');
  try {
    const home = path.join(root, 'home');
    const seen = path.join(root, 'seen');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, '.bash_profile'), `echo "profile=\${${MARK_NONCE_ENV}-unset}" >> "${seen}"\n`);
    const r = buildBashShim({ dir: path.join(root, 'shim'), shell: 'bash' });
    assert.ok(r, 'ENTER: shim built');
    const env = { PATH: process.env.PATH, HOME: home, TERM: 'dumb', [MARK_NONCE_ENV]: 'feedface' };
    const out = spawnSync('bash', [...r.args, '-c', 'echo "K=$__clodex_k"'], { env, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
    assert.match(out.stdout, /K=;k=feedface/, `stdout: ${out.stdout} stderr: ${out.stderr}`);
    assert.strictEqual(fs.readFileSync(seen, 'utf8').trim(), 'profile=unset');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('nonce: every local mark in both rcs carries the nonce read from MARK_NONCE_ENV', () => {
  const { MARK_NONCE_ENV, zshrcBody: zrc, bashrcBody: brc } = require('../term-shim');
  assert.strictEqual(MARK_NONCE_ENV, '__CLODEX_MARK_NONCE');
  const ffs = fakeFs();
  buildZshShim({ dir: '/s', shell: '/bin/zsh', env: {}, fs: ffs });
  for (const [name, first] of [['zsh', ffs.files.get('/s/.zshenv').body], ['bash', brc()]]) {
    const adopt = first.indexOf(`__clodex_k=";k=$${MARK_NONCE_ENV}"`);
    const unset = first.indexOf(`unset ${MARK_NONCE_ENV}`);
    assert.ok(adopt > 0, `${name} reads the nonce from the env`);
    assert.ok(unset > adopt, `${name} keeps it out of child environments`);
    assert.ok(unset < first.indexOf('source '), `${name} unsets it before any operator file is sourced`);
  }
  for (const [name, rc] of [['zsh', zrc()], ['bash', brc()]]) {
    const marks = rc.split('\n').filter((l) => /133;[ACD]/.test(l));
    assert.ok(marks.length >= 3, `ENTER: ${name} has its three marks (${marks.length})`);
    for (const letter of ['A', 'C', 'D']) {
      assert.ok(marks.some((l) => l.includes(`133;${letter}`)), `ENTER: ${name} emits ${letter}`);
    }
    for (const l of marks) assert.ok(l.includes('${__clodex_k:-}'), `${name} mark without the nonce: ${l}`);
  }
});

test('nonce: the far line sets its own nonce, and every far mark reads it', () => {
  const { remoteInstallLineFor, mintMarkNonce } = require('../term-shim');
  const k = mintMarkNonce();
  assert.match(k, /^[0-9a-f]{16}$/);
  const line = remoteInstallLineFor(k);
  assert.ok(line.startsWith(`_cxk=${k}; `));
  assert.ok(Buffer.byteLength(' ' + line) <= REMOTE_LINE_MAX, 'the keyed line still fits the far tty');
  assert.strictEqual(vetTermCommand(line).ok, true);
  const marks = line.match(/\\033\]133;.*?\\007|\\e\]133;.*?\\a/g) || [];
  assert.ok(marks.length >= 2, `ENTER: the line emits marks (${marks.length})`);
  for (const m of marks) assert.ok(m.includes(`${REMOTE_MARK_TAG};k=$_cxk`), `far mark without the far nonce: ${m}`);
  assert.throws(() => remoteInstallLineFor('x; rm -rf ~'), /hex/);
});
