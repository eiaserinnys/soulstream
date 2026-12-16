import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  EnrichedMarkdownText,
  type MarkdownStyle,
} from 'react-native-enriched-markdown';
import { SearchArrivalSegment } from '../chat/searchArrivalSegment';
import { chatImageSource } from '../../lib/chat-image-source';
import { segmentCardReportImages, type CardReportSegment } from '../../lib/card-report-images';
import { ChatRefinedImageGallery, getChatAttachmentFilename, useChatImageMetadata } from '../AttachmentImage';
import { DESIGN_HIT_TARGET, useTokens } from '../../theme';
import { segmentMarkdownBlockquotes, type MarkdownBlockSegment } from './blockquoteCopyModel';

const COPY_FEEDBACK_MS = 1600;
const COPY_ICON_SIZE = 16;
type CopyState = 'idle' | 'success' | 'error';

interface Props {
  markdown: string;
  markdownStyle: MarkdownStyle;
  onLinkPress?: (event: { url: string }) => void;
  presentation?: 'default' | 'manuscript';
  serverUrl?: string;
  jwt?: string | null;
}

export function CopyableAssistantMarkdown({
  markdown,
  markdownStyle,
  onLinkPress,
  presentation = 'default',
  serverUrl = '',
  jwt = null,
}: Props) {
  const segments = useMemo(
    () => presentation === 'manuscript' && serverUrl
      ? parseAssistantMarkdownImages(markdown)
      : segmentMarkdownBlockquotes(markdown),
    [markdown, presentation, serverUrl],
  );
  const galleryImages = useMemo(() => segments.flatMap((segment) => (
    segment.kind === 'images' ? segment.images.map((image) => ({
      source: chatImageSource(image.url, serverUrl, jwt),
      filename: getChatAttachmentFilename(image.url),
      alt: image.alt,
    })) : []
  )), [segments, serverUrl, jwt]);
  const galleryImagesWithMetadata = useChatImageMetadata(galleryImages, serverUrl);
  let quoteIndex = 0;
  let codeBlockIndex = 0;
  let imageIndex = 0;

  const target = useContext(SearchArrivalSegment);
  const rendered = segments.map((segment, segmentIndex) => {
    if (segment.kind === 'blockquote') {
      const currentQuoteIndex = quoteIndex;
      quoteIndex += 1;
      return (
        <BlockquoteSegment
          key={`blockquote-${segmentIndex}`}
          index={currentQuoteIndex}
          markdown={segment.markdown}
          plainText={segment.plainText}
          markdownStyle={markdownStyle}
          onLinkPress={onLinkPress}
        />
      );
    }

    if (segment.kind === 'codeBlock') {
      const currentCodeBlockIndex = codeBlockIndex;
      codeBlockIndex += 1;
      return (
        <CodeBlockSegment
          key={`codeblock-${segmentIndex}`}
          index={currentCodeBlockIndex}
          markdown={segment.markdown}
          copyText={segment.copyText}
          markdownStyle={markdownStyle}
          onLinkPress={onLinkPress}
        />
      );
    }

    if (segment.kind === 'images') {
      const startIndex = imageIndex;
      imageIndex += segment.images.length;
      return <ChatRefinedImageGallery
        key={`images-${segmentIndex}`}
        testID={`assistant-image-gallery-${segmentIndex}`}
        role="assistant"
        images={galleryImagesWithMetadata.slice(startIndex, imageIndex)}
        viewerImages={galleryImagesWithMetadata}
        startIndex={startIndex}
      />;
    }

    if (!segment.markdown.trim()) return null;
    return (
      <MarkdownSegment
        key={`markdown-${segmentIndex}`}
        testID={segments.length === 1 ? 'assistant-markdown' : `assistant-markdown-${segmentIndex}`}
        markdown={segment.markdown}
        markdownStyle={markdownStyle}
        onLinkPress={onLinkPress}
      />
    );
  });
  if (target) {
    const query = target.query.toLowerCase();
    for (const [index, part] of segments.entries()) {
      if (part.kind === 'images') continue;
      const start = part.markdown.toLowerCase().indexOf(query);
      if (start < 0) continue;
      const fraction = (start + query.length / 2) / part.markdown.length;
      rendered[index] = (
        <View
          key={`arrival-${index}`}
          collapsable={false}
          ref={view => { target.segment.current = view ? { view, fraction } : null; }}
        >
          {rendered[index]}
        </View>
      );
      break;
    }
  }
  return <>{rendered}</>;
}

