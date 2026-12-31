// Pins for scripts/release.sh, which has no other test coverage. Everything
// here runs exactly once per release, mid-flight — the changelog extraction
// between the version bump and the push, the preflight before either. A bug in
// them is discovered at the worst possible moment, so they are pinned here by
// running the same expressions the script runs.
//
// These tests shell out to the SAME expressions rather than reimplementing
// them in JS: a reimplementation would pass while the script broke.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { mkTmpRoot } = require('./lib/tmp-roots');
const { aheadTests, spawnText } = require('./lib/run-ahead');
const { testMergeHold } = require('./lib/merge-hold-fixture');
const { makePlan } = require('../scripts/sandbox-verify/plan');
const { validRecord, checkRecord } = require('../scripts/sandbox-verify/record');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'release.sh');
const ahead = aheadTests(4);

// Pulled out of release.sh by anchor, so a change to the script that does not
// update these tests fails HERE rather than during a release.
function expressionFromScript(re, label) {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const m = src.match(re);
  assert.ok(m, `${label} not found in release.sh — the script was restructured and this test is no `
    + 'longer pinning the code that actually runs');
  return m[1];
}

const BODY_AWK = expressionFromScript(
  /CHANGELOG_BODY="\$\(awk '([^']+)'/, 'the Unreleased body extraction');
const SUBTITLE_SED = expressionFromScript(
  /SUBTITLE="\$\(grep -m1 -E '\^## \+\\\[\?Unreleased\\\]\?' "\$CHANGELOG" \| sed -E '([^']+)'/,
  'the subtitle extraction');

const sh = (cmd) => execFileSync('bash', ['-c', cmd], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' });

function withChangelog(text, fn) {
  const dir = mkTmpRoot('clodex-changelog-');
  const file = path.join(dir, 'CHANGELOG.md');
  fs.writeFileSync(file, text);
  try { return fn(file); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const extractBody = (file) => sh(`awk '${BODY_AWK}' ${JSON.stringify(file)}`);
const extractSubtitle = (file) =>
  sh(`grep -m1 -E '^## +\\[?Unreleased\\]?' ${JSON.stringify(file)} | sed -E '${SUBTITLE_SED}' || true`).trim();

test('changelog: the Unreleased body is extracted, and stops at the next release', () => {
  const body = withChangelog([
    '# Changelog', '', '## Unreleased — A theme', '', '### Added', '- thing one', '',
    '## 4.11.0 — 2026-07-01 — Older', '- must NOT appear', '',
  ].join('\n'), extractBody);
  assert.ok(body.includes('- thing one'), 'the pending entry must reach the release notes');
  assert.ok(!body.includes('must NOT appear'),
    'a previous release leaking into the notes would republish shipped changes as new');
});

test('changelog: the subtitle rides the heading, with or without one', () => {
  assert.strictEqual(withChangelog('## Unreleased — A theme\n- x\n', extractSubtitle), 'A theme');
  // A bare heading must yield EMPTY, not the heading text — the script tests
  // this value for emptiness to decide whether to append a subtitle at all.
  assert.strictEqual(withChangelog('## Unreleased\n- x\n', extractSubtitle), '');
});

// The fallback is what keeps the changelog from being able to BLOCK a release.
test('changelog: an empty or absent Unreleased extracts nothing', () => {
  const emptied = (t) => withChangelog(t, extractBody).replace(/\s/g, '');
  assert.strictEqual(emptied('# Changelog\n\n## Unreleased\n\n## 4.11.0 — old\n- x\n'), '',
    'an empty section must fall back to commit subjects, never ship a blank release note');
  assert.strictEqual(emptied('# Changelog\n\n## 4.11.0 — old\n- x\n'), '',
    'a changelog with no Unreleased section at all must fall back too');
});

test('changelog: stamping renames Unreleased and opens a fresh empty one', () => {
  const stampAwk = expressionFromScript(/awk -v stamp="\$STAMP" '([\s\S]+?)' "\$CHANGELOG"/, 'the stamp rewrite');
  const out = withChangelog('# Changelog\n\n## Unreleased — A theme\n\n- thing one\n\n## 4.11.0 — old\n- x\n',
    (file) => sh(`awk -v stamp='## 4.12.0 — 2026-08-03 — A theme' '${stampAwk}' ${JSON.stringify(file)}`));
  assert.match(out, /## Unreleased\n\n## 4\.12\.0 — 2026-08-03 — A theme/,
    'the stamped version must sit BELOW a fresh empty Unreleased, or the next cycle has nowhere to write');
  assert.ok(out.includes('- thing one'), 'the entries stay with the version they shipped in');
  assert.strictEqual((out.match(/^## Unreleased/gm) || []).length, 1,
    'exactly one Unreleased section must survive — two would split where entries land');
  assert.ok(out.includes('## 4.11.0 — old'), 'older releases are untouched');
});

// The file the release actually reads. A structural break here means the next
// release silently publishes commit subjects instead of the written notes.
test('changelog: the real CHANGELOG.md parses with the shipped expressions', () => {
  const file = path.join(ROOT, 'CHANGELOG.md');
  assert.ok(fs.existsSync(file), 'CHANGELOG.md must exist — release.sh reads it by name');
  const src = fs.readFileSync(file, 'utf-8');
  assert.strictEqual((src.match(/^## +\[?Unreleased\]?/gm) || []).length, 1,
    'exactly one Unreleased heading, or the extraction takes the wrong one');
});

test('changelog: the shipped expressions pull the real Unreleased subtitle as the heading carries it, and a body with no release heading', () => {
  const file = path.join(ROOT, 'CHANGELOG.md');
  const heading = fs.readFileSync(file, 'utf-8').match(/^## +\[?Unreleased\]?(.*)$/m);
  assert.ok(heading, 'ENTER: the Unreleased heading is present — the count test above covers how many');
  const written = heading[1].replace(/^[\s—:-]+/, '').trim();
  assert.strictEqual(extractSubtitle(file), written,
    'the sed must read the subtitle the heading actually carries; a release empties it, so "" is the shipped answer');
  const body = extractBody(file);
  assert.deepStrictEqual(body.match(/^## /gm), null, 'the body runs into a release heading');
});

// The preflight sync check. It rejected a release that was 37 commits AHEAD of
// origin and 0 behind — a pure fast-forward the script pushes itself a few
// steps later. Equality here blocks releasing any unpushed work, which is the
// normal case, so the direction of this comparison is the whole point.
test('release preflight: rejects BEHIND, permits AHEAD', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  assert.match(src, /BEHIND="\$\(git rev-list --count HEAD\.\.@\{u\}\)"/,
    'the sync check must count commits we are MISSING, not compare revisions for equality — '
    + 'equality also fails on AHEAD, which blocks every release carrying unpushed commits');
  assert.ok(!/\[ "\$\(git rev-parse HEAD\)" = "\$\(git rev-parse @\{u\}\)" \]/.test(src),
    'the old equality check is back: it cannot tell "ahead" (fine) from "behind" (unsafe)');
});

// Quiet mode. A release run through clodex-monitor injected every printed
// line as a separate message — each one an API round trip — so the script gained
// a mode that keeps milestones on stdout and routes the verbose middle to a log.
// These pin the SHAPE of that routing, since the script itself runs only at ship
// time: the prologue is extracted and exercised, so a helper that stops honouring
// the flag reds here rather than during a release.
const PROLOGUE = (() => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const m = src.match(/^# --- args -+\n([\s\S]*?\nif \[ -n "\$LOG" \]; then say [^\n]*\n)/m);
  assert.ok(m, 'the arg/logging prologue was not found in release.sh — quiet mode was restructured '
    + 'and these tests are no longer pinning the code that actually runs');
  return m[1];
})();

// Runs the real prologue, then whatever probe lines the caller adds, and reports
// what reached stdout versus what reached the log.
function withPrologue(argv, probe, env = {}) {
  const dir = mkTmpRoot('clodex-release-log-');
  const log = path.join(dir, 'verbose.log');
  try {
    const stdout = execFileSync('bash', ['-c', `set -euo pipefail\n${PROLOGUE}\n${probe}`, '--', ...argv],
      { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8', env: { ...process.env, CI: '', RELEASE_LOG: log, ...env } });
    return { stdout, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : null };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const PROBE = [
  'say "RELEASE-URL"',
  'note "PREVIOUS-TAG"',
  'step "BUILDING"',
  'run echo "BUILD-OUTPUT"',
  'echo "parsed: bump=$BUMP notes=$NOTES_FILE quiet=$QUIET"',
].join('\n');

test('release --quiet: milestones on stdout, verbose middle in the log', () => {
  const { stdout, log } = withPrologue(['--quiet', 'minor'], PROBE);
  assert.match(stdout, /RELEASE-URL/,
    'the release URL is a milestone — quieting it leaves the operator with nothing to open');
  for (const hidden of ['PREVIOUS-TAG', 'BUILDING', 'BUILD-OUTPUT']) {
    assert.ok(!stdout.includes(hidden), `${hidden} must not reach stdout in quiet mode`);
    assert.ok(log.includes(hidden), `${hidden} must reach the log — quiet must not mean discarded`);
  }
});

test('release --quiet: the flag does not displace the positional bump and notes args', () => {
  for (const argv of [['--quiet', 'minor', 'n.md'], ['minor', '--quiet', 'n.md'], ['minor', 'n.md', '-q']]) {
    const { stdout } = withPrologue(argv, PROBE);
    assert.match(stdout, /parsed: bump=minor notes=n\.md quiet=1/,
      `${argv.join(' ')}: the flag was consumed as a positional, so the release would bump the wrong thing`);
  }
});

test('release --quiet: a notes path containing a space survives the arg filter', () => {
  const { stdout } = withPrologue(['--quiet', 'minor', 'my notes.md'], PROBE);
  assert.match(stdout, /parsed: bump=minor notes=my notes\.md quiet=1/,
    'the filtered array was re-expanded unquoted, so a spaced notes path split into two args');
});

test('release: default (no flag) behaviour is unchanged — everything on stdout, no log', () => {
  const { stdout, log } = withPrologue(['patch'], PROBE);
  for (const shown of ['RELEASE-URL', 'PREVIOUS-TAG', 'BUILDING', 'BUILD-OUTPUT']) {
    assert.ok(stdout.includes(shown), `${shown} must still print when the flag is absent`);
  }
  assert.match(stdout, /parsed: bump=patch notes= quiet=0/);
  assert.strictEqual(log, null, 'no log file is created for a verbose run');
});

test('release: a non-empty CI forces quiet without the flag', () => {
  const { stdout, log } = withPrologue(['patch'], PROBE, { CI: '1' });
  assert.match(stdout, /parsed: .*quiet=1/);
  assert.ok(!stdout.includes('BUILD-OUTPUT'), 'CI runs must not stream child output');
  assert.ok(log.includes('BUILD-OUTPUT'));
});

// The log names the failure that produced it, so quiet mode must not swallow the
// one message the operator needs, nor make them guess where the detail went.
test('release --quiet: die() prints the message AND the log path, and exits nonzero', () => {
  const dir = mkTmpRoot('clodex-release-die-');
  const log = path.join(dir, 'verbose.log');
  try {
    let status = 0, stderr = '';
    try {
      execFileSync('bash', ['-c', `set -euo pipefail\n${PROLOGUE}\ndie "build failed"`, '--', '--quiet', 'minor'],
        { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8', env: { ...process.env, CI: '', RELEASE_LOG: log }, stdio: 'pipe' });
    } catch (e) { status = e.status; stderr = String(e.stderr); }
    assert.notStrictEqual(status, 0, 'die must exit nonzero or a failed release reads as a success');
    assert.match(stderr, /build failed/, 'the failure message must survive quiet mode');
    assert.ok(stderr.includes(log), 'die must name the log path — it is the only record of what failed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Chosen over the suggested dist/release-<version>.log for two reasons, both
// load-bearing: `rm -rf dist` at the build step would delete everything logged
// before it, and the version is not known until the bump, which is after both
// smoke tests. A log that vanishes on a build failure is empty exactly when it
// is the only evidence.
test('release --quiet: the log lives outside dist/, which the build step rm -rf s', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const m = src.match(/^\s*LOG="\$\{RELEASE_LOG:-(.*)\}"$/m);
  assert.ok(m, 'the log path assignment was not found — quiet mode no longer takes a RELEASE_LOG override');
  assert.ok(!m[1].includes('dist'), 'the log must not sit under dist/ — the build step deletes it');
  assert.match(src, /rm -rf dist/, 'the rm this test exists to avoid is still in the script');
  assert.ok(!/trap '[^']*\$LOG/.test(src),
    'the log must not be on the EXIT trap — deleting it on the failure path destroys the evidence');
});

// The milestones are the whole point of quiet mode: each of these is a line the
// operator acts on, so wrapping one in `run` or `note` would hide it behind a log
// path on the one run they are watching. Pinned as source shape because the script
// itself runs only at ship time.
test('release: the operator-facing milestones stay on stdout', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  for (const line of [
    'say "built: $DMG"',
    'say "pushed master and $TAG to origin"',
    'say "$(gh release view "$TAG" --json url -q .url)"',
  ]) {
    assert.ok(src.includes(`\n${line}\n`) || src.includes(`\n  ${line}\n`),
      `${line} is no longer emitted through say — a milestone the operator acts on would be buried in the log`);
  }
});

// The release URL reached stdout but never the log, so the log of a successful
// quiet release did not name what it released.
test('release: the release URL reaches the log too, not just stdout', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  assert.match(src, /say "\$\(gh release view "\$TAG" --json url -q \.url\)"/,
    'the URL must go through say — a bare gh invocation bypasses the log entirely');
});

// publish-image.sh owns the registry address and pushes :latest alongside the
// version. Restating the address here means reporting one the release may not
// have published to.
test('release: the image milestone does not restate the registry address', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const m = src.match(/^\s*say "image published: (.*)"$/m);
  assert.ok(m, 'the image publish success milestone is gone — silence is not a result');
  assert.ok(!m[1].includes('ghcr.io'),
    'the registry address is duplicated from publish-image.sh; state the fact, not a second copy');
  assert.match(m[1], /latest/, 'publish-image.sh pushes :latest too — a report naming only the version is incomplete');
});

test('release: the publish step retries a flaky asset upload, clobbering an existing release', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  assert.match(src, /ATTEMPTS=3/,
    'the retry budget is gone — one 500 from GitHub loses the release again');
  assert.match(src, /if run gh release view "\$TAG"/,
    'a retry must ask whether the release already exists; gh release create would fail on the second attempt');
  assert.match(src, /gh release upload "\$TAG" "\$DMG" --clobber/,
    'the existing-release arm must re-upload over a partial or missing asset, not leave it');
  assert.match(src, /die "gh release create failed/,
    'the last failure must still die with the re-run instructions');
});

test('release: the DMG pty probe runs after the build and before anything is committed or tagged', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const build = src.indexOf('run npm run dist:mac');
  const probe = src.indexOf('run bash scripts/dmg-pty-probe.sh "$DMG" || die ');
  const commit = src.indexOf('git commit');
  const tag = src.search(/^\s*git tag "\$TAG"/m);
  assert.ok(build > 0, 'the DMG build step is gone');
  assert.ok(probe > 0, 'the DMG pty probe step is gone — the shipped DMG is never launched before tagging');
  assert.ok(src.includes('step "DMG pty probe"'), 'the probe has no step header');
  assert.ok(probe > build, 'the probe must run on the DMG this release just built');
  assert.ok(commit > 0 && probe < commit, 'the probe must run before the release commit');
  assert.ok(tag > 0 && probe < tag, 'the probe must run before the tag');
});

test('release: the DMG pty leak probe runs on the built DMG right after the pty probe, before anything is committed or tagged', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const pty = src.indexOf('run bash scripts/dmg-pty-probe.sh "$DMG" || die ');
  const leak = src.indexOf('run node scripts/pty-leak-probe.js --dmg "$DMG" || die ');
  const child = src.indexOf('run bash scripts/dmg-child-probe.sh "$DMG" || die ');
  const commit = src.indexOf('git commit');
  const tag = src.search(/^\s*git tag "\$TAG"/m);
  assert.ok(leak > 0, 'the DMG pty leak probe step is gone — a node-pty that keeps a pty per terminal ships unnoticed');
  assert.ok(src.includes('step "DMG pty leak probe"'), 'the leak probe has no step header');
  assert.ok(pty > 0 && leak > pty, 'the leak probe runs after the pty probe');
  assert.ok(child > 0 && leak < child, 'the leak probe runs before the child probe');
  assert.ok(commit > 0 && leak < commit, 'the leak probe must run before the release commit');
  assert.ok(tag > 0 && leak < tag, 'the leak probe must run before the tag');
});

test('release: the host lock probe runs on the dev tree after the pty leak probe, and on the built DMG after the DMG pty leak probe, before anything is committed or tagged', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const measured = src.indexOf('\ncheck_sandbox_measurement\n');
  const leak = src.indexOf('run node scripts/pty-leak-probe.js || die ');
  const dev = src.indexOf('run node scripts/host-lock-probe.js || die ');
  const dmgLeak = src.indexOf('run node scripts/pty-leak-probe.js --dmg "$DMG" || die ');
  const dmg = src.indexOf('run node scripts/host-lock-probe.js "$DMG" || die ');
  const child = src.indexOf('run bash scripts/dmg-child-probe.sh "$DMG" || die ');
  const commit = src.indexOf('git commit');
  const tag = src.search(/^\s*git tag "\$TAG"/m);
  assert.ok(measured > 0 && measured < leak, 'the sandbox measurement check is gone or no longer precedes the dev-tree probes');
  assert.ok(leak > 0 && dev > leak, 'the dev-tree host lock probe is gone or no longer follows the pty leak probe');
  assert.ok(dmgLeak > 0 && dmg > dmgLeak && dmg < child, 'the DMG host lock probe is gone or misplaced — a build that cannot hold the folder lock ships unnoticed');
  assert.ok(src.includes('step "Host lock probe'), 'the dev-tree probe has no step header');
  assert.ok(src.includes('step "DMG host lock probe"'), 'the DMG probe has no step header');
  assert.ok(commit > 0 && dmg < commit, 'the probe must run before the release commit');
  assert.ok(tag > 0 && dmg < tag, 'the probe must run before the tag');
});

test('release: the DMG child probe runs right after the pty probe, before anything is committed or tagged', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const pty = src.indexOf('run bash scripts/dmg-pty-probe.sh "$DMG" || die ');
  const child = src.indexOf('run bash scripts/dmg-child-probe.sh "$DMG" || die ');
  const commit = src.indexOf('git commit');
  const tag = src.search(/^\s*git tag "\$TAG"/m);
  assert.ok(child > 0, 'the DMG child probe step is gone — the packaged child dispatch is never proven before tagging');
  assert.ok(src.includes('step "DMG child probe"'), 'the child probe has no step header');
  assert.ok(pty > 0 && child > pty, 'the child probe runs after the pty probe');
  assert.ok(commit > 0 && child < commit, 'the child probe must run before the release commit');
  assert.ok(tag > 0 && child < tag, 'the child probe must run before the tag');
});

test('release: the inspector probe runs in the preflight and again on the built DMG before the commit', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const hold = src.indexOf('\nrefuse_merge_hold\n');
  const measured = src.indexOf('\ncheck_sandbox_measurement\n');
  const web = src.indexOf('\nnpm run build:web ');
  const dev = src.indexOf('run node scripts/inspector-probe.js || die ');
  const bump = src.indexOf('CUR_VERSION="$(node -p');
  const child = src.indexOf('run bash scripts/dmg-child-probe.sh "$DMG" || die ');
  const dmg = src.indexOf('run node scripts/inspector-probe.js "$DMG" || die ');
  const commit = src.indexOf('git commit');
  assert.ok(hold > 0 && measured > hold && web > measured && dev > web, 'the sandbox measurement check left its place between the first merge hold check and the web bundle rebuild');
  assert.ok(dev > 0 && dev < bump, 'the dev inspector probe left the preflight');
  assert.ok(child > 0 && dmg > child, 'the DMG inspector probe is gone — nothing proves the packaged fuse');
  assert.ok(dmg < commit, 'the DMG inspector probe must run before the release commit');
});

test('release: the cloud review launches after the image publish and before Done', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const publish = src.indexOf('run "$(dirname "$0")/publish-image.sh"');
  const review = src.indexOf('if run "$(dirname "$0")/cloud-review.sh" "$PREV_TAG" "$TAG"; then\n  if [ -n "$LOG" ]; then say "$(tail -n 1 "$LOG")"; fi\nelse\n');
  const done = src.indexOf('step "Done"');
  assert.ok(publish > 0, 'the image publish step is gone');
  assert.ok(review > 0, 'the cloud review launch is gone, no longer non-fatal, or no longer says its last line under --quiet');
  assert.ok(src.includes('step "Launching cloud release review"'), 'the review has no step header');
  assert.ok(review > publish, 'the review launches after the image publish');
  assert.ok(done > 0 && review < done, 'the review launches before Done');
});

test('release: the not-published line comes after the released line, guarded by the failed publish branch', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  assert.match(src, /^IMAGE_FAILED=0\nif run "\$\(dirname "\$0"\)\/publish-image\.sh"[^\n]*\n[^\n]*\nelse\n[^\n]*\n  IMAGE_FAILED=1\nfi$/m);
  const released = src.indexOf('say "released $TAG"');
  const guarded = src.indexOf('if [ "$IMAGE_FAILED" = 1 ]; then\n  say "warn: container image $NEW_VERSION was NOT published');
  assert.ok(released > 0 && guarded > released, 'the not-published line left the end of the script, or lost its guard');
});

test('publish-image: refuses an untagged HEAD and moves :latest only for the newest v* tag', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-image.sh'), 'utf-8');
  assert.match(src, /git describe --exact-match --tags HEAD 2>\/dev\/null[^\n]*\)" = "v\$VERSION" \]/);
  assert.match(src, /die "HEAD is not tagged v\$VERSION — check out the tag first"/);
  assert.match(src, /if \[ "\$\(git tag -l 'v\*' \| sort -V \| tail -1\)" = "v\$VERSION" \]; then\n\s+TAGS\+=\(-t "\$IMAGE:latest"\)/);
  assert.doesNotMatch(src, /^\s+-t "\$IMAGE:latest" \\$/m);
});

test('publish-image: passes the version and the commit as build args, and the Dockerfile records both in image.json', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-image.sh'), 'utf-8');
  const build = src.slice(src.indexOf('docker buildx build \\'), src.indexOf('step "verify manifest"'));
  assert.ok(build.includes('  --push \\'), 'ENTER: the build command was sliced');
  assert.match(build, /^ {2}--build-arg CLODEX_VERSION="\$VERSION" \\$/m);
  assert.match(build, /^ {2}--build-arg CLODEX_GIT_SHA="\$\(git rev-parse HEAD\)" \\$/m);
  const df = fs.readFileSync(path.join(ROOT, 'docker', 'web', 'Dockerfile'), 'utf-8');
  const lastFrom = df.lastIndexOf('\nFROM ');
  const args = ['ARG CLODEX_VERSION=unknown', 'ARG CLODEX_GIT_SHA=unknown'].map((a) => df.indexOf(`\n${a}\n`));
  const write = df.indexOf(`printf '{"version":"%s","rev":"%s"}\\n' "$CLODEX_VERSION" "$CLODEX_GIT_SHA" > /etc/clodex/image.json`);
  assert.ok(write > 0, 'the Dockerfile writes both args into /etc/clodex/image.json');
  assert.ok(args.every((i) => i > lastFrom && i < write), 'both ARGs are declared in the final stage before the write');
});

const ROLLBACK_FILES = ['package.json', 'package-lock.json', 'CHANGELOG.md', 'cli/deploy/helm/clodex/values.yaml',
  'cli/deploy/helm/clodex/Chart.yaml', 'cli/deploy/clodex-fargate.yaml', 'resources/sandbox-measurement.json'];

test('release: an EXIT trap armed after PREV_TAG rolls back all seven edited files unless the commit landed', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const trapLine = src.split('\n').find((l) => /^trap 'release_cleanup [^']*' EXIT$/.test(l));
  assert.ok(trapLine, 'the rollback trap line is gone');
  assert.deepStrictEqual(trapLine.replace(/^trap 'release_cleanup /, '').replace(/' EXIT$/, '').split(' '), ROLLBACK_FILES);
  const prevTag = src.indexOf('PREV_TAG="$(git describe');
  const trap = src.indexOf(trapLine);
  assert.ok(prevTag > 0 && trap > prevTag && trap < src.indexOf('npm version "$BUMP"'), 'the trap must be armed before the bump');
  assert.strictEqual(src.match(/^trap /gm).length, 1, 'a second trap would replace the rollback');
  assert.match(src, /\n  run git commit -am "\$TAG" \$\{SANDBOX_LINE:\+-m "\$SANDBOX_LINE"\} \|\| die "commit failed"\nfi\nCOMMITTED=1\n/);
  assert.match(src, /if \[ "\$COMMITTED" = 1 \]; then return 0; fi/);
  assert.match(src, /release aborted: version bump and CHANGELOG stamp rolled back/);
});

test('release: a run that dies at the build step leaves the version, CHANGELOG and deploy pins as they were', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const start = src.indexOf('CUR_VERSION="$(node -p');
  const buildLine = 'run npm run dist:mac || die "build failed (try: npx electron-rebuild)"\nfi\n';
  const end = src.indexOf(buildLine);
  assert.ok(start > 0 && end > start, 'the bump-to-build block was not found by its anchors');
  const block = src.slice(start, end + buildLine.length);
  const dir = mkTmpRoot('clodex-release-rollback-');
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' });
  const files = {
    'package.json': '{\n  "name": "x",\n  "version": "1.0.0"\n}\n',
    'package-lock.json': '{\n  "name": "x",\n  "version": "1.0.0"\n}\n',
    'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n- a change\n\n## 1.0.0 — 2026-01-01\n',
    'cli/deploy/helm/clodex/values.yaml': 'image:\n  tag: "1.0.0"\n',
    'cli/deploy/helm/clodex/Chart.yaml': 'appVersion: "1.0.0"\n',
    'cli/deploy/clodex-fargate.yaml': "Parameters:\n    Default: 'ghcr.io/avirtual/clodex:1.0.0'\n",
  };
  try {
    for (const [f, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), body);
    }
    g('init', '-q');
    g('add', '.');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
    const npmStub = 'npm() {\n'
      + '  if [ "$1" = version ]; then\n'
      + '    for f in package.json package-lock.json; do sed \'s/"version": "1.0.0"/"version": "1.0.1"/\' "$f" > "$f.t" && mv "$f.t" "$f"; done\n'
      + '    echo v1.0.1; return 0\n'
      + '  fi\n'
      + '  return 1\n'
      + '}\n';
    let res;
    try {
      execFileSync('bash', ['-c', `set -euo pipefail\n${PROLOGUE}\n${npmStub}${block}\necho UNREACHED`, '--', 'patch'],
        { timeout: 30000, killSignal: 'SIGKILL', cwd: dir, encoding: 'utf-8', stdio: 'pipe', env: { ...process.env, CI: '' } });
      res = { status: 0 };
    } catch (e) { res = { status: e.status, stderr: String(e.stderr) }; }
    assert.strictEqual(res.status, 1, 'ENTER: the stubbed run must die at the build step');
    assert.match(res.stderr, /build failed/);
    assert.match(res.stderr, /release aborted: version bump and CHANGELOG stamp rolled back/);
    for (const [f, body] of Object.entries(files)) assert.strictEqual(fs.readFileSync(path.join(dir, f), 'utf8'), body, f);
    assert.strictEqual(g('status', '--porcelain'), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const REAL_GIT = execFileSync('bash', ['-c', 'command -v git'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' }).trim();

const STUB_SCRIPT = '#!/usr/bin/env bash\necho "$(basename "$0") $*" >> "$FAKE_STATE/calls"\n';
const NPM_STUB = [
  '#!/usr/bin/env bash',
  'echo "npm $*" >> "$FAKE_STATE/calls"',
  'case "$1 $2" in',
  '  "version patch") node -e \'const fs=require("fs");let v;for(const f of ["package.json","package-lock.json"]){const j=JSON.parse(fs.readFileSync(f));const p=j.version.split(".");p[2]=+p[2]+1;v=j.version=p.join(".");fs.writeFileSync(f,JSON.stringify(j,null,2)+"\\n")}console.log("v"+v)\' ;;',
  '  "run build:web") exit 0 ;;',
  '  "run dist:mac") if [ -n "${FAKE_BUILD_FAIL:-}" ]; then exit 1; fi; v="$(node -p "require(\'./package.json\').version")"; mkdir -p dist; touch "dist/Clodex-$v-arm64.dmg" ;;',
  '  *) exit 1 ;;',
  'esac',
  '',
].join('\n');
const GH_STUB = [
  '#!/usr/bin/env bash',
  'echo "gh $*" >> "$FAKE_STATE/calls"',
  'case "$1 $2" in',
  '  "auth status") exit 0 ;;',
  '  "release view") if [ -f "$FAKE_STATE/released-$3" ]; then if [ -n "${FAKE_GH_NO_ASSETS:-}" ] && [ "$5" = assets ]; then exit 0; fi; if [ "$5" = assets ]; then echo "Clodex-${3#v}-arm64.dmg"; exit 0; fi; echo "https://example.invalid/$3"; exit 0; fi; exit 1 ;;',
  '  "release create")',
  '    prev=""; for a in "$@"; do if [ "$prev" = --notes-file ]; then cp "$a" "$FAKE_STATE/notes-seen"; fi; prev="$a"; done',
  '    if [ "${FAKE_GH_CREATE:-ok}" = fail ]; then exit 1; fi',
  '    touch "$FAKE_STATE/released-$3"; exit 0 ;;',
  '  "release upload") exit 0 ;;',
  'esac',
  'exit 1',
  '',
].join('\n');
const GIT_STUB = [
  '#!/usr/bin/env bash',
  'if [ "$1" = push ]; then',
  '  echo "git $*" >> "$FAKE_STATE/calls"',
  '  if [ -n "${FAKE_PUSH_FAIL:-}" ]; then exit 1; fi',
  'fi',
  `exec ${JSON.stringify(REAL_GIT)} "$@"`,
  '',
].join('\n');

const layout = (base) => ({
  repo: path.join(base, 'repo'), origin: path.join(base, 'origin.git'), bin: path.join(base, 'bin'),
  home: path.join(base, 'home'), state: path.join(base, 'state'),
});

const gitIn = (repo) => (...a) => execFileSync(REAL_GIT, a, { timeout: 30000, killSignal: 'SIGKILL', cwd: repo, encoding: 'utf-8', stdio: 'pipe' });

const MATCHES = 'sandbox measurement: matches (Claude CLI 9.8.7, measured 2031-02-03)';
const SANDBOX_STUB = [
  'require("fs").appendFileSync(process.env.FAKE_STATE + "/calls", "sandbox-verify.js " + process.argv.slice(2).join(" ") + "\\n");',
  'const calls = require("fs").readFileSync(process.env.FAKE_STATE + "/calls", "utf8");',
  'const env = calls.split("sandbox-verify.js ").length > 2 && process.env.FAKE_SANDBOX_THEN ? JSON.parse(process.env.FAKE_SANDBOX_THEN) : process.env;',
  `const line = env.FAKE_SANDBOX_LINE ?? ${JSON.stringify(MATCHES)};`,
  'if (line) console.log(line);',
  'process.exitCode = Number(env.FAKE_SANDBOX_EXIT || 0);',
  '',
].join('\n');
const RECORD_FILE = 'resources/sandbox-measurement.json';
const MEASURED = {
  schema: 1, measuredAt: '2031-02-03T04:05:06.789Z', platform: 'made-os', arch: 'made-arch',
  cli: { version: '9.8.7', sha256: 'a1'.repeat(32) },
  mode: '--dangerously-skip-permissions', endpoint: 'fixed local responses',
  harnessHash: 'b2'.repeat(32), fingerprint: 'c3'.repeat(32), commit: 'd4'.repeat(20),
  rows: makePlan().flatMap((s) => s.calls.filter((k) => k.surface).map((k) => (
    { id: `${s.name}/${k.row}`, surface: 'made-surface', expected: 'made-expected', result: 'PASS', layer: 'made-layer' }))),
  tally: { PASS: 34, FAIL: 0, INCONCLUSIVE: 0 },
  starts: makePlan().map((s) => ({ name: s.name, outer: true, notLoopback: 0 })),
  notMeasured: ['made-limit'],
};
const recordText = (record) => JSON.stringify(record, null, 2) + '\n';

let released = null;
function releasedBase() {
  if (released) return released;
  const base = mkTmpRoot('clodex-release-e2e-');
  const { repo, origin, bin, home, state } = layout(base);
  for (const d of [repo, bin, home, state]) fs.mkdirSync(d, { recursive: true });
  const pkg = '{\n  "name": "x",\n  "version": "1.0.0"\n}\n';
  const files = {
    'package.json': pkg,
    'package-lock.json': pkg,
    'CHANGELOG.md': '# Changelog\n\n## Unreleased — Theme\n\n- the pending change\n\n## 1.0.0 — 2026-01-01\n',
    'cli/deploy/helm/clodex/values.yaml': 'image:\n  tag: "1.0.0"\n',
    'cli/deploy/helm/clodex/Chart.yaml': 'appVersion: "1.0.0"\n',
    'cli/deploy/clodex-fargate.yaml': "Parameters:\n    Default: 'ghcr.io/avirtual/clodex:1.0.0'\n",
    '.gitignore': 'dist/\n',
    [RECORD_FILE]: recordText(MEASURED),
    'scripts/sandbox-verify.js': SANDBOX_STUB,
    'scripts/electron-smoke.js': '',
    'scripts/renderer-smoke.js': '',
    'scripts/web-smoke.js': '',
    'scripts/inspector-probe.js': '',
    'scripts/pty-leak-probe.js': 'require("fs").appendFileSync(process.env.FAKE_STATE + "/calls", "pty-leak-probe.js " + process.argv.slice(2).join(" ") + "\\n");\n',
    'scripts/host-lock-probe.js': 'require("fs").appendFileSync(process.env.FAKE_STATE + "/calls", "host-lock-probe.js " + process.argv.slice(2).join(" ") + "\\n");\n',
    'scripts/merge-hold-check.js': `require(${JSON.stringify(path.join(ROOT, 'scripts', 'merge-hold-check.js'))}).main(process.argv.slice(2));\n`,
    'scripts/release.sh': fs.readFileSync(SCRIPT, 'utf-8'),
  };
  for (const s of ['dmg-pty-probe.sh', 'dmg-child-probe.sh', 'prune-releases.sh', 'publish-image.sh', 'cloud-review.sh']) {
    files[`scripts/${s}`] = STUB_SCRIPT;
  }
  files['scripts/publish-image.sh'] += 'if [ -n "${FAKE_PUBLISH_FAIL:-}" ]; then exit 1; fi\n';
  files['scripts/cloud-review.sh'] += [
    'if [ "${FAKE_REVIEW_FAIL:-}" = launched ]; then printf "\\000\\n"; echo "cloud-review: launched for first"; echo "cloud-review: launched for last"; echo noise; fi',
    'if [ -n "${FAKE_REVIEW_FAIL:-}" ]; then exit 1; fi',
    '',
  ].join('\n');
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), body, { mode: 0o755 });
  }
  for (const [name, body] of [['npm', NPM_STUB], ['gh', GH_STUB], ['git', GIT_STUB]]) {
    fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
  }
  const g = gitIn(repo);
  execFileSync(REAL_GIT, ['init', '-q', '--bare', origin], { timeout: 30000, killSignal: 'SIGKILL' });
  g('init', '-q', '-b', 'master');
  g('config', 'user.name', 't');
  g('config', 'user.email', 't@t');
  g('add', '.');
  g('commit', '-qm', 'base');
  g('tag', 'v1.0.0');
  g('commit', '-q', '--allow-empty', '-m', 'work since v1.0.0');
  g('remote', 'add', 'origin', '../origin.git');
  g('push', '-q', '-u', 'origin', 'master', 'v1.0.0');
  fs.writeFileSync(path.join(state, 'released-v1.0.0'), '');
  released = base;
  return released;
}

function releaseFixture(from = releasedBase()) {
  const base = mkTmpRoot('clodex-release-e2e-');
  fs.cpSync(from, base, { recursive: true, preserveTimestamps: true });
  const { repo, bin, home, state } = layout(base);
  const g = gitIn(repo);
  const run = async (env = {}, args = ['patch']) => {
    fs.rmSync(path.join(state, 'calls'), { force: true });
    const res = await spawnText('bash', ['scripts/release.sh', ...args], {
      cwd: repo,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_STATE: state,
        CI: '', RELEASE_RETRY_SLEEP: '0', CLODEX_RELEASE_UNMEASURED: undefined, ...env },
    });
    const callsFile = path.join(state, 'calls');
    res.calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf-8') : '';
    return res;
  };
  return {
    base, repo, bin, home, state, run, g,
    kept: path.join(home, '.clodex', 'logs', 'release-notes-v1.0.1.md'),
    version: () => JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf-8')).version,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

const deaths = new Map();
async function diedAt(where, die) {
  if (!deaths.has(where)) {
    const dead = releaseFixture();
    deaths.set(where, (async () => ({ base: dead.base, first: { ...await die(dead), kept: dead.kept } }))());
  }
  const { base, first } = await deaths.get(where);
  return { ...releaseFixture(base), first };
}
const diedAtPush = () => diedAt('push', (fx) => fx.run({ FAKE_PUSH_FAIL: '1' }));
const diedAtGh = () => diedAt('gh', (fx) => fx.run({ FAKE_GH_CREATE: 'fail' }));

test('release e2e: gh failing 3x keeps the notes, publishes the image, and names the three follow-ups', ahead(async () => {
  const fx = await diedAtGh();
  try {
    const res = fx.first;
    assert.notStrictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual((res.calls.match(/^gh release create /gm) || []).length, 3, res.calls);
    assert.ok(fs.existsSync(fx.kept), 'the notes must survive the EXIT trap once the tag is pushed');
    assert.match(fs.readFileSync(fx.kept, 'utf-8'), /- the pending change/);
    assert.ok(res.stderr.includes(
      `gh release create v1.0.1 dist/Clodex-1.0.1-arm64.dmg --title "v1.0.1 — Theme" --notes-file ${res.kept}`), res.stderr);
    assert.ok(res.stderr.includes('scripts/publish-image.sh 1.0.1'), res.stderr);
    assert.ok(res.stderr.includes('scripts/cloud-review.sh v1.0.0 v1.0.1'), res.stderr);
    assert.match(res.calls, /^publish-image\.sh 1\.0\.1$/m, 'the image depends only on the pushed tag');
    assert.doesNotMatch(res.calls, /^prune-releases\.sh/m);
  } finally { fx.cleanup(); }
}));

test('release e2e: CLODEX_RELEASE_NO_REVIEW=1 without a CLEAN pre-release marker for HEAD dies before any release', ahead(async () => {
  const fx = releaseFixture();
  try {
    const res = await fx.run({ CLODEX_RELEASE_NO_REVIEW: '1' });
    assert.notStrictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /no CLEAN pre-release review covers HEAD/);
    assert.ok(!/^gh release create /m.test(res.calls), res.calls);
  } finally { fx.cleanup(); }
}));

test('release e2e: CLODEX_RELEASE_NO_REVIEW=1 with the CLEAN marker for HEAD releases and names the review', ahead(async () => {
  const fx = releaseFixture();
  try {
    const logs = path.join(fx.home, '.clodex', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, `prerelease-clean-${fx.g('rev-parse', 'HEAD').trim()}`), 'Pre-release review staging-x: CLEAN\n');
    const res = await fx.run({ CLODEX_RELEASE_NO_REVIEW: '1' });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /pre-release review CLEAN for HEAD: Pre-release review staging-x: CLEAN/);
  } finally { fx.cleanup(); }
}));

test('release e2e: a resumed CLODEX_RELEASE_NO_REVIEW=1 release accepts the marker of the reviewed commit HEAD^', ahead(async () => {
  const fx = await diedAtPush();
  try {
    assert.strictEqual(fx.first.status, 1, 'ENTER: the first run dies at the push');
    const logs = path.join(fx.home, '.clodex', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, `prerelease-clean-${fx.g('rev-parse', 'HEAD^').trim()}`), 'Pre-release review staging-x: CLEAN\n');
    const res = await fx.run({ CLODEX_RELEASE_NO_REVIEW: '1' });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the push step/);
    assert.match(res.stdout, /pre-release review CLEAN for the reviewed commit/);
    assert.match(res.calls, /^gh release create v1\.0\.1 /m);
  } finally { fx.cleanup(); }
}));

test('release e2e: a resumed CLODEX_RELEASE_NO_REVIEW=1 release refuses a marker for the bump commit itself', ahead(async () => {
  const fx = await diedAtPush();
  try {
    assert.strictEqual(fx.first.status, 1, 'ENTER: the first run dies at the push');
    const logs = path.join(fx.home, '.clodex', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, `prerelease-clean-${fx.g('rev-parse', 'HEAD').trim()}`), 'Pre-release review staging-x: CLEAN\n');
    const res = await fx.run({ CLODEX_RELEASE_NO_REVIEW: '1' });
    assert.notStrictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /no CLEAN pre-release review covers the reviewed commit/);
    assert.ok(!/^gh release create /m.test(res.calls), res.calls);
  } finally { fx.cleanup(); }
}));

