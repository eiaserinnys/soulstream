/** @vitest-environment jsdom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { buttonByText, click, createDomView, enableReactAct, typeInto } from "../tests/dom_test_helpers";
import { teams, teamMembers as member, teamStart } from "../../../packages/i18n/src/locales/ko/admin.json";
import { AgentTeamsTab } from "./AgentTeamsTab";
import { SettingsDraftContext, type SettingsDraft } from "./config/settings-draft";

vi.mock("../lib/persistent-sessions", () => ({
  createPersistentSessionsApi: () => ({ list: async () => ({ create_defaults: {} }) }),
}));
vi.mock("../v3/AgentSelectionField", () => ({
  AgentSelectionField: ({ onChange }: { onChange(id: string): void }) =>
    <button onClick={() => onChange("replacement")}>Replace</button>,
}));
enableReactAct();

async function mount(level: string, admin = false, conflict = false, deleted = false, leadId = "a") {
  const view = createDomView();
  const lead = { id: "a", agentId: null, isLead: leadId === "a", modelPreset: "model", roleCardNodeId: "role" };
  const team = { id: "t", name: "Original", description: "", revision: "7", level,
    ownerUserId: "u", isOwn: !admin, members: [lead, { ...lead, id: "b", agentId: "writer", isLead: leadId === "b" }] };
  const writes: { url: string; method: string; body: any }[] = [];
  const request: typeof fetch = async (url, init) => {
    if (url === "/api/admin/users") return Response.json({ users: [{ id: "u", display_name: "Owner" }] });
    if (init?.method === "GET") return Response.json({ teams: [team] });
    const body = JSON.parse(String(init?.body ?? "null"));
    writes.push({ url: String(url), method: init!.method!, body });
    if (deleted && init?.method === "DELETE") return Response.json({}, { status: 404 });
    if (conflict) return Response.json({}, { status: 409 });
    return Response.json({ ...team, ...body, id: init?.method === "POST" ? "new" : team.id });
  };
  let draft: SettingsDraft | null = null;
  await view.render(<SettingsDraftContext.Provider value={{ publish: d => { draft = d; }, leave: (_, go) => go() }}>
    <AgentTeamsTab request={request} isAdmin={admin} />
  </SettingsDraftContext.Provider>);
  return { writes, save: () => act(async () => { await draft!.save(); }), dispose: view.dispose };
}

const has = (label: string) => Array.from(document.querySelectorAll("button")).some(b => b.textContent === label);
const nameField = () => document.querySelector<HTMLInputElement>("input")!;

it.each(["view", "use", "edit", "manage"])("shows %s actions and the empty lead", async level => {
  const view = await mount(level);
  expect(document.body.textContent).toContain(member.lead + " · " + member.empty);
  expect(document.body.textContent).toContain(member.noLead);
  expect(has(teamStart.start)).toBe(level !== "view");
  expect(has(teams.delete)).toBe(level === "manage");
  expect(has(member.remove)).toBe(["edit", "manage"].includes(level));
  if (["view", "use"].includes(level)) expect(document.body.textContent).toContain(member.help);
  await view.dispose();
});

it.each(["edit", "view"])("explains an empty non-lead place for %s", async level => {
  const view = await mount(level, false, false, false, "b");
  const alert = document.querySelector('[role="alert"]')?.textContent;
  expect(alert).toContain(member.emptyPlace);
  expect(alert).not.toContain(member.noLead);
  expect(alert?.includes(member.help)).toBe(level === "view");
  await view.dispose();
});

it.each(["Replace", member.promote, member.remove])("repairs in one save via %s", async action => {
  const view = await mount("manage");
  await click(buttonByText(action));
  expect(has(teamStart.start)).toBe(false);
  expect(has(teams.delete)).toBe(false);
  await view.save();
  expect(view.writes).toHaveLength(1);
  expect(view.writes[0]).toMatchObject({ method: "PUT", url: "/api/agent-teams/t", body: { revision: "7" } });
  const places = view.writes[0].body.members;
  if (action === member.remove) expect(places).toMatchObject([{ id: "b" }]);
  else {
    expect(places[0]).toMatchObject({ id: "a", agentId: action === "Replace" ? "replacement" : null,
      isLead: action === "Replace", modelPreset: "model", roleCardNodeId: "role" });
    expect(places[1].isLead).toBe(action === member.promote);
  }
  await view.dispose();
});

it.each([true, false])("creates and deletes with admin=%s", async admin => {
  const view = await mount("manage", admin);
  if (admin) expect(document.body.textContent).toContain("Owner");
  await click(buttonByText(teams.new));
  await typeInto(nameField(), "Created");
  const shared = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(Boolean(shared)).toBe(admin);
  if (admin) await click(shared!);
  await view.save();
  expect(view.writes[0]).toEqual({ method: "POST", url: "/api/agent-teams",
    body: { name: "Created", description: "", shared: admin, members: [] } });
  await click(buttonByText(teams.delete));
  await click(buttonByText(teams.delete, document.querySelector('[role="dialog"]')!));
  expect(view.writes[1]).toMatchObject({ method: "DELETE", url: "/api/agent-teams/new" });
  await view.dispose();
});

it("preserves the draft on conflict until explicit reload", async () => {
  const view = await mount("edit", false, true);
  await typeInto(nameField(), "Mine");
  await view.save();
  expect(nameField().value).toBe("Mine");
  expect(document.body.textContent).toContain(teams.changed);
  await click(buttonByText(teams.reload));
  expect(nameField().value).toBe("Original");
  await view.dispose();
});

it("offers reload instead of retrying a delete after the team disappeared", async () => {
  const view = await mount("manage", false, false, true);
  try {
    await click(buttonByText(teams.delete));
    await click(buttonByText(teams.delete, document.querySelector('[role="dialog"]')!));
    expect(document.body.textContent).toContain(teams.gone);
    await click(buttonByText(teams.reload));
    expect(document.body.textContent).not.toContain(teams.gone);
    expect(view.writes).toHaveLength(1);
  } finally { await view.dispose(); }
});