export type AssistantMarkdownImagePart =
  | MarkdownBlockSegment
  | { kind: 'images'; images: Array<{ alt: string; url: string }> };

const MarkdownSegment = memo(function MarkdownSegment({
  testID,
  markdown,
  markdownStyle,
  onLinkPress,
}: {
  testID: string;
  markdown: string;
  markdownStyle: MarkdownStyle;
  onLinkPress?: Props['onLinkPress'];
}) {
  return (
    <EnrichedMarkdownText
      enableLinkPreview={false}
      testID={testID}
      markdown={markdown}
      flavor="github"
      markdownStyle={markdownStyle}
      selectable={false}
      onLinkPress={onLinkPress}
    />
  );
});

const BlockquoteSegment = memo(function BlockquoteSegment({
  index,
  markdown,
  plainText,
  markdownStyle,
  onLinkPress,
}: {
  index: number;
  markdown: string;
  plainText: string;
  markdownStyle: MarkdownStyle;
  onLinkPress?: Props['onLinkPress'];
}) {
  return (
    <CopyableBlockquote
      index={index}
      markdown={markdown}
      plainText={plainText}
      markdownStyle={markdownStyle}
      onLinkPress={onLinkPress}
    />
  );
});

const CodeBlockSegment = memo(function CodeBlockSegment({
  index,
  markdown,
  copyText,
  markdownStyle,
  onLinkPress,
}: {
  index: number;
  markdown: string;
  copyText: string;
  markdownStyle: MarkdownStyle;
  onLinkPress?: Props['onLinkPress'];
}) {
  return (
    <CopyableCodeBlock
      index={index}
      markdown={markdown}
      copyText={copyText}
      markdownStyle={markdownStyle}
      onLinkPress={onLinkPress}
      selectable={false}
    />
  );
});

/** Split only standalone image rows in ordinary assistant Markdown segments. */
export function parseAssistantMarkdownImages(markdown: string): AssistantMarkdownImagePart[] {
  const parts: AssistantMarkdownImagePart[] = [];
  for (const block of segmentMarkdownBlockquotes(markdown)) {
    if (block.kind === 'blockquote' || block.kind === 'codeBlock') {
      parts.push(block);
      continue;
    }
    appendMarkdownImageRuns(parts, segmentCardReportImages(block.markdown));
  }
  return parts;
}

function appendMarkdownImageRuns(
  target: AssistantMarkdownImagePart[],
  segments: CardReportSegment[],
) {
  let images: Array<{ alt: string; url: string }> = [];
  let whitespace = '';
  const flushImages = (appendWhitespace: boolean) => {
    if (images.length > 0) target.push({ kind: 'images', images });
    images = [];
    if (appendWhitespace && whitespace) target.push({ kind: 'markdown', markdown: whitespace });
    whitespace = '';
  };

  for (const segment of segments) {
    if (segment.kind === 'image') {
      images.push({ alt: segment.alt, url: segment.url });
      continue;
    }
    if (images.length > 0 && !segment.markdown.trim()) {
      whitespace += segment.markdown;
      continue;
    }
    flushImages(true);
    if (segment.markdown) target.push(segment);
  }
  flushImages(false);
}

export function CopyableBlockquote({
  index,
  markdown,
  plainText,
  markdownStyle,
  onLinkPress,
}: {
  index: number;
  markdown: string;
  plainText: string;
  markdownStyle: MarkdownStyle;
  onLinkPress?: Props['onLinkPress'];
}) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(), []);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');

  useEffect(() => () => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
  }, []);

  const copyQuote = async () => {
    let feedback: string;
    try {
      await Clipboard.setStringAsync(plainText);
      setCopyState('success');
      feedback = translate('ui:markdown.quoteCopied');
    } catch {
      setCopyState('error');
      feedback = translate('ui:markdown.quoteCopyFailed');
    }
    AccessibilityInfo.announceForAccessibility(feedback);

    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setCopyState('idle');
      resetTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  };

  const feedback = copyState === 'success'
    ? translate('ui:markdown.quoteCopied')
    : copyState === 'error'
      ? translate('ui:markdown.quoteCopyFailed')
      : '';

  return (
    <View style={styles.quoteFrame}>
      <EnrichedMarkdownText
      enableLinkPreview={false}
        testID={`assistant-blockquote-content-${index}`}
        markdown={markdown}
        flavor="github"
        markdownStyle={markdownStyle}
        containerStyle={styles.quoteContent}
        selectable={false}
        onLinkPress={onLinkPress}
      />
      <Pressable
        testID={`blockquote-copy-button-${index}`}
        accessibilityRole="button"
        accessibilityLabel={translate('ui:markdown.copyQuote')}
        onPress={() => void copyQuote()}
        style={styles.copyButton}
      >
        <Ionicons
          testID={`blockquote-copy-icon-${index}`}
          name={copyState === 'success' ? 'checkmark' : 'copy-outline'}
          size={COPY_ICON_SIZE}
          color={t.colors.textMuted}
          style={styles.copyIcon}
        />
      </Pressable>
      <Text
        testID={`blockquote-copy-feedback-${index}`}
        accessibilityLiveRegion="polite"
        style={styles.srOnly}
      >
        {feedback}
      </Text>
    </View>
  );
}

