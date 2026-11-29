/** @vitest-environment jsdom */
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { useCogitoHealth } from "./useCogitoHealth";
import { GitRepositoriesSection } from "../components/git-repos/GitRepositoriesSection";

const flush = () => new Promise(resolve => setTimeout(resolve, 15));

it("cogito does not redraw on an equal background response but reflects changed data", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  let body = { status: "ok", checked_at: "now", nodes: [] };
  let resolve!: (value: Response) => void;
  let pending = false;
  const request = vi.fn(async () => pending ? new Promise<Response>(r => { resolve = r; }) : Response.json(body)) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement("div"));
  let state!: ReturnType<typeof useCogitoHealth>;
  let commits = 0;
  function Probe() { state = useCogitoHealth(request); return null; }
  await act(async () => { root.render(<QueryClientProvider client={client}><Profiler id="cogito" onRender={() => { commits++; }}><Probe /></Profiler></QueryClientProvider>); await flush(); });
  await act(async () => { await flush(); });
  expect(state.summary?.status).toBe("ok");
  const before = commits;
  pending = true;
  await act(async () => { state.refresh(); await flush(); });
  expect(commits).toBe(before);
  await act(async () => { resolve(Response.json(body)); await flush(); });
  expect(commits).toBe(before);
  pending = false;
  body = { ...body, status: "partial" };
  await act(async () => { state.refresh(); await flush(); });
  await act(async () => { await flush(); });
  expect(state.summary?.status).toBe("partial");
  await act(async () => root.unmount());
  client.clear();
});

it("git clone polling keeps equal data stable and reacts to completion", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const job = { clone_id: "clone", state: "running", url: "https://example.test/repo" };
  let resolve!: (value: Response) => void;
  let pending = false;
  const request = vi.fn(async () => pending ? new Promise<Response>(r => { resolve = r; }) : Response.json(job)) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement("div"));
  const onReload = vi.fn();
  let commits = 0;
  const snapshot = { projects: { state: "ready", root: "/repos", repos: [] }, clone: job } as any;
  await act(async () => { root.render(<QueryClientProvider client={client}><Profiler id="git" onRender={() => { commits++; }}><GitRepositoriesSection nodeId="n" request={request} snapshot={snapshot} onSnapshot={() => {}} onReload={onReload} /></Profiler></QueryClientProvider>); await flush(); });
  await act(async () => { await flush(); });
  const before = commits;
  pending = true;
  let result!: Promise<unknown>;
  await act(async () => { result = client.refetchQueries({ queryKey: ["node-git-clone"] }); await flush(); });
  expect(commits).toBe(before);
  await act(async () => { resolve(Response.json(job)); await result; await flush(); });
  expect(commits).toBe(before);
  pending = false;
  Object.assign(job, { state: "done" });
  await act(async () => { await client.refetchQueries({ queryKey: ["node-git-clone"] }); await flush(); });
  await act(async () => { await flush(); });
  expect(onReload).toHaveBeenCalled();
  await act(async () => root.unmount());
  client.clear();
});
