import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

function present(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export async function readCodexIdentity(home: string, env: NodeJS.ProcessEnv, apiKey?: string): Promise<string> {
  try {
    const raw = await readFile(join(home, "auth.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    });
    const auth = JSON.parse(raw);
    const key = [auth.OPENAI_API_KEY, auth.CODEX_API_KEY, env.OPENAI_API_KEY, env.CODEX_API_KEY, apiKey].some(
      present,
    );
    const token = auth.tokens?.id_token;
    if (!present(token)) return key ? "api-key" : "signed_out";
    if (key) return "unknown";
    // Local account label only. This payload never authenticates a request.
    const { sub } = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString());
    if (!present(sub)) return "signed_out";
    return (
      "oauth:" +
      createHash("sha256")
        .update("codex-oauth:" + sub + ":" + (auth.tokens.account_id ?? auth.account_id ?? ""))
        .digest("hex")
    );
  } catch {
    return "unknown";
  }
}
