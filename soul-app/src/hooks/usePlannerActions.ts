import { canAnchorSession } from '../lib/planner-access';
import { useMemo } from 'react';
import type { ApiClient } from '../api/client';
import type { InitialFolderContext } from '../api/initialFolderContext';
import type { Folder } from '../api/types';
import { toSession } from '../api/mappers';
import type { PageReadResult } from '../api/pageEndpoints';
import type {
  PlannerBlock,
  PlannerPage,
  PlannerFolder,
} from '../api/plannerTypes';
import { requirePlannerFolderId } from '../api/plannerFolderIdentity';
import {
  acknowledgeFolderSessionProjection,
  addFolderSessionProjection,
  capturePlannerProjection,
  completeFolderProjection,
  deleteFolderSessionProjection,
  moveFolderSessionProjection,
  renameFolderSessionProjection,
  replaceFolderProjection,
  type PlannerProjectionState,
} from '../lib/planner-mutation-projection';
import { beginPlannerDescriptionMutation } from '../lib/planner-description-mutation-ownership';
import { capturePlannerDescriptionProjection, patchPlannerDescriptionProjection } from '../lib/planner-description-projection';
import { runPlannerMutationTransaction } from '../lib/planner-mutation-transaction';
import {
  runPlannerPageMutation,
  type PlannerPageMutationInput,
} from '../lib/planner-page-mutation';
import { readPlannerPageIfCurrent } from '../lib/planner-targeted-page-read';
import {
  isPlannerStoreScopeCurrent,
  selectPlannerFolder,
  setPlannerProjectionForScope,
  usePlannerStore,
} from '../store/plannerStore';
import {
  isSessionStoreScopeCurrent,
  setSessionProjectionForScope,
  useSessionStore,
} from '../store/sessionStore';
import {
  pendingId,
  pendingPlannerSession,
  projectDescriptionBlocks,
} from './plannerActionModels';
import { createPlannerCatalogActions } from './plannerCatalogActions';
import { captureAuthScope, useAuthScopeGeneration } from '../lib/auth-scope';
import { translate } from '../i18n/appI18n';

export function usePlannerActions(api: ApiClient | null, requestedScopeGeneration?: string) {
  const currentScopeGeneration = useAuthScopeGeneration();
  const scopeGeneration = requestedScopeGeneration ?? currentScopeGeneration;
  return useMemo(
    () => createPlannerActions(api, scopeGeneration),
    [api, scopeGeneration],
  );
}

