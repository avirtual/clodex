# docker/web/Dockerfile — the browser-frontend Clodex image (web-frontend Phase 4).
#
# This is the packaged form of the HEADLESS host (headless-main.js, plain Node)
# plus the web frontend (web-host.js + the esbuild bundle): `node headless-main.js`
# with CLODEX_WEB_PORT set stands up the same engine the Electron app runs and
# serves the browser client over WebSocket. The Electron desktop app is unrelated
# and unchanged — it never runs in here.
#
# NOTE: this is a DIFFERENT image from ../Dockerfile (the peering arc's
# SSH/systemd peer test-box). They share a directory, nothing else.
#
# Build context is the repo root (see docker/web/compose.yaml: context ../..),
# filtered by the repo-root .dockerignore.
#
#   docker compose -f docker/web/compose.yaml up --build

# ── Stage 1: builder — install the full deps and produce web-dist/index.html.
# --ignore-scripts skips node-pty's gyp build (not needed here), esbuild's
# platform binary arrives via optionalDependencies, and — critically — skips the
# electron devDep's binary download AND our postinstall (dev-rename-electron.js /
# fix-pty-helper.js are Electron-dev-only and have no business in the image).
FROM node:22-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build:web

FROM node:22-slim AS git-build
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils make gcc libc6-dev \
      libcurl4-openssl-dev libexpat1-dev zlib1g-dev libssl-dev libpcre2-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
ARG GIT_VERSION=2.56.0
ARG GIT_SHA256=26c56c296b38c0695b26fa95f475f1d01704d2d38e73465ca30b0b2f5dc789d3
RUN v="git-$GIT_VERSION.tar.xz" \
 && curl -fsSLO "https://mirrors.edge.kernel.org/pub/software/scm/git/$v" \
 && echo "$GIT_SHA256  $v" | sha256sum -c - \
 && tar -xJf "$v" && cd "${v%.tar.xz}" \
 && make -j"$(nproc)" prefix=/usr/local NO_TCLTK=1 NO_GETTEXT=1 NO_PERL=1 NO_PYTHON=1 NO_RUST=1 \
      USE_LIBPCRE2=1 INSTALL_SYMLINKS=1 SKIP_DASHED_BUILT_INS=1 DESTDIR=/git-root all strip install

# ── Stage 2: runtime — the headless host + the built bundle.
# node:22 (not 20) so node:sqlite exists — the wire shadow differ needs it;
# on 20 the engine logs "wire shadow unavailable" and spawns unshadowed.
FROM node:22-slim AS runtime

