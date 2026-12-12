import { createCardUnread, parseCardUnread, serializeCardUnread, type CardUnreadState } from "@seosoyoung/soul-ui/cards/card-unread";

type StorageAdapter = Pick<Storage, "getItem" | "setItem">;
export function cardUnreadKey(email: string): string { return `soulstream:card-status-seen:v1:${email.trim().toLowerCase()}`; }
export function readCardUnread(email: string, now: string, storage: StorageAdapter | undefined = browserStorage()): CardUnreadState {
  try { return parseCardUnread(storage?.getItem(cardUnreadKey(email)), now); } catch { return createCardUnread(now); }
}
export function writeCardUnread(email: string, state: CardUnreadState, storage: StorageAdapter | undefined = browserStorage()): void {
  try { storage?.setItem(cardUnreadKey(email), serializeCardUnread(state)); } catch { return; }
}
function browserStorage(): StorageAdapter | undefined { try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; } }
