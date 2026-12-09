#!/usr/bin/env bash
# Reproducible deploy of stryker-uc12-revenue-updates (bundle: app + weekly job).
#   scripts/deploy.sh [--skip-frontend]
# 1 build the UI into app/static  2 bundle deploy  3 UC grants for the app SP  4 bundle run (deploy + start app)
# 5 verify RUNNING + SUCCEEDED and GET / = 200 with the OAuth bearer.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
P="${UC12_PROFILE:-fevm-serverless-stable-bico5u}"
cd "$ROOT"
if [ "${1:-}" != "--skip-frontend" ]; then
  (cd frontend && npm install --no-audit --no-fund && npm run build)
fi
test -f app/static/index.html || { echo "app/static/index.html missing — build the frontend"; exit 1; }
databricks bundle validate --profile "$P"
databricks bundle deploy --profile "$P"
./scripts/py.sh python scripts/grant_uc.py
databricks bundle run uc12_app --profile "$P"
databricks apps get stryker-uc12-revenue-updates --profile "$P" -o json | python3 -c "
import json,sys; d=json.load(sys.stdin)
print('app', d['app_status']['state'], 'compute', d['compute_status']['state'], 'deployment', (d.get('active_deployment') or {}).get('status',{}).get('state'))"
code=$(scripts/call.sh GET / | tail -1)
echo "GET / → $code"
