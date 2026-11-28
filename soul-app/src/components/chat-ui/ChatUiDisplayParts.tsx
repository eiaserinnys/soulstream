import { type BadgeValue, type ChatUiState, type Node, type NormalizedChatUiDocumentV1 } from '@soulstream/chat-ui';
import { useTokens } from '../../theme';
import { StatusChip } from '../StatusChip';
import { DisplayText } from './DisplayText';
import { toneColors, useChatUiText, type ChatUiPresentation } from './chatUiDisplayStyle';

export type DisplayNode = Extract<Node, { kind: 'stats' | 'badge' | 'table' | 'list' | 'bars' | 'line' | 'steps' | 'compare' | 'flow' | 'image' | 'html' }>;
export type DisplayProps<K extends DisplayNode['kind']> = {
  node: Extract<DisplayNode, { kind: K }>; doc: NormalizedChatUiDocumentV1; state: ChatUiState; presentation: ChatUiPresentation;
};

export function ChatUiBadge({ label, tone }: BadgeValue) {
  const t = useTokens();
  const colors = toneColors(t, tone);
  return <StatusChip label={label} color={colors.text} tint={colors.fill} flush />;
}

export function DisplayLabel({ children, presentation }: { children: string; presentation: ChatUiPresentation }) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  return <DisplayText numberOfLines={1} style={[text.label, { marginBottom: t.uiSpacing.sm }]}>{children}</DisplayText>;
}
