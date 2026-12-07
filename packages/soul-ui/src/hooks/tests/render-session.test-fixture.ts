import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import type { SessionSummary } from "../../shared/types";
import { useDashboardStore } from "../../stores/dashboard-store";

export const reactTestEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

export const FEED_QUERY_KEY = ["sessions", "feed", null] as const;

export interface TestMount {
  readonly container: HTMLDivElement;
  root: Root;
  render(node: ReactNode): void;
  unmount(): void;
  dispose(): void;
}

export function mountTestRoot(): TestMount {
  const container = document.createElement("div");
  document.body.appendChild(container);
  return {
    container,
    root: createRoot(container),
    render(node) {
      flushSync(() => this.root.render(node));
    },
    unmount() {
      flushSync(() => this.root.unmount());
    },
    dispose() {
      this.unmount();
      container.remove();
    },
  };
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

export function withQueryClient(client: QueryClient, node: ReactNode) {
  return createElement(QueryClientProvider, { client }, node);
}

export function seedFeedCache<T>(client: QueryClient, sessions: T[]) {
  const data = { pages: [{ sessions, total: sessions.length }], pageParams: [0] };
  client.setQueryData(FEED_QUERY_KEY, data);
  return data;
}

export function cachedSessions<T = SessionSummary>(
  client: QueryClient,
  queryKey: QueryKey = FEED_QUERY_KEY,
): T[] | undefined {
  return client.getQueryData<{ pages: Array<{ sessions: T[] }> }>(queryKey)?.pages[0].sessions;
}

export function activateSession(summary: SessionSummary): void {
  useDashboardStore.getState().setActiveSession(summary.agentSessionId);
  useDashboardStore.getState().setActiveSessionSummary(summary);
}
