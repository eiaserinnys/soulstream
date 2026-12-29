import { usePlannerCatalog } from './usePlannerCatalog';
import { canCreateAtRoot, canCreateChild, canStarFolder, canEditFolder, canManageFolder, isRegularFolder, canEditProject } from '../lib/planner-access';
import { folderPage, folderWorkspaceSummary } from '../components/planner/folderWorkspaceModel';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as Clipboard from 'expo-clipboard';
import type { ApiClient } from '../api/client';
import type { PlannerFolder } from '../api/plannerTypes';
import type { Folder } from '../api/types';
import { showAppContextMenu } from '../components/menus/AppContextMenu';
import {
  buildProjectContextMenuActions,
  buildSessionContextMenuActions,
  buildFolderContextMenuActions,
  type PlannerContextMenuAction,
  type MenuCapability,
} from '../lib/planner-context-menu-model';
import type { ResumeAfterLimitResponse } from '../api/sessionEndpoints';
import { usePlannerStore } from '../store/plannerStore';
import { useSessionStore } from '../store/sessionStore';
import { usePlannerActions } from './usePlannerActions';
import { useAuthScopeGeneration } from '../lib/auth-scope';
import { confirmPlannerAction, promptPlannerText } from '../components/planner/plannerNativeUI';
import { showProjectManagement } from '../components/planner/projectManagement';
import { buildFolderMoveTargets } from '../lib/folder-tree';
import { getAppLocale, translate } from '../i18n/appI18n';
import { clock24Options } from '../../../packages/i18n/src/app';

const EXISTING_RESUME_SCHEDULE_STATUSES = [
  'active',
  'dispatching',
  'firing',
  'orphaned',
];

export interface SessionSuccessionRequest {
  folder: PlannerFolder;
  predecessorSessionId: string | null;
}

