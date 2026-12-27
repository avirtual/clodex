# Web UI parity: every `__CLODEX_WEB__` gate in the renderer

Ruling (Bogdan, 2026-09-26): the web UI and the desktop app may differ only where the browser genuinely cannot do something — no local filesystem paths, no `window.require`, no native dialogs or menus, no host clipboard image. A gate without such a reason is a defect.

One row per gate site, in source order. Symbols, not line numbers; `test/web-parity-note.test.js` holds the rows to the sites.

| file | symbol | what differs on web | verdict |
|---|---|---|---|
| renderer/renderer.js | `webDrafts` | text typed and not yet sent is saved to `sessionStorage` on `pagehide` and put back by the next load | KEPT: substitute — the web page reloads itself on a reconnect; the desktop window never reloads, so it never loses the text |
| renderer/renderer.js | `webSpeech` | spoken replies come from this browser's on-device voice; the Preferences tick, voice and speed are held by the browser and never sent to the node | KEPT: substitute — the node's `say` plays in the node's room, not where the page is |
| renderer/popovers/voice-popover.js | `readSpeakSettings` | the 🎤 popover has no spoken-reply rows | KEPT: substitute — they write the node's own speaker settings, which speak nothing while its page is served; the page's rows are in Preferences |
| renderer/renderer.js | `assistantConsole` | the Assistant's Backend control, the Switch to API account button and the Turn off row are not built | KEPT: host refuses — `opAssistant:setConfig` takes `backend` from the desktop surface only: it chooses which account pays; the Turn off row is absent on the web because the web host builds no Assistant channels |
| renderer/renderer.js | `updateWindowTitle` | tab title carries the attention count | KEPT: substitute — the desktop window hides its title bar (`titleBarStyle: 'hiddenInset'`), so only a browser tab ever shows the title |
| renderer/renderer.js | `pasteStripped` | a stream-composer paste with no clipboard items toasts that the browser withheld the image and points at the paperclip | KEPT: inability — a browser may hand the page an empty clipboard for an image paste; desktop always gets the items |
| renderer/renderer.js | `composerEl` | an image paste into the pty composer uploads the image to the host and hands the seat its file path instead of sending Ctrl-V | KEPT: inability — Ctrl-V makes the CLI read the HOST's clipboard, not the browser's, so the web paste uploads and the seat gets the path |
| renderer/renderer.js | `terminalContainer` | on an agent seat a dropped file is uploaded to the seat (composer view attaches it, terminal view types the uploaded path at the prompt); a shell or peer seat shows a toast | KEPT: inability — no `webUtils.getPathForFile`, a browser never exposes a dropped file's path |
| renderer/renderer.js | `webNotifier` | attention on a seat with a row raises a browser `Notification` while the tab is unfocused; a click brings the page forward and opens Requests | KEPT: substitute — desktop notifies through the main process `notifyOS`, which cannot reach a browser |
| renderer/renderer.js | `updateWindowTitle` | attention change repaints the tab title badge | KEPT: substitute — same as the first row |
| renderer/renderer.js | `activatePluginRenderer` | asks `renderer.info` for the renderer module's source text | KEPT: inability — no `window.require`, the module is evaluated from source |
| renderer/renderer.js | `requirePluginRenderer` | never falls back to `window.require` | KEPT: inability — no `window.require` |
| renderer/renderer.js | `canOpenWirescope` | the run bar's wirescope link, the per-turn links, the cache popover's "Open navigator" and the cost popover's "Open full dashboard" are left out when a click would be refused: no route to the node's proxy, or a proxy address on the node's own loopback | KEPT: inability — the proxy listens on the node's loopback; the desktop opens it on the same machine |
| renderer/renderer.js | `webNotifier` | a shout raises a browser `Notification`, and so does a `needs you` record for a seat with no row on the page while the tab is unfocused; a click brings the page forward and opens Requests; a dm raises none | KEPT: substitute — same as the attention row |
| renderer/renderer.js | `altChordAction` | Alt chords stand in for the Cmd shortcuts (Alt+T for Cmd+T) | KEPT: inability — the browser reserves Cmd+T/W/1-9 for its own tabs |
| renderer/renderer.js | `webNotifier` | asks for Notification permission on the first gesture | KEPT: inability — browser notifications need a permission grant, Electron's do not |
| renderer/renderer.js | `renderPluginsDialog` | a plugin row's switch is disabled, and Retry, Unregister, Update… and Remove are absent | KEPT: host refuses — `plugin:setEnabled` is not registered on the web host and the others are in `HOST_DESKTOP_ONLY`: a plugin runs inside the host's main process, so changing one is the desktop operator's call |
| renderer/renderer.js | `pluginsRegisterBtn` | Register Plugin… is hidden | KEPT: host refuses — `plugins.validateCandidate`/`plugins.register` are in `HOST_DESKTOP_ONLY` (they load code from a caller-named host path); the folder picker itself works on web as a typed-path dialog |
| renderer/renderer.js | `pluginsRegisterBtn` | Browse the Clodex library…, Install from GitHub… and Re-scan are hidden | KEPT: host refuses — same as the plugin rows above |
| renderer/renderer.js | `warningText` | install warning says the code runs on the host the browser is connected to | KEPT: wording — the browser need not be on the host |
| renderer/renderer.js | `warningText` | update warning, same wording | KEPT: wording — same as the row above |
| renderer/renderer.js | `showPluginsFolderListing` | Reveal lists the folder in-app instead of opening Finder | KEPT: inability — a browser has no file manager to show a host path in; on web `file:reveal` only toasts |
| renderer/renderer.js | `revealBtn` | the Open Plugins Folder button reads Show Plugins Folder and opens the listing in the row above | KEPT: substitute — a browser cannot open the node's file manager |
| renderer/renderer.js | `applySandboxRunning` | the sandbox dialog's Open in browser link is hidden, as is the Peers list's open-box button (renderer/peers-ui.js) | KEPT: inability — the box listens on the node's loopback, which a remote browser cannot reach; the handler refuses a caller off the desktop |
| renderer/renderer.js | `openNodeFileBeside` | View ▸ Open Log File shows the newest part of the node's log beside the selected local session, read-only; it is absent when the welcome frame names no log | KEPT: substitute — the desktop opens the file with the OS (`shell.openPath`, app-menus.js), which a browser cannot do |
| renderer/term-tab.js | `backendNow` | the Terminal tab is not offered for a seat that runs on a peer | KEPT: the web host registers no `peer:wterm*` handler (`enableDrawerServices` is off) |
| renderer/library-drawers.js | `revealBundle` | a read-only plugin entry reads View file, opens in the side panel and closes its library drawer; the unreadable-file alert says to edit the file on the node | KEPT: substitute — a browser has no file manager |
| renderer/side-pane.js | `isWeb` | the flag itself | KEPT: declaration of the rows below |
| renderer/side-pane.js | `showOpen` | file tabs hide Open | KEPT: inability — a browser has no default app to open a host path with; on web `file:open` only toasts |
| renderer/side-pane.js | `exportFile` | Save… downloads a Blob and Open shows it in a new tab (a blocked pop-up falls back to the download with a warn toast), instead of `file:saveBytes` / `file:openBytes` | KEPT: inability — those handlers write and open on the host desktop, not the browser's machine |
| renderer/dock.js | `isWeb` | the flag itself | KEPT: declaration of the three rows below |
| renderer/dock.js | `onScreen` | the dock opens at any viewport width | KEPT: layout — narrow viewports get a sheet instead of hiding the dock |
| renderer/dock.js | `render` | a narrow viewport shows the dock as a sheet | KEPT: layout |
| renderer/dock.js | `sidePaneFits` | no "widen the window" toast | KEPT: layout — the sheet row above replaces it |

Removed (the gate is gone, so the rows above no longer carry it):

- renderer/renderer.js, sandbox dialog `sbWorkdirPick` / `sbMountsAdd`: Choose… (working directory) and Add Folder… (mounts) were hidden on web. `selectDirectory` is served on web as a typed-path dialog, checked on the host, as new-session Browse already uses.
- renderer/renderer.js, `dmRoute` and `messagesDialog`: the web page had no Messages view and its IPC traffic log drew every dm. The `messages:*` channels now answer a web connection that can write to terminals (docs/messaging.md, "Who can reach it"), so the view and the traffic-log rule are the desktop's.
- renderer/inbox-drawer.js `askControl` and renderer/popovers/team-roles-popover.js `leadExecInput`: Handled and Reopen and the lead exec grants checkbox were hidden on web. Their channels now answer a web connection that can write to terminals.
