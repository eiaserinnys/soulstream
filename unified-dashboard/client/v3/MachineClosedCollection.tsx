import { useTranslation } from "react-i18next";
import { useId, useState, type ReactNode } from "react";
import { Cpu, Maximize2, Minimize2 } from "lucide-react";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import type { PersistentReportEntry, PersistentReportMachineClosed } from "../../../packages/wire-schema/src/persistent_report";
import { machineClosedEntry } from "../../../packages/wire-schema/src/card_item_check";
import { FoldedGroupToggle } from "./FoldedGroupToggle";
import { ReportCardLink } from "./ReportCardLink";

export function MachineClosedCollection({ cards, expanded, onToggle, renderCard, pendingNumbers, lookupCards }: {
  cards: readonly PersistentReportMachineClosed[]; expanded: boolean; onToggle(): void;
  renderCard?(entry: PersistentReportEntry): ReactNode; pendingNumbers: Set<number>; lookupCards: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const [openId, setOpenId] = useState<string | null>(null);
  if (!cards.length) return null;
  const count = cards.length;
  return <div className="pas-machine-closed" data-expanded={expanded || undefined} data-testid="pas-machine-closed">
    {expanded ? <ul id={listId} className="pas-machine-closed-list v3-session-panel-scroll" aria-label={t("persistent.machineClosed.title")}>
      {cards.map(card => {
        const open = openId === card.card_id && Boolean(renderCard);
        const toggle = () => setOpenId(open ? null : card.card_id);
        return <li key={card.card_id} className="pas-machine-closed-row" data-open={open || undefined}>
          <div className="pas-report-heading" data-window={renderCard ? true : undefined}>
            <div className="pas-report-heading-main">
              <h3 className="pas-report-title">{renderCard ? <button type="button" className="pas-report-expand" aria-expanded={open} onClick={toggle}>{card.title}</button> : card.title}</h3>
              {card.card_number === null ? null : <ReportCardLink number={card.card_number} pending={pendingNumbers} lookupCards={lookupCards} />}
            </div>
            {renderCard ? <DashboardIconCap size="small" className="pas-report-window" label={open ? t("persistent.report.collapse") : t("persistent.report.expand")} aria-expanded={open} onClick={toggle}>
              {open ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
            </DashboardIconCap> : null}
          </div>
          {!open && card.summary ? <p className="pas-report-context" onClick={renderCard ? toggle : undefined}>{card.summary}</p> : null}
          {open ? renderCard?.(machineClosedEntry(card)) : null}
        </li>;
      })}
    </ul> : null}
    <div className="pas-machine-closed-head">
      <FoldedGroupToggle icon={<Cpu className="h-4 w-4" aria-hidden="true" />} label={`${t("persistent.machineClosed.title")} ${t("cards.count", { count })}`}
        actionLabel={t("persistent.machineClosed.toggle", { count, action: expanded ? t("cards.collapse") : t("cards.expand") })}
        expanded={expanded} controls={expanded ? listId : undefined} onToggle={onToggle} />
    </div>
  </div>;
}
