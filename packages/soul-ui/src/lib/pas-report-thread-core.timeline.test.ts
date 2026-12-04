import { expect, it } from "vitest";
import { groupTimelineWork, activeSessionTree } from "./pas-report-thread-core";

it("groups intermediate work and keeps active delegates in the active tree", () => {
 const item = (id: string, kind: "request" | "milestone" | "comments" | "report") => ({ id, kind });
 const items = [item("request", "request"), item("a", "milestone"), item("b", "milestone"), item("c", "milestone"), item("comment", "comments"), item("single", "milestone"), item("report", "report"), item("done", "milestone"), item("running", "milestone"), item("end", "milestone")];
 const grouped = groupTimelineWork(items, new Set(["running"]));
 expect(grouped.map(x => x.kind === "work-group" ? [x.kind, x.items.length] : x.id)).toEqual(["request", ["work-group", 3], "comment", "single", "report", "done", "end"]);
 const sessions = [
  { sessionId: "owner", callerSessionId: null, status: "running" },
  { sessionId: "parent", callerSessionId: "owner", status: "completed" },
  { sessionId: "grandchild", callerSessionId: "parent", status: "running" },
 ];
 expect(activeSessionTree(sessions, "owner").map(x => [x.session.sessionId, x.depth])).toEqual([["owner", 0], ["parent", 1], ["grandchild", 2]]);
});

it.each([[6, 5], [2, 1], [11, 9], [0, 9]])("keeps the latest progress at position %i visible in the final group", (position, frontCount) => {
 const final = Array.from({ length: 12 }, (_, index) => ({ id: `final-${index + 1}`, kind: index + 1 === position ? "progress" : "milestone" }));
 const grouped = groupTimelineWork([{ id: "request", kind: "request" }, ...final], new Set());
 const front = frontCount > 1 ? [{ id: "work:final-1", kind: "work-group", items: final.slice(0, frontCount), earlier: true }] : final.slice(0, frontCount);
 expect(grouped.slice(1)).toEqual([...front, ...final.slice(frontCount)]);
});

it.each([12, 5, 4])("keeps the last three activities visible for a final group of %i", count => {
 const item = (id: string, kind: string) => ({ id, kind });
 const prior = [1, 2, 3].map(n => item(`prior-${n}`, "milestone"));
 const final = Array.from({ length: count }, (_, n) => item(`final-${n + 1}`, "milestone"));
 const grouped = groupTimelineWork([item("request", "request"), ...prior, item("report", "report"), ...final], new Set());
 expect(grouped.slice(0, 3)).toEqual([item("request", "request"), { id: "work:prior-1", kind: "work-group", items: prior }, item("report", "report")]);
 expect(grouped.slice(3)).toEqual(count >= 5
  ? [{ id: "work:final-1", kind: "work-group", items: final.slice(0, -3), earlier: true }, ...final.slice(-3)]
  : final);
});
