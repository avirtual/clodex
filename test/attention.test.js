const test = require('node:test');
const assert = require('node:assert');

const { classifyNotification } = require('../attention');

test('classifyNotification: permission dialogs', () => {
  assert.strictEqual(classifyNotification({ message: 'Claude needs your permission to use Bash' }), 'permission');
  assert.strictEqual(classifyNotification({ message: 'Claude requesting permission for WebFetch' }), 'permission');
  assert.strictEqual(classifyNotification({ message: 'Approval required to run this command' }), 'permission');
  // title carries the signal, message is generic
  assert.strictEqual(classifyNotification({ title: 'Permission to use Edit', message: 'src/main.js' }), 'permission');
});

test('classifyNotification: a dialog type is decided by notification_type, whatever its wording says', () => {
  for (const notification_type of ['elicitation_dialog', 'worker_permission_prompt', 'agent_needs_input']) {
    assert.strictEqual(classifyNotification({ notification_type, message: 'Claude is waiting for your input' }), 'permission', notification_type);
    assert.strictEqual(classifyNotification({ notification_type, message: 'hello' }), 'permission', notification_type);
  }
  for (const notification_type of ['auth_success', 'agent_completed', 'elicitation_response', 'elicitation_complete']) {
    assert.strictEqual(classifyNotification({ notification_type, message: 'hello' }), 'other', notification_type);
  }
});

test('classifyNotification: idle "waiting for input" chatter is ignored class', () => {
  assert.strictEqual(classifyNotification({ message: 'Claude is waiting for your input' }), 'idle');
  assert.strictEqual(classifyNotification({ message: 'Waiting for input' }), 'idle');
});

test('classifyNotification: unknown/malformed classifies as other (badge, no dm gate)', () => {
  assert.strictEqual(classifyNotification({ message: 'Auth token expired, please run /login' }), 'other');
  assert.strictEqual(classifyNotification({}), 'other');
  assert.strictEqual(classifyNotification(null), 'other');
  assert.strictEqual(classifyNotification({ message: 42 }), 'other');
});

const fs = require('node:fs');
const path = require('node:path');
const { classifyBootScreen, bootDialogNote } = require('../attention');

const screen = (rel) => fs.readFileSync(path.join(__dirname, 'fixtures', rel), 'utf8');

const BOOT_ROWS = [
  ['boot-dialogs/added-folder-trust-2.1.326@120', { kind: 'added-folder-trust', path: '/private/tmp/claude-501/-Users-bogdan-projects-tmux-wb-wrap-ui-t2347-boot-trust/5f328d12-probe/scratchpad/probes/a326-untrusted/messages' }],
  ['split-states/trust@60', { kind: 'folder-trust', path: '/private/tmp/claude-501/-Users-bogdan-projects-tmux-wb-wrap-ui-t1122-spike-composer-anchored-live-strip-over/682adbd3-6bba-4cca-9ad8-d9e8ed7727db/scratchpad/cap/stream-60-5oObVl' }],
  ['split-states/trust@100', { kind: 'folder-trust', path: '/private/tmp/claude-501/-Users-bogdan-projects-tmux-wb-wrap-ui-t1122-spike-composer-anchored-live-strip-over/682adbd3-6bba-4cca-9ad8-d9e8ed7727db/scratchpad/cap/stream-100-GUA391' }],
  ['split-states/trust@200', { kind: 'folder-trust', path: '/private/tmp/claude-501/-Users-bogdan-projects-tmux-wb-wrap-ui-t1122-spike-composer-anchored-live-strip-over/682adbd3-6bba-4cca-9ad8-d9e8ed7727db/scratchpad/cap/stream-200-NBuqMk' }],
  ['split-states/idle@100', null],
  ['split-states/permission@100', null],
];

for (const [rel, expected] of BOOT_ROWS) {
  test(`classifyBootScreen: ${rel} reads as ${expected ? expected.kind : 'no boot dialog'}`, () => {
    assert.deepStrictEqual(classifyBootScreen(screen(`${rel}.screen.txt`)), expected);
  });
}

