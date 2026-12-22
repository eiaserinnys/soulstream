import type { AdminAccessProvider } from "./admin_access.js";
import { sessionCredentialMatchesNode, verifyServiceBearerAuthorization, type ServiceBearerOptions } from "../auth/service_bearer.js";
import type { SessionOwnerResolver } from "../session/session_owner.js";

export function createAgentAccessProvider(options: {
  provider: AdminAccessProvider;
  auth: ServiceBearerOptions;
  resolveSessionOwner: SessionOwnerResolver;
  readSessionNode?: (sessionId: string) => Promise<unknown>;
  localNodeId?: string | null | undefined;
}): AdminAccessProvider {
  return {
    isAdminEmail: email => options.provider.isAdminEmail(email),
    currentEmail: request => options.provider.currentEmail(request),
    async agentActor(request) {
      const sessionId = request.headers["x-soulstream-agent-session-id"];
      const verified = verifyServiceBearerAuthorization(request.headers.authorization, options.auth);
      if (typeof sessionId !== "string" || !sessionId.trim() || !verified.ok || verified.developmentBypass) return null;
      const id = sessionId.trim();
      if (options.readSessionNode) {
        if (!sessionCredentialMatchesNode(verified, await options.readSessionNode(id),
          options.localNodeId, request.headers["x-soulstream-node-id"])) return null;
      } else if (verified.principal) {
        return null;
      }
      const owner = await options.resolveSessionOwner(id);
      return owner && !owner.access?.restricted ? owner.ownerEmail : null;
    },
  };
}
