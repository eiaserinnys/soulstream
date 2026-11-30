import { CARD_QUESTION_KEY_PREFIX, type PersistentReportEntry } from '@soulstream/wire-schema/persistent-report';

export function newestUnseenQuestion(entries: PersistentReportEntry[], seen: ReadonlySet<string>): PersistentReportEntry | undefined {
  return entries.reduce<PersistentReportEntry | undefined>((latest, entry) => {
    if (!entry.key.startsWith(CARD_QUESTION_KEY_PREFIX) || entry.state !== 'open' || seen.has(entry.key)) return latest;
    return !latest || Date.parse(entry.updated_at) >= Date.parse(latest.updated_at) ? entry : latest;
  }, undefined);
}
