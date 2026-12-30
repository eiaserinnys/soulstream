# Concepts

Soulstream organizes ongoing agent work around folders, cards, sessions, and nodes. The web dashboard (`unified-dashboard`) and mobile client (`soul-app`) present the same core entities backed by the central `orch-server-ts` control plane.

## Feature overview

- **Long-lived agent sessions** with live streaming output, follow-up messages, mid-turn intervention, file attachments, and resumable history.
- **Structured work cards** inside hierarchical folders, tracking the request, check items with evidence, a one-line status (`now`), user questions, and review completion.
- **Persistent assistant sessions** with card status change notices, active task lists, session monitoring, and weekly quota headroom.
- **Three execution backends** configured through node-local agent profiles and model presets: Claude, Codex, and Antigravity.
- **Multi-node routing** where the TypeScript orchestrator (`orch-server-ts`) dispatches authenticated WebSocket commands to TypeScript workers (`soul-server-ts`).
- **Built-in MCP tools** for service reflection, session search, git worktrees, on-demand skill loading (`load_skill`), recurring jobs, and card or folder management. See [Agents and tools](agents-and-tools.md).
- **Release-safe operations** with [Haniel](https://github.com/eiaserinnys/haniel) manifests that keep PostgreSQL migration authority on the central orchestrator while remote workers stay database-free. See [Deployment](deployment.md).

## Folders

Folders are hierarchical containers that group related work by project, domain, or team.

- A folder holds cards, sessions, and board items such as markdown documents, pages, and custom views.
- Folder-scoped guidance, knowledge references (`atom_ref`), and page context are injected into sessions created inside the folder unless an agent profile sets `context_scope: minimal`. For a restricted run with one non-Admin participant, project-page Atom links use that person’s current access, and session history records only the node ID and a note for each link.
- In the web dashboard, `FolderWorkspace` renders the folder tree and item counts alongside the active card and session views.

## Knowledge and Members

When an Admin turns on multi-user features, Soulstream creates **Knowledge**, a shared top-level folder for asking and answering questions, and **Members**, a role with use access to that folder alone. Existing installations with the switch on get the folder at sign-in if it is missing. Knowledge inherits top-level grants. An Admin can reorder it, but nobody can rename, move, archive or delete it.

Nobody receives Members automatically. An Admin can assign it to people or groups in Roles, or opt in on an invitation in Settings > Users or through the API with `members: true`. The default is off. Admins can rename the role and edit its permissions. Add a model account separately if members should run agents. Turning multi-user features off keeps the folder, role and assignments.

Start with a few broad knowledge areas in Atom. Give each subject people look up its own top-level branch, named for the subject rather than a person or team. Limit a branch to a group only when its content requires it. Keep agent instructions and Personal skills outside these areas.

## Cards

A card is the canonical unit of work inside a folder. Both human users and delegating agent sessions create and update cards.

Each card tracks:

- **Request**: the user's original ask, quoted in one or two sentences.
- **Brief**: a handoff summary for the next session that picks up the card (decisions made, where the material is, what is done and what remains).
- **Check items**: discrete verification steps or deliverables. As an agent completes work, it reports each check item's status, result summary, and verification evidence (`report_card_item`).
- **Current status (`now`)**: a one-line status banner (`update_card_now`) showing what the assigned session is doing right now.
- **Questions**: a short question with one to three choices (`ask_card_question`) that waits for the user's decision without losing card context.
- **Notes and comments**: execution notes (`add_card_note`) for intermediate findings and user-facing comments (`add_card_comment`).
- **Status and review**: cards move through active work (`start_card_work`), review (`request_card_review`), and completion (`set_card_status`). In the dashboard and mobile app, reviewing a card shows all check items and evidence, with support for completing the card and an undo countdown gauge if a card is closed by mistake.
- **Linked sessions**: every card tracks its assignee session (`assignee`) and any delegated member sessions (`member`) attached to the work.

### Card statuses

A card is always in one of nine statuses:

| Status | Meaning |
| --- | --- |
| `todo` | Draft (shown as "할 일"). Nothing has started. |
| `queued` | Waiting in the queue; the system runs it when its turn comes. |
| `running` | An assignee session is working on it. |
| `blocked` | Work stopped because of a usage limit, an open question, or a missing report. |
| `awaiting_verification` | The assignee is waiting for something outside the session and wakes at `wake_at` or when all prerequisites are met if the wait opts in with `verification_condition: {"kind":"dependencies"}`. |
| `review` | The work is done and waits for the user to check it. |
| `on_hold` | Set aside; neither finished nor cancelled. |
| `done` | Completed. |
| `cancelled` | Closed without completing. |

### Changing a card safely (`expected_version`)

Every card has a `version` that goes up each time the card changes. Tools that change the card status or assignee (`set_card_status`, `start_card_work`, `transfer_card_assignee`) require `expected_version`: pass the `card.version` you just read with `get_card`. If another session changed the card first, the call is rejected with a message that the card's version changed. Read the card again with `get_card` and call once more with the new `card.version`. `idempotency_key` is any string you choose; reuse the same value when you resend the same request so it is applied only once.

The full decision rules behind these statuses are in [card-state.md](../cards/card-state.md). That file is generated and meant for verification, so start here.

## Sessions and live intervention

A session is a durable agent execution stream bound to a specific node, agent profile, and model preset.

- **Real-time streaming**: clients subscribe to `/api/sessions/:id/events` over Server-Sent Events (SSE) to watch assistant output, tool calls, and turn boundaries live.
- **Live intervention**: users and parent sessions do not have to wait for a turn to finish. They can send follow-up messages or intervene mid-turn (`send_message_to_session` or the chat input) to steer the running agent.
- **Durable history**: every turn, tool invocation, and attachment is recorded in PostgreSQL through the orchestrator, allowing sessions to be resumed, searched, or inspected after completion.

## Persistent assistant session

The persistent assistant session (PAS) provides a dedicated, always-available coordinator view at `/persistent` and `/persistent/:sessionId` on the web dashboard and in `PersistentSessionScreen` on `soul-app`. When you visit `/` in a new browser, the web dashboard opens this view by default. The dashboard saves this choice per user in that browser, and you can change it in **Settings > Appearance** (`설정 > 화면과 읽기`).

Key surfaces inside the persistent assistant view include:

- **Card status notice and card desk**: on the web, `PersistentCardNotice` shows the latest card status change next to the assistant, and selecting it opens the card workspace beside the chat. The report board (지금의 보고) is context for the persistent assistant and the app has no sheet for it. A card entry on that board cannot be dismissed; it comes down when the card status changes.
- **Task list and session controls**: `PersistentSessionTaskList` and task configuration controls track ongoing background work and session settings.
- **Session monitoring**: `PersistentSessionMonitoring` displays the turn timeline and per-turn token usage.
- **Weekly usage widget**: `PersistentSessionWeeklyUsage` displays remaining weekly provider quota percentages and reset countdowns for the session's node.

<p>
  <img src="../screenshots/persistent-session.png" alt="Persistent assistant session with the report board and chat" width="74.5%">
  <img src="../screenshots/mobile.png" alt="The same persistent session on a phone-sized screen" width="21.5%">
</p>

The screenshots use demo data served by a Playwright fixture.

## Agents and model presets

Soulstream separates **who the agent is** from **which model runs the turn**:

- **Agent profiles (central settings)**: define the agent's `id`, display `name`, execution `backend`, `workspace_dir`, portrait, tool restrictions (`allowed_tools`, `disallowed_tools`), `context_scope`, and optional default preset.
- **Summary agent**. A profile that accepts a one-shot request and returns a server-validated fixed form. Its session runs with read-only tools in a restricted sandbox, and its raw output is available to the profile owner and Admins.
- **Model presets**: the central model catalog defines the selectable presets, and nodes cache it in their data directories. Each preset specifies its `backend`, underlying `model` string, `supported_efforts`, `default_effort`, and optional preset-specific environment variables.

When starting a session or dispatching a card, the caller chooses an agent profile and can keep the profile's default preset or override the model preset and reasoning effort for that session. See [Configuration](configuration.md) and [Agents and tools](agents-and-tools.md) for schema details.

## Nodes

A node is a host running the `soul-server-ts` execution worker.

- Each node connects upstream to `orch-server-ts` over `/ws/node` and advertises its `SOULSTREAM_NODE_ID`, configured agent profiles, capabilities, and `supported_backends`.
- Workers do not connect directly to PostgreSQL. They execute agent turns locally in the configured workspace or git worktree and stream events back to the orchestrator through a durable local outbox (`EVENT_OUTBOX_DIR`).
- When a session is created, the orchestrator's node selector routes the command either to an explicitly requested `node_id` or to a connected node that supports the requested agent profile and backend.
