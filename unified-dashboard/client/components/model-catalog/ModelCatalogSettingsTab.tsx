import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";
import { busyButtonClassName } from "../config/busy-button";
import { JsonDocumentEditor } from "../config/JsonDocumentEditor";
import { draftOf, type Draft } from "../config/json-document-draft";
import { list, rowsOf, type CatalogDocument, type CatalogList, type DiscoveredModel, type ModelCatalogPayload } from "../../../../packages/wire-schema/src/model_catalog_document";
import { readDiscoveredModels, readModelCatalog, writeModelCatalog } from "./model-catalog-api";
import { clearKeptDraft, emptyCatalog, keepAddedRows, keepDraft, readAddedRows, readKeptDraft, withoutServerPriceFields } from "./model-catalog-draft";
import {
  errorRows, isNewRow, readDocument, splitIssues, withoutFieldErrors, writeDocument,
  type CatalogForm, type CatalogView, type FieldErrors,
} from "./model-catalog-document";
import { ModelCatalogAliasesSection } from "./ModelCatalogAliasesSection";
import { ModelCatalogDefaultsSection } from "./ModelCatalogDefaultsSection";
import { ModelCatalogDiscoveredSection } from "./ModelCatalogDiscoveredSection";
import { ModelCatalogPresetsSection } from "./ModelCatalogPresetsSection";
import { ModelCatalogPricesSection } from "./ModelCatalogPricesSection";

type SaveFailure = { syntax: string } | { fields: FieldErrors; lines: string[] } | { message: string };
type FocusTarget = "editor" | "reload" | "invalid" | { selector: string };

const noErrors: FieldErrors = new Map();
const firstView: CatalogView = { preset: 0, model: 0, alias: 0, query: "" };
const viewKey = { presets: "preset", models: "model", preset_aliases: "alias" } as const;
const sectionName = { presets: "presets", models: "prices", preset_aliases: "aliases" } as const;
const newRowField = { presets: "id", models: "model", preset_aliases: "id" } as const;

