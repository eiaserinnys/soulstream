/** @vitest-environment happy-dom */
import { act, createRef } from "react";
import { expect, it, vi } from "vitest";
import { buttonByText, click, createDomView, enableReactAct, typeInto } from "../tests/dom_test_helpers";
import { teamApi, type StartProblem, type Team } from "./agent-teams-api";
import { TeamStartDialog } from "./TeamStartDialog";
import { teamStart as copy } from "../../../packages/i18n/src/locales/ko/admin.json";

enableReactAct();
async function mount(request: typeof fetch, lead = true, filled = true, promoteLast = false) {
  const view = createDomView();
  const openCard = vi.fn();
  const place = { roleCardNodeId: null, modelPreset: null, agentId: null, isLead: false };
  const team: Team = {
    id: "t", name: "Research", description: "", revision: "1", ownerUserId: null, level: "use", isOwn: false,
    members: [
      { ...place, id: "a", isLead: lead, agentId: filled ? "first" : null },
      { ...place, id: "b" },
      { ...place, id: "c", agentId: "third", agentName: "Writer", modelPreset: "M" },
    ],
  };
  if (promoteLast) team.members[2].isLead = true;
  await view.render(<TeamStartDialog team={team} api={teamApi(request, "fallback")} folders={[{ id: "f", name: "Folder" }]}
    opener={createRef()} openCard={openCard} close={vi.fn()} />);
  await typeInto(document.querySelector("textarea")!, "Run");
  const folder = document.querySelector("select")!;
  expect(folder.value).toBe("");
  await click(buttonByText(copy.start));
  expect(request).not.toHaveBeenCalled();
  await act(async () => {
    folder.value = "f";
    folder.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(request).toHaveBeenCalledWith("/api/agent-teams/t/check",
    expect.objectContaining({ body: JSON.stringify({ folderId: "f", nodeId: "fallback" }) }));
  return { view, openCard, start: buttonByText(copy.start) };
}

it.each(["lead_empty", "lead_missing", "lead_preset_required"] as const)("explains %s and rechecks", async code => {
  const problems: StartProblem[] = code === "lead_preset_required" ? [{ code, placeId: "a" }] : [
    { code, placeId: code === "lead_empty" ? "a" : undefined },
    { code: "team_use" }, { code: "folder_edit" },
    { code: "place_empty", placeId: "b" },
    { code: "agent_use", placeId: "c" }, { code: "agent_owner_left", placeId: "c" },
    { code: "preset_missing", placeId: "c", modelPreset: "M" },
    { code: "preset_use", placeId: "c", modelPreset: "M" },
    ...(code === "lead_missing" ? [{ code: "place_empty" as const, placeId: "a" }] : []),
  ];
  const request = vi.fn().mockResolvedValueOnce(Response.json({ problems }))
    .mockResolvedValueOnce(Response.json({ problems: [] }));
  const { view, start } = await mount(request, code !== "lead_missing", code === "lead_preset_required");
  try {
    const items = document.querySelectorAll('[role="alert"] li');
    expect(items.length).toBe(problems.length);
    problems.forEach(({ code }, i) => {
      expect(items[i].textContent).toContain(copy[code].replace("{{model}}", "M"));
      expect(items[i].textContent).not.toContain(code);
    });
    expect(start.getAttribute("aria-disabled")).toBe("true");
    await click(start);
    expect(request).toHaveBeenCalledTimes(1);
    await click(buttonByText(copy.again));
    expect(start.getAttribute("aria-disabled")).toBe("false");
  } finally { await view.dispose(); }
});

it("sends once on double click and retries the same payload after a lost response", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ problems: [] }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ card: { id: "new" } }, { status: 202 }));
  const { view, start, openCard } = await mount(request);
  try {
    await act(async () => { start.click(); start.click(); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain(copy.failed);
    await click(start);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
      nodeId: "fallback", folderId: "f", title: "Research", request: "Run", idempotencyKey: expect.any(String),
    });
    expect(request.mock.calls[2][1].body).toBe(request.mock.calls[1][1].body);
    expect(openCard).toHaveBeenCalledWith("new");
  } finally { await view.dispose(); }
});

it("links a created card when execution was refused with 409", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ problems: [] }))
    .mockResolvedValueOnce(Response.json({ card: { id: "new" }, reason: "Stopped" }, { status: 409 }));
  const { view, start, openCard } = await mount(request);
  try {
    await click(start);
    expect(document.body.textContent).toContain(copy.refused);
    expect(document.querySelector('a[href="/?card=new"]')?.textContent).toBe(copy.open);
    expect(openCard).not.toHaveBeenCalled();
    expect(start.getAttribute("aria-disabled")).toBe("true");
  } finally { await view.dispose(); }
});

it("numbers the promoted lead first in start problems", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({
    problems: [{ code: "agent_use", placeId: "c" }, { code: "place_empty", placeId: "b" }],
  }));
  const { view } = await mount(request, false, true, true);
  try {
    const places = document.querySelectorAll('[role="alert"] strong');
    expect(places[0].textContent).toContain(copy.place.replace("{{number}}", "1") + " Writer");
    expect(places[1].textContent).toContain(copy.place.replace("{{number}}", "3"));
  } finally { await view.dispose(); }
});
