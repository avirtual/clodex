const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  claudeProjectSlug, claudeProjectSlugs, claudeProjectDirFor, claudeProjectPlaceDir,
} = require('../clodex-paths');
const { createSeatImport } = require('../seat-import');
const { mkTmpRoot } = require('./lib/tmp-roots');

const SID = '11111111-2222-3333-4444-555555555555';

function mkLinkedCwd() {
  const base = fs.realpathSync(mkTmpRoot('clodex-cpf-'));
  const real = path.join(base, 'real-dir');
  const link = path.join(base, 'link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  const projects = path.join(base, 'projects');
  fs.mkdirSync(projects);
  return { base, real, link, projects };
}

function writeTranscript(dir, sid = SID) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(file, '{"t":1}\n');
  return file;
}

test('a symlinked cwd lists the real-path slug first, then the string slug', () => {
  const { real, link } = mkLinkedCwd();
  assert.deepStrictEqual(claudeProjectSlugs(link, fs), [claudeProjectSlug(real), claudeProjectSlug(link)]);
  assert.notStrictEqual(claudeProjectSlug(real), claudeProjectSlug(link));
  assert.deepStrictEqual(claudeProjectSlugs(real, fs), [claudeProjectSlug(real)]);
});

test('a transcript under the real-path slug is found for a seat whose cwd is the link', () => {
  const { real, link, projects } = mkLinkedCwd();
  const realDir = path.join(projects, claudeProjectSlug(real));
  const file = writeTranscript(realDir);
  writeTranscript(path.join(projects, claudeProjectSlug(link)), 'stray');
  const dir = claudeProjectDirFor(projects, link, fs, `${SID}.jsonl`);
  assert.strictEqual(path.join(dir, `${SID}.jsonl`), file);
  assert.strictEqual(dir, realDir);
});

test('a transcript under the string slug is still found when the real-path folder lacks it', () => {
  const { real, link, projects } = mkLinkedCwd();
  fs.mkdirSync(path.join(projects, claudeProjectSlug(real)));
  const stringDir = path.join(projects, claudeProjectSlug(link));
  const file = writeTranscript(stringDir);
  assert.strictEqual(path.join(claudeProjectDirFor(projects, link, fs, `${SID}.jsonl`), `${SID}.jsonl`), file);
  assert.strictEqual(fs.existsSync(path.join(projects, claudeProjectSlug(real), `${SID}.jsonl`)), false);
});

test('with neither folder holding the file, readers fall back to the string slug', () => {
  const { link, projects } = mkLinkedCwd();
  assert.strictEqual(claudeProjectDirFor(projects, link, fs, `${SID}.jsonl`), path.join(projects, claudeProjectSlug(link)));
});

test('a cwd that does not resolve, or a realpath that throws, falls back to the string slug', () => {
  const { base, projects } = mkLinkedCwd();
  const gone = path.join(base, 'not-there');
  assert.deepStrictEqual(claudeProjectSlugs(gone, fs), [claudeProjectSlug(gone)]);
  assert.strictEqual(claudeProjectPlaceDir(projects, gone, fs), path.join(projects, claudeProjectSlug(gone)));
  const denied = { realpathSync() { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; }, statSync: fs.statSync };
  assert.deepStrictEqual(claudeProjectSlugs('/a/link', denied), ['-a-link']);
  assert.strictEqual(claudeProjectDirFor(projects, '/a/link', denied, `${SID}.jsonl`), path.join(projects, '-a-link'));
});

test('no module outside clodex-paths derives a transcript folder from the cwd string', () => {
  const root = path.join(__dirname, '..');
  const hits = [];
  for (const f of fs.readdirSync(root).filter((n) => n.endsWith('.js') && n !== 'clodex-paths.js')) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    if (/claudeProjectSlug\(/.test(src)) hits.push(f);
  }
  assert.deepStrictEqual(hits, []);
});

function mkImport(claudeProjects) {
  const root = mkTmpRoot('clodex-cpf-root-');
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sessions', '.migrated'),
    `${JSON.stringify({ kinds: { messages: 'x', notices: 'x', promptcache: 'x', memory: 'x', spill: 'x', monitors: 'x', run: 'x' } })}\n`);
  const reminders = { add(row) { return { id: 'r1', ...row }; } };
  return createSeatImport({ root, claudeProjects, reminders, fs });
}

function commitWithCwd(imp, cwd) {
  const { id, error } = imp.begin({ name: 'ana', record: { type: 'claude', sessionId: SID, cwd } });
  assert.strictEqual(error, undefined);
  imp.putFile({ id, relPath: 'transcript.jsonl', bytes: Buffer.from('{"t":1}\n') });
  return imp.commit({ id });
}

test('an import whose far cwd is a link that resolves here places the transcript under the real-path slug', () => {
  const { real, link, projects } = mkLinkedCwd();
  const res = commitWithCwd(mkImport(projects), link);
  assert.strictEqual(res.ok, true, res.error);
  const placed = path.join(projects, claudeProjectSlug(real), `${SID}.jsonl`);
  assert.strictEqual(res.installed.transcript, placed);
  assert.strictEqual(fs.readFileSync(placed, 'utf8'), '{"t":1}\n');
  assert.strictEqual(fs.existsSync(path.join(projects, claudeProjectSlug(link))), false);
});

test('an import whose far cwd does not exist here places the transcript under the string slug', () => {
  const { base, projects } = mkLinkedCwd();
  const absent = path.join(base, 'not-yet');
  const res = commitWithCwd(mkImport(projects), absent);
  assert.strictEqual(res.ok, true, res.error);
  const placed = path.join(projects, claudeProjectSlug(absent), `${SID}.jsonl`);
  assert.strictEqual(res.installed.transcript, placed);
  assert.strictEqual(fs.readFileSync(placed, 'utf8'), '{"t":1}\n');
});
