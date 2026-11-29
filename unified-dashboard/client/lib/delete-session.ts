import type { useTranslation } from "react-i18next";
import { readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";
import { HttpResponseError } from "./http-response-error";

const deleteErrorKeys = new Map([
  ["SESSION_NOT_FOUND", "sessions.deleteError.notFound"],
  ["SESSION_DELETE_REJECTED", "sessions.deleteError.rejected"],
  ["SESSION_DELETE_REQUIRES_STOP", "sessions.deleteError.requiresStop"],
  ["SESSION_DELETE_NODE_CONNECTING", "sessions.deleteError.nodeConnecting"],
]);

export async function deleteSessions(sessionIds: string[], t: ReturnType<typeof useTranslation>["t"]): Promise<void> {
  const responses = await Promise.all(
    sessionIds.map((sessionId) =>
      fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
      }),
    ),
  );
  const failed = responses.find((response) => !response.ok);
  if (failed) {
    const { code, message } = readServerError(await failed.json().catch(() => null));
    const key = code === undefined ? undefined : deleteErrorKeys.get(code);
    throw new HttpResponseError(key ? t(key) : message ?? t("sessions.deleteError.http", { status: failed.status }), failed.status);
  }
}
