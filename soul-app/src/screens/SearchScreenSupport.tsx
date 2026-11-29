import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';
import { SessionCardById } from '../components/SessionCardById';
import { AppGlassPressable } from '../components/AppGlassCard';
import { GlassButton } from '../components/GlassSurface';
import { useSessionStore } from '../store/sessionStore';
import type { DesignTokens } from '../theme';
import { makeSearchScreenStyles } from './SearchScreen.styles';

export function SearchRecents({
  recentQueries,
  recentSessionIds,
  folders,
  styles,
  onQuery,
  onFolder,
  onOpenSession,
}: {
  recentQueries: string[];
  recentSessionIds: string[];
  folders: ReturnType<typeof useSessionStore.getState>['catalog']['folders'];
  styles: ReturnType<typeof makeSearchScreenStyles>;
  onQuery(query: string): void;
  onFolder(folderId: string): void;
  onOpenSession(sessionId: string): void;
}) {
  const { t: translate } = useTranslation();
  return (
    <View style={styles.recents}>
      <Text style={styles.heading}>{translate('app-shell:searchScreenSupport.recentSearches')}</Text>
      <View style={styles.wrap}>
        {recentQueries.length === 0 ? (
          <Text style={styles.muted}>{translate('app-shell:searchScreenSupport.noSearchHistoryYet')}</Text>
        ) : recentQueries.map((query) => (
          <AppGlassPressable
            key={query}
            contentStyle={styles.recentChip}
            accessibilityLabel={translate('app-shell:searchScreenSupport.recentSearchValue1', { value1: query })}
            onPress={() => onQuery(query)}
          >
            <Text style={styles.recentText}>{query}</Text>
          </AppGlassPressable>
        ))}
      </View>
      {recentSessionIds.length > 0 ? (
        <>
          <Text style={styles.heading}>{translate('app-shell:searchScreenSupport.recentlyViewedSessions')}</Text>
          {recentSessionIds.map((sessionId) => (
            <SessionCardById
              key={sessionId}
              sessionId={sessionId}
              accessibilityLabelPrefix={translate('app-shell:searchScreenSupport.recentlyViewedSessions')}
              onPress={onOpenSession}
            />
          ))}
        </>
      ) : null}
      {folders.length > 0 ? (
        <>
          <Text style={styles.heading}>{translate('app-shell:searchScreenSupport.searchInFolder')}</Text>
          <View style={styles.wrap}>
            {folders.map((folder) => (
              <AppGlassPressable
                key={folder.id}
                contentStyle={styles.recentChip}
                accessibilityLabel={translate('app-shell:searchScreenSupport.searchOnlyInValue1', { value1: folder.name })}
                onPress={() => onFolder(folder.id)}
              >
                <Text style={styles.recentText}>{folder.name}</Text>
              </AppGlassPressable>
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}

export function SearchEmpty({
  icon,
  title,
  detail,
  onLoadMore,
  styles,
  t,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  detail: string;
  onLoadMore?(): void;
  styles: ReturnType<typeof makeSearchScreenStyles>;
  t: DesignTokens;
}) {
  const { t: translate } = useTranslation();
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={t.iconSize.hero} color={t.colors.textMuted} />
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDetail}>{detail}</Text>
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
