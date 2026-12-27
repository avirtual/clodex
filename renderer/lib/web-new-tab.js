'use strict';

const RENAME_HASH = '#rename-workspace';

function disown(tab) {
  try { tab.opener = null; } catch {}
}

function openInNewTab(win, loc, address) {
  const tab = win.open(address, '_blank');
  if (tab) disown(tab);
  else loc.assign(address);
}

async function newWorkspaceInNewTab({ win, loc, api, addressOf }) {
  if (!api.newWorkspace) return;
  const tab = win.open('', '_blank');
  if (tab) disown(tab);
  const closeBlank = () => tab.close();
  if (tab) win.addEventListener('pagehide', closeBlank);
  let id = null;
  try {
    id = await api.newWorkspace();
  } finally {
    if (tab) win.removeEventListener('pagehide', closeBlank);
    if (!id && tab) tab.close();
  }
  if (!id) return;
  if (tab) tab.location.href = new URL(addressOf(id), loc.href).href;
  else loc.assign(addressOf(id));
}

function takeRenameFragment(loc, history) {
  if (loc.hash !== RENAME_HASH) return false;
  history.replaceState(history.state, '', `${loc.pathname}${loc.search}`);
  return true;
}

function renameAfterRestore(win) {
  if (!takeRenameFragment(win.location, win.history)) return null;
  let started = false;
  return (named, start) => {
    if (started) return;
    started = true;
    named.then(() => win.requestAnimationFrame(() => start()), () => {});
  };
}

module.exports = { RENAME_HASH, openInNewTab, newWorkspaceInNewTab, renameAfterRestore };
