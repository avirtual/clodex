'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pinFile } = require('../src/pin-file');
const contexts = require('../src/contexts');

const PIN = {
  keyType: 'ssh-ed25519',
  blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U',
  host: 'box.example',
  user: 'user',
  port: 22,
};
const NAME = '622986cb107e864d873a9e5d782f1967.pin';
const TEXT = 'clodex-pin ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U\n';
const no = (reason) => ({ ok: false, reason });
const modeOf = (p) => fs.lstatSync(p).mode & 0o777;

function tmpRoot(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function pinsIn(root) {
  const dir = path.join(root, 'pins');
  fs.mkdirSync(dir, { mode: 0o700 });
  return dir;
}

test('the first use makes the folder and the file, private, with the exact bytes and nothing else', (t) => {
  const root = tmpRoot(t);
  const dir = path.join(root, 'pins');
  assert.deepStrictEqual(pinFile(PIN, { dir }), { ok: true, path: path.join(dir, NAME) });
  assert.strictEqual(modeOf(dir), 0o700);
  assert.strictEqual(modeOf(path.join(dir, NAME)), 0o600);
  assert.strictEqual(fs.readFileSync(path.join(dir, NAME), 'utf8'), TEXT);
  assert.deepStrictEqual(fs.readdirSync(dir), [NAME]);
  assert.deepStrictEqual(fs.readdirSync(root), ['pins']);
});

test('a second use gives the same path and leaves the file alone', (t) => {
  const dir = path.join(tmpRoot(t), 'pins');
  const first = pinFile(PIN, { dir });
  const before = fs.lstatSync(first.path);
  assert.deepStrictEqual(pinFile({ ...PIN, host: 'other.example', port: 2222 }, { dir }), first);
  const after = fs.lstatSync(first.path);
  assert.deepStrictEqual([after.ino, after.mtimeMs, after.nlink], [before.ino, before.mtimeMs, 1]);
  assert.strictEqual(fs.readFileSync(first.path, 'utf8'), TEXT);
  assert.deepStrictEqual(fs.readdirSync(dir), [NAME]);
});

test('the default folder is beside the contexts file', (t) => {
  const root = tmpRoot(t);
  t.mock.method(os, 'homedir', () => root);
  assert.strictEqual(contexts.contextsPath(), path.join(root, '.clodex', 'cli', 'contexts.json'), 'ENTER: the store is in the temp home');
  assert.deepStrictEqual(pinFile(PIN), no('pin-folder'));
  assert.deepStrictEqual(fs.readdirSync(root), [], 'a missing parent is not made');
  fs.mkdirSync(path.join(root, '.clodex', 'cli'), { recursive: true });
  assert.deepStrictEqual(pinFile(PIN), { ok: true, path: path.join(root, '.clodex', 'cli', 'pins', NAME) });
});

test('a file with other bytes is refused and keeps them', (t) => {
  const dir = pinsIn(tmpRoot(t));
  for (const other of ['', 'other\n', TEXT.trimEnd(), `${TEXT}${TEXT}`]) {
    fs.writeFileSync(path.join(dir, NAME), other);
    assert.deepStrictEqual(pinFile(PIN, { dir }), no('pin-file-differs'));
    assert.strictEqual(fs.readFileSync(path.join(dir, NAME), 'utf8'), other);
    assert.deepStrictEqual(fs.readdirSync(dir), [NAME]);
  }
});

test('a pin file that is a link is refused, whatever it leads to, and stays', (t) => {
  const root = tmpRoot(t);
  const dir = pinsIn(root);
  const file = path.join(dir, NAME);
  fs.writeFileSync(path.join(root, 'real'), TEXT);
  for (const target of [path.join(root, 'real'), path.join(root, 'nowhere')]) {
    fs.symlinkSync(target, file);
    assert.deepStrictEqual(pinFile(PIN, { dir }), no('pin-file-differs'));
    assert.strictEqual(fs.readlinkSync(file), target);
    assert.deepStrictEqual(fs.readdirSync(dir), [NAME]);
    fs.unlinkSync(file);
  }
  assert.deepStrictEqual(fs.readdirSync(root).sort(), ['pins', 'real']);
});

test('a folder in the place of the pin file is refused and stays', (t) => {
  const dir = pinsIn(tmpRoot(t));
  fs.mkdirSync(path.join(dir, NAME));
  assert.deepStrictEqual(pinFile(PIN, { dir }), no('pin-file-differs'));
  assert.deepStrictEqual(fs.readdirSync(dir), [NAME]);
});

test('a folder that is a link is refused, with and without a slash at its end', (t) => {
  const root = tmpRoot(t);
  const real = path.join(root, 'real');
  fs.mkdirSync(real, { mode: 0o700 });
  const dir = path.join(root, 'pins');
  fs.symlinkSync(real, dir);
  for (const given of [dir, `${dir}/`]) assert.deepStrictEqual(pinFile(PIN, { dir: given }), no('pin-folder'));
  assert.strictEqual(fs.readlinkSync(dir), real);
  assert.strictEqual(modeOf(real), 0o700);
  assert.deepStrictEqual(fs.readdirSync(real), []);
});

for (const [label, mode] of [['group', 0o710], ['other', 0o701], ['group read', 0o740]]) {
  test(`a folder open to others is refused and not repaired (${label})`, (t) => {
    const dir = pinsIn(tmpRoot(t));
    fs.chmodSync(dir, mode);
    assert.deepStrictEqual(pinFile(PIN, { dir }), no('pin-folder'));
    assert.strictEqual(modeOf(dir), mode);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  });
}

test('a plain file in the place of the folder, and a folder of another user, are refused', (t) => {
  const root = tmpRoot(t);
  fs.writeFileSync(path.join(root, 'plain'), 'kept', { mode: 0o600 });
  assert.deepStrictEqual(pinFile(PIN, { dir: path.join(root, 'plain') }), no('pin-folder'));
  assert.strictEqual(fs.readFileSync(path.join(root, 'plain'), 'utf8'), 'kept');
  const dir = pinsIn(root);
  const real = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, ...rest) => (p === dir ? Object.assign(real(p, ...rest), { uid: -7 }) : real(p, ...rest)));
  assert.deepStrictEqual(pinFile(PIN, { dir }), no('pin-folder'));
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('a path ssh would not take as written is refused before anything is made', (t) => {
  const root = tmpRoot(t);
  for (const name of ['a b', 'a%h', 'a"b']) assert.deepStrictEqual(pinFile(PIN, { dir: path.join(root, name) }), no('pin-path'));
  assert.deepStrictEqual(pinFile(PIN, { dir: 'relative' }), no('pin-path'));
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('a pin the library refuses makes nothing', (t) => {
  const root = tmpRoot(t);
  const dir = path.join(root, 'pins');
  assert.deepStrictEqual(pinFile(null, { dir }), no('key-type'));
  assert.deepStrictEqual(pinFile({ ...PIN, blob: 'AAAA' }, { dir }), no('blob'));
  assert.deepStrictEqual(fs.readdirSync(root), []);
});

for (const [label, bytes, want] of [
  ['the same bytes', TEXT, { ok: true }],
  ['other bytes', 'other\n', no('pin-file-differs')],
]) {
  test(`another process makes the file between the look and the link (${label}): it is compared, not replaced`, (t) => {
    const dir = pinsIn(tmpRoot(t));
    const file = path.join(dir, NAME);
    const link = fs.linkSync;
    let linked = 0;
    t.mock.method(fs, 'linkSync', (from, to) => { linked++; fs.writeFileSync(to, bytes, { mode: 0o600 }); return link(from, to); });
    assert.deepStrictEqual(pinFile(PIN, { dir }), want.ok ? { ok: true, path: file } : want);
    assert.strictEqual(linked, 1, 'ENTER: the race was made');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), bytes);
    assert.deepStrictEqual(fs.readdirSync(dir), [NAME]);
  });
}

for (const [name, code] of [['openSync', 'EACCES'], ['writeFileSync', 'ENOSPC'], ['linkSync', 'EPERM']]) {
  test(`a file that cannot be written is refused and leaves no temp name (${name})`, (t) => {
    const dir = pinsIn(tmpRoot(t));
    const failing = t.mock.method(fs, name, () => { throw Object.assign(new Error(code), { code }); });
    assert.deepStrictEqual(pinFile(PIN, { dir }), no('pin-file-unwritable'));
    assert.strictEqual(failing.mock.callCount(), 1);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  });
}

test('the only removal is one unlink of the temp name this call made', (t) => {
  const dir = pinsIn(tmpRoot(t));
  fs.writeFileSync(path.join(dir, '.1-old.tmp'), 'of another call');
  const unlinks = t.mock.method(fs, 'unlinkSync');
  const links = t.mock.method(fs, 'linkSync');
  assert.strictEqual(pinFile(PIN, { dir }).ok, true);
  assert.deepStrictEqual(unlinks.mock.calls.map((c) => c.arguments), [[links.mock.calls[0].arguments[0]]]);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['.1-old.tmp', NAME]);
  assert.strictEqual(pinFile(PIN, { dir }).ok, true);
  assert.strictEqual(unlinks.mock.callCount(), 1);
});
