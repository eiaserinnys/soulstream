import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";
import { useOrchestratorStore } from "../../store/orchestrator-store";
import { CatalogSelectionField } from "../CatalogSelectionField";
import { busyButtonClassName } from "../config/busy-button";
import { readDefaultNode, serverMessage, writeDefaultNode, type DefaultNodePayload } from "./node-placement-api";
import { useRequestFocus } from "./useRequestFocus";

export function DefaultExecutionNodeSection({ request, readOnly = false }: { request: typeof fetch; readOnly?: boolean }) {
  const { t } = useTranslation();
  const fieldId = useId();
  const nodes = useOrchestratorStore(state => state.nodes);
  const [payload, setPayload] = useState<DefaultNodePayload | null>(null);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusAfter = useRequestFocus({ busy: loading || pending, field: fieldRef, reload: reloadRef, save: saveRef, form: formRef });

  async function load() {
    setLoading(true); setPayload(null); setLoadError(null); setError(null); setConflict(false); setSaved(false);
    try {
      const next = await readDefaultNode(request);
      setPayload(next); setSelected(next.value?.nodeId ?? "");
    } catch (caught) {
      setLoadError(serverMessage(caught, t("admin.nodePlacement.defaultNode.loadError")));
    } finally { setLoading(false); setLoadedOnce(true); }
  }
  useEffect(() => { void load(); }, [request]);

  const savedNodeId = payload?.value?.nodeId ?? "";
  const changed = Boolean(payload && selected && selected !== savedNodeId);
  const connected = [...nodes.values()].filter(node => node.status === "connected").map(node => node.nodeId).sort();
  const mark = t("admin.nodePlacement.defaultNode.disconnectedMark");
  const label = (nodeId: string) => connected.includes(nodeId) ? nodeId : `${nodeId} ${mark}`;
  const selectedLabel = !selected ? t("admin.nodePlacement.defaultNode.unset") : connected.includes(selected) ? selected
    : <span className="flex min-w-0 gap-1"><span className="truncate">{selected}</span><span className="shrink-0">{mark}</span></span>;
  const options = [...(savedNodeId && !connected.includes(savedNodeId) ? [savedNodeId] : []), ...connected]
    .map(nodeId => ({ value: nodeId, label: label(nodeId) }));
  if (selected && !options.some(option => option.value === selected)) options.unshift({ value: selected, label: label(selected) });

  async function save() {
    if (!payload || !changed || pending || conflict) return;
    setPending(true); setError(null); setSaved(false);
    let next: "field" | "reload" = "field";
    try {
      const result = await writeDefaultNode(request, { value: { nodeId: selected }, expectedVersion: payload.version });
      setPayload(result); setSelected(result.value?.nodeId ?? ""); setSaved(true);
    } catch (caught) {
      if (caught instanceof ServerHttpError && caught.status === 409) {
        setConflict(true);
        next = "reload";
      } else setError(serverMessage(caught, t("admin.nodePlacement.defaultNode.saveError")));
    } finally {
      setPending(false);
      focusAfter(next);
    }
  }

  function reload() {
    if (loading || pending) return;
    focusAfter("field");
    void load();
  }

  const title = t("admin.nodePlacement.defaultNode.title");
  return <section className="space-y-4" aria-label={title}>
    <div className="space-y-1">
      <h3 className="font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground">{t("admin.nodePlacement.defaultNode.description")}</p>
    </div>
    <form ref={formRef} className="space-y-4" aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); if (!readOnly) void save(); }}>
      {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
      {loadError ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{loadError}</p> : null}
      {payload && !payload.value ? <p className="text-sm">{t("admin.nodePlacement.defaultNode.unsetHelp")}</p> : null}
      {payload && readOnly ? <p className="text-sm">{savedNodeId}</p> : payload ? <CatalogSelectionField
        triggerId={fieldId}
        label={title}
        ariaLabel={title}
        value={selected}
        selectedLabel={selectedLabel}
        options={options}
        disabled={pending}
        triggerRef={fieldRef}
        onValueChange={next => { setSelected(next); setError(null); setSaved(false); }}
      /> : null}
      {conflict ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
      {error ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{error}</p> : null}
      {saved ? <p role="status">{t("jobs.common.saved")}</p> : null}
      {loadedOnce ? <div className="flex flex-wrap justify-end gap-2">
        <Button ref={reloadRef} type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={loading || pending || undefined} onClick={reload}>{t("jobs.common.reload")}</Button>
        {payload && !readOnly ? <Button ref={saveRef} type="submit" size="sm" className={busyButtonClassName} disabled={!pending && (!changed || conflict)} aria-disabled={pending || undefined}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button> : null}
      </div> : null}
    </form>
  </section>;
}