const INLINE_BOOT_ROWS = [
  ['title scrolled off: the path is read from the line above the body',
    ' /home/bogdan/.clodex/messages\n This session hasn\'t worked here before. Is this a directory you created or one you trust?\n\n ❯ No, exit\n   Yes, add it\n\n Enter to confirm · Esc to cancel\n',
    { kind: 'added-folder-trust', path: '/home/bogdan/.clodex/messages' }],
  ['short window: the path moved to the Adding: footer',
    '────────────────────\n ❯ No, exit\n   Yes, add it\n Enter to confirm · Esc to cancel\n Adding: /home/bogdan/.clodex/sessions/r1/messages\n',
    { kind: 'added-folder-trust', path: '/home/bogdan/.clodex/sessions/r1/messages' }],
  ['a transcript that quotes the dialog words, with the prompt box drawn below it',
    '⏺ The CLI showed "Adding a new directory: /tmp/x" and "This session hasn\'t worked here before" with ❯ No, exit and Yes, add it.\n────────────────────────────────────────\n❯ \n────────────────────────────────────────\n  ? for shortcuts\n',
    null],
  ['the dialog answered: the welcome screen and prompt box rendered after it',
    ' Adding a new directory:\n /tmp/x/messages\n This session hasn\'t worked here before.\n ❯ No, exit\n   Yes, add it\n Enter to confirm · Esc to cancel\n▗ ▗   ▖ ▖  Claude Code v2.1.326\n────────────────────────────────────────\n❯ Try "edit <filepath> to..."\n────────────────────────────────────────\n',
    null],
  ['an option label alone, with no dialog body or title',
    '❯ No, exit\n  Yes, add it\n',
    null],
  ['a dialog that scrolled up under later output, with a ready prompt below it',
    ' Adding a new directory:\n /tmp/x/messages\n This session hasn\'t worked here before.\n ❯ No, exit\n   Yes, add it\n Enter to confirm · Esc to cancel\n⏺ Bash(ls)\n  ⎿  README.md\n     package.json\n⏺ Two files.\n────────────────────────────────────────\n❯ \n────────────────────────────────────────\n',
    null],
  ['a transcript line quoting the dialog\'s words above a ready prompt',
    '⏺ It asked "Adding a new directory: /tmp/x/messages — This session hasn\'t worked here before" and offered No, exit / Yes, add it.\n────────────────────────────────────────\n❯ \n────────────────────────────────────────\n',
    null],
];

for (const [label, text, expected] of INLINE_BOOT_ROWS) {
  test(`classifyBootScreen: ${label}`, () => {
    assert.deepStrictEqual(classifyBootScreen(text), expected);
  });
}

const ANSWERED = JSON.parse(screen('boot-dialogs/added-folder-trust-2.1.326-answered@120.events.json'));
const TERM_ESCAPE_RE = /\x1b\[[0-9;?<>=]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>78MDEc]/g;
const streamUntil = (mark) => {
  const at = ANSWERED.events.findIndex((e) => e.mark === mark);
  assert.ok(at > 0, `ENTER: the capture carries the ${mark} mark`);
  return ANSWERED.events.slice(0, at).filter((e) => e.data).map((e) => e.data).join('').replace(TERM_ESCAPE_RE, '');
};

test('classifyBootScreen on a captured 2.1.326 stream: hits while the dialog is up, misses once "Yes, add it" was chosen', () => {
  assert.deepStrictEqual(classifyBootScreen(streamUntil('enter')), { kind: 'added-folder-trust', path: '/private/tmp/claude-501/probe326/case/messages' });
  const answered = streamUntil('type-x');
  assert.ok(answered.includes('Claude Codev2.1.326'), 'ENTER: the capture reached the REPL after the answer');
  assert.strictEqual(classifyBootScreen(answered), null);
});

test('bootDialogNote names the dialog and quotes its path when it has one', () => {
  assert.strictEqual(bootDialogNote({ kind: 'added-folder-trust', path: '/home/bogdan/.clodex/messages' }),
    'a Claude Code boot dialog is up in its terminal: /home/bogdan/.clodex/messages');
  assert.strictEqual(bootDialogNote({ kind: 'folder-trust', path: null }), 'a Claude Code boot dialog is up in its terminal');
});

