import { Text,TextInput,View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { completedPeriodLabel,completedPeriods,type CompletedPeriod } from '../../../../packages/soul-ui/src/cards/completed-cards';
import { translateShared } from '../../i18n/appI18n';
import { useTokens } from '../../theme';
import type { CompletedBrowser } from '../../hooks/useCompletedCards';
import { GlassButton } from '../GlassSurface';
import { SettingsSegmentedControl } from '../settings/SettingsSegmentedControl';
import { SessionSearchField } from '../search/SessionSearchField';
import { cardStyles } from './Card.styles';
export function CompletedCardFilters({browser}:{browser:CompletedBrowser}) {
  const {t:translate}=useTranslation();
  const t=useTokens(),styles=cardStyles(t);
  const periods=completedPeriods.map(option=>({value:option.value,label:completedPeriodLabel(option,translateShared)}));
  return <View style={{gap:t.uiSpacing.sm}}>
    <SettingsSegmentedControl<CompletedPeriod> evenRows id="completed-period" value={browser.period} options={periods} onChange={browser.setPeriod}/>
    {browser.period==='custom'?<View style={{flexDirection:'row',gap:t.uiSpacing.sm}}>
      <TextInput accessibilityLabel={translate('cards:completedFrom')} placeholder={translate('app-cards:completed.startPlaceholder')} value={browser.start} onChangeText={browser.setStart} style={[styles.input,{flex:1,minWidth:0}]} autoCorrect={false}/>
      <TextInput accessibilityLabel={translate('cards:completedTo')} placeholder={translate('app-cards:completed.endPlaceholder')} value={browser.end} onChangeText={browser.setEnd} style={[styles.input,{flex:1,minWidth:0}]} autoCorrect={false}/>
    </View>:null}
    <SessionSearchField placeholder={translate('cards:searchCompleted')} accessibilityLabel={translate('cards:searchCompleted')} value={browser.search} onChangeText={browser.setSearch} testID="completed-search"/>
    {browser.error?<Text testID="completed-error" accessibilityRole="alert" style={styles.error}>{browser.error}</Text>:null}
    {/* 보드 조회 실패와 같은 단추를 글 폭으로 둔다. 조회 중에는 busy로 끄되 초점은 남긴다. 범위 안내는 다시 받아도 고쳐지지 않으니 단추가 없다. */}
    {browser.error&&!browser.invalidRange?<GlassButton accessibilityLabel={translate('app-cards:completed.reload')} style={{alignSelf:'flex-start'}} busy={browser.loading} onPress={browser.retry}>
      <Text style={{...t.foundation.typography.body,color:t.colors.textPrimary}}>{translate('cards:retry')}</Text>
    </GlassButton>:null}
  </View>;
}
