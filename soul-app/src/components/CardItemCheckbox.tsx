import React from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { CompactTouchTarget } from './CompactTouchTarget';
import { GLASS_BUTTON_BORDER_WIDTH } from './GlassSurface';
import { useTokens } from '../theme';

type CardItemCheckboxBaseProps = {
  checked: boolean;
  disabled?: boolean;
  onPress(): void;
};

type CardItemCheckboxProps = CardItemCheckboxBaseProps & (
  | { variant: 'chat'; label: string; testID?: string }
  | { variant?: undefined; itemId: number; title: string }
);

export function CardItemCheckbox(props: CardItemCheckboxProps) {
  const { t: translate } = useTranslation();
  const { checked, disabled = false, onPress } = props;
  const chat = props.variant === 'chat';
  const itemId = props.variant === 'chat' ? undefined : props.itemId;
  const testID = props.variant === 'chat' ? props.testID : `card-item-checkbox-${itemId}`;
  const t = useTokens();
  const [focused, setFocused] = React.useState(false);
  const title = props.variant === 'chat' ? props.label : props.title;
  const label = chat ? title : `${itemId} ${title} ${translate(checked ? 'app-cards:checkItem.unconfirm' : 'cards:confirm')}`;
  const square = {
    width: t.iconSize.prominent,
    height: t.iconSize.prominent,
    borderRadius: t.radius.mark,
    borderWidth: 1,
    borderColor: checked ? t.colors.statusCompleted : t.colors.textPlaceholder,
    backgroundColor: checked ? t.colors.statusCompleted : 'transparent',
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    opacity: disabled ? 0.55 : 1,
  };
  const chatWebProps = chat && Platform.OS === 'web' ? {
    'aria-checked': checked,
    onKeyDownCapture: (event: { key: string; preventDefault(): void; stopPropagation(): void }) => {
      if (event.key === ' ' && !disabled) {
        event.preventDefault();
        event.stopPropagation();
        onPress();
      }
    },
  } : {};
  const chatSquare = [square, focused ? {
    borderColor: t.colors.accent,
    borderWidth: GLASS_BUTTON_BORDER_WIDTH,
    ...(Platform.OS === 'web' ? {
      outlineColor: t.colors.accent,
      outlineStyle: 'solid' as const,
      outlineWidth: GLASS_BUTTON_BORDER_WIDTH,
      outlineOffset: t.spacing.xs,
    } : {}),
  } : undefined];
  const chatRow = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'flex-start' as const,
    gap: t.spacing.sm,
  };
  const chatCheckSlot = {
    width: t.hitTarget.min,
    height: t.hitTarget.min,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  };
  const labelStyle = {
    flexShrink: 1,
    fontSize: t.chatFontSize.body,
    lineHeight: t.chatFontSize.body * t.lineHeightRatio,
    color: t.colors.textPrimary,
  };

  return (
    <CompactTouchTarget
      {...(chatWebProps as any)}
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      {...(chat ? { onFocus: () => setFocused(true), onBlur: () => setFocused(false) } : {})}
      frameStyle={chat ? {
        flexShrink: 0,
        alignSelf: 'flex-start',
        ...(Platform.OS === 'web' ? { outlineStyle: 'solid', outlineWidth: 0 } : {}),
      } : { flexShrink: 0 }}
      surfaceStyle={chat ? chatRow : square}
    >
      {chat ? <>
        <View style={chatCheckSlot}>
          <View testID={testID ? `${testID}-visual` : undefined} style={chatSquare}>
            {checked ? <Ionicons testID={testID ? `${testID}-checkmark` : undefined} name="checkmark" size={t.foundation.typography.label.fontSize} color={t.colors.accentText} /> : null}
          </View>
        </View>
        <Text style={labelStyle}>{title}</Text>
      </> : checked ? <Ionicons testID={testID ? `${testID}-checkmark` : undefined} name="checkmark" size={t.foundation.typography.label.fontSize} color={t.colors.accentText} /> : null}
    </CompactTouchTarget>
  );
}
