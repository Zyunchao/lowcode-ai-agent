set -e
export LOWCODE_DSH_SOURCE="$PWD/deepseek-harness"
export LOWCODE_EDITOR_TOKEN=$(openssl rand -hex 32)
export LOWCODE_EDITOR_SESSION_ID=probe-session LOWCODE_DSH_PORT=3088 LOWCODE_DSH_ORIGIN=http://127.0.0.1:3088
log=$(mktemp /tmp/lowcode-editor-log.XXXXXX)
bash lowcode-ai-agent/tests/start-editor.sh >"$log" 2>&1 &
probe_pid=$!
trap 'kill "$probe_pid" 2>/dev/null || true' EXIT
for attempt in {1..35}; do
  if rg -q '^dsh web:' "$log"; then break; fi
  if ! kill -0 "$probe_pid" 2>/dev/null; then tail -30 "$log"; exit 1; fi
  sleep .2
done
node lowcode-ai-agent/tests/editor-remote.mjs
