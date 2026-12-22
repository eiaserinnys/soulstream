import { createHash, timingSafeEqual } from "node:crypto";

import type { NodeCredentialResolver, NodePrincipal } from "../node_credentials/types.js";

export type ServiceBearerVerification =
  | {
      readonly ok: true;
      readonly developmentBypass?: boolean;
      readonly principal?: NodePrincipal;
    }
  | {
      readonly ok: false;
      readonly reason: "missing" | "malformed" | "invalid" | "not_configured";
      readonly statusCode: 401 | 503;
    };

export type ServiceBearerOptions = {
  readonly configuredToken: string;
  readonly environment?: string;
  /**
   * Node pairing credentials. `null` is explicit in tests and non-production
   * composition; production always passes the initialized credential store.
   */
  readonly nodeCredentials: NodeCredentialResolver | null;
};

type ParsedBearerAuthorization =
  | { readonly kind: "missing" }
  | { readonly kind: "malformed" }
  | { readonly kind: "bearer"; readonly token: string };

export function extractBearerToken(
  authorization: string | string[] | undefined,
): string | undefined {
  const parsed = parseBearerAuthorization(authorization);
  return parsed.kind === "bearer" ? parsed.token : undefined;
}

export function verifyServiceBearerAuthorization(
  authorization: string | string[] | undefined,
  options: ServiceBearerOptions,
): ServiceBearerVerification {
  const environment = options.environment ?? "production";
  if (options.configuredToken.length === 0) {
    return environment.toLowerCase() === "production"
      ? { ok: false, reason: "not_configured", statusCode: 503 }
      : { ok: true, developmentBypass: true };
  }

  const parsed = parseBearerAuthorization(authorization);
  if (parsed.kind === "missing") {
    return { ok: false, reason: "missing", statusCode: 401 };
  }
  if (parsed.kind === "malformed") {
    return { ok: false, reason: "malformed", statusCode: 401 };
  }
  if (constantTimeStringEqual(parsed.token, options.configuredToken)) {
    return { ok: true };
  }
  const principal = options.nodeCredentials?.resolve(parsed.token) ?? null;
  if (principal !== null) {
    return { ok: true, principal };
  }
  return { ok: false, reason: "invalid", statusCode: 401 };
}

type FailedServiceBearerVerification = Extract<
  ServiceBearerVerification,
  { readonly ok: false }
>;

const SERVICE_BEARER_FAILURE_DETAILS: Record<
  FailedServiceBearerVerification["reason"],
  string
> = {
  not_configured: "Authentication not configured",
  missing: "Authorization header is required",
  malformed: "Bearer token format is invalid",
  invalid: "Invalid token",
};

export function serviceBearerFailure(
  verification: FailedServiceBearerVerification,
): { readonly ok: false; readonly statusCode: 401 | 503; readonly detail: string } {
  return {
    ok: false,
    statusCode: verification.statusCode,
    detail: SERVICE_BEARER_FAILURE_DETAILS[verification.reason],
  };
}

function parseBearerAuthorization(
  authorization: string | string[] | undefined,
): ParsedBearerAuthorization {
  const header = Array.isArray(authorization) ? authorization[0] : authorization;
  if (header === undefined) return { kind: "missing" };
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== "bearer") {
    return { kind: "malformed" };
  }
  return { kind: "bearer", token: parts[1] ?? "" };
}

function constantTimeStringEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left).digest();
  const rightDigest = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function isWorkerRequest(headers: import("node:http").IncomingHttpHeaders, credential: ServiceBearerVerification) {
  const node = headers["x-soulstream-node-id"];
  return credential.ok && !credential.developmentBypass && headers["x-soulstream-agent-session-id"] === undefined
    && typeof node === "string" && node.trim() !== ""
    && (!credential.principal || credential.principal.node_id === node);
}

export function sessionCredentialMatchesNode(
  credential: ServiceBearerVerification,
  storedNode: unknown,
  localNode?: string | null,
  claimedNode?: unknown,
): boolean {
  if (!credential.ok || credential.developmentBypass || typeof storedNode !== "string" || !storedNode) return false;
  const authenticatedNode = credential.principal?.node_id ?? localNode ?? storedNode;
  return authenticatedNode === storedNode && (claimedNode === undefined || claimedNode === storedNode);
}

// Kept separate from service verification so a system token cannot authenticate a worker.
export function systemBearer(request: import("fastify").FastifyRequest, configured: unknown): "system" | "denied" | undefined {
  if (typeof configured !== "string" || !configured) return;
  const token = extractBearerToken(request.headers.authorization);
  if (!token || !constantTimeStringEqual(token, configured)) return;
  if (request.headers["x-soulstream-agent-session-id"] !== undefined) return "denied";
  if (request.routeOptions?.url === "/api/mcp/host/:tool") {
    const body = request.body as { context?: { caller_session_id?: unknown } } | undefined;
    if (body?.context?.caller_session_id != null) return "denied";
  }
  return "system";
}

// Single-user compatibility for system calls. An empty identifier
// still claims a session and must go through session validation.
export async function isLegacySystemRequest(
  request: import("fastify").FastifyRequest,
  credential: ServiceBearerVerification,
  mode: unknown,
  single?: (() => Promise<boolean>) | undefined,
): Promise<boolean> {
  if (mode !== "on" || !credential.ok || credential.developmentBypass ||
      request.headers["x-soulstream-agent-session-id"] !== undefined) return false;
  if (single && !await single()) return false;
  if (request.routeOptions?.url !== "/api/mcp/host/:tool") return true;
  const body = request.body as { context?: { caller_session_id?: unknown } } | undefined;
  return body?.context?.caller_session_id == null;
}
