'use strict';

const KV_NAME_RE = /(?<![\w.-])([\w.-]+)(["']?\s*[=:]\s*)/g;
const KV_VALUE_RE = /(?:(?:bearer|basic)\s+)?(?:(?:"[^"]*"|'[^']*')[^\s&#,;}\])]*|\S+)/iy;
const FLAG_NAME_RE = /(?:^|(?<=\s))(--?[\w.-]+)(\s+)/g;
const FLAG_VALUE_RE = /(?:(?:bearer|basic)\s+)?(?:(?:"[^"]*"|'[^']*')[^\s&#,;}\])]*|(?!-)\S+)/iy;
const KEY_WORD_RE = /(?:token|secret|password|authorization|bearer|api[-_]?key|access[-_]?key|private[-_]?key|credentials?|passwd|auth)(?:[-_]|$)/i;
const URL_USERINFO_RE = /:\/\/([^\s/?#]*)@/g;
const HTTP_BEFORE_RE = /https?$/i;
const URL_CANDIDATE_RE = /(?<![a-z0-9+.-])([a-z0-9+.-]+):\/\//gi;
const URL_TAIL_RE = /\S*/y;
const ASCII_LETTER_RE = /[a-z]/i;
const WORD_CHAR_RE = /\w/;
const URL_QUERY_PARAM_RE = /([?&]([\w.-]+)=)(?:[^&#\s?]|\?(?![\w.-]+=))*/g;
const URL_QUERY_REST_RE = /[^&#\s]*/y;
const URL_KEY_SIG_RE = /(?:^|[-_.])(?:key|sig)$/i;

function isSecretName(name) {
  return KEY_WORD_RE.test(name.slice(name.lastIndexOf('.') + 1));
}

function maskQueryParam(param, head, name, offset, url) {
  if (!isSecretName(name) && !URL_KEY_SIG_RE.test(name)) return param;
  URL_QUERY_REST_RE.lastIndex = offset + param.length;
  URL_QUERY_PARAM_RE.lastIndex = offset + param.length + URL_QUERY_REST_RE.exec(url)[0].length;
  return head + '[redacted]';
}

function maskNamed(text, nameRe, valueRe) {
  nameRe.lastIndex = 0;
  let out = '';
  let last = 0;
  let m;
  while ((m = nameRe.exec(text)) !== null) {
    if (!isSecretName(m[1])) continue;
    valueRe.lastIndex = nameRe.lastIndex;
    if (valueRe.exec(text) === null) continue;
    out += text.slice(last, m.index) + m[1] + '=[redacted]';
    last = nameRe.lastIndex = valueRe.lastIndex;
  }
  return out + text.slice(last);
}

function schemeStart(text, at, run) {
  for (let i = 0; i < run.length; i++) {
    const prev = i === 0 ? text[at - 1] : run[i - 1];
    if (ASCII_LETTER_RE.test(run[i]) && (prev === undefined || !WORD_CHAR_RE.test(prev))) return i;
  }
  return -1;
}

function maskQuery(url) {
  URL_QUERY_PARAM_RE.lastIndex = 0;
  let out = '';
  let last = 0;
  let m;
  while ((m = URL_QUERY_PARAM_RE.exec(url)) !== null) {
    const masked = maskQueryParam(m[0], m[1], m[2], m.index, url);
    if (masked === m[0]) continue;
    out += url.slice(last, m.index) + masked;
    last = URL_QUERY_PARAM_RE.lastIndex;
  }
  return out + url.slice(last);
}

function maskUrls(text) {
  URL_CANDIDATE_RE.lastIndex = 0;
  let out = '';
  let last = 0;
  let m;
  while ((m = URL_CANDIDATE_RE.exec(text)) !== null) {
    const start = schemeStart(text, m.index, m[1]);
    if (start < 0) {
      URL_CANDIDATE_RE.lastIndex = m.index + m[1].length + 1;
      continue;
    }
    URL_TAIL_RE.lastIndex = URL_CANDIDATE_RE.lastIndex;
    const url = m[0].slice(start) + URL_TAIL_RE.exec(text)[0];
    out += text.slice(last, m.index + start) + maskQuery(url);
    last = URL_CANDIDATE_RE.lastIndex = URL_TAIL_RE.lastIndex;
  }
  return out + text.slice(last);
}

function maskSecrets(text) {
  const masked = maskNamed(maskNamed(String(text), KV_NAME_RE, KV_VALUE_RE), FLAG_NAME_RE, FLAG_VALUE_RE)
    .replace(URL_USERINFO_RE, (all, userinfo, at, text) => {
      if (HTTP_BEFORE_RE.test(text.slice(Math.max(0, at - 5), at))) return '://[redacted]@';
      const colon = userinfo.indexOf(':');
      return colon >= 0 ? `://${userinfo.slice(0, colon)}:[redacted]@` : all;
    });
  return maskUrls(masked);
}


const BARE_TOKEN_PATTERNS = Object.freeze([
  { name: 'private-key-block', re: /-----BEGIN ([A-Z0-9 ]{0,40})PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g, to: '[redacted]' },
  { name: 'jwt', re: /(?<![A-Za-z0-9_.-])eyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, to: '[redacted]' },
  { name: 'bearer', re: /(?<!\w)(bearer)\s+[A-Za-z0-9._~+/=-]{20,}/gi, to: '$1 [redacted]' },
  { name: 'anthropic-key', re: /(?<![\w-])sk-ant-[A-Za-z0-9_-]{20,}/g, to: '[redacted]' },
  { name: 'openai-key', re: /(?<![\w-])sk-[A-Za-z0-9_-]{32,}/g, to: '[redacted]' },
  { name: 'github-token', re: /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{30,}/g, to: '[redacted]' },
  { name: 'github-pat', re: /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{40,}/g, to: '[redacted]' },
  { name: 'google-api-key', re: /(?<![A-Za-z0-9_-])AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, to: '[redacted]' },
  { name: 'slack-token', re: /(?<![A-Za-z0-9-])xox[abprs]-[A-Za-z0-9-]{10,}/g, to: '[redacted]' },
  { name: 'aws-access-key-id', re: /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/g, to: '[redacted]' },
  { name: 'clodex-client-token', re: /opc_[0-9a-fA-F]+/g, to: '[redacted]' },
  { name: 'hex64-token', re: /(?<![0-9a-fA-F])[0-9a-f]{64}(?![0-9a-fA-F])/g, to: '[redacted]' },
]);

function maskBareTokens(text) {
  let out = String(text == null ? '' : text);
  for (const { re, to } of BARE_TOKEN_PATTERNS) out = out.replace(re, to);
  return out;
}

module.exports = { maskSecrets, maskBareTokens, BARE_TOKEN_PATTERNS };
