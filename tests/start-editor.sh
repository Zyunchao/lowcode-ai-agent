#!/bin/bash
set -euo pipefail
project="$(cd "$(dirname "$0")/.." && pwd)"
export LOWCODE_DSH_SOURCE="${LOWCODE_DSH_SOURCE:-$(dirname "$project")/deepseek-harness}"
export DSH_HOME="${DSH_HOME:-$(mktemp -d /tmp/lowcode-editor.XXXXXX)}"
: "${LOWCODE_EDITOR_TOKEN:?Set a local test token using openssl rand -hex 32}"
patches=(--patch "$project/profiles/editor.patch.yml")
if [[ -n "${LOWCODE_WEB_FIXTURE:-}" ]]; then
  patches+=(--patch "$project/tests/web-fixture.patch.yml")
fi
exec node --import "$LOWCODE_DSH_SOURCE/node_modules/tsx/dist/esm/index.mjs" \
  "$LOWCODE_DSH_SOURCE/apps/cli/lib/bin.js" --profile lowcode-editor --from-default-profile web \
  "${patches[@]}" -- --host 127.0.0.1 --port "${LOWCODE_DSH_PORT:-3087}" --no-open
