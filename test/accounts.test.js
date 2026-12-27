'use strict';
// accounts.test.js — t811. The registered-subscription registry
// (`~/.clodex/accounts.json`) and the mint recipe for the isolated
// CLAUDE_CONFIG_DIR each registered account spawns with.
//
// TWO PROPERTIES CARRY THE FEATURE and both are absences, so each is pinned
// against the shape that would silently break it:
//
//  1. The `default` account is IMPLICIT — never written to the file, always
//     first in list(). A default row that reached the file would be a second
//     source of truth for "where does an unconfigured seat's config live", and
//     it would go stale the moment the operator's home moved.
//  2. MINT IS IDEMPOTENT. add() calls it, the Preferences pane will call it
//     again, and a second mint that rewrote `.claude.json` would blow away the
//     onboarding marker and the credentials beside it. "Unchanged" is asserted
//     on inode+mtime, not on content: a rewrite with identical bytes is still a
//     rewrite and still races a running CLI.
//
// Everything runs against a tmp clodexHome AND a tmp claudeHome, injected —
// the module's deps are parameters precisely so a test never touches the
// operator's real ~/.claude.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createAccounts, modelOfArgs, modelSelects, effectiveModel, trustProjects, sweepAccountMove } = require('../accounts');
const { mkTmpRoot } = require('./lib/tmp-roots');

const DEFAULT_PROJECTS = {
  '/w/both': { hasTrustDialogAccepted: true, hasClaudeMdExternalIncludesApproved: true, lastCost: 3 },
  '/w/trusted': { hasTrustDialogAccepted: true, allowedTools: ['Bash(rm:*)'], mcpServers: { x: 1 } },
  '/w/untrusted': { hasTrustDialogAccepted: false, allowedTools: ['Bash(curl:*)'] },
};
const TRUSTED_LITERAL = {
  '/w/both': { hasTrustDialogAccepted: true, hasClaudeMdExternalIncludesApproved: true },
  '/w/trusted': { hasTrustDialogAccepted: true },
};

// A fake home with the shape the mint recipe reads: ~/.claude/{projects,
// skills,agents,commands}/ + settings.json, and the sibling ~/.claude.json the
// theme and the folder-trust answers are lifted from. `plugins` is DELIBERATELY
// absent — the dangling-link case has its own test and needs a claudeHome that
// is missing one.
function fixture({ withPlugins = false } = {}) {
  const root = mkTmpRoot('clx-accounts-');
  const clodexHome = path.join(root, 'clodex');
  const home = path.join(root, 'home');
  const claudeHome = path.join(home, '.claude');
  fs.mkdirSync(clodexHome, { recursive: true });
  for (const d of ['projects', 'skills', 'agents', 'commands', ...(withPlugins ? ['plugins'] : [])]) {
    fs.mkdirSync(path.join(claudeHome, d), { recursive: true });
  }
  fs.writeFileSync(path.join(claudeHome, 'settings.json'), '{"defaultMode":"acceptEdits"}\n');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ theme: 'light', projects: DEFAULT_PROJECTS }));
  const accounts = createAccounts({ fs, path, os: require('node:os'), clodexHome, claudeHome });
  return { root, clodexHome, claudeHome, accounts };
}

test('add/list/remove round trip, and the registry file is 0600', () => {
  const { accounts, clodexHome } = fixture();
  const row = accounts.add({ label: 'sub-2', email: 'b@example.com', plan: 'max', configDir: '/tmp/sub-2-dir' });
  assert.strictEqual(row.label, 'sub-2');
  assert.strictEqual(row.plan, 'max');
  assert.strictEqual(row.configDir, '/tmp/sub-2-dir');
  assert.ok(Number.isFinite(row.addedAt), 'addedAt is stamped');

  const listed = accounts.list();
  assert.deepStrictEqual(listed.map((a) => a.label), ['default', 'sub-2']);

  const file = path.join(clodexHome, 'accounts.json');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, 'the registry names config dirs — not world-readable');

  assert.strictEqual(accounts.remove('sub-2'), true);
  assert.deepStrictEqual(accounts.list().map((a) => a.label), ['default']);
  // Removing a label that is not there reports so rather than silently
  // succeeding — the IPC layer turns this false into an error string.
  assert.strictEqual(accounts.remove('sub-2'), false);
});

const storedRows = (clodexHome) => JSON.parse(fs.readFileSync(path.join(clodexHome, 'accounts.json'), 'utf8')).accounts;

test('update() changes plan and e-mail and nothing else on the stored row', () => {
  const { accounts, clodexHome } = fixture();
  accounts.add({ label: 'sub-2', email: 'b@example.com', plan: 'max', configDir: '/tmp/sub-2-dir' });
  accounts.add({ label: 'sub-3', plan: 'pro', configDir: '/tmp/sub-3-dir' });
  const [before, other] = storedRows(clodexHome);
  accounts.update('sub-2', { plan: 'team', email: 'c@example.com' });
  assert.deepStrictEqual(storedRows(clodexHome), [{ ...before, plan: 'team', email: 'c@example.com' }, other]);
  accounts.update('sub-2', { email: '' });
  assert.deepStrictEqual(storedRows(clodexHome), [{ ...before, plan: 'team', email: null }, other]);
});

