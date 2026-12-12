import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import type { SearchMatchSource } from '../../../../packages/search-contract/src/search_core';
import { AppGlassPressable } from '../AppGlassCard';
import { useTokens, type DesignTokens } from '../../theme';

const EVENT_LABEL_KEYS: Record<string, string> = {
  user_message: 'ui:chat.message',
  user_text: 'ui:chat.message',
  intervention_sent: 'ui:chat.intervention',
  assistant_message: 'app-sessions:search.responseBadge',
  assistant_text: 'app-sessions:search.responseBadge',
  text_delta: 'app-sessions:search.responseBadge',
  result: 'app-chat:tool.result',
  complete: 'ui:chat.done',
  thinking_start: 'app-sessions:search.thinking',
  thinking_delta: 'app-sessions:search.thinking',
  thinking_end: 'app-sessions:search.thinking',
  tool_start: 'app-chat:tool.unnamed',
  tool_result: 'app-sessions:search.toolResult',
};

const SOURCE_LABEL_KEYS: Partial<Record<SearchMatchSource, string>> = {
  turn_summary: 'app-sessions:search.turnSummaryBadge',
  highlight: 'ui:session.highlights',
  story: 'ui:session.plot',
};

export function SearchResultMessageRow({
  sessionTitle,
  eventType,
  matchSource,
  preview,
  query,
  selected = false,
  hideTitle = false,
  renderSnippet,
  surfaceRole,
  onPress,
}: {
  sessionTitle: string;
  eventType: string;
  matchSource: SearchMatchSource;
  preview: string;
  query: string;
  selected?: boolean;
  hideTitle?: boolean;
  renderSnippet?: (text: string, query: string) => React.ReactNode;
  surfaceRole?: 'canvas';
  onPress(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const labelKey = SOURCE_LABEL_KEYS[matchSource] ?? EVENT_LABEL_KEYS[eventType];
  const label = labelKey ? translate(labelKey) : eventType.replaceAll('_', ' ');
  return (
    <AppGlassPressable
      testID="search-message-result"
      accessibilityLabel={translate('app-sessions:search.resultLabel', { title: sessionTitle, label, preview })}
      role={surfaceRole ?? (selected ? 'glassDense' : 'glassCard')}
      style={selected ? styles.selected : undefined}
      contentStyle={styles.row}
      onPress={onPress}
    >
      <View style={styles.header}>
        {!hideTitle && <Text style={styles.title} numberOfLines={1}>{sessionTitle}</Text>}
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{label}</Text>
        </View>
      </View>
      {renderSnippet ? renderSnippet(preview, query) : <HighlightedSnippet text={preview} query={query} styles={styles} />}
    </AppGlassPressable>
  );
}

function HighlightedSnippet({
  text,
  query,
  styles,
}: {
  text: string;
  query: string;
  styles: ReturnType<typeof makeStyles>;
}) {
  const parts = highlightParts(text, query);
  return (
    <Text style={styles.preview} numberOfLines={4}>
      {parts.map((part, index) => (
        <Text
          key={`${index}:${part.text}`}
          style={part.highlighted ? [styles.preview, styles.highlight] : styles.preview}
        >
          {part.text}
        </Text>
      ))}
    </Text>
  );
}

export function highlightParts(
  text: string,
  query: string,
): Array<{ text: string; highlighted: boolean }> {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [{ text, highlighted: false }];
  const lower = text.toLocaleLowerCase();
  const result: Array<{ text: string; highlighted: boolean }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    const index = lower.indexOf(needle, cursor);
    if (index < 0) {
      result.push({ text: text.slice(cursor), highlighted: false });
      break;
    }
    if (index > cursor) {
      result.push({ text: text.slice(cursor, index), highlighted: false });
    }
    result.push({
      text: text.slice(index, index + needle.length),
      highlighted: true,
    });
    cursor = index + needle.length;
  }
  return result.length > 0 ? result : [{ text, highlighted: false }];
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    selected: {
      borderWidth: 1,
      borderColor: t.colors.accent,
    },
    row: {
      minHeight: t.foundation.minHeight.row,
      paddingHorizontal: t.spacing.md,
      paddingVertical: t.spacing.sm,
      gap: t.spacing.sm,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
    },
    title: {
      flex: 1,
      color: t.colors.textPrimary,
      ...t.foundation.typography.cardTitle,
    },
    badge: {
      minHeight: 24,
      justifyContent: 'center',
      paddingHorizontal: t.spacing.sm,
      borderRadius: t.radius.capsule,
      backgroundColor: t.colors.border,
    },
    badgeText: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
    preview: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.body,
    },
    highlight: {
      color: t.colors.textPrimary,
      fontWeight: '700',
      backgroundColor: t.colors.accentTint,
    },
  });
}
