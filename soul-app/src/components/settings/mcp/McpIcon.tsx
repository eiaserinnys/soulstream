import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';
import type { McpServer, McpServerIcon } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { brandColors, MCP_ICON_COLORS } from '../../../../../packages/wire-schema/src/agent_profile_mcp_icons';
import { resolveRemoteImageSource } from '../../../lib/remote-image';
import { useAuthStore } from '../../../store/authStore';
import { useTokens } from '../../../theme';
import { RemoteImage } from '../../RemoteImage';

type Glyph = keyof typeof Ionicons.glyphMap;
export const SYMBOL_GLYPHS: Record<string, Glyph> = {
  'book-open': 'book-outline', layers: 'layers-outline', database: 'server-outline', search: 'search-outline',
  'git-branch': 'git-branch-outline', presentation: 'easel-outline', sparkles: 'sparkles-outline', 'layout-grid': 'grid-outline',
  terminal: 'terminal-outline', globe: 'globe-outline', wrench: 'construct-outline', plug: 'extension-puzzle-outline',
  users: 'people-outline', 'message-square': 'chatbox-outline', 'file-text': 'document-text-outline', cloud: 'cloud-outline',
  shield: 'shield-outline', cpu: 'hardware-chip-outline', bot: 'happy-outline', 'code-2': 'code-slash-outline',
  folder: 'folder-outline', calendar: 'calendar-outline', mail: 'mail-outline', lock: 'lock-closed-outline',
};

const imagePath = (icon: Exclude<McpServerIcon, { kind: 'symbol' }>) => icon.kind === 'brand'
  ? `/brand-icons/icons/${encodeURIComponent(icon.slug)}.svg`
  : icon.url ?? `/api/mcp/server-icons/${encodeURIComponent(icon.ref)}?v=${encodeURIComponent(icon.content_hash)}`;

export function McpIcon({ server, serverUrl }: { server: Pick<McpServer, 'id' | 'icon'>; serverUrl: string }) {
  const t = useTokens();
  const jwt = useAuthStore(state => state.jwt);
  const { icon } = server;
  const size = t.iconSize.prominent;
  let hash = 0;
  for (const char of server.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const colorName = icon?.kind === 'symbol' ? icon.color : MCP_ICON_COLORS[hash % MCP_ICON_COLORS.length];
  const color = MCP_ICON_COLORS.includes(colorName as typeof MCP_ICON_COLORS[number]) ? t.colors[colorName as typeof MCP_ICON_COLORS[number]] : t.colors.textPrimary;
  const brand = icon?.kind === 'brand' ? brandColors(icon.hex) : null;
  const foreground = brand ? (t.mode === 'dark' ? brand.darkFg : brand.fg) : color;
  const background = brand ? (t.mode === 'dark' ? brand.darkBg : brand.bg)
    : `rgba(${parseInt(color.slice(1, 3), 16)}, ${parseInt(color.slice(3, 5), 16)}, ${parseInt(color.slice(5, 7), 16)}, 0.14)`;
  const initial = <Text style={[t.foundation.typography.meta, { color: foreground, fontWeight: '700' }]}>{server.id.slice(0, 2).toUpperCase()}</Text>;
  const symbol = icon?.kind === 'symbol' ? SYMBOL_GLYPHS[icon.name] : undefined;
  return <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{
    width: t.avatarSize.message, height: t.avatarSize.message, borderRadius: t.radius.floor,
    alignItems: 'center', justifyContent: 'center', backgroundColor: background,
  }}>
    {symbol ? <Ionicons name={symbol} size={size} color={foreground}/>
      : icon && icon.kind !== 'symbol' ? <RemoteImage source={resolveRemoteImageSource(imagePath(icon), serverUrl, jwt)}
        style={{ width: size, height: size }} contentFit="contain" tintColor={icon.kind === 'brand' ? foreground : undefined} fallback={initial}/>
        : initial}
  </View>;
}
