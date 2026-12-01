# Configuration

Soulstream splits configuration between the central orchestrator (`orch-server-ts`) and node-local workers (`soul-server-ts`). Reference templates live in [`orch-server-ts/.env.example`](../../orch-server-ts/.env.example), [`.env.soul-server-ts.example`](../../.env.soul-server-ts.example), and [`soul-server-ts/config/agents.yaml.example`](../../soul-server-ts/config/agents.yaml.example).

## Orchestrator environment variables

Defined in [`orch-server-ts/.env.example`](../../orch-server-ts/.env.example):

### Core runtime and database

- `ENVIRONMENT`: required runtime mode (`development`, `test`, or `production`).
- `HOST`: required HTTP listener bind address (defaults to `127.0.0.1` in local setups).
- `PORT`: HTTP listener port (defaults to `5200`).
- `DATABASE_URL`: required PostgreSQL connection URL.
- `SOULSTREAM_PUBLIC_URL`: required public HTTP origin for OAuth metadata and issuer (no path or query). The Linux installer writes `http://127.0.0.1:5200` in password mode (`--public-url` sets it) and keeps the value in the file when it runs again in password mode.
- `DASHBOARD_DIR`: optional path to the built `unified-dashboard/dist` directory when serving the web UI from the orchestrator. Left empty, the orchestrator does not serve the dashboard and `GET /` answers `404`. Health checks use `/api/health` on the orchestrator and `/health` on a worker.
- `NODE_NAME`: optional human-readable node label (required when external MCP ingress is enabled).
- `DEFAULT_EXECUTION_NODE_ID`: node that runs cards, conversations, and persistent sessions that name no node (empty falls back to the built-in default node; the Linux installer sets `local`). It is separate from `NODE_NAME`, which only labels the external MCP ingress caller.
- `PERSISTENT_SESSION_BOOTSTRAP`: `true` or `false`, default `false`. When `true`, `GET /api/persistent-sessions` reports `create_defaults.bootstrap_enabled: true`, and once the first coding agent is connected the dashboard calls `POST /api/persistent-sessions/bootstrap` to create one default persistent session. The call creates nothing when the signed-in user already sees a persistent session (it answers `200 {"created": false, "session_id": ...}`), answers `409` with code `bootstrap_disabled` when the switch is off and `bootstrap_unavailable` while no usable model or agent exists, and creates through the ordinary create path (`201 {"created": true, "session_id": ...}`). Overlapping calls from one user create one session. The session is not created during installation because its first turn runs immediately and needs a logged-in coding agent. The Linux installer sets `true`.

Board and attachment Cloudflare R2 storage settings are managed in the central PostgreSQL database admin settings rather than environment variables.

### Authentication and CORS

- `AUTH_BEARER_TOKEN`: shared service bearer token. Required in `production`; may be left empty in `development`.
- `CORS_ALLOWED_ORIGINS`: explicit allowed CORS origins. Required in `production`. The Linux installer writes the mode's default origins plus the `--public-url` address, and keeps the value in the file when it runs again in password mode without `--public-url`.
- `CLAUDE_OAUTH_CLIENT_ID`: optional OAuth client ID for browser-initiated Claude account connection. Empty turns off only that browser flow.
- `CLAUDE_OAUTH_CALLBACK_URL`: optional OAuth callback URL registered with the Claude OAuth application. Set it together with the client ID.
- `GOOGLE_CLIENT_ID`: optional Google OAuth client ID for dashboard login.
- `GOOGLE_CLIENT_SECRET`: optional Google OAuth client secret.
- `GOOGLE_CALLBACK_URL`: optional Google OAuth callback URL.
- `GOOGLE_IOS_CLIENT_ID`: optional Google OAuth client ID for the iOS app.
- `ALLOWED_EMAIL`: optional email allowlist for Google authentication.
- `JWT_SECRET`: optional signing secret for dashboard authentication tokens.
- `DASHBOARD_ADMIN_PASSWORD`: administrator password for dashboard password login (used when neither `GOOGLE_CLIENT_ID` nor `TAILSCALE_AUTH_ENABLED=true` is active; requires `JWT_SECRET`). On a Linux one-line installation, `/home/soulstream/soulstream/.admin-password` is the canonical password file shared with atom; change it by re-running the installer with `--set-admin-password` or `--admin-password-file <path>`.

