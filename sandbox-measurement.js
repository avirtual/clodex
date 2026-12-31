'use strict';

const crypto = require('crypto');

const isText = (x) => typeof x === 'string' && x.length > 0;
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

function recordProblem(record) {
  if (record === null) return 'no-record';
  const cli = isObject(record) && isObject(record.cli) ? record.cli : {};
  const usable = isObject(record) && record.schema === 1
    && [record.platform, record.arch, record.measuredAt, cli.version].every(isText)
    && typeof cli.sha256 === 'string' && /^[0-9a-f]{64}$/.test(cli.sha256);
  return usable ? null : 'bad-record';
}

function compareInstalled(record, now) {
  const problem = recordProblem(record);
  if (problem) return { state: 'not-verified', reasons: [problem] };
  const reasons = [];
  if ('unverifiedSince' in record) reasons.push('marked-unverified');
  if (record.platform !== now.platform || record.arch !== now.arch) reasons.push('platform');
  if (now.exeSha256 === null) reasons.push('no-executable');
  else if (now.exeSha256 !== record.cli.sha256) reasons.push('executable');
  return { state: reasons.length ? 'not-verified' : 'matches', reasons };
}

function verdictLine(record, { state, reasons }) {
  if (['no-record', 'bad-record'].includes(reasons[0])) return `sandbox measurement: not verified (${reasons[0]})`;
  const cli = `Claude CLI ${record.cli.version}`;
  const date = record.measuredAt.slice(0, 10);
  if (state === 'matches') return `sandbox measurement: matches (${cli}, measured ${date})`;
  return `sandbox measurement: not verified (${reasons.join(', ')}); measured: ${cli} on ${date}`;
}

function createSandboxMeasurement({
  fs, path, whichBin, platform = process.platform, arch = process.arch, recordFile = null,
}) {
  const RECORD_SRC = recordFile || path.join(__dirname, 'resources', 'sandbox-measurement.json');
  let cached = null;

  function readRecord() {
    let text;
    try { text = fs.readFileSync(RECORD_SRC, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? null : {}; }
    try { return JSON.parse(text) ?? {}; } catch { return {}; }
  }

  function hashFile(file) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const input = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
      input.on('data', (d) => hash.update(d));
      input.on('error', reject);
      input.on('end', () => resolve(hash.digest('hex')));
    });
  }

  async function installed() {
    let exeSha256 = null;
    let entry = null;
    try {
      const file = await fs.promises.realpath(whichBin('claude'));
      const { size, mtimeMs } = await fs.promises.stat(file);
      const key = JSON.stringify([file, size, mtimeMs]);
      if (!cached || cached.key !== key) cached = { key, hash: hashFile(file) };
      entry = cached;
      exeSha256 = await entry.hash;
    } catch {
      if (entry && cached === entry) cached = null;
    }
    return { platform, arch, exeSha256 };
  }

  async function verdict() {
    const record = readRecord();
    const now = recordProblem(record) ? { platform, arch, exeSha256: null } : await installed();
    const compared = compareInstalled(record, now);
    return { ...compared, line: verdictLine(record, compared) };
  }

  return { installed, verdict };
}

module.exports = { createSandboxMeasurement, compareInstalled, recordProblem, verdictLine };
