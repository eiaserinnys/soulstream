import { describe, expect, it } from "vitest";

import {
  countSelectableCandidates,
  selectBestCandidate,
  type SelectableAccountCandidate,
} from "../../src/claude_accounts/selector.js";
import { usageModelIdForExecution } from "../../src/task/usage_provider.js";

const NOW_MS = Date.parse("2031-03-01T00:00:00.000Z");
const RESET = "2031-03-05T00:00:00.000Z";

function account(id: string, scopedUsedPercent: number, priority: number): SelectableAccountCandidate {
  return {
    id,
    enabled: true,
    priority,
    auth_state: "ok",
    active_sessions: 0,
    source: "local",
    usage: {
      five_hour: { used_percent: 10, resets_at: RESET },
      seven_day: { used_percent: 10, resets_at: RESET },
      scoped: [{ key: "model-a", label: "Model A", used_percent: scopedUsedPercent, resets_at: RESET }],
    },
  };
}

function selectFor(presetId: string, presetLabel: string) {
  const catalog = {
    presets: [{
      id: presetId,
      label: presetLabel,
      backend: "claude",
      model: "vendor/large",
      usage_model_id: "model-a",
    }],
  } as unknown as Parameters<typeof usageModelIdForExecution>[1];
  const params = {
    candidates: [account("exhausted", 100, 0), account("open", 20, 1)],
    model: "vendor/large",
    usageModelId: usageModelIdForExecution(presetId, catalog),
    nowMs: NOW_MS,
  };
  return {
    chosen: selectBestCandidate(params)?.id,
    selectable: countSelectableCandidates(params),
  };
}

describe("account selection with a model scoped window", () => {
  it("does not depend on the preset id or display label", () => {
    const first = selectFor("preset-one", "First name");

    expect(first).toEqual({ chosen: "open", selectable: 1 });
    expect(selectFor("preset-two", "Another name")).toEqual(first);
  });
});
