# Bot Client API

This guide covers the authenticated HTTP and Server-Sent Events (SSE) routes
that a bot uses to create, observe, and continue Soulstream sessions.

These routes are served by the TypeScript orchestrator. Execution workers
register with the orchestrator and may expose worker-local operational or MCP
surfaces, but they do not host this public bot session API. Bot clients call the
orchestrator rather than a worker.

The implementation contracts are:

- [`orch-server-ts/src/execute/execute_proxy_routes.ts`](../orch-server-ts/src/execute/execute_proxy_routes.ts)
- [`orch-server-ts/src/execute/execute_proxy_payloads.ts`](../orch-server-ts/src/execute/execute_proxy_payloads.ts)
- [`orch-server-ts/src/llm/ephemeral_llm_routes.ts`](../orch-server-ts/src/llm/ephemeral_llm_routes.ts)
- [`orch-server-ts/src/llm/codex_ephemeral_executor.ts`](../orch-server-ts/src/llm/codex_ephemeral_executor.ts)
- [`orch-server-ts/src/session/session_history_routes.ts`](../orch-server-ts/src/session/session_history_routes.ts)
- [`orch-server-ts/src/session/session_action_command_routes.ts`](../orch-server-ts/src/session/session_action_command_routes.ts)
- [`orch-server-ts/src/session/session_command_routes.ts`](../orch-server-ts/src/session/session_command_routes.ts)
- [`packages/wire-schema/generated/typescript/index.ts`](../packages/wire-schema/generated/typescript/index.ts)

## Base URL

The orchestrator defaults to port `5200`:

```text
http://127.0.0.1:5200
```

Use the deployed orchestrator's HTTPS URL outside local development. Every API
path in this document begins with `/api`.

## Authentication

Production bot requests must send a bearer credential accepted by the
orchestrator:

```http
Authorization: Bearer <service-token>
```

Missing credentials normally return `401 Unauthorized`; rejected credentials
return `403 Forbidden`. Keep tokens in the bot's secret store, not in source or
configuration examples committed to the repository.

### Native desktop clients

External native clients use the orchestrator's OAuth
authorization-code flow with PKCE. Discover the issuer at
`GET /.well-known/oauth-authorization-server` and its protected resource at
`GET /.well-known/oauth-protected-resource`. Register the client with
`POST /api/oauth/register`, using loopback callback URIs and no client secret.
The registered `client_name` is shown on the person's consent screen.

Request `conversations`, `cards:read`, `folders:read`, and/or `usage:read` at
`GET /api/oauth/authorize` in the user's browser. Soulstream uses the browser's
dashboard session if the user is already signed in. Otherwise, Soulstream opens
the dashboard sign-in page, where the user can choose an enabled OpenID Connect
(OIDC) provider or use the dashboard password if password sign-in is enabled.
An OIDC sign-in must resolve to a Soulstream account with access. After sign-in,
the browser resumes the OAuth request and shows the client name and requested
permissions for the signed-in account.

Allowing returns the authorization code to the loopback callback. Cancelling
returns the standard `access_denied` error. Exchange the code at `POST /api/oauth/token`
with the original redirect URI and PKCE verifier. The response contains an
opaque bearer access token and a rotating refresh token. Access tokens last one
hour, refresh tokens rotate with a 30-day idle lifetime, and the grant lasts 365
days.

OAuth bearer access is limited to read routes: `cards:read` allows `GET
/api/cards` and its read subroutes plus the `GET /api/sessions/stream` change
notifications; `folders:read` allows `GET /api/folders` and its read subroutes;
`usage:read` allows `GET /api/usage/summary`, `GET /api/usage/stream`,
`GET /api/session-statistics`, and `GET /api/session-statistics/days/:date`.
The card, folder, session stream, and session statistics routes apply the
signed-in account's existing folder ACL. `GET /api/sessions/stream` sends
`stream_meta`, `session_list`, `replay_gap`, `session_created`,
`session_updated`, `session_deleted`, `catalog_updated`, `folder_updated`,
`custom_view_updated`, `card_updated`, `page_updated`, and
`orchestrator_shutdown`; its optional `types` query limits the stream to the
named event types, and control frames (`stream_meta`, `replay_gap`,
`orchestrator_shutdown`) always pass. `GET /api/usage/stream` sends
`usage_summary` snapshots and `session_statistics_updated` refetch hints.
`conversations` authorizes the conversation provider routes documented below.
OAuth tokens do not authorize the legacy session intervention or MCP routes.

