const REQUEST_PREVIEW_LENGTH = 200;
const SUMMARY_ITEM_KEYS = ["id", "title", "display", "state", "confirmed"] as const;

export function projectCardSummaryRow(row: Record<string, unknown>): Record<string, unknown> {
  const { brief: _brief, ...summary } = row;
  if (typeof summary.request === "string") summary.request = summary.request.slice(0, REQUEST_PREVIEW_LENGTH);
  if (Array.isArray(summary.items)) {
    summary.items = (summary.items as Record<string, unknown>[]).map((item) =>
      Object.fromEntries(SUMMARY_ITEM_KEYS.map((key) => [key, item[key]])));
  }
  return summary;
}
