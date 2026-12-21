// ipc-log.js — the IPC-traffic log: a read-only view of every inter-agent
// message, and the drawer host's first tenant (tab id `log`). Owns its rows,
// its export mirror and its own IPC subscription; renderer.js keeps only the
// `appendIpcEntry` handle it needs to log a synthetic deploy-failure line.
//
// The drawer's toggle, layout flip, terminal refit and unread counter moved to
// drawer-host.js — this module now learns about traffic (notify) and about
// becoming visible (onShow) and owns nothing else about the drawer.
//
// DOM-bound, so no unit tests here: a row's badges are decided by
// lib/ipc-export.js's ipcRowParts, shared with the export mirror and pinned there.

const { esc } = require('./lib/format');
const { MAX_EXPORT_LINES, DM_MOVED_LINE, DM_MOVED_EXPORT_HEAD, ipcRowParts, ipcStateKind, formatIpcLine, buildExportText, exportFilename } = require('./lib/ipc-export');

function createIpcLog({ host, openFilePeek, showToast, dmRoute = null }) {
  let ipcLogBody = null;
  let ipcEmpty = null;
  let notify = () => {};

  let ipcMessageCount = 0;
  // Plain-text mirror of the entries for Export — the DOM is display-only.
  // Capped; oldest lines drop first (the file says so when it happens).
  const exportLines = [];
  let exportDropped = 0;

  function clearIpcLog() {
    ipcLogBody.innerHTML = '';
    ipcLogBody.appendChild(ipcEmpty);
    ipcMessageCount = 0;
    exportLines.length = 0;
    exportDropped = 0;
  }

  function exportIpcLog() {
    const head = exportDropped > 0
      ? [`# ${exportDropped} older message(s) dropped (buffer keeps the last ${MAX_EXPORT_LINES})`]
      : [];
    if (exportLines.length && dmRoute && dmRoute.storeOn()) head.push(DM_MOVED_EXPORT_HEAD);
    const text = buildExportText(head.concat(exportLines));
    if (!text) return; // nothing logged yet
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = exportFilename(new Date());
    a.click();
    // Revoke on a delay — revoking synchronously races the download start.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function mount(pane, actions) {
    pane.innerHTML = `
      <div id="ipc-log-body">
        <div id="ipc-empty">No messages yet. Inter-agent traffic will appear here.</div>
      </div>`;
    ipcLogBody = pane.querySelector('#ipc-log-body');
    ipcEmpty = pane.querySelector('#ipc-empty');
    ipcLogBody.addEventListener('click', async (e) => {
      const a = e.target.closest('a.ipc-path');
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      const filePath = a.dataset.path;
      const session = a.dataset.session || null;
      const res = await window.api.fileResolve(session, filePath, null)
        .catch((err) => ({ ok: false, error: String(err) }));
      if (!res || !res.ok) {
        showToast((res && res.error) || `Can't find "${filePath}"`, { kind: 'warn', duration: 4000 });
        return;
      }
      openFilePeek(session, res.path, 'file');
    });

    // Glyphs, not words, matching the icons already beside them in the header
    // (clipboard, ⇕, ▲). The title is the whole affordance, so it must say what
    // the glyph cannot — aria-label carries the same text for screen readers,
    // which get nothing usable from the glyph itself.
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.id = 'ipc-export';
    exportBtn.title = 'Save log as a text file';
    exportBtn.setAttribute('aria-label', 'Save log as a text file');
    exportBtn.textContent = '⤓';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.id = 'ipc-clear';
    clearBtn.title = 'Clear log';
    clearBtn.setAttribute('aria-label', 'Clear log');
    clearBtn.textContent = '⌫';
    exportBtn.addEventListener('click', (e) => { e.stopPropagation(); exportIpcLog(); });
    clearBtn.addEventListener('click', (e) => { e.stopPropagation(); clearIpcLog(); });
    actions.appendChild(exportBtn);
    actions.appendChild(clearBtn);
  }

  function bodyHtml(msg) {
    const text = msg.body;
    const p = msg.path;
    const at = (typeof p === 'string' && p && typeof text === 'string') ? text.indexOf(p) : -1;
    if (at < 0) return esc(text);
    const link = `<a class="ipc-path" href="#" data-path="${esc(p)}" data-session="${esc(msg.to || '')}">${esc(p)}</a>`;
    return `${esc(text.slice(0, at))}${link}${esc(text.slice(at + p.length))}`;
  }

  function renderEntry(msg) {
    // Unmounted: the tab was declined by available(), so there is no pane to
    // render into. The export mirror above still records the line, and
    // peers-ui's deploy-failure call must not throw on the way past.
    if (!ipcLogBody) return;
    if (ipcMessageCount === 0 && ipcEmpty.parentNode === ipcLogBody) ipcEmpty.remove();
    ipcMessageCount++;

    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const entry = document.createElement('div');
    entry.className = 'ipc-entry';

    const { name, session, to } = ipcRowParts(msg);
    const fromBadge = `<span class="ipc-from">${esc(name)}</span>`;
    const arrow = to === null ? '' : `<span class="ipc-arrow">→</span>`;
    const targetBadge = to === null
      ? (session ? `<span class="ipc-session">${esc(session)}</span>` : '')
      : `<span class="ipc-to">${esc(to)}</span>`;
    const kind = ipcStateKind(msg);
    const kindBadge = kind ? `<span class="ipc-kind">${kind}</span>` : '';
    const body = `<span class="ipc-body">${bodyHtml(msg)}</span>`;

    entry.innerHTML = `<span class="ipc-time">${time}</span>${fromBadge}${arrow}${targetBadge}${kindBadge}${body}`;
    ipcLogBody.appendChild(entry);

    // Auto-scroll if already near the bottom
    const nearBottom = ipcLogBody.scrollHeight - ipcLogBody.scrollTop - ipcLogBody.clientHeight < 40;
    if (nearBottom) ipcLogBody.scrollTop = ipcLogBody.scrollHeight;
  }

  function renderDmMovedHint() {
    if (!ipcLogBody) return;
    if (ipcEmpty.parentNode === ipcLogBody) ipcEmpty.remove();
    const line = document.createElement('div');
    line.className = 'ipc-entry ipc-hint';
    const text = document.createElement('span');
    text.className = 'ipc-body';
    text.textContent = DM_MOVED_LINE;
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'ipc-hint-dismiss';
    dismiss.title = 'Dismiss';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.textContent = '×';
    dismiss.addEventListener('click', (e) => { e.stopPropagation(); line.remove(); });
    line.append(text, dismiss);
    ipcLogBody.appendChild(line);
  }

  function appendIpcEntry(msg) {
    const verdict = dmRoute ? dmRoute.decide(msg) : 'draw';
    if (verdict !== 'draw') {
      if (verdict === 'hint') renderDmMovedHint();
      return;
    }
    exportLines.push(formatIpcLine(msg, new Date()));
    if (exportLines.length > MAX_EXPORT_LINES) {
      exportLines.shift();
      exportDropped++;
    }

    renderEntry(msg);

    // The host decides whether this counts as unread — it knows whether the
    // log tab is the visible one.
    notify('activity');
  }

  notify = host.register({
    id: 'log',
    label: 'IPC Traffic',
    available: () => true,
    mount,
    onShow() { ipcLogBody.scrollTop = ipcLogBody.scrollHeight; },
    selection: () => host.domSelection(ipcLogBody),
  });

  window.api.onIpcMessage((msg) => {
    appendIpcEntry(msg);
  });

  return { appendIpcEntry };
}

module.exports = { createIpcLog };
