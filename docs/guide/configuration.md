# Configuration

Soulstream keeps its settings and secrets in the orchestrator's PostgreSQL database as runtime settings. Administrators view and change global values and per-node values in **Settings > Runtime settings**; saved values apply after the service restarts. Environment files hold only the bootstrap keys that a process needs to start and reach the orchestrator database. Reference templates live in [`orch-server-ts/.env.example`](../../orch-server-ts/.env.example), [`.env.soul-server-ts.example`](../../.env.soul-server-ts.example).

## Orchestrator environment variables

The orchestrator reads these bootstrap keys from its environment or `.env.orch`:

| Variable | Notes |
|---|---|
| `ENVIRONMENT` | Required runtime mode: `development`, `test`, or `production`. |
| `HOST` | HTTP listener bind address (defaults to `127.0.0.1` in local setups). |
| `PORT` | HTTP listener port (defaults to `5200`). |
| `DATABASE_URL` | Required PostgreSQL connection URL. |
| `AUTH_BEARER_TOKEN` | Shared service bearer token. Required in `production`; may be left empty in `development`. |
| `MIGRATION_DATABASE_URL` | Optional PostgreSQL URL for schema migrations when the migration role differs from the runtime role. When empty or unset, migrations use `DATABASE_URL`. |

Other environment keys are not part of the bootstrap and belong to runtime settings. See [Moving configuration from environment files](deployment.md#moving-configuration-from-environment-files) for how existing environment files are moved and which keys can be deleted.

## Worker environment variables

The worker reads these bootstrap keys from its environment or `.env.soul-server-ts`:

| Variable | Notes |
|---|---|
| `SOULSTREAM_NODE_ID` | Unique node identifier advertised to the orchestrator. |
| `SOULSTREAM_UPSTREAM_URL` | `ws://` or `wss://` URL of the orchestrator's `/ws/node` endpoint. |
| `HOST` | Local HTTP bind address (defaults to `127.0.0.1`). |
| `PORT` | Local HTTP port for health and node-local routes (defaults to `4205`). The worker's `/health` reports `source_commit`, the `HEAD` of the checkout when `soul-server-ts` was last built; rebuild after pulling to refresh it. |
| `ENVIRONMENT` | Runtime environment (`development`, `test`, or `production`). |
| `DATABASE_URL` | PostgreSQL connection URL used by release and build tooling. The worker runtime itself does not connect to PostgreSQL. |
| `AUTH_BEARER_TOKEN` | Shared service bearer token (required when `ENVIRONMENT=production`). |
| `EVENT_OUTBOX_DIR` | Node-local directory for durable event buffering and retry. |
| `AGENT_PROFILE_CACHE_PATH` | Local cache file path for agent profiles. |
| `MCP_INTERNAL_PORT` | Loopback TCP port (`127.0.0.1`) for the stateless internal MCP listener (defaults to `PORT+1`, must differ from `PORT`). |

On installed workers the environment file may also contain `PORTABLE_LOCAL_MCP_AUTHORIZATION`, `CODEX_HOME`, and `CLAUDE_CONFIG_DIR`. The Linux installer writes the local MCP authorization; the Windows installer also writes the two agent home paths.

Other worker environment keys are not part of the bootstrap and belong to runtime settings. See [Moving configuration from environment files](deployment.md#moving-configuration-from-environment-files) for how existing environment files are moved and which keys can be deleted.

## Runtime settings

Open **Settings > Runtime settings** in the dashboard. The page has a **Global settings** list and a **Node settings** entry for each registered node. Saved values apply after the affected service restarts.

### Global settings

Each area sets values that apply to the orchestrator and to every node unless the node overrides them.

#### Atom

| Setting | Notes |
|---|---|
| Enabled | Enables optional Atom knowledge tree integration. Default off; the Linux installer sets it on. |
| Server URL | Base URL of the Atom server. The Linux installer sets `http://127.0.0.1:4200`. |
| Public URL | Optional browser-facing address. `GET /api/status` returns it as `atom_public_url` (`string \| null`), and the dashboard uses it for "open in atom" links. It is empty when Enabled is off; otherwise it is this value when set, or Server URL when that host is not loopback (`localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`). Only absolute `http` or `https` URLs are accepted (a trailing `/` is removed); any other value is ignored with one log warning. The Linux installer sets `http://127.0.0.1:4200` in password mode and `https://<MagicDNS name>:8443` in Tailscale mode. |
| Root node ID | Root node ID for Atom tree lookups. The Linux installer does not set it. |
| Rule root IDs | Atom node IDs whose subtrees agents may load as rule context. |

For server-side Atom instruction reads, create an MCP secret named `atom-instruction-key` in central MCP settings. Use an Atom key with read access to the instruction branches and branches referenced by folder pages. Managed workers receive the key with central MCP sync. Agent Atom MCP tools use the credentials on their MCP entries. Delete the secret to restore the existing Atom MCP credential lookup.

Personal skills live under a top-level **Personal skills** branch. Each person can read and write their own branch. Admins and accounts or keys with Whole tree access (including the shared server key) can read all of them. Keep a separate `atom-instruction-key` without access to this branch. Creation stops if Soulstream cannot verify that restriction. Never map personal skills to a folder.

Switching Atom servers clears folder mappings. Soulstream keeps skill ownership and matches saved node IDs against the connected tree. A different tree gets new branches when needed. Reconnecting the original tree, even at another address, reuses its branches.

When someone leaves, open **Hand-over** and settle their home first. For an older list, select **Check Atom again** to collect the home.

- **Give** moves the home into the recipient’s home as an ordinary folder. The recipient can read everything inside, including conversations. You can then give them the main assistant as an extra assistant.
- **Keep** leaves the home in place for the person’s return.
- **Delete** archives the folder inside the deciding Admin’s home. An Admin can restore it.

Admins retain access. Before giving or archiving a home, check the names and folders in the dialog. People keep the folders they could open through roles. If the move would change someone else’s access, Hand-over refuses it and names them. The folder keeps its name and creator history. A main assistant still owned by the departing person becomes an extra assistant and stays on the list. After either move, the returning person gets an empty home at sign-in and can create a new main assistant.

When someone leaves, Soulstream closes their Atom access first. Hand-over lists the topmost private branches on the connected server, including the person’s own skills if private. The shared Personal skills root and its ancestors are always excluded. If a colleague can also read a branch, review access in Atom and refresh the list. Admins and Whole tree access do not count as other readers. If a branch, its ancestor or its descendant maps to a folder, the folder controls access. Repeat collection to refresh an open departure.

**Give** moves the whole branch under the recipient’s private skills so it inherits access. Older versions stay closed to the recipient. Entries set by hand in Atom stay in place. **Keep** leaves the branch with Admins. **Delete** removes the branch and everything below it. A saved personal branch, including one kept or on an earlier server, still prevents deleting the person (`USER_IN_USE`).

The Atom API key: the Linux installer issues a write-scoped agent key and keeps it in `/home/soulstream/soulstream/.atom-api-key` (`0600`). It also seeds the key into the database (`mcp_secrets` and the `atom` row of `mcp_servers`), and the orchestrator and worker read it from there. It is not written to `.env` files.

#### Auth boundary

| Setting | Notes |
|---|---|
| Allowed email | Optional owner email used for account notifications. |
| CORS allowed origins | Explicit allowed CORS origins. Required in `production`. The Linux installer writes the mode's default origins plus the `--public-url` address. |
| Soulstream public URL | Required public HTTP origin for OAuth metadata and issuer (no path or query). The Linux installer writes `http://127.0.0.1:5200` in password mode (`--public-url` sets it); a rerun in password mode leaves the saved value. Tailscale mode writes the tailnet HTTPS address on every run. |
| Legacy service access | `off` or `on`; default `off`. With `on`, verified legacy service credentials retain their existing access for calls without a session, subject to node credential route restrictions. Session-bound calls still require session authorization. With it on, the orchestrator refuses to start when active users plus pending, unexpired invitations exceed one. Set it to `off` before inviting a second person. |
| JWT secret | Signing secret for dashboard authentication tokens. Required when Dashboard admin password enables password login. |
| System bearer token | Separate secret for system callers. It differs from `AUTH_BEARER_TOKEN` and grants access to every folder. Keep it out of worker and agent environments and omit session identifiers from system requests. |
| Dashboard admin password | Administrator password for dashboard password login (requires JWT secret). On a Linux one-line installation, `/home/soulstream/soulstream/.admin-password` is the canonical password file shared with atom; change it by re-running the installer with `--set-admin-password` or `--admin-password-file <path>`. To recover Soulstream password login, set this password and JWT secret and run `corepack pnpm --filter orch-server-ts auth:enable-password` on the server. |
| Use Tailscale auth | Requires Tailscale Serve identity for dashboard login. Requires a loopback `HOST`. |
| Tailscale allowed login | Tailscale account login allowed to sign in; required when Use Tailscale auth is on. |

Administrators can add OpenID Connect providers in Settings > Login. Enter the provider's HTTPS issuer, client ID and client secret, and register the callback URL shown in the form with the provider. Set **Soulstream public URL** to the public origin used to reach Soulstream so the callback points to the right address. Existing Google clients can be registered as an OIDC provider with the new callback URL.

Each provider can set its own callback domain in the Callback domain field. Leave it blank to use **Soulstream public URL**. After sign-in, users stay on this domain, so enter the address people normally open the dashboard with. Account linking and desktop app or MCP client sign-in started from another address will fail.

The OAuth authorization server stores its signing and cookie keys in PostgreSQL.
They persist across restarts and must be preserved with the database. The authorization
server uses the dashboard sign-in and asks users to approve each app’s requested access.

#### External MCP access

| Setting | Notes |
|---|---|
| Enabled | Enables the dedicated credential-bound external MCP ingress route (disabled by default; requires Node name and the other required fields). |
| Path | HTTP path for external MCP ingress. It must be a normalized absolute HTTP path different from `/mcp` and `/mcp/internal`. |
| Source | Caller source identifier attached to external ingress requests. Use a lowercase source ID other than `internal` or `browser`. |
| Display name | Display name for the external ingress caller (at most 120 characters). |
| Bearer token | Shared bearer token for existing external MCP connections. It differs from `AUTH_BEARER_TOKEN`. |
| Node name | Human-readable node label; required when Enabled is on. |
| MCP allowed hosts | Host allowlist for the dedicated external MCP connector. Defaults to `localhost` and `127.0.0.1`. |
| Events state file | Absolute file path for persisting external MCP subscription state. Requires Enabled. |

Once external MCP access is enabled, share the full external MCP URL with users.
Claude Code and Codex can [connect by signing in to Soulstream](agents-and-tools.md#connect-claude-code-or-codex-to-soulstream).

#### Claude OAuth

| Setting | Notes |
|---|---|
| Client ID | Optional OAuth client ID for browser-initiated Claude account connection. Empty turns off only that browser flow. |
| Callback URL | Optional OAuth callback URL registered with the Claude OAuth application. Set it together with Client ID. |

#### Integrations

| Setting | Notes |
|---|---|
| Typesafe API key | Optional API key for Jev reranking in expanded session search. When absent, expanded search uses local ranking and reports reranking as skipped; see [`orch-server-ts/docs/session-search-deployment.md`](../../orch-server-ts/docs/session-search-deployment.md). |
| Turn summary OpenAI key | Optional OpenAI API key for generating turn summaries. |
| LLM OpenAI API key | Optional API key for OpenAI models in the worker LLM adapter. |
| LLM Anthropic API key | Optional API key for Anthropic models in the worker LLM adapter. |
| Codex API key | Optional API key passed to Codex processes and model discovery. |
| Haniel orchestrator URL | Optional base URL of the Haniel orchestrator observed by node services tools. |
| Haniel orchestrator token | Token for the Haniel orchestrator, entered directly. Set it together with Haniel orchestrator URL. |

The Haniel orchestrator token can also be overridden for an individual node under **Global overrides**.

#### Usage summary

| Setting | Notes |
|---|---|
| Poll interval (seconds) | Polling interval for provider usage summaries; defaults to `300`. |
| Shared accounts | Shared account groupings for usage aggregation, one group per line as `provider, nodeA, nodeB, ...`. The provider must be `claude`, `codex`, `antigravity`, or `opencode_go`, and each group needs at least two unique node IDs. |

#### Orchestrator

| Setting | Notes |
|---|---|
| Dashboard directory | Optional path to the built `unified-dashboard/dist` directory when serving the web UI from the orchestrator. Left empty, the orchestrator does not serve the dashboard and `GET /` answers `404`. Health checks use `/api/health` on the orchestrator and `/health` on a worker. |
| Agent characters directory | Optional server directory containing one character bundle per agent ID. Each bundle needs `still.png`; adding `index.html` enables motion. Replacing files takes effect without a deployment. Empty disables character bundles. |
| Portable node releases folder | Optional folder holding portable node releases; unset disables the release routes. |
| Antigravity(agy) CLI path | Optional path override for the Antigravity (`agy`) CLI binary. |
| Codex CLI path | Optional path override for the Codex CLI binary on ephemeral routes. |
| Default PAS agent ID | Agent ID for persistent sessions that name no agent. Empty uses the catalog's `persistent_defaults` agent. The installer sets `seosoyoung-pas`. |
| Persistent session bootstrap | `true` or `false`, default `false`. When on, `GET /api/persistent-sessions` reports `create_defaults.bootstrap_enabled: true`, and once the first coding agent is connected the dashboard creates one default persistent session. Overlapping calls from one user create one session. The Linux installer sets `true`. |
| Install language | `ko`, `en`, `ja`, or `zh-Hans`; both installers write the installation language. It selects the language of the default first instruction of a persistent session and of the line the orchestrator puts before any initial instruction. When empty or unknown, both are Korean. |
| Enable Soul Runner process | Enables isolated runner child processes. |
| Soul Runner lease timeout (ms) | Lease timeout in milliseconds for runner processes; default `1800000`. |

#### Node defaults

These values apply to every node unless the node overrides them under **Global overrides**.

| Setting | Notes |
|---|---|
| Log level | Logger verbosity: `fatal`, `error`, `warn`, `info`, `debug`, or `trace`. Default `info`. |
| Dashboard username | Optional user display name advertised to the orchestrator. |
| Enable MCP | Enables the worker's built-in MCP server. Default off. |
| MCP path | Base MCP path prefix (defaults to `/mcp`; the internal route mounts at `<MCP path>/internal`). |
| Require MCP auth | Requires bearer authentication on MCP requests. Required when Enable MCP is on in `production`. |
| MCP allowed hosts | Host allowlist for worker MCP requests. Defaults to `localhost` and `127.0.0.1`. Required when Enable MCP is on with a non-loopback listener unless Require MCP auth is on. |
| Enable Claude account pool | Turns on the Claude account pool. The Linux installer sets it on for a fresh install; when a central value already exists, the value set in the dashboard remains. With the pool on, Claude accounts are connected from the dashboard (Settings → Connect coding agents) and the node advertises `claude_account_pool_v1`. A pool with no accounts is valid. |
| Enable Claude session runtime v2 | Enables the persistent Claude session runtime; default on. Turning it off acts as an emergency kill switch. |
| Claude session idle TTL (ms) | Idle time-to-live for cached Claude runtime entries; default `300000`. |
| Claude session max entries | Maximum concurrent entries in the Claude session runtime pool; default `16`. |
| Claude session turn timeout (ms) | Maximum inactivity gap during a turn; default `1200000`. |
| Claude background followup deadline (ms) | How long a retained Claude session waits for the SDK's own background-completion notification turn to continue as a Soulstream turn before the completion is delivered as follow-up input anyway; default `120000`. |
| Claude background retention cap (ms) | Maximum time a retained Claude session keeps running for background work after its turn ends; when it expires the session is stopped and the caller is told it will not report again; default `3600000`. |
| Codex app server request timeout (ms) | JSON-RPC deadline for ordinary Codex app-server requests; default `30000` when empty. |
| Codex app server startup timeout (ms) | Longer JSON-RPC deadline for `initialize`, `thread/start`, and `thread/resume`; default `120000` when empty. |
| Codex detached result retention (ms) | Process-runner grace period for terminal results from detached Codex commands; default `1800000`. |
| Soul Runner lease timeout (ms) | No-progress window before a live process is classified as hung; default `1800000`. |
| Soul Runner reaper interval (ms) | Node-local registration scan cadence while process mode is on; default `15000`. |
| Soul Runner terminal retention (ms) | Retention window before fully acknowledged terminal session state is deleted; default `86400000`. |
| Session isolation local MCP | Comma-separated `serverId:port` list of local MCP servers for isolated sessions. |
| Session isolation test DB URL | PostgreSQL URL for the isolated session test database. Set it together with the node's Session isolation test DB. |

### Node settings

Each node page sets values for that node. **Node runtime settings** holds its own fields; **Global overrides** holds optional node-specific values for global settings. Each override can use the global value or a node value, and **Restore global value** clears the override.

#### Node runtime settings

| Setting | Notes |
|---|---|
| Soulstream backends | `claude`, `codex`, or `antigravity` enabled on the node. Empty enables every backend. |
| Model catalog groups | Comma-separated opt-in groups for node-local model presets; empty by default. Set `china` only on nodes that should offer China-group models. |
| Enable worktree MCP | Node-local rollout gate for git worktree MCP tools; default off. |
| Worktree create timeout (ms) | Timeout for creating a git worktree; default `120000`, maximum `1800000`. |
| Enable Soul Runner process | Enables isolated runner child processes on this node. |
| Session isolation mode | `off` or `enforce`; default `off`. `enforce` requires Require MCP auth and Session isolation pasta path. |
| Agents config path | Path whose parent directory contains `mcp-registry.yaml` and `mcp-profiles.yaml`. |
| Agent common files directory | Shared directory for skill scripts and common agent files. The worker passes it to agents as `AGENT_COMMON_FILES_DIR`. |
| Antigravity(agy) CLI path | Path to the Antigravity (`agy`) CLI executable. |
| Codex CLI path | Path to the Codex CLI executable. |
| Claude accounts directory | Directory for the Claude account pool. Defaults to `~/.claude-accounts` when the pool is on. |
| Claude auth token path | Optional path to the node's Claude OAuth credentials JSON file. With the pool on, the worker tries to move an existing credential at this path into the pool each time it starts while no pool store exists yet, and skips it when the account identity check fails. The installer leaves the path in place for that reason. |
| Claude shared home directory | Optional absolute folder whose `.claude` holds the session history (`projects`, `file-history`, and the like) that every Claude pool profile shares. Defaults to the OS user's home. The Windows installer sets it to `<InstallRoot>\agent-home`. |
| Dashboard user portrait | Optional user portrait URL or path advertised to the orchestrator. |
| Incoming file directory | Local directory for staging incoming session attachments. |
| Soul Runner state directory | Per-session socket, SQLite, pid, and lock files. Required when Enable Soul Runner process is on. |
| Soul Runner artifact directory | Self-contained runner build artifacts copied into immutable releases. Required when Enable Soul Runner process is on. |
| Soul Runner releases directory | Parent of immutable release-id directories. Required when Enable Soul Runner process is on. |
| Worktree projects root | Absolute path to the shared repositories directory. Required when Enable worktree MCP is on. |
| Session isolation pasta path | Absolute path to the `pasta` helper used by isolated sessions. Required when Session isolation mode is `enforce` on non-Windows hosts. |
| Session isolation test DB | `hostPort:sandboxPort` port mapping for the isolated session test database. Set it together with **Node defaults > Session isolation test DB URL**. |
| Haniel dashboard URL | Optional URL of the Haniel dashboard observed by node services tools. Set it together with Haniel dashboard token. |
| Haniel dashboard token | Token for the Haniel dashboard, entered directly. |

Dashboard login for Codex and Antigravity needs no setting. A node that supports either backend advertises the capability `agent_login_v1` when it registers, and the orchestrator then accepts `POST /api/nodes/:node_id/agent-logins/:provider` for it. The usage summary (`GET /api/usage/summary`) reports `login_supported` on that node's `codex` and `antigravity` providers so the dashboard knows where to offer Connect. Antigravity's login screen needs a terminal, so the worker runs `agy` under `script` (util-linux); the node must have `/usr/bin/script` on the worker's `PATH`. Without it, Antigravity login is rejected with `cli_not_installed` while Codex login still works.

#### Global overrides

| Setting | Notes |
|---|---|
| Atom enabled | Overrides **Global settings > Atom > Enabled** for this node. |
| Atom server URL | Overrides **Global settings > Atom > Server URL** for this node. |
| Atom rule root IDs | Overrides **Global settings > Atom > Rule root IDs** for this node. |
| Haniel orchestrator URL | Overrides **Global settings > Integrations > Haniel orchestrator URL** for this node. |
| Haniel orchestrator token | Overrides **Global settings > Integrations > Haniel orchestrator token** for this node. |
| Node defaults | Overrides any **Global settings > Node defaults** field for this node. |

### Install inputs

A few initial values are stored as installation settings:

- `DEFAULT_EXECUTION_NODE_ID`: default execution node, the node that runs cards, conversations, and persistent sessions that name no node. Change it in **Settings > Node placement and isolation** (the Linux installer sets `local`). Without a value central still starts, and only the actions that need a node are refused. It is separate from **Node name**, which only labels the external MCP ingress caller.
- `SKILL_CATALOG_NODE_ID` and `DOMAIN_CATALOG_NODE_ID`: initial Atom node IDs for the shared skill catalog and the domain catalogs used by `load_skill`. The installer writes these IDs from the seed map as initial inputs. Change them in **Settings > Installation**. If the catalogs are unset, catalog tools return an instruction to configure them.
- `SYSTEM_TIMEZONE`: optional initial IANA timezone; the saved installation setting takes precedence and is managed in **Settings > Installation**.

See [Moving configuration from environment files](deployment.md#moving-configuration-from-environment-files) for how environment values are moved and which keys can be deleted.

Portable nodes use `SOULSTREAM_PORTABLE_NODE=1`. For older launchers, a node is also portable when the local MCP authorization variable is present and the release manifest contains `model_catalog_path`. On a portable node, environment values injected by the launcher take precedence over central runtime settings.

### Recovering settings from the command line

If you cannot open the dashboard, run `runtime-config:recover` from the repository root. It reads `DATABASE_URL` from the environment, or from the file given with `--env-file`:

```bash
corepack pnpm --dir orch-server-ts runtime-config:recover --show --env-file ../.env.orch
```

`--show` prints the saved configuration with secrets masked. `--set <path>=<value>` writes one value and can be repeated; it creates the central configuration with defaults when none exists yet. For example:

```bash
corepack pnpm --dir orch-server-ts runtime-config:recover --set authBoundary.soulstreamPublicUrl=http://127.0.0.1:5200 --set orchestrator.dashboardDir=/path/to/unified-dashboard/dist --env-file ../.env.orch
```

Use dot paths for nested settings (for example `authBoundary.legacyServiceAccess`, `authBoundary.dashboardAdminPassword`, `orchestrator.installLanguage`). Boolean values accept `true`/`false`, and list values accept a comma-separated list or a JSON array, except `usageSummary.sharedAccounts`, which accepts only a JSON array of `[provider, nodeA, nodeB, ...]` groups.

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
- The default persistent session agent is `seosoyoung-pas` (**Settings > Runtime settings > Orchestrator > Default PAS agent ID**), and `config/mcp-profiles.yaml` has the `pas` profile it uses.

The installers create only the profiles that central does not have. An existing profile is left as it is, with no portrait upload, and another refusal only prints a warning: create the agent in the dashboard settings. Edit agents in the dashboard settings afterwards.

When you update an installation that used `config/agents.yaml`, enter again in the settings screen any value you had changed in that file. An existing persistent session keeps running when a central profile with the same agent ID has a binding for its node.

## MCP servers (`mcp-registry.yaml`, `mcp-profiles.yaml`)

The Linux installer registers two MCP servers in `config/mcp-registry.yaml`: `soulstream` (`http://127.0.0.1:4205/mcp`, `Authorization` from `PORTABLE_LOCAL_MCP_AUTHORIZATION`) and `atom` (`http://127.0.0.1:4200/mcp`, literal `x-api-key` from the issued `.atom-api-key`). `config/mcp-profiles.yaml` defines `default` and `pas`, which both use `mcp_servers: [soulstream, atom]`.

To allow a registry entry in sandboxed non-Admin Claude sessions, add `allow_in_sandbox: true` to its HTTP or SSE definition. Leave the field out or set it to `false` to keep the entry out of the sandbox. Use separate server IDs and limited keys for each agent. See [Atom tools for sandboxed agents](../mcp.md#atom-tools-for-sandboxed-agents) for central settings and profile setup.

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

- **Node groups**: a preset without `group` is advertised on every node. A preset with `group: china` is advertised only when the node sets **Model catalog groups** to `china` (**Settings > Runtime settings > Node settings**, comma-separated; empty by default).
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

- Store bootstrap secrets (`DATABASE_URL`, `AUTH_BEARER_TOKEN`, `MIGRATION_DATABASE_URL`) in untracked `.env` files or your process manager's secret store. Central runtime settings hold provider API keys, OAuth credentials, and other application secrets. Never commit secrets to git.
- Place MCP configuration files and the file named by **Claude auth token path** in a persistent shared directory outside the release checkout so code deployments do not overwrite node configuration or OAuth tokens.
- Never forward `MCP_INTERNAL_PORT` through nginx or any public reverse proxy; it must remain bound to `127.0.0.1` for node-local agent runners.

## Agent messaging policy

The orchestrator reads `messaging_policy` in `system_settings`. Set its JSON value to `{"mode":"connected"}` to limit agent messages to the caller chain, the current assignees of linked cards, the coordinator, and enabled persistent sessions. Restricted sessions can message only sessions in their caller chain. A missing setting or `{"mode":"open"}` retains the default behavior. With `connected`, people can edit links via `PUT /api/cards/:id/links` and the coordinator can use `set_card_links`.

Deploy the orchestrator before the workers. Enable `connected` only after all nodes run a version that supports it and the delivery ledger is enabled on every execution node. The orchestrator checks recipients at ledger admission. `dispatch_work` follow-ups and `send_message_to_coordinator` are exempt from this check. On nodes with emergency legacy mode (**Enable Claude session runtime v2** turned off), same-node sends bypass the ledger and therefore bypass the `connected` restriction.

## Search index retention

Tool output search indexes (`tool_result`, `tool_start`, and `thinking`) are retained without a time limit by default. Authenticated users and agent sessions can use `GET` and `PUT /api/admin/settings/search-index-retention` to manage the setting. A PUT body has the form `{"value":{"toolIndexRetentionDays":30},"expectedVersion":0}`; use `null` for unlimited retention and the current version for updates.

Only search indexes are removed; event records remain. Increasing the retention period does not restore indexes already removed. Duplicate `complete` and `result` search indexes are removed independently of this setting.

## Connect an existing Atom installation

1. In **Settings > Runtime settings > Global settings > Atom**, enable Atom and set **Server URL** to your Atom server’s base URL. Restart the orchestrator to apply changes. Use HTTPS when the connection crosses a network.
2. In Atom, open **Settings → Permissions → Admin API keys** and create a key for Soulstream.
3. In Soulstream, open **Settings → Agents → Atom**, paste the key and select **Connect**. Soulstream checks the key with Atom before saving it. If the page reports a different sign-in issuer or no issuer, check the sign-in settings in both installations.
4. Under **Folders and branches**, choose a Soulstream folder and an Atom branch. Save the mapping. An Atom branch can belong to one folder, and a folder can have several branches.

To rotate the key, create its replacement in Atom, save it in Soulstream, then turn off the old key in Atom. Rotation on the same server preserves the mappings and permission import state.

### Personal keys

Soulstream uses a personal key on the server to limit Atom results to what each person can read. **Settings > Atom > Personal keys** shows each key’s state. If an Admin turns off or deletes a key in Atom, it stays off until an Admin clicks **Make a new key** here. **Last changed** includes failed attempts.

Disconnecting clears the saved admin key, branch mappings, permission import decision, and pending handovers in Soulstream. Saving a new key after changing **Server URL** starts with empty mappings and import state. Both actions clear personal keys, but keys an Admin turned off stay off. Replacing the admin key on the same server keeps personal keys. Review existing permissions in Atom before importing them again. Disconnecting does not revoke the admin key in Atom.

### Bring in existing Atom permissions

Have the person sign in to Atom with Soulstream. If Atom finds an existing account with that email, the sign-in creates a pending link. As an Atom Admin, open **Users** and confirm the pending link after checking that its issuer is your Soulstream URL and its subject is the person's Soulstream account ID.

After connecting Atom and matching its branches to Soulstream folders, choose **Bring in from Atom**. Review each person's folder access and the number of cards and sessions it opens. Clear the checkbox for any folder you want to leave out, then accept the preview. Choose **Skip** to finish setup without importing anything. Soulstream asks for this decision once per connection.

The first successful sync hands the accepted manual grants over to Soulstream. Other manual grants stay in Atom. Existing Soulstream denies and higher permissions still apply. Accounts Soulstream created or was handed continue to be managed by sync.

### Sync people's permissions to Atom

Configure Atom's sign-in issuer to use Soulstream, save at least one folder mapping, and finish or skip the import. In Soulstream's Atom settings, select **Sync now**. Review access losses and gains, account changes, and access that stays because of permissions set in Atom. When the sync offers **Let Soulstream manage this account** for an eligible account, selecting it makes a fresh preview for that link.

Confirm you have reviewed any access losses, then select **Apply permissions**. Review any updated preview before applying again. If Soulstream cannot confirm the result, select **Sync now** to check what Atom would change next. The page displays the last successful sync time.

Atom's reserved password owner (`owner@local`) is reported in the preview. To sync an Admin account, use a Soulstream sign-in account with a regular email address. Use Atom's **Permissions** page to remove access that was granted in Atom. To restore access, update the person's permissions in Soulstream and sync again, or add access directly in Atom.

### Keep Atom up to date automatically

After **Sync now** has successfully applied permissions for the current connection, turn on **Auto-sync** below it. It is off by default. While it is on, changes in Soulstream can remove people’s and keys’ Atom access without a preview. Replacing the connection or removing the last folder mapping turns it off.

Soulstream checks for changes every 30 seconds. With Atom available, a change usually reaches it on the next check, plus the time it takes to apply. Soulstream permission edits continue while Atom is slow or unavailable. Failed syncs retry with increasing delays of up to five minutes. A restart resumes the saved settings and retry schedule.

The Atom page shows the last successful sync, how long Atom has been behind, and any problems that need attention. If an account needs an Admin to let Soulstream manage it, use **Sync now** to review that account. Other eligible changes are applied automatically.

### Give an MCP profile its own Atom key

Agents normally reach Atom with the shared `atom` server entry and its key. An Admin can give an MCP profile its own key instead, limited to what one person or group can read or write in Soulstream.

1. Under **Agent keys** on the Atom page, find the profile and select **Change**. The list shows the profiles that use Atom and the agents on each.
2. Turn on **Own Atom key** and choose whose access it follows. A person gives the key that person's folder access. A group gives what the group's roles allow by themselves. An Admin gives the whole tree. **Nobody** leaves the key with what everyone may read.
3. Select **Sync now**. The preview lists the agents that lose access first, including those moving off the shared key and those whose sandboxed sessions lose Atom. Atom can't tell Soulstream which branches agents used with the shared key, so a move lists what the new key will have. Confirm and apply.

The sync makes the key in Atom, applies its permissions, then switches the profile. If a step fails, the profile keeps the key it had. Select **Sync now** again to continue with the same key. The choices take effect only at a sync, and later changes to the person's or group's access reach the key at the next one.

Grants an Atom Admin gives the key by hand stay. The preview and the result list them under **Access kept in Atom** with the key's agents. If the person is disabled, or the person or group is deleted, the key keeps only what everyone may read and those grants, and the page says so. If an Atom Admin takes over managing a key, Soulstream leaves both the key and the profile as they are and reports it.

To go back, turn off **Own Atom key** and sync. The profile gets the shared entry and the shared key's access again, then its own key is turned off in Atom. Deleting a profile turns its key off at the next sync.

Each own key has its own entry under **Settings → MCP → Servers**, with the transport name `atom` and the shared entry's URL and per-node settings. Keep these points in mind:

- **Allow in sandboxed sessions** is off on every new entry. The shared entry never works in sandboxed sessions, so turn the switch on yourself if the profile's sandboxed agents should use Atom. They lose Atom again when the profile goes back to the shared key. They also lose it, until you turn the switch on again, when a lost key is replaced or a copy of the profile gets its own key. The preview names those agents and asks you to confirm. The [conditions for sandboxed Atom tools](../mcp.md#atom-tools-for-sandboxed-agents) still apply.
- Later edits to the shared entry are not copied. Change the own entry too, for example when the Atom URL changes.
- The entry can't be deleted while its profile's own key is on. Turn the key off and sync first. Without an Atom connection, turn the key off, then put the shared entry in the profile in place of its own one yourself.
- A copy of the profile uses the same entry and key. While a copy uses it, the original profile can't be deleted.

## Personal skill branches

While multi-user features are on, the five-minute Atom key check also provisions missing private skill branches for active people. Loading a skill with your display name or email prefix can provision a missing branch immediately. An Atom Admin must change the role or access for a read-only account or an Admin restricted to branches before provisioning can succeed. A viewer who still has access to an existing branch can keep reading it. Each load uses the person's own Atom key and reads the text again. See [Personal skills](agents-and-tools.md#personal-skills).
