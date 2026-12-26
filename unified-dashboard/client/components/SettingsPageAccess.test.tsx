/** @vitest-environment jsdom */
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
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
