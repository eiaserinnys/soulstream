import { z } from "zod";

const status = z.object({
  version: z.literal(1),
  oidc_issuer: z.string().url().nullable(),
});

const branch = z.object({
  id: z.string().uuid(),
  parent_node_id: z.string().uuid().nullable(),
  title: z.string(),
  has_children: z.boolean(),
});

type Branch = z.infer<typeof branch>;
type BranchChoice = { id: string; label: string; ancestorIds: string[] };

export class AtomAdminError extends Error {
  constructor(readonly reason: "refused" | "unavailable" | "disconnected") {
    super(reason);
  }
}

export function createAtomAdminClient(
  serverUrl: string,
  readKey: () => Promise<string | undefined>,
) {
  async function read<T>(path: string, schema: z.ZodType<T>, candidate?: string, signal = AbortSignal.timeout(5_000)): Promise<T> {
    const key = candidate ?? await readKey();
    if (!key) throw new AtomAdminError("disconnected");

    try {
      const response = await fetch(new URL(`/api/admin/v1/${path}`, serverUrl), {
        headers: { Authorization: `Bearer ${key}` },
        redirect: "error",
        signal,
      });
      if (response.status === 401 || response.status === 403) {
        throw new AtomAdminError("refused");
      }
      if (!response.ok) throw new AtomAdminError("unavailable");
      const payload = schema.parse(await response.json());
      if (JSON.stringify(payload).includes(key)) throw new AtomAdminError("unavailable");
      return payload;
    } catch (error) {
      if (error instanceof AtomAdminError) throw error;
      throw new AtomAdminError("unavailable");
    }
  }

  const list = (parent?: string) =>
    read(parent ? `nodes?parent=${encodeURIComponent(parent)}` : "nodes", z.array(branch));

  function choice(node: Branch, parent?: BranchChoice): BranchChoice {
    return {
      id: node.id,
      label: parent ? `${parent.label} / ${node.title}` : node.title,
      ancestorIds: parent ? [...parent.ancestorIds, parent.id] : [],
    };
  }

  return {
    status: (candidate?: string) => read("status", status, candidate),
    async tree() {
      const pending: BranchChoice[] = [];
      const choices = new Map<string, BranchChoice>();
      function add(nodes: Branch[], parent?: BranchChoice) {
        for (const node of nodes) {
          if (node.parent_node_id !== (parent?.id ?? null) || choices.has(node.id)) continue;
          const entry = choice(node, parent);
          choices.set(node.id, entry);
          if (node.has_children) pending.push(entry);
        }
      }
      add(await list());
      // Each request has its own timeout. Limit parallel reads without imposing
      // a single deadline on the whole tree.
      while (pending.length > 0) {
        await Promise.all(pending.splice(0, 8).map(async parent => add(await list(parent.id), parent)));
      }
      return [...choices.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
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
