/** @vitest-environment jsdom */
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUsageSummary } from "./useUsageSummary";
import { useSkillGuides } from "../lib/skill-guides";
import { useSessionFiles } from "../v3/SessionFilesPanel";
import { reviewSessionFiles } from "../v3/components-review-fixtures";

let root: Root;
let commits: number;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
  commits = 0;
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });
async function mount(probe: () => null) {
  const Probe = probe;
  await act(async () => { root.render(<Profiler id="probe" onRender={() => { commits++; }}><Probe /></Profiler>); });
}

it("usage retains its result and avoids loading during same-scope refresh", async () => {
  vi.useFakeTimers();
  const body = { generatedAt: "now", collectedAt: null, nodes: [] };
  let resolve!: (response: Response) => void;
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(body)).mockImplementationOnce(() => new Promise(r => { resolve = r; })).mockResolvedValueOnce(Response.json({ ...body, generatedAt: "later" }));
  let state!: ReturnType<typeof useUsageSummary>;
  await mount(() => { state = useUsageSummary({ enabled: true, nodeId: null, scopeKey: "a", request }); return null; });
  const first = state.summary;
  const evaluatedAt = state.evaluatedAtMs;
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60 * 1000); });
  expect(state.loading).toBe(false);
  await act(async () => resolve(Response.json(body)));
  expect(state.summary).toBe(first);
  expect(state.evaluatedAtMs).toBeGreaterThan(evaluatedAt);
  await act(async () => state.retry());
  expect(state.summary?.generatedAt).toBe("later");
});

it("usage advances evaluation time on repeated errors while retaining the last data", async () => {
  vi.useFakeTimers();
  const body = { generatedAt: "now", collectedAt: null, nodes: [] };
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(body)).mockRejectedValue(new Error("offline"));
  let state!: ReturnType<typeof useUsageSummary>;
  await mount(() => { state = useUsageSummary({ enabled: true, nodeId: null, scopeKey: "a", request }); return null; });
  const first = state.summary;
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60 * 1000); });
  expect(state.loadState).toBe("connectionError");
  const evaluatedAt = state.evaluatedAtMs;
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60 * 1000); });
  expect(state.loadState).toBe("connectionError");
  expect(state.summary).toBe(first);
  expect(state.evaluatedAtMs).toBeGreaterThan(evaluatedAt);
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
