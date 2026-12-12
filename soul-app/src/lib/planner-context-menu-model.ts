import { translate } from '../i18n/appI18n';

export interface MenuCapability {
  enabled: boolean;
  reason?: string;
}

export interface PlannerContextMenuAction {
  key: string;
  label: string;
  onSelect(): void | Promise<void>;
  disabled?: boolean;
  disabledReason?: string;
  destructive?: boolean;
  separatorBefore?: boolean;
}

const ENABLED: MenuCapability = { enabled: true };

export function buildFolderContextMenuActions(input: {
  state: { starred: boolean; completed: boolean; system?: boolean };
  capability?: {
    moveToProject?: MenuCapability;
    complete?: MenuCapability;
  };
  actions: {
    open(): void | Promise<void>;
    copyId(): void | Promise<void>;
    toggleStar(): void | Promise<void>;
    moveToProject(): void | Promise<void>;
    complete(): void | Promise<void>;
  };
}): PlannerContextMenuAction[] {
  const complete = input.state.completed
    ? { enabled: false, reason: translate('app-planner:menu.alreadyCompleted') }
    : input.capability?.complete ?? ENABLED;
  return [
    action('open', translate('cards:openCard'), input.actions.open),
    action('copy-id', translate('app-planner:menu.copyCardPageId'), input.actions.copyId),
    ...(!input.state.system ? [action('toggle-star', translate(input.state.starred ? 'folders:common.removeStar' : 'folders:common.addStar'), input.actions.toggleStar, {
      separatorBefore: true,
    })] : []),
    action('move-project', translate('app-planner:menu.moveToProject'), input.actions.moveToProject, {
      capability: input.capability?.moveToProject,
    }),
    ...(!input.state.system ? [action('complete', translate('sessions:markComplete'), input.actions.complete, {
      capability: complete,
      destructive: true,
    })] : []),
  ];
}

export function buildProjectManagementMenuActions(input: {
  actions: {
    rename(): void | Promise<void>;
    archive(): void | Promise<void>;
  };
}): PlannerContextMenuAction[] {
  return [
    action('rename', translate('sessions:rename'), input.actions.rename),
    action('archive', translate('ui:folder.archive'), input.actions.archive, { destructive: true }),
  ];
}

export function buildProjectContextMenuActions(input: {
  completed?: boolean;
  capability?: { createFolder?: MenuCapability };
  actions: {
    open(): void | Promise<void>;
    copyId(): void | Promise<void>;
    createFolder(): void | Promise<void>;
    setStatus?(): void | Promise<void>;
  };
}): PlannerContextMenuAction[] {
  return [
    action('open', translate('sessions:openFolder'), input.actions.open),
    action('copy-id', translate('sessions:copyFolderId'), input.actions.copyId),
    action('create-task', translate('folders:common.newFolder'), input.actions.createFolder, {
      separatorBefore: true,
      capability: input.capability?.createFolder,
    }),
    ...(input.actions.setStatus ? [action(
      'set-folder-status',
      translate(input.completed ? 'shared:folderCompletion.reopen' : 'sessions:markComplete'),
      input.actions.setStatus,
    )] : []),
  ];
}

export function buildSessionContextMenuActions(input: {
  capability?: {
    continueSession?: MenuCapability;
    moveToFolder?: MenuCapability;
    resumeAfterLimit?: MenuCapability;
  };
  actions: {
    copyId(): void | Promise<void>;
    continueSession(): void | Promise<void>;
    resumeAfterLimit(): void | Promise<void>;
    rename(): void | Promise<void>;
    moveToFolder(): void | Promise<void>;
    delete(): void | Promise<void>;
  };
}): PlannerContextMenuAction[] {
  return [
    action('copy-id', translate('ui:session.copyId'), input.actions.copyId),
    action('continue', translate('ui:session.continue'), input.actions.continueSession, {
      separatorBefore: true,
      capability: input.capability?.continueSession,
    }),
    action(
      'resume-after-limit',
      translate('ui:session.resumeAfterLimit'),
      input.actions.resumeAfterLimit,
      { capability: input.capability?.resumeAfterLimit },
    ),
    action('rename', translate('sessions:rename'), input.actions.rename),
    action('move-task', translate('folders:move.toOther'), input.actions.moveToFolder, {
      capability: input.capability?.moveToFolder,
    }),
    action('delete', translate('ui:common.delete'), input.actions.delete, {
      destructive: true,
      separatorBefore: true,
    }),
  ];
}

function action(
  key: string,
  label: string,
  onSelect: () => void | Promise<void>,
  options: {
    capability?: MenuCapability;
    destructive?: boolean;
    separatorBefore?: boolean;
  } = {},
): PlannerContextMenuAction {
  const capability = options.capability ?? ENABLED;
  return {
    key,
    label,
    onSelect,
    ...(capability.enabled
      ? {}
      : { disabled: true, disabledReason: capability.reason ?? translate('app-shell:appContextMenu.thisActionIsUnavailable') }),
    ...(options.destructive ? { destructive: true } : {}),
    ...(options.separatorBefore ? { separatorBefore: true } : {}),
  };
}
