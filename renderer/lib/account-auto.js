'use strict';

const MODE_LABEL = 'Choose the login for ticket seats:';
const MODE_CHOICES = [['off', 'Off'], ['shadow', 'Shadow (record only)']];

function countsText(counts) {
  const n = (key) => (counts && Number.isFinite(counts[key]) ? counts[key] : 0);
  return `Shadow record: ${n('decisions')} decisions · ${n('wouldDiffer')} would differ · ${n('noneEligible')} with no eligible login`
    + ` · ${n('unknownCandidate')} with an unknown login · ${n('error')} errors`
    + ` · refused while the seat ran: its login ${n('actualRefused')}, the other choice ${n('wouldPickRefused')}`;
}

function droppedText(dropped) {
  const rows = Array.isArray(dropped) ? dropped : [];
  return rows.length ? `Not in the pool: ${rows.map((d) => `${d.label} (${d.why})`).join(', ')}.` : '';
}

function createAccountAuto({ doc, el, save, say, reload }) {
  let auto = null;
  let order = [];

  async function write(patch) {
    let res;
    try { res = await save({ accountAuto: patch }); } catch { res = null; }
    if (!res || res.ok === false) say((res && res.error) || 'The setting could not be saved.', 'error');
    else say(droppedText(res.accountAutoDropped), 'error');
    return reload();
  }

  function paint() {
    if (!el) return;
    el.textContent = '';
    if (!auto) return;
    const line = doc.createElement('label');
    line.className = 'prefs-auto-mode';
    const name = doc.createElement('span');
    name.textContent = MODE_LABEL;
    const select = doc.createElement('select');
    for (const [value, text] of MODE_CHOICES) {
      const opt = doc.createElement('option');
      opt.value = value;
      opt.textContent = text;
      select.appendChild(opt);
    }
    select.value = auto.mode;
    select.addEventListener('change', () => write({ mode: select.value }));
    line.appendChild(name);
    line.appendChild(select);
    el.appendChild(line);
    const counts = doc.createElement('div');
    counts.className = 'hint-text prefs-auto-counts';
    counts.textContent = countsText(auto.counts);
    el.appendChild(counts);
  }

  return {
    load(next, accounts) {
      auto = next ? { ...next, pool: new Set(next.pool || []) } : null;
      order = (accounts || []).map((a) => a.label);
      paint();
    },
    addTick(row, account) {
      if (!auto || !account || account.apiKey === true) return null;
      const label = doc.createElement('label');
      label.className = 'prefs-check prefs-account-pool';
      const box = doc.createElement('input');
      box.type = 'checkbox';
      box.checked = auto.pool.has(account.label);
      const pool = auto.pool;
      box.addEventListener('change', () => {
        if (box.checked) pool.add(account.label);
        else pool.delete(account.label);
        return write({ pool: order.filter((l) => pool.has(l)) });
      });
      const text = doc.createElement('span');
      text.textContent = 'in the pool';
      label.appendChild(box);
      label.appendChild(text);
      row.appendChild(label);
      return box;
    },
  };
}

module.exports = { createAccountAuto, countsText, droppedText };
