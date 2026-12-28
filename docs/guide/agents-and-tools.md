# Agents and tools

Soulstream equips running agent sessions with structured profiles, on-demand skill compilation, and a built-in MCP tool surface for inspecting and operating the cluster.

## Agent profiles and model presets

Each worker loads bound agent profiles and model presets from central settings, cached in the node data directory. Presets in the `china` group are advertised only on nodes whose **Model catalog groups** setting under **Settings → Runtime settings → Node settings** includes `china`.

- **Agent profiles**: the central database is the source for all profile fields. A worker uses only profiles bound to that node with a backend configured.
- **Profile management**: operators can inspect and update the central row from the web dashboard (`AgentProfileEditorTab`) or with the orchestrator MCP tools `get_central_agent_profile`, `update_central_agent_profile`, and `delete_central_agent_profile`. Agents can also reach the same central HTTP API through `call_settings_api` with paths at or under `/api/agent-profiles` (including `/api/agent-profiles/:agent_id` and its `/portrait`).
- **Preset availability**: `list_node_model_presets` combines node configuration, provider usage snapshots, and rate-limit events to report preset status. Presets surface explicit availability reasons such as `env_unresolved` (missing environment variables), `not_authenticated` (missing provider credentials), `limit_rejected` (active provider rate-limit or usage rejection until `resets_at`), `quota_exhausted`, or `usage_warning`. `quota_exhausted` means the included quota is used up: `available` stays `true` because paid credits may still run, but extra charges or failures can occur, so use the preset after `resets_at` or pick another one. The dashboard shows the reason and the reset time next to the preset name without blocking the choice. `weekly_headroom.window_remaining_percent` is the share of the 7-day window's time that is left, not a usage ratio, and `weekly_headroom.blocking_quota` is `{ label, resets_at }` when an applicable non-7-day quota (such as a monthly limit) is exhausted, otherwise `null`.

### Antigravity restricted tool policy

An agent profile with `claude_permission_mode: dontAsk` and an explicit `allowed_tools` array keeps that policy on the `antigravity` backend as well. The engine maps the profile's Claude tool names onto agy definition tools (deny list wins), attaches a `PreToolUse` hook to the main definition that rejects writes outside allowed paths, shell commands outside allowed prefixes, and MCP tools outside `allowed_tools`, and converts the profile workspace's `.claude/agents/*.md` into agy subagent definitions reachable through `invoke_subagent`. The generated bundle lives in the session state directory and is written into `~/.gemini/config/agents` on every turn, including resumed turns, then removed when the turn ends. Profiles without `dontAsk` or without an `allowed_tools` list keep the previous antigravity behavior. These tool fields come from the central agent profile; an unset field supplies no profile-specific restriction.

### Codex shell rules

On Codex the profile's `Bash` entries are enforced with a Codex `PreToolUse` hook, including when a model preset makes a non-Codex profile run on Codex. Per-request tool overrides are not read.

- `disallowed_tools`: a bare `Bash` blocks every shell command. `Bash(x)` blocks the exact command, and `Bash(x:*)` also blocks `x` followed by arguments. Each part of a compound or multi-line command is checked after dropping heredoc bodies and leading `sudo`, `env`, `VAR=value`, `command`, `exec`, `nohup`, `time` and `!`, and the quoted text of `bash -c`, `sh -c` and `zsh -c` is checked again. Text inside quotes is split as well, so a quoted command can be blocked.
- `always_load_tools`: `mcp__<server>__<tool>` entries for Soulstream MCP tools that the server marks `_meta["anthropic/alwaysLoad"]: true` in `tools/list`, so Claude Code loads them at session start without a `ToolSearch` round trip. A tool also listed in `disallowed_tools` stays hidden. Central profile only (`null` or omitted means none).
- `allowed_tools`: read only with `claude_permission_mode: dontAsk`, with the same matching as the Antigravity gate. Without any `Bash` entry every shell command is blocked.
- Other tools (`Read`, `Edit`, ...) are not restricted by this hook.

Known gaps: Codex lets the command run when the hook times out (10 seconds) or fails to start; input written to an already running process (`write_stdin`) has no hook; commands run through `eval`, a script file or stdin, a variable, a shell keyword such as `then` or `do`, or an option value such as `sudo -u user` are not detected. A Windows install that launches `codex.cmd` through the command shell cannot pass the hook arguments, so a session with shell rules fails to start there.

## Skill catalog and `load_skill` link blocks

Agents receive a compact skill catalog at startup and load full procedural instructions on demand via `load_skill(name, intent, pins)`.

