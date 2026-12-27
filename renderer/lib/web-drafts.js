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
    const left = Number.isInteger(entry.left) && entry.left > 0 && entry.left <= MAX_TEXT ? { left: entry.left } : {};
    entries.set(key, { text: entry.text, at: entry.at, ...left });
  }
  return entries;
}

function createWebDrafts({ storage, now = Date.now }) {
  const inputs = new Map();
  const handed = new Map();
  const owed = new Map();
  let raw = null;
  try {
    raw = storage.getItem(STORE_KEY);
    storage.removeItem(STORE_KEY);
  } catch {}
  const loaded = parseEntries(raw, now());

  function register(key, read, readLeft = () => 0) {
    const input = { read, readLeft };
    inputs.set(key, input);
    return () => { if (inputs.get(key) === input) inputs.delete(key); };
  }

  function take(key) {
    const entry = loaded.get(key);
    loaded.delete(key);
    if (!entry) return '';
    handed.set(key, entry);
    if (entry.left) owed.set(key, entry.left);
    return entry.text;
  }

  function takeLeft(key) {
    const left = owed.get(key) || 0;
    owed.delete(key);
    return left;
  }

  function saveAll() {
    const out = new Map(loaded);
    const at = now();
    for (const [key, { read, readLeft }] of inputs) {
      let text = '';
      let left = 0;
      try { text = String(read() || ''); } catch {}
      try { left = readLeft(); } catch {}
      if (!text.trim() || text.length > MAX_TEXT) continue;
      const prev = handed.get(key);
      out.set(key, { text, at: prev && prev.text === text ? prev.at : at, ...(left > 0 ? { left } : {}) });
    }
    try {
      if (out.size) storage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(out)));
      else storage.removeItem(STORE_KEY);
    } catch {}
  }

  return { register, take, takeLeft, saveAll };
}

function openWebDrafts(win) {
  let storage = null;
  try { storage = win.sessionStorage; } catch {}
  const drafts = createWebDrafts({ storage });
  win.addEventListener('pagehide', () => drafts.saveAll());
  return drafts;
}

module.exports = { MAX_TEXT, createWebDrafts, openWebDrafts };
