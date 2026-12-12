import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as Clipboard from 'expo-clipboard';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SessionEvent } from '../../api/types';
import { AppGlassCard } from '../AppGlassCard';
import { AppModalSurface } from '../AppModalSurface';
import { DisclosureIcon } from '../DisclosureIcon';
import { GlassButton } from '../GlassSurface';
import { useTokens, type DesignTokens } from '../../theme';
import { SearchMarkedText } from './searchHighlight';

interface Props {
  sessionId: string;
  eventId: number;
  query: string;
  api: { getSessionEvent(sessionId: string, eventId: number): Promise<SessionEvent> } | null;
  onFindMore(): void;
  /** 결과 띠의 [다음 결과] 활성 여부. 이 카드는 그 단추를 그리지 않고 속성만 둔다. */
  hasNextResult?: boolean;
  /** 검수 창에서 펼친 모습을 함께 보일 때 쓴다. */
  defaultExpanded?: boolean;
}

const EXCERPT_RADIUS = 80;

export function SearchArrivalRecordCard({
  sessionId,
  eventId,
  query,
  api,
  onFindMore,
  defaultExpanded = false,
}: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [record, setRecord] = useState<SessionEvent | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);

  const load = useCallback(async () => {
    if (!api) {
      setFailed(true);
      return;
    }
    setLoading(true);
    setFailed(false);
    try {
      setRecord(await api.getSessionEvent(sessionId, eventId));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [api, eventId, sessionId]);

  useEffect(() => {
    if (expanded && record === null) void load();
  }, [expanded, load, record]);

  const toggle = useCallback(() => setExpanded((value) => !value), []);
  const copyRecord = useCallback(() => {
    if (!record) return;
    void Clipboard.setStringAsync(sessionEventText(record)).catch(() => undefined);
  }, [record]);

  const recordText = record ? sessionEventText(record) : '';
  const excerpt = recordText ? excerptAroundMatch(recordText, query) : '';

  return (
    <AppGlassCard role="glassCard" testID="search-arrival-record-card" style={styles.card}>
      <GlassButton
        size="compact"
        variant="secondary"
        accessibilityLabel={translate('app-chat:searchArrival.notFound')}
        accessibilityState={{ expanded }}
        frameStyle={styles.toggleFrame}
        testID="search-arrival-record-toggle"
        onPress={toggle}
      >
        <View style={styles.toggleContent}>
          <DisclosureIcon expanded={expanded} color={t.colors.textPrimary} size={t.iconSize.compact} />
          <Text style={styles.toggleText} numberOfLines={2}>
            {translate('app-chat:searchArrival.notFound')}
          </Text>
        </View>
      </GlassButton>
      {expanded ? (
        <View style={styles.body}>
          {loading ? (
            <Text style={styles.placeholder}>{translate('app-chat:searchArrival.loading')}</Text>
          ) : null}
          {failed ? (
            <>
              <Text accessibilityRole="alert" style={styles.failure}>
                {translate('app-chat:searchArrival.loadFailed')}
              </Text>
              <View style={styles.actions}>
                <GlassButton
                  size="compact"
                  variant="secondary"
                  accessibilityLabel={translate('app-chat:searchArrival.retry')}
                  testID="search-arrival-retry"
                  onPress={() => void load()}
                >
                  <Text style={styles.actionTextSecondary}>{translate('app-chat:searchArrival.retry')}</Text>
                </GlassButton>
              </View>
            </>
          ) : null}
          {excerpt ? (
            <SearchMarkedText
              testID="search-arrival-record-excerpt"
              text={excerpt}
              query={query}
              style={styles.record}
            />
          ) : null}
          <View style={styles.actions}>
            <GlassButton
              size="compact"
              variant="secondary"
              accessibilityLabel={translate('app-chat:searchArrival.openRecord')}
              testID="search-arrival-open-record"
              onPress={() => setModalVisible(true)}
              disabled={recordText.length === 0}
            >
              <Text style={styles.actionTextSecondary}>{translate('app-chat:searchArrival.openRecord')}</Text>
            </GlassButton>
            <GlassButton
              size="compact"
              variant="primary"
              accessibilityLabel={translate('app-chat:searchArrival.findMore')}
              testID="search-arrival-find-more"
              onPress={onFindMore}
            >
              <Text style={styles.actionTextPrimary}>{translate('app-chat:searchArrival.findMore')}</Text>
            </GlassButton>
          </View>
        </View>
      ) : null}
      <AppModalSurface
        visible={modalVisible}
        variant="compact"
        modalId="modal_search_filter"
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.modal}>
          <Text style={styles.modalTitle}>{translate('app-chat:searchArrival.recordTitle')}</Text>
          <ScrollView style={styles.modalBody} contentContainerStyle={styles.modalBodyContent}>
            <SearchMarkedText
              testID="search-arrival-record-full"
              text={recordText}
              query={query}
              style={styles.record}
              selectable
            />
          </ScrollView>
          <View style={styles.actions}>
            <GlassButton
              size="compact"
              variant="primary"
              accessibilityLabel={translate('app-chat:searchArrival.copy')}
              testID="search-arrival-copy-record"
              onPress={copyRecord}
              disabled={recordText.length === 0}
            >
              <Text style={styles.actionTextPrimary}>{translate('app-chat:searchArrival.copy')}</Text>
            </GlassButton>
            <GlassButton
              size="compact"
              variant="secondary"
              accessibilityLabel={translate('app-chat:searchArrival.close')}
              testID="search-arrival-close-record"
              onPress={() => setModalVisible(false)}
            >
              <Text style={styles.actionTextSecondary}>{translate('app-chat:searchArrival.close')}</Text>
            </GlassButton>
          </View>
        </View>
      </AppModalSurface>
    </AppGlassCard>
  );
}

