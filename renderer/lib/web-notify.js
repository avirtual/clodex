'use strict';
// ── pure notice-builders ──────────────────────────────────────────────────

function attentionNotice(name, attn) {
  const permission = !!attn && attn.kind === 'permission';
  return {
    title: permission ? `${name} needs permission` : `${name} needs you`,
    body: (attn && attn.message) || (permission ? 'Blocked on a permission dialog.' : 'Wants your attention.'),
    // One live notice per session — a re-fire coalesces onto the same tag
    // rather than stacking duplicates.
    tag: `clx-attn-${name}`,
  };
}

function shoutNotice(from, body) {
  return { title: from, body: body || 'wants your attention', tag: `clx-shout-${from}` };
}

function attentionFromBody(body) {
  const m = /^([^:]*): ([\s\S]*)$/.exec(body || '');
  if (!m) return { kind: 'other', message: '' };
  return { kind: m[1], message: m[2] === '(no message)' ? '' : m[2] };
}

function recordNotice(msg, { rowNames, focused }) {
  if (!msg || !msg.from) return null;
  if (msg.type === 'notify') return shoutNotice(msg.from, msg.body);
  if (msg.type !== 'attention' || focused || rowNames.includes(msg.from)) return null;
  return attentionNotice(msg.from, attentionFromBody(msg.body));
}

function finishedNotice(name, id) {
  return { title: `${name} finished`, body: 'Agent completed a turn.', tag: `clx-finished-${name}-${id}` };
}

function nodeNotice(n, id) {
  if (!n || (n.kind !== 'turn-failed' && n.kind !== 'restart-gave-up')) return null;
  if (typeof n.title !== 'string' || typeof n.body !== 'string') return null;
  return { title: n.title, body: n.body, tag: `clx-${n.kind}-${id}` };
}

function updateNotice(notice, id) {
  return { title: notice.title, body: notice.body, tag: `clx-update-${id}` };
}

// Tab title with a leading activity count: "(3) Clodex (2 sessions)". Zero → the
// bare base, so the badge is invisible when nothing needs the human.
function badgeTitle(base, count) {
  const b = base || 'Clodex';
  return count > 0 ? `(${count}) ${b}` : b;
}

// ── side-effect wrapper (injectable for tests) ─────────────────────────────

// deps.Notification lets a test pass a fake constructor with static
// .permission / .requestPermission; in the browser it defaults to the global.
function createWebNotifier(deps = {}) {
  const N = deps.Notification || (typeof Notification !== 'undefined' ? Notification : null);
  let asked = false;

  // Ask ONCE. Chrome gates requestPermission behind a user gesture, so the
  // renderer calls this from the first pointer/key event, not at load.
  const ensurePermission = () => {
    if (!N || asked) return;
    asked = true;
    try {
      if (N.permission === 'default' && typeof N.requestPermission === 'function') {
        Promise.resolve(N.requestPermission()).catch(() => {});
      }
    } catch { /* pre-Promise requestPermission or a locked-down browser */ }
  };

  // Returns the Notification (or null if unsupported / not granted / it threw),
  // so the renderer never has to guard the construction itself.
  const raise = (notice, onClick = null) => {
    if (!N || N.permission !== 'granted' || !notice) return null;
    try {
      const n = new N(notice.title, { body: notice.body, tag: notice.tag });
      if (onClick) n.onclick = onClick;
      return n;
    } catch { return null; }
  };

  return { ensurePermission, raise };
}

module.exports = { attentionNotice, shoutNotice, recordNotice, finishedNotice, nodeNotice, updateNotice, badgeTitle, createWebNotifier };
