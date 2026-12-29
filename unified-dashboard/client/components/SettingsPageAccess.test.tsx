/** @vitest-environment happy-dom */
import { act } from "react";
import { CardApiError } from "@seosoyoung/soul-ui/cards/card-api";
import { AccessExplainTab } from "./AccessExplainTab";
import { afterEach, expect, it, vi } from "vitest";
import { createDomView, enableReactAct, typeInto } from "../tests/dom_test_helpers";
import { CardDispatchTab } from "./CardDispatchTab";
import { SessionReviewPolicyTab } from "./SessionReviewPolicyTab";
import { SummarySettingsForm } from "./SummarySettingsForm";
import { NodePlacementSettingsTab } from "./node-placement/NodePlacementSettingsTab";
import { clearKeptIsolationDraft, keepIsolationDraft, readKeptIsolationDraft } from "./node-placement/session-isolation-draft";

enableReactAct();
afterEach(clearKeptIsolationDraft);

it("shows saved values with reload only, without asking for the Admin model catalog", async () => {
  const view = createDomView();
  const presets = vi.fn();
  const dispatch = vi.fn().mockResolvedValue({ settings: {
    version: 3, nodeConcurrency: { default: 17 }, reviewMeetsDependency: true, startReleasedDependents: false,
  } });
  const review = async () => Response.json({
    policy: { version: 2, sourceAllowlist: ["example-source"], updatedAt: "2026-09-14T00:00:00Z", updatedBy: "admin" },
    sourceCatalog: [],
  });
  const summary = vi.fn().mockResolvedValue({
    version: 3, selectable_preset_ids: [],
    value: { turn: { enabled: true, model_presets: ["first-model", "next-model"] },
      session: { enabled: false, model_presets: [] } },
  });
  try {
    await view.render(<>
      <CardDispatchTab readOnly api={dispatch} />
      <SessionReviewPolicyTab readOnly request={review} />
      <SummarySettingsForm readOnly service={{ read: summary, write: vi.fn(), presets }} />
    </>);
    expect(presets).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain("17");
    expect(view.container.textContent).toContain("example-source");
    expect([...view.container.querySelectorAll("li")].map(el => el.textContent)).toEqual(["first-model", "next-model"]);
    expect(view.container.querySelector("input, select, [role=switch], button[type=submit]")).toBeNull();
    expect(view.container.querySelectorAll("button")).toHaveLength(3);
  } finally {
    await view.dispose();
  }
});

it("reads the saved isolation document and leaves the local Admin draft intact on reload", async () => {
  const view = createDomView();
  const kept = { text: "private draft", base: "{}", version: 9 };
  keepIsolationDraft(kept);
  const request: typeof fetch = async url => Response.json({
    value: String(url).endsWith("default-execution-node") ? { nodeId: "saved-node" } : { nodes: { saved: {} } },
    version: 8, source: "settings",
  });
  try {
    await view.render(<NodePlacementSettingsTab readOnly request={request} />);
    expect(view.container.textContent).toContain("saved-node");
    const editor = view.container.querySelector("textarea")!;
    expect(editor.readOnly).toBe(true);
    expect(editor.value).toContain("saved");
    expect(view.container.querySelector("select, [role=combobox], button[type=submit]")).toBeNull();
    const reloads = view.container.querySelectorAll("button");
    expect(reloads).toHaveLength(2);
    await act(async () => reloads[1]!.click());
    expect(readKeptIsolationDraft()).toEqual(kept);
  } finally {
    await view.dispose();
  }
});

it.each(["dispatch", "summaries", "review"])("clears %s after a refused reload", async page => {
  const view = createDomView();
  const denied = new CardApiError("Admin access required", 403);
  const dispatch = vi.fn().mockResolvedValueOnce({ settings: { nodeConcurrency: { default: 2, privateNode: 8 } } })
    .mockRejectedValueOnce(denied);
  const summary = vi.fn().mockResolvedValueOnce({ value: {
    turn: { enabled: true, model_presets: ["privateNode"] }, session: { enabled: false, model_presets: [] },
  } }).mockRejectedValueOnce(denied);
  const review = vi.fn().mockResolvedValueOnce(Response.json({
    policy: { sourceAllowlist: ["privateNode"], updatedAt: "2026-09-14T00:00:00Z", updatedBy: "admin", version: 1 },
    sourceCatalog: [],
  })).mockResolvedValueOnce(Response.json({ detail: denied.message }, { status: 403 }));
  try {
    await view.render(page === "dispatch" ? <CardDispatchTab readOnly api={dispatch} />
      : page === "summaries" ? <SummarySettingsForm readOnly service={{ read: summary, presets: vi.fn(), write: vi.fn() }} />
      : <SessionReviewPolicyTab readOnly request={review} />);
    expect(view.container.textContent).toContain("privateNode");
    await act(async () => view.container.querySelector("button")!.click());
    expect(view.container.textContent).not.toContain("privateNode");
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("권한");
  } finally {
    await view.dispose();
  }
});

it("drops Access Explain pickers on refusal and reloads subjects on retry", async () => {
  const view = createDomView();
  const request = vi.fn(async (path: RequestInfo | URL) => String(path).endsWith("/subjects")
    ? Response.json({ users: [{ id: "u", email: "private@example.test" }], folders: [{ id: "f", name: "Private folder" }], agentProfiles: [], sessions: [] })
    : Response.json({ detail: "Admin access required" }, { status: 403 }));
  try {
    await view.render(<AccessExplainTab request={request} />);
    const person = view.container.querySelector("select")!;
    expect(view.container.textContent).toContain("Private folder");
    await act(async () => {
      person.value = "u";
      person.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(view.container.querySelector("select")).toBeNull();
    expect(view.container.textContent).not.toContain("private@example.test");
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("권한");
    await act(async () => view.container.querySelector("button")!.click());
    expect(view.container.textContent).toContain("Private folder");
    expect(request.mock.calls.filter(([path]) => String(path).endsWith("/subjects"))).toHaveLength(2);
  } finally {
    await view.dispose();
  }
});

it("keeps the Admin's unsaved source after a temporary reload failure", async () => {
  const view = createDomView();
  const request = vi.fn().mockResolvedValueOnce(Response.json({
    policy: { sourceAllowlist: [], updatedAt: "2026-09-14T00:00:00Z", updatedBy: "admin", version: 1 },
    sourceCatalog: [],
  })).mockResolvedValueOnce(Response.json({ detail: "Temporary failure" }, { status: 503 }));
  try {
    await view.render(<SessionReviewPolicyTab request={request} />);
    await typeInto(view.container.querySelector("input")!, "unsaved-source");
    const click = async (text: string) => act(async () => [...view.container.querySelectorAll("button")].find(b => b.textContent === text)!.click());
    await click("추가");
    await click("다시 불러오기");
    expect(view.container.textContent).toContain("unsaved-source");
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("Temporary failure");
  } finally {
    await view.dispose();
  }
});

it("shows a temporary Run cards load error alongside the last values", async () => {
  const view = createDomView();
  const api = vi.fn().mockResolvedValueOnce({ settings: { nodeConcurrency: { default: 3, studio: 5 } } })
    .mockRejectedValueOnce(new CardApiError("Temporary failure", 503));
  try {
    await view.render(<CardDispatchTab readOnly api={api} />);
    await act(async () => view.container.querySelector("button")!.click());
    expect(view.container.textContent).toContain("studio");
    expect(view.container.querySelector('[role="alert"] strong')?.textContent).toContain("불러오지 못했습니다");
  } finally {
    await view.dispose();
  }
});
