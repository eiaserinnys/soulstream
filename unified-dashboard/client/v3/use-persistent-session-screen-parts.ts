import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { useDashboardStore } from '@seosoyoung/soul-ui';
import type { PersistentSession, PersistentSessionList } from '../lib/persistent-sessions';
import { groupPersistentSessionTasks } from './PersistentSessionTaskList';
import type { useCardMembership } from './use-card-membership';
import { useSessionFilesToggle } from './use-session-files-toggle';

export function usePersistentSessionUnread({ membership, unreadIds, markAllSeen, focusAfter }: {
  membership: Pick<ReturnType<typeof useCardMembership>, 'cards'>;
  unreadIds: ReadonlySet<string>;
  markAllSeen(): void;
  focusAfter: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  const unread = groupPersistentSessionTasks(membership.cards, t).some(group => group.cards.some(card => unreadIds.has(card.id)));
  const markAllRead = () => { markAllSeen(); focusAfter.current?.focus(); };
  return { unread, markAllRead };
}

export function usePersistentSessionSaved(setListing: Dispatch<SetStateAction<PersistentSessionList | null>>) {
  return useCallback((saved: PersistentSession) => {
    setListing(current => current ? { ...current, sessions: current.sessions.map(session => session.session_id === saved.session_id ? saved : session) } : current);
    useDashboardStore.getState().setPersistentSessionDisplaySettings(saved.session_id, saved.settings);
  }, [setListing]);
}

export function usePersistentSessionFiles() {
  const files = useSessionFilesToggle();
  const paneProps = (sessionId: string) => ({
    sessionId,
    onClose: files.close,
    scrollTop: files.readScroll(sessionId),
    onScroll: (position: number) => files.saveScroll(sessionId, position),
    initiallyExpanded: files.readExpanded(sessionId),
    onExpandedChange: (value: boolean) => files.saveExpanded(sessionId, value),
    initiallySessionOpen: files.readSection(sessionId, 'session'),
    initiallyOtherOpen: files.readSection(sessionId, 'other'),
    onSectionChange: (section: 'session' | 'other', value: boolean) => files.saveSection(sessionId, section, value),
  });
  return { open: files.open, toggle: files.toggle, paneProps };
}
