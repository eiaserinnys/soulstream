import React, { useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { CARD_COMPLETION_UNDO_MS, reportActionParts, type PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';
import { orderedMarkCounts } from '../../../../packages/wire-schema/src/card_item_check';
import { translate as appTranslate } from '../../i18n/appI18n';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { PersistentReportReading } from './PersistentReportReading';
import type { reportStyles } from './persistentReportStyles';
import { UndoCountdownRing } from './UndoCountdownRing';
import type { CardCompletionRecent } from './usePersistentCardCompletion';

export const reportWebProps = (props: Record<string, unknown>) => Platform.OS === 'web' ? props : {};
export function reportTag(entry: PersistentReportEntry) {
  return appTranslate(entry.kind === 'see' ? 'persistent:report.toReview'
    : entry.state === 'answered' ? 'persistent:report.answered' : 'persistent:report.toAnswer');
}
export function PersistentReportUndoRow({ undo, styles }: {
  undo: { label: string; busy: boolean; expiresAt: number; onUndo(): void }; styles: ReturnType<typeof reportStyles>;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  return <View style={styles.undoRow}>
    <Text testID="report-undo-label" style={styles.receivedLabel}>{undo.label}</Text>
    <View style={styles.cancelEdge}><GlassButton testID="report-undo" variant="plain" size="compact" busy={undo.busy}
      accessibilityLabel={translate('persistent:undo')} onPress={undo.onUndo}><View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs }}>
        <UndoCountdownRing key={undo.expiresAt} expiresAt={undo.expiresAt} durationMs={CARD_COMPLETION_UNDO_MS} />
        <Text style={styles.cancelLabel}>{translate('persistent:undo')}</Text>
      </View></GlassButton></View>
  </View>;
}
export function PersistentReportSheet({ entry, index, count, current, compact, showNav, width, styles,
  titleRef, onStep, onExpand, onOption, onDismiss, onCard, onLink, bubble = false, surfaceHeight, busy = false, disabled = false,
  canCancel = false, cancelSent = false, onCancel, onHeight, onInteraction, onReady, expandedContent, cardStatus, onToggleCard,
  acknowledgeLabel, holdAction, undo, cardSurface = false, hidePageIndicator = false, question, onOpenReportWindow }: {
  /** 카드 #1871: 머리줄(report-window-toggle 옆)의 「보고 창 열기」. 카드 장에만 준다. */
  onOpenReportWindow?(): void;
  /** 카드 #1197: 새 질문 장은 본문과 동작 줄을 질문 부품이 그린다. */
  question?: { body: React.ReactNode; actions: React.ReactNode; meta?: React.ReactNode } | null;
  expandedContent?: React.ReactNode; cardStatus?: React.ReactNode; onToggleCard?(): void;
  holdAction?: { label: string; onPress(): void };
  acknowledgeLabel?: string; undo?: Pick<CardCompletionRecent, 'label' | 'expiresAt'> & { busy: boolean; onUndo(): void };
  entry: PersistentReportEntry; index: number; count: number; current: boolean; compact: boolean; showNav: boolean; width?: number;
  cardSurface?: boolean; hidePageIndicator?: boolean;
  styles: ReturnType<typeof reportStyles>; titleRef(node: Text | null): void;
  onStep(by: number): void; onExpand(): void; onOption(option: string): void; onDismiss(): void;
  onCard(number: number): void; onLink(url: string): void;
  bubble?: boolean; surfaceHeight?: number; busy?: boolean; disabled?: boolean; canCancel?: boolean; cancelSent?: boolean; onCancel?(): void;
  onHeight?(height: number): void; onInteraction?(pressed: boolean): void;
  onReady?(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const signature = JSON.stringify([entry.title, entry.context, entry.action, entry.options, entry.card_numbers, compact, Boolean(expandedContent)]);
  const [asked, setAsked] = useState({ signature, reading: 0, foot: 0 });
  if (asked.signature !== signature) setAsked({ signature, reading: 0, foot: 0 });
  const acknowledgeable = entry.kind === 'see' || (entry.kind === 'ask' && entry.options.length === 0 && entry.state === 'open');
  const showPage = !hidePageIndicator && count > 1;
  const hasFooter = !compact && (Boolean(question) || showPage || entry.state === 'answered' || acknowledgeable || entry.options.length > 0 || Boolean(holdAction) || Boolean(undo));
  const measured = useRef<{ reading: number | null; foot: number | null }>({ reading: null, foot: null });
  if (!hasFooter && measured.current.foot !== null) measured.current.foot = null;
  const measure = (part: 'reading' | 'foot', height: number) => {
    measured.current[part] = height;
    // Content size already includes reading padding; footer layout includes
    // its padding. Only bubbles wait for both parts; bands report each measurement.
    if (!bubble || (measured.current.reading !== null && (!hasFooter || measured.current.foot !== null))) {
      onHeight?.((measured.current.reading ?? 0) + (hasFooter || !bubble ? measured.current.foot ?? 0 : 0));
    }
    if (measured.current.reading !== null && (!hasFooter || measured.current.foot !== null)) onReady?.();
    if (entry.state === 'open') setAsked(saved => saved[part] === height ? saved : { ...saved, [part]: height });
  };
  const answer = entry.kind === 'ask' && entry.state === 'answered';
  const page = `${index + 1} / ${count}`;
  const received = <Text testID="report-received" style={styles.todo}><Text style={styles.receivedLabel}>{translate('app-sessions:report.receivedAnswer')}{'  '}</Text>{entry.answer}</Text>;
  const readingPath = !hidePageIndicator && (surfaceHeight !== undefined || bubble || !!expandedContent);
  const expanded = Boolean(expandedContent);
  const headingRowed = Boolean(onToggleCard || onOpenReportWindow);
  const heading = <View style={headingRowed ? styles.headingRow : undefined}>
    <View testID="report-head" style={[styles.heading, headingRowed ? styles.headingContent : undefined]}>
    <Text ref={titleRef} testID="report-title" accessible accessibilityRole="header"
      style={[styles.title, Platform.OS === 'web' ? { outlineStyle: 'solid', outlineWidth: 0 } : undefined, onToggleCard ? { paddingVertical: Math.max(0,
        (t.foundation.iconFrame.compact - t.foundation.typography.cardTitle.lineHeight) / 2) } : undefined]}
      {...reportWebProps({ tabIndex: -1 })}
      {...(onToggleCard ? { onPress: (event?: { stopPropagation?(): void }) => { event?.stopPropagation?.(); onToggleCard(); }, accessibilityRole: 'button' as const,
        accessibilityState: { expanded } } : {})}
      {...(compact && !onToggleCard ? { onPress: (event?: { stopPropagation?(): void }) => { event?.stopPropagation?.(); onExpand(); }, accessibilityHint: translate('app-sessions:report.expandHint'),
        accessibilityActions: [{ name: 'expand', label: translate('cards:expand') }], onAccessibilityAction: onExpand } : {})}>{entry.title}</Text>
    {entry.card_numbers.map(number => <View key={number} style={styles.chipSlot}>
      <CompactTouchTarget testID="report-card-link" surfaceTestID="report-card-pill" accessibilityRole="link"
        accessibilityLabel={translate('persistent:report.openNumberedCard', { number })} frameStyle={styles.chipFrame} surfaceStyle={styles.chipSurface}
        onPressIn={() => onInteraction?.(true)} onPressOut={() => onInteraction?.(false)}
        onPress={event => { event.stopPropagation(); onCard(number); }}>
        <View style={styles.chipContents}><Ionicons name="open-outline" size={t.foundation.typography.meta.fontSize} color={t.colors.link} />
          <Text testID="report-card-number" style={styles.cardNumber}>#{number}</Text></View>
      </CompactTouchTarget>
    </View>)}
    {cardStatus}
    {question?.meta}
    </View>
    {headingRowed ? <View style={[styles.toggleSeat, onOpenReportWindow && onToggleCard ? { flexDirection: 'row', alignItems: 'center' } : null]}>
      {onOpenReportWindow ? <GlassButton testID="report-window-open" iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
        accessibilityLabel={translate('persistent:report.openWindow')} onPress={onOpenReportWindow}>
        <Ionicons name="reader-outline" size={t.iconSize.standard} color={t.colors.textPrimary} />
      </GlassButton> : null}
      {onToggleCard ? <GlassButton testID="report-window-toggle" iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
        accessibilityLabel={translate(expanded ? 'persistent:report.collapse' : 'persistent:report.expand')} accessibilityState={{ expanded }}
        onPress={onToggleCard}>
        <Ionicons name={expanded ? 'contract-outline' : 'expand-outline'} size={t.iconSize.standard} color={t.colors.textPrimary} />
      </GlassButton> : null}
    </View> : null}
  </View>;
  const hasAction = entry.action !== '';
  const todo = hasAction ? <Text testID="report-todo" numberOfLines={compact ? 2 : undefined} style={styles.todo}>
    {reportActionParts(entry.action).map((part, i) => typeof part === 'string' ? part : <Text key={i} testID="report-link"
      accessibilityRole="link" style={styles.link} onPress={event => { event.stopPropagation(); onLink(part.url); }}>{part.label}</Text>)}
  </Text> : null;
  const context = <Text testID="report-context" numberOfLines={compact ? 2 : undefined} style={styles.context} onPress={onToggleCard}>{entry.context}</Text>;
  const frame = <View testID="report-reading"
    onLayout={!readingPath ? event => measure('reading', event.nativeEvent.layout.height + t.uiSpacing.md
      + (compact ? t.uiSpacing.lg + (count > 1 ? t.uiSpacing.sm + t.foundation.typography.meta.lineHeight : 0) : 0)) : undefined}
    style={[styles.reading, !readingPath && answer && !bubble && !compact && asked.reading
      ? { minHeight: Math.max(0, asked.reading - t.uiSpacing.md) } : null]}>
    {!readingPath ? heading : null}{question ? question.body : <>{!compact && (!expandedContent || entry.kind === 'ask') ? context : null}
    {!compact && !expandedContent ? <ReportMarks marks={entry.review_marks} /> : null}
    {answer ? compact ? received : null : hasAction ? todo : compact ? context : null}</>}
    {expandedContent}
  </View>;
  const foot = hasFooter
    ? <View testID="report-footer" style={styles.foot} onLayout={event => measure('foot', event.nativeEvent.layout.height)}>
      {undo ? <PersistentReportUndoRow undo={undo} styles={styles} /> : null}
      {showPage ? <View testID="report-nav-slot" style={[styles.navSlot, !showNav && { width: 'auto', minWidth: t.uiSpacing.xxl,
        height: t.hitTarget.min, justifyContent: 'center' }]}
>
        {!showNav ? <Text testID="report-page" style={styles.count} numberOfLines={1}
          accessible accessibilityRole="adjustable" accessibilityLabel={translate('persistent:report.current')}
          accessibilityValue={{ min: 1, max: count, now: index + 1, text: page }}
          accessibilityActions={[{ name: 'increment', label: translate('persistent:report.next') }, { name: 'decrement', label: translate('persistent:report.previous') }]}
          onAccessibilityAction={event => onStep(event.nativeEvent.actionName === 'increment' ? 1 : -1)}>{page}</Text> : null}
      </View> : null}
      {question ? question.actions : answer ? <View testID="report-received-row" style={[styles.received, { minHeight: t.hitTarget.min }]}>
        {received}{cancelSent ? <View style={styles.cancelStatus}><Text testID="report-cancel-sent" style={styles.cancelLabel}>{translate('app-sessions:report.cancelSent')}</Text></View>
          : canCancel ? <View style={styles.cancelEdge}><GlassButton testID="report-cancel" variant="plain" size="compact"
            disabled={disabled} busy={busy} accessibilityLabel={translate('persistent:report.requestCancel')} onPress={() => onCancel?.()}><Text style={styles.cancelLabel}>{translate('persistent:report.requestCancel')}</Text></GlassButton></View> : null}
      </View> : acknowledgeable || entry.options.length || holdAction ? <View testID="report-actions" style={styles.actions}>
        {(acknowledgeable ? [acknowledgeLabel ?? translate('persistent:thread.acknowledge')] : entry.options).map(option => <GlassButton key={option} variant="paper" size="compact"
          disabled={disabled} busy={busy} accessibilityLabel={option}
          onPress={() => acknowledgeable ? onDismiss() : onOption(option)} style={styles.button}>
          <Text style={styles.buttonLabel}>{option}</Text>
        </GlassButton>)}
        {holdAction ? <GlassButton key={holdAction.label} variant="paper" size="compact" disabled={disabled} busy={busy}
          accessibilityLabel={holdAction.label} onPress={holdAction.onPress} style={styles.button}>
          <Text style={styles.buttonLabel}>{holdAction.label}</Text>
        </GlassButton> : null}
      </View> : null}
    </View> : null;
  return <Pressable testID={`report-sheet-${entry.key}`} accessible={false}
    aria-hidden={!current} accessibilityElementsHidden={!current} importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}
    accessibilityLabel={`${!hidePageIndicator && count > 1 ? `${page}, ` : ''}${reportTag(entry)}, ${entry.title}`}
    onPress={compact ? onExpand : undefined} onTouchStart={() => onInteraction?.(true)} onTouchEnd={() => onInteraction?.(false)}
    onTouchCancel={() => onInteraction?.(false)} {...reportWebProps({ inert: !current, tabIndex: -1, role: 'group' })}
    style={[styles.sheet, cardSurface ? [styles.deck, { flexGrow: 0, flexShrink: 0 }] : null, { width: width ?? '100%', minWidth: t.hitTarget.min, minHeight: t.hitTarget.min },
      surfaceHeight !== undefined ? { height: surfaceHeight } : null, !compact && styles.resting]}>
    {readingPath ? <PersistentReportReading current={current} styles={styles} header={heading}
      contentMinHeight={answer && !bubble && !compact && asked.reading ? asked.reading : undefined}
      onHeight={height => measure('reading', height)}>{frame}</PersistentReportReading>
      : <View style={[styles.body, compact ? styles.compact : null, { flexGrow: 1 }]}>{frame}
        {compact && showPage ? <Text testID="report-page" style={styles.page} accessible accessibilityRole="adjustable" accessibilityLabel={translate('persistent:report.current')}
          accessibilityValue={{ min: 1, max: count, now: index + 1, text: page }}
          accessibilityActions={[{ name: 'increment', label: translate('persistent:report.next') }, { name: 'decrement', label: translate('persistent:report.previous') }]}
          onAccessibilityAction={event => onStep(event.nativeEvent.actionName === 'increment' ? 1 : -1)}>{page}</Text> : null}
      </View>}
    {foot}
  </Pressable>;
}

function ReportMarks({ marks }: { marks: PersistentReportEntry['review_marks'] }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const counts = orderedMarkCounts(marks);
  if (!counts.length) return null;
  const parts = counts.map(({ kind, count }) => `${translate(`cards:marks.${kind}`)} ${count}`);
  const meta = t.foundation.typography.meta;
  return <View testID="report-marks" accessible accessibilityLabel={translate('persistent:report.marks', { list: parts.join(', ') })}
    style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: t.uiSpacing.md, rowGap: t.uiSpacing.xxs }}>
    <Ionicons name="eye-outline" size={t.iconSize.compact} color={t.colors.textSecondary} style={{ marginRight: t.uiSpacing.xs - t.uiSpacing.md }} />
    {counts.map(({ kind }, index) => <Text key={kind} style={{ ...meta, color: kind === 'test_weakening' ? t.colors.statusError : t.colors.textSecondary,
      fontWeight: kind === 'test_weakening' ? '700' : meta.fontWeight, fontVariant: ['tabular-nums'] }}>{parts[index]}</Text>)}
  </View>;
}
