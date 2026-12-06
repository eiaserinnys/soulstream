#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(dirname "$(realpath "${BASH_SOURCE[0]}")")"
# shellcheck source=common.sh
source "$SCRIPT_DIR/common.sh"

load_lab_env
ensure_postgres

unset DATABASE_URL
export DATABASE_URL="$(lab_database_url)"
node "$LAB_REPO/packages/db-schema/scripts/migrate.mjs" verify
unset DATABASE_URL

start_orch
wait_http "http://127.0.0.1:$LAB_ORCH_PORT/api/health"
node_id=$(awk -F= '$1 == "SOULSTREAM_NODE_ID" {print $2}' "$LAB_REPO/.env.soul-server-ts")
profile=$(node -e 'const [nodeId, workspace, preset] = process.argv.slice(1); process.stdout.write(JSON.stringify({expected_version: null, name: "Lab Claude", backend: "claude", default_preset: preset, node_bindings: [{node_id: nodeId, workspace_dir: workspace}]}));' "$node_id" "$LAB_ROOT/workspace" "$LAB_MODEL_PRESET")
status=$(curl -sS -o /dev/null -w '%{http_code}' -X PUT -H "Authorization: Bearer $LAB_AUTH_BEARER_TOKEN" \
  -H 'Content-Type: application/json' --data "$profile" "http://127.0.0.1:$LAB_ORCH_PORT/api/agent-profiles/lab-claude")
[[ "$status" == 200 || "$status" == 201 || "$status" == 409 ]] || fail "agent profile registration failed: HTTP $status"
start_node
wait_http "http://127.0.0.1:$LAB_NODE_PORT/health"
wait_for_node_registration
printf 'lab stack ready: orch=%s node=%s postgres=%s\n' \
  "$LAB_ORCH_PORT" "$LAB_NODE_PORT" "$LAB_POSTGRES_PORT"