## Typical bot flow

1. Open `POST /api/execute` with a prompt and agent profile.
2. Read the `init` SSE event and retain `agent_session_id`.
3. Relay live response events to the chat thread and retain each numeric SSE
   `id`.
4. If the connection drops, reconnect with
   `GET /api/sessions/{agent_session_id}/events` and `Last-Event-ID`.
5. Send a message to an already observed session with
   `POST /api/sessions/{agent_session_id}/intervene`.
6. Answer an `input_request` with
   `POST /api/sessions/{agent_session_id}/respond`.

## POST /api/execute

Creates a session or resumes an existing one and returns an SSE stream.

### Create a session

`profile` is required for a new session. `agentId` is accepted as its alias.
`prompt` is a string and defaults to an empty string when omitted.

```json
{
  "prompt": "Summarize the latest support request.",
  "profile": "codex-default"
}
```

Common optional new-session fields are:

| Field | Type | Purpose |
|---|---|---|
| `node_id` | string | Request a particular connected worker. |
| `allowed_tools` | string array | Restrict the tools advertised to the agent. |
| `disallowed_tools` | string array | Deny specific tools. |
| `claude_permission_mode` | string | Claude permission mode. |
| `use_mcp` | boolean | Enable the configured MCP profile for the turn. |
| `folder_id` | string | Place the new session in a dashboard folder. |
| `system_prompt` | string | Add a session system prompt. |
| `model` | string | Explicit model override accepted by the execution proxy. |
| `model_preset` | string | Select the new session's model, backend, and environment preset. |
| `reasoningEffort` | string | Codex reasoning effort: `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, or `persistent`. |
| `caller_info` | object | Structured caller metadata. The proxy derives basic metadata when omitted. |
| `context_items` | object array | Additional structured context items. |

If neither `profile` nor `agentId` is supplied, the orchestrator returns `422`
with `AGENT_PROFILE_REQUIRED`.

When `model` and `model_preset` are both present, the explicit preset selects
the model, backend, and environment; the worker ignores the literal `model`.
A literal `model` by itself suppresses the profile's default preset.

### Resume through the execute stream

Set `agent_session_id` to route the prompt to an existing session while opening
a new SSE response stream:

```json
{
  "agent_session_id": "2de59061-6c36-4b48-9446-cccd7cf86ec4",
  "prompt": "Continue with the next step.",
  "attachment_paths": ["uploads/context.txt"]
}
```

Resume requests also accept `caller_info`, `context_items`, and the camelCase
alias `attachmentPaths`. New-session profile fields are not required when
`agent_session_id` is present. `model_preset` is not reapplied to an existing
session.

### SSE response

The response has `Content-Type: text/event-stream`. The first event identifies
the session and selected worker:

```text
event: init
data: {"type":"init","agent_session_id":"2de59061-6c36-4b48-9446-cccd7cf86ec4","node_id":"worker-a"}

event: text_delta
id: 42
data: {"type":"text_delta","text":"Working"}

event: complete
id: 43
data: {"type":"complete","result":"Done"}
```

The execute stream sends a comment keepalive about every 30 seconds while no
event is available. It closes after a `complete` or `error` event.

### Minimal curl request

```bash
curl --no-buffer \
  --request POST \
  --header "Authorization: Bearer $SOULSTREAM_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{"prompt":"Hello","profile":"codex-default"}' \
  "$SOULSTREAM_URL/api/execute"
