'use strict';

const { dropText } = require('./drop-paths');
const { SEAT_FILE_MAX, SEAT_FILE_MAX_BYTES } = require('./attach-files');

async function dropToTerminal({ files, read, upload, write, toast, style }) {
  if (files.length > SEAT_FILE_MAX) {
    toast(`at most ${SEAT_FILE_MAX} files per message`);
    return;
  }
  const big = Array.from(files).find((f) => f.size > SEAT_FILE_MAX_BYTES);
  if (big) {
    toast(`file larger than 10 MB: ${big.name}`);
    return;
  }
  const readable = (await Promise.all(Array.from(files, (f) => read(f)))).filter(Boolean);
  if (!readable.length) {
    toast('No readable file.');
    return;
  }
  let reply;
  try {
    reply = await upload(readable.map(({ name, data }) => ({ name, data })));
  } catch {
    reply = null;
  }
  if (!reply || !reply.ok) {
    toast((reply && reply.error) || 'File upload failed.');
    return;
  }
  const text = dropText(reply.paths, style);
  if (text) write(text);
}

module.exports = { dropToTerminal };
