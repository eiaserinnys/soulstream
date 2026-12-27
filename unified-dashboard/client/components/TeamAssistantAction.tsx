import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog, DialogPopup, DialogHeader, DialogPanel, DialogTitle, DialogDescription,
  DialogFooter, Button, FrameLoading, Select, SelectTrigger, SelectValue, SelectPopup, SelectItem,
} from "@seosoyoung/soul-ui";
import type { PersistentSession, PersistentSessionsApi } from "../lib/persistent-sessions";

type User = { id: string; display_name: string | null; email: string };
const path = "/api/admin/agent-owners";

export function TeamAssistantAction({ session, request = fetch, disabled, get, onSaved }: {
  session: PersistentSession;
  request?: typeof fetch;
  disabled: boolean;
  get: PersistentSessionsApi["get"];
  onSaved(session: PersistentSession): void;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [users, setUsers] = useState<User[]>();
  const [person, setPerson] = useState<string | null>(null);
  const [error, setError] = useState("");
  const giving = session.pas_kind === "team";
  const label = t(giving ? "jobs.persistent.give" : "jobs.persistent.makeTeam");
  const failure = t("jobs.persistent.teamFailed");

  async function show() {
    setOpen(true);
    setPerson(null);
    setError("");
    if (!giving) return;
    setUsers(undefined);
    try {
      const response = await request(path);
      if (!response.ok) throw new Error();
      setUsers((await response.json()).users);
      requestAnimationFrame(() => picker.current?.focus());
    } catch {
      setError(failure);
    }
  }

  async function save() {
    if (!open || busy) return;
    setBusy(true);
    setError("");
    const id = session.session_id;
    try {
      const response = await request(path + (giving ? "/hand-over" : "/make-team"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(giving ? { kind: "persistent_session", id, owner_user_id: person } : { id }),
      });
      if (!response.ok) {
        setError(response.status === 409 ? t(giving ? "jobs.persistent.giveConflict" : "jobs.persistent.makeConflict")
          : giving && response.status === 422 ? t("jobs.persistent.giveDenied") : failure);
        return;
      }
      // A successful write has no body. Keep its known outcome even if the refresh fails.
      const updated = await get(id).then(result => result.session, () => ({
        ...session, pas_kind: giving ? "extra" as const : "team" as const,
      }));
      setOpen(false);
      onSaved(updated);
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const items = users?.map(user => ({
    value: user.id, label: user.display_name ? user.display_name + " (" + user.email + ")" : user.email,
  })) ?? [];
  return <>
    <Button ref={trigger} type="button" size="sm" variant="outline" disabled={disabled} onClick={show}>{label}</Button>
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
      <DialogPopup showCloseButton={false} finalFocus={trigger}>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="space-y-2">
          <DialogDescription data-v3-selectable-content="true">
            {giving ? t("jobs.persistent.giveWarning") : t(!session.agent_id ? "jobs.persistent.noRole" : "jobs.persistent.makeWarning")}
          </DialogDescription>
          {giving && (users ? <Select items={items} value={person} disabled={busy} onValueChange={value => { setPerson(value); setError(""); }}>
            <SelectTrigger ref={picker} aria-label={t("admin.agentOwners.chooseUser")}>
              <SelectValue placeholder={t("admin.agentOwners.chooseUser")} />
            </SelectTrigger>
            <SelectPopup>{items.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectPopup>
          </Select> : !error && <FrameLoading inline label={t("jobs.common.loading")} />)}
          {error && <p role="alert" data-v3-selectable-content="true" className="text-sm text-destructive">{error}</p>}
        </DialogPanel>
        <DialogFooter>
          <Button ref={cancel} variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t("jobs.common.cancel")}</Button>
          {giving && !users && error ? <Button onClick={() => { cancel.current?.focus(); void show(); }}>{t("jobs.common.retry")}</Button>
            : <Button disabled={open && giving && !person} aria-disabled={busy || undefined} onClick={save}>{label}</Button>}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  </>;
}
