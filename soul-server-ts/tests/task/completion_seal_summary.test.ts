import { describe, expect, it, vi } from "vitest";

import { buildCompletionSealSection } from "../../src/task/completion_seal_summary.js";

const MARKER = "__SOULSTREAM_SEAL_SUMMARY__";

const previous = {
  schema: 1,
  unit: "card3466-tps-seosoyoung-motion",
  card: "#3466",
  mode: "review",
  seal_id: "5547a43c-342a-4e6f-9657-d51dff46f68e",
  exit_code: 1,
  label: "미통과",
  commit: "fc4c1eabc3114506225dc5a85b2759d5cc7555c0",
  dir: "/tmp/card3466/tps-seosoyoung-motion",
  pages: ["review-packet.md", "review-packet-2.md"],
  sealed_at: "2026-12-31T17:27:45Z",
};

const latest = {
  schema: 1,
  unit: "card3466-tps-seosoyoung-motion",
  card: "#3466",
  mode: "review",
  seal_id: "d1e410b3-90af-4425-bc9a-7510a25b947f",
  exit_code: 0,
  label: "기계 통과",
  commit: "fc4c1eabc3114506225dc5a85b2759d5cc7555c0",
  dir: "/tmp/card3466/tps-seosoyoung-motion",
  pages: ["review-packet.md", "review-packet-2.md", "review-packet-3.md", "review-packet-4.md"],
  sealed_at: "2026-12-31T18:52:43Z",
};

const truncated =
  `${MARKER} {"schema":1,"unit":"card3466-tps-seosoyoung-motion","card":"#3466","mode":"review",` +
  `"seal_id":"d1e410b3-90af-4425-bc9a-7510a25b947f","exit_code":0,"label":"기계 통과",` +
  `"commit":"fc4c1eabc3114506225dc5a85b2759d5cc7555c0","dir":"/tmp/card3466/tps-seosoyoung-motion",` +
  `"pages":["review-packet.md","review-packet-2.md","review-packet-3.md","review-packet-4.md","review-`;

const cutBeforeSealId =
  `${MARKER} {"schema":1,"unit":"card3466-tps-seosoyoung-motion","card":"#3466","mode":"review","seal_`;

function event(result: string, createdAt?: string) {
  return {
    event_type: "tool_result",
    payload: { type: "tool_result", result },
    created_at: createdAt ? new Date(createdAt) : undefined,
  };
}

function line(value: object): string {
  return `${MARKER} ${JSON.stringify(value)}`;
}

function section(events: unknown[]): Promise<string> {
  return buildCompletionSealSection("child-sess-1", {
    readEvents: vi.fn().mockResolvedValue(events),
  } as never);
}

describe("completion seal summary", () => {
  it("uses the latest seal from a line truncated in the pages list", async () => {
    const text = await section([
      event(truncated, "2026-12-31T18:52:43Z"),
      event(line(previous), "2026-12-31T17:27:45Z"),
    ]);
    expect(text).toContain(
      "card3466-tps-seosoyoung-motion review: 기계 통과 (종료 0), 커밋 fc4c1eabc311, " +
        "봉인 식별값 d1e410b3-90af-4425-bc9a-7510a25b947f",
    );
    expect(text).toContain("폴더: /tmp/card3466/tps-seosoyoung-motion");
    expect(text).toContain("쪽 잘림");
    expect(text).not.toContain("5547a43c-342a-4e6f-9657-d51dff46f68e");
    expect(text).not.toContain("미통과");
    expect(text).not.toContain("판정을 읽지 못함");
  });

  it("reports an unreadable newest seal without falling back to the previous verdict", async () => {
    const text = await section([
      event(cutBeforeSealId, "2026-12-31T18:52:43Z"),
      event(line(previous), "2026-12-31T17:27:45Z"),
    ]);
    expect(text).toBe("## 봉인 꾸러미\n판정을 읽지 못함, 꾸러미를 볼 것");
  });

  it("drops the unreadable notice when a newer complete seal follows", async () => {
    const text = await section([
      event(line(latest), "2026-12-31T18:52:43Z"),
      event(cutBeforeSealId, "2026-12-31T18:00:00Z"),
      event(line(previous), "2026-12-31T17:27:45Z"),
    ]);
    expect(text).toContain("봉인 식별값 d1e410b3-90af-4425-bc9a-7510a25b947f");
    expect(text).not.toContain("5547a43c-342a-4e6f-9657-d51dff46f68e");
    expect(text).not.toContain("판정을 읽지 못함");
  });

  it("keeps one complete verdict when the same seal appears complete and truncated", async () => {
    const complete = line(latest);
    for (const events of [
      [event(truncated, "2026-12-31T19:00:00Z"), event(complete, "2026-12-31T18:52:43Z")],
      [event(complete, "2026-12-31T19:00:00Z"), event(truncated, "2026-12-31T18:52:43Z")],
    ]) {
      const text = await section(events);
      expect(text.match(/봉인 식별값/g)).toHaveLength(1);
      expect(text).toContain(
        "쪽 4개: review-packet.md, review-packet-2.md, review-packet-3.md, review-packet-4.md",
      );
      expect(text).not.toContain("쪽 잘림");
    }
  });

  it("reads a verdict after a grep or Read line number prefix", async () => {
    const deploy = { ...latest, mode: "deploy", seal_id: "seal-deploy", pages: ["deploy-packet.md"] };
    const text = await section([
      event(`63:${line(latest)}`, "2026-12-31T18:52:43Z"),
      event(`  42\t${line(deploy)}`, "2026-12-31T18:52:43Z"),
    ]);
    expect(text).toContain("봉인 식별값 d1e410b3-90af-4425-bc9a-7510a25b947f");
    expect(text).toContain("봉인 식별값 seal-deploy");
  });

  it("ignores an escaped marker inside encoded text-block results", async () => {
    const result = JSON.stringify([{ type: "text", text: `output\n${line(latest)}` }]);
    const text = await section([event(result, "2026-12-31T18:52:44Z")]);
    expect(text).toContain("봉인 식별값 d1e410b3-90af-4425-bc9a-7510a25b947f");
    expect(text).not.toContain("판정을 읽지 못함");
  });
});
