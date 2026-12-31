'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const BLOB = 'AAAAC3NzaC1lZDI1NTE5AAAAIF0LhpqnG69Zlfw7WtuFEqPePLLceXsN10Lf+wFoAz4U';
const FINGERPRINT = 'DfUhQoTEIii6YJH/c2AUfLPRVZI6TFoKB7LBhfO59u0';
const FIRST_LINE = `ssh host key of this host, trusted on first use (no entry for it before this run): ssh-ed25519 SHA256:${FINGERPRINT}`;
const FIRST_EVENT = { type: 'ssh-host-key', keyType: 'ssh-ed25519', fingerprint: FINGERPRINT, firstContact: true };
const NO_WORDS_LINE = 'the node made no new wire token (wire-token: not reported, wire-gate: not reported)';
const CAPTURE_CALLS = ['settings', 'discovery', 'settings', 'pinned settings', 'pinned login', 'settings', 'pinned settings'];

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'ssh-pin', name), 'utf8');

function captureFakes() {
  const calls = [];
  let discovered = false;
  const pinFileOf = (args) => (args.find((a) => a.startsWith('UserKnownHostsFile=')) || '').slice('UserKnownHostsFile='.length);
  return {
    calls,
    sshRunFn: async (args) => {
      if (args[0] === '-v') {
        calls.push('discovery');
        discovered = true;
        return { code: 0, stdout: '', stderr: `debug1: Server host key: ssh-ed25519 SHA256:${FINGERPRINT}\r\n` };
      }
      assert.strictEqual(args[0], '-G');
      const pinned = pinFileOf(args);
      calls.push(pinned ? 'pinned settings' : 'settings');
      return {
        code: 0, stderr: '',
        stdout: pinned
          ? fixture('GP-pinned.txt').replace(/^userknownhostsfile .*$/m, `userknownhostsfile ${pinned}`)
          : fixture('G-default.txt').replace(/^(userknownhostsfile|globalknownhostsfile) .*$/gm, '$1 /made-up/absent'),
      };
    },
    sshReadFile: async () => (discovered ? `box.example ssh-ed25519 ${BLOB}\n` : null),
    sshBytesFn: async (args) => {
      assert.ok(pinFileOf(args), 'the run goes over the pin');
      assert.strictEqual(args.at(-1), 'true', 'only the login run is made');
      calls.push('pinned login');
      return { code: 0, stdout: Buffer.from('') };
    },
  };
}

module.exports = { captureFakes, CAPTURE_CALLS, FIRST_LINE, FIRST_EVENT, NO_WORDS_LINE };
