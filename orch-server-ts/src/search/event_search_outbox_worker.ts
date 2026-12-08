import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";

const DEFAULT_INTERVAL_MS = 1_000;
const DEFAULT_BATCH_SIZE = 100;
const MAX_BACKOFF_MS = 30_000;

export type EventSearchOutboxWorkerOptions = {
  readonly resolveSql: LiveDbSqlResolver["resolveSql"];
  readonly warn: (message: string) => void;
  readonly intervalMs?: number;
  readonly batchSize?: number;
};

export class EventSearchOutboxWorker {
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private active = false;
  private dirty = false;
  private consecutiveFailures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;

  constructor(private readonly options: EventSearchOutboxWorkerOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.schedule(0);
  }

  poke(): void {
    if (this.running) this.dirty = true;
    else if (this.consecutiveFailures === 0) this.run();
  }

  stop(): void {
    this.active = false;
    clearTimeout(this.timer);
  }

  async drain(): Promise<void> {
    await this.running;
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), delayMs);
    this.timer.unref?.();
  }

  private run(): void {
    if (!this.active || this.running) return;
    clearTimeout(this.timer);
    this.running = this.processBatches().finally(() => {
      this.running = undefined;
      if (this.active) this.schedule(this.nextDelayMs());
    });
  }

  private async processBatches(): Promise<void> {
    try {
      const sql = await this.options.resolveSql();
      let processed: number;
      do {
        this.dirty = false;
        const rows = await sql`SELECT process_event_search_outbox_batch(${this.batchSize}) AS processed`;
        processed = Number(rows[0]?.processed ?? 0);
        this.consecutiveFailures = 0;
      } while (this.active && (this.dirty || processed >= this.batchSize));
    } catch (error) {
      this.consecutiveFailures += 1;
      this.options.warn(
        `event search outbox drain failed; retrying in ${this.nextDelayMs()}ms: ${String(error)}`,
      );
    }
  }

  private nextDelayMs(): number {
    return Math.min(MAX_BACKOFF_MS, this.intervalMs * 2 ** this.consecutiveFailures);
  }
}