test('release e2e: CLODEX_RELEASE_NO_REVIEW=1 refuses a notes file even with the CLEAN marker for HEAD', ahead(async () => {
  const fx = releaseFixture();
  try {
    const logs = path.join(fx.home, '.clodex', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, `prerelease-clean-${fx.g('rev-parse', 'HEAD').trim()}`), 'Pre-release review staging-x: CLEAN\n');
    const notesPath = path.join(fx.home, 'notes.md');
    fs.writeFileSync(notesPath, '- unreviewed notes\n');
    const res = await fx.run({ CLODEX_RELEASE_NO_REVIEW: '1' }, ['patch', notesPath]);
    assert.notStrictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stderr, /cannot ship a notes file/);
    assert.ok(!/^gh release create /m.test(res.calls), res.calls);
  } finally { fx.cleanup(); }
}));

test('release e2e: a failed push dies naming git push origin master <tag>', ahead(async () => {
  const fx = await diedAtPush();
  try {
    const res = fx.first;
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.calls, /^git push origin master$/m, 'ENTER: the push was attempted');
    assert.ok(res.stderr.includes('git push origin master v1.0.1'), res.stderr);
    assert.ok(res.stderr.includes('scripts/publish-image.sh 1.0.1'), res.stderr);
  } finally { fx.cleanup(); }
}));

