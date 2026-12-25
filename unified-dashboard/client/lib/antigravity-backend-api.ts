import type { useTranslation } from "react-i18next";

const ENDPOINT = "/api/admin/settings/antigravity-backend";

export type AntigravityBackendPayload = {
  value: { enabled: boolean; acknowledged_at?: string };
  version: number;
  source: "default" | "settings";
};

export class AntigravityBackendRequestError extends Error {
  constructor(readonly status: number, readonly denied = false) {
    super(`HTTP ${status}`);
    this.name = "AntigravityBackendRequestError";
  }
}

async function send(request: typeof fetch, method: "GET" | "PUT", body?: unknown): Promise<AntigravityBackendPayload> {
  const response = await request(ENDPOINT, {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new AntigravityBackendRequestError(response.status, response.status === 403 && (await response.json().catch(() => null))?.code === "BACKEND_SETUP_DENIED");
  return await response.json() as AntigravityBackendPayload;
}

export const getAntigravityBackend = (request: typeof fetch) =>
  send(request, "GET");

export type AntigravityBackendWrite = { enabled: true; acknowledgement: string } | { enabled: false };

export const putAntigravityBackend = (request: typeof fetch, value: AntigravityBackendWrite, expectedVersion: number) =>
  send(request, "PUT", { value, expectedVersion });

export function formatAntigravitySaveError(error: unknown, t: ReturnType<typeof useTranslation>["t"]): string {
  if (error instanceof AntigravityBackendRequestError) {
    if (error.denied) return t("accounts.access.revoked");
    return error.status === 409
      ? t("accounts.antigravity.conflict")
      : t("accounts.antigravity.saveError", { status: error.status });
  }
  return error instanceof Error ? error.message : String(error);
}