When `load_skill` is called, the orchestrator's link-block compiler resolves embedded directives inside the skill document before returning `compiled_markdown`:

- `call`: marks a nested skill invocation point.
- `include`: inlines the body of a referenced document or card.
- `pick`: selects and expands the most relevant domain catalog entries for the caller's `intent` (using `match_skill_catalogs` or explicit `pins`).

Agents can also search the broader skill catalog with `search_skills` and match domain catalogs directly with `match_skill_catalogs`.

After running `skill_lint.py --json-out <file>`, an agent uploads the report with `put_skill_lint_report(report_file)`; the worker reads the file (inside the session workspace, up to 900KB) and the orchestrator keeps only the latest report in `system_settings` for the dashboard's skills and catalogs tab.

## MCP tool groups

Running agent sessions connect to the worker's stateless loopback MCP listener at `http://127.0.0.1:MCP_INTERNAL_PORT/mcp/internal`. See [`docs/mcp.md`](../mcp.md) for the tool list source and response schemas.

Major MCP tool groups include:

- **Service reflection (`cogito`)**: `reflect_service(service, level)` (levels `0` to `3` for capabilities, config state, source pointers, and runtime health), `reflect_brief()` for a single-node summary, and `reflect_cluster_brief()` for an orchestrator-backed view across all connected nodes.
- **Session history and search**: `list_sessions`, `search_sessions` (hybrid lexical, bigram BM25, RRF, and optional Jev reranking), `search_session_history` (event-level BM25 search), `list_session_events`, `get_session_event`, `get_session_summary`, `get_session_story`, `get_session_highlight`, and `get_session_turn_summaries`.
- **Session lifecycle and delegation**: `create_agent_session`, `create_remote_agent_session`, `send_message_to_session`, `get_session_name`, `set_session_name`, and `delete_session`.
  `list_persistent_sessions` returns persistent agent sessions (PAS) with display name, agent, node, status, last activity time, and the full session id to pass to `send_message_to_session`; use it instead of `list_sessions` or `search_sessions` when a request names a PAS.
  `send_message_to_session` returns the message's `delivery_id`; `get_delivery(delivery_id)` reads its delivery status (`pending`, `queued`, `consumed`, `failed`, `superseded`, `closed`) with the raw ledger state, reason and times, and `list_deliveries` lists one session's deliveries by `target_session_id` or `source_session_id` (HTTP: `GET /api/deliveries/{delivery_id}`, `GET /api/sessions/{session_id}/deliveries?status=`).
  When a coordinator is configured, it receives card creation notices.
  Use `send_message_to_coordinator(text, card_id?)` to send a durable request. The coordinator can recover open requests with `list_deliveries(open_requests=true)` and close them with `close_request(delivery_id)`.
  As an admin, read `GET /api/settings/coordinator`, then use `PUT /api/settings/coordinator` with `session_id` and the returned version as `expectedVersion`. The session must have persistent mode enabled. Send `session_id: null` to clear it.
- **Folder and card orchestration**: `list_folders`, `list_child_folders`, `browse_folder`, `create_folder`, `rename_folder`, `delete_folder`, `create_card`, `run_card`, `dispatch_work`, `get_card`, `list_cards`, `search_cards`, `update_card_brief`, `set_card_items`, `add_card_item`, `report_card_item`, `update_card_now`, `start_card_work`, `request_card_review`, `set_card_status`, `ask_card_question`, `withdraw_card_question`, `add_card_note`, `list_card_notes`, `add_card_comment`, and `transfer_card_assignee`.

  `dispatch_work` creates work with `title`, sends follow-up instructions to an existing assignee with `card_id`, or replaces that assignee with a new session using `card_id` and `replace_assignee=true`. Replacement inherits omitted node, agent and model settings from the previous session. `attachments` takes the same node file paths as `create_card`: they are stored on the card, a follow-up delivers them to the assignee, and the work is not accepted when a file cannot be read. A session created with `create_agent_session` and a `card_id` receives the card's attachments in its first turn. Its receipt confirms acceptance; inspect the card for execution progress.

  Three internal-only maintenance tools edit cards before their first start. `update_unstarted_card` changes title, request, brief, agent, model preset, node or prerequisite cards (`depends_on`, replaced as a whole; an empty array clears them) of a card that is not archived, has no human or session assignee, is in `todo`/`queued`/`on_hold`, and has no pending execution result; status and queue position stay unchanged. `merge_cards` folds 1 to 9 such source cards into an unstarted target in one transaction, appending request sections, user comments, handoff text, attachments, notes and checklist items while cancelling the sources; if any card is ineligible, nothing changes. `bulk_set_card_status` moves 1 to 20 cards to `todo`/`queued`/`on_hold`/`cancelled` per card and reports one result per card; a connected assignee may only be held or cancelled while its card and session are idle, and the connection and worktree stay. The assigned session of a started card replaces its own prerequisites with the internal-only `set_card_depends_on` (an empty array clears them); when the last prerequisite finishes, the server sends it a `[선행 카드 완료]` message. A verification wait registered with `verification_condition: {"kind":"dependencies"}` resumes the same assignee through the verification wake instead, including when all prerequisites are already met at registration. All three are absent from external ingress, and follow-up instructions to a started or running card still go through `dispatch_work`. `create_card` also takes `depends_on` (up to 10 prerequisite cards by `#N` or UUID) for a queued card, which the queue does not start until its prerequisites are done; `run_card` starts a card without checking them.
