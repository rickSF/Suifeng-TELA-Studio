#!/bin/sh
# Run in an existing single-tenant Studio root. No provisioning or downloads.
set -eu
umask 077
: "${TELA_STUDIO_ROOT:?Set TELA_STUDIO_ROOT to an absolute path}"
: "${TELA_WEB_PASSWORD:?Inject a unique Studio password for this instance}"
case "$TELA_STUDIO_ROOT" in /*) ;; *) echo "Studio root must be absolute" >&2; exit 1;; esac
cd "$TELA_STUDIO_ROOT"
test -x bin/tela-studio-web && test -r web/index.html || {
  echo "Missing Studio service or web files" >&2
  exit 1
}
export TELA_WEB_LISTEN="${TELA_WEB_LISTEN:-127.0.0.1:8188}"
export TELA_WEB_DIST="$TELA_STUDIO_ROOT/web"
export TELA_COMPUTE_INSTANCE=1
export TELA_LOCAL_CLIENT=0
exec ./bin/tela-studio-web
