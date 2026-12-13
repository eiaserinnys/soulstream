import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Session } from '../../api/types';
import { useAuthStore } from '../../store/authStore';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens, type DesignTokens } from '../../theme';
import type { SearchScope } from '../../../../packages/search-contract/src/search_model';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../../packages/search-contract/src/session_search_rows';
import { AppGlassCard } from '../AppGlassCard';
import { DisclosureIcon } from '../DisclosureIcon';
import { GlassButton } from '../GlassSurface';
import { RemoteImage } from '../RemoteImage';
import { StatusChip } from '../StatusChip';
import { resolveSessionCardAvatar } from '../sessionCardDisplay';
import { resolveRemoteImageSource } from '../../lib/remote-image';
import { SearchMarkedText } from '../chat/searchHighlight';
import {
  resolveSearchRowDisplay,
  searchMatchSourceIcon,
  searchMatchSourceLabel,
} from './searchRowDisplay';

export function SessionSearchRowView({
  row,
  session,
  folderName,
  showFolder,
  scope,
  query,
  selected = false,
  expanded = false,
  titlePending = false,
  onOpen,
  onSelect,
  onToggleExpanded,
  onOpenSource,
}: {
  row: SessionSearchRow;
  session: Session | undefined;
  folderName: string | null | undefined;
  showFolder: boolean;
  scope: SearchScope;
  query: string;
  selected?: boolean;
  expanded?: boolean;
  titlePending?: boolean;
  onOpen(match: SessionSearchMatch | null): void;
  /** 행 자체를 눌렀을 때. 없으면 대표 일치를 바로 연다. */
  onSelect?: () => void;
  onToggleExpanded(): void;
  onOpenSource(match: SessionSearchMatch): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const jwt = useAuthStore((state) => state.jwt);
  const portraits = useAgentPortraitResolver();
  const display = resolveSearchRowDisplay({
    row,
    session,
    folderName,
    showFolder,
    scope,
    query,
    titlePending,
  });
  const avatar = session
    ? resolveSessionCardAvatar(
      { ...session, agentPortraitUrl: portraits.normalize(session.agentPortraitUrl) },
      serverUrl,
    )
    : { uri: null, fallbackChar: Array.from(row.session?.agent_name?.trim() || display.title || '')[0] };
  const matches = scope === 'sessions' ? [] : row.matches;
  const canExpand = matches.length > 0;
  const expandLabel = expanded
    ? translate('app-sessions:search.collapseMatches')
    : translate('app-sessions:search.expandMatches', {
      count: matches.length > 1 ? matches.length - 1 : 1,
    });

  return (
    <AppGlassCard
      role="glassCard"
      style={[styles.card, selected && styles.selected]}
    >
      <Pressable
        testID="search-session-row"
        accessibilityRole="button"
        accessibilityLabel={display.accessibilityLabel}
        accessibilityState={{ selected }}
        onPress={onSelect ?? (() => onOpen(display.representative ?? null))}
        style={styles.pressable}
      >
        <View style={styles.row}>
          <View style={styles.header}>
            <View style={styles.identity}>
              {avatar.uri ? (
                <RemoteImage
                  source={resolveRemoteImageSource(avatar.uri, serverUrl, jwt)}
                  style={styles.avatar}
                />
              ) : (
                <View style={[styles.avatar, styles.avatarFallback]}>
                  <Text style={styles.avatarFallbackText}>{avatar.fallbackChar}</Text>
                </View>
              )}
              <View style={styles.titleColumn}>
                {display.title === null ? (
                  <View
                    testID="search-session-title-loading"
                    style={styles.titleLoading}
                  />
                ) : (
                  <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
                    {display.title}
                  </Text>
                )}
              </View>
            </View>
            {display.reviewRequired || display.archived ? (
              <View style={styles.badges}>
                {display.reviewRequired ? (
                  <StatusChip
                    label={translate('app-sessions:search.reviewRequired')}
                    color={t.colors.warningText}
                    tint={t.colors.warning}
                    size="small"
                    flush
                  />
                ) : null}
                {display.archived ? (
                  <StatusChip
                    label={translate('app-sessions:search.archived')}
                    color={t.colors.textMuted}
                    tint={t.colors.textMuted}
                    size="small"
                    flush
                  />
                ) : null}
              </View>
            ) : null}
            {display.time ? (
              <Text style={styles.time} numberOfLines={1}>{display.time}</Text>
            ) : null}
          </View>
          <Text style={styles.meta} numberOfLines={1} ellipsizeMode="tail">
            {display.meta}
          </Text>
          {scope !== 'sessions' ? (
            <View style={styles.excerptRow}>
              {display.excerpt.length > 0 ? (
                <>
                  <Ionicons
                    name={display.representative
                      ? searchMatchSourceIcon(display.representative) as keyof typeof Ionicons.glyphMap
                      : 'chatbox-outline'}
                    color={t.colors.textMuted}
                    size={t.iconSize.compact}
                  />
                  <SearchMarkedText
                    text={display.excerpt}
                    query={query}
                    style={styles.excerpt}
                    numberOfLines={1}
                  />
                </>
              ) : (
                <View style={styles.excerptSpacer} />
              )}
              {canExpand ? (
                <Pressable
                  testID="search-session-row-expand"
                  accessibilityRole="button"
                  accessibilityLabel={expandLabel}
                  accessibilityState={{ expanded }}
                  onPress={onToggleExpanded}
                  style={styles.expandButton}
                >
                  {matches.length > 1 ? (
                    <Text style={styles.expandCount}>
                      {translate('app-sessions:search.moreMatches', { count: matches.length - 1 })}
                    </Text>
                  ) : null}
                  <DisclosureIcon
                    expanded={expanded}
                    color={t.colors.textSecondary}
                    size={t.iconSize.compact}
                  />
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </Pressable>
      {expanded && matches.length > 0 ? (
        <View style={styles.matches}>
          {matches.map((match, index) => (
            <View
              key={`${match.event_id ?? 'none'}:${match.source}:${index}`}
              style={styles.match}
            >
              <Pressable
                testID="search-session-match"
                accessibilityRole="button"
                accessibilityLabel={translate('app-sessions:search.openMatch', {
                  label: searchMatchSourceLabel(match),
                  preview: match.excerpt,
                })}
                onPress={() => onOpen(match)}
                style={styles.matchBody}
              >
                <SessionSearchMatchContent match={match} query={query} />
              </Pressable>
              <GlassButton
                size="compact"
                variant="secondary"
                accessibilityLabel={translate('app-sessions:search.viewSource')}
                testID="search-session-match-source"
                onPress={() => onOpenSource(match)}
                disabled={match.event_id === null}
              >
                <Text style={styles.sourceText}>
                  {translate('app-sessions:search.viewSource')}
                </Text>
              </GlassButton>
            </View>
          ))}
        </View>
      ) : null}
    </AppGlassCard>
  );
}

/** 검색 목록 펼친 일치와 결과 띠의 근거 시트가 함께 쓰는 일치 내용. */
export function SessionSearchMatchContent({
  match,
  query,
}: {
  match: SessionSearchMatch;
  query: string;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeMatchStyles(t), [t]);
  return (
    <>
      <Text style={styles.source} numberOfLines={1}>
        {searchMatchSourceLabel(match)}
      </Text>
      <SearchMarkedText
        text={match.excerpt}
        query={query}
        style={styles.text}
        lineBreakStrategyIOS="hangul-word"
      />
    </>
  );
}

export function SessionSearchRowSkeleton({
  scope,
  rows = 3,
}: {
  scope: SearchScope;
  rows?: number;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return (
    <View
      testID="search-row-skeleton"
      accessibilityLabel={translate('app-sessions:search.titleLoading')}
    >
      {Array.from({ length: rows }, (_, index) => (
        <AppGlassCard key={index} role="glassCard" style={styles.card}>
          <View style={styles.row}>
            <View style={styles.header}>
              <View style={[styles.avatar, styles.avatarFallback]} />
              <View style={[styles.skeletonBar, styles.skeletonTitle]} />
            </View>
            <View style={styles.metaSlot}>
              <View style={[styles.skeletonBar, styles.skeletonMeta]} />
            </View>
            {scope !== 'sessions' ? (
              <View style={styles.excerptRow}>
                <View style={[styles.skeletonBar, styles.skeletonExcerpt]} />
              </View>
            ) : null}
          </View>
        </AppGlassCard>
      ))}
    </View>
  );
}

function makeMatchStyles(t: DesignTokens) {
  return StyleSheet.create({
    source: {
      color: t.colors.textMuted,
      ...t.foundation.typography.label,
    },
    text: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.body,
      ...(Platform.OS === 'web'
        ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as TextStyle)
        : null),
    },
  });
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    card: { marginBottom: t.spacing.sm },
    pressable: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      borderRadius: t.foundation.radius.floor,
    },
    selected: {
      borderWidth: 1,
      borderColor: t.colors.accent,
    },
    row: {
      paddingHorizontal: t.spacing.md,
      paddingVertical: t.spacing.sm,
      gap: t.spacing.xs,
      minWidth: 0,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
      minWidth: 0,
    },
    identity: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
    },
    avatar: {
      width: t.avatarSize.message,
      height: t.avatarSize.message,
      borderRadius: t.foundation.radius.capsule,
    },
    avatarFallback: {
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: t.colors.border,
    },
    avatarFallbackText: {
      color: t.colors.textMuted,
      ...t.foundation.typography.label,
      fontWeight: '600',
    },
    titleColumn: { flex: 1, minWidth: 0 },
    title: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.cardTitle,
    },
    titleLoading: {
      width: '50%',
      height: t.foundation.typography.cardTitle.fontSize,
      borderRadius: t.radius.mark,
      backgroundColor: t.colors.border,
    },
    time: {
      flexShrink: 0,
      color: t.colors.textMuted,
      ...t.foundation.typography.label,
    },
    metaSlot: { height: t.foundation.typography.label.lineHeight, justifyContent: 'center' },
    meta: {
      minHeight: t.foundation.typography.label.lineHeight,
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
    badges: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.xs,
    },
    excerptRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.xs,
      minWidth: 0,
      minHeight: t.hitTarget.min,
    },
    excerpt: {
      flex: 1,
      minWidth: 0,
      color: t.colors.textSecondary,
      ...t.foundation.typography.body,
    },
    excerptSpacer: { flex: 1, minWidth: 0 },
    expandButton: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: t.spacing.xxs,
      flexShrink: 0,
    },
    expandCount: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
    matches: {
      gap: t.spacing.sm,
      paddingHorizontal: t.spacing.md,
      paddingBottom: t.spacing.sm,
    },
    match: { flexDirection: 'row', alignItems: 'flex-start', gap: t.spacing.sm },
    matchBody: { flex: 1, minWidth: 0, gap: t.spacing.xxs, minHeight: t.hitTarget.min },
    sourceText: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.label,
    },
    skeletonBar: {
      backgroundColor: t.colors.border,
      borderRadius: t.radius.mark,
    },
    skeletonTitle: { width: '45%', height: t.foundation.typography.cardTitle.fontSize },
    skeletonMeta: { width: '70%', height: t.foundation.typography.label.fontSize },
    skeletonExcerpt: { width: '90%', height: t.foundation.typography.body.fontSize },
  });
}