export function createPlannerActions(
  api: ApiClient | null,
  scopeGeneration = captureAuthScope().generation,
) {
  const isCurrent = () => isPlannerStoreScopeCurrent(scopeGeneration)
    && isSessionStoreScopeCurrent(scopeGeneration);
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error(translate('app-planner:error.staleFolderRequest'));
  };
  const requireApi = () => {
    assertCurrent();
    if (!api) throw new Error(translate('app-settings:ownedAgentsSettingsSection.setUpAServerConnectionFirst'));
    return api;
  };
  const plannerSnapshot = (): PlannerProjectionState => {
    assertCurrent();
    return capturePlannerProjection(usePlannerStore.getState());
  };
  const applyPlanner = (state: PlannerProjectionState): void => {
    setPlannerProjectionForScope(scopeGeneration, state);
  };
  const markChanged = (source: 'page' | 'folder'): void => {
    if (isCurrent()) usePlannerStore.getState().invalidate(source);
  };
  const mergeFolderPage = (
    pageId: string,
    result: { page: PlannerPage; blocks: PlannerBlock[] } | null,
  ): void => {
    if (!result || !isCurrent()) return;
    const folder = selectPlannerFolder(pageId)(usePlannerStore.getState());
    if (folder) {
      applyPlanner(replaceFolderProjection(plannerSnapshot(), {
        ...folder,
        page: result.page,
        blocks: result.blocks,
      }));
    }
  };
  const targetedPageRead = (client: ApiClient, pageId: string, canApply?: () => boolean,
    reconcile?: (result: PageReadResult) => void,
  ) => readPlannerPageIfCurrent({
    client, pageId, isCurrent, canApply,
    reconcile: reconcile ?? ((page) => mergeFolderPage(pageId, page)),
    onFailure: () => markChanged('page'),
  });
  const pageTransaction = <TResult>(client: ApiClient, pageId: string,
    input: PlannerPageMutationInput<TResult>,
  ) => runPlannerPageMutation({
    capture: plannerSnapshot,
    apply: applyPlanner,
    isCurrent,
    markChanged,
    revalidate: (canApply, reconcile) => targetedPageRead(client, pageId, canApply, reconcile),
  }, input);
  const sessionSnapshot = () => {
    assertCurrent();
    return captureSessionSnapshot();
  };
  const restoreSessionSnapshot = (snapshot: ReturnType<typeof captureSessionSnapshot>) => {
    if (isCurrent()) setSessionProjectionForScope(scopeGeneration, snapshot);
  };
  const projectionSnapshot = () => ({ planner: plannerSnapshot(), session: sessionSnapshot() });
  const restoreProjection = (snapshot: ReturnType<typeof projectionSnapshot>) => {
    if (!isCurrent()) return;
    applyPlanner(snapshot.planner);
    restoreSessionSnapshot(snapshot.session);
  };
  const sessionTransaction = <TResult>(
    project: () => void,
    mutate: () => Promise<TResult>,
  ): Promise<TResult> => runPlannerMutationTransaction({
    capture: projectionSnapshot, project, mutate, restore: restoreProjection,
  });
  const replaceCatalogFolders = (update: (folders: Folder[]) => Folder[]) => {
    const catalog = useSessionStore.getState().catalog;
    useSessionStore.setState({ catalog: { ...catalog, folders: update(catalog.folders) } });
  };

  return {
    ...createPlannerCatalogActions(requireApi, scopeGeneration),
    createFolder: async (input: {
      title: string;
      description?: string;
      folderId: string;
      projectPageId: string;
      initialContext?: InitialFolderContext;
      creation?: import('../api/plannerMutationPort').FolderCreationAttempt;
    }) => {
      const client = requireApi();
      const tempId = pendingId('folder');
      replaceCatalogFolders((folders) => [...folders, {
        id: tempId, name: input.title, sortOrder: folders.length, parentFolderId: input.folderId || null,
      }]);
      try {
        const result = await client.plannerMutations.createFolder({
          ...input,
          description: input.description ?? '',
        });
        if (isCurrent()) {
          replaceCatalogFolders((folders) => [
            ...folders.filter((folder) => folder.id !== tempId && folder.id !== result.folder.id),
            result.folder,
          ]);
          markChanged('folder');
        }
        return result;
      } catch (error) {
        if (isCurrent()) replaceCatalogFolders((folders) => folders.filter((folder) => folder.id !== tempId));
        throw error;
      }
    },

    completeFolder: (folder: PlannerFolder) => {
      const client = requireApi();
      return pageTransaction(client, folder.page.id, {
        source: 'folder',
        project: (before) => completeFolderProjection(before, folder.page.id),
        mutate: () => client.plannerMutations.completeFolder(folder),
        merge: (result) => {
          const catalog = useSessionStore.getState().catalog;
          useSessionStore.setState({ catalog: {
            ...catalog,
            folders: catalog.folders.map((folder) => folder.id === result.folder.id ? result.folder : folder),
          } });
        },
      });
    },

    saveFolderDescription: (folder: PlannerFolder, markdown: string) => {
      const client = requireApi();
      const blocks = projectDescriptionBlocks(folder.blocks, folder.page.id, markdown);
      const optimistic = capturePlannerDescriptionProjection({ page: folder.page, blocks });
      const reconcile = (result: { page: PlannerPage; blocks: PlannerBlock[] }) => applyPlanner(patchPlannerDescriptionProjection(
        plannerSnapshot(), folder.page.id, capturePlannerDescriptionProjection(result),
      ));
      const settlement = beginPlannerDescriptionMutation(scopeGeneration, folder.page.id);
      return pageTransaction(client, folder.page.id, {
        project: (before) => patchPlannerDescriptionProjection(before, folder.page.id, optimistic),
        mutate: () => client.plannerMutations.saveFolderDescription(folder.page.id, markdown),
        merge: (result) => { if (result) reconcile(result); },
        reconcile,
        settlement,
      });
    },

    setFolderStarred: (folder: PlannerFolder, starred: boolean) => {
      const client = requireApi();
      const updateCatalog = (version: number) => replaceCatalogFolders(rows => rows.map(row =>
        row.id === folder.folderId ? { ...row, starred, projectPageVersion: version } : row));
      return runPlannerMutationTransaction({
        capture: projectionSnapshot,
        project: ({ planner }) => {
          applyPlanner(replaceFolderProjection(planner, { ...folder, page: { ...folder.page,
            metadata: { ...folder.page.metadata, starred } } }));
          updateCatalog(folder.page.version);
        },
        mutate: () => client.plannerMutations.setFolderStarred(folder.page.id, starred, folder.page.version),
        merge: result => {
          if (!isCurrent()) return;
          mergeFolderPage(folder.page.id, result);
          updateCatalog(result.page.version);
          markChanged("page");
        },
        restore: restoreProjection,
        revalidate: () => markChanged("page"),
      });
    },

    moveFolderParent: async (
      folder: PlannerFolder,
      target: { folderId: string; projectPageId: string },
    ) => {
      const client = requireApi();
      const result = await client.plannerMutations.moveFolderParent(folder, target);
      if (isCurrent()) {
        const catalog = useSessionStore.getState().catalog;
        useSessionStore.setState({ catalog: {
          ...catalog,
          folders: catalog.folders.map((folder) => folder.id === result.folder.id ? result.folder : folder),
        } });
        markChanged('folder');
      }
      return result;
    },

    createFolderSession: async (input: {
      folder: PlannerFolder;
      prompt?: string;
      initialInstruction?: string;
      nodeId?: string;
      agentId?: string;
      modelPreset?: string;
      reasoningEffort?: string;
      predecessorSessionId?: string;
      needsPageAnchor?: boolean;
      extraContextItems?: Array<{ key: string; label: string; content: unknown }>;
      attachmentPaths?: string[];
    }) => {
      const client = requireApi();
      const folderId = requirePlannerFolderId(input.folder);
      let access: Pick<PlannerFolder, 'canOpenPage' | 'canEditPage'> = input.folder;
      // Chat and feed entries can carry only the catalog identity.
      if (input.needsPageAnchor !== false && access.canOpenPage === undefined
          && access.canEditPage === undefined && client.getPlannerFolder) {
        access = await client.getPlannerFolder(folderId, { includeCompleted: false });
        assertCurrent();
      }
      const anchor = input.needsPageAnchor !== false && canAnchorSession(access)
        ? await client.plannerMutations.createPageAnchor(input.folder.page.id)
        : undefined;
      if (anchor) markChanged('page');
      const tempId = pendingId('session');
      const pending = pendingPlannerSession(tempId, input);
      return runPlannerMutationTransaction({
        capture: projectionSnapshot,
        project: (before) => {
          applyPlanner(addFolderSessionProjection(before.planner, input.folder.page.id, pending));
          useSessionStore.getState().upsertSession(toSession({
            agentSessionId: tempId,
            displayName: null,
            status: 'pending',
            prompt: input.prompt ?? input.initialInstruction,
            nodeId: input.nodeId, agentId: input.agentId,
            modelPreset: input.modelPreset,
          }));
        },
        mutate: () => client.plannerMutations.createFolderSession({ ...input, pageAnchor: anchor }),
        merge: (response) => {
          const sessionId = response.agentSessionId;
          if (!sessionId) throw new Error(translate('app-planner:error.sessionIdMissing'));
          let next = deleteFolderSessionProjection(plannerSnapshot(), tempId);
          next = addFolderSessionProjection(next, input.folder.page.id, {
            ...pending,
            agentSessionId: sessionId,
          });
          applyPlanner(next);
          useSessionStore.getState().deleteSession(tempId);
          useSessionStore.getState().upsertSession(toSession({
            ...response,
            prompt: input.prompt ?? input.initialInstruction,
            agentId: input.agentId, modelPreset: input.modelPreset,
            status: 'pending',
          }));
        },
        restore: restoreProjection,
      });
    },

    renameFolderSession: (sessionId: string, displayName: string | null) =>
      sessionTransaction(
        () => {
          applyPlanner(renameFolderSessionProjection(plannerSnapshot(), sessionId, displayName));
          useSessionStore.getState().updateSession(sessionId, { displayName });
        },
        () => requireApi().plannerMutations.renameFolderSession(sessionId, displayName),
      ),

    deleteFolderSession: (sessionId: string) => sessionTransaction(
      () => {
        applyPlanner(deleteFolderSessionProjection(plannerSnapshot(), sessionId));
        useSessionStore.getState().deleteSession(sessionId);
      },
      () => requireApi().plannerMutations.deleteFolderSession(sessionId),
    ),

    moveFolderSession: (sessionId: string, targetFolder: PlannerFolder) => {
      const targetFolderId = requirePlannerFolderId(targetFolder);
      return sessionTransaction(
        () => applyPlanner(moveFolderSessionProjection(
          plannerSnapshot(),
          sessionId,
          targetFolder.page.id,
        )),
        () => requireApi().plannerMutations.moveFolderSession(sessionId, targetFolderId),
      );
    },

    acknowledgeFolderSession: (sessionId: string) => sessionTransaction(
      () => {
        applyPlanner(acknowledgeFolderSessionProjection(plannerSnapshot(), sessionId));
        useSessionStore.getState().updateSession(sessionId, {
          reviewState: 'acknowledged',
          reviewRequired: false,
        });
      },
      () => requireApi().plannerMutations.acknowledgeFolderSession(sessionId),
    ),
  };
}

function captureSessionSnapshot() {
  const state = useSessionStore.getState();
  return {
    sessions: state.sessions,
    catalog: state.catalog,
    catalogReady: state.catalogReady,
    feedSessionIds: state.feedSessionIds,
  };
}
