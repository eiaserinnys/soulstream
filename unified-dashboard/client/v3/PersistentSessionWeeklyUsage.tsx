import { useLayoutEffect, useRef, useState } from "react";
import { clockOptions } from "@soulstream/i18n";
import { useTranslation } from "react-i18next";
import { DashboardIconCap, sevenDayElapsedFraction, weeklyUsedPercent, type UsageSummaryGauge } from "@seosoyoung/soul-ui";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { mostUsedScopedWindow } from "../../../packages/wire-schema/src/claude_account_usage";
import type { UseUsageSummaryResult } from "../hooks/useUsageSummary";
import { WeeklyQuotaBar } from "../components/WeeklyQuotaBar";
import "./persistent-session-weekly-usage.css";

type Props = Pick<UseUsageSummaryResult, "node" | "gauges" | "loading" | "loadState" | "evaluatedAtMs"> & {
  onRetry: () => void;
  onNextNode: () => void;
};

type Translate = ReturnType<typeof useTranslation>["t"];

function emptyMessage({ loading, loadState, node, gauges }: Pick<Props, "loading" | "loadState" | "node" | "gauges">, t: Translate): string | null {
  if (gauges.length) return null;
  if (loading) return null;
  if (loadState === "connectionError") return t("persistent.usage.error");
  if (node) return t("persistent.usage.noLimit");
  return t("persistent.usage.waiting");
}

type DisplayGauge = Omit<UsageSummaryGauge, "remainingPercent"> & { remainingPercent: number | null };

function localReleaseTime(value: string | null, t: Translate, locale: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return t("persistent.usage.release", { time: new Intl.DateTimeFormat(locale, clockOptions()).format(date) });
}

function formatUsageCountdown(resetAt: number | null, now: number, locale: string) {
  if (resetAt === null) return null;
  const minutes = Math.max(0, Math.floor((resetAt - now / 1000) / 60));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const unit = (value: number, unit: "day" | "hour" | "minute", unitDisplay: "narrow" | "long") =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay }).format(value);
  if (days) return { compact: unit(days, "day", "narrow"), full: `${unit(days, "day", "long")} ${unit(hours % 24, "hour", "long")}` };
  const value = hours || minutes;
  const name = hours ? "hour" : "minute";
  return { compact: unit(value, name, "narrow"), full: unit(value, name, "long") };
}

function epochSeconds(value: string | null): number | null {
  if (!value) return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? Math.trunc(milliseconds / 1000) : null;
}

