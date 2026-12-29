/** @vitest-environment happy-dom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { buttonByText, click, createDomView, enableReactAct, typeInto } from "../tests/dom_test_helpers";
import { teams, teamMembers as member, teamStart } from "../../../packages/i18n/src/locales/ko/admin.json";
import { AgentTeamsTab } from "./AgentTeamsTab";
import { SettingsDraftContext, type SettingsDraft } from "./config/settings-draft";

const listAgents = vi.hoisted(() => vi.fn(async (): Promise<{ id: string; name: string }[]> => []));
vi.mock("../lib/persistent-sessions", () => ({
  createPersistentSessionsApi: () => ({ list: async () => ({ create_defaults: { node_id: "fallback" } }), listAgents }),
}));
vi.mock("../v3/AgentSelectionField", () => ({
  AgentSelectionField: ({ onChange }: { onChange(id: string): void }) =>
    <button onClick={() => onChange("replacement")}>Replace</button>,
}));
enableReactAct();

it("blocks newly vacant places and malformed role IDs but permits existing vacancies", async () => {
  const view = await mount("manage");
  try {
    const role = document.querySelectorAll("input")[2];
    await typeInto(role, "bad");
    expect(view.blocked()).toBe(true);
    await view.save();
    expect(view.writes).toHaveLength(0);
    await typeInto(role, "");
    expect(view.blocked()).toBe(false);
    await click(buttonByText(member.add));
    expect(view.blocked()).toBe(true);
    await view.save();
    expect(view.writes).toHaveLength(0);
  } finally { await view.dispose(); }
});

async function mount(level: string, admin = false, conflict = false, deleted = false, leadId = "a", saving?: Promise<void>) {
  const view = createDomView();
  const lead = { id: "a", agentId: null, isLead: leadId === "a", modelPreset: "model", roleCardNodeId: "b1e9241d-e949-44ce-aeb7-bbb684426577" };
  const team = { id: "t", name: "Original", description: "", revision: "7", level,
    ownerUserId: "u", isOwn: !admin, members: [lead, { ...lead, id: "b", agentId: "writer", isLead: leadId === "b" }] };
  const writes: { url: string; method: string; body: any }[] = [];
  const request: typeof fetch = async (url, init) => {
    if (url === "/api/nodes/fallback/model-presets") return Response.json({ model_presets: [] });
    if (url === "/api/admin/users") return Response.json({ users: [{ id: "u", display_name: "Owner" }] });
    if (init?.method === "GET") return Response.json({ teams: level ? [team] : [] });
    const body = JSON.parse(String(init?.body ?? "null"));
    writes.push({ url: String(url), method: init!.method!, body });
    await saving;
    if (deleted && init?.method === "DELETE") return Response.json({}, { status: 404 });
    if (conflict) return Response.json({}, { status: 409 });
    return Response.json({ ...team, ...body, id: init?.method === "POST" ? "new" : team.id });
  };
  let draft: SettingsDraft | null = null;
  await view.render(<SettingsDraftContext.Provider value={{ publish: d => { draft = d; }, leave: (_, go) => go() }}>
    <AgentTeamsTab request={request} isAdmin={admin} />
  </SettingsDraftContext.Provider>);
  return { writes, discard: () => act(() => draft!.discard()), beginSave: () => draft!.save(), blocked: () => draft?.saveBlocked, save: () => act(async () => { await draft!.save(); }), dispose: view.dispose };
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
      isLead: action === "Replace", modelPreset: "model", roleCardNodeId: "b1e9241d-e949-44ce-aeb7-bbb684426577" });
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
    body: { nodeId: "fallback", name: "Created", description: "", shared: admin, members: [] } });
  await click(buttonByText(teams.delete));
  await click(buttonByText(teams.delete, document.querySelector('[role="dialog"]')!));
  expect(view.writes[1]).toMatchObject({ method: "DELETE", url: "/api/agent-teams/new" });
  await view.dispose();
});

it("locks the editor during save and uses the catalog node", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const view = await mount("edit", false, false, false, "a", pending);
  try {
    await typeInto(nameField(), "Revised");
    let result!: Promise<boolean>;
    await act(async () => { result = view.beginSave(); });
    expect(view.writes[0].body.nodeId).toBe("fallback");
    expect(nameField().closest("[inert]")).not.toBeNull();
    await act(async () => { finish(); await result; });
    expect(nameField().closest("[inert]")).toBeNull();
  } finally { await view.dispose(); }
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

const exampleIds = ["card-lead", "researcher", "builder", "delivery"];
function exampleView(ids = exampleIds, level = "") {
  listAgents.mockResolvedValueOnce(ids.map(id => ({ id, name: "Demo " + id })).reverse());
  return mount(level, true);
}

it.each(["card-lead", "builder", "existing"])("hides the example for %s", async condition => {
  const view = await exampleView(exampleIds.filter(id => id !== condition), condition === "existing" ? "manage" : "");
  expect(has(teams.example)).toBe(false);
  await view.dispose();
});

it("waits for loading before offering the example", async () => {
  let release!: () => void;
  listAgents.mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve(exampleIds.map(id => ({ id, name: id })));
  }));
  const view = await mount("");
  expect(has(teams.example)).toBe(false);
  await act(async () => release());
  expect(has(teams.example)).toBe(true);
  await view.dispose();
});

it("opens an unsaved example and saves exactly one private team", async () => {
  const view = await exampleView();
  await click(buttonByText(teams.example));
  expect(nameField().value).toBe(teams.exampleName);
  expect(document.querySelectorAll("input")[1].value).toBe(teams.exampleDescription);
  expect(document.body.textContent).toContain(member.lead + " · Demo card-lead");
  expect(document.body.textContent).toMatch(/Demo card-lead.*Demo researcher.*Demo builder.*Demo delivery/s);
  expect(view.writes).toEqual([]);
  await view.save();
  expect(view.writes).toMatchObject([{ method: "POST", url: "/api/agent-teams", body: {
    shared: false, members: exampleIds.map((agentId, i) => ({
      agentId, isLead: i === 0, modelPreset: null, roleCardNodeId: null,
    })),
  } }]);
  await view.dispose();
});

it("omits unavailable optional agents and discards without writing", async () => {
  const view = await exampleView(exampleIds.filter(id => id !== "researcher"));
  await click(buttonByText(teams.example));
  expect(document.body.textContent).toMatch(/Demo card-lead.*Demo builder.*Demo delivery/s);
  expect(document.body.textContent).not.toContain(member.empty);
  expect(has(member.remove)).toBe(true);
  expect(Array.from(document.querySelectorAll("button")).filter(b => b.textContent === member.remove)).toHaveLength(3);
  await view.discard();
  expect(has(teams.example)).toBe(true);
  expect(document.querySelector("input")).toBeNull();
  expect(view.writes).toEqual([]);
  await view.dispose();
});
