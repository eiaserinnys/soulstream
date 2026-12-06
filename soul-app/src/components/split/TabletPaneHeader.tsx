import { useMemo, type ComponentProps, type ReactNode } from 'react';
import { Platform, StyleSheet, View, type ColorValue, type ViewProps, type ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTokens, type DesignTokens } from '../../theme';
import { GlassButton, type GlassButtonProps } from '../GlassSurface';

type HeaderParts = { leading?: ReactNode; chips?: ReactNode; actions?: ReactNode; title: ReactNode };

export function TabletPaneHeader({ style, twoLine, ...props }: ViewProps & { twoLine?: HeaderParts }) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);

  if (!twoLine) return <View {...props} style={[styles.header, style]} />;
  const { leading, chips, actions, title } = twoLine;
  return <View {...props} style={[styles.header, styles.twoLine, style]}>
    {leading || chips || actions ? <View testID="panel-header-controls" style={[styles.controls, !!leading && styles.leadingOverhang, !!actions && styles.actionsOverhang]}>
      <PanelHeaderGroup>{leading}{chips}</PanelHeaderGroup>
      <PanelHeaderGroup>{actions}</PanelHeaderGroup>
    </View> : null}
    <View testID="panel-header-title" style={styles.title}>{title}</View>
  </View>;
}

export function PanelHeaderGroup({ children, ...props }: ViewProps) {
  return <View {...props} style={groupStyle}>{children}</View>;
}

export function PanelHeaderButton({ icon, iconTestID, color, children, ...props }: Omit<GlassButtonProps, 'children' | 'iconOnly' | 'size' | 'borderRadius'> & {
  icon?: ComponentProps<typeof Ionicons>['name']; iconTestID?: string; color?: ColorValue; children?: ReactNode;
}) {
  const t = useTokens();
  const button = usePanelHeaderButtonProps();
  return <GlassButton {...props} {...button}>
    {icon ? <Ionicons testID={iconTestID} name={icon} size={t.iconSize.standard} color={color ?? t.colors.textPrimary} /> : children}
  </GlassButton>;
}

export function usePanelHeaderButtonProps() {
  const t = useTokens();
  return { iconOnly: true, size: 'compact' as const, borderRadius: t.foundation.radius.capsule };
}

const groupStyle: ViewStyle = { flexDirection: 'row', alignItems: 'center', gap: 0 };

function makeStyles(t: DesignTokens) {
  const header = t.tabletShell.header;
  return StyleSheet.create({
    header: {
      minHeight: header.minHeight,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
      paddingHorizontal: header.paddingHorizontal,
      paddingVertical: header.paddingVertical,
    },
    twoLine: { flexDirection: 'column', alignItems: 'stretch' },
    controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.spacing.sm },
    leadingOverhang: { marginLeft: -(t.hitTarget.min - t.foundation.iconFrame.compact) / 2 },
    actionsOverhang: { marginRight: -(t.hitTarget.min - t.foundation.iconFrame.compact) / 2 },
    title: { alignSelf: 'stretch', minWidth: 0, ...(Platform.OS === 'web' ? { wordBreak: 'keep-all', overflowWrap: 'anywhere' } as ViewStyle : {}) },
  });
}
