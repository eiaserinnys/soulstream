import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SettingsListRow } from "../config/SettingsListDetail";

export type CatalogRow = { index: number; title: string; meta: string; invalid: boolean };

export function ModelCatalogRowList({ rows, selected, emptyText, onSelect }: {
  rows: readonly CatalogRow[];
  selected: number;
  emptyText: string;
  onSelect(index: number): void;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroller = box.current;
    const row = scroller?.querySelector<HTMLElement>("[data-selected]");
    if (!scroller || !row) return;
    const bottom = row.offsetTop + row.offsetHeight;
    if (row.offsetTop < scroller.scrollTop) scroller.scrollTop = row.offsetTop;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
  }, [selected, rows.length]);
  return <div ref={box} className="relative max-h-72 space-y-1 overflow-y-auto p-1 lg:max-h-84">
    {rows.length === 0 ? <p className="px-2 py-1 text-xs text-muted-foreground">{emptyText}</p> : rows.map(row => <div key={row.index} data-selected={row.index === selected || undefined}>
      <SettingsListRow
        title={row.title}
        meta={row.meta || "\u00a0"}
        selected={row.index === selected}
        titleBadge={row.invalid ? <span className="shrink-0 text-xs text-destructive-foreground">{t("admin.modelCatalog.rowError")}</span> : undefined}
        onSelect={() => onSelect(row.index)}
      />
    </div>)}
  </div>;
}
