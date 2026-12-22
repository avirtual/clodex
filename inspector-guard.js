'use strict';

const ALLOW_ENV = 'CLODEX_ALLOW_INSPECTOR';
const INSPECT_FLAG = /^--?inspect(?:[-_=]|$)/;

const isInspectFlag = (arg) => INSPECT_FLAG.test(arg);

function nodeOptionsInspect(value) {
  return String(value || '').split(/\s+/).map((t) => t.replace(/["']/g, '')).some(isInspectFlag);
}

function installInspectorGuard({ proc = process, inspector = require('node:inspector') } = {}) {
  const allowed = proc.env[ALLOW_ENV] === '1';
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
  const flags = [...proc.execArgv, ...(proc.versions.electron ? proc.argv.slice(1) : [])];
  if (!allowed && (flags.some(isInspectFlag) || inspector.url())) {
    refuse(`the Node inspector enabled; to debug, set ${ALLOW_ENV}=1 as well`);
  }
}

function relaunchOptions(argv = process.argv) {
  const args = argv.slice(1);
  return args.some(isInspectFlag) ? { args: args.filter((a) => !isInspectFlag(a)) } : {};
}

module.exports = { ALLOW_ENV, installInspectorGuard, relaunchOptions };
