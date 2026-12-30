import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Popover, PopoverPopup, PopoverTrigger, type CatalogState } from "@seosoyoung/soul-ui";
import { SlidersHorizontal, X } from "lucide-react";
import {
  DEFAULT_SEARCH_FILTERS,
  countActiveSearchFilters,
  type SearchEventCategory,
  type SearchFilters,
  type SearchPeriod,
  type SearchScope,
} from "@soulstream/search-contract";
import {
  CATEGORY_TOGGLES,
  periodLabelKey,
  statusLabelKey,
  toggleCategory,
} from "./search-desk-view";
import "./search-desk.css";

export function cloneDefaultFilters(): SearchFilters {
  return {
    ...DEFAULT_SEARCH_FILTERS,
    eventCategories: [...DEFAULT_SEARCH_FILTERS.eventCategories],
    statuses: [],
    backends: [],
  };
}

type FilterChoice = { value: string; label: string };

function uniqueValues(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => typeof value === "string" && value.length > 0))];
}

export function SearchDeskFilterControl({
  scope,
  filters,
  catalog,
  onChange,
  onReset,
  cardControls,
  cardFilterCount = 0,
}: {
  scope: SearchScope;
  filters: SearchFilters;
  catalog: CatalogState | null | undefined;
  onChange(update: Partial<SearchFilters>): void;
  onReset(): void;
  cardControls?: ReactNode;
  cardFilterCount?: number;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const firstField = useRef<HTMLSelectElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const count = cardFilterCount + (scope === "cards" ? Number(filters.folderId !== null) : countActiveSearchFilters(filters, scope));
  const folderChoices: FilterChoice[] = (catalog?.folders ?? []).map((folder) => ({ value: folder.id, label: folder.name }));
  const nodeChoices = uniqueValues((catalog?.sessionList ?? []).map((session) => session.nodeId))
    .map((value) => ({ value, label: value }));
  const statusChoices = uniqueValues((catalog?.sessionList ?? []).map((session) => session.status))
    .map((value) => ({ value, label: statusLabelKey(value) ? t(statusLabelKey(value)!) : value }));
  const backendChoices = uniqueValues((catalog?.sessionList ?? []).map((session) => session.backend))
    .map((value) => ({ value, label: value }));
  const periodChoices: FilterChoice[] = (["today", "7d", "30d"] as SearchPeriod[]).map((value) => ({
    value,
    label: t(periodLabelKey(value)!),
  }));

  const select = (label: string, value: string, choices: FilterChoice[], onChangeValue: (value: string) => void, fieldRef?: typeof firstField) => (
    <label className="search-desk-field">
      <span>{label}</span>
      <select ref={fieldRef} value={value} onChange={(event) => onChangeValue(event.target.value)}>
        <option value="">{t("admin.search.filterAll")}</option>
        {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select>
    </label>
  );

  const categoryChecked = (category: SearchEventCategory) => filters.eventCategories.includes(category);
  const toggleFilter = (key: "includeTurnSummaries" | "includeHighlight" | "includeStory", checked: boolean) =>
    onChange({ [key]: checked } as Partial<SearchFilters>);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        ref={trigger}
        render={<Button variant="outline" size="icon" aria-label={count > 0
          ? t("admin.search.filterActive", { count })
          : t("admin.search.filter")} />}
      >
        <SlidersHorizontal />
        {count > 0 ? <span className="search-desk-filter-count" aria-hidden="true">{count}</span> : null}
      </PopoverTrigger>
      <PopoverPopup className="v3-surface search-desk-popover" align="end" initialFocus={firstField} finalFocus={trigger}>
        <div className="search-desk-filter-panel">
          <div className="search-desk-filter-body">
            <h2>{t("admin.search.filterHeading")}</h2>
            {select(t("admin.search.filterFolder"), filters.folderId ?? "", folderChoices, (value) => onChange({ folderId: value || null }), firstField)}
            {scope === "cards" ? cardControls : <>
              {select(t("admin.search.filterNode"), filters.nodeId ?? "", nodeChoices, (value) => onChange({ nodeId: value || null }))}
              {select(t("admin.search.filterStatus"), filters.statuses[0] ?? "", statusChoices, (value) => onChange({ statuses: value ? [value] : [] }))}
              {select(t("admin.search.filterBackend"), filters.backends[0] ?? "", backendChoices, (value) => onChange({ backends: value ? [value] : [] }))}
              {select(t("admin.search.filterPeriod"), filters.period === "all" ? "" : filters.period, periodChoices, (value) => onChange({ period: (value || "all") as SearchPeriod }))}
              {scope !== "sessions" ? (
                <fieldset className="search-desk-filter-group">
                  <legend>{t("admin.search.filterCategories")}</legend>
                  {CATEGORY_TOGGLES.map(({ category, labelKey }) => (
                    <label key={category} className="search-desk-toggle">
                      <input
                        type="checkbox"
                        checked={categoryChecked(category)}
                        onChange={(event) => onChange({
                          eventCategories: toggleCategory(filters.eventCategories, category, event.target.checked),
                        })}
                      />
                      {t(labelKey)}
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {scope !== "sessions" ? (
                <fieldset className="search-desk-filter-group">
                  {([
                    ["includeTurnSummaries", "admin.search.turnSummary"],
                    ["includeHighlight", "admin.search.highlight"],
                    ["includeStory", "admin.search.story"],
                  ] as const).map(([key, labelKey]) => (
                    <label key={key} className="search-desk-toggle">
                      <input type="checkbox" checked={filters[key]} onChange={(event) => toggleFilter(key, event.target.checked)} />
                      {t(labelKey)}
                    </label>
                  ))}
                </fieldset>
              ) : null}
            </>}
          </div>
          <div className="search-desk-filter-actions">
            <Button variant="outline" onClick={onReset}>{t("admin.search.filterReset")}</Button>
            <Button onClick={() => setOpen(false)}>{t("admin.search.filterApply")}</Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

type ActiveFilter = { key: string; label: string; clear(): void };

export function SearchDeskActiveFilters({
  scope,
  filters,
  catalog,
  onChange,
  cardFilters = [],
}: {
  scope: SearchScope;
  filters: SearchFilters;
  catalog: CatalogState | null | undefined;
  onChange(update: Partial<SearchFilters>): void;
  cardFilters?: ActiveFilter[];
}) {
  const { t } = useTranslation();
  const active: ActiveFilter[] = [];
  if (filters.folderId !== null) {
    const folder = catalog?.folders.find((candidate) => candidate.id === filters.folderId);
    active.push({
      key: "folder",
      label: folder?.name ?? filters.folderId,
      clear: () => onChange({ folderId: null }),
    });
  }
  if (scope !== "cards") {
    if (filters.nodeId !== null) {
      active.push({ key: "node", label: filters.nodeId, clear: () => onChange({ nodeId: null }) });
    }
    for (const status of filters.statuses) {
      const labelKey = statusLabelKey(status);
      active.push({
        key: `status-${status}`,
        label: labelKey ? t(labelKey) : status,
        clear: () => onChange({ statuses: filters.statuses.filter((item) => item !== status) }),
      });
    }
    for (const backend of filters.backends) {
      active.push({
        key: `backend-${backend}`,
        label: backend,
        clear: () => onChange({ backends: filters.backends.filter((item) => item !== backend) }),
      });
    }
    const periodKey = filters.period === "all" ? null : periodLabelKey(filters.period);
    if (periodKey !== null) {
      active.push({ key: "period", label: t(periodKey), clear: () => onChange({ period: "all" }) });
    }
    if (scope !== "sessions") {
      for (const { category, labelKey } of CATEGORY_TOGGLES) {
        const included = filters.eventCategories.includes(category);
        const defaultIncluded = DEFAULT_SEARCH_FILTERS.eventCategories.includes(category);
        if (included === defaultIncluded) continue;
        active.push({
          key: `category-${category}`,
          label: included ? t(labelKey) : t("admin.search.filterExcluded", { label: t(labelKey) }),
          clear: () => onChange({
            eventCategories: included
              ? filters.eventCategories.filter((item) => item !== category)
              : [...filters.eventCategories, category],
          }),
        });
      }
      for (const [key, labelKey] of [
        ["includeTurnSummaries", "admin.search.turnSummary"],
        ["includeHighlight", "admin.search.highlight"],
        ["includeStory", "admin.search.story"],
      ] as const) {
        if (!filters[key]) continue;
        active.push({
          key,
          label: t(labelKey),
          clear: () => onChange({ [key]: false } as Partial<SearchFilters>),
        });
      }
    }
  }
  active.push(...cardFilters);
  if (active.length === 0) return null;
  return (
    <div className="search-desk-active-filters" data-search-active-filters="">
      {active.map((item) => (
        <button key={item.key} type="button" className="search-desk-chip" onClick={item.clear}>
          {item.label}
          <X aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
