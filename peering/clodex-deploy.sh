#!/usr/bin/env bash
# Clodex headless peer-node deploy / update — idempotent, non-interactive.
#
# Runs on a Linux box over ssh (fed to `bash -s` by ssh-run.js). Installs or
# UPDATES a headless Clodex as a systemd --user service answering the peer
# protocol on 127.0.0.1:<PORT>. Safe to re-run: every step checks before it
# acts, so a re-run IS the update path (Batch B's "Update Clodex on <box>" is
# literally this script again).
#
# Progress is machine-readable on stdout (parsed by peer-deploy.js):
#   ::step <name>            a step is starting
#   ::ok <name>              step done (or already satisfied)
#   ::fail <name> <reason>   step failed — script exits 1
#   ::need-sudo <what>       a sudo step can't run non-interactively;
#   ::sudo-cmd <command>       ...exact commands follow, then exit 42
#   ::done                   finished
# Human-readable detail goes to stderr, so stdout stays a clean marker stream.
#
# NEVER prompts, NEVER hangs: if it needs root and can't sudo without a
# password, it emits ::need-sudo + the exact commands and exits 42 (distinct
# from a real failure's 1) — that exit is where the wizard offers the agent
# fallback. Params via env: REPO_URL, BRANCH, PORT, CLODEX_SRC, CLODEX_NODE_DIST_URL,
# CLODEX_NODE_VERSION, CLODEX_SERVICE_PATH, CLODEX_WEB_PAGE, CLODEX_WEB_PAGE_FRESH, CLODEX_WIRE_GATE, CLODEX_WIRE_GATE_FRESH,
# CLODEX_NO_WIRESCOPE (1 = write the wirescope off switch, 0 = remove it, unset = keep what the host holds).

set -uo pipefail

REPO_URL="${REPO_URL:-https://github.com/avirtual/clodex}"
BRANCH="${BRANCH:-master}"
PORT="${PORT:-7900}"
SRC_DIR="${CLODEX_SRC:-$HOME/wb-wrap-ui}"
CONFIG_DIR="$HOME/.config/clodex"
SETTINGS="$CONFIG_DIR/ui-settings.json"
UNIT_DIR="$HOME/.config/systemd/user"

# OS awareness: macOS is a supported deploy target for source install/update, but
# we do NOT set up auto-start there — the Linux-only steps (sys-deps toolchain and
# the systemd --user service + linger) are skipped with a note,
# and on a mac starting the app is manual (or, on the update path, the already-
# running app is restarted via POST /api/restart after the script succeeds).
OS="$(uname -s)"
IS_MAC=0
[ "$OS" = "Darwin" ] && IS_MAC=1

# Over `ssh host 'bash -s'` there's usually no login session, so `systemctl
# --user` can't find its bus without this — the exact pitfall peering/README.md
# warns about. Set it early so daemon-reload/enable/restart work on first run.
# Linux-only: it's a systemd-bus concern and there's no systemd on Darwin.
[ "$IS_MAC" = "1" ] || export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
# set -u + a non-login ssh that doesn't export USER would otherwise kill the
# script at the linger check (which needs the username).
USER="${USER:-$(id -un)}"

NEED_SUDO_EXIT=42

# stdout = markers only; stderr = human detail.
step() { echo "::step $1"; }
ok()   { echo "::ok $1"; }
log()  { echo "$*" >&2; }
fail() { echo "::fail $1 ${2:-}"; exit 1; }
need_sudo() {                     # $1 = what; remaining args = exact commands
  local what="$1"; shift
  echo "::need-sudo $what"
  local c
  for c in "$@"; do echo "::sudo-cmd $c"; done
  exit "$NEED_SUDO_EXIT"
}

# sudo policy: root needs nothing; a passwordless sudo is fine; otherwise the
# caller must emit ::need-sudo (we never prompt). SUDO is the prefix to use.
SUDO=""
can_sudo() {
  if [ "$(id -u)" = "0" ]; then SUDO=""; return 0; fi
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then SUDO="sudo -n"; return 0; fi
  return 1
}

