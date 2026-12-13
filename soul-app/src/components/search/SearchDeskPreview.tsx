import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useTokens, type DesignTokens } from '../../theme';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import { GlassButton } from '../GlassSurface';
import { TabletPaneHeader } from '../split/TabletPaneHeader';
import { SessionSearchMatchContent } from './SessionSearchRow';
import { resolveSearchRowDisplay, searchMatchSourceLabel } from './searchRowDisplay';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../../packages/search-contract/src/session_search_rows';

/** 검색대 오른쪽 칸의 미리보기. 일치 목록만 스크롤되고 「대화 열기」는 아래에 고정된다. */
export function SearchDeskPreview({
  row,
  onOpenMatch,
  onOpenSource,
}: {
  row: SessionSearchRow | null;
  onOpenMatch(sessionId: string, match: SessionSearchMatch | null): void;
  onOpenSource(sessionId: string, match: SessionSearchMatch): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const query = useSearchStore((state) => state.query);
  const scope = useSearchStore((state) => state.scope);
  const filters = useSearchStore((state) => state.filters);
  const sessions = useSessionStore((state) => state.sessions);
  const folders = useSessionStore((state) => state.catalog.folders);

  if (row === null) {
    return (
      <View testID="search-preview-empty" style={styles.empty}>
        <Text style={styles.choose}>{translate('sessions:chooseSession')}</Text>
      </View>
    );
  }

  const session = sessions[row.session_id];
  const folderName = session?.folderId
    ? folders.find((folder) => folder.id === session.folderId)?.name
    : null;
  const display = resolveSearchRowDisplay({
    row,
    session,
    folderName,
    showFolder: filters.folderId === null,
    scope,
    query,
    titlePending: false,
  });
  const matches = scope === 'sessions' ? [] : row.matches;

  return (
    <AppKeyboardAvoidingView behavior="padding" style={styles.container}>
      <TabletPaneHeader testID="search-preview-header">
        <Text
          testID="search-preview-title"
          accessibilityRole="header"
          numberOfLines={2}
          lineBreakStrategyIOS="hangul-word"
          ellipsizeMode="tail"
          style={styles.title}
        >
          {display.title ?? translate('app-sessions:search.titleLoading')}
        </Text>
      </TabletPaneHeader>
      <View style={styles.details}>
        <Text testID="search-preview-meta" numberOfLines={1} ellipsizeMode="tail" style={styles.meta}>
          {display.meta}
        </Text>
        <ScrollView
          testID="search-preview-matches"
          style={styles.matches}
          contentContainerStyle={styles.matchesContent}
          keyboardShouldPersistTaps="handled"
        >
          {matches.map((match, index) => (
            <View
              key={`${match.event_id ?? 'none'}:${match.source}:${index}`}
              style={styles.match}
            >
              <Pressable
                testID="search-preview-match"
                accessibilityRole="button"
                accessibilityLabel={translate('app-sessions:search.openMatch', {
                  label: searchMatchSourceLabel(match),
                  preview: match.excerpt,
                })}
                onPress={() => onOpenMatch(row.session_id, match)}
                style={styles.matchBody}
              >
                <SessionSearchMatchContent match={match} query={query} />
              </Pressable>
              <GlassButton
                size="compact"
                variant="secondary"
                accessibilityLabel={translate('app-sessions:search.viewSource')}
                testID="search-preview-source"
                disabled={match.event_id === null}
                onPress={() => onOpenSource(row.session_id, match)}
              >
                <Text style={styles.sourceText}>
                  {translate('app-sessions:search.viewSource')}
                </Text>
              </GlassButton>
            </View>
          ))}
        </ScrollView>
      </View>
      <View style={styles.footer}>
        <GlassButton
          variant="primary"
          testID="search-preview-open"
          accessibilityLabel={translate('admin:search.openConversation')}
          onPress={() => onOpenMatch(row.session_id, matches[0] ?? null)}
        >
          {({ contentColor }) => (
            <Text style={[styles.openText, { color: contentColor }]}>
              {translate('admin:search.openConversation')}
            </Text>
          )}
        </GlassButton>
      </View>
    </AppKeyboardAvoidingView>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    container: { flex: 1, minWidth: 0, minHeight: 0 },
    empty: {
      flex: 1,
      minWidth: 0,
      minHeight: 0,
      alignItems: 'center',
      justifyContent: 'center',
      padding: t.uiSpacing.lg,
    },
    choose: {
      color: t.colors.textMuted,
      ...t.foundation.typography.body,
      textAlign: 'center',
    },
    title: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.navigation,
      flexShrink: 1,
    },
    details: {
      flex: 1,
      minHeight: 0,
      paddingHorizontal: t.tabletShell.header.paddingHorizontal,
      paddingTop: t.spacing.md,
      gap: t.spacing.sm,
    },
    meta: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
    matches: { flex: 1, minHeight: 0 },
    matchesContent: { gap: t.spacing.sm, paddingBottom: t.uiSpacing.md },
    match: { flexDirection: 'row', alignItems: 'flex-start', gap: t.spacing.sm },
    matchBody: { flex: 1, minWidth: 0, gap: t.spacing.xxs, minHeight: t.hitTarget.min },
    sourceText: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.label,
    },
    footer: {
      paddingHorizontal: t.tabletShell.header.paddingHorizontal,
      paddingVertical: t.tabletShell.header.paddingVertical,
    },
    openText: {
      ...t.foundation.typography.body,
      fontWeight: '600',
    },
  });
}
