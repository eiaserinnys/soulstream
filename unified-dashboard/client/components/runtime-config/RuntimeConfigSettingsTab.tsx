import { useEffect, useRef, useState, type FocusEvent } from "react";
import { useTranslation } from "react-i18next";
import { readServerError, ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";
import { isRecord } from "../../../../packages/wire-schema/src/json_record";
import { SettingsListDetailFrame, SettingsListRow, SettingsListSection } from "../config/SettingsListDetail";
import { useRequestFocus } from "../node-placement/useRequestFocus";
import { RuntimeConfigDetail, type RuntimeConfigErrorNotice } from "./RuntimeConfigDetail";
import {
  baselineForFields,
  buildPayload,
  CENTRAL_AREAS,
  centralArea,
  changedFieldValue,
  changedSecretRemove,
  changedSecretValue,
  DEFAULT_NODE_RUNTIME_CONFIG,
  draftChanged,
  hasInternalWhitespace,
  NODE_ALL_FIELDS,
  overlayFieldChanges,
  type CentralRuntimeConfigResponse,
  type FieldDraft,
  type FieldDraftChanges,
  type NodeRuntimeConfigSaveResponse,
  type NodeRuntimeConfigsResponse,
  type RuntimeField,
  type RuntimeSelection,
} from "./runtimeConfigModel";

const EMPTY_DRAFT_CHANGES: FieldDraftChanges = { values: {}, secrets: {} };

function failureKey(caught: unknown, fallbackKey: string): string {
  if (caught instanceof ServerHttpError) {
    if (caught.failure.code === "RUNTIME_CONFIG_INVALID" || caught.status === 400 || caught.status === 422) {
      return "admin.runtimeConfig.invalidError";
    }
    if (caught.failure.code === "RUNTIME_CONFIG_UNAVAILABLE" || caught.status === 503) {
      return "admin.runtimeConfig.unavailableError";
    }
  }
  return fallbackKey;
}

function isConflictError(caught: unknown): boolean {
  return caught instanceof ServerHttpError && (caught.status === 409 || caught.failure.code === "RUNTIME_CONFIG_CONFLICT");
}

function omitDrafts(drafts: Record<string, FieldDraftChanges>, keys: string[]): Record<string, FieldDraftChanges> {
  const next = { ...drafts };
  for (const key of keys) delete next[key];
  return next;
}

export function RuntimeConfigSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [central, setCentral] = useState<CentralRuntimeConfigResponse | null>(null);
  const [nodesDoc, setNodesDoc] = useState<NodeRuntimeConfigsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selection, setSelection] = useState<RuntimeSelection>({ kind: "central", area: "atom" });
  const [drafts, setDrafts] = useState<Record<string, FieldDraftChanges>>({});
  const [newNodeId, setNewNodeId] = useState("");
  const [pending, setPending] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<RuntimeConfigErrorNotice | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState<false | true | "deleted">(false);
  const [deleteArmed, setDeleteArmed] = useState(false);

  const fieldRef = useRef<HTMLElement | null>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const lastField = useRef<HTMLElement | null>(null);
  const actionInFlight = useRef(false);

  function findField(): HTMLElement | null {
    const form = formRef.current;
    if (!form) return null;
    const remembered = lastField.current;
    if (remembered && remembered.isConnected && form.contains(remembered)) {
      const disabled = "disabled" in remembered && Boolean((remembered as HTMLInputElement).disabled);
      if (!disabled) return remembered;
    }
    return form.querySelector<HTMLElement>(
      'input:not([type="checkbox"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button[role="switch"]:not([disabled])',
    );
  }

  const focusAfter = useRequestFocus({
    busy: loading || pending !== null,
    field: fieldRef,
    reload: reloadRef,
    save: saveRef,
    form: formRef,
    getField: findField,
    preventScroll: true,
  });

  async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await request(path, { credentials: "same-origin", ...init });
    if (!response.ok) {
      throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
    }
    return await response.json() as T;
  }

  async function load() {
    setLoading(true);
    setLoadError(null);
    setError(null);
    setConflict(false);
    setSaved(false);
    setDeleteArmed(false);
    lastField.current = null;
    try {
      const [nextCentral, nextNodes] = await Promise.all([
        requestJson<CentralRuntimeConfigResponse>("/api/admin/settings/runtime-config"),
        requestJson<NodeRuntimeConfigsResponse>("/api/admin/settings/node-runtime-configs"),
      ]);
      setCentral(nextCentral);
      setNodesDoc(nextNodes);
      setDrafts({});
      setNewNodeId("");
      setSelection(previous => (
        previous.kind === "node" && !(previous.nodeId in nextNodes.nodes)
          ? { kind: "central", area: "atom" }
          : previous
      ));
    } catch (caught) {
      setLoadError(t(failureKey(caught, "admin.runtimeConfig.loadError")));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [request]);

  const targetKey = selection.kind === "central" ? `central:${selection.area}` : selection.kind === "node" ? `node:${selection.nodeId}` : "new-node";
  const areaDescriptor = selection.kind === "central" ? centralArea(selection.area) : null;
  const targetFields: readonly RuntimeField[] = areaDescriptor ? areaDescriptor.fields : NODE_ALL_FIELDS;

  let baseline: FieldDraft | null = null;
  if (central) {
    if (selection.kind === "central") {
      const group = central.config[selection.area];
      baseline = baselineForFields(isRecord(group) ? group : {}, areaDescriptor!.fields);
    } else if (selection.kind === "node") {
      const node = nodesDoc?.nodes[selection.nodeId];
      if (node) baseline = baselineForFields(node, NODE_ALL_FIELDS, central.config);
    } else {
      baseline = baselineForFields(DEFAULT_NODE_RUNTIME_CONFIG, NODE_ALL_FIELDS, central.config);
    }
  }
  const currentDraft = baseline ? overlayFieldChanges(baseline, drafts[targetKey]) : null;

  const trimmedNodeId = newNodeId.trim();
  const nodeIdInvalid = selection.kind === "new-node" && trimmedNodeId.length > 0 && hasInternalWhitespace(trimmedNodeId);
  const nodeIdTaken = selection.kind === "new-node" && trimmedNodeId.length > 0 && Boolean(nodesDoc?.nodes[trimmedNodeId]);
  const nodeIdReady = selection.kind === "new-node" && trimmedNodeId.length > 0 && !nodeIdInvalid && !nodeIdTaken;
  const changed = selection.kind === "new-node"
    ? nodeIdReady
    : Boolean(baseline && currentDraft && draftChanged(targetFields, baseline, currentDraft));
  const canSave = selection.kind === "new-node" ? nodeIdReady : changed;
  const nodeIdError = nodeIdInvalid
    ? t("admin.runtimeConfig.nodeIdInvalid")
    : nodeIdTaken ? t("admin.runtimeConfig.nodeIdTaken") : null;
  const nodeIds = nodesDoc ? Object.keys(nodesDoc.nodes).sort() : [];
  const selectedNodeExists = selection.kind === "node" && Boolean(nodesDoc?.nodes[selection.nodeId]);
  const selectionTitle = selection.kind === "central"
    ? t(centralArea(selection.area).labelKey)
    : selection.kind === "node"
      ? selection.nodeId
      : t("admin.runtimeConfig.newNode");

  function failureNotice(caught: unknown, fallbackKey: string): RuntimeConfigErrorNotice {
    const key = failureKey(caught, fallbackKey);
    const message = t(key);
    const detail = key === "admin.runtimeConfig.invalidError" && caught instanceof ServerHttpError
      ? caught.failure.issues?.map(issue => {
          if (!isRecord(issue) || typeof issue.field !== "string") return "";
          const label = (issuePath: string) => {
            const path = issuePath.replace(/(\.\d+)+$/, "");
            const [group, name] = path.split(".");
            const area = CENTRAL_AREAS.find(item => item.key === group);
            const field = area?.fields.find(item => item.key === name) ?? NODE_ALL_FIELDS.find(item => item.key === path);
            if (area && name === "enabled") return t(area.labelKey);
            return field ? t(field.labelKey) : "";
          };
          const field = label(issue.field);
          if (!field) return "";
          const related = typeof issue.relatedField === "string" ? label(issue.relatedField) : "";
          const code = issue.code === "required" && related ? "depends" : issue.code;
          const reason = typeof code === "string" && ["required", "depends", "different", "reserved", "absolute", "tooLong", "unsafe", "loopback"].includes(code) ? code : "format";
          return t(`admin.runtimeConfig.issues.${reason}`, { field, related });
        }).filter(Boolean).join(" ")
      : "";
    return detail ? { message, detail } : { message };
  }

  function mutateDraft(
    mutator: (changes: FieldDraftChanges, base: FieldDraft) => FieldDraftChanges,
  ) {
    if (!baseline) return;
    const key = targetKey;
    const base = baseline;
    setDrafts(previous => ({
      ...previous,
      [key]: mutator(previous[key] ?? EMPTY_DRAFT_CHANGES, base),
    }));
    setSaved(false);
    setError(null);
  }

  const onValueChange = (field: RuntimeField, value: string) => {
    mutateDraft((changes, base) => changedFieldValue(base, changes, field.key, value));
  };
  const onSecretChange = (field: RuntimeField, value: string) => {
    mutateDraft((changes, base) => changedSecretValue(base, changes, field.key, value));
  };
  const onSecretRemove = (field: RuntimeField, remove: boolean) => {
    if (field.override) {
      mutateDraft(changes => {
        const resets = new Set(changes.resets);
        if (remove) resets.add(field.key);
        else resets.delete(field.key);
        return { ...changes, resets: [...resets] };
      });
      return;
    }
    mutateDraft((changes, base) => changedSecretRemove(base, changes, field.key, remove));
  };

  function selectTarget(next: RuntimeSelection) {
    if (loading || pending !== null) return;
    lastField.current = null;
    setSelection(next);
    setSaved(false);
    setError(null);
    setDeleteArmed(false);
  }

  function reload() {
    if (loading || pending !== null || actionInFlight.current) return;
    lastField.current = null;
    focusAfter("field");
    void load();
  }

  function rememberFocus(event: FocusEvent<HTMLFormElement>) {
    const target = event.target;
    if (target instanceof HTMLElement && target.matches('input:not([type="checkbox"]), textarea, select, [role="switch"]')) {
      lastField.current = target;
    }
  }

  async function save() {
    if (!central || !nodesDoc || !baseline || !currentDraft || pending !== null || conflict || loading || actionInFlight.current || !canSave) return;
    actionInFlight.current = true;
    setPending("save");
    setError(null);
    setSaved(false);
    setDeleteArmed(false);
    let focus: "field" | "reload" = "field";
    try {
      if (selection.kind === "central") {
        const payload = buildPayload(targetFields, baseline, currentDraft);
        const next = await requestJson<CentralRuntimeConfigResponse>("/api/admin/settings/runtime-config", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedVersion: central.version, config: { [selection.area]: payload } }),
        });
        setCentral(next);
        setDrafts(previous => omitDrafts(previous, [targetKey]));
      } else {
        const nodeId = selection.kind === "node" ? selection.nodeId : trimmedNodeId;
        const payload = buildPayload(targetFields, baseline, currentDraft);
        const next = await requestJson<NodeRuntimeConfigSaveResponse>(`/api/admin/settings/node-runtime-configs/${encodeURIComponent(nodeId)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedVersion: nodesDoc.version, config: payload,
            unsetOverrides: currentDraft.resets.length ? currentDraft.resets.map(key => key.slice("overrides.".length)) : undefined }),
        });
        setNodesDoc(previous => ({ version: next.version, nodes: { ...(previous?.nodes ?? {}), [next.nodeId]: next.config } }));
        setDrafts(previous => omitDrafts(previous, [targetKey]));
        if (selection.kind === "new-node") {
          lastField.current = null;
          setNewNodeId("");
          setSelection({ kind: "node", nodeId: next.nodeId });
        }
      }
      setSaved(true);
    } catch (caught) {
      if (isConflictError(caught)) {
        setConflict(true);
        focus = "reload";
      } else {
        setError(failureNotice(caught, "admin.runtimeConfig.saveError"));
      }
    } finally {
      setPending(null);
      actionInFlight.current = false;
      focusAfter(focus);
    }
  }

  function startDelete() {
    if (pending !== null || loading || conflict || actionInFlight.current) return;
    setDeleteArmed(true);
    setError(null);
    setSaved(false);
  }

  async function deleteNode() {
    if (selection.kind !== "node" || !nodesDoc || pending !== null || loading || conflict || actionInFlight.current) return;
    const nodeId = selection.nodeId;
    actionInFlight.current = true;
    setPending("delete");
    setError(null);
    setSaved(false);
    setDeleteArmed(false);
    let focus: "field" | "reload" = "field";
    try {
      const next = await requestJson<{ version: number }>(`/api/admin/settings/node-runtime-configs/${encodeURIComponent(nodeId)}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: nodesDoc.version }),
      });
      const remaining = Object.keys(nodesDoc.nodes).filter(id => id !== nodeId).sort();
      setNodesDoc(previous => {
        const nodes = { ...(previous?.nodes ?? {}) };
        delete nodes[nodeId];
        return { version: next.version, nodes };
      });
      setDrafts(previous => omitDrafts(previous, [`node:${nodeId}`]));
      lastField.current = null;
      setSelection(remaining.length > 0 ? { kind: "node", nodeId: remaining[0]! } : { kind: "central", area: "atom" });
      setSaved("deleted");
    } catch (caught) {
      if (isConflictError(caught)) {
        setConflict(true);
        focus = "reload";
      } else {
        setError(failureNotice(caught, "admin.runtimeConfig.saveError"));
      }
    } finally {
      setPending(null);
      actionInFlight.current = false;
      focusAfter(focus);
    }
  }

  const aside = (
    <>
      <SettingsListSection title={t("admin.runtimeConfig.globalSection")} isEmpty={false}>
        {CENTRAL_AREAS.map(area => (
          <SettingsListRow
            key={area.key}
            title={t(area.labelKey)}
            meta=""
            selected={selection.kind === "central" && selection.area === area.key}
            onSelect={() => selectTarget({ kind: "central", area: area.key })}
          />
        ))}
      </SettingsListSection>
      {nodesDoc ? (
        <>
          <SettingsListSection
            title={t("admin.runtimeConfig.nodeSection")}
            isEmpty={nodeIds.length === 0}
            emptyText={t("admin.runtimeConfig.emptyNodes")}
          >
            {nodeIds.map(nodeId => (
              <SettingsListRow
                key={nodeId}
                title={nodeId}
                meta=""
                selected={selection.kind === "node" && selection.nodeId === nodeId}
                onSelect={() => selectTarget({ kind: "node", nodeId })}
              />
            ))}
          </SettingsListSection>
          <SettingsListSection isEmpty={false}>
            <SettingsListRow
              title={t("admin.runtimeConfig.addNode")}
              meta=""
              selected={selection.kind === "new-node"}
              onSelect={() => selectTarget({ kind: "new-node" })}
            />
          </SettingsListSection>
        </>
      ) : null}
    </>
  );

  return (
    <div className="space-y-4 break-keep wrap-anywhere" data-testid="runtime-config-tab" aria-busy={loading || pending !== null || undefined}>
      <SettingsListDetailFrame testId="runtime-config-frame" list={aside}>
        <RuntimeConfigDetail
          selection={selection}
          selectionTitle={selectionTitle}
          loading={loading}
          ready={Boolean(central && nodesDoc && baseline && currentDraft)}
          loadError={loadError}
          targetFields={targetFields}
          currentDraft={currentDraft}
          newNodeId={newNodeId}
          pending={pending}
          saved={saved}
          canSave={canSave}
          conflict={conflict}
          error={error}
          nodeIdError={nodeIdError}
          deleteArmed={deleteArmed}
          selectedNodeExists={selectedNodeExists}
          reloadRef={reloadRef}
          saveRef={saveRef}
          formRef={formRef}
          onReload={reload}
          onSave={() => void save()}
          onRememberFocus={rememberFocus}
          onNodeIdChange={value => {
            setNewNodeId(value);
            setSaved(false);
            setError(null);
          }}
          onValueChange={onValueChange}
          onSecretChange={onSecretChange}
          onSecretRemove={onSecretRemove}
          onDeleteStart={startDelete}
          onDeleteCancel={() => setDeleteArmed(false)}
          onDeleteConfirm={() => void deleteNode()}
        />
      </SettingsListDetailFrame>
    </div>
  );
}