function excerptAroundMatch(text: string, query: string): string {
  const source = text.replace(/\r\n/g, '\n');
  const needle = query.trim();
  if (!needle) return sliceAtWord(source, 0, EXCERPT_RADIUS * 2);
  const index = source.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase());
  if (index < 0) return sliceAtWord(source, 0, EXCERPT_RADIUS * 2);
  return sliceAtWord(
    source,
    Math.max(0, index - EXCERPT_RADIUS),
    Math.min(source.length, index + needle.length + EXCERPT_RADIUS),
    index,
    index + needle.length,
  );
}

function sliceAtWord(text: string, start: number, end: number, matchStart = 0, matchEnd = 0): string {
  let from = start;
  let to = end;
  if (from > 0) {
    const space = text.slice(from, matchStart).search(/\s/);
    if (space >= 0) from += space + 1;
  }
  if (to < text.length) {
    const slice = text.slice(from, to);
    const lastBreak = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('\n'));
    if (lastBreak > 0 && from + lastBreak >= matchEnd) to = from + lastBreak;
  }
  const prefix = from > 0 ? '… ' : '';
  const suffix = to < text.length ? ' …' : '';
  return `${prefix}${text.slice(from, to).trim()}${suffix}`;
}

function sessionEventText(event: SessionEvent): string {
  const data = event.data as any;
  const raw = data?.text
    ?? data?.content
    ?? data?.message
    ?? data?.result
    ?? data?.output
    ?? data?.tool_input
    ?? data?.input;
  if (typeof raw === 'string') return raw;
  if (raw == null) return '';
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    card: {
      marginHorizontal: t.uiSpacing.md,
      marginBottom: t.spacing.sm,
      padding: t.uiSpacing.md,
      gap: t.spacing.sm,
      borderWidth: 1,
      borderColor: t.colors.border,
    },
    toggleFrame: { alignSelf: 'stretch' },
    toggleContent: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
      flex: 1,
      minWidth: 0,
    },
    toggleText: {
      flex: 1,
      minWidth: 0,
      color: t.colors.textPrimary,
      ...t.foundation.typography.body,
    },
    body: { gap: t.spacing.sm },
    placeholder: { color: t.colors.textSecondary, ...t.foundation.typography.meta },
    failure: { color: t.colors.errorText, ...t.foundation.typography.meta },
    record: { color: t.colors.textPrimary, ...t.foundation.typography.body },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm },
    actionTextSecondary: { color: t.colors.textPrimary, ...t.foundation.typography.body },
    actionTextPrimary: { color: t.colors.accentText, ...t.foundation.typography.body },
    modal: { padding: t.uiSpacing.lg, gap: t.uiSpacing.md, flexShrink: 1, minHeight: 0 },
    modalTitle: { color: t.colors.textPrimary, ...t.foundation.typography.navigation },
    modalBody: { flexShrink: 1, minHeight: 0 },
    modalBodyContent: { paddingBottom: t.spacing.xs },
  });
}