test('release e2e: a re-run after a failed push resumes from the local tag without bumping again', ahead(async () => {
  const fx = await diedAtPush();
  try {
    assert.strictEqual(fx.first.status, 1, 'ENTER: the first run dies at the push');
    const res = await fx.run();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the push step/);
    assert.strictEqual(fx.version(), '1.0.1');
    assert.doesNotMatch(res.calls, /^npm version/m);
    assert.doesNotMatch(res.calls, /^npm run dist:mac/m, 'the DMG of the failed run is reused');
    assert.match(res.calls, /^git push origin v1\.0\.1$/m);
    assert.match(res.calls, /^gh release create v1\.0\.1 /m);
    assert.strictEqual(fx.g('tag', '--points-at', 'HEAD').trim(), 'v1.0.1');
  } finally { fx.cleanup(); }
}));

test('release e2e: a resume with no DMG left in dist/ rebuilds it', ahead(async () => {
  const fx = await diedAtPush();
  try {
    assert.strictEqual(fx.first.status, 1, 'ENTER: the first run dies at the push');
    fs.rmSync(path.join(fx.repo, 'dist'), { recursive: true, force: true });
    const res = await fx.run();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the push step/);
    assert.match(res.calls, /^npm run dist:mac/m, 'the missing DMG is rebuilt');
    assert.match(res.calls, /^gh release create v1\.0\.1 dist\/Clodex-1\.0\.1-arm64\.dmg /m);
  } finally { fx.cleanup(); }
}));