ensure_node() {
  local probe="require('node:sqlite')" found="" major="" minor=""
  [ -x "$HOME/.local/bin/node" ] && { export PATH="$HOME/.local/bin:$PATH"; hash -r 2>/dev/null || true; }
  local svcpath="${CLODEX_SERVICE_PATH:-$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"
  local svc="" session="" prefers="" why=""
  if [ "$IS_MAC" != "1" ]; then
    svc="$(PATH="$svcpath" command -v node 2>/dev/null)"
    session="$(command -v node 2>/dev/null)"
    if [ -n "$svc" ]; then
      if "$svc" -e "$probe" >/dev/null 2>&1; then
        if [ ! "$session" -ef "$svc" ]; then
          export PATH="${svc%/*}:$PATH"
          hash -r 2>/dev/null || true
          [ -z "$session" ] || echo "::log using the service's node $svc (the session's PATH named another one)"
        fi
        return 0
      fi
      found="$("$svc" -v 2>/dev/null)"
      local ahead=":$svcpath:"
      case "$ahead" in
        *":$HOME/.local/bin:"*)
          ahead="${ahead%%":$HOME/.local/bin:"*}:"
          if [ ! "$svc" -ef "$HOME/.local/bin/node" ]; then
            case "$ahead" in
              *":${svc%/node}:"*|*":${svc%/node}/:"*) prefers=1;;
            esac
          fi;;
      esac
      why="node ${found:-of unknown version} has no node:sqlite (needs 22.13 or later)"
    elif [ -n "$session" ]; then
      why="node $session is not on the service's PATH"
    fi
  elif command -v node >/dev/null 2>&1; then
    found="$(node -v 2>/dev/null)"
    major="${found#v}"; minor="${major#*.}"; major="${major%%.*}"; minor="${minor%%.*}"
    if [ "$major" -gt 22 ] 2>/dev/null; then return 0; fi
    if [ "$major" = "22" ] && [ "$minor" -ge 12 ] 2>/dev/null; then return 0; fi
  fi
  [ "$IS_MAC" = "1" ] && fail preflight "node-not-found-install-node-22.12+-e.g.-brew-install-node"
  local stop=""
  case ":$svcpath:" in
    *":$HOME/.local/bin:"*) ;;
    *) stop="service-path-lacks-home-local-bin";;
  esac
  [ -z "$prefers" ] || stop="service-path-prefers-another-node"
  local dist="${CLODEX_NODE_DIST_URL:-https://nodejs.org/dist}"
  local machine; machine="$(uname -m)"
  local narch=""
  case "$machine" in
    x86_64) narch="x64";;
    aarch64|arm64) narch="arm64";;
    *) stop="${stop:-node-unsupported-arch-$machine}";;
  esac
  [ -n "$stop" ] || command -v xz >/dev/null 2>&1 || stop="node-needs-xz-install-xz-utils"
  local tmp=""
  [ -n "$stop" ] || tmp="$(mktemp -d)" || stop="node-install-failed"
  local next=""
  [ -n "$stop" ] || next=": installing a user-local one"
  [ -z "$why" ] || echo "::log $why$next"
  [ -z "$prefers" ] || echo "::log the service's PATH finds $svc before ~/.local/bin, and that node cannot run Clodex: put ~/.local/bin first or remove that node"
  [ -z "$stop" ] || fail preflight "$stop"
  local ver="${CLODEX_NODE_VERSION:-}"
  if [ -z "$ver" ]; then
    ver="$(curl -fsSL "$dist/index.json" 2>/dev/null \
      | grep -o '"version" *: *"v22\.[^"]*"' | head -n 1 | cut -d'"' -f4)"
  fi
  [ -n "$ver" ] || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  local tb="node-$ver-linux-$narch.tar.xz"
  curl -fsSL -o "$tmp/$tb" "$dist/$ver/$tb" \
    || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  curl -fsSL -o "$tmp/SHASUMS256.txt" "$dist/$ver/SHASUMS256.txt" \
    || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  command -v sha256sum >/dev/null 2>&1 || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  grep " $tb\$" "$tmp/SHASUMS256.txt" > "$tmp/want.sha" 2>/dev/null \
    || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  ( cd "$tmp" && sha256sum -c want.sha ) >/dev/null 2>&1 \
    || { rm -rf "$tmp"; fail preflight "node-checksum-mismatch"; }
  local dest="$HOME/.local/node"
  rm -rf "$dest.new"
  mkdir -p "$dest.new" "$HOME/.local/bin" \
    || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  tar -xJf "$tmp/$tb" -C "$dest.new" --strip-components=1 \
    || { rm -rf "$tmp" "$dest.new"; fail preflight "node-install-failed"; }
  local starterr
  starterr="$("$dest.new/bin/node" -v 2>&1 >/dev/null)" || {
    starterr="${starterr#"${starterr%%[!$'\n''# ']*}"}"
    starterr="${starterr%%$'\n'*}"
    starterr="${starterr:-no error text}"
    echo "::log the downloaded node $ver does not start on this box: ${starterr:0:200}"
    rm -rf "$tmp" "$dest.new"
    fail preflight "node-$ver-does-not-start-on-this-box"
  }
  "$dest.new/bin/node" -e "$probe" >/dev/null 2>&1 \
    || { rm -rf "$tmp" "$dest.new"; fail preflight "node-cannot-load-node-sqlite-needs-22.13+-got-$ver"; }
  rm -rf "$dest"
  mv "$dest.new" "$dest" || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  local b
  for b in node npm npx; do
    ln -sf "$dest/bin/$b" "$HOME/.local/bin/$b" \
      || { rm -rf "$tmp"; fail preflight "node-install-failed"; }
  done
  rm -rf "$tmp"
  local got; got="$(PATH="$svcpath" command -v node 2>/dev/null)"
  [ "$got" -ef "$HOME/.local/bin/node" ] || {
    if [ -n "$got" ]; then
      echo "::log the service's PATH finds $got before ~/.local/bin, and that node cannot run Clodex: put ~/.local/bin first or remove that node"
    else
      echo "::log the service's PATH finds no node after the install"
    fi
    fail preflight "service-path-prefers-another-node"
  }
  export PATH="$HOME/.local/bin:$PATH"
  hash -r 2>/dev/null || true
  echo "::log node $ver installed to ~/.local/node"
}

py_present() {
  case "$1" in
    python3-pip) python3 -m pip --version >/dev/null 2>&1; return $?;;
    python3-venv)
      local d rc
      d="$(mktemp -d)" || return 1
      python3 -m venv --without-pip "$d/v" >/dev/null 2>&1 \
        && python3 -c 'import ensurepip' >/dev/null 2>&1; rc=$?
      rm -rf "$d"
      return $rc;;
  esac
  return 1
}

wirescope_mode() {
  local asked="" body="" folder="${1%/*}"
  case "${CLODEX_NO_WIRESCOPE:-}" in
    '') ;;
    1|true|yes|on) asked=off-asked ;;
    0|false|no|off) asked=on-asked ;;
    *) echo invalid; return ;;
  esac
  if [ -e "$1" ] || [ -L "$1" ]; then
    if [ -L "$1" ] || [ ! -f "$1" ] || [ ! -r "$1" ] || IFS= read -r -d '' body < "$1" \
      || [ "$body" != $'[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n' ]; then
      echo unrecognized; return
    fi
    echo "${asked:-off-kept}"
  elif [ -d "$folder" ] && [ ! -x "$folder" ]; then echo unrecognized
  else echo "${asked:-on-default}"
  fi
}

wirescope_env_word() {
  local entry="" word=unread
  [ -f "$1" ] && [ -r "$1" ] && while IFS= read -r -d '' entry; do
    word=unset
    case "$entry" in
      CLODEX_WIRESCOPE=off) word=off; break ;;
      CLODEX_WIRESCOPE=*) word=other; break ;;
    esac
  done 2>/dev/null < "$1"
  [ "$word" = unset ] && [ -n "$entry" ] && word=unread
  echo "$word"
}

wirescope_env_report() {
  case "$1:$2" in
    off-kept:off|off-asked:off)
      echo "::log wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE=off, as chosen"
      echo "::wirescope-off-env off" ;;
    on-asked:unset|on-default:unset)
      echo "::log wirescope off switch after the restart: the node's process was started without CLODEX_WIRESCOPE, as chosen"
      echo "::wirescope-off-env unset" ;;
    on-asked:off|on-default:off)
      echo "::log wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE=off although this run left no off switch of the installer; something else sets it, such as another unit file or the user manager's environment"
      echo "::wirescope-off-env off-unexpected" ;;
    off-kept:unset|off-asked:unset)
      echo "::log wirescope off switch after the restart: the node's process was started without CLODEX_WIRESCOPE although the installer's off switch is in place; something else removes or overrides it"
      echo "::wirescope-off-env unset-unexpected" ;;
    off-kept:other|off-asked:other|on-asked:other|on-default:other)
      echo "::log wirescope off switch after the restart: the node's process was started with CLODEX_WIRESCOPE set to a value that is not off, which the installer does not write; the node decides what that value means"
      echo "::wirescope-off-env other" ;;
    *)
      echo "::log wirescope off switch after the restart: the environment the node's process was started with could not be read, so nothing is known about it"
      echo "::wirescope-off-env unread" ;;
  esac
}