test('update() refuses and leaves the registry byte-identical', () => {
  const { accounts } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/sub-2-dir' });
  const bytes = () => fs.readFileSync(accounts.registryFile, 'utf8');
  const start = bytes();
  for (const [label, patch, message] of [
    ['nope', { plan: 'pro' }, /unknown account "nope"/],
    ['default', { plan: 'pro' }, /implicit account/],
    ['sub-2', { plan: 'gold' }, /invalid plan/],
    ['sub-2', { label: 'sub-9' }, /only plan and email/],
    ['sub-2', { plan: 'pro', configDir: '/tmp/other' }, /only plan and email/],
  ]) {
    assert.throws(() => accounts.update(label, patch), message);
    assert.strictEqual(bytes(), start);
  }
});

test('update() will not move a keyed account off plan api until the key is cleared', () => {
  const { accounts, root } = fixture();
  accounts.add({ label: 'key-c', plan: 'api', configDir: path.join(root, 'key-c') });
  assert.deepStrictEqual(accounts.setApiKey('key-c', 'made-up-key'), { ok: true });
  const start = fs.readFileSync(accounts.registryFile, 'utf8');
  assert.throws(() => accounts.update('key-c', { plan: 'max' }), /clear the key first/);
  assert.strictEqual(fs.readFileSync(accounts.registryFile, 'utf8'), start);
  assert.strictEqual(accounts.update('key-c', { plan: 'api', email: 'k@example.com' }).email, 'k@example.com');
  accounts.clearApiKey('key-c');
  assert.strictEqual(accounts.update('key-c', { plan: 'max' }).plan, 'max');
});

