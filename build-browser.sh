#!/bin/bash
set -euo pipefail
project="$(cd "$(dirname "$0")" && pwd)"
export LOWCODE_DSH_SOURCE="${LOWCODE_DSH_SOURCE:-$(dirname "$project")/deepseek-harness}"
exec "$LOWCODE_DSH_SOURCE/apps/web/node_modules/.bin/vite" build --config "$project/src/browser/vite.config.mjs"