# --- preflight: the tools the rest of the script assumes -------------------
step preflight
command -v git  >/dev/null 2>&1 || fail preflight "git-not-found"
command -v curl >/dev/null 2>&1 || fail preflight "curl-not-found"
# Decided before ensure_node and sys-deps, applied only in the service step: a run that stops in between leaves the host's drop-in as it was.
WIRESCOPE_CONF="$UNIT_DIR/clodex.service.d/wirescope.conf"
[ "$IS_MAC" = "1" ] && WIRESCOPE_CONF=""
WIRESCOPE_MODE="$(wirescope_mode "$WIRESCOPE_CONF")"
case "$WIRESCOPE_MODE" in
  off-asked|off-kept) WIRESCOPE_OFF=1 ;;
  on-asked|on-default) WIRESCOPE_OFF=0 ;;
  unrecognized)
    echo "::log clodex.service.d/wirescope.conf is not the file this installer writes, or this user cannot open it or its folder; give this user access to both, or move the file away, or restore its two lines ([Service] and Environment=CLODEX_WIRESCOPE=off), then run again"
    fail preflight "wirescope-dropin-unrecognized" ;;
  *) fail preflight "wirescope-choice-invalid" ;;
esac
[ "$IS_MAC" = "1" ] || case "$WIRESCOPE_MODE" in
  off-kept) echo "::log wirescope off switch (clodex.service.d/wirescope.conf): this host already holds it and no flag was given, so it stays; --wirescope removes it"; echo "::wirescope-off kept" ;;
  off-asked) echo "::log wirescope off switch (clodex.service.d/wirescope.conf): asked for with --no-wirescope, to be written in the service step; --wirescope removes it"; echo "::wirescope-off asked" ;;
  on-asked) echo "::log wirescope off switch (clodex.service.d/wirescope.conf): its removal was asked for with --wirescope; a file this host holds is to be removed in the service step"; echo "::wirescope-off removal-asked" ;;
  on-default) echo "::log wirescope off switch (clodex.service.d/wirescope.conf): this host holds none and no flag was given, so none is added"; echo "::wirescope-off none" ;;
esac
ensure_node
command -v npm  >/dev/null 2>&1 || fail preflight "npm-not-found"
# systemctl gates the Linux service step only; a mac never installs a unit.
[ "$IS_MAC" = "1" ] || command -v systemctl >/dev/null 2>&1 || fail preflight "systemctl-not-found"
ok preflight

# --- sys-deps: the node-pty build toolchain (headless engine, no Electron) --
# The remote node runs the HEADLESS engine (node headless-main.js): no Electron,
# no Xvfb, no GUI libs. The ONLY native piece is node-pty, so the system deps are
# just its build toolchain (a C++ compiler + make + python3 for node-gyp). Family
# aware: apt on Debian/Ubuntu, dnf/yum on RHEL/AL2023 — the old apt-only logic ran
# `dpkg -s` on rpm boxes and flagged everything missing → a bogus apt need-sudo.
# Only touches the package manager if something's actually missing (idempotent).
step sys-deps
if [ "$IS_MAC" = "1" ]; then
  log "macOS: skipping system packages (node-pty builds against the Xcode CLT here)"
  ok sys-deps
elif command -v apt-get >/dev/null 2>&1; then
  # Debian/Ubuntu: build-essential (gcc/g++/make) + python3 for node-gyp, plus
  # python3-venv/python3-pip for the wirescope managed venv (Debian's python3
  # can't create venvs without python3-venv; AL-style pipless venvs exist too).
  # Wirescope opted out → the venv/pip packages are dead weight; skip them
  # (best-effort dep trim — python3 itself stays, node-gyp needs it).
  APT_PKGS="build-essential python3 python3-venv python3-pip"
  [ "$WIRESCOPE_OFF" = "1" ] && APT_PKGS="build-essential python3"
  missing=""
  for p in $APT_PKGS; do
    case "$p" in
      python3-venv|python3-pip) py_present "$p" || missing="$missing $p";;
      *) dpkg -s "$p" >/dev/null 2>&1 || missing="$missing $p";;
    esac
  done
  if [ -n "$missing" ]; then
    log "missing:$missing"
    if can_sudo; then
      $SUDO apt-get update -qq || fail sys-deps "apt-update-failed"
      $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $missing \
        || fail sys-deps "apt-install-failed"
    else
      need_sudo "install the node-pty build toolchain" \
        "sudo apt-get update" \
        "sudo DEBIAN_FRONTEND=noninteractive apt-get install -y$missing"
    fi
  fi
  ok sys-deps
elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
  # RHEL/Fedora/Amazon Linux: gcc-c++ + make + python3 for node-gyp, plus
  # python3-pip — AL2023's base python3 creates venvs WITHOUT pip (ensurepip is
  # split out), which breaks the wirescope managed venv.
  PM="yum"; command -v dnf >/dev/null 2>&1 && PM="dnf"
  RPM_PKGS="gcc-c++ make python3 python3-pip"
  [ "$WIRESCOPE_OFF" = "1" ] && RPM_PKGS="gcc-c++ make python3"
  missing=""
  for p in $RPM_PKGS; do
    case "$p" in
      python3-pip) py_present "$p" || missing="$missing $p";;
      *) rpm -q "$p" >/dev/null 2>&1 || missing="$missing $p";;
    esac
  done
  if [ -n "$missing" ]; then
    log "missing:$missing"
    if can_sudo; then
      $SUDO $PM install -y $missing || fail sys-deps "$PM-install-failed"
    else
      need_sudo "install the node-pty build toolchain" \
        "sudo $PM install -y$missing"
    fi
  fi
  ok sys-deps
else
  # No known package manager — assume the toolchain is present (the npm rebuild
  # step fails distinguishably if it isn't) rather than blocking the deploy.
  log "no apt/dnf/yum found — assuming the node-pty build toolchain is present"
  ok sys-deps
fi
if command -v docker >/dev/null 2>&1 && ! docker compose version >/dev/null 2>&1; then
  log "docker is installed but the Compose plugin is missing — sandboxes will not start; on Debian/Ubuntu: sudo apt-get install docker-compose-v2"
fi

# --- source: clone or fast-forward to origin/<BRANCH> ----------------------
step source
if [ -d "$SRC_DIR/.git" ]; then
  case "$BRANCH" in *\**) fail source "git-fetch-failed" ;; esac
  git -C "$SRC_DIR" fetch --quiet origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"           || fail source "git-fetch-failed"
  git -C "$SRC_DIR" checkout --quiet "$BRANCH" 2>/dev/null   || git -C "$SRC_DIR" checkout --quiet -b "$BRANCH" "origin/$BRANCH" || fail source "git-checkout-failed"
  git -C "$SRC_DIR" reset --hard --quiet "origin/$BRANCH"    || fail source "git-reset-failed"
else
  git clone --quiet --branch "$BRANCH" "$REPO_URL" "$SRC_DIR" || fail source "git-clone-failed"
fi
cd "$SRC_DIR" || fail source "cd-failed"
# Record WHAT got deployed — the ref + short commit sha. A stdout ::log marker
# (not the stderr log() helper) so it rides BOTH the ssh trail and the ssm
# wrapper's ^:: filter; parses grammar-generically to {type:'log'} in both
# parsers (no new marker kind). BRANCH is the already-provided ref; the sha is
# git's own output, no caller data. Makes "box cloned the wrong ref" visible.
DEPLOYED_SHA="$(git -C "$SRC_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "::log deployed $BRANCH@$DEPLOYED_SHA"
ok source

