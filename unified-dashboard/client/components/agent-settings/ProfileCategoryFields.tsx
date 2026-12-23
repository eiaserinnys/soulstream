import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@seosoyoung/soul-ui";
import { CatalogSelectionField } from "../CatalogSelectionField";
import { checkContradictionResponse, ContradictionDialog, ContradictionWarning } from "../ContradictionsTab";
import { AgentFormRow } from "./AgentFormRow";

type CategoryCatalog = {
  categories: { id: string; name: string; parentId: string | null }[];
  agents: { agentId: string; categoryId: string | null }[];
};

export function ProfileCategoryFields({ agentId, request }: { agentId: string; request: typeof fetch }) {
  const { t } = useTranslation();
  const saveButton = useRef<HTMLButtonElement>(null);
  const [catalog, setCatalog] = useState<CategoryCatalog>();
  const [error, setError] = useState("");
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState<{ warning: ContradictionWarning; path: string; payload: object }>();
  const url = "/api/admin/agent-categories";
  const fallback = t("admin.users.saveChangesError");

  useEffect(() => {
    const abort = new AbortController();
    request(url, { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error(fallback);
      const data: CategoryCatalog | null = await response.json();
      if (!data || !Array.isArray(data.agents) || !Array.isArray(data.categories)) throw new Error(fallback);
      if (!abort.signal.aborted) setCatalog(data);
    }).catch(() => {
      if (!abort.signal.aborted) setError(fallback);
    });
    return () => abort.abort();
  }, [request, retry, fallback]);

  async function write(path: string, payload: object, confirmContradictions = false) {
    setBusy(true);
    setError("");
    try {
      const result = await request(path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, confirmContradictions }),
      });
      const data = await result.json();
      checkContradictionResponse(result.status, data);
      if (!result.ok) throw new Error(result.status === 409 ? data.detail : fallback);
      setPending(undefined);
      if (path === url && "action" in payload && payload.action === "delete") {
        setId("");
        setName("");
        setParent("");
      } else if (path === url) {
        setId(data.id);
      }
      setRetry(value => value + 1);
    } catch (failure) {
      if (failure instanceof ContradictionWarning) setPending({ warning: failure, path, payload });
      else {
        setPending(undefined);
        setError(failure instanceof Error ? failure.message : fallback);
      }
    } finally {
      setBusy(false);
    }
  }

  const label = t("admin.users.profileCategory");
  const categoryOptions = (catalog?.categories ?? []).map(category => ({ value: category.id, label: category.name }));
  const categoryId = catalog?.agents.find(agent => agent.agentId === agentId)?.categoryId ?? "";
  const uncategorized = { value: "", label: t("admin.users.noCategory") };
  const newCategory = { value: "", label: t("admin.users.newCategory") };
  const select = (field: string, value: string, options: typeof categoryOptions, change: (value: string) => void, hideLabel = false) =>
    <CatalogSelectionField label={field} ariaLabel={field} labelClassName={hideLabel ? "sr-only" : undefined} value={value} options={options}
      selectedLabel={options.find(option => option.value === value)?.label} onValueChange={change} disabled={busy} />;

  return (
    <AgentFormRow label={label}>
      {error && <p role="alert" className="text-destructive-foreground">{error}</p>}
      {!catalog && (error
        ? <Button size="sm" variant="outline" onClick={() => { setError(""); setRetry(value => value + 1); }}>{t("agents.retry")}</Button>
        : <p role="status">{t("agents.profile.loading")}</p>)}
      {catalog && <div className="grid gap-2">
        {select(label, categoryId, [uncategorized, ...categoryOptions], category =>
          void write("/api/admin/agent-profile-category", { agentId, categoryId: category || null }), true)}
        {select(t("admin.users.editCategory"), id, [newCategory, ...categoryOptions], value => {
          const category = catalog.categories.find(item => item.id === value);
          setId(value);
          setName(category?.name ?? "");
          setParent(category?.parentId ?? "");
          setError("");
        })}
        <Input aria-label={t("admin.users.categoryName")} placeholder={t("admin.users.categoryName")}
          value={name} onChange={event => setName(event.target.value)} disabled={busy} />
        {select(t("admin.users.parentCategory"), parent, [uncategorized, ...categoryOptions.filter(option => option.value !== id)], setParent)}
        <div className="flex flex-wrap gap-2">
          <Button ref={saveButton} size="sm" disabled={busy || !name.trim()}
            onClick={() => void write(url, { action: "save", id: id || undefined, name, parentId: parent || null })}>
            {t("admin.users.saveCategory")}
          </Button>
          {id && <Button size="sm" variant="outline" disabled={busy}
            onClick={() => void write(url, { action: "delete", id })}>{t("admin.users.deleteCategory")}</Button>}
        </div>
      </div>}
      <ContradictionDialog returnFocus={saveButton} warning={pending?.warning ?? null} busy={busy} onChange={() => setPending(undefined)}
        onConfirm={() => { if (pending) void write(pending.path, pending.payload, true); }} />
    </AgentFormRow>
  );
}
