import { createContext } from "react";

export type HoldChatRowPosition = (row: HTMLElement) => () => void;

export const ChatScrollAnchorContext = createContext<HoldChatRowPosition | null>(null);
