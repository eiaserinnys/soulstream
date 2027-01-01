import { create } from "zustand";
import type { UsageSummarySnapshot, UsageSummaryState } from "@seosoyoung/soul-ui";
import { requestOrchestratorCheck } from "@seosoyoung/soul-ui/lib/orchestrator-connection";
import { retainEqualValue } from "@seosoyoung/soul-ui/lib/structural-sharing";

export const emptyUsageState: UsageSummaryState = {
  scopeKey: "",
  lastSuccess: null,
  hideSummary: false,
  outcome: "idle",
  loading: false,
  evaluatedAtMs: 0,
};

export const useUsageSummaryStore = create<UsageSummaryState>(() => emptyUsageState);

interface UsageSubscription {
  scopeKey: string;
  users: number;
  attempts: number;
  source?: EventSource;
  authCheck?: AbortController;
  timer?: ReturnType<typeof setTimeout>;
}

let active: UsageSubscription | undefined;

function disconnect(subscription: UsageSubscription) {
  subscription.authCheck?.abort();
  subscription.source?.close();
  subscription.source = undefined;
  clearTimeout(subscription.timer);
}

function connect(subscription: UsageSubscription) {
  const source = new EventSource("/api/usage/stream");
  subscription.source = source;
  const isCurrent = () => active === subscription && subscription.source === source;
  source.addEventListener("usage_summary", (event: MessageEvent<string>) => {
    if (!isCurrent()) return;
    const summary: UsageSummarySnapshot = JSON.parse(event.data);
    subscription.authCheck?.abort();
    subscription.attempts = 0;
    useUsageSummaryStore.setState((state) => ({
      lastSuccess: retainEqualValue(state.lastSuccess, summary),
      outcome: "success",
      loading: false,
      evaluatedAtMs: Date.now(),
    }));
  });
  source.onerror = () => {
    if (!isCurrent()) return;
    disconnect(subscription);
    useUsageSummaryStore.setState({
      outcome: "connectionError",
      loading: false,
      evaluatedAtMs: Date.now(),
    });
    requestOrchestratorCheck();
    const delay = Math.min(1000 * 2 ** subscription.attempts++, 30_000);
    subscription.timer = setTimeout(() => connect(subscription), delay);
    const authCheck = new AbortController();
    subscription.authCheck = authCheck;
    void fetch("/api/auth/status", { credentials: "same-origin", signal: authCheck.signal })
      .then(async response => {
        const expired = response.status === 401
          || (response.ok && (await response.json()).authenticated === false);
        if (!expired || authCheck.signal.aborted) return;
        disconnect(subscription);
        useUsageSummaryStore.setState({ ...emptyUsageState, scopeKey: subscription.scopeKey });
      })
      .catch(() => {
        // An unavailable auth endpoint leaves the connection error and retry in place.
      });
  };
}

export function subscribeUsageSummary(scopeKey: string) {
  if (active?.scopeKey !== scopeKey) {
    if (active) disconnect(active);
    active = { scopeKey, users: 0, attempts: 0 };
    useUsageSummaryStore.setState({ ...emptyUsageState, scopeKey, loading: true });
    connect(active);
  }
  const subscription = active;
  subscription.users++;
  return () => {
    if (--subscription.users !== 0 || active !== subscription) return;
    disconnect(subscription);
    active = undefined;
    useUsageSummaryStore.setState(emptyUsageState);
  };
}

export function retryUsageSummary(scopeKey: string) {
  if (active?.scopeKey !== scopeKey) return;
  disconnect(active);
  active.attempts = 0;
  useUsageSummaryStore.setState({ loading: true });
  connect(active);
}
