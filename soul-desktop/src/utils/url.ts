import { invoke } from "@tauri-apps/api/core";
import { translate } from "../i18n";

/**
 * Normalize user input to a valid HTTP(S) URL.
 * - Preserves an explicit `http://` or `https://` scheme
 * - Prepends `https://` if no scheme is present
 * - Validates URL structure
 * @throws if the resulting URL is invalid
 */
export function normalizeUrl(input: string): string {
  let cleaned = input.trim();
  const fullUrl = cleaned.startsWith("https://") || cleaned.startsWith("http://")
    ? cleaned
    : `https://${cleaned}`;
  new URL(fullUrl); // throws TypeError if invalid
  return fullUrl;
}

/** Result of the Rust `check_server` command (`src-tauri/src/server_check.rs`). */
export type ServerCheckResult =
  | { kind: "ok" }
  | { kind: "unreachable" }
  | { kind: "http_status"; status: number }
  | { kind: "not_soulstream" };

export class ServerCheckError extends Error {}

export function describeServerCheck(
  url: string,
  result: ServerCheckResult,
): string | null {
  switch (result.kind) {
    case "ok":
      return null;
    case "unreachable":
      return translate("desktop.server.unreachable", { url });
    case "http_status":
      return translate("desktop.server.httpStatus", { url, status: result.status });
    case "not_soulstream":
      return translate("desktop.server.notSoulstream", { url });
  }
}

/** Message to show for an error thrown while checking or entering a server. */
export function describeError(error: unknown): string {
  if (error instanceof ServerCheckError) return error.message;
  return translate("desktop.server.prepareFailed", { error: String(error) });
}

/**
 * Whether the webview itself can reach `url`. no-cors HEAD: only network failure is
 * visible, not the HTTP status. The Rust check does not follow the OS proxy, so this
 * keeps users behind one from getting worse than before.
 */
async function webviewCanReach(url: string, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(url, {
      method: "HEAD",
      mode: "no-cors",
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Check that `url` is a Soulstream server.
 * The webview cannot read the status of a cross-origin response unless the server's
 * CORS allow-list contains the app origin, so the Rust `check_server` command calls
 * `GET /api/health` and classifies the answer. Only when Rust cannot connect
 * (`unreachable`) the webview gets one more chance with its own no-cors HEAD, and
 * a success there lets the user in without a server verdict. `http_status` and
 * `not_soulstream` are answers from a server and are never re-checked.
 * Worst case wait is 2 x `timeoutMs` (Rust, then webview).
 * @throws ServerCheckError with the user-facing message when the server is not usable
 */
export async function checkReachability(
  url: string,
  timeoutMs: number = 5000,
): Promise<void> {
  let result: ServerCheckResult;
  try {
    result = await invoke<ServerCheckResult>("check_server", {
      url,
      timeoutMs,
    });
  } catch (error) {
    throw new ServerCheckError(
      translate("desktop.server.checkFailed", { error: String(error) }),
    );
  }
  if (result.kind === "unreachable" && (await webviewCanReach(url, timeoutMs))) {
    return;
  }
  const message = describeServerCheck(url, result);
  if (message) throw new ServerCheckError(message);
}
