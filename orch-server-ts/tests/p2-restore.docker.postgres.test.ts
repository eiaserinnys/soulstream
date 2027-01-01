import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { it, expect } from "vitest";
import {
  runDatabaseRelease,
  databaseReleaseJournalPath,
} from "../../packages/db-schema/scripts/release-executor.mjs";
import { createSessionOwnerResolver } from "../src/session/session_owner.js";
import { fixture, owners } from "./p2_fixture.js";

// Same Haniel evidence as release_executor.postgres.test.ts.
function environment(directory: string, operation = "upgrade") {
  return {
    HANIEL_BACKUP_DIR: directory,
    HANIEL_SERVICE_ENV_FILE: join(directory, "isolated.env"),
    HANIEL_DATABASE_OPERATION: operation,
    HANIEL_DATABASE_AFFECTED_SERVICES: '["writer"]',
    HANIEL_DEPLOY_REPO: "soulstream",
    HANIEL_DEPLOYMENT_JOURNAL: join(directory, "haniel-deployment.json"),
    HANIEL_DATABASE_CONTRACT_DIGEST: "b".repeat(64),
    HANIEL_MANIFEST_DIGEST: "a".repeat(64),
    HANIEL_PREVIOUS_HEAD: "1".repeat(40),
    HANIEL_RELEASE_ID: "release-1",
    HANIEL_REQUEST_ID: "request-1",
    HANIEL_TARGET_HEAD: "2".repeat(40),
  };
}
async function writeReceipt(env: ReturnType<typeof environment>) {
  const receiptPath = join(env.HANIEL_BACKUP_DIR, "quiescence.json");
  const receipt = {
    request_id: env.HANIEL_REQUEST_ID,
    repo: "soulstream",
    target_head: env.HANIEL_TARGET_HEAD,
    owner_instance: "owner-1",
    quiescence_nonce: "nonce-1",
    stopped_services: ["writer"],
    already_stopped_services: [],
    quiesced_services: ["writer"],
  };
  await writeFile(receiptPath, JSON.stringify(receipt), "utf8");
  await writeFile(
    env.HANIEL_DEPLOYMENT_JOURNAL,
    JSON.stringify({
      repo: env.HANIEL_DEPLOY_REPO,
      request_id: env.HANIEL_REQUEST_ID,
      target_head: env.HANIEL_TARGET_HEAD,
      operation: "upgrade",
      expected_operation: "upgrade",
      manifest_digest: env.HANIEL_MANIFEST_DIGEST,
      database_journal_path: databaseReleaseJournalPath(env),
      state: "backing_up",
      quiescence_receipt: receipt,
    }),
    "utf8",
  );
  return { ...env, HANIEL_QUIESCENCE_RECEIPT: receiptPath };
}

async function setHanielState(
  env: ReturnType<typeof environment>,
  state: string,
) {
  const journal = JSON.parse(
    readFileSync(env.HANIEL_DEPLOYMENT_JOURNAL, "utf8"),
  );
  await writeFile(
    env.HANIEL_DEPLOYMENT_JOURNAL,
    JSON.stringify({ ...journal, state }),
    "utf8",
  );
}

async function snapshot(sql: postgres.Sql) {
  return {
    users: [
      ...(await sql`select id,email,is_admin,allowed_folder_ids from users order by email`),
    ],
    links: [
      ...(await sql`select provider,issuer,subject,user_id from user_identities order by subject`),
    ],
    sessions: await owners(sql, createSessionOwnerResolver),
    jobs: [...(await sql`select job_id,owner_email from recurring_jobs`)],
    hooks: [...(await sql`select id,owner_email from webhook_subscriptions`)],
  };
}