test('update() never overwrites a registry it cannot read', () => {
  const { accounts, clodexHome, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/sub-2-dir' });
  const start = fs.readFileSync(accounts.registryFile, 'utf8');
  const locked = {
    ...fs,
    readFileSync: (file, ...rest) => {
      if (file === accounts.registryFile) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return fs.readFileSync(file, ...rest);
    },
  };
  const blind = createAccounts({ fs: locked, path, os: require('node:os'), clodexHome, claudeHome });
  assert.throws(() => blind.update('sub-2', { plan: 'pro' }), /could not be read/);
  assert.strictEqual(fs.readFileSync(accounts.registryFile, 'utf8'), start);
});

test('remove() drops the registry row and NEVER the minted dir', () => {
  const { accounts, clodexHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max' });
  const dir = path.join(clodexHome, 'accounts', 'sub-2');
  assert.ok(fs.existsSync(dir), 'ENTER: the mint happened — otherwise the survival below proves nothing');
  accounts.remove('sub-2');
  assert.ok(fs.existsSync(dir), 'the dir holds credentials the operator did not ask to destroy');
  assert.ok(fs.existsSync(path.join(dir, '.claude.json')), 'and its contents are untouched');
});

test('the label regex rejects a space, an uppercase letter and a leading hyphen', () => {
  const { accounts } = fixture();
  for (const bad of ['Sub 2', 'Sub-2', '-sub', 'sub_2', '']) {
    assert.throws(
      () => accounts.add({ label: bad, plan: 'max', configDir: '/tmp/x' }),
      /invalid account label/,
      `${JSON.stringify(bad)} must be refused`,
    );
  }
  // ENTER: a legal label goes through, so the throws above are the regex
  // biting and not add() being broken for every input.
  assert.ok(accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/x' }));
});

test('a duplicate label is rejected, and `default` cannot be added at all', () => {
  const { accounts } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/x' });
  assert.throws(() => accounts.add({ label: 'sub-2', plan: 'pro', configDir: '/tmp/y' }), /already exists/);
  assert.throws(() => accounts.add({ label: 'default', plan: 'max', configDir: '/tmp/z' }), /implicit account/);
  assert.deepStrictEqual(accounts.list().map((a) => a.label), ['default', 'sub-2']);
});

test('`custom` is reserved like `default`: add() and mint() refuse it and a hand-edited row is dropped on load', () => {
  const { accounts, clodexHome } = fixture();
  assert.throws(() => accounts.add({ label: 'custom', plan: 'max', configDir: '/tmp/c' }), /reserved/);
  assert.throws(() => accounts.mint('custom'), /invalid account label/);
  fs.mkdirSync(clodexHome, { recursive: true });
  fs.writeFileSync(path.join(clodexHome, 'accounts.json'), JSON.stringify({
    accounts: [
      { label: 'custom', configDir: '/tmp/c', plan: 'max' },
      { label: 'sub-2', configDir: '/tmp/x', plan: 'max' },
    ],
  }));
  assert.deepStrictEqual(accounts.list().map((a) => a.label), ['default', 'sub-2']);
});

test('`default` is always first in list() and is NEVER written to the file', () => {
  const { accounts, clodexHome, claudeHome } = fixture();
  accounts.add({ label: 'aaa-first-alphabetically', plan: 'max', configDir: '/tmp/x' });

  const listed = accounts.list();
  assert.strictEqual(listed[0].label, 'default', 'default leads even a label that sorts before it');
  assert.strictEqual(listed[0].configDir, claudeHome, 'and it points at claudeHome');

  // The FILE, not the list: this is the claim that default is implicit.
  const raw = JSON.parse(fs.readFileSync(path.join(clodexHome, 'accounts.json'), 'utf8'));
  assert.deepStrictEqual(raw.accounts.map((a) => a.label), ['aaa-first-alphabetically']);
  assert.ok(!JSON.stringify(raw).includes('"default"'), 'no default row reached the file');
});

test('a hand-written default row in the file is dropped on read, not honoured', () => {
  // The file is operator-editable, so "never written" is only half the rule —
  // a row that gets in some other way must not become a second default.
  const { accounts, clodexHome, claudeHome } = fixture();
  fs.mkdirSync(clodexHome, { recursive: true });
  fs.writeFileSync(path.join(clodexHome, 'accounts.json'), JSON.stringify({
    accounts: [{ label: 'default', configDir: '/somewhere/else', plan: 'max' }],
  }));
  const listed = accounts.list();
  assert.deepStrictEqual(listed.map((a) => a.label), ['default']);
  assert.strictEqual(listed[0].configDir, claudeHome, 'the implicit row wins; the forged one is gone');
});

test('mint: dir is 0700, .claude.json is the literal recipe, settings.json is byte-equal', () => {
  const { accounts, clodexHome, claudeHome } = fixture();
  const dir = accounts.mint('sub-2');
  assert.strictEqual(dir, path.join(clodexHome, 'accounts', 'sub-2'));
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700, 'the dir holds credentials');

  // The literal, asserted whole: `projects` carries the trust answers and
  // nothing else (the real ~/.claude.json is ~700KB of session state), and
  // `theme` is lifted from the operator's own file.
  const body = JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8'));
  assert.deepStrictEqual(body, { hasCompletedOnboarding: true, theme: 'light', projects: TRUSTED_LITERAL });

  assert.deepStrictEqual(
    fs.readFileSync(path.join(dir, 'settings.json')),
    fs.readFileSync(path.join(claudeHome, 'settings.json')),
    'settings.json is copied byte for byte',
  );
});

test('mint: theme falls back to dark when ~/.claude.json is unreadable', () => {
  const { accounts, claudeHome } = fixture();
  fs.writeFileSync(path.join(path.dirname(claudeHome), '.claude.json'), 'not json at all');
  const body = JSON.parse(fs.readFileSync(path.join(accounts.mint('sub-2'), '.claude.json'), 'utf8'));
  assert.strictEqual(body.theme, 'dark');
});

test('mint: the shared symlinks point at claudeHome — asserted on the readlink LITERALS', () => {
  const { accounts, claudeHome } = fixture({ withPlugins: true });
  const dir = accounts.mint('sub-2');
  // The literal target, not a resolved realpath: a link written relative, or to
  // the account dir's own copy, would still resolve to a real directory and
  // pass a mere existsSync.
  for (const name of ['projects', 'plugins', 'skills', 'agents', 'commands']) {
    const link = path.join(dir, name);
    assert.ok(fs.lstatSync(link).isSymbolicLink(), `${name} is a symlink, not a copied dir`);
    assert.strictEqual(fs.readlinkSync(link), path.join(claudeHome, name), `${name} points into claudeHome`);
  }
});

test('mint: a name missing from claudeHome is SKIPPED, leaving no dangling link', () => {
  // withPlugins:false — the CLI reads a dangling symlink as a present-but-broken
  // directory, which is worse than an absent one.
  const { accounts } = fixture({ withPlugins: false });
  const dir = accounts.mint('sub-2');
  const link = path.join(dir, 'plugins');
  assert.strictEqual(fs.existsSync(link), false, 'no plugins entry at all');
  assert.throws(() => fs.lstatSync(link), /ENOENT/, 'not even a broken one');
  // ENTER: the other four DID get linked, so the absence above is the skip and
  // not a mint that linked nothing.
  assert.ok(fs.lstatSync(path.join(dir, 'projects')).isSymbolicLink());
});

test('mint is idempotent: a second mint changes no inode and no mtime', async () => {
  const { accounts } = fixture({ withPlugins: true });
  const dir = accounts.mint('sub-2');
  const files = ['.claude.json', 'settings.json', 'projects', 'plugins'];
  const before = files.map((f) => {
    const st = fs.lstatSync(path.join(dir, f));
    return { f, ino: st.ino, mtime: st.mtimeMs };
  });
  // A rewrite inside the same millisecond would show an unchanged mtime, so the
  // clock has to move before the second mint for that half to mean anything.
  await new Promise((r) => setTimeout(r, 12));

  const again = accounts.mint('sub-2');
  assert.strictEqual(again, dir, 'the existing dir is reused, not re-derived');
  const after = files.map((f) => {
    const st = fs.lstatSync(path.join(dir, f));
    return { f, ino: st.ino, mtime: st.mtimeMs };
  });
  assert.deepStrictEqual(after, before, 'a second mint rewrote nothing — .claude.json holds the onboarding marker');
});

test('mint leaves an EDITED .claude.json alone (the login it carries survives)', () => {
  const { accounts } = fixture();
  const dir = accounts.mint('sub-2');
  const file = path.join(dir, '.claude.json');
  fs.writeFileSync(file, JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', oauthAccount: 'live' }));
  accounts.mint('sub-2');
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).oauthAccount, 'live');
});

test('resync re-copies settings.json over an edited one; mint alone does not', () => {
  const { accounts, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max' });
  const dest = path.join(accounts.configDirFor('sub-2'), 'settings.json');
  fs.writeFileSync(dest, '{"defaultMode":"plan"}\n');

  accounts.mint('sub-2');
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), '{"defaultMode":"plan"}\n', 'mint does not clobber');

  assert.deepStrictEqual(accounts.resync('sub-2'), { ok: true, copied: true, trusted: 2, keyKept: false });
  assert.deepStrictEqual(fs.readFileSync(dest), fs.readFileSync(path.join(claudeHome, 'settings.json')));
});

