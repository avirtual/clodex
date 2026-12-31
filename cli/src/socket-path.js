'use strict';

const MAX_SOCKET_PATH = 100;

function validSocketPath(p) {
  if (typeof p !== 'string' || !/^\/[A-Za-z0-9._/-]*$/.test(p)) return false;
  if (Buffer.byteLength(p) > MAX_SOCKET_PATH) return false;
  const segments = p.slice(1).split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return false;
  const last = segments[segments.length - 1];
  return last.endsWith('.sock') && last !== '.sock';
}

module.exports = { validSocketPath, MAX_SOCKET_PATH };
