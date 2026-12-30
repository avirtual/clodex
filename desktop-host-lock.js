'use strict';
const { OVERRIDE_VAR, UNKNOWN_ADVICE, refusalLine, heldLine } = require('./host-folder-lock');

const BUTTONS = Object.freeze(['Try Again', 'Quit']);
const TRY_AGAIN = 0;
const QUIT = 1;

function consumeOverride(env) {
  const copy = { ...env };
  delete env[OVERRIDE_VAR];
  return copy;
}

function refusalDialog(answer) {
  const busy = answer.why === 'busy';
  return {
    type: 'error',
    buttons: [...BUTTONS],
    defaultId: QUIT,
    cancelId: QUIT,
    message: busy ? 'Another Clodex is using this folder' : 'Clodex could not establish ownership of its folder',
    detail: `${refusalLine(answer)}\n\n${busy ? 'Quit the other Clodex, then choose Try Again.' : UNKNOWN_ADVICE}`,
  };
}

function createDesktopHostLock({ app, dialog, takeHostFolders, log, home, env, singleInstance, beforeExit, timeoutMs }) {
  let held = false;

  const exit = () => {
    held = false;
    beforeExit();
    app.exit(1);
  };

  const onLost = (answer) => {
    log.error('startup', `folder ownership lost: ${refusalLine(answer)}`);
    exit();
  };

  const attempt = (userDataPath) => {
    try {
      return takeHostFolders({ userDataPath, home, kind: 'desktop', version: app.getVersion(), log, env, timeoutMs, onLost });
    } catch (e) {
      return { ok: false, why: 'unknown', folder: userDataPath, code: e.code || 'ERROR', message: e.message };
    }
  };

  function take() {
    if (!singleInstance) return false;
    const userDataPath = app.getPath('userData');
    for (;;) {
      const answer = attempt(userDataPath);
      if (answer.ok === true) {
        held = true;
        if (!answer.degraded) log.info('startup', heldLine({ userDataPath, home }));
        return true;
      }
      log.error('startup', refusalLine(answer));
      if (dialog.showMessageBoxSync(refusalDialog(answer)) !== TRY_AGAIN) {
        exit();
        return false;
      }
    }
  }

  function refuseStart(line) {
    held = false;
    log.error('startup', line);
    dialog.showMessageBoxSync({ type: 'error', buttons: ['Quit'], defaultId: 0, cancelId: 0, message: 'Clodex could not start', detail: line });
    exit();
  }

  return { take, refuseStart, held: () => held };
}

module.exports = { createDesktopHostLock, consumeOverride, refusalDialog, BUTTONS, TRY_AGAIN, QUIT };
