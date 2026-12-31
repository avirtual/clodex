'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
function harnessHash(scripts = path.dirname(__dirname)) {
  const files = [];
  const visit = (rel) => {
    const file = path.join(scripts, rel), st = fs.lstatSync(file);
    if (st.isDirectory()) for (const name of fs.readdirSync(file)) visit(`${rel}/${name}`);
    else if (st.isFile()) files.push(rel);
    else throw new Error(`neither a regular file nor a folder: ${rel}`);
  };
  for (const top of ['sandbox-verify.js', 'sandbox-verify']) visit(top);
  const h = crypto.createHash('sha256');
  for (const rel of files.sort()) h.update(rel).update('\0').update(fs.readFileSync(path.join(scripts, rel))).update('\0');
  return h.digest('hex');
}
module.exports = { harnessHash };
