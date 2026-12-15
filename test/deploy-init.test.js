'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('helm statefulset pod spec shares the process namespace so the pause container reaps', () => {
  const sts = read('cli/deploy/helm/clodex/templates/statefulset.yaml');
  const pod = /\n  template:\n[\s\S]*?\n    spec:\n([\s\S]*?)\n      containers:\n/.exec(sts);
  assert.ok(pod, 'pod template spec block not found');
  assert.match(pod[1], /^      shareProcessNamespace: true$/m);
});

test('docs show the plain docker run of the product image with --init', () => {
  assert.match(read('docs/how-to.md'), /^docker run -d --init --name clodexctl-edge /m);
  assert.match(read('docs/recipes/aws-ec2.md'), /^\$ docker run -d --init --name clodex-ec2ssm /m);
});

test('the four runners that already supply an init keep it', () => {
  assert.match(read('docker/web/compose.yaml'), /^    init: true\b/m);
  assert.match(read('sandbox.js'), /L\.push\('    init: true'\);/);
  assert.match(read('suite-box.js'), /'--pull', 'never', '--init',/);
  assert.match(read('cli/deploy/clodex-fargate.yaml'), /LinuxParameters:\n\s+InitProcessEnabled: true\n/);
});