export function usePlannerContextMenus(api: ApiClient | null) {
  const actions = usePlannerActions(api);
  const scopeGeneration = useAuthScopeGeneration();
  const folders = useSessionStore((state) => state.catalog.folders);
  const levels = usePlannerCatalog(api);
  const rootAllowed = useSessionStore(state => canCreateAtRoot(state.catalog.folderRootLevel));
  const [sessionSuccession, setSessionSuccession] = useState<SessionSuccessionRequest | null>(null);
  const resumeAfterLimitInFlight = useRef(new Set<string>());
  useEffect(() => setSessionSuccession(null), [scopeGeneration]);

  const openFolderMenu = useCallback((folder: PlannerFolder, onOpen: () => void) => {
    const catalogFolder = folders.find(candidate => candidate.id === folder.folderId);
    const projectTargets = folders.filter((candidate) =>
      canCreateChild(levels, candidate) && !!candidate.projectPageId && !candidate.archived && candidate.id !== folder.folderId);
    showAppContextMenu(buildFolderContextMenuActions({
      state: {
        starred: folder.page.metadata.starred === true,
        completed: folder.status === 'completed',
        system: folder.folderId === 'claude' || folder.folderId === 'llm',
      },
      capability: {
        moveToProject: projectTargets.length && folder.folderSummary
          ? { enabled: true }
          : {
              enabled: false,
              reason: translate(projectTargets.length
                ? 'app-planner:menu.noCardProject'
                : 'app-planner:menu.noOtherProject'),
            },
        complete: folder.folderSummary
          ? { enabled: true }
          : { enabled: false, reason: translate('app-planner:menu.noCardInfo') },
      },
      actions: {
        open: onOpen,
        copyId: async () => { await Clipboard.setStringAsync(folder.page.id); },
        toggleStar: () => report(actions.setFolderStarred(
          folder,
          folder.page.metadata.starred !== true,
        )),
        moveToProject: () => showPicker(
          translate('app-planner:menu.chooseProject'),
          projectTargets.map((target) => ({
            key: target.id,
            label: target.name,
            onSelect: () => report(actions.moveFolderParent(folder, {
              folderId: target.id,
              projectPageId: target.projectPageId!,
            })),
          })),
        ),
        complete: () => confirm(
          translate('app-planner:menu.completeCardTitle'),
          translate('app-planner:menu.completeCardMessage'),
          () => report(actions.completeFolder(folder)),
        ),
      },
    }).filter(({ key }) => {
      if (key === 'complete') return catalogFolder ? canEditProject(levels, catalogFolder) : canEditFolder(levels, folder.folderId);
      if (key === 'move-project') return (!catalogFolder || isRegularFolder(catalogFolder)) && canManageFolder(levels, folder.folderId);
      return true;
    }), folder.page.title);
  }, [actions, folders, levels]);

  const projectMenuItems = useCallback((input: {
    folder: Folder;
    projectPageId: string;
    onOpen(): void;
    onCreateFolder(): void;
  }) => {
    const items = buildProjectContextMenuActions({
      completed: input.folder.status === 'completed',
      actions: {
        open: input.onOpen,
        copyId: async () => { await Clipboard.setStringAsync(input.folder.id); },
        createFolder: input.onCreateFolder,
        setStatus: () => report((async () => {
          if (!api) throw new Error(translate('app-settings:ownedAgentsSettingsSection.setUpAServerConnectionFirst'));
          const updated = await api.setFolderStatus(
            input.folder.id,
            input.folder.status === 'completed' ? 'open' : 'completed',
            requireFolderVersion(input.folder),
            Crypto.randomUUID(),
          );
          const state = useSessionStore.getState();
          state.setCatalog({
            ...state.catalog,
            folders: state.catalog.folders.map((folder) => folder.id === updated.folder.id ? updated.folder : folder),
          });
          usePlannerStore.getState().invalidate('folder');
        })()),
      },
    });
    const folder = folders.find((item) => item.id === input.folder.id) ?? input.folder;
    if (canStarFolder(folder.id) && folder.projectPageVersion && !folder.archived) {
      items.push({ key: 'toggle-star', label: translate(folder.starred ? 'folders:common.removeStar' : 'folders:common.addStar'),
        onSelect: () => report(actions.setFolderStarred(folderWorkspaceSummary(folder, folderPage(folder)), !folder.starred)) });
    }
    return items.filter(({ key }) => {
      if (key === 'create-task') return canCreateChild(levels, folder);
      if (key === 'set-folder-status') return canEditProject(levels, folder);
      return true;
    });
  }, [api, actions, folders, levels]);

  const openProjectMenu = useCallback((input: Parameters<typeof projectMenuItems>[0]) => {
    showAppContextMenu(projectMenuItems(input), input.folder.name);
  }, [projectMenuItems]);

  const openChildFolderManagement = useCallback((folder: Folder) => {
    const managedFolder = folders.find((candidate) => candidate.id === folder.id) ?? folder;
    const targets = buildFolderMoveTargets(
      folders.filter((candidate) => !candidate.archived && candidate.id !== 'claude' && candidate.id !== 'llm'),
      managedFolder.id,
    );
    const destinations = targets.filter(({ folderId }) => {
      if (folderId === null) return rootAllowed;
      const parent = folders.find(item => item.id === folderId);
      return parent && canCreateChild(levels, parent);
    });
    const updateCatalogFolder = (updated: Folder) => {
      const state = useSessionStore.getState();
      state.setCatalog({
        ...state.catalog,
        folders: state.catalog.folders.map((candidate) => candidate.id === updated.id ? updated : candidate),
      });
      usePlannerStore.getState().invalidate('folder');
    };
    showProjectManagement(managedFolder, actions, {
      kind: 'folder',
      extraActions: [{
        key: 'move', label: translate('folders:common.move'),
        onSelect: () => showPicker(translate('app-planner:menu.chooseParentFolder'), destinations.map((target) => ({
          key: target.folderId ?? 'root',
          label: target.label,
          disabled: target.disabled,
          onSelect: () => report((async () => {
            if (!api) throw new Error(translate('app-settings:ownedAgentsSettingsSection.setUpAServerConnectionFirst'));
            const result = await api.updateFolder(managedFolder.id, {
              parentFolderId: target.folderId,
              expectedVersion: requireFolderVersion(managedFolder),
              idempotencyKey: Crypto.randomUUID(),
            });
            updateCatalogFolder(result.folder);
          })()),
        }))),
      }],
    });
  }, [actions, api, folders, levels, rootAllowed]);

  const openSessionMenu = useCallback((input: {
    sessionId: string;
    currentFolder?: PlannerFolder;
    anchor?: number;
  }) => {
    if (resumeAfterLimitInFlight.current.has(input.sessionId)) return;
    resumeAfterLimitInFlight.current.add(input.sessionId);

    const showSessionMenu = (resumeAfterLimit: MenuCapability) => {
      const folders = allFolders(usePlannerStore.getState());
      const session = useSessionStore.getState().sessions[input.sessionId];
      const associatedFolder = input.currentFolder
        ?? folders.find((folder) => folder.sessionIds.includes(input.sessionId));
      const targetFolders = folders.filter((folder) => folder.page.id !== associatedFolder?.page.id);
      showAppContextMenu(buildSessionContextMenuActions({
        capability: {
          continueSession: associatedFolder
            ? { enabled: true }
            : { enabled: false, reason: translate('app-planner:menu.openFolderFirst') },
          moveToFolder: targetFolders.length
            ? { enabled: true }
            : { enabled: false, reason: translate('app-planner:menu.noOtherFolder') },
          resumeAfterLimit,
        },
        actions: {
          copyId: async () => { await Clipboard.setStringAsync(input.sessionId); },
          continueSession: () => {
            if (associatedFolder) setSessionSuccession({
              folder: associatedFolder,
              predecessorSessionId: input.sessionId,
            });
          },
          resumeAfterLimit: async () => {
            if (!api || resumeAfterLimitInFlight.current.has(input.sessionId)) return;
            resumeAfterLimitInFlight.current.add(input.sessionId);
            try {
              const response = await api.scheduleResumeAfterLimit(input.sessionId);
              Alert.alert(translate('ui:session.scheduledResume'), translate('ui:session.resumeScheduled', { time: formatLocalDateTime(response.run_at) }));
            } catch (error) {
              Alert.alert(translate('app-shell:starredFoldersScreen.couldntCompleteTheAction'), errorText(error));
            } finally {
              resumeAfterLimitInFlight.current.delete(input.sessionId);
            }
          },
          rename: () => promptForName(session?.displayName ?? '', (name) =>
            report(actions.renameFolderSession(input.sessionId, name))),
          moveToFolder: () => showPicker(
            translate('app-planner:menu.chooseFolder'),
            targetFolders.map((folder) => ({
              key: folder.page.id,
              label: folder.page.title,
              onSelect: () => report(actions.moveFolderSession(input.sessionId, folder)),
            })),
          ),
          delete: () => confirm(
            translate('folders:planner.deleteSession'),
            translate('app-planner:menu.deleteSessionMessage'),
            () => report(actions.deleteFolderSession(input.sessionId)),
          ),
        },
      }), session?.displayName ?? input.sessionId, input.anchor);
    };

    void (async () => {
      try {
        if (!api) throw new Error(resumeUnavailableReason());
        const response = await api.getResumeAfterLimit(input.sessionId);
        showSessionMenu(resumeAfterLimitCapability(response));
      } catch (error) {
        Alert.alert(translate('app-shell:starredFoldersScreen.couldntCompleteTheAction'), errorText(error), [{
          text: translate('ui:common.confirm'),
          onPress: () => showSessionMenu({
            enabled: false,
            reason: resumeUnavailableReason(),
          }),
        }]);
      } finally {
        resumeAfterLimitInFlight.current.delete(input.sessionId);
      }
    })();
  }, [actions, api]);

  const closeSessionSuccession = useCallback(() => setSessionSuccession(null), []);
  return {
    openFolderMenu,
    openProjectMenu,
    projectMenuItems,
    openChildFolderManagement,
    openSessionMenu,
    sessionSuccession,
    closeSessionSuccession,
  };
}

