'use strict';
const fs = require('fs'), path = require('path');
const MIN_TAG = 12;

function bottomUp(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const at = path.join(dir, e.name), folder = e.isDirectory();
    return [...(folder ? bottomUp(at) : []), { at, folder }];
  });
}

function removeEmpty(entry) {
  try {
    if (!fs.lstatSync(entry).isDirectory()) return false;
    const inside = bottomUp(entry);
    if (!inside.every((x) => x.folder)) return false;
    for (const { at } of [...inside, { at: entry }]) fs.rmdirSync(at);
    return true;
  } catch { return false; }
}

function cliTempSweep({ base, tag }) {
  if (typeof tag !== 'string' || tag.length < MIN_TAG) throw new Error(`the tag has fewer than ${MIN_TAG} characters`);
  let names;
  try { names = fs.readdirSync(base); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`the CLI's temp folder cannot be read: ${e.code}`);
    names = [];
  }
  const found = names.filter((name) => name.includes(tag));
  const removed = found.filter((name) => removeEmpty(path.join(base, name))).length;
  return { found: found.length, removed, left: found.length - removed };
}

module.exports = { cliTempSweep };
