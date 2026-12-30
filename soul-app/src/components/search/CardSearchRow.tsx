import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { AppGlassCard } from '../AppGlassCard';
import { StatusChip } from '../StatusChip';
import { SearchMarkedText } from '../chat/searchHighlight';
import { useTokens } from '../../theme';
import { formatShortRelativeTime } from '../../lib/relative-time';
import type { CardSearchHit } from '../../../../packages/search-contract/src/search_model';

export function CardSearchRow({ hit, query, showFolder = true, selected, onPress }: {
  hit: CardSearchHit;
  query: string;
  showFolder?: boolean;
  selected?: boolean;
  onPress(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const primary = { ...t.foundation.typography.cardTitle, color: t.colors.textPrimary };
  const secondary = { ...t.foundation.typography.meta, color: t.colors.textSecondary };
  const time = formatShortRelativeTime(hit.updatedAt);
  return (
    <AppGlassCard role="glassCard" style={selected ? { borderWidth: 1, borderColor: t.colors.accent } : undefined}>
      <Pressable testID={`card-search-row-${hit.id}`} accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
        style={{ minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, padding: t.spacing.md, gap: t.spacing.xs }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs }}>
          <Ionicons name="checkbox-outline" color={t.colors.textSecondary} size={t.iconSize.compact} />
          {hit.number !== null && <SearchMarkedText text={`#${hit.number}`} query={query} style={secondary} />}
          <SearchMarkedText text={hit.title} query={query}
            style={{ ...primary, flex: 1, fontWeight: '600' }} numberOfLines={1} />
          <CardSearchStatus hit={hit} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs }}>
          <Text numberOfLines={1} style={{ ...secondary, flex: 1 }}>{showFolder ? hit.folderName : ''}</Text>
          {hit.archived && <Text style={secondary}>{translate('cards:archived')}</Text>}
          {!!time && <Text style={secondary}>{time}</Text>}
        </View>
        {!!hit.snippet && hit.matchSource !== 'title' && (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.spacing.xs }}>
            <Text style={secondary}>{translate(`app-sessions:search.cardSource.${hit.matchSource}`)}</Text>
            <SearchMarkedText text={hit.snippet} query={query} style={{ ...t.foundation.typography.body, color: t.colors.textSecondary, flex: 1 }} numberOfLines={2} />
          </View>
        )}
      </Pressable>
    </AppGlassCard>
  );
}

export function CardSearchStatus({ hit }: { hit: CardSearchHit }) {
  const { t: translate } = useTranslation();
  const { colors } = useTokens();
  const attention = hit.status === 'blocked' || hit.status === 'review';
  const color = hit.status === 'running' ? colors.successText
    : attention ? colors.warningText : colors.textSecondary;
  return <StatusChip
    label={translate(`cards:status.${hit.status}`, { defaultValue: hit.status })}
    color={color} tint={color}
  />;
}
