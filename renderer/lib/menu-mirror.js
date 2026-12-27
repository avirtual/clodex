'use strict';

const { bracketPaste } = require('./composer-voice');

const BACKSPACE = '\x7f';
const MIRROR_DRAFT = /^\/\S*$/u;
const ARROWS = { ArrowDown: '\x1b[B', ArrowUp: '\x1b[A' };

const isMirrorDraft = (text) => typeof text === 'string' && MIRROR_DRAFT.test(text);
const paste = bracketPaste;
const lengthOf = (text) => Array.from(text).length;
const completionOf = (name) => String(name || '').split(/\s/u)[0];

function createMenuMirror() {
  let on = false;
  let sent = '';
  let slack = 0;
  let stale = false;
  let read = null;
  let owed = 0;
  let cut = null;

  const hasRows = () => !!(read && Array.isArray(read.rows) && read.rows.length > 0);

  function reset() {
    on = false;
    sent = '';
    slack = 0;
    stale = false;
    read = null;
  }

  function erase() {
    return BACKSPACE.repeat(lengthOf(sent) + slack);
  }

  function carry(text, left = 0) {
    const next = String(text == null ? '' : text);
    if (!isMirrorDraft(next)) {
      if (left > 0) owed = left + 1;
      return;
    }
    on = true;
    sent = next;
    slack = 1 + Math.max(0, left - lengthOf(next));
    stale = true;
  }

  function settle() {
    if (!owed) return [];
    const writes = [BACKSPACE.repeat(owed)];
    owed = 0;
    return writes;
  }

  const held = () => (on ? lengthOf(sent) + Math.max(0, slack - 1) : 0);

  function disconnected() {
    if (cut === null) cut = owed ? owed - 1 : held();
  }

  function leftover() {
    if (cut !== null) return cut;
    if (owed) return owed - 1;
    return slack > 1 ? held() : 0;
  }

  function draft(text) {
    const writes = mirrorWrites(text);
    return writes.length ? [...settle(), ...writes] : writes;
  }

  function mirrorWrites(text) {
    const next = String(text == null ? '' : text);
    if (!isMirrorDraft(next)) {
      if (!on) return [];
      const writes = [erase()];
      reset();
      return writes;
    }
    if (!on) {
      on = true;
      sent = next;
      slack = 0;
      return [paste(next)];
    }
    if (next === sent && !stale) return [];
    const prev = sent;
    sent = next;
    if (!slack && next.startsWith(prev) && lengthOf(next) === lengthOf(prev) + 1) return [next.slice(prev.length)];
    if (!slack && prev.startsWith(next) && lengthOf(prev) === lengthOf(next) + 1) return [BACKSPACE];
    const writes = [BACKSPACE.repeat(lengthOf(prev) + slack), paste(next)];
    slack = 0;
    stale = false;
    return writes;
  }

  function submit() {
    reset();
    return ['\r'];
  }

  function key(e) {
    if (!on || !e || e.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return null;
    if (ARROWS[e.key]) return hasRows() ? { writes: [ARROWS[e.key]] } : null;
    if (e.key === 'Tab') {
      if (!hasRows()) return { writes: [] };
      const row = read.rows.find((r) => r.selected) || read.rows[0];
      sent = completionOf(row.name);
      slack = 1;
      stale = false;
      return { writes: ['\t'], draft: sent };
    }
    if (e.key === 'Escape') {
      const writes = [erase()];
      reset();
      return { writes, draft: '' };
    }
    if (e.key === 'Enter') {
      const row = hasRows() ? read.rows.find((r) => r.selected) : null;
      const command = row ? completionOf(row.name) : sent;
      const resync = stale && !row ? draft(sent) : [];
      return { writes: [...resync, ...submit()], draft: '', command };
    }
    return null;
  }

  return {
    on: () => on,
    sent: () => sent,
    hasRows,
    read: () => read,
    setRead(result) { read = on ? result || null : null; },
    carry,
    settle,
    disconnected,
    leftover,
    draft,
    key,
    submit,
    dispose() {
      reset();
      owed = 0;
      cut = null;
    },
  };
}

module.exports = { BACKSPACE, isMirrorDraft, createMenuMirror };