The OAuth authorization server stores its signing and cookie keys in PostgreSQL.
They persist across restarts and must be preserved with the database. Its interaction
endpoint remains unavailable until login and consent are integrated.

### Knowledge, search, usage, and runner controls

- `ATOM_ENABLED`: enables optional Atom knowledge tree integration. The Linux installer sets `true`.
- `ATOM_SERVER_URL`: base URL of the Atom server. The Linux installer sets `http://127.0.0.1:4200`.
- `ATOM_PUBLIC_URL`: optional address a browser can open to reach Atom. `GET /api/status` returns it as `atom_public_url` (`string | null`), and the dashboard uses it for "open in atom" links. It is chosen in this order: `null` when `ATOM_ENABLED` is not `true`; otherwise `ATOM_PUBLIC_URL` when it is not empty; otherwise `ATOM_SERVER_URL` when its host is not a loopback host (`localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`); otherwise `null`. Only `http` or `https` absolute URLs are accepted (a trailing `/` is removed); any other `ATOM_PUBLIC_URL` is ignored with one warning in the log. `ATOM_SERVER_URL` keeps its meaning as the server-to-server address. The Linux installer writes `http://127.0.0.1:4200` in password mode (the SSH tunnel forwards that port) and `https://<MagicDNS name>:8443` in Tailscale mode. In password mode `--atom-public-url` sets it, and rerunning the installer in password mode keeps the value now in the file, including one you edited by hand. In Tailscale mode every run writes it again from the current tailnet name.
- `ATOM_API_KEY`: API key for Atom requests. The Linux installer issues a write-scoped agent key and keeps it in `/home/soulstream/soulstream/.atom-api-key` (`0600`).
- `ATOM_ROOT_NODE_ID`: root node ID for Atom tree lookups. The Linux installer does not set it.
- `ATOM_TOOL_POLICY_ROOT_NODE_ID`: optional Atom parent node ID for the [agent profile tool policy picker](#agent-tool-policies-in-atom).
- `SKILL_CATALOG_NODE_ID`: Atom node ID for the shared skill catalog.
- `DOMAIN_CATALOG_NODE_ID`: Atom node ID for domain catalogs used by `load_skill`.

The Linux installer always writes `SKILL_CATALOG_NODE_ID` and `DOMAIN_CATALOG_NODE_ID`, taking the values from the seed map `config/.atom-seed-map.json` written when the default instructions are loaded. When the map has no value (for example, because Atom already had a tree), the line is written with an empty value: the orchestrator still starts, and `search_skills` and `load_skill` return a catalog lookup error until you set the node IDs. Leaving the lines out would fall back to built-in node IDs that do not exist on a new Atom installation.
- `TYPESAFE_API_KEY`: optional API key for Jev reranking in expanded session search (when absent, expanded search returns partial RRF results; see [`orch-server-ts/docs/session-search-deployment.md`](../../orch-server-ts/docs/session-search-deployment.md)).
- `CODEX_CLI_PATH`: optional path override for the Codex CLI binary on ephemeral routes.
- `AGY_CLI_PATH`: optional path override for the Antigravity (`agy`) CLI binary.
- `TURN_SUMMARY_OPENAI_KEY`: optional OpenAI API key for generating turn summaries.
- `USAGE_SUMMARY_POLL_INTERVAL_SECONDS`: polling interval in seconds for provider usage summaries (defaults to `300`).
- `USAGE_SUMMARY_SHARED_ACCOUNTS`: optional shared account grouping configuration for provider usage aggregation.
- `SOUL_RUNNER_PROCESS_ENABLED`: enables isolated runner child processes.
- `SOUL_RUNNER_LEASE_TIMEOUT_MS`: lease timeout in milliseconds for runner processes.

### Orchestrator external MCP ingress

- `MCP_EXTERNAL_INGRESS_ENABLED`: enables the dedicated credential-bound external MCP ingress route (disabled by default; requires `NODE_NAME`).
- `MCP_EXTERNAL_INGRESS_PATH`: HTTP path for external MCP ingress.
- `MCP_EXTERNAL_INGRESS_SOURCE`: caller source identifier attached to external ingress requests.
- `MCP_EXTERNAL_INGRESS_DISPLAY_NAME`: display name for the external ingress caller.
- `MCP_EXTERNAL_INGRESS_BEARER_TOKEN`: bearer token required by the external MCP connector.
- `MCP_EXTERNAL_EVENTS_STATE_FILE`: file path for persisting external MCP subscription state.
- `MCP_ALLOWED_HOSTS`: host allowlist for the dedicated external MCP connector.

## Worker environment variables

Defined in [`.env.soul-server-ts.example`](../../.env.soul-server-ts.example):

### Required identity and outbox

- `SOULSTREAM_NODE_ID`: unique node identifier advertised to `orch-server-ts`.
- `SOULSTREAM_UPSTREAM_URL`: `ws://` or `wss://` URL of the orchestrator's `/ws/node` endpoint.
- `EVENT_OUTBOX_DIR`: node-local directory for durable event buffering and retry.

### Atom

- `ATOM_ENABLED`: `true` or `false`; enables Atom context injection for agent profiles. The Linux installer sets `true`.
- `ATOM_SERVER_URL`: base URL of the Atom server (`http://127.0.0.1:4200` on a Linux installation).
- `ATOM_API_KEY`: API key sent as `x-api-key`; the installer writes the same key as the orchestrator's `ATOM_API_KEY`. The `atom` MCP server entry in `mcp-registry.yaml` reads it from this environment.

The worker build hashes `.env.soul-server-ts`, so the installer finalizes these values before building.

### Local HTTP listener and auth

- `HOST`: local HTTP bind address (defaults to `127.0.0.1`).
- `PORT`: local HTTP port for health and node-local routes (defaults to `4205`). The worker's `/health` reports `source_commit`, the `HEAD` of the checkout when `soul-server-ts` was last built; rebuild after pulling to refresh it.
- `ENVIRONMENT`: runtime environment (`development`, `test`, or `production`).
- `LOG_LEVEL`: logger verbosity (for example, `info`).
- `AUTH_BEARER_TOKEN`: shared service bearer token (required when `ENVIRONMENT=production`).
- `JWT_SECRET`: the orchestrator's `JWT_SECRET`, used to verify dashboard login cookies. The Linux installer writes the same value as in `.env.orch`.

### Loopback MCP and git worktrees

- `MCP_ENABLED`: enables the worker's built-in MCP server (`true` or `false`).
- `MCP_PATH`: base MCP path prefix (defaults to `/mcp`; internal route mounts at `${MCP_PATH}/internal`).
- `MCP_INTERNAL_PORT`: loopback TCP port (`127.0.0.1`) for the stateless internal MCP listener (defaults to `PORT+1`, must differ from `PORT`).
- `MCP_REQUIRE_AUTH`: requires bearer authentication on MCP requests (required when MCP is enabled in `production`).
- `WORKTREE_MCP_ENABLED`: explicit node-local rollout gate for git worktree MCP tools (`false` by default).
- `WORKTREE_CREATE_TIMEOUT_MS`: timeout in milliseconds for creating a git worktree (defaults to `120000`; can be raised to `1800000` on slow disks).
- `WORKTREE_PROJECTS_ROOT`: absolute path to the shared repositories directory (required when `WORKTREE_MCP_ENABLED=true`).

### Agent registry, model catalog, and runtime

- `AGENTS_CONFIG_PATH`: path to the node's `agents.yaml` file.
- `AGENT_PROFILE_CACHE_PATH`: local cache file path for agent profiles.
- `MODEL_CATALOG_GROUPS`: comma-separated opt-in groups for node-local model presets (empty by default; set `china` only on nodes that should offer China-group models).
- `CLAUDE_ACCOUNT_POOL_ENABLED`: turns on the Claude account pool (`false` when unset). The Linux installer writes `true`, and a rerun switches an existing install over. With the pool on, Claude accounts are connected from the dashboard (Settings → Connect coding agents) and the node advertises `claude_account_pool_v1`. A pool with no accounts is valid.
- `CLAUDE_AUTH_TOKEN_PATH`: optional path to the node's Claude OAuth credentials JSON file (managed via the dashboard or mobile app Claude OAuth flow). With the pool on, the worker tries to move an existing credential at this path into the pool each time it starts while no pool store exists yet, and skips it when the account identity check fails. The installer leaves the path in place for that reason.
- `CLAUDE_SHARED_HOME_DIR`: optional absolute folder whose `.claude` holds the session history (`projects`, `file-history`, and the like) that every Claude pool profile shares. Defaults to the OS user's home. The Windows installer sets it to `<InstallRoot>\agent-home`, together with `CLAUDE_ACCOUNTS_DIR`, `CLAUDE_AUTH_TOKEN_PATH`, and `CODEX_HOME`.
- `AGY_CLI_PATH`: optional path to the Antigravity (`agy`) CLI executable.
- Dashboard login for Codex and Antigravity needs no variable. A node that supports either backend advertises the capability `agent_login_v1` when it registers, and the orchestrator then accepts `POST /api/nodes/:node_id/agent-logins/:provider` for it. The usage summary (`GET /api/usage/summary`) reports `login_supported` on that node's `codex` and `antigravity` providers so the dashboard knows where to offer Connect. Antigravity's login screen needs a terminal, so the worker runs `agy` under `script` (util-linux); the node must have `/usr/bin/script` on the worker's `PATH`. Without it, Antigravity login is rejected with `cli_not_installed` while Codex login still works.
- `OPENCODE_CLI_PATH`: optional path to the OpenCode (`opencode`) CLI executable.
- `INCOMING_FILE_DIR`: local directory for staging incoming session attachments.
- `CLAUDE_SESSION_RUNTIME_V2_ENABLED`: enables the persistent Claude session runtime (`true` by default; `false` acts as an emergency kill switch).
- `CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS`: idle time-to-live in milliseconds for cached Claude runtime entries (defaults to `300000`).
- `CLAUDE_SESSION_RUNTIME_MAX_ENTRIES`: maximum concurrent entries in the Claude session runtime pool (defaults to `16`).
- `CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS`: maximum inactivity gap in milliseconds during a turn (defaults to `1200000`).
- `CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS`: how long a retained Claude session waits for the SDK's own background-completion notification turn to continue as a Soulstream turn before the completion is delivered as follow-up input anyway (defaults to `120000`).
- `CLAUDE_BACKGROUND_RETENTION_CAP_MS`: maximum time a retained Claude session keeps running for background work after its turn ends; when it expires the session is stopped and the caller is told it will not report again (defaults to `3600000`).
- `DASH_USER_NAME`: optional user display name advertised to the orchestrator.
- `DASH_USER_PORTRAIT`: optional user portrait URL or path advertised to the orchestrator.

## Agent registry (`agents.yaml`)

Selected by `AGENTS_CONFIG_PATH` (see [`soul-server-ts/config/agents.yaml.example`](../../soul-server-ts/config/agents.yaml.example)). Each entry in `agents` defines an agent profile on the node:

```yaml
agents:
  - id: claude-default
    name: Claude Default
    backend: claude
    workspace_dir: /tmp/claude-default
    # default_preset: <model catalog preset id>
    # max_turns: 50
    # claude_auto_memory_enabled: false
```

- Required fields: `id`, `name`, `backend`, `workspace_dir`.
- Optional fields: `default_preset` (a model catalog preset id; when empty, no preset is chosen: the agent runs on the backend's own default model (Claude or Codex), and startup logs a warning that recommends setting it), `max_turns`, `allowed_tools`, `disallowed_tools`, `portrait_path`, `context_scope` (`full` by default; `minimal` omits folder-inherited `page_context`, folder `atom_context`, `board_workspace`, `running_sessions`, and `cogito_context`), `claude_auto_memory_enabled` (Claude-only; `false` disables reading and writing `MEMORY.md`), `mcp_profile`, `atom_contexts`, and `env`. The `model` field is deprecated: it is still accepted and applied, but startup logs a warning, so use `default_preset` instead.
- For Claude sessions, the runner always adds `Monitor` to `disallowed_tools` to block this background task entry point.

### Profiles created by the Linux installer

The installer writes `config/agents.yaml` with these profiles, in this order (a file you edited is kept; see [Files the Linux installer manages](#files-the-linux-installer-manages)). "First backend" is the first value of `--backends`; its preset comes from the corresponding entry in the catalog's `install_defaults.backends`.

| Profile | Backend and preset | Other settings |
|---|---|---|
| `seosoyoung` (서소영) | first backend | `mcp_profile: default`, `claude_auto_memory_enabled: false`, a short `disallowed_tools` list, `portrait_path` under `install/assets/portraits/` |
| `seosoyoung-pas` (서소영 (PAS)) | first backend | `mcp_profile: pas`, `context_scope: minimal`, `claude_auto_memory_enabled: false`, the PAS `disallowed_tools` list, its own portrait; set as the orchestrator's `DEFAULT_PAS_AGENT_ID` |
| `card-orchestrator` (카드 오케스트레이터) | `claude`, with the preset from the catalog's `install_defaults.profiles.card-orchestrator`; only when `claude` is selected | `context_scope: minimal`; card orchestration itself stays disabled until it is turned on in the dashboard |
| `<backend>-default` (Claude, Codex, Antigravity) | each selected backend in `--backends` order | `mcp_profile: default` |

Each profile receives `atom_contexts` from the nodes loaded with the default instructions (depth in parentheses; "index" entries use `mode: index` with depth 1):

| Profile | `atom_contexts` |
|---|---|
| `seosoyoung` | common rules (5), common extra rules (index), backend rules (5), 서소영 rules (5), 서소영 skills (1) |
| `seosoyoung-pas` | common rules (5), backend rules (5), 서소영 general rules (0), PAS rules (5), PAS extra rules (index), PAS skills (1) |
| `card-orchestrator` | card orchestrator rules (5) |
| `<backend>-default` | common rules (5), common extra rules (index), coding rules (5), coding extra rules (0), backend rules (5) |

Backend rules are the Claude rules for `claude` and the Codex rules for `codex`; `antigravity` has none. A node missing from the seed map is left out, and a profile with no remaining node has no `atom_contexts`.

## Agent tool policies in Atom

### Create the lists

1. In Atom, create a parent node to hold the lists, for example **Agent tool policies**.
2. Create one card directly under that node for each list. Use a title such as **Implementers** or **Reviewers**. The card title appears in the dashboard. Put exactly one fenced `json` block in the card body, with both `disallowed` and `allowed` arrays. Use `[]` for an empty array.
3. Set `ATOM_TOOL_POLICY_ROOT_NODE_ID` in the orchestrator environment to the **parent node ID**. The Atom MCP tool `list_children` returns the node ID in each entry's `id` field. Enable the Atom integration and configure its server URL and API key. Restart the orchestrator to load the environment change.

For example, paste this block into the body of the **Implementers** card.

```json
{
  "disallowed": ["gh", "git push", "rm -rf", "mv", "tool:WebFetch", "tool:mcp__soulstream__dispatch_work"],
  "allowed": ["gh pr view"]
}
```

### Assign or clear a list

In the Soulstream dashboard, open **Settings → Agent Profiles → Edit** (**설정 → 에이전트 프로필 → 편집**). Select the agent and scroll to **Tool policy** (**금지 목록**). Choose a card title and click **Save policy** (**목록 저장**). To clear the assignment, select **None** (**없음**) and save. The picker works for central profiles and profiles defined on a node. One assignment per agent applies across all nodes.

**Unavailable list** (**찾을 수 없는 목록**) means the saved card is missing from the configured parent. Choose an available list or save **None** to clear the assignment. If the list fails to load, check the orchestrator's Atom settings and click **Retry** (**다시 시도**).

For automation, use the selected card's Atom **node ID** with the authenticated orchestrator API.

- `GET /api/agent-profiles/{agent_id}/tool-policy` reads the current `atom_node_id`.
- `PUT /api/agent-profiles/{agent_id}/tool-policy` sets it with `{"atom_node_id":"<node UUID>"}` or clears it with `{"atom_node_id":null}`.

### When changes take effect

The orchestrator stores the selection separately from the agent profile. A save applies to the very next new Claude or Codex session on any node. Existing sessions keep their original selection, including when resumed. To update the rules for sessions already using a list, edit its Atom card. Those sessions read it at the start of each turn and before each tool call covered by the engine's hooks.

An unavailable, missing or malformed card blocks the turn before model inference, or denies tool calls in an ongoing turn. The node needs access to Atom with the worker's Atom settings.

### Rule matching

Each shell command is checked separately, including commands in pipelines, command lists and common wrappers such as `bash -c`, `env`, `command`, `timeout` and `xargs`. A rule matches the executable basename and the leading subcommand words. Leading Git options such as `-C`, `-c` and `--no-pager` are skipped. Short-option letters can be grouped, reordered or split. For example, `rm -rf` matches `rm -fr` and `rm -r -f`. Long options have their own spelling. A `tool:` rule matches the exact name reported by the engine hook.

An allowed rule wins over a matching disallowed rule on the same command or tool. One denied command blocks the whole shell invocation. The example permits `gh pr view 12` and blocks `gh pr merge 12`, including when both appear in one shell invocation.

The policy is a guardrail for ordinary tool use. Script contents, dynamically assembled command names, input passed to an already running shell and tools outside the engine's hook coverage are beyond its scope. Selected Codex sessions use app-server so Soulstream can inject the hooks and report their decisions. Soulstream approves only the hooks it injects for that session.

## MCP servers (`mcp-registry.yaml`, `mcp-profiles.yaml`)

The Linux installer registers two MCP servers in `config/mcp-registry.yaml`: `soulstream` (`http://127.0.0.1:4205/mcp`, `Authorization` from `PORTABLE_LOCAL_MCP_AUTHORIZATION`) and `atom` (`http://127.0.0.1:4200/mcp`, `x-api-key` from `ATOM_API_KEY`). `config/mcp-profiles.yaml` defines `default` and `pas` (named `PAS`), and both use `mcp_servers: [soulstream, atom]`.

Portable nodes use `SOULSTREAM_PORTABLE_NODE=1`. For older launchers, a node is also portable when the local MCP authorization variable is present and the release manifest contains `model_catalog_path`.

## Files the Linux installer manages

The installer manages `config/agents.yaml`, `config/mcp-registry.yaml`, `config/mcp-profiles.yaml`, and `/home/soulstream/workspace/AGENTS.md` (`CLAUDE.md` links to it). `config/.installer-managed.sha256` records, in `sha256sum` format, the SHA-256 of each file as the installer last wrote it. A rerun replaces a file only when it is missing, still has the recorded hash, or has no record line and is exactly what the first-stage installer (before atom support) wrote; a file already identical to the new version is left as it is. Any other file is treated as yours: it is kept unchanged, the installer's new version is written next to it as `<file>.installer-new`, the finish message lists it under `Configuration:`, and its record line is not updated, so later reruns keep it too. To take the new version, move `<file>.installer-new` over the file and run the same command again; the record then follows the file. A `CLAUDE.md` that is a regular file or links somewhere else is also kept.

## Atom (`/home/soulstream/atom/.env`)

The Linux installer manages these keys in Atom's `.env` (`0600`, owned by `soulstream`) and keeps any other line you add:

- `NODE_ENV=production`, `API_HOST=127.0.0.1`, `API_PORT=4200`
- `DATABASE_URL`: the `atom` database on the local PostgreSQL, with the same `soulstream` role and password as Soulstream.
- `JWT_SECRET`: generated once and kept across reruns.
- `DASHBOARD_ADMIN_PASSWORD`: the administrator password shared with Soulstream (`/home/soulstream/soulstream/.admin-password`), set on first install and rotated with `--set-admin-password` or `--admin-password-file <path>` (8 to 128 printable ASCII characters, no leading or trailing space, and none of `#`, `\`, `'`, `"`, or `` ` ``).
- `DASHBOARD_DIR`: `/home/soulstream/atom/dashboard/dist`.
- `FRONTEND_URL`: `http://127.0.0.1:4200`, or `https://<MagicDNS name>:8443` with `--tailscale`. In password mode the installer's `--atom-public-url` sets it, and rerunning in password mode keeps the value now in atom's `.env`.

Atom runs as `soulstream-atom.service`, which starts before the Soulstream services.

## Model catalog (`packages/model-catalog/data/model-catalog.yaml`)

Model presets, priced model rows with usage rates and display names, and catalog persistent session defaults live in one repository data file: [`packages/model-catalog/data/model-catalog.yaml`](../../packages/model-catalog/data/model-catalog.yaml). Edit that file for changes to the preset list, usage rates, display names, and catalog defaults; do not keep copies in code or in node-local configuration directories.

For new persistent sessions, the catalog's `persistent_defaults` supplies the agent, initial model preset, and fallback models. Administrators can override the default model and fallback order for new sessions (existing ones stay unchanged) in **Settings > Persistent session defaults** (`설정 > 영구 세션 기본 모델`) or with the MCP tools `get_persistent_session_defaults` and `update_persistent_session_defaults`. To create persistent sessions and manage each session's instructions, account and model, display, history, and session story, use **Settings > Persistent agent sessions** (`설정 > 영구 에이전트 세션`).

- **Node groups**: a preset without `group` is advertised on every node. A preset with `group: china` is advertised only when the node sets `MODEL_CATALOG_GROUPS=china` (comma-separated; empty by default).
- **No restart**: `soul-server-ts` re-reads the file when it changes and re-advertises its catalog, so data-only edits apply without restarting the process.
- **Usage rates**: `orch-server-ts` reads the same file and prices new usage ingests with its rates. When rates change, update `price_snapshot.price_version` in the same edit so stored usage stays attributable to the rate table that priced it.
- **Rate-compatible versions**: `price_snapshot.rate_compatible_price_versions` lists earlier versions whose model rows retain the same provider, model, aliases, and rates. If an existing row's rates or aliases change, remove versions that contained that row. If a version adds rows only, add the previous version to this list and to the price history test fixture.
- **Invalid edits**: an invalid edit leaves the last valid catalog in effect and is reported in the log.
- **Startup**: a missing or invalid file at process startup fails startup.

Preset rules:

- Preset `id` values form a shared vocabulary across nodes even if the underlying `model` string differs by node.
- `supported_efforts` lists the reasoning effort levels advertised by the backend CLI or SDK; `default_effort` must be a member of `supported_efforts`. Omit both fields when a backend or endpoint does not support effort selection.
- Presets can define an `env` map (for example, `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY: "${KIMI_API_KEY}"`, and `CLAUDE_CODE_AUTO_COMPACT_WINDOW`). If a referenced environment variable is unset on the node, the preset remains visible in the UI with `available: false` and `reason: env_unresolved`.
- Presets can also define `mcp_tool_allowlist` per agent profile to restrict exposed MCP tools.

### Turn and session summaries

Whether the orchestrator generates turn summaries and session summaries (the session story that folds turn summaries), and which models it tries in which order, is an administrator setting rather than a file setting. It is stored in the `system_settings` table under the key `summary_settings` (no migration; a missing row means **both off**, with empty model lists) and edited in **Settings > Summaries** (`설정 > 요약`) or with `GET`/`PUT /api/admin/settings/summaries`. Turn and session summaries have their own switch and their own model list (up to five catalog presets each). A list is tried from the top; the next model is used only when the one before it is out of quota or cannot be used. Only presets whose backend is `claude` (without `ANTHROPIC_*` env that points the CLI at another provider), `antigravity` or `codex` are accepted, and a part can be switched on only with at least one model. Changes apply to the running orchestrator within 30 seconds; no restart is needed. If turn summaries are off while session summaries stay on, the session story keeps folding the turn summaries that were already stored.

The `enabled` and `preferred_model_presets` keys of `orch-server-ts/config/turn-summary.yaml` (and its `turn-summary.local.yaml` overlay), together with the catalog's `task_defaults.turn_summary_preferred`, are read only for a one-time seed. When the orchestrator starts and no `summary_settings` row exists, and the file settings say `enabled: true`, it stores the order the earlier chain ran: for turn summaries the preferred presets followed by the codex preset serving the file's `model`; for session summaries the preferred presets without antigravity followed by the codex preset serving `story_model`. A fresh install whose file says `enabled: false` stays off. Once the row exists the file keys are ignored (the file schema still accepts them). The remaining keys of the file (instructions, time limits, catch-up window, thresholds) are still read from the file.

## Secrets guidance

- Store service tokens (`AUTH_BEARER_TOKEN`, `MCP_EXTERNAL_INGRESS_BEARER_TOKEN`), OAuth credentials, `DATABASE_URL`, and provider API keys in untracked `.env` files or your process manager's secret store. Never commit secrets to git.
- Place `agents.yaml`, `mcp-profiles.yaml`, and `CLAUDE_AUTH_TOKEN_PATH` in a persistent shared directory outside the release checkout so code deployments do not overwrite node configuration or OAuth tokens.
- Never forward `MCP_INTERNAL_PORT` through nginx or any public reverse proxy; it must remain bound to `127.0.0.1` for node-local agent runners.
