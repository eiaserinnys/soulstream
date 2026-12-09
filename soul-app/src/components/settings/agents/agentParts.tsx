import type { RefObject } from 'react';
import { AccessibilityInfo, Platform, Text, View, type TextInput } from 'react-native';
import type { PresetNodeState } from '../../../../../packages/wire-schema/src/agent_profile';
import { resolveRemoteImageSource } from '../../../lib/remote-image';
import { useAuthStore } from '../../../store/authStore';
import { useTokens } from '../../../theme';
import { RemoteImage } from '../../RemoteImage';

export function useIdentifierStyle() {
  const t = useTokens();
  return { ...t.foundation.typography.mono, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' };
}

export function AgentFace({ serverUrl, uri, name, large = false }: { serverUrl: string; uri: string; name: string; large?: boolean }) {
  const t = useTokens();
  const jwt = useAuthStore(state => state.jwt);
  const size = large ? t.avatarSize.session : t.avatarSize.message;
  const frame = { width: size, height: size, borderRadius: t.foundation.radius.capsule };
  const initial = <View style={[frame, { backgroundColor: t.colors.border, alignItems: 'center', justifyContent: 'center' }]}>
    <Text style={[t.foundation.typography.body, { color: t.colors.textSecondary, fontWeight: '600' }]}>{name.charAt(0)}</Text>
  </View>;
  return uri ? <RemoteImage source={resolveRemoteImageSource(uri, serverUrl, jwt)} style={frame} fallback={initial}/> : initial;
}

export function AgentNodeDots({ nodes }: { nodes: { label: string; state: PresetNodeState }[] }) {
  const t = useTokens();
  const colors = { on: t.colors.success, warning: t.colors.warning, off: t.colors.textDisabled };
  if (!nodes.length) return null;
  return <View style={{ flexDirection: 'row', gap: t.spacing.xs }}>
    {nodes.map(node => <View key={node.label} accessible accessibilityRole="image" accessibilityLabel={node.label}
      style={{ width: t.spacing.sm, height: t.spacing.sm, borderRadius: t.foundation.radius.capsule, backgroundColor: colors[node.state] }}/>)}
  </View>;
}

/** 누른 뒤 초점을 사용자가 다음에 쓸 요소로 옮긴다. */
export function focusElement(target: RefObject<View | TextInput | null>) {
  const node = target.current;
  if (!node) return;
  if (Platform.OS === 'web' || 'isFocused' in node) (node as unknown as { focus(): void }).focus();
  else AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
}

/** 웹에서 요소를 스크롤 영역 가운데로 보인다. 앱은 접근성 초점이 스크롤을 맡는다. */
export function revealElement(target: RefObject<View | null>) {
  const node = target.current as unknown as HTMLElement | null;
  if (Platform.OS === 'web') node?.scrollIntoView({ block: 'center' });
}
