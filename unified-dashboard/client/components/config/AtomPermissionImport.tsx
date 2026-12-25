import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";

type Selection = { userId: string; folderId: string };
type Folder = { id: string; name: string; cards: number; sessions: number };
type Change = Folder & { before: string; after: string };
type Preview = {
  state: "preview" | "changed" | "imported";
  version: number;
  fingerprint: string;
  empty: boolean;
  autoComplete: boolean;
  closures?: { userId: string; folderId: string; branch: string }[];
  people: { userId: string; email: string; offers: Folder[]; changes: Change[]; closed: (Folder & { reason: string })[] }[];
  retained: { grant: { id: string; node_id: string; level: string }; reason: string; branch?: string; principal?: string | null }[];
};

export function AtomPermissionImport({ request, version, done, branches }: {
  request: typeof fetch;
  version: number;
  done: (empty?: boolean) => Promise<void>;
  branches: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  const tr = (key: string, values?: Record<string, string | number>) => t(`settings.atom.import.${key}`, values);
  const [baseline, setBaseline] = useState<Preview>();
  const [preview, setPreview] = useState<Preview>();
  const [excluded, setExcluded] = useState<Selection[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function send(action: "preview" | "apply" | "skip", selection = excluded) {
    if (busy) return;
    setBusy(true);
    setError(false);
    setExcluded(selection);
    try {
      const response = await request(`/api/admin/atom/import/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: preview?.version ?? version,
          excluded: selection, fingerprint: preview?.fingerprint }),
      });
      if (!response.ok) throw new Error();
      let next = await response.json() as Preview | { state: "skipped" };
      const noPermissions = action === "preview" && !selection.length &&
        next.state === "preview" && next.autoComplete;
      if (noPermissions && next.state === "preview") {
        const completed = await request("/api/admin/atom/import/apply", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ version: next.version, fingerprint: next.fingerprint, excluded: [] }),
        });
        if (!completed.ok) throw new Error();
        next = await completed.json() as Preview;
      }
      if (next.state === "imported" || next.state === "skipped") {
        await done(noPermissions);
      } else {
        if (!selection.length) setBaseline(next);
        setPreview(next);
        setExcluded(selection);
      }
    } catch {
      setExcluded(excluded);
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-2" aria-label={tr("title")} aria-busy={busy}>
    <h3 className="font-semibold">{tr("title")}</h3>
    {error && <p role="alert">{tr("error")}</p>}
    {preview?.state === "changed" && <p role="status">{tr("changed")}</p>}
    {preview && <div className="space-y-2">
      {preview.empty && <p>{tr("empty")}</p>}
      {preview.people.map(person => {
        const prior = baseline?.people.find(row => row.userId === person.userId);
        const omitted = prior?.changes.filter(folder =>
          excluded.some(row => row.userId === person.userId && row.folderId === folder.id)) ?? [];
        const changes = new Map([...person.offers, ...omitted, ...person.changes].map(row => [row.id, row]));
        return <div key={person.userId} className="space-y-2">
          <h4 className="font-semibold break-all">{person.email}</h4>
          {preview.closures?.filter(closure => closure.userId === person.userId).map(closure =>
            <p key={closure.folderId}>{tr("closes", { branch: closure.branch })}</p>)}
          <ul className="space-y-2">
            {[...changes.values()].map(folder => {
              const omit = excluded.some(row => row.userId === person.userId && row.folderId === folder.id);
              return <li key={folder.id}>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={!omit} disabled={busy} onChange={() => {
                    const next = omit ? excluded.filter(row => row.userId !== person.userId || row.folderId !== folder.id)
                      : [...excluded, { userId: person.userId, folderId: folder.id }];
                    void send("preview", next);
                  }} />
                  <span className="min-w-0 break-words">{folder.name} · {tr(omit ? "excluded" : "before" in folder ? "access" : "handover", {
                    before: "before" in folder ? tr(`level.${folder.before}`) : "", after: "after" in folder ? tr(`level.${folder.after}`) : "",
                    cards: folder.cards, sessions: folder.sessions,
                  })}</span>
                </label>
              </li>;
            })}
            {person.closed.map(folder => <li key={folder.id}>{folder.name} · {tr(`reason.${folder.reason}`)}</li>)}
          </ul>
        </div>;
      })}
      {preview.retained.length > 0 && <details>
        <summary>{tr("retained")}</summary>
        <ul className="space-y-2">
          {preview.retained.map(({ grant, reason, branch, principal }) => <li key={grant.id} className="break-all">
            {principal && <>{principal} · </>}{branch ?? branches.get(grant.node_id) ?? grant.node_id} · {tr(`reason.${reason}`)}
          </li>)}
        </ul>
      </details>}
    </div>}
    <div className="flex flex-wrap gap-2">
      {preview ? <Button type="button" disabled={busy} onClick={() => void send("apply")}>
        {tr(preview.empty ? "finish" : "accept")}
      </Button> : <Button type="button" disabled={busy} onClick={() => void send("preview")}>{tr("offer")}</Button>}
      <Button type="button" variant="outline" disabled={busy} onClick={() => void send("skip")}>{tr("skip")}</Button>
    </div>
  </section>;
}
