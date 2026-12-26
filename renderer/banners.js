// banners.js — the sidebar notification banners: update (click to open the
// GitHub release), spawn-diagnostics (a broken-install warning — the usual cause
// of "posix_spawnp failed." — so Finder-launched users who never see stdout get
// a pointer to `npx electron-rebuild`; click copies details for a bug report),
// and auth (the proxy can no longer refresh the Claude login).
//
// Mostly self-contained: window.api / lib/copy-text + an injected openInstallSession
// (so the both-CLIs-missing banner can offer Install buttons). Returns the
// setters its callers drive: refreshDiagBanner (createSession re-runs it after a
// spawn failure) and refreshAuthBanner (renderer.js, off the proxy sweep).
//
// The DECISIONS live in tested leaves — tool-gate for the Install buttons,
// lib/login-owed for the auth notice; this only plumbs them.

const { agentInstallButtons } = require('./lib/tool-gate');
const { loginOwedView } = require('./lib/login-owed');
const { copyText } = require('./lib/copy-text');

function flasher(read, write) {
  let timer = null;
  let rest = '';
  return (message) => {
    if (timer) clearTimeout(timer);
    else rest = read();
    write(message);
    timer = setTimeout(() => { timer = null; write(rest); }, 1500);
  };
}

function initBanners({ openInstallSession, getBoxLabel = () => null } = {}) {
  // ---- Update banner ----
  const updateBanner = document.getElementById('update-banner');
  const updateText = document.getElementById('update-text');

  function showUpdateBanner(info) {
    if (!info || !info.version) return;
    updateText.textContent = `Update available: v${info.version}`;
    updateBanner.classList.remove('hidden');
  }

  updateBanner.addEventListener('click', () => {
    window.api.openUpdate();
  });

  // Check if an update was already detected before the renderer loaded
  window.api.getUpdateInfo().then(showUpdateBanner);

  // Listen for updates detected while running
  window.api.onUpdateAvailable(showUpdateBanner);

  // ---- Spawn diagnostics banner ----
  const diagBanner = document.getElementById('diag-banner');
  const diagText = document.getElementById('diag-text');
  const diagActions = document.getElementById('diag-actions');
  let diagDetails = '';

  // Offer Install buttons only when a missing agent CLI is the warning's ACTUAL
  // cause (cliMissingIsCause, from the diagnostics payload — single-sources
  // engine.diagWarning's precedence). A helper/arch/PATH warning gets no buttons:
  // installing a CLI wouldn't fix it. Best-effort — a probe throw leaves the
  // banner as text-only.
  //
  // Latest-wins serialization (matching renderer's token pattern): two
  // overlapping refreshDiagBanner calls each await toolsCheck; without a guard
  // their clear/append could interleave and briefly duplicate buttons. A stale
  // run bails after its await WITHOUT touching the DOM, so only the newest call
  // clears + rebuilds #diag-actions.
  let diagInstallToken = 0;
  async function refreshDiagInstallButtons(cliMissingIsCause) {
    if (!diagActions) return;
    const token = ++diagInstallToken;
    if (!cliMissingIsCause || typeof openInstallSession !== 'function') {
      diagActions.textContent = '';
      return;
    }
    let check = null;
    try { check = await window.api.toolsCheck(); } catch { check = null; }
    if (token !== diagInstallToken) return; // a newer refresh superseded us
    diagActions.textContent = '';
    for (const install of agentInstallButtons(check)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tool-install-btn';
      btn.textContent = install.label;
      btn.title = `Run: ${install.command}`;
      // The banner itself copies diagnostics on click — don't let a button do that.
      btn.addEventListener('click', (e) => { e.stopPropagation(); openInstallSession(install); });
      diagActions.appendChild(btn);
    }
  }

  async function refreshDiagBanner() {
    try {
      const d = await window.api.getDiagnostics();
      if (d && d.warning) {
        diagText.textContent = d.warning;
        diagDetails = `${d.warning}\n${d.summary}\nhelper=${d.helperPath}`;
        diagBanner.classList.remove('hidden');
        refreshDiagInstallButtons(d.cliMissingIsCause);
      } else {
        diagBanner.classList.add('hidden');
        if (diagActions) diagActions.textContent = '';
      }
    } catch { /* diagnostics are best-effort */ }
  }

  const sayDiag = flasher(() => diagText.textContent, (v) => { diagText.textContent = v; });
  // Clicking copies the full details so users can paste them into a bug report.
  diagBanner.addEventListener('click', () => {
    if (!diagDetails) return;
    copyText(diagDetails).then(() => sayDiag('Copied diagnostics to clipboard'), () => sayDiag('Could not copy'));
  });

  const authBanner = document.getElementById('auth-banner');
  const authText = document.getElementById('auth-text');
  const authCmd = document.getElementById('auth-cmd');
  let authCommand = '';

  if (authCmd) {
    const sayAuth = flasher(() => authCmd.dataset.tip, (v) => { authCmd.dataset.tip = v; });
    authCmd.addEventListener('click', () => {
      if (!authCommand) return;
      copyText(authCommand).then(() => sayAuth('Copied'), () => sayAuth('Could not copy'));
    });
  }

  function refreshAuthBanner(proxyEntries, accounts) {
    if (!authBanner) return;
    const v = loginOwedView(proxyEntries, { boxLabel: getBoxLabel(), accounts: accounts || [] });
    if (v.hidden) {
      authBanner.classList.add('hidden');
      return;
    }
    if (authText) authText.textContent = v.text;
    authCommand = v.command || '';
    if (authCmd) authCmd.textContent = authCommand;
    authBanner.dataset.tip = v.tip;
    authBanner.classList.remove('hidden');
  }

  refreshDiagBanner();

  return { refreshDiagBanner, refreshAuthBanner };
}

module.exports = { initBanners };
