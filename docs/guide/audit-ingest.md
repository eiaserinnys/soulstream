# Copy Haniel history into Soulstream

Haniel keeps its own history and can copy it to the orchestrator at
`POST /api/audit/ingest`. An Admin registers a web client in
[OIDC web clients](oidc-web-clients.md) and enables **Allow audit ingest** beside
the Admin directory setting. Send the registered client ID and secret over
HTTPS using HTTP Basic authentication. Missing or invalid credentials, disabled
clients, and clients without the permission receive HTTP 401.

Send JSON with an `entries` array containing 1 to 500 records. Each record has:

- `entry_id`, a string of 1 to 128 characters.
- `occurred_at`, an ISO 8601 timestamp with a UTC offset or `Z`.
- `entry_type`, one of `change`, `sign_in`, or `refused`.
- `action`, a string of up to 128 characters. Soulstream adds `haniel.` if absent.
- `result`, one of `allowed`, `refused`, or `failed`.
- `actor`, an object with string `kind` and `name` and an optional string `user_id`.
- `target`, the item ID as a string of up to 512 characters.
- Optional `node_id` and `detail`, both strings. Detail can have up to 512 characters.
- Optional `reported_by`, an object with optional string fields `agent`, `session`, and `person`.

The audit channel is `haniel`. The item kind is `haniel_node` when `node_id` is
present and `haniel` otherwise. The actor name becomes the actor label, and the
actor user ID is linked only when it identifies an existing Soulstream user.
Soulstream preserves `reported_by` as supplied metadata.

A successful request returns HTTP 200 with `accepted`, `duplicates`, and
`rejected`. A duplicate has the same client ID, entry ID, and occurrence
timestamp. Each rejection has `entry_id` and `reason`. The ID is null if
the submitted entry has no valid ID. Invalid entries and entries outside
the retention window are final rejections. On HTTP 200 the sender can mark
the entire batch handled, including duplicates and rejected entries.
Retry delivery after temporary failures using the original IDs and timestamps.
A malformed JSON body or invalid batch envelope receives HTTP 400.

Atom can use the same OIDC client permission and batch contract when its
sender is added. The current route stores entries under the Haniel channel.
