'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const D = require('../src/deploy');
const { mkTmpRoot } = require('../../test/lib/tmp-roots');

const LIMIT = { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' };
const VALUE = 'tok-made-up-1';
const VALID = { text: `${VALUE}\n` };
const BY_FILE = '[Service]\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=%h/.config/clodex/tokens/remote-token\n';
const PLAIN = `[Service]\nEnvironment=CLODEX_REMOTE_TOKEN=${VALUE}\n`;
const BOTH = `${BY_FILE}Environment=CLODEX_REMOTE_TOKEN=${VALUE}\n`;
const OTHER_PATH = '[Service]\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=/srv/other\n';
const IN_SETTINGS = 'CLODEX_REMOTE_TOKEN=tok-made-up-2\n';
const TOKEN = { CLODEX_WIRE_GATE: 'token' };
const ROTATE = { CLODEX_WIRE_GATE: 'rotate' };
const DECLINE = { CLODEX_WIRE_GATE: 'decline' };
const FRESH = { CLODEX_WIRE_GATE_FRESH: 'token' };

const PLAN_ROWS = [
  ['nothing anywhere, no input', {}, {}, 'none', 'none'],
  ['nothing anywhere, input token', TOKEN, {}, 'create', 'create'],
  ['nothing but the unit, input token', TOKEN, { unit: true }, 'create', 'create'],
  ['nothing anywhere, fresh input', FRESH, {}, 'create', 'create'],
  ['a unit without its drop-in, fresh input', FRESH, { unit: true }, 'none', 'none'],
  ['a unit without its drop-in, no input', {}, { unit: true }, 'none', 'none'],
  ['a unit that is a dangling link, fresh input', FRESH, { unitLink: true }, 'none', 'none'],
  ['nothing anywhere, another fresh value', { CLODEX_WIRE_GATE_FRESH: 'yes' }, {}, 'none', 'none'],
  ['nothing anywhere, input decline', DECLINE, {}, 'decline', 'decline'],
  ['nothing anywhere, input decline beside the fresh input', { ...DECLINE, ...FRESH }, {}, 'decline', 'decline'],
  ['nothing but the unit, input rotate', ROTATE, { unit: true }, 'none', 'none'],
  ['settings without a token, input token', TOKEN, { settings: 'OTHER=x\nCLODEX_REMOTE_TOKEN= \n' }, 'create', 'create'],

  ['file and drop-in, no input', {}, { file: VALID, dropin: BY_FILE, unit: true }, 'keep', 'stop-token-file-unused'],
  ['file and a drop-in without a unit, fresh input', FRESH, { file: VALID, dropin: BY_FILE }, 'keep', 'stop-token-file-unused'],
  ['file and drop-in, input token', TOKEN, { file: VALID, dropin: BY_FILE, unit: true }, 'keep', 'adopt'],
  ['file and drop-in, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, unit: true }, 'rotate', 'rotate'],
  ['file and drop-in, input decline', DECLINE, { file: VALID, dropin: BY_FILE, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['file and a drop-in with the full path', {}, { file: VALID, dropinPath: true, unit: true }, 'keep', 'stop-token-file-unused'],
  ['file without a newline at its end', {}, { file: { text: VALUE }, dropin: BY_FILE }, 'keep', 'stop-token-file-unused'],
  ['file and a drop-in with both lines', {}, { file: VALID, dropin: BOTH, unit: true }, 'keep', 'keep'],

  ['plain drop-in and no file, no input', {}, { dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in without a unit, fresh input', FRESH, { dropin: PLAIN }, 'keep', 'keep'],
  ['plain drop-in and no file, input token', TOKEN, { dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and no file, input rotate', ROTATE, { dropin: PLAIN, unit: true }, 'rotate', 'rotate'],
  ['plain drop-in and no file, input decline', DECLINE, { dropin: PLAIN, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['plain drop-in and a file', {}, { file: VALID, dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and an empty file, no input', {}, { file: { text: '' }, dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and an empty file, input token', TOKEN, { file: { text: '' }, dropin: PLAIN, unit: true }, 'keep', 'keep'],
  ['plain drop-in and an empty file, input rotate', ROTATE, { file: { text: '' }, dropin: PLAIN, unit: true }, 'rotate', 'rotate'],
  ['plain drop-in and an empty file, input decline', DECLINE, { file: { text: '' }, dropin: PLAIN, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['drop-in with both lines and an empty file', {}, { file: { text: '' }, dropin: BOTH, unit: true }, 'stop-token-file-invalid', 'keep'],

  ['drop-in, file missing, no input', {}, { dropin: BY_FILE, unit: true }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['drop-in, file missing, fresh input', FRESH, { dropin: BY_FILE }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['drop-in, file missing, input decline', DECLINE, { dropin: BY_FILE }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['drop-in, file missing, input token', TOKEN, { dropin: BY_FILE, unit: true }, 'rotate', 'rotate'],
  ['drop-in, file missing, input rotate', ROTATE, { dropin: BY_FILE, unit: true }, 'rotate', 'rotate'],
  ['drop-in with both lines, file missing', {}, { dropin: BOTH, unit: true }, 'stop-token-file-missing', 'keep'],
  ['drop-in, a link in place of the file', {}, { link: true, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, a dangling link in place of the file', {}, { link: 'dangling', dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with mode 644', {}, { file: { ...VALID, mode: 0o644 }, dropin: BY_FILE, notRoot: true }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with mode 400', {}, { file: { ...VALID, mode: 0o400 }, dropin: BY_FILE, notRoot: true }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file of another user', {}, { file: VALID, dropin: BY_FILE, otherUser: true, notRoot: true }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, empty file', {}, { file: { text: '' }, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with only spaces', {}, { file: { text: '  \n\n' }, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, file with two lines', {}, { file: { text: `${VALUE}\n${VALUE}\n` }, dropin: BY_FILE }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['drop-in, empty file, input token', TOKEN, { file: { text: '' }, dropin: BY_FILE }, 'rotate', 'rotate'],
  ['drop-in, empty file, input rotate', ROTATE, { file: { text: '' }, dropin: BY_FILE }, 'rotate', 'rotate'],
  ['empty file, no drop-in', {}, { file: { text: '' } }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['empty file, no drop-in, input token', TOKEN, { file: { text: '' } }, 'rotate', 'rotate'],

  ['file, no drop-in, no input', {}, { file: VALID, unit: true }, 'stop-token-file-unused', 'stop-token-file-unused'],
  ['file, no drop-in, fresh input', FRESH, { file: VALID }, 'stop-token-file-unused', 'stop-token-file-unused'],
  ['file, no drop-in, input token', TOKEN, { file: VALID, unit: true }, 'adopt', 'adopt'],
  ['file, no drop-in, input rotate', ROTATE, { file: VALID, unit: true }, 'rotate', 'rotate'],
  ['file, no drop-in, input decline', DECLINE, { file: VALID, unit: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],

  ['drop-in with neither line', {}, { file: VALID, dropin: '[Service]\n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in with neither line, input token', TOKEN, { dropin: '[Service]\n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in with the line commented out', {}, { file: VALID, dropin: '[Service]\n#Environment=CLODEX_REMOTE_TOKEN_FILE=%h/.config/clodex/tokens/remote-token\n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in with an empty plain value', {}, { dropin: '[Service]\nEnvironment=CLODEX_REMOTE_TOKEN= \n' }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in that names another file', {}, { file: VALID, dropin: OTHER_PATH }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in this user cannot read', {}, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in that names another file, input token', TOKEN, { file: VALID, dropin: OTHER_PATH }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in that names another file, input rotate', ROTATE, { file: VALID, dropin: OTHER_PATH }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in that names another file, input decline', DECLINE, { file: VALID, dropin: OTHER_PATH }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['drop-in that names another file and no token file, input decline', DECLINE, { dropin: OTHER_PATH }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in this user cannot read, input token', TOKEN, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in this user cannot read, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['drop-in this user cannot read, input decline', DECLINE, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, notRoot: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],

  ['token in the settings file, no input', {}, { settings: IN_SETTINGS, unit: true }, 'other', 'other'],
  ['token in the settings file, fresh input', FRESH, { settings: IN_SETTINGS }, 'other', 'other'],
  ['token in the settings file, input token', TOKEN, { settings: IN_SETTINGS }, 'other', 'other'],
  ['token in the settings file, input rotate', ROTATE, { settings: IN_SETTINGS }, 'stop-token-in-settings', 'stop-token-in-settings'],
  ['token in the settings file, input decline', DECLINE, { settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['settings file this user cannot read, input decline', DECLINE, { settings: IN_SETTINGS, settingsMode: 0o000, notRoot: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside file and drop-in', {}, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS }, 'keep', 'stop-token-file-unused'],
  ['token in the settings file beside file and drop-in, input token', TOKEN, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS }, 'keep', 'stop-token-file-unused'],
  ['token in the settings file beside file and drop-in, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS }, 'rotate', 'stop-token-file-unused'],
  ['token in the settings file beside file and drop-in, input decline', DECLINE, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside file and a drop-in with the full path, input token', TOKEN, { file: VALID, dropinPath: true, settings: IN_SETTINGS }, 'keep', 'stop-token-file-unused'],
  ['token in the settings file beside file and a drop-in with the full path, input rotate', ROTATE, { file: VALID, dropinPath: true, settings: IN_SETTINGS }, 'rotate', 'stop-token-file-unused'],
  ['token in the settings file beside file and a drop-in with both lines, no input', {}, { file: VALID, dropin: BOTH, settings: IN_SETTINGS }, 'keep', 'keep'],
  ['token in the settings file beside file and a drop-in with both lines, input token', TOKEN, { file: VALID, dropin: BOTH, settings: IN_SETTINGS }, 'keep', 'keep'],
  ['token in the settings file beside file and a drop-in with both lines, input rotate', ROTATE, { file: VALID, dropin: BOTH, settings: IN_SETTINGS }, 'rotate', 'stop-token-in-settings'],
  ['token in the settings file beside a stray file, no input', {}, { file: VALID, settings: IN_SETTINGS }, 'stop-token-file-unused', 'stop-token-file-unused'],
  ['token in the settings file beside a stray file, input token', TOKEN, { file: VALID, settings: IN_SETTINGS }, 'other', 'other'],
  ['token in the settings file beside a stray file, input rotate', ROTATE, { file: VALID, settings: IN_SETTINGS }, 'stop-token-in-settings', 'stop-token-in-settings'],
  ['token in the settings file beside a stray file, input decline', DECLINE, { file: VALID, settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside an empty stray file, no input', {}, { file: { text: '' }, settings: IN_SETTINGS }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['token in the settings file beside an empty stray file, input token', TOKEN, { file: { text: '' }, settings: IN_SETTINGS }, 'other', 'other'],
  ['token in the settings file beside an empty stray file, input rotate', ROTATE, { file: { text: '' }, settings: IN_SETTINGS }, 'stop-token-in-settings', 'stop-token-in-settings'],
  ['token in the settings file beside a drop-in, file missing, no input', {}, { dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['token in the settings file beside a drop-in, file missing, input token', TOKEN, { dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['token in the settings file beside a drop-in, file missing, input rotate', ROTATE, { dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['token in the settings file beside a drop-in, file missing, input decline', DECLINE, { dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside a drop-in, empty file, no input', {}, { file: { text: '' }, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['token in the settings file beside a drop-in, empty file, input decline', DECLINE, { file: { text: '' }, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['settings file this user cannot read beside a drop-in, file missing, input token', TOKEN, { dropin: BY_FILE, settings: IN_SETTINGS, settingsMode: 0o000, notRoot: true }, 'stop-token-file-missing', 'stop-token-file-missing'],
  ['blank token in the settings file beside a drop-in, file missing, input token', TOKEN, { dropin: BY_FILE, settings: 'CLODEX_REMOTE_TOKEN= \n' }, 'rotate', 'rotate'],
  ['token in the settings file beside a drop-in with both lines, file missing, input token', TOKEN, { dropin: BOTH, settings: IN_SETTINGS }, 'stop-token-file-missing', 'other'],
  ['token in the settings file beside a drop-in, empty file, input token', TOKEN, { file: { text: '' }, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['token in the settings file beside a drop-in, empty file, input rotate', ROTATE, { file: { text: '' }, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-invalid', 'stop-token-file-invalid'],
  ['token in the settings file beside a plain drop-in, no input', {}, { dropin: PLAIN, settings: IN_SETTINGS }, 'keep', 'keep'],
  ['token in the settings file beside a plain drop-in, input token', TOKEN, { dropin: PLAIN, settings: IN_SETTINGS }, 'other', 'other'],
  ['token in the settings file beside a plain drop-in, input rotate', ROTATE, { dropin: PLAIN, settings: IN_SETTINGS }, 'stop-token-in-settings', 'stop-token-in-settings'],
  ['token in the settings file beside a file and a plain drop-in, input rotate', ROTATE, { file: VALID, dropin: PLAIN, settings: IN_SETTINGS }, 'stop-token-in-settings', 'stop-token-in-settings'],
  ['token in the settings file beside a file and a drop-in with neither line, no input', {}, { file: VALID, dropin: '[Service]\n', settings: IN_SETTINGS }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a file and a drop-in with neither line, input token', TOKEN, { file: VALID, dropin: '[Service]\n', settings: IN_SETTINGS }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a file and a drop-in with neither line, input rotate', ROTATE, { file: VALID, dropin: '[Service]\n', settings: IN_SETTINGS }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a file and a drop-in with neither line, input decline', DECLINE, { file: VALID, dropin: '[Service]\n', settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside a drop-in that names another file, no input', {}, { file: VALID, dropin: OTHER_PATH, settings: IN_SETTINGS }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a drop-in that names another file, input token', TOKEN, { file: VALID, dropin: OTHER_PATH, settings: IN_SETTINGS }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a drop-in that names another file, input rotate', ROTATE, { file: VALID, dropin: OTHER_PATH, settings: IN_SETTINGS }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a drop-in that names another file, input decline', DECLINE, { file: VALID, dropin: OTHER_PATH, settings: IN_SETTINGS }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside a drop-in this user cannot read, no input', {}, { dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a drop-in this user cannot read, input token', TOKEN, { dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a drop-in this user cannot read, input rotate', ROTATE, { dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a drop-in this user cannot read, input decline', DECLINE, { dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['token in the settings file beside a file and a drop-in this user cannot read, no input', {}, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a file and a drop-in this user cannot read, input token', TOKEN, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a file and a drop-in this user cannot read, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', 'stop-token-dropin-invalid'],
  ['token in the settings file beside a file and a drop-in this user cannot read, input decline', DECLINE, { file: VALID, dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-decline-on-gated', 'stop-decline-on-gated'],
  ['settings file this user cannot read, no input', {}, { settings: IN_SETTINGS, settingsMode: 0o000, notRoot: true }, 'other', 'other'],
  ['settings file this user cannot read beside a stray file, input token', TOKEN, { file: VALID, settings: IN_SETTINGS, settingsMode: 0o000, notRoot: true }, 'other', 'other'],
  ['settings file this user cannot read beside a stray file, input rotate', ROTATE, { file: VALID, settings: IN_SETTINGS, settingsMode: 0o000, notRoot: true }, 'stop-token-in-settings', 'stop-token-in-settings'],

  ['another value of the input', { CLODEX_WIRE_GATE: 'Token' }, {}, 'stop-wire-choice-invalid', 'stop-wire-choice-invalid'],
  ['another value of the input on a gated node', { CLODEX_WIRE_GATE: 'open' }, { file: VALID, dropin: BY_FILE }, 'stop-wire-choice-invalid', 'stop-wire-choice-invalid'],
  ['unit folder of mode 000, no input', {}, { unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['unit folder of mode 000, input token', TOKEN, { unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['unit folder of mode 000, input rotate', ROTATE, { unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['unit folder of mode 000, input decline', DECLINE, { unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['unit folder of mode 000, fresh input', FRESH, { unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['unit folder of mode 000 beside a token file and a settings token, input decline', DECLINE, { file: VALID, settings: IN_SETTINGS, unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['drop-in folder of mode 000, fresh input', FRESH, { dropin: BY_FILE, dropinDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['drop-in folder a link into a folder of mode 000, fresh input', FRESH, { dropinShape: 'link-shut', notRoot: true }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['drop-in folder a dangling link, fresh input', FRESH, { dropinShape: 'link-dangling' }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['drop-in folder a regular file, fresh input', FRESH, { dropinShape: 'file' }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['drop-in folder a link to a searchable folder without a unit, fresh input', FRESH, { dropinShape: 'link-open' }, 'create', 'create'],
  ['no unit folder, fresh input', FRESH, { unitShape: 'missing' }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['unit folder a regular file, fresh input', FRESH, { unitShape: 'file' }, 'stop-unit-folder-unusable', 'stop-unit-folder-unusable'],
  ['unit folder of mode 300 without a unit, fresh input', FRESH, { unitDirMode: 0o300, notRoot: true }, 'create', 'create'],
  ['no drop-in folder, fresh input', FRESH, { unitDirMode: 0o700, notRoot: true }, 'create', 'create'],
  ['unit folder of mode 000, another input word', { CLODEX_WIRE_GATE: 'maybe' }, { unitDirMode: 0o000, notRoot: true }, 'stop-wire-choice-invalid', 'stop-wire-choice-invalid'],
  ['unit folder of mode 500 without a drop-in folder, fresh input', FRESH, { unitDirMode: 0o500, notRoot: true }, 'stop-wire-dropin-unwritable', 'stop-wire-dropin-unwritable'],
  ['unit folder of mode 500 without a drop-in folder, input token', TOKEN, { unitDirMode: 0o500, notRoot: true }, 'stop-wire-dropin-unwritable', 'stop-wire-dropin-unwritable'],
  ['empty drop-in folder of mode 500, fresh input', FRESH, { dropinDirMode: 0o500, notRoot: true }, 'stop-wire-dropin-unwritable', 'stop-wire-dropin-unwritable'],
  ['file and drop-in in a drop-in folder of mode 500, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, unit: true, dropinDirMode: 0o500, notRoot: true }, 'stop-wire-dropin-unwritable', 'stop-wire-dropin-unwritable'],
  ['file, no drop-in folder in a unit folder of mode 500, input token', TOKEN, { file: VALID, unit: true, unitDirMode: 0o500, notRoot: true }, 'stop-wire-dropin-unwritable', 'stop-wire-dropin-unwritable'],
  ['plain drop-in in a drop-in folder of mode 500, no input', {}, { dropin: PLAIN, unit: true, dropinDirMode: 0o500, notRoot: true }, 'keep', 'keep'],
  ['nothing anywhere, unit folder of mode 500, no input', {}, { unitDirMode: 0o500, notRoot: true }, 'none', 'none'],
  ['token in the settings file, unit folder of mode 500, fresh input', FRESH, { settings: IN_SETTINGS, unitDirMode: 0o500, notRoot: true }, 'other', 'other'],
  ['nothing anywhere, unit folder of mode 500, input decline', DECLINE, { unitDirMode: 0o500, notRoot: true }, 'decline', 'decline'],
  ['drop-in in a drop-in folder of mode 500, file missing, fresh input', FRESH, { dropin: BY_FILE, dropinDirMode: 0o500, notRoot: true }, 'stop-token-file-missing', 'stop-token-file-missing'],
];

const root = !!process.getuid && process.getuid() === 0 && 'uid 0 owns and reads every file, so owner and mode say nothing';

function functionText(name, open, close) {
  const s = D.readScript();
  const start = s.indexOf(`\n${name}() ${open}\n`);
  const end = s.indexOf(`\n${close}\n`, start);
  assert.ok(start > 0 && end > start, `ENTER: ${name} was found in the installer`);
  return s.slice(start + 1, end + 3);
}

function between(open, close) {
  const s = D.readScript();
  const start = s.indexOf(open);
  const end = s.indexOf(close, start + open.length);
  assert.ok(start > 0 && end > start, `ENTER: the installer text from ${JSON.stringify(open)} was found`);
  return s.slice(start + open.length, end);
}

function planText() {
  return between('\nelse\nmkdir -p "$UNIT_DIR"\n', 'wire_token_make() (\n');
}

function put(file, text, mode) {
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

function facts(dir) {
  return fs.readdirSync(dir).sort().map((name) => {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    const { mode, size } = stat;
    let hash = 'unreadable';
    try { hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch {}
    const inside = stat.isDirectory() ? facts(file) : null;
    return { name, mode, size, hash, inside };
  });
}

function withFolderModes(folders, run) {
  const shut = folders.filter(([, mode]) => mode !== undefined);
  for (const [folder, mode] of [...shut].reverse()) fs.chmodSync(folder, mode);
  const left = [];
  let out;
  try {
    out = run();
  } finally {
    for (const [folder] of shut) {
      left.push(fs.statSync(folder).mode & 0o777);
      fs.chmodSync(folder, 0o700);
    }
  }
  assert.deepStrictEqual(left, shut.map(([, mode]) => mode), 'the folder modes are as set');
  return out;
}

function runFunction(names, line, args) {
  const text = names.map((n) => functionText(n, ...(n === 'wire_marker_write' ? ['(', ')'] : ['{', '}']))).join('');
  return execFileSync('bash', ['-c', `set -uo pipefail\n${text}${line}`, 'bash', ...args], {
    ...LIMIT, env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function plan(vars, state, source) {
  const dir = mkTmpRoot('clodexctl-wire-');
  const at = (n) => path.join(dir, n);
  const split = [state.unitDirMode, state.dropinDirMode, state.dropinShape, state.unitShape].some((v) => v !== undefined);
  const unitDir = split ? at('units') : dir;
  const dropinDir = split ? path.join(unitDir, 'clodex.service.d') : dir;
  if (split && state.unitShape === undefined) fs.mkdirSync(unitDir, { mode: 0o700 });
  if (state.unitShape === 'file') put(unitDir, '', 0o644);
  if (split && (state.dropin != null || state.dropinDirMode !== undefined)) fs.mkdirSync(dropinDir, { mode: 0o700 });
  const outer = at('outer');
  if (state.dropinShape === 'file') put(dropinDir, '', 0o644);
  if (state.dropinShape?.startsWith('link-')) {
    if (state.dropinShape !== 'link-dangling') fs.mkdirSync(path.join(outer, 'dropins'), { recursive: true, mode: 0o700 });
    fs.symlinkSync(path.join(outer, 'dropins'), dropinDir);
  }
  const [file, settings] = ['remote-token', 'remote.env'].map(at);
  const dropin = path.join(dropinDir, 'remote-token.conf');
  const unit = path.join(unitDir, 'clodex.service');
  if (state.file) put(file, state.file.text, state.file.mode ?? 0o600);
  if (state.link) {
    if (state.link !== 'dangling') put(at('elsewhere'), VALID.text, 0o600);
    fs.symlinkSync(at('elsewhere'), file);
  }
  if (state.dropinPath) put(dropin, `[Service]\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=${file}\n`, 0o600);
  if (state.dropin != null) put(dropin, state.dropin, state.dropinMode ?? 0o600);
  if (state.settings) put(settings, state.settings, state.settingsMode ?? 0o600);
  if (state.unit) put(unit, '[Unit]\n', 0o644);
  if (state.unitLink) fs.symlinkSync(at('no-unit'), unit);
  const before = facts(dir);
  if (state.file && !state.file.mode) {
    const { mode, size, hash } = before.find((f) => f.name === 'remote-token');
    assert.deepStrictEqual([mode & 0o777, size, hash.length], [0o600, state.file.text.length, 64], 'ENTER: the token file is among the facts');
  }
  const text = `set -uo pipefail\n${state.otherUser ? 'id() { echo 4242; }\n' : ''}${planText()}wire_token_plan "$@"`;
  const outerMode = state.dropinShape === 'link-shut' ? 0o000 : undefined;
  const out = withFolderModes([[unitDir, state.unitDirMode], [dropinDir, state.dropinDirMode], [outer, outerMode]], () => execFileSync('bash', ['-c', text, 'bash', file, dropin, settings, unit, source], {
    ...LIMIT, env: { PATH: '/usr/bin:/bin', ...vars },
  }));
  assert.deepStrictEqual(facts(dir), before, 'the plan writes nothing');
  return out;
}

for (const [name, vars, state, withSource, withOldSource] of PLAN_ROWS) {
  for (const [source, label, want] of [['1', 'this source', withSource], ['0', 'an older source', withOldSource]]) {
    test(`installer wire_token_plan: ${name}, ${label}, gives ${want}`, { skip: !!state.notRoot && root }, () => {
      assert.strictEqual(plan(vars, state, source), `${want}\n`);
    });
  }
}

test('installer wire_token_plan: a named token file that is missing or not usable stops every input while the settings hold a token', () => {
  const rows = PLAN_ROWS.filter(([, vars, s]) => s.settings === IN_SETTINGS && s.settingsMode === undefined && s.dropinMode === undefined && s.dropin === BY_FILE
    && !vars.CLODEX_WIRE_GATE_FRESH && (!s.file || s.file.text === ''));
  assert.deepStrictEqual(rows.map(([, vars, s, a, b]) => [s.file ? 'invalid' : 'missing', vars.CLODEX_WIRE_GATE || 'none', a, b]).sort(), [
    ['invalid', 'decline', 'stop-decline-on-gated', 'stop-decline-on-gated'],
    ['invalid', 'none', 'stop-token-file-invalid', 'stop-token-file-invalid'],
    ['invalid', 'rotate', 'stop-token-file-invalid', 'stop-token-file-invalid'],
    ['invalid', 'token', 'stop-token-file-invalid', 'stop-token-file-invalid'],
    ['missing', 'decline', 'stop-decline-on-gated', 'stop-decline-on-gated'],
    ['missing', 'none', 'stop-token-file-missing', 'stop-token-file-missing'],
    ['missing', 'rotate', 'stop-token-file-missing', 'stop-token-file-missing'],
    ['missing', 'token', 'stop-token-file-missing', 'stop-token-file-missing'],
  ]);
});

const MARKERS = ['wire-declined', 'wire-gate-unseen'];

function selection(vars, state) {
  const base = mkTmpRoot('clodexctl-wire-');
  const at = (...n) => path.join(base, ...n);
  const tokens = at('home', '.config', 'clodex', 'tokens');
  for (const d of [tokens, at('units', 'clodex.service.d'), at('conf'), at('src')]) fs.mkdirSync(d, { recursive: true });
  if (state.dropinDirFile) {
    fs.rmdirSync(at('units', 'clodex.service.d'));
    put(at('units', 'clodex.service.d'), '', 0o644);
  }
  if (state.file) put(path.join(tokens, 'remote-token'), state.file.text, 0o600);
  if (state.dropin) put(at('units', 'clodex.service.d', 'remote-token.conf'), state.dropin, state.dropinMode ?? 0o600);
  if (state.dropinLink) fs.symlinkSync(at('no-dropin'), at('units', 'clodex.service.d', 'remote-token.conf'));
  if (state.settings) put(at('conf', 'remote.env'), state.settings, state.settingsMode ?? 0o600);
  if (state.unit) put(at('units', 'clodex.service'), '[Unit]\n', 0o644);
  if (!state.oldSource) put(at('src', 'node-secrets.js'), '', 0o644);
  const before = facts(tokens);
  const whole = between('\nelse\nmkdir -p "$UNIT_DIR"\n', 'case "$WIRE_PLAN" in\n  stop-*)');
  const text = whole.replace(/\n# enable-linger so the --user service runs[\s\S]*?(?=\nWIRE_FILE=)/, '');
  assert.notStrictEqual(text, whole, 'ENTER: the linger block was taken out of the selection');
  assert.ok(text.includes('WIRE_PLAN="$(wire_token_plan ') && text.includes('wire_marker_write "$WIRE_UNSEEN"'), 'ENTER: the selection holds the plan, the advice and the marker write');
  assert.doesNotMatch(text, /^(?:wire_token_make|wire_dropin_write)\b(?!\(\))|systemctl|loginctl|curl|sudo/m, 'the selection makes no token and starts nothing');
  const out = withFolderModes([[at('units'), state.unitDirMode], [at('units', 'clodex.service.d'), state.dropinDirMode]], () => execFileSync('bash', ['-c', `set -uo pipefail\nfail() { echo "::fail $*"; exit 1; }\n${text}printf 'plan %s\\n' "$WIRE_PLAN"`], {
    ...LIMIT, env: { PATH: '/usr/bin:/bin', HOME: at('home'), UNIT_DIR: at('units'), CONFIG_DIR: at('conf'), SRC_DIR: at('src'), ...vars },
  }));
  const after = facts(tokens);
  return { out, added: after.filter((f) => !before.some((b) => b.name === f.name)).map((f) => f.name), kept: before.every((b) => after.some((f) => f.name === b.name && f.hash === b.hash && f.mode === b.mode)) };
}

const EMPTY = { text: '' };
const NAMED_MISSING = 'the service is set to use a wire token file that is missing and remote.env holds a wire token or cannot be read; put the file back or remove remote-token.conf, then run again';
const NAMED_INVALID = 'the service is set to use a wire token file that is not usable (it must be a regular file of this user with mode 600 and one line) and remote.env holds a wire token or cannot be read; put a usable file back, or remove remote-token.conf and move the file away, then run again';
const STRAY = 'remote.env holds a wire token or cannot be read, and the token file is not used; move the file away, then run again';
const OPEN_MISSING = 'the service is set to use a wire token file that is not there; put the file back, or run again with CLODEX_WIRE_GATE=rotate to make a new token';
const OPEN_INVALID = 'the wire token file is not usable: it must be a regular file of this user with mode 600 and one line; repair it, or run again with CLODEX_WIRE_GATE=rotate to make a new token';
const OPEN_STRAY = 'a wire token file exists but nothing makes this version of the service use it, so the node would start open; run again with CLODEX_WIRE_GATE=token to use it, or CLODEX_WIRE_GATE=rotate to make a new token';
const SETTINGS_KEPT = 'this node has its wire token in its settings (remote.env, or a value in remote-token.conf) and the installer never replaces a token there; run again with CLODEX_WIRE_GATE=token to keep it, or remove it there first';
const STRAY_INVALID = 'remote.env holds a wire token or cannot be read, and a token file that is not usable lies beside it; move the file away, then run again';
const DROPIN_BESIDE = 'remote-token.conf cannot be read or does not name the wire token file, and remote.env holds a wire token or cannot be read; if remote-token.conf names another file the node may be using that one, so removing it can change the node\'s token; repair or remove remote-token.conf, then run again';
const NAMED_UNREAD = 'remote.env holds a wire token or cannot be read, and this version of the service does not use the token file; remove remote-token.conf and move the file away, then run again';
const OPEN_DROPIN = 'remote-token.conf cannot be read or does not name the wire token; repair or remove it, then run again with CLODEX_WIRE_GATE=token';
const UNIT_SHUT = 'the service\'s unit folder (~/.config/systemd/user) is missing, is not a folder or cannot be searched, or something at its drop-in folder (clodex.service.d) is not a folder this user can search; no wire token was made, and no service was installed or restarted; make the unit folder a folder this user can search, repair or move away anything at clodex.service.d that is not one, then run again';
const DROPIN_UNWRITABLE = 'the installer writes the file that makes the service use the wire token into the drop-in folder (clodex.service.d) under the service\'s unit folder (~/.config/systemd/user), and this user cannot write there (that drop-in folder is not writable, or it is not there and the unit folder is not writable); no wire token was made or replaced, and no service was installed or restarted; make the drop-in folder, or the unit folder when there is no drop-in folder, writable by this user, then run again';
const ADVICE_ROWS = [
  ['settings token, named file missing, no input', {}, { dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-missing', NAMED_MISSING],
  ['settings token, named file missing, input token', TOKEN, { dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-missing', NAMED_MISSING],
  ['settings token, named file missing, input rotate', ROTATE, { dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-missing', NAMED_MISSING],
  ['settings token, named file invalid, no input', {}, { file: EMPTY, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-invalid', NAMED_INVALID],
  ['settings token, named file invalid, input token', TOKEN, { file: EMPTY, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-invalid', NAMED_INVALID],
  ['settings token, named file invalid, input rotate', ROTATE, { file: EMPTY, dropin: BY_FILE, settings: IN_SETTINGS }, 'stop-token-file-invalid', NAMED_INVALID],
  ['settings token, stray valid file', {}, { file: VALID, settings: IN_SETTINGS, unit: true }, 'stop-token-file-unused', STRAY],
  ['settings token, stray valid file, an older source', {}, { file: VALID, settings: IN_SETTINGS, oldSource: true }, 'stop-token-file-unused', STRAY],
  ['settings token, input rotate', ROTATE, { settings: IN_SETTINGS }, 'stop-token-in-settings', SETTINGS_KEPT],
  ['settings token beside a plain drop-in, input rotate', ROTATE, { dropin: PLAIN, settings: IN_SETTINGS }, 'stop-token-in-settings', SETTINGS_KEPT],
  ['no settings token, named file missing', {}, { dropin: BY_FILE }, 'stop-token-file-missing', OPEN_MISSING],
  ['no settings token, named file invalid', {}, { file: EMPTY, dropin: BY_FILE }, 'stop-token-file-invalid', OPEN_INVALID],
  ['no settings token, stray valid file', {}, { file: VALID }, 'stop-token-file-unused', OPEN_STRAY],
  ['settings token, stray invalid file, no input', {}, { file: EMPTY, settings: IN_SETTINGS }, 'stop-token-file-invalid', STRAY_INVALID],
  ['settings token, stray invalid file, an older source, no input', {}, { file: EMPTY, settings: IN_SETTINGS, oldSource: true }, 'stop-token-file-invalid', STRAY_INVALID],
  ['no settings token, stray invalid file, no input', {}, { file: EMPTY }, 'stop-token-file-invalid', OPEN_INVALID],
  ['settings token, drop-in with neither line, no input', {}, { dropin: '[Service]\n', settings: IN_SETTINGS }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in with neither line, input token', TOKEN, { dropin: '[Service]\n', settings: IN_SETTINGS }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in with neither line, input rotate', ROTATE, { dropin: '[Service]\n', settings: IN_SETTINGS }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in names another file, no input', {}, { file: VALID, dropin: OTHER_PATH, settings: IN_SETTINGS }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in names another file, input token', TOKEN, { file: VALID, dropin: OTHER_PATH, settings: IN_SETTINGS }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in names another file, input rotate', ROTATE, { file: VALID, dropin: OTHER_PATH, settings: IN_SETTINGS }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in this user cannot read, no input', {}, { dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in this user cannot read, input token', TOKEN, { dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in this user cannot read, input rotate', ROTATE, { dropin: BY_FILE, dropinMode: 0o000, settings: IN_SETTINGS, notRoot: true }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in names another file, an older source, input token', TOKEN, { dropin: OTHER_PATH, settings: IN_SETTINGS, oldSource: true }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['settings token, drop-in is a dangling link, no input', {}, { dropinLink: true, settings: IN_SETTINGS }, 'stop-token-dropin-invalid', DROPIN_BESIDE],
  ['no settings token, drop-in names another file, no input', {}, { dropin: OTHER_PATH }, 'stop-token-dropin-invalid', OPEN_DROPIN],
  ['no settings token, drop-in names another file, input rotate', ROTATE, { file: VALID, dropin: OTHER_PATH }, 'stop-token-dropin-invalid', OPEN_DROPIN],
  ['settings token, named valid file, an older source, no input', {}, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS, oldSource: true }, 'stop-token-file-unused', NAMED_UNREAD],
  ['settings token, named valid file, an older source, input token', TOKEN, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS, oldSource: true }, 'stop-token-file-unused', NAMED_UNREAD],
  ['settings token, named valid file, an older source, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS, oldSource: true }, 'stop-token-file-unused', NAMED_UNREAD],
  ['no settings token, named valid file, an older source, no input', {}, { file: VALID, dropin: BY_FILE, oldSource: true }, 'stop-token-file-unused', OPEN_STRAY],
  ['settings file this user cannot read, named file missing, no input', {}, { dropin: BY_FILE, settings: IN_SETTINGS, settingsMode: 0o000, notRoot: true }, 'stop-token-file-missing', NAMED_MISSING],
  ['settings token, named file missing, an older source, input token', TOKEN, { dropin: BY_FILE, settings: IN_SETTINGS, oldSource: true }, 'stop-token-file-missing', NAMED_MISSING],
  ['settings token, unit folder of mode 000', {}, { settings: IN_SETTINGS, unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', UNIT_SHUT],
  ['no settings token, unit folder of mode 000', {}, { unitDirMode: 0o000, notRoot: true }, 'stop-unit-folder-unusable', UNIT_SHUT],
  ['settings token, drop-in folder a regular file', {}, { settings: IN_SETTINGS, dropinDirFile: true }, 'stop-unit-folder-unusable', UNIT_SHUT],
  ['settings token beside a drop-in with both lines, an older source, input rotate', ROTATE, { file: VALID, dropin: BOTH, settings: IN_SETTINGS, oldSource: true }, 'stop-token-in-settings', SETTINGS_KEPT],
  ['no settings token, drop-in folder of mode 500, fresh input', FRESH, { dropinDirMode: 0o500, notRoot: true }, 'stop-wire-dropin-unwritable', DROPIN_UNWRITABLE],
  ['settings token, named valid file, drop-in folder of mode 500, input rotate', ROTATE, { file: VALID, dropin: BY_FILE, settings: IN_SETTINGS, dropinDirMode: 0o500, notRoot: true }, 'stop-wire-dropin-unwritable', DROPIN_UNWRITABLE],
];
for (const [name, vars, state, word, text] of ADVICE_ROWS) {
  test(`installer advice: ${name}`, { skip: !!state.notRoot && root }, () => {
    const got = selection(vars, state);
    if ([NAMED_MISSING, NAMED_INVALID, STRAY, STRAY_INVALID, DROPIN_BESIDE, NAMED_UNREAD].includes(text)) assert.doesNotMatch(got.out, /rotate|CLODEX_WIRE_GATE|start open/);
    assert.deepStrictEqual(got, { out: `::log ${text}\nplan ${word}\n`, added: [], kept: true });
  });
}

const BOTH_INPUTS = { ...TOKEN, ...FRESH };
const UNSEEN_ROWS = [
  ['input token on a new unit', TOKEN, {}, 'create', ['wire-gate-unseen']],
  ['fresh input on a new unit', FRESH, {}, 'create', ['wire-gate-unseen']],
  ['both inputs on a new unit', BOTH_INPUTS, {}, 'create', ['wire-gate-unseen']],
  ['input token on an existing unit', TOKEN, { unit: true }, 'create', []],
  ['both inputs on an existing unit', BOTH_INPUTS, { unit: true }, 'create', []],
  ['keep', TOKEN, { file: VALID, dropin: BY_FILE }, 'keep', []],
  ['adopt', TOKEN, { file: VALID }, 'adopt', []],
  ['rotate', ROTATE, { file: VALID, dropin: BY_FILE }, 'rotate', []],
  ['other', FRESH, { settings: IN_SETTINGS }, 'other', []],
  ['none', {}, {}, 'none', []],
  ['decline', DECLINE, {}, 'decline', []],
];
for (const [name, vars, state, word, added] of UNSEEN_ROWS) {
  test(`installer unseen marker: ${name} writes ${added.length ? 'it' : 'none'}`, () => {
    assert.deepStrictEqual(selection(vars, state), { out: `plan ${word}\n`, added, kept: true });
  });
}

function gatePassed(gate, fill) {
  const home = mkTmpRoot('clodexctl-wire-');
  const tokens = path.join(home, '.config', 'clodex', 'tokens');
  fs.mkdirSync(tokens, { recursive: true });
  put(path.join(tokens, 'remote-token'), VALID.text, 0o600);
  put(path.join(tokens, 'claude-token'), 'left alone', 0o600);
  fill((n) => path.join(tokens, n));
  const drops = between('\nif [ "$WIRE_FILE_USED" = "1" ]; then\n', '\nfi\n\necho "::done"\n').split('\nfi\n').at(-1);
  assert.match(drops, /^\[ "\$WIRE_GATE" = "gated" \] && wire_marker_drop "\$WIRE_UNSEEN"$/m, 'ENTER: the text after the token check was found');
  const files = between('\nWIRE_FILE="$HOME/.config/clodex/tokens/remote-token"', '\nWIRE_DROPIN=');
  const out = runFunction(['wire_marker_is', 'wire_marker_drop'], `HOME="$1"; WIRE_GATE="$2"${files}\n${drops}\n:`, [home, gate]);
  return { out, left: fs.readdirSync(tokens).sort() };
}

test('installer: a gated node loses both markers and nothing else', () => {
  const fill = (at) => { for (const m of MARKERS) put(at(m), '', 0o600); };
  assert.deepStrictEqual(gatePassed('gated', fill), { out: '', left: ['claude-token', 'remote-token'] });
  assert.deepStrictEqual(gatePassed('open', fill), { out: '', left: ['claude-token', 'remote-token', ...MARKERS] });
});

test('installer: a gated node without markers, or with links in their place, is left alone', () => {
  assert.deepStrictEqual(gatePassed('gated', () => {}), { out: '', left: ['claude-token', 'remote-token'] });
  const links = (at) => { for (const m of MARKERS) fs.symlinkSync(at('claude-token'), at(m)); };
  assert.deepStrictEqual(gatePassed('gated', links), { out: '', left: ['claude-token', 'remote-token', ...MARKERS] });
});

function make(file) {
  return execFileSync('bash', ['-c', `set -uo pipefail\n${functionText('wire_token_make', '(', ')')}wire_token_make "$1"`, 'bash', file], {
    ...LIMIT, env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('installer wire_token_make: 48 hex characters, mode 600 in a mode 700 folder, a new value each time, nothing on stdout', () => {
  const dir = path.join(mkTmpRoot('clodexctl-wire-'), 'clodex', 'tokens');
  const file = path.join(dir, 'remote-token');
  const values = [];
  for (const round of [1, 2]) {
    assert.ok(make(file) === '', `stdout is empty in round ${round}`);
    values.push(fs.readFileSync(file, 'utf8'));
    assert.ok(/^[0-9a-f]{48}\n$/.test(values.at(-1)), `the shape is right in round ${round}`);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
    assert.deepStrictEqual(fs.readdirSync(dir), ['remote-token'], 'no temp file stays');
    fs.chmodSync(dir, 0o755);
  }
  assert.ok(values[0] !== values[1], 'the second value is another one');
});

test('installer wire_token_make: a link is replaced and its target left alone, a folder in the way is refused', () => {
  const dir = mkTmpRoot('clodexctl-wire-');
  const file = path.join(dir, 'remote-token');
  const target = path.join(dir, 'target');
  put(target, 'left alone', 0o600);
  fs.symlinkSync(target, file);
  assert.ok(make(file) === '');
  assert.ok(fs.lstatSync(file).isFile());
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'left alone');
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(folder);
  assert.throws(() => make(folder), (e) => e.status === 1);
  assert.deepStrictEqual(fs.readdirSync(folder), []);
});

const STOPPED_ROWS = [
  ['inactive', 'disabled', 'stopped'],
  ['inactive', 'not-found', 'stopped'],
  ['failed', 'disabled', 'stopped'],
  ['failed', 'not-found', 'stopped'],
  ['inactive', 'enabled', 'open-not-stopped'],
  ['inactive', 'enabled-runtime', 'open-not-stopped'],
  ['inactive', 'linked', 'open-not-stopped'],
  ['inactive', 'static', 'open-not-stopped'],
  ['inactive', 'masked', 'open-not-stopped'],
  ['inactive', '', 'open-not-stopped'],
  ['failed', 'enabled', 'open-not-stopped'],
  ['active', 'disabled', 'open-not-stopped'],
  ['active', 'enabled', 'open-not-stopped'],
  ['deactivating', 'disabled', 'open-not-stopped'],
  ['', 'disabled', 'open-not-stopped'],
  ['', '', 'open-not-stopped'],
];
for (const [active, enabled, want] of STOPPED_ROWS) {
  test(`installer wire_stopped_word: "${active}" and "${enabled}" give ${want}`, () => {
    assert.strictEqual(runFunction(['wire_stopped_word'], 'wire_stopped_word "$@"', [active, enabled]), `${want}\n`);
  });
}

test('installer wire_marker_write: an empty file with mode 600 in a mode 700 folder, and a link is refused with its target left alone', () => {
  const base = mkTmpRoot('clodexctl-wire-');
  const file = path.join(base, 'tokens', 'wire-gate-unseen');
  assert.strictEqual(runFunction(['wire_marker_write'], 'wire_marker_write "$1"', [file]), '');
  const { mode, size } = fs.lstatSync(file);
  assert.deepStrictEqual([mode & 0o777, size, fs.statSync(path.dirname(file)).mode & 0o777], [0o600, 0, 0o700]);
  const target = path.join(base, 'target');
  const link = path.join(base, 'link');
  put(target, 'left alone', 0o600);
  fs.symlinkSync(target, link);
  assert.throws(() => runFunction(['wire_marker_write'], 'wire_marker_write "$1"', [link]), (e) => e.status === 1);
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'left alone');
});

test('installer wire_marker_drop: removes the one regular file it is given, never a link, a folder or a neighbour', () => {
  const dir = mkTmpRoot('clodexctl-wire-');
  const at = (n) => path.join(dir, n);
  const drop = (n) => runFunction(['wire_marker_is', 'wire_marker_drop'], 'wire_marker_drop "$1"', [at(n)]);
  put(at('wire-declined'), '', 0o600);
  put(at('remote-token'), VALID.text, 0o600);
  fs.symlinkSync(at('remote-token'), at('link'));
  fs.symlinkSync(at('nothing'), at('dangling'));
  fs.mkdirSync(at('folder'));
  for (const name of ['link', 'dangling', 'folder', 'absent']) assert.strictEqual(drop(name), '');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['dangling', 'folder', 'link', 'remote-token', 'wire-declined']);
  assert.strictEqual(drop('wire-declined'), '');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['dangling', 'folder', 'link', 'remote-token']);
});

const CALLER = [
  'wire_dropin_write() (',
  '  umask 077',
  '  mkdir -p "${WIRE_DROPIN%/*}" && rm -f "$WIRE_DROPIN.tmp" || exit 1',
  '  if [ "$WIRE_SOURCE_READS_FILE" = "1" ]; then',
  '    printf \'[Service]\\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=%%h/.config/clodex/tokens/remote-token\\n\' > "$WIRE_DROPIN.tmp" || exit 1',
  '  else',
  '    { printf \'[Service]\\n\' && sed -n \'/[^[:space:]]/{s/%/%%/g;s/^[[:space:]]*/Environment=CLODEX_REMOTE_TOKEN=/;s/[[:space:]]*$//;p;}\' "$WIRE_FILE"; } > "$WIRE_DROPIN.tmp" || exit 1',
  '  fi',
  '  mv -f "$WIRE_DROPIN.tmp" "$WIRE_DROPIN"',
  ')',
  'wire_marker_is() {',
  '  [ -f "$1" ] && [ ! -L "$1" ]',
  '}',
  'wire_marker_write() (',
  '  umask 077',
  '  mkdir -p "${1%/*}" && [ ! -L "$1" ] && : > "$1"',
  ')',
  'wire_marker_drop() {',
  '  wire_marker_is "$1" || return 0',
  '  rm -f "$1" || echo "::log could not remove ${1##*/}"',
  '}',
  'wire_stopped_word() {',
  '  case "$1" in inactive|failed) ;; *) echo open-not-stopped; return ;; esac',
  '  case "$2" in disabled|not-found) echo stopped ;; *) echo open-not-stopped ;; esac',
  '}',
  '# enable-linger so the --user service runs without an active login session.',
  'if ! loginctl show-user "$USER" 2>/dev/null | grep -q \'Linger=yes\'; then',
  '  loginctl enable-linger 2>/dev/null',
  'fi',
  'if ! loginctl show-user "$USER" 2>/dev/null | grep -q \'Linger=yes\'; then',
  '  if can_sudo; then',
  '    $SUDO loginctl enable-linger "$USER" || fail service "enable-linger-failed"',
  '  else',
  '    need_sudo "enable systemd linger (run the service with no active login)" \\',
  '      "sudo loginctl enable-linger $USER"',
  '  fi',
  'fi',
  'WIRE_FILE="$HOME/.config/clodex/tokens/remote-token"',
  'WIRE_DECLINED="$HOME/.config/clodex/tokens/wire-declined"',
  'WIRE_UNSEEN="$HOME/.config/clodex/tokens/wire-gate-unseen"',
  'WIRE_DROPIN="$UNIT_DIR/clodex.service.d/remote-token.conf"',
  'WIRE_SOURCE_READS_FILE=0',
  '[ -f "$SRC_DIR/node-secrets.js" ] && WIRE_SOURCE_READS_FILE=1',
  'WIRE_UNIT_NEW=1',
  'if [ -e "$UNIT_DIR/clodex.service" ] || [ -L "$UNIT_DIR/clodex.service" ]; then WIRE_UNIT_NEW=0; fi',
  'WIRE_PLAN="$(wire_token_plan "$WIRE_FILE" "$WIRE_DROPIN" "$CONFIG_DIR/remote.env" "$UNIT_DIR/clodex.service" "$WIRE_SOURCE_READS_FILE")"',
  'WIRE_ADVICE="$WIRE_PLAN"',
  'if wire_settings_token "$CONFIG_DIR/remote.env"; then',
  '  WIRE_DROPIN_THERE=0',
  '  [ -e "$WIRE_DROPIN" ] && WIRE_DROPIN_THERE=1',
  '  case "$WIRE_PLAN:$WIRE_DROPIN_THERE" in',
  '    stop-token-file-missing:1|stop-token-file-invalid:1|stop-token-file-unused:0|stop-token-dropin-invalid:*) WIRE_ADVICE="$WIRE_PLAN-settings" ;;',
  '    stop-token-file-invalid:0) WIRE_ADVICE=stop-token-file-invalid-stray ;;',
  '    stop-token-file-unused:1) WIRE_ADVICE=stop-token-file-unused-named ;;',
  '  esac',
  'fi',
  'case "$WIRE_ADVICE" in',
  `  stop-token-file-missing-settings) echo "::log ${NAMED_MISSING}" ;;`,
  `  stop-token-file-invalid-settings) echo "::log ${NAMED_INVALID}" ;;`,
  `  stop-token-file-unused-settings) echo "::log ${STRAY}" ;;`,
  `  stop-token-dropin-invalid-settings) echo "::log ${DROPIN_BESIDE}" ;;`,
  `  stop-token-file-invalid-stray) echo "::log ${STRAY_INVALID}" ;;`,
  `  stop-token-file-unused-named) echo "::log ${NAMED_UNREAD}" ;;`,
  '  stop-wire-choice-invalid) echo "::log CLODEX_WIRE_GATE is set to something else than token, rotate or decline; run again with one of these, or without it" ;;',
  `  stop-unit-folder-unusable) echo "::log ${UNIT_SHUT}" ;;`,
  `  stop-wire-dropin-unwritable) echo "::log ${DROPIN_UNWRITABLE}" ;;`,
  '  stop-token-file-missing) echo "::log the service is set to use a wire token file that is not there; put the file back, or run again with CLODEX_WIRE_GATE=rotate to make a new token" ;;',
  '  stop-token-file-invalid) echo "::log the wire token file is not usable: it must be a regular file of this user with mode 600 and one line; repair it, or run again with CLODEX_WIRE_GATE=rotate to make a new token" ;;',
  '  stop-token-file-unused) echo "::log a wire token file exists but nothing makes this version of the service use it, so the node would start open; run again with CLODEX_WIRE_GATE=token to use it, or CLODEX_WIRE_GATE=rotate to make a new token" ;;',
  '  stop-token-dropin-invalid) echo "::log remote-token.conf cannot be read or does not name the wire token; repair or remove it, then run again with CLODEX_WIRE_GATE=token" ;;',
  `  stop-token-in-settings) echo "::log ${SETTINGS_KEPT}" ;;`,
  '  stop-decline-on-gated) echo "::log this node has a wire token and the installer never opens such a node; run again without CLODEX_WIRE_GATE to keep the token" ;;',
  'esac',
  'if [ "$WIRE_PLAN" = "create" ] && [ "$WIRE_UNIT_NEW" = "1" ]; then',
  '  wire_marker_write "$WIRE_UNSEEN" || fail service "wire-gate-unseen-write-failed"',
  'fi',
  'case "$WIRE_PLAN" in',
  '  stop-*) fail service "${WIRE_PLAN#stop-}" ;;',
  '  create|rotate)',
  '    wire_token_make "$WIRE_FILE" || fail service "wire-token-write-failed"',
  '    wire_dropin_write || fail service "wire-dropin-write-failed" ;;',
  '  adopt) wire_dropin_write || fail service "wire-dropin-write-failed" ;;',
  '  decline)',
  '    ( umask 077; mkdir -p "${WIRE_DECLINED%/*}" && : > "$WIRE_DECLINED" ) || fail service "wire-declined-write-failed" ;;',
  '  keep|other|none) ;;',
  '  *) fail service "wire-token-plan-failed" ;;',
  'esac',
  'case "$WIRE_PLAN" in',
  '  create|adopt|rotate) wire_marker_drop "$WIRE_DECLINED" ;;',
  'esac',
  'case "$WIRE_PLAN" in',
  '  create) echo "::wire-token created" ;;',
  '  rotate) echo "::wire-token rotated" ;;',
  '  keep|adopt) echo "::wire-token kept" ;;',
  '  decline) echo "::wire-token declined" ;;',
  '  *) echo "::wire-token $WIRE_PLAN" ;;',
  'esac',
  '',
].join('\n');
const GATE = [
  'wire_hello_with_token() (',
  '  umask 077',
  '  head="$(mktemp "${WIRE_FILE%/*}/.hello-header.XXXXXX")" || exit 1',
  '  trap \'rm -f "$head"\' EXIT',
  '  sed -n \'/[^[:space:]]/{s/^[[:space:]]*/Authorization: Bearer /;s/[[:space:]]*$//;p;}\' "$WIRE_FILE" > "$head" || exit 1',
  '  curl -sS -m 3 -H @"$head" "http://127.0.0.1:$PORT/api/peer/hello" 2>/dev/null',
  ')',
  'case "$hello" in',
  '  *\'HTTPCODE:401\') WIRE_GATE=gated ;;',
  '  *) WIRE_GATE=open ;;',
  'esac',
  'case "$WIRE_GATE:$WIRE_PLAN" in',
  '  open:create|open:rotate|open:keep|open:adopt|open:other)',
  '    if [ "$WIRE_UNIT_NEW" = "1" ] || wire_marker_is "$WIRE_UNSEEN"; then',
  '      systemctl --user stop clodex.service >&2',
  '      systemctl --user disable clodex.service >&2',
  '      case "$(wire_stopped_word "$(systemctl --user is-active clodex.service 2>/dev/null)" "$(systemctl --user is-enabled clodex.service 2>/dev/null)")" in',
  '        stopped)',
  '          echo "::log the new node answered without a token although one is set; its service was stopped and disabled"',
  '          echo "::wire-gate stopped" ;;',
  '        *)',
  '          echo "::log the new node answered without a token although one is set, and its service could not be stopped and disabled"',
  '          echo "::wire-gate open-not-stopped" ;;',
  '      esac',
  '    else',
  '      echo "::log the node answers without a token although one is set; its service is still running"',
  '      echo "::wire-gate open"',
  '    fi',
  '    fail service "wire-gate-not-in-effect" ;;',
  'esac',
  'echo "::wire-gate $WIRE_GATE"',
  'WIRE_FILE_USED=0',
  'case "$WIRE_PLAN" in',
  '  create|rotate|adopt) WIRE_FILE_USED=1 ;;',
  '  keep) grep -q \'^Environment=CLODEX_REMOTE_TOKEN_FILE=.\' "$WIRE_DROPIN" && WIRE_FILE_USED="$WIRE_SOURCE_READS_FILE" ;;',
  'esac',
  'if [ "$WIRE_FILE_USED" = "1" ]; then',
  '  hello=""',
  '  for _ in 1 2 3; do',
  '    hello="$(wire_hello_with_token)"',
  '    case "$hello" in *\'"app":"clodex"\'*) break;; esac',
  '    sleep 1',
  '  done',
  '  case "$hello" in',
  '    *\'"app":"clodex"\'*) log "the node accepts its wire token" ;;',
  '    *)',
  '      echo "::log the node asks for a token but did not accept the one in its token file"',
  '      fail service "wire-token-not-accepted" ;;',
  '  esac',
  'fi',
  '[ "$WIRE_GATE" = "gated" ] && wire_marker_drop "$WIRE_UNSEEN"',
  '[ "$WIRE_GATE" = "gated" ] && wire_marker_drop "$WIRE_DECLINED"',
  '',
].join('\n');
const UNIT_INSTALL = 'sed "s#^WorkingDirectory=.*#WorkingDirectory=$SRC_DIR#" "$SRC_DIR/peering/clodex.service" > "$UNIT_DIR/clodex.service"';

function linuxHalf() {
  const s = D.readScript();
  const at = s.indexOf('\nelse\nmkdir -p "$UNIT_DIR"\n');
  assert.ok(at > 0, 'ENTER: the Linux half of the service step was found');
  return { mac: s.slice(s.indexOf('\nstep service\n'), at), linux: s.slice(at) };
}

test('installer: the token block is exactly this and sits before the unit file is installed', () => {
  const { linux } = linuxHalf();
  const at = linux.indexOf(CALLER);
  const unit = linux.indexOf(UNIT_INSTALL);
  assert.ok(at > 0, 'the block is as written here');
  assert.ok(linux.indexOf('\nwire_token_plan() {\n') < at && linux.indexOf('\nwire_token_make() (\n') < at);
  assert.ok(unit > 0, 'ENTER: the unit install was found');
  assert.ok(at + CALLER.length <= unit, 'the token is on disk before the unit is');
  assert.ok(unit < linux.indexOf('systemctl --user restart clodex.service'));
});

test('installer: the running wire is asked after the wait for the service, exactly this way', () => {
  const { linux } = linuxHalf();
  const wait = linux.indexOf('  *) fail verify "no-hello-on-127.0.0.1:$PORT-after-30s" ;;\nesac\n');
  const at = linux.indexOf(GATE);
  assert.ok(wait > 0, 'ENTER: the wait was found');
  assert.ok(at > wait, 'the block is as written here, after the wait');
  assert.strictEqual(linux.slice(at + GATE.length), 'fi\n\necho "::done"\n');
});

function inOrder(text, lines) {
  let at = -1;
  for (const line of lines) {
    const next = text.indexOf(line);
    assert.ok(next > at, `after the one before it: ${line}`);
    assert.strictEqual(text.indexOf(line, next + 1), -1, `only once: ${line}`);
    at = next;
  }
}

test('installer: the unseen marker is written before the token and the unit, and removed only after both checks', () => {
  inOrder(linuxHalf().linux, [
    'wire_marker_write "$WIRE_UNSEEN"',
    '    wire_token_make "$WIRE_FILE" ||',
    UNIT_INSTALL,
    'fail service "wire-gate-not-in-effect"',
    'fail service "wire-token-not-accepted"',
    '[ "$WIRE_GATE" = "gated" ] && wire_marker_drop "$WIRE_UNSEEN"',
    '[ "$WIRE_GATE" = "gated" ] && wire_marker_drop "$WIRE_DECLINED"',
  ]);
});

test('installer: the declined marker is removed after the token and its drop-in are in place', () => {
  inOrder(linuxHalf().linux, [
    '    wire_token_make "$WIRE_FILE" ||',
    '  adopt) wire_dropin_write ||',
    '  create|adopt|rotate) wire_marker_drop "$WIRE_DECLINED" ;;',
    UNIT_INSTALL,
  ]);
});

test('installer: the linger sudo step comes before the wire token is planned or made, and the reload after all of them', () => {
  const { linux } = linuxHalf();
  const linger = linux.indexOf('need_sudo "enable systemd linger');
  const reload = linux.indexOf('systemctl --user daemon-reload');
  assert.ok(linger > 0, 'ENTER: the linger sudo line was found');
  assert.ok(reload > 0, 'ENTER: the daemon-reload was found');
  for (const line of [
    'WIRE_PLAN="$(wire_token_plan',
    'wire_marker_write "$WIRE_UNSEEN"',
    '    wire_token_make "$WIRE_FILE" ||',
    'create) echo "::wire-token created" ;;',
  ]) {
    const at = linux.indexOf(line);
    assert.ok(at > 0, `ENTER: found ${line}`);
    assert.ok(linger < at, `linger sudo comes before: ${line}`);
    assert.ok(reload > at, `daemon-reload comes after: ${line}`);
  }
});

test('installer: a run that stops for the linger sudo command has made no wire token', { skip: root }, () => {
  const base = mkTmpRoot('clodexctl-wire-');
  const at = (...n) => path.join(base, ...n);
  for (const d of ['home', 'bin', 'src/peering', 'run']) fs.mkdirSync(at(d), { recursive: true });
  put(at('src', 'node-secrets.js'), '', 0o644);
  put(at('src', 'peering', 'clodex.service'), '[Service]\nWorkingDirectory=x\n', 0o644);
  put(at('bin', 'loginctl'), '#!/bin/sh\n[ "$1" = show-user ] && { echo Linger=no; exit 0; }\nexit 1\n', 0o755);
  put(at('bin', 'sudo'), '#!/bin/sh\nexit 1\n', 0o755);
  put(at('bin', 'systemctl'), '#!/bin/sh\nexit 1\n', 0o755);
  const helpers = `fail() {${between('\nfail() {', '\nensure_node() {')}`;
  const step = between('\nstep service\n', '\nsystemctl --user daemon-reload').split('\nelse\nmkdir -p "$UNIT_DIR"\n')[1];
  assert.ok(step && step.includes('need_sudo "enable systemd linger') && step.includes('wire_token_make "$WIRE_FILE"'), 'ENTER: the step holds the linger block and the token');
  const home = at('home');
  const units = at('home', '.config', 'systemd', 'user');
  const r = spawnSync('bash', ['-c', `set -uo pipefail\n${helpers}\nmkdir -p "$UNIT_DIR"\n${step}\necho after`], {
    ...LIMIT,
    env: {
      PATH: `${at('bin')}:/usr/bin:/bin`, HOME: home, USER: 'tester', UNIT_DIR: units,
      CONFIG_DIR: at('home', '.config', 'clodex'), SRC_DIR: at('src'), XDG_RUNTIME_DIR: at('run'),
      PORT: '7433', WIRESCOPE_OFF: '0', NEED_SUDO_EXIT: '42', ...FRESH,
    },
  });
  assert.strictEqual(r.status, 42, r.stderr);
  assert.match(r.stdout, /^::sudo-cmd sudo loginctl enable-linger tester$/m);
  for (const made of [
    at('home', '.config', 'clodex', 'tokens', 'remote-token'),
    at('home', '.config', 'clodex', 'tokens', 'wire-gate-unseen'),
    path.join(units, 'clodex.service.d', 'remote-token.conf'),
    path.join(units, 'clodex.service'),
  ]) assert.ok(!fs.existsSync(made), `not made: ${made}`);
  assert.doesNotMatch(r.stdout, /::wire-token/);
});

test('installer: a node that is stopped is also disabled, and both are looked up after that', () => {
  inOrder(linuxHalf().linux, [
    'systemctl --user stop clodex.service >&2',
    'systemctl --user disable clodex.service >&2',
    'systemctl --user is-active clodex.service',
    'systemctl --user is-enabled clodex.service',
    'echo "::wire-gate stopped"',
    'echo "::wire-gate open-not-stopped"',
  ]);
});

test('installer: the Linux half removes these paths and nothing else', () => {
  const { linux } = linuxHalf();
  assert.deepStrictEqual(linux.match(/\b(?:rm|rmdir|unlink|shred)\s[^;|&)']*|-delete\b/g).map((s) => s.trim()), [
    'rm -f "$tmp"',
    'rm -f "$WIRE_DROPIN.tmp"',
    'rm -f "$1"',
    'rm -f "$WEB_DROPIN_DIR/wirescope.conf" 2>/dev/null',
    'rm -f "$TOKEN_DIR/claude-token"',
    'rm -f "$head"',
  ]);
  assert.deepStrictEqual(linux.match(/wire_marker_drop "[^"]*"/g), [
    'wire_marker_drop "$WIRE_DECLINED"',
    'wire_marker_drop "$WIRE_UNSEEN"',
    'wire_marker_drop "$WIRE_DECLINED"',
  ]);
  assert.strictEqual(linux.split('CLODEX_REMOTE_TOKEN=.*[^[:space:]]').length - 1, 1, 'one place tests the settings for a token');
});

test('installer: on macOS the only trace is the none marker', () => {
  const { mac } = linuxHalf();
  assert.strictEqual(mac.split('  echo "::wire-token none"\n').length - 1, 1);
  assert.doesNotMatch(mac, /WIRE_|remote-token|wire-gate/);
});

test('installer: no tracing, and no token in an argument', () => {
  const s = D.readScript();
  assert.ok(s.includes('curl -sS -m 3 -H @"$head"'), 'ENTER: the header goes through a file');
  assert.doesNotMatch(s, /set -[a-z]*x|-H ["'](?!@)|xtrace/);
  assert.strictEqual(s.split('Authorization: Bearer').length - 1, 1, 'only the sed line writes the header');
});

test('installer: both copies carry the token block and are byte-equal', () => {
  const desktop = fs.readFileSync(path.join(__dirname, '..', '..', 'peering', 'clodex-deploy.sh'), 'utf8');
  assert.ok(desktop.includes(CALLER) && desktop.includes(GATE), 'ENTER: the desktop copy has the new blocks');
  assert.strictEqual(D.readScript(), desktop);
});
