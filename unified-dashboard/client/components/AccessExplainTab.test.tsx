/** @vitest-environment happy-dom */
import { act } from "react";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { expect, it } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { AccessExplainTab } from "./AccessExplainTab";
import { visibleConfigTabs } from "./config/configTabs";

enableReactAct();

it("shows the records tab only to Admins and displays the deciding role and folder", async () => {
  expect(visibleConfigTabs(false, key => key).some(tab => tab.id === "access_explain")).toBe(false);
  expect(visibleConfigTabs(true, key => key).find(tab => tab.id === "access_explain")).toMatchObject({
    group: "records", adminOnly: true,
  });
  const decidingEntry = { role_id: "role", resource_id: "parent", effect: "deny" };
  const request = (async (url: string) => {
    if (url === "/api/admin/access/subjects") return Response.json({
      users: [{ id: "person", email: "person@example.test", displayName: null }],
      folders: [{ id: "child", name: "Child folder" }],
      agentProfiles: [], sessions: [],
    });
    if (url.startsWith("/api/admin/access/explain")) return Response.json({
      level: "none", decidingEntry,
      roles: [{ id: "role", name: "Restricted role", nearestEntry: { role_id: "role", resource_id: "child", effect: "allow", level: "edit" } }],
      entryFolders: [{ id: "parent", name: "Archived parent" }, { id: "child", name: "Child folder" }],
    });
    if (url.startsWith("/api/admin/access/reach?userId=")) return Response.json({
      folders: [{ id: "archived", name: "Archived sibling", level: "view" }],
    });
    return Response.json({ users: [], folders: [] });
  }) as typeof fetch;
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<AccessExplainTab request={request} />));
    const [person, , , folder] = container.querySelectorAll("select");
    await act(async () => {
      person!.value = "person";
      person!.dispatchEvent(new Event("change", { bubbles: true }));
      folder!.value = "child";
      folder!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector("section strong")?.parentElement?.textContent)
      .toContain("Restricted role · Archived parent");
    expect(container.querySelector("section li")?.textContent).toContain("Restricted role · Child folder");
    expect(container.textContent).toContain("Archived sibling ·");
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows the deciding term for a selected agent profile and running session", async () => {
  const i18n = createI18n("en");
  const request = (async (url: string) => {
    if (url === "/api/admin/access/subjects") return Response.json({ users: [], folders: [{id: "F", name: "Folder"}],
      agentProfiles: [{id: "a", name: "Agent"}], sessions: [{id: "s", name: "Running session"}, {id: "d", name: "Delegate"}],
    });
    if (url.includes("agentProfileId=a")) return Response.json({ level: "view", decidingTerm: "owner" });
    if (url.includes("sessionId=s")) return Response.json({ level: "use", decidingTerm: "starter" });
    if (url.includes("sessionId=d")) return Response.json({
      level: "view", decidingTerm: "owner", decidingSessionId: "s",
      terms: [
        {kind: "owner", level: "manage", sessionId: "d"},
        {kind: "owner", level: "view", sessionId: "s"},
      ],
    });
    return Response.json({ users: [] });
  }) as typeof fetch;
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}><AccessExplainTab request={request} /></I18nextProvider>,
    ));
    const [, profile, session, folder] = container.querySelectorAll("select");
    async function select(element: HTMLSelectElement, value: string) {
      await act(async () => {
        element.value = value;
        element.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    await select(folder!, "F");
    await select(profile!, "a");
    expect(container.querySelector("section strong")?.parentElement?.textContent).toContain("Access is limited by Owner");
    await select(session!, "s");
    expect(profile!.value).toBe("");
    expect(container.querySelector("section strong")?.parentElement?.textContent).toContain("Access is limited by Session starter");
    await select(session!, "d");
    expect(container.querySelector("section strong")?.parentElement?.textContent)
      .toContain("Access is limited by Owner · Ancestor session (Running session)");
    const rows = [...container.querySelectorAll("section li")].map(row => row.textContent);
    expect(rows).toEqual([
      expect.stringContaining("Owner · Selected session (Delegate)"),
      expect.stringContaining("Owner · Ancestor session (Running session)"),
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("merges accounts, switches targets and explains Use separately from Set up", async () => {
  const {container, root} = createDomView();
  const calls: string[] = [];
  const rule = {role_name:"Engineering",group_name:"Contractors",account_key:"saved",backend_id:"claude",effect:"deny",level:"use"};
  let failed = true;
  const request = (async (url: string) => {
    if (url === "/api/admin/access/subjects") return Response.json({users:[{id:"u",email:"u@test"}],folders:[{id:"f",name:"Folder"}],
      agentProfiles:[{id:"a",name:"Agent"}],sessions:[],savedAccounts:[
        {backend:"claude",key:"Saved",label:"Disconnected"},{backend:"claude",key:"saved",label:"Disconnected"},
        {backend:"claude",key:"connected",label:"Stale name"},
      ],
    });
    if (url === "/api/usage/summary") return Response.json({nodes:[{nodeId:"Studio",providers:{
      claude:{accounts:[{id:"CONNECTED",email:"current@test"}]},codex:{status:"auto"},
    }}]});
    if (url.includes("central/accounts")) {
      if (failed) return new Response(null,{status:503});
      return Response.json({accounts:[{id:"central",email:"central@test"}]});
    }
    if (url.includes("/explain?")) {
      calls.push(url);
      if (!url.includes("backendId")) return Response.json({level:"edit"});
      if (url.includes("action=manage")) return Response.json({allowed:false,deciding:null,roles:[],scope:{kind:"accounts",accountIds:[]}});
      return Response.json({allowed:false,deciding:rule,scope:{kind:"all"},sandbox:{computers:["Studio"]},
        roles:[{...rule,rule,decided:true},{...rule,role_name:"Research",group_name:null,rule:{...rule,effect:"allow"},overridden:true}]});
    }
    return Response.json({folders:[],users:[]});
  }) as typeof fetch;
  const picker = (index: number) => container.querySelectorAll("select")[index]!;
  async function select(index: number,value: string) {
    await act(async () => {
      picker(index).value = value;
      picker(index).dispatchEvent(new Event("change",{bubbles:true}));
    });
  }
  try {
    await act(async () => root.render(<I18nextProvider i18n={createI18n("en")}><AccessExplainTab request={request}/></I18nextProvider>));
    await select(0,"u");
    await select(3,"f");
    await select(5,"claude");
    expect(picker(3).value).toBe("");
    expect(picker(6).textContent).toContain("current@test");
    expect(picker(6).textContent).not.toContain("Stale name");
    expect([...picker(6).options].filter(o => o.text === "Disconnected")).toHaveLength(1);
    failed = false;
    await act(async () => container.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(picker(6).textContent).toContain("central@test");
    await select(6,"saved");
    expect(calls.at(-1)).toContain("backendId=claude&action=use&accountKey=saved");
    for (const value of ["Denied","Engineering","via group Contractors","Sandbox · Studio","Roles checked","Deciding rule","overridden by Deny"])
      expect(container.textContent).toContain(value);
    await select(6,"custom");
    expect(calls.at(-1)).toContain("customEndpoint=1");
    await select(7,"manage");
    expect(picker(6).value).toBe("");
    expect(calls.at(-1)).toMatch(/action=manage$/);
    await select(6,"saved");
    expect(calls.at(-1)).toContain("action=manage&accountKey=saved");
    expect(container.textContent).toContain("Nothing allows this action.");
    await select(4,"a");
    expect(picker(5).value).toBe("");
    await select(5,"codex");
    expect(picker(4).value).toBe("");
    expect(picker(6).textContent).toContain("Studio");
    await select(3,"f");
    expect(picker(5).value).toBe("");
    expect(container.querySelector("section")?.textContent).toContain("Edit");
  } finally {
    await act(async () => root.unmount());
  }
});

it("explains a stale Codex permission without an identity", async () => {
  const { root, container } = createDomView();
  const request: typeof fetch = async url => {
    const path = String(url);
    if (path.includes("subjects")) return Response.json({users:[{id:"u",email:"member@test"}],folders:[],agentProfiles:[],sessions:[],savedAccounts:[]});
    if (path.includes("explain?")) return Response.json({allowed:false,roles:[],scope:{kind:"accounts",accountIds:[]},
      staleCodex:{state:"different",node:"Studio"}});
    if (path.includes("summary")) return Response.json({nodes:[]});
    if (path.includes("accounts")) return Response.json({accounts:[]});
    return Response.json({users:[{id:"u",email:"member@test"}],folders:[]});
  };
  try {
    await act(async () => root.render(<I18nextProvider i18n={createI18n("en")}><AccessExplainTab request={request}/></I18nextProvider>));
    for (const [index, value] of [[0,"u"],[5,"codex"]] as const) await act(async () => {
      const select = container.querySelectorAll("select")[index]!;
      select.value = value;
      select.dispatchEvent(new Event("change",{bubbles:true}));
    });
    expect(container.textContent).toContain("Stale Codex account grant (different login on Studio)");
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("uses the subjects catalog and shows the role and group that grant a Settings page", async () => {
  const { root, container } = createDomView();
  const calls: string[] = [];
  const request: typeof fetch = async url => {
    const path = String(url);
    calls.push(path);
    if (path.endsWith("/subjects")) return Response.json({
      users: [{ id: "u", email: "reader@example.test" }], folders: [], agentProfiles: [], sessions: [],
      settingsPages: ["audit_log"],
    });
    if (path.includes("settingsId=audit_log")) return Response.json({
      allowed: true, grants: [{ roleName: "Reader", groupName: "Reviewers" }],
    });
    return Response.json({ folders: [] });
  };
  try {
    await act(async () => root.render(<I18nextProvider i18n={createI18n("en")}><AccessExplainTab request={request} /></I18nextProvider>));
    for (const value of ["u", "audit_log"]) {
      const select = container.querySelector<HTMLOptionElement>(`option[value="${value}"]`)!.closest("select")!;
      await act(async () => {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    expect(container.textContent).toContain("Reader · via group Reviewers");
    expect(calls).not.toContain("/api/admin/users");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
