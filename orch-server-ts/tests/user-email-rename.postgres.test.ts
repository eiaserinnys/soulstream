import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createUserEmailRepository, EmailInUseError } from "../src/auth/user_email_repository.js";
import { createOidcIdentityRepository } from "../src/auth/oidc_identity_repository.js";
import { createLocalOwnerEnsurer } from "../src/auth/first_login_access.js";
import type { LiveDbSqlResolver, LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createLiveAuthJwtHelper } from "../src/runtime/live_auth_route_provider.js";
import { configWith } from "./orch_test_config.js";
import { createSessionOwnerResolver } from "../src/session/session_owner.js";
import Fastify, { type FastifyRequest } from "fastify";
import { registerOidcRoutes } from "../src/auth/oidc_routes.js";
import { createOidcProviderRepository } from "../src/auth/oidc_provider_repository.js";
import { createLiveAuthenticatedUserResolvers } from "../src/runtime/live_authenticated_user_resolver.js";
import { createOAuthAccessTokenResolver } from "../src/oauth/oauth_access.js";

describe("email rename ownership", () => {
  let db: IsolatedPostgres;
  let resolver: LiveDbSqlResolver;
  beforeAll(async () => {
    db = await openIsolatedPostgres();
    resolver = { resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {} };
  }, 120000);
  afterAll(async () => { if (db) await db.cleanup(); }, 30000);

  it("retains the first owner and updates references without letting an alias log in", async () => {
    await createLocalOwnerEnsurer(resolver)();
    await db.sql`INSERT INTO users (email, is_admin) VALUES ('second@example.com', true)`;
    const [owner] = await db.sql`SELECT id FROM users WHERE email = 'owner@local'`;
    const id = String(owner!.id);
    const identities = createOidcIdentityRepository(resolver);
    await identities.link(id, 'https://issuer.test', 'owner', 'first@example.com', true);
    await identities.link(id, 'https://issuer.test', 'unverified', 'victim@example.com', false);
    await db.sql`INSERT INTO push_tokens (user_email, device_id, expo_token) VALUES ('owner@local', 'phone', 'token')`;
    await db.sql`INSERT INTO user_preferences (email) VALUES ('owner@local')`;
    await db.sql`INSERT INTO ui_events (event_id, schema_version, user_email, client_kind, install_id, client_session_key, seq, app_version, event_type, occurred_at) VALUES (gen_random_uuid(), '1', 'owner@local', 'browser', 'install', 'session', 1, '1', 'view_open', now())`;
    const [agent] = await db.sql`INSERT INTO external_agents (owner_email, name) VALUES ('owner@local', 'Agent') RETURNING id`;
    await db.sql`INSERT INTO external_agent_credentials (agent_id, token_hash, created_by) VALUES (${agent!.id}, ${'a'.repeat(64)}, 'owner@local')`;
    await db.sql`INSERT INTO external_access_grants (id, kind, owner_email, label, target_session_id, auth_mode, key_hash) VALUES (gen_random_uuid(), 'link', 'owner@local', 'Grant', 'session', 'key', ${'b'.repeat(64)})`;
    await db.sql`INSERT INTO recurring_jobs (job_id, owner_email, execution_caller, name, prompt, schedule_expressions, timezone, node_id, agent_id, folder_id, created_idempotency_key, created_by, updated_by) VALUES ('job', 'owner@local', '{}', 'Job', 'Prompt', '["0 9 * * *"]', 'UTC', 'node', 'agent', 'folder', 'key', 'owner@local', 'owner@local')`;
    await db.sql`INSERT INTO webhook_subscriptions (id, owner_email, label, target_session_id, event_types, url, signing_secret) VALUES (gen_random_uuid(), 'owner@local', 'Hook', 'session', ARRAY['session.reply'], 'https://example.test', 'secret')`;
    await db.sql`INSERT INTO conversation_bindings (account_id, namespace, external_key, session_id, selected_model, phase) VALUES ('owner@local', 'test', 'key', 'session', 'model', 'complete')`;
    await db.sql`INSERT INTO file_assets (id, storage_key, owner_kind, owner_key, original_name, mime_type, byte_size) VALUES ('asset', 'key', 'user_email', 'owner@local', 'file', 'text/plain', 1)`;
    await db.sql`INSERT INTO folders (id, name) VALUES ('folder', 'Folder')`;
    await db.sql`INSERT INTO folder_operations (id, folder_id, target_kind, target_id, operation_type, actor_kind, actor_user_id) VALUES ('op', 'folder', 'folder', 'folder', 'test', 'user', 'owner@local')`;
    await db.sql`INSERT INTO oauth_entities (kind, id, payload) VALUES ('AccessToken', 'token', '{"accountId":"owner@local","clientId":"client","scope":"conversations"}'), ('Client', 'client', '{"client_name":"Client"}'), ('OAuthProfile', 'owner@local', '{"email":"owner@local","name":"Owner"}')`;
    const jwt = createLiveAuthJwtHelper({ configProvider: configWith({ jwt_secret: 'secret' }), resolveUserId: async () => id, resolveUserEmail: async userId => {
      const rows = await db.sql`SELECT email FROM users WHERE id = ${userId} AND disabled = false`;
      return rows[0] ? String(rows[0].email) : null;
    } });
    const token = await jwt.issueToken({ email: 'owner@local' });
    const emails = createUserEmailRepository(resolver);
    const app = Fastify();
    registerOidcRoutes(app, { providers: createOidcProviderRepository(resolver), identities: createOidcIdentityRepository(resolver), emails, jwt,
      resolveUser: async () => jwt.verifyToken(token), admin: { currentEmail: () => 'owner@local', isAdminEmail: () => true } });
    const unverified = await app.inject({ method: 'PATCH', url: '/api/auth/me/email', payload: { email: 'victim@example.com' } });
    expect(unverified.statusCode).toBe(422);
    expect((await db.sql`SELECT email FROM users WHERE id = ${id}`)[0]?.email).toBe('owner@local');
    await db.sql`INSERT INTO users (email) VALUES ('victim@example.com')`;
    expect(await identities.login('https://victim-issuer.test', 'victim', 'victim@example.com', true)).toBe('victim@example.com');
    expect((await db.sql`SELECT user_id FROM user_identities WHERE issuer = 'https://victim-issuer.test'`)[0]?.user_id).not.toBe(id);
    const renamed = await app.inject({ method: 'PATCH', url: '/api/auth/me/email', payload: { email: 'first@example.com' } });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toEqual({ email: 'first@example.com' });
    expect(await emails.resolveOwnerEmail('owner@local')).toBe('first@example.com');
    expect((await db.sql`SELECT user_email FROM push_tokens`)[0]?.user_email).toBe('first@example.com');
    expect((await db.sql`SELECT email FROM user_preferences`)[0]?.email).toBe('first@example.com');
    expect((await db.sql`SELECT user_email FROM ui_events`)[0]?.user_email).toBe('first@example.com');
    expect((await db.sql`SELECT owner_email FROM external_agents`)[0]?.owner_email).toBe('first@example.com');
    expect((await db.sql`SELECT created_by FROM external_agent_credentials`)[0]?.created_by).toBe('first@example.com');
    expect((await db.sql`SELECT owner_email FROM external_access_grants`)[0]?.owner_email).toBe('first@example.com');
    expect((await db.sql`SELECT owner_email FROM recurring_jobs`)[0]?.owner_email).toBe('first@example.com');
    expect((await db.sql`SELECT owner_email FROM webhook_subscriptions`)[0]?.owner_email).toBe('first@example.com');
    expect((await db.sql`SELECT account_id FROM conversation_bindings`)[0]?.account_id).toBe('first@example.com');
    expect((await db.sql`SELECT owner_key FROM file_assets WHERE id = 'asset'`)[0]?.owner_key).toBe('first@example.com');
    expect((await db.sql`SELECT actor_user_id FROM folder_operations WHERE id = 'op'`)[0]?.actor_user_id).toBe('first@example.com');
    expect((await db.sql`SELECT payload->>'accountId' AS email FROM oauth_entities WHERE kind = 'AccessToken'`)[0]?.email).toBe('first@example.com');
    expect((await db.sql`SELECT id, payload->>'email' AS email FROM oauth_entities WHERE kind = 'OAuthProfile'`)[0]).toMatchObject({ id: 'first@example.com', email: 'first@example.com' });
    expect(await createOAuthAccessTokenResolver(db.sql as never)('token')).toMatchObject({ email: 'first@example.com', displayName: 'Owner', scopes: ['conversations'] });
    expect((await jwt.verifyToken(token))?.email).toBe('first@example.com');
    const authenticated = createLiveAuthenticatedUserResolvers({ jwt, isActiveUser: async (email, uid) => {
      const rows = await db.sql`SELECT id FROM users WHERE email = ${email} AND disabled = false`;
      return !!rows[0] && String(rows[0].id) === uid;
    } });
    expect((await authenticated.resolveUser({ headers: { cookie: `soul_dashboard_auth=${token}` } } as FastifyRequest))?.email).toBe('first@example.com');
    const resolveOwner = createSessionOwnerResolver({
      getSession: async () => ({ metadata: { caller_info: { source: 'browser', email: 'owner@local' } } }),
      resolveOwnerAlias: emails.resolveOwnerEmail,
      findUserByEmail: async email => email === 'first@example.com' ? { email, isAdmin: true, allowedFolderIds: [] } : null,
      findExternalAgent: async () => null,
    });
    expect((await resolveOwner('session'))?.ownerEmail).toBe('first@example.com');
    await createLocalOwnerEnsurer(resolver)();
    expect(await db.sql`SELECT email FROM users WHERE email = 'owner@local'`).toHaveLength(0);
    expect((await db.sql`SELECT user_id FROM user_identities WHERE provider = 'password'`)[0]?.user_id).toBe(id);
    expect(await identities.login('https://example.test', 'alias', 'owner@local', true)).toBeNull();
    expect(await identities.login('https://example.test', 'new', 'first@example.com', true)).toBe('first@example.com');
    const [second] = await db.sql`SELECT id FROM users WHERE email = 'second@example.com'`;
    expect(await identities.link(String(second!.id), 'https://example.test', 'new', 'other@example.com')).toBe(false);
    expect(await identities.link(id, 'https://example.test', 'explicit', 'another@example.com')).toBe(true);
    await expect(emails.rename(id, 'second@example.com')).rejects.toBeInstanceOf(EmailInUseError);
    await expect(emails.rename(id, 'owner@local')).rejects.toBeInstanceOf(EmailInUseError);
    await db.sql`INSERT INTO push_tokens (user_email, device_id, expo_token) VALUES ('third@example.com', 'phone', 'other')`;
    await expect(emails.rename(id, 'third@example.com')).rejects.toThrow();
    expect((await db.sql`SELECT email FROM users WHERE id = ${id}`)[0]?.email).toBe('first@example.com');
    expect(await emails.resolveOwnerEmail('first@example.com')).toBeNull();
    expect((await db.sql`SELECT owner_email FROM recurring_jobs`)[0]?.owner_email).toBe('first@example.com');
    const adminRename = await app.inject({ method: 'PATCH', url: `/api/admin/users/${second!.id}/email`, payload: { email: 'second-new@example.com' } });
    expect(adminRename.statusCode).toBe(200);
    expect((await db.sql`SELECT user_id FROM user_identities WHERE provider = 'password'`)[0]?.user_id).toBe(id);
    await app.close();
  });

  it("does not recreate the renamed owner in either installer", async () => {
    const shell = readFileSync(new URL("../../install/install.sh", import.meta.url), "utf8");
    const windows = readFileSync(new URL("../../install/windows/database.mjs", import.meta.url), "utf8");
    const shellSql = shell.match(/<<'SQL'\n(INSERT INTO users \(email, display_name, is_admin\)[\s\S]*?)\nSQL/)?.[1];
    const windowsLiteral = windows.match(/input: ("INSERT INTO users \(email, display_name, is_admin\).*?"),/)?.[1];
    expect(shellSql).toBeTruthy();
    expect(windowsLiteral).toBeTruthy();
    for (const statement of [shellSql!, JSON.parse(windowsLiteral!) as string]) {
      await db.sql.unsafe(statement.replaceAll(":'owner'", "'owner@local'").replaceAll(":'display_name'", "'Owner'"));
      expect(await db.sql`SELECT email FROM users WHERE email = 'owner@local'`).toHaveLength(0);
      expect((await db.sql`SELECT count(*)::int AS count FROM users WHERE id IN (SELECT user_id FROM user_identities WHERE provider = 'password' AND subject = 'installation-owner')`)[0]?.count).toBe(1);
    }
  });
});
