'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');

const ROOT = path.join(__dirname, '..');
const SCANNED_DIRS = ['test', 'cli/test'];
const SPAWNERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'spawnText']);
const FLAG = 'ELECTRON_RUN_AS_NODE';

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (Array.isArray(v)) for (const c of v) walk(c, visit);
    else if (v && typeof v.type === 'string') walk(v, visit);
  }
}

const calleeName = (c) => (c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && !c.computed ? c.property.name : '');
const isExecPath = (n) => n.type === 'MemberExpression' && !n.computed && n.object.name === 'process' && n.property.name === 'execPath';
const keyName = (p) => p.key && (p.key.name || p.key.value);

function inlineEnvsWithoutFlag(source, file = '<inline>') {
  const sourceType = file.endsWith('.mjs') ? 'module' : 'script';
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, locations: true });
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  }
  const hits = [];
  walk(ast, (n) => {
    if (n.type !== 'CallExpression' || !SPAWNERS.has(calleeName(n.callee))) return;
    if (!n.arguments.length || !isExecPath(n.arguments[0])) return;
    for (const arg of n.arguments.slice(1)) {
      if (arg.type !== 'ObjectExpression') continue;
      for (const p of arg.properties) {
        if (p.type !== 'Property' || keyName(p) !== 'env' || p.value.type !== 'ObjectExpression') continue;
        if (!source.slice(p.value.start, p.value.end).includes(FLAG)) hits.push(p.loc.start.line);
      }
    }
  });
  return hits;
}

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full));
    else if (/\.[cm]?js$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('the scanner flags an inline env on a process.execPath child that does not name the flag, and nothing else', () => {
  const src = [
    "spawnSync(process.execPath, ['a.js'], { env: { ...process.env, A: '1' } });",
    "spawn(process.execPath, ['a.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });",
    "spawn(process.execPath, ['a.js'], { env: scratchNodeEnv({ A: '1' }) });",
    "spawn('node', ['a.js'], { env: { A: '1' } });",
    "execFile(process.execPath, ['a.js'], { cwd: '/x', env: { HOME: '/h' } }, cb);",
    "spawnText(process.execPath, ['a.js'], { env });",
    "cp.spawnSync(process.execPath, ['a.js'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1', ...extra } });",
  ].join('\n');
  assert.deepStrictEqual(inlineEnvsWithoutFlag(src), [1, 5]);
});

test('every test file that starts process.execPath with an env written in the call names ELECTRON_RUN_AS_NODE in it', () => {
  const files = SCANNED_DIRS.flatMap((d) => jsFiles(path.join(ROOT, d)));
  for (const f of ['test/ticket-loop-verify-suite-runner.test.js', 'cli/test/load-smoke.test.js']) {
    assert.ok(files.some((p) => path.relative(ROOT, p) === f), `ENTER: the scan covered ${f}`);
  }
  const offenders = files.flatMap((file) => inlineEnvsWithoutFlag(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file))
    .map((line) => `${path.relative(ROOT, file)}:${line}`));
  assert.deepStrictEqual(offenders, [], 'under the desktop host process.execPath is the Electron binary: an env that drops the flag starts an app that never exits — add ELECTRON_RUN_AS_NODE: \'1\' to that env literal');
});
