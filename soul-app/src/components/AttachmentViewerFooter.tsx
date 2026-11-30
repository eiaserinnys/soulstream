import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState } from 'react';
import { findNodeHandle, Platform, Text, View } from 'react-native';
import { createSessionVisualRoles, useDeviceType, useTokens } from '../theme';
import { GlassButton } from './GlassSurface';

/** One footer owns navigation, original saving and save failures for every viewer. */
export function AttachmentViewerFooter({ count, currentIndex, onIndexChange, onSaveOriginal, saveAvailable = true, overlay = false }: {
  count: number;
  currentIndex: number;
  onIndexChange(index: number): void;
  onSaveOriginal?: (index: number, anchor?: number) => Promise<unknown>;
  saveAvailable?: boolean;
  overlay?: boolean;
}) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const phone = useDeviceType() === 'phone';
  const attachment = createSessionVisualRoles(t).chat.attachment;
  const anchorRef = useRef<View | null>(null);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ index: number; message: string } | null>(null);
  const save = async () => {
    if (savingRef.current || !onSaveOriginal || !saveAvailable) return;
    savingRef.current = true;
    setSaving(true);
    setFailure(null);
    const anchor = Platform.OS === 'ios' ? findNodeHandle(anchorRef.current) ?? undefined : undefined;
    try {
      await onSaveOriginal(currentIndex, anchor);
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/\s*[(（]\d{3}[)）]/g, '').trim() : '';
      setFailure({ index: currentIndex, message });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  if (count < 2 && (!onSaveOriginal || !saveAvailable)) return null;
  return <View testID="attachment-viewer-footer" style={{ gap: t.spacing.sm }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs }}>
      <View style={{ flex: 1 }} />
      {count > 1 ? <View testID="attachment-viewer-navigation" style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs }}>
        <GlassButton iconOnly size="card" borderRadius={t.foundation.radius.capsule}
          accessibilityLabel={translate('ui:attachment.previous')} testID="chat-image-viewer-previous"
          accessibilityState={{ disabled: currentIndex === 0 }}
          onPress={() => { if (currentIndex > 0) onIndexChange(currentIndex - 1); }}>
          <Ionicons name="chevron-back" size={t.foundation.iconFrame.compact} color={t.colors.textMuted} />
        </GlassButton>
        <Text testID="chat-image-viewer-index" style={{ ...attachment.metadata,
          color: overlay ? t.colors.textPrimary : attachment.textMuted,
          backgroundColor: overlay ? t.colors.surface : undefined,
          borderRadius: attachment.radius,
          minWidth: t.foundation.minHeight.secondary, textAlign: 'center',
        }}>{currentIndex + 1} / {count}</Text>
        <GlassButton iconOnly size="card" borderRadius={t.foundation.radius.capsule}
          accessibilityLabel={translate('ui:attachment.next')} testID="chat-image-viewer-next"
          accessibilityState={{ disabled: currentIndex === count - 1 }}
          onPress={() => { if (currentIndex < count - 1) onIndexChange(currentIndex + 1); }}>
          <Ionicons name="chevron-forward" size={t.foundation.iconFrame.compact} color={t.colors.textMuted} />
        </GlassButton>
      </View> : null}
      <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-end' }}>
        {onSaveOriginal ? <View ref={anchorRef} collapsable={false} testID="attachment-viewer-save-slot"
          // Keep the real button's layout when its action is unavailable.
          style={{ opacity: saveAvailable ? 1 : 0 }} pointerEvents={saveAvailable ? 'auto' : 'none'}
          accessibilityElementsHidden={!saveAvailable} importantForAccessibility={saveAvailable ? 'auto' : 'no-hide-descendants'}
          aria-hidden={!saveAvailable}>
          <GlassButton iconOnly={phone} size="card" disabled={!saveAvailable} busy={saving}
            borderRadius={phone ? t.foundation.radius.capsule : undefined}
            accessibilityLabel={translate('ui:attachment.saveOriginal')} testID="chat-image-viewer-save-original" onPress={() => { void save(); }}>
            <Ionicons name="download-outline" size={t.foundation.iconFrame.compact} color={t.colors.textMuted} />
            {!phone ? <Text numberOfLines={1} style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>
              {saving ? translate('ui:attachment.saving') : translate('ui:attachment.saveOriginal')}
            </Text> : null}
          </GlassButton>
        </View> : null}
      </View>
    </View>
    {failure?.index === currentIndex ? <Text accessibilityLiveRegion="polite" style={{ ...attachment.metadata, color: t.colors.textMuted }}>
      {failure.message || translate('app-chat:attachment.saveFailed')}
    </Text> : null}
  </View>;
}
