import { z } from "zod";

const status = z.object({
  version: z.literal(1),
  oidc_issuer: z.string().url().nullable(),
});

const branches = z.array(z.object({
  id: z.string().uuid(),
  parent_node_id: z.string().uuid().nullable(),
  title: z.string(),
  has_children: z.boolean(),
}));

export class AtomAdminError extends Error {
  constructor(readonly reason: "refused" | "unavailable" | "disconnected") {
    super(reason);
  }
}

export function createAtomAdminClient(
  serverUrl: string,
  readKey: () => Promise<string | undefined>,
) {
  async function read<T>(path: string, schema: z.ZodType<T>, candidate?: string): Promise<T> {
    const key = candidate ?? await readKey();
    if (!key) throw new AtomAdminError("disconnected");

    try {
      const response = await fetch(new URL(`/api/admin/v1/${path}`, serverUrl), {
        headers: { Authorization: `Bearer ${key}` },
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 401 || response.status === 403) {
        throw new AtomAdminError("refused");
      }
      if (!response.ok) throw new AtomAdminError("unavailable");
      return schema.parse(await response.json());
    } catch (error) {
      if (error instanceof AtomAdminError) throw error;
      throw new AtomAdminError("unavailable");
    }
  }

  return {
    status: (candidate?: string) => read("status", status, candidate),
    branches: (parent?: string) =>
      read(parent ? `nodes?parent=${encodeURIComponent(parent)}` : "nodes", branches),
  };
}
