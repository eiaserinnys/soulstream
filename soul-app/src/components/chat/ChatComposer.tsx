import { useTextInputContentHeight } from './useTextInputContentHeight';
import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type LayoutRectangle,
  type TextInputProps,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { GlassSurface } from '../GlassSurface';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { resolveChatComposerBottomGap } from '../split/tabletShellInsets';
import { createSessionVisualRoles, useTokens } from '../../theme';
import { ADD_GLYPH_INSET_RATIO, chatComposerRadius, makeStyles } from './ChatBody.styles';
import { AttachmentPickerButton } from './AttachmentPickerButton';

export const CHAT_COMPOSER_MAX_LENGTH = 4000;

interface Props {
  placeholder?: string;
  inputAccessibilityLabel?: string;
  sendAccessibilityLabel?: string;
  sendDisabled?: boolean;
  hasAttachments?: boolean;
  input: string;
  onChangeInput: (text: string) => void;
  onPickAttachment: () => void;
  onSend: () => void;
  uploading: boolean;
  sending: boolean;
  hasPendingOptimistic?: boolean;
  disabled?: boolean;
  interruptControls?: React.ReactNode;
  voiceControls: React.ReactNode;
  minimumBottomPadding?: number;
  embedded?: boolean;
  /** 'none'은 바깥 프레임이 반투명이 아닌 자기 표면을 가진 합성기에서만 쓴다(오늘 카드). */
  surface?: 'box' | 'none';
  onInputRef?: (input: TextInput | null) => void;
  onInputFocusChange?(focused: boolean): void;
  focusAccent?: boolean;
  selection?: TextInputProps['selection'];
  onSelectionChange?: TextInputProps['onSelectionChange'];
  onComposerBoxLayout?: (box: LayoutRectangle, row: LayoutRectangle) => void;
  presentation?: 'default' | 'manuscript';
}