const VARIANT_ROWS = [
  ['2.1.332 moving variant: "No, stay put" / "Yes, move here"',
    ' Moving to a new directory:\n /home/bogdan/proj\n This session hasn\'t worked here before. Is this a directory you created or one you trust?\n\n ❯ No, stay put\n   Yes, move here\n\n Enter to confirm · Esc to cancel\n',
    { kind: 'folder-trust-variant', path: '/home/bogdan/proj' }],
  ['2.1.332 settings variant: "No, keep them off" / "Yes, trust it and apply them"',
    ' Now in a new directory:\n /home/bogdan/proj/sub\n Its settings declare project permission rules and/or additional directories.\n ❯ No, keep them off\n   Yes, trust it and apply them\n Enter to confirm · Esc to cancel\n',
    { kind: 'folder-trust-variant', path: '/home/bogdan/proj/sub' }],
  ['2.1.332 add variant with "No, leave it out" in place of "No, exit"',
    ' Adding a new directory:\n /home/bogdan/.clodex/sessions/h1/messages\n This session hasn\'t worked here before.\n ❯ No, leave it out\n   Yes, add it\n Enter to confirm · Esc to cancel\n',
    { kind: 'folder-trust-variant', path: '/home/bogdan/.clodex/sessions/h1/messages' }],
  ['a variant answered: the prompt box drawn below it',
    ' Moving to a new directory:\n /home/bogdan/proj\n This session hasn\'t worked here before.\n ❯ No, stay put\n   Yes, move here\n Enter to confirm\n────────────────────────────────────────\n❯ \n────────────────────────────────────────\n',
    null],
  ['variant option labels alone, with no title or body',
    '❯ No, stay put\n  Yes, move here\n',
    null],
];

for (const [label, text, expected] of VARIANT_ROWS) {
  test(`t2443 classifyBootScreen: ${label}`, () => {
    assert.deepStrictEqual(classifyBootScreen(text), expected);
  });
}

const COMPOSER = `\n${'─'.repeat(60)}\n❯ \n${'─'.repeat(60)}\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n`;
const FOOTER = '\n\n Enter to confirm · Esc to cancel\n';
const BYPASS_FRAME = ' WARNING: Claude Code running in Bypass Permissions mode\n\n In Bypass Permissions mode, Claude Code will not ask for your approval before running potentially dangerous commands.\n This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged.\n\n By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.\n\n';
const RESUME_FRAME = ' Resuming the full session uses a lot of your usage limits. Resuming from a summary uses less.\n\n';
const API_KEY_FRAME = ' Detected a custom API key in your environment\n\n ANTHROPIC_API_KEY: sk-ant-...abcd\n\n Do you want to use this API key?\n\n';
const IMPORTS_FRAME = " Allow external CLAUDE.md file imports?\n\n This project's CLAUDE.md or .claude/rules imports files outside the current working directory. Never allow this for third-party repositories.\n\n External imports:\n   /home/bogdan/shared/rules.md\n\n Important: Only use Claude Code with files you trust. Accessing untrusted files may pose security risks\n\n";
const BYPASS_SCREEN = `${BYPASS_FRAME} ❯ 1. No, exit\n   2. Yes, I accept${FOOTER}`;
const RESUME_SCREEN = `${RESUME_FRAME} ❯ 1. Resume from summary (instant, recommended)\n   2. Resume full session as-is\n   3. Don't ask again${FOOTER}`;
const API_KEY_SCREEN = `${API_KEY_FRAME}   1. Yes\n ❯ 2. No (recommended) ✔${FOOTER}`;
const IMPORTS_SCREEN = `${IMPORTS_FRAME} ❯ 1. Yes, allow external imports\n   2. No, disable external imports${FOOTER}`;
const TRUST_SCREEN = ` Accessing workspace:\n\n /home/bogdan/proj\n\n Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder${FOOTER}`;
const ADDED_SCREEN = ` Adding a new directory:\n /home/bogdan/msgs\n This session hasn't worked here before.\n\n ❯ No, exit\n   Yes, add it${FOOTER}`;

