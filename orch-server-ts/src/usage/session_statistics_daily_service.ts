import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import type { UsageStatsOverview } from "@soulstream/wire-schema/session-statistics";
import { buildDailyDay, buildDailyOverview } from "./session_statistics_daily_merge.js";
import { createSessionStatisticsDailyState, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION,
  type SessionStatisticsDailyState } from "./session_statistics_daily_state.js";
import { calculateSessionStatisticsDay, statisticsLiveDays, statisticsShiftDay, type QuietTickMemory } from "./session_statistics_daily_calculator.js";
import { resolveSessionStatisticsDay } from "./session_statistics_period.js";
import { SessionStatisticsService } from "./session_statistics_service.js";
import { clearSessionStatisticsDateCache } from "./session_statistics_scope.js";
import type { SessionStatisticsReadRequest, SessionStatisticsReadResult, SessionStatisticsRepositoryPort } from "./session_statistics_types.js";

/** Same shape as the event ingress warn sink: structured fields first, a sentence second. */
export type SessionStatisticsWarnSink = (fields: Record<string, unknown>, message: string) => void;

const MAX_FAILURE_MESSAGE_CHARS = 200;

type LiveEntry = { value?: SessionStatisticsDailyState; refreshing?: Promise<SessionStatisticsDailyState> };

export async function resetSessionStatisticsTimezone(
  service: SessionStatisticsDailyService | undefined,
  deleteBatches: () => Promise<void>,
  inputProvider?: () => Promise<SessionStatisticsReadRequest>,
): Promise<void> {
  await service?.stopBackground();
  await deleteBatches();
  service?.clearCache();
  clearSessionStatisticsDateCache();
  if (service && inputProvider) {
    service.resume();
    await service.startBackground(inputProvider);
  }
}

/** Persistence + a 60-second stale-while-revalidate live tail; public DTOs stay unchanged. */
export class SessionStatisticsDailyService extends SessionStatisticsService {
  private readonly live = new Map<string, LiveEntry>();
  private readonly liveOverview = new Map<string, LiveEntry>();
  private timer?: ReturnType<typeof setTimeout>;
  private calculation?: Promise<void>;
  private started = false;
  private closed = false;

  constructor(private readonly dailyRepositoryProvider: () => Promise<SessionStatisticsRepositoryPort>,
    modelCatalog: ModelCatalogSource,
    private readonly now: () => Date = () => new Date(),
    private readonly warn: SessionStatisticsWarnSink = (fields) => console.warn(fields)) {
    super(dailyRepositoryProvider, modelCatalog);
  }

  protected override async loadOverview(input: SessionStatisticsReadRequest) {
    const prepared = await this.prepare(input, "overview");
    return prepared === null ? super.loadOverview(input)
      : { ...buildDailyOverview(prepared.read, prepared.days, this.modelCatalog.snapshot()),
        ...(prepared.unpreparedDays ? { unprepared_days: prepared.unpreparedDays } : {}) };
  }

  protected override async loadDay(input: SessionStatisticsReadRequest & { day: string }) {
    const prepared = await this.prepare(input, "day");
    return prepared === null ? super.loadDay(input)
      : buildDailyDay(prepared.read, prepared.days, input.day, this.modelCatalog.snapshot());
  }

  close(): void {
    this.closed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.started = false;
  }

  resume(): void { this.closed = false; }
  async stopBackground(): Promise<void> { this.close(); await this.calculation; }
  override clearCache(): void { super.clearCache(); this.live.clear(); this.liveOverview.clear(); }

  async startBackground(inputProvider?: () => Promise<SessionStatisticsReadRequest>): Promise<void> {
    if (inputProvider === undefined || this.closed) return;
    try {
      const input = await inputProvider();
      if (this.closed) return;
      this.startCalculator(input);
      const repository = await this.dailyRepositoryProvider();
      const today = statisticsLiveDays(this.now().toISOString(), input.timezone).at(-1)!;
      void this.liveOverviewDay(repository, input, today).catch(error => this.reportFailure("start_overview", error));
    } catch (error) {
      this.reportFailure("start", error);
    }
  }

  private async prepare(input: SessionStatisticsReadRequest, mode: "overview" | "day" = "day"): Promise<{
    read: SessionStatisticsReadResult; days: SessionStatisticsDailyState[];
    unpreparedDays?: UsageStatsOverview["unprepared_days"];
  } | null> {
    const repository = await this.dailyRepositoryProvider();
    if (!repository.daily || !repository.readMetadata || !repository.readSlice) return null;
    const read = await repository.readMetadata(input);
    if (input.day !== null) resolveSessionStatisticsDay(input.day, read.range, input.asOf);
    this.startCalculator(input);
    const liveDays = statisticsLiveDays(input.asOf, input.timezone);
    const storedBefore = liveDays[0]! < read.range.effective_until ? liveDays[0]! : read.range.effective_until;
    const sessionIds = read.sessions.map(session => session.sessionId);
    const stored = read.range.since >= storedBefore ? [] : input.day === null && repository.daily.loadOverview
      ? await repository.daily.loadOverview(read.range.since, storedBefore, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, input, sessionIds)
      : await repository.daily.load(read.range.since, storedBefore, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, sessionIds);
    const available = new Set(stored.map(day => day.day));
    const missingDays: string[] = [];
    for (let date = read.range.since; date < storedBefore; date = statisticsShiftDay(date, 1)) {
      if (!available.has(date)) missingDays.push(date);
    }
    const days: SessionStatisticsDailyState[] = [...stored];
    const unpreparedDays = missingDays.length > 7
      ? { count: missingDays.length, from: missingDays[0]!, to: missingDays[missingDays.length - 1]! }
      : undefined;
    if (!unpreparedDays) {
      for (const date of missingDays) {
        days.push(await (mode === "overview" ? this.liveOverviewDay(repository, input, date)
          : this.liveDay(repository, input, date)));
      }
    }
    for (const day of liveDays) {
      if (day < read.range.since || day >= read.range.effective_until) continue;
      days.push(await (mode === "overview" ? this.liveOverviewDay(repository, input, day)
        : this.liveDay(repository, input, day)));
    }
    for (const day of this.live.keys()) if (!liveDays.includes(day)) this.live.delete(day);
    const overviewDays = new Set([...liveDays, ...missingDays]);
    for (const day of this.liveOverview.keys()) if (!overviewDays.has(day)) this.liveOverview.delete(day);
    const liveAsOf = days.filter(day => liveDays.includes(day.day)).map(day => day.asOf).sort()[0];
    return { read: liveAsOf === undefined ? read : { ...read, asOf: liveAsOf }, days, unpreparedDays };
  }

