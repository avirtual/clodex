'use strict';

const PROMPT_DIR = 'prompts';
const ARCHIVE_RE = /\.asar(?:[\\/]|$)/;

function promptOutsideArchive(file, { fs, path, home }) {
  if (!ARCHIVE_RE.test(file)) return file;
  const dir = path.join(home, PROMPT_DIR);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = path.join(dir, path.basename(file));
  const tmp = `${out}.tmp`;
  fs.writeFileSync(tmp, fs.readFileSync(file, 'utf8'), { mode: 0o600 });
  fs.renameSync(tmp, out);
  return out;
}

module.exports = { promptOutsideArchive, PROMPT_DIR };