const BYPASS = { kind: 'bypass-permissions', path: null, words: 'it asks to accept Bypass Permissions mode' };
const RESUME = { kind: 'resume-summary', path: null, words: 'it asks whether to resume from a summary or in full' };
const API_KEY = { kind: 'api-key', path: null, words: 'it asks whether to use the API key in its environment' };
const IMPORTS = { kind: 'external-imports', path: null, words: 'it asks whether to allow external CLAUDE.md imports' };

const QUESTION_ROWS = [
  ['accept Bypass Permissions mode', BYPASS_SCREEN, BYPASS],
  ['accept Bypass Permissions mode, options unnumbered and accept first', `${BYPASS_FRAME} ❯ Yes, I accept\n   No, exit${FOOTER}`, BYPASS],
  ['accept Bypass Permissions mode, options repainted after an arrow key', `${BYPASS_SCREEN}   1. No, exit\n ❯ 2. Yes, I accept`, BYPASS],
  ['resume from summary', RESUME_SCREEN, RESUME],
  ['use this API key', API_KEY_SCREEN, API_KEY],
  ['allow external CLAUDE.md imports', IMPORTS_SCREEN, IMPORTS],
  ['folder trust', TRUST_SCREEN, { kind: 'folder-trust', path: '/home/bogdan/proj' }],
  ['added folder trust', ADDED_SCREEN, { kind: 'added-folder-trust', path: '/home/bogdan/msgs' }],
  ['the bypass question painted after an answered folder trust', TRUST_SCREEN + BYPASS_SCREEN, BYPASS],
  ['folder trust painted after an answered API key question', API_KEY_SCREEN + TRUST_SCREEN, { kind: 'folder-trust', path: '/home/bogdan/proj' }],
  ['folder trust painted after an answered imports question', IMPORTS_SCREEN + TRUST_SCREEN, { kind: 'folder-trust', path: '/home/bogdan/proj' }],
  ['the imports question painted after an answered API key question', API_KEY_SCREEN + IMPORTS_SCREEN, IMPORTS],
  ['a normal composer', `▗ ▗   ▖ ▖  Claude Code v2.1.358${COMPOSER}`, null],
  ['the bypass question answered, composer below', BYPASS_SCREEN + COMPOSER, null],
  ['the resume question answered, composer below', RESUME_SCREEN + COMPOSER, null],
  ['the API key question answered, composer below', API_KEY_SCREEN + COMPOSER, null],
  ['the imports question answered, composer below', IMPORTS_SCREEN + COMPOSER, null],
  ['the bypass question scrolled up under 700 characters of output', `${BYPASS_SCREEN}${'x'.repeat(700)}`, null],
  ['the bypass option labels with no warning above', ' ❯ 1. No, exit\n   2. Yes, I accept\n', null],
  ['the resume option labels with no text above', ' ❯ 1. Resume from summary\n   2. Resume full session as-is\n', null],
  ['a bare Yes / No (recommended) list', ' Turn on this option?\n   1. Yes\n ❯ 2. No (recommended)\n', null],
  ['the API key title in prose with no options', ' Detected a custom API key in your environment. Yes, it is set.\n', null],
  ['a /model picker', `${'─'.repeat(60)}\n  Select model\n  Switch between Claude models.\n\n  ❯ 1. Default (recommended) ✔  Opus\n    2. Sonnet\n    3. Haiku\n\n  Enter to set as default · Esc to cancel\n`, null],
];

for (const [label, text, expected] of QUESTION_ROWS) {
  test(`t3203 classifyBootScreen: ${label}`, () => {
    assert.deepStrictEqual(classifyBootScreen(text), expected);
  });
}

for (const rel of ['model@60', 'model@100', 'model@200', 'plan-approve@60', 'plan-approve@100', 'plan-approve@200', 'slash-menu@60', 'slash-menu@100', 'slash-menu@200', 'bypass-idle@100', 'permission@100', 'help@100']) {
  test(`t3203 classifyBootScreen: captured ${rel} is not blocked`, () => {
    assert.strictEqual(classifyBootScreen(screen(`split-states/${rel}.screen.txt`)), null);
  });
}

test('t3203 bootDialogNote names the question when there is no path', () => {
  assert.strictEqual(bootDialogNote(BYPASS), 'a Claude Code boot dialog is up in its terminal: it asks to accept Bypass Permissions mode');
});
