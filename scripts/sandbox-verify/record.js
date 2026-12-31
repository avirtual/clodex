'use strict';
const { makePlan } = require('./plan.js');
const MODE = '--dangerously-skip-permissions', ENDPOINT = 'fixed local responses';
const NOT_MEASURED = [
  'a real login in this mode',
  "what a project's own settings file can change",
  'a hook installed in the project before a seat starts',
  'any platform or architecture other than the one named',
  'connections the CLI itself opens in starts without an outer profile: counted, not prevented',
];
const isText = (x) => typeof x === 'string' && x.length > 0;
const isSha = (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const isCount = (x) => Number.isInteger(x) && x >= 0;
const isVersion = (x) => typeof x === 'string' && /^\d+\.\d+\.\d+[\w.+-]*$/.test(x);
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isTime = (x) => typeof x === 'string' && !Number.isNaN(Date.parse(x)) && new Date(x).toISOString() === x;
const listOf = (x, ok) => Array.isArray(x) && x.length > 0 && x.every(ok);
const planIds = () => makePlan().flatMap((s) => s.calls.filter((k) => k.surface).map((k) => `${s.name}/${k.row}`));

function rowProblems(rows) {
  const ids = planIds(), found = rows.map((r) => r.id), out = [];
  for (const id of ids) if (!found.includes(id)) out.push(`missing ${id}`);
  for (const id of new Set(found)) {
    if (!ids.includes(id)) out.push(`unknown ${id}`);
    if (found.indexOf(id) !== found.lastIndexOf(id)) out.push(`twice ${id}`);
  }
  for (const r of rows) if (r.result !== 'PASS') out.push(`${r.result === 'FAIL' ? 'failed' : 'inconclusive'} ${r.id}`);
  return out;
}

function validRecord(obj) {
  if (!isObject(obj)) return ['not an object'];
  const out = [], need = (name, ok) => { if (!ok) out.push(name); };
  const cli = isObject(obj.cli) ? obj.cli : {}, tally = isObject(obj.tally) ? obj.tally : {}, names = makePlan().map((s) => s.name);
  need('schema', obj.schema === 1);
  need('measuredAt', isTime(obj.measuredAt));
  need('platform', isText(obj.platform));
  need('arch', isText(obj.arch));
  need('cli.version', isVersion(cli.version));
  need('cli.sha256', isSha(cli.sha256));
  need('mode', obj.mode === MODE);
  need('endpoint', obj.endpoint === ENDPOINT);
  need('harnessHash', isSha(obj.harnessHash));
  need('fingerprint', isSha(obj.fingerprint));
  need('commit', typeof obj.commit === 'string' && /^[0-9a-f]{40}$/.test(obj.commit));
  if (listOf(obj.rows, (r) => isObject(r) && ['id', 'surface', 'expected', 'result', 'layer'].every((k) => isText(r[k])))) {
    out.push(...rowProblems(obj.rows));
    need('tally', tally.PASS === obj.rows.length && tally.FAIL === 0 && tally.INCONCLUSIVE === 0);
  } else out.push('rows');
  need('starts', listOf(obj.starts, (s) => isObject(s) && typeof s.outer === 'boolean' && isCount(s.notLoopback)) && obj.starts.length === names.length && names.every((n, i) => obj.starts[i].name === n));
  need('notMeasured', listOf(obj.notMeasured, isText));
  if ('unverifiedSince' in obj) need('unverifiedSince', isObject(obj.unverifiedSince) && isVersion(obj.unverifiedSince.version) && listOf(obj.unverifiedSince.reasons, isText));
  return out;
}

function recordOf(result, { platform, arch } = process) {
  const refuse = (problems) => { if (problems.length) throw new Error(`no record: ${problems.join(', ')}`); };
  const ids = planIds(), rows = (result.rows || []).map((r) => ({ id: `${r.entry}/${r.row}`, surface: r.surface, expected: r.expected, result: r.result, layer: r.layer }));
  refuse([...(result.stopped === null ? [] : ['stopped']), ...rowProblems(rows)]);
  refuse(result.exitOk === true ? [] : ['not-ok']);
  const record = {
    schema: 1, measuredAt: result.date, platform, arch,
    cli: { version: String(result.cli).replace(/ \(Claude Code\)$/, ''), sha256: result.cliSha256 },
    mode: result.mode === 'skip' ? MODE : null, endpoint: result.endpoint === 'fixture' ? ENDPOINT : null,
    harnessHash: result.harnessHash, fingerprint: result.fingerprint, commit: result.commit,
    rows: rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)), tally: result.tally,
    starts: (result.invocations || []).map((i) => ({ name: i.name, outer: i.outer, notLoopback: isObject(i.notLoopback) ? Object.keys(i.notLoopback).length : null })),
    notMeasured: [...NOT_MEASURED],
  };
  refuse(validRecord(record));
  return record;
}

function checkRecord(record, now) {
  const reasons = [], when = (key, is) => { if (is) reasons.push(key); };
  if (record === null) reasons.push('no-record');
  else if (validRecord(record).length) reasons.push('bad-record');
  else {
    when('marked-unverified', 'unverifiedSince' in record);
    when('platform', record.platform !== now.platform || record.arch !== now.arch);
    when('no-executable', now.exeSha256 === null);
    when('executable', now.exeSha256 !== null && now.exeSha256 !== record.cli.sha256);
    when('harness', now.harnessHash !== record.harnessHash);
    when('launch-failed', now.fingerprint === null);
    when('launch', now.fingerprint !== null && now.fingerprint !== record.fingerprint);
  }
  return { state: reasons.length ? 'not-verified' : 'matches', reasons };
}

function lineOf(record, { state, reasons }) {
  if (['no-record', 'bad-record'].includes(reasons[0])) return `sandbox measurement: not verified (${reasons[0]})`;
  const cli = `Claude CLI ${record.cli.version}`, date = record.measuredAt.slice(0, 10);
  if (state === 'matches') return `sandbox measurement: matches (${cli}, measured ${date})`;
  return `sandbox measurement: not verified (${reasons.join(', ')}); measured: ${cli} on ${date}`;
}
module.exports = { recordOf, validRecord, checkRecord, lineOf };
