'use strict';

const fs = require('fs');
const { capture } = require('./ssh-pin');
const { validateEntry } = require('./contexts');
const { WireClient } = require('./client');
const { openTransport, runSsh, pinnedSshRun } = require('./transport');

const TOKEN_FILE_TEXT = '~/.config/clodex/tokens/remote-token';
const READ_TOKEN_COMMAND = 'cat "$HOME/.config/clodex/tokens/remote-token"';
const TOKEN_OUTPUT = /^([0-9a-f]{48})\n?$/;
const SSH_EXIT = 255;

const refuse = (reason) => ({ ok: false, reason });

async function readTextOrNull(file) {
  try {
    return await fs.promises.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function capturePin({ dest, sshArgs = [], run = runSsh, readFile = readTextOrNull } = {}) {
  const captured = await capture({ run, readFile, sshArgs, dest });
  if (!captured.ok) return refuse(captured.reason);
  const { pin, effective, firstContact } = captured;
  const sshPin = { keyType: pin.keyType, blob: pin.blob, host: effective.host, user: effective.user, port: effective.sshPort };
  try {
    validateEntry({ ssh: dest, sshPin });
  } catch {
    return refuse('destination');
  }
  return { ok: true, sshPin, fingerprint: pin.fingerprint, firstContact };
}

function hostKeyEvent({ sshPin, fingerprint, firstContact }) {
  return { type: 'ssh-host-key', keyType: sshPin.keyType, fingerprint, firstContact };
}

function hostKeyLine({ sshPin, fingerprint, firstContact }) {
  const state = firstContact ? 'trusted on first use (no entry for it before this run)' : 'already in your known hosts';
  return `ssh host key of this host, ${state}: ${sshPin.keyType} SHA256:${fingerprint}`;
}

async function readBackToken(ctx, { pinnedRun = pinnedSshRun, sshOpts, sshRunFn, pinDir, runFn } = {}) {
  const { code, stdout } = await pinnedRun(ctx, READ_TOKEN_COMMAND, { sshOpts, sshRunFn, pinDir, runFn });
  if (code === SSH_EXIT) return refuse('ssh-failed');
  const match = code === 0 && Buffer.isBuffer(stdout) && TOKEN_OUTPUT.exec(stdout.toString('latin1'));
  return match ? { ok: true, token: match[1] } : refuse('token-unreadable');
}

function helloProbe(ctx, { spawnFn, sshRunFn, pinDir, open } = {}) {
  return async (tokenOrNull) => {
    const t = await (open || openTransport)(ctx, { spawnFn, sshRunFn, pinDir });
    try {
      const client = new WireClient(t, tokenOrNull);
      return await client.get('/api/peer/hello', 'patch node (verify)');
    } finally {
      try { t.close(); } catch {}
    }
  };
}

async function probed(probe, token) {
  try {
    return { hello: await probe(token) };
  } catch (e) {
    return { failed: true, unauthorized: !!e && e.status === 401 };
  }
}

async function bothWayCheck({ probe, token }) {
  const anonymous = await probed(probe, null);
  if (!anonymous.failed) return refuse('anonymous-accepted');
  if (!anonymous.unauthorized) return refuse('anonymous-check-failed');

  const { hello, failed, unauthorized } = await probed(probe, token);
  if (failed) return refuse(unauthorized ? 'token-refused' : 'token-check-failed');
  return hello && hello.app === 'clodex' ? { ok: true, hello } : refuse('not-clodex');
}

module.exports = {
  SSH_EXIT,
  TOKEN_FILE_TEXT,
  READ_TOKEN_COMMAND,
  capturePin,
  hostKeyEvent,
  hostKeyLine,
  readBackToken,
  helloProbe,
  bothWayCheck,
};