export function ModelCatalogSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<ModelCatalogPayload | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredModel[] | null>(null);
  const [discoveredFailed, setDiscoveredFailed] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const [view, setViewState] = useState(firstView);
  const [added, setAddedState] = useState(readAddedRows);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const lastDocument = useRef<CatalogDocument | null>(null);
  const issuesRef = useRef<HTMLUListElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const serverMessage = (error: unknown, fallback: string) =>
    error instanceof ServerHttpError ? error.failure.message ?? fallback : fallback;

  function loadDiscovered() {
    void readDiscoveredModels(request).then(models => { setDiscovered(models); setDiscoveredFailed(false); }, () => setDiscoveredFailed(true));
  }

  async function load() {
    setLoading(true); setPayload(null); setDraft(null); setLoadError(null); setFailure(null); setConflict(false); setSaved(false);
    setDiscovered(null); setDiscoveredFailed(false);
    loadDiscovered();
    lastDocument.current = null;
    try {
      const next = await readModelCatalog(request);
      const kept = readKeptDraft();
      setPayload(next); setDraft(kept ?? (next.value === null ? null : draftOf(next.value, next.version)));
      setAddedState(readAddedRows());
      setAdvancedOpen(open => open || Boolean(kept && !readDocument(kept.text)));
    } catch (error) {
      setLoadError(serverMessage(error, t("admin.modelCatalog.loadError")));
    } finally { setLoading(false); setLoadedOnce(true); }
  }
  useEffect(() => { void load(); }, [request]);

  useLayoutEffect(() => {
    if (!focusTarget || loading || pending) return;
    const form = formRef.current;
    const active = document.activeElement;
    const lost = !active || active.contains(form) || active === saveRef.current || active === reloadRef.current;
    if (typeof focusTarget === "object") {
      form?.querySelector<HTMLElement>(focusTarget.selector)?.focus();
    } else if (focusTarget === "invalid") {
      if (lost || form?.contains(active)) (form?.querySelector<HTMLElement>('fieldset [aria-invalid="true"]') ?? issuesRef.current ?? editorRef.current)?.focus();
    } else if (lost) {
      (focusTarget === "editor" && advancedOpen ? editorRef.current ?? reloadRef.current : reloadRef.current)?.focus();
    }
    setFocusTarget(null);
  }, [focusTarget, loading, pending]);

  const changed = Boolean(draft && draft.text !== draft.base);

  async function save() {
    if (!draft || !changed || pending || conflict) return;
    setFailure(null); setSaved(false);
    let value: unknown;
    try {
      value = JSON.parse(draft.text);
    } catch (error) {
      setFailure({ syntax: t("admin.modelCatalog.syntaxError", { detail: (error as Error).message }) });
      setAdvancedOpen(true);
      setFocusTarget("editor");
      return;
    }
    setPending(true);
    let next: FocusTarget = "editor";
    try {
      const result = await writeModelCatalog(request, { value: withoutServerPriceFields(value), expectedVersion: draft.version });
      clearKeptDraft(); setAddedState(readAddedRows());
      setPayload(result); setDraft(draftOf(result.value, result.version)); setSaved(true);
    } catch (error) {
      if (error instanceof ServerHttpError && error.status === 409) {
        setConflict(true);
        next = "reload";
      } else {
        const issues = error instanceof ServerHttpError && error.status === 422 ? error.failure.issues ?? [] : [];
        const split = splitIssues(issues, readDocument(draft.text) ?? {});
        if (split.fields.size || split.lines.length) {
          setFailure(split);
          const [preset] = errorRows(split.fields, "presets");
          const [model] = errorRows(split.fields, "models");
          const [alias] = errorRows(split.fields, "preset_aliases");
          setViewState(current => ({ preset: preset ?? current.preset, model: model ?? current.model, alias: alias ?? current.alias, query: "" }));
          next = "invalid";
        } else {
          setFailure({ message: serverMessage(error, t("admin.modelCatalog.saveError")) });
        }
      }
    } finally {
      setPending(false);
      setFocusTarget(next);
    }
  }

  function edit(text: string, remaining: (current: SaveFailure | null) => SaveFailure | null = () => null) {
    if (!draft) return;
    const next = { ...draft, text };
    keepDraft(next); setDraft(next); setFailure(remaining); setSaved(false);
  }

  function setAdded(name: CatalogList, delta: number) {
    const next = { ...added, [name]: added[name] + delta };
    keepAddedRows(next); setAddedState(next);
  }

  function rewrite(mutate: (document: CatalogDocument) => void, remaining?: (current: SaveFailure | null) => SaveFailure | null) {
    const next = draft && !pending ? readDocument(draft.text) : null;
    if (!draft || !next) return;
    mutate(next);
    edit(writeDocument(next, draft.text), remaining);
  }

  const change = (fieldKey: string, mutate: (document: CatalogDocument) => void) => rewrite(mutate, current =>
    current && "fields" in current ? { ...current, fields: withoutFieldErrors(current.fields, fieldKey) } : null);

  const setView = (patch: Partial<CatalogView>) => setViewState(current => ({ ...current, ...patch }));

  function addRow(name: CatalogList, row: Record<string, unknown>) {
    const current = draft && !pending ? readDocument(draft.text) : null;
    if (!current) return;
    const index = list(current[name]).length;
    rewrite(next => { next[name] = [...list(next[name]), row]; });
    setAdded(name, 1);
    setView({ [viewKey[name]]: index, query: "" });
    setFocusTarget({ selector: `[id="model-catalog-${name}.${index}.${newRowField[name]}"]` });
  }

  function removeRow(name: CatalogList, index: number) {
    const current = draft && !pending ? readDocument(draft.text) : null;
    if (!current) return;
    const length = rowsOf(current, name).length;
    rewrite(next => { next[name] = list(next[name]).filter((_, at) => at !== index); });
    if (isNewRow(index, length, added[name])) setAdded(name, -1);
    setView({ [viewKey[name]]: Math.max(0, Math.min(index, length - 2)), query: "" });
    const section = `[data-catalog-section="${sectionName[name]}"]`;
    setFocusTarget({ selector: length > 1 ? `${section} [data-selected] button` : `${section} button` });
  }

  function reload() {
    if (loading || pending) return;
    if (draft) clearKeptDraft();
    setViewState(firstView);
    setFocusTarget("editor");
    void load();
  }

  const parsed = draft ? readDocument(draft.text) : null;
  if (parsed) lastDocument.current = parsed;
  const form: CatalogForm = {
    document: parsed ?? lastDocument.current ?? (draft ? readDocument(draft.base) : null) ?? {},
    errors: failure && "fields" in failure ? failure.fields : noErrors,
    disabled: !parsed,
    added, view, setView, change, addRow, removeRow,
  };

  return <form ref={formRef} className="space-y-4 break-keep wrap-anywhere" data-testid="model-catalog-tab" aria-label={t("settings.tabs.model_catalog.label")} aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); void save(); }}>
    {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
    {loadError ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{loadError}</p> : null}
    {payload && !draft ? <p>{t("admin.modelCatalog.empty")}</p> : null}
    {failure && "lines" in failure && failure.lines.length ? <ul ref={issuesRef} tabIndex={-1} role="alert" data-v3-selectable-content="true" className="rounded-floor text-destructive-foreground break-words outline-none focus-visible:ring-2 focus-visible:ring-ring">{failure.lines.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
    {draft ? <>
      {parsed ? null : <p role="status">{t("admin.modelCatalog.formLocked")}</p>}
      <fieldset disabled={!parsed} className="min-w-0 space-y-6">
        <ModelCatalogPresetsSection form={form} />
        <ModelCatalogAliasesSection form={form} />
        <ModelCatalogDiscoveredSection form={form} models={discovered} failed={discoveredFailed} disabled={!parsed || pending || conflict} retry={loadDiscovered} />
        <ModelCatalogPricesSection form={form} />
        <ModelCatalogDefaultsSection form={form} />
      </fieldset>
      <details className="config-advanced [&:not([open])>div]:hidden" open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}>
        <summary>{t("admin.modelCatalog.editor")}<span>{t("settings.advanced")}</span></summary>
        <JsonDocumentEditor
          textareaRef={editorRef}
          label={t("admin.modelCatalog.editor")}
          value={draft.text}
          error={failure && "syntax" in failure ? failure.syntax : null}
          readOnly={pending}
          onChange={edit}
        />
      </details>
    </> : null}
    {conflict ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
    {failure && "message" in failure ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{failure.message}</p> : null}
    {saved ? <p role="status">{t("jobs.common.saved")}</p> : null}
    {loadedOnce ? <div className="flex flex-wrap justify-end gap-2">
      <Button ref={reloadRef} type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={loading || pending || undefined} onClick={reload}>{t("jobs.common.reload")}</Button>
      {payload && !draft ? <Button key="create" type="button" size="sm" onClick={() => { setDraft(draftOf(emptyCatalog(), payload.version)); setFocusTarget({ selector: '[data-catalog-section="presets"] button' }); }}>{t("admin.modelCatalog.create")}</Button> : null}
      {draft ? <Button key="save" ref={saveRef} type="submit" size="sm" className={busyButtonClassName} disabled={!pending && (!changed || conflict)} aria-disabled={pending || undefined}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button> : null}
    </div> : null}
  </form>;
}
