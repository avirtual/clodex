#!/bin/sh
set -e

_ce_dir=${CLODEX_SECRETS_DIR:-/dev/shm}/clodex-secrets
_ce_moved=0
_ce_install() {
  if [ "$(id -u)" = 0 ] && [ -n "$CLODEX_HOST_UID" ] && [ -n "$CLODEX_HOST_GID" ]; then
    install -o "$CLODEX_HOST_UID" -g "$CLODEX_HOST_GID" "$@" 2>/dev/null
  else
    install "$@" 2>/dev/null
  fi
}
for _ce_name in CLODEX_WEB_TOKEN CLODEX_REMOTE_TOKEN CLODEX_SUITE_TOKEN CLAUDE_CODE_OAUTH_TOKEN; do
  eval "_ce_value=\${$_ce_name:-}; _ce_file=\${${_ce_name}_FILE:-}"
  [ -n "$_ce_value" ] && [ -z "$_ce_file" ] || continue
  _ce_install -d -m 0700 "$_ce_dir" || break
  printf '%s\n' "$_ce_value" | _ce_install -m 0600 /dev/stdin "$_ce_dir/$_ce_name" || continue
  export "${_ce_name}_FILE=$_ce_dir/$_ce_name"
  unset "$_ce_name"
  _ce_moved=1
done
unset _ce_value
[ "$_ce_moved" = 0 ] || exec "$0" "$@"

clodex_run_hooks() {
  if [ -f /usr/local/bin/clodex-hooks.sh ]; then
    . /usr/local/bin/clodex-hooks.sh
  fi
}

if [ "$(id -u)" != 0 ] || [ -z "$CLODEX_HOST_UID" ] || [ -z "$CLODEX_HOST_GID" ]; then
  clodex_run_hooks
  exec "$@"
fi
case "$CLODEX_HOST_UID$CLODEX_HOST_GID" in
  *[!0-9]*) clodex_run_hooks; exec "$@" ;;
esac

IMAGE_UID=$(stat -c %u /app)

if [ "$(getent group clodex | cut -d: -f3)" != "$CLODEX_HOST_GID" ]; then
  groupmod -o -g "$CLODEX_HOST_GID" clodex
fi
if [ "$(id -u clodex)" != "$CLODEX_HOST_UID" ] || [ "$(id -g clodex)" != "$CLODEX_HOST_GID" ]; then
  sed -i "s/^clodex:\([^:]*\):[0-9]*:[0-9]*:/clodex:\1:$CLODEX_HOST_UID:$CLODEX_HOST_GID:/" /etc/passwd
fi

IMAGE_DEV=$(stat -c %d /app)
for p in /data /home/clodex /home/clodex/work /home/clodex/.[!.]* /home/clodex/*; do
  [ -e "$p" ] || continue
  if [ "$(stat -c %d "$p")" != "$IMAGE_DEV" ]; then
    [ "$p" = /home/clodex/work ] && [ "$CLODEX_WORK_VOLUME" = 1 ] || continue
  fi
  owner=$(stat -c %u "$p")
  if [ "$p" = /home/clodex/work ] && [ "$CLODEX_WORK_VOLUME" = 1 ]; then
    if [ "$CLODEX_HOST_UID" != "$IMAGE_UID" ]; then
      if [ "$owner" = "$IMAGE_UID" ] || [ -n "$(find "$p" -maxdepth 1 -uid "$IMAGE_UID" -print -quit)" ]; then
        chown -R "$CLODEX_HOST_UID:$CLODEX_HOST_GID" "$p" || echo "clodex: work volume re-own incomplete on $p (continuing)" >&2
      fi
    fi
  elif [ "$owner" = "$IMAGE_UID" ] && [ "$owner" != "$CLODEX_HOST_UID" ]; then
    chown -h "$CLODEX_HOST_UID:$CLODEX_HOST_GID" "$p"
  fi
done

clodex_run_hooks
exec setpriv --reuid="$CLODEX_HOST_UID" --regid="$CLODEX_HOST_GID" --init-groups "$@"
