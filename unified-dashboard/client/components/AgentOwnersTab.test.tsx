/** @vitest-environment happy-dom */
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonByText, click, createDomView, enableReactAct, waitFor, type DomView } from "../tests/dom_test_helpers";
import { AgentOwnersTab } from "./AgentOwnersTab";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: object) => values ? key + JSON.stringify(values) : key, i18n: { language: "en" } }),
}));

enableReactAct();
let view: DomView | undefined;
afterEach(async () => { await view?.dispose(); });

it("renders agents and hands a profile to the selected user", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      agents: [{
        id: "support", kind: "profile", name: "Support agent", version: 4,
        owner_display_name: "Former owner", owner_disabled_at: null,
      }],
      users: [{ id: "someone", email: "someone@example.test", display_name: "Someone" }],
    }))
    .mockResolvedValueOnce(Response.json({ handovers: [], items: [] }))
    .mockResolvedValueOnce(Response.json({ users: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  view = createDomView();
  await view.render(<AgentOwnersTab request={request} />);
  expect(view.container.textContent).toContain("Support agent");
  expect(view.container.textContent).toContain("Former owner");
  await click(buttonByText("admin.agentOwners.handTo"));
  const picker = document.querySelector<HTMLButtonElement>('[aria-label="admin.agentOwners.chooseUser"]')!;
  await click(picker);
  const option = document.querySelector<HTMLElement>('[role="option"]')!;
  expect(option.textContent).toBe("Someone (someone@example.test)");
  await click(option);
  await click(buttonByText("admin.agentOwners.confirm"));
  expect(request).toHaveBeenLastCalledWith("/api/admin/agent-owners/hand-over", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({ id: "support", kind: "profile", owner_user_id: "someone", expected_version: 4 }),
  }));
  await waitFor(() => expect(view?.container.textContent).toContain("admin.handover.empty"));
});

const kinds = ["agent_profile", "persistent_session", "recurring_job", "card", "external_agent",
  "access_link", "inbound_webhook", "outbound_webhook"];
const items = kinds.map((kind, index) => ({
  kind, id: "row-" + index, item_id: "resource", handover_id: "h", title: "Work " + index,
  revision: "12", still_theirs: true, place: "Project", maker: index < 4 ? "creator@example.test" : "not recorded",
  atom_follows_leaver: !index, suggested_user_id: "next",
}));
const leaver = { id: "h", user_id: "old", email: "old@example.test", started_at: "2026-12-20" };
async function show(rows: object[], handovers: object[] = [leaver], status = 204) {
  const users = [{ id: "next", email: "next@example.test" }];
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "POST") return new Response(null, { status });
    if (url === "/api/admin/handovers") return Response.json({ items: rows, handovers });
    if (url === "/api/admin/users") return Response.json({ users });
    return Response.json({ agents: [], users });
  });
  view = createDomView();
  await view.render(<AgentOwnersTab request={request} />);
  return { host: view.container, request };
}

it("shows all kinds, maker sources, restrictions and Atom states", async () => {
  const { host } = await show([...items,
    ...["session", "external_agent"].map(made_via => ({ ...items[2], id: made_via, made_via })),
    { ...items[2], id: "legacy", maker: "saved text" },
  ], ["waiting", "manual"].flatMap(atom_state => [
    { ...leaver, atom_state, id: atom_state === "waiting" ? "h" : "manual" },
    { ...leaver, atom_state, id: "back" + atom_state, ended_at: "2026-12-21" },
  ]));
  for (const key of [...kinds, "unknown", "key", "via_session", "via_external_agent",
    "off_waiting", "off_manual", "back_waiting", "back_manual"]) {
    expect(host.textContent).toContain("admin.handover." + key);
  }
  for (const text of ["Project", "creator@example.test", "saved text", "next@example.test"]) {
    expect(host.textContent).toContain(text);
  }
  const rows = [...host.querySelectorAll("li")];
  for (const row of rows.slice(4, 8)) {
    expect(row.textContent).not.toContain("do_given");
    expect(row.querySelectorAll("button")).toHaveLength(2);
  }
});

it("closes empty and settled sections and excludes changed items", async () => {
  const { host } = await show([
    { ...items[3], still_theirs: false },
    { ...items[0], decision: "given", decided_by: "next", decided_at: "2026-12-22" },
  ], [leaver, { ...leaver, id: "empty" }]);
  expect(host.querySelectorAll("details")).toHaveLength(2);
  expect(host.querySelector("details[open]")).toBeNull();
  expect(host.querySelector("li")?.textContent).toContain("admin.handover.gone");
  expect(host.querySelector("li")?.querySelector("button")).toBeNull();
  expect(host.querySelectorAll("li button")).toHaveLength(1);
  expect(host.textContent).toContain("admin.handover.key");
  expect(host.textContent).toContain("2026");
});