```

## POST /api/llm/ephemeral

Runs one ephemeral model request without creating a durable Soulstream session.
The orchestrator uses a temporary working directory for the CLI call and removes
it when execution finishes. Send a service bearer token in `Authorization`.

```json
{
  "backend": "codex",
  "prompt": "Translate this message.",
  "model": "preset-or-alias",
  "reasoning_effort": "max",
  "output_schema": {
    "type": "object",
    "properties": { "translation": { "type": "string" } },
    "required": ["translation"]
  },
  "timeout_ms": 120000,
  "max_attempts": 1,
  "purpose": "translation"
}
```

`backend` accepts `codex` (the default), `antigravity`, or `claude`. `model` may
be a model preset id or a preset alias; when the preset belongs to the requested
backend, the request runs with that preset's current model name, otherwise
`model` is passed through unchanged.

`reasoning_effort` accepts `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`
for `codex`; `low`, `medium`, or `high` for `antigravity`; and `low`, `medium`,
`high`, `xhigh`, or `max` for `claude`. It defaults to `medium`. `timeout_ms`
defaults to 120000 and cannot exceed 120000. `max_attempts` defaults to 1 and
cannot exceed 3. `output_schema` and `purpose` are optional.

The successful response contains `content`, `model`, `latency_ms`, `attempts`,
and optional `usage`. Invalid requests return `422`; missing or rejected
service credentials return `401`.

## GET /api/sessions/{agent_session_id}/events

Opens the durable per-session SSE stream. It replays stored events newer than
the supplied cursor, then follows live events while the owning worker is
connected.

Send the last processed numeric SSE ID:

```http
Last-Event-ID: 42
```

The `lastEventId` query parameter is also accepted, but the header takes
precedence. Without a positive cursor, the route establishes the current
baseline instead of replaying the full history.

The stream starts with an `init` event whose payload uses `agentSessionId`, then
ends its initial synchronization window with `history_sync`:

```text
event: init
data: {"agentSessionId":"2de59061-6c36-4b48-9446-cccd7cf86ec4"}

event: history_sync
data: {"type":"history_sync","last_event_id":42,"is_live":true}
```

`is_live` tells the client whether the orchestrator attached a live event
subscription. Store the largest event `id` only after processing its payload so
that reconnects do not skip unhandled events.

```bash
curl --no-buffer \
  --header "Authorization: Bearer $SOULSTREAM_TOKEN" \
  --header "Last-Event-ID: 42" \
  "$SOULSTREAM_URL/api/sessions/$SESSION_ID/events"