- **Chat UI publication**: `publish_chat_ui(publication_key, document)` assembles an answer in chat from display parts (stats, tables, lists, bars, lines, steps, comparisons, flows, images, small html reports), binds current card, session and node values with `live`, can add interactive fields and controls, and publishes the validated UI payload alongside readable fallback markdown.

- **Tool sequences**: `run_tool_sequence` sends up to 10 steps in one call: card writes (`report_card_item`, `add_card_note`, `update_card_brief`, `request_card_review`, `update_card_now`, `set_card_status`), dispatch (`create_worktree`, `create_agent_session`, `send_message_to_session`) and the scripts `seal_spec` and `haniel_approve`. Later steps read earlier results with `{{steps.<id>.<path>}}`. Card steps are chained on the `card_version` you pass, and the run stops at the first step that fails or whose effect is unknown; `retry_steps` is returned only for a confirmed failure. Restricted sessions cannot use it. Allowing this tool amounts to allowing every tool in its step list, because client allow lists are not checked per step.
  The `haniel_approve` wrapper receives optional attribution in `HANIEL_REPORTED_BY`, a JSON object with `agent`, `session`, and `person` string fields of up to 256 characters each. Soulstream derives the values from the verified Admin session and omits unavailable fields. Wrappers that support attribution include the object as `reported_by` in the Haniel request. The wrapper's command-line arguments stay the same.

## Worktrees

When **Enable worktree MCP** is on and **Worktree projects root** is configured for a node under **Settings → Runtime settings → Node settings**, agents can isolate repository edits in dedicated git worktrees rather than mutating shared base checkouts:

- `list_worktrees`: list active worktrees tracked by the control plane. Removed records are excluded by default and the result is paged 20 at a time with `nextCursor` and a post-filter `total`; pass `repo_id` for one repository, `worktree_id` for one entry (removed records included), `include_removed=true` to include removed records, and `limit` (1–50) with `cursor` for other page sizes.
- `create_worktree`: create a branch and checkout under `.projects/{repo}--{branch-slug}` and bind worktree ownership to the session.
- `remove_worktree`: remove a worktree checkout after changes are merged.
- `delete_worktree_branch`: clean up the local branch after worktree removal.

The control plane tracks active worktree leases so two concurrent sessions cannot occupy the same worktree simultaneously.

## Pages and documents

Soulstream provides two document surfaces inside folders:

- **Collaborative pages**: backed by Y.Doc snapshots in PostgreSQL (`packages/page-model`) and projected to structured blocks. Agents read and update pages with `get_page`, `find_page`, `get_page_markdown`, `get_backlinks`, `create_page`, `upsert_page_markdown`, `batch_page_operations`.
- **Folder markdown documents**: lightweight board documents managed via `create_markdown_document`, `get_markdown_document`, `update_markdown_document`, `move_markdown_documents`, and `delete_markdown_document`.

## Recurring jobs

Trusted sessions with a verified owner email, as well as the web dashboard (`RecurringJobsTab`) and the mobile app's settings workspace, can manage scheduled agent executions:

- Tools: `list_recurring_jobs`, `get_recurring_job`, `preview_recurring_schedule`, `create_recurring_job`, `update_recurring_job`, `run_recurring_job`, `archive_recurring_job`, and `list_recurring_job_runs`.
- Supports recurring cron expressions (`schedule_expressions` with timezone), one-time scheduled runs (`run_at` in ISO 8601 format with offset), and node-connected event runs (`event_trigger` with `type: "node_connected"`, optional `node_id`, `settle_seconds`, `cooldown_seconds`, `repeat`).
- Updates use compare-and-swap (`expected_version`) validation.

