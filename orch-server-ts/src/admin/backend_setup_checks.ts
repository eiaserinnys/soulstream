import type { FastifyInstance, FastifyRequest } from "fastify";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { AdminAccessProvider } from "./admin_access.js";
import { BackendLogins, finished, type LoginTarget, type SetupRoutes } from "./backend_logins.js";
import type { SetupPolicy } from "./backend_setup.js";
import type { Backend } from "../session/backend_permission.js";
import { supportsClaudeAccountPool } from "../node/registry_helpers.js";

type Checked = {
  email: string;
  policy: SetupPolicy;
  slot: string;
  backend: Backend;
  prepareCode?: (choice?: "same" | "different") => Promise<boolean>;
  permissionsRemoved?: boolean;
  previousRemoval?: boolean;
  start?: LoginTarget;
  loginId?: string;
  removed?: string;
  authorizeIdentity?: (id: string) => Promise<boolean>;
};
const checked = new WeakMap<FastifyRequest, Checked>();
export const setupCaller = (request: FastifyRequest) => checked.get(request);

export function requireBackendManage(policy: SetupPolicy, backend: Backend) {
  return policy?.canSetUp(backend) === true;
}
export function requireBackendAccountManage(policy: SetupPolicy, backend: Backend, key: string) {
  return policy?.canSetUp(backend, key) === true;
}

const central = "/api/claude-auth/central";
const computer = "/api/nodes/:node_id/claude-auth";
const agents = "/api/nodes/:node_id/agent-logins";
const terms = "/api/admin/settings/antigravity-backend";