test('release e2e: tag on origin with no gh release resumes the gh step with the kept notes', ahead(async () => {
  const fx = await diedAtGh();
  try {
    assert.notStrictEqual(fx.first.status, 0, 'ENTER: the first run dies at gh');
    fs.appendFileSync(fx.kept, '\nKEPT-MARKER\n');
    const res = await fx.run();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the gh release step/);
    assert.strictEqual(fx.version(), '1.0.1');
    assert.doesNotMatch(res.calls, /^npm version/m);
    assert.match(res.calls, /^gh release create v1\.0\.1 dist\/Clodex-1\.0\.1-arm64\.dmg --title v1\.0\.1 — Theme /m);
    assert.match(fs.readFileSync(path.join(fx.state, 'notes-seen'), 'utf-8'), /KEPT-MARKER/);
  } finally { fx.cleanup(); }
}));

const lastLines = (res, n) => res.stdout.trimEnd().split('\n').slice(-n);
const NOT_PUBLISHED = 'warn: container image 1.0.1 was NOT published; run: scripts/publish-image.sh 1.0.1';

test('release e2e: a failed image publish exits 0, still launches the review, and is the last line', ahead(async () => {
  const fx = releaseFixture();
  try {
    const res = await fx.run({ FAKE_PUBLISH_FAIL: '1' });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.calls, /^cloud-review\.sh v1\.0\.0 v1\.0\.1$/m);
    assert.deepStrictEqual(lastLines(res, 3), ['released v1.0.1', 'https://example.invalid/v1.0.1', NOT_PUBLISHED]);
  } finally { fx.cleanup(); }
}));

