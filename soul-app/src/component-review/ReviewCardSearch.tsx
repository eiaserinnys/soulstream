import { useState } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { CardSearchRow } from '../components/search/CardSearchRow';
import { SearchCardPreview } from '../components/search/SearchCardPreview';
import { SearchScopeSegment } from '../components/search/SearchScopeSegment';
import { useTokens } from '../theme';
import type { CardSearchHit, SearchScope } from '../../../packages/search-contract/src/search_model';

const hit: CardSearchHit = {
  id: 'review-card', number: 42, title: 'Prepare the search rollout',
  folderId: 'review-folder', folderName: 'Improve Soulstream', status: 'running',
  archived: false, now: { text: 'Checking the release on each device' },
  assigneeKind: null, assigneeAgentId: null, assigneeSessionId: null,
  updatedAt: '2026-12-30T00:00:00Z',
  matchSource: 'notes', exactNumberPin: false,
  snippet: 'The search rollout includes title and note matches, plus opening cards by number.',
};
const reference: CardSearchHit = {
  ...hit, id: 'review-reference', number: 57, title: 'Document the keyboard shortcuts',
  status: 'done', archived: true, snippet: 'See #42 for the search rollout.',
};

export function ReviewCardSearch() {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const { width } = useWindowDimensions();
  const [scope, setScope] = useState<SearchScope>('all');
  const [selected, setSelected] = useState(hit);
  const [opened, setOpened] = useState<number | null>(null);
  const split = width >= 760;
  return (
    <View testID="card-search-review" style={{ flex: 1, padding: t.spacing.md, gap: t.spacing.sm, backgroundColor: t.colors.background }}>
      <View style={{ flex: 1, flexDirection: split ? 'row' : 'column', gap: t.spacing.md }}>
        <View style={{ flex: split ? 1 : undefined, gap: t.spacing.sm }}>
          <SearchScopeSegment value={scope} onChange={setScope} />
          {(scope === 'all' || scope === 'cards') && [hit, reference].map((item) => (
            <CardSearchRow key={item.id} hit={item} query="search" selected={item.id === selected.id}
              onPress={() => { setSelected(item); setOpened(null); }} />
          ))}
        </View>
        {(scope === 'all' || scope === 'cards') && <View style={{ flex: 1 }}>
          <SearchCardPreview hit={selected} query="search" onOpen={() => setOpened(selected.number)} />
          {opened !== null && <Text accessibilityLiveRegion="polite"
            style={{ ...t.foundation.typography.meta, color: t.colors.textPrimary }}>
            {translate('app-sessions:search.openCard')} #{opened}
          </Text>}
        </View>}
      </View>
    </View>
  );
}
