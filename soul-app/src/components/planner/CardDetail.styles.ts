import { StyleSheet } from 'react-native';
import type { DesignTokens } from '../../theme';

export function cardDetailStyles(t: DesignTokens) {
  const type = t.foundation.typography;
  const s = t.uiSpacing;
  const iconOverhang = (t.hitTarget.min - t.foundation.iconFrame.compact) / 2;
  const sendNoticeSurfaceHeight = t.controlHeight.chip + s.xs + s.xxs;
  const titlePaddingVertical = (t.hitTarget.min - type.navigation.lineHeight) / 2;
  return StyleSheet.create({
    container: { flex: 1 },
    frame: { flex: 1, minHeight: 0 },
    header: { paddingHorizontal: t.foundation.pageInset, paddingTop: s.lg, paddingBottom: s.md, gap: s.md },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: s.md },
    titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: s.md },
    headerActions: { flexDirection: 'row', alignItems: 'center', marginRight: -iconOverhang },
    backFrame: { marginLeft: -iconOverhang },
    titleHitFrame: { flex: 1, minWidth: 0, alignSelf: 'stretch', alignItems: 'stretch', justifyContent: 'center' },
    titleHitSurface: { flex: 1, minWidth: 0, width: '100%', alignSelf: 'stretch', alignItems: 'flex-start', justifyContent: 'center', paddingVertical: titlePaddingVertical },
    heading: { flex: 1, minWidth: 0, ...type.section, color: t.colors.textPrimary },
    title: { minWidth: 0, maxWidth: '100%', ...type.navigation, fontWeight: '700', color: t.colors.textPrimary },
    chips: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: s.xs },
    chip: { minHeight: t.controlHeight.chip, paddingHorizontal: s.sm, borderRadius: t.foundation.radius.capsule, backgroundColor: t.colors.surfaceCode, flexDirection: 'row', alignItems: 'center', gap: s.xs, maxWidth: '100%' },
    timelineChipSurface: { backgroundColor: t.mode === 'dark' ? t.colors.surface : t.colors.surfaceCode },
    timelineMetadataChip: { maxWidth: '100%', paddingHorizontal: s.sm, paddingVertical: s.xxs, borderRadius: t.foundation.radius.capsule },
    chipAvatar: { width: t.avatarSize.compact, height: t.avatarSize.compact, borderRadius: t.foundation.radius.capsule },
    chipText: { ...type.meta, color: t.colors.textSecondary, flexShrink: 1, fontWeight: '600' },
    nowWrap: { paddingHorizontal: t.foundation.pageInset, marginBottom: s.sm },
    tabsWrap: { paddingHorizontal: t.foundation.pageInset, marginBottom: s.sm },
    bodyFrame: { flex: 1, minHeight: 0 },
    content: { flexGrow: 1, paddingHorizontal: t.foundation.pageInset, paddingBottom: 0, gap: s.lg },
    historyItems: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.textMuted, paddingTop: s.md },
    dock: { position: 'absolute', left: t.foundation.pageInset, right: t.foundation.pageInset, gap: s.xs },
    sendNotice: { minHeight: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: s.sm },
    sendNoticeSurface: { flex: 1, height: sendNoticeSurfaceHeight,
      borderWidth: StyleSheet.hairlineWidth, borderRadius: t.foundation.radius.capsule,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      gap: s.sm, paddingHorizontal: s.sm },
    sendNoticeText: { ...type.meta, color: t.colors.textSecondary },
    empty: { ...type.body, color: t.colors.textSecondary },
    sessions: { gap: t.cardLayout.gap },
    timeline: { gap: s.sm },
    timelineRow: { minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', gap: s.sm },
    timelineProgress: { marginTop: s.sm, gap: s.xs },
    timelineProgressTime: { minHeight: t.controlHeight.chip },
    timelineFocusRing: { borderRadius: t.radius.floor },
    kindRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: s.sm, marginBottom: s.xs },
    kind: { ...type.meta, fontWeight: '700' },
    meta: { ...type.meta, color: t.colors.textSecondary },
    body: { fontSize: t.chatFontSize.body, lineHeight: t.chatFontSize.body * t.lineHeightRatio, color: t.colors.textPrimary },
    bodyStack: {},
    commentTarget: { ...type.meta, color: t.colors.textSecondary, fontWeight: '500', marginBottom: s.xs },
    withdrawalReason: { ...type.meta, color: t.colors.textSecondary, marginTop: s.xs },
    reportBodyStack: { gap: s.sm, width: '100%', alignSelf: 'stretch', alignItems: 'flex-start' },
    link: { ...type.body, color: t.colors.accent },
    option: { minHeight: t.controlHeight.chip, justifyContent: 'center' },
    thumbnails: { flexDirection: 'row', flexWrap: 'wrap', gap: s.sm },
    error: { ...type.body, color: t.colors.errorText },
  });
}
