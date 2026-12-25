// peer-wiring.js — outbound peer-manager + tunnel-manager reconciliation and the
// persisted-attachment/control helpers, extracted verbatim from main.js (M5).
// createPeerWiring(deps) returns the five functions; main.js destructures them so
// its existing call sites (whenReady + the ipc handlers) stay byte-identical.
//
// Move-only. peerOnlineLog is a module-private Map only touched here, so it moves
// into the factory closure (same lifetime it had at module scope). Body changes
// are seams only:
//   * uiSettings -> getUiSettings() — the store is a `let` assigned in whenReady.
//   * peerManager / tunnelManager -> get+set (getPeerManager/setPeerManager,
//     getTunnelManager/setTunnelManager) — main.js `let` singletons this code
//     constructs and other main.js code (ipc handlers, before-quit) reads/nulls.
// manager, log, SELF_LABEL and scheduleAppMenuRefresh (from the app-menus
// destructure) are all defined at the call site and value-inject byte-identical.

const { directWebUrl } = require('./peer-web-url');
const { isLoopbackHost } = require('./auth-token');
const { shownLabel } = require('./url-credentials');
const { wireEntry, runGrant, sanitizeBoxOffer, engineSlots } = require('./box-offer');
const { setNotifying } = require('./offer-directory');
const { createSuiteClaimer } = require('./suite-claimer');
const { suiteDispatch } = require('./suite-dispatch');

const peerCaps = (conn) => (conn && conn.hello && Array.isArray(conn.hello.caps) ? conn.hello.caps : []);

function engineUp(getSuiteEngine) {
  if (typeof getSuiteEngine !== 'function') return false;
  try { return !!getSuiteEngine(); } catch { return false; }
}

function offerPeerCallbacks({ getBoxOffer, getOfferFacts, offerDirectory, getSuiteEngine, onChange } = {}) {
  if (!offerDirectory || typeof getBoxOffer !== 'function' || typeof getOfferFacts !== 'function') return {};
  return {
    computeOffers: (_targetId, label, caps) => wireEntry(getBoxOffer(), getOfferFacts, label, undefined, { run: Array.isArray(caps) && caps.includes('suite-pull') && engineUp(getSuiteEngine), slots: engineSlots(getSuiteEngine) }),
    onOffers: (peerId, label, own) => setNotifying(offerDirectory, { provenance: 'hello', source: String(peerId), name: label, offer: own }, onChange),
  };
}

function suiteClaimerFor({ getBoxOffer, getSuiteEngine, log, now = () => new Date(), concurrency } = {}) {
  if (typeof getBoxOffer !== 'function' || typeof getSuiteEngine !== 'function') return null;
  return (conn) => createSuiteClaimer({
    claim: (session) => conn.suiteDeskClaim(session),
    blob: (id, claim) => conn.suiteDeskBlob(id, claim),
    reply: (id, claim, answer, timeoutMs) => conn.suiteDeskReply(id, claim, answer, timeoutMs),
    execute: (call) => suiteDispatch(getSuiteEngine(), { ...call, origin: conn.label }),
    grant: () => runGrant(getBoxOffer(), conn.label, now()),
    ready: () => peerCaps(conn).includes('suite-pull') && engineUp(getSuiteEngine),
    log: (m) => { if (log) log.warn('suite-claimer', `${conn.label}: ${m}`); },
    ...(concurrency ? { concurrency } : {}),
  });
}

function suiteClaimRows({ getBoxOffer, getSuiteEngine, getPeerManager } = {}) {
  const offer = typeof getBoxOffer === 'function' ? sanitizeBoxOffer(getBoxOffer()) : null;
  if (!offer || offer.scope !== 'run' || !offer.enabled) return [];
  const up = engineUp(getSuiteEngine);
  const pm = typeof getPeerManager === 'function' ? getPeerManager() : null;
  const conns = pm && typeof pm.connections === 'function' ? pm.connections() : [];
  return offer.peers.map(({ name }) => {
    if (!up) return { name, state: 'runner-off', lastClaim: null };
    const conn = conns.find((c) => c.label === name);
    const st = conn && typeof conn.suiteClaimStatus === 'function' ? conn.suiteClaimStatus() : null;
    if (!conn || !conn.online || !peerCaps(conn).includes('suite-pull') || !st) return { name, state: 'not-connected', lastClaim: null };
    return { name, state: 'claiming', lastClaim: st.lastClaim };
  });
}

