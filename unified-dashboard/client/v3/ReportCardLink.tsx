import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from 'react';
import { Link } from 'lucide-react';
import { SourceLink } from '@seosoyoung/soul-ui/components/SourceLink';
import { useCardStore } from '@seosoyoung/soul-ui/cards/card-store';

const LINK_FOCUS = 'rounded-floor outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background';

export function ReportCardLink({ number, pending, lookupCards }: { number: number; pending: Set<number>; lookupCards: () => Promise<void> }) {
  const { t } = useTranslation();
  const id = useCardStore(state => Object.values(state.byId).find(card => card.number === number)?.id);
  const anchor = useRef<HTMLAnchorElement>(null);
  const [openAfterLookup, setOpenAfterLookup] = useState(false);
  useEffect(() => {
    if (!openAfterLookup || !id) return;
    setOpenAfterLookup(false);
    anchor.current?.click();
  }, [id, openAfterLookup]);
  const resolve = async (open: boolean, node: HTMLAnchorElement) => {
    if (open && pending.has(number)) return;
    if (open) { pending.add(number); anchor.current = node; }
    try {
      await lookupCards();
      if (open && Object.values(useCardStore.getState().byId).some(card => card.number === number)) setOpenAfterLookup(true);
    } finally { if (open) pending.delete(number); }
  };
  return <SourceLink href={id ? `/?card=${encodeURIComponent(id)}` : undefined}
    role="link" tabIndex={0} className={`v3-chat-status pas-report-card hover:underline ${LINK_FOCUS}`} aria-label={t("persistent.report.openNumberedCard", { number })}
    onKeyDown={event => { if (!id && event.key === 'Enter') {
      event.preventDefault();
      void resolve(!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey, event.currentTarget);
    } }}
    onAuxClick={event => { if (!id) { event.preventDefault(); void resolve(false, event.currentTarget); } }}
    onClick={event => {
      if (id) return;
      event.preventDefault();
      void resolve(event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey, event.currentTarget);
    }}><Link size={12} aria-hidden="true"/>#{number}</SourceLink>;
}
