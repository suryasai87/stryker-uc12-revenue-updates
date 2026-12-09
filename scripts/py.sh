#!/usr/bin/env bash
# Run a Python command in the app's Python 3.11 environment (resolved through the FE pypi proxy).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec uv run --no-project --python 3.11 --index-url https://pypi-proxy.dev.databricks.com/simple/ \
  --with-requirements "$ROOT/app/requirements.txt" --with pytest --with httpx "$@"