test('release e2e: a published image adds no last line, and a resumed run whose publish fails does', ahead(async () => {
  const fx = releaseFixture();
  try {
    const first = await fx.run();
    assert.strictEqual(first.status, 0, first.stdout + first.stderr);
    assert.deepStrictEqual(lastLines(first, 2), ['released v1.0.1', 'https://example.invalid/v1.0.1']);
    assert.doesNotMatch(first.stdout, /NOT published/);
    const res = await fx.run({ FAKE_PUBLISH_FAIL: '1' });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the post-release steps/);
    assert.deepStrictEqual(lastLines(res, 3), ['released v1.0.1', 'https://example.invalid/v1.0.1', NOT_PUBLISHED]);
  } finally { fx.cleanup(); }
}));

const REVIEW_FAILED = 'warn: cloud review launch failed or incomplete; check for a `cloud-review: launched for` line before running scripts/cloud-review.sh v1.0.0 v1.0.1 again';

for (const [what, mode, shown] of [
  ['after a launched line shows the last such line and then the warning', 'launched', ['cloud-review: launched for last', REVIEW_FAILED]],
  ['without a launched line shows only the warning', 'plain', [REVIEW_FAILED]],
]) {
  test(`release e2e: under --quiet a review launch that fails ${what}`, ahead(async () => {
    const fx = releaseFixture();
    try {
      const res = await fx.run({ FAKE_REVIEW_FAIL: mode, RELEASE_LOG: path.join(fx.base, 'release.log') }, ['patch', '--quiet']);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.deepStrictEqual(res.stdout.split('\n').filter((l) => /cloud.review/.test(l)), shown, res.stdout);
    } finally { fx.cleanup(); }
  }));
}

const diedInPublishImage = () => diedAt('publish-image', (fx) => {
  fs.writeFileSync(path.join(fx.repo, 'scripts', 'publish-image.sh'), [
    '#!/usr/bin/env bash',
    'echo "$(basename "$0") $*" >> "$FAKE_STATE/calls"',
    'if [ ! -f "$FAKE_STATE/publish-died" ]; then touch "$FAKE_STATE/publish-died"; kill -TERM $PPID; fi',
    '',
  ].join('\n'), { mode: 0o755 });
  fx.g('commit', '-qam', 'die in publish-image');
  fx.g('push', '-q', 'origin', 'master');
  return fx.run();
});

function assertDiedInPublishImage({ first }) {
  assert.notStrictEqual(first.status, 0, 'ENTER: the first run dies in publish-image');
  assert.match(first.calls, /^gh release create v1\.0\.1 /m, 'ENTER: after the gh release was created');
  assert.match(first.calls, /^publish-image\.sh 1\.0\.1$/m);
}

test('release e2e: a re-run after a death past gh release create resumes the post-release steps for the same version', ahead(async () => {
  const fx = await diedInPublishImage();
  try {
    assertDiedInPublishImage(fx);
    const res = await fx.run();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the post-release steps/);
    assert.doesNotMatch(res.stdout, /new version: 1\.0\.2/);
    assert.strictEqual(fx.version(), '1.0.1');
    assert.strictEqual(fx.g('tag', '-l', 'v1.0.2').trim(), '');
    assert.doesNotMatch(res.calls, /^npm (version|run dist:mac)/m);
    assert.doesNotMatch(res.calls, /^git push /m);
    assert.doesNotMatch(res.calls, /^gh release (create|upload) /m);
    assert.doesNotMatch(res.calls, /^dmg-(pty|child)-probe\.sh/m);
    assert.doesNotMatch(res.calls, /^pty-leak-probe\.js --dmg/m);
    assert.doesNotMatch(res.calls, /^host-lock-probe\.js dist/m);
    assert.match(res.calls, /^publish-image\.sh 1\.0\.1$/m);
    assert.match(res.calls, /^cloud-review\.sh v1\.0\.0 v1\.0\.1$/m);
  } finally { fx.cleanup(); }
}));

test('release e2e: a post-release resume of a release with no DMG asset re-uploads it with --clobber', ahead(async () => {
  const fx = await diedInPublishImage();
  try {
    assertDiedInPublishImage(fx);
    const res = await fx.run({ FAKE_GH_NO_ASSETS: '1' });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the post-release steps/);
    assert.match(res.calls, /^gh release upload v1\.0\.1 dist\/Clodex-1\.0\.1-arm64\.dmg --clobber$/m);
    assert.match(res.calls, /^dmg-pty-probe\.sh dist\/Clodex-1\.0\.1-arm64\.dmg$/m);
    assert.match(res.calls, /^pty-leak-probe\.js --dmg dist\/Clodex-1\.0\.1-arm64\.dmg$/m);
    assert.match(res.calls, /^host-lock-probe\.js dist\/Clodex-1\.0\.1-arm64\.dmg$/m);
    assert.match(res.calls, /^dmg-child-probe\.sh dist\/Clodex-1\.0\.1-arm64\.dmg$/m);
    assert.doesNotMatch(res.calls, /^gh release create /m);
    assert.match(res.calls, /^publish-image\.sh 1\.0\.1$/m);
  } finally { fx.cleanup(); }
}));

test('release e2e: a post-release resume with no DMG asset and none in dist/ dies naming the rebuild', ahead(async () => {
  const fx = await diedInPublishImage();
  try {
    assertDiedInPublishImage(fx);
    fs.rmSync(path.join(fx.repo, 'dist'), { recursive: true, force: true });
    const res = await fx.run({ FAKE_GH_NO_ASSETS: '1' });
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /no DMG asset .* run npm run dist:mac, then re-run scripts\/release\.sh/);
    assert.doesNotMatch(res.calls, /^gh release (create|upload) /m);
  } finally { fx.cleanup(); }
}));

