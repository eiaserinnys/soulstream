import { isCallerChainRecipient } from "@soulstream/mcp-contract";
import type { FastifyRequest } from "fastify";
import { isLegacySystemRequest, systemBearer, isWorkerRequest, verifyServiceBearerAuthorization, type ServiceBearerOptions } from "../auth/service_bearer.js";
import { SERVICE_CALLER } from "../auth/service_caller.js";
import { folderPolicy, type BoardAccess } from "../board/board_access.js";
import type { SessionReadRepository } from "../control_plane/repositories/session_read_repository.js";
import type { SessionOwner, SessionOwnerResolver } from "./session_owner.js";
import { SessionResourceAccessError, type SessionResourceAccessProvider } from "./session_resource_access.js";

type Reads = Pick<SessionReadRepository, "getSession" | "getSessionCallerChain">;
function denied(): never {
  throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Session access denied", 403);
}

export async function requireTurn(access: BoardAccess, reads: Reads, targetId: string, callerId?: string, allowEditor = false) {
  const target = await reads.getSession(targetId, true);
  if (target?.summary_run === true) denied();
  if (!access.restricted) return;
  const policy = folderPolicy(access);
  if (!target || !policy?.allows(target.folder_id, "use")) denied();
  if ((target.access_user_id ?? target.created_by_user_id) === policy.userId) return;
  if (allowEditor && policy.allows(target.folder_id, "edit")) return;
  if (!callerId || !(await isCallerChainRecipient((id) => reads.getSessionCallerChain(id), callerId, targetId)))
    denied();
}

export function createTurnAccess(options: {
  auth: ServiceBearerOptions;
  single?: (() => Promise<boolean>) | undefined;
  legacyServiceAccess?: "on" | "off" | undefined;
  systemBearerToken?: string | undefined;
  read: () => Promise<Reads>;
  access: SessionResourceAccessProvider;
  resolveOwner?: SessionOwnerResolver;
}) {
  return async (request: FastifyRequest, targetId: string, interrupt = false, allowEditor = false) => {
    const system = systemBearer(request, options.systemBearerToken);
    if (system === "denied") denied();
    if (system) return { access: { restricted: false, allowedFolderIds: [] }, email: undefined };
    const reads = await options.read();
    const credential = verifyServiceBearerAuthorization(request.headers.authorization, options.auth);
    let callerId: string | undefined;
    let email: string | undefined;
    let owner: SessionOwner | null | undefined;
    if (credential.ok && !credential.developmentBypass) {
      const relay = request.method === "POST" && request.routeOptions.url === "/api/sessions/:session_id/intervene"
        && isWorkerRequest(request.headers, credential);
      if (relay || await isLegacySystemRequest(request, credential, options.legacyServiceAccess, options.single)) {
        return { access: { restricted: false, allowedFolderIds: [] }, email: undefined };
      }
      const id = request.headers["x-soulstream-agent-session-id"];
      if (
        !credential.principal ||
        typeof id !== "string" ||
        !id ||
        (await reads.getSession(id))?.node_id !== credential.principal.node_id
      )
        denied();
      callerId = id;
      owner = await options.resolveOwner?.(id);
      email = owner?.ownerEmail;
      if (owner?.summaryRun || (!email && !(owner?.team && owner.access))) denied();
    }
    const access = owner?.access ?? await options.access.resolveAccess({
      request: email ? SERVICE_CALLER : request,
      accessEmail: email ?? null,
    });
    if (interrupt) {
      const target = await reads.getSession(targetId, true);
      const policy = folderPolicy(access);
      if (target?.summary_run) {
        if (callerId || (access.restricted && (!target.agent_owner_user_id || policy?.userId !== target.agent_owner_user_id))) denied();
        return { access, email, callerId };
      }
      if (access.restricted && (
        !target || !policy?.allows(target.folder_id, policy.userId === (target.access_user_id ?? target.created_by_user_id) ? "use" : "edit")
      ))
        denied();
    } else await requireTurn(access, reads, targetId, callerId, allowEditor);
    return { access, email, callerId };
  };
}
