/** @vitest-environment happy-dom */
import { act, useState } from "react";
import { expect, it, vi } from "vitest";
import { UserManagementTab } from "./UserManagementTab";
import { AgentOwnersTab } from "./AgentOwnersTab";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

enableReactAct();

const USERS = { users: [{ email: "qa@example.test", displayName: "QA", isAdmin: true, allowedFolderIds: [], createdAt: "2026-10-01T00:00:00Z", createdBy: null }], folders: [] };
it("does not read or display multi-user settings for a non-admin", async () => {
  const request = vi.fn(async (_input: RequestInfo | URL) => Response.json(USERS));
  const view = createDomView();
  try {
    await view.render(<UserManagementTab isAdmin={false} request={request}/>);
    expect(view.container.querySelector("#multi-user-label")).toBeNull();
    expect(request.mock.calls.some(([path]) => String(path).endsWith("/admin/multi-user"))).toBe(false);
  } finally { await view.dispose(); }
});

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });

it("목록 조회가 실패하면 빈 목록 문구 대신 오류 안내를 보이고, 다시 불러오면 목록이 선다", async () => {
  let failing = true;
  const request = (async () => failing ? Response.json({}, { status: 500 }) : Response.json(USERS)) as typeof fetch;
  const { container: host, root } = createDomView();
  try {
    await act(async () => root.render(<UserManagementTab request={request} />));
    await settle();
    expect(host.textContent).not.toContain("등록된 사용자가 없습니다");
    expect(host.querySelector('[data-testid="user-management-table-scroll"]')).toBeNull();
    const notice = host.querySelector(".v3-error-notice");
    expect(notice?.textContent).toContain("사용자 목록을 불러오지 못했습니다.");
    expect(notice?.querySelector("pre")?.textContent).toBe("HTTP 500");
    expect(notice?.querySelector("button")?.textContent).toBe("다시 불러오기");

    failing = false;
    await act(async () => notice!.querySelector("button")!.click());
    await settle();
    expect(host.querySelector(".v3-error-notice")).toBeNull();
    expect(host.textContent).toContain("qa@example.test");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("조회가 성공했고 사용자가 없으면 빈 목록 문구를 보인다", async () => {
  const request = (async () => Response.json({ users: [], folders: [] })) as typeof fetch;
  const { container: host, root } = createDomView();
  try {
    await act(async () => root.render(<UserManagementTab request={request} />));
    await settle();
    expect(host.textContent).toContain("등록된 사용자가 없습니다");
    expect(host.querySelector(".v3-error-notice")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([true,false])("offers invitations without direct account creation, legacy=%s", async legacy => {
  let revoked = false;
  const request = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/admin/invitations/pending" && init?.method === "DELETE") {
      revoked = true;
      return Response.json({ ok: true });
    }
    return Response.json(url.endsWith("/invitations")
      ? { legacyServiceAccess: legacy, invitations: revoked ? [] : [{ id: "pending", email: "guest@example.test" }] }
      : USERS);
  };
  const {container,root} = createDomView();
  try {
    await act(async()=>root.render(<UserManagementTab request={request}/>));
    await settle();
    expect(container.textContent?.includes("레거시 서비스 접근")).toBe(legacy);
    expect(Array.from(container.querySelectorAll("button")).some(b=>b.textContent==="추가")).toBe(false);
    expect(container.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled).toBe(legacy);
    const revoke = [...container.querySelectorAll('button')].find(button => button.textContent === '철회');
    expect(revoke?.disabled).toBe(false);
    await act(async () => revoke!.click());
    expect(revoked).toBe(true);
    expect(container.textContent).not.toContain('guest@example.test');
  } finally {await act(async()=>root.unmount());container.remove();}
});

it("shows the Slack ID in the table and Admin editor", async () => {
  const request = async () => Response.json({ users: [{ ...USERS.users[0], slackId: "W123456" }], folders: [] });
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<UserManagementTab request={request} />));
    await settle();
    expect(container.querySelector("tbody")?.textContent).toContain("W123456");
    await act(async () => container.querySelector<HTMLButtonElement>('[title="Edit user"]')!.click());
    expect(Array.from(document.querySelectorAll<HTMLInputElement>('[role="dialog"] input'), input => input.value)).toContain("W123456");
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("refreshes the user list after a PATCH with no user in the response", async () => {
  let saved = false;
  const request = vi.fn<typeof fetch>(async (input, init) => {
    if (init?.method === "PATCH") {
      saved = true;
      return new Response(null, { status: 204 });
    }
    if (String(input).endsWith("/invitations")) return Response.json({ invitations: [] });
    return Response.json({
      ...USERS,
      users: [{ ...USERS.users[0], displayName: saved ? "Saved user" : "QA" }],
    });
  });
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<UserManagementTab request={request} />));
    await settle();
    await act(async () => container.querySelector<HTMLButtonElement>('[title="Edit user"]')!.click());
    const save = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent === "저장");
    expect(save).toBeDefined();
    await act(async () => save!.click());
    expect(container.querySelector("tbody")?.textContent).toContain("Saved user");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([true, false])("explains access when changing disabled from %s", async disabled => {
  const request = async () => Response.json({ users: [{ ...USERS.users[0], disabled }], folders: [] });
  const view = createDomView();
  vi.stubGlobal("PointerEvent", MouseEvent);
  try {
    await view.render(<UserManagementTab request={request} />);
    await settle();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[title="Edit user"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-labelledby="user-disabled-label"]')!.click());
    expect(document.body.textContent).toContain(disabled ? "현재 역할과 폴더" : "삭제되는 항목은 없습니다");
  } finally { vi.unstubAllGlobals(); await view.dispose(); }
});

it("offers Handover only after disabling is saved and focuses the new list", async () => {
  let disabled = false;
  const request: typeof fetch = async (url, init) => {
    if (init?.method === "PATCH") {
      disabled = JSON.parse(String(init.body)).disabled;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/admin/handovers") return Response.json({ handovers: [], items: [] });
    if (url === "/api/admin/agent-owners") return Response.json({ agents: [], users: [] });
    return Response.json({ users: [{ ...USERS.users[0], disabled }], folders: [] });
  };
  function Settings() {
    const [handover, open] = useState(false);
    return handover ? <AgentOwnersTab request={request} /> :
      <UserManagementTab request={request} onHandover={() => open(true)} />;
  }
  const view = createDomView();
  vi.stubGlobal("PointerEvent", MouseEvent);
  const button = (name: string) => [...document.querySelectorAll("button")].find(b => b.textContent === name);
  try {
    await view.render(<Settings />);
    await settle();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[title="Edit user"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-labelledby="user-disabled-label"]')!.click());
    expect(button("인계")).toBeUndefined();
    await act(async () => button("저장")!.click());
    expect(disabled).toBe(true);
    expect(button("인계")?.classList.contains("underline")).toBe(true);
    await act(async () => button("인계")!.click());
    expect(document.activeElement).toBe(view.container.firstElementChild);
    expect(document.activeElement?.textContent).toContain("인계 목록 만들기");
  } finally { vi.unstubAllGlobals(); await view.dispose(); }
});

it("refreshes Members and roles after switch saves without replacing drafts, and resets on return", async()=>{
  vi.stubGlobal("PointerEvent",MouseEvent);
  const view = createDomView();
  let enabled=false;
  const saved=vi.fn();
  const request:typeof fetch=async(path,init)=>{
    if(String(path).endsWith("/multi-user")){
      if(init?.method==="PUT") enabled=JSON.parse(String(init.body)).enabled;
      return Response.json({enabled,version:1,people:[]});
    }
    if(String(path).endsWith("/invitations")) return Response.json({membersAvailable:enabled});
    return Response.json({...USERS,roles:[{id:"m",systemKey:"members",name:enabled?"Readers":"Original",entries:[]}]});
  };
  const tab=<UserManagementTab isAdmin request={request} onMultiUserSaved={saved}/>;
  const click=async(selector:string)=>act(async()=>document.querySelector<HTMLElement>(selector)!.click());
  const box=()=>view.container.querySelector<HTMLElement>("form [role=checkbox]");
  try {
    await view.render(tab);
    const email=view.container.querySelector<HTMLInputElement>("input[type=email]")!;
    const role=view.container.querySelector<HTMLInputElement>("input[placeholder]:not([type=email])")!;
    await act(async()=>{
      for(const input of [email,role]){
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"draft@example.org");
        input.dispatchEvent(new Event("input",{bubbles:true}));
      }
    });
    for(const next of [true,false,true]){
      await click('[role=switch]');
      await click('[role=alertdialog] button:last-child');
      expect(saved).toHaveBeenLastCalledWith(next);
      expect(email.value).toBe("draft@example.org");
      expect(role.value).toBe("draft@example.org");
      expect(!!box()).toBe(next);
      await click('[aria-label="편집 또는 만들기"]');
      expect([...document.querySelectorAll("[role=option]")].map(option=>option.textContent)).toContain(next?"Readers":"Original");
      await click('[aria-label="편집 또는 만들기"]');
      if(next){
        expect(box()?.parentElement?.textContent).toContain("Readers");
        expect(box()?.getAttribute("aria-checked")).toBe("false");
        await click("form [role=checkbox]");
      }
    }
    await view.render(<div/>);
    await view.render(tab);
    expect(box()?.getAttribute("aria-checked")).toBe("false");
  } finally { await view.dispose(); vi.unstubAllGlobals(); }
});
