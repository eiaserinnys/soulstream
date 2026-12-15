import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionStatisticsDailyService, resetSessionStatisticsTimezone } from "../src/usage/session_statistics_daily_service.js";
import { calculateSessionStatisticsDay, statisticsLiveDays, statisticsShiftDay, type QuietTickMemory } from "../src/usage/session_statistics_daily_calculator.js";
import { createSessionStatisticsDailyState, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, type SessionStatisticsDailyState } from "../src/usage/session_statistics_daily_state.js";
import type { SessionStatisticsReadRequest, SessionStatisticsReadResult } from "../src/usage/session_statistics_types.js";
import { read, usageRow } from "./fixtures/session_statistics_aggregation.fixtures.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();
const CATALOG = catalog.snapshot();


const services: SessionStatisticsDailyService[] = [];
afterEach(() => services.splice(0).forEach(service => service.close()));

function fixture() {
  const metadata: SessionStatisticsReadResult = read([usageRow()]);
  const input: SessionStatisticsReadRequest = { query: metadata.query, timezone: "Asia/Seoul", asOf: metadata.asOf,
    access: { restricted: false, allowedFolderIds: [] }, visibleFolders: [], day: null };
  const saved = { ...createSessionStatisticsDailyState(metadata, "2026-10-19", CATALOG), sourceMaxEventId: "20" };
  const daily = { load: vi.fn(async (_since: string, _before: string, _version: number, _ids?: readonly string[]) => [saved]), sourceMax: vi.fn(async () => new Map([["2026-10-19", "20"]])),
    factsChangedSince: vi.fn(async (_since: string, _before: string, _receiptsSince: Date | null) =>
      ({ changed: true, probedAt: new Date("2026-10-20T00:00:00.000Z") })),
    save: vi.fn(async (_state: SessionStatisticsDailyState, _maximum: string) => {}), withLock: vi.fn(async (work: () => Promise<void>) => { await work(); return true; }) };
  const repository = { daily, readMetadata: vi.fn(async () => ({ ...metadata, rows: [] as SessionStatisticsReadResult["rows"] })),
    readSlice: vi.fn(async (_input: SessionStatisticsReadRequest, _day: string) => metadata), read: vi.fn(async () => metadata) };
  return { metadata, input, saved, daily, repository };
}

