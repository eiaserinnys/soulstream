import { useTranslation } from 'react-i18next';
import React, { useEffect, useRef } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type ModalProps,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { DESIGN_HIT_TARGET, DESIGN_SPACING, useTokens } from '../theme';
import {
  createSurfaceRoles,
  MODAL_BACKDROP_COLOR,
  type SurfaceRoleName,
} from '../theme/surfaceRoles';
import { AppGlassCard } from './AppGlassCard';
import { TabletSafeAreaFrame } from './split/TabletSafeAreaFrame';
import { recordModalVisibility } from '../lib/session-diagnostics-api';
import type { ModalDiagnosticSource } from '../lib/session-diagnostics-core';
import { GlassSurfaceBoundary } from './GlassSurface';
import { DuoTopBandMainContext } from '../navigation/tabContract';

const SUPPORTED_MODAL_ORIENTATIONS: NonNullable<ModalProps['supportedOrientations']> = [
  'portrait',
  'portrait-upside-down',
  'landscape-left',
  'landscape-right',
];

type NativeSheetPresentationStyle = Extract<
  NonNullable<ModalProps['presentationStyle']>,
  'pageSheet' | 'formSheet'
>;

export type AppModalPopoverAnchor = {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 창이 연 칸의 안쪽 바닥. 주면 창 높이를 이 선 안으로 줄인다. */
  maxBottom?: number;
};

const POPOVER_WIDTH = 360;
const POPOVER_MAX_WIDTH_RATIO = 0.92;
const POPOVER_MAX_HEIGHT_RATIO = 0.78;
/** 창 바깥 끝이 칸 시작선보다 나가야 하는 값. 창 곡률 24가 같은 시작선에서 8 아래 시작하는 곡률 12 부품 모서리를 덮으려면 0.69 이상이 필요하다. 테두리 두께(웹 1, iPad 0.5)와 무관하므로 고정한다. */
const POPOVER_EDGE_SHIFT = 1;

type AppModalSurfaceCommonProps = {
  visible: boolean;
  modalId: ModalDiagnosticSource;
  onRequestClose(): void;
  onDismiss?: ModalProps['onDismiss'];
  children: React.ReactNode;
  animationType?: ModalProps['animationType'];
  surfaceTestID?: string;
  safeAreaTestID?: string;
  sideBand?: React.ReactNode;
  sideBandWidth?: number;
  bottomInsetOwner?: 'surface' | 'content';
  topInsetOwner?: 'surface' | 'content';
  /** popover를 연 요소의 창 좌표. 주면 그 요소 쪽에 내용 폭으로 열고, 없으면 오른쪽 위에 뜬다. */
  popoverAnchor?: AppModalPopoverAnchor | null;
};

type AppModalSurfaceProps = AppModalSurfaceCommonProps & (
  | {
      variant: 'compact';
      presentationStyle?: never;
    }
  | {
      variant: 'expanded';
      presentationStyle: NativeSheetPresentationStyle;
    }
  | {
      variant: 'popover';
      presentationStyle?: never;
    }
  | {
      variant: 'board';
      presentationStyle?: never;
    }
);

interface AppModalPresentation {
  transparent: boolean;
  presentationStyle: 'overFullScreen' | NativeSheetPresentationStyle;
  surfaceRole: Extract<SurfaceRoleName, 'modal' | 'nativeSheet'>;
}

/**
 * custom overlay는 앱이 dim+glass 층을 만들고, native sheet는 UIKit의 층 위에
 * 불투명 앱 표면만 채운다. 두 표현 모델을 variant 타입과 role 선택으로 묶는다.
 */
export function AppModalSurface({
  visible,
  modalId,
  variant,
  onRequestClose,
  onDismiss,
  children,
  animationType = 'slide',
  presentationStyle,
  surfaceTestID,
  safeAreaTestID,
  sideBand,
  sideBandWidth = 0,
  bottomInsetOwner = 'surface',
  topInsetOwner = 'surface',
  popoverAnchor,
}: AppModalSurfaceProps) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const previousVisible = useRef(false);
  const compact = variant === 'compact';
  const popover = variant === 'popover';
  const board = variant === 'board';
  const presentation = resolveAppModalPresentation(variant, presentationStyle);
  const surfaceRole = createSurfaceRoles(t)[presentation.surfaceRole];
  const anchoredPopover = popover
    ? resolvePopoverOffset(popoverAnchor, { width: windowWidth, height: windowHeight }, t.uiSpacing.xs)
    : null;
  const Layer = board ? GlassSurfaceBoundary : React.Fragment;
  const diagnosticVariant = board ? 'expanded' : variant;
  useEffect(() => {
    if (previousVisible.current !== visible) {
      recordModalVisibility(modalId, diagnosticVariant, visible);
      previousVisible.current = visible;
    }
  }, [modalId, diagnosticVariant, visible]);
  return (
    <Modal
      visible={visible}
      animationType={animationType}
      transparent={presentation.transparent}
      presentationStyle={presentation.presentationStyle}
      backdropColor={!presentation.transparent ? surfaceRole.tokenStyle.backgroundColor : undefined}
      supportedOrientations={SUPPORTED_MODAL_ORIENTATIONS}
      onRequestClose={onRequestClose}
      onDismiss={onDismiss}
    >
      <DuoTopBandMainContext.Provider value={false}>
      <Layer><View
        testID="app-modal-viewport"
        style={[
          styles.viewport,
          compact
            ? styles.compactViewport
            : popover
              ? anchoredPopover ? styles.anchoredPopoverViewport : styles.popoverViewport
              : board
                ? styles.boardViewport
                : styles.expandedViewport,
          !presentation.transparent ? surfaceRole.tokenStyle : null,
        ]}
      >
        {compact || popover ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={translate('app-chat:modal.close')}
            testID="app-modal-backdrop"
            style={styles.backdrop}
            onPress={onRequestClose}
          />
        ) : null}
        <SideBandFrame width={sideBandWidth}>
        {board ? (
          <TabletSafeAreaFrame>
            <AppGlassCard role={presentation.surfaceRole} testID={surfaceTestID} style={styles.expandedSurface}>
              <View testID={safeAreaTestID} style={styles.boardContent}>{children}</View>
            </AppGlassCard>
          </TabletSafeAreaFrame>
        ) : (
          <AppGlassCard
            role={presentation.surfaceRole}
            testID={surfaceTestID}
            style={
              compact
                ? styles.compactSurface
                : popover
                  ? [styles.popoverSurface, anchoredPopover ?? null]
                  : styles.expandedSurface
            }
          >
            <SafeAreaView
              testID={safeAreaTestID}
              edges={
                compact
                  ? ['bottom', 'left', 'right']
                  : popover
                    ? []
                    : expandedSafeAreaEdges(sideBandWidth > 0, bottomInsetOwner, topInsetOwner)
              }
              style={
                compact
                  ? styles.compactSafeArea
                  : popover
                    ? styles.popoverSafeArea
                    : styles.expandedSafeArea
              }
            >
              {children}
            </SafeAreaView>
          </AppGlassCard>
        )}
        </SideBandFrame>
        {sideBand}
      </View></Layer>
      </DuoTopBandMainContext.Provider>
    </Modal>
  );
}

