import { readServerError, ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";

export type DefaultNodePayload = { value: { nodeId: string } | null; version: number };
export type IsolationPayload = { value: Record<string, unknown> | null; version: number };

const defaultNodeEndpoint = "/api/admin/settings/default-execution-node";
const isolationEndpoint = "/api/admin/settings/session-isolation";

async function send<T>(request: typeof fetch, endpoint: string, init: RequestInit): Promise<T> {
  const response = await request(endpoint, { credentials: "same-origin", ...init });
  if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
  return await response.json() as T;
}

const put = (input: { value: unknown; expectedVersion: number }): RequestInit =>
  ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });

export const readDefaultNode = (request: typeof fetch) => send<DefaultNodePayload>(request, defaultNodeEndpoint, {});

export const writeDefaultNode = (request: typeof fetch, input: { value: { nodeId: string }; expectedVersion: number }) =>
  send<DefaultNodePayload>(request, defaultNodeEndpoint, put(input));

export const readIsolation = (request: typeof fetch) => send<IsolationPayload>(request, isolationEndpoint, {});

export const writeIsolation = (request: typeof fetch, input: { value: unknown; expectedVersion: number }) =>
  send<IsolationPayload>(request, isolationEndpoint, put(input));

export const serverMessage = (error: unknown, fallback: string) =>
  error instanceof ServerHttpError ? error.failure.message ?? fallback : fallback;