it("restores the prior database and recovers the release journal", async () => {
  const { sql, url, container, cleanup } = await fixture();
  const dir = mkdtempSync(join(tmpdir(), "p2-restore-"));
  const restoredUrl = url.replace(/before$/, "restored");
  const restored = postgres(restoredUrl, { max: 1 });
  const docker = (...args: string[]) =>
    execFileSync("docker", ["exec", container.containerId, ...args]);
  try {
    const before = await snapshot(sql);
    const env = {
      ...(await writeReceipt(environment(dir))),
      DATABASE_URL: url,
      TEST_DATABASE_URL: url,
    };
    expect(await runDatabaseRelease("preflight", { env })).toMatchObject({
      pending_additive_only: false,
    });
    docker(
      "pg_dump",
      "-U",
      "tester",
      "-Fc",
      "-f",
      "/tmp/before.dump",
      "before",
    );
    docker("pg_restore", "--list", "/tmp/before.dump");
    await setHanielState(env, "migrating");
    await runDatabaseRelease("apply", { env });
    expect(
      [...(await sql`select ordinal, migration_id from schema_migrations where ordinal > 19 order by ordinal`)],
    ).toEqual([
      { ordinal: 20, migration_id: "020_permissions.sql" },
      { ordinal: 21, migration_id: "021_directory.sql" },
      { ordinal: 22, migration_id: "022_role_cutover.sql" },
      { ordinal: 23, migration_id: "023_profile_host_and_knowledge.sql" },
      { ordinal: 24, migration_id: "024_card_execution_attempt_id.sql" },
      { ordinal: 25, migration_id: "025_card_rule_links.sql" },
      { ordinal: 26, migration_id: "026_oidc_callback_origin.sql" },
      { ordinal: 27, migration_id: "027_invitations.sql" },
      { ordinal: 28, migration_id: "028_card_review_session.sql" },
      { ordinal: 29, migration_id: "029_oidc_clients.sql" },
      { ordinal: 30, migration_id: "030_user_slack_id_and_admin_directory.sql" },
      { ordinal: 31, migration_id: "031_audit_log.sql" },
      { ordinal: 32, migration_id: "032_role_entry_deny.sql" },
      { ordinal: 33, migration_id: "033_audit_system_settings.sql" },
      { ordinal: 34, migration_id: "034_agent_owners.sql" },
      { ordinal: 35, migration_id: "035_agent_profile_roles.sql" },
      { ordinal: 36, migration_id: "036_profile_use_compatibility.sql" },
      { ordinal: 37, migration_id: "037_steering_delivery_invokers.sql" },
      { ordinal: 38, migration_id: "038_backend_permissions.sql" },
      { ordinal: 39, migration_id: "039_atom_connection.sql" },
      { ordinal: 40, migration_id: "040_session_statistics_facts_autovacuum.sql" },
      { ordinal: 41, migration_id: "041_backend_root_allow_only.sql" },
      { ordinal: 42, migration_id: "042_oidc_clients_allow_mcp.sql" },
      { ordinal: 43, migration_id: "043_atom_connection_server_binding.sql" },
      { ordinal: 44, migration_id: "044_atom_grant_handover_snapshot.sql" },
      { ordinal: 45, migration_id: "045_atom_profile_key_setup.sql" },
      { ordinal: 46, migration_id: "046_atom_auto_sync.sql" },
      { ordinal: 47, migration_id: "047_home_page_folders.sql" },
      { ordinal: 48, migration_id: "048_settings_page_grants.sql" },
      { ordinal: 49, migration_id: "049_handovers.sql" },
      { ordinal: 50, migration_id: "050_pages_folder.sql" },
      { ordinal: 51, migration_id: "051_pas_kind.sql" },
      { ordinal: 52, migration_id: "052_text_search.sql" },
      { ordinal: 53, migration_id: "053_persist_legacy_session_handovers.sql" },
      { ordinal: 54, migration_id: "054_atom_person_keys.sql" },
      { ordinal: 55, migration_id: "055_person_starred_folders.sql" },
      { ordinal: 56, migration_id: "056_registered_session_starter.sql" },
      { ordinal: 57, migration_id: "057_atom_skill_branches.sql" },
      { ordinal: 58, migration_id: "058_agent_teams.sql" },
      { ordinal: 59, migration_id: "059_knowledge_folder.sql" },
      { ordinal: 60, migration_id: "060_card_external_refs.sql" },
      { ordinal: 61, migration_id: "061_card_execution_requests_session.sql" },
      { ordinal: 62, migration_id: "062_folder_history_index.sql" },
      { ordinal: 63, migration_id: "063_card_detached_sessions.sql" },
      { ordinal: 64, migration_id: "064_card_search_indexes.sql" },
      { ordinal: 65, migration_id: "065_automation_foundation.sql" },
      { ordinal: 66, migration_id: "066_automation_phase1b.sql" },
      { ordinal: 67, migration_id: "067_event_search_session_keys.sql" },
      { ordinal: 68, migration_id: "068_summary_agents.sql" },
      { ordinal: 69, migration_id: "069_usage_payer_attribution.sql" },
      { ordinal: 70, migration_id: "070_personal_claude_accounts.sql" },
      { ordinal: 71, migration_id: "071_audit_partition_owner_rights.sql" },
      { ordinal: 72, migration_id: "072_summary_agent_callers.sql" },
      { ordinal: 73, migration_id: "073_summary_search_visibility.sql" },
    ]);
    await sql`INSERT INTO users (email, slack_id) VALUES ('one@example.org', 'U1'), ('two@example.org', 'U1'), ('three@example.org', NULL)`;
    const [client] = await sql`
      INSERT INTO oidc_clients (client_id, name, client_secret, redirect_uris)
      VALUES ('hub', 'Hub', 'test', ARRAY['https://example.org/callback'])
      RETURNING allow_admin_directory
    `;
    expect(client?.allow_admin_directory).toBe(false);
    await sql`create database restored`;
    docker(
      "pg_restore",
      "-U",
      "tester",
      "--exit-on-error",
      "--no-owner",
      "-d",
      "restored",
      "/tmp/before.dump",
    );
    expect(
      (await restored`select max(ordinal) as head from schema_migrations`)[0]
        ?.head,
    ).toBe(19);
    expect(await snapshot(restored)).toEqual(before);
    await expect(
      restored`insert into user_identities(user_id,provider,issuer,subject) values(gen_random_uuid(),'test','issuer','orphan')`,
    ).rejects.toMatchObject({ code: "23503" });
    await setHanielState(env, "recovering");
    const target = {
      DATABASE_URL: restoredUrl,
      TEST_DATABASE_URL: restoredUrl,
    };
    expect(
      await runDatabaseRelease("recover", {
        env: {
          ...env,
          ...target,
          HANIEL_DATABASE_OPERATION: "recovery",
          HANIEL_FAILED_DATABASE_OPERATION: "upgrade",
        },
      }),
    ).toMatchObject({ recovered: true });
    const next = mkdtempSync(join(dir, "retry-"));
    expect(
      await runDatabaseRelease("preflight", {
        env: { ...(await writeReceipt(environment(next))), ...target },
      }),
    ).toMatchObject({ pending_count: 54 });
  } finally {
    await restored.end();
    await cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);
