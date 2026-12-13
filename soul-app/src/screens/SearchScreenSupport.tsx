import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, Text, View } from 'react-native';
import type { Folder, Session } from '../api/types';
import { AppGlassPressable } from '../components/AppGlassCard';
import { GlassButton } from '../components/GlassSurface';
import { SessionSearchRowView } from '../components/search/SessionSearchRow';
import type { DesignTokens } from '../theme';
import { makeSearchScreenStyles } from './SearchScreen.styles';

const MAX_RECENT_QUERIES = 8;
export const MAX_RECENT_SESSIONS = 5;

export function SearchRecents({
  recentQueries,
  recentSessionIds,
  cardTitles,
  sessions,
  folders,
  currentFolder,
  folderId,
  titlePendingSessionIds,
  styles,
  t,
  onQuery,
  onRemoveQuery,
  onFolder,
  onOpenSession,
}: {
  recentQueries: string[];
  recentSessionIds: string[];
  cardTitles: Record<string, Session['cardTitle']>;
  sessions: Record<string, Session>;
  folders: Folder[];
  currentFolder: Folder | undefined;
  folderId: string | null;
  titlePendingSessionIds: readonly string[];
  styles: ReturnType<typeof makeSearchScreenStyles>;
  t: DesignTokens;
  onQuery(query: string): void;
  onRemoveQuery(query: string): void;
  onFolder(folderId: string): void;
  onOpenSession(sessionId: string): void;
}) {
  const { t: translate } = useTranslation();
  const queries = recentQueries.slice(0, MAX_RECENT_QUERIES);
  const sessionIds = recentSessionIds.slice(0, MAX_RECENT_SESSIONS);
  return (
    <View style={styles.recents}>
      <Text style={styles.heading}>{translate('app-shell:searchScreenSupport.recentSearches')}</Text>
      <View style={styles.wrap}>
        {queries.length === 0 ? (
          <Text style={styles.muted}>{translate('app-shell:searchScreenSupport.noSearchHistoryYet')}</Text>
        ) : queries.map((query) => (
          <View key={query} style={styles.recentQueryChip}>
            <AppGlassPressable
              style={styles.recentSurface}
              contentStyle={styles.recentChip}
              accessibilityLabel={translate('app-shell:searchScreenSupport.recentSearchValue1', { value1: query })}
              onPress={() => onQuery(query)}
            >
              <Text style={styles.recentText} numberOfLines={1} ellipsizeMode="tail">
                {query}
              </Text>
            </AppGlassPressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={translate('app-sessions:search.recentQueryRemove', { query })}
              onPress={() => onRemoveQuery(query)}
              style={styles.recentRemove}
            >
              <Ionicons name="close" color={t.colors.textMuted} size={t.iconSize.compact} />
            </Pressable>
          </View>
        ))}
      </View>
      {sessionIds.length > 0 ? (
        <>
          <Text style={styles.heading}>{translate('app-shell:searchScreenSupport.recentlyViewedSessions')}</Text>
          {sessionIds.map((sessionId) => {
            const session = sessions[sessionId];
            const folderName = session?.folderId
              ? folders.find((folder) => folder.id === session.folderId)?.name
              : null;
            return (
              <SessionSearchRowView
                key={sessionId}
                row={{ session_id: sessionId, session: null, matches: [] }}
                session={session && { ...session, cardTitle: cardTitles[sessionId] }}
                folderName={folderName}
                showFolder
                scope="sessions"
                query=""
                titlePending={!session?.displayName && titlePendingSessionIds.includes(sessionId)}
                onOpen={() => onOpenSession(sessionId)}
                onToggleExpanded={() => undefined}
                onOpenSource={() => undefined}
              />
            );
          })}
        </>
      ) : null}
      {currentFolder !== undefined && folderId !== currentFolder.id ? (
        <AppGlassPressable
          contentStyle={styles.recentChip}
          accessibilityLabel={translate('app-sessions:search.currentFolderChip', { name: currentFolder.name })}
          onPress={() => onFolder(currentFolder.id)}
        >
          <View style={styles.currentFolderChip}>
            <Ionicons name="folder-outline" color={t.colors.textMuted} size={t.iconSize.compact} />
            <Text style={styles.recentText} numberOfLines={1}>
              {translate('app-sessions:search.currentFolderChip', { name: currentFolder.name })}
            </Text>
          </View>
        </AppGlassPressable>
      ) : null}
    </View>
  );
}

export function SearchEmpty({
  icon,
  title,
  detail,
  onLoadMore,
  onRetry,
  styles,
  t,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  detail: string;
  onLoadMore?(): void;
  onRetry?(): void;
  styles: ReturnType<typeof makeSearchScreenStyles>;
  t: DesignTokens;
}) {
  const { t: translate } = useTranslation();
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={t.iconSize.hero} color={t.colors.textMuted} />
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDetail}>{detail}</Text>
      {onRetry ? (
        <GlassButton
          accessibilityLabel={translate('app-sessions:search.retry')}
          onPress={onRetry}
          style={styles.more}
        >
          <Text style={styles.retryText}>{translate('app-sessions:search.retry')}</Text>
        </GlassButton>
      ) : null}
      {onLoadMore ? (
        <GlassButton
          accessibilityLabel={translate('app-shell:searchScreenSupport.loadMoreSearchResults')}
          onPress={onLoadMore}
          style={styles.more}
        >
          <Text style={styles.moreText}>{translate('app-shell:searchScreenSupport.searchMoreBroadly')}</Text>
        </GlassButton>
      ) : null}
    </View>
  );
}
