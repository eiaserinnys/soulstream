import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";
import { busyButtonClassName } from "../config/busy-button";
import { JsonDocumentEditor } from "../config/JsonDocumentEditor";
import { draftOf, issueLines, type Draft } from "../config/json-document-draft";
import { readIsolation, serverMessage, writeIsolation, type IsolationPayload } from "./node-placement-api";
import { clearKeptIsolationDraft, emptyIsolationDocument, keepIsolationDraft, readKeptIsolationDraft } from "./session-isolation-draft";
import { useRequestFocus } from "./useRequestFocus";

type SaveFailure = { syntax: string } | { issues: string[] } | { message: string };

export function SessionIsolationSection({ request, readOnly = false }: { request: typeof fetch; readOnly?: boolean }) {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<IsolationPayload | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusAfter = useRequestFocus({ busy: loading || pending, field: editorRef, reload: reloadRef, save: saveRef, form: formRef });

  async function load() {
    setLoading(true); setPayload(null); setDraft(null); setLoadError(null); setFailure(null); setConflict(false); setSaved(false);
    try {
      const next = await readIsolation(request);
      setPayload(next); setDraft((readOnly ? null : readKeptIsolationDraft()) ?? (next.value === null ? null : draftOf(next.value, next.version)));
    } catch (error) {
      setLoadError(serverMessage(error, t("admin.nodePlacement.isolation.loadError")));
    } finally { setLoading(false); setLoadedOnce(true); }
  }
  useEffect(() => { void load(); }, [request, readOnly]);

  const unsaved = Boolean(payload && payload.value === null);
  const changed = Boolean(draft && (unsaved || draft.text !== draft.base));

  async function save() {
    if (!draft || !changed || pending || conflict) return;
    setFailure(null); setSaved(false);
    let value: unknown;
    try {
      value = JSON.parse(draft.text);
    } catch (error) {
      setFailure({ syntax: t("admin.nodePlacement.isolation.syntaxError", { detail: (error as Error).message }) });
      focusAfter("field");
      return;
    }
    setPending(true);
    let next: "field" | "reload" = "field";
    try {
      const result = await writeIsolation(request, { value, expectedVersion: draft.version });
      clearKeptIsolationDraft();
      setPayload(result); setDraft(draftOf(result.value, result.version)); setSaved(true);
    } catch (error) {
      if (error instanceof ServerHttpError && error.status === 409) {
        setConflict(true);
        next = "reload";
      } else {
        const issues = error instanceof ServerHttpError && error.status === 422 ? issueLines(error.failure.issues ?? []) : [];
        setFailure(issues.length ? { issues } : { message: serverMessage(error, t("admin.nodePlacement.isolation.saveError")) });
      }
    } finally {
      setPending(false);
      focusAfter(next);
    }
  }

  function edit(text: string) {
    if (readOnly || !draft) return;
    const next = { ...draft, text };
    keepIsolationDraft(next); setDraft(next); setFailure(null); setSaved(false);
  }

  function reload() {
    if (loading || pending) return;
    if (!readOnly && draft) clearKeptIsolationDraft();
    focusAfter("field");
    void load();
  }

  const title = t("admin.nodePlacement.isolation.title");
  return <section className="space-y-4" aria-label={title}>
    <div className="space-y-1">
      <h3 className="font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground">{t("admin.nodePlacement.isolation.description")}</p>
    </div>
    <form ref={formRef} className="space-y-4" aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); if (!readOnly) void save(); }}>
      {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
      {loadError ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{loadError}</p> : null}
      {payload && !draft ? <p className="text-sm">{t("admin.nodePlacement.isolation.empty")}</p> : null}
      {draft ? <JsonDocumentEditor
        textareaRef={editorRef}
        label={t("admin.nodePlacement.isolation.editor")}
        value={draft.text}
        error={failure && "syntax" in failure ? failure.syntax : null}
        readOnly={readOnly || pending}
        onChange={edit}
      /> : null}
      {conflict ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
      {failure && "issues" in failure ? <ul role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{failure.issues.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
      {failure && "message" in failure ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{failure.message}</p> : null}
      {saved ? <p role="status">{t("jobs.common.saved")}</p> : null}
      {loadedOnce ? <div className="flex flex-wrap justify-end gap-2">
        <Button ref={reloadRef} type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={loading || pending || undefined} onClick={reload}>{t("jobs.common.reload")}</Button>
        {!readOnly && payload && !draft ? <Button key="create" type="button" size="sm" onClick={() => { setDraft(draftOf(emptyIsolationDocument(), payload.version)); focusAfter("field"); }}>{t("admin.nodePlacement.isolation.create")}</Button> : null}
        {!readOnly && draft ? <Button key="save" ref={saveRef} type="submit" size="sm" className={busyButtonClassName} disabled={!pending && (!changed || conflict)} aria-disabled={pending || undefined}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button> : null}
      </div> : null}
    </form>
  </section>;
}
