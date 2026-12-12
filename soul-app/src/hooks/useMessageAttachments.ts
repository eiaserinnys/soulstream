import { filenameFromContentDisposition } from '../lib/attachment-link-view';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { translate } from '../i18n/appI18n';
import type {
  AttachmentDescriptor,
  AttachmentReadContext,
  SessionEventAttachmentResponse,
  SessionEventAttachmentView,
} from '../../../packages/wire-schema/src/attachments';
import { ApiHttpError, createApiRequestContext } from '../api/clientCore';
import { AttachmentReadError, createAttachmentEndpoints } from '../api/attachmentEndpoints';
import type { SessionEvent } from '../api/types';
import type { EventTruncation } from '../../../packages/wire-schema/generated/typescript/index';
import {
  attachmentContentUrl,
  attachmentMediaKind,
  isHtmlAttachmentView,
  isLegacyAttachmentImage,
  type AttachmentView,
} from '../lib/attachment-view';
import { captureAuthScope, isAuthScopeCurrent, useAuthScopeGeneration } from '../lib/auth-scope';
import { useMessageAttachmentLoader } from './MessageAttachmentLoader';

const ATTACHMENT_EVENT_TYPES = new Set([
  'user_message',
  'intervention_sent',
  'assistant_message',
  'complete',
]);

interface UseMessageAttachmentsArgs {
  event: SessionEvent;
  readContext?: AttachmentReadContext;
}

interface MessageAttachmentSignals {
  ids: string[];
  paths: string[];
  hasSignal: boolean;
}

interface AttachmentState {
  key: string;
  items: AttachmentView[];
  phase: 'loading' | 'ready' | 'failed';
  failure: { messageKey: string; status: number | null; retryable: boolean } | null;
}

export interface MessageAttachmentFailure {
  message: string;
  status: number | null;
  retryable: boolean;
}

type SessionAttachmentReadContext = Extract<AttachmentReadContext, { type: 'session' }>;

