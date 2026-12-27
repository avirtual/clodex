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

function linuxFiles({ self = '/', groups = {}, procs = [] }) {
  const files = self === null ? { '/proc/self/cgroup': '12:memory:/old\n' } : { '/proc/self/cgroup': `0::${self}\n` };
  for (const [group, g] of Object.entries(groups)) {
    const put = (name, text) => { files[`/sys/fs/cgroup${group === '/' ? '' : group}/${name}`] = text; };
    const events = (n) => `low 0\nhigh 0\nmax 46\noom 4\noom_kill ${n}\noom_group_kill 9\n`;
    if ('max' in g) put('memory.max', `${g.max}\n`);
    if ('anon' in g) put('memory.stat', `inactive_anon 1\nanon ${g.anon}\nfile 7\n`);
    if ('swap' in g) put('memory.swap.current', `${g.swap}\n`);
    if ('kills' in g) put('memory.events', events(g.kills));
    if ('local' in g) put('memory.events.local', events(g.local));
  }
  for (const p of procs) {
    files[`/proc/${p.pid}/cgroup`] = `0::${p.group || '/'}\n`;
    files[`/proc/${p.pid}/status`] = `Name:\t${p.name}\nUmask:\t0022\nUid:\t${p.uid}\t0\t0\t0\n${p.kb ? `VmRSS:\t   ${p.kb} kB\n` : ''}`;
    files[`/proc/${p.pid}/stat`] = `${p.pid} (${p.name}) S 1 1 1 0 -1 4194560 1 2 3 4 5 6 7 8 20 0 1 0 ${p.start} 999 888\n`;
  }
  return files;
}

function mapFsp(files, { pids = null } = {}) {
  const f = { files, reads: [] };
  const gone = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
  f.readFile = async (p) => {
    f.reads.push(p);
    if (!(p in f.files)) throw gone(p);
    return f.files[p];
  };
  f.readdir = async (dir) => {
    f.reads.push(dir);
    if (dir !== '/proc' || f.files['/proc'] === null) throw gone(dir);
    const listed = pids || [...new Set(Object.keys(f.files).map((p) => /^\/proc\/(\d+)\//.exec(p)).filter(Boolean).map((m) => m[1]))];
    return ['self', 'meminfo', ...listed];
  };
  return f;
}

module.exports = { GB, PS, SYSCTL, watchRig, linuxFiles, mapFsp };
