import { errorResult, jsonResult, settingsApiTools } from "@soulstream/mcp-contract";
import type { McpToolHandler } from "./types.js";

export const settingsApiHandlers = {
  call_settings_api: async (options, args, context) => {
    if (context.principal !== "internal" || !context.callerSessionId?.trim()) return errorResult("A trusted caller session is required");
    if (!options.app) return errorResult("Settings API is unavailable");
    const owner = await options.resolveSessionOwner?.(context.callerSessionId.trim());
    if (owner?.team && !owner.ownerEmail) return errorResult("One person must ask for this action.");
    if (owner?.access?.restricted !== false) return errorResult("Admin access required");
    const path = args.path as string;
    const pathname = path.split("?", 1)[0]!;
    let decoded: string;
    try { decoded = decodeURIComponent(pathname); } catch { return errorResult("Invalid settings API path"); }
    const normalized = new URL(path, "http://localhost").pathname;
    const allowed = pathname.startsWith("/api/admin/") || pathname.startsWith("/api/settings/")
      || (pathname.startsWith("/api/mcp/") && !/^\/api\/mcp\/host(?:\/|$)/.test(decoded))
      || /^\/api\/nodes\/[^/]+\/(?:agent-logins|git)(?:\/|$)/.test(pathname)
      || /^\/api\/agent-profiles(?:\/|$)/.test(pathname);
    if (!allowed || pathname !== normalized || pathname.includes("//") || decoded.includes("//")
      || decoded.includes("..") || decoded.includes("\\") || path.includes("#")) return errorResult("Settings API path is not allowed");
    const response = await options.app.inject({ method: args.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: path,
      headers: { authorization: `Bearer ${options.authBearerToken}`, "x-soulstream-agent-session-id": context.callerSessionId.trim(), ...(args.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(args.body === undefined ? {} : { payload: JSON.stringify(args.body) }) });
    let body: unknown = response.body;
    try { body = JSON.parse(response.body); } catch {}
    const result = jsonResult({ status: response.statusCode, body });
    return response.statusCode >= 400 ? { ...result, isError: true } : result;
  },
} satisfies Record<keyof typeof settingsApiTools, McpToolHandler>;
