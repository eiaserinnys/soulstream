# @soulstream/soul-server-ts

Soulstream's TypeScript execution worker. It connects to the orchestrator over
the authenticated node WebSocket, runs configured Claude, Codex, and OpenAI
Agents backends, and sends session events back to the orchestrator.

Durable session state and PostgreSQL access are hosted by the orchestrator. The
worker does not open a PostgreSQL connection during normal runtime.

Dot ingress, subscriptions, and outbound delivery are owned by the orchestrator. Worker internal MCP registers the tools, including the outbound dot tools, which always forward to the orchestrator. The worker public listener mounts no MCP route. Connector caller metadata source `external-llm` is preserved.

## Responsibilities

- Register the worker, its agent profiles, and model availability with the
  orchestrator.
- Receive session, intervention, response, interrupt, and approval commands
  over the node WebSocket.
- Run agent backends and manage their worker-local lifecycle.
- Send events and session mutations through the orchestrator-hosted persistence
  boundary.
- Keep a node-local semantic event retry outbox in `EVENT_OUTBOX_DIR`.
- Expose `GET /health` and configured worker-local HTTP surfaces such as MCP,
  Cogito search, task or board mutations, and context preview.

The worker does not expose the public bot HTTP API, own the shared database, or
apply shared cluster migrations. Bot clients call the orchestrator API described
in [`docs/bot-client-api.md`](../docs/bot-client-api.md).

## Configuration

The process loads `.env.soul-server-ts` from its working directory for
bootstrap values. Start from the repository example:

```bash
cp .env.soul-server-ts.example .env.soul-server-ts
```

At startup the worker fetches its remaining settings from the orchestrator's
central runtime settings. Saved values apply after the worker restarts. See
[Configuration](../docs/guide/configuration.md) for the runtime settings and
their defaults.

### Bootstrap environment variables

| Key | Default | Description |
|---|---|---|
| `SOULSTREAM_NODE_ID` | none | Unique worker ID advertised to the orchestrator. |
| `SOULSTREAM_UPSTREAM_URL` | none | Orchestrator node WebSocket URL using `ws://` or `wss://`. |
| `HOST` | `127.0.0.1` | Worker HTTP bind address. |
| `PORT` | `4205` | Worker HTTP port. |
| `ENVIRONMENT` | `development` | Runtime environment. |
| `DATABASE_URL` | none | Used only by build and release tooling; the worker runtime does not connect to PostgreSQL. |
| `AUTH_BEARER_TOKEN` | empty | Authenticates the node connection and protected orchestrator calls. Required in production. |
| `EVENT_OUTBOX_DIR` | none | Node-local durable event retry directory. There is no code fallback. |
| `AGENT_PROFILE_CACHE_PATH` | `.local/cache/agent-profiles.json` | Last-known-good central agent profiles. |
| `MCP_INTERNAL_PORT` | `PORT+1` | Node-local `127.0.0.1` listener for the privileged internal route. Never publish or proxy this port through nginx. |

Installer-created workers also keep `PORTABLE_LOCAL_MCP_AUTHORIZATION` for
local MCP authorization and, on Windows, `CODEX_HOME` and `CLAUDE_CONFIG_DIR`.
Other worker settings, including **Enable MCP**, **MCP path**, **Require MCP
auth**, **Log level**, **Model catalog groups**, **Agents config path**,
**Agent common files directory**, Claude session runtime options, Codex
app-server timeouts, worktree MCP, and session isolation, are in
**Settings → Runtime settings**.

Codex commands that outlive their root turn keep their process runner while
running, with no running TTL. After completion, the runner is retained for the
**Codex detached result retention (ms)** grace period (default `1800000`);
in-process Codex sessions keep their existing immediate-close behavior.

`DATABASE_URL` is not part of the worker runtime config schema. In a cluster,
the central orchestrator deployment owns PostgreSQL credentials and
migrations. A worker bootstrap env may keep `DATABASE_URL` for build and
release tooling. The Windows installer configures a remote worker and does not
set database credentials or run migrations.

## Local start

Run these commands from the repository root:

```bash
corepack enable
pnpm install --frozen-lockfile

cp .env.soul-server-ts.example .env.soul-server-ts
```

Configure agent profiles and worker settings in the dashboard:

```dotenv
SOULSTREAM_NODE_ID=local-worker
SOULSTREAM_UPSTREAM_URL=ws://127.0.0.1:5200/ws/node
EVENT_OUTBOX_DIR=.local/event-outbox
HOST=127.0.0.1
PORT=4205
MCP_INTERNAL_PORT=4206
ENVIRONMENT=development
```

Build and start the worker after the orchestrator is listening:

```bash
pnpm --dir soul-server-ts build
pnpm --dir soul-server-ts start
```

The default health URL is `http://127.0.0.1:4205/health`. MCP is available only
on `http://127.0.0.1:4206/mcp/internal` by default, using `MCP_INTERNAL_PORT`
(or `PORT+1`) and the internal path derived from **MCP path**. The public
listener has no MCP route. To enable MCP, turn on **Enable MCP** under
**Settings → Runtime settings → Node defaults** and restart the worker. Release
readiness checks use this internal listener to ping, list tools, and perform a
read forwarded to the orchestrator.

## Persistence and releases

Normal worker reads and writes cross the orchestrator persistence-host boundary.
The worker's local outbox only buffers semantic events until the orchestrator
acknowledges durable persistence.

- [`deploy/release-manifest.json`](../deploy/release-manifest.json) assigns
  shared database migration authority to the central orchestrator deployment.
- [`deploy/release-manifest-worker.json`](../deploy/release-manifest-worker.json)
  contains no migration apply phase and is the cluster worker manifest.
- [`deploy/release-manifest-worker.json`](../deploy/release-manifest-worker.json)
  gives a standalone release executor migration authority for later releases.
- [`soul-server-ts/scripts/verify-migrations.mjs`](scripts/verify-migrations.mjs) is a
  compatibility verifier. It explicitly skips on credential-free workers; it
  does not transfer migration authority away from the central deployment.

The worker-only Haniel reference is
[`install/haniel-soul-server-ts.example.yaml`](../install/haniel-soul-server-ts.example.yaml).
The Windows installer configures this server as a remote-orchestrator worker.
It uses [`install/haniel-worker.yaml.template`](../install/haniel-worker.yaml.template)
and requires `SOULSTREAM_UPSTREAM_URL`; database migration and initialization
belong to the central orchestrator release.

## Development

```bash
pnpm --dir soul-server-ts typecheck
pnpm --dir soul-server-ts test
pnpm --dir soul-server-ts dev
```

## Contract references

- Worker environment schema: [`src/config.ts`](src/config.ts)
- Worker composition: [`src/runtime/worker_composition.ts`](src/runtime/worker_composition.ts)
- Node-to-orchestrator wire schema: [`packages/wire-schema/generated/typescript/index.ts`](../packages/wire-schema/generated/typescript/index.ts)
- PostgreSQL schema and migrations: [`packages/db-schema`](../packages/db-schema)
