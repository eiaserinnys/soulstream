import { useEffect, useState } from "react";
import { Button, useAtomPublicUrl } from "@seosoyoung/soul-ui";
import { Trans, useTranslation } from "react-i18next";

const fields = [
  ["user_id", null],
  ["agent_profile_id", null],
  ["agent_session_id", null],
  ["item_id", null],
  ["action", null],
  ["entry_type", ["change", "read", "search", "sign_in", "refused"]],
  ["result", ["allowed", "refused", "failed"]],
  ["channel", ["web", "app", "desktop", "mcp", "worker", "atom", "system", "haniel"]],
  ["from", null],
  ["to", null],
] as const;

type AuditPage = {
  entries: {
    id: string;
    occurred_at: string;
    entry_type: string;
    action: string;
    channel: string;
    result: string;
    user_id: string | null;
    subject_user_id: string | null;
    agent_profile_id: string | null;
    actor_label: string | null;
    reported_by: Record<string, string> | null;
    item_id: string | null;
    item_title: string | null;
    item_link: string | null;
    item_link_id: string | null;
    reason: string | null;
  }[];
  next_before: string | null;
};

const inputClass = "min-w-0 rounded-floor border border-border bg-transparent px-2 py-1 text-sm focus-visible:ring-2 focus-visible:ring-ring";

function AtomHistoryNotice() {
  const atomUrl = useAtomPublicUrl();
  if (!atomUrl) return null;

  return (
    <p className="text-sm text-muted-foreground" data-v3-selectable-content="true">
      <Trans
        i18nKey="settings.audit.atomHistory"
        components={{
          atomLink: <a href={atomUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" />,
        }}
      />
    </p>
  );
}

export function AuditEntriesTab({ own, request = fetch }: { own: boolean; request?: typeof fetch }) {
  const { t, i18n } = useTranslation();
  const [search, setSearch] = useState("");
  const [before, setBefore] = useState("");
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [error, setError] = useState(false);
  const [exportError, setExportError] = useState<"generic" | "limit" | null>(null);
  const [exporting, setExporting] = useState(false);
  const filters = new URLSearchParams(search);
  if (own) filters.set("own", "true");
  else filters.set("scope", "installation");
  const filterQuery = filters.toString();

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(filterQuery);
    if (before) params.set("before", before);
    setPage(null);
    setError(false);
    void request(`/api/audit/entries?${params}`, { signal: controller.signal, credentials: "same-origin" })
      .then(async response => {
        if (!response.ok) throw new Error("Audit request failed");
        const data: AuditPage = await response.json();
        if (!controller.signal.aborted) setPage(data);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [before, filterQuery, request, retry]);

  async function download() {
    setExportError(null);
    setExporting(true);
    try {
      const response = await request(`/api/audit/entries.csv?${filterQuery}`, { credentials: "same-origin" });
      if (response.status === 422) {
        const error = await response.json();
        if (error.code === "audit_export_limit") {
          setExportError("limit");
          return;
        }
      }
      if (!response.ok) throw new Error("Audit export failed");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "audit-entries.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setExportError("generic");
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="space-y-3">
      {!own && <AtomHistoryNotice />}
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        const params = new URLSearchParams();
        for (const [key, value] of new FormData(event.currentTarget)) {
          const text = String(value).trim();
          if (!text) continue;
          params.set(key, key === "from" || key === "to" ? new Date(text).toISOString() : text);
        }
        setBefore("");
        setSearch(params.toString());
        setRetry(value => value + 1);
      }}>
        {fields.filter(([key]) => !own || key !== "user_id").map(([key, options]) => (
          <label key={key} className="flex min-w-0 max-w-full flex-col gap-1 text-sm text-muted-foreground">
            {t(`settings.audit.${key}`)}
            {options ? (
              <select name={key} className={inputClass}>
                <option value="">{t("admin.log.all")}</option>
                {options.map(value => <option key={value} value={value}>{t(`settings.audit.values.${value}`, { defaultValue: value })}</option>)}
              </select>
            ) : <input name={key} type={key === "from" || key === "to" ? "datetime-local" : "text"} className={inputClass} />}
          </label>
        ))}
        <Button type="submit" variant="outline" size="sm">{t("settings.audit.search")}</Button>
        <Button type="button" variant="outline" size="sm" disabled={!page || exporting} onClick={() => void download()}>
          {t("settings.audit.export")}
        </Button>
      </form>
      {exportError && <p role="alert">{t(exportError === "limit" ? "settings.audit.exportLimit" : "settings.audit.exportError")}</p>}
      <div aria-busy={!page && !error} className="min-h-24 rounded-floor border border-border p-3">
        {error ? (
          <div role="alert" className="space-y-2">
            <p>{t("settings.audit.error")}</p>
            <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>{t("admin.log.refresh")}</Button>
          </div>
        ) : !page ? (
          <div role="status" className="animate-pulse text-muted-foreground">{t("admin.log.loading")}</div>
        ) : page.entries.length === 0 ? (
          <p className="text-muted-foreground">{t("settings.audit.empty")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {page.entries.map(entry => (
              <li key={entry.id} className="space-y-1 break-words py-2 text-sm" data-v3-selectable-content="true">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong>{entry.action}</strong>
                  <time dateTime={entry.occurred_at}>{new Date(entry.occurred_at).toLocaleString(i18n.resolvedLanguage)}</time>
                </div>
                <p>{[entry.actor_label ?? entry.user_id, entry.agent_profile_id, entry.channel, entry.entry_type, entry.result].filter(Boolean).join(" · ")}</p>
                {entry.subject_user_id && <p>{t("settings.audit.subject", { id: entry.subject_user_id })}</p>}
                {entry.reported_by && <p>{t("settings.audit.reported", { reporter: Object.values(entry.reported_by).join(" · ") })}</p>}
                {entry.item_id && (entry.item_link && entry.item_link_id ? (
                  <a className="underline underline-offset-2" href={`/?${new URLSearchParams({ [entry.item_link]: entry.item_link_id })}`}>
                    {entry.item_title ?? entry.item_id}
                  </a>
                ) : <p>{entry.item_title ?? entry.item_id}</p>)}
                {entry.reason && <p>{entry.reason}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex gap-2">
        {before && <Button variant="outline" size="sm" onClick={() => setBefore("")}>{t("settings.audit.newest")}</Button>}
        {page?.next_before && <Button variant="outline" size="sm" onClick={() => setBefore(page.next_before ?? "")}>{t("settings.audit.older")}</Button>}
      </div>
    </section>
  );
}
