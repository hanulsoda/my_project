#!/usr/bin/env bash
# Deploys on the reading server. Run with sudo:  sudo bash deploy.sh [commit]
# - with a commit (the full 40 characters): fetches and checks out exactly that commit first
# - if /home/ubuntu/passages.local.json exists (copied there with scp): checks it, installs it as the
#   passage pool (root-only file) and sets PASSAGES_FILE in .env
# - rebuilds and restarts the app, waits until it is healthy, then shows the status and the last log lines.
# A changed deploy.sh takes effect from the NEXT run: bash keeps reading the copy it started with.
set -euo pipefail
APP=/opt/reading/eye-tracker
POOL=/home/ubuntu/passages.local.json
cd /opt/reading
before="$(git rev-parse HEAD)"
if [ -n "${1:-}" ]; then
  # A branch name would check out this server's own old copy of the branch, not what was fetched.
  [[ "$1" =~ ^[0-9a-f]{40}$ ]] || { echo "STOP: give the full 40-character commit number." >&2; exit 2; }
  git fetch -q origin; git checkout -q "$1"
fi
if [ -f "$POOL" ]; then
  # The app does not start on a bad pool file, so the upload is loaded once (the app's own loader,
  # in a node container) before it replaces the pool in use.
  docker run --rm -v "$APP":/w:ro -v "$POOL":/in.json:ro -w /w -e PASSAGES_FILE=/in.json node:22-slim \
    node -e "require('./server/passages.js')" \
    || { echo "STOP: $POOL is not a usable passage pool. Nothing was installed or rebuilt; the file is left where it is." >&2; exit 3; }
  install -m 600 -o root -g root "$POOL" "$APP/data/passages.local.json"
  rm -f "$POOL"
fi
cd "$APP"
if [ -f data/passages.local.json ] && ! grep -q '^PASSAGES_FILE=' .env; then
  echo 'PASSAGES_FILE=/app/data/passages.local.json' >> .env
fi
if ! docker compose up -d --build --wait --wait-timeout 300 app; then
  docker compose logs --tail 30 app || true
  echo "FAILED: the app did not become healthy. The log lines above say why." >&2
  exit 1
fi
# Caddy reads its config once, from a single-file mount: a changed Caddyfile needs a restart.
if ! git diff --quiet "$before" HEAD -- Caddyfile; then docker compose restart caddy; fi
docker compose ps
docker compose logs --tail 5 app
