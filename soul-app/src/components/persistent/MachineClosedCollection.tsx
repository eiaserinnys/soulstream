import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { PersistentReportEntry, PersistentReportMachineClosed } from '../../../../packages/wire-schema/src/persistent_report';
import { machineClosedEntry } from '../../../../packages/wire-schema/src/card_item_check';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { PlannerSectionHeader } from '../planner/PlannerSectionHeader';
import type { reportStyles } from './persistentReportStyles';

export function MachineClosedCollection({ cards, expanded, onToggle, styles, renderCard, onOpen, onCard, separated, onHeight }: {
  cards: readonly PersistentReportMachineClosed[]; expanded: boolean; onToggle(): void;
  separated: boolean; onHeight?(height: number): void;
  styles: ReturnType<typeof reportStyles>;
  renderCard?(entry: PersistentReportEntry): React.ReactNode; onOpen?(entry: PersistentReportEntry): void; onCard(number: number): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const [openId, setOpenId] = useState<string | null>(null);
  if (!cards.length) return null;
  const count = cards.length;
  return <View testID="report-machine-closed" style={expanded ? { flexShrink: 1, minHeight: 0 } : null} onLayout={event => onHeight?.(event.nativeEvent.layout.height)}>
    {expanded ? <ScrollView testID="report-machine-closed-list" style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={local(t).list}
      showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      {cards.map(card => {
        const entry = machineClosedEntry(card);
        const number = card.card_number;
        const open = openId === card.card_id && Boolean(renderCard);
        const toggle = renderCard ? () => setOpenId(open ? null : card.card_id) : onOpen ? () => onOpen(entry) : undefined;
        return <View key={card.card_id} testID={`report-machine-closed-${number ?? card.card_id}`} style={styles.reading}>
          <View style={styles.headingRow}>
            <View style={[styles.heading, styles.headingContent]}>
              <Text accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={toggle} lineBreakStrategyIOS="hangul-word"
                style={[styles.title, { paddingVertical: Math.max(0, (t.foundation.iconFrame.compact - t.foundation.typography.cardTitle.lineHeight) / 2) }]}>{card.title}</Text>
              {number === null ? null : <View style={styles.chipSlot}>
                <CompactTouchTarget accessibilityRole="link" accessibilityLabel={translate('persistent:report.openNumberedCard', { number })}
                  frameStyle={styles.chipFrame} surfaceStyle={styles.chipSurface} onPress={() => onCard(number)}>
                  <View style={styles.chipContents}><Ionicons name="open-outline" size={t.foundation.typography.meta.fontSize} color={t.colors.link} />
                    <Text style={styles.cardNumber}>#{number}</Text></View>
                </CompactTouchTarget>
              </View>}
            </View>
            {toggle ? <View style={styles.toggleSeat}>
              <GlassButton iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
                accessibilityLabel={translate(open ? 'persistent:report.collapse' : 'persistent:report.expand')} accessibilityState={{ expanded: open }} onPress={toggle}>
                <Ionicons name={open ? 'contract-outline' : 'expand-outline'} size={t.iconSize.standard} color={t.colors.textPrimary} />
              </GlassButton>
            </View> : null}
          </View>
          {!open && card.summary ? <Text style={styles.context} onPress={toggle} lineBreakStrategyIOS="hangul-word">{card.summary}</Text> : null}
          {open ? renderCard?.(entry) : null}
        </View>;
      })}
    </ScrollView> : null}
    <View style={[local(t).head, (separated || expanded) && local(t).line]}>
      <PlannerSectionHeader testID="report-machine-closed-toggle" variant="compact" confirmedIndicator indicatorIcon="hardware-chip-outline"
        title={`${translate('persistent:machineClosed.title')} ${translate('cards:count', { count })}`}
        expanded={expanded} onToggle={onToggle} />
    </View>
  </View>;
}

function local(t: ReturnType<typeof useTokens>) {
  const iconOverhang = (t.hitTarget.min - t.iconSize.compact) / 2;
  return {
    list: { paddingHorizontal: t.uiSpacing.lg, paddingTop: t.uiSpacing.md, paddingBottom: t.uiSpacing.lg, gap: t.uiSpacing.lg },
    head: { paddingLeft: t.uiSpacing.lg - iconOverhang, paddingRight: t.uiSpacing.lg - iconOverhang, ...(Platform.OS === 'web' ? { userSelect: 'none' as const } : null) },
    line: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.persistentSession.line },
  };
}
