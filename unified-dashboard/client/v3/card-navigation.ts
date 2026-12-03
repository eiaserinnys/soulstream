import { create } from "zustand";
export const useCardNavigation = create<{
  cardId: string | null; placement: "overlay"; focus: string | null; initialSessionId: string | null;
  revealInitialSessionOnMobile: boolean;
  open(id: string, placement?: "overlay", focus?: string | null, initialSessionId?: string | null, revealInitialSessionOnMobile?: boolean): void; close(): void;
}>((set)=>({cardId:null,placement:"overlay",focus:null,initialSessionId:null,revealInitialSessionOnMobile:false,
  open:(cardId,placement="overlay",focus=null,initialSessionId=null,revealInitialSessionOnMobile=false)=>set({cardId,placement,focus,initialSessionId,revealInitialSessionOnMobile}),
  close:()=>set({cardId:null,focus:null,initialSessionId:null,revealInitialSessionOnMobile:false})}));
