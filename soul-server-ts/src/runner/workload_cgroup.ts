import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { Logger } from "pino";

const MEMORY_MAX_PATTERN = /^[1-9]\d*[KMG]?$/;
const MEMORY_UNIT_BYTES: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };

export function isValidWorkloadMemoryMax(value: string): boolean {
  return MEMORY_MAX_PATTERN.test(value);
}

function parseWorkloadMemoryMaxBytes(value: string): number {
  const match = /^([1-9]\d*)([KMG]?)$/.exec(value);
  if (!match) throw new Error(`invalid session workload memory max: ${value}`);
  return Number(match[1]) * (match[2] ? MEMORY_UNIT_BYTES[match[2]]! : 1);
}

export function parseSelfCgroupPath(content: string): string | undefined {
  for (const line of content.split("\n")) {
    if (!line.startsWith("0::")) continue;
    const path = line.slice("0::".length).trim();
    return path.startsWith("/") ? path : undefined;
  }
  return undefined;
}

export interface WorkloadCgroup {
  readonly directory: string;
  placePid(pid: number): Promise<void>;
}

export interface PrepareWorkloadCgroupOptions {
  memoryMax: string | undefined;
  logger: Pick<Logger, "warn">;
  platform?: NodeJS.Platform;
  cgroupRoot?: string;
  selfCgroupPath?: string;
}

export async function prepareWorkloadCgroup(
  options: PrepareWorkloadCgroupOptions,
): Promise<WorkloadCgroup | undefined> {
  if (!options.memoryMax) return undefined;
  if ((options.platform ?? process.platform) !== "linux") return undefined;
  const cgroupRoot = options.cgroupRoot ?? "/sys/fs/cgroup";
  const selfCgroupPath = options.selfCgroupPath ?? "/proc/self/cgroup";
  try {
    const memoryMaxBytes = parseWorkloadMemoryMaxBytes(options.memoryMax);
    const selfCgroup = parseSelfCgroupPath(await readFile(selfCgroupPath, "utf8"));
    if (!selfCgroup) throw new Error("cgroup v2 entry missing");
    const ownDirectory = selfCgroup === "/" ? cgroupRoot : join(cgroupRoot, selfCgroup);
    const unitDirectory = dirname(ownDirectory);
    if (!basename(unitDirectory).endsWith(".service")) return undefined;
    const workloadDirectory = join(unitDirectory, "workload");
    await mkdir(workloadDirectory, { recursive: true });
    await writeFile(join(unitDirectory, "cgroup.subtree_control"), "+memory", "utf8");
    await writeFile(join(workloadDirectory, "memory.max"), String(memoryMaxBytes), "utf8");
    return {
      directory: workloadDirectory,
      placePid: async (pid) => {
        await writeFile(join(workloadDirectory, "cgroup.procs"), `${pid}\n`, "utf8");
      },
    };
  } catch (err) {
    options.logger.warn(
      { err, memoryMax: options.memoryMax },
      "Failed to prepare session workload cgroup",
    );
    return undefined;
  }
}