# The HEADLESS engine needs the runtime deps + node-pty, NOT the Electron devDep
# (or its ~100MB binary / the chrome-sandbox SUID / electron-rebuild). This is
# the proven headless-image recipe: `npm ci --omit=dev --ignore-scripts` installs
# a clean prod-only tree — and because `ci` wipes node_modules first, it also
# CONVERGES an existing Electron-flavor node (old electron + Electron-ABI node-pty
# gone) to the headless shape in one shot. `--ignore-scripts` skips our
# Electron-dev-only postinstall (dev-rename-electron.js / fix-pty-helper.js); the
# node-pty native addon is then built against the NODE ABI by an explicit rebuild.
step npm-install
if [ "$IS_MAC" = "1" ]; then
  echo "::log macOS desktop checkout: installing with dev dependencies (Electron) and rebuilding node-pty for Electron"
  npm ci --no-audit --no-fund --loglevel=error >&2 \
    || fail npm-install "npm-ci-failed"
  if ! npx electron-rebuild >&2; then
    rm -rf node_modules/node-pty/build
    bash scripts/setup.sh --check --quiet >&2 \
      || fail npm-install "electron-rebuild-failed-and-prebuilt-node-pty-cannot-spawn-under-electron"
    echo "::log electron-rebuild failed; node-pty spawns under Electron with its prebuilt addon, using that"
  fi
else
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >&2 \
    || fail npm-install "npm-ci-failed"
  npm_config_build_from_source=true npm rebuild node-pty >&2 || fail npm-install "node-pty-rebuild-failed"
fi
ok npm-install

# --- clodexctl: on PATH next to the node ensure_node links ------------------
link_clodexctl() {
  mkdir -p "$HOME/.local/bin" \
    && ln -sf "$SRC_DIR/cli/bin/clodexctl.js" "$HOME/.local/bin/clodexctl"
}
step clodexctl
link_clodexctl || fail clodexctl "clodexctl-link-failed"
ok clodexctl

# --- ui-settings.json: enable the peer server, MERGE (don't clobber) --------
step settings
( umask 077; mkdir -p "$CONFIG_DIR" )
chmod 700 "$CONFIG_DIR"
node -e '
const fs = require("fs");
const [p, portStr] = process.argv.slice(1);
const port = parseInt(portStr, 10);
let s = {};
try { s = JSON.parse(fs.readFileSync(p, "utf8")) || {}; } catch {}
s.remoteEnabled = true;
s.remotePort = port;
const tmp = p + ".tmp." + process.pid;
fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
fs.chmodSync(tmp, 0o600);
fs.renameSync(tmp, p);
' "$SETTINGS" "$PORT" >&2 || fail settings "ui-settings-merge-failed"
ok settings

# --- agent-clis: the claude/codex/muse/clodent CLIs a spawn will exec ---------
# The engine spawns the agent CLIs as child PTYs; without the binaries on PATH
# the child dies on execvp with a bare code-1 (the exact silent-death this step
# prevents). Install them with the same one-liners the GUI's "Install <tool>…"
# button runs (tool-doctor.js): claude/codex/muse via curl|sh into ~/.local/bin,
# clodent via `npm i -g --prefix ~/.local` (also ~/.local/bin). BEST-EFFORT: a
# node that only runs bash sessions is legitimate, so a failed install is logged
# but NEVER fails the deploy and NEVER needs sudo. Idempotent: a present CLI is
# skipped. macOS: skipped too (the desktop app manages its own tools).
step agent-clis
if [ "$IS_MAC" = "1" ]; then
  log "macOS: skipping agent-CLI install (desktop app manages its own tools)"
  ok agent-clis
else
  if command -v claude >/dev/null 2>&1; then
    log "claude already present — skipping"
  else
    log "installing claude CLI (native installer → ~/.local/bin)…"
    curl -fsSL https://claude.ai/install.sh | bash >&2 \
      && log "claude installed" \
      || log "claude install failed (best-effort) — a Claude spawn will fail until it is installed"
  fi
  if command -v codex >/dev/null 2>&1; then
    log "codex already present — skipping"
  else
    log "installing codex CLI (native installer → ~/.local/bin)…"
    curl -fsSL https://chatgpt.com/codex/install.sh | sh >&2 \
      && log "codex installed" \
      || log "codex install failed (best-effort) — a Codex spawn will fail until it is installed"
  fi
  if command -v muse >/dev/null 2>&1 || [ -x "$HOME/.local/bin/muse" ]; then
    log "muse already present — skipping"
  else
    log "installing muse CLI (launcher → ~/.local/bin)…"
    mkdir -p "$HOME/.local/bin" \
      && curl -fsSL https://api.meta.ai/muse-launcher.sh -o "$HOME/.local/bin/muse" \
      && chmod +x "$HOME/.local/bin/muse" \
      && MUSE_LAUNCHER_INSTALL=1 MUSE_LOGIN=0 "$HOME/.local/bin/muse" >&2 \
      && log "muse installed" \
      || log "muse install failed (best-effort) — a Muse spawn will fail until it is installed"
  fi
  if command -v clodent >/dev/null 2>&1 || [ -x "$HOME/.local/bin/clodent" ]; then
    log "clodent already present — skipping"
  else
    log "installing clodent CLI (npm → ~/.local/bin)…"
    if npm i -g --prefix "$HOME/.local" clodent --no-audit --no-fund --loglevel=error >&2; then
      log "clodent installed"
      mkdir -p "$HOME/.clodent" && chmod 700 "$HOME/.clodent"
      log "clodent reads its API key from ~/.clodent/settings.json env (ANTHROPIC_API_KEY) — place it there, mode 0600"
    else
      log "clodent install failed (best-effort) — a clodent spawn will fail until it is installed"
    fi
  fi
  for f in "$HOME/.profile" "$HOME/.bashrc"; do
    grep -qs '^export TBH_CREDENTIAL_BACKEND=file$' "$f" || echo 'export TBH_CREDENTIAL_BACKEND=file' >> "$f"
  done
  # Onboarding pre-seed (T42): a fresh claude shows a first-run wizard (theme/ANSI
  # prompt) before it is usable, which blinds a headless spawn. Seed ~/.claude.json
  # with onboarding-complete state IF ABSENT — never overwrite an existing file
  # (the user's real config or a prior deploy's seed). Keys verified against a live
  # ~/.claude.json. No codex twin: codex has no equivalent single-file
  # onboarding-complete flag (~/.codex/config.toml is per-project trust), so skip it.
  if [ ! -e "$HOME/.claude.json" ]; then
    printf '%s\n' '{"hasCompletedOnboarding": true, "theme": "dark"}' > "$HOME/.claude.json" \
      && log "seeded ~/.claude.json (onboarding-complete)" \
      || log "could not seed ~/.claude.json (best-effort) — first claude spawn may show the onboarding wizard"
  else
    log "~/.claude.json present — leaving it untouched"
  fi
  ok agent-clis
fi

