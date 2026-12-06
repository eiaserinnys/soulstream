import { usePublishOrigins } from '../store/publishOriginsStore';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { createApiClient } from '../api/client';
import {
  attachmentMediaKind,
  attachmentMediaMimeType,
  isHtmlAttachmentView,
  isMarkdownAttachmentView,
  isPdfAttachmentView,
  type AttachmentMediaKind,
  type AttachmentView,
} from '../lib/attachment-view';
import { attachmentPdfViewerUri, releaseTemporaryAttachmentFile } from '../lib/attachment-pdf';
import { captureAuthScope } from '../lib/auth-scope';
import { buildCustomViewBindings, escapeHtml, renderDocumentHtml } from '../lib/custom-view-renderer';
import { LIGHT_COLORS } from '../theme/colors';
import { createSessionVisualRoles, useTokens } from '../theme';
import { GlassButton } from './GlassSurface';
import { AttachmentMetadataPreview } from './AttachmentMetadataPreview';
import { ImageViewerModal } from './ImageViewerModal';
import { PlannerMarkdownText } from './planner/PlannerMarkdownText';
import { attachmentImageSource } from '../lib/attachment-image-source';
import { WebView } from 'react-native-webview';
import { webViewContentLinks } from '../lib/webview-content-links';
import { useOpenContentLink } from '../hooks/useOpenContentLink';
import { useSettingsStore } from '../store/settingsStore';

export type AttachmentOriginalSaveHandler = (
  view: AttachmentView,
  anchor?: number,
) => Promise<'shared' | 'cancelled' | void>;
export type AttachmentTextContent = { text: string; truncated: boolean };

type PreviewState =
  | { kind: 'loading' }
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'markdown'; text: string; truncated: boolean }
  | { kind: 'html'; text: string; truncated: boolean }
  | { kind: 'pdf'; uri: string }
  | { kind: 'empty' }
  | { kind: 'media'; mediaKind: AttachmentMediaKind; uri: string; mimeType: string | null }
  | { kind: 'info' }
  | { kind: 'unavailable'; messageKey: string }
  | { kind: 'failed'; messageKey: string; retryable: boolean };

const CUSTOM_VIEW_BINDINGS = buildCustomViewBindings(null, {});

export async function saveAttachmentOriginalView(
  view: AttachmentView,
  anchor?: number,
): Promise<'shared' | 'cancelled'> {
  const scope = captureAuthScope();
  if (Platform.OS === 'web') {
    const saver = await import('../lib/attachment-save.web');
    return saver.saveAttachmentOriginal({ view, scope });
  }
  const saver = await import('../lib/attachment-save.native');
  return saver.saveAttachmentOriginal({ view, scope, anchor });
}

export function AttachmentPreviewModal({ item, items = [item], initialIndex = 0, onClose, onSaveOriginal, textContent }: {
  item: AttachmentView;
  items?: readonly AttachmentView[];
  initialIndex?: number;
  onClose(): void;
  onSaveOriginal?: AttachmentOriginalSaveHandler;
  textContent?: AttachmentTextContent;
}) {
  const scope = captureAuthScope();
  const [resolved, setResolved] = useState<Record<string, AttachmentView>>({});
  const onResolved = useCallback((key: string, view: AttachmentView) => setResolved(previous => ({ ...previous, [key]: view })), []);
  const views = items.map(entry => resolved[entry.key] ?? entry);
  // A bundle that holds a readable document opens whole in the document layout so
  // paging never moves the header, close, save, or paging controls.
  const layout = views.some(view => isHtmlAttachmentView(view) || isMarkdownAttachmentView(view)
    || isPdfAttachmentView(view)) ? 'document' : 'media';
  return <View testID="attachment-preview-modal">
    <ImageViewerModal variant="chatRefined" layout={layout} items={views} initialIndex={initialIndex} onClose={onClose}
      sources={views.map(entry => entry.previewKind === 'image' && entry.source.kind === 'ready'
        ? attachmentImageSource({ ...entry, source: entry.source }, scope.serverUrl, scope.jwt) : {})}
      renderAttachment={(entry) => entry.loadMetadata ? <AttachmentMetadataPreview key={entry.key} item={entry} onResolved={onResolved} /> : <AttachmentPreviewContent key={entry.key} item={entry}
        {...(entry.key === item.key && textContent ? { textContent } : {})} />}
      onSaveOriginal={async (index, anchor) => { await (onSaveOriginal ?? saveAttachmentOriginalView)(views[index], anchor); }} />
  </View>;
}

