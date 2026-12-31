import { useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Checkbox, Input, Switch } from "@seosoyoung/soul-ui";
import {
  automationErrorDetail,
  createAutomationApi,
  type AutomationAction,
  type AutomationCatalog,
  type AutomationRule,
  type NodeResourceCondition,
  type NodeResourceTrigger,
  type SimulateResponse,
  type SimulationDecision,
  type SimulationResult,
} from "../../lib/automation-api";
import { ChoiceSelect } from "./automation-controls";
import { formatAction, predicateValueLabel, suppressReasonLabel } from "./automation-format";
import {
  catalogEventLabel,
  editorPlaneLabel,
  factLabel,
  predicateOperatorLabel,
} from "./automation-labels";

type ScenarioId = "current" | "three_failures" | "review_block" | "hop_limit" | "kill_switch_guard";

const SCENARIO_KEYS: Record<ScenarioId, string> = {
  current: "scenarioCurrent",
  three_failures: "scenarioThreeFailures",
  review_block: "scenarioReviewBlock",
  hop_limit: "scenarioHopLimit",
  kill_switch_guard: "scenarioKillSwitchGuard",
};

const DECISION_KEYS: Record<SimulationDecision, string> = {
  allow: "decisionAllow",
  deny: "decisionDeny",
  match: "decisionMatch",
  no_match: "decisionNoMatch",
  suppressed: "decisionSuppressed",
  tripped: "decisionTripped",
  disabled: "decisionDisabled",
};

function decisionLabel(t: (key: string, options?: Record<string, unknown>) => string, result: SimulationResult): string {
  if (result.decision === "suppressed") {
    if (result.safety.suppressReason === "kill_switch") return t("automation.simulation.decisionSuppressedKillSwitch");
    if (result.safety.suppressReason === "hop_limit") return t("automation.simulation.decisionSuppressedHopLimit");
  }
  const suffix = DECISION_KEYS[result.decision];
  if (!suffix) return String(result.decision);
  const key = `automation.simulation.${suffix}`;
  const label = t(key);
  return label === key ? String(result.decision) : label;
}

const NODE_RESOURCE_EVENTS: Record<NodeResourceCondition, string> = {
  threshold_exceeded: "node.resource_threshold_exceeded",
  recovered: "node.resource_recovered",
  low_load: "node.resource_low_load",
};

function nodeResourceSimulationDefaults(trigger: NodeResourceTrigger) {
  const metric = trigger.condition === "low_load"
    ? "low_load"
    : trigger.metric && trigger.metric !== "any" ? trigger.metric : "cpu";
  const triggerReason = trigger.condition === "threshold_exceeded" ? "usage_percent" : trigger.condition;
  return {
    eventType: NODE_RESOURCE_EVENTS[trigger.condition],
    facts: JSON.stringify({ "node.id": "node-1", "node.metric": metric, "node.triggerReason": triggerReason }),
  };
}

function scenarioDefaults(rule: AutomationRule, catalog: AutomationCatalog, scenario: ScenarioId) {
  const fallbackEvent = catalog.events[0]?.type ?? "card.status_entered";
  const trigger = rule.revision?.definition.trigger;
  const ruleEvent = trigger && "event" in trigger ? trigger.event : fallbackEvent;
  switch (scenario) {
    case "three_failures":
      return { eventType: "card.work_failed", facts: '{"card.linkedAs": null, "card.status": "open"}', hop: "0", killSwitchActive: false };
    case "review_block":
      return { eventType: "card.status_entered", facts: '{"card.status": "in_review"}', hop: "0", killSwitchActive: false };
    case "hop_limit":
      return { eventType: "card.work_failed", facts: '{"card.linkedAs": "ci_fix"}', hop: "6", killSwitchActive: false };
    case "kill_switch_guard":
      return { eventType: "card.work_failed", facts: '{"card.linkedAs": null}', hop: "0", killSwitchActive: true };
    default:
      if (trigger?.type === "node_resource") {
        return { ...nodeResourceSimulationDefaults(trigger), hop: "0", killSwitchActive: false };
      }
      return { eventType: ruleEvent, facts: "", hop: "0", killSwitchActive: false };
  }
}

