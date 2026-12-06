import { useMemo, type ReactNode } from 'react';
import { StyleSheet, View, type ViewProps } from 'react-native';
import { useTokens, type DesignTokens } from '../../theme';

type HeaderParts = { leading?: ReactNode; chips?: ReactNode; actions?: ReactNode; title: ReactNode };

export function TabletPaneHeader({ style, twoLine, ...props }: ViewProps & { twoLine?: HeaderParts }) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);

  if (!twoLine) return <View {...props} style={[styles.header, style]} />;
  const { leading, chips, actions, title } = twoLine;
  return <View {...props} style={[styles.header, styles.twoLine, style]}>
    {leading || chips || actions ? <View testID="panel-header-controls" style={styles.controls}>
      <View style={styles.group}>{leading}{chips}</View>
      <View style={styles.group}>{actions}</View>
    </View> : null}
    <View testID="panel-header-title" style={styles.title}>{title}</View>
  </View>;
}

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
    group: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    title: { alignSelf: 'stretch', minWidth: 0 },
  });
}
