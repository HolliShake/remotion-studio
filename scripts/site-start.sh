#!/usr/bin/env bash
# ZCode Sites start.sh for the AI Remotion Studio: the Next.js standalone
# server runs in the foreground on 0.0.0.0:3000, with the worker (job queue +
# preview origin on 127.0.0.1:3057, proxied through the /p/* rewrite) as a
# background sibling. Both share the SQLite database in $DATA_DIR.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

export NODE_ENV=production
export PORT="${PORT:-3000}"
export HOSTNAME=0.0.0.0
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=640}"

# Writable but temporary storage (lost when the instance is recycled).
export DATA_DIR="${DATA_DIR:-$PWD/data}"
mkdir -p "$DATA_DIR"

# Secret for auth sessions and preview tokens. No secrets are injected by the
# platform, so one is generated on first boot and kept in $DATA_DIR: stable
# while the instance lives, regenerated after a recycle (which wipes the
# database and therefore all sessions anyway).
AUTH_SECRET_FILE="$DATA_DIR/auth-secret"
if [ ! -s "$AUTH_SECRET_FILE" ]; then
  node -e "require('node:fs').writeFileSync('$AUTH_SECRET_FILE', require('node:crypto').randomBytes(32).toString('hex'))"
fi
export BETTER_AUTH_SECRET="$(cat "$AUTH_SECRET_FILE")"

# The public origin of this deployment; baked in by scripts/build-site-stage.mjs.
export BETTER_AUTH_URL="__SITE_URL__"

export DATABASE_PATH="$DATA_DIR/studio.db"
export WORKSPACE_ROOT="$DATA_DIR/workspace"
export PREVIEW_PORT=3057
# Empty origin = relative /p/* preview URLs, served same-origin through the
# Next rewrite to the worker's preview server (single public port).
export PREVIEW_ORIGIN=''
export ALLOW_SIGNUP=true
export LOG_LEVEL=info
# No headless browser in this runtime: validate generated scenes by
# typecheck only (video export is unavailable on this deployment).
export SCENE_STILL_VALIDATION=false

# Worker: the liteque job queue (agent, audio, preview) and the preview
# origin. It logs into the main process stream so cloud logs show both.
node --max-old-space-size=256 worker/worker.js &

exec node server.js
