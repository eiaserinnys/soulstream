/** @vitest-environment happy-dom */
import { act } from "react";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { persistentSessionDevicePreferenceKey } from "../lib/persistent-session-device-preferences";
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { HomePasDock } from "./HomePasDock";
import { ConstellationPasDock } from "../constellation/index/ConstellationPasDock";
import { usePersistentSessionListing } from "./use-persistent-session-listing";

const api=vi.hoisted(()=>({list:vi.fn(),bootstrap:vi.fn()}));
vi.mock("../lib/persistent-sessions",async (original)=>({ ...await original<typeof import("../lib/persistent-sessions")>(),createPersistentSessionsApi:()=>api}));
vi.mock("../constellation/index/use-pas-chat",()=>({usePasChat:()=>({chatProps:{}})}));
vi.mock("./PersistentSessionChatView",()=>({PersistentSessionChatView:({sessionId}:{sessionId:string})=><textarea data-chat={sessionId}/>}));
vi.mock("./PersistentSessionEntry",()=>({PersistentSessionChoiceRow:({session,onSelect}:any)=><button data-choice={session.session_id} onClick={onSelect}/>}));
const common={isAdmin:false,onCreate:vi.fn(),onOpenCodingAgents:vi.fn()};
function Constellation(){
  const {listing,selectedSessionId,selectSession}=usePersistentSessionListing(null);
  return <ConstellationPasDock {...common} listing={listing} resource={listing.sessions.find(s=>s.session_id===selectedSessionId)??null}
    chat={{chatProps:{}} as any} expanded={false} rightOpen={false} cardDetailOpen={false}
    onExpandedChange={vi.fn()} onPick={()=>selectSession("two")}/>;
}
it.each(["home","constellation"])("keeps the selected %s chat and draft through main assistant retry",async design=>{
  enableReactAct();
  const view=createDomView();
  const sessions=["one","two"].map(session_id=>({session_id,display_name:session_id}));
  api.list.mockReset().mockResolvedValueOnce({sessions,create_defaults:{main_pas_missing:true,bootstrap_enabled:true,main_unavailable_reason:"No model"}})
    .mockResolvedValue({sessions:[{session_id:"mine",pas_kind:"main"},...sessions],create_defaults:{main_pas_missing:false}});
  api.bootstrap.mockReset().mockResolvedValue({session_id:"mine"});
  const click=(selector:string)=>act(async()=>view.container.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await view.render(design==="home"?<HomePasDock {...common} email={null} isMobile={false} mode="default" onModeChange={vi.fn()} onRestore={vi.fn()} isNodeConnected={()=>true}/>:<Constellation/>);
    expect(view.container.querySelector('[data-chat="one"]')).toBeTruthy();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(view.container.textContent).not.toContain("No model");
    if(design==="home"){
      await click('[data-testid="home-pas-switch"]');
      await click('[data-choice="two"]');
    } else await click(".ci-dock-name");
    const input=view.container.querySelector<HTMLTextAreaElement>('[data-chat="two"]')!;
    input.value="my draft";
    expect(api.bootstrap).not.toHaveBeenCalled();
    await click('[role="alert"] + button');
    expect(api.bootstrap).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('[data-chat="two"]')).toBe(input);
    expect(input.value).toBe("my draft");
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  } finally {await view.dispose();}
});

it("switches to the late home default only when no session was chosen", async () => {
  const view = createDomView();
  const store = useDashboardStore.getState();
  const email = "late-home@example.com";
  const sessions = [
    { session_id: "other", pas_kind: "main", folder_id: "other-home" },
    { session_id: "mine", pas_kind: "main", folder_id: "my-home" },
  ];
  function Listing() {
    const { selectedSessionId, selectSession } = usePersistentSessionListing(email);
    return <button onClick={() => selectSession("other")}>{selectedSessionId}</button>;
  }
  api.list.mockResolvedValue({ sessions, create_defaults: {} });
  try {
    store.setCatalog({ folders: [], sessions: {} });
    await view.render(<Listing />);
    expect(view.container.textContent).toBe("other");
    await act(async () => store.setCatalog({ folders: [], sessions: {}, homeFolderId: "my-home" }));
    expect(view.container.textContent).toBe("mine");
    await act(async () => view.container.querySelector("button")!.click());
    await act(async () => store.setCatalog({ folders: [], sessions: {} }));
    await act(async () => store.setCatalog({ folders: [], sessions: {}, homeFolderId: "my-home" }));
    expect(view.container.textContent).toBe("other");
  } finally {
    await view.dispose();
    store.setCatalog({ folders: [], sessions: {} });
    localStorage.removeItem(persistentSessionDevicePreferenceKey(email));
  }
});
