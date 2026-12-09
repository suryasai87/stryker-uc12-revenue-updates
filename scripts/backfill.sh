#!/usr/bin/env bash
# Publish history digests by running the weekly job for past weeks, oldest first (each run waits for completion).
#   scripts/backfill.sh 2026-11-22 2026-11-29
set -euo pipefail
P="${UC12_PROFILE:-fevm-serverless-stable-bico5u}"
JOB_ID=$(databricks jobs list --profile "$P" -o json | python3 -c "import json,sys;print(next(j['job_id'] for j in json.load(sys.stdin) if j['settings']['name']=='stryker-uc12-revenue-updates-weekly'))")
for wk in "$@"; do
  echo "backfill $wk (job $JOB_ID)"
  databricks jobs run-now --json "{\"job_id\": $JOB_ID, \"job_parameters\": {\"as_of_week\": \"$wk\", \"trigger\": \"BACKFILL\", \"requested_by\": \"none\"}}" \
    --profile "$P" -o json | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['run_id'], d['state'].get('result_state'))"
done
