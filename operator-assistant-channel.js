'use strict';

const path = require('path');
const { mintIntentCredential, createIntentSocketServer } = require('./intent-socket');

const SOCK_FILE = 'tools.sock';
const CATALOG_FILE = 'mcp-tools.json';
const SOCK_PATH_MAX = 103;
const TOOL_PREFIX = 'mcp__clodex__';
const callName = (name) => `${TOOL_PREFIX}${name}`;

class SocketPathError extends Error {
  constructor(sockPath) {
    super(`socket path is ${Buffer.byteLength(sockPath)} bytes, over ${SOCK_PATH_MAX}: ${sockPath}`);
    this.name = 'SocketPathError';
    this.code = 'SOCKET_PATH_TOO_LONG';
    this.sockPath = sockPath;
  }
}

function catalogRows(catalog) {
  return (Array.isArray(catalog) ? catalog : []).map((r) => ({
    name: String(r.name),
    description: String(r.description || ''),
    inputSchema: JSON.parse(JSON.stringify(r.inputSchema || { type: 'object' })),
  }));
}

function catalogDoc(crypto, catalog) {
  const tools = catalogRows(catalog);
  const rev = crypto.createHash('sha256').update(JSON.stringify(tools)).digest('hex').slice(0, 16);
  return { v: 1, rev, tools };
}

async function createChannel({ net, fs, crypto, dir, catalog, handle, log }) {
  const sockPath = path.join(dir, SOCK_FILE);
  if (Buffer.byteLength(sockPath) > SOCK_PATH_MAX) throw new SocketPathError(sockPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const catalogPath = path.join(dir, CATALOG_FILE);
  fs.writeFileSync(catalogPath, JSON.stringify(catalogDoc(crypto, catalog)), { mode: 0o600 });
  fs.chmodSync(catalogPath, 0o600);
  const cred = mintIntentCredential(crypto);
  const server = createIntentSocketServer({ net, fs, crypto, sockPath, cred, handle, log });
  await server.start();
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    server.stop();
    try { fs.unlinkSync(catalogPath); } catch {}
  }
  return { env: { CLODEX_INTENT_SOCK: sockPath, CLODEX_INTENT_CRED: cred }, stop, sockPath, catalogPath };
}

module.exports = { createChannel, catalogDoc, callName, SocketPathError, SOCK_PATH_MAX, SOCK_FILE, CATALOG_FILE, TOOL_PREFIX };
