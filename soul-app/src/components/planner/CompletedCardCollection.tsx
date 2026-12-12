import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList,Text,View,useWindowDimensions } from 'react-native';
import type { ApiClient } from '../../api/client';
import type { CardDto } from '../../api/cardTypes';
import type { CompletedBrowser } from '../../hooks/useCompletedCards';
import { useTokens } from '../../theme';
import { createPostItRoles } from '../../theme/postItRoles';
import { completedGridLayout } from '../../../../packages/soul-ui/src/cards/completed-cards';
import { CompletedCardFilters } from './CompletedCardFilters';
import { PlannerSectionHeader } from './PlannerSectionHeader';
import { PostItCard } from './PostItCard';
import { FrameLoading } from '../FrameLoading';
export function CompletedCardCollection({api,browser,onOpen}:{api:ApiClient|null;browser:CompletedBrowser;onOpen(id:string):void}) {
  const {t:translate}=useTranslation();
  const t=useTokens(),paper=createPostItRoles(t,'compact'),window=useWindowDimensions();
  const [width,setWidth]=useState(window.width);
  const columns=completedGridLayout(width,paper.width,paper.gap,t.uiSpacing.sm).columns;
  const list=useRef<FlatList<CardDto>>(null);
  useEffect(()=>{list.current?.scrollToOffset({offset:0,animated:false});},[browser.resetKey]);
  return <View testID="completed-card-collection" onLayout={event=>setWidth(event.nativeEvent.layout.width)} style={{gap:t.uiSpacing.sm}}>
    <PlannerSectionHeader variant="board" title={translate('cards:status.done')} count={browser.cards.length} countText={translate('cards:shownCount',{count:browser.cards.length})}/>
    <CompletedCardFilters browser={browser}/>
    <FlatList ref={list} key={columns} data={browser.cards} numColumns={columns} keyExtractor={card=>card.id}
      style={{height:Math.min(window.height,paper.height*2+paper.gap)}} contentContainerStyle={{flexGrow:1,paddingHorizontal:t.uiSpacing.sm,paddingVertical:t.uiSpacing.xs}}
      columnWrapperStyle={columns>1?{gap:paper.gap}:undefined} initialNumToRender={columns*2} maxToRenderPerBatch={columns*2} windowSize={5}
      renderItem={({item})=><View style={{width:paper.width,marginBottom:paper.gap}}><PostItCard api={api} card={item} variant="compact" onOpen={()=>onOpen(item.id)}/></View>}
      showsVerticalScrollIndicator={false} onEndReached={browser.loadMore} onEndReachedThreshold={0.5}
      ListEmptyComponent={browser.loading?<FrameLoading testID="completed-card-collection-loading" accessibilityLabel={translate('ui:common.loading')}/>:browser.error?null:<Text style={{...t.foundation.typography.body,color:t.colors.textSecondary}}>{translate('cards:noCompletedCards')}</Text>}/>
  </View>;
}
