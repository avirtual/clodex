'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const { OWN_SCANNERS, OWN_TREE_READERS, TEST_ROOTS, ownTreeReaders } = require('../scripts/clodex-run-tests');

const SCAN = /readdirSync|readdir\(|opendirSync|ls-files|globSync|\bglob\(|ls-tree|'grep', '-/;
const IDENT = /[A-Za-z_$][\w$]*/g;
const STRINGS = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const EXEMPT = new Map();

function treeScanSite(text) {
  const lines = text.split('\n');
  const decls = new Map();
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/\b([A-Za-z_$][\w$]*)\s*=(?![=>])\s*([^,;]+)/g)) {
      if (!decls.has(m[1])) decls.set(m[1], []);
      decls.get(m[1]).push({ i, rhs: m[2] });
    }
  });
  const anchored = (src, at, depth, skip = new Set()) => {
    if (src.includes('__dirname')) return true;
    if (depth > 6) return false;
    const bare = src.replace(STRINGS, '""');
    const arrow = new Set([...bare.matchAll(/\(([^()]*)\)\s*=>|([A-Za-z_$][\w$]*)\s*=>/g)]
      .flatMap((a) => (a[1] ?? a[2]).match(IDENT) || []));
    for (const { 0: id, index } of bare.matchAll(IDENT)) {
      if (arrow.has(id) || bare[index - 1] === '.' || skip.has(id)) continue;
      const before = (decls.get(id) || []).filter((d) => d.i <= at);
      const d = before[before.length - 1];
      if (d && d.rhs !== src && anchored(d.rhs, d.i, depth + 1, skip)) return true;
    }
    return false;
  };
  const fns = new Map();
  lines.forEach((l, i) => {
    const m = /^(\s*)(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(l)
      || /^(\s*)(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\(([^)]*)\)\s*(?:=>)?\s*\{/.exec(l);
    const bare = m ? null : /^(\s*)(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/.exec(l);
    if (!m && !bare) return;
    const [, indent, name, list = bare && bare[4]] = m || bare;
    const flat = l.replace(STRINGS, '""');
    let end = i + 1;
    if (flat.split('{').length !== flat.split('}').length) while (end < lines.length && !lines[end].startsWith(`${indent}}`)) end++;
    else if (bare) while (end < lines.length && !/;\s*$/.test(lines[end - 1])) end++;
    if (!SCAN.test(lines.slice(i, end).join('\n'))) return;
    const params = new Set([...list.matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)/g)].map((p) => p[1]));
    fns.set(name, { i, end, params, byDefault: anchored([...list.matchAll(/=\s*([^,]+)/g)].map((p) => p[1]).join(' '), i, 0) });
  });
  const paramsAt = (i) => new Set([...fns.values()].filter((f) => i >= f.i && i < f.end).flatMap((f) => [...f.params]));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(\/\/|\*)/.test(l)) continue;
    if (SCAN.test(l) && anchored(l, i, 0, paramsAt(i))) return i + 1;
    for (const [name, f] of fns) {
      const call = new RegExp(`(^|[^\\w$.])${name.replace(/\$/g, '\\$')}\\(`);
      if (i === f.i || !call.test(l)) continue;
      if (f.byDefault || anchored(l.slice(l.search(call)), i, 0)) return i + 1;
    }
  }
  return null;
}

function testFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'fixtures' || e.name === 'node_modules' ? [] : testFiles(full);
    return e.name.endsWith('.test.js') ? [full] : [];
  });
}

const scanners = () => TEST_ROOTS.flatMap((r) => testFiles(path.join(REPO, r)))
  .filter((f) => treeScanSite(fs.readFileSync(f, 'utf8')) !== null)
  .map((f) => path.relative(REPO, f).split(path.sep).join('/'))
  .sort();

