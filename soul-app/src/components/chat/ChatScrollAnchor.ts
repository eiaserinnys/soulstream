import { createContext } from 'react';

export type HoldChatReadingPosition = () => (shift: number) => void;

export const ChatScrollAnchorContext = createContext<HoldChatReadingPosition | null>(null);
