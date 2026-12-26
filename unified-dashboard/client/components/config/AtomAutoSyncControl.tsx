import { Switch } from "@seosoyoung/soul-ui";
import { useTranslation } from "react-i18next";

export type AtomAutoSyncStatus = {
  enabled: boolean;
  available: boolean;
  behindSince: string | null;
  lastSyncAt: string | null;
  error: string | null;
  problems: { problem: string; email?: string; principal?: string; agent_id?: string; subject?: string }[];
};

export function AtomAutoSyncControl({
  status, busy, hasMappings, onChange,
}: {
  status?: AtomAutoSyncStatus | null;
  busy: boolean;
  hasMappings: boolean;
  onChange(enabled: boolean): void;
}) {
  const { t } = useTranslation();
  const label = t("settings.atom.autoSync.label");
  const behind = status?.behindSince;
  const inactive = !status?.available && !status?.enabled;
  return <div className="space-y-2">
    <label className="flex items-center justify-between gap-4 text-sm">
      <span>
        <span className="block">{label}</span>
        <span className="block text-muted-foreground">{t("settings.atom.autoSync.warning")}</span>
      </span>
      <Switch aria-label={label} checked={status?.enabled ?? false}
        disabled={inactive} aria-disabled={inactive || busy || undefined}
        onCheckedChange={enabled => { if (!busy) onChange(enabled); }} />
    </label>
    {!status?.available && <p>{t(hasMappings ? "settings.atom.autoSync.unavailable" : "settings.atom.error.no_mappings")}</p>}
    {status?.enabled && <p role="status">{behind
      ? t("settings.atom.autoSync.behind", { date: new Date(behind).toLocaleString() })
      : t("settings.atom.autoSync.current")}</p>}
    {status?.error && status.enabled && <p role="alert">
      {t([`settings.atom.error.${status.error}`, `settings.atom.sync.error.${status.error}`, "settings.atom.autoSync.failed"])}{" "}
      {t("settings.atom.autoSync.retry")}
    </p>}
    {!!status?.problems.length && <div>
      <p className="font-semibold">{t("settings.atom.autoSync.problems")}</p>
      <ul>{status.problems.map((problem, index) => <li key={index} className="break-words">
        {problem.email ?? problem.principal ?? problem.agent_id ?? problem.subject}{" "}
        {t([`settings.atom.sync.problem.${problem.problem}`, "settings.atom.autoSync.problem"])}
      </li>)}</ul>
    </div>}
  </div>;
}