function expandedSafeAreaEdges(sideBand: boolean, bottomInsetOwner: 'surface' | 'content', topInsetOwner: 'surface' | 'content'): Edge[] | undefined {
  if (!sideBand && bottomInsetOwner === 'surface' && topInsetOwner === 'surface') return undefined;
  return [
    ...(topInsetOwner === 'surface' ? ['top' as const] : []),
    ...(bottomInsetOwner === 'surface' ? ['bottom' as const] : []),
    'left',
    ...(sideBand ? [] : ['right' as const]),
  ];
}

function SideBandFrame({ width, children }: { width: number; children: React.ReactNode }) {
  return width ? <View style={{ flex: 1, paddingRight: width }}>{children}</View> : <>{children}</>;
}

export function resolvePopoverOffset(
  anchor: AppModalPopoverAnchor | null | undefined,
  window: { width: number; height: number },
  gap: number,
): { position: 'absolute'; top: number; left: number; width: number; maxHeight: number } | null {
  if (!anchor) return null;
  const surfaceWidth = Math.min(POPOVER_WIDTH, anchor.width + POPOVER_EDGE_SHIFT, window.width * POPOVER_MAX_WIDTH_RATIO);
  const top = anchor.y + anchor.height + gap;
  const maxBottom = anchor.maxBottom ?? window.height;
  return {
    position: 'absolute',
    top,
    left: Math.min(anchor.x + anchor.width - surfaceWidth, window.width - surfaceWidth),
    width: surfaceWidth,
    maxHeight: Math.min(window.height * POPOVER_MAX_HEIGHT_RATIO, Math.max(0, maxBottom - top)),
  };
}

export function resolveAppModalPresentation(
  variant: 'compact' | 'expanded' | 'popover' | 'board',
  presentationStyle?: NativeSheetPresentationStyle,
): AppModalPresentation {
  if (variant === 'compact' || variant === 'popover' || variant === 'board') {
    return {
      transparent: true,
      presentationStyle: 'overFullScreen',
      surfaceRole: 'modal',
    };
  }
  if (!presentationStyle) {
    throw new Error('Expanded AppModalSurface requires pageSheet or formSheet');
  }
  return {
    transparent: false,
    presentationStyle,
    surfaceRole: 'nativeSheet',
  };
}

const styles = StyleSheet.create({
  viewport: { flex: 1 },
  compactViewport: {
    justifyContent: 'flex-end',
    backgroundColor: MODAL_BACKDROP_COLOR,
  },
  popoverViewport: {
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    paddingTop: DESIGN_SPACING.xxxl + DESIGN_SPACING.xxl,
    paddingRight: DESIGN_SPACING.lg,
  },
  anchoredPopoverViewport: {
    alignItems: 'flex-start',
    justifyContent: 'flex-start',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    minWidth: DESIGN_HIT_TARGET.min,
    minHeight: DESIGN_HIT_TARGET.min,
  },
  expandedViewport: {},
  boardViewport: { backgroundColor: MODAL_BACKDROP_COLOR },
  compactSurface: {
    width: '100%',
    maxHeight: '60%',
    flexShrink: 1,
    overflow: 'hidden',
  },
  popoverSurface: {
    width: POPOVER_WIDTH,
    maxWidth: `${POPOVER_MAX_WIDTH_RATIO * 100}%`,
    maxHeight: `${POPOVER_MAX_HEIGHT_RATIO * 100}%`,
    flexShrink: 1,
    overflow: 'hidden',
  },
  expandedSurface: { flex: 1 },
  compactSafeArea: { flexShrink: 1 },
  popoverSafeArea: { flexShrink: 1 },
  expandedSafeArea: { flex: 1 },
  boardContent: { flex: 1 },
});
