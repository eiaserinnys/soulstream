import { z } from "zod";
import { AtomAdminError } from "./atom_admin_client.js";
import type { readAtomPermissionSnapshot } from "./atom_permission_description.js";

type Description = Awaited<ReturnType<typeof readAtomPermissionSnapshot>>["description"];
const level = z.enum(["none", "read", "write"]);
const identity = z.object({
  subject: z.enum(["user", "key"]),
  id: z.string().optional(),
  email: z.string().optional(),
  agent_id: z.string().optional(),
  identity_subject: z.string().optional(),
});
const access = z.object({ node_id: z.string(), before: level, after: level });
export const permissionPreview = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  changes: identity.merge(access).extend({ direction: z.enum(["loss", "gain"]) }).array(),
  retained: identity.merge(access).extend({
    access: level, api_access_ends: z.boolean(), reasons: z.string().array(),
  }).array(),
  everyone: access.array(),
  shortfalls: identity.merge(access).extend({ requested: level, reason: z.string() }).array(),
  accounts: identity.extend({
    created: z.boolean(), takeover: z.boolean(), is_active: z.boolean().optional(),
    role_before: z.string().optional(), role_after: z.string().optional(),
  }).array(),
  problems: z.object({
    problem: z.string(), email: z.string().optional(), node_id: z.string().optional(),
    subject: z.string().optional(), principal: z.string().optional(), account_id: z.string().optional(),
    agent_id: z.string().optional(), can_take_over: z.boolean().optional(),
  }).array(),
});
export type PermissionPreview = z.infer<typeof permissionPreview>;

export class AtomPermissionError extends Error {
  constructor(readonly reason: "issuer_mismatch" | "sync_running" | "description_refused" | "apply_uncertain" |
    "shared_entry_missing" | "shared_entry_unsupported" | "key_switch_failed") {
    super(reason);
  }
}

export async function sendAtomPermissionDescription(
  serverUrl: string,
  key: string,
  description: Description,
  fingerprint?: string,
): Promise<{ state: "preview" | "applied" | "changed"; preview: PermissionPreview }> {
  const apply = fingerprint !== undefined;
  try {
    const base = new URL(serverUrl);
    base.pathname = base.pathname.replace(/\/+$/, "") + "/";
    const response = await fetch(new URL("api/admin/v1/permissions/" + (apply ? "apply" : "preview"), base), {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...description, ...(apply && { fingerprint }) }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 || response.status === 403) throw new AtomAdminError("refused");
    if (response.status === 400 || response.status === 409) {
      const payload = z.object({ error: z.string(), preview: z.unknown().optional() }).parse(await response.json());
      if (response.status === 409 && apply && payload.preview) {
        return { state: "changed", preview: checkedPreview(payload.preview, key) };
      }
      const reason = payload.error === "Another permission apply is running" ? "sync_running" :
        payload.error === "Issuer must match the configured issuer" ? "issuer_mismatch" : "description_refused";
      throw new AtomPermissionError(reason);
    }
    if (!response.ok) throw new AtomAdminError("unavailable");
    return { state: apply ? "applied" : "preview", preview: checkedPreview(await response.json(), key) };
  } catch (error) {
    if (error instanceof AtomPermissionError || (error instanceof AtomAdminError && error.reason === "refused")) throw error;
    if (apply) throw new AtomPermissionError("apply_uncertain");
    throw new AtomAdminError("unavailable");
  }
}

function checkedPreview(payload: unknown, key: string): PermissionPreview {
  const preview = permissionPreview.parse(payload);
  if (JSON.stringify(preview).includes(key)) throw new AtomAdminError("unavailable");
  return preview;
}
