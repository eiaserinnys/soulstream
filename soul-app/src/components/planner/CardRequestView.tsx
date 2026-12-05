import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, View, type TextStyle } from 'react-native';
import { cardAttachmentUrl, parseCardRequest } from '../../lib/card-attachments';
import { cardImageSource } from '../../lib/card-image-source';
import type { CardAttachment } from '../../../../packages/wire-schema/src/card_attachments';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { AttachmentImage } from '../AttachmentImage';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { cardDetailStyles } from './CardDetail.styles';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { AttachmentBlockProvider, useAttachmentReadContext } from '../../navigation/ContentLinkContexts';
import { segmentCardReportImages } from '../../lib/card-report-images';
import { extractCardBodyLinks, withCardBodyReferences } from '../../lib/card-body-attachments';
import { parseExactAttachmentLink, scopedAttachmentUrl } from '../../lib/attachment-link-view';
import { PlannerMarkdownText } from './PlannerMarkdownText';
import { cardPreviewText } from './cardPreviewText';
import type { AttachmentReadContext } from '../../../../packages/wire-schema/src/attachments';

/** Card messages use the same image surface as chat; file names remain links. */
export function CardRequestView({ request, attachments: files = [], bodyStyle, numberOfLines, collapseBlankLines = false,
  attachmentImageVariant = 'default', readContext, timeline = false }: {
  request: string; attachments?: readonly CardAttachment[]; bodyStyle?: TextStyle; numberOfLines?: number;
  collapseBlankLines?: boolean; attachmentImageVariant?: 'default' | 'cardCheckItem'; readContext?: AttachmentReadContext; timeline?: boolean;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const inheritedContext = useAttachmentReadContext();
  const context = readContext ?? inheritedContext;
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const jwt = useAuthStore((state) => state.jwt);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const { text, attachments: legacy } = parseCardRequest(request, serverUrl);
  const renderMarkdown = numberOfLines === undefined;
  const displayText = renderMarkdown
    ? (collapseBlankLines ? text.replace(/(?:\r?\n[ \t]*){2,}/g, '\n') : text)
    : cardPreviewText(text, collapseBlankLines);
  const attachments = [...legacy.map((item) => ({ ...item, mimeType: undefined as string | undefined })),
    ...files.map((file) => ({ name: file.name,
      url: cardAttachmentUrl(serverUrl, file.nodeId, file.path), image: file.mimeType.startsWith('image/'), mimeType: file.mimeType }))];
  const bodyLinks = extractCardBodyLinks(text);
  const links = [...bodyLinks, ...attachments.map(({ url: href, name: label }) => ({ href, label }))];
  const openContentLink = useOpenContentLink(context, links);
  const internal = (url: string) => !!parseExactAttachmentLink(url, serverUrl);
  const source = (url: string) => cardImageSource(scopedAttachmentUrl(url, serverUrl, context), serverUrl, jwt);
  const images = attachments.filter((attachment) => attachment.image);
  const sources = images.map((image) => source(image.url));
  // Full body attachment taps must not also fold the surrounding timeline entry.
  const ownsBodyTouches = numberOfLines === undefined;
  const webClickBoundary = ownsBodyTouches && Platform.OS === 'web' ? { onClick: (event: { stopPropagation(): void }) => event.stopPropagation() } : {};
  return <AttachmentBlockProvider links={links}><View style={styles.bodyStack} {...webClickBoundary} onStartShouldSetResponder={() => ownsBodyTouches} onResponderTerminationRequest={() => true}>
    {displayText && renderMarkdown ? segmentCardReportImages(displayText).map((part, index) => part.kind === 'markdown'
      ? part.markdown.trim() ? <PlannerMarkdownText key={index} markdown={withCardBodyReferences(part.markdown, displayText)} variant={timeline ? 'timeline' : 'card'} textAlign="left" readContext={context} /> : null
      : <AttachmentImage key={index} testID={`card-request-body-image-${index}`} source={source(part.url)} accessibilityLabel={part.alt || translate('ui:attachment.image')}
        onOpen={internal(part.url) ? restoreFocus => { void openContentLink(part.url, part.alt, restoreFocus); } : undefined} />) : displayText ? <Text testID={timeline ? 'card-timeline-body-preview' : undefined} style={[styles.body, timeline && t.foundation.typography.body, bodyStyle]} numberOfLines={numberOfLines} ellipsizeMode="tail" selectable>{displayText}</Text> : null}
    {attachments.map((attachment, index) => attachment.image
      ? <AttachmentImage key={`${attachment.url}-${index}`} testID={`card-request-image-${index}`} accessibilityLabel={attachment.name}
        onOpen={internal(attachment.url) ? restoreFocus => { void openContentLink(attachment.url, attachment.name, restoreFocus); } : undefined}
        mimeType={attachment.mimeType} filename={attachment.name}
        mimeTypes={images.map(image => image.mimeType)}
        source={source(attachment.url)} sources={sources} index={images.indexOf(attachment)} variant={attachmentImageVariant} />
      : <CompactTouchTarget key={`${attachment.url}-${index}`} accessibilityRole="link" accessibilityLabel={attachment.name}
        frameStyle={{ alignSelf: 'flex-start' }} onPress={() => { void openContentLink(attachment.url, attachment.name); }}>
        <Text style={[styles.body, timeline && t.foundation.typography.body, bodyStyle, { color: t.colors.link }]}>{attachment.name}</Text>
      </CompactTouchTarget>)}
  </View></AttachmentBlockProvider>;
}
