import { useTranslation } from 'react-i18next';
import { ScrollView, Text, View } from 'react-native';
import { GlassButton } from '../GlassSurface';
import { SearchMarkedText } from '../chat/searchHighlight';
import { useTokens } from '../../theme';
import { formatShortRelativeTime } from '../../lib/relative-time';
import { CardSearchStatus } from './CardSearchRow';
import type { CardSearchHit } from '../../../../packages/search-contract/src/search_model';

export function SearchCardPreview({ hit, query, onOpen }: {
  hit: CardSearchHit;
  query: string;
  onOpen(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const text = { ...t.foundation.typography.body, color: t.colors.textPrimary };
  const now = hit.now?.ask || hit.now?.text;
  return (
    <ScrollView testID="search-card-preview" contentContainerStyle={{ padding: t.spacing.md, gap: t.spacing.sm }}>
      <SearchMarkedText text={hit.number === null ? hit.title : `#${hit.number} · ${hit.title}`}
        query={query} style={{ ...t.foundation.typography.cardTitle, color: t.colors.textPrimary }} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.spacing.xs }}>
        <CardSearchStatus hit={hit} />
        {hit.archived && <Text style={text}>{translate('cards:archived')}</Text>}
        <Text style={text}>{hit.folderName}</Text>
        <Text style={text}>{formatShortRelativeTime(hit.updatedAt)}</Text>
      </View>
      {!!hit.snippet && hit.matchSource !== 'title' && <>
        <Text style={text}>{translate(`app-sessions:search.cardSource.${hit.matchSource}`)}</Text>
        <SearchMarkedText text={hit.snippet} query={query} style={text} selectable />
      </>}
      {!!now && now !== hit.snippet && <Text style={text}>{now}</Text>}
      <GlassButton accessibilityLabel={translate('app-sessions:search.openCard')}
        variant="primary" onPress={onOpen} style={{ alignSelf: 'flex-start' }}
        contentStyle={{ minHeight: t.hitTarget.min, paddingHorizontal: t.spacing.md }}>
        {({ contentColor }) => <Text style={{ ...text, color: contentColor }}>{translate('app-sessions:search.openCard')}</Text>}
      </GlassButton>
    </ScrollView>
  );
}
