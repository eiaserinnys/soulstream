import React from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTokens } from '../../theme';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { makeStyles } from './ChatBody.styles';

interface AttachmentPickerButtonProps {
  onPress(): void;
  uploading: boolean;
  disabled?: boolean;
  testID?: string;
  surfaceTestID?: string;
  presentation?: 'default' | 'manuscript';
}

export function AttachmentPickerButton({
  onPress,
  uploading,
  disabled = false,
  testID = 'chat-composer-attach-button',
  surfaceTestID = 'chat-composer-attach-visual',
  presentation = 'default',
}: AttachmentPickerButtonProps) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = React.useMemo(() => makeStyles(t), [t]);
  const controlsDisabled = uploading || disabled;

  return (
    <CompactTouchTarget
      testID={testID}
      surfaceTestID={surfaceTestID}
      accessibilityRole="button"
      accessibilityLabel={translate('app-chat:attachment.add')}
      accessibilityState={{ disabled: controlsDisabled, busy: uploading }}
      disabled={controlsDisabled}
      frameStyle={styles.composerControlFrame}
      surfaceStyle={[
        styles.composerSecondaryControl,
        !uploading && controlsDisabled && styles.composerControlDisabled,
      ]}
      onPress={() => {
        if (!controlsDisabled) onPress();
      }}
    >
      {uploading ? (
        <ActivityIndicator size="small" color={t.colors.textMuted} />
      ) : (
        <Ionicons name={presentation === 'manuscript' ? 'add-outline' : 'add'} color={t.colors.textMuted} size={t.iconSize.action} />
      )}
    </CompactTouchTarget>
  );
}
