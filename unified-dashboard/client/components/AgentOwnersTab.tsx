import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button, Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle,
  FrameLoading, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue,
} from "@seosoyoung/soul-ui";
import { V3ErrorNotice } from "../v3/V3ErrorNotice";

type Agent = {
  id: string;
  kind: "profile" | "persistent_session";
  name: string;
  owner_display_name: string | null;
  owner_disabled_at: string | null;
  version: number | null;
};
type AgentOwners = {
  agents: Agent[];
  users: { id: string; display_name: string | null; email: string }[];
};

const path = "/api/admin/agent-owners";

export function AgentOwnersTab({ request = fetch }: { request?: typeof fetch }) {
  const { t, i18n } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<AgentOwners | "error" | null>(null);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [recipient, setRecipient] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"failed" | "changed" | null>(null);
  const select = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await request(path, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: AgentOwners = await response.json();
        if (!controller.signal.aborted) setResult(data);
      } catch {
        if (!controller.signal.aborted) setResult("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [request, attempt]);

  const recipients = result && result !== "error" ? result.users.map(user => ({
    value: user.id,
    label: user.display_name ? user.display_name + " (" + user.email + ")" : user.email,
  })) : [];

  function reload() {
    setResult(null);
    setAttempt(previous => previous + 1);
  }

  async function handOver() {
    if (agent === null || recipient === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await request(path + "/hand-over", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: agent.id,
          kind: agent.kind,
          owner_user_id: recipient,
          ...(agent.kind === "profile" ? { expected_version: agent.version } : {}),
        }),
      });
      if (response.status === 409 || response.status === 422) {
        setError("changed");
        return;
      }
      if (!response.ok) throw new Error();
      returnFocus.current = list.current;
      setAgent(null);
      setResult(previous => previous && previous !== "error" ? {
        ...previous,
        agents: previous.agents.filter(row => row.id !== agent.id || row.kind !== agent.kind),
      } : previous);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={list} tabIndex={-1} className="space-y-2">
      {result === null ? <FrameLoading /> : result === "error" ? (
        <>
          <V3ErrorNotice message={t("admin.agentOwners.loadFailed")} />
          <Button size="sm" onClick={reload}>{t("admin.contradictions.retry")}</Button>
        </>
      ) : result.agents.length === 0 ? <p>{t("admin.agentOwners.empty")}</p> : (
        <ul className="space-y-2">
          {result.agents.map(row => (
            <li key={row.kind + ":" + row.id} className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 break-words">
                <div>{row.name}</div>
                <div style={{ font: "var(--v3-type-meta) var(--v3-font-family)" }}>
                  {[
                    t("admin.agentOwners." + row.kind),
                    row.owner_display_name ?? t("admin.agentOwners.noOwner"),
                    row.owner_disabled_at && t("admin.agentOwners.disabledOn", {
                      date: new Date(row.owner_disabled_at).toLocaleString(i18n.language),
                    }),
                  ].filter(Boolean).join(" · ")}
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={event => {
                returnFocus.current = event.currentTarget;
                setRecipient(null);
                setError(null);
                setAgent(row);
              }}>{t("admin.agentOwners.handTo")}</Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={agent !== null} onOpenChange={open => { if (!open && !busy) setAgent(null); }}>
        <DialogPopup initialFocus={select} finalFocus={returnFocus}>
          <DialogHeader><DialogTitle className="break-words pr-6">{agent?.name}</DialogTitle></DialogHeader>
          <DialogPanel className="space-y-2">
            {recipients.length > 0 ? (
              <Select items={recipients} value={recipient} onValueChange={setRecipient} disabled={busy}>
                <SelectTrigger ref={select} aria-label={t("admin.agentOwners.chooseUser")}>
                  <SelectValue placeholder={t("admin.agentOwners.chooseUser")} />
                </SelectTrigger>
                <SelectPopup>
                  {recipients.map(user => (
                    <SelectItem key={user.value} value={user.value}>{user.label}</SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : <p>{t("admin.agentOwners.noEnabledUsers")}</p>}
            {error && <V3ErrorNotice message={t("admin.agentOwners." + error)} />}
          </DialogPanel>
          <DialogFooter>
            {error === "changed" ? (
              <Button size="sm" onClick={() => {
                returnFocus.current = list.current;
                setAgent(null);
                reload();
              }}>{t("admin.agentOwners.refresh")}</Button>
            ) : (
              <Button size="sm" onClick={handOver} aria-disabled={busy || undefined} disabled={recipient === null}>
                {t("admin.agentOwners.confirm")}
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
