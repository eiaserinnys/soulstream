import { StyleSheet } from 'react-native';
import type { DesignTokens } from '../../theme';
import { createSurfaceRoles } from '../../theme/surfaceRoles';
import { createSessionVisualRoles } from '../../theme/sessionVisualRoles';
import { capsuleRadius } from '../../theme/tokens';

export function getChatRowHorizontalInset(
  t: DesignTokens,
  presentation: 'default' | 'manuscript' = 'default',
  defaultInset = t.spacing.md,
): number {
  return presentation === 'manuscript' ? 0 : defaultInset;
}

export const ADD_GLYPH_INSET_RATIO = 3 / 16; // Ionicons `add` stroke inset within its icon box.

export function chatComposerRadius(t: DesignTokens, sessionRoles = createSessionVisualRoles(t)): number {
  return capsuleRadius(sessionRoles.chat.composer.minHeight);
}

export function makeStyles(t: DesignTokens, presentation: 'default' | 'manuscript' = 'default') {
  const c = t.colors;
  const roles = createSurfaceRoles(t);
  const sessionRoles = createSessionVisualRoles(t);
  const composer = sessionRoles.chat.composer;
  return StyleSheet.create({
    container: { flex: 1, ...roles.canvas.tokenStyle },
    list: { flex: 1 },
    listArea: { flex: 1 },
    jumpToMatch: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: t.spacing.sm,
      alignItems: 'center',
    },
    jumpToMatchText: {
      color: c.textPrimary,
      fontSize: t.chatFontSize.body,
      fontWeight: '600',
    },
    listContent: { paddingVertical: t.spacing.md },
    footerLoader: { paddingVertical: t.spacing.lg, alignItems: 'center' },
    footerLoaderText: {
      marginTop: t.spacing.xs,
      color: c.textSecondary,
      fontSize: t.chatFontSize.meta,
    },
    errorText: {
      color: c.errorText,
      fontSize: t.chatFontSize.meta,
      lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
      textAlign: 'center',
      // 입력창 행과 같은 가로 여백을 써서 문구의 내용 상자가 입력창 상자와 맞는다.
      // PAS는 바깥 틀이 좌우 여백을 주고 manuscriptInputRow가 0이므로 여기서도 0이다.
      paddingHorizontal: getChatRowHorizontalInset(t, presentation),
      paddingVertical: t.spacing.xs,
    },
    offlineNotice: {
      color: c.warningText,
      fontSize: t.chatFontSize.meta,
      lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
      textAlign: 'center',
      paddingHorizontal: t.foundation.pageInset,
      paddingVertical: t.spacing.xs,
    },
    inputRow: {
      paddingHorizontal: t.spacing.md,
      paddingVertical: t.spacing.sm,
    },
    manuscriptInputRow: {
      paddingHorizontal: 0,
      paddingTop: 0,
      paddingBottom: 0,
    },
    composerBox: {
      minHeight: sessionRoles.chat.composer.minHeight,
      borderRadius: chatComposerRadius(t, sessionRoles),
      paddingHorizontal: sessionRoles.chat.composer.edgePaddingHorizontal,
      paddingVertical: sessionRoles.chat.composer.edgePaddingVertical - StyleSheet.hairlineWidth,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    manuscriptComposerBox: {
      minHeight: sessionRoles.chat.composer.minHeight,
      paddingHorizontal: 0,
      paddingVertical: 0,
      paddingBottom: t.spacing.xs,
    },
    composerContentRow: {
      minHeight: sessionRoles.chat.composer.contentMinHeight,
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'nowrap',
      columnGap: composer.controlGap,
    },
    composerContentRowStacked: {
      flexDirection: 'column',
      alignItems: 'stretch',
      columnGap: 0,
      rowGap: 0,
    },
    composerInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minWidth: 0,
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
    },
    composerInputRowStacked: {
      flexGrow: 0,
      flexShrink: 0,
      flexBasis: 'auto',
    },
    composerControlsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 0,
      minHeight: composer.hitTarget,
    },
    composerAttachmentSlot: {},
    composerAttachmentSlotStacked: {
      position: 'absolute',
      bottom: 0,
      left: composer.inputPaddingHorizontal
        - (composer.hitTarget - t.iconSize.action) / 2
        - t.iconSize.action * ADD_GLYPH_INSET_RATIO,
      height: composer.hitTarget,
      alignItems: 'center',
      justifyContent: 'center',
    },
    composerControlsSpacer: {
      display: 'none',
    },
    composerControlsSpacerStacked: {
      display: 'flex',
      flex: 1,
      alignSelf: 'stretch',
      minHeight: t.foundation.hitTarget,
      marginLeft: composer.hitTarget + composer.inputPaddingHorizontal
        - (composer.hitTarget - t.iconSize.action) / 2
        - t.iconSize.action * ADD_GLYPH_INSET_RATIO,
    },
    composerRightControls: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: sessionRoles.chat.composer.controlGap,
    },
    composerControlFrame: {
      flexShrink: 0,
    },
    composerSecondaryControl: {
      width: sessionRoles.chat.composer.controlVisualSize,
      height: sessionRoles.chat.composer.controlVisualSize,
      borderRadius: capsuleRadius(sessionRoles.chat.composer.controlVisualSize),
      backgroundColor: 'transparent',
    },
    composerControlDisabled: {
      opacity: 0.45,
    },
    stopBtn: {
      width: sessionRoles.chat.composer.controlVisualSize,
      height: sessionRoles.chat.composer.controlVisualSize,
      borderRadius: capsuleRadius(sessionRoles.chat.composer.controlVisualSize),
      backgroundColor: c.error,
      justifyContent: 'center',
      alignItems: 'center',
    },
    attachmentRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.spacing.sm,
      paddingHorizontal: t.spacing.md,
      paddingTop: t.spacing.xs,
    },
    attachmentScrollContent: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    generatedTextRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.spacing.sm,
      minWidth: 0,
      paddingTop: t.spacing.xs,
    },
    generatedNoticeRow: { paddingTop: t.spacing.xs },
    generatedNoticeSlot: { height: t.chatFontSize.meta * t.lineHeightRatio, minWidth: 0 },
    generatedAttachmentActionRow: {
      flexDirection: 'row',
      flexGrow: 1,
      flexShrink: 1,
      maxWidth: '100%',
      alignItems: 'center',
      gap: t.spacing.sm,
      minWidth: 0,
    },
    generatedAttachmentSlot: {
      flex: 1,
      minWidth: 0,
      justifyContent: 'center',
    },
    attachmentTouchFrame: {
      minHeight: t.hitTarget.min,
      maxWidth: 180,
      flexShrink: 0,
      justifyContent: 'center',
      position: 'relative',
    },
    attachmentChip: {
      flexDirection: 'row',
      alignItems: 'center',
      height: t.controlHeight.chip,
      gap: t.spacing.xs,
      backgroundColor: c.surfaceMuted,
      borderRadius: t.radius.capsule,
      paddingHorizontal: t.spacing.sm,
      maxWidth: '100%',
    },
    attachmentRemoveSpacer: { width: t.hitTarget.min },
    attachmentRemoveFrame: { position: 'absolute', right: 0, top: 0 },
    attachmentRemove: {
      width: t.controlHeight.chip,
      height: t.controlHeight.chip,
      alignItems: 'center',
      justifyContent: 'center',
    },
    attachmentName: {
      color: c.textSecondary,
      fontSize: t.chatFontSize.meta,
      flexShrink: 1,
    },
    composerTextInput: {
      color: c.textPrimary,
      minHeight: sessionRoles.chat.composer.contentMinHeight,
      maxHeight: 128,
      paddingHorizontal: sessionRoles.chat.composer.inputPaddingHorizontal,
      paddingVertical: sessionRoles.chat.composer.inputPaddingVertical,
      fontSize: t.chatFontSize.body,
      lineHeight: t.chatFontSize.body * t.lineHeightRatio,
      flex: 1,
    },
    voiceSlot: {
      minHeight: sessionRoles.chat.composer.hitTarget,
      flexShrink: 0,
      justifyContent: 'center',
    },
    voiceSlotStackedEmpty: {
      display: 'none',
    },
    sendBtn: {
      width: sessionRoles.chat.composer.controlVisualSize,
      height: sessionRoles.chat.composer.controlVisualSize,
      borderRadius: capsuleRadius(sessionRoles.chat.composer.controlVisualSize),
      backgroundColor: c.accent,
      justifyContent: 'center',
      alignItems: 'center',
    },
    sendBtnDisabled: {
      backgroundColor: c.surfaceMuted,
      borderWidth: 1,
      borderColor: c.border,
    },
    emptyState: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: t.spacing.xxl,
    },
    emptyIcon: { fontSize: t.iconSize.hero, marginBottom: t.spacing.md },
    emptyTitle: {
      fontSize: t.chatFontSize.screenTitle,
      fontWeight: '600',
      color: c.textPrimary,
      marginBottom: t.spacing.sm,
      textAlign: 'center',
    },
    emptyDesc: {
      fontSize: t.chatFontSize.body,
      color: c.textMuted,
      textAlign: 'center',
      lineHeight: t.chatFontSize.body * t.lineHeightRatio,
    },
  });
}

export type ChatBodyStyles = ReturnType<typeof makeStyles>;
