/** @vitest-environment happy-dom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { useSessionMenu } from "@seosoyoung/soul-ui";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { SessionMenuProvider } from "./SessionMenuProvider";

const state=vi.hoisted(()=>({admin:false,get:vi.fn(),levels:undefined as undefined | { f: "use" | "manage" }}));
vi.mock("../lib/persistent-sessions",()=>({createPersistentSessionsApi:()=>({get:state.get})}));
vi.mock("@seosoyoung/soul-ui",async importOriginal=>({
  ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
  useAuth:()=>({user:{isAdmin:state.admin}}),
  useSessionListProvider:()=>({sessions:[]}),
  useDashboardStore:(select:Function)=>select({catalog:{folders:[{id:"h",kind:"home"},{id:"f",kind:"normal"}],sessions:{},folderLevels:state.levels}}),
}));
vi.mock("./FolderMoveDialog",()=>({FolderMoveDialog:()=>null}));
function Triggers(){
  const open=useSessionMenu();
  return <>{["one","two","ordinary"].map(id=><button key={id} onClick={e=>open(id,e)}>{id}</button>)}</>;
}
it("restricts only home sessions, ignores stale reads and allows Admin delete",async()=>{
  enableReactAct();
  vi.stubGlobal("matchMedia",()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  const view=createDomView();
  const render=()=>view.render(<SessionMenuProvider sessions={["one","two","ordinary"].map(agentSessionId=>({agentSessionId,folderId:agentSessionId==="ordinary"?"f":"h"})) as any}
    onRename={vi.fn()} onMove={vi.fn()} onDelete={vi.fn()} onCreated={vi.fn()}><Triggers/></SessionMenuProvider>);
  const open=(index:number)=>act(async()=>view.container.querySelectorAll("button")[index]!.click());
  const actions=()=>document.body.textContent;
  try {
    await render();
    await open(2);
    expect(state.get).not.toHaveBeenCalled();
    expect(actions()).toContain("이름 변경");
    expect(actions()).toContain("다른 폴더로 이동");
    state.levels={f:"use"};
    await render();
    expect(actions()).not.toContain("다른 폴더로 이동");
    state.levels={f:"manage"};
    await render();
    expect(actions()).toContain("다른 폴더로 이동");
    let resolve!: (value:unknown)=>void;
    state.get.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
    await open(0);
    expect(actions()).not.toContain("이름 변경");
    state.get.mockResolvedValue({session:{pas_kind:"main"}});
    await open(1);
    await act(async()=>resolve({session:{pas_kind:"extra"}}));
    expect(actions()).toContain("세션 ID 복사");
    expect(actions()).toContain("이 세션을 이어서 시작하기");
    for(const key of ["이름 변경","다른 폴더로 이동","삭제"]) expect(actions()).not.toContain(key);
    state.admin=true;
    await render();
    expect(actions()).toContain("삭제");
    expect(actions()).not.toContain("다른 폴더로 이동");
    state.get.mockRejectedValueOnce(new Error("offline"));
    await open(0);
    expect(actions()).not.toContain("삭제");
    state.get.mockResolvedValue({session:{pas_kind:"extra"}});
    await open(1);
    expect(actions()).toContain("이름 변경");
    expect(actions()).toContain("다른 폴더로 이동");
  } finally {state.levels=undefined;await view.dispose();vi.unstubAllGlobals();}
});
