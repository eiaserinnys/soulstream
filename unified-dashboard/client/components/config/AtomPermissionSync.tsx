import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
type Level = "none" | "read" | "write";
type Identity = { id?: string; email?: string; agent_id?: string };
type Access = { node_id: string; before: Level; after: Level };
type PermissionPreview = {
  fingerprint: string;
  changes: (Identity & Access & { direction: "loss" | "gain" })[];
  everyone: Access[];
  retained: (Identity & Access & { access: Level; reasons: string[] })[];
  accounts: (Identity & {
    created: boolean; takeover: boolean; is_active?: boolean; role_before?: string; role_after?: string;
  })[];
  shortfalls: (Identity & Access & { requested: Level })[];
  problems: {
    problem: string; email?: string; principal?: string; agent_id?: string; subject?: string; can_take_over?: boolean;
  }[];
};

type KeyReport = {
  agentId: string; profile: string; agents: string[];
  action: "stay" | "move" | "renew" | "return" | "blocked" | "idle" | "off";
  follow?: { kind: string; name: string | null; state: "ok" | "disabled" | "missing" };
  losesSandbox?: boolean; wholeTree: boolean; grants: { node_id: string; level: Level }[];
};

type SyncResponse = {
  state: "preview" | "changed" | "applied";
  version: number;
  preview: PermissionPreview;
  branches: { id: string; label: string; folder?: string }[];
  keys?: KeyReport[];
  at?: string;
};

const errors = new Set([
  "disconnected", "refused", "unavailable", "issuer_mismatch", "no_mappings",
  "sync_running", "apply_uncertain", "stale_version", "description_refused", "acknowledgment_required",
  "shared_entry_missing", "shared_entry_unsupported", "key_switch_failed",
]);