it.each(["given", "kept", "deleted"])("confirms %s with the handover row revision", async decision => {
  const item = items[decision === "given" ? 1 : 2]!;
  const { host, request } = await show([item]);
  const key = "admin.handover.do_" + decision;
  await click(buttonByText(key));
  expect(request).toHaveBeenCalledTimes(3);
  if (decision === "given") {
    expect(document.body.textContent).toContain("admin.handover.history");
    await click(document.querySelector<HTMLButtonElement>('[role="combobox"]')!);
    await click(document.querySelector<HTMLElement>('[role="option"]')!);
  } else {
    expect(document.body.textContent).toContain("confirm_" + decision);
    if (decision === "kept") expect(document.body.textContent).toContain("admin.handover.paused");
  }
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(button => button.textContent === key)!;
  await click(confirm);
  expect(request).toHaveBeenCalledWith("/api/admin/handovers/decide", expect.objectContaining({
    method: "POST", body: JSON.stringify({ item_id: item.id, revision: "12", decision,
      ...(decision === "given" ? { owner_user_id: "next" } : {}) }),
  }));
  expect(host.textContent).toContain(item.title);
});

it.each([409, 422])("explains refusal %s", async status => {
  await show([items[2]!], [leaver], status);
  await click(buttonByText("admin.handover.do_given"));
  expect(document.body.textContent).toContain("admin.handover.paused");
  await click(document.querySelector<HTMLButtonElement>('[role="combobox"]')!);
  await click(document.querySelector<HTMLElement>('[role="option"]')!);
  await click([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(button => button.textContent === "admin.handover.do_given")!);
  expect(document.body.textContent).toContain(status === 409 ? "admin.agentOwners.refresh" : "admin.handover.denied");
});

it("has no sections for one active user", async () => {
  const { host } = await show([], []);
  expect(host.textContent).toBe("admin.handover.empty");
});

it.each([204, 503])("keeps focus in Handover after collection returns %s", async status => {
  let collected = false;
  const request: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      collected = status === 204;
      return new Response(null, { status });
    }
    if (url === "/api/admin/users") return Response.json({ users: [{ id: "old", email: leaver.email, disabled: true }] });
    if (url === "/api/admin/handovers") return Response.json({ handovers: collected ? [leaver] : [], items: [] });
    return Response.json({ agents: [], users: [] });
  };
  view = createDomView();
  await view.render(<AgentOwnersTab request={request} />);
  const button = buttonByText("admin.handover.collect");
  button.focus();
  await click(button);
  expect(view.container.textContent).toContain(collected ? "waitingCount" : "admin.handover.failed");
  expect(document.activeElement).toBe(view.container.firstElementChild);
});

const branch = { ...items[4], kind: "atom_branch", title: "Private branch", place: "Skills / Tools" };

async function chooseRecipient() {
  await click(document.querySelector<HTMLElement>('[role="combobox"]')!);
  await click(document.querySelector<HTMLElement>('[role="option"]')!);
}

it.each(["given", "kept", "deleted"])("counts and confirms branch %s", async decision => {
  const { host, request } = await show([branch]);
  const row = host.querySelector("details[open] li")!;
  expect(host.textContent).toContain('waitingCount{"count":1}');
  expect(row.textContent).toContain("Private branch");
  expect(row.textContent).toContain("admin.handover.atom_branch · Skills / Tools");
  expect(row.textContent).not.toMatch(/unknown|handover.private|handover.by/);
  expect(row.querySelectorAll("button")).toHaveLength(3);
  const key = "admin.handover.do_" + decision;
  await click(buttonByText(key));
  expect(document.body.textContent).toContain("admin.handover.branch_" + decision);
  if (decision === "given") await chooseRecipient();
  await click(buttonByText(key, document.querySelector('[role="dialog"]')!));
  expect(request).toHaveBeenCalledWith("/api/admin/handovers/decide", expect.objectContaining({
    method: "POST", body: JSON.stringify({ item_id: branch.id, revision: "12", decision,
      ...(decision === "given" ? { owner_user_id: "next" } : {}) }),
  }));
});

