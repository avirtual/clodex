'use strict';

function openFileWatch(fs, file, onEvent) {
  let watcher = null;
  let closed = false;
  let turns = 0;

  const tick = () => {
    if (closed) return;
    turns -= 1;
    if (turns > 0) setImmediate(tick);
    else onEvent();
  };

  const settle = () => {
    const scheduled = turns > 0;
    turns = 2;
    if (!scheduled) setImmediate(tick);
  };

  const release = () => {
    const old = watcher;
    watcher = null;
    if (old) { try { old.close(); } catch {} }
  };

  const arm = () => {
    release();
    try {
      fs.closeSync(fs.openSync(file, 'a'));
      watcher = fs.watch(file, onWatch);
    } catch {}
  };

  const onWatch = (event) => {
    if (event === 'rename' && !closed) arm();
    onEvent();
    if (!closed) settle();
  };

  arm();
  if (watcher) settle();

  return { close() { closed = true; release(); } };
}

function watchSeatFiles({ fs, files }) {
  const open = files.map(([file, onEvent]) => openFileWatch(fs, file, onEvent));
  return { close() { for (const w of open) w.close(); } };
}

module.exports = { watchSeatFiles };
