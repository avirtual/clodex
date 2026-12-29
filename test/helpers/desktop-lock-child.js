'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SEAT_SANDBOX_ENV } = require('../lib/seat-sandbox');

const gpuSwitches = (env) => (env[SEAT_SANDBOX_ENV] === '1' ? ['in-process-gpu'] : []);
exports.gpuSwitches = gpuSwitches;

function readAnswer() {
  const byte = Buffer.alloc(1);
  let line = '';
  const read = () => {
    for (;;) try { return fs.readSync(0, byte, 0, 1, null); } catch (e) { if (e.code !== 'EINTR') throw e; }
  };
  while (read() === 1) {
    if (byte[0] === 10) return Number(line);
    line += byte.toString();
  }
  return 1;
}

exports.run = ({ app, BrowserWindow }) => {
  const from = (name) => require(path.join(process.env.CLODEX_TEST_APP, name));
  const { createDesktopHostLock, consumeOverride } = from('desktop-host-lock.js');
  const { takeHostFolders } = from('host-folder-lock.js');
  const env = consumeOverride(process.env);
  const say = (o) => fs.writeSync(1, `CHILD ${JSON.stringify(o)}\n`);
  app.setPath('userData', path.resolve(process.env.CLODEX_DATA_DIR));
  for (const name of gpuSwitches(process.env)) app.commandLine.appendSwitch(name);
  if (app.dock) app.dock.hide();
  const singleInstance = app.requestSingleInstanceLock();
  const lock = createDesktopHostLock({
    app, home: process.env.CLODEX_HOME, env, singleInstance,
    timeoutMs: parseInt(process.env.CLODEX_TEST_WAIT_MS || '', 10) || undefined,
    log: { info: (tag, m) => say({ log: `INFO ${tag} ${m}` }), warn: (tag, m) => say({ log: `WARN ${tag} ${m}` }), error: (tag, m) => say({ log: `ERROR ${tag} ${m}` }) },
    dialog: { showMessageBoxSync: (o) => { say({ dialog: o, windows: BrowserWindow.getAllWindows().length }); return readAnswer(); } },
    takeHostFolders: (opts) => {
      const start = Date.now();
      const taken = takeHostFolders(opts);
      say({ take: taken.ok, ms: Date.now() - start, holder: taken.holderPid ? taken.holderPid() : 0 });
      return taken;
    },
    beforeExit: () => say({ beforeExit: true }),
  });
  say({ singleInstance });
  app.on('second-instance', () => say({ second: lock.held() }));
  if (!singleInstance) app.quit();
  app.whenReady().then(() => {
    if (!lock.take()) { say({ started: false }); return; }
    say({ started: true });
    process.stdin.on('data', () => app.quit());
  });
};
