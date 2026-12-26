import { useMemo, useRef, useState, type ComponentRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, StyleSheet, Text, View, type TouchableOpacity } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { CardCheckItem } from '../../api/cardTypes';
import { formatCardTime } from '../../lib/card-check-item-summary';
import { toCardAttachmentView, type AttachmentView } from '../../lib/attachment-view';
import { attachmentLinkView, scopedAttachmentUrl } from '../../lib/attachment-link-view';
import { cardImageSource } from '../../lib/card-image-source';
import { createApiClient } from '../../api/client';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { AttachmentImage } from '../AttachmentImage';
import { AttachmentPreviewModal } from '../AttachmentPreviewModal';
import { CardItemCheckbox } from '../CardItemCheckbox';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { StatusPulseDecorationLayer, withAlphaColor } from '../StatusPulseDecoration';
import { CardItemVerdict, GRADE_GLYPH } from './CardItemVerdict';

function statusColor(item: CardCheckItem, t: ReturnType<typeof useTokens>): string | null {
  switch (item.display) {
    case 'doing': return t.colors.statusRunning;
    case 'reported': return t.colors.statusCompleted;
    case 'changed': return t.mode === 'dark' ? t.colors.warning : t.colors.warningText;
    case 'confirmed': return t.colors.statusCompleted;
    case 'fix': return t.colors.statusError;
    default: return null;
  }
}

