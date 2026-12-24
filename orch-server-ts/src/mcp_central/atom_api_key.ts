import { asRecord } from "@soulstream/wire-schema/json-record";

import { SECRET_NAME_PATTERN, SECRET_REF_PATTERN } from "./secret_refs.js";
import { createServerStore } from "./server_store.js";
import type { Sql } from "./store_types.js";

export const ATOM_INSTRUCTION_SECRET_NAME = "atom-instruction-key";

export async function resolveAtomInstructionCredential(resolveSql?: () => Promise<Sql>) {
  if (!resolveSql) return { key: "", dedicated: false };
  try {
    const sql = await resolveSql();
    const [secret] = await sql<{ value: string }[]>`
      SELECT value FROM mcp_secrets WHERE name = ${ATOM_INSTRUCTION_SECRET_NAME}
    `;
    const key = secret?.value.trim();
    if (key) return { key, dedicated: true };
    return { key: await resolveAtomApiKey(sql), dedicated: false };
  } catch {
    return { key: "", dedicated: false };
  }
}

export async function resolveAtomApiKey(sql: Sql): Promise<string> {
  try {
    const server = await createServerStore().getServer(sql, "atom");
    if (!server) return "";
    const headers = asRecord(server.config.headers);
    const raw = headers?.["x-api-key"];
    if (typeof raw !== "string") return "";
    const references = [...raw.matchAll(SECRET_REF_PATTERN)];
    if (references.length === 0) return raw;
    if (references.some((match) => match[1] !== "secret" || match[2] === undefined || !SECRET_NAME_PATTERN.test(match[2]))) {
      return "";
    }
    const names = [...new Set(references.map((match) => match[2]!))];
    const rows = await sql<{ name: string; value: string }[]>`
      SELECT name, value FROM mcp_secrets WHERE name = ANY(${names})
    `;
    const secrets = new Map(rows.map((row) => [row.name, row.value]));
    if (names.some((name) => !secrets.has(name))) return "";
    return raw.replace(SECRET_REF_PATTERN, (match, kind: string, name: string) =>
      kind === "secret" ? secrets.get(name)! : match);
  } catch {
    return "";
  }
}
