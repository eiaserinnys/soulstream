import { useTranslation } from "react-i18next";
import React, { useMemo } from 'react';
import { Text } from 'react-native';
import { renderText, type NormalizedChatUiDocumentV1 } from '@soulstream/chat-ui';
import { useTokens } from '../../theme';
import { AssistantMessage } from '../events/AssistantMessage';
import { readChatUiPublication, type ChatUiRichPublication } from './chatUiPublication';
import { useChatUiController } from './ChatUiControllerProvider';
import { ChatUiErrorBoundary } from './ChatUiErrorBoundary';
import { ChatUiLinkFocusScope } from './ChatUiLinkFocusScope';
import { ChatUiNodes } from './ChatUiNodes';

type Props = Omit<React.ComponentProps<typeof AssistantMessage>, 'children' | 'textOverride' | 'notice'>;
export function ChatUiMessage(props: Props) {
  const { t: appT } = useTranslation();
  const translate = (key: string, options?: Record<string, unknown>) => appT(key.replace(/^shared\./, "shared:"), options);
  const publication = useMemo(() => readChatUiPublication(props.event.data), [props.event.data]);
  if (publication.kind === 'absent') return <AssistantMessage {...props} />;
  if (publication.kind === 'invalid') return <ChatUiLinkFocusScope><AssistantMessage {...props}
    notice={<FallbackNotice text={appT('ui:chatUi.savedTextOnError')} />} /></ChatUiLinkFocusScope>;
  if (publication.kind === 'unsupported') return <ChatUiLinkFocusScope><AssistantMessage {...props}
    textOverride={renderText(publication.document, undefined, translate)} notice={<FallbackNotice text={appT('ui:chatUi.defaultTextOnVersion')} />} /></ChatUiLinkFocusScope>;
  return <ChatUiLinkFocusScope><ChatUiErrorBoundary key={JSON.stringify([publication.uiId, publication.hash])}
    fallback={<ChatUiRenderFallback {...props} document={publication.document} />}>
    <RichMessage {...props} publication={publication} />
  </ChatUiErrorBoundary></ChatUiLinkFocusScope>;
}
function RichMessage({ publication, ...props }: Props & { publication: ChatUiRichPublication }) {
  const controller = useChatUiController(publication);
  return <AssistantMessage {...props} bubbleWidth="fill"><ChatUiNodes doc={publication.document} controller={controller}
    presentation={props.presentation ?? 'default'} /></AssistantMessage>;
}
function FallbackNotice({ text }: { text: string }) {
  const t = useTokens();
  return <Text testID="chat-ui-fallback-notice" style={{ fontSize: t.chatFontSize.meta,
    lineHeight: t.chatFontSize.meta * t.lineHeightRatio, color: t.colors.textSecondary, marginBottom: t.spacing.sm }}>{text}</Text>;
}

export function ChatUiRenderFallback({ document, ...props }: Props & { document: NormalizedChatUiDocumentV1 }) {
  const { t: appT } = useTranslation();
  const translate = (key: string, options?: Record<string, unknown>) => appT(key.replace(/^shared\./, "shared:"), options);
  return <AssistantMessage {...props} textOverride={renderText(document, undefined, translate)}
    notice={<FallbackNotice text={appT('ui:chatUi.defaultTextOnError')} />} />;
}