  private liveOverviewDay(repository: SessionStatisticsRepositoryPort, input: SessionStatisticsReadRequest,
    day: string): Promise<SessionStatisticsDailyState> {
    let entry = this.liveOverview.get(day);
    if (entry === undefined) { entry = {}; this.liveOverview.set(day, entry); }
    const target = entry;
    const sliceInput = { ...input, day: null, query: { period: "all" as const, anchor: day },
      access: { restricted: false, allowedFolderIds: [] } };
    const readSlice = () => repository.readOverviewSlice
      ? repository.readOverviewSlice(sliceInput, day)
      : repository.readSlice!(sliceInput, day);
    const createState = (read: SessionStatisticsReadResult) => createSessionStatisticsDailyState(read, day,
      this.modelCatalog.snapshot(), { includeMaterial: false });
    if (target.value && Date.parse(target.value.asOf) > Date.parse(input.asOf)) {
      return readSlice().then(createState);
    }
    if (!target.value || Date.parse(input.asOf) - Date.parse(target.value.asOf) >= 60_000) {
      target.refreshing ??= readSlice().then(read => {
        const value = createState(read);
        target.value = value;
        return value;
      }).finally(() => { target.refreshing = undefined; });
      if (target.value) void target.refreshing.catch(error => this.reportFailure("overview_live", error));
    }
    return target.value ? Promise.resolve(target.value) : target.refreshing!;
  }

  private liveDay(repository: SessionStatisticsRepositoryPort, input: SessionStatisticsReadRequest,
    day: string): Promise<SessionStatisticsDailyState> {
    let entry = this.live.get(day);
    if (entry === undefined) { entry = {}; this.live.set(day, entry); }
    const target = entry;
    if (target.value && Date.parse(target.value.asOf) > Date.parse(input.asOf)) {
      // Historical verification must not consume a snapshot from its future.
      return repository.readSlice!({ ...input, query: { period: "all", anchor: day } }, day)
        .then(read => createSessionStatisticsDailyState(read, day, this.modelCatalog.snapshot()));
    }
    if (!target.value || Date.parse(input.asOf) - Date.parse(target.value.asOf) >= 60_000) {
      target.refreshing ??= repository.readSlice!({ ...input, day: null,
        query: { period: "all", anchor: day }, access: { restricted: false, allowedFolderIds: [] } }, day)
        .then(read => { const value = createSessionStatisticsDailyState(read, day, this.modelCatalog.snapshot());
          target.value = value; return value; })
        .finally(() => { target.refreshing = undefined; });
      if (target.value) void target.refreshing.catch(error => this.reportFailure("day_live", error));
    }
    return target.value ? Promise.resolve(target.value) : target.refreshing!;
  }

  private startCalculator(input: SessionStatisticsReadRequest): void {
    if (this.started || this.closed) return;
    this.started = true;
    const quiet: { memory: QuietTickMemory } = { memory: undefined };
    const tick = async () => {
      if (this.closed) return;
      let computed = false;
      try {
        computed = await calculateSessionStatisticsDay(await this.dailyRepositoryProvider(), {
          ...input, day: null, asOf: this.now().toISOString(),
        }, this.modelCatalog.snapshot(), quiet, error => this.reportFailure("probe", error));
      } catch (error) { this.reportFailure("tick", error); }
      if (!this.closed) {
        this.timer = setTimeout(run, computed ? 0 : 60_000);
        this.timer.unref();
      }
    };
    const run = () => { this.calculation = tick().finally(() => { this.calculation = undefined; }); };
    this.timer = setTimeout(run, 0);
    this.timer.unref();
  }

  /** One warning per failure; never the query text, bound values, or the stack. */
  private reportFailure(site: string, error: unknown): void {
    const code = error !== null && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code.slice(0, 32) : undefined;
    const message = error instanceof Error ? error.message : String(error);
    this.warn({
      cause_code: "SESSION_STATISTICS_DAILY_REFRESH_FAILED",
      site,
      error_name: error instanceof Error ? error.name : typeof error,
      error_code: code,
      message: message.slice(0, MAX_FAILURE_MESSAGE_CHARS),
    }, "session statistics daily refresh failed");
  }
}
