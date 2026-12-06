import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import { AutomaticRefreshSlot } from '../AutomaticRefreshIndicator';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import type { ApiClient } from '../../api/client';
import { useCardList } from '../../hooks/useCardList';
import { useCompletedCards } from '../../hooks/useCompletedCards';
import { useDeviceType, useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import Ionicons from '@expo/vector-icons/Ionicons';
import { LiquidGlassButton } from '../LiquidGlassButton';
import { AppModalSurface } from '../AppModalSurface';
import { CardBoard } from './CardBoard';
import { CompletedCardsToggle } from './CompletedCardsToggle';
import { PlannerSectionHeader } from './PlannerSectionHeader';
import { CardCreateSheet } from './CardCreateSheet';
import type { BoardPosition } from '../../lib/card-board-layout';
import { useUIStore } from '../../store/uiStore';
import { FolderWorkspaceReadOverlay } from './FolderWorkspaceReadOverlay';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDuoSideBand } from '../../navigation/duoSideBand';
import { useRegisterDuoRailOverride } from '../../navigation/phoneRailActions';
import { DuoRailOverride } from '../navigation/DuoRailOverride';
import { PanelHeaderGroup, usePanelHeaderButtonProps } from '../split/TabletPaneHeader';

export interface FolderCardDisplay { includeCompleted: boolean; onChange(value: boolean): void; }
export interface CardBoardWorkspaceHandle { openCreate(): void; openExpanded(): void; }