# --- systemd --user service + linger ---------------------------------------
# macOS: Bogdan's ruling — "if it is a mac we don't make it start automatically".
# No unit, no linger; a fresh mac deploy ends with a manual first start, and the
# update path just restarts the already-running app via POST /api/restart (fired
# by the wizard after the script succeeds), which needs no service manager.
step service
if [ "$IS_MAC" = "1" ]; then
  log "macOS: auto-start not configured — start Clodex manually (npm start) or use the app"
  log "macOS: without the app, in $SRC_DIR: node headless-main.js --background starts it detached, node headless-main.js --stop stops it"
  # No systemd on macOS, so there's no unit drop-in to carry a Claude token —
  # the desktop app manages its own auth. Say so rather than silently dropping it.
  [ -n "${CLODEX_CLAUDE_TOKEN:-}" ] && log "macOS: --claude-token-file ignored (no systemd unit; the app manages Claude auth)"
  [ "$WIRESCOPE_OFF" = "1" ] && log "macOS: --no-wirescope noted, but no systemd unit to carry it — export CLODEX_WIRESCOPE=off yourself"
  echo "::wire-token none"
  [ -n "${CLODEX_WEB_PAGE:-}" ] && echo "::log web page choice has no effect on macOS (no service is installed)"
  ok service
else
mkdir -p "$UNIT_DIR"
wire_settings_token() {
  if [ -e "$1" ] && [ ! -r "$1" ]; then return 0; fi
  grep -q '^[[:space:]]*CLODEX_REMOTE_TOKEN=.*[^[:space:]]' "$1" 2>/dev/null
}
wire_token_choice() {
  local choice="${CLODEX_WIRE_GATE:-}" file=missing conf=none settings=0 chosen=0 named="" plain="" line=""
  case "$choice" in
    ''|token|rotate|decline) ;;
    *) echo stop-wire-choice-invalid; return ;;
  esac
  if ! [ -d "${4%/*}" ] || ! [ -x "${4%/*}" ] || { { [ -e "${2%/*}" ] || [ -L "${2%/*}" ]; } && ! { [ -d "${2%/*}" ] && [ -x "${2%/*}" ]; }; }; then
    echo stop-unit-folder-unusable; return
  fi
  if [ -e "$1" ] || [ -L "$1" ]; then
    file=invalid
    if [ -n "$(find "$1" -prune -type f -user "$(id -u)" -perm 600 2>/dev/null)" ] \
      && [ "$(grep -c '[^[:space:]]' "$1" 2>/dev/null)" = "1" ]; then file=valid; fi
  fi
  if [ -e "$2" ] || [ -L "$2" ]; then
    conf=invalid
    if [ -f "$2" ] && [ -r "$2" ]; then
      while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
          Environment=CLODEX_REMOTE_TOKEN_FILE=*) named="${line#*_FILE=}" ;;
          Environment=CLODEX_REMOTE_TOKEN=*) plain="${line#*_TOKEN=}"; plain="${plain//[[:space:]]/}" ;;
        esac
      done < "$2"
      [ "$named" = "%h/.config/clodex/tokens/remote-token" ] && named="$1"
      if [ "$named" = "$1" ] && [ "$file" = "valid" ]; then chosen=1; fi
      if [ -n "$plain" ] && { [ -z "$named" ] || [ "$5" != "1" ]; }; then conf=plain
      elif [ "$named" = "$1" ]; then
        conf=file
        if [ "$5" != "1" ] && [ "$file" = "valid" ]; then conf=none; fi
      fi
    fi
  fi
  if wire_settings_token "$3"; then settings=1; fi
  if [ "$choice" = "decline" ] && { [ "$file" = "valid" ] || [ "$conf" = "plain" ] || [ "$settings" = "1" ]; }; then
    echo stop-decline-on-gated; return
  fi
  if [ "$settings:$conf:$choice" = "1:plain:rotate" ]; then echo stop-token-in-settings; return; fi
  if [ "$settings:$chosen:$conf" = "1:1:none" ]; then echo stop-token-file-unused; return; fi
  if [ "$settings" = "1" ] && [ "$chosen" = "0" ]; then
    case "$conf:$choice" in
      file:token|file:rotate) echo "stop-token-file-$file"; return ;;
      invalid:*) ;;
      *:token) echo other; return ;;
      *:rotate) echo stop-token-in-settings; return ;;
    esac
  fi
  case "$conf:$file" in
    invalid:*) echo stop-token-dropin-invalid ;;
    file:valid|plain:*)
      if [ "$choice" = "rotate" ]; then echo rotate; else echo keep; fi ;;
    file:missing|*:invalid)
      case "$choice" in
        token|rotate) echo rotate ;;
        *) echo "stop-token-file-$file" ;;
      esac ;;
    none:valid)
      case "$choice" in
        token) echo adopt ;;
        rotate) echo rotate ;;
        *) echo stop-token-file-unused ;;
      esac ;;
    *)
      if [ "$settings" = "1" ]; then echo other
      elif [ "$choice" = "decline" ]; then echo decline
      elif [ "$choice" = "token" ]; then echo create
      elif [ "${CLODEX_WIRE_GATE_FRESH:-}" = "token" ] && [ ! -e "$4" ] && [ ! -L "$4" ]; then echo create
      else echo none
      fi ;;
  esac
}
wire_token_plan() {
  local word="" folder="${2%/*}"
  word="$(wire_token_choice "$@")"
  case "$word" in
    create|rotate|adopt)
      [ -d "$folder" ] || folder="${4%/*}"
      [ -w "$folder" ] || word=stop-wire-dropin-unwritable ;;
  esac
  echo "$word"
}
wire_token_make() (
  umask 077
  dir="${1%/*}"
  [ ! -d "$1" ] && mkdir -p "$dir" && chmod 700 "$dir" || exit 1
  tmp="$(mktemp "$dir/.remote-token.XXXXXX")" || exit 1
  trap 'rm -f "$tmp"' EXIT
  od -An -v -N24 -tx1 /dev/urandom | tr -d ' \n' > "$tmp" || exit 1
  echo >> "$tmp" || exit 1
  [ "$(LC_ALL=C grep -Ecx '[0-9a-f]{48}' "$tmp")" = "1" ] || exit 1
  chmod 600 "$tmp" && mv -f "$tmp" "$1"
)
wire_dropin_write() (
  umask 077
  mkdir -p "${WIRE_DROPIN%/*}" && rm -f "$WIRE_DROPIN.tmp" || exit 1
  if [ "$WIRE_SOURCE_READS_FILE" = "1" ]; then
    printf '[Service]\nEnvironment=CLODEX_REMOTE_TOKEN_FILE=%%h/.config/clodex/tokens/remote-token\n' > "$WIRE_DROPIN.tmp" || exit 1
  else
    { printf '[Service]\n' && sed -n '/[^[:space:]]/{s/%/%%/g;s/^[[:space:]]*/Environment=CLODEX_REMOTE_TOKEN=/;s/[[:space:]]*$//;p;}' "$WIRE_FILE"; } > "$WIRE_DROPIN.tmp" || exit 1
  fi
  mv -f "$WIRE_DROPIN.tmp" "$WIRE_DROPIN"
)
wire_marker_is() {
  [ -f "$1" ] && [ ! -L "$1" ]
}
wire_marker_write() (
  umask 077
  mkdir -p "${1%/*}" && [ ! -L "$1" ] && : > "$1"
)
wire_marker_drop() {
  wire_marker_is "$1" || return 0
  rm -f "$1" || echo "::log could not remove ${1##*/}"
}
wire_stopped_word() {
  case "$1" in inactive|failed) ;; *) echo open-not-stopped; return ;; esac
  case "$2" in disabled|not-found) echo stopped ;; *) echo open-not-stopped ;; esac
}
# enable-linger so the --user service runs without an active login session.
if ! loginctl show-user "$USER" 2>/dev/null | grep -q 'Linger=yes'; then
  loginctl enable-linger 2>/dev/null