export function CardCheckItemRow({
  cardId,
  item,
  checked,
  pending,
  expanded,
  onToggle,
  onConfirm,
  onSetTarget,
}: {
  cardId: string;
  item: CardCheckItem;
  checked: boolean;
  pending: boolean;
  expanded: boolean;
  paneWidth: number;
  onToggle(): void;
  onConfirm(confirmed: boolean): void;
  /** trigger는 「고칠 점 남기기」 단추를 눌러 연 경우의 그 단추. 입력창을 닫은 뒤 초점을 돌려놓을 곳이다. */
  onSetTarget(item: CardCheckItem, trigger?: unknown): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const openContentLink = useOpenContentLink({ type: 'card', id: cardId });
  const styles = useMemo(() => makeStyles(t), [t]);
  const jwt = useAuthStore((state) => state.jwt);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const [rowWidth, setRowWidth] = useState(0);
  const api = useMemo(
    () => (serverUrl ? createApiClient(serverUrl, { authToken: jwt }) : null),
    [serverUrl, jwt],
  );
  const { images, links, ordered, entries, attachmentItems } = useMemo(() => {
    const images = item.evidence.filter(evidence => evidence.type === 'image');
    const links = item.evidence.filter(evidence => evidence.type === 'link');
    const ordered = [...images, ...links];
    const entries = ordered.map(evidence => {
      if (!('attachment_id' in evidence)) return attachmentLinkView({ href: evidence.url, label: evidence.label },
        { serverUrl, jwt, api, readContext: { type: 'card', id: cardId } });
      const view = toCardAttachmentView(evidence);
      return evidence.read_context.id === cardId ? view : {
        ...view, readContext: { type: 'card' as const, id: cardId },
        source: { kind: 'unavailable' as const, availability: 'unavailable' as const },
      };
    });
    return { images, links, ordered, entries, attachmentItems: entries.filter((view): view is AttachmentView => view !== null) };
  }, [item.evidence, serverUrl, jwt, api, cardId]);
  const [selected, setSelected] = useState<number | null>(null);
  const restoreFocus = useRef<(() => void) | undefined>(undefined);
  const fixRef = useRef<ComponentRef<typeof TouchableOpacity>>(null);
  const openEvidence = (evidence: typeof ordered[number], restore?: () => void) => {
    const view = entries[ordered.indexOf(evidence)];
    if (view) {
      restoreFocus.current = restore;
      setSelected(attachmentItems.indexOf(view));
    } else if (!('attachment_id' in evidence)) void openContentLink(evidence.url, evidence.label);
  };
  const imageSources = images.map(evidence => {
    const view = entries[ordered.indexOf(evidence)];
    return cardImageSource(view?.source.kind === 'ready' ? view.source.previewUrl ?? view.source.originalUrl
      : scopedAttachmentUrl(evidence.url, serverUrl, { type: 'card', id: cardId }), serverUrl, jwt);
  });
  const running = item.display === 'doing';
  const statusLabel = item.display === 'fix' ? `${translate('cards:itemStatus.fix')} ${item.fixOpen}` : translate(`cards:itemStatus.${item.display}`);
  const color = statusColor(item, t);
  const rowColor = item.display === 'confirmed' ? null : item.display === 'changed' ? t.colors.warning : color;
  const metadata = [item.reportedAt ? formatCardTime(item.reportedAt) : '',
    item.from ? `${formatCardTime(item.createdAt)} ${translate(item.from.kind === 'spoken' ? 'cards:addedFromChat' : 'cards:addedFromComment')}`.trim()
      : item.reportedAt ? '' : formatCardTime(item.createdAt)].filter(Boolean).join(', ');
  const rowExpanded = expanded || item.display === 'dropped';

  return (
    <View
      testID={`card-check-item-${item.id}`}
      style={[
        styles.row,
        rowColor ? { backgroundColor: withAlphaColor(rowColor, 0.12) } : null,
      ]}
      onLayout={(event) => {
        const nextWidth = event.nativeEvent.layout.width;
        setRowWidth((previous) => previous === nextWidth ? previous : nextWidth);
      }}
    >
      {running ? (
        <StatusPulseDecorationLayer
          testID={`card-check-item-${item.id}-shimmer`}
          cardWidth={rowWidth}
          color={t.colors.statusRunning}
          borderRadius={t.radius.floor}
        />
      ) : null}
      <View style={styles.mainRow}>
        {item.machinePassed ? (
          <View testID={`card-check-item-${item.id}-machine-confirmed`} style={styles.confirmedColumn} accessible accessibilityRole="image"
            accessibilityLabel={`${item.id} ${item.title}, ${translate('cards:check.machine')}, ${translate('cards:verdict.passed')}`}>
            <Ionicons name="checkmark" size={t.iconSize.compact} color={t.colors.statusCompleted} />
          </View>
        ) : <CardItemCheckbox
          itemId={item.id}
          title={item.title}
          checked={checked}
          disabled={item.display === 'dropped' || pending}
          onPress={() => {
            if (item.display === 'dropped' || pending) return;
            onConfirm(!checked);
          }}
        />}
        <CompactTouchTarget
          testID={`card-check-item-${item.id}-expand`}
          surfaceTestID={`card-check-item-${item.id}-title-visual`}
          accessibilityRole="button"
          accessibilityLabel={`${item.id} ${item.title}, ${statusLabel}, ${translate(rowExpanded ? 'cards:collapse' : 'cards:expand')}`}
          accessibilityState={{ expanded: rowExpanded }}
          disabled={item.display === 'dropped'}
          frameStyle={styles.titleHitFrame}
          surfaceStyle={styles.titleHitSurface}
          onPress={() => {
            onToggle();
          }}
        >
          <View testID={`card-check-item-${item.id}-title-row`} style={styles.titleRow}>
            <Text style={[styles.number, checked && styles.confirmedNumber]}>{item.id}</Text>
            {item.check ? <View testID={`card-check-item-${item.id}-grade`} style={styles.gradeFrame} accessible accessibilityRole="image" accessibilityLabel={translate(`cards:check.${item.check}`)}>
              <Ionicons name={GRADE_GLYPH[item.check]} size={t.iconSize.compact} color={t.colors.textMuted} />
            </View> : null}
            <Text
              testID={`card-check-item-${item.id}-title`}
              lineBreakStrategyIOS="hangul-word"
              numberOfLines={3}
              style={{...styles.title, ...(item.display === 'todo' || checked ? styles.dimTitle : {}),
                ...(item.display === 'dropped' ? styles.droppedTitle : {}), ...(Platform.OS === 'web' ? { wordBreak: 'keep-all' as const } : {})}}
            >
              {item.title}
            </Text>

          </View>
        </CompactTouchTarget>
      </View>

      <CardItemVerdict cardId={cardId} item={item} />
      {rowExpanded ? (
        <View style={styles.details}>
          {item.display === 'changed' && item.reopened ? (
            <View style={styles.changedReason}><Text style={styles.reopened}>{translate('cards:changedAfterConfirmation')}</Text><Text selectable lineBreakStrategyIOS="hangul-word" style={{...styles.result, ...(Platform.OS === 'web' ? { wordBreak: 'keep-all' as const } : {})}} testID={`card-check-item-${item.id}-reopened`}>{item.reopened}</Text></View>
          ) : null}
          {item.result ? <Text selectable lineBreakStrategyIOS="hangul-word" style={{...styles.result, ...(item.display === 'dropped' ? styles.droppedResult : {}), ...(Platform.OS === 'web' ? { wordBreak: 'keep-all' as const } : {})}}>{item.result}</Text> : null}
          {item.caveat ? <View testID={`card-check-item-${item.id}-caveat-row`} style={styles.caveatRow}>
            <View testID={`card-check-item-${item.id}-caveat-icon-frame`} style={styles.caveatIconFrame}>
              <Ionicons testID={`card-check-item-${item.id}-caveat-icon`} name="warning-outline" size={t.foundation.typography.meta.fontSize} color={t.colors.warningText} />
            </View>
            <Text selectable lineBreakStrategyIOS="hangul-word" style={{...styles.caveat, ...(Platform.OS === 'web' ? { wordBreak: 'keep-all' as const } : {})}} testID={`card-check-item-${item.id}-caveat`}>{item.caveat}</Text>
          </View> : null}
          {item.evidence.length ? (
            <View style={styles.evidence}>
              {images.length ? <View testID={`card-check-item-${item.id}-evidence-images`} style={styles.evidenceImages}>
                {images.map((evidence, index) => (
                  <View key={`${item.id}-${'attachment_id' in evidence ? evidence.attachment_id : evidence.url}-${index}`} style={styles.imageEvidence}>
                    <AttachmentImage
                      testID={`card-check-item-${item.id}-evidence-${index}`}
                      accessibilityLabel={evidence.label || translate('app-cards:checkItem.evidence', { id: item.id, index: index + 1 })}
                      onOpen={entries[index] ? restore => openEvidence(evidence, restore) : undefined}
                      unavailableMessage={!entries[index]?.loadMetadata && entries[index]?.source.kind === 'unavailable'
                        ? translate(entries[index]?.source.availability === 'missing' ? 'ui:attachment.missing' : 'ui:attachment.loadFailed') : undefined}
                      source={imageSources[index]}
                      sources={imageSources}
                      captions={images.map((image) => image.label || '')}
                      mimeType={entries[index]?.mimeType ?? undefined}
                      index={index}
                      variant="cardCheckItem"
                    />
                  </View>
                ))}
              </View> : null}
              {links.length ? <View testID={`card-check-item-${item.id}-evidence-links`} style={styles.evidenceLinks}>
                {links.map((evidence, index) => (
                  <CompactTouchTarget
                    key={`${item.id}-${'attachment_id' in evidence ? evidence.attachment_id : evidence.url}-${index}`}
                    testID={`card-check-item-${item.id}-link`}
                    accessibilityRole="link"
                    accessibilityLabel={evidence.label || evidence.url}
                    frameStyle={styles.linkFrame}
                    surfaceStyle={styles.linkSurface}
                    onPress={() => openEvidence(evidence)}
                  >
                    <View style={styles.linkContent}>
                      <Ionicons testID={`card-check-item-${item.id}-link-icon`} name="open-outline" size={t.foundation.typography.meta.fontSize} color={t.colors.link} />
                      <Text numberOfLines={1} style={styles.linkText}>{evidence.label || evidence.url}</Text>
                    </View>
                  </CompactTouchTarget>
                ))}
              </View> : null}
            </View>
          ) : null}
          <View style={styles.footer}>
            {metadata ? <Text testID={`card-check-item-${item.id}-metadata`} style={styles.source}>{metadata}</Text> : null}
            {item.display !== 'dropped' ? <CompactTouchTarget
              testID={`card-check-item-${item.id}-fix`}
              accessibilityLabel={`${item.id} ${item.title} ${translate('cards:requestFix')}`}
              frameStyle={styles.fixFrame} surfaceStyle={styles.fixSurface}
              touchableRef={fixRef}
              onPress={() => onSetTarget(item, fixRef.current)}>
              <Text style={styles.fixText}>{translate('cards:requestFix')}</Text>
            </CompactTouchTarget> : null}
          </View>
        </View>
      ) : null}
      {selected !== null ? <AttachmentPreviewModal item={attachmentItems[selected]} items={attachmentItems} initialIndex={selected}
        onClose={() => { setSelected(null); restoreFocus.current?.(); }} /> : null}
      {pending ? <Text accessibilityRole="text" style={styles.pending}>{translate('app-cards:checkItem.saving')}</Text> : null}
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    row: {
      position: 'relative',
      overflow: 'hidden',
      borderRadius: t.radius.floor,
      marginBottom: t.uiSpacing.xxs,
      paddingVertical: t.uiSpacing.xs,
      paddingLeft: 0,
      paddingRight: t.uiSpacing.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'transparent',
    },
    mainRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 0 },
    titleHitFrame: { flex: 1, alignSelf: 'stretch', alignItems: 'stretch', justifyContent: 'center' },
    titleHitSurface: { flex: 1, alignSelf: 'stretch', alignItems: 'stretch', justifyContent: 'center' },
    titleRow: { width: '100%', flexDirection: 'row', alignItems: 'flex-start', gap: t.uiSpacing.sm, paddingVertical: t.uiSpacing.sm },
    number: { ...planner.typography.cardTitle, color: t.colors.textSecondary, width: t.uiSpacing.lg },
    gradeFrame: { height: planner.typography.cardTitle.lineHeight, justifyContent: 'center', marginRight: -t.uiSpacing.xs },
    confirmedColumn: { width: t.hitTarget.min, height: t.hitTarget.min, alignItems: 'center', justifyContent: 'center' },
    confirmedNumber: { color: t.colors.textMuted },
    title: { flex: 1, minWidth: 0, ...planner.typography.cardTitle, color: t.colors.textPrimary },
    dimTitle: { color: t.colors.textSecondary },
    droppedResult: { color: t.colors.textMuted },
    droppedTitle: { textDecorationLine: 'line-through', color: t.colors.textMuted },
    details: { paddingLeft: t.hitTarget.min, paddingRight: 0, paddingTop: t.uiSpacing.xs, gap: t.uiSpacing.xs },
    changedReason: { gap: t.uiSpacing.xxs },
    reopened: { ...planner.typography.meta, color: t.colors.warningText, fontWeight: '700' },
    result: { ...planner.typography.body, color: t.colors.textPrimary },
    evidence: { flexDirection: 'column', alignItems: 'flex-start', gap: t.uiSpacing.xs },
    evidenceImages: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: t.uiSpacing.xs },
    evidenceLinks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: t.uiSpacing.xs },
    linkContent: { flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xxs, maxWidth: '100%' },
    imageEvidence: { width: 104, gap: t.uiSpacing.xxs },
    linkFrame: { alignSelf: 'flex-start' },
    linkSurface: { minHeight: t.controlHeight.chip, backgroundColor: t.colors.surfaceCode, maxWidth: '100%', borderRadius: t.foundation.radius.capsule, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, paddingHorizontal: t.uiSpacing.sm },
    linkText: { ...planner.typography.meta, color: t.colors.link, fontWeight: '600', flexShrink: 1 },
    footer: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: t.uiSpacing.xs },
    caveatRow: { flexDirection: 'row', alignItems: 'flex-start', gap: t.uiSpacing.xxs, flexShrink: 1 },
    caveatIconFrame: { height: planner.typography.meta.lineHeight, justifyContent: 'center' },
    caveat: { ...planner.typography.meta, color: t.colors.warningText, flexShrink: 1 },
    source: { ...planner.typography.meta, color: t.colors.textMuted, flexShrink: 1 },
    fixFrame: { marginLeft: 'auto', flexShrink: 0 },
    fixSurface: { minHeight: t.hitTarget.min, paddingLeft: t.uiSpacing.sm, borderRadius: t.radius.capsule, justifyContent: 'center' },
    fixText: { ...planner.typography.meta, color: t.colors.textSecondary, textDecorationLine: 'underline' },
    pending: { position: 'absolute', right: t.uiSpacing.sm, bottom: t.uiSpacing.xxs, ...planner.typography.meta, color: t.colors.textMuted },
  });
}
