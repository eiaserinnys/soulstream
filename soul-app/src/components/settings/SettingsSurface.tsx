import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { AppGlassCard } from '../AppGlassCard';
import type { SurfaceRoleName } from '../../theme/surfaceRoles';

export function SettingsSurface({
  flattened,
  role,
  style,
  testID,
  children,
}: {
  flattened: boolean;
  role: SurfaceRoleName;
  style: StyleProp<ViewStyle>;
  testID?: string;
  children: React.ReactNode;
}) {
  return flattened
    ? <View testID={testID} style={style}>{children}</View>
    : <AppGlassCard testID={testID} role={role} style={style}>{children}</AppGlassCard>;
}
