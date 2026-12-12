import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import * as Clipboard from 'expo-clipboard';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SessionEvent } from '../../api/types';
import { useTokens, type DesignTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import { SearchMarkedText } from '../chat/searchHighlight';

export function SearchRecordDialog({
  visible,
  text,
  query,
  onClose,
}: {
  visible: boolean;
  text: string;
  query: string;
  onClose(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const copyRecord = useCallback(() => {
    if (text.length === 0) return;
    void Clipboard.setStringAsync(text).catch(() => undefined);
  }, [text]);
  return (
    <AppModalSurface
      visible={visible}
      variant="compact"
      modalId="modal_search_filter"
      onRequestClose={onClose}
    >
      <View style={styles.modal}>
        <Text style={styles.modalTitle}>{translate('app-chat:searchArrival.recordTitle')}</Text>
        <ScrollView style={styles.modalBody} contentContainerStyle={styles.modalBodyContent}>
          <SearchMarkedText
            testID="search-arrival-record-full"
            text={text}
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
            disabled={text.length === 0}
          >
            <Text style={styles.actionTextPrimary}>{translate('app-chat:searchArrival.copy')}</Text>
          </GlassButton>
          <GlassButton
            size="compact"
            variant="secondary"
            accessibilityLabel={translate('app-chat:searchArrival.close')}
            testID="search-arrival-close-record"
            onPress={onClose}
          >
            <Text style={styles.actionTextSecondary}>{translate('app-chat:searchArrival.close')}</Text>
          </GlassButton>
        </View>
      </View>
    </AppModalSurface>
  );
}

export function sessionEventText(event: SessionEvent): string {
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