test('resync keeps a keyed account\'s own API key and refreshes the rest, at 0600', () => {
  const { accounts, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'api' });
  const dest = path.join(accounts.configDirFor('sub-2'), 'settings.json');
  fs.writeFileSync(dest, '{"defaultMode":"plan","env":{"FOO":"old","ANTHROPIC_API_KEY":"sk-own-key"}}\n', { mode: 0o644 });
  fs.writeFileSync(path.join(claudeHome, 'settings.json'), '{"defaultMode":"acceptEdits","env":{"BAR":"new","ANTHROPIC_API_KEY":"sk-default-key"}}\n');

  assert.deepStrictEqual(accounts.resync('sub-2'), { ok: true, copied: true, trusted: 2, keyKept: true });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(dest, 'utf8')), {
    defaultMode: 'acceptEdits',
    env: { BAR: 'new', ANTHROPIC_API_KEY: 'sk-own-key' },
  });
  assert.strictEqual(fs.statSync(dest).mode & 0o777, 0o600);
});

test('resync refuses a keyed account when the default settings.json is not a JSON object, leaving the file alone', () => {
  const { accounts, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'api' });
  const dest = path.join(accounts.configDirFor('sub-2'), 'settings.json');
  const own = '{"defaultMode":"plan","env":{"ANTHROPIC_API_KEY":"sk-own-key"}}\n';
  fs.writeFileSync(dest, own, { mode: 0o600 });
  fs.writeFileSync(path.join(claudeHome, 'settings.json'), '{"defaultMode": garbled');

  assert.deepStrictEqual(accounts.resync('sub-2'), {
    ok: false,
    error: 'default settings.json is not a JSON object; the account key would be lost',
  });
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), own);
  assert.strictEqual(fs.statSync(dest).mode & 0o777, 0o600);
});

test('resync never imports the default settings.json API key into a keyless account', () => {
  const { accounts, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max' });
  const dest = path.join(accounts.configDirFor('sub-2'), 'settings.json');
  fs.writeFileSync(path.join(claudeHome, 'settings.json'), '{"defaultMode":"acceptEdits","env":{"BAR":"new","ANTHROPIC_API_KEY":"sk-default-key"}}\n');

  assert.deepStrictEqual(accounts.resync('sub-2'), { ok: true, copied: true, trusted: 2, keyKept: false });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(dest, 'utf8')), { defaultMode: 'acceptEdits', env: { BAR: 'new' } });
  assert.strictEqual(accounts.hasApiKey('sub-2'), false);
  assert.strictEqual(fs.statSync(dest).mode & 0o777, 0o600);
});

test('trustProjects: only the trusted entries, only the trust keys', () => {
  const got = trustProjects({ projects: DEFAULT_PROJECTS });
  // ENTER: the untrusted project WAS in the input, so its absence is a filter
  // and not an empty read.
  assert.deepStrictEqual(Object.keys(DEFAULT_PROJECTS), ['/w/both', '/w/trusted', '/w/untrusted']);
  assert.deepStrictEqual(got, TRUSTED_LITERAL);
  assert.strictEqual(JSON.stringify(got).includes('allowedTools'), false, 'permissions are the new account\'s own');
  assert.deepStrictEqual(trustProjects(null), {});
  assert.deepStrictEqual(trustProjects({ projects: { '/w': 'not an object' } }), {});
});

test('resync MERGES trust into the account\'s own projects, keeping every other key', () => {
  const { accounts } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max' });
  const file = path.join(accounts.configDirFor('sub-2'), '.claude.json');
  // The account's own accumulated state: one project it has worked in, with a
  // session stat and a permission the default account must not dictate.
  fs.writeFileSync(file, JSON.stringify({
    hasCompletedOnboarding: true,
    oauthAccount: 'live',
    projects: { '/w/both': { lastCost: 1, allowedTools: ['Bash(ls:*)'] } },
  }));

  assert.deepStrictEqual(accounts.resync('sub-2'), { ok: true, copied: true, trusted: 2, keyKept: false });

  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(body.oauthAccount, 'live', 'the login the dir carries survived');
  assert.deepStrictEqual(body.projects, {
    '/w/both': {
      lastCost: 1,
      allowedTools: ['Bash(ls:*)'],
      hasTrustDialogAccepted: true,
      hasClaudeMdExternalIncludesApproved: true,
    },
    '/w/trusted': { hasTrustDialogAccepted: true },
  });
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, 'the file names every folder the operator works in');
  assert.strictEqual(fs.existsSync(`${file}.tmp`), false, 'the atomic write renamed its tmp away');
});

test('resync leaves an unparseable account .claude.json alone rather than rewriting it', () => {
  // Rewriting it would drop the credentials beside the corruption; a zero count
  // is how the caller learns nothing was carried.
  const { accounts } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max' });
  const file = path.join(accounts.configDirFor('sub-2'), '.claude.json');
  fs.writeFileSync(file, 'not json at all');
  assert.deepStrictEqual(accounts.resync('sub-2'), { ok: true, copied: true, trusted: 0, keyKept: false });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'not json at all');
});

test('resync refuses an unknown label and the default account', () => {
  const { accounts } = fixture();
  assert.deepStrictEqual(accounts.resync('nope'), { ok: false, error: 'unknown account "nope"' });
  assert.strictEqual(accounts.resync('default').ok, false, 'default IS the source it would copy from');
});

test('add() with no configDir mints one; with a configDir it mints nothing', () => {
  const { accounts, clodexHome } = fixture();
  const minted = accounts.add({ label: 'sub-2', plan: 'max' });
  assert.strictEqual(minted.configDir, path.join(clodexHome, 'accounts', 'sub-2'));
  assert.ok(fs.existsSync(path.join(minted.configDir, '.claude.json')));

  const byo = accounts.add({ label: 'sub-3', plan: 'max', configDir: '/tmp/byo-dir' });
  assert.strictEqual(byo.configDir, '/tmp/byo-dir');
  assert.strictEqual(fs.existsSync(path.join(clodexHome, 'accounts', 'sub-3')), false, 'a supplied dir is adopted, not minted over');
});