function AttachmentPreviewContent({ item, textContent }: { item: AttachmentView; textContent?: AttachmentTextContent }) {
  const origins = usePublishOrigins();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const openContentLink = useOpenContentLink(item.readContext);
  const t = useTokens();
  const { t: translate } = useTranslation();
  const attachment = createSessionVisualRoles(t).chat.attachment;
  const html = isHtmlAttachmentView(item);
  const markdown = !html && item.previewKind === 'text' && isMarkdownAttachmentView(item);
  const pdf = !html && !markdown && isPdfAttachmentView(item);
  const mediaKind = attachmentMediaKind(item);
  const [state, setState] = useState<PreviewState>(() => initialPreviewState(item));
  const [retryKey, setRetryKey] = useState(0);
  const latestItem = useRef(item);
  latestItem.current = item;
  const previewIdentity = JSON.stringify([item.key, item.name, item.mimeType, item.previewKind, item.readContext, item.source.kind === 'ready' ? [item.source.attachmentId, item.source.originalUrl, item.source.previewUrl] : item.source.availability, item.byteSize, item.pdfCache, item.revision]);
  useEffect(() => {
    const item = latestItem.current;
    if (textContent) {
      setState(html ? { kind: 'html', ...textContent }
        : markdown ? { kind: 'markdown', ...textContent } : { kind: 'text', ...textContent });
      return;
    }
    if (item.source.kind === 'unavailable') {
      setState(initialPreviewState(item));
      return;
    }
    if (pdf) {
      const source = item.source;
      if (Platform.OS === 'android') {
        setState({ kind: 'info' });
        return;
      }
      if (item.byteSize === 0) {
        setState({ kind: 'empty' });
        return;
      }
      const controller = new AbortController();
      const scope = captureAuthScope();
      const pdfSource = attachmentImageSource({ ...item, source }, scope.serverUrl, scope.jwt);
      let blobUri: string | null = null;
      let temporaryPdfUri: string | null = null;
      setState({ kind: 'loading' });
      void attachmentPdfViewerUri({
        uri: pdfSource.uri,
        ...(pdfSource.headers ? { headers: pdfSource.headers } : {}),
        cacheKey: source.attachmentId,
        cache: item.pdfCache,
        signal: controller.signal,
      })
        .then((uri) => {
          if (controller.signal.aborted) {
            releaseBlobUri(uri.startsWith('blob:') ? uri : null);
            if (item.pdfCache === 'none' && uri.startsWith('file:') && uri !== pdfSource.uri) releaseTemporaryAttachmentFile(uri);
            return;
          }
          if (uri.startsWith('blob:') && uri !== pdfSource.uri) blobUri = uri;
          if (item.pdfCache === 'none' && uri.startsWith('file:') && uri !== pdfSource.uri) temporaryPdfUri = uri;
          setState({ kind: 'pdf', uri });
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setState(readFailureState(error));
        });
      return () => {
        controller.abort();
        releaseBlobUri(blobUri);
        if (temporaryPdfUri) releaseTemporaryAttachmentFile(temporaryPdfUri);
        blobUri = null;
      };
    }
    if (mediaKind !== null) {
      const source = item.source;
      if (item.byteSize === 0) {
        setState({ kind: 'empty' });
        return;
      }
      if (source.previewUrl && /^file:/i.test(source.previewUrl)) {
        setState({
          kind: 'media',
          mediaKind,
          uri: source.previewUrl,
          mimeType: attachmentMediaMimeType(item),
        });
        return;
      }

      const controller = new AbortController();
      const scope = captureAuthScope();
      const api = createApiClient(scope.serverUrl, { authScope: scope });
      let loadedUri: string | null = null;
      const releaseLoadedUri = () => {
        if (item.loadMedia && loadedUri?.startsWith('file:') && loadedUri !== source.previewUrl) releaseTemporaryAttachmentFile(loadedUri);
        loadedUri = null;
      };
      setState({ kind: 'loading' });
      const read = item.loadMedia
        ? item.loadMedia(controller.signal)
        : api.readAttachmentMedia(source.attachmentId, item.readContext!, controller.signal, {
            mimeType: item.mimeType,
            name: item.name,
          });
      void read
        .then(({ uri, mimeType }) => {
          loadedUri = uri;
          if (controller.signal.aborted) {
            releaseLoadedUri();
            return;
          }
          setState({ kind: 'media', mediaKind, uri, mimeType: mimeType ?? attachmentMediaMimeType(item) });
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setState(readFailureState(error));
        });
      return () => {
        controller.abort();
        releaseLoadedUri();
      };
    }
    if ((!html && item.previewKind !== 'text') || item.source.kind !== 'ready' || item.byteSize === 0) {
      setState(initialPreviewState(item));
      return;
    }
    const controller = new AbortController();
    const scope = captureAuthScope();
    const source = item.source;
    setState({ kind: 'loading' });
    const read = item.loadText
      ? item.loadText(controller.signal)
      : createApiClient(scope.serverUrl, { authScope: scope })
        .readAttachmentText(source.attachmentId, item.readContext!, controller.signal);
    void read
      .then(({ text, truncated }) => {
        if (!controller.signal.aborted) setState(html ? { kind: 'html', text, truncated }
          : markdown ? { kind: 'markdown', text, truncated } : { kind: 'text', text, truncated });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState(readFailureState(error));
      });
    return () => controller.abort();
  }, [previewIdentity, retryKey, textContent, html, markdown, mediaKind, pdf]);

  const htmlDocument = useMemo(
    () => state.kind === 'html' ? renderDocumentHtml(state.text, CUSTOM_VIEW_BINDINGS, origins) : null,
    [state, origins],
  );
  // The document page uses the whole frame; text and states keep the padded, centered box.
  const fullBleed = (state.kind === 'html' && state.text.length > 0)
    || (state.kind === 'media' && state.mediaKind === 'video');
  const markdownDocument = state.kind === 'markdown' && state.text.length > 0;
  return <View style={{ flex: 1, width: '100%', ...(fullBleed ? null : {
    padding: t.spacing.md,
    ...(!markdownDocument ? { alignItems: 'center', justifyContent: 'center' } : null),
  }) }}>
    {renderPreviewState(state, t, attachment)}
  </View>;

  function renderPreviewState(current: PreviewState, tokens: ReturnType<typeof useTokens>, roles: ReturnType<typeof createSessionVisualRoles>['chat']['attachment']) {
    if (current.kind === 'loading') return <ActivityIndicator testID="attachment-preview-loading" color={tokens.colors.accent} />;
    if (current.kind === 'info') {
      return <View accessibilityLabel={translate('app-chat:attachment.fileWithExtension', { extension: fileExtension(item.name) })} style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name="document-outline" size={tokens.foundation.iconFrame.standard} color={roles.textMuted} />
        <Text style={{ ...tokens.foundation.typography.meta, color: roles.textMuted }}>{fileExtension(item.name)}</Text>
      </View>;
    }
    if (current.kind === 'empty') {
      return <Text style={{ ...tokens.foundation.typography.body, color: tokens.colors.textPrimary }}>{translate('ui:attachment.emptyFile')}</Text>;
    }
    if (current.kind === 'unavailable' || current.kind === 'failed') {
      return <View style={{ alignItems: 'center', gap: tokens.spacing.sm }}>
        <Text style={{ ...tokens.foundation.typography.body, color: tokens.colors.textPrimary, textAlign: 'center' }}>{translate(current.messageKey)}</Text>
        {current.kind === 'failed' && current.retryable ? <GlassButton size="card" onPress={() => setRetryKey((key) => key + 1)}>
          <Text style={{ ...tokens.foundation.typography.body, color: tokens.colors.textPrimary }}>{translate('sessions:retry')}</Text>
        </GlassButton> : null}
      </View>;
    }
    if (current.kind === 'media') {
      if (Platform.OS === 'web') {
        const tagName = current.mediaKind;
        const commonProps = {
          controls: true,
          preload: 'metadata' as const,
          src: current.uri,
          'aria-label': item.name,
          onError: () => setState({ kind: 'failed', messageKey: 'app-chat:attachment.previewUnopenable', retryable: false }),
        };
        if (current.mediaKind === 'video') {
          return <View testID="attachment-preview-video" style={{
            flex: 1,
            width: '100%',
            height: '100%',
            alignItems: 'center',
            justifyContent: 'center',
          }}>{React.createElement(tagName, {
            ...commonProps,
            playsInline: true,
            style: { width: '100%', height: '100%', maxHeight: '100%', objectFit: 'contain', outline: 'none' },
          })}</View>;
        }
        return <View testID="attachment-preview-audio" style={{
          width: '100%',
          alignItems: 'center',
          justifyContent: 'center',
        }}>{React.createElement(tagName, {
          ...commonProps,
          style: { width: '100%', maxWidth: 420, outline: 'none' },
        })}</View>;
      }
      return <WebView
        testID={current.mediaKind === 'video' ? 'attachment-preview-video' : 'attachment-preview-audio'}
        source={{
          html: buildMediaPreviewHtml(current.mediaKind, current.uri, current.mimeType, item.name),
          baseUrl: current.uri.startsWith('file:')
            ? current.uri.slice(0, current.uri.lastIndexOf('/') + 1)
            : `${new URL(current.uri).origin}/`,
        }}
        originWhitelist={['*']}
        // WKWebView media controls do not work with JavaScript disabled (WebKit bug 178040).
        javaScriptEnabled
        allowFileAccess
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        scrollEnabled={false}
        style={{ flex: 1, width: '100%', backgroundColor: 'transparent' }}
        onError={() => setState({ kind: 'failed', messageKey: 'ui:attachment.previewFailed', retryable: true })}
      />;
    }
    if (current.kind === 'pdf') {
      return Platform.OS === 'web'
        ? <View testID="attachment-preview-pdf" style={{ flex: 1, width: '100%' }}>
          {React.createElement('iframe', {
            src: current.uri,
            title: item.name,
            'aria-label': item.name,
            style: { border: 0, width: '100%', height: '100%', display: 'block', backgroundColor: LIGHT_COLORS.background },
          })}
        </View>
        : <WebView
          testID="attachment-preview-pdf"
          source={{ uri: current.uri }}
          originWhitelist={['*']}
          javaScriptEnabled={false}
          style={{ flex: 1, width: '100%', backgroundColor: 'transparent' }}
          onError={() => setState({ kind: 'failed', messageKey: 'ui:attachment.previewFailed', retryable: true })}
        />;
    }
    if (current.text.length === 0) {
      return <Text style={{ ...tokens.foundation.typography.body, color: tokens.colors.textPrimary }}>{translate('ui:attachment.emptyFile')}</Text>;
    }
    if (current.kind === 'html') {
      return <>
        <WebView testID="attachment-preview-html" source={{ html: htmlDocument ?? '' }}
          {...webViewContentLinks(serverUrl, openContentLink, origins)} javaScriptEnabled allowFileAccess={false}
          scrollEnabled style={{ flex: 1, width: '100%', backgroundColor: LIGHT_COLORS.background }} />
        {current.truncated ? <Text style={{ ...roles.metadata, color: roles.textMuted, padding: tokens.spacing.sm }}>{translate('app-chat:attachment.truncated')}</Text> : null}
      </>;
    }
    if (current.kind === 'markdown') {
      return <ScrollView testID="attachment-preview-markdown" style={{ flex: 1, width: '100%' }}
        contentContainerStyle={{ gap: tokens.spacing.sm }}>
        <PlannerMarkdownText markdown={current.text} readContext={item.readContext} />
        {current.truncated ? <Text style={{ ...roles.metadata, color: roles.textMuted }}>{translate('app-chat:attachment.truncated')}</Text> : null}
      </ScrollView>;
    }
    // Plain text, logs, and JSON keep their column alignment; the text stays selectable.
    return <ScrollView testID="attachment-preview-text" style={{ flex: 1, width: '100%' }} contentContainerStyle={{ gap: tokens.spacing.sm }}>
      <Text selectable style={{ ...tokens.foundation.typography.mono, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', color: tokens.colors.textPrimary }}>{current.text}</Text>
      {current.truncated ? <Text style={{ ...roles.metadata, color: roles.textMuted }}>{translate('app-chat:attachment.truncated')}</Text> : null}
    </ScrollView>;
  }
}

function initialPreviewState(item: AttachmentView): PreviewState {
  if (item.source.kind === 'unavailable') {
    const messageKey = item.source.availability === 'missing' ? 'ui:attachment.missing'
      : item.source.availability === 'unavailable' ? 'app-chat:attachment.unavailable' : 'app-chat:attachment.unverified';
    return { kind: 'unavailable', messageKey };
  }
  const mediaKind = attachmentMediaKind(item);
  if (mediaKind !== null) return item.byteSize === 0 ? { kind: 'empty' } : { kind: 'loading' };
  const html = isHtmlAttachmentView(item);
  const markdown = !html && item.previewKind === 'text' && isMarkdownAttachmentView(item);
  if (!html && !markdown && isPdfAttachmentView(item)) {
    if (item.byteSize === 0) return { kind: 'empty' };
    return Platform.OS === 'android' ? { kind: 'info' } : { kind: 'loading' };
  }
  if (html || item.previewKind === 'text') {
    if (item.byteSize === 0) return html ? { kind: 'html', text: '', truncated: false }
      : markdown ? { kind: 'markdown', text: '', truncated: false } : { kind: 'text', text: '', truncated: false };
    return { kind: 'loading' };
  }
  return { kind: 'info' };
}

function releaseBlobUri(uri: string | null): void {
  if (uri?.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(uri);
  }
}

function readFailureState(error: unknown): PreviewState {
  const kind = typeof error === 'object' && error !== null && 'kind' in error
    ? (error as { kind?: string }).kind : undefined;
  if (kind === 'denied') return { kind: 'failed', messageKey: 'app-chat:attachment.accessDenied', retryable: false };
  if (kind === 'not-found') return { kind: 'failed', messageKey: 'ui:attachment.missing', retryable: false };
  if (kind === 'unauthorized') return { kind: 'failed', messageKey: 'app-chat:attachment.signInRequired', retryable: false };
  if (kind === 'conflict') return { kind: 'failed', messageKey: 'app-chat:attachment.requestUnverified', retryable: false };
  if (kind === 'retryable') return { kind: 'failed', messageKey: 'ui:attachment.previewFailed', retryable: true };
  return { kind: 'failed', messageKey: 'app-chat:attachment.previewUnopenable', retryable: false };
}

function fileExtension(name: string): string {
  const extension = name.split('.').pop() ?? '';
  return extension && extension !== name ? extension.toUpperCase() : '';
}

function buildMediaPreviewHtml(
  mediaKind: AttachmentMediaKind,
  uri: string,
  mimeType: string | null,
  name: string,
): string {
  const tag = mediaKind === 'video' ? 'video' : 'audio';
  const source = escapeHtml(uri);
  const label = escapeHtml(name);
  const mediaType = escapeHtml(mimeType ?? '');
  const inlinePlayback = mediaKind === 'video' ? ' playsinline' : '';
  const sizeStyle = mediaKind === 'video'
    ? 'width:100%;height:100%;max-width:100%;object-fit:contain;'
    : 'width:100%;max-width:420px;max-height:100%;';
  return `<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}body{display:flex;align-items:center;justify-content:center}${tag}{${sizeStyle}}</style></head><body><${tag} controls${inlinePlayback} preload="metadata" src="${source}" aria-label="${label}" data-mime-type="${mediaType}"></${tag}></body></html>`;
}
