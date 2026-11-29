import type { useTranslation } from "react-i18next";
import { readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";
import { HttpResponseError } from "./http-response-error";

const deleteErrorKeys = new Map([
  ["SESSION_NOT_FOUND", "sessions.deleteErrorNotFound"],
  ["SESSION_DELETE_REJECTED", "sessions.deleteErrorRejected"],
  ["SESSION_DELETE_REQUIRES_STOP", "sessions.deleteErrorRequiresStop"],
  ["SESSION_DELETE_NODE_CONNECTING", "sessions.deleteErrorNodeConnecting"],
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
    throw new HttpResponseError(key ? t(key) : message ?? t("sessions.deleteErrorHttp", { status: failed.status }), failed.status);
  }
}
