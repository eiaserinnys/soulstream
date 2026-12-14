import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyMigrationSql } from "../../packages/db-schema/scripts/migration-additive.mjs";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const migration = readFileSync(new URL("../../packages/db-schema/sql/migrations/015_user_identity_and_multi_login.sql", import.meta.url), "utf8");

describe("user identity migration", () => {
  let db: IsolatedPostgres;
  beforeAll(async () => { db = await openIsolatedPostgres(); }, 60_000);
  afterAll(async () => { await db?.cleanup(); }, 60_000);

  it("creates stable identifiers on a fresh schema", async () => {
    const [user] = await db.sql`INSERT INTO users (email) VALUES ('fresh@example.test') RETURNING id, disabled`;
    expect(user?.id).toBeTruthy();
    expect(user?.disabled).toBe(false);
  });

  it("upgrades existing users and cascades email updates", async () => {
    await db.sql.unsafe(`DROP TABLE user_email_aliases;
      DROP TABLE user_identities;
      -- Remove the later UUID foreign keys from this isolated pre-015 fixture only.
      ALTER TABLE users DROP COLUMN id CASCADE, DROP COLUMN disabled;
      ALTER TABLE user_preferences DROP CONSTRAINT user_preferences_email_fkey;
      ALTER TABLE user_preferences ADD CONSTRAINT user_preferences_email_fkey FOREIGN KEY (email) REFERENCES users(email) ON DELETE CASCADE;
      ALTER TABLE ui_events DROP CONSTRAINT ui_events_user_email_fkey;
      ALTER TABLE ui_events ADD CONSTRAINT ui_events_user_email_fkey FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE;
      ALTER TABLE external_agents DROP CONSTRAINT external_agents_owner_email_fkey;
      ALTER TABLE external_agents ADD CONSTRAINT external_agents_owner_email_fkey FOREIGN KEY (owner_email) REFERENCES users(email);
      ALTER TABLE external_agent_credentials DROP CONSTRAINT external_agent_credentials_created_by_fkey;
      ALTER TABLE external_agent_credentials ADD CONSTRAINT external_agent_credentials_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(email);
      ALTER TABLE external_access_grants DROP CONSTRAINT external_access_grants_owner_email_fkey;
      ALTER TABLE external_access_grants ADD CONSTRAINT external_access_grants_owner_email_fkey FOREIGN KEY (owner_email) REFERENCES users(email);`);
    await db.sql`INSERT INTO user_preferences (email) VALUES ('fresh@example.test')`;
    await db.sql.unsafe(migration);
    const [user] = await db.sql`UPDATE users SET email = 'renamed@example.test' WHERE email = 'fresh@example.test' RETURNING id, disabled`;
    expect(user?.id).toBeTruthy();
    expect(user?.disabled).toBe(false);
    const [preferences] = await db.sql`SELECT email FROM user_preferences`;
    expect(preferences?.email).toBe('renamed@example.test');
    const constraints = await db.sql`SELECT confupdtype FROM pg_constraint WHERE confrelid = 'users'::regclass AND conrelid IN ('user_preferences'::regclass, 'ui_events'::regclass, 'external_agents'::regclass, 'external_agent_credentials'::regclass, 'external_access_grants'::regclass)`;
    expect(constraints.map(row => row.confupdtype)).toEqual(['c', 'c', 'c', 'c', 'c']);
  });

  it("requires a quiescent release", () => {
    expect(classifyMigrationSql(migration).additive).toBe(false);
  });
});
