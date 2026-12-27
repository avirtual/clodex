'use strict';

const STORE_KEY = 'clodex-web-drafts';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_TEXT = 200000;

function parseEntries(raw, nowMs) {
  const entries = new Map();
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { return entries; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return entries;
  for (const [key, entry] of Object.entries(parsed)) {
    if (!entry || typeof entry.text !== 'string' || !Number.isFinite(entry.at)) continue;
    if (nowMs - entry.at > MAX_AGE_MS) continue;
    entries.set(key, { text: entry.text, at: entry.at });
  }
  return entries;
}

function createWebDrafts({ storage, now = Date.now }) {
  const inputs = new Map();
  let raw = null;
  try {
    raw = storage.getItem(STORE_KEY);
    storage.removeItem(STORE_KEY);
  } catch {}
  const loaded = parseEntries(raw, now());

  function register(key, read) {
    inputs.set(key, read);
    return () => { if (inputs.get(key) === read) inputs.delete(key); };
  }

  function take(key) {
    const entry = loaded.get(key);
    loaded.delete(key);
    return entry ? entry.text : '';
  }

  function saveAll() {
    const out = new Map(loaded);
    const at = now();
    for (const [key, read] of inputs) {
      let text = '';
      try { text = String(read() || ''); } catch {}
      if (!text.trim() || text.length > MAX_TEXT) continue;
      out.set(key, { text, at });
    }
    try {
      if (out.size) storage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(out)));
      else storage.removeItem(STORE_KEY);
    } catch {}
  }

  return { register, take, saveAll };
}

function openWebDrafts(win) {
  let storage = null;
  try { storage = win.sessionStorage; } catch {}
  const drafts = createWebDrafts({ storage });
  win.addEventListener('pagehide', () => drafts.saveAll());
  return drafts;
}

module.exports = { createWebDrafts, openWebDrafts };
