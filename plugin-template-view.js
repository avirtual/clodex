'use strict';

const { redactUrl, hasUrlCredentials, redactProxy } = require('./url-credentials');
const { peekFile, peekInt, RAW_CHUNK_MAX, PEEK_MAX_BYTES } = require('./file-peek');

const templateOf = (text) => {
  try {
    const t = JSON.parse(text);
    return t && typeof t === 'object' && !Array.isArray(t) ? t : null;
  } catch { return null; }
};

const shownTemplateText = (text) => {
  const t = templateOf(text);
  return t && hasUrlCredentials(t.proxy) ? JSON.stringify(redactProxy(t), null, 2) : text;
};

const shownTemplateDiff = (diff) => diff.replace(/("proxy"\s*:\s*")((?:[^"\\]|\\.)*)/g, (line, key, text) => {
  let url;
  try { url = JSON.parse(`"${text}"`); } catch { return key; }
  return hasUrlCredentials(url) ? key + JSON.stringify(redactUrl(url)).slice(1, -1) : line;
});

function createPluginTemplateView({ fs, isTemplateFile }) {
  const shownTemplatePeek = (file, opts, got) => {
    if (!got || !got.ok || (got.binary && !opts.raw)) return got;
    if (!opts.raw && !got.truncated && !got.offset) {
      const content = shownTemplateText(got.content);
      if (content === got.content) return got;
      const length = Buffer.byteLength(content);
      return { ...got, content, length, size: length };
    }
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch (err) { return { ok: false, code: 'unreadable', error: err.message }; }
    const text = bytes.toString('utf8');
    const shown = shownTemplateText(text);
    if (!opts.raw) {
      const error = bytes.length > PEEK_MAX_BYTES ? 'this template is too large to show here' : 'this template can only be shown whole';
      return shown === text ? got : { ok: false, code: 'unreadable', error };
    }
    const all = shown === text ? bytes : Buffer.from(shown);
    const offset = Math.min(peekInt(opts.offset, 0), all.length);
    const chunk = all.subarray(offset, offset + Math.min(peekInt(opts.length, RAW_CHUNK_MAX), RAW_CHUNK_MAX));
    return { ...got, size: all.length, offset, length: chunk.length, truncated: offset + chunk.length < all.length, content: chunk.toString('base64') };
  };
  return {
    text: (file, text) => (isTemplateFile(file) ? shownTemplateText(text) : text),
    peek: (file, opts = {}) => {
      const got = peekFile(file, opts);
      return isTemplateFile(file) ? shownTemplatePeek(file, opts, got) : got;
    },
    diff: (file, got) => (got && typeof got.diff === 'string' && isTemplateFile(file) ? { ...got, diff: shownTemplateDiff(got.diff) } : got),
  };
}

module.exports = { createPluginTemplateView, templateOf, shownTemplateDiff };
