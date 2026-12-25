'use strict';

const crypto = require('node:crypto');
const { isValidPluginId } = require('./plugin-api');

const SIDECAR_NAME = '.clodex-source.json';
const LIBRARY_REPO = 'avirtual/clodex-plugins';

function refError(ref) {
  const s = String(ref);
  const plain = !/[\x00-\x1f\x7f\\]|%[0-9a-f]{2}|\.\./i.test(s)
    && !s.startsWith('/') && !s.split('/').includes('.');
  return plain ? null : `invalid ref: ${JSON.stringify(s)} — give a plain branch, tag or commit name`;
}

function parseSourceSpec(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return { ok: false, error: 'empty source' };
  if (/^git@/i.test(raw) || /^ssh:\/\//i.test(raw)) {
    return { ok: false, error: 'ssh remotes are not supported — use owner/repo or an https://github.com URL' };
  }

  let owner; let repo; let ref = null; let subpath = null;

  if (/^https?:\/\//i.test(raw)) {
    let u;
    try { u = new URL(raw); } catch (e) {
      return { ok: false, error: `not a valid URL: ${(e && e.message) || e}` };
    }
    if (u.protocol !== 'https:') return { ok: false, error: 'only https:// URLs are supported' };
    if (u.hostname.toLowerCase() !== 'github.com') {
      return { ok: false, error: `only github.com URLs are supported, got ${JSON.stringify(u.hostname)}` };
    }
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return { ok: false, error: 'a github.com URL must name an owner and a repo' };
    [owner, repo] = parts;
    const rest = parts.slice(2);
    if (rest.length) {
      if (rest[0] !== 'tree' || rest.length < 2) {
        return { ok: false, error: 'expected /tree/<ref>/<path> after the repo' };
      }
      ref = rest[1];
      subpath = rest.length > 2 ? rest.slice(2).join('/') : null;
    }
  } else {
    const m = /^([^/@:]+)\/([^/@:]+)(?:@([^:]+))?(?::(.+))?$/.exec(raw);
    if (!m) return { ok: false, error: `not a recognized source spec: ${JSON.stringify(raw)}` };
    [, owner, repo, ref, subpath] = m;
    ref = ref || null;
    subpath = subpath || null;
  }

  repo = repo.replace(/\.git$/i, '');

  if (!owner || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(owner)) {
    return { ok: false, error: `invalid owner: ${JSON.stringify(owner)}` };
  }
  if (!repo || !/^[A-Za-z0-9._-]+$/.test(repo) || repo === '.' || repo === '..') {
    return { ok: false, error: `invalid repo name: ${JSON.stringify(repo)}` };
  }
  const badRef = ref ? refError(ref) : null;
  if (badRef) return { ok: false, error: badRef };
  if (subpath != null) {
    subpath = subpath.trim();
    if (subpath.startsWith('/')) return { ok: false, error: 'subpath must be relative, not absolute' };
    if (subpath.split('/').some((seg) => seg === '.' || seg === '..')) {
      return { ok: false, error: 'subpath must not contain . or .. segments' };
    }
    if (!subpath) subpath = null;
  }

  return { ok: true, repo: `${owner}/${repo}`.toLowerCase(), ref: ref || null, subpath: subpath || null };
}

function encodeRefPath(ref) {
  return String(ref).split('/').map(encodeURIComponent).join('/');
}

