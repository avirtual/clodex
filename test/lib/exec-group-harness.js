'use strict';

const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const { createSessionManager } = require('../../session-manager');
const { isFilenameToken, parseAndValidate, clampReplyBody } = require('../../exec-schema');
const { mkTmpRoot, tmpHomeOs } = require('./tmp-roots');

function mkExecHarness(entry, cmd = 'grp') {
  const REGISTRY_DIR = mkTmpRoot('clx-execgrp-');
  const execDir = path.join(REGISTRY_DIR, 'library', 'exec');
  fs.mkdirSync(execDir, { recursive: true });
  fs.writeFileSync(path.join(execDir, `${cmd}.json`), JSON.stringify({ schema: { type: 'object' }, ...entry }));
  const SessionManager = createSessionManager({
    knownSkillNames: () => [],
    REGISTRY_DIR,
    isFilenameToken,
    parseAndValidate,
    clampReplyBody,
    resolveTeam: () => null,
    os: tmpHomeOs(),
    fs,
    path,
    log: { warn() {}, info() {}, error() {}, debug() {} },
    getPersistence: () => ({ list: () => [], get: (n) => (n === 'seat' ? { execCommands: [cmd] } : null) }),
    childProcess,
  });
  const m = new SessionManager();
  const replies = [];
  m._injectText = (_s, t) => replies.push(t);
  m._broadcast = () => {};
  const session = { name: 'seat', agentType: 'claude', cwd: REGISTRY_DIR };
  const run = () => m._handleExecIntent(session, cmd, '{}');
  return { run, replies, REGISTRY_DIR, m, session };
}

const waitFor = async (pred, ms = 3000) => {
  const start = Date.now();
  while (!pred() && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 10));
  return pred();
};

module.exports = { mkExecHarness, waitFor };