for (const [snippet, line] of [
  ["const DIR = path.join(__dirname, '..', 'plugins');\nfor (const e of fs.readdirSync(DIR)) {}", 2],
  ["const LIB = path.join(__dirname, '..', 'resources');\nconst KITS = path.join(LIB, 'kits');\nfs.readdirSync(KITS);", 3],
  ["const ROOT = path.join(__dirname, '..');\nfunction walk(dir = ROOT) {\n  return fs.readdirSync(dir);\n}\nwalk();", 5],
  ["test('t', () => {\n  const walk = (dir) => {\n    fs.readdirSync(dir);\n  };\n  walk(path.join(__dirname, '..', 'plugins'));\n});", 5],
  ["const REPO = path.join(__dirname, '..');\nconst out = execFileSync('git', ['ls-files', '*.js'], { cwd: REPO });", 2],
  ["const out = execFileSync('git', ['ls-files', '*.js'], { cwd: REPO });\nconst REPO = path.join(__dirname, '..');", null],
  ["const walk = (d) => { for (const e of fs.readdirSync(d)) { if (e) walk(e); } };\nwalk(path.join(__dirname, 'fixtures'));", 2],
  ["const ls = (d) => fs.readdirSync(d);\nls(path.join(__dirname, 'fixtures'));", 2],
  ["const ls = d => fs.readdirSync(d)\n  .sort();\nls(path.join(__dirname, 'fixtures'));", 3],
  ["const walk = d => {\n  const out = [];\n  return out.concat(fs.readdirSync(d));\n};\nwalk(path.join(__dirname, 'fixtures'));", 5],
  ["const d = path.join(__dirname, 'a');\nconst ls = (d) => fs.readdirSync(d);\nls(mkTmpRoot('x-'));", null],
  ["const repo = path.join(__dirname, '..');\nexecFileSync('git', ['grep', '-l', 'x', '--', '*.js'], { cwd: repo });", 2],
  ["const dir = mkTmpRoot('x-');\nfs.readdirSync(dir);", null],
  ["const child = path.join(__dirname, 'c');\nconst dir = fs.realpathSync(mkTmpRoot('bp-child-'));\nfs.readdirSync(dir);", null],
  ["const f = path.join(__dirname, 'x');\nconst files = fs.readdirSync(tmp).filter((f) => f.endsWith('.json'));", null],
  ["// fs.readdirSync(path.join(__dirname, '..'))\nfs.readdirSync(tmp);", null],
]) {
  test(`treeScanSite: ${JSON.stringify(snippet.slice(0, 60))} → ${line}`, () => {
    assert.strictEqual(treeScanSite(snippet), line);
  });
}

test('every test file that scans a repo tree is in OWN_TREE_READERS or OWN_SCANNERS', () => {
  const found = scanners();
  for (const t of ['test/engine-isolation.test.js', 'test/clodex-run-tests-bin.test.js', 'test/plugin-scope.test.js',
    'test/team-kits.test.js', 'test/own-tree-readers.test.js', 'cli/test/load-smoke.test.js']) {
    assert.ok(found.includes(t), `ENTER: the scan must find ${t} — got ${found.length} files`);
  }
  const listed = new Set([...OWN_SCANNERS, ...OWN_TREE_READERS.flatMap(([, , tests]) => tests), ...EXEMPT.keys()]);
  assert.deepStrictEqual(found.filter((f) => !listed.has(f)), [],
    'a test that scans a repo tree must be listed under that tree in OWN_TREE_READERS, or an own run misses it');
});

test('OWN_TREE_READERS names files that exist and none that OWN_SCANNERS already runs', () => {
  const tests = OWN_TREE_READERS.flatMap(([, , t]) => t);
  assert.ok(tests.length > 30, `ENTER: the table read ${tests.length} entries`);
  assert.deepStrictEqual(tests.filter((t) => !fs.existsSync(path.join(REPO, t))), []);
  assert.deepStrictEqual(tests.filter((t) => OWN_SCANNERS.includes(t)), []);
});

test('every module the ticket-loop-verify fixture requires selects every ticket-loop-verify file', () => {
  const files = fs.readdirSync(path.join(REPO, 'test')).filter((f) => /^ticket-loop-verify-.*\.test\.js$/.test(f)).map((f) => `test/${f}`).sort();
  const helper = fs.readFileSync(path.join(REPO, 'test/helpers/ticket-loop-verify-fixture.js'), 'utf8');
  const required = [...helper.matchAll(/require\('(\.\.?\/[^']+)'\)/g)].map((m) => `${path.posix.join('test/helpers', m[1])}.js`);
  const modules = [...new Set([...required, 'team-tickets.js'])];
  assert.ok(files.includes('test/ticket-loop-verify-rejection.test.js'), `ENTER: found ${files.length} split files`);
  assert.ok(modules.includes('session-manager.js') && modules.includes('test/lib/tmp-roots.js'), `ENTER: read ${modules.length} requires`);
  assert.deepStrictEqual(modules.filter((m) => !fs.existsSync(path.join(REPO, m))), []);
  for (const m of modules) {
    const own = ownTreeReaders(m);
    assert.deepStrictEqual(files.filter((f) => !own.includes(f)), [], `a changed ${m} must select them`);
  }
});

test('every source the ticket-auto-merge fixture requires selects every ticket-auto-merge and ticket-merge-candidate part', () => {
  const fixture = path.join(REPO, 'test/lib/ticket-auto-merge-fixture.js');
  const sources = [...fs.readFileSync(fixture, 'utf8').matchAll(/require\('(\.[^']+)'\)/g)]
    .map((m) => `${path.relative(REPO, path.resolve(path.dirname(fixture), m[1]))}.js`);
  const parts = fs.readdirSync(path.join(REPO, 'test')).filter((n) => /^ticket-(auto-merge|merge-candidate)\b.*\.test\.js$/.test(n)).map((n) => `test/${n}`);
  assert.ok(sources.includes('session-manager.js') && parts.includes('test/ticket-merge-candidate.test.js'), `ENTER: ${sources.length} sources, ${parts.length} parts`);
  for (const rel of [...sources, 'team-tickets.js']) {
    assert.deepStrictEqual(parts.filter((t) => !ownTreeReaders(rel).includes(t)), [], rel);
  }
});
