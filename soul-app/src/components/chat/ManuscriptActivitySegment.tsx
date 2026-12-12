import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ToolTraceResponse } from '../../api/client';
import { createSessionVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { DisclosureIcon } from '../DisclosureIcon';
import { EventContextMenu } from '../events/EventContextMenu';
import { ThinkingEvent } from '../events/ThinkingEvent';
import { ToolEvent } from '../events/ToolEvent';
import type { ManuscriptActivityEntry, ManuscriptActivityRenderItem } from './manuscriptActivityProjection';
import { SearchMarkedText } from './searchHighlight';

interface Props {
  item: ManuscriptActivityRenderItem;
  sessionId: string;
  api: { getTimelineTrace: (sessionId: string, timelineId: string) => Promise<ToolTraceResponse> } | null;
  /** 검색 도착으로 펼칠 도구 행의 tool_start id. */
  focusedToolEventId?: number | null;
  /** 포커스된 결과 글의 일치 단어 강조 검색어. */
  highlightQuery?: string;
  /** 검색 도착으로 이 활동 묶음에 호박색 고리를 두른다. */
  highlighted?: boolean;
}

export function ManuscriptActivitySegment({
  item,
  sessionId,
  api,
  focusedToolEventId = null,
  highlightQuery,
  highlighted = false,
}: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(t), [t]);
  const markedResultStyle = useMemo(() => ({
    color: t.colors.codeText,
    fontFamily: 'Courier',
    fontSize: t.chatFontSize.meta,
    lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
  }), [t]);
  const focusedInside = focusedToolEventId !== null && item.items.some(
    (entry) => entry.kind === 'tool'
      && (Number(entry.start.id) === focusedToolEventId
        || Number(entry.result?.id) === focusedToolEventId),
  );
  const [expanded, setExpanded] = useState(focusedInside);
  useEffect(() => {
    if (focusedInside) setExpanded(true);
  }, [focusedInside]);
  const tools = item.items.filter(
    (entry): entry is Extract<ManuscriptActivityEntry, { kind: 'tool' }> => entry.kind === 'tool',
  );
  const failedCount = tools.filter((entry) => (entry.result?.data as any)?.is_error === true).length;
  const hasRunningTool = tools.some((entry) => !entry.result);

  return (
    <View
      style={[styles.row, highlighted && styles.rowHighlighted]}
    >
      <TouchableOpacity
        testID="manuscript-activity-toggle"
        accessibilityRole="button"
        accessibilityLabel={[
          translate('ui:chat.toolCount', { total: tools.length }),
          ...(hasRunningTool ? [translate('ui:chat.running')] : []),
          ...(failedCount > 0 ? [translate('ui:chat.toolFailureCount', { total: failedCount })] : []),
        ].join(', ')}
        accessibilityState={{ expanded }}
        style={styles.header}
        activeOpacity={0.7}
        onPress={() => setExpanded((value) => !value)}
      >
        <Ionicons
          testID="manuscript-activity-icon"
          name="construct-outline"
          size={t.iconSize.standard}
          color={t.colors.textSecondary}
        />
        <Text style={styles.title} numberOfLines={1}>{translate('ui:chat.toolCount', { total: tools.length })}</Text>
        {hasRunningTool ? <Text style={styles.status}>{translate('ui:chat.running')}</Text> : null}
        {failedCount > 0 ? <Text style={styles.failure}>{translate('ui:chat.toolFailureCount', { total: failedCount })}</Text> : null}
        <DisclosureIcon expanded={expanded} tone="secondary" />
      </TouchableOpacity>
      {expanded ? (
        <View testID="manuscript-activity-items">
          {item.items.map((entry) => entry.kind === 'tool' ? (
            <EventContextMenu
              key={entry.key}
              sessionId={sessionId}
              event={entry.start}
              resultEvent={entry.result}
            >
              <ToolEvent
                start={entry.start}
                result={entry.result}
                sessionId={sessionId}
                api={api}
                presentation="manuscript"
                defaultExpanded={focusedToolEventId !== null && (
                  Number(entry.start.id) === focusedToolEventId
                  || Number(entry.result?.id) === focusedToolEventId
                )}
                renderResult={highlightQuery ? (text) => (
                  <SearchMarkedText text={text} query={highlightQuery} style={markedResultStyle} />
                ) : undefined}
              />
            </EventContextMenu>
          ) : (
            <View key={entry.key} testID="manuscript-activity-thinking-inset" style={styles.thinkingInset}>
              <EventContextMenu sessionId={sessionId} event={entry.event}>
                <ThinkingEvent event={entry.event} sessionId={sessionId} presentation="manuscript" />
              </EventContextMenu>
            </View>
          ))}
        </View>
      ) : null}
      {highlighted && <View pointerEvents="none" testID="search-focus-ring" style={styles.ring} />}
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  const sessionRoles = createSessionVisualRoles(t);
  return StyleSheet.create({
    row: {
      marginVertical: sessionRoles.chat.messageGap / 2,
    },
    rowHighlighted: {
      marginHorizontal: -t.spacing.sm,
      paddingHorizontal: t.spacing.sm,
      borderRadius: t.radius.root,
      overflow: 'hidden',
    },
    ring: {
      ...StyleSheet.absoluteFillObject,
      borderWidth: 2,
      borderRadius: t.radius.root,
      borderColor: t.colors.warning,
    },
    thinkingInset: {
      paddingHorizontal: sessionRoles.chat.tool.paddingHorizontal,
    },
    header: {
      minHeight: t.hitTarget.min,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
    },
    title: {
      flexShrink: 1,
      color: t.colors.textSecondary,
      fontSize: t.chatFontSize.meta,
      lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
    },
    status: {
      color: t.colors.textSecondary,
      fontSize: t.chatFontSize.meta,
      lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
    },
    failure: {
      color: t.colors.errorText,
      fontSize: t.chatFontSize.meta,
      lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
    },
  });
}
