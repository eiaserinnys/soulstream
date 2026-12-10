import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';
import type { McpServer, McpServerIcon } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { resolveRemoteImageSource } from '../../../lib/remote-image';
import { useAuthStore } from '../../../store/authStore';
import { useTokens } from '../../../theme';
import { RemoteImage } from '../../RemoteImage';

type Glyph = keyof typeof Ionicons.glyphMap;

const SYMBOLS: Record<string, Glyph> = {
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

/** 서버 아이콘 타일. 그림이 없거나 읽지 못하면 ID의 머리글자다. */
export function McpIcon({ server, serverUrl }: { server: Pick<McpServer, 'id' | 'icon'>; serverUrl: string }) {
  const t = useTokens();
  const jwt = useAuthStore(state => state.jwt);
  const { icon } = server;
  const size = t.iconSize.prominent;
  const initial = <Text style={[t.foundation.typography.meta, { color: t.colors.textSecondary, fontWeight: '700' }]}>{server.id.slice(0, 2).toUpperCase()}</Text>;
  const symbol = icon?.kind === 'symbol' ? SYMBOLS[icon.name] : undefined;
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{
    width: t.avatarSize.message, height: t.avatarSize.message, borderRadius: t.radius.floor,
    alignItems: 'center', justifyContent: 'center', backgroundColor: t.colors.surface,
  }}>
    {symbol ? <Ionicons name={symbol} size={size} color={t.colors.textPrimary}/>
      : icon && icon.kind !== 'symbol' ? <RemoteImage source={resolveRemoteImageSource(imagePath(icon), serverUrl, jwt)}
        style={{ width: size, height: size }} contentFit="contain" tintColor={icon.kind === 'brand' ? t.colors.textPrimary : undefined} fallback={initial}/>
        : initial}
  </View>;
}
