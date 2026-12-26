'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HEADLESS = path.join(__dirname, '..', 'headless-main.js');

function shellStub(root) {
  const file = path.join(root, 'login-shell');
  fs.writeFileSync(file, '#!/bin/sh\nif [ -n "$CLODEX_TEST_ENV_OUT" ]; then env > "$CLODEX_TEST_ENV_OUT"; fi\nprintf __CLODEX_PATH__%s__CLODEX_PATH__ "$PATH"\n', { mode: 0o755 });
  return file;
}

function headlessSpec(root, { data, home, waitMs = 400, extra = {}, args = [] }) {
  return {
    command: process.execPath, args: [HEADLESS, ...args],
    env: {
      PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR || '/tmp', ELECTRON_RUN_AS_NODE: '1',
      CLODEX_HOME: home, CLODEX_DATA_DIR: data, SHELL: shellStub(root), CLODEX_HOST_LOCK_WAIT_MS: String(waitMs),
      CLODEX_WIRESCOPE: 'off',
      ...extra,
    },
  };
}

module.exports = { HEADLESS, headlessSpec };