test('add() refuses a relative configDir and an unknown plan', () => {
  const { accounts } = fixture();
  assert.throws(() => accounts.add({ label: 'sub-2', plan: 'max', configDir: 'relative/dir' }), /must be absolute/);
  assert.throws(() => accounts.add({ label: 'sub-2', plan: 'enterprise', configDir: '/tmp/x' }), /invalid plan/);
});

test('labelFor: claudeHome → default, a registered dir → its label, a foreign dir → its basename', () => {
  const { accounts, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/registered-2' });

  assert.strictEqual(accounts.labelFor(claudeHome), 'default');
  assert.strictEqual(accounts.labelFor(`${claudeHome}/`), 'default', 'a trailing slash is the same dir');
  assert.strictEqual(accounts.labelFor('/tmp/registered-2'), 'sub-2');
  // The fallback is what keeps an operator who typed CLAUDE_CONFIG_DIR by hand
  // legible on the sidebar instead of mislabelled `default`.
  assert.strictEqual(accounts.labelFor('/Users/someone/sub-9'), 'sub-9');
  assert.strictEqual(accounts.labelFor(''), null);
  assert.strictEqual(accounts.labelFor(null), null);
});

test('configDirFor: default → claudeHome, registered → its dir, unknown → null', () => {
  const { accounts, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/registered-2' });
  assert.strictEqual(accounts.configDirFor('default'), claudeHome);
  assert.strictEqual(accounts.configDirFor('sub-2'), '/tmp/registered-2');
  assert.strictEqual(accounts.configDirFor('nope'), null);
});

test('modelOfArgs reads all three spellings and ignores a --model after the first', () => {
  assert.strictEqual(modelOfArgs(['--model', 'claude-fable-5-1']), 'claude-fable-5-1');
  assert.strictEqual(modelOfArgs(['--model=claude-opus-5']), 'claude-opus-5');
  assert.strictEqual(modelOfArgs(['-m', 'fable']), 'fable');
  assert.strictEqual(modelOfArgs(['--dangerously-skip-permissions']), '');
  assert.strictEqual(modelOfArgs([]), '');
  assert.strictEqual(modelOfArgs(null), '');
  // A trailing --model with no value is not a model.
  assert.strictEqual(modelOfArgs(['--model']), '');
});

test('modelSelects: `fable` matches a dated claude-fable-* id in BOTH directions', () => {
  assert.strictEqual(modelSelects('claude-fable-5-1', 'fable'), true);
  assert.strictEqual(modelSelects('fable', 'claude-fable-5-1'), true);
  assert.strictEqual(modelSelects('claude-fable-5-1', 'claude-fable-5-1'), true);
  // The alias must not spill onto the models that stay on the old account —
  // that spill would move every seat, which is the failure the whole ticket
  // exists to avoid.
  assert.strictEqual(modelSelects('claude-opus-5', 'fable'), false);
  assert.strictEqual(modelSelects('fable', 'claude-opus-5'), false);
  assert.strictEqual(modelSelects('', 'fable'), false);
  assert.strictEqual(modelSelects('fable', ''), false);
  // A prefix that merely starts the same is a different model, not a fable.
  assert.strictEqual(modelSelects('claude-fabulous-1', 'fable'), false);
});

// --- t812 riders -------------------------------------------------------------

test('save() NEVER writes the registry in place — it writes elsewhere and RENAMES', () => {
  // The claim is about the moment DURING the write, which no after-the-fact
  // check can see: "no .tmp left behind" and "the content is right" are both
  // satisfied by a plain writeFileSync onto the registry, and that shape is
  // exactly the bug — writeFileSync truncates first, so a crash between the
  // truncate and the last byte leaves a partial file, load()'s JSON.parse catch
  // turns it into an EMPTY list, and every registered account is silently gone.
  // So the pin is on the fs CALLS: the registry path may only ever appear as a
  // rename destination.
  const { clodexHome, claudeHome } = fixture();
  const calls = [];
  const spyFs = new Proxy(fs, {
    get(t, prop) {
      const v = t[prop];
      if (prop !== 'writeFileSync' && prop !== 'renameSync') return v;
      return (...args) => { calls.push({ op: prop, to: args[prop === 'renameSync' ? 1 : 0], from: args[0] }); return v.apply(t, args); };
    },
  });
  const accounts = createAccounts({ fs: spyFs, path, os: require('node:os'), clodexHome, claudeHome });
  const file = path.join(clodexHome, 'accounts.json');

  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/registered-2' });
  const writes = calls.filter((c) => c.op === 'writeFileSync' && c.to === file);
  assert.deepStrictEqual(writes, [], 'the registry is never the target of a direct write');
  const renames = calls.filter((c) => c.op === 'renameSync' && c.to === file);
  assert.strictEqual(renames.length, 1, 'it is published by exactly one rename');
  assert.strictEqual(renames[0].from, `${file}.tmp`, 'from the scratch file beside it');
  // ENTER: the spy really did see the scratch write, so the assertions above are
  // about WHERE the bytes went and not about an fs that was never called.
  assert.ok(
    calls.some((c) => c.op === 'writeFileSync' && c.to === `${file}.tmp`),
    'the content was written to the scratch path first',
  );

  // And the aftermath is still correct: renamed away, right content, right mode.
  assert.strictEqual(fs.existsSync(`${file}.tmp`), false, 'the scratch file does not survive');
  const obj = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.deepStrictEqual(obj.accounts.map((a) => a.label), ['sub-2']);
  assert.strictEqual(obj.accounts[0].configDir, '/tmp/registered-2');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, 'the mode survives the rename');

  // A SECOND save, now OVER an existing registry — the case the direct write
  // actually destroys, since the first one only ever created the file.
  calls.length = 0;
  accounts.add({ label: 'sub-3', plan: 'pro', configDir: '/tmp/registered-3' });
  assert.deepStrictEqual(
    calls.filter((c) => c.op === 'writeFileSync' && c.to === file), [],
    'still no in-place write when the registry already exists',
  );
  assert.deepStrictEqual(
    JSON.parse(fs.readFileSync(file, 'utf-8')).accounts.map((a) => a.label),
    ['sub-2', 'sub-3'],
  );
});

test('save(): a write that FAILS leaves the previous registry readable, not truncated', () => {
  // The failure the rename exists for, driven rather than described. The scratch
  // write throws (a full disk); the registry on disk must be exactly what the
  // last successful save left, because nothing touched it.
  const { clodexHome, claudeHome } = fixture();
  const file = path.join(clodexHome, 'accounts.json');
  let boom = false;
  const flakyFs = new Proxy(fs, {
    get(t, prop) {
      if (prop !== 'writeFileSync') return t[prop];
      return (...args) => {
        if (boom && String(args[0]).startsWith(file)) throw new Error('ENOSPC: no space left on device');
        return t.writeFileSync(...args);
      };
    },
  });
  const accounts = createAccounts({ fs: flakyFs, path, os: require('node:os'), clodexHome, claudeHome });
  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/registered-2' });
  const before = fs.readFileSync(file, 'utf-8');

  boom = true;
  assert.throws(() => accounts.add({ label: 'sub-3', plan: 'pro', configDir: '/tmp/registered-3' }), /ENOSPC/);
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), before, 'the registry is byte-identical — the failed save never reached it');
  assert.deepStrictEqual(accounts.list().map((a) => a.label), ['default', 'sub-2'], 'and it still parses');
});

