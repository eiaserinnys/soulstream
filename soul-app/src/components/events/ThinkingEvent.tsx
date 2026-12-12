import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View, Text, TouchableOpacity, StyleSheet, Platform } from 'react-native';
import type { SessionEvent } from '../../api/types';
import type { EventTruncation } from '../../../../packages/wire-schema/generated/typescript/index';
import { createSessionVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { getChatRowHorizontalInset } from '../chat/ChatBody.styles';
import { AttachmentPreviewModal } from '../AttachmentPreviewModal';
import { formatAttachmentByteSize } from '../AttachmentFileRow';
import { openTruncatedAttachmentPreview } from '../../hooks/useMessageAttachments';
import type { AttachmentView } from '../../lib/attachment-view';
import { stripTruncationSuffix } from '../../lib/event-truncation';

interface Props {
  event: SessionEvent;
  sessionId?: string;
  presentation?: 'default' | 'manuscript';
}

export function ThinkingEvent({ event, sessionId, presentation = 'default' }: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(t, presentation), [t, presentation]);

  const [expanded, setExpanded] = useState(false);
  const d = event.data as any;
  const truncation: EventTruncation | undefined = d?.truncation;
  const sourceText =
    (typeof d?.thinking === 'string' ? d.thinking : '') ||
    (typeof d?.delta === 'string' ? d.delta : '') ||
    '';
  const text = truncation ? stripTruncationSuffix(sourceText) : sourceText;
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentView | null>(null);

  const truncationMetadata = truncation ? (
    <Text testID="thinking-event-truncation-metadata" numberOfLines={1} style={styles.truncationMetadata}>
      {translate('app-chat:truncation.prefix', { size: formatAttachmentByteSize(truncation.original_bytes) })}
      {truncation.attachment ? (
        <Text
          {...(Platform.OS === 'web' ? { href: '#' } : {})}
          accessibilityRole="link"
          style={{ textDecorationLine: 'underline' }}
          onPress={event => {
            if (Platform.OS === 'web') event.preventDefault();
            openTruncatedAttachmentPreview(truncation, sessionId!, setPreviewAttachment);
          }}
        >
          {translate('app-chat:truncation.openFull')}
        </Text>
      ) : translate('app-chat:truncation.archiveFailed')}
    </Text>
  ) : null;
  const preview = previewAttachment ? (
    <AttachmentPreviewModal
      item={previewAttachment}
      items={[previewAttachment]}
      initialIndex={0}
      onClose={() => setPreviewAttachment(null)}
    />
  ) : null;

  if (!text && !truncation) return null;

  if (presentation === 'manuscript') {
    return <>
      {text ? <Text testID="thinking-event-text" style={styles.manuscriptText}>{text}</Text> : null}
      {truncationMetadata}
      {preview}
    </>;
  }

  return (
    <View style={styles.wrapper}>
      <TouchableOpacity
        style={styles.header}
        onPress={() => setExpanded((v) => !v)}
        activeOpacity={0.7}
      >
        <Text style={styles.icon}>💭</Text>
        <Text style={styles.label}>{translate('app-chat:thinking.inProgress')}</Text>
        <Text style={styles.chevron}>{expanded ? '▲' : '▼'}</Text>
      </TouchableOpacity>
      {expanded && (
        <View style={styles.body}>
          {text ? <Text style={styles.text}>{text}</Text> : null}
          {truncationMetadata}
        </View>
      )}
      {preview}
    </View>
  );
}

function makeStyles(t: DesignTokens, presentation: 'default' | 'manuscript') {
  const c = t.colors;
  const sessionRoles = createSessionVisualRoles(t);
  return StyleSheet.create({
    manuscriptText: {
      alignSelf: 'stretch',
      marginVertical: sessionRoles.chat.messageGap / 2,
      color: c.textSecondary,
      fontSize: t.chatFontSize.meta,
      lineHeight: t.chatFontSize.meta * 1.6,
    },
    truncationMetadata: {
      ...sessionRoles.chat.attachment.metadata,
      color: c.textMuted,
      marginTop: t.spacing.xs,
    },
    wrapper: {
      // ToolEvent와 동일하게 어시스턴트 말풍선 본문 시작 지점에 좌측 정렬한다.
      marginLeft: presentation === 'manuscript' ? 0 : t.assistantBubbleIndent,
      marginRight: getChatRowHorizontalInset(t, presentation),
      marginVertical: 3,
      borderRadius: t.radius.root,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: c.borderSubtle,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: presentation === 'manuscript' ? t.persistentSession.panel : c.surfaceMuted,
      padding: t.spacing.sm,
      minHeight: t.hitTarget.min,
      gap: t.spacing.sm,
    },
    icon: { fontSize: t.chatFontSize.meta },
    label: {
      flex: 1,
      color: c.textMuted,
      fontSize: t.chatFontSize.meta,
      fontStyle: 'italic',
    },
    chevron: { color: c.textPlaceholder, fontSize: t.chatFontSize.meta },
    body: {
      backgroundColor: presentation === 'manuscript' ? t.persistentSession.panel : c.surfaceCode,
      padding: t.spacing.sm,
    },
    text: {
      color: c.textMuted,
      fontSize: t.chatFontSize.meta,
      lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
      fontStyle: 'italic',
    },
  });
}
