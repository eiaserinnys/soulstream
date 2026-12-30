import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import {
  AutomationApiError,
  automationErrorDetail,
  type FolderBindings,
  type FolderBindingsPatch,
} from "../../lib/automation-api";
import { ChoiceSelect } from "./automation-controls";

const UNSET = "__unset__";

type AgentOption = { id: string; name: string };

export function AutomationBindingsCard({
  folderId,
  bindings,
  request,
  onSave,
}: {
  folderId: string;
  bindings: FolderBindings;
  request?: typeof fetch;
  onSave(patch: FolderBindingsPatch): Promise<FolderBindings | null>;
}) {
  const { t } = useTranslation();
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [reloadAgents, setReloadAgents] = useState(0);
  const [selected, setSelected] = useState<string>(bindings.bindings.triage ?? UNSET);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    setSelected(bindings.bindings.triage ?? UNSET);
  }, [bindings]);

  useEffect(() => {
    let active = true;
    setAgentsLoading(true);
    setAgentsError(null);
    void (async () => {
      try {
        const response = await (request ?? fetch)("/api/agent-profiles", { credentials: "same-origin" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.json() as { profiles?: Array<{ agent_id?: unknown; name?: unknown }> };
        if (!active) return;
        const rows = Array.isArray(body.profiles) ? body.profiles : [];
        setAgents(rows
          .filter(profile => typeof profile.agent_id === "string" && profile.agent_id.length > 0)
          .map(profile => ({ id: profile.agent_id as string, name: typeof profile.name === "string" && profile.name ? profile.name : profile.agent_id as string })));
      } catch (error) {
        if (active) setAgentsError(automationErrorDetail(error));
      } finally {
        if (active) setAgentsLoading(false);
      }
    })();
    return () => { active = false; };
  }, [folderId, request, reloadAgents]);

  const save = async () => {
    setSaving(true);
    setNotice(null);
    try {
      await onSave({
        expectedVersion: bindings.version,
        bindings: { triage: selected === UNSET ? null : selected },
      });
      setNotice({ tone: "success", text: t("automation.bindings.saved") });
    } catch (error) {
      if (error instanceof AutomationApiError && error.status === 409) {
        setNotice({ tone: "error", text: t("automation.bindings.conflict") });
      } else {
        setNotice({ tone: "error", text: `${t("automation.errors.bindingsSave")} ${automationErrorDetail(error)}` });
      }
    } finally {
      setSaving(false);
    }
  };

  const options = [
    { value: UNSET, label: t("automation.bindings.unset") },
    ...agents.map(agent => ({ value: agent.id, label: agent.name })),
  ];

  return (
    <section className="automation-bindings" data-testid="automation-bindings">
      <div className="automation-bindings-head">
        <h4>{t("automation.bindings.title")}</h4>
        <p>{t("automation.bindings.description")}</p>
      </div>
      {agentsLoading ? (
        <p className="automation-status">{t("automation.bindings.loadingAgents")}</p>
      ) : agentsError ? (
        <div className="automation-error" role="alert" data-v3-selectable-content="true">
          <p>{t("automation.bindings.agentsLoadFailed")} {agentsError}</p>
          <Button type="button" size="xs" variant="outline" onClick={() => setReloadAgents(value => value + 1)}>
            {t("automation.common.retry")}
          </Button>
        </div>
      ) : (
        <div className="automation-bindings-form">
          <div className="automation-field">
            <span className="automation-label">{t("automation.bindings.triage")}</span>
            <ChoiceSelect label={t("automation.bindings.triage")} value={selected} options={options}
              onChange={value => { setSelected(value); setNotice(null); }} />
            <p className="automation-hint">{t("automation.bindings.triageHint")}</p>
          </div>
          <div className="automation-bindings-foot">
            <span className="automation-meta" data-testid="automation-bindings-version">
              {t("automation.bindings.version", { version: bindings.version })}
            </span>
            <Button type="button" size="sm" disabled={saving} onClick={() => { void save(); }}>
              {saving ? t("automation.bindings.saving") : t("automation.bindings.save")}
            </Button>
          </div>
        </div>
      )}
      {notice ? notice.tone === "success" ? (
        <p className="automation-notice" role="status">{notice.text}</p>
      ) : (
        <div className="automation-error" role="alert" data-v3-selectable-content="true">{notice.text}</div>
      ) : null}
    </section>
  );
}
