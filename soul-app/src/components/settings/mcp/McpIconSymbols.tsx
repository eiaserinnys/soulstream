import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { McpServerIcon } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { MCP_ICON_COLORS, MCP_ICON_SYMBOLS } from '../../../../../packages/wire-schema/src/agent_profile_mcp_icons';
import { useTokens, type DesignTokens } from '../../../theme';
import { GlassButton } from '../../GlassSurface';
import { SYMBOL_GLYPHS } from './McpIcon';

export function McpIconSymbols({ value, onChange }: { value: McpServerIcon | null; onChange(icon: McpServerIcon): void }) {
  const t = useTokens();
  const layout = useMemo(() => makeLayout(t), [t]);
  const [width, setWidth] = useState(0);
  const cell = t.hitTarget.min;
  const columns = [12, 8, 6, 4, 3, 2, 1].find(count => count * cell <= width) ?? 1;
  const colorColumns = width >= cell * 8 ? 8 : 4;
  const choice = (selected: boolean) => selected ? { backgroundColor: t.colors.accentTint } : undefined;
  return <View testID="mcp-icon-grid-container" style={layout.groups} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    {width > 0 ? <>
      <View testID="mcp-icon-symbols" style={[layout.grid, { maxWidth: columns * cell }]}>
        {MCP_ICON_SYMBOLS.map(name => <GlassButton key={name} testID={`mcp-icon-symbol-${name}`} variant="secondary" iconOnly
          accessibilityLabel={name} aria-pressed={value?.kind === 'symbol' && value.name === name} accessibilityState={{ selected: value?.kind === 'symbol' && value.name === name }}
          contentStyle={choice(value?.kind === 'symbol' && value.name === name)}
          onPress={() => onChange({ kind: 'symbol', name, color: value?.kind === 'symbol' ? value.color : MCP_ICON_COLORS[0] })}>
          <Ionicons aria-hidden name={SYMBOL_GLYPHS[name]} size={t.iconSize.prominent} color={t.colors.textPrimary}/>
        </GlassButton>)}
      </View>
      <View testID="mcp-icon-colors" style={[layout.grid, { maxWidth: colorColumns * cell }]}>
        {MCP_ICON_COLORS.map(color => <GlassButton key={color} testID={`mcp-icon-color-${color}`} variant="secondary" iconOnly
          accessibilityLabel={color} aria-pressed={value?.kind === 'symbol' && value.color === color} accessibilityState={{ selected: value?.kind === 'symbol' && value.color === color }}
          contentStyle={choice(value?.kind === 'symbol' && value.color === color)}
          onPress={() => onChange({ kind: 'symbol', name: value?.kind === 'symbol' ? value.name : 'plug', color })}>
          <View style={{ width: t.iconSize.prominent, height: t.iconSize.prominent, borderRadius: t.radius.capsule, backgroundColor: t.colors[color] }}/>
        </GlassButton>)}
      </View>
    </> : null}
  </View>;
}

function makeLayout(t: DesignTokens) {
  return StyleSheet.create({
    groups: { gap: t.spacing.md },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
  });
}
