import { zonedDate, zonedMidnight } from "../usage/system_timezone.js";
import type { ArchiveRunSettings } from "./run_settings.js";

export type ArchiveScheduleRun = { startedAt: Date | string; status: string };

type Schedule = Pick<ArchiveRunSettings, "mode" | "runAt">;

export function archiveRunInstant(day: string, runAt: string, timeZone: string): Date {
  const [hour, minute] = runAt.split(":").map(Number);
  return new Date(zonedMidnight(day, timeZone).getTime() + hour! * 3_600_000 + minute! * 60_000);
}

export function isArchiveScheduleDue(schedule: Schedule, now: Date, timeZone: string, runs: readonly ArchiveScheduleRun[]): boolean {
  if (schedule.mode !== "internal") return false;
  const day = zonedDate(now, timeZone);
  if (now.getTime() < archiveRunInstant(day, schedule.runAt, timeZone).getTime()) return false;
  return !runs.some(run => run.status !== "interrupted" && zonedDate(new Date(run.startedAt), timeZone) === day);
}

export function isArchiveVerifyDue(schedule: Schedule, now: Date, timeZone: string, runs: readonly ArchiveScheduleRun[]): boolean {
  if (schedule.mode === "off") return false;
  const day = zonedDate(now, timeZone);
  if (now.getTime() < archiveRunInstant(day, schedule.runAt, timeZone).getTime()) return false;
  const last = runs.filter(run => run.status !== "interrupted")
    .reduce<ArchiveScheduleRun | undefined>((latest, run) =>
      latest === undefined || new Date(run.startedAt).getTime() > new Date(latest.startedAt).getTime() ? run : latest, undefined);
  return last === undefined || now.getTime() - new Date(last.startedAt).getTime() >= 7 * 86_400_000;
}

export function nextArchiveRunAt(schedule: Schedule, now: Date, timeZone: string): string | null {
  if (schedule.mode !== "internal") return null;
  const day = zonedDate(now, timeZone);
  let instant = archiveRunInstant(day, schedule.runAt, timeZone);
  if (instant.getTime() <= now.getTime()) {
    const nextDay = new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
    instant = archiveRunInstant(nextDay, schedule.runAt, timeZone);
  }
  return instant.toISOString();
}
