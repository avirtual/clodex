// themes.js — theme application + switching. Chrome retints via CSS
// [data-theme]; each theme also carries an xterm color object (the terminal
// palette lives in JS, not CSS). Owns the persisted-theme read, the pre-paint
// chrome attr, the Preferences picker, and the cross-window onSetTheme sync.
//
// FACTORY (R2): applyTheme live-swaps every open terminal's palette, so it
// needs the sessions Map — the one cross-island reach-in, passed as a factory
// param (named `sessions`, so applyTheme's body stays byte-identical). THEMES is
// imported from lib/constants (it is used nowhere else in renderer.js).

const { THEMES } = require('./lib/constants');
const { themeSync, THEME_MARK } = require('./lib/theme-sync');

function initThemes({ sessions }) {
  const THEME_DEFAULT = 'midnight';
  function themeName() {
    const t = localStorage.getItem('clodex-theme');
    return THEMES[t] ? t : THEME_DEFAULT;
  }
  function currentXtermTheme() { return THEMES[themeName()].xterm; }
  function currentEchoPalette() { return THEMES[themeName()].echo || null; }
  // Apply a theme: retint chrome (data-theme), persist, and live-swap every
  // open terminal's palette. Midnight clears the attr so :root wins.
  let applied = 0;
  function applyTheme(name) {
    applied++;
    if (!THEMES[name]) name = THEME_DEFAULT;
    localStorage.setItem('clodex-theme', name);
    if (name === THEME_DEFAULT) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = name;
    for (const s of sessions.values()) {
      if (s.terminal) s.terminal.options.theme = THEMES[name].xterm;
    }
    const sel = document.getElementById('prefs-theme');
    if (sel && sel.value !== name) sel.value = name; // keep the picker in sync
  }
  // Set the chrome attr before first paint (terminals read currentXtermTheme()
  // at creation, so they're correct without a re-swap).
  (function initTheme() {
    const n = themeName();
    if (n !== THEME_DEFAULT) document.documentElement.dataset.theme = n;
  })();
  // Populate the Preferences theme picker once; apply live on change.
  (function setupThemePicker() {
    const sel = document.getElementById('prefs-theme');
    if (!sel) return;
    sel.innerHTML = Object.entries(THEMES)
      .map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('');
    sel.value = themeName();
    sel.addEventListener('change', () => { applyTheme(sel.value); window.api.setTheme(sel.value); });
  })();
  async function syncNodeTheme() {
    const stored = localStorage.getItem('clodex-theme');
    const marked = localStorage.getItem(THEME_MARK) !== null;
    let act = themeSync({ stored, marked, node: null });
    try {
      if (act.report) await window.api.setTheme(act.report);
      else {
        const before = applied;
        const settings = await window.api.getSettings();
        if (applied !== before) act = { apply: null, mark: true };
        else act = themeSync({ stored, marked, node: settings && settings.theme });
      }
      if (act.apply) applyTheme(act.apply);
      if (act.mark) localStorage.setItem(THEME_MARK, '1');
    } catch {}
  }
  window.api.onSetTheme((name) => applyTheme(name));
  if (window.__CLODEX_WEB__) syncNodeTheme();
  else try { window.api.setTheme(themeName()); } catch {}

  return { currentXtermTheme, currentEchoPalette };
}

module.exports = { initThemes };
