#!/usr/bin/env bash
# Read-only, no credentials and no model generation. Run from outside the VM.
set -euo pipefail
base=${1%/}
[[ $base == https://* ]]
check() {
  local code
  code=$(curl -sS --max-time 25 -o /dev/null -w '%{http_code}' "$base$1")
  printf '%s %s\n' "$1" "$code"
  [[ $code == "$2" ]]
}
check / 302
check /login 200
check /api/saas/session 401
check /api/generate/scene-outlines-stream 401
check /api/saas/generation/worker 404
check /api/saas/register 403
curl -fsS --max-time 25 "$base/api/access-code/status" |
  python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("enabled") is not False)'
