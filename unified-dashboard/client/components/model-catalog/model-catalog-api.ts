import { readServerError, ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";

export type ModelCatalogPayload = {
  value: Record<string, unknown> | null;
  version: number;
  source: "file" | "settings";
};

export type DiscoveredModel = {
  id: string; label: string; backend: string; model: string;
  supported_efforts?: string[]; default_effort?: string; nodes: string[];
};

const endpoint = "/api/admin/settings/model-catalog";

async function send(request: typeof fetch, init: RequestInit): Promise<ModelCatalogPayload> {
  const response = await request(endpoint, { credentials: "same-origin", ...init });
  if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
  return await response.json() as ModelCatalogPayload;
}

export const readModelCatalog = (request: typeof fetch) => send(request, {});

export async function readDiscoveredModels(request: typeof fetch): Promise<DiscoveredModel[]> {
  const response = await request(`${endpoint}/discovered`, { credentials: "same-origin" });
  if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
  const data = await response.json() as { models?: DiscoveredModel[] };
  return data.models ?? [];
}

export const writeModelCatalog = (request: typeof fetch, input: { value: unknown; expectedVersion: number }) =>
  send(request, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
