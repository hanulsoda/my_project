#!/usr/bin/env bash
# Rebuilds the passage pool on the reading server from the academy export, then you deploy.
# Run with sudo:  sudo bash rebuild-pool.sh
# Needs /home/ubuntu/ebs-export.json (copied there with scp; the file downloaded from the academy site).
# The importer runs inside a node container, so nothing has to be installed on the server.
set -euo pipefail
APP=/opt/reading/eye-tracker
IN=/home/ubuntu/ebs-export.json
[ -f "$IN" ] || { echo "STOP: $IN not found. Copy the export there first (scp)." >&2; exit 2; }
cd "$APP"
docker run --rm -v "$APP":/w -v "$IN":/in.json:ro -w /w node:22-slim \
  node scripts/import-passages.js /in.json --base data/passages.json --out data/passages.local.json \
  --per-level 300 --window elem_13=250-600 --window elem_45=400-1000 --window elem_6=400-1200 \
  --window mid_12=600-1500 --window mid3_high1=700-1700 --window high_23=700-1800
chmod 600 data/passages.local.json
chown root:root data/passages.local.json
rm -f "$IN"
echo "OK: data/passages.local.json rebuilt. Now run: sudo bash deploy/new-server/deploy.sh"
