import { isRecord } from "@soulstream/wire-schema/json-record";
import type { ClaudeCentralRouteOptions } from "../claude_central/routes.js";
import type { NodeClaudeAuthRouteOptions } from "../node/node_claude_auth_routes.js";
import { supportsClaudeAccountPool } from "../node/registry_helpers.js";
import type { RequestResponseNodeCommandPayload } from "../node/pending_commands.js";
import type { Backend } from "../session/backend_permission.js";
import type { BackendSetup } from "./backend_setup.js";

export type SetupRoutes = {
  claudeCentralRoutes?: ClaudeCentralRouteOptions;
  nodeClaudeAuthRoutes?: NodeClaudeAuthRouteOptions;
};
export type LoginTarget = {
  backend: Backend;
  node?: string;
  key?: string;
  email: string;
  userId: string;
};
type Login = LoginTarget & {
  id: string;
  expires: number;
  revoked?: boolean;
  completing?: boolean;
  permissionsRemoved?: boolean;
};

export function finished(value: unknown) {
  return isRecord(value) && ["done", "cancelled", "failed", "expired"].includes(String(value.state));
}

export class BackendLogins {
  private readonly active = new Map<string, Login>();
  private readonly starting = new Set<string>();

  constructor(
    private routes: SetupRoutes,
    private setup: BackendSetup,
  ) {}

  private async command(nodeId: string, payload: RequestResponseNodeCommandPayload) {
    const routes = this.routes.nodeClaudeAuthRoutes;
    const node = routes?.registry.getConnectedNode(nodeId);
    if (!routes || !node) throw new Error("Login node unavailable");
    const command = routes.registry.createCommand(nodeId, payload, { timeoutMs: routes.timeoutMs });
    const response = (await routes.bridge.sendPendingCommand({ node, command })) as {
      success?: boolean;
      data?: unknown;
      error?: { code?: string };
    };
    if (response.success) return response.data;
    if (response.error?.code === "login_not_found") return null;
    throw new Error("Account command failed");
  }

  private readonly removals = new Map<string, { timer?: NodeJS.Timeout }>();

  close() {
    for (const pending of this.removals.values()) clearTimeout(pending.timer);
    this.removals.clear();
  }

  // A successful delete cannot be replayed. Keep checking inconclusive inventories
  // without treating an unreachable node as proof that its account disappeared.
  async afterRemoval(key: string, userId: string, deferredNode?: string) {
    const pending: { timer?: NodeJS.Timeout } = {};
    clearTimeout(this.removals.get(key)?.timer);
    this.removals.set(key, pending);
    const required = new Set<string>();
    if (deferredNode) required.add(deferredNode);
    let delay = 1000;
    const check = async () => {
      if (this.removals.get(key) !== pending) return;
      try {
        const nodes = this.routes.nodeClaudeAuthRoutes?.registry.listConnectedNodes() ?? [];
        for (const node of nodes) {
          if (supportsClaudeAccountPool(node.capabilities)) required.add(node.nodeId);
        }
        let waiting = false;
        for (const nodeId of required) {
          const data = await this.command(nodeId, { type: "claude_auth_accounts_list" });
          if (!isRecord(data) || !Array.isArray(data.accounts)) throw new Error("Account list unavailable");
          const present = data.accounts.some((a) => String(a.id ?? a.account_id).toLowerCase() === key);
          if (present && nodeId === deferredNode) {
            waiting = true;
            continue;
          }
          if (present) {
            if (this.removals.get(key) === pending) this.removals.delete(key);
            return;
          }
          required.delete(nodeId);
        }
        if (!waiting && this.removals.get(key) === pending) {
          await this.setup.removeAllows(key, userId);
          if (this.removals.get(key) === pending) this.removals.delete(key);
          return;
        }
      } catch {
        if (delay === 1000) console.warn("Claude account cleanup pending, retrying inventory");
      }
      if (this.removals.get(key) !== pending) return;
      pending.timer = setTimeout(check, delay).unref();
      delay = Math.min(delay * 2, 60000);
    };
    await check();
  }

  async step(login: Login, cancel: boolean) {
    if (login.node === undefined) {
      const service = this.routes.claudeCentralRoutes!.service;
      try {
        return cancel ? service.cancelLogin(login.id) : service.getLogin(login.id);
      } catch (e) {
        if (isRecord(e) && e.statusCode === 404) return null;
        throw e;
      }
    }
    const type =
      login.backend === "claude"
        ? cancel
          ? "claude_auth_login_cancel"
          : "claude_auth_login_status"
        : cancel
          ? "agent_login_cancel"
          : "agent_login_status";
    return this.command(login.node, { type, login_id: login.id });
  }

  lookup(slot: string, id?: string) {
    const login = this.active.get(slot);
    if (login && login.expires <= Date.now()) {
      this.active.delete(slot);
      return;
    }
    return !id || login?.id === id ? login : undefined;
  }

  async reserve(slot: string, target: LoginTarget, admin: boolean) {
    if (this.starting.has(slot)) return false;
    this.starting.add(slot);
    try {
      const previous = this.lookup(slot);
      if (previous && !previous.revoked && !admin && previous.userId !== target.userId) {
        const state = await this.step(previous, false);
        if (state !== null && !finished(state)) {
          this.release(slot);
          return false;
        }
        this.drop(slot, previous.id);
      }
      return true;
    } catch (e) {
      this.release(slot);
      throw e;
    }
  }

  release(slot: string) {
    this.starting.delete(slot);
  }
  drop(slot: string, id: string) {
    if (this.active.get(slot)?.id === id) this.active.delete(slot);
  }

  async remember(slot: string, target: LoginTarget, data: unknown) {
    this.active.delete(slot);
    if (!isRecord(data) || typeof data.login_id !== "string" || finished(data)) return;
    const expires = Date.parse(String(data.expires_at));
    const login = {
      ...target,
      id: data.login_id,
      expires: Number.isFinite(expires) ? expires : Date.now() + 900000,
    };
    this.active.set(slot, login);
    // An access change can race the worker's start response.
    await this.recheck(slot, login);
  }

  async revoke(slot: string, login: Login) {
    if (login.revoked || this.lookup(slot) !== login) return;
    // Keep only a denial marker until expiry so the starter can still cancel.
    login.revoked = true;
    try {
      await this.step(login, true);
    } catch {
      console.warn("Could not deliver login cancellation", slot);
    } finally {
      await this.setup.change("backend.login.revoked_in_flight", login.userId, login.backend);
    }
  }

  private async recheck(slot: string, login: Login) {
    const policy = await this.setup.policy(login.email);
    if (
      policy?.id !== login.userId ||
      policy.disabled ||
      (!login.completing && !policy.canSetUp(login.backend, login.key))
    )
      await this.revoke(slot, login);
  }

  async accessChanged() {
    await Promise.all(
      [...this.active.keys()].map(async (slot) => {
        const login = this.lookup(slot);
        if (!login || login.revoked) return;
        try {
          const status = await this.step(login, false);
          if (status === null || (finished(status) && !login.permissionsRemoved)) this.drop(slot, login.id);
          else await this.recheck(slot, login);
        } catch (error) {
          console.warn("Could not check login status on access change", slot);
          await this.recheck(slot, login).catch(() => console.warn("Could not revoke login", slot));
        }
      }),
    );
  }
}