test('release e2e: a gh resume with no kept notes publishes the stamped CHANGELOG section', ahead(async () => {
  const fx = await diedAtGh();
  try {
    assert.notStrictEqual(fx.first.status, 0, 'ENTER: the first run dies at gh');
    fs.rmSync(fx.kept);
    const res = await fx.run();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    const seen = fs.readFileSync(path.join(fx.state, 'notes-seen'), 'utf-8');
    assert.match(seen, /- the pending change/);
    assert.doesNotMatch(seen, /^## /m);
  } finally { fx.cleanup(); }
}));

test('release e2e: a resume beside a stale older DMG hands gh the current version\'s DMG', ahead(async () => {
  const fx = await diedAtPush();
  try {
    assert.strictEqual(fx.first.status, 1, 'ENTER: the first run dies at the push');
    fs.writeFileSync(path.join(fx.repo, 'dist', 'Clodex-1.0.0-arm64.dmg'), '');
    const res = await fx.run();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.doesNotMatch(res.calls, /^npm run dist:mac/m, 'ENTER: the 1.0.1 DMG was reused');
    assert.match(res.calls, /^gh release create v1\.0\.1 dist\/Clodex-1\.0\.1-arm64\.dmg /m, res.calls);
  } finally { fx.cleanup(); }
}));

test('release e2e: a gh resume that dies before the commit step does not claim a rollback', ahead(async () => {
  const fx = await diedAtGh();
  try {
    assert.notStrictEqual(fx.first.status, 0, 'ENTER: the first run dies at gh');
    fs.rmSync(path.join(fx.repo, 'dist'), { recursive: true, force: true });
    const res = await fx.run({ FAKE_GH_CREATE: 'fail', FAKE_BUILD_FAIL: '1' });
    assert.notStrictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /resuming release v1\.0\.1 from the gh release step/, 'ENTER: the run resumed');
    assert.match(res.stdout + res.stderr, /build failed/, 'ENTER: and died at the build, before the commit step');
    assert.doesNotMatch(res.stderr, /rolled back/);
  } finally { fx.cleanup(); }
}));

test('release e2e: a notes copy that cannot be kept dies naming the kept-notes path', ahead(async () => {
  const fx = releaseFixture();
  const logs = path.join(fx.home, '.clodex', 'logs');
  try {
    fs.mkdirSync(logs, { recursive: true });
    fs.chmodSync(logs, 0o555);
    assert.throws(() => fs.writeFileSync(path.join(logs, 'probe'), ''), 'ENTER: the logs dir refuses a write');
    const res = await fx.run();
    assert.notStrictEqual(res.status, 0, res.stdout + res.stderr);
    assert.ok((res.stdout + res.stderr).includes(`could not keep the notes at ${fx.kept}`), res.stdout + res.stderr);
    assert.doesNotMatch(res.calls, /^gh release create /m);
  } finally { fs.chmodSync(logs, 0o755); fx.cleanup(); }
}));

async function holdMaster(fx) {
  const hold = testMergeHold();
  const key = await hold.keyFor(fx.repo, 'master');
  assert.ok(key.ok && key.file.startsWith(fs.realpathSync(fx.repo)), `ENTER: the hold is on the fixture repository: ${key.file}`);
  assert.deepStrictEqual(hold.claim(key, { ticket: 't77', team: 'alpha' }, 60000), { ok: true });
  assert.strictEqual(hold.update(key, (r) => ({ ...r, state: 'unverified', cause: { code: 'timeout' }, merges: [{ ...r.merges[0], sha: 'c'.repeat(40) }] })).ok, true);
  return key;
}

test('release e2e: a merge hold on master stops the preflight with the text of the check, and the old override variable changes nothing', ahead(async () => {
  const fx = releaseFixture();
  try {
    const key = await holdMaster(fx);
    const before = fs.readFileSync(key.file, 'utf-8');
    const told = [];
    for (const env of [{}, { CLODEX_RELEASE_IGNORE_HOLD: '1' }, { CLODEX_RELEASE_NO_REVIEW: '1' }]) {
      const res = await fx.run(env);
      assert.strictEqual(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /release: master is under a merge hold: merge cccccccccccc \(t77, team alpha\) is unverified since .*, cause: timeout\n/);
      assert.match(res.stderr, /\[agent:task verify t77\][^]*\[agent:task unhold t77\] <reason>/);
      assert.doesNotMatch(res.calls, /^npm /m, 'it stops before the web bundle is rebuilt');
      assert.doesNotMatch(res.stdout + res.stderr, /IGNORE_HOLD/);
      told.push(res.stderr);
    }
    assert.deepStrictEqual(told, [told[0], told[0], told[0]]);
    assert.strictEqual(fs.readFileSync(key.file, 'utf-8'), before);
    assert.strictEqual(fx.version(), '1.0.0');
  } finally { fx.cleanup(); }
}));

test('release e2e: a merge-hold check that cannot answer stops the preflight, also when it says nothing', ahead(async () => {
  const fx = releaseFixture();
  try {
    const script = path.join(fx.repo, 'scripts', 'merge-hold-check.js');
    fs.writeFileSync(script, 'console.log("the merge hold could not be checked: no repo"); process.exitCode = 2;\n');
    const env = { CLODEX_RELEASE_IGNORE_HOLD: '1' };
    const told = await fx.run(env);
    assert.strictEqual(told.status, 1, told.stdout + told.stderr);
    assert.match(told.stderr, /release: the merge hold could not be checked: no repo\n.* task verify <id> .* task unhold <id> <reason>/);
    fs.writeFileSync(script, 'process.exitCode = 7;\n');
    const mute = await fx.run(env);
    assert.strictEqual(mute.status, 1, mute.stdout + mute.stderr);
    assert.match(mute.stderr, /release: the merge hold check itself failed \(exit 7\)\n.* task verify <id> .* task unhold <id> <reason>/);
  } finally { fx.cleanup(); }
}));

test('release e2e: a merge hold that lands during the smoke tests stops the release before the version bump', ahead(async () => {
  const fx = releaseFixture();
  try {
    const key = await holdMaster(fx);
    const parked = path.join(fx.state, 'hold.json');
    fs.renameSync(key.file, parked);
    fs.writeFileSync(path.join(fx.repo, 'scripts', 'inspector-probe.js'),
      `require('fs').copyFileSync(${JSON.stringify(parked)}, ${JSON.stringify(key.file)});\n`);
    fx.g('commit', '-qam', 'a probe during which a merge lands');
    const res = await fx.run();
    assert.match(res.calls, /^npm run build:web$/m, 'ENTER: the first check passed');
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /release: master is under a merge hold: /);
    assert.doesNotMatch(res.calls, /^npm version /m);
    assert.doesNotMatch(res.stderr, /rolled back/);
  } finally { fx.cleanup(); }
}));

test('release e2e: a resume of an already tagged HEAD does not ask about the merge hold', ahead(async () => {
  const fx = await diedAtPush();
  try {
    assert.match(fx.first.calls, /^git push origin master$/m, 'ENTER: the first run dies at the push');
    await holdMaster(fx);
    const res = await fx.run({ FAKE_PUSH_FAIL: '1' });
    assert.match(res.stdout, /resuming release v1\.0\.1 from the push step/);
    assert.match(res.calls, /^git push origin master$/m, res.stderr);
    assert.doesNotMatch(res.stdout + res.stderr, /merge hold/);
  } finally { fx.cleanup(); }
}));

const FOOTER = '\n\n---\n\n**Apple Silicon (arm64) build.** Intel (x64) users can build from source (`npm install && npx electron-rebuild && npx electron-builder --mac dmg --x64`).\n\n'
  + 'Unsigned (ad-hoc) build: first launch needs right-click → Open, or `xattr -cr /Applications/Clodex.app`.';
