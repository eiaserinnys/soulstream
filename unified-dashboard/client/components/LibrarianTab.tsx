import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading, Input, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@seosoyoung/soul-ui";
import { createPersistentSessionsApi, type PersistentSession } from "../lib/persistent-sessions";
import { V3ErrorNotice } from "../v3/V3ErrorNotice";

const resultFocus = "rounded-floor outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

function focusResult(node: HTMLDivElement | null) {
  if (!node) return;
  node.focus({ preventScroll: true });
  node.scrollIntoView?.({ block: "center" });
}

const url = "/api/settings/librarian";
type Settings = {
  session_id: string | null;
  interval_days: number;
  card_limit: number;
  weekly_misses: number;
  monthly_percent: number;
  version: number;
  last_run_at: string | null;
  last_result: string | null;
  next_run_at: string | null;
  reason: string | null;
};
type Draft = { assistant: string; days: string; cards: string; weekly: string; monthly: string };

export function LibrarianTab({ request = fetch }: { request?: typeof fetch }) {
  const { t, i18n } = useTranslation();
  const label = (key: string) => t("settings.tabs.librarian." + key);
  const reason = (code: string) => t("settings.tabs.librarian.reasons." + code, { defaultValue: label("unknownReason") });
  const [data, setData] = useState<Settings>();
  const [team, setTeam] = useState<PersistentSession[]>([]);
  const [draft, edit] = useState<Draft>();
  const seedDraft = useRef(true);
  const [revision, reload] = useState(0);
  const [failed, fail] = useState(false);
  const [saving, lock] = useState(false);
  const [message, notify] = useState("");
  const [refused, refuse] = useState("");

  useEffect(() => {
    let active = true;
    fail(false);
    void (async () => {
      try {
        const [response, { sessions }] = await Promise.all([request(url), createPersistentSessionsApi(request).list()]);
        if (!response.ok) throw new Error();
        const { settings }: { settings: Settings } = await response.json();
        if (!active) return;
        setTeam(sessions.filter(s => s.persistent && s.pas_kind === "team"));
        setData(settings);
        if (seedDraft.current) {
          edit({
            assistant: settings.session_id ?? "",
            days: String(settings.interval_days),
            cards: String(settings.card_limit),
            weekly: String(settings.weekly_misses),
            monthly: String(settings.monthly_percent),
          });
          seedDraft.current = false;
        }
      } catch {
        if (active) {
          setData(undefined);
          fail(true);
        }
      } finally {
        if (active) lock(false);
      }
    })();
    return () => { active = false; };
  }, [request, revision]);

  if (failed) return <div ref={focusResult} tabIndex={-1} className={resultFocus}>
    <V3ErrorNotice message={[message && label(message), label("loadFailed")].filter(Boolean).join(" ")}
      onRetry={() => reload(n => n + 1)} retryLabel={t("settings.atom.retry")} />
  </div>;
  if (!data || !draft) return <FrameLoading />;

  async function save(values: Draft, version: number) {
    lock(true);
    refuse("");
    notify("");
    try {
      const response = await request(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: values.assistant || null,
          interval_days: Number(values.days),
          card_limit: Number(values.cards),
          weekly_misses: Number(values.weekly),
          monthly_percent: Number(values.monthly),
          expectedVersion: version,
        }),
      });
      if (response.ok || response.status === 409) {
        // Keep the focused result mounted while fetching the new version.
        seedDraft.current = response.ok;
        notify(response.ok ? "saved" : "conflict");
        reload(n => n + 1);
        return;
      }
      if (response.status === 422) {
        const body = await response.json();
        if (body.reason) refuse(body.reason);
        else notify("invalid");
      } else notify([401, 403].includes(response.status) ? "denied" : "saveFailed");
    } catch {
      notify("saveFailed");
    }
    lock(false);
  }

  const options = [{ value: "", label: label("none") }, ...team.map(s => ({
    value: s.session_id, label: s.display_name || t("jobs.persistent.unnamed"),
  }))];
  if (!options.some(o => o.value === draft.assistant)) options.push({ value: draft.assistant, label: label("gone") });
  const date = (value: string) => new Date(value).toLocaleString(i18n.language);
  const change = (patch: Partial<Draft>) => {
    edit({ ...draft, ...patch });
    notify("");
    if ("assistant" in patch) refuse("");
  };
  const blocked = data.reason && !["busy", "not_configured"].includes(data.reason);
  const nextRun = data.next_run_at ? Date.parse(data.next_run_at) : NaN;
  const now = Date.now();
  const displayReason = data.reason === "busy" && nextRun > now ? null : data.reason;
  return <form className="space-y-4 [overflow-wrap:anywhere] [word-break:var(--locale-word-break,keep-all)]" onSubmit={event => {
    event.preventDefault();
    void save(draft, data.version);
  }}>
    <div className="space-y-2">
      <p>{data.last_run_at ? [label("last"), date(data.last_run_at), data.last_result && label(data.last_result)].join(" ") : label("never")}</p>
      {blocked && data.reason
        ? <V3ErrorNotice message={label("blocked") + " " + reason(data.reason)} />
        : <p>{displayReason ? reason(displayReason) : data.next_run_at && [label("next"), nextRun <= now ? label("soon") : date(data.next_run_at)].join(" ")}</p>}
    </div>
    <div className="flex flex-col gap-2">
      {!team.length && <p>{label("guide")}</p>}
      {(team.length > 0 || data.session_id) && <>
        <p>{label("label")}</p>
        <Select items={options} value={draft.assistant} disabled={saving} onValueChange={value => change({ assistant: value ?? "" })}>
          <SelectTrigger aria-label={label("label")}><SelectValue /></SelectTrigger>
          <SelectPopup>{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectPopup>
        </Select>
      </>}
      {refused && <div ref={focusResult} tabIndex={-1} className={resultFocus}>
        <V3ErrorNotice message={reason(refused) + " " + label("unsaved")} />
      </div>}
    </div>
    {(["days", "cards"] as const).map(field => <label className="flex flex-col gap-2" key={field}>
      <span>{label(field)}</span>
      <Input type="number" required min={1} max={field === "days" ? 365 : 500} step={1}
        disabled={saving} value={draft[field]} onChange={e => change({ [field]: e.target.value })} />
    </label>)}
    <p>{label("age")}</p>
    <fieldset className="space-y-4">
      <legend className="font-medium">{label("alerts")}</legend>
      <p>{label("alertHelp")}</p>
      {(["weekly", "monthly"] as const).map(field => <label className="flex flex-col gap-2" key={field}>
        <span>{label(field)}</span>
        <Input type="number" required min={1} max={100} step={1} disabled={saving}
          value={draft[field]} onChange={e => change({ [field]: e.target.value })} />
      </label>)}
    </fieldset>
    {message && <div ref={focusResult} tabIndex={-1} className={resultFocus}>
      {message === "saved" ? <p role="status">{label(message)}</p> : <V3ErrorNotice message={label(message)} />}
    </div>}
    <Button type="submit" disabled={saving}>{label(saving ? "saving" : "save")}</Button>
  </form>;
}
