import { asRecord } from "@soulstream/wire-schema/json-record";
import type { ProviderExecutionEvent } from "./provider_limit_rejection.js";
import type { ProviderLimits } from "./provider_usage_wire.js";
import { providerRequestKey } from "./usage_summary_account_groups.js";

type Rejection = { at: number; revision: number; baseline: string | null };

export class ProviderAuthGate {
  private readonly closed = new Map<string, Rejection>();
  private readonly fingerprints = new Map<string, string>();
  // Compare request order independently of worker clocks and millisecond ties.
  revision = 0;

  isClosed(node: string, provider: string): boolean {
    return this.closed.has(providerRequestKey(node, provider));
  }

  signedIn(node: string, provider: string): void {
    this.closed.delete(providerRequestKey(node, provider));
  }

  /** True when a successful turn reopened a gate and needs fresh usage. */
  observe(event: ProviderExecutionEvent, pool: boolean): boolean {
    const payload = asRecord(event.payload);
    const provider = payload?.usage_provider;
    if (!payload || (provider !== "claude" && provider !== "codex" && provider !== "antigravity")) return false;
    if (pool && provider === "claude") return false;
    const key = providerRequestKey(event.nodeId, provider);
    const previous = this.closed.get(key);
    const at = Date.parse(event.createdAt);
    if (!Number.isFinite(at) || (previous && at <= previous.at)) return false;
    if (event.eventType === "error" && (payload.error_code === provider + "_auth_required"
      || (provider === "claude" && payload.error_code === "claude_accounts_need_relogin"))) {
      this.closed.set(key, { at, revision: ++this.revision, baseline: this.fingerprints.get(key) ?? null });
    } else if (previous && ((event.eventType === "result" && payload.success === true)
      || (event.eventType === "complete" && payload.status === "completed"))) {
      this.closed.delete(key);
      return true;
    }
    return false;
  }

  sample(node: string, provider: string, value: ProviderLimits, requestedAt: number): void {
    if (provider !== "codex" && provider !== "claude") return;
    const key = providerRequestKey(node, provider);
    const rejection = this.closed.get(key);
    if (rejection && requestedAt < rejection.revision) return;
    const fingerprint = value.credentialFingerprint;
    if (!fingerprint) {
      this.fingerprints.delete(key);
      return;
    }
    this.fingerprints.set(key, fingerprint);
    if (!rejection) return;
    rejection.baseline ??= fingerprint;
    if (value.status === "auto" && !value.unavailable && fingerprint !== rejection.baseline) {
      this.closed.delete(key);
    }
  }
}