describe("daily statistics scheduling and live cache", () => {
  it("clears batches and live values before restarting the calculator in the new timezone", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const asOf = f.metadata.asOf;
      const inputA = { ...f.input, timezone: "Asia/Tokyo", asOf };
      const inputB = { ...inputA, timezone: "Pacific/Auckland" };
      const service = new SessionStatisticsDailyService(async () => f.repository, catalog, () => new Date(asOf));
      services.push(service);
      await service.getOverview(inputA);
      await service.getDay({ ...inputA, day: "2026-10-20" });
      await vi.advanceTimersByTimeAsync(1);
      expect(f.daily.withLock).toHaveBeenCalled();
      const cachedReads = f.repository.readSlice.mock.calls.length;
      await service.getOverview(inputA);
      await service.getDay({ ...inputA, day: "2026-10-20" });
      expect(f.repository.readSlice).toHaveBeenCalledTimes(cachedReads);
      const removeBatches = vi.fn(async () => {});
      await resetSessionStatisticsTimezone(service, removeBatches, async () => inputB);
      expect(removeBatches).toHaveBeenCalledOnce();
      expect(f.repository.readSlice.mock.calls.length).toBeGreaterThan(cachedReads);
      const afterRestart = f.repository.readSlice.mock.calls.length;
      await service.getDay({ ...inputB, day: "2026-10-20" });
      expect(f.repository.readSlice.mock.calls.length).toBeGreaterThan(afterRestart);
      const previousTicks = f.daily.withLock.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      expect(f.daily.withLock.mock.calls.length).toBeGreaterThan(previousTicks);
      expect(f.repository.readMetadata).toHaveBeenLastCalledWith(expect.objectContaining({ timezone: "Pacific/Auckland" }));
    } finally { vi.useRealTimers(); }
  }, 60_000);
  it.each(["all", "month"] as const)("returns only ready days for a long %s range", async period => {
    const f = fixture();
    const dates = Array.from({ length: 40 }, (_, i) => statisticsShiftDay("2026-09-10", i));
    const metadata = { ...f.metadata, range: { ...f.metadata.range, period,
      since: dates[0]!, effective_until: "2026-10-20", until: "2026-10-20", bucket: "month" as const } };
    f.repository.readMetadata.mockResolvedValue(metadata);
    const service = new SessionStatisticsDailyService(async () => f.repository, catalog, () => new Date(f.metadata.asOf));
    service.close();
    f.daily.load.mockImplementation(async (_since, _before, version) => version === SESSION_STATISTICS_DAILY_AGGREGATION_VERSION
      ? dates.slice(-10).map(day => ({ ...f.saved, day })) : []);
    const actual = await service.getOverview({ ...f.input, query: { ...f.input.query, period } });
    expect(actual.totals.metrics.total_tokens).toBe(1200);
    expect(actual.unprepared_days).toEqual({ count: 30, from: dates[0], to: dates[29] });
    expect(f.repository.read).not.toHaveBeenCalled();
  });

  it.each([2, 0])("returns covered days and reports missing dates with %i ready days", async readyCount => {
    const f = fixture();
    const dates = Array.from({ length: 10 }, (_, i) => statisticsShiftDay("2026-10-10", i));
    f.repository.readMetadata.mockResolvedValue({ ...f.metadata, range: { ...f.metadata.range,
      since: dates[0]!, effective_until: "2026-10-20", until: "2026-10-20" } });
    f.daily.load.mockImplementation(async (_since, _before, version) => version === SESSION_STATISTICS_DAILY_AGGREGATION_VERSION
      ? dates.slice(0, readyCount).map(day => ({ ...f.saved, day })) : []);
    const service = new SessionStatisticsDailyService(async () => f.repository, catalog, () => new Date(f.metadata.asOf));
    service.close();
    const result = await service.getOverview(f.input);
    expect(result.unprepared_days).toEqual({ count: 10 - readyCount, from: dates[readyCount], to: dates.at(-1) });
    if (readyCount > 0) expect(result.totals.metrics.total_tokens).toBe(readyCount * 120);
    expect(f.repository.read).not.toHaveBeenCalled();
  });
  it("keeps yesterday live before 02:00 KST and closes it at 02:00", () => {
    expect(statisticsLiveDays("2026-10-19T16:00:00Z", "Asia/Tokyo")).toEqual(["2026-10-19", "2026-10-20"]);
    expect(statisticsLiveDays("2026-10-19T17:00:00Z", "Asia/Tokyo")).toEqual(["2026-10-20"]);
  });

  it("waits on a cold live slice, reuses it, and returns stale data while refreshing", async () => {
    const f = fixture();
    let time = Date.parse(f.metadata.asOf);
    const service = new SessionStatisticsDailyService(async () => f.repository, catalog, () => new Date(time));
    services.push(service);
    const first = await service.getOverview(f.input);
    expect(first.unprepared_days).toBeUndefined();
    const calls = f.repository.readSlice.mock.calls.length;
    await service.getOverview(f.input);
    expect(f.repository.readSlice).toHaveBeenCalledTimes(calls);
    time += 61_000;
    let release!: (value: SessionStatisticsReadResult) => void;
    f.repository.readSlice.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const stale = await service.getOverview({ ...f.input, asOf: new Date(time).toISOString() });
    expect(stale.as_of).toBe(first.as_of);
    expect(stale.totals.metrics).toEqual(first.totals.metrics);
    release(f.metadata);
    expect(f.repository.read).not.toHaveBeenCalled();
  });

  it("fills a missing day live even if no stored day is ready", async () => {
    const f = fixture();
    f.daily.load.mockResolvedValue([]);
    const service = new SessionStatisticsDailyService(async () => f.repository, catalog, () => new Date(f.metadata.asOf));
    services.push(service);
    const result = await service.getOverview(f.input);
    expect(result.unprepared_days).toBeUndefined();
    expect(f.repository.readSlice).toHaveBeenCalledWith(expect.anything(), "2026-10-19");
    expect(f.repository.read).not.toHaveBeenCalled();
  });

  it("fills one missing stored day from a slice without using the full scan", async () => {
    const f = fixture();
    const input = { ...f.input, asOf: "2026-10-21T00:00:00.000Z" };
    const readOverviewSlice = vi.fn(async (_input: SessionStatisticsReadRequest, _day: string) => ({
      ...f.metadata, asOf: input.asOf,
    }));
    Object.assign(f.repository, { readOverviewSlice });
    f.repository.readMetadata.mockResolvedValue({
      ...f.metadata,
      asOf: input.asOf,
      range: { ...f.metadata.range, effective_until: "2026-10-22" },
    });
    const service = new SessionStatisticsDailyService(async () => f.repository, catalog, () => new Date(input.asOf));
    services.push(service);

    const result = await service.getOverview(input);
    expect(result.unprepared_days).toBeUndefined();

    expect(f.repository.read).not.toHaveBeenCalled();
    expect(readOverviewSlice.mock.calls.map(([, day]) => day)).toEqual(["2026-10-20", "2026-10-21"]);
    const sliceCalls = readOverviewSlice.mock.calls.length;
    await service.getOverview(input);
    expect(readOverviewSlice).toHaveBeenCalledTimes(sliceCalls);
  });

  it("recalculates one recent changed date under the advisory lock", async () => {
    const f = fixture();
    f.daily.sourceMax.mockResolvedValue(new Map([["2026-10-19", "21"]]));
    expect(await calculateSessionStatisticsDay(f.repository, f.input, CATALOG)).toBe(true);
    expect(f.daily.withLock).toHaveBeenCalledTimes(1);
    expect(f.daily.save).toHaveBeenCalledTimes(1);
    expect(f.daily.save.mock.calls[0]?.[1]).toBe("21");
    expect(f.repository.readSlice).toHaveBeenCalledWith(expect.anything(), "2026-10-19", { statementTimeoutMs: 180_000 });
  });

  it("reads live screen days without overriding the statement timeout", async () => {
    const f = fixture();
    const service = new SessionStatisticsDailyService(async () => f.repository, catalog, () => new Date(f.metadata.asOf));
    service.close();

    await service.getOverview(f.input);
    await service.getDay({ ...f.input, day: statisticsLiveDays(f.input.asOf, f.input.timezone).at(-1)! });

    expect(f.repository.readSlice).toHaveBeenCalled();
    for (const call of f.repository.readSlice.mock.calls) expect(call).toHaveLength(2);
  });

  it("skips the recent-days max scan on an idle tick and runs it again once a late fact arrives", async () => {
    const f = fixture();
    const quiet: { memory: QuietTickMemory } = { memory: undefined };
    const tick = () => calculateSessionStatisticsDay(f.repository, f.input, CATALOG, quiet);

    expect(await tick()).toBe(false);
    expect(f.daily.sourceMax).toHaveBeenCalledTimes(1);
    expect(f.daily.factsChangedSince.mock.calls[0]?.[2]).toBeNull();

    f.daily.factsChangedSince.mockResolvedValue({ changed: false, probedAt: new Date("2026-10-20T00:01:00.000Z") });
    expect(await tick()).toBe(false);
    expect(await tick()).toBe(false);
    expect(f.daily.sourceMax).toHaveBeenCalledTimes(1);
    expect(f.daily.save).not.toHaveBeenCalled();
    expect(f.daily.factsChangedSince.mock.calls[1]?.[2]).toBeInstanceOf(Date);

    f.daily.factsChangedSince.mockResolvedValue({ changed: true, probedAt: new Date("2026-10-20T00:02:00.000Z") });
    f.daily.sourceMax.mockResolvedValue(new Map([["2026-10-19", "21"]]));
    expect(await tick()).toBe(true);
    expect(f.daily.sourceMax).toHaveBeenCalledTimes(2);
    expect(f.daily.save.mock.calls[0]?.[1]).toBe("21");
  });

  it("scans again when the recent-days window moves to a new day", async () => {
    const f = fixture();
    const quiet: { memory: QuietTickMemory } = { memory: undefined };
    await calculateSessionStatisticsDay(f.repository, f.input, CATALOG, quiet);
    f.daily.factsChangedSince.mockResolvedValue({ changed: false, probedAt: new Date("2026-10-20T00:01:00.000Z") });
    await calculateSessionStatisticsDay(f.repository, f.input, CATALOG, quiet);
    expect(f.daily.sourceMax).toHaveBeenCalledTimes(1);

    const nextDay = { ...f.input, asOf: new Date(Date.parse(f.input.asOf) + 24 * 60 * 60 * 1000).toISOString() };
    await calculateSessionStatisticsDay(f.repository, nextDay, CATALOG, quiet);
    expect(f.daily.factsChangedSince.mock.calls.at(-1)?.[2]).toBeNull();
    expect(f.daily.sourceMax).toHaveBeenCalledTimes(2);
  });
});
