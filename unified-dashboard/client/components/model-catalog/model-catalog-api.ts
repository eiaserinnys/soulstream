import { readServerError, ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";

export type ModelCatalogPayload = {
  value: Record<string, unknown> | null;
  version: number;
  source: "file" | "settings";
};

const endpoint = "/api/admin/settings/model-catalog";

async function send(request: typeof fetch, init: RequestInit): Promise<ModelCatalogPayload> {
  const response = await request(endpoint, { credentials: "same-origin", ...init });
  if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
  return await response.json() as ModelCatalogPayload;
}

export const readModelCatalog = (request: typeof fetch) => send(request, {});

export const writeModelCatalog = (request: typeof fetch, input: { value: unknown; expectedVersion: number }) =>
  send(request, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
