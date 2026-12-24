'use strict';

const USERINFO_RE = /^(\s*(?:[a-z][a-z0-9+.-]*:(?=[\\/]))?[\\/]*)([^\\/?#]*)@/i;

function userinfoOf(url) {
  const m = typeof url === 'string' ? USERINFO_RE.exec(url) : null;
  return m ? m[2] : null;
}

function hasUrlCredentials(url) {
  return !!userinfoOf(url);
}

function redactUrl(url) {
  return typeof url === 'string' ? url.replace(USERINFO_RE, '$1') : url;
}

const sameAddress = (url) => redactUrl(url).trim().replace(/\/+$/, '');

function restoreUrl(url, stored) {
  if (typeof url !== 'string' || !url.trim()) return url;
  const given = userinfoOf(url);
  if (given) return url;
  if (given === '') return redactUrl(url);
  const kept = stored.find((s) => hasUrlCredentials(s) && sameAddress(s) === sameAddress(url));
  return kept === undefined ? url : kept;
}

function redactProxy(row) {
  if (!row || typeof row !== 'object') return row;
  return { ...row, proxy: redactUrl(row.proxy), proxyHasCredentials: hasUrlCredentials(row.proxy) };
}

function createProxyRestore({ settings, templates, entries }) {
  const rows = (read) => { try { return read() || []; } catch { return []; } };
  return (proxy, own = []) => {
    if (typeof proxy !== 'string') return proxy;
    const s = settings() || {};
    return restoreUrl(proxy, [
      ...own, s.lastCustomProxyUrl, s.proxyUrl,
      ...rows(templates).map((t) => t && t.proxy), ...rows(entries).map((e) => e && e.proxy),
    ]);
  };
}

module.exports = { hasUrlCredentials, redactUrl, restoreUrl, redactProxy, createProxyRestore };