const notVerified = (reasons) => ({
  FAKE_SANDBOX_EXIT: '4',
  FAKE_SANDBOX_LINE: `sandbox measurement: not verified (${reasons}); measured: Claude CLI 9.8.7 on 2031-02-03`,
});
const OVERRIDE = { CLODEX_RELEASE_UNMEASURED: '1' };
const readIn = (fx, f) => fs.readFileSync(path.join(fx.repo, f), 'utf-8');
const notesSeen = (fx) => fs.readFileSync(path.join(fx.state, 'notes-seen'), 'utf-8');
const undated = (text) => text.replace(/^(## 1\.0\.1 — )\d{4}-\d\d-\d\d/m, '$1DATE');
const checksOf = (res) => res.calls.match(/^sandbox-verify\.js.*$/gm) || [];
const countOf = (text, part) => text.split(part).length - 1;
const EXECUTABLE_LINE = 'Sandbox measurement: not verified for this release (executable). The seat sandbox was not measured with what this release ships and runs.';
const HARNESS_LAUNCH_LINE = 'Sandbox measurement: not verified for this release (harness, launch). The seat sandbox was not measured with what this release ships and runs.';

test('release: the measurement itself is only ever named in the refusal text, and the script runs nothing but its check', () => {
  const src = fs.readFileSync(SCRIPT, 'utf-8');
  const refusal = src.match(/\|\| die "\$line\nEither measure again \(node scripts\/sandbox-verify\.js run --yes --out <dir>, [^"]*"\n/);
  assert.ok(refusal, 'ENTER: the refusal text names the measurement');
  const rest = src.replace(refusal[0], '');
  assert.deepStrictEqual(rest.split('\n').filter((l) => /sandbox-verify/.test(l)).map((l) => l.trim()),
    ['line="$(node scripts/sandbox-verify.js check)" || rc=$?']);
});

for (const [what, env] of [['', {}], [' with CLODEX_RELEASE_UNMEASURED=1 set', OVERRIDE]]) {
  test(`release e2e: a sandbox measurement that matches${what} leaves the notes, the CHANGELOG, the record and the commit message without a mark`, ahead(async () => {
    const fx = releaseFixture();
    try {
      const res = await fx.run(env);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.strictEqual(notesSeen(fx), '\n- the pending change\n' + FOOTER);
      assert.strictEqual(fs.readFileSync(fx.kept, 'utf-8'), '\n- the pending change\n' + FOOTER);
      assert.strictEqual(undated(readIn(fx, 'CHANGELOG.md')),
        '# Changelog\n\n## Unreleased\n\n## 1.0.1 — DATE — Theme\n\n- the pending change\n\n## 1.0.0 — 2026-01-01\n');
      assert.strictEqual(readIn(fx, RECORD_FILE), recordText(MEASURED));
      assert.strictEqual(fx.g('log', '-1', '--format=%B').trim(), 'v1.0.1');
      assert.deepStrictEqual(checksOf(res), ['sandbox-verify.js check']);
    } finally { fx.cleanup(); }
  }));
}

async function refused(fx, env, told) {
  const head = fx.g('rev-parse', 'HEAD');
  const res = await fx.run(env);
  const label = `${JSON.stringify(env)}\n${res.stdout}${res.stderr}`;
  assert.strictEqual(res.status, 1, label);
  assert.deepStrictEqual(checksOf(res), ['sandbox-verify.js check'], label);
  assert.ok(res.stderr.includes(told), label);
  assert.doesNotMatch(res.calls, /^npm /m, label);
  assert.strictEqual(fx.g('rev-parse', 'HEAD'), head, label);
  assert.strictEqual(fx.g('tag').trim(), 'v1.0.0', label);
  assert.strictEqual(fx.g('status', '--porcelain'), '', label);
  return res;
}

for (const [what, rows] of [
  ['without the override, also in CI', [{}, { CI: '1' }]],
  ['with an override value other than 1', [
    { CLODEX_RELEASE_UNMEASURED: '0' }, { CLODEX_RELEASE_UNMEASURED: 'true' },
    { CLODEX_RELEASE_UNMEASURED: 'yes' }, { CLODEX_RELEASE_UNMEASURED: '' },
  ]],
]) {
  test(`release e2e: a sandbox measurement that does not match stops the preflight ${what}`, ahead(async () => {
    const fx = releaseFixture();
    try {
      for (const env of rows) {
        await refused(fx, { ...notVerified('executable'), RELEASE_LOG: path.join(fx.state, 'log'), ...env },
          'release: sandbox measurement: not verified (executable); measured: Claude CLI 9.8.7 on 2031-02-03\n'
          + 'Either measure again (node scripts/sandbox-verify.js run --yes --out <dir>, then commit the candidate through a ticket), '
          + 'or set CLODEX_RELEASE_UNMEASURED=1 to release anyway with the published notes and resources/sandbox-measurement.json marked as not verified.');
      }
    } finally { fx.cleanup(); }
  }));
}

for (const [what, env, told] of [
  ['exit 3 with a line', { FAKE_SANDBOX_EXIT: '3', FAKE_SANDBOX_LINE: 'aborted (executable)' }, 'the sandbox measurement check itself failed (exit 3): aborted (executable)\n'],
  ['exit 1 with a line', { FAKE_SANDBOX_EXIT: '1', FAKE_SANDBOX_LINE: MATCHES }, `the sandbox measurement check itself failed (exit 1): ${MATCHES}\n`],
  ['exit 4 with no line', { FAKE_SANDBOX_EXIT: '4', FAKE_SANDBOX_LINE: '' }, 'the sandbox measurement check itself failed (exit 4)\n'],
  ['exit 0 with no line', { FAKE_SANDBOX_EXIT: '0', FAKE_SANDBOX_LINE: '' }, 'the sandbox measurement check itself failed (exit 0)\n'],
]) {
  test(`release e2e: a sandbox measurement check that could not run (${what}) stops the preflight with and without the override`, ahead(async () => {
    const fx = releaseFixture();
    try {
      for (const over of [{}, OVERRIDE]) await refused(fx, { ...env, ...over }, told);
    } finally { fx.cleanup(); }
  }));
}

test('release e2e: a not-verified line that names no reason is refused with the override set', ahead(async () => {
  const fx = releaseFixture();
  try {
    await refused(fx, { FAKE_SANDBOX_EXIT: '4', FAKE_SANDBOX_LINE: 'not verified', ...OVERRIDE }, 'the sandbox measurement check named no reason: not verified');
  } finally { fx.cleanup(); }
}));

for (const row of [
  { source: 'the Unreleased section', reasons: 'executable', list: ['executable'], line: EXECUTABLE_LINE,
    rest: '\n- the pending change\n',
    changelog: `## 1.0.1 — DATE — Theme\n${EXECUTABLE_LINE}\n\n- the pending change\n\n## 1.0.0` },
  { source: 'an Unreleased section with no blank line under its heading', reasons: 'executable', list: ['executable'], line: EXECUTABLE_LINE,
    prepare: (fx) => {
      fs.writeFileSync(path.join(fx.repo, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n- tight change\n\n## 1.0.0 — 2026-01-01\n');
      fx.g('commit', '-qam', 'a tight section');
    },
    rest: '\n- tight change\n',
    changelog: `## 1.0.1 — DATE\n${EXECUTABLE_LINE}\n\n- tight change\n\n## 1.0.0` },
  { source: 'the commit subjects', reasons: 'harness, launch', list: ['harness', 'launch'], line: HARNESS_LAUNCH_LINE,
    prepare: (fx) => {
      fs.writeFileSync(path.join(fx.repo, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## 1.0.0 — 2026-01-01\n');
      fx.g('commit', '-qam', 'empty the section');
    },
    rest: "\n## What's changed\n\n- empty the section\n- work since v1.0.0\n" },
  { source: 'a notes file', reasons: 'harness, launch', list: ['harness', 'launch'], line: HARNESS_LAUNCH_LINE,
    notes: '# Hand-written\n\n- a hand-written note\n',
    rest: '\n# Hand-written\n\n- a hand-written note\n' },
]) {
  test(`release e2e: CLODEX_RELEASE_UNMEASURED=1 marks notes taken from ${row.source}, and the record in the release commit`, ahead(async () => {
    const fx = releaseFixture();
    try {
      if (row.prepare) row.prepare(fx);
      const args = ['patch'];
      if (row.notes) {
        args.push(path.join(fx.home, 'notes.md'));
        fs.writeFileSync(args[1], row.notes);
      }
      const before = readIn(fx, 'CHANGELOG.md');
      const res = await fx.run({ ...notVerified(row.reasons), ...OVERRIDE }, args);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.deepStrictEqual(checksOf(res), ['sandbox-verify.js check']);
      assert.strictEqual(countOf(res.stdout, '  marked resources/sandbox-measurement.json\n'), 1, res.stdout);
      assert.strictEqual(notesSeen(fx), `${row.line}\n${row.rest}${FOOTER}`);
      const changelog = undated(fx.g('show', 'v1.0.1:CHANGELOG.md'));
      if (row.changelog) {
        assert.ok(changelog.includes(row.changelog), changelog);
        assert.strictEqual(countOf(changelog, 'Sandbox measurement:'), 1, changelog);
      } else assert.strictEqual(changelog, before, 'a source that stamps no section leaves the CHANGELOG alone');
      const text = fx.g('show', `v1.0.1:${RECORD_FILE}`);
      assert.strictEqual(text, recordText({ ...MEASURED, unverifiedSince: { version: '1.0.1', reasons: row.list } }));
      assert.deepStrictEqual(validRecord(JSON.parse(text)), []);
      assert.ok(checkRecord(JSON.parse(text), {}).reasons.includes('marked-unverified'));
      assert.strictEqual(fx.g('status', '--porcelain'), '');
    } finally { fx.cleanup(); }
  }));
}

for (const [what, text, reasons] of [
  ['an already marked record', recordText({ ...MEASURED, unverifiedSince: { version: '0.9.0', reasons: ['launch'] } }), 'marked-unverified, executable'],
  ['a missing record', null, 'no-record'],
  ['an unreadable record', '{ not json\n', 'bad-record'],
]) {
  test(`release e2e: CLODEX_RELEASE_UNMEASURED=1 with ${what} marks the notes and leaves the record as it was`, ahead(async () => {
    const fx = releaseFixture();
    try {
      const file = path.join(fx.repo, RECORD_FILE);
      if (text === null) fs.rmSync(file); else fs.writeFileSync(file, text);
      fx.g('commit', '-qam', 'another record');
      const res = await fx.run({ ...notVerified(reasons), ...OVERRIDE });
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.doesNotMatch(res.stdout + res.stderr, /^\s*marked /m);
      assert.ok(notesSeen(fx).startsWith(`Sandbox measurement: not verified for this release (${reasons}). The seat sandbox was not measured with what this release ships and runs.\n\n- the pending change\n`), notesSeen(fx));
      if (text === null) assert.strictEqual(fs.existsSync(file), false);
      else assert.strictEqual(fx.g('show', `v1.0.1:${RECORD_FILE}`), text);
      assert.strictEqual(fx.g('status', '--porcelain'), '');
    } finally { fx.cleanup(); }
  }));
}

test('release e2e: an unmeasured release that dies at the build rolls the record back', ahead(async () => {
  const fx = releaseFixture();
  try {
    const res = await fx.run({ ...notVerified('executable'), ...OVERRIDE, FAKE_BUILD_FAIL: '1' });
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /marked resources\/sandbox-measurement\.json/, 'ENTER: the record was marked before the build');
    assert.strictEqual(readIn(fx, RECORD_FILE), recordText(MEASURED));
    assert.strictEqual(fx.g('status', '--porcelain'), '');
  } finally { fx.cleanup(); }
}));

const UNMEASURED_PUSH = { ...notVerified('executable'), ...OVERRIDE, FAKE_PUSH_FAIL: '1' };
const diedUnmeasured = () => diedAt('push, unmeasured', (fx) => fx.run(UNMEASURED_PUSH));
const diedUnmeasuredWithNotes = () => diedAt('push, unmeasured, notes file', (fx) => {
  fs.writeFileSync(path.join(fx.home, 'notes.md'), '- a hand-written note\n');
  return fx.run(UNMEASURED_PUSH, ['patch', path.join(fx.home, 'notes.md')]);
});
const diedUnmeasuredAtGh = () => diedAt('gh, unmeasured', (fx) => fx.run({ ...notVerified('executable'), ...OVERRIDE, FAKE_GH_CREATE: 'fail' }));
for (const [what, died, env, kept, body, step = 'push', diedOn = /^git push origin master$/m] of [
  ['with the variable set', diedUnmeasured, OVERRIDE, true, '- the pending change\n'],
  ['after a death at gh release create, with the variable unset', diedUnmeasuredAtGh, {}, true, '- the pending change\n', 'gh release', /^gh release create /m],
  ['with the variable unset', diedUnmeasured, {}, true, '- the pending change\n'],
  ['with the variable unset and no kept notes', diedUnmeasured, {}, false, '- the pending change\n\n'],
  ['from a notes file, with the variable unset and no kept notes', diedUnmeasuredWithNotes, {}, false, '- a hand-written note\n'],
]) {
  test(`release e2e: a resumed unmeasured release publishes the mark once and marks nothing again, ${what}`, ahead(async () => {
    const fx = await died();
    try {
      assert.strictEqual(fx.first.status, 1, 'ENTER: the first run dies');
      assert.match(fx.first.calls, diedOn, 'ENTER: after its commit');
      const head = fx.g('rev-parse', 'HEAD');
      if (!kept) fs.rmSync(fx.kept);
      const args = died === diedUnmeasuredWithNotes ? ['patch', path.join(fx.home, 'notes.md')] : ['patch'];
      const res = await fx.run({ ...notVerified('marked-unverified, executable'), ...env }, args);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.ok(res.stdout.includes(`resuming release v1.0.1 from the ${step} step`), res.stdout);
      assert.deepStrictEqual(checksOf(res), []);
      assert.strictEqual(notesSeen(fx), `${EXECUTABLE_LINE}\n\n${body}${FOOTER}`);
      assert.strictEqual(fx.g('rev-parse', 'HEAD'), head);
      assert.strictEqual(fx.g('status', '--porcelain'), '');
      assert.strictEqual(readIn(fx, RECORD_FILE), recordText({ ...MEASURED, unverifiedSince: { version: '1.0.1', reasons: ['executable'] } }));
    } finally { fx.cleanup(); }
  }));
}

test('release e2e: a commit that lands on a tagged HEAD during the smoke tests is not released without the sandbox measurement check', ahead(async () => {
  const fx = releaseFixture();
  try {
    fs.writeFileSync(path.join(fx.repo, 'scripts', 'inspector-probe.js'),
      `require('child_process').execFileSync(${JSON.stringify(REAL_GIT)}, ['commit', '-q', '--allow-empty', '-m', 'landed'], { timeout: 30000 });\n`);
    fx.g('commit', '-qam', 'a probe during which a commit lands');
    fx.g('tag', '-f', 'v1.0.0');
    const res = await fx.run(notVerified('harness'));
    assert.match(res.calls, /^npm run build:web$/m, 'ENTER: the tagged HEAD passed the preflight as a resume');
    assert.strictEqual(fx.g('log', '-1', '--format=%s').trim(), 'landed', 'ENTER: the commit landed');
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /release: sandbox measurement: not verified \(harness\)/);
    assert.doesNotMatch(res.calls, /^npm version /m);
  } finally { fx.cleanup(); }
}));

function landDuringSmokes(fx) {
  fs.writeFileSync(path.join(fx.repo, 'scripts', 'inspector-probe.js'),
    `require('child_process').execFileSync(${JSON.stringify(REAL_GIT)}, ['commit', '-q', '--allow-empty', '-m', 'landed'], { timeout: 30000 });\n`);
  fx.g('commit', '-qam', 'a probe during which a commit lands');
}
const landed = async (fx, first, then, env = {}) => {
  landDuringSmokes(fx);
  const res = await fx.run({ ...first, ...env, FAKE_SANDBOX_THEN: JSON.stringify(then) });
  assert.deepStrictEqual(checksOf(res), ['sandbox-verify.js check', 'sandbox-verify.js check'], res.stdout + res.stderr);
  return res;
};

test('release e2e: a measurement that stops matching with a commit landing during the smoke tests is refused', ahead(async () => {
  const fx = releaseFixture();
  try {
    const res = await landed(fx, {}, notVerified('harness'));
    assert.strictEqual(fx.g('log', '-1', '--format=%s').trim(), 'landed', res.stdout + res.stderr);
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /release: sandbox measurement: not verified \(harness\)/);
    assert.doesNotMatch(res.calls, /^npm version /m);
    assert.strictEqual(fx.g('tag').trim(), 'v1.0.0');
    assert.strictEqual(fx.g('status', '--porcelain'), '');
  } finally { fx.cleanup(); }
}));

for (const [what, first, then, line, list] of [
  ['matches, then exit 4 with harness', {}, notVerified('harness'),
    'Sandbox measurement: not verified for this release (harness). The seat sandbox was not measured with what this release ships and runs.', ['harness']],
  ['exit 4 with executable, then matches', notVerified('executable'), {}, null, null],
  ['exit 4 with executable, then exit 4 with harness, launch', notVerified('executable'), notVerified('harness, launch'),
    HARNESS_LAUNCH_LINE, ['harness', 'launch']],
]) {
  test(`release e2e: under the override the check of the landed commit decides the mark: ${what}`, ahead(async () => {
    const fx = releaseFixture();
    try {
      const res = await landed(fx, first, then, OVERRIDE);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      const message = fx.g('log', '-1', '--format=%B', 'v1.0.1');
      const changelog = fx.g('show', 'v1.0.1:CHANGELOG.md');
      const record = fx.g('show', `v1.0.1:${RECORD_FILE}`);
      if (line === null) {
        assert.doesNotMatch(notesSeen(fx) + changelog + message, /Sandbox measurement:/);
        assert.strictEqual(record, recordText(MEASURED));
      } else {
        assert.ok(notesSeen(fx).startsWith(`${line}\n`), notesSeen(fx));
        assert.strictEqual(countOf(notesSeen(fx), 'Sandbox measurement:'), 1, notesSeen(fx));
        assert.ok(changelog.includes(line), changelog);
        assert.strictEqual(message, `v1.0.1\n\n${line}\n\n`);
        assert.strictEqual(record, recordText({ ...MEASURED, unverifiedSince: { version: '1.0.1', reasons: list } }));
      }
    } finally { fx.cleanup(); }
  }));
}

const REAL_SED = execFileSync('bash', ['-c', 'command -v sed'], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf-8' }).trim();
const GNU_SED = [
  '#!/usr/bin/env bash',
  'echo "sed $*" >> "$FAKE_STATE/sed-calls"',
  'prev=""',
  'for a in "$@"; do',
  '  if [ "$prev" = -i ] && [ -z "$a" ]; then echo "sed: can\'t read the script as a file: No such file or directory" >&2; exit 2; fi',
  '  prev="$a"',
  'done',
  `exec ${JSON.stringify(REAL_SED)} "$@"`,
  '',
].join('\n');
const FAILING_SED = '#!/usr/bin/env bash\nprintf \'image:\\n\'\nexit 4\n';

const SYNC_PIN = (() => {
  const m = fs.readFileSync(SCRIPT, 'utf-8').match(/^sync_pin\(\) \{\n[\s\S]*?\n\}\n/m);
  assert.ok(m, 'sync_pin() was not found in release.sh');
  return m[0];
})();

function runSyncPin(sedBody) {
  const dir = mkTmpRoot('clodex-release-sed-');
  const bin = path.join(dir, 'bin');
  const file = path.join(dir, 'values.yaml');
  const before = 'image:\n  repository: ghcr.io/avirtual/clodex\n  tag: "1.0.0"\n';
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sed'), sedBody, { mode: 0o755 });
  fs.writeFileSync(file, before);
  fs.chmodSync(file, 0o640);
  const prog = 'set -euo pipefail\ndie() { printf \'%s\\n\' "$1" >&2; exit 1; }\nnote() { :; }\n'
    + `${SYNC_PIN}sync_pin values.yaml '^  tag: "[^"]+"$' '  tag: "1.0.1"'\necho SYNCED\n`;
  const res = spawnSyncBash(prog, { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_STATE: dir } });
  try {
    return {
      ...res, before,
      after: fs.readFileSync(file, 'utf-8'),
      mode: fs.statSync(file).mode & 0o777,
      leftovers: fs.readdirSync(dir).filter((f) => f !== 'bin' && f !== 'values.yaml' && f !== 'sed-calls'),
      sedCalls: fs.existsSync(path.join(dir, 'sed-calls')) ? fs.readFileSync(path.join(dir, 'sed-calls'), 'utf-8') : '',
    };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function spawnSyncBash(prog, opts) {
  try {
    return { status: 0, stdout: execFileSync('bash', ['-c', prog], { timeout: 30000, killSignal: 'SIGKILL', ...opts, encoding: 'utf-8', stdio: 'pipe' }), stderr: '' };
  } catch (e) { return { status: e.status, stdout: String(e.stdout), stderr: String(e.stderr) }; }
}

test('release sync_pin: under a GNU-shaped sed the pin is rewritten to the literal line, keeping the file mode', () => {
  const res = runSyncPin(GNU_SED);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.sedCalls, /^sed -E s\|/m, 'ENTER: the GNU-shaped fake ran the edit');
  assert.strictEqual(res.after, 'image:\n  repository: ghcr.io/avirtual/clodex\n  tag: "1.0.1"\n');
  assert.strictEqual(res.mode, 0o640);
  assert.deepStrictEqual(res.leftovers, []);
});

test('release sync_pin: a failing sed leaves the file intact and stops the script', () => {
  const res = runSyncPin(FAILING_SED);
  assert.strictEqual(res.status, 1);
  assert.doesNotMatch(res.stdout, /SYNCED/);
  assert.match(res.stderr, /deploy asset values\.yaml: sed failed; the file is unchanged/);
  assert.strictEqual(res.after, res.before);
  assert.strictEqual(res.mode, 0o640);
  assert.deepStrictEqual(res.leftovers, []);
});

test('release e2e: a GNU-shaped sed first on PATH still releases with every deploy pin at the new version', ahead(async () => {
  const fx = releaseFixture();
  try {
    fs.writeFileSync(path.join(fx.bin, 'sed'), GNU_SED, { mode: 0o755 });
    const res = await fx.run();
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(fs.readFileSync(path.join(fx.state, 'sed-calls'), 'utf-8'), /^sed -E s\|\^  tag:/m, 'ENTER: the fake sed ran the pin edit');
    const read = (f) => fs.readFileSync(path.join(fx.repo, f), 'utf-8');
    assert.strictEqual(read('cli/deploy/helm/clodex/values.yaml'), 'image:\n  tag: "1.0.1"\n');
    assert.strictEqual(read('cli/deploy/helm/clodex/Chart.yaml'), 'appVersion: "1.0.1"\n');
    assert.strictEqual(read('cli/deploy/clodex-fargate.yaml'), "Parameters:\n    Default: 'ghcr.io/avirtual/clodex:1.0.1'\n");
  } finally { fx.cleanup(); }
}));