function parseFacts(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function traceResultKey(result: string): string {
  if (result === "pass") return "traceResultPass";
  if (result === "fail") return "traceResultFail";
  return "traceResultUnknown";
}

function decisionKey(result: SimulationResult): string {
  if (result.predicateTrace.some(trace => trace.result === "unknown")) return "decisionUnknown";
  if (result.matched && result.decision !== "no_match") return "decisionPass";
  return "decisionFail";
}

function traceValue(t: (key: string, options?: Record<string, unknown>) => string, value: unknown): string {
  if (Array.isArray(value)) return value.map(item => predicateValueLabel(t, item)).join(", ");
  return predicateValueLabel(t, value);
}

export function AutomationSimulationPanel({
  rule,
  catalog,
  folderId,
  request,
}: {
  rule: AutomationRule;
  catalog: AutomationCatalog;
  folderId?: string;
  request?: typeof fetch;
}) {
  const { t } = useTranslation();
  const api = useMemo(() => createAutomationApi(request ?? fetch), [request]);
  const initial = scenarioDefaults(rule, catalog, "current");
  const [scenario, setScenario] = useState<ScenarioId>("current");
  const [ranScenario, setRanScenario] = useState<ScenarioId>("current");
  const [eventType, setEventType] = useState(initial.eventType);
  const [factsText, setFactsText] = useState(initial.facts);
  const [hop, setHop] = useState(initial.hop);
  const [killSwitchActive, setKillSwitchActive] = useState(initial.killSwitchActive);
  const [includeFolderRules, setIncludeFolderRules] = useState(false);
  const [factsError, setFactsError] = useState(false);
  const [phase, setPhase] = useState<"idle" | "loading" | "error" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<SimulateResponse | null>(null);
  const requestSeq = useRef(0);

  const eventOptions = catalog.events.map(item => ({ value: item.type, label: catalogEventLabel(t, item.type) }));
  if (!eventOptions.some(option => option.value === eventType)) {
    eventOptions.unshift({ value: eventType, label: catalogEventLabel(t, eventType) });
  }
  const scenarioOptions = (Object.keys(SCENARIO_KEYS) as ScenarioId[]).map(value => ({
    value,
    label: t(`automation.simulation.${SCENARIO_KEYS[value]}`),
  }));

  const clearResult = () => {
    requestSeq.current += 1;
    setPhase("idle");
    setError(null);
    setResponse(null);
  };

  const applyScenario = (next: ScenarioId) => {
    setScenario(next);
    setRanScenario(next);
    const defaults = scenarioDefaults(rule, catalog, next);
    setEventType(defaults.eventType);
    setFactsText(defaults.facts);
    setHop(defaults.hop);
    setKillSwitchActive(defaults.killSwitchActive);
    setFactsError(false);
    clearResult();
  };

  const run = async () => {
    const facts = parseFacts(factsText);
    if (!facts) {
      setFactsError(true);
      clearResult();
      return;
    }
    setFactsError(false);
    const hopValue = Math.max(0, Number.parseInt(hop, 10) || 0);
    const scenarioForRequest = scenario;
    const seq = ++requestSeq.current;
    const folderScopeId = folderId ?? (rule.scopeKind === "folder" ? rule.folderId ?? undefined : undefined);
    setPhase("loading");
    setError(null);
    try {
      const result = await api.simulate({
        ...(includeFolderRules
          ? { includeFolderRules: true, ...(folderScopeId ? { folderId: folderScopeId } : {}) }
          : { ruleId: rule.id, ...(folderId ? { folderId } : {}), includeFolderRules: false }),
        eventType,
        facts,
        hop: hopValue,
        killSwitchActive,
        scenarioId: scenarioForRequest,
      });
      if (seq !== requestSeq.current) return;
      setRanScenario(scenarioForRequest);
      setResponse(result);
      setPhase("done");
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      setError(automationErrorDetail(cause));
      setPhase("error");
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run();
  };

  return (
    <div className="automation-sim" data-testid="automation-simulation">
      <header className="automation-sim-head">
        <h4>{t("automation.simulation.title")}</h4>
        <p>{t("automation.simulation.description")}</p>
      </header>
      <form className="automation-sim-form" onSubmit={submit} noValidate>
        <div className="automation-sim-grid">
          <div className="automation-field">
            <span className="automation-label">{t("automation.simulation.scenarioLabel")}</span>
            <ChoiceSelect
              label={t("automation.simulation.scenarioLabel")}
              value={scenario}
              options={scenarioOptions}
              onChange={value => applyScenario(value as ScenarioId)}
            />
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.simulation.eventType")}</span>
            <ChoiceSelect
              label={t("automation.simulation.eventType")}
              value={eventType}
              options={eventOptions}
              onChange={value => { setEventType(value); clearResult(); }}
            />
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.simulation.hop")}</span>
            <Input aria-label={t("automation.simulation.hop")} type="number" min={0} value={hop}
              onChange={event => { setHop(event.target.value); clearResult(); }} />
          </div>
        </div>
        <div className="automation-field">
          <span className="automation-label">{t("automation.simulation.facts")}</span>
          <Input aria-label={t("automation.simulation.facts")} value={factsText}
            placeholder={t("automation.simulation.factsPlaceholder")}
            aria-invalid={factsError}
            onChange={event => { setFactsText(event.target.value); setFactsError(false); clearResult(); }} />
          {factsError ? (
            <p className="automation-field-error" role="alert" data-v3-selectable-content="true">
              {t("automation.simulation.factsInvalid")}
            </p>
          ) : null}
        </div>
        <div className="automation-sim-toggles">
          <div className="automation-switch-row">
            <span className="automation-label">{t("automation.simulation.killSwitchActive")}</span>
            <div className="automation-switch-control">
              <Switch aria-label={t("automation.simulation.killSwitchActive")}
                checked={killSwitchActive}
                onCheckedChange={checked => { setKillSwitchActive(checked); clearResult(); }} />
            </div>
          </div>
          <label className="automation-check">
            <Checkbox checked={includeFolderRules}
              onCheckedChange={checked => { setIncludeFolderRules(Boolean(checked)); clearResult(); }} />
            <span>{t("automation.simulation.includeFolderRules")}</span>
          </label>
        </div>
        <div className="automation-sim-controls">
          <Button type="submit" disabled={phase === "loading"}>
            {phase === "loading" ? t("automation.simulation.running") : t("automation.simulation.run")}
          </Button>
        </div>
      </form>
      {phase === "idle" ? (
        <p className="automation-empty" data-v3-selectable-content="true">{t("automation.simulation.empty")}</p>
      ) : null}
      {phase === "loading" ? (
        <div className="automation-panel-loading" data-testid="automation-sim-loading" role="status">
          <p>{t("automation.simulation.loading")}</p>
          {[0, 1].map(index => <div key={index} className="automation-skeleton-bar" />)}
        </div>
      ) : null}
      {phase === "error" ? (
        <div className="automation-error" data-testid="automation-sim-error" role="alert" data-v3-selectable-content="true">
          <p>{t("automation.simulation.runFailed")} {error}</p>
          <Button type="button" size="xs" variant="outline" onClick={() => { void run(); }}>
            {t("automation.common.retry")}
          </Button>
        </div>
      ) : null}
      {phase === "done" && response ? (
        response.results.length === 0 ? (
          <p className="automation-empty" data-v3-selectable-content="true">{t("automation.simulation.noResults")}</p>
        ) : (
          <div className="automation-sim-results" data-testid="automation-sim-results">
            {response.results.map((result, index) => (
              <article key={`${result.ruleId}-${index}`} className="automation-sim-result"
                data-testid="automation-sim-result" data-rule-id={result.ruleId} data-decision={result.decision}>
                <header className="automation-sim-result-head">
                  <strong>{result.ruleName || result.ruleId}</strong>
                  <span className="automation-sim-result-scenario" data-testid="automation-sim-result-scenario">
                    {t("automation.simulation.resultScenario", { scenario: t(`automation.simulation.${SCENARIO_KEYS[ranScenario]}`) })}
                  </span>
                </header>
                <div className="automation-sim-stages">
                  <section className="automation-sim-stage" data-testid="automation-sim-stage-facts">
                    <h5>{t("automation.simulation.stageFacts")}</h5>
                    <p className="automation-sim-meta">{t("automation.simulation.factsCount", { n: result.factsEvaluated })}</p>
                    {result.predicateTrace.length === 0 ? (
                      <p className="automation-sim-trace-empty">{t("automation.simulation.noTrace")}</p>
                    ) : (
                      <ul className="automation-sim-trace">
                        {result.predicateTrace.map((trace, traceIndex) => (
                          <li key={`${trace.fact}-${traceIndex}`} data-result={trace.result}>
                            <span className="automation-sim-trace-fact">{factLabel(t, trace.fact)}</span>
                            <span>{predicateOperatorLabel(t, trace.op)}</span>
                            <span data-v3-selectable-content="true">{t("automation.simulation.expected")}: {traceValue(t, trace.expected)}</span>
                            <span aria-hidden="true">→</span>
                            <span data-v3-selectable-content="true">{t("automation.simulation.actual")}: {traceValue(t, trace.actual)}</span>
                            <Badge variant={trace.result === "pass" ? "success" : trace.result === "fail" ? "warning" : "outline"}>
                              {t(`automation.simulation.${traceResultKey(trace.result)}`)}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  <section className="automation-sim-stage" data-testid="automation-sim-stage-decision">
                    <h5>{t("automation.simulation.stageDecision")}</h5>
                    <div className="automation-sim-stage-value">
                      <Badge variant={decisionKey(result) === "decisionPass" ? "success" : decisionKey(result) === "decisionFail" ? "warning" : "outline"}>
                        {t(`automation.simulation.${decisionKey(result)}`)}
                      </Badge>
                      <span>{decisionLabel(t, result)}</span>
                    </div>
                  </section>
                  <section className="automation-sim-stage" data-testid="automation-sim-stage-safety">
                    <h5>{t("automation.simulation.stageSafety")}</h5>
                    <div className="automation-sim-safety">
                      <span>{t("automation.simulation.planeLabel", { plane: editorPlaneLabel(t, result.safety.plane) })}</span>
                      <span>{result.safety.killSwitchActive ? t("automation.simulation.killSwitchOn") : t("automation.simulation.killSwitchOff")}</span>
                      {result.safety.guardProtected ? (
                        <span>{result.safety.killSwitchActive ? t("automation.simulation.guardProtectedActive") : t("automation.simulation.guardProtectedIdle")}</span>
                      ) : null}
                      <span>{t("automation.simulation.hopLabel", { hop: result.safety.hop, maxHop: result.safety.maxHop })}</span>
                      {!result.safety.withinHopLimit ? <span data-tone="warning">{t("automation.simulation.hopExceeded")}</span> : null}
                      {result.safety.suppressReason ? (
                        <span>{t("automation.simulation.suppressReason", { reason: suppressReasonLabel(t, result.safety.suppressReason) })}</span>
                      ) : null}
                    </div>
                  </section>
                  <section className="automation-sim-stage" data-testid="automation-sim-stage-action">
                    <h5>{t("automation.simulation.stageAction")}</h5>
                    {result.guidance ? <p data-v3-selectable-content="true">{t("automation.simulation.guidance", { text: result.guidance })}</p> : null}
                    <p className="automation-sim-action" data-v3-selectable-content="true" tabIndex={0}>
                      {formatAction(t, result.plannedAction as AutomationAction | null, false)}
                    </p>
                  </section>
                </div>
              </article>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
