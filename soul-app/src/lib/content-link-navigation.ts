import { StackActions } from '@react-navigation/native';
import type { ImageURISource } from 'react-native';
import {
  classifyInternalLink,
  workspaceFileLinkPath,
  type InternalLinkTarget,
} from '../../../packages/soul-ui/src/lib/internal-link';
import type { ApiClient } from '../api/client';
import type { AttachmentReadContext } from '../../../packages/wire-schema/src/attachments';
import { plannerFolderDetailToSummary } from '../api/plannerTypes';
import { translate } from '../i18n/appI18n';
import { cardAttachmentUrl } from './card-attachments';
import { cardImageSource } from './card-image-source';
import { isLegacyAttachmentImage, type AttachmentView } from './attachment-view';
import { attachmentIdView, attachmentLinkView, parseExactAttachmentLink, type AttachmentLink } from './attachment-link-view';
import { sessionWorkspaceAttachment, type SessionWorkspaceReadApi } from './session-workspace-attachment';
import {
  openPlannerFolderWorkspace,
  openPlannerSessionWorkspace,
  openStarredPageWorkspace,
} from './planner-folder-workspace';
import { openPhoneCard, openPhoneSearchSession, openPhoneSearchSessionFromRoot } from '../navigation/phoneSessionNavigation';
import { openTabletCardFromRoot, openTabletSessionFromRoot } from '../navigation/tabletSessionNavigation';
import { useUIStore } from '../store/uiStore';
import type { DeviceType } from '../theme/useDeviceType';

type ContentLinkApi = Pick<ApiClient,
  'getPlannerFolder' | 'getPage' | 'getAttachmentMetadata' | 'readLegacyAttachmentText'> & SessionWorkspaceReadApi;

export interface ContentLinkNavigation {
  push?: (name: string, params?: Record<string, unknown>) => void;
  getParent?: () => { navigate?: (name: string, params?: Record<string, unknown>) => void } | undefined;
  getState?: () => { index?: number; routes?: Array<{ name?: string; params?: Record<string, unknown> }> };
  dispatch?: (action: unknown) => void;
  popTo?: (name: string) => void;
  navigate?: (name: string, params?: Record<string, unknown>) => void;
}

export interface OpenContentLinkNavigationArgs {
  href: string;
  serverUrl: string;
  jwt: string | null;
  api: ContentLinkApi | null;
  navigation: ContentLinkNavigation | null;
  rootNavigation?: ContentLinkNavigation | null;
  closePreview?: () => void;
  device: DeviceType;
  activeSessionId?: string | null;
  leavePersistent?: () => void;
  openImage?: (source: ImageURISource) => void;
  openPersistentCard?: (cardId: string) => void;
  openAttachment?: (view: AttachmentView, items?: readonly AttachmentView[], initialIndex?: number) => void;
  attachmentLinks?: readonly AttachmentLink[];
  attachmentLabel?: string;
  readContext?: AttachmentReadContext;
  linkSessionId?: string;
  openExternal: (href: string) => Promise<unknown> | void;
  alert: (message: string) => void;
}

function failureMessage(target: InternalLinkTarget): string | null {
  switch (target.kind) {
    case 'session': return translate('app-planner:link.sessionFailed');
    case 'card': return translate('app-planner:link.cardFailed');
    case 'document': return null;
    case 'folder': return translate('folders:errors.openFolder');
    case 'page': return translate('app-planner:link.pageFailed');
    case 'attachment_asset': return translate('app-planner:link.attachmentFailed');
    case 'attachment': return translate('app-planner:link.imageFailed');
    case 'workspace_file': return null;
  }
}

function topRouteName(navigation: ContentLinkNavigation): string | undefined {
  const state = navigation.getState?.();
  const index = state?.index ?? ((state?.routes?.length ?? 0) - 1);
  return state?.routes?.[index]?.name;
}

function isTabletMain(navigation: ContentLinkNavigation): boolean {
  return topRouteName(navigation) === 'Main';
}

function openPhoneFolder(
  navigation: ContentLinkNavigation,
  folderPageId: string,
  folderTitle: string,
  folderId?: string,
): boolean {
  const tabs = navigation.getParent?.();
  if (!tabs?.navigate) return false;
  tabs.navigate('FolderTab', {
    screen: 'FolderWorkspace',
    params: { folderPageId, folderTitle, ...(folderId === undefined ? {} : { folderId }) },
  });
  return true;
}

function returnTabletToMain(
  navigation: ContentLinkNavigation,
  leavePersistent?: () => void,
): boolean {
  leavePersistent?.();
  if (navigation.popTo) {
    navigation.popTo('Main');
    return true;
  }
  if (navigation.dispatch) {
    navigation.dispatch(StackActions.popTo('Main'));
    return true;
  }
  return false;
}