test('labelResolver(): one registry read answers many dirs, with labelFor\'s answers', () => {
  const { accounts, claudeHome } = fixture();
  accounts.add({ label: 'sub-2', plan: 'max', configDir: '/tmp/registered-2' });
  const resolve = accounts.labelResolver();
  assert.strictEqual(resolve(claudeHome), 'default');
  assert.strictEqual(resolve('/tmp/registered-2'), 'sub-2');
  assert.strictEqual(resolve('/Users/someone/sub-9'), 'sub-9');
  assert.strictEqual(resolve(''), null);

  // The point of the resolver is that the file is read ONCE. Deleting the
  // registry after it is built must not change its answers — a per-call
  // labelFor would start saying `registered-2` (the basename fallback) here.
  fs.rmSync(path.join(accounts.registryFile));
  assert.strictEqual(resolve('/tmp/registered-2'), 'sub-2', 'the map was built up front');
  assert.strictEqual(accounts.labelFor('/tmp/registered-2'), 'registered-2', 'ENTER: labelFor really does re-read');
});

// --- t816: the EFFECTIVE model ------------------------------------------------
//
// A seat with no `--model` flag is not model-less: it runs whatever its config
// dir's settings.json names, and that is the shape the operator's own seats
// have. Selecting on the flag alone silently skipped them while reporting a
// reason ("model fable not selected") that read like a deliberate exclusion.

test('settingsModelResolver(): the `model` key of a dir\'s settings.json, memoized per dir', () => {
  const { accounts, clodexHome, claudeHome } = fixture();
  const sub = path.join(clodexHome, 'accounts', 'sub-2');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'settings.json'), JSON.stringify({ model: 'claude-fable-5-1[1m]' }));
  fs.writeFileSync(path.join(claudeHome, 'settings.json'), JSON.stringify({ model: 'claude-opus-5' }));

  const resolve = accounts.settingsModelResolver();
  assert.strictEqual(resolve(sub), 'claude-fable-5-1[1m]');
  // The empty dir is the DEFAULT account: a seat carrying no CLAUDE_CONFIG_DIR
  // runs out of ~/.claude, so '' must not mean "no model".
  assert.strictEqual(resolve(''), 'claude-opus-5');
  assert.strictEqual(resolve('/nope/missing'), '', 'an unreadable settings.json is no model, not a throw');

  // Read at most once per dir: the sweep asks for the same dir once per seat on
  // it, and a per-seat read would be one stat+parse per row.
  fs.writeFileSync(path.join(sub, 'settings.json'), JSON.stringify({ model: 'claude-haiku-5' }));
  assert.strictEqual(resolve(sub), 'claude-fable-5-1[1m]', 'the memo answered, not the file');
  assert.strictEqual(
    accounts.settingsModelResolver()(sub), 'claude-haiku-5',
    'ENTER: a FRESH resolver really does re-read — the line above was a memo hit, not a dead file',
  );
});

test('settingsModelResolver(): a settings.json with no `model` key, and a non-string one, are both \'\'', () => {
  const { accounts, claudeHome } = fixture();
  // fixture()'s settings.json is `{"defaultMode":"acceptEdits"}` — a real file,
  // parsed fine, with no model in it.
  assert.strictEqual(accounts.settingsModelResolver()(claudeHome), '');
  fs.writeFileSync(path.join(claudeHome, 'settings.json'), JSON.stringify({ model: { id: 'opus' } }));
  assert.strictEqual(accounts.settingsModelResolver()(claudeHome), '');
  fs.writeFileSync(path.join(claudeHome, 'settings.json'), 'not json at all');
  assert.strictEqual(accounts.settingsModelResolver()(claudeHome), '');
});

