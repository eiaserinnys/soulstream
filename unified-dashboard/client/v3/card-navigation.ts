import { create } from "zustand";
export const useCardNavigation = create<{
  cardId: string | null; placement: "overlay"; focus: string | null; initialSessionId: string | null; openChat: boolean;
  open(id: string, placement?: "overlay", focus?: string | null, initialSessionId?: string | null, openChat?: boolean): void; close(): void;
}>((set)=>({cardId:null,placement:"overlay",focus:null,initialSessionId:null,openChat:false,
  open:(cardId,placement="overlay",focus=null,initialSessionId=null,openChat=false)=>set({cardId,placement,focus,initialSessionId,openChat}),
  close:()=>set({cardId:null,focus:null,initialSessionId:null,openChat:false})}));

export function shouldOpenMobileCardChat(source: "automatic" | "user" | undefined, openChat: boolean, initialSessionId: string | null, selectedSessionId: string): boolean {
  return source !== "automatic" || (openChat && initialSessionId === selectedSessionId);
}
