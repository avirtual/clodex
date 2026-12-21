'use strict';

const { ipcDmHidden } = require('./ipc-export');

const HINT_SETTING = 'messagesMovedHint';

function storeOnOf(st) {
  return !!(st && st.ok === true && st.available === true && st.retainDays !== 0);
}

function createDmRoute({ api, desktop }) {
  let storeOn = false;
  let hintSeen = true;
  let gen = 0;

  async function refresh() {
    if (desktop !== true) return storeOn;
    const mine = ++gen;
    let st = null;
    let s = null;
    try { [st, s] = await Promise.all([api.messagesStats(), api.getSettings()]); } catch { st = null; }
    if (mine !== gen) return storeOn;
    hintSeen = !!(s && s[HINT_SETTING] === true);
    storeOn = storeOnOf(st);
    return storeOn;
  }

  function decide(msg) {
    if (desktop !== true || !ipcDmHidden(msg, storeOn)) return 'draw';
    if (hintSeen) return 'hide';
    hintSeen = true;
    Promise.resolve().then(() => api.setSettings({ [HINT_SETTING]: true })).catch(() => {});
    return 'hint';
  }

  return { refresh, decide, storeOn: () => desktop === true && storeOn };
}

module.exports = { createDmRoute, storeOnOf, HINT_SETTING };
