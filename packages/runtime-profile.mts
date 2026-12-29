import { appendFileSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createHistogram, monitorEventLoopDelay, type Histogram } from "node:perf_hooks";
import { getHeapStatistics, getHeapSpaceStatistics } from "node:v8";

function percentiles(h: Histogram) {
  if (!h.count) return null;
  const ms = (p: number) => h.percentile(p) / 1e6;
  return { count: h.count, p50: ms(50), p95: ms(95), p99: ms(99) };
}

function pssBytes() {
  if (process.platform !== "linux") return null;
  try {
    const match = /^Pss:\s+(\d+)/m.exec(readFileSync("/proc/self/smaps_rollup", "utf8"));
    return match ? Number(match[1]) * 1024 : null;
  } catch { return null; }
}

export function startProfile(service: "orch" | "soul" | "mcp" | "runner") {
  const dir = process.env.SOUL_PROFILE_DIR;
  if (!dir) return;
  const path = join(dir, service + "-" + process.pid);
  const loop = monitorEventLoopDelay({ resolution: 20 });
  const routes = new Map<string, ReturnType<typeof createHistogram>>();
  loop.enable();

  function record(method: string, template: string | undefined, elapsedMs: number) {
    const key = template ? method + " " + template : "unmatched";
    let histogram = routes.get(key);
    if (!histogram) {
      histogram = createHistogram({ figures: 2 });
      routes.set(key, histogram);
    }
    if (Number.isFinite(elapsedMs)) histogram.record(Math.max(1, Math.round(elapsedMs * 1e6)));
  }

  function flush() {
    try {
      const memory = process.memoryUsage();
      const heap = getHeapStatistics();
      const pss = pssBytes();
      const marker = path + ".snapshot";
      // A raw V8 object graph contains secrets. Export space totals only.
      const snapshot = existsSync(marker) ? { status: "ok", spaces: getHeapSpaceStatistics() } : undefined;
      const sample = {
        service, pid: process.pid, at: Date.now(), cpuUs: process.cpuUsage(),
        memory, heap, pss, snapshot,
        rssOutsideV8HeapEstimate: memory.rss - heap.total_physical_size,
        pssOutsideV8HeapEstimate: pss === null ? null : pss - heap.total_physical_size,
        loopMs: percentiles(loop),
        routes: Object.fromEntries(Array.from(routes, ([key, h]) => [key, percentiles(h)])),
      };
      appendFileSync(path + ".jsonl", JSON.stringify(sample) + "\n", { mode: 0o600 });
      routes.clear();
      loop.reset();
      if (snapshot) unlinkSync(marker);
      return { status: "ok" };
    } catch {
      console.warn("Runtime profile unavailable");
      return { status: "unavailable" };
    }
  }

  const timer = setInterval(flush, 60_000).unref();
  function stop() {
    clearInterval(timer);
    loop.disable();
    process.off("exit", stop);
    return flush();
  }
  process.once("exit", stop);
  return { record, stop };
}
