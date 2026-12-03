#!/usr/bin/env bash
# Deploys on the reading server. Run with sudo:  sudo bash deploy.sh [commit]
# - with a commit: fetches and checks out exactly that commit first
# - if /home/ubuntu/passages.local.json exists (copied there with scp): installs it as the passage pool
#   (root-only file) and sets PASSAGES_FILE in .env
# - rebuilds and restarts the app, then shows the status and the last log lines.
set -euo pipefail
APP=/opt/reading/eye-tracker
POOL=/home/ubuntu/passages.local.json
cd /opt/reading
if [ -n "${1:-}" ]; then git fetch -q origin; git checkout -q "$1"; fi
if [ -f "$POOL" ]; then
  install -m 600 -o root -g root "$POOL" "$APP/data/passages.local.json"
  rm -f "$POOL"
fi
cd "$APP"
if [ -f data/passages.local.json ] && ! grep -q '^PASSAGES_FILE=' .env; then
  echo 'PASSAGES_FILE=/app/data/passages.local.json' >> .env
fi
docker compose up -d --build app
docker compose ps
docker compose logs --tail 5 app
