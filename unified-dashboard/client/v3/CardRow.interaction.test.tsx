// @vitest-environment jsdom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {CardRow} from "./CardRow";
import {reviewCard} from "./components-review-fixtures";
import {useCardNavigation} from "./card-navigation";
vi.mock("@seosoyoung/soul-ui",async original=>({...await original<typeof import("@seosoyoung/soul-ui")>(),useAuth:()=>({user:{email:"test@example.com"}})}));
it("opens the assigned session from a card row when enabled",async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 localStorage.setItem("soulstream-pas-device:test@example.com",JSON.stringify({openCardAssigneeChat:true}));
 const host=document.createElement("div"),root=createRoot(host),original=useCardNavigation.getState().open,open=vi.fn();
 useCardNavigation.setState({open});
 try { await act(()=>root.render(<CardRow card={reviewCard}/>)); await act(()=>host.querySelector<HTMLButtonElement>(".v3-run-open")!.click()); expect(open).toHaveBeenCalledWith(reviewCard.id,"overlay",null,reviewCard.assigneeSessionId,true); }
 finally {await act(()=>root.unmount());useCardNavigation.setState({open:original});localStorage.clear();}
});