test('effectiveModel: flag > ANTHROPIC_MODEL > settings.json', () => {
  const settingsModelFor = (dir) => (dir === '/minted/sub-2' ? 'claude-fable-5-1[1m]' : 'claude-opus-5');
  const of = (entry) => effectiveModel(entry, { settingsModelFor });

  assert.strictEqual(of({ extraArgs: ['--model', 'claude-opus-5'], env: { CLAUDE_CONFIG_DIR: '/minted/sub-2' } }), 'claude-opus-5');
  assert.strictEqual(of({ extraArgs: ['--dangerously-skip-permissions'], env: { CLAUDE_CONFIG_DIR: '/minted/sub-2' } }), 'claude-fable-5-1[1m]');
  // flag > ANTHROPIC_MODEL > settings.json: the env var is what the CLI runs
  // when there is no flag, so settings.json must not answer over it.
  assert.strictEqual(of({ extraArgs: [], env: { ANTHROPIC_MODEL: 'claude-haiku-5', CLAUDE_CONFIG_DIR: '/minted/sub-2' } }), 'claude-haiku-5');
  assert.strictEqual(of({ extraArgs: ['--model', 'claude-opus-5'], env: { ANTHROPIC_MODEL: 'claude-haiku-5' } }), 'claude-opus-5');
  // No env → the default account's settings.json, which the resolver reaches
  // through the empty dir.
  assert.strictEqual(of({ extraArgs: [] }), 'claude-opus-5');
  // The dir read is the seat's CURRENT account, not the one it was minted on: a
  // minted dir copies settings.json once and drifts from then on.
  assert.strictEqual(of({ extraArgs: [], env: { CLAUDE_CONFIG_DIR: '/minted/sub-2' } }), 'claude-fable-5-1[1m]');

  // No persisted entry at all is NOT "on the default account": there is no
  // respawn recipe to read a config dir out of, so it stays unselectable rather
  // than inheriting ~/.claude's model and being swept into a move.
  assert.strictEqual(effectiveModel(null, { settingsModelFor }), '');
  assert.strictEqual(effectiveModel({ extraArgs: [] }), '', 'no resolver → the flag alone, never a throw');
});

// The sweep's selection, as a table. It lives here rather than beside the other
// sweepAccountMove scenarios in accounts-ipc.test.js because the claim is about
// effectiveModel above, not about the sweep's restart bookkeeping.
test('sweep selects on the EFFECTIVE model: flag, else the config dir\'s settings.json', async () => {
  const rows = [
    { name: 'flag-fable', extraArgs: ['--model', 'claude-fable-5-1[1m]'], settings: 'claude-opus-5', moves: true },
    { name: 'settings-fable', extraArgs: [], settings: 'claude-fable-5-1[1m]', moves: true },
    { name: 'no-model-anywhere', extraArgs: [], settings: '', moves: false,
      reason: 'model fable not selected (no --model flag and no settings.json model)' },
    { name: 'flag-opus', extraArgs: ['--model', 'claude-opus-5'], settings: 'fable', moves: false,
      reason: 'model fable not selected' },
  ];
  // Each row gets its OWN config dir, so `settings` is a per-seat literal and
  // the resolver is keyed the way the real one is.
  const entries = {};
  const settings = {};
  for (const r of rows) {
    entries[r.name] = { extraArgs: r.extraArgs, env: { CLAUDE_CONFIG_DIR: `/minted/${r.name}` } };
    settings[`/minted/${r.name}`] = r.settings;
  }
  const restarted = [];
  const res = await sweepAccountMove({
    model: 'fable',
    label: 'sub-2',
    liveSessions: rows.map((r) => ({ name: r.name, type: 'claude', activityState: 'idle' })),
    getEntry: (n) => entries[n],
    configDirFor: () => '/minted/sub-2',
    settingsModelFor: (dir) => settings[dir] || '',
    applyArgs: async (name) => { restarted.push(name); return { ok: true, restarted: true }; },
  });

  assert.deepStrictEqual(res.moved, ['flag-fable', 'settings-fable']);
  // ENTER, and the whole ticket: the seat with no --model flag, running fable
  // through settings.json, is the one the flag-only sweep reported as "model
  // fable not selected" and left behind.
  assert.ok(res.moved.includes('settings-fable'), 'the unpinned fable seat moved');
  assert.deepStrictEqual(res.skipped, rows.filter((r) => !r.moves).map((r) => ({ name: r.name, reason: r.reason })));
  assert.deepStrictEqual(restarted, ['flag-fable', 'settings-fable'], 'and only those two PTYs were killed');
});

test('add: a dangling settings.json symlink in claudeHome is skipped, and the account is still registered', () => {
  const { accounts, claudeHome } = fixture();
  fs.rmSync(path.join(claudeHome, 'settings.json'));
  fs.symlinkSync('/nonexistent-clx', path.join(claudeHome, 'settings.json'));
  assert.ok(fs.lstatSync(path.join(claudeHome, 'settings.json')).isSymbolicLink());
  accounts.add({ label: 'sub-2' });
  assert.deepStrictEqual(accounts.list().map((a) => a.label), ['default', 'sub-2']);
  assert.strictEqual(fs.existsSync(path.join(accounts.configDirFor('sub-2'), 'settings.json')), false);
});

