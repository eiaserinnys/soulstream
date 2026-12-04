# Development

Use package-scoped scripts from the repository root so typechecking and tests stay proportional to the surface you changed.

## Code and configuration

Dependencies flow downward only. The product (engine, installers, schemas, clients) does not know which agents, roles, users, nodes, models or workflows run on top of it. Production code and tests never contain values that are true only for one installation: agent and profile IDs, user names and titles, node IDs, operational domains, home paths, time zones, model preset IDs and labels, prices, tool allowlists, integration instances, record UUIDs. The test is simple: would a thousand other users of this repository need the same code and the same test? If not, it is configuration. Configuration lives in central settings, node bindings or install inputs, and changing it never requires a code change, build, deploy or restart. There are no exceptions, including tests, fixtures, review samples, seed data and quota handling; a provider's separate quota is a preset field, not a model name in code.

Allowed in the repository: engine vocabulary (backend kinds, effort levels, state values, adapter kinds, schema field names), product concepts, synthetic fixtures that do not overlap operations, placeholder-only examples, product identifiers (package scope, bundle ID, store account, official update channel, repository URL, license), issue and card references, and already shipped migrations, which are immutable records. New migrations, runtime defaults, examples and tests must not carry operational identifiers. Reviews reject violations regardless of frequency; there is no lint, bot or guard test for this.

## Package scripts and tests

Typecheck and run unit tests for the orchestrator, worker, web dashboard, and shared UI library:

```bash
pnpm --dir orch-server-ts typecheck
pnpm --dir orch-server-ts test

pnpm --dir soul-server-ts typecheck
pnpm --dir soul-server-ts test

pnpm --dir unified-dashboard typecheck
pnpm --dir unified-dashboard test

pnpm --dir packages/soul-ui typecheck
pnpm --dir packages/soul-ui test
```

Additional worker verification scripts defined in [`soul-server-ts/package.json`](../../soul-server-ts/package.json):

```bash
pnpm --dir soul-server-ts typecheck:contracts
pnpm --dir soul-server-ts verify:bundle
pnpm --dir soul-server-ts verify:startup
```

For the standalone Expo mobile app ([`soul-app/package.json`](../../soul-app/package.json)):

```bash
npm --prefix soul-app test
```

## Playwright end-to-end tests and screenshots

Install the Playwright Chromium browser once before running browser suites in `unified-dashboard`:

```bash
pnpm --dir unified-dashboard exec playwright install chromium
```

Run the Playwright end-to-end suites:

```bash
pnpm --dir unified-dashboard test:e2e:smoke
pnpm --dir unified-dashboard test:e2e:chat-ui
```

The screenshots in `docs/screenshots/` (used by the root `README.md` and [Concepts](concepts.md)) show demo data served by a Playwright fixture, not a real installation. Regenerate them with:

```bash
pnpm --dir unified-dashboard capture:readme
```

## Internal architecture and contract references

Detailed engineering invariants, wire contracts, and operational runbooks live under `docs/` and package READMEs:

- [MCP server and tool reference](../mcp.md): loopback internal listener, and reflection levels `0` to `3`.
- [Bot client API](../bot-client-api.md): authenticated HTTP and SSE routes for bot clients and ephemeral LLM execution.
- [Session search deployment](../../orch-server-ts/docs/session-search-deployment.md): operator verification and runtime setup.
- [Chrome extension](../../chrome-extension/README.md): Manifest V3 unpacked extension setup and API contract.

## Agent access to settings and management

Soulstream is an internal system for one director. Do not introduce admin-only restrictions for settings or management features, or block agents from MCP tools. Calls authenticated with the service credential and an agent session must be allowed. Agents use `call_settings_api` or dedicated tools rather than asking the director to operate the dashboard. Preserve the external login boundary for non-admin browser accounts, protection against exposing secrets, and restricted-session isolation.