function createPluginSource(deps) {
  const { fs, path, https, execFile, os } = deps || {};

  function fetchTarball({ repo, ref }, destFile, { maxBytes = 20 * 1024 * 1024 } = {}) {
    if (!https) return Promise.resolve({ ok: false, error: 'no https dependency injected' });
    const badRef = ref ? refError(ref) : null;
    if (badRef) return Promise.resolve({ ok: false, error: badRef });
    return new Promise((resolve) => {
      const base = `https://api.github.com/repos/${repo}/tarball`;
      const url = ref ? `${base}/${encodeRefPath(ref)}` : base;
      const get = (u, redirectsLeft) => {
        const req = https.get(u, { headers: { 'User-Agent': 'Clodex-PluginSource' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) { resolve({ ok: false, error: 'too many redirects' }); return; }
            try {
              get(res.headers.location, redirectsLeft - 1);
            } catch (e) {
              resolve({ ok: false, error: `bad redirect location — ${(e && e.message) || e}` });
            }
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            resolve({ ok: false, error: `HTTP ${res.statusCode} fetching ${u}` });
            return;
          }
          let total = 0;
          let settled = false;
          const done = (result) => { if (!settled) { settled = true; resolve(result); } };
          const out = fs.createWriteStream(destFile);
          res.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
              res.destroy();
              out.destroy();
              try { fs.unlinkSync(destFile); } catch {}
              done({ ok: false, error: `tarball exceeds the ${maxBytes}-byte cap` });
            }
          });
          res.on('error', (e) => done({ ok: false, error: String((e && e.message) || e) }));
          out.on('error', (e) => done({ ok: false, error: String((e && e.message) || e) }));
          out.on('finish', () => done({ ok: true, file: destFile }));
          res.pipe(out);
        });
        req.setTimeout(30_000, () => req.destroy(new Error('timed out')));
        req.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
      };
      get(url, 5);
    });
  }

  function extractPlugin(tarFile, workDir, subpath) {
    if (!execFile) return Promise.resolve({ ok: false, error: 'no execFile dependency injected' });
    return new Promise((resolve) => {
      try { fs.mkdirSync(workDir, { recursive: true }); } catch (e) {
        resolve({ ok: false, error: `could not create ${workDir} — ${(e && e.message) || e}` });
        return;
      }
      execFile('tar', ['-xzf', tarFile, '-C', workDir], (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: `tar extraction failed — ${(stderr && String(stderr).trim()) || (err && err.message) || err}` });
          return;
        }
        let entries;
        try {
          entries = fs.readdirSync(workDir, { withFileTypes: true }).filter((e) => e.isDirectory());
        } catch (e) {
          resolve({ ok: false, error: `could not read ${workDir} — ${(e && e.message) || e}` });
          return;
        }
        if (entries.length !== 1) {
          resolve({ ok: false, error: `expected exactly one top-level directory in the tarball, found ${entries.length}` });
          return;
        }
        const topDir = path.join(workDir, entries[0].name);
        const shaMatch = /-([0-9a-f]{7,40})$/i.exec(entries[0].name);
        const commit = shaMatch ? shaMatch[1] : null;
        const dir = subpath ? path.join(topDir, subpath) : topDir;
        if (dir !== topDir && !dir.startsWith(topDir + path.sep)) {
          resolve({ ok: false, error: 'subpath escapes the extracted directory' });
          return;
        }
        resolve({ ok: true, dir, commit });
      });
    });
  }

  async function fetchLibraryCatalog({ repo = LIBRARY_REPO, ref = null } = {}) {
    const parsed = parseSourceSpec(String(repo == null ? '' : repo));
    if (!parsed.ok) return parsed;
    if (!os) return { ok: false, error: 'no os dependency injected' };
    let work;
    try {
      work = path.join(os.tmpdir(), `clodex-plugin-library-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      fs.mkdirSync(work, { recursive: true });
    } catch (e) {
      return { ok: false, error: `could not create a fetch directory — ${(e && e.message) || e}` };
    }
    const rm = () => { try { fs.rmSync(work, { recursive: true, force: true }); } catch {} };
    const fail = (error) => { rm(); return { ok: false, error }; };
    const wantRef = ref || parsed.ref || null;
    try {
      const tarFile = path.join(work, 'src.tar.gz');
      const fetched = await fetchTarball({ repo: parsed.repo, ref: wantRef }, tarFile);
      if (!fetched.ok) return fail(fetched.error);
      const extracted = await extractPlugin(tarFile, path.join(work, 'x'), null);
      if (!extracted.ok) return fail(extracted.error);
      let entries;
      try {
        entries = fs.readdirSync(extracted.dir, { withFileTypes: true });
      } catch (e) {
        return fail(`could not read the extracted repo — ${(e && e.message) || e}`);
      }
      const plugins = [];
      for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!ent.isDirectory() || ent.name === '_template') continue;
        let m = null;
        try { m = JSON.parse(fs.readFileSync(path.join(extracted.dir, ent.name, 'manifest.json'), 'utf8')); } catch { continue; }
        if (!m || typeof m !== 'object' || !isValidPluginId(m.id)) continue;
        plugins.push({
          id: m.id,
          name: typeof m.name === 'string' && m.name ? m.name : m.id,
          version: typeof m.version === 'string' ? m.version : null,
          subpath: ent.name,
          announce: typeof m.announce === 'string' ? m.announce : null,
        });
      }
      rm();
      return { ok: true, repo: parsed.repo, ref: wantRef, commit: extracted.commit, plugins };
    } catch (e) {
      return fail(String((e && e.message) || e));
    }
  }

  function fetchCommitSha({ repo, ref }) {
    if (!https || !ref || refError(ref)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const url = `https://api.github.com/repos/${repo}/commits/${encodeRefPath(ref)}`;
      const req = https.get(url, {
        headers: { 'User-Agent': 'Clodex-PluginSource', Accept: 'application/vnd.github+json' },
      }, (res) => {
        if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve(typeof parsed.sha === 'string' ? parsed.sha : null);
          } catch { resolve(null); }
        });
        res.on('error', () => resolve(null));
      });
      req.setTimeout(30_000, () => req.destroy(new Error('timed out')));
      req.on('error', () => resolve(null));
    });
  }

  function readSidecar(dir) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, SIDECAR_NAME), 'utf8'));
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch { return null; }
  }

  function walkTree(dir) {
    const out = new Map();
    const visit = (rel) => {
      const full = rel ? path.join(dir, rel) : dir;
      for (const ent of fs.readdirSync(full, { withFileTypes: true })) {
        if (ent.name === SIDECAR_NAME) continue;
        const childRel = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) { out.set(childRel, 'dir'); visit(childRel); } else if (ent.isSymbolicLink()) {
          out.set(childRel, 'link');
        } else {
          out.set(childRel, 'file');
        }
      }
    };
    visit('');
    return out;
  }

  function sameTree(dirA, dirB) {
    try {
      const a = walkTree(dirA);
      const b = walkTree(dirB);
      if (a.size !== b.size) return false;
      for (const [rel, kind] of a) {
        if (b.get(rel) !== kind) return false;
        if (kind === 'file') {
          if (!fs.readFileSync(path.join(dirA, rel)).equals(fs.readFileSync(path.join(dirB, rel)))) return false;
        } else if (kind === 'link') {
          if (fs.readlinkSync(path.join(dirA, rel)) !== fs.readlinkSync(path.join(dirB, rel))) return false;
        }
      }
      return true;
    } catch { return false; }
  }

  function treeDigest(dir) {
    try {
      const hash = crypto.createHash('sha256');
      for (const [rel, kind] of [...walkTree(dir)].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
        const body = kind === 'file' ? fs.readFileSync(path.join(dir, rel))
          : kind === 'link' ? Buffer.from(fs.readlinkSync(path.join(dir, rel))) : Buffer.alloc(0);
        hash.update(`${kind}\0${rel}\0${body.length}\0`);
        hash.update(body);
      }
      return hash.digest('hex');
    } catch { return null; }
  }

  function writeSidecar(dir, meta) {
    const file = path.join(dir, SIDECAR_NAME);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
    fs.renameSync(tmp, file);
  }

  return {
    parseSourceSpec, fetchTarball, extractPlugin, fetchLibraryCatalog,
    fetchCommitSha, readSidecar, sameTree, treeDigest, writeSidecar,
  };
}

module.exports = { createPluginSource, parseSourceSpec, SIDECAR_NAME, LIBRARY_REPO };
