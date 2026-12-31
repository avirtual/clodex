'use strict';

const fs = require('fs');
const path = require('path');

const GATE_SECRETS = Object.freeze(['CLODEX_WEB_TOKEN', 'CLODEX_REMOTE_TOKEN', 'CLODEX_SUITE_TOKEN']);
const LOGIN_SECRETS = Object.freeze(['CLAUDE_CODE_OAUTH_TOKEN']);
const NODE_SECRETS = Object.freeze([...GATE_SECRETS, ...LOGIN_SECRETS]);
const FILE_SUFFIX = '_FILE';
const SECRET_FILE_MAX = 64 * 1024;
const SECRET_FILE_NAMES = Object.freeze({
  CLODEX_WEB_TOKEN: 'web-token',
  CLODEX_REMOTE_TOKEN: 'remote-token',
  CLODEX_SUITE_TOKEN: 'suite-token',
  CLAUDE_CODE_OAUTH_TOKEN: 'claude-token',
});

const held = new Map();
const WIRE_SECRET = 'CLODEX_REMOTE_TOKEN';
const BLANK_WIRE = `blank:${WIRE_SECRET}`;

function blankWireVar(env) {
  return [WIRE_SECRET, `${WIRE_SECRET}${FILE_SUFFIX}`].find((v) => env[v] !== undefined && !String(env[v]).trim()) || null;
}

function usable(name, value) {
  return value && !(name === WIRE_SECRET && !String(value).trim()) ? value : null;
}

function readSecretFile(file, { platform = process.platform } = {}) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('not a regular file');
    if (platform !== 'win32' && (st.mode & 0o077) !== 0) {
      throw new Error(`mode ${(st.mode & 0o777).toString(8).padStart(4, '0')} lets other users in, set it to 0600`);
    }
    if (st.size > SECRET_FILE_MAX) throw new Error('too large to be a token');
    const value = fs.readFileSync(fd, 'utf8').trim();
    if (!value) throw new Error('empty');
    if (/[\r\n\0]/.test(value)) throw new Error('more than one line');
    return value;
  } finally {
    fs.closeSync(fd);
  }
}

function isEntrypointCopy(file, env) {
  return path.dirname(path.resolve(file)) === path.join(env.CLODEX_SECRETS_DIR || '/dev/shm', 'clodex-secrets');
}

function takeNodeSecrets(env = process.env, { log, into = held, platform = process.platform } = {}) {
  const refused = [];
  const consumed = [];
  into.clear();
  const blank = blankWireVar(env);
  if (blank) into.set(BLANK_WIRE, blank);
  for (const name of NODE_SECRETS) {
    const fileVar = `${name}${FILE_SUFFIX}`;
    const file = String(env[fileVar] || '').trim();
    const plain = usable(name, env[name]);
    delete env[name];
    delete env[fileVar];
    let value = plain;
    if (file) {
      try {
        value = readSecretFile(file, { platform });
        if (isEntrypointCopy(file, env)) consumed.push({ name, file });
      } catch (e) {
        const why = `${fileVar} (${file}) not used, ${e.code || e.message}`;
        if (GATE_SECRETS.includes(name)) refused.push(why);
        else if (e.code === 'ENOENT') log.info('startup', why);
        else log.error('startup', why);
      }
    }
    if (plain) {
      log.warn('startup', `${name} is set in this node's environment, where every process of the same user can read it for as long as the node runs; put it in a file with mode 0600 and set ${fileVar} to that path instead`);
    }
    if (value) into.set(name, value);
  }
  if (consumed.length) {
    log.warn('startup', `${consumed.map((c) => c.name).join(', ')}: given to this container as plain variables, so still readable in process 1's environment for as long as it runs; recreate the container with token files and the ${FILE_SUFFIX} variables to keep them out`);
  }
  for (const { file } of consumed) {
    try { fs.rmSync(file, { force: true }); } catch (e) { log.error('startup', `${file} could not be deleted, ${e.code || e.message}`); }
  }
  if (refused.length) throw new Error(refused.join('; '));
}

function nodeSecret(name, env = process.env) {
  const set = env && usable(name, env[name]);
  if (set) return set;
  return (env === process.env && held.get(name)) || null;
}

function blankWireSetting(env = process.env) {
  return blankWireVar(env) || (env === process.env && held.get(BLANK_WIRE)) || null;
}

function withSeatLogin(env, from = held) {
  const out = { ...env };
  for (const name of LOGIN_SECRETS) if (!out[name] && from.has(name)) out[name] = from.get(name);
  return out;
}

module.exports = { GATE_SECRETS, LOGIN_SECRETS, NODE_SECRETS, SECRET_FILE_NAMES, readSecretFile, takeNodeSecrets, nodeSecret, blankWireSetting, withSeatLogin };
