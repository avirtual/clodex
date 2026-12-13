'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { clodentVersion, MIN_VERSION } = require('./proc.js');
const { DEFAULT_CEILING } = require('./chat.js');
const { SEED_MAX_BYTES } = require('./context.js');

const FLAGS = { '--home': 'home', '--account-dir': 'accountDir', '--clodent': 'clodent', '--ceiling': 'ceiling', '--records': 'records', '--max-bytes': 'maxBytes' };

function parseArgs(argv, env = process.env) {
  const base = env.CLODEX_HOME || path.join(os.homedir(), '.clodex');
  const o = {
    home: path.join(base, 'assistant'),
    accountDir: path.join(base, 'accounts', 'api'),
    clodent: env.CLODEX_ASSISTANT_CLODENT || 'clodent',
    ceiling: DEFAULT_CEILING,
    records: path.join(base, 'memory'),
    maxBytes: SEED_MAX_BYTES,
  };
  for (let i = 0; i < argv.length; i++) {
    const key = FLAGS[argv[i]];
    if (!key) return { error: `unknown option ${argv[i]}; options: ${Object.keys(FLAGS).join(' ')}` };
    const v = argv[i + 1];
    if (v === undefined) return { error: `${argv[i]} needs a value` };
    o[key] = v;
    i += 1;
  }
  if (o.clodent.includes('/')) o.clodent = path.resolve(o.clodent);
  for (const k of ['ceiling', 'maxBytes']) {
    const n = Number(o[k]);
    if (!Number.isFinite(n) || n <= 0) return { error: `--${k === 'ceiling' ? 'ceiling' : 'max-bytes'} must be a positive number` };
    o[k] = n;
  }
  return { options: o };
}

function readKey(accountDir) {
  const file = path.join(accountDir, 'settings.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { error: `cannot read ${file} (${err.code || 'error'})` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: `${file} is not valid JSON` };
  }
  const key = parsed && parsed.env && parsed.env.ANTHROPIC_API_KEY;
  if (typeof key !== 'string' || !key) return { error: `${file} has no env.ANTHROPIC_API_KEY` };
  return { key };
}

function childEnvFor(key, env = process.env) {
  const out = {};
  for (const k of ['PATH', 'HOME', 'TMPDIR', 'LANG']) if (env[k] !== undefined) out[k] = env[k];
  out.ANTHROPIC_API_KEY = key;
  return out;
}

function checkClodent(bin, env) {
  const v = clodentVersion(bin, env);
  if (v.error) return { error: v.error };
  if (!v.ok) return { error: `clodent ${v.version} at ${bin} is too old: the assistant needs ${MIN_VERSION} or newer.` };
  return { version: v.version };
}

module.exports = { parseArgs, readKey, childEnvFor, checkClodent };