fi
if ! loginctl show-user "$USER" 2>/dev/null | grep -q 'Linger=yes'; then
  if can_sudo; then
    $SUDO loginctl enable-linger "$USER" || fail service "enable-linger-failed"
  else
    need_sudo "enable systemd linger (run the service with no active login)" \
      "sudo loginctl enable-linger $USER"
  fi
fi
WIRE_FILE="$HOME/.config/clodex/tokens/remote-token"
WIRE_DECLINED="$HOME/.config/clodex/tokens/wire-declined"
WIRE_UNSEEN="$HOME/.config/clodex/tokens/wire-gate-unseen"
WIRE_DROPIN="$UNIT_DIR/clodex.service.d/remote-token.conf"
WIRE_SOURCE_READS_FILE=0
[ -f "$SRC_DIR/node-secrets.js" ] && WIRE_SOURCE_READS_FILE=1
WIRE_UNIT_NEW=1
if [ -e "$UNIT_DIR/clodex.service" ] || [ -L "$UNIT_DIR/clodex.service" ]; then WIRE_UNIT_NEW=0; fi
WIRE_PLAN="$(wire_token_plan "$WIRE_FILE" "$WIRE_DROPIN" "$CONFIG_DIR/remote.env" "$UNIT_DIR/clodex.service" "$WIRE_SOURCE_READS_FILE")"
WIRE_ADVICE="$WIRE_PLAN"
if wire_settings_token "$CONFIG_DIR/remote.env"; then
  WIRE_DROPIN_THERE=0
  [ -e "$WIRE_DROPIN" ] && WIRE_DROPIN_THERE=1
  case "$WIRE_PLAN:$WIRE_DROPIN_THERE" in
    stop-token-file-missing:1|stop-token-file-invalid:1|stop-token-file-unused:0|stop-token-dropin-invalid:*) WIRE_ADVICE="$WIRE_PLAN-settings" ;;
    stop-token-file-invalid:0) WIRE_ADVICE=stop-token-file-invalid-stray ;;
    stop-token-file-unused:1) WIRE_ADVICE=stop-token-file-unused-named ;;
  esac
fi
case "$WIRE_ADVICE" in
  stop-token-file-missing-settings) echo "::log the service is set to use a wire token file that is missing and remote.env holds a wire token or cannot be read; put the file back or remove remote-token.conf, then run again" ;;
  stop-token-file-invalid-settings) echo "::log the service is set to use a wire token file that is not usable (it must be a regular file of this user with mode 600 and one line) and remote.env holds a wire token or cannot be read; put a usable file back, or remove remote-token.conf and move the file away, then run again" ;;
  stop-token-file-unused-settings) echo "::log remote.env holds a wire token or cannot be read, and the token file is not used; move the file away, then run again" ;;
  stop-token-dropin-invalid-settings) echo "::log remote-token.conf cannot be read or does not name the wire token file, and remote.env holds a wire token or cannot be read; if remote-token.conf names another file the node may be using that one, so removing it can change the node's token; repair or remove remote-token.conf, then run again" ;;
  stop-token-file-invalid-stray) echo "::log remote.env holds a wire token or cannot be read, and a token file that is not usable lies beside it; move the file away, then run again" ;;
  stop-token-file-unused-named) echo "::log remote.env holds a wire token or cannot be read, and this version of the service does not use the token file; remove remote-token.conf and move the file away, then run again" ;;
  stop-wire-choice-invalid) echo "::log CLODEX_WIRE_GATE is set to something else than token, rotate or decline; run again with one of these, or without it" ;;
  stop-unit-folder-unusable) echo "::log the service's unit folder (~/.config/systemd/user) is missing, is not a folder or cannot be searched, or something at its drop-in folder (clodex.service.d) is not a folder this user can search; no wire token was made, and no service was installed or restarted; make the unit folder a folder this user can search, repair or move away anything at clodex.service.d that is not one, then run again" ;;
  stop-wire-dropin-unwritable) echo "::log the installer writes the file that makes the service use the wire token into the drop-in folder (clodex.service.d) under the service's unit folder (~/.config/systemd/user), and this user cannot write there (that drop-in folder is not writable, or it is not there and the unit folder is not writable); no wire token was made or replaced, and no service was installed or restarted; make the drop-in folder, or the unit folder when there is no drop-in folder, writable by this user, then run again" ;;
  stop-token-file-missing) echo "::log the service is set to use a wire token file that is not there; put the file back, or run again with CLODEX_WIRE_GATE=rotate to make a new token" ;;
  stop-token-file-invalid) echo "::log the wire token file is not usable: it must be a regular file of this user with mode 600 and one line; repair it, or run again with CLODEX_WIRE_GATE=rotate to make a new token" ;;
  stop-token-file-unused) echo "::log a wire token file exists but nothing makes this version of the service use it, so the node would start open; run again with CLODEX_WIRE_GATE=token to use it, or CLODEX_WIRE_GATE=rotate to make a new token" ;;
  stop-token-dropin-invalid) echo "::log remote-token.conf cannot be read or does not name the wire token; repair or remove it, then run again with CLODEX_WIRE_GATE=token" ;;
  stop-token-in-settings) echo "::log this node has its wire token in its settings (remote.env, or a value in remote-token.conf) and the installer never replaces a token there; run again with CLODEX_WIRE_GATE=token to keep it, or remove it there first" ;;
  stop-decline-on-gated) echo "::log this node has a wire token and the installer never opens such a node; run again without CLODEX_WIRE_GATE to keep the token" ;;
esac
if [ "$WIRE_PLAN" = "create" ] && [ "$WIRE_UNIT_NEW" = "1" ]; then
  wire_marker_write "$WIRE_UNSEEN" || fail service "wire-gate-unseen-write-failed"
