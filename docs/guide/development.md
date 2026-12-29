# Development

Use package-scoped scripts from the repository root so typechecking and tests stay proportional to the surface you changed.

## Code and configuration

Before putting a value into code or tests, apply two checks. If either check applies, the value does not belong in code or tests, with no exceptions:

- **Changes when installed on another machine** (local paths, node names and IDs, operational domains, ports, account and secret locations, external integration endpoints): put in **install and environment configuration**.
- **Changes when used by another person** (agent names and profiles, roles and tool allowlists, user names and titles, time zones, preferred model preset IDs and labels, prices, quota scopes, folders, personal data, record UUIDs): put in **user settings (DB)**. Changing user settings must never require a code change, commit, build, deploy, or restart.
- **Same regardless of machine or user** (behavior rules, protocols, state structure, schemas, engine vocabulary): keep in **code and tests**.

There are no exceptions, including tests, test helpers, fixtures, bundled review samples, examples, seed data, install inputs, and quota handling; a provider's separate quota is a preset field, not a model name in code. Empty settings must still allow the service and settings editor to start, disabling only the actions that require missing settings rather than falling back to machine-specific or user-specific defaults.

Allowed in the repository: engine vocabulary (backend kinds, effort levels, state values, adapter kinds, schema field names), product concepts, synthetic fixtures that do not overlap operations, placeholder-only examples, product identifiers and release inputs (package scope, bundle ID, store account, official update channel, repository URL, license), issue and card references, and already shipped migrations, which are immutable records. New migrations, runtime defaults, examples, and tests must not carry machine-specific or user-specific operational identifiers. Reviews reject violations regardless of frequency (proportionality exemptions do not apply); there is no lint, bot, or guard test for this.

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

For a warm local Vitest session, run `pnpm --dir unified-dashboard exec vitest --standalone` in the worktree you are editing. Substitute another Vitest package as needed. Press `p` to filter by filename or `a` to run all tests, and `q` to quit. Start a separate session for each worktree.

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
