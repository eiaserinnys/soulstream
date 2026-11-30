import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { DisplayText } from './DisplayText';
import { WebView } from 'react-native-webview';
import { chatUiHtmlDocument } from '@soulstream/chat-ui';
import { useTokens } from '../../theme';
import { AttachmentImage } from '../AttachmentImage';
import { attachmentContentUrl } from '../../lib/attachment-view';
import { chatImageSource } from '../../lib/chat-image-source';
import { useAttachmentReadContext } from '../../navigation/ContentLinkContexts';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';
import type { DisplayProps } from './ChatUiDisplayParts';
import { useChatUiText, useDisplayFrame } from './chatUiDisplayStyle';

export function ChatUiImage({ node, presentation }: DisplayProps<'image'>) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const text = useChatUiText(presentation);
  const context = useAttachmentReadContext();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  if (!context) return <DisplayText style={text.body}>{node.alt}</DisplayText>;
  const source = chatImageSource(attachmentContentUrl(node.attachment_id, context), serverUrl, jwt);
  return <View testID={`chat-ui-image-${node.id}`}>
    <AttachmentImage source={source} variant="chatRefined" chatImageRole="assistant" alt={node.alt}
      filenames={[node.alt]} accessibilityLabel={translate('app-chat:attachment.enlargeNamed', { name: node.alt })} testID={`chat-ui-image-${node.id}-picture`} />
    {node.caption ? <DisplayText style={[text.meta, { marginTop: t.uiSpacing.sm }]}>{node.caption}</DisplayText> : null}
  </View>;
}

const allowOnlyBlank = ({ url }: { url: string }) => url === 'about:blank';

export function ChatUiHtml({ node, presentation }: DisplayProps<'html'>) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { frame } = useDisplayFrame(presentation);
  const [failed, setFailed] = useState(false);
  if (failed) return <DisplayText style={text.body}>{node.alt}</DisplayText>;
  const html = chatUiHtmlDocument(node.html, {
    colorScheme: t.mode, foreground: t.colors.textPrimary, secondary: t.colors.textSecondary, accent: t.colors.accent,
    font: Platform.OS === 'ios' ? '-apple-system' : 'system-ui',
  });
  return <View style={[frame, { height: node.height }]} accessibilityLabel={node.alt}>
    <WebView testID={`chat-ui-html-${node.id}`} source={{ html }} originWhitelist={['about:blank']} javaScriptEnabled={false} allowFileAccess={false}
      onShouldStartLoadWithRequest={allowOnlyBlank} setSupportMultipleWindows={false} onError={() => setFailed(true)}
      style={{ flex: 1, backgroundColor: 'transparent' }} />
  </View>;
}
