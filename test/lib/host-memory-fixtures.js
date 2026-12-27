'use strict';

const GB = 1024 ** 3;
const SYSCTL = (level) => `${level}\ntotal = 4096.00M  used = 1536.50M  free = 2559.50M  (encrypted)\n`;
const PS = [
  '  612     0 17825792 Sat Dec 26 08:00:01 2026     /usr/libexec/vmhost',
  ' 4711   501  3145728 Sun Dec 27 09:15:30 2026     /Applications/Leaky App.app/Contents/MacOS/Leaky App',
  '',
].join('\n');

function watchRig({ level = 4, ps = PS, platform = 'darwin', hold = false, over = {} } = {}) {
  const r = { calls: [], held: [], timers: [], cleared: [], notes: [], osNotes: [], lines: [], on: true, level };
  const say = (lvl) => (tag, msg) => r.lines.push(`${lvl} ${tag} ${msg}`);
  r.deps = {
    addNote: (n) => { r.notes.push(n); },
    notifyOS: (o) => { r.osNotes.push(o); },
    enabled: () => r.on,
    log: { info: say('info'), warn: say('warn') },
    nodeName: () => 'studio',
    execFile: (cmd, args, opts, cb) => {
      r.calls.push({ cmd, args, opts });
      const done = () => cb(null, cmd === 'ps' ? ps : SYSCTL(r.level), '');
      if (hold) r.held.push(done); else done();
    },
    os: { platform: () => platform, totalmem: () => 48 * GB, userInfo: () => ({ uid: 501 }) },
    setTimer: (fn, ms) => { const h = { fn, ms, unrefs: 0, unref() { h.unrefs += 1; } }; r.timers.push(h); return h; },
    clearTimer: (h) => { r.cleared.push(h); },
    ...over,
  };
  r.settle = () => new Promise((resolve) => setImmediate(resolve));
  r.fire = () => r.timers[r.timers.length - 1].fn();
  r.tick = async () => { r.fire(); await r.settle(); };
  return r;
}

module.exports = { GB, PS, SYSCTL, watchRig };