## Custom views

Agents can create sandboxed HTML widgets on folder boards using `create_custom_view`, `patch_custom_view`, `get_custom_view`, and `list_custom_views`.

- Custom views run inside an `allow-scripts` sandbox without `allow-same-origin`.
- External pages published to origins configured in Settings > Installation can be embedded via `<iframe>`, and live session or task fields can be bound declaratively using `<soul-bind>`.

## External LLM ingress

`orch-server-ts` hosts authenticated routes for bots and external LLM connectors:

- **Bot and ephemeral LLM API**: REST and SSE endpoints for creating, observing, and continuing sessions, plus `list_external_llm_recipients` and `send_to_external_llm`. See [`docs/bot-client-api.md`](../bot-client-api.md).
- **Credential-bound external MCP ingress**: when **Enabled** is turned on under **Settings → Runtime settings → External MCP access**, external connectors connect to the orchestrator's dedicated MCP ingress route, which owns tool filtering, event subscriptions, and outbound webhook delivery.

## Attachments

Users and agents can exchange files within sessions (`register_attachment`, `attach_session_output`, `resolve_attachment`). Both `unified-dashboard` (`SessionAttachmentFields`) and `soul-app` (`MessageAttachments`, `AttachmentViewerModal`) support inline and modal previews for images, Markdown, HTML, video, and audio attachments.

## Session statistics and usage

Soulstream tracks two distinct usage layers:

