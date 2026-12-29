/** @vitest-environment happy-dom */
import { act } from "react";
import { afterAll, expect, it, vi } from "vitest";
import { MultiUserSection } from "./MultiUserSection";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
enableReactAct();
vi.stubGlobal("PointerEvent", MouseEvent);
afterAll(() => vi.unstubAllGlobals());

const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLElement>(selector)!.click());
};
const confirm = '[role="alertdialog"] button:last-child';
const people = [{id:"1", email:"user@example.org", displayName:"Sam", homeFolderId:null, mainPasId:null}];
it("confirms each versioned change and retries a failed home", async () => {
  const view = createDomView();
  const writes: unknown[] = [];
  let version = 5;
  const request: typeof fetch = async (_,init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (body) {writes.push(body); version++;}
    return Response.json({version, enabled:body?.enabled ?? false, people});
  };
  try {
    await view.render(<MultiUserSection request={request}/>);
    await click('[role="switch"]');
    expect(writes).toHaveLength(0);
    expect(document.body.textContent).toContain("비공개 홈");
    expect(document.body.textContent).toContain("언제든");
    await click(confirm);
    expect(view.container.textContent).toContain("Sam");
    await click("section button:not([role=switch])");
    await click('[role="switch"]');
    expect(document.body.textContent).toContain("삭제되지");
    await click(confirm);
    expect(writes).toEqual([{enabled:true,expectedVersion:5},{enabled:true,expectedVersion:6},{enabled:false,expectedVersion:7}]);
  } finally { await view.dispose(); }
});

it.each([["PERSON_REQUIRED","로그인"],["LEGACY_SERVICE_ACCESS_ENABLED","서비스 접근"]])("explains %s inside the dialog", async (code,message) => {
  const view = createDomView();
  const onSaved = vi.fn();
  try {
    await view.render(<MultiUserSection onSaved={onSaved} request={async (_,init) => init?.method === "PUT"
      ? Response.json({code},{status:code==="PERSON_REQUIRED"?403:409})
      : Response.json({enabled:false,version:4,people:[]})}/>);
    await click('[role="switch"]');
    await click(confirm);
    expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain(message);
    expect(onSaved).not.toHaveBeenCalled();
  } finally { await view.dispose(); }
});

it("reloads the switch and closes the dialog after a version conflict", async () => {
  const view = createDomView();
  const onSaved = vi.fn();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ enabled: false, version: 4, people: [] }))
    .mockResolvedValueOnce(Response.json({ code: "VERSION_CONFLICT" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ enabled: true, version: 5, people: [] }));
  try {
    await view.render(<MultiUserSection onSaved={onSaved} request={request} />);
    await click('[role="switch"]');
    await click(confirm);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(view.container.querySelector('section [role="alert"]')?.textContent).toContain("다른 사람");
    expect(view.container.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(true);
  } finally { await view.dispose(); }
});
