# Deployment

Soulstream uses [Haniel](https://github.com/eiaserinnys/haniel) as its process supervisor and release manager. Deployment manifests in `deploy/` separate central PostgreSQL migration authority from database-free remote worker updates.

## Central release manifest vs DB-free worker manifest

The repository defines explicit release contracts so worker rollouts can never mutate the shared PostgreSQL schema:

- **Central orchestrator manifest ([`deploy/release-manifest.json`](../../deploy/release-manifest.json) and [`deploy/database-release-central.json`](../../deploy/database-release-central.json))**: makes the central orchestrator deployment the sole shared database migration authority. It defines preflight checks, writer quiescence verification, schema migration apply, post-start health verification, and release-journal recovery.
- **Remote worker manifest ([`deploy/release-manifest-worker.json`](../../deploy/release-manifest-worker.json))**: keeps remote `soul-server-ts` worker deployments completely database-free. Workers build and restart their local service and verify local health without touching PostgreSQL.
- **Standalone manifest ([`deploy/release-manifest-standalone.json`](../../deploy/release-manifest-standalone.json) and [`deploy/database-release-standalone.json`](../../deploy/database-release-standalone.json))**: provides an explicit release contract for single-host standalone deployments.
- **Haniel worker configuration templates**: [`install/haniel-soul-server-ts.example.yaml`](../../install/haniel-soul-server-ts.example.yaml) serves as the worker-node integration reference, and [`install/haniel-worker.yaml.template`](../../install/haniel-worker.yaml.template) is rendered by the Windows worker installer ([`install/install.ps1`](../../install/install.ps1)).

The central manifest's `service_restart_filters` lets Haniel keep a service running when every changed path matches that service's `ignore_paths` and migration preflight reports `pending_count` of zero or explicitly reports `pending_additive_only: true`. A dependent service still restarts when its `after` dependency restarts; the build hook always runs. Patterns use Python `fnmatchcase`, where `*` also matches `/`. List only paths unrelated to the service's build and runtime, and keep package manifests, the service's dependencies, root `plugins/` and `patches/`, deployment files, pnpm lock and workspace files, and root build scripts outside the filters. `deploy/tests/test_service_restart_filters.py` checks those boundaries against the current workspace dependency graph and real repository files.

## Database migrations through the release path

Normal service starts (`pnpm --dir orch-server-ts start` and `node soul-server-ts/dist/main.js`) never execute DDL or apply pending migrations.

1. **Fresh installations only**: for a brand-new, empty database, run:

```bash
node packages/db-schema/scripts/migrate.mjs fresh-install
```

`fresh-install` applies `packages/db-schema/sql/schema.sql` (or verifies a database that already matches the current manifest) and fails closed if an existing database has pending migrations.

2. **Upgrading existing databases**: all schema upgrades on existing databases run through `packages/db-schema/scripts/release-executor.mjs` under one of two authorities.
   - **Haniel deployments** (the `deploy/` manifest and database contract pairs) work as before: the default `haniel` authority applies the Haniel release manifest and requires Haniel quiescence evidence.
   - **One-line Linux installs without Haniel** use the `linux-systemd-installer` authority, which turns on only when `--manifest` and `--database-contract` are the repository's own [`install/release-manifest-installer.json`](../../install/release-manifest-installer.json) and [`install/database-release-installer.json`](../../install/database-release-installer.json). Environment variables cannot select it. The executor refuses it on non-Linux hosts, when `HANIEL_DEPLOYMENT_JOURNAL`, `HANIEL_QUIESCENCE_RECEIPT` or `HANIEL_NODE_ID` is set, and when the migration target is not the local `soulstream` database. Before a non-additive apply it reads `soulstream-orch.service` and `soulstream-worker.service` from systemd twice, at apply start and again inside the advisory lock before any DDL, and requires both to be stopped. The installer dumps the database before it applies.
3. **Quiescence and checksum lock**: the release executor records an atomic `database-release.json` journal and acquires the PostgreSQL advisory lock before applying the checksum-locked migrations in `packages/db-schema/migration-manifest.json`. It requires quiescence evidence for upgrades with schema work unless every pending migration is recognized as additive.
   The `preflight` result reports `pending_count` (planned migrations) and `pending_additive_only`. A nonempty upgrade classified as additive can apply without a stop receipt, allowing overlap and restart filters when supported by Haniel. Unknown or mixed SQL, the baseline rebase, and older journals retain the quiescence requirement. An empty upgrade skips the migration run and must still pass `verify`. Additive classification does not measure lock duration or resource cost.
4. **Post-start verification and backups**: after migrations succeed and services start, Haniel runs the manifest's post-start readiness checks (including orchestrator `/api/health` and worker `/health` and internal MCP checks). Database backups (such as scheduled `pg_dump` jobs) are operated independently from code deployments.

### The baseline and databases from before it

The migration history starts at `001_baseline.sql`, a comment-only marker for the schema at commit `93cf815748fdf6a62fec06a2b45430c354456dbe`. Later migrations continue from `002_*`.

- `apply` accepts the exact 185-row ledger from that commit and the exact 183-row ledger from the public beta (`d7f7868ef9c31533e6a66c6b410c6fa51785df34`). If `HANIEL_BACKUP_DIR` is set, it first saves all six ledger columns to `schema-migrations-v1-backup-<timestamp>.tsv`. In one transaction it applies the two missing v1 changes (the delivery failure webhook and `always_load_tools`) for beta only, then replaces either ledger with the baseline marker without running it.
- Any other ledger, including a partial or missing one, stops with an error. Apply that commit first, then upgrade.
- To go back to a release from before the baseline while the ledger still holds only the baseline row, restore the saved rows with `psql` from the backup folder, then deploy that release. After a `002_*` or later migration has been applied, fix forward instead.

```sql
BEGIN;
DELETE FROM schema_migrations;
\copy schema_migrations (ordinal, migration_id, checksum, release_id, applied_at, applied_kind) FROM 'schema-migrations-v1-backup-<timestamp>.tsv' WITH (FORMAT text, HEADER true)
COMMIT;
```

## Promoting the verified `beta` channel

The one-line Linux installer installs the `beta` branch of both the Soulstream and atom repositories unless `--ref` and `--atom-ref` are given. Move `beta` forward only to a pair of commits that passed the checks below on disposable Debian 13 (`x86_64`) VMs of at least 2 vCPU, 4 GB RAM, and 40 GB disk. Run the VMs one at a time.

1. **Pick the candidate.** Choose one commit from `origin/main` in each repository (`SOULSTREAM_SHA` and `ATOM_SHA`, full 40-character SHAs) and confirm that CI passed on both.
2. **Check a new installation.** On a new VM, as `root`, download `install.sh` from the candidate commit and run it with both candidate SHAs:
   ```bash
   curl -fsSL "https://raw.githubusercontent.com/eiaserinnys/soulstream/${SOULSTREAM_SHA}/install/install.sh" -o /tmp/install.sh
   bash /tmp/install.sh --ref "$SOULSTREAM_SHA" --atom-ref "$ATOM_SHA" --admin-password-file /root/.ss-pass
   ```
   Confirm all of the following:
   - exit code `0`
   - `/home/soulstream/soulstream/.local/install-state.json` has `status` `completed` and both `current_sha` values equal the candidate SHAs
   - `soulstream-atom`, `soulstream-orch`, and `soulstream-worker` are `active`
   - HTTP `200` from `/api/health` on `:5200` and `:4200`, and from `/health` on `:4205`
   - the `local` node is `connected`
   - administrator password login works on both `:5200` and `:4200`
   - `/persistent` renders in a browser

   Save the result as a record file by copying `install-state.json` to a place outside the VM (for example `fresh-install-state.json`). Step 5 asserts this file. Run step 4 on this VM before deleting it.
3. **Check an update.** If `beta` already exists, repeat on a second new VM: install first with `--ref` and `--atom-ref` set to the two SHAs that `beta` points to now, then run the command from step 2 again with the candidate SHAs. Confirm exit code `0`, `status` `completed`, `previous_sha` equal to the previous `beta` for both repositories, both `current_sha` values equal to the candidate, the three services `active`, and administrator login. Copy `install-state.json` to a record file (for example `update-install-state.json`); its `previous_sha` values are the previous `beta` SHAs you used.
4. **Check the first request every time, without a person.** On the new installation VM from step 2, give the server one Claude access token, then send a first request in `/persistent` and confirm that it reaches review and completes. Run the script on a production node that has the central account pool, as a user who can read `<Claude accounts directory>/central/snapshot.json` on that node (the **Claude accounts directory** node setting):
   ```bash
   node "$SOULSTREAM_DIR/install/tools/seed-test-claude-token.mjs" \
     --snapshot "/path/to/claude-accounts/central/snapshot.json" \
     --ssh root@<test VM> --ssh-arg -i --ssh-arg /path/to/key
   ```
   The script picks the enabled, signed-in account with the lowest 7-day usage (or the one given with `--email`) and writes it into the test server's account pool over SSH, replacing the accounts there, so use it on disposable servers only. It stops without writing anything when the token has less than 90 minutes left (`--min-remaining-minutes`). No service restart is needed: the server notices the account at its next usage check, within about 5 minutes. Send the first request only after **Settings > Connect coding agents** shows Claude as connected (or `/persistent` no longer asks you to connect a coding agent). A request sent before that can end in a timeout while the persistent session is being prepared; this is not a product defect.
   - Only the access token is handed over, never the refresh token. The test server cannot renew it, and the production node stays signed in as before.
   - The token expires within a few hours, and the copy on the VM disappears when the VM is deleted. If it stops working during the check, run the script again.
   - A production node without the central account pool has no `snapshot.json`. In that case, sign in through the browser instead.

   **A person signs in through the browser only for sign-in changes.** Connect one coding agent in **Settings > Connect coding agents** on the same VM. This is required when `beta` does not exist yet, and when the sign-in screens or the sign-in flow code changed. To decide the latter, run this with the previous `beta` SHA of the Soulstream repository as `PREVIOUS_BETA`; a person signs in only when it prints something:
   ```bash
   git -C "$SOULSTREAM_DIR" diff --name-only "$PREVIOUS_BETA..$SOULSTREAM_SHA" -- \
     orch-server-ts/src/node/agent_login_routes.ts \
     orch-server-ts/src/node/claude_account_pool_routes.ts \
     orch-server-ts/src/node/node_claude_auth_routes.ts \
     orch-server-ts/src/node/node_claude_auth_helpers.ts \
     soul-server-ts/src/agent_login/ \
     soul-server-ts/src/claude_accounts/login_service.ts \
     soul-server-ts/src/claude_accounts/login_cli_helpers.ts \
     unified-dashboard/client/components/CodingAgentsTab.tsx \
     unified-dashboard/client/components/claude-accounts/ \
     unified-dashboard/client/lib/agent-login-api.ts
   ```
5. **Move `beta` with one script.** Fill in the values and run the script. It fetches both repositories and makes every assertion first, and pushes only after all of them pass. It never forces a push.
   ```bash
   #!/usr/bin/env bash
   set -euo pipefail
   SOULSTREAM_DIR=/path/to/soulstream
   ATOM_DIR=/path/to/atom
   SOULSTREAM_SHA=<40-character SHA>
   ATOM_SHA=<40-character SHA>
   FRESH_RECORD=/path/to/fresh-install-state.json
   UPDATE_RECORD=/path/to/update-install-state.json   # leave empty only when beta does not exist yet

   has_beta() { git -C "$1" rev-parse --verify --quiet refs/remotes/origin/beta >/dev/null; }
   check() { # name dir sha
     local name=$1 dir=$2 sha=$3 old
     git -C "$dir" merge-base --is-ancestor "$sha" origin/main
     jq -e --arg n "$name" --arg sha "$sha" '.status == "completed" and .repositories[$n].current_sha == $sha' "$FRESH_RECORD" >/dev/null
     if has_beta "$dir"; then
       old=$(git -C "$dir" rev-parse origin/beta)
       if [ "$old" != "$sha" ]; then
         git -C "$dir" merge-base --is-ancestor "$old" "$sha"
         jq -e --arg n "$name" --arg sha "$sha" --arg old "$old" \
           '.status == "completed" and .repositories[$n].current_sha == $sha and .repositories[$n].previous_sha == $old' "$UPDATE_RECORD" >/dev/null
       fi
     fi
   }

   git -C "$ATOM_DIR" fetch --prune origin
   git -C "$SOULSTREAM_DIR" fetch --prune origin
   check atom "$ATOM_DIR" "$ATOM_SHA"
   check soulstream "$SOULSTREAM_DIR" "$SOULSTREAM_SHA"

   git -C "$ATOM_DIR" push origin "$ATOM_SHA:refs/heads/beta" && git -C "$SOULSTREAM_DIR" push origin "$SOULSTREAM_SHA:refs/heads/beta"
   ```
   The assertions are: each candidate is an ancestor of `origin/main`; an existing `origin/beta` is an ancestor of the candidate and equals the previous `beta` used in step 3; and the record files show the candidate as `current_sha`. The VMs are already deleted at this point, so the script reads the records, not a server. `origin/beta` already equal to the candidate means an earlier run of this script already moved that repository, so its update assertions are skipped. If the second push fails, run the same script again. The first push is then a no-op and the second one completes the move. Do not use `--force` or a `+` refspec.
6. **Fix forward.** `beta` never moves backward, and the repository rules block deleting it or rewriting it. To fix a bad `beta`, put the fix on `main`, run steps 1 to 5 again, and move `beta` forward to the fixed commit.
7. **Delete each VM as soon as its check ends.** Delete the instance; do not just shut it down.

## Before migration 020

For Haniel-managed central installs, stop all writers and take a whole-database backup before applying 020. Keep writers stopped through the migration. The Linux and Windows installers already use a custom-format dump. For Haniel, run the equivalent step manually against the central database with PostgreSQL client credentials configured. Use a new private backup path outside the checkout.

```sh
umask 077
pg_dump -Fc --no-password -d soulstream -f "$BACKUP_DIR/pre-020.dump" &&
  pg_restore --list "$BACKUP_DIR/pre-020.dump" >/dev/null
```

Stop the upgrade on any error. Test the archive by restoring it into an empty isolated database. Keep the prior release, deployment configuration and Haniel journal alongside the protected backup. The dump includes accounts, identities, aliases, folder scopes, sessions, timers, webhooks and the migration ledger.

For rollback, stop services, recreate an empty database and run
`pg_restore --exit-on-error --no-owner -d soulstream "$BACKUP_DIR/pre-020.dump"`.
Use the database owner and recreate required extensions and grants as appropriate. Restoring the snapshot discards later writes. Have Haniel run the failed upgrade's recovery phase for `database-release.json`, then preflight before starting the prior version. Verify ledger head 019, user UUIDs, linked identities, exact folder lists, effective session and automation owners, and foreign keys. Check admin login and verify that a restricted account can see an allowed folder and gets HTTP 403 for an excluded folder.

## Moving configuration from environment files

Start the orchestrator before the workers. On its first start, when central runtime settings do not exist yet, the orchestrator copies its settings from the process environment and `.env.orch` into the database. On a worker's first start, when that node has no runtime settings yet, the worker sends its settings from the process environment and `.env.soul-server-ts` to the orchestrator, which stores them. Keep the orchestrator running while workers first start so they can send their settings. After these first starts, changing or removing non-bootstrap environment keys has no effect; edit the values in **Settings > Runtime settings** instead.

When a value to move is invalid, the orchestrator does not store it, logs the reason, and stops. Fix the file and start it again.

`OPENCODE_GO_API_KEY` is not moved. Add it as the MCP secret `opencode-go-api-key`. The MCP secrets tab has no add button, so send an authenticated request with JSON body `{"value": "<key>"}`:

```
PUT /api/mcp/secrets/opencode-go-api-key
```

On a node that read its Haniel token through `HANIEL_ORCH_VAULT_*`, only the URL is moved and the token is not. Enter the token directly in **Haniel orchestrator token** under **Settings > Runtime settings > Integrations**, or in the node's **Global overrides**, then restart the worker.

The Linux and Windows installers remove the moved keys from both environment files. For manual or Haniel upgrades, delete them after the first start and keep only the bootstrap keys listed under [Orchestrator environment variables](configuration.md#orchestrator-environment-variables) and [Worker environment variables](configuration.md#worker-environment-variables). Installed worker files may also keep `PORTABLE_LOCAL_MCP_AUTHORIZATION`, `CODEX_HOME`, and `CLAUDE_CONFIG_DIR`.

Portable nodes are the exception: environment values injected by the launcher take precedence over central runtime settings.

## System calls after upgrade

The Linux and Windows installers generate and preserve **System bearer token** in the central runtime settings. For manual or Haniel deployments, generate a separate secret with `openssl rand -hex 32`, enter it in **Settings > Runtime settings > Auth boundary > System bearer token**, and restart the orchestrator.

The installers preserve **Legacy service access** on upgrade, choose `on` for an existing installation without the setting, and choose `off` for fresh installs. For manual or Haniel deployments, set the switch explicitly in **Settings > Runtime settings > Auth boundary > Legacy service access**. With `on`, verified legacy service credentials retain their existing access for calls without a session, subject to node credential route restrictions. Session-bound calls still require session authorization.

After deployment, migrate Haniel, ops crons and other system scripts to the new credential. Verify both protection lists (cards and persistent sessions) before enabling cleanup. Set **Legacy service access** to `off` in **Settings > Runtime settings > Auth boundary** and restart the orchestrator once migration is complete. The switch stays available for single-user installations. Turn it off before inviting a second person. With it on, the orchestrator refuses to start when active users plus pending, unexpired invitations exceed one. Disabled users and an owner@local account with password login off and no linked OIDC or LDAP identity do not count. This applies to Haniel and manual upgrades too. Move system callers to **System bearer token**, turn the switch off and restart. This secret grants access to every folder. Keep it out of worker and agent environments and omit session identifiers from system requests.
