import { recordChange } from "../audit/audit_writer.js";
import { invitationHash, type Invitations } from "./invitations.js";
import { Client } from "ldapts";
import { z } from "zod";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";

const attr = z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]*$/);
const value = z.string().trim().min(1);
export const directorySettings = z.object({
  config: z
    .object({
      enabled: z.boolean(),
      url: z.string(),
      base: z.string(),
      chain: z.boolean(),
      upn: attr,
      account: attr,
      subject: attr,
      mail: attr,
      memberOf: attr,
    })
    .refine((c) => !c.enabled || (/^ldaps:\/\/[a-zA-Z0-9.-]+(:\d+)?$/.test(c.url) && !!c.base.trim())),
  mappings: z.array(
    z.object({
      source_kind: z.enum(["ldap", "oidc"]),
      issuer: value,
      external_group: value,
      group_id: z.uuid(),
    }),
  ),
});
type Settings = z.infer<typeof directorySettings>;
const defaults = {
  enabled: false,
  url: "",
  base: "",
  chain: true,
  upn: "userPrincipalName",
  account: "sAMAccountName",
  subject: "objectGUID",
  mail: "mail",
  memberOf: "memberOf",
};

function escapeFilter(input: string) {
  return input.replace(/[\\()*\0]/g, (char) => "\\" + char.charCodeAt(0).toString(16).padStart(2, "0"));
}
interface Connection {
  bind(user: string, password: string): Promise<unknown>;
  search(
    base: string,
    options: { filter: string; attributes: string[]; explicitBufferAttributes?: string[] },
  ): Promise<{ searchEntries: Record<string, unknown>[] }>;
  unbind(): Promise<unknown>;
}
async function lookup(c: Settings["config"], username: string, password: string, client: Connection) {
  const domain = /^[^\\@]+\\([^\\@]+)$/.exec(username);
  const simple = !c.chain && /^[a-zA-Z0-9._-]+$/.test(username);
  if (!simple && !domain && !/^[^\\@]+@[^\\@]+$/.test(username)) return null;
  try {
    await client.bind(simple ? c.account + "=" + username + "," + c.base : username, password);
    const result = await client.search(c.base, {
      filter: "(" + (domain || simple ? c.account : c.upn) + "=" + escapeFilter(domain?.[1] ?? username) + ")",
      attributes: [c.subject, c.mail, c.memberOf],
      explicitBufferAttributes: [c.subject],
    });
    if (result.searchEntries.length !== 1) return null;
    const entry = result.searchEntries[0]!;
    const id = entry[c.subject],
      address = entry[c.mail],
      direct = entry[c.memberOf];
    const subject = Buffer.isBuffer(id) ? id.toString("base64") : id;
    if (
      typeof subject !== "string" ||
      !subject ||
      typeof address !== "string" ||
      !address.trim() ||
      typeof entry.dn !== "string"
    )
      return null;
    // A trusted domain may have a different user with the same short name.
    // Verify the DN returned by the local base search before using its email.
    if (domain) await client.bind(entry.dn, password);
    const groups = Array.isArray(direct) ? direct.map(String) : typeof direct === "string" ? [direct] : [];
    if (c.chain) {
      const nested = await client.search(c.base, {
        filter: "(member:1.2.840.113556.1.4.1941:=" + escapeFilter(entry.dn) + ")",
        attributes: ["dn"],
      });
      for (const group of nested.searchEntries) groups.push(String(group.dn));
    }
    return { subject, email: address.trim().toLowerCase(), groups };
  } finally {
    await client.unbind();
  }
}

