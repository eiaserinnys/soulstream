import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  createPrimitiveRoles,
  useTokens,
  type DesignTokens,
} from '../../theme';
import { capsuleRadius } from '../../theme/tokens';
import { LiquidGlassButton } from '../LiquidGlassButton';

type ToggleAction = 'starred';

export function FolderWorkspaceToggleActions({
  appearance = 'inline',
  starred,
  starredDisabled = false,
  showToggles = true,
  onToggleStarred,
  onOpenMenu,
  onError,
}: {
  appearance?: 'inline' | 'paneHeader';
  starred: boolean;
  starredDisabled?: boolean;
  showToggles?: boolean;
  onToggleStarred(): Promise<unknown>;
  onOpenMenu?: () => void;
  onError(action: ToggleAction, error: unknown): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const paneHeader = appearance === 'paneHeader';
  const iconSize = paneHeader ? t.iconSize.standard : t.iconSize.navigation;
  const idleColor = paneHeader ? t.colors.textPrimary : t.colors.textSecondary;
  return (
    <View testID="task-workspace-toggle-actions" style={[styles.row, paneHeader && styles.paneHeaderRow]}>
      {showToggles ? <>
        <ToggleIconButton
          testID="task-workspace-starred-toggle"
          active={starred}
          label={translate(starred ? 'app-planner:folder.unmarkImportant' : 'app-planner:folder.markImportant')}
          disabled={starredDisabled}
          loading={false}
          paneHeader={paneHeader}
          styles={styles}
          icon={(
            <Ionicons
              testID="task-workspace-starred-icon"
              name={starred ? 'star' : 'star-outline'}
              size={iconSize}
              color={starred ? t.colors.accent : idleColor}
            />
          )}
          onToggle={onToggleStarred}
          onError={(error) => onError('starred', error)}
        />
      </> : null}
      {onOpenMenu && paneHeader ? (
        <LiquidGlassButton
          iconOnly
          borderRadius={t.foundation.radius.capsule}
          testID="folder-workspace-menu"
          accessibilityLabel={translate('folders:workspace.menu')}
          onPress={onOpenMenu}
        >
          <Ionicons name="ellipsis-horizontal" size={iconSize} color={idleColor} />
        </LiquidGlassButton>
      ) : onOpenMenu ? <TouchableOpacity
        testID="folder-workspace-menu"
        accessibilityRole="button"
        accessibilityLabel={translate('folders:workspace.menu')}
        style={[styles.button, styles.buttonInactive]}
        onPress={onOpenMenu}
      >
        <Ionicons name="ellipsis-horizontal" size={iconSize} color={idleColor} />
      </TouchableOpacity> : null}
    </View>
  );
}

function ToggleIconButton({
  testID,
  active,
  label,
  disabled,
  loading,
  paneHeader,
  styles,
  icon,
  onToggle,
  onError,
}: {
  testID: string;
  active: boolean;
  label: string;
  disabled: boolean;
  loading: boolean;
  paneHeader: boolean;
  styles: ReturnType<typeof makeStyles>;
  icon: React.ReactNode;
  onToggle(): Promise<unknown>;
  onError(error: unknown): void;
}) {
  const t = useTokens();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const controlsDisabled = disabled || loading || pending;

  const run = async () => {
    if (controlsDisabled || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      await onToggle();
    } catch (error) {
      onError(error);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  if (paneHeader) {
    return (
      <LiquidGlassButton
        iconOnly
        borderRadius={t.foundation.radius.capsule}
        testID={testID}
        accessibilityLabel={label}
        accessibilityState={{ selected: active, busy: loading || pending }}
        aria-pressed={active}
        disabled={disabled}
        busy={loading || pending}
        onPress={() => { void run(); }}
      >
        {icon}
      </LiquidGlassButton>
    );
  }

  return (
    <TouchableOpacity
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{
        selected: active,
        disabled: controlsDisabled,
        busy: loading || pending,
      }}
      activeOpacity={0.7}
      disabled={controlsDisabled}
      style={[
        styles.button,
        active ? styles.buttonActive : styles.buttonInactive,
        controlsDisabled && styles.buttonDisabled,
      ]}
      onPress={() => { void run(); }}
    >
      {icon}
    </TouchableOpacity>
  );
}

function makeStyles(t: DesignTokens) {
  const iconFrame = createPrimitiveRoles(t).iconFrame;
  const size = Math.max(t.hitTarget.min, iconFrame.minHeight);
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-start',
      gap: t.spacing.xs,
    },
    paneHeaderRow: { gap: t.uiSpacing.sm },
    button: {
      width: size,
      height: size,
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      borderRadius: capsuleRadius(size),
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: StyleSheet.hairlineWidth,
    },
    buttonActive: {
      backgroundColor: t.colors.accentTint,
      borderColor: t.colors.accent,
    },
    buttonInactive: {
      backgroundColor: iconFrame.backgroundColor,
      borderColor: t.colors.border,
    },
    buttonDisabled: {
      opacity: 0.45,
    },
  });
}