function alertForMissingNavigation(
  alert: (message: string) => void,
  target: InternalLinkTarget,
): void {
  const message = failureMessage(target);
  if (message) alert(message);
}

function isSameTopRouteTarget(
  navigation: ContentLinkNavigation,
  routeName: string,
  paramName: string,
  targetId: string,
): boolean {
  const state = navigation.getState?.();
  const index = state?.index ?? ((state?.routes?.length ?? 0) - 1);
  const topRoute = state?.routes?.[index];
  return topRoute?.name === routeName && topRoute.params?.[paramName] === targetId;
}

function alertUnlessUnauthorized(
  alert: (message: string) => void,
  target: InternalLinkTarget,
  error: unknown,
): void {
  if ((error as { status?: number } | null)?.status !== 401) {
    alertForMissingNavigation(alert, target);
  }
}

/** Resolve and open an internal content target using the current navigator. */
export async function openContentLinkNavigation({
  href,
  serverUrl,
  jwt,
  api,
  navigation,
  rootNavigation,
  closePreview,
  device,
  activeSessionId,
  leavePersistent,
  openImage,
  openPersistentCard,
  openAttachment,
  readContext,
  linkSessionId,
  attachmentLinks,
  attachmentLabel,
  openExternal,
  alert,
}: OpenContentLinkNavigationArgs): Promise<void> {
  if (href.startsWith('#')) return;
  const openWorkspaceFile = (sessionId: string, path: string) => {
    if (api && openAttachment) openAttachment(sessionWorkspaceAttachment(api, sessionId, path));
    else alert(translate('app-planner:link.attachmentUnavailable'));
  };
  const linkedPath = linkSessionId ? workspaceFileLinkPath(href) : null;
  if (linkSessionId && linkedPath !== null) {
    openWorkspaceFile(linkSessionId, linkedPath);
    return;
  }
  const normalizedHref = href.startsWith('?') ? `/${href}` : href;
  const absoluteHref = serverUrl ? new URL(normalizedHref, serverUrl).href : normalizedHref;
  const attachmentLink = serverUrl ? parseExactAttachmentLink(href, serverUrl) : null;

  if (attachmentLink?.kind === 'invalid') {
    alert(translate('app-planner:link.attachmentUnavailable'));
    return;
  }
  if (attachmentLink?.kind === 'id' || attachmentLink?.kind === 'legacy') {
    const options = { serverUrl, jwt, api, readContext };
    // Preserve the existing image gallery when a legacy image has no context.
    const standaloneImage = attachmentLink.kind === 'legacy' && !readContext && !attachmentLink.context.context
      && !attachmentLink.context.invalid && isLegacyAttachmentImage(attachmentLink.path);
    const selected = standaloneImage ? null : attachmentLinkView({ href, label: attachmentLabel ?? '' }, options);
    if (selected && openAttachment) {
      const links = attachmentLinks?.length ? attachmentLinks : [{ href, label: attachmentLabel ?? '' }];
      const entries = links.flatMap(link => {
        const view = attachmentLinkView(link, options);
        return view ? [{ href: new URL(link.href, serverUrl).href, view }] : [];
      });
      const index = entries.findIndex(entry => entry.href === absoluteHref);
      if (index >= 0) openAttachment(entries[index].view, entries.map(entry => entry.view), index);
      else openAttachment(selected);
      return;
    }
    // Preserve standalone legacy opening when no read context was supplied.
    if (attachmentLink.kind === 'legacy' && !readContext && !attachmentLink.context.context && !attachmentLink.context.invalid) {
      if (!isLegacyAttachmentImage(attachmentLink.path)) alert(translate('app-planner:link.attachmentUnavailable'));
      else if (openImage) openImage(cardImageSource(cardAttachmentUrl(serverUrl, attachmentLink.nodeId, attachmentLink.path), serverUrl, jwt));
      else alert(translate('app-planner:link.imageFailed'));
    } else alert(translate('app-planner:link.attachmentUnavailable'));
    return;
  }

  const target = serverUrl
    ? classifyInternalLink(normalizedHref, [new URL(serverUrl).origin])
    : null;

  if (target?.kind === 'attachment_asset') {
    const context = target.context ?? readContext;
    if (context && api && openAttachment) openAttachment(attachmentIdView(target.attachmentId, context, api, attachmentLabel));
    else alert(translate('app-planner:link.attachmentUnavailable'));
    return;
  }

  if (target?.kind === 'workspace_file') {
    openWorkspaceFile(target.sessionId, target.path);
    return;
  }

  if (!target || (target.kind === 'attachment' && !target.isImage)) {
    await openExternal(absoluteHref);
    return;
  }

  if (target.kind === 'attachment') {
    if (!openImage) {
      alertForMissingNavigation(alert, target);
      return;
    }
    const url = cardAttachmentUrl(serverUrl, target.nodeId, target.path);
    openImage(cardImageSource(url, serverUrl, jwt));
    return;
  }

  if (!navigation && rootNavigation) {
    closePreview?.();
    if (target.kind === 'session') {
      const eventId = target.eventId === undefined ? undefined : Number(target.eventId);
      if (device === 'phone') await openPhoneSearchSessionFromRoot(rootNavigation as any, target.sessionId, eventId);
      else openTabletSessionFromRoot(rootNavigation as any, null, target.sessionId, eventId, undefined, 'nav');
      return;
    }
    if (target.kind === 'card') {
      if (device === 'phone') openPhoneCard(rootNavigation as any, target.cardId);
      else openTabletCardFromRoot(rootNavigation as any, null, target.cardId);
      return;
    }
    if (target.kind === 'document') {
      if (device === 'phone') rootNavigation.navigate?.('DailyTab', { screen: 'MarkdownDocument', initial: false, params: { documentId: target.documentId } });
      else rootNavigation.dispatch?.(StackActions.push('MarkdownDocument', { documentId: target.documentId }));
      return;
    }
    navigation = device === 'phone' ? { getParent: () => rootNavigation } : rootNavigation;
  }
  if (!navigation) {
    alertForMissingNavigation(alert, target);
    return;
  }

  if (target.kind === 'session') {
    const eventId = target.eventId === undefined ? undefined : Number(target.eventId);
    if (device === 'phone') {
      await openPhoneSearchSession(navigation as Parameters<typeof openPhoneSearchSession>[0], target.sessionId, eventId);
    } else if (isTabletMain(navigation)) {
      void openPlannerSessionWorkspace(target.sessionId, eventId, undefined, 'nav');
    } else {
      void openTabletSessionFromRoot(
        navigation as Parameters<typeof openTabletSessionFromRoot>[0],
        leavePersistent ?? null,
        target.sessionId,
        eventId,
        undefined,
        'nav',
      );
    }
    return;
  }

  if (target.kind === 'card') {
    if (device !== 'phone' && isTabletMain(navigation)) {
      useUIStore.getState().openCardOverlay(target.cardId, activeSessionId);
    } else if (device !== 'phone' && openPersistentCard && topRouteName(navigation) === 'PersistentSession') {
      openPersistentCard(target.cardId);
    } else if (navigation.push) {
      if (!isSameTopRouteTarget(navigation, 'CardDetail', 'cardId', target.cardId)) {
        navigation.push('CardDetail', { cardId: target.cardId });
      }
    } else {
      alertForMissingNavigation(alert, target);
    }
    return;
  }

  if (target.kind === 'document') {
    if (!navigation.push) {
      alertForMissingNavigation(alert, target);
      return;
    }
    if (isSameTopRouteTarget(navigation, 'MarkdownDocument', 'documentId', target.documentId)) return;
    navigation.push('MarkdownDocument', { documentId: target.documentId });
    return;
  }

  if (!api) {
    alertForMissingNavigation(alert, target);
    return;
  }

  try {
    if (target.kind === 'folder') {
      const detail = await api.getPlannerFolder(target.folderId, { includeCompleted: false });
      if (device === 'phone') {
        if (!openPhoneFolder(navigation, detail.page.id, detail.page.title, detail.folder.id)) {
          alertForMissingNavigation(alert, target);
        }
      } else if (isTabletMain(navigation)) {
        openPlannerFolderWorkspace(plannerFolderDetailToSummary(detail), 'nav');
      } else if (returnTabletToMain(navigation, leavePersistent)) {
        openPlannerFolderWorkspace(plannerFolderDetailToSummary(detail), 'nav');
      } else {
        alertForMissingNavigation(alert, target);
      }
      return;
    }

    if (target.kind === 'page') {
      const page = await api.getPage(target.pageId);
      if (device === 'phone') {
        if (!openPhoneFolder(navigation, page.page.id, page.page.title)) {
          alertForMissingNavigation(alert, target);
        }
      } else if (isTabletMain(navigation)) {
        openStarredPageWorkspace(target.pageId, 'nav');
      } else if (returnTabletToMain(navigation, leavePersistent)) {
        openStarredPageWorkspace(target.pageId, 'nav');
      } else {
        alertForMissingNavigation(alert, target);
      }
      return;
    }

  } catch (error) {
    alertUnlessUnauthorized(alert, target, error);
  }
}
