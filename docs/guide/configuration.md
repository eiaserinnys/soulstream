# Configuration

Soulstream splits configuration between the central orchestrator (`orch-server-ts`) and node-local workers (`soul-server-ts`). Reference templates live in [`orch-server-ts/.env.example`](../../orch-server-ts/.env.example), [`.env.soul-server-ts.example`](../../.env.soul-server-ts.example).

## Orchestrator environment variables

Defined in [`orch-server-ts/.env.example`](../../orch-server-ts/.env.example):

### Core runtime and database

- `ENVIRONMENT`: required runtime mode (`development`, `test`, or `production`).
- `HOST`: required HTTP listener bind address (defaults to `127.0.0.1` in local setups).
- `PORT`: HTTP listener port (defaults to `5200`).
- `DATABASE_URL`: required PostgreSQL connection URL.
- `SOULSTREAM_PUBLIC_URL`: required public HTTP origin for OAuth metadata and issuer (no path or query). The Linux installer writes `http://127.0.0.1:5200` in password mode (`--public-url` sets it) and keeps the value in the file when it runs again in password mode.
- `DASHBOARD_DIR`: optional path to the built `unified-dashboard/dist` directory when serving the web UI from the orchestrator. Left empty, the orchestrator does not serve the dashboard and `GET /` answers `404`. Health checks use `/api/health` on the orchestrator and `/health` on a worker.
- `AGENT_CHARACTERS_DIR`: optional server directory containing one character bundle per agent ID. Each bundle needs `still.png`; adding `index.html` enables motion. Replacing files takes effect without a deployment. Empty disables character bundles.
- `NODE_NAME`: optional human-readable node label (required when external MCP ingress is enabled).
- `DEFAULT_EXECUTION_NODE_ID`: first-install input for the default execution node, the node that runs cards, conversations, and persistent sessions that name no node. Central stores it once when no value exists yet and ignores it afterwards; change the value in the settings screen under Node placement and isolation (the Linux installer sets `local`). Without a value central still starts, and only the actions that need a node are refused. It is separate from `NODE_NAME`, which only labels the external MCP ingress caller.
- `PERSISTENT_SESSION_BOOTSTRAP`: `true` or `false`, default `false`. When `true`, `GET /api/persistent-sessions` reports `create_defaults.bootstrap_enabled: true`, and once the first coding agent is connected the dashboard calls `POST /api/persistent-sessions/bootstrap` to create one default persistent session. The call creates nothing when the signed-in user already sees a persistent session (it answers `200 {"created": false, "session_id": ...}`), answers `409` with code `bootstrap_disabled` when the switch is off and `bootstrap_unavailable` while no usable model or agent exists, and creates through the ordinary create path (`201 {"created": true, "session_id": ...}`). Overlapping calls from one user create one session. The session is not created during installation because its first turn runs immediately and needs a logged-in coding agent. The Linux installer sets `true`.
- `SOULSTREAM_INSTALL_LANGUAGE`: `ko`, `en`, `ja`, or `zh-Hans`; both installers write the installation language here. It selects the language of the default first instruction of a persistent session and of the line the orchestrator puts before any initial instruction. When it is empty or unknown, both are Korean.

Board and attachment Cloudflare R2 storage settings are managed in the central PostgreSQL database admin settings rather than environment variables.

### Authentication and CORS

- `AUTH_BEARER_TOKEN`: shared service bearer token. Required in `production`; may be left empty in `development`.
- `CORS_ALLOWED_ORIGINS`: explicit allowed CORS origins. Required in `production`. The Linux installer writes the mode's default origins plus the `--public-url` address, and keeps the value in the file when it runs again in password mode without `--public-url`.
- `CLAUDE_OAUTH_CLIENT_ID`: optional OAuth client ID for browser-initiated Claude account connection. Empty turns off only that browser flow.
- `CLAUDE_OAUTH_CALLBACK_URL`: optional OAuth callback URL registered with the Claude OAuth application. Set it together with the client ID.
- `JWT_SECRET`: optional signing secret for dashboard authentication tokens.
- `DASHBOARD_ADMIN_PASSWORD`: administrator password for dashboard password login (requires `JWT_SECRET`). On a Linux one-line installation, `/home/soulstream/soulstream/.admin-password` is the canonical password file shared with atom; change it by re-running the installer with `--set-admin-password` or `--admin-password-file <path>`.
  To recover Soulstream password login, configure this password and run `corepack pnpm --filter orch-server-ts auth:enable-password` on the server.

