import { backends, type Backend } from "./backend-rules";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  Button, Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle,
  FrameLoading,
} from "@seosoyoung/soul-ui";
import { V3ErrorNotice } from "../v3/V3ErrorNotice";

type ConflictEntry = {
  level?: string; resource_id?: string | null; backend_id?: Backend;
  account_label?: string | null; account_key?: string | null;
};
type Contradiction = {
  key: string;
  kind: "deny" | "same-role-deny" | "shadowed-none" | "no-effect" | "duplicate-assignment";
  person: { email: string };
  roleName: string;
  profileScope?: boolean;
  folderName?: string;
  winnerRoleName?: string;
  winnerFolderName?: string;
  entry?: ConflictEntry;
  winner?: ConflictEntry;
  groupNames?:string[];
  winnerGroupNames?:string[];
  action?:"use"|"manage";
  auditLinks?: string[];
};

export class ContradictionWarning extends Error {
  constructor(readonly contradictions: Contradiction[]) {
    super("Permission contradictions require confirmation");
  }
}

export function checkContradictionResponse(status: number, body: { contradictions?: Contradiction[] }) {
  if (status === 409 && Array.isArray(body?.contradictions)) {
    throw new ContradictionWarning(body.contradictions);
  }
}

function ContradictionList({ contradictions }: { contradictions: Contradiction[] }) {
  const { t } = useTranslation();
  const role = (name?: string, groups?: string[]) => groups?.length
    ? t("admin.backendRules.via", { role: name, groups: groups.join(", ") }) : name;
  const target = (e?: ConflictEntry) => {
    const backend = e?.backend_id && backends[e.backend_id];
    const account = e?.account_label || e?.account_key;
    // Codex and Antigravity labels are saved as "Antigravity · computer".
    return backend && account?.startsWith(backend + " · ") ? account : [backend, account].filter(Boolean).join(" · ");
  };
  const level = (value?: string) => value ? t("admin.users.levels." + value, { defaultValue: value }) : "";
  return (
    <ul className="space-y-2">
      {contradictions.map(conflict => (
        <li key={conflict.key} className="break-words">
          <div>{conflict.action ? t("admin.backendRules.conflict", {
            role: role(conflict.roleName, conflict.groupNames),
            winner: role(conflict.winnerRoleName, conflict.winnerGroupNames),
            action: t("admin.backendRules." + conflict.action),
            account: target(conflict.entry), target: target(conflict.winner),
          }) : t("admin.contradictions." + (conflict.kind === "shadowed-none" && conflict.entry?.resource_id === null
            ? "shadowed-none-root" : conflict.kind), {
            role: conflict.roleName,
            winner: conflict.winnerRoleName,
            folder: conflict.folderName ?? t(conflict.profileScope ? "admin.users.allAgentProfiles" : "admin.contradictions.root"),
            winnerFolder: conflict.winnerFolderName ?? t(conflict.profileScope ? "admin.users.allAgentProfiles" : "admin.contradictions.root"),
            level: level(conflict.entry?.level),
            winningLevel: level(conflict.winner?.level),
          })}</div>
          <div>{conflict.person.email}</div>
          {conflict.auditLinks?.map(url => (
            <div key={url}>
              <a className="underline" href={url} target="_blank" rel="noreferrer">
                {t("admin.contradictions.audit", { id: url.split("/").at(-1) })}
              </a>
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

export function ContradictionDialog({ warning, busy, onChange, onConfirm, returnFocus }: {
  warning: ContradictionWarning | null;
  busy: boolean;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onChange: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const changeButton = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={warning !== null} onOpenChange={open => { if (!open && !busy) onChange(); }}>
      <DialogPopup showCloseButton={false} initialFocus={changeButton} finalFocus={returnFocus}>
        <DialogHeader><DialogTitle>{t("settings.tabs.contradictions.label")}</DialogTitle></DialogHeader>
        <DialogPanel><ContradictionList contradictions={warning?.contradictions ?? []} /></DialogPanel>
        <DialogFooter>
          <Button ref={changeButton} variant="outline" size="sm" disabled={busy} onClick={onChange}>
            {t("admin.contradictions.change")}
          </Button>
          <Button size="sm" disabled={busy} onClick={onConfirm}>
            {t("admin.contradictions.confirm")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ContradictionsTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Contradiction[] | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await request("/api/admin/contradictions", { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) setResult(data.contradictions);
      } catch {
        if (!controller.signal.aborted) setResult("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [request, attempt]);
  if (result === null) return <FrameLoading />;
  if (result === "error") return (
    <div className="space-y-2">
      <V3ErrorNotice message={t("admin.contradictions.error")} />
      <Button size="sm" onClick={() => { setResult(null); setAttempt(previous => previous + 1); }}>
        {t("admin.contradictions.retry")}
      </Button>
    </div>
  );
  return result.length ? <ContradictionList contradictions={result} /> : <p>{t("admin.contradictions.empty")}</p>;
}