function allFolders(state: ReturnType<typeof usePlannerStore.getState>): PlannerFolder[] {
  const byId = new Map<string, PlannerFolder>();
  for (const page of Object.values(state.folderChildPages)) {
    for (const folder of page?.items ?? []) byId.set(folder.page.id, folder);
  }
  if (state.selectedFolderSnapshot) {
    byId.set(state.selectedFolderSnapshot.page.id, state.selectedFolderSnapshot);
  }
  return [...byId.values()];
}

function showPicker(title: string, options: PlannerContextMenuAction[]) {
  showAppContextMenu(options, title);
}

function report(promise: Promise<unknown> | false | undefined) {
  if (!promise) return;
  void promise.catch((error) => Alert.alert(translate('app-shell:starredFoldersScreen.couldntCompleteTheAction'), errorText(error)));
}

function confirm(title: string, message: string, onConfirm: () => void) {
  confirmPlannerAction({ title, message, destructive: true, onConfirm });
}

function promptForName(current: string, onSubmit: (value: string | null) => void) {
  promptPlannerText({
    title: translate('folders:planner.renameSession'),
    current,
    allowBlank: true,
    onSubmit,
  });
}

function errorText(error: unknown): string {
  if (error instanceof Error && 'status' in error && error.status === 403) return translate('app-planner:error.folderPermissionDenied');
  return error instanceof Error ? error.message : String(error);
}

function requireFolderVersion(folder: Folder): number {
  if (typeof folder.version !== 'number') throw new Error(translate('app-planner:error.folderVersionMissing'));
  return folder.version;
}

function resumeAfterLimitCapability(response: ResumeAfterLimitResponse): MenuCapability {
  const scheduled = response.schedule
    && EXISTING_RESUME_SCHEDULE_STATUSES.includes(response.schedule.status)
    ? response.schedule
    : null;
  const reasons = [
    response.eligible ? null : response.reason,
    scheduled
      ? translate('app-planner:menu.alreadyScheduled', { time: formatLocalDateTime(scheduled.run_at) })
      : null,
  ].filter((reason): reason is string => Boolean(reason));

  return {
    enabled: response.eligible && scheduled === null,
    ...(reasons.length > 0 ? { reason: reasons.join(' · ') } : {}),
  };
}

export function formatLocalDateTime(value: string): string {
  return new Date(value).toLocaleString(getAppLocale(), { month: 'short', day: 'numeric', ...clock24Options });
}

function resumeUnavailableReason(): string {
  return translate('app-planner:menu.resumeUnavailable');
}
