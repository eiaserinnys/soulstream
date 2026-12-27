import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { createSandboxSessionMcpToken } from "@soulstream/mcp-contract";
import { expect, it, vi } from "vitest";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import { skillHandlers } from "../src/mcp/skill_handlers.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createAtomAutoSync } from "../src/atom/atom_auto_sync.js";
import * as branches from "../src/atom/atom_skill_branches.js";

it("keeps personal skills inside a single private run", async () => {
  const db = await openIsolatedPostgres(),
    { sql } = db,
    app = Fastify();
  try {
    const [alice, bob] = await sql<
      { id: string }[]
    >`INSERT INTO users(email,display_name) VALUES ('alice@test.local','A/Lice'),('bob@test.local','Bob') RETURNING id`;
    const a = alice!.id,
      b = bob!.id,
      root = randomUUID(),
      guide = randomUUID(),
      broken = randomUUID(),
      shared = randomUUID(),
      entry = randomUUID(),
      catalog = randomUUID(),
      domain = randomUUID();
    await sql`INSERT INTO atom_connection(server_url,admin_key) VALUES ('https://atom.test','admin')`;
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${a})`;
    await sql`INSERT INTO sessions(session_id,agent_id,folder_id,created_by_user_id,registered_starter_user_id) VALUES ('11111111-1111-4111-8111-111111111111','agent','private',${a},${a}),('bob','agent','private',${b},${b})`;
    const issuer = "https://issuer.test",
      person = randomUUID(),
      key = "SECRET-" + randomUUID(),
      logs = vi.fn(),
      relevance = vi.fn();
    const ensure = vi.spyOn(branches, "ensureAtomSkillBranch").mockImplementation(async (_, id) => {
      if (id === b) return { reason: "no_account" };
      await sql`INSERT INTO atom_skill_branches(atom_node_id,user_id) VALUES (${root},${a}) ON CONFLICT DO NOTHING`;
      return { nodeId: root };
    });
    let calls = 0,
      fail = false,
      failBody = false;
    const otherServer = randomUUID();
    const bodies: Record<string, string> = {
      private: "hidden words\n\x60\x60\x60link\ncall: form\n\x60\x60\x60",
      slash: "slash body",
      links: "\x60\x60\x60link\ninclude: shared\n\x60\x60\x60\n\x60\x60\x60link\ninclude: private\n\x60\x60\x60",
      form: "description: sample\nbody_node_id: " + guide,
      [guide]: "second body",
      shared: "shadow",
    };
    const keys: unknown[] = [];
    vi.stubGlobal("fetch", async (target: string, opts: RequestInit) => {
      const url = new URL(target),
        body = JSON.parse(String(opts.body ?? "{}"));
      if (url.hostname !== "atom.test") {
        relevance(body);
        return Response.json({ answers: { shared: { score: 3 } } });
      }
      if (url.pathname.endsWith("/people"))
        return Response.json([
          {
            id: person,
            email: "alice@test.local",
            role: "viewer",
            access_scope: "branches",
            is_active: true,
            identities: [{ subject: a, issuer, confirmed: true }],
          },
        ]);
      if (url.pathname.endsWith("/keys")) {
        if (!opts.method) return Response.json(keys);
        const row = { ...body, id: randomUUID(), secret: key, api_managed: true, is_active: true };
        keys.push(row);
        return Response.json(row);
      }
      if (
        url.pathname !== "/mcp" ||
        new Headers(opts.headers).get("x-api-key") !== key ||
        body.params.name !== "compile_subtree"
      )
        return new Response(null, { status: 403 });
      calls++;
      const { node_id: id, titles_only } = body.params.arguments;
      const text =
        titles_only && id === root
          ? ["private", "links", "form", "shared", "dup", "dup", "pr", "CI/CD notes"]
              .map(
                (n) =>
                  "  ├── " + n + " <!-- node:" + (n === "CI/CD notes" ? "slash" : n) + " card:c depth:1 chars:12 -->",
              )
              .join("\n")
          : "" + bodies[id];
      const isError = fail || id === otherServer || (failBody && !titles_only);
      return Response.json({ result: { isError, content: [{ type: "text", text }] } });
    });
    const atom = {
      sql: async () => sql,
      issuer,
      config: async () => ({ atom_enabled: true, atom_server_url: "https://atom.test" }),
      warn: logs,
    };
    const token = "worker-token";
    const options = {
      teamSearch: { sql, atom },
      skills: {
        enabled: true,
        serverUrl: "https://shared.test",
        apiKey: "shared",
        typesafeApiKey: "test",
        nodeId: catalog,
        catalogsNodeId: domain,
        logger: { warn: logs },
        httpClient: {
          post: async () => ({
            statusCode: 200,
            body: { result: { content: [{ text: JSON.stringify({ card: { version: 4 } }) }] } },
          }),
          get: async ({ url }: { url: string }) => ({
            statusCode: 200,
            body: {
              nodes: [
                { id: broken, child_count: 0 },
                { id: shared, child_count: 0 },
              ],
              markdown: url.includes(catalog)
                ? "## shared <!-- node:" +
                  entry +
                  " -->\ndescription: example\nbody_node_id: " +
                  shared +
                  "\n## broken <!-- node:" +
                  entry +
                  " -->\ndescription: example\nbody_node_id: " +
                  broken
                : url.includes(broken)
                  ? "\x60\x60\x60link\ninclude: private\n\x60\x60\x60"
                  : url.includes(domain)
                    ? "# Domains"
                    : "common text\n\x60\x60\x60link\ncall: private\n\x60\x60\x60",
            },
          }),
        },
      },
      authBearerToken: token,
      nodeCredentials: { resolve: () => ({ node_id: "local" }) },
      cluster: {
        readSession: async () => ({ node_id: "local", agent_id: "agent", status: "running" }),
        centralAgentProfiles: { repository: { get: async () => ({}) } },
      },
      resolveSessionOwner: async () => ({
        ownerEmail: "alice@test.local",
        access: { restricted: true, allowedFolderIds: ["private"] },
      }),
      cards: {},
    } as unknown as McpHostOptions;
    registerMcpHostRoutes(app, options);
    const ctx = (callerSessionId: string) => ({ principal: "internal" as const, nodeId: "local", callerSessionId });
    const load = async (name: string, id = "11111111-1111-4111-8111-111111111111") => {
      const result = await skillHandlers.load_skill(options, { name }, ctx(id));
      expect(JSON.stringify(result)).not.toContain(key);
      return String(result.content[0]!.text);
    };
    const querySkills = async (query: string) =>
      (await skillHandlers.search_skills(options, { query }, ctx("11111111-1111-4111-8111-111111111111")))
        .structuredContent;
    const expectRanked = async (query: string) => {
      const beforeRank = relevance.mock.calls.length;
      const result = await querySkills(query);
      expect(relevance).toHaveBeenCalledTimes(beforeRank + 1);
      expect(result).toMatchObject({
        mode: "ranked",
        matches: [
          { name: "shared", score: 1 },
          { name: "broken", score: 0 },
        ],
      });
      expect(result).not.toHaveProperty("personal_matches");
    };
    const full = "A/Lice/private";
    const sync = createAtomAutoSync(atom as unknown as Parameters<typeof createAtomAutoSync>[0]);
    sync.start();
    await sync.stop();
    expect(ensure).not.toHaveBeenCalled();
    expect(await load(full)).toContain("Skill not found");
    await expectRanked("CI/CD deploy");
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test') ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value`;
    const off = createAtomAutoSync(atom as unknown as Parameters<typeof createAtomAutoSync>[0]);
    off.start();
    await off.stop();
    expect(ensure).not.toHaveBeenCalled();
    expect(await load(full)).toContain("hidden words");
    expect(ensure).toHaveBeenCalledWith(expect.anything(), a);
    ensure.mockClear();
    await sql`UPDATE atom_connection SET auto_sync=true`;
    const on = createAtomAutoSync(atom as unknown as Parameters<typeof createAtomAutoSync>[0]);
    on.start();
    await on.stop();
    expect(ensure).toHaveBeenCalledWith(expect.anything(), a);
    await expectRanked("CI/CD deploy");
    await expectRanked("prepare release");
    await expectRanked("private notes for today");
    await expectRanked("lice");
    expect(await querySkills("CI/CD")).toMatchObject({ mode: "ranked", personal_matches: ["A/Lice/CI/CD notes"] });
    const beforePersonal = relevance.mock.calls.length;
    for (const query of ["A/Lice/priv", "ALICE@test.local/priv"]) {
      expect(await querySkills(query)).toMatchObject({ mode: "lexical", personal_matches: [full] });
    }
    expect(await querySkills("A/Lice/dup")).not.toHaveProperty("personal_matches");
    fail = true;
    expect(await querySkills("alice@test.local/private")).toMatchObject({ mode: "lexical" });
    fail = false;
    failBody = true;
    expect(await load("private")).toContain("Atom availability");
    failBody = false;
    await sql`INSERT INTO atom_skill_branches(atom_node_id,user_id) VALUES (${otherServer},${a})`;
    ensure.mockClear();
    expect(await querySkills("private")).toMatchObject({ personal_matches: [full] });
    expect(await load("private")).toContain("hidden words");
    expect(ensure).not.toHaveBeenCalled();
    for (const query of ["private", full, "ALICE@test.local/private"]) {
      expect(await querySkills(query)).toMatchObject({ personal_matches: [full] });
    }
    expect(relevance).toHaveBeenCalledTimes(beforePersonal);
    expect(await load("A/Lice/CI/CD notes")).toContain("slash body");
    const first = await load("a/lice/private");
    expect(first).toContain("hidden words");
    expect(first).not.toMatch(/body_version|entry_version/);
    const count = calls;
    expect(await load(full, "bob")).toContain("Skill not found");
    expect(await load("shared")).toContain("common text");
    expect(await load("broken")).toContain("필수 include");
    expect(calls).toBe(count);
    expect(await load("private")).toContain("hidden words");
    expect(calls).toBeGreaterThan(count);
    expect(await load("ALICE@test.local/form")).toContain("second body");
    expect(await load("dup")).toContain("duplicate");
    const links = await load("links");
    expect(links).toContain("common text");
    expect(links).toContain("missing_call");
    expect(links).toContain("링크: call form");
    expect(links).toContain("hidden words");
    expect(links).not.toContain("undefined");
    const sandbox = await app.inject({
      method: "POST",
      url: "/api/mcp/host/load_skill",
      headers: {
        authorization: "Bearer " + token,
        "x-soulstream-node-id": "local",
        "x-soulstream-session-authorization":
          "Bearer " + createSandboxSessionMcpToken("11111111-1111-4111-8111-111111111111", token),
      },
      payload: {
        args: { name: full },
        context: { principal: "internal", node_id: "local", caller_session_id: "11111111-1111-4111-8111-111111111111" },
      },
    });
    expect(sandbox.body).toContain("hidden words");
    const search = async (id: string) =>
      JSON.stringify(await skillHandlers.search_skills(options, { query: "private" }, ctx(id)));
    expect(await search("11111111-1111-4111-8111-111111111111")).toContain("personal_matches");
    expect(await search("bob")).not.toContain("personal_matches");
    expect(JSON.stringify([logs.mock.calls, relevance.mock.calls])).not.toMatch(
      /SECRET-|hidden words|A\/Lice\/private/,
    );
    fail = true;
    expect(await search("11111111-1111-4111-8111-111111111111")).not.toContain("personal_matches");
    ensure.mockResolvedValueOnce({ reason: "atom_write_required" });
    expect(await load(full)).toContain("retry");
    fail = false;
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids) VALUES ('session','11111111-1111-4111-8111-111111111111',ARRAY[${b}]::uuid[],'{}')`;

    const before = calls;
    expect(await load(full)).toContain("private run");
    await sql`DELETE FROM steering_launch_invokers WHERE launch_id='11111111-1111-4111-8111-111111111111'`;
    await sql`UPDATE sessions SET execution_registration_id='active' WHERE session_id='11111111-1111-4111-8111-111111111111'`;
    await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash) VALUES ('outside','11111111-1111-4111-8111-111111111111','outside','human_live_steer','external','fixture')`;
    await sql`INSERT INTO steering_active_turns(session_id,registration_id,turn_id,delivery_ids) VALUES ('11111111-1111-4111-8111-111111111111','active','turn',ARRAY['outside'])`;
    expect(await load(full)).toContain("private run");
    await sql`DELETE FROM steering_active_turns WHERE session_id='11111111-1111-4111-8111-111111111111'`;
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Viewer') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','private','view')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${b})`;
    expect(await load(full)).toContain("private folder");
    expect(calls).toBe(before);
    await sql`DELETE FROM role_assignments WHERE role_id=${role!.id}`;
    await sql`DELETE FROM atom_skill_branches WHERE user_id=${a}`;
    for (const reason of [
      "disconnected",
      "person_off",
      "unavailable",
      "instruction_key_required",
      "no_account",
      "atom_write_required",
      "parent_moved",
      "branch_moved",
      "parent_readable",
      "privacy_unknown",
    ]) {
      ensure.mockResolvedValueOnce({ reason });
      expect(await load(full)).toContain(reason === "atom_write_required" ? "Atom Admin" : "Admin");
    }
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await app.close();
    await db.cleanup();
  }
}, 30000);

it("backs off ineligible accounts, resets on server change and stops on installation errors", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    await sql`INSERT INTO users(email) VALUES ('first@test.local'),('second@test.local')`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test') ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value`;
    await sql`INSERT INTO atom_connection(server_url,admin_key,auto_sync) VALUES ('https://a.test','admin',true)`;
    let time = Date.now();
    let server = "https://a.test";
    const warn = vi.fn();
    const ensure = vi.spyOn(branches, "ensureAtomSkillBranch")
      .mockResolvedValueOnce({ reason: "no_account" })
      .mockResolvedValueOnce({ reason: "atom_write_required" })
      .mockResolvedValue({ reason: "privacy_unknown" });
    const sync = createAtomAutoSync({
      sql: async () => sql as unknown as LivePostgresSql,
      issuer: "https://issuer.test",
      warn,
      now: () => new Date(time),
      config: async () => ({ atom_enabled: true, atom_server_url: server }),
    });
    async function cycle() {
      sync.start();
      await sync.stop();
      time += 300_000;
    }
    await cycle();
    expect(ensure).toHaveBeenCalledTimes(2);
    await cycle();
    expect(ensure).toHaveBeenCalledTimes(2);
    server = "https://b.test";
    await sql`INSERT INTO atom_skill_branches(atom_node_id,user_id)
      SELECT gen_random_uuid(),id FROM users WHERE email IN ('first@test.local','second@test.local')`;
    await sql`UPDATE atom_connection SET server_url=${server}`;
    await cycle();
    expect(ensure).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("privacy_unknown"));
  } finally {
    vi.restoreAllMocks();
    await db.cleanup();
  }
});