export function CopyableCodeBlock({
  index,
  markdown,
  copyText,
  markdownStyle,
  onLinkPress,
  selectable = true,
}: {
  index: number;
  markdown: string;
  copyText: string;
  markdownStyle: MarkdownStyle;
  onLinkPress?: Props['onLinkPress'];
  selectable?: boolean;
}) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(), []);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');

  useEffect(() => () => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
  }, []);

  const copyCode = async () => {
    let feedback: string;
    try {
      await Clipboard.setStringAsync(copyText);
      setCopyState('success');
      feedback = translate('ui:markdown.codeCopied');
    } catch {
      setCopyState('error');
      feedback = translate('ui:markdown.codeCopyFailed');
    }
    AccessibilityInfo.announceForAccessibility(feedback);

    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setCopyState('idle');
      resetTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  };

  const feedback = copyState === 'success'
    ? translate('ui:markdown.codeCopied')
    : copyState === 'error'
      ? translate('ui:markdown.codeCopyFailed')
      : '';

  return (
    <View
      testID={`codeblock-copy-frame-${index}`}
      style={[
        styles.codeFrame,
        {
          backgroundColor: markdownStyle?.codeBlock?.backgroundColor ?? t.colors.surfaceCode,
          borderRadius: markdownStyle?.codeBlock?.borderRadius ?? t.radius.floor,
          marginTop: markdownStyle?.codeBlock?.marginTop,
          marginBottom: markdownStyle?.codeBlock?.marginBottom,
        },
      ]}
    >
      <EnrichedMarkdownText
      enableLinkPreview={false}
        testID={`codeblock-markdown-${index}`}
        markdown={markdown}
        flavor="github"
        markdownStyle={{
          ...markdownStyle,
          codeBlock: {
            ...markdownStyle?.codeBlock,
            marginTop: 0,
            marginBottom: 0,
          },
        }}
        containerStyle={styles.codeContent}
        selectable={selectable}
        onLinkPress={onLinkPress}
      />
      <Pressable
        testID={`codeblock-copy-button-${index}`}
        accessibilityRole="button"
        accessibilityLabel={translate('ui:markdown.copyCode')}
        accessibilityState={{ busy: false }}
        onPress={() => void copyCode()}
        style={styles.copyButton}
      >
        <Ionicons
          testID={`codeblock-copy-icon-${index}`}
          name={copyState === 'success' ? 'checkmark' : 'copy-outline'}
          size={COPY_ICON_SIZE}
          color={copyState === 'success' ? t.colors.statusCompleted : t.colors.textMuted}
          style={styles.copyIcon}
        />
      </Pressable>
      <Text
        testID={`codeblock-copy-feedback-${index}`}
        accessibilityLiveRegion="polite"
        style={styles.srOnly}
      >
        {feedback}
      </Text>
    </View>
  );
}

function makeStyles() {
  return StyleSheet.create({
    codeFrame: {
      position: 'relative',
      minHeight: DESIGN_HIT_TARGET.min,
      justifyContent: 'center',
    },
    codeContent: {
      paddingRight: DESIGN_HIT_TARGET.min,
    },
    quoteFrame: {
      position: 'relative',
    },
    quoteContent: {
      paddingRight: DESIGN_HIT_TARGET.min,
    },
    copyButton: {
      position: 'absolute',
      top: 0,
      right: 0,
      width: DESIGN_HIT_TARGET.min,
      height: DESIGN_HIT_TARGET.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    copyIcon: {
      opacity: 0.75,
    },
    srOnly: {
      position: 'absolute',
      width: 1,
      height: 1,
      opacity: 0,
    },
  });
}