fi
case "$WIRE_PLAN" in
  stop-*) fail service "${WIRE_PLAN#stop-}" ;;
  create|rotate)
    wire_token_make "$WIRE_FILE" || fail service "wire-token-write-failed"
    wire_dropin_write || fail service "wire-dropin-write-failed" ;;
  adopt) wire_dropin_write || fail service "wire-dropin-write-failed" ;;
  decline)
    ( umask 077; mkdir -p "${WIRE_DECLINED%/*}" && : > "$WIRE_DECLINED" ) || fail service "wire-declined-write-failed" ;;
  keep|other|none) ;;
  *) fail service "wire-token-plan-failed" ;;
esac
case "$WIRE_PLAN" in
  create|adopt|rotate) wire_marker_drop "$WIRE_DECLINED" ;;
esac
case "$WIRE_PLAN" in
  create) echo "::wire-token created" ;;
  rotate) echo "::wire-token rotated" ;;
  keep|adopt) echo "::wire-token kept" ;;
  decline) echo "::wire-token declined" ;;
  *) echo "::wire-token $WIRE_PLAN" ;;
esac
# Install/refresh the unit from the repo copy, pinning WorkingDirectory to the
# actual source dir (the repo unit uses %h/wb-wrap-ui; honor a CLODEX_SRC override).
sed "s#^WorkingDirectory=.*#WorkingDirectory=$SRC_DIR#" "$SRC_DIR/peering/clodex.service" > "$UNIT_DIR/clodex.service" \
  || fail service "unit-install-failed"
web_page_mode() {
  local chosen=socket fresh=socket
  [ "$2" = "1" ] || { chosen=unsupported; fresh=port-old-source; }
  case "${CLODEX_WEB_PAGE:-}" in
    port) echo port; return ;;
    socket) echo "$chosen"; return ;;
  esac
  if [ -e "$1" ] && [ ! -r "$1" ]; then echo unreadable; return; fi
  if grep -q '^Environment=CLODEX_WEB_SOCKET=' "$1" 2>/dev/null; then echo "$chosen"
  elif grep -q '^Environment=CLODEX_WEB_PORT=' "$1" 2>/dev/null; then echo port
  elif [ "${CLODEX_WEB_PAGE_FRESH:-}" = "socket" ]; then echo "$fresh"
  else echo port
  fi
}
web_socket_path_ok() (
  LC_ALL=C
  [ "${#1}" -le 100 ] || exit 1
  case "$1" in
    *[!A-Za-z0-9._/-]*|*//*|*/./*|*/../*) exit 1 ;;
    /*) exit 0 ;;
  esac
  exit 1
)
case "${CLODEX_WEB_PAGE:-}" in
  ''|socket|port) ;;
  *) fail service "web-page-choice-invalid" ;;
esac
# A drop-in (not the unit body) keeps the shipped unit generic and
# survives a unit refresh. daemon-reload/restart below picks it up.
WEB_DROPIN_DIR="$UNIT_DIR/clodex.service.d"
mkdir -p "$WEB_DROPIN_DIR" || fail service "web-dropin-mkdir-failed"
WEB_SOCKET_SOURCE=0
[ -e "$SRC_DIR/web-socket-path.js" ] && WEB_SOCKET_SOURCE=1
WEB_PAGE="$(web_page_mode "$WEB_DROPIN_DIR/web.conf" "$WEB_SOCKET_SOURCE")"
if [ "$WEB_PAGE" = "unreadable" ]; then
  echo "::log web.conf exists but this user cannot read it; fix its owner or mode, or deploy over ssh with --web-page socket|port"
  fail service "web-dropin-unreadable"
fi
if [ "$WEB_PAGE" = "unsupported" ]; then
  echo "::log this source cannot serve the web page on a socket file; deploy with --web-page port, or a newer source"
  fail service "web-socket-unsupported-by-source"
fi
if [ "$WEB_PAGE" = "socket" ]; then
  WEB_SOCKET="$XDG_RUNTIME_DIR/clodex-web/web.sock"
  web_socket_path_ok "$WEB_SOCKET" || fail service "web-socket-path-invalid"
  printf '[Service]\nEnvironment=CLODEX_WEB_SOCKET=%s\n' "$WEB_SOCKET" > "$WEB_DROPIN_DIR/web.conf.tmp" \
    || fail service "web-dropin-write-failed"
  mv -f "$WEB_DROPIN_DIR/web.conf.tmp" "$WEB_DROPIN_DIR/web.conf" \
    || fail service "web-dropin-write-failed"
  echo "::log web page on a socket file"
  echo "::web-socket $WEB_SOCKET"
else
  WEB_PORT=$((PORT + 1))
  printf '[Service]\nEnvironment=CLODEX_WEB_PORT=%s\nEnvironment=CLODEX_WEB_HOST=127.0.0.1\n' "$WEB_PORT" > "$WEB_DROPIN_DIR/web.conf.tmp" \
    || fail service "web-dropin-write-failed"
  mv -f "$WEB_DROPIN_DIR/web.conf.tmp" "$WEB_DROPIN_DIR/web.conf" \
    || fail service "web-dropin-write-failed"
  echo "::log web port $WEB_PORT"
  if [ "$WEB_PAGE" = "port-old-source" ]; then
    echo "::log this source has no socket page: the web page is on a loopback port"
  elif [ -z "${CLODEX_WEB_PAGE:-}" ] && [ "${CLODEX_WEB_PAGE_FRESH:-}" = "socket" ]; then
    echo "::log web page stays on its port (existing install); deploy with --web-page socket to move it"
  fi
fi
printf '[Service]\nEnvironment=TBH_CREDENTIAL_BACKEND=file\n' > "$WEB_DROPIN_DIR/muse.conf" \
  || fail service "muse-dropin-write-failed"
wirescope_apply() {
  case "$1" in
    off-asked)
      rm -f "$2.tmp" && printf '[Service]\nEnvironment=CLODEX_WIRESCOPE=off\n' > "$2.tmp" \
        && mv -f "$2.tmp" "$2" || return 1 ;;
    on-asked) rm -f "$2" || return 2 ;;
  esac
}
wirescope_apply "$WIRESCOPE_MODE" "$WEB_DROPIN_DIR/wirescope.conf"
case $? in
  0) ;;
  2) fail service "wirescope-dropin-remove-failed" ;;
  *) fail service "wirescope-dropin-write-failed" ;;
esac
# Claude auth (ssh flavor): if a token rode the ssh stdin (CLODEX_CLAUDE_TOKEN,
# set by the deploy preamble — never argv, never ps), write it into a file a unit
# drop-in names so the engine spawns `claude` already authenticated. printf is a shell
# builtin (token never in a process arg list); the file is 0600, owned by this
# user; done BEFORE daemon-reload/restart below so the restart picks it up. The
# ssm flavor does NOT use this path — it delivers the token over the wire.
if [ -n "${CLODEX_CLAUDE_TOKEN:-}" ]; then
  DROPIN_DIR="$UNIT_DIR/clodex.service.d"
  ( umask 077; mkdir -p "$DROPIN_DIR" ) || fail service "token-dropin-mkdir-failed"
  if [ -f "$SRC_DIR/node-secrets.js" ]; then
    TOKEN_DIR="$HOME/.config/clodex/tokens"
    ( umask 077; mkdir -p "$TOKEN_DIR"; rm -f "$TOKEN_DIR/claude-token"; printf '%s\n' "$CLODEX_CLAUDE_TOKEN" > "$TOKEN_DIR/claude-token" ) \
      || fail service "token-file-write-failed"
    chmod 700 "$TOKEN_DIR" 2>/dev/null || true
    ( umask 077; printf '[Service]\nEnvironment=CLAUDE_CODE_OAUTH_TOKEN_FILE=%%h/.config/clodex/tokens/claude-token\n' > "$DROPIN_DIR/claude-token.conf" ) \
      || fail service "token-dropin-write-failed"
  else
    ( umask 077; printf '[Service]\nEnvironment=CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$CLODEX_CLAUDE_TOKEN" > "$DROPIN_DIR/claude-token.conf" ) \
      || fail service "token-dropin-write-failed"
  fi
  chmod 600 "$DROPIN_DIR/claude-token.conf" 2>/dev/null || true
  unset CLODEX_CLAUDE_TOKEN
  log "claude token drop-in written"
fi
systemctl --user daemon-reload            || fail service "daemon-reload-failed"
systemctl --user enable clodex.service >&2 || fail service "enable-failed"
chmod 700 "$HOME/.config/clodex" 2>/dev/null || true
chmod 600 "$HOME/.config/clodex/ui-settings.json" 2>/dev/null || true
# restart (not just `enable --now`): on the UPDATE path an OLD unit is already
# running — for a fresh Xvfb/Electron→headless flip the new ExecStart only takes
# effect on an actual restart, and `start` is a no-op on an already-active unit.
# `restart` starts a stopped unit too, so it covers the first-install case as well.
systemctl --user restart clodex.service >&2 || fail service "restart-failed"
ok service
fi

# --- verify: the box answers the peer protocol we just enabled -------------
# macOS: nothing auto-starts by design, so a fresh deploy legitimately has no app
# answering — never FAIL on silence. Probe briefly (~5s): if it answers (the
# update path, where the OLD app is still running when verify fires — its restart
# comes later from the wizard, and the next hello is the real version check) → ok;
# if silent → still ok, with a note to start it manually. Linux is unchanged
# (30s, fail on silence — the systemd service must have come up).
probe_hello() {
  # body plus a trailing status marker in one round-trip (no -f: we parse the
  # code ourselves; -f would suppress the 401 path we specifically want to see).
  curl -sS -m 3 -w ' HTTPCODE:%{http_code}' "http://127.0.0.1:$PORT/api/peer/hello" 2>/dev/null || true
}
step verify
if [ "$IS_MAC" = "1" ]; then
  hello=""
  for _ in $(seq 1 5); do
    hello="$(probe_hello)"
    case "$hello" in *'"app":"clodex"'*|*'HTTPCODE:401') break;; esac
    sleep 1
  done
  case "$hello" in
    *'"app":"clodex"'*|*'HTTPCODE:401') log "Clodex answering on :$PORT" ;;
    *) log "no Clodex answering on :$PORT — start it manually (npm start) or launch the app"
       log "without the app, in $SRC_DIR: node headless-main.js --background starts it detached, node headless-main.js --stop stops it" ;;
  esac
  ok verify
else
hello=""
for _ in $(seq 1 30); do
  hello="$(probe_hello)"
  case "$hello" in *'"app":"clodex"'*|*'HTTPCODE:401') break;; esac
  sleep 1
done
case "$hello" in
  *'"app":"clodex"'*|*'HTTPCODE:401') ok verify ;;
  *) fail verify "no-hello-on-127.0.0.1:$PORT-after-30s" ;;
esac
NODE_PID="$(systemctl --user show -p MainPID --value clodex.service 2>/dev/null)"
case "$NODE_PID" in
  ''|0|*[!0-9]*) WIRESCOPE_FOUND=unread ;;
  *) WIRESCOPE_FOUND="$(wirescope_env_word "/proc/$NODE_PID/environ")" ;;
esac
wirescope_env_report "$WIRESCOPE_MODE" "$WIRESCOPE_FOUND"
wire_hello_with_token() (
  umask 077
  head="$(mktemp "${WIRE_FILE%/*}/.hello-header.XXXXXX")" || exit 1
  trap 'rm -f "$head"' EXIT
  sed -n '/[^[:space:]]/{s/^[[:space:]]*/Authorization: Bearer /;s/[[:space:]]*$//;p;}' "$WIRE_FILE" > "$head" || exit 1
  curl -sS -m 3 -H @"$head" "http://127.0.0.1:$PORT/api/peer/hello" 2>/dev/null
)
case "$hello" in
  *'HTTPCODE:401') WIRE_GATE=gated ;;
  *) WIRE_GATE=open ;;