/** The native phone and tablet headers share the same board controls. */
export function CardBoardHeaderActions({ cardDisplay, refreshing, onCreate, onExpand, compact = false, overflowOpen = false, onToggleOverflow, slotTestID, panelHeader = false }: {
  cardDisplay: FolderCardDisplay; refreshing: boolean; onCreate(): void; onExpand?(): void;
  compact?: boolean; overflowOpen?: boolean; onToggleOverflow?(): void; slotTestID?: string; panelHeader?: boolean;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const headerButton = usePanelHeaderButtonProps();
  const button = panelHeader ? headerButton : { iconOnly: true, borderRadius: t.foundation.radius.capsule };
  const content = <>
    <AutomaticRefreshSlot active={refreshing} testID={slotTestID} indicatorTestID="card-board-auto-progress" />
    {compact ? <LiquidGlassButton {...button} testID="board-header-overflow-button"
      accessibilityLabel={translate('app-cards:board.menu')} accessibilityState={{ expanded: overflowOpen }} onPress={() => onToggleOverflow?.()}>
      <Ionicons name="ellipsis-horizontal" size={t.iconSize.standard} color={t.colors.textPrimary} />
    </LiquidGlassButton> : <>
      <LiquidGlassButton {...button} accessibilityLabel={translate('app-shell:phoneCardHome.addDraftCard')} onPress={onCreate}>
        <Ionicons name="add-outline" size={t.iconSize.standard} color={t.colors.textPrimary} />
      </LiquidGlassButton>
      <CompletedCardsToggle {...cardDisplay} panelHeader={panelHeader} />
      {onExpand ? <LiquidGlassButton {...button} accessibilityLabel={translate('cards:expandBoard')} onPress={onExpand}>
        <Ionicons name="expand-outline" size={t.iconSize.standard} color={t.colors.textPrimary} />
      </LiquidGlassButton> : null}
    </>}
  </>;
  return panelHeader ? <PanelHeaderGroup>{content}</PanelHeaderGroup> : <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>{content}</View>;
}

/** Workspace owns scope and restore snapshots, including across native Modal remounts. */
export const CardBoardWorkspace = forwardRef<CardBoardWorkspaceHandle, {
  api: ApiClient | null; folderId?: string; title?: string; cardDisplay: FolderCardDisplay; onOpen(id: string): void; externalHeader?: boolean; reserveHomeComposerSpace?: boolean; onExpandedClose?(): void; railOverlayWidth?: number;
  onAutoRefreshChange?(refreshing: boolean): void;
}>(function CardBoardWorkspace({ api, folderId, title, cardDisplay, onOpen, externalHeader = false, reserveHomeComposerSpace = false, onExpandedClose, railOverlayWidth = 0, onAutoRefreshChange }, ref) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const duo = useDuoSideBand();
  const insets = useSafeAreaInsets();
  const phone = useDeviceType() === 'phone';
  const { cards, loading, error, refresh } = useCardList(api, folderId);
  const completed=useCompletedCards(api,folderId,cardDisplay.includeCompleted);
  // 보일 카드가 하나도 없을 때만 보드 가운데 부품을 세운다. 완료 카드가 먼저 와 있으면
  // 활성 목록이 아직 없어도 그 카드 위에 스피너를 겹치지 않는다.
  const visibleCards = cards.length + (cardDisplay.includeCompleted ? completed.cards.length : 0);
  const firstLoading = loading && visibleCards === 0;
  const activePending = loading && cards.length === 0;
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<BoardPosition | null>(null);
  const autoRefreshing = loading && !firstLoading;
  useEffect(() => { onAutoRefreshChange?.(autoRefreshing && !expanded); }, [onAutoRefreshChange, autoRefreshing, expanded]);
  useEffect(() => () => onAutoRefreshChange?.(false), [onAutoRefreshChange]);
  const position = useRef<BoardPosition>({ x: 0, lanes: {} });
  const detailVisible = useUIStore(state => state.folderOverlayVisible);
  const detailFocus = useRef<{ focus(options?: { preventScroll?: boolean }): void; isConnected?: boolean } | null>(null);
  const nativeDetailFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!expanded || phone) return;
    useUIStore.getState().setCardBoardExpanded(true);
    return () => {
      useUIStore.getState().closeFolderOverlay();
      useUIStore.getState().setCardBoardExpanded(false);
    };
  }, [Boolean(expanded), folderId, phone]);
  useEffect(() => {
    if (!detailVisible && detailFocus.current) {
      if (detailFocus.current.isConnected) detailFocus.current.focus({ preventScroll: true });
      detailFocus.current = null;
    }
    if (!detailVisible && nativeDetailFocus.current !== null) {
      AccessibilityInfo.setAccessibilityFocus(nativeDetailFocus.current);
      nativeDetailFocus.current = null;
    }
  }, [detailVisible]);
  // Changing scope releases the sheet host before rendering the next folder.
  useEffect(() => { setExpanded(null); }, [folderId]);
  useImperativeHandle(ref, () => ({ openCreate: () => setAdding(true),
    openExpanded: () => setExpanded({ ...position.current, lanes: { ...position.current.lanes } }) }), []);
  const closeExpanded = () => { setExpanded(null); onExpandedClose?.(); };
  useRegisterDuoRailOverride('expanded-board', duo && !!expanded, [
    { id: 'close', label: translate('app-cards:board.closeExpanded'), icon: 'close-outline', onPress: closeExpanded },
    { id: 'create', label: translate('app-shell:phoneCardHome.addDraftCard'), icon: 'add-outline', onPress: () => setAdding(true) },
    { id: 'completed', label: translate('cards:hideCompletedAndCancelled'), menuLabel: translate(cardDisplay.includeCompleted ? 'app-shell:phoneCardHome.hideCompletedCards' : 'app-shell:phoneCardHome.showCompletedCards'), icon: cardDisplay.includeCompleted ? 'eye-outline' : 'eye-off-outline', selected: !cardDisplay.includeCompleted, onPress: () => cardDisplay.onChange(!cardDisplay.includeCompleted) },
  ]);
  const completedCount = completed.cards.length;
  const board = (initialPosition: BoardPosition = position.current, expandedBoard = false) => <CardBoard api={api} cards={[...cards.filter(card=>card.status!=='done'),...completed.cards]} phone={expandedBoard ? phone : true} completed={completed} firstLoading={firstLoading} activePending={activePending}
    expandedTablet={expandedBoard && !phone} alignTablet={!phone} outerPadding={!expandedBoard && !phone ? t.tabletShell.header.paddingHorizontal - t.uiSpacing.sm : undefined}
    railOverlayWidth={expandedBoard ? 0 : railOverlayWidth}
    reserveHomeComposerSpace={!expandedBoard && reserveHomeComposerSpace}
    includeCompleted={cardDisplay.includeCompleted} hideEmptyLanes={!expandedBoard} initialPosition={initialPosition}
    onPositionChange={(next) => { position.current = next; }}
    onOpen={(id, target) => {
      if (expandedBoard && phone) closeExpanded();
      if (expandedBoard && !phone && typeof document !== 'undefined') detailFocus.current = document.activeElement as HTMLElement;
      if (expandedBoard && !phone && Platform.OS !== 'web' && target !== undefined) nativeDetailFocus.current = target;
      onOpen(id);
    }} />;
  const heading = (expandedBoard = false) => {
    // 제목을 넘긴 호출지(세로 검색 머리의 카드 보드)만 폴더 이름을 한 줄 말줄임으로
    // 단추 셋과 같은 줄에 둔다. 확대 보드와 제목 없는 호출지는 지금 그대로다.
    const titled = !expandedBoard && title !== undefined;
    const headingTitle = !expandedBoard && title !== undefined
      ? title
      : translate(folderId ? 'app-cards:board.currentFolderTitle' : 'app-cards:board.allTitle');
    return <View style={{ paddingHorizontal: expandedBoard && !phone ? 0 : phone ? t.cardLayout.padding : t.tabletShell.header.paddingHorizontal, flexDirection: 'row', alignItems: 'center', flexWrap: titled ? 'nowrap' : 'wrap', gap: t.uiSpacing.sm }}>
    <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
      <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}><PlannerSectionHeader testID="card-board-heading-title" variant={titled ? 'board' : 'default'} title={headingTitle} /></View>
      <AutomaticRefreshSlot active={autoRefreshing && (expandedBoard || !expanded)} testID={expandedBoard ? 'card-board-expanded-refresh-slot' : 'card-board-refresh-slot'} indicatorTestID={expandedBoard ? 'card-board-expanded-auto-progress' : 'card-board-auto-progress'} />
    </View>
    {!(duo && expandedBoard) ? <><LiquidGlassButton iconOnly borderRadius={t.foundation.radius.capsule} testID="card-board-create"
      surfaceTestID="card-board-create-visual" accessibilityLabel={translate('app-shell:phoneCardHome.addDraftCard')} onPress={() => setAdding(true)}>
      <Ionicons name="add-outline" size={t.iconSize.standard} color={t.colors.textPrimary} />
    </LiquidGlassButton>
    <CompletedCardsToggle includeCompleted={cardDisplay.includeCompleted} completedCount={completedCount} onChange={cardDisplay.onChange} />
    {!phone ? <LiquidGlassButton iconOnly borderRadius={t.foundation.radius.capsule} accessibilityLabel={translate(expanded ? 'app-cards:board.closeExpanded' : 'cards:expandBoard')} onPress={() => expanded ? closeExpanded() : setExpanded({ ...position.current, lanes: { ...position.current.lanes } })}>
      <Ionicons name={expanded ? 'close-outline' : 'expand-outline'} size={t.iconSize.standard} color={t.colors.textPrimary} />
    </LiquidGlassButton> : null}</> : null}
  </View>;
  };
  return <View testID="card-board-workspace" style={{ flex: 1, position: 'relative', paddingHorizontal: 0, paddingTop: t.uiSpacing.sm, paddingBottom: t.cardLayout.padding, gap: t.uiSpacing.md }}>
    {externalHeader ? null : heading()}
    {error ? <View style={{ gap: t.uiSpacing.sm, paddingRight: railOverlayWidth }}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.error }}>{error}</Text>
      <GlassButton accessibilityLabel={translate('app-cards:board.reload')} onPress={refresh}><Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('cards:retry')}</Text></GlassButton>
    </View> : null}
    {board()}
    {adding ? <CardCreateSheet api={api} folderId={folderId} onClose={() => setAdding(false)} /> : null}
    {expanded ? <AppModalSurface visible modalId="modal_card_detail" sideBand={duo ? <DuoRailOverride /> : undefined} sideBandWidth={duo ? insets.right : 0} {...(phone
      ? { variant: 'expanded' as const, presentationStyle: 'pageSheet' as const }
      : { variant: 'board' as const })} onRequestClose={() => {
      if (useUIStore.getState().folderOverlayVisible) useUIStore.getState().closeFolderOverlay();
      else closeExpanded();
    }}>
      <GestureHandlerRootView style={{ flex: 1 }}><View testID="card-board-expanded" style={{ flex: 1, position: 'relative', paddingHorizontal: t.cardLayout.padding, paddingTop: t.uiSpacing.sm, paddingBottom: t.cardLayout.padding, gap: t.uiSpacing.md }}>
        <View style={{ flex: 1, gap: t.uiSpacing.md }} pointerEvents={detailVisible ? 'none' : 'auto'} accessibilityElementsHidden={detailVisible} importantForAccessibility={detailVisible ? 'no-hide-descendants' : 'auto'}>
          {heading(true)}{board(expanded, true)}
        </View>
        <FolderWorkspaceReadOverlay host="board" />
      </View></GestureHandlerRootView>
    </AppModalSurface> : null}
  </View>;
});