```

## POST /api/sessions/{agent_session_id}/intervene

Sends a message to an existing session. `text` is required. `user` is optional
and defaults to an empty string.

```json
{
  "text": "Please also compare the mobile behavior.",
  "user": "slack-user-123",
  "caller_info": {
    "source": "slack",
    "display_name": "Example User"
  }
}
```

Optional fields include `attachment_paths` or `attachmentPaths`,
`context_items` or `contextItems`, and `caller_info`. A successful worker ACK is
returned as JSON; the common shape is:

```json
{
  "status": "ok",
  "type": "intervene_ack"
}
```

The orchestrator returns `404` when no owner can be resolved and `503` when the
owner is stale, unavailable, or times out. A worker-level rejection is returned
as `422`.

## POST /api/sessions/{agent_session_id}/respond

Answers a pending `input_request` event.

```json
{
  "request_id": "input-request-7",
  "answers": {
    "Which environment should I inspect?": "Production"
  }
}
```

`requestId` is accepted as an alias for `request_id`. `answers` must be a JSON
object. A successful response returns the worker's `respond_ack`, including the
resolved input request ID.

Relevant failures are:

| Status | Code |
|---|---|
| `404` | `SESSION_NOT_FOUND` |
| `409` | `SESSION_NOT_RUNNING` |
| `422` | `REQUEST_NOT_PENDING` |
| `422` | `INPUT_REQUEST_EXPIRED` |
| `422` | `INPUT_REQUEST_ALREADY_RESPONDED` |
| `422` | `INPUT_RESPONSE_NOT_SUPPORTED` |

## SSE event handling

Each server frame uses the SSE `event` field and a JSON `data` payload. For
worker-originated events, `event` normally matches `data.type`. Numeric `id`
values are durable replay cursors. Lines beginning with `:` are keepalive
comments and can be ignored.

Core bot-facing event types are:

| Type | Client behavior |
|---|---|
| `init` | Capture the session identifier. The execute and history streams use different key casing as shown above. |
| `text_start`, `text_delta`, `text_end` | Render generation-time text. Treat each payload according to the selected backend's emitted fields. |
| `assistant_message` | Durable completed assistant message. |
| `thinking` | Optional reasoning display. |
| `tool_start`, `tool_result` | Render or log tool activity. |
| `input_request` | Present questions and answer through the `respond` route. |
| `input_request_expired`, `input_request_responded` | Clear pending interaction UI. |
| `complete` | The current execute turn completed; the execute stream closes. |
| `error` | The current execute turn failed; the execute stream closes. |
| `session_ended` | Durable session terminal status and termination reason. |
| `history_sync` | The history route reached its stored baseline and reports whether live follow mode is active. |

The event union is open to additional backend and runtime events. Clients should
ignore unknown types after recording their SSE ID rather than failing the
stream. Use the generated wire schema linked at the top of this document as the
complete type inventory.

## Python streaming example

The following example handles the single-line JSON frames emitted by the
orchestrator and records reconnect cursors:

```python
import json

import httpx


async def run_session(base_url: str, token: str, profile: str, prompt: str) -> None:
    headers = {"Authorization": f"Bearer {token}"}
    payload = {"profile": profile, "prompt": prompt}
    event_name = "message"
    last_event_id = None

    async with httpx.AsyncClient(timeout=None) as client:
        async with client.stream(
            "POST",
            f"{base_url}/api/execute",
            headers=headers,
            json=payload,
        ) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line or line.startswith(":"):
                    continue
                if line.startswith("event: "):
                    event_name = line[7:]
                    continue
                if line.startswith("id: "):
                    last_event_id = int(line[4:])
                    continue
                if not line.startswith("data: "):
                    continue

                data = json.loads(line[6:])
                if event_name == "init":
                    print("session", data["agent_session_id"])
                elif event_name == "text_delta":
                    print(data.get("text", ""), end="", flush=True)
                elif event_name in {"complete", "error"}:
                    print()
                    break

    print("last processed event id", last_event_id)
