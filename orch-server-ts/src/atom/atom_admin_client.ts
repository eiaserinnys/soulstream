import { z } from "zod";

const status = z.object({
  version: z.literal(1),
  oidc_issuer: z.string().url().nullable(),
});

const branch = z.object({
  id: z.string().uuid(),
  parent_node_id: z.string().uuid().nullable(),
  title: z.string(),
  has_children: z.union([z.boolean(), z.literal(0), z.literal(1)]).transform(value => value === true || value === 1),
});

const person = z.object({
  id: z.string().uuid(),
  email: z.string(),
  role: z.enum(["admin", "editor", "viewer"]),
  access_scope: z.enum(["all", "branches"]),
  is_active: z.boolean(),
  identities: z.array(z.object({
    issuer: z.string(),
    subject: z.string(),
    confirmed: z.boolean(),
  })),
});

const accessPeople = z.array(z.object({
  id: z.string().uuid(),
  identities: z.array(z.object({ issuer: z.string(), subject: z.string() })),
}));

const grant = z.object({
  id: z.string().uuid(),
  node_id: z.string().uuid(),
  user_id: z.string().uuid().nullable(),
  group_id: z.string().uuid().nullable(),
  key_id: z.string().uuid().nullable(),
  everyone: z.boolean(),
  level: z.enum(["none", "read", "write"]),
  source: z.enum(["manual", "api"]),
});

const agentKey = z.object({
  access_scope: z.enum(["all", "branches"]).optional(),
  owner_user_id: z.string().uuid().nullish(),
  id: z.string().uuid(),
  agent_id: z.string(),
  name: z.string().nullable(),
  is_active: z.boolean(),
  api_managed: z.boolean(),
});
const issuedKey = agentKey.extend({ secret: z.string().min(1) });
export type AtomAgentKey = z.infer<typeof agentKey>;

const branchConcurrency = 4;
const branchDeadlineMs = 10_000;

type Branch = z.infer<typeof branch>;
type BranchChoice = { id: string; title: string; label: string; ancestorIds: string[] };

export class AtomAdminError extends Error {
  constructor(readonly reason: "refused" | "unavailable" | "disconnected") {
    super(reason);
  }
}