esac
case "$WIRE_GATE:$WIRE_PLAN" in
  open:create|open:rotate|open:keep|open:adopt|open:other)
    if [ "$WIRE_UNIT_NEW" = "1" ] || wire_marker_is "$WIRE_UNSEEN"; then
      systemctl --user stop clodex.service >&2
      systemctl --user disable clodex.service >&2
      case "$(wire_stopped_word "$(systemctl --user is-active clodex.service 2>/dev/null)" "$(systemctl --user is-enabled clodex.service 2>/dev/null)")" in
        stopped)
          echo "::log the new node answered without a token although one is set; its service was stopped and disabled"
          echo "::wire-gate stopped" ;;
        *)
          echo "::log the new node answered without a token although one is set, and its service could not be stopped and disabled"
          echo "::wire-gate open-not-stopped" ;;
      esac
    else
      echo "::log the node answers without a token although one is set; its service is still running"
      echo "::wire-gate open"
    fi
    fail service "wire-gate-not-in-effect" ;;
esac
echo "::wire-gate $WIRE_GATE"
WIRE_FILE_USED=0
case "$WIRE_PLAN" in
  create|rotate|adopt) WIRE_FILE_USED=1 ;;
  keep) grep -q '^Environment=CLODEX_REMOTE_TOKEN_FILE=.' "$WIRE_DROPIN" && WIRE_FILE_USED="$WIRE_SOURCE_READS_FILE" ;;
esac
if [ "$WIRE_FILE_USED" = "1" ]; then
  hello=""
  for _ in 1 2 3; do
    hello="$(wire_hello_with_token)"
    case "$hello" in *'"app":"clodex"'*) break;; esac
    sleep 1
  done
  case "$hello" in
    *'"app":"clodex"'*) log "the node accepts its wire token" ;;
    *)
      echo "::log the node asks for a token but did not accept the one in its token file"
      fail service "wire-token-not-accepted" ;;
  esac
fi
[ "$WIRE_GATE" = "gated" ] && wire_marker_drop "$WIRE_UNSEEN"
[ "$WIRE_GATE" = "gated" ] && wire_marker_drop "$WIRE_DECLINED"
fi

echo "::done"
