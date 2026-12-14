#!/bin/bash
set -euo pipefail
project="$(cd "$(dirname "$0")" && pwd)"
export LOWCODE_DSH_SOURCE="${LOWCODE_DSH_SOURCE:-$(dirname "$project")/deepseek-harness}"
if [[ $# -eq 0 ]]; then
  set -- -- --host 127.0.0.1 --port 3087 --no-open
fi
env_files=()
for file in "$project/.env" "$project/.env.local"; do
  if [[ -f "$file" ]]; then env_files+=(--env-file="$file"); fi
done
exec node ${env_files[@]+"${env_files[@]}"} \
  --import "$project/src/start-env.mjs" \
  --import "$LOWCODE_DSH_SOURCE/node_modules/tsx/dist/esm/index.mjs" \
  "$LOWCODE_DSH_SOURCE/apps/cli/lib/bin.js" --profile lowcode-service --from-default-profile web \
  --patch "$project/profiles/service.patch.yml" "$@"