export function AtomPermissionSync({ request, lastSyncAt, allowTakeover = true, onApplied, children }: { request: typeof fetch; lastSyncAt?: string | null; allowTakeover?: boolean; onApplied?(): void; children?: ReactNode }) {
  const { t } = useTranslation();
  const tr = (key: string, values?: Record<string, string>) => t(`settings.atom.sync.${key}`, values);
  const [response, setResponse] = useState<SyncResponse>();
  const [takeOverSubjects, setTakeOverSubjects] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [appliedAt, setAppliedAt] = useState<string>();
  const preview = response?.preview;
  const branches = new Map(response?.branches.map(branch => [branch.id, branch]));
  const branchName = (id: string) => {
    const branch = branches.get(id);
    return branch?.folder ? `${branch.folder} · ${branch.label}` : branch?.label ?? id;
  };
  const keys = response?.keys ?? [];
  const agentNames = ({ profile, agents }: KeyReport) => agents.length ? `${profile} (${agents.join(", ")})` : profile;
  const principal = (entry: Identity) => {
    const key = keys.find(key => key.agentId === entry.agent_id);
    return key ? agentNames(key) : entry.email ?? entry.agent_id ?? entry.id;
  };
  const allLosses = preview?.changes.filter(change => change.direction === "loss") ?? [];
  const keyLosses = allLosses.filter(change => change.agent_id);
  const losses = allLosses.filter(change => !change.agent_id);
  const gains = preview?.changes.filter(change => change.direction === "gain") ?? [];
  // Atom doesn't know the shared key's access, so a move is listed with what the new key will have.
  const limited = keys.filter(key => key.action === "move" && !key.wholeTree);
  const sandboxLosses = keys.filter(key => key.losesSandbox);
  const keyChanges = keys.filter(key => ["renew", "return", "off"].includes(key.action) || (key.action === "move" && key.wholeTree));
  const keyProblems = keys.filter(key => key.action === "blocked" || (key.follow && key.follow.kind !== "nobody" && key.follow.state !== "ok"));
  const accounts = preview?.accounts.filter(account => !keys.some(key => key.agentId === account.agent_id && key.action !== "stay")) ?? [];
  const publicChanges = preview?.everyone.filter(({ before, after }) => before !== after) ?? [];
  const publicRetained = preview?.everyone.filter(({ before, after }) => before === after && after !== "none") ?? [];
  const requiresAcknowledgment = allLosses.length > 0 || limited.length > 0 || sandboxLosses.length > 0 ||
    (preview?.everyone.some(change => change.before !== "none" && change.after === "none") ?? false);
  const date = appliedAt && (!lastSyncAt || appliedAt > lastSyncAt) ? appliedAt : lastSyncAt;

  async function send(kind: "preview" | "apply", subjects: string[]) {
    if (busy) return;
    setBusy(true);
    setError("");
    setAcknowledged(false);
    try {
      const res = await request(`/api/admin/atom/sync/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          takeOverSubjects: subjects,
          ...(kind === "apply" && response && { version: response.version, fingerprint: response.preview.fingerprint, acknowledged }),
        }),
      });
      if (!res.ok) {
        const payload = await res.json();
        setError(errors.has(payload.code) ? payload.code : kind === "apply" ? "apply_uncertain" : "unavailable");
        setResponse(undefined);
        return;
      }
      const next: SyncResponse = await res.json();
      setTakeOverSubjects(subjects);
      setResponse(next);
      if (next.at) setAppliedAt(next.at);
    } catch {
      setResponse(undefined);
      setError(kind === "apply" ? "apply_uncertain" : "unavailable");
    } finally {
      setBusy(false);
      if (kind === "apply") onApplied?.();
    }
  }

  function changes(title: string, entries: typeof losses, moved: KeyReport[] = [], sandboxed: KeyReport[] = []) {
    if (!entries.length && !moved.length && !sandboxed.length) return null;
    return <div>
      <h4 className="font-semibold">{tr(title)}</h4>
      <ul>{moved.map(key => <li key={key.agentId} className="break-words">
        {agentNames(key)} · {tr("key.limited")} {key.grants.length ? tr("key.access", {
          branches: key.grants.map(grant => `${branchName(grant.node_id)} (${tr(`access.${grant.level}`)})`).join(", "),
        }) : tr("key.noAccess")}
      </li>)}
      {sandboxed.map(key => <li key={`sandbox-${key.agentId}`} className="break-words">
        {agentNames(key)} · {tr(`key.${key.action === "return" ? "sandboxReturn" : "sandbox"}`)}
      </li>)}
      {entries.map((entry, index) => <li key={index} className="break-words">
        {principal(entry)} · {branchName(entry.node_id)} · {tr(`access.${entry.before}`)} → {tr(`access.${entry.after}`)}
      </li>)}</ul>
    </div>;
  }

  return <section className="min-w-0 space-y-2" aria-label={tr("title")}>
    <h3 className="font-semibold">{tr("title")}</h3>
    {date && <p>{tr("last", { date: new Date(date).toLocaleString() })}</p>}
    <Button disabled={busy} onClick={() => void send("preview", [])}>{tr("start")}</Button>
    {children}
    {busy && <p role="status">{tr("working")}</p>}
    {error && <p role="alert">{tr(`error.${error}`)}</p>}
    {response && preview && <div className="space-y-2">
      {response.state === "changed" && <p role="status">{tr("changed")}</p>}
      {response.state === "applied" && <p role="status">{tr("applied")}</p>}
      {changes(response.state === "applied" ? "appliedKeyLosses" : "keyLosses", keyLosses, limited, sandboxLosses)}
      {changes(response.state === "applied" ? "appliedLosses" : "losses", losses)}
      {changes(response.state === "applied" ? "appliedGains" : "gains", gains)}
      {keyChanges.length > 0 && <div>
        <h4 className="font-semibold">{tr("keyChanges")}</h4>
        <ul>{keyChanges.map(key => <li key={key.agentId} className="break-words">{agentNames(key)} · {tr(`key.${key.action}`)}</li>)}</ul>
      </div>}
      {publicChanges.length > 0 && <div>
        <h4 className="font-semibold">{tr("everyone")}</h4>
        <ul>{publicChanges.map(change => <li key={change.node_id} className="break-words">
          {branchName(change.node_id)} · {tr(`access.${change.before}`)} → {tr(`access.${change.after}`)}
        </li>)}</ul>
      </div>}
      {(preview.retained.length > 0 || publicRetained.length > 0) && <div>
        <h4 className="font-semibold">{tr("retained")}</h4>
        <ul>{preview.retained.map((entry, index) => <li key={index} className="break-words">
          {principal(entry)} · {branchName(entry.node_id)} · {tr(`access.${entry.access}`)} · {entry.reasons.map(reason => tr(`reason.${reason}`)).join(", ")}
        </li>)}
        {publicRetained.map(entry => <li key={entry.node_id} className="break-words">
          {tr("publicAudience")} · {branchName(entry.node_id)} · {tr(`access.${entry.after}`)} · {tr("reason.public")}
        </li>)}</ul>
        <p>{tr("removeManual")}</p>
      </div>}
      {accounts.length > 0 && <div>
        <h4 className="font-semibold">{tr("accounts")}</h4>
        <ul>{accounts.map((account, index) => <li key={index} className="break-words">
          {principal(account)} · {account.created ? tr("create") :
            account.is_active === false ? tr("deactivate") : account.is_active ? tr("activate") :
            account.takeover ? tr("takeover") : tr("roleChange", { before: account.role_before ?? "", after: account.role_after ?? "" })}
        </li>)}</ul>
      </div>}
      {(keyProblems.length > 0 || preview.problems.length > 0 || preview.shortfalls.length > 0) && <div className="space-y-2">
        <h4 className="font-semibold">{tr("problems")}</h4>
        <ul className="space-y-2">{keyProblems.map(key => <li key={key.agentId} className="break-words">
          {agentNames(key)} · {tr(`key.${key.action === "blocked" ? "blocked" : key.follow!.state}`, { name: key.follow?.name ?? "" })}
        </li>)}
        {preview.problems.map((problem, index) => <li key={index} className="break-words">
          <p>{problem.agent_id ? principal(problem) : problem.email ?? problem.principal ?? problem.subject} {tr(`problem.${problem.problem}`)}</p>
          {allowTakeover && response.state !== "applied" && problem.can_take_over && problem.subject &&
            !takeOverSubjects.includes(problem.subject) &&
            <Button variant="outline" disabled={busy} onClick={() => void send("preview", [...takeOverSubjects, problem.subject!])}>
              {tr("offerTakeover")}
            </Button>}
        </li>)}
        {preview.shortfalls.map((entry, index) => <li key={`shortfall-${index}`} className="break-words">
          {principal(entry)} · {branchName(entry.node_id)} · {tr("shortfall", { access: tr(`access.${entry.requested}`) })}
        </li>)}</ul>
      </div>}
      {response.state === "applied" ? <p>{tr("restore")}</p> : <>
        {requiresAcknowledgment && <label className="flex items-center gap-2">
          <input type="checkbox" checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} />
          {tr("acknowledge")}
        </label>}
        <Button disabled={busy || (requiresAcknowledgment && !acknowledged)} onClick={() => void send("apply", takeOverSubjects)}>{tr("apply")}</Button>
      </>}
    </div>}
  </section>;
}
