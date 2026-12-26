'use strict';

const { dropText } = require('./drop-paths');

async function dropToTerminal({ files, read, upload, write, toast, style }) {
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