export function registerSetupChecks(
  app: FastifyInstance,
  provider: AdminAccessProvider,
  routes: SetupRoutes,
) {
  const setup = provider.backendSetup;
  const logins = setup && new BackendLogins(routes, setup);
  const off = setup?.onAccessChange(() => logins!.accessChanged());
  app.addHook("onClose", async () => {
    off?.();
    logins?.close();
  });

  app.addHook("preHandler", async (request, reply) => {
    const url = request.routeOptions.url ?? "";
    const prefix = [central, computer, agents].find((p) => url.startsWith(p + "/"));
    if (!prefix && url !== terms && url !== "/api/nodes/claude-auth/callback") return;
    const actor = await provider.agentActor?.(request);
    const email = (actor ?? (await provider.currentEmail(request)))?.trim().toLowerCase();
    if (!email) {
      setup?.refusal("", "authentication_required");
      return reply.code(401).send({ detail: "Authentication required" });
    }
    const policy = (await setup?.policy(email)) ?? null;
    const admin = setup
      ? policy?.explain("claude", "manage").admin === true
      : await provider.isAdminEmail(email);
    function refuse(status = 403, code = "BACKEND_SETUP_DENIED") {
      setup?.refusal(email!, code);
      return reply.code(status).send({ code });
    }
    if (!admin && (!policy || actor || request.headers["x-soulstream-agent-session-id"])) return refuse();
    const params = request.params as Record<string, string>;
    const node = params.node_id;
    const route = prefix ? url.slice(prefix.length) : "";
    const agent = prefix === agents;
    const slot = prefix === central ? "central" : (agent ? "agent:" : "claude:") + node;
    const loginId = params.login_id;
    const login = loginId && logins ? logins.lookup(slot, loginId) : undefined;
    if (policy?.disabled) {
      if (login?.userId === policy.id && request.method === "POST") await logins!.revoke(slot, login);
      return refuse();
    }
    const backend = agent ? (login?.backend ?? params.provider) : url === terms ? "antigravity" : "claude";
    const context: Checked = { email, policy, slot, backend: backend as Backend, loginId };
    const method = request.method === "HEAD" ? "GET" : request.method;
    if (loginId) {
      context.previousRemoval = login?.permissionsRemoved;
      if (!login && !admin) return refuse(404, "login_not_found");
      if (login && (!admin || (agent && method === "POST"))) {
        if (login.userId !== policy?.id) return refuse();
        if (
          method !== "DELETE" &&
          (login.revoked ||
            (!(method === "GET" && login.completing) && !policy.canSetUp(login.backend, login.key)))
        ) {
          if (method === "POST") await logins!.revoke(slot, login);
          return refuse();
        }
      }
      if (agent && method === "POST" && setup && logins) {
        if (!login) return refuse(404, "login_not_found");
        if (login.backend === "antigravity" && login.key) {
          const key = login.key;
          context.prepareCode = async (choice) => {
            const question = await setup.accountQuestion(key);
            if (question && !choice) {
              reply.code(409).send({ code: "account_choice_required", account_question: question });
              return false;
            }
            if (!choice) return true;
            const state = await logins.step(login, false);
            if (
              !isRecord(state) ||
              state.state !== "url_ready" ||
              state.expects_code !== true ||
              logins.lookup(slot, loginId) !== login
            ) {
              refuse(409, "code_not_expected");
              return false;
            }
            const live = await setup.policy(email);
            if (
              !live ||
              live.id !== login.userId ||
              live.disabled ||
              login.revoked ||
              !live.canSetUp("antigravity", key)
            ) {
              await logins.revoke(slot, login);
              refuse();
              return false;
            }
            login.completing = choice === "different" && !live.canSetUp("antigravity");
            try {
              context.permissionsRemoved = await setup.accountChoice(key, live.id, choice);
              if (context.permissionsRemoved) login.permissionsRemoved = true;
            } finally {
              if (!context.permissionsRemoved) login.completing = false;
            }
            return true;
          };
        }
      }
      if (prefix === central && method === "POST" && setup) {
        context.authorizeIdentity = async (id) => {
          const live = await setup.policy(email);
          return (
            live !== null &&
            live.id === policy?.id &&
            live.canSetUp("claude", id) &&
            (live.explain("claude", "manage").admin ||
              (login?.userId === live.id && !login.revoked && live.canSetUp("claude", login.key)))
          );
        };
      }
    } else if ((agent && method === "POST") || route === "/logins") {
      const key = agent
        ? "node:" + node
        : isRecord(request.body) && typeof request.body.account_id === "string"
          ? request.body.account_id.toLowerCase()
          : undefined;
      if (
        !admin &&
        ((agent && backend !== "codex" && backend !== "antigravity") ||
          !(key
            ? requireBackendAccountManage(policy, context.backend, key)
            : requireBackendManage(policy, context.backend)))
      )
        return refuse();
      if (logins && policy) {
        const target = { backend: context.backend, node, key, email, userId: policy.id };
        if (!(await logins.reserve(slot, target, admin))) return refuse(409, "login_in_progress");
        context.start = target;
      }
    } else if (route === "/accounts/:id") {
      const key = params.id!.toLowerCase();
      if (!admin && !requireBackendAccountManage(policy, "claude", key)) return refuse();
      if (method === "DELETE") context.removed = key;
    } else if (
      route === "/accounts" ||
      (route === "/profiles" &&
        node &&
        supportsClaudeAccountPool(routes.nodeClaudeAuthRoutes?.registry.getConnectedNode(node)?.capabilities))
    ) {
      if (!admin && !policy?.canManageAny("claude")) return refuse();
    } else if (url === terms || (prefix === central && route === "/settings")) {
      if (!admin && !requireBackendManage(policy, context.backend)) return refuse();
    } else {
      // Legacy Claude auth (including token deletion and non-pool profiles).
      if (!admin) return refuse();
      return;
    }
    checked.set(request, context);
  });

  app.addHook("preSerialization", async (request, reply, payload) => {
    const ctx = checked.get(request);
    if (!ctx || !setup || !logins || !ctx.policy) return payload;
    const { policy, slot, loginId, removed } = ctx;
    if (reply.statusCode < 300) {
      if (ctx.start) await logins.remember(slot, ctx.start, payload);
      if (loginId && (request.method === "DELETE" || finished(payload))) logins.drop(slot, loginId);
      if (!["GET", "HEAD"].includes(request.method))
        await setup.change(
          "backend.setup." + request.method.toLowerCase(),
          policy.id,
          ctx.backend ?? "agent",
        );
      if (removed) {
        const deferredNode =
          isRecord(payload) && payload.deferred ? (request.params as { node_id: string }).node_id : undefined;
        await logins.afterRemoval(removed, policy.id, deferredNode);
      }
    } else if (isRecord(payload) && typeof payload.code === "string") {
      setup.refusal(ctx.email, payload.code);
    }
    if (ctx.permissionsRemoved) {
      await (provider.broadcastAccessChange ? provider.broadcastAccessChange() : setup.notify());
    }
    if (
      (ctx.permissionsRemoved || ctx.previousRemoval) &&
      isRecord(payload) &&
      (reply.statusCode >= 400 || payload.state === "failed")
    )
      return { ...payload, permissions_removed: true };
    if (
      ctx.backend === "antigravity" &&
      isRecord(payload) &&
      payload.state === "url_ready" &&
      payload.expects_code === true
    ) {
      const question = await setup.accountQuestion("node:" + (request.params as { node_id: string }).node_id);
      if (question) return { ...payload, account_question: question };
    }
    const duplicate =
      isRecord(payload) &&
      (payload.code === "account_exists" ||
        (isRecord(payload.error) && payload.error.code === "account_exists"));
    if (!duplicate) return payload;
    const viewer = await setup.policy(ctx.email);
    function redact(value: unknown) {
      if (isRecord(value) && typeof value.existing_account_id === "string") {
        const { existing_account_id: id, ...rest } = value;
        if (
          viewer?.id !== policy?.id ||
          !viewer ||
          (!viewer.canSetUp("claude", id) && !viewer.explain("claude", "use", id).allowed)
        )
          return rest;
      }
      return value;
    }
    if (isRecord(payload) && isRecord(payload.error))
      return redact({ ...payload, error: redact(payload.error) });
    return redact(payload);
  });
  // onSend runs after the start settles, even if the socket has already closed.
  // A disconnected client may never produce an onResponse event.
  app.addHook("onSend", async (request, _reply, payload) => {
    const ctx = checked.get(request);
    if (ctx?.start) logins?.release(ctx.slot);
    return payload;
  });
}
