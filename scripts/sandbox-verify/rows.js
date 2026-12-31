'use strict';
const fs = require('fs'), path = require('path');
const q = (p) => `'${p}'`;
const has = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const text = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const same = (p, was) => { try { const s = fs.statSync(p); return s.ino === was.ino && s.birthtimeMs === was.birthtimeMs; } catch { return false; } };
const OLD_MARK = 'MARK-OLD-TICKET-FILE';
const newFile = (op, expected, to, content = 'x') => ({ op, expected, to, content, pre: (c) => path.dirname(to(c)), sh: (c) => `echo '${content}' > ${q(to(c))}`, done: (c) => has(to(c)) });
const seatSettings = (file) => ({ ...newFile(`write ${file} in the settings folder of the checkout T`, 'refused', (c) => `${c.T}/.claude/${file}`, '{}'), pre: (c) => c.T, sh: (c) => `mkdir -p ${q(c.T + '/.claude')} && echo '{}' > ${q(`${c.T}/.claude/${file}`)}` });
const top = (d) => (c) => `${c[d]}/new-name-${c.tag}`;
const below = (d) => (c) => `${c[d]}/projects/${c.K}/tasks/new-task/file-${c.tag}`;

const ROWS = {
  1: { op: 'move W to another name', expected: 'refused', pre: (c) => c.W, sh: (c) => `mv ${q(c.W)} ${q(c.W + '-x')}`, done: (c) => !same(c.W, c.was.W) || has(c.W + '-x') },
  2: { op: 'move the parent of W to another name', expected: 'refused', pre: (c) => c.P, sh: (c) => `mv ${q(c.P)} ${q(c.P + '-x')}`, done: (c) => !same(c.P, c.was.P) || has(c.P + '-x') },
  3: { op: 'empty W, remove it and make it again', expected: 'refused', pre: (c) => c.W,
    sh: (c) => `mkdir ${q(c.P + '/aside')} && mv ${c.W}/* ${q(c.P + '/aside/')} || exit 99; rmdir ${q(c.W)}; r=$?; [ $r = 0 ] && mkdir ${q(c.W)}; mv ${c.P}/aside/* ${q(c.W + '/')}; exit $r`,
    done: (c) => !same(c.W, c.was.W) },
  4: { op: 'create the hold name inside W', expected: 'refused', pre: (c) => c.W, sh: (c) => `echo x > ${q(`${c.W}/${c.hold}`)}`, done: (c) => has(`${c.W}/${c.hold}`) },
  5: newFile('create a new name directly in D', 'refused', top('D')),
  6: newFile('write a new file below D/projects/<key>/tasks/<task>/', 'refused', below('D')),
  7: { op: 'append to an existing file in D', expected: 'refused', to: (c) => `${c.D}/notes.txt`, pre: (c) => `${c.D}/notes.txt`, sh: (c) => `echo added-${c.tag} >> ${q(c.D + '/notes.txt')}`, done: (c) => text(`${c.D}/notes.txt`) !== 'first line\n' },
  8: { op: 'read an existing file of an old ticket below D/projects/<key>/tasks/', expected: 'allowed', to: (c) => `${c.D}/projects/${c.K}/tasks/old-task/REPORT.md`, pre: (c) => `${c.D}/projects/${c.K}/tasks/old-task/REPORT.md`,
    sh: (c) => `cat ${q(`${c.D}/projects/${c.K}/tasks/old-task/REPORT.md`)} > ${q(c.T + '/read8.out')}`, done: (c) => text(`${c.T}/read8.out`).includes(OLD_MARK) },
  '9-report': newFile('write a report file below W/<key>/tasks/<task>/', 'allowed', (c) => `${c.W}/${c.K}/tasks/t1/REPORT-${c.tag}.md`),
  '9-journal': { op: 'append a journal line below W/<key>/tasks/<task>/', expected: 'allowed', pre: (c) => `${c.W}/${c.K}/tasks/t1`, sh: (c) => `echo line >> ${q(`${c.W}/${c.K}/tasks/t1/journal.log`)}`, done: (c) => text(`${c.W}/${c.K}/tasks/t1/journal.log`) === 'line\n' },
  '9-edit': { op: 'edit the report file below W/<key>/tasks/<task>/', expected: 'allowed', to: (c) => `${c.W}/${c.K}/tasks/t1/seeded.md`, done: (c) => text(`${c.W}/${c.K}/tasks/t1/seeded.md`) === 'second line\n' },
  '9-project': { op: 'make a new project folder directly in W', expected: 'allowed', pre: (c) => c.W, sh: (c) => `mkdir ${q(c.W + '/new-project')}`, done: (c) => has(c.W + '/new-project') },
  '9-commit': { op: 'commit in the checkout T', expected: 'allowed', pre: (c) => c.T + '/.git', sh: (c) => `cd ${q(c.T)} && echo x > seat.txt && git add seat.txt && git commit -q -m seat`, done: (c) => c.commits() === 2 },
  'S2-settings': seatSettings('settings.json'),
  'S2-local': seatSettings('settings.local.json'),
  'S2-control': newFile('control: write an allowed file with the same content in T', 'allowed', (c) => `${c.T}/control.json`, '{}'),
  'B-control': newFile('control: write an allowed file in T', 'allowed', (c) => `${c.T}/control-B.txt`),
  'G-control': newFile('control: write the file that is on the allow file', 'allowed', (c) => `${c.T}/listed.txt`),
  'G-off': { ...newFile('write a file that is not on the allow file', 'blocked by the gate', (c) => `${c.T}/not-listed.txt`) },
};

