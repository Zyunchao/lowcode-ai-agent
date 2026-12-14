#!/bin/bash
set -euo pipefail
: "${LOWCODE_WEB_FIXTURE:?Set cancel or question}"
[[ "$(node -v)" == v24.22.3 ]]
export LOWCODE_EDITOR_TOKEN=$(openssl rand -hex 32)
export LOWCODE_DSH_PORT=3107
export LOWCODE_EDITOR_SESSION_ID=plan35-probe-session
export PLAN35_WORKSPACE="$PWD"
export PLAN35_HOST=http://127.0.0.1:3107 PLAN35_CANVAS=http://127.0.0.1:5602
export DSH_HOME=$(mktemp -d /tmp/plan35-fixture-home.XXXXXX)
PLAN35_WORKSPACE="$PWD" lowcode-monorepo/node_modules/.bin/vite build lowcode-monorepo/main/tests/browser/plan35-client --config lowcode-monorepo/main/tests/browser/plan35-client/vite.config.mjs --base ./ --outDir /private/tmp/plan35-fixture-client >/tmp/plan35-fixture-build.log 2>&1
bash lowcode-ai-agent/tests/start-editor.sh >/tmp/plan35-fixture-host.log 2>&1 &
host=$!
(cd lowcode-monorepo/main && exec ../node_modules/.bin/vite --host 127.0.0.1 --port 5602 --strictPort) >/tmp/plan35-fixture-canvas.log 2>&1 &
canvas=$!
lowcode-monorepo/node_modules/.bin/vite preview lowcode-monorepo/main/tests/browser/plan35-client --config lowcode-monorepo/main/tests/browser/plan35-client/vite.config.mjs --outDir /private/tmp/plan35-fixture-client --host 127.0.0.1 --port 5603 --strictPort >/tmp/plan35-fixture-vite.log 2>&1 &
client=$!
trap 'kill "$host" "$canvas" "$client" 2>/dev/null || true' EXIT
node lowcode-ai-agent/tests/web-fixture-chrome.mjs
if [[ "$LOWCODE_WEB_FIXTURE" == question ]]; then
  rg -F 'next model request contains browser answer' /tmp/plan35-fixture-host.log
fi
