'use strict';

const ALLOW_ENV = 'CLODEX_ALLOW_INSPECTOR';
const INSPECT_FLAG = /^--?inspect(?:[-_=]|$)/;
const REMOTE_DEBUG_FLAG = /^--?remote-debugging-(?:port|pipe)(?:=|$)/;

const isInspectFlag = (arg) => INSPECT_FLAG.test(arg);
const isRemoteDebugFlag = (arg) => REMOTE_DEBUG_FLAG.test(arg.trim());
const isDebugFlag = (arg) => isInspectFlag(arg) || isRemoteDebugFlag(arg);

function nodeOptionsInspect(value) {
  return String(value || '').split(/\s+/).map((t) => t.replace(/["']/g, '')).some(isInspectFlag);
}

let granted = false;
const inspectorAllowed = () => granted;

function installInspectorGuard({ proc = process, inspector = require('node:inspector') } = {}) {
  const allowed = proc.env[ALLOW_ENV] === '1';
  granted = allowed;
  delete proc.env[ALLOW_ENV];
  proc.on('SIGUSR1', () => {
    if (allowed && !inspector.url()) inspector.open();
  });

  const refuse = (what) => {
    proc.stderr.write(`clodex: refusing to start with ${what}\n`);
    proc.exit(1);
  };
  if (nodeOptionsInspect(proc.env.NODE_OPTIONS)) {
    refuse(`an inspect flag in NODE_OPTIONS, which every agent would inherit; to debug, set ${ALLOW_ENV}=1 and pass --inspect as an argument`);
    return;
  }
  const args = proc.argv.slice(1);
  const flags = [...proc.execArgv, ...(proc.versions.electron ? args : [])];
  if (!allowed && (flags.some(isInspectFlag) || inspector.url())) {
    refuse(`the Node inspector enabled; to debug, set ${ALLOW_ENV}=1 as well`);
    return;
  }
  if (!allowed && args.some(isRemoteDebugFlag)) {
    refuse(`a browser remote-debugging flag; to debug, set ${ALLOW_ENV}=1 as well`);
  }
}

function relaunchOptions(argv = process.argv) {
  const args = argv.slice(1);
  return args.some(isDebugFlag) ? { args: args.filter((a) => !isDebugFlag(a)) } : {};
}

module.exports = { ALLOW_ENV, installInspectorGuard, inspectorAllowed, isInspectFlag, relaunchOptions };