- **Session token and cost statistics**: `list_turn_usage` and `summarize_turn_usage` (and the dashboard's `UsageStatsTab` via `/api/usage/...` statistics routes) aggregate per-turn input tokens, cached tokens, output tokens, and list-price cost estimates across sessions, agents, and models.
- **Provider quota headroom**: `orch-server-ts` polls connected nodes (`provider_usage_get`) at the interval in **Poll interval (seconds)** under **Settings → Runtime settings → Usage summary** and serves `GET /api/usage/summary` to display Claude, Codex, Antigravity, and OpenCode Go weekly quota percentages and reset times in the settings view, persistent assistant session, and iOS widget.

## Connect Claude Code or Codex to Soulstream

Copy the full external MCP URL from your Soulstream administrator. Use the
configured external path on the Soulstream HTTPS address.

**Claude Code** — add the server and sign in using the CLI or the
`/mcp` menu in Claude Code.

```sh
claude mcp add --transport http soulstream https://soulstream.example/external/mcp
claude mcp login soulstream
```

**Codex** — add the server and follow the sign-in prompt. If Codex does
not prompt automatically, run `codex mcp login soulstream`. See the
[Codex MCP guide](https://developers.openai.com/codex/mcp).

```sh
codex mcp add soulstream --url https://soulstream.example/external/mcp
```

In the browser, sign in to Soulstream and approve MCP access. Then ask the
client to list your Soulstream folders. Soulstream checks your current folder
permissions for each tool call. Recurring jobs require a registered external
agent and its personal key.

Atom is a separate MCP server. Configure Atom with its own key or sign in to
Atom through its own authorization flow.

## Connect Claude.ai or ChatGPT to Soulstream

The full Soulstream MCP URL and its OAuth endpoints must be reachable from the
internet over HTTPS. For example, the MCP URL might be
`https://soulstream.example/external/mcp`.

**Claude.ai**

1. In Claude's connector settings, add a custom connector with the Soulstream
   MCP URL. Choose OAuth and **Your own OAuth client**.
2. In Soulstream, have an Admin open **Settings → Login → Manage clients →
   Add client**. Name the client as it should appear on the consent screen.
   Enter `https://claude.ai/api/mcp/auth_callback` and
   `https://claude.com/api/mcp/auth_callback` as separate redirect URIs.
3. Leave **First-party client** off, turn on **May use Soulstream's MCP**, and
   save. Copy the client ID and secret shown after saving.
4. Paste both values into Claude. Connect, sign in to Soulstream, and approve
   MCP access. See [Claude's custom connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
   and [callback documentation](https://claude.com/docs/connectors/building/authentication.md#callback-urls).

**ChatGPT**

1. In ChatGPT Plugins, add a custom MCP server with the Soulstream MCP URL.
   Choose OAuth with a provided client ID and secret. Copy the exact OAuth
   redirect URI shown for the connection.
2. In Soulstream, have an Admin open **Settings → Login → Manage clients →
   Add client**. Name the client for the consent screen and enter the redirect
   URI copied from ChatGPT.
3. Leave **First-party client** off, turn on **May use Soulstream's MCP**, and
   save. Copy the client ID and secret shown after saving.
4. Paste both values into ChatGPT and finish creating the plugin. Install it,
   sign in to Soulstream, and approve MCP access. See [OpenAI's custom MCP
   server setup](https://developers.openai.com/api/docs/guides/custom-mcp-server)
   and [OAuth setup](https://developers.openai.com/plugins/build/auth).

Soulstream checks the signed-in person's permissions on every tool call.
Turning off **May use Soulstream's MCP**, disabling the client, or deleting it
stops MCP tokens on the next call. Turning off only the MCP setting keeps
ordinary sign-in available for that client.

## Connected apps

Open **Settings → Connected apps** to see the apps you signed in to for Soulstream MCP access. Each entry shows the name supplied by the app, the connection date and the date the sign-in expires. If you signed in to the same app on two computers, each sign-in has its own entry.

Select **Disconnect** next to a sign-in and confirm to end access for that connection. The app will need to sign in again to use Soulstream MCP. Your other connections and your dashboard session stay active.

## Agent teams

A signed-in person can create a personal team. An Admin can also create a shared team, which has no owner. The creator of a personal team and all Admins can manage it. For everyone else the highest grant from a direct or group role applies. **View** shows the members, **use** adds starting the team, **edit** adds changing it, and **manage** adds deletion. Admins grant access through roles. A team grants no access to folders, profiles or model accounts.

If your team list is empty and you can use both `card-lead` and `builder`, **Start from an example** fills in an implementation team with `card-lead` as lead, `builder`, and whichever of `researcher` and `delivery` are available. No team is created until you save. Before starting the team, choose a model for the lead unless its agent settings already specify one.

Use `GET /api/agent-teams` to list visible teams and `POST` to create one with a name, optional description, optional `shared` flag and ordered `members`. Each of up to 30 places has an agent ID, an optional role card node ID and model preset, and a lead mark. Use `GET /api/agent-teams/:id` to read one. Send the revision and the complete list with `PUT` to save, preserving the IDs of retained places. After a 409, reload before editing again. Ownership stays fixed. Use `DELETE` to remove the team. Deleting a user who owns or created a team returns 409 `USER_IN_USE` while that team exists.

Adding an agent or moving one into a different place requires use access to that agent. Choosing a new preset requires permission to use it on the selected node. Editors can keep unchanged places even when they lack those permissions.

Deleting a profile leaves its place visible with `agentId: null`. The lead mark, role card and preset remain. An editor can fill the place, move an existing agent there by dropping its old place, or promote another member and clear or remove the old lead. Save both changes together. A team can be saved without a lead. Every empty place must be filled or removed before starting.

Post a `folderId` and optional `nodeId` to `/api/agent-teams/:id/check`. The server checks all members on the chosen node or the default execution node, using each place’s preset or the profile default. The same team’s `/start` endpoint also takes `title`, `request` and `idempotencyKey`. It checks again and returns all applicable problems together with HTTP 409 before creating a card. Quota limits are excluded from access checks. Ordinary Run rules still apply. If Run fails, the response includes the saved card and the reason. Retry with the same key to avoid a second card.

The lead receives a snapshot of team membership, presets and role cards in the card brief. Later edits leave that snapshot intact. Each later action still requires its own permissions.

Admin role responses include `teamEntries`. To change them, send the role ID and name, an empty `entries` array, `replaceTeamEntries: true` and the complete list of grants in `teamEntries`. Each grant has `agentTeamId`, `effect: "allow"` and one `level`. This updates only team grants. Ordinary role saves preserve them.

## Personal skills

With multi-user features enabled, write a skill in Atom by creating a card directly inside your personal skills branch. Give it a unique title such as `weekly-notes` and write the instructions in the card text. Empty cards, shortcuts and deeper descendants are excluded. To use the shared catalog format, write YAML with a `description` and a `body_node_id` pointing to the instructions. Your Atom account must be able to read that node.

In your home or a private folder, call `load_skill` with `weekly-notes`, `Your Name/weekly-notes` or `you@example.org/weekly-notes`. Shared skills and catalogs take precedence. Personal link blocks can include shared and personal documents. Shared skills cannot include personal ones. Search compares titles locally and returns full names in `personal_matches`. Runs with outside input, multiple people or another non-Admin folder reader cannot load personal skills.

To propose a skill for everyone, use **Ask to move** in Atom and choose the shared destination. You must have created every card in the request. Someone else approves the move. A shared-format entry can move unchanged if its body is accessible there. A plain card needs a shared catalog entry pointing to it after the move.
