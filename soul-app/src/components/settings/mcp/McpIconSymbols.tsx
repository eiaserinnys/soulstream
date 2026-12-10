import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { McpServerIcon } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { MCP_ICON_COLORS, MCP_ICON_SYMBOLS } from '../../../../../packages/wire-schema/src/agent_profile_mcp_icons';
import { useTokens, type DesignTokens } from '../../../theme';
import { GlassButton } from '../../GlassSurface';
import { SYMBOL_GLYPHS } from './McpIcon';

export function McpIconSymbols({ value, onChange }: { value: McpServerIcon | null; onChange(icon: McpServerIcon): void }) {
  const t = useTokens();
  const layout = useMemo(() => makeLayout(t), [t]);
  return <View style={layout.groups}>
    <View testID="mcp-icon-symbols" style={layout.grid}>
      {MCP_ICON_SYMBOLS.map(name => <GlassButton key={name} testID={`mcp-icon-symbol-${name}`} size="compact" variant={value?.kind === 'symbol' && value.name === name ? 'secondary' : 'plain'}
        accessibilityLabel={name} aria-pressed={value?.kind === 'symbol' && value.name === name} accessibilityState={{ selected: value?.kind === 'symbol' && value.name === name }}
        onPress={() => onChange({ kind: 'symbol', name, color: value?.kind === 'symbol' ? value.color : MCP_ICON_COLORS[0] })}>
        <Ionicons aria-hidden name={SYMBOL_GLYPHS[name]} size={t.iconSize.prominent} color={t.colors.textPrimary}/>
      </GlassButton>)}
    </View>
    <View testID="mcp-icon-colors" style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
      {MCP_ICON_COLORS.map(color => <GlassButton key={color} testID={`mcp-icon-color-${color}`} size="compact" variant={value?.kind === 'symbol' && value.color === color ? 'secondary' : 'plain'}
        accessibilityLabel={color} aria-pressed={value?.kind === 'symbol' && value.color === color} accessibilityState={{ selected: value?.kind === 'symbol' && value.color === color }}
        onPress={() => onChange({ kind: 'symbol', name: value?.kind === 'symbol' ? value.name : 'plug', color })}>
        <View style={{ width: t.iconSize.prominent, height: t.iconSize.prominent, borderRadius: t.radius.capsule, backgroundColor: t.colors[color] }}/>
      </GlassButton>)}
    </View>
  </View>;
}

function makeLayout(t: DesignTokens) {
  return StyleSheet.create({
    groups: { gap: t.spacing.md },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
  });
}