export function useMessageAttachments({
  event,
  readContext,
}: UseMessageAttachmentsArgs): { items: AttachmentView[]; phase: 'idle' | AttachmentState['phase']; failure: MessageAttachmentFailure | null; retry(): void } {
  useTranslation();
  const loader = useMessageAttachmentLoader();
  const authGeneration = useAuthScopeGeneration();
  const [retryVersion, setRetryVersion] = useState(0);
  const [state, setState] = useState<AttachmentState>({ key: '', items: [], phase: 'loading', failure: null });
  const eventId = String(event.id);
  const signalKey = JSON.stringify(getMessageAttachmentSignals(event));
  const signals = useMemo(() => JSON.parse(signalKey) as MessageAttachmentSignals, [signalKey]);
  const requestKey = JSON.stringify([
    eventId,
    event.type,
    signals.ids,
    signals.paths,
    readContext,
    authGeneration,
  ]);
  const numericEventId = Number(eventId);
  // 로더는 서버 요청을 만들지 않으므로 숫자 이벤트 id를 요구하지 않는다.
  const canReadProjection = signals.hasSignal && (loader !== null || (
    readContext?.type === 'session' && Boolean(readContext.id)
    && Number.isSafeInteger(numericEventId) && numericEventId >= 0
  ));

  useEffect(() => {
    if (!canReadProjection) return;

    const scope = captureAuthScope();
    if (scope.generation !== authGeneration) return;
    const controller = new AbortController();
    let active = true;
    setState(previous => ({ key: requestKey, items: previous.key === requestKey ? previous.items : [], phase: 'loading', failure: null }));

    if (loader !== null) {
      void loader({ eventId, signals, readContext, signal: controller.signal }).then((items) => {
        if (!active || controller.signal.aborted) return;
        setState({ key: requestKey, items, phase: 'ready', failure: null });
      }).catch(() => {
        if (!active || controller.signal.aborted) return;
        setState(previous => ({
          key: requestKey,
          items: previous.key === requestKey ? previous.items : [],
          phase: 'failed', failure: { messageKey: 'app-chat:attachment.read.loadFailed', status: null, retryable: false },
        }));
      });
      return () => {
        active = false;
        controller.abort();
      };
    }

    if (readContext?.type !== 'session') return;
    const api = createApiRequestContext(scope.serverUrl, { authScope: scope });

    void loadEventAttachments({
      api,
      eventId,
      readContext,
      signals,
      output: event.data.attachment_output === true,
      signal: controller.signal,
    }).then((items) => {
      if (!active || controller.signal.aborted || !isAuthScopeCurrent(scope)) return;
      setState({ key: requestKey, items, phase: 'ready', failure: null });
    }).catch((error: unknown) => {
      if (!active || controller.signal.aborted || !isAuthScopeCurrent(scope)) return;
      const status = error instanceof ApiHttpError ? error.status : null;
      const retryable = status !== null ? status >= 500 : error instanceof AttachmentReadError && error.kind === 'retryable';
      const messageKey = status === 401 ? 'app-chat:attachment.read.signInRequired' : status === 403 ? 'app-chat:attachment.read.accessDenied'
        : status === 404 ? 'ui:attachment.missing' : 'app-chat:attachment.read.loadFailed';
      setState(previous => ({
        key: requestKey,
        items: previous.key === requestKey ? previous.items : [],
        phase: 'failed', failure: { messageKey, status, retryable },
      }));
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [authGeneration, canReadProjection, eventId, loader, requestKey, retryVersion, signals, event.data.attachment_output]);

  const retry = useCallback(() => setRetryVersion((version) => version + 1), []);
  if (!canReadProjection) return { items: [], phase: 'idle', failure: null, retry };
  const failed = state.key === requestKey ? state.failure : null;
  return { items: state.key === requestKey ? state.items : [], phase: state.key === requestKey ? state.phase : 'loading',
    failure: failed && { message: translate(failed.messageKey), status: failed.status, retryable: failed.retryable }, retry };
}

export function getMessageAttachmentSignals(event: SessionEvent): MessageAttachmentSignals {
  if (!ATTACHMENT_EVENT_TYPES.has(event.type)) return { ids: [], paths: [], hasSignal: false };
  const data = event.data as Record<string, unknown>;
  const ids = stringValues(data.attachment_ids);
  const paths = [
    ...stringValues(data.attachments),
    ...stringValues(data.attachment_paths),
  ];
  return { ids, paths, hasSignal: ids.length > 0 || paths.length > 0 };
}

async function loadEventAttachments({
  api,
  eventId,
  readContext,
  signals,
  signal,
  output,
}: {
  api: ReturnType<typeof createApiRequestContext>;
  eventId: string;
  readContext: SessionAttachmentReadContext;
  signals: MessageAttachmentSignals;
  signal: AbortSignal;
  output: boolean;
}): Promise<AttachmentView[]> {
  const numericEventId = Number(eventId);
  let response: Response;
  try {
    response = await api.authFetch(
      `${api.base}/api/sessions/${encodeURIComponent(readContext.id)}/events/${numericEventId}/attachments`,
      { method: 'GET', signal },
    );
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    throw new AttachmentReadError('retryable');
  }
  const projection = await api.readJson<SessionEventAttachmentResponse>(response, 'getSessionEventAttachments');
  if (String(projection.event_id) !== String(numericEventId)) {
    throw new Error('Event attachment response did not match the requested event');
  }
  const displayed = output ? projection.items.filter(item => item.kind === 'asset'
    ? signals.ids.includes(item.descriptor.attachment_id) : item.kind === 'unavailable'
      ? signals.ids.includes(item.attachment_id) : true) : projection.items;
  return await Promise.all(displayed.map((item) => toAttachmentView(item, api, signal)));
}

async function toAttachmentView(
  item: SessionEventAttachmentView,
  api: ReturnType<typeof createApiRequestContext>,
  signal: AbortSignal,
): Promise<AttachmentView> {
  switch (item.kind) {
    case 'asset':
      return descriptorAttachmentView(item.descriptor, item.read_context);
    case 'legacy':
      return item.availability === 'missing'
        ? unavailableAttachment(item.path, item.read_context, item.name, 'missing')
        : readLegacyAttachment(item, api, signal);
    case 'unavailable':
      return readAttachmentById(item.attachment_id, item.read_context, api, signal);
    case 'unavailable_legacy':
      return unavailableAttachment(`legacy:${item.path}`, item.read_context, item.name);
  }
}

async function readAttachmentById(
  id: string,
  context: AttachmentReadContext,
  api: ReturnType<typeof createApiRequestContext>,
  signal: AbortSignal,
): Promise<AttachmentView> {
  try {
    const query = context.type === 'owner'
      ? ''
      : `?${new URLSearchParams({ context_type: context.type, context_id: context.id }).toString()}`;
    const response = await api.authFetch(`${api.base}/api/attachments/${encodeURIComponent(id)}${query}`, { signal });
    const metadata = await api.readJson<{ descriptor: AttachmentDescriptor }>(response, 'getAttachmentMetadata');
    return descriptorAttachmentView(metadata.descriptor, context);
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    return unavailableAttachment(id, context);
  }
}

async function readLegacyAttachment(
  item: Extract<SessionEventAttachmentView, { kind: 'legacy' }>,
  api: ReturnType<typeof createApiRequestContext>,
  signal: AbortSignal,
): Promise<AttachmentView> {
  const context = item.read_context;
  const url = new URL(`${api.base}/api/attachments/files`);
  url.searchParams.set('nodeId', item.node_id);
  url.searchParams.set('path', item.path);
  url.searchParams.set('context_type', context.type);
  url.searchParams.set('context_id', context.id);

  try {
    const response = await api.authFetch(url.href, { method: 'HEAD', signal });
    if (!response.ok) return unavailableAttachment(item.path, context, item.name);

    const name = filenameFromContentDisposition(response.headers.get('content-disposition'))
      || item.name
      || filenameFromPath(item.path);
    const aliasId = response.headers.get('x-attachment-id');
    if (aliasId) {
      try {
        return await readAttachmentById(aliasId, context, api, signal);
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }

    const mimeType = response.headers.get('content-type')?.split(';', 1)[0].trim() || item.mime_type;
    const originalUrl = new URL(url.href);
    originalUrl.searchParams.set('download', 'true');
    const view: AttachmentView = {
      key: `${item.node_id}:${item.path}`,
      name,
      mimeType,
      byteSize: null,
      previewKind: isLegacyAttachmentImage(name) ? 'image' : 'info',
      readContext: context,
      source: {
        kind: 'ready',
        attachmentId: `${item.node_id}:${item.path}`,
        previewUrl: url.href,
        originalUrl: originalUrl.href,
      },
    };
    if (isHtmlAttachmentView(view) || attachmentMediaKind(view) !== null) {
      const endpoints = createAttachmentEndpoints(api);
      if (isHtmlAttachmentView(view)) {
        view.loadText = (textSignal) => endpoints.readLegacyAttachmentText(url.href, textSignal);
      }
      if (attachmentMediaKind(view) !== null) {
        view.loadMedia = (mediaSignal) => endpoints.readLegacyAttachmentMedia(url.href, mediaSignal, {
          mimeType: view.mimeType,
          name: view.name,
        });
      }
    }
    return view;
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    return unavailableAttachment(item.path, context, item.name);
  }
}

export function descriptorAttachmentView(descriptor: AttachmentDescriptor, context: AttachmentReadContext): AttachmentView {
  const id = descriptor.attachment_id;
  return {
    key: id,
    name: descriptor.name,
    mimeType: descriptor.mime_type || null,
    byteSize: Number.isSafeInteger(descriptor.byte_size) && descriptor.byte_size >= 0
      ? descriptor.byte_size
      : null,
    previewKind: descriptor.preview_kind,
    readContext: context,
    source: {
      kind: 'ready',
      attachmentId: id,
      previewUrl: attachmentContentUrl(id, context),
      originalUrl: attachmentContentUrl(id, context, { download: true }),
    },
  };
}

export function openTruncatedAttachmentPreview(
  truncation: EventTruncation,
  sessionId: string,
  onOpen: (attachment: AttachmentView) => void,
): void {
  if (!truncation.attachment) return;
  onOpen(descriptorAttachmentView(truncation.attachment, { type: 'session', id: sessionId }));
}

function unavailableAttachment(
  key: string,
  context: AttachmentReadContext,
  name = translate('ui:attachment.file'),
  availability: 'unresolved' | 'missing' | 'unavailable' = 'unavailable',
): AttachmentView {
  return {
    key,
    name,
    mimeType: null,
    byteSize: null,
    previewKind: 'info',
    readContext: context,
    source: { kind: 'unavailable', availability },
  };
}

function stringValues(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : [];
}

function filenameFromPath(path: string): string {
  const filename = path.split(/[\\/]/).filter(Boolean).pop() ?? '';
  try { return decodeURIComponent(filename); } catch { return filename; }
}
