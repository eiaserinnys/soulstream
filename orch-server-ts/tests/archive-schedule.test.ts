import { describe, expect, it } from "vitest";

import { isArchiveScheduleDue, isArchiveVerifyDue, nextArchiveRunAt } from "../src/archive/run_schedule.js";

const timezone = "Asia/Seoul";
const internal = { mode: "internal" as const, runAt: "03:00" };
const at = (value: string) => new Date(value);

describe("archive run schedule", () => {
  it("is due only after the local runAt time passes", () => {
    expect(isArchiveScheduleDue(internal, at("2026-03-09T17:59:00Z"), timezone, [])).toBe(false);
    expect(isArchiveScheduleDue(internal, at("2026-03-09T18:00:00Z"), timezone, [])).toBe(true);
  });

  it("skips a local day that already ran but ignores interrupted rows", () => {
    const now = at("2026-03-09T18:00:00Z");
    expect(isArchiveScheduleDue(internal, now, timezone, [
      { startedAt: at("2026-03-09T18:00:00Z"), status: "succeeded" },
    ])).toBe(false);
    expect(isArchiveScheduleDue(internal, now, timezone, [
      { startedAt: at("2026-03-09T18:00:00Z"), status: "interrupted" },
    ])).toBe(true);
  });

  it("is due again at the next local day's runAt", () => {
    const previousDay = { startedAt: at("2026-03-09T18:00:00Z"), status: "succeeded" };
    expect(isArchiveScheduleDue(internal, at("2026-03-10T18:00:00Z"), timezone, [previousDay])).toBe(true);
  });

  it("never runs for external or off", () => {
    const now = at("2026-03-09T18:00:00Z");
    expect(isArchiveScheduleDue({ mode: "external", runAt: "03:00" }, now, timezone, [])).toBe(false);
    expect(isArchiveScheduleDue({ mode: "off", runAt: "03:00" }, now, timezone, [])).toBe(false);
    expect(nextArchiveRunAt({ mode: "external", runAt: "03:00" }, now, timezone)).toBeNull();
    expect(nextArchiveRunAt({ mode: "off", runAt: "03:00" }, now, timezone)).toBeNull();
  });

  it("computes nextRunAt in UTC when the local date differs", () => {
    expect(nextArchiveRunAt(internal, at("2026-03-09T17:00:00Z"), timezone)).toBe("2026-03-09T18:00:00.000Z");
    expect(nextArchiveRunAt(internal, at("2026-03-10T10:00:00Z"), timezone)).toBe("2026-03-10T18:00:00.000Z");
  });
});

describe("archive verify schedule", () => {
  const now = at("2026-03-09T18:00:00Z");
  const verify = (runs: { startedAt: Date; status: string }[]) => isArchiveVerifyDue(internal, now, timezone, runs);

  it("runs when no verification has been recorded", () => {
    expect(verify([])).toBe(true);
  });

  it("waits while the last verification is six days old", () => {
    expect(verify([{ startedAt: at("2026-03-03T18:00:00Z"), status: "succeeded" }])).toBe(false);
  });

  it("runs when the last verification is seven days old", () => {
    expect(verify([{ startedAt: at("2026-03-02T18:00:00Z"), status: "succeeded" }])).toBe(true);
  });

  it("ignores interrupted verification rows", () => {
    expect(verify([{ startedAt: at("2026-03-02T18:00:00Z"), status: "interrupted" }])).toBe(true);
  });

  it("never runs while archive runs are off", () => {
    expect(isArchiveVerifyDue({ mode: "off", runAt: "03:00" }, now, timezone, [])).toBe(false);
  });
});
