#!/usr/bin/env bash
# Call the deployed app with the OAuth bearer (app proxies reject PATs). Usage: scripts/call.sh GET /api/health [json-body]
set -euo pipefail
URL="${UC12_APP_URL:-https://stryker-uc12-revenue-updates-7474646946702553.aws.databricksapps.com}"
TOKEN=$(databricks auth token --profile fevm-serverless-stable-bico5u-oauth -o json | python3 -c "import json,sys;print(json.load(sys.stdin)['access_token'])")
M="$1"; shift; P="$1"; shift
if [ $# -gt 0 ]; then
  curl -sS -X "$M" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" ${UC12_VIEW_AS:+-H "X-View-As: $UC12_VIEW_AS"} -d "$1" -w '\nHTTP %{http_code}\n' "$URL$P"
else
  curl -sS -X "$M" -H "Authorization: Bearer $TOKEN" ${UC12_VIEW_AS:+-H "X-View-As: $UC12_VIEW_AS"} -w '\nHTTP %{http_code}\n' "$URL$P"
fi
