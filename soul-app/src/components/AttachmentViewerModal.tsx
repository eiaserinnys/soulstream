import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ImageViewerModalProps } from './ImageViewerModal';
import { createSessionVisualRoles, useDeviceType, useTokens } from '../theme';
import { MODAL_BACKDROP_COLOR } from '../theme/surfaceRoles';
import { GlassButton, GlassSurface } from './GlassSurface';
import { ImageViewerPages } from './ImageViewerPages';
import { AttachmentViewerFooter } from './AttachmentViewerFooter';
import { formatAttachmentByteSize } from './AttachmentFileRow';
import { useDuoSideBand, useDuoTopBand } from '../navigation/duoSideBand';

export function AttachmentViewerModal(props: ImageViewerModalProps) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  return <Modal visible transparent presentationStyle="overFullScreen" onRequestClose={props.onClose}>
    <SafeAreaProvider>
      <View testID="chat-image-viewer-viewport" style={{ flex: 1 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={translate('app-chat:attachment.closePreviewBackdrop')}
          focusable={false}
          {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}
          testID="chat-image-viewer-backdrop"
          style={[StyleSheet.absoluteFill, { minWidth: t.hitTarget.min, minHeight: t.hitTarget.min }]}
          onPress={props.onClose}
        />
        <ChatRefinedImageViewerContent {...props} />
      </View>
    </SafeAreaProvider>
  </Modal>;
}

function ChatRefinedImageViewerContent({
  sources,
  initialIndex,
  onClose,
  filenames,
  items,
  mimeTypes,
  onSaveOriginal,
  byteSizes,
  renderAttachment,
  layout = 'media',
}: ImageViewerModalProps) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const device = useDeviceType();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const attachment = createSessionVisualRoles(t).chat.attachment;
  const [selection, setSelection] = useState(() => {
    const index = clampIndex(initialIndex, sources.length);
    return { index, key: items?.[index]?.key };
  });
  const selectedIndex = clampIndex(selection.index, sources.length);
  const selectedKey = items?.[selectedIndex]?.key;
  const matchingIndex = selection.key === undefined
    ? -1
    : selectedKey === selection.key
      ? selectedIndex
      : items?.findIndex(item => item.key === selection.key) ?? -1;
  const currentIndex = selection.key === undefined
    ? selectedIndex
    : matchingIndex >= 0 ? matchingIndex : selectedIndex;
  const setCurrentIndex = (next: number | ((index: number) => number)) => {
    const index = clampIndex(typeof next === 'function' ? next(currentIndex) : next, sources.length);
    setSelection({ index, key: items?.[index]?.key });
  };
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof globalThis.window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      setCurrentIndex(index => clampIndex(index + (event.key === 'ArrowRight' ? 1 : -1), sources.length));
    };
    globalThis.window.addEventListener('keydown', onKeyDown);
    return () => globalThis.window.removeEventListener('keydown', onKeyDown);
  }, [sources.length, currentIndex, items]);
  const documentLayout = layout === 'document';
  // 듀오 펼침에서는 가용 폭을 이미 다 쓰므로 A4 비율 폭 제한을 두지 않는다.
  const duoBand = useDuoSideBand() || useDuoTopBand();
  // Document pages fill the available height. On tablets the page is never
  // wider than a landscape A-series sheet (height x sqrt 2); phones keep the
  // inherited side insets.
  const [documentFrameHeight, setDocumentFrameHeight] = useState(0);
  const documentWidth = documentLayout && device !== 'phone' && !duoBand && documentFrameHeight > 0
    ? Math.min(window.width - insets.left - insets.right - t.spacing.md * 2,
      Math.round(documentFrameHeight * Math.SQRT2) + t.spacing.md * 2)
    : null;
  const filename = filenames?.[currentIndex] ?? items?.[currentIndex]?.name ?? '';
  const size = formatAttachmentByteSize(items?.[currentIndex]?.byteSize ?? byteSizes?.[currentIndex] ?? null);

  return <SafeAreaView testID="chat-image-viewer-content" pointerEvents="box-none" edges={['top', 'bottom', 'left', 'right']} style={{
      flex: 1,
      backgroundColor: MODAL_BACKDROP_COLOR,
      justifyContent: 'center',
      alignItems: 'center',
      padding: t.spacing.md,
    }}>
      <GlassSurface role="modal" testID="chat-image-viewer-surface" style={{
        width: documentWidth ?? '100%',
        ...(documentLayout ? { flex: 1 } : { maxHeight: '90%' }),
        overflow: 'hidden',
      }}>
        <View style={{ padding: t.spacing.md, gap: t.spacing.md, ...(documentLayout ? { flex: 1 } : null) }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.md }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              {filename ? <Text numberOfLines={1} ellipsizeMode="tail" style={{
                ...t.foundation.typography.body,
                color: t.colors.textPrimary,
              }}>{filename}</Text> : null}
              {size ? <Text style={{ ...attachment.metadata, color: attachment.textMuted }}>{size}</Text> : null}
            </View>
            <GlassButton iconOnly size="card" borderRadius={t.foundation.radius.capsule}
              accessibilityLabel={translate('app-chat:attachment.closePreview')} testID="chat-image-viewer-close" onPress={onClose}>
              <Ionicons name="close" size={t.foundation.iconFrame.compact} color={t.colors.textMuted} />
            </GlassButton>
          </View>
          <View testID="chat-image-viewer-frame" onLayout={documentLayout
            ? ({ nativeEvent: { layout: frame } }) => setDocumentFrameHeight(previous => previous === frame.height ? previous : frame.height)
            : undefined} style={{
            ...(documentLayout ? { flex: 1 } : { height: (window.height - insets.top - insets.bottom) * (device === 'phone' ? 0.46 : 0.58) }),
            minHeight: t.foundation.minHeight.secondary,
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            borderRadius: attachment.radius,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: attachment.border,
            backgroundColor: attachment.surface,
          }}>
            <ImageViewerPages sources={sources} items={items} mimeTypes={mimeTypes} currentIndex={currentIndex}
              onIndexChange={setCurrentIndex} style={{ width: '100%', height: '100%' }}
              activeImageTestID="chat-image-viewer-image" renderAttachment={renderAttachment} />
          </View>
          <AttachmentViewerFooter count={sources.length} currentIndex={currentIndex}
            onIndexChange={setCurrentIndex} onSaveOriginal={onSaveOriginal} saveAvailable={!items || items[currentIndex]?.source.kind === 'ready'} />
        </View>
      </GlassSurface>
    </SafeAreaView>;
}

function clampIndex(index: number, count: number): number {
  return Math.min(Math.max(index, 0), Math.max(0, count - 1));
}