```

In production code, persist the session ID and last processed event ID with the
bot thread mapping before acknowledging delivery to the chat platform.

## Conversation API v1: threads

Authenticated clients use `/api/conversations/v1`. A thread ID is an opaque identifier. Namespace and key are URL query components and must be percent encoded. Folder access is checked for each thread; service-token requests use the service identity, while dashboard users use their authenticated account. OAuth tokens require the `conversations` scope.

When the configured persistent-session defaults appear in the model list, its first entry is the generic `default` model. Its availability and label reflect the first available configured candidate. Supply `default` in a thread's selected model or model order to expand it into the current configured candidate order; the thread stores the resulting model IDs. If none of the configured candidates appear, the generic entry is omitted.

- `GET /models` returns `{models: [{id, label, available, reason?}]}`.
- `GET /threads?namespace=...&cursor=...` returns `{refs, next_cursor?}`; use the returned cursor to continue.
- `GET /threads/adoptable` returns `{candidates: [{id, title, profile?, model?, updated_at}]}`: the persistent sessions the caller can access and could bind to a new external key. A session that already runs under a thread reports that thread id, and a thread appears once (its most recently active execution). Sessions whose thread belongs to another account are omitted. Candidates are ordered by `updated_at`, newest first. Bind one with `PUT /threads/by-key/adoption`.
- `GET /threads/by-key?namespace=...&key=...` returns `{thread}`.
- `PUT /threads/by-key?namespace=...&key=...` accepts `{title, selected_model, model_order, profile, collection, initial_instruction, instructions}` and returns `{thread, created, notices}`. `profile` and `collection` are opaque provider identifiers. Omitting `collection` or sending `null` places the thread in the server default folder; an empty string or a non-string value returns 400 `invalid_request`. An existing thread keeps its folder. The selected model is tried first, followed by `model_order` when unavailable. Once the request is accepted, processing continues after client disconnect. A `504` with `error.code = "pending"` and `thread_id` means the same key should be queried or retried; do not create a new key. This includes cases where the node did not respond in time.
- `PUT /threads/{id}/execution` with `{expected_execution_id, ...}` switches the thread to a new execution using the same fields as `PUT /threads/by-key`; omitting `collection` keeps the current thread folder, and a thread with no folder uses the server default folder.
- `PUT /threads/by-key/adoption?namespace=...&key=...` with `{session_id, first_input_is_initial_instruction?}` binds an existing accessible session for migration. The optional boolean defaults to false. When true, the first human `user_message` event is omitted from the conversation. Retrying the same binding with a different boolean, a conflicting key, or an already bound session returns 409. Newly created threads omit the first human `user_message` when their `initial_instruction` is nonempty; earlier `intervention_sent` events remain visible.
- `GET /threads/{id}` returns `{thread, busy, tool, current_model}`. `PATCH /threads/{id}` accepts `title`, `archived: true`, `model`, `model_order`, `instructions`, and `collection` (moves the thread to that folder); archive disables persistence without deleting history.
- `GET /threads/{id}/items?before=...&limit=...` returns `{items, next_before?, cursor}`. The default and maximum limit are 200; items are ordered by provider event order. Use `next_before` to request an older page, and use `cursor` as `Last-Event-ID` when starting the event stream.
- `GET /threads/{id}/events` returns SSE `snapshot`, `item`, `text`, and `activity` events. A snapshot contains the durable cursor, any items after the supplied cursor, busy/tool state and the current accumulated text. Each `text` replaces the text for its `stream_id`; transient text has no SSE id. Reconnect using the last SSE id.

## Conversation API v1: messages and attachments

- `POST /threads/{id}/messages` accepts `{request_id, text, attachments: [{name, mime, data_base64}], context?}` and returns `{request_id, status, error?}`. `context` is an optional string appended to the agent input after `text`, separated by one blank line; the conversation item shows only `text`. Missing and empty `context` are equivalent. An empty text is allowed when attachments are present. Use standard base64. The limits are 10 attachments, 20 MiB each, 30 MiB total and a 48 MiB JSON body; excess returns 413 `attachment_limit`.
- A request ID identifies one body within a thread, including `context`. A retry of the same body returns the same receipt; a different body returns 409 `conflict`. The service uploads all attachments before submitting the intervention. If an upload fails, no intervention occurs and the receipt is `failed`.
- `GET /threads/{id}/messages/{request_id}` returns `pending`, `accepted` or `failed` and an optional safe error. Once the body is received, work continues after HTTP disconnection. Query the receipt before retrying with the same ID. `accepted` means durable admission, not that the agent has finished its turn.
- `GET /threads/{id}/items/{item_id}/attachments/{attachment_id}` returns bytes, content type and filename. Encode every ID as a URL component. Attachment IDs are opaque and tied to the item; filesystem paths are not exposed. Legacy path-only records are readable as well.

A thread contains `{id, external: {namespace, key}, title, collection, model: {id, label}, created_at, archived}`; `collection` is the folder id the thread is actually in. API errors have `{error: {code, message}}`: `invalid_request`, `login_required`, `forbidden`, `not_found`, `conflict`, `attachment_limit`, `model_unavailable`, `unavailable`, or `pending`.
