#!/usr/bin/env bash
# Prints ONLY the SSO secret (no quotes, no newline). Meant to be piped between ssh sessions on the
# owner's own computer so the secret never has to be shown or pasted. Run with sudo.
set -eu
[ -t 1 ] && { echo "refusing to print the secret to a terminal: pipe it (see docs/operations.md)" >&2; exit 1; }
# The last SSO_SECRET line, without its quotes. The file is read, never run: what docker compose
# accepts in it (a value with spaces) is not always a shell script.
SECRET="$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?SSO_SECRET=//p" /opt/reading/eye-tracker/.env | tail -n 1 | sed -E "s/^(['\"])(.*)\1\$/\2/")"
[ -n "$SECRET" ] || { echo "no SSO_SECRET in .env" >&2; exit 1; }
printf '%s' "$SECRET"