Administrators can add OpenID Connect providers in Settings > Login. Enter the provider's HTTPS issuer, client ID and client secret, and register the callback URL shown in the form with the provider. Set `SOULSTREAM_PUBLIC_URL` to the public origin used to reach Soulstream so the callback points to the right address. Existing Google clients can be registered as an OIDC provider with the new callback URL.

Each provider can set its own callback domain in the Callback domain field. Leave it blank to use `SOULSTREAM_PUBLIC_URL`. After sign-in, users stay on this domain, so enter the address people normally open the dashboard with. Account linking and desktop app or MCP client sign-in started from another address will fail.

The OAuth authorization server stores its signing and cookie keys in PostgreSQL.
They persist across restarts and must be preserved with the database. Its interaction
endpoint remains unavailable until login and consent are integrated.

### Knowledge, search, usage, and runner controls

- `ATOM_ENABLED`: enables optional Atom knowledge tree integration. The Linux installer sets `true`.
- `ATOM_SERVER_URL`: base URL of the Atom server. The Linux installer sets `http://127.0.0.1:4200`.
- `ATOM_INSTRUCTION_KEY` is an optional service credential for reading Atom instructions, skills, catalogs, guides, and pages. Set it on the orchestrator and each worker that reads Atom. Create a read-only Atom key limited to the instruction branches and any branches referenced by folder pages. Agent Atom MCP tools use the credential configured on the Atom MCP entry. To restore the default, remove the setting from both service configurations, rebuild the worker, and restart both services. Soulstream then resolves its read credential from the existing Atom MCP entry.
- `ATOM_PUBLIC_URL`: optional address a browser can open to reach Atom. `GET /api/status` returns it as `atom_public_url` (`string | null`), and the dashboard uses it for "open in atom" links. It is chosen in this order: `null` when `ATOM_ENABLED` is not `true`; otherwise `ATOM_PUBLIC_URL` when it is not empty; otherwise `ATOM_SERVER_URL` when its host is not a loopback host (`localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`); otherwise `null`. Only `http` or `https` absolute URLs are accepted (a trailing `/` is removed); any other `ATOM_PUBLIC_URL` is ignored with one warning in the log. `ATOM_SERVER_URL` keeps its meaning as the server-to-server address. The Linux installer writes `http://127.0.0.1:4200` in password mode (the SSH tunnel forwards that port) and `https://<MagicDNS name>:8443` in Tailscale mode. In password mode `--atom-public-url` sets it, and rerunning the installer in password mode keeps the value now in the file, including one you edited by hand. In Tailscale mode every run writes it again from the current tailnet name.
- The Atom API key: the Linux installer issues a write-scoped agent key and keeps it in `/home/soulstream/soulstream/.atom-api-key` (`0600`). It also seeds the key into the database (`mcp_secrets` and the `atom` row of `mcp_servers`), and the orchestrator and worker read it from there. It is not written to `.env` files.
- `ATOM_ROOT_NODE_ID`: root node ID for Atom tree lookups. The Linux installer does not set it.
- `SKILL_CATALOG_NODE_ID`: initial Atom node ID for the shared skill catalog.
- `DOMAIN_CATALOG_NODE_ID`: initial Atom node ID for domain catalogs used by `load_skill`.
- `SYSTEM_TIMEZONE`: optional initial IANA timezone; the saved installation setting takes precedence.
- `TYPESAFE_API_KEY`: optional API key for Jev reranking in expanded session search (when absent, expanded search uses local ranking and reports reranking as skipped; see [`orch-server-ts/docs/session-search-deployment.md`](../../orch-server-ts/docs/session-search-deployment.md)).
- `CODEX_CLI_PATH`: optional path override for the Codex CLI binary on ephemeral routes.
- `AGY_CLI_PATH`: optional path override for the Antigravity (`agy`) CLI binary.
- `TURN_SUMMARY_OPENAI_KEY`: optional OpenAI API key for generating turn summaries.
- `USAGE_SUMMARY_POLL_INTERVAL_SECONDS`: polling interval in seconds for provider usage summaries (defaults to `300`).
- `USAGE_SUMMARY_SHARED_ACCOUNTS`: optional shared account grouping configuration for provider usage aggregation.
- `SOUL_RUNNER_PROCESS_ENABLED`: enables isolated runner child processes.
- `SOUL_RUNNER_LEASE_TIMEOUT_MS`: lease timeout in milliseconds for runner processes.