function createPeerWiring(deps) {
  const {
    manager, log, SELF_LABEL, scheduleAppMenuRefresh,
    getUiSettings,
    getPeerManager, setPeerManager,
    getTunnelManager, setTunnelManager,
    getWebTunnelManager, setWebTunnelManager,
    openRemoteWindow, closeRemoteWindow, onRemoteWindowClosed, onRemoteWindowBounds,
    persistWebWindows = false,
    getBoxOffer, getOfferFacts, offerDirectory,
    getSuiteEngine,
    peerTokenStore,
  } = deps;

  function forgetPeerToken(id) {
    if (!peerTokenStore) return;
    const store = getUiSettings();
    const peers = store.get().peers || [];
    if (store._unreadable || peers.some((p) => p && p.id === id)) return;
    let done = false;
    try { done = peerTokenStore.clearToken(id).ok === true; } catch { done = false; }
    if (!done) log.warn('peer', `the Assistant's stored token for removed peer ${id} could not be removed`);
  }

  // Last-logged online state per peer id — the ops log records online/offline
  // TRANSITIONS, not every (bursty) peer-state event.
  const peerOnlineLog = new Map();

  // Drop a persisted peer-tab attachment (explicit detach, or a name the peer
  // no longer has). No-op if it wasn't persisted, so callers can fire freely.
  function forgetPeerAttached(id, name) {
    const map = { ...(getUiSettings().get().peerAttached || {}) };
    if (!Array.isArray(map[id]) || !map[id].includes(name)) return;
    const list = map[id].filter((n) => n !== name);
    if (list.length) map[id] = list; else delete map[id];
    getUiSettings().set({ peerAttached: map });
  }

  // Same for a persisted control claim. Fired on explicit release, on detach/hide
  // (controlled implies attached, so a gone tab drops both), and on a stale-claim
  // drop when a restore re-acquire finds someone else holds it.
  function forgetPeerControlled(id, name) {
    const map = { ...(getUiSettings().get().peerControlled || {}) };
    if (!Array.isArray(map[id]) || !map[id].includes(name)) return;
    const list = map[id].filter((n) => n !== name);
    if (list.length) map[id] = list; else delete map[id];
    getUiSettings().set({ peerControlled: map });
  }

  // Add a persisted control claim (idempotent). Fired on a successful take —
  // explicit or type-to-take.
  function rememberPeerControlled(id, name) {
    const map = { ...(getUiSettings().get().peerControlled || {}) };
    const list = Array.isArray(map[id]) ? map[id] : [];
    if (list.includes(name)) return;
    map[id] = [...list, name];
    getUiSettings().set({ peerControlled: map });
  }

  function rememberPeerWebOpen(id, bounds) {
    if (!persistWebWindows) return;
    const map = { ...(getUiSettings().get().peerWebOpen || {}) };
    const prev = map[id] || {};
    if (!bounds && map[id]) return;
    map[id] = bounds ? { ...prev, bounds } : prev;
    getUiSettings().set({ peerWebOpen: map });
  }

  function forgetPeerWebOpen(id) {
    const map = { ...(getUiSettings().get().peerWebOpen || {}) };
    if (!(id in map)) return;
    delete map[id];
    getUiSettings().set({ peerWebOpen: map });
  }

  const webRestored = new Set();

  function syncPeerManager() {
    const s = getUiSettings().get();
    if (!getPeerManager()) {
      const { PeerManager } = require('./peer-client');
      const { computeRosterFor, peerSharesAgents } = require('./relay-protocol');
      setPeerManager(new PeerManager({
        selfLabel: SELF_LABEL,
        ...offerPeerCallbacks({ getBoxOffer, getOfferFacts, offerDirectory, getSuiteEngine, onChange: () => manager._broadcast('offers-changed') }),
        suiteClaimer: suiteClaimerFor({ getBoxOffer, getSuiteEngine, log }),
        log: (m) => log.warn('peer', m),
        // Hub-relay: the roster pushed to spoke `targetId` — agents on our OTHER
        // relayAllowed peers, plus OUR OWN when its row shares them. Re-reads
        // settings, statuses and sessions per call, so a toggle lands on the next
        // hello tick. manager.list()'s scope: docs/notes/relay-protocol.md.
        computeRoster: (targetId) => {
          const peers = (getUiSettings().get().peers || []).filter(Boolean);
          const allowed = new Set(peers.filter((p) => p.relayAllowed).map((p) => String(p.id)));
          const sharing = new Set(peers.filter(peerSharesAgents).map((p) => String(p.id)));
          if (!allowed.has(String(targetId)) && !sharing.has(String(targetId))) return [];
          let local = [];
          try { local = manager.list(); } catch { local = []; }
          return computeRosterFor(targetId, getPeerManager().statuses(), allowed, local, SELF_LABEL, sharing);
        },
        emit: (channel, ...args) => {
          // DM federation: claimed box→consumer messages are internal, not a
          // renderer event — deliver them locally and stop (keep bodies off the
          // generic ipc fan-out; deliverClaimedDms does its own ipc-log line).
          if (channel === 'peer-dms') {
            try { manager._deliverClaimedDms(args[0], args[1]); } catch (e) { log.error('peer', `claimed dm delivery failed: ${e.message}`); }
            return;
          }
          if (channel === 'peer-inbox') {
            try { manager._deliverClaimedInbox(args[0], args[1]); } catch (e) { log.error('peer', `claimed inbox delivery failed: ${e.message}`); }
            return;
          }
          try { manager._broadcast(channel, ...args); } catch {}
          if (channel === 'peer-state' && args[1] && args[1].online) {
            try { manager._flushPeerHeld(args[0]); } catch (e) { log.error('peer', `held dm flush failed: ${e.message}`); }
            const wid = String(args[0]);
            const saved = getUiSettings().get().peerWebOpen || {};
            if (persistWebWindows && args[1].webHost && Object.prototype.hasOwnProperty.call(saved, wid) && !webRestored.has(wid)) {
              webRestored.add(wid);
              try { openPeerWeb(wid); } catch (e) { log.error('peer', `web view restore failed: ${e.message}`); }
            }
          }
          // Keep the Window > Peers menu's indicators + session lists fresh.
          if (channel === 'peer-state' || channel === 'peer-removed') scheduleAppMenuRefresh();
          // Ops log: peer online/offline TRANSITIONS only (peer-state fires in
          // bursts — hello wake + session refresh — so log on change, not per
          // event), plus removals. Control changes on OUR sessions log at their
          // own site (session-peer-control below).
          try {
            if (channel === 'peer-state') {
              const [id, status] = args;
              const online = !!(status && status.online);
              if (peerOnlineLog.get(id) !== online) {
                peerOnlineLog.set(id, online);
                log.info('peer', `${(status && status.label) || id} ${online ? 'online' : 'offline'}`);
              }
            } else if (channel === 'peer-removed') {
              const [id] = args;
              peerOnlineLog.delete(id);
              log.info('peer', `removed ${id}`);
            } else if (channel === 'peer-wterm-closed') {
              // The CONSUMER half of the peer terminal's visibility. The serving
              // box logs opens and closes at its own wiring; this end logs only
              // the ending, and only the explained one — a shell we opened on
              // someone else's machine that stopped because they revoked it is
              // the event an operator later needs to find, and it is the one a
              // toast in a closed drawer would have eaten.
              const [id, seat, why] = args;
              log.info('peer', `terminal ${seat}@${id} closed: ${why}`);
            }
          } catch { /* logging never breaks the emit fan-out */ }
        },
      }));
    }
    if (!getTunnelManager()) {
      const { TunnelManager } = require('./peer-tunnel');
      setTunnelManager(new TunnelManager({
        log: (m) => log.info('peer-tunnel', m),
        // Tunnel came up (fresh local port) or died: repoint/park the peer
        // connection, and let the renderer show tunnel state next to the peer.
        onState: (id, status) => {
          resolvePeerUrls();
          try { manager._broadcast('peer-tunnel', id, status); } catch {}
        },
      }));
    }
    // Disabled peers are paused, not removed: exclude them from both the tunnel
    // and peer syncs, so their tunnel/connection is torn down (and the UI soft-
    // sheds their tabs on the resulting peer-removed) while the record — and its
    // persisted attachments/claims — stays in s.peers for re-enable.
    getTunnelManager().sync((s.peers || []).filter((p) => !p.disabled));
    // Same already-filtered list to the web tunnels — which is close #2 of the
    // web view's four (peer removed or disabled). Only PRUNES: a web tunnel is
    // never opened by reconciliation, only by someone asking to look (t30b).
    // Skipped when nothing has ever been opened, so the on-demand manager isn't
    // constructed just to iterate an empty map.
    if (getWebTunnelManager && getWebTunnelManager()) {
      getWebTunnelManager().sync((s.peers || []).filter((p) => !p.disabled));
    }
    // And the companion wirescope forwards on the same list, so a peer that is
    // removed, disabled or re-pointed does not leave one open behind the web
    // view it belongs to (t443). Same laziness: never constructed here.
    if (wirescopeTunnelManager) {
      try { wirescopeTunnelManager.sync((s.peers || []).filter((p) => !p.disabled)); } catch {}
    }
    resolvePeerUrls();
    // Prune persisted attachments + visibility selections for peers that no
    // longer exist in settings.
    const ids = new Set((s.peers || []).map((p) => p.id));
    const patch = {};
    for (const field of ['peerAttached', 'peerVisible', 'peerControlled']) {
      const cur = s[field] || {};
      const next = {};
      let changed = false;
      for (const [id, names] of Object.entries(cur)) {
        if (ids.has(id)) next[id] = names; else changed = true;
      }
      if (changed) patch[field] = next;
    }
    if (Object.keys(patch).length) getUiSettings().set(patch);
    // Reflect add/edit/remove in the Window > Peers menu right away: a newly-added
    // OFFLINE peer never emits peer-state (its initial state is already offline),
    // so the emit-driven refresh wouldn't pick it up on its own.
    if (typeof scheduleAppMenuRefresh === 'function') scheduleAppMenuRefresh();
  }

  // Managed-tunnel peers ride their tunnel's current local port; while the
  // tunnel is down they keep a dead placeholder URL so the connection object
  // (and its sidebar presence) stays alive, just offline — calm, like a
  // sleeping laptop.
  function resolvePeerUrls() {
    // Required lazily, like the managers below, so this factory keeps its
    // load-order freedom; peer-tunnel owns the kind list, so the question
    // "does this peer use a managed cloud transport" is asked of it.
    const { hasCloudTransport, DEFAULT_REMOTE_PORT } = require('./peer-tunnel');
    const { destinationOf } = require('./web-tunnel');
    if (!getPeerManager()) return;
    const s = getUiSettings().get();
    const resolved = [];
    for (const p of s.peers || []) {
      if (p.disabled) continue;   // paused: PeerManager.sync sheds it (no connection)
      // Carry the operator auth token so the peer client presents Bearer on a
      // tokened remote wire. Absent for untokened
      // peers, so the wire to them is unchanged. Tunneled peers hit loopback on
      // the far side and usually need no token — but if that node sets one, it
      // rides through here too.
      const token = (typeof p.token === 'string' && p.token) ? p.token : null;
      const direct = !destinationOf(p);
      // Keyed off "this peer is dialled through a MANAGED TUNNEL", not off
      // sshHost specifically — ssh and the typed cloud kinds (t32) both land on
      // a local port TunnelManager owns, and both need the dead placeholder
      // while that tunnel is down. Testing sshHost here would have left every
      // cloud peer resolving to `undefined` url. Asking the tunnel manager
      // "do you have a tunnel for this peer?" is not enough: it answers null
      // while the tunnel is merely DOWN, which is exactly when the placeholder
      // has to keep the connection object alive.
      if (p.sshHost || hasCloudTransport(p)) {
        const url = getTunnelManager() ? getTunnelManager().urlFor(p.id) : null;
        const remotePort = Number.isInteger(p.remotePort) ? p.remotePort : DEFAULT_REMOTE_PORT;
        const dest = JSON.stringify({ ...destinationOf(p), remotePort });
        resolved.push({ id: p.id, label: p.label, url: url || 'http://127.0.0.1:1', token, inbox: p.inbox, direct, managed: true, dest });
      } else {
        resolved.push({ id: p.id, label: p.label, url: p.url, token, inbox: p.inbox, direct });
      }
    }
    getPeerManager().sync(resolved);
  }

  // ---- Peer web view (t30b; cloud transports t36) ---------------------------
  // A SEPARATE, on-demand forward to a peer's browser frontend, opened only
  // when someone asks to look at it. Distinct from the peer tunnel above on
  // purpose: that one carries Clodex's own wire for every dialable peer and re-picks
  // its local port on each respawn; this one exists per explicit request and
  // pins its port, because the consumer is a browser tab Clodex cannot re-point.
  // Full reasoning in web-tunnel.js's header.

  // Peers whose web view may be popped in the operator's browser on first up.
  // A TOKEN-GATED box is deliberately absent: web-host.js answers an
  // unauthenticated request with a bare 401 (no login form, no redirect) and the
  // token can only ride ?token= / Bearer — neither of which a freshly
  // opened tab carries. Popping one would hand the operator a dead end they
  // cannot fix from the browser, so the tunnel opens and the URL is reported
  // instead. Keyed by peer id and set at open time, because tokenGated is a fact
  // from the peer's hello, not something the supervisor could know.
  const webPopAllowed = new Set();

  const webViewers = new Map();
  const webAnnounced = new Map();

  function dropPeerViewer(key, viewer) {
    const waiting = webViewers.get(key);
    if (!waiting || !waiting.delete(viewer)) return false;
    if (!waiting.size) webViewers.delete(key);
    return true;
  }

  function forgetPeerViewers(key) {
    webViewers.delete(key);
    webAnnounced.delete(key);
  }

  function sendPeerPage(key, url, viewer) {
    let sent = false;
    try { sent = viewer.open(url) === true; } catch (e) { log.error('peer', `web view open failed: ${e.message}`); }
    log.info('peer', `web view for ${key} ${sent ? 'sent to the browser that asked' : 'not sent: the page that asked is gone'}`);
    return sent;
  }

  function servePeerViewers(key, url) {
    const waiting = webViewers.get(key);
    if (!waiting) return;
    webViewers.delete(key);
    for (const viewer of waiting) sendPeerPage(key, pageUrl(url, wirescopeLocalPort(key)), viewer);
  }

  // ---- The companion wirescope forward (t443) --------------------------------
  // A SECOND forward, to the box's own wirescope, raised with the web view and
  // torn down with it. It exists so the dashboard links inside that page resolve:
  // the page is served BY the box, so its links are built against the box's
  // loopback wirescope, which the operator's browser cannot reach. Without this
  // the browser resolves them against ITSELF, where a local wirescope is usually
  // listening on 7800 — the operator's own dashboard showing a foreign session
  // id, which is worse than a broken link because it looks right.
  //
  // SUBORDINATE, in the strong sense: it must never be the reason the web view
  // fails. Every call into it is wrapped, its failures are not surfaced, and a
  // box with no wirescope (CLODEX_WIRESCOPE=off is a supported deploy option) is
  // a normal quiet case — the web frontend opens and simply has no link.
  //
  // Deliberately NOT the same manager instance as the web view's: the web
  // manager's state is broadcast on `peer-web-tunnel`, which the renderer reads
  // as the ↗ affordance's phase. A second tunnel emitting on that channel under
  // the same peer id would drive the button from the wrong forward.
  let wirescopeTunnelManager = null;
  function ensureWirescopeTunnelManager() {
    if (wirescopeTunnelManager) return wirescopeTunnelManager;
    const { WebTunnelManager } = require('./web-tunnel');
    // Same policy as the web forward, and for the same reason (web-tunnel.js
    // header, inversion 1): the consumer is a browser tab holding a dead string,
    // so the local port is pinned and never re-picked on respawn.
    wirescopeTunnelManager = new WebTunnelManager({
      log: (m) => log.info('wirescope-tunnel', m),
      onState: (id, status) => {
        // Logged, never broadcast and never popped — see above. A give-up here
        // costs the link and nothing else, so it is info, not an error.
        if (status && status.state === 'gave-up') {
          log.info('peer', `wirescope forward for ${id} gave up — the web view keeps working without a dashboard link`);
        }
      },
    });
    return wirescopeTunnelManager;
  }

  // Raise the wirescope forward for one peer, and answer with the LOCAL port the
  // page should use — or null, which every caller must treat as "no link".
  //
  // Called BEFORE the web forward on purpose. Both managers pick their pinned
  // port through the same one-shot `net.createServer().listen(0)`, so opening
  // this one first means its port is picked first; the web view's own pop is
  // additionally behind a spawn and a TCP probe. The null branch is still real
  // (a peer with no wirescope in its hello, a refused transport) and is what
  // makes this safe when the ordering ever stops holding.
  function openPeerWirescope(id, dest) {
    const key = String(id);
    const conn = getPeerManager() && getPeerManager().get(key);
    const st = conn ? conn.status() : null;
    const wirescope = st && st.wirescope;
    // No field in the hello (a peer too old to send it) and an explicit null
    // (wirescope off on the box) are the SAME answer here: no forward. The port
    // is never defaulted to 7800 — see peer-client's normalization.
    //
    // Re-validated in full rather than trusting that normalization: this is the
    // side that SPENDS the value, and `Number.isInteger` alone admits 0 and
    // 70000, which reach the supervisor as a forward nothing can serve.
    const port = wirescope && wirescope.port;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    try {
      const res = ensureWirescopeTunnelManager().open({
        id: key, sshHost: dest.sshHost, remotePort: port,
        ...(dest.cloud ? { [dest.cloud.kind]: dest.cloud.block } : {}),
      });
      if (!res || !res.ok) return null;
      const local = wirescopeLocalPort(key);
      // Both arms log. A forward that opened but has no local port yet is the
      // one state where everything looks healthy and the page still gets no
      // link — silent, it is indistinguishable from "the box has no wirescope",
      // which is a different diagnosis entirely.
      if (local) log.info('peer', `wirescope forward for ${key}: 127.0.0.1:${local} → ${port}`);
      else log.info('peer', `wirescope forward for ${key} opened but reported no local port yet — no dashboard link on this page`);
      return local;
    } catch (e) {
      log.info('peer', `wirescope forward for ${key} not raised: ${e.message}`);
      return null;
    }
  }

  // The pinned local port, read from the supervisor rather than remembered here.
  // NOT gated on `state === 'up'`, which is what `url()` gates on: the two
  // forwards race, and the page URL can only be composed once. The pin is what
  // makes that safe — the port is this forward's for as long as it lives, so a
  // tab holding it starts working the moment the forward does. The failure this
  // trades for is a link at a dead port on our OWN loopback: visibly broken,
  // never a confidently-wrong dashboard.
  //
  // Wrapped like every other call into this forward: it runs on the pop path,
  // where a throw would cost the operator the browser window they asked for —
  // the one failure mode subordination exists to rule out.
  function wirescopeLocalPort(id) {
    if (!wirescopeTunnelManager) return null;
    try {
      const st = wirescopeTunnelManager.statusFor(String(id));
      const port = st && st.localPort;
      return Number.isInteger(port) && port > 0 ? port : null;
    } catch { return null; }
  }

  function closePeerWirescope(id) {
    if (!wirescopeTunnelManager) return;
    try { wirescopeTunnelManager.close(String(id)); } catch {}
  }

  // The page URL the operator's browser is sent to. `?wirescope=` carries a PORT,
  // not a base: the forward is on our loopback by construction, so the page can
  // only ever compose 127.0.0.1:<port> from it and a value arriving from anywhere
  // else cannot re-point dashboard links at another origin.
  //
  // `via=tunnel` is UNCONDITIONAL, unlike the wirescope port (t445). It tells the
  // served page that its viewer is not on the box, which the page cannot work out
  // for itself: this tab is served from OUR loopback, so by origin it is
  // indistinguishable from a tab opened on the box — while the box's own loopback
  // links are correct there and wrong here. Tying it to `port` would drop the mark
  // for every box with no wirescope to forward, which is the common case.
  function pageUrl(url, port) {
    const sep = url.includes('?') ? '&' : '?';
    const q = port ? `wirescope=${port}&via=tunnel` : 'via=tunnel';
    return `${url}${sep}${q}`;
  }

  function ensureWebTunnelManager() {
    if (getWebTunnelManager()) return getWebTunnelManager();
    const { WebTunnelManager } = require('./web-tunnel');
    setWebTunnelManager(new WebTunnelManager({
      log: (m) => log.info('web-tunnel', m),
      // State moves (up / down / gave-up / closed) reach the renderer on their
      // own channel so the affordance renders from live state — it never has to
      // poll, and it never has to cache a URL from when a popover opened.
      onState: (id, status) => {
        try { manager._broadcast('peer-web-tunnel', id, status); } catch {}
        // The web view reaching a TERMINAL state takes the companion with it —
        // the other half of "raised with the web view, torn down with it", and
        // the half that has no caller behind it. `closePeerWeb` covers the
        // operator closing the view; nobody at all covers a view that dies on
        // its own, and `gave-up` is exactly that: the affordance renders
        // `action: 'open'` at that state, so there is no close button left to
        // press, while the companion's ssh child keeps republishing the box's
        // unauthenticated wirescope on this machine's loopback. That is the
        // "forgotten forward open to a remote machine" web-tunnel.js inversion 3
        // exists to prevent.
        //
        // `down` is deliberately NOT terminal: it is one respawn away from up,
        // and both ports are pinned, so the operator's tab recovers by itself —
        // tearing the companion down on a wifi blip would cost the dashboard
        // link permanently, since only a fresh ↗ click re-raises it.
        if (status && (status.state === 'gave-up' || status.state === 'closed')) { closePeerWirescope(id); forgetPeerViewers(String(id)); }
        // firstUp rides ONE emit, on the once-per-tunnel first success — so the
        // window opens once and a respawn after a wifi blip does not pop a
        // second window (the pinned port means the existing window just works).
        // The pop lives here, not in the supervisor, which stays electron-free.
        //
        // Since t37 that emit waits for the local port to ACCEPT, not merely for
        // the child to be alive — a browser opened into a `kubectl port-forward`
        // that has not started listening shows an error page and self-refreshes.
        // `ready: false` means the probe bound lapsed and the supervisor popped
        // anyway; logged distinctly, because a fallback that reads exactly like
        // the happy path is one nobody can debug from the log.
        if (status && status.firstUp && status.url) {
          if (webPopAllowed.has(String(id))) {
            log.info('peer', status.ready === false
              ? `web view up for ${id} → ${status.url} (port never confirmed — opening anyway)`
              : `web view up for ${id} → ${status.url}`);
            // The page URL is the ONLY channel into a page the BOX served, so the
            // wirescope port rides it here — read at pop time, since the forward
            // was raised moments ago and may only just have picked its port.
            // Logged as the bare URL above: the param is plumbing, and the
            // operator's line should stay the address they can paste.
            try { if (!webViewers.has(String(id))) openPeerWindow(String(id), pageUrl(status.url, wirescopeLocalPort(id))); }
            catch (e) { log.error('peer', `web view open failed: ${e.message}`); }
          } else {
            log.info('peer', `web view up for ${id} → ${status.url} (token required — not opened)`);
          }
          webAnnounced.set(String(id), status.url);
        }
        if (status && status.url && webAnnounced.get(String(id)) === status.url) servePeerViewers(String(id), status.url);
      },
    }));
    return getWebTunnelManager();
  }

  function openPeerWindow(key, url, rec) {
    const r = rec || (getUiSettings().get().peers || []).find((p) => p && String(p.id) === key);
    const label = shownLabel(r && r.label) || key;
    const saved = (getUiSettings().get().peerWebOpen || {})[key];
    const bounds = saved && saved.bounds;
    return openRemoteWindow(`peer:${key}`, url, { title: `${label} — Clodex`, ...(bounds ? { bounds } : {}) });
  }

  function openPeerWebDirect(key, rec, webHost, tokenGated, viewer) {
    const url = directWebUrl(rec.url, webHost.port);
    if (!url) {
      return {
        ok: false,
        error: 'Clodex can neither tunnel to nor reach this peer\'s web UI — its transport configuration is incomplete',
      };
    }
    let opened = false;
    if (!tokenGated) {
      if (viewer && !viewer.onNode && isLoopbackHost(new URL(url).hostname.replace(/^\[|\]$/g, ''))) {
        return { ok: false, opened: false, error: 'its address is on the node\'s own loopback, and this browser is not on the node' };
      }
      rememberPeerWebOpen(key);
      if (viewer) {
        opened = sendPeerPage(key, url, viewer);
      } else {
        try { opened = openPeerWindow(key, url, rec) !== false; } catch (e) { log.error('peer', `web view open failed: ${e.message}`); }
      }
      log.info('peer', opened
        ? `web view for ${key} opened directly at ${url} — no tunnel needed`
        : `web view for ${key} is at ${url} (not opened)`);
    } else {
      forgetPeerWebOpen(key);
      log.info('peer', `web view for ${key} is at ${url} (token required — not opened)`);
    }
    return { ok: true, direct: true, url, tokenGated, opened };
  }

  // Open the web view for one peer. Refuses rather than guesses on three
  // missing inputs: an unknown peer, no live webHost in the peer's hello (a
  // guessed port is exactly the lie t30a exists to prevent), and — in
  // openPeerWebDirect above — neither a dialable destination nor a readable
  // url, which is no route at all. See docs/notes/peer-wiring.md.
  //
  // The whole record's transport fields are handed to the supervisor rather than
  // sshHost alone (t36). Naming one field here was the door a kubectl peer was
  // refused at while its WIRE tunnel dialled fine: any layer that rebuilds a
  // record from named fields silently drops what it doesn't name, so this passes
  // the record and lets the module that owns the kind table decide.
  function openPeerWeb(id, viewer = null) {
    const key = String(id);
    const rec = (getUiSettings().get().peers || []).find((p) => p && String(p.id) === key);
    if (!rec) return { ok: false, error: 'no such peer' };
    const conn = getPeerManager() && getPeerManager().get(key);
    const st = conn ? conn.status() : null;
    const webHost = st && st.webHost;
    if (!webHost) return { ok: false, error: 'this peer reports no web frontend' };
    webRestored.add(key);
    const tokenGated = webHost.tokenGated === true;
    // Asked of the supervisor, which owns the kind table — not re-derived here
    // from a `rec.sshHost || rec.ssm || …` chain, which is a list to forget a
    // kind from. Required lazily, like the managers below.
    const { destinationOf } = require('./web-tunnel');
    const dest = destinationOf(rec);
    if (!dest) return openPeerWebDirect(key, rec, webHost, tokenGated, viewer);
    if (viewer && !viewer.onNode) {
      return { ok: false, opened: false, error: 'it is reachable only through a tunnel that ends on the node, and this browser is not on the node' };
    }
    // Decided BEFORE the tunnel starts, so the once-per-tunnel firstUp emit can
    // never race ahead of the decision and pop a 401 at the operator.
    if (tokenGated) { webPopAllowed.delete(key); forgetPeerWebOpen(key); } else { webPopAllowed.add(key); rememberPeerWebOpen(key); }
    if (tokenGated) webViewers.delete(key);
    else if (viewer) webViewers.set(key, (webViewers.get(key) || new Set()).add(viewer));
    // The companion forward, raised BEFORE the web one so its pinned port exists
    // when the pop composes the URL. Skipped for a token-gated box: no pop means
    // no URL is ever composed, so a forward for it would be one nothing can use
    // — and the gating decision stays where t30b put it rather than being
    // re-derived here.
    if (tokenGated) closePeerWirescope(key); else openPeerWirescope(key, dest);
    let res;
    try {
      res = ensureWebTunnelManager().open({
        id: key, sshHost: dest.sshHost, remotePort: webHost.port,
        ...(dest.cloud ? { [dest.cloud.kind]: dest.cloud.block } : {}),
      });
    } catch (e) {
      closePeerWirescope(key);
      dropPeerViewer(key, viewer);
      throw e;
    }
    // A refused web open leaves the companion raised with
    // nothing to decorate. Unreachable today — the refusals the supervisor can
    // still return here are all caught earlier in this function — but the
    // ordering is what creates the window, so it is closed where the ordering
    // lives rather than trusted to stay unreachable.
    if (!res || res.ok === false) { closePeerWirescope(key); forgetPeerWebOpen(key); dropPeerViewer(key, viewer); }
    const live = !!(res && res.ok !== false && res.url && webAnnounced.get(key) === res.url);
    const opened = live && dropPeerViewer(key, viewer) && sendPeerPage(key, pageUrl(res.url, wirescopeLocalPort(key)), viewer);
    // tokenGated rides the result so the renderer can say "this box wants a
    // token" rather than implying a link is coming.
    return { ...res, tokenGated, opened };
  }

  function closePeerWeb(id) {
    webPopAllowed.delete(String(id));
    forgetPeerViewers(String(id));
    forgetPeerWebOpen(String(id));
    // Subordinate to the web view in BOTH directions: the companion forward goes
    // when the view goes. Unconditionally, before the early return — a web
    // manager that was never built does not imply the wirescope one wasn't.
    closePeerWirescope(id);
    closeRemoteWindow(`peer:${id}`);
    if (!getWebTunnelManager()) return { ok: true };
    return getWebTunnelManager().close(String(id));
  }

  if (onRemoteWindowClosed) {
    onRemoteWindowClosed((k) => { if (typeof k === 'string' && k.startsWith('peer:')) closePeerWeb(k.slice(5)); });
  }
  if (onRemoteWindowBounds) {
    onRemoteWindowBounds((k, bounds) => { if (typeof k === 'string' && k.startsWith('peer:') && bounds) rememberPeerWebOpen(k.slice(5), bounds); });
  }

  return {
    forgetPeerAttached, forgetPeerControlled, rememberPeerControlled,
    syncPeerManager, forgetPeerToken, resolvePeerUrls, openPeerWeb, closePeerWeb,
    suiteClaimStatus: () => suiteClaimRows({ getBoxOffer, getSuiteEngine, getPeerManager }),
    // App shutdown. The companion forwards are ssh/vendor CHILD processes with
    // no persistence record behind them, so a quit that skipped this would
    // orphan one holding a local port — the same reason the web manager is
    // stopped there. Kept private otherwise: nothing outside opens or reads it.
    stopPeerWirescopeTunnels: () => {
      if (!wirescopeTunnelManager) return;
      try { wirescopeTunnelManager.stopAll(); } catch {}
      wirescopeTunnelManager = null;
    },
  };
}

module.exports = { createPeerWiring, offerPeerCallbacks, suiteClaimerFor, suiteClaimRows };
