import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CardCheckItem, CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import { CardImageViewer } from "../../CardImageViewer";
import { useCardEvidenceViewer } from "../../CardEvidence";
import { ChronicleEvidenceGallery } from "../items/ChronicleEvidenceGallery";
import { evidenceSelection } from "../items/chronicle-item-evidence";
import { collectItemReports, type ItemReportRow } from "./item-report-model";

const GROUP_WINDOW = 2 * 60 * 1000;
const ATTACH_WINDOW = 5 * 60 * 1000;

export type ItemReportStreamEntry = { id: string; kind: "special"; at: string; body: ReactNode; evidence: number };

type Candidate = { id: string; kind: "item-report"; at: string; row: ItemReportRow; evidence: number };
type Block = { id: string; kind: "item-report-block"; at: string; endAt: string; rows: ItemReportRow[]; evidence: number };

const isCandidate = (entry: { kind: string }): entry is Candidate => entry.kind === "item-report";
const isBlock = (entry: { kind: string }): entry is Block => entry.kind === "item-report-block";

/**
 * 항목 보고를 경과의 제 시각에 넣고, 시간순으로 이어진 보고끼리 2분 안이면 한 장으로 묶는다.
 * 덩어리 바로 뒤 5분 안에 담당 결과 보고가 오면 그 보고 아래로 옮긴다.
 */
export function mergeItemReports<T extends { id: string; kind: string; at: string }>(
  stream: readonly T[],
  items: readonly CardCheckItem[] | null | undefined,
  render: (rows: readonly ItemReportRow[]) => ReactNode,
): Array<T | ItemReportStreamEntry> {
  const reports = collectItemReports(items);
  if (!reports.length) return [...stream];
  const timeOf = (entry: { at: string }) => Date.parse(entry.at) || 0;
  const merged: Array<T | Candidate> = [];
  let cursor = 0;
  for (const report of reports) {
    while (cursor < stream.length && timeOf(stream[cursor]!) <= timeOf(report)) merged.push(stream[cursor++]!);
    merged.push({ id: `item-report:${report.key}`, kind: "item-report", at: report.at, row: report, evidence: report.evidence.length });
  }
  while (cursor < stream.length) merged.push(stream[cursor++]!);

  const grouped: Array<T | Block> = [];
  for (const entry of merged) {
    if (!isCandidate(entry)) {
      grouped.push(entry);
      continue;
    }
    const last = grouped.at(-1);
    if (last && isBlock(last) && timeOf(entry) - timeOf(last) <= GROUP_WINDOW) {
      last.rows.push(entry.row);
      last.endAt = entry.at;
      last.evidence += entry.evidence;
    } else {
      grouped.push({ id: `item-report:${entry.row.key}`, kind: "item-report-block", at: entry.at, endAt: entry.at, rows: [entry.row], evidence: entry.evidence });
    }
  }

  const attached = new Map<T | Block, Block[]>();
  const moved = new Set<Block>();
  grouped.forEach((entry, index) => {
    if (!isBlock(entry)) return;
    const next = grouped[index + 1];
    if (!next || isBlock(next) || next.kind !== "report") return;
    const gap = timeOf(next) - timeOf(entry);
    if (gap < 0 || gap > ATTACH_WINDOW) return;
    const blocks = attached.get(next) ?? [];
    blocks.push(entry);
    attached.set(next, blocks);
    moved.add(entry);
  });

  const rendered = new Map<Block, ItemReportStreamEntry>();
  const entryOf = (block: Block) => {
    const cached = rendered.get(block);
    if (cached) return cached;
    const rows = [...block.rows].sort((left, right) => left.itemId - right.itemId || left.rev - right.rev);
    const value: ItemReportStreamEntry = { id: block.id, kind: "special", at: block.at, body: render(rows), evidence: block.evidence };
    rendered.set(block, value);
    return value;
  };
  const output: Array<T | ItemReportStreamEntry> = [];
  for (const entry of grouped) {
    if (isBlock(entry)) {
      if (!moved.has(entry)) output.push(entryOf(entry));
      continue;
    }
    output.push(entry);
    for (const block of attached.get(entry) ?? []) output.push(entryOf(block));
  }
  return output;
}

export function ItemReportBlock({ rows, onRevealItem }: { rows: readonly ItemReportRow[]; onRevealItem?(itemId: number): void }) {
  const { t } = useTranslation();
  const viewer = useCardEvidenceViewer();
  const interleaved = useMemo(() => {
    const lists = rows.map(row => [...row.evidence]);
    const depth = lists.reduce((max, list) => Math.max(max, list.length), 0);
    const merged: Array<{ entry: CardItemEvidence; itemId: number }> = [];
    for (let index = 0; index < depth; index += 1) {
      for (let row = 0; row < lists.length; row += 1) {
        const entry = lists[row]![index];
        if (entry) merged.push({ entry, itemId: rows[row]!.itemId });
      }
    }
    return merged;
  }, [rows]);
  const selections = useMemo(() => interleaved.flatMap(({ entry }) => {
    const selection = evidenceSelection(entry);
    return selection ? [selection] : [];
  }), [interleaved]);
  const itemOf = useMemo(() => new Map(interleaved.map(({ entry, itemId }) => [entry, itemId] as const)), [interleaved]);
  const open = (entry: CardItemEvidence) => {
    const selection = evidenceSelection(entry);
    if (!selection) return;
    viewer.openSelections({ src: selection.previewUrl ?? selection.originalUrl ?? entry.url, alt: entry.label, attachment: selection }, selections);
  };
  const many = rows.length > 1;
  return <section className="v3-chronicle-item-report" data-item-report data-items={many ? rows.length : undefined}>
    <div className="v3-chronicle-item-report-rows">
      {rows.map(row => <div className="v3-chronicle-item-report-row" data-item-report-item={row.itemId} key={row.key}>
        <div className="v3-chronicle-item-report-line">
          <button type="button" className="v3-chronicle-item-report-title" onClick={() => onRevealItem?.(row.itemId)}>
            <span className="v3-chronicle-item-report-no">{t("cards.item")} {row.itemId}</span>
            <span className="v3-chronicle-item-report-text">{row.title}</span>
          </button>
          <span className="v3-chronicle-item-report-rev">{t("cards.chronicleItemRevision", { rev: row.rev })}</span>
        </div>
        {row.result.trim() ? <p className="v3-chronicle-item-report-result" data-v3-selectable-content="true">{row.result}</p> : null}
      </div>)}
    </div>
    {interleaved.length ? <ChronicleEvidenceGallery evidence={interleaved.map(({ entry }) => entry)} maxPictures={3}
      badgeOf={many ? entry => `${t("cards.item")} ${itemOf.get(entry) ?? ""}` : undefined} onOpenEvidence={open}/> : null}
    <CardImageViewer image={viewer.image} attachments={viewer.attachments} onClose={() => viewer.close(true)}/>
  </section>;
}