export function createDirectory(
  resolver: LiveDbSqlResolver,
  connect: (url: string) => Connection = (url) =>
    new Client({ url, timeout: 10000, connectTimeout: 5000, tlsOptions: { rejectUnauthorized: true } }),
  invitations?: Invitations,
  agentOwnerAccessChange?: import("../admin/agent_owner_access_change.js").AgentOwnerAccessChange,
) {
  async function config() {
    const sql = await resolver.resolveSql();
    const [row] = await sql`SELECT config FROM ldap_config`;
    return row ? directorySettings.shape.config.parse(row.config) : defaults;
  }
  async function sync(email: string, kind: "ldap" | "oidc", issuer: string, groups: string[]) {
    const sql = await resolver.resolveSql();
    if (!sql.begin) throw Error("Transactions required");
    const change = await sql.begin(tx => syncInTransaction(tx, email, kind, issuer, groups));
    if (change) await agentOwnerAccessChange?.apply(sql, change);
  }
  async function syncInTransaction(tx: import("../runtime/live_db_sql.js").LivePostgresSql, email: string, kind: "ldap" | "oidc", issuer: string, groups: string[]) {
    const [user] = await tx`SELECT id FROM users WHERE email=${email} AND disabled=false FOR UPDATE`;
    if (!user) throw Error("Inactive account");
    const before = await agentOwnerAccessChange?.snapshot(tx, String(user.id));
    await tx`DELETE FROM directory_matches d USING directory_group_mappings m
      WHERE d.mapping_id=m.id AND d.user_id=${user.id} AND m.source_kind=${kind} AND m.issuer=${issuer}`;
    await tx`INSERT INTO directory_matches(user_id,mapping_id)
      SELECT ${user.id},id FROM directory_group_mappings WHERE source_kind=${kind} AND issuer=${issuer}
      AND external_group IN (SELECT jsonb_array_elements_text(${tx.json(groups)}::jsonb))`;
    await tx`DELETE FROM group_members g WHERE user_id=${user.id} AND source='directory'
      AND NOT EXISTS (SELECT FROM directory_matches d JOIN directory_group_mappings m ON m.id=d.mapping_id
        WHERE d.user_id=g.user_id AND m.group_id=g.group_id)`;
    await tx`INSERT INTO group_members(user_id,group_id,source)
      SELECT d.user_id,m.group_id,'directory' FROM directory_matches d JOIN directory_group_mappings m ON m.id=d.mapping_id
      WHERE d.user_id=${user.id} ON CONFLICT DO NOTHING`;
    await recordChange(tx, { action: "directory.group_mapping.apply", channel: "web", userId: String(user.id) });
    return before && await agentOwnerAccessChange?.compare(tx, before);
  }
  return {
    config,
    sync,
    async read() {
      const sql = await resolver.resolveSql();
      return {
        config: await config(),
        groups: await sql`SELECT id,name FROM groups ORDER BY name`,
        mappings: await sql`SELECT * FROM directory_group_mappings ORDER BY source_kind,external_group`,
      };
    },
    async save({ config: c, mappings }: Settings, actor?: string) {
      const sql = await resolver.resolveSql();
      if (!sql.begin) throw Error("Transactions required");
      await sql.begin(async (tx) => {
        await tx`INSERT INTO ldap_config(config) VALUES (${tx.json(c)}) ON CONFLICT(singleton) DO UPDATE SET config=excluded.config`;
        await tx`DELETE FROM directory_group_mappings m WHERE NOT EXISTS
          (SELECT FROM jsonb_populate_recordset(NULL::directory_group_mappings,${tx.json(mappings)}) r
           WHERE (m.source_kind,m.issuer,m.external_group,m.group_id)=(r.source_kind,r.issuer,r.external_group,r.group_id))`;
        for (const m of mappings) await tx`INSERT INTO directory_group_mappings ${tx(m)} ON CONFLICT DO NOTHING`;
        const [user] = actor ? await tx`SELECT id FROM users WHERE email = ${actor}` : [];
        await recordChange(tx, {
          action: "directory.settings.save", channel: actor ? "web" : "system",
          userId: user ? String(user.id) : undefined,
        });
      });
    },
    async login(username: string, password: string, invitation?: string) {
      const c = await config();
      if (!c.enabled || password.includes("\0") || !password || !username || username.includes("\0")) return null;
      const found = await lookup(c, username, password, connect(c.url)).catch(() => null);
      if (!found) return null;
      if (invitation !== undefined) return await invitations?.accept(invitationHash(invitation), "ldap", c.url, found.subject, found.email, true) ?? null;
      const sql = await resolver.resolveSql();
      if (!sql.begin) throw Error("Transactions required");
      const login = await sql.begin(async tx => {
        const [account] =
          await tx`INSERT INTO user_identities(user_id,provider,issuer,subject,email_at_link,last_login_at)
          SELECT id,'ldap',${c.url},${found.subject},email,NOW() FROM users WHERE email=${found.email} AND disabled=false
          ON CONFLICT(provider,issuer,subject) DO UPDATE SET last_login_at=NOW()
          WHERE user_identities.user_id=excluded.user_id RETURNING user_id`;
        if (!account) return null;
        const change = await syncInTransaction(tx, found.email, "ldap", c.url, found.groups);
        await recordChange(tx, { action: "auth.sign_in.ldap", channel: "web", userId: String(account.user_id) }, "sign_in");
        return { email: found.email, change };
      });
      if (login?.change) await agentOwnerAccessChange?.apply(sql, login.change);
      return login?.email ?? null;
    },
  };
}