it.each([
  [422, "person_off", "personOff"],
  [422, "no_account", "noAccount"],
  [422, "atom_write_required", "writeRequired"],
  [422, "recipient_branch_shared", "shared"],
  [409, "item_changed", "branchChanged"],
  [409, "instruction_key_required", "instructionKey"],
  [409, "parent_readable", "privacy"],
  [409, "privacy_unknown", "privacy"],
  [409, "parent_moved", "moved"],
  [409, "branch_moved", "moved"],
  [409, "branch_mapped", "mapped"],
  [409, "atom_refused", "refused"],
  [503, "disconnected", "offline"],
  [503, "unavailable", "offline"],
  [409, "future_reason", "changed"],
  [409, "", "changed"],
  [503, "future_reason", "failed"],
  [422, "", "failed"],
] as const)("handles branch refusal %s %s", async (status, reason, message) => {
  const { request } = await show([branch]);
  await click(buttonByText("admin.handover.do_given"));
  await chooseRecipient();
  request.mockResolvedValueOnce(new Response(reason ? JSON.stringify({ reason }) : null, { status }));
  const confirm = () => click(buttonByText("admin.handover.do_given", document.querySelector<HTMLElement>('[role="dialog"]')!));
  await confirm();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("admin.handover." + message);
  if (reason) expect(dialog.textContent).not.toContain(reason);
  if (reason === "item_changed") {
    await click(buttonByText("admin.handover.checkAtom", dialog as HTMLElement));
    expect(request.mock.calls[4]).toEqual(["/api/admin/handovers", expect.objectContaining({method:"POST", body:'{"user_id":"old"}'})]);
    expect(request.mock.calls.slice(5).some(([url]) => url === "/api/admin/handovers")).toBe(true);
  } else if (message === "changed") {
    await click(buttonByText("admin.agentOwners.refresh", dialog as HTMLElement));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(request.mock.calls.slice(4).some(([url]) => url === "/api/admin/handovers")).toBe(true);
    expect(request.mock.calls.filter(([url]) => url === "/api/admin/handovers/decide")).toHaveLength(1);
  } else {
    if (status === 422) await chooseRecipient();
    await confirm();
    expect(request.mock.calls[4]).toEqual(request.mock.calls[3]);
  }
});

it("reloads the directory and handovers on a conflicting Atom check", async () => {
  const { host, request } = await show([], [{ ...leaver, atom_branches_pending: true, atom_state: "waiting" }], 409);
  await click(buttonByText("admin.handover.checkAtom"));
  await waitFor(() => expect(request.mock.calls.slice(4).map(([url]) => url)).toEqual(
    expect.arrayContaining(["/api/admin/handovers", "/api/admin/users"]),
  ));
  expect(host.textContent).not.toContain("admin.handover.checkFailed");
});

it("keeps pending branches visible through a single recheck and reports failure", async () => {
  const { host, request } = await show([], [{ ...leaver, atom_state: "waiting", atom_branches_pending: true }]);
  expect(host.querySelector("details[open]")?.textContent).toContain("admin.handover.branchesPending");
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const button = buttonByText("admin.handover.checkAtom");
  await click(button);
  await click(button);
  expect(request).toHaveBeenCalledTimes(4);
  expect(host.textContent).toContain(leaver.email);
  await act(async () => finish(new Response(null, {status:204})));
  await waitFor(() => expect(request.mock.calls.slice(4).some(([url]) => url === "/api/admin/handovers")).toBe(true));
  await waitFor(() => expect(button.textContent).toBe("admin.handover.checkAtom"));
  request.mockResolvedValueOnce(new Response(null, {status:503}));
  await click(button);
  await waitFor(() => expect(host.textContent).toContain("admin.handover.checkFailed"));
});

it("lets an Admin give to another person after a 422", async () => {
  const users = ["first", "second"].map(id => ({ id, email: id + "@example.test" }));
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "POST") {
      return JSON.parse(String(init.body)).owner_user_id === "first"
        ? Response.json({ reason: "no_account" }, { status: 422 })
        : new Response(null, { status: 204 });
    }
    if (url === "/api/admin/handovers") return Response.json({ items: [branch], handovers: [leaver] });
    return Response.json({ agents: [], users });
  });
  view = createDomView();
  await view.render(<AgentOwnersTab request={request} />);
  const key = "admin.handover.do_given";
  await click(buttonByText(key));
  await chooseRecipient();
  const dialog = document.querySelector('[role="dialog"]')!;
  await click(buttonByText(key, dialog));
  expect(dialog.textContent).toContain("admin.handover.noAccount");
  await click(dialog.querySelector<HTMLElement>('[role="combobox"]')!);
  const second = document.querySelectorAll<HTMLElement>('[role="option"]')[1]!;
  await act(async () => second.focus());
  await click(second);
  await click(buttonByText(key, dialog));
  expect(request.mock.calls[4]?.[1]?.body).toContain('"owner_user_id":"second"');
});

it.each(["given", "deleted"])("shows who keeps access and who would gain it when a home is %s", async decision => {
  const home = { ...items[4], kind: "home", title: "Home", readers: [{ name: "Sam", folders: ["Plans", "Reports"] }] };
  const { host, request } = await show([home]);
  expect(host.querySelector("li")?.textContent).toContain("admin.handover.home");
  const key = "admin.handover.do_" + decision;
  await click(buttonByText(key));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain("admin.handover.home_" + decision);
  expect(dialog.textContent).toContain("Sam · Plans, Reports");
  if (decision === "given") await chooseRecipient();
  request.mockResolvedValueOnce(Response.json({ reason: "home_access", gained: ["Lee"], lost: [] }, { status: 422 }));
  await click(buttonByText(key, dialog));
  expect(dialog.textContent).toContain("admin.handover.homeGain Lee");
});
