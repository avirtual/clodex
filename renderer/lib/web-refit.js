'use strict';

function refitOnReturn({ win, doc, raf, refit }) {
  if (!win.__CLODEX_WEB__) return;
  let pending = false;
  const schedule = () => {
    if (pending || doc.hidden) return;
    pending = true;
    raf(() => {
      pending = false;
      if (!doc.hidden) refit();
    });
  };
  win.addEventListener('focus', schedule);
  doc.addEventListener('visibilitychange', schedule);
}

module.exports = { refitOnReturn };
