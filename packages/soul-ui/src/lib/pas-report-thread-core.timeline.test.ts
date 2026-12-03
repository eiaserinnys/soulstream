import { expect, it } from "vitest";
import { groupTimelineWork, activeSessionTree } from "./pas-report-thread-core";

it("groups intermediate work and keeps active delegates in the active tree", () => {
 const item = (id: string, kind: "request" | "milestone" | "comments" | "report") => ({ id, kind });
 const items = [item("request", "request"), item("a", "milestone"), item("b", "milestone"), item("c", "milestone"), item("comment", "comments"), item("single", "milestone"), item("report", "report"), item("done", "milestone"), item("running", "milestone"), item("end", "milestone")];
 const grouped = groupTimelineWork(items, new Set(["running"]));
 expect(grouped.map(x => x.kind === "work-group" ? [x.kind, x.items.length] : x.id)).toEqual(["request", ["work-group", 3], "comment", "single", "report", ["work-group", 2]]);
 const sessions = [
  { sessionId: "owner", callerSessionId: null, status: "running" },
  { sessionId: "parent", callerSessionId: "owner", status: "completed" },
  { sessionId: "grandchild", callerSessionId: "parent", status: "running" },
 ];
 expect(activeSessionTree(sessions, "owner").map(x => [x.session.sessionId, x.depth])).toEqual([["owner", 0], ["parent", 1], ["grandchild", 2]]);
});
