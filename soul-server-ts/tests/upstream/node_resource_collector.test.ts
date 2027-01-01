import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { parseDarwinAvailableMemory } from "../../src/upstream/darwin_memory.js";
import {
  NodeResourceCollector,
  type NodeResourceCollectorOptions,
} from "../../src/upstream/node_resource_collector.js";

function cpu(user: number, idle: number) {
  return [{
    model: "test",
    speed: 1000,
    times: { user, nice: 0, sys: 0, idle, irq: 0 },
  }];
}

function execFileSyncStub(
  implementation: () => string,
): NonNullable<NodeResourceCollectorOptions["execFileSync"]> {
  return implementation as unknown as NonNullable<NodeResourceCollectorOptions["execFileSync"]>;
}

const DARWIN_VM_STAT_16384 = [
  "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
  "Pages free:                                  10.",
  "Pages active:                               100.",
  "Pages inactive:                              20.",
  "Pages speculative:                            5.",
  "Pages throttled:                              0.",
  "Pages wired down:                            50.",
  "Pages purgeable:                              5.",
  '"Translation faults":                     1234.',
].join("\n");

describe("NodeResourceCollector", () => {
  it("collects Linux CPU, available memory, filesystem and disk queue deltas", () => {
    let nowMs = 0;
    let cpuIndex = 0;
    let diskIndex = 0;
    const cpuSamples = [cpu(40, 60), cpu(50, 70)];
    const diskSamples = [
      "8 0 sda 0 0 0 0 0 0 0 0 2 100 200",
      "8 0 sda 0 0 0 0 0 0 0 0 3 150 300",
    ];
    const readFileSync = vi.fn((path: string) => {
      if (path === "/proc/meminfo") return "MemAvailable: 512 kB\n";
      if (path === "/proc/mounts") return "/dev/sda / ext4 rw 0 0\n";
      if (path === "/proc/diskstats") return `${diskSamples[diskIndex++]!}\n`;
      throw new Error(`unexpected path ${path}`);
    });
    const execFileSync = vi.fn();
    const collector = new NodeResourceCollector({
      diskPath: "/",
      platform: "linux",
      cpus: () => cpuSamples[cpuIndex++]!,
      totalmem: () => 1024 * 1024,
      freemem: () => 256 * 1024,
      loadavg: () => [0.456, 0.2, 0.1],
      readFileSync,
      statfsSync: () => ({ blocks: 200, bsize: 1024, bavail: 50 }) as never,
      execFileSync: execFileSync as unknown as NonNullable<NodeResourceCollectorOptions["execFileSync"]>,
      now: () => new Date(nowMs),
    });

    const first = collector.collectSync();
    expect(first.cpu).toEqual({ usagePercent: 40, cores: 1, loadAvg1m: 0.46 });
    expect(first.memory).toEqual({
      usagePercent: 50,
      usedBytes: 512 * 1024,
      availableBytes: 512 * 1024,
      totalBytes: 1024 * 1024,
    });
    expect(first.disk).toEqual({
      path: "/",
      usagePercent: 75,
      usedBytes: 153_600,
      availableBytes: 51_200,
      totalBytes: 204_800,
    });
    expect(first.diskQueue).toEqual({
      device: "sda",
      inFlight: 2,
      avgQueueDepth: 2,
      busyPercent: 0,
    });

    nowMs = 1000;
    expect(collector.collectSync()).toMatchObject({
      cpu: { usagePercent: 50 },
      diskQueue: { device: "sda", inFlight: 3, avgQueueDepth: 0.1, busyPercent: 5 },
    });
    expect(readFileSync).toHaveBeenCalledWith("/proc/meminfo", "utf8");
    expect(execFileSync).not.toHaveBeenCalled();
    collector.close();
  });

  it("uses the busiest whole disk when the mount source is not in diskstats", () => {
    const collector = new NodeResourceCollector({
      diskPath: "/work",
      platform: "linux",
      cpus: () => cpu(1, 1),
      totalmem: () => 100,
      freemem: () => 50,
      loadavg: () => [0, 0, 0],
      readFileSync: (path) => path === "/proc/mounts"
        ? "overlay /work overlay rw 0 0\n"
        : path === "/proc/diskstats"
          ? [
              "8 0 sda 0 0 0 0 0 0 0 0 0 10 20",
              "259 0 nvme0n1 0 0 0 0 0 0 0 0 1 50 60",
              "259 1 nvme0n1p1 0 0 0 0 0 0 0 0 9 90 100",
            ].join("\n")
          : "",
      statfsSync: () => ({ blocks: 1, bsize: 1, bavail: 1 }) as never,
      now: () => new Date(0),
      enableWindowsTypeperf: false,
    });

    expect(collector.collectSync().diskQueue).toMatchObject({
      device: "nvme0n1",
      inFlight: 1,
      busyPercent: 0,
    });
  });

  it("reads the resident Windows typeperf stream once and closes it", () => {
    const stdout = new PassThrough();
    const process = Object.assign(new EventEmitter(), {
      stdout,
      unref: vi.fn(),
      kill: vi.fn(),
    }) as unknown as ChildProcess;
    const spawnTypeperf = vi.fn(() => process) as unknown as NonNullable<
      NodeResourceCollectorOptions["spawnTypeperf"]
    >;
    const collector = new NodeResourceCollector({
      diskPath: "C:\\",
      platform: "win32",
      cpus: () => cpu(25, 75),
      totalmem: () => 1024,
      freemem: () => 256,
      loadavg: () => [],
      statfsSync: () => ({ blocks: 1, bsize: 1, bavail: 1 }) as never,
      spawnTypeperf,
      now: () => new Date(0),
    });

    stdout.write('"10/22/2026 12:00:00 AM","4","1.5","25"\r\n');
    expect(collector.collectSync()).toMatchObject({
      cpu: { loadAvg1m: null },
      diskQueue: { device: "_Total", inFlight: 4, avgQueueDepth: 1.5, busyPercent: 25 },
    });
    expect(spawnTypeperf).toHaveBeenCalledWith("typeperf.exe", [
      "\\PhysicalDisk(_Total)\\Current Disk Queue Length",
      "\\PhysicalDisk(_Total)\\Avg. Disk Queue Length",
      "\\PhysicalDisk(_Total)\\% Disk Time",
      "-si",
      "10",
    ], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    expect(spawnTypeperf).toHaveBeenCalledOnce();
    collector.close();
    expect(process.kill).toHaveBeenCalledOnce();
  });
});

describe("NodeResourceCollector Darwin", () => {
  it("reads available memory from vm_stat and keeps the disk queue null", () => {
    const execFileSync = vi.fn(() => DARWIN_VM_STAT_16384);
    const collector = new NodeResourceCollector({
      diskPath: "/",
      platform: "darwin",
      cpus: () => cpu(10, 90),
      totalmem: () => 1024 * 1024,
      freemem: () => 1,
      loadavg: () => [1.5, 1, 0.5],
      statfsSync: () => ({ blocks: 100, bsize: 1024, bavail: 25 }) as never,
      execFileSync: execFileSync as unknown as NonNullable<NodeResourceCollectorOptions["execFileSync"]>,
      now: () => new Date(0),
    });

    expect(collector.collectSync()).toEqual({
      collectedAt: "1970-01-01T00:00:00.000Z",
      cpu: { usagePercent: 10, cores: 1, loadAvg1m: 1.5 },
      memory: {
        usagePercent: 45.3,
        usedBytes: 475_136,
        availableBytes: 573_440,
        totalBytes: 1_048_576,
      },
      disk: {
        path: "/",
        usagePercent: 75,
        usedBytes: 76_800,
        availableBytes: 25_600,
        totalBytes: 102_400,
      },
      diskQueue: null,
    });
    expect(execFileSync).toHaveBeenCalledWith(
      "/usr/bin/vm_stat",
      [],
      expect.objectContaining({
        timeout: 1000,
        encoding: "utf8",
        env: expect.objectContaining({ LC_ALL: "C" }),
      }),
    );
    collector.close();
  });

  it("clamps vm_stat memory to totalmem", () => {
    const collector = new NodeResourceCollector({
      diskPath: "/",
      platform: "darwin",
      cpus: () => cpu(1, 1),
      totalmem: () => 1024,
      freemem: () => 1,
      loadavg: () => [0, 0, 0],
      statfsSync: () => ({ blocks: 1, bsize: 1, bavail: 1 }) as never,
      execFileSync: execFileSyncStub(() => [
        "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
        "Pages free:                            10000000.",
        "Pages inactive:                               0.",
        "Pages purgeable:                              0.",
      ].join("\n")),
      now: () => new Date(0),
    });

    expect(collector.collectSync().memory).toEqual({
      usagePercent: 0,
      usedBytes: 0,
      availableBytes: 1024,
      totalBytes: 1024,
    });
    collector.close();
  });

  it("falls back to freemem when vm_stat fails or cannot be parsed", () => {
    const failing = new NodeResourceCollector({
      diskPath: "/",
      platform: "darwin",
      cpus: () => cpu(1, 1),
      totalmem: () => 1024,
      freemem: () => 256,
      loadavg: () => [0, 0, 0],
      statfsSync: () => ({ blocks: 1, bsize: 1, bavail: 1 }) as never,
      execFileSync: execFileSyncStub(() => {
        throw new Error("vm_stat missing");
      }),
      now: () => new Date(0),
    });
    expect(failing.collectSync().memory.availableBytes).toBe(256);
    failing.close();

    const unparsable = new NodeResourceCollector({
      diskPath: "/",
      platform: "darwin",
      cpus: () => cpu(1, 1),
      totalmem: () => 1024,
      freemem: () => 128,
      loadavg: () => [0, 0, 0],
      statfsSync: () => ({ blocks: 1, bsize: 1, bavail: 1 }) as never,
      execFileSync: execFileSyncStub(() => "unexpected output"),
      now: () => new Date(0),
    });
    expect(unparsable.collectSync().memory.availableBytes).toBe(128);
    unparsable.close();
  });
});

describe("NodeResourceCollector cgroup memory", () => {
  const GiB = 1024 ** 3;

  function linuxMemory(
    readFileSync: (path: string) => string,
    totalmem: number,
  ): NodeResourceCollector {
    return new NodeResourceCollector({
      diskPath: "/",
      platform: "linux",
      cpus: () => cpu(10, 90),
      totalmem: () => totalmem,
      freemem: () => 1,
      loadavg: () => [0, 0, 0],
      readFileSync: (path) => readFileSync(path),
      statfsSync: () => ({ blocks: 1, bsize: 1, bavail: 1 }) as never,
      now: () => new Date(0),
    });
  }

  it("reflects a smaller cgroup v2 limit and counts reclaimable page cache as available", () => {
    const unit = "/sys/fs/cgroup/system.slice/sample.service";
    const readFileSync = vi.fn((path: string) => {
      if (path === "/proc/meminfo") return `MemAvailable: ${6 * 1024 * 1024} kB\n`;
      if (path === "/proc/self/cgroup") return "0::/system.slice/sample.service/control\n";
      if (path === `${unit}/workload/memory.max`) return `${4 * GiB}\n`;
      if (path === `${unit}/workload/memory.current`) return `${3 * GiB}\n`;
      if (path === `${unit}/workload/memory.stat`) {
        return [
          `anon ${2 * GiB}`,
          `inactive_file ${512 * 1024 ** 2}`,
          `active_file ${512 * 1024 ** 2}`,
          `slab_reclaimable ${256 * 1024 ** 2}`,
        ].join("\n");
      }
      throw new Error(`unexpected path ${path}`);
    });
    const collector = linuxMemory(readFileSync, 8 * GiB);

    expect(collector.collectSync().memory).toEqual({
      usagePercent: 43.8,
      usedBytes: 1.75 * GiB,
      availableBytes: 2.25 * GiB,
      totalBytes: 4 * GiB,
    });
    collector.close();
  });

  it("keeps host memory values when the cgroup limit is max or cgroup files are missing", () => {
    const hostTotal = 1024 * 1024;
    const hostAvailable = 512 * 1024;
    const expected = {
      usagePercent: 50,
      usedBytes: hostTotal - hostAvailable,
      availableBytes: hostAvailable,
      totalBytes: hostTotal,
    };

    const withMax = linuxMemory((path) => {
      if (path === "/proc/meminfo") return "MemAvailable: 512 kB\n";
      if (path === "/proc/self/cgroup") return "0::/system.slice/sample.service/control\n";
      if (path.endsWith("/memory.max")) return "max\n";
      throw new Error(`unexpected path ${path}`);
    }, hostTotal);
    expect(withMax.collectSync().memory).toEqual(expected);
    withMax.close();

    const missing = linuxMemory((path) => {
      if (path === "/proc/meminfo") return "MemAvailable: 512 kB\n";
      throw new Error(`unexpected path ${path}`);
    }, hostTotal);
    expect(missing.collectSync().memory).toEqual(expected);
    missing.close();
  });
});

describe("parseDarwinAvailableMemory", () => {
  it("sums free, inactive and purgeable pages and accepts trailing dots", () => {
    expect(parseDarwinAvailableMemory(DARWIN_VM_STAT_16384)).toBe(573_440);
  });

  it("supports 4096 byte pages and page counts without a trailing dot", () => {
    const output = [
      "Mach Virtual Memory Statistics: (page size of 4096 bytes)",
      "Pages free:                                  100",
      "Pages inactive:                              200",
      "Pages purgeable:                             300",
    ].join("\n");
    expect(parseDarwinAvailableMemory(output)).toBe(600 * 4096);
  });

  it("returns undefined when the page size or a required page count is missing", () => {
    expect(parseDarwinAvailableMemory("")).toBeUndefined();
    expect(parseDarwinAvailableMemory([
      "Pages free: 10.",
      "Pages inactive: 20.",
      "Pages purgeable: 5.",
    ].join("\n"))).toBeUndefined();
    expect(parseDarwinAvailableMemory([
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free: 10.",
      "Pages inactive: 20.",
    ].join("\n"))).toBeUndefined();
  });
});
