import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, Input } from "@seosoyoung/soul-ui";
import { displayPlaces, TeamError, type StartProblem, type Team, type teamApi } from "./agent-teams-api";
import { busyButtonClassName } from "./config/busy-button";

type Api = ReturnType<typeof teamApi>;
export function TeamStartDialog({ team, api, folders, opener, close, openCard }: {
  team: Team;
  api: Api;
  folders: { id: string; name: string }[];
  opener: RefObject<HTMLButtonElement | null>;
  close: () => void;
  openCard: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [folderId, select] = useState("");
  const [title, rename] = useState(team.name);
  const [request, write] = useState("");
  const [attempt, repeat] = useState(0);
  const [problems, show] = useState<StartProblem[] | null>(null);
  const [error, fail] = useState("");
  const [created, link] = useState<{ id: string; reason: string }>();
  const [sending, send] = useState(false);
  const payload = useRef<Parameters<Api["start"]>[1] | null>(null);
  const pending = useRef(false);
  const locked = !!payload.current;
  const places = displayPlaces(team.members);
  const checking = !!folderId && !problems && !error;
  const blocked = !folderId || !title.trim() || !request.trim() || sending ||
    !problems || problems.length > 0 || !!created || error === "conflict";

  useEffect(() => {
    if (!folderId || payload.current) return;
    let active = true;
    show(null);
    fail("");
    api.check(team.id, folderId).then(
      list => { if (active) show(list); },
      () => { if (active) fail("checkFailed"); },
    );
    return () => { active = false; };
  }, [api, team.id, folderId, attempt]);

  async function start() {
    if (blocked || pending.current) return;
    pending.current = true;
    send(true);
    fail("");
    try {
      payload.current ??= { folderId, title, request, idempotencyKey: crypto.randomUUID() };
      const result = await api.start(team.id, payload.current);
      if ("problems" in result) {
        payload.current = null;
        show(result.problems);
      } else if (result.reason !== undefined) {
        link({ id: result.card.id, reason: result.reason });
      } else {
        openCard(result.card.id);
      }
    } catch (e) {
      fail(e instanceof TeamError && e.status === 409 ? "conflict" : "failed");
    } finally {
      pending.current = false;
      send(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !pending.current) close(); }}>
    <DialogPopup className="approved-dialog" finalFocus={opener}>
      <DialogHeader className="pr-8"><DialogTitle>{t("admin.teamStart.start")} · {team.name}</DialogTitle></DialogHeader>
      <DialogPanel className="grid gap-3">
        <label className="grid min-w-0 gap-1">{t("admin.teamStart.folder")}
          <select className="w-full rounded-floor border bg-background p-2" value={folderId} disabled={locked} onChange={e => { show(null); select(e.target.value); }}>
            <option value="" disabled>{t("cards.selectFolder")}</option>
            {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1">{t("admin.teamStart.title")}<Input value={title} readOnly={locked} onChange={e => rename(e.target.value)} /></label>
        <label className="grid min-w-0 gap-1">{t("admin.teamStart.request")}<textarea className="w-full rounded-floor border bg-background p-2" value={request} readOnly={locked} onChange={e => write(e.target.value)} /></label>
        {checking && <p role="status">{t("admin.teamStart.checking")}</p>}
        {error && <p role="alert">{t("admin.teamStart." + error)}</p>}
        {!!problems?.length && <ul role="alert">{problems.map((problem, i) => {
          const index = places.findIndex(({ member }) => member.id === problem.placeId);
          const member = places[index]?.member;
          return <li key={i}>
            {member && <strong>{t("admin.teamStart.place", { number: index + 1 })} {member.agentName} · </strong>}
            {t("admin.teamStart." + problem.code, { model: problem.modelPreset })}
          </li>;
        })}</ul>}
        {created && <div role="alert">
          <p>{t("admin.teamStart.refused")}</p><p>{created.reason}</p>
          <a className="underline underline-offset-2" href={"/?card=" + encodeURIComponent(created.id)}>{t("admin.teamStart.open")}</a>
        </div>}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" aria-disabled={sending} className={busyButtonClassName} onClick={() => { if (!sending) close(); }}>{t("admin.teamStart.close")}</Button>
        <Button variant="outline" aria-disabled={!folderId || checking || locked} className={busyButtonClassName}
          onClick={() => { if (folderId && !checking && !locked) repeat(n => n + 1); }}>{t("admin.teamStart.again")}</Button>
        <Button aria-disabled={blocked} className={busyButtonClassName} onClick={start}>{t("admin.teamStart.start")}</Button>
      </DialogFooter>
    </DialogPopup>
  </Dialog>;
}
