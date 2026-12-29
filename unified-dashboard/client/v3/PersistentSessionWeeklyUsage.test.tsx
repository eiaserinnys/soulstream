/** @vitest-environment happy-dom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sevenDayElapsedFraction, type UsageSummaryGauge, type UsageSummaryNode } from "@seosoyoung/soul-ui";
import type { ClaudeAccount } from "../../../packages/wire-schema/generated/typescript/index";
import type { UseUsageSummaryResult } from "../hooks/useUsageSummary";
import { PersistentSessionWeeklyUsage } from "./PersistentSessionWeeklyUsage";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

enableReactAct();

const evaluatedAtMs = 1_800_000_000_000;
const node: UsageSummaryNode = {
  nodeId: "node-a",
  fetchedAt: "2026-10-13T08:00:00.000Z",
  stale: false,
  staleSince: null,
  providers: { claude: null, codex: null, antigravity: null, opencode_go: null },
};
const gauges: UsageSummaryGauge[] = [
  { id: "claude", label: "Claude", remainingPercent: 73, resetAt: evaluatedAtMs / 1000 + 4 * 24 * 60 * 60 + 2 * 60 * 60 },
  { id: "codex", label: "Codex", remainingPercent: 41, resetAt: evaluatedAtMs / 1000 + 5 * 24 * 60 * 60 + 11 * 60 * 60 },
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  ({ container: host, root } = createDomView());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function renderUsage(overrides: Partial<UseUsageSummaryResult> = {}, onNextNode = vi.fn(), onRetry = vi.fn()) {
  const props: UseUsageSummaryResult = {
    summary: null,
    node,
    gauges,
    loading: false,
    loadState: "ready",
    evaluatedAtMs,
    retry: onRetry,
    ...overrides,
  };
  act(() => root.render(<PersistentSessionWeeklyUsage {...props} onRetry={onRetry} onNextNode={onNextNode} />));
  return { onNextNode, onRetry };
}

it("shows compact reset labels, full accessible times, percentages, and a whole-row node action without empty slots", () => {
  const { onNextNode } = renderUsage();

  const countdown = host.querySelector(".persistent-session-weekly-usage-countdown")!;
  expect(countdown.textContent).toBe("4일");
  expect(countdown.getAttribute("aria-label")).toBe("초기화까지 4일 2시간");
  expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(2);
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("27");
  expect(host.querySelector('[aria-label="Claude 주간 사용량"] i')?.getAttribute("style")).toContain("27%");
  expect(host.querySelector('[aria-label="Codex 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("59");
  expect(host.querySelectorAll(".persistent-session-weekly-usage-row[aria-hidden=\"true\"]")).toHaveLength(0);

  const nodeButton = host.querySelector<HTMLButtonElement>('[aria-label="노드 바꾸기, 현재 node-a"]')!;
  expect(nodeButton.classList.contains("persistent-session-weekly-usage-node")).toBe(true);
  expect(nodeButton.textContent).toContain("node-a");
  const chevron = nodeButton.querySelector("svg");
  expect(chevron?.classList.contains("size-4")).toBe(true);
  expect(Number(chevron?.getAttribute("stroke-width"))).toBeCloseTo(1.4, 2);
  act(() => nodeButton.click());
  expect(onNextNode).toHaveBeenCalledOnce();
});

it("keeps stale values and the node row while putting the update time in the accessible description", () => {
  const staleNode = { ...node, stale: true };
  renderUsage({ node: staleNode, loadState: "connectionError" });

  const readout = host.querySelector('[data-testid="persistent-session-weekly-usage"]')!;
  expect(readout.getAttribute("title")).toContain("갱신 지연, 마지막");
  expect(readout.textContent).not.toContain("갱신 지연");
  expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(2);
  expect(host.querySelector('[aria-label="노드 바꾸기, 현재 node-a"]')).not.toBeNull();
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(0);
});

it("keeps one fixed status slot and exposes retry when no gauges are available", () => {
  const { onRetry } = renderUsage({
    node: null,
    gauges: [],
    loading: false,
    loadState: "connectionError",
  });

  expect(host.textContent).toContain("조회 실패");
  expect(host.querySelectorAll(".persistent-session-weekly-usage-row[aria-hidden=\"true\"]")).toHaveLength(2);
  const retry = host.querySelector<HTMLButtonElement>('[aria-label="주간 사용량 다시 시도"]')!;
  expect(retry).not.toBeNull();
  expect(retry.classList.contains("persistent-session-weekly-usage-retry")).toBe(true);
  act(() => retry.click());
  expect(onRetry).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label^="노드 바꾸기"]')).toBeNull();
});

it("reserves three provider slots before the first usage summary arrives", () => {
  renderUsage({
    summary: null,
    node: null,
    gauges: [],
    loading: true,
    loadState: "idle",
  });

  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.textContent).not.toContain("불러오는 중");
  expect(host.querySelectorAll(".persistent-session-weekly-usage-row.is-placeholder")).toHaveLength(2);
  expect(host.querySelector(".persistent-session-weekly-usage-node.is-placeholder")).not.toBeNull();
});

it.each([1, 2, 3, 4])("renders exactly %i gauges without empty slots", count => {
  const four: UsageSummaryGauge[] = [gauges[0], { ...gauges[0], id: 'scoped', label: 'Mike' }, gauges[1], { ...gauges[0], id: 'antigravity', label: 'Antigravity' }];
  renderUsage({ gauges: four.slice(0, count) });
  expect(host.querySelectorAll('.persistent-session-weekly-usage-row')).toHaveLength(count);
  expect(host.querySelector('.persistent-session-weekly-usage-row.is-placeholder')).toBeNull();
  expect(host.querySelector('.persistent-session-weekly-usage')?.lastElementChild?.classList.contains('persistent-session-weekly-usage-node')).toBe(true);
});

function nodeWithClaudePool(available: number, total: number, best: number | null, earliest: string | null = null): UsageSummaryNode {
  return {
    ...node,
    providers: {
      ...node.providers,
      claude: {
        status: "auto",
        weeklyRemainingPercent: available === 0 && total >= 2 ? null : 73,
        weeklyResetAt: available === 0 && total >= 2 ? null : evaluatedAtMs / 1000 + 4 * 24 * 60 * 60,
        shortRemainingPercent: null,
        shortResetAt: null,
        quotas: [],
        mode: "pool",
        accounts: [],
        pool: { available_count: available, total_count: total, best_weekly_remaining_percent: best, best_weekly_resets_at: null, earliest_available_at: earliest },
        scoped_pools: {},
      } as UsageSummaryNode["providers"]["claude"],
    },
  };
}

it("keeps legacy and one-account PAS pool behavior", () => {
  renderUsage({ node: nodeWithClaudePool(1, 1, 45) });
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("27");
  expect(host.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Claude");

  renderUsage({ node: nodeWithClaudePool(0, 1, 0, "2030-01-01T03:45:00.000Z") });
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("27");
  expect(host.querySelector(".persistent-session-weekly-usage-pool-count")).toBeNull();
  expect(host.querySelector(".persistent-session-weekly-usage-countdown")?.textContent).toBe("4일");
});

it("shows pool availability and best remaining usage for multi-account PAS", () => {
  renderUsage({ node: nodeWithClaudePool(2, 3, 62) });
  expect(host.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Claude2/3");
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("38");

  renderUsage({ node: nodeWithClaudePool(1, 3, 41) });
  expect(host.querySelector(".persistent-session-weekly-usage-pool-count")?.getAttribute("data-warn")).toBe("true");
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.classList.contains("is-warning")).toBe(false);
});

it("shows the local earliest recovery time and full usage when every account is blocked", () => {
  const earliest = "2030-01-01T03:45:00.000Z";
  renderUsage({
    node: nodeWithClaudePool(0, 2, 0, earliest),
    gauges: [gauges[1]],
  });
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')).not.toBeNull();
  const localTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(earliest));
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.previousElementSibling?.textContent).toContain(`${localTime} 해제`);
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.previousElementSibling?.textContent).toContain("100%");
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("100");
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.classList.contains("is-warning")).toBe(true);
});

it("starts the warning at 80 percent used", () => {
  renderUsage({ gauges: [{ ...gauges[0], remainingPercent: 20 }] });
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.classList.contains("is-warning")).toBe(true);
  renderUsage({ gauges: [{ ...gauges[0], remainingPercent: 21 }] });
  expect(host.querySelector('[aria-label="Claude 주간 사용량"]')?.classList.contains("is-warning")).toBe(false);
});

it("shows a dash and no fill when the pool has no remaining value", () => {
  renderUsage({ node: nodeWithClaudePool(1, 2, null), gauges: [] });
  const row = host.querySelector(".persistent-session-weekly-usage-row")!;
  expect(row.querySelector("strong")?.textContent).toBe("—");
  expect(row.querySelector(".persistent-session-weekly-usage-track i")).toBeNull();
});

const DAY = 24 * 60 * 60;
const HOUR = 60 * 60;
const isoAt = (seconds: number) => new Date(seconds * 1000).toISOString();

function claudeAccount(
  id: string,
  email: string,
  priority: number | null,
  overrides: Partial<ClaudeAccount> = {},
): ClaudeAccount {
  return {
    id,
    source: "local",
    email,
    plan: "max",
    enabled: true,
    priority,
    auth_state: "ok",
    usage: {
      five_hour: null,
      seven_day: { used_percent: 27, resets_at: isoAt(evaluatedAtMs / 1000 + 4 * DAY + 2 * HOUR) },
      scoped: [],
    },
    observed_at: isoAt(evaluatedAtMs / 1000),
    blocked: null,
    active_sessions: 0,
    ...overrides,
  };
}

function nodeWithAccounts(
  accounts: ClaudeAccount[],
  { nodeId = "node-a", mode = "pool" }: { nodeId?: string; mode?: "legacy" | "pool" } = {},
): UsageSummaryNode {
  const available = accounts.filter(account => account.enabled && !account.blocked).length;
  return {
    ...node,
    nodeId,
    providers: {
      ...node.providers,
      claude: {
        status: "auto",
        weeklyRemainingPercent: 73,
        weeklyResetAt: evaluatedAtMs / 1000 + 4 * DAY,
        shortRemainingPercent: null,
        shortResetAt: null,
        quotas: [],
        mode,
        accounts,
        pool: {
          available_count: available,
          total_count: accounts.length,
          best_weekly_remaining_percent: 73,
          best_weekly_resets_at: isoAt(evaluatedAtMs / 1000 + 4 * DAY),
          earliest_available_at: null,
        },
        scoped_pools: {},
      } as UsageSummaryNode["providers"]["claude"],
    },
  };
}

it("marks weekly gauge rows with the seven-day divider and puts the pace cursor at the elapsed fraction", () => {
  renderUsage();

  const rows = [...host.querySelectorAll<HTMLElement>(".persistent-session-weekly-usage-row")];
  expect(rows).toHaveLength(2);
  rows.forEach((row, index) => {
    const bar = row.querySelector<HTMLElement>(".persistent-session-weekly-usage-bar");
    expect(bar?.dataset.week).toBe("true");
    expect(bar?.getAttribute("role")).toBe("progressbar");
    expect(row.querySelector(".persistent-session-weekly-usage-track")?.classList.contains("persistent-session-weekly-usage-track--week")).toBe(true);
    expect(row.querySelector(".persistent-session-weekly-usage-pace-cursor")).not.toBeNull();
    expect(Number(bar?.style.getPropertyValue("--usage-elapsed"))).toBeCloseTo(sevenDayElapsedFraction(gauges[index]!.resetAt, evaluatedAtMs)!, 10);
  });
});

it("keeps the weekly divider but omits the cursor when a reset time is missing or already past", () => {
  renderUsage({
    gauges: [
      { ...gauges[0], resetAt: null },
      { ...gauges[1], resetAt: evaluatedAtMs / 1000 - 60 },
    ],
  });

  const rows = [...host.querySelectorAll<HTMLElement>(".persistent-session-weekly-usage-row")];
  expect(rows).toHaveLength(2);
  rows.forEach(row => {
    expect(row.querySelector(".persistent-session-weekly-usage-track")?.classList.contains("persistent-session-weekly-usage-track--week")).toBe(true);
    expect(row.querySelector(".persistent-session-weekly-usage-pace-cursor")).toBeNull();
    expect(row.querySelector<HTMLElement>(".persistent-session-weekly-usage-bar")?.style.getPropertyValue("--usage-elapsed")).toBe("");
  });
});

it("shows the selected active account name, cycles accounts, and updates its claude and scoped weekly rows together", () => {
  const primaryReset = evaluatedAtMs / 1000 + 4 * DAY + 2 * HOUR;
  const secondaryReset = evaluatedAtMs / 1000 + 6 * DAY + 5 * HOUR;
  const primaryScopedReset = evaluatedAtMs / 1000 + 3 * DAY + HOUR;
  const secondaryScopedReset = evaluatedAtMs / 1000 + 2 * DAY + 3 * HOUR;
  const primary = claudeAccount("primary", "primary@example.com", 1, {
    usage: {
      five_hour: null,
      seven_day: { used_percent: 27, resets_at: isoAt(primaryReset) },
      scoped: [{ key: "model-a", label: "Model A", used_percent: 18, resets_at: isoAt(primaryScopedReset) }],
    },
  });
  const secondary = claudeAccount("secondary", "secondary@example.com", 2, {
    usage: {
      five_hour: null,
      seven_day: { used_percent: 62, resets_at: isoAt(secondaryReset) },
      scoped: [
        { key: "model-b", label: "Model B", used_percent: 60, resets_at: isoAt(secondaryScopedReset) },
        { key: "model-c", label: "Model C", used_percent: 25, resets_at: isoAt(secondaryScopedReset) },
      ],
    },
  });
  const disabled = claudeAccount("disabled", "disabled@example.com", 0, { enabled: false });
  renderUsage({ node: nodeWithAccounts([secondary, disabled, primary]), gauges: [gauges[1]] });

  const currentRows = () => [...host.querySelectorAll<HTMLElement>(".persistent-session-weekly-usage-row")];
  expect(currentRows()).toHaveLength(3);
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Claude2/3");
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-pool-count")?.textContent).toBe("2/3");
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-pool-count")?.getAttribute("data-warn")).toBe("true");
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-pool-count")?.getAttribute("data-danger")).toBeNull();
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-account-name")).toBeNull();
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-countdown")?.textContent).toBe("4일");
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-countdown")?.getAttribute("aria-label")).toBe("초기화까지 4일 2시간");
  expect(currentRows()[0]!.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("27");
  expect(currentRows()[1]!.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Model A");
  expect(currentRows()[1]!.querySelector('[aria-label="Model A 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("18");
  expect(currentRows()[1]!.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("primary@example.com");
  expect(Number(currentRows()[1]!.querySelector<HTMLElement>(".persistent-session-weekly-usage-bar")?.style.getPropertyValue("--usage-elapsed"))).toBeCloseTo(sevenDayElapsedFraction(primaryScopedReset, evaluatedAtMs)!, 10);

  const next = host.querySelector<HTMLButtonElement>('[aria-label="다음 Claude 계정"]')!;
  expect(next).not.toBeNull();
  act(() => next.click());
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Claude2/3");
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-pool-count")?.textContent).toBe("2/3");
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-account-name")).toBeNull();
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-countdown")?.textContent).toBe("6일");
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-countdown")?.getAttribute("aria-label")).toBe("초기화까지 6일 5시간");
  expect(currentRows()[0]!.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("62");
  expect(Number(currentRows()[0]!.querySelector<HTMLElement>(".persistent-session-weekly-usage-bar")?.style.getPropertyValue("--usage-elapsed"))).toBeCloseTo(sevenDayElapsedFraction(secondaryReset, evaluatedAtMs)!, 10);
  expect(currentRows()[1]!.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Model B");
  expect(currentRows()[1]!.querySelector('[aria-label="Model B 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("60");
  expect(currentRows()[1]!.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("secondary@example.com");
  expect(Number(currentRows()[1]!.querySelector<HTMLElement>(".persistent-session-weekly-usage-bar")?.style.getPropertyValue("--usage-elapsed"))).toBeCloseTo(sevenDayElapsedFraction(secondaryScopedReset, evaluatedAtMs)!, 10);
  expect(currentRows()[2]!.querySelector('[aria-label="Codex 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("59");

  act(() => next.click());
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-pool-count")?.textContent).toBe("2/3");
  expect(currentRows()[1]!.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("primary@example.com");
  expect(currentRows()[0]!.querySelector('[aria-label="Claude 주간 사용량"]')?.getAttribute("aria-valuenow")).toBe("27");

  act(() => host.querySelector<HTMLButtonElement>('[aria-label="이전 Claude 계정"]')!.click());
  expect(currentRows()[0]!.querySelector(".persistent-session-weekly-usage-pool-count")?.textContent).toBe("2/3");
  expect(currentRows()[1]!.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("secondary@example.com");
});

it("shows no account name row or switch controls for a single active account or legacy mode", () => {
  renderUsage({
    node: nodeWithAccounts([
      claudeAccount("only", "only@example.com", 1),
      claudeAccount("disabled", "disabled@example.com", 0, { enabled: false }),
    ]),
  });
  expect(host.querySelector(".persistent-session-weekly-usage-account")).toBeNull();
  expect(host.querySelector('[aria-label="이전 Claude 계정"]')).toBeNull();
  expect(host.querySelector('[aria-label="다음 Claude 계정"]')).toBeNull();
  expect(host.querySelector(".persistent-session-weekly-usage-track--week")).not.toBeNull();
  expect(host.querySelector(".persistent-session-weekly-usage-pace-cursor")).not.toBeNull();

  renderUsage({
    node: nodeWithAccounts([
      claudeAccount("legacy-a", "legacy-a@example.com", 1),
      claudeAccount("legacy-b", "legacy-b@example.com", 2),
    ], { mode: "legacy" }),
  });
  expect(host.querySelector(".persistent-session-weekly-usage-account")).toBeNull();
  expect(host.querySelector('[aria-label="이전 Claude 계정"]')).toBeNull();
  expect(host.querySelector('[aria-label="다음 Claude 계정"]')).toBeNull();
  expect(host.querySelector(".persistent-session-weekly-usage-track--week")).not.toBeNull();
});

it("shows a dash for an unmeasured selected account and the release time with warning when it is fully blocked", () => {
  const unmeasured = claudeAccount("unmeasured", "first@example.com", 1, {
    usage: { five_hour: null, seven_day: null, scoped: [] },
  });
  const blocked = claudeAccount("blocked", "second@example.com", 2, {
    usage: { five_hour: null, seven_day: null, scoped: [] },
    blocked: { until: "2030-01-01T03:45:00.000Z", scope: "all" },
  });
  renderUsage({ node: nodeWithAccounts([unmeasured, blocked]), gauges: [gauges[1]] });

  const claudeRow = () => host.querySelector<HTMLElement>(".persistent-session-weekly-usage-row")!;
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("first@example.com");
  expect(claudeRow().querySelector("strong")?.textContent).toBe("—");
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-track i")).toBeNull();
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-track")?.classList.contains("persistent-session-weekly-usage-track--week")).toBe(true);
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-pace-cursor")).toBeNull();
  expect(claudeRow().querySelector('[role="progressbar"]')).toBeNull();

  act(() => host.querySelector<HTMLButtonElement>('[aria-label="다음 Claude 계정"]')!.click());
  const localTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date("2030-01-01T03:45:00.000Z"));
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("second@example.com");
  expect(claudeRow().querySelector("strong")?.textContent).toBe("100%");
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-countdown")?.textContent).toContain(`${localTime} 해제`);
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-countdown")?.getAttribute("aria-label")).toContain(`${localTime} 해제`);
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-bar")?.classList.contains("is-warning")).toBe(true);
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-track")?.classList.contains("is-warning")).toBe(true);
  expect(claudeRow().querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100");
  expect(claudeRow().querySelector(".persistent-session-weekly-usage-pace-cursor")).toBeNull();
});

it("keeps the selected account across refreshes of the same node and resets to the first account when the node changes", () => {
  const first = claudeAccount("a1", "first@example.com", 1);
  const second = claudeAccount("a2", "second@example.com", 2);
  renderUsage({ node: nodeWithAccounts([first, second], { nodeId: "node-a" }), gauges: [gauges[1]] });
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="다음 Claude 계정"]')!.click());
  expect(host.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("second@example.com");
  expect(host.querySelector(".persistent-session-weekly-usage-pool-count")?.textContent).toBe("2/2");

  renderUsage({
    node: nodeWithAccounts([first, { ...second, email: "second.updated@example.com" }], { nodeId: "node-a" }),
    gauges: [gauges[1]],
  });
  expect(host.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("second.updated@example.com");
  expect(host.querySelector(".persistent-session-weekly-usage-pool-count")?.textContent).toBe("2/2");

  renderUsage({
    node: nodeWithAccounts([
      claudeAccount("b1", "other-first@example.com", 1),
      claudeAccount("b2", "other-second@example.com", 2),
    ], { nodeId: "node-b" }),
    gauges: [gauges[1]],
  });
  expect(host.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("other-first@example.com");
  expect(host.querySelector(".persistent-session-weekly-usage-pool-count")?.textContent).toBe("2/2");
});

it("keeps the available/total pool count with warn and danger colors and no sequence number across switches", () => {
  const blocked = (id: string, email: string, priority: number) => claudeAccount(id, email, priority, {
    usage: { five_hour: null, seven_day: null, scoped: [] },
    blocked: { until: isoAt(evaluatedAtMs / 1000 + HOUR), scope: "all" },
  });
  renderUsage({ node: nodeWithAccounts([claudeAccount("first", "first@example.com", 1), claudeAccount("second", "second@example.com", 2), blocked("third", "third@example.com", 3)]), gauges: [gauges[1]] });
  const count = () => host.querySelector<HTMLElement>(".persistent-session-weekly-usage-pool-count");
  const providers = () => [...host.querySelectorAll(".persistent-session-weekly-usage-provider")].map(node => node.textContent);
  expect(count()?.textContent).toBe("2/3");
  expect(count()?.getAttribute("data-warn")).toBe("true");
  expect(count()?.getAttribute("data-danger")).toBeNull();
  expect(providers()).toContain("Claude2/3");
  expect(providers()).not.toContain("Claude1/3");
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="다음 Claude 계정"]')!.click());
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="다음 Claude 계정"]')!.click());
  expect(count()?.textContent).toBe("2/3");
  expect(count()?.getAttribute("data-warn")).toBe("true");
  expect(providers()).toContain("Claude2/3");
  expect(providers()).not.toContain("Claude3/3");
  renderUsage({ node: nodeWithAccounts([blocked("first", "first@example.com", 1), blocked("second", "second@example.com", 2)]), gauges: [gauges[1]] });
  expect(count()?.textContent).toBe("0/2");
  expect(count()?.getAttribute("data-danger")).toBe("true");
  expect(providers()).toContain("Claude0/2");
});

it("puts a placeholder at the top of the Claude group and the account row at its end when the selected account has no scoped window", () => {
  const withScoped = claudeAccount("with-scoped", "first@example.com", 1, { usage: {
    five_hour: null,
    seven_day: { used_percent: 27, resets_at: isoAt(evaluatedAtMs / 1000 + 4 * DAY) },
    scoped: [{ key: "model-a", label: "Model A", used_percent: 18, resets_at: isoAt(evaluatedAtMs / 1000 + 3 * DAY) }],
  } });
  renderUsage({ node: nodeWithAccounts([withScoped, claudeAccount("plain", "second@example.com", 2)]), gauges: [gauges[1]] });
  const rows = () => [...host.querySelectorAll<HTMLElement>(".persistent-session-weekly-usage-row")];
  expect(rows()).toHaveLength(3);
  expect(rows()[0]!.querySelector(".persistent-session-weekly-usage-account")).toBeNull();
  expect(rows()[1]!.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Model A");
  expect(rows()[1]!.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("first@example.com");
  expect(rows().some(row => row.classList.contains("is-placeholder"))).toBe(false);
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="다음 Claude 계정"]')!.click());
  expect(rows()).toHaveLength(3);
  expect(rows()[0]!.classList.contains("is-placeholder")).toBe(true);
  expect(rows()[0]!.getAttribute("aria-hidden")).toBe("true");
  expect(rows()[1]!.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Claude2/2");
  expect(rows()[1]!.querySelector(".persistent-session-weekly-usage-account-name")?.textContent).toBe("second@example.com");
  expect(rows()[2]!.querySelector(".persistent-session-weekly-usage-provider")?.textContent).toBe("Codex");
  expect(rows()[2]!.querySelector(".persistent-session-weekly-usage-account")).toBeNull();
});

it("makes the account email selectable while the account switch buttons stay unselectable", () => {
  renderUsage({ node: nodeWithAccounts([claudeAccount("first", "first@example.com", 1), claudeAccount("second", "second@example.com", 2)]), gauges: [gauges[1]] });
  const name = host.querySelector(".persistent-session-weekly-usage-account-name")!;
  expect(name.getAttribute("data-selectable")).toBe("true");
  expect(name.getAttribute("data-v3-selectable-content")).toBe("true");
  for (const label of ["이전 Claude 계정", "다음 Claude 계정"]) {
    const button = host.querySelector(`[aria-label="${label}"]`)!;
    expect(button.getAttribute("data-selectable")).toBeNull();
    expect(button.getAttribute("data-v3-selectable-content")).toBeNull();
  }
});
