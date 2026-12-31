'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
function harnessHash(scripts = path.dirname(__dirname)) {
  const files = ['sandbox-verify.js'];
  const walk = (dir) => { for (const e of fs.readdirSync(path.join(scripts, dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel); else files.push(rel); } };
  walk('sandbox-verify');
  const h = crypto.createHash('sha256');
  for (const rel of files.sort()) h.update(rel).update('\0').update(fs.readFileSync(path.join(scripts, rel))).update('\0');
  return h.digest('hex');
}
module.exports = { harnessHash };
