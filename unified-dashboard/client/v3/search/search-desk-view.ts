import type { SessionSummary } from "@seosoyoung/soul-ui";
import type {
  SearchEventCategory,
  SearchScope,
  SessionSearchMatch,
  SessionSearchRow,
} from "@soulstream/search-contract";

export function visibleMatches(
  row: SessionSearchRow,
  scope: SearchScope,
): readonly SessionSearchMatch[] {
  return scope === "sessions" ? [] : row.matches;
}

export function rowTitle(
  row: SessionSearchRow,
  known: SessionSummary | undefined,
  untitled: string,
): string {
  const title = row.session?.title.trim();
  if (title) return title;
  const displayName = known?.displayName?.trim();
  return displayName || untitled;
}

export function rowMeta(
  row: SessionSearchRow,
  known?: SessionSummary,
  folderName?: string,
): string {
  return [
    row.session?.card_title,
    row.session?.agent_name ?? known?.agentName,
    row.session?.folder_name ?? folderName,
  ]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(" / ");
}

export function rowExcerpt(row: SessionSearchRow, scope: SearchScope): string {
  const match = visibleMatches(row, scope)[0];
  return match?.excerpt.trim() || row.session?.excerpt.trim() || "";
}

export function statusLabelKey(status: string | null | undefined): string | null {
  switch (status) {
    case "running": return "admin.search.statusRunning";
    case "completed": return "admin.search.statusCompleted";
    case "error": return "admin.search.statusError";
    case "interrupted": return "admin.search.statusInterrupted";
    case "unknown": return "admin.search.statusUnknown";
    default: return null;
  }
}

export function periodLabelKey(period: string): string | null {
  switch (period) {
    case "today": return "admin.search.periodToday";
    case "7d": return "admin.search.period7d";
    case "30d": return "admin.search.period30d";
    default: return null;
  }
}

export type CategoryToggle = {
  readonly category: SearchEventCategory;
  readonly labelKey: string;
};

export const CATEGORY_TOGGLES: readonly CategoryToggle[] = [
  { category: "messages", labelKey: "admin.search.filterCategoryMessages" },
  { category: "responses", labelKey: "admin.search.filterCategoryResponses" },
  { category: "thinking", labelKey: "admin.search.filterCategoryThinking" },
  { category: "tools", labelKey: "admin.search.filterCategoryTools" },
];

export function toggleCategory(
  categories: readonly SearchEventCategory[],
  category: SearchEventCategory,
  enabled: boolean,
): SearchEventCategory[] {
  return enabled
    ? [...categories.filter((item) => item !== category), category]
    : categories.filter((item) => item !== category);
}
