import type { AdminAccessProvider } from "./admin_access.js";
import { verifyServiceBearerAuthorization, type ServiceBearerOptions } from "../auth/service_bearer.js";
import type { SessionOwnerResolver } from "../session/session_owner.js";

export function createAgentAccessProvider(options: {
  provider: AdminAccessProvider;
  auth: ServiceBearerOptions;
  resolveSessionOwner: SessionOwnerResolver;
}): AdminAccessProvider {
  return {
    isAdminEmail: email => options.provider.isAdminEmail(email),
    currentEmail: request => options.provider.currentEmail(request),
    async agentActor(request) {
      const sessionId = request.headers["x-soulstream-agent-session-id"];
      const verified = verifyServiceBearerAuthorization(request.headers.authorization, options.auth);
      if (typeof sessionId === "string" && sessionId.trim() && verified.ok && !verified.developmentBypass && !verified.principal) {
        return (await options.resolveSessionOwner(sessionId.trim()))?.ownerEmail ?? `session:${sessionId.trim()}`;
      }
      return null;
    },
  };
}
