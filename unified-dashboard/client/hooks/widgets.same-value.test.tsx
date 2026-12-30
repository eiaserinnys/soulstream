/** @vitest-environment jsdom */
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUsageSummary } from "./useUsageSummary";
import { useSkillGuides } from "../lib/skill-guides";
import { useSessionFiles } from "../v3/SessionFilesPanel";
import { reviewSessionFiles } from "../v3/components-review-fixtures";
import { UsageStreamFixture } from "../tests/usage-stream-fixture";
import { advance, enableReactAct } from "../tests/dom_test_helpers";

let root: Root;
let commits: number;
beforeEach(() => {
  enableReactAct();
  root = createRoot(document.createElement("div"));
  commits = 0;
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });
async function mount(probe: () => null) {
  const Probe = probe;
  await act(async () => { root.render(<Profiler id="probe" onRender={() => { commits++; }}><Probe /></Profiler>); });
}

it("usage retains equal snapshots and advances evaluation time", async () => {
  vi.useFakeTimers();
  UsageStreamFixture.connections = [];
  vi.stubGlobal("EventSource", UsageStreamFixture);
  const body = { generatedAt: "now", collectedAt: null, nodes: [] };
  let state!: ReturnType<typeof useUsageSummary>;
  await mount(() => { state = useUsageSummary({ enabled: true, nodeId: null, scopeKey: "a" }); return null; });
  const stream = UsageStreamFixture.connections[0];
  await act(async () => stream.snapshot(body));
  const first = state.summary;
  const evaluatedAt = state.evaluatedAtMs;
  await advance(100);
  await act(async () => stream.snapshot(body));
  expect(state.summary).toBe(first);
  expect(state.evaluatedAtMs).toBeGreaterThan(evaluatedAt);
  expect(state.loading).toBe(false);
  await advance(100);
  await act(async () => stream.onerror?.());
  expect(state.summary).toBe(first);
  expect(state.loadState).toBe("connectionError");
});

it("skill guides retain equal refreshed data and apply changes", async () => {
  let body = { skills: [], catalogs: [], report: null } as any;
  const request = vi.fn(async () => Response.json(body)) as unknown as typeof fetch;
  let state!: ReturnType<typeof useSkillGuides>;
  await mount(() => { state = useSkillGuides(request); return null; });
  expect(state.state.status).toBe("ready");
  const first = state.state;
  const before = commits;
  await act(async () => { await state.refresh(); });
  expect(state.state).toBe(first);
  expect(commits).toBe(before);
  body = { ...body, skills: [{ name: "changed" }] };
  await act(async () => { await state.refresh(); });
  expect(state.state.status === "ready" && state.state.data.skills[0]?.name).toBe("changed");
});

it("session files retain equal data and avoid loading during refresh", async () => {
  let body = structuredClone(reviewSessionFiles);
  let resolve!: (response: Response) => void;
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(body)).mockImplementationOnce(() => new Promise(r => { resolve = r; })).mockImplementation(async () => Response.json(body));
  vi.stubGlobal("fetch", request);
  let state!: ReturnType<typeof useSessionFiles>;
  await mount(() => { state = useSessionFiles("components-session"); return null; });
  const first = state.data;
  await act(async () => state.refresh());
  expect(state.loading).toBe(false);
  const before = commits;
  await act(async () => resolve(Response.json(body)));
  expect(state.data).toBe(first);
  expect(commits).toBe(before);
  body = { ...body, root: "/changed" };
  await act(async () => state.refresh());
  expect(state.data?.root).toBe("/changed");
});
