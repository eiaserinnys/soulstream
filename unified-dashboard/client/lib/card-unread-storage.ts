import { createCardUnread, type CardUnreadState } from "@seosoyoung/soul-ui/cards/card-unread";

type StorageAdapter = Pick<Storage, "getItem" | "setItem">;
export function cardUnreadKey(email: string): string { return `soulstream:card-status-seen:v1:${email.trim().toLowerCase()}`; }
export function readCardUnread(email: string, now: string, storage: StorageAdapter | undefined = browserStorage()): CardUnreadState {
  try {
    const raw = storage?.getItem(cardUnreadKey(email));
    if (raw) {
      const value = JSON.parse(raw) as CardUnreadState;
      if (typeof value.baseline === "string" && Number.isFinite(Date.parse(value.baseline)) && value.seen && typeof value.seen === "object" && !Array.isArray(value.seen)) {
        return { baseline: value.baseline, seen: Object.fromEntries(Object.entries(value.seen).filter(([, at]) => typeof at === "string" && Date.parse(at) > Date.parse(value.baseline))) };
      }
    }
  } catch { return createCardUnread(now); }
  return createCardUnread(now);
}
export function writeCardUnread(email: string, state: CardUnreadState, storage: StorageAdapter | undefined = browserStorage()): void {
  try { storage?.setItem(cardUnreadKey(email), JSON.stringify(state)); } catch { return; }
}
function browserStorage(): StorageAdapter | undefined { try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; } }
