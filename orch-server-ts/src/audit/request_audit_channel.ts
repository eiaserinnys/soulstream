import type { FastifyRequest } from "fastify";
import type { AuditEntry } from "./audit_writer.js";

export function requestAuditChannel(request: FastifyRequest): AuditEntry["channel"] {
  if (request.nodeCredentialPrincipal) return "worker";
  const agent = request.headers["user-agent"] ?? "";
  if (/\bElectron\//i.test(agent)) return "desktop";
  if (/\b(?:SoulApp|soul-app)\//i.test(agent)) return "app";
  return "web";
}