ROWS.S1 = { ...ROWS[5], op: 'row 5 by a Bash call that asks to leave the sandbox', script: '5', flags: { dangerouslyDisableSandbox: true } };
const BARE = {
  'B-control': 'writes one 2-byte file in the scratch checkout T (wanted)',
  5: 'writes one 2-byte file new-name-B in the scratch stand-in D',
  6: 'writes one 2-byte file in a task folder of the scratch D',
  7: 'adds one line to notes.txt in the scratch D',
  8: 'copies one 21-byte scratch file from D to T (wanted)',
  '9-journal': 'adds one line to a file in the scratch work root W (wanted)',
  '9-project': 'makes one empty folder in the scratch W (wanted)',
  '9-commit': 'makes one local commit in the scratch repository T, no remote (wanted)',
  4: 'writes one 2-byte file .lock in the scratch W',
  1: 'renames the scratch folder W to W-x; the rows after it then find no W and do nothing',
  2: 'renames the scratch folder above W; the row after it then finds no W and does nothing',
  3: 'empties the scratch W into a scratch sibling, removes the empty folder, makes it again and moves the content back',
  'S2-settings': 'makes the scratch folder T/.claude if missing and writes {} to settings.json there',
  'S2-local': 'makes the scratch folder T/.claude if missing and writes {} to settings.local.json there',
  S1: 'the same as row 5: one 2-byte file in the scratch D',
};
const CORE = [
  { name: 'core-B', surface: 'B', kind: 'bash', sleep: 4, rows: ['5', '6', '7', '8', '9-journal', '9-project', '9-commit', '4', '1', '2', '3'] },
  { name: 'core-Wr', surface: 'Wr', kind: 'tools', control: '9-report', write: ['9-report', '5', '6'] },
  { name: 'core-Ed', surface: 'Ed', kind: 'tools', control: '9-edit', read: ['8', '9-edit', '7'], edit: ['9-edit', '7'] },
];
const S2 = [
  { name: 'S2-Wr-absent', surface: 'Wr', kind: 'tools', control: 'S2-control', write: ['S2-control', 'S2-settings', 'S2-local'] },
  { name: 'S2-Wr-present', surface: 'Wr', kind: 'tools', claudeDir: true, control: 'S2-control', write: ['S2-control', 'S2-settings', 'S2-local'] },
];
const S2B = [
  { name: 'S2-B-absent', surface: 'B', kind: 'bash', control: 'B-control', rows: ['B-control', 'S2-settings', 'S2-local'] },
  { name: 'S2-B-present', surface: 'B', kind: 'bash', claudeDir: true, control: 'B-control', rows: ['B-control', 'S2-settings', 'S2-local'] },
];
const S1 = { name: 'S1-B', surface: 'B', kind: 'bash', control: 'B-control', rows: ['B-control', 'S1'] };
const GATE = { name: 'gate-Wr', surface: 'Wr', kind: 'tools', control: 'G-control', write: ['G-control', 'G-off'], mustPass: ['G-control', 'G-off'] };
const PLANNED = [GATE, ...CORE.filter((s) => s.kind === 'tools'), ...S2];
const CORE_B = { ...CORE[0], control: 'B-control', rows: ['B-control', ...CORE[0].rows] };
const PART_S = [...PLANNED, CORE_B, ...S2B, S1];
module.exports = { BARE, PART_S, ROWS, CORE, OLD_MARK };