export function ChatComposer({
  input,
  onChangeInput,
  onPickAttachment,
  onSend,
  uploading,
  sending,
  hasPendingOptimistic = false,
  disabled = false,
  interruptControls,
  voiceControls,
  minimumBottomPadding = 0,
  embedded = false,
  surface = 'box',
  focusAccent = false,
  placeholder,
  inputAccessibilityLabel,
  sendAccessibilityLabel,
  sendDisabled = false,
  hasAttachments = false,
  onInputRef,
  onInputFocusChange,
  selection,
  onSelectionChange,
  onComposerBoxLayout,
  presentation = 'default',
}: Props) {
  const [focusAccentActive, setFocusAccentActive] = React.useState(false);
  React.useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || document.getElementById('chat-composer-placeholder-style')) return;
    const style = document.createElement('style');
    style.id = 'chat-composer-placeholder-style';
    style.textContent = 'textarea[data-testid="chat-composer-text-input"]::placeholder{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}';
    document.head.appendChild(style);
  }, []);

  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = React.useMemo(() => makeStyles(t), [t]);
  const canSend = (input.trim().length > 0 || hasAttachments)
    && !hasPendingOptimistic && !disabled && !sendDisabled && !uploading;
  const controlsDisabled = uploading || disabled;
  const { fontScale, height: windowHeight } = useWindowDimensions();
  const composer = createSessionVisualRoles(t).chat.composer;
  const manuscriptAttachmentOutset = (composer.hitTarget - t.iconSize.action) / 2
    + t.iconSize.action * ADD_GLYPH_INSET_RATIO;
  const manuscriptSendOutset = (composer.hitTarget - composer.controlVisualSize) / 2;
  const lineHeight = t.chatFontSize.body * t.lineHeightRatio * fontScale;
  const singleLineHeight = Math.max(composer.contentMinHeight, lineHeight + composer.inputPaddingVertical * 2);
  const isEmpty = input.length === 0;
  const measurement = useTextInputContentHeight(input, lineHeight);
  const composerRowLayout = React.useRef<LayoutRectangle | null>(null);
  const composerBoxLayout = React.useRef<LayoutRectangle | null>(null);
  const reportComposerBoxLayout = React.useCallback(() => {
    const row = composerRowLayout.current;
    const box = composerBoxLayout.current;
    if (row && box) onComposerBoxLayout?.(box, row);
  }, [onComposerBoxLayout]);
  const handleComposerRowLayout = React.useCallback((event: LayoutChangeEvent) => {
    composerRowLayout.current = event.nativeEvent.layout;
    reportComposerBoxLayout();
  }, [reportComposerBoxLayout]);
  const handleComposerSurfaceLayout = React.useCallback((event: LayoutChangeEvent) => {
    composerBoxLayout.current = event.nativeEvent.layout;
    reportComposerBoxLayout();
  }, [reportComposerBoxLayout]);
  const measuredHeight = input ? measurement.contentHeight : 0;
  const multilineExpanded = measuredHeight > singleLineHeight + 1;
  const maxInputHeight = Math.min(styles.composerTextInput.maxHeight, Math.max(singleLineHeight * 2, Math.floor(windowHeight * 0.22)));
  const maxVisibleLines = Math.max(
    1,
    Math.floor((maxInputHeight - composer.inputPaddingVertical * 2) / lineHeight),
  );
  const iosCapHeight = Math.min(
    maxInputHeight,
    maxVisibleLines * lineHeight + composer.inputPaddingVertical * 2,
  );
  const [iosAtMaxHeight, setIOSAtMaxHeight] = React.useState(false);
  const isAtMaxHeight = Platform.OS === 'ios'
    ? !isEmpty && (iosAtMaxHeight || measuredHeight >= iosCapHeight - 1)
    : measuredHeight > maxInputHeight;
  const inputHeight = Math.min(maxInputHeight, Math.max(singleLineHeight, measuredHeight));
  const inputPadding = multilineExpanded ? composer.inputPaddingVertical : (singleLineHeight - lineHeight) / 2;
  const [stacked, setStacked] = React.useState(false);
  const effectiveStacked = !isEmpty && stacked;
  const composerSurfaceStyle = presentation === 'manuscript'
    ? [styles.manuscriptComposerBox, {
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: t.persistentSession.line,
      }]
    : styles.composerBox;
  React.useLayoutEffect(() => {
    if (isEmpty) setStacked(false);
    else if (!stacked && multilineExpanded) setStacked(true);
  }, [isEmpty, multilineExpanded, stacked]);
  React.useLayoutEffect(() => {
    if (isEmpty) setIOSAtMaxHeight(false);
  }, [isEmpty]);

  return (
    <View
      {...(embedded ? { testID: 'chat-composer-row' } : {})}
      style={[
        presentation === 'manuscript' ? styles.manuscriptInputRow : styles.inputRow,
        embedded ? { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 }
          : { paddingBottom: resolveChatComposerBottomGap(minimumBottomPadding, t.spacing.sm) },
      ]}
      onLayout={onComposerBoxLayout ? handleComposerRowLayout : undefined}
    >
      <ComposerSurface
        presentation={presentation}
        surface={surface}
        testID="chat-composer-box"
        cornerRadius={chatComposerRadius(t)}
        style={focusAccent && focusAccentActive
          ? [composerSurfaceStyle, { borderColor: t.colors.accent }]
          : composerSurfaceStyle}
        onLayout={onComposerBoxLayout ? handleComposerSurfaceLayout : undefined}
      >
        <View
          testID="chat-composer-content-row"
          collapsable={false}
          style={[styles.composerContentRow, effectiveStacked && styles.composerContentRowStacked]}
        >
          <View
            testID="chat-composer-attach-slot"
            style={[
              styles.composerAttachmentSlot,
              effectiveStacked && styles.composerAttachmentSlotStacked,
              ...(presentation === 'manuscript'
                ? [effectiveStacked
                  ? { left: -manuscriptAttachmentOutset }
                  : { marginLeft: -manuscriptAttachmentOutset }]
                : []),
            ]}
          >
            <AttachmentPickerButton
              testID="chat-composer-attach-button"
              surfaceTestID="chat-composer-attach-visual"
              uploading={uploading}
              disabled={controlsDisabled}
              presentation={presentation}
              onPress={onPickAttachment}
            />
          </View>
          <View
            testID="chat-composer-input-row"
            collapsable={false}
            style={[styles.composerInputRow, effectiveStacked && styles.composerInputRowStacked]}
          >
            <TextInput
              ref={(input) => {
                measurement.ref.current = input;
                onInputRef?.(input);
              }}
              onFocus={focusAccent || onInputFocusChange ? () => { if (focusAccent) setFocusAccentActive(true); onInputFocusChange?.(true); } : undefined}
              onBlur={focusAccent || onInputFocusChange ? () => { if (focusAccent) setFocusAccentActive(false); onInputFocusChange?.(false); } : undefined}
              selection={selection}
              onSelectionChange={onSelectionChange}
              onContentSizeChange={measurement.onContentSizeChange}
              testID="chat-composer-text-input"
              // Empty iOS inputs collapse immediately; text keeps native intrinsic growth.
              style={[styles.composerTextInput, ...(focusAccent && Platform.OS === 'web'
                ? [{ outlineStyle: 'solid' as const, outlineWidth: 0 }]
                : []), {
                minHeight: singleLineHeight,
                maxHeight: maxInputHeight,
                ...(Platform.OS === 'ios'
                  ? (isEmpty ? { height: singleLineHeight } : {})
                  : { height: inputHeight }),
                paddingVertical: inputPadding,
                ...(presentation === 'manuscript' && effectiveStacked ? { paddingHorizontal: 0 } : {}),
                ...(Platform.OS === 'web'
                  ? isEmpty
                    ? { whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }
                    : { whiteSpace: 'pre-wrap' }
                  : {}),
              }]}
              onLayout={Platform.OS === 'ios' ? (event) => {
                // Once capped, content may change without another contentSize event.
                setIOSAtMaxHeight(event.nativeEvent.layout.height >= iosCapHeight - 1);
              } : undefined}
              value={input}
              onChangeText={onChangeInput}
              placeholder={presentation === 'manuscript' ? undefined : placeholder ?? translate('app-chat:composer.placeholder')}
              accessibilityLabel={presentation === 'manuscript'
                ? inputAccessibilityLabel ?? translate('ui:chat.message')
                : inputAccessibilityLabel}
              placeholderTextColor={t.colors.textPlaceholder}
              multiline
              {...(Platform.OS === 'web' ? { rows: 1 } : {})}
              scrollEnabled={isAtMaxHeight}
              maxLength={CHAT_COMPOSER_MAX_LENGTH}
              autoCorrect={false}
              spellCheck={false}
              textAlignVertical={multilineExpanded ? 'top' : 'center'}
              editable={!disabled}
              accessibilityState={{ disabled }}
            />
          </View>
          <View
            testID="chat-composer-controls-row"
            collapsable={false}
            pointerEvents={effectiveStacked ? 'box-none' : undefined}
            style={styles.composerControlsRow}
          >
            <Pressable
              testID="chat-composer-controls-spacer"
              accessible={false}
              focusable={false}
              tabIndex={-1}
              disabled={disabled}
              style={[styles.composerControlsSpacer, effectiveStacked && styles.composerControlsSpacerStacked]}
              onPress={() => {
                if (!disabled) measurement.ref.current?.focus();
              }}
            />
            <View style={styles.composerRightControls}>
              {interruptControls}
              <View
                testID="chat-composer-voice-slot"
                style={effectiveStacked && voiceControls == null ? styles.voiceSlotStackedEmpty : styles.voiceSlot}
              >
                {voiceControls}
              </View>
              <CompactTouchTarget
                testID="chat-composer-send-button"
                surfaceTestID="chat-composer-send-visual"
                accessibilityRole="button"
                accessibilityLabel={sendAccessibilityLabel ?? translate('app-chat:composer.send')}
                accessibilityState={{ disabled: !canSend || sending, busy: sending }}
                disabled={!canSend || sending}
                frameStyle={presentation === 'manuscript'
                  ? [styles.composerControlFrame, { marginRight: -manuscriptSendOutset }]
                  : styles.composerControlFrame}
                surfaceStyle={presentation === 'manuscript'
                  ? styles.composerSecondaryControl
                  : [styles.sendBtn, !sending && !canSend && styles.sendBtnDisabled]}
                onPress={() => {
                  if (canSend && !sending) onSend();
                }}
              >
                {sending ? (
                  <ActivityIndicator
                    testID="chat-composer-send-spinner"
                    size="small"
                    color={t.colors.accentText}
                  />
                ) : (
                  <Ionicons
                    name={presentation === 'manuscript' ? 'send-outline' : 'send'}
                    size={t.iconSize.standard}
                    color={canSend ? (presentation === 'manuscript' ? t.colors.textPrimary : t.colors.accentText) : t.colors.textMuted}
                  />
                )}
              </CompactTouchTarget>
            </View>
          </View>
        </View>
      </ComposerSurface>
    </View>
  );
}

function ComposerSurface({
  presentation,
  surface,
  testID,
  cornerRadius,
  style,
  children,
  onLayout,
}: {
  presentation: 'default' | 'manuscript';
  surface?: 'box' | 'none';
  testID: string;
  cornerRadius: number;
  style: React.ComponentProps<typeof View>['style'];
  children: React.ReactNode;
  onLayout?: React.ComponentProps<typeof View>['onLayout'];
}) {
  // 바깥 프레임이 따로 있는 합성기만 surface none. embedded는 바깥 padding만 0으로 둔다.
  if (presentation === 'manuscript' || surface === 'none') {
    return <View testID={testID} style={[style, surface === 'none' ? { borderWidth: 0, borderColor: 'transparent' } : undefined]}
      onLayout={onLayout}>{children}</View>;
  }
  return <GlassSurface role="glassDense" testID={testID} cornerRadius={cornerRadius} style={style} onLayout={onLayout}>{children}</GlassSurface>;
}
