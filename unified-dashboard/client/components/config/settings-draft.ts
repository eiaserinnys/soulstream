import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";

export interface SettingsDraft {
  changeCount: number;
  summary: string;
  busy: boolean;
  saveBlocked: boolean;
  notice: SettingsDraftNotice | null;
  save(): Promise<boolean>;
  discard(): void;
}

export interface SettingsDraftNotice {
  tone: "status" | "error";
  text: string;
  action?: { label: string; run(): void };
}

export interface SettingsDraftChannel {
  publish(draft: SettingsDraft | null): void;
  leave(destination: string, proceed: () => void): void;
}

export const SettingsDraftContext = createContext<SettingsDraftChannel | null>(null);

export interface PendingLeave {
  destination: string;
  proceed(): void;
  origin: HTMLElement | null;
}

export function useSettingsDraftHost() {
  const latest = useRef<SettingsDraft | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [pending, setPending] = useState<PendingLeave | null>(null);
  const channel = useMemo<SettingsDraftChannel>(() => ({
    publish(next) {
      latest.current = next;
      setDraft(next);
      if (!next?.changeCount) setPending(null);
    },
    leave(destination, proceed) {
      if (!latest.current?.changeCount) proceed();
      else setPending({ destination, proceed, origin: document.activeElement instanceof HTMLElement ? document.activeElement : null });
    },
  }), []);
  const arrive = (target: PendingLeave | null) => {
    target?.proceed();
    requestAnimationFrame(() => target?.origin?.focus());
  };
  return {
    channel,
    draft,
    pending,
    stay() {
      pending?.origin?.focus();
      setPending(null);
    },
    discardAndLeave() {
      latest.current?.discard();
      arrive(pending);
      setPending(null);
    },
    async saveAndLeave() {
      const target = pending;
      const saved = await latest.current?.save();
      setPending(null);
      if (saved) arrive(target);
    },
    reset() {
      setPending(null);
    },
  };
}

export function usePublishSettingsDraft(draft: SettingsDraft | null) {
  const channel = useContext(SettingsDraftContext);
  const latest = useRef(draft);
  latest.current = draft;
  const { changeCount, summary, busy, saveBlocked, notice } = draft ?? {};
  useLayoutEffect(() => {
    const current = latest.current;
    channel?.publish(current && {
      ...current,
      save: () => latest.current!.save(),
      discard: () => latest.current!.discard(),
    });
  }, [channel, changeCount, summary, busy, saveBlocked, notice?.tone, notice?.text, notice?.action?.label]);
  useLayoutEffect(() => () => channel?.publish(null), [channel]);
}

export function useLeaveGuard(): SettingsDraftChannel["leave"] {
  const channel = useContext(SettingsDraftContext);
  return channel?.leave ?? ((_destination, proceed) => proceed());
}
