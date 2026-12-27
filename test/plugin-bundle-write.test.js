'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createPluginLoader } = require('../plugin-loader');
const { HOST_API_VERSION } = require('../plugin-api');
const { mkTmpRoot } = require('./lib/tmp-roots');

const KINDS = ['skills', 'agents', 'prompts/system', 'prompts/append', 'templates'];
const TEMPLATE = '{"type":"claude","env":{"A":"1"}}';

const FILES = {
  'engine.js': 'module.exports.activate = () => {};\n',
  'renderer.js': 'module.exports.mount = () => {};\n',
  'agents/helper.md': 'helper\n',
  'prompts/system/strict.md': 'strict\n',
  'templates/audit.json': TEMPLATE,
};

function writePack(dir, { manifest = {}, files = FILES } = {}) {
  const all = {
    'manifest.json': JSON.stringify({
      id: 'rev', name: 'Rev', version: '1.0.0', hostApi: HOST_API_VERSION,
      entry: { engine: 'engine.js', renderer: 'renderer.js' }, ...manifest,
    }),
    ...files,
  };
  for (const [rel, body] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
}

function tree(root) {
  const out = {};
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full);
      if (ent.isSymbolicLink()) out[rel] = `-> ${fs.readlinkSync(full)}`;
      else if (ent.isDirectory()) { out[rel] = 'dir'; walk(full); }
      else out[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return out;
}

function mkPack(opts = {}) {
  const base = mkTmpRoot('clodex-bundle-write-');
  const userRoot = path.join(base, 'plugins');
  const outside = path.join(base, 'outside');
  const dir = path.join(userRoot, 'rev');
  fs.mkdirSync(userRoot);
  fs.mkdirSync(outside);
  if (opts.linked) {
    writePack(path.join(outside, 'rev'), opts);
    fs.symlinkSync(path.join(outside, 'rev'), dir);
  } else writePack(dir, opts);
  const loader = createPluginLoader({
    fs, path,
    roots: [{ id: 'user', dir: userRoot, label: 'Yours' }],
    getUiSettings: () => ({ get: () => ({}), set() {} }),
    log: { info() {} },
    requireModule: () => { throw new Error('no plugin code may run here'); },
  });
  assert.deepStrictEqual(loader.discover().map((r) => [r.id, r.editable]), [['rev', true]], 'ENTER: one editable plugin');
  return { base, userRoot, outside, dir, loader };
}

for (const kind of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
  for (const stem of ['x', 'index.js']) {
    test(`an inherited name is no bundle kind: ${kind} / ${stem}`, () => {
      const { dir, loader } = mkPack();
      const before = tree(dir);
      const r = loader.writeBundleFile('rev', kind, stem, 'BODY');
      assert.deepStrictEqual(r, { ok: false, error: `unknown bundle kind: ${kind}` });
      assert.deepStrictEqual(tree(dir), before);
    });
  }
}

test('a kind that is not a string is refused without a throw', () => {
  const { dir, loader } = mkPack();
  const before = tree(dir);
  for (const [kind, named] of [[['templates'], 'object'], [{ toString: 1 }, 'object'], [null, 'object'], [undefined, 'undefined'], [Symbol('s'), 'symbol']]) {
    assert.deepStrictEqual(loader.writeBundleFile('rev', kind, 'x', 'BODY'), { ok: false, error: `unknown bundle kind: ${named}` });
  }
  assert.deepStrictEqual(tree(dir), before);
});

function refusedWithoutTouching(p, args, rel) {
  const before = tree(p.base);
  const r = p.loader.writeBundleFile('rev', ...args);
  assert.strictEqual(r.ok, false, 'the save is refused');
  assert.ok(r.error.includes(rel), r.error);
  assert.ok(!r.error.includes('outside'), `the refusal says where the link points: ${r.error}`);
  assert.deepStrictEqual(tree(p.base), before);
}

test('a bundle file that is a link to a file outside the plugin is refused', () => {
  const p = mkPack();
  const secret = path.join(p.outside, 'secret.md');
  fs.writeFileSync(secret, 'OUTSIDE\n');
  fs.symlinkSync(secret, path.join(p.dir, 'agents', 'leak.md'));
  refusedWithoutTouching(p, ['agents', 'leak', 'BODY'], 'agents/leak.md');
  assert.strictEqual(fs.readFileSync(secret, 'utf8'), 'OUTSIDE\n');
});

test('a skill folder that is a link to a folder outside the plugin is refused', () => {
  const p = mkPack();
  fs.mkdirSync(path.join(p.dir, 'skills'));
  fs.symlinkSync(p.outside, path.join(p.dir, 'skills', 'note'));
  refusedWithoutTouching(p, ['skills', 'note', 'BODY'], 'skills/note/SKILL.md');
  assert.deepStrictEqual(fs.readdirSync(p.outside), []);
});

test('a prompts folder that is a link to a folder outside the plugin is refused', () => {
  const p = mkPack({ files: { 'engine.js': FILES['engine.js'], 'renderer.js': FILES['renderer.js'] } });
  fs.symlinkSync(p.outside, path.join(p.dir, 'prompts'));
  refusedWithoutTouching(p, ['prompts/system', 'strict', 'BODY'], 'prompts/system/strict.md');
  assert.deepStrictEqual(fs.readdirSync(p.outside), []);
});

test('a link that leads nowhere is refused, as the folder and as the file', () => {
  const p = mkPack();
  fs.symlinkSync(path.join(p.outside, 'absent'), path.join(p.dir, 'skills'));
  fs.symlinkSync(path.join(p.outside, 'absent.md'), path.join(p.dir, 'agents', 'gone.md'));
  refusedWithoutTouching(p, ['skills', 'note', 'BODY'], 'skills/note/SKILL.md');
  refusedWithoutTouching(p, ['agents', 'gone', 'BODY'], 'agents/gone.md');
});

test('a folder in the place of a bundle file is refused', () => {
  const p = mkPack();
  fs.mkdirSync(path.join(p.dir, 'agents', 'folder.md'));
  refusedWithoutTouching(p, ['agents', 'folder', 'BODY'], 'agents/folder.md');
});

test('a registered plugin, itself a link to a folder elsewhere, is written in that folder', () => {
  const p = mkPack({ linked: true });
  assert.ok(fs.lstatSync(p.dir).isSymbolicLink(), 'ENTER: the plugin folder is a link');
  assert.strictEqual(p.loader.writeBundleFile('rev', 'prompts/system', 'strict', 'BODY').ok, true);
  assert.strictEqual(p.loader.writeBundleFile('rev', 'skills', 'fresh', 'BODY').ok, true);
  assert.strictEqual(fs.readFileSync(path.join(p.outside, 'rev', 'prompts', 'system', 'strict.md'), 'utf8'), 'BODY');
  assert.strictEqual(fs.readFileSync(path.join(p.outside, 'rev', 'skills', 'fresh', 'SKILL.md'), 'utf8'), 'BODY');
});

test('a save replaces the file by a rename: mode 0600, a new inode, no temp file left', () => {
  const p = mkPack();
  const file = path.join(p.dir, 'agents', 'helper.md');
  const held = path.join(p.outside, 'held.md');
  fs.linkSync(file, held);
  assert.strictEqual(p.loader.writeBundleFile('rev', 'agents', 'helper', 'BODY').ok, true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'BODY');
  assert.strictEqual(fs.readFileSync(held, 'utf8'), 'helper\n', 'the old bytes were not written through');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepStrictEqual(fs.readdirSync(path.join(p.dir, 'agents')), ['helper.md']);
});

const HOSTILE = [
  ['skills', 'manifest', 'skills/manifest/SKILL.md'],
  ['skills', 'engine', 'skills/engine/SKILL.md'],
  ['skills', 'renderer', 'skills/renderer/SKILL.md'],
  ['skills', '..a', 'skills/..a/SKILL.md'],
  ['skills', 'a.js', 'skills/a.js/SKILL.md'],
  ['skills', 'index.js', 'skills/index.js/SKILL.md'],
  ['agents', 'manifest', 'agents/manifest.md'],
  ['agents', 'engine', 'agents/engine.md'],
  ['agents', 'renderer', 'agents/renderer.md'],
  ['agents', '..a', 'agents/..a.md'],
  ['agents', 'a.js', 'agents/a.js.md'],
  ['agents', 'index.js', 'agents/index.js.md'],
  ['prompts/system', 'manifest', 'prompts/system/manifest.md'],
  ['prompts/system', 'engine', 'prompts/system/engine.md'],
  ['prompts/system', 'renderer', 'prompts/system/renderer.md'],
  ['prompts/system', '..a', 'prompts/system/..a.md'],
  ['prompts/system', 'a.js', 'prompts/system/a.js.md'],
  ['prompts/system', 'index.js', 'prompts/system/index.js.md'],
  ['prompts/append', 'manifest', 'prompts/append/manifest.md'],
  ['prompts/append', 'engine', 'prompts/append/engine.md'],
  ['prompts/append', 'renderer', 'prompts/append/renderer.md'],
  ['prompts/append', '..a', 'prompts/append/..a.md'],
  ['prompts/append', 'a.js', 'prompts/append/a.js.md'],
  ['prompts/append', 'index.js', 'prompts/append/index.js.md'],
  ['templates', 'manifest', 'templates/manifest.json'],
  ['templates', 'engine', 'templates/engine.json'],
  ['templates', 'renderer', 'templates/renderer.json'],
  ['templates', '..a', 'templates/..a.json'],
  ['templates', 'a.js', 'templates/a.js.json'],
  ['templates', 'index.js', 'templates/index.js.json'],
];

test('a hostile name reaches no code: every file made is a bundle file at its expected place', () => {
  const p = mkPack();
  const before = tree(p.dir);
  assert.deepStrictEqual([...new Set(HOSTILE.map((r) => r[0]))], KINDS, 'ENTER: the table covers every kind');
  assert.strictEqual(HOSTILE.length, 30, 'ENTER: six names for each kind');
  for (const [kind, stem, rel] of HOSTILE) {
    const r = p.loader.writeBundleFile('rev', kind, stem, '{"n":1}');
    assert.deepStrictEqual(r, { ok: true, id: 'rev', file: path.join(p.dir, rel) }, `${kind} ${stem}`);
  }
  const after = tree(p.dir);
  for (const rel of ['manifest.json', 'engine.js', 'renderer.js']) {
    assert.ok(before[rel], `ENTER: ${rel} is there`);
    assert.strictEqual(after[rel], before[rel], rel);
  }
  const made = Object.keys(after).filter((rel) => !(rel in before) && after[rel] !== 'dir').sort();
  assert.deepStrictEqual(made, HOSTILE.map((r) => r[2]).sort());
  for (const rel of made) assert.match(rel, /^(skills\/[^/]+\/SKILL\.md|agents\/[^/]+\.md|prompts\/(system|append)\/[^/]+\.md|templates\/[^/]+\.json)$/);
});

const CODE_IN_BUNDLE = [
  ['the engine half is an agent file', { entry: { engine: 'agents/helper.md' } }, null, ['agents', 'helper'], 'agents/helper.md'],
  ['the engine half is an agent file not yet there', { entry: { engine: 'agents/late.md' } }, null, ['agents', 'late'], 'agents/late.md'],
  ['the renderer half is a prompt', { entry: { renderer: 'prompts/system/strict.md' } }, null, ['prompts/system', 'strict'], 'prompts/system/strict.md'],
  ['the seat binary is a skill file', { seatBin: { name: 'tool', src: 'skills/tool/SKILL.md' } }, null, ['skills', 'tool'], 'skills/tool/SKILL.md'],
  ['the engine half is a link to an agent file', {}, (dir) => {
    fs.rmSync(path.join(dir, 'engine.js'));
    fs.symlinkSync(path.join('agents', 'helper.md'), path.join(dir, 'engine.js'));
  }, ['agents', 'helper'], 'agents/helper.md'],
  ['the templates folder is a link to the plugin folder', {}, (dir) => {
    fs.rmSync(path.join(dir, 'templates'), { recursive: true });
    fs.symlinkSync('.', path.join(dir, 'templates'));
  }, ['templates', 'manifest'], 'templates/manifest.json'],
  ['the engine half is a link to an agent file not yet there', {}, (dir) => {
    fs.rmSync(path.join(dir, 'engine.js'));
    fs.symlinkSync(path.join('agents', 'late.md'), path.join(dir, 'engine.js'));
  }, ['agents', 'late'], 'agents/late.md', false],
];

for (const [what, manifest, arrange, args, rel, restEditable = true] of CODE_IN_BUNDLE) {
  test(`a bundle file that is the plugin's code or manifest is refused: ${what}`, () => {
    const p = mkPack({ manifest });
    if (arrange) arrange(p.dir);
    const before = tree(p.dir);
    assert.deepStrictEqual(p.loader.writeBundleFile('rev', ...args, '{"n":1}'),
      { ok: false, error: `${rel} is part of this plugin's code or manifest, so it is read-only here` });
    assert.deepStrictEqual(tree(p.dir), before);
    assert.strictEqual(p.loader.writeBundleFile('rev', 'prompts/append', 'other', 'BODY').ok, restEditable, 'the rest of the plugin');
  });
}

test('a save cannot create the sidecar that marks a plugin as fetched', () => {
  const p = mkPack();
  fs.rmSync(path.join(p.dir, 'templates'), { recursive: true });
  fs.symlinkSync('.', path.join(p.dir, 'templates'));
  const before = tree(p.dir);
  assert.deepStrictEqual(p.loader.writeBundleFile('rev', 'templates', '.clodex-source', '{"repo":"a/b"}'),
    { ok: false, error: "templates/.clodex-source.json is part of this plugin's code or manifest, so it is read-only here" });
  assert.strictEqual(fs.existsSync(path.join(p.dir, '.clodex-source.json')), false);
  assert.deepStrictEqual(tree(p.dir), before);
});

for (const [what, body] of [['a list', '[]'], ['a string', '"x"'], ['a number', '7'], ['a cut object', '{'], ['null', 'null'], ['nothing', undefined]]) {
  test(`a new template text that is ${what} is refused before the write`, () => {
    const p = mkPack();
    const before = tree(p.dir);
    for (const stem of ['audit', 'fresh']) {
      assert.deepStrictEqual(p.loader.writeBundleFile('rev', 'templates', stem, body),
        { ok: false, error: `templates/${stem}.json was not saved — the new text is not a template` });
    }
    assert.deepStrictEqual(tree(p.dir), before);
    assert.strictEqual(before['templates/audit.json'], TEMPLATE, 'ENTER: the file is there');
  });
}

for (const [what, text] of [['cut in the middle', TEMPLATE.slice(0, 20)], ['a list', '[1]'], ['null', 'null'], ['empty', '']]) {
  test(`a template file that is ${what} is not saved over`, () => {
    const p = mkPack();
    fs.writeFileSync(path.join(p.dir, 'templates', 'audit.json'), text);
    const before = tree(p.dir);
    const r = p.loader.writeBundleFile('rev', 'templates', 'audit', '{"type":"codex"}');
    assert.deepStrictEqual(r, { ok: false, error: 'templates/audit.json cannot be read as a template, so it is not saved over — repair or remove the file first' });
    assert.deepStrictEqual(tree(p.dir), before);
  });
}

test('a template with no file yet is written, and an existing one passes through overPrior', () => {
  const p = mkPack();
  const seen = [];
  const overPrior = (prior, text) => { seen.push([prior, text]); return '{"merged":true}'; };
  assert.strictEqual(p.loader.writeBundleFile('rev', 'templates', 'fresh', '{"type":"codex"}', { overPrior }).ok, true);
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'templates', 'fresh.json'), 'utf8'), '{"type":"codex"}');
  assert.deepStrictEqual(seen, []);
  assert.strictEqual(p.loader.writeBundleFile('rev', 'templates', 'audit', '{"type":"codex"}', { overPrior }).ok, true);
  assert.deepStrictEqual(seen, [[TEMPLATE, '{"type":"codex"}']]);
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'templates', 'audit.json'), 'utf8'), '{"merged":true}');
});
