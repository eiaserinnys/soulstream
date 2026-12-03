import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { cardBoardStatusLabel } from '../../../../packages/soul-ui/src/lib/card-board-status-labels';
import type { CardDto } from '../../api/cardTypes';
import { translateShared } from '../../i18n/appI18n';
import { formatRelativeTime } from '../../lib/relative-time';
import { useTokens } from '../../theme';
import { cardDeskNotice } from '../cardDesk/cardDeskNotice';

export function PersistentCardNotice({ cards, unreadIds, onOpenCard }: {
  cards: readonly CardDto[]; unreadIds: ReadonlySet<string>; onOpenCard(id: string): void;
}) {
  const { t: translate, i18n } = useTranslation();
  const t = useTokens();
  const { count, latest, openId } = cardDeskNotice(cards, unreadIds);
  const situation = latest?.now?.turn === 'user' && latest.now.ask?.trim() ? latest.now.ask : latest?.now?.text ?? '';
  return <Pressable testID="persistent-card-notice" accessibilityRole="button" disabled={!openId}
    onPress={() => { if (openId) onOpenCard(openId); }} style={{ backgroundColor: t.persistentSession.panel,
      borderWidth: StyleSheet.hairlineWidth, borderColor: t.persistentSession.line, borderRadius: t.radius.root,
      minHeight: t.hitTarget.min, width: '100%', padding: t.uiSpacing.lg, gap: t.uiSpacing.sm }}>
    {!openId ? <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('persistent:notice.empty')}</Text> : <>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: t.uiSpacing.sm }}>
        <Text style={{ ...t.foundation.typography.cardTitle, color: t.colors.textPrimary }}>{count ? translate('persistent:notice.count', { count, number: new Intl.NumberFormat(i18n.language).format(count) }) : translate('persistent:notice.none')}</Text>
        <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{latest ? formatRelativeTime(latest.statusChangedAt ?? latest.updatedAt) : translate('persistent:notice.allSeen')}</Text>
      </View>
      {latest ? <>
        <Text numberOfLines={1} style={{ ...t.foundation.typography.cardTitle, color: t.colors.textPrimary }}>{latest.number == null ? latest.title : `#${latest.number} ${latest.title}`}</Text>
        <Text numberOfLines={2} style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{[translate('persistent:notice.changed', { status: cardBoardStatusLabel(latest.status, translateShared) }), situation].filter(Boolean).join(' ')}</Text>
        <Text numberOfLines={2} style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{translate('persistent:notice.hint')}</Text>
      </> : <Text numberOfLines={2} style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{translate('persistent:notice.noneDetail')}</Text>}
    </>}
  </Pressable>;
}