export function createAtomAdminClient(
  serverUrl: string,
  readKey: () => Promise<string | undefined>,
) {
  async function read<T>(
    path: string, schema: z.ZodType<T>, candidate?: string, signal = AbortSignal.timeout(5_000),
    write?: { method: "POST" | "PATCH" | "PUT" | "DELETE"; body?: object },
  ): Promise<T> {
    const key = candidate ?? await readKey();
    if (!key) throw new AtomAdminError("disconnected");

    try {
      const base = new URL(serverUrl);
      base.pathname = base.pathname.replace(/\/+$/, "") + "/";
      const response = await fetch(new URL(`api/admin/v1/${path}`, base), {
        headers: { Authorization: `Bearer ${key}`, ...(write?.body && { "Content-Type": "application/json" }) },
        ...(write && { method: write.method, body: JSON.stringify(write.body) }),
        redirect: "error",
        signal,
      });
      if (response.status === 401 || response.status === 403 || (write?.method === "PATCH" && response.status === 409)) {
        throw new AtomAdminError("refused");
      }
      if (!response.ok) throw new AtomAdminError("unavailable");
      const payload = schema.parse(response.status === 204 ? undefined : await response.json());
      if (JSON.stringify(payload)?.includes(key)) throw new AtomAdminError("unavailable");
      return payload;
    } catch (error) {
      if (error instanceof AtomAdminError) throw error;
      throw new AtomAdminError("unavailable");
    }
  }

  const send = <T>(method: "POST" | "PATCH" | "PUT", path: string, schema: z.ZodType<T>, body: object) =>
    read(path, schema, undefined, undefined, { method, body });

  const list = (parent?: string, signal?: AbortSignal) =>
    read(parent ? `nodes?parent=${encodeURIComponent(parent)}` : "nodes", z.array(branch), undefined, signal);

  function choice(node: Branch, parent?: BranchChoice): BranchChoice {
    return {
      id: node.id,
      title: node.title,
      label: parent ? `${parent.label} / ${node.title}` : node.title,
      ancestorIds: parent ? [...parent.ancestorIds, parent.id] : [],
    };
  }

  return {
    cardAccess: (card_ids: string[]) => send("POST", "card-access", z.object({
      cards: z.array(z.object({ card_id: z.string().uuid(), found: z.boolean() })),
      readers: accessPeople, writers: accessPeople,
    }), { card_ids }),
    people: () => read("people", z.array(person)),
    groups: () => read("groups", z.array(z.object({ id: z.string().uuid(), members: z.array(z.string().uuid()) }))),
    removeGrant: (id: string) => read("grants/" + id, z.undefined(), undefined, undefined, { method: "DELETE" }),
    grants: () => read("grants", z.array(grant)),
    grantWrite: (node_id: string, subject_id: string) =>
      send("PUT", "grants", z.undefined(), { node_id, subject: "user", subject_id, level: "write" }),
    keys: () => read("keys", z.array(agentKey)),
    /** The new key opens nothing until permissions are applied. */
    createPersonKey: (agent_id: string, owner_user_id: string) =>
      send("POST", "keys", issuedKey, { agent_id, name: agent_id, owner_user_id, scope: "write" }),
    enablePersonKey: (id: string) => send("PATCH", `keys/${id}`, agentKey, { is_active: true }),
    createKey: (agent_id: string, name: string) =>
      send("POST", "keys", issuedKey, { agent_id, name, scope: "write", access_scope: "branches" }),
    reissueKey: (id: string) => send("POST", `keys/${id}/reissue`, issuedKey, {}),
    setPersonActive: (id: string, is_active: boolean, admin?: boolean) =>
      send("PATCH", `people/${id}`, z.object({ id: z.literal(id), is_active: z.literal(is_active) }), {
        is_active,
        ...(is_active && { role: admin ? "admin" : "editor", access_scope: "branches" }),
      }),
    setKeyActive: (id: string, is_active: boolean, admin?: boolean) => send("PATCH", `keys/${id}`, agentKey, {
      is_active, ...(is_active && { access_scope: admin ? "all" : "branches" }),
    }),
    turnOffKey: (id: string) => send("PATCH", `keys/${id}`, agentKey, { is_active: false }),
    status: (candidate?: string) => read("status", status, candidate),
    async branchTree(deadline = AbortSignal.timeout(branchDeadlineMs), strict = false) {
      const cancel = new AbortController();
      const signal = AbortSignal.any([deadline, cancel.signal]);
      const tree = new Map<string, BranchChoice>();
      const parents: (BranchChoice | undefined)[] = [undefined];
      try {
        for (let offset = 0; offset < parents.length;) {
          const batch = parents.slice(offset, offset + branchConcurrency);
          offset += batch.length;
          const children = await Promise.all(batch.map(parent =>
            list(parent?.id, AbortSignal.any([signal, AbortSignal.timeout(5_000)]))));
          for (const [index, nodes] of children.entries()) {
            const parent = batch[index];
            for (const node of nodes) {
              if (node.parent_node_id !== (parent?.id ?? null) || tree.has(node.id)) {
                if (strict) throw new AtomAdminError("unavailable");
                continue;
              }
              const branch = choice(node, parent);
              tree.set(node.id, branch);
              if (node.has_children) parents.push(branch);
            }
          }
        }
        if (signal.aborted) throw new AtomAdminError("unavailable");
        return tree;
      } finally {
        cancel.abort();
      }
    },
    async branches(parent?: string) {
      return (await list(parent))
        .filter(node => node.parent_node_id === (parent ?? null))
        .map(node => ({ id: node.id, title: node.title, hasChildren: node.has_children }))
        .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    },
    async resolveBranch(id: string, ancestorIds: string[]) {
      let parent: BranchChoice | undefined;
      for (const nodeId of [...ancestorIds, id]) {
        const node = (await list(parent?.id)).find(node =>
          node.id === nodeId && node.parent_node_id === (parent?.id ?? null));
        if (!node) return undefined;
        parent = choice(node, parent);
      }
      return parent;
    },
  };
}