export function PersistentSessionWeeklyUsage({ node, gauges, loading, loadState, evaluatedAtMs, onRetry, onNextNode }: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const percentFormat = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const numberFormat = new Intl.NumberFormat(locale);
  const message = emptyMessage({ node, gauges, loading, loadState }, t);
  const claudeProvider = node?.providers.claude;
  const claudePool = claudeProvider?.mode === "pool" ? claudeProvider.pool : null;
  const claudeAccounts = claudeProvider?.mode === "pool" && claudeProvider.accounts
    ? claudeProvider.accounts
        .map((account, index) => ({ account, index }))
        .filter(({ account }) => account.enabled)
        .sort((left, right) => {
          const leftPriority = left.account.priority;
          const rightPriority = right.account.priority;
          if (leftPriority === null && rightPriority === null) return left.index - right.index;
          if (leftPriority === null) return 1;
          if (rightPriority === null) return -1;
          return leftPriority - rightPriority || left.index - right.index;
        })
        .map(({ account }) => account)
    : [];
  const multiAccount = claudeAccounts.length >= 2;
  const [accountSelection, setAccountSelection] = useState<{ nodeId: string | null; accountId: string | null }>({ nodeId: null, accountId: null });
  const activeIndex = multiAccount && accountSelection.nodeId === node?.nodeId
    ? Math.max(0, claudeAccounts.findIndex(account => account.id === accountSelection.accountId))
    : 0;
  const selectedAccount = multiAccount ? claudeAccounts[activeIndex] : null;
  const selectedScopedWindow = selectedAccount ? mostUsedScopedWindow(selectedAccount.usage) : null;
  const anyAccountHasScoped = multiAccount && claudeAccounts.some(account => mostUsedScopedWindow(account.usage));
  const accountActionsRef = useRef<HTMLDivElement>(null);
  const pendingAccountFocus = useRef<string | null>(null);
  const selectAccount = (index: number, focusLabel: string) => {
    const nextAccount = claudeAccounts[index];
    if (!node || !nextAccount) return;
    pendingAccountFocus.current = focusLabel;
    setAccountSelection({ nodeId: node.nodeId, accountId: nextAccount.id });
  };
  useLayoutEffect(() => {
    const label = pendingAccountFocus.current;
    if (!label) return;
    pendingAccountFocus.current = null;
    const button = Array.from(accountActionsRef.current?.querySelectorAll("button") ?? [])
      .find(candidate => candidate.getAttribute("aria-label") === label);
    button?.focus();
  }, [activeIndex, node?.nodeId]);
  const showPoolCount = !!claudePool && claudePool.total_count >= 2;
  const fullyBlocked = showPoolCount && claudePool.available_count === 0;
  const releaseLabel = fullyBlocked ? localReleaseTime(claudePool?.earliest_available_at ?? null, t, locale) : null;
  const fallbackGauges: DisplayGauge[] = gauges.map(gauge => ({ ...gauge }));
  if (showPoolCount && !fallbackGauges.some(gauge => gauge.id === "claude")) {
    fallbackGauges.unshift({
      id: "claude",
      label: "Claude",
      remainingPercent: fullyBlocked ? 0 : claudePool.best_weekly_remaining_percent,
      resetAt: epochSeconds(claudePool.best_weekly_resets_at),
    });
  }
  let displayGauges: DisplayGauge[] = fallbackGauges;
  if (multiAccount && selectedAccount) {
    const sevenDay = selectedAccount.usage.seven_day;
    const blockedAll = selectedAccount.blocked?.scope === "all";
    const remaining = sevenDay
      ? Math.min(100, Math.max(0, 100 - sevenDay.used_percent))
      : blockedAll ? 0 : null;
    const selectedGauges: DisplayGauge[] = [{
      id: "claude",
      label: "Claude",
      remainingPercent: remaining,
      resetAt: epochSeconds(sevenDay?.resets_at ?? null),
    }];
    if (selectedScopedWindow) {
      selectedGauges.push({
        id: "scoped",
        label: selectedScopedWindow.label,
        remainingPercent: Math.min(100, Math.max(0, 100 - selectedScopedWindow.used_percent)),
        resetAt: epochSeconds(selectedScopedWindow.resets_at),
      });
    }
    displayGauges = [...selectedGauges, ...fallbackGauges.filter(gauge => gauge.id !== "claude" && gauge.id !== "scoped")];
  }
  const stale = loadState === "connectionError" && displayGauges.length > 0;
  const fetchedAt = stale && node?.fetchedAt ? Date.parse(node.fetchedAt) : NaN;
  const updatedLabel = Number.isFinite(fetchedAt)
    ? t("persistent.usage.lastUpdated", { time: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", ...clockOptions() }).format(fetchedAt) })
    : t("persistent.usage.waitingUpdate");
  const placeholders = displayGauges.length === 0 ? 2 : 0;
  const placeholderRow = (key: string) => <div className="persistent-session-weekly-usage-row is-placeholder" aria-hidden="true" key={key}>
    <div className="persistent-session-weekly-usage-labels persistent-session-weekly-usage-placeholder-labels" />
    <div className="persistent-session-weekly-usage-track" />
  </div>;
  const placeholderRows = Array.from({ length: placeholders }, (_, index) => placeholderRow(`placeholder-${index}`));
  const missingScopedPlaceholder = multiAccount && anyAccountHasScoped && !selectedScopedWindow
    ? placeholderRow("scoped-placeholder")
    : null;
  const accountGaugeId = selectedScopedWindow ? "scoped" : "claude";
  const prevAccountLabel = t("persistent.usage.prevAccount");
  const nextAccountLabel = t("persistent.usage.nextAccount");

  return <div
    className="persistent-session-weekly-usage"
    role="group"
    aria-label={t("persistent.usage.title")}
    title={stale && updatedLabel ? t("persistent.usage.stale", { detail: updatedLabel }) : undefined}
    data-testid="persistent-session-weekly-usage"
  >
    {displayGauges.length === 0 ? placeholderRows : missingScopedPlaceholder}
    {displayGauges.length ? displayGauges.map(gauge => {
      const claudeSelected = multiAccount && gauge.id === "claude";
      const bestWeekly = claudePool?.best_weekly_remaining_percent;
      const remaining = claudeSelected
        ? gauge.remainingPercent
        : gauge.id === "claude" && fullyBlocked
          ? 0
          : gauge.id === "claude" && showPoolCount && bestWeekly !== null && bestWeekly !== undefined
            ? bestWeekly
            : gauge.remainingPercent;
      const resetAt = claudeSelected
        ? gauge.resetAt
        : gauge.id === "claude" && showPoolCount
          ? epochSeconds(claudePool?.best_weekly_resets_at ?? null) ?? gauge.resetAt
          : gauge.resetAt;
      const used = weeklyUsedPercent(remaining);
      const percent = used === null ? "—" : percentFormat.format(used / 100);
      const warning = used !== null && used >= 80;
      const elapsed = sevenDayElapsedFraction(resetAt, evaluatedAtMs);
      const countdown = remaining === null ? null : formatUsageCountdown(resetAt, evaluatedAtMs, locale);
      const blockedRelease = claudeSelected && selectedAccount?.blocked?.scope === "all"
        ? localReleaseTime(selectedAccount.blocked.until, t, locale)
        : null;
      const recoveryTime = gauge.id === "claude"
        ? claudeSelected ? blockedRelease : fullyBlocked ? releaseLabel : null
        : null;
      const fullCountdown = recoveryTime
        ? t("persistent.usage.recovery", { time: recoveryTime })
        : countdown?.full;
      const compactCountdown = recoveryTime ?? countdown?.compact;
      const countdownLabel = fullCountdown
        ? recoveryTime ? fullCountdown : t("persistent.usage.resetIn", { time: fullCountdown })
        : undefined;
      const countState = claudePool?.available_count === 0 ? "danger" : claudePool && claudePool.available_count < claudePool.total_count ? "warn" : undefined;
      const accountName = multiAccount && selectedAccount
        ? selectedAccount.email.trim() || selectedAccount.id
        : null;
      const showAccount = multiAccount && !!selectedAccount && gauge.id === accountGaugeId;
      return <div className="persistent-session-weekly-usage-row" key={gauge.id}>
        <div className="persistent-session-weekly-usage-labels">
          <span className="persistent-session-weekly-usage-provider">
            {gauge.label}
            {gauge.id === "claude" && showPoolCount && claudePool ? <span className="persistent-session-weekly-usage-pool-count" data-warn={countState === "warn" || undefined} data-danger={countState === "danger" || undefined}>{numberFormat.format(claudePool.available_count)}/{numberFormat.format(claudePool.total_count)}</span> : null}
          </span>
          {compactCountdown ? <span className="persistent-session-weekly-usage-countdown" aria-label={countdownLabel}>{compactCountdown}</span> : null}
          <strong className={warning ? "is-warning" : undefined}>{percent}</strong>
        </div>
        <WeeklyQuotaBar
          usedPercent={used}
          elapsed={elapsed}
          elapsedVar="--usage-elapsed"
          className={`persistent-session-weekly-usage-bar${warning ? " is-warning" : ""}`}
          trackClassName={`persistent-session-weekly-usage-track persistent-session-weekly-usage-track--week${warning ? " is-warning" : ""}`}
          cursorClassName="persistent-session-weekly-usage-pace-cursor"
          fillTag="i"
          role={remaining === null ? undefined : "progressbar"}
          aria-hidden={remaining === null || undefined}
          aria-label={remaining === null ? undefined : t("persistent.usage.provider", { provider: gauge.label })}
          aria-valuemin={remaining === null ? undefined : 0}
          aria-valuemax={remaining === null ? undefined : 100}
          aria-valuenow={used ?? undefined}
          aria-valuetext={remaining === null ? undefined : percent}
        />
        {showAccount && accountName ? <div className="persistent-session-weekly-usage-account">
          <span className="persistent-session-weekly-usage-account-name" data-selectable="true" data-v3-selectable-content="true" title={accountName}>{accountName}</span>
          <div className="persistent-session-weekly-usage-account-actions" ref={accountActionsRef}>
            <DashboardIconCap appearance="bare" size="small" label={prevAccountLabel} onClick={() => selectAccount((activeIndex - 1 + claudeAccounts.length) % claudeAccounts.length, prevAccountLabel)}>
              <ChevronLeft className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
            </DashboardIconCap>
            <DashboardIconCap appearance="bare" size="small" label={nextAccountLabel} onClick={() => selectAccount((activeIndex + 1) % claudeAccounts.length, nextAccountLabel)}>
              <ChevronRight className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
            </DashboardIconCap>
          </div>
        </div> : null}
      </div>;
    }) : message || loadState === "connectionError" ? <div className="persistent-session-weekly-usage-row is-status">
      <div className="persistent-session-weekly-usage-labels">
        <span className="persistent-session-weekly-usage-status" role="status">{message}</span>
        {loadState === "connectionError" ? <DashboardIconCap appearance="bare" size="small" className="persistent-session-weekly-usage-retry" label={t("persistent.usage.retry")} disabled={loading} onClick={onRetry}>
          <RefreshCw className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
        </DashboardIconCap> : null}
      </div>
      <div className="persistent-session-weekly-usage-track" aria-hidden="true" />
    </div> : null}
    {node ? <button type="button" className="persistent-session-weekly-usage-node" aria-label={t("persistent.usage.switchNode", { node: node.nodeId })} onClick={onNextNode}>
      <span>{node.nodeId}</span><ChevronRight className="persistent-session-weekly-usage-chevron size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
    </button> : <div className="persistent-session-weekly-usage-node is-placeholder" aria-hidden="true" />}
  </div>;
}
