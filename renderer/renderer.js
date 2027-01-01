const { Terminal } = require('@xterm/xterm');
const { FitAddon } = require('@xterm/addon-fit');
const { SearchAddon } = require('@xterm/addon-search');
const { WebLinksAddon } = require('@xterm/addon-web-links');
const { isExternallyOpenable } = require('../external-link');
const { seatHasPlugin, pluginsForUnlistedPlugins, mergePlugins, unlistedOf, mergeLists, keptLockedOf } = require('../plugin-api');
const { clampSidebarWidth, effectiveSidebarWidth, SIDEBAR_WIDTH_DEFAULT } = require('../sidebar-width');
const { mergeMeta } = require('../meta-tiers');
const { paintTicketStep } = require('./lib/ticket-step-row');
const { PendingInput } = require('../peer-input-queue');
const { versionSeverity, updateApplies, releaseAgeInfo, quotaChips, shapeQuota, isHumanPtyInput, proxyReceivedAt } = require('../proxy-util');
const { STRIP_LEVELS, SEV_LINE, CTX_CAT_LABELS, COST_SPINE, COST_CONTENT, BUST_FAULT, REP_BUCKET_COLOR, REP_BUCKET_LABEL, REP_CAT_COLOR } = require('./lib/constants');
const { esc, baseName, fmtTokens, fmtCountdown, fmtMinutes, fmtAgo, fmtUsd, fmtDur, shortTs, fmtBustTokens, fmtBytes, forgetConfirmText, asleepLabel } = require('./lib/format');
const { renderDiffHtml, costStackBlock, bustRow, genuineBustWeight, genuineBustCount, wirescopeSegment } = require('./lib/render-html');
const { effortOptions } = require('./lib/effort-options');
const { renderMarkdown } = require('./lib/render-markdown');
const { placeAboveAnchor } = require('./lib/popover-place');
const { classifySender } = require('./lib/sender-class');
const { outboxRowOf } = require('./lib/outbox-rows');
const { scanPaths } = require('./lib/path-scan');
const { matchGutterRow, findGutterFile } = require('./lib/gutter-scan');

// How far above a gutter row to look for its `Update(file)` header. The search
// stops at the first row that is not part of the block, so this is only a bound
// on a pathological run, not the usual cost.
const GUTTER_HEADER_SCAN = 400;
const { splitModelArg, withModelArg } = require('./lib/args-model');
const { PLATFORMS, adapterFor, isAgentType, capsFor, accountEnvKey } = require('../cli-adapters');
const { expandTeamRoot, usesTeamRoot } = require('../team-root-expand');
const { altChordAction, isMenuChord, chordTip } = require('./lib/web-shortcuts');
const { refitOnReturn } = require('./lib/web-refit');
const { filterSummary, hiddenBusy, setFilterFolded, statusPasses } = require('./lib/sidebar-filter-fold');
const { attentionNotice, recordNotice, finishedNotice, nodeNotice, badgeTitle, createWebNotifier } = require('./lib/web-notify');
const { detectNotice: sandboxDetectNotice, sandboxActionGate, sandboxGateTreatment, boxRowStartGated, statusNotice: sandboxStatusNotice, foreignNotice: sandboxForeignNotice, refLineText: sandboxRefLineText, openUrl: sandboxOpenUrl, portsLineText: sandboxPortsLineText, validatePorts: sandboxValidatePorts, sandboxRebuiltLine, sandboxDeleteConfirmText, sandboxDeleteToast, limitsLineText: sandboxLimitsLineText, figuresHint: sandboxFiguresHint, bootstrapLineText: sandboxBootstrapLineText, bootstrapHistoryRows: sandboxBootstrapHistoryRows, advancedDirty: sandboxAdvancedDirty, saveLabel: sandboxSaveLabel } = require('./lib/sandbox-view');
const { newSessionToolGate, installSessionParams, newSessionOverlayPlan, shouldRaiseOverlay } = require('./lib/tool-gate');
const { bumpDefaultName, teamNamePrefill } = require('./lib/name-suggest');
const { reservedSets, reservedUnion, nameFieldState, createButtonState, paintNameField, applyCreateResult } = require('./lib/name-validity');
const {
  previewLines, updatePreviewLines, warningText, installState, sourceLabel, sourceLine, shortCommit,
  libraryRowAction, libraryRowLines, librarySpec,
} = require('./lib/plugin-source-dialog');
const { evalRendererModule } = require('./lib/plugin-module-eval');
const { pluginOrigin } = require('./lib/plugin-origin');
const { prefsGate, parkWakeHoursValue } = require('./lib/prefs-gate');
const { skillOffSetFor, applySkillAliases, deferredSkillDeny, skillDenyIsDeferred, skillDenyKeepList, skillDenyForPeer } = require('../skills-off');
const { planNewSession, respawnFocusWindow } = require('./lib/focus-policy');
const { anyOverlayOpen, dialogOverlayIds, performCloseChord } = require('./lib/chord-guard');
const { guardedArchive } = require('./lib/archive-guard');
const { createSidebarHold, rowsToReveal } = require('./lib/sidebar-hold');
const { parseEnvLines, formatEnvLines } = require('./lib/env-edit');
const { envRowView, buildEnvRow } = require('./lib/env-row');
const { envLockView, applyEnvLock, patchUnlessEnvLocked } = require('./lib/env-lock');
const { activityView: testActivityView } = require('../suite-activity-view');
const { createOutputFollower, autoOpenJob, createStreamChoice, streamInfo, streamLabel, otherStream } = require('./lib/testjob-output');
const { DAY_LETTERS: OFFER_DAY_LETTERS, PEER_NOTE: OFFER_PEER_NOTE, RUN_PEER_NOTE: OFFER_RUN_PEER_NOTE, runIsolationLine: offerRunIsolationLine, runConsentText: offerRunConsentText, offerRunnerFrom, ownFactsLine, peerChoices: offerPeerChoices, peerNameToAdd: offerPeerNameToAdd, selfLabelLine: offerSelfLabelLine, offerFormProblem, storedBoxes: offerStoredBoxes, offerRecordFromForm, offerStatusText, suiteRunnerRecordFromForm, shareEditor: suiteShareEditor, claimLines: offerClaimLines } = require('./lib/offer-view');
const { accountFromEnv, envWithAccount, accountOptions, loginSeat, abbrevHome, DEFAULT_LABEL: ACCOUNT_DEFAULT, ENV_KEY: ACCOUNT_ENV_KEY } = require('./lib/account-select');
const { accountRowView, buildAccountRow, buildKeyPrompt, buildEditPrompt, keyFieldVisible, keyTransportRefusal, modelOptions } = require('./lib/account-row');
const { createSubscriptionList } = require('./lib/subscription-rows');
const { createAccountAuto } = require('./lib/account-auto');
const { isToolInstallSession } = require('../tool-doctor');
const { SANDBOX_PLACEMENT_CWD, showPlacementSelector, nextCwd: placementNextCwd, richFieldsGreyed } = require('./lib/placement');
const { dropText } = require('./lib/drop-paths');
const { dropToTerminal } = require('./lib/terminal-drop');
const { composerReadlineEdit, composerHeightFor, isAttachKey } = require('./lib/composer-keys');
const { slashQuery, filterCommands, slashMenuKey } = require('./lib/composer-slash');
const { turnSeg, reqSeg, costSeg } = require('./lib/turn-stat');
const { renderAppendChecklist, collectAppendChecklist, appendRepaintTicks, mergeUnrendered, renderAgentChecklist, collectAgentChecklist, renderExecChecklist, collectExecChecklist, renderMayGrantFlags, collectMayGrant, renderMcpChecklist, collectMcpChecklist, renderIntentChecklist, collectIntentChecklist, renderPluginChecklist, collectPluginChecklist, defaultPluginTicks, setPluginCatalogCache, getPluginCatalogCache, bundleSectionsOf, repaintBundleSections, renderBuiltinChecklist, collectBuiltinChecklist, renderInjectChecklist, collectInjectChecklist, renderToolChecklist, collectToolChecklist, renderToolAllowChecklist, collectToolAllowChecklist, renderSkillChecklist, collectSkillChecklist, setChecklistAll, wireBulkToggles, libraryPromptCache, setPromptLibCache, setAgentLibCache, setSkillLibCache, setExecLibCache, setMcpLibCache, setIntentCatalogCache, setClaudeToolsCache, toolListFor, setDefaultToolDenyCache, setDefaultSkillDenyCache, setDefaultBuiltinDenyCache, getPromptLibCache, getSkillLibCache, getDefaultToolDenyCache, getDefaultSkillDenyCache, getDefaultBuiltinDenyCache } = require('./lib/checklists');
const { autoEnabledFor, reconcilePartialSelection } = require('../scope-util');
const { parseSkillFrontmatter } = require('../skills-util');
const skillAutoSet = (skillLib, session) => new Set(autoEnabledFor(
  (skillLib || []).map((s) => ({ name: s.name, meta: parseSkillFrontmatter(s.content || '').meta })), session));
const { createDrawerHost } = require('./drawer-host');
const { createIpcLog } = require('./ipc-log');
const { createInboxDrawer } = require('./inbox-drawer');
const { createVoiceCore } = require('./voice-control');
const { initialSeatView, rememberedSeatView, seatViewSettings, createSeatView, applySeatView, toggleSeatTerminal, seatViewDeps } = require('./lib/seat-view');
const { createTermSearch } = require('./term-search');
const { createIntentHighlight } = require('./intent-highlight');
const { createVoiceMirror, engineObserved } = require('./voice-mirror');
const { attachTriggerSubmit, createPtyVoiceDraft, VOICE_QUIET_MS, VOICE_RELEASE_MS } = require('./lib/composer-voice');
const { ptyComposerWrites, expandAttachChips, ptyImagePasteHandler, listenScreenImagePaste, attachImages, attachFiles, pasteStripped, STRIPPED_PASTE_NOTICE, removeChip, chippedAttachments, fileTile, renderAttachStrip } = require('./lib/pty-composer');
const { readImageFile, readAttachFile, clipboardImages } = require('./lib/clipboard-images');
const { copyText } = require('./lib/copy-text');
const { SEAT_FILE_MAX, splitAttachable, rejectedNotice, attachPicker, attachButton } = require('./lib/attach-files');
const { SEAT_IMAGE_MAX } = require('../seat-images');
const { createMenuMirror } = require('./lib/menu-mirror');
const { openWebDrafts } = require('./lib/web-drafts');
const { TEXT: WEB_SPEECH_TEXT, openWebSpeech } = require('./lib/web-speech');
const { VOICE_ENGINE_NAME } = require('../voice-engine');
const {
  DEFAULT_SUBMIT_PHRASE, readVoiceSubmitSettings, spaceTriggerAction, ptyTypedSinceEnter,
} = require('./lib/voice-submit');
const { createLiveSplitView, renderTranscript, transcriptRowsFor, modeBar, TRANSCRIPT_PULL_MS } = require('./live-split-view');
const { initBanners } = require('./banners');
const { initThemes } = require('./themes');
const { createEchoRewriter } = require('./lib/prompt-echo');
const { initLibraryDrawers } = require('./library-drawers');
const { createActivityTab } = require('./activity-tab');
const { createCtlTab } = require('./ctl-tab');
const { createConsoleTab } = require('./console-tab');
const { createTermTab } = require('./term-tab');
const { openSeatTerminal, openNodeFile } = require('./lib/web-seat-actions');
const { loadWebglIfEnabled } = require('./lib/term-webgl');
const { classifySubagent } = require('./lib/subagent-policy');
const { initSessionHovercard } = require('./session-hovercard');
const { initTooltips } = require('./tooltip');
const { initReportPanel } = require('./popovers/report-panel');
const { initHelpPanel } = require('./popovers/help-panel');
const { createPopoverGroup } = require('./lib/popover-group');
const { mountAssistantConsole } = require('./lib/assistant-console');
const { createOperatorClientsDialog } = require('./lib/operator-clients-dialog');
const { createMessagesDialog, unreadText } = require('./lib/messages-dialog');
const { createDmRoute } = require('./lib/dm-route');
const { initCostPopover } = require('./popovers/cost-popover');
const { initBustPopover } = require('./popovers/bust-popover');
const { initSessionInfoPopover } = require('./popovers/session-info-popover');
const { initFilesPopover } = require('./popovers/files-popover');
const { createSidePane, bindFilesToggle } = require('./side-pane');
const { createDock } = require('./dock');
const { initVoicePopover } = require('./popovers/voice-popover');
const { initSelectionPopover } = require('./popovers/selection-popover');
const { initChecklistPopovers } = require('./popovers/checklist-popovers');
const { initTeamRolesPopover } = require('./popovers/team-roles-popover');
const { initContextPopover } = require('./popovers/context-popover');
const { initSessionMenus } = require('./popovers/session-menus');
const { initPeersUi } = require('./peers-ui');
const { peerSharesAgents } = require('../relay-protocol');
const { initPluginHost } = require('./plugin-host');


const sessions = new Map();
const transcriptChangedSubs = new Set();
const webDrafts = window.__CLODEX_WEB__ ? openWebDrafts(window) : null;
const webSpeech = window.__CLODEX_WEB__ ? openWebSpeech(window, {
  activeSession: () => activeSession,
  inTurn: (name) => rowInTurn(name),
  isRecording: () => voiceRecordingSeat !== null,
  notify: (text) => showToast(text, { duration: 10000 }),
  onChange: (what) => { if (!prefsOverlay.classList.contains('hidden')) paintWebSpeech(what); },
}) : null;
window.addEventListener('clodex-web-disconnected', () => { for (const s of sessions.values()) if (s.menuMirror) s.menuMirror.disconnected(); });
const streamSeatNames = new Set();
const seatIoKind = (io) => (io === 'stream' ? 'stream' : 'pty');
function markSeatIo(name, io) {
  if (io === 'stream') streamSeatNames.add(name);
  else streamSeatNames.delete(name);
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) return;
  item.dataset.io = seatIoKind(io);
}
function markSeatEffort(name, effort) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) return;
  if (effort) item.dataset.effort = effort;
  else delete item.dataset.effort;
  const seat = sessions.get(name);
  if (seat && seat.liveSplit) seat.liveSplit.refreshStatus();
}
function markSeatMcp(name, state) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) return;
  const servers = state && Array.isArray(state.servers) ? state.servers : [];
  if (servers.length) item.dataset.mcp = servers.join(', ');
  else delete item.dataset.mcp;
  if (state && state.unmanaged) item.dataset.mcpUnmanaged = '1';
  else delete item.dataset.mcpUnmanaged;
  if (state && state.stale) item.dataset.mcpStale = '1';
  else delete item.dataset.mcpStale;
}
async function refreshSeatsMcp(names) {
  let states = null;
  try { states = await window.api.mcpAppliedStale(names); } catch { states = null; }
  if (!states || typeof states !== 'object') return;
  for (const n of names) { if (states[n] && states[n].ok) markSeatMcp(n, states[n]); }
}
async function refreshSeatMcp(name) {
  let state = null;
  try { state = await window.api.mcpAppliedStale(name); } catch { state = null; }
  if (state && state.ok) markSeatMcp(name, state);
}
function markSeatPosture(name, posture) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) return;
  if (typeof posture === 'string' && posture && posture !== 'default') item.dataset.posture = posture;
  else delete item.dataset.posture;
  const seat = sessions.get(name);
  if (seat && seat.liveSplit) seat.liveSplit.refreshStatus();
}
let activeSession = null;
let terminalWebglEnabled = false;
let transcriptPaneEnabled = true;
let transcriptPaneMode = 'conversation';
let showThinkingEnabled = true;
const seatViewMemory = new Map();
const seatViewPrefs = (name) => ({ transcriptPane: transcriptPaneEnabled, transcriptPaneMode, io: streamSeatNames.has(name) ? 'stream' : 'pty' });
const initialViewFor = (name) => rememberedSeatView(seatViewMemory.get(name), seatViewPrefs(name));
const openAtAGlance = () => openHelp('at-a-glance', 'views');
function refreshTranscriptPanes() {
  for (const [name, entry] of sessions) {
    if (entry.view && isAgentType(sessionTypeOf(name))) applySeatView(entry, initialSeatView(seatViewPrefs(name)));
  }
}
const terminalWebglReady = window.api.getSettings()
  .then((s) => {
    terminalWebglEnabled = !!(s && s.terminalWebgl === true);
    transcriptPaneEnabled = !(s && s.transcriptPane === false);
    transcriptPaneMode = s && s.transcriptPaneMode === 'internals' ? 'internals' : 'conversation';
    showThinkingEnabled = !(s && s.showThinking === false);
    refreshTranscriptPanes();
  })
  .catch(() => {});

const { currentXtermTheme, currentEchoPalette } = initThemes({ sessions });

const toggleSidebarFold = (function initSidebarResize() {
  const resizer = document.getElementById('sidebar-resizer');
  if (!resizer) return () => {};
  const root = document.documentElement;
  const sidebar = document.getElementById('sidebar');
  const foldBtn = document.getElementById('sidebar-fold');
  const LS_KEY = 'clodex-sidebar-width';
  const LS_FOLD_KEY = 'clodex-sidebar-folded';

  let width = SIDEBAR_WIDTH_DEFAULT;
  try {
    const s = localStorage.getItem(LS_KEY);
    if (s !== null) width = clampSidebarWidth(Number(s));
  } catch {}
  let folded = false;
  try { folded = localStorage.getItem(LS_FOLD_KEY) === '1'; } catch {}
  let toggled = false;

  const apply = () => {
    root.style.setProperty('--sidebar-width', effectiveSidebarWidth({ folded, width }) + 'px');
    if (sidebar) sidebar.dataset.folded = folded ? '1' : '0';
    if (foldBtn) {
      foldBtn.dataset.tip = chordTip(folded ? 'Unfold sidebar (Cmd+B)' : 'Fold sidebar (Cmd+B)');
      foldBtn.textContent = folded ? '\u203A' : '\u2039';
    }
  };
  const applyWidth = (px) => { width = clampSidebarWidth(px); apply(); };
  const persist = (px) => {
    const w = clampSidebarWidth(px);
    try { localStorage.setItem(LS_KEY, String(w)); } catch {}
    try { window.api.setSettings({ sidebarWidth: w }); } catch {}
  };
  const persistFold = () => {
    try { localStorage.setItem(LS_FOLD_KEY, folded ? '1' : '0'); } catch {}
    try { window.api.setSettings({ sidebarFolded: folded }); } catch {}
  };
  apply();

  window.api.getSettings().then((s) => {
    if (!s) return;
    if (typeof s.sidebarWidth === 'number') {
      width = clampSidebarWidth(s.sidebarWidth);
      try { localStorage.setItem(LS_KEY, String(width)); } catch {}
    }
    if (typeof s.sidebarFolded === 'boolean' && !toggled) {
      folded = s.sidebarFolded;
      try { localStorage.setItem(LS_FOLD_KEY, folded ? '1' : '0'); } catch {}
    }
    apply();
  }).catch(() => {});

  let dragging = false;
  let pendingPx = null;
  let rafId = 0;
  const flush = () => { rafId = 0; if (pendingPx != null) applyWidth(pendingPx); };

  resizer.addEventListener('pointerdown', (e) => {
    if (folded) return;
    if (e.button !== 0) return;
    dragging = true;
    resizer.classList.add('dragging');
    try { resizer.setPointerCapture(e.pointerId); } catch {}
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });
  resizer.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    pendingPx = e.clientX;
    if (!rafId) rafId = requestAnimationFrame(flush);
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
    try { resizer.releasePointerCapture(e.pointerId); } catch {}
    document.body.style.userSelect = '';
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    const finalPx = pendingPx != null ? pendingPx : e.clientX;
    pendingPx = null;
    applyWidth(finalPx);
    persist(finalPx);
  };
  resizer.addEventListener('pointerup', endDrag);
  resizer.addEventListener('pointercancel', endDrag);

  resizer.addEventListener('dblclick', () => {
    if (folded) return;
    applyWidth(SIDEBAR_WIDTH_DEFAULT);
    persist(SIDEBAR_WIDTH_DEFAULT);
  });

  const toggle = () => {
    toggled = true;
    folded = !folded;
    apply();
    persistFold();
  };
  if (foldBtn) foldBtn.addEventListener('click', toggle);
  return toggle;
})();

const sessionList = document.getElementById('session-list');
const sidebarHold = createSidebarHold({ refresh: () => refreshSidebarView(), paint: () => paintSidebarRows() });
sessionList.addEventListener('pointerenter', (e) => sidebarHold.pointerEnter(e.pointerType));
sessionList.addEventListener('pointerleave', () => sidebarHold.pointerLeave());
window.addEventListener('blur', () => sidebarHold.releaseAll());
document.addEventListener('visibilitychange', () => { if (document.hidden) sidebarHold.releaseAll(); });
document.addEventListener('pointerdown', () => sidebarHold.unhold('menu'), true);
document.addEventListener('keydown', () => sidebarHold.unhold('menu'), true);
const terminalContainer = document.getElementById('terminal-container');
const emptyState = document.getElementById('empty-state');
const assistantConsole = mountAssistantConsole({ api: window.api, doc: document, onShow: () => updateSidebarActive(), web: Boolean(window.__CLODEX_WEB__) });
const dialogOverlay = document.getElementById('dialog-overlay');
const inputName = document.getElementById('input-name');
const inputType = document.getElementById('input-type');
const inputCwd = document.getElementById('input-cwd');
const inputArgs = document.getElementById('input-args');
const inputEnv = document.getElementById('input-env');
const envHint = document.getElementById('env-hint');

function renderEnvHint(textarea, hint) {
  if (!textarea || !hint) return;
  const { skipped } = parseEnvLines(textarea.value || '');
  if (!skipped.length) { hint.style.display = 'none'; hint.textContent = ''; return; }
  hint.style.display = '';
  hint.style.color = 'var(--warn, #d9a55b)';
  hint.textContent = `Ignored ${skipped.length} line${skipped.length > 1 ? 's' : ''}: ${skipped.map((s) => s.reason).join('; ')}`;
}
function refreshEnvHint() { renderEnvHint(inputEnv, envHint); }
const inputAccount = document.getElementById('input-account');
const accountRow = document.getElementById('account-row');

let dialogAccounts = null;
let lastAccounts = [];

async function fetchAccounts() {
  try {
    const res = await window.api.accountsList();
    lastAccounts = (res && res.ok && Array.isArray(res.accounts)) ? res.accounts : [];
  } catch { lastAccounts = []; }
  return lastAccounts;
}

function paintAccountSelect(sel, envText, accounts, envKey = ACCOUNT_ENV_KEY) {
  if (!sel) return;
  const rows = accounts || [];
  const label = accountFromEnv(envText, rows, envKey);
  const current = label === 'custom'
    ? { label, configDir: parseEnvLines(envText).env[envKey] || '' }
    : { label, configDir: '' };
  sel.textContent = '';
  for (const opt of accountOptions(rows, current)) {
    const el = document.createElement('option');
    el.value = opt.value;
    el.textContent = opt.text;
    if (opt.selected) el.selected = true;
    sel.appendChild(el);
  }
}

function bindAccountSelect(sel, textarea, getAccounts, getKey) {
  if (!sel || !textarea) return;
  sel.addEventListener('change', () => {
    textarea.value = envWithAccount(textarea.value, sel.value, getAccounts() || [], getKey());
    textarea.dispatchEvent(new Event('input'));
  });
  textarea.addEventListener('input', () => paintAccountSelect(sel, textarea.value, getAccounts() || [], getKey()));
}

if (inputEnv) inputEnv.addEventListener('input', refreshEnvHint);
bindAccountSelect(inputAccount, inputEnv, () => dialogAccounts, () => accountEnvKey(inputType.value));
const inputModel = document.getElementById('input-model');
const inputEffort = document.getElementById('input-effort');
const effortRow = document.getElementById('effort-row');
const modelRow = document.getElementById('model-row');
const modelHint = document.getElementById('model-hint');
const argsHint = document.getElementById('args-hint');
const inputTemplate = document.getElementById('input-template');
const templateRow = document.getElementById('template-row');
const inputSystemPrompt = document.getElementById('input-system-prompt');
const systemPromptRow = document.getElementById('system-prompt-row');
const appendPromptsRow = document.getElementById('append-prompts-row');
const inputAppendList = document.getElementById('input-append-list');
const inputResume = document.getElementById('input-resume');
const inputFork = document.getElementById('input-fork');
const resumeRow = document.getElementById('resume-row');
const proxyRow = document.getElementById('proxy-row');
const inputProxyMode = document.getElementById('input-proxy-mode');
const inputProxyUrl = document.getElementById('input-proxy-url');
const inputWorktree = document.getElementById('input-worktree');
const inputWorktreeBranch = document.getElementById('input-worktree-branch');
const inputWorktreeBase = document.getElementById('input-worktree-base');
const worktreeBaseList = document.getElementById('worktree-base-list');
const worktreeFields = document.getElementById('worktree-fields');
const worktreeRow = document.getElementById('worktree-row');
const cwdSuggestionsList = document.getElementById('cwd-suggestions');
const teamRow = document.getElementById('team-row');
const teamToggle = document.getElementById('input-team-toggle');
const teamToggleLabel = document.getElementById('team-toggle-label');
const teamFields = document.getElementById('team-fields');
const teamCreateFields = document.getElementById('team-create-fields');
const teamJoinFields = document.getElementById('team-join-fields');
const teamNameInput = document.getElementById('input-team-name');
const teamShareRootRow = document.getElementById('team-share-root-row');
const teamShareRootInput = document.getElementById('input-team-share-root');
const teamShareRootLabel = document.getElementById('team-share-root-label');
const teamShareNewRow = document.getElementById('team-share-new-row');
const teamShareNewInput = document.getElementById('input-team-share-new');
const teamShareNewLabel = document.getElementById('team-share-new-label');
const teamRoleSelect = document.getElementById('input-team-role');
const teamRolePromptRow = document.getElementById('team-role-prompt-row');
const teamRolePromptSelect = document.getElementById('input-team-role-prompt');
let dialogTeamMode = null;   // 'create' | 'join' | null (not an agent / authoring)
let dialogTeamName = null;   // resolved team name in join mode
let dialogTeamNames = [];    // existing team names, for the create dup pre-check
let dialogReservedNames = new Set(); // globally taken session names (live + persisted/archived), for the auto-suffix
let dialogReservedSets = reservedSets(null);
let lastTeamAutoName = null;
let lastTeamNameAuto = null;
const nameHint = document.getElementById('name-hint');
let dialogNameState = { ok: true, kind: 'free', message: '' };
let dialogToolGate = { ok: true, disabled: false, notice: null };
let createInFlight = false;
let libraryWritable = true;
let templateLibraryLocked = false;
const LIBRARY_READONLY_NOTE = 'The library is a read-only mount inside a sandbox box — edit this template on the host, or save a copy into a team (Roles ▸ Save as team template)';
const templateLibraryNote = document.getElementById('template-library-note');

function nameFieldEls() {
  return { input: inputName, hint: nameHint, overlay: dialogOverlay };
}

function refreshCreateButton() {
  const state = templateLibraryLocked
    ? { disabled: true, title: LIBRARY_READONLY_NOTE }
    : createButtonState({ nameState: dialogNameState, toolGate: dialogToolGate, mode: dialogMode, inFlight: createInFlight });
  btnCreate.disabled = state.disabled;
  btnCreate.title = state.title;
  return state;
}

function applyLibraryLock(locked) {
  templateLibraryLocked = locked;
  if (templateLibraryNote) {
    templateLibraryNote.textContent = locked ? LIBRARY_READONLY_NOTE : '';
    templateLibraryNote.classList.toggle('hidden', !locked);
  }
  refreshCreateButton();
}

function refreshNameValidity() {
  dialogNameState = dialogMode === 'template'
    ? { ok: true, kind: 'free', message: '' }
    : nameFieldState(inputName.value, dialogReservedSets);
  paintNameField(nameFieldEls(), dialogNameState);
  refreshCreateButton();
  return dialogNameState;
}
const placementRow = document.getElementById('placement-row');
const inputPlacement = document.getElementById('input-placement');
const placementHint = document.getElementById('placement-hint');
const PLACEMENT_RICH_ROW_IDS = [
  'system-prompt-row', 'append-prompts-row', 'tools-section', 'skills-section', 'other-section', 'proxy-row',
];

const PLACEMENT_HINT_OLD_BOX = 'This sandbox is running an older Clodex that can’t configure skills, prompts, tools, proxy, or intents at create — set them from the session once it’s running, or update the sandbox.';
const PLACEMENT_HINT_CATALOGS_UNAVAILABLE = 'Couldn’t load the sandbox’s skills/agents/tools catalogs — configure this session from the sandbox once it’s running.';
const PLACEMENT_HINT_BOX_OFFLINE = 'This sandbox isn’t running — start it from the Sandboxes panel, then pick it here.';
let placementCatalogToken = 0;
let dialogHostSettings = null;
let dialogHostAgentLib = null;

function proxyValueFromControls(modeSel, urlInput) {
  if (modeSel.value === 'off') return false;
  if (modeSel.value === 'custom') return urlInput.value.trim() || false;
  return null;
}

function setProxyControls(modeSel, urlInput, proxy, rememberedUrl) {
  modeSel.value = proxy === false ? 'off' : (typeof proxy === 'string' ? 'custom' : '');
  urlInput.value = typeof proxy === 'string' ? proxy : (rememberedUrl || 'http://127.0.0.1:7800');
  urlInput.style.display = modeSel.value === 'custom' ? '' : 'none';
}

function labelProxyDefault(modeSel, settings) {
  const opt = modeSel.querySelector('option[value=""]');
  if (opt) {
    opt.textContent = settings?.proxyEnabled
      ? `Default (on — ${settings.proxyUrl})`
      : 'Default (off)';
  }
}
const btnTemplateDelete = document.getElementById('btn-template-delete');
const btnSaveTemplate = document.getElementById('btn-save-template');
const btnCreate = document.getElementById('btn-create');
const dialogTitle = document.getElementById('dialog-title');
const nameFieldLabel = document.getElementById('name-field-label');

let dialogMode = 'create';
let formPersisted = {};
let formRendered = {};
let editingTemplateId = null;
let editingTemplateBundle = null;
let editingTemplateTeam = null;
let editingTemplateAppendPrev = [];
let newSessionAppendOpened = [];
let templatesDrawerRefresh = null;
let templatesDrawerOpenTeam = null;
let closePromptEditor = () => {};
let closeAgentEditor = () => {};
let closeSkillEditor = () => {};
let closeExecEditor = () => {};
let closeMcpEditor = () => {};

function promptText(title, initial = '') {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'prompt-modal-overlay';
    overlay.innerHTML = `
      <div class="prompt-modal">
        <h3></h3>
        <input type="text" spellcheck="false">
        <div class="dialog-actions">
          <div style="flex:1;"></div>
          <button class="secondary" data-act="cancel" type="button">Cancel</button>
          <button data-act="ok" type="button">OK</button>
        </div>
      </div>`;
    overlay.querySelector('h3').textContent = title;
    const input = overlay.querySelector('input');
    input.value = initial;
    document.body.appendChild(overlay);
    const done = (val) => { overlay.remove(); resolve(val); };
    overlay.querySelector('[data-act="ok"]').addEventListener('click', () => done(input.value));
    overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => done(null));
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(null); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // keep global shortcuts / the dialog's Enter handler out
      if (e.key === 'Enter') done(input.value);
      else if (e.key === 'Escape') done(null);
    });
    setTimeout(() => input.focus(), 50);
  });
}

const DEFAULT_ARGS = {
  claude: '--dangerously-skip-permissions',
  codex: '--dangerously-bypass-approvals-and-sandbox',
  bash: '',
};

const ARGS_HINTS = {
  claude: 'Skips per-tool permission prompts. Clear if you want to be asked.',
  codex: 'Skips approval prompts and sandboxing. Clear for safer defaults.',
  bash: '',
};

function platformSelectValues() {
  return [...PLATFORMS, 'bash'];
}

function fillPlatformSelect(select) {
  select.innerHTML = '';
  for (const id of platformSelectValues()) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = id;
    select.appendChild(opt);
  }
}

function fillEffort(selectEl, type, current) {
  selectEl.innerHTML = '';
  for (const row of effortOptions(type, current)) {
    const opt = document.createElement('option');
    opt.value = row.value;
    opt.textContent = row.label;
    selectEl.appendChild(opt);
  }
  selectEl.value = current || '';
}

function modelAliasHint(type) {
  const adapter = adapterFor(type);
  if (!adapter) return '';
  const names = Object.keys(adapter.model.aliases);
  return names.length ? `${names.join(', ')} or a model id.` : 'A model id (no aliases).';
}

const homeDir = require('os').homedir();
inputCwd.value = homeDir;
fillPlatformSelect(inputType);


const sidebarHeader = document.getElementById('sidebar-header');
let currentWorkspaceId = null;
let currentWorkspaceName = 'Workspace';

function renderWorkspaceName() {
  const el = document.getElementById('workspace-name');
  if (el) el.textContent = currentWorkspaceName;
}

const workspaceNamed = (async function initWorkspace() {
  currentWorkspaceId = await window.api.currentWorkspace();
  const all = await window.api.listWorkspaces();
  const ws = all.find(w => w.id === currentWorkspaceId);
  if (ws) {
    currentWorkspaceName = ws.name || 'Workspace';
    renderWorkspaceName();
    document.title = currentWorkspaceName;
  }
})();

function startWorkspaceRename() {
  const span = document.getElementById('workspace-name');
  if (!span) return;
  const current = span.textContent;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = current;
  input.className = 'workspace-name-input';
  span.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const newName = commit ? (input.value.trim() || 'Workspace') : current;
    const newSpan = document.createElement('span');
    newSpan.id = 'workspace-name';
    newSpan.className = 'workspace-name';
    newSpan.dataset.tip = 'Double-click to rename workspace';
    newSpan.textContent = currentWorkspaceName;
    input.replaceWith(newSpan);
    if (!commit || newName === current) return;
    try {
      await window.api.setWorkspaceName(newName);
    } catch (e) {
      const why = String((e && e.message) || 'unknown error').replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
      showToast(`Rename failed: ${why}`, { kind: 'error', duration: 10000 });
      return;
    }
    currentWorkspaceName = newName;
    const live = document.getElementById('workspace-name');
    if (live) live.textContent = newName;
    document.title = newName;
  };

  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
}

sidebarHeader.addEventListener('dblclick', (e) => {
  const target = e.target.closest('#workspace-name');
  if (target) startWorkspaceRename();
});

window.api.onRequestRenameWorkspace(() => startWorkspaceRename());


function typeGlyph(type, backend) {
  if (backend === 'bedrock') return 'B';
  if (backend === 'vertex') return 'V';
  return { claude: 'A', codex: 'C', clodent: 'D', muse: 'M', bash: '›_', remote: '@' }[type]
    || (type ? type[0].toUpperCase() : '?');
}

// Local rows must stay contiguous ABOVE the peer block: the peer block is re-appended
// at the END of sessionList on every peer render, so appending a new local row naively
// lands it BELOW the peers.
function insertLocalSessionRow(item) {
  sessionList.querySelectorAll('.session-empty-note').forEach((el) => el.remove());
  const firstPeer = sessionList.querySelector('[data-peer-ui]');
  if (firstPeer) sessionList.insertBefore(item, firstPeer);
  else sessionList.appendChild(item);
}

function addFailedSessionToSidebar(entry) {
  const item = document.createElement('div');
  item.className = 'session-item failed';
  item.dataset.name = entry.name;
  item.dataset.monogram = classifySender(entry.name).glyph;
  item.dataset.cwd = entry.cwd || '';
  item.dataset.type = entry.type;
  item.dataset.failed = '1';
  if (entry.team) item.dataset.team = entry.team; // group-by-project team key
  if (entry.error) item.dataset.error = entry.error;
  if (entry.backend) item.dataset.backend = entry.backend;
  item.dataset.io = seatIoKind(entry.io);
  if (entry.effort) item.dataset.effort = entry.effort;
  if (Array.isArray(entry.mcpServers) && entry.mcpServers.length) item.dataset.mcp = entry.mcpServers.join(', ');
  if (entry.posture && entry.posture !== 'default') item.dataset.posture = entry.posture;
  const displayName = entry.label || entry.name;
  item.innerHTML = `
    <span class="session-chip" data-type="${esc(entry.type)}"${entry.backend ? ` data-backend="${esc(entry.backend)}"` : ''}>${typeGlyph(entry.type, entry.backend)}</span>
    <div class="session-info">
      <div class="session-name">${esc(displayName)}</div>
      <div class="session-meta">
        <span class="session-failed-label">failed — click to retry</span>
      </div>
    </div>
    <button class="session-close" data-tip="Forget session">&times;</button>
  `;

  item.addEventListener('click', async (e) => {
    if (e.target.closest('.session-close')) return;
    const res = await window.api.retrySpawnSession(entry.name);
    if (!res.ok) {
      alert(`Retry failed: ${res.error}`);
      return;
    }
    item.remove();
    if (!sessions.has(entry.name)) rebuildLiveRow(entry.name, entry, { io: res.io });
    switchSession(entry.name);
  });

  item.querySelector('.session-close').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (confirm(forgetConfirmText(`Forget session "${entry.name}"?`, entry))) {
      if (!await forgetSavedEntry(entry.name)) return;
      item.remove();
      refreshSidebarView();
    }
  });

  insertLocalSessionRow(item);
}

async function forgetSavedEntry(name) {
  const res = await window.api.forgetSession(name);
  if (res && res.ok === false) {
    showToast(res.error === 'running' ? `${name} is running — stop it first` : `Forget failed: ${res.error || 'unknown error'}`, { kind: 'error', duration: 10000, name });
    return false;
  }
  return true;
}

function addArchivedSessionToSidebar(entry) {
  if (sessionList.querySelector(`[data-name="${CSS.escape(entry.name)}"]`)) return;
  const item = document.createElement('div');
  item.className = 'session-item archived';
  item.dataset.name = entry.name;
  item.dataset.monogram = classifySender(entry.name).glyph;
  item.dataset.cwd = entry.cwd || '';
  item.dataset.type = entry.type;
  if (entry.backend) item.dataset.backend = entry.backend;
  if (entry.team) item.dataset.team = entry.team; // group-by-project team key
  item.dataset.io = seatIoKind(entry.io);
  if (entry.effort) item.dataset.effort = entry.effort;
  if (entry.posture && entry.posture !== 'default') item.dataset.posture = entry.posture;
  if (entry.asleepAt && !entry.movedTo) item.dataset.asleep = '1';
  const displayName = entry.label || entry.name;
  item.innerHTML = `
    <span class="session-chip" data-type="${esc(entry.type)}"${entry.backend ? ` data-backend="${esc(entry.backend)}"` : ''}>${typeGlyph(entry.type, entry.backend)}</span>
    <div class="session-info">
      <div class="session-name">${esc(displayName)}</div>
      <div class="session-meta">
        <span class="session-archived-label"${entry.asleepAt && !entry.movedTo ? ` data-tip="${esc(asleepLabel(entry.wakeOn))}"` : ''}>${entry.movedTo
          ? `moved to ${esc(entry.movedTo.peerLabel)} — click to resume a copy here`
          : entry.asleepAt ? asleepLabel(entry.wakeOn) : entry.archiveCause === 'idle' ? 'paused after being idle — click to resume' : 'archived — click to resume'}</span>
      </div>
    </div>
    <button class="session-close" data-tip="Delete archived session">&times;</button>
  `;

  item.addEventListener('click', async (e) => {
    if (e.target.closest('.session-close')) return;
    const res = await window.api.retrySpawnSession(entry.name);
    if (!res || !res.ok) { alert(`Resume failed: ${(res && res.error) || 'unknown error'}`); return; }
    await window.api.unarchiveSession(entry.name);
    item.remove();
    if (!sessions.has(entry.name)) {
      sidebarMeta.delete(entry.name);
      rebuildLiveRow(entry.name, entry, { io: res.io });
    }
    switchSession(entry.name);
    refreshSidebarView();
  });

  item.querySelector('.session-close').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (confirm(forgetConfirmText(`Delete archived session "${displayName}"?`, entry))) {
      if (!await forgetSavedEntry(entry.name)) return;
      item.remove();
      sidebarMeta.delete(entry.name);
      refreshSidebarView();
    }
  });

  insertLocalSessionRow(item);
  sidebarMeta.set(entry.name, {
    ...(sidebarMeta.get(entry.name) || {}),
    lastActivityTs: entry.archivedAt || null,
    createdAt: entry.createdAt || null,
    archivedAt: entry.archivedAt || null,
  });
}

function exitedLabel(entry) {
  const why = entry.exitSignal ? `signal ${entry.exitSignal}` : `code ${entry.exitCode ?? '?'}`;
  return `exited (${why}) — click to resume`;
}

function rowSnapshot(name, item) {
  const nameEl = item ? item.querySelector('.session-name') : null;
  const displayed = nameEl ? nameEl.textContent : name;
  const d = item ? item.dataset : {};
  return {
    name,
    type: d.type || null,
    cwd: d.cwd || '',
    label: displayed && displayed !== name ? displayed : null,
    backend: d.backend || null,
    team: d.team || null,
    effort: d.effort || null,
    posture: d.posture || null,
    io: streamSeatNames.has(name) ? 'stream' : 'pty',
    noWire: d.noWire === '1',
    ephemeral: d.ephemeral === '1',
    fixFor: d.fixFor || null,
    account: d.account || null,
    createdAt: (sidebarMeta.get(name) || {}).createdAt || null,
    ...(d.ticket ? { ticket: d.ticket } : {}),
  };
}

const respawnSnapshots = new Map();
const restartFailed = new Map();
const RESTART_FAILED_TTL_MS = 30000;
function respawnSnapshotOf(name, prior) {
  if (prior) return rowSnapshot(name, prior);
  const hit = respawnSnapshots.get(name);
  respawnSnapshots.delete(name);
  return hit && Date.now() - hit.at < 60000 ? hit.snap : rowSnapshot(name, null);
}

function rebuildLiveRow(name, snap, res = {}) {
  markSeatIo(name, res.io || snap.io);
  createTerminal(name);
  addSessionToSidebar(name, res.type || snap.type, res.cwd || snap.cwd, snap.label || null,
    res.backend ?? snap.backend ?? null, res.team !== undefined ? res.team || null : snap.team || null,
    (res.noWire ?? snap.noWire) === true, snap.account || null, snap.fixFor || null,
    (res.ephemeral ?? snap.ephemeral) === true);
  markSeatEffort(name, snap.effort);
  refreshSeatMcp(name);
  markSeatPosture(name, snap.posture);
  if (res.clone) applyCloneChip(sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`), res.clone);
  if (res.ticket || snap.ticket || ticketSteps.has(name)) applyTicketBadge(name, res.ticket || snap.ticket || null);
  if (snap.createdAt) sidebarMeta.set(name, { ...(sidebarMeta.get(name) || {}), createdAt: snap.createdAt });
}

function exitedRowSnapshot(name, code, meta) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) return null;
  const { account, fixFor, ...snap } = rowSnapshot(name, item);
  return {
    ...snap,
    ...(fixFor ? { fixFor } : {}),
    exitCode: typeof code === 'number' ? code : null,
    exitSignal: (meta && meta.signal) || null,
  };
}

function addExitedSessionToSidebar(entry) {
  if (sessionList.querySelector(`[data-name="${CSS.escape(entry.name)}"]`)) return;
  const item = document.createElement('div');
  item.className = 'session-item exited';
  item.dataset.name = entry.name;
  item.dataset.monogram = classifySender(entry.name).glyph;
  item.dataset.cwd = entry.cwd || '';
  item.dataset.type = entry.type;
  if (entry.backend) item.dataset.backend = entry.backend;
  if (entry.team) item.dataset.team = entry.team;
  item.dataset.io = seatIoKind(entry.io);
  if (entry.effort) item.dataset.effort = entry.effort;
  if (entry.posture && entry.posture !== 'default') item.dataset.posture = entry.posture;
  const displayName = entry.label || entry.name;
  item.innerHTML = `
    <span class="session-chip" data-type="${esc(entry.type)}"${entry.backend ? ` data-backend="${esc(entry.backend)}"` : ''}>${typeGlyph(entry.type, entry.backend)}</span>
    <div class="session-info">
      <div class="session-name">${esc(displayName)}</div>
      <div class="session-meta">
        <span class="session-exited-label">${esc(exitedLabel(entry))}</span>
      </div>
    </div>
    <button class="session-close" data-tip="Forget session">&times;</button>
  `;

  item.addEventListener('click', async (e) => {
    if (e.target.closest('.session-close')) return;
    const res = await window.api.retrySpawnSession(entry.name);
    if (!res || !res.ok) { alert(`Resume failed: ${(res && res.error) || 'unknown error'}`); return; }
    item.remove();
    sidebarMeta.delete(entry.name);
    if (!sessions.has(entry.name)) rebuildLiveRow(entry.name, entry, { io: res.io });
    switchSession(entry.name);
    refreshSidebarView();
  });

  item.querySelector('.session-close').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (confirm(forgetConfirmText(`Forget session "${displayName}"?`, entry))) {
      if (!await forgetSavedEntry(entry.name)) return;
      item.remove();
      sidebarMeta.delete(entry.name);
      refreshSidebarView();
    }
  });

  insertLocalSessionRow(item);
  sidebarMeta.set(entry.name, {
    ...(sidebarMeta.get(entry.name) || {}),
    lastActivityTs: entry.exitedAt || Date.now(),
    createdAt: entry.createdAt || null,
  });
}

// The reshaped ✕ / ⌘W gesture: archive (stop the PTY, keep the record) and swap
// the live row for an archived placeholder. The swap can't happen synchronously
// — archiveSession triggers a session-exit — so we stash the row's identity here
// and let onSessionExit rebuild it as archived (staying silent; an archive exit
// is expected). Peer rows never reach here (they detach/hide instead).
const archivingSessions = new Map();
function archivedRowEntry(name, item) {
  const { account, fixFor, ...snap } = rowSnapshot(name, item);
  return { ...snap, ...(fixFor ? { fixFor } : {}), archivedAt: Date.now() };
}
async function archiveSessionRow(name, via = null) {
  movingFailed.delete(name);
  restartFailed.delete(name);
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) return;
  archivingSessions.set(name, archivedRowEntry(name, item));
  const res = await window.api.archiveSession(name, via ? { via } : undefined);
  if (!res || !res.ok) {
    archivingSessions.delete(name);
    showToast(`Archive failed: ${(res && res.error) || 'unknown error'}`, { kind: 'error', duration: 10000, name });
  }
}

function requestArchiveRow(name, via) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) return Promise.resolve(false);
  const row = {
    name, type: item.dataset.type, activity: item.dataset.activity || null,
    attention: item.dataset.attention || null, ticket: item.dataset.ticket || null, team: item.dataset.team || null,
  };
  return guardedArchive(row, {
    leadOf: (team) => Promise.resolve(window.api.teamGet(team))
      .then((r) => (r && r.ok && r.team && r.team.lead) || null, () => null),
    confirm: (text) => confirm(text),
    archive: (n) => archiveSessionRow(n, via),
  });
}

async function deleteSessionRow(name) {
  if (!(await window.api.confirmKill(name))) return;
  movingFailed.delete(name);
  restartFailed.delete(name);
  seatViewMemory.delete(name);
  const prior = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  const archived = prior ? archivedRowEntry(name, prior) : null;
  const res = await window.api.killSession(name);
  if (res && res.error) {
    showToast(`Worktree removal failed: ${res.error}`, { kind: 'warn', duration: 12000, name });
  }
  if (res && res.live && res.worktreeRemoved === false && archived) {
    if (sessions.has(name)) {
      archivingSessions.set(name, archived);
    } else if (!sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`)) {
      addArchivedSessionToSidebar(archived);
      refreshSidebarView();
    }
  }
  if (res && res.live === false) {
    removeSession(name);
    refreshSidebarView();
  }
}

function addSessionToSidebar(name, type, cwd, label, backend = null, team = null, noWire = false, account = null, fixFor = null, ephemeral = false) {
  respawnSnapshots.delete(name);
  restartFailed.delete(name);
  const stale = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (stale && /(^|\s)(failed|exited|archived)(\s|$)/.test(stale.className)) stale.remove();
  const item = document.createElement('div');
  item.className = 'session-item';
  item.dataset.name = name;
  item.dataset.monogram = classifySender(name).glyph;
  item.dataset.cwd = cwd || '';
  item.dataset.type = type;
  if (backend) item.dataset.backend = backend;
  if (team) item.dataset.team = team;
  // Wire-off seats lose warmth, wire telemetry and protocol-accurate activity, so
  // the row must say so without opening settings — those badges simply never
  // populate, which is indistinguishable from an idle session otherwise. (Touched
  // files are NOT lost: the JsonlWatcher feeds the same sink. What goes is
  // subagent attribution on the edits.)
  if (noWire) item.dataset.noWire = '1';
  if (ephemeral) item.dataset.ephemeral = '1';
  else delete item.dataset.ephemeral;
  if (account && account !== ACCOUNT_DEFAULT) item.dataset.account = account;
  item.dataset.io = streamSeatNames.has(name) ? 'stream' : 'pty';
  const displayName = label || name;
  const cwdLabel = cwd ? esc(baseName(cwd)) : '';
  const accountChip = account && account !== ACCOUNT_DEFAULT ? esc(account) : '';
  item.innerHTML = `
    <span class="session-chip" data-type="${esc(type)}"${backend ? ` data-backend="${esc(backend)}"` : ''}>${typeGlyph(type, backend)}</span>
    <div class="session-info">
      <div class="session-name">${esc(displayName)}</div>
      <div class="session-meta">
        ${cwdLabel ? `<span class="session-cwd">${cwdLabel}</span>` : ''}
        <span class="session-loop"></span>
        <span class="session-badges">
          ${noWire ? '<span class="session-nowire" data-tip="Wire off — no ANTHROPIC_BASE_URL: no tee, no warmth/wire telemetry. Intents and touched files still work; subagent attribution does not.">⊘</span>' : ''}
          ${type === 'claude' ? '<span class="session-pending" data-tip="Parked messages waiting — click to deliver now"></span>' : ''}
          <span class="session-account"${accountChip ? ` data-tip="account ${esc(account)}"` : ''}>${accountChip}</span>
          <span class="session-think"></span>
          <span class="session-warm"></span>
          <span class="session-ctx"></span>
        </span>
      </div>
    </div>
    <button class="session-info-btn" data-tip="Session info — cost, compactions, activity">i</button>
    <button class="session-close" data-tip="Archive session">&times;</button>
  `;
  applyFixChip(item, fixFor);

  item.addEventListener('click', (e) => {
    if (e.target.closest('.session-close')) return;
    if (e.target.closest('.session-info-btn')) return;
    if (e.target.closest('.rename-input')) return;
    switchSession(name);
  });

  item.querySelector('.session-info-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    openSessionInfoPopover(name, item);
  });

  item.querySelector('.session-close').addEventListener('click', (e) => {
    e.stopPropagation();
    requestArchiveRow(name, 'sidebar');
  });

  const pendingEl = item.querySelector('.session-pending');
  if (pendingEl) {
    const heldTips = {
      'dialog-blocked': 'Blocked on a permission dialog — answer it first, then flush',
      busy: 'Seat is mid-turn — parked messages ride its next prompt; flush again when it is idle',
      'compact-window': 'Seat is compacting — flush again once it settles',
    };
    pendingEl.addEventListener('click', async (e) => {
      e.stopPropagation();
      const r = await window.api.flushPending(name);
      const tip = r && r.ok === false ? heldTips[r.reason] : null;
      if (tip) pendingEl.dataset.tip = tip;
    });
  }

  const nameEl = item.querySelector('.session-name');
  nameEl.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    if (item.dataset.clone) return;
    startRename(item, nameEl, name);
  });

  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    sidebarHold.hold('menu');
    window.api.showSessionContextMenu(name, cwd || '');
  });

  insertLocalSessionRow(item);
  sidebarMeta.set(name, { ...(sidebarMeta.get(name) || {}), lastActivityTs: Date.now() });
  scheduleSidebarRelayout();
}

function accountOfRow(name) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  return item ? item.dataset.account || null : null;
}

function failRowOrStash(name, snap, error) {
  if (!snap.type) return;
  if (sessions.has(name)) {
    restartFailed.set(name, { ...snap, error, at: Date.now() });
  } else if (!sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`)) {
    addFailedSessionToSidebar({ ...snap, error });
    scheduleSidebarRelayout();
  }
}

async function setArgsOrFailRow(name, snap, restart, args) {
  const res = await window.api.setSessionArgs(name, ...args);
  if ((!res || !res.ok) && restart && !(res && res.inPlace)) failRowOrStash(name, snap, (res && res.error) || 'unknown error');
  return res;
}

// Restart a session and re-create its sidebar tab + terminal. Snapshots sidebar
// metadata first because the kill+respawn wipes the tab via session-exit (same
// dance as the Edit Session save path).
async function restartOrFailRow(name, opts, failLabel = 'Restart failed') {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if ((item && item.dataset.asleep) || (archivingSessions.get(name) || {}).asleepAt) {
    showToast(`${name} is asleep, so it was not restarted. Wake it first.`, { duration: 10000, name });
    return { ok: true, restarted: false, asleep: true };
  }
  const snap = rowSnapshot(name, item);
  const res = opts ? await window.api.restartSession(name, opts) : await window.api.restartSession(name);
  if (!res || !res.ok) {
    const error = (res && res.error) || 'unknown error';
    failRowOrStash(name, snap, error);
    showToast(`${failLabel}: ${error}`, { kind: 'error', duration: 10000, name });
    return res;
  }
  if (snap.type) {
    rebuildLiveRow(name, snap, { io: res.io, backend: res.backend, noWire: res.noWire });
    switchSession(name);
  }
  return res;
}

const movingFailed = new Map();
function moveSessionWithPicker(name) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  const snap = rowSnapshot(name, item);
  const { type: snapType, backend: snapBackend, effort: snapEffort, posture: snapPosture } = snap;
  return window.api.selectDirectory().then((dir) => {
    if (!dir) return;
    return window.api.moveSession(name, dir).then((res) => {
      if (!res || !res.ok) {
        if (res && res.kept) {
          const row = {
            name, type: res.type || snapType, cwd: res.cwd,
            error: res.error, team: res.team || null, backend: snapBackend, effort: snapEffort, posture: snapPosture,
          };
          if (sessions.has(name)) {
            movingFailed.set(name, row);
          } else {
            removeSession(name, { keepPersisted: true });
            addFailedSessionToSidebar(row);
          }
        }
        showToast(`Move failed: ${(res && res.error) || 'unknown error'}`, { kind: 'error', duration: 10000, name });
        return;
      }
      if (snapType || res.type) {
        rebuildLiveRow(name, snap, { type: res.type, cwd: res.cwd, backend: res.backend, team: res.team });
        switchSession(name);
      }
      showToast(`${name} moved to ${res.cwd}, restarting`, { name });
    });
  });
}

function moveSessionToWorkspace(name, workspaceId, workspaceName) {
  return window.api.moveSessionToWorkspace(name, workspaceId).then((res) => {
    if (!res || !res.ok) {
      showToast(`Move failed: ${(res && res.error) || 'unknown error'}`, { kind: 'error', duration: 10000 });
      return;
    }
    showToast(`${name} moved to ${res.workspaceName || workspaceName}`);
  });
}

const movingToPeer = new Map();
const pendingPeerMove = new Map();
const MiB = (n) => (Number(n || 0) / (1024 * 1024)).toFixed(1);

function moveSessionToPeerWithDialog(name, peerId, peerLabel, cwd, envKeys) {
  if (movingToPeer.has(name)) return;
  pendingPeerMove.clear();
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  const snap = rowSnapshot(name, item);
  if (!item) snap.cwd = cwd || '';
  const { type: snapType, backend: snapBackend, effort: snapEffort, posture: snapPosture } = snap;
  pendingPeerMove.set(name, async (farCwd) => {
    if (movingToPeer.has(name)) return { ok: false, error: 'move already in progress' };
    const toast = showToast(`Moving ${name} to ${peerLabel}…`, { sticky: true, name });
    movingToPeer.set(name, { toast, peerLabel });
    let res;
    try {
      res = await window.api.moveSessionToPeer(name, peerId, farCwd);
    } finally {
      const held = movingToPeer.get(name);
      if (held) { held.toast(); movingToPeer.delete(name); }
    }
    if (res && res.ok) {
      const dropped = res.dropped && res.dropped.length ? ` (did not travel: ${res.dropped.join(', ')})` : '';
      removeSession(name, { keepPersisted: true });
      const { account, fixFor, ...archived } = snap;
      addArchivedSessionToSidebar({
        ...archived, ...(fixFor ? { fixFor } : {}), archivedAt: Date.now(),
        movedTo: { peer: peerId, peerLabel: res.peer || peerLabel, farCwd: res.farCwd },
      });
      refreshSidebarView();
      showToast(`${name} moved to ${res.peer} — archived here as a backup${dropped}`, { name, duration: 10000 });
      return res;
    }
    if (res && res.unknown) {
      removeSession(name, { keepPersisted: true });
      const { account, fixFor, ...archived } = snap;
      addArchivedSessionToSidebar({ ...archived, ...(fixFor ? { fixFor } : {}), archivedAt: Date.now() });
      refreshSidebarView();
      showToast(`Move to ${peerLabel} failed: ${peerLabel} did not answer the commit — ${name} is archived here; check the peer before restarting it`,
        { kind: 'error', duration: 10000, name });
      return res;
    }
    if (res && res.kept) {
      if (res.respawned) {
        rebuildLiveRow(name, snap, { type: res.type, cwd: res.cwd, team: res.team });
        switchSession(name);
      } else {
        const row = {
          name, type: res.type || snapType, cwd: res.cwd,
          error: res.error, team: res.team || null, backend: snapBackend, effort: snapEffort, posture: snapPosture,
        };
        if (sessions.has(name)) {
          movingFailed.set(name, row);
        } else {
          removeSession(name, { keepPersisted: true });
          addFailedSessionToSidebar(row);
        }
      }
      const kept = res.installed
        ? Object.keys(res.installed).filter((k) => res.installed[k])
        : [];
      const far = kept.length ? ` — the far box kept: ${kept.join(', ')}` : '';
      showToast(res.respawned
        ? `Move to ${peerLabel} failed: ${res.error} — ${name} restarted here${far}`
        : `Move to ${peerLabel} failed: ${res.error} — ${name} kept here${far}`,
      { kind: 'error', duration: 10000, name });
    }
    return res;
  });
  const farStatus = peerStatuses.get(peerId);
  openPeerSessionDialog(peerId, peerLabel, {
    move: { name, cwd, farPlatform: (farStatus && farStatus.platform) || null, envKeys: Array.isArray(envKeys) ? envKeys : [] },
  });
}

async function moveSessionToPeerFromDialog(name, peerId, farCwd) {
  const run = pendingPeerMove.get(name);
  if (!run) return { ok: false, error: `no move is pending for ${name}` };
  const res = await run(farCwd);
  if (res && (res.ok || res.kept)) pendingPeerMove.delete(name);
  return res;
}

window.api.onSessionMoveProgress(({ name, phase, bytes, total, files, fileIndex }) => {
  const held = movingToPeer.get(name);
  if (!held || typeof held.toast.set !== 'function') return;
  const head = `Moving ${name} to ${held.peerLabel} — ${phase}`;
  held.toast.set(total
    ? `${head} ${MiB(bytes)}/${MiB(total)} MiB (${fileIndex}/${files})`
    : head);
});

window.api.onSessionContextAction(({ action, name, type, cwd, error, backend, noWire, ephemeral, io, disposition, cause, wakeOn, background, clone, peerId, peerLabel, envKeys, workspaceId, workspaceName }) => {
  switch (action) {
    case 'editArgs':
      openArgsDialog(name);
      break;
    case 'restart':
      restartOrFailRow(name);
      break;
    case 'move':
      moveSessionWithPicker(name);
      break;
    case 'moveToPeer':
      moveSessionToPeerWithDialog(name, peerId, peerLabel, cwd, envKeys);
      break;
    case 'moveToWorkspace':
      moveSessionToWorkspace(name, workspaceId, workspaceName);
      break;
    case 'openTerminal':
      openSeatTerminal(name, { hasSession: (n) => sessions.has(n), switchSession, hasTerminalTab: (n) => sessionTypeOf(n) !== 'bash', openTerm: termTab.open });
      break;
    case 'cancelClone':
      if (!clone) break;
      window.api.scratchCancel(clone, name).then((res) => {
        if (!res || !res.ok) showToast((res && res.error) || 'Cancel clone failed', { kind: 'error', duration: 10000, name });
      });
      break;
    case 'reattach':
      if (type) {
        const prior = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
        const snap = respawnSnapshotOf(name, prior);
        if (prior && !sessions.has(name)) { prior.remove(); sidebarMeta.delete(name); }
        rebuildLiveRow(name, snap, { io, type, cwd, backend: backend || null, noWire: noWire === true, ephemeral, clone });
        const row = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
        // `background` marks the agent-initiated emitters.
        // The reload respawn sends no flag and keeps focus.
        if (row && !rowPasses(row)) fitSessionInBackground(name);
        else switchToNewSession(name, { agentInitiated: background === true });
      }
      break;
    case 'respawnFailed': {
      const snap = respawnSnapshotOf(name, sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`));
      failRowOrStash(name, { ...snap, type: type || snap.type, cwd: cwd || snap.cwd }, error || 'unknown error');
      break;
    }
    case 'promptsChanged':
      if (confirm(`Prompt changed for "${name}". Restart now to apply? (Otherwise it applies on the next start.)`)) {
        restartOrFailRow(name);
      }
      break;
    case 'rename': {
      const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
      if (item) {
        const nameEl = item.querySelector('.session-name');
        if (nameEl) startRename(item, nameEl, name);
      }
      break;
    }
    case 'kill': // right-click "Delete Session…" — the real delete (confirm + worktree)
      deleteSessionRow(name);
      break;
    case 'retired': {
      // Main-side team-retire. disposition 'discard' (ephemeral seat): main already dropped
      // the record, so do NOT stash — onSessionExit removes the row like a delete. 'archive'
      // (or an older core omitting the field): this signal arrives BEFORE the exit, so stash
      // the row identity like archiveSessionRow (minus the API call) and onSessionExit rebuilds it.
      if (disposition === 'discard') break;
      const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
      if (!item) break;
      if (cause === 'asleep') {
        archivingSessions.set(name, { ...archivedRowEntry(name, item), asleepAt: Date.now(), wakeOn });
        break;
      }
      archivingSessions.set(name, { ...archivedRowEntry(name, item), ...(cause === 'idle' ? { archiveCause: 'idle' } : {}) });
      break;
    }
    case 'export':
      window.api.exportSessionMarkdown(name).then((res) => {
        if (!res.ok && res.error !== 'cancelled') {
          console.error('Export failed:', res.error);
        }
      });
      break;
    case 'exportTemplate': {
      promptText(`Export "${name}" as a template`, name).then((tn) => {
        if (!tn) return;
        tn = tn.trim();
        if (!/^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(tn)) {
          alert('Template name must be 1–64 chars: letters, digits, . _ -');
          return;
        }
        window.api.exportTemplate(name, tn).then((res) => {
          if (!res || !res.ok) {
            alert(`Export as template failed: ${res && res.error ? res.error : 'unknown error'}`);
            return;
          }
          const leftOut = res.leftOut || [];
          const note = leftOut.length ? ` Env keys left out (not allowed in a template): ${leftOut.join(', ')}.` : '';
          showToast(`Template "${tn}" saved.${note}`, { duration: leftOut.length ? 12000 : 5000 });
        });
      });
      break;
    }
  }
});

function startRename(item, nameEl, sessionName) {
  const current = nameEl.textContent;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'rename-input';
  input.value = current;
  nameEl.replaceWith(input);
  sidebarHold.hold('rename');
  input.focus();
  input.select();

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const typed = input.value.trim();
    const newNameEl = document.createElement('div');
    newNameEl.className = 'session-name';
    const wanted = commit && typed && typed !== sessionName && typed !== current ? typed : null;
    newNameEl.textContent = wanted || current;
    newNameEl.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startRename(item, newNameEl, sessionName);
    });
    input.replaceWith(newNameEl);
    sidebarHold.unhold('rename');
    if (!wanted) return;
    const snap = { ...rowSnapshot(sessionName, item), label: null };
    const { type: snapType, effort: snapEffort, posture: snapPosture, backend: snapBackend } = snap;
    window.api.renameSession(sessionName, wanted).then((res) => {
      if (!res || !res.ok) {
        if (res && res.kept) {
          const row = {
            name: res.name, type: res.type || snapType, cwd: res.cwd,
            error: res.error, team: res.team || null, backend: snapBackend,
            effort: snapEffort,
            posture: snapPosture,
          };
          if (res.name === sessionName && sessions.has(sessionName)) {
            newNameEl.textContent = current;
            movingFailed.set(sessionName, row);
          } else {
            removeSession(sessionName, { keepPersisted: true });
            addFailedSessionToSidebar(row);
            refreshSidebarView();
          }
        } else {
          newNameEl.textContent = current;
        }
        showToast(`Rename failed: ${(res && res.error) || 'unknown error'}`, { kind: 'error', duration: 10000, name: sessionName });
        return;
      }
      sidePane.renameSeat(sessionName, res.name);
      removeSession(sessionName, { keepPersisted: true });
      streamSeatNames.delete(sessionName);
      seatViewMemory.delete(sessionName);
      rebuildLiveRow(res.name, snap, { type: res.type, cwd: res.cwd, backend: res.backend, team: res.team, noWire: res.noWire });
      refreshSidebarView();
      switchSession(res.name);
      showToast(`${sessionName} renamed to ${res.name}, restarting`, { name: res.name });
    });
  };

  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { finish(true); }
    if (e.key === 'Escape') { finish(false); }
  });
}

function removeSessionFromSidebar(name) {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (el) el.remove();
  sessionList.querySelectorAll(`.session-child[data-parent="${CSS.escape(name)}"]`).forEach((c) => c.remove());
  // The parent is gone, so its feeds can never update again — this is what
  // bounds the drawer's retained history against a long-lived window.
  dropActivityFeeds(name);
  sidebarMeta.delete(name);
  closeSessionInfoIfShowing(name);
  if (typeof scheduleSidebarRelayout === 'function') scheduleSidebarRelayout();
}

function updateSidebarActive() {
  for (const el of sessionList.querySelectorAll('.session-item')) {
    el.classList.toggle('active', el.dataset.name === activeSession && !(assistantConsole && assistantConsole.isUp()));
  }
}


let sidebarView = { group: 'none', sort: 'recency', status: 'all', activity: 'all', search: '' };
const sidebarMeta = new Map();
const collapsedGroups = new Set(); // group keys the user collapsed

const sbSearch = document.getElementById('sidebar-search');
const sbGroup = document.getElementById('sidebar-group');
const sbSort = document.getElementById('sidebar-sort');
const sbStatus = document.getElementById('sidebar-status');
const sbActivity = document.getElementById('sidebar-activity');
const sbFilterBar = document.getElementById('sidebar-filterbar');
const sbFilterHeader = document.getElementById('sidebar-filter-header');
const sbFilterSummary = document.getElementById('sidebar-filter-summary');
let filterFolded = false;

function filterLabels() {
  const labels = {};
  for (const [control, el] of [['group', sbGroup], ['sort', sbSort], ['status', sbStatus], ['activity', sbActivity]]) {
    if (!el) continue;
    const byValue = {};
    for (const opt of el.options) byValue[opt.value] = opt.textContent;
    labels[control] = byValue;
  }
  return labels;
}

function renderFilterSummary() {
  if (!sbFilterSummary) return;
  sbFilterSummary.textContent = filterFolded ? filterSummary(sidebarView, filterLabels()) : '';
}

function applyFilterFolded(folded, persist) {
  filterFolded = !!folded;
  setFilterFolded(
    { bar: sbFilterBar, header: sbFilterHeader, summary: sbFilterSummary },
    filterFolded,
    { summary: filterSummary(sidebarView, filterLabels()), persist },
  );
}

if (sbFilterHeader) {
  sbFilterHeader.addEventListener('click', () => {
    applyFilterFolded(!filterFolded, (patch) => window.api.setSidebarView(patch));
  });
}

function projectLabel(cwd) {
  if (!cwd) return '(no directory)';
  const parts = cwd.split('/').filter(Boolean);
  if (parts.length <= 1) return cwd;
  return parts.slice(-2).join('/');
}

function stateOf(item) {
  if (item.dataset.attention) return 'needs attention';
  const a = item.dataset.activity;
  if (a === 'thinking' || a === 'working') return 'working';
  if (item.classList.contains('archived')) return 'archived';
  return 'idle';
}

function dateBucket(ts) {
  if (!ts) return 'Unknown';
  const days = (Date.now() - ts) / 86400000;
  if (days < 1) return 'Today';
  if (days < 2) return 'Yesterday';
  if (days < 7) return 'This week';
  if (days < 30) return 'This month';
  return 'Older';
}

const DATE_ORDER = ['Today', 'Yesterday', 'This week', 'This month', 'Older', 'Unknown'];
const STATE_ORDER = ['needs attention', 'working', 'idle', 'archived'];
const PR_ORDER = ['open', 'merged', 'closed', 'none', 'no PR / unknown'];

const TEAM_GROUP_PREFIX = '▸ ';

function groupFor(item) {
  const meta = sidebarMeta.get(item.dataset.name) || {};
  switch (sidebarView.group) {
    case 'project': {
      const team = item.dataset.team || meta.team;
      return team ? `${TEAM_GROUP_PREFIX}${team}` : projectLabel(item.dataset.cwd);
    }
    case 'state': return stateOf(item);
    case 'date': return dateBucket(meta.lastActivityTs || meta.createdAt);
    case 'pr': return meta.prState ? meta.prState : 'no PR / unknown';
    default: return null;
  }
}

function groupSortIndex(mode, key) {
  const order = mode === 'date' ? DATE_ORDER : mode === 'state' ? STATE_ORDER : mode === 'pr' ? PR_ORDER : null;
  if (!order) return 0;
  const i = order.indexOf(key);
  return i === -1 ? order.length : i;
}

function rowPasses(item) {
  const meta = sidebarMeta.get(item.dataset.name) || {};
  const archived = item.classList.contains('archived');
  if (!statusPasses(sidebarView.status, { archived, ephemeral: !!item.dataset.ephemeral, attention: !!item.dataset.attention })) return false;
  if (sidebarView.activity !== 'all' && !archived) {
    const ts = meta.lastActivityTs || meta.createdAt;
    const maxMs = Number(sidebarView.activity) * 86400000;
    if (!ts || (Date.now() - ts) > maxMs) return false;
  }
  const q = sidebarView.search.trim().toLowerCase();
  if (q) {
    const hay = `${item.dataset.name} ${item.dataset.cwd || ''} ${meta.branch || ''}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function rowSortValue(item) {
  const meta = sidebarMeta.get(item.dataset.name) || {};
  switch (sidebarView.sort) {
    case 'created': return meta.createdAt || 0;
    case 'alpha': return item.dataset.name.toLowerCase();
    default: return meta.lastActivityTs || meta.createdAt || 0; // recency
  }
}

function compareRows(a, b) {
  const va = rowSortValue(a), vb = rowSortValue(b);
  if (sidebarView.sort === 'alpha') return String(va).localeCompare(String(vb));
  return vb - va; // recency/created: newest first
}

function paintEmptyState() {
  const dormant = !!sessionList.querySelector('.session-item.archived, .session-item.exited, .session-item.failed');
  const [title, hint] = emptyState.querySelectorAll('p');
  title.textContent = dormant ? 'No session is open' : 'No sessions yet';
  hint.innerHTML = dormant
    ? 'Click a row in the sidebar to wake or resume it, or <strong>+</strong> to create one'
    : 'Click <strong>+</strong> to create one';
}

function refreshSidebarView() {
  sidebarHold.settle();
  paintEmptyState();
  const firstPeer = sessionList.querySelector('[data-peer-ui]');
  const rows = [...sessionList.querySelectorAll('.session-item')].filter(
    (el) => !el.dataset.peerUi && !el.classList.contains('peer-item') && !el.classList.contains('session-child'));
  sessionList.querySelectorAll('.session-group-header, .session-empty-note').forEach((el) => el.remove());

  const hiddenRowsByGroup = new Map();
  for (const el of rows) {
    applyPrBadge(el);
    pluginBar.applyRowBadges(el); // no-op while no plugin registers a rowBadge
    const pass = rowPasses(el);
    el.style.display = pass ? '' : 'none';
    sessionList.querySelectorAll(`.session-child[data-parent="${CSS.escape(el.dataset.name)}"]`)
      .forEach((c) => { c.style.display = pass ? '' : 'none'; });
    if (!pass && sidebarView.group !== 'none') {
      const key = groupFor(el) || '(other)';
      if (!hiddenRowsByGroup.has(key)) hiddenRowsByGroup.set(key, []);
      hiddenRowsByGroup.get(key).push({
        name: el.dataset.name, ephemeral: !!el.dataset.ephemeral, archived: el.classList.contains('archived'),
        attention: !!el.dataset.attention, activity: el.dataset.activity || '', passes: false,
      });
    }
  }
  const visible = rows.filter((el) => el.style.display !== 'none');
  const hiddenBusyByGroup = new Map();
  for (const [key, list] of hiddenRowsByGroup) {
    const names = hiddenBusy(list, { status: sidebarView.status });
    if (names.length) hiddenBusyByGroup.set(key, names);
  }

  const childrenOf = (name) =>
    [...sessionList.querySelectorAll(`.session-child[data-parent="${CSS.escape(name)}"]`)];

  const place = (el, anchor) => {
    const ref = anchor || firstPeer || null;
    if (ref) sessionList.insertBefore(el, ref); else sessionList.appendChild(el);
    for (const c of childrenOf(el.dataset.name)) {
      if (ref) sessionList.insertBefore(c, ref); else sessionList.appendChild(c);
    }
  };

  if (!visible.length && !hiddenBusyByGroup.size) {
    const note = document.createElement('div');
    note.className = 'session-empty-note';
    note.textContent = rows.length ? 'No sessions match the current filter.' : 'No sessions yet.';
    if (firstPeer) sessionList.insertBefore(note, firstPeer); else sessionList.appendChild(note);
    return;
  }

  if (sidebarView.group === 'none') {
    for (const el of visible.sort(compareRows)) place(el, firstPeer);
    return;
  }

  const groups = new Map(); // key -> rows[]
  for (const el of visible) {
    const key = groupFor(el) || '(other)';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(el);
  }
  for (const key of hiddenBusyByGroup.keys()) if (!groups.has(key)) groups.set(key, []);
  const keys = [...groups.keys()].sort((a, b) => {
    const ia = groupSortIndex(sidebarView.group, a), ib = groupSortIndex(sidebarView.group, b);
    if (ia !== ib) return ia - ib;
    return String(a).localeCompare(String(b));
  });
  for (const key of keys) {
    const header = makeGroupHeader(key, groups.get(key).length, hiddenBusyByGroup.get(key) || []);
    if (firstPeer) sessionList.insertBefore(header, firstPeer); else sessionList.appendChild(header);
    const collapsed = collapsedGroups.has(key);
    for (const el of groups.get(key).sort(compareRows)) {
      place(el, firstPeer);
      if (collapsed) {
        el.style.display = 'none';
        childrenOf(el.dataset.name).forEach((c) => { c.style.display = 'none'; });
      }
    }
  }
}

function applyFixChip(item, fixFor) {
  const host = typeof fixFor === 'string' ? fixFor.trim() : '';
  if (!host) return;
  const badges = item.querySelector('.session-badges');
  if (!badges) return;
  item.dataset.fixFor = host;
  const chip = document.createElement('span');
  chip.className = 'session-fix';
  chip.textContent = 'fix';
  chip.title = `ad-hoc fix session for ${host} — it runs ssh against that box`;
  badges.appendChild(chip);
}

function applyCloneChip(item, clone) {
  const parent = typeof clone === 'string' ? clone.trim() : '';
  if (!item || !parent) return;
  const badges = item.querySelector('.session-badges');
  if (!badges || badges.querySelector('.session-clone')) return;
  item.dataset.clone = parent;
  item.querySelector('.session-close')?.remove();
  const chip = document.createElement('span');
  chip.className = 'session-clone';
  chip.textContent = 'clone';
  chip.title = `scratch clone of ${parent} — muted: it reports only to its parent`;
  badges.appendChild(chip);
}

function applyPrBadge(item) {
  const badges = item.querySelector('.session-badges');
  if (!badges) return;
  const meta = sidebarMeta.get(item.dataset.name) || {};
  let chip = badges.querySelector('.session-pr');
  const state = meta.prState;
  if (!state || state === 'none') { if (chip) chip.remove(); return; }
  if (!chip) {
    chip = document.createElement('span');
    chip.className = 'session-pr';
    badges.appendChild(chip);
  }
  chip.classList.remove('open', 'merged', 'closed');
  if (state === 'open' || state === 'merged' || state === 'closed') chip.classList.add(state);
  chip.textContent = meta.prNumber ? `#${meta.prNumber}` : state;
  chip.setAttribute('data-tip', `PR ${state}${meta.branch ? ` · ${meta.branch}` : ''}`);
}

function scheduleSidebarRelayout() {
  sidebarHold.schedule();
}

function paintSidebarRows() {
  paintEmptyState();
  const rows = [...sessionList.querySelectorAll('.session-item')].filter(
    (el) => !el.dataset.peerUi && !el.classList.contains('peer-item') && !el.classList.contains('session-child'));
  for (const el of rows) {
    applyPrBadge(el);
    pluginBar.applyRowBadges(el);
  }
  const reveal = rowsToReveal(rows, {
    hidden: (el) => el.style.display === 'none',
    passes: rowPasses,
    collapsed: (el) => sidebarView.group !== 'none' && collapsedGroups.has(groupFor(el) || '(other)'),
  });
  for (const el of reveal) {
    const children = [...sessionList.querySelectorAll(`.session-child[data-parent="${CSS.escape(el.dataset.name)}"]`)];
    insertLocalSessionRow(el);
    el.style.display = '';
    for (const c of children) { insertLocalSessionRow(c); c.style.display = ''; }
  }
}

let statusBarRelayoutTimer = null;
function scheduleStatusBarRelayout() {
  if (statusBarRelayoutTimer) return;
  statusBarRelayoutTimer = setTimeout(() => { statusBarRelayoutTimer = null; renderProxyBar(); }, 250);
}

function makeGroupHeader(key, count, hiddenBusyNames = []) {
  const h = document.createElement('div');
  h.className = 'session-group-header';
  if (collapsedGroups.has(key)) h.classList.add('collapsed');
  h.dataset.groupKey = key;
  const caret = document.createElement('span');
  caret.className = 'session-group-caret';
  caret.textContent = '▾';
  const title = document.createElement('span');
  title.className = 'session-group-title';
  title.textContent = key;
  const cnt = document.createElement('span');
  cnt.className = 'session-group-count';
  cnt.textContent = String(count);
  h.append(caret, title, cnt);
  if (hiddenBusyNames.length) {
    const n = hiddenBusyNames.length;
    const busy = document.createElement('span');
    busy.className = 'session-group-hidden-busy';
    busy.textContent = String(n);
    busy.title = `${n} hidden seat${n === 1 ? '' : 's'} working: ${hiddenBusyNames.join(', ')} (click to show: filter Active)`;
    busy.addEventListener('click', (e) => {
      e.stopPropagation();
      if (sbStatus) sbStatus.value = 'active';
      sidebarView.status = 'active';
      onViewControlChange();
    });
    h.appendChild(busy);
  }
  h.addEventListener('click', () => {
    if (collapsedGroups.has(key)) collapsedGroups.delete(key); else collapsedGroups.add(key);
    refreshSidebarView();
  });
  if (key.startsWith(TEAM_GROUP_PREFIX)) {
    h.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openTeamRolesPopover(key.slice(TEAM_GROUP_PREFIX.length), h);
    });
  }
  return h;
}

let metaRefreshInFlight = false;
let metaRefreshQueued = null;
async function refreshSidebarMeta({ includePr = true } = {}) {
  if (metaRefreshInFlight) { metaRefreshQueued = { includePr }; return; }
  metaRefreshInFlight = true;
  try {
    const res = await window.api.sidebarMeta({ includePr });
    if (res && res.ok && res.meta) {
      for (const [name, m] of Object.entries(res.meta)) {
        sidebarMeta.set(name, mergeMeta(sidebarMeta.get(name), m));
      }
    }
  } catch {} finally {
    const next = metaRefreshQueued;
    metaRefreshInFlight = false; metaRefreshQueued = null;
    if (next) refreshSidebarMeta(next);
  }
  try {
    const live = await window.api.listSessions();
    if (Array.isArray(live)) refreshSeatsMcp(live.map((s) => s.name));
    if (Array.isArray(live)) for (const s of live) { applyAccountChip(s.name, s.account || null); markSeatVoice(s.name, s.voice); markSeatEffort(s.name, s.effort); markSeatPosture(s.name, s.posture); applyTicketBadge(s.name, s.ticket || null, s.ticketStep || null); const row = sessionList.querySelector(`[data-name="${CSS.escape(s.name)}"]`); if (row && s.ephemeral === true) row.dataset.ephemeral = '1'; else if (row && s.ephemeral === false) delete row.dataset.ephemeral; if (s.clone) applyCloneChip(row, s.clone); }
  } catch {}
  scheduleSidebarRelayout();
  // Which footer buttons show is answered off sidebarMeta, which does not exist
  // yet when loadPluginRenderers paints them — without a repaint here the boot
  // state SHOWS a button for a seat that lacks the plugin, and on a single-seat
  // workspace no switch ever comes to correct it.
  pluginBar.renderFooterButtons();
}

function onViewControlChange() {
  sidebarView = {
    group: sbGroup.value, sort: sbSort.value,
    status: sbStatus ? sbStatus.value : sidebarView.status,
    activity: sbActivity.value,
    search: sbSearch.value,
  };
  window.api.setSidebarView(sidebarView);
  renderFilterSummary();
  refreshSidebarView();
}
if (sbGroup) sbGroup.addEventListener('change', onViewControlChange);
if (sbSort) sbSort.addEventListener('change', onViewControlChange);
if (sbStatus) sbStatus.addEventListener('change', () => { onViewControlChange(); refreshSidebarMeta(); });
if (sbActivity) sbActivity.addEventListener('change', onViewControlChange);
if (sbSearch) sbSearch.addEventListener('input', onViewControlChange);

async function initSidebarView() {
  try {
    const res = await window.api.getSidebarView();
    if (res && res.ok && res.view) {
      const v = { ...res.view };
      // One-time migration: normalize a persisted 'active' status to 'all'.
      if (!v.statusMigrated) {
        if (v.status === 'active') v.status = 'all';
        window.api.setSidebarView({ status: v.status, statusMigrated: true });
      }
      delete v.statusMigrated; // marker stays in the store, not in live view state
      sidebarView = { ...sidebarView, ...v };
    } else if (res && res.ok && !res.view) {
      window.api.setSidebarView({ statusMigrated: true });
    }
  } catch {}
  if (sbGroup) sbGroup.value = sidebarView.group;
  if (sbSort) sbSort.value = sidebarView.sort;
  if (sbStatus) sbStatus.value = sidebarView.status;
  if (sbActivity) sbActivity.value = sidebarView.activity;
  if (sbSearch) sbSearch.value = sidebarView.search || '';
  applyFilterFolded(sidebarView.filterFolded === true, null);
  await refreshSidebarMeta();
  setInterval(() => refreshSidebarMeta({ includePr: false }), 30000);
}

function webAttentionCount() {
  return sessionList.querySelectorAll('.session-item[data-attention]').length;
}

function updateWindowTitle() {
  const n = sessions.size;
  const base = n === 0 ? 'Clodex'
    : n === 1 ? 'Clodex (1 session)'
    : `Clodex (${n} sessions)`;
  document.title = window.__CLODEX_WEB__ ? badgeTitle(base, webAttentionCount()) : base;
}


// Pull a filesystem path out of an OSC 8 URI. Returns null for anything that
// isn't file://, so http links keep flowing to the browser.
function filePathFromUri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return null;
  try { return decodeURIComponent(new URL(uri).pathname) || null; } catch { return null; }
}

const SEAT_DRAFT_DEBOUNCE_MS = 300;

const COMPOSER_PLACEHOLDER = 'Message — Enter sends, Shift+Enter for a new line';
const COMPOSER_RUNNING_PLACEHOLDER = 'Message — Enter sends, Esc interrupts the turn';

function attachComposer(composer, { onSend, onSlash = null, onEscape, onEmptySpace = null, onAttach = null }) {
  composer.className = 'seat-composer';
  composer.rows = 1;
  composer.placeholder = COMPOSER_PLACEHOLDER;
  const fit = () => {
    composer.style.height = 'auto';
    const px = composerHeightFor({ scrollHeight: composer.scrollHeight, offsetHeight: composer.offsetHeight, clientHeight: composer.clientHeight });
    composer.style.height = px == null ? '' : `${px}px`;
  };
  const onKeydown = (e) => {
    if (onSlash && !e.isComposing && onSlash(e)) return;
    if (e.key === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
      e.preventDefault();
      onEscape();
      return;
    }
    if (onAttach && !e.isComposing && isAttachKey(e)) {
      e.preventDefault();
      onAttach();
      return;
    }
    const edit = !e.isComposing && composerReadlineEdit({
      key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey,
      value: composer.value, selectionStart: composer.selectionStart, selectionEnd: composer.selectionEnd,
    });
    if (edit) {
      e.preventDefault();
      composer.value = edit.value;
      composer.setSelectionRange(edit.cursor, edit.cursor);
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (onEmptySpace && e.key === ' ' && !e.repeat && !e.isComposing && !composer.value && onEmptySpace()) {
      e.preventDefault();
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    onSend(composer.value);
  };
  composer.addEventListener('keydown', onKeydown);
  composer.addEventListener('input', fit);
  return {
    fit,
    dispose() {
      composer.removeEventListener('keydown', onKeydown);
      composer.removeEventListener('input', fit);
    },
  };
}

function createStreamSeatPane(name, wrapperEl, seat) {
  wrapperEl.classList.add('stream-seat');
  const paneEl = document.createElement('div');
  paneEl.className = 'transcript-pane transcript-pane-full';
  wrapperEl.appendChild(paneEl);
  const modeToggle = modeBar(document, paneEl, seat.lastView, (next) => applySeatView(seat, next), { onHelp: openAtAGlance });
  const composer = document.createElement('textarea');
  const composerKit = attachComposer(composer, {
    onSend: () => sendComposer(),
    onSlash: (e) => onSlashKey(e),
    onEscape: () => { Promise.resolve(window.api.seatInterrupt(name)).catch(() => {}); },
    onEmptySpace: () => {
      if (!seatVoiceMode(name, 'tap')) return false;
      seatVoiceRecord(name, voiceRecordingSeat === name ? 'stop' : 'start');
      return true;
    },
    onAttach: () => streamPicker.open(),
  });
  const attachEl = document.createElement('div');
  attachEl.className = 'seat-attachments';
  attachEl.hidden = true;
  const outboxEl = document.createElement('div');
  outboxEl.className = 'seat-outbox';
  outboxEl.hidden = true;
  wrapperEl.appendChild(outboxEl);
  const permEl = document.createElement('div');
  permEl.className = 'seat-permissions';
  permEl.hidden = true;
  wrapperEl.appendChild(permEl);
  wrapperEl.appendChild(attachEl);
  const slashEl = document.createElement('div');
  slashEl.className = 'seat-slash-menu';
  slashEl.hidden = true;
  wrapperEl.appendChild(slashEl);
  wrapperEl.appendChild(composer);
  const streamPicker = attachPicker({ doc: document, parent: wrapperEl, onFiles: (files) => attachStreamFiles(files) });
  composer.classList.add('seat-composer-attach');
  wrapperEl.appendChild(attachButton(document, () => streamPicker.open()));
  const fitComposer = composerKit.fit;
  const SEAT_PERMISSION_INPUT_MAX = 600;
  let permKey = '';
  const renderPermissions = (items) => {
    permEl.replaceChildren();
    permEl.hidden = items.length === 0;
    for (const item of items) {
      const card = document.createElement('div');
      card.className = 'seat-permission';
      const head = document.createElement('div');
      head.className = 'seat-permission-head';
      const title = document.createElement('strong');
      title.textContent = String(item.displayName || item.toolName || '');
      head.appendChild(title);
      if (item.description) {
        const desc = document.createElement('span');
        desc.className = 'seat-permission-desc';
        desc.textContent = String(item.description);
        head.appendChild(desc);
      }
      card.appendChild(head);
      let previewText = item.preview == null ? null : String(item.preview);
      if (previewText == null && item.input != null) {
        const json = JSON.stringify(item.input, null, 2) || '';
        previewText = json.length > SEAT_PERMISSION_INPUT_MAX ? `${json.slice(0, SEAT_PERMISSION_INPUT_MAX)}…` : json;
      }
      if (previewText) {
        const pre = document.createElement('pre');
        pre.className = 'seat-permission-preview';
        pre.textContent = previewText;
        card.appendChild(pre);
      }
      const errEl = document.createElement('div');
      errEl.className = 'seat-permission-error';
      errEl.hidden = true;
      const row = document.createElement('div');
      row.className = 'seat-permission-choices';
      const buttons = [];
      for (const choice of Array.isArray(item.choices) ? item.choices : []) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'seat-permission-choice';
        btn.dataset.kind = String(choice.kind || '');
        btn.textContent = String(choice.label || choice.id || '');
        btn.addEventListener('click', () => {
          for (const b of buttons) b.disabled = true;
          errEl.hidden = true;
          const fail = (msg) => {
            for (const b of buttons) b.disabled = false;
            errEl.textContent = msg;
            errEl.hidden = false;
          };
          Promise.resolve(window.api.seatPermission(name, item.id, choice.id)).then((res) => {
            if (res && res.ok === false) fail(res.error || 'unknown error');
          }).catch((err) => fail(err && err.message ? err.message : String(err)));
        });
        buttons.push(btn);
        row.appendChild(btn);
      }
      card.appendChild(row);
      card.appendChild(errEl);
      permEl.appendChild(card);
    }
  };
  const renderOutbox = (items) => {
    outboxEl.replaceChildren();
    outboxEl.hidden = items.length === 0;
    for (const item of items) {
      const row = outboxRowOf(item);
      const el = document.createElement('div');
      el.className = `seat-outbox-row seat-outbox-${row.origin}`;
      if (row.badge) {
        const badge = document.createElement('span');
        badge.className = 'seat-outbox-badge';
        badge.textContent = row.badge.glyph ? `${row.badge.glyph} ${row.badge.label}` : row.badge.label;
        el.appendChild(badge);
      }
      const body = document.createElement('span');
      body.className = 'seat-outbox-text';
      const tags = [];
      if (row.images) tags.push(`${row.images} image${row.images === 1 ? '' : 's'}`);
      if (row.files) tags.push(`${row.files} file${row.files === 1 ? '' : 's'}`);
      body.textContent = tags.length ? `${row.text} [${tags.join(', ')}]` : row.text;
      el.appendChild(body);
      const state = document.createElement('span');
      state.className = 'seat-outbox-state';
      state.textContent = 'queued';
      el.appendChild(state);
      outboxEl.appendChild(el);
    }
  };
  let pending = [];
  let pendingFiles = [];
  let voiceFired = false;
  const markVoiceSent = () => {
    voiceFired = true;
    window.api.markVoiceOrigin(name);
  };
  const renderAttachments = () => {
    attachEl.replaceChildren();
    attachEl.hidden = pending.length === 0 && pendingFiles.length === 0;
    pending.forEach((img, i) => {
      const thumb = document.createElement('div');
      thumb.className = 'seat-attachment';
      const pic = document.createElement('img');
      pic.src = `data:${img.mediaType};base64,${img.data}`;
      pic.alt = '';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'seat-attachment-remove';
      rm.textContent = '×';
      rm.title = 'Remove image';
      rm.addEventListener('click', () => {
        pending = pending.filter((_, j) => j !== i);
        renderAttachments();
      });
      thumb.append(pic, rm);
      attachEl.appendChild(thumb);
    });
    for (const it of pendingFiles) {
      const tile = fileTile(document, it);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'seat-attachment-remove';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        pendingFiles = pendingFiles.filter((t) => t !== it);
        renderAttachments();
      });
      tile.append(rm);
      attachEl.appendChild(tile);
    }
  };
  let reading = 0;
  let readingFiles = 0;
  const streamFileSink = {
    upload: (files) => window.api.seatFileUpload(name, files),
    toast: (m) => showToast(m, { kind: 'error', name }),
    nextFile: () => 0,
    append: (added) => {
      if (disposed) return;
      pendingFiles = pendingFiles.concat(added);
      renderAttachments();
    },
    attached: (done) => {
      for (const d of done) {
        const tile = pendingFiles.find((t) => t.file === d.file);
        if (!tile) continue;
        tile.path = d.path;
        tile.pending = false;
      }
      renderAttachments();
    },
    drop: (items) => {
      pendingFiles = pendingFiles.filter((t) => !items.some((d) => d.file === t.file));
      renderAttachments();
    },
  };
  const attachStreamFiles = (picked) => {
    const { images, files, rejected } = splitAttachable(picked);
    const imgRoom = Math.max(0, SEAT_IMAGE_MAX - pending.length - reading);
    const fileRoom = Math.max(0, SEAT_FILE_MAX - pendingFiles.length - readingFiles);
    const taken = images.slice(0, imgRoom);
    const takenFiles = files.slice(0, fileRoom);
    for (const file of images.slice(imgRoom)) rejected.push({ file, reason: 'images' });
    for (const file of files.slice(fileRoom)) rejected.push({ file, reason: 'files' });
    for (const notice of rejectedNotice(rejected)) showToast(notice, { kind: 'error', name });
    if (takenFiles.length) {
      readingFiles += takenFiles.length;
      Promise.all(takenFiles.map((f) => readAttachFile(f, FileReader))).then((read) => {
        readingFiles -= takenFiles.length;
        return attachFiles({ ...streamFileSink, files: read.filter(Boolean) });
      });
    }
    for (const file of taken) {
      reading += 1;
      readImageFile(file, FileReader).then((img) => {
        reading -= 1;
        if (!img || disposed) return;
        pending = [...pending, img];
        renderAttachments();
      });
    }
  };
  composer.addEventListener('paste', (e) => {
    const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
    if (pasteStripped(items, Boolean(window.__CLODEX_WEB__ || !window.require))) {
      showToast(STRIPPED_PASTE_NOTICE, { kind: 'error', name });
      return;
    }
    const files = items.filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    attachStreamFiles(files);
  });
  let rev = -1;
  let pulling = false;
  let disposed = false;
  let follow = true;
  const onScroll = () => { follow = paneEl.scrollTop + paneEl.clientHeight >= paneEl.scrollHeight - 4; };
  paneEl.addEventListener('scroll', onScroll);
  const rowsCtx = {
    seatName: name,
    resolveFile: (p) => window.api.fileResolve(name, p, null),
    peekFile: (p) => popoverApi(name).peek(p),
    openFilePeek: (...args) => openFilePeek(...args),
    openExternal: (url) => window.api.openExternal(url),
    toast: showToast,
    echoPalette: currentEchoPalette,
    showThinking: () => showThinkingEnabled,
    lead: modeToggle.bar,
    mode: seat.lastView,
  };
  const pull = (force = false) => {
    if (pulling || disposed) return;
    if (!force && !wrapperEl.classList.contains('visible')) return;
    transcriptRowsFor(document, paneEl, rowsCtx).repaint();
    pulling = true;
    Promise.resolve(window.api.transcriptPull(name, rev)).then((res) => {
      pulling = false;
      if (disposed || !res || res.rev === rev) return;
      if (!res.ok && !Array.isArray(res.outbox)) return;
      rev = res.rev;
      renderOutbox(Array.isArray(res.outbox) ? res.outbox : []);
      const nextPermKey = Array.isArray(res.permissions) ? res.permissions.map((i) => i.id).join('\n') : permKey;
      if (nextPermKey !== permKey) { permKey = nextPermKey; renderPermissions(res.permissions); }
      if (!res.ok) return;
      renderTranscript(document, paneEl, res.records, rowsCtx, res.source);
      if (follow) paneEl.scrollTop = paneEl.scrollHeight;
    }).catch(() => { pulling = false; });
  };
  const onChanged = (n) => { if (n === name) pull(true); };
  transcriptChangedSubs.add(onChanged);
  const timer = setInterval(pull, TRANSCRIPT_PULL_MS);
  pull(true);
  let draftTimer = null;
  const onComposerInput = () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      draftTimer = null;
      if (!disposed) window.api.seatDraft(name, composer.value);
    }, SEAT_DRAFT_DEBOUNCE_MS);
  };
  composer.addEventListener('input', onComposerInput);
  const sendComposer = () => {
    const text = composer.value;
    const images = pending;
    const files = pendingFiles;
    const paths = files.map((t) => t.path).filter(Boolean);
    const voiced = voiceFired;
    voiceFired = false;
    if (!text.trim() && !images.length && !paths.length) return;
    clearTimeout(draftTimer);
    draftTimer = null;
    composer.value = '';
    fitComposer();
    triggerSubmit.resetSpan();
    pending = [];
    pendingFiles = [];
    renderAttachments();
    follow = true;
    const restore = () => {
      if (voiced) window.api.unmarkVoiceOrigin(name);
      if (!composer.value) composer.value = text;
      fitComposer();
      if (!pending.length && images.length) pending = images;
      if (!pendingFiles.length && files.length) pendingFiles = files.filter((t) => t.path);
      renderAttachments();
    };
    const body = [text, ...paths.map((p) => `File: ${p}`)].filter((s) => s.trim()).join('\n');
    if (webSpeech) webSpeech.cancel();
    Promise.resolve(window.api.seatSend(name, body, images)).then((res) => {
      if (res && res.ok === false) {
        showToast(`Send failed: ${res.error || 'unknown error'}`, { kind: 'error', name });
        restore();
        return;
      }
      pull(true);
    }).catch((err) => {
      showToast(`Send failed: ${err && err.message ? err.message : err}`, { kind: 'error', name });
      restore();
    });
  };
  let slashList = null;
  let slashStale = true;
  let slashFetching = false;
  let slashItems = [];
  let slashIndex = 0;
  let slashRange = null;
  const closeSlash = () => {
    slashRange = null;
    slashItems = [];
    slashIndex = 0;
    slashEl.hidden = true;
    slashEl.replaceChildren();
  };
  const renderSlash = () => {
    slashEl.replaceChildren();
    slashItems.forEach((item, i) => {
      const row = document.createElement('div');
      row.className = i === slashIndex ? 'seat-slash-item active' : 'seat-slash-item';
      const label = document.createElement('span');
      label.className = 'seat-slash-name';
      label.textContent = String(item.name || '');
      row.appendChild(label);
      if (item.description) {
        const desc = document.createElement('span');
        desc.className = 'seat-slash-desc';
        desc.textContent = String(item.description);
        row.appendChild(desc);
      }
      row.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        slashIndex = i;
        pickSlash(true);
      });
      slashEl.appendChild(row);
    });
    slashEl.hidden = slashItems.length === 0;
    const active = slashEl.children[slashIndex];
    if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' });
  };
  const fetchSlash = () => {
    if (slashFetching) return;
    slashFetching = true;
    Promise.resolve(window.api.seatCommands(name)).then((res) => {
      slashFetching = false;
      if (disposed || !res || res.ok === false || !Array.isArray(res.commands)) return;
      slashList = res.commands;
      slashStale = res.commands.every((c) => c && c.kind === 'control');
      if (slashRange) updateSlash(false);
    }).catch(() => { slashFetching = false; });
  };
  const updateSlash = (resetIndex = true) => {
    const q = slashQuery(composer.value, composer.selectionStart);
    if (!q) {
      closeSlash();
      return;
    }
    if (!slashRange && (!slashList || slashStale)) fetchSlash();
    slashRange = q;
    if (!slashList) return;
    slashItems = filterCommands(slashList, q.query);
    if (resetIndex || slashIndex >= slashItems.length) slashIndex = 0;
    renderSlash();
  };
  const pickSlash = (run) => {
    const item = slashItems[slashIndex];
    const range = slashRange;
    closeSlash();
    if (!item || !range) return;
    const value = composer.value;
    if (item.kind === 'control' && run) {
      const cut = value.slice(range.start, range.end);
      composer.value = value.slice(0, range.start) + value.slice(range.end);
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      const restore = () => {
        if (composer.value !== value.slice(0, range.start) + value.slice(range.end)) return;
        composer.value = value.slice(0, range.start) + cut + value.slice(range.end);
        composer.dispatchEvent(new Event('input', { bubbles: true }));
      };
      Promise.resolve(window.api.seatControl(name, String(item.name).replace(/^\//, ''))).then((res) => {
        if (res && res.ok === false) { restore(); showToast(`${item.name} failed: ${res.error || 'unknown error'}`, { kind: 'error', name }); }
        else pull(true);
      }).catch((err) => {
        restore();
        showToast(`${item.name} failed: ${err && err.message ? err.message : err}`, { kind: 'error', name });
      });
      return;
    }
    const whole = !value.slice(0, range.start).trim() && !value.slice(range.end).trim();
    if (run && whole) {
      composer.value = item.name;
      sendComposer();
      return;
    }
    const insert = item.kind === 'control' ? item.name : `${item.name} `;
    const tail = value.slice(range.end).replace(/^ /, '');
    composer.value = value.slice(0, range.start) + insert + tail;
    const cursor = range.start + insert.length;
    composer.setSelectionRange(cursor, cursor);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  };
  composer.addEventListener('input', () => updateSlash());
  composer.addEventListener('blur', closeSlash);
  const onSlashKey = (e) => {
    const slashKey = slashMenuKey({
      key: e.key, open: !slashEl.hidden, index: slashIndex, count: slashItems.length,
      shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey,
    });
    if (!slashKey) return false;
    e.preventDefault();
    if (slashKey.close) closeSlash();
    else if (slashKey.pick) pickSlash(e.key === 'Enter');
    else {
      slashIndex = slashKey.index;
      renderSlash();
    }
    return true;
  };
  let voiceRecordingOn = false;
  let turnRunning = false;
  const applyPlaceholder = () => {
    composer.placeholder = voiceRecordingOn
      ? 'Recording — your words appear here; Enter sends'
      : turnRunning
        ? COMPOSER_RUNNING_PLACEHOLDER
        : COMPOSER_PLACEHOLDER;
  };
  const triggerSubmit = attachTriggerSubmit(composer, {
    getConfig: () => voiceSubmitConfig,
    markOrigin: markVoiceSent,
    send: sendComposer,
    hasImages: () => pending.length > 0 || pendingFiles.length > 0,
    onVoiceFire: () => seatVoiceFired(name),
    holdsFire: () => voiceRecordingOn && seatVoiceMode(name, 'tap'),
    onVoiceStop: () => seatVoiceRecord(name, 'stop'),
    quietMs: VOICE_QUIET_MS,
    releaseMs: VOICE_RELEASE_MS,
    trace: (line) => voiceTrace(name, line),
  });
  fitComposer();
  let dropDraft = null;
  if (webDrafts) {
    const typed = webDrafts.take(`stream:${name}`);
    if (typed) {
      composer.value = typed;
      fitComposer();
      onComposerInput();
    }
    dropDraft = webDrafts.register(`stream:${name}`, () => composer.value);
  }
  return {
    attachPickedFiles: attachStreamFiles,
    focus: () => { composer.focus(); fitComposer(); },
    refresh: () => pull(true),
    voiceDraft(text) { triggerSubmit.draft(text); fitComposer(); },
    voiceStart() { triggerSubmit.resetSpan(); },
    voiceReleased() { triggerSubmit.released(); fitComposer(); },
    setRecording(on) {
      voiceRecordingOn = !!on;
      composer.classList.toggle('voice-recording', !!on);
      applyPlaceholder();
    },
    setMode(next) {
      modeToggle.setMode(next);
      transcriptRowsFor(document, paneEl, rowsCtx).setMode(next);
      transcriptRowsFor(document, paneEl, rowsCtx).repaint();
    },
    setTurnRunning(activity, since) {
      turnRunning = activity === 'thinking' || activity === 'attention';
      applyPlaceholder();
      transcriptRowsFor(document, paneEl, rowsCtx).setWorking({ state: activity, since });
      if (follow) paneEl.scrollTop = paneEl.scrollHeight;
    },
    dispose() {
      disposed = true;
      transcriptRowsFor(document, paneEl, rowsCtx).setWorking(null);
      triggerSubmit.dispose();
      clearInterval(timer);
      clearTimeout(draftTimer);
      composer.removeEventListener('input', onComposerInput);
      if (dropDraft) dropDraft();
      composerKit.dispose();
      transcriptChangedSubs.delete(onChanged);
      paneEl.removeEventListener('scroll', onScroll);
      permEl.replaceChildren();
    },
  };
}

function createTerminal(name, peer = null) {
  if (!peer && streamSeatNames.has(name)) {
    const wrapperEl = document.createElement('div');
    wrapperEl.className = 'terminal-wrapper';
    wrapperEl.dataset.name = name;
    terminalContainer.appendChild(wrapperEl);
    const seat = createSeatView(initialViewFor(name));
    seat.onView = (v) => seatViewMemory.set(name, v);
    const stream = createStreamSeatPane(name, wrapperEl, seat);
    const row = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
    if (row && (row.dataset.attention || row.dataset.activity)) stream.setTurnRunning(seatActivity(row), Number(row.dataset.thinkingSince) || null);
    sessions.set(name, Object.assign(seat, { terminal: null, fitAddon: null, searchAddon: null, wrapperEl, peer: null, stream, liveSplit: null, attachPickedFiles: stream.attachPickedFiles }));
    updateWindowTitle();
    return { terminal: null, fitAddon: null, searchAddon: null, wrapperEl, echoRewrite: (chunk) => chunk };
  }
  const terminal = new Terminal({
    fontSize: 13,
    fontFamily: "'SF Mono', 'Menlo', 'Monaco', 'Courier New', monospace",
    theme: currentXtermTheme(),
    minimumContrastRatio: 4.5,
    cursorBlink: true,
    allowProposedApi: true,
    // OSC 8 hyperlinks, when a CLI emits them: the URI carries an ALREADY
    // ABSOLUTE path even where the display text is shortened, so it needs no
    // resolution and is strictly better than the text scan below. Kept as the
    // preferred route even though the Claude CLI is not currently observed to
    // reach it — a CLI that does emit them gets exact paths for free.
    linkHandler: {
      activate: (event, text) => {
        const p = filePathFromUri(text);
        if (!p) return;
        openFilePeek(name, p, 'file');
      },
    },
  });

  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);

  // Make http/https URLs in terminal output clickable → system browser (Task
  // 16 / GH#6). Custom handler (not the addon's default window.open, which this
  // nodeIntegration renderer must never expose) gated by the shared scheme
  // filter; the addon still underlines/hovers only what it recognizes as a URL.
  const webLinksAddon = new WebLinksAddon((event, uri) => {
    if (isExternallyOpenable(uri)) window.api.openExternal(uri);
  });
  terminal.loadAddon(webLinksAddon);

  // Click a `path:line` in the terminal → peek that file at that line, plus the
  // line numbers in an edit tool's gutter, which name a line but not a file (the
  // file is in the `Update(...)` header above — gutter-scan.js walks up to it).
  // The CLI is never told about the click: xterm owns the rendered buffer here,
  // so the hit-test and the text are entirely local.
  //
  // Text-shaped, NOT OSC 8 — the CLI's hyperlinks do not survive to us, so a
  // scan of the buffer line is what there is. It is therefore SPECULATIVE: a
  // token that looks like a path underlines whether or not it names a file, and
  // the resolve on activate is what decides. Statting during provideLinks would
  // mean sync fs on every hover of every line.
  //
  // xterm ranges are 1-BASED and INCLUSIVE at both ends; scanPaths returns
  // 0-based half-open offsets. Both conversions below are that difference.
  // A row xterm WRAPPED is a continuation of the row above it, not a line of its
  // own — walking rows naively would read the tail of a wrapped edit as a fresh
  // line and find gutter numbers mid-sentence.
  const rowText = (row) => {
    const l = terminal.buffer.active.getLine(row);
    return l ? l.translateToString(true) : null;
  };
  const isWrapped = (row) => {
    const l = terminal.buffer.active.getLine(row);
    return !!(l && l.isWrapped);
  };

  terminal.registerLinkProvider({
    provideLinks: (y, cb) => {
      const line = terminal.buffer.active.getLine(y - 1);
      if (!line) return cb(undefined);
      const raw = line.translateToString(true);
      const hits = scanPaths(raw);

      // A gutter number, linked to the file its tool-call header names. Only on
      // an unwrapped row: a continuation row's leading digits are content.
      // Appended to the path hits rather than replacing them — a gutter row can
      // also CONTAIN a path, and both should stay clickable.
      const g = !line.isWrapped ? matchGutterRow(raw) : null;
      if (g) {
        const above = [];
        for (let r = y - 2; r >= 0 && above.length < GUTTER_HEADER_SCAN; r -= 1) {
          if (isWrapped(r)) continue; // a wrapped tail belongs to the row above it
          const t = rowText(r);
          if (t == null) break;
          above.push(t);
        }
        const owner = findGutterFile(above);
        if (owner) {
          hits.push({
            start: g.start, end: g.end, text: String(g.line),
            path: owner.path, line: g.line,
          });
        }
      }

      if (!hits.length) return cb(undefined);
      cb(hits.map((h) => ({
        range: { start: { x: h.start + 1, y }, end: { x: h.end, y } },
        text: h.text,
        activate: async () => {
          const res = await window.api.fileResolve(name, h.path, null)
            .catch((e) => ({ ok: false, error: String(e) }));
          if (!res || !res.ok) {
            // The link is speculative (scanned, never statted), so a miss is an
            // ordinary outcome — but a SILENT one is indistinguishable from a
            // broken click, which reads as the feature not working at all.
            showToast((res && res.error) || `Can't find "${h.path}"`, { kind: 'warn', duration: 4000 });
            return;
          }
          openFilePeek(name, res.path, 'file', h.line);
        },
      })));
    },
  });

  const intentHighlight = createIntentHighlight(terminal);

  const writePty = (data) => {
    const seat = sessions.get(name);
    if (seat) seat.typedSinceEnter = ptyTypedSinceEnter(seat.typedSinceEnter, data);
    if (webSpeech) webSpeech.typed(data);
    window.api.writeToSession(name, data);
  };
  const ptyVoice = peer ? null : createPtyVoiceDraft({
    getConfig: () => voiceSubmitConfig,
    write: writePty,
    markOrigin: () => window.api.markVoiceOrigin(name),
    onVoiceFire: () => seatVoiceFired(name),
    holdsFire: () => voiceRecordingSeat === name && seatVoiceMode(name, 'tap'),
    onVoiceStop: () => seatVoiceRecord(name, 'stop'),
    quietMs: VOICE_QUIET_MS,
    releaseMs: VOICE_RELEASE_MS,
    trace: (line) => voiceTrace(name, line),
  });

  const searchAddon = new SearchAddon();
  terminal.loadAddon(searchAddon);
  searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
    if (activeSession === name) {
      if (resultCount === 0) setSearchInfo('no matches');
      else setSearchInfo(`${resultIndex + 1}/${resultCount}`);
    }
  });

  const wrapperEl = document.createElement('div');
  wrapperEl.className = 'terminal-wrapper';
  wrapperEl.dataset.name = name;
  terminalContainer.appendChild(wrapperEl);

  terminal.open(wrapperEl);
  const webgl = loadWebglIfEnabled(terminal, terminalWebglEnabled);

  // onData ALSO fires for mouse/scroll reports and terminal query replies (the Claude pane
  // enables mouse tracking), so typeToTakeControl gates on isHumanPtyInput.
  terminal.onData((data) => {
    if (webSpeech) webSpeech.typed(data);
    if (peer) {
      if (peer.controlled) {
        // If control landed via the owner's control-change broadcast before our
        // acquire promise resolved, the pending buffer may not have drained yet.
        // Flush it first so keystrokes never reorder around the flip.
        if (peer.pendingInput && peer.pendingInput.size) {
          const buffered = peer.pendingInput.drain();
          if (buffered) window.api.peerInput(peer.id, peer.name, buffered);
        }
        window.api.peerInput(peer.id, peer.name, data);
        return;
      }
      typeToTakeControl(name, data);
      return;
    }
    const seat = sessions.get(name);
    const act = spaceTriggerAction({
      data,
      typedSinceEnter: !!(seat && seat.typedSinceEnter),
      voiceOn: seatVoiceMode(name, 'tap'),
      recording: voiceRecordingSeat === name,
      hasSink: !!voiceSinkFor(name),
      agentSeat: isAgentType(sessionTypeOf(name)),
      altScreen: terminal.buffer.active.type === 'alternate',
    });
    if (act) { seatVoiceRecord(name, act); return; }
    if (ptyVoice && (voiceRecordingSeat === name || (voiceArmedSeat === name && voiceEngineView && voiceEngineView.mirror.isArmed())) && isHumanPtyInput(data)) ptyVoice.userTyped();
    if (seat) seat.typedSinceEnter = ptyTypedSinceEnter(seat.typedSinceEnter, data);
    window.api.writeToSession(name, data);
  });

  const echoRewrite = peer ? (chunk) => chunk : createEchoRewriter(currentEchoPalette);
  const splitOn = !peer;
  const composerEl = splitOn ? document.createElement('textarea') : null;
  const menuMirror = composerEl ? createMenuMirror() : null;
  let pastedImages = 0;
  let pastedFiles = 0;
  let pastedImagePaths = {};
  let pastedFilePaths = {};
  let pastedThumbs = [];
  const attachPathsOf = (kind) => (kind === 'file' ? pastedFilePaths : pastedImagePaths);
  const imageStripEl = composerEl ? document.createElement('div') : null;
  const placeImageStrip = () => { imageStripEl.style.bottom = `${composerEl.offsetHeight + 8}px`; };
  const syncImageStrip = () => {
    renderAttachStrip(imageStripEl, chippedAttachments(pastedThumbs, composerEl.value), (it) => {
      composerEl.value = removeChip(composerEl.value, it.kind, it.n);
      delete attachPathsOf(it.kind)[it.n];
      pastedThumbs = pastedThumbs.filter((t) => t !== it);
      if (menuMirror.on()) syncMenuMirror();
      composerKit.fit();
      syncImageStrip();
    });
    placeImageStrip();
  };
  const pruneImageStrip = () => {
    if (chippedAttachments(pastedThumbs, composerEl.value).length !== imageStripEl.childElementCount) syncImageStrip();
  };
  const sendPtyComposer = () => {
    const text = composerEl.value;
    if (!text.trim()) return;
    composerEl.value = '';
    pastedImages = 0;
    pastedFiles = 0;
    const imagePaths = pastedImagePaths;
    const filePaths = pastedFilePaths;
    pastedImagePaths = {};
    pastedFilePaths = {};
    pastedThumbs = [];
    syncImageStrip();
    composerKit.fit();
    composerTrigger.resetSpan();
    const mirrored = menuMirror.on() ? menuMirror.draft(text) : [];
    const writes = menuMirror.on() ? menuMirror.submit() : ptyComposerWrites(expandAttachChips(text, { images: imagePaths, files: filePaths }));
    for (const w of [...menuMirror.settle(), ...mirrored, ...writes]) writePty(w);
    if (liveSplit) liveSplit.composerSent(text);
  };
  const syncMenuMirror = () => {
    if (!menuMirror) return;
    const writes = menuMirror.draft(composerEl.value);
    for (const w of writes) writePty(w);
    const end = composerEl.value.length;
    if (menuMirror.on() && (composerEl.selectionStart !== end || composerEl.selectionEnd !== end)) composerEl.setSelectionRange(end, end);
    if (writes.length && !menuMirror.on() && liveSplit) liveSplit.refresh();
  };
  const ptyImageSink = composerEl ? {
    upload: (images) => window.api.seatImageUpload(name, images),
    uploadFiles: (files) => window.api.seatFileUpload(name, files),
    toast: (message) => showToast(message, { kind: 'error', name }),
    nextImage: () => { pastedImages += 1; return pastedImages; },
    nextFile: () => { pastedFiles += 1; return pastedFiles; },
    append: (added) => {
      for (const { n, chip, path, image, file, pending } of added) {
        const kind = file ? 'file' : 'image';
        composerEl.value += chip;
        attachPathsOf(kind)[n] = path || null;
        if (image || file) pastedThumbs.push({ n, chip, kind, image, file, path, pending });
      }
      if (menuMirror.on()) syncMenuMirror();
      const end = composerEl.value.length;
      composerEl.setSelectionRange(end, end);
      composerKit.fit();
      syncImageStrip();
    },
    attached: (done) => {
      for (const { chip, path, image, file } of done) {
        const thumb = pastedThumbs.find((t) => t.chip === chip && t.image === image && t.file === file);
        if (!thumb) continue;
        thumb.path = path;
        thumb.pending = false;
        attachPathsOf(thumb.kind)[thumb.n] = path;
      }
      syncImageStrip();
    },
    drop: (items) => {
      for (const { chip, image, file } of items) {
        const thumb = pastedThumbs.find((t) => t.chip === chip && t.image === image && t.file === file);
        if (!thumb) continue;
        composerEl.value = removeChip(composerEl.value, thumb.kind, thumb.n);
        delete attachPathsOf(thumb.kind)[thumb.n];
        pastedThumbs = pastedThumbs.filter((t) => t !== thumb);
      }
      if (menuMirror.on()) syncMenuMirror();
      composerKit.fit();
      syncImageStrip();
    },
  } : null;
  let ptyPicker = null;
  const attachPtyFiles = (picked) => {
    const { images, files, rejected } = splitAttachable(picked);
    for (const notice of rejectedNotice(rejected)) ptyImageSink.toast(notice);
    const jobs = [];
    if (images.length) {
      jobs.push(Promise.all(images.map((f) => readImageFile(f, FileReader)))
        .then((read) => attachImages({ ...ptyImageSink, images: read.filter(Boolean) })));
    }
    if (files.length) {
      jobs.push(Promise.all(files.map((f) => readAttachFile(f, FileReader)))
        .then((read) => attachFiles({ ...ptyImageSink, upload: ptyImageSink.uploadFiles, files: read.filter(Boolean) })));
    }
    return Promise.all(jobs);
  };
  const onMenuKey = (e) => {
    const hit = menuMirror.key(e);
    if (!hit) return false;
    e.preventDefault();
    for (const w of hit.writes) writePty(w);
    if (hit.command && liveSplit) liveSplit.composerSent(hit.command);
    if (hit.draft !== undefined) {
      composerEl.value = hit.draft;
      composerEl.setSelectionRange(hit.draft.length, hit.draft.length);
      composerKit.fit();
      if (!hit.draft) composerTrigger.resetSpan();
      pruneImageStrip();
      if (liveSplit) liveSplit.refresh();
    }
    return true;
  };
  const composerKit = composerEl ? attachComposer(composerEl, {
    onSend: sendPtyComposer,
    onSlash: onMenuKey,
    onEscape: () => writePty('\x1b'),
    onEmptySpace: () => {
      if (!seatVoiceMode(name, 'tap')) return false;
      seatVoiceRecord(name, voiceRecordingSeat === name ? 'stop' : 'start');
      return true;
    },
    onAttach: () => { if (ptyPicker) ptyPicker.open(); },
  }) : null;
  const composerTrigger = composerEl ? attachTriggerSubmit(composerEl, {
    getConfig: () => voiceSubmitConfig,
    markOrigin: () => window.api.markVoiceOrigin(name),
    send: sendPtyComposer,
    onVoiceFire: () => seatVoiceFired(name),
    holdsFire: () => voiceRecordingSeat === name && seatVoiceMode(name, 'tap'),
    onVoiceStop: () => seatVoiceRecord(name, 'stop'),
    quietMs: VOICE_QUIET_MS,
    releaseMs: VOICE_RELEASE_MS,
    trace: (line) => voiceTrace(name, line),
  }) : null;
  if (composerEl) {
    composerEl.classList.add('seat-composer-pty');
    composerEl.hidden = true;
    wrapperEl.appendChild(composerEl);
    imageStripEl.className = 'seat-attachments seat-attachments-pty';
    imageStripEl.hidden = true;
    wrapperEl.appendChild(imageStripEl);
    if (typeof ResizeObserver === 'function') new ResizeObserver(placeImageStrip).observe(composerEl);
    composerEl.addEventListener('input', syncMenuMirror);
    composerEl.addEventListener('input', pruneImageStrip);
    composerEl.addEventListener('paste', ptyImagePasteHandler({
      ...ptyImageSink,
      isWeb: () => Boolean(window.__CLODEX_WEB__ || !window.require),
      readImages: (items) => clipboardImages(items, FileReader),
      writePty,
      pickFiles: attachPtyFiles,
    }));
    listenScreenImagePaste(wrapperEl, { composerShown: () => !composerEl.hidden, toast: (msg) => showToast(msg, { kind: 'error', name }) });
    composerEl.classList.add('seat-composer-attach');
    ptyPicker = attachPicker({ doc: document, parent: wrapperEl, onFiles: attachPtyFiles });
    wrapperEl.appendChild(attachButton(document, () => ptyPicker.open()));
  }
  let dropDraft = null;
  if (composerEl && webDrafts) {
    const typed = webDrafts.take(`pty:${name}`);
    if (typed) {
      composerEl.value = typed;
      menuMirror.carry(typed, webDrafts.takeLeft(`pty:${name}`));
      composerKit.fit();
    }
    dropDraft = webDrafts.register(`pty:${name}`, () => pastedThumbs.reduce((text, it) => removeChip(text, it.kind, it.n), composerEl.value), () => menuMirror.leftover());
  }
  const agentSeat = !peer;
  const seat = agentSeat ? createSeatView(initialViewFor(name)) : {};
  if (agentSeat) seat.onView = (v) => seatViewMemory.set(name, v);
  const liveSplit = !splitOn ? null : createLiveSplitView(terminal, wrapperEl, {
    isEligible: () => isAgentType(sessionTypeOf(name)),
    platform: () => sessionTypeOf(name),
    pullTranscript: (since) => window.api.transcriptPull(name, since),
    seatName: name,
    onTranscriptChanged: (cb) => { transcriptChangedSubs.add(cb); return () => transcriptChangedSubs.delete(cb); },
    resolveFile: (p) => window.api.fileResolve(name, p, null),
    peekFile: (p) => popoverApi(name).peek(p),
    openFilePeek: (...args) => openFilePeek(...args),
    openExternal: (url) => window.api.openExternal(url),
    toast: showToast,
    echoPalette: currentEchoPalette,
    showThinking: () => showThinkingEnabled,
    ...(agentSeat ? seatViewDeps(seat, { onHelp: openAtAGlance }) : { mode: () => 'conversation' }),
    onInset: () => { if (activeSession === name) refitActiveTerminal(); },
    composerEl,
    menuMirror,
    statusChips: composerEl ? { write: writePty, effort: () => { const row = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`); return (row && row.dataset.effort) || null; }, posture: () => { const row = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`); return (row && row.dataset.posture) || null; } } : null,
    sheet: true,
    onChange: () => { if (composerKit) composerKit.fit(); },
  });
  const activityRow = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (activityRow && (activityRow.dataset.attention || activityRow.dataset.activity)) {
    const activity = seatActivity(activityRow);
    if (liveSplit) liveSplit.setTurnRunning(activity, Number(activityRow.dataset.thinkingSince) || null);
    if (composerEl && activity !== 'idle') composerEl.placeholder = COMPOSER_RUNNING_PLACEHOLDER;
  }
  sessions.set(name, Object.assign(seat, { terminal, fitAddon, searchAddon, intentHighlight, ptyVoice, webgl, wrapperEl, peer, echoRewrite, liveSplit, composerEl, composerKit, composerTrigger, menuMirror, dropDraft, syncMenuMirror, attachPickedFiles: composerEl ? attachPtyFiles : null }));
  if (seat.view === 'terminal' && liveSplit) liveSplit.setRaw(true);
  updateWindowTitle();
  return { terminal, fitAddon, searchAddon, wrapperEl, echoRewrite };
}

// Electron 32+ removed File.path, so host paths resolve via webUtils.getPathForFile —
// desktop-only (window.require is undefined in the web bundle). The document-level
// preventDefault is required: a drop that misses this handler navigates to file://.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());
terminalContainer.addEventListener('drop', (e) => {
  e.preventDefault();
  const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
  if (!files.length || !activeSession) return;
  const entry = sessions.get(activeSession);
  if (window.__CLODEX_WEB__ || !window.require) {
    const sink = entry && entry.attachPickedFiles && (entry.stream || ptyComposerShown(entry)) ? entry.attachPickedFiles : null;
    if (sink) sink(files);
    else if (entry && entry.attachPickedFiles && !entry.peer && isAgentType(sessionTypeOf(activeSession))) {
      const name = activeSession;
      const refocus = () => { if (activeSession === name && entry.terminal) entry.terminal.focus(); };
      dropToTerminal({
        files,
        read: (f) => readAttachFile(f, FileReader),
        upload: (list) => window.api.seatFileUpload(name, list),
        write: (text) => { if (webSpeech) webSpeech.cancel(); window.api.writeToSession(name, text); refocus(); },
        toast: (msg) => showToast(msg, { kind: 'error', name }),
        style: sessionTypeOf(name) === 'claude' ? 'claude' : 'shell',
      });
    }
    else showToast('Dropping files needs the desktop app — browsers don’t expose file paths.', { kind: 'peer-ui' });
    return;
  }
  if (!entry) return;
  if (entry.stream) { entry.attachPickedFiles(files); return; }
  if (entry.peer) {
    showToast(`"${activeSession}" runs on a peer — its filesystem doesn’t have this file.`, { kind: 'peer-ui' });
    return;
  }
  const { webUtils } = window.require('electron');
  const style = sessionTypeOf(activeSession) === 'claude' ? 'claude' : 'shell';
  const text = dropText(files.map((f) => {
    try { return webUtils.getPathForFile(f); } catch { return null; }
  }), style);
  if (!text) return;
  if (ptyComposerShown(entry)) {
    const el = entry.composerEl;
    const start = el.selectionStart == null ? el.value.length : el.selectionStart;
    const end = el.selectionEnd == null ? start : el.selectionEnd;
    el.value = el.value.slice(0, start) + text + el.value.slice(end);
    el.setSelectionRange(start + text.length, start + text.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    focusPtySeat(entry);
    return;
  }
  window.api.writeToSession(activeSession, text);
  if (entry.terminal) entry.terminal.focus();
});

// Read-only peer re-measure: xterm holds stale char metrics when its pane was
// visibility:hidden, so fit() forces a re-measure, then resize back to the owner's
// canonical letterbox. INVARIANT: pushes nothing upstream — read-only tabs have no
// onResize→peerResize wiring, so the fit()'s dims never leave the viewer.
function remeasureReadonlyPeer(entry) {
  const { fitAddon, terminal } = entry;
  fitAddon.fit();
  if (entry.peer && entry.peer.cols && entry.peer.rows) {
    terminal.resize(entry.peer.cols, entry.peer.rows);
  }
  terminal.refresh(0, terminal.rows - 1);
}

function switchSession(name) {
  if (!sessions.has(name)) return;
  if (assistantConsole) assistantConsole.hide();

  if (isSearchOpen()) closeSearch();
  // No subagent teardown here on purpose: the Activity feed survives a session
  // switch. The popover this replaced had to close (it was anchored to a row);
  // surviving the switch is the drawer's whole point.

  activeSession = name;
  window.api.setSidebarView({ activeSession: name }).catch(() => {});
  reportFocusedSession();
  // An armed drawer selection is registered on ONE session's wirescope route, so
  // leaving that session has to take it back — a peek left behind rides a
  // request the operator is no longer watching. Not on first activation
  // (nothing was armed yet).
  if (drawerHost.seatActivated()) refreshSelectionBadge();
  sidePane.showSeat(name);
  filesToggle.refresh();

  // Toggle visibility — use visibility so xterm can still measure
  for (const [n, s] of sessions) {
    s.wrapperEl.classList.toggle('visible', n === name);
  }

  updateSidebarActive();
  emptyState.style.display = 'none';

  // AFTER activeSession is set: the host answers reaches() off it, so calling
  // this on the way in would judge the seat being left.
  pluginBar.onSeatSwitched();
  renderProxyBar();
  if (window.api.getProxySnapshot) {
    window.api.getProxySnapshot(name).then((p) => {
      if (!p) return;
      proxyState.set(name, { payload: p, at: proxyReceivedAt(p) });
      applyWarmBadge(name);
      if (activeSession === name) renderProxyBar();
    }).catch(() => {});
  }

  renderPeerBar();

  const entry = sessions.get(name);
  const { fitAddon, terminal } = entry;
  requestAnimationFrame(() => {
    if (!terminal) {
      if (entry.stream) { entry.stream.refresh(); entry.stream.focus(); }
      return;
    }
    if (entry.peer) {
      if (entry.peer.controlled) {
        fitAddon.fit();
        window.api.peerResize(entry.peer.id, entry.peer.name, terminal.cols, terminal.rows);
      } else {
        remeasureReadonlyPeer(entry);
      }
      terminal.focus();
      return;
    }
    fitAddon.fit();
    window.api.resizeSession(name, terminal.cols, terminal.rows);
    focusPtySeat(entry);
  });
}

function ptyComposerShown(entry) {
  return !!(entry && entry.liveSplit && entry.composerEl && entry.liveSplit.composerVisible());
}

function focusPtySeat(entry) {
  if (ptyComposerShown(entry)) entry.composerEl.focus();
  else entry.terminal.focus();
}

const respawnFocus = new Map();

// The activation step for a session that has just been CREATED — never for a
// switch the operator asked for, which is always honoured.
//
// Not focusing still leaves the sidebar row, so a background seat is visible
// and one click away; the only thing withheld is the keyboard.
async function switchToNewSession(name, { agentInitiated = false } = {}) {
  const wasFocused = respawnFocusWindow(respawnFocus, name, Date.now());
  const { focus } = await planNewSession({
    name, focused: activeSession, wasFocused, agentInitiated,
    queryDraftOpen: window.api.draftOpen ? (n) => window.api.draftOpen(n) : null,
  });
  // Re-checked because the query above yields: the new session may have died
  // between the decision and here.
  if (!sessions.has(name)) return false;
  if (focus) { switchSession(name); return true; }
  // Measured but not focused. switchSession does this as part of activating,
  // so a background seat would otherwise sit at xterm's 80x24 default against
  // a 120x30 PTY and wrap every line wrong until first clicked.
  fitSessionInBackground(name);
  return false;
}

// The measurement half of switchSession's rAF, without the activation. Safe on
// a hidden wrapper: `.terminal-wrapper` hides with `visibility`, which keeps
// its layout box, and that is exactly why `display:none` must never be used.
function fitSessionInBackground(name) {
  const entry = sessions.get(name);
  if (!entry) return;
  const { fitAddon, terminal } = entry;
  if (!terminal) return;
  requestAnimationFrame(() => {
    // The session can die inside the frame; a disposed terminal throws here.
    if (!sessions.has(name)) return;
    try {
      if (entry.peer) {
        if (entry.peer.controlled) {
          fitAddon.fit();
          window.api.peerResize(entry.peer.id, entry.peer.name, terminal.cols, terminal.rows);
        } else {
          remeasureReadonlyPeer(entry);
        }
        return;
      }
      fitAddon.fit();
      window.api.resizeSession(name, terminal.cols, terminal.rows);
    } catch {}
  });
}

function removeSession(name, { keepPersisted = false } = {}) {
  const s = sessions.get(name);
  if (s) {
    if (s.peer) {
      if (!keepPersisted) window.api.peerDetach(s.peer.id, s.peer.name);
      forgetControlMirror(s.peer.id, s.peer.name);
    }
    // Before the terminal: its decorations hold markers that the terminal owns,
    // and disposing them afterwards throws on the marker lookup.
    if (s.intentHighlight) s.intentHighlight.dispose();
    if (s.ptyVoice) s.ptyVoice.dispose();
    if (s.liveSplit) s.liveSplit.dispose();
    if (s.composerKit) s.composerKit.dispose();
    if (s.composerTrigger) s.composerTrigger.dispose();
    if (s.menuMirror) s.menuMirror.dispose();
    if (s.dropDraft) s.dropDraft();
    if (s.webgl) { try { s.webgl.dispose(); } catch {} }
    if (s.stream) s.stream.dispose();
    if (s.terminal) s.terminal.dispose();
    s.wrapperEl.remove();
    sessions.delete(name);
  }
  if (!keepPersisted) {
    streamSeatNames.delete(name);
    consoleTab.forgetSeat(name);
    seatVoices.delete(name);
  }
  if (voiceArmedSeat === name) {
    if (voiceEngineView) voiceEngineView.mirror.disarm();
    voiceArmedSeat = null;
  }
  if (voiceRecordingSeat === name) voiceRecordingSeat = null;
  drawerHost.forgetSession(name);
  sidePane.forgetSeat(name);
  proxyState.delete(name);
  removeSessionFromSidebar(name);
  updateWindowTitle();
  // The removed session may have been the freshest quota carrier — without this
  // the readout keeps showing a figure sourced from a payload nothing holds.
  refreshQuotaChip();
  ctxPct.delete(name);
  ctxTokens.delete(name);
  filesState.delete(name);
  filesUnseen.delete(name);
  peerFilesCount.delete(name);
  forgetFilesCwd(name);

  if (activeSession === name) {
    const remaining = Array.from(sessions.keys());
    if (remaining.length > 0) {
      switchSession(remaining[0]);
    } else {
      activeSession = null;
      drawerHost.onSessionChanged();
      // Main's record has to go too, or an external voice tap keeps aiming at
      // the seat that just went away.
      reportFocusedSession();
      emptyState.style.display = '';
      // No seat means no seat decision, so every button goes live again. This
      // branch is not a switch, so onSeatSwitched never runs for it.
      pluginBar.renderFooterButtons();
      renderProxyBar();
      filesToggle.refresh();
    }
  }
}


let sessionCounter = 0;

// skipAsyncRefresh: when a template is being applied, the caller re-renders the
// skill/inject/tool checklists itself with the template's captured sets — so
// suppress the async renders here to avoid a last-write-wins
// race between the two. Also skips resetting extraArgs (the template supplies it).
function applyTypeDefaults({ skipAsyncRefresh = false } = {}) {
  const type = inputType.value;
  if (!skipAsyncRefresh) inputArgs.value = DEFAULT_ARGS[type] || '';
  argsHint.textContent = ARGS_HINTS[type] || '';
  const authoring = dialogMode === 'template';
  const agentType = isAgentType(type);
  if (modelRow) modelRow.style.display = agentType ? '' : 'none';
  if (effortRow) effortRow.style.display = agentType ? '' : 'none';
  if (modelHint) modelHint.textContent = modelAliasHint(type);
  if (!skipAsyncRefresh) inputModel.value = '';
  if (inputEffort) fillEffort(inputEffort, type, skipAsyncRefresh ? inputEffort.value : '');
  if (!skipAsyncRefresh && inputEffort) inputEffort.value = '';
  systemPromptRow.style.display = agentType ? '' : 'none';
  if (appendPromptsRow) appendPromptsRow.style.display = agentType ? '' : 'none';
  if (!agentType) inputSystemPrompt.value = '';
  const caps = capsFor(type);
  if (toolsSection) toolsSection.style.display = caps.tools ? '' : 'none';
  if (skillsSection) skillsSection.style.display = (caps.injectSkills || caps.skillRoster) ? '' : 'none';
  if (skillsRow) skillsRow.style.display = caps.skillRoster ? '' : 'none';
  if (injectSkillsRow) injectSkillsRow.style.display = caps.injectSkills ? '' : 'none';
  if (otherSection) otherSection.style.display = agentType ? '' : 'none';
  if (agentsRow) agentsRow.style.display = caps.agents ? '' : 'none';
  if (pluginsRow) pluginsRow.style.display = caps.plugins ? '' : 'none';
  if (stripRow) stripRow.style.display = caps.strip ? '' : 'none';
  if (autoCompactRow) autoCompactRow.style.display = caps.autoCompact ? '' : 'none';
  if (noWireRow) noWireRow.style.display = caps.noWire ? '' : 'none';
  if (streamIoRow) streamIoRow.style.display = caps.streamIo ? '' : 'none';
  if (accountRow) accountRow.style.display = caps.accounts ? '' : 'none';
  if (inputAccount) paintAccountSelect(inputAccount, inputEnv ? inputEnv.value : '', dialogAccounts, accountEnvKey(type));
  if (toolsAllowRow) toolsAllowRow.style.display = authoring ? '' : 'none';
  if (authoring && caps.tools && !skipAsyncRefresh) renderToolAllowChecklist(inputToolsAllowList, new Set());
  if (!skipAsyncRefresh) {
    if (caps.skillRoster) refreshNewSessionSkills(modeSkillDenySet());
    if (caps.injectSkills) refreshNewSessionInjectSkills();
    if (caps.tools) refreshNewSessionTools(currentOr('disabledTools', collectToolChecklist, inputToolsList, modeToolDenySet()));
  }
  if (agentType && !skipAsyncRefresh) { refreshNewSessionExecCommands(currentOr('execCommands', collectExecChecklist, inputExecList, new Set())); refreshNewSessionMcpServers(currentOr('mcpServers', collectMcpChecklist, inputMcpList, new Set())); refreshNewSessionPlugins().then(() => refreshNewSessionIntents()); }
  resumeRow.style.display = (agentType && !authoring) ? '' : 'none';
  if (!agentType) {
    inputResume.value = '';
    inputFork.checked = false;
  }
  refreshForkAvailability();
  proxyRow.style.display = agentType ? '' : 'none';
  if (!agentType) {
    inputProxyMode.value = '';
    inputProxyUrl.style.display = 'none';
  }
  if (currentPlacement() !== 'host') applySandboxState();
  if (worktreeRow) {
    worktreeRow.style.display = 'none';
    if (inputWorktree) inputWorktree.checked = false;
    if (worktreeFields) worktreeFields.style.display = 'none';
    if (!authoring) refreshWorktreeForCwd();
  }
  if (teamRow) {
    teamRow.style.display = 'none';
    if (teamToggle) teamToggle.checked = false;
    if (teamFields) teamFields.style.display = 'none';
    if (!authoring) refreshTeamForCwd();
  }
}

let lastToolCheck = null;
const newSessionToolNotice = document.getElementById('new-session-tool-notice');

let overlayDismissed = false;
const toolOverlay = document.getElementById('new-session-tool-overlay');
const toolOverlayHeadline = document.getElementById('tool-overlay-headline');
const toolOverlayRemedy = document.getElementById('tool-overlay-remedy');
const toolOverlayActions = document.getElementById('tool-overlay-actions');
const toolOverlayDismiss = document.getElementById('tool-overlay-dismiss');

function applyNewSessionToolOverlay(plan) {
  if (!toolOverlay) return;
  if (!shouldRaiseOverlay(plan, overlayDismissed)) {
    toolOverlay.classList.add('hidden');
    return;
  }
  toolOverlayHeadline.textContent = plan.headline;
  toolOverlayRemedy.textContent = plan.tools.length > 1
    ? 'Install one below to start agent sessions. Clodex runs the official installer in a visible terminal so you can watch it and answer any prompt.'
    : `Clodex will run the official ${plan.tools[0].tool} installer in a visible terminal — watch it and answer any prompt it raises.`;
  toolOverlayActions.textContent = '';
  for (const entry of plan.tools) {
    if (!entry.install) continue;
    const col = document.createElement('div');
    col.className = 'tool-overlay-tool';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tool-install-btn';
    btn.textContent = entry.install.label;
    btn.title = `Run: ${entry.install.command}`;
    btn.addEventListener('click', () => openInstallSession(entry.install));
    col.appendChild(btn);
    const cmd = document.createElement('code');
    cmd.className = 'tool-overlay-cmd';
    cmd.textContent = entry.install.command;
    col.appendChild(cmd);
    toolOverlayActions.appendChild(col);
  }
  toolOverlay.classList.remove('hidden');
}

if (toolOverlayDismiss) {
  toolOverlayDismiss.addEventListener('click', () => {
    overlayDismissed = true;
    if (toolOverlay) toolOverlay.classList.add('hidden');
  });
}

function applyNewSessionToolGate(gate) {
  dialogToolGate = gate;
  if (newSessionToolNotice) {
    if (gate.disabled) {
      renderSandboxNotice(newSessionToolNotice, gate.notice);
      if (gate.install) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tool-install-btn';
        btn.textContent = gate.install.label;
        btn.title = `Run: ${gate.install.command}`;
        btn.addEventListener('click', () => openInstallSession(gate.install));
        newSessionToolNotice.appendChild(btn);
      }
      newSessionToolNotice.classList.remove('hidden');
    } else {
      newSessionToolNotice.classList.add('hidden');
    }
  }
  refreshCreateButton();
}

async function openInstallSession(install) {
  const params = installSessionParams(install, homeDir);
  if (!params) return;
  closeDialog();
  if (sessions.has(params.name)) { switchSession(params.name); return; }
  const result = await window.api.createSession(
    params.name, params.type, params.cwd, [], null, null, false, null,
    [], [], [], [], [], undefined, null, [], [], null,
  );
  if (!result || !result.ok) {
    alert(`Couldn't start the installer: ${(result && result.error) || 'unknown error'}`);
    return;
  }
  createTerminal(params.name);
  addSessionToSidebar(params.name, params.type, params.cwd, null,
    (result.session && result.session.backend) || null, null);
  // Manual like the dialog's create, and subject to the same draft veto — the
  // rule is about what the operator is typing, not about who spawned what.
  await switchToNewSession(params.name, { agentInitiated: false });
  // Run the install line via the inject-queue (quiet-gate + atomic Ctrl-U/Enter),
  // the same path operator app-panel messages take — a bash PTY is ready almost
  // immediately, but going through the queue keeps the write atomic and gated.
  window.api.injectPrompt(params.name, params.command);
}

async function refreshNewSessionToolGate() {
  const typeAtCall = dialogMode === 'template' ? 'bash' : inputType.value;
  applyNewSessionToolGate(newSessionToolGate(typeAtCall, lastToolCheck));
  applyNewSessionToolOverlay(newSessionOverlayPlan(typeAtCall, lastToolCheck));
  let check = null;
  try { check = await window.api.toolsCheck(); } catch { check = null; }
  lastToolCheck = check;
  const typeNow = dialogMode === 'template' ? 'bash' : inputType.value;
  applyNewSessionToolGate(newSessionToolGate(typeNow, check));
  applyNewSessionToolOverlay(newSessionOverlayPlan(typeNow, check));
}

function greyRichFields(grey, hintText = null) {
  for (const id of PLACEMENT_RICH_ROW_IDS) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('placement-greyed', grey);
  }
  if (grey && hintText) placementHint.textContent = hintText;
  placementHint.style.display = grey ? '' : 'none';
}

function currentPlacement() {
  return placementRow.style.display !== 'none' ? (inputPlacement.value || 'host') : 'host';
}

function boxHasCreate2(boxId) {
  const st = peerStatuses.get(boxId);
  return !!(st && st.online && Array.isArray(st.caps) && st.caps.includes('create2'));
}

function boxPeerOnline(boxId) {
  const st = peerStatuses.get(boxId);
  return !!(st && st.online);
}

function populatePlacementOptions(boxes) {
  inputPlacement.innerHTML = '';
  const host = document.createElement('option');
  host.value = 'host';
  host.textContent = 'This Mac';
  inputPlacement.appendChild(host);
  for (const b of (boxes || [])) {
    if (!b || !b.id) continue;
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = boxPeerOnline(b.id) ? (b.label || b.id) : `${b.label || b.id} (stopped)`;
    inputPlacement.appendChild(opt);
  }
}

async function applyPlacement() {
  const placement = currentPlacement();
  syncMcpRow();
  inputCwd.value = placementNextCwd(placement, inputCwd.value.trim(), homeDir);
  refreshTeamForCwd();
  if (placement !== 'host') { await applySandboxState(); return; }
  greyRichFields(false);
  await restoreHostCatalogs();
}

function syncMcpRow() {
  if (mcpRow) mcpRow.style.display = currentPlacement() === 'host' ? '' : 'none';
}

async function applySandboxState() {
  const placement = currentPlacement();
  if (placement === 'host') { greyRichFields(false); return; }
  let dockerDetect = null;
  try { dockerDetect = await window.api.sandboxDetect(placement); } catch { dockerDetect = null; }
  if (currentPlacement() !== placement) return;   // user flipped during the probe
  const dockerGate = sandboxActionGate(dockerDetect);
  if (!dockerGate.running) { greyRichFields(true, dockerGate.reason); return; }
  if (!boxPeerOnline(placement)) { greyRichFields(true, PLACEMENT_HINT_BOX_OFFLINE); return; }
  if (richFieldsGreyed(placement, boxHasCreate2(placement))) {
    greyRichFields(true, PLACEMENT_HINT_OLD_BOX);
    return;
  }
  const token = ++placementCatalogToken;
  let res;
  try { res = await window.api.peerCatalogs(placement); }
  catch { res = null; }
  if (token !== placementCatalogToken || currentPlacement() !== placement) return;
  if (!res || res.ok === false || !res.catalogs) {
    greyRichFields(true, PLACEMENT_HINT_CATALOGS_UNAVAILABLE);
    return;
  }
  populateChecklistsFromCatalogs(res.catalogs);
  greyRichFields(false);
}

function populateChecklistsFromCatalogs(cat) {
  setAgentLibCache(cat.agents || []);
  renderAgentChecklist(inputAgentsList, new Set(), null, newSessionSeat());
  setSkillLibCache(cat.skills || []);
  renderInjectChecklist(inputInjectSkillsList, new Set(), null, newSessionSeat());
  resetNewSessionSkillCollector(modeSkillDenySet());
  renderSkillChecklist(inputSkillsList, [], modeSkillDenySet());
  setClaudeToolsCache(cat.claudeTools || []);
  formRendered.disabledTools = renderToolChecklist(inputToolsList, currentOr('disabledTools', collectToolChecklist, inputToolsList, modeToolDenySet()));
  formRendered.denyBuiltins = renderBuiltinChecklist(inputBuiltinsList, currentOr('denyBuiltins', collectBuiltinChecklist, inputBuiltinsList, modeBuiltinDenySet()));
  refreshNewSessionExecCommands(currentOr('execCommands', collectExecChecklist, inputExecList, new Set()));
  refreshNewSessionPlugins().then(() => refreshNewSessionIntents()); // LOCAL engine, box-independent
  setPromptLibCache(libraryPromptCache(cat.prompts));
  fillSystemPromptSelect(inputSystemPrompt, '', newSessionSeat());
  newSessionAppendOpened = [];
  renderAppendChecklist(inputAppendList, new Set(), newSessionSeat());
  setProxyControls(inputProxyMode, inputProxyUrl, null, cat.proxyUrl);
}

async function restoreHostCatalogs() {
  populateHostCatalogs(dialogHostSettings, dialogHostAgentLib);
  // The prompt-lib cache holds box truth too after a Sandbox stint —
  // populateHostCatalogs doesn't cover it (openDialog loads prompts through the
  // separate refreshSystemPromptDropdown), so reload the Mac's library here or the
  // dropdown/append checklist keep showing the box's prompts labeled as host's.
  // A selected box-only prompt ref stays selected; the host spawn resolves no file for it and runs the CLI default without a word.
  await refreshSystemPromptDropdown();
  // The skill-lib cache has the identical exposure and is NOT gracefully
  // degrading: populateChecklistsFromCatalogs seeds it from the box, and a
  // ticked box-only skill is skipped at spawn without a word, so the operator
  // is told nothing. refreshNewSessionSkills does not cover this one — that
  // renders the per-cwd availability list, a different cache from the inject
  // library.
  await refreshNewSessionInjectSkills();
}

async function loadPromptLib() {
  setPromptLibCache(libraryPromptCache(await window.api.listPrompts()));
}

function fillSystemPromptSelect(selectEl, current, seat = null) {
  while (selectEl.options.length > 1) selectEl.remove(1);
  const values = [];
  for (const p of getPromptLibCache().system) {
    const opt = document.createElement('option');
    opt.value = p.name;
    opt.textContent = p.name;
    selectEl.appendChild(opt);
    values.push(p.name);
  }
  for (const sec of bundleSectionsOf('prompts/system')) {
    if (!seat || !seatHasPlugin(sec.id, seat.plugins, sec.shipped)) continue;
    for (const n of sec.names) {
      const opt = document.createElement('option');
      opt.value = `${sec.id}:${n}`;
      opt.textContent = `${n} — from the ${sec.name} plugin`;
      selectEl.appendChild(opt);
      values.push(opt.value);
    }
  }
  if (current && !values.includes(current)) {
    const opt = document.createElement('option');
    opt.value = current;
    opt.textContent = current;
    selectEl.appendChild(opt);
    values.push(current);
  }
  selectEl.value = current && values.includes(current) ? current : '';
}

async function refreshSystemPromptDropdown() {
  await loadPromptLib();
  fillSystemPromptSelect(inputSystemPrompt, inputSystemPrompt.value, newSessionSeat());
  newSessionAppendOpened = [];
  renderAppendChecklist(inputAppendList, new Set(), newSessionSeat());
}

async function refreshTemplatesDropdown() {
  const list = (await window.api.listTemplates()).filter((t) => !t.team);
  while (inputTemplate.options.length > 1) inputTemplate.remove(1);
  const byPlugin = new Map();
  for (const t of list) {
    if (t.plugin) {
      if (!byPlugin.has(t.plugin)) byPlugin.set(t.plugin, { label: t.pluginName || t.plugin, rows: [] });
      byPlugin.get(t.plugin).rows.push(t);
      continue;
    }
    const opt = document.createElement('option');
    opt.value = t.id;
    opt.textContent = t.name;
    inputTemplate.appendChild(opt);
  }
  for (const [, group] of byPlugin) {
    const og = document.createElement('optgroup');
    og.label = `from the ${group.label} plugin`;
    for (const t of group.rows) {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.name.includes(':') ? t.name.slice(t.name.indexOf(':') + 1) : t.name;
      og.appendChild(opt);
    }
    inputTemplate.appendChild(og);
  }
  templateRow.style.display = list.length > 0 ? '' : 'none';
  return list;
}

const agentsRow = document.getElementById('agents-row');
const inputAgentsList = document.getElementById('input-agents-list');
const inputBuiltinsList = document.getElementById('input-builtins-list');
const inputExecList = document.getElementById('input-exec-list');
const mcpRow = document.getElementById('mcp-row');
const inputMcpList = document.getElementById('input-mcp-list');
const inputIntentList = document.getElementById('input-intent-list');
const inputPluginList = document.getElementById('input-plugin-list');
// Re-reads the checked set: a newly appearing verb row must arrive UNTICKED.
if (inputPluginList) {
  inputPluginList.addEventListener('change', () => {
    refreshNewSessionIntents(collectIntentChecklist(inputIntentList));
    repaintNewSessionBundleRows();
  });
}

const toolsRow = document.getElementById('tools-row');
const inputToolsList = document.getElementById('input-tools-list');
const toolsAllowRow = document.getElementById('tools-allow-row');
const inputToolsAllowList = document.getElementById('input-tools-allow-list');
const skillsRow = document.getElementById('skills-row');
const inputSkillsList = document.getElementById('input-skills-list');
wireBulkToggles(toolsRow, inputToolsList);
wireBulkToggles(toolsAllowRow, inputToolsAllowList);
wireBulkToggles(skillsRow, inputSkillsList);
const injectSkillsRow = document.getElementById('inject-skills-row');
const inputInjectSkillsList = document.getElementById('input-inject-skills-list');
const stripRow = document.getElementById('strip-row');
const pluginsRow = document.getElementById('plugins-row');
const autoCompactRow = document.getElementById('auto-compact-row');
const noWireRow = document.getElementById('no-wire-row');
const inputStripLevel = document.getElementById('input-strip-level');
const inputAutoCompact = document.getElementById('input-auto-compact');
const inputNoWire = document.getElementById('input-no-wire');
const streamIoRow = document.getElementById('stream-io-row');
const inputStreamIo = document.getElementById('input-stream-io');
function refreshForkAvailability() {
  const blocked = !!(inputStreamIo && inputStreamIo.checked && capsFor(inputType.value).streamIo
    && (inputType.value === 'codex' || inputType.value === 'muse'));
  inputFork.disabled = blocked;
  if (blocked) inputFork.checked = false;
}
if (inputStreamIo) inputStreamIo.addEventListener('change', refreshForkAvailability);
const toolsSection = document.getElementById('tools-section');
const skillsSection = document.getElementById('skills-section');
const otherSection = document.getElementById('other-section');
const envSection = document.getElementById('env-section');
const advancedSection = document.getElementById('advanced-section');
const inputMode = document.getElementById('input-mode');
const modeHint = document.getElementById('mode-hint');

const MODE_HINTS = {
  optimized: 'Starts from your default tools, skills and agents (Preferences) — by default the core harness: read, edit, search, shell, web, subagents, skills. Open Advanced to enable more for this session.',
  standard: 'Keeps every tool, skill and agent the CLI ships with.',
  custom: 'These fields were set by hand. Open Advanced to see them.',
  template: 'These fields come from the template you picked. Open Advanced to see them.',
};

function defaultSessionMode(settings) {
  const mode = settings && settings.defaultSessionMode;
  return mode === 'standard' || mode === 'optimized' ? mode : 'optimized';
}

function modeToolDenySet() {
  return inputMode && inputMode.value === 'standard' ? new Set() : new Set(getDefaultToolDenyCache());
}

function modeSkillDenySet() {
  return inputMode && inputMode.value === 'standard' ? new Set() : new Set(getDefaultSkillDenyCache());
}

function modeBuiltinDenySet() {
  return inputMode && inputMode.value === 'standard' ? new Set() : new Set(getDefaultBuiltinDenyCache());
}

function setModeSelect(mode) {
  if (!inputMode) return;
  inputMode.value = mode;
  const customOpt = inputMode.querySelector('option[value="custom"]');
  if (customOpt) customOpt.hidden = mode !== 'custom';
  if (modeHint) modeHint.textContent = MODE_HINTS[mode] || '';
  if (mode === 'custom' && advancedSection) advancedSection.open = true;
}

function applyModeFields(mode, { catalogsFresh = false } = {}) {
  if (mode !== 'standard' && mode !== 'optimized') return;
  const optimized = mode === 'optimized';
  const caps = capsFor(inputType.value);
  if (!catalogsFresh) {
    if (caps.tools) refreshNewSessionTools(persistedOr('disabledTools', optimized ? new Set(getDefaultToolDenyCache()) : new Set()));
    if (caps.skillRoster) refreshNewSessionSkills(optimized ? new Set(getDefaultSkillDenyCache()) : new Set());
    if (caps.injectSkills) refreshNewSessionInjectSkills();
    if (caps.plugins) refreshNewSessionPlugins().then(() => refreshNewSessionIntents());
  }
  if (caps.agents) formRendered.denyBuiltins = renderBuiltinChecklist(inputBuiltinsList, persistedOr('denyBuiltins', optimized ? new Set(getDefaultBuiltinDenyCache()) : new Set()));
  if (caps.strip && inputStripLevel) inputStripLevel.value = '0';
  if (caps.autoCompact && inputAutoCompact) inputAutoCompact.checked = true;
  if (caps.noWire && inputNoWire) inputNoWire.checked = false;
  if (newSessionIsAgent()) setProxyControls(inputProxyMode, inputProxyUrl, null, inputProxyUrl.value);
}

if (advancedSection) {
  for (const evName of ['input', 'change']) {
    advancedSection.addEventListener(evName, () => {
      if (inputMode && inputMode.value !== 'custom') setModeSelect('custom');
    });
  }
  advancedSection.addEventListener('click', (e) => {
    if (!e.target || typeof e.target.closest !== 'function') return;
    if (!e.target.closest('.popover-bulk [data-bulk]')) return;
    if (inputMode && inputMode.value !== 'custom') setModeSelect('custom');
  });
}
if (inputMode) {
  inputMode.addEventListener('change', () => {
    setModeSelect(inputMode.value);
    if (inputMode.value === 'standard' || inputMode.value === 'optimized') {
      delete formPersisted.disabledTools;
      delete formPersisted.denyBuiltins;
    }
    applyModeFields(inputMode.value);
  });
}

function newSessionSeat() {
  return { plugins: collectPluginChecklist(inputPluginList) };
}

async function refreshNewSessionInjectSkills(enabledSet = new Set()) {
  if (!capsFor(inputType.value).injectSkills) return;
  setSkillLibCache((await window.api.listSkillLib()) || []);
  renderInjectChecklist(inputInjectSkillsList, enabledSet, null, newSessionSeat());
}

function newSessionIsAgent() {
  return isAgentType(inputType.value);
}

function newSessionPluginTicks() {
  return capsFor(inputType.value).plugins ? collectPluginChecklist(inputPluginList) : defaultPluginTicks();
}

function newSessionExecScope() {
  if (dialogMode === 'template' && editingTemplateTeam) return { team: editingTemplateTeam };
  return { cwd: expandPath(inputCwd.value.trim()) || homeDir };
}

async function refreshNewSessionExecCommands(enabledSet = new Set()) {
  if (!newSessionIsAgent()) return;
  setExecLibCache((await window.api.listExecCommands(newSessionExecScope())) || []);
  formRendered.execCommands = renderExecChecklist(inputExecList, enabledSet);
}

async function mcpChecklistData(workspaceId) {
  const lib = (await window.api.listMcpServers()) || [];
  const names = lib.map((m) => m.name);
  const readiness = names.length ? ((await window.api.mcpReadiness(workspaceId, names)) || {}) : {};
  return { lib, readiness };
}

async function refreshNewSessionMcpServers(enabledSet = new Set()) {
  if (!newSessionIsAgent() || !inputMcpList) return;
  const { lib, readiness } = await mcpChecklistData(currentWorkspaceId);
  setMcpLibCache(lib);
  formRendered.mcpServers = renderMcpChecklist(inputMcpList, enabledSet, { cli: inputType.value, readiness });
}

let newSessionPluginsPersisted = null;
let newSessionPluginsRendered = [];

// Painted BEFORE the intent list, whose catalog is asked about what this ticks.
// The FETCH stays ABOVE the type guard: a seat with no Plugins section still
// SAVES defaultPluginTicks(), which reads this cache — below the guard it
// answers [], closing that seat to every plugin with no UI to reopen it.
async function refreshNewSessionPlugins(pluginsList) {
  setPluginCatalogCache((await window.api.pluginCatalog()) || []);
  if (!capsFor(inputType.value).plugins) return;
  newSessionPluginsPersisted = Array.isArray(pluginsList) ? pluginsList : null;
  newSessionPluginsRendered = getPluginCatalogCache().map((pl) => String(pl.id));
  renderPluginChecklist(inputPluginList, Array.isArray(pluginsList) ? pluginsList : defaultPluginTicks());
  repaintNewSessionBundleRows();
}

function repaintNewSessionBundleRows() {
  if (!newSessionIsAgent()) return;
  const caps = capsFor(inputType.value);
  const seat = newSessionSeat();
  if (caps.agents) repaintBundleSections(inputAgentsList, 'agents', seat);
  if (caps.injectSkills) repaintBundleSections(inputInjectSkillsList, 'skills', seat);
  repaintBundleSections(inputAppendList, 'prompts/append', seat,
    appendRepaintTicks(inputAppendList, newSessionAppendOpened));
  fillSystemPromptSelect(inputSystemPrompt, inputSystemPrompt.value, seat);
}

async function refreshNewSessionIntents(intentsList) {
  if (!newSessionIsAgent()) return;
  setIntentCatalogCache((await window.api.getIntentCatalog(null, newSessionPluginTicks())) || []);
  renderIntentChecklist(inputIntentList, intentsList);
}

function advisoryEffective(effective, forTemplate) {
  const eff = effective || {};
  if (!forTemplate) return eff;
  return Object.fromEntries(Object.entries(eff).map(([k, v]) => [k, { ...v, advisory: true }]));
}
let newSessionSkillsDeferred = false;
let newSessionSkillsDrawn = [];
let newSessionSkillsAsked = [];
function resetNewSessionSkillCollector(disabledSet) {
  newSessionSkillsDeferred = skillDenyIsDeferred(disabledSet);
  newSessionSkillsAsked = [...disabledSet];
  newSessionSkillsDrawn = [];
}
async function refreshNewSessionSkills(disabledSet = new Set(), { forTemplate = false } = {}) {
  if (!capsFor(inputType.value).skillRoster) return;
  resetNewSessionSkillCollector(disabledSet);
  const cwd = expandPath(inputCwd.value.trim()) || homeDir;
  const res = await window.api.getSkillCatalogFor(cwd, inputType.value);
  if (!res || !res.ok) { renderSkillChecklist(inputSkillsList, [], disabledSet); return; }
  const names = res.names || [];
  newSessionSkillsDrawn = [...names];
  newSessionSkillsAsked = applySkillAliases(newSessionSkillsAsked, res.aliases);
  const offSet = skillOffSetFor(names, applySkillAliases(disabledSet, res.aliases));
  renderSkillChecklist(inputSkillsList, names, offSet,
    advisoryEffective(res.effective, forTemplate),
    { skillsLocked: res.skillsLocked, canReenable: res.canReenable });
}
function newSessionSkillDenyList() {
  if (!newSessionSkillsDrawn.length) return newSessionSkillsAsked;
  const off = collectSkillChecklist(inputSkillsList);
  if (!newSessionSkillsDeferred) return off;
  const toggleable = new Set(Array.from(
    inputSkillsList.querySelectorAll('input[type="checkbox"]:not(:disabled)'),
  ).map((cb) => cb.value));
  const askedKeeps = new Set(skillDenyKeepList(newSessionSkillsAsked));
  if (!off.length) {
    if (!toggleable.size) return newSessionSkillsAsked.slice();
    if ([...toggleable].every((n) => askedKeeps.has(n))) return newSessionSkillsAsked.slice();
    return [];
  }
  const denied = new Set(off);
  const keptRows = newSessionSkillsDrawn.filter((n) => toggleable.has(n) && !denied.has(n));
  const keptUndrawn = [...askedKeeps].filter((n) => !toggleable.has(n));
  return deferredSkillDeny([...keptRows, ...keptUndrawn]);
}
async function refreshNewSessionTools(disabledSet = null, { forTemplate = false } = {}) {
  if (!capsFor(inputType.value).tools) return;
  if (dialogHostSettings && currentPlacement() === 'host') setClaudeToolsCache(toolListFor(dialogHostSettings, inputType.value));
  const cwd = expandPath(inputCwd.value.trim()) || homeDir;
  const res = await window.api.getToolCatalogFor(cwd);
  const disabled = disabledSet || new Set(getDefaultToolDenyCache());
  formRendered.disabledTools = renderToolChecklist(inputToolsList, disabled,
    advisoryEffective((res && res.ok && res.effective) || {}, forTemplate));
}

if (inputWorktree) {
  inputWorktree.addEventListener('change', () => {
    worktreeFields.style.display = inputWorktree.checked ? '' : 'none';
    if (inputWorktree.checked) inputWorktreeBranch.focus();
  });
}

let worktreeInfoToken = 0;
async function refreshWorktreeForCwd() {
  if (!worktreeRow) return;
  const authoring = dialogMode === 'template';
  const cwd = expandPath(inputCwd.value.trim()) || homeDir;
  const token = ++worktreeInfoToken;
  const info = await window.api.worktreeInfo(cwd);
  if (token !== worktreeInfoToken) return; // a newer cwd won the race
  const isRepo = info && info.ok && info.isRepo;
  worktreeRow.style.display = (isRepo && !authoring) ? '' : 'none';
  if (!isRepo || authoring) {
    if (inputWorktree) inputWorktree.checked = false;
    if (worktreeFields) worktreeFields.style.display = 'none';
    return;
  }
  worktreeBaseList.textContent = '';
  for (const b of (info.branches || [])) {
    const opt = document.createElement('option');
    opt.value = b;
    worktreeBaseList.appendChild(opt);
  }
  inputWorktreeBase.placeholder = info.defaultBranch ? `${info.defaultBranch} (default)` : '(default branch)';
}


function slugifyTeamName(s) {
  const slug = String(s || '').trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return slug || 'team';
}
function pathBasename(p) {
  return String(p || '').replace(/\/+$/, '').split('/').pop() || '';
}
function sessionNameTaken(name) {
  if (dialogReservedNames.has(name)) return true;
  return !!sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
}
function roleKeyForJoin() {
  if (!teamRoleSelect || teamRoleSelect.value === 'hand') return 'hand';
  const p = (teamRolePromptSelect && teamRolePromptSelect.value) || '';
  const key = p.replace(/^clodex-team-/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return key || 'member';
}

let teamForCwdToken = 0;
async function refreshTeamForCwd() {
  if (!teamRow) return;
  const authoring = dialogMode === 'template';
  const type = inputType.value;
  const agentType = isAgentType(type);
  const hide = () => {
    teamRow.style.display = 'none';
    if (teamToggle) teamToggle.checked = false;
    if (teamFields) teamFields.style.display = 'none';
    dialogTeamMode = null;
    dialogTeamName = null;
  };
  if (!agentType || authoring || currentPlacement() !== 'host') { hide(); return; }
  const cwd = expandPath(inputCwd.value.trim()) || homeDir;
  const token = ++teamForCwdToken;
  let res;
  try { res = await window.api.teamForCwd(cwd); } catch { res = null; }
  if (token !== teamForCwdToken) return; // a newer cwd won the race
  teamRow.style.display = '';
  if (res && res.team) {
    dialogTeamMode = 'join';
    dialogTeamName = res.team;
    if (teamToggleLabel) teamToggleLabel.textContent = `Join team ${res.team}`;
    if (teamShareRootRow) teamShareRootRow.style.display = 'none';
    if (teamShareRootInput) teamShareRootInput.checked = false;
    if (teamShareNewRow) teamShareNewRow.style.display = '';
    if (teamShareNewLabel) teamShareNewLabel.textContent = `Create a new team sharing this root with team ${res.team}`;
    if (teamShareNewInput) teamShareNewInput.checked = false;
    if (teamCreateFields) teamCreateFields.style.display = 'none';
    if (teamJoinFields) teamJoinFields.style.display = '';
    try { const r = await window.api.teamNames(); dialogTeamNames = (r && r.names) || []; } catch { dialogTeamNames = []; }
    if (token !== teamForCwdToken) return;
    if (teamNameInput && (!teamNameInput.value.trim() || teamNameInput.value === lastTeamNameAuto)) {
      teamNameInput.value = dedupeTeamName(slugifyTeamName(pathBasename(cwd)));
      lastTeamNameAuto = teamNameInput.value;
    }
    await populateTeamRolePrompts();
    if (teamRolePromptRow) teamRolePromptRow.style.display = teamRoleSelect.value === 'custom' ? '' : 'none';
    if (teamToggle && teamToggle.checked) updateTeamJoinNameSuggestion();
  } else {
    dialogTeamMode = 'create';
    dialogTeamName = null;
    if (teamToggleLabel) teamToggleLabel.textContent = 'Create a team here — this session becomes its lead.';
    if (teamShareNewRow) teamShareNewRow.style.display = 'none';
    if (teamShareNewInput) teamShareNewInput.checked = false;
    if (teamJoinFields) teamJoinFields.style.display = 'none';
    if (teamCreateFields) teamCreateFields.style.display = '';
    const sharers = (res && Array.isArray(res.candidates)) ? res.candidates : [];
    if (teamShareRootRow) teamShareRootRow.style.display = sharers.length ? '' : 'none';
    if (teamShareRootLabel) teamShareRootLabel.textContent = `Share the root with team ${sharers.join(', ')}`;
    if (teamShareRootInput && !sharers.length) teamShareRootInput.checked = false;
    try { const r = await window.api.teamNames(); dialogTeamNames = (r && r.names) || []; } catch { dialogTeamNames = []; }
    if (token !== teamForCwdToken) return;
    if (teamNameInput && (!teamNameInput.value.trim() || teamNameInput.value === lastTeamNameAuto)) {
      teamNameInput.value = dedupeTeamName(slugifyTeamName(pathBasename(cwd)));
      lastTeamNameAuto = teamNameInput.value;
    }
  }
}

function dedupeTeamName(base) {
  if (!dialogTeamNames.includes(base)) return base;
  let n = 2;
  while (dialogTeamNames.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

async function populateTeamRolePrompts() {
  if (!teamRolePromptSelect) return;
  let res;
  try { res = await window.api.teamRolePrompts(); } catch { res = null; }
  const prompts = (res && res.prompts) || [];
  teamRolePromptSelect.innerHTML = '';
  for (const name of prompts) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    teamRolePromptSelect.appendChild(opt);
  }
}

function updateTeamJoinNameSuggestion() {
  if (dialogTeamMode !== 'join' || !dialogTeamName) return;
  if (inputName.value && inputName.value !== lastTeamAutoName) return; // user-owned
  const base = `${dialogTeamName}-${roleKeyForJoin()}`;
  let name = base;
  let n = 2;
  while (sessionNameTaken(name)) name = `${base}-${n++}`;
  inputName.value = name;
  lastTeamAutoName = name;
  refreshNameValidity();
}

async function refreshCwdSuggestions() {
  if (!cwdSuggestionsList) return;
  const res = await window.api.cwdSuggestions();
  if (!res || !res.ok) return;
  cwdSuggestionsList.textContent = '';
  const seen = new Set();
  const add = (value, label) => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    const opt = document.createElement('option');
    opt.value = value;
    if (label) opt.label = label;
    cwdSuggestionsList.appendChild(opt);
  };
  for (const c of (res.recent || [])) add(c, 'recent');
  for (const p of (res.popular || [])) add(p.cwd, `${p.count} active session${p.count === 1 ? '' : 's'}`);
}

async function openDialog(prefill = null) {
  const settingsFetch = window.api.getSettings();
  editingTemplateId = null;
  editingTemplateBundle = null;
  editingTemplateTeam = null;
  editingTemplateAppendPrev = [];
  inputName.readOnly = false;
  applyLibraryLock(false);
  overlayDismissed = false; // fresh open re-checks: the prominence overlay may re-raise
  if (toolOverlay) toolOverlay.classList.add('hidden');
  setDialogMode('create'); // reset chrome if the last use was a template edit
  sessionCounter++;
  const defaultName = `session-${sessionCounter}`;
  inputName.value = (prefill && prefill.name) || defaultName;
  inputType.value = (prefill && prefill.type) || 'claude';
  inputCwd.value = (prefill && prefill.cwd) || homeDir;
  inputTemplate.value = '';
  inputSystemPrompt.value = '';
  inputResume.value = (prefill && prefill.resumeId) || '';
  inputFork.checked = false;
  if (inputWorktree) {
    inputWorktree.checked = false;
    inputWorktreeBranch.value = '';
    inputWorktreeBranch.style.borderColor = '';
    inputWorktreeBase.value = '';
    if (worktreeFields) worktreeFields.style.display = 'none';
  }
  if (teamToggle) teamToggle.checked = false;
  if (teamNameInput) teamNameInput.value = '';
  lastTeamNameAuto = null;
  if (teamRoleSelect) teamRoleSelect.value = 'hand';
  if (teamFields) teamFields.style.display = 'none';
  dialogTeamMode = null;
  dialogTeamName = null;
  lastTeamAutoName = null;
  refreshCwdSuggestions();
  if (inputStripLevel) inputStripLevel.value = '0';
  if (inputAutoCompact) inputAutoCompact.checked = true; // default ON (opt-out unchecked)
  if (inputNoWire) inputNoWire.checked = false; // default wired each open
  if (inputStreamIo) inputStreamIo.checked = false;
  // Reset placement to Host BEFORE applyTypeDefaults so a stale box value from a
  // prior open can't trip the type-change → applySandboxState hook during open
  // (which would fire a spurious catalog fetch). The options + placementRow
  // visibility are (re)built below once the box registry lands.
  inputPlacement.value = 'host';
  for (const sec of [toolsSection, skillsSection, otherSection, envSection]) {
    if (sec) sec.open = false;
  }
  const hostSettings = await settingsFetch;
  setModeSelect(prefill ? 'custom' : defaultSessionMode(hostSettings));
  if (advancedSection) advancedSection.open = !!prefill;
  if (inputEnv) inputEnv.value = ''; // per-session env starts empty each open
  refreshEnvHint();
  dialogAccounts = await fetchAccounts();
  applyTypeDefaults();
  paintNameField(nameFieldEls(), { ok: true, kind: 'free', message: '' });
  const [, , settings, agentLib, boxes, reserved] = await Promise.all([
    refreshTemplatesDropdown(),
    refreshSystemPromptDropdown(),
    settingsFetch,
    window.api.listAgents(),
    window.api.sandboxListBoxes(),
    window.api.reservedSessionNames(),
  ]);
  dialogReservedSets = reservedSets(reserved);
  dialogReservedNames = reservedUnion(dialogReservedSets);
  if (!prefill && inputName.value === defaultName) {
    inputName.value = bumpDefaultName(defaultName, dialogReservedNames);
    lastTeamAutoName = inputName.value;
  }
  refreshNameValidity();
  dialogHostSettings = settings;
  dialogHostAgentLib = agentLib || [];
  populateHostCatalogs(settings, dialogHostAgentLib);
  if (inputMode) applyModeFields(inputMode.value, { catalogsFresh: true });
  populatePlacementOptions(boxes);
  inputPlacement.value = 'host';
  placementRow.style.display = showPlacementSelector(boxes) ? '' : 'none';
  syncMcpRow();
  greyRichFields(false);
  if (prefill && prefill.resumeId) dialogTitle.textContent = 'Adopt Session';
  dialogOverlay.classList.remove('hidden');
  refreshNewSessionToolGate();
  setTimeout(() => inputName.select(), 50);
}

function populateHostCatalogs(settings, agentLib) {
  setAgentLibCache(agentLib || []);
  renderAgentChecklist(inputAgentsList, new Set(), null, newSessionSeat());
  refreshNewSessionExecCommands(currentOr('execCommands', collectExecChecklist, inputExecList, new Set()));
  refreshNewSessionMcpServers(currentOr('mcpServers', collectMcpChecklist, inputMcpList, new Set()));
  refreshNewSessionPlugins().then(() => refreshNewSessionIntents());
  setClaudeToolsCache(toolListFor(settings, inputType.value));
  setDefaultToolDenyCache(settings?.defaultToolDeny || []);
  setDefaultSkillDenyCache(settings?.defaultSkillDeny || []);
  setDefaultBuiltinDenyCache(settings?.defaultBuiltinDeny || []);
  formRendered.denyBuiltins = renderBuiltinChecklist(inputBuiltinsList, currentOr('denyBuiltins', collectBuiltinChecklist, inputBuiltinsList, modeBuiltinDenySet()));
  const disabledTools = currentOr('disabledTools', collectToolChecklist, inputToolsList, modeToolDenySet());
  formRendered.disabledTools = renderToolChecklist(inputToolsList, disabledTools);
  refreshNewSessionSkills(modeSkillDenySet());
  refreshNewSessionTools(disabledTools);
  setProxyControls(inputProxyMode, inputProxyUrl, null, settings?.lastCustomProxyUrl || settings?.proxyUrl);
  labelProxyDefault(inputProxyMode, settings);
}

inputName.addEventListener('input', () => refreshNameValidity());
inputType.addEventListener('change', () => applyTypeDefaults());
inputType.addEventListener('change', () => {
  if (inputMode) applyModeFields(inputMode.value, { catalogsFresh: true });
});
inputType.addEventListener('change', () => refreshNewSessionToolGate());
inputPlacement.addEventListener('change', () => applyPlacement());
// cwd drives the skill catalog's provenance (which lower-layer settings apply),
// so re-fetch when it changes.
function redrawGatesForCwd() {
  const opts = { forTemplate: dialogMode === 'template' };
  refreshNewSessionSkills(
    opts.forTemplate ? new Set(newSessionSkillDenyList()) : modeSkillDenySet(), opts);
  refreshNewSessionTools(
    opts.forTemplate ? new Set(collectToolChecklist(inputToolsList)) : currentOr('disabledTools', collectToolChecklist, inputToolsList, modeToolDenySet()), opts);
}
inputCwd.addEventListener('change', () => redrawGatesForCwd());
inputCwd.addEventListener('change', () => refreshWorktreeForCwd());
inputCwd.addEventListener('change', () => refreshTeamForCwd());
inputCwd.addEventListener('change', () => {
  refreshNewSessionExecCommands(currentOr('execCommands', collectExecChecklist, inputExecList, new Set()));
});

if (teamToggle) {
  teamToggle.addEventListener('change', () => {
    if (teamFields) teamFields.style.display = teamToggle.checked ? '' : 'none';
    if (teamToggle.checked && dialogTeamMode === 'join') updateTeamJoinNameSuggestion();
  });
}
if (teamShareNewInput) {
  teamShareNewInput.addEventListener('change', () => {
    const sharing = teamShareNewInput.checked;
    dialogTeamMode = sharing ? 'create' : 'join';
    if (teamCreateFields) teamCreateFields.style.display = sharing ? '' : 'none';
    if (teamJoinFields) teamJoinFields.style.display = sharing ? 'none' : '';
    if (!sharing && teamToggle && teamToggle.checked) updateTeamJoinNameSuggestion();
  });
}
if (teamRoleSelect) {
  teamRoleSelect.addEventListener('change', () => {
    if (teamRolePromptRow) teamRolePromptRow.style.display = teamRoleSelect.value === 'custom' ? '' : 'none';
    updateTeamJoinNameSuggestion();
  });
}
if (teamRolePromptSelect) {
  teamRolePromptSelect.addEventListener('change', () => updateTeamJoinNameSuggestion());
}

inputProxyMode.addEventListener('change', () => {
  inputProxyUrl.style.display = inputProxyMode.value === 'custom' ? '' : 'none';
  if (inputProxyMode.value === 'custom') inputProxyUrl.focus();
});

// A template's cwd may be "${TEAM_ROOT}" — that is what makes a shipped team
// template portable. Resolve it against the team owning the cwd the dialog is
// ALREADY on (the operator's context: the project they were last in, or the
// prefill), which is the GUI's analogue of the spawn intent's spawner team.
//
// On an unresolved root the literal token STAYS in the field, next to a toast.
// Substituting homeDir (or anything else) here would boot the seat in a tree
// that is not the team's and look entirely successful; the visible token
// refuses to spawn instead. Only the dropdown expands — openTemplateEditor must
// keep the literal so authoring round-trips.
//
// Returns the refusal as `warn` rather than toasting it: this function awaits,
// so by the time it returns the operator may have selected another template,
// and a toast fired here would name one they have already moved off. The caller
// shows it after its staleness guard.
async function cwdFromTemplate(t) {
  const raw = (t && t.cwd) || '';
  if (!raw) return { cwd: homeDir };
  if (!usesTeamRoot(raw)) return { cwd: raw };
  const here = expandPath(inputCwd.value.trim()) || homeDir;
  let root = '';
  try { root = (await window.api.teamForCwd(here))?.root || ''; } catch { root = ''; }
  const r = expandTeamRoot(raw, root);
  if (!r.ok) return { cwd: raw, warn: `Template "${t.name || ''}": ${r.reason}` };
  return { cwd: r.value };
}

inputTemplate.addEventListener('change', async () => {
  const id = inputTemplate.value;
  if (!id) { formPersisted = {}; formRendered = {}; return; }
  const list = await window.api.listTemplates();
  const t = list.find(x => x.id === id);
  if (!t) return;
  // Resolve the cwd BEFORE writing any field: it may await an IPC round-trip,
  // and a second template picked during that window would otherwise interleave
  // — this handler's fields half-applied, then the older one's cwd landing on
  // top of the newer one's.
  //
  // The guard below only covers the cwd round-trip. The checklist refreshes
  // further down await too, so a superseded selection can still land its
  // checklist state after a newer one's; closing that needs a generation token
  // threaded through every refresh, not another re-check here.
  const resolved = await cwdFromTemplate(t);
  if (inputTemplate.value !== id) return; // a newer template won the race
  if (resolved.warn) showToast(resolved.warn, { kind: 'warn', duration: 12000 });
  formPersisted = formPersistedOf(t);
  formRendered = {};
  setModeSelect('custom');
  if (modeHint) modeHint.textContent = MODE_HINTS.template;
  inputType.value = t.type;
  inputCwd.value = resolved.cwd;
  {
    const { model, rest } = splitModelArg(t.extraArgs || []);
    inputModel.value = model;
    inputArgs.value = formatArgs(rest);
    if (inputEffort) fillEffort(inputEffort, t.type, (typeof t.effort === 'string' && t.effort) || '');
  }
  argsHint.textContent = ARGS_HINTS[t.type] || '';
  applyTypeDefaults({ skipAsyncRefresh: true });
  const agentType = isAgentType(t.type);
  if (agentType) {
    await refreshNewSessionExecCommands(new Set(t.execCommands || []));
    await refreshNewSessionMcpServers(new Set(t.mcpServers || []));
    await refreshNewSessionPlugins(t.plugins);
    await refreshNewSessionIntents(t.intents);
  }
  const tplCaps = capsFor(t.type);
  if (tplCaps.injectSkills) await refreshNewSessionInjectSkills(new Set(t.injectSkills || []));
  if (agentType) {
    fillSystemPromptSelect(inputSystemPrompt, t.systemPromptFile || '', newSessionSeat());
    newSessionAppendOpened = t.appendPromptFiles || [];
    renderAppendChecklist(inputAppendList, new Set(newSessionAppendOpened), newSessionSeat());
  }
  if (tplCaps.agents) {
    renderAgentChecklist(inputAgentsList, new Set(t.agents || []), null, newSessionSeat());
    formRendered.denyBuiltins = renderBuiltinChecklist(inputBuiltinsList, new Set(t.denyBuiltins || []));
  }
  if (tplCaps.tools) await refreshNewSessionTools(new Set(t.disabledTools || []));
  if (tplCaps.skillRoster) await refreshNewSessionSkills(new Set(t.disabledSkills || []));
  if (tplCaps.strip && inputStripLevel) inputStripLevel.value = String(t.stripLevel || 0);
  if (tplCaps.autoCompact && inputAutoCompact) inputAutoCompact.checked = !(t.autoCompact === false);
  if (tplCaps.noWire && inputNoWire) inputNoWire.checked = t.noWire === true;
  if (inputStreamIo) inputStreamIo.checked = t.io === 'stream';
  refreshForkAvailability();
  if (agentType) {
    setProxyControls(inputProxyMode, inputProxyUrl, t.proxy ?? null, inputProxyUrl.value);
  }
});

btnTemplateDelete.addEventListener('click', async () => {
  const id = inputTemplate.value;
  if (!id) return;
  if (id.includes(':')) {
    showToast('That template comes from a plugin — remove it from the plugin folder.', { kind: 'warn' });
    return;
  }
  const res = await window.api.removeTemplate(id);
  if (res && res.ok === false) {
    showToast(`Could not remove template: ${res.error}`, { kind: 'error', duration: 10000 });
    return;
  }
  await refreshTemplatesDropdown();
  inputTemplate.value = '';
});

btnSaveTemplate.addEventListener('click', async () => {
  const templateName = await promptText('Save as Template', '');
  if (!templateName) return;
  const name = templateName.trim();
  if (!/^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(name)) {
    alert('Template name must be 1–64 chars: letters, digits, . _ -');
    return;
  }
  const res = await window.api.saveTemplateByName({ name, ...collectFormConfig() }, { picked: inputTemplate.value || null });
  if (res && res.ok === false) {
    alert(`Could not save template: ${res.error}`);
    return;
  }
  await refreshTemplatesDropdown();
  if (res && res.template) inputTemplate.value = res.template.id;
  if (templatesDrawerRefresh) templatesDrawerRefresh();
});

function closeDialog() {
  dialogOverlay.classList.add('hidden');
}

function parseArgs(str) {
  const out = [];
  const re = /(?:"[^"]*"|'[^']*'|[^\s"']+|["'])+/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    out.push(m[0].replace(/"([^"]*)"|'([^']*)'/g, (_, d, q) => (d !== undefined ? d : q)));
  }
  return out;
}

function formatArgs(rest) {
  return rest.map(a => /\s/.test(a) ? `"${a}"` : a).join(' ');
}

function expandPath(p) {
  if (!p) return p;
  if (p === '~') return homeDir;
  if (p.startsWith('~/')) return homeDir + p.slice(1);
  return p;
}

function collectAppendPromptFiles() {
  const checked = collectAppendChecklist(inputAppendList);
  if (!editingTemplateTeam) return checked;
  const rendered = Array.from(inputAppendList.querySelectorAll('input[type="checkbox"]')).map((cb) => cb.value);
  return mergeUnrendered(editingTemplateAppendPrev, rendered, checked);
}

function collectFormConfig() {
  const type = inputType.value;
  const agentType = isAgentType(type);
  const caps = capsFor(type);
  const intents = agentType ? collectIntentChecklist(inputIntentList) : null;
  // Written for EVERY type (see the EDITOR_OWNED note below), and a type with no
  // Plugins section gets the globally-enabled set — `[]` would close it for good.
  const plugins = caps.plugins
    ? mergePlugins(collectPluginChecklist(inputPluginList),
      pluginsForUnlistedPlugins(newSessionPluginsPersisted, newSessionPluginsRendered))
    : defaultPluginTicks();
  const toolsAllow = (dialogMode === 'template' && caps.tools)
    ? collectToolAllowChecklist(inputToolsAllowList)
    : [];
  const autoCompactOff = caps.autoCompact && inputAutoCompact && !inputAutoCompact.checked;
  const noWireOn = caps.noWire && inputNoWire && inputNoWire.checked;
  const streamIoOn = caps.streamIo && inputStreamIo && inputStreamIo.checked;
  const effortVal = (agentType && inputEffort) ? inputEffort.value.trim() : '';
  // NOTE (maintained-list coupling): the keys this returns are the EDITOR_OWNED
  // set in stores.js `save()` — the dialog fully controls them, so an OMITTED
  // owned key on save means "removed", not "preserve the stored value". Keep the
  // two lists in sync: a new conditionally-omitted key here (like intents /
  // autoCompact) MUST also be in EDITOR_OWNED or merge-preserve will resurrect it.
  return {
    type,
    cwd: expandPath(inputCwd.value.trim()) || homeDir,
    extraArgs: withModelArg(parseArgs(inputArgs.value || ''), inputModel.value),
    proxy: agentType ? proxyValueFromControls(inputProxyMode, inputProxyUrl) : null,
    agents: caps.agents ? collectAgentChecklist(inputAgentsList) : [],
    execCommands: agentType ? formCarry('execCommands', collectExecChecklist, inputExecList) : [],
    mcpServers: agentType ? formCarry('mcpServers', collectMcpChecklist, inputMcpList) : [],
    ...(Array.isArray(intents) ? { intents } : {}),
    plugins,
    ...(autoCompactOff ? { autoCompact: false } : {}),
    ...(noWireOn ? { noWire: true } : {}),
    ...(streamIoOn ? { io: 'stream' } : {}),
    ...(effortVal ? { effort: effortVal } : {}),
    ...(toolsAllow.length ? { tools: toolsAllow } : {}),
    denyBuiltins: caps.agents ? formCarry('denyBuiltins', collectBuiltinChecklist, inputBuiltinsList) : [],
    disabledTools: caps.tools ? formCarry('disabledTools', collectToolChecklist, inputToolsList) : [],
    disabledSkills: caps.skillRoster ? newSessionSkillDenyList() : [],
    injectSkills: caps.injectSkills ? collectInjectChecklist(inputInjectSkillsList) : [],
    stripLevel: caps.strip ? (Number(inputStripLevel && inputStripLevel.value) || 0) : 0,
    systemPromptFile: agentType ? (inputSystemPrompt.value || null) : null,
    appendPromptFiles: agentType ? collectAppendPromptFiles() : [],
  };
}

function formPersistedOf(t) {
  return {
    execCommands: t && t.execCommands,
    mcpServers: t && t.mcpServers,
    denyBuiltins: t && t.denyBuiltins,
    disabledTools: t && t.disabledTools,
  };
}

function persistedOr(key, fallback) {
  return key in formPersisted ? new Set(formPersisted[key] || []) : fallback;
}

function currentOr(key, collector, list, fallback) {
  if (!(key in formPersisted) || !(key in formRendered)) return persistedOr(key, fallback);
  return new Set(mergeLists(collector(list), [...unlistedOf(formPersisted[key], formRendered[key]), ...keptLockedOf(formPersisted[key], list)]));
}

function formCarry(key, collector, list) {
  return mergeLists(collector(list), [...unlistedOf(formPersisted[key], formRendered[key]), ...keptLockedOf(formPersisted[key], list)]);
}

function collectDialogEnv() {
  const { env } = parseEnvLines(inputEnv ? inputEnv.value : '');
  return Object.keys(env).length ? env : null;
}

async function doCreate() {
  const name = inputName.value.trim();
  const cfg = collectFormConfig();
  const { type, cwd, extraArgs, proxy, agents, execCommands, mcpServers, denyBuiltins,
          disabledTools, disabledSkills, injectSkills, stripLevel,
          systemPromptFile, appendPromptFiles, intents, noWire, plugins, effort } = cfg;
  const io = capsFor(type).streamIo && inputStreamIo && inputStreamIo.checked ? 'stream' : 'pty';
  const env = collectDialogEnv();
  const template = inputTemplate.value || null;

  const supportsPrompts = isAgentType(type);
  const systemPromptBody = null;

  if (!refreshNameValidity().ok) return;
  if (createInFlight) return;
  createInFlight = true;
  refreshCreateButton();
  try {
    // An unexpanded ${TEAM_ROOT} reaching here means the dropdown could not
    // resolve it and left the literal in the field. It would still fail — as a
    // directory named "${TEAM_ROOT}" on the sandbox path, or at spawn on the host
    // — but refusing at the dialog keeps the correction where the operator can
    // make it, with the field still populated.
    if (usesTeamRoot(cwd)) {
      inputCwd.style.borderColor = '#e94560';
      showToast('This template\'s ${TEAM_ROOT} could not be resolved — type the project directory, '
        + 'or open the dialog from a session inside the team.', { kind: 'warn', duration: 12000 });
      return;
    }

    const resumeId = supportsPrompts ? inputResume.value.trim() || null : null;
    const fork = supportsPrompts ? inputFork.checked : false;

    const placement = currentPlacement();
    if (placement !== 'host') {
      const boxId = placement;
      if (!boxPeerOnline(boxId)) {
        alert(`The "${boxId}" sandbox isn't running — start it from the Sandboxes panel first.`);
        return;
      }
      const spec = boxHasCreate2(boxId)
        ? {
            name, type, cwd, extraArgs, resumeId, fork, proxy, agents, denyBuiltins,
            disabledTools, disabledSkills: skillDenyForPeer(disabledSkills), injectSkills, stripLevel,
            systemPromptFile, appendPromptFiles,
            ...(Array.isArray(intents) ? { intents } : {}),
          }
        : { name, type, cwd };
      const res = await window.api.peerCreateSession(boxId, spec);
      const peerOutcome = (res && res.ok !== false)
        ? { ok: true }
        : { ok: false, error: `Create sandbox session failed: ${(res && res.error) || 'unknown error'}` };
      if (!applyCreateResult(nameFieldEls(), peerOutcome)) return;
      await ensurePeerSessionVisible(boxId, res.name || name);
      openPeerSession(boxId, res.name || name);
      const boxSt = peerStatuses.get(boxId);
      const boxLabel = (boxSt && boxSt.label) || boxId;
      showToast(`Created "${res.name || name}" (${res.type || type}) in ${boxLabel}.`, { kind: 'peer-ui' });
      for (const w of (res.warnings || [])) showToast(w, { kind: 'warn', duration: 15000 });
      return;
    }

    // Opt-in git worktree: create it FIRST (off the entered cwd's repo), then spawn
    // the session in the new worktree instead — so its failure is correctable in
    // the form that is still on screen, before anything is spawned.
    let spawnCwd = cwd;
    let worktree = null;
    if (inputWorktree && inputWorktree.checked && worktreeRow && worktreeRow.style.display !== 'none') {
      const branch = inputWorktreeBranch.value.trim();
      if (!branch) {
        inputWorktreeBranch.style.borderColor = '#e94560';
        return;
      }
      const base = inputWorktreeBase.value.trim() || null; // null → repo default branch
      const wt = await window.api.createWorktree(cwd, branch, { base });
      if (!wt || !wt.ok) {
        showToast(`Worktree creation failed: ${(wt && wt.error) || 'unknown error'}`, { kind: 'error', duration: 10000 });
        return;
      }
      spawnCwd = wt.path;
      worktree = { path: wt.path, branch: wt.branch, base: wt.base || null, repo: wt.repo };
    }

    window.api.noteCwd(cwd);

    // Remember the last custom URL as a prefill ONLY — never touch the global
    // proxyUrl (that would rewrite ANTHROPIC_BASE_URL for default-proxy spawns and
    // could abandon the managed wirescope when the port stops matching).
    if (typeof proxy === 'string') window.api.setSettings({ lastCustomProxyUrl: proxy });
    const teamOn = teamToggle && teamToggle.checked && teamRow && teamRow.style.display !== 'none';
    const seatParams = { name, type, cwd: spawnCwd, extraArgs, systemPromptBody, resumeId, fork, proxy, agents, denyBuiltins, disabledTools, disabledSkills, injectSkills, stripLevel, systemPromptFile, appendPromptFiles, execCommands, intents, env, noWire: noWire === true, plugins, io, effort: effort || null, mcpServers, template };
    let result;
    if (teamOn && dialogTeamMode === 'create') {
      const teamName = slugifyTeamName(teamNameInput.value.trim() || pathBasename(cwd));
      const shareRoot = !!((teamShareRootInput && teamShareRootInput.checked && teamShareRootRow && teamShareRootRow.style.display !== 'none')
        || (teamShareNewInput && teamShareNewInput.checked && teamShareNewRow && teamShareNewRow.style.display !== 'none'));
      result = await window.api.teamCreate({ teamName, shareRoot, ...seatParams });
    } else if (teamOn && dialogTeamMode === 'join') {
      const role = roleKeyForJoin();
      const prompt = (teamRoleSelect && teamRoleSelect.value === 'hand') ? null : ((teamRolePromptSelect && teamRolePromptSelect.value) || null);
      result = await window.api.teamJoin({ team: dialogTeamName, role, prompt, ...seatParams });
    } else {
      result = await window.api.createSession(name, type, spawnCwd, extraArgs, systemPromptBody, resumeId, fork, proxy, agents, denyBuiltins, disabledTools, disabledSkills, injectSkills, stripLevel, systemPromptFile, appendPromptFiles, execCommands, intents, env, noWire === true, plugins, io, effort || null, mcpServers, template);
    }
    if (!applyCreateResult(nameFieldEls(), result)) {
      if (worktree && !(result && result.teamCreated)) {
        const rm = await window.api.removeWorktree(worktree.path, worktree.base !== null ? { repo: worktree.repo, deleteBranch: worktree.branch } : null);
        if (!rm || !rm.ok) showToast(`Session was not created and its worktree could not be removed: ${worktree.path} (${(rm && rm.error) || 'unknown error'})`, { kind: 'error', duration: 10000 });
        else if (rm.branchError) showToast(`Session was not created; worktree removed but branch ${worktree.branch} was kept: ${rm.branchError}`, { kind: 'error', duration: 10000 });
        worktree = null;
      }
      console.error('Failed to create session:', result && result.error);
      refreshDiagBanner(); // a posix_spawnp failure usually means a broken install
      const refused = await window.api.reservedSessionNames();
      dialogReservedSets = reservedSets(refused);
      dialogReservedNames = reservedUnion(dialogReservedSets);
      if (refreshNameValidity().ok) applyCreateResult(nameFieldEls(), result);
      return;
    }

    if (worktree) window.api.markSessionWorktree(name, worktree);

    markSeatIo(name, result.session && result.session.io);
    createTerminal(name);
    addSessionToSidebar(name, type, spawnCwd, null, (result.session && result.session.backend) || null, (result.session && result.session.team) || null, (result.session && result.session.noWire) === true);
    refreshSidebarMeta({ includePr: false });
    refreshSeatMcp(name);
    // Manual, so it focuses as it always has — unless the operator has a line
    // open in the session they were on, which vetoes regardless of provenance.
    await switchToNewSession(name, { agentInitiated: false });

    const warnings = toastableWarnings((result.session && result.session.warnings) || []);
    for (const w of warnings) showToast(w, { kind: 'warn', duration: 15000, name });
  } finally {
    createInFlight = false;
    refreshCreateButton();
  }
}

function toastableWarnings(warnings) {
  return warnings.filter((w) => !String(w).startsWith('MCP '));
}

function submitDialog() {
  if (dialogMode === 'template') { if (!templateLibraryLocked) saveTemplateFromForm(); }
  else doCreate();
}

const newSessionBtn = document.getElementById('btn-new');
newSessionBtn.dataset.tip = chordTip(newSessionBtn.dataset.tip);
newSessionBtn.addEventListener('click', () => openDialog());
document.getElementById('btn-new-sandbox').addEventListener('click', () => openSandboxDialog());
document.getElementById('btn-add-peer').addEventListener('click', () => openPeersDialog());
document.getElementById('btn-cancel').addEventListener('click', closeDialog);
btnCreate.addEventListener('click', submitDialog);

document.getElementById('btn-browse').addEventListener('click', async () => {
  const dir = await window.api.selectDirectory();
  if (!dir) return;
  if (currentPlacement() !== 'host') {
    await pickSandboxCwd(dir);
    return;
  }
  inputCwd.value = dir;
  redrawGatesForCwd();
  refreshWorktreeForCwd();
});

async function pickSandboxCwd(hostDir) {
  const t = await window.api.sandboxTranslatePath(hostDir, currentPlacement());
  if (t && t.container) { inputCwd.value = t.container; return; }
  showToast(`"${hostDir}" isn't reachable in the sandbox — type a container path, or mount the folder from the Sandboxes panel.`, { kind: 'warn', duration: 9000 });
}

dialogOverlay.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  const tag = e.target && e.target.tagName;
  if (tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'SUMMARY') return;
  e.preventDefault();
  submitDialog();
});
dialogOverlay.addEventListener('mousedown', (e) => { if (e.target === dialogOverlay) closeDialog(); });


function setDialogMode(mode) {
  dialogMode = mode;
  formPersisted = {};
  formRendered = {};
  const authoring = mode === 'template';
  dialogTitle.textContent = authoring ? (editingTemplateId ? 'Edit Template' : 'New Template') : 'New Session';
  nameFieldLabel.textContent = authoring ? 'Template name' : 'Name';
  btnCreate.textContent = authoring ? 'Save Template' : 'Create';
  btnSaveTemplate.style.display = authoring ? 'none' : '';
  if (authoring) {
    templateRow.style.display = 'none'; // create-mode: refreshTemplatesDropdown owns it
    placementRow.style.display = 'none';
    syncMcpRow();
    greyRichFields(false);
    dialogNameState = { ok: true, kind: 'free', message: '' };
    paintNameField(nameFieldEls(), dialogNameState);
    applyNewSessionToolGate({ ok: true, disabled: false, notice: null });
  }
}

async function openTemplateEditor(tpl = null, bundle = null, teamOwner = null) {
  editingTemplateId = tpl ? tpl.id : null;
  editingTemplateBundle = bundle;
  editingTemplateTeam = (teamOwner && teamOwner.team) || null;
  editingTemplateAppendPrev = Array.isArray(tpl && tpl.appendPromptFiles) ? tpl.appendPromptFiles : [];
  inputType.value = (tpl && tpl.type) || 'claude';
  inputName.value = (tpl && tpl.name) || '';
  inputName.readOnly = !!bundle || !!editingTemplateTeam;
  applyLibraryLock(!libraryWritable && !bundle && !editingTemplateTeam);
  inputCwd.value = (tpl && tpl.cwd) || homeDir;
  {
    const { model, rest } = splitModelArg((tpl && tpl.extraArgs) || []);
    inputModel.value = model;
    inputArgs.value = formatArgs(rest);
    if (inputEffort) fillEffort(inputEffort, inputType.value, (tpl && typeof tpl.effort === 'string' && tpl.effort) || '');
  }
  argsHint.textContent = ARGS_HINTS[inputType.value] || '';
  if (inputStripLevel) inputStripLevel.value = String((tpl && tpl.stripLevel) || 0);
  if (inputAutoCompact) inputAutoCompact.checked = !(tpl && tpl.autoCompact === false);
  if (inputNoWire) inputNoWire.checked = (tpl && tpl.noWire) === true;
  if (inputStreamIo) inputStreamIo.checked = (tpl && tpl.io) === 'stream';
  for (const sec of [toolsSection, skillsSection, otherSection]) { if (sec) sec.open = false; }
  setModeSelect('custom');
  setDialogMode('template');
  formPersisted = formPersistedOf(tpl);
  formRendered = {};
  applyTypeDefaults({ skipAsyncRefresh: true });
  const settings = await window.api.getSettings();
  setClaudeToolsCache(toolListFor(settings, inputType.value));
  setDefaultToolDenyCache(settings?.defaultToolDeny || []);
  setDefaultSkillDenyCache(settings?.defaultSkillDeny || []);
  setDefaultBuiltinDenyCache(settings?.defaultBuiltinDeny || []);
  setAgentLibCache((await window.api.listAgents()) || []);
  const agentType = isAgentType(inputType.value);
  const tplCaps = capsFor(inputType.value);
  if (agentType) await loadPromptLib();
  // ABOVE the guard, like refreshNewSessionPlugins' own fetch and for the same
  // reason: a non-claude template draws no checklist but collectFormConfig still
  // saves defaultPluginTicks(), which reads this cache. Below the guard it
  // answers [] and writes a closed list into the template file.
  await refreshNewSessionPlugins(tpl && tpl.plugins);
  if (agentType) {
    fillSystemPromptSelect(inputSystemPrompt, (tpl && tpl.systemPromptFile) || '', newSessionSeat());
    const teamAppendRows = editingTemplateTeam
      ? ((await window.api.listPrompts()) || [])
        .filter((p) => p && p.kind === 'append' && p.team === editingTemplateTeam)
      : [];
    newSessionAppendOpened = (tpl && tpl.appendPromptFiles) || [];
    renderAppendChecklist(inputAppendList, new Set(newSessionAppendOpened), newSessionSeat(), teamAppendRows);
    await refreshNewSessionExecCommands(new Set((tpl && tpl.execCommands) || []));
    await refreshNewSessionMcpServers(new Set((tpl && tpl.mcpServers) || []));
    await refreshNewSessionIntents(tpl && tpl.intents);
  }
  if (tplCaps.agents) {
    renderAgentChecklist(inputAgentsList, new Set((tpl && tpl.agents) || []), null, newSessionSeat());
    formRendered.denyBuiltins = renderBuiltinChecklist(inputBuiltinsList, new Set((tpl && tpl.denyBuiltins) || []));
  }
  if (tplCaps.tools) {
    renderToolAllowChecklist(inputToolsAllowList, new Set(Array.isArray(tpl && tpl.tools) ? tpl.tools : []));
    await refreshNewSessionTools(new Set((tpl && tpl.disabledTools) || []), { forTemplate: true });
  }
  if (tplCaps.skillRoster) await refreshNewSessionSkills(new Set((tpl && tpl.disabledSkills) || []), { forTemplate: true });
  if (tplCaps.injectSkills) await refreshNewSessionInjectSkills(new Set((tpl && tpl.injectSkills) || []));
  setProxyControls(inputProxyMode, inputProxyUrl, (tpl && tpl.proxy) ?? null, settings?.lastCustomProxyUrl || settings?.proxyUrl);
  labelProxyDefault(inputProxyMode, settings);
  inputName.style.borderColor = '';
  dialogOverlay.classList.remove('hidden');
  setTimeout(() => inputName.select(), 50);
}

let templateSaveInFlight = false;
async function saveTemplateFromForm() {
  if (templateSaveInFlight) return;
  templateSaveInFlight = true;
  try {
    const name = inputName.value.trim();
    if (!/^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/.test(name)) {
      inputName.style.borderColor = '#e94560';
      return;
    }
    const cfg = collectFormConfig();
    if (editingTemplateTeam) {
      const res = await window.api.saveTeamTemplate(editingTemplateTeam, name, { ...cfg, name });
      if (res && res.ok === false) {
        alert(`Could not save into team ${editingTemplateTeam}: ${res.error || 'unknown error'}`);
        return;
      }
      closeDialog();
      await refreshTemplatesDropdown();
      if (templatesDrawerRefresh) templatesDrawerRefresh();
      return;
    }
    if (editingTemplateBundle) {
      const res = await window.api.writePluginBundleFile(
        editingTemplateBundle.id, 'templates', name, JSON.stringify({ ...cfg, name }, null, 2));
      if (res && res.ok === false) {
        alert(`Could not save into the ${editingTemplateBundle.name} plugin: ${res.error || 'unknown error'}`);
        return;
      }
      closeDialog();
      await refreshTemplatesDropdown();
      if (templatesDrawerRefresh) templatesDrawerRefresh();
      return;
    }
    if (editingTemplateId) {
      const list = (await window.api.listTemplates()).filter((t) => !t.team);
      const clash = list.find(t => t.id !== editingTemplateId && (t.name || '').toLowerCase() === name.toLowerCase());
      if (clash) { inputName.style.borderColor = '#e94560'; return; }
      const res = await window.api.saveTemplate({ ...cfg, id: editingTemplateId, name }); // rename-in-place
      if (res && res.ok === false) {
        alert(`Could not save template: ${res.error}`);
        return;
      }
    } else {
      const res = await window.api.saveTemplateByName({ ...cfg, name });
      if (res && res.ok === false) {
        alert(`Could not save template: ${res.error}`);
        return;
      }
    }
    closeDialog();
    await refreshTemplatesDropdown();
    if (templatesDrawerRefresh) templatesDrawerRefresh();
  } finally {
    templateSaveInFlight = false;
  }
}


window.api.onTranscriptChanged((name) => {
  for (const cb of [...transcriptChangedSubs]) cb(name);
});

let voiceEngineView = null;
let voiceArmedSeat = null;
let voiceRecordingSeat = null;
const seatVoices = new Map();
function markSeatVoice(name, mode) {
  if (name && typeof mode === 'string') seatVoices.set(name, mode);
}

function voiceSinkFor(name) {
  const entry = name ? sessions.get(name) : null;
  if (!entry) return null;
  if (entry.stream) {
    return {
      draft: (text) => entry.stream.voiceDraft(text),
      released: () => entry.stream.voiceReleased(),
      start: () => entry.stream.voiceStart(),
      setRecording: (on) => entry.stream.setRecording(on),
    };
  }
  if (!entry.ptyVoice) return null;
  if (entry.composerTrigger && ptyComposerShown(entry)) {
    return {
      draft: (text) => { entry.composerTrigger.draft(text); entry.composerKit.fit(); entry.syncMenuMirror(); },
      released: () => { entry.composerTrigger.released(); entry.composerKit.fit(); },
      start: () => entry.composerTrigger.resetSpan(),
      setRecording: (on) => entry.composerEl.classList.toggle('voice-recording', !!on),
    };
  }
  return {
    draft: (text) => entry.ptyVoice.draft(text),
    released: () => entry.ptyVoice.released(),
    start: () => entry.ptyVoice.resetSpan(),
    setRecording: (on) => { if (entry.composerEl) entry.composerEl.classList.toggle('voice-recording', !!on); },
  };
}

function voiceTrace(name, line) {
  try { window.api.logVoice(name, line); } catch {}
}

function voiceEngine() {
  if (voiceEngineView) return voiceEngineView;
  const host = document.createElement('div');
  host.className = 'voice-engine-host';
  document.body.appendChild(host);
  const terminal = new Terminal({ cols: 120, rows: 30, allowProposedApi: true });
  terminal.open(host);
  const mirror = createVoiceMirror(terminal, {
    onDraft: (text) => {
      const sink = voiceSinkFor(voiceArmedSeat);
      if (sink) sink.draft(text);
    },
    onRelease: () => {
      const sink = voiceSinkFor(voiceArmedSeat);
      if (sink) sink.released();
    },
    trace: (line) => voiceTrace(voiceArmedSeat, line),
  });
  voiceEngineView = { terminal, mirror };
  return voiceEngineView;
}

function seatVoiceMode(name, mode) {
  const entry = name ? sessions.get(name) : null;
  if (!entry || entry.peer) return false;
  let snap = null;
  try { snap = voiceCore.snapshot(); } catch { snap = null; }
  if (!snap || snap.capable === false) return false;
  const own = snap.state && snap.state.seat === name ? (snap.pending || snap.mode) : null;
  return (own || seatVoices.get(name) || null) === mode;
}

function setSeatRecording(name, on) {
  if (on && webSpeech) webSpeech.cancel();
  if (on) voiceRecordingSeat = name;
  else if (voiceRecordingSeat === name) voiceRecordingSeat = null;
  const sink = voiceSinkFor(name);
  if (sink) sink.setRecording(on);
  if (name === activeSession) renderProxyBar();
}

async function seatVoiceRecord(name, action) {
  const sink = voiceSinkFor(name);
  if (!sink) return false;
  const observed = engineObserved(voiceEngineView);
  const view = voiceEngine();
  let res = null;
  try { res = await window.api.voiceRecord(name, action, observed); } catch (e) { res = { ok: false, error: e && e.message ? e.message : String(e) }; }
  voiceTrace(name, `record ${action} observed=${JSON.stringify(observed)} -> ${JSON.stringify(res)}`);
  if (!res || res.ok !== true) {
    setSeatRecording(name, false);
    showToast(`Voice: ${(res && res.error) || 'recording failed'}`, { kind: 'error', name });
    return false;
  }
  if (res.recording) {
    if (voiceArmedSeat && voiceArmedSeat !== name) {
      view.mirror.disarm();
      setSeatRecording(voiceArmedSeat, false);
    }
    voiceArmedSeat = name;
    sink.start();
    view.mirror.arm();
  } else if (voiceArmedSeat === name) {
    view.mirror.release();
  }
  setSeatRecording(name, res.recording === true);
  return true;
}

function seatVoiceFired(name) {
  if (voiceArmedSeat !== name || !voiceEngineView) return;
  voiceEngineView.mirror.disarm();
}

window.api.onVoiceEngineStopped((name) => {
  voiceTrace(name, 'engine self-stopped');
  if (voiceRecordingSeat === name) voiceRecordingSeat = null;
  if (!voiceSinkFor(name)) return;
  if (voiceArmedSeat === name && voiceEngineView) voiceEngineView.mirror.release();
  setSeatRecording(name, false);
});

window.api.onPtyData((name, data) => {
  if (name === VOICE_ENGINE_NAME) {
    voiceEngine().terminal.write(data);
    return;
  }
  const s = sessions.get(name);
  if (s && s.terminal) s.terminal.write(s.echoRewrite ? s.echoRewrite(data) : data);
});

window.api.onSessionExit((name, code, meta) => {
  // Invalidate the tool cache FIRST (awaited) so the re-probe sees the fresh PATH, not the
  // stale cache. Must stay BEFORE the archivedEntry early return below: closing the installer
  // tab stamps archivingSessions, so the natural end gesture would otherwise skip the bust.
  if (isToolInstallSession(name)) {
    (async () => {
      try { await window.api.invalidateToolCache(); } catch {}
      if (!dialogOverlay.classList.contains('hidden')) refreshNewSessionToolGate();
    })();
  }
  const archivedEntry = archivingSessions.get(name);
  const movedFailedEntry = meta && meta.expected ? null : movingFailed.get(name);
  movingFailed.delete(name);
  const restartFailedHit = restartFailed.get(name);
  restartFailed.delete(name);
  const restartFailedEntry = restartFailedHit && Date.now() - restartFailedHit.at < RESTART_FAILED_TTL_MS
    ? restartFailedHit : null;
  const failedEntry = movedFailedEntry || restartFailedEntry;
  const exitedEntry = !archivedEntry && !failedEntry && meta && meta.agentType && !meta.expected
    && !(sessions.get(name) || {}).peer
    ? exitedRowSnapshot(name, code, meta)
    : null;
  if (activeSession === name && meta && meta.expected && !archivedEntry) respawnFocus.set(name, Date.now());
  if (meta && meta.expected && !archivedEntry) {
    const row = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
    if (row) respawnSnapshots.set(name, { snap: rowSnapshot(name, row), at: Date.now() });
  }
  removeSession(name);
  if (archivedEntry) {
    archivingSessions.delete(name);
    addArchivedSessionToSidebar(archivedEntry);
    refreshSidebarView();
    return;
  }
  if (failedEntry) {
    addFailedSessionToSidebar(failedEntry);
    scheduleSidebarRelayout();
    return;
  }
  if (exitedEntry) {
    addExitedSessionToSidebar({ ...exitedEntry, exitedAt: Date.now() });
    scheduleSidebarRelayout();
  }
  // Deliberate exits (expected:true) and clean self-exits stay silent. AGENT-ONLY on
  // purpose: intent-spawned bash that fast-fails at code≠0 would otherwise storm toasts.
  // Every exit still lands in the IPC log, so narrowing the toast hides nothing.
  if (meta && meta.agentType && !meta.expected && (code !== 0 || meta.signal)) {
    if (meta.missingTool) {
      showToast(
        `${name} couldn't start: the \`${meta.missingTool}\` CLI wasn't found on PATH. Install it and try again.`,
        { kind: 'error', duration: 15000 },
      );
    } else {
      const why = meta.signal ? `signal ${meta.signal}` : `code ${code}`;
      const tail = meta.lastOutput ? ` Last output: ${meta.lastOutput.split('\n').join(' / ')}` : '';
      showToast(`${name} exited unexpectedly (${why}).${tail}`, { kind: 'error', duration: 15000 });
    }
  }
});

window.api.onSelectionSent((name) => drawerHost.onSelectionSent(name));

function seatActivity(row) {
  return row.dataset.attention ? 'attention' : row.dataset.activity || 'idle';
}

function forwardSeatActivity(seat, activity, since) {
  if (!seat) return;
  if (seat.stream) seat.stream.setTurnRunning(activity, since);
  if (seat.liveSplit) seat.liveSplit.setTurnRunning(activity, since);
  if (seat.composerEl) seat.composerEl.placeholder = activity === 'thinking' || activity === 'attention' ? COMPOSER_RUNNING_PLACEHOLDER : COMPOSER_PLACEHOLDER;
}

function rowInTurn(name) {
  const row = name ? sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`) : null;
  return !!row && row.dataset.activity === 'thinking';
}

window.api.onSessionActivity((name, state, turnEnd) => {
  const seat = sessions.get(name);
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  const since = state !== 'thinking' ? null : el && el.dataset.activity === 'thinking' && el.dataset.thinkingSince ? Number(el.dataset.thinkingSince) : Date.now();
  forwardSeatActivity(seat, el && el.dataset.attention ? 'attention' : state, since);
  if (!el) return;
  // Thinking-duration stamp: the amber dot alone makes a 3s turn and a wedged
  // agent look identical. Stamp the ENTRY into thinking (not every repeat
  // event) so the badge tick + hover card can show elapsed time; any other
  // state clears both.
  if (state === 'thinking') {
    if (el.dataset.activity !== 'thinking') el.dataset.thinkingSince = String(since);
  } else if (el.dataset.thinkingSince) {
    delete el.dataset.thinkingSince;
    applyThinkBadge(el);
  }
  el.dataset.activity = state;
  if (webSpeech) webSpeech.activity(name, state, turnEnd);
  sidebarMeta.set(name, { ...(sidebarMeta.get(name) || {}), lastActivityTs: Date.now() });
  scheduleSidebarRelayout();
});

window.api.onSessionCompacting((name, c) => {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!el) return;
  applyCompacting(el, c);
});

window.api.onSessionAttention((name, attn) => {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  const activity = attn ? 'attention' : (el && el.dataset.activity) || 'idle';
  forwardSeatActivity(sessions.get(name), activity, activity === 'thinking' ? Number(el.dataset.thinkingSince) || Date.now() : null);
  if (!el) return;
  if (attn) {
    el.dataset.attention = attn.kind;
    el.dataset.attentionMsg = attn.message || '';
    if (window.__CLODEX_WEB__ && !document.hasFocus()) webNotifier.raise(attentionNotice(name, attn), openRequestsFromNotice);
  } else {
    delete el.dataset.attention;
    delete el.dataset.attentionMsg;
  }
  if (el.dataset.ephemeral) scheduleSidebarRelayout();
  if (window.__CLODEX_WEB__) updateWindowTitle();
});


const peerStatuses = new Map(); // peerId -> status from peer-state events
const peerTunnels = new Map();  // peerId -> managed-tunnel status (may lag peerStatuses)
const peerWebTunnels = new Map();
let ourAppVersion = null;
window.api.getVersion().then((v) => { ourAppVersion = v || null; }).catch(() => {});

const ctxPct = new Map();
const ctxTokens = new Map(); // name -> { used, size, cost, model }

// Context heaviness thresholds (absolute tokens), mirroring status-line.sh's
// WARN_TOKENS / HEAVY_TOKENS so the bar and the statusline agree on color.
// Absolute, not %: long context degrades quality regardless of the window cap.
const CTX_WARN_TOKENS = 200000;   // yellow
const CTX_HEAVY_TOKENS = 300000;  // red

function applyCtxBadge(name, pct) {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!el) return;
  const badge = el.querySelector('.session-ctx');
  if (!badge) return;
  badge.textContent = pct > 0 ? `${pct}%` : '';
  badge.dataset.level = pct >= 80 ? 'high' : pct >= 60 ? 'mid' : 'low';
}

window.api.onSessionCtx((name, pct, tok, size, cost, modelName) => {
  ctxPct.set(name, pct);
  if (typeof tok === 'number' && typeof size === 'number' && size > 0) {
    ctxTokens.set(name, { used: tok, size, cost: typeof cost === 'number' ? cost : null, model: modelName || null });
  }
  applyCtxBadge(name, pct);
  if (name === activeSession) renderProxyBar();
});

function applyAccountChip(name, label) {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!el) return;
  const chip = el.querySelector('.session-account');
  if (!chip) return;
  const show = label && label !== ACCOUNT_DEFAULT ? String(label) : '';
  if (show) el.dataset.account = show; else delete el.dataset.account;
  chip.textContent = show;
  if (show) chip.dataset.tip = `account ${show}`;
  else delete chip.dataset.tip;
}

function applyPendingBadge(name, count) {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!el) return;
  const badge = el.querySelector('.session-pending');
  if (!badge) return;
  badge.textContent = count > 0 ? `✉${count}` : '';
  badge.dataset.tip = count > 0
    ? `${count} parked message${count === 1 ? '' : 's'} waiting — click to deliver now`
    : 'Parked messages waiting — click to deliver now';
  if (count > 0) {
    window.api.peekPending(name).then((items) => {
      if (!Array.isArray(items) || items.length === 0) return;
      if (!badge.textContent) return;
      const shown = items.slice(0, 5)
        .map((m) => `• ${m.from}: ${m.snippet || '(no preview)'}`);
      const total = Math.max(count, items.length);
      const more = Math.max(0, total - shown.length);
      const lines = [
        `${total} parked message${total === 1 ? '' : 's'} — click to deliver now:`,
        ...shown,
      ];
      if (more > 0) lines.push(`…and ${more} more`);
      badge.dataset.tip = lines.join('\n');
    }).catch(() => { /* keep the plain count tip */ });
  }
}

window.api.onPendingCount((msg) => {
  if (msg && typeof msg.name === 'string') applyPendingBadge(msg.name, msg.count || 0);
});

const ticketSteps = new Map();

function applyTicketBadge(name, ticket, step = ticketSteps.get(name) || null) {
  if (step) ticketSteps.set(name, step);
  else ticketSteps.delete(name);
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!el) return;
  if (ticket) el.dataset.ticket = ticket;
  else delete el.dataset.ticket;
  paintTicketStep(el, step, Date.now());
}

window.api.onSessionTicket((msg) => {
  if (msg && typeof msg.name === 'string') applyTicketBadge(msg.name, msg.ticket || null, msg.ticketStep || null);
});

const peerFilesCount = new Map();

const PROXY_POLL_MS = 5000;
const proxyState = new Map(); // name -> { payload, at }
const filesState = new Map();
const filesUnseen = new Set();

function sessionTypeOf(name) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  return item ? (item.dataset.type || null) : null;
}
function seatTypeOf(name) {
  const peer = name ? sessions.get(name)?.peer : null;
  const far = peer ? (peerStatuses.get(peer.id)?.sessions || []).find((s) => s.name === peer.name)?.type : null;
  return far || sessionTypeOf(name);
}
function activeIsAgent() {
  const t = activeSession ? sessionTypeOf(activeSession) : null;
  return isAgentType(t);
}
function sideChannelSegs(name) {
  const segs = [];
  const pct = ctxPct.get(name);
  const sc = ctxTokens.get(name); // { used, size, cost, model }
  if (sc && sc.model) segs.push(`<span class="px-seg">${esc(sc.model)}</span>`);
  const usedTok = sc && sc.used > 0 ? sc.used : null;
  const sizeTok = sc && sc.size > 0 ? sc.size : null;
  if (usedTok != null) {
    const heavy = usedTok >= CTX_HEAVY_TOKENS ? ' px-ctx-heavy' : usedTok >= CTX_WARN_TOKENS ? ' px-ctx-warn' : '';
    if (sizeTok) {
      const p2 = Math.round((usedTok / sizeTok) * 100);
      segs.push(`<span class="px-seg${heavy}" data-tip="Context: tokens used / window size">🧠 ${fmtTokens(usedTok)}/${fmtTokens(sizeTok)} (${p2}%)</span>`);
    } else {
      segs.push(`<span class="px-seg${heavy}" data-tip="Context tokens used">🧠 ${fmtTokens(usedTok)}</span>`);
    }
  } else if (typeof pct === 'number' && pct > 0) {
    segs.push(`<span class="px-seg" data-tip="Context window used">🧠 ${pct}%</span>`);
  }
  if (sc && typeof sc.cost === 'number' && sc.cost > 0) {
    const costTxt = sc.cost >= 1 ? sc.cost.toFixed(2) : sc.cost.toFixed(4);
    segs.push(`<span class="px-seg px-cost" data-tip="Cost so far, reported by the CLI (no wirescope — no live breakdown)">~$${costTxt}</span>`);
  }
  return segs;
}
function activePeerQueryable() {
  const entry = activeSession ? sessions.get(activeSession) : null;
  if (!entry || !entry.peer) return false;
  const st = peerStatuses.get(entry.peer.id);
  return !!(st && st.online && Array.isArray(st.caps) && st.caps.includes('query'));
}
function activePeerConfigurable() {
  const entry = activeSession ? sessions.get(activeSession) : null;
  if (!entry || !entry.peer) return false;
  const st = peerStatuses.get(entry.peer.id);
  if (!st || !st.online || !Array.isArray(st.caps) || !st.caps.includes('args')) return false;
  const type = (st.sessions || []).find((s) => s.name === entry.peer.name)?.type;
  return !type || isAgentType(type);
}

// Answered off sidebarMeta's per-row read, not off the active session: the
// sidebar paints every row at once.
function pluginReachesSession(pluginId, sessionName) {
  const rec = getPluginCatalogCache().find((p) => String(p.id) === String(pluginId));
  return seatHasPlugin(pluginId, (sidebarMeta.get(sessionName) || {}).plugins, !!(rec && rec.shipped));
}

const dock = createDock({
  showToast,
  getSettings: () => window.api.getSettings(),
  setSettings: (patch) => window.api.setSettings(patch),
  loadView: () => window.api.getSidebarView().then((res) => (res && res.ok ? res.view : null)),
  saveView: (patch) => window.api.setSidebarView(patch),
});

const pluginBar = initPluginHost({
  getActiveSession: () => activeSession,
  sessionTypeOf, activeIsAgent, activePeerQueryable, activePeerConfigurable,
  scheduleSidebarRelayout,
  scheduleStatusBarRelayout,
  getWorkspaceId: () => currentWorkspaceId,
  listSessions: () => window.api.listSessions(),
  openPath: (p) => window.api.fileOpen(p),
  showToast,
  selectDirectory: () => window.api.selectDirectory(),
  pluginReachesSession,
  dock,
});

async function activatePluginRenderer(id) {
  let reported = false;
  try {
    const reg = window.__CLODEX_PLUGIN_REGISTRY__;
    const args = window.__CLODEX_WEB__
      ? [id, { source: !(reg && typeof reg.get === 'function' && reg.get(id)) }]
      : [id];
    const info = await window.api.pluginInvoke('_host', 'renderer.info', args);
    if (!info || !info.ok || !info.rendererPath) return false;
    const mod = requirePluginRenderer(info.rendererPath, id, info.source);
    if (!mod) return false;
    pluginBar.activate(id, mod, {
      invoke: (pid, method, args) => window.api.pluginInvoke(pid, method, args),
      css: info.css,
    });
    reported = true;
    // Report the OUTCOME, not just the failure: a success is what clears a
    // stale strike, and "consecutive" only means anything if success counts.
    try { await window.api.pluginInvoke('_host', 'renderer.report', [id, true]); } catch {}
    return true;
  } catch (e) {
    console.error(`[plugin:${id}] renderer activation failed`, e);
    if (!reported) {
      try { await window.api.pluginInvoke('_host', 'renderer.report', [id, false, String((e && e.message) || e)]); } catch {}
    }
    return false;
  }
}

// require() of an absolute path works only because contextIsolation is off by design here.
// The web bundle cannot: a shipped half comes from the registry, any other from source text.
function requirePluginRenderer(rendererPath, id, source) {
  const reg = window.__CLODEX_PLUGIN_REGISTRY__;
  if (reg && typeof reg.get === 'function') {
    const mod = reg.get(id);
    if (mod) return mod;
  }
  if (typeof source === 'string') return evalRendererModule(source, id);
  if (window.__CLODEX_WEB__ || !window.require) return null;
  return window.require(rendererPath);
}

async function loadPluginRenderers() {
  if (!window.api.pluginCatalog) return;
  let catalog = null;
  try { catalog = await window.api.pluginCatalog(); } catch { return; }
  setPluginCatalogCache(catalog || []);
  for (const p of catalog || []) {
    if (!p || !p.enabled) continue;
    await activatePluginRenderer(p.id);
  }
}
loadPluginRenderers();

if (window.api.onPluginEvent) {
  window.api.onPluginEvent(async (pluginId, topic, payload) => {
    if (pluginId === '_host' && topic === 'plugin-state' && payload && payload.id) {
      if (payload.enabled) {
        try { setPluginCatalogCache((await window.api.pluginCatalog()) || []); } catch {}
        await activatePluginRenderer(payload.id);
      } else pluginBar.dispose(payload.id);
      if (pluginsOverlay && !pluginsOverlay.classList.contains('hidden')) renderPluginsDialog();
      return;
    }
    if (pluginId !== '_host') pluginBar.deliverEvent(pluginId, topic, payload);
  });
}

// Assigned when the voice popover island is initialised, far below. A direct
// reference to that const would be a TDZ throw: renderSessionActions is hoisted
// and the bar can be painted by a restore before the island exists.
let voiceBarActionHtml = () => '';

function renderSessionActions(holdHtml = '') {
  const el = document.getElementById('proxy-actions');
  if (!el) return;
  const type = activeSession ? sessionTypeOf(activeSession) : null;
  const activeEntry = activeSession ? sessions.get(activeSession) : null;
  const voiceBtn = activeEntry && !activeEntry.peer ? voiceBarActionHtml() : '';
  const btns = [];
  if (!isAgentType(type) && voiceBtn) btns.push(voiceBtn);
  if (isAgentType(type)) {
    const nFiles = (filesState.get(activeSession) || []).length;
    if (type === 'claude' || nFiles > 0) {
      const label = nFiles > 0 ? `📄 ${nFiles} file${nFiles === 1 ? '' : 's'}` : '📄 files';
      const unseen = filesUnseen.has(activeSession) ? ' px-files-new' : '';
      btns.push(`<button class="px-action${unseen}" data-act="files" data-tip="Files this agent's tools touched — click to view or diff">${label}</button>`);
    }
    if (voiceBtn) btns.push(voiceBtn);
    btns.push('<button class="px-action" data-act="session-menu" data-tip="Session actions — tools, skills, agents, intents, plugins, settings, history, reload">⚙ session ▾</button>');
  }
  if (activePeerQueryable()) {
    const nFiles = peerFilesCount.has(activeSession)
      ? peerFilesCount.get(activeSession)
      : (filesState.get(activeSession) || []).length;
    const label = nFiles > 0 ? `📄 ${nFiles} file${nFiles === 1 ? '' : 's'}` : '📄 files';
    const unseen = filesUnseen.has(activeSession) ? ' px-files-new' : '';
    btns.push(`<button class="px-action${unseen}" data-act="files" data-tip="Files this agent's tools touched (on its own machine) — click to view or diff">${label}</button>`);
  }
  if (activePeerConfigurable()) {
    btns.push('<button class="px-action" data-act="peer-edit" data-tip="Edit this remote session\'s settings (args, prompts, tools, skills…)">⚙ Edit Session</button>');
  }
  el.innerHTML = btns.join('') + pluginBar.statusBarHtml() + (holdHtml || '');
}

function canOpenWirescope(url) {
  return !window.__CLODEX_WEB__ || require('./web/api-shim').canOpenWirescope(url);
}

function renderProxyBar() {
  const bar = document.getElementById('proxy-bar');
  if (!bar) return;
  const main = document.getElementById('main');
  const tele = document.getElementById('proxy-telemetry');
  renderSessionActions();
  const st = activeSession ? proxyState.get(activeSession) : null;
  if (!st || !st.payload) {
    if (activeIsAgent() || activePeerQueryable() || activePeerConfigurable() || pluginBar.hasVisibleContribution()) {
      bar.style.display = '';
      if (main) main.classList.add('has-proxy-bar');
      tele.className = '';
      tele.innerHTML = activeIsAgent() ? sideChannelSegs(activeSession).join('<span class="px-sep">·</span>') : '';
    } else {
      bar.style.display = 'none';
      if (main) main.classList.remove('has-proxy-bar');
    }
    return;
  }
  const p = st.payload;
  bar.style.display = '';
  if (main) main.classList.add('has-proxy-bar');

  if (!p.linked) {
    tele.className = 'px-muted';
    tele.textContent = 'proxy: no live session for this agent';
    renderSessionActions(buildProxyExtras(p));
    return;
  }

  const ageMs = Date.now() - st.at;
  const stale = ageMs > PROXY_POLL_MS * 2;
  const dead = ageMs > PROXY_POLL_MS * 4;
  tele.className = dead ? 'px-dead' : (stale ? 'px-stale' : '');

  const segs = [];
  if (p.model) segs.push(`<span class="px-seg">${esc(p.model)}</span>`);
  // Real context usage. Token COUNT prefers wirescope's live input_tokens (it
  // updates even while the session is idle/unfocused — the statusline can't);
  // the window SIZE is off-wire, so it comes from the CLI statusline side-
  // channel. With both we show "201k/1M (20%)" — 20% of 1M reads very
  // differently from 20% of 200k. Degrades to side-channel tokens, then bare %,
  // then the proxy's message count (Codex, "msg" so it can't read as minutes).
  const pct = ctxPct.get(activeSession);
  const sc = ctxTokens.get(activeSession); // { used, size } from CLI side-channel
  const wireTok = p.context && typeof p.context.inputTokens === 'number' ? p.context.inputTokens : null;
  const usedTok = wireTok != null ? wireTok : (sc && sc.used > 0 ? sc.used : null);
  const sizeTok = sc && sc.size > 0 ? sc.size : null;
  const ctxUtil = !!(p.capabilities && p.capabilities.context_utilization);
  const peerQueries = Array.isArray(p.queries) ? p.queries : [];
  const ctxClickable = !!(p.linked && p.capabilities &&
    (p.capabilities.context_composition || p.capabilities.context_view || ctxUtil))
    || peerQueries.includes('ctx');
  const ctxCls = ctxClickable ? ' px-ctx-btn' : '';
  const ctxAttr = ctxClickable ? ' data-act="ctx"' : '';
  const ctxTip = ctxClickable
    ? (ctxUtil ? 'Click for context + tool-utilization breakdown' : 'Click for context breakdown')
    : null;
  if (usedTok != null && usedTok > 0) {
    const heavy = usedTok >= CTX_HEAVY_TOKENS ? ' px-ctx-heavy' : usedTok >= CTX_WARN_TOKENS ? ' px-ctx-warn' : '';
    if (sizeTok) {
      const p2 = Math.round((usedTok / sizeTok) * 100);
      segs.push(`<span class="px-seg${heavy}${ctxCls}"${ctxAttr} data-tip="${ctxTip || 'Context: tokens used / window size'}">🧠 ${fmtTokens(usedTok)}/${fmtTokens(sizeTok)} (${p2}%)</span>`);
    } else {
      segs.push(`<span class="px-seg${heavy}${ctxCls}"${ctxAttr} data-tip="${ctxTip || 'Context tokens used'}">🧠 ${fmtTokens(usedTok)}</span>`);
    }
  } else if (typeof pct === 'number' && pct > 0) {
    segs.push(`<span class="px-seg${ctxCls}"${ctxAttr} data-tip="${ctxTip || 'Context window used'}">🧠 ${pct}%</span>`);
  } else if (p.context && p.context.messages != null) {
    // esc(): p.context arrives from a peer's HTTP body (peer-client JSON.parse
    // -> peerProxyView, which passes context through by reference) and the
    // guard above is `!= null`, which a string satisfies. Unescaped here is
    // local code execution, not XSS — the renderer has require().
    segs.push(`<span class="px-seg${ctxCls}"${ctxAttr} data-tip="${ctxTip || 'Messages in context'}">🧠 ${esc(p.context.messages)} msg</span>`);
  }
  const tSeg = turnSeg(p);
  if (tSeg) segs.push(`<span class="px-seg" data-tip="${esc(tSeg.tip)}">${esc(tSeg.text)}</span>`);
  const rSeg = reqSeg(p);
  if (rSeg) segs.push(`<span class="px-seg" data-tip="${esc(rSeg.tip)}">${esc(rSeg.text)}</span>`);
  if (p.warmth && adapterFor(seatTypeOf(activeSession))?.caps.warmth) {
    let txt;
    if (dead) {
      txt = '🔥 ?';
    } else if (p.warmth.state === 'warm' && p.warmth.remaining_s != null) {
      const remaining = p.warmth.remaining_s - ageMs / 1000;
      txt = remaining > 0 ? `🔥 ${stale ? '~' : ''}${fmtCountdown(remaining)}` : '❄️ cold';
    } else {
      txt = '❄️ cold';
    }
    segs.push(`<span class="px-seg px-warm">${txt}</span>`);
  }
  const cSeg = costSeg(p);
  if (cSeg) {
    const timeline = !!(p.capabilities && p.capabilities.context_timeline && p.base && p.sessionId)
      || peerQueries.includes('cost');
    if (timeline) {
      segs.push(`<span class="px-seg px-cost px-ctx-btn" data-act="cost" data-tip="${esc(cSeg.tip)} — click for the cost summary">${esc(cSeg.text)}</span>`);
    } else {
      segs.push(`<span class="px-seg px-cost" data-tip="${esc(cSeg.tip)} (wirescope)">${esc(cSeg.text)}</span>`);
    }
  } else if (sc && typeof sc.cost === 'number' && sc.cost > 0) {
    const costTxt = sc.cost >= 1 ? sc.cost.toFixed(2) : sc.cost.toFixed(4);
    segs.push(`<span class="px-seg px-cost" data-tip="Cost so far, reported by the CLI (no wirescope — no live breakdown)">~$${costTxt}</span>`);
  }
  if (p.refusals > 0) segs.push(`<span class="px-seg px-refusal">⚠ ${p.refusals}</span>`);
  // Report GENUINE busts only: exclude fault:self entirely (the per-turn thinking-strip
  // microbusts every active session makes by construction) and subtract each class's
  // restart_between (the one-time proxy-restart re-cache tax) — real = count − restart_between.
  // No chip at all when nothing genuine remains, which is every steady session by design.
  const bsum = p.busts;
  if (bsum && Array.isArray(bsum.classes)) {
    const genuineCount = genuineBustCount(bsum.classes);
    if (genuineCount > 0) {
      const contentCls = bsum.classes.filter((c) => c && c.fault === 'content' && genuineBustWeight(c) > 0);
      const contentCount = genuineBustCount(contentCls);
      const loud = contentCount > 0;
      const clickable = !!(p.base && p.sessionId) || peerQueries.includes('bust');
      const cls = `px-seg px-bust${loud ? ' px-bust-loud' : ''}${clickable ? ' px-ctx-btn' : ''}`;
      const tip = loud
        ? `${contentCount} genuine cache-bust${contentCount === 1 ? '' : 's'} from a real prefix change — ${esc((contentCls[0] && contentCls[0].fix_hint) || 'inspect what changed')}.${clickable ? ' Click to inspect.' : ''}`
        : `${genuineCount} cache-bust${genuineCount === 1 ? '' : 's'} from the cache going cold — expected, nothing changed.${clickable ? ' Click to inspect.' : ''}`;
      const attrs = clickable ? ' data-act="bust"' : '';
      segs.push(`<span class="${cls}"${attrs} data-tip="${tip}">💥 ${genuineCount}</span>`);
    }
  }
  const wsSeg = wirescopeSegment(p.base, p.sessionId, canOpenWirescope(p.base));
  if (wsSeg) segs.push(wsSeg);

  tele.innerHTML = segs.join('<span class="px-sep">·</span>');
  renderSessionActions(buildProxyExtras(p));
}

// VISIBILITY of these two controls is gated on advertised capability + persisted state;
// ACTIONABILITY (enabled vs disabled) on the live link. Gating presence on the link makes
// the strip button vanish on every blip, and on a downgraded capability probe —
// strip_thinking.available is a static deployment property, latched main-side per base,
// so a probe that omits it must not retract the button.
function buildProxyExtras(p) {
  const actionable = !!(p.linked && p.base && p.sessionId);

  let holdHtml = '';
  if (p.capabilities && p.capabilities.hold) {
    if (actionable && p.hold) {
      // `until` re-anchors to the last real turn, so this slides forward as the
      // session is used — it's "stays warm ~N more hours if idle", not a fixed
      // countdown. pingable=false → armed but waiting for the next turn to fire.
      // A perpetual hold has no deadline: it must never borrow the countdown
      // branch, which would render `until` (null) as a remaining time.
      const always = !!p.hold.always;
      const untilS = typeof p.hold.until === 'number' ? p.hold.until : null;
      const remH = untilS != null ? Math.max(0, (untilS - Date.now() / 1000) / 3600) : null;
      const remTxt = remH == null ? '' : (remH < 1 ? ` ~${Math.round(remH * 60)}m` : ` ~${remH.toFixed(1)}h`);
      const pending = p.pingable === false;
      const label = pending ? '🔒 armed' : (always ? '🔒 held always' : `🔒 held${remTxt}`);
      const tip = pending
        ? 'Armed — starts keeping warm after the next turn. Click to change or stop.'
        : (always
          ? 'Keeping cache warm indefinitely — no deadline, and it re-arms itself after a restart. Click to change or stop.'
          : 'Keeping cache warm. Click to change or stop.');
      holdHtml = `<button class="px-hold" data-act="warm-menu" data-held="1" data-tip="${tip}">${label}</button>`;
    } else if (actionable) {
      holdHtml = `<button class="px-hold" data-act="warm-menu" data-tip="Keep prompt cache warm">🔥 keep warm</button>`;
    } else {
      holdHtml = `<button class="px-hold" disabled data-tip="Keep prompt cache warm — waiting for a live proxy session">🔥 keep warm</button>`;
    }
  }

  let stripHtml = '';
  const stripCap = p.capabilities && p.capabilities.strip_thinking;
  if (stripCap && stripCap.available) {
    const lvl = typeof p.stripLevel === 'number' ? p.stripLevel : 0;
    const label = lvl === 0 ? '🧠 strip' : `🧠 strip L${lvl}`;
    const tip = !actionable
      ? `Wire stripping${lvl > 0 ? ` — level ${lvl} saved` : ''}. Waiting for a live proxy session to change it.`
      : (lvl === 0
        ? 'Wire stripping is off. Level 1 removes earlier thinking from each request; level 2 also rewrites earlier tool results. Click to choose a level.'
        : `Strip level ${lvl} active${lvl >= 2 ? ' (thinking + edit-acks + failed-call stubs)' : ' (prior-turn thinking)'}. Click to change.`);
    stripHtml = `<button class="px-action px-strip${lvl > 0 ? ' is-on' : ''}"${actionable ? '' : ' disabled'} data-act="strip-menu" data-level="${lvl}" data-tip="${esc(tip)}">${label}</button>`;
  }

  return stripHtml + holdHtml;
}

// Lightweight per-second update: refresh only the countdown text + staleness
// class, leaving the keep-warm buttons (and their hover state) untouched.
function tickProxyBar() {
  const bar = document.getElementById('proxy-bar');
  if (!bar || bar.style.display === 'none' || !activeSession) return;
  const st = proxyState.get(activeSession);
  if (!st || !st.payload || !st.payload.linked || !st.payload.warmth) return;
  const p = st.payload;
  const ageMs = Date.now() - st.at;
  const stale = ageMs > PROXY_POLL_MS * 2, dead = ageMs > PROXY_POLL_MS * 4;
  const tele = document.getElementById('proxy-telemetry');
  if (!tele) return;
  tele.classList.toggle('px-stale', stale && !dead);
  tele.classList.toggle('px-dead', dead);
  const w = tele.querySelector('.px-warm');
  if (!w) return;
  if (dead) w.textContent = '🔥 ?';
  else if (p.warmth.state === 'warm' && p.warmth.remaining_s != null
           && p.warmth.remaining_s - ageMs / 1000 > 0) {
    w.textContent = `🔥 ${stale ? '~' : ''}${fmtCountdown(p.warmth.remaining_s - ageMs / 1000)}`;
  } else w.textContent = '❄️ cold';
}

function applyWarmBadge(name) {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!el) return;
  const badge = el.querySelector('.session-warm');
  const st = proxyState.get(name);
  const p = st && st.payload;
  const isCodex = el.dataset.type === 'codex';

  if (badge) {
    if (isCodex || !p || !p.linked || !p.warmth) {
      badge.textContent = '';
      badge.dataset.state = '';
    } else {
      const ageMs = Date.now() - st.at;
      const remaining = p.warmth.remaining_s != null ? p.warmth.remaining_s - ageMs / 1000 : null;
      if (ageMs > PROXY_POLL_MS * 4) {
        badge.textContent = '?'; badge.dataset.state = 'stale';
      } else if (p.warmth.state === 'warm' && remaining != null && remaining > 0) {
        badge.textContent = fmtMinutes(remaining);
        badge.dataset.state = remaining < 300 ? 'low' : 'warm';
      } else {
        badge.textContent = 'cold'; badge.dataset.state = 'cold';
      }
    }
  }
  el.dataset.refusal = (p && p.linked && p.refusals > 0) ? '1' : '';
}

// The plan quota is the ACCOUNT's, so the drawer bar shows one readout PER
// ACCOUNT and none per session. Two sources feed it: our own wire's response
// headers (`wire-quota`, turn-frequency, preferred, labelled by the seat's
// account) and the wirescope poller's `/_status` block, the fallback for
// sessions not routed through our wire. `quotaChips` holds the whole selection
// rule — pickQuota per account, including the void-on-roll check that needs the
// absolute reset — so it can be unit-tested; this only gathers the candidates.
//
// No session-type filter here, and none is needed: a codex turn carries no
// ratelimit headers, so a codex seat contributes no reading by construction.
let wireQuota = null;
let wireQuotaAccounts = [];
let wireQuotaPayload = null;
function refreshQuotaChip() {
  const entries = [];
  for (const e of wireQuotaAccounts) entries.push({ ...e, source: 'wire' });
  const haveDefault = wireQuotaAccounts.some((e) => e.account === 'default');
  if (!haveDefault) {
    for (const [, st] of proxyState) {
      if (!st || !st.payload || !st.payload.quota) continue;
      entries.push({ account: 'default', quota: st.payload.quota, at: st.at || 0, source: 'wirescope' });
    }
  }
  // Client-side age, not just the server's age_s: if the source stops
  // delivering, age_s freezes at whatever it last said and the chip would keep
  // claiming freshness it does not have. Re-run every second from the interval
  // below so a dead source visibly dims instead of lying quietly.
  drawerHost.setQuota(quotaChips(entries));
  refreshAuthBanner(proxyState.values(), lastAccounts);
}

function acceptWireQuota(payload, at = Date.now()) {
  const rows = (payload && Array.isArray(payload.accounts)) ? payload.accounts : [];
  const next = [];
  for (const row of rows) {
    const shaped = shapeQuota(row, { quota: true });
    if (shaped) next.push({ account: row.account || 'default', quota: shaped, at });
  }
  wireQuotaAccounts = next;
  wireQuotaPayload = payload || null;
  const latest = shapeQuota(payload && payload.latest, { quota: true });
  wireQuota = latest ? { quota: latest, at } : null;
  return next.length > 0 || latest != null;
}

window.api.onSessionProxy((name, payload) => {
  proxyState.set(name, { payload, at: proxyReceivedAt(payload) });
  applyWarmBadge(name);
  applySubagents(name);
  refreshQuotaChip();
  // The drawer's chip strip is window-wide, so it re-reads all of proxyState
  // rather than this one payload — no argument to pass.
  refreshActivityChips();
  if (name === activeSession) renderProxyBar();
});

// Account plan quota off our own wire. The capability gate `shapeQuota` applies
// to a wirescope payload is about a proxy too old to compute the block; our own
// wire computes it or sends nothing at all, so the capability is satisfied by
// the message existing.
window.api.onWireQuota((payload) => {
  acceptWireQuota(payload);
  refreshQuotaChip();
  prefsSubscriptions.onQuota();
});

// The broadcast above fires only on a forwarded turn, so a reading restored
// from disk needs this pull to reach a window opened before the first turn —
// which is the blank-at-launch case the persistence exists to fix. `at` is the
// reading's OWN age, not now: stamping it now would render a reading from last
// week at full confidence.
if (window.api.getWireQuota) {
  window.api.getWireQuota().then((payload) => {
    const shaped = shapeQuota(payload && payload.latest, { quota: true });
    if (!shaped) return;
    const ageMs = (shaped.ageS || 0) * 1000;
    const at = Date.now() - ageMs;
    // A turn can complete inside this round trip — plausible on a restart with
    // active seats — and the broadcast it fires is fresher than what we asked
    // for. Assigning unconditionally would put the restored reading back until
    // the next turn.
    if (!wireQuota || wireQuota.at < at) acceptWireQuota(payload, at);
    refreshQuotaChip();
  }).catch(() => { /* no wire, no reading — the chip's normal empty state */ });
}

const THINK_BADGE_MS = 2 * 60 * 1000;
const THINK_LONG_MS = 10 * 60 * 1000;
function applyCompacting(el, c) {
  if (c && c.since) {
    el.dataset.compacting = c.trigger || 'manual';
    el.dataset.compactingSince = String(c.since);
  } else {
    delete el.dataset.compacting;
    delete el.dataset.compactingSince;
  }
  applyThinkBadge(el);
}

function compactElapsedText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m ? `${m}m ${s % 60}s` : `${s}s`;
}

function applyThinkBadge(el) {
  const badge = el.querySelector('.session-think');
  if (!badge) return;
  const compactSince = Number(el.dataset.compactingSince || 0);
  if (compactSince) {
    const word = el.dataset.compacting === 'clearing' || el.dataset.compacting === 'reloading' ? `${el.dataset.compacting} ` : '';
    badge.textContent = `⧗ ${word}${compactElapsedText(Date.now() - compactSince)}`;
    badge.dataset.state = 'compact';
    return;
  }
  const since = Number(el.dataset.thinkingSince || 0);
  const elapsed = since ? Date.now() - since : 0;
  if (el.dataset.activity !== 'thinking' || elapsed < THINK_BADGE_MS) {
    badge.textContent = '';
    badge.dataset.state = '';
    return;
  }
  badge.textContent = `${Math.floor(elapsed / 60000)}m`;
  badge.dataset.state = elapsed >= THINK_LONG_MS ? 'long' : 'on';
}

// Task/background subagents share the parent's session_id on the wire, so they arrive in
// the parent's payload.subagents. Whether one is live/done/dropped is POLICY (there is no
// wire signal for "subagent done") and it lives in lib/subagent-policy.js — the drawer's
// Activity chips classify through the same copy, so the two surfaces cannot disagree.

function subagentRows(name) {
  return sessionList.querySelectorAll(`.session-child[data-parent="${CSS.escape(name)}"]`);
}

function applySubagents(name) {
  const item = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!item) { return; } // tab gone — child rows (siblings) get cleared on removal
  const st = proxyState.get(name);
  const p = st && st.payload;
  const ageS = st ? (Date.now() - st.at) / 1000 : 0;
  const dead = ageS > PROXY_POLL_MS * 4 / 1000;
  const subs = (p && p.linked && !dead && Array.isArray(p.subagents)) ? p.subagents : [];

  const live = [];
  for (const s of subs) {
    const state = classifySubagent(s, ageS);
    if (state) live.push({ s, state });
  }

  const existing = subagentRows(name);
  if (!live.length) { existing.forEach((el) => el.remove()); return; }

  // Reconcile by key: update in place where possible so a row's identity (and
  // its click handler) survives a re-render, append the rest after the parent.
  const have = new Map();
  existing.forEach((el) => have.set(el.dataset.key, el));
  const seen = new Set();
  let anchor = item;
  for (const { s, state } of live) {
    seen.add(s.key);
    let row = have.get(s.key);
    if (!row) {
      row = document.createElement('div');
      row.className = 'session-child';
      row.dataset.parent = name;
      row.dataset.key = s.key;
      row.innerHTML = '<span class="child-dot"></span><span class="child-label"></span><span class="child-meta"></span>';
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        openActivityFeed(name, s.key, s.label || s.key);
      });
    }
    row.dataset.state = state;
    row.style.display = item.style.display;
    const costTxt = (typeof s.estUsd === 'number') ? `~${fmtUsd(s.estUsd)}` : '';
    row.title = `${s.label || s.key}${s.model ? ' · ' + s.model : ''}`
      + `${s.requests ? ' · ' + s.requests + ' turn' + (s.requests === 1 ? '' : 's') : ''}`
      + `${costTxt ? ' · ' + costTxt : ''}\nClick for live activity`;
    row.querySelector('.child-label').textContent = s.label || s.key;
    row.querySelector('.child-meta').textContent =
      [s.requests ? `${s.requests}` : '', costTxt].filter(Boolean).join(' · ');
    if (anchor.nextSibling !== row) anchor.after(row);
    anchor = row;
  }
  existing.forEach((el) => { if (!seen.has(el.dataset.key)) el.remove(); });
  // A sub that ages out of the sidebar does NOT close its Activity feed: the
  // captured history is the reason the drawer replaced the popover, and the
  // chip stays (styled `ended`) for as long as it holds turns.
}


initSessionHovercard({
  sessionList, proxyState, ctxPct, ctxTokens,
  proxyPollMs: PROXY_POLL_MS, typeGlyph,
});

initTooltips();

// --- Toast bubbles -----------------------------------------------------------
// Transient bottom-right notifications; auto-dismisses unless opts.sticky.
// Body text is set via textContent (never innerHTML) so a session name can't
// inject markup.
function showToast(msg, opts = {}) {
  const host = document.getElementById('toast-host');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast' + (opts.kind ? ' toast-' + opts.kind : '');
  const body = document.createElement('span');
  body.className = 'toast-msg';
  body.textContent = msg;
  const close = document.createElement('button');
  close.className = 'toast-close';
  close.title = 'Dismiss';
  close.innerHTML = '&times;';
  el.appendChild(body);
  el.appendChild(close);
  let done = false;
  const dismiss = () => {
    if (done) return; done = true;
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  };
  close.addEventListener('click', (e) => { e.stopPropagation(); dismiss(); });
  if (opts.onClick || opts.name) {
    el.classList.add('toast-clickable');
    el.addEventListener('click', () => {
      if (opts.onClick) opts.onClick();
      else if (sessions.has(opts.name)) switchSession(opts.name);
      dismiss();
    });
  }
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  if (!opts.sticky) setTimeout(dismiss, opts.duration || 9000);
  dismiss.set = (text) => { body.textContent = text; };
  return dismiss;
}

// Scoped to kept-warm holds (ttl_s > the horizon): a plain ~5-min Anthropic cache has a
// lifetime no longer than the horizon, so this would fire the instant it warms.
const WARM_WARN_S = 300;
const warmWarned = new Set(); // names warned in the current warm episode

function checkWarmthCooldown(name) {
  const st = proxyState.get(name);
  const p = st && st.payload;
  if (!p || !p.linked || !p.warmth || p.warmth.state !== 'warm' || p.warmth.remaining_s == null) {
    warmWarned.delete(name); return;
  }
  const ageMs = Date.now() - st.at;
  if (ageMs > PROXY_POLL_MS * 4) return; // payload dead — don't warn on a stale projection
  const ttl = p.warmth.ttl_s;
  if (ttl != null && ttl <= WARM_WARN_S) { warmWarned.delete(name); return; } // not a kept-warm hold
  const remaining = p.warmth.remaining_s - ageMs / 1000;
  if (remaining > WARM_WARN_S) { warmWarned.delete(name); return; } // re-warmed / still plenty
  if (remaining <= 0) { warmWarned.delete(name); return; }          // already cold — re-arm next episode
  if (!warmWarned.has(name)) {
    warmWarned.add(name);
    const mins = Math.max(1, Math.round(remaining / 60));
    const entry = sessions.get(name);
    const disp = entry && entry.peer
      ? `${entry.peer.name}@${peerAddress(peerStatuses.get(entry.peer.id))}`
      : name;
    showToast(`${disp}: cache going cold in ~${mins} min.`, { kind: 'warm', name });
  }
}

setInterval(() => {
  for (const name of proxyState.keys()) { applyWarmBadge(name); checkWarmthCooldown(name); applySubagents(name); }
  for (const el of sessionList.querySelectorAll('.session-item[data-thinking-since], .session-item[data-compacting-since]')) applyThinkBadge(el);
  for (const el of sessionList.querySelectorAll('.session-item[data-loop]')) paintTicketStep(el, ticketSteps.get(el.dataset.name) || null, Date.now());
  tickProxyBar();
  // Staleness is time-based, so it has to be re-evaluated on the clock rather
  // than only when a payload arrives — the case it exists for is payloads
  // NOT arriving.
  refreshQuotaChip();
  prefsSubscriptions.tick();
  const shownSeat = activeSession ? sessions.get(activeSession) : null;
  if (shownSeat && shownSeat.liveSplit) shownSeat.liveSplit.repaint();
}, 1000);

(() => {
  const bar = document.getElementById('proxy-bar');
  if (!bar) return;
  const openPopoverOnPress = (e) => {
    if (e.button !== 0 || !activeSession) return;
    const ctxSeg = e.target.closest('[data-act="ctx"]');
    if (ctxSeg) { Promise.resolve(openContextPopover(activeSession, ctxSeg)).catch(() => {}); return; }
    const costSeg = e.target.closest('[data-act="cost"]');
    if (costSeg) { openCostPopover(activeSession, costSeg); return; }
    const bustSeg = e.target.closest('[data-act="bust"]');
    if (bustSeg) { openBustPopover(activeSession, bustSeg); return; }
  };
  const runBarActionOnClick = async (e) => {
    const link = e.target.closest('.px-link');
    if (link && link.dataset.url) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) {
        window.api.openExternal(link.dataset.url);
      } else {
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg');
        window.api.openWirescope(link.dataset.url, bg);
      }
      return;
    }
    // Plugin segments (namespaced data-act on a .px-seg) — checked before the
    // .px-action chain because a plugin segment is a span, not a button.
    const pluginSeg = e.target.closest('.px-seg.px-plugin[data-act]');
    if (pluginSeg && pluginBar.handleBarClick(pluginSeg.dataset.act, pluginSeg)) return;
    const action = e.target.closest('.px-action');
    if (action && activeSession) {
      // Plugin acts are namespaced "<pluginId>:<id>", so a colon is by
      // construction a plugin's — core acts never contain one.
      if (action.dataset.act.includes(':')) {
        pluginBar.handleBarClick(action.dataset.act, action);
        return;
      }
      if (action.dataset.act === 'files') openFilesPopover(activeSession, action);
      else if (action.dataset.act === 'voice') openVoicePopover(action);
      else if (action.dataset.act === 'peer-edit') {
        openPeerArgs(activeSession);
      }
      else if (action.dataset.act === 'session-menu') {
        if (isSessionMenuOpen()) closeSessionMenu();
        else openSessionMenu(action, sessionTypeOf(activeSession), (act, anchor) => routeSessionAction(act, anchor),
          pluginBar.menuEntriesFor(sessionTypeOf(activeSession)));
      }
      else if (action.dataset.act === 'strip-menu') {
        if (isStripMenuOpen()) closeStripMenu();
        else openStripMenu(action, Number(action.dataset.level) || 0);
      }
      return;
    }
    const btn = e.target.closest('.px-hold');
    if (!btn || !activeSession || btn.dataset.act !== 'warm-menu') return;
    if (isWarmMenuOpen()) closeWarmMenu();
    else openWarmMenu(btn, btn.dataset.held === '1');
  };
  bar.addEventListener('mousedown', openPopoverOnPress);
  bar.addEventListener('click', runBarActionOnClick);
})();

const {
  openWarmMenu, closeWarmMenu, isWarmMenuOpen,
  openStripMenu, closeStripMenu, isStripMenuOpen,
  openSessionMenu, closeSessionMenu, isSessionMenuOpen,
  openHistoryMenu, doHardRestart,
} = initSessionMenus({
  getActiveSession: () => activeSession, proxyState, sessionList,
  switchSession, restartOrFailRow,
});

function routeSessionAction(act, anchor) {
  if (!activeSession) return;
  if (act.includes(':') && pluginBar.handleMenuPick(act, activeSession, anchor)) return;
  if (act === 'tools') openToolsPopover(activeSession, anchor);
  else if (act === 'skills') openSkillsPopover(activeSession, anchor);
  else if (act === 'agents') openAgentsPopover(activeSession, anchor);
  else if (act === 'intents') openIntentsPopover(activeSession, anchor);
  else if (act === 'plugins') openPluginsPopover(activeSession, anchor);
  else if (act === 'edit') openArgsDialog(activeSession);
  else if (act === 'history') openHistoryMenu(activeSession, anchor);
  else if (act === 'reload') doHardRestart(activeSession);
}

const {
  openToolsPopover, openSkillsPopover, openAgentsPopover, openIntentsPopover, openPluginsPopover,
} = initChecklistPopovers({
  sessionList, restartOrFailRow, refreshSidebarMeta,
  seatPluginsOf: (name) => (sidebarMeta.get(name) || {}).plugins,
  getSessionType: sessionTypeOf,
});

const { openTeamRolesPopover } = initTeamRolesPopover({
  promptText,
  openSessionDialog: openDialog,
  openTemplate: (row) => {
    if (!row) return;
    if (row.team) {
      if (templatesDrawerOpenTeam) templatesDrawerOpenTeam(row);
      return;
    }
    openTemplateEditor(row);
  },
});

// Create Team… — a team with NO seat behind it, which is why it goes
// through teamCreateBare rather than the new-session dialog's teamCreate (that
// one writes the manifest and spawns the lead indivisibly).
//
// Validation is NOT duplicated here: createTeam refuses a bad name, a relative
// root, a duplicate name and an already-owned root with readable messages, and
// it is the writer that actually enforces them — a second copy in the dialog
// would drift from it silently. The dialog shows what the backend said.
function openCreateTeamDialog() {
  // A menu item can be clicked while its dialog is already up (the native menu
  // stays live), and each open appends its own overlay — stacked modals whose
  // hidden copies keep taking Enter. Re-focus the live one instead.
  const live = document.querySelector('.team-create-overlay');
  if (live) {
    // Only pull focus in from OUTSIDE — a second menu click while the operator is
    // mid-word in the name field must not yank them back to the root field.
    if (!live.contains(document.activeElement)) {
      const f = live.querySelector('[data-f="root"]');
      if (f) f.focus();
    }
    // Resolves null, which the caller cannot tell apart from Cancel. Harmless
    // because the only caller (the Teams menu listener) ignores the result — a
    // future caller that acts on the resolution needs a distinguishable value.
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'prompt-modal-overlay team-create-overlay';
    overlay.innerHTML = `
      <div class="prompt-modal">
        <h3>Create Team</h3>
        <div class="team-create-field">
          <label>Root directory (absolute)</label>
          <input type="text" data-f="root" spellcheck="false" placeholder="/Users/you/projects/thing">
        </div>
        <div class="team-create-field">
          <label>Team name</label>
          <input type="text" data-f="name" spellcheck="false">
        </div>
        <label class="team-create-check"><input type="checkbox" data-f="sandboxed"> Run this team in a sandbox box</label>
        <div class="team-create-error hidden"></div>
        <div class="dialog-actions">
          <div style="flex:1;"></div>
          <button class="secondary" data-act="cancel" type="button">Cancel</button>
          <button data-act="ok" type="button">Create</button>
        </div>
      </div>`;
    const rootInput = overlay.querySelector('[data-f="root"]');
    const nameInput = overlay.querySelector('[data-f="name"]');
    const sandboxedInput = overlay.querySelector('[data-f="sandboxed"]');
    const errEl = overlay.querySelector('.team-create-error');
    const okBtn = overlay.querySelector('[data-act="ok"]');
    document.body.appendChild(overlay);

    // The name follows the root's basename until the operator takes it over —
    // after that a further root edit must not overwrite what they typed.
    let nameTouched = false;
    nameInput.addEventListener('input', () => { nameTouched = true; });
    rootInput.addEventListener('input', () => {
      if (nameTouched) return;
      const base = pathBasename(rootInput.value.trim());
      nameInput.value = base ? teamNamePrefill(slugifyTeamName(base), dialogTeamNames) : '';
    });

    const done = (val) => { overlay.remove(); resolve(val); };
    const submit = async () => {
      if (okBtn.disabled) return;
      errEl.classList.add('hidden');
      const name = nameInput.value.trim();
      okBtn.disabled = true;
      okBtn.textContent = 'Creating…';
      let res;
      try {
        res = await window.api.teamCreateBare({
          name,
          root: rootInput.value.trim(),
          sandboxed: sandboxedInput.checked,
        });
      } finally {
        okBtn.disabled = false;
        okBtn.textContent = 'Create';
      }
      if (!res || !res.ok) {
        const msg = (res && res.error) || 'could not create the team';
        if (!overlay.isConnected) {
          showToast(`Create team ${name} failed: ${msg}`, { kind: 'error', duration: 12000 });
          return;
        }
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
        return;
      }
      done(res.team);
      if (res.webUrl) {
        showToast(`team ${name} is up in its box — ${res.webUrl}`, { kind: 'info', duration: 15000 });
        return;
      }
      // Land somewhere useful: the new team's roles popover, the surface the
      // operator came here to reach, rather than a dismissed dialog.
      openTeamRolesPopover(name, null);
    };
    okBtn.addEventListener('click', submit);
    overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => done(null));
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(null); });
    for (const inp of [rootInput, nameInput]) {
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation(); // keep global shortcuts out, like promptText
        if (e.key === 'Enter') submit();
        else if (e.key === 'Escape') done(null);
      });
    }
    // teamNamePrefill reads the same dialogTeamNames the new-session dialog fills;
    // refresh it here so a duplicate suffix reflects teams created since.
    window.api.teamNames()
      .then((r) => { dialogTeamNames = (r && r.names) || []; })
      .catch(() => {});
    setTimeout(() => rootInput.focus(), 50);
  });
}

// The Teams menu's two menu→renderer requests. The popover and the create dialog
// are renderer DOM the main process cannot reach, so the menu can only ask.
window.api.onRequestOpenTeamRoles((name) => openTeamRolesPopover(name, null));
window.api.onRequestOpenTeamCreate(() => openCreateTeamDialog());


const ctxCatLabel = (c) => CTX_CAT_LABELS[c] || 'other';


function popoverApi(name) {
  const entry = sessions.get(name);
  if (entry && entry.peer) {
    const q = (kind, args) => window.api.peerQuery(entry.peer.id, entry.peer.name, kind, args);
    return {
      remote: true,
      ctx: (opts) => q('ctx', opts),
      report: (opts) => q('report', opts),
      bust: () => q('bust'),
      files: () => q('files'),
      peek: (p, opts) => q('filePeek', { ...opts, path: p }),
      diff: (p) => q('fileDiff', { path: p }),
    };
  }
  return {
    remote: false,
    ctx: (opts) => window.api.getProxyContext(name, opts),
    report: (opts) => window.api.getProxyReport(name, opts),
    bust: () => window.api.getProxyBust(name),
    files: () => window.api.sessionFiles(name),
    peek: (p, opts) => window.api.filePeek(p, opts),
    diff: (p) => window.api.fileDiff(name, p),
  };
}


const barPopovers = createPopoverGroup();

const { openCostPopover } = initCostPopover({ popoverApi, proxyState, barPopovers, canOpenWirescope });

// Sidebar-row ⓘ. Anchored to the row rather than the proxy bar, so it works for
// any row — including one that isn't the active session.
const { openSessionInfoPopover, closeIfShowing: closeSessionInfoIfShowing } = initSessionInfoPopover({ sessionList });


const { openBustPopover } = initBustPopover({ popoverApi, proxyState, barPopovers, canOpenWirescope });

const sidePane = createSidePane({
  dock, popoverApi, showToast,
  getActiveSession: () => activeSession,
  getFiles: (name) => filesState.get(name),
  focusTerminal: () => {
    const s = sessions.get(activeSession);
    if (s && s.terminal) focusPtySeat(s);
    else if (s && s.stream) s.stream.focus();
  },
});

const filesToggle = bindFilesToggle({
  button: document.getElementById('files-toggle'),
  sidePane,
  getActiveSession: () => activeSession,
});

const { openFilesPopover, openFilePeek, isFilesPopoverForKey, forget: forgetFilesCwd } = initFilesPopover({
  popoverApi, filesState, filesUnseen, peerFilesCount, renderProxyBar, sidePane,
  getActiveSession: () => activeSession,
});

const { openReportPanel } = initReportPanel({ popoverApi, ctxCatLabel });

const { openHelpPanel, closeHelpPanel } = initHelpPanel({ api: window.api });

const { openContextPopover } = initContextPopover({
  popoverApi, ctxCatLabel, openReportPanel, openToolsPopover, openSkillsPopover,
  proxyState, sessionTypeOf, barPopovers,
});

window.api.onSessionMention((name) => {
  const el = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  if (!el) return;
  el.classList.remove('mention-pulse');
  // Force reflow so re-adding the class restarts the animation
  void el.offsetWidth;
  el.classList.add('mention-pulse');
  setTimeout(() => el.classList.remove('mention-pulse'), 2000);
});

function openRequestsFromNotice() {
  window.focus();
  inboxDrawer.openDrawer();
}

window.api.onSessionFinished((name, id) => {
  webNotifier.raise(finishedNotice(name, id), openRequestsFromNotice);
});

window.api.onNodeNotice((n, id) => {
  const notice = nodeNotice(n, id);
  if (notice) webNotifier.raise(notice, () => window.focus());
});

if (window.__CLODEX_WEB__) window.api.onIpcMessage((msg) => {
  const rowNames = Array.from(sessionList.querySelectorAll('[data-name]'), (el) => el.dataset.name);
  const notice = recordNotice(msg, { rowNames, focused: document.hasFocus() });
  if (notice) webNotifier.raise(notice, openRequestsFromNotice);
});


// The drawer host and its tenants. The register() calls ARE the tenant
// registry — order here is registration order, not tab order (drawer-host
// sorts by its frozen id list).
// refitActiveTerminal is a hoisted declaration below — passed by reference so
// the drawer refits through the SAME peer-aware path as every other caller.
// Assigned just below, and crossed as a lazy call rather than a value: the host
// is built before the popover that owns the badge, and capturing here would
// freeze the no-op.
let refreshSelectionBadge = () => {};
const drawerHost = createDrawerHost({
  refitActiveTerminal,
  getActiveSession: () => activeSession,
  // The seat axis for `availableFor`. Routed through sessionTypeOf so the
  // sidebar's `dataset.type` has exactly one reader.
  getSeatType: () => (activeSession ? sessionTypeOf(activeSession) : null),
  onArmChanged: () => refreshSelectionBadge(),
});

const { openSelectionPopover, refreshSelectionBadge: doRefreshSelectionBadge } = initSelectionPopover({
  getActiveSession: () => activeSession,
});
refreshSelectionBadge = doRefreshSelectionBadge;
const dmRoute = createDmRoute({ api: window.api });
const { appendIpcEntry } = createIpcLog({ host: drawerHost, openFilePeek, showToast, dmRoute });
dmRoute.refresh();
// Registered after the log, so the log stays the boot-active tab (drawer-host
// activates the first registration); the strip's ORDER is the host's frozen id
// list, not this. The three handles are called from event handlers only, so
// this may sit below their call sites.
const {
  openActivityFeed, refreshChips: refreshActivityChips, dropParent: dropActivityFeeds,
} = createActivityTab({ host: drawerHost, proxyState, proxyPollMs: PROXY_POLL_MS, hasSeat: (n) => sessions.has(n) });

createCtlTab({ host: drawerHost });

const consoleTab = createConsoleTab({
  host: drawerHost,
  getActiveSession: () => activeSession,
  getSeatType: () => (activeSession ? sessionTypeOf(activeSession) : null),
});

// The workbench shell takes the session terminals' theme, read per-mount so a
// theme switch before first open is picked up.
// getSeatType duplicates the drawerHost dep above rather than being read back
// off the host: the tab needs the type AND the peer's shell capability
// together, and a tenant reaching into its host for one of its own inputs is
// the coupling drawer-host's injection seam exists to avoid.
// getSeatShellCap: the active seat's peer box advertises `shell`. A non-peer
// seat answers false and termBackendFor never consults it.
const termTab = createTermTab({
  host: drawerHost,
  xtermTheme: currentXtermTheme,
  getActiveSession: () => activeSession,
  getWebglEnabled: () => terminalWebglEnabled,
  getSeatType: () => (activeSession ? sessionTypeOf(activeSession) : null),
  getSeatShellCap: () => {
    const entry = activeSession ? sessions.get(activeSession) : null;
    const st = entry && entry.peer ? peerStatuses.get(entry.peer.id) : null;
    return !!(st && st.online && (st.caps || []).includes('shell'));
  },
});

const inboxDrawer = createInboxDrawer({ openFilePeek, showToast, webDrafts, focusSeat: (name) => (sessions.has(name) ? (switchSession(name), true) : false) });

const voiceCore = createVoiceCore({ showToast, getSeat: () => activeSession });

let voiceSubmitConfig = {
  enabled: false, phrase: DEFAULT_SUBMIT_PHRASE,
};
async function refreshVoiceSubmitConfig() {
  try { voiceSubmitConfig = readVoiceSubmitSettings(await window.api.getSettings()); } catch {}
}
refreshVoiceSubmitConfig();
// A second workspace window would otherwise hold the config it loaded with —
// including the OFF direction — until it reloaded. Focus is the same moment
// voice-control.js re-reads the mode for the same reason.
window.addEventListener('focus', () => { refreshVoiceSubmitConfig(); });

// Tell main which seat the operator is looking at.
//
// ALSO ON WINDOW FOCUS, not on session switch alone, and that is what makes it
// correct with several workspace windows open: each window reports its own
// active seat, main keeps the LAST report, and moving between windows without
// switching seats inside either one would otherwise leave the record pointing
// into the window he just left.
function reportFocusedSession() {
  try { window.api.noteFocusedSession(activeSession); } catch {}
  if (webSpeech) webSpeech.shown(activeSession);
  try { voiceCore.refresh(); } catch {}
}
window.addEventListener('focus', reportFocusedSession);
// No eval-time report: an unconditional one would send a null that clears
// whatever another workspace window just recorded.

window.api.onVoiceTap((name) => { seatVoiceRecord(name, 'start'); });
window.api.onSeatVoice((name, mode) => {
  markSeatVoice(name, mode);
  if (name === activeSession) voiceCore.refresh();
});

const { actionHtml: voiceActionHtml, openVoicePopover } = initVoicePopover({
  core: voiceCore,
  renderProxyBar,
  getRecorderReading: () => (activeSession && voiceRecordingSeat === activeSession ? 'lit' : 'off'),
  getRecorderCause: () => null,
  isRecording: () => !!activeSession && voiceRecordingSeat === activeSession,
  tapOffRecorder: () => {
    if (!activeSession || voiceRecordingSeat !== activeSession) return false;
    seatVoiceRecord(activeSession, 'stop');
    return true;
  },
});
voiceBarActionHtml = voiceActionHtml;
voiceCore.start();



const {
  typeToTakeControl, renderPeerBar, forgetControlMirror,
  openPeerSession, openPeerSessionDialog, closePeerSessionDialog, peerAddress, peerHideFromList,
  ensurePeerSessionVisible, openPeerArgs,
} = initPeersUi({
  sessions, sessionList, getActiveSession: () => activeSession,
  createTerminal, switchSession, removeSession, updateSidebarActive,
  showToast, appendIpcEntry, remeasureReadonlyPeer,
  peerStatuses, peerTunnels, peerWebTunnels, getOurAppVersion: () => ourAppVersion,
  // Peer state changes the terminal tab's availability without a session
  // switch, which is the only thing the host re-asks on.
  syncSeatAvailability: () => drawerHost.syncSeatAvailability(),
  getDeployLineHandlers: () => deployLineHandlers,
  proxyState, ctxPct, ctxTokens, peerFilesCount, filesUnseen,
  applyCtxBadge, applyWarmBadge, renderProxyBar,
  openFilePeek, isFilesPopoverForKey,
  openArgsDialog,
  openSkillsPopover,
  moveSessionToPeer: (name, peerId, farCwd) => moveSessionToPeerFromDialog(name, peerId, farCwd),
});


const { openSearch, closeSearch, isSearchOpen, setSearchInfo } =
  createTermSearch({ sessions, getActiveSession: () => activeSession });


function refitActiveTerminal() {
  if (!activeSession) return;
  const s = sessions.get(activeSession);
  if (!s || !s.terminal) return;
  if (s.peer) {
    if (s.peer.controlled) {
      s.fitAddon.fit();
      window.api.peerResize(s.peer.id, s.peer.name, s.terminal.cols, s.terminal.rows);
    }
    return;
  }
  s.fitAddon.fit();
  window.api.resizeSession(activeSession, s.terminal.cols, s.terminal.rows);
}

const resizeObserver = new ResizeObserver(refitActiveTerminal);
resizeObserver.observe(terminalContainer);

window.api.onZoomNudge(refitActiveTerminal);
refitOnReturn({
  win: window,
  doc: document,
  raf: (fn) => requestAnimationFrame(fn),
  refit: () => { refitActiveTerminal(); drawerHost.resizeVisible(); },
});
window.api.onRequestToggleRawTerminal(() => {
  const entry = activeSession ? sessions.get(activeSession) : null;
  if (entry && entry.view && entry.liveSplit && isAgentType(sessionTypeOf(activeSession))) toggleSeatTerminal(entry);
});


const overlayElementById = (id) => document.getElementById(id);
const overlayElementsByClass = (cls) => Array.from(document.getElementsByClassName(cls));
const overlayProbes = { byId: overlayElementById, byClass: overlayElementsByClass };

const ESCAPE_CLOSES = [
  ['dialog-overlay', () => closeDialog()],
  ['discovery-overlay', () => closeDiscovery()],
  ['peers-overlay', () => closePeersDialog()],
  ['plugins-overlay', () => closePluginsDialog()],
  ['sandbox-overlay', () => closeSandboxDialog()],
  ['test-activity-overlay', () => closeTestActivity()],
  ['prefs-overlay', () => closePrefs()],
  ['args-overlay', () => closeArgsDialog()],
  ['peer-session-overlay', () => closePeerSessionDialog()],
  ['prompt-editor', () => closePromptEditor()],
  ['agent-editor', () => closeAgentEditor()],
  ['skill-editor', () => closeSkillEditor()],
  ['exec-editor', () => closeExecEditor()],
  ['mcp-editor', () => closeMcpEditor()],
  ['help-overlay', () => closeHelpPanel()],
  ['idle-pause-overlay', () => closeIdlePause()],
];

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = dialogOverlayIds(overlayProbes);
  if (open.length !== 1) return;
  const row = ESCAPE_CLOSES.find(([id]) => id === open[0]);
  if (row) row[1]();
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('.dialog-close');
  if (!btn) return;
  const overlay = btn.closest('[id$="-overlay"], [id$="-editor"]');
  if (!overlay) return;
  const row = ESCAPE_CLOSES.find(([id]) => id === overlay.id);
  if (row) row[1]();
});

function runCloseChord() {
  return performCloseChord({
    ...overlayProbes,
    activeSession,
    peerOf: (name) => { const entry = sessions.get(name); return (entry && entry.peer) || null; },
  }, {
    closeNewSessionDialog: closeDialog,
    hidePeerRow: (peer) => peerHideFromList(peer.id, peer.name),
    archiveSession: (name) => requestArchiveRow(name, 'shortcut'),
  });
}

// Capture at document level (capture phase) so xterm doesn't swallow them
document.addEventListener('keydown', (e) => {
  if (!e.metaKey || e.altKey || e.ctrlKey) return;
  // Every chord below acts on the active SIDEBAR session, so focus inside the
  // drawer must not reach them — Cmd+W typed into a drawer tenant would
  // archive an unrelated session.
  if (drawerHost.hasFocus()) return;

  if (e.key === 'b') {
    e.preventDefault();
    e.stopPropagation();
    toggleSidebarFold();
    return;
  }

  const overlaysOpen = anyOverlayOpen(overlayProbes);

  if (e.key === 't') {
    e.preventDefault();
    e.stopPropagation();
    if (!overlaysOpen) openDialog();
    return;
  }

  if (e.key === 'w') {
    e.preventDefault();
    e.stopPropagation();
    runCloseChord();
    return;
  }

  if (overlaysOpen) return;

  if (/^[1-9]$/.test(e.key)) {
    const idx = parseInt(e.key, 10) - 1;
    const items = Array.from(sessionList.querySelectorAll('.session-item'));
    if (items[idx]) {
      e.preventDefault();
      e.stopPropagation();
      switchSession(items[idx].dataset.name);
    }
    return;
  }

  if (e.key === 'f' && !e.shiftKey) {
    if (canFindInTerminal()) {
      e.preventDefault();
      e.stopPropagation();
      openSearch();
    }
    return;
  }

  if (e.shiftKey && (e.key === ']' || e.key === '[')) {
    const items = Array.from(sessionList.querySelectorAll('.session-item'));
    if (items.length === 0) return;
    const cur = items.findIndex(it => it.dataset.name === activeSession);
    const next = e.key === ']'
      ? (cur + 1) % items.length
      : (cur - 1 + items.length) % items.length;
    e.preventDefault();
    e.stopPropagation();
    switchSession(items[next].dataset.name);
  }
}, true);

function canFindInTerminal() {
  return !!activeSession && !(assistantConsole && assistantConsole.isUp());
}

function findInTerminalFromWeb() {
  if (canFindInTerminal()) openSearch();
}

document.addEventListener('clodex-find', findInTerminalFromWeb);

// Browser tabs reserve Cmd+T/W/1-9, so the web frontend mirrors them onto Alt. Classified
// by e.code in web-shortcuts.js (Option composes characters on macOS).
document.addEventListener('keydown', (e) => {
  if (!window.__CLODEX_WEB__) return;
  const action = altChordAction(e);
  if (!action) return;
  if (drawerHost.hasFocus()) return; // same arbitration as the Cmd handler above

  const overlaysOpen = anyOverlayOpen(overlayProbes);
  const menuChord = isMenuChord(action.type);
  if (menuChord && overlaysOpen) {
    if (e.repeat) e.preventDefault();
    return;
  }

  e.preventDefault();
  e.stopPropagation();

  if (action.type === 'new') {
    if (!overlaysOpen) openDialog();
    return;
  }

  if (action.type === 'close') {
    runCloseChord();
    return;
  }

  if (action.type === 'help') { openHelp(); return; }

  if (overlaysOpen) return;

  if (menuChord) {
    if (!e.repeat) document.dispatchEvent(new CustomEvent('clodex-menu-chord', { detail: action.type }));
    return;
  }

  if (action.type === 'find') {
    findInTerminalFromWeb();
    return;
  }

  if (action.type === 'switch') {
    const items = Array.from(sessionList.querySelectorAll('.session-item'));
    if (items[action.index]) switchSession(items[action.index].dataset.name);
    return;
  }

  if (action.type === 'cycle') {
    const items = Array.from(sessionList.querySelectorAll('.session-item'));
    if (items.length === 0) return;
    const cur = items.findIndex(it => it.dataset.name === activeSession);
    const next = action.dir === 'next'
      ? (cur + 1) % items.length
      : (cur - 1 + items.length) % items.length;
    switchSession(items[next].dataset.name);
  }
}, true);

const webNotifier = createWebNotifier();
if (window.__CLODEX_WEB__) {
  const askOnce = () => {
    webNotifier.ensurePermission();
    document.removeEventListener('pointerdown', askOnce, true);
    document.removeEventListener('keydown', askOnce, true);
  };
  document.addEventListener('pointerdown', askOnce, true);
  document.addEventListener('keydown', askOnce, true);
}



let sandboxSelfLabel = null;
const { refreshDiagBanner, refreshAuthBanner } = initBanners({ openInstallSession, getBoxLabel: () => sandboxSelfLabel });
Promise.resolve(window.api.sandboxSelf && window.api.sandboxSelf())
  .then((self) => {
    if (self && self.inBox && typeof self.label === 'string') sandboxSelfLabel = self.label;
    if (self && self.libraryWritable === false) libraryWritable = false;
  })
  .catch(() => {});
fetchAccounts().then(() => refreshAuthBanner(proxyState.values(), lastAccounts));

window.api.onRequestSwitchSession((name) => switchSession(name));
window.api.onRequestOpenNewDialog(() => openDialog());

const discoveryOverlay = document.getElementById('discovery-overlay');
const discoveryList = document.getElementById('discovery-list');
const discoveryRefresh = document.getElementById('discovery-refresh');
const discoveryClose = document.getElementById('discovery-close');

function closeDiscovery() { discoveryOverlay.classList.add('hidden'); }

function suggestAdoptName(cwd, type) {
  const base = (cwd && cwd.split('/').filter(Boolean).pop()) || type;
  let name = String(base).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 48) || type;
  if (!sessions.has(name)) return name;
  for (let i = 2; i < 100; i++) { const c = `${name}-${i}`; if (!sessions.has(c)) return c; }
  return `${name}-${Date.now().toString(36)}`;
}

function relTime(ts) {
  if (!ts) return '';
  const ms = Date.now() - (typeof ts === 'number' ? ts : Date.parse(ts));
  if (!(ms >= 0)) return '';
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.round(hr / 24)}d ago`;
}

function adoptSession(rec) {
  closeDiscovery();
  const prefill = {
    name: suggestAdoptName(rec.cwd, rec.type),
    type: rec.type,
    cwd: rec.cwd || homeDir,
    resumeId: rec.sessionId,
  };
  if (!dialogOverlay.classList.contains('hidden')) {
    setModeSelect('custom');
    inputName.value = prefill.name;
    refreshNameValidity();
    if (inputType.value !== prefill.type) { inputType.value = prefill.type; applyTypeDefaults(); }
    inputCwd.value = prefill.cwd;
    inputResume.value = prefill.resumeId;
    inputFork.checked = false;
    refreshNewSessionSkills(modeSkillDenySet());
    refreshNewSessionTools(currentOr('disabledTools', collectToolChecklist, inputToolsList, modeToolDenySet()));
    refreshWorktreeForCwd();
    dialogTitle.textContent = 'Adopt Session';
    setTimeout(() => inputName.select(), 50);
  } else {
    openDialog(prefill);
  }
}

function renderDiscovery(res) {
  discoveryList.textContent = '';
  const disk = (res && res.disk) || [];
  const live = (res && res.live) || [];
  if (!disk.length && !live.length) {
    const empty = document.createElement('div');
    empty.className = 'discovery-empty';
    empty.textContent = 'No adoptable sessions found. Everything on this machine is already managed by Clodex.';
    discoveryList.appendChild(empty);
    return;
  }
  const addGroupHead = (text) => {
    const h = document.createElement('div');
    h.className = 'discovery-group-head';
    h.textContent = text;
    discoveryList.appendChild(h);
  };
  const addItem = (rec, { liveBadge = false } = {}) => {
    const item = document.createElement('div');
    item.className = 'discovery-item';
    const meta = document.createElement('div');
    meta.className = 'discovery-meta';
    const title = document.createElement('div');
    title.className = 'discovery-title';
    title.textContent = rec.title || rec.cwd || rec.sessionId;
    const sub = document.createElement('div');
    sub.className = 'discovery-sub';
    const bits = [rec.type];
    if (rec.cwd) bits.push(rec.cwd);
    if (rec.turns) bits.push(`${rec.turns} turns`);
    const when = relTime(rec.lastActive || rec.mtime);
    if (when) bits.push(when);
    sub.textContent = bits.join(' · ');
    meta.appendChild(title);
    meta.appendChild(sub);
    item.appendChild(meta);
    if (liveBadge || rec.liveInCwd) {
      const badge = document.createElement('span');
      badge.className = 'discovery-live-badge';
      badge.textContent = 'live';
      badge.title = 'A Claude/Codex process is running in this directory right now';
      item.appendChild(badge);
    }
    const btn = document.createElement('button');
    btn.textContent = 'Adopt…';
    btn.addEventListener('click', () => adoptSession(rec));
    item.appendChild(btn);
    discoveryList.appendChild(item);
  };

  if (disk.length) {
    addGroupHead(`Recent conversations (${disk.length})`);
    for (const rec of disk) addItem(rec);
  }
  const unmatchedLive = live.filter((p) => p.cwd && !disk.some((d) => d.cwd === p.cwd));
  if (unmatchedLive.length) {
    addGroupHead(`Running now, no resumable transcript found (${unmatchedLive.length})`);
    for (const p of unmatchedLive) {
      const item = document.createElement('div');
      item.className = 'discovery-item';
      const meta = document.createElement('div');
      meta.className = 'discovery-meta';
      const title = document.createElement('div');
      title.className = 'discovery-title';
      title.textContent = p.cwd || `pid ${p.pid}`;
      const sub = document.createElement('div');
      sub.className = 'discovery-sub';
      sub.textContent = `${p.type} · pid ${p.pid}`;
      meta.appendChild(title); meta.appendChild(sub);
      item.appendChild(meta);
      const badge = document.createElement('span');
      badge.className = 'discovery-live-badge';
      badge.textContent = 'live';
      badge.title = 'A Claude/Codex process is running in this directory right now';
      item.appendChild(badge);
      discoveryList.appendChild(item);
    }
  }
}

async function openDiscovery() {
  discoveryOverlay.classList.remove('hidden');
  discoveryList.textContent = '';
  const scanning = document.createElement('div');
  scanning.className = 'discovery-empty';
  scanning.textContent = 'Scanning…';
  discoveryList.appendChild(scanning);
  const res = await window.api.discoverSessions({});
  renderDiscovery(res);
}

if (discoveryRefresh) discoveryRefresh.addEventListener('click', () => openDiscovery());
if (discoveryClose) discoveryClose.addEventListener('click', () => closeDiscovery());
if (discoveryOverlay) discoveryOverlay.addEventListener('mousedown', (e) => { if (e.target === discoveryOverlay) closeDiscovery(); });

const idlePauseOverlay = document.getElementById('idle-pause-overlay');
const idlePauseList = document.getElementById('idle-pause-list');
const idlePauseGo = document.getElementById('idle-pause-go');
let idlePauseShown = null;

function idlePauseMem(bytes) {
  const mb = bytes / (1024 * 1024);
  return mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

function idlePauseRowEl(row, selectable) {
  const el = document.createElement(selectable ? 'label' : 'div');
  el.className = 'idle-pause-row';
  if (selectable) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    box.dataset.name = row.name;
    box.addEventListener('change', updateIdlePauseCount);
    el.appendChild(box);
  }
  for (const [cls, text] of [['idle-pause-name', row.name], ['idle-pause-type', row.type], ['idle-pause-idle', `idle ${row.idle}`]]) {
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = text;
    el.appendChild(span);
  }
  if (row.memBytes != null) {
    const mem = document.createElement('span');
    mem.className = 'idle-pause-mem';
    mem.textContent = idlePauseMem(row.memBytes);
    el.appendChild(mem);
  }
  if (!selectable) {
    const why = document.createElement('span');
    why.className = 'idle-pause-reason';
    why.textContent = row.reason;
    el.appendChild(why);
  }
  return el;
}

function idlePauseTicked() {
  return [...idlePauseList.querySelectorAll('input[type="checkbox"]')].filter((b) => b.checked).map((b) => b.dataset.name);
}

function updateIdlePauseCount() {
  const n = idlePauseTicked().length;
  idlePauseGo.textContent = `Pause ${n} session${n === 1 ? '' : 's'}`;
  idlePauseGo.disabled = n === 0;
  const ticked = new Set(idlePauseTicked());
  const known = ((idlePauseShown && idlePauseShown.pausable) || []).filter((r) => ticked.has(r.name) && r.memBytes != null);
  const frees = document.getElementById('idle-pause-frees');
  frees.classList.toggle('hidden', !known.length);
  frees.textContent = known.length ? `Pausing all of them frees about ${idlePauseMem(known.reduce((t, r) => t + r.memBytes, 0))}.` : '';
}

function showIdlePause(ask) {
  if (!ask || !idlePauseOverlay) return;
  idlePauseShown = ask;
  const n = ask.pausable.length;
  document.getElementById('idle-pause-title').textContent = `You have ${n} session${n === 1 ? '' : 's'} idle for more than ${ask.hours} hours`;
  idlePauseList.replaceChildren(...ask.pausable.map((r) => idlePauseRowEl(r, true)));
  const exempt = ask.exempt || [];
  document.getElementById('idle-pause-exempt-block').classList.toggle('hidden', !exempt.length);
  document.getElementById('idle-pause-exempt-summary').textContent = `${exempt.length} more idle, not paused`;
  document.getElementById('idle-pause-exempt').replaceChildren(...exempt.map((r) => idlePauseRowEl(r, false)));
  updateIdlePauseCount();
  idlePauseOverlay.classList.remove('hidden');
}

function hideIdlePause() {
  idlePauseShown = null;
  if (idlePauseOverlay) idlePauseOverlay.classList.add('hidden');
}

function closeIdlePause() {
  return answerIdlePause(false);
}

async function answerIdlePause(pause, auto = false) {
  const ask = idlePauseShown;
  if (!ask) return;
  const reply = pause ? { pause: idlePauseTicked(), ...(auto ? { auto: true } : {}) } : { decline: true };
  hideIdlePause();
  let res = null;
  try { res = await window.api.idlePauseAnswer(ask.id, reply); } catch { res = null; }
  if (!res || res.ok !== true) {
    showToast(`Idle sessions: ${(res && res.error) || 'the answer did not reach Clodex'}`, { kind: 'warn' });
    return;
  }
  if (!pause) return;
  const skipped = res.skipped ? `; ${res.skipped} skipped because ${res.skipped === 1 ? 'it is' : 'they are'} no longer idle` : '';
  showToast(`Paused ${res.paused} session${res.paused === 1 ? '' : 's'}${skipped}`);
}

if (idlePauseOverlay) {
  idlePauseGo.addEventListener('click', () => answerIdlePause(true));
  document.getElementById('idle-pause-auto').addEventListener('click', () => answerIdlePause(true, true));
  document.getElementById('idle-pause-later').addEventListener('click', () => closeIdlePause());
  window.api.onIdlePauseAsk((ask) => showIdlePause(ask));
  window.api.onIdlePauseClosed((msg) => { if (idlePauseShown && msg && msg.id === idlePauseShown.id) hideIdlePause(); });
  window.api.onIdlePauseAuto((msg) => {
    const n = msg && Array.isArray(msg.names) ? msg.names.length : 0;
    const freed = msg && msg.memBytes > 0 ? `, freeing about ${idlePauseMem(msg.memBytes)}` : '';
    if (n) showToast(`Paused ${n} session${n === 1 ? '' : 's'} idle for more than ${msg.hours} hours${freed}. Click a paused row to resume it.`, { duration: 15000 });
  });
  Promise.resolve(window.api.idlePauseCurrent()).then((ask) => { if (ask && !idlePauseShown) showIdlePause(ask); }, () => {});
}
window.api.onRequestOpenDiscovery(() => openDiscovery());
const btnDiscover = document.getElementById('btn-discover');
if (btnDiscover) btnDiscover.addEventListener('click', () => openDiscovery());
const btnFindSession = document.getElementById('btn-find-session');
if (btnFindSession) btnFindSession.addEventListener('click', () => openDiscovery());


const prefsOverlay = document.getElementById('prefs-overlay');
const prefsClaudeBox = document.getElementById('prefs-claude-components');
const prefsClaudeCmd = document.getElementById('prefs-claude-sl-cmd');
const prefsCodexBox = document.getElementById('prefs-codex-components');
const prefsProxyEnabled = document.getElementById('prefs-proxy-enabled');
const prefsTerminalWebgl = document.getElementById('prefs-terminal-webgl');
const prefsSeatView = document.getElementById('prefs-seat-view');
const prefsShowThinking = document.getElementById('prefs-show-thinking');
const prefsCompactOnResume = document.getElementById('prefs-compact-on-resume');
const prefsMemoryWatch = document.getElementById('prefs-memory-watch');
const prefsContextHints = document.getElementById('prefs-context-hints');
const prefsSemanticHints = document.getElementById('prefs-semantic-hints');
const prefsSelectionHints = document.getElementById('prefs-selection-hints');
const prefsVoiceSubmit = document.getElementById('prefs-voice-submit');
const prefsVoiceSubmitPhrase = document.getElementById('prefs-voice-submit-phrase');
const prefsSpeakReplies = document.getElementById('prefs-speak-replies');
const prefsSpeakVoice = document.getElementById('prefs-speak-voice');
const prefsSpeakRate = document.getElementById('prefs-speak-rate');
const prefsSpeakLabel = document.getElementById('prefs-speak-replies-label');
const prefsSpeakHint = document.getElementById('prefs-speak-hint');
const prefsSpeakVoicesNote = document.getElementById('prefs-speak-voices-note');
const prefsCtxNudge = document.getElementById('prefs-ctx-nudge');
const prefsCtxEscalate = document.getElementById('prefs-ctx-escalate');
const prefsCtxModels = document.getElementById('prefs-ctx-models');
const prefsTerminalReports = document.getElementById('prefs-terminal-reports');
const prefsTerminalRemote = document.getElementById('prefs-terminal-remote');
const prefsSpillTickets = document.getElementById('prefs-spill-tickets');
const prefsSpillMessages = document.getElementById('prefs-spill-messages');
const prefsSpillProse = document.getElementById('prefs-spill-prose');
const prefsDefaultMode = document.getElementById('prefs-default-mode');
const prefsDiscoverOnStartup = document.getElementById('prefs-discover-on-startup');
const prefsIdlePauseHours = document.getElementById('prefs-idle-pause-hours');
const prefsIdlePauseAuto = document.getElementById('prefs-idle-pause-auto');
const prefsParkWake = document.getElementById('prefs-park-wake');
const prefsParkWakeHours = document.getElementById('prefs-park-wake-hours');
const prefsDmRetainDays = document.getElementById('prefs-dm-retain-days');
const prefsToolsRow = document.getElementById('prefs-tools-row');
const prefsToolsList = document.getElementById('prefs-tools-list');
wireBulkToggles(prefsToolsRow, prefsToolsList);
const prefsSkillsRow = document.getElementById('prefs-skills-row');
const prefsSkillsList = document.getElementById('prefs-skills-list');
wireBulkToggles(prefsSkillsRow, prefsSkillsList);
const prefsAgentsRow = document.getElementById('prefs-agents-row');
const prefsAgentsList = document.getElementById('prefs-agents-list');
wireBulkToggles(prefsAgentsRow, prefsAgentsList);
const wsDot = document.getElementById('ws-dot');
const wsStatusText = document.getElementById('ws-status-text');
const wsRestartBtn = document.getElementById('ws-restart-btn');
const wsLogsBlock = document.getElementById('ws-logs-block');
const wsLogsSize = document.getElementById('ws-logs-size');
const wsLogsAge = document.getElementById('ws-logs-age');
const wsLogsClearBtn = document.getElementById('ws-logs-clear-btn');
const prefsWsAutoClear = document.getElementById('prefs-ws-auto-clear');
const prefsWsSessionAge = document.getElementById('prefs-ws-session-age');
const wsAutoClearStatus = document.getElementById('ws-auto-clear-status');
const prefsRemoteEnabled = document.getElementById('prefs-remote-enabled');
const prefsRemoteBasePath = document.getElementById('prefs-remote-base-path');
const prefsRemoteBasePathState = document.getElementById('prefs-remote-base-path-state');
const prefsRemoteBasePathApplies = document.getElementById('prefs-remote-base-path-applies');
let prefsEnvLocked = {};
const remoteDot = document.getElementById('remote-dot');
const remoteStatusText = document.getElementById('remote-status-text');
const prefsRemoteToken = document.getElementById('prefs-remote-token');
const prefsRemoteTokenSave = document.getElementById('prefs-remote-token-save');
const prefsRemoteTokenClear = document.getElementById('prefs-remote-token-clear');
const prefsRemoteTokenState = document.getElementById('prefs-remote-token-state');
const prefsPeerShell = document.getElementById('prefs-peer-shell');
const prefsSuiteRunnerBlock = document.getElementById('prefs-suite-runner-block');
const prefsSuiteRunnerEnabled = document.getElementById('prefs-suite-runner-enabled');
const prefsSuiteRunnerIsolation = document.getElementById('prefs-suite-runner-isolation');
const prefsSuiteRunnerWork = document.getElementById('prefs-suite-runner-work');
const prefsSuiteRunnerBoxImage = document.getElementById('prefs-suite-runner-boxImage');
const prefsSuiteRunnerSlots = document.getElementById('prefs-suite-runner-slots');
const prefsSuiteRunnerBuildBoxes = document.getElementById('prefs-suite-runner-buildBoxes');
const prefsSuiteRunnerExclusive = document.getElementById('prefs-suite-runner-exclusive');
const prefsSuiteRunnerLaneMax = document.getElementById('prefs-suite-runner-laneMaxMinutes');
const prefsSuiteRunnerBoxArgs = document.getElementById('prefs-suite-runner-boxArgs');
const prefsSuiteRunnerBoxArgsLabel = document.getElementById('prefs-suite-runner-boxArgsLabel');
const prefsSuiteRunnerShares = document.getElementById('prefs-suite-runner-shares');
let prefsSuiteRunnerShareRows = null;
const prefsSuiteRunnerStatus = document.getElementById('prefs-suite-runner-status');
const prefsSuiteRunnerNoneNote = document.getElementById('prefs-suite-runner-none-note');
const prefsBoxOfferBlock = document.getElementById('prefs-box-offer-block');
const prefsBoxOfferEnabled = document.getElementById('prefs-box-offer-enabled');
const prefsBoxOfferAvailability = document.getElementById('prefs-box-offer-availability');
const prefsBoxOfferSchedule = document.getElementById('prefs-box-offer-schedule');
const prefsBoxOfferScheduleAdd = document.getElementById('prefs-box-offer-schedule-add');
const prefsBoxOfferPeers = document.getElementById('prefs-box-offer-peers');
const prefsBoxOfferPeersNote = document.getElementById('prefs-box-offer-peers-note');
const prefsBoxOfferPeerName = document.getElementById('prefs-box-offer-peer-name');
const prefsBoxOfferPeerAdd = document.getElementById('prefs-box-offer-peer-add');
const prefsBoxOfferSelf = document.getElementById('prefs-box-offer-self');
const prefsBoxOfferFacts = document.getElementById('prefs-box-offer-facts');
const prefsBoxOfferStatus = document.getElementById('prefs-box-offer-status');
const prefsBoxOfferApply = document.getElementById('prefs-box-offer-apply');
const prefsTestBoxesUnsaved = document.getElementById('prefs-test-boxes-unsaved');
const prefsBoxOfferScope = document.getElementById('prefs-box-offer-scope');
const prefsBoxOfferRunNote = document.getElementById('prefs-box-offer-run-note');
const prefsBoxOfferClaims = document.getElementById('prefs-box-offer-claims');

const prefsEnvScope = document.getElementById('prefs-env-scope');
const prefsEnvList = document.getElementById('prefs-env-list');
const prefsEnvKey = document.getElementById('prefs-env-key');
const prefsEnvValue = document.getElementById('prefs-env-value');
const prefsEnvSecret = document.getElementById('prefs-env-secret');
const prefsEnvAdd = document.getElementById('prefs-env-add');
const prefsEnvRestore = document.getElementById('prefs-env-restore');
const prefsEnvRestoreRow = document.getElementById('prefs-env-restore-row');
const prefsEnvState = document.getElementById('prefs-env-state');

function prefsEnvScopeArg() {
  return prefsEnvScope && prefsEnvScope.value === 'workspace'
    ? (currentWorkspaceId || 'default')
    : 'global';
}

function setPrefsEnvState(msg, kind) {
  if (!prefsEnvState) return;
  prefsEnvState.textContent = msg || '';
  prefsEnvState.style.color = kind === 'error' ? 'var(--warn, #d9a55b)' : 'var(--muted, #8b949e)';
}

async function refreshPrefsEnv() {
  if (!prefsEnvList) return;
  const scope = prefsEnvScopeArg();
  let defaults = {};
  if (scope === 'global') {
    try {
      const d = await window.api.envDefaultsGet();
      defaults = (d && d.ok && d.defaults) || {};
    } catch { defaults = {}; }
  }
  if (prefsEnvRestoreRow) prefsEnvRestoreRow.style.display = scope === 'global' ? '' : 'none';
  const res = await window.api.envScopesGet(scope);
  prefsEnvList.textContent = '';
  if (!res || res.ok === false) {
    setPrefsEnvState((res && res.error) || 'Environment scopes unavailable on this host.', 'error');
    return;
  }
  const vars = res.vars || [];
  if (!vars.length) {
    const empty = document.createElement('span');
    empty.className = 'hint-text';
    empty.textContent = 'No variables set for this scope.';
    prefsEnvList.appendChild(empty);
    return;
  }
  for (const v of vars) {
    const { row } = buildEnvRow(document, envRowView(v, defaults));
    const editBtn = document.createElement('button');
    editBtn.className = 'secondary';
    editBtn.type = 'button';
    editBtn.textContent = v.secret ? 'Replace' : 'Edit';
    editBtn.addEventListener('click', () => {
      prefsEnvKey.value = v.key;
      prefsEnvValue.value = v.secret ? '' : String(v.value == null ? '' : v.value);
      prefsEnvSecret.checked = !!v.secret;
      prefsEnvValue.focus();
    });
    const delBtn = document.createElement('button');
    delBtn.className = 'secondary';
    delBtn.type = 'button';
    delBtn.textContent = '×';
    delBtn.title = `Delete ${v.key}`;
    delBtn.addEventListener('click', async () => {
      const r = await window.api.envScopesDelete(scope, v.key);
      if (!r || r.ok === false) { setPrefsEnvState((r && r.error) || 'Delete failed.', 'error'); return; }
      setPrefsEnvState('');
      refreshPrefsEnv();
    });
    row.append(editBtn, delBtn);
    prefsEnvList.appendChild(row);
  }
}

async function addPrefsEnvVar() {
  const key = (prefsEnvKey.value || '').trim();
  const value = prefsEnvValue.value || '';
  const secret = !!(prefsEnvSecret && prefsEnvSecret.checked);
  if (!key) { setPrefsEnvState('Enter a KEY first.', 'error'); return; }
  // A secret's value never round-trips into the field (Replace seeds it empty), so
  // an empty value on a secret set would silently blank the stored credential —
  // refuse it rather than overwrite the secret with "". A non-secret empty value
  // (KEY set to the empty string) is legitimate and allowed.
  if (secret && !value) { setPrefsEnvState('Enter the secret value to set or replace it (empty would blank it).', 'error'); return; }
  const res = await window.api.envScopesSet(prefsEnvScopeArg(), key, value, secret);
  if (!res || res.ok === false) { setPrefsEnvState((res && res.error) || 'Set failed.', 'error'); return; }
  prefsEnvKey.value = '';
  prefsEnvValue.value = '';
  if (prefsEnvSecret) prefsEnvSecret.checked = false;
  setPrefsEnvState(`Saved ${key}.`);
  refreshPrefsEnv();
}

if (prefsEnvAdd) prefsEnvAdd.addEventListener('click', addPrefsEnvVar);
if (prefsEnvRestore) prefsEnvRestore.addEventListener('click', async () => {
  const res = await window.api.envDefaultsRestore();
  if (!res || res.ok === false) { setPrefsEnvState((res && res.error) || 'Restore failed.', 'error'); return; }
  setPrefsEnvState('Restored the shipped defaults you had deleted.');
  refreshPrefsEnv();
});
if (prefsEnvScope) prefsEnvScope.addEventListener('change', () => { setPrefsEnvState(''); refreshPrefsEnv(); });

const prefsAccountsList = document.getElementById('prefs-accounts-list');
const prefsAccountLabel = document.getElementById('prefs-account-label');
const prefsAccountEmail = document.getElementById('prefs-account-email');
const prefsAccountPlan = document.getElementById('prefs-account-plan');
const prefsAccountDir = document.getElementById('prefs-account-dir');
const prefsAccountKey = document.getElementById('prefs-account-key');
const prefsAccountAdd = document.getElementById('prefs-account-add');
const prefsAccountModel = document.getElementById('prefs-account-model');
const prefsAccountsState = document.getElementById('prefs-accounts-state');
const prefsSubscriptions = createSubscriptionList({
  doc: document,
  el: document.getElementById('prefs-subscriptions-list'),
  getReadings: () => wireQuotaPayload,
  listSessions: () => window.api.listSessions(),
  isShown: () => !prefsOverlay.classList.contains('hidden'),
});

const prefsAccountAuto = createAccountAuto({
  doc: document,
  el: document.getElementById('prefs-account-auto'),
  save: (patch) => window.api.setSettings(patch),
  say: (msg, kind) => setPrefsAccountsState(msg, kind),
  reload: () => refreshPrefsAccounts(),
});

function setPrefsAccountsState(msg, kind) {
  if (!prefsAccountsState) return;
  prefsAccountsState.textContent = msg || '';
  prefsAccountsState.style.color = kind === 'error' ? 'var(--warn, #d9a55b)' : 'var(--muted, #8b949e)';
}

let prefsAccountsRun = 0;
async function refreshPrefsAccounts() {
  if (!prefsAccountsList) return;
  const run = ++prefsAccountsRun;
  let res;
  try { res = await window.api.accountsList(); } catch { res = null; }
  if (run !== prefsAccountsRun) return;
  prefsAccountsList.textContent = '';
  if (!res || res.ok === false) {
    setPrefsAccountsState((res && res.error) || 'Accounts are unavailable on this host.', 'error');
    if (prefsAccountModel) prefsAccountModel.textContent = '';
    prefsSubscriptions.load(null);
    prefsAccountAuto.load(null);
    return;
  }
  const accounts = res.accounts || [];
  prefsAccountAuto.load(res.auto, accounts);
  let live = [];
  let seats = null;
  try { const l = await window.api.listSessions(); if (Array.isArray(l)) live = seats = l; } catch {}
  if (run !== prefsAccountsRun) return;
  prefsSubscriptions.load(accounts, seats);

  const seatsBy = new Map();
  for (const s of live) {
    const key = s.account || ACCOUNT_DEFAULT;
    seatsBy.set(key, (seatsBy.get(key) || 0) + 1);
  }

  if (prefsAccountModel) {
    const models = modelOptions(live);
    const keep = prefsAccountModel.value;
    prefsAccountModel.textContent = '';
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      prefsAccountModel.appendChild(opt);
    }
    if (models.includes(keep)) prefsAccountModel.value = keep;
  }

  for (const account of accounts) {
    const view = accountRowView(account, seatsBy.get(account.label) || 0);
    const { row, login, move, resync, setKey, clearKey, edit, remove } = buildAccountRow(document, view);
    login.addEventListener('click', () => startLoginSeat(account));
    if (setKey) {
      setKey.addEventListener('click', () => {
        if (row.querySelector('.prefs-account-key-input')) return;
        const { input, save } = buildKeyPrompt(document);
        const submit = async () => {
          const key = input.value;
          input.value = '';
          const refusal = keyTransportRefusal(window);
          if (refusal) { setPrefsAccountsState(refusal, 'error'); return; }
          const r = await window.api.accountsSetApiKey(account.label, key);
          if (!r || r.ok === false) { setPrefsAccountsState((r && r.error) || 'Set key failed.', 'error'); return; }
          setPrefsAccountsState(`Key saved for ${account.label}.`);
          refreshPrefsAccounts();
        };
        save.addEventListener('click', submit);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        row.insertBefore(input, setKey);
        row.insertBefore(save, setKey);
        input.focus();
      });
    }
    if (clearKey) {
      clearKey.addEventListener('click', async () => {
        if (!confirm(`Clear the API key from account "${account.label}"?`)) return;
        const r = await window.api.accountsClearApiKey(account.label);
        if (!r || r.ok === false) { setPrefsAccountsState((r && r.error) || 'Clear key failed.', 'error'); return; }
        setPrefsAccountsState(`Key cleared for ${account.label}.`);
        refreshPrefsAccounts();
      });
    }
    if (move) {
      move.addEventListener('click', async () => {
        const model = prefsAccountModel ? prefsAccountModel.value : '';
        if (!model) { setPrefsAccountsState('Pick a model to move first.', 'error'); return; }
        if (!confirm(`Move every live claude seat on model "${model}" to account "${account.label}"? Each one restarts.`)) return;
        const r = await window.api.accountsMoveByModel({ model, label: account.label });
        if (!r || r.ok === false) { setPrefsAccountsState((r && r.error) || 'Move failed.', 'error'); return; }
        const skipped = (r.skipped || []).map((s) => `${s.name} (${s.reason})`).join(', ');
        setPrefsAccountsState(`moved ${(r.moved || []).length}${skipped ? ` · skipped: ${skipped}` : ''}`);
        refreshPrefsAccounts();
      });
    }
    if (resync) {
      resync.addEventListener('click', async () => {
        const r = await window.api.accountsResync({ label: account.label });
        if (!r || r.ok === false) { setPrefsAccountsState((r && r.error) || 'Re-sync failed.', 'error'); return; }
        const kept = r.keyKept ? ' · API key kept' : '';
        setPrefsAccountsState((r.copied ? `Copied settings.json into ${account.label}.` : `Nothing to copy for ${account.label}.`) + kept);
      });
    }
    if (edit) {
      edit.addEventListener('click', () => {
        if (row.querySelector('.prefs-account-edit-plan')) return;
        const prompt = buildEditPrompt(document, account);
        const parts = [prompt.plan, prompt.email, prompt.save, prompt.cancel];
        const submit = async () => {
          const r = await window.api.accountsUpdate({ label: account.label, plan: prompt.plan.value, email: prompt.email.value.trim() });
          if (!r || r.ok === false) { setPrefsAccountsState((r && r.error) || 'Edit failed.', 'error'); return; }
          setPrefsAccountsState('');
          refreshPrefsAccounts();
        };
        prompt.save.addEventListener('click', submit);
        prompt.email.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        prompt.cancel.addEventListener('click', () => { for (const el of parts) el.remove(); });
        for (const el of parts) row.insertBefore(el, edit);
        prompt.email.focus();
      });
    }
    if (remove) {
      remove.addEventListener('click', async () => {
        if (!confirm(`Remove account "${account.label}"? Its config dir and login are left on disk.`)) return;
        const r = await window.api.accountsRemove({ label: account.label });
        if (!r || r.ok === false) { setPrefsAccountsState((r && r.error) || 'Remove failed.', 'error'); return; }
        setPrefsAccountsState('');
        refreshPrefsAccounts();
      });
    }
    prefsAccountAuto.addTick(row, account);
    prefsAccountsList.appendChild(row);
  }
}

async function startLoginSeat(account) {
  let reserved = [];
  try {
    const r = await window.api.reservedSessionNames();
    reserved = reservedUnion(reservedSets(r));
  } catch {}
  const params = loginSeat(account.label, account, { reserved, bump: bumpDefaultName });
  if (!params) { setPrefsAccountsState(`Account "${account.label}" has no config dir.`, 'error'); return; }
  const result = await window.api.createSession(
    params.name, params.type, params.cwd, [], null, null, false, null, [], [], [], [], [],
    null, null, [], [], null, params.env, false, null,
  );
  if (!result || !result.ok) { setPrefsAccountsState((result && result.error) || 'Could not open a login shell.', 'error'); return; }
  closePrefs();
  createTerminal(params.name);
  addSessionToSidebar(params.name, params.type, params.cwd, null,
    (result.session && result.session.backend) || null,
    (result.session && result.session.team) || null,
    (result.session && result.session.noWire) === true,
    account.label);
  await switchToNewSession(params.name, { agentInitiated: false });
  window.api.injectPrompt(params.name, 'claude /login');
}

async function addPrefsAccount() {
  const label = (prefsAccountLabel.value || '').trim();
  const email = (prefsAccountEmail.value || '').trim();
  const plan = prefsAccountPlan ? prefsAccountPlan.value : 'unknown';
  const configDir = (prefsAccountDir.value || '').trim();
  const key = prefsAccountKey && keyFieldVisible(plan) ? prefsAccountKey.value : '';
  if (prefsAccountKey) prefsAccountKey.value = '';
  if (!label) { setPrefsAccountsState('Enter a label first.', 'error'); return; }
  const refusal = key ? keyTransportRefusal(window) : null;
  if (refusal) { setPrefsAccountsState(refusal, 'error'); return; }
  const res = await window.api.accountsAdd({ label, email: email || null, plan, configDir: configDir || null });
  if (!res || res.ok === false) { setPrefsAccountsState((res && res.error) || 'Add failed.', 'error'); return; }
  prefsAccountLabel.value = '';
  prefsAccountEmail.value = '';
  prefsAccountDir.value = '';
  let note = '';
  if (key) {
    const k = await window.api.accountsSetApiKey(label, key);
    note = k && k.ok ? ' Key saved.' : ` Key not saved: ${(k && k.error) || 'failed'}.`;
  }
  setPrefsAccountsState(`Added ${label} at ${abbrevHome(res.account && res.account.configDir)}.${note}`, note.startsWith(' Key not') ? 'error' : undefined);
  refreshPrefsAccounts();
}

function syncPrefsAccountKey() {
  if (prefsAccountKey) prefsAccountKey.hidden = !keyFieldVisible(prefsAccountPlan ? prefsAccountPlan.value : '');
}

if (prefsAccountAdd) prefsAccountAdd.addEventListener('click', addPrefsAccount);
if (prefsAccountPlan) prefsAccountPlan.addEventListener('change', syncPrefsAccountKey);

function renderRemoteTokenState(hasToken, envOverride = false) {
  prefsRemoteToken.disabled = envOverride;
  prefsRemoteTokenSave.disabled = envOverride;
  prefsRemoteTokenClear.disabled = envOverride;
  if (envOverride) {
    prefsRemoteTokenState.textContent = 'Pinned by CLODEX_REMOTE_TOKEN (set in the environment); edits here have no effect.';
    prefsRemoteTokenState.style.color = 'var(--warn, #d9a55b)';
    return;
  }
  prefsRemoteTokenState.textContent = hasToken
    ? 'A token is configured ✓ — paste a new one to replace it, or Clear to remove.'
    : 'No token set — unless the app was started with CLODEX_REMOTE_INSECURE=1, the page answers at most requests addressed to this machine itself (localhost), and a phone cannot open it directly until a token is set.';
  prefsRemoteTokenState.style.color = hasToken ? 'var(--ok, #3fb950)' : 'var(--warn, #d9a55b)';
}

async function saveRemoteToken(value) {
  const res = await window.api.remoteSetToken(value);
  if (res && res.envOverride) {
    prefsRemoteToken.value = '';
    renderRemoteTokenState(true, true);
    showToast(`Update token refused: ${res.error}`, { kind: 'error' });
    return;
  }
  if (!res || res.ok === false) {
    showToast(`Update token failed: ${(res && res.error) || 'unknown error'}`, { kind: 'error' });
    return;
  }
  prefsRemoteToken.value = '';
  renderRemoteTokenState(!!res.hasToken);
  refreshWsStatus();
  showToast(res.hasToken ? 'Phone-access token saved.' : 'Phone-access token cleared.', { kind: res.hasToken ? 'warm' : 'peer-ui' });
}
const CLAUDE_LABELS = {
  'model': 'Model name',
  'context': 'Context usage (estimated)',
  'cost': 'Session cost',
  'cwd': 'Working directory',
  'git-branch': 'Git branch',
};
const CODEX_LABELS = {
  'context-used': 'Context used (%)',
  'model-name': 'Model name',
  'project-root': 'Project root',
  'git-branch': 'Git branch',
  'five-hour-limit': '5-hour usage limit',
  'weekly-limit': 'Weekly usage limit',
  'current-dir': 'Current directory',
  'context-remaining': 'Context remaining (%)',
  'model-with-reasoning': 'Model + reasoning level',
};

function renderPrefsCheckboxes(container, all, enabled, labels) {
  container.innerHTML = '';
  const enabledSet = new Set(enabled);
  for (const key of all) {
    const row = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = key;
    cb.checked = enabledSet.has(key);
    const span = document.createElement('span');
    span.textContent = labels[key] || key;
    row.appendChild(cb);
    row.appendChild(span);
    container.appendChild(row);
  }
}

const WS_DOT = { managed: '#3fb950', external: '#58a6ff', starting: '#d29922', installing: '#d29922', stopped: '#888', error: '#f85149' };

function renderWsStatus(st) {
  if (wsRestartBusy) return; // hold the "Restarting…" line against the poll
  const err = st && st.error;
  let color = WS_DOT[st ? st.state : 'stopped'] || '#888';
  let text;
  if (st && st.state === 'managed') {
    text = `Active${st.version ? ' — ' + st.version : ''}`;
    if (st.stale) {
      text += ' — update ready, restart to apply';
      color = WS_DOT.starting;
    }
  } else if (st && st.state === 'external') {
    text = `Active — using the proxy already running on this machine${st.version ? ' (' + st.version + ')' : ''}`;
  } else if (st && st.state === 'installing') {
    text = 'Setting up — installing the Python environment (first run only)…';
  } else if (st && st.state === 'starting') {
    text = 'Starting…';
  } else if (err) {
    text = err;
    color = WS_DOT.error;
  } else {
    text = prefsProxyEnabled.checked ? 'Not running' : 'Off';
  }
  wsDot.style.background = color;
  wsStatusText.textContent = text;
  wsRestartBtn.style.display = (st && st.state === 'managed' && !wsRestartBusy) ? '' : 'none';
}

let wsRestartBusy = false;
wsRestartBtn.addEventListener('click', async () => {
  if (wsRestartBusy) return;
  wsRestartBusy = true;
  wsRestartBtn.style.display = 'none';
  wsDot.style.background = WS_DOT.starting;
  wsStatusText.textContent = 'Restarting…';
  try {
    const res = await window.api.wirescopeRestart();
    if (res && res.ok === false && res.error) wsStatusText.textContent = res.error;
  } catch {}
  wsRestartBusy = false;
  refreshWsStatus();
});

let wsPollTimer = null;
async function refreshWsStatus() {
  try { renderWsStatus(await window.api.wirescopeStatus()); } catch {}
  try { renderRemoteStatus(await window.api.remoteStatus()); } catch {}
}

let wsLogsTotalBytes = 0;
let wsLogsPreviewSeq = 0;
function wsSelectedAge() { return wsLogsAge.value || '7d'; }
function wsAgeLabel() {
  const opt = wsLogsAge.options[wsLogsAge.selectedIndex];
  return opt ? opt.textContent.trim() : wsSelectedAge();
}

let wsLogsSizeKnown = false;
async function refreshWsLogs() {
  wsLogsBlock.style.display = '';
  wsLogsSize.textContent = 'Capture logs: measuring…';
  let res;
  try { res = await window.api.wirescopePruneInfo(); } catch { res = null; }
  if (!res || !res.ok || !res.data) {
    wsLogsSizeKnown = false;
    wsLogsTotalBytes = 0;
    const err = (res && res.error) ? res.error : 'no answer from the proxy';
    wsLogsSize.textContent = `Capture logs: size unavailable (${err})`;
    wsLogsClearBtn.disabled = false;
    return;
  }
  wsLogsSizeKnown = true;
  wsLogsTotalBytes = res.data.total_bytes || 0;
  await previewWsLogs();
}

function wsLogsSizeText() {
  return wsLogsSizeKnown ? `Capture logs: ${fmtBytes(wsLogsTotalBytes)}` : 'Capture logs';
}

async function previewWsLogs() {
  const seq = ++wsLogsPreviewSeq;
  wsLogsClearBtn.disabled = true;
  wsLogsSize.textContent = `${wsLogsSizeText()} — checking…`;
  let pv;
  try {
    pv = await window.api.wirescopePrune({ olderThan: wsSelectedAge(), tier: 'receipts', scope: 'all', dryRun: true });
  } catch { pv = null; }
  if (seq !== wsLogsPreviewSeq) return; // superseded
  let line = wsLogsSizeText();
  if (pv && pv.ok && pv.data && pv.data.bytes_reclaimed > 0) {
    line += ` — ${fmtBytes(pv.data.bytes_reclaimed)} reclaimable`;
    wsLogsClearBtn.disabled = false;
  } else if (pv && pv.ok) {
    line += ' — nothing to clear at this age';
  } else {
    line += (pv && pv.error) ? ` — ${pv.error}` : ' — preview failed';
    line += ' · pick another age to retry';
  }
  wsLogsSize.textContent = line;
}

wsLogsAge.addEventListener('change', previewWsLogs);

const WS_AUTO_CLEAR_AGES = ['180d', '90d', '30d', '7d'];
wsLogsAge.addEventListener('change', () => {
  if (!WS_AUTO_CLEAR_AGES.includes(wsLogsAge.value)) return;
  window.api.setSettings({ wirescopeBodyAge: wsLogsAge.value }).catch(() => {});
});

const WS_SESSION_AGES = ['never', '365d', '180d', '90d'];
if (prefsWsSessionAge) {
  prefsWsSessionAge.addEventListener('change', () => {
    if (!WS_SESSION_AGES.includes(prefsWsSessionAge.value)) return;
    window.api.setSettings({ wirescopeSessionAge: prefsWsSessionAge.value }).catch(() => {});
  });
}

function wsAutoClearLine(st) {
  if (!st) return 'Last automatic clear: status unavailable';
  if (st.enabled === false) return 'Automatic clear is off';
  if (st.skipped === 'external') return 'Automatic clear not run: this proxy was not started by Clodex';
  if (st.skipped === 'foreign-log-dir') return 'Automatic clear not run: this proxy writes its logs outside the folder Clodex manages';
  if (st.error) return `Last automatic clear failed: ${st.error}`;
  if (st.sessionError) return `Last automatic clear freed ${fmtBytes(st.bytesReclaimed || 0)}; removing old sessions failed: ${st.sessionError}`;
  if (!st.lastSuccessAt) return 'Last automatic clear: never run yet';
  const sessions = Number.isFinite(st.sessionsRemoved)
    ? `; removed ${st.sessionsRemoved} sessions, ${fmtBytes(st.sessionBytesReclaimed || 0)}`
    : '';
  return `Last automatic clear: ${new Date(st.lastSuccessAt).toLocaleString()}, freed ${fmtBytes(st.bytesReclaimed || 0)}${sessions}`;
}

async function refreshWsAutoClear() {
  if (!wsAutoClearStatus) return;
  let st;
  try { st = await window.api.wirescopeAutoClearStatus(); } catch { st = null; }
  wsAutoClearStatus.textContent = wsAutoClearLine(st);
}

let wsLogsClearBusy = false;
wsLogsClearBtn.addEventListener('click', async () => {
  if (wsLogsClearBusy) return;
  const older = wsSelectedAge();
  wsLogsClearBusy = true;
  wsLogsClearBtn.disabled = true;
  try {
    const pv = await window.api.wirescopePrune({ olderThan: older, tier: 'receipts', scope: 'all', dryRun: true });
    if (!pv || !pv.ok || !pv.data) {
      wsLogsSize.textContent = ((pv && pv.error) ? `Error: ${pv.error}` : 'Preview failed')
        + ' · pick another age to retry';
      return;
    }
    const p = pv.data;
    if (!(p.bytes_reclaimed > 0)) { await previewWsLogs(); return; }
    const kept = p.skipped ? p.skipped.recent : 0;
    const ok = confirm(
      `Clear capture logs older than ${wsAgeLabel()}?\n\n` +
      `Reclaims ${fmtBytes(p.bytes_reclaimed)} (${p.files_deleted} files) from ${p.sessions_pruned} sessions.\n\n` +
      `Billing/cost history is preserved — only detailed request forensics are removed. ` +
      `Active, warm, and recent sessions are untouched${kept ? ` (${kept} kept)` : ''}.`
    );
    if (!ok) return;
    wsLogsSize.textContent = `${wsLogsSizeText()} — clearing…`;
    const r = await window.api.wirescopePrune({ olderThan: older, tier: 'receipts', scope: 'all' });
    if (!r || !r.ok || !r.data) {
      showToast(`Clear failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 12000 });
      return;
    }
  } catch (e) {
    showToast(`Clear failed: ${(e && e.message) || e}`, { kind: 'error', duration: 12000 });
  } finally {
    wsLogsClearBusy = false;
    await refreshWsLogs();
  }
});

function renderRemoteStatus(st) {
  if (!st) return;
  if (st.running) {
    remoteDot.style.background = '#3fb950';
    remoteStatusText.textContent = `Serving on http://127.0.0.1:${st.port}`;
  } else if (st.error) {
    remoteDot.style.background = '#f85149';
    remoteStatusText.textContent = st.error;
  } else {
    remoteDot.style.background = '#888';
    remoteStatusText.textContent = prefsRemoteEnabled.checked ? 'Not running' : 'Off';
  }
}

const peersListBox = document.getElementById('peers-list');
const peersOverlay = document.getElementById('peers-overlay');

const { parseDeployLine, classifyDeployFolder, classifyPeerDest } = require('../peer-deploy');
const deployLineHandlers = new Map(); // sshHost -> (line) => void
window.api.onPeerDeployLine((sshHost, line) => {
  const h = deployLineHandlers.get(sshHost);
  if (h) h(line);
});

function collapsePeerRow(wrap) {
  if (wrap._refreshSummary) wrap._refreshSummary();
  wrap.classList.add('collapsed');
}

function peerShareRowHtml(peer) {
  const cls = peer.id ? 'peer-row-share-live' : 'peer-row-share-check';
  const on = !peer.id || peerSharesAgents(peer);
  return `<label class="peer-row-share" title="This peer's agents see yours in their list. Unticking hides your agents from them; a message sent to one by name still arrives."><input type="checkbox" class="${cls}"${on ? ' checked' : ''}> Share my agents with this peer (ticket and review seats are not shared)</label>`;
}

function addPeerRow(peer, { expanded = false } = {}) {
  const emptyHint = peersListBox.querySelector('.peers-empty');
  if (emptyHint) emptyHint.remove();
  if (expanded) peersListBox.querySelectorAll('.peer-row-wrap').forEach((w) => collapsePeerRow(w));
  const wrap = document.createElement('div');
  wrap.className = expanded ? 'peer-row-wrap' : 'peer-row-wrap collapsed';
  const row = document.createElement('div');
  row.className = 'peer-row';
  row.dataset.peerId = peer.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
  const portVal = Number.isInteger(peer.remotePort) ? peer.remotePort : 7900;
  const liveSrc = (peer.id && peerStatuses.get(peer.id) && peerStatuses.get(peer.id).online)
    ? (peerStatuses.get(peer.id).srcDir || '') : '';
  const folderReported = !!(liveSrc && typeof liveSrc === 'string' && liveSrc.trim());
  const folderVal = folderReported
    ? liveSrc.trim()
    : ((typeof peer.deployFolder === 'string' && peer.deployFolder) ? peer.deployFolder : '~/wb-wrap-ui');
  const cloud = peerCloudDest(peer);
  const destVal = peer.sshHost || (cloud ? cloud.text : '') || peer.url || '';
  // Fields with NO input of their own (ssm region/profile, kubectl namespace/context, gcloud
  // zone/project, and every az field) are stashed on the row so collectPeers carries them
  // back on save — without this, opening the dialog and pressing Save silently erases them.
  row._cloudExtra = cloud ? { kind: cloud.kind, rest: cloud.rest } : null;
  row.innerHTML = `
    <input type="text" class="peer-row-label" placeholder="label (e.g. laptop2)" value="${esc(peer.label || '')}">
    <input type="text" class="peer-row-dest" placeholder="user@host / http://… / ssm:TARGET / k8s:svc/name / gcp:INSTANCE" value="${esc(destVal)}">
    <button type="button" class="secondary peer-row-test" title="Test the ssh host and check for Clodex; offer to install if absent">Test &amp; Set Up</button>
    <button type="button" class="secondary peer-row-remove" title="Remove peer">&times;</button>
    <div class="peer-row-break"></div>
    <span class="peer-row-dest-badge hidden"></span>
    <label class="peer-row-advlabel">port</label>
    <input type="text" class="peer-row-port" title="Peer protocol port on the remote machine (default 7900)" value="${esc(String(portVal))}">
    <label class="peer-row-advlabel">folder</label>
    <input type="text" class="peer-row-folder" title="Install/clone dir on the peer — ~/… (home-relative) or /abs (default ~/wb-wrap-ui)" value="${esc(folderVal)}">
    <label class="peer-row-advlabel">token</label>
    <input type="password" class="peer-row-token" autocomplete="off" spellcheck="false" title="Operator auth token for a tokened remote wire (CLODEX_REMOTE_TOKEN on the peer). Write-only: leave blank to keep the stored one." placeholder="${peer.hasToken ? 'set — blank keeps' : 'optional'}">
    ${peer.hasToken ? `<label class="peer-row-cleartoken" title="Delete the stored token on save"><input type="checkbox" class="peer-row-token-clear"> clear</label>` : ''}
    ${folderReported ? `<span class="peer-row-folder-hint peer-status-dim">folder reported by the peer</span>` : ''}
    ${peerShareRowHtml(peer)}`;
  const status = document.createElement('div');
  status.className = 'peer-row-status hidden';
  row.querySelector('.peer-row-remove').addEventListener('click', () => wrap.remove());
  const liveShare = row.querySelector('.peer-row-share-live');
  if (liveShare) {
    liveShare.addEventListener('change', () => {
      window.api.peerSetShareAgents(peer.id, liveShare.checked).catch(() => {});
      const pop = document.getElementById('peer-info-popover');
      const popCheck = document.getElementById('peer-info-share');
      if (pop && popCheck && pop.dataset.peerId === String(peer.id)) popCheck.checked = liveShare.checked;
    });
  }
  row.querySelector('.peer-row-test').addEventListener('click', () => peerTestAndSetUp(row, status));
  const destInput = row.querySelector('.peer-row-dest');
  destInput.addEventListener('input', () => updatePeerDestBadge(row));
  updatePeerDestBadge(row); // reflect a pre-filled destination immediately
  const summary = document.createElement('div');
  summary.className = 'peer-row-summary';
  summary.innerHTML =
    `<span class="peer-row-caret">&#9654;</span>` +
    `<span class="peer-row-summary-label"></span>` +
    `<span class="peer-row-summary-status peer-status-dim"></span>`;
  function refreshSummary() {
    const lbl = row.querySelector('.peer-row-label').value.trim() || peerRowDest(row) || 'New peer';
    summary.querySelector('.peer-row-summary-label').textContent = lbl;
    const st = peer.id && peerStatuses.get(peer.id);
    const statEl = summary.querySelector('.peer-row-summary-status');
    if (st && st.online) statEl.textContent = st.version ? `online · v${st.version}` : 'online';
    else if (peer.id) statEl.textContent = 'offline';
    else statEl.textContent = '';
  }
  wrap._refreshSummary = refreshSummary;
  refreshSummary();
  summary.addEventListener('click', () => {
    if (wrap.classList.contains('collapsed')) {
      peersListBox.querySelectorAll('.peer-row-wrap').forEach((w) => collapsePeerRow(w));
      wrap.classList.remove('collapsed');
    } else {
      collapsePeerRow(wrap);
    }
  });
  wrap.appendChild(summary);
  wrap.appendChild(row);
  wrap.appendChild(status);
  peersListBox.appendChild(wrap);
  const st = peer.id && peerStatuses.get(peer.id);
  if (st && st.online && st.version) {
    const capList = (st.caps || []).join(', ') || 'none';
    const sev = ourAppVersion ? versionSeverity(ourAppVersion, st.version) : 'unknown';
    const delta = (sev === 'patch' || sev === 'minor' || sev === 'major')
      ? `<span class="peer-status-warn"> · outdated (you run v${esc(ourAppVersion)})</span>`
      : sev === 'newer'
        ? `<span class="peer-status-dim"> · newer than you (v${esc(ourAppVersion)})</span>`
        : '';
    renderPeerStatus(status,
      `<span class="peer-status-ok">✓ Clodex v${esc(st.version)}</span>` +
      `<span class="peer-status-dim"> · caps: ${esc(capList)}${st.platform ? ` · ${esc(st.platform)}` : ''}</span>${delta}`);
  }
}

function peerRowDest(row) {
  const el = row.querySelector('.peer-row-dest');
  return el ? el.value.trim() : '';
}

// Duplicates the kind tables in stores.js (PEER_CLOUD_KINDS) and tunnel-supervisor.js (CLOUD_KINDS)
// on purpose: those are main-process modules and this decides only what the dialog SAYS.
// `cli` is named in the badge because "it needs that CLI on YOUR machine" is the misconfig
// a cloud destination invites.
// `az` is absent deliberately — it has no destination-field syntax, so it arrives by import
// and is carried through a save by _cloudExtra like any other unedited field.
const PEER_CLOUD_UI = {
  ssm:     { name: 'AWS SSM',   cli: 'aws',     field: 'target',   prefix: 'ssm:' },
  kubectl: { name: 'kubectl',   cli: 'kubectl', field: 'target',   prefix: 'k8s:' },
  gcloud:  { name: 'GCP IAP',   cli: 'gcloud',  field: 'instance', prefix: 'gcp:' },
};

function peerCloudDest(peer) {
  for (const kind of ['ssm', 'kubectl', 'gcloud', 'az']) {
    const block = peer && peer[kind];
    if (!block || typeof block !== 'object') continue;
    const ui = PEER_CLOUD_UI[kind];
    const shown = ui ? ui.field : null;
    const rest = {};
    for (const [k, v] of Object.entries(block)) if (k !== shown && v) rest[k] = v;
    return {
      kind, rest,
      text: (ui && block[ui.field]) ? `${ui.prefix}${block[ui.field]}` : '',
    };
  }
  return null;
}

function updatePeerDestBadge(row) {
  const badge = row.querySelector('.peer-row-dest-badge');
  if (!badge) return;
  const cls = classifyPeerDest(peerRowDest(row));
  if (cls.kind === 'empty') {
    badge.className = 'peer-row-dest-badge hidden';
    badge.textContent = '';
    return;
  }
  badge.className = 'peer-row-dest-badge';
  if (cls.kind === 'ssh') badge.innerHTML = '<span class="peer-status-dim">→ ssh tunnel</span>';
  else if (cls.kind === 'url') badge.innerHTML = '<span class="peer-status-dim">→ direct (no tunnel)</span>';
  else if (PEER_CLOUD_UI[cls.kind]) {
    const ui = PEER_CLOUD_UI[cls.kind];
    badge.innerHTML = `<span class="peer-status-dim">→ ${esc(ui.name)} tunnel (needs the ${esc(ui.cli)} CLI locally)</span>`;
  } else badge.innerHTML = `<span class="peer-status-warn">${esc(cls.error)}</span>`;
}

function peerRowPort(row) {
  const el = row.querySelector('.peer-row-port');
  const raw = el ? el.value.trim() : '';
  return raw === '' ? NaN : parseInt(raw, 10);
}

function peerRowFolder(row) {
  const el = row.querySelector('.peer-row-folder');
  return el ? el.value.trim() : '';
}

function validatePeerRowInputs(row) {
  const portEl = row.querySelector('.peer-row-port');
  const folderEl = row.querySelector('.peer-row-folder');
  if (portEl) portEl.classList.remove('invalid');
  if (folderEl) folderEl.classList.remove('invalid');
  const port = peerRowPort(row);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    if (portEl) portEl.classList.add('invalid');
    return { ok: false, error: 'Port must be a number from 1 to 65535.' };
  }
  const cls = classifyDeployFolder(peerRowFolder(row));
  if (!cls.ok) {
    if (folderEl) folderEl.classList.add('invalid');
    return { ok: false, error: cls.error };
  }
  return { ok: true, port, folder: peerRowFolder(row) };
}

async function peerTestAndSetUp(row, status) {
  const dest = classifyPeerDest(peerRowDest(row));
  if (dest.kind === 'empty') { renderPeerStatus(status, `<span class="peer-status-warn">Enter an ssh host or URL first (e.g. user@laptop2).</span>`); return; }
  if (dest.kind === 'error') { renderPeerStatus(status, `<span class="peer-status-warn">${esc(dest.error)}</span>`); return; }
  if (dest.kind === 'url') {
    renderPeerStatus(status, `<span class="peer-status-dim">Direct URL — nothing to install over ssh; Save and it connects.</span>`);
    return;
  }
  if (PEER_CLOUD_UI[dest.kind]) {
    const ui = PEER_CLOUD_UI[dest.kind];
    const vs = validatePeerRowInputs(row);
    if (!vs.ok) { renderPeerStatus(status, `<span class="peer-status-warn">${esc(vs.error)}</span>`); return; }
    renderPeerStatus(status,
      `<span class="peer-status-dim">${esc(ui.name)} tunnel — Test &amp; Set Up is ssh-only, because installing runs a shell and copies files over ssh and a port-forward carries neither.</span>` +
      `<div class="peer-status-note">Clodex must already be running on the target, listening on port ${esc(String(vs.port))}. Install it there yourself, then Save — the tunnel connects automatically. Needs the <code>${esc(ui.cli)}</code> CLI on THIS machine.</div>`);
    return;
  }
  const sshHost = dest.sshHost;
  const v = validatePeerRowInputs(row);
  if (!v.ok) { renderPeerStatus(status, `<span class="peer-status-warn">${esc(v.error)}</span>`); return; }
  const port = v.port;
  const testBtn = row.querySelector('.peer-row-test');
  testBtn.disabled = true;
  renderPeerStatus(status, `<span class="peer-status-dim">ssh <span class="peer-spin">…</span> connecting to ${esc(sshHost)}</span>`);
  const tokenEl = row.querySelector('.peer-row-token');
  const typedToken = tokenEl ? tokenEl.value.trim() : '';
  const probeOpts = { peerId: row.dataset.peerId };
  if (typedToken) probeOpts.token = typedToken;
  let res;
  try { res = await window.api.peerProbe(sshHost, port, probeOpts); }
  catch (e) { res = { kind: 'ssh-fail', stderr: (e && e.message) || 'probe failed' }; }
  testBtn.disabled = false;
  if (!res) { renderPeerStatus(status, `<span class="peer-status-warn">No response from probe.</span>`); return; }
  if (res.kind === 'hello-ok') {
    const caps = (res.caps || []).join(', ') || 'none';
    const plat = res.platform ? ` · ${esc(res.platform)}` : '';
    renderPeerStatus(status,
      `<span class="peer-status-ok">✓ ssh · Clodex v${esc(res.version || '?')}</span>` +
      `<span class="peer-status-dim"> · caps: ${esc(caps)}${plat}</span>` +
      `<div class="peer-status-note">Ready — click Save to add this peer.</div>`);
  } else if (res.kind === 'no-listener') {
    renderPeerStatus(status,
      `<span class="peer-status-ok">✓ ssh</span><span class="peer-status-dim"> · no Clodex answering on 127.0.0.1:${port}</span>` +
      `<div class="peer-status-actions"><button type="button" class="peer-install-btn">Install Clodex on this peer</button></div>`);
    status.querySelector('.peer-install-btn').addEventListener('click', () => peerRunDeploy(row, status, sshHost, port));
  } else if (res.kind === 'auth-required') {
    if (res.tokenSent) {
      renderPeerStatus(status,
        `<span class="peer-status-ok">✓ ssh</span><span class="peer-status-warn"> · Clodex is running on 127.0.0.1:${port}, but it rejected that auth token.</span>` +
        `<div class="peer-status-note">Check the token below matches <code>CLODEX_REMOTE_TOKEN</code> on the peer, then Test again.</div>`);
    } else {
      renderPeerStatus(status,
        `<span class="peer-status-ok">✓ ssh</span><span class="peer-status-warn"> · something is answering on 127.0.0.1:${port} and requires an auth token — most likely a token-protected Clodex.</span>` +
        `<div class="peer-status-note">Enter the peer's <code>CLODEX_REMOTE_TOKEN</code> in the token field below, then Test again.</div>`);
    }
  } else if (res.kind === 'not-clodex') {
    renderPeerStatus(status,
      `<span class="peer-status-ok">✓ ssh</span><span class="peer-status-warn"> · something is answering on 127.0.0.1:${port}, but it isn't Clodex.</span>` +
      `<div class="peer-status-note">Pick a different port, or free that one on the peer.</div>`);
  } else { // ssh-fail
    renderPeerStatus(status,
      `<span class="peer-status-err">✗ ssh could not connect.</span>` +
      (res.stderr ? `<pre class="peer-status-pre">${esc(res.stderr)}</pre>` : '') +
      `<div class="peer-status-note">Check key-based ssh works from a terminal (<code>ssh ${esc(sshHost)}</code>), and that Remote Login is enabled on the peer.</div>`);
  }
}

async function peerRunDeploy(row, status, sshHost, port) {
  const folder = peerRowFolder(row);   // '' → box uses the script default clone dir
  const steps = new Map();   // name -> { el, state }
  const sudoCmds = [];
  const logLines = [];       // raw ::marker stream, replayed to a fix agent on failure
  let sawDone = false;
  renderPeerStatus(status,
    `<div class="peer-status-dim">Installing Clodex on ${esc(sshHost)} — this can take a few minutes on first run.</div>` +
    `<div class="peer-deploy-steps"></div>` +
    `<div class="peer-deploy-tail"></div>`);
  const stepsBox = status.querySelector('.peer-deploy-steps');
  const tailBox = status.querySelector('.peer-deploy-tail');
  const stepEl = (name) => {
    let s = steps.get(name);
    if (!s) {
      const el = document.createElement('div');
      el.className = 'peer-deploy-step';
      el.innerHTML = `<span class="peer-deploy-mark">…</span> <span class="peer-deploy-name">${esc(name)}</span> <span class="peer-deploy-reason"></span>`;
      stepsBox.appendChild(el);
      s = { el, state: 'run' };
      steps.set(name, s);
    }
    return s;
  };
  deployLineHandlers.set(sshHost, (line) => {
    logLines.push(line);
    const ev = parseDeployLine(line);
    if (ev.type === 'step') { stepEl(ev.name); }
    else if (ev.type === 'ok') { const s = stepEl(ev.name); s.state = 'ok'; s.el.querySelector('.peer-deploy-mark').textContent = '✓'; s.el.classList.add('ok'); }
    else if (ev.type === 'fail') {
      const s = stepEl(ev.name); s.state = 'fail';
      s.el.querySelector('.peer-deploy-mark').textContent = '✗';
      s.el.querySelector('.peer-deploy-reason').textContent = ev.reason ? `— ${ev.reason}` : '';
      s.el.classList.add('fail');
    }
    else if (ev.type === 'need-sudo') { tailBox.innerHTML = `<div class="peer-status-warn">Needs sudo: ${esc(ev.what)}</div>`; }
    else if (ev.type === 'sudo-cmd') {
      sudoCmds.push(ev.command);
      tailBox.innerHTML =
        `<div class="peer-status-warn">Run these on the peer, then click Test &amp; Set Up again:</div>` +
        `<pre class="peer-status-pre peer-sudo-cmds">${esc(sudoCmds.join('\n'))}</pre>`;
    }
    else if (ev.type === 'done') { sawDone = true; }
  });
  let res;
  try { res = await window.api.peerDeploy(sshHost, { port, folder }); }
  catch (e) { res = { ok: false, error: (e && e.message) || 'deploy failed' }; }
  deployLineHandlers.delete(sshHost);
  if (res && res.ok && sawDone) {
    tailBox.innerHTML = `<div class="peer-status-ok">✓ Clodex is running on ${esc(sshHost)}. Click Save to add the peer — the tunnel connects automatically.</div>`;
  } else if (res && res.needSudo) {
    if (!sudoCmds.length) tailBox.innerHTML = `<div class="peer-status-warn">Needs sudo on the peer — see the peer's terminal, then Test &amp; Set Up again.</div>`;
    appendDeployActions(tailBox, row, status, sshHost, port, null);
  } else {
    const why = res && res.timedOut ? 'timed out' : (res && res.error) ? res.error : `exit ${res ? res.code : '?'}`;
    const tail = res && res.stderr ? `<pre class="peer-status-pre">${esc(res.stderr)}</pre>` : '';
    tailBox.innerHTML = `<div class="peer-status-err">Install did not finish (${esc(String(why))}).</div>${tail}`;
    const logText = logLines.join('\n') + (res && res.stderr ? `\n\n[stderr]\n${res.stderr}` : '');
    appendDeployActions(tailBox, row, status, sshHost, port, logText);
  }
}

function appendDeployActions(tailBox, row, status, sshHost, port, logText) {
  const actions = document.createElement('div');
  actions.className = 'peer-status-actions';
  if (logText != null) {
    const fix = document.createElement('button');
    fix.type = 'button';
    fix.className = 'peer-fix-btn';
    fix.textContent = 'Fix with an agent…';
    fix.addEventListener('click', async () => {
      const label = row.querySelector('.peer-row-label').value.trim() || sshHost;
      const go = await window.api.confirmDeployFix(sshHost);
      if (!go) return;
      const res = await window.api.peerDeployFix(sshHost, port, label, logText);
      if (res && res.ok) {
        showToast(`Opened agent session "${res.name}" to fix ${label}.`, { kind: 'peer-ui' });
        if (!sessions.has(res.name)) {
          createTerminal(res.name);
          addSessionToSidebar(res.name, res.type || 'claude', res.cwd || '', null,
            res.backend || null, null, false, null, res.fixFor || sshHost);
        }
        await switchToNewSession(res.name, { agentInitiated: false });
        const working = document.createElement('div');
        working.className = 'peer-status-ok peer-fix-working';
        working.textContent = `Agent ${res.name} is working on it in this workspace's session list — it will post to your inbox when done; then click Test & Set Up again.`;
        actions.remove();
        tailBox.appendChild(working);
      } else {
        showToast(`Open fix session failed: ${(res && res.error) || 'no response'}`, { kind: 'warm' });
      }
    });
    actions.appendChild(fix);
  }
  const retest = document.createElement('button');
  retest.type = 'button';
  retest.className = 'secondary peer-retest-btn';
  retest.textContent = 'Re-test';
  retest.addEventListener('click', () => peerTestAndSetUp(row, status));
  actions.appendChild(retest);
  tailBox.appendChild(actions);
}

function renderPeerStatus(status, html) {
  status.innerHTML = html;
  status.classList.remove('hidden');
}

function collectPeers() {
  const out = [];
  for (const row of peersListBox.querySelectorAll('.peer-row')) {
    const destEl = row.querySelector('.peer-row-dest');
    if (destEl) destEl.classList.remove('invalid');
    let dest = classifyPeerDest(peerRowDest(row));
    // An unshowable cloud peer (az: no destination-field syntax) leaves the dest input blank,
    // so classifyPeerDest says 'empty'. Without rewriting it as a dest here the row would be
    // skipped — opening the dialog and pressing Save would silently delete every az peer.
    const unshowable = (dest.kind === 'empty' && row._cloudExtra && !PEER_CLOUD_UI[row._cloudExtra.kind])
      ? { kind: row._cloudExtra.kind, [row._cloudExtra.kind]: { ...row._cloudExtra.rest } }
      : null;
    if (unshowable) dest = unshowable;
    if (dest.kind === 'empty') continue;
    const label = row.querySelector('.peer-row-label').value.trim();
    if (dest.kind === 'error') {
      if (destEl) destEl.classList.add('invalid');
      const status = row.parentElement && row.parentElement.querySelector('.peer-row-status');
      if (status) renderPeerStatus(status, `<span class="peer-status-warn">${esc(dest.error)}</span>`);
      return { ok: false, error: dest.error, row };
    }
    const v = validatePeerRowInputs(row);
    if (!v.ok) {
      const status = row.parentElement && row.parentElement.querySelector('.peer-row-status');
      if (status) renderPeerStatus(status, `<span class="peer-status-warn">${esc(v.error)}</span>`);
      return { ok: false, error: v.error, row };
    }
    const cloudBlock = (PEER_CLOUD_UI[dest.kind] || unshowable) ? dest[dest.kind] : null;
    const peer = {
      id: row.dataset.peerId,
      label: label || dest.sshHost || dest.url
        || (PEER_CLOUD_UI[dest.kind] && cloudBlock && cloudBlock[PEER_CLOUD_UI[dest.kind].field])
        || dest.kind,
    };
    if (dest.kind === 'ssh') peer.sshHost = dest.sshHost;
    else if (dest.kind === 'url') peer.url = dest.url;
    else if (cloudBlock) {
      // Carry back the stashed settings-file-only fields, but only when the KIND is unchanged:
      // retyping the destination as a different cloud would otherwise graft the old kind's
      // selectors onto the new block.
      const carried = (row._cloudExtra && row._cloudExtra.kind === dest.kind) ? row._cloudExtra.rest : {};
      peer[dest.kind] = { ...cloudBlock, ...carried };
    }
    peer.remotePort = v.port;
    if (v.folder) peer.deployFolder = v.folder;
    // Write-only token: a typed value SETS it, the clear checkbox sends '' to delete it, and a
    // blank field OMITS the key so the stored token carries forward (the dialog only ever
    // knows hasToken, never the value). Typed wins over clear if both are set.
    const tokenInput = row.querySelector('.peer-row-token');
    const clearBox = row.querySelector('.peer-row-token-clear');
    const typed = tokenInput ? tokenInput.value.trim() : '';
    if (typed) peer.token = typed;
    else if (clearBox && clearBox.checked) peer.token = '';
    const shareBox = row.querySelector('.peer-row-share-check');
    if (shareBox) peer.shareAgents = shareBox.checked;
    out.push(peer);
  }
  return { ok: true, peers: out };
}

document.getElementById('peers-add').addEventListener('click', () => addPeerRow({}, { expanded: true }));

const peersImportBox = document.getElementById('peers-import-box');

function closePeersImport() {
  peersImportBox.classList.add('hidden');
  peersImportBox.innerHTML = '';
}

async function openPeersImport() {
  peersImportBox.classList.remove('hidden');
  peersImportBox.innerHTML = '<span class="peer-status-dim">Reading clodexctl contexts…</span>';
  let res;
  try { res = await window.api.peerImportPreview(); }
  catch (e) { res = { ok: false, error: e && e.message ? e.message : String(e) }; }
  if (!res || !res.ok) {
    peersImportBox.innerHTML = `<span class="peer-status-err">${esc((res && res.error) || 'could not read the contexts file')}</span>`;
    return;
  }
  renderPeersImport(res);
}

function renderPeersImport(res) {
  const cands = Array.isArray(res.candidates) ? res.candidates : [];
  const addable = cands.filter((c) => c.action === 'add');
  const parts = [];
  parts.push(`<div class="peer-status-dim">${esc(res.file || 'contexts.json')}</div>`);
  for (const w of Array.isArray(res.warnings) ? res.warnings : []) {
    parts.push(`<div class="peer-status-warn">${esc(w)}</div>`);
  }
  if (cands.length === 0) {
    parts.push('<div class="peer-status-note">No contexts found. Add one with <code>clodexctl create node</code>.</div>');
  }
  for (const c of cands) {
    const tok = c.tokenState === 'set' ? 'token set' : 'no token';
    if (c.action === 'add') {
      parts.push(
        `<label class="peers-import-row">`
        + `<input type="checkbox" class="peers-import-check" data-name="${esc(c.name)}" checked>`
        + `<span class="peers-import-name">${esc(c.name)}</span>`
        + `<span class="peers-import-target">${esc(c.kind)} · ${esc(c.target)} · ${esc(tok)}</span>`
        + `</label>`,
      );
    } else {
      parts.push(
        `<div class="peers-import-row">`
        + `<span style="flex:0 0 14px"></span>`
        + `<span class="peers-import-name peer-status-dim">${esc(c.name)}</span>`
        + `<span class="peers-import-target">${esc(c.reason || 'skipped')}</span>`
        + `</div>`,
      );
    }
  }
  parts.push('<div class="peer-status-note">Importing COPIES the destination and its token. Editing the context later does not change the peer, and editing the peer does not change the context.</div>');
  parts.push(
    '<div class="peer-status-actions">'
    + `<button type="button" class="peers-import-go"${addable.length ? '' : ' disabled'}>Import ${addable.length || ''}</button>`
    + '<button type="button" class="secondary peers-import-cancel">Cancel</button>'
    + '</div>',
  );
  peersImportBox.innerHTML = parts.join('');
  peersImportBox.querySelector('.peers-import-cancel').addEventListener('click', closePeersImport);
  peersImportBox.querySelector('.peers-import-go').addEventListener('click', async () => {
    const names = [...peersImportBox.querySelectorAll('.peers-import-check')]
      .filter((el) => el.checked).map((el) => el.dataset.name);
    if (names.length === 0) return;
    peersImportBox.innerHTML = '<span class="peer-status-dim">Importing…</span>';
    let out;
    try { out = await window.api.peerImportApply(names); }
    catch (e) { out = { ok: false, error: e && e.message ? e.message : String(e) }; }
    if (!out || !out.ok) {
      peersImportBox.innerHTML = `<span class="peer-status-err">${esc((out && out.error) || 'import failed')}</span>`;
      return;
    }
    closePeersImport();
    await openPeersDialog();
    if (Array.isArray(out.rejected) && out.rejected.length) {
      peersImportBox.classList.remove('hidden');
      peersImportBox.innerHTML =
        `<span class="peer-status-warn">Imported ${out.imported.length}; `
        + `${esc(out.rejected.join(', '))} could not be saved as ${out.rejected.length === 1 ? 'a peer' : 'peers'}.</span>`;
    }
  });
}

document.getElementById('peers-import').addEventListener('click', () => {
  if (peersImportBox.classList.contains('hidden')) openPeersImport();
  else closePeersImport();
});

async function boxPeerIds() {
  try { return new Set(((await window.api.sandboxListBoxes()) || []).map((b) => b && b.id).filter(Boolean)); }
  catch { return new Set(); }
}

async function openPeersDialog() {
  const s = await window.api.getSettings();
  peersListBox.innerHTML = '';
  closePeersImport();   // never leave a stale preview from a previous open
  const boxIds = await boxPeerIds();
  const peers = s.peers || [];
  const genuine = peers.filter((p) => !(p && boxIds.has(p.id)));
  for (const p of genuine) addPeerRow(p);
  if (genuine.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint-text peers-empty';
    empty.textContent = 'No peers yet.';
    peersListBox.appendChild(empty);
  }
  peersOverlay.classList.remove('hidden');
}

function closePeersDialog() { peersOverlay.classList.add('hidden'); }

const PEER_SAVE_CARRIED = { relayAllowed: true, shareAgents: [true, false], disabled: true, inbox: 'claim' };

document.getElementById('btn-peers-cancel').addEventListener('click', closePeersDialog);
document.getElementById('btn-peers-save').addEventListener('click', async () => {
  const collected = collectPeers();
  if (!collected.ok) {
    if (collected.row && collected.row.parentElement) collected.row.parentElement.classList.remove('collapsed');
    return;
  }
  // Re-merge the managed box peers FRESH at write time, never from a dialog-open stash: a box
  // Rebuild since open re-registers its peer with a new url/token, and setSettings replaces the
  // whole peers array. Strip hasToken (derived); omitted tokens carry forward by id.
  const fresh = await window.api.getSettings();
  const boxIds = await boxPeerIds();
  const boxPeers = (fresh.peers || [])
    .filter((p) => p && boxIds.has(p.id))
    .map(({ hasToken, ...rest }) => rest);
  const storedById = new Map((fresh.peers || []).filter(Boolean).map((p) => [String(p.id), p]));
  const peers = collected.peers.map((peer) => {
    const stored = storedById.get(String(peer.id));
    if (!stored) return peer;
    const out = { ...peer };
    for (const [key, value] of Object.entries(PEER_SAVE_CARRIED)) {
      if ([].concat(value).includes(stored[key])) out[key] = stored[key];
    }
    return out;
  });
  await window.api.setSettings({ peers: [...peers, ...boxPeers] });
  closePeersDialog();
});
peersOverlay.addEventListener('mousedown', (e) => { if (e.target === peersOverlay) closePeersDialog(); });
window.api.onRequestOpenPeersDialog(() => openPeersDialog());
const operatorClientsDialog = createOperatorClientsDialog({ api: window.api, doc: document, clipboard: navigator.clipboard });
window.api.onRequestOpenOperatorClients(() => operatorClientsDialog.open());
const messagesDialog = createMessagesDialog({ api: window.api, doc: document, onUnread: (n) => paintMessagesUnread(n) });
window.api.onRequestOpenMessages(() => messagesDialog.open());
window.api.onMessagesChanged((m) => messagesDialog.onChanged(m));
window.addEventListener('clodex-web-disconnected', () => messagesDialog.close());
document.getElementById('messages-open').addEventListener('click', () => messagesDialog.open());

function paintMessagesUnread(n) {
  const badge = document.getElementById('messages-unread');
  if (!badge) return;
  const text = unreadText(n);
  badge.textContent = text;
  badge.hidden = !text;
}

// Reads `plugins.status`, not `catalog()`: catalog lists what successfully registered, which
// by definition excludes the plugin you came here to fix.
// Toggling applies IMMEDIATELY (its own await, no Save button) — enable/disable tears down
// live DOM in every window, so a Cancel that silently left the plugin gone would be a lie.
const pluginsOverlay = document.getElementById('plugins-overlay');
const pluginsList = document.getElementById('plugins-list');
const pluginsRegisterNote = document.getElementById('plugins-register-note');
let pluginsUpdateRefresh = null;

function showPluginsRegisterNote(text, kind) {
  if (!pluginsRegisterNote) return;
  pluginsRegisterNote.className = kind === 'warn' ? 'plugin-row-note warn' : 'plugin-row-note';
  pluginsRegisterNote.textContent = text || '';
  pluginsRegisterNote.classList.toggle('hidden', !text);
}

function closePluginsDialog() {
  closePluginReadmePopover();
  pluginsUpdateRefresh = null;
  pluginsOverlay.classList.add('hidden');
}

const pluginReadmePopover = document.getElementById('plugin-readme-popover');
const pluginReadmePopoverName = document.getElementById('plugin-readme-popover-name');
const pluginReadmePopoverBody = document.getElementById('plugin-readme-popover-body');

function closePluginReadmePopover() {
  if (pluginReadmePopover) pluginReadmePopover.classList.add('hidden');
}

function openPluginReadmePopover(name, markdown, anchor) {
  if (!pluginReadmePopover) return;
  pluginReadmePopoverName.textContent = name;
  pluginReadmePopoverBody.innerHTML = '';
  pluginReadmePopoverBody.appendChild(renderMarkdown(markdown));
  pluginReadmePopover.classList.remove('hidden');
  placeAboveAnchor(pluginReadmePopover, anchor);
}

if (pluginReadmePopover) {
  document.getElementById('plugin-readme-popover-close')
    .addEventListener('click', closePluginReadmePopover);
}

async function openPluginsDialog() {
  showPluginsRegisterNote('');
  closePluginsLibrarySection();
  closePluginsSourceSection();
  pluginsUpdateRefresh = {};
  await renderPluginsDialog();
  pluginsOverlay.classList.remove('hidden');
}

async function renderPluginsDialog() {
  if (!pluginsList) return [];
  let status = null;
  try { status = await window.api.pluginInvoke('_host', 'plugins.status'); } catch {}
  let updates = null;
  try { updates = await window.api.pluginInvoke('_host', 'plugins.updatesAvailable'); } catch {}
  const updateSig = (list) => (list || []).map((u) => `${u.id}@${u.to}@${u.version}`).join(',');
  const updateList = ((updates && updates.ok && updates.updates) || []);
  const updateById = new Map(updateList.map((u) => [u.id, u]));
  const refreshToken = pluginsUpdateRefresh;
  if (refreshToken && !refreshToken.fired) {
    refreshToken.fired = true;
    const painted = updateSig(updateList);
    (async () => {
      let fresh = null;
      try {
        fresh = await window.api.pluginInvoke('_host', 'plugins.updatesAvailable', [{ refresh: true }]);
      } catch {}
      if (pluginsUpdateRefresh !== refreshToken) return;
      if (updateSig((fresh && fresh.ok && fresh.updates) || []) === painted) return;
      await renderPluginsDialog();
    })().catch(() => {});
  }
  const plugins = (status && status.ok && status.plugins) || [];
  const problems = (status && status.ok && status.problems) || [];
  const webView = !!window.__CLODEX_WEB__;
  const shadowed = (status && status.ok && status.shadowed) || [];
  const skipped = (status && status.ok && status.skipped) || [];
  pluginsList.innerHTML = '';
  if (!plugins.length && !problems.length && !shadowed.length && !skipped.length) {
    const empty = document.createElement('div');
    empty.className = 'plugin-row-note';
    empty.textContent = 'No plugins are installed.';
    pluginsList.appendChild(empty);
  }
  for (const p of plugins) {
    const row = document.createElement('div');
    row.className = 'plugin-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!p.enabled;
    cb.disabled = webView;
    if (webView) cb.title = 'Plugins are turned on and off from the desktop app';
    cb.addEventListener('change', async () => {
      cb.disabled = true;
      try { await window.api.pluginSetEnabled(p.id, cb.checked); } catch {}
      cb.disabled = false;
      await renderPluginsDialog();
    });
    const body = document.createElement('div');
    body.className = 'plugin-row-body';
    const nameEl = document.createElement('div');
    nameEl.className = 'plugin-row-name';
    const origin = pluginOrigin(p);
    const originEl = document.createElement('span');
    originEl.className = 'plugin-row-origin';
    originEl.textContent = origin.glyph;
    originEl.title = origin.label;
    nameEl.appendChild(originEl);
    const nameText = document.createElement('span');
    nameText.textContent = p.name || p.id;
    nameEl.appendChild(nameText);
    if (p.version) {
      const v = document.createElement('span');
      v.className = 'plugin-row-version';
      v.textContent = `v${p.version}`;
      nameEl.appendChild(v);
    }
    body.appendChild(nameEl);
    const upd = updateById.get(p.id);
    if (upd) {
      const u = document.createElement('div');
      u.className = 'plugin-row-note plugin-row-update';
      u.textContent = (p.version && upd.version)
        ? `Update available (${p.version} → ${upd.version})`
        : 'Update available';
      body.appendChild(u);
    }
    if (p.description) {
      const d = document.createElement('div');
      d.className = 'plugin-row-note plugin-row-desc';
      d.textContent = p.description;
      d.title = p.description;
      body.appendChild(d);
    }
    if (p.verbConflict) {
      const n = document.createElement('div');
      n.className = 'plugin-row-note warn';
      n.textContent = `Not running: it uses the intent verb [agent:${p.verbConflict.verb}], which the "${p.verbConflict.heldBy}" plugin already registered. Two plugins cannot share a verb — disable one of them.`;
      body.appendChild(n);
    } else if (p.restartRequired) {
      // Node's require cache is keyed by path: the code in memory is the OLD code no matter
      // what the manifest beside it now says, and the version shown on this row comes from
      // that manifest — displaying it silently would claim an upgrade never performed.
      const n = document.createElement('div');
      n.className = 'plugin-row-note warn';
      const was = p.restartRequired.was ? `v${p.restartRequired.was}` : 'no version';
      const now = p.restartRequired.now ? `v${p.restartRequired.now}` : 'no version';
      n.textContent = p.restartRequired.dirChanged
        ? `Restart required: a different copy of this plugin (${now}) now wins, but the ${was} copy loaded at startup is still the one running.`
        : `Restart required: the files on disk changed (${was} → ${now}), but the ${was} code loaded at startup is still the one running. Quit and reopen Clodex to pick this up.`;
      body.appendChild(n);
    } else if (p.quarantined || p.failCount) {
      const n = document.createElement('div');
      n.className = 'plugin-row-note warn';
      n.textContent = p.quarantined
        ? `Disabled automatically: activate() threw on ${p.failCount} consecutive launches — ${p.lastError || 'unknown error'}`
        : `Failed to activate once (${p.lastError || 'unknown error'}) — one more and it will be held back.`;
      body.appendChild(n);
    }
    if (p.linkedFrom) {
      const l = document.createElement('div');
      l.className = 'plugin-row-note plugin-row-path';
      l.textContent = `Registered from ${p.linkedFrom}`;
      l.title = p.linkedFrom;
      body.appendChild(l);
    }
    if (p.source) {
      const s = document.createElement('div');
      s.className = 'plugin-row-note plugin-row-src';
      s.textContent = sourceLine(p.source);
      s.title = sourceLine(p.source);
      body.appendChild(s);
    }
    row.appendChild(cb);
    row.appendChild(body);
    const rowActions = document.createElement('div');
    rowActions.className = 'plugin-row-actions';
    row.appendChild(rowActions);
    if (p.hasReadme) {
      const help = document.createElement('button');
      help.type = 'button';
      help.className = 'secondary';
      help.textContent = 'Help';
      help.title = `Show ${p.name || p.id}'s README`;
      help.addEventListener('click', async () => {
        let r = null;
        try { r = await window.api.pluginInvoke('_host', 'plugins.readme', [p.id]); } catch {}
        if (!r || !r.ok) {
          showPluginsRegisterNote(`Could not read ${p.name || p.id}'s README: ${(r && r.error) || 'unknown error'}`, 'warn');
          return;
        }
        openPluginReadmePopover(p.name || p.id, r.markdown, help);
      });
      rowActions.appendChild(help);
    }
    if (p.quarantined && !webView) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'secondary';
      retry.textContent = 'Retry';
      retry.addEventListener('click', async () => {
        retry.disabled = true;
        let r = null;
        try { r = await window.api.pluginSetEnabled(p.id, true); } catch {}
        if (r && r.ok) showToast(`${p.name || p.id} activated.`, { kind: 'peer-ui' });
        else showToast(`${p.name || p.id} failed again: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 9000 });
        await renderPluginsDialog();
      });
      rowActions.appendChild(retry);
    }
    if (p.linkedFrom && !webView) {
      const un = document.createElement('button');
      un.type = 'button';
      un.className = 'secondary';
      un.textContent = 'Unregister';
      un.title = `Remove the link at the plugins folder — ${p.linkedFrom} itself is left alone`;
      un.addEventListener('click', async () => {
        un.disabled = true;
        let r = null;
        try { r = await window.api.pluginInvoke('_host', 'plugins.unregister', [p.id]); } catch {}
        if (!r || !r.ok) {
          un.disabled = false;
          showPluginsRegisterNote(`Could not unregister ${p.name || p.id}: ${(r && r.error) || 'unknown error'}`, 'warn');
          return;
        }
        try { await window.api.pluginInvoke('_host', 'plugins.rescan'); } catch {}
        showPluginsRegisterNote(`Unregistered ${p.name || p.id}. ${p.linkedFrom} was left where it is.`);
        await renderPluginsDialog();
      });
      rowActions.appendChild(un);
    }
    if (p.source && !webView) {
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'secondary';
      up.textContent = 'Update…';
      up.title = `Re-resolve github.com/${p.source.repo} at ${p.source.ref || 'the default branch'} and show what would change before anything is replaced`;
      up.addEventListener('click', () => openPluginsSourceUpdate(p));
      rowActions.appendChild(up);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'secondary';
      rm.textContent = 'Remove';
      rm.title = `Delete ${p.id} from the plugins folder — it was fetched from github.com/${p.source.repo} and can be installed again`;
      rm.addEventListener('click', async () => {
        const name = p.name || p.id;
        if (!confirm(`Remove ${name}? Its folder in the plugins folder is deleted — it was fetched from github.com/${p.source.repo} and can be installed again.`)) return;
        rm.disabled = true;
        let r = null;
        try { r = await window.api.pluginInvoke('_host', 'plugins.removeSourcePlugin', [p.id]); } catch {}
        if (!r || !r.ok) {
          rm.disabled = false;
          showPluginsRegisterNote(`Could not remove ${name}: ${(r && r.error) || 'unknown error'}`, 'warn');
          return;
        }
        showPluginsRegisterNote(`Removed ${name}.${r.kept ? ` Your edited copy was kept at ${r.kept}.` : ''}`);
        if (pluginsSourceTarget === p.id) closePluginsSourceSection();
        await renderPluginsDialog();
      });
      rowActions.appendChild(rm);
    }
    pluginsList.appendChild(row);
    if (pluginBar.settingsSectionOwners().includes(p.id)) {
      pluginsList.appendChild(makePluginSettingsPanel(p, rowActions));
    }
  }
  for (const pr of problems) {
    const row = document.createElement('div');
    row.className = 'plugin-row';
    const body = document.createElement('div');
    body.className = 'plugin-row-body';
    const nameEl = document.createElement('div');
    nameEl.className = 'plugin-row-name';
    const prPad = document.createElement('span');
    prPad.className = 'plugin-row-origin';
    nameEl.appendChild(prPad);
    const prName = document.createElement('span');
    prName.textContent = pr.dir;
    nameEl.appendChild(prName);
    body.appendChild(nameEl);
    const n = document.createElement('div');
    n.className = 'plugin-row-note warn';
    n.textContent = `Not loaded: ${pr.why}`;
    body.appendChild(n);
    row.appendChild(body);
    pluginsList.appendChild(row);
  }
  // No toggle: the enabled flag is keyed by bare id and belongs to whichever copy WON, so a
  // checkbox here would toggle the other plugin.
  // The loser can be the BUILT-IN copy (a higher-versioned user copy supersedes it), so a user
  // plugin declaring version 99 wins forever. The row must name both versions or a user has no
  // way to work out why their update did nothing.
  for (const sh of shadowed) {
    const row = document.createElement('div');
    row.className = 'plugin-row';
    const body = document.createElement('div');
    body.className = 'plugin-row-body';
    const nameEl = document.createElement('div');
    nameEl.className = 'plugin-row-name';
    const shPad = document.createElement('span');
    shPad.className = 'plugin-row-origin';
    nameEl.appendChild(shPad);
    const shName = document.createElement('span');
    shName.textContent = sh.id;
    nameEl.appendChild(shName);
    if (sh.rootLabel) {
      const r = document.createElement('span');
      r.className = 'plugin-row-version';
      r.textContent = sh.version ? `${sh.rootLabel} v${sh.version}` : sh.rootLabel;
      nameEl.appendChild(r);
    }
    body.appendChild(nameEl);
    const n = document.createElement('div');
    n.className = 'plugin-row-note warn';
    const mine = sh.version ? `v${sh.version}` : 'no version';
    const winner = sh.shadowedByLabel || sh.shadowedBy;
    const theirs = sh.shadowedByVersion ? `v${sh.shadowedByVersion}` : 'no version';
    if (sh.reason === 'superseded') {
      n.textContent = `Not running: this ${sh.rootLabel || sh.root} copy is ${mine} and the ${winner} copy is ${theirs} — the higher version wins.`;
    } else if (!sh.comparable) {
      n.textContent = `Not running: shadowed by the ${winner} copy (${theirs}). This copy's version (${sh.version ? JSON.stringify(sh.version) : 'missing'}) is not a plain number like 1.2.0, so it can never take over — fix the version to supersede it.`;
    } else {
      n.textContent = `Not running: shadowed by the ${winner} copy of the same id (${theirs}). This copy is ${mine}; a user copy only takes over when its version is higher.`;
    }
    body.appendChild(n);
    if (sh.dir) {
      const d = document.createElement('div');
      d.className = 'plugin-row-note';
      d.textContent = sh.dir;
      body.appendChild(d);
    }
    row.appendChild(body);
    pluginsList.appendChild(row);
  }
  for (const sk of skipped) {
    const row = document.createElement('div');
    row.className = 'plugin-row';
    const body = document.createElement('div');
    body.className = 'plugin-row-body';
    const nameEl = document.createElement('div');
    nameEl.className = 'plugin-row-name';
    const skPad = document.createElement('span');
    skPad.className = 'plugin-row-origin';
    nameEl.appendChild(skPad);
    const skName = document.createElement('span');
    skName.textContent = sk.name;
    nameEl.appendChild(skName);
    body.appendChild(nameEl);
    const n = document.createElement('div');
    n.className = 'plugin-row-note warn';
    const needs = sk.requires === 'electron' ? 'the desktop app' : sk.requires;
    n.textContent = `Not available on this node: needs ${needs}`;
    body.appendChild(n);
    row.appendChild(body);
    pluginsList.appendChild(row);
  }
  return plugins;
}

// A plugin's own settings live with the plugin, not in Preferences. The panel is INLINE under
// the row rather than a second overlay: #prefs-overlay and #plugins-overlay are siblings with no
// stacking manager, so a dialog opened over a dialog is a layering bug.
function makePluginSettingsPanel(p, rowActions) {
  const panel = document.createElement('div');
  panel.className = 'plugin-settings-panel hidden';
  const sections = document.createElement('div');
  panel.appendChild(sections);
  const actions = document.createElement('div');
  actions.className = 'plugin-settings-actions';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'secondary';
  save.textContent = 'Save';
  actions.appendChild(save);
  panel.appendChild(actions);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'secondary';
  toggle.textContent = 'Settings';
  toggle.addEventListener('click', async () => {
    if (!panel.classList.contains('hidden')) {
      panel.classList.add('hidden');
      return;
    }
    let values = {};
    try {
      const r = await window.api.pluginInvoke('_host', 'settings.get', [p.id]);
      if (r && r.ok) values = r.values || {};
    } catch {}
    pluginBar.renderSectionsInto(p.id, sections, values);
    panel.classList.remove('hidden');
  });
  rowActions.appendChild(toggle);

  save.addEventListener('click', async () => {
    const patch = pluginBar.collectSectionsFrom(p.id, sections);
    if (patch) {
      save.disabled = true;
      let r = null;
      try { r = await window.api.pluginInvoke('_host', 'settings.set', [p.id, patch]); } catch {}
      save.disabled = false;
      if (!r || !r.ok) {
        showToast(`Could not save ${p.name || p.id} settings: ${(r && r.error) || 'unknown error'}`, { kind: 'error' });
        return;
      }
    }
    panel.classList.add('hidden');
  });
  return panel;
}

// On web this is a DIFFERENT action, not a degraded one: revealing in a file manager would
// open the folder on the machine holding the browser, while the plugins live on the machine
// running the engine. So the browser shows the engine's path and listing instead.
const pluginsFolderPanel = document.getElementById('plugins-folder');

async function showPluginsFolderListing() {
  if (!pluginsFolderPanel) return;
  let r = null;
  try { r = await window.api.pluginInvoke('_host', 'plugins.listUserRoot'); } catch {}
  if (!r || !r.ok || !r.dir) {
    showToast(`Could not locate the plugins folder: ${(r && r.error) || 'unknown error'}`, { kind: 'error' });
    return;
  }
  pluginsFolderPanel.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'plugin-row-note';
  head.textContent = `Plugins folder on the Clodex host: ${r.dir}`;
  pluginsFolderPanel.appendChild(head);
  const body = document.createElement('div');
  body.className = 'plugin-row-note';
  if (r.entries === null) {
    body.classList.add('warn');
    body.textContent = `Could not read it: ${r.error || 'unknown error'}`;
  } else if (!r.entries.length) {
    body.textContent = 'Empty — drop a plugin directory here on the host, then restart Clodex.';
  } else {
    body.textContent = r.entries.map((e) => (e.isDir ? `${e.name}/` : e.name)).join('   ');
  }
  pluginsFolderPanel.appendChild(body);
  pluginsFolderPanel.classList.remove('hidden');
}

const pluginsRegisterBtn = document.getElementById('btn-plugins-register');
if (window.__CLODEX_WEB__) pluginsRegisterBtn.classList.add('hidden');
if (window.__CLODEX_WEB__) ['btn-plugins-library', 'btn-plugins-source', 'btn-plugins-rescan'].forEach((id) => document.getElementById(id).classList.add('hidden'));
pluginsRegisterBtn.addEventListener('click', async () => {
  showPluginsRegisterNote('');
  let dir = null;
  try { dir = await window.api.selectDirectory(); } catch {}
  if (!dir) return;
  pluginsRegisterBtn.disabled = true;
  try {
    let v = null;
    try { v = await window.api.pluginInvoke('_host', 'plugins.validateCandidate', [dir]); } catch {}
    if (!v || !v.ok) {
      showPluginsRegisterNote(`${dir} is not a plugin Clodex can load: ${(v && v.error) || 'unknown error'}`, 'warn');
      return;
    }
    let r = null;
    try { r = await window.api.pluginInvoke('_host', 'plugins.register', [dir]); } catch {}
    if (!r || !r.ok) {
      showPluginsRegisterNote(`Could not register ${v.name || v.id}: ${(r && r.error) || 'unknown error'}`, 'warn');
      return;
    }
    let scan = null;
    try { scan = await window.api.pluginInvoke('_host', 'plugins.rescan'); } catch {}
    const failed = (scan && scan.ok && scan.failed || []).find((f) => f.id === r.id);
    if (failed) {
      showPluginsRegisterNote(`Registered ${v.name || v.id} from ${r.target}, but it did not start: ${failed.error || 'unknown error'}`, 'warn');
    } else {
      showPluginsRegisterNote(`Registered ${v.name || v.id} from ${r.target}.`);
    }
    await renderPluginsDialog();
  } finally {
    pluginsRegisterBtn.disabled = false;
  }
});

const pluginsLibrarySection = document.getElementById('plugins-library');
const pluginsLibraryList = document.getElementById('plugins-library-list');
const pluginsLibraryBtn = document.getElementById('btn-plugins-library');
const pluginsLibraryCancelBtn = document.getElementById('btn-plugins-library-cancel');
const pluginsLibraryRepoLink = document.getElementById('plugins-library-repo-link');
let pluginsLibraryCatalog = null;

function closePluginsLibrarySection() {
  pluginsLibraryCatalog = null;
  if (pluginsLibraryList) pluginsLibraryList.innerHTML = '';
  if (pluginsLibrarySection) pluginsLibrarySection.classList.add('hidden');
}

function paintPluginsLibrary() {
  if (!pluginsLibraryList) return;
  pluginsLibraryList.innerHTML = '';
  const cat = pluginsLibraryCatalog;
  if (!cat) return;
  if (!cat.plugins.length) {
    const empty = document.createElement('div');
    empty.className = 'plugin-row-note';
    empty.textContent = `github.com/${cat.repo} holds no plugins at ${shortCommit(cat.commit) || 'this commit'}.`;
    pluginsLibraryList.appendChild(empty);
    return;
  }
  for (const p of cat.plugins) {
    const row = document.createElement('div');
    row.className = 'plugin-row';
    const body = document.createElement('div');
    body.className = 'plugin-row-body';
    const lines = libraryRowLines(p);
    const nameEl = document.createElement('div');
    nameEl.className = 'plugin-row-name';
    nameEl.textContent = lines[0];
    body.appendChild(nameEl);
    for (const line of lines.slice(1)) {
      const d = document.createElement('div');
      d.className = 'plugin-row-note';
      d.textContent = line;
      d.title = line;
      body.appendChild(d);
    }
    if (p.installed === 'fetched') {
      const s = document.createElement('div');
      s.className = 'plugin-row-note plugin-row-src';
      s.textContent = `Installed from github.com/${p.installedRepo} at ${shortCommit(p.installedCommit) || 'an unknown commit'}`;
      s.title = s.textContent;
      body.appendChild(s);
    }
    row.appendChild(body);
    const rowActions = document.createElement('div');
    rowActions.className = 'plugin-row-actions';
    row.appendChild(rowActions);
    const verdict = libraryRowAction(p, { repo: cat.repo });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary';
    btn.textContent = verdict.label;
    btn.disabled = !verdict.enabled;
    btn.title = verdict.reason || (verdict.action === 'update'
      ? `Check github.com/${p.installedRepo || cat.repo} for a newer ${p.name || p.id}`
      : `Fetch ${p.id} from github.com/${cat.repo} — it lands turned off`);
    btn.addEventListener('click', () => {
      if (verdict.action === 'update') {
        openPluginsSourceUpdate({
          id: p.id,
          name: p.name,
          version: p.installedVersion,
          source: {
            repo: p.installedRepo,
            ref: p.installedRef,
            subpath: p.installedSubpath,
            commit: p.installedCommit,
          },
        });
        return;
      }
      installFromLibrary(p, btn);
    });
    rowActions.appendChild(btn);
    pluginsLibraryList.appendChild(row);
  }
}

async function installFromLibrary(p, btn) {
  const cat = pluginsLibraryCatalog;
  if (!cat) return;
  const spec = librarySpec(cat.repo, p.subpath);
  showPluginsRegisterNote('');
  btn.disabled = true;
  let r = null;
  try { r = await window.api.pluginInvoke('_host', 'plugins.installFromSource', [spec]); } catch {}
  if (!r || !r.ok) {
    btn.disabled = false;
    showPluginsRegisterNote(`Could not install ${p.name || p.id}: ${(r && r.error) || 'unknown error'}`, 'warn');
    return;
  }
  showPluginsRegisterNote(`Installed ${p.name || p.id} at ${shortCommit(r.commit)} — it is off until you turn it on from its row above.`);
  await renderPluginsDialog();
  if (!pluginsLibrarySection || pluginsLibrarySection.classList.contains('hidden')) return;
  if (pluginsLibraryCatalog !== cat) return;
  Object.assign(p, {
    installed: 'fetched',
    installedRepo: cat.repo,
    installedCommit: r.commit,
    installedSubpath: p.subpath,
    upToDate: true,
  });
  paintPluginsLibrary();
}

async function loadPluginsLibrary() {
  if (!pluginsLibraryList) return;
  pluginsLibraryList.innerHTML = '';
  const loading = document.createElement('div');
  loading.className = 'plugin-row-note';
  loading.textContent = 'Reading the library…';
  pluginsLibraryList.appendChild(loading);
  let r = null;
  try { r = await window.api.pluginInvoke('_host', 'plugins.libraryCatalog', []); } catch {}
  if (!r || !r.ok) {
    closePluginsLibrarySection();
    showPluginsRegisterNote(`Could not read the Clodex library: ${(r && r.error) || 'unknown error'}`, 'warn');
    return;
  }
  pluginsLibraryCatalog = r;
  paintPluginsLibrary();
}

if (pluginsLibraryBtn) {
  pluginsLibraryBtn.addEventListener('click', async () => {
    showPluginsRegisterNote('');
    closePluginsSourceSection();
    closePluginsLibrarySection();
    pluginsLibrarySection.classList.remove('hidden');
    await loadPluginsLibrary();
  });
}
if (pluginsLibraryCancelBtn) {
  pluginsLibraryCancelBtn.addEventListener('click', () => closePluginsLibrarySection());
}
if (pluginsLibraryRepoLink) {
  pluginsLibraryRepoLink.addEventListener('click', (e) => {
    e.preventDefault();
    window.api.openExternal(pluginsLibraryRepoLink.dataset.url);
  });
  pluginsLibraryRepoLink.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pluginsLibraryRepoLink.click(); }
  });
}

const pluginsSourceSection = document.getElementById('plugins-source');
const pluginsSourceLabel = document.getElementById('plugins-source-label');
const pluginsSourceSpec = document.getElementById('plugins-source-spec');
const pluginsSourcePreview = document.getElementById('plugins-source-preview');
const pluginsSourceWarning = document.getElementById('plugins-source-warning');
const pluginsSourceBtn = document.getElementById('btn-plugins-source');
const pluginsSourceResolveBtn = document.getElementById('btn-plugins-source-resolve');
const pluginsSourceInstallBtn = document.getElementById('btn-plugins-source-install');
const pluginsSourceCancelBtn = document.getElementById('btn-plugins-source-cancel');
let pluginsSourceResolved = null;
let pluginsSourceMode = 'install';
let pluginsSourceTarget = null;

function paintPluginsSourceNote(el, text, extraClass) {
  if (!el) return;
  el.className = extraClass ? `plugin-row-note ${extraClass}` : 'plugin-row-note';
  el.textContent = text || '';
  el.classList.toggle('hidden', !text);
}

function paintPluginsSourceInstall() {
  const st = installState({
    resolved: pluginsSourceResolved, fieldValue: pluginsSourceSpec.value, mode: pluginsSourceMode,
  });
  pluginsSourceInstallBtn.disabled = !st.enabled;
  pluginsSourceInstallBtn.title = st.reason;
  return st;
}

function resetPluginsSourceResolve() {
  pluginsSourceResolved = null;
  paintPluginsSourceNote(pluginsSourcePreview, '');
  paintPluginsSourceNote(pluginsSourceWarning, '', 'warn');
  paintPluginsSourceInstall();
}

function closePluginsSourceSection() {
  pluginsSourceSpec.value = '';
  pluginsSourceMode = 'install';
  pluginsSourceTarget = null;
  pluginsSourceInstallBtn.textContent = 'Install';
  pluginsSourceLabel.classList.remove('hidden');
  pluginsSourceSpec.classList.remove('hidden');
  pluginsSourceResolveBtn.classList.remove('hidden');
  pluginsSourceCancelBtn.disabled = false;
  resetPluginsSourceResolve();
  pluginsSourceSection.classList.add('hidden');
}

pluginsSourceBtn.addEventListener('click', () => {
  showPluginsRegisterNote('');
  closePluginsLibrarySection();
  closePluginsSourceSection();
  pluginsSourceSection.classList.remove('hidden');
  pluginsSourceSpec.focus();
});
pluginsSourceCancelBtn.addEventListener('click', () => closePluginsSourceSection());
pluginsSourceSpec.addEventListener('input', () => paintPluginsSourceInstall());

pluginsSourceResolveBtn.addEventListener('click', async () => {
  const spec = pluginsSourceSpec.value.trim();
  showPluginsRegisterNote('');
  resetPluginsSourceResolve();
  if (!spec) {
    showPluginsRegisterNote('Give a repo first — owner/repo, owner/repo@ref, or a github.com URL.', 'warn');
    return;
  }
  pluginsSourceResolveBtn.disabled = true;
  pluginsSourceInstallBtn.disabled = true;
  pluginsSourceCancelBtn.disabled = true;
  try {
    let r = null;
    try { r = await window.api.pluginInvoke('_host', 'plugins.resolveSource', [spec]); } catch {}
    if (!r || !r.ok) {
      showPluginsRegisterNote(`Could not resolve ${spec}: ${(r && r.error) || 'unknown error'}`, 'warn');
      return;
    }
    pluginsSourceResolved = { ...r, spec };
    paintPluginsSourceNote(pluginsSourcePreview, previewLines(pluginsSourceResolved).join('\n'));
    paintPluginsSourceNote(pluginsSourceWarning, warningText(pluginsSourceResolved, { remote: !!window.__CLODEX_WEB__ }), 'warn');
  } finally {
    pluginsSourceResolveBtn.disabled = false;
    pluginsSourceCancelBtn.disabled = false;
    paintPluginsSourceInstall();
  }
});

pluginsSourceInstallBtn.addEventListener('click', async () => {
  if (!paintPluginsSourceInstall().enabled) return;
  const resolved = pluginsSourceResolved;
  const updating = pluginsSourceMode === 'update';
  const name = (resolved.manifest && resolved.manifest.name) || resolved.id || pluginsSourceTarget;
  showPluginsRegisterNote('');
  pluginsSourceResolveBtn.disabled = true;
  pluginsSourceInstallBtn.disabled = true;
  pluginsSourceCancelBtn.disabled = true;
  try {
    let r = null;
    if (updating) {
      try { r = await window.api.pluginInvoke('_host', 'plugins.applyUpdate', [pluginsSourceTarget, resolved.commit]); } catch {}
    } else {
      try { r = await window.api.pluginInvoke('_host', 'plugins.installFromSource', [resolved.spec, resolved.commit]); } catch {}
    }
    if (!r || !r.ok) {
      const what = updating ? `update ${name}` : `install ${sourceLabel(resolved)}`;
      showPluginsRegisterNote(`Could not ${what}: ${(r && r.error) || 'unknown error'}`, 'warn');
      return;
    }
    if (updating) {
      closePluginsSourceSection();
      const rows = await renderPluginsDialog();
      const redrawn = rows.find((x) => x.id === r.id);
      const restart = redrawn && redrawn.restartRequired ? ' — restart Clodex to run the new code' : '';
      showPluginsRegisterNote(`Updated ${name} to ${shortCommit(r.commit)}${restart}.${r.kept ? ` Your edited copy was kept at ${r.kept}.` : ''}`);
      return;
    }
    closePluginsSourceSection();
    showPluginsRegisterNote(`Installed ${name} at ${shortCommit(r.commit)} — it is off until you turn it on from its row above.`);
    await renderPluginsDialog();
  } finally {
    pluginsSourceResolveBtn.disabled = false;
    pluginsSourceCancelBtn.disabled = false;
    paintPluginsSourceInstall();
  }
});

async function openPluginsSourceUpdate(p) {
  showPluginsRegisterNote('');
  closePluginsLibrarySection();
  closePluginsSourceSection();
  const name = p.name || p.id;
  const target = p.id;
  pluginsSourceMode = 'update';
  pluginsSourceTarget = p.id;
  pluginsSourceInstallBtn.textContent = 'Update';
  pluginsSourceLabel.classList.add('hidden');
  pluginsSourceSpec.classList.add('hidden');
  pluginsSourceResolveBtn.classList.add('hidden');
  pluginsSourceSection.classList.remove('hidden');
  paintPluginsSourceNote(pluginsSourcePreview, `Checking github.com/${p.source.repo} for a newer ${name}…`);
  pluginsSourceInstallBtn.disabled = true;
  pluginsSourceCancelBtn.disabled = true;
  let r = null;
  try { r = await window.api.pluginInvoke('_host', 'plugins.resolveUpdate', [p.id]); } catch {}
  if (pluginsSourceMode !== 'update' || pluginsSourceTarget !== target) return;
  pluginsSourceCancelBtn.disabled = false;
  if (!r || !r.ok) {
    closePluginsSourceSection();
    showPluginsRegisterNote(`Could not check ${name} for an update: ${(r && r.error) || 'unknown error'}`, 'warn');
    return;
  }
  if (!r.changed) {
    closePluginsSourceSection();
    showPluginsRegisterNote(`${name} is up to date at ${shortCommit(r.commit)}.`);
    return;
  }
  pluginsSourceResolved = {
    ...r, repo: p.source.repo, ref: p.source.ref, subpath: p.source.subpath, previousVersion: p.version,
  };
  paintPluginsSourceNote(pluginsSourcePreview, updatePreviewLines(pluginsSourceResolved).join('\n'));
  paintPluginsSourceNote(pluginsSourceWarning, warningText(pluginsSourceResolved, { remote: !!window.__CLODEX_WEB__ }), 'warn');
  paintPluginsSourceInstall();
}

document.getElementById('btn-plugins-reveal').addEventListener('click', async () => {
  if (window.__CLODEX_WEB__) { await showPluginsFolderListing(); return; }
  let r = null;
  try { r = await window.api.pluginInvoke('_host', 'plugins.userRoot'); } catch {}
  if (!r || !r.ok || !r.dir) {
    showToast(`Could not locate the plugins folder: ${(r && r.error) || 'unknown error'}`, { kind: 'error' });
    return;
  }
  try { await window.api.fileReveal(r.dir); } catch {}
});

if (window.__CLODEX_WEB__) {
  const revealBtn = document.getElementById('btn-plugins-reveal');
  if (revealBtn) {
    revealBtn.textContent = 'Show Plugins Folder';
    revealBtn.title = "Show the plugins folder on the machine running Clodex, and what is in it — a browser cannot open the host's file manager";
  }
}

document.getElementById('btn-plugins-rescan').addEventListener('click', async () => {
  const btn = document.getElementById('btn-plugins-rescan');
  btn.disabled = true;
  let r = null;
  try { r = await window.api.pluginInvoke('_host', 'plugins.rescan'); } catch {}
  btn.disabled = false;
  if (!r || !r.ok) {
    showToast(`Re-scan failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error' });
    return;
  }
  const bits = [];
  if (r.added.length) bits.push(`${r.added.length} added`);
  if (r.removed.length) bits.push(`${r.removed.length} removed`);
  if (r.changed.length) bits.push(`${r.changed.length} changed (restart required)`);
  if (r.failed.length) bits.push(`${r.failed.length} failed`);
  showToast(bits.length ? `Re-scan: ${bits.join(', ')}.` : 'Re-scan: no changes.', {
    kind: r.failed.length ? 'error' : 'peer-ui',
  });
  await renderPluginsDialog();
});

document.getElementById('btn-plugins-close').addEventListener('click', closePluginsDialog);
pluginsOverlay.addEventListener('mousedown', (e) => { if (e.target === pluginsOverlay) closePluginsDialog(); });
window.api.onRequestOpenPluginsDialog(() => openPluginsDialog());

const sandboxOverlay = document.getElementById('sandbox-overlay');
const sbDockerRow = document.getElementById('sandbox-docker');
const sbStatusRow = document.getElementById('sandbox-status');
const sbWorkdir = document.getElementById('sandbox-workdir');
const sbRef = document.getElementById('sandbox-ref');
const sbAutoStart = document.getElementById('sandbox-autostart');
const sbPortsField = document.getElementById('sandbox-ports-field');
const sbWebPort = document.getElementById('sandbox-web-port');
const sbWirescopePort = document.getElementById('sandbox-wirescope-port');
const sbWirePort = document.getElementById('sandbox-wire-port');
const sbToggleBtn = document.getElementById('btn-sandbox-toggle');
const sbRebuildBtn = document.getElementById('btn-sandbox-rebuild');
const sbOpenRow = document.getElementById('sandbox-open-row');
const sbOpenLink = document.getElementById('sandbox-open-link');
const sbPortsLine = document.getElementById('sandbox-ports-line');
const sbToken = document.getElementById('sandbox-token');
const sbTokenSave = document.getElementById('sandbox-token-save');
const sbTokenClear = document.getElementById('sandbox-token-clear');
const sbMountsList = document.getElementById('sandbox-mounts-list');
const sbMountsAdd = document.getElementById('sandbox-mounts-add');
const sbMountsRestart = document.getElementById('sandbox-mounts-restart');
const sbAppPortsList = document.getElementById('sandbox-app-ports-list');
const sbAppPortsAdd = document.getElementById('sandbox-app-ports-add');
const sbAppPortsSave = document.getElementById('sandbox-app-ports-save');
const sbBoxList = document.getElementById('sandbox-box-list');
const sbBoxNewId = document.getElementById('sandbox-box-new-id');
const sbBoxCreate = document.getElementById('sandbox-box-create');
const sbBoxNew = document.getElementById('sandbox-box-new');   // the create-box row (dimmed while gated)
const sbDetail = document.getElementById('sandbox-detail');
const sbDetailLabel = document.getElementById('sandbox-detail-label');
const sbDeleteBtn = document.getElementById('btn-sandbox-delete');
const sbLimitCpus = document.getElementById('sandbox-limit-cpus');
const sbLimitMemory = document.getElementById('sandbox-limit-memory');
const sbLimitPids = document.getElementById('sandbox-limit-pids');
const sbLimitShm = document.getElementById('sandbox-limit-shm');
const sbLimitCpusHint = document.getElementById('sandbox-limit-cpus-hint');
const sbLimitMemoryHint = document.getElementById('sandbox-limit-memory-hint');
const sbLimitsSave = document.getElementById('sandbox-limits-save');
const sbLimitsLine = document.getElementById('sandbox-limits-line');
const sbPlatform = document.getElementById('sandbox-platform');
const sbRelay = document.getElementById('sandbox-relay');
const sbBootPackages = document.getElementById('sandbox-bootstrap-packages');
const sbBootSetup = document.getElementById('sandbox-bootstrap-setup');
const sbBootStart = document.getElementById('sandbox-bootstrap-start');
const sbBootSave = document.getElementById('sandbox-bootstrap-save');
const sbBootLine = document.getElementById('sandbox-bootstrap-line');
const sbBootHistoryRows = document.getElementById('sandbox-bootstrap-history-rows');
const sbBootLogBtn = document.getElementById('sandbox-bootstrap-log');
const sbBootLogText = document.getElementById('sandbox-bootstrap-log-text');
const sbNoHooksBtn = document.getElementById('sandbox-nohooks');
let sbPollTimer = null;
let sbRunning = false;
let sbBusy = false;
// Init PESSIMISTIC (running:false) so the markup opens disabled: the docker probe can take
// seconds when the daemon is down, and an optimistic default would flash an enabled Start/
// Rebuild. The probe's catch{} falls back here, never to a stale good gate.
const SB_GATE_UNKNOWN = { running: false, notice: { kind: 'idle', text: 'Checking Docker…' }, reason: 'Checking Docker…' };
let sbGate = SB_GATE_UNKNOWN;
let sbForeign = null;
let sbEffectivePorts = null;
let sbAskedPorts = null;
let sbCurrentBox = 'sandbox';
let sbAdvancedApplied = { limits: null, platform: null, bootstrap: null, relay: null };
let sbBoxes = [];
let sbMounts = [];
let sbMountsDirty = false;
let sbAppPorts = [];
let sbAppPortRecord = [];
let sbAppPortChips = [];

function renderSandboxNotice(row, notice) {
  row.innerHTML = '';
  const dot = document.createElement('span');
  dot.className = `sandbox-dot ${notice.kind}`;
  row.appendChild(dot);
  row.appendChild(document.createTextNode(notice.text));
}

function effectiveWebPort() {
  return (sbEffectivePorts && sbEffectivePorts.web) || 7810;
}

function applySandboxRunning(running, ports = null) {
  sbRunning = running;
  sbEffectivePorts = running ? (ports || null) : null;
  sbToggleBtn.textContent = running ? 'Stop' : 'Start';
  const portsLine = sandboxPortsLineText(sbEffectivePorts, sbAskedPorts);
  const portsHint = running ? 'Ports apply on the next Start — stop the sandbox to change them.' : '';
  for (const el of [sbWebPort, sbWirescopePort, sbWirePort]) { el.disabled = running; el.title = portsHint; }
  sbPortsField.title = portsHint;
  if (running && portsLine) {
    sbPortsLine.textContent = portsLine;
    sbPortsLine.classList.remove('hidden');
  } else {
    sbPortsLine.classList.add('hidden');
  }
  if (running) {
    sbOpenLink.title = sandboxOpenUrl(effectiveWebPort());
    sbOpenRow.classList.toggle('hidden', Boolean(window.__CLODEX_WEB__));
  } else {
    sbOpenRow.classList.add('hidden');
  }
}

function applyActionGate() {
  const t = sandboxGateTreatment(sbGate, sbRunning);
  const foreign = sbForeign ? sbForeign.text : '';
  sbToggleBtn.disabled = sbBusy || t.startDisabled || !!foreign;
  sbRebuildBtn.disabled = sbBusy || t.rebuildDisabled || !!foreign;
  sbNoHooksBtn.disabled = sbBusy || t.rebuildDisabled || !!foreign;
  sbBoxCreate.disabled = t.boxCreateDisabled;
  sbToggleBtn.title = foreign || (t.startDisabled ? (t.reason || '') : '');
  sbRebuildBtn.title = foreign || (t.rebuildDisabled ? (t.reason || '') : '');
  sbBoxCreate.title = t.boxCreateDisabled ? (t.reason || '') : '';
  sbToggleBtn.classList.toggle('sandbox-gated', t.dimStart);
  sbRebuildBtn.classList.toggle('sandbox-gated', t.dimRebuild);
  if (sbBoxNew) sbBoxNew.classList.toggle('sandbox-gated', t.dimBoxCreate);
  sbDockerRow.classList.toggle('sandbox-docker-banner', t.banner);
}

async function refreshSandboxStatus() {
  try {
    const [detect, status] = await Promise.all([
      window.api.sandboxDetect(sbCurrentBox),
      window.api.sandboxStatus(sbCurrentBox, { live: true }),
    ]);
    sbGate = sandboxActionGate(detect);
    renderSandboxNotice(sbDockerRow, sbGate.notice);
    const sn = sandboxStatusNotice(status && status.state);
    sbForeign = sandboxForeignNotice(status);
    const refLine = sandboxRefLineText(status);
    renderSandboxNotice(sbStatusRow, sbForeign || (refLine ? { ...sn, text: `${sn.text} ${refLine}` } : sn));
    // Update sbRunning BEFORE applyActionGate — the gate's Start-vs-Stop decision
    // reads sbRunning, and applying the gate on a stale value would mis-gate the
    // toggle right after a state flip (defect #1).
    if (!sbBusy) applySandboxRunning(sn.running, status && status.ports);
    sbLimitsLine.textContent = sandboxLimitsLineText(status);
    sbBootLine.textContent = sandboxBootstrapLineText(status);
    applyActionGate();
    sbMountsRestart.classList.toggle('hidden', !(sbMountsDirty && sbRunning));
    refreshAppPortRecord();
    const selRow = sbBoxList.querySelector('.sandbox-box-row.selected');
    if (selRow) {
      const dot = selRow.querySelector('.sandbox-dot');
      if (dot) dot.className = `sandbox-dot ${sn.kind}`;
      const tog = selRow.querySelector('.sandbox-box-toggle');
      if (tog && !sbBusy) {
        tog.textContent = sn.running ? 'Stop' : 'Start';
        const rowGated = boxRowStartGated(sbGate.running, sn.running) || !!sbForeign;
        tog.disabled = rowGated;
        tog.classList.toggle('sandbox-gated', rowGated);
        tog.title = rowGated ? ((sbForeign && sbForeign.text) || sbGate.reason || '') : '';
      }
    }
  } catch {
    sbGate = SB_GATE_UNKNOWN;
    sbForeign = null;
    applyActionGate();
  }
}

function applyTokenState(hasToken) {
  sbToken.value = '';
  sbToken.placeholder = hasToken
    ? '•••••••• configured — paste a new token to replace'
    : 'Run `claude setup-token`, then paste the token here';
}

function renderMounts() {
  sbMountsList.innerHTML = '';
  for (let i = 0; i < sbMounts.length; i++) {
    const m = sbMounts[i];
    const row = document.createElement('div');
    row.className = 'sandbox-mount-row';
    const pathEl = document.createElement('span');
    pathEl.className = 'sandbox-mount-path';
    pathEl.textContent = m.host;
    pathEl.title = m.host;
    const roBtn = document.createElement('button');
    roBtn.type = 'button';
    roBtn.className = 'secondary sandbox-mount-mode';
    roBtn.textContent = m.ro ? 'read-only' : 'read-write';
    roBtn.title = 'Toggle whether agents can write to this folder';
    roBtn.addEventListener('click', () => persistMounts(sbMounts.map((x, j) => j === i ? { ...x, ro: !x.ro } : x)));
    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'secondary sandbox-mount-remove';
    rmBtn.textContent = 'Remove';
    rmBtn.addEventListener('click', () => persistMounts(sbMounts.filter((_x, j) => j !== i)));
    row.append(pathEl, roBtn, rmBtn);
    sbMountsList.appendChild(row);
  }
  sbMountsRestart.classList.toggle('hidden', !(sbMountsDirty && sbRunning));
}

async function persistMounts(next) {
  const r = await window.api.sandboxSetConfig({ mounts: next }, sbCurrentBox);
  if (r && r.ok === false) {
    showToast(`Mount rejected: ${r.error || 'invalid folder'}`, { kind: 'error', duration: 9000 });
    renderMounts();   // repaint the unchanged list (e.g. reset a half-toggled control)
    return;
  }
  sbMounts = (r && r.mounts) ? r.mounts.map((m) => ({ host: m.host, ro: !!m.ro })) : next;
  if (sbRunning) sbMountsDirty = true;
  renderMounts();
}

const SB_APP_PORT_WIDE_WARNING = 'publishes on every interface of this machine, including VPNs';

function appPortNumberInput(value, placeholder, onInput) {
  const el = document.createElement('input');
  el.type = 'number';
  el.min = '1';
  el.max = '65535';
  el.placeholder = placeholder;
  el.value = value == null ? '' : String(value);
  el.addEventListener('input', () => onInput(el.value.trim() === '' ? null : Number(el.value)));
  return el;
}

function appPortRecordFor(p) {
  return sbAppPortRecord.find((r) => r && r.container === p.container && r.host === (p.host == null ? p.container : p.host)
    && r.proto === (p.proto || 'tcp') && !!r.allInterfaces === !!p.allInterfaces) || null;
}

function updateAppPortChips() {
  sbAppPortChips.forEach((cell, i) => {
    const p = sbAppPorts[i];
    cell.innerHTML = '';
    const rec = p ? appPortRecordFor(p) : null;
    const chip = document.createElement('span');
    chip.className = 'sandbox-app-port-chip';
    if (!rec) chip.textContent = 'pending';
    else if (rec.applied) chip.textContent = 'published';
    else { chip.textContent = `failed: ${rec.error || 'not applied'}`; chip.classList.add('failed'); }
    cell.appendChild(chip);
    if (!rec || !rec.applied) return;
    if ((rec.proto === 'http' || rec.proto === 'https') && rec.url) {
      const a = document.createElement('a');
      a.className = 'sandbox-app-port-link';
      a.textContent = rec.url;
      a.addEventListener('click', (e) => { e.preventDefault(); window.api.openExternal(rec.url); });
      cell.appendChild(a);
      return;
    }
    const target = rec.url || `localhost:${rec.host}`;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'secondary';
    copy.textContent = `Copy ${target}`;
    copy.title = rec.url ? 'Copy host:port' : 'Docker is not local: this port is published on the Docker host, not on localhost';
    const say = (message) => {
      copy.textContent = message;
      setTimeout(() => { copy.textContent = `Copy ${target}`; }, 1500);
    };
    copy.addEventListener('click', () => { copyText(target).then(() => say('Copied'), () => say('Could not copy')); });
    cell.appendChild(copy);
  });
}

function renderAppPorts() {
  sbAppPortsList.innerHTML = '';
  sbAppPortChips = [];
  sbAppPorts.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'sandbox-app-port-row';
    const pairEdited = () => {
      if (!p.allInterfaces) return;
      p.allInterfaces = false;
      wideBox.checked = false;
      warn.classList.add('hidden');
    };
    const container = appPortNumberInput(p.container, 'box port', (v) => { p.container = v; pairEdited(); });
    const host = appPortNumberInput(p.host, 'host port', (v) => { p.host = v; pairEdited(); });
    const proto = document.createElement('select');
    for (const v of ['tcp', 'http', 'https']) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = v;
      proto.appendChild(o);
    }
    proto.value = p.proto || 'tcp';
    proto.addEventListener('change', () => { p.proto = proto.value; });
    const label = document.createElement('input');
    label.type = 'text';
    label.className = 'sandbox-app-port-label';
    label.maxLength = 32;
    label.placeholder = 'label';
    label.value = p.label || '';
    label.addEventListener('input', () => { p.label = label.value; });
    const wide = document.createElement('label');
    wide.className = 'sandbox-app-port-wide';
    const wideBox = document.createElement('input');
    wideBox.type = 'checkbox';
    wideBox.checked = !!p.allInterfaces;
    wide.title = SB_APP_PORT_WIDE_WARNING;
    wide.append(wideBox, document.createTextNode('all IPv4 interfaces'));
    const warn = document.createElement('span');
    warn.className = `hint-text sandbox-app-port-warn${p.allInterfaces ? '' : ' hidden'}`;
    warn.textContent = SB_APP_PORT_WIDE_WARNING;
    wideBox.addEventListener('change', () => { p.allInterfaces = wideBox.checked; warn.classList.toggle('hidden', !wideBox.checked); });
    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'secondary';
    rmBtn.textContent = 'Remove';
    rmBtn.addEventListener('click', () => { sbAppPorts.splice(i, 1); renderAppPorts(); });
    const state = document.createElement('span');
    sbAppPortChips.push(state);
    row.append(container, host, proto, label, wide, rmBtn, state, warn);
    sbAppPortsList.appendChild(row);
  });
  updateAppPortChips();
}

async function refreshAppPortRecord() {
  const box = sbCurrentBox;
  let record = [];
  try {
    const r = await window.api.sandboxPorts(box);
    record = (r && Array.isArray(r.applied)) ? r.applied : [];
  } catch { record = []; }
  if (box !== sbCurrentBox) return;
  sbAppPortRecord = record;
  updateAppPortChips();
}

function loadAppPorts(cfg) {
  sbAppPorts = Array.isArray(cfg.ports) ? cfg.ports.map((p) => ({ ...p })) : [];
  renderAppPorts();
  refreshAppPortRecord();
}

sbAppPortsAdd.addEventListener('click', () => {
  sbAppPorts.push({ container: null, host: null, proto: 'tcp', label: '', allInterfaces: false });
  renderAppPorts();
});

sbAppPortsSave.addEventListener('click', async () => {
  const box = sbCurrentBox;
  sbAppPortsSave.disabled = true;
  let r;
  try {
    r = await window.api.sandboxSetConfig({ ports: sbAppPorts.map((p) => ({ ...p })) }, box);
  } finally {
    sbAppPortsSave.disabled = false;
  }
  if (box !== sbCurrentBox) return;
  if (r && r.ok === false) {
    showToast(`Ports rejected: ${r.error || 'invalid port'}`, { kind: 'error', duration: 9000 });
    return;
  }
  if (r && r.portsError) showToast(`Ports saved but not applied: ${r.portsError}`, { kind: 'error', duration: 9000 });
  loadAppPorts(r || {});
});

sbMountsAdd.addEventListener('click', async () => {
  const dir = await window.api.selectDirectory();
  if (!dir) return;
  await persistMounts([...sbMounts, { host: dir, ro: false }]);
});

async function renderBoxList() {
  const boxes = sbBoxes;
  const [detect, notices] = await Promise.all([
    window.api.sandboxDetect(sbCurrentBox).catch(() => null),
    Promise.all(boxes.map((b) =>
      window.api.sandboxStatus(b.id)
        .then((s) => ({ ...sandboxStatusNotice(s && s.state), foreign: sandboxForeignNotice(s) }))
        .catch(() => ({ ...sandboxStatusNotice(), foreign: null })))),
  ]);
  sbGate = sandboxActionGate(detect);
  applyActionGate();
  sbBoxList.innerHTML = '';
  if (boxes.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint-text sandbox-box-empty';
    empty.textContent = 'No sandboxes yet — create one below.';
    sbBoxList.appendChild(empty);
    return;
  }
  boxes.forEach((b, i) => {
    const sn = notices[i];
    const row = document.createElement('div');
    row.className = 'sandbox-box-row' + (b.id === sbCurrentBox ? ' selected' : '');
    const dot = document.createElement('span');
    dot.className = `sandbox-dot ${sn.kind}`;
    const label = document.createElement('span');
    label.className = 'sandbox-box-label';
    label.textContent = b.label;
    label.title = b.id;
    const tog = document.createElement('button');
    tog.type = 'button';
    tog.className = 'secondary sandbox-box-toggle';
    tog.textContent = sn.running ? 'Stop' : 'Start';
    const rowStartGated = boxRowStartGated(sbGate.running, sn.running) || !!sn.foreign;
    tog.disabled = rowStartGated;
    tog.classList.toggle('sandbox-gated', rowStartGated);
    if (rowStartGated) tog.title = (sn.foreign && sn.foreign.text) || sbGate.reason || '';
    tog.addEventListener('click', (e) => { e.stopPropagation(); toggleBox(b.id); });
    row.append(dot, label, tog);
    row.addEventListener('click', () => selectBox(b.id));
    sbBoxList.appendChild(row);
  });
}

async function loadBoxDetail() {
  sbAdvancedApplied = { limits: null, platform: null, bootstrap: null, relay: null };
  // Switching boxes: drop the previous box's effective ports so its link/hint can't
  // apply here — the next status poll (refreshSandboxStatus) repopulates them.
  sbEffectivePorts = null;
  sbAskedPorts = null;
  const cfg = await window.api.sandboxGetConfig(sbCurrentBox);
  const box = sbBoxes.find((b) => b.id === sbCurrentBox);
  sbDetailLabel.textContent = (box && box.label) || sbCurrentBox;
  sbWorkdir.value = cfg.workDir || '';
  sbRef.value = cfg.ref || '';
  applyAskedPorts(cfg);
  sbAutoStart.checked = !!cfg.autoStart;
  sbMounts = Array.isArray(cfg.mounts) ? cfg.mounts.map((m) => ({ host: m.host, ro: !!m.ro })) : [];
  sbMountsDirty = false;
  renderMounts();
  loadAppPorts(cfg);
  applyTokenState(!!cfg.hasToken);
  applyLimitsConfig(cfg);
  sbRelay.checked = cfg.relay === true;
  sbAdvancedApplied.relay = cfg.relay === true;
  sbLimitsLine.textContent = sandboxLimitsLineText(null);
  applyBootstrapConfig(cfg);
  sbBootLine.textContent = sandboxBootstrapLineText(null);
  sbBootLogText.textContent = '';
  sbBootLogText.classList.add('hidden');
  refreshSandboxFigures();
}

function applyBootstrapConfig(cfg) {
  const b = cfg.bootstrap || {};
  sbAdvancedApplied.bootstrap = b;
  sbBootPackages.value = Array.isArray(b.packages) ? b.packages.join(' ') : '';
  sbBootSetup.value = b.setup || '';
  sbBootStart.value = b.start || '';
  sbBootHistoryRows.replaceChildren(...sandboxBootstrapHistoryRows(cfg).map((row) => {
    const div = document.createElement('div');
    div.textContent = row;
    return div;
  }));
  refreshAdvancedMarkers();
}

function applyLimitsConfig(cfg) {
  const l = cfg.limits || {};
  sbLimitCpus.value = l.cpus != null ? String(l.cpus) : '';
  sbLimitMemory.value = l.memory || '';
  sbLimitPids.value = l.pids != null ? String(l.pids) : '';
  sbLimitShm.value = l.shmSize || '';
  sbPlatform.value = cfg.platform || '';
  sbAdvancedApplied.limits = l;
  sbAdvancedApplied.platform = cfg.platform || null;
  refreshAdvancedMarkers();
}

function limitsPatch() {
  return { limits: {
    cpus: sbLimitCpus.value.trim() || null,
    memory: sbLimitMemory.value.trim() || null,
    pids: sbLimitPids.value.trim() || null,
    shmSize: sbLimitShm.value.trim() || null,
  } };
}

function bootstrapPatch() {
  return { bootstrap: {
    packages: sbBootPackages.value.trim().split(/\s+/).filter(Boolean),
    setup: sbBootSetup.value,
    start: sbBootStart.value,
  } };
}

function advancedDirtyNow() {
  return sandboxAdvancedDirty(sbAdvancedApplied, { limits: limitsPatch().limits, bootstrap: bootstrapPatch().bootstrap });
}

function refreshAdvancedMarkers() {
  const dirty = advancedDirtyNow();
  sbLimitsSave.textContent = sandboxSaveLabel('Save Limits', dirty.limits);
  sbBootSave.textContent = sandboxSaveLabel('Save Bootstrap', dirty.bootstrap);
}

for (const el of [sbLimitCpus, sbLimitMemory, sbLimitPids, sbLimitShm, sbBootPackages, sbBootSetup, sbBootStart]) {
  el.addEventListener('input', refreshAdvancedMarkers);
}

async function refreshSandboxFigures() {
  let figures = null;
  try { figures = await window.api.sandboxFigures(); } catch {}
  const hint = sandboxFiguresHint(figures);
  sbLimitCpusHint.textContent = hint.cpus;
  sbLimitMemoryHint.textContent = hint.memory;
}

async function saveSandboxAdvanced(patch, control, apply) {
  const box = sbCurrentBox;
  control.disabled = true;
  let r;
  try {
    r = await window.api.sandboxSetConfig(patch, box);
  } finally {
    control.disabled = false;
  }
  if (box !== sbCurrentBox) return false;
  if (!r || r.ok === false) {
    showToast((r && r.error) || 'Sandbox settings were rejected.', { kind: 'error', duration: 10000 });
    return false;
  }
  apply(r);
  return true;
}

async function saveDirtyAdvanced() {
  const dirty = advancedDirtyNow();
  if (dirty.limits && !await saveSandboxAdvanced(limitsPatch(), sbLimitsSave, applyLimitsConfig)) return false;
  if (dirty.bootstrap && !await saveSandboxAdvanced(bootstrapPatch(), sbBootSave, applyBootstrapConfig)) return false;
  return true;
}

sbLimitsSave.addEventListener('click', () => saveSandboxAdvanced(limitsPatch(), sbLimitsSave, applyLimitsConfig));

sbPlatform.addEventListener('change', () => saveSandboxAdvanced({ platform: sbPlatform.value || null }, sbPlatform,
  (r) => { sbPlatform.value = r.platform || ''; }));

sbRelay.addEventListener('change', () => saveSandboxAdvanced({ relay: sbRelay.checked }, sbRelay,
  (r) => { sbRelay.checked = r.relay === true; sbAdvancedApplied.relay = r.relay === true; }));

sbBootSave.addEventListener('click', () => saveSandboxAdvanced(bootstrapPatch(), sbBootSave, applyBootstrapConfig));

sbBootLogBtn.addEventListener('click', async () => {
  const box = sbCurrentBox;
  let r;
  try { r = await window.api.sandboxBootstrapLog(box); } catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
  if (box !== sbCurrentBox) return;
  if (!r || r.ok === false) sbBootLogText.textContent = (r && r.error) || 'The setup log could not be read.';
  else sbBootLogText.textContent = `${r.truncated ? '… (last 64 KB)\n' : ''}${r.text || '(no setup log yet)'}`;
  sbBootLogText.classList.remove('hidden');
});

sbNoHooksBtn.addEventListener('click', async () => {
  if (sbBusy) return;
  sbBusy = true;
  sbNoHooksBtn.disabled = true;
  try {
    const r = await window.api.sandboxUp(sbCurrentBox, { noHooks: true });
    if (!r || r.ok === false) showToast(`Sandbox start without hooks failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 12000 });
  } catch (e) {
    showToast(`Sandbox start without hooks failed: ${(e && e.message) || e}`, { kind: 'error', duration: 12000 });
  } finally {
    sbBusy = false;
    applyActionGate();
    await refreshSandboxStatus();
  }
});

function showDetail(show) { sbDetail.style.display = show ? '' : 'none'; }

async function selectBox(id) {
  if (sbBusy || id === sbCurrentBox) return;
  sbCurrentBox = id;
  await loadBoxDetail();
  await renderBoxList();
  await refreshSandboxStatus();
}

async function toggleBox(id) {
  if (sbBusy) return;
  sbBusy = true;
  let running = false;
  try {
    const s = await window.api.sandboxStatus(id);
    running = sandboxStatusNotice(s && s.state).running;
    const r = running ? await window.api.sandboxDown(id) : await window.api.sandboxUp(id);
    if (!r || r.ok === false) {
      showToast(`Sandbox ${running ? 'stop' : 'start'} failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 12000 });
    }
  } catch (e) {
    showToast(`Sandbox ${running ? 'stop' : 'start'} failed: ${(e && e.message) || e}`, { kind: 'error', duration: 12000 });
  } finally {
    sbBusy = false;
    await renderBoxList();
    if (id === sbCurrentBox) await refreshSandboxStatus();
  }
}

async function openSandboxDialog() {
  sbBoxes = await window.api.sandboxListBoxes();
  if (!sbBoxes.some((b) => b.id === sbCurrentBox)) sbCurrentBox = (sbBoxes[0] && sbBoxes[0].id) || null;
  if (sbCurrentBox) { showDetail(true); await loadBoxDetail(); } else { showDetail(false); }
  await renderBoxList();
  sandboxOverlay.classList.remove('hidden');
  if (sbCurrentBox) await refreshSandboxStatus();
  if (sbPollTimer) clearInterval(sbPollTimer);
  sbPollTimer = setInterval(refreshSandboxStatus, 3000);
}

function closeSandboxDialog() {
  if (sbPollTimer) { clearInterval(sbPollTimer); sbPollTimer = null; }
  sandboxOverlay.classList.add('hidden');
}

function applyAskedPorts(cfg) {
  sbAskedPorts = { web: cfg.webPort, wirescope: cfg.wirescopePort, wire: cfg.wirePort };
  sbWebPort.value = cfg.webPort != null ? String(cfg.webPort) : '';
  sbWirescopePort.value = cfg.wirescopePort != null ? String(cfg.wirescopePort) : '';
  sbWirePort.value = cfg.wirePort != null ? String(cfg.wirePort) : '';
}

function portInputValue(el) {
  const s = el.value.trim();
  return s === '' ? NaN : Number(s);
}

function collectSandboxConfig() {
  const cfg = {
    workDir: sbWorkdir.value.trim() || null,
    ref: sbRef.value.trim() || null,
    autoStart: sbAutoStart.checked,
  };
  if (!sbWebPort.disabled) {
    cfg.webPort = portInputValue(sbWebPort);
    cfg.wirescopePort = portInputValue(sbWirescopePort);
    cfg.wirePort = portInputValue(sbWirePort);
  }
  return cfg;
}

async function saveSandboxConfig() {
  const cfg = collectSandboxConfig();
  const bad = 'webPort' in cfg && sandboxValidatePorts({ web: cfg.webPort, wirescope: cfg.wirescopePort, wire: cfg.wirePort });
  if (bad) {
    showToast(bad, { kind: 'error', duration: 10000 });
    return false;
  }
  const r = await window.api.sandboxSetConfig(cfg, sbCurrentBox);
  if (r && r.ok === false) {
    showToast(r.error || 'Sandbox settings were rejected.', { kind: 'error', duration: 10000 });
    return false;
  }
  if ('webPort' in cfg && r && r.webPort != null) applyAskedPorts(r);
  return true;
}

const sbWorkdirPick = document.getElementById('sandbox-workdir-pick');
sbWorkdirPick.addEventListener('click', async () => {
  const dir = await window.api.selectDirectory();
  if (dir) sbWorkdir.value = dir;
});
document.getElementById('sandbox-workdir-clear').addEventListener('click', () => { sbWorkdir.value = ''; });

sbAutoStart.addEventListener('change', () => { window.api.sandboxSetConfig({ autoStart: sbAutoStart.checked }, sbCurrentBox); });

sbTokenSave.addEventListener('click', async () => {
  const t = sbToken.value.trim();
  if (!t) { showToast('Paste a token first (or use Clear to remove it).', { kind: 'peer-ui' }); return; }
  const r = await window.api.sandboxSetToken(t, sbCurrentBox);
  if (!r || r.ok === false) {
    showToast(`Save token failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 8000 });
    return;
  }
  applyTokenState(true);
  showToast('Claude auth token saved — it applies on the next Start.', { kind: 'peer-ui' });
});
sbTokenClear.addEventListener('click', async () => {
  const r = await window.api.sandboxClearToken(sbCurrentBox);
  if (!r || r.ok === false) {
    showToast(`Clear token failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 8000 });
    return;
  }
  applyTokenState(false);
  showToast('Claude auth token cleared.', { kind: 'peer-ui' });
});

async function startSandbox() {
  if (sbBusy) return;
  sbBusy = true;
  const wasRunning = sbRunning;
  sbToggleBtn.disabled = true;
  sbRebuildBtn.disabled = true;
  sbToggleBtn.textContent = wasRunning ? 'Stopping…' : 'Starting…';
  try {
    const saved = await saveSandboxConfig();
    if (!saved && !wasRunning) return;
    if (!wasRunning && !await saveDirtyAdvanced()) return;
    const r = wasRunning ? await window.api.sandboxDown(sbCurrentBox) : await window.api.sandboxUp(sbCurrentBox);
    if (!r || r.ok === false) {
      showToast(`Sandbox ${wasRunning ? 'stop' : 'start'} failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 12000 });
    } else if (!wasRunning) {
      sbMountsDirty = false;   // a fresh Start created the container with current mounts
    }
  } catch (e) {
    showToast(`Sandbox ${wasRunning ? 'stop' : 'start'} failed: ${(e && e.message) || e}`, { kind: 'error', duration: 12000 });
  } finally {
    sbBusy = false;
    applyActionGate();   // re-apply the docker gate (not a blanket enable)
    await refreshSandboxStatus();
  }
}

sbToggleBtn.addEventListener('click', startSandbox);

async function rebuildSandbox() {
  if (sbBusy) return;
  sbBusy = true;
  sbToggleBtn.disabled = true;
  sbRebuildBtn.disabled = true;
  sbRebuildBtn.textContent = 'Rebuilding…';
  try {
    if (!await saveSandboxConfig()) return;
    if (!await saveDirtyAdvanced()) return;
    const r = await window.api.sandboxRebuild(sbCurrentBox);
    if (!r || r.ok === false) {
      showToast(`Sandbox rebuild failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 12000 });
    } else {
      sbMountsDirty = false;   // rebuild recreated the container with current mounts
      showToast(sandboxRebuiltLine('Sandbox', r.image), { kind: 'peer-ui' });
    }
  } catch (e) {
    showToast(`Sandbox rebuild failed: ${(e && e.message) || e}`, { kind: 'error', duration: 12000 });
  } finally {
    sbBusy = false;
    sbRebuildBtn.textContent = 'Rebuild';
    applyActionGate();   // re-apply the docker gate (not a blanket enable)
    await refreshSandboxStatus();
  }
}

sbRebuildBtn.addEventListener('click', rebuildSandbox);

sbBoxCreate.addEventListener('click', async () => {
  if (sbBusy) return;
  const id = sbBoxNewId.value.trim();
  if (!id) { showToast('Enter a sandbox id first.', { kind: 'peer-ui' }); return; }
  const r = await window.api.sandboxCreateBox(id, id);
  if (!r || r.ok === false) {
    showToast(`Create sandbox failed: ${(r && r.error) || 'unknown error'}`, { kind: 'error', duration: 9000 });
    return;
  }
  sbBoxNewId.value = '';
  sbBoxes = await window.api.sandboxListBoxes();
  sbCurrentBox = r.box.id;
  showDetail(true);
  await loadBoxDetail();
  await renderBoxList();
  await refreshSandboxStatus();
  showToast(`Created sandbox "${r.box.label}".`, { kind: 'peer-ui' });
});
sbBoxNewId.addEventListener('keydown', (e) => { if (e.key === 'Enter') sbBoxCreate.click(); });

sbDeleteBtn.addEventListener('click', async () => {
  if (sbBusy || !sbCurrentBox) return;
  const box = sbBoxes.find((b) => b.id === sbCurrentBox);
  const label = (box && box.label) || sbCurrentBox;
  const ok = confirm(sandboxDeleteConfirmText(label));
  if (!ok) return;
  sbBusy = true;
  sbDeleteBtn.disabled = true;
  try {
    const r = await window.api.sandboxDeleteBox(sbCurrentBox);
    const toast = sandboxDeleteToast(label, r);
    showToast(toast.text, toast.opts);
    if (toast.failed) return;
    sbBoxes = await window.api.sandboxListBoxes();
    sbCurrentBox = (sbBoxes[0] && sbBoxes[0].id) || null;
  } finally {
    sbBusy = false;
    sbDeleteBtn.disabled = false;
    if (sbCurrentBox) { showDetail(true); await loadBoxDetail(); await renderBoxList(); await refreshSandboxStatus(); }
    else { showDetail(false); await renderBoxList(); }
  }
});

sbOpenLink.addEventListener('click', (e) => {
  e.preventDefault();
  window.api.sandboxOpenWeb(sbCurrentBox).catch(() => {});
});
// An anchor with no href does not synthesize a click on Enter, and role="button"
// promises Space as well — without this the control is announced as a button and
// is keyboard-dead.
sbOpenLink.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sbOpenLink.click(); }
});

document.getElementById('btn-sandbox-close').addEventListener('click', closeSandboxDialog);
sandboxOverlay.addEventListener('mousedown', (e) => { if (e.target === sandboxOverlay) closeSandboxDialog(); });
document.getElementById('btn-peers-sandbox').addEventListener('click', () => { closePeersDialog(); openSandboxDialog(); });
window.api.onRequestOpenSandboxDialog(() => openSandboxDialog());

const testActivityOverlay = document.getElementById('test-activity-overlay');
const TEST_ACTIVITY_POLL_MS = 3000;
let testActivityTimer = null;
let testActivitySnap = null;
let testActivityAutoOpen = false;

function testActivityRow(text, jobId = null) {
  const row = document.createElement('div');
  row.className = jobId ? 'test-activity-row openable' : 'test-activity-row';
  const label = document.createElement('span');
  label.textContent = text;
  row.appendChild(label);
  if (jobId) {
    row.dataset.jobId = jobId;
    row.title = 'Show this job\'s output';
    row.addEventListener('click', () => openTestOutput(jobId, text));
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'test-activity-output';
    button.textContent = 'Output';
    button.addEventListener('click', (e) => { e.stopPropagation(); openTestOutput(jobId, text); });
    row.appendChild(button);
  }
  return row;
}

function testActivityJobRows() {
  return [...document.querySelectorAll('#test-activity-dialog .test-activity-row[data-job-id]')];
}

function markTestActivityRows() {
  for (const row of testActivityJobRows()) {
    const on = row.dataset.jobId === testOutputJob;
    row.classList.toggle('selected', on);
    if (on) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  }
}

function testActivityJob(id) {
  const snap = testActivitySnap;
  if (!snap || id == null) return null;
  return [...(snap.running || []), ...(snap.waiting || []), ...(snap.recent || [])].find((j) => j.id === id) || null;
}

const testOutputPane = document.getElementById('test-output-pane');
let testOutputFollower = null;
const testOutputChoice = createStreamChoice();
let testOutputJob = null;
let testOutputRevealPending = false;

function testOutputContext() {
  const job = testActivityJob(testOutputJob);
  return {
    lastOutputAt: streamInfo(job, testOutputChoice.stream).lastOutputAt,
    otherBytes: streamInfo(job, otherStream(testOutputChoice.stream)).bytes,
  };
}

function paintTestOutputStreams() {
  const job = testActivityJob(testOutputJob);
  for (const radio of testOutputPane.querySelectorAll('input[name="test-output-stream"]')) {
    const stream = radio.value;
    radio.checked = stream === testOutputChoice.stream;
    const shown = stream === testOutputChoice.stream && testOutputFollower ? testOutputFollower.total : null;
    document.getElementById(`test-output-label-${stream}`).textContent = streamLabel(stream, shown != null ? shown : streamInfo(job, stream).bytes);
  }
}

function paintTestOutput(view) {
  document.getElementById('test-output-header').textContent = view.header;
  const status = document.getElementById('test-output-status');
  status.textContent = view.status;
  status.style.display = view.status ? '' : 'none';
  const pre = document.getElementById('test-output-text');
  pre.textContent = view.text;
  if (view.follow) pre.scrollTop = pre.scrollHeight;
  if (testOutputRevealPending && view.text) {
    testOutputRevealPending = false;
    testOutputPane.scrollIntoView({ block: 'nearest' });
  }
  document.getElementById('test-output-follow-wrap').style.display = view.live ? '' : 'none';
  paintTestOutputStreams();
}

function showTestOutputFailure(e) {
  console.error('Test Box Activity: could not show the output', e);
  const status = document.getElementById('test-output-status');
  status.textContent = `could not show the output: ${e && e.message ? e.message : String(e)}`;
  status.style.display = '';
}

function followTestOutput() {
  try {
    if (testOutputFollower) testOutputFollower.close();
    const id = testOutputJob;
    const stream = testOutputChoice.stream;
    const follower = createOutputFollower({
      read: ({ offset, length }) => window.api.suiteRunnerOutput(id, { stream, offset, length }),
      onUpdate: (view) => {
        if (testOutputFollower !== follower) return;
        try { paintTestOutput(view); } catch (e) { showTestOutputFailure(e); }
      },
      stream,
      context: testOutputContext,
    });
    testOutputFollower = follower;
    testOutputRevealPending = true;
    document.getElementById('test-output-text').textContent = '';
    follower.setFollow(document.getElementById('test-output-follow').checked);
    follower.start();
  } catch (e) { showTestOutputFailure(e); }
}

function openTestOutput(id, title) {
  try {
    testOutputJob = id;
    testOutputChoice.open(id, testActivityJob(id));
    document.getElementById('test-output-title').textContent = title;
    testOutputPane.classList.remove('hidden');
    document.getElementById('test-activity-dialog').classList.add('output-open');
    markTestActivityRows();
    followTestOutput();
    paintTestOutputStreams();
    const row = testActivityJobRows().find((r) => r.dataset.jobId === id);
    if (row) row.scrollIntoView({ block: 'nearest' });
    testOutputPane.scrollIntoView({ block: 'nearest' });
    document.getElementById('test-output-text').focus({ preventScroll: true });
  } catch (e) { showTestOutputFailure(e); }
}
function closeTestOutput() {
  if (testOutputFollower) testOutputFollower.close();
  testOutputFollower = null;
  testOutputJob = null;
  testOutputRevealPending = false;
  testOutputChoice.close();
  testOutputPane.classList.add('hidden');
  document.getElementById('test-activity-dialog').classList.remove('output-open');
  markTestActivityRows();
}

function closeTestOutputToRow() {
  const id = testOutputJob;
  closeTestOutput();
  const row = testActivityJobRows().find((r) => r.dataset.jobId === id);
  const button = row && row.querySelector('.test-activity-output');
  if (button) button.focus();
}

document.getElementById('test-output-close').addEventListener('click', closeTestOutputToRow);
for (const radio of testOutputPane.querySelectorAll('input[name="test-output-stream"]')) {
  radio.addEventListener('change', () => {
    if (!testOutputJob || !radio.checked) return;
    testOutputChoice.pick(radio.value);
    followTestOutput();
  });
}
document.getElementById('test-output-follow').addEventListener('change', (e) => {
  if (testOutputFollower) testOutputFollower.setFollow(e.target.checked);
});

function refreshOpenTestOutput() {
  if (!testOutputJob) return;
  if (testOutputFollower) testOutputFollower.refresh();
  paintTestOutputStreams();
}

function paintTestActivity(state) {
  const view = testActivityView(state, Date.now());
  const snap = state && state.enabled ? state.snapshot : null;
  testActivitySnap = snap;
  const runningIds = snap ? snap.running.map((j) => j.id) : [];
  const recentIds = snap ? snap.recent.map((j) => j.id) : [];
  const titles = new Map([...runningIds.map((id, i) => [id, view.running[i]]), ...recentIds.map((id, i) => [id, view.recent[i]])]);
  document.getElementById('test-activity-summary').textContent = view.summary;
  const box = document.getElementById('test-activity-box');
  box.textContent = view.box || '';
  box.style.display = view.box ? '' : 'none';
  const active = document.activeElement;
  const refocus = active && active.classList && active.classList.contains('test-activity-output')
    ? active.closest('.test-activity-row').dataset.jobId : null;
  const live = [...view.running.map((t, i) => testActivityRow(t, runningIds[i])), ...view.waiting.map((t) => testActivityRow(t))];
  document.getElementById('test-activity-live').replaceChildren(...(view.empty ? [testActivityRow(view.empty)] : live));
  document.getElementById('test-activity-recent').replaceChildren(...(view.recent.length
    ? view.recent.map((t, i) => testActivityRow(t, recentIds[i]))
    : [testActivityRow('None yet')]));
  markTestActivityRows();
  if (refocus) {
    const row = testActivityJobRows().find((r) => r.dataset.jobId === refocus);
    if (row) row.querySelector('.test-activity-output').focus({ preventScroll: true });
  }
  refreshOpenTestOutput();
  if (testActivityAutoOpen && snap) {
    testActivityAutoOpen = false;
    const id = testOutputJob ? null : autoOpenJob(snap);
    if (id) openTestOutput(id, titles.get(id) || id);
  }
}

async function refreshTestActivity() {
  let state = null;
  try { state = await window.api.suiteRunnerActivity(); } catch { state = null; }
  if (testActivityOverlay.classList.contains('hidden')) return;
  paintTestActivity(state);
}

function openTestActivity() {
  testActivityOverlay.classList.remove('hidden');
  testActivityAutoOpen = true;
  refreshTestActivity();
  if (!testActivityTimer) testActivityTimer = setInterval(refreshTestActivity, TEST_ACTIVITY_POLL_MS);
}

function closeTestActivity() {
  closeTestOutput();
  testActivityAutoOpen = false;
  testActivitySnap = null;
  testActivityOverlay.classList.add('hidden');
  if (testActivityTimer) clearInterval(testActivityTimer);
  testActivityTimer = null;
}

testActivityOverlay.addEventListener('mousedown', (e) => { if (e.target === testActivityOverlay) closeTestActivity(); });
window.api.onRequestOpenTestActivity(() => openTestActivity());
window.api.onRequestOpenPeerSession((id, name) => openPeerSession(id, name));

// Which groups the operator left open. Every group ships CLOSED, so this is
// what stops a reopen from collapsing the section someone is working in.
// Collapsed groups keep their controls in the DOM, so Save is unaffected.
const PREFS_OPEN_KEY = 'clodex-prefs-open';
function prefsGroups() { return [...document.querySelectorAll('#prefs-dialog .prefs-group')]; }
function restorePrefsGroups() {
  let open = [];
  try { open = JSON.parse(localStorage.getItem(PREFS_OPEN_KEY) || '[]'); } catch {}
  if (!Array.isArray(open)) open = [];
  for (const g of prefsGroups()) g.open = open.includes(g.dataset.group);
}
for (const g of prefsGroups()) {
  g.addEventListener('toggle', () => {
    try {
      localStorage.setItem(PREFS_OPEN_KEY, JSON.stringify(
        prefsGroups().filter((x) => x.open).map((x) => x.dataset.group)));
    } catch {}
  });
}

// Grey out the toggles that cannot act, and say why.
function applyPrefsGate() {
  const gate = prefsGate({
    proxyEnabled: prefsProxyEnabled.checked,
    contextHints: prefsContextHints.checked,
  });
  for (const [key, el] of [
    ['compactOnResume', prefsCompactOnResume],
    ['contextHints', prefsContextHints],
    ['semanticHints', prefsSemanticHints],
  ]) {
    if (!el) continue;
    const g = gate[key];
    el.disabled = g.disabled;
    if (el.parentElement) el.parentElement.classList.toggle('dep-off', g.disabled);
    const why = document.getElementById(`${el.id}-why`);
    if (why) { why.textContent = g.reason; why.classList.toggle('shown', !!g.reason); }
  }
}

// The gate reads live checkbox state, so every master must re-run it on change
// — not only on open, or unticking the proxy would leave its dependants looking
// live until the dialog was reopened.
prefsProxyEnabled.addEventListener('change', applyPrefsGate);
prefsContextHints.addEventListener('change', applyPrefsGate);

const TERMINAL_REPORTS = ['off', 'asked', 'all'];

// The dialog's read of the tri-state. Falls back to 'off' rather than to the
// store's 'asked' default: this runs on whatever settings:get returned, and a
// value this function cannot recognise must not be redrawn as the state that
// grants the agent a capability. Save then writes back what is displayed.
function setTerminalReports(value) {
  if (!prefsTerminalReports) return;
  const want = TERMINAL_REPORTS.includes(value) ? value : 'off';
  for (const el of prefsTerminalReports.querySelectorAll('input[type="radio"]')) {
    el.checked = el.value === want;
  }
}

function setCtxThresholds(s) {
  const shipped = s.ctxThresholdDefaults || {};
  const base = shipped.default || {};
  const cur = (s.ctxReminderThresholds || {}).default;
  if (prefsCtxNudge) {
    prefsCtxNudge.placeholder = base.nudge != null ? String(base.nudge) : '';
    prefsCtxNudge.value = cur && Number.isInteger(cur.nudge) ? String(cur.nudge) : '';
  }
  if (prefsCtxEscalate) {
    prefsCtxEscalate.placeholder = base.escalate != null ? String(base.escalate) : '';
    prefsCtxEscalate.value = cur && Number.isInteger(cur.escalate) ? String(cur.escalate) : '';
  }
  if (!prefsCtxModels) return;
  const overrides = s.ctxReminderThresholds || {};
  const shippedModels = Array.isArray(shipped.models) ? shipped.models : [];
  const shippedFamilies = new Set(shippedModels.map((m) => m.family));
  const extra = Object.keys(overrides)
    .filter((f) => f !== 'default' && !shippedFamilies.has(f))
    .sort()
    .map((family) => ({ family }));
  const rows = [...shippedModels, ...extra].map((m) => {
    const o = overrides[m.family];
    const v = o || m;
    return `${m.family}: ${v.nudge.toLocaleString()} / ${v.escalate.toLocaleString()}`
      + (o ? ' (your override)' : '');
  });
  prefsCtxModels.textContent = rows.length
    ? `Models with their own thresholds, which the baseline above does not change \u2014 ${rows.join('; ')}.`
    : '';
}

function paintWebSpeech(what = 'all') {
  const st = webSpeech.state();
  if (what !== 'voices') prefsSpeakReplies.checked = st.ticked;
  prefsSpeakReplies.disabled = !st.available && !st.ticked;
  if (what === 'tick') return;
  prefsSpeakLabel.textContent = WEB_SPEECH_TEXT.label;
  prefsSpeakHint.textContent = st.available ? WEB_SPEECH_TEXT.hint : WEB_SPEECH_TEXT.unavailable;
  prefsSpeakVoicesNote.style.display = 'none';
  const picked = what === 'voices' && prefsSpeakVoice.value !== prefsSpeakVoice.dataset.painted ? prefsSpeakVoice.value : '';
  const want = st.voices.includes(picked) ? picked : st.voice;
  prefsSpeakVoice.innerHTML = st.voices.map((n) => `<option value="${esc(n)}"${n === want ? ' selected' : ''}>${esc(n)}</option>`).join('');
  prefsSpeakVoice.dataset.painted = st.voice;
  if (what === 'all') prefsSpeakRate.value = String(st.rate);
}

async function saveWebSpeech() {
  webSpeech.setVoice({ voice: prefsSpeakVoice.value, rate: Number(prefsSpeakRate.value) });
  if (!prefsSpeakReplies.disabled) await webSpeech.setTicked(prefsSpeakReplies.checked);
}

// The SAME store fields the voice popover writes, read here rather than
// mirrored into a second source of truth — the operator went looking in
// Settings first, and a copy that could disagree with the popover is worse than
// not having the row.
function setSpeakSettings(s) {
  if (webSpeech) { paintWebSpeech(); return; }
  if (prefsSpeakReplies) prefsSpeakReplies.checked = s.speakReplies === true;
  if (prefsSpeakRate && Number.isInteger(s.speakRate)) prefsSpeakRate.value = String(s.speakRate);
  if (!prefsSpeakVoice) return;
  // Rebuilt from what `say` reports installed on this box, plus the configured
  // name when the enumeration has not landed or does not contain it: an option
  // list missing the stored voice would show — and then SAVE — a different one.
  const names = (Array.isArray(s.speakVoices) ? s.speakVoices : []).map((v) => v.name);
  const want = typeof s.speakVoice === 'string' ? s.speakVoice : '';
  const opts = (names.includes(want) || !want ? names : [want, ...names])
    .map((n) => {
      const v = (s.speakVoices || []).find((x) => x.name === n);
      return `<option value="${esc(n)}"${n === want ? ' selected' : ''}>`
        + `${esc(v ? `${n} (${v.locale})` : n)}</option>`;
    });
  prefsSpeakVoice.innerHTML = opts.join('');
}

// Both boxes empty means "use what ships"; null is what the store drops. A pair
// is sent whole, so a nudge typed without an escalate cannot merge onto a stale
// escalate from a previous save.
function readCtxThresholdPair() {
  const n = prefsCtxNudge.value.trim();
  const e = prefsCtxEscalate.value.trim();
  if (!n && !e) return null;
  const nudge = Number(n);
  if (!Number.isInteger(nudge)) return null;
  const escalate = Number(e);
  return { nudge, escalate: Number.isInteger(escalate) ? escalate : 0 };
}

function readTerminalReports() {
  if (!prefsTerminalReports) return 'off';
  const picked = prefsTerminalReports.querySelector('input[type="radio"]:checked');
  return picked && TERMINAL_REPORTS.includes(picked.value) ? picked.value : 'off';
}

let prefsSkillDenyStored = [];
let prefsSkillNamesDrawn = [];

async function renderPrefsSkillDefaults(stored) {
  prefsSkillDenyStored = Array.isArray(stored) ? stored.slice() : [];
  let res = null;
  try { res = await window.api.getSkillCatalogFor(homeDir); } catch { res = null; }
  const names = (res && res.ok && res.names) || [];
  prefsSkillNamesDrawn = [...names];
  renderSkillChecklist(prefsSkillsList, names, skillOffSetFor(names, prefsSkillDenyStored),
    (res && res.effective) || {}, { skillsLocked: res && res.skillsLocked, canReenable: res && res.canReenable });
}

function collectPrefsSkillDefaults() {
  const toggleable = new Set(Array.from(
    prefsSkillsList.querySelectorAll('input[type="checkbox"]:not(:disabled)'),
  ).map((cb) => cb.value));
  const off = collectSkillChecklist(prefsSkillsList);
  if (skillDenyIsDeferred(prefsSkillDenyStored)) {
    if (!toggleable.size) return prefsSkillDenyStored.slice();
    const denied = new Set(off);
    const keptRows = prefsSkillNamesDrawn.filter((n) => toggleable.has(n) && !denied.has(n));
    const keptUndrawn = skillDenyKeepList(prefsSkillDenyStored).filter((n) => !toggleable.has(n));
    return deferredSkillDeny([...keptRows, ...keptUndrawn]);
  }
  const carried = prefsSkillDenyStored.filter((n) => !toggleable.has(n));
  return [...new Set([...off, ...carried])];
}

async function openPrefs(group = null) {
  const s = await window.api.getSettings();
  renderPrefsCheckboxes(prefsClaudeBox, s.claudeComponents, s.statusline.claude, CLAUDE_LABELS);
  prefsClaudeCmd.value = s.statusline.claudeCommand || '';
  renderPrefsCheckboxes(prefsCodexBox, s.codexComponents, s.statusline.codex, CODEX_LABELS);
  prefsProxyEnabled.checked = !!s.proxyEnabled;
  if (prefsTerminalWebgl) prefsTerminalWebgl.checked = s.terminalWebgl === true;
  if (prefsShowThinking) prefsShowThinking.checked = s.showThinking !== false;
  if (prefsSeatView) prefsSeatView.value = initialSeatView({ transcriptPane: s.transcriptPane !== false, transcriptPaneMode: s.transcriptPaneMode, io: 'pty' });
  prefsCompactOnResume.checked = !!s.compactOnResume;
  if (prefsMemoryWatch) prefsMemoryWatch.checked = s.memoryWatch !== false;
  prefsContextHints.checked = !!s.contextHints;
  if (prefsSemanticHints) prefsSemanticHints.checked = !!s.semanticHints;
  if (prefsSelectionHints) prefsSelectionHints.checked = !!s.selectionHints;
  if (prefsVoiceSubmit) prefsVoiceSubmit.checked = s.voiceSubmit === true;
  // The stored phrase, never the default, so an empty box is the operator
  // asking for the default back rather than a value they typed being hidden.
  if (prefsVoiceSubmitPhrase) prefsVoiceSubmitPhrase.value = s.voiceSubmitPhrase || '';
  setSpeakSettings(s);
  setCtxThresholds(s);
  setTerminalReports(s.terminalReports);
  if (prefsTerminalRemote) prefsTerminalRemote.checked = s.terminalRemote === 'on';
  if (prefsWsAutoClear) prefsWsAutoClear.checked = s.wirescopeAutoClear !== false;
  if (WS_AUTO_CLEAR_AGES.includes(s.wirescopeBodyAge)) wsLogsAge.value = s.wirescopeBodyAge;
  if (prefsWsSessionAge && WS_SESSION_AGES.includes(s.wirescopeSessionAge)) prefsWsSessionAge.value = s.wirescopeSessionAge;
  if (prefsSpillTickets) prefsSpillTickets.checked = s.spillTickets !== false;
  if (prefsSpillMessages) prefsSpillMessages.checked = s.spillMessages !== false;
  if (prefsSpillProse) prefsSpillProse.checked = s.spillProse !== false;
  if (prefsDefaultMode) prefsDefaultMode.value = defaultSessionMode(s);
  if (prefsDiscoverOnStartup) prefsDiscoverOnStartup.checked = !!s.discoverOnStartup;
  if (prefsIdlePauseHours) prefsIdlePauseHours.value = String(s.idlePauseHours);
  if (prefsIdlePauseAuto) prefsIdlePauseAuto.checked = s.idlePauseAuto === true;
  if (prefsParkWake) prefsParkWake.checked = Number.isInteger(s.parkWakeHours) && s.parkWakeHours > 0;
  if (prefsParkWakeHours) prefsParkWakeHours.value = String(Number.isInteger(s.parkWakeHours) && s.parkWakeHours > 0 ? s.parkWakeHours : 12);
  if (prefsDmRetainDays) prefsDmRetainDays.value = String(s.dmStore && Number.isInteger(s.dmStore.retainDays) ? s.dmStore.retainDays : 90);
  prefsAssistantRow.hidden = !(assistantConsole && assistantConsole.isAvailable());
  restorePrefsGroups();
  if (group) for (const g of prefsGroups()) { if (g.dataset.group === group) g.open = true; }
  applyPrefsGate();
  prefsRemoteEnabled.checked = !!s.remoteEnabled;
  prefsEnvLocked = (s && s.envLockedSettings) || {};
  if (prefsRemoteBasePath) {
    prefsRemoteBasePath.value = s.remoteBasePath == null ? '' : String(s.remoteBasePath);
    applyEnvLock(prefsRemoteBasePath, prefsRemoteBasePathState, envLockView(prefsEnvLocked, 'remoteBasePath'),
      prefsRemoteBasePathApplies);
  }
  if (prefsPeerShell) prefsPeerShell.checked = !!s.peerShellEnabled;
  refreshSuiteRunnerPrefs();
  refreshBoxOfferPrefs();
  prefsRemoteToken.value = '';
  renderRemoteTokenState(!!s.remoteHasToken, !!s.remoteEnvTokenPinned);
  if (prefsEnvScope) prefsEnvScope.value = 'global';
  if (prefsEnvKey) prefsEnvKey.value = '';
  if (prefsEnvValue) prefsEnvValue.value = '';
  if (prefsEnvSecret) prefsEnvSecret.checked = false;
  setPrefsEnvState('');
  refreshPrefsEnv();
  if (prefsAccountLabel) prefsAccountLabel.value = '';
  if (prefsAccountEmail) prefsAccountEmail.value = '';
  if (prefsAccountDir) prefsAccountDir.value = '';
  if (prefsAccountKey) prefsAccountKey.value = '';
  syncPrefsAccountKey();
  setPrefsAccountsState('');
  refreshPrefsAccounts();
  setClaudeToolsCache(s.claudeTools || []);
  renderToolChecklist(prefsToolsList, new Set(s.defaultToolDeny || []), {});
  await renderPrefsSkillDefaults(s.defaultSkillDeny || []);
  renderBuiltinChecklist(prefsAgentsList, new Set(s.defaultBuiltinDeny || []));
  prefsOverlay.classList.remove('hidden');
  refreshWsStatus();
  refreshWsLogs();
  refreshWsAutoClear();
  if (wsPollTimer) clearInterval(wsPollTimer);
  wsPollTimer = setInterval(refreshWsStatus, 1500);
}

function closePrefs() {
  prefsOverlay.classList.add('hidden');
  if (wsPollTimer) { clearInterval(wsPollTimer); wsPollTimer = null; }
}

const setupOverlay = document.getElementById('setup-overlay');

function openSetupDialog({ fromPrefs } = {}) {
  if (!setupOverlay) return;
  const optimized = document.getElementById('setup-mode-optimized');
  if (optimized) optimized.checked = true;
  setupOverlay.dataset.fromPrefs = fromPrefs ? '1' : '';
  setupOverlay.classList.remove('hidden');
}

async function finishSetup(choice) {
  try { await window.api.completeSetup({ choice }); } catch (e) { console.error('setup:complete failed', e); }
  if (setupOverlay && setupOverlay.dataset.fromPrefs === '1' && prefsDefaultMode
      && !prefsOverlay.classList.contains('hidden')) {
    try {
      const s = await window.api.getSettings();
      prefsDefaultMode.value = defaultSessionMode(s);
    } catch {}
  }
  if (setupOverlay) setupOverlay.classList.add('hidden');
}

if (setupOverlay) {
  document.getElementById('btn-setup-save').addEventListener('click', () => {
    const standard = document.getElementById('setup-mode-standard');
    finishSetup(standard && standard.checked ? 'standard' : 'optimized');
  });
  document.getElementById('btn-setup-skip').addEventListener('click', () => finishSetup('skipped'));
}

const prefsRunSetup = document.getElementById('prefs-run-setup');
if (prefsRunSetup) prefsRunSetup.addEventListener('click', () => openSetupDialog({ fromPrefs: true }));

const prefsAssistantRow = document.getElementById('prefs-assistant-row');
document.getElementById('prefs-assistant-open').addEventListener('click', () => {
  closePrefs();
  assistantConsole.openSettings();
});

function collectChecked(container) {
  return [...container.querySelectorAll('input[type="checkbox"]:checked')].map(el => el.value);
}

document.getElementById('btn-prefs-cancel').addEventListener('click', closePrefs);
prefsOverlay.addEventListener('mousedown', (e) => { if (e.target === prefsOverlay) closePrefs(); });
async function writePrefsSettings() {
  const seatView = prefsSeatView ? seatViewSettings(prefsSeatView.value, transcriptPaneMode) : null;
  await window.api.setSettings({
    statusline: {
      claude: collectChecked(prefsClaudeBox),
      claudeCommand: prefsClaudeCmd.value.trim(),
      codex: collectChecked(prefsCodexBox),
    },
    proxyEnabled: prefsProxyEnabled.checked,
    terminalWebgl: prefsTerminalWebgl ? prefsTerminalWebgl.checked : false,
    ...(prefsShowThinking ? { showThinking: prefsShowThinking.checked } : {}),
    ...(seatView || {}),
    compactOnResume: prefsCompactOnResume.checked,
    ...(prefsMemoryWatch ? { memoryWatch: prefsMemoryWatch.checked } : {}),
    contextHints: prefsContextHints.checked,
    semanticHints: prefsSemanticHints ? prefsSemanticHints.checked : false,
    selectionHints: prefsSelectionHints ? prefsSelectionHints.checked : false,
    voiceSubmit: prefsVoiceSubmit ? prefsVoiceSubmit.checked : false,
    voiceSubmitPhrase: prefsVoiceSubmitPhrase ? prefsVoiceSubmitPhrase.value.trim() : '',
    ...(webSpeech ? {} : { speakReplies: prefsSpeakReplies ? prefsSpeakReplies.checked : false }),
    // Both omitted rather than sent blank when the control is missing: the store
    // treats an absent key as "keep the current value" and a blank/invalid one
    // as "reset to the default", so a Save from a dialog without these rows must
    // not silently overwrite what the popover set.
    ...(!webSpeech && prefsSpeakVoice && prefsSpeakVoice.value ? { speakVoice: prefsSpeakVoice.value } : {}),
    ...(!webSpeech && prefsSpeakRate && prefsSpeakRate.value ? { speakRate: Number(prefsSpeakRate.value) } : {}),
    // A blank pair sends `default: null`, which the store's sanitizer drops —
    // that is how the operator gets the shipped values back, and it is why this
    // key is not omitted when the boxes are empty the way speakVoice is.
    ...(prefsCtxNudge && prefsCtxEscalate ? { ctxReminderThresholds: { default: readCtxThresholdPair() } } : {}),
    terminalReports: readTerminalReports(),
    terminalRemote: (prefsTerminalRemote && prefsTerminalRemote.checked) ? 'on' : 'off',
    ...(prefsWsAutoClear ? { wirescopeAutoClear: prefsWsAutoClear.checked } : {}),
    ...(prefsSpillTickets ? { spillTickets: prefsSpillTickets.checked } : {}),
    ...(prefsSpillMessages ? { spillMessages: prefsSpillMessages.checked } : {}),
    ...(prefsSpillProse ? { spillProse: prefsSpillProse.checked } : {}),
    defaultSessionMode: prefsDefaultMode ? prefsDefaultMode.value : 'optimized',
    discoverOnStartup: prefsDiscoverOnStartup ? prefsDiscoverOnStartup.checked : false,
    ...(prefsIdlePauseHours && prefsIdlePauseHours.value.trim() ? { idlePauseHours: Number(prefsIdlePauseHours.value) } : {}),
    ...(prefsIdlePauseAuto ? { idlePauseAuto: prefsIdlePauseAuto.checked } : {}),
    ...(prefsParkWake && prefsParkWakeHours ? { parkWakeHours: parkWakeHoursValue(prefsParkWake.checked, prefsParkWakeHours.value) } : {}),
    ...(prefsDmRetainDays && prefsDmRetainDays.value.trim() ? { dmStore: { retainDays: Number(prefsDmRetainDays.value) } } : {}),
    remoteEnabled: prefsRemoteEnabled.checked,
    ...(prefsRemoteBasePath
      ? patchUnlessEnvLocked(prefsEnvLocked, 'remoteBasePath', prefsRemoteBasePath.value)
      : {}),
  });
  if (webSpeech) await saveWebSpeech();
  terminalWebglEnabled = prefsTerminalWebgl ? prefsTerminalWebgl.checked : false;
  const thinkingChanged = Boolean(prefsShowThinking) && prefsShowThinking.checked !== showThinkingEnabled;
  if (thinkingChanged) showThinkingEnabled = prefsShowThinking.checked;
  if (thinkingChanged || (seatView && (seatView.transcriptPane !== transcriptPaneEnabled || seatView.transcriptPaneMode !== transcriptPaneMode))) {
    if (seatView) {
      transcriptPaneEnabled = seatView.transcriptPane;
      transcriptPaneMode = seatView.transcriptPaneMode;
    }
    refreshTranscriptPanes();
  }
  await window.api.setDefaultToolDeny(collectToolChecklist(prefsToolsList));
  await window.api.setDefaultSkillDeny(collectPrefsSkillDefaults());
  await window.api.setDefaultBuiltinDeny(collectBuiltinChecklist(prefsAgentsList));
  // The watchers read a cache, so without this the setting applies only at the
  // next window load — including the OFF direction.
  await refreshVoiceSubmitConfig();
  await dmRoute.refresh();
}

async function savePrefs() {
  await writePrefsSettings();
  const refused = await applyTestBoxSettings();
  if (refused.length) {
    const group = refused[0].closest('details');
    if (group) group.open = true;
    refused[0].scrollIntoView({ block: 'nearest' });
    return;
  }
  closePrefs();
}

document.getElementById('btn-prefs-save').addEventListener('click', savePrefs);

// Applies ON CHANGE, not on Save, and deliberately does not ride the
// setSettings batch above. `peer:setShellAllowed` is what re-derives the wterm
// callbacks (which is what CLOSES shells a peer already has open), tells every
// other window, and writes the ops row; a plain settings write does none of
// that, so a revocation batched to Save would be on paper only. Immediate apply
// is already this group's contract — the token buttons beside it save on click.
if (prefsPeerShell) {
  prefsPeerShell.addEventListener('change', async () => {
    const on = prefsPeerShell.checked;
    // The toast is claimed only on `ok === true`, and the box reverts otherwise.
    // A failed invoke that still said "open remote shells were closed" would
    // tell the operator a revocation happened while the box kept serving.
    let res = null;
    try { res = await window.api.peerSetShellAllowed(on); } catch { res = null; }
    if (!res || res.ok !== true) {
      prefsPeerShell.checked = !on;
      showToast(on
        ? 'Could not turn terminal sharing on — it is still off.'
        : 'Could not turn terminal sharing off — this box is STILL serving shells.',
      { kind: 'warn' });
      return;
    }
    // Named at the moment of the decision rather than only in the hint text:
    // that this is one switch for every peer, and that it shares the operator's
    // own shell, is the pair of facts about this feature that can be got wrong.
    showToast(on
      ? 'Terminal sharing ON — any peer that can reach your tunnel can open a shell here.'
      : 'Terminal sharing off — open remote shells were closed.',
    { kind: on ? 'warm' : 'peer-ui' });
  });
  // The grant is box-wide, so another window (or the web surface) can change it
  // under an open Prefs dialog. The header chip self-heals on this broadcast;
  // without this the checkbox is a snapshot from the moment the dialog opened,
  // and ticking a stale box re-sends a value that is already set.
  window.api.onPeerShellAllowed(async () => {
    if (prefsOverlay.classList.contains('hidden')) return;
    try {
      const s = await window.api.getSettings();
      prefsPeerShell.checked = !!(s && s.peerShellEnabled);
    } catch {}
  });
}

function suiteRunnerStatusText(st) {
  if (st.pending) return `Saved. Applies when the running test jobs finish (${st.runningJobs} running).`;
  if (st.status === 'running') {
    return st.remoteEnabled ? 'Running — peers can send test suites here.' : 'Running — phone access is off: only leads this machine dials can send test suites here.';
  }
  if (st.status === 'pull-only') return 'On — phone access is off: only leads this machine dials can send test suites here; it starts on the first one.';
  if (st.status === 'failed') return st.error || 'Off — the runner failed to start.';
  if (st.status === 'starting') return 'Starts with the wire.';
  return 'Off.';
}

let prefsSuiteRunnerShown = null;
let prefsSuiteRunnerEdited = false;

function syncTestBoxesUnsaved() {
  if (!prefsTestBoxesUnsaved) return;
  const names = [prefsSuiteRunnerEdited && 'Test runner', prefsBoxOfferEdited && 'Offer test boxes'].filter(Boolean);
  prefsTestBoxesUnsaved.textContent = names.length ? `Unsaved changes in: ${names.join(', ')}` : '';
  prefsTestBoxesUnsaved.classList.toggle('hidden', !names.length);
}

function markSuiteRunnerEdited() {
  prefsSuiteRunnerEdited = true;
  syncTestBoxesUnsaved();
}

function renderSuiteRunnerPrefs(st) {
  prefsSuiteRunnerShown = st;
  prefsSuiteRunnerEdited = false;
  const rec = st.setting || { enabled: false, isolation: 'user', work: null };
  const eff = st.effective || {};
  const forced = new Set(st.forced || []);
  prefsSuiteRunnerEnabled.checked = forced.has('enabled') || rec.enabled;
  prefsSuiteRunnerEnabled.disabled = forced.has('enabled');
  prefsSuiteRunnerIsolation.value = forced.has('isolation') ? eff.isolation : rec.isolation;
  prefsSuiteRunnerIsolation.disabled = forced.has('isolation');
  prefsSuiteRunnerWork.value = forced.has('work') ? (eff.work || '') : (rec.work || '');
  prefsSuiteRunnerWork.disabled = forced.has('work');
  prefsSuiteRunnerWork.placeholder = st.defaultWork || 'default for this platform';
  prefsSuiteRunnerBoxImage.value = forced.has('boxImage') ? (eff.boxImage || '') : (rec.boxImage || '');
  prefsSuiteRunnerBoxImage.disabled = forced.has('boxImage');
  prefsSuiteRunnerSlots.value = String(rec.slots || 1);
  if (prefsSuiteRunnerBuildBoxes) prefsSuiteRunnerBuildBoxes.checked = rec.buildBoxes === true;
  if (prefsSuiteRunnerExclusive) prefsSuiteRunnerExclusive.checked = rec.exclusive !== 'ignore';
  if (prefsSuiteRunnerLaneMax) {
    const lane = forced.has('laneMaxMinutes') ? eff.laneMaxMinutes : rec.laneMaxMinutes;
    prefsSuiteRunnerLaneMax.value = String(Number.isInteger(lane) ? lane : 90);
    prefsSuiteRunnerLaneMax.disabled = forced.has('laneMaxMinutes');
    document.getElementById('prefs-suite-runner-laneMaxMinutes-env').classList.toggle('hidden', !forced.has('laneMaxMinutes'));
  }
  if (prefsSuiteRunnerBoxArgs) prefsSuiteRunnerBoxArgs.value = (rec.boxArgs || []).join('\n');
  if (prefsSuiteRunnerBoxArgsLabel) prefsSuiteRunnerBoxArgsLabel.value = rec.boxArgsLabel || '';
  prefsSuiteRunnerShareRows = prefsSuiteRunnerShares ? suiteShareEditor(document, prefsSuiteRunnerShares, rec.shares || []) : null;
  for (const k of ['enabled', 'isolation', 'work', 'boxImage']) {
    document.getElementById(`prefs-suite-runner-${k}-env`).classList.toggle('hidden', !forced.has(k));
  }
  prefsSuiteRunnerNoneNote.classList.toggle('hidden', prefsSuiteRunnerIsolation.value !== 'none');
  prefsSuiteRunnerStatus.textContent = suiteRunnerStatusText(st);
  if (prefsBoxOfferShown) { prefsBoxOfferShown.runner = offerRunnerFrom(st); syncBoxOfferScope(); }
  syncTestBoxesUnsaved();
}

async function refreshSuiteRunnerPrefs() {
  if (!prefsSuiteRunnerBlock) return;
  prefsSuiteRunnerEdited = false;
  syncTestBoxesUnsaved();
  let st = null;
  try { st = await window.api.suiteRunnerGet(); } catch { st = null; }
  if (!st || typeof st.status !== 'string') st = null;
  prefsSuiteRunnerBlock.classList.toggle('hidden', !st);
  if (st) renderSuiteRunnerPrefs(st);
}

function suiteRunnerRecordToSave() {
  return suiteRunnerRecordFromForm(prefsSuiteRunnerShown, {
    enabled: prefsSuiteRunnerEnabled.checked,
    isolation: prefsSuiteRunnerIsolation.value,
    work: prefsSuiteRunnerWork.value,
    boxImage: prefsSuiteRunnerBoxImage.value,
    slots: prefsSuiteRunnerSlots.value,
    ...(prefsSuiteRunnerBuildBoxes ? { buildBoxes: prefsSuiteRunnerBuildBoxes.checked } : {}),
    ...(prefsSuiteRunnerExclusive ? { exclusive: prefsSuiteRunnerExclusive.checked ? 'honour' : 'ignore' } : {}),
    ...(prefsSuiteRunnerLaneMax ? { laneMaxMinutes: prefsSuiteRunnerLaneMax.value } : {}),
    ...(prefsSuiteRunnerBoxArgs ? { boxArgs: prefsSuiteRunnerBoxArgs.value } : {}),
    ...(prefsSuiteRunnerBoxArgsLabel ? { boxArgsLabel: prefsSuiteRunnerBoxArgsLabel.value } : {}),
    ...(prefsSuiteRunnerShareRows ? { shares: prefsSuiteRunnerShareRows.read() } : {}),
  });
}

async function saveSuiteRunnerBlock() {
  let res = null;
  try { res = await window.api.suiteRunnerSet(suiteRunnerRecordToSave()); } catch { res = null; }
  if (!res || res.ok !== true) {
    showToast(`Test runner not changed: ${(res && res.error) || 'the change failed'}`, { kind: 'warn' });
    if (res && res.state) prefsSuiteRunnerStatus.textContent = suiteRunnerStatusText(res.state);
    return false;
  }
  if (res.state) renderSuiteRunnerPrefs(res.state);
  else { prefsSuiteRunnerEdited = false; syncTestBoxesUnsaved(); }
  if (res.state && res.state.status === 'starting') {
    setTimeout(() => { if (!prefsOverlay.classList.contains('hidden')) refreshSuiteRunnerPrefs(); }, 1500);
  }
  await syncBoxOfferToRunner();
  return true;
}

async function applyTestBoxSettings() {
  const refused = [];
  if (prefsSuiteRunnerEdited && !(await saveSuiteRunnerBlock())) refused.push(prefsSuiteRunnerBlock);
  if (prefsBoxOfferEdited && !(await saveBoxOfferBlock())) refused.push(prefsBoxOfferBlock);
  return refused;
}

function wireSuiteRunnerPrefs() {
  prefsSuiteRunnerBlock.addEventListener('input', markSuiteRunnerEdited);
  prefsSuiteRunnerBlock.addEventListener('change', markSuiteRunnerEdited);
  if (prefsSuiteRunnerShares) {
    prefsSuiteRunnerShares.addEventListener('click', (e) => { if (e.target && e.target.closest && e.target.closest('button')) markSuiteRunnerEdited(); });
  }
  prefsSuiteRunnerIsolation.addEventListener('change', () => {
    prefsSuiteRunnerNoneNote.classList.toggle('hidden', prefsSuiteRunnerIsolation.value !== 'none');
  });
}

if (prefsSuiteRunnerBlock) wireSuiteRunnerPrefs();
if (prefsBoxOfferApply) prefsBoxOfferApply.addEventListener('click', () => { applyTestBoxSettings(); });

let prefsBoxOfferShown = null;
let prefsBoxOfferEdited = false;

function markBoxOfferEdited() {
  prefsBoxOfferEdited = true;
  syncTestBoxesUnsaved();
}

function boxOfferWindowRow(w) {
  const row = document.createElement('div');
  row.className = 'prefs-row prefs-box-offer-window';
  row.style.marginTop = '4px';
  OFFER_DAY_LETTERS.forEach((letter, day) => {
    const label = document.createElement('label');
    label.className = 'prefs-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.day = String(day);
    box.checked = w.days.includes(day);
    const text = document.createElement('span');
    text.textContent = letter;
    label.append(box, text);
    row.append(label);
  });
  for (const key of ['from', 'to']) {
    const text = document.createElement('span');
    text.textContent = key;
    const input = document.createElement('input');
    input.type = 'time';
    input.dataset.key = key;
    input.value = w[key];
    input.style.flex = 'none';
    row.append(text, input);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'secondary';
  remove.textContent = 'Remove';
  remove.style.flex = 'none';
  remove.addEventListener('click', () => { row.remove(); markBoxOfferEdited(); syncBoxOfferSchedule(); });
  row.append(remove);
  return row;
}

function readBoxOfferSchedule() {
  return [...prefsBoxOfferSchedule.querySelectorAll('.prefs-box-offer-window')].map((row) => ({
    days: [...row.querySelectorAll('input[data-day]')].filter((b) => b.checked).map((b) => Number(b.dataset.day)),
    from: row.querySelector('input[data-key="from"]').value,
    to: row.querySelector('input[data-key="to"]').value,
  }));
}

function syncBoxOfferSchedule() {
  const scheduled = prefsBoxOfferAvailability.value === 'schedule';
  if (scheduled && !prefsBoxOfferSchedule.children.length) {
    prefsBoxOfferSchedule.append(boxOfferWindowRow({ days: [1, 2, 3, 4, 5], from: '22:00', to: '07:00' }));
  }
  prefsBoxOfferSchedule.classList.toggle('hidden', !scheduled);
  prefsBoxOfferScheduleAdd.classList.toggle('hidden', !scheduled || prefsBoxOfferSchedule.children.length >= 8);
}

function boxOfferPeerRow({ name, ticked, note }) {
  const label = document.createElement('label');
  label.className = 'prefs-check';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.dataset.peer = name;
  box.checked = ticked;
  const text = document.createElement('span');
  text.textContent = name;
  label.append(box, text);
  if (note) {
    const hint = document.createElement('span');
    hint.className = 'hint-text';
    hint.textContent = ` (${note})`;
    label.append(hint);
  }
  return label;
}

function syncBoxOfferScope() {
  const run = prefsBoxOfferScope.value === 'run';
  prefsBoxOfferPeersNote.textContent = run ? OFFER_RUN_PEER_NOTE : OFFER_PEER_NOTE;
  prefsBoxOfferRunNote.textContent = run ? offerRunIsolationLine(prefsBoxOfferShown && prefsBoxOfferShown.runner) : '';
  prefsBoxOfferRunNote.classList.toggle('hidden', !run);
  const lines = run ? offerClaimLines(prefsBoxOfferShown && prefsBoxOfferShown.claims) : [];
  prefsBoxOfferClaims.replaceChildren(...lines.map((text) => {
    const row = document.createElement('div');
    row.textContent = text;
    return row;
  }));
  prefsBoxOfferClaims.classList.toggle('hidden', !lines.length);
}

function renderBoxOfferPrefs(st, { keepForm = false } = {}) {
  prefsBoxOfferShown = st;
  if (!keepForm) {
    prefsBoxOfferEdited = false;
    const rec = (st.forced ? st.effective : st.stored) || null;
    prefsBoxOfferEnabled.checked = !!(rec && rec.enabled);
    prefsBoxOfferAvailability.value = rec ? rec.availability : 'always';
    prefsBoxOfferSchedule.replaceChildren(...((rec && rec.schedule) || []).map(boxOfferWindowRow));
    const choices = offerPeerChoices(st.peers, rec);
    prefsBoxOfferPeers.replaceChildren(...choices.map(boxOfferPeerRow));
    if (!choices.length) {
      const none = document.createElement('span');
      none.className = 'hint-text';
      none.dataset.empty = '1';
      none.textContent = 'No peers configured and no node has dialed in.';
      prefsBoxOfferPeers.append(none);
    }
    prefsBoxOfferPeerName.value = '';
    prefsBoxOfferScope.value = rec && rec.scope === 'run' ? 'run' : 'discovery';
  }
  syncBoxOfferScope();
  prefsBoxOfferSelf.textContent = offerSelfLabelLine(st.self);
  prefsBoxOfferFacts.textContent = `This machine would announce: ${ownFactsLine(st.facts)}`;
  prefsBoxOfferStatus.textContent = offerStatusText(st);
  syncBoxOfferSchedule();
  for (const el of prefsBoxOfferBlock.querySelectorAll('input, select, button')) el.disabled = st.forced;
  syncTestBoxesUnsaved();
}

function boxOfferKeepsForm(st) {
  return prefsBoxOfferEdited && !!prefsBoxOfferShown && JSON.stringify(prefsBoxOfferShown.stored) === JSON.stringify(st.stored);
}

async function refreshBoxOfferPrefs() {
  if (!prefsBoxOfferBlock) return;
  if (prefsBoxOfferShown) renderBoxOfferPrefs(prefsBoxOfferShown);
  else for (const el of prefsBoxOfferBlock.querySelectorAll('input, select, button')) el.disabled = true;
  prefsBoxOfferEdited = false;
  let st = null;
  try { st = await window.api.offerGet(); } catch { st = null; }
  if (!st || typeof st.forced !== 'boolean') st = null;
  prefsBoxOfferBlock.classList.toggle('hidden', !st);
  if (st) renderBoxOfferPrefs(st, { keepForm: boxOfferKeepsForm(st) });
}

async function syncBoxOfferToRunner() {
  if (!prefsBoxOfferBlock || !prefsBoxOfferShown) return;
  let st = null;
  try { st = await window.api.offerGet(); } catch { st = null; }
  if (st && typeof st.forced === 'boolean') renderBoxOfferPrefs(st, { keepForm: boxOfferKeepsForm(st) });
}

async function saveBoxOfferBlock() {
  const form = {
    scope: prefsBoxOfferScope.value,
    enabled: prefsBoxOfferEnabled.checked,
    boxes: offerStoredBoxes(prefsBoxOfferShown),
    availability: prefsBoxOfferAvailability.value,
    schedule: readBoxOfferSchedule(),
    peers: [...prefsBoxOfferPeers.querySelectorAll('input[data-peer]')].filter((b) => b.checked).map((b) => b.dataset.peer),
  };
  const problem = offerFormProblem(form);
  if (problem) { showToast(`Offer test boxes not changed: ${problem}`, { kind: 'warn' }); return false; }
  const rec = offerRecordFromForm(form);
  let confirm;
  if (rec.scope === 'run' && rec.enabled) {
    const names = rec.peers.map((p) => p.name);
    let runnerSt = null;
    try { runnerSt = await window.api.suiteRunnerGet(); } catch { runnerSt = null; }
    if (!window.confirm(offerRunConsentText(names, offerRunnerFrom(runnerSt)))) return false;
    confirm = { peers: names };
  }
  let res = null;
  try { res = await window.api.offerSet(rec, confirm); } catch { res = null; }
  if (!res || res.ok !== true) {
    showToast(`Offer test boxes not changed: ${(res && res.error) || 'the change failed'}`, { kind: 'warn' });
    if (res && res.state) renderBoxOfferPrefs(res.state, { keepForm: true });
    return false;
  }
  if (res.state) renderBoxOfferPrefs(res.state);
  else { prefsBoxOfferEdited = false; syncTestBoxesUnsaved(); }
  return true;
}

if (prefsBoxOfferBlock) {
  prefsBoxOfferBlock.addEventListener('input', markBoxOfferEdited);
  prefsBoxOfferBlock.addEventListener('change', markBoxOfferEdited);
  prefsBoxOfferAvailability.addEventListener('change', syncBoxOfferSchedule);
  prefsBoxOfferScope.addEventListener('change', syncBoxOfferScope);
  prefsBoxOfferScheduleAdd.addEventListener('click', () => {
    prefsBoxOfferSchedule.append(boxOfferWindowRow({ days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' }));
    markBoxOfferEdited();
    syncBoxOfferSchedule();
  });
  const addBoxOfferPeer = () => {
    const boxes = [...prefsBoxOfferPeers.querySelectorAll('input[data-peer]')];
    const add = offerPeerNameToAdd(prefsBoxOfferPeerName.value, boxes.map((b) => b.dataset.peer));
    if (add.error) { showToast(`Name not added: ${add.error}`, { kind: 'warn' }); return; }
    prefsBoxOfferPeerName.value = '';
    if (add.duplicate) {
      for (const b of boxes) if (b.dataset.peer === add.name) b.checked = true;
      return;
    }
    for (const el of prefsBoxOfferPeers.querySelectorAll('[data-empty]')) el.remove();
    prefsBoxOfferPeers.append(boxOfferPeerRow({ name: add.name, ticked: true, note: null }));
  };
  prefsBoxOfferPeerAdd.addEventListener('click', addBoxOfferPeer);
  prefsBoxOfferPeerName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addBoxOfferPeer(); }
  });
  window.api.onOffersChanged(async () => {
    if (prefsOverlay.classList.contains('hidden') || !prefsBoxOfferShown) return;
    let st = null;
    try { st = await window.api.offerGet(); } catch { return; }
    if (st && JSON.stringify(st.stored) !== JSON.stringify(prefsBoxOfferShown.stored)) renderBoxOfferPrefs(st);
  });
}

prefsRemoteTokenSave.addEventListener('click', () => {
  const v = prefsRemoteToken.value.trim();
  if (!v) { showToast('Paste a token first (use Clear to remove).', { kind: 'warn' }); return; }
  saveRemoteToken(v);
});
prefsRemoteTokenClear.addEventListener('click', () => saveRemoteToken(''));

window.api.onRequestOpenPreferences(() => openPrefs());

function openHelp(name, slug) { openHelpPanel(name || null, slug || null); }
window.api.onRequestOpenHelp((name, slug) => openHelp(name, slug));


const argsOverlay = document.getElementById('args-overlay');
const argsInput = document.getElementById('args-input');
const argsModel = document.getElementById('args-model');
const argsModelRow = document.getElementById('args-model-row');
const argsEffort = document.getElementById('args-effort');
const argsEffortRow = document.getElementById('args-effort-row');
const argsTarget = document.getElementById('args-target');
const argsRestart = document.getElementById('args-restart');
const argsStreamIoRow = document.getElementById('args-stream-io-row');
const argsStreamIo = document.getElementById('args-stream-io');
const argsNoWireRow = document.getElementById('args-no-wire-row');
const argsNoWire = document.getElementById('args-no-wire');
const argsProxyRow = document.getElementById('args-proxy-row');
const argsProxyMode = document.getElementById('args-proxy-mode');
const argsProxyUrl = document.getElementById('args-proxy-url');
const argsPromptRow = document.getElementById('args-prompt-row');
const argsSystemPrompt = document.getElementById('args-system-prompt');
const argsAppendRow = document.getElementById('args-append-row');
const argsAppendList = document.getElementById('args-append-list');
const argsAppendSection = document.getElementById('args-append-section');
const argsAgentsRow = document.getElementById('args-agents-row');
const argsAgentsList = document.getElementById('args-agents-list');
const argsBuiltinsList = document.getElementById('args-builtins-list');
const argsToolsRow = document.getElementById('args-tools-row');
const argsToolsList = document.getElementById('args-tools-list');
const argsToolsSection = document.getElementById('args-tools-section');
const argsOtherSection = document.getElementById('args-other-section');
const argsIntentsList = document.getElementById('args-intents-list');
const argsIntentsSection = document.getElementById('args-intents-section');
const argsPluginList = document.getElementById('args-plugin-list');
const argsPluginsSection = document.getElementById('args-plugins-section');
function argsSeat() {
  if (argsEditingSource) return null;
  if (argsPluginsSection.style.display === 'none') return { plugins: argsPluginsPersisted };
  const ticked = collectPluginChecklist(argsPluginList);
  const carried = pluginsForUnlistedPlugins(argsPluginsPersisted, argsPluginsRendered);
  return { plugins: mergePlugins(ticked, carried) };
}

if (argsPluginList) {
  argsPluginList.addEventListener('change', async () => {
    const checked = collectIntentChecklist(argsIntentsList);
    setIntentCatalogCache((await window.api.getIntentCatalog(argsEditingName, collectPluginChecklist(argsPluginList))) || []);
    renderIntentChecklist(argsIntentsList, checked, argsGrantable ? new Set(collectMayGrant(argsIntentsList)) : null);
    const seat = argsSeat();
    repaintBundleSections(argsAgentsList, 'agents', seat);
    if (argsInjectSkillsSection.style.display !== 'none') {
      repaintBundleSections(argsInjectSkillsList, 'skills', seat);
    }
    repaintBundleSections(argsAppendList, 'prompts/append', seat,
      appendRepaintTicks(argsAppendList, argsAppendPersisted));
    fillSystemPromptSelect(argsSystemPrompt, argsSystemPrompt.value, seat);
  });
}
const argsExecList = document.getElementById('args-exec-list');
const argsExecSection = document.getElementById('args-exec-section');
const argsMcpList = document.getElementById('args-mcp-list');
const argsMcpSection = document.getElementById('args-mcp-section');
const argsSkillsRow = document.getElementById('args-skills-row');
const argsSkillsList = document.getElementById('args-skills-list');
const argsSkillsSection = document.getElementById('args-skills-section');
const argsInjectSkillsSection = document.getElementById('args-inject-skills-section');
const argsInjectSkillsList = document.getElementById('args-inject-skills-list');
const argsEnvSection = document.getElementById('args-env-section');
const argsEnv = document.getElementById('args-env');
const argsEnvHint = document.getElementById('args-env-hint');
const argsAccount = document.getElementById('args-account');
const argsAccountRow = document.getElementById('args-account-row');
let argsAccounts = null;
if (argsEnv) argsEnv.addEventListener('input', () => renderEnvHint(argsEnv, argsEnvHint));
let argsAccountKey = ACCOUNT_ENV_KEY;
bindAccountSelect(argsAccount, argsEnv, () => argsAccounts, () => argsAccountKey);
wireBulkToggles(argsToolsRow, argsToolsList);
wireBulkToggles(argsSkillsRow, argsSkillsList);
let argsEditingName = null;
let argsEditingSource = null;
// Scoped-checklist Save inputs for the args-dialog agents list: persisted set,
// rendered (in-scope) names, and auto-included names — so save reconciles instead
// of dropping an out-of-scope persisted agent (and never persists an auto one).
let argsAgentsPersisted = [];
let argsAgentsRendered = [];
let argsAgentsAuto = [];
let argsAppendPersisted = [];
let argsAppendRendered = [];
let argsPluginsPersisted = null;
let argsPluginsRendered = [];
let argsExecPersisted = [];
let argsGrantable = null;
let argsExecRendered = [];
let argsMcpPersisted = [];
let argsMcpRendered = [];
let argsBuiltinsPersisted = [];
let argsBuiltinsRendered = [];
let argsToolsPersisted = [];
let argsToolsRendered = [];
let argsSkillsDisabledPersisted = [];
let argsSkillsInjectPersisted = [];
let argsSkillsInjectRendered = [];
let argsSkillsInjectAuto = [];

argsProxyMode.addEventListener('change', () => {
  argsProxyUrl.style.display = argsProxyMode.value === 'custom' ? '' : 'none';
  if (argsProxyMode.value === 'custom') argsProxyUrl.focus();
});

async function openArgsDialog(name, argsSource = null) {
  let res, settings, promptLib, agentLib, skillCatalog = null;
  if (argsSource) {
    const r = await argsSource.fetch();
    if (!r || !r.ok) { alert(r && r.error ? r.error : 'Session not found.'); return; }
    ({ res, settings, promptLib, agentLib, skillCatalog } = r);
  } else {
    let sc;
    [res, settings, promptLib, sc] = await Promise.all([
      window.api.getSessionArgs(name),
      window.api.getSettings(),
      window.api.listPrompts(),
      window.api.getSkillCatalog(name),
    ]);
    if (!res || !res.ok) { alert('Session not found in persistence.'); return; }
    agentLib = res.agentCatalog || [];
    skillCatalog = (sc && sc.ok) ? sc : null;
  }
  argsEditingSource = argsSource;
  setAgentLibCache(agentLib || []);
  setPromptLibCache(libraryPromptCache(promptLib));
  argsEditingName = name;
  argsTarget.textContent = `${name} (${res.type}) — new settings apply on next spawn.`;
  {
    const { model, rest } = splitModelArg(res.extraArgs || []);
    argsModel.value = model;
    argsInput.value = formatArgs(rest);
  }
  if (argsEffort) fillEffort(argsEffort, res.type, (typeof res.effort === 'string' && res.effort) || '');
  const isAgent = isAgentType(res.type);
  if (argsModelRow) argsModelRow.style.display = isAgent ? '' : 'none';
  if (argsEffortRow) argsEffortRow.style.display = (isAgent && !argsSource) ? '' : 'none';
  argsProxyRow.style.display = isAgent ? '' : 'none';
  setProxyControls(argsProxyMode, argsProxyUrl, res.proxy, settings?.lastCustomProxyUrl || settings?.proxyUrl);
  labelProxyDefault(argsProxyMode, settings);
  argsPromptRow.style.display = isAgent ? '' : 'none';
  argsAppendRow.style.display = isAgent ? '' : 'none';
  argsAppendSection.style.display = isAgent ? '' : 'none';
  const caps = capsFor(res.type);
  const ioEditable = caps.streamIo && !argsSource;
  if (argsStreamIoRow) argsStreamIoRow.style.display = ioEditable ? '' : 'none';
  if (argsStreamIo) argsStreamIo.checked = ioEditable && res.io === 'stream';
  const noWireEditable = caps.noWire && !argsSource;
  if (argsNoWireRow) argsNoWireRow.style.display = noWireEditable ? '' : 'none';
  if (argsNoWire) argsNoWire.checked = noWireEditable && res.noWire === true;
  argsAccountRow.style.display = caps.accounts ? '' : 'none';
  argsAccountKey = accountEnvKey(res.type);
  argsAgentsRow.style.display = caps.agents ? '' : 'none';
  argsOtherSection.style.display = caps.agents ? '' : 'none';
  // Hidden on a PEER row as exec is: the peer save omits `plugins`, so a section
  // drawn there takes an untick and silently discards it.
  const isPluginsEditable = caps.plugins && !argsSource;
  argsPluginsSection.style.display = isPluginsEditable ? '' : 'none';
  setPluginCatalogCache((await window.api.pluginCatalog()) || []);
  argsPluginsPersisted = Array.isArray(res.plugins) ? res.plugins : null;
  argsPluginsRendered = getPluginCatalogCache().map((pl) => String(pl.id));
  renderPluginChecklist(argsPluginList, res.plugins);
  fillSystemPromptSelect(argsSystemPrompt, res.systemPromptFile || '', argsSeat());
  const argsTeamAppendRows = res.team
    ? (promptLib || []).filter((p) => p && p.kind === 'append' && p.team === res.team)
    : [];
  renderAppendChecklist(argsAppendList, new Set(res.appendPromptFiles || []), argsSeat(), argsTeamAppendRows);
  argsAppendPersisted = res.appendPromptFiles || [];
  argsAppendRendered = [...getPromptLibCache().append.map((p) => p.name), ...argsTeamAppendRows.map((r) => r.name)];
  const argsAuto = new Set(autoEnabledFor(agentLib || [], name));
  renderAgentChecklist(argsAgentsList, new Set(res.agents || []), argsAuto, argsSeat());
  argsAgentsPersisted = res.agents || [];
  argsAgentsRendered = (agentLib || []).map((a) => a.name);
  argsAgentsAuto = [...argsAuto];
  argsBuiltinsPersisted = res.denyBuiltins || [];
  argsBuiltinsRendered = renderBuiltinChecklist(argsBuiltinsList, new Set(res.denyBuiltins || []));
  argsToolsRow.style.display = caps.tools ? '' : 'none';
  argsToolsSection.style.display = caps.tools ? '' : 'none';
  setClaudeToolsCache(toolListFor(settings, res.type));
  argsToolsPersisted = res.disabledTools || [];
  argsToolsRendered = renderToolChecklist(argsToolsList, new Set(res.disabledTools || []), res.effectiveTools || {});
  argsIntentsSection.style.display = isAgent ? '' : 'none';
  // Keyed on the list this dialog just painted: the override is what makes a
  // live untick repaint the verbs.
  setIntentCatalogCache((await window.api.getIntentCatalog(name, collectPluginChecklist(argsPluginList))) || []);
  const isExecEditable = isAgent && !argsSource;
  const grantableRes = isExecEditable ? await window.api.getSessionGrantable(name) : null;
  argsGrantable = grantableRes && grantableRes.ok ? grantableRes.grantable : null;
  renderIntentChecklist(argsIntentsList, res.intents, argsGrantable ? new Set(argsGrantable.intents) : null);
  argsExecSection.style.display = isExecEditable ? '' : 'none';
  if (isExecEditable) {
    setExecLibCache((await window.api.listExecCommands({ session: name })) || []);
    argsExecPersisted = res.execCommands || [];
    argsExecRendered = renderExecChecklist(argsExecList, new Set(res.execCommands || []), argsGrantable ? new Set(argsGrantable.execCommands) : null);
    if (argsGrantable) renderMayGrantFlags(argsExecList, argsGrantable.flags);
  }
  argsMcpSection.style.display = isExecEditable ? '' : 'none';
  if (isExecEditable) {
    const { lib, readiness } = await mcpChecklistData(currentWorkspaceId);
    setMcpLibCache(lib);
    argsMcpPersisted = res.mcpServers || [];
    argsMcpRendered = renderMcpChecklist(argsMcpList, new Set(res.mcpServers || []), { cli: res.type, readiness });
  }
  const isSkillsEditable = (caps.injectSkills || caps.skillRoster) && !!skillCatalog;
  argsSkillsSection.style.display = isSkillsEditable ? '' : 'none';
  argsSkillsRow.style.display = (isSkillsEditable && caps.skillRoster) ? '' : 'none';
  if (isSkillsEditable) {
    const sc = skillCatalog;
    argsSkillsDisabledPersisted = sc.disabledSkills || [];
    if (caps.skillRoster) {
      const offSet = skillOffSetFor(sc.names || [], applySkillAliases(
        sc.allOff ? ['*', ...(sc.disabledSkills || [])] : (sc.disabledSkills || []), sc.aliases));
      renderSkillChecklist(argsSkillsList, sc.names || [], offSet,
        sc.effective || {}, { skillsLocked: sc.skillsLocked, canReenable: sc.canReenable, outOfScope: sc.outOfScope });
    }
    setSkillLibCache(sc.skillLib || []);
    const seat = argsSeat();
    if (caps.injectSkills && ((sc.skillLib || []).length || (seat && bundleSectionsOf('skills').length))) {
      const auto = skillAutoSet(sc.skillLib, name);
      renderInjectChecklist(argsInjectSkillsList, new Set(sc.injectSkills || []), auto, seat);
      argsSkillsInjectPersisted = sc.injectSkills || [];
      argsSkillsInjectRendered = (sc.skillLib || []).map((s) => s.name);
      argsSkillsInjectAuto = [...auto];
      argsInjectSkillsSection.style.display = '';
    } else {
      argsInjectSkillsSection.style.display = 'none';
      argsSkillsInjectPersisted = []; argsSkillsInjectRendered = []; argsSkillsInjectAuto = [];
    }
  }
  const isEnvEditable = !argsSource;
  argsEnvSection.style.display = isEnvEditable ? '' : 'none';
  if (isEnvEditable) {
    argsEnv.value = formatEnvLines(res.env || {});
    renderEnvHint(argsEnv, argsEnvHint);
    argsAccounts = await fetchAccounts();
    paintAccountSelect(argsAccount, argsEnv.value, argsAccounts, argsAccountKey);
  } else {
    argsEnv.value = '';
    renderEnvHint(argsEnv, argsEnvHint);
  }
  for (const sec of [argsAppendSection, argsToolsSection, argsOtherSection, argsSkillsSection, argsExecSection, argsMcpSection, argsIntentsSection, argsEnvSection]) sec.open = false;
  argsRestart.checked = false;
  argsOverlay.classList.remove('hidden');
  setTimeout(() => argsInput.focus(), 50);
}

function closeArgsDialog() {
  argsOverlay.classList.add('hidden');
  argsEditingName = null;
  argsEditingSource = null;
}

document.getElementById('btn-args-cancel').addEventListener('click', closeArgsDialog);
argsOverlay.addEventListener('mousedown', (e) => { if (e.target === argsOverlay) closeArgsDialog(); });
document.getElementById('btn-args-save').addEventListener('click', async () => {
  if (!argsEditingName) return closeArgsDialog();
  const parsed = withModelArg(parseArgs(argsInput.value || ''), argsModel.value);
  const effort = (!argsEffortRow || argsEffortRow.style.display === 'none' || !argsEffort)
    ? undefined : argsEffort.value.trim();
  const restart = argsRestart.checked;
  const proxy = argsProxyRow.style.display === 'none'
    ? null : proxyValueFromControls(argsProxyMode, argsProxyUrl);
  const promptsHidden = argsPromptRow.style.display === 'none';
  const systemPromptFile = promptsHidden ? null : (argsSystemPrompt.value || null);
  const appendPromptFiles = promptsHidden ? []
    : mergeUnrendered(argsAppendPersisted, argsAppendRendered, collectAppendChecklist(argsAppendList));
  const agents = argsAgentsRow.style.display === 'none' ? [] : reconcilePartialSelection(
    argsAgentsPersisted, argsAgentsRendered, collectAgentChecklist(argsAgentsList), argsAgentsAuto);
  const denyBuiltins = argsAgentsRow.style.display === 'none'
    ? [] : mergeLists(collectBuiltinChecklist(argsBuiltinsList), unlistedOf(argsBuiltinsPersisted, argsBuiltinsRendered));
  const disabledTools = argsToolsRow.style.display === 'none'
    ? [] : mergeLists(collectToolChecklist(argsToolsList), [...unlistedOf(argsToolsPersisted, argsToolsRendered), ...keptLockedOf(argsToolsPersisted, argsToolsList)]);
  // null here reaches session-args as an explicit clear of the allowlist; a hidden section must send undefined (untouched), as plugins below.
  const intents = argsIntentsSection.style.display === 'none' ? undefined : collectIntentChecklist(argsIntentsList);
  // plugins: undefined = "untouched", never []: a hidden section or a checklist that drew
  // no rows is an absence of options, not the operator's answer.
  const plugins = (argsPluginsSection.style.display === 'none' || !argsPluginsRendered.length)
    ? undefined
    : mergePlugins(collectPluginChecklist(argsPluginList),
      pluginsForUnlistedPlugins(argsPluginsPersisted, argsPluginsRendered));
  const execCommandsGrant = argsExecSection.style.display === 'none'
    ? undefined : mergeLists(collectExecChecklist(argsExecList), unlistedOf(argsExecPersisted, argsExecRendered));
  const mayGrantShown = (list) => Array.from(list.querySelectorAll('input.may-grant')).map((cb) => cb.value);
  const grantableNext = (argsExecSection.style.display === 'none' || !argsGrantable) ? undefined : {
    execCommands: mergeLists(collectMayGrant(argsExecList), unlistedOf(argsGrantable.execCommands, mayGrantShown(argsExecList))),
    intents: mergeLists(collectMayGrant(argsIntentsList), unlistedOf(argsGrantable.intents, mayGrantShown(argsIntentsList))),
    flags: collectMayGrant(argsExecList, 'may-grant-flags'),
  };
  const mcpServers = argsMcpSection.style.display === 'none'
    ? undefined : mergeLists(collectMcpChecklist(argsMcpList), unlistedOf(argsMcpPersisted, argsMcpRendered));
  const io = (!argsStreamIoRow || argsStreamIoRow.style.display === 'none' || !argsStreamIo)
    ? undefined : (argsStreamIo.checked ? 'stream' : 'pty');
  const noWire = (!argsNoWireRow || argsNoWireRow.style.display === 'none' || !argsNoWire)
    ? undefined : argsNoWire.checked;
  // LOCAL-only: a hidden section (peer row) leaves env untouched via `undefined`. Locally the
  // dialog OWNS env — an empty box is {}, a real clear, not a no-op.
  const env = argsEnvSection.style.display === 'none'
    ? undefined
    : parseEnvLines(argsEnv.value || '').env;
  const skillsShown = argsSkillsSection.style.display !== 'none';
  const disabledSkills = !skillsShown
    ? undefined
    : (argsSkillsRow.style.display === 'none'
      ? argsSkillsDisabledPersisted
      : collectSkillChecklist(argsSkillsList));
  const injectSkills = !skillsShown || argsInjectSkillsSection.style.display === 'none'
    ? undefined
    : reconcilePartialSelection(argsSkillsInjectPersisted, argsSkillsInjectRendered,
        collectInjectChecklist(argsInjectSkillsList), argsSkillsInjectAuto);
  const name = argsEditingName;
  const source = argsEditingSource;
  const existing = sessionList.querySelector(`[data-name="${CSS.escape(name)}"]`);
  const snap = rowSnapshot(name, existing);
  const snapAccount = env === undefined
    ? accountOfRow(name)
    : accountFromEnv(formatEnvLines(env), argsAccounts || [], argsAccountKey);
  closeArgsDialog();
  // systemPrompt (legacy inline) passes undefined so a pre-library inline body
  // survives.
  const res = source
    ? await source.save({
            // Peer save NEVER carries execCommands: the key is omitted entirely (not even []),
            // so a peer edit cannot clear the box's grants. Skills DO travel, and the peer source
            // fresh-restarts on apply-now — a resume wouldn't re-read the roster.
        extraArgs: parsed, restart, proxy, systemPrompt: undefined, agents, denyBuiltins,
        disabledTools, disabledSkills, injectSkills, systemPromptFile, appendPromptFiles, intents,
      })
    : await setArgsOrFailRow(name, snap, restart, [parsed, restart, proxy, undefined, agents, denyBuiltins, disabledTools, disabledSkills, injectSkills, systemPromptFile, appendPromptFiles, intents, execCommandsGrant, env, plugins, io, effort, mcpServers, noWire]);
  if (!res || !res.ok) {
    alert(`Save settings failed: ${res && res.error ? res.error : 'unknown error'}`);
    return;
  }
  if (!source && grantableNext) {
    const gr = await window.api.setSessionGrantable(name, grantableNext);
    if (!gr || !gr.ok) alert(`Update may-grant failed: ${gr && gr.error ? gr.error : 'unknown error'}`);
  }
  if (!source) refreshSeatMcp(name);
  if (res.restarted) {
    if (source) source.onRestarted();
    else if (snap.type) {
      rebuildLiveRow(name, { ...snap, account: snapAccount, noWire: noWire !== undefined ? noWire : snap.noWire, effort: effort !== undefined ? effort || null : snap.effort }, { io: res.io, backend: res.backend, noWire: res.noWire });
      switchSession(name);
    }
  } else if (res.asleep && restart) {
    showToast('Saved. This seat is asleep; the change applies when it next wakes.', { duration: 10000, name });
  }
});


function openNodeFileBeside(filePath, opts) {
  return openNodeFile(filePath, {
    activeSession,
    isLocalSession: (n) => { const s = sessions.get(n); return !!s && !s.peer; },
    openFilePeek, showToast,
  }, opts);
}

if (window.__CLODEX_WEB__) window.__CLODEX_OPEN_NODE_FILE__ = openNodeFileBeside;

({ refreshTemplatesList: templatesDrawerRefresh,
  closePromptEditor, closeAgentEditor, closeSkillEditor, closeExecEditor, closeMcpEditor,
  openTeamTemplate: templatesDrawerOpenTeam } = initLibraryDrawers({
  getActiveSession: () => activeSession,
  setAgentLibCache, setSkillLibCache,
  openTemplateEditor,
  showToast,
  bundleSectionsOf,
  refreshPluginCatalog: async () => {
    try { setPluginCatalogCache((await window.api.pluginCatalog()) || []); } catch {}
  },
  getActiveCwd: () => {
    const row = activeSession ? sessionList.querySelector(`[data-name="${CSS.escape(activeSession)}"]`) : null;
    return (row && row.dataset.cwd) || '';
  },
  openEnvPreferences: () => openPrefs('env'),
  openFile: openNodeFileBeside,
}));


function mountRestoredSession(entry) {
  markSeatIo(entry.name, entry.io);
  markSeatVoice(entry.name, entry.voice);
  const { terminal, fitAddon, echoRewrite } = createTerminal(entry.name);
  addSessionToSidebar(entry.name, entry.type, entry.cwd, entry.label, entry.backend || null, entry.team || null, entry.noWire === true, null, entry.fixFor || null);
  markSeatEffort(entry.name, entry.effort);
  refreshSeatMcp(entry.name);
  markSeatPosture(entry.name, entry.posture);
  if (entry.createdAt) sidebarMeta.set(entry.name, { ...(sidebarMeta.get(entry.name) || {}), createdAt: entry.createdAt });
  const item = sessionList.querySelector(`[data-name="${CSS.escape(entry.name)}"]`);
  if (item) {
    if (entry.activity) {
      item.dataset.activity = entry.activity;
      if (entry.activity === 'thinking') item.dataset.thinkingSince = String(Date.now());
    }
    if (entry.attention) {
      item.dataset.attention = entry.attention.kind;
      item.dataset.attentionMsg = entry.attention.message || '';
    }
    if (entry.compacting) applyCompacting(item, entry.compacting);
    applyTicketBadge(entry.name, entry.ticket || null, entry.ticketStep);
  }
  if (terminal) {
    try {
      fitAddon.fit();
      window.api.resizeSession(entry.name, terminal.cols, terminal.rows);
    } catch {}
    if (entry.replay) terminal.write(echoRewrite(entry.replay));
  }
  if (typeof entry.ctx === 'number') { ctxPct.set(entry.name, entry.ctx); applyCtxBadge(entry.name, entry.ctx); }
  if (typeof entry.ctxTok === 'number' && typeof entry.ctxSize === 'number' && entry.ctxSize > 0) {
    ctxTokens.set(entry.name, { used: entry.ctxTok, size: entry.ctxSize, cost: typeof entry.ctxCost === 'number' ? entry.ctxCost : null, model: entry.ctxModel || null });
  }
  if (entry.proxy) { proxyState.set(entry.name, { payload: entry.proxy, at: proxyReceivedAt(entry.proxy) }); applyWarmBadge(entry.name); }
  if (typeof entry.pendingCount === 'number') applyPendingBadge(entry.name, entry.pendingCount);
}

window.api.onSessionMovedOut(({ name }) => {
  removeSession(name, { keepPersisted: true });
  refreshSidebarView();
});

window.api.onSessionMovedIn((entry) => {
  if (!entry || !entry.name) return;
  markSeatIo(entry.name, entry.io);
  if (entry.archived) addArchivedSessionToSidebar(entry);
  else if (entry.exited) addExitedSessionToSidebar(entry);
  else mountRestoredSession(entry);
  refreshSidebarView();
});

(async function restoreSessions() {
  try {
    await terminalWebglReady;
    const restored = await window.api.restoreSessions();
    if (!restored || restored.length === 0) { initSidebarView(); return; }

    let firstHealthy = null;
    for (const entry of restored) {
      markSeatIo(entry.name, entry.io);
      if (entry.archived) {
        addArchivedSessionToSidebar(entry);
        continue;
      }
      if (entry.exited) {
        addExitedSessionToSidebar(entry);
        continue;
      }
      if (entry.failed) {
        addFailedSessionToSidebar(entry);
        continue;
      }
      mountRestoredSession(entry);
      if (!firstHealthy) firstHealthy = entry.name;
    }
    paintEmptyState();
    let view = null;
    try {
      const res = await window.api.getSidebarView();
      if (res && res.ok && res.view) view = res.view;
    } catch {}
    const remembered = view && view.activeSession;
    const target = remembered && sessions.has(remembered) ? remembered : firstHealthy;
    if (target) switchSession(target);
    initSidebarView();
  } finally {
    document.body.classList.add('sessions-restored');
    if (window.__CLODEX_AFTER_RESTORE__) window.__CLODEX_AFTER_RESTORE__(workspaceNamed, startWorkspaceRename);
  }
})();

async function maybeFirstRunSetup() {
  try {
    if (!document.hasFocus()) return false;
    const state = await window.api.getSetupState();
    if (!state || state.done !== false) return false;
    openSetupDialog({});
    return true;
  } catch { return false; }
}

// Opt-in startup discovery. Window gate: every restored workspace window loads this same
// script, so without the document.hasFocus() check all of them pop the picker at once.
(async function maybeDiscoverOnStartup() {
  try {
    if (await maybeFirstRunSetup()) return;
    if (!document.hasFocus()) return;
    const s = await window.api.getSettings();
    if (!s || !s.discoverOnStartup) return;
    await new Promise((r) => setTimeout(r, 1500));
    // Re-check focus after the settle delay — the operator may have clicked into
    // another window meanwhile; don't steal focus with an unexpected modal.
    if (!document.hasFocus()) return;
    const res = await window.api.discoverSessions({});
    const disk = (res && res.disk) || [];
    if (!disk.length) return;
    renderDiscovery(res);
    discoveryOverlay.classList.remove('hidden');
  } catch {}
})();
