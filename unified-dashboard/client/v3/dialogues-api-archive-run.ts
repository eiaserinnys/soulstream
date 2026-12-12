import type { ArchiveRunSettings, ArchiveRunSettingsView, ArchiveRunStatusView, ArchiveRunView } from "../components/ArchiveRunSection";

const now = Date.now();
const day = 24 * 60 * 60 * 1000;
const time = (offset: number) => new Date(now + offset).toISOString();
const run = (id: number, trigger: string, status: string, started: number, finished: number,
  summary: Record<string, number>, errorCode: string | null = null): ArchiveRunView => ({
  id, trigger, status, startedAt: time(started), finishedAt: time(finished), summary, errorCode,
});
const succeeded = (id: number, trigger: string, archived: number, compressedBytes: number, daysAgo: number) =>
  run(id, trigger, "succeeded", -daysAgo * day, -daysAgo * day + 60_000, { archived, failed: 0, compressedBytes });

function settingsFor(scene: string): ArchiveRunSettings {
  if (scene === "off") return { mode: "off", retentionDays: 14, runAt: "03:00" };
  if (scene === "external") return { mode: "external", retentionDays: 14, runAt: "03:00" };
  if (scene === "internal") return { mode: "internal", retentionDays: 30, runAt: "04:30" };
  return { mode: "internal", retentionDays: 21, runAt: "05:00" };
}
function versionFor(scene: string): number {
  if (scene === "off") return 0;
  if (scene === "external") return 2;
  if (scene === "internal") return 3;
  if (scene === "failure") return 4;
  if (scene === "verify-warning") return 5;
  if (scene === "verify-failure") return 6;
  if (scene === "empty") return 1;
  return 7;
}
function recentFor(scene: string): ArchiveRunView[] {
  if (scene === "off" || scene === "empty") return [];
  if (scene === "failure") return [run(5, "api", "failed", -day, -day + 60_000, { archived: 0, failed: 1, compressedBytes: 0 }, "storage_unavailable"), succeeded(4, "schedule", 7, 3_000_000, 2)];
  if (scene === "external") return [succeeded(2, "api", 4, 1_500_000, 1)];
  if (scene === "verify-warning") return [succeeded(3, "schedule", 5, 2_000_000, 1)];
  if (scene === "internal") return [succeeded(4, "schedule", 12, 5_000_000, 1), succeeded(3, "schedule", 9, 4_000_000, 2)];
  return [succeeded(6, "schedule", 3, 1_000_000, 1)];
}
function verifyFor(scene: string): ArchiveRunView | null {
  if (scene === "off" || scene === "empty") return null;
  if (scene === "verify-warning") return run(9, "api", "succeeded", -9 * day, -9 * day + 30_000, {});
  if (scene === "verify-failure") return run(9, "api", "failed", -2 * day, -2 * day + 30_000, {}, "archive_mismatch");
  if (scene === "failure") return run(8, "api", "succeeded", -3 * day, -3 * day + 30_000, {});
  return run(7, "api", "succeeded", -2 * day, -2 * day + 30_000, {});
}
function totalsFor(scene: string): ArchiveRunStatusView["totals"] {
  if (scene === "off" || scene === "empty") return { sessions: 0, parts: 0, compressedBytes: 0, thawedSessions: 0 };
  if (scene === "external") return { sessions: 4, parts: 4, compressedBytes: 1_500_000, thawedSessions: 0 };
  if (scene === "failure") return { sessions: 7, parts: 9, compressedBytes: 3_000_000, thawedSessions: 1 };
  if (scene === "verify-warning") return { sessions: 5, parts: 6, compressedBytes: 2_000_000, thawedSessions: 0 };
  return { sessions: 21, parts: 30, compressedBytes: 9_000_000, thawedSessions: 2 };
}
function nextRunAt(settings: ArchiveRunSettings): string | null {
  if (settings.mode !== "internal") return null;
  const [hours, minutes] = settings.runAt.split(":").map(Number);
  const next = new Date();
  next.setHours(hours, minutes, 0, 0);
  if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
  return next.toISOString();
}

export function createArchiveRunFixture(scene: string) {
  let settings: ArchiveRunSettingsView = { value: settingsFor(scene), version: versionFor(scene) };
  return {
    read: (): ArchiveRunSettingsView => structuredClone(settings),
    save(value: ArchiveRunSettings): ArchiveRunSettingsView {
      settings = { value, version: settings.version + 1 };
      return structuredClone(settings);
    },
    bumpVersion(): void { settings = { value: settings.value, version: settings.version + 1 }; },
    status: (): ArchiveRunStatusView => ({
      settings: structuredClone(settings),
      running: false,
      nextRunAt: nextRunAt(settings.value),
      recentRuns: recentFor(scene),
      lastVerify: verifyFor(scene),
      totals: totalsFor(scene),
    }),
  };
}
