'use strict';

function copyByCommand(text, doc) {
  const focused = doc.activeElement;
  const selection = doc.getSelection();
  const ranges = [];
  for (let i = 0; selection && i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i));
  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  area.style.top = '0';
  doc.body.appendChild(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    return doc.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    doc.body.removeChild(area);
    if (selection) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
    if (focused && focused.focus) focused.focus({ preventScroll: true });
  }
}

function copyText(text, { nav = navigator, doc = document } = {}) {
  const fallback = () => {
    if (!copyByCommand(text, doc)) throw new Error('the browser gave no clipboard');
  };
  const clipboard = nav.clipboard;
  if (!clipboard || typeof clipboard.writeText !== 'function') {
    return new Promise((resolve) => resolve(fallback()));
  }
  return new Promise((resolve) => resolve(clipboard.writeText(text))).then(() => {}, fallback);
}

module.exports = { copyText };