test('mint: a claudeHome entry that is itself a dangling symlink is skipped like a missing one', () => {
  const { accounts, claudeHome } = fixture({ withPlugins: false });
  fs.symlinkSync('/nonexistent-clx', path.join(claudeHome, 'plugins'));
  const dir = accounts.mint('sub-2');
  assert.ok(fs.lstatSync(path.join(dir, 'projects')).isSymbolicLink());
  assert.throws(() => fs.lstatSync(path.join(dir, 'plugins')), /ENOENT/);
});

const KEY = 'sk-ant-api03-TESTKEYliteral_0123456789';
const settingsOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'));

test('setApiKey writes env.ANTHROPIC_API_KEY into the account settings.json, keeps the rest, at 0600, and returns only ok', () => {
  const { accounts, root } = fixture();
  const dir = path.join(root, 'acct-api');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ model: 'opus', env: { FOO: 'bar' } }), { mode: 0o644 });
  accounts.add({ label: 'api-1', plan: 'api', configDir: dir });
  const res = accounts.setApiKey('api-1', KEY);
  assert.deepStrictEqual(res, { ok: true });
  assert.deepStrictEqual(settingsOf(dir), { model: 'opus', env: { FOO: 'bar', ANTHROPIC_API_KEY: KEY } });
  assert.strictEqual(fs.statSync(path.join(dir, 'settings.json')).mode & 0o777, 0o600);
  assert.strictEqual(accounts.hasApiKey('api-1'), true);
});

test('setApiKey creates settings.json when the dir has none', () => {
  const { accounts, root } = fixture();
  const dir = path.join(root, 'acct-empty');
  accounts.add({ label: 'api-2', plan: 'api', configDir: dir });
  assert.deepStrictEqual(accounts.setApiKey('api-2', KEY), { ok: true });
  assert.deepStrictEqual(settingsOf(dir), { env: { ANTHROPIC_API_KEY: KEY } });
  assert.strictEqual(fs.statSync(path.join(dir, 'settings.json')).mode & 0o777, 0o600);
});

test('setApiKey refuses default, an account aliasing ~/.claude, unknown labels, and bad keys — writing nothing', () => {
  const { accounts, root, claudeHome } = fixture();
  const dir = path.join(root, 'acct-x');
  accounts.add({ label: 'api-3', plan: 'api', configDir: dir });
  accounts.add({ label: 'alias', plan: 'api', configDir: claudeHome });
  const before = fs.readFileSync(path.join(claudeHome, 'settings.json'), 'utf-8');
  for (const [label, key] of [
    ['default', KEY],
    ['alias', KEY],
    ['nope', KEY],
    ['api-3', ''],
    ['api-3', 'sk-ant has space'],
    ['api-3', 'sk-ant-trailing\n'],
    ['api-3', 'x'.repeat(513)],
    ['api-3', 42],
  ]) {
    const r = accounts.setApiKey(label, key);
    assert.strictEqual(r.ok, false, `${label}/${String(key).slice(0, 12)} must be refused`);
    assert.ok(!String(r.error).includes('sk-ant'), 'the refusal never echoes the key');
  }
  assert.strictEqual(fs.readFileSync(path.join(claudeHome, 'settings.json'), 'utf-8'), before, 'the real ~/.claude settings are untouched');
  assert.strictEqual(fs.existsSync(path.join(dir, 'settings.json')), false);
  assert.deepStrictEqual(accounts.setApiKey('api-3', 'x'.repeat(512)), { ok: true }, 'ENTER: 512 is the inclusive bound');
});

test('setApiKey refuses to replace a settings.json that is not a JSON object', () => {
  const { accounts, root } = fixture();
  const dir = path.join(root, 'acct-bad');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), '{ "model": "opus", ');
  accounts.add({ label: 'api-4', plan: 'api', configDir: dir });
  assert.strictEqual(accounts.setApiKey('api-4', KEY).ok, false);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8'), '{ "model": "opus", ');
});

test('clearApiKey drops only the key; hasApiKey follows it', () => {
  const { accounts, root } = fixture();
  const dir = path.join(root, 'acct-clear');
  accounts.add({ label: 'api-5', plan: 'api', configDir: dir });
  assert.strictEqual(accounts.hasApiKey('api-5'), false);
  accounts.setApiKey('api-5', KEY);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ...settingsOf(dir), model: 'opus', env: { ...settingsOf(dir).env, FOO: 'bar' } }));
  assert.deepStrictEqual(accounts.clearApiKey('api-5'), { ok: true });
  assert.deepStrictEqual(settingsOf(dir), { model: 'opus', env: { FOO: 'bar' } });
  assert.strictEqual(accounts.hasApiKey('api-5'), false);
  assert.strictEqual(accounts.clearApiKey('default').ok, false);
  assert.strictEqual(accounts.hasApiKey('nope'), false);
});

test('list() rows carry an apiKey boolean and never the key string, and the registry never stores it', () => {
  const { accounts, root, clodexHome } = fixture();
  accounts.add({ label: 'api-6', plan: 'api', configDir: path.join(root, 'acct-6') });
  accounts.add({ label: 'api-7', plan: 'api', configDir: path.join(root, 'acct-7') });
  accounts.setApiKey('api-6', KEY);
  const rows = accounts.list();
  assert.deepStrictEqual(rows.map((r) => [r.label, r.apiKey]), [['default', false], ['api-6', true], ['api-7', false]]);
  assert.ok(!JSON.stringify(rows).includes(KEY), 'no list row carries the key literal');
  assert.ok(!fs.readFileSync(path.join(clodexHome, 'accounts.json'), 'utf-8').includes('apiKey'), 'the boolean is derived, never persisted');
});
