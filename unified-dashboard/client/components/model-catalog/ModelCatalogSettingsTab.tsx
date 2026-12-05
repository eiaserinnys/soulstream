import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";
import { busyButtonClassName } from "../config/busy-button";
import { JsonDocumentEditor } from "../config/JsonDocumentEditor";
import { draftOf, issueLines, type Draft } from "../config/json-document-draft";
import { readModelCatalog, writeModelCatalog, type ModelCatalogPayload } from "./model-catalog-api";
import { clearKeptDraft, emptyCatalog, keepDraft, readKeptDraft, withoutServerPriceFields } from "./model-catalog-draft";

type SaveFailure = { syntax: string } | { issues: string[] } | { message: string };

export function ModelCatalogSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<ModelCatalogPayload | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [focusTarget, setFocusTarget] = useState<"editor" | "reload" | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const serverMessage = (error: unknown, fallback: string) =>
    error instanceof ServerHttpError ? error.failure.message ?? fallback : fallback;

  async function load() {
    setLoading(true); setPayload(null); setDraft(null); setLoadError(null); setFailure(null); setConflict(false); setSaved(false);
    try {
      const next = await readModelCatalog(request);
      setPayload(next); setDraft(readKeptDraft() ?? (next.value === null ? null : draftOf(next.value, next.version)));
    } catch (error) {
      setLoadError(serverMessage(error, t("admin.modelCatalog.loadError")));
    } finally { setLoading(false); setLoadedOnce(true); }
  }
  useEffect(() => { void load(); }, [request]);

  useLayoutEffect(() => {
    if (!focusTarget || loading || pending) return;
    const active = document.activeElement;
    // 누른 단추가 사라지거나 꺼지면 초점은 body나 대화상자 틀(폼의 조상)로 밀린다. 사용자가 다른 곳으로 옮긴 초점은 건드리지 않는다.
    if (!active || active === saveRef.current || active === reloadRef.current || active.contains(formRef.current)) {
      (focusTarget === "editor" ? editorRef.current ?? reloadRef.current : reloadRef.current)?.focus();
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
      setFocusTarget("editor");
      return;
    }
    setPending(true);
    let next: "editor" | "reload" = "editor";
    try {
      const result = await writeModelCatalog(request, { value: withoutServerPriceFields(value), expectedVersion: draft.version });
      clearKeptDraft();
      setPayload(result); setDraft(draftOf(result.value, result.version)); setSaved(true);
    } catch (error) {
      if (error instanceof ServerHttpError && error.status === 409) {
        setConflict(true);
        next = "reload";
      } else {
        const issues = error instanceof ServerHttpError && error.status === 422 ? issueLines(error.failure.issues ?? []) : [];
        setFailure(issues.length ? { issues } : { message: serverMessage(error, t("admin.modelCatalog.saveError")) });
      }
    } finally {
      setPending(false);
      setFocusTarget(next);
    }
  }

  function edit(text: string) {
    if (!draft) return;
    const next = { ...draft, text };
    keepDraft(next); setDraft(next); setFailure(null); setSaved(false);
  }

  function reload() {
    if (loading || pending) return;
    if (draft) clearKeptDraft();
    setFocusTarget("editor");
    void load();
  }

  return <form ref={formRef} className="space-y-4" data-testid="model-catalog-tab" aria-label={t("settings.tabs.model_catalog.label")} aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); void save(); }}>
    {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
    {loadError ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{loadError}</p> : null}
    {payload && payload.value !== null && payload.source === "file" ? <p className="text-muted-foreground">{t("admin.modelCatalog.fileSource")}</p> : null}
    {payload && !draft ? <p>{t("admin.modelCatalog.empty")}</p> : null}
    {draft ? <JsonDocumentEditor
      textareaRef={editorRef}
      label={t("admin.modelCatalog.editor")}
      value={draft.text}
      error={failure && "syntax" in failure ? failure.syntax : null}
      readOnly={pending}
      onChange={edit}
    /> : null}
    {conflict ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
    {failure && "issues" in failure ? <ul role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{failure.issues.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
    {failure && "message" in failure ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{failure.message}</p> : null}
    {saved ? <p role="status">{t("jobs.common.saved")}</p> : null}
    {loadedOnce ? <div className="flex flex-wrap justify-end gap-2">
      <Button ref={reloadRef} type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={loading || pending || undefined} onClick={reload}>{t("jobs.common.reload")}</Button>
      {payload && !draft ? <Button key="create" type="button" size="sm" onClick={() => { setDraft(draftOf(emptyCatalog(), payload.version)); setFocusTarget("editor"); }}>{t("admin.modelCatalog.create")}</Button> : null}
      {draft ? <Button key="save" ref={saveRef} type="submit" size="sm" className={busyButtonClassName} disabled={!pending && (!changed || conflict)} aria-disabled={pending || undefined}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button> : null}
    </div> : null}
  </form>;
}
