'use strict';

function openSeatTerminal(name, { hasSession, switchSession, hasTerminalTab, openTerm }) {
  if (!hasSession(name)) return false;
  switchSession(name);
  if (hasTerminalTab(name)) openTerm();
  return true;
}

function openNodeFile(filePath, { activeSession, isLocalSession, openFilePeek, showToast }, { tail = false } = {}) {
  if (!activeSession || !isLocalSession(activeSession)) {
    showToast('Select a session on this machine to view the file beside it.', { kind: 'warn' });
    return false;
  }
  if (tail) openFilePeek(activeSession, filePath, 'file', null, false, null, { tail: true });
  else openFilePeek(activeSession, filePath, 'file');
  return true;
}

module.exports = { openSeatTerminal, openNodeFile };