The installer writes these IDs from the seed map as initial inputs. When no catalog setting exists and either ID is set, the orchestrator copies them into central settings once. Later changes belong in Settings > Installation. If the catalogs are unset, catalog tools return an instruction to configure them.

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
- `ATOM_INSTRUCTION_KEY` accepts the same optional read-only credential described in the orchestrator settings. When unset, the worker resolves its credential from central MCP configuration or its local registry. After adding or removing this setting in `.env.soul-server-ts`, [rebuild the worker before restarting it](installation.md#running-from-source).
- The Atom API key is not an environment variable. The worker resolves it from the database (`mcp_servers` id `atom` and `mcp_secrets`) or from the literal `x-api-key` header in `mcp-registry.yaml`.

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

- `AGENTS_CONFIG_PATH`: path whose parent directory contains `mcp-registry.yaml` and `mcp-profiles.yaml`.
- `AGENT_PROFILE_CACHE_PATH`: local cache file path for agent profiles.
- `MODEL_CATALOG_GROUPS`: comma-separated opt-in groups for node-local model presets (empty by default; set `china` only on nodes that should offer China-group models).
- `CLAUDE_ACCOUNT_POOL_ENABLED`: turns on the Claude account pool (`false` when unset). The Linux installer writes `true`, and a rerun switches an existing install over. With the pool on, Claude accounts are connected from the dashboard (Settings → Connect coding agents) and the node advertises `claude_account_pool_v1`. A pool with no accounts is valid.
- `CLAUDE_AUTH_TOKEN_PATH`: optional path to the node's Claude OAuth credentials JSON file (managed via the dashboard or mobile app Claude OAuth flow). With the pool on, the worker tries to move an existing credential at this path into the pool each time it starts while no pool store exists yet, and skips it when the account identity check fails. The installer leaves the path in place for that reason.
- `CLAUDE_SHARED_HOME_DIR`: optional absolute folder whose `.claude` holds the session history (`projects`, `file-history`, and the like) that every Claude pool profile shares. Defaults to the OS user's home. The Windows installer sets it to `<InstallRoot>\agent-home`, together with `CLAUDE_ACCOUNTS_DIR`, `CLAUDE_AUTH_TOKEN_PATH`, and `CODEX_HOME`.
- `AGY_CLI_PATH`: optional path to the Antigravity (`agy`) CLI executable.
- Dashboard login for Codex and Antigravity needs no variable. A node that supports either backend advertises the capability `agent_login_v1` when it registers, and the orchestrator then accepts `POST /api/nodes/:node_id/agent-logins/:provider` for it. The usage summary (`GET /api/usage/summary`) reports `login_supported` on that node's `codex` and `antigravity` providers so the dashboard knows where to offer Connect. Antigravity's login screen needs a terminal, so the worker runs `agy` under `script` (util-linux); the node must have `/usr/bin/script` on the worker's `PATH`. Without it, Antigravity login is rejected with `cli_not_installed` while Codex login still works.
- `INCOMING_FILE_DIR`: local directory for staging incoming session attachments.
- `CLAUDE_SESSION_RUNTIME_V2_ENABLED`: enables the persistent Claude session runtime (`true` by default; `false` acts as an emergency kill switch).
- `CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS`: idle time-to-live in milliseconds for cached Claude runtime entries (defaults to `300000`).
- `CLAUDE_SESSION_RUNTIME_MAX_ENTRIES`: maximum concurrent entries in the Claude session runtime pool (defaults to `16`).
- `CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS`: maximum inactivity gap in milliseconds during a turn (defaults to `1200000`).
- `CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS`: how long a retained Claude session waits for the SDK's own background-completion notification turn to continue as a Soulstream turn before the completion is delivered as follow-up input anyway (defaults to `120000`).
- `CLAUDE_BACKGROUND_RETENTION_CAP_MS`: maximum time a retained Claude session keeps running for background work after its turn ends; when it expires the session is stopped and the caller is told it will not report again (defaults to `3600000`).
- `DASH_USER_NAME`: optional user display name advertised to the orchestrator.
- `DASH_USER_PORTRAIT`: optional user portrait URL or path advertised to the orchestrator.

## Agent profiles

Configure agent profiles in the dashboard's Agent Profiles settings or through the central profile API. A worker uses profiles with a node binding and a backend for that node. The last successful response is cached; when neither central settings nor the cache is available, the worker starts with no agents and refreshes later. Unset fields do not inherit local profile values. A new session retries a central fetch for up to 30 seconds through local MCP or 15 seconds through an orchestrator command. If unavailable, creation fails with the retryable `AGENT_PROFILE_UNAVAILABLE` error.

Profiles can set `default_preset`, `max_turns`, `allowed_tools`, `disallowed_tools`, `always_load_tools`, `claude_permission_mode`, `context_scope`, `claude_auto_memory_enabled`, `mcp_profile`, `atom_contexts`, and `env`. Without a default preset, the backend uses its default model. `context_scope` defaults to `full`; `minimal` omits folder-inherited context. Setting `claude_auto_memory_enabled` to `false` disables Claude's automatic memory. The `model` field is deprecated; use `default_preset` instead. For Claude sessions, the runner adds `Monitor` to `disallowed_tools`.

Set a profile’s optional `reasoning_effort` using the `update_central_agent_profile` MCP tool or the central profile API (`PUT /api/agent-profiles/:agent_id`). An explicit launch effort takes precedence. If the selected preset does not support the profile’s value, the session uses the preset default. Send `null` to clear the central profile setting.

### Default agents created by the installers

The Linux and Windows installers do not write `config/agents.yaml`. Once the services are up, they create central agent profiles with `PUT /api/agent-profiles/<agent_id>`.

Each selected backend gets `<backend>-default`:

- `name`: Claude, Codex, or Antigravity; `backend`: the selected backend; `mcp_profile: default`; no `default_preset`.
- `node_bindings`: node `local` with the installation workspace as `workspace_dir`.
- `atom_contexts` from the nodes loaded with the default instructions: common rules (5), common extra rules (index), coding rules (5), coding extra rules (0), and the Claude rules (5) for `claude` or the Codex rules (5) for `codex`; `antigravity` has none. A node missing from the seed map is left out.

They also get the default agent set that goes with the default instructions. `install/seed/default-agents.json` defines each profile's names per installation language, tool limits, atom contexts, portrait, and conditions. Agents without a fixed backend use the first selected backend, and none sets `default_preset`.

| Agent ID | Role | Created when | Installer |
|---|---|---|---|
| `seosoyoung` | general agent | always | Linux, Windows |
| `seosoyoung-pas` | default persistent session agent | always | Linux, Windows |
| `card-lead` | lead of code cards | `claude` is selected and its instructions are loaded | Linux |
| `researcher`, `builder`, `delivery` | delegation helpers | their instructions are loaded | Linux |

- `card-lead` works in `.local/agent-workspaces/card-lead` under the Soulstream checkout. The Linux installer fills it with its Claude settings, the `eye` subagent, and a `common-files` link to the shared agent files.
- A newly created profile also gets its portrait.
- The installers register the recurring job "Daily review" (in the installation language) once, switched off, with `seosoyoung` as its agent. Switch it on in the recurring jobs settings.
- `DEFAULT_PAS_AGENT_ID` is `seosoyoung-pas`, and `config/mcp-profiles.yaml` has the `pas` profile it uses.

The installers create only the profiles that central does not have. An existing profile is left as it is, with no portrait upload, and another refusal only prints a warning: create the agent in the dashboard settings. Edit agents in the dashboard settings afterwards.

When you update an installation that used `config/agents.yaml`, enter again in the settings screen any value you had changed in that file. An existing persistent session keeps running when a central profile with the same agent ID has a binding for its node.

## MCP servers (`mcp-registry.yaml`, `mcp-profiles.yaml`)

The Linux installer registers two MCP servers in `config/mcp-registry.yaml`: `soulstream` (`http://127.0.0.1:4205/mcp`, `Authorization` from `PORTABLE_LOCAL_MCP_AUTHORIZATION`) and `atom` (`http://127.0.0.1:4200/mcp`, literal `x-api-key` from the issued `.atom-api-key`). `config/mcp-profiles.yaml` defines `default` and `pas`, which both use `mcp_servers: [soulstream, atom]`.

Portable nodes use `SOULSTREAM_PORTABLE_NODE=1`. For older launchers, a node is also portable when the local MCP authorization variable is present and the release manifest contains `model_catalog_path`.

## Files the Linux installer manages

The installer manages `config/mcp-registry.yaml`, `config/mcp-profiles.yaml`, and `/home/soulstream/workspace/AGENTS.md` (`CLAUDE.md` links to it), and, when it creates `card-lead`, the `.claude/settings.json` and `.claude/agents/eye.md` of the card lead folder. `config/.installer-managed.sha256` records, in `sha256sum` format, the SHA-256 of each file as the installer last wrote it. A rerun replaces a file only when it is missing, still has the recorded hash, or has no record line and is exactly what the first-stage installer (before atom support) wrote; a file already identical to the new version is left as it is. Any other file is treated as yours: it is kept unchanged, the installer's new version is written next to it as `<file>.installer-new`, the finish message lists it under `Configuration:`, and its record line is not updated, so later reruns keep it too. To take the new version, move `<file>.installer-new` over the file and run the same command again; the record then follows the file. A `CLAUDE.md` that is a regular file or links somewhere else is also kept.

## Atom (`/home/soulstream/atom/.env`)

The Linux installer manages these keys in Atom's `.env` (`0600`, owned by `soulstream`) and keeps any other line you add:

- `NODE_ENV=production`, `API_HOST=127.0.0.1`, `API_PORT=4200`
- `DATABASE_URL`: the `atom` database on the local PostgreSQL, with the same `soulstream` role and password as Soulstream.
- `JWT_SECRET`: generated once and kept across reruns.
- `DASHBOARD_ADMIN_PASSWORD`: the administrator password shared with Soulstream (`/home/soulstream/soulstream/.admin-password`), set on first install and rotated with `--set-admin-password` or `--admin-password-file <path>` (8 to 128 printable ASCII characters, no leading or trailing space, and none of `#`, `\`, `'`, `"`, or `` ` ``).
- `DASHBOARD_DIR`: `/home/soulstream/atom/dashboard/dist`.
- `FRONTEND_URL`: `http://127.0.0.1:4200`, or `https://<MagicDNS name>:8443` with `--tailscale`. In password mode the installer's `--atom-public-url` sets it, and rerunning in password mode keeps the value now in atom's `.env`.

Atom runs as `soulstream-atom.service`, which starts before the Soulstream services.

## Model catalog

Model presets, usage rates, display names, and catalog persistent session defaults are managed in **Settings > Model catalog**. Central settings are the source of truth; each node caches the received catalog in its data directory.

For new persistent sessions, the catalog's `persistent_defaults` supplies the agent, initial model preset, and fallback models. Administrators can override the default model and fallback order for new sessions (existing ones stay unchanged) in **Settings > Persistent session defaults** (`설정 > 영구 세션 기본 모델`) or with the MCP tools `get_persistent_session_defaults` and `update_persistent_session_defaults`. To create persistent sessions and manage each session's instructions, account and model, display, history, and session story, use **Settings > Persistent agent sessions** (`설정 > 영구 에이전트 세션`).

- **Node groups**: a preset without `group` is advertised on every node. A preset with `group: china` is advertised only when the node sets `MODEL_CATALOG_GROUPS=china` (comma-separated; empty by default).
- **No restart**: nodes receive central changes and re-advertise their catalogs without restarting.
- **Usage rates**: `orch-server-ts` prices new usage ingests with the central rates and assigns a price version when they change.
- **Rate-compatible versions**: `price_snapshot.rate_compatible_price_versions` records earlier versions with compatible model rates.
- **Invalid edits**: an invalid edit leaves the last valid catalog in effect and is reported in the log.
- **Startup**: a node uses the central document when available; otherwise it keeps its cache, or starts with an empty catalog if no cache exists.

Preset rules:

- Preset `id` values form a shared vocabulary across nodes even if the underlying `model` string differs by node.
- `supported_efforts` lists the reasoning effort levels advertised by the backend CLI or SDK; `default_effort` must be a member of `supported_efforts`. Omit both fields when a backend or endpoint does not support effort selection.
- Presets can define an `env` map (for example, `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY: "${KIMI_API_KEY}"`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, and `AGY_CLI_AUTO_COMPACT_OVERRIDE`). The `claude` and `antigravity` backends pass the resolved `env` to the agent process they spawn. `ANTHROPIC_BASE_URL` must be set together with exactly one credential: `ANTHROPIC_API_KEY` or Bearer authentication via `ANTHROPIC_AUTH_TOKEN`. If a referenced environment variable is unset on the node, the preset remains visible in the UI with `available: false` and `reason: env_unresolved`.
- Presets can also define `mcp_tool_allowlist` per agent profile to restrict exposed MCP tools.

### Turn and session summaries

Whether the orchestrator generates turn summaries and session summaries (the session story that folds turn summaries), and which models it tries in which order, is an administrator setting rather than a file setting. It is stored in the `system_settings` table under the key `summary_settings` (no migration; a missing row means **both off**, with empty model lists) and edited in **Settings > Summaries** (`설정 > 요약`) or with `GET`/`PUT /api/admin/settings/summaries`. Turn and session summaries have their own switch and their own model list (up to five catalog presets each). A list is tried from the top; the next model is used only when the one before it is out of quota or cannot be used. Only presets whose backend is `claude` (without `ANTHROPIC_*` env that points the CLI at another provider), `antigravity` or `codex` are accepted, and a part can be switched on only with at least one model. Changes apply to the running orchestrator within 30 seconds; no restart is needed. If turn summaries are off while session summaries stay on, the session story keeps folding the turn summaries that were already stored.

The `enabled` and `preferred_model_presets` keys of `orch-server-ts/config/turn-summary.yaml` (and its `turn-summary.local.yaml` overlay), together with the catalog's `task_defaults.turn_summary_preferred`, are read only for a one-time seed. When the orchestrator starts and no `summary_settings` row exists, and the file settings say `enabled: true`, it stores the order the earlier chain ran: for turn summaries the preferred presets followed by the codex preset serving the file's `model`; for session summaries the preferred presets without antigravity followed by the codex preset serving `story_model`. A fresh install whose file says `enabled: false` stays off. Once the row exists the file keys are ignored (the file schema still accepts them). The remaining keys of the file (instructions, time limits, catch-up window, thresholds) are still read from the file.

## Secrets guidance

- Store service tokens (`AUTH_BEARER_TOKEN`, `MCP_EXTERNAL_INGRESS_BEARER_TOKEN`), OAuth credentials, `DATABASE_URL`, and provider API keys in untracked `.env` files or your process manager's secret store. Never commit secrets to git.
- Place MCP configuration files and `CLAUDE_AUTH_TOKEN_PATH` in a persistent shared directory outside the release checkout so code deployments do not overwrite node configuration or OAuth tokens.
- Never forward `MCP_INTERNAL_PORT` through nginx or any public reverse proxy; it must remain bound to `127.0.0.1` for node-local agent runners.

## Agent messaging policy

The orchestrator reads `messaging_policy` in `system_settings`. Set its JSON value to `{"mode":"connected"}` to limit agent messages to the caller chain, the current assignees of linked cards, the coordinator, and enabled persistent sessions. Restricted sessions can message only sessions in their caller chain. A missing setting or `{"mode":"open"}` retains the default behavior. With `connected`, people can edit links via `PUT /api/cards/:id/links` and the coordinator can use `set_card_links`.

Deploy the orchestrator before the workers. Enable `connected` only after all nodes run a version that supports it and the delivery ledger is enabled on every execution node. The orchestrator checks recipients at ledger admission. `dispatch_work` follow-ups and `send_message_to_coordinator` are exempt from this check. On nodes using emergency legacy mode (`CLAUDE_SESSION_RUNTIME_V2_ENABLED=false`), same-node sends bypass the ledger and therefore bypass the `connected` restriction.

## Search index retention

Tool output search indexes (`tool_result`, `tool_start`, and `thinking`) are retained without a time limit by default. Authenticated users and agent sessions can use `GET` and `PUT /api/admin/settings/search-index-retention` to manage the setting. A PUT body has the form `{"value":{"toolIndexRetentionDays":30},"expectedVersion":0}`; use `null` for unlimited retention and the current version for updates.

Only search indexes are removed; event records remain. Increasing the retention period does not restore indexes already removed. Duplicate `complete` and `result` search indexes are removed independently of this setting.
