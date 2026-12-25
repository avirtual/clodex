const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const chartDir = path.join(__dirname, '..', 'cli/deploy/helm/clodex');
const probe = spawnSync('helm', ['version'], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
const noHelm = Boolean(probe.error && probe.error.code === 'ENOENT');

function podTemplate(sets) {
  const args = ['template', 't', chartDir, '--show-only', 'templates/statefulset.yaml'];
  for (const s of sets) args.push('--set', s);
  const r = spawnSync('helm', args, { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.strictEqual(r.status, 0, 'helm template failed: ' + (r.stderr || r.error));
  const m = /\n  template:\n([\s\S]*?)(\n  volumeClaimTemplates:|$)/.exec(r.stdout);
  assert.ok(m, 'ENTER: rendered pod template');
  return m[1];
}

test('the pod template carries a checksum of the chart-managed Secret', () => {
  const sts = fs.readFileSync(path.join(chartDir, 'templates/statefulset.yaml'), 'utf8');
  assert.ok(sts.includes([
    '      {{- if .Values.secrets.wireToken }}',
    '      annotations:',
    '        checksum/secret: {{ include (print $.Template.BasePath "/secret.yaml") . | sha256sum }}',
    '      {{- end }}',
    '    spec:',
  ].join('\n')));
});

test('a changed login changes the rendered pod template and the same login does not', { skip: noHelm && 'helm not installed; the template text is pinned above' }, () => {
  const wire = 'secrets.wireToken=fake-wire';
  const first = podTemplate([wire, 'secrets.oauthToken=fake-login-one']);
  assert.match(first, /checksum\/secret: [0-9a-f]{64}\n/);
  assert.strictEqual(podTemplate([wire, 'secrets.oauthToken=fake-login-one']), first);
  assert.notStrictEqual(podTemplate([wire, 'secrets.oauthToken=fake-login-two']), first);
  assert.notStrictEqual(podTemplate([wire]), first);
});

test('an operator-managed Secret renders with no checksum annotation', { skip: noHelm && 'helm not installed; the template text is pinned above' }, () => {
  for (const sets of [[], ['secrets.existingSecret=someone-elses'], ['secrets.oauthToken=fake-login-one']]) {
    const rendered = podTemplate(sets);
    assert.match(rendered, /secretName: /);
    assert.doesNotMatch(rendered, /checksum\/secret/);
  }
});