# bash/procps/ca-certificates for the engine + agents; python3/make/g++ are
# node-pty's build toolchain, kept in the final image DELIBERATELY: agents in the
# container will want to build things. python3-venv is for the wirescope
# supervisor: it builds its venv (`python3 -m venv` + pip) at first boot, and
# Debian ships venv/ensurepip as a separate package. The second line is the
# agent/bash-session toolbox — the everyday basics (fetch, JSON, edit, search)
# so a box session is usable out of the gate; anything beyond these is a
# `sudo apt-get install` away.
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash procps ca-certificates python3 python3-venv make g++ sudo \
      curl jq vim less tree unzip zip ripgrep openssh-client util-linux findutils wget \
      libcurl4 libexpat1 libpcre2-8-0 zlib1g \
 && rm -rf /var/lib/apt/lists/*
COPY --from=git-build /git-root/usr/local/ /usr/local/
RUN git --version | awk '{split($3,v,"."); if (v[1]<2 || (v[1]==2 && v[2]<45)) exit 1}'

# The agent CLIs, globally. Pin nothing — agents self-update.
RUN npm i -g @anthropic-ai/claude-code @openai/codex clodent \
 && npm cache clean --force

# Non-root user with a real home: agent-transport creates ~/.clodex 0700 and
# fixPathFromLoginShell runs `$SHELL -ilc`, so HOME + SHELL must be real.
# Passwordless sudo: agents in the box install their own tooling (apt-get vim,
# etc.). Root-inside-the-container is fine — the container is the isolation
# boundary, and the interesting state (volumes, host mounts) is reachable as
# the clodex user already; the host library mounts stay ro either way.
RUN userdel -r node \
 && useradd --uid 1001 --create-home --shell /bin/bash clodex \
 && printf 'clodex ALL=(ALL) NOPASSWD:ALL\n' > /etc/sudoers.d/clodex \
 && chmod 0440 /etc/sudoers.d/clodex

RUN mkdir -p /opt/muse \
 && curl -fsSL https://api.meta.ai/muse-launcher.sh -o /opt/muse/muse \
 && chmod +x /opt/muse/muse \
 && MUSE_LAUNCHER_INSTALL=1 MUSE_LOGIN=0 /opt/muse/muse \
 && ln -s /opt/muse/muse /usr/local/bin/muse \
 && chown -R clodex:clodex /opt/muse

WORKDIR /app

# Prod deps only, then rebuild node-pty against the Node ABI (the headless smoke
# recipe — the dev checkout's node-pty is built for Electron's ABI, useless here).
# Manifests first so a source-only change doesn't bust this layer.
COPY --chown=clodex:clodex package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
 && npm_config_build_from_source=true npm rebuild node-pty \
 && npm cache clean --force \
 && rm -rf /root/.cache/node-gyp \
 && rm -rf node_modules/node-pty/prebuilds \
 && node -e "require('node-pty')" \
 && chown -R clodex:clodex node_modules

# App source (filtered by .dockerignore) + the built browser bundle from stage 1.
COPY --chown=clodex:clodex . .
COPY --chown=clodex:clodex --from=builder /build/web-dist ./web-dist
RUN ln -s /app/cli/bin/clodexctl.js /usr/local/bin/clodexctl
COPY docker/web/entrypoint.sh /usr/local/bin/clodex-entrypoint
COPY docker/web/clodex-hooks.sh /usr/local/bin/clodex-hooks.sh
RUN chmod 0755 /usr/local/bin/clodex-entrypoint \
 && chmod 0644 /usr/local/bin/clodex-hooks.sh \
 && mkdir -p /var/lib/clodex-setup /etc/clodex/bootstrap \
 && chown clodex:clodex /var/lib/clodex-setup

# Mount points owned by clodex so the named volumes come up writable by the user
# (Docker seeds an empty named volume from the image path's ownership).
# ~/.claude.json ships onboarding-complete: interactive claude IGNORES
# CLAUDE_CODE_OAUTH_TOKEN during first-run onboarding (theme picker, then a
# "Select login method" screen — verified live, v2.1.209) even though the same
# token authenticates fine in -p mode and in the post-onboarding REPL. Seeding
# the flag skips onboarding so a seeded token (M4 auth.env) just works; without
# a token, /login inside the REPL remains the documented fallback.
# It also ships the whole filesystem pre-trusted: claude's per-project trust
# check walks PARENT directories (projects["/"] covers every cwd — verified
# live, v2.1.210), and inside the box the container IS the trust boundary, so
# the "trust this folder?" dialog is pure friction on every new session. The
# file sits OUTSIDE the volumes on purpose — it's derived state, and baking it
# means every recreate starts onboarded + trusted.
RUN mkdir -p /data /home/clodex/.clodex /home/clodex/.claude /home/clodex/.config /home/clodex/.config/muse /home/clodex/.local/share /home/clodex/.codex /home/clodex/work \
 && printf '{"hasCompletedOnboarding": true, "projects": {"/": {"hasTrustDialogAccepted": true}}}' > /home/clodex/.claude.json \
 && printf '[safe]\n\tdirectory = *\n' > /home/clodex/.gitconfig \
 && printf '[core]\n\tcheckStat = minimal\n\ttrustctime = false\n' > /etc/gitconfig \
 && chown clodex:clodex /app \
 && chown -R clodex:clodex /data /home/clodex

ARG CLODEX_VERSION=unknown
ARG CLODEX_GIT_SHA=unknown
COPY docker/web/clodex-suite-exec /usr/local/libexec/clodex-suite-exec
RUN useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin clodex-suite \
 && chown root:root /usr/local/libexec/clodex-suite-exec \
 && chmod 0755 /usr/local/libexec/clodex-suite-exec \
 && mkdir -p /var/lib/clodex-suite \
 && chown clodex:clodex /var/lib/clodex-suite \
 && chmod 0711 /var/lib/clodex-suite \
 && chmod 0700 /data /home/clodex \
 && printf '{"version":"%s","rev":"%s"}\n' "$CLODEX_VERSION" "$CLODEX_GIT_SHA" > /etc/clodex/image.json

ENV HOME=/home/clodex \
    SHELL=/bin/bash \
    TBH_CREDENTIAL_BACKEND=file \
    XDG_DATA_HOME=/home/clodex/.local/share \
    CLODEX_DATA_DIR=/data \
    CLODEX_WEB_PORT=8080 \
    # Widen the wirescope + peer-wire binds to 0.0.0.0 INSIDE the container so
    # they can be published on loopback-mapped host ports (compose: 7811→7800
    # wirescope dashboard, 7820→7900 peer wire). The desktop app never sets these
    # and stays 127.0.0.1-bound. CLODEX_REMOTE_ENABLE brings the peer wire up at
    # first boot with no GUI toggle to reach in the container.
    CLODEX_WIRESCOPE_HOST=0.0.0.0 \
    CLODEX_REMOTE_HOST=0.0.0.0 \
    CLODEX_REMOTE_ENABLE=1 \
    # This engine runs INSIDE a sandbox box: no docker socket, so it must not
    # construct a sandbox manager. Baked into the image, not the generated
    # compose, so it holds however the container is launched.
    CLODEX_IN_SANDBOX=1 \
    # Declares to the engine that this image is run under a restart policy:
    # [agent:reboot] restarts the host by exiting 64 for a supervisor, and is
    # refused when none is declared. Baked in because every launcher that ships
    # this image supplies one — pinned by test/supervised-launchers.test.js.
    CLODEX_SUPERVISED=1

USER clodex
EXPOSE 8080

# ENTRYPOINT is docker/web/entrypoint.sh (installed as clodex-entrypoint). Run as
# USER clodex it execs CMD unchanged. On a Linux host sandbox.js starts the box as
# root (compose `user: "0:0"` overrides USER) with CLODEX_HOST_UID/GID: the script
# remaps clodex to the host uid/gid so bind mounts are writable on both sides,
# chowns only image-owned paths, then drops to clodex via setpriv.
# compose `init: true` supplies PID-1 reaping (PTYs fork real process trees;
# without a reaper, zombies accumulate).
ENTRYPOINT ["/usr/local/bin/clodex-entrypoint"]
CMD ["node", "headless-main.js"]
